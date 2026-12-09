package git

import (
	"context"
	"slices"
	"strings"
)

// FileDiffsRequest asks for the patches of some files of a diff, and how to
// render them.
type FileDiffsRequest struct {
	From           string     `json:"from"`
	To             string     `json:"to"`
	Files          []FilePair `json:"files"`
	IgnoreSpace    bool       `json:"ws"`
	IgnoreComments bool       `json:"nocom"` // leave out the changes made only to comments
	Algorithm      string     `json:"algo"`  // one of DiffAlgorithms, "" for myers
	Engine         string     `json:"engine"`
	Split          bool       `json:"split"`
	Width          int        `json:"width"`
	Dark           bool       `json:"dark"`
	Syntax         string     `json:"syntax"` // delta's syntax theme, for the diff theme of the page
}

// FilePair is a file of a diff by its paths on both sides.
type FilePair struct {
	Old string `json:"old"`
	New string `json:"new"`
}

// Patches diffs the asked files the way the file list paired them: a renamed
// pair together, every other path on its own without rename detection (with
// many renames the list may show a deletion and an addition), and a path
// that is a directory on one side without the files under it.
func Patches(ctx context.Context, repo *Repo, req FileDiffsRequest) (string, error) {
	var plain, renamed []string
	for _, f := range req.Files {
		if f.Old == f.New {
			plain = append(plain, f.Old)
		} else {
			renamed = append(renamed, f.Old, f.New)
		}
	}
	trees, err := repo.TreePaths(ctx, req.From, req.To, plain)
	if err != nil {
		return "", err
	}
	plain = slices.DeleteFunc(plain, func(p string) bool { return trees[p] })
	type diffRun struct {
		paths []string
		opts  DiffOptions
	}
	runs := []diffRun{{plain, DiffOptions{NoRenames: true}}, {renamed, DiffOptions{}}}
	for p := range trees {
		runs = append(runs, diffRun{[]string{p}, DiffOptions{NoRenames: true, PathsOnly: true}})
	}
	var text strings.Builder
	for _, run := range runs {
		if len(run.paths) == 0 {
			continue
		}
		run.opts.Context, run.opts.IgnoreSpace, run.opts.IgnoreComments, run.opts.Algorithm = 3, req.IgnoreSpace, req.IgnoreComments, req.Algorithm
		out, err := repo.DiffPaths(ctx, req.From, req.To, run.paths, run.opts)
		if err != nil {
			return "", err
		}
		text.WriteString(out)
	}
	// A pair git finds no rename in is one pairMoved made: it takes one at
	// any likeness, a pair at a time, so as to pair nothing else.
	got := SectionsByPaths(text.String())
	for i := 0; i < len(renamed); i += 2 {
		if _, ok := got[[2]string{renamed[i], renamed[i+1]}]; ok {
			continue
		}
		out, err := repo.DiffPaths(ctx, req.From, req.To, renamed[i:i+2],
			DiffOptions{Context: 3, IgnoreSpace: req.IgnoreSpace, IgnoreComments: req.IgnoreComments, Algorithm: req.Algorithm, AnyRename: true})
		if err != nil {
			return "", err
		}
		text.WriteString(out)
	}
	return text.String(), nil
}

// SectionsByPaths splits a diff into its files, by their old and new path.
func SectionsByPaths(diff string) map[[2]string]string {
	byPaths := map[[2]string]string{}
	for _, section := range DiffSections(diff) {
		oldPath, newPath := SectionPaths(section)
		key := [2]string{oldPath, newPath}
		if prev, ok := byPaths[key]; ok {
			// A type change (file to symlink or submodule) comes as a deletion
			// and then a creation of the same path: keep both halves' hunks.
			if i := strings.Index(section, "\n@@"); i >= 0 {
				section = prev + section[i+1:]
			} else {
				section = prev
			}
		}
		byPaths[key] = section
	}
	return byPaths
}
