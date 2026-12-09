package server

import (
	"context"
	"slices"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// A stack is a chain of pull requests each based on the branch of the one
// below it: A into main, B into A's branch, C into B's. Stacking tools push
// every branch above a changed one again, so the top of a stack holds all of
// it, but not always: a member pushed to alone leaves the ones above on its
// older revision until they get stacked on it again.

// stackIndex links the pull requests of a repository that are based on the
// branch of another one.
type stackIndex struct {
	parent   map[int]int   // the pull request each is based on
	children map[int][]int // the pull requests based on each, by number
}

// trunkFanOut is how many open pull requests can be based on one branch of a
// stack: more make it a trunk, like a develop branch with a pull request
// into main open while features land on it.
const trunkFanOut = 5

// newStackIndex links prs by their branches. None is based on a branch of a
// fork, on the default branch, which no feature branch is, or on a trunk. A
// branch that is the head of two pull requests, as a backport does, links to
// neither: their bases differ, and with them where a stack on it would start.
func newStackIndex(prs []github.PRSummary) stackIndex {
	x := stackIndex{parent: map[int]int{}, children: map[int][]int{}}
	heads := map[string][]int{}
	for _, p := range prs {
		if !p.CrossRepo && !p.DefaultHead {
			heads[p.HeadRef] = append(heads[p.HeadRef], p.Number)
		}
	}
	for _, p := range prs {
		if below := heads[p.BaseRef]; len(below) == 1 && below[0] != p.Number {
			x.parent[p.Number] = below[0]
			x.children[below[0]] = append(x.children[below[0]], p.Number)
		}
	}
	for n, c := range x.children {
		if len(c) > trunkFanOut {
			for _, child := range c {
				delete(x.parent, child)
			}
			delete(x.children, n)
		}
		slices.Sort(c)
	}
	return x
}

// stack lists the pull requests stacked with number: those below it, bottom
// first, then it, then those above it, depth first. Pull requests stacked on
// one below it but not on it are left out. Branches based on each other in
// a circle end the walk where it would come round.
func (x stackIndex) stack(number int) []int {
	seen := map[int]bool{number: true}
	var below []int
	for p, ok := x.parent[number]; ok && !seen[p]; p, ok = x.parent[p] {
		seen[p] = true
		below = append(below, p)
	}
	slices.Reverse(below)
	members := append(below, number)
	var above func(int)
	above = func(n int) {
		for _, c := range x.children[n] {
			if !seen[c] {
				seen[c] = true
				members = append(members, c)
				above(c)
			}
		}
	}
	above(number)
	return members
}

// stackRev is a member of a stack at one of its revisions.
type stackRev struct {
	Number int
	tracker.Revision
}

// stackSide is a member of the diff of a stack: the revision of it on each
// side.
type stackSide struct {
	Number int `json:"number"`
	// From is the revision on the left, none when it shows in full.
	From int `json:"from,omitempty"`
	To   int `json:"to"`
	// Behind is set when To lacks the revision of the member below it on the
	// right: its own changes are replayed onto that one, as stacking it again
	// would.
	Behind bool `json:"behind,omitempty"`
}

// stackDiffResponse is the diff of a stack, its files tagged with the
// members whose own changes touch them.
type stackDiffResponse struct {
	tracker.DiffResponse
	Members []stackSide `json:"members"`
	// Replays are the files where the own changes of a member replayed onto
	// the member below did not apply cleanly: the right side holds git's
	// conflict markers, or the side git kept. Conflicts are those of the left
	// side.
	Replays []string `json:"replays"`
}

// compareStack lists the files that changed in a stack from one state of it
// to another, members bottom first, from on the first members of to. A state
// is the fold of its members, against where its bottom left its base branch.
// The left side is replayed onto the base of the right, as compare does with
// a revision, so changes from the base branch stay out; without from, the
// left side is that base, and the diff the whole stack. A member only on the
// right shows in full.
func compareStack(ctx context.Context, repo *git.Repo, from, to []stackRev, o git.DiffOptions) (stackDiffResponse, error) {
	steps, replays, err := foldStack(ctx, repo, to)
	if err != nil {
		return stackDiffResponse{}, err
	}
	base, right := to[0].Base, steps[len(steps)-1]
	resp := stackDiffResponse{
		DiffResponse: tracker.DiffResponse{From: base, To: right, Base: base, Conflicts: []string{}},
		Replays:      jsonPaths(replays),
	}
	// What each member adds to a fold is its own share of the stack, exact
	// even when the member was replayed; a file it changed only on the left
	// is its too.
	owners := map[string][]int{}
	own := func(steps []string, revs []stackRev) error {
		for i, r := range revs {
			paths, err := repo.Paths(ctx, steps[i], steps[i+1])
			if err != nil {
				return err
			}
			for _, p := range paths {
				owners[p] = append(owners[p], r.Number)
			}
		}
		return nil
	}
	if err := own(steps, to); err != nil {
		return stackDiffResponse{}, err
	}
	if len(from) > 0 {
		left, conflicts, err := foldStack(ctx, repo, from)
		if err != nil {
			return stackDiffResponse{}, err
		}
		tree, more, err := repo.RebaseTree(ctx, from[0].Base, base, left[len(left)-1])
		if err != nil {
			return stackDiffResponse{}, err
		}
		resp.From, resp.FromBase, resp.Rebased = tree, from[0].Base, from[0].Base != base
		resp.Conflicts = jsonPaths(git.Union(conflicts, more))
		if err := own(left, from); err != nil {
			return stackDiffResponse{}, err
		}
	}
	files, left, err := repo.ChangesMarked(ctx, resp.From, right, o)
	if err != nil {
		return stackDiffResponse{}, err
	}
	resp.CommentOnly = len(left)
	for i := range files {
		f := &files[i]
		f.PRs = slices.Compact(slices.Sorted(slices.Values(slices.Concat(owners[f.Old], owners[f.New]))))
	}
	resp.Files, resp.Effort = files, tracker.EstimateEffort(files)
	for i, t := range to {
		side := stackSide{Number: t.Number, To: t.N}
		if i > 0 {
			on, err := repo.IsAncestor(ctx, to[i-1].SHA, t.SHA)
			if err != nil {
				return stackDiffResponse{}, err
			}
			side.Behind = !on
		}
		if i < len(from) {
			side.From = from[i].N
		}
		resp.Members = append(resp.Members, side)
	}
	return resp, nil
}

// foldStack lays the own changes of each member, its Base..SHA, onto what is
// below it, bottom first: the stack as it is once each member sits on the
// one below it, as stacking it again leaves it. A member already on what is
// below it is taken as it is, so a stack stacked again folds into the commit
// of its top with no merge. steps are where the fold stands, from the base
// of the bottom to after the top, a commit or a tree each; conflicts are the
// paths that did not replay cleanly and keep git's conflict markers.
func foldStack(ctx context.Context, repo *git.Repo, revs []stackRev) (steps, conflicts []string, err error) {
	steps = []string{revs[0].Base}
	for _, r := range revs {
		next, c, err := repo.RebaseTree(ctx, r.Base, steps[len(steps)-1], r.SHA)
		if err != nil {
			return nil, nil, err
		}
		steps, conflicts = append(steps, next), git.Union(conflicts, c)
	}
	return steps, conflicts, nil
}

// stackRangeDiff is the range-diff of one member of a stack between two
// states of it.
type stackRangeDiff struct {
	Number int    `json:"number"`
	From   int    `json:"from,omitempty"` // none when the member is new on the right
	To     int    `json:"to"`
	Text   string `json:"text"`
}

// rangeDiffStack pairs the commits of each member of to with those it had in
// from: a member only in to has every commit new.
func rangeDiffStack(ctx context.Context, repo *git.Repo, from, to []stackRev) ([]stackRangeDiff, error) {
	diffs := []stackRangeDiff{}
	for _, t := range to {
		d := stackRangeDiff{Number: t.Number, To: t.N}
		oldBase, oldHead := t.Base, t.Base
		if j := slices.IndexFunc(from, func(f stackRev) bool { return f.Number == t.Number }); j >= 0 {
			d.From, oldBase, oldHead = from[j].N, from[j].Base, from[j].SHA
		}
		var err error
		if d.Text, err = repo.RangeDiff(ctx, oldBase, oldHead, t.Base, t.SHA); err != nil {
			return nil, err
		}
		diffs = append(diffs, d)
	}
	return diffs, nil
}

// jsonPaths spells paths of git's as the file lists do.
func jsonPaths(paths []string) []string {
	spelled := []string{}
	for _, p := range paths {
		spelled = append(spelled, git.JSONPath(p))
	}
	return spelled
}
