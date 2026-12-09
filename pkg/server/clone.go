package server

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// remoteRepoRe takes the owner and the name of a repository from the end of
// a remote's URL, whichever way it is written: https://github.com/o/r.git,
// git@github.com:o/r, ssh://git@github.com/o/r, or an SSH host alias.
var remoteRepoRe = regexp.MustCompile(`[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$`)

// checkClone tells whether dir is a git work tree of repo, its origin remote
// pointing at it, and returns the top of the work tree, which the page joins
// the paths of a diff to. It only reads: rev-parse and remote get-url.
func checkClone(ctx context.Context, repo github.RepoRef, dir string) (string, error) {
	if !filepath.IsAbs(dir) {
		return "", fmt.Errorf("%s is not an absolute path", dir)
	}
	info, err := os.Stat(dir)
	if err != nil {
		return "", fmt.Errorf("%s does not exist on the machine dejadiff runs on", dir)
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is not a directory", dir)
	}
	top, err := gitAt(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil || top == "" {
		return "", fmt.Errorf("%s is not a git work tree", dir)
	}
	origin, err := gitAt(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return "", fmt.Errorf("%s has no origin remote", dir)
	}
	m := remoteRepoRe.FindStringSubmatch(origin)
	if m == nil || github.Canonical(m[1]) != repo.Owner || github.Canonical(m[2]) != repo.Repo {
		return "", fmt.Errorf("the origin of %s is %s, not %s/%s", dir, origin, repo.Owner, repo.Repo)
	}
	return filepath.FromSlash(top), nil
}

// gitAt runs git in the user's own work tree dir, with their own config.
func gitAt(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...) // #nosec G204 G702 -- fixed git subcommands; dir is an absolute path and never reaches a shell.
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", &git.GitError{Args: args, Stderr: strings.TrimSpace(stderr.String()), Err: err}
	}
	return strings.TrimSpace(string(out)), nil
}
