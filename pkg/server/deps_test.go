package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestLockChangesEndpoint(t *testing.T) {
	g := newTestRepo(t)
	old := g.Commit(map[string]string{"go.sum": "golang.org/x/net v0.20.0 h1:a=\n", "main.go": "package main\n"})
	head := g.Commit(map[string]string{"go.sum": "golang.org/x/net v0.21.0 h1:b=\n"})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
		t.Fatal(err)
	}
	handler := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).Handler()
	oldBlob, newBlob := g.Git("rev-parse", old+":go.sum"), g.Git("rev-parse", head+":go.sum")
	tests := []struct {
		name       string
		path       string
		old, new   string
		wantStatus int
		want       string
	}{
		{name: "a bump", path: "go.sum", old: oldBlob, new: newBlob,
			want: `{"changes":[{"name":"golang.org/x/net","change":"updated","old":["v0.20.0"],"new":["v0.21.0"]}]}`},
		{name: "added", path: "go.sum", old: git.NullBlob, new: newBlob,
			want: `{"changes":[{"name":"golang.org/x/net","change":"added","new":["v0.21.0"]}]}`},
		{name: "not a lock file", path: "main.go", old: oldBlob, new: newBlob, wantStatus: http.StatusBadRequest},
		{name: "a blob that is not an id", path: "go.sum", old: "HEAD", new: newBlob, wantStatus: http.StatusBadRequest},
		{name: "a lock file that does not parse", path: "package-lock.json", old: oldBlob, new: newBlob, wantStatus: http.StatusUnprocessableEntity},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q := url.Values{"path": {tt.path}, "old": {tt.old}, "new": {tt.new}}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/deps?"+q.Encode(), nil))
			if want := max(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				return
			}
			var got, want any
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			_ = json.Unmarshal([]byte(tt.want), &want)
			if !reflect.DeepEqual(got, want) {
				t.Errorf("got %s, want %s", strings.TrimSpace(rec.Body.String()), tt.want)
			}
		})
	}
}
