package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestReviewers(t *testing.T) {
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	verdict := func(who, state string) string {
		return `{"author":{"login":"` + who + `"},"state":"` + state + `","submittedAt":"2026-11-02T10:00:00Z","url":"u/` + who + `","commit":{"oid":"c1"}}`
	}
	done := func(who, state string) Reviewer {
		return Reviewer{Login: who, State: state, Commit: "c1", At: at, URL: "u/" + who}
	}
	pr := func(requests, latest, opinionated string) string {
		return `{"data":{"repository":{"pullRequest":{"author":{"login":"author"},
			"reviewRequests":{"nodes":[` + requests + `]},
			"latestReviews":{"nodes":[` + latest + `]},
			"latestOpinionatedReviews":{"nodes":[` + opinionated + `]}}}}}`
	}
	tests := []struct {
		name       string
		answer     string
		want       []Reviewer
		wantStatus int
	}{
		{
			name: "asked first, then changes requested, approved, commented and dismissed",
			answer: pr(
				`{"requestedReviewer":{"__typename":"User","login":"carol"}},
				 {"requestedReviewer":{"__typename":"Team","combinedSlug":"org/core"}},
				 {"requestedReviewer":null}`,
				verdict("zed", "DISMISSED")+","+verdict("bob", "COMMENTED")+","+verdict("alice", "APPROVED")+","+verdict("dave", "CHANGES_REQUESTED"),
				verdict("alice", "APPROVED")+","+verdict("dave", "CHANGES_REQUESTED")),
			want: []Reviewer{
				{Login: "carol", Requested: true},
				{Login: "org/core", Team: true, Requested: true},
				done("dave", "CHANGES_REQUESTED"),
				done("alice", "APPROVED"),
				done("bob", "COMMENTED"),
				done("zed", "DISMISSED"),
			},
			wantStatus: http.StatusOK,
		},
		{
			name:       "an approval outweighs a later comment",
			answer:     pr(``, verdict("alice", "COMMENTED"), verdict("alice", "APPROVED")),
			want:       []Reviewer{done("alice", "APPROVED")},
			wantStatus: http.StatusOK,
		},
		{
			name:       "asked again after a review keeps the verdict and waits",
			answer:     pr(`{"requestedReviewer":{"__typename":"User","login":"alice"}}`, verdict("alice", "CHANGES_REQUESTED"), verdict("alice", "CHANGES_REQUESTED")),
			want:       []Reviewer{{Login: "alice", State: "CHANGES_REQUESTED", Commit: "c1", At: at, URL: "u/alice", Requested: true}},
			wantStatus: http.StatusOK,
		},
		{
			name:       "the author's replies and pending reviews are not reviews",
			answer:     pr(``, verdict("author", "COMMENTED")+","+verdict("bob", "PENDING"), ``),
			want:       []Reviewer{},
			wantStatus: http.StatusOK,
		},
		{name: "GitHub fails", answer: "not json", wantStatus: http.StatusBadGateway},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := fakeGitHub(t, func(string, map[string]any) string { return tt.answer })
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&Tracker{gh: gh, store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/reviewers", nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			var got struct{ Reviewers []Reviewer }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Reviewers, tt.want) {
				t.Errorf("got %+v\nwant %+v", got.Reviewers, tt.want)
			}
		})
	}
}
