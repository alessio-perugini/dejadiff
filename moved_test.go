package main

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestMarkMoved(t *testing.T) {
	const block = "func moved() {\n\tx := compute(1)\n\treturn x + 1\n}\n"
	indented := func(s, tabs string) string {
		return strings.ReplaceAll(tabs+strings.TrimSuffix(s, "\n"), "\n", "\n"+tabs) + "\n"
	}
	calls := func(prefix string, n int) string {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, "%s%d()\n", prefix, i)
		}
		return b.String()
	}
	const long = "func long() {\n\tfirst := alpha(1)\n\tsecond := beta(2)\n\tthird := gamma(3)\n\tfourth := delta(4)\n\tfifth := epsilon(5)\n\treturn first + second\n}\n"
	const body = "\tx := compute(1)\n\ty := compute(2)\n\treturn x + y\n"
	const check = "\tif err != nil {\n\t\treturn nil, err\n\t}\n"
	steps := func(from, to int) string {
		var b strings.Builder
		for i := from; i < to; i++ {
			fmt.Fprintf(&b, "\tstep%d := work(\"step number %d\")\n", i, i)
		}
		return b.String()
	}
	parse := "func parse() {\n" + steps(0, 10) + "}\n"
	const containers = "containers:\n- name: foo\n  resources:\n    limits:\n      cpu: 100m\n      memory: 128Mi\n\n" +
		"- name: bar\n  resources:\n    limits:\n      cpu: 100m\n      memory: 128Mi\n"
	tests := []struct {
		name       string
		base, head map[string]string
		ws         bool
		// lossy gives git its paths as Windows does, where a byte that is not
		// UTF-8 does not reach it.
		lossy bool
		// want are the moves of every file, as "path side line,lines other-path side line".
		want []string
	}{
		{
			name: "block moved down a file",
			base: map[string]string{"f.go": "package x\n" + block + calls("keep", 6)},
			head: map[string]string{"f.go": "package x\n" + calls("keep", 6) + block},
			want: []string{"f.go +8,4 f.go -2", "f.go -2,4 f.go +8"},
		},
		{
			name: "block moved to another file",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + block},
			want: []string{"a.go -2,4 b.go +6", "b.go +6,4 a.go -2"},
		},
		{
			name: "block moved from a deleted file to an added one",
			base: map[string]string{"old.go": "package x\n" + block + calls("old", 8)},
			head: map[string]string{"old.go": "", "new.go": "package y\n" + calls("new", 8) + block},
			want: []string{"new.go +10,4 old.go -2", "old.go -2,4 new.go +10"},
		},
		{
			name: "block moved into a renamed file",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 12)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "", "c.go": "package x\n" + calls("b", 12) + block},
			want: []string{"a.go -2,4 c.go +14", "c.go +14,4 a.go -2"},
		},
		{
			name: "block moved and indented further",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + indented(block, "\t")},
			want: []string{"a.go -2,4 b.go +6", "b.go +6,4 a.go -2"},
		},
		{
			name: "line changed inside a moved block shows, between two moves",
			base: map[string]string{"a.go": "package x\n" + long + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + strings.Replace(long, "gamma(3)", "gamma(33)", 1)},
			want: []string{"a.go -2,3 b.go +6", "a.go -6,4 b.go +10", "b.go +10,4 a.go -6", "b.go +6,3 a.go -2"},
		},
		{
			name: "shorter copy elsewhere does not take the lines of a longer move",
			base: map[string]string{"a.go": "package z\n", "z/old.go": "package z\n" + parse + calls("z", 4), "z/new.go": "package z\n" + calls("n", 8)},
			head: map[string]string{
				"a.go":     "package z\n" + steps(3, 7),
				"z/old.go": "package z\n" + calls("z", 4),
				"z/new.go": "package z\n" + calls("n", 8) + parse,
			},
			want: []string{"z/new.go +10,12 z/old.go -2", "z/old.go -2,12 z/new.go +10"},
		},
		{
			name: "line indented apart from its block is an edit",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{
				"a.go": "package x\n" + calls("a", 4),
				"b.go": "package x\n" + calls("b", 4) + strings.Replace(indented(block, "\t"), "\t\treturn", "\t\t\treturn", 1),
			},
		},
		{
			name: "block indented again in place has not moved",
			base: map[string]string{"f.go": "package x\n\nfunc f() {\n" + body + "}\n"},
			head: map[string]string{"f.go": "package x\n\nfunc f() {\n\tif ok {\n" + indented(body, "\t") + "\t}\n}\n"},
		},
		{
			name: "blocks indented again in place do not pair across the hunks a blank line makes",
			base: map[string]string{"k.yaml": containers},
			head: map[string]string{"k.yaml": "spec:\n" + strings.ReplaceAll(strings.ReplaceAll(containers, "\n", "\n  "), "\n  \n", "\n\n")},
		},
		{
			name: "error check is too little to have moved",
			base: map[string]string{"a.go": "package x\n" + check + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + check},
		},
		{
			name: "two lines are too few",
			base: map[string]string{"a.go": "package x\n\tfirst := alphabet(1)\n\tsecond := alphabet(2)\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + "\tfirst := alphabet(1)\n\tsecond := alphabet(2)\n"},
		},
		{
			name: "lines with too few letters are not code that moved",
			base: map[string]string{"a.go": "package x\n\ta()\n\tb()\n\tc()\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + "\ta()\n\tb()\n\tc()\n"},
		},
		{
			name: "second copy of a block is new code",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4), "c.go": "package x\n" + calls("c", 4)},
			head: map[string]string{
				"a.go": "package x\n" + calls("a", 4),
				"b.go": "package x\n" + calls("b", 4) + block,
				"c.go": "package x\n" + calls("c", 4) + block,
			},
			want: []string{"a.go -2,4 b.go +6", "b.go +6,4 a.go -2"},
		},
		{
			name: "two copies of a block move from two places",
			base: map[string]string{
				"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + block + calls("b", 4),
				"c.go": "package x\n" + calls("c", 4), "d.go": "package x\n" + calls("d", 4),
			},
			head: map[string]string{
				"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4),
				"c.go": "package x\n" + calls("c", 4) + block, "d.go": "package x\n" + calls("d", 4) + block,
			},
			want: []string{"a.go -2,4 c.go +6", "b.go -2,4 d.go +6", "c.go +6,4 a.go -2", "d.go +6,4 b.go -2"},
		},
		{
			name: "generated files take no part",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "x.pb.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "x.pb.go": "package x\n" + calls("b", 4) + block},
		},
		{
			name: "whitespace changed inside a line breaks a move",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + strings.Replace(block, "x := ", "x  :=  ", 1)},
		},
		{
			name: "trailing whitespace added breaks a move",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + strings.Replace(block, "(1)\n", "(1)  \n", 1)},
		},
		{
			name: "hiding whitespace hides it in moves too",
			base: map[string]string{"a.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"a.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + strings.Replace(block, "x := ", "x  :=  ", 1)},
			ws:   true,
			want: []string{"a.go -2,4 b.go +6", "b.go +6,4 a.go -2"},
		},
		{
			name: "path git quotes",
			base: map[string]string{"\xff.go": "package x\n" + block + calls("a", 4), "b.go": "package x\n" + calls("b", 4)},
			head: map[string]string{"\xff.go": "package x\n" + calls("a", 4), "b.go": "package x\n" + calls("b", 4) + block},
			want: []string{`"\xff.go" -2,4 b.go +6`, `b.go +6,4 "\xff.go" -2`},
		},
		{
			// The glob "?.go" matches "\xff.go" too, whose patch git writes
			// after the one asked for: it must not stand in for its lines.
			name:  "path not UTF-8 where the arguments are lossy",
			base:  map[string]string{"\xfe.go": "package x\n" + block + calls("a", 4), "\xff.go": "package y\n" + calls("c", 4), "b.go": "package x\n" + calls("b", 4)},
			head:  map[string]string{"\xfe.go": "package x\n" + calls("a", 4), "\xff.go": "package y\n" + calls("d", 4), "b.go": "package x\n" + calls("b", 4) + block},
			lossy: true,
			want:  []string{`"\xfe.go" -2,4 b.go +6`, `b.go +6,4 "\xfe.go" -2`},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.lossy {
				was := lossyArgs
				lossyArgs = true
				t.Cleanup(func() { lossyArgs = was })
			}
			g := newTestRepo(t)
			base := g.commit(tt.base)
			head := g.commit(tt.head)
			ctx := context.Background()
			files, _, err := g.repo.ChangesMarked(ctx, base, head, DiffOptions{IgnoreSpace: tt.ws})
			if err != nil {
				t.Fatal(err)
			}
			other := map[string]string{"+": "-", "-": "+"}
			var got []string
			for _, f := range files {
				for _, m := range f.Moved {
					got = append(got, fmt.Sprintf("%s %s%d,%d %s %s%d", f.New, m.Side, m.Line, m.Lines, files[m.File].New, other[m.Side], m.To))
					// Each end must be where the patch the page loads has it.
					here, there := patchLines(t, g.repo, base, head, f, tt.ws), patchLines(t, g.repo, base, head, files[m.File], tt.ws)
					for k := range m.Lines {
						a, ok := here[m.Side+strconv.Itoa(m.Line+k)]
						b, ok2 := there[other[m.Side]+strconv.Itoa(m.To+k)]
						if !ok || !ok2 || newMovedLine(0, 0, 0, a, tt.ws).key != newMovedLine(0, 0, 0, b, tt.ws).key {
							t.Errorf("%s %s%d is %q (%v), its other end %q (%v)", f.New, m.Side, m.Line+k, a, ok, b, ok2)
						}
					}
				}
			}
			slices.Sort(got)
			if !slices.Equal(got, tt.want) {
				t.Errorf("moves\n got  %q\n want %q", got, tt.want)
			}
		})
	}
}

// patchLines reads the changed lines of the patch of f as the page gets it,
// by side and number: "-12", "+30".
func patchLines(t *testing.T, repo *Repo, from, to string, f FileChange, ws bool) map[string]string {
	t.Helper()
	req := fileDiffsRequest{From: from, To: to, IgnoreSpace: ws}
	req.Files = append(req.Files, struct {
		Old string `json:"old"`
		New string `json:"new"`
	}{gitPath(f.Old), gitPath(f.New)})
	text, err := patches(context.Background(), repo, req)
	if err != nil {
		t.Fatal(err)
	}
	lines := map[string]string{}
	var oldNo, newNo int
	for _, section := range diffSections(text) {
		for l := range strings.SplitSeq(section[strings.Index(section, "\n@@")+1:], "\n") {
			switch {
			case strings.HasPrefix(l, "@@"):
				m := hunkRe.FindStringSubmatch(l)
				oldNo, _ = strconv.Atoi(m[1])
				newNo, _ = strconv.Atoi(m[3])
			case strings.HasPrefix(l, "-"):
				lines["-"+strconv.Itoa(oldNo)] = l[1:]
				oldNo++
			case strings.HasPrefix(l, "+"):
				lines["+"+strconv.Itoa(newNo)] = l[1:]
				newNo++
			case strings.HasPrefix(l, " "):
				oldNo, newNo = oldNo+1, newNo+1
			}
		}
	}
	return lines
}

func TestPairMoved(t *testing.T) {
	steps := func(prefix string, from, to int) string {
		var b strings.Builder
		for i := from; i < to; i++ {
			fmt.Fprintf(&b, "\t%s%d := work(\"step number %d\")\n", prefix, i, i)
		}
		return b.String()
	}
	file := func(pkg, body string) string { return "package " + pkg + "\n\nfunc run() {\n" + body + "}\n" }
	tests := []struct {
		name       string
		base, head map[string]string
		unpaired   bool
		// want are the files of the diff, as "status old new +add -del", and
		// the moves left, as "path side line,lines other-path".
		want, moves []string
	}{
		{
			name: "moved and grown past half is one renamed file",
			base: map[string]string{"old/a.go": file("old", steps("s", 0, 10))},
			head: map[string]string{"old/a.go": "", "new/a.go": file("new", steps("s", 0, 10)+steps("t", 0, 30))},
			want: []string{"R old/a.go new/a.go +31 -1"},
		},
		{
			name:     "unpaired, as GitHub lists them in the diff from the base",
			base:     map[string]string{"old/a.go": file("old", steps("s", 0, 10))},
			head:     map[string]string{"old/a.go": "", "new/a.go": file("new", steps("s", 0, 10)+steps("t", 0, 30))},
			unpaired: true,
			want:     []string{"A new/a.go new/a.go +44 -0", "D old/a.go old/a.go +0 -14"},
			moves:    []string{"new/a.go +3,11 old/a.go", "old/a.go -3,11 new/a.go"},
		},
		{
			name: "moved and shrunk past half is one renamed file",
			base: map[string]string{"old/a.go": file("old", steps("s", 0, 10)+steps("t", 0, 30))},
			head: map[string]string{"old/a.go": "", "new/a.go": file("new", steps("s", 0, 10))},
			want: []string{"R old/a.go new/a.go +1 -31"},
		},
		{
			name:  "split in two, git pairs the bigger part and the other keeps its move",
			base:  map[string]string{"a.go": file("x", steps("s", 0, 12)+steps("t", 0, 6))},
			head:  map[string]string{"a.go": "", "b.go": file("x", steps("s", 0, 12)), "c.go": file("x", steps("t", 0, 6)+steps("u", 0, 30))},
			want:  []string{"A c.go c.go +40 -0", "R a.go b.go +0 -6"},
			moves: []string{"b.go -16,6 c.go", "c.go +4,6 b.go"},
		},
		{
			name:  "split in two, the part that took most of it pairs and the other keeps its move",
			base:  map[string]string{"a.go": file("x", steps("s", 0, 16)+steps("t", 0, 8))},
			head:  map[string]string{"a.go": "", "b.go": file("y", steps("s", 0, 16)+steps("u", 0, 30)), "c.go": file("z", steps("t", 0, 8)+steps("v", 0, 30))},
			want:  []string{"A c.go c.go +42 -0", "R a.go b.go +31 -9"},
			moves: []string{"b.go -20,8 c.go", "c.go +4,8 b.go"},
		},
		{
			name:  "merged into one, the others keep their moves into the pair",
			base:  map[string]string{"a.go": file("x", steps("s", 0, 20)), "b.go": file("x", steps("t", 0, 10)), "c.go": file("x", steps("u", 0, 10))},
			head:  map[string]string{"a.go": "", "b.go": "", "c.go": "", "all.go": file("y", steps("s", 0, 20)+steps("t", 0, 10)+steps("u", 0, 10))},
			want:  []string{"D b.go b.go +0 -14", "D c.go c.go +0 -14", "R a.go all.go +21 -1"},
			moves: []string{"all.go +24,10 b.go", "all.go +34,10 c.go", "b.go -4,10 all.go", "c.go -4,10 all.go"},
		},
		{
			name:  "a small file folded into a big new one stays apart",
			base:  map[string]string{"a/errors.go": file("x", steps("s", 0, 3))},
			head:  map[string]string{"a/errors.go": "", "b/service.go": file("x", steps("s", 0, 3)+steps("t", 0, 300))},
			want:  []string{"A b/service.go b/service.go +307 -0", "D a/errors.go a/errors.go +0 -7"},
			moves: []string{"a/errors.go -1,6 b/service.go", "b/service.go +1,6 a/errors.go"},
		},
		{
			name: "a third moved, the rest rewritten, is one renamed file",
			base: map[string]string{"old/a.go": file("x", steps("s", 0, 12)+steps("t", 0, 14))},
			head: map[string]string{"old/a.go": "", "new/a.go": file("x", steps("s", 0, 12)+steps("v", 0, 14))},
			want: []string{"R old/a.go new/a.go +14 -14"},
		},
		{
			name:  "a block moved to a new file stays a deletion and an addition",
			base:  map[string]string{"a.go": file("x", steps("s", 0, 4)+steps("t", 0, 20))},
			head:  map[string]string{"a.go": "", "b.go": file("y", steps("s", 0, 4)+steps("u", 0, 20))},
			want:  []string{"A b.go b.go +28 -0", "D a.go a.go +0 -28"},
			moves: []string{"a.go -3,5 b.go", "b.go +3,5 a.go"},
		},
		{
			name: "a rename git finds stays as it is",
			base: map[string]string{"a.go": file("x", steps("s", 0, 10))},
			head: map[string]string{"a.go": "", "b.go": file("x", steps("s", 0, 10)+steps("t", 0, 2))},
			want: []string{"R a.go b.go +2 -0"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			base := g.commit(tt.base)
			head := g.commit(tt.head)
			files, _, err := g.repo.ChangesMarked(context.Background(), base, head, DiffOptions{Unpaired: tt.unpaired})
			if err != nil {
				t.Fatal(err)
			}
			var got, moves []string
			for _, f := range files {
				got = append(got, fmt.Sprintf("%s %s %s +%d -%d", f.Status, f.Old, f.New, f.Additions, f.Deletions))
				for _, m := range f.Moved {
					moves = append(moves, fmt.Sprintf("%s %s%d,%d %s", f.New, m.Side, m.Line, m.Lines, files[m.File].New))
				}
				// The page loads the patch of a pair as the rename, with its counts.
				if f.Status == "R" {
					req := fileDiffsRequest{From: base, To: head}
					req.Files = append(req.Files, struct {
						Old string `json:"old"`
						New string `json:"new"`
					}{f.Old, f.New})
					text, err := patches(context.Background(), g.repo, req)
					if err != nil {
						t.Fatal(err)
					}
					var add, del int
					for l := range strings.SplitSeq(sectionsByPaths(text)[[2]string{f.Old, f.New}], "\n") {
						switch {
						case strings.HasPrefix(l, "+++"), strings.HasPrefix(l, "---"):
						case strings.HasPrefix(l, "+"):
							add++
						case strings.HasPrefix(l, "-"):
							del++
						}
					}
					if add != f.Additions || del != f.Deletions {
						t.Errorf("patch of %s has +%d -%d, the list +%d -%d", f.New, add, del, f.Additions, f.Deletions)
					}
				}
			}
			slices.Sort(got)
			slices.Sort(moves)
			if !slices.Equal(got, tt.want) || !slices.Equal(moves, tt.moves) {
				t.Errorf("files\n got  %q\n want %q\nmoves\n got  %q\n want %q", got, tt.want, moves, tt.moves)
			}
		})
	}
}
