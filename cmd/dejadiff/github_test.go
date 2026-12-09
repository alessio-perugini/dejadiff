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
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// githubTimelineCap is how many timeline events GitHub returns per query at most.
const githubTimelineCap = 310

var aliasRe = regexp.MustCompile(`pr(\d+): pullRequest`)

// listingJSON answers both queries of a whole listing from the summaries of
// the open pull requests, JSON objects with their number: their numbers on
// one page, then the summaries a batch names, on a default branch named
// trunk unless it is empty.
func listingJSON(t *testing.T, query, trunk string, nodes ...string) string {
	t.Helper()
	m := aliasRe.FindAllStringSubmatch(query, -1)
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
		threads             string // whether each review thread is resolved, as "rru"
	}
	tests := []struct {
		name           string
		prs            []pr        // in creation order
		requests       map[int]int // review requests of me, by number
		wantOrder      []int
		wantCounts     map[int]int
		wantUnresolved map[int]int
	}{
		{
			name:           "sorted by last update, with the review threads not resolved counted",
			prs:            []pr{{1, 0, "2026-10-01", ""}, {2, 3, "2026-10-03", "rur"}, {3, 1, "2026-10-02", "uu"}},
			wantOrder:      []int{2, 3, 1},
			wantCounts:     map[int]int{1: 0, 2: 3, 3: 1},
			wantUnresolved: map[int]int{1: 0, 2: 1, 3: 2},
		},
		{
			name: "batch over GitHub's timeline limit is loaded again in halves",
			prs: []pr{{1, 120, "2026-10-01", ""}, {2, 120, "2026-10-02", ""}, {3, 120, "2026-10-03", ""}, {4, 2, "2026-10-04", ""},
				{5, 2, "2026-10-05", ""}},
			wantOrder:      []int{5, 4, 3, 2, 1},
			wantCounts:     map[int]int{1: 120, 2: 120, 3: 120, 4: 2, 5: 2},
			wantUnresolved: map[int]int{1: 0, 2: 0, 3: 0, 4: 0, 5: 0},
		},
		{
			name:           "batch over the timeline limit in review requests is loaded again in halves",
			prs:            []pr{{1, 1, "2026-10-01", ""}, {2, 1, "2026-10-02", ""}, {3, 1, "2026-10-03", ""}},
			requests:       map[int]int{1: 120, 2: 120, 3: 120},
			wantOrder:      []int{3, 2, 1},
			wantCounts:     map[int]int{1: 1, 2: 1, 3: 1},
			wantUnresolved: map[int]int{1: 0, 2: 0, 3: 0},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(query string, _ map[string]any) string {
				m := aliasRe.FindAllStringSubmatch(query, -1)
				if m == nil {
					var numbers []string
					for _, p := range tt.prs {
						numbers = append(numbers, fmt.Sprintf(`{"number":%d}`, p.number))
					}
					return listingJSON(t, query, "", numbers...)
				}
				// GitHub's cap holds for each timeline connection apart.
				budget, requestBudget := githubTimelineCap, githubTimelineCap
				var aliases []string
				for _, a := range m {
					n, _ := strconv.Atoi(a[1])
					p := tt.prs[slices.IndexFunc(tt.prs, func(p pr) bool { return p.number == n })]
					count := min(p.forcePushes, budget)
					budget -= count
					requests := min(tt.requests[p.number], requestBudget)
					requestBudget -= requests
					var events, requested string
					if requests > 0 {
						requested = `{"requestedReviewer":{"__typename":"User","login":"me"}}`
					}
					// A pull request cut short misses its latest request.
					if requests > 0 && requests == tt.requests[p.number] {
						events = fmt.Sprintf(`{"createdAt":"%sT09:00:00Z","requestedReviewer":{"__typename":"User","login":"me"}}`, p.updated)
					}
					var threads []string
					for _, c := range p.threads {
						threads = append(threads, fmt.Sprintf(`{"isResolved":%t}`, c == 'r'))
					}
					aliases = append(aliases, fmt.Sprintf(`"pr%d":{"number":%d,"title":"t","updatedAt":"%sT00:00:00Z","headRefOid":"h","timelineItems":{"filteredCount":%d},`+
						`"reviewThreads":{"nodes":[%s]},"reviewRequests":{"nodes":[%s]},"requestEvents":{"filteredCount":%d,"nodes":[%s]}}`,
						n, p.number, p.updated, count, strings.Join(threads, ","), requested, requests, events))
				}
				return `{"data":{"repository":{` + strings.Join(aliases, ",") + `}}}`
			})

			prs, err := g.OpenPullRequests(context.Background(), "o", "r")
			if err != nil {
				t.Fatal(err)
			}

			var order []int
			counts, unresolved := map[int]int{}, map[int]int{}
			for _, p := range prs {
				order = append(order, p.Number)
				counts[p.Number] = p.ForcePushes
				unresolved[p.Number] = p.Unresolved
				if tt.requests[p.Number] > 0 && p.RequestedAt["me"].IsZero() {
					t.Errorf("#%d has lost its review request", p.Number)
				}
			}
			if !reflect.DeepEqual(order, tt.wantOrder) || !reflect.DeepEqual(counts, tt.wantCounts) || !reflect.DeepEqual(unresolved, tt.wantUnresolved) {
				t.Errorf("got order %v counts %v unresolved %v, want %v %v %v", order, counts, unresolved, tt.wantOrder, tt.wantCounts, tt.wantUnresolved)
			}
		})
	}
}

func TestThreadsWaiting(t *testing.T) {
	// A thread is "r" or "o", resolved or open, then who wrote each comment,
	// oldest first: "m" the viewer, "x" someone else, at the minute of its place.
	turns := func(threads ...string) threadTurns {
		var tt threadTurns
		for _, th := range threads {
			n := struct {
				IsResolved bool
				Comments   struct{ Nodes []turnComment }
			}{IsResolved: th[0] == 'r'}
			for i, c := range th[1:] {
				n.Comments.Nodes = append(n.Comments.Nodes, turnComment{ViewerDidAuthor: c == 'm', CreatedAt: time.Unix(int64(60*(i+1)), 0)})
			}
			tt.Nodes = append(tt.Nodes, n)
		}
		return tt
	}
	tests := []struct {
		name    string
		threads threadTurns
		mine    bool
		want    int
		wantAt  int64 // seconds
	}{
		{name: "no threads", threads: turns()},
		{name: "someone answered you", threads: turns("omx"), want: 1, wantAt: 120},
		{name: "you had the last word", threads: turns("oxm"), want: 0},
		{name: "you replied in the middle", threads: turns("oxmxx"), want: 1, wantAt: 240},
		{name: "resolved", threads: turns("rmx"), want: 0},
		{name: "a thread you are not in", threads: turns("oxx")},
		{name: "a thread you are not in, on your pull request", threads: turns("oxx"), mine: true, want: 1, wantAt: 120},
		{name: "your own last word on your pull request", threads: turns("oxm"), mine: true},
		{name: "a thread with no comments", threads: turns("o"), mine: true},
		{name: "counts each and keeps the latest", threads: turns("omx", "oxmxx", "oxm", "rmxxxxx"), want: 2, wantAt: 240},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			n, at := tt.threads.waiting(tt.mine)
			var wantAt time.Time
			if tt.wantAt > 0 {
				wantAt = time.Unix(tt.wantAt, 0)
			}
			if n != tt.want || !at.Equal(wantAt) {
				t.Errorf("got %d at %v, want %d at %v", n, at, tt.want, wantAt)
			}
		})
	}
}

func TestUpdatedPullRequests(t *testing.T) {
	// 30 pull requests, #n last updated at 10:n, listed in pages of 10.
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	tests := []struct {
		name        string
		since       time.Time
		closed      []int       // the others are open
		gone        []int       // open ones GitHub no longer resolves for a summary
		forcePushes map[int]int // of the open ones
		want        []int
		wantPages   int
		// wantBatches is how many queries of summaries ran, 0 to leave
		// unchecked.
		wantBatches int
	}{
		{name: "first page reaches back past since", since: at(25), want: []int{30, 29, 28, 27, 26, 25, 24, 23, 22, 21}, wantPages: 1, wantBatches: 1},
		{name: "update at since asks for the next page", since: at(21), want: intRange(30, 11), wantPages: 2, wantBatches: 1},
		{name: "every page newer than since", since: at(0), want: intRange(30, 1), wantPages: 3, wantBatches: 2},
		{name: "closed ones have no summary to load", since: at(25), closed: []int{30, 28, 21}, want: []int{30, 29, 28, 27, 26, 25, 24, 23, 22, 21}, wantPages: 1, wantBatches: 1},
		{name: "nothing open, no summary asked", since: at(29), closed: []int{30, 29, 28, 27, 26, 25, 24, 23, 22, 21}, want: []int{30, 29, 28, 27, 26, 25, 24, 23, 22, 21}, wantPages: 1},
		{name: "open one GitHub no longer resolves is left out", since: at(25), gone: []int{29}, want: []int{30, 28, 27, 26, 25, 24, 23, 22, 21}, wantPages: 1, wantBatches: 1},
		{
			name: "batch over GitHub's timeline limit is loaded again in halves", since: at(0), forcePushes: map[int]int{30: 200, 29: 200, 2: 3},
			want: intRange(30, 1), wantPages: 3,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var mu sync.Mutex
			pages, batches := 0, 0
			g := fakeGitHub(t, func(query string, vars map[string]any) string {
				mu.Lock()
				defer mu.Unlock()
				if m := aliasRe.FindAllStringSubmatch(query, -1); m != nil {
					batches++
					budget := githubTimelineCap
					aliases := []string{`"defaultBranchRef":{"name":"main"}`}
					for _, a := range m {
						n, _ := strconv.Atoi(a[1])
						if slices.Contains(tt.closed, n) {
							t.Errorf("summary of closed #%d asked", n)
						}
						if slices.Contains(tt.gone, n) {
							aliases = append(aliases, fmt.Sprintf(`"pr%d":null`, n))
							continue
						}
						count := min(tt.forcePushes[n], budget)
						budget -= count
						aliases = append(aliases, fmt.Sprintf(`"pr%d":{"number":%d,"title":"PR %d","state":"OPEN","updatedAt":%q,"headRefName":"main","timelineItems":{"filteredCount":%d}}`,
							n, n, n, at(n).Format(time.RFC3339), count))
					}
					var errs []string
					for _, n := range tt.gone {
						if strings.Contains(query, fmt.Sprintf("pr%d: pullRequest", n)) {
							errs = append(errs, fmt.Sprintf(`{"type":"NOT_FOUND","path":["repository","pr%d"],"message":"gone"}`, n))
						}
					}
					return `{"data":{"repository":{` + strings.Join(aliases, ",") + `}},"errors":[` + strings.Join(errs, ",") + `]}`
				}
				if !strings.Contains(query, "UPDATED_AT") {
					t.Errorf("query does not list by last update: %s", query)
				}
				pages++
				start := 0
				if c, ok := vars["cursor"].(string); ok {
					start, _ = strconv.Atoi(c)
				}
				end := min(start+10, 30)
				var nodes []string
				for i := start; i < end; i++ {
					n, state := 30-i, "OPEN"
					if slices.Contains(tt.closed, n) {
						state = "MERGED"
					}
					nodes = append(nodes, fmt.Sprintf(`{"number":%d,"state":%q,"updatedAt":%q}`, n, state, at(n).Format(time.RFC3339)))
				}
				return fmt.Sprintf(`{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":%t,"endCursor":"%d"},"nodes":[%s]}}}}`,
					end < 30, end, strings.Join(nodes, ","))
			})

			prs, err := g.UpdatedPullRequests(context.Background(), "o", "r", tt.since)
			if err != nil {
				t.Fatal(err)
			}

			var got []int
			for _, p := range prs {
				got = append(got, p.Number)
				open := !slices.Contains(tt.closed, p.Number)
				if hasSummary := p.Title != ""; hasSummary != open {
					t.Errorf("#%d has a summary: %v, want %v", p.Number, hasSummary, open)
				}
				if open && (!p.DefaultHead || p.ForcePushes != tt.forcePushes[p.Number]) {
					t.Errorf("#%d is %+v, want on the default branch with %d force pushes", p.Number, p, tt.forcePushes[p.Number])
				}
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("listed %v, want %v", got, tt.want)
			}
			if pages != tt.wantPages || tt.wantBatches > 0 && batches != tt.wantBatches || tt.wantBatches == 0 && len(tt.forcePushes) == 0 && batches > 0 {
				t.Errorf("%d pages and %d batches, want %d and %d", pages, batches, tt.wantPages, tt.wantBatches)
			}
		})
	}
}

// intRange is the numbers from a down to b.
func intRange(a, b int) []int {
	var r []int
	for n := a; n >= b; n-- {
		r = append(r, n)
	}
	return r
}

func TestChecks(t *testing.T) {
	tests := []struct {
		name, rollup, want string
	}{
		{name: "passing", rollup: `{"state":"SUCCESS"}`, want: "SUCCESS"},
		{name: "failing", rollup: `{"state":"FAILURE"}`, want: "FAILURE"},
		{name: "no checks", rollup: `null`, want: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			commits := fmt.Sprintf(`{"nodes":[{"commit":{"statusCheckRollup":%s}}]}`, tt.rollup)
			g := fakeGitHub(t, func(query string, _ map[string]any) string {
				if strings.Contains(query, "pullRequests(") || aliasRe.MatchString(query) {
					node := fmt.Sprintf(`{"number":1,"title":"t","updatedAt":"2026-10-01T00:00:00Z","headRefOid":"h","commits":%s,"timelineItems":{"filteredCount":0}}`, commits)
					return listingJSON(t, query, "", node)
				}
				return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"number":1,"title":"t","headRefOid":"h","commits":%s,"timelineItems":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}`, commits)
			})
			prs, err := g.OpenPullRequests(context.Background(), "o", "r")
			if err != nil {
				t.Fatal(err)
			}
			if len(prs) != 1 || prs[0].CI != tt.want {
				t.Errorf("listing: got %+v, want CI %q", prs, tt.want)
			}
			info, err := g.PullRequest(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1}, time.Time{})
			if err != nil {
				t.Fatal(err)
			}
			if info.CI != tt.want {
				t.Errorf("pull request: got CI %q, want %q", info.CI, tt.want)
			}
		})
	}
}

func TestReview(t *testing.T) {
	tests := []struct {
		name, reviews, want string
	}{
		{name: "no review", reviews: `[]`, want: ""},
		{name: "others' reviews only", reviews: `[{"viewerDidAuthor":false,"commit":{"oid":"a"}}]`, want: ""},
		{
			name:    "the viewer's latest among others'",
			reviews: `[{"viewerDidAuthor":true,"commit":{"oid":"a"}},{"viewerDidAuthor":true,"commit":{"oid":"b"}},{"viewerDidAuthor":false,"commit":{"oid":"c"}}]`,
			want:    "b",
		},
		{
			name:    "a review without its commit is skipped",
			reviews: `[{"viewerDidAuthor":true,"commit":{"oid":"a"}},{"viewerDidAuthor":true,"commit":null}]`,
			want:    "a",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			reviews := fmt.Sprintf(`{"nodes":%s}`, tt.reviews)
			g := fakeGitHub(t, func(query string, _ map[string]any) string {
				if strings.Contains(query, "pullRequests(") {
					return listingJSON(t, query, "", `{"number":1}`)
				}
				if !strings.Contains(query, reviewsField) {
					t.Errorf("query does not ask for the reviews: %s", query)
				}
				if aliasRe.MatchString(query) {
					node := fmt.Sprintf(`{"number":1,"title":"t","updatedAt":"2026-10-01T00:00:00Z","headRefOid":"h","reviews":%s,"timelineItems":{"filteredCount":0}}`, reviews)
					return listingJSON(t, query, "", node)
				}
				return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"number":1,"title":"t","headRefOid":"h","reviews":%s,"timelineItems":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}`, reviews)
			})
			prs, err := g.OpenPullRequests(context.Background(), "o", "r")
			if err != nil {
				t.Fatal(err)
			}
			if len(prs) != 1 || prs[0].Review != tt.want {
				t.Errorf("listing: got %+v, want review %q", prs, tt.want)
			}
			info, err := g.PullRequest(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1}, time.Time{})
			if err != nil {
				t.Fatal(err)
			}
			if info.Review != tt.want {
				t.Errorf("pull request: got review %q, want %q", info.Review, tt.want)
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

func TestViewedFiles(t *testing.T) {
	page := func(head, cursor string, more bool, files ...string) string {
		return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefOid":%q,"files":{"pageInfo":{"hasNextPage":%t,"endCursor":%q},"nodes":[%s]}}}}}`,
			head, more, cursor, strings.Join(files, ","))
	}
	file := func(path, state string) string { return fmt.Sprintf(`{"path":%q,"viewerViewedState":%q}`, path, state) }
	tests := []struct {
		name    string
		pages   map[string]string // by the cursor asked with, "" for none
		want    ViewedFiles
		wantErr bool
	}{
		{
			name:  "one page",
			pages: map[string]string{"": page("h1", "", false, file("a.go", "VIEWED"), file("b.go", "UNVIEWED"))},
			want:  ViewedFiles{ID: "PR_1", Head: "h1", States: map[string]string{"a.go": "VIEWED", "b.go": "UNVIEWED"}},
		},
		{
			name: "pages",
			pages: map[string]string{
				"":   page("h1", "c1", true, file("a.go", "VIEWED")),
				"c1": page("h1", "", false, file("b.go", "DISMISSED")),
			},
			want: ViewedFiles{ID: "PR_1", Head: "h1", States: map[string]string{"a.go": "VIEWED", "b.go": "DISMISSED"}},
		},
		{
			name: "pushed to between pages",
			pages: map[string]string{
				"":   page("h1", "c1", true, file("a.go", "VIEWED")),
				"c1": page("h2", "", false, file("b.go", "UNVIEWED")),
			},
			wantErr: true,
		},
		{name: "not found", pages: map[string]string{"": `{"data":{"repository":{"pullRequest":null}}}`}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := fakeGitHub(t, func(_ string, vars map[string]any) string {
				cursor, _ := vars["cursor"].(string)
				return tt.pages[cursor]
			})
			got, err := gh.ViewedFiles(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1})
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, want error %t", err, tt.wantErr)
			}
			if !tt.wantErr && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestMarkViewedBatches(t *testing.T) {
	paths := make([]string, 2*viewedBatch+1)
	for i := range paths {
		paths[i] = fmt.Sprintf("f%d.go", i)
	}
	tests := []struct {
		name      string
		on        bool
		wantField string
	}{
		{name: "mark", on: true, wantField: "markFileAsViewed"},
		{name: "unmark", wantField: "unmarkFileAsViewed"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sent []string
			requests := 0
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				requests++
				var answers []string
				for i := 0; vars[fmt.Sprintf("p%d", i)] != nil; i++ {
					if !strings.Contains(query, fmt.Sprintf("f%d: %s(input: {pullRequestId: $id, path: $p%d})", i, tt.wantField, i)) {
						t.Errorf("request %d does not %s $p%d: %s", requests, tt.wantField, i, query)
					}
					sent = append(sent, vars[fmt.Sprintf("p%d", i)].(string))
					answers = append(answers, fmt.Sprintf(`"f%d":{"pullRequest":{"headRefOid":"h%d"}}`, i, requests))
				}
				return `{"data":{` + strings.Join(answers, ",") + `}}`
			})
			head, err := gh.MarkViewed(context.Background(), "PR_1", paths, tt.on)
			if err != nil {
				t.Fatal(err)
			}
			if requests != 3 || !reflect.DeepEqual(sent, paths) {
				t.Errorf("%d requests sent %v, want 3 sending %v", requests, sent, paths)
			}
			if head != "h3" {
				t.Errorf("head %q, want the last answer's, h3", head)
			}
		})
	}
}

func TestReviewThreads(t *testing.T) {
	comment := func(id, author, state string, commit ...string) string {
		by := "null"
		if author != "" {
			typename := "User"
			if strings.HasSuffix(author, "-bot") {
				typename = "Bot"
			}
			by = `{"login":"` + author + `","__typename":"` + typename + `"}`
		}
		original := "null"
		if len(commit) > 0 {
			original = `{"oid":"` + commit[0] + `"}`
		}
		return fmt.Sprintf(`{"id":%q,"author":%s,"body":"text of %s","bodyHTML":"<p>text of %s</p>","createdAt":"2026-10-30T09:00:00Z","state":%q,"url":"https://github.com/o/r/pull/1#%s","diffHunk":"hunk of %s","originalCommit":%s}`,
			id, by, id, id, state, id, id, original)
	}
	page := func(cursor string, more bool, threads ...string) string {
		return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"reviewThreads":{"pageInfo":{"hasNextPage":%t,"endCursor":%q},"nodes":[%s]}}}}}`,
			more, cursor, strings.Join(threads, ","))
	}
	at := time.Date(2026, 10, 30, 9, 0, 0, 0, time.UTC)
	want := func(id, author string, pending bool) ThreadComment {
		return ThreadComment{ID: id, Author: author, Bot: strings.HasSuffix(author, "-bot"), Body: "text of " + id, BodyHTML: "<p>text of " + id + "</p>", At: at, Pending: pending,
			URL: "https://github.com/o/r/pull/1#" + id}
	}
	tests := []struct {
		name       string
		pages      map[string]string // by the cursor asked with, "" for none
		want       []Thread
		wantStatus int
	}{
		{
			name: "threads over two pages, with a deleted account's comment, a bot's and a pending one",
			pages: map[string]string{
				"": page("c1", true, `{"id":"T1","path":"a.go","line":12,"originalLine":10,"startLine":9,"originalStartLine":7,"diffSide":"RIGHT","subjectType":"LINE","viewerCanReply":true,`+
					`"viewerCanResolve":true,"comments":{"totalCount":2,"nodes":[`+comment("C1", "alice", "SUBMITTED", "abc1")+`,`+comment("C2", "", "PENDING", "def2")+`]}}`),
				"c1": page("", false, `{"id":"T2","path":"b.go","line":1,"originalLine":1,"startLine":1,"diffSide":"RIGHT","isResolved":true,"isOutdated":true,"subjectType":"FILE",`+
					`"viewerCanUnresolve":true,"comments":{"totalCount":102,"nodes":[`+comment("C3", "bob", "SUBMITTED")+`,`+comment("C4", "copilot-bot", "SUBMITTED")+`]}}`),
			},
			want: []Thread{
				{ID: "T1", Path: "a.go", Line: 12, OrigLine: 10, StartLine: 9, OrigStartLine: 7, Side: "RIGHT", Commit: "abc1", CanReply: true, CanResolve: true, Hunk: "hunk of C1",
					Comments: []ThreadComment{want("C1", "alice", false), want("C2", "", true)}},
				{ID: "T2", Path: "b.go", Side: "RIGHT", File: true, Resolved: true, Outdated: true, CanUnresolve: true, Hunk: "hunk of C3",
					Comments: []ThreadComment{want("C3", "bob", false), want("C4", "copilot-bot", false)}, More: 100},
			},
			wantStatus: http.StatusOK,
		},
		{name: "no threads is an empty list, not null", pages: map[string]string{"": page("", false)}, want: []Thread{}, wantStatus: http.StatusOK},
		{name: "GitHub fails", pages: map[string]string{"": "not json"}, wantStatus: http.StatusBadGateway},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := fakeGitHub(t, func(_ string, vars map[string]any) string {
				cursor, _ := vars["cursor"].(string)
				return tt.pages[cursor]
			})
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&Tracker{gh: gh, store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/threads", nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			var got struct{ Threads []Thread }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Threads, tt.want) {
				t.Errorf("got %+v\nwant %+v", got.Threads, tt.want)
			}
		})
	}
}

// TestResolveThread checks that a thread is resolved or unresolved on GitHub
// by its node id, that the page gets the state GitHub answers, and what a
// refusal or a failure answers.
func TestResolveThread(t *testing.T) {
	const id = "PRRT_kwDO-x_1"
	tests := []struct {
		name      string
		path      string // under /api/prs/
		answer    string // GitHub's, to the mutation
		wantField string // the mutation sent, none for no request
		wantCode  int
		want      ThreadState
		wantErr   string // in the error answered
	}{
		{
			name: "resolve", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":{"thread":{"isResolved":true,"viewerCanResolve":false,"viewerCanUnresolve":true}}}}`,
			wantCode: http.StatusOK, want: ThreadState{Resolved: true, CanUnresolve: true},
		},
		{
			name: "unresolve", path: "o/r/1/threads/" + id + "/unresolve", wantField: "unresolveReviewThread",
			answer:   `{"data":{"unresolveReviewThread":{"thread":{"isResolved":false,"viewerCanResolve":true,"viewerCanUnresolve":false}}}}`,
			wantCode: http.StatusOK, want: ThreadState{CanResolve: true},
		},
		{
			name: "a refusal for want of permission says what the token takes", path: "o/r/1/threads/" + id + "/unresolve", wantField: "unresolveReviewThread",
			answer:   `{"data":{"unresolveReviewThread":null},"errors":[{"type":"FORBIDDEN","path":["unresolveReviewThread"],"message":"Resource not accessible by personal access token"}]}`,
			wantCode: http.StatusForbidden, wantErr: "Resource not accessible by personal access token; unresolving a thread takes the repo scope",
		},
		{
			name: "a thread GitHub does not find", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":null},"errors":[{"type":"NOT_FOUND","path":["resolveReviewThread"],"message":"Could not resolve to a node with the global id of '` + id + `'"}]}`,
			wantCode: http.StatusBadGateway, wantErr: "github: Could not resolve to a node",
		},
		{
			name: "an answer without the thread", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":{"thread":null}}}`,
			wantCode: http.StatusBadGateway, wantErr: "github: the thread was not changed",
		},
		{name: "a pull request not tracked asks GitHub nothing", path: "o/r/2/threads/" + id + "/resolve", wantCode: http.StatusNotFound, wantErr: errNotFound.Error()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sent []string
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				sent = append(sent, query)
				if want := tt.wantField + "(input: {threadId: $id})"; !strings.Contains(query, want) || vars["id"] != id {
					t.Errorf("sent %s with %v, want %s with id %s", query, vars, want, id)
				}
				return tt.answer
			})
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path, nil)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&Tracker{gh: gh, store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if wantSent := map[bool]int{false: 0, true: 1}[tt.wantField != ""]; len(sent) != wantSent {
				t.Errorf("%d requests to GitHub, want %d", len(sent), wantSent)
			}
			var got struct {
				ThreadState
				Error string
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.ThreadState != tt.want || !strings.Contains(got.Error, tt.wantErr) || (tt.wantErr == "") != (got.Error == "") {
				t.Errorf("got %+v and error %q, want %+v and an error with %q", got.ThreadState, got.Error, tt.want, tt.wantErr)
			}
		})
	}
}

// TestAddReviewComments checks that comments go to a review in batches, as
// one alias each, and that a comment GitHub refuses is named by its index.
// The second batch starts with a reply, and the second comment is on a range.
func TestAddReviewComments(t *testing.T) {
	comments := make([]ReviewComment, 2*reviewBatch+1)
	var bodies []string
	for i := range comments {
		comments[i] = ReviewComment{Path: "a.go", Line: i + 1, Side: "RIGHT", Body: fmt.Sprintf("c%d", i)}
		bodies = append(bodies, comments[i].Body)
	}
	comments[reviewBatch].Thread, comments[reviewBatch].Line = "PRRT_1", 0
	comments[1].StartLine = 1
	tests := []struct {
		name         string
		null, fail   int  // the comments GitHub answers null for, and with an error on their alias; -1 for none
		stray        bool // GitHub answers an error on no alias
		wantRequests int
		wantRefused  map[int]string
		wantHeads    int
		wantErr      bool
	}{
		{
			name: "refusals are named by the index of their comment", null: reviewBatch + 3, fail: 2 * reviewBatch, wantRequests: 3,
			wantRefused: map[int]string{reviewBatch + 3: "github: not taken", 2 * reviewBatch: "github: line must be part of the diff"},
			wantHeads:   2*reviewBatch - 2,
		},
		{name: "an error on no alias fails them all", null: -1, fail: -1, stray: true, wantRequests: 1, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sent []string
			requests := 0
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				requests++
				var answers, errs []string
				for i := 0; vars[fmt.Sprintf("a%d", i)] != nil; i++ {
					in := vars[fmt.Sprintf("a%d", i)].(map[string]any)
					sent = append(sent, in["body"].(string))
					n := (requests-1)*reviewBatch + i
					reply := in["pullRequestReviewThreadId"] != nil
					if start, want := in["startLine"], comments[n].StartLine; want > 0 && (start != float64(want) || in["startSide"] != comments[n].Side) || want == 0 && start != nil {
						t.Errorf("comment %d starts at %v on %v, want %d", n, start, in["startSide"], want)
					}
					if field := map[bool]string{false: "addPullRequestReviewThread(", true: "addPullRequestReviewThreadReply("}[reply]; !strings.Contains(query, fmt.Sprintf("a%d: %s", i, field)) {
						t.Errorf("comment %d is not sent with %s: %s", n, field, query)
					}
					switch {
					case n == tt.null:
						answers = append(answers, fmt.Sprintf(`"a%d":{"thread":null}`, i))
					case n == tt.fail:
						answers = append(answers, fmt.Sprintf(`"a%d":null`, i))
						errs = append(errs, fmt.Sprintf(`{"type":"UNPROCESSABLE","path":["a%d"],"message":"line must be part of the diff"}`, i))
					case reply:
						answers = append(answers, fmt.Sprintf(`"a%d":{"comment":{"id":"C%d"}}`, i, n))
					default:
						answers = append(answers, fmt.Sprintf(`"a%d":{"thread":{"id":"T%d","pullRequest":{"headRefOid":"h"}}}`, i, n))
					}
				}
				if tt.stray {
					errs = append(errs, `{"message":"Something went wrong"}`)
				}
				return `{"data":{` + strings.Join(answers, ",") + `},"errors":[` + strings.Join(errs, ",") + `]}`
			})
			refused, heads, err := gh.AddReviewComments(context.Background(), "PRR_1", comments)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, want error %t", err, tt.wantErr)
			}
			if requests != tt.wantRequests || !reflect.DeepEqual(sent, bodies[:min(len(bodies), tt.wantRequests*reviewBatch)]) {
				t.Errorf("%d requests sent %v, want %d", requests, sent, tt.wantRequests)
			}
			got := map[int]string{}
			for i, err := range refused {
				got[i] = err.Error()
			}
			if !tt.wantErr && !reflect.DeepEqual(got, tt.wantRefused) {
				t.Errorf("refused %v, want %v", got, tt.wantRefused)
			}
			if len(heads) != tt.wantHeads {
				t.Errorf("%d heads, want %d", len(heads), tt.wantHeads)
			}
		})
	}
}

func TestCannotWrite(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want bool
	}{
		{name: "token without the scope", err: gqlErrors{{Type: "INSUFFICIENT_SCOPES", Message: "Your token has not been granted the required scopes"}}, want: true},
		{name: "forbidden, by single sign-on for one", err: gqlErrors{{Type: "FORBIDDEN", Message: "Resource protected by organization SAML enforcement"}}, want: true},
		{name: "resource not accessible, without a type", err: gqlErrors{{Message: "Resource not accessible by integration"}}, want: true},
		{name: "refused as 401", err: &statusError{code: http.StatusUnauthorized}, want: true},
		{name: "refused as 403, wrapped", err: fmt.Errorf("posting: %w", &statusError{code: http.StatusForbidden}), want: true},
		{name: "a 403 for a rate limit is not one", err: &statusError{code: http.StatusForbidden, msg: `github: 403 Forbidden: {"message":"You have exceeded a secondary Rate Limit."}`}},
		{name: "GitHub down", err: &statusError{code: http.StatusBadGateway}},
		{name: "a refusal of what was asked", err: gqlErrors{{Type: "UNPROCESSABLE", Message: "Can not approve your own pull request"}}},
		{name: "no answer", err: context.DeadlineExceeded},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := cannotWrite(tt.err); got != tt.want {
				t.Errorf("cannotWrite(%v) = %t, want %t", tt.err, got, tt.want)
			}
		})
	}
}

func TestChangesBy(t *testing.T) {
	tests := []struct {
		name   string
		answer string
		want   []string
	}{
		{name: "no verdict", answer: `{"nodes":[]}`},
		{
			name: "only those asking for changes",
			answer: `{"nodes":[{"author":{"login":"alice"},"state":"APPROVED"},{"author":{"login":"bob"},"state":"CHANGES_REQUESTED"},` +
				`{"author":null,"state":"CHANGES_REQUESTED"},{"author":{"login":"carol"},"state":"CHANGES_REQUESTED"}]}`,
			want: []string{"bob", "carol"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var v gqlVerdicts
			if err := json.Unmarshal([]byte(tt.answer), &v); err != nil {
				t.Fatal(err)
			}
			if got := v.changesBy(); !slices.Equal(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestSummaryBot(t *testing.T) {
	tests := []struct {
		author string
		want   bool
	}{
		{author: `{"login":"dependabot","__typename":"Bot"}`, want: true},
		{author: `{"login":"alice","__typename":"User"}`},
		{author: `null`},
	}
	for _, tt := range tests {
		var n gqlSummary
		if err := json.Unmarshal([]byte(`{"number":1,"author":`+tt.author+`}`), &n); err != nil {
			t.Fatal(err)
		}
		if got := n.summary("main").Bot; got != tt.want {
			t.Errorf("author %s: bot %v, want %v", tt.author, got, tt.want)
		}
	}
}
