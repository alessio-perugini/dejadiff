package server

import (
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/ocr"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// TestMain runs the test binary as ocr when a test put it on PATH as such.
func TestMain(m *testing.M) {
	if mode := os.Getenv("FAKE_OCR"); mode != "" {
		os.Exit(fakeOCR(mode))
	}
	os.Exit(m.Run())
}

// sessionLog is what ocr logs of a review that did a.go and not yet gone.go.
const sessionLog = `{"type":"session_start","model":"m"}
{"type":"llm_request","taskType":"grouping_task","filePath":"__grouping__"}
{"type":"llm_request","taskType":"main_task","filePath":"a.go"}
{"type":"llm_request","taskType":"main_task","filePath":"gone.go"}
{"type":"llm_response","taskType":"main_task","filePath":"a.go","usage":{"prompt_tokens":10,"completion_tokens":2}}
{"type":"tool_call","tool_name":"file_read","arguments":"{\"file_path\":\"a.go\"}"}
{"type":"tool_call","tool_name":"task_done","arguments":"{}"}
{"type":"llm_request","taskType":"review_filter_task","filePath":"a.go"}
{"type":"llm_error","taskType":"main_task","filePath":"gone.go","error":"404 no such model"}
{"type":"review_item_done","filePath":"a.go","comments":[{},{}]}
{"type":"llm_requ`

// logged is what the page shows of it.
var logged = ocr.Progress{Total: 2, Model: "m", Tokens: 12, Files: []ocr.File{{Path: "a.go", State: ocr.FileDone, Findings: 2}, {Path: "gone.go", State: ocr.FileReviewing}},
	Skipped: []ocr.Skipped{{Path: "go.sum", Why: "filtered by path/extension rules"}}, Steps: []ocr.Step{{Kind: "read", What: "a.go"}}}

// fakeOCR answers as ocr review does, once it checked what dejadiff gave it:
// a work tree, which ocr insists on, whose two commits differ, from their
// merge base, by the diff reviewed alone, and no GitHub token.
func fakeOCR(mode string) int {
	if len(os.Args) > 2 && os.Args[1] == "llm" {
		fmt.Println(`[{"name":"known","displayName":"Known AI","protocol":"openai","baseUrl":"https://api.known.example/v1","models":["k1","k2"]}]`)
		return 0
	}
	args := map[string]string{}
	for _, a := range os.Args[2:] {
		k, v, _ := strings.Cut(a, "=")
		args[k] = v
	}
	out, err := exec.Command("git", "-C", args["--repo"], "rev-parse", "--show-toplevel").CombinedOutput() // #nosec G204 G702 -- test helper.
	if err != nil {
		fmt.Fprintf(os.Stderr, "no work tree: %s", out)
		return 1
	}
	out, err = exec.Command("git", "-C", args["--repo"], "diff", "--name-only", args["--from"]+"..."+args["--to"]).CombinedOutput() // #nosec G204 G702 -- test helper.
	if got := strings.Fields(string(out)); err != nil || !reflect.DeepEqual(got, []string{"a.go", "gone.go"}) {
		fmt.Fprintf(os.Stderr, "diff of %q", got)
		return 1
	}
	if want := os.Getenv("FAKE_CHOICE"); args["--provider"]+"/"+args["--model"] != want {
		fmt.Fprintf(os.Stderr, "ran with %q, want the model %q", os.Args, want)
		return 1
	}
	if got, want := os.Getenv("OCR_LLM_EXTRA_HEADERS"), os.Getenv("FAKE_HEADERS"); got != want {
		fmt.Fprintf(os.Stderr, "ran with the headers %q, want %q", got, want)
		return 1
	}
	if os.Getenv("GH_TOKEN") != "" || os.Args[1] != "review" || args["--format"] != "json" || args["--background"] != "The title" {
		fmt.Fprintf(os.Stderr, "ran with %q", os.Args)
		return 1
	}
	fmt.Fprintf(os.Stderr, "[ocr] 3 file(s) changed, reviewing 2 in %s\n[ocr] Skipping go.sum — filtered by path/extension rules\n", args["--repo"])
	log := filepath.Join(os.Getenv("OCR_HOME"), "sessions", strings.NewReplacer("/", "-", ":", "_").Replace(strings.Trim(filepath.ToSlash(args["--repo"]), "/")))
	if err := os.MkdirAll(log, 0o700); err != nil { // #nosec G703 -- test helper.
		fmt.Fprint(os.Stderr, err)
		return 1
	}
	if err := os.WriteFile(filepath.Join(log, "1.jsonl"), []byte(sessionLog), 0o600); err != nil { // #nosec G703 -- test helper.
		fmt.Fprint(os.Stderr, err)
		return 1
	}
	switch mode {
	case "hang":
		time.Sleep(time.Minute)
	case "no model":
		fmt.Fprintln(os.Stderr, "Error: no provider configured")
		return 1
	case "nothing":
		fmt.Println(`{"status":"skipped","message":"No supported files changed.","comments":[]}`)
		return 0
	}
	fmt.Println(`{"status":"complete","llm":{"provider":"anthropic","model":"m"},"summary":{"files_reviewed":2,"total_tokens":42,"elapsed":"3s"},"comments":[
		{"path":"a.go","content":"One line.","start_line":10,"end_line":10,"existing_code":"ten","suggestion_code":"TEN\n"},
		{"path":"a.go","content":"Part of the lines.","start_line":9,"end_line":10,"existing_code":"ten","suggestion_code":"a := ` + "```" + `"},
		{"path":"a.go","content":"No lines.","start_line":0,"end_line":0},
		{"path":"a.go","content":"Past the end.","start_line":20,"end_line":21},
		{"path":"made-up.go","content":"Nowhere.","start_line":1,"end_line":1},
		{"path":"a.go","content":" "}]}`)
	if mode == "partial" {
		fmt.Fprintln(os.Stderr, "Error: review incomplete")
		return 1
	}
	return 0
}

// TestAIReview runs an AI review of a diff from a replayed tree, which is no
// commit, and checks what the page gets of it.
func TestAIReview(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"a.go": numbered(20, nil), "gone.go": "gone\n"})
	head := g.Commit(map[string]string{"a.go": numbered(20, map[int]string{10: "ten"}), "gone.go": ""})
	tree := g.Git("rev-parse", base+"^{tree}")
	blob := g.Git("rev-parse", head+":a.go")
	reposDir := t.TempDir()
	g.Git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	bin := t.TempDir()
	installFakeOCR(t, bin)
	path := os.Getenv("PATH")
	t.Setenv("OCR_HOME", t.TempDir())
	t.Setenv("FAKE_CHOICE", "/")

	findings := []aiFinding{
		{Path: "a.go", Blob: blob, Line: 10, Body: "One line.\n\n```suggestion\nTEN\n```"},
		{Path: "a.go", Blob: blob, StartLine: 9, Line: 10, Body: "Part of the lines.\n\n````\na := ```\n````"},
		{Path: "a.go", Body: "No lines."},
		{Path: "a.go", Body: "Past the end."},
		{Path: "made-up.go", Body: "Nowhere."},
	}
	done := aiReview{Status: "done", Choice: ocr.Choice{Provider: "anthropic", Model: "m"}, Files: 2, Tokens: 42, Progress: logged, Findings: findings}
	partial := done
	partial.Error = "Error: review incomplete"
	tests := []struct {
		name     string
		mode     string // what the fake ocr does; not installed when empty
		from     string // tree when empty
		choice   ocr.Choice
		wantCode int
		want     aiReview // Error by a part of it
	}{
		{name: "findings go on the lines the file has", mode: "ok", wantCode: http.StatusOK, want: done},
		{name: "findings stay when some files failed", mode: "partial", wantCode: http.StatusOK, want: partial},
		{name: "a failure says why", mode: "no model", wantCode: http.StatusOK, want: aiReview{Status: "failed", Error: "no provider configured\nError: 404 no such model", Choice: ocr.Choice{Model: "m"}, Tokens: 12, Progress: logged}},
		{name: "a diff with nothing to review", mode: "nothing", wantCode: http.StatusOK, want: aiReview{Status: "done", Message: "No supported files changed.", Choice: ocr.Choice{Model: "m"}, Tokens: 12, Progress: logged}},
		{name: "another model is asked of ocr", mode: "ok", choice: ocr.Choice{Provider: "mine", Model: "m 2"}, wantCode: http.StatusOK, want: done},
		{name: "a model on two lines is refused", mode: "ok", choice: ocr.Choice{Model: "m\n2"}, wantCode: http.StatusBadRequest},
		{name: "ocr is not installed", wantCode: http.StatusConflict},
		{name: "a revision that is no object id is refused", mode: "ok", from: "--output=x", wantCode: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("GH_TOKEN", "secret")
			t.Setenv("PATH", t.TempDir())
			t.Setenv("FAKE_CHOICE", tt.choice.Provider+"/"+tt.choice.Model)
			if tt.mode != "" {
				t.Setenv("FAKE_OCR", tt.mode)
				t.Setenv("PATH", bin+string(os.PathListSeparator)+path)
			}
			call := aiServer(t, reposDir)
			from := tt.from
			if from == "" {
				from = tree
			}
			code, _ := call(http.MethodPost, "", fmt.Sprintf(`{"from":%q,"to":%q,"label":"base → r1","provider":%q,"model":%q}`, from, head, tt.choice.Provider, tt.choice.Model))
			if code != tt.wantCode {
				t.Fatalf("start answered %d, want %d", code, tt.wantCode)
			}
			got := waitAI(t, call)
			if !strings.Contains(got.Error, tt.want.Error) || (got.Error == "") != (tt.want.Error == "") {
				t.Errorf("error %q, want %q", got.Error, tt.want.Error)
			}
			var first string
			for i := range got.Findings {
				if i == 0 {
					first = got.Findings[i].ID
				}
				got.Findings[i].ID = ""
			}
			if got.Status != "" && got.To != head {
				t.Errorf("reviewed %q, want %q", got.To, head)
			}
			if got.Status != "" && (got.EndedAt.Before(got.StartedAt) || got.Label != "base → r1") {
				t.Errorf("reviewed %q from %v to %v", got.Label, got.StartedAt, got.EndedAt)
			}
			got.Error, got.aiScope, got.StartedAt, got.EndedAt = tt.want.Error, aiScope{}, time.Time{}, time.Time{}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %+v\nwant %+v", got, tt.want)
			}
			if first != "" {
				if _, left := call(http.MethodPut, "/findings/"+first, `{"state":"dismissed"}`); left.open() != len(findings)-1 {
					t.Errorf("%d findings left after dismissing one of %d", left.open(), len(findings))
				}
			}
		})
	}

	t.Run("the headers of the user's own go with the review, by provider", func(t *testing.T) {
		t.Setenv("PATH", bin+string(os.PathListSeparator)+path)
		t.Setenv("FAKE_OCR", "ok")
		home := t.TempDir()
		t.Setenv("OCR_HOME", home)
		if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(`{"provider":"mine"}`), 0o600); err != nil {
			t.Fatal(err)
		}
		store := aiStore(t)
		if err := store.WriteFile(aiModelsFile, map[string]ocr.Ask{"mine": {Headers: map[string]string{"x-b": "2", "x-a": "1,1"}}}); err != nil {
			t.Fatal(err)
		}
		s := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store)
		defer s.Close()
		call := aiCalls(t, s)
		for _, tt := range []struct{ provider, headers string }{{"", `x-a="1,1",x-b="2"`}, {"mine", `x-a="1,1",x-b="2"`}, {"other", ""}} {
			t.Setenv("FAKE_HEADERS", tt.headers)
			t.Setenv("FAKE_CHOICE", tt.provider+"/")
			call(http.MethodPost, "", fmt.Sprintf(`{"from":%q,"to":%q,"provider":%q}`, tree, head, tt.provider))
			if got := waitAI(t, call); got.Status != aiDone {
				t.Errorf("provider %q: %s", tt.provider, got.Error)
			}
		}
	})

	t.Run("one runs at a time, until cancelled", func(t *testing.T) {
		t.Setenv("FAKE_OCR", "hang")
		t.Setenv("PATH", bin+string(os.PathListSeparator)+path)
		call := aiServer(t, reposDir)
		start := fmt.Sprintf(`{"from":%q,"to":%q}`, tree, head)
		for i, want := range []int{http.StatusOK, http.StatusConflict} {
			if code, _ := call(http.MethodPost, "", start); code != want {
				t.Errorf("start %d answered %d, want %d", i, code, want)
			}
		}
		for _, want := range []string{"cancelled", ""} {
			if _, got := call(http.MethodDelete, "", ""); got.Status != want {
				t.Errorf("status %q, want %q", got.Status, want)
			}
		}
		// The cleanup of aiServer waits for ocr to end.
	})

	t.Run("a restart keeps the reviews, and stops one that ran", func(t *testing.T) {
		t.Setenv("PATH", bin+string(os.PathListSeparator)+path)
		store, revs := aiStore(t), []tracker.Revision{{N: 1, SHA: head}, {N: 2, SHA: base}}
		if _, err := store.Update("o/r#1", func(p *tracker.PR) { p.Revisions = revs }); err != nil {
			t.Fatal(err)
		}
		for _, tt := range []struct{ mode, status string }{{"ok", "done"}, {"hang", "interrupted"}} {
			t.Setenv("FAKE_OCR", tt.mode)
			s := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store)
			call := aiCalls(t, s)
			call(http.MethodPost, "", fmt.Sprintf(`{"from":%q,"to":%q}`, tree, head))
			if tt.mode == "ok" {
				waitAI(t, call)
			}
			s.Close()
			rec := httptest.NewRecorder()
			NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store).listAIReviews(rec, nil)
			var list []aiSummary
			if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
				t.Fatal(err)
			}
			if len(list) != 1 || list[0].Status != tt.status || list[0].Newer != 2 || list[0].Title != "The title" {
				t.Errorf("after %s: %+v", tt.mode, list)
			}
		}
	})
}

// installFakeOCR puts the test binary in dir as ocr.
func installFakeOCR(t *testing.T, dir string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	name := "ocr"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	in, err := os.Open(self) // #nosec G304 -- the test binary itself.
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY, 0o700) // #nosec G302 G304 -- a program in the test's own directory.
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
}

type aiCall func(method, path, body string) (int, aiReview)

// aiStore keeps o/r#1.
func aiStore(t *testing.T) *tracker.Store {
	t.Helper()
	store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { *p = tracker.PR{PRRef: ref, Title: "The title"} }); err != nil {
		t.Fatal(err)
	}
	return store
}

// aiServer serves o/r#1, and returns what calls its ai-review endpoints.
func aiServer(t *testing.T, reposDir string) aiCall {
	t.Helper()
	store := aiStore(t)
	s := NewServer(&tracker.Tracker{Store: store, ReposDir: reposDir}, store)
	t.Cleanup(s.Close)
	return aiCalls(t, s)
}

func aiCalls(t *testing.T, s *Server) aiCall {
	t.Helper()
	h := s.Handler()
	return func(method, path, body string) (int, aiReview) {
		req := httptest.NewRequest(method, "http://localhost/api/prs/o/r/1/ai-review"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		var a aiReview
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil && w.Code == http.StatusOK {
			t.Fatal(err)
		}
		return w.Code, a
	}
}

// waitAI waits for the AI review running to end.
func waitAI(t *testing.T, call aiCall) aiReview {
	t.Helper()
	for range 500 {
		if _, a := call(http.MethodGet, "", ""); a.Status != "running" {
			return a
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the AI review did not end")
	return aiReview{}
}

// TestAIProviders checks what the page can choose from, by the settings of
// ocr: never a key.
func TestAIProviders(t *testing.T) {
	bin := t.TempDir()
	installFakeOCR(t, bin)
	t.Setenv("FAKE_OCR", "ok")
	t.Setenv("PATH", bin)
	tests := []struct {
		name   string
		config string // none when empty
		want   string
	}{
		{name: "none set", want: `[]`},
		{ // #nosec G101 -- no key: what must not show.
			name:   "a provider of the user's own, with the one model it is set to",
			config: `{"provider":"mine","custom_providers":{"mine":{"api_key":"SECRET","url":"https://user:SECRET@ai.example:8443/v1?key=SECRET","protocol":"openai","model":"m1","extra_headers":{"x":"SECRET"}}}}`,
			want:   `[{"name":"mine","host":"ai.example:8443","model":"m1","models":["m1"],"asks":true,"default":true}]`,
		},
		{
			name: "the default first, a known one with ocr's models, one of the user's own held to its list",
			config: `{"provider":"known","model":"k3","providers":{"known":{"api_key":"SECRET","models":["k2","k4"]}},
				"custom_providers":{"a":{"url":"http://127.0.0.1:11434/v1","models":["x","y"]}}}`,
			want: `[{"name":"known","title":"Known AI","host":"api.known.example","model":"k3","models":["k3","k2","k4","k1"],"asks":true,"default":true},` +
				`{"name":"a","host":"127.0.0.1:11434","models":["x","y"],"only":true}]`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("OCR_HOME", home)
			if tt.config != "" {
				if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(tt.config), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			rec := httptest.NewRecorder()
			NewServer(nil, nil).aiProviders(rec, httptest.NewRequest(http.MethodGet, "/api/ai-providers", nil))
			if got := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusOK || got != tt.want {
				t.Errorf("%d %s\nwant %s", rec.Code, got, tt.want)
			}
		})
	}
}

// TestAIModels checks how a provider is asked for its models: where its
// protocol lists them, with the headers of ocr's settings, and with the key
// only once it refused to answer without.
func TestAIModels(t *testing.T) {
	const list = `{"object":"list","data":[{"id":"a"},{"id":"b","owned_by":"x"},{"id":"a"},{"id":""}]}`
	tests := []struct {
		name     string
		path     string // of the provider's address, /v1 when empty
		protocol string // openai when empty
		key      string
		locked   bool // answers only with the key
		status   int  // 200 when 0
		body     string
		want     string   // the models, or a part of the error
		team     string   // the header the provider gets, ours when empty
		ask      string   // the user's ai-models.json for the provider, SELF its address
		wantAsk  []string // the path and the key of each request
	}{
		{name: "without the key when it is not needed", key: "k", body: list, want: `["a","b"]`, wantAsk: []string{"/v1/models "}},
		{name: "with the key when it is", key: "k", locked: true, body: list, want: `["a","b"]`, wantAsk: []string{"/v1/models ", "/v1/models Bearer k"}},
		{name: "no key to ask with", locked: true, want: "hold none", wantAsk: []string{"/v1/models "}},
		{name: "beside the whole endpoint", path: "/x/v1/chat/completions/", body: list, want: `["a","b"]`, wantAsk: []string{"/x/v1/models "}},
		{name: "as Anthropic has it", path: "/", protocol: "anthropic", key: "k", locked: true, body: list, want: `["a","b"]`, wantAsk: []string{"/v1/models ", "/v1/models k"}},
		{name: "none there", status: http.StatusNotFound, want: "no list", wantAsk: []string{"/v1/models "}},
		{name: "a page instead", body: "<html>", want: "no list", wantAsk: []string{"/v1/models "}},
		{name: "a redirect is not followed", status: http.StatusFound, want: "302", wantAsk: []string{"/v1/models "}},
		{name: "with a header of the user's own instead", ask: `{"headers":{"X-Team":"lists"}}`, team: "lists", body: list, want: `["a","b"]`, wantAsk: []string{"/v1/models "}},
		{name: "at another address of the provider, with the key", ask: `{"url":"SELF/all"}`, key: "k", locked: true, body: list, want: `["a","b"]`, wantAsk: []string{"/all ", "/all Bearer k"}},
		{name: "at another host, without the key and the headers", ask: `{"url":"OTHER/all"}`, key: "k", locked: true, team: "none", want: "hold none", wantAsk: []string{"/all "}},
		{name: "a protocol with none", protocol: "anthropic-bedrock", want: "no list"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var asked []string
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				key := r.Header.Get("Authorization") + r.Header.Get("x-api-key")
				asked = append(asked, r.URL.Path+" "+key)
				if team := r.Header.Get("x-team"); cmp.Or(team, "none") != cmp.Or(tt.team, "ours") {
					t.Errorf("asked with the header %q", team)
				}
				if tt.locked && key == "" {
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				w.Header().Set("Location", "/elsewhere")
				w.WriteHeader(cmp.Or(tt.status, http.StatusOK))
				_, _ = io.WriteString(w, tt.body)
			}))
			defer provider.Close()
			home := t.TempDir()
			t.Setenv("OCR_HOME", home)
			config := fmt.Sprintf(`{"custom_providers":{"mine":{"url":%q,"protocol":%q,"api_key":%q,"extra_headers":{"x-team":"ours"}}}}`,
				provider.URL+cmp.Or(tt.path, "/v1"), cmp.Or(tt.protocol, "openai"), tt.key)
			if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(config), 0o600); err != nil {
				t.Fatal(err)
			}
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, "http://localhost/api/ai-providers/mine/models", nil)
			store := aiStore(t)
			other := strings.Replace(provider.URL, "127.0.0.1", "localhost", 1)
			var ask ocr.Ask
			if err := json.Unmarshal([]byte(cmp.Or(strings.NewReplacer("SELF", provider.URL, "OTHER", other).Replace(tt.ask), "{}")), &ask); err != nil {
				t.Fatal(err)
			}
			if err := store.WriteFile(aiModelsFile, map[string]ocr.Ask{"mine": ask}); err != nil {
				t.Fatal(err)
			}
			NewServer(nil, store).Handler().ServeHTTP(rec, req)
			if got := rec.Body.String(); !strings.Contains(got, tt.want) || (rec.Code == http.StatusOK) != strings.HasPrefix(tt.want, "[") {
				t.Errorf("%d %s, want %s", rec.Code, got, tt.want)
			}
			if !reflect.DeepEqual(asked, tt.wantAsk) {
				t.Errorf("asked %q, want %q", asked, tt.wantAsk)
			}
		})
	}
}
