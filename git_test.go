package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

type testRepo struct {
	t    *testing.T
	dir  string
	repo *Repo
}

// newTestRepo creates a work repository whose .git directory doubles as the mirror under test.
func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"} {
		t.Setenv(k, "rediff")
	}
	for _, k := range []string{"GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "rediff@example.com")
	}
	g := &testRepo{t: t, dir: t.TempDir()}
	g.git("init", "--quiet")
	g.repo = &Repo{dir: filepath.Join(g.dir, ".git")}
	return g
}

func (g *testRepo) git(args ...string) string {
	g.t.Helper()
	cmd := exec.Command("git", args...) // #nosec G204 -- test helper with fixed arguments.
	cmd.Dir = g.dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		g.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// commit writes the files, deleting those mapped to "", and commits them.
func (g *testRepo) commit(files map[string]string) string {
	g.t.Helper()
	for name, content := range files {
		path := filepath.Join(g.dir, name)
		if content == "" {
			if err := os.Remove(path); err != nil {
				g.t.Fatal(err)
			}
			continue
		}
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			g.t.Fatal(err)
		}
	}
	g.git("add", "--all")
	g.git("commit", "--quiet", "--allow-empty", "--message", "change")
	return g.git("rev-parse", "HEAD")
}

func (g *testRepo) checkout(rev string) { g.git("checkout", "--quiet", "--detach", rev) }

// changedLines keeps the +/- lines of a diff, without file headers.
func changedLines(diff string) []string {
	var lines []string
	for l := range strings.SplitSeq(diff, "\n") {
		if strings.HasPrefix(l, "+++ ") || strings.HasPrefix(l, "--- ") {
			continue
		}
		if strings.HasPrefix(l, "+") || strings.HasPrefix(l, "-") {
			lines = append(lines, l)
		}
	}
	return lines
}

func TestPin(t *testing.T) {
	g := newTestRepo(t)
	a := g.commit(map[string]string{"f": "a\n"})
	b := g.commit(map[string]string{"f": "b\n"})
	tests := []struct {
		name string
		shas []string
	}{
		{name: "distinct commits", shas: []string{a, b}},
		{name: "same commit twice, as consecutive force pushes report it", shas: []string{a, b, a, b}},
	}
	for i, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := g.repo.Pin(context.Background(), i+1, tt.shas); err != nil {
				t.Fatal(err)
			}
			refs := g.git("for-each-ref", "--format=%(objectname)", "refs/rediff/pull/"+strconv.Itoa(i+1))
			if want := a + "\n" + b; refs != want && refs != b+"\n"+a {
				t.Errorf("pinned %q, want %s and %s", refs, a, b)
			}
		})
	}
}

func TestRebaseTreeInterdiff(t *testing.T) {
	base := map[string]string{"f": "a\nb\nc\nd\ne\n", "g": "g\n"}
	tests := []struct {
		name          string
		oldRev        map[string]string // r1, on top of base
		upstream      map[string]string // base branch changes r2 was rebased onto; nil means no rebase
		newRev        map[string]string // r2, on top of upstream
		wantLines     []string
		wantConflicts []string
	}{
		{
			name:      "same base compares heads directly",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n"},
			newRev:    map[string]string{"f": "a\nB\nc\nD\ne\n"},
			wantLines: []string{"-d", "+D"},
		},
		{
			name:      "rebase hides upstream changes",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n"},
			upstream:  map[string]string{"f": "a\nb\nc\nd\nE\n", "h": "upstream\n"},
			newRev:    map[string]string{"f": "a\nB\nC\nd\nE\n"},
			wantLines: []string{"-c", "+C"},
		},
		{
			name:      "rebase with an unchanged patch is empty",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n", "n": "new\n"},
			upstream:  map[string]string{"g": "g2\n", "h": "upstream\n"},
			newRev:    map[string]string{"f": "a\nB\nc\nd\ne\n", "n": "new\n"},
			wantLines: nil,
		},
		{
			name:          "conflict keeps markers to show the resolution",
			oldRev:        map[string]string{"f": "a\nB\nc\nd\ne\n"},
			upstream:      map[string]string{"f": "a\nX\nc\nd\ne\n"},
			newRev:        map[string]string{"f": "a\nY\nc\nd\ne\n"},
			wantLines:     []string{"-<<<<<<< new base", "-X", "-=======", "-B", "->>>>>>> old revision", "+Y"},
			wantConflicts: []string{"f"},
		},
		{
			name:          "file deleted upstream but changed by the old revision",
			oldRev:        map[string]string{"g": "g changed\n"},
			upstream:      map[string]string{"g": ""},
			newRev:        map[string]string{},
			wantLines:     []string{"-g changed"},
			wantConflicts: []string{"g"},
		},
		{
			name:          "file deleted by the old revision but changed upstream",
			oldRev:        map[string]string{"g": ""},
			upstream:      map[string]string{"g": "g upstream\n"},
			newRev:        map[string]string{"g": ""},
			wantLines:     nil,
			wantConflicts: []string{"g"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			oldBase := g.commit(base)
			oldRev := g.commit(tt.oldRev)
			g.checkout(oldBase)
			newBase := oldBase
			if tt.upstream != nil {
				newBase = g.commit(tt.upstream)
			}
			newRev := g.commit(tt.newRev)

			ctx := context.Background()
			tree, conflicts, err := g.repo.RebaseTree(ctx, oldBase, newBase, oldRev)
			if err != nil {
				t.Fatal(err)
			}
			diff, err := g.repo.Diff(ctx, tree, newRev, DiffOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if got := changedLines(diff); !reflect.DeepEqual(got, tt.wantLines) {
				t.Errorf("changed lines = %q, want %q\n%s", got, tt.wantLines, diff)
			}
			if !reflect.DeepEqual(conflicts, tt.wantConflicts) {
				t.Errorf("conflicts = %q, want %q", conflicts, tt.wantConflicts)
			}
		})
	}
}
