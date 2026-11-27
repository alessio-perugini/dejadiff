package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// mergeStateQuery selects what landing a pull request needs to know: how
// the repository lets it be merged, and whether GitHub lets the token's user
// merge it now, turn on auto-merge or bring its branch up to date.
const mergeStateQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      id state isDraft headRefOid baseRefName mergeable mergeStateStatus
      viewerCanUpdateBranch viewerCanEnableAutoMerge
      autoMergeRequest { mergeMethod }
    }
  }
}`

// MergeState is what GitHub lets the token's user do to land a pull request
// now. Status is GitHub's mergeStateStatus: CLEAN, UNSTABLE or HAS_HOOKS
// merge now, BLOCKED waits on reviews or checks, BEHIND on an update of the
// branch, DIRTY has conflicts, DRAFT and UNKNOWN as they say. Methods are the
// merge methods the repository allows, MERGE, SQUASH and REBASE, and Default
// the one GitHub offers the user first. CanUpdate is set when the base has
// moved on and the user may bring the branch up to date; CanAutoMerge when
// auto-merge can be turned on, and AutoMerge is the method of the one on.
type MergeState struct {
	ID           string   `json:"-"`
	State        string   `json:"state"`
	Draft        bool     `json:"draft,omitempty"`
	Head         string   `json:"head"`
	Base         string   `json:"base"`
	Mergeable    string   `json:"mergeable"`
	Status       string   `json:"status"`
	Methods      []string `json:"methods"`
	Default      string   `json:"default,omitempty"`
	CanUpdate    bool     `json:"canUpdate,omitempty"`
	CanAutoMerge bool     `json:"canAutoMerge,omitempty"`
	AutoMerge    string   `json:"autoMerge,omitempty"`
}

// MergeState reads what GitHub lets the token's user do to land a pull
// request now.
func (g *GitHub) MergeState(ctx context.Context, ref PRRef) (MergeState, error) {
	var data struct {
		Repository *struct {
			MergeCommitAllowed, SquashMergeAllowed, RebaseMergeAllowed bool
			ViewerDefaultMergeMethod                                   string
			PullRequest                                                *struct {
				ID, State, HeadRefOid, BaseRefName string
				IsDraft                            bool
				Mergeable, MergeStateStatus        string
				ViewerCanUpdateBranch              bool
				ViewerCanEnableAutoMerge           bool
				AutoMergeRequest                   *struct{ MergeMethod string }
			}
		}
	}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	if err := g.graphql(ctx, mergeStateQuery, vars, &data); err != nil {
		return MergeState{}, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return MergeState{}, fmt.Errorf("github: %s not found", ref.Key())
	}
	repo, pr := data.Repository, data.Repository.PullRequest
	s := MergeState{
		ID: pr.ID, State: pr.State, Draft: pr.IsDraft, Head: pr.HeadRefOid, Base: pr.BaseRefName,
		Mergeable: pr.Mergeable, Status: pr.MergeStateStatus, Methods: []string{}, Default: repo.ViewerDefaultMergeMethod,
		CanUpdate: pr.ViewerCanUpdateBranch, CanAutoMerge: pr.ViewerCanEnableAutoMerge,
	}
	// In the order GitHub's page lists them.
	for i, ok := range []bool{repo.MergeCommitAllowed, repo.SquashMergeAllowed, repo.RebaseMergeAllowed} {
		if ok {
			s.Methods = append(s.Methods, mergeMethods[i])
		}
	}
	if pr.AutoMergeRequest != nil {
		s.AutoMerge = pr.AutoMergeRequest.MergeMethod
	}
	return s, nil
}

// mergeMethods are the ways GitHub merges a pull request, and
// updateMethods those it brings a branch up to date with its base.
var (
	mergeMethods  = []string{"MERGE", "SQUASH", "REBASE"}
	updateMethods = []string{"MERGE", "REBASE"}
)

// Merge merges the pull request with node id by method, MERGE, SQUASH or
// REBASE, with GitHub's own commit message; with auto, it turns on
// auto-merge instead, which merges once its reviews and checks let it.
// Either is refused when the head is no longer head, so a push the user has
// not seen is never merged.
func (g *GitHub) Merge(ctx context.Context, id, method, head string, auto bool) error {
	field := "mergePullRequest"
	if auto {
		field = "enablePullRequestAutoMerge"
	}
	query := "mutation($id: ID!, $method: PullRequestMergeMethod!, $head: GitObjectID!) {\n  " + field +
		"(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $head}) { clientMutationId }\n}"
	var data map[string]*struct{ ClientMutationID *string }
	if err := g.graphql(ctx, query, map[string]any{"id": id, "method": method, "head": head}, &data); err != nil {
		return err
	}
	if data[field] == nil {
		return errors.New("github: the pull request was not merged")
	}
	return nil
}

const updateBranchMutation = `mutation($id: ID!, $method: PullRequestBranchUpdateMethod!, $head: GitObjectID!) {
  updatePullRequestBranch(input: {pullRequestId: $id, updateMethod: $method, expectedHeadOid: $head}) { clientMutationId }
}`

// UpdateBranch brings the branch of the pull request with node id up to
// date with its base, by method, MERGE or REBASE, refused when the head is
// no longer head. A rebase rewrites the branch: the next sync finds a new
// revision, as for any force push.
func (g *GitHub) UpdateBranch(ctx context.Context, id, method, head string) error {
	var data struct {
		UpdatePullRequestBranch *struct{ ClientMutationID *string }
	}
	if err := g.graphql(ctx, updateBranchMutation, map[string]any{"id": id, "method": method, "head": head}, &data); err != nil {
		return err
	}
	if data.UpdatePullRequestBranch == nil {
		return errors.New("github: the branch was not updated")
	}
	return nil
}

// Rerun re-runs the job of an Actions check; with failed, every failed job
// of its workflow run instead, which GitHub runs again with the jobs they
// need.
func (g *GitHub) Rerun(ctx context.Context, ref PRRef, job int64, failed bool) error {
	elems := []string{"repos", ref.Owner, ref.Repo, "actions"}
	if !failed {
		return g.restPost(ctx, append(elems, "jobs", strconv.FormatInt(job, 10), "rerun")...)
	}
	var j struct {
		RunID int64 `json:"run_id"`
	}
	if err := g.rest(ctx, &j, append(elems, "jobs", strconv.FormatInt(job, 10))...); err != nil {
		return err
	}
	return g.restPost(ctx, append(elems, "runs", strconv.FormatInt(j.RunID, 10), "rerun-failed-jobs")...)
}

// restPost POSTs an empty body to the REST API at the path made of elems.
// A refusal comes back as a statusError with GitHub's message.
func (g *GitHub) restPost(ctx context.Context, elems ...string) error {
	u, err := url.JoinPath(g.restEndpoint, elems...)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, nil) //nolint:gosec // G704: the host is GitHub's API; the path is built from validated names and numbers
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := g.client.Do(req) //nolint:gosec // G704: see the request above
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode/100 == 2 {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
	var body struct{ Message string }
	msg := string(bytes.TrimSpace(raw))
	if json.Unmarshal(raw, &body) == nil && body.Message != "" {
		msg = body.Message
	}
	return &statusError{code: resp.StatusCode, msg: fmt.Sprintf("github: %s: %s", resp.Status, msg)}
}

// What landing a pull request takes of the token beyond reading it, said
// after GitHub's own message when it refuses for want of permission.
const (
	landScopes = "takes the repo scope with a classic token (gh auth refresh -s repo) " +
		"or Contents: write and Pull requests: write with a fine-grained one; restart dejadiff after changing the token"
	rerunScopes = "takes the repo scope with a classic token (gh auth refresh -s repo) " +
		"or Actions: write with a fine-grained one; restart dejadiff after changing the token"
)

// writeLandError answers a failed write that lands a pull request: GitHub's
// refusal for want of permission with what the token takes, any other
// refusal of GitHub, such as a head that moved, as a conflict with its
// message, and a failure to reach GitHub as a bad gateway.
func writeLandError(w http.ResponseWriter, err error, doing, scopes string) {
	var gerrs gqlErrors
	var status *statusError
	switch {
	case cannotWrite(err):
		writeError(w, http.StatusForbidden, fmt.Errorf("%s; %s %s", strings.TrimPrefix(err.Error(), "github: "), doing, scopes))
	case errors.As(err, &gerrs), errors.As(err, &status) && status.code < 500:
		writeError(w, http.StatusConflict, fmt.Errorf("GitHub refused %s: %s", doing, strings.TrimPrefix(err.Error(), "github: ")))
	default:
		writeError(w, http.StatusBadGateway, err)
	}
}

// refOf is the pull request a path names, tracked or not: the inbox lands
// pull requests never opened in dejadiff too.
func refOf(w http.ResponseWriter, r *http.Request) (PRRef, bool) {
	n, _ := strconv.Atoi(r.PathValue("number"))
	ref := PRRef{Owner: canonical(r.PathValue("owner")), Repo: canonical(r.PathValue("repo")), Number: n}
	if !ref.valid() {
		writeError(w, http.StatusBadRequest, errors.New("invalid pull request reference"))
		return PRRef{}, false
	}
	return ref, true
}

// mergeState tells what GitHub lets the user do to land the pull request now.
func (s *Server) mergeState(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	state, err := s.tracker.gh.MergeState(r.Context(), ref)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// landRequest is the body of a merge or an update of the branch: how, and
// the head the user saw, which GitHub refuses the write for once it moved.
type landRequest struct {
	Method string `json:"method"`
	Head   string `json:"head"`
	Auto   bool   `json:"auto"`
}

// land answers a write that lands the pull request, merging it (update false)
// or bringing its branch up to date (update true), by one of the methods it
// takes, with what GitHub lets the user do after. The page syncs the pull
// request itself after, as at a push.
func (s *Server) land(update bool) http.HandlerFunc {
	doing, methods := "merging", mergeMethods
	if update {
		doing, methods = "updating the branch", updateMethods
	}
	return func(w http.ResponseWriter, r *http.Request) {
		ref, ok := refOf(w, r)
		if !ok {
			return
		}
		var body landRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		switch {
		case !slices.Contains(methods, body.Method):
			writeError(w, http.StatusBadRequest, fmt.Errorf("expected the method %s", strings.Join(methods, ", ")))
			return
		case !shaRe.MatchString(body.Head):
			writeError(w, http.StatusBadRequest, errors.New("expected the head the user saw"))
			return
		}
		// Once sent, the write is GitHub's to finish even if the page goes away.
		ctx := context.WithoutCancel(r.Context())
		state, err := s.tracker.gh.MergeState(ctx, ref)
		if err != nil {
			writeError(w, http.StatusBadGateway, err)
			return
		}
		if update {
			err = s.tracker.gh.UpdateBranch(ctx, state.ID, body.Method, body.Head)
		} else {
			err = s.tracker.gh.Merge(ctx, state.ID, body.Method, body.Head, body.Auto)
		}
		if err != nil {
			writeLandError(w, err, doing, landScopes)
			return
		}
		if state, err = s.tracker.gh.MergeState(ctx, ref); err != nil {
			writeError(w, http.StatusBadGateway, err)
			return
		}
		writeJSON(w, http.StatusOK, state)
	}
}

// rerun re-runs one of the Actions checks of a pull request, or with failed
// the failed jobs of its workflow run. The checks read again show it pending
// once GitHub has queued it.
func (s *Server) rerun(failed bool) http.HandlerFunc {
	doing := map[bool]string{false: "re-running the job", true: "re-running the failed jobs"}[failed]
	return func(w http.ResponseWriter, r *http.Request) {
		pr, job, ok := s.actionsJob(w, r)
		if !ok {
			return
		}
		if err := s.tracker.gh.Rerun(context.WithoutCancel(r.Context()), pr.PRRef, job, failed); err != nil {
			writeLandError(w, err, doing, rerunScopes)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
