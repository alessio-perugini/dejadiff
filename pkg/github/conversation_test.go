package github

import (
	"context"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestConversation(t *testing.T) {
	at := func(h int) time.Time { return time.Date(2026, 11, 2, h, 0, 0, 0, time.UTC) }
	comment := func(who, typ string, h int) string {
		return `{"author":{"login":"` + who + `","__typename":"` + typ + `"},"bodyHTML":"<p>hi</p>","createdAt":"` + at(h).Format(time.RFC3339) + `","url":"c/` + who + `"}`
	}
	review := func(who, state, body string, h int) string {
		return `{"author":{"login":"` + who + `","__typename":"User"},"state":"` + state + `","bodyHTML":"` + body + `","submittedAt":"` +
			at(h).Format(time.RFC3339) + `","url":"r/` + who + `","commit":{"oid":"c1"}}`
	}
	pr := func(comments, reviews []string, commentCount, reviewCount int) string {
		return `{"data":{"repository":{"pullRequest":{"body":"Why","bodyHTML":"<p>Why</p>","createdAt":"` + at(1).Format(time.RFC3339) + `","author":{"login":"ana"},` +
			`"comments":{"totalCount":` + strconv.Itoa(commentCount) + `,"nodes":[` + strings.Join(comments, ",") + `]},` +
			`"reviews":{"totalCount":` + strconv.Itoa(reviewCount) + `,"nodes":[` + strings.Join(reviews, ",") + `]}}}}}`
	}
	tests := []struct {
		name       string
		answer     string
		wantEvents []Event
		wantMore   int
		wantErr    bool
	}{
		{
			name: "comments and reviews come oldest first, an app's comment marked",
			answer: pr([]string{comment("bob", "User", 5), comment("ci", "Bot", 2)},
				[]string{review("carol", "APPROVED", "", 4), review("dave", "CHANGES_REQUESTED", "<p>no</p>", 3)}, 2, 2),
			wantEvents: []Event{
				{Kind: "comment", Author: "ci", Bot: true, BodyHTML: "<p>hi</p>", At: at(2), URL: "c/ci"},
				{Kind: "review", Author: "dave", State: "CHANGES_REQUESTED", BodyHTML: "<p>no</p>", Commit: "c1", At: at(3), URL: "r/dave"},
				{Kind: "review", Author: "carol", State: "APPROVED", Commit: "c1", At: at(4), URL: "r/carol"},
				{Kind: "comment", Author: "bob", BodyHTML: "<p>hi</p>", At: at(5), URL: "c/bob"},
			},
		},
		{
			name:       "a review that only commented on lines, or is pending, is left out",
			answer:     pr(nil, []string{review("bob", "COMMENTED", "", 2), review("eve", "PENDING", "<p>draft</p>", 3), review("fay", "COMMENTED", "<p>ok</p>", 4)}, 0, 3),
			wantEvents: []Event{{Kind: "review", Author: "fay", State: "COMMENTED", BodyHTML: "<p>ok</p>", Commit: "c1", At: at(4), URL: "r/fay"}},
		},
		{
			name:       "what is older than the latest hundred is counted",
			answer:     pr([]string{comment("bob", "User", 2)}, nil, 130, 5),
			wantEvents: []Event{{Kind: "comment", Author: "bob", BodyHTML: "<p>hi</p>", At: at(2), URL: "c/bob"}},
			wantMore:   134,
		},
		{name: "a pull request GitHub does not have", answer: `{"data":{"repository":{"pullRequest":null}}}`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(string, map[string]any) string { return tt.answer })
			c, err := g.Conversation(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1})
			if (err != nil) != tt.wantErr {
				t.Fatalf("err %v, want error %t", err, tt.wantErr)
			}
			if tt.wantErr {
				return
			}
			if c.Author != "ana" || c.Body != "Why" || c.BodyHTML != "<p>Why</p>" || !c.CreatedAt.Equal(at(1)) {
				t.Errorf("got author %q body %q %q created %v", c.Author, c.Body, c.BodyHTML, c.CreatedAt)
			}
			if !reflect.DeepEqual(c.Events, tt.wantEvents) || c.More != tt.wantMore {
				t.Errorf("got events %+v more %d,\nwant %+v more %d", c.Events, c.More, tt.wantEvents, tt.wantMore)
			}
		})
	}
}
