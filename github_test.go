package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

// githubTimelineCap is how many timeline events GitHub returns per query at most.
const githubTimelineCap = 310

var aliasRe = regexp.MustCompile(`pr(\d+): pullRequest`)

// fakeGitHub serves GraphQL queries with answer, which gets the query text and
// variables and returns the JSON response body.
func fakeGitHub(t *testing.T, answer func(query string, vars map[string]any) string) *GitHub {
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
	g := NewGitHub("token")
	g.endpoint = srv.URL
	return g
}

func headPushJSON(before, after string) string {
	return `{"__typename":"HeadRefForcePushedEvent","createdAt":"2026-10-20T10:00:00Z","actor":{"login":"alice"},` +
		`"beforeCommit":{"oid":"` + before + `"},"afterCommit":{"oid":"` + after + `"}}`
}

func prJSON(number int, head string, more bool, events ...string) string {
	return fmt.Sprintf(`{"number":%d,"title":"PR %d","state":"OPEN","author":{"login":"bob"},`+
		`"baseRefName":"main","baseRefOid":"base","headRefName":"b","headRefOid":%q,`+
		`"timelineItems":{"pageInfo":{"hasNextPage":%t,"endCursor":"c1"},"nodes":[%s]}}`,
		number, number, head, more, strings.Join(events, ","))
}

// cappedBatch answers a batch query the way GitHub does: each pull request n
// has events[n] force pushes, and the events past githubTimelineCap are
// dropped with nothing telling so.
func cappedBatch(query string, events map[int]int) string {
	budget := githubTimelineCap
	var aliases []string
	for _, m := range aliasRe.FindAllStringSubmatch(query, -1) {
		n, _ := strconv.Atoi(m[1])
		var nodes []string
		for i := 0; i < events[n] && budget > 0; i, budget = i+1, budget-1 {
			nodes = append(nodes, headPushJSON(fmt.Sprintf("p%d-%d", n, i), fmt.Sprintf("p%d-%d", n, i+1)))
		}
		aliases = append(aliases, fmt.Sprintf(`"pr%d":%s`, n, prJSON(n, fmt.Sprintf("p%d-%d", n, events[n]), false, nodes...)))
	}
	return `{"data":{"repository":{` + strings.Join(aliases, ",") + `}}}`
}

func TestPullRequests(t *testing.T) {
	// PR 1 has a second timeline page, served by the single pull request query.
	timelinePage := func(vars map[string]any) string {
		if vars["cursor"] == nil {
			return `{"data":{"repository":{"pullRequest":` + prJSON(1, "h1b", true, headPushJSON("h1", "h1a")) + `}}}`
		}
		return `{"data":{"repository":{"pullRequest":` + prJSON(1, "h1b", false, headPushJSON("h1a", "h1b")) + `}}}`
	}
	type summary struct {
		Head     string
		Pushes   int
		BaseTips []string
	}
	tests := []struct {
		name        string
		numbers     []int
		since       map[int]time.Time
		answer      func(query string, vars map[string]any) string
		want        map[int]summary
		wantQueries int
		wantErr     string
	}{
		{
			name:    "unresolved number next to a paged timeline, known force pushes not asked again",
			numbers: []int{3, 1, 2, 1},
			since:   map[int]time.Time{1: time.Date(2026, 10, 20, 9, 0, 0, 0, time.UTC)},
			answer: func(query string, vars map[string]any) string {
				if !strings.Contains(query, "pr1:") {
					return timelinePage(vars)
				}
				return `{"data":{"repository":{` +
					`"pr1":` + prJSON(1, "h1b", true, headPushJSON("h1", "h1a")) + `,` +
					`"pr2":` + prJSON(2, "h2", false, `{"__typename":"BaseRefForcePushedEvent","beforeCommit":{"oid":"b1"},"afterCommit":{"oid":"b2"}}`) + `,` +
					`"pr3":null}},` +
					`"errors":[{"type":"NOT_FOUND","path":["repository","pr3"],"message":"Could not resolve to a PullRequest with the number of 3."}]}`
			},
			want: map[int]summary{
				1: {Head: "h1b", Pushes: 2},
				2: {Head: "h2", BaseTips: []string{"b1", "b2"}},
			},
			wantQueries: 3,
		},
		{
			name:    "error inside a pull request fails the batch and names the real cause",
			numbers: []int{1, 2, 3},
			answer: func(string, map[string]any) string {
				return `{"data":{"repository":{"pr1":` + prJSON(1, "h1", false) + `,"pr2":` + prJSON(2, "h2", false) + `,"pr3":null}},` +
					`"errors":[{"type":"NOT_FOUND","path":["repository","pr3"],"message":"Could not resolve to a PullRequest with the number of 3."},` +
					`{"type":"SERVICE_UNAVAILABLE","path":["repository","pr2","timelineItems","nodes",0,"beforeCommit"],"message":"timeout"}]}`
			},
			wantQueries: 1,
			wantErr:     "github: timeout",
		},
		{
			name:    "missing repository",
			numbers: []int{1},
			answer: func(string, map[string]any) string {
				return `{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","path":["repository"],"message":"Could not resolve to a Repository"}]}`
			},
			wantQueries: 1,
			wantErr:     "github: Could not resolve to a Repository",
		},
		{
			name:    "batch over GitHub's timeline limit is loaded again in halves",
			numbers: []int{1, 2, 3, 4},
			answer: func(query string, _ map[string]any) string {
				return cappedBatch(query, map[int]int{1: 90, 2: 90, 3: 90, 4: 90})
			},
			want: map[int]summary{
				1: {Head: "p1-90", Pushes: 90},
				2: {Head: "p2-90", Pushes: 90},
				3: {Head: "p3-90", Pushes: 90},
				4: {Head: "p4-90", Pushes: 90},
			},
			wantQueries: 3,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			queries := 0
			g := fakeGitHub(t, func(query string, vars map[string]any) string {
				queries++
				for _, m := range aliasRe.FindAllStringSubmatch(query, -1) {
					n, _ := strconv.Atoi(m[1])
					if got, want := vars["since"+m[1]], dateTime(tt.since[n]); got != want {
						t.Errorf("since%d = %v, want %v", n, got, want)
					}
				}
				if n, ok := vars["number"].(float64); ok {
					if got, want := vars["since"], dateTime(tt.since[int(n)]); got != want {
						t.Errorf("since of #%d = %v, want %v", int(n), got, want)
					}
				}
				return tt.answer(query, vars)
			})

			infos, err := g.PullRequests(context.Background(), "o", "r", tt.numbers, tt.since)

			if (err != nil || tt.wantErr != "") && fmt.Sprint(err) != tt.wantErr {
				t.Fatalf("err = %v, want %q", err, tt.wantErr)
			}
			var got map[int]summary
			for n, info := range infos {
				if got == nil {
					got = map[int]summary{}
				}
				got[n] = summary{Head: info.HeadOID, Pushes: len(info.ForcePushes), BaseTips: baseTips(info.BasePushes)}
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v\nwant %+v", got, tt.want)
			}
			if queries != tt.wantQueries {
				t.Errorf("ran %d queries, want %d", queries, tt.wantQueries)
			}
		})
	}
}

func TestOpenPullRequests(t *testing.T) {
	type pr struct {
		number, forcePushes int
		updated             string
	}
	tests := []struct {
		name       string
		prs        []pr // in creation order
		wantOrder  []int
		wantCounts map[int]int
	}{
		{
			name:       "sorted by last update",
			prs:        []pr{{1, 0, "2026-10-01"}, {2, 3, "2026-10-03"}, {3, 1, "2026-10-02"}},
			wantOrder:  []int{2, 3, 1},
			wantCounts: map[int]int{1: 0, 2: 3, 3: 1},
		},
		{
			name:       "page over GitHub's timeline limit is read again in smaller pages",
			prs:        []pr{{1, 120, "2026-10-01"}, {2, 120, "2026-10-02"}, {3, 120, "2026-10-03"}, {4, 2, "2026-10-04"}, {5, 2, "2026-10-05"}},
			wantOrder:  []int{5, 4, 3, 2, 1},
			wantCounts: map[int]int{1: 120, 2: 120, 3: 120, 4: 2, 5: 2},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(_ string, vars map[string]any) string {
				start := 0
				if c, ok := vars["cursor"].(string); ok {
					start, _ = strconv.Atoi(c)
				}
				end := min(start+int(vars["first"].(float64)), len(tt.prs))
				budget := githubTimelineCap
				var nodes []string
				for _, p := range tt.prs[start:end] {
					count := min(p.forcePushes, budget)
					budget -= count
					nodes = append(nodes, fmt.Sprintf(`{"number":%d,"title":"t","updatedAt":"%sT00:00:00Z","headRefOid":"h","timelineItems":{"filteredCount":%d}}`,
						p.number, p.updated, count))
				}
				return fmt.Sprintf(`{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":%t,"endCursor":"%d"},"nodes":[%s]}}}}`,
					end < len(tt.prs), end, strings.Join(nodes, ","))
			})

			prs, err := g.OpenPullRequests(context.Background(), "o", "r")
			if err != nil {
				t.Fatal(err)
			}

			var order []int
			counts := map[int]int{}
			for _, p := range prs {
				order = append(order, p.Number)
				counts[p.Number] = p.ForcePushes
			}
			if !reflect.DeepEqual(order, tt.wantOrder) || !reflect.DeepEqual(counts, tt.wantCounts) {
				t.Errorf("got order %v counts %v, want %v %v", order, counts, tt.wantOrder, tt.wantCounts)
			}
		})
	}
}

func TestUpdatedPullRequests(t *testing.T) {
	// 30 pull requests, #n last updated at 10:n.
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	tests := []struct {
		name        string
		since       time.Time
		wantQueries int
		wantFirst   int
		wantCount   int
	}{
		{name: "first page reaches back past since", since: at(25), wantQueries: 1, wantFirst: 30, wantCount: 10},
		{name: "update at since asks for the next page", since: at(21), wantQueries: 2, wantFirst: 30, wantCount: 30},
		{name: "every page newer than since", since: at(0), wantQueries: 2, wantFirst: 30, wantCount: 30},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			queries := 0
			g := fakeGitHub(t, func(query string, vars map[string]any) string {
				queries++
				if !strings.Contains(query, "UPDATED_AT") {
					t.Errorf("query does not list by last update: %s", query)
				}
				start := 0
				if c, ok := vars["cursor"].(string); ok {
					start, _ = strconv.Atoi(c)
				}
				end := min(start+int(vars["first"].(float64)), 30)
				var nodes []string
				for i := start; i < end; i++ {
					nodes = append(nodes, fmt.Sprintf(`{"number":%d,"state":"OPEN","updatedAt":%q}`, 30-i, at(30-i).Format(time.RFC3339)))
				}
				return fmt.Sprintf(`{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":%t,"endCursor":"%d"},"nodes":[%s]}}}}`,
					end < 30, end, strings.Join(nodes, ","))
			})

			prs, err := g.UpdatedPullRequests(context.Background(), "o", "r", tt.since)
			if err != nil {
				t.Fatal(err)
			}

			if queries != tt.wantQueries || len(prs) != tt.wantCount || prs[0].Number != tt.wantFirst {
				t.Errorf("%d queries, %d pull requests from #%d; want %d, %d from #%d",
					queries, len(prs), prs[0].Number, tt.wantQueries, tt.wantCount, tt.wantFirst)
			}
		})
	}
}

func TestViewer(t *testing.T) {
	team := func(slug string, above ...string) string {
		var nodes []string
		for _, a := range above {
			nodes = append(nodes, `{"slug":"`+a+`"}`)
		}
		return `{"slug":"` + slug + `","ancestors":{"nodes":[` + strings.Join(nodes, ",") + `]}}`
	}
	page := func(more bool, teams ...string) string {
		return fmt.Sprintf(`{"data":{"organization":{"teams":{"pageInfo":{"hasNextPage":%t,"endCursor":"c1"},"nodes":[%s]}}}}`,
			more, strings.Join(teams, ","))
	}
	tests := []struct {
		name       string
		teams      func(vars map[string]any) string // answers the teams query
		want       Viewer
		wantStatus int
		wantCache  string
	}{
		{
			name: "teams over two pages, then the teams above them",
			teams: func(vars map[string]any) string {
				if vars["cursor"] == nil {
					return page(true, team("backend", "engineering", "company"))
				}
				return page(false, team("eagle", "engineering"))
			},
			want:       Viewer{Login: "me", Teams: []string{"o/backend", "o/eagle", "o/engineering", "o/company"}},
			wantStatus: http.StatusOK,
			wantCache:  "private, max-age=3600",
		},
		{
			name: "a user has no teams",
			teams: func(map[string]any) string {
				return `{"data":{"organization":null},"errors":[{"type":"NOT_FOUND","path":["organization"],"message":"Could not resolve to an Organization with the login of 'o'."}]}`
			},
			want:       Viewer{Login: "me", Teams: []string{}},
			wantStatus: http.StatusOK,
			wantCache:  "private, max-age=3600",
		},
		{
			name: "token without read:org",
			teams: func(map[string]any) string {
				return `{"errors":[{"type":"INSUFFICIENT_SCOPES","message":"The 'teams' field requires one of the following scopes: ['read:org']"}]}`
			},
			want:       Viewer{Login: "me", Teams: []string{}, TeamsError: "github: The 'teams' field requires one of the following scopes: ['read:org']"},
			wantStatus: http.StatusOK,
		},
		{
			name:       "GitHub fails",
			teams:      func(map[string]any) string { return `not json` },
			wantStatus: http.StatusBadGateway,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(query string, vars map[string]any) string {
				if query == viewerQuery {
					return `{"data":{"viewer":{"login":"me"}}}`
				}
				if vars["org"] != "o" || vars["login"] != "me" {
					t.Errorf("teams asked for org %v and login %v", vars["org"], vars["login"])
				}
				return tt.teams(vars)
			})
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&Tracker{gh: g, store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/O/r/viewer", nil))
			if rec.Code != tt.wantStatus || rec.Header().Get("Cache-Control") != tt.wantCache {
				t.Fatalf("status %d, cache %q: %s; want %d, cache %q", rec.Code, rec.Header().Get("Cache-Control"), rec.Body, tt.wantStatus, tt.wantCache)
			}
			var got Viewer
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if tt.wantStatus == http.StatusOK && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("viewer %+v, want %+v", got, tt.want)
			}
		})
	}
}
