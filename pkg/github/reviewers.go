package github

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// reviewersQuery selects who is asked to review a pull request and the latest
// review of each reviewer. latestReviews has every reviewer's latest review,
// a comment after an approval among them; latestOpinionatedReviews has their
// latest approval or request for changes, which is the verdict that stands.
const reviewersQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      author { login }
      ` + reviewRequestsField + `
      latestReviews(first: 100) { nodes { ...Verdict } }
      latestOpinionatedReviews(first: 100) { nodes { ...Verdict } }
    }
  }
}
fragment Verdict on PullRequestReview { author { login } state submittedAt url commit { oid } }`

// Reviewer is someone asked to review a pull request, or who reviewed it.
// Login is a team's org/slug when Team is set. State is the verdict of their
// latest review, APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED, of the
// commit Commit; empty when they have not reviewed it. Requested is set while
// GitHub waits for their review: asked and not reviewed since.
type Reviewer struct {
	Login     string    `json:"login"`
	Team      bool      `json:"team,omitempty"`
	State     string    `json:"state,omitempty"`
	Commit    string    `json:"commit,omitempty"`
	At        time.Time `json:"at,omitzero"`
	URL       string    `json:"url,omitempty"`
	Requested bool      `json:"requested,omitempty"`
}

type gqlVerdict struct {
	Author      *gqlLogin
	State, URL  string
	SubmittedAt *time.Time
	Commit      *gqlOID
}

// Reviewers lists the reviewers of a pull request: those GitHub waits for in
// the order they were asked, then those who reviewed it, the ones who
// requested changes first, then who approved, commented, and whose review
// was dismissed. The author's own replies are not a review.
func (g *GitHub) Reviewers(ctx context.Context, ref PRRef) ([]Reviewer, error) {
	var data struct {
		Repository *struct {
			PullRequest *struct {
				Author                   *gqlLogin
				ReviewRequests           gqlReviewRequests
				LatestReviews            struct{ Nodes []gqlVerdict }
				LatestOpinionatedReviews struct{ Nodes []gqlVerdict }
			}
		}
	}
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	if err := g.graphql(ctx, reviewersQuery, vars, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return nil, fmt.Errorf("github: %s not found", ref.Key())
	}
	pr := data.Repository.PullRequest
	author := login(pr.Author)
	reviewed := map[string]Reviewer{}
	// An approval or a request for changes outweighs a later comment.
	for _, v := range slices.Concat(pr.LatestReviews.Nodes, pr.LatestOpinionatedReviews.Nodes) {
		who := login(v.Author)
		if who == "" || who == author || v.State == "PENDING" {
			continue
		}
		r := Reviewer{Login: who, State: v.State, URL: v.URL}
		if v.SubmittedAt != nil {
			r.At = *v.SubmittedAt
		}
		if v.Commit != nil {
			r.Commit = v.Commit.OID
		}
		reviewed[who] = r
	}
	reviewers := []Reviewer{}
	// A team's name has its organization before a slash, a login never.
	for _, name := range pr.ReviewRequests.names() {
		r := Reviewer{Login: name, Team: strings.Contains(name, "/")}
		// Asked again after a review: their last verdict shows with it.
		if prev, ok := reviewed[r.Login]; ok && !r.Team {
			r = prev
			delete(reviewed, r.Login)
		}
		r.Requested = true
		reviewers = append(reviewers, r)
	}
	done := slices.Collect(maps.Values(reviewed))
	slices.SortFunc(done, func(a, b Reviewer) int {
		return cmp.Or(cmp.Compare(verdictRank(a.State), verdictRank(b.State)), cmp.Compare(a.Login, b.Login))
	})
	return append(reviewers, done...), nil
}

// verdictRank orders verdicts from the ones that hold a merge back.
func verdictRank(state string) int {
	switch state {
	case "CHANGES_REQUESTED":
		return 0
	case "APPROVED":
		return 1
	case "COMMENTED":
		return 2
	}
	return 3
}

const requestReviewMutation = `mutation($id: ID!, $users: [String!], $teams: [String!]) {
  requestReviewsByLogin(input: {pullRequestId: $id, userLogins: $users, teamSlugs: $teams, union: true}) { clientMutationId }
}`

// RequestReview asks GitHub for the review of a reviewer again, adding them
// to who it waits for and leaving the others asked. A team goes by its
// org/slug, as Reviewers names it.
func (g *GitHub) RequestReview(ctx context.Context, ref PRRef, login string) error {
	target, err := g.ReviewTarget(ctx, ref)
	if err != nil {
		return err
	}
	users, teams := []string{login}, []string{}
	if strings.Contains(login, "/") {
		users, teams = teams, users
	}
	var data struct {
		RequestReviewsByLogin *struct{ ClientMutationID *string }
	}
	return g.graphql(ctx, requestReviewMutation, map[string]any{"id": target.ID, "users": users, "teams": teams}, &data)
}

// TeamMembers are the logins of a team's members, those of its child teams
// among them, or why GitHub would not list them.
type TeamMembers struct {
	Logins []string
	Err    string
}

// TeamMembers lists the members of the team @org/slug, those of its child
// teams among them, as GitHub counts them for code owners. Without read:org,
// or for a secret team the token can't see, err says why.
func (g *GitHub) TeamMembers(ctx context.Context, team string) TeamMembers {
	org, slug, _ := strings.Cut(strings.TrimPrefix(team, "@"), "/")
	var m TeamMembers
	vars := map[string]any{"org": org, "slug": slug}
	for {
		var data struct {
			Organization *struct {
				Team *struct {
					Members struct {
						PageInfo gqlPageInfo
						Nodes    []gqlLogin
					}
				}
			}
		}
		if err := g.graphql(ctx, teamMembersQuery, vars, &data); err != nil {
			return TeamMembers{Err: strings.TrimPrefix(err.Error(), "github: ")}
		}
		if data.Organization == nil || data.Organization.Team == nil {
			return TeamMembers{Err: "GitHub shows no such team to the token: it may be secret, or the token lacks read:org"}
		}
		ms := data.Organization.Team.Members
		for _, n := range ms.Nodes {
			m.Logins = append(m.Logins, n.Login)
		}
		if !ms.PageInfo.HasNextPage {
			return m
		}
		vars["cursor"] = ms.PageInfo.EndCursor
	}
}

const teamMembersQuery = `query($org: String!, $slug: String!, $cursor: String) {
  organization(login: $org) {
    team(slug: $slug) {
      members(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { login }
      }
    }
  }
}`
