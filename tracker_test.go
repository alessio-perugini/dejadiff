package main

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestParsePRRef(t *testing.T) {
	tests := []struct {
		in      string
		want    PRRef
		wantErr bool
	}{
		{in: "https://github.com/fiskaly/meta/pull/123", want: PRRef{"fiskaly", "meta", 123}},
		{in: "https://github.com/fiskaly/meta/pull/123/files#diff-abc", want: PRRef{"fiskaly", "meta", 123}},
		{in: "github.com/fiskaly/meta/pull/7", want: PRRef{"fiskaly", "meta", 7}},
		{in: " fiskaly/meta#42 ", want: PRRef{"fiskaly", "meta", 42}},
		{in: "fiskaly/my.repo-x/pull/1", want: PRRef{"fiskaly", "my.repo-x", 1}},
		{in: "https://github.com/Fiskaly/Meta/pull/5", want: PRRef{"fiskaly", "meta", 5}},
		{in: "https://github.com/fiskaly/meta/issues/1", wantErr: true},
		{in: "../meta#1", wantErr: true},
		{in: "fiskaly/meta#0", wantErr: true},
		{in: "", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			got, err := ParsePRRef(tt.in)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if got != tt.want {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestHeadSequence(t *testing.T) {
	type seed struct {
		SHA    string
		Forced bool
	}
	tests := []struct {
		name   string
		pushes []ForcePush
		head   string
		want   []seed
	}{
		{
			name: "no force push",
			head: "a",
			want: []seed{{"a", false}},
		},
		{
			name:   "one force push",
			pushes: []ForcePush{{Before: "a", After: "b"}},
			head:   "b",
			want:   []seed{{"a", false}, {"b", true}},
		},
		{
			name:   "normal push after a force push",
			pushes: []ForcePush{{Before: "a", After: "b"}},
			head:   "c",
			want:   []seed{{"a", false}, {"b", true}, {"c", false}},
		},
		{
			name:   "consecutive force pushes",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "b", After: "c"}},
			head:   "c",
			want:   []seed{{"a", false}, {"b", true}, {"c", true}},
		},
		{
			name:   "normal push between force pushes",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "c", After: "d"}},
			head:   "d",
			want:   []seed{{"a", false}, {"b", true}, {"c", false}, {"d", true}},
		},
		{
			name:   "overwritten commit garbage collected",
			pushes: []ForcePush{{Before: "", After: "b"}},
			head:   "b",
			want:   []seed{{"b", true}},
		},
		{
			name:   "force push back to an earlier head",
			pushes: []ForcePush{{Before: "a", After: "b"}, {Before: "b", After: "a"}},
			head:   "a",
			want:   []seed{{"a", false}, {"b", true}, {"a", true}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got []seed
			for _, s := range headSequence(tt.pushes, tt.head) {
				got = append(got, seed{s.SHA, s.Push != nil})
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestBuildRevisions(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"f": "a\nb\nc\n"})
	r1 := g.commit(map[string]string{"f": "a\nB\nc\n"})
	r2 := g.commit(map[string]string{"g": "new\n"})
	g.checkout(base)
	upstream := g.commit(map[string]string{"h": "upstream\n"})
	g.commit(map[string]string{"f": "a\nB\nc\n"})
	r3 := g.commit(map[string]string{"g": "new, amended\n"})

	seeds := headSequence([]ForcePush{{Before: r2, After: r3, Actor: "alice"}}, r3)
	revs, err := buildRevisions(context.Background(), g.repo, []string{upstream}, append([]revSeed{{SHA: r1}}, seeds...), nil)
	if err != nil {
		t.Fatal(err)
	}

	type summary struct {
		SHA, Base, Kind, Actor string
		Rebased                bool
		Commits                int
		Stat                   Stat
	}
	var got []summary
	for _, r := range revs {
		got = append(got, summary{r.SHA, r.Base, r.Kind, r.Actor, r.Rebased, len(r.Commits), r.Stat})
	}
	want := []summary{
		{r1, base, KindInitial, "", false, 1, Stat{Files: 1, Additions: 1, Deletions: 1}},
		{r2, base, KindPush, "", false, 2, Stat{Files: 2, Additions: 2, Deletions: 1}},
		{r3, upstream, KindForcePush, "alice", true, 2, Stat{Files: 2, Additions: 2, Deletions: 1}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

func TestPRMoved(t *testing.T) {
	pr := PR{Revisions: []Revision{{SHA: "a"}, {SHA: "b"}}, ForcePushes: 1}
	tests := []struct {
		name        string
		head        string
		forcePushes int
		want        bool
	}{
		{name: "same head and history", head: "b", forcePushes: 1, want: false},
		{name: "new head", head: "c", forcePushes: 1, want: true},
		{name: "force-pushed away and back to the same head", head: "b", forcePushes: 3, want: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := pr.moved(tt.head, tt.forcePushes); got != tt.want {
				t.Errorf("moved = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestPRUpdatedSinceSeen(t *testing.T) {
	tests := []struct {
		name        string
		seen        Seen
		head        string
		forcePushes int
		want        bool
	}{
		{name: "never opened", head: "b", forcePushes: 1, want: false},
		{name: "opened at the current head", seen: Seen{Head: "b", ForcePushes: 1}, head: "b", forcePushes: 1, want: false},
		{name: "pushed since", seen: Seen{Head: "a", ForcePushes: 1}, head: "b", forcePushes: 1, want: true},
		{name: "force-pushed away and back to the same head since", seen: Seen{Head: "b", ForcePushes: 1}, head: "b", forcePushes: 3, want: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := (PR{Seen: tt.seen}).updatedSinceSeen(tt.head, tt.forcePushes); got != tt.want {
				t.Errorf("updatedSinceSeen = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestBuildKeepsMarks(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"f": "a\n"})
	head := g.commit(map[string]string{"f": "b\n"})
	seen := Seen{Head: "older", ForcePushes: 1, At: time.Date(2026, 10, 24, 10, 0, 0, 0, time.UTC)}
	tests := []struct {
		name         string
		before       *PR
		wantReviewed string
		wantSeen     Seen
	}{
		{name: "first build has no marks"},
		{name: "rebuild keeps what the user marked", before: &PR{Reviewed: "older", Seen: seen, Title: "stale"}, wantReviewed: "older", wantSeen: seen},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if tt.before != nil {
				if _, err := store.Upsert(ref.Key(), func(p *PR) { *p = *tt.before; p.PRRef = ref }); err != nil {
					t.Fatal(err)
				}
			}
			tracker := &Tracker{store: store}

			info := PRInfo{Number: 1, Title: "fresh", State: "OPEN", BaseOID: base, HeadOID: head}
			got, err := tracker.build(context.Background(), g.repo, "o", "r", info, headSequence(nil, head), nil)
			if err != nil {
				t.Fatal(err)
			}
			if got.Title != "fresh" || got.head() != head || got.Reviewed != tt.wantReviewed || got.Seen != tt.wantSeen {
				t.Errorf("got title %q, head %s, reviewed %q, seen %+v; want fresh, %s, %q, %+v",
					got.Title, got.head(), got.Reviewed, got.Seen, head, tt.wantReviewed, tt.wantSeen)
			}
		})
	}
}

func TestSyncInfosUnmovedHead(t *testing.T) {
	store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	revs := []Revision{{N: 1, SHA: "old"}, {N: 2, SHA: "head"}}
	if _, err := store.Upsert(ref.Key(), func(p *PR) {
		*p = PR{PRRef: ref, Title: "old title", State: "OPEN", Revisions: revs, Reviewed: "old", SyncError: "boom"}
	}); err != nil {
		t.Fatal(err)
	}
	// No GitHub client and no mirror: an unmoved head must not need either.
	tracker := &Tracker{store: store, reposDir: filepath.Join(t.TempDir(), "unused")}

	prs, errs := tracker.syncInfos(context.Background(), "o", "r", []PRInfo{{Number: 7, Title: "new title", State: "OPEN", Draft: true, HeadOID: "head"}}, false)

	if len(errs) != 0 || len(prs) != 1 {
		t.Fatalf("prs %v, errs %v", prs, errs)
	}
	got := prs[0]
	if got.Title != "new title" || !got.Draft || got.SyncError != "" || got.Reviewed != "old" || !reflect.DeepEqual(got.Revisions, revs) {
		t.Errorf("got %+v", got)
	}
	if _, err := os.Stat(tracker.reposDir); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("mirror directory touched: %v", err)
	}
}

func TestSyncRepo(t *testing.T) {
	tests := []struct {
		name        string
		watched     bool
		wantQueries int
		wantRepos   int
	}{
		{name: "watched repository asks GitHub for its open pull requests", watched: true, wantQueries: 1, wantRepos: 1},
		{name: "repository unwatched since the poll round started is left alone", watched: false, wantQueries: 0, wantRepos: 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			queries := 0
			g := fakeGitHub(t, func(string, map[string]any) string {
				queries++
				return `{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}`
			})
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if tt.watched {
				if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef, p.State = ref, "CLOSED" }); err != nil {
					t.Fatal(err)
				}
			}
			tracker := &Tracker{gh: g, store: store}

			if err := tracker.SyncRepo(context.Background(), "o", "r"); err != nil {
				t.Fatal(err)
			}
			if queries != tt.wantQueries || len(store.Repos()) != tt.wantRepos {
				t.Errorf("ran %d queries, watched repos %v; want %d queries, %d repos", queries, store.Repos(), tt.wantQueries, tt.wantRepos)
			}
		})
	}
}

func TestForkPoint(t *testing.T) {
	g := newTestRepo(t)
	master := g.commit(map[string]string{"f": "f\n"})
	parentV1 := g.commit(map[string]string{"p": "parent v1\n"})
	childV1 := g.commit(map[string]string{"c": "child\n"})
	containsChild := g.commit(map[string]string{"x": "merged on top of the child\n"})
	g.checkout(master)
	parentV2 := g.commit(map[string]string{"p": "parent v2\n"})
	childV2 := g.commit(map[string]string{"c": "child\n"})

	tests := []struct {
		name  string
		sha   string
		bases []string
		want  string
	}{
		{name: "revision on the current base tip", sha: childV2, bases: []string{parentV2, parentV1}, want: parentV2},
		{name: "old revision on a force-pushed base", sha: childV1, bases: []string{parentV2, parentV1}, want: parentV1},
		{name: "old base tip unknown", sha: childV1, bases: []string{parentV2}, want: master},
		{name: "old base tip containing the revision", sha: childV1, bases: []string{parentV2, containsChild}, want: master},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := forkPoint(context.Background(), g.repo, tt.sha, tt.bases)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}
