package main

import (
	"bytes"
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// codeownersPaths are where GitHub looks for the CODEOWNERS file, in its
// order: the first one there counts.
var codeownersPaths = []string{".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"}

// maxCodeowners is the size over which GitHub does not read a CODEOWNERS file.
const maxCodeowners = 3 << 20

// ownerRe matches an owner as CODEOWNERS names one: @login, @org/team or an
// email address.
var ownerRe = regexp.MustCompile(`^(?:@[\w-]+(?:/[\w.-]+)?|[^@\s]+@[^@\s]+)$`)

// Codeowners is the CODEOWNERS file of a revision: who owns its files.
type Codeowners struct {
	Path   string `json:"path"`
	Commit string `json:"commit"`
	rules  []ownerRule
}

// OwnerRule is a line of a CODEOWNERS file, as the page shows it.
type OwnerRule struct {
	Line    int    `json:"line"`
	Pattern string `json:"pattern"`
}

// ownerRule owns the files its pattern matches for its owners, or leaves
// them without one when it names none.
type ownerRule struct {
	OwnerRule
	owners []string
	re     *regexp.Regexp
}

// Owners are the code owners of a file of a diff and the rules that name
// them: the last rule matching its path, one per path of a renamed file.
// Names is empty when those rules leave it without an owner.
type Owners struct {
	Names []string    `json:"names"`
	Rules []OwnerRule `json:"rules"`
}

// Codeowners reads the CODEOWNERS file of rev, from the first place GitHub
// looks that holds one; nil when there is none, or when it is too big for
// GitHub to read.
func (r *Repo) Codeowners(ctx context.Context, rev string) (*Codeowners, error) {
	var in strings.Builder
	for _, p := range codeownersPaths {
		in.WriteString(rev + ":" + p + "\n")
	}
	out, err := r.run(ctx, nil, strings.NewReader(in.String()), "cat-file", "--batch")
	if err != nil {
		return nil, err
	}
	// "<id> <type> <size>\n<contents>\n" for each, or "<name> missing\n".
	for _, p := range codeownersPaths {
		line, rest, ok := bytes.Cut(out, []byte("\n"))
		if !ok {
			return nil, fmt.Errorf("unexpected git cat-file output %q", out)
		}
		out = rest
		f := strings.Fields(string(line))
		if len(f) != 3 {
			continue
		}
		size, err := strconv.Atoi(f[2])
		if err != nil || size >= len(out) {
			return nil, fmt.Errorf("unexpected git cat-file answer %q", line)
		}
		text := string(out[:size])
		out = out[size+1:]
		switch {
		case f[1] != "blob":
		case size > maxCodeowners:
			return nil, nil
		default:
			return &Codeowners{Path: p, Commit: rev, rules: parseCodeowners(text)}, nil
		}
	}
	return nil, nil
}

// parseCodeowners reads the rules of a CODEOWNERS file: a pattern, then its
// owners up to a comment. Like GitHub, it skips the lines it cannot read: a
// pattern that negates or holds "***", a "#" escaped at its start, which
// GitHub does not take, or anything but owners after the pattern.
func parseCodeowners(text string) []ownerRule {
	var rules []ownerRule
	for i, line := range strings.Split(text, "\n") {
		fields := codeownersFields(line)
		if len(fields) == 0 || strings.HasPrefix(fields[0], "#") || strings.HasPrefix(fields[0], `\#`) {
			continue
		}
		pattern, owners := fields[0], fields[1:]
		if j := slices.IndexFunc(owners, func(o string) bool { return strings.HasPrefix(o, "#") }); j >= 0 {
			owners = owners[:j]
		}
		if strings.HasPrefix(pattern, "!") || strings.Contains(pattern, "***") || strings.Trim(pattern, "/") == "" ||
			slices.ContainsFunc(owners, func(o string) bool { return !ownerRe.MatchString(o) }) {
			continue
		}
		re, err := patternRegexp(pattern)
		if err != nil {
			continue
		}
		rules = append(rules, ownerRule{OwnerRule: OwnerRule{Line: i + 1, Pattern: pattern}, owners: owners, re: re})
	}
	return rules
}

// codeownersFields splits a line of CODEOWNERS at its spaces, but not at
// one escaped with a backslash, which belongs to the pattern.
func codeownersFields(line string) []string {
	var fields []string
	var field strings.Builder
	escaped := false
	for _, c := range line {
		switch {
		case escaped:
			escaped = false
		case c == '\\':
			escaped = true
		case c == ' ' || c == '\t' || c == '\r':
			if field.Len() > 0 {
				fields = append(fields, field.String())
				field.Reset()
			}
			continue
		}
		field.WriteRune(c)
	}
	if field.Len() > 0 {
		fields = append(fields, field.String())
	}
	return fields
}

// patternRegexp turns a CODEOWNERS pattern into a regexp of the paths it
// owns, as GitHub reads gitignore patterns there. One with a slash at the
// start or in the middle goes from the top of the repository, any other
// from any directory. One ending in a slash owns what is under a directory,
// any other the file or what is under the directory, except that one ending
// in "/*" owns only the files right in its directory, unlike in gitignore.
// "*" stands for any part of a name, "**" for any directories, "?" for one
// character, and a backslash keeps the next character as it is.
func patternRegexp(pattern string) (*regexp.Regexp, error) {
	trimmed := strings.TrimSuffix(pattern, "/")
	segs := strings.Split(strings.TrimPrefix(trimmed, "/"), "/")
	var b strings.Builder
	b.WriteString(`\A`)
	if !strings.Contains(trimmed, "/") {
		b.WriteString(`(?:.*/)?`)
	}
	for i, seg := range segs {
		last := i == len(segs)-1
		switch {
		case seg == "**" && last:
			b.WriteString(`.*`)
		case seg == "**":
			b.WriteString(`(?:.*/)?`)
		default:
			writeGlob(&b, seg)
			if !last {
				b.WriteString("/")
			}
		}
	}
	switch {
	case strings.HasSuffix(pattern, "/"):
		b.WriteString("/")
	case strings.Contains(trimmed, "/") && segs[len(segs)-1] == "*":
		b.WriteString(`\z`)
	default:
		b.WriteString(`(?:/|\z)`)
	}
	return regexp.Compile(b.String())
}

// writeGlob writes the regexp of a part of a pattern between slashes.
func writeGlob(b *strings.Builder, glob string) {
	escaped := false
	for _, c := range glob {
		switch {
		case escaped:
			escaped = false
			b.WriteString(regexp.QuoteMeta(string(c)))
		case c == '\\':
			escaped = true
		case c == '*':
			b.WriteString(`[^/]*`)
		case c == '?':
			b.WriteString(`[^/]`)
		default:
			b.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
}

// match is the rule that owns a path: the last one matching it, or nil.
func (c *Codeowners) match(path string) *ownerRule {
	for i := len(c.rules) - 1; i >= 0; i-- {
		if c.rules[i].re.MatchString(path) {
			return &c.rules[i]
		}
	}
	return nil
}

// mark sets Owners on the files of a diff a rule owns, by either path of a
// renamed one.
func (c *Codeowners) mark(files []FileChange) {
	for i := range files {
		f := &files[i]
		f.Owners = nil
		for _, p := range slices.Compact([]string{f.Old, f.New}) {
			r := c.match(gitPath(p))
			if r == nil || f.Owners != nil && slices.Contains(f.Owners.Rules, r.OwnerRule) {
				continue
			}
			if f.Owners == nil {
				f.Owners = &Owners{Names: []string{}}
			}
			f.Owners.Names, f.Owners.Rules = union(f.Owners.Names, r.owners), append(f.Owners.Rules, r.OwnerRule)
		}
	}
}

// markOwners puts on the files of a diff their code owners, after the
// CODEOWNERS file of rev: GitHub reads it from the base branch of the pull
// request, which rev stands for.
func markOwners(ctx context.Context, repo *Repo, rev string, d *diffResponse) error {
	if rev == "" {
		return nil
	}
	c, err := repo.Codeowners(ctx, rev)
	if err != nil || c == nil {
		return err
	}
	c.mark(d.Files)
	d.Codeowners = c
	return nil
}
