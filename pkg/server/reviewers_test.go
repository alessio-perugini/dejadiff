package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// TestRequestReview checks that a reviewer, or a team by its org/slug, is
// asked again on top of who GitHub waits for, that the page gets the
// reviewers after, and what a refusal or a failure answers.
func TestRequestReview(t *testing.T) {
	const target = `{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefOid":"h","baseRefOid":"b","viewerDidAuthor":true,"reviews":{"nodes":[]}}}}}`
	const after = `{"data":{"repository":{"pullRequest":{"author":{"login":"author"},
		"reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"User","login":"alice"}}]},
		"latestReviews":{"nodes":[]},"latestOpinionatedReviews":{"nodes":[]}}}}}`
	tests := []struct {
		name                 string
		body                 string
		answer               string // GitHub's, to the mutation
		wantUsers, wantTeams []any  // asked for, nil for no mutation
		wantCode             int
		want                 []github.Reviewer
		wantErr              string
	}{
		{
			name: "a reviewer", body: `{"login":"alice"}`, answer: `{"data":{"requestReviewsByLogin":{"clientMutationId":null}}}`,
			wantUsers: []any{"alice"}, wantTeams: []any{}, wantCode: http.StatusOK, want: []github.Reviewer{{Login: "alice", Requested: true}},
		},
		{
			name: "a team by its org/slug", body: `{"login":"org/core"}`, answer: `{"data":{"requestReviewsByLogin":{"clientMutationId":null}}}`,
			wantUsers: []any{}, wantTeams: []any{"org/core"}, wantCode: http.StatusOK, want: []github.Reviewer{{Login: "alice", Requested: true}},
		},
		{
			name: "a refusal for want of permission says what the token takes", body: `{"login":"alice"}`,
			answer:    `{"data":{"requestReviewsByLogin":null},"errors":[{"type":"FORBIDDEN","path":["requestReviewsByLogin"],"message":"Resource not accessible by personal access token"}]}`,
			wantUsers: []any{"alice"}, wantTeams: []any{}, wantCode: http.StatusForbidden,
			wantErr: "Resource not accessible by personal access token; asking for a review takes the repo scope",
		},
		{
			name: "GitHub's own reason", body: `{"login":"ghost"}`,
			answer:    `{"data":{"requestReviewsByLogin":null},"errors":[{"type":"UNPROCESSABLE","path":["requestReviewsByLogin"],"message":"Could not resolve user with login 'ghost'."}]}`,
			wantUsers: []any{"ghost"}, wantTeams: []any{}, wantCode: http.StatusBadGateway, wantErr: "Could not resolve user with login 'ghost'.",
		},
		{name: "no one named asks GitHub nothing", body: `{}`, wantCode: http.StatusBadRequest, wantErr: "whose review to ask for is missing"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var asked bool
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				switch {
				case strings.Contains(query, "requestReviewsByLogin"):
					asked = true
					if !strings.Contains(query, "union: true") || vars["id"] != "PR_1" ||
						!reflect.DeepEqual(vars["users"], tt.wantUsers) || !reflect.DeepEqual(vars["teams"], tt.wantTeams) {
						t.Errorf("sent %s with %v, want users %v and teams %v on PR_1 with union", query, vars, tt.wantUsers, tt.wantTeams)
					}
					return tt.answer
				case strings.Contains(query, "headRefOid"):
					return target
				}
				return after
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/reviewers", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if asked != (tt.wantUsers != nil) {
				t.Errorf("asked GitHub %t, want %t", asked, tt.wantUsers != nil)
			}
			var got struct {
				Reviewers []github.Reviewer
				Error     string
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Reviewers, tt.want) || !strings.Contains(got.Error, tt.wantErr) || (tt.wantErr == "") != (got.Error == "") {
				t.Errorf("got %+v and error %q, want %+v and an error with %q", got.Reviewers, got.Error, tt.want, tt.wantErr)
			}
		})
	}
}

func TestReviewers(t *testing.T) {
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	verdict := func(who, state string) string {
		return `{"author":{"login":"` + who + `"},"state":"` + state + `","submittedAt":"2026-11-02T10:00:00Z","url":"u/` + who + `","commit":{"oid":"c1"}}`
	}
	done := func(who, state string) github.Reviewer {
		return github.Reviewer{Login: who, State: state, Commit: "c1", At: at, URL: "u/" + who}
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
		want       []github.Reviewer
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
			want: []github.Reviewer{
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
			want:       []github.Reviewer{done("alice", "APPROVED")},
			wantStatus: http.StatusOK,
		},
		{
			name:       "asked again after a review keeps the verdict and waits",
			answer:     pr(`{"requestedReviewer":{"__typename":"User","login":"alice"}}`, verdict("alice", "CHANGES_REQUESTED"), verdict("alice", "CHANGES_REQUESTED")),
			want:       []github.Reviewer{{Login: "alice", State: "CHANGES_REQUESTED", Commit: "c1", At: at, URL: "u/alice", Requested: true}},
			wantStatus: http.StatusOK,
		},
		{
			name:       "the author's replies and pending reviews are not reviews",
			answer:     pr(``, verdict("author", "COMMENTED")+","+verdict("bob", "PENDING"), ``),
			want:       []github.Reviewer{},
			wantStatus: http.StatusOK,
		},
		{name: "GitHub fails", answer: "not json", wantStatus: http.StatusBadGateway},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := fakeGitHub(t, func(string, map[string]any) string { return tt.answer })
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/reviewers", nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			var got struct{ Reviewers []github.Reviewer }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Reviewers, tt.want) {
				t.Errorf("got %+v\nwant %+v", got.Reviewers, tt.want)
			}
		})
	}
}
