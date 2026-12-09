package server

import (
	"context"
	"errors"
	"net/http"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// errNotRebased is the Base view asked of two revisions on one merge base:
// nothing came in from the base between them.
var errNotRebased = errors.New("both revisions have the same merge base: nothing came in from the base")

// baseResponse is what the base branch brought between the merge bases of
// two revisions under the pull request's files: its diff, the files listed
// as the diff lists them, and the base commits that touched them, oldest
// first.
type baseResponse struct {
	tracker.DiffResponse
	Commits []git.Commit `json:"commits"`
}

// base shows what came in from the base when revision "to" moved onto
// another merge base than revision "from".
func (s *Server) base(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	from, err := pr.Revision(q.Get("from"))
	var to tracker.Revision
	if err == nil {
		to, err = pr.Revision(q.Get("to"))
	}
	if err == nil && (from.Base == "" || to.Base == "" || from.Base == to.Base) {
		err = errNotRebased
	}
	var opts git.DiffOptions
	if err == nil {
		opts, err = diffOptions(q)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	resp, err := baseChanges(r.Context(), repo, from, to, opts)
	if err == nil {
		err = markOwners(r.Context(), repo, pr.OwnersBase(), &resp.DiffResponse)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// baseChanges diffs the merge base of from against the one of to, limited
// to the files the pull request changes in either revision, by any of their
// paths, and lists the commits of the base that touched them.
func baseChanges(ctx context.Context, repo *git.Repo, from, to tracker.Revision, o git.DiffOptions) (baseResponse, error) {
	paths := map[string]bool{}
	for _, rev := range []tracker.Revision{from, to} {
		changed, err := repo.Paths(ctx, rev.Base, rev.SHA)
		if err != nil {
			return baseResponse{}, err
		}
		for _, p := range changed {
			paths[p] = true
		}
	}
	files, left, err := repo.ChangesMarked(ctx, from.Base, to.Base, o)
	if err != nil {
		return baseResponse{}, err
	}
	resp := baseResponse{
		DiffResponse: tracker.DiffResponse{From: from.Base, To: to.Base, Files: keepFiles(files, paths), Conflicts: []string{},
			CommentOnly: len(keepFiles(left, paths))},
		Commits: []git.Commit{},
	}
	resp.Effort = tracker.EstimateEffort(resp.Files)
	if len(resp.Files) == 0 {
		return resp, nil
	}
	spelled := make([]string, 0, 2*len(resp.Files))
	for _, f := range resp.Files {
		spelled = append(spelled, git.Path(f.Old))
		if f.New != f.Old {
			spelled = append(spelled, git.Path(f.New))
		}
	}
	resp.Commits, err = repo.Log(ctx, from.Base, to.Base, spelled...)
	return resp, err
}

// keepFiles keeps the files of a diff with a path among paths, and the moves
// between them, numbered anew: a move to a file left out goes with it.
func keepFiles(files []git.FileChange, paths map[string]bool) []git.FileChange {
	index := make(map[int]int, len(files))
	kept := []git.FileChange{}
	for i, f := range files {
		if paths[f.Old] || paths[f.New] {
			index[i] = len(kept)
			kept = append(kept, f)
		}
	}
	for i, f := range kept {
		var moved []git.Move
		for _, m := range f.Moved {
			if j, ok := index[m.File]; ok {
				m.File = j
				moved = append(moved, m)
			}
		}
		kept[i].Moved = moved
	}
	return kept
}
