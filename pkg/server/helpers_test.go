package server

import (
	"cmp"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/git/gittest"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/github/githubtest"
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
	listingJSON  = githubtest.ListingJSON
	changedLines = gittest.ChangedLines
)

// owned names the owners of a file and the CODEOWNERS lines that gave them.
func owned(o *git.Owners) string {
	if o == nil {
		return ""
	}
	var lines []int
	for _, r := range o.Rules {
		lines = append(lines, r.Line)
	}
	return fmt.Sprintf("%s:%v", strings.Join(o.Names, ","), lines)
}

// numbered is a file of n lines, "line 1" to "line n", with some replaced.
func numbered(n int, replaced map[int]string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		fmt.Fprintln(&b, cmp.Or(replaced[i], fmt.Sprintf("line %d", i)))
	}
	return b.String()
}

// rdHeadRe reads how git range-diff paired two commits: "1:  abc1234 ! 1:  def5678 subject".
var rdHeadRe = regexp.MustCompile(`^\s*(?:-|\d+):\s+\S+\s+([=!<>])\s`)
