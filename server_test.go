package main

import (
	"cmp"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOpenPRsPage(t *testing.T) {
	// 30 open pull requests, #30 most recently updated. Odd ones are labelled
	// bug, multiples of 3 feature; alice wrote the even ones; multiples of 5
	// are drafts; multiples of 4 were never force-pushed.
	g := fakeGitHub(t, func(string, map[string]any) string {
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
			nodes = append(nodes, fmt.Sprintf(`{"number":%d,"title":"PR %d","isDraft":%t,"author":{"login":%q},"headRefName":"branch-%d",`+
				`"headRefOid":"h%d","updatedAt":"2026-10-24T10:%02d:00Z","labels":{"nodes":[%s]},"timelineItems":{"filteredCount":%d}}`,
				n, n, n%5 == 0, author, n, n, n, strings.Join(labels, ","), n%4))
		}
		return `{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[` + strings.Join(nodes, ",") + `]}}}}`
	})
	store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	// #3 was reviewed at an older head, #6 at its current one; #999 is
	// closed. #6 was last opened at its current head, #9 before a force push
	// back to the same head and #12 before a push.
	tracked := []struct {
		n        int
		reviewed string
		seen     Seen
	}{
		{n: 3, reviewed: "old"},
		{n: 6, reviewed: "h6", seen: Seen{Head: "h6", ForcePushes: 2}},
		{n: 9, seen: Seen{Head: "h9", ForcePushes: 0}},
		{n: 12, seen: Seen{Head: "h11", ForcePushes: 0}},
		{n: 999},
	}
	for _, tr := range tracked {
		ref := PRRef{Owner: "o", Repo: "r", Number: tr.n}
		if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef, p.State, p.Reviewed, p.Seen = ref, "OPEN", tr.reviewed, tr.seen }); err != nil {
			t.Fatal(err)
		}
	}
	handler := NewServer(&Tracker{gh: g, store: store}, store).Handler()

	tests := []struct {
		name      string
		path      string
		wantPage  int
		wantPages int
		wantTotal int
		wantFirst int
		wantRows  int
	}{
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
		{name: "new since my review", path: "o/r/open?unreviewed=1", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 3, wantRows: 1},
		{name: "text in the title", path: "o/r/open?q=pr+1", wantPage: 1, wantPages: 1, wantTotal: 11, wantFirst: 19, wantRows: 11},
		{name: "number and branch", path: "o/r/open?q=branch-27", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 27, wantRows: 1},
		{name: "nothing matches", path: "o/r/open?q=nope", wantPage: 1, wantPages: 1, wantTotal: 0, wantRows: 0},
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
				len(got.PRs) != tt.wantRows || first != tt.wantFirst {
				t.Errorf("page %d/%d, %d of %d open, %d rows from #%d; want page %d/%d, %d of 30, %d rows from #%d",
					got.Page, got.Pages, got.Total, got.Open, len(got.PRs), first,
					tt.wantPage, tt.wantPages, tt.wantTotal, tt.wantRows, tt.wantFirst)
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

func TestOpenPRsOffline(t *testing.T) {
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	// #1 was last pushed at 10:05, then GitHub dropped a revision before
	// dejadiff saw it; #2 at 10:02; #3 got merged; x/y#4 is of another repository.
	tracked := []PR{
		{PRRef: PRRef{Owner: "o", Repo: "r", Number: 1}, State: "OPEN", ForcePushes: 1,
			Revisions: []Revision{{SHA: "h1a", At: at(5)}, {SHA: "h1b", Missing: true}}},
		{PRRef: PRRef{Owner: "o", Repo: "r", Number: 2}, State: "OPEN", Revisions: []Revision{{SHA: "h2", At: at(2)}}},
		{PRRef: PRRef{Owner: "o", Repo: "r", Number: 3}, State: "MERGED", Revisions: []Revision{{SHA: "h3", At: at(3)}}},
		{PRRef: PRRef{Owner: "x", Repo: "y", Number: 4}, State: "OPEN", Revisions: []Revision{{SHA: "h4", At: at(4)}}},
	}
	for _, pr := range tracked {
		if _, err := store.Upsert(pr.Key(), func(p *PR) { *p = pr }); err != nil {
			t.Fatal(err)
		}
	}
	// GitHub listed #5 and #1 an hour ago, and a sync expired that listing since.
	old := openList{prs: []PRSummary{{Number: 5, State: "OPEN", HeadOID: "h5"}, {Number: 1, State: "OPEN", HeadOID: "h1b"}}, at: time.Now().Add(-time.Hour), expired: time.Now()}

	tests := []struct {
		name       string
		repo       string
		listing    *openList
		wantStatus int
		want       string // number@head:forcePushes:updated of each row
		wantClosed []int
	}{
		{name: "latest listing, however old", repo: "o/r", listing: &old, wantStatus: http.StatusOK, want: "5@h5:0:0 1@h1b:0:0", wantClosed: []int{3, 2}},
		{name: "latest listing with nothing open", repo: "o/r", listing: &openList{at: time.Now().Add(-time.Hour)}, wantStatus: http.StatusOK, wantClosed: []int{3, 2, 1}},
		{name: "before the first listing, the tracked ones last synced open", repo: "o/r", wantStatus: http.StatusOK, want: "1@h1b:1:5 2@h2:0:2", wantClosed: []int{3}},
		{name: "sync before the first listing", repo: "o/r", listing: &openList{expired: time.Now()}, wantStatus: http.StatusOK, want: "1@h1b:1:5 2@h2:0:2", wantClosed: []int{3}},
		{name: "nothing known", repo: "o/none", wantStatus: http.StatusNoContent},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tracker := &Tracker{store: store, gh: fakeGitHub(t, func(query string, _ map[string]any) string {
				t.Errorf("asked GitHub offline: %s", query)
				return `{}`
			})}
			if tt.listing != nil {
				tracker.lists = map[RepoRef]openList{{Owner: "o", Repo: "r"}: *tt.listing}
			}
			rec := httptest.NewRecorder()
			NewServer(tracker, store).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/"+tt.repo+"/open?offline=1", nil))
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
				rows = append(rows, fmt.Sprintf("%d@%s:%d:%d", p.Number, p.HeadOID, p.ForcePushes, p.UpdatedAt.Minute()))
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
		wantSeen    Seen
	}{
		{name: "current head", path: "o/r/1", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusOK, wantSeen: Seen{Head: "b", ForcePushes: 1}},
		{name: "older revision the page still shows", path: "o/r/1", body: `{"head":"a","forcePushes":0}`, wantCode: http.StatusOK, wantSeen: Seen{Head: "a"}},
		{name: "names in another case", path: "O/R/1", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusOK, wantSeen: Seen{Head: "b", ForcePushes: 1}},
		{name: "not a revision", path: "o/r/1", body: `{"head":"c","forcePushes":1}`, wantCode: http.StatusBadRequest},
		{name: "revision GitHub dropped", path: "o/r/1", body: `{"head":"gone","forcePushes":1}`, wantCode: http.StatusBadRequest},
		{name: "no head", path: "o/r/1", body: `{}`, wantCode: http.StatusBadRequest},
		{name: "untracked pull request", path: "o/r/2", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusNotFound},
		{name: "cross-site form post", path: "o/r/1", contentType: "text/plain", body: `{"head":"b","forcePushes":1}`, wantCode: http.StatusUnsupportedMediaType},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []Revision{{N: 1, SHA: "gone", Missing: true}, {N: 2, SHA: "a"}, {N: 3, SHA: "b"}}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { *p = PR{PRRef: ref, Revisions: revs, ForcePushes: 1, Reviewed: "a"} }); err != nil {
				t.Fatal(err)
			}
			handler := NewServer(&Tracker{store: store}, store).Handler()

			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path+"/seen", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", cmp.Or(tt.contentType, "application/json"))
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			reloaded, err := LoadStore(path)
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

func TestMarkReviewed(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"f": "a\n"})
	r1 := g.commit(map[string]string{"f": "a\nb\n"})
	r2 := g.commit(map[string]string{"g": "x\ny\nz\n"})
	reposDir := t.TempDir()
	g.git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	// gone is a revision the mirror does not have, so nothing compares to it.
	const gone = "1111111111111111111111111111111111111111"
	stale := SinceReview{From: "older", To: r1, Effort: Effort{Level: "XL"}}
	tests := []struct {
		name         string
		body         string
		wantCode     int
		wantReviewed string
		wantSince    SinceReview
	}{
		{
			name: "older revision", body: `{"sha":"` + r1 + `"}`, wantCode: http.StatusOK, wantReviewed: r1,
			wantSince: SinceReview{From: r1, To: r2, Effort: Effort{Level: "XS", Minutes: 2, Additions: 3, Files: 1}},
		},
		{name: "head", body: `{"sha":"` + r2 + `"}`, wantCode: http.StatusOK, wantReviewed: r2},
		{name: "cleared", body: `{"sha":""}`, wantCode: http.StatusOK},
		{name: "estimate that fails keeps the mark", body: `{"sha":"` + gone + `"}`, wantCode: http.StatusOK, wantReviewed: gone},
		{name: "not a revision", body: `{"sha":"c"}`, wantCode: http.StatusBadRequest, wantSince: stale},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: gone, Base: base}, {N: 3, SHA: r2, Base: base}}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { *p = PR{PRRef: ref, Revisions: revs, SinceReview: stale} }); err != nil {
				t.Fatal(err)
			}
			handler := NewServer(&Tracker{store: store, reposDir: reposDir}, store).Handler()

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

func TestGitHubURLRedirects(t *testing.T) {
	handler := NewServer(&Tracker{}, nil).Handler()
	tests := []struct {
		path     string
		wantCode int
		wantTo   string
	}{
		{path: "/acme/widgets/pull/12/files", wantCode: http.StatusFound, wantTo: "/#/pr/acme/widgets/12"},
		{path: "/acme/widgets", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/acme/widgets/pulls", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/acme/widgets.git", wantCode: http.StatusFound, wantTo: "/#/r/acme/widgets"},
		{path: "/app.js", wantCode: http.StatusOK},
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
