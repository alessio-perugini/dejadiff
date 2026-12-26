package github

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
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
const checksQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes {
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
	checks := []Check{}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	for more := true; more; {
		var data struct {
			Repository *struct {
				PullRequest *struct {
					Commits struct {
						Nodes []struct {
							Commit struct {
								StatusCheckRollup *struct {
									Contexts struct {
										PageInfo gqlPageInfo
										Nodes    []gqlContext
									}
								}
							}
						}
					}
				}
			}
		}
		if err := g.graphql(ctx, checksQuery, vars, &data); err != nil {
			return nil, err
		}
		if data.Repository == nil || data.Repository.PullRequest == nil {
			return nil, fmt.Errorf("github: %s not found", ref.Key())
		}
		more = false
		for _, c := range data.Repository.PullRequest.Commits.Nodes {
			if c.Commit.StatusCheckRollup == nil {
				continue
			}
			page := c.Commit.StatusCheckRollup.Contexts
			for _, n := range page.Nodes {
				checks = append(checks, n.check())
			}
			more, vars["cursor"] = page.PageInfo.HasNextPage, page.PageInfo.EndCursor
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
		result, detail := StatusResult(n.State)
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

// StatusResult is the result of a commit status from its state.
func StatusResult(state string) (result, detail string) {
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

// logLines is how many lines of the end of a job's log the checks show.
const logLines = 50

// maxLogBytes caps what is read of the log of a job, and maxLogLine what is
// shown of one of its lines.
const (
	maxLogBytes = 16 << 20
	maxLogLine  = 2000
)

// errLogTooLong is the log of a job too long to read whole.
var errLogTooLong = fmt.Errorf("the log is over %d MB", maxLogBytes>>20)

// JobLog reads the log of the job of an Actions check, at most maxLogBytes
// of it. GitHub answers with a redirect to a download, which the client
// follows without the token, as it goes to another host.
func (g *GitHub) JobLog(ctx context.Context, ref PRRef, job int64) (string, error) {
	u, err := url.JoinPath(g.RESTEndpoint, "repos", ref.Owner, ref.Repo, "actions", "jobs", strconv.FormatInt(job, 10), "logs")
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil) //nolint:gosec // G704: the host is GitHub's API; the path is built from validated names and numbers
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "bearer "+g.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := g.client.Do(req) //nolint:gosec // G704: see the request above
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", &StatusError{Code: resp.StatusCode, msg: fmt.Sprintf("github: %s: %s", resp.Status, bytes.TrimSpace(msg))}
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxLogBytes+1))
	if err != nil {
		return "", err
	}
	if len(raw) > maxLogBytes {
		return "", errLogTooLong
	}
	return string(raw), nil
}

// LogTail reads the end of the log of the job of an Actions check, cut to
// step when it can be (see logTail). A log the token may not read, or that
// GitHub no longer keeps, has a Note that says so instead of lines.
func (g *GitHub) LogTail(ctx context.Context, ref PRRef, job int64, step string) (LogTail, error) {
	raw, err := g.JobLog(ctx, ref, job)
	if err != nil {
		if note := logNote(err); note != "" {
			return LogTail{Lines: []string{}, Note: note}, nil
		}
		return LogTail{}, err
	}
	return logTail(raw, step), nil
}

// logNote says why a job's log could not be read, when it is not a failure
// of dejadiff or GitHub: a token that may not read it, a log GitHub no
// longer keeps, or one too long. It is "" for the others.
func logNote(err error) string {
	var status *StatusError
	switch {
	case errors.Is(err, errLogTooLong):
		return "The log is too long to read here (" + err.Error() + "); read it on GitHub."
	case !errors.As(err, &status):
		return ""
	case status.Code == http.StatusUnauthorized,
		status.Code == http.StatusForbidden && !strings.Contains(strings.ToLower(status.msg), "rate limit"):
		return "The token cannot read Actions logs. It takes the repo scope with a classic token, " +
			"or Actions: read with a fine-grained one; restart dejadiff after changing the token."
	case status.Code == http.StatusNotFound, status.Code == http.StatusGone:
		return "GitHub has no log for this job: it may have expired or been deleted."
	}
	return ""
}

// LogTail is the end of the log of an Actions job: the last lines of the
// step named Step, or of the whole job when Step is "", or a Note that says
// why there are none.
type LogTail struct {
	Lines []string `json:"lines"`
	Step  string   `json:"step,omitempty"`
	Note  string   `json:"note,omitempty"`
}

var (
	// logStamp is the time GitHub writes before each line of a job's log.
	logStamp = regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?`)
	// logEscape is a terminal escape sequence: CSI, OSC or a two-byte one.
	logEscape = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]`)
	// logCommand is a workflow command GitHub writes in a log, as ##[error].
	logCommand = regexp.MustCompile(`^##\[(\w+)\](.*)$`)
)

// logSection is a part of a job's log: a step, from the line that starts it
// to the one before the next.
type logSection struct {
	name       string
	start, end int
	failed     bool
}

// logTail cuts the end of a job's log down to a step. Each step that runs
// something opens with a group "Run …", and the post steps with "Post job
// cleanup.", so those lines split the log into steps; what comes before the
// first is setting up the job. The step is the one whose group is named
// step, else the first with an error, else the whole log. Its last logLines
// lines are kept, without their times, terminal escapes or the markers of
// the workflow commands.
func logTail(raw, step string) LogTail {
	lines := strings.Split(strings.TrimPrefix(strings.ReplaceAll(raw, "\r\n", "\n"), "\ufeff"), "\n")
	for i, l := range lines {
		lines[i] = logEscape.ReplaceAllString(logStamp.ReplaceAllString(l, ""), "")
	}
	sections := []logSection{{name: "Set up job"}}
	for i, l := range lines {
		if name, ok := strings.CutPrefix(l, "##[group]"); ok && strings.HasPrefix(name, "Run ") || l == "Post job cleanup." {
			sections[len(sections)-1].end = i
			sections = append(sections, logSection{name: strings.TrimPrefix(l, "##[group]"), start: i})
		}
		if strings.HasPrefix(l, "##[error]") {
			sections[len(sections)-1].failed = true
		}
	}
	sections[len(sections)-1].end = len(lines)
	pick := logSection{end: len(lines)}
	if i := slices.IndexFunc(sections, func(s logSection) bool { return step != "" && s.name == step }); i >= 0 {
		pick = sections[i]
	} else if i := slices.IndexFunc(sections, func(s logSection) bool { return s.failed }); i >= 0 {
		pick = sections[i]
	}
	out := []string{}
	for _, l := range lines[pick.start:pick.end] {
		if m := logCommand.FindStringSubmatch(l); m != nil {
			switch m[1] {
			case "endgroup":
				continue
			case "error", "warning", "notice", "debug":
				l = strings.ToUpper(m[1][:1]) + m[1][1:] + ": " + m[2]
			default:
				l = m[2]
			}
		}
		if len(l) > maxLogLine {
			l = strings.ToValidUTF8(l[:maxLogLine], "") + " …"
		}
		out = append(out, l)
	}
	for len(out) > 0 && strings.TrimSpace(out[len(out)-1]) == "" {
		out = out[:len(out)-1]
	}
	return LogTail{Lines: out[max(0, len(out)-logLines):], Step: pick.name}
}
