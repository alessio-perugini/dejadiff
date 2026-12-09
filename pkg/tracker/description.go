package tracker

import (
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

// DescChange tells whether the description, under the title, reads as it
// did when it was marked Viewed and, when it was marked but no longer does,
// what it was then.
func (p PR) DescChange(title, body string) (viewed bool, before *DescViewed) {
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
