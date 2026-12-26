// Package tracker keeps every revision of the tracked pull requests, the
// state saved about them, and the drafts and reviews written on them.
package tracker

import (
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// Revision kinds: how the branch got to a revision from the one before it.
const (
	KindInitial   = "initial"
	KindPush      = "push"       // new commits on top of the previous revision
	KindForcePush = "force-push" // history rewritten: rebase, amend, squash...
)

var (

	// deviceRe matches the names Windows keeps for devices, which Git for
	// Windows refuses anywhere in a path, extension or not.
	deviceRe = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[0-9])(\.|$)`)
)

// PR is a tracked pull request with every revision its branch went through.
type PR struct {
	github.PRRef
	Title     string         `json:"title"`
	URL       string         `json:"url"`
	State     string         `json:"state"`
	Draft     bool           `json:"draft"`
	Author    string         `json:"author"`
	Labels    []github.Label `json:"labels"`
	CI        string         `json:"ci,omitempty"`
	BaseRef   string         `json:"baseRef"`
	HeadRef   string         `json:"headRef"`
	BaseOID   string         `json:"baseOid,omitempty"` // the base branch at the latest push, as the last rebuild pinned it
	Revisions []Revision     `json:"revisions"`
	// ReviewDecision and Mergeable are as PRSummary has them.
	ReviewDecision string `json:"reviewDecision,omitempty"`
	Mergeable      string `json:"mergeable,omitempty"`
	// ForcePushes is how many head force pushes GitHub listed at the last rebuild.
	ForcePushes int       `json:"forcePushes"`
	Reviewed    string    `json:"reviewed,omitempty"` // head SHA the user last marked as reviewed
	Seen        Seen      `json:"seen,omitzero"`      // the branch when the user last opened the pull request
	Snooze      Snooze    `json:"snooze,omitzero"`    // keeps it out of the inbox until its next push, a date or a state
	SyncedAt    time.Time `json:"syncedAt"`
	SyncError   string    `json:"syncError,omitempty"`
	// Pushes are the force pushes of the head and BasePushes those of the base
	// branch, oldest first, kept so that a sync only asks GitHub for newer ones.
	Pushes     []github.ForcePush `json:"pushes,omitempty"`
	BasePushes []github.ForcePush `json:"basePushes,omitempty"`
	// SinceReview is the review effort of what changed since Reviewed. It
	// holds only while Reviewed and the head are the ones it names.
	SinceReview SinceReview `json:"sinceReview,omitzero"`
	// Viewed maps the paths the user marked viewed to the blobs each had on
	// the right side of the diffs they were marked in: a file shows as viewed
	// wherever it has one of them, so a push that changes it clears the mark.
	// Only a diff that shows the whole of the file's changes, as GitHub's
	// does, marks it here: see wholeFrom.
	Viewed map[string][]string `json:"viewed,omitempty"`
	// RangeViewed maps the paths marked viewed in the other diffs to their
	// blobs there, as "left..right": such a file shows as viewed only in a
	// diff between the same blobs, and GitHub is not told.
	RangeViewed map[string][]string `json:"rangeViewed,omitempty"`
	// ViewedCommits are the commits the user marked viewed while stepping
	// through the commits of a range of pushes, one by one. A commit is
	// marked by its sha, so a rebase that rewrites it clears the mark.
	ViewedCommits []string `json:"viewedCommits,omitempty"`
	// DescViewed is the title and description as they were when the user
	// marked the description Viewed: it folds until they change.
	DescViewed DescViewed `json:"descViewed,omitzero"`
	// NodeID is the pull request's GitHub node id, set by the first read of
	// its Viewed marks from GitHub. From then on, at the blobs of its diff
	// there, GitHub's marks are the ones that hold, and a mark goes to GitHub.
	NodeID string `json:"nodeId,omitempty"`
	// Review is the review the user is writing, kept until it is posted to GitHub.
	Review Review `json:"review,omitzero"`
	// CodeOwners are the code owners of the files of its whole diff, as
	// CODEOWNERS names them, when the page of the pull request last read
	// them: the list names them first among the reviewers it waits for.
	CodeOwners []string `json:"codeOwners,omitempty"`
}

// Review is a review of a pull request being written: its own text and its
// comments, posted to GitHub together.
type Review struct {
	Body   string  `json:"body,omitempty"`
	Drafts []Draft `json:"drafts,omitempty"`
}

// Draft is a comment of the review being written: on a line, on a file, or a
// reply to a thread.
type Draft struct {
	ID string `json:"id"` // random hex the server made
	// Path is the file's path at the head, for a comment on a line or a
	// file, and the thread's path, to group them, for a reply.
	Path string `json:"path,omitempty"`
	Line int    `json:"line,omitempty"` // a comment on a line only
	// StartLine is the first line of a comment on a range of lines, which
	// ends at Line on the same side; none for a comment on one line.
	StartLine int `json:"startLine,omitempty"`
	// Side is LEFT for a removed line, numbered in the merge base, or RIGHT,
	// and Blob is the blob the line is counted in: the head's on the right,
	// the merge base's on the left.
	Side   string    `json:"side,omitempty"`
	Blob   string    `json:"blob,omitempty"`
	Thread string    `json:"thread,omitempty"` // a reply: the GitHub node id of its thread
	Body   string    `json:"body"`
	At     time.Time `json:"at"`
	// Changed is set when a push changed or deleted the lines the draft is
	// on: see movedDrafts.
	Changed *LineChange `json:"changed,omitempty"`
}

// Seen is the head the branch had, as the pair moved compares, when the user
// last opened the pull request.
type Seen struct {
	Head        string    `json:"head"`
	ForcePushes int       `json:"forcePushes"`
	At          time.Time `json:"at"`
}

// Revision is one state of the pull request branch, like a Reviewable revision.
type Revision struct {
	N       int          `json:"n"`
	SHA     string       `json:"sha"`
	Base    string       `json:"base,omitempty"` // merge base with the base branch
	Kind    string       `json:"kind"`
	Actor   string       `json:"actor,omitempty"`
	At      time.Time    `json:"at"`
	Rebased bool         `json:"rebased,omitempty"` // base differs from the previous revision's
	Missing bool         `json:"missing,omitempty"` // GitHub no longer has the commit
	Commits []git.Commit `json:"commits"`
	git.Stat
	Effort Effort `json:"effort,omitzero"` // against Base; none when built before dejadiff estimated effort
}

func (p PR) Revision(arg string) (Revision, error) {
	n, err := strconv.Atoi(arg)
	if err != nil {
		return Revision{}, fmt.Errorf("invalid revision %q", arg)
	}
	for _, r := range p.Revisions {
		if r.N != n {
			continue
		}
		if r.Missing {
			return Revision{}, fmt.Errorf("r%d is no longer available on GitHub", n)
		}
		return r, nil
	}
	return Revision{}, fmt.Errorf("r%d does not exist", n)
}

// Head is the commit the branch pointed to at the last sync.
func (p PR) Head() string {
	if len(p.Revisions) == 0 {
		return ""
	}
	return p.Revisions[len(p.Revisions)-1].SHA
}

// syncedSince tells whether a sync stored the pull request with what it asked
// GitHub after asked, while the caller waited for the lock. A sync time
// ahead of the clock, which went back since, is not one of those.
func (p PR) syncedSince(asked time.Time) bool {
	return p.SyncedAt.After(asked) && p.SyncedAt.Before(time.Now())
}

// Unestimated tells whether the latest revision whose commit was there to
// build from has no review effort estimate: it was built before dejadiff
// estimated effort. The list shows that one's.
func (p PR) Unestimated() bool {
	i := LatestBuilt(p.Revisions)
	return i >= 0 && p.Revisions[i].Effort.Level == ""
}

// OwnersBase is where the code owners of the pull request's files come from:
// the base branch at the latest push, when GitHub read its CODEOWNERS to ask
// them for reviews, or for a pull request built before dejadiff kept that,
// the base of its latest revision. None before its first build.
func (p PR) OwnersBase() string {
	if p.BaseOID != "" {
		return p.BaseOID
	}
	if i := LatestBuilt(p.Revisions); i >= 0 {
		return p.Revisions[i].Base
	}
	return ""
}

// LatestBuilt is the index of the latest revision that is not missing, or -1.
func LatestBuilt(revs []Revision) int {
	for i := len(revs) - 1; i >= 0; i-- {
		if !revs[i].Missing {
			return i
		}
	}
	return -1
}

// moved tells whether the pull request got new revisions since the last
// rebuild, or another base branch, which its revisions are counted from.
// Comparing the head alone misses force pushes that came back to the same
// commit, so the number of force pushes counts too.
func (p PR) moved(head string, forcePushes int, baseRef string) bool {
	return p.Head() != head || p.ForcePushes != forcePushes || p.retargeted(baseRef)
}

// retargeted tells whether baseRef is another base branch than the one the
// revisions were built on: BaseRef changes only with them.
func (p PR) retargeted(baseRef string) bool { return p.BaseRef != baseRef }

// Snooze keeps a pull request out of the inbox, the bell and the
// notifications while its branch is still at Head, the head it was snoozed
// at, and, when set, until Until, or until On holds: "checks" once the
// checks of the head pass, "approved" once the reviews approve it.
type Snooze struct {
	Head  string    `json:"head"`
	Until time.Time `json:"until,omitzero"`
	On    string    `json:"on,omitempty"`
}

// Asleep tells whether the pull request, as sum lists it last, is snoozed at
// now: it wakes on a new revision, whatever the snooze, or once Until passes
// or the state On waits for holds.
func (p PR) Asleep(sum github.PRSummary, now time.Time) bool {
	z := p.Snooze
	switch {
	case z.Head == "" || z.Head != sum.HeadOID:
		return false
	case z.On == "checks":
		return sum.CI != "SUCCESS"
	case z.On == "approved":
		return sum.ReviewDecision != "APPROVED"
	}
	return z.Until.IsZero() || now.Before(z.Until)
}

// UpdatedSinceSeen tells whether the branch got pushed to since the user last
// opened the pull request; never opened is not updated.
func (p PR) UpdatedSinceSeen(head string, forcePushes int) bool {
	return p.Seen.Head != "" && (p.Seen.Head != head || p.Seen.ForcePushes != forcePushes)
}

// MarkViewed marks path viewed at blob in a diff whose left side is from,
// where the file has oldBlob, or clears what shows it viewed there. It
// changes copies: the store's readers share the maps and slices they got.
func (p *PR) MarkViewed(path, oldBlob, blob, from string, on bool) {
	viewed, ranges := marks(p.Viewed), marks(p.RangeViewed)
	pair := oldBlob + ".." + blob
	switch {
	case !on:
		toggle(viewed, path, blob, false)
		toggle(ranges, path, pair, false)
	case p.WholeFrom(from):
		toggle(viewed, path, blob, true)
	default:
		toggle(ranges, path, pair, true)
	}
	p.Viewed, p.RangeViewed = viewed, ranges
}

// MarkCommitViewed marks commit sha viewed, or clears its mark, in a copy of
// the slice: the store's readers share the one they got.
func (p *PR) MarkCommitViewed(sha string, on bool) {
	shas := slices.DeleteFunc(slices.Clone(p.ViewedCommits), func(s string) bool { return s == sha })
	if on {
		shas = append(shas, sha)
	}
	if len(shas) == 0 {
		shas = nil
	}
	p.ViewedCommits = shas
}

// WholeFrom tells whether a diff whose left side is from shows the whole
// of each file's changes up to its right side, as GitHub's diff does: from
// the base ("base", or the merge base of a revision, the parent of its
// first commit), or from the revision marked reviewed, which the user said
// they went through.
func (p PR) WholeFrom(from string) bool {
	return from == "base" || from != "" &&
		(from == p.Reviewed || slices.ContainsFunc(p.Revisions, func(r Revision) bool { return r.Base == from }))
}

// takeViewed takes GitHub's Viewed marks, states by path, for the files at
// blobs, their blobs in the pull request's diff on GitHub: a file GitHub
// has as viewed gets marked at its blob there, any other cleared there.
func (p *PR) takeViewed(states, blobs map[string]string) {
	viewed := marks(p.Viewed)
	for path, state := range states {
		if blob := blobs[path]; blob != "" {
			toggle(viewed, path, blob, state == "VIEWED")
		}
	}
	p.Viewed = viewed
}

// marks is a copy of m to change.
func marks(m map[string][]string) map[string][]string {
	if m == nil {
		return map[string][]string{}
	}
	return maps.Clone(m)
}

// toggle adds v to the values of key in m, or takes it out, in a copy of
// the slice m had.
func toggle(m map[string][]string, key, v string, on bool) {
	vs := slices.DeleteFunc(slices.Clone(m[key]), func(x string) bool { return x == v })
	if on {
		vs = append(vs, v)
	}
	if len(vs) == 0 {
		delete(m, key)
	} else {
		m[key] = vs
	}
}

func (p *PR) setInfo(info github.PRInfo) {
	p.Title, p.URL, p.State, p.Draft, p.Author = info.Title, info.URL, info.State, info.Draft, info.Author
	p.Labels, p.CI = info.Labels, info.CI
	p.ReviewDecision, p.Mergeable = info.ReviewDecision, info.Mergeable
	p.BaseRef, p.HeadRef = info.BaseRef, info.HeadRef
	p.Pushes, p.BasePushes = info.ForcePushes, info.BasePushes
}

// setSummary takes what a listing shows of the pull request.
func (p *PR) setSummary(s github.PRSummary) {
	p.Title, p.URL, p.State, p.Draft, p.Author = s.Title, s.URL, s.State, s.Draft, s.Author
	p.Labels, p.CI = s.Labels, s.CI
	p.ReviewDecision, p.Mergeable = s.ReviewDecision, s.Mergeable
	p.BaseRef, p.HeadRef = s.BaseRef, s.HeadRef
}

// Summary is the row a listing would show of the pull request, as the last
// sync left it. Only a listing tells when it was last updated, which its last
// push stands for here, and whether its branch is a fork's or the default one.
func (p PR) Summary() github.PRSummary {
	s := github.PRSummary{
		Number: p.Number, Title: p.Title, URL: p.URL, State: p.State, Draft: p.Draft, Author: p.Author,
		Labels: p.Labels, CI: p.CI, ReviewDecision: p.ReviewDecision, Mergeable: p.Mergeable, BaseRef: p.BaseRef, HeadRef: p.HeadRef, HeadOID: p.Head(), ForcePushes: p.ForcePushes,
	}
	// A revision GitHub had dropped has no time unless a force push left it.
	for _, r := range slices.Backward(p.Revisions) {
		if !r.At.IsZero() {
			s.UpdatedAt = r.At
			break
		}
	}
	return s
}

// timelineSince is where a sync asks GitHub for force pushes from: a second
// before the newest known one, which GitHub then lists again, so that a push
// in that same second is not missed. Zero asks for all of them.
func (p PR) timelineSince() time.Time {
	var newest time.Time
	for _, fp := range slices.Concat(p.Pushes, p.BasePushes) {
		if fp.At.After(newest) {
			newest = fp.At
		}
	}
	if newest.IsZero() {
		return newest
	}
	return newest.Add(-time.Second)
}

// mergePushes adds the force pushes GitHub listed to the known ones, oldest
// first. GitHub lists the newest known one again, maybe without a commit it
// dropped since: the known one keeps it. A full listing, which a forced sync
// asks for, replaces the known ones instead; they only fill in such commits.
func mergePushes(known, listed []github.ForcePush, full bool) []github.ForcePush {
	if full {
		merged := slices.Clone(listed)
		for i, p := range merged {
			if k := slices.IndexFunc(known, p.SameEvent); k >= 0 {
				merged[i] = known[k]
			}
		}
		return merged
	}
	merged := slices.Clone(known)
	for _, p := range listed {
		if !slices.ContainsFunc(known, p.SameEvent) {
			merged = append(merged, p)
		}
	}
	slices.SortStableFunc(merged, func(a, b github.ForcePush) int { return a.At.Compare(b.At) })
	return merged
}

func (p PR) HasRevision(sha string) bool {
	for _, r := range p.Revisions {
		if r.SHA == sha && !r.Missing {
			return true
		}
	}
	return false
}

// reviewMark is the revision the reviewed mark goes to, from marked, given
// review, the commit of the user's latest review on GitHub that approved or
// requested changes: review when it is a revision after marked, else marked.
// A later revision marked by hand keeps its mark.
func reviewMark(revs []Revision, marked, review string) string {
	last := func(sha string, missing bool) int {
		for i, r := range slices.Backward(revs) {
			if r.SHA == sha && (missing || !r.Missing) {
				return i
			}
		}
		return -1
	}
	if last(review, false) > last(marked, true) {
		return review
	}
	return marked
}

// takesReview tells whether review, as reviewMark has it, moves the mark.
func (p PR) takesReview(review string) bool {
	return reviewMark(p.Revisions, p.Reviewed, review) != p.Reviewed
}

func (p PR) HasCommit(sha string) bool {
	for _, r := range p.Revisions {
		for _, c := range r.Commits {
			if c.SHA == sha {
				return true
			}
		}
	}
	return false
}

// PageSize is how many open pull requests a page of the list shows.
const PageSize = 25

const (
	// listFresh is how long a listing of open pull requests stands without
	// asking GitHub: long enough for the pages and filters of a list.
	listFresh = 15 * time.Second
	// listOverlap is how much earlier than the last update it saw a listing
	// asks GitHub for updates from, in case GitHub shows one late.
	listOverlap = time.Minute
)

// Tracker syncs pull requests from GitHub into the store and the git mirrors.
type Tracker struct {
	GH       *github.GitHub
	Store    *Store
	ReposDir string
	gitEnv   []string
	SyncMu   sync.Mutex // one sync at a time keeps concurrent fetches off the same mirror; GitHub is asked outside it
	listMu   sync.Mutex
	Lists    map[github.RepoRef]OpenList // the latest listing of each repository
	// listsPath is the file the listings are kept in across restarts, none
	// when empty; saveMu keeps one write of it at a time, each of the
	// listings as they were when it began.
	listsPath string
	saveMu    sync.Mutex
	// unwatches counts the Unwatch calls of each repository: a sync that
	// asked GitHub before one leaves that repository's pull requests out.
	unwatchMu sync.Mutex
	unwatches map[github.RepoRef]uint64
	Posting   sync.Map // the keys of the pull requests whose review is being posted
}

// OpenList is a listing of the open pull requests of a repository.
type OpenList struct {
	PRs  []github.PRSummary // most recently updated first
	At   time.Time          // when GitHub was asked
	upTo time.Time          // the last update GitHub showed
	// Expired is when a sync stored pull requests newer than the listing:
	// one asked before stands no longer, even if GitHub answered later.
	Expired time.Time
}

// savedList is a listing as listsPath keeps it.
type savedList struct {
	PRs  []github.PRSummary `json:"prs"`
	At   time.Time          `json:"at"`
	UpTo time.Time          `json:"upTo"`
}

// NewTracker makes a tracker that starts from the listings kept in
// listsPath: a page draws the latest one at once after a restart, and the
// next listing asks GitHub only for the pull requests updated since. A file
// that does not parse is left for the next listing to write over.
func NewTracker(gh *github.GitHub, store *Store, reposDir, listsPath string, gitEnv []string) *Tracker {
	t := &Tracker{GH: gh, Store: store, ReposDir: reposDir, gitEnv: gitEnv, listsPath: listsPath, Lists: map[github.RepoRef]OpenList{}}
	var saved map[string]savedList
	if err := readJSONFile(listsPath, &saved); err != nil {
		log.Printf("listings: %v", err)
	}
	for key, l := range saved {
		if owner, repo, ok := strings.Cut(key, "/"); ok && !l.At.IsZero() {
			t.Lists[github.RepoRef{Owner: owner, Repo: repo}] = OpenList{PRs: l.PRs, At: l.At, upTo: l.UpTo}
		}
	}
	return t
}

// saveLists writes the latest listing of every repository to listsPath.
func (t *Tracker) saveLists() {
	if t.listsPath == "" {
		return
	}
	t.saveMu.Lock()
	defer t.saveMu.Unlock()
	t.listMu.Lock()
	saved := make(map[string]savedList, len(t.Lists))
	for r, l := range t.Lists {
		if !l.At.IsZero() {
			saved[r.Owner+"/"+r.Repo] = savedList{PRs: l.PRs, At: l.At, UpTo: l.upTo}
		}
	}
	t.listMu.Unlock()
	if err := writeJSONFile(t.listsPath, saved); err != nil {
		log.Printf("save listings: %v", err)
	}
}

func (t *Tracker) Repo(ctx context.Context, ref github.PRRef) (*git.Repo, error) {
	dir := t.MirrorDir(github.RepoRef{Owner: ref.Owner, Repo: ref.Repo})
	return git.OpenRepo(ctx, dir, fmt.Sprintf("https://github.com/%s/%s.git", ref.Owner, ref.Repo), t.gitEnv)
}

// MirrorDir is the directory of the bare mirror of a repository, absolute
// when it can be made so: the checkout command the page copies fetches from it.
func (t *Tracker) MirrorDir(r github.RepoRef) string {
	dir := filepath.Join(t.ReposDir, pathSegment(r.Owner), pathSegment(r.Repo+".git"))
	if abs, err := filepath.Abs(dir); err == nil {
		return abs
	}
	return dir
}

// pathSegment is a name as a directory of the mirrors: a name Windows keeps
// for a device, like the con organization, gets an "@" in front, which
// nameRe never lets a name start with, on every system, so that the mirrors
// can move between them.
func pathSegment(name string) string {
	if deviceRe.MatchString(name) {
		return "@" + name
	}
	return name
}

// ErrMovedOnGitHub fails a Viewed mark that GitHub put at a head dejadiff
// has not synced yet, on a version of the file the user did not see.
var ErrMovedOnGitHub = errors.New("the pull request was pushed to since dejadiff synced it: sync it and mark the file again")

// errRemoved fails a sync whose pull request got removed, or its repository
// unwatched, while it asked GitHub: storing it would track it again.
var errRemoved = errors.New("stopped tracking it while it synced")

// ask is what a sync knew when it asked GitHub, outside the sync lock.
type ask struct {
	at        time.Time
	unwatches uint64       // Unwatch calls of the repository so far, counted before anything else was read
	tracked   map[int]bool // the pull requests asked for that were tracked
}

// Sync refreshes one pull request, starting to track it if needed. Its
// revisions are rebuilt when GitHub has new ones, or always with force.
func (t *Tracker) Sync(ctx context.Context, ref github.PRRef, force bool) (PR, error) {
	// GitHub is asked before taking the lock, which a sync in progress may
	// hold for seconds.
	info, a, err := t.pullRequest(ctx, ref, force)
	if err != nil {
		t.recordError(ref, err)
		return PR{}, err
	}
	t.SyncMu.Lock()
	defer t.SyncMu.Unlock()
	if old, ok := t.Store.Get(ref.Key()); ok && force && old.syncedSince(a.at) {
		// What another sync stored meanwhile is newer than info, which
		// would be skipped: a rebuild asks again, now that nothing else syncs.
		if info, a, err = t.pullRequest(ctx, ref, force); err != nil {
			t.recordError(ref, err)
			return PR{}, err
		}
	}
	prs, errs := t.syncInfos(ctx, ref.Owner, ref.Repo, []github.PRInfo{info}, a, force)
	if err := errs[ref.Number]; err != nil {
		return PR{}, err
	}
	return prs[0], nil
}

// pullRequest asks GitHub for a pull request with the force pushes since the
// known ones, or all of them with force.
func (t *Tracker) pullRequest(ctx context.Context, ref github.PRRef, force bool) (github.PRInfo, ask, error) {
	unwatches := t.unwatchCount(ref.Owner, ref.Repo)
	old, tracked := t.Store.Get(ref.Key())
	since := old.timelineSince()
	if force {
		since = time.Time{}
	}
	a := ask{at: time.Now(), unwatches: unwatches, tracked: map[int]bool{ref.Number: tracked}}
	info, err := t.GH.PullRequest(ctx, ref, since)
	return info, a, err
}

// SyncNumbers brings pull requests of one repository up to date with one
// GitHub query and one fetch. Only those that got new revisions since the
// last sync are rebuilt; the others just refresh their metadata.
func (t *Tracker) SyncNumbers(ctx context.Context, owner, repo string, numbers []int) ([]PR, map[int]error) {
	infos, a, errs := t.pullRequests(ctx, owner, repo, numbers)
	t.SyncMu.Lock()
	defer t.SyncMu.Unlock()
	prs, syncErrs := t.syncInfos(ctx, owner, repo, infos, a, false)
	maps.Copy(errs, syncErrs)
	return prs, errs
}

// pullRequests asks GitHub for pull requests of one repository, each with the
// force pushes since the known ones. It returns the errors of the numbers it
// could not get.
func (t *Tracker) pullRequests(ctx context.Context, owner, repo string, numbers []int) ([]github.PRInfo, ask, map[int]error) {
	numbers = slices.Compact(slices.Sorted(slices.Values(numbers)))
	errs := map[int]error{}
	since := map[int]time.Time{}
	a := ask{unwatches: t.unwatchCount(owner, repo), tracked: map[int]bool{}}
	for _, n := range numbers {
		if pr, ok := t.Store.Get(github.PRRef{Owner: owner, Repo: repo, Number: n}.Key()); ok {
			since[n] = pr.timelineSince()
			a.tracked[n] = true
		}
	}
	a.at = time.Now()
	infos, err := t.GH.PullRequests(ctx, owner, repo, numbers, since)
	if err != nil {
		for _, n := range numbers {
			errs[n] = err
			t.recordError(github.PRRef{Owner: owner, Repo: repo, Number: n}, err)
		}
		return nil, a, errs
	}
	var found []github.PRInfo
	for _, n := range numbers {
		if info, ok := infos[n]; ok {
			found = append(found, info)
		} else {
			errs[n] = fmt.Errorf("pull request %s not found", github.PRRef{Owner: owner, Repo: repo, Number: n}.Key())
		}
	}
	return found, a, errs
}

// syncInfos stores pull requests of one repository, all in one write. Their
// infos hold the force pushes GitHub listed since the known ones, or all of
// them with force, when a was asked. One removed since, or of a repository
// unwatched since, stays out. One a sync stored since keeps what that sync
// stored: its data is newer. One without new revisions keeps the ones it has
// unless force is set, or its latest has no review effort estimate yet.
func (t *Tracker) syncInfos(ctx context.Context, owner, repo string, infos []github.PRInfo, a ask, force bool) ([]PR, map[int]error) {
	errs := map[int]error{}
	fail := func(n int, err error) {
		errs[n] = err
		t.recordError(github.PRRef{Owner: owner, Repo: repo, Number: n}, err)
	}
	newer := map[string]PR{}
	updates := map[string]func(*PR){}
	var stale []github.PRInfo
	// Removing the last tracked pull request also leaves a repository
	// unwatched; only Stop watching means its other pull requests stay out.
	unwatched := a.unwatches != t.unwatchCount(owner, repo) && !t.watched(owner, repo)
	for _, info := range infos {
		key := github.PRRef{Owner: owner, Repo: repo, Number: info.Number}.Key()
		old, ok := t.Store.Get(key)
		if !ok && (a.tracked[info.Number] || unwatched) {
			errs[info.Number] = errRemoved
			continue
		}
		if ok && old.syncedSince(a.at) {
			newer[key] = old
			continue
		}
		info.ForcePushes = mergePushes(old.Pushes, info.ForcePushes, force)
		info.BasePushes = mergePushes(old.BasePushes, info.BasePushes, force)
		// A review on GitHub that moves the mark needs the mirror too, to
		// estimate what changed since.
		if force || !ok || old.moved(info.HeadOID, len(info.ForcePushes), info.BaseRef) || old.Unestimated() || old.takesReview(info.Review) {
			stale = append(stale, info)
			continue
		}
		updates[key] = func(p *PR) { p.setInfo(info) }
	}
	if len(stale) > 0 {
		maps.Copy(updates, t.rebuild(ctx, owner, repo, stale, force, fail))
	}
	for key, update := range updates {
		updates[key] = func(p *PR) {
			update(p)
			p.SyncedAt, p.SyncError = a.at, ""
		}
	}
	stored, err := t.Store.UpsertAll(updates)
	if err == nil {
		t.listSynced(owner, repo, stored)
	}
	var prs []PR
	for _, info := range infos {
		key := github.PRRef{Owner: owner, Repo: repo, Number: info.Number}.Key()
		if pr, ok := newer[key]; ok {
			prs = append(prs, pr)
			continue
		}
		pr, ok := stored[key]
		switch {
		case err != nil && ok:
			fail(info.Number, err)
		case ok:
			prs = append(prs, pr)
		}
	}
	return prs, errs
}

// rebuild fetches the commits of pull requests that got new revisions and
// computes their revisions. Unless forced, the revisions computed before
// that still hold are kept, and only new commits are fetched. It returns how
// to store each pull request it could build and reports the others to fail.
func (t *Tracker) rebuild(ctx context.Context, owner, repo string, stale []github.PRInfo, force bool, fail func(int, error)) map[string]func(*PR) {
	mirror, err := t.Repo(ctx, github.PRRef{Owner: owner, Repo: repo})
	if err != nil {
		for _, info := range stale {
			fail(info.Number, err)
		}
		return nil
	}
	// job is a pull request to rebuild: the heads its branch went through,
	// the revisions of the first ones it keeps and the commits it needs.
	type job struct {
		info  github.PRInfo
		seeds []revSeed
		known []Revision
		older []string
	}
	jobs := make([]job, len(stale))
	for i, info := range stale {
		j := job{info: info, seeds: headSequence(info.ForcePushes, info.HeadOID)}
		tips := github.BaseTips(info.BasePushes)
		old, ok := t.Store.Get(github.PRRef{Owner: owner, Repo: repo, Number: info.Number}.Key())
		if ok {
			j.seeds = withSynced(j.seeds, old.Revisions)
		}
		if ok && !force && !old.retargeted(info.BaseRef) {
			j.known = reusable(old.Revisions, j.seeds)
			// A base tip seen before is pinned already, or gone from GitHub.
			seen := github.BaseTips(old.BasePushes)
			tips = slices.DeleteFunc(tips, func(sha string) bool { return slices.Contains(seen, sha) })
		}
		j.older = tips
		for _, s := range j.seeds[len(j.known):] {
			j.older = append(j.older, s.SHA)
		}
		if info.Review != "" && !slices.ContainsFunc(j.seeds, func(s revSeed) bool { return s.SHA == info.Review }) {
			j.older = append(j.older, info.Review)
		}
		jobs[i] = j
	}
	// Bases and heads exist on GitHub, older revisions and base tips may be
	// gone already. Fetch them all in one go, and apart only when that
	// fails: heads one pull request at a time to single out the one that
	// fails, then what is left of the older commits.
	var heads, older []string
	for _, j := range jobs {
		heads = append(heads, j.info.BaseOID, j.info.HeadOID)
		older = append(older, j.older...)
	}
	if mirror.Fetch(ctx, slices.Concat(heads, older)...) != nil {
		if mirror.Fetch(ctx, heads...) != nil {
			var fetched []job
			older = nil
			for _, j := range jobs {
				if err := mirror.Fetch(ctx, j.info.BaseOID, j.info.HeadOID); err != nil {
					fail(j.info.Number, err)
					continue
				}
				fetched = append(fetched, j)
				older = append(older, j.older...)
			}
			jobs = fetched
		}
		if _, err := mirror.FetchAvailable(ctx, older); err != nil {
			for _, j := range jobs {
				fail(j.info.Number, err)
			}
			return nil
		}
	}
	// What the mirror lacks now is gone from GitHub: commits it refused just
	// now, and those it no longer had before.
	var wanted []string
	for _, j := range jobs {
		wanted = append(wanted, github.BaseTips(j.info.BasePushes)...)
		for _, s := range j.seeds {
			wanted = append(wanted, s.SHA)
		}
		if j.info.Review != "" {
			wanted = append(wanted, j.info.Review)
		}
	}
	missing := map[string]bool{}
	for _, sha := range mirror.Absent(ctx, wanted) {
		missing[sha] = true
	}
	updates := map[string]func(*PR){}
	for _, j := range jobs {
		seeds, err := withReview(ctx, mirror, j.seeds, j.info.Review, missing)
		if err != nil {
			fail(j.info.Number, err)
			continue
		}
		if len(seeds) > len(j.seeds) {
			j.seeds, j.known = seeds, reusable(j.known, seeds)
		}
		update, err := t.build(ctx, mirror, owner, repo, j.info, j.seeds, j.known, missing)
		if err != nil {
			fail(j.info.Number, err)
			continue
		}
		updates[github.PRRef{Owner: owner, Repo: repo, Number: j.info.Number}.Key()] = update
	}
	return updates
}

// build pins the commits of a pull request and computes its revisions after
// the known ones. It returns how to store them, keeping what the user set on
// the pull request.
func (t *Tracker) build(ctx context.Context, mirror *git.Repo, owner, repo string, info github.PRInfo, seeds []revSeed, known []Revision, missing map[string]bool) (func(*PR), error) {
	tips := github.BaseTips(info.BasePushes)
	shas := append([]string{info.BaseOID}, tips...)
	for _, s := range seeds {
		shas = append(shas, s.SHA)
	}
	var pinned []string
	for _, sha := range shas {
		if !missing[sha] {
			pinned = append(pinned, sha)
		}
	}
	if err := mirror.Pin(ctx, info.Number, pinned); err != nil {
		return nil, err
	}
	bases := []string{info.BaseOID}
	for _, sha := range tips {
		if !missing[sha] {
			bases = append(bases, sha)
		}
	}
	revs, err := buildRevisions(ctx, mirror, bases, seeds, known, missing)
	if err != nil {
		return nil, err
	}
	ref := github.PRRef{Owner: owner, Repo: repo, Number: info.Number}
	old, _ := t.Store.Get(ref.Key())
	reviewed := reviewMark(revs, old.Reviewed, info.Review)
	since, err := ReviewedSince(ctx, mirror, revs, reviewed)
	if err != nil {
		return nil, err
	}
	// Only a new head carries marks over: on the same head, a mark at the
	// blob it has there that is gone was cleared by the user.
	var carries []viewCarry
	if len(revs) > 0 && revs[len(revs)-1].SHA != old.Head() {
		if carries, err = carriedViews(ctx, mirror, revs, old.Viewed); err != nil {
			return nil, err
		}
	}
	// A new head takes the drafts on lines along to their lines there, and so
	// does another merge base, which the left side is counted in.
	var moves []draftMove
	if n := len(old.Revisions); len(revs) > 0 && (revs[len(revs)-1].SHA != old.Head() || n > 0 && revs[len(revs)-1].Base != old.Revisions[n-1].Base) {
		if moves, err = movedDrafts(ctx, mirror, old.Head(), revs, old.Review.Drafts, missing); err != nil {
			return nil, err
		}
	}
	return func(p *PR) {
		p.PRRef = ref
		p.setInfo(info)
		p.Revisions, p.ForcePushes, p.BaseOID = revs, len(info.ForcePushes), info.BaseOID
		p.Reviewed = reviewMark(revs, p.Reviewed, info.Review)
		// The estimate goes to the head stored here, from the revision marked
		// reviewed when old was read, which the user may have changed since.
		p.setSinceReview(reviewed, p.Head(), since)
		p.carryViewed(carries)
		p.moveDrafts(moves)
	}, nil
}

func (t *Tracker) recordError(ref github.PRRef, err error) {
	_, _ = t.Store.Update(ref.Key(), func(p *PR) { p.SyncError = err.Error() })
}

// SyncViewed reads the Viewed marks GitHub has on the pull request and takes
// them for the files at the blobs of its diff there. The first time, it
// first sends GitHub the marks dejadiff has there, so that neither loses
// one, and later the marks GitHub dismissed that a rebuild carried over.
// While GitHub has a head dejadiff has not synced, it changes nothing.
func (t *Tracker) SyncViewed(ctx context.Context, pr PR) (PR, error) {
	got, err := t.GH.ViewedFiles(ctx, pr.PRRef)
	if err != nil || got.Head != pr.Head() {
		return pr, err
	}
	blobs, err := t.diffBlobs(ctx, pr)
	if err != nil {
		return pr, err
	}
	// The first time, every mark dejadiff has at GitHub's blobs goes there.
	// After that only those GitHub dismissed, as it does when a push changes
	// a file, that a rebuild carried to the new blob since the push left the
	// file's patch alone: a mark cleared on GitHub reads UNVIEWED.
	var send []string
	for path, state := range got.States {
		if state != "VIEWED" && (pr.NodeID == "" || state == "DISMISSED") &&
			blobs[path] != "" && slices.Contains(pr.Viewed[path], blobs[path]) {
			send = append(send, path)
		}
	}
	slices.Sort(send)
	if len(send) > 0 {
		if err := t.markViewedAt(ctx, got.ID, got.Head, send); err != nil {
			return pr, err
		}
	}
	for _, path := range send {
		got.States[path] = "VIEWED"
	}
	return t.Store.Update(pr.Key(), func(p *PR) {
		if p.Head() == got.Head {
			p.NodeID = got.ID
			p.takeViewed(got.States, blobs)
		}
	})
}

// PushViewed tells GitHub that path is viewed, or no longer, when blob is
// the one it has in the pull request's diff there. Before the first read of
// the pull request's marks from GitHub it does nothing: that read sends them.
func (t *Tracker) PushViewed(ctx context.Context, pr PR, path, blob string, on bool) error {
	if pr.NodeID == "" {
		return nil
	}
	blobs, err := t.diffBlobs(ctx, pr)
	if err != nil || blobs[path] != blob {
		return err
	}
	if on {
		return t.markViewedAt(ctx, pr.NodeID, pr.Head(), []string{path})
	}
	_, err = t.GH.MarkViewed(ctx, pr.NodeID, []string{path}, false)
	return err
}

// markViewedAt marks paths viewed on GitHub, and unmarks them again when
// GitHub marked them at another head than head: it takes no head, it marks
// the files as its own head has them, which a push may have moved.
func (t *Tracker) markViewedAt(ctx context.Context, id, head string, paths []string) error {
	at, err := t.GH.MarkViewed(ctx, id, paths, true)
	if err != nil || at == head {
		return err
	}
	if _, err := t.GH.MarkViewed(ctx, id, paths, false); err != nil {
		return err
	}
	return ErrMovedOnGitHub
}

// diffBlobs are the blobs of the files of the pull request's diff as GitHub
// shows it, from the merge base of its head, by path: none before the head
// is built.
func (t *Tracker) diffBlobs(ctx context.Context, pr PR) (map[string]string, error) {
	base, head, ok := pr.LatestDiff()
	if !ok {
		return nil, nil
	}
	repo, err := t.Repo(ctx, pr.PRRef)
	if err != nil {
		return nil, err
	}
	return repo.Blobs(ctx, base, head)
}

// LatestDiff is the pull request's diff as GitHub shows it: from the merge
// base of its head to its head. ok is false before the head is built.
func (p PR) LatestDiff() (base, head string, ok bool) {
	i := LatestBuilt(p.Revisions)
	if i < 0 || i != len(p.Revisions)-1 || p.Revisions[i].Base == "" {
		return "", "", false
	}
	return p.Revisions[i].Base, p.Revisions[i].SHA, true
}

// OpenPullRequests lists the open pull requests of a repository, most recently
// updated first. The poller and the pages share the latest listing: younger
// than listFresh it stands, unless a sync found one of its pull requests
// moved or no longer open, and after that GitHub is asked only for the pull
// requests updated since. With full, as every poll does, it lists them all
// again, which also sees labels renamed, recoloured or deleted: those update
// no pull request. The tracked pull requests it shows unmoved count as
// synced: a sync would only take the same metadata.
func (t *Tracker) OpenPullRequests(ctx context.Context, owner, repo string, full bool) ([]github.PRSummary, error) {
	r := github.RepoRef{Owner: owner, Repo: repo}
	t.listMu.Lock()
	last, ok := t.Lists[r]
	t.listMu.Unlock()
	if ok && !full && last.At.After(last.Expired) && time.Since(last.At) < listFresh {
		return last.PRs, nil
	}
	next := OpenList{At: time.Now()}
	var listed []github.PRSummary
	var err error
	if full || last.upTo.IsZero() {
		listed, err = t.GH.OpenPullRequests(ctx, owner, repo)
		next.PRs = listed
	} else {
		next.upTo = last.upTo
		listed, err = t.GH.UpdatedPullRequests(ctx, owner, repo, last.upTo.Add(-listOverlap))
		next.PRs = mergeOpen(last.PRs, listed)
	}
	if err != nil {
		return nil, err
	}
	for _, s := range listed {
		if s.UpdatedAt.After(next.upTo) {
			next.upTo = s.UpdatedAt
		}
	}
	t.listMu.Lock()
	cur, had := t.Lists[r]
	next.Expired = cur.Expired
	newer := !had || cur.At.Before(next.At)
	if newer {
		if t.Lists == nil {
			t.Lists = map[github.RepoRef]OpenList{}
		}
		t.Lists[r] = next
	}
	t.listMu.Unlock()
	if newer {
		t.saveLists()
	}

	checked := map[string]func(*PR){}
	for _, s := range next.PRs {
		checked[github.PRRef{Owner: owner, Repo: repo, Number: s.Number}.Key()] = func(p *PR) {
			if !p.moved(s.HeadOID, s.ForcePushes, s.BaseRef) && p.SyncedAt.Before(next.At) {
				p.setSummary(s)
				p.SyncedAt = next.At
			}
		}
	}
	if _, err := t.Store.UpdateAll(checked); err != nil {
		log.Printf("store %s/%s listing: %v", owner, repo, err)
	}
	return next.PRs, nil
}

// KnownOpen lists the open pull requests of a repository as dejadiff knows
// them, without asking GitHub, for a page to draw while it asks: the latest
// listing, however old, kept across restarts, or before the first one, the
// tracked pull requests last synced open, latest push first. listed is false
// for those, which tell no stack: their branches may be a fork's or the
// default one. ok is false when there is no listing and none is tracked open.
func (t *Tracker) KnownOpen(owner, repo string) (prs []github.PRSummary, listed, ok bool) {
	t.listMu.Lock()
	last := t.Lists[github.RepoRef{Owner: owner, Repo: repo}]
	t.listMu.Unlock()
	// A sync before the first listing leaves one that lists nothing.
	if !last.At.IsZero() {
		return last.PRs, true, true
	}
	for _, pr := range t.Store.List() {
		if pr.Owner == owner && pr.Repo == repo && pr.State == "OPEN" {
			prs = append(prs, pr.Summary())
		}
	}
	slices.SortStableFunc(prs, func(a, b github.PRSummary) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return prs, false, len(prs) > 0
}

// listSynced expires the listing of a repository when a sync stored one of the
// pull requests it shows at another head, with other force pushes or no
// longer open: the next listing asks GitHub again, and a listing asked before
// now does not stand when it ends. With no listing yet, the one GitHub may be
// asked for right now is expired too.
func (t *Tracker) listSynced(owner, repo string, stored map[string]PR) {
	if len(stored) == 0 {
		return
	}
	r := github.RepoRef{Owner: owner, Repo: repo}
	t.listMu.Lock()
	defer t.listMu.Unlock()
	l, ok := t.Lists[r]
	expire := !ok
	for _, s := range l.PRs {
		pr, ok := stored[github.PRRef{Owner: owner, Repo: repo, Number: s.Number}.Key()]
		if ok && (pr.State != "OPEN" || pr.moved(s.HeadOID, s.ForcePushes, s.BaseRef)) {
			expire = true
			break
		}
	}
	if !expire {
		return
	}
	l.Expired = time.Now()
	if t.Lists == nil {
		t.Lists = map[github.RepoRef]OpenList{}
	}
	t.Lists[r] = l
}

// mergeOpen brings a listing of open pull requests up to date with the pull
// requests updated since, in any state.
func mergeOpen(open, updated []github.PRSummary) []github.PRSummary {
	changed := map[int]bool{}
	var merged []github.PRSummary
	for _, s := range updated {
		changed[s.Number] = true
		if s.State == "OPEN" {
			merged = append(merged, s)
		}
	}
	for _, s := range open {
		if !changed[s.Number] {
			merged = append(merged, s)
		}
	}
	slices.SortStableFunc(merged, func(a, b github.PRSummary) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return merged
}

// Unwatch stops tracking a repository's pull requests. It waits for a sync in
// progress, which would otherwise track them again when it ends.
func (t *Tracker) Unwatch(r github.RepoRef) error {
	t.SyncMu.Lock()
	defer t.SyncMu.Unlock()
	err := t.Store.DeleteRepo(r)
	t.unwatchMu.Lock()
	if t.unwatches == nil {
		t.unwatches = map[github.RepoRef]uint64{}
	}
	t.unwatches[r]++
	t.unwatchMu.Unlock()
	return err
}

// unwatchCount is how many times the repository was unwatched.
func (t *Tracker) unwatchCount(owner, repo string) uint64 {
	t.unwatchMu.Lock()
	defer t.unwatchMu.Unlock()
	return t.unwatches[github.RepoRef{Owner: owner, Repo: repo}]
}

// Remove stops tracking a pull request. Like Unwatch, it waits for a sync in
// progress.
func (t *Tracker) Remove(ref github.PRRef) error {
	t.SyncMu.Lock()
	defer t.SyncMu.Unlock()
	return t.Store.Delete(ref.Key())
}

func (t *Tracker) watched(owner, repo string) bool {
	return slices.Contains(t.Store.Repos(), github.RepoRef{Owner: owner, Repo: repo})
}

// SyncRepo keeps a watched repository current in the background: the first
// page of open pull requests, every tracked one that got new revisions and
// the tracked ones that got closed. The other pages wait until someone opens
// them.
func (t *Tracker) SyncRepo(ctx context.Context, owner, repo string) error {
	// The repository may have been unwatched since the poll round started.
	if !t.watched(owner, repo) {
		return nil
	}
	// Asking GitHub needs no lock; the page syncs of the UI go on meanwhile,
	// with the listing they share until this full one replaces it.
	open, err := t.OpenPullRequests(ctx, owner, repo, true)
	if err != nil {
		return err
	}
	isOpen := map[int]bool{}
	var numbers []int
	for i, s := range open {
		isOpen[s.Number] = true
		pr, tracked := t.Store.Get(github.PRRef{Owner: owner, Repo: repo, Number: s.Number}.Key())
		if (!tracked && i < PageSize) || (tracked && (pr.moved(s.HeadOID, s.ForcePushes, s.BaseRef) || pr.takesReview(s.Review))) {
			numbers = append(numbers, s.Number)
		}
	}
	for _, pr := range t.Store.List() {
		if pr.Owner == owner && pr.Repo == repo && pr.State == "OPEN" && !isOpen[pr.Number] {
			numbers = append(numbers, pr.Number)
		}
	}
	if len(numbers) == 0 {
		return nil
	}
	infos, a, errs := t.pullRequests(ctx, owner, repo, numbers)
	t.SyncMu.Lock()
	defer t.SyncMu.Unlock()
	if !t.watched(owner, repo) {
		return nil
	}
	_, syncErrs := t.syncInfos(ctx, owner, repo, infos, a, false)
	maps.Copy(errs, syncErrs)
	for n, err := range errs {
		log.Printf("sync %s/%s#%d: %v", owner, repo, n, err)
	}
	return nil
}

// Poll keeps the tracked repositories current on a timer, starting right
// away, so force-pushed commits get pinned before GitHub garbage collects them.
func (t *Tracker) Poll(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		for _, r := range t.Store.Repos() {
			if err := t.SyncRepo(ctx, r.Owner, r.Repo); err != nil && ctx.Err() == nil {
				log.Printf("sync %s/%s: %v", r.Owner, r.Repo, err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// revSeed is a head the branch pointed to. Push is set when a force push
// produced it.
type revSeed struct {
	SHA  string
	Push *github.ForcePush
}

// headSequence turns the force pushes into the ordered list of heads the
// branch went through. Between a force push and the next one the author may
// have pushed new commits normally: then the next force push starts from a
// different head, which becomes a revision of its own.
func headSequence(pushes []github.ForcePush, head string) []revSeed {
	var seq []revSeed
	add := func(sha string, p *github.ForcePush) {
		if sha == "" || (len(seq) > 0 && seq[len(seq)-1].SHA == sha) {
			return
		}
		seq = append(seq, revSeed{SHA: sha, Push: p})
	}
	for i := range pushes {
		add(pushes[i].Before, nil)
		add(pushes[i].After, &pushes[i])
	}
	add(head, nil)
	return seq
}

// withSynced puts back among the heads of seeds the ones earlier syncs saw
// that GitHub's force pushes do not tell, in their place: a head pushed on
// normally since is no force push's Before, and the revision the user
// looked at or reviewed there would go. A revision of a force push GitHub
// no longer lists stays gone. The last head of seeds, GitHub's own, stays
// the last.
func withSynced(seeds []revSeed, old []Revision) []revSeed {
	out := make([]revSeed, 0, len(seeds)+len(old))
	add := func(s revSeed) {
		if len(out) == 0 || out[len(out)-1].SHA != s.SHA {
			out = append(out, s)
		}
	}
	next := 0 // the first seed not in out yet
	for i, r := range old {
		// A force push back to a head seen before is not that head: it came
		// after. Only the latest one may be of a force push that GitHub did
		// not list yet when it was synced.
		k := slices.IndexFunc(seeds[next:], r.builtFrom)
		if k < 0 && i == len(old)-1 {
			k = slices.IndexFunc(seeds[next:], func(s revSeed) bool { return s.SHA == r.SHA })
		}
		if k >= 0 {
			for _, s := range seeds[next : next+k+1] {
				add(s)
			}
			next += k + 1
			continue
		}
		// With every seed in, one that is in too is no head after GitHub's.
		if next == len(seeds) && slices.ContainsFunc(out, func(s revSeed) bool { return s.SHA == r.SHA }) {
			continue
		}
		if r.Actor == "" {
			add(revSeed{SHA: r.SHA})
		}
	}
	for _, s := range seeds[next:] {
		add(s)
	}
	if n := len(seeds); n > 0 {
		add(revSeed{SHA: seeds[n-1].SHA})
	}
	return out
}

// withReview puts review, the commit of the user's latest review on GitHub
// that approved or requested changes, among the heads of seeds when none is
// it: the branch was pushed on from there normally before a sync saw it.
// It goes before the first head it is an ancestor of. One GitHub no longer
// has, or no head has, stays out.
func withReview(ctx context.Context, repo *git.Repo, seeds []revSeed, review string, missing map[string]bool) ([]revSeed, error) {
	if review == "" || missing[review] || slices.ContainsFunc(seeds, func(s revSeed) bool { return s.SHA == review }) {
		return seeds, nil
	}
	for i, s := range seeds {
		if missing[s.SHA] {
			continue
		}
		ok, err := repo.IsAncestor(ctx, review, s.SHA)
		if err != nil {
			return nil, err
		}
		if ok {
			return slices.Concat(seeds[:i], []revSeed{{SHA: review}}, seeds[i:]), nil
		}
	}
	return seeds, nil
}

// reusable returns the revisions built before that still describe the first
// heads: what a revision holds depends only on its commit and on how the
// branch got there, not on what came after it.
func reusable(old []Revision, seeds []revSeed) []Revision {
	n := 0
	for n < len(old) && n < len(seeds) && old[n].builtFrom(seeds[n]) {
		n++
	}
	// With no new head the latest stays the latest, and one built before
	// dejadiff estimated effort is built again for its estimate.
	if n == len(seeds) {
		if i := LatestBuilt(old[:n]); i >= 0 && old[i].Effort.Level == "" {
			n = i
		}
	}
	return old[:n]
}

func (r Revision) builtFrom(s revSeed) bool {
	if s.Push == nil {
		return r.SHA == s.SHA && r.Actor == ""
	}
	return r.SHA == s.SHA && r.Kind == KindForcePush && r.Actor == s.Push.Actor && r.At.Equal(s.Push.At)
}

// buildRevisions describes each head. bases holds the current base tip first,
// then earlier tips of the base branch. known are revisions built before for
// the first heads, kept as they are.
func buildRevisions(ctx context.Context, repo *git.Repo, bases []string, seeds []revSeed, known []Revision, missing map[string]bool) ([]Revision, error) {
	revs := append(make([]Revision, 0, len(seeds)), known...)
	prev := -1 // index of the last available revision
	for i, r := range revs {
		if !r.Missing {
			prev = i
		}
	}
	for i := len(known); i < len(seeds); i++ {
		s := seeds[i]
		rev := Revision{N: i + 1, SHA: s.SHA, Kind: KindPush}
		switch {
		case s.Push != nil:
			rev.Kind, rev.Actor, rev.At = KindForcePush, s.Push.Actor, s.Push.At
		case i == 0:
			rev.Kind = KindInitial
		}
		if missing[s.SHA] {
			rev.Missing = true
			revs = append(revs, rev)
			continue
		}
		base, err := forkPoint(ctx, repo, s.SHA, bases)
		if err != nil {
			return nil, err
		}
		rev.Base = base
		if rev.Commits, err = repo.Log(ctx, base, s.SHA); err != nil {
			return nil, err
		}
		files, _, err := repo.ChangesMarked(ctx, base, s.SHA, git.DiffOptions{Unpaired: true})
		if err != nil {
			return nil, err
		}
		rev.Stat, rev.Effort = git.StatOf(files), EstimateEffort(files)
		if prev >= 0 {
			rev.Rebased = revs[prev].Base != base
			if rev.Kind == KindPush {
				ff, err := repo.IsAncestor(ctx, revs[prev].SHA, s.SHA)
				if err != nil {
					return nil, err
				}
				if !ff {
					rev.Kind = KindForcePush
				}
			}
		}
		if rev.At.IsZero() && len(rev.Commits) > 0 {
			rev.At = rev.Commits[len(rev.Commits)-1].Committed
		}
		revs = append(revs, rev)
		prev = len(revs) - 1
	}
	return revs, nil
}

// forkPoint finds where a revision left the base branch. A revision of a
// stacked pull request may have forked from a version of the base branch that
// was force pushed away since: the merge base with any of the known base tips
// finds it, where the current tip alone would reach back to the fork from the
// base's own base and count the parent pull request's commits as this one's.
func forkPoint(ctx context.Context, repo *git.Repo, sha string, bases []string) (string, error) {
	mb, err := repo.MergeBase(ctx, sha, bases...)
	if err != nil || mb != sha || len(bases) == 1 {
		return mb, err
	}
	// An old base tip contains the revision itself; trust the current tip only.
	return repo.MergeBase(ctx, sha, bases[0])
}

// Listed is a tracked pull request as the list sends it: its revisions
// without their commits, most of its size, which the list never shows and
// the page of the pull request asks for itself.
func (p PR) Listed() PR {
	revs := make([]Revision, len(p.Revisions))
	for i, r := range p.Revisions {
		r.Commits = nil
		revs[i] = r
	}
	p.Revisions = revs
	return p
}
