// Package ocr reviews a diff with AI by running Open Code Review
// (https://open-codereview.ai), its ocr command, which asks the model
// provider it is configured with.
package ocr

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

const (
	command = "ocr"
	// killDelay is how long a cancelled ocr has to end by itself.
	killDelay = 5 * time.Second
	// maxStderr bounds the last lines of stderr kept to say why ocr failed.
	maxStderr = 5
)

// Comment is a finding of the review, on lines of the right side of the
// diff, or on the file when ocr could not tell its lines (StartLine 0).
type Comment struct {
	Path           string `json:"path"`
	Content        string `json:"content"`
	StartLine      int    `json:"start_line"`
	EndLine        int    `json:"end_line"`
	ExistingCode   string `json:"existing_code"`
	SuggestionCode string `json:"suggestion_code"`
}

// Result is what dejadiff reads of the JSON ocr review writes.
type Result struct {
	Status  string `json:"status"`
	Message string `json:"message"`
	LLM     struct {
		Provider string `json:"provider"`
		Model    string `json:"model"`
	} `json:"llm"`
	Summary struct {
		FilesReviewed int    `json:"files_reviewed"`
		TotalTokens   int    `json:"total_tokens"`
		Elapsed       string `json:"elapsed"`
	} `json:"summary"`
	Comments []Comment `json:"comments"`
}

// Installed tells whether ocr is on PATH. It looks it up on every call, so
// installing it needs no restart.
func Installed() bool {
	_, err := exec.LookPath(command)
	return err == nil
}

// Review reviews the diff from..to, two commits or trees of repo, with the
// model of choice, its provider reached as ask says; background
// tells the model what the change is for, and progress gets how far it is as
// it goes. When ocr fails on some files only, it returns the result
// of the others along with the error.
func Review(ctx context.Context, repo *git.Repo, from, to, background string, choice Choice, ask Ask, progress func(Progress)) (*Result, error) {
	tmp, err := os.MkdirTemp("", "dejadiff-ocr-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	dir := filepath.Join(tmp, "repo")
	base, head, err := repo.Snapshot(ctx, dir, from, to)
	if err != nil {
		return nil, err
	}

	args := append([]string{"review", "--repo=" + dir, "--from=" + base, "--to=" + head, "--format=json", "--background=" + background}, choice.args()...)
	cmd := exec.CommandContext(ctx, command, args...) // #nosec G204 -- a fixed command, its arguments never reach a shell.
	cmd.Dir = dir
	cmd.Env = append(environ(os.Environ()), ask.env()...)
	// The npm launcher of ocr passes on a SIGTERM, not a SIGINT; Windows has
	// neither.
	cmd.Cancel = func() error {
		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil && !errors.Is(err, os.ErrProcessDone) {
			return cmd.Process.Kill()
		}
		return nil
	}
	cmd.WaitDelay = killDelay
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	pr, pw := io.Pipe()
	cmd.Stderr = pw
	f := newFollower(filepath.Base(tmp), progress)
	said := make(chan []string)
	go func() { said <- readLines(pr, f.line) }()
	done, followed := make(chan struct{}), make(chan struct{})
	go func() { defer close(followed); f.follow(done) }()
	runErr := cmd.Run()
	_ = pw.Close()
	close(done)
	<-followed
	last := <-said

	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if runErr != nil {
		runErr = fmt.Errorf("ocr: %w: %s", runErr, strings.Join(last, "\n"))
		// ocr's own words only say that every file failed: why is in its log.
		if f.p.failure != "" {
			runErr = fmt.Errorf("%w\nError: %s", runErr, f.p.failure)
		}
	}
	var res Result
	if err := json.Unmarshal(stdout.Bytes(), &res); err != nil {
		if runErr != nil {
			return nil, runErr
		}
		return nil, fmt.Errorf("ocr wrote no review dejadiff can read: %w", err)
	}
	return &res, runErr
}

// readLines hands each line of r to line and returns the last ones.
func readLines(r io.Reader, line func(string)) []string {
	var last []string
	br := bufio.NewReader(r)
	for {
		s, err := br.ReadString('\n')
		if s = strings.TrimSpace(s); s != "" {
			line(s)
			last = append(last, s)
			last = last[max(0, len(last)-maxStderr):]
		}
		if err != nil {
			return last
		}
	}
}

// environ is env without what ocr has no use for: the GitHub token dejadiff
// may run with, and the variables that would point its git elsewhere.
func environ(env []string) []string {
	return slices.DeleteFunc(env, func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return slices.Contains([]string{"GH_TOKEN", "GITHUB_TOKEN", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"}, name)
	})
}
