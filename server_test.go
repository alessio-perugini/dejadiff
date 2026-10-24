package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestOpenPRsPage(t *testing.T) {
	// 30 open pull requests, #30 most recently updated. Odd ones are labelled
	// bug, multiples of 3 sign-it; alice wrote the even ones; multiples of 5
	// are drafts; multiples of 4 were never force-pushed.
	g := fakeGitHub(t, func(string, map[string]any) string {
		var nodes []string
		for n := 30; n >= 1; n-- {
			var labels []string
			if n%2 == 1 {
				labels = append(labels, `{"name":"bug :bug:","color":"d73a4a"}`)
			}
			if n%3 == 0 {
				labels = append(labels, `{"name":"sign-it","color":"0e8a16"}`)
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
	// #3 was reviewed at an older head, #6 at its current one; #999 is closed.
	for n, reviewed := range map[int]string{3: "old", 6: "h6", 999: ""} {
		ref := PRRef{Owner: "o", Repo: "r", Number: n}
		if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef, p.State, p.Reviewed = ref, "OPEN", reviewed }); err != nil {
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
		{name: "every label", path: "o/r/open?label=bug+:bug:&label=sign-it", wantPage: 1, wantPages: 1, wantTotal: 5, wantFirst: 27, wantRows: 5},
		{name: "author", path: "o/r/open?author=Alice", wantPage: 1, wantPages: 1, wantTotal: 15, wantFirst: 30, wantRows: 15},
		{name: "drafts", path: "o/r/open?draft=draft", wantPage: 1, wantPages: 1, wantTotal: 6, wantFirst: 30, wantRows: 6},
		{name: "ready for review", path: "o/r/open?draft=ready", wantPage: 1, wantPages: 1, wantTotal: 24, wantFirst: 29, wantRows: 24},
		{name: "force-pushed", path: "o/r/open?forced=1", wantPage: 1, wantPages: 1, wantTotal: 23, wantFirst: 30, wantRows: 23},
		{name: "new since my review", path: "o/r/open?unseen=1", wantPage: 1, wantPages: 1, wantTotal: 1, wantFirst: 3, wantRows: 1},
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
			if labels != "[{{bug :bug: d73a4a} 15} {{sign-it 0e8a16} 10}]" || fmt.Sprint(got.Authors) != "[alice bob]" {
				t.Errorf("labels %s, authors %v", labels, got.Authors)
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
		{path: "/fiskaly/meta/pull/12/files", wantCode: http.StatusFound, wantTo: "/#/pr/fiskaly/meta/12"},
		{path: "/fiskaly/meta", wantCode: http.StatusFound, wantTo: "/#/r/fiskaly/meta"},
		{path: "/fiskaly/meta/pulls", wantCode: http.StatusFound, wantTo: "/#/r/fiskaly/meta"},
		{path: "/fiskaly/meta.git", wantCode: http.StatusFound, wantTo: "/#/r/fiskaly/meta"},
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
