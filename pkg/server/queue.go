package server

import (
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// queueEntry is a pull request before or after the one shown in the inbox.
type queueEntry struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
}

// queuePage tells where a pull request sits in the inbox: Section is the
// section walked, "" when the inbox is one list, Index its place there from
// 1 (0 when it is not open), Count the pull requests there, and Prev and
// Next the ones around it, none at either end.
type queuePage struct {
	Section string      `json:"section"`
	Index   int         `json:"index"`
	Count   int         `json:"count"`
	Prev    *queueEntry `json:"prev,omitempty"`
	Next    *queueEntry `json:"next,omitempty"`
}

// queue answers where a pull request sits in the inbox the reader came
// from, for ]p and [p: the same filters, sort, login and teams as a page of
// the list asks with (openPRs), its number, and the section it was in there,
// which reviewing it may have moved it out of. It lists offline, from what
// dejadiff already knows, and never asks GitHub.
func (s *Server) queue(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	number, err := strconv.Atoi(q.Get("number"))
	if err != nil || number <= 0 {
		writeError(w, http.StatusBadRequest, errors.New("expected the number of a pull request"))
		return
	}
	open, listed, _ := s.tracker.KnownOpen(repo.Owner, repo.Repo)
	filter := filterFrom(q)
	rows := make([]openRow, 0, len(open))
	for _, sum := range open {
		row := openRow{PRSummary: sum}
		if pr, ok := s.store.Get(github.PRRef{Owner: repo.Owner, Repo: repo.Repo, Number: sum.Number}.Key()); ok {
			row.Tracked = &pr
		}
		row.Asks = asks(sum.Requested, filter.me, filter.teams)
		row.AskedAt = askedAt(sum, row.Asks, filter.me)
		row.Status = prStatus(sum, row.Tracked, filter.me, row.Asks)
		row.block(listed)
		rows = append(rows, row)
	}
	writeJSON(w, http.StatusOK, queueAt(rows, filter, q.Get("sort"), number, q.Get("section")))
}

// queueAt places the pull request number among rows, every open pull
// request in listing order with its status, as the inbox orders them with
// the filter and the sort: grouped, among those of its section, else among
// all those the filter keeps. section, when given, is the section the reader
// found it in, where it stays though its status moved on, and it stays in the
// queue though the filter no longer keeps it, so the reader goes on from
// where they were.
func queueAt(rows []openRow, f prFilter, sort string, number int, section string) queuePage {
	at := slices.IndexFunc(rows, func(r openRow) bool { return r.Number == number })
	if at < 0 {
		page := queuePage{}
		if f.grouped {
			page.Section = section
		}
		return page
	}
	if section != "" {
		rows[at].Status = section
	}
	walked := ""
	if f.grouped {
		walked = rows[at].Status
	}
	var queue []openRow
	for _, row := range rows {
		ok, _ := f.match(row.PRSummary, row.Tracked)
		in := ok && f.keeps(row.Status) && (walked == "" || row.Status == walked)
		if in || row.Number == number {
			queue = append(queue, row)
		}
	}
	sortRows(queue, sort, f.sinceReview)
	if sort == "" {
		sortMine(queue)
	}
	i := slices.IndexFunc(queue, func(r openRow) bool { return r.Number == number })
	page := queuePage{Section: walked, Index: i + 1, Count: len(queue)}
	entry := func(r openRow) *queueEntry { return &queueEntry{Number: r.Number, Title: r.Title} }
	if i > 0 {
		page.Prev = entry(queue[i-1])
	}
	if i+1 < len(queue) {
		page.Next = entry(queue[i+1])
	}
	return page
}
