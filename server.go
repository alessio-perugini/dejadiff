package main

import (
	"cmp"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// webFS is the page, which web/ builds with Vite into web/dist (npm run
// build); the build is committed, so go build needs no node.
//
//go:embed web/dist
var webFS embed.FS

var (
	shaRe = regexp.MustCompile(`^[0-9a-f]{40}$`)
	// githubPRPathRe and githubRepoPathRe let you swap github.com for the
	// dejadiff address in a pull request or repository URL.
	githubPRPathRe   = regexp.MustCompile(`^/([\w.-]+)/([\w.-]+)/pull/(\d+)`)
	githubRepoPathRe = regexp.MustCompile(`^/([\w.-]+)/([\w.-]+?)(?:\.git)?(?:/pulls)?/?$`)
)

type Server struct {
	tracker *Tracker
	store   *Store
	// jira links the Jira tickets a pull request names, none when unset.
	jira Jira
}

func NewServer(tracker *Tracker, store *Store) *Server {
	return &Server{tracker: tracker, store: store}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/engines", s.engines)
	mux.HandleFunc("GET /api/emojis", s.emojis)
	mux.HandleFunc("GET /api/repos", s.listRepos)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/open", s.openPRs)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/queue", s.queue)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/viewer", s.viewer)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/filters", s.savedFilters)
	mux.HandleFunc("PUT /api/repos/{owner}/{repo}/filters", s.saveFilters)
	mux.HandleFunc("GET /api/file-filters", s.fileFilters(false))
	mux.HandleFunc("PUT /api/file-filters", s.saveFileFilters(false))
	mux.HandleFunc("GET /api/file-filters/off", s.fileFiltersOff)
	mux.HandleFunc("PUT /api/file-filters/off", s.saveFileFiltersOff)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/file-filters", s.fileFilters(true))
	mux.HandleFunc("PUT /api/repos/{owner}/{repo}/file-filters", s.saveFileFilters(true))
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/clone", s.clone)
	mux.HandleFunc("PUT /api/repos/{owner}/{repo}/clone", s.setClone)
	mux.HandleFunc("POST /api/repos/{owner}/{repo}/sync", s.syncNumbers)
	mux.HandleFunc("DELETE /api/repos/{owner}/{repo}", s.unwatchRepo)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/stack/diff", s.stackDiff)
	mux.HandleFunc("GET /api/repos/{owner}/{repo}/stack/rangediff", s.stackRangeDiff)
	mux.HandleFunc("GET /api/updates", s.updates)
	mux.HandleFunc("GET /api/prs", s.listPRs)
	mux.HandleFunc("POST /api/prs", s.addPR)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}", s.getPR)
	mux.HandleFunc("DELETE /api/prs/{owner}/{repo}/{number}", s.deletePR)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/sync", s.syncPR)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/changed", s.changed)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/reviewed", s.markReviewed)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/seen", s.markSeen)
	mux.HandleFunc("PUT /api/prs/{owner}/{repo}/{number}/snooze", s.snooze)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/viewed", s.markViewed)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/viewed/sync", s.syncViewed)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/threads", s.reviewThreads)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/threads/lines", s.threadLines)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/threads/{id}/resolve", s.resolveThread(true))
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/threads/{id}/unresolve", s.resolveThread(false))
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/checks", s.checks)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/reviewers", s.reviewers)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/reviewers", s.requestReview)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/conversation", s.conversation)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/description/viewed", s.markDescViewed)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/checks/{id}/steps", s.checkSteps)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/checks/{id}/log", s.checkLog)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/checks/{id}/rerun", s.rerun(false))
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/checks/{id}/rerun-failed", s.rerun(true))
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/merge", s.mergeState)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/merge", s.land(false))
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/update-branch", s.land(true))
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/drafts", s.saveDraft)
	mux.HandleFunc("DELETE /api/prs/{owner}/{repo}/{number}/drafts/{id}", s.deleteDraft)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/drafts/{id}/settle", s.settleDraft)
	mux.HandleFunc("PUT /api/prs/{owner}/{repo}/{number}/review", s.saveReview)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/review/submit", s.submitReview)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/stack", s.stack)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/diff", s.diff)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/pushes", s.pushes)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/files", s.fileDiffs)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/lines", s.fileLines)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/blob", s.blob)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/markdown", s.markdown)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/deps", s.lockChanges)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/search", s.searchDiff)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/rangediff", s.rangeDiff)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/base", s.base)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/commits/{sha}", s.commit)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/commits/{sha}/viewed", s.markCommitViewed)
	mux.Handle("GET /", s.static())
	return localOnly(mux)
}

// localOnly rejects requests whose Host is not loopback (DNS rebinding) and
// writes without a JSON content type (cross-site form posts), since the API
// acts with the user's GitHub token. Names under .localhost count as loopback:
// browsers resolve them there without asking DNS (RFC 6761), so a page can
// name dejadiff, say dejadiff.localhost, for tools that group by host.
func localOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "localhost" && host != "127.0.0.1" && host != "::1" && !strings.HasSuffix(host, ".localhost") {
			http.Error(w, "dejadiff only answers on localhost", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead &&
			!strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "expected application/json", http.StatusUnsupportedMediaType)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) static() http.Handler {
	sub, err := fs.Sub(webFS, "web/dist")
	if err != nil {
		panic(err) // the directory is embedded at build time
	}
	files := http.FileServerFS(sub)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The page's own files, as /assets/index-1a2b.js, look like
		// owner/repo too: they win.
		if name := strings.TrimPrefix(r.URL.Path, "/"); name != "" {
			if _, err := fs.Stat(sub, name); err == nil {
				files.ServeHTTP(w, r)
				return
			}
		}
		if m := githubPRPathRe.FindStringSubmatch(r.URL.Path); m != nil {
			// #nosec G710 -- same-origin path built from regexp-checked segments.
			http.Redirect(w, r, fmt.Sprintf("/#/pr/%s/%s/%s", m[1], m[2], m[3]), http.StatusFound)
			return
		}
		if m := githubRepoPathRe.FindStringSubmatch(r.URL.Path); m != nil && validName(m[1]) && validName(m[2]) {
			// #nosec G710 -- same-origin path built from regexp-checked segments.
			http.Redirect(w, r, fmt.Sprintf("/#/r/%s/%s", m[1], m[2]), http.StatusFound)
			return
		}
		files.ServeHTTP(w, r)
	})
}

func (s *Server) listPRs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.List())
}

func (s *Server) listRepos(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.Repos())
}

// updates lists the open pull requests with something new for the user, for
// the open page to count in its tab and to notify of. It reads what the
// poller stored and listed, so it costs GitHub nothing.
func (s *Server) updates(w http.ResponseWriter, r *http.Request) {
	listed := map[RepoRef][]PRSummary{}
	for _, repo := range s.store.Repos() {
		if open, ok, _ := s.tracker.KnownOpen(repo.Owner, repo.Repo); ok {
			listed[repo] = open
		}
	}
	items := pendingUpdates(listed, s.store.List(), r.URL.Query().Get("me"))
	writeJSON(w, http.StatusOK, map[string]any{"count": len(items), "items": items})
}

// update is an open pull request with something new for the user, and why:
// "review" when GitHub asks their review by name, "waiting" when review
// threads wait on their reply, "changed" when pushed to since the revision
// they marked reviewed, "updated" when pushed to since they last opened it.
// Waiting counts those threads and WaitingAt is when the latest of their
// last comments came.
type update struct {
	PRRef
	Title     string    `json:"title"`
	Author    string    `json:"author"`
	Head      string    `json:"head"`
	UpdatedAt time.Time `json:"updatedAt"`
	Reason    string    `json:"reason"`
	Waiting   int       `json:"waiting,omitempty"`
	WaitingAt time.Time `json:"waitingAt,omitzero"`
}

// updateOrder lists the reasons of the updates in the order the bell lists
// them.
var updateOrder = []string{"review", "waiting", "changed", "updated"}

// pendingUpdates are the open pull requests, of the repositories listed and
// the tracked ones, that have something new for me, the login ("" when
// unknown): asked of me first, then those with replies waiting on me, then
// by the last update. Opening one clears it until the next push, or the
// next comment waiting on me. Drafts and those of me count only for their
// replies, and those snoozed not at all.
func pendingUpdates(listed map[RepoRef][]PRSummary, tracked []PR, me string) []update {
	byKey := make(map[string]*PR, len(tracked))
	for i := range tracked {
		byKey[tracked[i].Key()] = &tracked[i]
	}
	items := []update{}
	add := func(ref PRRef, sum PRSummary, t *PR) {
		if reason := updateReason(sum, t, me); reason != "" {
			items = append(items, update{PRRef: ref, Title: sum.Title, Author: sum.Author, Head: sum.HeadOID, UpdatedAt: sum.UpdatedAt, Reason: reason,
				Waiting: sum.Waiting, WaitingAt: sum.WaitingAt})
		}
	}
	done := map[string]bool{}
	for repo, open := range listed {
		for _, sum := range open {
			ref := PRRef{Owner: repo.Owner, Repo: repo.Repo, Number: sum.Number}
			done[ref.Key()] = true
			add(ref, sum, byKey[ref.Key()])
		}
	}
	for _, pr := range byKey {
		if pr.State == "OPEN" && !done[pr.Key()] {
			add(pr.PRRef, pr.summary(), pr)
		}
	}
	slices.SortFunc(items, func(a, b update) int {
		return cmp.Or(cmp.Compare(slices.Index(updateOrder, a.Reason), slices.Index(updateOrder, b.Reason)),
			b.UpdatedAt.Compare(a.UpdatedAt), strings.Compare(a.Key(), b.Key()))
	})
	return items
}

// updateReason tells why an open pull request, with what dejadiff tracked of
// it, has something new for me, or "" when it has nothing: a review asked of
// me by name that I have not opened since the last push, review threads
// waiting on my reply since I last opened it, or a push since I last opened
// it, after the revision I marked reviewed or not. Of drafts and my own
// only the replies count. A snoozed one has nothing until it wakes.
func updateReason(sum PRSummary, t *PR, me string) string {
	if t != nil && t.asleep(sum, time.Now()) {
		return ""
	}
	replies := sum.Waiting > 0 && (t == nil || t.Seen.At.Before(sum.WaitingAt))
	if sum.Draft || (me != "" && strings.EqualFold(sum.Author, me)) {
		if replies {
			return "waiting"
		}
		return ""
	}
	pushed := t != nil && t.updatedSinceSeen(sum.HeadOID, sum.ForcePushes)
	switch {
	case asks(sum.Requested, me, nil) == "me" && (t == nil || t.Seen.Head == "" || pushed):
		return "review"
	case replies:
		return "waiting"
	case pushed && t.Reviewed != "" && t.Reviewed != sum.HeadOID:
		return "changed"
	case pushed:
		return "updated"
	}
	return ""
}

type openRow struct {
	PRSummary
	Tracked *PR `json:"tracked,omitempty"`
	// StackedOn is the open pull request whose branch this one is based on.
	StackedOn int `json:"stackedOn,omitempty"`
	// Stack are the pull requests stacked with it, itself among them, bottom
	// first, as stackIndex.stack lists them; none when it is in no stack.
	Stack []stackEntry `json:"stack,omitempty"`
	// Status is the section of the inbox the pull request is in, as
	// prStatus tells it.
	Status string `json:"status"`
	// Asks is "me" when GitHub waits for the viewer's own review, else the
	// org/slug of a team of theirs it waits for, else empty, as asks tells it.
	Asks string `json:"asks,omitempty"`
	// AskedAt is when GitHub last asked that review, as askedAt tells it.
	AskedAt time.Time `json:"askedAt,omitzero"`
	// Stale is set when it has gone quiet, as prFilter.idle tells it.
	Stale bool `json:"stale,omitempty"`
	// Jira are the Jira tickets its title and head branch name.
	Jira []JiraLink `json:"jira,omitempty"`
	// Blocker is what comes next for a pull request of the viewer's own, in
	// a listing GitHub gave: dejadiff's own summaries lack who is asked.
	Blocker *Blocker `json:"blocker,omitempty"`
}

// listed is a tracked pull request as the list sends it: its revisions
// without their commits, most of its size, which the list never shows and
// the page of the pull request asks for itself.
func (p PR) listed() PR {
	revs := make([]Revision, len(p.Revisions))
	for i, r := range p.Revisions {
		r.Commits = nil
		revs[i] = r
	}
	p.Revisions = revs
	return p
}

// stackEntry is a member of a stack, as the list names it.
type stackEntry struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	Author string `json:"author,omitempty"`
	Draft  bool   `json:"draft,omitempty"`
}

// stackEntries are the members of the stack of number, bottom first, from
// the open pull requests by number; none when it is in no stack.
func stackEntries(stacks stackIndex, byNumber map[int]PRSummary, number int) []stackEntry {
	members := stacks.stack(number)
	if len(members) < 2 {
		return nil
	}
	entries := make([]stackEntry, 0, len(members))
	for _, n := range members {
		p := byNumber[n]
		entries = append(entries, stackEntry{Number: n, Title: p.Title, Author: p.Author, Draft: p.Draft})
	}
	return entries
}

type openPage struct {
	RepoRef
	Page  int `json:"page"`
	Pages int `json:"pages"`
	// Total counts the open pull requests that pass the filter, Open all of them.
	Total int       `json:"total"`
	Open  int       `json:"open"`
	PRs   []openRow `json:"prs"`
	// Counts are the open pull requests of each status, every one of
	// statusOrder, that pass every condition of the filter but the status:
	// the sections of the inbox add up to the pull requests it keeps.
	Counts map[string]int `json:"counts"`
	// Minutes sum, by status, the review time of the pull requests Counts
	// counts, as the effort chip of each row shows it (reviewEffort), and
	// NoEstimate counts those of them left out of it, which dejadiff has no
	// estimate for yet.
	Minutes    map[string]int `json:"minutes"`
	NoEstimate map[string]int `json:"noEstimate"`
	// SavedCounts are the open pull requests each saved filter keeps, by its
	// name, counted the same way with the request's login.
	SavedCounts map[string]int `json:"savedCounts"`
	// Closed holds the tracked pull requests that are no longer open.
	Closed []PR `json:"closed"`
	// Labels and Authors of the open pull requests, to filter on.
	Labels  []labelCount `json:"labels"`
	Authors []string     `json:"authors"`
	// Unestimated are the open pull requests, in listing order, that pass
	// every other condition of the filter but that its effort condition has
	// no estimate for yet, or, in a list sorted by effort, that pass the
	// filter and have no estimate to sort by, which come last: the page
	// syncs them.
	Unestimated []int `json:"unestimated"`
}

type labelCount struct {
	Label
	Count int `json:"count"`
}

// prFilter narrows the open pull request list, like GitHub's filters: every
// condition must hold. A pull request must hold the search of the text box,
// as parsePRQuery reads it; it needs every label kept and none left
// out, an author among those kept, when any, and none of those left out;
// with efforts, its review effort must be one of them; with statuses, its
// status must be one of them. With decision, its review decision must be
// that one, as the review: qualifier names it; failing keeps those whose
// checks fail and conflicts those that conflict with their base. me is the
// GitHub login of the viewer, which tells their own pull requests, and teams
// the teams they are in, as org/slug, which tell the reviews asked of them;
// grouped puts the rows in the order of their statuses, the first
// SectionRows of each. With stale, it must have gone quiet, as idle tells
// it with idleDays, which the request gives as idle.
type prFilter struct {
	text                                     prQuery
	draft                                    string
	labels, notLabels, authors, notAuthors   []string
	efforts, statuses                        []string
	sinceReview, forced, updated, unreviewed bool
	decision                                 string
	failing, conflicts                       bool
	waiting, stale                           bool
	idleDays                                 int
	me                                       string
	teams                                    []string
	grouped                                  bool
}

func filterFrom(q url.Values) prFilter {
	return prFilter{
		text:        parsePRQuery(q.Get("q")),
		draft:       q.Get("draft"),
		labels:      q["label"],
		notLabels:   q["notlabel"],
		authors:     q["author"],
		notAuthors:  q["notauthor"],
		efforts:     q["effort"],
		statuses:    q["status"],
		sinceReview: q.Get("sincereview") == "1",
		forced:      q.Get("forced") == "1",
		updated:     q.Get("updated") == "1",
		unreviewed:  q.Get("unreviewed") == "1",
		decision:    q.Get("decision"),
		failing:     q.Get("failing") == "1",
		conflicts:   q.Get("conflicts") == "1",
		waiting:     q.Get("waiting") == "1",
		stale:       q.Get("stale") == "1",
		idleDays:    idleDays(q.Get("idle")),
		me:          q.Get("me"),
		teams:       q["team"],
		grouped:     q.Get("group") == "status",
	}
}

// DefaultIdleDays is how many days without activity make an open pull
// request stale when the request does not say, with idle.
const DefaultIdleDays = 7

// idleDays reads the idle of a request: a number of days, 0 for never; any
// other value, or none, is DefaultIdleDays.
func idleDays(s string) int {
	if n, err := strconv.Atoi(s); err == nil && n >= 0 {
		return n
	}
	return DefaultIdleDays
}

// idle tells whether an open pull request, as listed, has gone quiet by
// now: no activity for idleDays days or more. Activity is GitHub's
// updatedAt, which a push, a comment, a review or an edit moves; the
// listing has no time of the last push, and the comment times it reads
// are of the last review threads alone. Drafts and snoozed pull requests
// are never stale: they are quiet on purpose.
func (f prFilter) idle(sum PRSummary, snoozed bool, now time.Time) bool {
	return f.idleDays > 0 && !sum.Draft && !snoozed && !sum.UpdatedAt.IsZero() &&
		now.Sub(sum.UpdatedAt) >= time.Duration(f.idleDays)*24*time.Hour
}

// statusOrder lists the review statuses of the inbox in the order its
// sections come: what needs you first, the reviews GitHub asks of you, then
// of your teams, and last the snoozed ones.
var statusOrder = []string{"review", "team", "changed", "updated", "unopened", "unreviewed", "seen", "mine", "draft", "snoozed"}

// SectionRows is how many rows of each section the inbox shows grouped by
// status, all on one page: every section shows, however long the ones before
// it. The section alone pages through all of its rows.
const SectionRows = 10

// prStatus is the inbox section of an open pull request as listed, with
// what dejadiff tracked of it, for the GitHub login me ("" when unknown) and
// whose review of theirs it asks, as asks tells it. The first rule that holds
// decides, so each pull request has one status. One opened with no revision
// reviewed, by a mark or by approving or requesting changes on GitHub, which
// a sync takes as the mark, still waits for a review. A snoozed one is
// "snoozed" until it wakes, whatever else holds.
func prStatus(sum PRSummary, t *PR, me, asked string) string {
	switch {
	case t != nil && t.asleep(sum, time.Now()):
		return "snoozed"
	case me != "" && strings.EqualFold(sum.Author, me):
		return "mine"
	case sum.Draft:
		return "draft"
	case asked == "me":
		return "review"
	case asked != "":
		return "team"
	case t != nil && t.Reviewed != "" && t.Reviewed != sum.HeadOID:
		return "changed"
	case t != nil && t.updatedSinceSeen(sum.HeadOID, sum.ForcePushes):
		return "updated"
	case t == nil || (t.Seen.Head == "" && t.Reviewed == ""):
		return "unopened"
	case t.Reviewed == "":
		return "unreviewed"
	}
	return "seen"
}

// asks tells whose review of the viewer a pull request waits for, from
// those it asks: "me" for their own, asked by name, else the first team of
// theirs asked, else "" (also when the viewer is not known).
func asks(requested []string, me string, teams []string) string {
	if me == "" {
		return ""
	}
	if slices.ContainsFunc(requested, func(r string) bool { return strings.EqualFold(r, me) }) {
		return "me"
	}
	for _, r := range requested {
		if slices.ContainsFunc(teams, func(t string) bool { return strings.EqualFold(r, t) }) {
			return r
		}
	}
	return ""
}

// askedAt is when GitHub last asked the review asked tells of, as asks
// tells it, of me or of a team; zero when no review request says.
func askedAt(sum PRSummary, asked, me string) time.Time {
	if asked == "me" {
		asked = me
	}
	for name, at := range sum.RequestedAt {
		if asked != "" && strings.EqualFold(name, asked) {
			return at
		}
	}
	return time.Time{}
}

// keeps tells whether the filter keeps the pull requests of a status: any
// when it names none. A status it does not know keeps nothing.
func (f prFilter) keeps(status string) bool {
	return len(f.statuses) == 0 || slices.Contains(f.statuses, status)
}

// match tells whether a pull request passes the filter. waiting is set on one
// that passes every other condition while the effort condition has no
// estimate to go by yet: a sync makes it.
func (f prFilter) match(sum PRSummary, tracked *PR) (ok, waiting bool) {
	is := func(a string) func(string) bool { return func(b string) bool { return strings.EqualFold(a, b) } }
	hasLabel := func(name string) bool {
		return slices.ContainsFunc(sum.Labels, func(l Label) bool { return strings.EqualFold(l.Name, name) })
	}
	now := time.Now()
	text := newPRText(sum)
	text.snoozed = tracked != nil && tracked.asleep(sum, now)
	text.stale = f.idle(sum, text.snoozed, now)
	switch {
	case f.text != nil && !f.text(text),
		len(f.authors) > 0 && !slices.ContainsFunc(f.authors, is(sum.Author)),
		slices.ContainsFunc(f.notAuthors, is(sum.Author)),
		f.draft == "draft" && !sum.Draft,
		f.draft == "ready" && sum.Draft,
		slices.ContainsFunc(f.labels, func(name string) bool { return !hasLabel(name) }),
		slices.ContainsFunc(f.notLabels, hasLabel),
		f.forced && sum.ForcePushes == 0,
		// Updated since I looked: pushed since the user last opened it.
		f.updated && (tracked == nil || !tracked.updatedSinceSeen(sum.HeadOID, sum.ForcePushes)),
		// New since my review: pushed after the revision marked as reviewed.
		f.unreviewed && (tracked == nil || tracked.Reviewed == "" || tracked.Reviewed == sum.HeadOID),
		f.decision != "" && !decided(sum, f.decision),
		f.failing && checksResult(sum) != "fail",
		f.conflicts && sum.Mergeable != "CONFLICTING",
		// Waiting on you: review threads wait on your reply.
		f.waiting && sum.Waiting == 0,
		f.stale && !text.stale:
		return false, false
	}
	if len(f.efforts) == 0 {
		return true, false
	}
	e, known := reviewEffort(sum, tracked, f.sinceReview)
	return known && e.Level != "" && slices.ContainsFunc(f.efforts, is(e.Level)), !known
}

// reviewEffort is the review effort the effort filter and sort go by, the
// chip the list shows: of the latest revision GitHub still has, or with
// sinceReview of what is left to review since the revision marked reviewed.
// That is nothing, no level, when the head is the one reviewed, and all of it
// when none is or the estimate since could not be made. known is false while
// dejadiff has no estimate to go by: the pull request is not tracked, or was
// synced before dejadiff estimated effort.
func reviewEffort(sum PRSummary, tracked *PR, sinceReview bool) (e Effort, known bool) {
	switch {
	case tracked == nil:
		return Effort{}, false
	case sinceReview && tracked.Reviewed == sum.HeadOID:
		return Effort{}, true
	case sinceReview && tracked.Reviewed != "" && tracked.sinceReviewHolds():
		return tracked.SinceReview.Effort, true
	case tracked.unestimated():
		return Effort{}, false
	}
	if i := latestBuilt(tracked.Revisions); i >= 0 {
		return tracked.Revisions[i].Effort, true
	}
	return Effort{}, true
}

// sortRows orders the rows of the list, which come most recently updated
// first, as by says, like GitHub's sorts: updated-asc puts the least recently
// updated first, created-desc and created-asc go by number, which follows
// creation, and effort-asc and effort-desc by the review effort the effort
// filter goes by, its level first, then its minutes. Rows without a level go
// last either way: those with nothing left to review, and those dejadiff has
// no estimate for yet, which unestimated lists for the page to sync.
// asked-asc puts the reviews asked of you or your team longest ago first,
// asked-desc the latest, and the rows without one last. Any other by, and
// every tie, keeps the listing order.
func sortRows(rows []openRow, by string, sinceReview bool) (unestimated []int) {
	switch by {
	case "updated-asc":
		slices.SortStableFunc(rows, func(a, b openRow) int { return a.UpdatedAt.Compare(b.UpdatedAt) })
	case "created-desc":
		slices.SortStableFunc(rows, func(a, b openRow) int { return cmp.Compare(b.Number, a.Number) })
	case "created-asc":
		slices.SortStableFunc(rows, func(a, b openRow) int { return cmp.Compare(a.Number, b.Number) })
	case "asked-asc", "asked-desc":
		slices.SortStableFunc(rows, func(a, b openRow) int {
			switch za, zb := a.AskedAt.IsZero(), b.AskedAt.IsZero(); {
			case za && zb:
				return 0
			case za:
				return 1
			case zb:
				return -1
			case by == "asked-desc":
				return b.AskedAt.Compare(a.AskedAt)
			}
			return a.AskedAt.Compare(b.AskedAt)
		})
	case "effort-asc", "effort-desc":
		var sized, rest []openRow
		effort := map[int]Effort{}
		for _, r := range rows {
			e, known := reviewEffort(r.PRSummary, r.Tracked, sinceReview)
			switch {
			case !known:
				unestimated = append(unestimated, r.Number)
				rest = append(rest, r)
			case e.Level == "":
				rest = append(rest, r)
			default:
				effort[r.Number] = e
				sized = append(sized, r)
			}
		}
		slices.SortStableFunc(sized, func(a, b openRow) int {
			ea, eb := effort[a.Number], effort[b.Number]
			c := cmp.Or(cmp.Compare(levelRank(ea.Level), levelRank(eb.Level)), cmp.Compare(ea.Minutes, eb.Minutes))
			if by == "effort-desc" {
				return -c
			}
			return c
		})
		copy(rows, append(sized, rest...))
	}
	return unestimated
}

// listOpen lists the open pull requests of a repository as GitHub has them
// now or, with ?offline=1, as dejadiff already knows them, which a page draws
// while it asks GitHub; listed is false when they tell no stack, as
// KnownOpen says. Without a list it answers the request itself: 204 when
// dejadiff knows none, an error when GitHub fails.
func (s *Server) listOpen(w http.ResponseWriter, r *http.Request, owner, repo string) (open []PRSummary, listed, ok bool) {
	if r.URL.Query().Get("offline") == "1" {
		open, listed, ok = s.tracker.KnownOpen(owner, repo)
		if !ok {
			w.WriteHeader(http.StatusNoContent)
		}
		return open, listed, ok
	}
	open, err := s.tracker.OpenPullRequests(r.Context(), owner, repo, false)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return nil, false, false
	}
	return open, true, true
}

// openPRs lists one page of the open pull requests of a repository that pass
// the filter, as GitHub has them now (or as dejadiff knows them, with
// ?offline=1), with what dejadiff tracked of each and its status, and counts
// those of each status and those each saved filter keeps. It does not sync
// anything.
func (s *Server) openPRs(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	open, listed, ok := s.listOpen(w, r, repo.Owner, repo.Repo)
	if !ok {
		return
	}
	q := r.URL.Query()
	filter := filterFrom(q)
	resp := openPage{
		RepoRef: repo, Open: len(open), PRs: []openRow{}, Closed: []PR{},
		Counts: map[string]int{}, Minutes: map[string]int{}, NoEstimate: map[string]int{}, SavedCounts: map[string]int{},
		Labels: []labelCount{}, Authors: []string{}, Unestimated: []int{},
	}
	for _, status := range statusOrder {
		resp.Counts[status], resp.Minutes[status], resp.NoEstimate[status] = 0, 0, 0
	}
	// A saved filter counts with the login and the idle days of the request,
	// which it does not keep. One whose query does not parse counts nothing.
	var savedNames []string
	var savedFilters []prFilter
	for _, sf := range s.store.SavedFilters(repo) {
		resp.SavedCounts[sf.Name] = 0
		if sq, err := url.ParseQuery(sf.Query); err == nil {
			saved := filterFrom(sq)
			saved.idleDays = filter.idleDays
			savedNames, savedFilters = append(savedNames, sf.Name), append(savedFilters, saved)
		}
	}
	isOpen := map[int]bool{}
	labels := map[string]*labelCount{}
	stacks := newStackIndex(nil)
	if listed {
		stacks = newStackIndex(open)
	}
	byNumber := make(map[int]PRSummary, len(open))
	for _, sum := range open {
		byNumber[sum.Number] = sum
	}
	// The rows size what is left since the review only with a level or an
	// effort sort to go by, as the page draws them.
	sized := filter.sinceReview && (len(filter.efforts) > 0 || strings.HasPrefix(q.Get("sort"), "effort"))
	var rows []openRow
	for _, sum := range open {
		isOpen[sum.Number] = true
		for _, l := range sum.Labels {
			if labels[l.Name] == nil {
				labels[l.Name] = &labelCount{Label: l}
			}
			labels[l.Name].Count++
		}
		if sum.Author != "" && !slices.Contains(resp.Authors, sum.Author) {
			resp.Authors = append(resp.Authors, sum.Author)
		}
		row := openRow{PRSummary: sum, StackedOn: stacks.parent[sum.Number]}
		row.Stack = stackEntries(stacks, byNumber, sum.Number)
		if pr, ok := s.store.Get(PRRef{Owner: repo.Owner, Repo: repo.Repo, Number: sum.Number}.Key()); ok {
			pr = pr.listed()
			row.Tracked = &pr
		}
		row.Asks = asks(sum.Requested, filter.me, filter.teams)
		row.AskedAt = askedAt(sum, row.Asks, filter.me)
		row.Status = prStatus(sum, row.Tracked, filter.me, row.Asks)
		row.Stale = filter.idle(sum, row.Status == "snoozed", time.Now())
		if row.Status == "mine" && listed {
			var owners []string
			if row.Tracked != nil {
				owners = row.Tracked.CodeOwners
			}
			b := blocker(sum, owners)
			row.Blocker = &b
		}
		row.Jira = s.jira.Links(sum.Title, sum.HeadRef)
		// The counts leave out the pull requests waiting for an effort
		// estimate, as the rows do, until a sync sizes them.
		ok, waiting := filter.match(sum, row.Tracked)
		if ok {
			resp.Counts[row.Status]++
			if e, known := reviewEffort(sum, row.Tracked, sized); known {
				resp.Minutes[row.Status] += e.Minutes
			} else {
				resp.NoEstimate[row.Status]++
			}
		}
		for i, sf := range savedFilters {
			if hit, _ := sf.match(sum, row.Tracked); hit && sf.keeps(row.Status) {
				resp.SavedCounts[savedNames[i]]++
			}
		}
		if !filter.keeps(row.Status) {
			continue
		}
		switch {
		case ok:
			rows = append(rows, row)
		case waiting:
			resp.Unestimated = append(resp.Unestimated, sum.Number)
		}
	}
	resp.Unestimated = append(resp.Unestimated, sortRows(rows, q.Get("sort"), filter.sinceReview)...)
	// Unless sorted otherwise, Your pull requests go by what blocks them.
	if q.Get("sort") == "" {
		sortMine(rows)
	}
	resp.Total = len(rows)
	if filter.grouped {
		// Grouped, one page has the first SectionRows of each status, in
		// the sort's order, by status.
		resp.Page, resp.Pages = 1, 1
		slices.SortStableFunc(rows, func(a, b openRow) int {
			return cmp.Compare(slices.Index(statusOrder, a.Status), slices.Index(statusOrder, b.Status))
		})
		for i, row := range rows {
			if i < SectionRows || rows[i-SectionRows].Status != row.Status {
				resp.PRs = append(resp.PRs, row)
			}
		}
	} else {
		resp.Pages = max(1, (len(rows)+PageSize-1)/PageSize)
		resp.Page, _ = strconv.Atoi(q.Get("page"))
		resp.Page = min(max(resp.Page, 1), resp.Pages)
		resp.PRs = append(resp.PRs, rows[min((resp.Page-1)*PageSize, len(rows)):min(resp.Page*PageSize, len(rows))]...)
	}
	for _, l := range labels {
		resp.Labels = append(resp.Labels, *l)
	}
	slices.SortFunc(resp.Labels, func(a, b labelCount) int { return cmp.Or(b.Count-a.Count, strings.Compare(a.Name, b.Name)) })
	slices.SortFunc(resp.Authors, func(a, b string) int { return strings.Compare(strings.ToLower(a), strings.ToLower(b)) })
	for _, pr := range s.store.List() {
		if pr.Owner == repo.Owner && pr.Repo == repo.Repo && !isOpen[pr.Number] {
			resp.Closed = append(resp.Closed, pr.listed())
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// syncNumbers syncs the given pull requests of a repository, typically the
// page the user is looking at.
func (s *Server) syncNumbers(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		Numbers []int `json:"numbers"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if len(body.Numbers) == 0 || len(body.Numbers) > 4*PageSize || slices.ContainsFunc(body.Numbers, func(n int) bool { return n <= 0 }) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected 1 to %d pull request numbers", 4*PageSize))
		return
	}
	prs, errs := s.tracker.SyncNumbers(context.WithoutCancel(r.Context()), repo.Owner, repo.Repo, body.Numbers)
	resp := struct {
		PRs    []PR           `json:"prs"`
		Errors map[int]string `json:"errors"`
	}{PRs: prs, Errors: map[int]string{}}
	if resp.PRs == nil {
		resp.PRs = []PR{}
	}
	for n, err := range errs {
		resp.Errors[n] = err.Error()
	}
	writeJSON(w, http.StatusOK, resp)
}

// unwatchRepo stops tracking a repository's pull requests. Its mirror stays on
// disk, so watching it again does not download it again.
func (s *Server) unwatchRepo(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	if err := s.tracker.Unwatch(repo); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// viewer tells who dejadiff acts as on GitHub and the teams they are in of
// the repository's owner, for the page to tell the files they own from the
// others'. The browser keeps a full answer for an hour.
func (s *Server) viewer(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	v, err := s.tracker.gh.Viewer(r.Context(), repo.Owner)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	if v.TeamsError == "" {
		w.Header().Set("Cache-Control", "private, max-age=3600")
	}
	writeJSON(w, http.StatusOK, v)
}

// savedFilters lists the saved filters of a repository, in the order saved.
func (s *Server) savedFilters(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, s.store.SavedFilters(repo))
}

// saveFilters replaces the saved filters of a repository with the list in
// the body. The page reads them right before it changes them, so what
// another page saved stays. Their names tell them apart, in any case.
func (s *Server) saveFilters(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	var saved []SavedFilter
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&saved); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	for i, f := range saved {
		if slices.ContainsFunc(saved[:i], func(g SavedFilter) bool { return strings.EqualFold(g.Name, f.Name) }) {
			writeError(w, http.StatusBadRequest, fmt.Errorf("%s/%s already has a saved filter named %q", repo.Owner, repo.Repo, f.Name))
			return
		}
	}
	if err := s.store.SaveFilters(repo, saved); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.store.SavedFilters(repo))
}

// fileFilters lists the saved file filters of a repository, or with inRepo
// false the ones for every repository, in the order saved.
func (s *Server) fileFilters(inRepo bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var repo RepoRef
		if inRepo {
			var ok bool
			if repo, ok = repoFromPath(w, r); !ok {
				return
			}
		}
		writeJSON(w, http.StatusOK, s.store.FileFilters(repo))
	}
}

// saveFileFilters replaces the saved file filters of a repository, or with
// inRepo false the ones for every repository, with the list in the body. As
// for the saved views, the page reads them right before it changes them.
// Each has a name, which tells it apart from the others of its list in any
// case, and any number of them are defaults.
func (s *Server) saveFileFilters(inRepo bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var repo RepoRef
		where := "every repository"
		if inRepo {
			var ok bool
			if repo, ok = repoFromPath(w, r); !ok {
				return
			}
			where = repo.Owner + "/" + repo.Repo
		}
		var saved []SavedFilter
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&saved); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if err := checkFileFilters(saved, where); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if err := s.store.SaveFileFilters(repo, saved); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, s.store.FileFilters(repo))
	}
}

// checkFileFilters tells what is wrong with a list of saved file filters, if
// anything: a filter without a name or a text, or two of one name, case
// aside. A text whose every word is a lone !, which the page reads as no
// filter at all (pathFilter), filters nothing either.
func checkFileFilters(saved []SavedFilter, where string) error {
	for i, f := range saved {
		if strings.TrimSpace(f.Name) == "" {
			return fmt.Errorf("a file filter for %s has no name", where)
		}
		if !slices.ContainsFunc(strings.Fields(f.Query), func(w string) bool { return w != "!" }) {
			return fmt.Errorf("the file filter %q for %s filters nothing", f.Name, where)
		}
		if slices.ContainsFunc(saved[:i], func(g SavedFilter) bool { return strings.EqualFold(g.Name, f.Name) }) {
			return fmt.Errorf("%s already has a file filter named %q", where, f.Name)
		}
	}
	return nil
}

// fileFiltersOff lists the global default file filters each repository
// keeps off, as {"owner/repo": ["name"]}. They have endpoints of their own,
// apart from the lists of filters, so that those keep their shape, and as
// one map of every repository, so that the page renaming a global filter
// renames it in each repository that keeps it off: it reads the map, saves
// the global list, which forgets the old name, then saves the map renamed.
func (s *Server) fileFiltersOff(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.FileFiltersOff())
}

// saveFileFiltersOff replaces the global default file filters each
// repository keeps off with the map in the body, as fileFiltersOff lists
// them, and answers with the map as stored. A repository is spelled as
// repoFromPath reads one, and a name it keeps off is that of a global
// default: one of none, as of a filter deleted or made no default
// meanwhile, is left out.
func (s *Server) saveFileFiltersOff(w http.ResponseWriter, r *http.Request) {
	var off map[string][]string
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&off); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	stored := make(map[string][]string, len(off))
	for key, names := range off {
		owner, repo, ok := strings.Cut(key, "/")
		owner, repo = canonical(owner), canonical(repo)
		if !ok || !validName(owner) || !validName(repo) {
			writeError(w, http.StatusBadRequest, fmt.Errorf("%q is not a repository", key))
			return
		}
		key = owner + "/" + repo
		if _, dup := stored[key]; dup {
			writeError(w, http.StatusBadRequest, fmt.Errorf("%s is given twice", key))
			return
		}
		for i, name := range names {
			if strings.TrimSpace(name) == "" {
				writeError(w, http.StatusBadRequest, fmt.Errorf("%s keeps off a file filter with no name", key))
				return
			}
			if slices.ContainsFunc(names[:i], func(n string) bool { return strings.EqualFold(n, name) }) {
				writeError(w, http.StatusBadRequest, fmt.Errorf("%s keeps %q off twice", key, name))
				return
			}
		}
		stored[key] = names
	}
	if err := s.store.SaveFileFiltersOff(stored); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.store.FileFiltersOff())
}

// cloneInfo is the user's clone of a repository, "" when unset, for the page
// to open a file of it in an editor, and dejadiff's mirror of it, for the
// checkout command the page copies.
type cloneInfo struct {
	Path   string `json:"path"`
	Mirror string `json:"mirror"`
}

func (s *Server) clone(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, cloneInfo{Path: s.store.Clone(repo), Mirror: s.tracker.MirrorDir(repo)})
}

// setClone sets the user's clone of a repository to the path in the body,
// once checkClone finds it is one, or forgets it when the path is empty.
func (s *Server) setClone(w http.ResponseWriter, r *http.Request) {
	repo, ok := repoFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	path := strings.TrimSpace(body.Path)
	if path != "" {
		top, err := checkClone(r.Context(), repo, path)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		path = top
	}
	if err := s.store.SetClone(repo, path); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, cloneInfo{Path: path, Mirror: s.tracker.MirrorDir(repo)})
}

func repoFromPath(w http.ResponseWriter, r *http.Request) (RepoRef, bool) {
	repo := RepoRef{Owner: canonical(r.PathValue("owner")), Repo: canonical(r.PathValue("repo"))}
	if !validName(repo.Owner) || !validName(repo.Repo) {
		writeError(w, http.StatusBadRequest, errors.New("invalid repository"))
		return RepoRef{}, false
	}
	return repo, true
}

func (s *Server) addPR(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ref, err := ParsePRRef(body.URL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.sync(w, r, ref, false)
}

// prPage is a tracked pull request as its page gets it: with the Jira
// tickets its title and head branch name.
type prPage struct {
	PR
	Jira []JiraLink `json:"jira,omitempty"`
}

func (s *Server) page(pr PR) prPage {
	return prPage{PR: pr, Jira: s.jira.Links(pr.Title, pr.HeadRef)}
}

func (s *Server) getPR(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		writeJSON(w, http.StatusOK, s.page(pr))
	}
}

func (s *Server) deletePR(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	if err := s.tracker.Remove(pr.PRRef); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// syncPR refreshes a pull request; ?force=1 rebuilds its revisions even when
// GitHub has no new ones.
func (s *Server) syncPR(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		s.sync(w, r, pr.PRRef, r.URL.Query().Get("force") == "1")
	}
}

func (s *Server) sync(w http.ResponseWriter, r *http.Request, ref PRRef, force bool) {
	// The first sync of a repository downloads it; let it finish even if the page goes away.
	pr, err := s.tracker.Sync(context.WithoutCancel(r.Context()), ref, force)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, s.page(pr))
}

// changed tells the open page of a pull request whether GitHub has anything
// new for it, for the page to sync then. The page passes back the ETag of
// the last answer, so asking costs no rate limit while nothing changes; with
// none, the first time, what GitHub has is compared with the last sync.
func (s *Server) changed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	etag := r.URL.Query().Get("etag")
	c, err := s.tracker.gh.PullRequestChange(r.Context(), pr.PRRef, etag)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	changed := c.Changed
	if etag == "" {
		changed = c.Head != pr.head() || c.UpdatedAt.After(pr.SyncedAt)
	}
	writeJSON(w, http.StatusOK, map[string]any{"etag": c.ETag, "changed": changed})
}

// markSeen records the head the pull request page shows, so the list can
// tell which pull requests got pushed to since the user last opened them.
func (s *Server) markSeen(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Head        string `json:"head"`
		ForcePushes int    `json:"forcePushes"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if !pr.hasRevision(body.Head) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%q is not a revision of %s", body.Head, pr.Key()))
		return
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) {
		p.Seen = Seen{Head: body.Head, ForcePushes: body.ForcePushes, At: time.Now()}
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// snooze snoozes the pull request at the head the body names, until its next
// push or, with until or on, until then too; a body with no head wakes it.
func (s *Server) snooze(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body Snooze
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if body.Head == "" {
		body = Snooze{}
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.Snooze = body })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) markReviewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		SHA string `json:"sha"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if body.SHA != "" && !pr.hasRevision(body.SHA) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%s is not a revision of %s", body.SHA, pr.Key()))
		return
	}
	// The mark stands without its estimate when that cannot be had, which the
	// next rebuild brings, and it is not lost when the page goes away.
	var since SinceReview
	if body.SHA != "" && body.SHA != pr.head() {
		ctx := context.WithoutCancel(r.Context())
		repo, err := s.tracker.Repo(ctx, pr.PRRef)
		if err == nil {
			since, err = sinceReview(ctx, repo, pr.Revisions, body.SHA)
		}
		if err != nil {
			log.Printf("estimate %s since %s: %v", pr.Key(), body.SHA, err)
		}
	}
	// A sync may have stored a new head since pr was read.
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.markReviewed(body.SHA, pr.head(), since) })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// markViewed marks a file viewed at the blob the right side of the diff on
// screen has for it, or clears that mark. GitHub hears of a mark of the
// whole file at the blob of its diff there, or of clearing one, before it
// is kept: when GitHub says no, the page keeps the file as it was.
func (s *Server) markViewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Path    string `json:"path"`
		Blob    string `json:"blob"`
		OldBlob string `json:"oldBlob"`
		From    string `json:"from"`
		Viewed  bool   `json:"viewed"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	whole := pr.wholeFrom(body.From)
	if body.Path == "" || !shaRe.MatchString(body.Blob) || body.Viewed && !whole && !shaRe.MatchString(body.OldBlob) {
		writeError(w, http.StatusBadRequest, errors.New("expected a path and the blobs it has"))
		return
	}
	if body.Viewed && whole || !body.Viewed && slices.Contains(pr.Viewed[body.Path], body.Blob) {
		if err := s.tracker.PushViewed(r.Context(), pr, body.Path, body.Blob, body.Viewed); err != nil {
			writeError(w, githubStatus(err), err)
			return
		}
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.markViewed(body.Path, body.OldBlob, body.Blob, body.From, body.Viewed) })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// markCommitViewed marks a commit of the pull request viewed, or clears its
// mark. It stays in dejadiff: GitHub has no Viewed for a commit.
func (s *Server) markCommitViewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	sha := r.PathValue("sha")
	if !shaRe.MatchString(sha) || !pr.hasCommit(sha) {
		writeError(w, http.StatusNotFound, fmt.Errorf("%s is not a commit of %s", sha, pr.Key()))
		return
	}
	var body struct {
		Viewed bool `json:"viewed"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.markCommitViewed(sha, body.Viewed) })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// syncViewed takes the Viewed marks GitHub has on the pull request.
func (s *Server) syncViewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	updated, err := s.tracker.SyncViewed(r.Context(), pr)
	if err != nil {
		writeError(w, githubStatus(err), err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// githubStatus is the status of a failure to write to GitHub: to tell it of
// Viewed marks, or to post a review.
func githubStatus(err error) int {
	switch {
	case errors.Is(err, errOwnPullRequest):
		return http.StatusBadRequest
	case errors.Is(err, errCannotWrite):
		return http.StatusForbidden
	case errors.Is(err, errMovedOnGitHub), errors.Is(err, errReviewMoved), errors.Is(err, errPendingReview),
		errors.Is(err, errReviewChanged), errors.Is(err, errPostRunning), errors.Is(err, errNoDiff):
		return http.StatusConflict
	}
	return http.StatusBadGateway
}

// checks lists the checks of the head of the pull request, as GitHub has
// them now.
func (s *Server) checks(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	checks, err := s.tracker.gh.Checks(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]Check{"checks": checks})
}

// reviewers lists who reviewed the pull request and who GitHub waits for, as
// GitHub has them now, and which sets of code owners of its files approved.
func (s *Server) reviewers(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	reviewers, err := s.tracker.gh.Reviewers(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	resp := struct {
		Reviewers []Reviewer      `json:"reviewers"`
		Owners    *OwnerApprovals `json:"owners,omitempty"`
	}{Reviewers: reviewers}
	if latestBuilt(pr.Revisions) >= 0 {
		repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
		if err != nil {
			resp.Owners = &OwnerApprovals{Error: err.Error()}
		} else {
			resp.Owners = ownerApprovals(r.Context(), s.tracker.gh, repo, pr, reviewers)
		}
	}
	s.keepCodeOwners(pr, resp.Owners)
	writeJSON(w, http.StatusOK, resp)
}

// keepCodeOwners stores the code owners of the pull request's files, as
// owners tells them, for the list to name them first among the reviewers
// it waits for: only the files tell them, which only the page reads. It
// keeps what it had when they could not be read.
func (s *Server) keepCodeOwners(pr PR, owners *OwnerApprovals) {
	if owners != nil && owners.Error != "" {
		return
	}
	var names []string
	if owners != nil {
		for _, set := range owners.Sets {
			names = union(names, set.Names)
		}
	}
	if slices.Equal(names, pr.CodeOwners) {
		return
	}
	if _, err := s.store.Update(pr.Key(), func(p *PR) { p.CodeOwners = names }); err != nil {
		log.Printf("store %s code owners: %v", pr.Key(), err)
	}
}

// requestReview asks GitHub for the review of a reviewer again, by login, a
// team's as org/slug, and answers with the reviewers after. A refusal for
// want of permission says what the token lacks, after GitHub's own message.
func (s *Server) requestReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Login string `json:"login"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil || body.Login == "" {
		writeError(w, http.StatusBadRequest, errors.New("whose review to ask for is missing"))
		return
	}
	err := s.tracker.gh.RequestReview(r.Context(), pr.PRRef, body.Login)
	switch {
	case cannotWrite(err):
		writeError(w, http.StatusForbidden, fmt.Errorf("%s; asking for a review %s", strings.TrimPrefix(err.Error(), "github: "), writeScopes))
		return
	case err != nil:
		writeError(w, http.StatusBadGateway, err)
		return
	}
	s.reviewers(w, r)
}

// conversation reads the description of a pull request and the comments and
// reviews under it, from GitHub.
func (s *Server) conversation(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	c, err := s.tracker.gh.Conversation(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	// The description names the Jira tickets too, after the title and branch.
	// Viewed tells whether it reads as when it was marked Viewed, and Before
	// what it was then, when it was marked but changed since.
	viewed, before := pr.descChange(pr.Title, c.Body)
	writeJSON(w, http.StatusOK, struct {
		Conversation
		Jira   []JiraLink  `json:"jira,omitempty"`
		Viewed bool        `json:"viewed"`
		Before *DescViewed `json:"before,omitempty"`
	}{c, s.jira.Links(pr.Title, pr.HeadRef, c.Body), viewed, before})
}

// checkSteps lists the steps of one of the Actions checks of a pull request,
// which must be one of its checks now.
func (s *Server) checkSteps(w http.ResponseWriter, r *http.Request) {
	pr, job, ok := s.actionsJob(w, r)
	if !ok {
		return
	}
	steps, err := s.tracker.gh.Steps(r.Context(), pr.PRRef, job)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]Step{"steps": steps})
}

// checkLog shows the end of the log of one of the Actions checks of a pull
// request, cut to the step named by ?step= when it can be, else to the one
// that failed. A log the token may not read, or GitHub no longer keeps, is a
// note that says so, not an error.
func (s *Server) checkLog(w http.ResponseWriter, r *http.Request) {
	pr, job, ok := s.actionsJob(w, r)
	if !ok {
		return
	}
	tail, err := s.tracker.gh.LogTail(r.Context(), pr.PRRef, job, r.URL.Query().Get("step"))
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, tail)
}

// actionsJob is the pull request of a request and the Actions job its path
// names, which must be one of the checks of the pull request now.
func (s *Server) actionsJob(w http.ResponseWriter, r *http.Request) (PR, int64, bool) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return PR{}, 0, false
	}
	job, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%q is not a check", r.PathValue("id")))
		return PR{}, 0, false
	}
	checks, err := s.tracker.gh.Checks(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return PR{}, 0, false
	}
	if !slices.ContainsFunc(checks, func(c Check) bool { return c.ID == job }) {
		writeError(w, http.StatusNotFound, fmt.Errorf("check %d is not one of the checks of %s", job, pr.Key()))
		return PR{}, 0, false
	}
	return pr, job, true
}

// reviewThreads lists the review threads of the pull request, as GitHub has
// them now.
func (s *Server) reviewThreads(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	threads, err := s.tracker.gh.ReviewThreads(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	// Whether the open threads' lines changed since is local git work; the
	// threads show without it when it fails.
	if len(pr.Revisions) > 0 {
		repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
		if err == nil {
			err = markTouched(r.Context(), repo, pr.Revisions, threads)
		}
		if err != nil {
			log.Printf("threads of %s touched since: %v", pr.Key(), err)
		}
	}
	writeJSON(w, http.StatusOK, map[string][]Thread{"threads": threads})
}

// maxThreadSpots bounds the review threads one ask for their lines takes.
const maxThreadSpots = 1000

// threadLines tells where the lines of review threads written on a commit
// of the pull request are at the head of one of its revisions, to: the
// right side of a diff that shows them under those lines (threadSpots). The
// page sends the threads it read, the fields threadSpots reads of them, so
// that nothing is asked of GitHub again; one on a commit no revision holds
// is left out.
func (s *Server) threadLines(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var req struct {
		To      string   `json:"to"`
		Threads []Thread `json:"threads"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if !slices.ContainsFunc(pr.Revisions, func(rev Revision) bool { return !rev.Missing && rev.SHA == req.To }) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%q is not the head of a revision of %s", req.To, pr.Key()))
		return
	}
	if len(req.Threads) > maxThreadSpots {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected at most %d threads", maxThreadSpots))
		return
	}
	threads := slices.DeleteFunc(req.Threads, func(t Thread) bool {
		_, ok := revisionOf(pr.Revisions, t.Commit)
		return !ok
	})
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	spots, err := threadSpots(r.Context(), repo, req.To, threads)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]map[string]ThreadSpot{"spots": spots})
}

// resolveThread resolves a review thread of the pull request on GitHub, by
// its node id, or with resolve false unresolves it, and answers with its
// state after. A refusal for want of permission says what the token lacks,
// after GitHub's own message.
func (s *Server) resolveThread(resolve bool) http.HandlerFunc {
	doing := map[bool]string{true: "resolving", false: "unresolving"}[resolve]
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.lookup(w, r); !ok {
			return
		}
		state, err := s.tracker.gh.ResolveThread(r.Context(), r.PathValue("id"), resolve)
		switch {
		case cannotWrite(err):
			writeError(w, http.StatusForbidden, fmt.Errorf("%s; %s a thread %s", strings.TrimPrefix(err.Error(), "github: "), doing, writeScopes))
		case err != nil:
			writeError(w, http.StatusBadGateway, err)
		default:
			writeJSON(w, http.StatusOK, state)
		}
	}
}

// maxComment bounds the text of a comment, in bytes; GitHub takes up to as
// many characters.
const maxComment = 65536

// saveDraft adds a comment to the review being written, once it is sure
// that GitHub takes a comment where it goes, or with the id of one, gives
// that one a new text.
func (s *Server) saveDraft(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var d Draft
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&d); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(d.Body) == "" || len(d.Body) > maxComment {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected the text of the comment, up to %d bytes", maxComment))
		return
	}
	if d.ID != "" {
		s.changeReview(w, pr, func(p *PR) bool { return p.editDraft(d.ID, d.Body) })
		return
	}
	if !d.valid() {
		writeError(w, http.StatusBadRequest, errors.New("expected a line with its side and blob, a file, or a thread to reply to"))
		return
	}
	d.ID, d.At = newDraftID(), time.Now()
	problems, err := s.tracker.draftProblems(r.Context(), pr, "", []Draft{d})
	switch {
	case errors.Is(err, errNoDiff):
		writeError(w, http.StatusConflict, err)
	case err != nil:
		writeError(w, http.StatusInternalServerError, err)
	case problems[d.ID] != "":
		writeError(w, http.StatusBadRequest, errors.New(problems[d.ID]))
	default:
		s.changeReview(w, pr, func(p *PR) bool { p.addDraft(d); return true })
	}
}

// deleteDraft takes a comment out of the review being written.
func (s *Server) deleteDraft(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		s.changeReview(w, pr, func(p *PR) bool { return p.deleteDraft(r.PathValue("id")) })
	}
}

// settleDraft clears the flag a push left on a draft whose lines it
// changed: {"to": "line"} keeps it on the nearest lines, where the push
// took it, and {"to": "file"} makes it a comment on the file.
func (s *Server) settleDraft(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		To string `json:"to"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if body.To != "line" && body.To != "file" {
		writeError(w, http.StatusBadRequest, errors.New(`expected to keep it on its "line" or put it on the "file"`))
		return
	}
	found, refused := false, error(nil)
	updated, err := s.store.Update(pr.Key(), func(p *PR) { found, refused = p.settleDraft(r.PathValue("id"), body.To) })
	switch {
	case errors.Is(err, errNotFound):
		writeError(w, http.StatusNotFound, err)
	case err != nil:
		writeError(w, http.StatusInternalServerError, err)
	case !found:
		writeError(w, http.StatusNotFound, errDraftGone)
	case refused != nil:
		writeError(w, http.StatusConflict, refused)
	default:
		writeJSON(w, http.StatusOK, updated.Review)
	}
}

// saveReview keeps the text of the review being written.
func (s *Server) saveReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Body string `json:"body"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if len(body.Body) > maxComment {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected a text of up to %d bytes", maxComment))
		return
	}
	s.changeReview(w, pr, func(p *PR) bool { p.Review.Body = body.Body; return true })
}

// changeReview changes the review of pr with change, which tells whether the
// draft it changes is there, and answers with the review.
func (s *Server) changeReview(w http.ResponseWriter, pr PR, change func(*PR) bool) {
	found := false
	updated, err := s.store.Update(pr.Key(), func(p *PR) { found = change(p) })
	switch {
	case errors.Is(err, errNotFound):
		writeError(w, http.StatusNotFound, err)
	case err != nil:
		writeError(w, http.StatusInternalServerError, err)
	case !found:
		writeError(w, http.StatusNotFound, errDraftGone)
	default:
		writeJSON(w, http.StatusOK, updated.Review)
	}
}

// submitReview posts the review being written to GitHub as one review: the
// drafts the page listed, the text and the verdict it sends, on the head it
// showed. It answers with what is left of the review, the posted review's
// URL and the pull request, which approving or requesting changes marked
// reviewed.
func (s *Server) submitReview(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		Event  string   `json:"event"`
		Body   string   `json:"body"`
		Drafts []string `json:"drafts"`
		Head   string   `json:"head"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	switch {
	case body.Event != "COMMENT" && body.Event != "APPROVE" && body.Event != "REQUEST_CHANGES":
		writeError(w, http.StatusBadRequest, errors.New("expected the event COMMENT, APPROVE or REQUEST_CHANGES"))
		return
	case !shaRe.MatchString(body.Head):
		writeError(w, http.StatusBadRequest, errors.New("expected the head the review is of"))
		return
	case body.Event != "APPROVE" && strings.TrimSpace(body.Body) == "" && len(body.Drafts) == 0:
		writeError(w, http.StatusBadRequest, errors.New("nothing to post: write a comment or the review's text"))
		return
	}
	// Once started, the review is posted or deleted even if the page goes away.
	pr, url, err := s.tracker.SubmitReview(context.WithoutCancel(r.Context()), pr.PRRef, body.Event, body.Body, body.Head, body.Drafts)
	var drafts *draftsError
	switch {
	case errors.Is(err, errNotFound):
		writeError(w, http.StatusNotFound, err)
	case errors.As(err, &drafts):
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "drafts": drafts.drafts})
	case err != nil:
		writeError(w, githubStatus(err), err)
	default:
		writeJSON(w, http.StatusOK, map[string]any{"review": pr.Review, "url": url, "pr": pr})
	}
}

// stackMember is a pull request of a stack, as the open pull request list
// shows it. StackedOn is the member below it, none for the bottom.
type stackMember struct {
	openRow
	// Behind is set when its branch lacks the latest revision of the member
	// below: it is stacked on an older one.
	Behind bool `json:"behind,omitempty"`
}

// stack lists the pull requests stacked with this one, bottom first, as
// GitHub has them now (or as dejadiff knows them, like openPRs, when that
// tells the stack), with what dejadiff tracked of each, or none when it is no
// longer open. It does not sync anything.
func (s *Server) stack(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	open, listed, ok := s.listOpen(w, r, pr.Owner, pr.Repo)
	if !ok {
		return
	}
	if !listed {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	byNumber := map[int]PRSummary{}
	for _, sum := range open {
		byNumber[sum.Number] = sum
	}
	members := []stackMember{}
	// One no longer open is in no stack.
	if _, ok := byNumber[pr.Number]; !ok {
		writeJSON(w, http.StatusOK, map[string]any{"members": members})
		return
	}
	stacks := newStackIndex(open)
	at := map[int]int{}
	for _, n := range stacks.stack(pr.Number) {
		m := stackMember{openRow: openRow{PRSummary: byNumber[n]}}
		if tracked, ok := s.store.Get(PRRef{Owner: pr.Owner, Repo: pr.Repo, Number: n}.Key()); ok {
			m.Tracked = &tracked
		}
		// Branches based on each other in a circle leave the bottom on one above it.
		if p, ok := stacks.parent[n]; ok && at[p] > 0 {
			m.StackedOn = p
		}
		members = append(members, m)
		at[n] = len(members)
	}
	if len(members) > 1 {
		s.markBehind(r.Context(), pr.PRRef, members, at)
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
}

// markBehind sets Behind on the tracked members whose latest revision lacks
// the latest revision of the member below. One it cannot tell stays unset.
func (s *Server) markBehind(ctx context.Context, ref PRRef, members []stackMember, at map[int]int) {
	repo, err := s.tracker.Repo(ctx, ref)
	if err != nil {
		log.Printf("stack of %s: %v", ref.Key(), err)
		return
	}
	latest := func(m stackMember) string {
		if m.Tracked == nil {
			return ""
		}
		if i := latestBuilt(m.Tracked.Revisions); i >= 0 {
			return m.Tracked.Revisions[i].SHA
		}
		return ""
	}
	for i, m := range members {
		if m.StackedOn == 0 {
			continue
		}
		below, head := latest(members[at[m.StackedOn]-1]), latest(m)
		if below == "" || head == "" {
			continue
		}
		on, err := repo.IsAncestor(ctx, below, head)
		if err != nil {
			log.Printf("stack of %s: %v", ref.Key(), err)
			continue
		}
		members[i].Behind = !on
	}
}

// stackDiff shows the changes of a stack in one diff: its state "to", the
// members bottom first at a revision each ("12.4,13.3"), against its state
// "from", on some of those members, or against its base when from is empty.
func (s *Server) stackDiff(w http.ResponseWriter, r *http.Request) {
	from, to, repo, ok := s.stackStates(w, r)
	if !ok {
		return
	}
	opts, err := diffOptions(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	resp, err := compareStack(r.Context(), repo, from, to, opts)
	if err == nil {
		// The bottom's base branch stands for every member's: GitHub reads a
		// member's CODEOWNERS on the branch of the one below it, which differs
		// only where a member below changes CODEOWNERS.
		ref := RepoRef{Owner: canonical(r.PathValue("owner")), Repo: canonical(r.PathValue("repo"))}
		bottom, _ := s.store.Get(PRRef{Owner: ref.Owner, Repo: ref.Repo, Number: to[0].Number}.Key())
		err = markOwners(r.Context(), repo, bottom.ownersBase(), &resp.diffResponse)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// stackRangeDiff pairs the commits of each member of a stack between two
// states of it, as stackDiff takes them.
func (s *Server) stackRangeDiff(w http.ResponseWriter, r *http.Request) {
	from, to, repo, ok := s.stackStates(w, r)
	if !ok {
		return
	}
	diffs, err := rangeDiffStack(r.Context(), repo, from, to)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": diffs})
}

// maxStack bounds the members of a stack a diff takes.
const maxStack = 50

// stackStates reads the states of a stack to compare, from and to, and opens
// the mirror they are in. The members of to must each be based on the branch
// of the one before it, as they were at their last sync, and from must name
// the first of them: a member left out below one it names would have its
// changes taken for that one's on the left.
func (s *Server) stackStates(w http.ResponseWriter, r *http.Request) (from, to []stackRev, repo *Repo, ok bool) {
	ref, ok := repoFromPath(w, r)
	if !ok {
		return nil, nil, nil, false
	}
	q := r.URL.Query()
	to, prs, err := s.stackState(ref, q.Get("to"))
	if err == nil && len(to) == 0 {
		err = errors.New("expected to to name the members of the stack")
	}
	for i := 1; err == nil && i < len(prs); i++ {
		if prs[i].BaseRef != prs[i-1].HeadRef || slices.ContainsFunc(prs[:i], func(p PR) bool { return p.Number == prs[i].Number }) {
			err = fmt.Errorf("#%d is not based on the branch of #%d", prs[i].Number, prs[i-1].Number)
		}
	}
	if err == nil {
		from, _, err = s.stackState(ref, q.Get("from"))
	}
	for i := 0; err == nil && i < len(from); i++ {
		if i >= len(to) || from[i].Number != to[i].Number {
			err = fmt.Errorf("expected from to name the first members of to, not #%d", from[i].Number)
		}
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return nil, nil, nil, false
	}
	repo, err = s.tracker.Repo(r.Context(), PRRef{Owner: ref.Owner, Repo: ref.Repo})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return nil, nil, nil, false
	}
	return from, to, repo, true
}

// stackState reads a state of a stack, "12.4,13.3": tracked pull requests of
// the repository at an available revision each. An empty one is none.
func (s *Server) stackState(ref RepoRef, arg string) ([]stackRev, []PR, error) {
	if arg == "" {
		return nil, nil, nil
	}
	var revs []stackRev
	var prs []PR
	for field := range strings.SplitSeq(arg, ",") {
		num, rev, _ := strings.Cut(field, ".")
		n, err := strconv.Atoi(num)
		if err != nil || n <= 0 || len(revs) == maxStack {
			return nil, nil, fmt.Errorf("expected up to %d members as number.revision, not %q", maxStack, field)
		}
		key := PRRef{Owner: ref.Owner, Repo: ref.Repo, Number: n}.Key()
		pr, ok := s.store.Get(key)
		if !ok {
			return nil, nil, fmt.Errorf("%s is not tracked", key)
		}
		r, err := pr.revision(rev)
		if err != nil {
			return nil, nil, fmt.Errorf("#%d: %w", n, err)
		}
		revs, prs = append(revs, stackRev{Number: n, Revision: r}), append(prs, pr)
	}
	return revs, prs, nil
}

// diffResponse lists the files of a diff, the generated ones marked; their
// patches are loaded with fileDiffs, between From and To, as the page needs them.
type diffResponse struct {
	From  string       `json:"from"`
	To    string       `json:"to"`
	Files []FileChange `json:"files"`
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
	Codeowners *Codeowners `json:"codeowners,omitempty"`
}

// diff shows revision "to" against revision "from", or against its merge base
// when from is "base".
func (s *Server) diff(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	to, err := pr.revision(q.Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	var from *Revision
	if f := q.Get("from"); f != "" && f != "base" {
		old, err := pr.revision(f)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		from = &old
	}
	opts, err := diffOptions(q)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	resp, err := compare(r.Context(), repo, from, to, opts)
	if err == nil && resp.Rebased {
		err = markBaseTouched(r.Context(), repo, from.Base, to.Base, &resp)
	}
	if err == nil {
		err = markOwners(r.Context(), repo, pr.ownersBase(), &resp)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// compare lists the files that changed from revision from to revision to,
// or from to's merge base when from is nil, with the effort of reviewing
// them. A from revision on another base is replayed onto to's base first.
func compare(ctx context.Context, repo *Repo, from *Revision, to Revision, o DiffOptions) (diffResponse, error) {
	resp := diffResponse{From: to.Base, To: to.SHA, Conflicts: []string{}}
	o.Unpaired = from == nil
	if from != nil {
		tree, conflicts, err := repo.RebaseTree(ctx, from.Base, to.Base, from.SHA)
		if err != nil {
			return diffResponse{}, err
		}
		resp.From, resp.Rebased = tree, from.Base != to.Base
		for _, c := range conflicts {
			resp.Conflicts = append(resp.Conflicts, jsonPath(c))
		}
	}
	files, left, err := repo.ChangesMarked(ctx, resp.From, resp.To, o)
	if err != nil {
		return diffResponse{}, err
	}
	resp.Files, resp.CommentOnly, resp.Effort = files, len(left), EstimateEffort(files)
	return resp, nil
}

// markBaseTouched counts the files the base branch changed from oldBase to
// newBase, and names the files of resp among them, by either of their
// paths. It is a list of paths with no patch, as cheap as the diff's own.
func markBaseTouched(ctx context.Context, repo *Repo, oldBase, newBase string, resp *diffResponse) error {
	changed, err := repo.Changes(ctx, oldBase, newBase, DiffOptions{})
	if err != nil {
		return err
	}
	paths := make(map[string]bool, 2*len(changed))
	for _, c := range changed {
		paths[c.Old], paths[c.New] = true, true
	}
	resp.BaseFiles = len(changed)
	for _, f := range resp.Files {
		if paths[f.Old] || paths[f.New] {
			resp.BaseTouched = append(resp.BaseTouched, f.New)
		}
	}
	return nil
}

// pushStat is what one push changed: its revision against the previous
// revision GitHub still has, the first one against its merge base.
type pushStat struct {
	N         int  `json:"n"`
	From      int  `json:"from"` // 0: against the merge base
	Missing   bool `json:"missing,omitempty"`
	Rebased   bool `json:"rebased,omitempty"`
	Conflicts int  `json:"conflicts,omitempty"`
	Stat
	// CommentOnly, with IgnoreComments, is how many files the push changed
	// that the stat leaves out, as they change nothing but comments: a push
	// that changed comments alone is no rebase that changed nothing.
	CommentOnly int    `json:"commentOnly,omitempty"`
	Effort      Effort `json:"effort,omitzero"`
	Error       string `json:"error,omitempty"` // why the pair could not be compared
}

// pushStats compares each revision with the one before it, as the list of
// revisions pairs them, so a rebase alone shows no file. A revision GitHub
// no longer has is not compared, and the next one pairs with the one before
// it. One that cannot be compared says why, and the next one pairs with the
// one before it too: the other pushes still show what they changed.
func pushStats(ctx context.Context, repo *Repo, revs []Revision, o DiffOptions) ([]pushStat, error) {
	stats := make([]pushStat, 0, len(revs))
	var prev *Revision
	for i, r := range revs {
		if r.Missing {
			stats = append(stats, pushStat{N: r.N, Missing: true})
			continue
		}
		s := pushStat{N: r.N}
		if prev != nil {
			s.From = prev.N
		}
		d, err := compare(ctx, repo, prev, r, o)
		if err != nil {
			if ctx.Err() != nil {
				return nil, fmt.Errorf("r%d: %w", r.N, err)
			}
			// The mirror lacks a commit of the pair, as after a revision
			// GitHub dropped.
			s.Error = err.Error()
			stats = append(stats, s)
			continue
		}
		s.Rebased, s.Conflicts, s.Stat, s.CommentOnly, s.Effort = d.Rebased, len(d.Conflicts), statOf(d.Files), d.CommentOnly, d.Effort
		stats = append(stats, s)
		prev = &revs[i]
	}
	return stats, nil
}

// pushes says what each push of the pull request changed, oldest first, for
// the Compare menu and the Revisions tab. It computes them on every ask and
// keeps nothing: the page asks once for each view it shows.
func (s *Server) pushes(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	opts, err := diffOptions(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	stats, err := pushStats(r.Context(), repo, pr.Revisions, opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) rangeDiff(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	from, err := pr.revision(q.Get("from"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	to, err := pr.revision(q.Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	text, err := repo.RangeDiff(r.Context(), from.Base, from.SHA, to.Base, to.SHA)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"text": text})
}

func (s *Server) commit(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	sha := r.PathValue("sha")
	if !shaRe.MatchString(sha) || !pr.hasCommit(sha) {
		writeError(w, http.StatusNotFound, fmt.Errorf("%s is not a commit of %s", sha, pr.Key()))
		return
	}
	opts, err := diffOptions(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	c, err := repo.CommitDetail(r.Context(), sha)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	parent := c.Parent
	if parent == "" {
		parent = emptyTree
	}
	resp := struct {
		CommitDetail
		diffResponse
	}{CommitDetail: c, diffResponse: diffResponse{From: parent, To: sha, Conflicts: []string{}}}
	var left []FileChange
	if resp.Files, left, err = repo.ChangesMarked(r.Context(), parent, sha, opts); err == nil {
		resp.CommentOnly = len(left)
		err = markOwners(r.Context(), repo, pr.ownersBase(), &resp.diffResponse)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	resp.Effort = EstimateEffort(resp.Files)
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) lookup(w http.ResponseWriter, r *http.Request) (PR, bool) {
	n, _ := strconv.Atoi(r.PathValue("number"))
	ref := PRRef{Owner: canonical(r.PathValue("owner")), Repo: canonical(r.PathValue("repo")), Number: n}
	if !ref.valid() {
		writeError(w, http.StatusBadRequest, errors.New("invalid pull request reference"))
		return PR{}, false
	}
	pr, ok := s.store.Get(ref.Key())
	if !ok {
		writeError(w, http.StatusNotFound, errNotFound)
		return PR{}, false
	}
	return pr, true
}

func (s *Server) engines(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, Engines())
}

// fileDiffsRequest asks for the patches of some files of a diff, and how to
// render them.
type fileDiffsRequest struct {
	From           string     `json:"from"`
	To             string     `json:"to"`
	Files          []filePair `json:"files"`
	IgnoreSpace    bool       `json:"ws"`
	IgnoreComments bool       `json:"nocom"` // leave out the changes made only to comments
	Algorithm      string     `json:"algo"`  // one of DiffAlgorithms, "" for myers
	Engine         string     `json:"engine"`
	Split          bool       `json:"split"`
	Width          int        `json:"width"`
	Dark           bool       `json:"dark"`
	Syntax         string     `json:"syntax"` // delta's syntax theme, for the diff theme of the page
}

// filePair is a file of a diff by its paths on both sides.
type filePair struct {
	Old string `json:"old"`
	New string `json:"new"`
}

// fileDiff is the patch of one file and, with an external engine, its
// rendering; Error says why the engine left it to the built-in renderer.
// Hunks, when the right side is the head of the pull request and the
// built-in renderer draws it, are where GitHub takes line comments on the
// file, as reviewHunks reads them: none when the pull request's diff leaves
// it alone.
type fileDiff struct {
	Diff  string   `json:"diff"`
	HTML  *string  `json:"html,omitempty"`
	Error string   `json:"error,omitempty"`
	Hunks [][4]int `json:"hunks,omitzero"`
}

// maxFileDiffs bounds one request; the page asks for the files near the
// screen in small batches.
const maxFileDiffs = 200

// fileDiffs returns the patches of the given files of a diff listed by diff
// or commit, in the order asked.
func (s *Server) fileDiffs(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var req fileDiffsRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	// from may be a tree replayed by RebaseTree, so any object id goes.
	if !shaRe.MatchString(req.From) || !shaRe.MatchString(req.To) || len(req.Files) == 0 || len(req.Files) > maxFileDiffs {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected from, to and 1 to %d files", maxFileDiffs))
		return
	}
	ro, external, err := renderOptions(req)
	if err == nil {
		req.Algorithm, err = diffAlgorithm(req.Algorithm)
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
	for i := range req.Files {
		req.Files[i].Old, req.Files[i].New = gitPath(req.Files[i].Old), gitPath(req.Files[i].New)
	}
	text, err := patches(r.Context(), repo, req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	byPaths := sectionsByPaths(text)
	sections := make([]string, len(req.Files))
	resp := struct {
		Files []fileDiff `json:"files"`
	}{Files: make([]fileDiff, len(req.Files))}
	for i, f := range req.Files {
		sections[i] = byPaths[[2]string{f.Old, f.New}]
		resp.Files[i].Diff = sections[i]
	}
	if base, head, ok := pr.latestDiff(); ok && req.To == head && !external {
		paths := make([]string, len(req.Files))
		for i, f := range req.Files {
			paths[i] = jsonPath(f.New)
		}
		files, err := headFiles(r.Context(), repo, base, head)
		var hunks map[string][][4]int
		if err == nil {
			hunks, err = reviewHunks(r.Context(), repo, base, head, files, paths)
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		for i := range resp.Files {
			resp.Files[i].Hunks = hunks[paths[i]]
		}
	}
	if external {
		rendered, errs := render(r.Context(), repo, req.From, req.To, sections, ro)
		for i := range resp.Files {
			resp.Files[i].HTML = rendered[i]
			if errs[i] != nil {
				resp.Files[i].Error = errs[i].Error()
			}
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// sectionsByPaths splits a diff into its files, by their old and new path.
func sectionsByPaths(diff string) map[[2]string]string {
	byPaths := map[[2]string]string{}
	for _, section := range diffSections(diff) {
		oldPath, newPath := sectionPaths(section)
		key := [2]string{oldPath, newPath}
		if prev, ok := byPaths[key]; ok {
			// A type change (file to symlink or submodule) comes as a deletion
			// and then a creation of the same path: keep both halves' hunks.
			if i := strings.Index(section, "\n@@"); i >= 0 {
				section = prev + section[i+1:]
			} else {
				section = prev
			}
		}
		byPaths[key] = section
	}
	return byPaths
}

// maxFileLines caps the lines one request for a file's lines returns.
const maxFileLines = 2000

// fileLines returns count lines of a file at the revision rev, from line
// start, for the built-in view to show the lines a gap between its hunks
// leaves out, with the number of lines the file has.
func (s *Server) fileLines(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	start, errStart := strconv.Atoi(q.Get("start"))
	count, errCount := strconv.Atoi(q.Get("count"))
	path := gitPath(q.Get("path"))
	if !shaRe.MatchString(q.Get("rev")) || errStart != nil || errCount != nil || start < 1 || count < 1 || path == "" || strings.ContainsAny(path, "\n\r") {
		writeError(w, http.StatusBadRequest, errors.New("expected rev, path, start and count"))
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	lines, total, err := repo.BlobLines(r.Context(), q.Get("rev"), path, start, min(count, maxFileLines))
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if lines == nil {
		lines = []string{}
	}
	writeJSON(w, http.StatusOK, struct {
		Total int      `json:"total"`
		Lines []string `json:"lines"`
	}{total, lines})
}

// lockChanges lists the packages whose versions a lock file changes, from
// its blob old to its blob new, as the diff listed them, for the table over
// its raw diff. The path says which format it is.
func (s *Server) lockChanges(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	p := gitPath(q.Get("path"))
	if !shaRe.MatchString(q.Get("old")) || !shaRe.MatchString(q.Get("new")) || lockParser(p) == nil {
		writeError(w, http.StatusBadRequest, errors.New("expected the path of a lock file dejadiff reads, and its old and new blobs"))
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	changes, err := repo.LockChanges(r.Context(), p, q.Get("old"), q.Get("new"))
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"changes": changes})
}

// patches diffs the asked files the way the file list paired them: a renamed
// pair together, every other path on its own without rename detection (with
// many renames the list may show a deletion and an addition), and a path
// that is a directory on one side without the files under it.
func patches(ctx context.Context, repo *Repo, req fileDiffsRequest) (string, error) {
	var plain, renamed []string
	for _, f := range req.Files {
		if f.Old == f.New {
			plain = append(plain, f.Old)
		} else {
			renamed = append(renamed, f.Old, f.New)
		}
	}
	trees, err := repo.TreePaths(ctx, req.From, req.To, plain)
	if err != nil {
		return "", err
	}
	plain = slices.DeleteFunc(plain, func(p string) bool { return trees[p] })
	type diffRun struct {
		paths []string
		opts  DiffOptions
	}
	runs := []diffRun{{plain, DiffOptions{NoRenames: true}}, {renamed, DiffOptions{}}}
	for p := range trees {
		runs = append(runs, diffRun{[]string{p}, DiffOptions{NoRenames: true, PathsOnly: true}})
	}
	var text strings.Builder
	for _, run := range runs {
		if len(run.paths) == 0 {
			continue
		}
		run.opts.Context, run.opts.IgnoreSpace, run.opts.IgnoreComments, run.opts.Algorithm = 3, req.IgnoreSpace, req.IgnoreComments, req.Algorithm
		out, err := repo.DiffPaths(ctx, req.From, req.To, run.paths, run.opts)
		if err != nil {
			return "", err
		}
		text.WriteString(out)
	}
	// A pair git finds no rename in is one pairMoved made: it takes one at
	// any likeness, a pair at a time, so as to pair nothing else.
	got := sectionsByPaths(text.String())
	for i := 0; i < len(renamed); i += 2 {
		if _, ok := got[[2]string{renamed[i], renamed[i+1]}]; ok {
			continue
		}
		out, err := repo.DiffPaths(ctx, req.From, req.To, renamed[i:i+2],
			DiffOptions{Context: 3, IgnoreSpace: req.IgnoreSpace, IgnoreComments: req.IgnoreComments, Algorithm: req.Algorithm, AnyRename: true})
		if err != nil {
			return "", err
		}
		text.WriteString(out)
	}
	return text.String(), nil
}

// emojis maps GitHub's :emoji: codes to text for label names. The browser
// keeps the answer for a day, so GitHub is rarely asked.
func (s *Server) emojis(w http.ResponseWriter, r *http.Request) {
	emojis, err := s.tracker.gh.Emojis(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	writeJSON(w, http.StatusOK, emojis)
}

// renderOptions reads which diff engine to use and how it lays the diff out;
// external is false for the built-in renderer.
func renderOptions(req fileDiffsRequest) (o RenderOptions, external bool, err error) {
	if req.Engine == "" || req.Engine == EngineBuiltin {
		return RenderOptions{}, false, nil
	}
	if _, known := engineCommands[req.Engine]; !known {
		return RenderOptions{}, false, fmt.Errorf("unknown diff engine %q", req.Engine)
	}
	o = RenderOptions{Engine: req.Engine, Split: req.Split, Width: cmp.Or(req.Width, 160), Dark: req.Dark}
	if o.Width < 40 || o.Width > 1000 {
		return RenderOptions{}, false, fmt.Errorf("invalid width %d", req.Width)
	}
	if req.Syntax != "" {
		if !deltaSyntaxThemes[req.Syntax] {
			return RenderOptions{}, false, fmt.Errorf("unknown syntax theme %q", req.Syntax)
		}
		o.SyntaxTheme = req.Syntax
	}
	return o, true, nil
}

// render runs an external engine over some files of a diff. A file it could
// not render stays nil, for the built-in renderer, with the reason.
func render(ctx context.Context, repo *Repo, from, to string, sections []string, o RenderOptions) ([]*string, []error) {
	if !Engines()[o.Engine] {
		errs := make([]error, len(sections))
		for i, section := range sections {
			if section != "" {
				errs[i] = fmt.Errorf("%s is not installed", engineCommands[o.Engine])
			}
		}
		return make([]*string, len(sections)), errs
	}
	return repo.Render(ctx, from, to, sections, o)
}

func diffOptions(q url.Values) (DiffOptions, error) {
	algorithm, err := diffAlgorithm(q.Get("algo"))
	if err != nil {
		return DiffOptions{}, err
	}
	o := DiffOptions{Context: 3, IgnoreSpace: q.Get("ws") == "1", IgnoreComments: q.Get("nocom") == "1", Algorithm: algorithm}
	if c := q.Get("context"); c != "" {
		n, err := strconv.Atoi(c)
		if err != nil || n < 0 || n > 10000 {
			return DiffOptions{}, fmt.Errorf("invalid context %q", c)
		}
		o.Context = n
	}
	return o, nil
}

// diffAlgorithm checks the line diff algorithm a diff is asked in. Myers,
// git's default, goes as "", so the diff git is asked for is the one it
// makes when told nothing.
func diffAlgorithm(name string) (string, error) {
	if name == "" || name == "myers" {
		return "", nil
	}
	if !DiffAlgorithms[name] {
		return "", fmt.Errorf("unknown diff algorithm %q", name)
	}
	return name, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	// Diffs are full of < > &: escaping them for HTML would only bloat the JSON.
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		log.Printf("write response: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}
