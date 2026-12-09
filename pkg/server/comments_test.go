package server

import (
	"context"
	"net/url"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestIgnoreCommentsOption(t *testing.T) {
	for query, want := range map[string]bool{"": false, "nocom=1": true, "nocom=0": false, "ws=1": false} {
		q, _ := url.ParseQuery(query)
		o, err := diffOptions(q)
		if err != nil {
			t.Fatal(err)
		}
		if o.IgnoreComments != want {
			t.Errorf("%q: IgnoreComments = %v, want %v", query, o.IgnoreComments, want)
		}
	}
}

// TestIgnoreCommentsPushes checks that what a push changed counts the files
// Hide comments leaves out, so that a rebase that also changed a comment is
// not told apart from one that changed nothing by its stat alone.
func TestIgnoreCommentsPushes(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"a.go": "// A.\npackage a\n"})
	r1 := g.Commit(map[string]string{"b.go": "package a\n"})
	g.Checkout(base)
	up := g.Commit(map[string]string{"c.txt": "up\n"})
	r2 := g.Commit(map[string]string{"a.go": "// A does.\npackage a\n", "b.go": "package a\n"})
	revs := []tracker.Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: up}}
	for _, tt := range []struct {
		o    git.DiffOptions
		want pushStat
	}{
		{git.DiffOptions{IgnoreComments: true}, pushStat{N: 2, From: 1, Rebased: true, CommentOnly: 1}},
		{git.DiffOptions{}, pushStat{N: 2, From: 1, Rebased: true, Stat: git.Stat{Files: 1, Additions: 1, Deletions: 1}}},
	} {
		stats, err := pushStats(context.Background(), g.repo, revs, tt.o)
		if err != nil {
			t.Fatal(err)
		}
		got := stats[1]
		got.Effort = tracker.Effort{}
		if got != tt.want {
			t.Errorf("%+v: got  %+v\nwant %+v", tt.o, got, tt.want)
		}
	}
}
