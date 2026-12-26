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
	"strings"
	"sync"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/ocr"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// The AI review of a diff, by Open Code Review (pkg/ocr). It sends code to
// the model provider ocr is configured with, so it runs only when asked. It
// takes minutes, so it runs on its own and the page asks how it goes. Its
// findings are the user's to go through: nothing reaches GitHub but those
// they add to their review. They are kept in memory, until the next review
// of the pull request or a restart.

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
}

// aiReview is the AI review of a pull request: Status is empty before the
// first one, then running, done or failed. One done with an Error reviewed
// only some of the files.
type aiReview struct {
	Status    string      `json:"status,omitempty"`
	To        string      `json:"to,omitempty"` // the right side of the diff reviewed
	StartedAt time.Time   `json:"startedAt,omitzero"`
	Progress  string      `json:"progress,omitempty"` // the last line ocr said
	Error     string      `json:"error,omitempty"`
	Message   string      `json:"message,omitempty"`
	Provider  string      `json:"provider,omitempty"`
	Model     string      `json:"model,omitempty"`
	Files     int         `json:"files,omitempty"`
	Tokens    int         `json:"tokens,omitempty"`
	Elapsed   string      `json:"elapsed,omitempty"`
	Findings  []aiFinding `json:"findings,omitempty"`

	cancel context.CancelFunc
}

// aiReviews are the AI reviews by the key of their pull request. A review
// is there by its pointer, so one cancelled or replaced writes to nobody.
type aiReviews struct {
	mu      sync.Mutex
	byPR    map[string]*aiReview
	running sync.WaitGroup
	closed  bool
}

var errAIRunning = errors.New("an AI review of the pull request is running already")

// aiState answers with the AI review of a pull request, and whether ocr is
// installed.
func (s *Server) aiState(w http.ResponseWriter, key string) {
	s.ai.mu.Lock()
	var state aiReview
	if a := s.ai.byPR[key]; a != nil {
		state = *a
	}
	s.ai.mu.Unlock()
	writeJSON(w, http.StatusOK, struct {
		Installed bool `json:"installed"`
		aiReview
	}{ocr.Installed(), state})
}

func (s *Server) getAIReview(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		s.aiState(w, pr.Key())
	}
}

// startAIReview starts the AI review of the diff {from, to} the page shows.
func (s *Server) startAIReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var req struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	// from may be a tree replayed by RebaseTree, so any object id goes.
	if !git.SHARe.MatchString(req.From) || !git.SHARe.MatchString(req.To) {
		writeError(w, http.StatusBadRequest, errors.New("expected from and to"))
		return
	}
	if !ocr.Installed() {
		writeError(w, http.StatusConflict, errors.New("ocr is not on PATH: install Open Code Review"))
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	a := &aiReview{Status: "running", To: req.To, StartedAt: time.Now(), cancel: cancel}
	s.ai.mu.Lock()
	if was := s.ai.byPR[pr.Key()]; s.ai.closed || was != nil && was.Status == "running" {
		s.ai.mu.Unlock()
		cancel()
		writeError(w, http.StatusConflict, errAIRunning)
		return
	}
	s.ai.byPR[pr.Key()] = a
	s.ai.running.Add(1)
	s.ai.mu.Unlock()
	go func() {
		defer s.ai.running.Done()
		defer cancel()
		s.runAIReview(ctx, a, repo, pr, req.From, req.To)
	}()
	s.aiState(w, pr.Key())
}

func (s *Server) runAIReview(ctx context.Context, a *aiReview, repo *git.Repo, pr tracker.PR, from, to string) {
	res, err := ocr.Review(ctx, repo, from, to, pr.Title, func(line string) {
		s.ai.mu.Lock()
		a.Progress = line
		s.ai.mu.Unlock()
	})
	var findings []aiFinding
	if res != nil {
		var ferr error
		if findings, ferr = aiFindings(ctx, repo, from, to, res.Comments); ferr != nil {
			err = errors.Join(err, ferr)
		}
	}
	if err != nil && ctx.Err() == nil {
		log.Printf("AI review of %s: %v", pr.Key(), err)
	}
	s.ai.mu.Lock()
	defer s.ai.mu.Unlock()
	a.Status, a.Progress, a.Findings = "done", "", findings
	if err != nil {
		a.Error = err.Error()
		if len(findings) == 0 {
			a.Status = "failed"
		}
	}
	if res != nil {
		a.Message, a.Provider, a.Model = res.Message, res.LLM.Provider, res.LLM.Model
		a.Files, a.Tokens, a.Elapsed = res.Summary.FilesReviewed, res.Summary.TotalTokens, res.Summary.Elapsed
	}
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

// dropAIReview cancels the AI review of a pull request, or forgets it.
func (s *Server) dropAIReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	s.ai.mu.Lock()
	if a := s.ai.byPR[pr.Key()]; a != nil {
		a.cancel()
		delete(s.ai.byPR, pr.Key())
	}
	s.ai.mu.Unlock()
	s.aiState(w, pr.Key())
}

// dropAIFinding takes a finding off, one dismissed or added to the review.
func (s *Server) dropAIFinding(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	s.ai.mu.Lock()
	if a := s.ai.byPR[pr.Key()]; a != nil {
		// A new slice: aiState writes the one it copied without the lock.
		a.Findings = slices.DeleteFunc(slices.Clone(a.Findings), func(f aiFinding) bool { return f.ID == r.PathValue("id") })
	}
	s.ai.mu.Unlock()
	s.aiState(w, pr.Key())
}

// Close cancels the AI reviews running and waits for them to end.
func (s *Server) Close() {
	s.ai.mu.Lock()
	s.ai.closed = true
	for _, a := range s.ai.byPR {
		a.cancel()
	}
	s.ai.mu.Unlock()
	s.ai.running.Wait()
}
