package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

const (
	graphqlURL = "https://api.github.com/graphql"
	// batchSize bounds how many pull requests one query loads.
	batchSize = 50
	// timelineLimit guards against a GitHub limit: a query gets at most 310
	// timeline events in all, and the rest are dropped without an error, with
	// filteredCount and hasNextPage describing the cut-short result. A query
	// whose events add up to this many is taken as cut short and made again
	// over fewer pull requests. Real results that big only cost one more query.
	timelineLimit = 250
	listPageSize  = 100
	// updatedPageSize is the first page of a listing of updated pull
	// requests, which is mostly asked for a few of them.
	updatedPageSize = 10
)

// GitHub is a minimal GraphQL client for the pull request data dejadiff needs.
type GitHub struct {
	token    string
	endpoint string
	client   *http.Client
}

func NewGitHub(token string) *GitHub {
	return &GitHub{token: token, endpoint: graphqlURL, client: &http.Client{Timeout: 30 * time.Second}}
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
	BaseRef, BaseOID          string
	HeadRef, HeadOID          string
	ForcePushes               []ForcePush
	BasePushes                []ForcePush
}

// baseTips are the commits a base branch pointed to around its force pushes:
// where old revisions of a stacked pull request forked.
func baseTips(pushes []ForcePush) []string {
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
	// ForcePushes counts the head force pushes, so a branch force-pushed back
	// to the same commit still shows as changed.
	ForcePushes int `json:"forcePushes"`
	// CrossRepo is set when the head branch lives in a fork, where no pull
	// request of the repository can be based on it, and DefaultHead when it
	// is the default branch of the repository, which is no stack's.
	CrossRepo   bool `json:"crossRepo,omitempty"`
	DefaultHead bool `json:"defaultHead,omitempty"`
}

// prFragment selects the pull request fields a sync needs, and Events its
// force pushes, through timelineField.
const prFragment = `
fragment PR on PullRequest {
  number title url state isDraft
  author { login }
  labels(first: 50) { nodes { name color } }
  baseRefName baseRefOid headRefName headRefOid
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
  number title url state isDraft updatedAt author { login } baseRefName headRefName headRefOid isCrossRepository
  labels(first: 50) { nodes { name color } }
  timelineItems(itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { filteredCount }
}`

const openPullRequestsQuery = `query($owner: String!, $repo: String!, $first: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    pullRequests(states: OPEN, first: $first, after: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...Summary }
    }
  }
}` + summaryFragment

const updatedPullRequestsQuery = `query($owner: String!, $repo: String!, $first: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    defaultBranchRef { name }
    pullRequests(first: $first, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...Summary }
    }
  }
}` + summaryFragment

type gqlLogin struct{ Login string }

// gqlError is one entry of the errors of a GraphQL response.
type gqlError struct {
	Type    string
	Path    []any
	Message string
}

type gqlErrors []gqlError

func (e gqlErrors) Error() string { return "github: " + e[0].Message }

type gqlOID struct{ OID string }

type gqlLabels struct{ Nodes []Label }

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
	BaseRefName, BaseRefOid string
	HeadRefName, HeadRefOid string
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
	info.Author, info.Labels = login(n.Author), n.Labels.Nodes
	info.BaseRef, info.BaseOID = n.BaseRefName, n.BaseRefOid
	info.HeadRef, info.HeadOID = n.HeadRefName, n.HeadRefOid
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
	err := g.graphql(ctx, pullRequestsQuery(numbers), vars, &data)
	// An unresolved number only nulls its own alias. Any other error may have
	// cut the data short, so the batch fails and gets retried later.
	var gerrs gqlErrors
	if errors.As(err, &gerrs) {
		gerrs = slices.DeleteFunc(gerrs, func(e gqlError) bool { return e.Type == "NOT_FOUND" && len(e.Path) == 2 })
		if len(gerrs) > 0 {
			return gerrs
		}
	} else if err != nil {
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

// dateTime is t as a GraphQL DateTime, null when zero.
func dateTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339)
}

// OpenPullRequests lists the open pull requests of a repository, most recently
// updated first. It pages in creation order, which stays put while pull
// requests get updated, and sorts afterwards.
func (g *GitHub) OpenPullRequests(ctx context.Context, owner, repo string) ([]PRSummary, error) {
	prs, err := g.listPullRequests(ctx, openPullRequestsQuery, owner, repo, listPageSize, func([]PRSummary) bool { return true })
	if err != nil {
		return nil, err
	}
	slices.SortStableFunc(prs, func(a, b PRSummary) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return prs, nil
}

// UpdatedPullRequests lists the pull requests of a repository updated since
// the given time, in any state, most recently updated first, and maybe a few
// updated before.
func (g *GitHub) UpdatedPullRequests(ctx context.Context, owner, repo string, since time.Time) ([]PRSummary, error) {
	return g.listPullRequests(ctx, updatedPullRequestsQuery, owner, repo, updatedPageSize, func(page []PRSummary) bool {
		return len(page) > 0 && !page[len(page)-1].UpdatedAt.Before(since)
	})
}

// listPullRequests pages through a listing of pull requests, starting with
// pages of pageSize and doubling up to listPageSize, while more says so of
// the last page. A page whose force push counts reach the timeline limit is
// read again in smaller pages.
func (g *GitHub) listPullRequests(ctx context.Context, query, owner, repo string, pageSize int, more func(page []PRSummary) bool) ([]PRSummary, error) {
	var prs []PRSummary
	seen := map[int]bool{}
	vars := map[string]any{"owner": owner, "repo": repo, "first": pageSize}
	for {
		var data struct {
			Repository *struct {
				DefaultBranchRef *struct{ Name string }
				PullRequests     struct {
					PageInfo gqlPageInfo
					Nodes    []struct {
						Number                   int
						Title, URL, State        string
						IsDraft                  bool
						UpdatedAt                time.Time
						Author                   *gqlLogin
						Labels                   gqlLabels
						BaseRefName, HeadRefName string
						HeadRefOid               string
						IsCrossRepository        bool
						TimelineItems            struct{ FilteredCount int }
					}
				}
			}
		}
		if err := g.graphql(ctx, query, vars, &data); err != nil {
			return nil, err
		}
		if data.Repository == nil {
			return nil, fmt.Errorf("repository %s/%s not found", owner, repo)
		}
		list := data.Repository.PullRequests
		events := 0
		for _, n := range list.Nodes {
			events += n.TimelineItems.FilteredCount
		}
		first := vars["first"].(int)
		if events >= timelineLimit && first > 1 {
			vars["first"] = first / 2
			continue
		}
		vars["first"] = min(first*2, listPageSize)
		trunk := ""
		if data.Repository.DefaultBranchRef != nil {
			trunk = data.Repository.DefaultBranchRef.Name
		}
		var page []PRSummary
		for _, n := range list.Nodes {
			page = append(page, PRSummary{
				Number: n.Number, Title: n.Title, URL: n.URL, State: n.State, Draft: n.IsDraft,
				Author: login(n.Author), UpdatedAt: n.UpdatedAt, BaseRef: n.BaseRefName, HeadRef: n.HeadRefName, HeadOID: n.HeadRefOid,
				Labels: n.Labels.Nodes, ForcePushes: n.TimelineItems.FilteredCount,
				CrossRepo: n.IsCrossRepository, DefaultHead: !n.IsCrossRepository && n.HeadRefName == trunk,
			})
			// A pull request opened or updated while paging can shift a page and show up twice.
			if !seen[n.Number] {
				seen[n.Number] = true
				prs = append(prs, page[len(page)-1])
			}
		}
		if !list.PageInfo.HasNextPage || !more(page) {
			return prs, nil
		}
		vars["cursor"] = list.PageInfo.EndCursor
	}
}

const viewerQuery = `query { viewer { login } }`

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
	if err := g.graphql(ctx, viewerQuery, map[string]any{}, &me); err != nil {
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
		var gerrs gqlErrors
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
			v.Teams = union(v.Teams, above)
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
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.endpoint, bytes.NewReader(body))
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
		return fmt.Errorf("github: %s: %s", resp.Status, bytes.TrimSpace(msg))
	}
	var envelope struct {
		Data   json.RawMessage
		Errors gqlErrors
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
func githubToken(ctx context.Context) (string, error) {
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
