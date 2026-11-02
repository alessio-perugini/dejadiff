package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestCheckRuns(t *testing.T) {
	tests := []struct {
		name   string
		rollup string // the statusCheckRollup of the head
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
		{name: "no checks", rollup: `null`, want: []Check{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fakeGitHub(t, func(string, map[string]any) string {
				return `{"data":{"repository":{"pullRequest":{"commits":{"nodes":[{"commit":{"statusCheckRollup":` + tt.rollup + `}}]}}}}}`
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
	g.restEndpoint = srv.URL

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
