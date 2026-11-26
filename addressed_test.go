package main

import (
	"context"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// TestMarkTouched checks whether a thread started on r1 counts as touched
// by r2: on its lines or a few around them, through a rename, a deletion, a
// rebase that moves its lines, and on the left side.
func TestMarkTouched(t *testing.T) {
	var twenty []string
	for i := 1; i <= 20; i++ {
		twenty = append(twenty, strconv.Itoa(i))
	}
	orig := strings.Join(twenty, "\n") + "\n"
	// ed replaces lines from to to (1 is the first) of s with repl.
	ed := func(s string, from, to int, repl ...string) string {
		lines := strings.Split(strings.TrimSuffix(s, "\n"), "\n")
		out := append(append(append([]string{}, lines[:from-1]...), repl...), lines[to:]...)
		return strings.Join(out, "\n") + "\n"
	}
	line10 := Thread{Path: "f", OrigLine: 10, Side: "RIGHT"}
	tests := []struct {
		name     string
		r1       map[string]string // on the base
		upstream map[string]string // the base branch moved on and r2 is on it; nil for r2 on r1
		r2       map[string]string
		thread   Thread
		want     *Touch
	}{
		{name: "line changed", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: line10, want: &Touch{Changed: true, Since: 1}},
		{name: "three lines below", r2: map[string]string{"f": ed(orig, 13, 13, "x")}, thread: line10, want: &Touch{Changed: true, Since: 1}},
		{name: "four lines below", r2: map[string]string{"f": ed(orig, 14, 14, "x")}, thread: line10, want: &Touch{Since: 1}},
		{name: "lines added above move it but leave it alone", r2: map[string]string{"f": ed(orig, 2, 1, "a", "b")}, thread: line10, want: &Touch{Since: 1}},
		{name: "lines added right under it", r2: map[string]string{"f": ed(orig, 11, 10, "a")}, thread: line10, want: &Touch{Changed: true, Since: 1}},
		{
			name: "a range counts from its first line", r2: map[string]string{"f": ed(orig, 2, 2, "x")},
			thread: Thread{Path: "f", OrigStartLine: 5, OrigLine: 10, Side: "RIGHT"}, want: &Touch{Changed: true, Since: 1},
		},
		{name: "another file changed", r2: map[string]string{"g": "g2\n"}, thread: line10, want: &Touch{Since: 1}},
		{name: "file renamed, lines kept", r2: map[string]string{"f": "", "h": ed(orig, 20, 20, "x")}, thread: line10, want: &Touch{Since: 1, Path: "h"}},
		{name: "file renamed, lines changed", r2: map[string]string{"f": "", "h": ed(orig, 9, 9, "x")}, thread: line10, want: &Touch{Changed: true, Since: 1, Path: "h"}},
		{name: "file deleted", r2: map[string]string{"f": ""}, thread: line10, want: &Touch{Changed: true, Since: 1, Deleted: true}},
		{name: "thread on the file", r2: map[string]string{"f": ed(orig, 20, 20, "x")}, thread: Thread{Path: "f", Side: "RIGHT", File: true}, want: &Touch{Changed: true, Since: 1}},
		{name: "thread on a file left alone", r2: map[string]string{"g": "g2\n"}, thread: Thread{Path: "f", Side: "RIGHT", File: true}, want: &Touch{Since: 1}},
		{
			name: "the base branch changing its lines does not count", r1: map[string]string{"g": "g1\n"},
			upstream: map[string]string{"f": ed(orig, 10, 10, "u")}, r2: map[string]string{"g": "g1\n"},
			thread: line10, want: &Touch{Since: 1},
		},
		{
			name: "lines the base branch moved are followed", r1: map[string]string{"g": "g1\n"},
			upstream: map[string]string{"f": ed(orig, 1, 0, "u1", "u2", "u3", "u4", "u5")},
			r2:       map[string]string{"g": "g1\n", "f": ed(ed(orig, 1, 0, "u1", "u2", "u3", "u4", "u5"), 15, 15, "x")},
			thread:   line10, want: &Touch{Changed: true, Since: 1},
		},
		{
			name: "left side, the lines where the deleted ones were changed", r1: map[string]string{"f": ed(orig, 10, 11)},
			r2: map[string]string{"f": ed(orig, 9, 11, "x")}, thread: Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &Touch{Changed: true, Since: 1},
		},
		{
			name: "left side, far from the deleted lines", r1: map[string]string{"f": ed(orig, 10, 11)},
			r2: map[string]string{"f": ed(ed(orig, 10, 11), 2, 2, "x")}, thread: Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &Touch{Since: 1},
		},
		{
			name: "left side of a file the pull request deletes, still deleted", r1: map[string]string{"f": ""},
			r2: map[string]string{"g": "g2\n"}, thread: Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &Touch{Since: 1},
		},
		{
			name: "left side of a file the pull request deletes, brought back", r1: map[string]string{"f": ""},
			r2: map[string]string{"f": orig}, thread: Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &Touch{Changed: true, Since: 1},
		},
		{name: "a resolved thread is left out", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: Thread{Path: "f", OrigLine: 10, Side: "RIGHT", Resolved: true}},
		{name: "a thread on a commit no revision holds is left out", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: Thread{Path: "f", OrigLine: 10, Side: "RIGHT", OrigCommit: "0123"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base := g.commit(map[string]string{"f": orig, "g": "g\n"})
			r1 := g.commit(tt.r1)
			newBase := base
			if tt.upstream != nil {
				g.checkout(base)
				newBase = g.commit(tt.upstream)
			}
			r2 := g.commit(tt.r2)
			revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: newBase}}
			th := tt.thread
			if th.OrigCommit == "" {
				th.OrigCommit = r1
			}
			threads := []Thread{th}
			if err := markTouched(context.Background(), g.repo, revs, threads); err != nil {
				t.Fatal(err)
			}
			if got := threads[0].Touched; !reflect.DeepEqual(got, tt.want) {
				t.Errorf("touched = %+v, want %+v", got, tt.want)
			}
		})
	}
}
