package tracker

import (
	"context"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

// DiffResponse lists the files of a diff, the generated ones marked; their
// patches are loaded with fileDiffs, between From and To, as the page needs them.
type DiffResponse struct {
	From  string           `json:"from"`
	To    string           `json:"to"`
	Files []git.FileChange `json:"files"`
	// Base and FromBase, in the diff of a stack, are where its two states
	// left the base branch.
	Base     string `json:"base,omitempty"`
	FromBase string `json:"fromBase,omitempty"`
	// Rebased is set when the "from" revision was replayed onto the base of
	// the "to" revision, hiding the changes that came from the base branch.
	Rebased   bool     `json:"rebased"`
	Conflicts []string `json:"conflicts"`
	// BaseFiles, when Rebased, is how many files the base branch changed
	// between the two merge bases, which the replay left out of the diff,
	// and BaseTouched are the files of the diff among them, by their path
	// on the right side: the lines round the author's change there may
	// have moved under it.
	BaseFiles   int      `json:"baseFiles,omitempty"`
	BaseTouched []string `json:"baseTouched,omitempty"`
	// CommentOnly, with IgnoreComments, is how many files the diff leaves
	// out because they change nothing but comments and blank lines.
	CommentOnly int    `json:"commentOnly,omitempty"`
	Effort      Effort `json:"effort"`
	// Codeowners is the CODEOWNERS file the owners of the files come from,
	// none when the base of the pull request has none.
	Codeowners *git.Codeowners `json:"codeowners,omitempty"`
}

// Compare lists the files that changed from revision from to revision to,
// or from to's merge base when from is nil, with the effort of reviewing
// them. A from revision on another base is replayed onto to's base first.
func Compare(ctx context.Context, repo *git.Repo, from *Revision, to Revision, o git.DiffOptions) (DiffResponse, error) {
	resp := DiffResponse{From: to.Base, To: to.SHA, Conflicts: []string{}}
	o.Unpaired = from == nil
	if from != nil {
		tree, conflicts, err := repo.RebaseTree(ctx, from.Base, to.Base, from.SHA)
		if err != nil {
			return DiffResponse{}, err
		}
		resp.From, resp.Rebased = tree, from.Base != to.Base
		for _, c := range conflicts {
			resp.Conflicts = append(resp.Conflicts, git.JSONPath(c))
		}
	}
	files, left, err := repo.ChangesMarked(ctx, resp.From, resp.To, o)
	if err != nil {
		return DiffResponse{}, err
	}
	resp.Files, resp.CommentOnly, resp.Effort = files, len(left), EstimateEffort(files)
	return resp, nil
}
