package tracker

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"unicode"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

var (
	// ErrNoDiff fails a comment on a line or a file while the head of the
	// pull request is not built: there is no diff to place it in.
	ErrNoDiff = errors.New("dejadiff does not have the head of the pull request: sync it")
	// ErrReviewMoved fails a review of a head GitHub has moved on from: its
	// line comments would land on lines the user did not see.
	ErrReviewMoved = errors.New("the pull request was pushed to since dejadiff synced it: sync it, check your drafts and post again")
	// ErrPendingReview fails a review while the user has another one pending
	// on GitHub: GitHub keeps one per user, and it may hold comments the page
	// did not show.
	ErrPendingReview = errors.New("you have a review pending on GitHub: submit or discard it there first")
	// ErrReviewChanged fails a review whose drafts, as the page listed them,
	// are not all there any more.
	ErrReviewChanged = errors.New("the review changed: look at it again")
	// ErrPostRunning fails a review while another post of it runs: both
	// would post its drafts.
	ErrPostRunning    = errors.New("the review is being posted already")
	ErrOwnPullRequest = errors.New("you can't approve or request changes on your own pull request")
	// ErrCannotWrite fails a review GitHub refused for want of permission.
	ErrCannotWrite = errors.New("GitHub did not let the token post the review")
	ErrDraftGone   = errors.New("the draft is gone: it was posted or deleted")
)

// DraftsError fails a review over some of its drafts, with why for each, by id.
type DraftsError struct {
	msg    string
	Drafts map[string]string
}

func (e *DraftsError) Error() string { return e.msg }

// NewDraftID makes the id of a new draft.
func NewDraftID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b) // it never fails
	return hex.EncodeToString(b)
}

// Valid tells whether a new draft is one of the three kinds: a comment on a
// line, or on a range of lines of one side that starts above it, with the
// side and the blob it is counted in, a comment on a file, or a reply to a
// thread.
func (d Draft) Valid() bool {
	switch {
	case d.Thread != "":
		return len(d.Thread) <= 100 && !strings.ContainsFunc(d.Thread, unicode.IsSpace) && d.Line == 0 && d.StartLine == 0 && d.Side == "" && d.Blob == ""
	case d.Line != 0:
		return d.Line > 0 && d.StartLine >= 0 && d.StartLine < d.Line && d.Path != "" && (d.Side == "LEFT" || d.Side == "RIGHT") && git.SHARe.MatchString(d.Blob)
	}
	return d.Path != "" && d.StartLine == 0 && d.Side == "" && d.Blob == ""
}

// problem tells why GitHub would not take d, a comment on a line or a file,
// on the pull request's diff, whose files are by their path at the head,
// with the hunks of d's file: "" when it would. A line comment holds while
// its file keeps the blob it was counted in, whatever else got pushed. A
// comment on a range takes all of its lines in one hunk, as GitHub does.
func (d Draft) problem(files map[string]git.FileChange, hunks map[string][][4]int) string {
	c, ok := files[d.Path]
	switch {
	case !ok:
		return d.Path + " is not in the pull request's diff on GitHub"
	case d.Line == 0:
		return ""
	case d.Side == "RIGHT" && d.Blob != c.Blob, d.Side == "LEFT" && d.Blob != c.OldBlob:
		return d.Path + " changed since the comment was written"
	}
	for _, h := range hunks[d.Path] {
		start, n := h[2], h[3]
		if d.Side == "LEFT" {
			start, n = h[0], h[1]
		}
		if d.Line >= start && d.Line < start+n {
			if d.StartLine > 0 && d.StartLine < start {
				return fmt.Sprintf("lines %d to %d are not in one hunk of the pull request's diff on GitHub, which takes a comment on a range only within one", d.StartLine, d.Line)
			}
			return ""
		}
	}
	return fmt.Sprintf("line %d is not in the pull request's diff on GitHub, which takes comments only on changed lines and the 3 lines around them", d.Line)
}

// AddDraft adds a draft to the review. Like the other changes of the review,
// it changes copies: the store's readers share the slices they got.
func (p *PR) AddDraft(d Draft) {
	p.Review.Drafts = append(slices.Clone(p.Review.Drafts), d)
}

// EditDraft gives the draft with id a new text, and tells whether there is one.
func (p *PR) EditDraft(id, body string) bool {
	i := slices.IndexFunc(p.Review.Drafts, func(d Draft) bool { return d.ID == id })
	if i < 0 {
		return false
	}
	drafts := slices.Clone(p.Review.Drafts)
	drafts[i].Body = body
	p.Review.Drafts = drafts
	return true
}

// DeleteDraft takes the draft with id out of the review, and tells whether
// there was one.
func (p *PR) DeleteDraft(id string) bool {
	n := len(p.Review.Drafts)
	p.Review.Drafts = slices.DeleteFunc(slices.Clone(p.Review.Drafts), func(d Draft) bool { return d.ID == id })
	return len(p.Review.Drafts) < n
}

// listed are the drafts of the review that ids name, in its order; ok is
// false when one of them is not there any more.
func (r Review) listed(ids []string) (drafts []Draft, ok bool) {
	for _, id := range ids {
		if !slices.ContainsFunc(r.Drafts, func(d Draft) bool { return d.ID == id }) {
			return nil, false
		}
	}
	for _, d := range r.Drafts {
		if slices.Contains(ids, d.ID) {
			drafts = append(drafts, d)
		}
	}
	return drafts, true
}

// posted is what is left of the review once drafts and body were posted: a
// draft added or edited meanwhile stays, and so does a text changed meanwhile.
func (r Review) posted(drafts []Draft, body string) Review {
	left := Review{Body: r.Body}
	if r.Body == body {
		left.Body = ""
	}
	for _, d := range r.Drafts {
		if !slices.ContainsFunc(drafts, func(p Draft) bool { return p.ID == d.ID && p.Body == d.Body }) {
			left.Drafts = append(left.Drafts, d)
		}
	}
	return left
}

// HeadFiles are the files of the pull request's diff from base to its head,
// by their path at the head.
func HeadFiles(ctx context.Context, repo *git.Repo, base, head string) (map[string]git.FileChange, error) {
	changes, err := repo.RawChanges(ctx, base, head)
	if err != nil {
		return nil, err
	}
	files := make(map[string]git.FileChange, len(changes))
	for _, c := range changes {
		files[c.New] = c
	}
	return files, nil
}

// ReviewHunks reads, for each of paths, the hunks of its file in the pull
// request's diff from base to head, whose files are by their path at the
// head: GitHub takes line comments only inside them, context lines included.
// A path the diff leaves alone has none. A file is diffed from its path in
// the merge base, which an interdiff may not show: there a file renamed by
// an earlier revision has its new path on both sides.
func ReviewHunks(ctx context.Context, repo *git.Repo, base, head string, files map[string]git.FileChange, paths []string) (map[string][][4]int, error) {
	hunks := map[string][][4]int{}
	req := git.FileDiffsRequest{From: base, To: head}
	for _, p := range paths {
		if _, done := hunks[p]; done {
			continue
		}
		hunks[p] = [][4]int{}
		if c, ok := files[p]; ok {
			req.Files = append(req.Files, git.FilePair{Old: git.Path(c.Old), New: git.Path(c.New)})
		}
	}
	if len(req.Files) == 0 {
		return hunks, nil
	}
	text, err := git.Patches(ctx, repo, req)
	if err != nil {
		return nil, err
	}
	sections := git.SectionsByPaths(text)
	for p := range hunks {
		if c, ok := files[p]; ok {
			hunks[p] = git.ParseHunks(sections[[2]string{git.Path(c.Old), git.Path(c.New)}])
		}
	}
	return hunks, nil
}

// DraftProblems tells why GitHub would not take some of the comments on
// lines and files among drafts, on the pull request's diff at its head from
// base, the merge base dejadiff built the head on when empty, by draft id. A
// reply goes on its thread, wherever that is.
func (t *Tracker) DraftProblems(ctx context.Context, pr PR, base string, drafts []Draft) (map[string]string, error) {
	problems := map[string]string{}
	if !slices.ContainsFunc(drafts, func(d Draft) bool { return d.Thread == "" }) {
		return problems, nil
	}
	built, head, ok := pr.LatestDiff()
	if !ok {
		return nil, ErrNoDiff
	}
	base = cmp.Or(base, built)
	repo, err := t.Repo(ctx, pr.PRRef)
	if err != nil {
		return nil, err
	}
	files, err := HeadFiles(ctx, repo, base, head)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, d := range drafts {
		if d.Line > 0 {
			paths = append(paths, d.Path)
		}
	}
	hunks, err := ReviewHunks(ctx, repo, base, head, files, paths)
	if err != nil {
		return nil, err
	}
	for _, d := range drafts {
		why := d.problem(files, hunks)
		switch {
		case d.Changed != nil:
			problems[d.ID] = "the lines changed since you wrote this: keep it on the nearest lines, make it a comment on the file, or discard it"
		case d.Thread != "" || why == "":
		case d.Side == "LEFT" && base != built:
			// The left side was counted from dejadiff's merge base, which a
			// stacked pull request may keep after its parent got rebased.
			problems[d.ID] = "GitHub's diff of " + d.Path + " starts at another merge base than the one dejadiff shows: comment on the right side or on the file"
		default:
			problems[d.ID] = why
		}
	}
	return problems, nil
}

// SubmitReview posts the drafts of the pull request's review that ids name,
// with the text body and the verdict event, to GitHub as one review of
// head, the head dejadiff synced, and returns the pull request with what is
// left of its review, and the posted review's URL. The review starts pending
// on GitHub, takes the comments, and is submitted; when that fails, the
// pending review is deleted and the drafts stay. A review that approves or
// requests changes marks head reviewed, as a sync would from GitHub.
func (t *Tracker) SubmitReview(ctx context.Context, ref github.PRRef, event, body, head string, ids []string) (PR, string, error) {
	// One post of a review at a time: two would both post its drafts. One
	// that comes after finds them gone.
	if _, running := t.Posting.LoadOrStore(ref.Key(), true); running {
		return PR{}, "", ErrPostRunning
	}
	defer t.Posting.Delete(ref.Key())
	pr, ok := t.Store.Get(ref.Key())
	if !ok {
		return PR{}, "", ErrNotFound
	}
	drafts, ok := pr.Review.listed(ids)
	switch {
	case !ok:
		return PR{}, "", ErrReviewChanged
	case head != pr.Head():
		return PR{}, "", ErrReviewMoved
	}
	target, err := t.GH.ReviewTarget(ctx, ref)
	switch {
	case err != nil:
		return PR{}, "", refusal(err)
	case target.Head != head:
		return PR{}, "", ErrReviewMoved
	case target.Authored && event != "COMMENT":
		return PR{}, "", ErrOwnPullRequest
	case target.Pending:
		return PR{}, "", ErrPendingReview
	}
	// GitHub counts the lines from the merge base with its own base, which
	// may have moved without a push to the head: retargeted, or force pushed.
	var base string
	if slices.ContainsFunc(drafts, func(d Draft) bool { return d.Line > 0 }) {
		repo, err := t.Repo(ctx, ref)
		if err == nil {
			err = repo.Fetch(ctx, target.Base)
		}
		if err == nil {
			base, err = repo.MergeBase(ctx, head, target.Base)
		}
		if err != nil {
			return PR{}, "", err
		}
	}
	problems, err := t.DraftProblems(ctx, pr, base, drafts)
	if err != nil {
		return PR{}, "", err
	}
	if len(problems) > 0 {
		return PR{}, "", &DraftsError{"GitHub would not take some of the comments where they are", problems}
	}
	id, err := t.GH.StartReview(ctx, target.ID, target.Head)
	var gerrs github.GQLErrors
	switch {
	case err != nil && strings.Contains(err.Error(), "one pending review"):
		return PR{}, "", ErrPendingReview
	case err != nil && !errors.As(err, &gerrs) && !github.CannotWrite(err):
		// GitHub's answer may be all that got lost.
		return PR{}, "", fmt.Errorf("%w; GitHub may have started the review anyway: if dejadiff then says you have one pending, discard it on GitHub", err)
	case err != nil:
		return PR{}, "", refusal(err)
	}
	comments := make([]github.ReviewComment, len(drafts))
	for i, d := range drafts {
		comments[i] = github.ReviewComment{Path: git.Path(d.Path), Side: d.Side, Thread: d.Thread, Body: d.Body, Line: d.Line, StartLine: d.StartLine}
	}
	refused, heads, err := t.GH.AddReviewComments(ctx, id, comments)
	if err == nil {
		err = notTaken(drafts, refused, heads, target.Head)
	}
	var url string
	if err != nil {
		url, err = t.dropReview(ctx, id, refusal(err), false)
	} else if url, err = t.GH.SubmitReview(ctx, id, event, body); err != nil {
		url, err = t.dropReview(ctx, id, refusal(err), true)
	}
	if err != nil {
		return PR{}, "", err
	}
	// The review is posted whatever the store says: one taken out of it
	// meanwhile is not there to change.
	updated, err := t.Store.Update(pr.Key(), func(p *PR) {
		p.Review = p.Review.posted(drafts, body)
		if event != "COMMENT" && p.takesReview(head) {
			p.MarkReviewed(head, head, SinceReview{})
		}
	})
	if err != nil && !errors.Is(err, ErrNotFound) {
		log.Printf("store %s after posting its review: %v", pr.Key(), err)
	}
	return updated, url, nil
}

// notTaken is the error of the comments, drafts by index, that GitHub
// refused or put on another head than head: nil when it took them all there.
func notTaken(drafts []Draft, refused map[int]error, heads []string, head string) error {
	if slices.ContainsFunc(heads, func(h string) bool { return h != head }) {
		return ErrReviewMoved
	}
	reasons := map[string]string{}
	for i, err := range refused {
		if github.CannotWrite(err) {
			return err
		}
		reasons[drafts[i].ID] = "GitHub did not take it"
		if !errors.Is(err, github.ErrNotTaken) {
			reasons[drafts[i].ID] += ": " + strings.TrimPrefix(err.Error(), "github: ")
		}
	}
	if len(reasons) > 0 {
		return &DraftsError{"GitHub did not take some of the comments", reasons}
	}
	return nil
}

// dropReview deletes the pending review with node id that dejadiff started,
// after cause stopped it, and returns cause. When the submit was sent, or
// the delete fails, it first reads whether GitHub took the review as
// submitted after all, with an answer that got lost on its way back: then
// the review is posted, at the URL it returns, and nothing failed. A submit
// sent that GitHub never says what became of fails with that said: posting
// again might post the review twice.
func (t *Tracker) dropReview(ctx context.Context, id string, cause error, submitted bool) (string, error) {
	unknown := false
	if submitted {
		state, url, err := t.GH.ReviewState(ctx, id)
		switch {
		case err == nil && state == "":
			return "", cause // gone: nothing was posted
		case err == nil && state != "PENDING":
			return url, nil
		}
		unknown = err != nil
	}
	if t.GH.DeleteReview(ctx, id) == nil {
		return "", cause
	}
	switch state, url, err := t.GH.ReviewState(ctx, id); {
	case err == nil && state == "PENDING":
		return "", fmt.Errorf("%w; a pending review was left on GitHub: discard it there", cause)
	case err == nil && state != "":
		return url, nil
	case err != nil && unknown:
		return "", fmt.Errorf("%w; GitHub did not say whether it took the review: look at the pull request on GitHub before posting again", cause)
	}
	return "", cause
}

// refusal is the error of a write GitHub refused. One for want of permission
// says what posting a review takes, after GitHub's own message, which may
// name another cause, like the organization's single sign-on.
func refusal(err error) error {
	if !github.CannotWrite(err) {
		return err
	}
	return fmt.Errorf("%w: %s; posting a review %s", ErrCannotWrite, strings.TrimPrefix(err.Error(), "github: "), WriteScopes)
}

// WriteScopes is what a write to a pull request takes of the token, which
// dejadiff reads once, when it starts.
const WriteScopes = "takes the repo scope with a classic token (gh auth refresh -s repo) " +
	"or Pull requests: write with a fine-grained one; restart dejadiff after changing the token"
