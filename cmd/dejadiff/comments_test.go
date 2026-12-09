package main

import (
	"context"
	"fmt"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// TestIgnoreComments checks, for each comment style, which changes Hide
// comments leaves out of the file list: a file whose every changed line is
// a comment or blank leaves it, any line of code keeps the file with its
// counts, and a file of no style known is left whole.
func TestIgnoreComments(t *testing.T) {
	tests := []struct {
		path     string
		old, new string
		mode     string // a new mode for the file, besides the content
		want     *[2]int
	}{
		// The C family.
		{path: "slash/line.go", old: "package a\n\nfunc A() {}\n", new: "package a\n\n// A does.\nfunc A() {}\n"},
		{path: "slash/block.c", old: "/* a */\nint x = 1;\n", new: "/* b */\nint x = 1;\n"},
		{path: "slash/doc.java", old: "class A {}\n", new: "/**\n * A is.\n *\n * @see B\n */\nclass A {}\n"},
		{path: "slash/open.ts", old: "/* a\n   b */\nf();\n", new: "/* c\n   b */\nf();\n"},
		{path: "slash/blank.rs", old: "fn a() {}\nfn b() {}\n", new: "fn a() {}\n\n  \nfn b() {}\n"},
		{path: "slash/crlf.cs", old: "a();\r\nb();\r\n", new: "a();\r\n// x\r\n\r\nb();\r\n"},
		{path: "slash/trailing.go", old: "x := 1 // a\n", new: "x := 1 // b\n", want: &[2]int{1, 1}},
		{path: "slash/after.js", old: "/* a */ f();\n", new: "/* b */ f();\n", want: &[2]int{1, 1}},
		{path: "slash/closed.kt", old: "/* a */ f()\n", new: "/* a */ /* b */ f()\n", want: &[2]int{1, 1}},
		{path: "slash/deref.c", old: "void f() {\n  *p = 1;\n}\n", new: "void f() {\n  *p = 2;\n}\n", want: &[2]int{1, 1}},
		{path: "slash/include.h", old: "#include <a.h>\n#define X 1\n", new: "#include <b.h>\n#define X 2\n", want: &[2]int{2, 2}},
		{path: "slash/attr.rs", old: "#[derive(Debug)]\nstruct A;\n", new: "#[derive(Clone)]\nstruct A;\n", want: &[2]int{1, 1}},
		// Go: the // lines Go and its tools read are code.
		{path: "go/doc.go", old: "// a\nfunc A() {}\n", new: "//\n// b\n//TODO c\n///\n//\tC\nfunc A() {}\n"},
		{path: "go/build.go", old: "//go:build linux\n\npackage a\n", new: "//go:build darwin\n\npackage a\n", want: &[2]int{1, 1}},
		{path: "go/embed.go", old: "//go:embed a.txt\nvar a string\n", new: "//go:embed b.txt\nvar a string\n", want: &[2]int{1, 1}},
		{path: "go/plus.go", old: "// +build linux\n", new: "// +build darwin\n", want: &[2]int{1, 1}},
		{path: "go/lint.go", old: "//nolint:errcheck\nf()\n", new: "//nolint\nf()\n", want: &[2]int{1, 1}},
		{path: "go/cgo.go", old: "// #include <a.h>\nimport \"C\"\n", new: "// #include <b.h>\nimport \"C\"\n", want: &[2]int{1, 1}},
		// A Dockerfile's parser directives are code.
		{path: "docker/Dockerfile", old: "# syntax=docker/dockerfile:1.4\nFROM x\n", new: "# syntax=docker/dockerfile:1.7-labs\nFROM x\n", want: &[2]int{1, 1}},
		{path: "docker/b.dockerfile", old: "# escape = \\\nFROM x\n", new: "# escape = `\nFROM x\n", want: &[2]int{1, 1}},
		{path: "docker/Containerfile", old: "# a\nFROM x\n", new: "# b c\n#\n# 1\n#Syntax\nFROM x\n"},
		// A comment and code in one change: the change stays whole.
		{path: "slash/mixed.go", old: "func A() int {\n\treturn 1\n}\n", new: "func A() int {\n\t// Two now.\n\treturn 2\n}\n", want: &[2]int{2, 1}},
		// A comment changed next to code changed: the hunk shows both, and counts both.
		{path: "slash/near.go", old: "a := 1\n// one\nb := 2\nc := 3\n", new: "a := 1\n// uno\nb := 2\nc := 30\n", want: &[2]int{2, 2}},
		// #.
		{path: "hash/a.py", old: "x = 1\n", new: "# Set x.\nx = 1\n"},
		{path: "hash/shebang.py", old: "#!/usr/bin/env python\nx = 1\n", new: "#!/usr/bin/python3\nx = 1\n", want: &[2]int{1, 1}},
		{path: "hash/doc.py", old: "def f():\n    \"\"\"Old.\"\"\"\n", new: "def f():\n    \"\"\"New.\"\"\"\n", want: &[2]int{1, 1}},
		{path: "hash/run.sh", old: "#!/bin/sh\n# a\necho hi\n", new: "#!/bin/sh\n#b\n##\n#\necho hi\n"},
		{path: "hash/conf.yaml", old: "# a\na: 1\n", new: "# A\na: 1\n"},
		{path: "hash/trail.yml", old: "a: 1 # one\n", new: "a: 1 # uno\n", want: &[2]int{1, 1}},
		{path: "hash/Makefile", old: "# a\nall:\n", new: "# b\nall:\n"},
		{path: "hash/Dockerfile.dev", old: "# a\nFROM x\n", new: "# b\nFROM x\n"},
		{path: "hash/words.toml", old: "#includes a\n#iffy\n", new: "#includes b\n#iffy c\n"},
		{path: "hash/cpp.nix", old: "#include <a>\n#if A\n", new: "#include <b>\n#if B\n", want: &[2]int{2, 2}},
		{path: "hash/attr.r", old: "#[a]\n#!b\n", new: "#[c]\n#!d\n", want: &[2]int{2, 2}},
		// --.
		{path: "dash/q.sql", old: "-- a\nselect 1;\n", new: "-- b\nselect 1;\n"},
		{path: "dash/m.lua", old: "local x = 1\n", new: "  --[[ x\nlocal x = 1\n"},
		{path: "dash/m.hs", old: "x = 1 -- a\n", new: "x = 1 -- b\n", want: &[2]int{1, 1}},
		// ;.
		{path: "semi/init.el", old: "; a\n(setq x 1)\n", new: ";; b\n(setq x 1)\n"},
		{path: "semi/conf.ini", old: "; a\nk=v\n", new: "; b\nk=v\n"},
		// No style: left whole.
		{path: "text/README.md", old: "# Title\n", new: "# Other\n", want: &[2]int{1, 1}},
		{path: "text/notes.txt", old: "// a\n", new: "// b\n", want: &[2]int{1, 1}},
		{path: "text/script", old: "# a\n", new: "# b\n", want: &[2]int{1, 1}},
		// Added: a file of comments alone leaves the list too.
		{path: "new/comment.go", new: "// Only a comment.\n"},
		{path: "new/code.go", new: "// A comment.\npackage a\n", want: &[2]int{2, 0}},
		{path: "new/empty.go", want: &[2]int{0, 0}}, // staged below: "" takes a file out
		{path: "gone/comment.go", old: "// Gone.\n"},
		// A mode changed with the comments stays, for its mode.
		{path: "mode/x.sh", old: "# a\necho\n", new: "# b\necho\n", mode: "100755", want: &[2]int{0, 0}},
	}
	g := newTestRepo(t)
	old, new := map[string]string{}, map[string]string{}
	for _, tt := range tests {
		if tt.old != "" {
			old[tt.path] = tt.old
		}
		new[tt.path] = tt.new
	}
	from := g.commit(old)
	g.stage("100644", new)
	for _, tt := range tests {
		if tt.mode != "" {
			g.stage(tt.mode, map[string]string{tt.path: tt.new})
		}
	}
	empty := g.gitIn("", "hash-object", "-w", "--stdin")
	g.git("update-index", "--add", "--cacheinfo", "100644,"+empty+",new/empty.go")
	to := g.commit(nil)
	ctx := context.Background()
	files, left, err := g.repo.changes(ctx, from, to, DiffOptions{IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	all, err := g.repo.Changes(ctx, from, to, DiffOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != len(tests) {
		t.Fatalf("the diff without Hide comments has %d files, want %d", len(all), len(tests))
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			i := slices.IndexFunc(files, func(f FileChange) bool { return f.New == tt.path })
			gone := slices.ContainsFunc(left, func(f FileChange) bool { return f.New == tt.path })
			switch {
			case tt.want == nil && (i >= 0 || !gone):
				t.Errorf("listed (%v) or not left out (%v), want left out", i >= 0, !gone)
			case tt.want != nil && (i < 0 || gone):
				t.Errorf("listed %v, left out %v, want listed", i >= 0, gone)
			case tt.want != nil && [2]int{files[i].Additions, files[i].Deletions} != *tt.want:
				t.Errorf("+%d -%d, want +%d -%d", files[i].Additions, files[i].Deletions, tt.want[0], tt.want[1])
			case tt.want != nil && files[i].Comments != (commentStyleOf(tt.path) != nil):
				t.Errorf("Comments = %v, want %v", files[i].Comments, !files[i].Comments)
			}
		})
	}
	// The patches agree with the list: the files it leaves out have none,
	// the others theirs, in git's order.
	diff, err := g.repo.Diff(ctx, from, to, DiffOptions{Context: 3, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	var got, want []string
	for _, section := range diffSections(diff) {
		_, newPath := sectionPaths(section)
		got = append(got, newPath)
	}
	for _, f := range files {
		want = append(want, f.New)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("the patches are of %q, want %q", got, want)
	}
	near := sectionsByPaths(diff)[[2]string{"slash/near.go", "slash/near.go"}]
	if lines := changedLines(near); !reflect.DeepEqual(lines, []string{"-// one", "+// uno", "-c := 3", "+c := 30"}) {
		t.Errorf("near.go's changed lines %q, want its comment with its code", lines)
	}
}

// TestIgnoreCommentsRenames checks that a renamed file pairs as it does
// without Hide comments: a rename whose only change is a comment stays as a
// rename without lines, and a rename across comment styles is left whole.
func TestIgnoreCommentsRenames(t *testing.T) {
	// code is lines of its own for each file, so that git pairs them one way.
	code := func(name string) string {
		var body strings.Builder
		for i := range 20 {
			body.WriteString(name + strings.Repeat("x", i) + " = 1\n")
		}
		return body.String()
	}
	g := newTestRepo(t)
	from := g.commit(map[string]string{"r/old.go": code("o"), "r/a.go": code("a") + "w = 1\n", "r/x.py": code("x") + "y = 2\n", "r/keep.sql": code("k")})
	to := g.commit(map[string]string{
		"r/old.go": "", "r/new.go": "// Moved here.\n" + code("o"),
		"r/a.go": "", "r/b.go": "// Moved here.\n" + code("a") + "w = 2\n",
		"r/x.py": "", "r/x.go": "# a comment in Python, code in Go\n" + code("x") + "y = 2\n",
		"r/keep.sql": code("k") + "-- the end\n",
	})
	ctx := context.Background()
	for _, o := range []DiffOptions{{IgnoreComments: true}, {IgnoreComments: true, IgnoreSpace: true}} {
		files, left, err := g.repo.changes(ctx, from, to, o)
		if err != nil {
			t.Fatal(err)
		}
		type row struct {
			Status, Old, New       string
			Add, Del, CommentLines int
			Comments               bool
		}
		var got []row
		for _, f := range files {
			got = append(got, row{f.Status, f.Old, f.New, f.Additions, f.Deletions, f.CommentLines, f.Comments})
		}
		// The page tells by CommentLines that old.go → new.go, without a
		// line left, changed a comment.
		want := []row{
			{"R", "r/a.go", "r/b.go", 1, 1, 1, true},
			{"R", "r/old.go", "r/new.go", 0, 0, 1, true},
			{"R", "r/x.py", "r/x.go", 1, 0, 0, false},
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%+v: files %+v\nwant %+v", o, got, want)
		}
		if len(left) != 1 || left[0].New != "r/keep.sql" {
			t.Errorf("%+v: left out %+v, want r/keep.sql", o, left)
		}
	}
	diff, err := g.repo.Diff(ctx, from, to, DiffOptions{Context: 3, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	var pairs [][2]string
	for _, section := range diffSections(diff) {
		oldPath, newPath := sectionPaths(section)
		pairs = append(pairs, [2]string{oldPath, newPath})
	}
	if want := [][2]string{{"r/a.go", "r/b.go"}, {"r/old.go", "r/new.go"}, {"r/x.py", "r/x.go"}}; !reflect.DeepEqual(pairs, want) {
		t.Errorf("the patches pair %q, want %q", pairs, want)
	}
	if lines := changedLines(sectionsByPaths(diff)[[2]string{"r/x.py", "r/x.go"}]); len(lines) != 1 {
		t.Errorf("x.py → x.go changed lines %q, want its # line", lines)
	}
}

// TestIgnoreCommentsBigDiff checks that Hide comments takes a diff whose
// paths would not fit on git's command line, as the diff of a vendoring or
// a reformat does: the list, its counts and the search for moves all come.
func TestIgnoreCommentsBigDiff(t *testing.T) {
	g := newTestRepo(t)
	blob := func(content string) string { return g.gitIn(content, "hash-object", "-w", "--stdin") }
	codeOld, codeNew := blob("package a\n// one\nvar x = 1\n"), blob("package a\n// two\nvar x = 2\n")
	docOld, docNew := blob("// one\npackage a\n"), blob("// two\npackage a\n")
	// 2×4000 paths of some 330 bytes each are 2.6MB, over the 1MB macOS
	// takes and the 2MB Linux takes by default.
	const n = 4000
	prefix := "big/" + strings.Repeat("d", 200) + "/" + strings.Repeat("f", 100)
	var before, after strings.Builder
	for i := range n {
		code, doc := fmt.Sprintf("%s%05d_code.go", prefix, i), fmt.Sprintf("%s%05d_doc.go", prefix, i)
		fmt.Fprintf(&before, "100644 %s\t%s\x00100644 %s\t%s\x00", codeOld, code, docOld, doc)
		fmt.Fprintf(&after, "100644 %s\t%s\x00100644 %s\t%s\x00", codeNew, code, docNew, doc)
	}
	g.gitIn(before.String(), "update-index", "--add", "-z", "--index-info")
	from := g.commit(nil)
	g.gitIn(after.String(), "update-index", "--add", "-z", "--index-info")
	to := g.commit(nil)
	files, left, err := g.repo.ChangesMarked(context.Background(), from, to, DiffOptions{IgnoreComments: true})
	if err != nil {
		t.Fatalf("%.300v", err)
	}
	if len(files) != n || len(left) != n {
		t.Fatalf("%d files listed and %d left out, want %d of each", len(files), len(left), n)
	}
	if f := files[0]; !strings.HasSuffix(f.New, "_code.go") || f.Additions != 2 || f.Deletions != 2 || !f.Comments {
		t.Errorf("first file %+v, want a code file +2 -2", f)
	}
}

// TestIgnoreCommentsFileToDirectory checks that a file that became a
// directory shows once, from its own run, and a file of comments alone
// under it does not come back by its directory's name: a path given to git
// names the files under a directory of that name too.
func TestIgnoreCommentsFileToDirectory(t *testing.T) {
	for _, tt := range []struct {
		bar  string
		want []string
	}{
		{bar: "// only\npackage x\n", want: []string{"foo", "foo/bar.go"}},
		{bar: "// only\n", want: []string{"foo"}},
	} {
		g := newTestRepo(t)
		from := g.commit(map[string]string{"foo": "x\n", "a.go": "package a\n"})
		to := g.commit(map[string]string{"foo": "", "foo/bar.go": tt.bar, "a.go": "// c\npackage a\n"})
		ctx := context.Background()
		diff, err := g.repo.Diff(ctx, from, to, DiffOptions{Context: 3, IgnoreComments: true})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, section := range diffSections(diff) {
			_, newPath := sectionPaths(section)
			got = append(got, newPath)
		}
		if !reflect.DeepEqual(got, tt.want) {
			t.Errorf("foo/bar.go %q: the patches are of %q, want %q", tt.bar, got, tt.want)
		}
		files, err := g.repo.Changes(ctx, from, to, DiffOptions{IgnoreComments: true})
		if err != nil {
			t.Fatal(err)
		}
		var listed []string
		for _, f := range files {
			listed = append(listed, f.New)
		}
		if !reflect.DeepEqual(listed, tt.want) {
			t.Errorf("foo/bar.go %q: listed %q, want %q", tt.bar, listed, tt.want)
		}
	}
}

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
	base := g.commit(map[string]string{"a.go": code, "doc.go": "// Package a.\npackage a\n"})
	head := g.commit(map[string]string{
		// A comment far from the code changed: its hunk goes.
		"a.go":   "// Top.\n" + code + "z := 2\n",
		"doc.go": "// Package a does things.\npackage a\n",
	})
	ctx := context.Background()
	resp, err := compare(ctx, g.repo, nil, Revision{Base: base, SHA: head}, DiffOptions{Context: 3, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(resp.Files) != 1 || resp.Files[0].New != "a.go" || resp.Files[0].Additions != 1 || resp.CommentOnly != 1 {
		t.Errorf("files %+v, %d left out; want a.go +1 alone, 1 left out", resp.Files, resp.CommentOnly)
	}
	if resp.Effort.Additions != 1 || resp.Effort.Files != 1 {
		t.Errorf("effort %+v, want 1 file and 1 line added", resp.Effort)
	}
	text, err := patches(ctx, g.repo, fileDiffsRequest{From: base, To: head, Files: []filePair{{"a.go", "a.go"}, {"doc.go", "doc.go"}}, IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	byPaths := sectionsByPaths(text)
	if lines := changedLines(byPaths[[2]string{"a.go", "a.go"}]); !reflect.DeepEqual(lines, []string{"+z := 2"}) {
		t.Errorf("a.go's changed lines %q, want its code alone", lines)
	}
	if section := byPaths[[2]string{"doc.go", "doc.go"}]; section != "" {
		t.Errorf("doc.go has a patch:\n%s", section)
	}
	plain, err := compare(ctx, g.repo, nil, Revision{Base: base, SHA: head}, DiffOptions{Context: 3})
	if err != nil {
		t.Fatal(err)
	}
	if len(plain.Files) != 2 || plain.CommentOnly != 0 || plain.Files[0].Comments {
		t.Errorf("without Hide comments: files %+v, %d left out", plain.Files, plain.CommentOnly)
	}
}

// TestIgnoreCommentsRenamed checks the counts of a pair pairMoved makes:
// without the comment lines Hide comments leaves out, which it counts apart.
func TestIgnoreCommentsRenamed(t *testing.T) {
	// The comment is far from the code changed, or the hunk would keep it.
	const body = "\nfunc A() {}\nfunc B() {}\nfunc C() {}\nfunc D() {}\nfunc E() {}\nfunc F() {}\nfunc G() {}\n"
	g := newTestRepo(t)
	from := g.commit(map[string]string{"old/a.go": "package a\n" + body})
	to := g.commit(map[string]string{"old/a.go": "", "new/a.go": "package b\n" + body + "// The end.\n"})
	f, ok, err := g.repo.renamed(context.Background(), from, to, DiffOptions{IgnoreComments: true}, "old/a.go", "new/a.go")
	if err != nil || !ok {
		t.Fatalf("not paired: %v", err)
	}
	if f.Additions != 1 || f.Deletions != 1 || f.CommentLines != 1 || !f.Comments {
		t.Errorf("%+v, want +1 -1 with 1 comment line left out", f)
	}
}

// TestIgnoreCommentsPushes checks that what a push changed counts the files
// Hide comments leaves out, so that a rebase that also changed a comment is
// not told apart from one that changed nothing by its stat alone.
func TestIgnoreCommentsPushes(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"a.go": "// A.\npackage a\n"})
	r1 := g.commit(map[string]string{"b.go": "package a\n"})
	g.checkout(base)
	up := g.commit(map[string]string{"c.txt": "up\n"})
	r2 := g.commit(map[string]string{"a.go": "// A does.\npackage a\n", "b.go": "package a\n"})
	revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: up}}
	for _, tt := range []struct {
		o    DiffOptions
		want pushStat
	}{
		{DiffOptions{IgnoreComments: true}, pushStat{N: 2, From: 1, Rebased: true, CommentOnly: 1}},
		{DiffOptions{}, pushStat{N: 2, From: 1, Rebased: true, Stat: Stat{Files: 1, Additions: 1, Deletions: 1}}},
	} {
		stats, err := pushStats(context.Background(), g.repo, revs, tt.o)
		if err != nil {
			t.Fatal(err)
		}
		got := stats[1]
		got.Effort = Effort{}
		if got != tt.want {
			t.Errorf("%+v: got  %+v\nwant %+v", tt.o, got, tt.want)
		}
	}
}

// TestIgnoreCommentsMoves checks that moved code is found in the patches
// Hide comments leaves, by the files it lists: a block that moved with its
// doc comment edited still moved, and a file of comments alone takes no part.
func TestIgnoreCommentsMoves(t *testing.T) {
	const block = "func moved() {\n\tx := compute(1)\n\treturn x + 1\n}\n"
	g := newTestRepo(t)
	base := g.commit(map[string]string{
		"a.go":   "package x\n// moved is moved.\n" + block + "func a() {}\n",
		"b.go":   "package x\nfunc b() {}\n",
		"doc.go": "// Package x.\npackage x\n",
	})
	head := g.commit(map[string]string{
		"a.go":   "package x\nfunc a() {}\n",
		"b.go":   "package x\nfunc b() {}\n// moved is moved, still.\n" + block,
		"doc.go": "// Package x does.\npackage x\n",
	})
	files, left, err := g.repo.ChangesMarked(context.Background(), base, head, DiffOptions{IgnoreComments: true})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, f := range files {
		for _, m := range f.Moved {
			got = append(got, f.New+" "+m.Side+" "+files[m.File].New)
		}
	}
	if want := []string{"a.go - b.go", "b.go + a.go"}; !reflect.DeepEqual(got, want) {
		t.Errorf("moves %q, want %q", got, want)
	}
	if len(files) != 2 || len(left) != 1 || left[0].New != "doc.go" {
		t.Errorf("files %+v, left out %+v; want a.go and b.go, doc.go left out", files, left)
	}
}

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

func TestCommentStyleOf(t *testing.T) {
	tests := []struct {
		path string
		want *commentStyle
	}{
		{"main.go", goComments},
		{"web/src/App.TSX", slashComments},
		{"lib/a.c++", slashComments},
		{"build/Makefile", hashComments},
		{"Dockerfile", dockerComments},
		{"docker/Containerfile.ci", dockerComments},
		{"x/app.dockerfile", dockerComments},
		{"infra/main.tf", hashComments},
		{"q.sql", dashComments},
		{"init.el", semiComments},
		{"README.md", nil},
		{"notes.txt", nil},
		{"LICENSE", nil},
		{"Makefile.in", nil},
	}
	for _, tt := range tests {
		if got := commentStyleOf(tt.path); got != tt.want {
			t.Errorf("commentStyleOf(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
	if pairStyle("a.py", "a.go") != nil || pairStyle("a.go", "b.go") != goComments || pairStyle("a.go", "a.c") != nil || pairStyle("a.md", "a.md") != nil {
		t.Error("pairStyle takes a style only when both paths have it")
	}
}
