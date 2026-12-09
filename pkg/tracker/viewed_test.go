package tracker

import (
	"cmp"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestCarriedViews(t *testing.T) {
	// file is 30 lines, with the given ones changed.
	file := func(edits map[int]string) string {
		var b strings.Builder
		for n := 1; n <= 30; n++ {
			b.WriteString(cmp.Or(edits[n], fmt.Sprintf("line %d", n)) + "\n")
		}
		return b.String()
	}
	tests := []struct {
		name string
		base map[int]string // what the base branch changes in a.go after r1
		head map[int]string // a.go in r2, on top of the new base
		want bool
	}{
		{name: "rebase that leaves the patch alone", base: map[int]string{25: "base"}, head: map[int]string{2: "pr", 25: "base"}, want: true},
		{name: "push that changes the patch", head: map[int]string{2: "pr again"}},
		{name: "rebase that conflicted on the file", base: map[int]string{2: "base"}, head: map[int]string{2: "pr and base"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base0 := g.Commit(map[string]string{"a.go": file(nil), "b.go": "b\n"})
			r1 := g.Commit(map[string]string{"a.go": file(map[int]string{2: "pr"}), "b.go": "b1\n"})
			g.Checkout(base0)
			base1 := g.Commit(map[string]string{"a.go": file(tt.base), "c.go": "c\n"})
			r2 := g.Commit(map[string]string{"a.go": file(tt.head), "b.go": "b1\n"})
			blobOf := func(rev, path string) string { return g.Git("rev-parse", rev+":"+path) }
			revs := []Revision{{N: 1, SHA: r1, Base: base0}, {N: 2, SHA: r2, Base: base1}}
			viewed := map[string][]string{"a.go": {blobOf(r1, "a.go")}, "b.go": {blobOf(r1, "b.go")}}

			got, err := carriedViews(t.Context(), g.repo, revs, viewed)
			if err != nil {
				t.Fatal(err)
			}
			var want []viewCarry
			if tt.want {
				want = []viewCarry{{Path: "a.go", From: blobOf(r1, "a.go"), To: blobOf(r2, "a.go")}}
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("carried %v, want %v", got, want)
			}
		})
	}
}
