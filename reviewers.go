package main

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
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
      reviewRequests(first: 100) { nodes { requestedReviewer {
        __typename
        ... on User { login }
        ... on Bot { login }
        ... on Mannequin { login }
        ... on Team { combinedSlug }
      } } }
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
				Author         *gqlLogin
				ReviewRequests struct {
					Nodes []struct {
						RequestedReviewer *struct {
							Typename     string `json:"__typename"`
							Login        string
							CombinedSlug string
						}
					}
				}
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
	// A reviewer the token cannot see, as a secret team, is null.
	for _, n := range pr.ReviewRequests.Nodes {
		rr := n.RequestedReviewer
		if rr == nil {
			continue
		}
		r := Reviewer{Login: rr.Login}
		if rr.Typename == "Team" {
			r = Reviewer{Login: rr.CombinedSlug, Team: true}
		}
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
