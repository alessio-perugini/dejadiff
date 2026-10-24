package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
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
	revs, err := buildRevisions(context.Background(), g.repo, []string{upstream}, append([]revSeed{{SHA: r1}}, seeds...), nil, nil)
	if err != nil {
		t.Fatal(err)
	}

	type summary struct {
		SHA, Base, Kind, Actor string
		Rebased                bool
		Commits                int
		Stat                   Stat
		Effort                 Effort
	}
	var got []summary
	for _, r := range revs {
		got = append(got, summary{r.SHA, r.Base, r.Kind, r.Actor, r.Rebased, len(r.Commits), r.Stat, r.Effort})
	}
	small := Effort{Level: "XS", Minutes: 1, Additions: 1, Deletions: 1, Files: 1}
	two := Effort{Level: "XS", Minutes: 3, Additions: 2, Deletions: 1, Files: 2}
	want := []summary{
		{r1, base, KindInitial, "", false, 1, Stat{Files: 1, Additions: 1, Deletions: 1}, small},
		{r2, base, KindPush, "", false, 2, Stat{Files: 2, Additions: 2, Deletions: 1}, two},
		{r3, upstream, KindForcePush, "alice", true, 2, Stat{Files: 2, Additions: 2, Deletions: 1}, two},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

func TestMergePushes(t *testing.T) {
	t0 := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	t1, t2 := t0.Add(time.Hour), t0.Add(2*time.Hour)
	push := func(before, after string, at time.Time) ForcePush {
		return ForcePush{Before: before, After: after, Actor: "alice", At: at}
	}
	tests := []struct {
		name          string
		known, listed []ForcePush
		full          bool
		want          []ForcePush
	}{
		{name: "nothing known or listed", want: nil},
		{name: "nothing known takes the listed ones", listed: []ForcePush{push("a", "b", t0)}, want: []ForcePush{push("a", "b", t0)}},
		{
			name:   "newest known one listed again is kept once",
			known:  []ForcePush{push("a", "b", t0), push("b", "c", t1)},
			listed: []ForcePush{push("b", "c", t1), push("c", "d", t2)},
			want:   []ForcePush{push("a", "b", t0), push("b", "c", t1), push("c", "d", t2)},
		},
		{
			name:   "known one keeps a commit GitHub dropped since",
			known:  []ForcePush{push("a", "b", t1)},
			listed: []ForcePush{push("", "b", t1)},
			want:   []ForcePush{push("a", "b", t1)},
		},
		{
			name:   "new push in the same second as the newest known one",
			known:  []ForcePush{push("a", "b", t1)},
			listed: []ForcePush{push("a", "b", t1), push("b", "c", t1)},
			want:   []ForcePush{push("a", "b", t1), push("b", "c", t1)},
		},
		{
			name:   "newest known one listed again after its pusher deleted their account",
			known:  []ForcePush{push("a", "b", t1)},
			listed: []ForcePush{{Before: "a", After: "b", At: t1}},
			want:   []ForcePush{push("a", "b", t1)},
		},
		{
			name:   "full listing replaces the known ones, which fill in a dropped commit",
			known:  []ForcePush{push("b", "c", t1), {Before: "b", After: "c", Actor: "renamed", At: t1}},
			listed: []ForcePush{push("a", "b", t0), push("", "c", t1)},
			full:   true,
			want:   []ForcePush{push("a", "b", t0), push("b", "c", t1)},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := mergePushes(tt.known, tt.listed, tt.full); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestTimelineSince(t *testing.T) {
	t0 := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	tests := []struct {
		name string
		pr   PR
		want time.Time
	}{
		{name: "nothing known asks for everything", want: time.Time{}},
		{
			name: "a second before the newest push of the head or the base",
			pr:   PR{Pushes: []ForcePush{{At: t0}}, BasePushes: []ForcePush{{At: t0.Add(time.Hour)}}},
			want: t0.Add(time.Hour - time.Second),
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.pr.timelineSince(); !got.Equal(tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestReusable(t *testing.T) {
	t1 := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(time.Hour)
	byAlice := func(before, after string, at time.Time) *ForcePush {
		return &ForcePush{Before: before, After: after, Actor: "alice", At: at}
	}
	built := []Revision{
		{N: 1, SHA: "a", Kind: KindInitial, Missing: true},
		{N: 2, SHA: "b", Kind: KindForcePush, Actor: "alice", At: t1},
		{N: 3, SHA: "c", Kind: KindPush},
	}
	tests := []struct {
		name  string
		seeds []revSeed
		want  int
	}{
		{name: "nothing new", seeds: []revSeed{{SHA: "a"}, {SHA: "b", Push: byAlice("a", "b", t1)}, {SHA: "c"}}, want: 3},
		{
			name:  "force push on top keeps every revision, a missing one too",
			seeds: []revSeed{{SHA: "a"}, {SHA: "b", Push: byAlice("a", "b", t1)}, {SHA: "c"}, {SHA: "d", Push: byAlice("c", "d", t2)}},
			want:  3,
		},
		{name: "head pushed over is built again", seeds: []revSeed{{SHA: "a"}, {SHA: "b", Push: byAlice("a", "b", t1)}, {SHA: "e"}}, want: 2},
		{name: "same commit reached by another push", seeds: []revSeed{{SHA: "a"}, {SHA: "b", Push: byAlice("a", "b", t2)}}, want: 1},
		{name: "force push no longer a revision of its own", seeds: []revSeed{{SHA: "a"}, {SHA: "b"}}, want: 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := reusable(built, tt.seeds); !reflect.DeepEqual(got, built[:tt.want]) {
				t.Errorf("reused %+v, want the first %d", got, tt.want)
			}
		})
	}
}

func TestSyncInfosRebuild(t *testing.T) {
	src := newTestRepo(t)
	src.git("config", "uploadpack.allowAnySHA1InWant", "true")
	base := src.commit(map[string]string{"f": "base\n"})
	r1 := src.commit(map[string]string{"f": "r1\n"})
	src.checkout(base)
	r2 := src.commit(map[string]string{"f": "r2\n"})
	const gone = "1111111111111111111111111111111111111111"
	at := time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	// A revision built before, with a stat no rebuild would compute.
	kept := Revision{N: 1, SHA: r1, Base: base, Kind: KindInitial, Commits: []Commit{}, Stat: Stat{Files: 99}}

	type summary struct {
		SHA, Kind string
		Missing   bool
		Stat      Stat
	}
	tests := []struct {
		name   string
		stored *PR
		pushes []ForcePush
		force  bool
		want   []summary
	}{
		{
			name:   "force push keeps the revision built before",
			stored: &PR{PRRef: ref, State: "OPEN", Revisions: []Revision{kept}, Reviewed: r1},
			pushes: []ForcePush{{Before: r1, After: r2, Actor: "alice", At: at}},
			want:   []summary{{r1, KindInitial, false, Stat{Files: 99}}, {r2, KindForcePush, false, Stat{Files: 1, Additions: 1, Deletions: 1}}},
		},
		{
			name:   "forced sync builds every revision again",
			stored: &PR{PRRef: ref, State: "OPEN", Revisions: []Revision{kept}, Reviewed: r1},
			pushes: []ForcePush{{Before: r1, After: r2, Actor: "alice", At: at}},
			force:  true,
			want: []summary{
				{r1, KindInitial, false, Stat{Files: 1, Additions: 1, Deletions: 1}},
				{r2, KindForcePush, false, Stat{Files: 1, Additions: 1, Deletions: 1}},
			},
		},
		{
			name:   "new pull request with a revision GitHub dropped",
			pushes: []ForcePush{{Before: gone, After: r1, Actor: "alice", At: at}, {Before: r1, After: r2, Actor: "alice", At: at.Add(time.Hour)}},
			want: []summary{
				{gone, KindInitial, true, Stat{}},
				{r1, KindForcePush, false, Stat{Files: 1, Additions: 1, Deletions: 1}},
				{r2, KindForcePush, false, Stat{Files: 1, Additions: 1, Deletions: 1}},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			tracker := &Tracker{store: store, reposDir: t.TempDir()}
			// The mirror fetches from src; a tracked pull request has its commits pinned.
			mirror, err := OpenRepo(ctx, filepath.Join(tracker.reposDir, "o", "r.git"), src.dir, nil)
			if err != nil {
				t.Fatal(err)
			}
			if tt.stored != nil {
				if err := mirror.Fetch(ctx, base, r1); err != nil {
					t.Fatal(err)
				}
				if _, err := store.Upsert(ref.Key(), func(p *PR) { *p = *tt.stored }); err != nil {
					t.Fatal(err)
				}
			}
			info := PRInfo{Number: 7, State: "OPEN", BaseOID: base, HeadOID: r2, ForcePushes: tt.pushes}
			// A listing from before the push, which the sync makes ask GitHub again.
			tracker.lists = map[RepoRef]openList{{Owner: "o", Repo: "r"}: {prs: []PRSummary{{Number: 7, State: "OPEN", HeadOID: r1}}, at: time.Now()}}

			prs, errs := tracker.syncInfos(ctx, "o", "r", []PRInfo{info}, ask{at: time.Now()}, tt.force)

			if len(errs) != 0 || len(prs) != 1 {
				t.Fatalf("prs %v, errs %v", prs, errs)
			}
			var got []summary
			for _, r := range prs[0].Revisions {
				got = append(got, summary{r.SHA, r.Kind, r.Missing, r.Stat})
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
			if tt.stored != nil && prs[0].Reviewed != tt.stored.Reviewed {
				t.Errorf("reviewed = %q, want %q", prs[0].Reviewed, tt.stored.Reviewed)
			}
			if listing := tracker.lists[RepoRef{Owner: "o", Repo: "r"}]; listing.expired.IsZero() {
				t.Error("listing not expired after the sync moved #7")
			}
		})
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
	mid := g.commit(map[string]string{"f": "a\nb\n"})
	head := g.commit(map[string]string{"f": "a\nb\nc\n"})
	seen := Seen{Head: "older", ForcePushes: 1, At: time.Date(2026, 10, 24, 10, 0, 0, 0, time.UTC)}
	stale := SinceReview{From: "older", To: mid, Effort: Effort{Level: "XL"}}
	tests := []struct {
		name         string
		before       *PR
		wantReviewed string
		wantSeen     Seen
		wantSince    SinceReview
	}{
		{name: "first build has no marks"},
		{
			name:   "rebuild keeps what the user marked",
			before: &PR{Reviewed: "older", SinceReview: stale, Seen: seen, Title: "stale"}, wantReviewed: "older", wantSeen: seen,
		},
		{
			name: "rebuild estimates what changed since the review", before: &PR{Reviewed: mid}, wantReviewed: mid,
			wantSince: SinceReview{From: mid, To: head, Effort: Effort{Level: "XS", Minutes: 1, Additions: 1, Files: 1}},
		},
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
			seeds := headSequence([]ForcePush{{Before: mid, After: head, Actor: "alice"}}, head)
			update, err := tracker.build(context.Background(), g.repo, "o", "r", info, seeds, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			got, err := store.Upsert(ref.Key(), update)
			if err != nil {
				t.Fatal(err)
			}
			if got.Title != "fresh" || got.head() != head || got.Reviewed != tt.wantReviewed || got.Seen != tt.wantSeen {
				t.Errorf("got title %q, head %s, reviewed %q, seen %+v; want fresh, %s, %q, %+v",
					got.Title, got.head(), got.Reviewed, got.Seen, head, tt.wantReviewed, tt.wantSeen)
			}
			if got.SinceReview != tt.wantSince {
				t.Errorf("since review %+v, want %+v", got.SinceReview, tt.wantSince)
			}
		})
	}
}

func TestSyncInfosUnmovedHead(t *testing.T) {
	asked := time.Now().Add(-time.Minute)
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	revs := []Revision{{N: 1, SHA: "old"}, {N: 2, SHA: "head"}}
	stored := PR{PRRef: ref, Title: "old title", State: "OPEN", Revisions: revs, Reviewed: "old", SyncError: "boom"}
	type summary struct {
		Title, SyncError, Reviewed string
		Draft                      bool
		SyncedAt                   time.Time
	}
	tests := []struct {
		name     string
		syncedAt time.Time
		head     string
		want     summary
	}{
		{
			name: "unmoved head takes the new metadata",
			head: "head",
			want: summary{Title: "new title", Reviewed: "old", Draft: true, SyncedAt: asked},
		},
		{
			name:     "data asked before another sync stored its own is left out",
			syncedAt: asked.Add(time.Second),
			head:     "older head",
			want:     summary{Title: "old title", SyncError: "boom", Reviewed: "old", SyncedAt: asked.Add(time.Second)},
		},
		{
			name:     "sync time ahead of a clock that went back leaves nothing out",
			syncedAt: time.Now().Add(time.Hour),
			head:     "head",
			want:     summary{Title: "new title", Reviewed: "old", Draft: true, SyncedAt: asked},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { *p, p.SyncedAt = stored, tt.syncedAt }); err != nil {
				t.Fatal(err)
			}
			// No GitHub client and no mirror: an unmoved head must not need either.
			tracker := &Tracker{store: store, reposDir: filepath.Join(t.TempDir(), "unused")}
			info := PRInfo{Number: 7, Title: "new title", State: "OPEN", Draft: true, HeadOID: tt.head}

			prs, errs := tracker.syncInfos(context.Background(), "o", "r", []PRInfo{info}, ask{at: asked}, false)

			if len(errs) != 0 || len(prs) != 1 {
				t.Fatalf("prs %v, errs %v", prs, errs)
			}
			p := prs[0]
			if got := (summary{p.Title, p.SyncError, p.Reviewed, p.Draft, p.SyncedAt}); got != tt.want || !reflect.DeepEqual(p.Revisions, revs) {
				t.Errorf("got %+v with revisions %v\nwant %+v", got, p.Revisions, tt.want)
			}
			if _, err := os.Stat(tracker.reposDir); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("mirror directory touched: %v", err)
			}
		})
	}
}

func TestSyncAsksGitHubOutsideTheLock(t *testing.T) {
	src := newTestRepo(t)
	src.git("config", "uploadpack.allowAnySHA1InWant", "true")
	base := src.commit(map[string]string{"f": "base\n"})
	head := src.commit(map[string]string{"f": "head\n"})
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	answer := func(title string) string {
		return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"number":7,"title":%q,"state":"OPEN","baseRefOid":%q,"headRefOid":%q,`+
			`"timelineItems":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}`, title, base, head)
	}
	tests := []struct {
		name        string
		force       bool
		wantQueries int
		wantTitle   string
		wantSince   bool // asks only for the force pushes since the known ones
	}{
		{name: "a sync keeps what another one stored while it asked GitHub", wantQueries: 1, wantTitle: "stored meanwhile", wantSince: true},
		{name: "a forced sync asks again under the lock, for every force push", force: true, wantQueries: 2, wantTitle: "asked again"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := store.Upsert(ref.Key(), func(p *PR) {
				p.PRRef, p.Title, p.State, p.Revisions = ref, "old", "OPEN", []Revision{{N: 1, SHA: head, Kind: KindInitial}}
				p.Pushes = []ForcePush{{Before: base, After: head, Actor: "alice", At: time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)}}
			}); err != nil {
				t.Fatal(err)
			}
			tracker := &Tracker{store: store, reposDir: t.TempDir()}
			queries := 0
			tracker.gh = fakeGitHub(t, func(_ string, vars map[string]any) string {
				queries++
				if (vars["since"] != nil) != tt.wantSince {
					t.Errorf("query %d asked for force pushes since %v", queries, vars["since"])
				}
				if queries > 1 {
					return answer("asked again")
				}
				if !tracker.syncMu.TryLock() {
					t.Error("GitHub asked under the sync lock")
				} else {
					tracker.syncMu.Unlock()
				}
				// Another sync stores the pull request while this one waits for GitHub.
				if _, err := store.Update(ref.Key(), func(p *PR) { p.Title, p.SyncedAt = "stored meanwhile", time.Now() }); err != nil {
					t.Error(err)
				}
				return answer("first answer")
			})
			if _, err := OpenRepo(ctx, filepath.Join(tracker.reposDir, "o", "r.git"), src.dir, nil); err != nil {
				t.Fatal(err)
			}

			pr, err := tracker.Sync(ctx, ref, tt.force)

			if err != nil {
				t.Fatal(err)
			}
			if queries != tt.wantQueries || pr.Title != tt.wantTitle {
				t.Errorf("%d queries, title %q; want %d, %q", queries, pr.Title, tt.wantQueries, tt.wantTitle)
			}
		})
	}
}

func TestSyncLeavesRemovedOut(t *testing.T) {
	src := newTestRepo(t)
	src.git("config", "uploadpack.allowAnySHA1InWant", "true")
	base := src.commit(map[string]string{"f": "base\n"})
	head := src.commit(map[string]string{"f": "head\n"})
	prJSON := func(n int) string {
		return fmt.Sprintf(`{"number":%d,"title":"PR %d","state":"OPEN","baseRefOid":%q,"headRefOid":%q,`+
			`"timelineItems":{"pageInfo":{"hasNextPage":false},"nodes":[]}}`, n, n, base, head)
	}
	remove := func(tr *Tracker) error { return tr.Remove(PRRef{Owner: "o", Repo: "r", Number: 7}) }
	unwatch := func(tr *Tracker) error { return tr.Unwatch(RepoRef{Owner: "o", Repo: "r"}) }
	tests := []struct {
		name      string
		single    int   // a sync of this pull request alone
		numbers   []int // otherwise a page sync of these
		meanwhile func(*Tracker) error
		wantErrs  map[int]error
		wantKeys  []string
	}{
		{name: "pull request removed while its sync asked GitHub stays removed", single: 7, meanwhile: remove, wantErrs: map[int]error{7: errRemoved}, wantKeys: []string{"o/r#9"}},
		{
			name: "pull request removed while a page sync asked GitHub stays removed", numbers: []int{7, 8}, meanwhile: remove,
			wantErrs: map[int]error{7: errRemoved}, wantKeys: []string{"o/r#8", "o/r#9"},
		},
		{
			name: "repository unwatched while a page sync asked GitHub stays unwatched", numbers: []int{7, 8}, meanwhile: unwatch,
			wantErrs: map[int]error{7: errRemoved, 8: errRemoved},
		},
		{name: "pull request opened while its repository got unwatched is left out", single: 8, meanwhile: unwatch, wantErrs: map[int]error{8: errRemoved}},
		{
			name: "pull request opened while the last tracked one of its repository got removed is tracked", single: 8,
			meanwhile: func(tr *Tracker) error {
				return errors.Join(tr.Remove(PRRef{Owner: "o", Repo: "r", Number: 7}), tr.Remove(PRRef{Owner: "o", Repo: "r", Number: 9}))
			},
			wantErrs: map[int]error{}, wantKeys: []string{"o/r#8"},
		},
		{name: "page sync of a watched repository tracks its new pull request", numbers: []int{7, 8}, wantErrs: map[int]error{}, wantKeys: []string{"o/r#7", "o/r#8", "o/r#9"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			// #9 keeps the repository watched when #7 goes.
			for _, n := range []int{7, 9} {
				ref := PRRef{Owner: "o", Repo: "r", Number: n}
				if _, err := store.Upsert(ref.Key(), func(p *PR) {
					p.PRRef, p.State, p.Revisions = ref, "OPEN", []Revision{{N: 1, SHA: head, Base: base, Kind: KindInitial}}
				}); err != nil {
					t.Fatal(err)
				}
			}
			tracker := &Tracker{store: store, reposDir: t.TempDir()}
			asked := false
			tracker.gh = fakeGitHub(t, func(query string, vars map[string]any) string {
				if !asked && tt.meanwhile != nil {
					if err := tt.meanwhile(tracker); err != nil {
						t.Error(err)
					}
				}
				asked = true
				if n, ok := vars["number"].(float64); ok {
					return `{"data":{"repository":{"pullRequest":` + prJSON(int(n)) + `}}}`
				}
				return `{"data":{"repository":{"pr7":` + prJSON(7) + `,"pr8":` + prJSON(8) + `}}}`
			})
			if _, err := OpenRepo(ctx, filepath.Join(tracker.reposDir, "o", "r.git"), src.dir, nil); err != nil {
				t.Fatal(err)
			}

			errs := map[int]error{}
			if tt.single != 0 {
				if _, err := tracker.Sync(ctx, PRRef{Owner: "o", Repo: "r", Number: tt.single}, false); err != nil {
					errs[tt.single] = err
				}
			} else {
				_, errs = tracker.SyncNumbers(ctx, "o", "r", tt.numbers)
			}

			var keys []string
			for _, pr := range store.List() {
				keys = append(keys, pr.Key())
			}
			slices.Sort(keys)
			if !reflect.DeepEqual(errs, tt.wantErrs) || !reflect.DeepEqual(keys, tt.wantKeys) {
				t.Errorf("errors %v, tracked %v; want %v, %v", errs, keys, tt.wantErrs, tt.wantKeys)
			}
		})
	}
}

func TestRemoveWaitsForSync(t *testing.T) {
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	tests := []struct {
		name   string
		remove func(*Tracker, *Store) error
	}{
		{name: "remove a pull request", remove: func(tr *Tracker, _ *Store) error { return tr.Remove(ref) }},
		{name: "stop watching its repository", remove: func(tr *Tracker, _ *Store) error { return tr.Unwatch(RepoRef{Owner: "o", Repo: "r"}) }},
		{
			name: "remove button",
			remove: func(tr *Tracker, s *Store) error {
				req := httptest.NewRequest(http.MethodDelete, "http://localhost/api/prs/o/r/7", nil)
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				NewServer(tr, s).Handler().ServeHTTP(rec, req)
				if rec.Code != http.StatusNoContent {
					return fmt.Errorf("status %d: %s", rec.Code, rec.Body)
				}
				return nil
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef, p.State = ref, "OPEN" }); err != nil {
				t.Fatal(err)
			}
			tracker := &Tracker{store: store}
			tracker.syncMu.Lock()
			done := make(chan error, 1)
			go func() { done <- tt.remove(tracker, store) }()
			select {
			case err := <-done:
				t.Fatalf("returned while a sync held the lock: %v", err)
			case <-time.After(50 * time.Millisecond):
			}
			if _, ok := store.Get(ref.Key()); !ok {
				t.Error("removed while a sync held the lock")
			}
			tracker.syncMu.Unlock()
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if _, ok := store.Get(ref.Key()); ok {
				t.Error("still tracked once the sync let go")
			}
		})
	}
}

func TestListSynced(t *testing.T) {
	r := RepoRef{Owner: "o", Repo: "r"}
	listed := []PRSummary{{Number: 1, State: "OPEN", HeadOID: "h1", ForcePushes: 1}, {Number: 2, State: "OPEN", HeadOID: "h2"}}
	stored := func(n int, state, head string, forcePushes int) map[string]PR {
		ref := PRRef{Owner: "o", Repo: "r", Number: n}
		return map[string]PR{ref.Key(): {PRRef: ref, State: state, Revisions: []Revision{{SHA: head}}, ForcePushes: forcePushes}}
	}
	tests := []struct {
		name        string
		listed      bool
		stored      map[string]PR
		wantExpired bool
	}{
		{name: "pull request stored as listed keeps the listing", listed: true, stored: stored(1, "OPEN", "h1", 1)},
		{name: "pull request stored at another head expires it", listed: true, stored: stored(1, "OPEN", "h1b", 1), wantExpired: true},
		{name: "pull request stored with another force push expires it", listed: true, stored: stored(1, "OPEN", "h1", 2), wantExpired: true},
		{name: "pull request stored merged expires it", listed: true, stored: stored(2, "MERGED", "h2", 0), wantExpired: true},
		{name: "pull request the listing does not show keeps it", listed: true, stored: stored(3, "OPEN", "h3", 0)},
		{name: "no listing yet expires the one GitHub may be asked for", stored: stored(1, "OPEN", "h1", 1), wantExpired: true},
		{name: "sync that stored nothing leaves no listing", stored: map[string]PR{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			at := time.Now().Add(-time.Second)
			tracker := &Tracker{}
			if tt.listed {
				tracker.lists = map[RepoRef]openList{r: {prs: listed, at: at, upTo: at}}
			}
			tracker.listSynced("o", "r", tt.stored)
			got := tracker.lists[r]
			if got.expired.After(at) != tt.wantExpired || tt.listed && (len(got.prs) != len(listed) || !got.at.Equal(at) || !got.upTo.Equal(at)) {
				t.Errorf("listing %+v, want expired %v with what it listed", got, tt.wantExpired)
			}
		})
	}
}

func TestSyncRepo(t *testing.T) {
	tests := []struct {
		name          string
		watched       bool
		listedJustNow bool
		wantQueries   int // each one a listing of every open pull request
		wantRepos     int
	}{
		{name: "watched repository asks GitHub for its open pull requests", watched: true, wantQueries: 1, wantRepos: 1},
		{name: "poll lists every open pull request again, even right after a listing", watched: true, listedJustNow: true, wantQueries: 1, wantRepos: 1},
		{name: "repository unwatched since the poll round started is left alone", watched: false, wantQueries: 0, wantRepos: 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			queries := 0
			g := fakeGitHub(t, func(query string, _ map[string]any) string {
				queries++
				if !strings.Contains(query, "states: OPEN") {
					t.Errorf("asked for less than every open pull request: %s", query)
				}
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
			if tt.listedJustNow {
				tracker.lists = map[RepoRef]openList{{Owner: "o", Repo: "r"}: {at: time.Now(), upTo: time.Now()}}
			}

			if err := tracker.SyncRepo(context.Background(), "o", "r"); err != nil {
				t.Fatal(err)
			}
			if queries != tt.wantQueries || len(store.Repos()) != tt.wantRepos {
				t.Errorf("ran %d queries, watched repos %v; want %d queries, %d repos", queries, store.Repos(), tt.wantQueries, tt.wantRepos)
			}
		})
	}
}

func TestMergeOpen(t *testing.T) {
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	open := []PRSummary{{Number: 3, State: "OPEN", UpdatedAt: at(3)}, {Number: 2, State: "OPEN", UpdatedAt: at(2)}, {Number: 1, State: "OPEN", UpdatedAt: at(1)}}
	tests := []struct {
		name    string
		updated []PRSummary
		want    []int
	}{
		{name: "nothing updated", want: []int{3, 2, 1}},
		{name: "updated one moves first", updated: []PRSummary{{Number: 1, State: "OPEN", UpdatedAt: at(9)}}, want: []int{1, 3, 2}},
		{name: "closed and merged ones leave", updated: []PRSummary{{Number: 2, State: "MERGED", UpdatedAt: at(9)}, {Number: 3, State: "CLOSED", UpdatedAt: at(8)}}, want: []int{1}},
		{name: "new one joins", updated: []PRSummary{{Number: 4, State: "OPEN", UpdatedAt: at(9)}}, want: []int{4, 3, 2, 1}},
		{name: "closed one that was not open stays out", updated: []PRSummary{{Number: 5, State: "CLOSED", UpdatedAt: at(9)}}, want: []int{3, 2, 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got []int
			for _, s := range mergeOpen(open, tt.updated) {
				got = append(got, s.Number)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

func TestTrackerOpenPullRequests(t *testing.T) {
	at := func(minute int) time.Time { return time.Date(2026, 10, 24, 10, minute, 0, 0, time.UTC) }
	row := func(n int, state string, minute int) string {
		return fmt.Sprintf(`{"number":%d,"title":"PR %d","state":%q,"updatedAt":%q,"headRefOid":"h%d","timelineItems":{"filteredCount":0}}`,
			n, n, state, at(minute).Format(time.RFC3339), n)
	}
	page := func(rows ...string) string {
		return `{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false},"nodes":[` + strings.Join(rows, ",") + `]}}}}`
	}
	listed := openList{prs: []PRSummary{{Number: 2, State: "OPEN", HeadOID: "h2", UpdatedAt: at(2)}, {Number: 1, State: "OPEN", HeadOID: "h1", UpdatedAt: at(1)}}, upTo: at(2)}
	tests := []struct {
		name    string
		last    *openList
		lastAge time.Duration
		full    bool
		expired bool // a sync expired the last listing since it was asked
		// syncMeanwhile has a sync store #1 at a new head while GitHub is asked.
		syncMeanwhile bool
		wantQuery     string // "states: OPEN" for a whole listing, "UPDATED_AT" for the updates only, "" for none
		want          []int
		// wantChecked tells whether #1, tracked and unmoved, now counts as synced.
		wantChecked bool
		wantAgain   bool // the next listing asks GitHub again
	}{
		{name: "first listing asks for every open pull request", wantQuery: "states: OPEN", want: []int{2, 1}, wantChecked: true},
		{name: "fresh listing stands", last: &listed, lastAge: time.Second, want: []int{2, 1}},
		{name: "full listing asks for every open pull request even when one stands", last: &listed, lastAge: time.Second, full: true, wantQuery: "states: OPEN", want: []int{2, 1}, wantChecked: true},
		{
			name: "older listing asks only for the updates since", last: &listed, lastAge: time.Minute,
			wantQuery: "UPDATED_AT", want: []int{3, 1}, wantChecked: true,
		},
		{
			name: "listing a sync expired since asks for the updates", last: &listed, lastAge: time.Second, expired: true,
			wantQuery: "UPDATED_AT", want: []int{3, 1}, wantChecked: true,
		},
		{
			name: "listing asked while a sync stored a newer head does not stand", syncMeanwhile: true,
			wantQuery: "states: OPEN", want: []int{2, 1}, wantChecked: true, wantAgain: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			tracker := &Tracker{store: store}
			var queries []string
			tracker.gh = fakeGitHub(t, func(query string, vars map[string]any) string {
				queries = append(queries, query)
				if tt.syncMeanwhile && len(queries) == 1 {
					ref := PRRef{Owner: "o", Repo: "r", Number: 1}
					tracker.listSynced("o", "r", map[string]PR{ref.Key(): {PRRef: ref, State: "OPEN", Revisions: []Revision{{SHA: "h1b"}}}})
				}
				if strings.Contains(query, "UPDATED_AT") {
					if got := vars["cursor"]; got != nil {
						t.Errorf("cursor %v", got)
					}
					return page(row(3, "OPEN", 5), row(2, "MERGED", 4), row(1, "OPEN", 1))
				}
				return page(row(1, "OPEN", 1), row(2, "OPEN", 2))
			})
			for n, head := range map[int]string{1: "h1", 2: "moved"} {
				ref := PRRef{Owner: "o", Repo: "r", Number: n}
				if _, err := store.Upsert(ref.Key(), func(p *PR) {
					p.PRRef, p.Title, p.State, p.Revisions, p.SyncedAt = ref, "old", "OPEN", []Revision{{SHA: head}}, at(0)
				}); err != nil {
					t.Fatal(err)
				}
			}
			if tt.last != nil {
				last := *tt.last
				last.at = time.Now().Add(-tt.lastAge)
				if tt.expired {
					last.expired = time.Now()
				}
				tracker.lists = map[RepoRef]openList{{Owner: "o", Repo: "r"}: last}
			}

			prs, err := tracker.OpenPullRequests(context.Background(), "o", "r", tt.full)
			if err != nil {
				t.Fatal(err)
			}

			var got []int
			for _, s := range prs {
				got = append(got, s.Number)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("listed %v, want %v", got, tt.want)
			}
			if tt.wantQuery == "" && len(queries) > 0 || tt.wantQuery != "" && (len(queries) != 1 || !strings.Contains(queries[0], tt.wantQuery)) {
				t.Errorf("asked %d queries, want one with %q", len(queries), tt.wantQuery)
			}
			one, _ := store.Get("o/r#1")
			if checked := one.Title == "PR 1" && one.SyncedAt.After(at(0)); checked != tt.wantChecked {
				t.Errorf("#1 is %+v, checked %v, want %v", one, checked, tt.wantChecked)
			}
			if two, _ := store.Get("o/r#2"); two.Title != "old" || !two.SyncedAt.Equal(at(0)) {
				t.Errorf("moved #2 changed: %+v", two)
			}
			asked := len(queries)
			if _, err := tracker.OpenPullRequests(context.Background(), "o", "r", false); err != nil {
				t.Fatal(err)
			}
			if again := len(queries) > asked; again != tt.wantAgain {
				t.Errorf("next listing asked GitHub: %v, want %v", again, tt.wantAgain)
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
