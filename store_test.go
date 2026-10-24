package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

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
