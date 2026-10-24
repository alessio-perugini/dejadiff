package main

import (
	"context"
	"fmt"
	"log"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Revision kinds: how the branch got to a revision from the one before it.
const (
	KindInitial   = "initial"
	KindPush      = "push"       // new commits on top of the previous revision
	KindForcePush = "force-push" // history rewritten: rebase, amend, squash...
)

var (
	prRefRe = regexp.MustCompile(`^(?:(?:https?://)?github\.com/)?([\w.-]+)/([\w.-]+)(?:/pulls?/|#)(\d+)(?:[/?#].*)?$`)
	nameRe  = regexp.MustCompile(`^[\w.-]+$`)
)

// PRRef identifies a pull request.
type PRRef struct {
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
}

func (r PRRef) Key() string { return fmt.Sprintf("%s/%s#%d", r.Owner, r.Repo, r.Number) }

func (r PRRef) valid() bool { return r.Number > 0 && validName(r.Owner) && validName(r.Repo) }

// validName also keeps owner and repo names usable as path segments of the mirror directory.
func validName(s string) bool { return nameRe.MatchString(s) && s != "." && s != ".." }

// ParsePRRef accepts a GitHub pull request URL or the owner/repo#123 shorthand.
func ParsePRRef(s string) (PRRef, error) {
	m := prRefRe.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return PRRef{}, fmt.Errorf("%q is not a pull request (expected https://github.com/owner/repo/pull/123 or owner/repo#123)", s)
	}
	n, _ := strconv.Atoi(m[3])
	ref := PRRef{Owner: m[1], Repo: m[2], Number: n}
	if !ref.valid() {
		return PRRef{}, fmt.Errorf("%q is not a valid pull request", s)
	}
	return ref, nil
}

// PR is a tracked pull request with every revision its branch went through.
type PR struct {
	PRRef
	Title     string     `json:"title"`
	URL       string     `json:"url"`
	State     string     `json:"state"`
	Draft     bool       `json:"draft"`
	Author    string     `json:"author"`
	BaseRef   string     `json:"baseRef"`
	HeadRef   string     `json:"headRef"`
	Revisions []Revision `json:"revisions"`
	Reviewed  string     `json:"reviewed,omitempty"` // head SHA the user last marked as reviewed
	SyncedAt  time.Time  `json:"syncedAt"`
	SyncError string     `json:"syncError,omitempty"`
}

// Revision is one state of the pull request branch, like a Reviewable revision.
type Revision struct {
	N       int       `json:"n"`
	SHA     string    `json:"sha"`
	Base    string    `json:"base,omitempty"` // merge base with the base branch
	Kind    string    `json:"kind"`
	Actor   string    `json:"actor,omitempty"`
	At      time.Time `json:"at"`
	Rebased bool      `json:"rebased,omitempty"` // base differs from the previous revision's
	Missing bool      `json:"missing,omitempty"` // GitHub no longer has the commit
	Commits []Commit  `json:"commits"`
	Stat
}

func (p PR) revision(arg string) (Revision, error) {
	n, err := strconv.Atoi(arg)
	if err != nil {
		return Revision{}, fmt.Errorf("invalid revision %q", arg)
	}
	for _, r := range p.Revisions {
		if r.N != n {
			continue
		}
		if r.Missing {
			return Revision{}, fmt.Errorf("r%d is no longer available on GitHub", n)
		}
		return r, nil
	}
	return Revision{}, fmt.Errorf("r%d does not exist", n)
}

func (p PR) hasRevision(sha string) bool {
	for _, r := range p.Revisions {
		if r.SHA == sha && !r.Missing {
			return true
		}
	}
	return false
}

func (p PR) hasCommit(sha string) bool {
	for _, r := range p.Revisions {
		for _, c := range r.Commits {
			if c.SHA == sha {
				return true
			}
		}
	}
	return false
}

// Tracker syncs pull requests from GitHub into the store and the git mirrors.
type Tracker struct {
	gh       *GitHub
	store    *Store
	reposDir string
	gitEnv   []string
	syncMu   sync.Mutex // one sync at a time keeps concurrent fetches off the same mirror
}

func NewTracker(gh *GitHub, store *Store, reposDir string, gitEnv []string) *Tracker {
	return &Tracker{gh: gh, store: store, reposDir: reposDir, gitEnv: gitEnv}
}

func (t *Tracker) Repo(ctx context.Context, ref PRRef) (*Repo, error) {
	dir := filepath.Join(t.reposDir, ref.Owner, ref.Repo+".git")
	return OpenRepo(ctx, dir, fmt.Sprintf("https://github.com/%s/%s.git", ref.Owner, ref.Repo), t.gitEnv)
}

// Sync refreshes a pull request, starting to track it if needed.
func (t *Tracker) Sync(ctx context.Context, ref PRRef) (PR, error) {
	t.syncMu.Lock()
	defer t.syncMu.Unlock()
	pr, err := t.sync(ctx, ref)
	if err != nil {
		_, _ = t.store.Update(ref.Key(), func(p *PR) { p.SyncError = err.Error() })
		return PR{}, err
	}
	return pr, nil
}

func (t *Tracker) sync(ctx context.Context, ref PRRef) (PR, error) {
	info, err := t.gh.PullRequest(ctx, ref)
	if err != nil {
		return PR{}, err
	}
	repo, err := t.Repo(ctx, ref)
	if err != nil {
		return PR{}, err
	}
	if err := repo.Fetch(ctx, info.BaseOID, info.HeadOID); err != nil {
		return PR{}, err
	}
	seeds := headSequence(info.ForcePushes, info.HeadOID)
	shas := append([]string{info.BaseOID}, info.BaseTips...)
	for _, s := range seeds {
		shas = append(shas, s.SHA)
	}
	missing := repo.FetchAvailable(ctx, shas)
	var pinned []string
	for _, sha := range shas {
		if !missing[sha] {
			pinned = append(pinned, sha)
		}
	}
	if err := repo.Pin(ctx, ref.Number, pinned); err != nil {
		return PR{}, err
	}
	bases := []string{info.BaseOID}
	for _, sha := range info.BaseTips {
		if !missing[sha] {
			bases = append(bases, sha)
		}
	}
	revs, err := buildRevisions(ctx, repo, bases, seeds, missing)
	if err != nil {
		return PR{}, err
	}
	fresh := PR{
		PRRef: ref, Title: info.Title, URL: info.URL, State: info.State, Draft: info.Draft, Author: info.Author,
		BaseRef: info.BaseRef, HeadRef: info.HeadRef, Revisions: revs, SyncedAt: time.Now(),
	}
	return t.store.Upsert(ref.Key(), func(p *PR) {
		fresh.Reviewed = p.Reviewed
		*p = fresh
	})
}

// Poll re-syncs the open pull requests on a timer, so commits overwritten by a
// force push get pinned locally before GitHub garbage collects them.
func (t *Tracker) Poll(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		for _, pr := range t.store.List() {
			if pr.State != "" && pr.State != "OPEN" {
				continue
			}
			if _, err := t.Sync(ctx, pr.PRRef); err != nil && ctx.Err() == nil {
				log.Printf("sync %s: %v", pr.Key(), err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// revSeed is a head the branch pointed to. Push is set when a force push
// produced it.
type revSeed struct {
	SHA  string
	Push *ForcePush
}

// headSequence turns the force pushes into the ordered list of heads the
// branch went through. Between a force push and the next one the author may
// have pushed new commits normally: then the next force push starts from a
// different head, which becomes a revision of its own.
func headSequence(pushes []ForcePush, head string) []revSeed {
	var seq []revSeed
	add := func(sha string, p *ForcePush) {
		if sha == "" || (len(seq) > 0 && seq[len(seq)-1].SHA == sha) {
			return
		}
		seq = append(seq, revSeed{SHA: sha, Push: p})
	}
	for i := range pushes {
		add(pushes[i].Before, nil)
		add(pushes[i].After, &pushes[i])
	}
	add(head, nil)
	return seq
}

// buildRevisions describes each head. bases holds the current base tip first,
// then earlier tips of the base branch.
func buildRevisions(ctx context.Context, repo *Repo, bases []string, seeds []revSeed, missing map[string]bool) ([]Revision, error) {
	revs := make([]Revision, 0, len(seeds))
	prev := -1 // index of the last available revision
	for i, s := range seeds {
		rev := Revision{N: i + 1, SHA: s.SHA, Kind: KindPush}
		switch {
		case s.Push != nil:
			rev.Kind, rev.Actor, rev.At = KindForcePush, s.Push.Actor, s.Push.At
		case i == 0:
			rev.Kind = KindInitial
		}
		if missing[s.SHA] {
			rev.Missing = true
			revs = append(revs, rev)
			continue
		}
		base, err := forkPoint(ctx, repo, s.SHA, bases)
		if err != nil {
			return nil, err
		}
		rev.Base = base
		if rev.Commits, err = repo.Log(ctx, base, s.SHA); err != nil {
			return nil, err
		}
		if rev.Stat, err = repo.ShortStat(ctx, base, s.SHA); err != nil {
			return nil, err
		}
		if prev >= 0 {
			rev.Rebased = revs[prev].Base != base
			if rev.Kind == KindPush {
				ff, err := repo.IsAncestor(ctx, revs[prev].SHA, s.SHA)
				if err != nil {
					return nil, err
				}
				if !ff {
					rev.Kind = KindForcePush
				}
			}
		}
		if rev.At.IsZero() && len(rev.Commits) > 0 {
			rev.At = rev.Commits[len(rev.Commits)-1].Committed
		}
		revs = append(revs, rev)
		prev = len(revs) - 1
	}
	return revs, nil
}

// forkPoint finds where a revision left the base branch. A revision of a
// stacked pull request may have forked from a version of the base branch that
// was force pushed away since: the merge base with any of the known base tips
// finds it, where the current tip alone would reach back to the fork from the
// base's own base and count the parent pull request's commits as this one's.
func forkPoint(ctx context.Context, repo *Repo, sha string, bases []string) (string, error) {
	mb, err := repo.MergeBase(ctx, sha, bases...)
	if err != nil || mb != sha || len(bases) == 1 {
		return mb, err
	}
	// An old base tip contains the revision itself; trust the current tip only.
	return repo.MergeBase(ctx, sha, bases[0])
}
