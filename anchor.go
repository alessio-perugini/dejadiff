package main

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
)

// errDraftNotChanged fails keeping on its line, or making a file comment
// of, a draft a push did not flag: there is nothing to settle.
var errDraftNotChanged = errors.New("the draft's lines did not change: nothing to settle")

// LineChange flags a draft on lines that a push changed or deleted. The
// draft's own line, side and blob already point at the nearest lines of
// the new head; this keeps the lines it was written on, to show. GitHub is
// not sent the draft until the user keeps it where it is now, makes it a
// comment on the file, or discards it.
type LineChange struct {
	Old       []string `json:"old"`                 // the lines as they read when it was written
	Line      int      `json:"line"`                // where it was written
	StartLine int      `json:"startLine,omitempty"` // the first line of a range
	// Gone is set when the file is no longer there to comment on a line of:
	// the draft keeps its old line, which the head has not.
	Gone bool `json:"gone,omitempty"`
}

// draftMove is a draft on lines that a new head takes to other lines, or
// flags: From is the draft as it was, To as it goes on the new head.
type draftMove struct{ From, To Draft }

// anchored tells whether d sits where a was: the same lines of the same
// file, counted in the same blob.
func (d Draft) anchored(a Draft) bool {
	return d.Path == a.Path && d.Line == a.Line && d.StartLine == a.StartLine && d.Side == a.Side && d.Blob == a.Blob
}

// movedDrafts follows the drafts on lines to the latest revision of revs,
// from oldHead, the head they were written on or last moved to. Each draft
// is counted in a blob, so its lines go through the diff of that blob to
// the file's blob in the new head, on its side: the head's on the right,
// its merge base's on the left. That holds for a fast-forward push and a
// force push or rebase alike, and a rename from oldHead takes the draft to
// the new path. A line the diff changed or deleted is not moved silently:
// the draft goes to the nearest line, flagged with the lines it was on. A
// draft on a file and a reply need no moving.
func movedDrafts(ctx context.Context, repo *Repo, oldHead string, revs []Revision, drafts []Draft, missing map[string]bool) ([]draftMove, error) {
	i := latestBuilt(revs)
	if i < 0 || i != len(revs)-1 || revs[i].Base == "" || !slices.ContainsFunc(drafts, func(d Draft) bool { return d.Line > 0 }) {
		return nil, nil
	}
	newBase, newHead := revs[i].Base, revs[i].SHA
	renamed := map[string]string{}
	if oldHead != "" && oldHead != newHead && !missing[oldHead] {
		changes, err := repo.rawChanges(ctx, oldHead, newHead)
		if err != nil {
			return nil, err
		}
		for _, c := range changes {
			if c.Status == "R" {
				renamed[c.Old] = c.New
			}
		}
	}
	files, err := headFiles(ctx, repo, newBase, newHead)
	if err != nil {
		return nil, err
	}
	var moves []draftMove
	for _, d := range drafts {
		if d.Line <= 0 {
			continue
		}
		path := cmp.Or(renamed[d.Path], d.Path)
		blob, err := sideBlob(ctx, repo, files, newHead, path, d.Side)
		if err != nil {
			return nil, err
		}
		to := d
		to.Path = path
		switch blob {
		case d.Blob:
		case "", nullBlob:
			to.Changed, err = changeOf(ctx, repo, d, true)
		default:
			to.Changed, err = moveLines(ctx, repo, &to, blob)
		}
		if err != nil {
			return nil, err
		}
		if !to.anchored(d) || to.Changed != d.Changed {
			moves = append(moves, draftMove{From: d, To: to})
		}
	}
	return moves, nil
}

// sideBlob is the blob of path on side in the pull request's diff at head,
// files by their path there: the head's on the right, its merge base's on
// the left. A file the diff leaves alone is the same on both. It is ""
// when head has no such file.
func sideBlob(ctx context.Context, repo *Repo, files map[string]FileChange, head, path, side string) (string, error) {
	if c, ok := files[path]; ok {
		if side == "LEFT" {
			return c.OldBlob, nil
		}
		return c.Blob, nil
	}
	return repo.blobAt(ctx, head, path)
}

// moveLines takes the lines of d, a copy of a draft, through the diff of
// its blob to blob, and tells how they changed: nil when none of them did.
func moveLines(ctx context.Context, repo *Repo, d *Draft, blob string) (*LineChange, error) {
	from := *d
	hunks, err := repo.blobHunks(ctx, d.Blob, blob)
	if err != nil {
		return nil, err
	}
	var changed bool
	d.StartLine, d.Line, changed = mapLines(hunks, d.StartLine, d.Line)
	d.Blob = blob
	if !changed {
		return from.Changed, nil
	}
	return changeOf(ctx, repo, from, false)
}

// changeOf flags d, whose lines changed, with the lines it was written on.
// A draft flagged before keeps the lines it was first written on.
func changeOf(ctx context.Context, repo *Repo, d Draft, gone bool) (*LineChange, error) {
	if d.Changed != nil {
		c := *d.Changed
		c.Gone = gone
		return &c, nil
	}
	old, err := repo.blobLines(ctx, d.Blob, cmp.Or(d.StartLine, d.Line), d.Line)
	if err != nil {
		return nil, err
	}
	return &LineChange{Old: old, Line: d.Line, StartLine: d.StartLine, Gone: gone}, nil
}

// mapLines follows the lines start to end of a file, start 0 for the one
// line end, through hunks of its diff to a new version, [old start, old
// count, new start, new count] each, as git diff -U0 writes them: to where
// they are there, with changed set when a hunk changed, deleted or put new
// lines among them. Then they go to the nearest lines.
func mapLines(hunks [][4]int, start, end int) (newStart, newEnd int, changed bool) {
	first := cmp.Or(start, end)
	for _, h := range hunks {
		os, on := h[0], h[1]
		if (on > 0 && os <= end && os+on > first) || (on == 0 && os >= first && os < end) {
			changed = true
		}
	}
	// The nearest line is the first that stands where the line was: one
	// a hunk deleted goes to the line above.
	newEnd, _ = mapLine(hunks, end)
	newEnd = max(newEnd, 1)
	if start > 0 {
		newStart, _ = mapLine(hunks, start)
		newStart = max(newStart, 1)
	}
	if newStart >= newEnd {
		newStart = 0
	}
	return newStart, newEnd, changed
}

// blobAt is the blob of path at rev, "" when rev has no file there.
func (r *Repo) blobAt(ctx context.Context, rev, path string) (string, error) {
	p := gitPath(path)
	if strings.ContainsAny(p, "\n\r") { // cat-file reads one object name per line
		return "", nil
	}
	out, err := r.run(ctx, nil, strings.NewReader(rev+":"+p+"\n"), "cat-file", "--batch-check=%(objecttype) %(objectname)")
	if err != nil {
		return "", err
	}
	kind, sha, _ := strings.Cut(strings.TrimSpace(string(out)), " ")
	if kind != "blob" {
		return "", nil
	}
	return sha, nil
}

// blobHunks are the hunks of the diff of blob from to blob to, without
// lines around them.
func (r *Repo) blobHunks(ctx context.Context, from, to string) ([][4]int, error) {
	out, err := r.run(ctx, nil, nil, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", from, to)
	if err != nil {
		return nil, err
	}
	return parseHunks(string(out)), nil
}

// blobLines reads lines start to end of a blob, none of a blob too big to
// show.
func (r *Repo) blobLines(ctx context.Context, blob string, start, end int) ([]string, error) {
	size, err := r.git(ctx, "cat-file", "-s", blob)
	if err != nil {
		return nil, err
	}
	if n, err := strconv.Atoi(size); err != nil || n > maxBlobBytes {
		return []string{}, nil
	}
	body, err := r.run(ctx, nil, nil, "cat-file", "blob", blob)
	if err != nil {
		return nil, err
	}
	all := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
	from, to := min(start-1, len(all)), min(end, len(all))
	return slices.Clone(all[from:to]), nil
}

// moveDrafts moves the drafts of moves that are still where they were, to
// where the new head has them. The text stays as the user left it: only
// the lines, the path and the blob move. It changes a copy: the store's
// readers share the slice they got.
func (p *PR) moveDrafts(moves []draftMove) {
	if len(moves) == 0 {
		return
	}
	drafts := slices.Clone(p.Review.Drafts)
	for _, m := range moves {
		i := slices.IndexFunc(drafts, func(d Draft) bool { return d.ID == m.From.ID })
		if i < 0 || !drafts[i].anchored(m.From) {
			continue
		}
		d := &drafts[i]
		d.Path, d.Line, d.StartLine, d.Side, d.Blob, d.Changed = m.To.Path, m.To.Line, m.To.StartLine, m.To.Side, m.To.Blob, m.To.Changed
	}
	p.Review.Drafts = drafts
}

// settleDraft clears the flag of a draft whose lines a push changed: to
// "line" keeps it on the nearest lines, where it went, and to "file" makes
// it a comment on the file. It tells whether there is a draft with id.
func (p *PR) settleDraft(id, to string) (bool, error) {
	i := slices.IndexFunc(p.Review.Drafts, func(d Draft) bool { return d.ID == id })
	if i < 0 {
		return false, nil
	}
	d := p.Review.Drafts[i]
	switch {
	case d.Changed == nil:
		return true, errDraftNotChanged
	case to == "line" && d.Changed.Gone:
		return true, errors.New("the file is gone: make it a comment on the file or discard it")
	case to == "file":
		d.Line, d.StartLine, d.Side, d.Blob = 0, 0, "", ""
	case to != "line":
		return true, errors.New(`expected to keep it on its "line" or put it on the "file"`)
	}
	d.Changed = nil
	drafts := slices.Clone(p.Review.Drafts)
	drafts[i] = d
	p.Review.Drafts = drafts
	return true, nil
}
