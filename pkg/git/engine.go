package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"

	"github.com/alessio-perugini/dejadiff/pkg/ansi"
)

// Diff engines: the built-in renderer in the browser, or an external tool
// whose terminal output replaces it file by file.
const (
	EngineBuiltin    = "builtin"
	EngineDifftastic = "difftastic"
	EngineDelta      = "delta"
)

// EngineCommands are the programs behind the external engines.
var EngineCommands = map[string]string{EngineDifftastic: "difft", EngineDelta: "delta"}

// DeltaSyntaxThemes are the syntax themes, built into delta, that the diff
// themes of the page colour delta's output with (DELTA_SYNTAX in app.js).
var DeltaSyntaxThemes = map[string]bool{"Coldark-Cold": true, "Coldark-Dark": true, "ansi": true}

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
	for name, command := range EngineCommands {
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
		if section == "" || len(section) > maxEngineSection || BinarySection(section) {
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
			html := ansi.HTML(text)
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
		oldPath, newPath := SectionPaths(section)
		paths := []string{newPath}
		if oldPath != newPath {
			paths = []string{oldPath, newPath}
		}
		specs, loose := pathspecs(paths)
		if loose {
			// Its answer is drawn text, which cannot be told apart by file.
			return "", errors.New("difftastic cannot be given this file's name here: it is not UTF-8")
		}
		env := []string{"GIT_LITERAL_PATHSPECS=0", "DFT_COLOR=always", "DFT_DISPLAY=" + display,
			"DFT_WIDTH=" + strconv.Itoa(o.Width), "DFT_BACKGROUND=" + background}
		// A pair pairMoved made is a rename at any likeness; the two paths
		// alone pair nothing else.
		args := append([]string{"-c", "diff.external=difft", "diff", "--ext-diff", renameFlag(DiffOptions{AnyRename: oldPath != newPath}), "--max-depth=0", from, to, "--"},
			specs...)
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

// DiffSections splits a unified diff into its files, in order, each
// starting at its "diff --git" line.
func DiffSections(diff string) []string {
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

func BinarySection(section string) bool {
	return strings.Contains(section, "\nBinary files ") || strings.Contains(section, "\nGIT binary patch")
}

// SectionPaths reads the old and new path of a file of a unified diff, from
// its rename, ---/+++ or diff --git lines. An added or deleted file has the
// same path on both sides.
func SectionPaths(section string) (oldPath, newPath string) {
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
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		s = unquoteC(s[1 : len(s)-1])
	}
	return strings.TrimPrefix(s, prefix)
}

// cEscapes maps the letter of an escape git writes in a quoted path to its byte.
var cEscapes = map[byte]byte{'a': '\a', 'b': '\b', 't': '\t', 'n': '\n', 'v': '\v', 'f': '\f', 'r': '\r', '"': '"', '\\': '\\'}

// unquoteC undoes git's C quoting of a path, byte by byte: the escapes of
// cEscapes and \ooo octal ones. Every other byte stays as it is, so a byte
// that is not UTF-8, which git leaves raw with core.quotePath=false, does
// not turn into U+FFFD as with strconv.Unquote.
func unquoteC(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '\\' && i+1 < len(s) {
			if e, ok := cEscapes[s[i+1]]; ok {
				c = e
				i++
			} else if n, err := strconv.ParseUint(s[i+1:min(i+4, len(s))], 8, 8); err == nil && i+4 <= len(s) {
				c = byte(n)
				i += 3
			}
		}
		b.WriteByte(c)
	}
	return b.String()
}
