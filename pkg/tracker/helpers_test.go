package tracker

import (
	"testing"

	"dejadiff/pkg/git"
	"dejadiff/pkg/git/gittest"
	"dejadiff/pkg/github"
	"dejadiff/pkg/github/githubtest"
)

// testRepo is a gittest repository with the git.Repo over its .git directory.
type testRepo struct {
	*gittest.Repo
	repo *git.Repo
}

func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	g := gittest.New(t)
	return &testRepo{Repo: g, repo: &git.Repo{Dir: g.GitDir()}}
}

// fakeGitHub serves GraphQL queries with answer, which gets the query text and
// variables and returns the JSON response body.
func fakeGitHub(t *testing.T, answer func(query string, vars map[string]any) string) *github.GitHub {
	t.Helper()
	g := github.NewGitHub("token")
	g.Endpoint = githubtest.Serve(t, answer)
	return g
}

var (
	aliasRe      = githubtest.AliasRe
	listingJSON  = githubtest.ListingJSON
	changedLines = gittest.ChangedLines
)
