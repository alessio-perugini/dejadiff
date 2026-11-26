package main

import (
	"slices"
	"testing"
)

func TestJiraLinks(t *testing.T) {
	tests := []struct {
		name     string
		url      string
		projects string
		texts    []string
		want     []string // the keys linked
		wantErr  bool
	}{
		{name: "title prefix", texts: []string{"PROJ-6065(api): add the thing"}, want: []string{"PROJ-6065"}},
		{name: "branch", texts: []string{"Add the thing", "team/PROJ-1234_short_description"}, want: []string{"PROJ-1234"}},
		{name: "title then branch, once each", texts: []string{"OPS-620 and PROJ-1234: fix", "team/PROJ-1234_fix"}, want: []string{"OPS-620", "PROJ-1234"}},
		{name: "several in one text", texts: []string{"PROJ-1 PROJ-2, [PROJ-3]"}, want: []string{"PROJ-1", "PROJ-2", "PROJ-3"}},
		{name: "description after title and branch", texts: []string{"Fix", "fix-it", "Closes PROJ-7.\nSee also https://x/browse/OPS-9"}, want: []string{"PROJ-7", "OPS-9"}},
		{name: "standards are no tickets", texts: []string{"Read UTF-8 and SHA-256, per RFC-9110 and ISO-8601"}},
		{name: "one letter is no project", texts: []string{"X-1 and A-23"}},
		{name: "lowercase is no key", texts: []string{"team/proj-1234_fix"}},
		{name: "letters or digits around are no key", texts: []string{"xPROJ-1 PROJ-2b 1PROJ-3 ÄPROJ-4"}},
		{name: "project list keeps its projects", projects: "proj, OPS", texts: []string{"PROJ-1 ABC-2 OPS-3"}, want: []string{"PROJ-1", "OPS-3"}},
		{name: "project list takes any it names", projects: "UTF", texts: []string{"UTF-8 PROJ-1"}, want: []string{"UTF-8"}},
		{name: "no URL links nothing", url: "-", texts: []string{"PROJ-1"}},
		{name: "URL without scheme", url: "jira.example.com", wantErr: true},
		{name: "URL of another scheme", url: "javascript:alert(1)", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			base := tt.url
			switch base {
			case "":
				base = "https://jira.example.com/"
			case "-":
				base = ""
			}
			j, err := NewJira(base, tt.projects)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, want one: %v", err, tt.wantErr)
			}
			var got []string
			for _, l := range j.Links(tt.texts...) {
				if l.URL != "https://jira.example.com/browse/"+l.Key {
					t.Errorf("%s links to %s", l.Key, l.URL)
				}
				got = append(got, l.Key)
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
