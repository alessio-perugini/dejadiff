package tracker

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// TestMovedDrafts follows drafts written on r1 to r2. The pull request
// changes line 10 of a.go, 30 lines, to "ten". A rebase moves it onto a
// base that put three lines on top of a.go. Each draft that follows must
// then be one GitHub takes on r2, and each flagged one is refused until
// the user settles it.
func TestMovedDrafts(t *testing.T) {
	lines := func(edit func([]string) []string) string {
		ls := make([]string, 30)
		for i := range ls {
			ls[i] = fmt.Sprintf("line %d", i+1)
		}
		ls[9] = "ten"
		if edit != nil {
			ls = edit(ls)
		}
		return strings.Join(ls, "\n") + "\n"
	}
	on := func(i int, s string) func([]string) []string {
		return func(ls []string) []string { ls[i-1] = s; return ls }
	}
	top := []string{"top 1", "top 2", "top 3"}
	tests := []struct {
		name   string
		rebase bool              // r2 is on a base that put top on a.go
		head   map[string]string // the files r2 changes from r1, a.go as lines edits it
		draft  Draft             // on r1, or its merge base on the left
		want   Draft             // on r2, or its merge base on the left
		old    []string          // the lines a flag keeps, none when it follows
		gone   bool
	}{
		{
			name:  "lines inserted above shift it",
			head:  map[string]string{"a.go": lines(func(ls []string) []string { return slices.Concat([]string{"new 1", "new 2"}, ls) })},
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", Line: 12, Side: "RIGHT"},
		},
		{
			name:  "lines changed below leave it",
			head:  map[string]string{"a.go": lines(on(25, "twenty-five"))},
			draft: Draft{Path: "a.go", StartLine: 8, Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", StartLine: 8, Line: 10, Side: "RIGHT"},
		},
		{
			name:  "its line changed",
			head:  map[string]string{"a.go": lines(on(10, "TEN"))},
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, old: []string{"ten"},
		},
		{
			name:  "its line deleted goes to the line above",
			head:  map[string]string{"a.go": lines(func(ls []string) []string { return slices.Delete(ls, 9, 10) })},
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", Line: 9, Side: "RIGHT"}, old: []string{"ten"},
		},
		{
			name:  "a range with a changed line",
			head:  map[string]string{"a.go": lines(on(11, "eleven"))},
			draft: Draft{Path: "a.go", StartLine: 9, Line: 11, Side: "RIGHT"}, want: Draft{Path: "a.go", StartLine: 9, Line: 11, Side: "RIGHT"},
			old: []string{"line 9", "ten", "line 11"},
		},
		{
			name:  "the file renamed",
			head:  map[string]string{"a.go": "", "b.go": lines(nil)},
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "b.go", Line: 10, Side: "RIGHT"},
		},
		{
			name: "a rebase shifts it", rebase: true,
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", Line: 13, Side: "RIGHT"},
		},
		{
			name: "a rebase shifts a removed line in the new merge base", rebase: true,
			draft: Draft{Path: "a.go", Line: 10, Side: "LEFT"}, want: Draft{Path: "a.go", Line: 13, Side: "LEFT"},
		},
		{
			name:  "the file deleted",
			head:  map[string]string{"a.go": ""},
			draft: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, want: Draft{Path: "a.go", Line: 10, Side: "RIGHT"}, old: []string{"ten"}, gone: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base0 := g.Commit(map[string]string{"a.go": strings.Replace(lines(nil), "ten", "line 10", 1), "c.go": "c\n"})
			r1 := g.Commit(map[string]string{"a.go": lines(nil)})
			base1, r2 := base0, ""
			if tt.rebase {
				g.Checkout(base0)
				base1 = g.Commit(map[string]string{"a.go": strings.Join(top, "\n") + "\n" + strings.Replace(lines(nil), "ten", "line 10", 1)})
				r2 = g.Commit(map[string]string{"a.go": strings.Join(top, "\n") + "\n" + lines(nil)})
			} else {
				r2 = g.Commit(tt.head)
			}
			reposDir := t.TempDir()
			g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
			blobOf := func(rev, path string) string { return g.Git("rev-parse", rev+":"+path) }
			side := func(d Draft, base, head string) Draft {
				d.ID, d.Body = "d", "why?"
				if d.Side == "LEFT" {
					d.Blob = blobOf(base, d.Path)
				} else {
					d.Blob = blobOf(head, d.Path)
				}
				return d
			}
			draft := side(tt.draft, base0, r1)
			want := draft
			if !tt.gone {
				want = side(tt.want, base1, r2)
			}
			if tt.old != nil {
				want.Changed = &LineChange{Old: tt.old, Line: draft.Line, StartLine: draft.StartLine, Gone: tt.gone}
			}
			revs := []Revision{{N: 1, SHA: r1, Base: base0}, {N: 2, SHA: r2, Base: base1}}
			pr := PR{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 1}, Revisions: revs, Review: Review{Drafts: []Draft{draft}}}

			moves, err := movedDrafts(t.Context(), g.repo, r1, revs, pr.Review.Drafts, nil)
			if err != nil {
				t.Fatal(err)
			}
			pr.moveDrafts(moves)
			if got := pr.Review.Drafts[0]; !reflect.DeepEqual(got, want) {
				t.Errorf("moved to %+v %+v, want %+v %+v", got, got.Changed, want, want.Changed)
			}
			if tt.gone {
				return
			}
			problems, err := (&Tracker{ReposDir: reposDir}).DraftProblems(t.Context(), pr, "", pr.Review.Drafts)
			if err != nil {
				t.Fatal(err)
			}
			if flagged := strings.HasPrefix(problems["d"], "the lines changed since you wrote this"); flagged != (tt.old != nil) || !flagged && problems["d"] != "" {
				t.Errorf("GitHub would not take it: %q", problems["d"])
			}
			if tt.old == nil {
				return
			}
			if _, err := pr.SettleDraft("d", "line"); err != nil {
				t.Fatal(err)
			}
			if problems, err := (&Tracker{ReposDir: reposDir}).DraftProblems(t.Context(), pr, "", pr.Review.Drafts); err != nil || len(problems) > 0 {
				t.Errorf("kept on its nearest line, GitHub would not take it: %v %v", problems, err)
			}
		})
	}
}

// A draft whose file one push deleted follows it when a later one brings it
// back.
func TestMovedDraftsFileBack(t *testing.T) {
	tests := []struct {
		name string
		back string // the file as it comes back
		line int
		old  []string // the lines a flag keeps, none when it goes
	}{
		{name: "as it was", back: "one\ntwo\nthree\n", line: 2},
		{name: "with lines above", back: "zero\none\ntwo\nthree\n", line: 3},
		{name: "with its line changed", back: "one\nTWO\nthree\n", line: 2, old: []string{"two"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base := g.Commit(map[string]string{"b": "b\n"})
			r1 := g.Commit(map[string]string{"f": "one\ntwo\nthree\n"})
			draft := Draft{ID: "d", Path: "f", Line: 2, Side: "RIGHT", Blob: g.Git("rev-parse", r1+":f"), Body: "why?"}
			r2 := g.Commit(map[string]string{"f": ""})
			r3 := g.Commit(map[string]string{"f": tt.back})
			revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: base}, {N: 3, SHA: r3, Base: base}}
			pr := PR{Review: Review{Drafts: []Draft{draft}}}
			for i := 1; i < len(revs); i++ {
				moves, err := movedDrafts(t.Context(), g.repo, revs[i-1].SHA, revs[:i+1], pr.Review.Drafts, nil)
				if err != nil {
					t.Fatal(err)
				}
				pr.moveDrafts(moves)
				if c := pr.Review.Drafts[0].Changed; i == 1 && (c == nil || !c.Gone) {
					t.Fatalf("deleted, the draft has %+v", c)
				}
			}
			want := draft
			want.Line, want.Blob = tt.line, g.Git("rev-parse", r3+":f")
			if tt.old != nil {
				want.Changed = &LineChange{Old: tt.old, Line: 2}
			}
			if got := pr.Review.Drafts[0]; !reflect.DeepEqual(got, want) {
				t.Errorf("got %+v %+v, want %+v %+v", got, got.Changed, want, want.Changed)
			}
		})
	}
}

func TestSettleDraft(t *testing.T) {
	changed := Draft{ID: "d", Path: "a.go", Line: 9, StartLine: 8, Side: "RIGHT", Blob: strings.Repeat("a", 40), Body: "why?", Changed: &LineChange{Old: []string{"ten"}, Line: 10}}
	gone := changed
	gone.Changed = &LineChange{Old: []string{"ten"}, Line: 10, Gone: true}
	unchanged := changed
	unchanged.Changed = nil
	tests := []struct {
		name    string
		draft   Draft
		id, to  string
		want    Draft
		wantErr error
	}{
		{name: "kept on its nearest lines", draft: changed, id: "d", to: "line", want: unchanged},
		{name: "made a comment on the file", draft: changed, id: "d", to: "file", want: Draft{ID: "d", Path: "a.go", Body: "why?"}},
		{name: "a file that is gone takes a file comment", draft: gone, id: "d", to: "file", want: Draft{ID: "d", Path: "a.go", Body: "why?"}},
		{name: "a file that is gone has no nearest line", draft: gone, id: "d", to: "line", want: gone, wantErr: errors.New("")},
		{name: "a draft that did not change has nothing to settle", draft: unchanged, id: "d", to: "file", want: unchanged, wantErr: errDraftNotChanged},
		{name: "a draft that is gone is not found", draft: changed, id: "x", to: "line", want: changed},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := PR{Review: Review{Drafts: []Draft{tt.draft}}}
			found, err := p.SettleDraft(tt.id, tt.to)
			if found != (tt.id == "d") || (err != nil) != (tt.wantErr != nil) || errors.Is(tt.wantErr, errDraftNotChanged) && !errors.Is(err, errDraftNotChanged) {
				t.Errorf("found %v, error %v", found, err)
			}
			if got := p.Review.Drafts[0]; !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}
