// Package github talks to GitHub's GraphQL and REST APIs: pull requests,
// pushes, reviews, threads, checks, and merging.
package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

const (
	graphqlURL = "https://api.github.com/graphql"
	restURL    = "https://api.github.com"
	// batchSize bounds how many pull requests one query loads.
	batchSize = 50
	// timelineLimit guards against a GitHub limit: a query gets at most 310
	// timeline events in all, and the rest are dropped without an error, with
	// filteredCount and hasNextPage describing the cut-short result. A query
	// whose events add up to this many is taken as cut short and made again
	// over fewer pull requests. Real results that big only cost one more query.
	// The limit holds for each timeline connection of a query apart, and
	// counts every event of the types asked, also those last: leaves out.
	timelineLimit = 250
	// summaryBatch is how many pull requests one query of summaries loads.
	// Their queries run at once: a summary takes GitHub up to a tenth of a
	// second, its review decision most of it, so a whole listing comes in
	// about the time of one batch, where pages one after another took long
	// enough for GitHub to give up on one.
	summaryBatch = 25
)

// GitHub is a minimal GraphQL client for the pull request data dejadiff needs.
type GitHub struct {
	token        string
	Endpoint     string
	RESTEndpoint string
	client       *http.Client
}

func NewGitHub(token string) *GitHub {
	return &GitHub{token: token, Endpoint: graphqlURL, RESTEndpoint: restURL, client: &http.Client{Timeout: 30 * time.Second}}
}

// ForcePush is a head_ref_force_pushed or base_ref_force_pushed event of the
// pull request timeline. Before or After is empty when GitHub no longer had
// that commit when it listed the event.
type ForcePush struct {
	Before string    `json:"before,omitempty"`
	After  string    `json:"after,omitempty"`
	Actor  string    `json:"actor,omitempty"`
	At     time.Time `json:"at"`
}

// Label is a GitHub label; Color is hex without the leading #.
type Label struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

// PRInfo is the pull request metadata plus the force pushes GitHub recorded,
// of its head and of its base branch, oldest first.
type PRInfo struct {
	Number                    int
	Title, URL, State, Author string
	Draft                     bool
	Labels                    []Label
	CI                        string
	ReviewDecision, Mergeable string
	BaseRef, BaseOID          string
	HeadRef, HeadOID          string
	// Review is the commit of the viewer's latest review that approved or
	// requested changes, dismissed since or not; empty when there is none.
	Review      string
	ForcePushes []ForcePush
	BasePushes  []ForcePush
}

// BaseTips are the commits a base branch pointed to around its force pushes:
// where old revisions of a stacked pull request forked.
func BaseTips(pushes []ForcePush) []string {
	var tips []string
	for _, p := range pushes {
		for _, sha := range []string{p.Before, p.After} {
			if sha != "" {
				tips = append(tips, sha)
			}
		}
	}
	return tips
}

// PRSummary is a row of the open pull request list.
type PRSummary struct {
	Number    int       `json:"number"`
	Title     string    `json:"title"`
	URL       string    `json:"url"`
	State     string    `json:"state"`
	Draft     bool      `json:"draft"`
	Author    string    `json:"author"`
	UpdatedAt time.Time `json:"updatedAt"`
	BaseRef   string    `json:"baseRef"`
	HeadRef   string    `json:"headRef"`
	HeadOID   string    `json:"headOid"`
	Labels    []Label   `json:"labels"`
	// CI is the state of the checks of the head: SUCCESS, FAILURE, ERROR,
	// PENDING or EXPECTED, empty when the head has none.
	CI string `json:"ci,omitempty"`
	// ReviewDecision is what the reviews required decide: APPROVED,
	// CHANGES_REQUESTED or REVIEW_REQUIRED, empty when the repository
	// requires none. Mergeable is MERGEABLE, CONFLICTING or UNKNOWN, until
	// GitHub has computed it.
	ReviewDecision string `json:"reviewDecision,omitempty"`
	Mergeable      string `json:"mergeable,omitempty"`
	// ForcePushes counts the head force pushes, so a branch force-pushed back
	// to the same commit still shows as changed.
	ForcePushes int `json:"forcePushes"`
	// CrossRepo is set when the head branch lives in a fork, where no pull
	// request of the repository can be based on it, and DefaultHead when it
	// is the default branch of the repository, which is no stack's.
	CrossRepo   bool `json:"crossRepo,omitempty"`
	DefaultHead bool `json:"defaultHead,omitempty"`
	// Review is the commit of the viewer's latest review that approved or
	// requested changes, as PRInfo has it.
	Review string `json:"review,omitempty"`
	// Requested are who GitHub waits for a review from: people by login,
	// teams as org/slug. A listing has them, a sync does not.
	Requested []string `json:"requested,omitempty"`
	// RequestedAt is when GitHub last asked each of Requested for a review,
	// by the same names, as far as the latest review requests a listing
	// reads tell: one asked before them has none.
	RequestedAt map[string]time.Time `json:"requestedAt,omitempty"`
	// Unresolved counts the review threads not resolved yet, among the first
	// hundred a listing reads.
	Unresolved int `json:"unresolved,omitempty"`
	// Waiting counts the review threads that wait on the viewer's reply,
	// among the last 20, as threadTurns.waiting tells them, and
	// WaitingAt is when the latest of their last comments came.
	Waiting   int       `json:"waiting,omitempty"`
	WaitingAt time.Time `json:"waitingAt,omitzero"`
	// ChangesBy are the reviewers whose verdict that stands asks for
	// changes, by login, among the first 20 reviewers: a listing has them,
	// a sync does not.
	ChangesBy []string `json:"changesBy,omitempty"`
	// Bot is set when an app opened it, as Dependabot or Renovate: GitHub
	// names it without the "[bot]" its REST API adds.
	Bot bool `json:"bot,omitempty"`
}

// reviewsField selects the latest reviews that approved or requested changes,
// those a push dismissed since among them: only such reviews can be
// dismissed. A review of the viewer older than the last 20 of them is missed.
const reviewsField = `reviews(last: 20, states: [APPROVED, CHANGES_REQUESTED, DISMISSED]) { nodes { viewerDidAuthor commit { oid } } }`

// prFragment selects the pull request fields a sync needs, and Events its
// force pushes, through timelineField.
const prFragment = `
fragment PR on PullRequest {
  number title url state isDraft
  author { login }
  labels(first: 50) { nodes { name color } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewDecision mergeable
  baseRefName baseRefOid headRefName headRefOid
  ` + reviewsField + `
}
fragment Events on PullRequestTimelineItemsConnection {
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on HeadRefForcePushedEvent {
      createdAt
      actor { login }
      beforeCommit { oid }
      afterCommit { oid }
    }
    ... on BaseRefForcePushedEvent {
      createdAt
      beforeCommit { oid }
      afterCommit { oid }
    }
  }
}`

// timelineField selects the force pushes past cursor created after since,
// both GraphQL values; null takes them from the start.
func timelineField(cursor, since string) string {
	return "timelineItems(first: 100, after: " + cursor + ", since: " + since +
		", itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT, BASE_REF_FORCE_PUSHED_EVENT]) { ...Events }"
}

var pullRequestQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String, $since: DateTime) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { ...PR ` + timelineField("$cursor", "$since") + ` }
  }
}` + prFragment

// summaryFragment selects a row of the pull request lists.
const summaryFragment = `
fragment Summary on PullRequest {
  number title url state isDraft updatedAt author { login __typename } baseRefName headRefName headRefOid isCrossRepository
  labels(first: 50) { nodes { name color } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewDecision mergeable
  timelineItems(itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { filteredCount }
  reviewThreads(first: 100) { nodes { isResolved } }
  viewerDidAuthor
  ` + recentThreadsField + `
  ` + reviewsField + `
  ` + reviewRequestsField + `
  ` + requestEventsField + `
  ` + verdictsField + `
}`

// openPullRequestsQuery lists the numbers of the open pull requests, which
// GitHub answers fast; their summaries come after, from summariesQuery.
const openPullRequestsQuery = `query($owner: String!, $repo: String!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 100, after: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number }
    }
  }
}`

// updatedPullRequestsQuery lists pull requests by last update, in any state,
// with only what tells which got updated: GitHub answers it fast, and the
// summaries of the open ones come after, from summariesQuery.
const updatedPullRequestsQuery = `query($owner: String!, $repo: String!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(first: 100, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { number state updatedAt }
    }
  }
}`

// summariesQuery loads the summaries of numbers.
func summariesQuery(numbers []int) string {
	var b strings.Builder
	b.WriteString("query($owner: String!, $repo: String!) {\n  repository(owner: $owner, name: $repo) {\n    defaultBranchRef { name }\n")
	for _, n := range numbers {
		fmt.Fprintf(&b, "    pr%d: pullRequest(number: %d) { ...Summary }\n", n, n)
	}
	b.WriteString("  }\n}")
	b.WriteString(summaryFragment)
	return b.String()
}

// GQLSummary is a pull request as summaryFragment selects it.
type GQLSummary struct {
	Number                   int
	Title, URL, State        string
	IsDraft                  bool
	UpdatedAt                time.Time
	Author                   *gqlLogin
	Labels                   gqlLabels
	Commits                  gqlCommits
	ReviewDecision           string
	Mergeable                string
	BaseRefName, HeadRefName string
	HeadRefOid               string
	IsCrossRepository        bool
	TimelineItems            struct{ FilteredCount int }
	Reviews                  gqlReviews
	ReviewRequests           gqlReviewRequests
	RequestEvents            gqlRequestEvents
	ReviewThreads            gqlThreadStates
	ViewerDidAuthor          bool
	RecentThreads            threadTurns
	LatestOpinionatedReviews gqlVerdicts
}

// Summary is n in a repository whose default branch is trunk.
func (n GQLSummary) Summary(trunk string) PRSummary {
	sum := PRSummary{
		Number: n.Number, Title: n.Title, URL: n.URL, State: n.State, Draft: n.IsDraft,
		Author: login(n.Author), Bot: n.Author != nil && n.Author.Typename == "Bot", UpdatedAt: n.UpdatedAt, BaseRef: n.BaseRefName, HeadRef: n.HeadRefName, HeadOID: n.HeadRefOid,
		Labels: n.Labels.Nodes, CI: n.Commits.checks(), ForcePushes: n.TimelineItems.FilteredCount,
		ReviewDecision: n.ReviewDecision, Mergeable: n.Mergeable,
		CrossRepo: n.IsCrossRepository, DefaultHead: !n.IsCrossRepository && n.HeadRefName == trunk,
		Review: n.Reviews.mine(), Requested: n.ReviewRequests.names(), Unresolved: n.ReviewThreads.unresolved(),
	}
	sum.RequestedAt = n.RequestEvents.requestedAt(sum.Requested)
	sum.Waiting, sum.WaitingAt = n.RecentThreads.waiting(n.ViewerDidAuthor)
	sum.ChangesBy = n.LatestOpinionatedReviews.changesBy()
	return sum
}

// verdictsField selects the verdict that stands of each reviewer, their
// latest approval or request for changes, which tells who asked for
// changes. A listing of 25 still costs what it did without it.
const verdictsField = `latestOpinionatedReviews(first: 20) { nodes { author { login } state } }`

// gqlVerdicts are the verdicts verdictsField selects.
type gqlVerdicts struct {
	Nodes []struct {
		Author *gqlLogin
		State  string
	}
}

// changesBy are the reviewers whose verdict asks for changes.
func (v gqlVerdicts) changesBy() []string {
	var logins []string
	for _, n := range v.Nodes {
		if who := login(n.Author); who != "" && n.State == "CHANGES_REQUESTED" {
			logins = append(logins, who)
		}
	}
	return logins
}

// gqlLogin is an actor by its login; Typename is "Bot" for an app, when
// the query asks for it.
type gqlLogin struct {
	Login    string
	Typename string `json:"__typename"`
}

// reviewRequestsField selects who GitHub waits for a review from.
const reviewRequestsField = `reviewRequests(first: 100) { nodes { requestedReviewer {
    __typename
    ... on User { login }
    ... on Bot { login }
    ... on Mannequin { login }
    ... on Team { combinedSlug }
  } } }`

// gqlReviewer is a reviewer asked for a review. One the token cannot see,
// as a secret team, is null.
type gqlReviewer struct {
	Typename     string `json:"__typename"`
	Login        string
	CombinedSlug string
}

// name is a person's login or a team's org/slug, empty for one not seen.
func (r *gqlReviewer) name() string {
	switch {
	case r == nil:
		return ""
	case r.Typename == "Team":
		return r.CombinedSlug
	}
	return r.Login
}

// gqlReviewRequests are who GitHub waits for a review from.
type gqlReviewRequests struct {
	Nodes []struct{ RequestedReviewer *gqlReviewer }
}

// names are the reviewers asked, people by login and teams as org/slug, in
// the order they were asked.
func (r gqlReviewRequests) names() []string {
	var names []string
	for _, n := range r.Nodes {
		if name := n.RequestedReviewer.name(); name != "" {
			names = append(names, name)
		}
	}
	return names
}

// requestEventsField selects the latest review requests of a pull request
// and how many it had, which count toward the timeline limit. A team asked
// on opening may have dozens asked after it. Taking 100 costs no more than
// 10: the limit counts every request, and keeps what comes back small.
const requestEventsField = `requestEvents: timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 100) {
    filteredCount
    nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer {
      __typename
      ... on User { login }
      ... on Team { combinedSlug }
    } } }
  }`

// gqlRequestEvents are the latest review requests of a pull request, oldest
// first.
type gqlRequestEvents struct {
	FilteredCount int
	Nodes         []struct {
		CreatedAt         time.Time
		RequestedReviewer *gqlReviewer
	}
}

// requestedAt is when each of requested, the reviewers GitHub waits for,
// was last asked: a request removed and made again counts from the new one.
// One asked before the events read has none.
func (e gqlRequestEvents) requestedAt(requested []string) map[string]time.Time {
	var at map[string]time.Time
	for _, n := range e.Nodes {
		if name := n.RequestedReviewer.name(); slices.Contains(requested, name) && n.CreatedAt.After(at[name]) {
			if at == nil {
				at = map[string]time.Time{}
			}
			at[name] = n.CreatedAt
		}
	}
	return at
}

// timelineEvents counts the events of the timeline connections of nodes
// toward the timeline limit: those of the fuller connection, since the limit
// holds for each apart.
func timelineEvents(nodes []GQLSummary) int {
	pushes, requests := 0, 0
	for _, n := range nodes {
		pushes += n.TimelineItems.FilteredCount
		requests += n.RequestEvents.FilteredCount
	}
	return max(pushes, requests)
}

// gqlError is one entry of the errors of a GraphQL response.
type gqlError struct {
	Type    string
	Path    []any
	Message string
}

type GQLErrors []gqlError

func (e GQLErrors) Error() string { return "github: " + e[0].Message }

// StatusError is an answer of GitHub other than 200 OK.
type StatusError struct {
	Code int
	msg  string
}

func (e *StatusError) Error() string { return e.msg }

// CannotWrite tells whether GitHub refused a write for want of permission:
// the token's, or one the organization's rules take away from it. A 403 for
// a rate limit is not one.
func CannotWrite(err error) bool {
	var gerrs GQLErrors
	var status *StatusError
	switch {
	case errors.As(err, &gerrs):
		return slices.ContainsFunc(gerrs, func(e gqlError) bool {
			return e.Type == "FORBIDDEN" || e.Type == "INSUFFICIENT_SCOPES" || strings.Contains(e.Message, "Resource not accessible by")
		})
	case errors.As(err, &status):
		return status.Code == http.StatusUnauthorized ||
			status.Code == http.StatusForbidden && !strings.Contains(strings.ToLower(status.msg), "rate limit")
	}
	return false
}

type gqlOID struct{ OID string }

type gqlLabels struct{ Nodes []Label }

// gqlCommits is the last commit of a pull request, which carries its checks.
type gqlCommits struct {
	Nodes []struct {
		Commit struct {
			StatusCheckRollup *struct{ State string }
		}
	}
}

// checks is the state of the checks of the last commit, empty when it has none.
func (c gqlCommits) checks() string {
	if len(c.Nodes) == 0 || c.Nodes[0].Commit.StatusCheckRollup == nil {
		return ""
	}
	return c.Nodes[0].Commit.StatusCheckRollup.State
}

// gqlReviews are the reviews reviewsField selects, oldest first.
type gqlReviews struct {
	Nodes []struct {
		ViewerDidAuthor bool
		Commit          *gqlOID
	}
}

// mine is the commit of the viewer's latest review, empty when none.
func (r gqlReviews) mine() string {
	for _, n := range slices.Backward(r.Nodes) {
		if n.ViewerDidAuthor && n.Commit != nil {
			return n.Commit.OID
		}
	}
	return ""
}

// gqlThreadStates are whether each review thread of a pull request is
// resolved.
type gqlThreadStates struct {
	Nodes []struct{ IsResolved bool }
}

// unresolved counts the threads not resolved yet.
func (t gqlThreadStates) unresolved() int {
	n := 0
	for _, th := range t.Nodes {
		if !th.IsResolved {
			n++
		}
	}
	return n
}

// recentThreadsField selects the last 20 review threads, whether each is
// resolved, and which of their comments the viewer wrote and when, to tell
// which wait on the viewer's reply. GitHub prices a query by the comment
// pages it could take: with them a listing of 25 pull requests costs 7
// points where it cost 1, and with all of the first hundred threads it
// would cost 26.
const recentThreadsField = `recentThreads: reviewThreads(last: 20) { nodes { isResolved comments(last: 100) { nodes { viewerDidAuthor createdAt } } } }`

// threadTurns are review threads as recentThreadsField selects them.
type threadTurns struct {
	Nodes []struct {
		IsResolved bool
		Comments   struct{ Nodes []turnComment }
	}
}

// turnComment is a comment of a review thread: whether the viewer wrote it,
// and when.
type turnComment struct {
	ViewerDidAuthor bool
	CreatedAt       time.Time
}

// waiting counts the threads that wait on the viewer's reply, by the rule
// of the Your turn filter of Conversations (threadFacts in engine.js): open,
// and the last comment someone else's, on the viewer's own pull request
// (mine) or in a thread they wrote in. at is when the latest of those last
// comments came.
func (t threadTurns) waiting(mine bool) (n int, at time.Time) {
	byViewer := func(c turnComment) bool { return c.ViewerDidAuthor }
	for _, th := range t.Nodes {
		cs := th.Comments.Nodes
		if th.IsResolved || len(cs) == 0 || byViewer(cs[len(cs)-1]) || (!mine && !slices.ContainsFunc(cs, byViewer)) {
			continue
		}
		n++
		if last := cs[len(cs)-1].CreatedAt; last.After(at) {
			at = last
		}
	}
	return n, at
}

type gqlPageInfo struct {
	HasNextPage bool
	EndCursor   string
}

type prNode struct {
	Number                  int
	Title, URL, State       string
	IsDraft                 bool
	Author                  *gqlLogin
	Labels                  gqlLabels
	Commits                 gqlCommits
	ReviewDecision          string
	Mergeable               string
	BaseRefName, BaseRefOid string
	HeadRefName, HeadRefOid string
	Reviews                 gqlReviews
	TimelineItems           struct {
		PageInfo gqlPageInfo
		Nodes    []struct {
			Typename     string `json:"__typename"`
			CreatedAt    time.Time
			Actor        *gqlLogin
			BeforeCommit *gqlOID
			AfterCommit  *gqlOID
		}
	}
}

// merge takes the fields of one page of a pull request query and appends its
// timeline events.
func (info *PRInfo) merge(n *prNode) {
	info.Number, info.Title, info.URL, info.State, info.Draft = n.Number, n.Title, n.URL, n.State, n.IsDraft
	info.Author, info.Labels, info.CI = login(n.Author), n.Labels.Nodes, n.Commits.checks()
	info.ReviewDecision, info.Mergeable = n.ReviewDecision, n.Mergeable
	info.BaseRef, info.BaseOID = n.BaseRefName, n.BaseRefOid
	info.HeadRef, info.HeadOID, info.Review = n.HeadRefName, n.HeadRefOid, n.Reviews.mine()
	for _, e := range n.TimelineItems.Nodes {
		fp := ForcePush{Actor: login(e.Actor), At: e.CreatedAt}
		if e.BeforeCommit != nil {
			fp.Before = e.BeforeCommit.OID
		}
		if e.AfterCommit != nil {
			fp.After = e.AfterCommit.OID
		}
		if e.Typename == "BaseRefForcePushedEvent" {
			info.BasePushes = append(info.BasePushes, fp)
			continue
		}
		info.ForcePushes = append(info.ForcePushes, fp)
	}
}

// PullRequest loads a pull request and its force pushes created after since,
// all of them when since is zero, oldest first.
func (g *GitHub) PullRequest(ctx context.Context, ref PRRef, since time.Time) (PRInfo, error) {
	var info PRInfo
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number, "since": dateTime(since)}
	for {
		var data struct {
			Repository *struct{ PullRequest *prNode }
		}
		if err := g.graphql(ctx, pullRequestQuery, vars, &data); err != nil {
			return PRInfo{}, err
		}
		if data.Repository == nil || data.Repository.PullRequest == nil {
			return PRInfo{}, fmt.Errorf("pull request %s not found", ref.Key())
		}
		n := data.Repository.PullRequest
		info.merge(n)
		if !n.TimelineItems.PageInfo.HasNextPage {
			return info, nil
		}
		vars["cursor"] = n.TimelineItems.PageInfo.EndCursor
	}
}

// PullRequests loads several pull requests of one repository, batchSize per
// query, each with its force pushes created after since[number], all of them
// for a number since leaves out. Numbers GitHub does not resolve are left out
// of the result.
func (g *GitHub) PullRequests(ctx context.Context, owner, repo string, numbers []int, since map[int]time.Time) (map[int]PRInfo, error) {
	infos := map[int]PRInfo{}
	numbers = slices.Compact(slices.Sorted(slices.Values(numbers)))
	for chunk := range slices.Chunk(numbers, batchSize) {
		if err := g.pullRequestBatch(ctx, owner, repo, chunk, since, infos); err != nil {
			return nil, err
		}
	}
	return infos, nil
}

// pullRequestBatch loads numbers with one query into infos, and in halves
// when the query may have run into GitHub's timeline limit.
func (g *GitHub) pullRequestBatch(ctx context.Context, owner, repo string, numbers []int, since map[int]time.Time, infos map[int]PRInfo) error {
	var data struct {
		Repository map[string]*prNode
	}
	vars := map[string]any{"owner": owner, "repo": repo}
	for _, n := range numbers {
		vars[fmt.Sprintf("since%d", n)] = dateTime(since[n])
	}
	if err := unresolvedOnly(g.graphql(ctx, pullRequestsQuery(numbers), vars, &data)); err != nil {
		return err
	}
	if data.Repository == nil {
		return fmt.Errorf("repository %s/%s not found", owner, repo)
	}
	events := 0
	for _, n := range data.Repository {
		if n != nil {
			events += len(n.TimelineItems.Nodes)
		}
	}
	if events >= timelineLimit && len(numbers) > 1 {
		if err := g.pullRequestBatch(ctx, owner, repo, numbers[:len(numbers)/2], since, infos); err != nil {
			return err
		}
		return g.pullRequestBatch(ctx, owner, repo, numbers[len(numbers)/2:], since, infos)
	}
	for _, n := range data.Repository {
		if n == nil {
			continue
		}
		if !n.TimelineItems.PageInfo.HasNextPage {
			var info PRInfo
			info.merge(n)
			infos[n.Number] = info
			continue
		}
		// More force pushes than one timeline page holds: load it on its own.
		info, err := g.PullRequest(ctx, PRRef{Owner: owner, Repo: repo, Number: n.Number}, since[n.Number])
		if err != nil {
			return err
		}
		infos[n.Number] = info
	}
	return nil
}

// pullRequestsQuery loads numbers, each with the force pushes created after
// its $since<number>.
func pullRequestsQuery(numbers []int) string {
	var b strings.Builder
	b.WriteString("query($owner: String!, $repo: String!")
	for _, n := range numbers {
		fmt.Fprintf(&b, ", $since%d: DateTime", n)
	}
	b.WriteString(") {\n  repository(owner: $owner, name: $repo) {\n")
	for _, n := range numbers {
		fmt.Fprintf(&b, "    pr%d: pullRequest(number: %d) { ...PR %s }\n", n, n, timelineField("null", fmt.Sprintf("$since%d", n)))
	}
	b.WriteString("  }\n}")
	b.WriteString(prFragment)
	return b.String()
}

// unresolvedOnly drops from err, the error of a query of aliased pull
// requests, the numbers GitHub does not resolve: those only null their own
// alias. Any other error may have cut the data short, so it stays.
func unresolvedOnly(err error) error {
	var gerrs GQLErrors
	if !errors.As(err, &gerrs) {
		return err
	}
	gerrs = slices.DeleteFunc(gerrs, func(e gqlError) bool { return e.Type == "NOT_FOUND" && len(e.Path) == 2 })
	if len(gerrs) > 0 {
		return gerrs
	}
	return nil
}

// dateTime is t as a GraphQL DateTime, null when zero.
func dateTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339)
}

// OpenPullRequests lists the open pull requests of a repository, most recently
// updated first: their numbers, paged in creation order, which stays put while
// pull requests get updated, then their summaries, all the batches at once.
func (g *GitHub) OpenPullRequests(ctx context.Context, owner, repo string) ([]PRSummary, error) {
	var numbers []int
	seen := map[int]bool{}
	vars := map[string]any{"owner": owner, "repo": repo}
	for {
		var data struct {
			Repository *struct {
				PullRequests struct {
					PageInfo gqlPageInfo
					Nodes    []struct{ Number int }
				}
			}
		}
		if err := g.graphql(ctx, openPullRequestsQuery, vars, &data); err != nil {
			return nil, err
		}
		if data.Repository == nil {
			return nil, fmt.Errorf("repository %s/%s not found", owner, repo)
		}
		list := data.Repository.PullRequests
		for _, n := range list.Nodes {
			// A pull request opened while paging can shift a page and show up twice.
			if !seen[n.Number] {
				seen[n.Number] = true
				numbers = append(numbers, n.Number)
			}
		}
		if !list.PageInfo.HasNextPage {
			break
		}
		vars["cursor"] = list.PageInfo.EndCursor
	}
	sums, err := g.summaries(ctx, owner, repo, numbers)
	if err != nil {
		return nil, err
	}
	var prs []PRSummary
	for _, n := range numbers {
		if s, ok := sums[n]; ok {
			prs = append(prs, s)
		}
	}
	slices.SortStableFunc(prs, func(a, b PRSummary) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return prs, nil
}

// UpdatedPullRequests lists the pull requests of a repository updated since
// the given time, in any state, most recently updated first, and maybe a few
// updated before. Only the open ones have a whole summary: the others just
// tell their number, state and last update. An open one GitHub no longer
// resolves when asked for its summary is left out.
func (g *GitHub) UpdatedPullRequests(ctx context.Context, owner, repo string, since time.Time) ([]PRSummary, error) {
	var prs []PRSummary
	var open []int
	seen := map[int]bool{}
	vars := map[string]any{"owner": owner, "repo": repo}
	for {
		var data struct {
			Repository *struct {
				PullRequests struct {
					PageInfo gqlPageInfo
					Nodes    []struct {
						Number    int
						State     string
						UpdatedAt time.Time
					}
				}
			}
		}
		if err := g.graphql(ctx, updatedPullRequestsQuery, vars, &data); err != nil {
			return nil, err
		}
		if data.Repository == nil {
			return nil, fmt.Errorf("repository %s/%s not found", owner, repo)
		}
		list := data.Repository.PullRequests
		for _, n := range list.Nodes {
			// One updated while paging moves to the front and may show up twice.
			if seen[n.Number] {
				continue
			}
			seen[n.Number] = true
			prs = append(prs, PRSummary{Number: n.Number, State: n.State, UpdatedAt: n.UpdatedAt})
			if n.State == "OPEN" {
				open = append(open, n.Number)
			}
		}
		if !list.PageInfo.HasNextPage || len(list.Nodes) == 0 || list.Nodes[len(list.Nodes)-1].UpdatedAt.Before(since) {
			break
		}
		vars["cursor"] = list.PageInfo.EndCursor
	}
	sums, err := g.summaries(ctx, owner, repo, open)
	if err != nil {
		return nil, err
	}
	var out []PRSummary
	for _, p := range prs {
		if p.State != "OPEN" {
			out = append(out, p)
		} else if s, ok := sums[p.Number]; ok {
			out = append(out, s)
		}
	}
	return out, nil
}

// summaries loads the summaries of numbers, summaryBatch per query, all the
// queries at once. Numbers GitHub does not resolve are left out.
func (g *GitHub) summaries(ctx context.Context, owner, repo string, numbers []int) (map[int]PRSummary, error) {
	chunks := slices.Collect(slices.Chunk(numbers, summaryBatch))
	got := make([]map[int]PRSummary, len(chunks))
	errs := make([]error, len(chunks))
	var wg sync.WaitGroup
	for i, chunk := range chunks {
		wg.Go(func() {
			got[i] = map[int]PRSummary{}
			errs[i] = g.summaryBatch(ctx, owner, repo, chunk, got[i])
		})
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	sums := map[int]PRSummary{}
	for _, m := range got {
		maps.Copy(sums, m)
	}
	return sums, nil
}

// summaryBatch loads the summaries of numbers with one query into sums, and
// in halves when their force pushes or review requests reach the timeline
// limit.
func (g *GitHub) summaryBatch(ctx context.Context, owner, repo string, numbers []int, sums map[int]PRSummary) error {
	var data struct {
		Repository map[string]json.RawMessage
	}
	vars := map[string]any{"owner": owner, "repo": repo}
	if err := unresolvedOnly(g.graphql(ctx, summariesQuery(numbers), vars, &data)); err != nil {
		return err
	}
	if data.Repository == nil {
		return fmt.Errorf("repository %s/%s not found", owner, repo)
	}
	var trunk struct{ Name string }
	if raw, ok := data.Repository["defaultBranchRef"]; ok {
		if err := json.Unmarshal(raw, &trunk); err != nil {
			return fmt.Errorf("github: decode data: %w", err)
		}
	}
	var nodes []GQLSummary
	for _, n := range numbers {
		raw, ok := data.Repository[fmt.Sprintf("pr%d", n)]
		if !ok {
			continue
		}
		var node *GQLSummary
		if err := json.Unmarshal(raw, &node); err != nil {
			return fmt.Errorf("github: decode data: %w", err)
		}
		if node != nil {
			nodes = append(nodes, *node)
		}
	}
	if timelineEvents(nodes) >= timelineLimit && len(numbers) > 1 {
		if err := g.summaryBatch(ctx, owner, repo, numbers[:len(numbers)/2], sums); err != nil {
			return err
		}
		return g.summaryBatch(ctx, owner, repo, numbers[len(numbers)/2:], sums)
	}
	for _, n := range nodes {
		sums[n.Number] = n.Summary(trunk.Name)
	}
	return nil
}

const ViewerQuery = `query { viewer { login } }`

const viewerTeamsQuery = `query($org: String!, $login: String!, $cursor: String) {
  organization(login: $org) {
    teams(first: 100, after: $cursor, userLogins: [$login]) {
      pageInfo { hasNextPage endCursor }
      nodes { slug ancestors(first: 20) { nodes { slug } } }
    }
  }
}`

// Viewer is who the token acts as on GitHub, and the teams of an
// organization they are in.
type Viewer struct {
	Login string `json:"login"`
	// Teams are, as org/slug, the teams they are a member of, then the teams
	// above those, which they are a member of through them.
	Teams []string `json:"teams"`
	// TeamsError says why the teams could not be read: the token may lack
	// the read:org scope, or the organization's single sign-on.
	TeamsError string `json:"teamsError,omitempty"`
}

// Viewer tells who the token acts as and the teams they are in of org,
// none when org is a user.
func (g *GitHub) Viewer(ctx context.Context, org string) (Viewer, error) {
	var me struct{ Viewer gqlLogin }
	if err := g.graphql(ctx, ViewerQuery, map[string]any{}, &me); err != nil {
		return Viewer{}, err
	}
	v := Viewer{Login: me.Viewer.Login, Teams: []string{}}
	var above []string
	vars := map[string]any{"org": org, "login": v.Login}
	for {
		var data struct {
			Organization *struct {
				Teams struct {
					PageInfo gqlPageInfo
					Nodes    []struct {
						Slug      string
						Ancestors struct{ Nodes []struct{ Slug string } }
					}
				}
			}
		}
		err := g.graphql(ctx, viewerTeamsQuery, vars, &data)
		var gerrs GQLErrors
		switch {
		case errors.As(err, &gerrs) && !slices.ContainsFunc(gerrs, func(e gqlError) bool { return e.Type != "NOT_FOUND" }):
			return v, nil // a user, not an organization
		case errors.As(err, &gerrs):
			v.TeamsError = gerrs.Error()
			return v, nil
		case err != nil:
			return Viewer{}, err
		case data.Organization == nil:
			return v, nil
		}
		teams := data.Organization.Teams
		for _, t := range teams.Nodes {
			v.Teams = append(v.Teams, org+"/"+t.Slug)
			for _, a := range t.Ancestors.Nodes {
				above = append(above, org+"/"+a.Slug)
			}
		}
		if !teams.PageInfo.HasNextPage {
			v.Teams = git.Union(v.Teams, above)
			return v, nil
		}
		vars["cursor"] = teams.PageInfo.EndCursor
	}
}

const viewedFilesQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id headRefOid
      files(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`

// ViewedFiles is what GitHub keeps of the token's Viewed marks on a pull
// request, whose node id is ID, at the head it names: VIEWED, UNVIEWED or
// DISMISSED (viewed, then changed by a push) by path.
type ViewedFiles struct {
	ID, Head string
	States   map[string]string
}

// viewedBatch bounds how many files one request marks or unmarks viewed.
const viewedBatch = 50

// ViewedFiles reads the Viewed marks of every file of a pull request.
func (g *GitHub) ViewedFiles(ctx context.Context, ref PRRef) (ViewedFiles, error) {
	v := ViewedFiles{States: map[string]string{}}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	for {
		var data struct {
			Repository struct {
				PullRequest *struct {
					ID, HeadRefOid string
					Files          struct {
						PageInfo gqlPageInfo
						Nodes    []struct{ Path, ViewerViewedState string }
					}
				}
			}
		}
		if err := g.graphql(ctx, viewedFilesQuery, vars, &data); err != nil {
			return ViewedFiles{}, err
		}
		pr := data.Repository.PullRequest
		switch {
		case pr == nil:
			return ViewedFiles{}, fmt.Errorf("github: %s not found", ref.Key())
		case v.Head != "" && pr.HeadRefOid != v.Head:
			return ViewedFiles{}, errors.New("github: the pull request was pushed to while its files were read")
		}
		v.ID, v.Head = pr.ID, pr.HeadRefOid
		for _, f := range pr.Files.Nodes {
			v.States[f.Path] = f.ViewerViewedState
		}
		if !pr.Files.PageInfo.HasNextPage {
			return v, nil
		}
		vars["cursor"] = pr.Files.PageInfo.EndCursor
	}
}

// MarkViewed marks paths of the pull request with node id viewed on GitHub,
// or unmarks them, and returns the head GitHub marked them at: GitHub
// takes no head, it marks the files as its head has them.
func (g *GitHub) MarkViewed(ctx context.Context, id string, paths []string, on bool) (string, error) {
	field := "unmarkFileAsViewed"
	if on {
		field = "markFileAsViewed"
	}
	var head string
	for batch := range slices.Chunk(paths, viewedBatch) {
		var b strings.Builder
		vars := map[string]any{"id": id}
		b.WriteString("mutation($id: ID!")
		for i, p := range batch {
			fmt.Fprintf(&b, ", $p%d: String!", i)
			vars[fmt.Sprintf("p%d", i)] = p
		}
		b.WriteString(") {\n")
		for i := range batch {
			fmt.Fprintf(&b, "  f%d: %s(input: {pullRequestId: $id, path: $p%d}) { pullRequest { headRefOid } }\n", i, field, i)
		}
		b.WriteString("}")
		var data map[string]*struct{ PullRequest struct{ HeadRefOid string } }
		if err := g.graphql(ctx, b.String(), vars, &data); err != nil {
			return "", err
		}
		if last := data[fmt.Sprintf("f%d", len(batch)-1)]; last != nil {
			head = last.PullRequest.HeadRefOid
		}
	}
	return head, nil
}

const reviewThreadsQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id path line originalLine startLine originalStartLine diffSide isResolved isOutdated subjectType
          viewerCanReply viewerCanResolve viewerCanUnresolve
          comments(first: 100) { totalCount nodes { id author { login __typename } body bodyHTML createdAt state url diffHunk originalCommit { oid } } }
        }
      }
    }
  }
}`

// Thread is a review thread of a pull request on GitHub, with its first 100
// comments.
type Thread struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Line     int    `json:"line,omitempty"` // none when outdated or on the file
	OrigLine int    `json:"originalLine,omitempty"`
	// StartLine and OrigStartLine start a thread on a range of lines.
	StartLine     int    `json:"startLine,omitempty"`
	OrigStartLine int    `json:"originalStartLine,omitempty"`
	Side          string `json:"side"` // LEFT or RIGHT
	File          bool   `json:"file,omitempty"`
	Resolved      bool   `json:"resolved,omitempty"`
	Outdated      bool   `json:"outdated,omitempty"`
	CanReply      bool   `json:"canReply,omitempty"`
	// CanResolve and CanUnresolve tell whether GitHub lets the token's user
	// resolve the thread, or unresolve it.
	CanResolve   bool `json:"canResolve,omitempty"`
	CanUnresolve bool `json:"canUnresolve,omitempty"`
	// Commit is the commit the thread was written on, from its first
	// comment: OrigLine and OrigStartLine number the lines of that commit
	// on the right side, and of its merge base on the left.
	Commit string `json:"commit,omitempty"`
	// Hunk is the diff GitHub quotes over the thread, from its first
	// comment: the hunk's lines up to the last one it is on.
	Hunk string `json:"hunk,omitempty"`
	// Comments are the thread's first comments and More counts the others.
	Comments []ThreadComment `json:"comments"`
	More     int             `json:"more,omitempty"`
	// Touched, for an open thread, tells whether the latest revision
	// changed its lines since Commit (markTouched).
	Touched *Touch `json:"touched,omitempty"`
}

// ThreadComment is a comment of a review thread. Author is empty for a
// deleted account, Bot is set when an app wrote it, as Copilot's reviewer,
// and Pending is set while it is in a review the token's user has not
// submitted, which only they see. Body is the Markdown as written and
// BodyHTML the HTML GitHub renders from it, sanitized by GitHub and again
// by the page before it shows it.
type ThreadComment struct {
	ID       string    `json:"id"`
	Author   string    `json:"author"`
	Bot      bool      `json:"bot,omitempty"`
	Body     string    `json:"body"`
	BodyHTML string    `json:"bodyHTML,omitempty"`
	At       time.Time `json:"at"`
	Pending  bool      `json:"pending,omitempty"`
	URL      string    `json:"url"`
}

// ReviewThreads reads the review threads of a pull request.
func (g *GitHub) ReviewThreads(ctx context.Context, ref PRRef) ([]Thread, error) {
	threads := []Thread{}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	for {
		var data struct {
			Repository struct {
				PullRequest *struct {
					ReviewThreads struct {
						PageInfo gqlPageInfo
						Nodes    []struct {
							ID, Path, DiffSide, SubjectType        string
							Line, OriginalLine                     int
							StartLine, OriginalStartLine           int
							IsResolved, IsOutdated, ViewerCanReply bool
							ViewerCanResolve, ViewerCanUnresolve   bool
							Comments                               struct {
								TotalCount int
								Nodes      []struct {
									ID, Body, BodyHTML, State, URL, DiffHunk string
									Author                                   *struct {
										Login    string
										Typename string `json:"__typename"`
									}
									CreatedAt      time.Time
									OriginalCommit *struct{ Oid string }
								}
							}
						}
					}
				}
			}
		}
		if err := g.graphql(ctx, reviewThreadsQuery, vars, &data); err != nil {
			return nil, err
		}
		pr := data.Repository.PullRequest
		if pr == nil {
			return nil, fmt.Errorf("github: %s not found", ref.Key())
		}
		for _, n := range pr.ReviewThreads.Nodes {
			t := Thread{
				ID: n.ID, Path: n.Path, Line: n.Line, OrigLine: n.OriginalLine, StartLine: n.StartLine, OrigStartLine: n.OriginalStartLine, Side: n.DiffSide, File: n.SubjectType == "FILE",
				Resolved: n.IsResolved, Outdated: n.IsOutdated, CanReply: n.ViewerCanReply, CanResolve: n.ViewerCanResolve, CanUnresolve: n.ViewerCanUnresolve,
				Comments: []ThreadComment{}, More: n.Comments.TotalCount - len(n.Comments.Nodes),
			}
			// A thread on the file reads line 1.
			if t.File {
				t.Line, t.OrigLine, t.StartLine, t.OrigStartLine = 0, 0, 0, 0
			}
			if len(n.Comments.Nodes) > 0 {
				first := n.Comments.Nodes[0]
				t.Hunk = first.DiffHunk
				if first.OriginalCommit != nil {
					t.Commit = first.OriginalCommit.Oid
				}
			}
			for _, c := range n.Comments.Nodes {
				tc := ThreadComment{ID: c.ID, Body: c.Body, BodyHTML: c.BodyHTML, At: c.CreatedAt, Pending: c.State == "PENDING", URL: c.URL}
				if c.Author != nil {
					tc.Author, tc.Bot = c.Author.Login, c.Author.Typename == "Bot"
				}
				t.Comments = append(t.Comments, tc)
			}
			threads = append(threads, t)
		}
		if !pr.ReviewThreads.PageInfo.HasNextPage {
			return threads, nil
		}
		vars["cursor"] = pr.ReviewThreads.PageInfo.EndCursor
	}
}

// ThreadState is whether a review thread is resolved, and whether GitHub
// lets the token's user resolve it, or unresolve it.
type ThreadState struct {
	Resolved     bool `json:"resolved"`
	CanResolve   bool `json:"canResolve"`
	CanUnresolve bool `json:"canUnresolve"`
}

// ResolveThread resolves the review thread with node id on GitHub, or
// unresolves it, and returns its state after.
func (g *GitHub) ResolveThread(ctx context.Context, id string, resolve bool) (ThreadState, error) {
	field := "unresolveReviewThread"
	if resolve {
		field = "resolveReviewThread"
	}
	query := "mutation($id: ID!) {\n  " + field + "(input: {threadId: $id}) { thread { isResolved viewerCanResolve viewerCanUnresolve } }\n}"
	var data map[string]*struct {
		Thread *struct{ IsResolved, ViewerCanResolve, ViewerCanUnresolve bool }
	}
	if err := g.graphql(ctx, query, map[string]any{"id": id}, &data); err != nil {
		return ThreadState{}, err
	}
	got := data[field]
	if got == nil || got.Thread == nil {
		return ThreadState{}, errors.New("github: the thread was not changed")
	}
	return ThreadState{Resolved: got.Thread.IsResolved, CanResolve: got.Thread.ViewerCanResolve, CanUnresolve: got.Thread.ViewerCanUnresolve}, nil
}

const reviewTargetQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id headRefOid baseRefOid viewerDidAuthor
      reviews(states: [PENDING], first: 1) { nodes { viewerDidAuthor } }
    }
  }
}`

// ReviewTarget is what posting a review needs to know of the pull request on
// GitHub: its node id, head and base, whether the token's user opened it,
// and whether they have a review of it pending, which only they see.
type ReviewTarget struct {
	ID, Head, Base    string
	Authored, Pending bool
}

// ReviewTarget reads what posting a review of a pull request needs to know.
func (g *GitHub) ReviewTarget(ctx context.Context, ref PRRef) (ReviewTarget, error) {
	var data struct {
		Repository struct {
			PullRequest *struct {
				ID, HeadRefOid, BaseRefOid string
				ViewerDidAuthor            bool
				Reviews                    struct {
					Nodes []struct{ ViewerDidAuthor bool }
				}
			}
		}
	}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	if err := g.graphql(ctx, reviewTargetQuery, vars, &data); err != nil {
		return ReviewTarget{}, err
	}
	pr := data.Repository.PullRequest
	if pr == nil {
		return ReviewTarget{}, fmt.Errorf("github: %s not found", ref.Key())
	}
	target := ReviewTarget{ID: pr.ID, Head: pr.HeadRefOid, Base: pr.BaseRefOid, Authored: pr.ViewerDidAuthor}
	for _, r := range pr.Reviews.Nodes {
		target.Pending = target.Pending || r.ViewerDidAuthor
	}
	return target, nil
}

const startReviewMutation = `mutation($id: ID!, $head: GitObjectID!) {
  addPullRequestReview(input: {pullRequestId: $id, commitOID: $head}) { pullRequestReview { id } }
}`

// StartReview starts a pending review of the pull request with node id at
// its commit head, and returns the review's node id.
func (g *GitHub) StartReview(ctx context.Context, id, head string) (string, error) {
	var data struct {
		AddPullRequestReview *struct{ PullRequestReview *struct{ ID string } }
	}
	if err := g.graphql(ctx, startReviewMutation, map[string]any{"id": id, "head": head}, &data); err != nil {
		return "", err
	}
	if data.AddPullRequestReview == nil || data.AddPullRequestReview.PullRequestReview == nil {
		return "", errors.New("github: the review was not started")
	}
	return data.AddPullRequestReview.PullRequestReview.ID, nil
}

// ReviewComment is a comment to add to a pending review: a reply to the
// thread with node id Thread, or else a new thread on Path, on its line Line
// on Side, or on the whole file when Line is 0.
type ReviewComment struct {
	Path, Side, Thread, Body string
	Line, StartLine          int // StartLine starts a range of lines on Side
}

// reviewBatch bounds how many comments one request adds to a review: GitHub
// ends a request that takes longer than 10 seconds.
const reviewBatch = 20

// ErrNotTaken is a comment GitHub answered null for, without an error: a
// line outside its diff, for one.
var ErrNotTaken = errors.New("github: not taken")

// AddReviewComments adds comments to the pending review with node id review,
// reviewBatch per request. It returns why GitHub did not take some of them,
// by index, and the heads of the pull request it put the line comments on.
func (g *GitHub) AddReviewComments(ctx context.Context, review string, comments []ReviewComment) (refused map[int]error, heads []string, err error) {
	refused = map[int]error{}
	for start := 0; start < len(comments); start += reviewBatch {
		batch := comments[start:min(start+reviewBatch, len(comments))]
		var params, fields []string
		vars := map[string]any{}
		for i, c := range batch {
			alias := fmt.Sprintf("a%d", i)
			if c.Thread != "" {
				params = append(params, "$"+alias+": AddPullRequestReviewThreadReplyInput!")
				fields = append(fields, "  "+alias+": addPullRequestReviewThreadReply(input: $"+alias+") { comment { id } }")
				vars[alias] = map[string]any{"pullRequestReviewId": review, "pullRequestReviewThreadId": c.Thread, "body": c.Body}
				continue
			}
			params = append(params, "$"+alias+": AddPullRequestReviewThreadInput!")
			fields = append(fields, "  "+alias+": addPullRequestReviewThread(input: $"+alias+") { thread { id pullRequest { headRefOid } } }")
			input := map[string]any{"pullRequestReviewId": review, "path": c.Path, "body": c.Body}
			if c.Line > 0 {
				input["line"], input["side"] = c.Line, c.Side
				if c.StartLine > 0 {
					input["startLine"], input["startSide"] = c.StartLine, c.Side
				}
			} else {
				input["subjectType"] = "FILE"
			}
			vars[alias] = input
		}
		query := "mutation(" + strings.Join(params, ", ") + ") {\n" + strings.Join(fields, "\n") + "\n}"
		var data map[string]*struct {
			Thread  *struct{ PullRequest struct{ HeadRefOid string } }
			Comment *struct{ ID string }
		}
		err := g.graphql(ctx, query, vars, &data)
		// An error on an alias refuses its comment; any other fails them all.
		var gerrs GQLErrors
		if err != nil && !errors.As(err, &gerrs) {
			return nil, nil, err
		}
		for _, e := range gerrs {
			i := aliasIndex(e.Path, len(batch))
			if i < 0 {
				return nil, nil, gerrs
			}
			refused[start+i] = GQLErrors{e}
		}
		for i, c := range batch {
			if refused[start+i] != nil {
				continue
			}
			switch a := data[fmt.Sprintf("a%d", i)]; {
			case a == nil || c.Thread == "" && a.Thread == nil || c.Thread != "" && a.Comment == nil:
				refused[start+i] = ErrNotTaken
			case c.Line > 0:
				heads = append(heads, a.Thread.PullRequest.HeadRefOid)
			}
		}
	}
	return refused, heads, nil
}

// aliasIndex is the index of the alias "aN" an error path starts with, below
// n, or -1.
func aliasIndex(path []any, n int) int {
	if len(path) == 0 {
		return -1
	}
	s, _ := path[0].(string)
	i, err := strconv.Atoi(strings.TrimPrefix(s, "a"))
	if !strings.HasPrefix(s, "a") || err != nil || i < 0 || i >= n {
		return -1
	}
	return i
}

const submitReviewMutation = `mutation($id: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: {pullRequestReviewId: $id, event: $event, body: $body}) { pullRequestReview { url } }
}`

// SubmitReview submits the pending review with node id with its verdict
// event and text body, and returns its URL.
func (g *GitHub) SubmitReview(ctx context.Context, id, event, body string) (string, error) {
	var data struct {
		SubmitPullRequestReview *struct{ PullRequestReview *struct{ URL string } }
	}
	if err := g.graphql(ctx, submitReviewMutation, map[string]any{"id": id, "event": event, "body": body}, &data); err != nil {
		return "", err
	}
	if data.SubmitPullRequestReview == nil || data.SubmitPullRequestReview.PullRequestReview == nil {
		return "", errors.New("github: the review was not submitted")
	}
	return data.SubmitPullRequestReview.PullRequestReview.URL, nil
}

const reviewStateQuery = `query($id: ID!) { node(id: $id) { ... on PullRequestReview { state url } } }`

// ReviewState reads the state of the review with node id, PENDING until it
// is submitted, and its URL. A review that is gone has no state.
func (g *GitHub) ReviewState(ctx context.Context, id string) (state, url string, err error) {
	var data struct{ Node *struct{ State, URL string } }
	err = g.graphql(ctx, reviewStateQuery, map[string]any{"id": id}, &data)
	var gerrs GQLErrors
	switch {
	case errors.As(err, &gerrs) && !slices.ContainsFunc(gerrs, func(e gqlError) bool { return e.Type != "NOT_FOUND" }):
		return "", "", nil
	case err != nil:
		return "", "", err
	case data.Node == nil:
		return "", "", nil
	}
	return data.Node.State, data.Node.URL, nil
}

const deleteReviewMutation = `mutation($id: ID!) {
  deletePullRequestReview(input: {pullRequestReviewId: $id}) { pullRequestReview { id } }
}`

// DeleteReview deletes the pending review with node id, and its comments.
func (g *GitHub) DeleteReview(ctx context.Context, id string) error {
	var data struct{ DeletePullRequestReview *struct{} }
	if err := g.graphql(ctx, deleteReviewMutation, map[string]any{"id": id}, &data); err != nil {
		return err
	}
	if data.DeletePullRequestReview == nil {
		return errors.New("github: the review was not deleted")
	}
	return nil
}

func login(l *gqlLogin) string {
	if l == nil {
		return ""
	}
	return l.Login
}

// graphql runs a query and decodes its data into out. GraphQL can return data
// and errors together, so out may be filled even when an error comes back.
func (g *GitHub) graphql(ctx context.Context, query string, vars map[string]any, out any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": vars})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.Endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := g.client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return &StatusError{Code: resp.StatusCode, msg: fmt.Sprintf("github: %s: %s", resp.Status, bytes.TrimSpace(msg))}
	}
	var envelope struct {
		Data   json.RawMessage
		Errors GQLErrors
	}
	if err := json.NewDecoder(resp.Body).Decode(&envelope); err != nil {
		return fmt.Errorf("github: decode response: %w", err)
	}
	if len(envelope.Data) > 0 {
		if err := json.Unmarshal(envelope.Data, out); err != nil {
			return fmt.Errorf("github: decode data: %w", err)
		}
	}
	if len(envelope.Errors) > 0 {
		return envelope.Errors
	}
	return nil
}

// githubToken takes the token from GH_TOKEN or GITHUB_TOKEN, else from the gh CLI.
// rest answers a GET of the REST API at the path made of elems into out.
func (g *GitHub) rest(ctx context.Context, out any, elems ...string) error {
	_, err := g.restIfChanged(ctx, "", out, elems...)
	return err
}

// restIfChanged is rest with a conditional request: given the ETag of an
// earlier answer, it reads nothing into out when GitHub answers 304 Not
// Modified, which costs no rate limit. It returns the ETag of the answer,
// the one given on a 304.
func (g *GitHub) restIfChanged(ctx context.Context, etag string, out any, elems ...string) (string, error) {
	u, err := url.JoinPath(g.RESTEndpoint, elems...)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil) //nolint:gosec // G704: the host is GitHub's API; the path is built from validated names and numbers
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := g.client.Do(req) //nolint:gosec // G704: see the request above
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if etag != "" && resp.StatusCode == http.StatusNotModified {
		return etag, nil
	}
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", &StatusError{Code: resp.StatusCode, msg: fmt.Sprintf("github: %s: %s", resp.Status, bytes.TrimSpace(msg))}
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return "", fmt.Errorf("github: decode response: %w", err)
	}
	return resp.Header.Get("ETag"), nil
}

// Markdown is the text of a file rendered as HTML by GitHub, in its markdown
// mode, as its file view renders one: the gfm mode is for comments and makes
// every line break a <br>, which breaks the paragraphs of a hard-wrapped
// document. It changes nothing, though it is a POST: GitHub takes the text in
// the body.
func (g *GitHub) Markdown(ctx context.Context, text string) (string, error) {
	body, err := json.Marshal(map[string]string{"text": text, "mode": "markdown"})
	if err != nil {
		return "", err
	}
	u, err := url.JoinPath(g.RESTEndpoint, "markdown")
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body)) //nolint:gosec // G704: the host is GitHub's API
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Content-Type", "application/json")
	resp, err := g.client.Do(req) //nolint:gosec // G704: see the request above
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", &StatusError{Code: resp.StatusCode, msg: fmt.Sprintf("github: %s: %s", resp.Status, bytes.TrimSpace(msg))}
	}
	html, err := io.ReadAll(io.LimitReader(resp.Body, maxMarkdownHTML))
	return string(html), err
}

// maxMarkdownHTML caps the HTML of a rendered file that dejadiff reads.
const maxMarkdownHTML = 16 << 20

// PRChange is what GitHub has of a pull request now, by the ETag of an
// earlier answer: Changed is false when GitHub answered that nothing changed
// since, and then Head and UpdatedAt are not read.
type PRChange struct {
	ETag      string
	Changed   bool
	Head      string
	UpdatedAt time.Time
}

// PullRequestChange asks GitHub whether a pull request changed since the
// answer whose ETag is given, any when none is. A push, a comment, a review
// or an edit of it changes it; an unchanged one costs no rate limit, so an
// open page can ask often.
func (g *GitHub) PullRequestChange(ctx context.Context, ref PRRef, etag string) (PRChange, error) {
	var pr struct {
		Head      struct{ SHA string }
		UpdatedAt time.Time `json:"updated_at"`
	}
	tag, err := g.restIfChanged(ctx, etag, &pr, "repos", ref.Owner, ref.Repo, "pulls", strconv.Itoa(ref.Number))
	if err != nil {
		return PRChange{}, err
	}
	if etag != "" && tag == etag {
		return PRChange{ETag: tag}, nil
	}
	return PRChange{ETag: tag, Changed: true, Head: pr.Head.SHA, UpdatedAt: pr.UpdatedAt}, nil
}

func Token(ctx context.Context) (string, error) {
	for _, key := range []string{"GH_TOKEN", "GITHUB_TOKEN"} {
		if v := os.Getenv(key); v != "" {
			return v, nil
		}
	}
	out, err := exec.CommandContext(ctx, "gh", "auth", "token").Output()
	if err != nil {
		return "", fmt.Errorf("no GitHub token: set GH_TOKEN or run `gh auth login` (%w)", err)
	}
	return strings.TrimSpace(string(out)), nil
}

// Touch tells whether the author changed the lines an open review thread is
// on, or the touchContext lines around them, from the revision the thread
// was started on to the latest revision.
type Touch struct {
	Changed bool `json:"changed"`
	// Since is the revision the thread was started on.
	Since int `json:"since"`
	// Path is the file's path at the latest revision when it was renamed
	// since, and Deleted says it is gone there.
	Path    string `json:"path,omitempty"`
	Deleted bool   `json:"deleted,omitempty"`
}

// SameEvent tells whether k is the force push p, maybe listed when GitHub
// still had a commit p lacks. The actor is left out: a renamed or deleted
// account changes it.
func (p ForcePush) SameEvent(k ForcePush) bool {
	return p.At.Equal(k.At) && (p.Before == "" || p.Before == k.Before) && (p.After == "" || p.After == k.After)
}
