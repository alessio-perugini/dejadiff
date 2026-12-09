package server

import (
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestBlocker(t *testing.T) {
	at := func(day int) time.Time { return time.Date(2026, 11, day, 9, 0, 0, 0, time.UTC) }
	tests := []struct {
		name   string
		sum    github.PRSummary
		owners []string
		want   Blocker
	}{
		{name: "nothing holds it back", sum: github.PRSummary{Mergeable: "MERGEABLE", CI: "SUCCESS", ReviewDecision: "APPROVED"}, want: Blocker{Kind: "ready"}},
		{name: "no review required, none asked", sum: github.PRSummary{}, want: Blocker{Kind: "ready"}},
		{name: "merge not computed yet", sum: github.PRSummary{Mergeable: "UNKNOWN"}, want: Blocker{Kind: "ready"}},
		{
			name: "conflicts come first",
			sum:  github.PRSummary{Mergeable: "CONFLICTING", CI: "FAILURE", Waiting: 2, Draft: true, Requested: []string{"bob"}},
			want: Blocker{Kind: "conflicts"},
		},
		{name: "failing checks", sum: github.PRSummary{CI: "FAILURE", Waiting: 2}, want: Blocker{Kind: "failing"}},
		{name: "an errored check fails", sum: github.PRSummary{CI: "ERROR"}, want: Blocker{Kind: "failing"}},
		{name: "threads wait on your reply", sum: github.PRSummary{Waiting: 1, ChangesBy: []string{"bob"}}, want: Blocker{Kind: "replies"}},
		{
			name: "changes requested",
			sum:  github.PRSummary{ReviewDecision: "CHANGES_REQUESTED", ChangesBy: []string{"bob", "carol"}, Requested: []string{"Carol", "dave"}},
			want: Blocker{Kind: "changes", Who: []string{"bob"}},
		},
		{
			name: "asked again after asking for changes, they are waited on",
			sum:  github.PRSummary{ReviewDecision: "CHANGES_REQUESTED", ChangesBy: []string{"bob"}, Requested: []string{"bob"}, RequestedAt: map[string]time.Time{"bob": at(3)}},
			want: Blocker{Kind: "review", Who: []string{"bob"}, Since: at(3)},
		},
		{name: "a draft", sum: github.PRSummary{Draft: true, Requested: []string{"bob"}, ReviewDecision: "REVIEW_REQUIRED"}, want: Blocker{Kind: "draft"}},
		{
			name: "reviews asked, code owners first, since the one asked longest ago",
			sum: github.PRSummary{
				ReviewDecision: "REVIEW_REQUIRED", CI: "PENDING", Requested: []string{"bob", "acme/web", "carol", "Dave"},
				RequestedAt: map[string]time.Time{"bob": at(5), "acme/web": at(2), "Dave": at(4)},
			},
			owners: []string{"@acme/web", "@dave", "@erin"},
			want:   Blocker{Kind: "review", Who: []string{"acme/web", "Dave", "bob", "carol"}, Owners: 2, Since: at(2)},
		},
		{name: "asked before the requests read", sum: github.PRSummary{Requested: []string{"bob"}}, want: Blocker{Kind: "review", Who: []string{"bob"}}},
		{name: "required reviews, nobody asked", sum: github.PRSummary{ReviewDecision: "REVIEW_REQUIRED", CI: "PENDING"}, want: Blocker{Kind: "unasked"}},
		{name: "checks still run", sum: github.PRSummary{ReviewDecision: "APPROVED", CI: "PENDING"}, want: Blocker{Kind: "checks"}},
		{name: "a required check not reported yet", sum: github.PRSummary{CI: "EXPECTED"}, want: Blocker{Kind: "checks"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := blocker(tt.sum, tt.owners); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestSortMine(t *testing.T) {
	row := func(n int, status, kind string) openRow {
		r := openRow{PRSummary: github.PRSummary{Number: n}, Status: status}
		if kind != "" {
			r.Blocker = &Blocker{Kind: kind}
		}
		return r
	}
	rows := []openRow{
		row(1, "review", ""), row(2, "mine", "review"), row(3, "mine", "ready"), row(4, "seen", ""),
		row(5, "mine", "checks"), row(6, "mine", "conflicts"), row(7, "mine", "ready"), row(8, "mine", ""),
	}
	sortMine(rows)
	var got []int
	for _, r := range rows {
		got = append(got, r.Number)
	}
	if want := []int{1, 6, 3, 4, 7, 2, 5, 8}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestKeepCodeOwners(t *testing.T) {
	tests := []struct {
		name   string
		had    []string
		owners *OwnerApprovals
		want   []string
	}{
		{
			name:   "the owners of every set, once each",
			owners: &OwnerApprovals{Sets: []OwnerSet{{Names: []string{"@acme/web", "@alice"}}, {Names: []string{"@alice", "@bob"}}}},
			want:   []string{"@acme/web", "@alice", "@bob"},
		},
		{name: "no CODEOWNERS any more", had: []string{"@alice"}, owners: nil, want: nil},
		{name: "kept when they could not be read", had: []string{"@alice"}, owners: &OwnerApprovals{Error: "boom"}, want: []string{"@alice"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			pr, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef, p.CodeOwners = ref, tt.had })
			if err != nil {
				t.Fatal(err)
			}
			NewServer(&tracker.Tracker{Store: store}, store).keepCodeOwners(pr, tt.owners)
			got, _ := store.Get(ref.Key())
			if !slices.Equal(got.CodeOwners, tt.want) {
				t.Errorf("got %v, want %v", got.CodeOwners, tt.want)
			}
		})
	}
}
