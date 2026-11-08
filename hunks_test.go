package main

import (
	"reflect"
	"testing"
)

func TestListHunks(t *testing.T) {
	tests := []struct {
		name string
		diff string
		want []fileHunks
	}{
		{
			name: "changed, added and deleted lines with the function git names",
			diff: "diff --git a/s.go b/s.go\n--- a/s.go\n+++ b/s.go\n" +
				"@@ -41 +41 @@ func (s *Store) Revisions(pr int) {\n-a\n+b\n" +
				"@@ -50,0 +51,2 @@ func next() {\n+c\n+d\n" +
				"@@ -60,3 +62,0 @@\n-e\n-f\n-g\n",
			want: []fileHunks{{Old: "s.go", New: "s.go", Hunks: []Hunk{
				{Line: 41, Side: "+", Add: 1, Del: 1, Func: "func (s *Store) Revisions(pr int) {"},
				{Line: 51, Side: "+", Add: 2, Del: 0, Func: "func next() {"},
				{Line: 60, Side: "-", Add: 0, Del: 3},
			}}},
		},
		{
			name: "a renamed file keeps both paths, a binary one is left out",
			diff: "diff --git a/old.go b/new.go\nrename from old.go\nrename to new.go\n--- a/old.go\n+++ b/new.go\n@@ -1 +1 @@\n-x\n+y\n" +
				"diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n",
			want: []fileHunks{{Old: "old.go", New: "new.go", Hunks: []Hunk{{Line: 1, Side: "+", Add: 1, Del: 1}}}},
		},
		{
			name: "a line that looks like a header is a changed line",
			diff: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-@@ -9 +9 @@\n+z\n",
			want: []fileHunks{{Old: "f", New: "f", Hunks: []Hunk{{Line: 1, Side: "+", Add: 1, Del: 1}}}},
		},
		{
			name: "no diff",
			diff: "",
			want: []fileHunks{},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := listHunks(tt.diff); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v\nwant %+v", got, tt.want)
			}
		})
	}
}
