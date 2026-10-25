package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func TestStackIndex(t *testing.T) {
	pr := func(n int, base, head string) PRSummary { return PRSummary{Number: n, BaseRef: base, HeadRef: head} }
	fork := func(n int, base, head string) PRSummary {
		p := pr(n, base, head)
		p.CrossRepo = true
		return p
	}
	trunk := func(n int, base, head string) PRSummary {
		p := pr(n, base, head)
		p.DefaultHead = true
		return p
	}
	tests := []struct {
		name   string
		prs    []PRSummary
		number int
		want   []int
	}{
		{name: "not stacked", prs: []PRSummary{pr(1, "main", "a"), pr(2, "main", "b")}, number: 1, want: []int{1}},
		{
			name:   "middle of a stack",
			prs:    []PRSummary{pr(3, "b", "c"), pr(1, "main", "a"), pr(2, "a", "b"), pr(9, "main", "z")},
			number: 2,
			want:   []int{1, 2, 3},
		},
		{name: "top of a stack", prs: []PRSummary{pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "b", "c")}, number: 3, want: []int{1, 2, 3}},
		{
			name:   "bottom of a branching stack holds both branches, depth first",
			prs:    []PRSummary{pr(1, "main", "a"), pr(4, "a", "d"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 1,
			want:   []int{1, 2, 3, 4},
		},
		{
			name:   "one branch of a branching stack leaves the other out",
			prs:    []PRSummary{pr(1, "main", "a"), pr(4, "a", "d"), pr(2, "a", "b"), pr(3, "b", "c")},
			number: 4,
			want:   []int{1, 4},
		},
		{
			name:   "nothing is based on a fork's branch of the same name",
			prs:    []PRSummary{fork(1, "main", "main"), pr(2, "main", "b"), fork(3, "main", "b"), pr(4, "b", "d")},
			number: 4,
			want:   []int{2, 4},
		},
		{
			name:   "nothing is based on the default branch",
			prs:    []PRSummary{trunk(1, "release", "main"), pr(2, "main", "b")},
			number: 2,
			want:   []int{2},
		},
		{
			name:   "a branch two pull requests share links to neither",
			prs:    []PRSummary{pr(5, "release", "a"), pr(1, "main", "a"), pr(2, "a", "b")},
			number: 2,
			want:   []int{2},
		},
		{
			name: "nothing is based on a trunk, a branch more pull requests are based on than a stack has",
			prs: []PRSummary{pr(1, "main", "develop"), pr(2, "develop", "b"), pr(3, "develop", "c"), pr(4, "develop", "d"),
				pr(5, "develop", "e"), pr(6, "develop", "f"), pr(7, "develop", "g"), pr(8, "g", "h")},
			number: 7,
			want:   []int{7, 8},
		},
		{
			name:   "branches based on each other in a circle",
			prs:    []PRSummary{pr(1, "c", "a"), pr(2, "a", "b"), pr(3, "b", "c")},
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
	store    *Store
	reposDir string
	// main1 is main after it moved; a to d hold the revisions of #1 to #4.
	main1      string
	a, b, c, d []string
}

func newStackFixture(t *testing.T) stackFixture {
	t.Helper()
	g := newTestRepo(t)
	const six = "1\n2\n3\n4\n5\n6\n"
	main0 := g.commit(map[string]string{"base.txt": "base\n"})
	var f stackFixture
	f.a = append(f.a, g.commit(map[string]string{"a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n"}))
	f.b = append(f.b, g.commit(map[string]string{"b.txt": six}))
	f.c = append(f.c, g.commit(map[string]string{"c.txt": "c\n", "b.txt": six + "c\n"}))
	f.d = append(f.d, g.commit(map[string]string{"d.txt": "d\n", "b.txt": "uno\n2\n3\n4\n5\n6\nc\n"}))
	g.checkout(main0)
	f.main1 = g.commit(map[string]string{"main.txt": "moved\n"})
	f.a = append(f.a, g.commit(map[string]string{"a.txt": "1\n2\n3\n4\n5\n6\n7\neight\n"}))
	f.b = append(f.b, g.commit(map[string]string{"b.txt": six}))
	f.c = append(f.c, g.commit(map[string]string{"c.txt": "c\n", "b.txt": six + "c\n"}))
	g.checkout(f.b[1])
	f.b = append(f.b, g.commit(map[string]string{"b.txt": "one\n2\n3\n4\n5\n6\n", "x.txt": "x\n"}))
	f.reposDir = t.TempDir()
	g.git("clone", "--quiet", "--bare", ".", filepath.Join(f.reposDir, "o", "r.git"))
	var err error
	if f.store, err = LoadStore(filepath.Join(t.TempDir(), "state.json")); err != nil {
		t.Fatal(err)
	}
	rev := func(n int, sha, base string) Revision { return Revision{N: n, SHA: sha, Base: base} }
	prs := []PR{
		{BaseRef: "main", HeadRef: "a", Revisions: []Revision{rev(1, f.a[0], main0), rev(2, f.a[1], f.main1)}},
		{BaseRef: "a", HeadRef: "b", Revisions: []Revision{rev(1, f.b[0], f.a[0]), rev(2, f.b[1], f.a[1]), rev(3, f.b[2], f.a[1])}},
		{BaseRef: "b", HeadRef: "c", Revisions: []Revision{rev(1, f.c[0], f.b[0]), rev(2, f.c[1], f.b[1])}},
		{BaseRef: "c", HeadRef: "d", Revisions: []Revision{rev(1, f.d[0], f.c[0])}},
	}
	for i, pr := range prs {
		pr.PRRef = PRRef{Owner: "o", Repo: "r", Number: i + 1}
		pr.State, pr.Title = "OPEN", fmt.Sprintf("PR %d", i+1)
		if _, err := f.store.Upsert(pr.Key(), func(p *PR) { *p = pr }); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func TestStackMembers(t *testing.T) {
	f := newStackFixture(t)
	// #8, merged from a fork's main, is tracked but no longer listed.
	merged := PR{PRRef: PRRef{Owner: "o", Repo: "r", Number: 8}, State: "MERGED", BaseRef: "main", HeadRef: "main"}
	if _, err := f.store.Upsert(merged.Key(), func(p *PR) { *p = merged }); err != nil {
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
	g := fakeGitHub(t, func(string, map[string]any) string {
		return `{"data":{"repository":{"defaultBranchRef":{"name":"main"},"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[` +
			strings.Join(rows, ",") + `]}}}}`
	})
	type member struct {
		Number, StackedOn int
		Tracked, Behind   bool
	}
	tests := []struct {
		name string
		path string
		want []member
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
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			handler := NewServer(&Tracker{gh: g, store: f.store, reposDir: f.reposDir}, f.store).Handler()
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/"+tt.path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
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
