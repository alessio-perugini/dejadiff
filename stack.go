package main

import (
	"slices"
)

// A stack is a chain of pull requests each based on the branch of the one
// below it: A into main, B into A's branch, C into B's. Stacking tools push
// every branch above a changed one again, so the top of a stack holds all of
// it, but not always: a member pushed to alone leaves the ones above on its
// older revision until they get stacked on it again.

// stackIndex links the pull requests of a repository that are based on the
// branch of another one.
type stackIndex struct {
	parent   map[int]int   // the pull request each is based on
	children map[int][]int // the pull requests based on each, by number
}

// trunkFanOut is how many open pull requests can be based on one branch of a
// stack: more make it a trunk, like a develop branch with a pull request
// into main open while features land on it.
const trunkFanOut = 5

// newStackIndex links prs by their branches. None is based on a branch of a
// fork, on the default branch, which no feature branch is, or on a trunk. A
// branch that is the head of two pull requests, as a backport does, links to
// neither: their bases differ, and with them where a stack on it would start.
func newStackIndex(prs []PRSummary) stackIndex {
	x := stackIndex{parent: map[int]int{}, children: map[int][]int{}}
	heads := map[string][]int{}
	for _, p := range prs {
		if !p.CrossRepo && !p.DefaultHead {
			heads[p.HeadRef] = append(heads[p.HeadRef], p.Number)
		}
	}
	for _, p := range prs {
		if below := heads[p.BaseRef]; len(below) == 1 && below[0] != p.Number {
			x.parent[p.Number] = below[0]
			x.children[below[0]] = append(x.children[below[0]], p.Number)
		}
	}
	for n, c := range x.children {
		if len(c) > trunkFanOut {
			for _, child := range c {
				delete(x.parent, child)
			}
			delete(x.children, n)
		}
		slices.Sort(c)
	}
	return x
}

// stack lists the pull requests stacked with number: those below it, bottom
// first, then it, then those above it, depth first. Pull requests stacked on
// one below it but not on it are left out. Branches based on each other in
// a circle end the walk where it would come round.
func (x stackIndex) stack(number int) []int {
	seen := map[int]bool{number: true}
	var below []int
	for p, ok := x.parent[number]; ok && !seen[p]; p, ok = x.parent[p] {
		seen[p] = true
		below = append(below, p)
	}
	slices.Reverse(below)
	members := append(below, number)
	var above func(int)
	above = func(n int) {
		for _, c := range x.children[n] {
			if !seen[c] {
				seen[c] = true
				members = append(members, c)
				above(c)
			}
		}
	}
	above(number)
	return members
}
