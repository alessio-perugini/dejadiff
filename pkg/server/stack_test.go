package server

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestStackIndex(t *testing.T) {
	pr := func(n int, base, head string) github.PRSummary {
		return github.PRSummary{Number: n, BaseRef: base, HeadRef: head}
	}
	fork := func(n int, base, head string) github.PRSummary {
		p := pr(n, base, head)
		p.CrossRepo = true
		return p
	}
	trunk := func(n int, base, head string) github.PRSummary {
		p := pr(n, base, head)
		p.DefaultHead = true
		return p
	}
	tests := []struct {
		name   string
		prs    []github.PRSummary
		number int
		want   []int
	}{
		{name: "not stacked", prs: []github.PRSummary{pr(1, "main", "a"), pr(2, "main", "b")}, number: 1, want: []int{1}},
		{
			name:   "middle of a stack",
			prs:    []github.PRSummary{pr(3, "b", "c"), pr(1, "main", "a"), pr(2, "a", "b"), pr(9, "main", "z")},
			number: 2,
			want:   []int{1, 2, 3},
		},
		{name: "top of a stack", prs: []github.PRSummary{pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "b", "c")}, number: 3, want: []int{1, 2, 3}},
		{
			name:   "bottom of a branching stack holds both branches, depth first",
			prs:    []github.PRSummary{pr(1, "main", "a"), pr(4, "a", "d"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 1,
			want:   []int{1, 2, 3, 4},
		},
		{
			name:   "one branch of a branching stack leaves the other out",
			prs:    []github.PRSummary{pr(1, "main", "a"), pr(4, "a", "d"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 4,
			want:   []int{1, 4},
		},
		{
			name:   "nothing is based on a fork's branch of the same name",
			prs:    []github.PRSummary{fork(1, "main", "main"), pr(2, "main", "b"), fork(3, "main", "b"), pr(4, "b", "d")},
			number: 4,
			want:   []int{2, 4},
		},
		{
			name:   "nothing is based on the default branch",
			prs:    []github.PRSummary{trunk(1, "release", "main"), pr(2, "main", "b")},
			number: 2,
			want:   []int{2},
		},
		{
			name:   "a branch two pull requests share links to neither",
			prs:    []github.PRSummary{pr(5, "release", "a"), pr(1, "main", "a"), pr(2, "a", "b")},
			number: 2,
			want:   []int{2},
		},
		{
			name: "nothing is based on a trunk, a branch more pull requests are based on than a stack has",
			prs: []github.PRSummary{pr(1, "main", "develop"), pr(2, "develop", "b"), pr(3, "develop", "c"), pr(4, "develop", "d"),
				pr(5, "develop", "e"), pr(6, "develop", "f"), pr(7, "develop", "g"), pr(8, "g", "h")},
			number: 7,
			want:   []int{7, 8},
		},
		{
			name:   "branches based on each other in a circle",
			prs:    []github.PRSummary{pr(1, "c", "a"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 1,
			want:   []int{2, 3, 1},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := newStackIndex(tt.prs).stack(tt.number); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

// stackFixture is a stack of pull requests, o/r#1 on main, #2 on #1's
// branch, #3 on #2's and #4 on #3's, mirrored where a Tracker finds it, and
// tracked with the revisions each went through:
//
//	#1  r1 a.txt on main0, r2 the same rebased onto main1 and amended
//	#2  r1 b.txt on #1 r1, r2 stacked again on #1 r2, r3 amended b.txt's first line and added x.txt
//	#3  r1 c.txt and a line at the end of b.txt on #2 r1, r2 stacked again on #2 r2
//	#4  r1 d.txt and another first line of b.txt on #3 r1
//
// So #3 is not stacked on the latest revision of #2, and #4 on neither of
// #3's, nor does it replay cleanly onto them.
type stackFixture struct {
	store    *tracker.Store
	reposDir string
	// main1 is main after it moved; a to d hold the revisions of #1 to #4.
	main1      string
	a, b, c, d []string
}

func newStackFixture(t *testing.T) stackFixture {
	t.Helper()
	g := newTestRepo(t)
	const six = "1\n2\n3\n4\n5\n6\n"
	main0 := g.Commit(map[string]string{"base.txt": "base\n", "CODEOWNERS": "* @o/all\nb.txt @bee\n"})
	var f stackFixture
	f.a = append(f.a, g.Commit(map[string]string{"a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n"}))
	f.b = append(f.b, g.Commit(map[string]string{"b.txt": six}))
	f.c = append(f.c, g.Commit(map[string]string{"c.txt": "c\n", "b.txt": six + "c\n"}))
	f.d = append(f.d, g.Commit(map[string]string{"d.txt": "d\n", "b.txt": "uno\n2\n3\n4\n5\n6\nc\n"}))
	g.Checkout(main0)
	f.main1 = g.Commit(map[string]string{"main.txt": "moved\n"})
	f.a = append(f.a, g.Commit(map[string]string{"a.txt": "1\n2\n3\n4\n5\n6\n7\neight\n"}))
	f.b = append(f.b, g.Commit(map[string]string{"b.txt": six}))
	f.c = append(f.c, g.Commit(map[string]string{"c.txt": "c\n", "b.txt": six + "c\n"}))
	g.Checkout(f.b[1])
	f.b = append(f.b, g.Commit(map[string]string{"b.txt": "one\n2\n3\n4\n5\n6\n", "x.txt": "x\n"}))
	f.reposDir = t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(f.reposDir, "o", "r.git"))
	var err error
	if f.store, err = tracker.LoadStore(filepath.Join(t.TempDir(), "state.json")); err != nil {
		t.Fatal(err)
	}
	rev := func(n int, sha, base string) tracker.Revision { return tracker.Revision{N: n, SHA: sha, Base: base} }
	prs := []tracker.PR{
		{BaseRef: "main", HeadRef: "a", Revisions: []tracker.Revision{rev(1, f.a[0], main0), rev(2, f.a[1], f.main1)}},
		{BaseRef: "a", HeadRef: "b", Revisions: []tracker.Revision{rev(1, f.b[0], f.a[0]), rev(2, f.b[1], f.a[1]), rev(3, f.b[2], f.a[1])}},
		{BaseRef: "b", HeadRef: "c", Revisions: []tracker.Revision{rev(1, f.c[0], f.b[0]), rev(2, f.c[1], f.b[1])}},
		{BaseRef: "c", HeadRef: "d", Revisions: []tracker.Revision{rev(1, f.d[0], f.c[0])}},
	}
	for i, pr := range prs {
		pr.PRRef = github.PRRef{Owner: "o", Repo: "r", Number: i + 1}
		pr.State, pr.Title = "OPEN", fmt.Sprintf("PR %d", i+1)
		if _, err := f.store.Upsert(pr.Key(), func(p *tracker.PR) { *p = pr }); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func TestStackDiff(t *testing.T) {
	f := newStackFixture(t)
	handler := NewServer(&tracker.Tracker{Store: f.store, ReposDir: f.reposDir}, f.store).Handler()
	type file struct {
		Path string
		PRs  []int
	}
	tests := []struct {
		name         string
		query        string
		wantCode     int
		wantFiles    []file
		wantFrom     string // the left side, when it is a commit
		wantTo       string // the right side, when it is a commit
		wantReplayed []int
		wantReplays  []string
		wantConflict []string
		wantSides    []stackSide // when not every member is only on the right
		wantRebased  bool
		wantB        []string          // the changed lines of b.txt
		wantOwners   map[string]string // what owns some files, as owned spells it
	}{
		{
			name: "stack stacked again folds into its top", query: "to=1.2,2.2,3.2", wantCode: http.StatusOK,
			wantFiles: []file{{"a.txt", []int{1}}, {"b.txt", []int{2, 3}}, {"c.txt", []int{3}}}, wantFrom: f.main1, wantTo: f.c[1],
			wantOwners: map[string]string{"a.txt": "@o/all:[1]", "b.txt": "@bee:[2]"},
		},
		{
			name: "member not on the latest revision of the one below is replayed onto it", query: "to=1.2,2.3,3.2", wantCode: http.StatusOK,
			wantFiles: []file{{"a.txt", []int{1}}, {"b.txt", []int{2, 3}}, {"c.txt", []int{3}}, {"x.txt", []int{2}}}, wantFrom: f.main1, wantReplayed: []int{3},
			wantB: []string{"+one", "+2", "+3", "+4", "+5", "+6", "+c"},
		},
		{
			name: "replay that does not apply keeps the conflict markers", query: "to=1.2,2.3,3.2,4.1", wantCode: http.StatusOK,
			wantFiles:    []file{{"a.txt", []int{1}}, {"b.txt", []int{2, 3, 4}}, {"c.txt", []int{3}}, {"d.txt", []int{4}}, {"x.txt", []int{2}}},
			wantFrom:     f.main1,
			wantReplayed: []int{3, 4},
			wantReplays:  []string{"b.txt"},
		},
		{
			name: "upper part of the stack", query: "to=2.2,3.2", wantCode: http.StatusOK,
			wantFiles: []file{{"b.txt", []int{2, 3}}, {"c.txt", []int{3}}}, wantFrom: f.a[1], wantTo: f.c[1],
		},
		{
			name: "what changed since an older state, without what main brought", query: "from=1.1,2.1,3.1&to=1.2,2.3,3.2", wantCode: http.StatusOK,
			wantFiles:    []file{{"a.txt", []int{1}}, {"b.txt", []int{2, 3}}, {"x.txt", []int{2}}},
			wantReplayed: []int{3},
			wantSides:    []stackSide{{Number: 1, From: 1, To: 2}, {Number: 2, From: 1, To: 3}, {Number: 3, From: 1, To: 2, Behind: true}},
			wantRebased:  true,
			wantB:        []string{"-1", "+one"},
		},
		{
			name: "member only on the right shows in full", query: "from=1.1&to=1.2,2.2", wantCode: http.StatusOK,
			wantFiles:   []file{{"a.txt", []int{1}}, {"b.txt", []int{2}}},
			wantTo:      f.b[1],
			wantSides:   []stackSide{{Number: 1, From: 1, To: 2}, {Number: 2, To: 2}},
			wantRebased: true,
		},
		{
			name: "members above the left side show in full on the base that did not move", query: "from=1.2&to=1.2,2.2", wantCode: http.StatusOK,
			wantFiles: []file{{"b.txt", []int{2}}},
			wantTo:    f.b[1],
			wantSides: []stackSide{{Number: 1, From: 2, To: 2}, {Number: 2, To: 2}},
		},
		{
			name: "file dropped since review is the member's that dropped it", query: "from=1.2,2.3&to=1.2,2.2", wantCode: http.StatusOK,
			wantFiles: []file{{"b.txt", []int{2}}, {"x.txt", []int{2}}},
			wantTo:    f.b[1],
			wantSides: []stackSide{{Number: 1, From: 2, To: 2}, {Number: 2, From: 3, To: 2}},
			wantB:     []string{"-one", "+1"},
		},
		{
			name: "replay that does not apply on both sides", query: "from=1.2,2.3,3.2,4.1&to=1.2,2.3,3.2,4.1", wantCode: http.StatusOK,
			wantReplayed: []int{3, 4},
			wantReplays:  []string{"b.txt"},
			wantConflict: []string{"b.txt"},
		},
		{name: "members not based on each other", query: "to=1.2,3.2", wantCode: http.StatusBadRequest},
		{name: "members out of order", query: "to=2.2,1.2", wantCode: http.StatusBadRequest},
		{name: "member twice", query: "to=1.2,2.2,2.3", wantCode: http.StatusBadRequest},
		{name: "left member not on the right", query: "from=4.1&to=1.2", wantCode: http.StatusBadRequest},
		{name: "left members out of order", query: "from=2.1,1.1&to=1.2,2.2", wantCode: http.StatusBadRequest},
		{name: "left side without the bottom", query: "from=2.2&to=1.2,2.2", wantCode: http.StatusBadRequest},
		{name: "left side longer than the right", query: "from=1.2,2.2&to=1.2", wantCode: http.StatusBadRequest},
		{name: "member not tracked", query: "to=9.1", wantCode: http.StatusBadRequest},
		{name: "revision that does not exist", query: "to=1.7", wantCode: http.StatusBadRequest},
		{name: "member without a revision", query: "to=1", wantCode: http.StatusBadRequest},
		{name: "no member", query: "from=1.1", wantCode: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/o/r/stack/diff?"+tt.query, nil))
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if tt.wantCode != http.StatusOK {
				return
			}
			var got stackDiffResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var files []file
			for _, f := range got.Files {
				files = append(files, file{f.New, f.PRs})
			}
			var replayed []int
			for _, m := range got.Members {
				if m.Behind {
					replayed = append(replayed, m.Number)
				}
			}
			if !reflect.DeepEqual(files, tt.wantFiles) || !reflect.DeepEqual(replayed, tt.wantReplayed) ||
				!reflect.DeepEqual(got.Replays, append([]string{}, tt.wantReplays...)) ||
				!reflect.DeepEqual(got.Conflicts, append([]string{}, tt.wantConflict...)) || got.Rebased != tt.wantRebased {
				t.Errorf("files %v, replayed %v with conflicts in %q and %q on the left, rebased %t; want %v, replayed %v with conflicts in %q and %q, rebased %t",
					files, replayed, got.Replays, got.Conflicts, got.Rebased, tt.wantFiles, tt.wantReplayed, tt.wantReplays, tt.wantConflict, tt.wantRebased)
			}
			if (tt.wantFrom != "" && got.From != tt.wantFrom) || (tt.wantTo != "" && got.To != tt.wantTo) {
				t.Errorf("diff %s..%s, want %s..%s", got.From, got.To, tt.wantFrom, tt.wantTo)
			}
			for _, fc := range got.Files {
				if want, ok := tt.wantOwners[fc.New]; ok && owned(fc.Owners) != want {
					t.Errorf("%s: owners %q, want %q", fc.New, owned(fc.Owners), want)
				}
			}
			if tt.wantSides != nil && !reflect.DeepEqual(got.Members, tt.wantSides) {
				t.Errorf("members %+v, want %+v", got.Members, tt.wantSides)
			}
			if tt.wantB != nil {
				repo := &git.Repo{Dir: filepath.Join(f.reposDir, "o", "r.git")}
				diff, err := repo.DiffPaths(context.Background(), got.From, got.To, []string{"b.txt"}, git.DiffOptions{Context: 3})
				if err != nil {
					t.Fatal(err)
				}
				if lines := changedLines(diff); !reflect.DeepEqual(lines, tt.wantB) {
					t.Errorf("b.txt changes %q, want %q", lines, tt.wantB)
				}
			}
		})
	}
}

func TestStackRangeDiff(t *testing.T) {
	f := newStackFixture(t)
	handler := NewServer(&tracker.Tracker{Store: f.store, ReposDir: f.reposDir}, f.store).Handler()
	tests := []struct {
		name  string
		query string
		want  map[int][]string // how each member's commits pair up
	}{
		{
			name:  "members on both sides",
			query: "from=1.1,2.1,3.1&to=1.2,2.3,3.2",
			want:  map[int][]string{1: {"!"}, 2: {"=", ">"}, 3: {"="}},
		},
		{name: "member only on the right has every commit new", query: "from=1.1&to=1.2,2.2", want: map[int][]string{1: {"!"}, 2: {">"}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/o/r/stack/rangediff?"+tt.query, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var got struct{ Members []stackRangeDiff }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			marks := map[int][]string{}
			for _, m := range got.Members {
				for line := range strings.SplitSeq(m.Text, "\n") {
					if r := rdHeadRe.FindStringSubmatch(line); r != nil {
						marks[m.Number] = append(marks[m.Number], r[1])
					}
				}
			}
			if !reflect.DeepEqual(marks, tt.want) {
				t.Errorf("got %v, want %v", marks, tt.want)
			}
		})
	}
}

func TestStackMembers(t *testing.T) {
	f := newStackFixture(t)
	// #8, merged from a fork's main, is tracked but no longer listed.
	merged := tracker.PR{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 8}, State: "MERGED", BaseRef: "main", HeadRef: "main"}
	if _, err := f.store.Upsert(merged.Key(), func(p *tracker.PR) { *p = merged }); err != nil {
		t.Fatal(err)
	}
	// GitHub lists #1 to #4 at their latest heads, #5 based on #1's branch,
	// #6 from a fork whose branch is named like #2's and #7, from main, the
	// default branch, into a release branch.
	row := func(n int, base, head string, fork bool) string {
		return fmt.Sprintf(`{"number":%d,"title":"PR %d","state":"OPEN","baseRefName":%q,"headRefName":%q,"headRefOid":"h%d",`+
			`"isCrossRepository":%t,"timelineItems":{"filteredCount":0}}`, n, n, base, head, n, fork)
	}
	rows := []string{row(1, "main", "a", false), row(2, "a", "b", false), row(3, "b", "c", false), row(4, "c", "d", false),
		row(5, "a", "e", false), row(6, "main", "b", true), row(7, "release", "main", false)}
	g := fakeGitHub(t, func(query string, _ map[string]any) string {
		return listingJSON(t, query, "main", rows...)
	})
	type member struct {
		Number, StackedOn int
		Tracked, Behind   bool
	}
	tests := []struct {
		name string
		path string
		// listed has GitHub list the open pull requests first; offline,
		// GitHub is not asked again.
		listed bool
		status int // 200 when zero
		want   []member
	}{
		{
			name: "top of the stack, its members not stacked on the latest revision of the one below",
			path: "prs/o/r/4/stack", want: []member{{1, 0, true, false}, {2, 1, true, false}, {3, 2, true, true}, {4, 3, true, true}},
		},
		{
			name: "bottom of the stack holds both branches above it",
			path: "prs/o/r/1/stack", want: []member{{1, 0, true, false}, {2, 1, true, false}, {3, 2, true, true}, {4, 3, true, true}, {5, 1, false, false}},
		},
		{name: "one no longer open is in no stack", path: "prs/o/r/8/stack"},
		{
			name: "list of the open pull requests",
			path: "repos/o/r/open",
			want: []member{{1, 0, true, false}, {2, 1, true, false}, {3, 2, true, false}, {4, 3, true, false}, {5, 1, false, false},
				{6, 0, false, false}, {7, 0, false, false}},
		},
		{
			name: "stack offline, as last listed", path: "prs/o/r/4/stack?offline=1", listed: true,
			want: []member{{1, 0, true, false}, {2, 1, true, false}, {3, 2, true, true}, {4, 3, true, true}},
		},
		// Before the first listing, the tracked pull requests last synced
		// open do not tell which branches are a fork's or the default one.
		{name: "stack offline before the first listing", path: "prs/o/r/4/stack?offline=1", status: http.StatusNoContent},
		{
			name: "list offline before the first listing, without stacks", path: "repos/o/r/open?offline=1",
			want: []member{{4, 0, true, false}, {3, 0, true, false}, {2, 0, true, false}, {1, 0, true, false}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tracker := &tracker.Tracker{GH: g, Store: f.store, ReposDir: f.reposDir}
			if tt.listed {
				if _, err := tracker.OpenPullRequests(context.Background(), "o", "r", false); err != nil {
					t.Fatal(err)
				}
			}
			if strings.Contains(tt.path, "offline=1") {
				tracker.GH = fakeGitHub(t, func(query string, _ map[string]any) string {
					t.Errorf("asked GitHub offline: %s", query)
					return `{}`
				})
			}
			rec := httptest.NewRecorder()
			NewServer(tracker, f.store).Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/"+tt.path, nil))
			if rec.Code != cmp.Or(tt.status, http.StatusOK) {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			if rec.Code == http.StatusNoContent {
				return
			}
			var got struct{ Members, PRs []stackMember }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var members []member
			for _, m := range slices.Concat(got.Members, got.PRs) {
				members = append(members, member{m.Number, m.StackedOn, m.Tracked != nil, m.Behind})
			}
			if !reflect.DeepEqual(members, tt.want) {
				t.Errorf("got %+v, want %+v", members, tt.want)
			}
		})
	}
}
