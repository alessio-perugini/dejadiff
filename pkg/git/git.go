// Package git reads the local mirrors with the git command: revisions,
// diffs and what dejadiff marks in them (moved code, generated files,
// comment-only changes, code owners, lock files) and their rendering.
package git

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
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// EmptyTree is git's well-known empty tree, the "parent" of a root commit.
	EmptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
	logFormat = "%H%x1f%P%x1f%an%x1f%aI%x1f%cI%x1f%s"
)

// Repo is a bare mirror of a GitHub repository. It keeps every revision of the
// tracked pull requests reachable through refs/dejadiff/*, so commits dropped
// by a force push survive GitHub's garbage collection.
type Repo struct {
	Dir string
	env []string
}

// Commit is one commit of a pull request revision.
type Commit struct {
	SHA       string    `json:"sha"`
	Subject   string    `json:"subject"`
	Author    string    `json:"author"`
	Date      time.Time `json:"date"`
	Committed time.Time `json:"committed"`
	// Merge is true for a commit of more than one parent, which git
	// range-diff leaves out.
	Merge bool `json:"merge,omitempty"`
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

func StatOf(files []FileChange) Stat {
	s := Stat{Files: len(files)}
	for _, f := range files {
		s.Additions += f.Additions
		s.Deletions += f.Deletions
	}
	return s
}

// DiffOptions tweaks the textual diff.
type DiffOptions struct {
	Context     int
	IgnoreSpace bool
	// Algorithm is how git pairs the lines of a file, one of DiffAlgorithms:
	// "" for git's default, myers.
	Algorithm string
	// NoRenames shows a renamed file as a deletion and an addition.
	NoRenames bool
	// PathsOnly stops at the given paths: a path that is a directory on one
	// side does not pull in the files under it.
	PathsOnly bool
	// AnyRename pairs a deleted and an added file as a rename however little
	// of them is the same, for the pairs pairMoved makes.
	AnyRename bool
	// Unpaired keeps the files pairMoved would pair apart, as GitHub lists
	// them: in a revision's diff from its base, which is the one GitHub has,
	// review threads, line comments and Viewed go by GitHub's paths.
	Unpaired bool
	// IgnoreComments leaves out the changes made only to comments and blank
	// lines, by the comment style of each file's extension (commentStyleOf):
	// Changes and DiffPaths run git for each style apart.
	IgnoreComments bool
	// comments is the style whose comment lines one such run of git leaves
	// out, the files it is given all of that style.
	comments *commentStyle
}

// DiffAlgorithms are the line diff algorithms a diff can be asked in, by
// their git names. Histogram anchors on lines that are rare in the file,
// such as a function's signature, rather than on braces and blank lines,
// so a block that moved or grew reads as one.
var DiffAlgorithms = map[string]bool{"myers": true, "histogram": true}

// lineFlags are the flags of o that change which lines of a file a diff
// pairs, the same for the file list's counts and for the patches.
func lineFlags(o DiffOptions) []string {
	var flags []string
	if o.IgnoreSpace {
		flags = append(flags, "--ignore-all-space")
	}
	if o.Algorithm != "" {
		flags = append(flags, "--diff-algorithm="+o.Algorithm)
	}
	return append(flags, commentFlags(o.comments)...)
}

// renameFlag is how git diff finds renames by o: half the same, or any.
func renameFlag(o DiffOptions) string {
	if o.AnyRename {
		return "--find-renames=1%"
	}
	return "--find-renames"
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

// CheckVersion makes sure the git on PATH is new enough, so that an older one,
// like the git of Xcode or of Debian, stops dejadiff at the start rather
// than a sync with git's usage.
func CheckVersion(ctx context.Context) error {
	cmd := exec.CommandContext(ctx, "git", "version")
	out, err := cmd.Output() // stdout only: GIT_TRACE writes to stderr first
	if err != nil {
		return fmt.Errorf("dejadiff needs git 2.52 or newer on PATH: %w", err)
	}
	if !gitVersionOK(string(out)) {
		return fmt.Errorf("dejadiff needs git 2.52 or newer, and %s is %s", cmd.Path, bytes.TrimSpace(out))
	}
	return nil
}

// gitVersionOK tells whether git version printed 2.52 or newer, the first
// with git diff --max-depth.
func gitVersionOK(version string) bool {
	var major, minor int
	_, err := fmt.Sscanf(version, "git version %d.%d", &major, &minor)
	return err == nil && (major > 2 || major == 2 && minor >= 52)
}

// Env isolates git from the user's configuration, whose url rewrites,
// signing or diff settings would change fetch auth and output formats, and
// authenticates to GitHub with the API token.
func Env(token string) []string {
	basic := base64.StdEncoding.EncodeToString([]byte("x-access-token:" + token))
	return []string{
		// /dev/null, not os.DevNull: Git for Windows maps /dev/null to its null
		// device itself, while some of its builds refuse "NUL".
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=http.https://github.com/.extraheader",
		"GIT_CONFIG_VALUE_0=AUTHORIZATION: basic " + basic,
	}
}

// OpenRepo opens the mirror in dir, creating it on first use.
func OpenRepo(ctx context.Context, dir, remote string, env []string) (*Repo, error) {
	r := &Repo{Dir: dir, env: env}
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

func (r *Repo) command(ctx context.Context, env []string, args ...string) *exec.Cmd {
	// git on macOS turns the paths given as arguments to NFC in a mirror on
	// APFS, where git init turned core.precomposeUnicode on, so a path stored
	// decomposed would match nothing.
	full := append([]string{"--git-dir", r.Dir, "-c", "core.quotePath=false", "-c", "core.precomposeUnicode=false"}, args...)
	cmd := exec.CommandContext(ctx, "git", full...) // #nosec G204 G702 -- arguments are assembled by this package (revisions are validated SHAs) and never reach a shell.
	cmd.Env = append(append(os.Environ(), r.env...), env...)
	return cmd
}

func (r *Repo) run(ctx context.Context, env []string, stdin io.Reader, args ...string) ([]byte, error) {
	cmd := r.command(ctx, env, args...)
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
	need := r.Absent(ctx, shas)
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
	return missing, r.fetchSplit(ctx, r.Absent(ctx, shas), missing)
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

// stalled is how many seconds a fetch waits on a connection that brings
// nothing: git waits forever by itself, and a sync holds the others up. A
// server that is slow to answer sends a few bytes now and then meanwhile.
var stalled = 120

func (r *Repo) fetch(ctx context.Context, shas []string) error {
	_, err := r.run(ctx, nil, nil, append([]string{"-c", "http.lowSpeedLimit=1", "-c", fmt.Sprintf("http.lowSpeedTime=%d", stalled), "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin"}, shas...)...)
	return err
}

// Absent returns the commits of shas the mirror does not have, each once. One
// git process checks them all; when it fails, all of them count as Absent.
func (r *Repo) Absent(ctx context.Context, shas []string) []string {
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

// Log lists the commits in base..head, oldest first; with paths, only the
// ones that touched one of them.
func (r *Repo) Log(ctx context.Context, base, head string, paths ...string) ([]Commit, error) {
	args := []string{"log", "--reverse", "--format=" + logFormat, base + ".." + head}
	var env []string
	if len(paths) > 0 {
		// A loose glob may take in a commit that touched another file too:
		// the list is a guide, the diff says what changed.
		specs, _ := pathspecs(paths)
		args, env = append(append(args, "--"), specs...), []string{"GIT_LITERAL_PATHSPECS=0"}
	}
	raw, err := r.run(ctx, env, nil, args...)
	if err != nil {
		return nil, err
	}
	out := strings.TrimSpace(string(raw))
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
	f := strings.SplitN(line, "\x1f", 6)
	if len(f) != 6 {
		return Commit{}, fmt.Errorf("unexpected git log line %q", line)
	}
	date, err := time.Parse(time.RFC3339, f[3])
	if err != nil {
		return Commit{}, err
	}
	committed, err := time.Parse(time.RFC3339, f[4])
	if err != nil {
		return Commit{}, err
	}
	return Commit{SHA: f[0], Merge: strings.Contains(f[1], " "), Author: f[2], Date: date, Committed: committed, Subject: f[5]}, nil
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

func (r *Repo) Diff(ctx context.Context, from, to string, o DiffOptions) (string, error) {
	return r.DiffPaths(ctx, from, to, nil, o)
}

// FileChange is one file of a diff as the file list shows it, without its
// patch. Old and New are the same path unless the file was renamed.
type FileChange struct {
	Status    string `json:"status"` // A, D, M, R or T
	Old       string `json:"old"`
	New       string `json:"new"`
	Additions int    `json:"add"`
	Deletions int    `json:"del"`
	Binary    bool   `json:"binary,omitempty"`
	// Generated is set by ChangesMarked for a generated file.
	Generated *Generated `json:"generated,omitempty"`
	// Deps is set by ChangesMarked on a lock file whose package changes the
	// deps endpoint lists.
	Deps bool `json:"deps,omitempty"`
	// Moved are, as ChangesMarked found them, the runs of lines of the file
	// that moved within the diff.
	Moved []Move `json:"moved,omitempty"`
	// Comments is set, with IgnoreComments, on a file of a comment style
	// dejadiff knows, whose changes to comments alone the diff leaves out:
	// the page dims the comment lines of the hunks it keeps.
	Comments bool `json:"comments,omitempty"`
	// CommentLines are, on such a file, the changed lines the diff left out
	// for changing nothing but comments: the page says so where a renamed
	// file, or one whose mode changed, has no line left to show.
	CommentLines int `json:"commentLines,omitempty"`
	// PRs are, in the diff of a stack, the pull requests of the stack whose
	// own changes touch the file.
	PRs []int `json:"prs,omitempty"`
	// Owners are, as markOwners found them, the file's code owners; nil when
	// no rule of CODEOWNERS matches it.
	Owners *Owners `json:"owners,omitempty"`
	// Blob is the file's blob on the right side and OldBlob on the left, the
	// null id on the side where it does not exist. Viewed goes by Blob, and
	// in a diff that shows part of the file's changes, by both.
	Blob    string `json:"blob"`
	OldBlob string `json:"oldBlob"`
}

// Changes lists the files that differ between from and to with their line
// counts. It is cheap however big the diff is: the patches are left out.
func (r *Repo) Changes(ctx context.Context, from, to string, o DiffOptions) ([]FileChange, error) {
	files, _, err := r.changes(ctx, from, to, o)
	return files, err
}

// changes is Changes, which with IgnoreComments also returns the files it
// left out for changing nothing but comments: it lists the files without
// IgnoreComments first, which tells their comment styles and those files.
func (r *Repo) changes(ctx context.Context, from, to string, o DiffOptions) (files, left []FileChange, err error) {
	all := o
	all.IgnoreComments = false
	out, err := r.run(ctx, nil, nil, append(changesArgs(all, "--numstat"), from, to)...)
	if err != nil {
		return nil, nil, err
	}
	files, err = ParseChanges(string(out))
	if err != nil || !o.IgnoreComments {
		return files, nil, err
	}
	return r.leaveOutComments(ctx, from, to, all, files)
}

// Blobs maps the files that differ between from and to, by their path on
// the right side, to their blob there: the null id for a deleted file.
func (r *Repo) Blobs(ctx context.Context, from, to string) (map[string]string, error) {
	changes, err := r.RawChanges(ctx, from, to)
	if err != nil {
		return nil, err
	}
	blobs := make(map[string]string, len(changes))
	for _, c := range changes {
		blobs[c.New] = c.Blob
	}
	return blobs, nil
}

// RawChanges lists the files that differ between from and to with their
// paths and blobs on both sides, without line counts.
func (r *Repo) RawChanges(ctx context.Context, from, to string) ([]FileChange, error) {
	out, err := r.run(ctx, nil, nil, append(changesArgs(DiffOptions{}), from, to)...)
	if err != nil {
		return nil, err
	}
	changes, _, err := parseRaw(strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00"))
	return changes, err
}

// Paths lists the paths that differ between from and to, a renamed file by
// both of its paths, spelled as Changes spells them.
func (r *Repo) Paths(ctx context.Context, from, to string) ([]string, error) {
	out, err := r.run(ctx, nil, nil, "diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", from, to)
	if err != nil {
		return nil, err
	}
	var paths []string
	for p := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		if p != "" {
			paths = append(paths, JSONPath(p))
		}
	}
	return paths, nil
}

// changesArgs is the git diff that lists the files between two revisions,
// in raw format and the given other formats.
func changesArgs(o DiffOptions, formats ...string) []string {
	args := append([]string{"diff", "--no-ext-diff", renameFlag(o), "--no-abbrev", "-z", "--raw"}, formats...)
	return append(args, lineFlags(o)...)
}

// ParseChanges reads "git diff -z --raw --numstat": the raw records, then a
// numstat record per file in the same order, "add\tdel\tpath\0" or
// "add\tdel\t\0old\0new\0", with "-" counts for binary files.
func ParseChanges(out string) ([]FileChange, error) {
	fields := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	changes, i, err := parseRaw(fields)
	if err != nil {
		return nil, err
	}
	for n := 0; n < len(changes); n++ {
		if i >= len(fields) {
			return nil, fmt.Errorf("git diff --numstat has %d files, --raw %d", n, len(changes))
		}
		add, rest, _ := strings.Cut(fields[i], "\t")
		del, path, _ := strings.Cut(rest, "\t")
		i++
		if path == "" { // a rename: the paths follow
			i += 2
		}
		changes[n].Binary = add == "-"
		changes[n].Additions, _ = strconv.Atoi(add)
		changes[n].Deletions, _ = strconv.Atoi(del)
	}
	return changes, nil
}

// parseRaw reads the raw records that start the fields of "git diff -z
// --raw", ":modes blobs STATUS\0path\0" with a second path for renames,
// and returns the files and the index of the first field after them.
func parseRaw(fields []string) ([]FileChange, int, error) {
	changes := []FileChange{}
	i := 0
	for ; i < len(fields) && strings.HasPrefix(fields[i], ":"); i++ {
		meta := strings.Fields(fields[i])
		if len(meta) != 5 || i+1 >= len(fields) {
			return nil, 0, fmt.Errorf("unexpected git diff --raw record %q", fields[i])
		}
		c := FileChange{Status: meta[4][:1], Old: fields[i+1], New: fields[i+1], OldBlob: meta[2], Blob: meta[3]}
		i++
		if c.Status == "R" || c.Status == "C" {
			if i+1 >= len(fields) {
				return nil, 0, fmt.Errorf("rename of %q without a new path", fields[i])
			}
			i++
			c.New = fields[i]
		}
		c.Old, c.New = JSONPath(c.Old), JSONPath(c.New)
		changes = append(changes, c)
	}
	return changes, i, nil
}

// DiffPaths is Diff limited to the given paths, taken literally. Both paths
// of a renamed file must be given for the rename to show.
func (r *Repo) DiffPaths(ctx context.Context, from, to string, paths []string, o DiffOptions) (string, error) {
	if o.IgnoreComments {
		return r.diffPathsByStyle(ctx, from, to, paths, o)
	}
	args := []string{"diff", "--no-color", "--no-ext-diff", "--no-textconv",
		"--src-prefix=a/", "--dst-prefix=b/", fmt.Sprintf("--unified=%d", o.Context)}
	if o.NoRenames {
		args = append(args, "--no-renames")
	} else {
		args = append(args, renameFlag(o))
	}
	args = append(args, lineFlags(o)...)
	if o.PathsOnly {
		args = append(args, "--max-depth=0")
	}
	specs, loose := pathspecs(paths)
	args = append(append(args, from, to, "--"), specs...)
	out, err := r.run(ctx, []string{"GIT_LITERAL_PATHSPECS=0"}, nil, args...)
	if err != nil || !loose {
		return string(out), err
	}
	// A glob may have matched other files too: only the ones asked for stay.
	var kept strings.Builder
	for _, section := range DiffSections(string(out)) {
		if oldPath, newPath := SectionPaths(section); slices.Contains(paths, oldPath) || slices.Contains(paths, newPath) {
			kept.WriteString(section)
		}
	}
	return kept.String(), nil
}

// lossyArgs is set where a program's arguments cannot carry every byte of a
// path: Windows hands them over as UTF-16, where a byte that is not UTF-8
// turns into U+FFFD.
var lossyArgs = runtime.GOOS == "windows"

// pathspecs makes paths pathspecs git takes byte for byte from the top of
// the tree. A plain path is normalized first: Git for Windows reads "\" as
// "/", and "x:..." or "\..." as an absolute path outside the repository. The
// magic needs GIT_LITERAL_PATHSPECS=0. Where the arguments are lossy, a path
// that is not UTF-8 is a glob instead, each such byte and each of the glob's
// own characters any one byte: loose says so, and the caller keeps, of what
// git answers, the paths it asked for alone.
func pathspecs(paths []string) (specs []string, loose bool) {
	specs = make([]string, len(paths))
	for i, p := range paths {
		if !lossyArgs || utf8.ValidString(p) {
			specs[i] = ":(top,literal)" + p
			continue
		}
		var glob strings.Builder
		for len(p) > 0 {
			r, n := utf8.DecodeRuneInString(p)
			if r == utf8.RuneError && n <= 1 || strings.ContainsRune(`*?[\`, r) {
				glob.WriteByte('?')
			} else {
				glob.WriteString(p[:n])
			}
			p = p[n:]
		}
		specs[i], loose = ":(top,glob)"+glob.String(), true
	}
	return specs, loose
}

// TreePaths tells which of paths are a directory in from or in to.
func (r *Repo) TreePaths(ctx context.Context, from, to string, paths []string) (map[string]bool, error) {
	var in strings.Builder
	var asked []string
	for _, p := range paths {
		if strings.ContainsAny(p, "\n\r") { // cat-file reads one object name per line
			continue
		}
		fmt.Fprintf(&in, "%s:%s\n%s:%s\n", from, p, to, p)
		asked = append(asked, p)
	}
	trees := map[string]bool{}
	if len(asked) == 0 {
		return trees, nil
	}
	out, err := r.run(ctx, nil, strings.NewReader(in.String()), "cat-file", "--batch-check=%(objecttype)")
	if err != nil {
		return nil, err
	}
	types := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
	for i, p := range asked {
		if 2*i+1 < len(types) && (types[2*i] == "tree" || types[2*i+1] == "tree") {
			trees[p] = true
		}
	}
	return trees, nil
}

// MaxBlobBytes caps the file that BlobLines reads.
const MaxBlobBytes = 8 << 20

// Blob reads a file at a revision, or at a tree such as RebaseTree writes,
// when it has at most limit bytes.
func (r *Repo) Blob(ctx context.Context, rev, path string, limit int) ([]byte, error) {
	spec := rev + ":" + path
	info, err := r.run(ctx, nil, strings.NewReader(spec+"\n"), "cat-file", "--batch-check=%(objecttype) %(objectsize)")
	if err != nil {
		return nil, err
	}
	kind, size, _ := strings.Cut(strings.TrimSuffix(string(info), "\n"), " ")
	if kind != "blob" {
		return nil, fmt.Errorf("%s is not a file", path)
	}
	if n, err := strconv.Atoi(size); err != nil || n > limit {
		return nil, fmt.Errorf("%s is too big to show", path)
	}
	return r.run(ctx, nil, nil, "cat-file", "blob", spec)
}

// BlobLines reads count lines of a file at a revision, from line start (1 is
// the first), and how many lines the file has in all. The lines keep their
// carriage returns, as the patches do.
func (r *Repo) BlobLines(ctx context.Context, rev, path string, start, count int) ([]string, int, error) {
	body, err := r.Blob(ctx, rev, path, MaxBlobBytes)
	if err != nil {
		return nil, 0, err
	}
	if len(body) == 0 {
		return nil, 0, nil
	}
	all := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
	from, to := min(start-1, len(all)), min(start-1+count, len(all))
	return all[from:to], len(all), nil
}

// JSONPath makes a path safe to send as JSON and back: a path that is not
// UTF-8 (or that starts with a quote) is sent quoted, as git quotes it.
func JSONPath(p string) string {
	if utf8.ValidString(p) && !strings.HasPrefix(p, `"`) {
		return p
	}
	return strconv.Quote(p)
}

// Path undoes jsonPath.
func Path(p string) string {
	if u, err := strconv.Unquote(p); err == nil && strings.HasPrefix(p, `"`) {
		return u
	}
	return p
}

// RangeDiff pairs the commits of two revisions and shows how each patch changed.
func (r *Repo) RangeDiff(ctx context.Context, oldBase, oldHead, newBase, newHead string) (string, error) {
	// git does not take an empty range, base..base, for one: a side without
	// commits goes as the base of the other side's range instead.
	args := []string{oldBase + ".." + oldHead, newBase + ".." + newHead}
	switch {
	case oldBase == oldHead:
		args = []string{newBase, newBase, newHead}
	case newBase == newHead:
		args = []string{oldBase, oldHead, oldBase}
	}
	out, err := r.run(ctx, nil, nil, append([]string{"range-diff", "--no-color"}, args...)...)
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

// Union adds to paths the ones of more it lacks.
func Union(paths, more []string) []string {
	for _, p := range more {
		if !slices.Contains(paths, p) {
			paths = append(paths, p)
		}
	}
	return paths
}

var SHARe = regexp.MustCompile(`^[0-9a-f]{40}$`)
