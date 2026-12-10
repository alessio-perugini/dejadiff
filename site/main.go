// Command site builds dejadiff's documentation site from the manual, the
// feature tour and the examples in docs/, into a folder GitHub Pages serves
// as it is.
//
//	go run . -root .. -out dist
package main

import (
	"bytes"
	"embed"
	"flag"
	"fmt"
	"html/template"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
)

//go:embed templates static content
var files embed.FS

const repoURL = "https://github.com/alessio-perugini/dejadiff"

// A page is one page of the docs, in the order of the sidebar.
type page struct {
	Slug, Title, Group string
	Markdown           string
	HTML               template.HTML
	TOC                []heading
	Prev, Next         *page
}

type heading struct{ ID, Text string }

// manualPages splits the manual's feature list into pages: each starts at the
// feature named and takes the ones after it.
var manualPages = []struct{ slug, title, first string }{
	{"inbox", "Inbox", "Open pull requests"},
	{"revisions", "Revisions and commits", "Revisions"},
	{"progress", "Keeping track", "Updated since you looked"},
	{"pull-request", "Pull request page", "CI status"},
	{"files", "Files", "Review effort"},
	{"diff-view", "Diff view", "Moved code"},
	{"keyboard", "Keyboard", "Keys, as in vim"},
}

var (
	itemRe  = regexp.MustCompile(`^- \*\*(.+?)\*\*(:?)\s*(.*)$`)
	tocRe   = regexp.MustCompile(`(?m)^- \[[^\]]+\]\(#[^)]+\)\n`)
	imageRe = regexp.MustCompile(`\]\(features/([^)]+)\)`)
)

func main() {
	root := flag.String("root", "..", "the dejadiff repository")
	out := flag.String("out", "dist", "folder to write the site to")
	flag.Parse()
	if err := build(*root, *out); err != nil {
		log.Fatal(err)
	}
}

func build(root, out string) error {
	disk := os.DirFS(root)
	read := func(name string) (string, error) {
		b, err := fs.ReadFile(disk, name)
		return string(b), err
	}
	manual, err := read("docs/manual.md")
	if err != nil {
		return err
	}
	features, err := read("docs/features.md")
	if err != nil {
		return err
	}
	examples, err := read("docs/examples.md")
	if err != nil {
		return err
	}
	install, err := fs.ReadFile(files, "content/install.md")
	if err != nil {
		return err
	}
	pages, err := splitManual(manual)
	if err != nil {
		return err
	}
	run := sections(manual)
	pages = append([]*page{
		{Slug: "install", Title: "Install and run", Group: "Get started", Markdown: string(install) + "\n" + run["Run"]},
		{Slug: "features", Title: "Feature tour", Group: "Get started", Markdown: featureTour(features)},
		{Slug: "examples", Title: "Examples", Group: "Get started", Markdown: untitled(examples)},
	}, pages...)
	pages = append(pages, &page{Slug: "internals", Title: "How it keeps old revisions", Group: "Under the hood", Markdown: run["How it keeps old revisions"]})

	md := goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithParserOptions(parser.WithAutoHeadingID()),
		goldmark.WithRendererOptions(html.WithUnsafe()),
	)
	tmpl, err := template.ParseFS(files, "templates/*.html")
	if err != nil {
		return err
	}
	if err := os.RemoveAll(out); err != nil {
		return err
	}
	for i, p := range pages {
		if i > 0 {
			p.Prev = pages[i-1]
		}
		if i+1 < len(pages) {
			p.Next = pages[i+1]
		}
		src := []byte(links(p.Markdown, "../../"))
		doc := md.Parser().Parse(text.NewReader(src))
		p.TOC = headings(doc, src)
		var b bytes.Buffer
		if err := md.Renderer().Render(&b, src, doc); err != nil {
			return err
		}
		p.HTML = template.HTML(b.String()) // #nosec G203 -- our own docs.
		if err := render(tmpl, "page.html", filepath.Join(out, "docs", p.Slug, "index.html"), map[string]any{"Root": "../../", "Page": p, "Pages": pages}); err != nil {
			return err
		}
	}
	if err := render(tmpl, "home.html", filepath.Join(out, "index.html"), map[string]any{"Root": "", "Pages": pages}); err != nil {
		return err
	}
	if err := render(tmpl, "redirect.html", filepath.Join(out, "docs", "index.html"), map[string]any{"To": "install/"}); err != nil {
		return err
	}

	// Static files, the screenshots, the logo and the film.
	if err := fs.WalkDir(files, "static", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		return copyFrom(files, path, filepath.Join(out, strings.TrimPrefix(path, "static/")))
	}); err != nil {
		return err
	}
	copies := map[string]string{
		"docs/logo.png":           "img/logo.png",
		"promo/fonts/Inter.woff2": "Inter.woff2",
		"promo/poster.webp":       "img/poster.webp",
		"promo/dejadiff.mp4":      "dejadiff.mp4",
	}
	for _, dir := range []string{"docs/features", "promo/shots"} {
		names, err := fs.Glob(disk, dir+"/*.webp")
		if err != nil {
			return err
		}
		for _, n := range names {
			copies[n] = "img/" + strings.TrimPrefix(n, filepath.Dir(dir)+"/")
		}
	}
	for from, to := range copies {
		if err := copyFrom(disk, from, filepath.Join(out, to)); err != nil {
			return err
		}
	}
	// GitHub Pages runs no Jekyll on it.
	return os.WriteFile(filepath.Join(out, ".nojekyll"), nil, 0o600)
}

// sections maps the title of each "## " section of a Markdown file to its
// body, its own "### " headings raised to "## ".
func sections(md string) map[string]string {
	m := map[string]string{}
	var title string
	var body strings.Builder
	flush := func() {
		if title != "" {
			m[title] = strings.TrimSpace(body.String()) + "\n"
		}
		body.Reset()
	}
	for line := range strings.SplitSeq(md, "\n") {
		if t, ok := strings.CutPrefix(line, "## "); ok {
			flush()
			title = t
			continue
		}
		if t, ok := strings.CutPrefix(line, "### "); ok {
			line = "## " + t
		}
		body.WriteString(line + "\n")
	}
	flush()
	return m
}

// splitManual turns the manual's list of features, and its keys, into
// pages, each feature a section of its own.
func splitManual(manual string) ([]*page, error) {
	s := sections(manual)
	items := splitItems(s["What you get"])
	var pages []*page
	for _, it := range items {
		for _, mp := range manualPages {
			if it.name == mp.first {
				pages = append(pages, &page{Slug: mp.slug, Title: mp.title, Group: "Manual"})
			}
		}
		if len(pages) == 0 {
			return nil, fmt.Errorf("manual: %q comes before %q", it.name, manualPages[0].first)
		}
		p := pages[len(pages)-1]
		p.Markdown += it.markdown
	}
	if len(pages) != len(manualPages) {
		return nil, fmt.Errorf("manual: found %d of the %d pages, a feature was renamed", len(pages), len(manualPages))
	}
	keys := splitItems(s["Keys"])
	kb := pages[len(pages)-1]
	for _, it := range keys {
		kb.Markdown += it.markdown
	}
	return pages, nil
}

type item struct{ name, markdown string }

// splitItems cuts a list of "- **Name**: text" items into sections headed
// Name. Text before the first item stays, with no heading.
func splitItems(md string) []item {
	var items []item
	cur := &item{}
	flush := func() {
		if strings.TrimSpace(cur.markdown) != "" {
			items = append(items, *cur)
		}
	}
	for line := range strings.SplitSeq(md, "\n") {
		if m := itemRe.FindStringSubmatch(line); m != nil {
			flush()
			body := m[3]
			if m[2] == "" {
				body = "**" + m[1] + "** " + body
			}
			cur = &item{name: m[1], markdown: "\n## " + m[1] + "\n\n" + capitalize(body) + "\n"}
			continue
		}
		if cur.name != "" {
			line = strings.TrimPrefix(line, "  ")
		}
		cur.markdown += line + "\n"
	}
	flush()
	return items
}

func capitalize(s string) string {
	r := []rune(s)
	if len(r) > 0 && unicode.IsLower(r[0]) {
		r[0] = unicode.ToUpper(r[0])
	}
	return string(r)
}

// untitled drops the title of a document: the page has its own.
func untitled(md string) string {
	_, md, _ = strings.Cut(md, "\n")
	return md
}

// featureTour drops the title, the list of sections and the rules of the
// feature tour: the page has its own title and table of contents.
func featureTour(md string) string {
	md = tocRe.ReplaceAllString(untitled(md), "")
	return strings.ReplaceAll(md, "\n---\n", "\n")
}

// links points the links between the docs at the site's pages, from a page
// under root.
func links(md, root string) string {
	md = imageRe.ReplaceAllString(md, "]("+root+"img/features/$1)")
	r := strings.NewReplacer(
		"](manual.md)", "]("+root+"docs/inbox/)",
		"](features.md)", "]("+root+"docs/features/)",
		"](examples.md)", "]("+root+"docs/examples/)",
		"](../README.md)", "]("+repoURL+"#readme)",
	)
	return r.Replace(md)
}

// headings lists the second-level headings, for the page's contents.
func headings(doc ast.Node, src []byte) []heading {
	var hs []heading
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		h, ok := n.(*ast.Heading)
		if !entering || !ok || h.Level != 2 {
			return ast.WalkContinue, nil
		}
		id, _ := h.AttributeString("id")
		idb, _ := id.([]byte)
		hs = append(hs, heading{ID: string(idb), Text: plain(h, src)})
		return ast.WalkSkipChildren, nil
	})
	return hs
}

func plain(n ast.Node, src []byte) string {
	var b strings.Builder
	_ = ast.Walk(n, func(c ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch t := c.(type) {
		case *ast.Text:
			b.Write(t.Segment.Value(src))
		case *ast.String:
			b.Write(t.Value)
		}
		return ast.WalkContinue, nil
	})
	return b.String()
}

func render(t *template.Template, name, path string, data any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	f, err := os.Create(path) // #nosec G304 -- a path under the output folder.
	if err != nil {
		return err
	}
	if err := t.ExecuteTemplate(f, name, data); err != nil {
		_ = f.Close()
		return fmt.Errorf("%s: %w", path, err)
	}
	return f.Close()
}

func copyFrom(fsys fs.FS, from, to string) error {
	src, err := fsys.Open(from)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	if err := os.MkdirAll(filepath.Dir(to), 0o750); err != nil {
		return err
	}
	dst, err := os.Create(to) // #nosec G304 -- a path under the output folder.
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		return err
	}
	return dst.Close()
}
