package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

const graphqlURL = "https://api.github.com/graphql"

// GitHub is a minimal GraphQL client for the pull request data rediff needs.
type GitHub struct {
	token  string
	client *http.Client
}

func NewGitHub(token string) *GitHub {
	return &GitHub{token: token, client: &http.Client{Timeout: 30 * time.Second}}
}

// ForcePush is a head_ref_force_pushed event of the pull request timeline.
// Before or After is empty when GitHub no longer has that commit.
type ForcePush struct {
	Before string
	After  string
	Actor  string
	At     time.Time
}

// PRInfo is the pull request metadata plus every force push GitHub recorded.
type PRInfo struct {
	Title, URL, State, Author string
	Draft                     bool
	BaseRef, BaseOID          string
	HeadRef, HeadOID          string
	ForcePushes               []ForcePush
	// BaseTips are the commits the base branch pointed to around its own
	// force pushes: where old revisions of a stacked pull request forked.
	BaseTips []string
}

const pullRequestQuery = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      title url state isDraft
      author { login }
      baseRefName baseRefOid headRefName headRefOid
      timelineItems(first: 100, after: $cursor, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT, BASE_REF_FORCE_PUSHED_EVENT]) {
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
            beforeCommit { oid }
            afterCommit { oid }
          }
        }
      }
    }
  }
}`

type gqlLogin struct{ Login string }

type gqlOID struct{ OID string }

type pullRequestData struct {
	Repository *struct {
		PullRequest *struct {
			Title, URL, State       string
			IsDraft                 bool
			Author                  *gqlLogin
			BaseRefName, BaseRefOid string
			HeadRefName, HeadRefOid string
			TimelineItems           struct {
				PageInfo struct {
					HasNextPage bool
					EndCursor   string
				}
				Nodes []struct {
					Typename     string `json:"__typename"`
					CreatedAt    time.Time
					Actor        *gqlLogin
					BeforeCommit *gqlOID
					AfterCommit  *gqlOID
				}
			}
		}
	}
}

// PullRequest loads a pull request and its force pushes, oldest first.
func (g *GitHub) PullRequest(ctx context.Context, ref PRRef) (PRInfo, error) {
	var info PRInfo
	vars := map[string]any{"owner": ref.Owner, "repo": ref.Repo, "number": ref.Number}
	for {
		var data pullRequestData
		if err := g.graphql(ctx, pullRequestQuery, vars, &data); err != nil {
			return PRInfo{}, err
		}
		if data.Repository == nil || data.Repository.PullRequest == nil {
			return PRInfo{}, fmt.Errorf("pull request %s not found", ref.Key())
		}
		pr := data.Repository.PullRequest
		info.Title, info.URL, info.State, info.Draft = pr.Title, pr.URL, pr.State, pr.IsDraft
		info.Author = login(pr.Author)
		info.BaseRef, info.BaseOID = pr.BaseRefName, pr.BaseRefOid
		info.HeadRef, info.HeadOID = pr.HeadRefName, pr.HeadRefOid
		for _, n := range pr.TimelineItems.Nodes {
			fp := ForcePush{Actor: login(n.Actor), At: n.CreatedAt}
			if n.BeforeCommit != nil {
				fp.Before = n.BeforeCommit.OID
			}
			if n.AfterCommit != nil {
				fp.After = n.AfterCommit.OID
			}
			if n.Typename == "BaseRefForcePushedEvent" {
				for _, sha := range []string{fp.Before, fp.After} {
					if sha != "" {
						info.BaseTips = append(info.BaseTips, sha)
					}
				}
				continue
			}
			info.ForcePushes = append(info.ForcePushes, fp)
		}
		if !pr.TimelineItems.PageInfo.HasNextPage {
			return info, nil
		}
		vars["cursor"] = pr.TimelineItems.PageInfo.EndCursor
	}
}

func login(l *gqlLogin) string {
	if l == nil {
		return ""
	}
	return l.Login
}

func (g *GitHub) graphql(ctx context.Context, query string, vars map[string]any, out any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": vars})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, graphqlURL, bytes.NewReader(body))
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
		Errors []struct{ Message string }
	}
	if err := json.NewDecoder(resp.Body).Decode(&envelope); err != nil {
		return fmt.Errorf("github: decode response: %w", err)
	}
	if len(envelope.Errors) > 0 {
		return fmt.Errorf("github: %s", envelope.Errors[0].Message)
	}
	return json.Unmarshal(envelope.Data, out)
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
