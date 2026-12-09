// Package githubtest fakes GitHub's GraphQL API for tests.
package githubtest

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// AliasRe finds the pull requests a batch query asks for by alias.
var AliasRe = regexp.MustCompile(`pr(\d+): pullRequest`)

// Serve answers GraphQL queries with answer, which gets the query text and
// variables and returns the JSON response body, and returns the endpoint's
// URL. The server stops when the test ends.
func Serve(t *testing.T, answer func(query string, vars map[string]any) string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query     string
			Variables map[string]any
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
		}
		_, _ = w.Write([]byte(answer(req.Query, req.Variables)))
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

// ListingJSON answers both queries of a whole listing from the summaries of
// the open pull requests, JSON objects with their number: their numbers on
// one page, then the summaries a batch names, on a default branch named
// trunk unless it is empty.
func ListingJSON(t *testing.T, query, trunk string, nodes ...string) string {
	t.Helper()
	m := AliasRe.FindAllStringSubmatch(query, -1)
	if m == nil {
		return `{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[` + strings.Join(nodes, ",") + `]}}}}`
	}
	byNumber := map[string]string{}
	for _, n := range nodes {
		var v struct{ Number int }
		if err := json.Unmarshal([]byte(n), &v); err != nil {
			t.Fatalf("summary %s: %v", n, err)
		}
		byNumber[strconv.Itoa(v.Number)] = n
	}
	var fields []string
	if trunk != "" {
		fields = append(fields, fmt.Sprintf(`"defaultBranchRef":{"name":%q}`, trunk))
	}
	for _, a := range m {
		if n, ok := byNumber[a[1]]; ok {
			fields = append(fields, fmt.Sprintf(`"pr%s":%s`, a[1], n))
		}
	}
	return `{"data":{"repository":{` + strings.Join(fields, ",") + `}}}`
}
