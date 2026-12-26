package server

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// Blocker is what comes next for a pull request of the viewer's own, the
// line its row in Your pull requests says. Kind is the first that holds of:
//
//   - conflicts: it conflicts with its base;
//   - failing: its checks fail;
//   - replies: review threads wait on the author's reply (PRSummary.Waiting);
//   - changes: reviewers asked for changes and were not asked again since,
//     Who by login;
//   - draft: it is a draft;
//   - review: reviews asked are missing, Who as Requested names them, the
//     Owners first of them code owners of its files, Since when the one
//     asked longest ago was asked, zero when no review request says;
//   - unasked: the reviews it requires are missing and nobody is asked;
//   - checks: its checks still run;
//   - ready: nothing holds it back, as far as the listing tells.
//
// review and checks wait on someone else, the others on the author.
type Blocker struct {
	Kind   string    `json:"kind"`
	Who    []string  `json:"who,omitempty"`
	Owners int       `json:"owners,omitempty"`
	Since  time.Time `json:"since,omitzero"`
}

// blockerKinds are the kinds of Blocker in the order Your pull requests
// sorts its rows in: those waiting on the author first, ready last of them.
var blockerKinds = []string{"conflicts", "failing", "replies", "changes", "draft", "unasked", "ready", "review", "checks"}

// blocker tells what comes next for sum, a pull request of the viewer as a
// listing has it, whose files have the code owners owners, as CODEOWNERS
// names them (PR.CodeOwners).
func blocker(sum github.PRSummary, owners []string) Blocker {
	// Asked again after asking for changes, a reviewer is waited on.
	var changes []string
	for _, who := range sum.ChangesBy {
		if !slices.ContainsFunc(sum.Requested, func(r string) bool { return strings.EqualFold(r, who) }) {
			changes = append(changes, who)
		}
	}
	checks := checksResult(sum)
	switch {
	case sum.Mergeable == "CONFLICTING":
		return Blocker{Kind: "conflicts"}
	case checks == "fail":
		return Blocker{Kind: "failing"}
	case sum.Waiting > 0:
		return Blocker{Kind: "replies"}
	case len(changes) > 0:
		return Blocker{Kind: "changes", Who: changes}
	case sum.Draft:
		return Blocker{Kind: "draft"}
	case len(sum.Requested) > 0:
		return asked(sum, owners)
	case sum.ReviewDecision == "REVIEW_REQUIRED":
		return Blocker{Kind: "unasked"}
	case checks == "wait":
		return Blocker{Kind: "checks"}
	}
	return Blocker{Kind: "ready"}
}

// block sets the Blocker of a row of the viewer's own, when a listing of
// GitHub's tells it.
func (r *openRow) block(listed bool) {
	if r.Status != "mine" || !listed {
		return
	}
	var owners []string
	if r.Tracked != nil {
		owners = r.Tracked.CodeOwners
	}
	b := blocker(r.PRSummary, owners)
	r.Blocker = &b
}

// asked is the review Blocker of sum: who it waits on, code owners first,
// and since when.
func asked(sum github.PRSummary, owners []string) Blocker {
	owns := func(name string) bool {
		return slices.ContainsFunc(owners, func(o string) bool { return ownedBy(o, name) })
	}
	b := Blocker{Kind: "review"}
	for _, name := range sum.Requested {
		if owns(name) {
			b.Who = append(b.Who, name)
		}
	}
	b.Owners = len(b.Who)
	for _, name := range sum.Requested {
		if !owns(name) {
			b.Who = append(b.Who, name)
		}
	}
	for _, at := range sum.RequestedAt {
		if b.Since.IsZero() || at.Before(b.Since) {
			b.Since = at
		}
	}
	return b
}

// sortMine orders the rows of Your pull requests among themselves by what
// blocks them, in the order of blockerKinds, the ones waiting on the viewer
// first; the other rows stay where they are, and so does the order of rows
// blocked alike.
func sortMine(rows []openRow) {
	rank := func(r openRow) int {
		if r.Blocker == nil {
			return len(blockerKinds)
		}
		return slices.Index(blockerKinds, r.Blocker.Kind)
	}
	var at []int
	var mine []openRow
	for i, r := range rows {
		if r.Status == "mine" {
			at, mine = append(at, i), append(mine, r)
		}
	}
	slices.SortStableFunc(mine, func(a, b openRow) int { return cmp.Compare(rank(a), rank(b)) })
	for i, r := range mine {
		rows[at[i]] = r
	}
}
