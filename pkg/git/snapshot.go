package git

import (
	"context"
	"os"
	"path/filepath"
)

// Snapshot makes a repository in dir, a new directory, that holds the diff
// from..to, any two commits or trees of the mirror, as one commit on top of
// another: base, whose tree is from's, and head, whose tree is to's. A tool
// that wants a work tree, and compares two commits from their merge base,
// then sees just that diff. The repository borrows the mirror's objects, so
// it costs nothing to make, and what is run in it leaves the mirror alone.
func (r *Repo) Snapshot(ctx context.Context, dir, from, to string) (base, head string, err error) {
	s := &Repo{Dir: filepath.Join(dir, ".git"), env: append(r.env[:len(r.env):len(r.env)],
		"GIT_AUTHOR_NAME=dejadiff", "GIT_AUTHOR_EMAIL=dejadiff@localhost",
		"GIT_COMMITTER_NAME=dejadiff", "GIT_COMMITTER_EMAIL=dejadiff@localhost")}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	if _, err := s.git(ctx, "init", "--quiet", "--template="); err != nil {
		return "", "", err
	}
	// git takes a --git-dir for a bare repository unless it ends in /.git, and
	// on Windows it ends in \.git.
	if _, err := s.git(ctx, "config", "core.bare", "false"); err != nil {
		return "", "", err
	}
	info := filepath.Join(s.Dir, "objects", "info")
	if err := os.MkdirAll(info, 0o700); err != nil {
		return "", "", err
	}
	objects := filepath.ToSlash(filepath.Join(r.Dir, "objects"))
	if err := os.WriteFile(filepath.Join(info, "alternates"), []byte(objects+"\n"), 0o600); err != nil {
		return "", "", err
	}
	if base, err = s.git(ctx, "commit-tree", "-m", "base", from+"^{tree}"); err != nil {
		return "", "", err
	}
	if head, err = s.git(ctx, "commit-tree", "-m", "head", "-p", base, to+"^{tree}"); err != nil {
		return "", "", err
	}
	_, err = s.git(ctx, "update-ref", "HEAD", head)
	return base, head, err
}
