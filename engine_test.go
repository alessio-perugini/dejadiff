package main

import (
	"reflect"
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
