package tracker

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

// TestIgnoreCommentsReachesTheDiff checks that Hide comments reaches what
// the file list, the patches the page and the search read, and the effort
// are made of, and that the count of files it leaves out comes with the
// diff.
func TestIgnoreCommentsReachesTheDiff(t *testing.T) {
	var body strings.Builder
	for i := range 30 {
		body.WriteString("x" + strings.Repeat("y", i) + " := 1\n")
	}
	code := body.String()
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"a.go": code, "doc.go": "// Package a.\npackage a\n"})
	head := g.Commit(map[string]string{
		// A comment far from the code changed: its hunk goes.
		"a.go":   "// Top.\n" + code + "z := 2\n",
		"doc.go": "// Package a does things.\npackage a\n",
	})
	ctx := context.Background()
	resp, err := Compare(ctx, g.repo, nil, Revision{Base: base, SHA: head}, git.DiffOptions{Context: 3, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(resp.Files) != 1 || resp.Files[0].New != "a.go" || resp.Files[0].Additions != 1 || resp.CommentOnly != 1 {
		t.Errorf("files %+v, %d left out; want a.go +1 alone, 1 left out", resp.Files, resp.CommentOnly)
	}
	if resp.Effort.Additions != 1 || resp.Effort.Files != 1 {
		t.Errorf("effort %+v, want 1 file and 1 line added", resp.Effort)
	}
	text, err := git.Patches(ctx, g.repo, git.FileDiffsRequest{From: base, To: head, Files: []git.FilePair{{Old: "a.go", New: "a.go"}, {Old: "doc.go", New: "doc.go"}}, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	byPaths := git.SectionsByPaths(text)
	if lines := changedLines(byPaths[[2]string{"a.go", "a.go"}]); !reflect.DeepEqual(lines, []string{"+z := 2"}) {
		t.Errorf("a.go's changed lines %q, want its code alone", lines)
	}
	if section := byPaths[[2]string{"doc.go", "doc.go"}]; section != "" {
		t.Errorf("doc.go has a patch:\n%s", section)
	}
	plain, err := Compare(ctx, g.repo, nil, Revision{Base: base, SHA: head}, git.DiffOptions{Context: 3})
	if err != nil {
		t.Fatal(err)
	}
	if len(plain.Files) != 2 || plain.CommentOnly != 0 || plain.Files[0].Comments {
		t.Errorf("without Hide comments: files %+v, %d left out", plain.Files, plain.CommentOnly)
	}
}
