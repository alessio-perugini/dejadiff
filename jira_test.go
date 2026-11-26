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
		{name: "title prefix", texts: []string{"META-6065(sign-it): add the thing"}, want: []string{"META-6065"}},
		{name: "branch", texts: []string{"Add the thing", "sign-it/META-1234_short_description"}, want: []string{"META-1234"}},
		{name: "title then branch, once each", texts: []string{"FIMP-620 and META-1234: fix", "sign-it/META-1234_fix"}, want: []string{"FIMP-620", "META-1234"}},
		{name: "several in one text", texts: []string{"META-1 META-2, [META-3]"}, want: []string{"META-1", "META-2", "META-3"}},
		{name: "description after title and branch", texts: []string{"Fix", "fix-it", "Closes META-7.\nSee also https://x/browse/FIMP-9"}, want: []string{"META-7", "FIMP-9"}},
		{name: "standards are no tickets", texts: []string{"Read UTF-8 and SHA-256, per RFC-9110 and ISO-8601"}},
		{name: "one letter is no project", texts: []string{"X-1 and A-23"}},
		{name: "lowercase is no key", texts: []string{"sign-it/meta-1234_fix"}},
		{name: "letters or digits around are no key", texts: []string{"xMETA-1 META-2b 1META-3 ÄMETA-4"}},
		{name: "project list keeps its projects", projects: "meta, FIMP", texts: []string{"META-1 ABC-2 FIMP-3"}, want: []string{"META-1", "FIMP-3"}},
		{name: "project list takes any it names", projects: "UTF", texts: []string{"UTF-8 META-1"}, want: []string{"UTF-8"}},
		{name: "no URL links nothing", url: "-", texts: []string{"META-1"}},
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
