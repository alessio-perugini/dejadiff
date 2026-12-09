package server

import (
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

func TestQueueAt(t *testing.T) {
	// The open pull requests as listed, most recently updated first, with
	// their sections: Needs your review #10, #8 and #6, Changed since your
	// review #9 and #5, Not reviewed yet #7, Up to date #4. #8 and #5 are
	// labelled bug.
	status := map[int]string{10: "review", 9: "changed", 8: "review", 7: "unreviewed", 6: "review", 5: "changed", 4: "seen"}
	at := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	rows := func() []openRow {
		var rows []openRow
		for i, n := range []int{10, 9, 8, 7, 6, 5, 4} {
			sum := github.PRSummary{Number: n, Title: "PR", UpdatedAt: at.Add(-time.Duration(i) * time.Minute)}
			if n == 8 || n == 5 {
				sum.Labels = []github.Label{{Name: "bug"}}
			}
			rows = append(rows, openRow{PRSummary: sum, Status: status[n]})
		}
		return rows
	}
	grouped := prFilter{grouped: true}
	tests := []struct {
		name        string
		filter      prFilter
		sort        string
		number      int
		section     string
		wantSection string
		wantIndex   int
		wantCount   int
		wantPrev    int
		wantNext    int
	}{
		{"in the middle of its section", grouped, "", 8, "", "review", 2, 3, 10, 6},
		{"first of its section", grouped, "", 10, "", "review", 1, 3, 0, 8},
		{"last of its section, not on to the next one", grouped, "", 6, "", "review", 3, 3, 8, 0},
		{"alone in its section", grouped, "", 7, "", "unreviewed", 1, 1, 0, 0},
		{"the sort orders the section", grouped, "created-asc", 8, "", "review", 2, 3, 6, 10},
		{"the sort the other way", grouped, "created-desc", 10, "", "review", 1, 3, 0, 8},
		{"the filter leaves rows out", prFilter{grouped: true, labels: []string{"bug"}}, "", 5, "", "changed", 1, 1, 0, 0},
		{"stays though the filter leaves it out", prFilter{grouped: true, labels: []string{"bug"}}, "", 9, "", "changed", 1, 2, 0, 5},
		{"stays in the section it was found in", grouped, "", 7, "review", "review", 3, 4, 8, 6},
		{"one list goes across sections", prFilter{}, "", 7, "", "", 4, 7, 8, 6},
		{"one list of the statuses picked", prFilter{statuses: []string{"changed"}}, "", 9, "", "", 1, 2, 0, 5},
		{"not open", grouped, "", 99, "review", "review", 0, 0, 0, 0},
	}
	num := func(e *queueEntry) int {
		if e == nil {
			return 0
		}
		return e.Number
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := queueAt(rows(), tt.filter, tt.sort, tt.number, tt.section)
			if got.Section != tt.wantSection || got.Index != tt.wantIndex || got.Count != tt.wantCount ||
				num(got.Prev) != tt.wantPrev || num(got.Next) != tt.wantNext {
				t.Errorf("queueAt(#%d) = %s %d of %d, prev #%d, next #%d; want %s %d of %d, prev #%d, next #%d",
					tt.number, got.Section, got.Index, got.Count, num(got.Prev), num(got.Next),
					tt.wantSection, tt.wantIndex, tt.wantCount, tt.wantPrev, tt.wantNext)
			}
		})
	}
}
