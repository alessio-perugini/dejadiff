package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	// emptyTree is git's well-known empty tree, the "parent" of a root commit.
	emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
	logFormat = "%H%x1f%an%x1f%aI%x1f%cI%x1f%s"
)

var shortstatRe = regexp.MustCompile(`(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?`)

// Repo is a bare mirror of a GitHub repository. It keeps every revision of the
// tracked pull requests reachable through refs/dejadiff/*, so commits dropped
// by a force push survive GitHub's garbage collection.
type Repo struct {
	dir string
	env []string
}

// Commit is one commit of a pull request revision.
type Commit struct {
	SHA       string    `json:"sha"`
	Subject   string    `json:"subject"`
	Author    string    `json:"author"`
	Date      time.Time `json:"date"`
	Committed time.Time `json:"committed"`
}

// CommitDetail is a commit with its first parent and full message.
type CommitDetail struct {
	Commit
	Parent  string `json:"parent"`
	Message string `json:"message"`
}

// Stat summarizes a diff.
type Stat struct {
	Files     int `json:"files"`
	Additions int `json:"additions"`
	Deletions int `json:"deletions"`
}

// DiffOptions tweaks the textual diff.
type DiffOptions struct {
	Context     int
	IgnoreSpace bool
}

// GitError carries git's stderr so failures are readable in the UI.
type GitError struct {
	Args   []string
	Stderr string
	Err    error
}

func (e *GitError) Error() string {
	msg := e.Stderr
	if msg == "" {
		msg = e.Err.Error()
	}
	return fmt.Sprintf("git %s: %s", strings.Join(e.Args, " "), msg)
}

func (e *GitError) Unwrap() error { return e.Err }

func exitCode(err error) int {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return -1
}

// gitEnv isolates git from the user's configuration, whose url rewrites,
// signing or diff settings would change fetch auth and output formats, and
// authenticates to GitHub with the API token.
func gitEnv(token string) []string {
	basic := base64.StdEncoding.EncodeToString([]byte("x-access-token:" + token))
	return []string{
		"GIT_CONFIG_GLOBAL=" + os.DevNull,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=http.https://github.com/.extraheader",
		"GIT_CONFIG_VALUE_0=AUTHORIZATION: basic " + basic,
	}
}

// OpenRepo opens the mirror in dir, creating it on first use.
func OpenRepo(ctx context.Context, dir, remote string, env []string) (*Repo, error) {
	r := &Repo{dir: dir, env: env}
	_, err := os.Stat(filepath.Join(dir, "HEAD"))
	if err == nil {
		return r, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	if _, err := r.git(ctx, "init", "--bare", "--quiet"); err != nil {
		return nil, err
	}
	if _, err := r.git(ctx, "config", "remote.origin.url", remote); err != nil {
		return nil, err
	}
	return r, nil
}

func (r *Repo) run(ctx context.Context, env []string, stdin io.Reader, args ...string) ([]byte, error) {
	full := append([]string{"--git-dir", r.dir, "-c", "core.quotePath=false"}, args...)
	cmd := exec.CommandContext(ctx, "git", full...) // #nosec G204 G702 -- arguments are assembled by this package (revisions are validated SHAs) and never reach a shell.
	cmd.Env = append(append(os.Environ(), r.env...), env...)
	cmd.Stdin = stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return out, &GitError{Args: args, Stderr: strings.TrimSpace(stderr.String()), Err: err}
	}
	return out, nil
}

func (r *Repo) git(ctx context.Context, args ...string) (string, error) {
	out, err := r.run(ctx, nil, nil, args...)
	return strings.TrimSpace(string(out)), err
}

// Fetch downloads the given commits, which must exist on GitHub, unless they
// are already in the mirror.
func (r *Repo) Fetch(ctx context.Context, shas ...string) error {
	need := r.absent(ctx, shas)
	if len(need) == 0 {
		return nil
	}
	return r.fetch(ctx, need)
}

// FetchAvailable downloads what it can of the given commits and reports the
// ones GitHub no longer has: commits overwritten by a force push that were
// garbage collected before dejadiff pinned them. Any other failure, like the
// network going away, is an error rather than a missing commit.
func (r *Repo) FetchAvailable(ctx context.Context, shas []string) (map[string]bool, error) {
	missing := map[string]bool{}
	return missing, r.fetchSplit(ctx, r.absent(ctx, shas), missing)
}

// fetchSplit fetches shas in one round trip and, when the remote refuses one
// of them, halves the batch until the refused ones are isolated.
func (r *Repo) fetchSplit(ctx context.Context, shas []string, missing map[string]bool) error {
	if len(shas) == 0 {
		return nil
	}
	err := r.fetch(ctx, shas)
	if err == nil {
		return nil
	}
	if len(shas) == 1 {
		// upload-pack's answer for a commit it does not have.
		if ge := (*GitError)(nil); errors.As(err, &ge) && strings.Contains(ge.Stderr, "not our ref") {
			missing[shas[0]] = true
			return nil
		}
		return err
	}
	if err := r.fetchSplit(ctx, shas[:len(shas)/2], missing); err != nil {
		return err
	}
	return r.fetchSplit(ctx, shas[len(shas)/2:], missing)
}

func (r *Repo) fetch(ctx context.Context, shas []string) error {
	_, err := r.run(ctx, nil, nil, append([]string{"fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin"}, shas...)...)
	return err
}

// absent returns the commits of shas the mirror does not have, each once. One
// git process checks them all; when it fails, all of them count as absent.
func (r *Repo) absent(ctx context.Context, shas []string) []string {
	seen := map[string]bool{}
	var uniq []string
	var in strings.Builder
	for _, sha := range shas {
		if !seen[sha] {
			seen[sha] = true
			uniq = append(uniq, sha)
			in.WriteString(sha + "^{commit}\n")
		}
	}
	if len(uniq) == 0 {
		return nil
	}
	// One line per object: its type, or "<name> missing".
	out, err := r.run(ctx, nil, strings.NewReader(in.String()), "cat-file", "--batch-check=%(objecttype)")
	types := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
	if err != nil || len(types) != len(uniq) {
		return uniq
	}
	var need []string
	for i, sha := range uniq {
		if types[i] != "commit" {
			need = append(need, sha)
		}
	}
	return need
}

// Pin keeps commits reachable from refs/dejadiff/pull/<number>/ so local
// garbage collection never drops them.
func (r *Repo) Pin(ctx context.Context, number int, shas []string) error {
	var b strings.Builder
	seen := map[string]bool{}
	for _, sha := range shas {
		if !seen[sha] {
			seen[sha] = true
			fmt.Fprintf(&b, "update refs/dejadiff/pull/%d/%s %s\n", number, sha, sha)
		}
	}
	_, err := r.run(ctx, nil, strings.NewReader(b.String()), "update-ref", "--stdin")
	return err
}

// MergeBase returns the best common ancestor of a and any of others.
func (r *Repo) MergeBase(ctx context.Context, a string, others ...string) (string, error) {
	return r.git(ctx, append([]string{"merge-base", a}, others...)...)
}

func (r *Repo) IsAncestor(ctx context.Context, a, b string) (bool, error) {
	_, err := r.run(ctx, nil, nil, "merge-base", "--is-ancestor", a, b)
	if err == nil {
		return true, nil
	}
	if exitCode(err) == 1 {
		return false, nil
	}
	return false, err
}

// Log lists the commits in base..head, oldest first.
func (r *Repo) Log(ctx context.Context, base, head string) ([]Commit, error) {
	out, err := r.git(ctx, "log", "--reverse", "--format="+logFormat, base+".."+head)
	if err != nil {
		return nil, err
	}
	commits := []Commit{}
	if out == "" {
		return commits, nil
	}
	for line := range strings.SplitSeq(out, "\n") {
		c, err := parseCommit(line)
		if err != nil {
			return nil, err
		}
		commits = append(commits, c)
	}
	return commits, nil
}

func parseCommit(line string) (Commit, error) {
	f := strings.SplitN(line, "\x1f", 5)
	if len(f) != 5 {
		return Commit{}, fmt.Errorf("unexpected git log line %q", line)
	}
	date, err := time.Parse(time.RFC3339, f[2])
	if err != nil {
		return Commit{}, err
	}
	committed, err := time.Parse(time.RFC3339, f[3])
	if err != nil {
		return Commit{}, err
	}
	return Commit{SHA: f[0], Author: f[1], Date: date, Committed: committed, Subject: f[4]}, nil
}

func (r *Repo) CommitDetail(ctx context.Context, sha string) (CommitDetail, error) {
	out, err := r.git(ctx, "show", "--no-patch", "--format=%P%x1e"+logFormat+"%x1e%B", sha)
	if err != nil {
		return CommitDetail{}, err
	}
	parts := strings.SplitN(out, "\x1e", 3)
	if len(parts) != 3 {
		return CommitDetail{}, fmt.Errorf("unexpected git show output for %s", sha)
	}
	c, err := parseCommit(parts[1])
	if err != nil {
		return CommitDetail{}, err
	}
	parent, _, _ := strings.Cut(parts[0], " ")
	return CommitDetail{Commit: c, Parent: parent, Message: strings.TrimSpace(parts[2])}, nil
}

func (r *Repo) ShortStat(ctx context.Context, from, to string) (Stat, error) {
	out, err := r.git(ctx, "diff", "--shortstat", from, to)
	if err != nil {
		return Stat{}, err
	}
	m := shortstatRe.FindStringSubmatch(out)
	if m == nil {
		return Stat{}, nil
	}
	atoi := func(s string) int { n, _ := strconv.Atoi(s); return n }
	return Stat{Files: atoi(m[1]), Additions: atoi(m[2]), Deletions: atoi(m[3])}, nil
}

func (r *Repo) Diff(ctx context.Context, from, to string, o DiffOptions) (string, error) {
	args := []string{"diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames",
		"--src-prefix=a/", "--dst-prefix=b/", fmt.Sprintf("--unified=%d", o.Context)}
	if o.IgnoreSpace {
		args = append(args, "--ignore-all-space")
	}
	out, err := r.run(ctx, nil, nil, append(args, from, to)...)
	return string(out), err
}

// RangeDiff pairs the commits of two revisions and shows how each patch changed.
func (r *Repo) RangeDiff(ctx context.Context, oldBase, oldHead, newBase, newHead string) (string, error) {
	out, err := r.run(ctx, nil, nil, "range-diff", "--no-color", oldBase+".."+oldHead, newBase+".."+newHead)
	return string(out), err
}

// RebaseTree replays oldBase..head on top of newBase with git's own merge
// (ort, which follows renames) and returns the resulting tree, without a work
// tree. Diffing that tree against a revision built on newBase hides
// everything the rebase pulled in from the base branch. Paths that do not
// replay cleanly keep git's conflict markers, labelled with the newBase and
// head commits, and are returned as conflicts.
func (r *Repo) RebaseTree(ctx context.Context, oldBase, newBase, head string) (string, []string, error) {
	if oldBase == newBase {
		return head, nil, nil
	}
	out, err := r.run(ctx, nil, nil, "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z",
		"--merge-base="+oldBase, newBase, head)
	// Exit status 1 means conflicts: the tree is written all the same.
	if err != nil && exitCode(err) != 1 {
		return "", nil, err
	}
	// "<tree>\0<conflicted path>\0..."
	fields := strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00")
	var conflicts []string
	for _, path := range fields[1:] {
		if !slices.Contains(conflicts, path) {
			conflicts = append(conflicts, path)
		}
	}
	return fields[0], conflicts, nil
}
