package git

import (
	"slices"
	"testing"
)

func TestOldLines(t *testing.T) {
	tests := []struct {
		name  string
		hunks [][4]int
		start int
		want  []int
	}{
		{name: "nothing changed", start: 3, want: []int{3, 4, 5, 6}},
		{name: "two lines added", hunks: [][4]int{{4, 0, 5, 2}}, start: 4, want: []int{4, 0, 0, 5}},
		{name: "two lines deleted", hunks: [][4]int{{5, 2, 4, 0}}, start: 3, want: []int{3, 4, 7, 8}},
		{name: "a line replaced by two", hunks: [][4]int{{4, 1, 4, 2}}, start: 3, want: []int{3, 4, 0, 5}},
		{name: "past two hunks", hunks: [][4]int{{1, 0, 2, 3}, {6, 1, 8, 0}}, start: 8, want: []int{5, 7, 8, 9}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := OldLines(tt.hunks, tt.start, 4); !slices.Equal(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}
