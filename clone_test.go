package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckClone(t *testing.T) {
	g := newTestRepo(t)
	top, err := filepath.EvalSymlinks(g.dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(g.dir, "sub"), 0o750); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(g.dir, "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	repo := RepoRef{Owner: "fiskaly", Repo: "dejadiff"}
	tests := []struct {
		name    string
		origin  string // "" for no origin remote
		dir     string
		want    string
		wantErr string
	}{
		{name: "https", origin: "https://github.com/fiskaly/dejadiff.git", dir: g.dir, want: top},
		{name: "ssh and any case", origin: "git@github.com:Fiskaly/DejaDiff", dir: g.dir, want: top},
		{name: "ssh url with a slash", origin: "ssh://git@github.com/fiskaly/dejadiff/", dir: g.dir, want: top},
		{name: "a folder in it", origin: "git@github-work:fiskaly/dejadiff.git", dir: filepath.Join(g.dir, "sub"), want: top},
		{name: "another repository", origin: "https://github.com/fiskaly/dejadiff-fork.git", dir: g.dir, wantErr: "not fiskaly/dejadiff"},
		{name: "no origin", dir: g.dir, wantErr: "has no origin remote"},
		{name: "relative", origin: "https://github.com/fiskaly/dejadiff.git", dir: "dejadiff", wantErr: "not an absolute path"},
		{name: "missing", dir: filepath.Join(g.dir, "nowhere"), wantErr: "does not exist"},
		{name: "a file", dir: file, wantErr: "not a directory"},
		{name: "not git", dir: t.TempDir(), wantErr: "not a git work tree"},
		{name: "its git directory", dir: filepath.Join(g.dir, ".git"), wantErr: "not a git work tree"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_ = exec.Command("git", "-C", g.dir, "remote", "remove", "origin").Run() // #nosec G204 -- test helper with fixed arguments.
			if tt.origin != "" {
				g.git("remote", "add", "origin", tt.origin)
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
