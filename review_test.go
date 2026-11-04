package main

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestParseHunks(t *testing.T) {
	tests := []struct {
		name  string
		patch string
		want  [][4]int
	}{
		{
			name:  "hunks with their counts",
			patch: "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -2,7 +2,8 @@ func f() {\n a\n+b\n@@ -27,7 +28,6 @@\n-c\n",
			want:  [][4]int{{2, 7, 2, 8}, {27, 7, 28, 6}},
		},
		{name: "a count left out is one line", patch: "@@ -3 +3 @@\n-a\n+b\n", want: [][4]int{{3, 1, 3, 1}}},
		{name: "an added file starts from nothing", patch: "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n", want: [][4]int{{0, 0, 1, 3}}},
		{name: "a changed line that reads like a hunk is code", patch: "@@ -1 +1 @@\n-@@ -5 +5 @@\n+@@ -6 +6 @@\n", want: [][4]int{{1, 1, 1, 1}}},
		{name: "a binary file has none, not null", patch: "diff --git a/b b/b\nBinary files a/b and b/b differ\n", want: [][4]int{}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := parseHunks(tt.patch); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}

// numbered is a file of n lines, "line 1" to "line n", with some replaced.
func numbered(n int, replaced map[int]string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		fmt.Fprintln(&b, cmp.Or(replaced[i], fmt.Sprintf("line %d", i)))
	}
	return b.String()
}

// TestFileDiffsHunks checks where the page learns that GitHub takes line
// comments: the hunks of each file in the pull request's diff from the merge
// base of its head, sent only when the right side is the head and the
// built-in renderer draws it. The pull request renames a.txt to b.txt in r1
// and edits it again in r2, with a file whose name starts with a double
// quote, which the page spells quoted.
func TestFileDiffsHunks(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"a.txt": numbered(40, nil), "gone.txt": "gone\n", "keep.txt": "keep\n", `"q.txt`: numbered(10, nil)})
	r1 := g.commit(map[string]string{"a.txt": "", "b.txt": numbered(40, map[int]string{5: "five"})})
	r2 := g.commit(map[string]string{"b.txt": numbered(40, map[int]string{5: "five", 30: "thirty"}), "gone.txt": "", `"q.txt`: numbered(10, map[int]string{5: "five"})})
	reposDir := t.TempDir()
	g.git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	store, err := LoadStore(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	ref := PRRef{Owner: "o", Repo: "r", Number: 1}
	if _, err := store.Upsert(ref.Key(), func(p *PR) {
		*p = PR{PRRef: ref, Revisions: []Revision{{N: 1, SHA: r1, Base: base}, {N: 2, SHA: r2, Base: base}}}
	}); err != nil {
		t.Fatal(err)
	}
	handler := NewServer(&Tracker{store: store, reposDir: reposDir}, store).Handler()
	renamed := [][4]int{{2, 7, 2, 7}, {27, 7, 27, 7}}
	tests := []struct {
		name     string
		from, to string
		engine   string
		files    []filePair
		want     [][][4]int // per file; nil for none sent
	}{
		{name: "the pull request's own diff", from: base, to: r2, files: []filePair{{"a.txt", "b.txt"}}, want: [][][4]int{renamed}},
		{
			name: "a file an earlier revision renamed is diffed from its path in the merge base",
			from: r1, to: r2, files: []filePair{{"b.txt", "b.txt"}}, want: [][][4]int{renamed},
		},
		{name: "a deleted file has its hunk on the left only", from: r1, to: r2, files: []filePair{{"gone.txt", "gone.txt"}}, want: [][][4]int{{{1, 1, 0, 0}}}},
		{name: "a file the pull request leaves alone has none, not null", from: base, to: r2, files: []filePair{{"keep.txt", "keep.txt"}}, want: [][][4]int{{}}},
		{name: "an older revision on the right sends none", from: base, to: r1, files: []filePair{{"a.txt", "b.txt"}}, want: [][][4]int{nil}},
		{name: "an external engine, which takes no line comments, sends none", from: base, to: r2, engine: EngineDelta, files: []filePair{{"a.txt", "b.txt"}}, want: [][][4]int{nil}},
		{name: "a name that starts with a double quote", from: base, to: r2, files: []filePair{{`"\"q.txt"`, `"\"q.txt"`}}, want: [][][4]int{{{2, 7, 2, 7}}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body, _ := json.Marshal(map[string]any{"from": tt.from, "to": tt.to, "files": tt.files, "engine": tt.engine})
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/files", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body)
			}
			var got struct{ Files []fileDiff }
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			var hunks [][][4]int
			for _, f := range got.Files {
				hunks = append(hunks, f.Hunks)
			}
			if !reflect.DeepEqual(hunks, tt.want) {
				t.Errorf("hunks %v, want %v", hunks, tt.want)
			}
		})
	}
}

// TestDrafts checks the review being written: what goes in, with why GitHub
// would not take what does not, and what stays across a restart. The pull
// request changes line 10 of a.go, whose hunk runs from line 7 to 13 on
// both sides, and deletes gone.go.
func TestDrafts(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"a.go": numbered(20, nil), "gone.go": "gone\n", "keep.go": "keep\n"})
	head := g.commit(map[string]string{"a.go": numbered(20, map[int]string{10: "ten"}), "gone.go": ""})
	reposDir := t.TempDir()
	g.git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	blobOf := func(rev, path string) string { return strings.TrimSpace(g.git("rev-parse", rev+":"+path)) }
	headBlob, baseBlob := blobOf(head, "a.go"), blobOf(base, "a.go")
	first := Draft{ID: "d1", Path: "a.go", Line: 10, Side: "RIGHT", Blob: headBlob, Body: "first", At: time.Date(2026, 10, 30, 9, 0, 0, 0, time.UTC)}
	kept := Review{Body: "text", Drafts: []Draft{first}}
	with := func(d Draft) Review { d.ID = "new"; return Review{Body: "text", Drafts: []Draft{first, d}} }
	line := func(n int, side, blob string) string {
		return fmt.Sprintf(`{"path":"a.go","line":%d,"side":%q,"blob":%q,"body":"why?"}`, n, side, blob)
	}
	lines := func(start, end int) string {
		return fmt.Sprintf(`{"path":"a.go","startLine":%d,"line":%d,"side":"RIGHT","blob":%q,"body":"why?"}`, start, end, headBlob)
	}
	const outside = "line 14 is not in the pull request's diff on GitHub, which takes comments only on changed lines and the 3 lines around them"
	tests := []struct {
		name        string
		method      string // POST when empty
		call        string // the endpoint under the pull request
		number      string // the pull request, 1 when empty
		body        string
		missingHead bool // the latest revision is gone from GitHub
		wantCode    int
		wantError   string
		wantReview  Review // as stored after a restart, a new draft's id as "new"
	}{
		{
			name: "a comment on a changed line of the head goes in", call: "drafts", body: line(10, "RIGHT", headBlob),
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "a.go", Line: 10, Side: "RIGHT", Blob: headBlob, Body: "why?"}),
		},
		{
			name: "a comment on a line around a change goes in", call: "drafts", body: line(13, "RIGHT", headBlob),
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "a.go", Line: 13, Side: "RIGHT", Blob: headBlob, Body: "why?"}),
		},
		{
			name: "a comment on a removed line goes in, numbered in the merge base", call: "drafts", body: line(10, "LEFT", baseBlob),
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "a.go", Line: 10, Side: "LEFT", Blob: baseBlob, Body: "why?"}),
		},
		{
			name: "a comment on a range of lines of one hunk goes in", call: "drafts", body: lines(7, 13),
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "a.go", StartLine: 7, Line: 13, Side: "RIGHT", Blob: headBlob, Body: "why?"}),
		},
		{
			name: "a range that starts above the hunk is refused with why", call: "drafts", body: lines(5, 10), wantCode: http.StatusBadRequest,
			wantError: "lines 5 to 10 are not in one hunk of the pull request's diff on GitHub", wantReview: kept,
		},
		{name: "a range that ends outside the hunks is refused with why", call: "drafts", body: lines(10, 14), wantCode: http.StatusBadRequest, wantError: outside, wantReview: kept},
		{name: "a range that does not start above its end is refused", call: "drafts", body: lines(10, 10), wantCode: http.StatusBadRequest, wantReview: kept},
		{name: "a range on a file is refused", call: "drafts", body: `{"path":"gone.go","startLine":1,"body":"why?"}`, wantCode: http.StatusBadRequest, wantReview: kept},
		{name: "a line outside the hunks is refused with why", call: "drafts", body: line(14, "RIGHT", headBlob), wantCode: http.StatusBadRequest, wantError: outside, wantReview: kept},
		{
			name: "a line of a version of the file the head no longer has is refused", call: "drafts", body: line(10, "RIGHT", baseBlob),
			wantCode: http.StatusBadRequest, wantError: "a.go changed since the comment was written", wantReview: kept,
		},
		{
			name: "a removed line counted in the head's blob is refused", call: "drafts", body: line(10, "LEFT", headBlob),
			wantCode: http.StatusBadRequest, wantError: "a.go changed since the comment was written", wantReview: kept,
		},
		{
			name: "a comment on a deleted file goes in", call: "drafts", body: `{"path":"gone.go","body":"why?"}`,
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "gone.go", Body: "why?"}),
		},
		{
			name: "a comment on a file the pull request leaves alone is refused", call: "drafts", body: `{"path":"keep.go","body":"why?"}`,
			wantCode: http.StatusBadRequest, wantError: "keep.go is not in the pull request's diff on GitHub", wantReview: kept,
		},
		{
			name: "a reply goes in wherever its thread is", call: "drafts", body: `{"thread":"PRRT_1","path":"keep.go","body":"why?"}`,
			wantCode: http.StatusOK, wantReview: with(Draft{Path: "keep.go", Thread: "PRRT_1", Body: "why?"}),
		},
		{name: "a reply to a thread id with a space is refused", call: "drafts", body: `{"thread":"PRRT 1","body":"why?"}`, wantCode: http.StatusBadRequest, wantReview: kept},
		{name: "a line comment without its blob is refused", call: "drafts", body: `{"path":"a.go","line":10,"side":"RIGHT","body":"why?"}`, wantCode: http.StatusBadRequest, wantReview: kept},
		{
			name: "an empty comment is refused", call: "drafts", body: `{"path":"gone.go","body":" \n"}`,
			wantCode: http.StatusBadRequest, wantError: "expected the text of the comment, up to 65536 bytes", wantReview: kept,
		},
		{
			name: "a comment before the head is built waits for a sync", call: "drafts", body: line(10, "RIGHT", headBlob), missingHead: true,
			wantCode: http.StatusConflict, wantReview: kept,
		},
		{
			name: "an edit changes the text only", call: "drafts", body: `{"id":"d1","line":3,"body":"second"}`,
			wantCode: http.StatusOK, wantReview: Review{Body: "text", Drafts: []Draft{{ID: "d1", Path: "a.go", Line: 10, Side: "RIGHT", Blob: headBlob, Body: "second", At: first.At}}},
		},
		{name: "an edit of a draft that is gone is not found", call: "drafts", body: `{"id":"d2","body":"second"}`, wantCode: http.StatusNotFound, wantReview: kept},
		{name: "a delete takes the draft out", method: http.MethodDelete, call: "drafts/d1", wantCode: http.StatusOK, wantReview: Review{Body: "text"}},
		{name: "a delete of a draft that is gone is not found", method: http.MethodDelete, call: "drafts/d2", wantCode: http.StatusNotFound, wantReview: kept},
		{
			name: "the review's text is kept", method: http.MethodPut, call: "review", body: `{"body":"new text"}`,
			wantCode: http.StatusOK, wantReview: Review{Body: "new text", Drafts: []Draft{first}},
		},
		{name: "a pull request not tracked has no review", call: "drafts", number: "2", body: line(10, "RIGHT", headBlob), wantCode: http.StatusNotFound, wantReview: kept},
	}
	idRe := regexp.MustCompile(`^[0-9a-f]{16}$`)
	// named gives a new draft the id "new", once it has a random one and a time.
	named := func(t *testing.T, r Review) Review {
		for i, d := range r.Drafts {
			if d.ID == first.ID {
				continue
			}
			if !idRe.MatchString(d.ID) || d.At.IsZero() {
				t.Errorf("new draft has id %q and time %v", d.ID, d.At)
			}
			r.Drafts[i].ID, r.Drafts[i].At = "new", time.Time{}
		}
		return r
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			revs := []Revision{{N: 1, SHA: head, Base: base}}
			if tt.missingHead {
				revs = append(revs, Revision{N: 2, SHA: "1111111111111111111111111111111111111111", Missing: true})
			}
			if _, err := store.Upsert(ref.Key(), func(p *PR) { *p = PR{PRRef: ref, Revisions: revs, Review: kept} }); err != nil {
				t.Fatal(err)
			}
			url := "http://localhost/api/prs/o/r/" + cmp.Or(tt.number, "1") + "/" + tt.call
			req := httptest.NewRequest(cmp.Or(tt.method, http.MethodPost), url, strings.NewReader(tt.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			NewServer(&Tracker{store: store, reposDir: reposDir}, store).Handler().ServeHTTP(rec, req)

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if rec.Code == http.StatusOK {
				var got Review
				if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
					t.Fatal(err)
				}
				if got = named(t, got); !reflect.DeepEqual(got, tt.wantReview) {
					t.Errorf("answered %+v, want %+v", got, tt.wantReview)
				}
			} else if tt.wantError != "" && !strings.Contains(rec.Body.String(), tt.wantError) {
				t.Errorf("error %s, want %q", rec.Body, tt.wantError)
			}
			reloaded, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := reloaded.Get(ref.Key())
			if review := named(t, got.Review); !reflect.DeepEqual(review, tt.wantReview) {
				t.Errorf("stored %+v, want %+v", review, tt.wantReview)
			}
		})
	}
}

// TestSubmitReview checks what GitHub hears when a review is posted, and
// what is left of the review then. The pull request changes line 5 of a.go,
// whose hunk runs from line 2 to 8 on both sides, and b.go. It is stacked on
// one that changed line 7 of a.go, and GitHub may have moved its base to
// moved, which forked below that one. The review has a comment on each side
// of line 5, the right one on lines 4 to 5, one on b.go and a reply, which the page lists, and one written
// before a push changed a.go and one added since, which it does not.
func TestSubmitReview(t *testing.T) {
	g := newTestRepo(t)
	fork := g.commit(map[string]string{"a.go": numbered(10, map[int]string{7: "seven"}), "b.go": "b\n"})
	base := g.commit(map[string]string{"a.go": numbered(10, nil)})
	head := g.commit(map[string]string{"a.go": numbered(10, map[int]string{5: "five"}), "b.go": "b1\n"})
	g.checkout(fork)
	moved := g.commit(map[string]string{"c.go": "c\n"})
	reposDir := t.TempDir()
	g.git("clone", "--quiet", "--bare", ".", filepath.Join(reposDir, "o", "r.git"))
	blobOf := func(rev, path string) string { return strings.TrimSpace(g.git("rev-parse", rev+":"+path)) }
	headBlob, baseBlob := blobOf(head, "a.go"), blobOf(base, "a.go")
	review := Review{Body: "looks good", Drafts: []Draft{
		{ID: "line", Path: "a.go", StartLine: 4, Line: 5, Side: "RIGHT", Blob: headBlob, Body: "why five?"},
		{ID: "left", Path: "a.go", Line: 5, Side: "LEFT", Blob: baseBlob, Body: "keep 5"},
		{ID: "file", Path: "b.go", Body: "all of b"},
		{ID: "reply", Path: "a.go", Thread: "PRRT_1", Body: "agreed"},
		{ID: "stale", Path: "a.go", Line: 5, Side: "RIGHT", Blob: baseBlob, Body: "old"},
		{ID: "later", Path: "a.go", Line: 3, Side: "RIGHT", Blob: headBlob, Body: "not shown"},
	}}
	listed := []string{"line", "left", "file", "reply"}
	const other = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	const reviewURL = "https://github.com/o/r/pull/1#pullrequestreview-1"
	start := []string{"read", "start PR_1 at " + head}
	added := slices.Concat(start, []string{
		"thread body=why five? line=5 path=a.go side=RIGHT startLine=4 startSide=RIGHT",
		"thread body=keep 5 line=5 path=a.go side=LEFT",
		"thread body=all of b path=b.go subjectType=FILE",
		"reply body=agreed pullRequestReviewThreadId=PRRT_1",
	})
	aliasRe := regexp.MustCompile(`a(\d+): (addPullRequestReviewThread(?:Reply)?)\(input: \$a\d+\)`)
	tests := []struct {
		name   string
		event  string // COMMENT when empty
		body   string
		drafts []string // listed when nil
		shown  string   // the head the page showed, the synced one when empty
		// What GitHub has: its head and base, whether the token's user opened
		// the pull request, and whether they have a review pending on it.
		head, base   string
		own, pending bool
		running      bool   // another post of the review is running
		again        bool   // the page posts the same drafts again once they went
		startErr     string // an errors entry answering the start of the review
		startLost    bool   // the answer to the start of the review is lost
		refuse       string // an alias GitHub answers null for
		forbid       string // an alias GitHub refuses for want of permission
		threadsAt    string // the head GitHub puts line comments on
		submitErr    string // an errors entry answering the submit
		submitLost   bool   // the submit lands, but its answer is lost
		unanswered   bool   // GitHub answers nothing from the submit on
		deleteErr    bool
		editDuring   bool // the user edits the "file" draft and the text while it posts
		wantCode     int
		wantSent     []string
		wantError    string
		wantRefused  map[string]string // drafts a 409 names
		// Once posted, the drafts and text left, and the review's URL;
		// anything else leaves the review as it was.
		wantLeft     []string
		wantLeftBody string
		wantURL      string
		wantReviewed bool // the head is marked reviewed
	}{
		{
			name: "a review posts its comments, text and verdict, which leave dejadiff", event: "APPROVE", body: "looks good",
			wantCode: http.StatusOK, wantSent: slices.Concat(added, []string{`submit APPROVE "looks good"`}),
			wantLeft: []string{"stale", "later"}, wantURL: reviewURL, wantReviewed: true,
		},
		{
			name: "requesting changes marks the head reviewed", event: "REQUEST_CHANGES", body: "looks good",
			wantCode: http.StatusOK, wantSent: slices.Concat(added, []string{`submit REQUEST_CHANGES "looks good"`}),
			wantLeft: []string{"stale", "later"}, wantURL: reviewURL, wantReviewed: true,
		},
		{
			name: "what changed while it posted stays: an edited draft and text", body: "looks good", editDuring: true,
			wantCode: http.StatusOK, wantSent: slices.Concat(added, []string{`submit COMMENT "looks good"`}),
			wantLeft: []string{"file", "stale", "later"}, wantLeftBody: "edited text", wantURL: reviewURL,
		},
		{
			name: "a comment on your own pull request goes", own: true, body: "looks good",
			wantCode: http.StatusOK, wantSent: slices.Concat(added, []string{`submit COMMENT "looks good"`}),
			wantLeft: []string{"stale", "later"}, wantURL: reviewURL,
		},
		{
			name: "approving your own pull request is refused before anything is written", own: true, event: "APPROVE",
			wantCode: http.StatusBadRequest, wantSent: []string{"read"}, wantError: "your own pull request",
		},
		{
			name: "a review pending on GitHub stops it", pending: true,
			wantCode: http.StatusConflict, wantSent: []string{"read"}, wantError: "you have a review pending on GitHub",
		},
		{
			name: "a head dejadiff has not synced stops it", head: other,
			wantCode: http.StatusConflict, wantSent: []string{"read"}, wantError: "pushed to since dejadiff synced it",
		},
		{name: "a head the page did not show stops it before GitHub is asked", shown: other, wantCode: http.StatusConflict, wantError: "pushed to since dejadiff synced it"},
		{name: "a post without the head it is of is refused", shown: "HEAD", wantCode: http.StatusBadRequest, wantError: "expected the head the review is of"},
		{
			name: "a removed line counted in the merge base GitHub's base moved away from stops it", base: moved, drafts: []string{"line", "left"},
			wantCode: http.StatusConflict, wantSent: []string{"read"},
			wantRefused: map[string]string{"left": "GitHub's diff of a.go starts at another merge base than the one dejadiff shows: comment on the right side or on the file"},
		},
		{
			name: "a changed line of the head goes on the base GitHub moved to", base: moved, drafts: []string{"line"},
			wantCode: http.StatusOK, wantSent: slices.Concat(added[:3], []string{`submit COMMENT ""`}),
			wantLeft: []string{"left", "file", "reply", "stale", "later"}, wantLeftBody: "looks good", wantURL: reviewURL,
		},
		{name: "a post while another of the review runs stops it", running: true, wantCode: http.StatusConflict, wantError: "the review is being posted already"},
		{name: "drafts an earlier post took out stop a second post before GitHub is asked", again: true, wantCode: http.StatusConflict, wantError: "the review changed"},
		{
			name:   "a comment on a version of the file the head no longer has stops it before anything is written",
			drafts: []string{"line", "stale"}, wantCode: http.StatusConflict, wantSent: []string{"read"},
			wantRefused: map[string]string{"stale": "a.go changed since the comment was written"},
		},
		{
			name: "a review started on GitHub meanwhile stops it", startErr: `{"type":"UNPROCESSABLE","path":["addPullRequestReview"],"message":"User can only have one pending review per pull request"}`,
			wantCode: http.StatusConflict, wantSent: start, wantError: "you have a review pending on GitHub",
		},
		{
			name: "a token that may not write is told what it takes", startErr: `{"type":"FORBIDDEN","path":["addPullRequestReview"],"message":"Resource not accessible by personal access token"}`,
			wantCode: http.StatusForbidden, wantSent: start,
			wantError: "GitHub did not let the token post the review: Resource not accessible by personal access token; posting a review takes the repo scope",
		},
		{
			name: "a start of the review whose answer got lost says it may be pending on GitHub", startLost: true,
			wantCode: http.StatusBadGateway, wantSent: start, wantError: "GitHub may have started the review anyway",
		},
		{
			name: "a line comment GitHub does not take is named, and the review is deleted", refuse: "a0",
			wantCode: http.StatusConflict, wantSent: slices.Concat(added, []string{"delete"}),
			wantRefused: map[string]string{"line": "GitHub did not take it"},
		},
		{
			name: "a comment GitHub refuses for want of permission deletes the review", forbid: "a2",
			wantCode: http.StatusForbidden, wantSent: slices.Concat(added, []string{"delete"}), wantError: "Resource not accessible by integration",
		},
		{
			name: "a line comment GitHub put on a newer head deletes the review", threadsAt: other,
			wantCode: http.StatusConflict, wantSent: slices.Concat(added, []string{"delete"}), wantError: "pushed to since dejadiff synced it",
		},
		{
			name: "a submit whose answer got lost is posted all the same", body: "looks good", submitLost: true,
			wantCode: http.StatusOK, wantSent: slices.Concat(added, []string{`submit COMMENT "looks good"`, "state"}),
			wantLeft: []string{"stale", "later"}, wantURL: reviewURL,
		},
		{
			name: "a submit GitHub refuses deletes the review and keeps the drafts", submitErr: `{"type":"UNPROCESSABLE","message":"Could not comment for pull request review"}`,
			wantCode: http.StatusBadGateway, wantSent: slices.Concat(added, []string{`submit COMMENT ""`, "state", "delete"}),
			wantError: "Could not comment for pull request review",
		},
		{
			name: "a review left pending on GitHub says so", submitErr: `{"type":"UNPROCESSABLE","message":"Could not comment for pull request review"}`, deleteErr: true,
			wantCode: http.StatusBadGateway, wantSent: slices.Concat(added, []string{`submit COMMENT ""`, "state", "delete", "state"}),
			wantError: "a pending review was left on GitHub: discard it there",
		},
		{
			name: "a submit GitHub never says the fate of says so", unanswered: true,
			wantCode: http.StatusBadGateway, wantSent: slices.Concat(added, []string{`submit COMMENT ""`, "state", "delete", "state"}),
			wantError: "GitHub did not say whether it took the review: look at the pull request on GitHub before posting again",
		},
		{name: "nothing to post is refused", drafts: []string{}, wantCode: http.StatusBadRequest, wantError: "nothing to post"},
		{name: "a draft listed but gone stops it", drafts: []string{"line", "gone"}, wantCode: http.StatusConflict, wantError: "the review changed"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *PR) {
				*p = PR{PRRef: ref, Revisions: []Revision{{N: 1, SHA: head, Base: base}}, Review: review}
			}); err != nil {
				t.Fatal(err)
			}
			var sent []string
			state := "" // the review dejadiff started on GitHub: none yet
			gh := fakeGitHub(t, func(query string, vars map[string]any) string {
				switch {
				case strings.Contains(query, "viewerDidAuthor"):
					sent = append(sent, "read")
					pending := ""
					if tt.pending {
						pending = `{"viewerDidAuthor":true}`
					}
					return fmt.Sprintf(`{"data":{"repository":{"pullRequest":{"id":"PR_1","headRefOid":%q,"baseRefOid":%q,"viewerDidAuthor":%t,"reviews":{"nodes":[%s]}}}}}`,
						cmp.Or(tt.head, head), cmp.Or(tt.base, base), tt.own, pending)
				case strings.Contains(query, "addPullRequestReview("):
					sent = append(sent, fmt.Sprintf("start %v at %v", vars["id"], vars["head"]))
					switch {
					case tt.startLost:
						return "502 Bad Gateway"
					case tt.startErr != "":
						return `{"data":{"addPullRequestReview":null},"errors":[` + tt.startErr + `]}`
					}
					state = "PENDING"
					return `{"data":{"addPullRequestReview":{"pullRequestReview":{"id":"PRR_1"}}}}`
				case strings.Contains(query, "submitPullRequestReview("):
					sent = append(sent, fmt.Sprintf("submit %v %q", vars["event"], vars["body"]))
					if tt.editDuring {
						if _, err := store.Update(ref.Key(), func(p *PR) { p.editDraft("file", "edited"); p.Review.Body = "edited text" }); err != nil {
							t.Error(err)
						}
					}
					switch {
					case tt.unanswered:
						return "502 Bad Gateway"
					case tt.submitLost:
						state = "COMMENTED"
						return `{"errors":[{"message":"Something went wrong while executing your query. This may be the result of a timeout"}]}`
					case tt.submitErr != "":
						return `{"data":{"submitPullRequestReview":null},"errors":[` + tt.submitErr + `]}`
					}
					state = "COMMENTED"
					return `{"data":{"submitPullRequestReview":{"pullRequestReview":{"url":"` + reviewURL + `"}}}}`
				case strings.Contains(query, "node(id: $id)"):
					sent = append(sent, "state")
					switch {
					case tt.unanswered:
						return "502 Bad Gateway"
					case state == "":
						return `{"data":{"node":null},"errors":[{"type":"NOT_FOUND","path":["node"],"message":"Could not resolve to a node"}]}`
					}
					return `{"data":{"node":{"state":"` + state + `","url":"` + reviewURL + `"}}}`
				case strings.Contains(query, "deletePullRequestReview("):
					sent = append(sent, "delete")
					if tt.deleteErr || tt.unanswered {
						return `{"data":{"deletePullRequestReview":null},"errors":[{"message":"Something went wrong"}]}`
					}
					state = ""
					return `{"data":{"deletePullRequestReview":{"pullRequestReview":{"id":"PRR_1"}}}}`
				}
				var answers, errs []string
				for _, m := range aliasRe.FindAllStringSubmatch(query, -1) {
					alias, field := "a"+m[1], m[2]
					if typ := "$" + alias + ": " + strings.ToUpper(field[:1]) + field[1:] + "Input!"; !strings.Contains(query, typ) {
						t.Errorf("%s is not declared as %s: %s", alias, typ, query)
					}
					in, _ := vars[alias].(map[string]any)
					if in["pullRequestReviewId"] != "PRR_1" {
						t.Errorf("%s goes to review %v, want PRR_1", alias, in["pullRequestReviewId"])
					}
					var fields []string
					for _, k := range slices.Sorted(maps.Keys(in)) {
						if k != "pullRequestReviewId" {
							fields = append(fields, fmt.Sprintf("%s=%v", k, in[k]))
						}
					}
					kind := map[string]string{"addPullRequestReviewThread": "thread", "addPullRequestReviewThreadReply": "reply"}[field]
					sent = append(sent, kind+" "+strings.Join(fields, " "))
					switch {
					case alias == tt.forbid:
						errs = append(errs, `{"type":"FORBIDDEN","path":["`+alias+`"],"message":"Resource not accessible by integration"}`)
						answers = append(answers, `"`+alias+`":null`)
					case alias == tt.refuse:
						answers = append(answers, `"`+alias+`":{"thread":null}`)
					case kind == "reply":
						answers = append(answers, `"`+alias+`":{"comment":{"id":"C_1"}}`)
					default:
						answers = append(answers, fmt.Sprintf(`%q:{"thread":{"id":"PRRT_2","pullRequest":{"headRefOid":%q}}}`, alias, cmp.Or(tt.threadsAt, head)))
					}
				}
				return `{"data":{` + strings.Join(answers, ",") + `},"errors":[` + strings.Join(errs, ",") + `]}`
			})
			drafts := listed
			if tt.drafts != nil {
				drafts = tt.drafts
			}
			tracker := &Tracker{gh: gh, store: store, reposDir: reposDir}
			if tt.running {
				tracker.posting.Store(ref.Key(), true)
			}
			post := func() *httptest.ResponseRecorder {
				body, _ := json.Marshal(map[string]any{"event": cmp.Or(tt.event, "COMMENT"), "body": tt.body, "drafts": drafts, "head": cmp.Or(tt.shown, head)})
				req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/review/submit", bytes.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				NewServer(tracker, store).Handler().ServeHTTP(rec, req)
				return rec
			}
			if tt.again {
				post()
				sent = nil
			}
			before, _ := store.Get(ref.Key())
			rec := post()

			if rec.Code != tt.wantCode {
				t.Fatalf("status %d, want %d: %s", rec.Code, tt.wantCode, rec.Body)
			}
			if !slices.Equal(sent, tt.wantSent) {
				t.Errorf("GitHub got\n%q\nwant\n%q", sent, tt.wantSent)
			}
			var resp struct {
				Review Review
				URL    string
				Error  string
				Drafts map[string]string
				PR     PR
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(resp.Error, tt.wantError) || !maps.Equal(resp.Drafts, tt.wantRefused) {
				t.Errorf("error %q naming %v, want %q naming %v", resp.Error, resp.Drafts, tt.wantError, tt.wantRefused)
			}
			ids := func(r Review) []string {
				var ids []string
				for _, d := range r.Drafts {
					ids = append(ids, d.ID)
				}
				return ids
			}
			reloaded, err := LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := reloaded.Get(ref.Key())
			wantReviewed := ""
			if tt.wantReviewed {
				wantReviewed = head
			}
			if got.Reviewed != wantReviewed {
				t.Errorf("reviewed %q, want %q", got.Reviewed, wantReviewed)
			}
			if rec.Code != http.StatusOK {
				if !reflect.DeepEqual(got.Review, before.Review) {
					t.Errorf("review %+v, want it unchanged", got.Review)
				}
				return
			}
			if !slices.Equal(ids(got.Review), tt.wantLeft) || got.Review.Body != tt.wantLeftBody {
				t.Errorf("left %q and text %q, want %q and %q", ids(got.Review), got.Review.Body, tt.wantLeft, tt.wantLeftBody)
			}
			if !reflect.DeepEqual(resp.Review, got.Review) || resp.URL != tt.wantURL || resp.PR.Reviewed != got.Reviewed {
				t.Errorf("answered %+v at %q marking %q, want %+v at %q marking %q", resp.Review, resp.URL, resp.PR.Reviewed, got.Review, tt.wantURL, got.Reviewed)
			}
		})
	}
}
