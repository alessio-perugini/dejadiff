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
)

func TestOpenPRsPage(t *testing.T) {
	// 30 open pull requests, #30 most recently updated first.
	g := fakeGitHub(t, func(string, map[string]any) string {
		var nodes []string
		for n := 30; n >= 1; n-- {
			nodes = append(nodes, fmt.Sprintf(`{"number":%d,"title":"PR %d","headRefOid":"h%d","updatedAt":"2026-10-24T10:00:00Z"}`, n, n, n))
		}
		return `{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[` + strings.Join(nodes, ",") + `]}}}}`
	})
	store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{3, 999} {
		if _, err := store.Upsert(PRRef{Owner: "o", Repo: "r", Number: n}.Key(), func(p *PR) {
			p.PRRef, p.State = PRRef{Owner: "o", Repo: "r", Number: n}, "OPEN"
		}); err != nil {
			t.Fatal(err)
		}
	}
	handler := NewServer(&Tracker{gh: g, store: store}, store).Handler()

	tests := []struct {
		repo        string
		page        string
		wantPage    int
		wantFirst   int
		wantRows    int
		wantTracked []int
	}{
		{page: "1", wantPage: 1, wantFirst: 30, wantRows: 25},
		{page: "2", wantPage: 2, wantFirst: 5, wantRows: 5, wantTracked: []int{3}},
		{page: "9", wantPage: 2, wantFirst: 5, wantRows: 5, wantTracked: []int{3}},
		{page: "", wantPage: 1, wantFirst: 30, wantRows: 25},
		{repo: "O/R", page: "2", wantPage: 2, wantFirst: 5, wantRows: 5, wantTracked: []int{3}},
	}
	for _, tt := range tests {
		t.Run(tt.repo+" page "+tt.page, func(t *testing.T) {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/"+cmp.Or(tt.repo, "o/r")+"/open?page="+tt.page, nil)
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var got openPage
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var tracked []int
			for _, row := range got.PRs {
				if row.Tracked != nil {
					tracked = append(tracked, row.Number)
				}
			}
			if got.Page != tt.wantPage || got.Pages != 2 || got.Total != 30 || len(got.PRs) != tt.wantRows ||
				got.PRs[0].Number != tt.wantFirst || fmt.Sprint(tracked) != fmt.Sprint(tt.wantTracked) {
				t.Errorf("page %d/%d of %d, %d rows from #%d, tracked %v; want page %d/2 of 30, %d rows from #%d, tracked %v",
					got.Page, got.Pages, got.Total, len(got.PRs), got.PRs[0].Number, tracked,
					tt.wantPage, tt.wantRows, tt.wantFirst, tt.wantTracked)
			}
			if len(got.Closed) != 1 || got.Closed[0].Number != 999 {
				t.Errorf("closed = %+v, want only #999", got.Closed)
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
