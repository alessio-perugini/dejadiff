package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// writeLandError answers a failed write that lands a pull request: GitHub's
// refusal for want of permission with what the token takes, any other
// refusal of GitHub, such as a head that moved, as a conflict with its
// message, and a failure to reach GitHub as a bad gateway.
func writeLandError(w http.ResponseWriter, err error, doing, scopes string) {
	var gerrs github.GQLErrors
	var status *github.StatusError
	switch {
	case github.CannotWrite(err):
		writeError(w, http.StatusForbidden, fmt.Errorf("%s; %s %s", strings.TrimPrefix(err.Error(), "github: "), doing, scopes))
	case errors.As(err, &gerrs), errors.As(err, &status) && status.Code < 500:
		writeError(w, http.StatusConflict, fmt.Errorf("GitHub refused %s: %s", doing, strings.TrimPrefix(err.Error(), "github: ")))
	default:
		writeError(w, http.StatusBadGateway, err)
	}
}

// refOf is the pull request a path names, tracked or not: the inbox lands
// pull requests never opened in dejadiff too.
func refOf(w http.ResponseWriter, r *http.Request) (github.PRRef, bool) {
	n, _ := strconv.Atoi(r.PathValue("number"))
	ref := github.PRRef{Owner: github.Canonical(r.PathValue("owner")), Repo: github.Canonical(r.PathValue("repo")), Number: n}
	if !ref.Valid() {
		writeError(w, http.StatusBadRequest, errors.New("invalid pull request reference"))
		return github.PRRef{}, false
	}
	return ref, true
}

// mergeState tells what GitHub lets the user do to land the pull request now.
func (s *Server) mergeState(w http.ResponseWriter, r *http.Request) {
	ref, ok := refOf(w, r)
	if !ok {
		return
	}
	state, err := s.tracker.GH.MergeState(r.Context(), ref)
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
	doing, methods := "merging", github.MergeMethods
	if update {
		doing, methods = "updating the branch", github.UpdateMethods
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
		case !git.SHARe.MatchString(body.Head):
			writeError(w, http.StatusBadRequest, errors.New("expected the head the user saw"))
			return
		}
		// Once sent, the write is GitHub's to finish even if the page goes away.
		ctx := context.WithoutCancel(r.Context())
		state, err := s.tracker.GH.MergeState(ctx, ref)
		if err != nil {
			writeError(w, http.StatusBadGateway, err)
			return
		}
		if update {
			err = s.tracker.GH.UpdateBranch(ctx, state.ID, body.Method, body.Head)
		} else {
			err = s.tracker.GH.Merge(ctx, state.ID, body.Method, body.Head, body.Auto)
		}
		if err != nil {
			writeLandError(w, err, doing, github.LandScopes)
			return
		}
		// GitHub took the write: a read that fails after it is no failure of
		// it, and the state is then the one before, with what the write did.
		after, err := s.tracker.GH.MergeState(ctx, ref)
		if err != nil {
			log.Printf("%s of %s done, its state after: %v", doing, ref.Key(), err) // #nosec G706 -- the key is of names ref.Valid checked.
			after = state
			switch {
			case update:
				after.CanUpdate = false
			case body.Auto:
				after.AutoMerge = body.Method
			default:
				after.State = "MERGED"
			}
		}
		writeJSON(w, http.StatusOK, after)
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
		if err := s.tracker.GH.Rerun(context.WithoutCancel(r.Context()), pr.PRRef, job, failed); err != nil {
			writeLandError(w, err, doing, github.RerunScopes)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
