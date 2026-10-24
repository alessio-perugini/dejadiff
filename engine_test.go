package main

import (
	"os/exec"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

func TestDiffSections(t *testing.T) {
	diff := "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-diff --git a/x b/x\n+y\n" +
		"diff --git a/g b/g\nnew file mode 100644\n--- /dev/null\n+++ b/g\n@@ -0,0 +1 @@\n+g\n"
	want := []string{
		"diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-diff --git a/x b/x\n+y\n",
		"diff --git a/g b/g\nnew file mode 100644\n--- /dev/null\n+++ b/g\n@@ -0,0 +1 @@\n+g\n",
	}
	if got := diffSections(diff); !reflect.DeepEqual(got, want) {
		t.Errorf("got %q\nwant %q", got, want)
	}
	if got := diffSections(""); got != nil {
		t.Errorf("empty diff gave %q", got)
	}
}

func TestSectionPaths(t *testing.T) {
	tests := []struct {
		name             string
		section          string
		wantOld, wantNew string
	}{
		{name: "modified", section: "diff --git a/src/x.go b/src/x.go\n--- a/src/x.go\n+++ b/src/x.go\n@@ -1 +1 @@\n", wantOld: "src/x.go", wantNew: "src/x.go"},
		{name: "added", section: "diff --git a/n.go b/n.go\nnew file mode 100644\n--- /dev/null\n+++ b/n.go\n@@ -0,0 +1 @@\n", wantOld: "n.go", wantNew: "n.go"},
		{name: "deleted", section: "diff --git a/d.go b/d.go\ndeleted file mode 100644\n--- a/d.go\n+++ /dev/null\n", wantOld: "d.go", wantNew: "d.go"},
		{name: "renamed and changed", section: "diff --git a/old.go b/new.go\nsimilarity index 90%\nrename from old.go\nrename to new.go\n--- a/old.go\n+++ b/new.go\n", wantOld: "old.go", wantNew: "new.go"},
		{name: "path with spaces", section: "diff --git a/my file.txt b/my file.txt\n--- a/my file.txt\t\n+++ b/my file.txt\t\n", wantOld: "my file.txt", wantNew: "my file.txt"},
		{name: "quoted path", section: "diff --git \"a/tab\\there\" \"b/tab\\there\"\n--- \"a/tab\\there\"\n+++ \"b/tab\\there\"\n", wantOld: "tab\there", wantNew: "tab\there"},
		{name: "mode change only", section: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n", wantOld: "run.sh", wantNew: "run.sh"},
		{name: "content lines are not headers", section: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n---- a/other\n", wantOld: "f", wantNew: "f"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotOld, gotNew := sectionPaths(tt.section)
			if gotOld != tt.wantOld || gotNew != tt.wantNew {
				t.Errorf("got %q -> %q, want %q -> %q", gotOld, gotNew, tt.wantOld, tt.wantNew)
			}
		})
	}
}

func TestRenderOptions(t *testing.T) {
	tests := []struct {
		name         string
		req          fileDiffsRequest
		want         RenderOptions
		wantExternal bool
		wantErr      bool
	}{
		{name: "built-in", req: fileDiffsRequest{Engine: EngineBuiltin}},
		{
			name:         "delta takes the syntax theme of the diff theme",
			req:          fileDiffsRequest{Engine: EngineDelta, Dark: true, Syntax: "ansi"},
			want:         RenderOptions{Engine: EngineDelta, Width: 160, Dark: true, SyntaxTheme: "ansi"},
			wantExternal: true,
		},
		{
			name:         "no diff theme leaves delta its own",
			req:          fileDiffsRequest{Engine: EngineDelta, Split: true, Width: 120},
			want:         RenderOptions{Engine: EngineDelta, Split: true, Width: 120},
			wantExternal: true,
		},
		{name: "unknown syntax theme", req: fileDiffsRequest{Engine: EngineDelta, Syntax: "Solarized (dark)"}, wantErr: true},
		{name: "unknown engine", req: fileDiffsRequest{Engine: "vimdiff"}, wantErr: true},
		{name: "width out of range", req: fileDiffsRequest{Engine: EngineDifftastic, Width: 20}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, external, err := renderOptions(tt.req)
			if (err != nil) != tt.wantErr || got != tt.want || external != tt.wantExternal {
				t.Errorf("got %+v, %v, %v; want %+v, %v, error %v", got, external, err, tt.want, tt.wantExternal, tt.wantErr)
			}
		})
	}
}

// TestDeltaThemes checks that every diff theme of the page has a syntax
// theme for delta in app.js, one the server takes, and that an installed
// delta has them.
func TestDeltaThemes(t *testing.T) {
	css, err := webFS.ReadFile("web/style.css")
	if err != nil {
		t.Fatal(err)
	}
	js, err := webFS.ReadFile("web/app.js")
	if err != nil {
		t.Fatal(err)
	}
	themes := map[string]bool{}
	for _, m := range regexp.MustCompile(`data-diff-theme="([\w-]+)"`).FindAllStringSubmatch(string(css), -1) {
		themes[m[1]] = true
	}
	block := regexp.MustCompile(`(?s)const DELTA_SYNTAX = \{(.*?)\};`).FindSubmatch(js)
	if block == nil {
		t.Fatal("app.js has no DELTA_SYNTAX")
	}
	syntaxOf := map[string]string{}
	for _, m := range regexp.MustCompile(`'?([\w-]+)'?: '([^']+)'`).FindAllSubmatch(block[1], -1) {
		syntaxOf[string(m[1])] = string(m[2])
	}
	for theme := range themes {
		if !deltaSyntaxThemes[syntaxOf[theme]] {
			t.Errorf("diff theme %q has delta syntax theme %q, which the server does not take", theme, syntaxOf[theme])
		}
	}
	for theme := range syntaxOf {
		if !themes[theme] {
			t.Errorf("delta syntax theme for %q, which style.css lacks", theme)
		}
	}
	if _, err := exec.LookPath("delta"); err != nil {
		t.Skip("delta is not installed")
	}
	out, err := exec.Command("delta", "--list-syntax-themes").Output()
	if err != nil {
		t.Fatal(err)
	}
	for syntax := range deltaSyntaxThemes {
		if !strings.Contains(string(out), "\t"+syntax+"\n") {
			t.Errorf("delta lacks the syntax theme %q", syntax)
		}
	}
}
