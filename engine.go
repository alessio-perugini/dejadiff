package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
)

// Diff engines: the built-in renderer in the browser, or an external tool
// whose terminal output replaces it file by file.
const (
	EngineBuiltin    = "builtin"
	EngineDifftastic = "difftastic"
	EngineDelta      = "delta"
)

// engineCommands are the programs behind the external engines.
var engineCommands = map[string]string{EngineDifftastic: "difft", EngineDelta: "delta"}

// deltaThemes are the syntax themes, built into delta, that go with the diff
// themes of the page. The Coldark ones keep the most code readable; a diff
// theme named after a theme takes that one.
var deltaThemes = map[string]string{
	"light":           "Coldark-Cold",
	"light-hc":        "Coldark-Cold",
	"dark":            "Coldark-Dark",
	"dark-dimmed":     "Coldark-Dark",
	"dark-hc":         "Coldark-Dark",
	"solarized-light": "Solarized (light)",
	"solarized-dark":  "Solarized (dark)",
	"dracula":         "Dracula",
}

const (
	// maxEngineSection leaves huge files, generated ones mostly, to the
	// built-in renderer: the external engines get slow on them.
	maxEngineSection = 256 << 10
	engineWorkers    = 4
)

// Engines tells which diff engines are installed. It looks them up on every
// call, so installing one needs no restart.
func Engines() map[string]bool {
	found := map[string]bool{EngineBuiltin: true}
	for name, command := range engineCommands {
		_, err := exec.LookPath(command)
		found[name] = err == nil
	}
	return found
}

// RenderOptions is how an external engine lays a diff out.
type RenderOptions struct {
	Engine      string
	Split       bool // side by side
	Width       int  // terminal columns
	Dark        bool
	SyntaxTheme string // delta's, "" for its default
}

// Render runs an external engine on files of the diff from..to, each given
// as its unified diff, and returns the engine's output as HTML in the same
// order. A file left to the built-in renderer (empty, binary, too large,
// failed) is nil, with an error when the engine failed on it.
func (r *Repo) Render(ctx context.Context, from, to string, sections []string, o RenderOptions) ([]*string, []error) {
	out := make([]*string, len(sections))
	errs := make([]error, len(sections))
	sem := make(chan struct{}, engineWorkers)
	var wg sync.WaitGroup
	for i, section := range sections {
		if section == "" || len(section) > maxEngineSection || binarySection(section) {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() { <-sem; wg.Done() }()
			text, err := r.renderSection(ctx, from, to, section, o)
			if err != nil {
				errs[i] = err
				return
			}
			html := ansiHTML(text)
			out[i] = &html
		}()
	}
	wg.Wait()
	return out, errs
}

func (r *Repo) renderSection(ctx context.Context, from, to, section string, o RenderOptions) (string, error) {
	background := "light"
	if o.Dark {
		background = "dark"
	}
	switch o.Engine {
	case EngineDelta:
		args := []string{"--no-gitconfig", "--paging=never", "--true-color=always", "--width=" + strconv.Itoa(o.Width),
			"--file-style=omit", "--file-decoration-style=none", "--line-numbers", "--" + background,
			// Line numbers in colours the page's theme sets, readable on its background.
			"--line-numbers-zero-style=dim", "--line-numbers-minus-style=red", "--line-numbers-plus-style=green"}
		if o.Split {
			args = append(args, "--side-by-side")
		}
		if o.SyntaxTheme != "" {
			args = append(args, "--syntax-theme="+o.SyntaxTheme)
		}
		return runEngine(ctx, "delta", args, strings.NewReader(section))
	case EngineDifftastic:
		display := "inline"
		if o.Split {
			display = "side-by-side"
		}
		oldPath, newPath := sectionPaths(section)
		paths := []string{newPath}
		if oldPath != newPath {
			paths = []string{oldPath, newPath}
		}
		env := []string{"GIT_LITERAL_PATHSPECS=1", "DFT_COLOR=always", "DFT_DISPLAY=" + display,
			"DFT_WIDTH=" + strconv.Itoa(o.Width), "DFT_BACKGROUND=" + background}
		args := append([]string{"-c", "diff.external=difft", "diff", "--ext-diff", "--find-renames", "--max-depth=0", from, to, "--"}, paths...)
		out, err := r.run(ctx, env, nil, args...)
		// difftastic starts with its own header line; the page has one already.
		_, body, _ := strings.Cut(string(out), "\n")
		return body, err
	}
	return "", fmt.Errorf("unknown diff engine %q", o.Engine)
}

func runEngine(ctx context.Context, name string, args []string, stdin io.Reader) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...) // #nosec G204 G702 -- a fixed engine binary with arguments built here.
	cmd.Env = os.Environ()
	cmd.Stdin = stdin
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("%s: %w: %s", name, err, strings.TrimSpace(stderr.String()))
	}
	return string(out), nil
}

// diffSections splits a unified diff into its files, in order, each
// starting at its "diff --git" line.
func diffSections(diff string) []string {
	var sections []string
	for diff != "" {
		next := strings.Index(diff[1:], "\ndiff --git ")
		if next < 0 {
			return append(sections, diff)
		}
		sections = append(sections, diff[:next+2])
		diff = diff[next+2:]
	}
	return sections
}

func binarySection(section string) bool {
	return strings.Contains(section, "\nBinary files ") || strings.Contains(section, "\nGIT binary patch")
}

// sectionPaths reads the old and new path of a file of a unified diff, from
// its rename, ---/+++ or diff --git lines. An added or deleted file has the
// same path on both sides.
func sectionPaths(section string) (oldPath, newPath string) {
	for line := range strings.SplitSeq(section, "\n") {
		if strings.HasPrefix(line, "@@") {
			break
		}
		switch {
		case strings.HasPrefix(line, "rename from "), strings.HasPrefix(line, "copy from "):
			_, from, _ := strings.Cut(line, " from ")
			oldPath = diffPath(from, "")
		case strings.HasPrefix(line, "rename to "), strings.HasPrefix(line, "copy to "):
			_, to, _ := strings.Cut(line, " to ")
			newPath = diffPath(to, "")
		case strings.HasPrefix(line, "--- ") && oldPath == "":
			oldPath = diffPath(line[4:], "a/")
		case strings.HasPrefix(line, "+++ ") && newPath == "":
			newPath = diffPath(line[4:], "b/")
		}
	}
	if oldPath == "" && newPath == "" {
		// No ---/+++ lines (mode change only): "diff --git a/X b/X".
		header, _, _ := strings.Cut(section, "\n")
		rest := strings.TrimPrefix(header, "diff --git ")
		oldPath = diffPath(rest[:len(rest)/2], "a/")
		newPath = oldPath
	}
	if oldPath == "/dev/null" || oldPath == "" {
		oldPath = newPath
	}
	if newPath == "/dev/null" || newPath == "" {
		newPath = oldPath
	}
	return oldPath, newPath
}

// diffPath unquotes a path of a ---/+++ line and drops its a/ or b/ prefix.
func diffPath(s, prefix string) string {
	s = strings.TrimSuffix(s, "\t")
	if unquoted, err := strconv.Unquote(s); err == nil && strings.HasPrefix(s, `"`) {
		s = unquoted
	}
	return strings.TrimPrefix(s, prefix)
}
