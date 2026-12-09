package server

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

func TestCheckClone(t *testing.T) {
	g := newTestRepo(t)
	top, err := filepath.EvalSymlinks(g.Dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(g.Dir, "sub"), 0o750); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(g.Dir, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	repo := github.RepoRef{Owner: "acme", Repo: "dejadiff"}
	tests := []struct {
		name    string
		origin  string // "" for no origin remote
		dir     string
		want    string
		wantErr string
	}{
		{name: "https", origin: "https://github.com/acme/dejadiff.git", dir: g.Dir, want: top},
		{name: "ssh and any case", origin: "git@github.com:Acme/DejaDiff", dir: g.Dir, want: top},
		{name: "ssh url with a slash", origin: "ssh://git@github.com/acme/dejadiff/", dir: g.Dir, want: top},
		{name: "a folder in it", origin: "git@github-work:acme/dejadiff.git", dir: filepath.Join(g.Dir, "sub"), want: top},
		{name: "another repository", origin: "https://github.com/acme/dejadiff-fork.git", dir: g.Dir, wantErr: "not acme/dejadiff"},
		{name: "no origin", dir: g.Dir, wantErr: "has no origin remote"},
		{name: "relative", origin: "https://github.com/acme/dejadiff.git", dir: "dejadiff", wantErr: "not an absolute path"},
		{name: "missing", dir: filepath.Join(g.Dir, "nowhere"), wantErr: "does not exist"},
		{name: "a file", dir: file, wantErr: "not a directory"},
		{name: "not git", dir: t.TempDir(), wantErr: "not a git work tree"},
		{name: "its git directory", dir: filepath.Join(g.Dir, ".git"), wantErr: "not a git work tree"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_ = exec.Command("git", "-C", g.Dir, "remote", "remove", "origin").Run() // #nosec G204 -- test helper with fixed arguments.
			if tt.origin != "" {
				g.Git("remote", "add", "origin", tt.origin)
			}
			got, err := checkClone(t.Context(), repo, tt.dir)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("checkClone(%s) = %q, %v; want an error with %q", tt.dir, got, err, tt.wantErr)
				}
				return
			}
			if err != nil || got != tt.want {
				t.Fatalf("checkClone(%s) = %q, %v; want %q", tt.dir, got, err, tt.want)
			}
		})
	}
}
