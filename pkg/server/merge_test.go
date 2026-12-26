package server

import (
	"cmp"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestLand(t *testing.T) {
	head := strings.Repeat("a", 40)
	state := func(autoMerge string) string {
		return `{"data":{"repository":{"mergeCommitAllowed":false,"squashMergeAllowed":true,"rebaseMergeAllowed":true,"viewerDefaultMergeMethod":"SQUASH",
			"pullRequest":{"id":"PR_1","state":"OPEN","isDraft":false,"headRefOid":"` + head + `","baseRefName":"main","mergeable":"MERGEABLE",
			"mergeStateStatus":"BEHIND","viewerCanUpdateBranch":true,"viewerCanEnableAutoMerge":true,"autoMergeRequest":` + autoMerge + `}}}}`
	}
	open := github.MergeState{State: "OPEN", Head: head, Base: "main", Mergeable: "MERGEABLE", Status: "BEHIND",
		Methods: []string{"SQUASH", "REBASE"}, Default: "SQUASH", CanUpdate: true, CanAutoMerge: true}
	autoOn := open
	autoOn.AutoMerge = "REBASE"
	merged, updated := open, open
	merged.State, updated.CanUpdate = "MERGED", false
	tests := []struct {
		name      string
		method    string // of the request to dejadiff
		path      string // under /api/prs/o/r/
		body      string
		autoMerge string // GitHub's autoMergeRequest, null when empty
		lost      bool   // GitHub does not answer after the mutation
		refusal   string // GitHub's errors to the mutation, none for its success
		wantSent  string // the mutation's call, none for no mutation
		wantVars  map[string]any
		wantCode  int
		want      github.MergeState
		wantErr   string
	}{
		{name: "what GitHub lets the user do", method: http.MethodGet, path: "1/merge", wantCode: http.StatusOK, want: open},
		{name: "auto-merge on", method: http.MethodGet, path: "1/merge", autoMerge: `{"mergeMethod":"REBASE"}`, wantCode: http.StatusOK, want: autoOn},
		{
			name: "merge by squash, on a pull request not tracked", method: http.MethodPost, path: "7/merge", body: `{"method":"SQUASH","head":"` + head + `"}`,
			wantSent: "mergePullRequest(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $head})",
			wantVars: map[string]any{"id": "PR_1", "method": "SQUASH", "head": head}, wantCode: http.StatusOK, want: open,
		},
		{
			name: "auto-merge", method: http.MethodPost, path: "1/merge", body: `{"method":"REBASE","head":"` + head + `","auto":true}`,
			wantSent: "enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $head})",
			wantVars: map[string]any{"id": "PR_1", "method": "REBASE", "head": head}, wantCode: http.StatusOK, want: open,
		},
		{
			name: "update the branch by a rebase", method: http.MethodPost, path: "1/update-branch", body: `{"method":"REBASE","head":"` + head + `"}`,
			wantSent: "updatePullRequestBranch(input: {pullRequestId: $id, updateMethod: $method, expectedHeadOid: $head})",
			wantVars: map[string]any{"id": "PR_1", "method": "REBASE", "head": head}, wantCode: http.StatusOK, want: open,
		},
		{
			name: "a merge stands though the state after cannot be read", method: http.MethodPost, path: "1/merge", body: `{"method":"SQUASH","head":"` + head + `"}`,
			lost: true, wantSent: "mergePullRequest(", wantCode: http.StatusOK, want: merged,
		},
		{
			name: "auto-merge stands though the state after cannot be read", method: http.MethodPost, path: "1/merge", body: `{"method":"REBASE","head":"` + head + `","auto":true}`,
			lost: true, wantSent: "enablePullRequestAutoMerge(", wantCode: http.StatusOK, want: autoOn,
		},
		{
			name: "an update stands though the state after cannot be read", method: http.MethodPost, path: "1/update-branch", body: `{"method":"MERGE","head":"` + head + `"}`,
			lost: true, wantSent: "updatePullRequestBranch(", wantCode: http.StatusOK, want: updated,
		},
		{
			name: "a head that moved is refused with GitHub's message", method: http.MethodPost, path: "1/merge", body: `{"method":"SQUASH","head":"` + head + `"}`,
			refusal:  `[{"type":"UNPROCESSABLE","path":["mergePullRequest"],"message":"Head branch was modified. Review and try the merge again."}]`,
			wantSent: "mergePullRequest(", wantCode: http.StatusConflict,
			wantErr: "GitHub refused merging: Head branch was modified. Review and try the merge again.",
		},
		{
			name: "a refusal for want of permission says what the token takes", method: http.MethodPost, path: "1/update-branch", body: `{"method":"MERGE","head":"` + head + `"}`,
			refusal:  `[{"type":"FORBIDDEN","path":["updatePullRequestBranch"],"message":"Resource not accessible by personal access token"}]`,
			wantSent: "updatePullRequestBranch(", wantCode: http.StatusForbidden,
			wantErr: "Resource not accessible by personal access token; updating the branch takes the repo scope with a classic token",
		},
		{
			name: "a branch is not updated by squash", method: http.MethodPost, path: "1/update-branch", body: `{"method":"SQUASH","head":"` + head + `"}`,
			wantCode: http.StatusBadRequest, wantErr: "expected the method MERGE, REBASE",
		},
		{
			name: "no write without the head the user saw", method: http.MethodPost, path: "1/merge", body: `{"method":"MERGE"}`,
			wantCode: http.StatusBadRequest, wantErr: "expected the head",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var sent []string
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				if strings.HasPrefix(query, "query") {
					if tt.lost && len(sent) > 0 {
						return `{"errors":[{"message":"Something went wrong"}]}`
					}
					return state(cmp.Or(tt.autoMerge, "null"))
				}
				sent = append(sent, query)
				if !strings.Contains(query, tt.wantSent) || tt.wantVars != nil && !reflect.DeepEqual(vars, tt.wantVars) {
					t.Errorf("sent %s with %v, want %s with %v", query, vars, tt.wantSent, tt.wantVars)
				}
				if tt.refusal != "" {
					return `{"data":null,"errors":` + tt.refusal + `}`
				}
				return `{"data":{"mergePullRequest":{"clientMutationId":null},"enablePullRequestAutoMerge":{"clientMutationId":null},"updatePullRequestBranch":{"clientMutationId":null}}}`
			})
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(tt.method, "http://localhost/api/prs/o/r/"+tt.path, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if wantSent := map[bool]int{false: 0, true: 1}[tt.wantSent != ""]; len(sent) != wantSent {
				t.Errorf("%d writes to GitHub, want %d", len(sent), wantSent)
			}
			var got struct {
				github.MergeState
				Error string
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if tt.wantErr != "" || got.Error != "" {
				if !strings.Contains(got.Error, tt.wantErr) || tt.wantErr == "" {
					t.Errorf("got error %q, want one with %q", got.Error, tt.wantErr)
				}
				return
			}
			if !reflect.DeepEqual(got.MergeState, tt.want) {
				t.Errorf("got %+v, want %+v", got.MergeState, tt.want)
			}
		})
	}
}

func TestRerun(t *testing.T) {
	const checks = `{"data":{"repository":{"pullRequest":{"commits":{"nodes":[{"commit":{"statusCheckRollup":{"contexts":{"nodes":[
		{"__typename":"CheckRun","databaseId":3,"name":"test","status":"COMPLETED","conclusion":"FAILURE","checkSuite":{"app":{"slug":"github-actions"}}}
	]}}}}]}}}}}`
	tests := []struct {
		name     string
		path     string // under /api/prs/o/r/1/checks/
		status   int    // GitHub's answer to the POST
		answer   string
		wantPost string // the path posted to, none for no post
		wantCode int
		wantErr  string
	}{
		{name: "a job", path: "3/rerun", status: http.StatusCreated, answer: `{}`, wantPost: "/repos/o/r/actions/jobs/3/rerun", wantCode: http.StatusNoContent},
		{
			name: "the failed jobs of its run", path: "3/rerun-failed", status: http.StatusCreated, answer: `{}`,
			wantPost: "/repos/o/r/actions/runs/9/rerun-failed-jobs", wantCode: http.StatusNoContent,
		},
		{
			name: "a refusal for want of permission says what the token takes", path: "3/rerun",
			status: http.StatusForbidden, answer: `{"message":"Resource not accessible by personal access token"}`,
			wantPost: "/repos/o/r/actions/jobs/3/rerun", wantCode: http.StatusForbidden,
			wantErr: "Resource not accessible by personal access token; re-running the job takes the repo scope with a classic token (gh auth refresh -s repo) or Actions: write",
		},
		{
			name: "another refusal shows GitHub's message", path: "3/rerun-failed",
			status: http.StatusConflict, answer: `{"message":"The workflow run is still running"}`,
			wantPost: "/repos/o/r/actions/runs/9/rerun-failed-jobs", wantCode: http.StatusConflict,
			wantErr: "GitHub refused re-running the failed jobs: 409 Conflict: The workflow run is still running",
		},
		{name: "a job that is not one of its checks", path: "4/rerun", wantCode: http.StatusNotFound, wantErr: "check 4 is not one of the checks"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var posted []string
			rest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/repos/o/r/actions/jobs/3":
					_, _ = w.Write([]byte(`{"id":3,"run_id":9}`))
				case r.Method == http.MethodPost:
					posted = append(posted, r.URL.Path)
					w.WriteHeader(tt.status)
					_, _ = w.Write([]byte(tt.answer))
				default:
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(rest.Close)
			gh := fakeGitHub(t, func(string, map[string]any) string { return checks })
			gh.RESTEndpoint = rest.URL
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef = ref }); err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/checks/"+tt.path, nil)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{GH: gh, Store: store}, store).Handler().ServeHTTP(rec, req)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if want := []string{tt.wantPost}; tt.wantPost != "" && !reflect.DeepEqual(posted, want) || tt.wantPost == "" && len(posted) > 0 {
				t.Errorf("posted to %v, want %q", posted, tt.wantPost)
			}
			if !strings.Contains(rec.Body.String(), tt.wantErr) {
				t.Errorf("answered %s, want an error with %q", rec.Body, tt.wantErr)
			}
		})
	}
}
