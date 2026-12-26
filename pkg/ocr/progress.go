package ocr

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// What a review has done so far. ocr says on stderr how many files it takes
// and which it leaves out, and writes every request, tool call and finished
// file to a log of the session as it goes, one JSON event a line
// (https://open-codereview.ai/docs/viewer): only what one of them says is
// shown, so without the log there is a count of files and no more.

// The states of a file of the review, in order.
const (
	FileReviewing = "reviewing" // the model has it
	FileChecking  = "checking"  // its findings are being checked
	FileDone      = "done"
	FileFailed    = "failed"
)

// maxSteps is how many of the latest steps a Progress holds.
const maxSteps = 8

// File is a file ocr reviews, listed once the model was sent it.
type File struct {
	Path     string `json:"path"`
	State    string `json:"state"`
	Findings int    `json:"findings,omitempty"` // once done
}

// Skipped is a file ocr leaves out, and why, in its words.
type Skipped struct {
	Path string `json:"path"`
	Why  string `json:"why"`
}

// Step is something the model did: read, diff, search, find or note, a
// finding it may still drop; What is the path or the text.
type Step struct {
	Kind string    `json:"kind"`
	What string    `json:"what,omitempty"`
	At   time.Time `json:"at"`
}

// Progress is how far a review is.
type Progress struct {
	// Total is how many files ocr reviews, 0 until it said.
	Total   int       `json:"total,omitempty"`
	Files   []File    `json:"files,omitempty"`
	Skipped []Skipped `json:"skipped,omitempty"`
	Steps   []Step    `json:"steps,omitempty"` // the latest, oldest first
	Tokens  int       `json:"tokens,omitempty"`
	Model   string    `json:"model,omitempty"`

	// failure is what the model provider last refused a request with.
	failure string
}

var (
	countRe = regexp.MustCompile(`^\[ocr\] \d+ file\(s\) changed, reviewing (\d+) in `)
	skipRe  = regexp.MustCompile(`^\[ocr\] Skipping (.+?)(?: — (.+)| \(~\d+ tokens exceeds .*\))$`)
)

// steps are the tools of ocr's model, by their name, as a kind of Step and
// the argument that says on what.
var steps = map[string][2]string{
	"file_read":      {"read", "file_path"},
	"file_read_diff": {"diff", "path_array"},
	"code_search":    {"search", "search_text"},
	"file_find":      {"find", "query_name"},
	"code_comment":   {"note", "path"},
}

// follower gathers the progress of a review and hands it on as it changes.
type follower struct {
	mu   sync.Mutex
	p    Progress
	tell func(Progress)

	log  string // the session's log, a pattern until found
	at   int64  // how much of it was read
	rest []byte // the start of a line not whole yet
}

// newFollower follows the review run in the directory name, whose log goes in
// a directory named after it.
func newFollower(name string, tell func(Progress)) *follower {
	return &follower{tell: tell, log: filepath.Join(home(), "sessions", "*"+name+"*", "*.jsonl")}
}

// send hands on a copy: the next change leaves it alone.
func (f *follower) send() {
	p := f.p
	p.Files, p.Skipped, p.Steps = slices.Clone(p.Files), slices.Clone(p.Skipped), slices.Clone(p.Steps)
	f.tell(p)
}

// line reads a line of stderr.
func (f *follower) line(s string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if m := countRe.FindStringSubmatch(s); m != nil {
		f.p.Total, _ = strconv.Atoi(m[1])
	} else if m := skipRe.FindStringSubmatch(s); m != nil {
		why := m[2]
		if why == "" {
			why = "too large"
		}
		f.p.Skipped = append(f.p.Skipped, Skipped{Path: m[1], Why: why})
	} else {
		return
	}
	f.send()
}

// follow reads the log until done closes, and once more then.
func (f *follower) follow(done <-chan struct{}) {
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			f.read()
		case <-done:
			f.read()
			return
		}
	}
}

// read takes in what the log got since. It is a view of the review, which
// goes on without it: what cannot be read is left out.
func (f *follower) read() {
	if strings.Contains(f.log, "*") {
		found, _ := filepath.Glob(f.log)
		if len(found) == 0 {
			return
		}
		f.log = found[0]
	}
	file, err := os.Open(f.log) // #nosec G304 -- found in ocr's own directory.
	if err != nil {
		return
	}
	defer func() { _ = file.Close() }()
	if _, err := file.Seek(f.at, io.SeekStart); err != nil {
		return
	}
	data, _ := io.ReadAll(file)
	if len(data) == 0 {
		return
	}
	f.at += int64(len(data))
	data = append(f.rest, data...)
	end := bytes.LastIndexByte(data, '\n') + 1
	f.rest = slices.Clone(data[end:])

	f.mu.Lock()
	defer f.mu.Unlock()
	for line := range bytes.Lines(data[:end]) {
		f.event(line)
	}
	f.send()
}

// event takes in an event of the log. filePath is the file, or the files
// joined by commas, that the model reviews together.
func (f *follower) event(line []byte) {
	var e struct {
		Type      string            `json:"type"`
		Model     string            `json:"model"`
		FilePath  string            `json:"filePath"`
		TaskType  string            `json:"taskType"`
		Error     string            `json:"error"`
		ToolName  string            `json:"tool_name"`
		Arguments json.RawMessage   `json:"arguments"`
		Comments  []json.RawMessage `json:"comments"`
		Timestamp time.Time         `json:"timestamp"`
		Usage     struct {
			Prompt     int `json:"prompt_tokens"`
			Completion int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(line, &e) != nil {
		return
	}
	switch e.Type {
	case "session_start":
		f.p.Model = e.Model
	case "llm_request":
		switch e.TaskType {
		case "plan_task", "main_task":
			f.set(strings.Split(e.FilePath, ","), FileReviewing, 0)
		case "review_filter_task":
			f.set(strings.Split(e.FilePath, ","), FileChecking, 0)
		}
	case "llm_error":
		// Without its groups a review goes on, file by file.
		if e.TaskType != "grouping_task" {
			f.p.failure = strings.TrimSpace(e.Error)
		}
	case "llm_response":
		f.p.Tokens += e.Usage.Prompt + e.Usage.Completion
	case "tool_call":
		if s, ok := steps[e.ToolName]; ok {
			f.p.Steps = append(f.p.Steps, Step{Kind: s[0], What: argument(e.Arguments, s[1]), At: e.Timestamp})
			f.p.Steps = f.p.Steps[max(0, len(f.p.Steps)-maxSteps):]
		}
	case "review_item_done", "review_item_reused":
		f.set([]string{e.FilePath}, FileDone, len(e.Comments))
	case "review_item_failed":
		f.set([]string{e.FilePath}, FileFailed, 0)
	}
}

// set puts files in a state; one that ended stays so.
func (f *follower) set(paths []string, state string, findings int) {
	for _, p := range paths {
		i := slices.IndexFunc(f.p.Files, func(x File) bool { return x.Path == p })
		if i < 0 {
			f.p.Files = append(f.p.Files, File{Path: p})
			i = len(f.p.Files) - 1
		}
		if was := f.p.Files[i].State; was != FileDone && was != FileFailed {
			f.p.Files[i].State, f.p.Files[i].Findings = state, findings
		}
	}
}

// argument is the argument name of a tool call, whose arguments the log has
// as an object or as its text: its first one when it is a list.
func argument(raw json.RawMessage, name string) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		raw = json.RawMessage(text)
	}
	var args map[string]any
	if json.Unmarshal(raw, &args) != nil {
		return ""
	}
	v := args[name]
	if list, ok := v.([]any); ok && len(list) > 0 {
		v = list[0]
	}
	s, _ := v.(string)
	if r := []rune(s); len(r) > 200 {
		s = string(r[:200]) + "…"
	}
	return s
}
