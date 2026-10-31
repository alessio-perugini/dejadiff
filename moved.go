package main

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// A moved line is one removed in one place of a diff and added in another,
// within a file or across files, found much as git diff --color-moved finds
// them. Lines move in runs of lines in a row on both sides, with
// minMovedAlnum letters and digits in all, git's own threshold, and unlike
// git at least minMovedLines lines that have one, so that closing braces or
// an error check are not taken for code that moved. A run may change its
// indentation, as code does when it moves in or out of a block, but by the
// same amount on every line: a line indented apart from the rest is an edit
// and shows as one. A line changed inside a moved block shows as changed
// too, and splits the block in two runs.
const (
	minMovedLines = 3
	minMovedAlnum = 20
	// maxMovedDiff bounds the changed lines of a diff searched for moves,
	// generated files' included: the search reads the whole patch, which
	// costs about what counting its lines does, and a diff that big is
	// reviewed in parts whatever moved.
	maxMovedDiff = 100000
	// maxMoveSources bounds the places a run is searched from, so that a line
	// repeated thousands of times does not make the search quadratic.
	maxMoveSources = 100
)

// hunkRe reads where a hunk starts on either side, and how many lines it
// has there when that is not 1.
var hunkRe = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

// Move is a run of lines of a file of a diff that moved: removed here and
// added at the other end, or added here and removed there.
type Move struct {
	Side  string `json:"side"` // "-" removed here, "+" added here
	Line  int    `json:"line"` // the first line, numbered on its side
	Lines int    `json:"lines"`
	File  int    `json:"file"` // the other end's file, its index in the diff's list
	To    int    `json:"to"`   // the other end's first line, numbered on its side
}

// movedLines counts the lines of f that moved, added here and removed here.
func (f FileChange) movedLines() (add, del int) {
	for _, m := range f.Moved {
		if m.Side == "+" {
			add += m.Lines
		} else {
			del += m.Lines
		}
	}
	return add, del
}

// markMoved sets Moved on the files of a diff from from to to, as Changes
// listed them and markGenerated marked them: generated and binary files take
// no part. It diffs the whole range without context, which pairs renamed
// files as the list does and numbers their changed lines as the patch of
// each file does.
func (r *Repo) markMoved(ctx context.Context, from, to string, o DiffOptions, files []FileChange) error {
	index := map[[2]string]int{}
	var total, adds, dels int
	for i, f := range files {
		if f.Binary {
			continue
		}
		total += f.Additions + f.Deletions
		if f.Generated == nil {
			index[[2]string{gitPath(f.Old), gitPath(f.New)}] = i
			adds, dels = adds+f.Additions, dels+f.Deletions
		}
	}
	if total > maxMovedDiff || adds < minMovedLines || dels < minMovedLines {
		return nil
	}
	diff, err := r.DiffPaths(ctx, from, to, nil, DiffOptions{IgnoreSpace: o.IgnoreSpace})
	if err != nil {
		return err
	}
	removed, added := changedLinesOf(diff, index, o.IgnoreSpace)
	for _, m := range findMoves(removed, added, o.IgnoreSpace) {
		a, d := added[m.add], removed[m.del]
		files[a.file].Moved = append(files[a.file].Moved, Move{Side: "+", Line: a.no, Lines: m.n, File: d.file, To: d.no})
		files[d.file].Moved = append(files[d.file].Moved, Move{Side: "-", Line: d.no, Lines: m.n, File: a.file, To: a.no})
	}
	for i := range files {
		slices.SortFunc(files[i].Moved, func(a, b Move) int { return cmp.Or(strings.Compare(a.Side, b.Side), a.Line-b.Line) })
	}
	return nil
}

// movedLine is a removed or added line of a diff, as the search for moves
// sees it.
type movedLine struct {
	file, no, hunk int
	// key is the line without its indentation, or without any whitespace
	// with IgnoreSpace; indent is how much whitespace it starts with.
	key    string
	indent int
}

func newMovedLine(file, no, hunk int, s string, ignoreSpace bool) movedLine {
	key := strings.TrimLeftFunc(s, unicode.IsSpace)
	l := movedLine{file: file, no: no, hunk: hunk, key: key, indent: len(s) - len(key)}
	if ignoreSpace {
		l.key = strings.Join(strings.Fields(key), "")
	}
	return l
}

// changedLinesOf reads the removed and added lines of a diff without
// context, in its order, from the files index maps their paths to.
func changedLinesOf(diff string, index map[[2]string]int, ignoreSpace bool) (removed, added []movedLine) {
	hunk := 0
	for _, section := range diffSections(diff) {
		oldPath, newPath := sectionPaths(section)
		file, ok := index[[2]string{oldPath, newPath}]
		if !ok {
			continue
		}
		lines := strings.Split(section, "\n")
		var oldNo, newNo int
		for i := slices.IndexFunc(lines, func(l string) bool { return strings.HasPrefix(l, "@@") }); i >= 0 && i < len(lines); i++ {
			l := lines[i]
			switch {
			case strings.HasPrefix(l, "@@"):
				if m := hunkRe.FindStringSubmatch(l); m != nil {
					hunk++
					oldNo, _ = strconv.Atoi(m[1])
					newNo, _ = strconv.Atoi(m[3])
				}
			case strings.HasPrefix(l, "-"):
				removed = append(removed, newMovedLine(file, oldNo, hunk, l[1:], ignoreSpace))
				oldNo++
			case strings.HasPrefix(l, "+"):
				added = append(added, newMovedLine(file, newNo, hunk, l[1:], ignoreSpace))
				newNo++
			}
		}
	}
	return removed, added
}

// moveRun is n added lines from added[add] on that match n removed lines
// from removed[del] on, indented shift columns further.
type moveRun struct{ add, del, n, shift int }

// findMoves finds the runs of added lines that were removed elsewhere, as
// git does: it goes through the added lines in order, each one taking the
// runs it can further, and when none can go on the longest of them end, a
// move if they are long enough. A run starts on a line with a letter or digit
// at any removed line like it, unless a line like it is removed in its own
// hunk: there it is the same place indented again, not a move. A removed
// line moves once, with the longest run that takes it, from the first place
// it can: a shorter copy of it elsewhere is new code.
func findMoves(removed, added []movedLine, ignoreSpace bool) []moveRun {
	type hunkKey struct {
		hunk int
		key  string
	}
	byKey := map[string][]int{}
	inHunk := map[hunkKey]bool{}
	for i, l := range removed {
		byKey[l.key] = append(byKey[l.key], i)
		inHunk[hunkKey{l.hunk, l.key}] = true
	}
	// found are the runs that ended long enough, each with every place its
	// lines were removed from: they started together and went on together.
	var found [][]moveRun
	var runs []moveRun
	end := func() {
		if len(runs) > 0 && longEnough(added[runs[0].add:runs[0].add+runs[0].n]) {
			found = append(found, runs)
		}
	}
	for i, a := range added {
		var further []moveRun
		for _, r := range runs {
			d := r.del + r.n
			if follows(added, i) && d < len(removed) && follows(removed, d) && removed[d].key == a.key &&
				(ignoreSpace || a.key == "" || a.indent-removed[d].indent == r.shift) {
				r.n++
				further = append(further, r)
			}
		}
		if len(further) > 0 {
			runs = further
			continue
		}
		end()
		runs = nil
		if !strings.ContainsFunc(a.key, isAlnum) || inHunk[hunkKey{a.hunk, a.key}] {
			continue
		}
		from := byKey[a.key]
		for _, d := range from[:min(len(from), maxMoveSources)] {
			runs = append(runs, moveRun{add: i, del: d, n: 1, shift: a.indent - removed[d].indent})
		}
	}
	end()
	slices.SortStableFunc(found, func(a, b []moveRun) int { return b[0].n - a[0].n })
	claimed := make([]bool, len(removed))
	var moves []moveRun
	for _, places := range found {
		free := slices.IndexFunc(places, func(r moveRun) bool { return !slices.Contains(claimed[r.del:r.del+r.n], true) })
		if free < 0 {
			continue
		}
		r := places[free]
		for i := r.del; i < r.del+r.n; i++ {
			claimed[i] = true
		}
		moves = append(moves, r)
	}
	return moves
}

// follows tells whether lines[i] is the line after lines[i-1] in its file.
func follows(lines []movedLine, i int) bool {
	return i > 0 && lines[i].file == lines[i-1].file && lines[i].no == lines[i-1].no+1
}

func isAlnum(c rune) bool { return unicode.IsLetter(c) || unicode.IsDigit(c) }

// longEnough tells whether a run of lines is long enough to be code that
// moved: lines with a letter or digit count, with their letters and digits.
func longEnough(lines []movedLine) bool {
	var n, chars int
	for _, l := range lines {
		c := 0
		for _, r := range l.key {
			if isAlnum(r) {
				c++
			}
		}
		if c > 0 {
			n, chars = n+1, chars+c
		}
	}
	return n >= minMovedLines && chars >= minMovedAlnum
}
