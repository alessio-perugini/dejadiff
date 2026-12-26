package tracker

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

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

var ErrNotFound = errors.New("pull request is not tracked")

// Store keeps the tracked pull requests in a JSON file, and the saved filters,
// the saved file filters and the local clone of each repository in others
// next to it.
type Store struct {
	path            string
	filtersPath     string // filters.json, next to path
	fileFiltersPath string // file-filters.json, next to path
	clonesPath      string // clones.json, next to path
	mu              sync.Mutex
	prs             map[string]PR
	filters         map[string][]SavedFilter // by owner/repo
	fileFilters     FileFilters
	clones          map[string]string // the work tree of the user's own clone, by owner/repo
}

// SavedFilter is a combination of filters of a repository's open pull
// request list that the user named: Query is the list's query as the page
// writes it, without the page. The Default one applies when the repository
// is opened. A saved file filter is one too, whose Query is a text of the
// file tree's filter box; every Default one of them turns on when a diff
// opens.
type SavedFilter struct {
	Name    string `json:"name"`
	Query   string `json:"query"`
	Default bool   `json:"default,omitempty"`
}

// FileFilters are the saved file filters, as file-filters.json holds them:
// the ones for every repository, each repository's own, by owner/repo, and
// the global defaults each repository keeps off, by the names of global
// defaults. A file saved before Off existed loads without it.
type FileFilters struct {
	Global []SavedFilter            `json:"global,omitempty"`
	Repos  map[string][]SavedFilter `json:"repos,omitempty"`
	Off    map[string][]string      `json:"off,omitempty"`
}

func LoadStore(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, err
	}
	s := &Store{
		path:            path,
		filtersPath:     filepath.Join(filepath.Dir(path), "filters.json"),
		fileFiltersPath: filepath.Join(filepath.Dir(path), "file-filters.json"),
		clonesPath:      filepath.Join(filepath.Dir(path), "clones.json"),
		prs:             map[string]PR{},
		filters:         map[string][]SavedFilter{},
		clones:          map[string]string{},
	}
	var prs []PR
	if err := readJSONFile(path, &prs); err != nil {
		return nil, err
	}
	for _, pr := range prs {
		s.prs[pr.Key()] = pr
	}
	if err := readJSONFile(s.filtersPath, &s.filters); err != nil {
		return nil, err
	}
	if err := readJSONFile(s.fileFiltersPath, &s.fileFilters); err != nil {
		return nil, err
	}
	if err := readJSONFile(s.clonesPath, &s.clones); err != nil {
		return nil, err
	}
	return s, nil
}

// ReadFile reads the JSON file name next to the store's own into v, which
// stays as it is when there is none, and WriteFile writes it, whole.
func (s *Store) ReadFile(name string, v any) error {
	return readJSONFile(filepath.Join(filepath.Dir(s.path), name), v)
}

func (s *Store) WriteFile(name string, v any) error {
	return writeJSONFile(filepath.Join(filepath.Dir(s.path), name), v)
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
func (s *Store) Repos() []github.RepoRef {
	s.mu.Lock()
	defer s.mu.Unlock()
	repos := []github.RepoRef{}
	for _, pr := range s.list() {
		r := github.RepoRef{Owner: pr.Owner, Repo: pr.Repo}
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
	return PR{}, ErrNotFound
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
func (s *Store) DeleteRepo(r github.RepoRef) error {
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

// SavedFilters returns the saved filters of a repository, in the order saved.
func (s *Store) SavedFilters(r github.RepoRef) []SavedFilter {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]SavedFilter{}, s.filters[r.Owner+"/"+r.Repo]...)
}

// SaveFilters replaces the saved filters of a repository and persists them.
func (s *Store) SaveFilters(r github.RepoRef, saved []SavedFilter) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if key := r.Owner + "/" + r.Repo; len(saved) == 0 {
		delete(s.filters, key)
	} else {
		s.filters[key] = saved
	}
	return writeJSONFile(s.filtersPath, s.filters)
}

// FileFilters returns the saved file filters of a repository, or the ones
// for every repository when r is the zero RepoRef, in the order saved.
func (s *Store) FileFilters(r github.RepoRef) []SavedFilter {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r == (github.RepoRef{}) {
		return append([]SavedFilter{}, s.fileFilters.Global...)
	}
	return append([]SavedFilter{}, s.fileFilters.Repos[r.Owner+"/"+r.Repo]...)
}

// SaveFileFilters replaces the saved file filters of a repository, or the
// ones for every repository when r is the zero RepoRef, and persists them.
// The global ones replaced, a name a repository keeps off that no longer
// names a default of them is forgotten: a filter made a default again,
// from any repository, turns on in every one.
func (s *Store) SaveFileFilters(r github.RepoRef, saved []SavedFilter) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch key := r.Owner + "/" + r.Repo; {
	case r == (github.RepoRef{}):
		s.fileFilters.Global = saved
		s.fileFilters.Off = defaultsOnly(s.fileFilters.Off, saved)
	case len(saved) == 0:
		delete(s.fileFilters.Repos, key)
	default:
		if s.fileFilters.Repos == nil {
			s.fileFilters.Repos = map[string][]SavedFilter{}
		}
		s.fileFilters.Repos[key] = saved
	}
	return writeJSONFile(s.fileFiltersPath, s.fileFilters)
}

// FileFiltersOff returns the global default file filters each repository
// keeps off, by owner/repo, as names of global filters.
func (s *Store) FileFiltersOff() map[string][]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	off := map[string][]string{}
	for key, names := range s.fileFilters.Off {
		off[key] = slices.Clone(names)
	}
	return off
}

// SaveFileFiltersOff replaces the global default file filters each
// repository keeps off, by owner/repo, and persists them. A name of no
// global default, case aside, is left out, and so is a repository left with
// none.
func (s *Store) SaveFileFiltersOff(off map[string][]string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fileFilters.Off = defaultsOnly(off, s.fileFilters.Global)
	return writeJSONFile(s.fileFiltersPath, s.fileFilters)
}

// defaultsOnly is off with only the names of the global defaults, case
// aside, and without the repositories left with none; nil when none is
// left. A filter that is no default has nothing to keep off.
func defaultsOnly(off map[string][]string, global []SavedFilter) map[string][]string {
	kept := map[string][]string{}
	for key, names := range off {
		names = slices.DeleteFunc(slices.Clone(names), func(name string) bool {
			return !slices.ContainsFunc(global, func(f SavedFilter) bool { return f.Default && strings.EqualFold(f.Name, name) })
		})
		if len(names) > 0 {
			kept[key] = names
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return kept
}

// Clone returns the path of the user's clone of a repository, "" when unset.
func (s *Store) Clone(r github.RepoRef) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.clones[r.Owner+"/"+r.Repo]
}

// SetClone sets the path of the user's clone of a repository, or forgets it
// when path is "", and persists the clones.
func (s *Store) SetClone(r github.RepoRef, path string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if key := r.Owner + "/" + r.Repo; path == "" {
		delete(s.clones, key)
	} else {
		s.clones[key] = path
	}
	return writeJSONFile(s.clonesPath, s.clones)
}

func (s *Store) save() error {
	return writeJSONFile(s.path, s.list())
}

// readJSONFile reads v from a JSON file, leaving it as it is when there is no
// file yet.
func readJSONFile(path string, v any) error {
	data, err := os.ReadFile(path) // #nosec G304 -- the path comes from the -data flag.
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, v); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	return nil
}

// writeJSONFile writes v to a JSON file whole: a crash midway leaves the old one.
func writeJSONFile(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
