package tracker

import (
	"context"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

func TestEstimateEffort(t *testing.T) {
	// lines is one file read as n lines: n-5 added, plus the 5 a file adds.
	lines := func(n int) []git.FileChange {
		return []git.FileChange{{Status: "M", New: "a.go", Additions: n - fileLines}}
	}
	tests := []struct {
		name  string
		files []git.FileChange
		want  Effort
	}{
		{name: "no files", want: Effort{Level: "XS"}},
		{
			name:  "removed lines count half",
			files: []git.FileChange{{Status: "M", New: "a.go", Deletions: 80}},
			want:  Effort{Level: "XS", Minutes: 9, Deletions: 80, Files: 1},
		},
		{
			name:  "deleted file counts as a file only",
			files: []git.FileChange{{Status: "D", New: "old.go", Deletions: 500}},
			want:  Effort{Level: "XS", Minutes: 1, Files: 1, DeletedLines: 500},
		},
		{
			name: "pure renames are left out, a binary file counts as a file",
			files: []git.FileChange{
				{Status: "R", Old: "a.go", New: "b.go"},
				{Status: "R", Old: "a.png", New: "b.png", Binary: true},
				{Status: "R", Old: "c.go", New: "d.go", Additions: 3, Deletions: 1},
				{Status: "M", New: "logo.png", Binary: true},
			},
			want: Effort{Level: "XS", Minutes: 3, Additions: 3, Deletions: 1, Files: 2, Renames: 2},
		},
		{
			name: "files marked generated are left out",
			files: []git.FileChange{
				{Status: "A", New: "api/generated.go", Additions: 13000, Generated: &git.Generated{Reason: "header"}},
				{Status: "M", New: "go.sum", Additions: 40, Deletions: 40, Generated: &git.Generated{Reason: "path"}},
				{Status: "R", Old: "x.go", New: "vendor/x.go", Generated: &git.Generated{Reason: "gitattributes"}},
				{Status: "M", New: "main.go", Additions: 1},
			},
			want: Effort{Level: "XS", Minutes: 1, Additions: 1, Files: 1, Generated: 3, GeneratedLines: 13080},
		},
		{
			name: "moved lines count once, as removed lines",
			files: []git.FileChange{
				{Status: "M", New: "a.go", Deletions: 40, Moved: []git.Move{{Side: "-", Line: 1, Lines: 30, File: 1, To: 1}}},
				{Status: "M", New: "b.go", Additions: 30, Moved: []git.Move{{Side: "+", Line: 1, Lines: 30, File: 0, To: 1}}},
			},
			want: Effort{Level: "XS", Minutes: 6, Additions: 30, Deletions: 40, Moved: 30, Files: 2},
		},
		{
			name: "lines moved out of a deleted file count once where they land",
			files: []git.FileChange{
				{Status: "D", New: "old.go", Deletions: 30, Moved: []git.Move{{Side: "-", Line: 1, Lines: 30, File: 1, To: 1}}},
				{Status: "A", New: "new.go", Additions: 30, Moved: []git.Move{{Side: "+", Line: 1, Lines: 30, File: 0, To: 1}}},
			},
			want: Effort{Level: "XS", Minutes: 5, Additions: 30, Moved: 30, Files: 2, DeletedLines: 30},
		},
		{name: "50 lines are XS", files: lines(50), want: Effort{Level: "XS", Minutes: 10, Additions: 45, Files: 1}},
		{name: "51 lines are S", files: lines(51), want: Effort{Level: "S", Minutes: 10, Additions: 46, Files: 1}},
		{name: "200 lines are S", files: lines(200), want: Effort{Level: "S", Minutes: 40, Additions: 195, Files: 1}},
		{name: "201 lines are M", files: lines(201), want: Effort{Level: "M", Minutes: 40, Additions: 196, Files: 1}},
		{name: "400 lines are M", files: lines(400), want: Effort{Level: "M", Minutes: 80, Additions: 395, Files: 1}},
		{name: "401 lines are L", files: lines(401), want: Effort{Level: "L", Minutes: 80, Additions: 396, Files: 1}},
		{name: "1200 lines are L", files: lines(1200), want: Effort{Level: "L", Minutes: 240, Additions: 1195, Files: 1}},
		{name: "1201 lines are XL", files: lines(1201), want: Effort{Level: "XL", Minutes: 240, Additions: 1196, Files: 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := EstimateEffort(tt.files); got != tt.want {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestSetSinceReview(t *testing.T) {
	revs := []Revision{{SHA: "r1"}, {SHA: "r2"}, {SHA: "r3"}}
	est := func(from, to string) SinceReview { return SinceReview{From: from, To: to, Effort: Effort{Level: "S"}} }
	tests := []struct {
		name     string
		reviewed string      // the mark stored before
		stored   SinceReview // the estimate stored before
		mark     bool        // Mark reviewed, not a rebuild, stores
		// The estimate, and the mark and head it was made for.
		set              SinceReview
		setFrom, setHead string
		wantReviewed     string
		want             SinceReview
	}{
		{
			name: "estimate for the mark and the head is stored", reviewed: "r1",
			set: est("r1", "r3"), setFrom: "r1", setHead: "r3", wantReviewed: "r1", want: est("r1", "r3"),
		},
		{
			name: "estimate of nothing for the mark and the head clears a stored one", reviewed: "r1", stored: est("r1", "r3"),
			setFrom: "r1", setHead: "r3", wantReviewed: "r1",
		},
		{
			name: "estimate made before the mark changed is dropped, and so is the stored one", reviewed: "r2", stored: est("r1", "r3"),
			set: est("r1", "r3"), setFrom: "r1", setHead: "r3", wantReviewed: "r2",
		},
		{
			name: "stored estimate that still holds stays", reviewed: "r2", stored: est("r2", "r3"),
			set: est("r1", "r3"), setFrom: "r1", setHead: "r3", wantReviewed: "r2", want: est("r2", "r3"),
		},
		{
			name: "mark for the head it was estimated with stores the estimate", reviewed: "r2", stored: est("r2", "r3"), mark: true,
			set: est("r1", "r3"), setFrom: "r1", setHead: "r3", wantReviewed: "r1", want: est("r1", "r3"),
		},
		{
			name: "mark estimated before the head moved drops it, and the stored one", reviewed: "r2", stored: est("r2", "r3"), mark: true,
			set: est("r1", "r2"), setFrom: "r1", setHead: "r2", wantReviewed: "r1",
		},
		{name: "cleared mark clears the estimate", reviewed: "r1", stored: est("r1", "r3"), mark: true, setHead: "r3"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := PR{Revisions: revs, Reviewed: tt.reviewed, SinceReview: tt.stored}
			if tt.mark {
				p.MarkReviewed(tt.setFrom, tt.setHead, tt.set)
			} else {
				p.setSinceReview(tt.setFrom, tt.setHead, tt.set)
			}
			if p.Reviewed != tt.wantReviewed || p.SinceReview != tt.want {
				t.Errorf("reviewed %q since %+v, want %q since %+v", p.Reviewed, p.SinceReview, tt.wantReviewed, tt.want)
			}
		})
	}
}

func TestSinceReview(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"f": "a\n"})
	r1 := g.Commit(map[string]string{"f": "a\nb\n"})
	r2 := g.Commit(map[string]string{"g": "x\ny\nz\n"})
	g.Checkout(base)
	upstream := g.Commit(map[string]string{"h": "upstream\nchanges\n"})
	r3 := g.Commit(map[string]string{"f": "a\nb\n", "g": "x\ny\nz\nw\n"})
	revs := []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: base}, {N: 3, SHA: r3, Base: upstream}}
	gone := []Revision{{N: 1, SHA: r1, Missing: true}, revs[1]}
	tests := []struct {
		name     string
		revs     []Revision
		reviewed string
		want     SinceReview
	}{
		{name: "nothing reviewed", revs: revs},
		{name: "head reviewed", revs: revs, reviewed: r3},
		{name: "reviewed revision GitHub dropped", revs: gone, reviewed: r1},
		{
			name: "reviewed revision on the same base", revs: revs[:2], reviewed: r1,
			want: SinceReview{From: r1, To: r2, Effort: Effort{Level: "XS", Minutes: 2, Additions: 3, Files: 1}},
		},
		{
			name: "reviewed revision on an older base leaves out the base's changes", revs: revs, reviewed: r2,
			want: SinceReview{From: r2, To: r3, Effort: Effort{Level: "XS", Minutes: 1, Additions: 1, Files: 1}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ReviewedSince(context.Background(), g.repo, tt.revs, tt.reviewed)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}
