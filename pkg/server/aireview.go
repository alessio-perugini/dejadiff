package server

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/ocr"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// The AI review of a diff, by Open Code Review (pkg/ocr). It sends code to
// the model provider ocr is configured with, so it runs only when asked. It
// takes minutes, so it runs on its own: the page of its pull request asks how
// far it is, and every other page, by listAIReviews, which ones run and which
// ended since the user looked. Its findings are the user's to go through:
// nothing reaches GitHub but those they add to their review. The last review
// of each pull request is kept in aiReviewsFile, so a restart loses none; one
// that ran then says it was interrupted.

const aiReviewsFile = "ai-reviews.json"

// The statuses of an AI review. One done with an Error reviewed only some of
// the files.
const (
	aiRunning     = "running"
	aiDone        = "done"
	aiFailed      = "failed"
	aiCancelled   = "cancelled"
	aiInterrupted = "interrupted" // dejadiff stopped while it ran
)

// aiFinding is a finding of an AI review, as a comment to add to the review.
type aiFinding struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	// Blob is the file's blob on the right side of the diff reviewed, which
	// Line, and StartLine when the finding is on a range, are counted in.
	// There is no Line on a finding that has none in the file.
	Blob      string `json:"blob,omitempty"`
	StartLine int    `json:"startLine,omitempty"`
	Line      int    `json:"line,omitempty"`
	Body      string `json:"body"`
	// State is what the user did with it: "added" to their review or
	// "dismissed", empty while it waits for them.
	State string `json:"state,omitempty"`
}

// aiScope is the diff an AI review is of: its two sides, and as the page
// that asked shows it, in words (Label) and in its address (View).
type aiScope struct {
	From  string `json:"from,omitempty"`
	To    string `json:"to,omitempty"`
	Label string `json:"label,omitempty"`
	View  string `json:"view,omitempty"`
}

// aiReview is the last AI review of a pull request.
type aiReview struct {
	Status string `json:"status,omitempty"` // empty before the first one
	aiScope
	StartedAt time.Time    `json:"startedAt,omitzero"`
	EndedAt   time.Time    `json:"endedAt,omitzero"`
	Progress  ocr.Progress `json:"progress,omitzero"`
	Error     string       `json:"error,omitempty"`
	Message   string       `json:"message,omitempty"`
	// Choice is the model the user asked for, empty for ocr's own, and then,
	// once ocr said, the one that did the review.
	ocr.Choice
	Files    int         `json:"files,omitempty"`
	Tokens   int         `json:"tokens,omitempty"`
	Findings []aiFinding `json:"findings,omitempty"`
	// Seen is set once the user looked at how it ended.
	Seen bool `json:"seen,omitempty"`

	cancel    context.CancelFunc
	cancelled bool // by the user
}

// open counts the findings that wait for the user.
func (a *aiReview) open() int {
	n := 0
	for _, f := range a.Findings {
		if f.State == "" {
			n++
		}
	}
	return n
}

// aiReviews are the AI reviews by the key of their pull request. A review is
// there by its pointer, so one replaced writes to nobody.
type aiReviews struct {
	mu      sync.Mutex
	byPR    map[string]*aiReview
	running sync.WaitGroup
	closed  bool
}

var errAIRunning = errors.New("an AI review of the pull request is running already")

// loadAIReviews reads the reviews kept.
func (s *Server) loadAIReviews() {
	s.ai.byPR = map[string]*aiReview{}
	if s.store == nil {
		return // a server of the page alone
	}
	if err := s.store.ReadFile(aiReviewsFile, &s.ai.byPR); err != nil {
		log.Printf("AI reviews: %v", err)
	}
	for _, a := range s.ai.byPR {
		if a.Status == aiRunning {
			a.Status, a.EndedAt = aiInterrupted, time.Now()
		}
	}
}

// saveAIReviews keeps the reviews of the pull requests still tracked. The
// caller holds the lock.
func (s *Server) saveAIReviews() {
	for key := range s.ai.byPR {
		if _, ok := s.store.Get(key); !ok && s.ai.byPR[key].Status != aiRunning {
			delete(s.ai.byPR, key)
		}
	}
	if err := s.store.WriteFile(aiReviewsFile, s.ai.byPR); err != nil {
		log.Printf("save AI reviews: %v", err)
	}
}

// newerRevision is the number of the latest revision of pr, when an AI review
// up to the revision sha is behind it, else 0.
func newerRevision(pr tracker.PR, sha string) int {
	at := slices.IndexFunc(pr.Revisions, func(r tracker.Revision) bool { return r.SHA == sha })
	if last := len(pr.Revisions) - 1; at >= 0 && at < last && !pr.Revisions[last].Missing {
		return pr.Revisions[last].N
	}
	return 0
}

// containerShell runs a command in the container dejadiff runs in, by its id,
// which Docker gives it as its host name; empty outside one.
func containerShell() string {
	if os.Getenv("DEJADIFF_CONTAINER") == "" {
		return ""
	}
	id, err := os.Hostname()
	if err != nil {
		return ""
	}
	return "docker exec -it " + id
}

// aiState answers with the AI review of a pull request, whether ocr is
// installed, and the revision pushed since, if any.
func (s *Server) aiState(w http.ResponseWriter, pr tracker.PR) {
	s.ai.mu.Lock()
	var state aiReview
	if a := s.ai.byPR[pr.Key()]; a != nil {
		state = *a
	}
	s.ai.mu.Unlock()
	writeJSON(w, http.StatusOK, struct {
		Installed bool `json:"installed"`
		Newer     int  `json:"newer,omitempty"`
		// Shell is what goes before a command of ocr the page tells to run.
		Shell string `json:"shell,omitempty"`
		aiReview
	}{ocr.Installed(), newerRevision(pr, state.To), containerShell(), state})
}

// aiProviders lists the model providers set in ocr, for the page to offer.
func (s *Server) aiProviders(w http.ResponseWriter, r *http.Request) {
	list := []ocr.Provider{}
	if ocr.Installed() {
		var err error
		if list, err = ocr.Providers(r.Context()); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, list)
}

// aiModelsFile is a file of the user's own, next to the state: how to reach a
// model provider, an ocr.Ask by its name, where ocr's settings do not say it
// right.
const aiModelsFile = "ai-models.json"

// aiAsk is what aiModelsFile says of a provider, ocr's default one when empty.
func (s *Server) aiAsk(provider string) (ocr.Ask, error) {
	asks := map[string]ocr.Ask{}
	if s.store == nil {
		return ocr.Ask{}, nil
	}
	if err := s.store.ReadFile(aiModelsFile, &asks); err != nil || len(asks) == 0 {
		return ocr.Ask{}, err
	}
	if provider == "" {
		var err error
		if provider, err = ocr.DefaultProvider(); err != nil {
			return ocr.Ask{}, err
		}
	}
	return asks[provider], nil
}

// aiModels asks a model provider set in ocr which models it has.
func (s *Server) aiModels(w http.ResponseWriter, r *http.Request) {
	ask, err := s.aiAsk(r.PathValue("name"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	models, err := ocr.Models(r.Context(), r.PathValue("name"), ask)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, models)
}

func (s *Server) getAIReview(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		s.aiState(w, pr)
	}
}

// aiSummary is an AI review as the pages of other pull requests show it.
type aiSummary struct {
	github.PRRef
	Title     string    `json:"title"`
	Status    string    `json:"status"`
	Label     string    `json:"label,omitempty"`
	View      string    `json:"view,omitempty"`
	StartedAt time.Time `json:"startedAt"`
	EndedAt   time.Time `json:"endedAt,omitzero"`
	Total     int       `json:"total,omitempty"` // the files it reviews
	Done      int       `json:"done,omitempty"`  // of them, those that ended
	Findings  int       `json:"findings,omitempty"`
	Open      int       `json:"open,omitempty"` // of them, those that wait for the user
	Newer     int       `json:"newer,omitempty"`
	Seen      bool      `json:"seen,omitempty"`
}

// listAIReviews lists the last AI review of every pull request: those that
// run first, then the latest to end.
func (s *Server) listAIReviews(w http.ResponseWriter, _ *http.Request) {
	list := []aiSummary{}
	s.ai.mu.Lock()
	for key, a := range s.ai.byPR {
		pr, ok := s.store.Get(key)
		if !ok {
			continue
		}
		done := 0
		for _, f := range a.Progress.Files {
			if f.State == ocr.FileDone || f.State == ocr.FileFailed {
				done++
			}
		}
		list = append(list, aiSummary{PRRef: pr.PRRef, Title: pr.Title, Status: a.Status, Label: a.Label, View: a.View, StartedAt: a.StartedAt, EndedAt: a.EndedAt,
			Total: a.Progress.Total, Done: done, Findings: len(a.Findings), Open: a.open(), Newer: newerRevision(pr, a.To), Seen: a.Seen})
	}
	s.ai.mu.Unlock()
	slices.SortFunc(list, func(a, b aiSummary) int {
		if ar, br := a.Status == aiRunning, b.Status == aiRunning; ar != br {
			if ar {
				return -1
			}
			return 1
		}
		return cmp.Or(b.EndedAt.Compare(a.EndedAt), b.StartedAt.Compare(a.StartedAt))
	})
	writeJSON(w, http.StatusOK, list)
}

// startAIReview starts the AI review of the diff the page shows, an aiScope,
// with the model of an ocr.Choice.
func (s *Server) startAIReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var req struct {
		aiScope
		ocr.Choice
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	// from may be a tree replayed by RebaseTree, so any object id goes.
	if !git.SHARe.MatchString(req.From) || !git.SHARe.MatchString(req.To) {
		writeError(w, http.StatusBadRequest, errors.New("expected from and to"))
		return
	}
	if !req.Valid() {
		writeError(w, http.StatusBadRequest, errors.New("that is no name of a model"))
		return
	}
	if !ocr.Installed() {
		writeError(w, http.StatusConflict, errors.New("ocr is not on PATH: install Open Code Review"))
		return
	}
	ask, err := s.aiAsk(req.Provider)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	a := &aiReview{Status: aiRunning, aiScope: req.aiScope, Choice: req.Choice, StartedAt: time.Now(), cancel: cancel}
	s.ai.mu.Lock()
	if was := s.ai.byPR[pr.Key()]; s.ai.closed || was != nil && was.Status == aiRunning {
		s.ai.mu.Unlock()
		cancel()
		writeError(w, http.StatusConflict, errAIRunning)
		return
	}
	s.ai.byPR[pr.Key()] = a
	s.ai.running.Add(1)
	s.saveAIReviews()
	s.ai.mu.Unlock()
	go func() {
		defer s.ai.running.Done()
		defer cancel()
		s.runAIReview(ctx, a, repo, pr, ask)
	}()
	s.aiState(w, pr)
}

func (s *Server) runAIReview(ctx context.Context, a *aiReview, repo *git.Repo, pr tracker.PR, ask ocr.Ask) {
	res, err := ocr.Review(ctx, repo, a.From, a.To, pr.Title, a.Choice, ask, func(p ocr.Progress) {
		s.ai.mu.Lock()
		a.Progress = p
		s.ai.mu.Unlock()
	})
	var findings []aiFinding
	if res != nil {
		var ferr error
		if findings, ferr = aiFindings(ctx, repo, a.From, a.To, res.Comments); ferr != nil {
			err = errors.Join(err, ferr)
		}
	}
	if err != nil && ctx.Err() == nil {
		log.Printf("AI review of %s: %v", pr.Key(), err)
	}
	s.ai.mu.Lock()
	defer s.ai.mu.Unlock()
	a.Status, a.EndedAt, a.Findings = aiDone, time.Now(), findings
	a.Model, a.Tokens = cmp.Or(a.Progress.Model, a.Model), a.Progress.Tokens
	if res != nil {
		a.Message, a.Provider, a.Model = res.Message, cmp.Or(res.LLM.Provider, a.Provider), cmp.Or(res.LLM.Model, a.Model)
		a.Files, a.Tokens = res.Summary.FilesReviewed, cmp.Or(res.Summary.TotalTokens, a.Tokens)
	}
	switch {
	case a.cancelled:
		a.Status, a.Seen = aiCancelled, true
	case ctx.Err() != nil:
		a.Status = aiInterrupted
	case err != nil:
		a.Error = err.Error()
		if len(findings) == 0 {
			a.Status = aiFailed
		}
	}
	s.saveAIReviews()
}

// aiFindings places ocr's comments on the files of the diff from..to. The
// model wrote them: one on a file the diff does not have, or on lines its
// right side does not, loses its lines, and one that says nothing goes.
func aiFindings(ctx context.Context, repo *git.Repo, from, to string, comments []ocr.Comment) ([]aiFinding, error) {
	changes, err := repo.RawChanges(ctx, from, to)
	if err != nil {
		return nil, err
	}
	blobs := make(map[string]string, len(changes))
	for _, c := range changes {
		if c.Status != "D" {
			blobs[git.JSONPath(c.New)] = c.Blob
		}
	}
	var findings []aiFinding
	for _, c := range comments {
		if strings.TrimSpace(c.Content) == "" {
			continue
		}
		f := aiFinding{ID: tracker.NewDraftID(), Path: c.Path}
		var lines []string
		if blob := blobs[c.Path]; blob != "" && c.StartLine > 0 && c.EndLine >= c.StartLine {
			n := c.EndLine - c.StartLine + 1
			if lines, _, err = repo.BlobLines(ctx, to, git.Path(c.Path), c.StartLine, n); err != nil {
				return nil, err
			}
			if len(lines) == n {
				f.Blob, f.Line = blob, c.EndLine
				if n > 1 {
					f.StartLine = c.StartLine
				}
			}
		}
		f.Body = aiBody(c, f.Line > 0 && sameCode(lines, c.ExistingCode))
		findings = append(findings, f)
	}
	return findings, nil
}

// sameCode tells whether lines are the code a comment quotes, whole.
func sameCode(lines []string, code string) bool {
	return strings.TrimRight(strings.ReplaceAll(strings.Join(lines, "\n"), "\r", ""), "\n") ==
		strings.TrimRight(strings.ReplaceAll(code, "\r", ""), "\n")
}

// aiBody is the text of a finding. The code ocr suggests is a suggested
// change, which GitHub commits over the lines of the comment, only when it
// replaces exactly those (exact); else it is code to read.
func aiBody(c ocr.Comment, exact bool) string {
	body := strings.TrimSpace(c.Content)
	code := strings.TrimRight(c.SuggestionCode, "\r\n")
	if code == "" {
		return body
	}
	fence := "```"
	for strings.Contains(code, fence) {
		fence += "`"
	}
	info := ""
	if exact {
		info = "suggestion"
	}
	return fmt.Sprintf("%s\n\n%s%s\n%s\n%s", body, fence, info, code, fence)
}

// changeAIReview changes the AI review of a pull request with change, keeps
// it, and answers with it.
func (s *Server) changeAIReview(w http.ResponseWriter, r *http.Request, change func(key string, a *aiReview)) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	s.ai.mu.Lock()
	if a := s.ai.byPR[pr.Key()]; a != nil {
		change(pr.Key(), a)
		s.saveAIReviews()
	}
	s.ai.mu.Unlock()
	s.aiState(w, pr)
}

// dropAIReview cancels the AI review of a pull request, which then says so,
// or forgets one that ended.
func (s *Server) dropAIReview(w http.ResponseWriter, r *http.Request) {
	s.changeAIReview(w, r, func(key string, a *aiReview) {
		if a.Status == aiRunning {
			// The run ends in a moment, and then says the same.
			a.cancelled = true
			a.Status, a.EndedAt, a.Seen = aiCancelled, time.Now(), true
			a.cancel()
			return
		}
		delete(s.ai.byPR, key)
	})
}

// seeAIReview marks that the user looked at how an AI review ended.
func (s *Server) seeAIReview(w http.ResponseWriter, r *http.Request) {
	s.changeAIReview(w, r, func(_ string, a *aiReview) { a.Seen = a.Status != aiRunning })
}

// settleAIFinding keeps what the user did with a finding, {"state": ...} as
// aiFinding has it.
func (s *Server) settleAIFinding(w http.ResponseWriter, r *http.Request) {
	var body struct {
		State string `json:"state"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if body.State != "" && body.State != "added" && body.State != "dismissed" {
		writeError(w, http.StatusBadRequest, errors.New(`expected the state "added", "dismissed" or ""`))
		return
	}
	s.changeAIReview(w, r, func(_ string, a *aiReview) {
		// A new slice: aiState writes the one it copied without the lock.
		a.Findings = slices.Clone(a.Findings)
		for i := range a.Findings {
			if a.Findings[i].ID == r.PathValue("id") {
				a.Findings[i].State = body.State
			}
		}
	})
}

// Close stops the AI reviews running and waits for them to end.
func (s *Server) Close() {
	s.ai.mu.Lock()
	s.ai.closed = true
	for _, a := range s.ai.byPR {
		if a.Status == aiRunning {
			a.cancel()
		}
	}
	s.ai.mu.Unlock()
	s.ai.running.Wait()
}
