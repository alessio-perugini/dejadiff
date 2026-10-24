package main

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

func TestStoreUpdate(t *testing.T) {
	retitle := func(n int, title string) func(*PR) {
		return func(p *PR) { p.PRRef, p.Title = PRRef{Owner: "o", Repo: "r", Number: n}, title }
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
			wantErr: errNotFound,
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
			store.prs["o/r#1"] = PR{PRRef: PRRef{Owner: "o", Repo: "r", Number: 1}, Title: "one"}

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
		prs     []PRRef
		unwatch *RepoRef
		want    string
	}{
		{name: "nothing tracked is an empty list, not null", want: `[]`},
		{
			name: "one entry per repository",
			prs:  []PRRef{{"o", "b", 1}, {"o", "a", 2}, {"o", "a", 3}},
			want: `[{"owner":"o","repo":"a"},{"owner":"o","repo":"b"}]`,
		},
		{
			name:    "unwatched repository drops all its pull requests",
			prs:     []PRRef{{"o", "b", 1}, {"o", "a", 2}, {"o", "a", 3}},
			unwatch: &RepoRef{Owner: "o", Repo: "a"},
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
