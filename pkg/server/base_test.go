package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestBaseView(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"pr.go": "p\n", "dropped.go": "d\n", "shared.go": "1\n2\n3\n", "other.go": "o\n"})
	r1 := g.Commit(map[string]string{"pr.go": "P\n", "dropped.go": "D\n"})
	g.Checkout(base)
	b1 := g.Commit(map[string]string{"dropped.go": "d base\n", "other.go": "O\n"})
	b2 := g.Commit(map[string]string{"shared.go": "1\n2b\n3\n"})
	b3 := g.Commit(map[string]string{"other.go": "O again\n"})
	r2 := g.Commit(map[string]string{"pr.go": "P\n", "shared.go": "1\n2b\n3\n4\n"})
	r3 := g.Commit(map[string]string{"pr.go": "P!\n"})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
		p.PRRef = ref
		p.Revisions = []tracker.Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: b3}, {N: 3, SHA: r3, Base: b3}}
	}); err != nil {
		t.Fatal(err)
	}
	handler := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).Handler()

	tests := []struct {
		name        string
		query       string
		wantStatus  int
		wantFiles   []string
		wantCommits []string
	}{
		{
			name: "rebased: the files either revision changes, with the base commits that touched them", query: "from=1&to=2",
			wantStatus: http.StatusOK, wantFiles: []string{"dropped.go", "shared.go"}, wantCommits: []string{b1, b2},
		},
		{name: "same merge base", query: "from=2&to=3", wantStatus: http.StatusBadRequest},
		{name: "unknown revision", query: "from=9&to=2", wantStatus: http.StatusBadRequest},
		{name: "no revision", query: "to=2", wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/base?"+tt.query, nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			if tt.wantStatus != http.StatusOK {
				return
			}
			var got baseResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var files, commits []string
			for _, f := range got.Files {
				files = append(files, f.New)
			}
			for _, c := range got.Commits {
				commits = append(commits, c.SHA)
			}
			if got.From != base || got.To != b3 {
				t.Errorf("from %s to %s, want %s to %s", got.From, got.To, base, b3)
			}
			if !reflect.DeepEqual(files, tt.wantFiles) {
				t.Errorf("files %v, want %v", files, tt.wantFiles)
			}
			if !reflect.DeepEqual(commits, tt.wantCommits) {
				t.Errorf("commits %v, want %v", commits, tt.wantCommits)
			}
		})
	}
}
