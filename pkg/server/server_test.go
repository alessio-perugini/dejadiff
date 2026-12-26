package server

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
	"github.com/alessio-perugini/dejadiff/web"
)

func TestOpenPRsPage(t *testing.T) {
	// 30 open pull requests, #30 most recently updated. Odd ones are labelled
	// bug, multiples of 3 feature; alice wrote the even ones; multiples of 5
	// are drafts; multiples of 4 were never force-pushed. #13 asks the review
	// of carol and ALICE, #7 of alice, #11 of the team o/core, #1 of the team
	// o/other and of one the token cannot see, #14 of carol. #4 conflicts
	// with its base.
	user := func(login string) string {
		return `{"requestedReviewer":{"__typename":"User","login":"` + login + `"}}`
	}
	team := func(slug string) string {
		return `{"requestedReviewer":{"__typename":"Team","combinedSlug":"` + slug + `"}}`
	}
	requests := map[int][]string{13: {user("carol"), user("ALICE")}, 7: {user("alice")}, 11: {team("o/core")}, 1: {team("o/other"), `{"requestedReviewer":null}`}, 14: {user("carol")}}
	g := fakeGitHub(t, func(query string, _ map[string]any) string {
		var nodes []string
		for n := 30; n >= 1; n-- {
			var labels []string
			if n%2 == 1 {
				labels = append(labels, `{"name":"bug :bug:","color":"d73a4a"}`)
			}
			if n%3 == 0 {
				labels = append(labels, `{"name":"feature","color":"0e8a16"}`)
			}
			author := map[bool]string{true: "alice", false: "bob"}[n%2 == 0]
			// #7 has a thread where someone answered the viewer.
			threads := ""
			if n == 7 {
				threads = `{"isResolved":false,"comments":{"nodes":[{"viewerDidAuthor":true},{"viewerDidAuthor":false}]}}`
			}
			mergeable := map[bool]string{true: "CONFLICTING", false: "MERGEABLE"}[n == 4]
			nodes = append(nodes, fmt.Sprintf(`{"number":%d,"title":"PR %d","isDraft":%t,"author":{"login":%q},"headRefName":"branch-%d",`+
				`"headRefOid":"h%d","updatedAt":"2026-10-24T10:%02d:00Z","labels":{"nodes":[%s]},"timelineItems":{"filteredCount":%d},`+
				`"reviewRequests":{"nodes":[%s]},"recentThreads":{"nodes":[%s]},"mergeable":%q}`,
				n, n, n%5 == 0, author, n, n, n, strings.Join(labels, ","), n%4, strings.Join(requests[n], ","), threads, mergeable))
		}
		return listingJSON(t, query, "", nodes...)
	})
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	// #3 was reviewed at an older head, #6 at its current one; #999 is
	// closed. #6 was last opened at its current head, #9 before a force push
	// back to the same head and #12 before a push. Their review effort: #3 is
	// L, XS since the review, #6 M, #9 and #12 XS; #15 was synced before
	// dejadiff estimated effort and the others are not tracked.
	minutes := map[string]int{"XS": 5, "M": 45, "L": 120}
	rev := func(sha, level string) tracker.Revision {
		return tracker.Revision{SHA: sha, Effort: tracker.Effort{Level: level, Minutes: minutes[level]}}
	}
	tracked := []struct {
		n        int
		reviewed string
		seen     tracker.Seen
		revs     []tracker.Revision
		since    tracker.SinceReview
	}{
		{
			n: 3, reviewed: "old", revs: []tracker.Revision{rev("old", "S"), rev("h3", "L")},
			since: tracker.SinceReview{From: "old", To: "h3", Effort: tracker.Effort{Level: "XS", Minutes: 5}},
		},
		{n: 6, reviewed: "h6", seen: tracker.Seen{Head: "h6", ForcePushes: 2}, revs: []tracker.Revision{rev("h6", "M")}},
		{n: 9, seen: tracker.Seen{Head: "h9", ForcePushes: 0}, revs: []tracker.Revision{rev("h9", "XS")}},
		{n: 12, seen: tracker.Seen{Head: "h11", ForcePushes: 0}, revs: []tracker.Revision{rev("h11", "XS")}},
		{n: 15, revs: []tracker.Revision{rev("h15", "")}},
		{n: 999},
	}
	for _, tr := range tracked {
		ref := github.PRRef{Owner: "o", Repo: "r", Number: tr.n}
		if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
			p.PRRef, p.State, p.Reviewed, p.Seen, p.Revisions, p.SinceReview = ref, "OPEN", tr.reviewed, tr.seen, tr.revs, tr.since
		}); err != nil {
			t.Fatal(err)
		}
	}
	// The saved filters count what they keep whatever the request filters,
	// with the request's login, which makes your own drafts mine; one whose
	// query does not parse counts nothing.
	saved := []tracker.SavedFilter{
		{Name: "alice's drafts", Query: "author=alice&draft=draft"}, {Name: "changed", Query: "status=changed"}, {Name: "drafts", Query: "status=draft"},
		{Name: "broken", Query: "label=%zz"},
	}
	if err := store.SaveFilters(github.RepoRef{Owner: "o", Repo: "r"}, saved); err != nil {
		t.Fatal(err)
	}
	handler := NewServer(&tracker.Tracker{GH: g, Store: store}, store).Handler()

	// By status, the fixture has #3 changed since the review, #9 and #12
	// updated since seen, #6 seen, the drafts and the 20 others not opened.
	base := map[string]int{"review": 0, "team": 0, "changed": 1, "updated": 2, "unopened": 20, "unreviewed": 0, "seen": 1, "mine": 0, "draft": 6, "snoozed": 0}
	// Their minutes: #3 L, #9 and #12 XS, #6 M; the 20 not opened and the
	// drafts have no estimate.
	baseMinutes := map[string]int{"changed": 120, "updated": 10, "seen": 45}
	baseNoEstimate := map[string]int{"unopened": 20, "draft": 6}
	savedBase := map[string]int{"alice's drafts": 3, "changed": 1, "drafts": 6, "broken": 0}
	aliceSaved := map[string]int{"alice's drafts": 3, "changed": 1, "drafts": 3, "broken": 0}
	tests := []struct {
		name            string
		path            string
		wantPage        int
		wantPages       int
		wantTotal       int
		wantFirst       int
		wantRows        int
		wantUnestimated int
		wantCounts      map[string]int // compared when set
		wantSaved       map[string]int // savedBase when nil
		wantMinutes     map[string]int // the statuses with minutes, compared with wantNoEstimate when either is set
		wantNoEstimate  map[string]int // the statuses with pull requests left out of the minutes
		wantHead        []string       // the first rows, as #number:status@asks!blocker, compared when set
		wantTail        []string       // the last rows, the same way, compared when set
	}{
		{
			name: "counts of every status", path: "o/r/open", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 30, wantRows: 25, wantCounts: base,
			wantMinutes: baseMinutes, wantNoEstimate: baseNoEstimate,
		},
		{name: "one status", path: "o/r/open?status=updated", wantPage: 1, wantPages: 1, wantTotal: 2, wantFirst: 12, wantRows: 2, wantCounts: base},
		{name: "not opened yet", path: "o/r/open?status=unopened", wantPage: 1, wantPages: 1, wantTotal: 20, wantFirst: 29, wantRows: 20},
		{name: "drafts of others", path: "o/r/open?status=draft", wantPage: 1, wantPages: 1, wantTotal: 6, wantFirst: 30, wantRows: 6},
		{
			name: "grouped, one page has the first rows of every status", path: "o/r/open?group=status", wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 3, wantRows: 20,
			wantHead:   []string{"#3:changed", "#12:updated", "#9:updated", "#29:unopened", "#28:unopened"},
			wantTail:   []string{"#18:unopened", "#6:seen", "#30:draft", "#25:draft", "#20:draft", "#15:draft", "#10:draft", "#5:draft"},
			wantCounts: base,
		},
		{name: "grouped, no page but the first", path: "o/r/open?group=status&page=2", wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 3, wantRows: 20},
		{
			name: "grouped and sorted, the sort holds within each status", path: "o/r/open?group=status&sort=created-asc", wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 3, wantRows: 20,
			wantHead: []string{"#3:changed", "#9:updated", "#12:updated", "#1:unopened", "#2:unopened"},
			wantTail: []string{"#17:unopened", "#6:seen", "#5:draft", "#10:draft", "#15:draft", "#20:draft", "#25:draft", "#30:draft"},
		},
		{
			name: "grouped, the reviews asked of me come first, then my teams'", path: "o/r/open?group=status&me=alice&team=O/Core",
			wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 13, wantRows: 25,
			wantHead:   []string{"#13:review@me", "#7:review@me", "#11:team@o/core", "#3:changed", "#9:updated", "#29:unopened"},
			wantCounts: map[string]int{"review": 2, "team": 1, "changed": 1, "updated": 1, "unopened": 7, "unreviewed": 0, "seen": 0, "mine": 15, "draft": 3, "snoozed": 0},
			wantSaved:  aliceSaved,
		},
		{
			name: "grouped and sorted, the sort holds among the reviews asked", path: "o/r/open?group=status&me=alice&team=o/core&sort=created-asc",
			wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 7, wantRows: 25,
			wantHead:  []string{"#7:review@me", "#13:review@me", "#11:team@o/core", "#3:changed", "#9:updated", "#1:unopened", "#17:unopened"},
			wantSaved: aliceSaved,
		},
		{
			name: "a section of the reviews asked alone", path: "o/r/open?me=alice&team=o/core&status=team",
			wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 11, wantRows: 1,
			wantHead:  []string{"#11:team@o/core"},
			wantSaved: aliceSaved,
		},
		{
			name: "not grouped, the reviews asked keep the sort's order", path: "o/r/open?me=alice&team=o/core&sort=created-asc",
			wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 1, wantRows: 25,
			wantHead: []string{"#1:unopened", "#2:mine!ready", "#3:changed", "#4:mine!conflicts", "#5:draft", "#6:mine!ready", "#7:review@me", "#8:mine!ready",
				"#9:updated", "#10:mine!draft", "#11:team@o/core"},
			wantSaved: aliceSaved,
		},
		{
			name: "without the login, no review is asked of me", path: "o/r/open?group=status&team=o/core",
			wantPage: 1, wantPages: 1, wantTotal: 30, wantFirst: 3, wantRows: 20,
			wantHead: []string{"#3:changed", "#12:updated", "#9:updated", "#29:unopened"},
		},
		{
			name: "your own, drafts included, by what blocks them", path: "o/r/open?me=alice&status=mine", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 4, wantRows: 15,
			wantHead:  []string{"#4:mine!conflicts", "#30:mine!draft", "#20:mine!draft", "#10:mine!draft", "#28:mine!ready"},
			wantTail:  []string{"#6:mine!ready", "#2:mine!ready", "#14:mine!review"},
			wantSaved: aliceSaved,
		},
		{
			name: "grouped, your own by what blocks them", path: "o/r/open?group=status&me=alice&status=mine&status=draft",
			wantPage: 1, wantPages: 1, wantTotal: 18, wantFirst: 4, wantRows: 13,
			wantHead:  []string{"#4:mine!conflicts", "#30:mine!draft", "#20:mine!draft", "#10:mine!draft", "#28:mine!ready"},
			wantTail:  []string{"#16:mine!ready", "#25:draft", "#15:draft", "#5:draft"},
			wantSaved: aliceSaved,
		},
		{
			name: "your own sorted otherwise", path: "o/r/open?me=alice&status=mine&sort=created-asc", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 2, wantRows: 15,
			wantHead:   []string{"#2:mine!ready", "#4:mine!conflicts", "#6:mine!ready"},
			wantCounts: map[string]int{"review": 2, "team": 0, "changed": 1, "updated": 1, "unopened": 8, "unreviewed": 0, "seen": 0, "mine": 15, "draft": 3, "snoozed": 0},
			wantSaved:  aliceSaved,
		},
		{name: "an unknown status keeps nothing", path: "o/r/open?status=bogus", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0, wantCounts: base},
		{name: "none keeps nothing and counts all", path: "o/r/open?status=none", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0, wantCounts: base},
		{
			name: "counts honour the other filters", path: "o/r/open?author=alice", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 30, wantRows: 15,
			wantCounts:  map[string]int{"review": 0, "team": 0, "changed": 0, "updated": 1, "unopened": 10, "unreviewed": 0, "seen": 1, "mine": 0, "draft": 3, "snoozed": 0},
			wantMinutes: map[string]int{"updated": 5, "seen": 45}, wantNoEstimate: map[string]int{"unopened": 10, "draft": 3},
		},
		{
			name: "counts leave out the unestimated", path: "o/r/open?effort=XS", wantPage: 1, wantPages: 1, wantTotal: 2, wantFirst: 12, wantRows: 2, wantUnestimated: 26,
			wantCounts: map[string]int{"review": 0, "team": 0, "changed": 0, "updated": 2, "unopened": 0, "unreviewed": 0, "seen": 0, "mine": 0, "draft": 0, "snoozed": 0},
		},
		{name: "only the statuses asked for wait", path: "o/r/open?effort=XS&status=changed", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0, wantUnestimated: 0},
		{name: "first page", path: "o/r/open?page=1", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 30, wantRows: 25},
		{name: "second page", path: "o/r/open?page=2", wantPage: 2, wantPages: 2, wantTotal: 30, wantFirst: 5, wantRows: 5},
		{name: "page past the end", path: "o/r/open?page=9", wantPage: 2, wantPages: 2, wantTotal: 30, wantFirst: 5, wantRows: 5},
		{name: "names in another case", path: "O/R/open?page=2", wantPage: 2, wantPages: 2, wantTotal: 30, wantFirst: 5, wantRows: 5},
		{name: "label", path: "o/r/open?label=bug+:bug:", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 29, wantRows: 15},
		{name: "every label", path: "o/r/open?label=bug+:bug:&label=feature", wantPage: 1, wantPages: 1, wantTotal: 5, wantFirst: 27, wantRows: 5},
		{name: "author", path: "o/r/open?author=Alice", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 30, wantRows: 15},
		{name: "drafts", path: "o/r/open?draft=draft", wantPage: 1, wantPages: 1, wantTotal: 6, wantFirst: 30, wantRows: 6},
		{name: "ready for review", path: "o/r/open?draft=ready", wantPage: 1, wantPages: 1, wantTotal: 24, wantFirst: 29, wantRows: 24},
		{name: "force-pushed", path: "o/r/open?forced=1", wantPage: 1, wantPages: 1, wantTotal: 23, wantFirst: 30, wantRows: 23},
		{name: "updated since I looked", path: "o/r/open?updated=1", wantPage: 1, wantPages: 1, wantTotal: 2, wantFirst: 12, wantRows: 2},
		{name: "waiting on my reply", path: "o/r/open?waiting=1", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 7, wantRows: 1},
		{name: "waiting on my reply, searched", path: "o/r/open?q=is:waiting", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 7, wantRows: 1},
		{name: "new since my review", path: "o/r/open?unreviewed=1", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 3, wantRows: 1},
		{name: "phrase in the title", path: "o/r/open?q=%22pr+1%22", wantPage: 1, wantPages: 1, wantTotal: 11, wantFirst: 19, wantRows: 11},
		{name: "words in the title", path: "o/r/open?q=pr+1", wantPage: 1, wantPages: 1, wantTotal: 12, wantFirst: 21, wantRows: 12},
		{name: "either branch", path: "o/r/open?q=branch-27+OR+branch-4", wantPage: 1, wantPages: 1, wantTotal: 2, wantFirst: 27, wantRows: 2},
		{name: "number and branch", path: "o/r/open?q=branch-27", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 27, wantRows: 1},
		{name: "nothing matches", path: "o/r/open?q=nope", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0},
		{name: "label left out", path: "o/r/open?notlabel=bug+:bug:", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 30, wantRows: 15},
		{name: "label kept and another left out", path: "o/r/open?label=feature&notlabel=bug+:bug:", wantPage: 1, wantPages: 1, wantTotal: 5, wantFirst: 30, wantRows: 5},
		{name: "any of the authors", path: "o/r/open?author=alice&author=BOB", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 30, wantRows: 25},
		{name: "author left out", path: "o/r/open?notauthor=Alice", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 29, wantRows: 15},
		{name: "none of the authors", path: "o/r/open?notauthor=alice&notauthor=bob", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0},
		{name: "effort of the latest revision", path: "o/r/open?effort=XS", wantPage: 1, wantPages: 1, wantTotal: 2, wantFirst: 12, wantRows: 2, wantUnestimated: 26},
		{name: "several levels, in any case", path: "o/r/open?effort=xs&effort=L", wantPage: 1, wantPages: 1, wantTotal: 3, wantFirst: 12, wantRows: 3, wantUnestimated: 26},
		{name: "reviewed at its head counts all of it", path: "o/r/open?effort=M", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 6, wantRows: 1, wantUnestimated: 26},
		{name: "effort since my review", path: "o/r/open?effort=XS&sincereview=1", wantPage: 1, wantPages: 1, wantTotal: 3, wantFirst: 12, wantRows: 3, wantUnestimated: 26},
		{name: "nothing left since my review", path: "o/r/open?effort=M&sincereview=1", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0, wantUnestimated: 26},
		{name: "the quick re-reviews", path: "o/r/open?unreviewed=1&effort=XS&sincereview=1", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 3, wantRows: 1},
		{name: "only what the other conditions keep waits", path: "o/r/open?effort=XS&author=alice", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 12, wantRows: 1, wantUnestimated: 13},
		{
			name: "since my review alone does nothing", path: "o/r/open?sincereview=1", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 30, wantRows: 25,
			wantMinutes: baseMinutes, wantNoEstimate: baseNoEstimate,
		},
		{name: "least recently updated", path: "o/r/open?sort=updated-asc", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 1, wantRows: 25},
		{name: "oldest, second page", path: "o/r/open?sort=created-asc&page=2", wantPage: 2, wantPages: 2, wantTotal: 30, wantFirst: 26, wantRows: 5},
		{name: "unknown sort keeps the listing order", path: "o/r/open?sort=bogus", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 30, wantRows: 25},
		{name: "least effort, the unestimated last", path: "o/r/open?sort=effort-asc", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 12, wantRows: 25, wantUnestimated: 26},
		{name: "most effort", path: "o/r/open?sort=effort-desc", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 3, wantRows: 25, wantUnestimated: 26},
		{
			name: "most effort since my review", path: "o/r/open?sort=effort-desc&sincereview=1", wantPage: 1, wantPages: 2, wantTotal: 30, wantFirst: 12, wantRows: 25, wantUnestimated: 26,
			wantMinutes: map[string]int{"changed": 5, "updated": 10}, wantNoEstimate: baseNoEstimate,
		},
		{name: "sorted by effort and filtered by it", path: "o/r/open?effort=XS&effort=L&sort=effort-desc", wantPage: 1, wantPages: 1, wantTotal: 3, wantFirst: 3, wantRows: 3, wantUnestimated: 26},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/"+tt.path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var got openPage
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			first := 0
			if len(got.PRs) > 0 {
				first = got.PRs[0].Number
			}
			if got.Page != tt.wantPage || got.Pages != tt.wantPages || got.Total != tt.wantTotal || got.Open != 30 ||
				len(got.PRs) != tt.wantRows || first != tt.wantFirst || len(got.Unestimated) != tt.wantUnestimated {
				t.Errorf("page %d/%d, %d of %d open, %d rows from #%d, %d unestimated; want page %d/%d, %d of 30, %d rows from #%d, %d unestimated",
					got.Page, got.Pages, got.Total, got.Open, len(got.PRs), first, len(got.Unestimated),
					tt.wantPage, tt.wantPages, tt.wantTotal, tt.wantRows, tt.wantFirst, tt.wantUnestimated)
			}
			var rows []string
			for _, r := range got.PRs {
				row := fmt.Sprintf("#%d:%s", r.Number, r.Status)
				if r.Asks != "" {
					row += "@" + r.Asks
				}
				if r.Blocker != nil {
					row += "!" + r.Blocker.Kind
				}
				rows = append(rows, row)
			}
			if head := rows[:min(len(tt.wantHead), len(rows))]; tt.wantHead != nil && !slices.Equal(head, tt.wantHead) {
				t.Errorf("rows %v, want %v first", rows, tt.wantHead)
			}
			if tail := rows[max(len(rows)-len(tt.wantTail), 0):]; tt.wantTail != nil && !slices.Equal(tail, tt.wantTail) {
				t.Errorf("rows %v, want %v last", rows, tt.wantTail)
			}
			if tt.wantCounts != nil && !maps.Equal(got.Counts, tt.wantCounts) {
				t.Errorf("counts %v, want %v", got.Counts, tt.wantCounts)
			}
			set := func(m map[string]int) map[string]int {
				m = maps.Clone(m)
				maps.DeleteFunc(m, func(_ string, n int) bool { return n == 0 })
				return m
			}
			if (tt.wantMinutes != nil || tt.wantNoEstimate != nil) &&
				(!maps.Equal(set(got.Minutes), tt.wantMinutes) || !maps.Equal(set(got.NoEstimate), tt.wantNoEstimate)) {
				t.Errorf("minutes %v, %v without an estimate; want %v, %v", got.Minutes, got.NoEstimate, tt.wantMinutes, tt.wantNoEstimate)
			}
			wantSaved := tt.wantSaved
			if wantSaved == nil {
				wantSaved = savedBase
			}
			if !maps.Equal(got.SavedCounts, wantSaved) {
				t.Errorf("saved counts %v, want %v", got.SavedCounts, wantSaved)
			}
			if len(got.Closed) != 1 || got.Closed[0].Number != 999 {
				t.Errorf("closed = %+v, want only #999", got.Closed)
			}
			labels := fmt.Sprint(got.Labels)
			if labels != "[{{bug :bug: d73a4a} 15} {{feature 0e8a16} 10}]" || fmt.Sprint(got.Authors) != "[alice bob]" {
				t.Errorf("labels %s, authors %v", labels, got.Authors)
			}
		})
	}
}

func TestPRStatus(t *testing.T) {
	sum := func(author string, draft bool) github.PRSummary {
		return github.PRSummary{Author: author, Draft: draft, HeadOID: "h2", ForcePushes: 1}
	}
	tests := []struct {
		name    string
		sum     github.PRSummary
		tracked *tracker.PR
		me      string
		asked   string
		want    string
	}{
		{name: "not tracked", sum: sum("bob", false), me: "alice", want: "unopened"},
		{name: "tracked, never opened nor reviewed", sum: sum("bob", false), tracked: &tracker.PR{}, me: "alice", want: "unopened"},
		{name: "reviewed at the head, never opened", sum: sum("bob", false), tracked: &tracker.PR{Reviewed: "h2"}, me: "alice", want: "seen"},
		{name: "reviewed at an older head", sum: sum("bob", false), tracked: &tracker.PR{Reviewed: "h1"}, me: "alice", want: "changed"},
		{name: "seen at an older head", sum: sum("bob", false), tracked: &tracker.PR{Seen: tracker.Seen{Head: "h1", ForcePushes: 1}}, me: "alice", want: "updated"},
		{
			name: "seen at the head with another force-push count", sum: sum("bob", false),
			tracked: &tracker.PR{Seen: tracker.Seen{Head: "h2", ForcePushes: 0}}, me: "alice", want: "updated",
		},
		{name: "seen at the head, never reviewed", sum: sum("bob", false), tracked: &tracker.PR{Seen: tracker.Seen{Head: "h2", ForcePushes: 1}}, me: "alice", want: "unreviewed"},
		{
			name: "seen and reviewed at the head", sum: sum("bob", false),
			tracked: &tracker.PR{Reviewed: "h2", Seen: tracker.Seen{Head: "h2", ForcePushes: 1}}, me: "alice", want: "seen",
		},
		{
			name: "updated beats unreviewed", sum: sum("bob", false),
			tracked: &tracker.PR{Seen: tracker.Seen{Head: "h1", ForcePushes: 1}}, me: "alice", want: "updated",
		},
		{
			name: "changed beats updated", sum: sum("bob", false),
			tracked: &tracker.PR{Reviewed: "h1", Seen: tracker.Seen{Head: "h1", ForcePushes: 1}}, me: "alice", want: "changed",
		},
		{name: "your own draft is yours", sum: sum("alice", true), me: "alice", want: "mine"},
		{name: "someone else's draft", sum: sum("bob", true), me: "alice", want: "draft"},
		{name: "someone else's reviewed draft with pushes since", sum: sum("bob", true), tracked: &tracker.PR{Reviewed: "h1"}, me: "alice", want: "draft"},
		{name: "the login in another case", sum: sum("Alice", false), tracked: &tracker.PR{Reviewed: "h1"}, me: "aLICE", want: "mine"},
		{name: "no login", sum: sum("alice", false), tracked: &tracker.PR{Reviewed: "h1"}, want: "changed"},
		{name: "asks my review", sum: sum("bob", false), tracked: &tracker.PR{Reviewed: "h1"}, me: "alice", asked: "me", want: "review"},
		{name: "asks my team's review", sum: sum("bob", false), me: "alice", asked: "o/core", want: "team"},
		{name: "a draft asking my review stays a draft", sum: sum("bob", true), me: "alice", asked: "me", want: "draft"},
		{name: "my own asking my team's review is mine", sum: sum("alice", false), me: "alice", asked: "o/core", want: "mine"},
		{name: "snoozed at the head beats asking my review", sum: sum("bob", false), tracked: &tracker.PR{Snooze: tracker.Snooze{Head: "h2"}}, me: "alice", asked: "me", want: "snoozed"},
		{name: "snoozed, pushed since", sum: sum("bob", false), tracked: &tracker.PR{Snooze: tracker.Snooze{Head: "h1"}}, me: "alice", asked: "me", want: "review"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := prStatus(tt.sum, tt.tracked, tt.me, tt.asked); got != tt.want {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestStateFilter(t *testing.T) {
	approved := github.PRSummary{ReviewDecision: "APPROVED", CI: "SUCCESS", Mergeable: "MERGEABLE"}
	blocked := github.PRSummary{ReviewDecision: "CHANGES_REQUESTED", CI: "FAILURE", Mergeable: "CONFLICTING"}
	computing := github.PRSummary{ReviewDecision: "REVIEW_REQUIRED", CI: "PENDING", Mergeable: "UNKNOWN"}
	tests := []struct {
		query string
		want  []bool // approved, blocked, computing
	}{
		{query: "", want: []bool{true, true, true}},
		{query: "decision=approved", want: []bool{true, false, false}},
		{query: "decision=changes_requested", want: []bool{false, true, false}},
		{query: "decision=required", want: []bool{false, false, true}},
		{query: "failing=1", want: []bool{false, true, false}},
		{query: "conflicts=1", want: []bool{false, true, false}},
		{query: "failing=1&decision=approved", want: []bool{false, false, false}},
	}
	for _, tt := range tests {
		t.Run(tt.query, func(t *testing.T) {
			q, err := url.ParseQuery(tt.query)
			if err != nil {
				t.Fatal(err)
			}
			for i, sum := range []github.PRSummary{approved, blocked, computing} {
				if ok, _ := filterFrom(q).match(sum, nil); ok != tt.want[i] {
					t.Errorf("%s: got %t, want %t", sum.ReviewDecision, ok, tt.want[i])
				}
			}
		})
	}
}

func TestEffortFilter(t *testing.T) {
	// pr has revisions a, b, … at these levels, "gone" for one GitHub dropped.
	pr := func(reviewed string, since tracker.SinceReview, levels ...string) *tracker.PR {
		p := &tracker.PR{Reviewed: reviewed, SinceReview: since}
		for i, level := range levels {
			r := tracker.Revision{N: i + 1, SHA: string(rune('a' + i))}
			if level == "gone" {
				r.Missing = true
			} else {
				r.Effort.Level = level
			}
			p.Revisions = append(p.Revisions, r)
		}
		return p
	}
	held := tracker.SinceReview{From: "a", To: "b", Effort: tracker.Effort{Level: "XS"}}
	const everyLevel = "effort=XS&effort=S&effort=M&effort=L&effort=XL"
	tests := []struct {
		name        string
		query       string
		tracked     *tracker.PR
		wantOK      bool
		wantWaiting bool
	}{
		{name: "level of the latest revision", query: "effort=XS&effort=S", tracked: pr("", tracker.SinceReview{}, "XL", "S"), wantOK: true},
		{name: "earlier revisions do not count", query: "effort=XL", tracked: pr("", tracker.SinceReview{}, "XL", "S")},
		{name: "level in another case", query: "effort=s", tracked: pr("", tracker.SinceReview{}, "XL", "S"), wantOK: true},
		{name: "a revision GitHub dropped is skipped", query: "effort=XL", tracked: pr("", tracker.SinceReview{}, "XL", "gone"), wantOK: true},
		{name: "every revision dropped: no level", query: everyLevel, tracked: pr("", tracker.SinceReview{}, "gone", "gone")},
		{name: "not tracked waits for its estimate", query: "effort=XS", wantWaiting: true},
		{name: "synced before dejadiff estimated effort waits", query: "effort=XS", tracked: pr("", tracker.SinceReview{}, "XS", ""), wantWaiting: true},
		{name: "pushed to since its last sync: the estimate it shows", query: "effort=XS", tracked: pr("", tracker.SinceReview{}, "XS"), wantOK: true},
		{name: "another condition fails first: no wait", query: "author=bob&effort=XS"},
		{name: "the whole without since my review", query: "effort=L", tracked: pr("a", held, "S", "L"), wantOK: true},
		{name: "since my review: what changed since", query: "effort=XS&sincereview=1", tracked: pr("a", held, "S", "L"), wantOK: true},
		{name: "since my review at another level", query: "effort=L&sincereview=1", tracked: pr("a", held, "S", "L")},
		{name: "since my review, never reviewed: all of it", query: "effort=L&sincereview=1", tracked: pr("", tracker.SinceReview{}, "S", "L"), wantOK: true},
		{name: "since my review not estimated: all of it", query: "effort=L&sincereview=1", tracked: pr("a", tracker.SinceReview{}, "S", "L"), wantOK: true},
		{name: "reviewed at its head: nothing left", query: everyLevel + "&sincereview=1", tracked: pr("b", tracker.SinceReview{}, "S", "L")},
		{name: "reviewed at its head, synced before effort: no wait", query: everyLevel + "&sincereview=1", tracked: pr("b", tracker.SinceReview{}, "S", "")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q, err := url.ParseQuery(tt.query)
			if err != nil {
				t.Fatal(err)
			}
			ok, waiting := filterFrom(q).match(github.PRSummary{Number: 1, Author: "alice", HeadOID: "b"}, tt.tracked)
			if ok != tt.wantOK || waiting != tt.wantWaiting {
				t.Errorf("match = %t, waiting %t; want %t, waiting %t", ok, waiting, tt.wantOK, tt.wantWaiting)
			}
		})
	}
}

func TestSortRows(t *testing.T) {
	// The rows come as the server lists them, most recently updated first,
	// and their numbers in another order. Review effort of the latest
	// revision: #7 S in 30 minutes, #2 and #9 XS in 10, #5 L, reviewed at its
	// head, #8 S in 10, #3 XL and XS in 5 since its review; #4 is not tracked
	// and #6 was synced before dejadiff estimated effort. GitHub asked my
	// review of #2 five hours ago, of #7 two and of #5 one.
	effort := func(level string, minutes int) tracker.Effort { return tracker.Effort{Level: level, Minutes: minutes} }
	pr := func(n int, e tracker.Effort) *tracker.PR {
		return &tracker.PR{Revisions: []tracker.Revision{{SHA: fmt.Sprintf("h%d", n), Effort: e}}}
	}
	reviewedHead := pr(5, effort("L", 300))
	reviewedHead.Reviewed = "h5"
	reviewedBefore := &tracker.PR{
		Reviewed:    "old",
		Revisions:   []tracker.Revision{{SHA: "old", Effort: effort("XL", 800)}, {SHA: "h3", Effort: effort("XL", 900)}},
		SinceReview: tracker.SinceReview{From: "old", To: "h3", Effort: effort("XS", 5)},
	}
	listed := []*tracker.PR{4: nil, 7: pr(7, effort("S", 30)), 2: pr(2, effort("XS", 10)), 9: pr(9, effort("XS", 10)),
		5: reviewedHead, 8: pr(8, effort("S", 10)), 3: reviewedBefore, 6: pr(6, tracker.Effort{})}
	order := []int{4, 7, 2, 9, 5, 8, 3, 6}
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	asked := map[int]time.Time{2: at.Add(-5 * time.Hour), 7: at.Add(-2 * time.Hour), 5: at.Add(-time.Hour)}
	rows := func() []openRow {
		var rows []openRow
		for i, n := range order {
			sum := github.PRSummary{Number: n, HeadOID: fmt.Sprintf("h%d", n), UpdatedAt: at.Add(-time.Duration(i) * time.Minute)}
			rows = append(rows, openRow{PRSummary: sum, Tracked: listed[n], AskedAt: asked[n]})
		}
		return rows
	}

	tests := []struct {
		name            string
		by              string
		sinceReview     bool
		want            []int
		wantUnestimated []int
	}{
		{name: "recently updated, the listing order", by: "", want: order},
		{name: "unknown sort keeps the listing order", by: "updated", want: order},
		{name: "least recently updated", by: "updated-asc", want: []int{6, 3, 8, 5, 9, 2, 7, 4}},
		{name: "newest by number", by: "created-desc", want: []int{9, 8, 7, 6, 5, 4, 3, 2}},
		{name: "oldest by number", by: "created-asc", want: []int{2, 3, 4, 5, 6, 7, 8, 9}},
		{
			name: "least effort: level, then minutes, ties in listing order, no estimate last", by: "effort-asc",
			want: []int{2, 9, 8, 7, 5, 3, 4, 6}, wantUnestimated: []int{4, 6},
		},
		{name: "most effort, no estimate still last", by: "effort-desc", want: []int{3, 5, 7, 8, 2, 9, 4, 6}, wantUnestimated: []int{4, 6}},
		{
			name: "least effort since my review: nothing left to review goes last", by: "effort-asc", sinceReview: true,
			want: []int{3, 2, 9, 8, 7, 4, 5, 6}, wantUnestimated: []int{4, 6},
		},
		{
			name: "most effort since my review", by: "effort-desc", sinceReview: true,
			want: []int{7, 8, 2, 9, 3, 4, 5, 6}, wantUnestimated: []int{4, 6},
		},
		{name: "since my review alone sorts nothing", by: "created-asc", sinceReview: true, want: []int{2, 3, 4, 5, 6, 7, 8, 9}},
		{name: "waiting longest, none asked last", by: "asked-asc", want: []int{2, 7, 5, 4, 9, 8, 3, 6}},
		{name: "recently asked, none asked still last", by: "asked-desc", want: []int{5, 7, 2, 4, 9, 8, 3, 6}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rows := rows()
			unestimated := sortRows(rows, tt.by, tt.sinceReview)
			var got []int
			for _, r := range rows {
				got = append(got, r.Number)
			}
			if !slices.Equal(got, tt.want) || !slices.Equal(unestimated, tt.wantUnestimated) {
				t.Errorf("sorted %v, unestimated %v; want %v, unestimated %v", got, unestimated, tt.want, tt.wantUnestimated)
			}
		})
	}
}

func TestAskedAt(t *testing.T) {
	reviewer := func(name string) string {
		if strings.Contains(name, "/") {
			return fmt.Sprintf(`{"__typename":"Team","combinedSlug":%q}`, name)
		}
		return fmt.Sprintf(`{"__typename":"User","login":%q}`, name)
	}
	ev := func(day int, name string) string {
		return fmt.Sprintf(`{"createdAt":"2026-11-%02dT10:00:00Z","requestedReviewer":%s}`, day, reviewer(name))
	}
	tests := []struct {
		name      string
		requested []string // whom GitHub waits for
		events    []string // the latest review requests, oldest first
		teams     []string // alice's
		want      string   // the day asked, empty for none
	}{
		{name: "asked of me", requested: []string{"alice"}, events: []string{ev(3, "alice")}, want: "2026-11-03"},
		{
			name: "removed and asked again counts from the new request", requested: []string{"alice"},
			events: []string{ev(1, "alice"), ev(2, "bob"), ev(5, "alice")}, want: "2026-11-05",
		},
		{name: "my login in another case", requested: []string{"Alice"}, events: []string{ev(3, "Alice")}, want: "2026-11-03"},
		{
			name: "a team of mine", requested: []string{"bob", "org/core"}, teams: []string{"org/core"},
			events: []string{ev(4, "org/core"), ev(6, "bob")}, want: "2026-11-04",
		},
		{
			name: "my own request before my team's", requested: []string{"org/core", "alice"}, teams: []string{"org/core"},
			events: []string{ev(2, "alice"), ev(6, "org/core")}, want: "2026-11-02",
		},
		{
			name: "a reviewer the token cannot see is skipped", requested: []string{"alice"},
			events: []string{ev(3, "alice"), `{"createdAt":"2026-11-07T10:00:00Z","requestedReviewer":null}`}, want: "2026-11-03",
		},
		{name: "asked before the requests read", requested: []string{"alice"}, events: []string{ev(6, "bob")}},
		{name: "not asked of me", requested: []string{"bob"}, events: []string{ev(3, "bob")}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var requests []string
			for _, r := range tt.requested {
				requests = append(requests, fmt.Sprintf(`{"requestedReviewer":%s}`, reviewer(r)))
			}
			var n github.GQLSummary
			data := fmt.Sprintf(`{"reviewRequests":{"nodes":[%s]},"requestEvents":{"nodes":[%s]}}`, strings.Join(requests, ","), strings.Join(tt.events, ","))
			if err := json.Unmarshal([]byte(data), &n); err != nil {
				t.Fatal(err)
			}
			sum := n.Summary("main")
			got := ""
			if at := askedAt(sum, asks(sum.Requested, "alice", tt.teams), "alice"); !at.IsZero() {
				got = at.Format(time.DateOnly)
			}
			if got != tt.want {
				t.Errorf("asked %q, want %q", got, tt.want)
			}
		})
	}
}

func TestSavedFilters(t *testing.T) {
	const seed = `[{"name":"Mine","query":"author=alice","default":true}]`
	tests := []struct {
		name        string
		method      string
		path        string
		contentType string
		body        string
		wantCode    int
		// want is what o/r has saved after a fresh load of the files.
		want string
	}{
		{name: "lists them", method: http.MethodGet, path: "o/r/filters", wantCode: http.StatusOK, want: seed},
		{
			name: "replaces the list", method: http.MethodPut, path: "o/r/filters",
			body:     `[{"name":"Mine","query":"author=alice"},{"name":"No wip","query":"notlabel=wip","default":true}]`,
			wantCode: http.StatusOK, want: `[{"name":"Mine","query":"author=alice"},{"name":"No wip","query":"notlabel=wip","default":true}]`,
		},
		{
			name: "names in another case", method: http.MethodPut, path: "O/R/filters", body: `[{"name":"Small","query":"effort=XS&effort=S"}]`,
			wantCode: http.StatusOK, want: `[{"name":"Small","query":"effort=XS&effort=S"}]`,
		},
		{name: "empty list forgets them", method: http.MethodPut, path: "o/r/filters", body: `[]`, wantCode: http.StatusOK, want: `[]`},
		{
			name: "same name in another case", method: http.MethodPut, path: "o/r/filters",
			body: `[{"name":"Mine","query":"a=1"},{"name":"mine","query":"b=1"}]`, wantCode: http.StatusBadRequest, want: seed,
		},
		{name: "not a list", method: http.MethodPut, path: "o/r/filters", body: `{"name":"Mine"}`, wantCode: http.StatusBadRequest, want: seed},
		{
			name: "cross-site form post", method: http.MethodPut, path: "o/r/filters", contentType: "text/plain", body: `[]`,
			wantCode: http.StatusUnsupportedMediaType, want: seed,
		},
		{
			name: "another repository's stay apart", method: http.MethodPut, path: "o/s/filters", body: `[{"name":"Other","query":"draft=ready"}]`,
			wantCode: http.StatusOK, want: seed,
		},
		{name: "stop watching keeps them", method: http.MethodDelete, path: "o/r", wantCode: http.StatusNoContent, want: seed},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := store.SaveFilters(github.RepoRef{Owner: "o", Repo: "r"}, []tracker.SavedFilter{{Name: "Mine", Query: "author=alice", Default: true}}); err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}

			req := httptest.NewRequest(tt.method, "http://localhost/api/repos/"+tt.path, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", cmp.Or(tt.contentType, "application/json"))
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}

			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			rec = httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: reloaded}, reloaded).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/o/r/filters", nil))
			if got := strings.TrimSpace(rec.Body.String()); got != tt.want {
				t.Errorf("saved %s, want %s", got, tt.want)
			}
		})
	}
}

func TestFileFilters(t *testing.T) {
	// o/r has one saved file filter, and so do all repositories; o/s none.
	const (
		repoSeed   = `[{"name":"No tests","query":"!*_test.go","default":true}]`
		globalSeed = `[{"name":"Go","query":"*.go"}]`
	)
	tests := []struct {
		name        string
		method      string
		path        string
		contentType string
		body        string
		wantCode    int
		// wantRepo and wantGlobal are what o/r and every repository have
		// saved after a fresh load of the files.
		wantRepo   string
		wantGlobal string
	}{
		{name: "lists a repository's", method: http.MethodGet, path: "repos/o/r/file-filters", wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: globalSeed},
		{name: "lists the global ones", method: http.MethodGet, path: "file-filters", wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: globalSeed},
		{
			name: "replaces a repository's", method: http.MethodPut, path: "repos/o/r/file-filters",
			body:     `[{"name":"No tests","query":"!*_test.go"},{"name":"No mocks","query":"!mock_*","default":true}]`,
			wantCode: http.StatusOK, wantRepo: `[{"name":"No tests","query":"!*_test.go"},{"name":"No mocks","query":"!mock_*","default":true}]`, wantGlobal: globalSeed,
		},
		{
			name: "replaces the global ones, a default in each scope", method: http.MethodPut, path: "file-filters", body: `[{"name":"Go","query":"*.go","default":true}]`,
			wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: `[{"name":"Go","query":"*.go","default":true}]`,
		},
		{
			name: "a name of the other scope is free", method: http.MethodPut, path: "file-filters", body: `[{"name":"no TESTS","query":"!*_test.*"}]`,
			wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: `[{"name":"no TESTS","query":"!*_test.*"}]`,
		},
		{
			name: "repository in another case", method: http.MethodPut, path: "repos/O/R/file-filters", body: `[{"name":"Docs","query":"*.md"}]`,
			wantCode: http.StatusOK, wantRepo: `[{"name":"Docs","query":"*.md"}]`, wantGlobal: globalSeed,
		},
		{name: "empty list forgets a repository's", method: http.MethodPut, path: "repos/o/r/file-filters", body: `[]`, wantCode: http.StatusOK, wantRepo: `[]`, wantGlobal: globalSeed},
		{name: "empty list forgets the global ones", method: http.MethodPut, path: "file-filters", body: `[]`, wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: `[]`},
		{
			name: "same name in another case", method: http.MethodPut, path: "repos/o/r/file-filters",
			body: `[{"name":"No tests","query":"!*_test.go"},{"name":"no tests","query":"!test/"}]`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed,
		},
		{
			name: "several defaults", method: http.MethodPut, path: "file-filters",
			body:     `[{"name":"Go","query":"*.go","default":true},{"name":"Docs","query":"*.md","default":true}]`,
			wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: `[{"name":"Go","query":"*.go","default":true},{"name":"Docs","query":"*.md","default":true}]`,
		},
		{name: "no name", method: http.MethodPut, path: "file-filters", body: `[{"name":"  ","query":"*.go"}]`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed},
		{name: "no text", method: http.MethodPut, path: "repos/o/r/file-filters", body: `[{"name":"All","query":" "}]`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed},
		{name: "a text of lone !s", method: http.MethodPut, path: "repos/o/r/file-filters", body: `[{"name":"Bang","query":" ! ! "}]`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed},
		{
			name: "a ! before a word", method: http.MethodPut, path: "file-filters", body: `[{"name":"Not docs","query":"! !*.md"}]`,
			wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: `[{"name":"Not docs","query":"! !*.md"}]`,
		},
		{name: "not a list", method: http.MethodPut, path: "file-filters", body: `{"name":"Go"}`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed},
		{name: "invalid repository", method: http.MethodPut, path: "repos/o/r%20s/file-filters", body: `[]`, wantCode: http.StatusBadRequest, wantRepo: repoSeed, wantGlobal: globalSeed},
		{
			name: "cross-site form post", method: http.MethodPut, path: "file-filters", contentType: "text/plain", body: `[]`,
			wantCode: http.StatusUnsupportedMediaType, wantRepo: repoSeed, wantGlobal: globalSeed,
		},
		{
			name: "another repository's stay apart", method: http.MethodPut, path: "repos/o/s/file-filters", body: `[{"name":"Other","query":"api/"}]`,
			wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: globalSeed,
		},
		{name: "the views stay apart", method: http.MethodPut, path: "repos/o/r/filters", body: `[]`, wantCode: http.StatusOK, wantRepo: repoSeed, wantGlobal: globalSeed},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := store.SaveFileFilters(github.RepoRef{Owner: "o", Repo: "r"}, []tracker.SavedFilter{{Name: "No tests", Query: "!*_test.go", Default: true}}); err != nil {
				t.Fatal(err)
			}
			if err := store.SaveFileFilters(github.RepoRef{}, []tracker.SavedFilter{{Name: "Go", Query: "*.go"}}); err != nil {
				t.Fatal(err)
			}

			req := httptest.NewRequest(tt.method, "http://localhost/api/"+tt.path, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", cmp.Or(tt.contentType, "application/json"))
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}

			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range []struct{ path, want string }{{"repos/o/r/file-filters", tt.wantRepo}, {"file-filters", tt.wantGlobal}} {
				rec = httptest.NewRecorder()
				NewServer(&tracker.Tracker{Store: reloaded}, reloaded).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/"+c.path, nil))
				if got := strings.TrimSpace(rec.Body.String()); got != c.want {
					t.Errorf("%s saved %s, want %s", c.path, got, c.want)
				}
			}
		})
	}
}

func TestFileFiltersOff(t *testing.T) {
	// Go and Docs are saved for every repository, and o/r keeps Go off.
	const (
		globalSeed = `[{"name":"Go","query":"*.go","default":true},{"name":"Docs","query":"*.md","default":true}]`
		offSeed    = `{"o/r":["Go"]}`
	)
	tests := []struct {
		name        string
		method      string
		path        string
		contentType string
		body        string
		wantCode    int
		// wantOff and wantGlobal are what the repositories keep off and
		// every repository has saved after a fresh load of the file.
		wantOff    string
		wantGlobal string
	}{
		{name: "lists them", method: http.MethodGet, path: "file-filters/off", wantCode: http.StatusOK, wantOff: offSeed, wantGlobal: globalSeed},
		{
			name: "replaces them", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":["Docs","Go"],"o/s":["Go"]}`,
			wantCode: http.StatusOK, wantOff: `{"o/r":["Docs","Go"],"o/s":["Go"]}`, wantGlobal: globalSeed,
		},
		{
			name: "a repository in another case", method: http.MethodPut, path: "file-filters/off", body: `{"O/R":["docs"]}`,
			wantCode: http.StatusOK, wantOff: `{"o/r":["docs"]}`, wantGlobal: globalSeed,
		},
		{
			name: "a name of no global filter is left out", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":["Go","Gone"],"o/s":["Gone"]}`,
			wantCode: http.StatusOK, wantOff: `{"o/r":["Go"]}`, wantGlobal: globalSeed,
		},
		{name: "an empty map forgets them", method: http.MethodPut, path: "file-filters/off", body: `{}`, wantCode: http.StatusOK, wantOff: `{}`, wantGlobal: globalSeed},
		{name: "an empty list forgets a repository's", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":[]}`, wantCode: http.StatusOK, wantOff: `{}`, wantGlobal: globalSeed},
		{
			name: "a global filter deleted is forgotten", method: http.MethodPut, path: "file-filters", body: `[{"name":"Docs","query":"*.md","default":true}]`,
			wantCode: http.StatusOK, wantOff: `{}`, wantGlobal: `[{"name":"Docs","query":"*.md","default":true}]`,
		},
		{
			name: "a global filter renamed is forgotten until the map is saved again", method: http.MethodPut, path: "file-filters",
			body:     `[{"name":"Golang","query":"*.go","default":true},{"name":"Docs","query":"*.md","default":true}]`,
			wantCode: http.StatusOK, wantOff: `{}`, wantGlobal: `[{"name":"Golang","query":"*.go","default":true},{"name":"Docs","query":"*.md","default":true}]`,
		},
		{
			name: "a global default made none is forgotten", method: http.MethodPut, path: "file-filters",
			body:     `[{"name":"Go","query":"*.go"},{"name":"Docs","query":"*.md","default":true}]`,
			wantCode: http.StatusOK, wantOff: `{}`, wantGlobal: `[{"name":"Go","query":"*.go"},{"name":"Docs","query":"*.md","default":true}]`,
		},
		{
			name: "a repository's filters leave them alone", method: http.MethodPut, path: "repos/o/r/file-filters", body: `[{"name":"Go","query":"*.go"}]`,
			wantCode: http.StatusOK, wantOff: offSeed, wantGlobal: globalSeed,
		},
		{name: "not a repository", method: http.MethodPut, path: "file-filters/off", body: `{"o":["Go"]}`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{name: "an invalid repository", method: http.MethodPut, path: "file-filters/off", body: `{"o/r s":["Go"]}`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{name: "a repository twice", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":["Go"],"O/r":["Docs"]}`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{name: "a name twice", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":["Go","go"]}`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{name: "no name", method: http.MethodPut, path: "file-filters/off", body: `{"o/r":[" "]}`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{name: "not a map", method: http.MethodPut, path: "file-filters/off", body: `["Go"]`, wantCode: http.StatusBadRequest, wantOff: offSeed, wantGlobal: globalSeed},
		{
			name: "cross-site form post", method: http.MethodPut, path: "file-filters/off", contentType: "text/plain", body: `{}`,
			wantCode: http.StatusUnsupportedMediaType, wantOff: offSeed, wantGlobal: globalSeed,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			global := []tracker.SavedFilter{{Name: "Go", Query: "*.go", Default: true}, {Name: "Docs", Query: "*.md", Default: true}}
			if err := errors.Join(store.SaveFileFilters(github.RepoRef{}, global), store.SaveFileFiltersOff(map[string][]string{"o/r": {"Go"}})); err != nil {
				t.Fatal(err)
			}

			req := httptest.NewRequest(tt.method, "http://localhost/api/"+tt.path, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", cmp.Or(tt.contentType, "application/json"))
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}

			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range []struct{ path, want string }{{"file-filters/off", tt.wantOff}, {"file-filters", tt.wantGlobal}} {
				rec = httptest.NewRecorder()
				NewServer(&tracker.Tracker{Store: reloaded}, reloaded).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/"+c.path, nil))
				if got := strings.TrimSpace(rec.Body.String()); got != c.want {
					t.Errorf("%s saved %s, want %s", c.path, got, c.want)
				}
			}
		})
	}
}

func TestOpenPRsOffline(t *testing.T) {
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	// #1 was last pushed at 10:05, then GitHub dropped a revision before
	// dejadiff saw it, and was reviewed before; #2 at 10:02, and was opened
	// since, but not reviewed; #3 got merged; x/y#4 is of another repository.
	tracked := []tracker.PR{
		{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 1}, State: "OPEN", ForcePushes: 1, Reviewed: "h1a",
			Revisions: []tracker.Revision{{SHA: "h1a", At: at(5)}, {SHA: "h1b", Missing: true}}},
		{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 2}, State: "OPEN", Seen: tracker.Seen{Head: "h2"}, Revisions: []tracker.Revision{{SHA: "h2", At: at(2)}}},
		{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 3}, State: "MERGED", Revisions: []tracker.Revision{{SHA: "h3", At: at(3)}}},
		{PRRef: github.PRRef{Owner: "x", Repo: "y", Number: 4}, State: "OPEN", Revisions: []tracker.Revision{{SHA: "h4", At: at(4)}}},
	}
	for _, pr := range tracked {
		if _, err := store.Upsert(pr.Key(), func(p *tracker.PR) { *p = pr }); err != nil {
			t.Fatal(err)
		}
	}
	// GitHub listed #5 and #1 an hour ago, and a sync expired that listing since.
	old := tracker.OpenList{PRs: []github.PRSummary{{Number: 5, State: "OPEN", HeadOID: "h5"}, {Number: 1, State: "OPEN", HeadOID: "h1b"}}, At: time.Now().Add(-time.Hour), Expired: time.Now()}

	tests := []struct {
		name       string
		repo       string
		listing    *tracker.OpenList
		wantStatus int
		want       string // number@head:forcePushes:updated:status of each row
		wantClosed []int
	}{
		{name: "latest listing, however old", repo: "o/r", listing: &old, wantStatus: http.StatusOK, want: "5@h5:0:0:unopened 1@h1b:0:0:changed", wantClosed: []int{3, 2}},
		{name: "latest listing with nothing open", repo: "o/r", listing: &tracker.OpenList{At: time.Now().Add(-time.Hour)}, wantStatus: http.StatusOK, wantClosed: []int{3, 2, 1}},
		{name: "before the first listing, the tracked ones last synced open", repo: "o/r", wantStatus: http.StatusOK, want: "1@h1b:1:5:changed 2@h2:0:2:unreviewed", wantClosed: []int{3}},
		{name: "sync before the first listing", repo: "o/r", listing: &tracker.OpenList{Expired: time.Now()}, wantStatus: http.StatusOK, want: "1@h1b:1:5:changed 2@h2:0:2:unreviewed", wantClosed: []int{3}},
		{name: "nothing known", repo: "o/none", wantStatus: http.StatusNoContent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tr := &tracker.Tracker{Store: store, GH: fakeGitHub(t, func(query string, _ map[string]any) string {
				t.Errorf("asked GitHub offline: %s", query)
				return `{}`
			})}
			if tt.listing != nil {
				tr.Lists = map[github.RepoRef]tracker.OpenList{{Owner: "o", Repo: "r"}: *tt.listing}
			}
			rec := httptest.NewRecorder()
			NewServer(tr, store).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/"+tt.repo+"/open?offline=1", nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			if rec.Code != http.StatusOK {
				return
			}
			var got openPage
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var rows []string
			for _, p := range got.PRs {
				rows = append(rows, fmt.Sprintf("%d@%s:%d:%d:%s", p.Number, p.HeadOID, p.ForcePushes, p.UpdatedAt.Minute(), p.Status))
			}
			var closed []int
			for _, p := range got.Closed {
				closed = append(closed, p.Number)
			}
			if strings.Join(rows, " ") != tt.want || fmt.Sprint(closed) != fmt.Sprint(tt.wantClosed) {
				t.Errorf("rows %v, closed %v; want %s, closed %v", rows, closed, tt.want, tt.wantClosed)
			}
		})
	}
	if pr, _ := store.Get("o/r#1"); !pr.SyncedAt.IsZero() {
		t.Errorf("an offline listing marked #1 synced at %v", pr.SyncedAt)
	}
}

func TestMarkSeen(t *testing.T) {
	tests := []struct {
		name        string
		path        string
		contentType string
		body        string
		wantCode    int
		wantSeen    tracker.Seen
	}{
		{name: "current head", path: "o/r/1", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusOK, wantSeen: tracker.Seen{Head: "b", ForcePushes: 1}},
		{name: "older revision the page still shows", path: "o/r/1", body: `{"head":"a","forcePushes":0}`, wantCode: http.StatusOK, wantSeen: tracker.Seen{Head: "a"}},
		{name: "names in another case", path: "O/R/1", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusOK, wantSeen: tracker.Seen{Head: "b", ForcePushes: 1}},
		{name: "not a revision", path: "o/r/1", body: `{"head":"c","forcePushes":1}`, wantCode: http.StatusBadRequest},
		{name: "revision GitHub dropped", path: "o/r/1", body: `{"head":"gone","forcePushes":1}`, wantCode: http.StatusBadRequest},
		{name: "no head", path: "o/r/1", body: `{}`, wantCode: http.StatusBadRequest},
		{name: "untracked pull request", path: "o/r/2", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusNotFound},
		{name: "cross-site form post", path: "o/r/1", contentType: "text/plain", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusUnsupportedMediaType},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []tracker.Revision{{N: 1, SHA: "gone", Missing: true}, {N: 2, SHA: "a"}, {N: 3, SHA: "b"}}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { *p = tracker.PR{PRRef: ref, Revisions: revs, ForcePushes: 1, Reviewed: "a"} }); err != nil {
				t.Fatal(err)
			}
			handler := NewServer(&tracker.Tracker{Store: store}, store).Handler()

			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path+"/seen", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", cmp.Or(tt.contentType, "application/json"))
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := reloaded.Get(ref.Key())
			if got.Seen.Head != tt.wantSeen.Head || got.Seen.ForcePushes != tt.wantSeen.ForcePushes ||
				got.Seen.At.IsZero() != (tt.wantSeen.Head == "") || got.Reviewed != "a" {
				t.Errorf("stored seen %+v, reviewed %q; want %+v, reviewed a", got.Seen, got.Reviewed, tt.wantSeen)
			}
		})
	}
}

func TestPRChanged(t *testing.T) {
	synced := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	tests := []struct {
		name        string
		path        string
		etag        string
		head        string
		updated     time.Time
		down        bool
		wantCode    int
		wantChanged bool
	}{
		{name: "first ask, nothing since the sync", path: "o/r/1", head: "b", updated: synced.Add(-time.Hour), wantCode: http.StatusOK},
		{name: "first ask, pushed since the sync", path: "o/r/1", head: "c", updated: synced.Add(-time.Hour), wantCode: http.StatusOK, wantChanged: true},
		{name: "first ask, commented since the sync", path: "o/r/1", head: "b", updated: synced.Add(time.Hour), wantCode: http.StatusOK, wantChanged: true},
		{name: "nothing since the last answer", path: "o/r/1", etag: `"v2"`, head: "c", updated: synced.Add(time.Hour), wantCode: http.StatusOK},
		{name: "changed since the last answer", path: "o/r/1", etag: `"v1"`, head: "b", updated: synced.Add(-time.Hour), wantCode: http.StatusOK, wantChanged: true},
		{name: "GitHub down", path: "o/r/1", etag: `"v1"`, down: true, wantCode: http.StatusBadGateway},
		{name: "untracked pull request", path: "o/r/2", wantCode: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case tt.down:
					http.Error(w, "boom", http.StatusInternalServerError)
				case r.URL.Path != "/repos/o/r/pulls/1":
					http.NotFound(w, r)
				case r.Header.Get("If-None-Match") == `"v2"`:
					w.WriteHeader(http.StatusNotModified)
				default:
					w.Header().Set("ETag", `"v2"`)
					_, _ = fmt.Fprintf(w, `{"head":{"sha":%q},"updated_at":%q}`, tt.head, tt.updated.Format(time.RFC3339))
				}
			}))
			t.Cleanup(gh.Close)
			g := github.NewGitHub("token")
			g.RESTEndpoint = gh.URL
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
				*p = tracker.PR{PRRef: ref, Revisions: []tracker.Revision{{N: 1, SHA: "a"}, {N: 2, SHA: "b"}}, SyncedAt: synced}
			}); err != nil {
				t.Fatal(err)
			}
			handler := NewServer(&tracker.Tracker{GH: g, Store: store}, store).Handler()

			req := httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/"+tt.path+"/changed?etag="+url.QueryEscape(tt.etag), nil)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if rec.Code != http.StatusOK {
				return
			}
			var got struct {
				ETag    string
				Changed bool
			}
			if err := json.NewDecoder(rec.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}
			if got.ETag != `"v2"` || got.Changed != tt.wantChanged {
				t.Errorf("got %+v, want etag \"v2\", changed %t", got, tt.wantChanged)
			}
		})
	}
}

func TestMarkReviewed(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"f": "a\n"})
	r1 := g.Commit(map[string]string{"f": "a\nb\n"})
	r2 := g.Commit(map[string]string{"g": "x\ny\nz\n"})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	// gone is a revision the mirror does not have, so nothing compares to it.
	const gone = "1111111111111111111111111111111111111111"
	stale := tracker.SinceReview{From: "older", To: r1, Effort: tracker.Effort{Level: "XL"}}
	tests := []struct {
		name         string
		body         string
		wantCode     int
		wantReviewed string
		wantSince    tracker.SinceReview
	}{
		{
			name: "older revision", body: `{"sha":"` + r1 + `"}`, wantCode: http.StatusOK, wantReviewed: r1,
			wantSince: tracker.SinceReview{From: r1, To: r2, Effort: tracker.Effort{Level: "XS", Minutes: 2, Additions: 3, Files: 1}},
		},
		{name: "head", body: `{"sha":"` + r2 + `"}`, wantCode: http.StatusOK, wantReviewed: r2},
		{name: "cleared", body: `{"sha":""}`, wantCode: http.StatusOK},
		{name: "estimate that fails keeps the mark", body: `{"sha":"` + gone + `"}`, wantCode: http.StatusOK, wantReviewed: gone},
		{name: "not a revision", body: `{"sha":"c"}`, wantCode: http.StatusBadRequest, wantSince: stale},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []tracker.Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: gone, Base: base}, {N: 3, SHA: r2, Base: base}}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { *p = tracker.PR{PRRef: ref, Revisions: revs, SinceReview: stale} }); err != nil {
				t.Fatal(err)
			}
			handler := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).Handler()

			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/reviewed", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if got, _ := store.Get(ref.Key()); got.Reviewed != tt.wantReviewed || got.SinceReview != tt.wantSince {
				t.Errorf("reviewed %q since %+v, want %q since %+v", got.Reviewed, got.SinceReview, tt.wantReviewed, tt.wantSince)
			}
		})
	}
}

func TestPushStats(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"f": "a\n"})
	r1 := g.Commit(map[string]string{"f": "a\nb\n"})
	r2 := g.Commit(map[string]string{"g": "x\ny\n"})
	// The base branch moves on three times, the last time over a line the
	// branch changes too, and the branch is rebased onto each.
	g.Checkout(base)
	up1 := g.Commit(map[string]string{"h": "up\n"})
	up2 := g.Commit(map[string]string{"h": "up\nmore\n"})
	up3 := g.Commit(map[string]string{"f": "a\nc\n"})
	g.Checkout(up1)
	r3 := g.Commit(map[string]string{"f": "a\nb\n", "g": "x\ny\n"})
	g.Checkout(up2)
	r4 := g.Commit(map[string]string{"f": "a\nb\n", "g": "x\ny\nz\n"})
	g.Checkout(up3)
	r5 := g.Commit(map[string]string{"f": "a\nc\nb\n", "g": "x\ny\nz\n"})
	r7 := g.Commit(map[string]string{"g": "x\ny\nz\nw\n"})
	r9 := g.Commit(map[string]string{"g": "x\ny\nz\nw\nv\n"})
	const gone = "1111111111111111111111111111111111111111"
	revs := []tracker.Revision{
		{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: base}, {N: 3, SHA: r3, Base: up1}, {N: 4, SHA: r4, Base: up2},
		{N: 5, SHA: r5, Base: up3}, {N: 6, SHA: gone, Missing: true}, {N: 7, SHA: r7, Base: up3},
		{N: 8, SHA: gone, Base: up3}, {N: 9, SHA: r9, Base: up3},
	}
	tests := []struct {
		name    string
		revs    []tracker.Revision
		want    pushStat // of the last of revs
		wantErr bool     // whether it says why it could not be compared
	}{
		{name: "the first revision against its merge base", revs: revs[:1], want: pushStat{N: 1, Stat: git.Stat{Files: 1, Additions: 1}}},
		{name: "a push on the same base", revs: revs[:2], want: pushStat{N: 2, From: 1, Stat: git.Stat{Files: 1, Additions: 2}}},
		{name: "a rebase alone changes no file", revs: revs[:3], want: pushStat{N: 3, From: 2, Rebased: true}},
		{name: "a rebase with a change", revs: revs[:4], want: pushStat{N: 4, From: 3, Rebased: true, Stat: git.Stat{Files: 1, Additions: 1}}},
		{
			// Resolving it took out git's three conflict markers.
			name: "a replay with a conflict", revs: revs[:5],
			want: pushStat{N: 5, From: 4, Rebased: true, Conflicts: 1, Stat: git.Stat{Files: 1, Deletions: 3}},
		},
		{name: "a revision GitHub dropped is not compared", revs: revs[:6], want: pushStat{N: 6, Missing: true}},
		{name: "the next revision pairs with the one before the dropped one", revs: revs[:7], want: pushStat{N: 7, From: 5, Stat: git.Stat{Files: 1, Additions: 1}}},
		{name: "a revision the mirror lacks says why", revs: revs[:8], want: pushStat{N: 8, From: 7}, wantErr: true},
		{name: "the next revision pairs with the one before the one the mirror lacks", revs: revs, want: pushStat{N: 9, From: 7, Stat: git.Stat{Files: 1, Additions: 1}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			stats, err := pushStats(context.Background(), g.repo, tt.revs, git.DiffOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if len(stats) != len(tt.revs) {
				t.Fatalf("%d stats for %d revisions", len(stats), len(tt.revs))
			}
			got := stats[len(stats)-1]
			if (got.Error != "") != tt.wantErr {
				t.Errorf("error %q, want one: %v", got.Error, tt.wantErr)
			}
			got.Effort, got.Error = tracker.Effort{}, ""
			if got != tt.want {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestMarkViewed(t *testing.T) {
	const a, b = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const reviewed, mergeBase, other = "cccccccccccccccccccccccccccccccccccccccc", "dddddddddddddddddddddddddddddddddddddddd", "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	stored := func() map[string][]string { return map[string][]string{"f": {a}} }
	storedRange := func() map[string][]string { return map[string][]string{"h": {a + ".." + b}} }
	tests := []struct {
		name       string
		path       string
		body       string
		wantCode   int
		wantViewed map[string][]string
		wantRange  map[string][]string
	}{
		{name: "mark from the base", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","from":"base","viewed":true}`, wantCode: http.StatusOK, wantViewed: map[string][]string{"f": {a}, "g": {b}}, wantRange: storedRange()},
		{name: "mark from a revision's merge base", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","from":"` + mergeBase + `","viewed":true}`, wantCode: http.StatusOK, wantViewed: map[string][]string{"f": {a}, "g": {b}}, wantRange: storedRange()},
		{name: "mark from the revision marked reviewed", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","from":"` + reviewed + `","viewed":true}`, wantCode: http.StatusOK, wantViewed: map[string][]string{"f": {a}, "g": {b}}, wantRange: storedRange()},
		{name: "mark from another revision holds for the range", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","oldBlob":"` + a + `","from":"` + other + `","viewed":true}`, wantCode: http.StatusOK, wantViewed: stored(), wantRange: map[string][]string{"g": {a + ".." + b}, "h": {a + ".." + b}}},
		{name: "mark in a commit holds for the range", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","oldBlob":"` + a + `","viewed":true}`, wantCode: http.StatusOK, wantViewed: stored(), wantRange: map[string][]string{"g": {a + ".." + b}, "h": {a + ".." + b}}},
		{name: "mark at another blob keeps the first", path: "o/r/1", body: `{"path":"f","blob":"` + b + `","from":"base","viewed":true}`, wantCode: http.StatusOK, wantViewed: map[string][]string{"f": {a, b}}, wantRange: storedRange()},
		{name: "mark again at the same blob", path: "o/r/1", body: `{"path":"f","blob":"` + a + `","from":"base","viewed":true}`, wantCode: http.StatusOK, wantViewed: stored(), wantRange: storedRange()},
		{name: "clear", path: "o/r/1", body: `{"path":"f","blob":"` + a + `"}`, wantCode: http.StatusOK, wantRange: storedRange()},
		{name: "clear another blob keeps the mark", path: "o/r/1", body: `{"path":"f","blob":"` + b + `"}`, wantCode: http.StatusOK, wantViewed: stored(), wantRange: storedRange()},
		{name: "clear a range mark", path: "o/r/1", body: `{"path":"h","blob":"` + b + `","oldBlob":"` + a + `"}`, wantCode: http.StatusOK, wantViewed: stored()},
		{name: "range mark without its left blob", path: "o/r/1", body: `{"path":"g","blob":"` + b + `","from":"` + other + `","viewed":true}`, wantCode: http.StatusBadRequest, wantViewed: stored(), wantRange: storedRange()},
		{name: "not a blob", path: "o/r/1", body: `{"path":"g","blob":"main","from":"base","viewed":true}`, wantCode: http.StatusBadRequest, wantViewed: stored(), wantRange: storedRange()},
		{name: "no path", path: "o/r/1", body: `{"blob":"` + b + `","from":"base","viewed":true}`, wantCode: http.StatusBadRequest, wantViewed: stored(), wantRange: storedRange()},
		{name: "not tracked", path: "o/r/2", body: `{"path":"g","blob":"` + b + `","from":"base","viewed":true}`, wantCode: http.StatusNotFound, wantViewed: stored(), wantRange: storedRange()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
				*p = tracker.PR{PRRef: ref, Reviewed: reviewed, Revisions: []tracker.Revision{{N: 1, SHA: reviewed, Base: mergeBase}}, Viewed: stored(), RangeViewed: storedRange()}
			}); err != nil {
				t.Fatal(err)
			}
			before, _ := store.Get(ref.Key())
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path+"/viewed", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store}, store).Handler().ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := reloaded.Get(ref.Key())
			if !maps.EqualFunc(got.Viewed, tt.wantViewed, slices.Equal) {
				t.Errorf("viewed %v, want %v", got.Viewed, tt.wantViewed)
			}
			if !maps.EqualFunc(got.RangeViewed, tt.wantRange, slices.Equal) {
				t.Errorf("range viewed %v, want %v", got.RangeViewed, tt.wantRange)
			}
			if !maps.EqualFunc(before.Viewed, stored(), slices.Equal) || !maps.EqualFunc(before.RangeViewed, storedRange(), slices.Equal) {
				t.Errorf("the copy read before changed to %v and %v", before.Viewed, before.RangeViewed)
			}
		})
	}
}

func TestMarkCommitViewed(t *testing.T) {
	const a, b, gone = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "cccccccccccccccccccccccccccccccccccccccc"
	tests := []struct {
		name     string
		path     string
		body     string
		wantCode int
		want     []string
	}{
		{name: "mark", path: "o/r/1/commits/" + b, body: `{"viewed":true}`, wantCode: http.StatusOK, want: []string{a, b}},
		{name: "mark again", path: "o/r/1/commits/" + a, body: `{"viewed":true}`, wantCode: http.StatusOK, want: []string{a}},
		{name: "clear", path: "o/r/1/commits/" + a, body: `{"viewed":false}`, wantCode: http.StatusOK},
		{name: "clear one not marked", path: "o/r/1/commits/" + b, body: `{}`, wantCode: http.StatusOK, want: []string{a}},
		{name: "not a commit of the pull request", path: "o/r/1/commits/" + gone, body: `{"viewed":true}`, wantCode: http.StatusNotFound, want: []string{a}},
		{name: "not a sha", path: "o/r/1/commits/main", body: `{"viewed":true}`, wantCode: http.StatusNotFound, want: []string{a}},
		{name: "bad body", path: "o/r/1/commits/" + b, body: `{`, wantCode: http.StatusBadRequest, want: []string{a}},
		{name: "not tracked", path: "o/r/2/commits/" + b, body: `{"viewed":true}`, wantCode: http.StatusNotFound, want: []string{a}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []tracker.Revision{{N: 1, SHA: b, Commits: []git.Commit{{SHA: a}, {SHA: b}}}}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { *p = tracker.PR{PRRef: ref, Revisions: revs, ViewedCommits: []string{a}} }); err != nil {
				t.Fatal(err)
			}
			before, _ := store.Get(ref.Key())
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path+"/viewed", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store}, store).Handler().ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			if got, _ := reloaded.Get(ref.Key()); !slices.Equal(got.ViewedCommits, tt.want) {
				t.Errorf("viewed commits %v, want %v", got.ViewedCommits, tt.want)
			}
			if !slices.Equal(before.ViewedCommits, []string{a}) {
				t.Errorf("the copy read before changed to %v", before.ViewedCommits)
			}
		})
	}
}

// TestViewedOnGitHub checks what GitHub hears of the Viewed marks, and what
// dejadiff takes of GitHub's: the marks of the whole file at the blob it has
// in the pull request's diff there, and those only.
func TestViewedOnGitHub(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"a.go": "a\n", "b.go": "b\n"})
	r1 := g.Commit(map[string]string{"a.go": "a1\n", "b.go": "b1\n"})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	blobOf := func(rev, path string) string { return strings.TrimSpace(g.Git("rev-parse", rev+":"+path)) }
	a, b, older := blobOf(r1, "a.go"), blobOf(r1, "b.go"), blobOf(base, "a.go")
	const other = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	mutationRe := regexp.MustCompile(`f(\d+): (\w+)\(`)
	tests := []struct {
		name   string
		call   string // the endpoint under the pull request
		body   string
		viewed map[string][]string
		nodeID string
		// What GitHub has: its head and the files' states, the head a mark
		// lands on, and the error it answers a mark with.
		head, markedAt, markErr string
		states                  map[string]string
		wantCode                int
		wantSent                []string
		wantViewed              map[string][]string
		wantNodeID              string
	}{
		{
			name: "mark of the whole file at its blob on GitHub goes there", call: "viewed", nodeID: "PR_1",
			body:     `{"path":"a.go","blob":"` + a + `","from":"base","viewed":true}`,
			wantCode: http.StatusOK, wantSent: []string{"mark a.go"}, wantViewed: map[string][]string{"a.go": {a}}, wantNodeID: "PR_1",
		},
		{
			name: "mark at an older blob stays here", call: "viewed", nodeID: "PR_1",
			body:     `{"path":"a.go","blob":"` + older + `","from":"base","viewed":true}`,
			wantCode: http.StatusOK, wantViewed: map[string][]string{"a.go": {older}}, wantNodeID: "PR_1",
		},
		{
			name: "mark in a range stays here", call: "viewed", nodeID: "PR_1",
			body:     `{"path":"a.go","blob":"` + a + `","oldBlob":"` + older + `","from":"` + other + `","viewed":true}`,
			wantCode: http.StatusOK, wantNodeID: "PR_1",
		},
		{
			name: "mark before GitHub was read stays here", call: "viewed",
			body:     `{"path":"a.go","blob":"` + a + `","from":"base","viewed":true}`,
			wantCode: http.StatusOK, wantViewed: map[string][]string{"a.go": {a}},
		},
		{
			name: "clearing a mark GitHub has clears it there", call: "viewed", nodeID: "PR_1", viewed: map[string][]string{"a.go": {a}},
			body:     `{"path":"a.go","blob":"` + a + `"}`,
			wantCode: http.StatusOK, wantSent: []string{"unmark a.go"}, wantNodeID: "PR_1",
		},
		{
			name: "mark GitHub refuses is not kept", call: "viewed", nodeID: "PR_1", markErr: "Resource not accessible by integration",
			body:     `{"path":"a.go","blob":"` + a + `","from":"base","viewed":true}`,
			wantCode: http.StatusBadGateway, wantSent: []string{"mark a.go"}, wantNodeID: "PR_1",
		},
		{
			name: "mark GitHub put on a newer head is taken back", call: "viewed", nodeID: "PR_1", markedAt: other,
			body:     `{"path":"a.go","blob":"` + a + `","from":"base","viewed":true}`,
			wantCode: http.StatusConflict, wantSent: []string{"mark a.go", "unmark a.go"}, wantNodeID: "PR_1",
		},
		{
			name: "first read sends dejadiff's marks and takes GitHub's", call: "viewed/sync",
			viewed: map[string][]string{"a.go": {older, a}}, states: map[string]string{"a.go": "UNVIEWED", "b.go": "VIEWED"},
			wantCode: http.StatusOK, wantSent: []string{"mark a.go"}, wantViewed: map[string][]string{"a.go": {older, a}, "b.go": {b}}, wantNodeID: "PR_1",
		},
		{
			name: "later reads take GitHub's marks at its blobs", call: "viewed/sync", nodeID: "PR_1",
			viewed: map[string][]string{"a.go": {older, a}}, states: map[string]string{"a.go": "UNVIEWED", "b.go": "VIEWED"},
			wantCode: http.StatusOK, wantViewed: map[string][]string{"a.go": {older}, "b.go": {b}}, wantNodeID: "PR_1",
		},
		{
			name: "later reads send a mark GitHub dismissed that a rebuild carried over", call: "viewed/sync", nodeID: "PR_1",
			viewed: map[string][]string{"a.go": {older, a}}, states: map[string]string{"a.go": "DISMISSED", "b.go": "DISMISSED"},
			wantCode: http.StatusOK, wantSent: []string{"mark a.go"}, wantViewed: map[string][]string{"a.go": {older, a}}, wantNodeID: "PR_1",
		},
		{
			name: "read while GitHub has a newer head changes nothing", call: "viewed/sync", head: other,
			viewed: map[string][]string{"a.go": {a}}, states: map[string]string{"a.go": "UNVIEWED", "b.go": "VIEWED"},
			wantCode: http.StatusOK, wantViewed: map[string][]string{"a.go": {a}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			head, markedAt := cmp.Or(tt.head, r1), cmp.Or(tt.markedAt, r1)
			var sent []string
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				if !strings.HasPrefix(query, "mutation") {
					var files []string
					for path, state := range tt.states {
						files = append(files, fmt.Sprintf(`{"path":%q,"viewerViewedState":%q}`, path, state))
					}
					return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefOid":%q,"files":{"pageInfo":{"hasNextPage":false},"nodes":[%s]}}}}}`,
						head, strings.Join(files, ","))
				}
				var answers []string
				for _, m := range mutationRe.FindAllStringSubmatch(query, -1) {
					sent = append(sent, fmt.Sprintf("%s %s", map[string]string{"markFileAsViewed": "mark", "unmarkFileAsViewed": "unmark"}[m[2]], vars["p"+m[1]]))
					answers = append(answers, fmt.Sprintf(`"f%s":{"pullRequest":{"headRefOid":%q}}`, m[1], markedAt))
				}
				if tt.markErr != "" && strings.Contains(query, " markFileAsViewed(") {
					return `{"data":null,"errors":[{"message":"` + tt.markErr + `"}]}`
				}
				return `{"data":{` + strings.Join(answers, ",") + `}}`
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
				*p = tracker.PR{PRRef: ref, Revisions: []tracker.Revision{{N: 1, SHA: r1, Base: base}}, Viewed: tt.viewed, NodeID: tt.nodeID}
			}); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/"+tt.call, strings.NewReader(cmp.Or(tt.body, "{}")))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store, ReposDir: reposDir}, store).Handler().ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if !slices.Equal(sent, tt.wantSent) {
				t.Errorf("GitHub got %q, want %q", sent, tt.wantSent)
			}
			got, _ := store.Get(ref.Key())
			if !maps.EqualFunc(got.Viewed, tt.wantViewed, slices.Equal) {
				t.Errorf("viewed %v, want %v", got.Viewed, tt.wantViewed)
			}
			if got.NodeID != tt.wantNodeID {
				t.Errorf("node id %q, want %q", got.NodeID, tt.wantNodeID)
			}
		})
	}
}

func TestGitHubURLRedirects(t *testing.T) {
	handler := NewServer(&tracker.Tracker{}, nil).Handler()
	// The page's scripts are at /assets/<name>.js, which reads as owner/repo.
	scripts, err := fs.Glob(web.Dist, "dist/assets/*.js")
	if err != nil || len(scripts) == 0 {
		t.Fatalf("no script in web/dist/assets: %v", err)
	}
	asset := strings.TrimPrefix(scripts[0], "dist/")
	tests := []struct {
		path     string
		wantCode int
		wantTo   string
	}{
		{path: "/acme/widgets/pull/12/files", wantCode: http.StatusFound, wantTo: "/#/pr/acme/widgets/12"},
		{path: "/acme/widgets", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/acme/widgets/pulls", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/acme/widgets.git", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/", wantCode: http.StatusOK},
		{path: "/" + asset, wantCode: http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost"+tt.path, nil))
			if rec.Code != tt.wantCode || rec.Header().Get("Location") != tt.wantTo {
				t.Errorf("got %d to %q, want %d to %q", rec.Code, rec.Header().Get("Location"), tt.wantCode, tt.wantTo)
			}
		})
	}
}

func TestPendingUpdates(t *testing.T) {
	repo := github.RepoRef{Owner: "o", Repo: "r"}
	pr := func(n int, author string, mutate func(*tracker.PR)) tracker.PR {
		p := tracker.PR{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: n}, Title: fmt.Sprintf("PR %d", n), State: "OPEN", Author: author, Revisions: []tracker.Revision{{N: 1, SHA: "a"}, {N: 2, SHA: "b"}}, ForcePushes: 1}
		mutate(&p)
		return p
	}
	sum := func(n int, author string, requested ...string) github.PRSummary {
		return github.PRSummary{Number: n, Title: fmt.Sprintf("PR %d", n), State: "OPEN", Author: author, HeadOID: "b", ForcePushes: 1, Requested: requested}
	}
	later := func(s github.PRSummary) github.PRSummary { s.UpdatedAt = time.Unix(10, 0); return s }
	replied := func(s github.PRSummary) github.PRSummary { s.Waiting, s.WaitingAt = 2, time.Unix(20, 0); return s }
	pushed := func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "a", ForcePushes: 1} }
	seenAt := func(sec int64) func(*tracker.PR) {
		return func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "b", ForcePushes: 1, At: time.Unix(sec, 0)} }
	}
	tests := []struct {
		name    string
		listed  []github.PRSummary
		tracked []tracker.PR
		me      string
		want    []string // key:reason, in order
	}{
		{name: "never opened", tracked: []tracker.PR{pr(1, "bob", func(*tracker.PR) {})}, me: "alice"},
		{name: "opened at the head", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "b", ForcePushes: 1} })}, me: "alice"},
		{name: "pushed since opened", tracked: []tracker.PR{pr(1, "bob", pushed)}, me: "alice", want: []string{"o/r#1:updated"}},
		{name: "force pushed since opened", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "b"} })}, me: "alice", want: []string{"o/r#1:updated"}},
		{name: "pushed since your review", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { pushed(p); p.Reviewed = "a" })}, me: "alice", want: []string{"o/r#1:changed"}},
		{name: "reviewed, opened since the push", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "b", ForcePushes: 1}; p.Reviewed = "a" })}, me: "alice"},
		{name: "closed", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { pushed(p); p.State = "MERGED" })}, me: "alice"},
		{name: "draft", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { pushed(p); p.Draft = true })}, me: "alice"},
		{name: "your own", tracked: []tracker.PR{pr(1, "Alice", pushed)}, me: "alice"},
		{name: "snoozed", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { pushed(p); p.Snooze = tracker.Snooze{Head: "b"} })}, me: "alice"},
		{name: "snoozed, pushed since", tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { pushed(p); p.Snooze = tracker.Snooze{Head: "a"} })}, me: "alice", want: []string{"o/r#1:updated"}},
		{name: "no login leaves your own in", tracked: []tracker.PR{pr(1, "alice", pushed)}, want: []string{"o/r#1:updated"}},
		{name: "review asked, never tracked", listed: []github.PRSummary{sum(1, "bob", "Alice")}, me: "alice", want: []string{"o/r#1:review"}},
		{name: "review asked, opened at the head", listed: []github.PRSummary{sum(1, "bob", "alice")}, tracked: []tracker.PR{pr(1, "bob", func(p *tracker.PR) { p.Seen = tracker.Seen{Head: "b", ForcePushes: 1} })}, me: "alice"},
		{name: "review asked, pushed since opened", listed: []github.PRSummary{sum(1, "bob", "alice")}, tracked: []tracker.PR{pr(1, "bob", pushed)}, me: "alice", want: []string{"o/r#1:review"}},
		{name: "review asked of a team only", listed: []github.PRSummary{sum(1, "bob", "o/core")}, me: "alice"},
		{name: "review asked with no login", listed: []github.PRSummary{sum(1, "bob", "alice")}},
		{name: "replies wait, never opened", listed: []github.PRSummary{replied(sum(1, "bob"))}, me: "alice", want: []string{"o/r#1:waiting"}},
		{name: "replies wait on your own", listed: []github.PRSummary{replied(sum(1, "alice"))}, tracked: []tracker.PR{pr(1, "alice", seenAt(10))}, me: "alice", want: []string{"o/r#1:waiting"}},
		{name: "replies wait on a draft", listed: []github.PRSummary{func() github.PRSummary { s := replied(sum(1, "bob")); s.Draft = true; return s }()}, me: "alice", want: []string{"o/r#1:waiting"}},
		{name: "replies wait on a snoozed one", listed: []github.PRSummary{replied(sum(1, "alice"))}, tracked: []tracker.PR{pr(1, "alice", func(p *tracker.PR) { seenAt(10)(p); p.Snooze = tracker.Snooze{Head: "b"} })}, me: "alice"},
		{name: "replies wait, opened since", listed: []github.PRSummary{replied(sum(1, "alice"))}, tracked: []tracker.PR{pr(1, "alice", seenAt(30))}, me: "alice"},
		{name: "replies wait and pushed since opened", listed: []github.PRSummary{replied(sum(1, "bob"))}, tracked: []tracker.PR{pr(1, "bob", pushed)}, me: "alice", want: []string{"o/r#1:waiting"}},
		{name: "review asked and replies wait", listed: []github.PRSummary{replied(sum(1, "bob", "alice"))}, me: "alice", want: []string{"o/r#1:review"}},
		{
			name:    "a tracked one the listing has no longer falls back to what was stored",
			listed:  []github.PRSummary{sum(1, "bob")},
			tracked: []tracker.PR{pr(2, "bob", pushed)},
			me:      "alice", want: []string{"o/r#2:updated"},
		},
		{
			name:    "reviews asked first, then the most recently updated",
			listed:  []github.PRSummary{sum(1, "bob"), later(sum(2, "carol")), sum(3, "dan", "alice"), sum(4, "erin")},
			tracked: []tracker.PR{pr(1, "bob", pushed), pr(2, "carol", pushed), pr(4, "erin", func(p *tracker.PR) { pushed(p); p.Reviewed = "a" })},
			me:      "alice",
			want:    []string{"o/r#3:review", "o/r#4:changed", "o/r#2:updated", "o/r#1:updated"},
		},
		{
			name:    "replies come after the reviews asked and before the pushes",
			listed:  []github.PRSummary{sum(1, "bob"), sum(2, "carol", "alice"), replied(sum(3, "alice"))},
			tracked: []tracker.PR{pr(1, "bob", pushed)},
			me:      "alice",
			want:    []string{"o/r#2:review", "o/r#3:waiting", "o/r#1:updated"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			listed := map[github.RepoRef][]github.PRSummary{}
			if tt.listed != nil {
				listed[repo] = tt.listed
			}
			var got []string
			for _, u := range pendingUpdates(listed, tt.tracked, tt.me) {
				got = append(got, u.Key()+":"+u.Reason)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestStackEntries(t *testing.T) {
	pr := func(n int, base, head string) github.PRSummary {
		return github.PRSummary{Number: n, Title: fmt.Sprintf("PR %d", n), Author: "alice", BaseRef: base, HeadRef: head, Draft: n == 3}
	}
	entry := func(n int) stackEntry {
		return stackEntry{Number: n, Title: fmt.Sprintf("PR %d", n), Author: "alice", Draft: n == 3}
	}
	tests := []struct {
		name   string
		prs    []github.PRSummary
		number int
		want   []stackEntry
	}{
		{name: "in no stack", prs: []github.PRSummary{pr(1, "main", "a"), pr(2, "main", "b")}, number: 1, want: nil},
		{
			name:   "middle of a stack names every member, bottom first",
			prs:    []github.PRSummary{pr(3, "b", "c"), pr(1, "main", "a"), pr(2, "a", "b"), pr(9, "main", "z")},
			number: 2,
			want:   []stackEntry{entry(1), entry(2), entry(3)},
		},
		{
			name:   "one branch of a branching stack leaves the other out",
			prs:    []github.PRSummary{pr(1, "main", "a"), pr(4, "a", "d"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 4,
			want:   []stackEntry{entry(1), entry(4)},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			byNumber := map[int]github.PRSummary{}
			for _, p := range tt.prs {
				byNumber[p.Number] = p
			}
			if got := stackEntries(newStackIndex(tt.prs), byNumber, tt.number); !slices.Equal(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestListedDropsCommits(t *testing.T) {
	tests := []struct {
		name string
		pr   tracker.PR
	}{
		{name: "no revisions", pr: tracker.PR{Number: 1}},
		{name: "commits of every revision", pr: tracker.PR{Number: 2, Revisions: []tracker.Revision{
			{N: 1, SHA: "a", Commits: []git.Commit{{SHA: "a"}}}, {N: 2, SHA: "b", Commits: []git.Commit{{SHA: "a"}, {SHA: "b"}}}}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := tt.pr.Listed()
			for i, r := range got.Revisions {
				if r.Commits != nil || r.SHA != tt.pr.Revisions[i].SHA || r.N != tt.pr.Revisions[i].N {
					t.Errorf("revision %d is %+v, want r%d %s without commits", i, r, tt.pr.Revisions[i].N, tt.pr.Revisions[i].SHA)
				}
			}
			for i, r := range tt.pr.Revisions {
				if r.Commits == nil {
					t.Errorf("revision %d of the stored pull request lost its commits", i)
				}
			}
		})
	}
}

func TestMarkBaseTouched(t *testing.T) {
	tests := []struct {
		name        string
		upstream    map[string]string // what the base branch changed between the two merge bases
		files       []git.FileChange  // the files of the diff
		wantFiles   int
		wantTouched []string
	}{
		{
			name:        "a file of the diff the base changed too is named",
			upstream:    map[string]string{"f": "f2\n", "h": "h2\n"},
			files:       []git.FileChange{{Old: "f", New: "f"}, {Old: "k", New: "k"}},
			wantFiles:   2,
			wantTouched: []string{"f"},
		},
		{
			name:        "a renamed file counts by its old path",
			upstream:    map[string]string{"g": "g2\n"},
			files:       []git.FileChange{{Old: "g", New: "moved/g"}},
			wantFiles:   1,
			wantTouched: []string{"moved/g"},
		},
		{
			name:      "the base changed none of the diff's files",
			upstream:  map[string]string{"h": "h2\n"},
			files:     []git.FileChange{{Old: "f", New: "f"}},
			wantFiles: 1,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			oldBase := g.Commit(map[string]string{"f": "f\n", "g": "g\n", "h": "h\n"})
			newBase := g.Commit(tt.upstream)
			resp := tracker.DiffResponse{Files: tt.files}
			if err := markBaseTouched(t.Context(), g.repo, oldBase, newBase, &resp); err != nil {
				t.Fatal(err)
			}
			if resp.BaseFiles != tt.wantFiles || !slices.Equal(resp.BaseTouched, tt.wantTouched) {
				t.Errorf("got %d files, touched %q; want %d, %q", resp.BaseFiles, resp.BaseTouched, tt.wantFiles, tt.wantTouched)
			}
		})
	}
}

func TestLocalOnlyHosts(t *testing.T) {
	tests := []struct {
		host string
		want int
	}{
		{host: "localhost:7777", want: http.StatusOK},
		{host: "127.0.0.1:7777", want: http.StatusOK},
		{host: "[::1]:7777", want: http.StatusOK},
		{host: "dejadiff.localhost:7777", want: http.StatusOK},
		{host: "dejadiff.localhost", want: http.StatusOK},
		{host: "example.com", want: http.StatusForbidden},
		{host: "evil.localhost.example.com", want: http.StatusForbidden},
		{host: "notlocalhost:7777", want: http.StatusForbidden},
		{host: "192.168.1.2:7777", want: http.StatusForbidden},
	}
	handler := localOnly(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	for _, tt := range tests {
		t.Run(tt.host, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.Host = tt.host
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Errorf("Host %q: got %d, want %d", tt.host, rec.Code, tt.want)
			}
			if h := rec.Header(); tt.want == http.StatusOK && (h.Get("X-Frame-Options") != "DENY" || h.Get("Content-Security-Policy") != "frame-ancestors 'none'") {
				t.Errorf("another page may frame it: %v", h)
			}
		})
	}
}
