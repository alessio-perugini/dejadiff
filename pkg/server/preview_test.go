package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// previewFixture is a pull request whose r1 changes an image, an SVG and a
// Markdown file, and whose r2, rebased onto a base that moved, changes the
// image again. stray is a commit of the mirror that is not the pull
// request's, and replay the tree r1 replays to onto the base of r2. Pull
// request 3 is c1 with base2 merged in: its base is base2, which is not the
// parent of c1.
type previewFixture struct {
	handler                             http.Handler
	base1, base2, c1, c2, stray, replay string
}

func newPreviewFixture(t *testing.T, gh *github.GitHub) previewFixture {
	t.Helper()
	g := newTestRepo(t)
	var f previewFixture
	f.base1 = g.Commit(map[string]string{
		"logo.png": "\x89PNG old", "same.png": "\x89PNG same", "icon.svg": `<svg xmlns="http://www.w3.org/2000/svg"/>`, "README.md": "# Old\n",
	})
	f.c1 = g.Commit(map[string]string{
		"logo.png": "\x89PNG r1", "icon.svg": `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`, "README.md": "# New #1\n",
	})
	g.Checkout(f.base1)
	f.base2 = g.Commit(map[string]string{"other.txt": "base moved\n"})
	f.c2 = g.Commit(map[string]string{"logo.png": "\x89PNG r2"})
	g.Checkout(f.base1)
	f.stray = g.Commit(map[string]string{"logo.png": "\x89PNG stray"})
	tree, _, err := g.repo.RebaseTree(context.Background(), f.base1, f.base2, f.c1)
	if err != nil {
		t.Fatal(err)
	}
	f.replay = tree
	merge := g.Git("commit-tree", "-m", "merge", "-p", f.c1, "-p", f.base2, f.c1+"^{tree}")
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
		p.PRRef = ref
		p.Revisions = []tracker.Revision{
			{N: 1, SHA: f.c1, Base: f.base1, Commits: []git.Commit{{SHA: f.c1}}},
			{N: 2, SHA: f.c2, Base: f.base2, Commits: []git.Commit{{SHA: f.c2}}},
		}
	}); err != nil {
		t.Fatal(err)
	}
	ref = github.PRRef{Owner: "o", Repo: "r", Number: 3}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
		p.PRRef = ref
		p.Revisions = []tracker.Revision{{N: 1, SHA: merge, Base: f.base2, Commits: []git.Commit{{SHA: f.c1}, {SHA: merge}}}}
	}); err != nil {
		t.Fatal(err)
	}
	f.handler = NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir, GH: gh}, store).Handler()
	return f
}

func TestBlob(t *testing.T) {
	f := newPreviewFixture(t, nil)
	tests := []struct {
		name       string
		pr         string
		from, to   string
		side, path string
		wantStatus int
		wantBody   string
		wantType   string
	}{
		{name: "new side of an image", from: f.base1, to: f.c1, side: "new", path: "logo.png", wantBody: "\x89PNG r1", wantType: "image/png"},
		{name: "old side of an image", from: f.base1, to: f.c1, side: "old", path: "logo.png", wantBody: "\x89PNG old", wantType: "image/png"},
		{name: "an SVG goes out as an image, sandboxed", from: f.base1, to: f.c1, side: "new", path: "icon.svg",
			wantBody: `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`, wantType: "image/svg+xml"},
		{name: "between two revisions", from: f.c1, to: f.c2, side: "old", path: "logo.png", wantBody: "\x89PNG r1", wantType: "image/png"},
		{name: "old side replayed onto the new base", from: f.replay, to: f.c2, side: "old", path: "logo.png", wantBody: "\x89PNG r1", wantType: "image/png"},
		{name: "a commit against its parent", pr: "o/r/3", from: f.base1, to: f.c1, side: "old", path: "logo.png", wantBody: "\x89PNG old", wantType: "image/png"},
		{name: "a commit against another", pr: "o/r/3", from: f.stray, to: f.c1, side: "old", path: "logo.png", wantStatus: http.StatusNotFound},
		{name: "to that is not of the pull request", from: f.base1, to: f.stray, side: "new", path: "logo.png", wantStatus: http.StatusNotFound},
		{name: "from that is not of the pull request", from: f.stray, to: f.c1, side: "old", path: "logo.png", wantStatus: http.StatusNotFound},
		{name: "a tree that is no replay", from: git.EmptyTree, to: f.c2, side: "old", path: "logo.png", wantStatus: http.StatusNotFound},
		{name: "a path the diff does not change", from: f.base1, to: f.c1, side: "new", path: "same.png", wantStatus: http.StatusNotFound},
		{name: "a file that is not an image", from: f.base1, to: f.c1, side: "new", path: "README.md", wantStatus: http.StatusBadRequest},
		{name: "unknown side", from: f.base1, to: f.c1, side: "both", path: "logo.png", wantStatus: http.StatusBadRequest},
		{name: "a revision that is not an object id", from: "HEAD", to: f.c1, side: "new", path: "logo.png", wantStatus: http.StatusBadRequest},
		{name: "path with a line break", from: f.base1, to: f.c1, side: "new", path: "logo\n.png", wantStatus: http.StatusBadRequest},
		{name: "untracked pull request", pr: "o/r/2", from: f.base1, to: f.c1, side: "new", path: "logo.png", wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q := url.Values{"from": {tt.from}, "to": {tt.to}, "side": {tt.side}, "path": {tt.path}}
			rec := httptest.NewRecorder()
			pr := tt.pr
			if pr == "" {
				pr = "o/r/1"
			}
			f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/"+pr+"/blob?"+q.Encode(), nil))
			if want := max(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
					t.Errorf("a refusal goes out as %q, want application/json", ct)
				}
				return
			}
			if got := rec.Body.String(); got != tt.wantBody {
				t.Errorf("body %q, want %q", got, tt.wantBody)
			}
			for k, want := range map[string]string{
				"Content-Type": tt.wantType, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": blobCSP,
				"Cross-Origin-Resource-Policy": "same-origin",
			} {
				if got := rec.Header().Get(k); got != want {
					t.Errorf("%s: %q, want %q", k, got, want)
				}
			}
		})
	}
}

func TestMarkdown(t *testing.T) {
	var asked map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/markdown" {
			t.Errorf("asked %s %s, want POST /markdown", r.Method, r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&asked); err != nil {
			t.Error(err)
		}
		_, _ = w.Write([]byte("<h1>rendered</h1>"))
	}))
	t.Cleanup(srv.Close)
	gh := github.NewGitHub("token")
	gh.RESTEndpoint = srv.URL
	f := newPreviewFixture(t, gh)
	tests := []struct {
		name       string
		from, to   string
		side, path string
		wantStatus int
		wantText   string
	}{
		{name: "new side", from: f.base1, to: f.c1, side: "new", path: "README.md", wantText: "# New #1\n"},
		{name: "old side", from: f.base1, to: f.c1, side: "old", path: "README.md", wantText: "# Old\n"},
		{name: "a file that is not Markdown", from: f.base1, to: f.c1, side: "new", path: "logo.png", wantStatus: http.StatusBadRequest},
		{name: "a diff that is not of the pull request", from: f.base1, to: f.stray, side: "new", path: "README.md", wantStatus: http.StatusNotFound},
		{name: "a path the diff does not change", from: f.base2, to: f.c2, side: "new", path: "README.md", wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			asked = nil
			q := url.Values{"from": {tt.from}, "to": {tt.to}, "side": {tt.side}, "path": {tt.path}}
			rec := httptest.NewRecorder()
			f.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/markdown?"+q.Encode(), nil))
			if want := max(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				if asked != nil {
					t.Errorf("GitHub was asked %v", asked)
				}
				return
			}
			want := map[string]string{"text": tt.wantText, "mode": "markdown"}
			for k, v := range want {
				if asked[k] != v {
					t.Errorf("GitHub was asked %s %q, want %q", k, asked[k], v)
				}
			}
			var got struct{ HTML string }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.HTML != "<h1>rendered</h1>" {
				t.Errorf("answered %s (%v)", rec.Body, err)
			}
		})
	}
}
