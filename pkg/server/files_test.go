package server

import (
	"bytes"
	"cmp"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestParseChanges(t *testing.T) {
	tests := []struct {
		name    string
		out     string
		want    []git.FileChange
		wantErr bool
	}{
		{
			name: "every kind of change",
			out: ":100644 100644 bdc955b 8835708 M\x00bin\x00:100644 000000 587be6b 0000000 D\x00gone\x00" +
				":100644 100755 71ac1b5 007f726 M\x00keep\x00:100644 100644 ebc3a7c ebc3a7c R100\x00old\x00new\x00" +
				":000000 100644 0000000 d5f7fc3 A\x00sp ace\x00" +
				"-\t-\tbin\x000\t1\tgone\x001\t1\tkeep\x000\t0\t\x00old\x00new\x001\t0\tsp ace\x00",
			want: []git.FileChange{
				{Status: "M", Old: "bin", New: "bin", Binary: true, OldBlob: "bdc955b", Blob: "8835708"},
				{Status: "D", Old: "gone", New: "gone", Deletions: 1, OldBlob: "587be6b", Blob: "0000000"},
				{Status: "M", Old: "keep", New: "keep", Additions: 1, Deletions: 1, OldBlob: "71ac1b5", Blob: "007f726"},
				{Status: "R", Old: "old", New: "new", OldBlob: "ebc3a7c", Blob: "ebc3a7c"},
				{Status: "A", Old: "sp ace", New: "sp ace", Additions: 1, OldBlob: "0000000", Blob: "d5f7fc3"},
			},
		},
		{name: "no changes", out: "", want: []git.FileChange{}},
		{
			name: "name that is not UTF-8 travels quoted",
			out:  ":100644 100644 a b M\x00caf\xe9.txt\x001\t1\tcaf\xe9.txt\x00",
			want: []git.FileChange{{Status: "M", Old: `"caf\xe9.txt"`, New: `"caf\xe9.txt"`, Additions: 1, Deletions: 1, OldBlob: "a", Blob: "b"}},
		},
		{name: "numstat missing", out: ":100644 100644 a b M\x00f\x00", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := git.ParseChanges(tt.out)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

// fileDiffsFixture is a repository with every kind of file change between
// base and head, mirrored where a Tracker finds it, behind a server that
// tracks pull request o/r#1 with one revision from base to head, its base
// branch moved on to tip since, with a line more in CODEOWNERS.
func fileDiffsFixture(t *testing.T) (handler http.Handler, base, head, tip string) {
	t.Helper()
	g := newTestRepo(t)
	base = g.Commit(map[string]string{
		"a.go": "a\n", "old.go": "moved\nunchanged\ncontent\n", "gone.go": "gone\n", "glob*[x].go": "glob\n", "globx.go": "other\n",
		"js.js": "one\ntwo\nthree\nfour\n", `say "hi".go`: "a\nb\nc\nd\n", "vendor": "a file\n", "caf\xe9.txt": "one\n",
		"link": "one\ntwo\n", `x\y.txt`: "backslash\n", "cafe\u0301.md": "decomposed\n",
		".github/CODEOWNERS": "*.go @alice\n/vendor/ @o/vendors\nnew.go @bob # moved here\nadded.go\ncaf*.txt @carol\n",
	})
	g.Stage("120000", map[string]string{"link": "other"}) // a regular file turned into a symlink
	head = g.Commit(map[string]string{
		"a.go": "A changed\n", "old.go": "", "new.go": "moved\nunchanged\ncontent\n", "gone.go": "", "added.go": "added\n",
		"glob*[x].go": "glob changed\n", "globx.go": "other changed\n",
		"js.js": "", "js.ts": "one\ntwo\nthree\nfour!\n", `say "hi".go`: "", `say "hello".go`: "a\nb\nC\nd\n",
		"vendor": "", "vendor/f1.go": "vendored 1\n", "vendor/f2.go": "vendored 2\n", "caf\xe9.txt": "two\n",
		`x\y.txt`: "backslash changed\n", "cafe\u0301.md": "decomposed changed\n",
	})
	g.Checkout(base)
	tip = g.Commit(map[string]string{
		".github/CODEOWNERS": "*.go @alice\n/vendor/ @o/vendors\nnew.go @bob # moved here\nadded.go\ncaf*.txt @carol\na.go @dan\n",
	})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
		p.PRRef, p.BaseOID = ref, tip
		p.Revisions = []tracker.Revision{{N: 1, SHA: head, Base: base, Commits: []git.Commit{{SHA: head}}}}
	}); err != nil {
		t.Fatal(err)
	}
	return NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).Handler(), base, head, tip
}

func TestDiffList(t *testing.T) {
	handler, _, head, tip := fileDiffsFixture(t)
	owners := map[string]string{
		"a.go": "@dan:[6]", "new.go": "@alice,@bob:[1 3]", "added.go": ":[4]", "vendor/f1.go": "@o/vendors:[2]",
		`"caf\xe9.txt"`: "@carol:[5]", "js.ts": "", "link": "",
	}
	tests := []struct {
		name          string
		query         string
		path          string // instead of the diff
		wantFiles     int
		wantGenerated []string
		wantEffort    tracker.Effort
		wantOwners    map[string]string // what owns some files, as owned spells it
	}{
		{
			name: "pull request against its base", query: "from=base&to=1", wantFiles: 15, wantGenerated: []string{"vendor/f1.go", "vendor/f2.go"},
			wantEffort: tracker.Effort{Level: "S", Minutes: 15, Additions: 10, Deletions: 10, Files: 12, Generated: 2, GeneratedLines: 2, Renames: 1, DeletedLines: 2},
			wantOwners: owners,
		},
		{
			name: "ignoring whitespace", query: "from=base&to=1&ws=1", wantFiles: 15, wantGenerated: []string{"vendor/f1.go", "vendor/f2.go"},
			wantEffort: tracker.Effort{Level: "S", Minutes: 15, Additions: 10, Deletions: 10, Files: 12, Generated: 2, GeneratedLines: 2, Renames: 1, DeletedLines: 2},
		},
		{name: "a revision against itself is an empty list, not null", query: "from=1&to=1", wantEffort: tracker.Effort{Level: "XS"}},
		{
			name: "commit", path: "commits/" + head, wantFiles: 15, wantGenerated: []string{"vendor/f1.go", "vendor/f2.go"},
			wantEffort: tracker.Effort{Level: "S", Minutes: 15, Additions: 10, Deletions: 10, Files: 12, Generated: 2, GeneratedLines: 2, Renames: 1, DeletedLines: 2},
			wantOwners: owners,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/"+cmp.Or(tt.path, "diff?"+tt.query), nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var got tracker.DiffResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.Files == nil || len(got.Files) != tt.wantFiles {
				t.Errorf("files = %+v, want %d", got.Files, tt.wantFiles)
			}
			var generated []string
			for _, f := range got.Files {
				if f.Generated != nil {
					generated = append(generated, f.New)
				}
			}
			if !reflect.DeepEqual(generated, tt.wantGenerated) {
				t.Errorf("generated files = %q, want %q", generated, tt.wantGenerated)
			}
			if got.Effort != tt.wantEffort {
				t.Errorf("effort = %+v, want %+v", got.Effort, tt.wantEffort)
			}
			if got.Codeowners == nil || got.Codeowners.Path != ".github/CODEOWNERS" || got.Codeowners.Commit != tip {
				t.Errorf("codeowners = %+v, want .github/CODEOWNERS at the base branch, %s", got.Codeowners, tip)
			}
			for _, f := range got.Files {
				if want, ok := tt.wantOwners[f.New]; ok && owned(f.Owners) != want {
					t.Errorf("%s: owners %q, want %q", f.New, owned(f.Owners), want)
				}
			}
		})
	}
}

func TestFileDiffs(t *testing.T) {
	handler, base, head, _ := fileDiffsFixture(t)
	type file struct {
		Old string `json:"old"`
		New string `json:"new"`
	}
	tests := []struct {
		name       string
		from       string
		algo       string
		files      []file
		wantStatus int
		want       [][]string // per file, what its diff must contain; nil for no diff
		wantNot    []string   // what no diff may contain
		notWindows bool       // a Windows command line is UTF-16: git cannot be given a path that is not UTF-8
	}{
		{name: "modified file", files: []file{{"a.go", "a.go"}}, want: [][]string{{"+A changed"}}},
		{name: "renamed file with both paths", files: []file{{"old.go", "new.go"}}, want: [][]string{{"rename from old.go", "rename to new.go"}}},
		{
			name:  "added and deleted, in the order asked",
			files: []file{{"gone.go", "gone.go"}, {"added.go", "added.go"}},
			want:  [][]string{{"deleted file mode", "-gone"}, {"new file mode", "+added"}},
		},
		{
			name:  "rename listed as a deletion and an addition",
			files: []file{{"js.js", "js.js"}, {"js.ts", "js.ts"}},
			want:  [][]string{{"deleted file mode", "-four"}, {"new file mode", "+four!"}},
		},
		{name: "renamed file with quotes in its names", files: []file{{`say "hi".go`, `say "hello".go`}}, want: [][]string{{"-c", "+C"}}},
		{name: "file turned into a symlink keeps both halves", files: []file{{"link", "link"}}, want: [][]string{{"-one", "-two", "+other"}}},
		{
			name:    "file turned into a directory leaves the directory out",
			files:   []file{{"vendor", "vendor"}},
			want:    [][]string{{"deleted file mode", "-a file"}},
			wantNot: []string{"vendored"},
		},
		{name: "name that is not UTF-8", files: []file{{`"caf\xe9.txt"`, `"caf\xe9.txt"`}}, want: [][]string{{"-one", "+two"}}, notWindows: true},
		{name: "glob characters in a name", files: []file{{"glob*[x].go", "glob*[x].go"}}, want: [][]string{{"+glob changed"}}, wantNot: []string{"other changed"}},
		{name: "backslash in a name", files: []file{{`x\y.txt`, `x\y.txt`}}, want: [][]string{{"-backslash", "+backslash changed"}}},
		{name: "name stored decomposed", files: []file{{"cafe\u0301.md", "cafe\u0301.md"}}, want: [][]string{{"-decomposed", "+decomposed changed"}}},
		{name: "file not in the diff", files: []file{{"nope.go", "nope.go"}}, want: [][]string{nil}},
		{name: "invalid from", from: "HEAD", files: []file{{"a.go", "a.go"}}, wantStatus: http.StatusBadRequest},
		{name: "histogram algorithm", algo: "histogram", files: []file{{"a.go", "a.go"}}, want: [][]string{{"+A changed"}}},
		{name: "unknown algorithm", algo: "patience", files: []file{{"a.go", "a.go"}}, wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.notWindows && runtime.GOOS == "windows" {
				t.Skip("a Windows command line is UTF-16: git cannot be given a path that is not UTF-8")
			}
			body, _ := json.Marshal(map[string]any{"from": cmp.Or(tt.from, base), "to": head, "files": tt.files, "algo": tt.algo})
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/files", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if want := cmp.Or(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				return
			}
			var got struct{ Files []fileDiff }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if len(got.Files) != len(tt.want) {
				t.Fatalf("got %d files, want %d", len(got.Files), len(tt.want))
			}
			for i, f := range got.Files {
				if tt.want[i] == nil && f.Diff != "" {
					t.Errorf("file %d: want no diff, got %q", i, f.Diff)
				}
				for _, s := range tt.want[i] {
					if !strings.Contains(f.Diff, s) {
						t.Errorf("file %d: diff lacks %q:\n%s", i, s, f.Diff)
					}
				}
				for _, s := range tt.wantNot {
					if strings.Contains(f.Diff, s) {
						t.Errorf("file %d: diff has %q:\n%s", i, s, f.Diff)
					}
				}
			}
		})
	}
}

// TestViewedBlob checks what Viewed goes by: the blob a file has on the right
// side of a diff, the same in every diff whose right side leaves it alone.
func TestViewedBlob(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"a.go": "a\n", "b.go": "b\n"})
	r1 := g.Commit(map[string]string{"a.go": "a1\n", "b.go": "b1\n", "gone.go": "gone\n"})
	r2 := g.Commit(map[string]string{"a.go": "a2\n", "gone.go": ""})
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) {
		p.PRRef, p.Revisions = ref, []tracker.Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: base}}
	}); err != nil {
		t.Fatal(err)
	}
	handler := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).Handler()
	blobs := func(query string) map[string]string {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/diff?"+query, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %s", query, rec.Code, rec.Body)
		}
		var got tracker.DiffResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		byPath := map[string]string{}
		for _, f := range got.Files {
			byPath[f.New] = f.Blob
		}
		return byPath
	}
	blobOf := func(rev, path string) string { return strings.TrimSpace(g.Git("rev-parse", rev+":"+path)) }
	tests := []struct {
		name, query, path, want string
	}{
		{name: "file of the first push", query: "from=base&to=1", path: "a.go", want: blobOf(r1, "a.go")},
		{name: "file a later push left alone keeps its blob", query: "from=base&to=2", path: "b.go", want: blobOf(r1, "b.go")},
		{name: "file a later push changed gets another", query: "from=base&to=2", path: "a.go", want: blobOf(r2, "a.go")},
		{name: "interdiff has the blob of the later push", query: "from=1&to=2", path: "a.go", want: blobOf(r2, "a.go")},
		{name: "deleted file has the null blob", query: "from=1&to=2", path: "gone.go", want: git.NullBlob},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := blobs(tt.query)[tt.path]; got != tt.want {
				t.Errorf("blob of %s = %q, want %q", tt.path, got, tt.want)
			}
		})
	}
}
