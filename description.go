package main

import (
	"encoding/json"
	"io"
	"net/http"
	"time"
)

// DescViewed is the title and the Markdown of the description of a pull
// request as the page showed them when the user marked the description
// Viewed: what an edit since is diffed against.
type DescViewed struct {
	Title string    `json:"title"`
	Body  string    `json:"body"`
	At    time.Time `json:"at"`
}

// descChange tells whether the description, under the title, reads as it
// did when it was marked Viewed and, when it was marked but no longer does,
// what it was then.
func (p PR) descChange(title, body string) (viewed bool, before *DescViewed) {
	mark := p.DescViewed
	switch {
	case mark.At.IsZero():
		return false, nil
	case mark.Title == title && mark.Body == body:
		return true, nil
	default:
		return false, &mark
	}
}

// markDescViewed marks the description Viewed as the page shows it, the
// title and Markdown in the body, or clears the mark. The page sends what it
// shows rather than dejadiff reading GitHub again: an edit made while the
// page was open still shows as a change.
func (s *Server) markDescViewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Viewed bool   `json:"viewed"`
		Title  string `json:"title"`
		Body   string `json:"body"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	mark := DescViewed{}
	if body.Viewed {
		mark = DescViewed{Title: body.Title, Body: body.Body, At: time.Now()}
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.DescViewed = mark })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}
