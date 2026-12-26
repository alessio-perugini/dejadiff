package github

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestCheckRuns(t *testing.T) {
	tests := []struct {
		name   string
		rollup string // the statusCheckRollup of the head
		second string // its next page, by the cursor c1
		want   []Check
	}{
		{
			name: "failing first, then running, passing and skipped",
			rollup: `{"contexts":{"nodes":[
				{"__typename":"CheckRun","databaseId":1,"name":"ok","detailsUrl":"u1","status":"COMPLETED","conclusion":"SUCCESS","checkSuite":{"app":{"slug":"github-actions"}}},
				{"__typename":"CheckRun","databaseId":2,"name":"slow","detailsUrl":"u2","status":"IN_PROGRESS","conclusion":null,"checkSuite":{"app":{"slug":"github-actions"}}},
				{"__typename":"CheckRun","databaseId":3,"name":"broken","detailsUrl":"u3","status":"COMPLETED","conclusion":"TIMED_OUT","checkSuite":{"app":{"slug":"github-actions"}}},
				{"__typename":"CheckRun","databaseId":4,"name":"ext","detailsUrl":"u4","status":"COMPLETED","conclusion":"NEUTRAL","checkSuite":{"app":{"slug":"other"}}},
				{"__typename":"StatusContext","context":"ci/legacy","targetUrl":"u5","state":"ERROR"}
			]}}`,
			want: []Check{
				{ID: 3, Name: "broken", URL: "u3", App: "github-actions", Result: "fail", Detail: "timed out"},
				{Name: "ci/legacy", URL: "u5", Result: "fail", Detail: "error"},
				{ID: 2, Name: "slow", URL: "u2", App: "github-actions", Result: "wait", Detail: "in progress"},
				{ID: 1, Name: "ok", URL: "u1", App: "github-actions", Result: "pass", Detail: "success"},
				{Name: "ext", URL: "u4", App: "other", Result: "skip", Detail: "neutral"},
			},
		},
		{
			name:   "a failing one on the second page",
			rollup: `{"contexts":{"pageInfo":{"hasNextPage":true,"endCursor":"c1"},"nodes":[{"__typename":"StatusContext","context":"a","state":"SUCCESS"}]}}`,
			second: `{"contexts":{"pageInfo":{"hasNextPage":false},"nodes":[{"__typename":"StatusContext","context":"b","state":"FAILURE"}]}}`,
			want:   []Check{{Name: "b", Result: "fail", Detail: "failure"}, {Name: "a", Result: "pass", Detail: "success"}},
		},
		{name: "no checks", rollup: `null`, want: []Check{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(_ string, vars map[string]any) string {
				rollup := tt.rollup
				if vars["cursor"] == "c1" {
					rollup = tt.second
				}
				return `{"data":{"repository":{"pullRequest":{"commits":{"nodes":[{"commit":{"statusCheckRollup":` + rollup + `}}]}}}}}`
			})
			got, err := g.Checks(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1})
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

func TestSteps(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/repos/o/r/actions/jobs/7" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"steps":[
			{"number":1,"name":"Set up job","status":"completed","conclusion":"success"},
			{"number":2,"name":"go test","status":"completed","conclusion":"failure"},
			{"number":3,"name":"upload","status":"completed","conclusion":"skipped"}]}`))
	}))
	t.Cleanup(srv.Close)
	g := NewGitHub("token")
	g.RESTEndpoint = srv.URL

	got, err := g.Steps(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1}, 7)
	if err != nil {
		t.Fatal(err)
	}
	want := []Step{
		{Number: 1, Name: "Set up job", Result: "pass", Detail: "success"},
		{Number: 2, Name: "go test", Result: "fail", Detail: "failure"},
		{Number: 3, Name: "upload", Result: "skip", Detail: "skipped"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

// jobLog is the log of a job that checks out, fails its tests and cleans up,
// as GitHub writes it: a byte order mark, times, colours and groups.
const jobLog = "\ufeff2026-11-26T10:00:00.0000000Z Current runner version: '2.320.0'\n" +
	"2026-11-26T10:00:01.0000000Z ##[group]Run actions/checkout@v4\n" +
	"2026-11-26T10:00:01.1000000Z with:\n" +
	"2026-11-26T10:00:01.2000000Z ##[endgroup]\n" +
	"2026-11-26T10:00:02.0000000Z Syncing repository: o/r\r\n" +
	"2026-11-26T10:00:03.0000000Z ##[group]Run go test ./...\n" +
	"2026-11-26T10:00:03.1000000Z \x1b[36;1mgo test ./...\x1b[0m\n" +
	"2026-11-26T10:00:03.2000000Z ##[endgroup]\n" +
	"2026-11-26T10:00:04.0000000Z --- FAIL: TestX (0.00s)\n" +
	"2026-11-26T10:00:04.5000000Z ##[warning]flaky\n" +
	"2026-11-26T10:00:05.0000000Z ##[error]Process completed with exit code 1.\n" +
	"2026-11-26T10:00:06.0000000Z Post job cleanup.\n" +
	"2026-11-26T10:00:07.0000000Z Cleaning up orphan processes\n"

func TestLogTail(t *testing.T) {
	failedTest := []string{"Run go test ./...", "go test ./...", "--- FAIL: TestX (0.00s)", "Warning: flaky", "Error: Process completed with exit code 1."}
	var long []string
	var longLog strings.Builder
	for i := range 60 {
		long = append(long, fmt.Sprint("line ", i))
		fmt.Fprintf(&longLog, "2026-11-26T10:00:00Z line %d\n", i)
	}
	tests := []struct {
		name    string
		log     string
		status  int    // what the API answers instead of the redirect, 0 for none
		msg     string // the body of that answer
		step    string
		want    LogTail
		wantErr bool
	}{
		{
			name: "named step",
			log:  jobLog,
			step: "Run actions/checkout@v4",
			want: LogTail{Step: "Run actions/checkout@v4", Lines: []string{"Run actions/checkout@v4", "with:", "Syncing repository: o/r"}},
		},
		{name: "the failed step for the job", log: jobLog, want: LogTail{Step: "Run go test ./...", Lines: failedTest}},
		{name: "the failed step for a step named otherwise", log: jobLog, step: "go test", want: LogTail{Step: "Run go test ./...", Lines: failedTest}},
		{
			name: "a failure setting up the job",
			log:  "2026-11-26T10:00:00Z ##[error]Unable to resolve action x/y\n2026-11-26T10:00:01Z ##[group]Run true\n",
			want: LogTail{Step: "Set up job", Lines: []string{"Error: Unable to resolve action x/y"}},
		},
		{name: "no steps: the tail of the job", log: longLog.String(), want: LogTail{Lines: long[10:]}},
		{
			name:   "no permission",
			status: http.StatusForbidden,
			msg:    `{"message":"Resource not accessible by personal access token"}`,
			want:   LogTail{Lines: []string{}, Note: "The token cannot read Actions logs. It takes the repo scope with a classic token, or Actions: read with a fine-grained one; restart dejadiff after changing the token."},
		},
		{name: "rate limited", status: http.StatusForbidden, msg: `{"message":"API rate limit exceeded"}`, wantErr: true},
		{name: "expired", status: http.StatusGone, want: LogTail{Lines: []string{}, Note: "GitHub has no log for this job: it may have expired or been deleted."}},
		{name: "too long", log: strings.Repeat("x", maxLogBytes+1), want: LogTail{Lines: []string{}, Note: "The log is too long to read here (the log is over 16 MB); read it on GitHub."}},
		{name: "GitHub fails", status: http.StatusInternalServerError, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var download string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/repos/o/r/actions/jobs/7/logs":
					if r.Header.Get("Authorization") != "bearer token" {
						t.Errorf("the API was asked without the token")
					}
					if tt.status != 0 {
						http.Error(w, tt.msg, tt.status)
						return
					}
					http.Redirect(w, r, download, http.StatusFound)
				case "/download":
					if auth := r.Header.Get("Authorization"); auth != "" {
						t.Errorf("the download was asked with Authorization %q", auth)
					}
					_, _ = w.Write([]byte(tt.log))
				default:
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(srv.Close)
			// Another host name, as GitHub's downloads are on another host.
			download = strings.Replace(srv.URL, "127.0.0.1", "localhost", 1) + "/download"
			g := NewGitHub("token")
			g.RESTEndpoint = srv.URL

			got, err := g.LogTail(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1}, 7, tt.step)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, want error %v", err, tt.wantErr)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %#v, want %#v", got, tt.want)
			}
		})
	}
}
