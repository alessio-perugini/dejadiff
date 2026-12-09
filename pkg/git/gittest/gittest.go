// Package gittest makes throwaway git repositories for tests.
package gittest

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Repo is a work repository in a temporary directory. Head is the commit
// HEAD points at, none before the first.
type Repo struct {
	T    *testing.T
	Dir  string
	Head string
}

// New creates a work repository whose .git directory doubles as the mirror
// under test, with git configured only by the test's environment.
func New(t *testing.T) *Repo {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", "/dev/null")
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"} {
		t.Setenv(k, "dejadiff")
	}
	for _, k := range []string{"GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "dejadiff@example.com")
	}
	g := &Repo{T: t, Dir: t.TempDir()}
	g.Git("init", "--quiet")
	return g
}

// GitDir is the repository's .git directory.
func (g *Repo) GitDir() string { return filepath.Join(g.Dir, ".git") }

// Git runs git in the repository and returns its trimmed output.
func (g *Repo) Git(args ...string) string {
	g.T.Helper()
	return g.GitIn("", args...)
}

// GitIn runs git with stdin in the repository and returns its trimmed output.
func (g *Repo) GitIn(stdin string, args ...string) string {
	g.T.Helper()
	cmd := exec.Command("git", args...) // #nosec G204 -- test helper with fixed arguments.
	cmd.Dir = g.Dir
	cmd.Stdin = strings.NewReader(stdin)
	out, err := cmd.CombinedOutput()
	if err != nil {
		g.T.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// Stage puts the files in the index with mode, taking out those mapped to "".
// They never reach the work tree, so names Windows or macOS would refuse on
// disk, like "a*b" or one that is not UTF-8, work everywhere.
func (g *Repo) Stage(mode string, files map[string]string) {
	g.T.Helper()
	var info strings.Builder
	for name, content := range files {
		m, blob := mode, strings.Repeat("0", 40)
		if content == "" {
			m = "0"
		} else {
			blob = g.GitIn(content, "hash-object", "-w", "--stdin")
		}
		info.WriteString(m + " " + blob + "\t" + name + "\x00")
	}
	// Git for Windows refuses such names in the index unless told otherwise.
	// It only says "Ignoring path" for a name it refuses, like "c:d" on Windows.
	if out := g.GitIn(info.String(), "-c", "core.protectNTFS=false", "update-index", "--add", "--replace", "-z", "--index-info"); out != "" {
		g.T.Fatal(out)
	}
}

// Commit stages the files, taking out those mapped to "", and commits them.
func (g *Repo) Commit(files map[string]string) string {
	g.T.Helper()
	g.Stage("100644", files)
	args := []string{"commit-tree", "-m", "change", g.Git("write-tree")}
	if g.Head != "" {
		args = append(args, "-p", g.Head)
	}
	g.Head = g.Git(args...)
	g.Git("update-ref", "HEAD", g.Head)
	return g.Head
}

// Checkout points HEAD and the index at rev.
func (g *Repo) Checkout(rev string) {
	g.T.Helper()
	// Git for Windows refuses names like "a*b" here too unless told otherwise.
	g.Git("-c", "core.protectNTFS=false", "read-tree", rev)
	g.Git("update-ref", "--no-deref", "HEAD", rev)
	g.Head = rev
}

// ChangedLines keeps the +/- lines of a diff, without file headers.
func ChangedLines(diff string) []string {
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
