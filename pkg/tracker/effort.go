package tracker

import (
	"context"
	"slices"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

// The review effort of a diff is how long a careful review of it takes,
// estimated from its file list and told in five levels. It rests on
// published code review research:
//
//   - SmartBear's study of a Cisco team (Cohen, Best Kept Secrets of Peer
//     Code Review, 2006): review at most 200 to 400 lines at a time, slower
//     than 500 lines an hour, in sittings of no more than 60 to 90 minutes.
//   - Kemerer and Paulk, The Impact of Design and Code Reviews on Software
//     Quality (IEEE TSE, 2009): reviews at 200 lines an hour or less find most
//     defects; faster ones miss more.
//   - Sadowski et al., Modern Code Review: A Case Study at Google (ICSE SEIP
//     2018): the median change has 24 lines, and 90% touch fewer than 10 files.
//   - Bosu, Greiler and Bird, Characteristics of Useful Code Reviews (MSR
//     2015): the more files a change has, the fewer useful comments its review
//     gets.
//
// The reviewer reads 300 lines an hour, between those two rates: 5 lines a
// minute. A removed line counts half an added one: it is read to check that
// nothing needed goes, not for how it works, and a changed line, a removed
// and an added one, reads like one and a half. A moved line, removed in one
// place and added in another, counts once, as a removed line: where it
// lands it is checked to be the same code, not read again for how it works,
// and where it left it is not read at all. Each file adds 5 lines, a minute
// to open it and see where it sits. What nobody reads line by line is left
// out: generated, vendored and lock files, pure renames and the lines of
// deleted files, which count as files only.
const (
	linesPerMinute = 5
	fileLines      = 5
)

// effortLevels are the levels by the lines a review reads, at most; past the
// last one it is XL, more than half a day: review it in parts, or split it.
var effortLevels = []struct {
	name  string
	lines int
}{
	{"XS", 50},  // about 10 minutes: a typical small change at Google
	{"S", 200},  // about 40 minutes: SmartBear's low end of one review
	{"M", 400},  // about 80 minutes: the most one review, in one sitting, covers well
	{"L", 1200}, // about 4 hours: three such sittings, half a day
}

// LevelRank orders the effort levels from XS, 0, to XL, past the last of
// effortLevels.
func LevelRank(level string) int {
	for i, l := range effortLevels {
		if l.name == level {
			return i
		}
	}
	return len(effortLevels)
}

// Effort is the review effort of a diff and what it counted.
type Effort struct {
	Level   string `json:"level"`   // XS, S, M, L or XL
	Minutes int    `json:"minutes"` // rough reading time
	// Additions and Deletions are the lines counted, Files the files,
	// binary and deleted ones included. Moved are the lines among them that
	// moved within the diff, each counted once.
	Additions int `json:"additions"`
	Deletions int `json:"deletions"`
	Moved     int `json:"moved,omitempty"`
	Files     int `json:"files"`
	// Left out: generated, vendored and lock files with their changed lines,
	// pure renames, and the lines of deleted files.
	Generated      int `json:"generated,omitempty"`
	GeneratedLines int `json:"generatedLines,omitempty"`
	Renames        int `json:"renames,omitempty"`
	DeletedLines   int `json:"deletedLines,omitempty"`
}

// EstimateEffort estimates the review effort of a diff from its file list,
// leaving out the files ChangesMarked marked generated and counting the lines
// it found moved once.
func EstimateEffort(files []git.FileChange) Effort {
	var e Effort
	// moved are the half lines the moved lines save: a moved line counts half
	// where it lands, instead of in full, and nothing where it left, instead
	// of half.
	moved := 0
	for _, f := range files {
		switch {
		case f.Generated != nil:
			e.Generated++
			e.GeneratedLines += f.Additions + f.Deletions
		case f.Status == "R" && f.Additions == 0 && f.Deletions == 0:
			// A binary file renamed shows no lines either: changed or not, there is nothing to read.
			e.Renames++
		case f.Status == "D":
			e.Files++
			e.DeletedLines += f.Deletions
		default:
			add, del := f.MovedLines()
			e.Files++
			e.Additions += f.Additions
			e.Deletions += f.Deletions
			e.Moved += add
			moved += add + del
		}
	}
	halfLines := 2*e.Additions + e.Deletions - moved + 2*fileLines*e.Files
	e.Minutes = (halfLines + linesPerMinute) / (2 * linesPerMinute)
	e.Level = "XL"
	for _, l := range effortLevels {
		if halfLines <= 2*l.lines {
			e.Level = l.name
			break
		}
	}
	return e
}

// SinceReview is the review effort of what changed from the revision marked
// as reviewed, From, to the head, To.
type SinceReview struct {
	From string `json:"from"`
	To   string `json:"to"`
	Effort
}

// ReviewedSince estimates what changed from the revision reviewed to the last
// of revs, as the compare view shows it. It is zero when there is nothing to
// compare: no revision reviewed, the head reviewed or the one reviewed gone.
func ReviewedSince(ctx context.Context, repo *git.Repo, revs []Revision, reviewed string) (SinceReview, error) {
	i := slices.IndexFunc(revs, func(r Revision) bool { return r.SHA == reviewed && !r.Missing })
	if i < 0 || i == len(revs)-1 || revs[len(revs)-1].Missing {
		return SinceReview{}, nil
	}
	d, err := Compare(ctx, repo, &revs[i], revs[len(revs)-1], git.DiffOptions{})
	if err != nil {
		return SinceReview{}, err
	}
	return SinceReview{From: reviewed, To: d.To, Effort: d.Effort}, nil
}

// setSinceReview stores s, the estimate made before the store was written
// for the revision marked reviewed and the head then, if those are still the
// pull request's: then s holds, zero or not. Otherwise s is dropped, and so is
// a stored estimate that no longer holds, for the next rebuild to estimate
// again.
func (p *PR) setSinceReview(reviewed, head string, s SinceReview) {
	switch {
	case reviewed == p.Reviewed && head == p.Head():
		p.SinceReview = s
	case !p.SinceReviewHolds():
		p.SinceReview = SinceReview{}
	}
}

// SinceReviewHolds tells whether SinceReview is the estimate for the revision
// marked reviewed and the head: a mark or a push since leaves it stale.
func (p PR) SinceReviewHolds() bool {
	return p.SinceReview.From == p.Reviewed && p.SinceReview.To == p.Head()
}

// MarkReviewed marks sha reviewed, with since, the estimate of what changed
// since sha made when the head was head.
func (p *PR) MarkReviewed(sha, head string, since SinceReview) {
	p.Reviewed = sha
	p.setSinceReview(sha, head, since)
}
