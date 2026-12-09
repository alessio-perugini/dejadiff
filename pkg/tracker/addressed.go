package tracker

import (
	"cmp"
	"context"
	"slices"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// touchContext is how many lines on each side of a thread's lines count as
// its own: a change that near them answers it as much as one on them.
const touchContext = 3

// MarkTouched sets Touched on the open threads started on a commit of one of
// revs that GitHub still has; the others are left without.
func MarkTouched(ctx context.Context, repo *git.Repo, revs []Revision, threads []github.Thread) error {
	var head *Revision
	for i := range revs {
		if !revs[i].Missing {
			head = &revs[i]
		}
	}
	if head == nil {
		return nil
	}
	byCommit := map[string][]int{}
	var commits []string
	for i, t := range threads {
		if t.Resolved || t.Commit == "" || !t.File && t.OrigLine == 0 {
			continue
		}
		if byCommit[t.Commit] == nil {
			commits = append(commits, t.Commit)
		}
		byCommit[t.Commit] = append(byCommit[t.Commit], i)
	}
	for _, sha := range commits {
		rev, ok := RevisionOf(revs, sha)
		if !ok {
			continue
		}
		idx := byCommit[sha]
		some := make([]github.Thread, len(idx))
		for k, i := range idx {
			some[k] = threads[i]
		}
		touches, err := touchesFrom(ctx, repo, rev, sha, *head, some)
		if err != nil {
			return err
		}
		for k, i := range idx {
			threads[i].Touched = touches[k]
		}
	}
	return nil
}

// RevisionOf finds the first revision GitHub still has whose head is sha, or
// failing that, whose commits hold it.
func RevisionOf(revs []Revision, sha string) (Revision, bool) {
	for _, r := range revs {
		if !r.Missing && r.SHA == sha {
			return r, true
		}
	}
	for _, r := range revs {
		if !r.Missing && slices.ContainsFunc(r.Commits, func(c git.Commit) bool { return c.SHA == sha }) {
			return r, true
		}
	}
	return Revision{}, false
}

// spot is where a thread's lines are, lo to hi of path, or the whole file.
type spot struct {
	path   string
	lo, hi int
	file   bool
	gone   bool // the file was deleted
}

// touchesFrom tells, for each of threads, all started on commit sha of
// revision rev, whether head changed their lines. Each thread's lines are
// followed through the diffs: from the base to sha, for a thread on the left
// side; from sha to sha replayed onto head's base, which RebaseTree makes,
// so that what the base branch changed does not count; then from there to
// head, whose changes decide. A thread on the left side of a file sha itself
// deleted is on that deletion: it counts as touched when the file is back.
func touchesFrom(ctx context.Context, repo *git.Repo, rev Revision, sha string, head Revision, threads []github.Thread) ([]*github.Touch, error) {
	spots := make([]spot, len(threads))
	for i, t := range threads {
		spots[i] = spot{path: t.Path, lo: t.OrigLine, hi: t.OrigLine, file: t.File}
		if t.OrigStartLine > 0 {
			spots[i].lo = t.OrigStartLine
		}
	}
	left := func(i int) bool { return threads[i].Side == "LEFT" && !threads[i].File }
	if slices.ContainsFunc(threads, func(t github.Thread) bool { return t.Side == "LEFT" && !t.File }) {
		if err := follow(ctx, repo, rev.Base, sha, spots, left); err != nil {
			return nil, err
		}
	}
	deleted := make([]bool, len(spots)) // by sha itself
	touches := make([]*github.Touch, len(threads))
	for i, s := range spots {
		deleted[i], touches[i] = s.gone, &github.Touch{Since: rev.N}
	}
	known := func(i int) bool { return !spots[i].gone }
	from := sha
	if rev.Base != head.Base {
		tree, _, err := repo.RebaseTree(ctx, rev.Base, head.Base, sha)
		if err != nil {
			return nil, err
		}
		if err := follow(ctx, repo, sha, tree, spots, known); err != nil {
			return nil, err
		}
		from = tree
	}
	var paths []string
	for i, s := range spots {
		if known(i) || deleted[i] {
			paths = append(paths, s.path)
		}
	}
	diffs := map[string]fileStep{}
	if from != head.SHA && len(paths) > 0 {
		var err error
		if diffs, err = fileSteps(ctx, repo, from, head.SHA, paths); err != nil {
			return nil, err
		}
	}
	for i, s := range spots {
		t := touches[i]
		d, ok := diffs[s.path]
		if !ok {
			d = fileStep{path: s.path}
		}
		if deleted[i] {
			t.Changed = d.added
			continue
		}
		t.Deleted = s.gone || d.gone
		t.Changed = t.Deleted || len(d.hunks) > 0 && (s.file || linesTouched(d.hunks, s.lo, s.hi))
		if !t.Deleted && d.path != threads[i].Path {
			t.Path = d.path
		}
	}
	return touches, nil
}

// follow moves the spots that only picks through the diff from from to to:
// to the file's new path and to the lines that stand where theirs were.
func follow(ctx context.Context, repo *git.Repo, from, to string, spots []spot, only func(int) bool) error {
	var paths []string
	for i, s := range spots {
		if only(i) {
			paths = append(paths, s.path)
		}
	}
	steps, err := fileSteps(ctx, repo, from, to, paths)
	if err != nil {
		return err
	}
	for i, s := range spots {
		if !only(i) {
			continue
		}
		d := steps[s.path]
		if !s.file {
			s.lo, _ = mapLine(d.hunks, s.lo)
			_, s.hi = mapLine(d.hunks, s.hi)
		}
		s.path, s.gone = d.path, d.gone
		spots[i] = s
	}
	return nil
}

// fileStep is what a diff did to a file: its path on the right side, gone
// when it was deleted, added when it was not on the left side, and its
// hunks, with no context lines.
type fileStep struct {
	path  string
	gone  bool
	added bool
	hunks [][4]int
}

// fileSteps tells, for each of paths on the left side of the diff from from
// to to, what the diff did to it. A renamed file is followed as git pairs
// it, by half its lines the same.
func fileSteps(ctx context.Context, repo *git.Repo, from, to string, paths []string) (map[string]fileStep, error) {
	changes, err := repo.RawChanges(ctx, from, to)
	if err != nil {
		return nil, err
	}
	byOld := map[string]git.FileChange{}
	added := map[string]bool{}
	for _, c := range changes {
		if c.Status == "A" {
			added[c.New] = true
		} else {
			byOld[c.Old] = c
		}
	}
	steps := map[string]fileStep{}
	var diffed []string
	for _, p := range paths {
		c, ok := byOld[p]
		switch {
		case !ok:
			steps[p] = fileStep{path: p, added: added[p]}
		case c.Status == "D":
			steps[p] = fileStep{path: p, gone: true}
		default:
			if _, asked := steps[p]; !asked {
				diffed = append(diffed, git.Path(c.Old), git.Path(c.New))
			}
			steps[p] = fileStep{path: c.New}
		}
	}
	if len(diffed) == 0 {
		return steps, nil
	}
	// Both paths of a renamed file, for git to pair them.
	text, err := repo.DiffPaths(ctx, from, to, slices.Compact(diffed), git.DiffOptions{})
	if err != nil {
		return nil, err
	}
	sections := git.SectionsByPaths(text)
	for p, s := range steps {
		if c, ok := byOld[p]; ok && !s.gone {
			s.hunks = git.ParseHunks(sections[[2]string{git.Path(c.Old), git.Path(c.New)}])
			steps[p] = s
		}
	}
	return steps, nil
}

// mapLine maps line n of the left side of hunks, which have no context
// lines, to the right side: the first and last line that stand where it
// was. A line a hunk replaced goes to the lines the hunk put in its place,
// and one it deleted to the lines around where it was.
func mapLine(hunks [][4]int, n int) (int, int) {
	shift := 0
	for _, h := range hunks {
		oldStart, oldN, newStart, newN := h[0], h[1], h[2], h[3]
		if oldN == 0 { // lines added after oldStart
			if oldStart >= n {
				break
			}
			shift += newN
			continue
		}
		if oldStart+oldN <= n {
			shift += newN - oldN
			continue
		}
		if oldStart > n {
			break
		}
		if newN == 0 {
			return newStart, newStart + 1
		}
		return newStart, newStart + newN - 1
	}
	return n + shift, n + shift
}

// linesTouched tells whether hunks, which have no context lines, change
// lines lo to hi of their left side or the touchContext lines around them.
func linesTouched(hunks [][4]int, lo, hi int) bool {
	lo, hi = lo-touchContext, hi+touchContext
	for _, h := range hunks {
		first, last := h[0], h[0]+h[1]-1
		if h[1] == 0 { // lines added between h[0] and the next line
			last = h[0] + 1
		}
		if first <= hi && last >= lo {
			return true
		}
	}
	return false
}

// ThreadSpot is where the lines of a review thread are on the right side
// of a later revision: under Line, StartLine for a range, of Path, its path
// there. Changed keeps the lines it was written on when a push changed
// them, as a moved draft does; Gone, then, says none of them is left, and
// Line is 0.
type ThreadSpot struct {
	Path      string      `json:"path"`
	Line      int         `json:"line,omitempty"`
	StartLine int         `json:"startLine,omitempty"`
	Changed   *LineChange `json:"changed,omitempty"`
}

// ThreadSpots follows each of threads, on lines of the right side of the
// commit it was written on, to the commit to, by its id: through the diff
// of the one to the other, the base branch's changes and all, since what
// counts is where the code is in to, and a renamed file is followed as
// fileSteps pairs it. Lines a hunk replaced go to the lines it put in
// their place; a thread whose lines were all deleted, or whose file was,
// has no line. Threads on the file are left out.
func ThreadSpots(ctx context.Context, repo *git.Repo, to string, threads []github.Thread) (map[string]ThreadSpot, error) {
	byCommit := map[string][]github.Thread{}
	var commits []string
	for _, t := range threads {
		if t.File || t.OrigLine <= 0 || t.Commit == "" {
			continue
		}
		if byCommit[t.Commit] == nil {
			commits = append(commits, t.Commit)
		}
		byCommit[t.Commit] = append(byCommit[t.Commit], t)
	}
	spots := map[string]ThreadSpot{}
	for _, sha := range commits {
		var paths []string
		for _, t := range byCommit[sha] {
			paths = append(paths, t.Path)
		}
		steps := map[string]fileStep{}
		if sha != to {
			var err error
			if steps, err = fileSteps(ctx, repo, sha, to, paths); err != nil {
				return nil, err
			}
		}
		for _, t := range byCommit[sha] {
			d, ok := steps[t.Path]
			if !ok {
				d = fileStep{path: t.Path}
			}
			start := t.OrigStartLine
			if start >= t.OrigLine {
				start = 0
			}
			spot := ThreadSpot{Path: d.path}
			gone := d.gone || linesGone(d.hunks, start, t.OrigLine)
			var changed bool
			if !gone {
				spot.StartLine, spot.Line, changed = mapLines(d.hunks, start, t.OrigLine)
			}
			if gone || changed {
				old, err := commitLines(ctx, repo, sha, t.Path, start, t.OrigLine)
				if err != nil {
					return nil, err
				}
				spot.Changed = &LineChange{Old: old, Line: t.OrigLine, StartLine: start, Gone: gone}
			}
			spots[t.ID] = spot
		}
	}
	return spots, nil
}

// linesGone tells whether hunks, which have no context lines, deleted
// every one of the lines start to end, start 0 for the one line end, and
// put none in their place.
func linesGone(hunks [][4]int, start, end int) bool {
	for n := cmp.Or(start, end); n <= end; n++ {
		deleted := func(h [4]int) bool { return h[1] > 0 && h[3] == 0 && h[0] <= n && n < h[0]+h[1] }
		if !slices.ContainsFunc(hunks, deleted) {
			return false
		}
	}
	return true
}

// commitLines reads lines start to end of path at commit sha, start 0 for
// the one line end; none when it has no such file.
func commitLines(ctx context.Context, repo *git.Repo, sha, path string, start, end int) ([]string, error) {
	blob, err := repo.BlobAt(ctx, sha, path)
	if err != nil || blob == "" {
		return []string{}, err
	}
	return repo.BlobIDLines(ctx, blob, cmp.Or(start, end), end)
}
