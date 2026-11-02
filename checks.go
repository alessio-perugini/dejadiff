package main

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// actionsApp is the slug of the GitHub Actions app: its check runs are jobs,
// whose steps the REST API lists.
const actionsApp = "github-actions"

// Check is a check of the head of a pull request: a check run, or a commit
// status of the older kind. Result is pass, fail, wait while it runs, or skip,
// and Detail says what GitHub makes of it, such as "timed out". ID is the job
// of an Actions check, whose Steps lists them, and zero for the others.
type Check struct {
	ID      int64     `json:"id,omitempty"`
	Name    string    `json:"name"`
	URL     string    `json:"url,omitempty"`
	App     string    `json:"app,omitempty"`
	Result  string    `json:"result"`
	Detail  string    `json:"detail,omitempty"`
	Started time.Time `json:"started,omitzero"`
	Done    time.Time `json:"done,omitzero"`
}

// Step is a step of a job of an Actions check.
type Step struct {
	Number int    `json:"number"`
	Name   string `json:"name"`
	Result string `json:"result"`
	Detail string `json:"detail,omitempty"`
}

// checksQuery selects the checks of the last commit of a pull request, which
// is its head as GitHub has it now.
const checksQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { databaseId name detailsUrl status conclusion startedAt completedAt checkSuite { app { slug } } }
        ... on StatusContext { context targetUrl state }
      } } } } } }
    }
  }
}`

// gqlContext is a check run or a commit status of checksQuery.
type gqlContext struct {
	Typename           string `json:"__typename"`
	DatabaseID         int64
	Name, DetailsURL   string
	Status, Conclusion string
	StartedAt          *time.Time
	CompletedAt        *time.Time
	CheckSuite         *struct{ App *struct{ Slug string } }
	Context, TargetURL string
	State              string
}

// Checks lists the checks of the head of a pull request, the failing ones
// first, then those still running, the passing and the skipped ones.
func (g *GitHub) Checks(ctx context.Context, ref PRRef) ([]Check, error) {
	var data struct {
		Repository *struct {
			PullRequest *struct {
				Commits struct {
					Nodes []struct {
						Commit struct {
							StatusCheckRollup *struct {
								Contexts struct{ Nodes []gqlContext }
							}
						}
					}
				}
			}
		}
	}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	if err := g.graphql(ctx, checksQuery, vars, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return nil, fmt.Errorf("github: %s not found", ref.Key())
	}
	checks := []Check{}
	for _, c := range data.Repository.PullRequest.Commits.Nodes {
		if c.Commit.StatusCheckRollup == nil {
			continue
		}
		for _, n := range c.Commit.StatusCheckRollup.Contexts.Nodes {
			checks = append(checks, n.check())
		}
	}
	slices.SortStableFunc(checks, func(a, b Check) int {
		return cmp.Compare(resultRank(a.Result), resultRank(b.Result))
	})
	return checks, nil
}

// check is the Check a context stands for.
func (n gqlContext) check() Check {
	if n.Typename != "CheckRun" {
		result, detail := statusResult(n.State)
		return Check{Name: n.Context, URL: n.TargetURL, Result: result, Detail: detail}
	}
	result, detail := runResult(n.Status, n.Conclusion)
	c := Check{Name: n.Name, URL: n.DetailsURL, Result: result, Detail: detail}
	if n.CheckSuite != nil && n.CheckSuite.App != nil {
		c.App = n.CheckSuite.App.Slug
	}
	if c.App == actionsApp {
		c.ID = n.DatabaseID
	}
	if n.StartedAt != nil {
		c.Started = *n.StartedAt
	}
	if n.CompletedAt != nil {
		c.Done = *n.CompletedAt
	}
	return c
}

// Steps lists the steps of the job of an Actions check, in order.
func (g *GitHub) Steps(ctx context.Context, ref PRRef, job int64) ([]Step, error) {
	var data struct {
		Steps []struct {
			Number                   int
			Name, Status, Conclusion string
		}
	}
	if err := g.rest(ctx, &data, "repos", ref.Owner, ref.Repo, "actions", "jobs", strconv.FormatInt(job, 10)); err != nil {
		return nil, err
	}
	steps := []Step{}
	for _, s := range data.Steps {
		result, detail := runResult(s.Status, s.Conclusion)
		steps = append(steps, Step{Number: s.Number, Name: s.Name, Result: result, Detail: detail})
	}
	return steps, nil
}

// runResult is the result of a check run or a job step from its status and
// conclusion, with the conclusion, or the status while it runs, as detail.
func runResult(status, conclusion string) (result, detail string) {
	if status = strings.ToUpper(status); status != "" && status != "COMPLETED" {
		return "wait", words(status)
	}
	detail = words(conclusion)
	switch strings.ToUpper(conclusion) {
	case "SUCCESS":
		return "pass", detail
	case "NEUTRAL", "SKIPPED":
		return "skip", detail
	case "":
		return "wait", detail
	}
	return "fail", detail
}

// statusResult is the result of a commit status from its state.
func statusResult(state string) (result, detail string) {
	detail = words(state)
	switch strings.ToUpper(state) {
	case "SUCCESS":
		return "pass", detail
	case "PENDING", "EXPECTED":
		return "wait", detail
	}
	return "fail", detail
}

// words is an enum of GitHub in lower case with spaces: TIMED_OUT, timed out.
func words(enum string) string {
	return strings.ToLower(strings.ReplaceAll(enum, "_", " "))
}

// resultRank orders results from the ones that need a look to the ones that do not.
func resultRank(result string) int {
	switch result {
	case "fail":
		return 0
	case "wait":
		return 1
	case "pass":
		return 2
	}
	return 3
}
