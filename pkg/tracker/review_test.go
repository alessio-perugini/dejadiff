package tracker

import (
	"reflect"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

func TestParseHunks(t *testing.T) {
	tests := []struct {
		name  string
		patch string
		want  [][4]int
	}{
		{
			name:  "hunks with their counts",
			patch: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2,7 +2,8 @@ func f() {\n a\n+b\n@@ -27,7 +28,6 @@\n-c\n",
			want:  [][4]int{{2, 7, 2, 8}, {27, 7, 28, 6}},
		},
		{name: "a count left out is one line", patch: "@@ -3 +3 @@\n-a\n+b\n", want: [][4]int{{3, 1, 3, 1}}},
		{name: "an added file starts from nothing", patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n", want: [][4]int{{0, 0, 1, 3}}},
		{name: "a changed line that reads like a hunk is code", patch: "@@ -1 +1 @@\n-@@ -5 +5 @@\n+@@ -6 +6 @@\n", want: [][4]int{{1, 1, 1, 1}}},
		{name: "a binary file has none, not null", patch: "diff --git a/b b/b\nBinary files a/b and b/b differ\n", want: [][4]int{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := git.ParseHunks(tt.patch); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}
