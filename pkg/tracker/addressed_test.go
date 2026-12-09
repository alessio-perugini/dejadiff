package tracker

import (
	"context"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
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
	line10 := github.Thread{Path: "f", OrigLine: 10, Side: "RIGHT"}
	tests := []struct {
		name     string
		r1       map[string]string // on the base
		upstream map[string]string // the base branch moved on and r2 is on it; nil for r2 on r1
		r2       map[string]string
		thread   github.Thread
		want     *github.Touch
	}{
		{name: "line changed", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: line10, want: &github.Touch{Changed: true, Since: 1}},
		{name: "three lines below", r2: map[string]string{"f": ed(orig, 13, 13, "x")}, thread: line10, want: &github.Touch{Changed: true, Since: 1}},
		{name: "four lines below", r2: map[string]string{"f": ed(orig, 14, 14, "x")}, thread: line10, want: &github.Touch{Since: 1}},
		{name: "lines added above move it but leave it alone", r2: map[string]string{"f": ed(orig, 2, 1, "a", "b")}, thread: line10, want: &github.Touch{Since: 1}},
		{name: "lines added right under it", r2: map[string]string{"f": ed(orig, 11, 10, "a")}, thread: line10, want: &github.Touch{Changed: true, Since: 1}},
		{
			name: "a range counts from its first line", r2: map[string]string{"f": ed(orig, 2, 2, "x")},
			thread: github.Thread{Path: "f", OrigStartLine: 5, OrigLine: 10, Side: "RIGHT"}, want: &github.Touch{Changed: true, Since: 1},
		},
		{name: "another file changed", r2: map[string]string{"g": "g2\n"}, thread: line10, want: &github.Touch{Since: 1}},
		{name: "file renamed, lines kept", r2: map[string]string{"f": "", "h": ed(orig, 20, 20, "x")}, thread: line10, want: &github.Touch{Since: 1, Path: "h"}},
		{name: "file renamed, lines changed", r2: map[string]string{"f": "", "h": ed(orig, 9, 9, "x")}, thread: line10, want: &github.Touch{Changed: true, Since: 1, Path: "h"}},
		{name: "file deleted", r2: map[string]string{"f": ""}, thread: line10, want: &github.Touch{Changed: true, Since: 1, Deleted: true}},
		{name: "thread on the file", r2: map[string]string{"f": ed(orig, 20, 20, "x")}, thread: github.Thread{Path: "f", Side: "RIGHT", File: true}, want: &github.Touch{Changed: true, Since: 1}},
		{name: "thread on a file left alone", r2: map[string]string{"g": "g2\n"}, thread: github.Thread{Path: "f", Side: "RIGHT", File: true}, want: &github.Touch{Since: 1}},
		{
			name: "the base branch changing its lines does not count", r1: map[string]string{"g": "g1\n"},
			upstream: map[string]string{"f": ed(orig, 10, 10, "u")}, r2: map[string]string{"g": "g1\n"},
			thread: line10, want: &github.Touch{Since: 1},
		},
		{
			name: "lines the base branch moved are followed", r1: map[string]string{"g": "g1\n"},
			upstream: map[string]string{"f": ed(orig, 1, 0, "u1", "u2", "u3", "u4", "u5")},
			r2:       map[string]string{"g": "g1\n", "f": ed(ed(orig, 1, 0, "u1", "u2", "u3", "u4", "u5"), 15, 15, "x")},
			thread:   line10, want: &github.Touch{Changed: true, Since: 1},
		},
		{
			name: "left side, the lines where the deleted ones were changed", r1: map[string]string{"f": ed(orig, 10, 11)},
			r2: map[string]string{"f": ed(orig, 9, 11, "x")}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &github.Touch{Changed: true, Since: 1},
		},
		{
			name: "left side, far from the deleted lines", r1: map[string]string{"f": ed(orig, 10, 11)},
			r2: map[string]string{"f": ed(ed(orig, 10, 11), 2, 2, "x")}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &github.Touch{Since: 1},
		},
		{
			name: "left side of a file the pull request deletes, still deleted", r1: map[string]string{"f": ""},
			r2: map[string]string{"g": "g2\n"}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &github.Touch{Since: 1},
		},
		{
			name: "left side of a file the pull request deletes, brought back", r1: map[string]string{"f": ""},
			r2: map[string]string{"f": orig}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "LEFT"}, want: &github.Touch{Changed: true, Since: 1},
		},
		{name: "a resolved thread is left out", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "RIGHT", Resolved: true}},
		{name: "a thread on a commit no revision holds is left out", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: github.Thread{Path: "f", OrigLine: 10, Side: "RIGHT", Commit: "0123"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base := g.Commit(map[string]string{"f": orig, "g": "g\n"})
			r1 := g.Commit(tt.r1)
			newBase := base
			if tt.upstream != nil {
				g.Checkout(base)
				newBase = g.Commit(tt.upstream)
			}
			r2 := g.Commit(tt.r2)
			revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: newBase}}
			th := tt.thread
			if th.Commit == "" {
				th.Commit = r1
			}
			threads := []github.Thread{th}
			if err := MarkTouched(context.Background(), g.repo, revs, threads); err != nil {
				t.Fatal(err)
			}
			if got := threads[0].Touched; !reflect.DeepEqual(got, tt.want) {
				t.Errorf("touched = %+v, want %+v", got, tt.want)
			}
		})
	}
}

// TestThreadSpots follows a thread written on line 10 of f at r1 to r2:
// under the lines its code is on there, with the lines it was written on
// when they changed, and with no line when they are gone. A thread on the
// file is left out.
func TestThreadSpots(t *testing.T) {
	var twenty []string
	for i := 1; i <= 20; i++ {
		twenty = append(twenty, strconv.Itoa(i))
	}
	orig := strings.Join(twenty, "\n") + "\n"
	ed := func(s string, from, to int, repl ...string) string {
		lines := strings.Split(strings.TrimSuffix(s, "\n"), "\n")
		out := append(append(append([]string{}, lines[:from-1]...), repl...), lines[to:]...)
		return strings.Join(out, "\n") + "\n"
	}
	line10 := github.Thread{ID: "t", Path: "f", OrigLine: 10, Side: "RIGHT"}
	tests := []struct {
		name     string
		upstream map[string]string // the base branch moved on and r2 is on it; nil for r2 on r1
		r2       map[string]string
		thread   github.Thread
		want     ThreadSpot
	}{
		{name: "left alone", r2: map[string]string{"f": ed(orig, 20, 20, "x")}, thread: line10, want: ThreadSpot{Path: "f", Line: 10}},
		{name: "lines added above", r2: map[string]string{"f": ed(orig, 2, 1, "a", "b")}, thread: line10, want: ThreadSpot{Path: "f", Line: 12}},
		{
			name: "a range moved", r2: map[string]string{"f": ed(orig, 2, 2)},
			thread: github.Thread{ID: "t", Path: "f", OrigStartLine: 8, OrigLine: 10}, want: ThreadSpot{Path: "f", StartLine: 7, Line: 9},
		},
		{
			name: "its line changed", r2: map[string]string{"f": ed(orig, 10, 10, "x")}, thread: line10,
			want: ThreadSpot{Path: "f", Line: 10, Changed: &LineChange{Old: []string{"10"}, Line: 10}},
		},
		{
			name: "a line of its range deleted", r2: map[string]string{"f": ed(orig, 9, 9)},
			thread: github.Thread{ID: "t", Path: "f", OrigStartLine: 8, OrigLine: 10},
			want:   ThreadSpot{Path: "f", StartLine: 8, Line: 9, Changed: &LineChange{Old: []string{"8", "9", "10"}, Line: 10, StartLine: 8}},
		},
		{
			name: "its lines deleted", r2: map[string]string{"f": ed(orig, 9, 11)}, thread: github.Thread{ID: "t", Path: "f", OrigStartLine: 9, OrigLine: 10},
			want: ThreadSpot{Path: "f", Changed: &LineChange{Old: []string{"9", "10"}, Line: 10, StartLine: 9, Gone: true}},
		},
		{
			name: "its file deleted", r2: map[string]string{"f": ""}, thread: line10,
			want: ThreadSpot{Path: "f", Changed: &LineChange{Old: []string{"10"}, Line: 10, Gone: true}},
		},
		{name: "its file renamed", r2: map[string]string{"f": "", "h": ed(orig, 1, 0, "a")}, thread: line10, want: ThreadSpot{Path: "h", Line: 11}},
		{
			name: "the base branch moved its lines", upstream: map[string]string{"f": ed(orig, 1, 0, "u1", "u2", "u3")},
			r2: map[string]string{"g": "g2\n"}, thread: line10, want: ThreadSpot{Path: "f", Line: 13},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base := g.Commit(map[string]string{"f": orig, "g": "g\n"})
			r1 := g.Commit(map[string]string{"g": "g1\n"})
			if tt.upstream != nil {
				g.Checkout(base)
				g.Commit(tt.upstream)
			}
			r2 := g.Commit(tt.r2)
			th := tt.thread
			th.Commit = r1
			spots, err := ThreadSpots(context.Background(), g.repo, r2, []github.Thread{th, {ID: "file", Path: "f", File: true, Commit: r1}})
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(spots, map[string]ThreadSpot{"t": tt.want}) {
				t.Errorf("spots = %+v, want %+v", spots, tt.want)
			}
		})
	}
}
