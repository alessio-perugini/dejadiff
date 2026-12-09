package server

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/github"
)

// TestOwnerApprovals checks which sets of code owners of a pull request
// approved, which GitHub still waits on and which dejadiff can't tell, and
// that it lists the members of only the teams that tell.
func TestOwnerApprovals(t *testing.T) {
	members := map[string]string{
		// carol is in a child team of web, which GitHub lists among its members.
		"web":     `{"data":{"organization":{"team":{"members":{"pageInfo":{"hasNextPage":false},"nodes":[{"login":"alice"},{"login":"Carol"}]}}}}}`,
		"api":     `{"data":{"organization":{"team":{"members":{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"login":"bob"}]}}}}}`,
		"api c1":  `{"data":{"organization":{"team":{"members":{"pageInfo":{"hasNextPage":false},"nodes":[{"login":"dan"}]}}}}}`,
		"hidden":  `{"data":{"organization":{"team":null}}}`,
		"noscope": `{"data":{"organization":null},"errors":[{"type":"INSUFFICIENT_SCOPES","message":"needs read:org"}]}`,
	}
	approved := func(who string) github.Reviewer { return github.Reviewer{Login: who, State: "APPROVED"} }
	tests := []struct {
		name      string
		owners    [][]string
		reviewers []github.Reviewer
		want      []string
		wantReads []string
	}{
		{
			name:      "a user owner approved, no team read",
			owners:    [][]string{{"@acme/web", "@alice"}, {"@alice", "@acme/web"}, nil},
			reviewers: []github.Reviewer{approved("alice")},
			want:      []string{"@acme/web,@alice 2 approved [alice] []"},
		},
		{
			name:      "a member of a child team approved for the team",
			owners:    [][]string{{"@acme/web"}},
			reviewers: []github.Reviewer{approved("carol")},
			want:      []string{"@acme/web 1 approved [carol] []"},
			wantReads: []string{"web"},
		},
		{
			name:      "a member on the second page approved",
			owners:    [][]string{{"@acme/api"}},
			reviewers: []github.Reviewer{approved("dan")},
			want:      []string{"@acme/api 1 approved [dan] []"},
			wantReads: []string{"api", "api c1"},
		},
		{
			name:      "a dismissed approval waits",
			owners:    [][]string{{"@alice"}},
			reviewers: []github.Reviewer{{Login: "alice", State: "DISMISSED"}},
			want:      []string{"@alice 1 waiting [] []"},
		},
		{
			name:      "an approver outside every set counts for none",
			owners:    [][]string{{"@acme/web"}, {"@bob"}, {"@erin"}},
			reviewers: []github.Reviewer{{Login: "bob", Requested: true}, {Login: "acme/web", Team: true, Requested: true}, approved("zed"), approved("erin")},
			want:      []string{"@acme/web 1 waiting [] [acme/web]", "@bob 1 waiting [] [bob]", "@erin 1 approved [erin] []"},
			wantReads: []string{"web"},
		},
		{
			name:      "a secret team or no read:org can't tell once someone approved",
			owners:    [][]string{{"@acme/hidden"}, {"@acme/noscope"}, {"@acme/noscope", "@alice"}, {"ops@acme.com"}},
			reviewers: []github.Reviewer{approved("alice")},
			want: []string{"@acme/hidden 1 unknown [] [] why", "@acme/noscope 1 unknown [] [] why",
				"ops@acme.com 1 unknown [] [] why", "@acme/noscope,@alice 1 approved [alice] []"},
			wantReads: []string{"hidden", "noscope"},
		},
		{
			name:   "nobody approved: every set waits, no team read",
			owners: [][]string{{"@acme/hidden"}},
			want:   []string{"@acme/hidden 1 waiting [] []"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var reads []string
			gh := fakeGitHub(t, func(_ string, vars map[string]any) string {
				k := fmt.Sprint(vars["slug"])
				if c, ok := vars["cursor"].(string); ok {
					k += " " + c
				}
				reads = append(reads, k)
				return members[k]
			})
			var files []git.FileChange
			for _, names := range tt.owners {
				f := git.FileChange{}
				if names != nil {
					f.Owners = &git.Owners{Names: names}
				}
				files = append(files, f)
			}
			sets := ownerSets(files)
			read := map[string]github.TeamMembers{}
			for _, team := range teamsToRead(sets, tt.reviewers) {
				read[strings.ToLower(team)] = gh.TeamMembers(context.Background(), team)
			}
			var got []string
			for _, s := range decideOwners(sets, tt.reviewers, read) {
				line := fmt.Sprintf("%s %d %s %v %v", strings.Join(s.Names, ","), s.Files, s.State, s.ApprovedBy, s.Asked)
				if s.Why != "" {
					line += " why"
				}
				got = append(got, line)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got  %q\nwant %q", got, tt.want)
			}
			if !reflect.DeepEqual(reads, tt.wantReads) {
				t.Errorf("read %q, want %q", reads, tt.wantReads)
			}
		})
	}
}
