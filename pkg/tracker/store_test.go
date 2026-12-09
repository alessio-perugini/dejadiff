package tracker

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
)

func TestStoreUpdate(t *testing.T) {
	retitle := func(n int, title string) func(*PR) {
		return func(p *PR) { p.PRRef, p.Title = github.PRRef{Owner: "o", Repo: "r", Number: n}, title }
	}
	tests := []struct {
		name    string
		change  func(s *Store) error
		wantErr error
		// wantTitles is what a fresh load of the file finds; nil means nothing was written.
		wantTitles map[string]string
	}{
		{
			name: "update of an untracked pull request writes nothing",
			change: func(s *Store) error {
				_, err := s.Update("o/r#2", retitle(2, "two"))
				return err
			},
			wantErr: ErrNotFound,
		},
		{
			name: "upsert tracks a new pull request",
			change: func(s *Store) error {
				_, err := s.Upsert("o/r#2", retitle(2, "two"))
				return err
			},
			wantTitles: map[string]string{"o/r#1": "one", "o/r#2": "two"},
		},
		{
			name: "upsert all changes tracked and new pull requests together",
			change: func(s *Store) error {
				prs, err := s.UpsertAll(map[string]func(*PR){"o/r#1": retitle(1, "ONE"), "o/r#2": retitle(2, "two")})
				if len(prs) != 2 || prs["o/r#1"].Title != "ONE" || prs["o/r#2"].Title != "two" {
					t.Errorf("returned %v", prs)
				}
				return err
			},
			wantTitles: map[string]string{"o/r#1": "ONE", "o/r#2": "two"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			// Tracked without writing the file, to see whether the change writes it.
			store.prs["o/r#1"] = PR{PRRef: github.PRRef{Owner: "o", Repo: "r", Number: 1}, Title: "one"}

			if err := tt.change(store); !errors.Is(err, tt.wantErr) {
				t.Fatalf("err = %v, want %v", err, tt.wantErr)
			}

			loaded, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]string
			for key, pr := range loaded.prs {
				if got == nil {
					got = map[string]string{}
				}
				got[key] = pr.Title
			}
			if !reflect.DeepEqual(got, tt.wantTitles) {
				t.Errorf("stored %v, want %v", got, tt.wantTitles)
			}
		})
	}
}

func TestStoreRepos(t *testing.T) {
	tests := []struct {
		name    string
		prs     []github.PRRef
		unwatch *github.RepoRef
		want    string
	}{
		{name: "nothing tracked is an empty list, not null", want: `[]`},
		{
			name: "one entry per repository",
			prs:  []github.PRRef{{Owner: "o", Repo: "b", Number: 1}, {Owner: "o", Repo: "a", Number: 2}, {Owner: "o", Repo: "a", Number: 3}},
			want: `[{"owner":"o","repo":"a"},{"owner":"o","repo":"b"}]`,
		},
		{
			name:    "unwatched repository drops all its pull requests",
			prs:     []github.PRRef{{Owner: "o", Repo: "b", Number: 1}, {Owner: "o", Repo: "a", Number: 2}, {Owner: "o", Repo: "a", Number: 3}},
			unwatch: &github.RepoRef{Owner: "o", Repo: "a"},
			want:    `[{"owner":"o","repo":"b"}]`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			for _, ref := range tt.prs {
				if _, err := store.Upsert(ref.Key(), func(p *PR) { p.PRRef = ref }); err != nil {
					t.Fatal(err)
				}
			}
			if tt.unwatch != nil {
				if err := store.DeleteRepo(*tt.unwatch); err != nil {
					t.Fatal(err)
				}
			}
			got, err := json.Marshal(store.Repos())
			if err != nil {
				t.Fatal(err)
			}
			if string(got) != tt.want {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}

func TestStoreFileFilters(t *testing.T) {
	repo := github.RepoRef{Owner: "o", Repo: "r"}
	noTests := []SavedFilter{{Name: "No tests", Query: "!*_test.go", Default: true}}
	goFiles := []SavedFilter{{Name: "Go", Query: "*.go"}}
	goDefault := []SavedFilter{{Name: "Go", Query: "*.go", Default: true}}
	tests := []struct {
		name   string
		change func(s *Store) error
		// want is file-filters.json as written, without its spaces; "" when
		// nothing was written.
		want string
	}{
		{name: "nothing saved writes nothing", change: func(*Store) error { return nil }},
		{
			name: "the global ones and a repository's, apart",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(repo, noTests), s.SaveFileFilters(github.RepoRef{}, goFiles))
			},
			want: `{"global":[{"name":"Go","query":"*.go"}],"repos":{"o/r":[{"name":"No tests","query":"!*_test.go","default":true}]}}`,
		},
		{
			name: "a repository emptied leaves the file",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(repo, noTests), s.SaveFileFilters(github.RepoRef{}, goFiles), s.SaveFileFilters(repo, nil))
			},
			want: `{"global":[{"name":"Go","query":"*.go"}]}`,
		},
		{
			name: "the global ones emptied",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(github.RepoRef{}, goFiles), s.SaveFileFilters(repo, noTests), s.SaveFileFilters(github.RepoRef{}, []SavedFilter{}))
			},
			want: `{"repos":{"o/r":[{"name":"No tests","query":"!*_test.go","default":true}]}}`,
		},
		{
			name: "a global default kept off in a repository",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(github.RepoRef{}, goDefault), s.SaveFileFiltersOff(map[string][]string{"o/r": {"go"}, "o/s": {"Docs"}}))
			},
			want: `{"global":[{"name":"Go","query":"*.go","default":true}],"off":{"o/r":["go"]}}`,
		},
		{
			name: "a global filter that is no default is not kept off",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(github.RepoRef{}, goFiles), s.SaveFileFiltersOff(map[string][]string{"o/r": {"Go"}}))
			},
			want: `{"global":[{"name":"Go","query":"*.go"}]}`,
		},
		{
			name: "a global default made none forgets what was kept off",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(github.RepoRef{}, goDefault), s.SaveFileFiltersOff(map[string][]string{"o/r": {"Go"}}), s.SaveFileFilters(github.RepoRef{}, goFiles))
			},
			want: `{"global":[{"name":"Go","query":"*.go"}]}`,
		},
		{
			name: "the global ones emptied forget what was kept off",
			change: func(s *Store) error {
				return errors.Join(s.SaveFileFilters(github.RepoRef{}, goDefault), s.SaveFileFiltersOff(map[string][]string{"o/r": {"Go"}}), s.SaveFileFilters(github.RepoRef{}, nil))
			},
			want: `{}`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			store, err := LoadStore(filepath.Join(dir, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if err := tt.change(store); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(filepath.Join(dir, "file-filters.json"))
			if errors.Is(err, fs.ErrNotExist) {
				data = nil
			} else if err != nil {
				t.Fatal(err)
			}
			var got bytes.Buffer
			if len(data) > 0 {
				if err := json.Compact(&got, data); err != nil {
					t.Fatal(err)
				}
			}
			if got.String() != tt.want {
				t.Errorf("wrote %s, want %s", got.String(), tt.want)
			}
			// A fresh load finds what was saved.
			loaded, err := LoadStore(filepath.Join(dir, "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(loaded.FileFilters(repo), store.FileFilters(repo)) || !reflect.DeepEqual(loaded.FileFilters(github.RepoRef{}), store.FileFilters(github.RepoRef{})) {
				t.Errorf("loaded %v and %v, saved %v and %v", loaded.FileFilters(repo), loaded.FileFilters(github.RepoRef{}), store.FileFilters(repo), store.FileFilters(github.RepoRef{}))
			}
			if !reflect.DeepEqual(loaded.FileFiltersOff(), store.FileFiltersOff()) {
				t.Errorf("loaded %v kept off, saved %v", loaded.FileFiltersOff(), store.FileFiltersOff())
			}
		})
	}
}

// A file-filters.json written before a repository could keep a global
// default off loads as it was, with none kept off.
func TestStoreFileFiltersBeforeOff(t *testing.T) {
	dir := t.TempDir()
	old := `{"global":[{"name":"Go","query":"*.go","default":true}],"repos":{"o/r":[{"name":"No tests","query":"!*_test.go","default":true}]}}`
	if err := os.WriteFile(filepath.Join(dir, "file-filters.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := LoadStore(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := store.FileFilters(github.RepoRef{}), []SavedFilter{{Name: "Go", Query: "*.go", Default: true}}; !reflect.DeepEqual(got, want) {
		t.Errorf("global %v, want %v", got, want)
	}
	if got, want := store.FileFilters(github.RepoRef{Owner: "o", Repo: "r"}), []SavedFilter{{Name: "No tests", Query: "!*_test.go", Default: true}}; !reflect.DeepEqual(got, want) {
		t.Errorf("o/r %v, want %v", got, want)
	}
	if got := store.FileFiltersOff(); len(got) != 0 {
		t.Errorf("kept off %v, want none", got)
	}
}
