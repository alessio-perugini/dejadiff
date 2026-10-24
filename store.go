package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

var errNotFound = errors.New("pull request is not tracked")

// Store keeps the tracked pull requests in a JSON file.
type Store struct {
	path string
	mu   sync.Mutex
	prs  map[string]PR
}

func LoadStore(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, err
	}
	s := &Store{path: path, prs: map[string]PR{}}
	data, err := os.ReadFile(path) // #nosec G304 -- the path comes from the -data flag.
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var prs []PR
	if err := json.Unmarshal(data, &prs); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	for _, pr := range prs {
		s.prs[pr.Key()] = pr
	}
	return s, nil
}

// List returns the tracked pull requests, newest first within each repository.
func (s *Store) List() []PR {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.list()
}

func (s *Store) list() []PR {
	prs := make([]PR, 0, len(s.prs))
	for _, pr := range s.prs {
		prs = append(prs, pr)
	}
	slices.SortFunc(prs, func(a, b PR) int {
		return cmp.Or(
			strings.Compare(a.Owner, b.Owner),
			strings.Compare(a.Repo, b.Repo),
			cmp.Compare(b.Number, a.Number),
		)
	})
	return prs
}

// Repos lists the repositories with tracked pull requests: the ones dejadiff
// keeps current and lists the open pull requests of.
func (s *Store) Repos() []RepoRef {
	s.mu.Lock()
	defer s.mu.Unlock()
	repos := []RepoRef{}
	for _, pr := range s.list() {
		r := RepoRef{Owner: pr.Owner, Repo: pr.Repo}
		if !slices.Contains(repos, r) {
			repos = append(repos, r)
		}
	}
	return repos
}

func (s *Store) Get(key string) (PR, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	pr, ok := s.prs[key]
	return pr, ok
}

// Update changes a tracked pull request and persists the store.
func (s *Store) Update(key string, fn func(*PR)) (PR, error) {
	prs, err := s.update(map[string]func(*PR){key: fn}, false)
	if pr, ok := prs[key]; ok || err != nil {
		return pr, err
	}
	return PR{}, errNotFound
}

// Upsert is Update starting from a zero PR when key is not tracked yet.
func (s *Store) Upsert(key string, fn func(*PR)) (PR, error) {
	prs, err := s.UpsertAll(map[string]func(*PR){key: fn})
	return prs[key], err
}

// UpdateAll changes several tracked pull requests, leaving out the keys not
// tracked, and persists the store once. It returns them by key.
func (s *Store) UpdateAll(fns map[string]func(*PR)) (map[string]PR, error) {
	return s.update(fns, false)
}

// UpsertAll changes several pull requests, starting from a zero PR for a key
// not tracked yet, and persists the store once. It returns them by key.
func (s *Store) UpsertAll(fns map[string]func(*PR)) (map[string]PR, error) {
	return s.update(fns, true)
}

func (s *Store) update(fns map[string]func(*PR), create bool) (map[string]PR, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := map[string]PR{}
	for key, fn := range fns {
		pr, ok := s.prs[key]
		if !ok && !create {
			continue
		}
		fn(&pr)
		s.prs[key] = pr
		changed[key] = pr
	}
	if len(changed) == 0 {
		return changed, nil
	}
	return changed, s.save()
}

// DeleteRepo stops tracking every pull request of a repository.
func (s *Store) DeleteRepo(r RepoRef) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	maps.DeleteFunc(s.prs, func(_ string, pr PR) bool { return pr.Owner == r.Owner && pr.Repo == r.Repo })
	return s.save()
}

func (s *Store) Delete(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.prs, key)
	return s.save()
}

func (s *Store) save() error {
	data, err := json.MarshalIndent(s.list(), "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}
