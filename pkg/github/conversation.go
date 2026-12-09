package github

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"
)

// conversationQuery selects what a pull request's page shows beside its diff:
// its description and the conversation under it, the comments and the
// reviews. GitHub renders their Markdown to HTML it has sanitized.
const conversationQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      body bodyHTML createdAt author { login }
      comments(last: 100) { totalCount nodes { author { login __typename } bodyHTML createdAt url } }
      reviews(last: 100) { totalCount nodes { author { login __typename } state bodyHTML submittedAt url commit { oid } } }
    }
  }
}`

// Conversation is a pull request's description and what was said under it,
// oldest first. Body is the description's Markdown, which stays the same
// from one read to the next unless it is edited, where BodyHTML does not:
// GitHub signs the links of uploaded images anew each time. More counts what is older than the latest hundred comments
// and the latest hundred reviews, which GitHub has but Events leave out.
type Conversation struct {
	Author    string    `json:"author"`
	Body      string    `json:"body"`
	BodyHTML  string    `json:"bodyHTML"`
	CreatedAt time.Time `json:"createdAt"`
	Events    []Event   `json:"events"`
	More      int       `json:"more,omitempty"`
}

// Event is one entry of a conversation: a comment, or a review with its
// verdict, State, APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED, of
// the commit Commit. Bot is set when an app wrote it.
type Event struct {
	Kind     string    `json:"kind"` // comment or review
	Author   string    `json:"author"`
	Bot      bool      `json:"bot,omitempty"`
	State    string    `json:"state,omitempty"`
	BodyHTML string    `json:"bodyHTML,omitempty"`
	Commit   string    `json:"commit,omitempty"`
	At       time.Time `json:"at"`
	URL      string    `json:"url,omitempty"`
}

type gqlAuthor struct {
	Login    string
	Typename string `json:"__typename"`
}

// Conversation reads a pull request's description, comments and reviews. A
// review pending is its author's alone, and a review that only commented,
// with no text of its own, is its line comments, which the diff shows: the
// conversation leaves both out.
func (g *GitHub) Conversation(ctx context.Context, ref PRRef) (Conversation, error) {
	var data struct {
		Repository *struct {
			PullRequest *struct {
				Body      string
				BodyHTML  string
				CreatedAt time.Time
				Author    *gqlLogin
				Comments  struct {
					TotalCount int
					Nodes      []struct {
						Author    *gqlAuthor
						BodyHTML  string
						CreatedAt time.Time
						URL       string
					}
				}
				Reviews struct {
					TotalCount int
					Nodes      []struct {
						Author      *gqlAuthor
						State       string
						BodyHTML    string
						SubmittedAt *time.Time
						URL         string
						Commit      *gqlOID
					}
				}
			}
		}
	}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	if err := g.graphql(ctx, conversationQuery, vars, &data); err != nil {
		return Conversation{}, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return Conversation{}, fmt.Errorf("github: %s not found", ref.Key())
	}
	pr := data.Repository.PullRequest
	c := Conversation{Author: login(pr.Author), Body: pr.Body, BodyHTML: pr.BodyHTML, CreatedAt: pr.CreatedAt, Events: []Event{},
		More: pr.Comments.TotalCount - len(pr.Comments.Nodes) + pr.Reviews.TotalCount - len(pr.Reviews.Nodes)}
	who := func(a *gqlAuthor) (string, bool) {
		if a == nil {
			return "ghost", false
		}
		return a.Login, a.Typename == "Bot"
	}
	for _, n := range pr.Comments.Nodes {
		author, bot := who(n.Author)
		c.Events = append(c.Events, Event{Kind: "comment", Author: author, Bot: bot, BodyHTML: n.BodyHTML, At: n.CreatedAt, URL: n.URL})
	}
	for _, n := range pr.Reviews.Nodes {
		if n.State == "PENDING" || n.SubmittedAt == nil || (n.State == "COMMENTED" && n.BodyHTML == "") {
			continue
		}
		author, bot := who(n.Author)
		e := Event{Kind: "review", Author: author, Bot: bot, State: n.State, BodyHTML: n.BodyHTML, At: *n.SubmittedAt, URL: n.URL}
		if n.Commit != nil {
			e.Commit = n.Commit.OID
		}
		c.Events = append(c.Events, e)
	}
	slices.SortStableFunc(c.Events, func(a, b Event) int { return cmp.Compare(a.At.UnixNano(), b.At.UnixNano()) })
	return c, nil
}
