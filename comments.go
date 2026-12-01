package main

import (
	"cmp"
	"context"
	"maps"
	"path"
	"slices"
	"strings"
	"sync"
)

// commentStyle is how the files of some languages write a line that is all
// comment, as the POSIX extended regexes git's -I (--ignore-matching-lines)
// takes: git leaves out a change whose every removed and added line matches
// one of them. Every style takes blank lines too. A regex is matched against
// the line from its start, so a line that holds code before its comment is
// code.
type commentStyle struct {
	name  string
	lines []string
}

const (
	// lead is the indentation before a comment.
	lead = `^[[:space:]]*`
	// lowerLetters are spelled out rather than as a range, which some locales
	// stretch over the capitals, and so are letters.
	lowerLetters = "abcdefghijklmnopqrstuvwxyz"
	letters      = lowerLetters + "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	// blockBody is the text of a block comment that does not close it: no */.
	blockBody = `([^*]|\*+[^*/])*`
)

// blankLine is a line of whitespace alone. Git matches a regex against the
// line with its newline, and ^ matches after a newline too: ^[[:space:]]*$
// would match the empty end after any line's newline, so the regex takes
// one character, the newline or the last blank, before the end.
var blankLine = `^[[:blank:]]*[[:space:]]$`

// blockComments are the lines of a /* … */ comment: one with nothing after
// it, one that opens a block left open, and the lines of a block that start
// with a star, as in a doc comment, up to the */ that may close it. A
// block's lines that start otherwise are not told from code.
var blockComments = []string{
	lead + `/\*` + blockBody + `(\*+/|\**)[[:space:]]*$`,
	lead + `\*+(/|[[:space:]]` + blockBody + `(\*+/)?)?[[:space:]]*$`,
}

var (
	// slashComments are the C family's: a // line and a block's.
	slashComments = &commentStyle{name: "slash", lines: slices.Concat([]string{lead + `//`}, blockComments, []string{blankLine})}
	// goComments are slashComments but for the // lines that Go and its
	// tools read, which change how the code builds or is checked: a
	// directive, // and a word right after it (//go:build, //go:embed,
	// //go:generate, //export, //nolint), a // +build constraint and the
	// // # lines of a cgo preamble (// #include). Those are code, and so is
	// any // line with a lower-case letter or a digit right after the
	// slashes, which is how a directive is told: a comment has a space there.
	goComments = &commentStyle{name: "go", lines: slices.Concat([]string{
		lead + `//([[:space:]]*$|[^` + lowerLetters + `[:digit:]#+[:space:]]|[[:blank:]]+[^#+[:space:]])`,
	}, blockComments, []string{blankLine})}
	// dockerComments are a Dockerfile's: # lines, but for the parser
	// directives, # name=value (# syntax=docker/dockerfile:1, # escape=`),
	// which choose how the file is read and which builder reads it. A # line
	// in that form is code, wherever it is, and so is a #! line, as in
	// hashComments.
	dockerComments = &commentStyle{name: "docker", lines: []string{
		lead + `#[[:space:]]*$`,
		lead + `#[[:blank:]]*[^` + letters + `![:space:]]`,
		lead + `#[[:blank:]]*[` + letters + `]+([^` + letters + `=[:space:]]|[[:space:]]*$|[[:blank:]]+[^=[:space:]])`,
		blankLine,
	}}
	// hashComments start with #, but for a #! line, a Rust or PHP
	// attribute's #[, and a C preprocessor line, which are code: # and then
	// anything but a lower-case letter, or a lower-case word that is not
	// one of a preprocessor's.
	hashComments = &commentStyle{name: "hash", lines: []string{
		lead + `#([^[!` + lowerLetters + `]|$)`,
		lead + `#` + otherWord(preprocessorWords),
		blankLine,
	}}
	dashComments = &commentStyle{name: "dash", lines: []string{lead + `--`, blankLine}}
	semiComments = &commentStyle{name: "semi", lines: []string{lead + `;`, blankLine}}
)

// preprocessorWords are the directives of the C preprocessor, and of the
// languages that borrowed it, which a # line in a file of another style
// is never taken for a comment with.
var preprocessorWords = []string{"define", "elif", "else", "endif", "error", "if", "ifdef", "ifndef", "import", "include",
	"line", "pragma", "undef", "warning"}

// otherWord is a regex that matches, from its start, a word of lower-case
// letters that is none of words: it leaves every word of them at some
// letter, or ends where none of them does. The rest of the line does not
// matter, so it stops there. A POSIX regex has no lookahead to say "not
// these", so it is spelled out, a branch for each letter a word could
// continue with.
func otherWord(words []string) string {
	var branches []string
	var walk func(prefix string)
	walk = func(prefix string) {
		next := map[byte]bool{}
		whole := false
		for _, w := range words {
			switch {
			case w == prefix:
				whole = true
			case strings.HasPrefix(w, prefix):
				next[w[len(prefix)]] = true
			}
		}
		var others strings.Builder
		for _, c := range []byte(lowerLetters) {
			if !next[c] {
				others.WriteByte(c)
			}
		}
		if others.Len() > 0 {
			branches = append(branches, prefix+"["+others.String()+"]")
		}
		if prefix != "" && !whole {
			branches = append(branches, prefix+"([^"+lowerLetters+"]|$)")
		}
		for _, c := range slices.Sorted(maps.Keys(next)) {
			walk(prefix + string(c))
		}
	}
	walk("")
	return "(" + strings.Join(branches, "|") + ")"
}

// commentStyles are the comment styles of the files by their extension.
// Markdown and text files are not among them: what reads as a comment
// there is the text itself.
var commentStyles = func() map[string]*commentStyle {
	styles := map[string]*commentStyle{}
	for style, exts := range map[*commentStyle]string{
		slashComments:  "c h cc cpp cxx c++ hpp hh hxx h++ rs java kt kts swift js jsx mjs cjs ts tsx mts cts cs scala sc php dart",
		goComments:     "go",
		hashComments:   "py pyi pyw sh bash zsh ksh rb rake gemspec pl pm yaml yml toml mk r nix hcl tf tfvars",
		dockerComments: "dockerfile",
		dashComments:   "sql lua hs",
		semiComments:   "lisp lsp el clj cljs cljc edn scm rkt fnl ini",
	} {
		for ext := range strings.FieldsSeq(exts) {
			styles["."+ext] = style
		}
	}
	return styles
}()

// commentStyleOf is the comment style of a file by its name, nil for a
// file of none dejadiff knows.
func commentStyleOf(p string) *commentStyle {
	name := strings.ToLower(path.Base(gitPath(p)))
	switch {
	case name == "makefile" || name == "gnumakefile":
		return hashComments
	case name == "dockerfile" || name == "containerfile",
		strings.HasPrefix(name, "dockerfile.") || strings.HasPrefix(name, "containerfile."):
		return dockerComments
	}
	return commentStyles[path.Ext(name)]
}

// pairStyle is the comment style of a file of a diff by both of its paths:
// a file renamed to another style, or from one, has none, as its comments
// are told apart in neither.
func pairStyle(oldPath, newPath string) *commentStyle {
	style := commentStyleOf(newPath)
	if oldPath != newPath && commentStyleOf(oldPath) != style {
		return nil
	}
	return style
}

// commentFlags are the -I flags that leave out the comment changes of a
// style.
func commentFlags(style *commentStyle) []string {
	if style == nil {
		return nil
	}
	flags := make([]string, len(style.lines))
	for i, re := range style.lines {
		flags[i] = "-I" + re
	}
	return flags
}

// styleGroup is the files of a diff of one comment style, by their index.
type styleGroup struct {
	style *commentStyle
	files []int
}

// styleGroups splits the files of a diff by their comment style, a binary
// file in no style, in the order each style first comes.
func styleGroups(files []FileChange) []styleGroup {
	var groups []styleGroup
	for i, f := range files {
		var style *commentStyle
		if !f.Binary {
			style = pairStyle(f.Old, f.New)
		}
		k := slices.IndexFunc(groups, func(g styleGroup) bool { return g.style == style })
		if k < 0 {
			k = len(groups)
			groups = append(groups, styleGroup{style: style})
		}
		groups[k].files = append(groups[k].files, i)
	}
	return groups
}

// leaveOutComments counts the lines of the files of a diff again, as Changes
// listed them by o without IgnoreComments, leaving out the changes made only
// to comments and blank lines. Git's -I takes the same regexes for every file
// of a diff, while each language writes its comments its own way, so git
// counts the diff again for each comment style in it, side by side, with
// the style's regexes, and each file takes its counts from the run of its
// own style. Each run counts the whole diff, the files of other styles too,
// rather than the files of its style by their paths: the paths of a big
// diff would not fit on git's command line, and a path given to git names
// the files under a directory of that name too. So git pairs the renamed
// files as Changes did, and a run costs about what that listing did. A file
// of no style keeps its counts. Git leaves out a file whose every change it
// ignores, unless its mode changed too; an added or deleted file it keeps
// without a line, which goes too, as all it adds or deletes is comments.
// The files left out come back apart.
func (r *Repo) leaveOutComments(ctx context.Context, from, to string, o DiffOptions, files []FileChange) (kept, left []FileChange, err error) {
	groups := slices.DeleteFunc(styleGroups(files), func(g styleGroup) bool { return g.style == nil })
	counted := make([][]FileChange, len(groups))
	errs := make([]error, len(groups))
	var wg sync.WaitGroup
	for k, g := range groups {
		wg.Go(func() {
			run := o
			run.IgnoreComments, run.comments = false, g.style
			out, err := r.run(ctx, nil, nil, append(changesArgs(run, "--numstat"), from, to)...)
			if err == nil {
				counted[k], err = parseChanges(string(out))
			}
			errs[k] = err
		})
	}
	wg.Wait()
	gone := make([]bool, len(files))
	for k, g := range groups {
		if errs[k] != nil {
			return nil, nil, errs[k]
		}
		byPair := map[[2]string]FileChange{}
		for _, c := range counted[k] {
			byPair[[2]string{c.Old, c.New}] = c
		}
		for _, i := range g.files {
			f := &files[i]
			c, ok := byPair[[2]string{f.Old, f.New}]
			emptied := (f.Status == "A" || f.Status == "D") && c.Additions+c.Deletions == 0 && f.Additions+f.Deletions > 0
			if !ok || emptied {
				gone[i] = true
				continue
			}
			f.CommentLines = max(0, f.Additions+f.Deletions-c.Additions-c.Deletions)
			f.Additions, f.Deletions, f.Comments = c.Additions, c.Deletions, true
		}
	}
	kept = make([]FileChange, 0, len(files))
	for i, f := range files {
		if gone[i] {
			left = append(left, f)
		} else {
			kept = append(kept, f)
		}
	}
	return kept, left, nil
}

// diffPathsByStyle is DiffPaths with IgnoreComments: it lists the files the
// paths name as DiffPaths pairs them, diffs the paths again for each comment
// style among those files with the style's -I flags, as leaveOutComments
// counts them, and keeps from each run the patches of the files of its
// style, in the order git lists the files. Each run takes the paths it was
// given, not the files of its style alone, for the reasons leaveOutComments
// gives: so git pairs the files as it listed them, and a path that is a file
// on one side and a directory on the other does not bring the files under
// it twice. An added or deleted file that is not empty and keeps no hunk
// goes, as it leaves the list.
func (r *Repo) diffPathsByStyle(ctx context.Context, from, to string, paths []string, o DiffOptions) (string, error) {
	o.IgnoreComments = false
	files, err := r.diffFiles(ctx, from, to, paths, o)
	if err != nil {
		return "", err
	}
	groups := styleGroups(files)
	if len(groups) == 1 && groups[0].style == nil {
		return r.DiffPaths(ctx, from, to, paths, o)
	}
	order := make(map[[2]string]int, len(files))
	owner := make([]int, len(files)+1) // the run that draws each file
	for k, g := range groups {
		for _, i := range g.files {
			order[[2]string{gitPath(files[i].Old), gitPath(files[i].New)}] = i
			owner[i] = k
		}
	}
	// A patch of no file listed, which the same paths and options should
	// not give, is kept from the first run, last.
	at := func(section string) int {
		oldPath, newPath := sectionPaths(section)
		if i, ok := order[[2]string{oldPath, newPath}]; ok {
			return i
		}
		return len(files)
	}
	var sections []string
	for k, g := range groups {
		run := o
		run.comments = g.style
		out, err := r.DiffPaths(ctx, from, to, paths, run)
		if err != nil {
			return "", err
		}
		for _, section := range diffSections(out) {
			if i := at(section); owner[i] == k && (g.style == nil || i == len(files) || !emptied(files[i], section)) {
				sections = append(sections, section)
			}
		}
	}
	slices.SortStableFunc(sections, func(a, b string) int { return cmp.Compare(at(a), at(b)) })
	return strings.Join(sections, ""), nil
}

// emptyBlob is git's well-known id of an empty file.
const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"

// emptied tells the patch of an added or deleted file that is not empty but
// shows no line: -I left out every line it adds or deletes.
func emptied(f FileChange, section string) bool {
	switch {
	case strings.Contains(section, "\n@@") || binarySection(section):
		return false
	case f.Status == "A":
		return f.Blob != emptyBlob
	case f.Status == "D":
		return f.OldBlob != emptyBlob
	}
	return false
}

// diffFiles lists the files DiffPaths shows for paths by o, paired as it
// pairs them, without their patches.
func (r *Repo) diffFiles(ctx context.Context, from, to string, paths []string, o DiffOptions) ([]FileChange, error) {
	args := []string{"diff", "--no-ext-diff", "--no-abbrev", "-z", "--raw"}
	if o.NoRenames {
		args = append(args, "--no-renames")
	} else {
		args = append(args, renameFlag(o))
	}
	if o.PathsOnly {
		args = append(args, "--max-depth=0")
	}
	specs, loose := pathspecs(paths)
	out, err := r.run(ctx, []string{"GIT_LITERAL_PATHSPECS=0"}, nil, append(append(args, from, to, "--"), specs...)...)
	if err != nil {
		return nil, err
	}
	files, _, err := parseRaw(strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00"))
	if err == nil && loose { // a glob may have matched other files too
		files = slices.DeleteFunc(files, func(f FileChange) bool {
			return !slices.Contains(paths, gitPath(f.Old)) && !slices.Contains(paths, gitPath(f.New))
		})
	}
	return files, err
}
