package tracker

import (
	"context"
	"maps"
	"slices"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

// viewCarry is a Viewed mark a new head takes over: Path, marked viewed at
// blob From in an earlier revision, gets marked at To, its blob in the head,
// because the pull request's own change to it is the same in both.
type viewCarry struct{ Path, From, To string }

// carriedViews finds the files viewed at a blob the latest revision of revs
// no longer has, whose patch from that revision's merge base is the patch
// they had from the merge base of the latest earlier revision where they
// had a blob marked in viewed. A rebase changes the blob of every file the
// base touched, but when it leaves the author's change to a file as it was,
// the file is as reviewed as before. A push that changes that change, or a
// rebase that conflicted on it, changes the patch too and carries nothing.
//
// It costs one listing of blobs for the head, one more for each earlier
// revision it looks back at, and a diff of the files in question on both
// sides, with nothing to do when no file viewed has a new blob.
func carriedViews(ctx context.Context, repo *git.Repo, revs []Revision, viewed map[string][]string) ([]viewCarry, error) {
	i := LatestBuilt(revs)
	if len(viewed) == 0 || i < 0 || i != len(revs)-1 || revs[i].Base == "" {
		return nil, nil
	}
	head := revs[i]
	blobs, err := repo.Blobs(ctx, head.Base, head.SHA)
	if err != nil {
		return nil, err
	}
	left := map[string]bool{}
	for path, blob := range blobs {
		if len(viewed[path]) > 0 && blob != git.NullBlob && !slices.Contains(viewed[path], blob) {
			left[path] = true
		}
	}
	// The earlier revision each file was viewed in, latest first.
	var earlier []Revision
	from := map[string]map[string]string{} // by revision, path to its blob there
	for j := i - 1; j >= 0 && len(left) > 0; j-- {
		r := revs[j]
		if r.Missing || r.Base == "" {
			continue
		}
		then, err := repo.Blobs(ctx, r.Base, r.SHA)
		if err != nil {
			return nil, err
		}
		for path := range left {
			if blob := then[path]; slices.Contains(viewed[path], blob) {
				if from[r.SHA] == nil {
					earlier = append(earlier, r)
					from[r.SHA] = map[string]string{}
				}
				from[r.SHA][path] = blob
				delete(left, path)
			}
		}
	}
	if len(earlier) == 0 {
		return nil, nil
	}
	var paths []string
	for _, r := range earlier {
		for path := range from[r.SHA] {
			paths = append(paths, path)
		}
	}
	now, err := filePatches(ctx, repo, head.Base, head.SHA, paths)
	if err != nil {
		return nil, err
	}
	var carries []viewCarry
	for _, r := range earlier {
		then, err := filePatches(ctx, repo, r.Base, r.SHA, slices.Collect(maps.Keys(from[r.SHA])))
		if err != nil {
			return nil, err
		}
		for path, blob := range from[r.SHA] {
			if p, ok := now[path]; ok && p == then[path] {
				carries = append(carries, viewCarry{Path: path, From: blob, To: blobs[path]})
			}
		}
	}
	slices.SortFunc(carries, func(a, b viewCarry) int { return strings.Compare(a.Path, b.Path) })
	return carries, nil
}

// filePatches are the patches of the given files, by path, from from to to,
// as git patch-id compares them: without blob ids or line numbers, so that
// the same change on another base is the same patch. A binary file has none:
// git does not say how it changed.
func filePatches(ctx context.Context, repo *git.Repo, from, to string, paths []string) (map[string]string, error) {
	specs := make([]string, len(paths))
	for i, p := range paths {
		specs[i] = git.Path(p)
	}
	diff, err := repo.DiffPaths(ctx, from, to, specs, git.DiffOptions{Context: 3, NoRenames: true})
	if err != nil {
		return nil, err
	}
	patches := map[string]string{}
	for _, section := range git.DiffSections(diff) {
		if git.BinarySection(section) {
			continue
		}
		_, path := git.SectionPaths(section)
		var b strings.Builder
		for line := range strings.SplitSeq(section, "\n") {
			switch {
			case strings.HasPrefix(line, "index "):
				continue
			case strings.HasPrefix(line, "@@"):
				line = "@@"
			}
			b.WriteString(line + "\n")
		}
		patches[git.JSONPath(path)] = b.String()
	}
	return patches, nil
}

// carryViewed marks each file of carries viewed at its new blob while it
// is still marked at the one it was carried from. It changes a copy: the
// store's readers share the map they got.
func (p *PR) carryViewed(carries []viewCarry) {
	if len(carries) == 0 {
		return
	}
	viewed := marks(p.Viewed)
	for _, c := range carries {
		if slices.Contains(viewed[c.Path], c.From) {
			toggle(viewed, c.Path, c.To, true)
		}
	}
	p.Viewed = viewed
}
