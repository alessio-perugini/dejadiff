package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// TestResolveThread checks that a thread is resolved or unresolved on GitHub
// by its node id, that the page gets the state GitHub answers, and what a
// refusal or a failure answers.
func TestResolveThread(t *testing.T) {
	const id = "PRRT_kwDO-x_1"
	tests := []struct {
		name      string
		path      string // under /api/prs/
		answer    string // GitHub's, to the mutation
		wantField string // the mutation sent, none for no request
		wantCode  int
		want      github.ThreadState
		wantErr   string // in the error answered
	}{
		{
			name: "resolve", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":{"thread":{"isResolved":true,"viewerCanResolve":false,"viewerCanUnresolve":true}}}}`,
			wantCode: http.StatusOK, want: github.ThreadState{Resolved: true, CanUnresolve: true},
		},
		{
			name: "unresolve", path: "o/r/1/threads/" + id + "/unresolve", wantField: "unresolveReviewThread",
			answer:   `{"data":{"unresolveReviewThread":{"thread":{"isResolved":false,"viewerCanResolve":true,"viewerCanUnresolve":false}}}}`,
			wantCode: http.StatusOK, want: github.ThreadState{CanResolve: true},
		},
		{
			name: "a refusal for want of permission says what the token takes", path: "o/r/1/threads/" + id + "/unresolve", wantField: "unresolveReviewThread",
			answer:   `{"data":{"unresolveReviewThread":null},"errors":[{"type":"FORBIDDEN","path":["unresolveReviewThread"],"message":"Resource not accessible by personal access token"}]}`,
			wantCode: http.StatusForbidden, wantErr: "Resource not accessible by personal access token; unresolving a thread takes the repo scope",
		},
		{
			name: "a thread GitHub does not find", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":null},"errors":[{"type":"NOT_FOUND","path":["resolveReviewThread"],"message":"Could not resolve to a node with the global id of '` + id + `'"}]}`,
			wantCode: http.StatusBadGateway, wantErr: "github: Could not resolve to a node",
		},
		{
			name: "an answer without the thread", path: "o/r/1/threads/" + id + "/resolve", wantField: "resolveReviewThread",
			answer:   `{"data":{"resolveReviewThread":{"thread":null}}}`,
			wantCode: http.StatusBadGateway, wantErr: "github: the thread was not changed",
		},
		{name: "a pull request not tracked asks GitHub nothing", path: "o/r/2/threads/" + id + "/resolve", wantCode: http.StatusNotFound, wantErr: tracker.ErrNotFound.Error()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sent []string
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				sent = append(sent, query)
				if want := tt.wantField + "(input: {threadId: $id})"; !strings.Contains(query, want) || vars["id"] != id {
					t.Errorf("sent %s with %v, want %s with id %s", query, vars, want, id)
				}
				return tt.answer
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/"+tt.path, nil)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if wantSent := map[bool]int{false: 0, true: 1}[tt.wantField != ""]; len(sent) != wantSent {
				t.Errorf("%d requests to GitHub, want %d", len(sent), wantSent)
			}
			var got struct {
				github.ThreadState
				Error string
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.ThreadState != tt.want || !strings.Contains(got.Error, tt.wantErr) || (tt.wantErr == "") != (got.Error == "") {
				t.Errorf("got %+v and error %q, want %+v and an error with %q", got.ThreadState, got.Error, tt.want, tt.wantErr)
			}
		})
	}
}

func TestReviewThreads(t *testing.T) {
	comment := func(id, author, state string, commit ...string) string {
		by := "null"
		if author != "" {
			typename := "User"
			if strings.HasSuffix(author, "-bot") {
				typename = "Bot"
			}
			by = `{"login":"` + author + `","__typename":"` + typename + `"}`
		}
		original := "null"
		if len(commit) > 0 {
			original = `{"oid":"` + commit[0] + `"}`
		}
		return fmt.Sprintf(`{"id":%q,"author":%s,"body":"text of %s","bodyHTML":"<p>text of %s</p>","createdAt":"2026-10-30T09:00:00Z","state":%q,"url":"https://github.com/o/r/pull/1#%s","diffHunk":"hunk of %s","originalCommit":%s}`,
			id, by, id, id, state, id, id, original)
	}
	page := func(cursor string, more bool, threads ...string) string {
		return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"reviewThreads":{"pageInfo":{"hasNextPage":%t,"endCursor":%q},"nodes":[%s]}}}}}`,
			more, cursor, strings.Join(threads, ","))
	}
	at := time.Date(2026, 10, 30, 9, 0, 0, 0, time.UTC)
	want := func(id, author string, pending bool) github.ThreadComment {
		return github.ThreadComment{ID: id, Author: author, Bot: strings.HasSuffix(author, "-bot"), Body: "text of " + id, BodyHTML: "<p>text of " + id + "</p>", At: at, Pending: pending,
			URL: "https://github.com/o/r/pull/1#" + id}
	}
	tests := []struct {
		name       string
		pages      map[string]string // by the cursor asked with, "" for none
		want       []github.Thread
		wantStatus int
	}{
		{
			name: "threads over two pages, with a deleted account's comment, a bot's and a pending one",
			pages: map[string]string{
				"": page("c1", true, `{"id":"T1","path":"a.go","line":12,"originalLine":10,"startLine":9,"originalStartLine":7,"diffSide":"RIGHT","subjectType":"LINE","viewerCanReply":true,`+
					`"viewerCanResolve":true,"comments":{"totalCount":2,"nodes":[`+comment("C1", "alice", "SUBMITTED", "abc1")+`,`+comment("C2", "", "PENDING", "def2")+`]}}`),
				"c1": page("", false, `{"id":"T2","path":"b.go","line":1,"originalLine":1,"startLine":1,"diffSide":"RIGHT","isResolved":true,"isOutdated":true,"subjectType":"FILE",`+
					`"viewerCanUnresolve":true,"comments":{"totalCount":102,"nodes":[`+comment("C3", "bob", "SUBMITTED")+`,`+comment("C4", "copilot-bot", "SUBMITTED")+`]}}`),
			},
			want: []github.Thread{
				{ID: "T1", Path: "a.go", Line: 12, OrigLine: 10, StartLine: 9, OrigStartLine: 7, Side: "RIGHT", Commit: "abc1", CanReply: true, CanResolve: true, Hunk: "hunk of C1",
					Comments: []github.ThreadComment{want("C1", "alice", false), want("C2", "", true)}},
				{ID: "T2", Path: "b.go", Side: "RIGHT", File: true, Resolved: true, Outdated: true, CanUnresolve: true, Hunk: "hunk of C3",
					Comments: []github.ThreadComment{want("C3", "bob", false), want("C4", "copilot-bot", false)}, More: 100},
			},
			wantStatus: http.StatusOK,
		},
		{name: "no threads is an empty list, not null", pages: map[string]string{"": page("", false)}, want: []github.Thread{}, wantStatus: http.StatusOK},
		{name: "GitHub fails", pages: map[string]string{"": "not json"}, wantStatus: http.StatusBadGateway},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gh := fakeGitHub(t, func(_ string, vars map[string]any) string {
				cursor, _ := vars["cursor"].(string)
				return tt.pages[cursor]
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/threads", nil))
			if rec.Code != tt.wantStatus {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantStatus, rec.Body)
			}
			var got struct{ Threads []github.Thread }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Threads, tt.want) {
				t.Errorf("got %+v\nwant %+v", got.Threads, tt.want)
			}
		})
	}
}

func TestViewer(t *testing.T) {
	team := func(slug string, above ...string) string {
		var nodes []string
		for _, a := range above {
			nodes = append(nodes, `{"slug":"`+a+`"}`)
		}
		return `{"slug":"` + slug + `","ancestors":{"nodes":[` + strings.Join(nodes, ",") + `]}}`
	}
	page := func(more bool, teams ...string) string {
		return fmt.Sprintf(`{"data":{"organization":{"teams":{"pageInfo":{"hasNextPage":%t,"endCursor":"c1"},"nodes":[%s]}}}}`,
			more, strings.Join(teams, ","))
	}
	tests := []struct {
		name       string
		teams      func(vars map[string]any) string // answers the teams query
		want       github.Viewer
		wantStatus int
		wantCache  string
	}{
		{
			name: "teams over two pages, then the teams above them",
			teams: func(vars map[string]any) string {
				if vars["cursor"] == nil {
					return page(true, team("backend", "engineering", "company"))
				}
				return page(false, team("eagle", "engineering"))
			},
			want:       github.Viewer{Login: "me", Teams: []string{"o/backend", "o/eagle", "o/engineering", "o/company"}},
			wantStatus: http.StatusOK,
			wantCache:  "private, max-age=3600",
		},
		{
			name: "a user has no teams",
			teams: func(map[string]any) string {
				return `{"data":{"organization":null},"errors":[{"type":"NOT_FOUND","path":["organization"],"message":"Could not resolve to an Organization with the login of 'o'."}]}`
			},
			want:       github.Viewer{Login: "me", Teams: []string{}},
			wantStatus: http.StatusOK,
			wantCache:  "private, max-age=3600",
		},
		{
			name: "token without read:org",
			teams: func(map[string]any) string {
				return `{"errors":[{"type":"INSUFFICIENT_SCOPES","message":"The 'teams' field requires one of the following scopes: ['read:org']"}]}`
			},
			want:       github.Viewer{Login: "me", Teams: []string{}, TeamsError: "github: The 'teams' field requires one of the following scopes: ['read:org']"},
			wantStatus: http.StatusOK,
		},
		{
			name:       "GitHub fails",
			teams:      func(map[string]any) string { return `not json` },
			wantStatus: http.StatusBadGateway,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(query string, vars map[string]any) string {
				if query == github.ViewerQuery {
					return `{"data":{"viewer":{"login":"me"}}}`
				}
				if vars["org"] != "o" || vars["login"] != "me" {
					t.Errorf("teams asked for org %v and login %v", vars["org"], vars["login"])
				}
				return tt.teams(vars)
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: g, Store: store}, store).Handler().
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/repos/O/r/viewer", nil))
			if rec.Code != tt.wantStatus || rec.Header().Get("Cache-Control") != tt.wantCache {
				t.Fatalf("status %d, cache %q: %s; want %d, cache %q", rec.Code, rec.Header().Get("Cache-Control"), rec.Body, tt.wantStatus, tt.wantCache)
			}
			var got github.Viewer
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if tt.wantStatus == http.StatusOK && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("viewer %+v, want %+v", got, tt.want)
			}
		})
	}
}
