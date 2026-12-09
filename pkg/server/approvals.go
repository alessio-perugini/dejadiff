package server

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// OwnerSet is a set of code owners of a pull request, those of some of its
// files, and whether one of them has approved it. State is "approved",
// "waiting", or "unknown" when dejadiff can't tell, Why saying why. Asked
// are its owners GitHub still waits for.
type OwnerSet struct {
	Names      []string `json:"names"`
	Files      int      `json:"files"`
	State      string   `json:"state"`
	ApprovedBy []string `json:"approvedBy,omitempty"`
	Asked      []string `json:"asked,omitempty"`
	Why        string   `json:"why,omitempty"`
}

// OwnerApprovals are the owner sets of a pull request's whole diff, after
// the CODEOWNERS file at Path; Error says why they could not be read.
type OwnerApprovals struct {
	Path  string     `json:"path,omitempty"`
	Sets  []OwnerSet `json:"sets"`
	Error string     `json:"error,omitempty"`
}

// ownerSets gathers the distinct sets of owners of files, each with how
// many files it owns. Files nobody owns are in none.
func ownerSets(files []git.FileChange) []OwnerSet {
	var sets []OwnerSet
	index := map[string]int{}
	for _, f := range files {
		if f.Owners == nil || len(f.Owners.Names) == 0 {
			continue
		}
		names := slices.Sorted(slices.Values(f.Owners.Names))
		k := strings.Join(names, " ")
		i, ok := index[k]
		if !ok {
			i, index[k] = len(sets), len(sets)
			sets = append(sets, OwnerSet{Names: names})
		}
		sets[i].Files++
	}
	return sets
}

// approvers are the logins whose latest review approves the pull request:
// a dismissed one is DISMISSED, and asking again keeps the approval.
func approvers(reviewers []github.Reviewer) []string {
	var logins []string
	for _, r := range reviewers {
		if !r.Team && r.State == "APPROVED" {
			logins = append(logins, r.Login)
		}
	}
	return logins
}

// ownedBy tells whether name, an owner as CODEOWNERS spells it, is login.
func ownedBy(name, login string) bool {
	return strings.EqualFold(name, "@"+login)
}

// isTeam tells an @org/team owner from a person or an email address.
func isTeam(name string) bool {
	return strings.HasPrefix(name, "@") && strings.Contains(name, "/")
}

// teamsToRead are the owner teams whose members tell whether a set is
// approved: those of sets with no owner who approved by name, while
// someone approved at all.
func teamsToRead(sets []OwnerSet, reviewers []github.Reviewer) []string {
	who := approvers(reviewers)
	if len(who) == 0 {
		return nil
	}
	var teams []string
	for _, s := range sets {
		if slices.ContainsFunc(s.Names, func(n string) bool {
			return slices.ContainsFunc(who, func(l string) bool { return ownedBy(n, l) })
		}) {
			continue
		}
		for _, n := range s.Names {
			if isTeam(n) && !slices.ContainsFunc(teams, func(t string) bool { return strings.EqualFold(t, n) }) {
				teams = append(teams, n)
			}
		}
	}
	return teams
}

// decideOwners sets the state of each owner set: approved when one of its
// owners approved, by login or as a member of an owner team; waiting when
// none did; unknown when someone approved who may be an owner dejadiff
// can't see, as a member of a team it could not list. Approvals of people
// outside every set count for none. members are by @org/team, lowercased.
// The sets come waiting first, then unknown, then approved.
func decideOwners(sets []OwnerSet, reviewers []github.Reviewer, members map[string]github.TeamMembers) []OwnerSet {
	who := approvers(reviewers)
	out := make([]OwnerSet, 0, len(sets))
	for _, s := range sets {
		s.ApprovedBy, s.Asked, s.Why = nil, nil, ""
		var why []string
		for _, n := range s.Names {
			m, read := members[strings.ToLower(n)]
			switch {
			case isTeam(n) && read && m.Err != "":
				why = append(why, n+": "+m.Err)
			case !isTeam(n) && strings.Contains(n, "@") && !strings.HasPrefix(n, "@"):
				why = append(why, n+": GitHub doesn't say whose email address it is")
			}
			for _, l := range who {
				if ownedBy(n, l) || isTeam(n) && slices.ContainsFunc(m.Logins, func(x string) bool { return strings.EqualFold(x, l) }) {
					s.ApprovedBy = git.Union(s.ApprovedBy, []string{l})
				}
			}
			for _, r := range reviewers {
				if r.Requested && ownedBy(n, r.Login) {
					s.Asked = git.Union(s.Asked, []string{r.Login})
				}
			}
		}
		switch {
		case len(s.ApprovedBy) > 0:
			s.State = "approved"
		case len(who) > 0 && len(why) > 0:
			s.State, s.Why = "unknown", strings.Join(why, "\n")
		default:
			s.State = "waiting"
		}
		out = append(out, s)
	}
	rank := map[string]int{"waiting": 0, "unknown": 1, "approved": 2}
	slices.SortStableFunc(out, func(a, b OwnerSet) int { return cmp.Compare(rank[a.State], rank[b.State]) })
	return out
}

// ownerApprovals works out the owner sets of the pull request's whole diff,
// from the merge base of its latest revision to its head, after the
// CODEOWNERS file the file grouping reads, and which of them approved. It
// lists the members of only the owner teams that tell, once per call. Nil
// when the pull request has no revision yet or its base no CODEOWNERS.
func ownerApprovals(ctx context.Context, gh *github.GitHub, repo *git.Repo, pr tracker.PR, reviewers []github.Reviewer) *OwnerApprovals {
	i := tracker.LatestBuilt(pr.Revisions)
	if i < 0 {
		return nil
	}
	head := pr.Revisions[i]
	c, err := repo.Codeowners(ctx, pr.OwnersBase())
	if err != nil {
		return &OwnerApprovals{Error: err.Error()}
	}
	if c == nil {
		return nil
	}
	files, err := repo.Changes(ctx, head.Base, head.SHA, git.DiffOptions{})
	if err != nil {
		return &OwnerApprovals{Error: err.Error()}
	}
	c.Mark(files)
	sets := ownerSets(files)
	members := map[string]github.TeamMembers{}
	for _, t := range teamsToRead(sets, reviewers) {
		members[strings.ToLower(t)] = gh.TeamMembers(ctx, t)
	}
	return &OwnerApprovals{Path: c.Path, Sets: decideOwners(sets, reviewers, members)}
}

// markOwners puts on the files of a diff their code owners, after the
// CODEOWNERS file of rev: GitHub reads it from the base branch of the pull
// request, which rev stands for.
func markOwners(ctx context.Context, repo *git.Repo, rev string, d *tracker.DiffResponse) error {
	if rev == "" {
		return nil
	}
	c, err := repo.Codeowners(ctx, rev)
	if err != nil || c == nil {
		return err
	}
	c.Mark(d.Files)
	d.Codeowners = c
	return nil
}
