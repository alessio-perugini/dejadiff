package server

import (
	"encoding/json"
	"os"
	"os/exec"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// syntaxHarness lexes the lines of each case in order, as the built-in view
// does, and paints each with its marks, in short: <kw>func</> for a token of
// class kw, <x>…</> around changed words.
const syntaxHarness = `
const short = (html) => html.replace(/<span class="t-(\w+)">/g, '<$1>').replace(/<span class="x">/g, '<x>').replace(/<\/span>/g, '</>');
process.stdout.write(JSON.stringify(cases.map(({ path, lines, marks }) => {
  const lang = syntax.languageOf(path);
  let state = null;
  return lines.map((line, i) => {
    let tokens = [];
    if (lang) [tokens, state] = syntax.lex(lang, line, state);
    return short(syntax.paint(line, tokens, (marks && marks[i]) || []));
  });
})));
`

// TestSyntax runs web/src/lib/syntax.js in node, when it is installed: the colours
// of the built-in view, by the language of a file's path, over lines that go
// on from the line before.
func TestSyntax(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node is not installed")
	}
	tests := []struct {
		name  string
		path  string
		lines []string
		marks [][][2]int // the changed words of each line
		want  []string
	}{
		{
			name: "go names, calls, types and constants",
			path: "x.go",
			lines: []string{
				"// Render draws a file.",
				"func (r *Repo) Render(ctx context.Context) (string, error) {",
				"\treturn fmt.Sprintf(\"%d\", 0x1F), nil",
				"type Limiter struct{ max int }",
			},
			want: []string{
				"<com>// Render draws a file.</>",
				"<kw>func</> (r *Repo) <fn>Render</>(ctx context.Context) (<kw>string</>, <kw>error</>) {",
				"\t<kw>return</> fmt.<fn>Sprintf</>(<str>&quot;%d&quot;</>, <con>0x1F</>), <con>nil</>",
				"<kw>type</> <fn>Limiter</> <kw>struct</>{ max <kw>int</> }",
			},
		},
		{
			name:  "go raw string and comment over lines",
			path:  "x.go",
			lines: []string{"s := `a", "b` + x /* c", "d */ y"},
			want:  []string{"s := <str>`a</>", "<str>b`</> + x <com>/* c</>", "<com>d */</> y"},
		},
		{
			name:  "a member is no keyword",
			path:  "x.ts",
			lines: []string{"ev.type = new Foo()", "type T = string"},
			want:  []string{"ev.type = <kw>new</> <fn>Foo</>()", "<kw>type</> <fn>T</> = <con>string</>"},
		},
		{
			name:  "a regex where a value starts, a division after one",
			path:  "x.ts",
			lines: []string{"const re = /a+b/g; const half = total / 2 / n;"},
			want:  []string{"<kw>const</> re = <tag>/a+b/g</>; <kw>const</> half = total / <con>2</> / n;"},
		},
		{
			name:  "template literal over lines",
			path:  "x.js",
			lines: []string{"const s = `a", "${b}` + 1"},
			want:  []string{"<kw>const</> s = <str>`a</>", "<str>${b}`</> + <con>1</>"},
		},
		{
			name:  "jsx tag, not a generic",
			path:  "x.tsx",
			lines: []string{"return <Box items={useState<string>()} />;"},
			want:  []string{"<kw>return</> <tag>&lt;Box</> items={useState&lt;<con>string</>&gt;()} /&gt;;"},
		},
		{
			name:  "python decorator and docstring over lines",
			path:  "x.py",
			lines: []string{"@dataclass", "class Point:", `    """Doc`, `    more."""`, "    def norm(self): return None"},
			want: []string{
				"<fn>@dataclass</>",
				"<kw>class</> <fn>Point</>:",
				"    <str>&quot;&quot;&quot;Doc</>",
				"<str>    more.&quot;&quot;&quot;</>",
				"    <kw>def</> <fn>norm</>(self): <kw>return</> <con>None</>",
			},
		},
		{
			name:  "shell variables, comment and heredoc",
			path:  "x.sh",
			lines: []string{`export NAME="$1" # who`, "cat <<EOF > out", "if [ $x ]", "EOF", "echo ok"},
			want: []string{
				"<kw>export</> <var>NAME</>=<str>&quot;$1&quot;</> <com># who</>",
				"cat <kw>&lt;&lt;EOF</> &gt; out",
				"<str>if [ $x ]</>",
				"<str>EOF</>",
				"echo ok",
			},
		},
		{
			name:  "yaml keys, values and a block of text",
			path:  "x.yaml",
			lines: []string{"- name: build # step", "  run: |", "    go test ./...", "    echo ok: yes", "  if: true", "  ref: &base main"},
			want: []string{
				"- <tag>name</>: <str>build</> <com># step</>",
				"  <tag>run</>: <kw>|</>",
				"    <str>go test ./...</>",
				"    <str>echo ok: yes</>",
				"  <tag>if</>: <con>true</>",
				"  <tag>ref</>: <var>&amp;base</> main",
			},
		},
		{
			name:  "json keys and values",
			path:  "x.json",
			lines: []string{`{"a": [1, true, "s"], "b": null}`},
			want:  []string{"{<con>&quot;a&quot;</>: [<con>1</>, <con>true</>, <str>&quot;s&quot;</>], <con>&quot;b&quot;</>: <con>null</>}"},
		},
		{
			name:  "sql keywords in any case",
			path:  "x.sql",
			lines: []string{"SELECT count(*) FROM t WHERE name = 'it''s' -- all"},
			want:  []string{"<kw>SELECT</> <fn>count</>(*) <kw>FROM</> t <kw>WHERE</> name = <str>&#39;it&#39;&#39;s&#39;</> <com>-- all</>"},
		},
		{
			name:  "markdown with a fenced block of go",
			path:  "README.md",
			lines: []string{"# Title", "- use `go test` **now**", "```go", "func f() {}", "```", "after _it_"},
			want: []string{
				"<head># Title</>",
				"<var>-</> use <str>`go test`</> <b>**now**</>",
				"<com>```go</>",
				"<kw>func</> <fn>f</>() {}",
				"<com>```</>",
				"after <i>_it_</>",
			},
		},
		{
			name:  "terraform blocks, keys and heredoc",
			path:  "main.tf",
			lines: []string{`resource "a" "b" {`, "  count = 2", "  policy = <<EOT", `{"x": 1}`, "EOT", "}"},
			want: []string{
				"<kw>resource</> <str>&quot;a&quot;</> <str>&quot;b&quot;</> {",
				"  <con>count</> = <con>2</>",
				"  <con>policy</> = <str>&lt;&lt;EOT</>",
				"<str>{&quot;x&quot;: 1}</>",
				"<str>EOT</>",
				"}",
			},
		},
		{
			name:  "dockerfile by the start of its name",
			path:  "build/Dockerfile.dev",
			lines: []string{"FROM golang:1.27 AS build", "RUN go build -o /app --trimpath $FLAGS"},
			want:  []string{"<kw>FROM</> golang:1.27 <kw>AS</> build", "<kw>RUN</> go build -o /app <con>--trimpath</> <var>$FLAGS</>"},
		},
		{
			name:  "makefile targets and variables",
			path:  "Makefile",
			lines: []string{"all: build", "GO ?= go", "\t$(GO) test ./..."},
			want:  []string{"<fn>all</>: build", "<var>GO</> ?= go", "\t<var>$(GO)</> test ./..."},
		},
		{
			name:  "hurl request, response and asserts",
			path:  "x.hurl",
			lines: []string{"GET {{host}}/x", "HTTP 200", "[Asserts]", `jsonpath "$.a" == 1`},
			want:  []string{"<kw>GET</> <str>{{host}}/x</>", "<kw>HTTP</> <con>200</>", "<tag>[Asserts]</>", "<kw>jsonpath</> <str>&quot;$.a&quot;</> == <con>1</>"},
		},
		{
			name:  "a file of no language is escaped text",
			path:  "notes.txt",
			lines: []string{`a < b && "c"`},
			want:  []string{"a &lt; b &amp;&amp; &quot;c&quot;"},
		},
		{
			name:  "changed words around and inside tokens",
			path:  "x.go",
			lines: []string{"return nil, err", "return nil, err", "return nil, err"},
			marks: [][][2]int{{{7, 10}}, {{0, 10}}, {{1, 3}, {5, 8}}},
			want: []string{
				"<kw>return</> <x><con>nil</></>, err",
				"<x><kw>return</> <con>nil</></>, err",
				"<kw>r</><x><kw>et</></><kw>ur</><x><kw>n</> <con>n</></><con>il</>, err",
			},
		},
		{
			name:  "jsx: a /> after } is no regex, and the text of an element is no code",
			path:  "x.tsx",
			lines: []string{"{icon && <Icon name={icon} />} <Link to={`/a/${id}`}>Don't open</Link>", "<p>{n} items</p>"},
			want: []string{
				"{icon &amp;&amp; <tag>&lt;Icon</> name={icon} /&gt;} <tag>&lt;Link</> to={<str>`/a/${id}`</>}&gt;Don&#39;t open<tag>&lt;/Link</>&gt;",
				"<tag>&lt;p</>&gt;{n} items<tag>&lt;/p</>&gt;",
			},
		},
		{
			name:  "a template in a template's ${}, and keys that are keywords",
			path:  "x.ts",
			lines: []string{"const a = `<p>${x ? `<b>l'id</b>` : ''}</p>`;", "const h = { type: 'SET', from: start };"},
			want: []string{
				"<kw>const</> a = <str>`&lt;p&gt;${x ? `&lt;b&gt;l&#39;id&lt;/b&gt;` : &#39;&#39;}&lt;/p&gt;`</>;",
				"<kw>const</> h = { type: <str>&#39;SET&#39;</>, from: start };",
			},
		},
		{
			name:  "yaml: an apostrophe in a word opens no string, and a list item's block ends at its next key",
			path:  "x.yaml",
			lines: []string{"description: Wait for a", "  server's response.", "- run: |", "    make test", "  shell: bash"},
			want: []string{
				"<tag>description</>: <str>Wait for a</>",
				"  <str>server&#39;s response.</>",
				"- <tag>run</>: <kw>|</>",
				"    <str>make test</>",
				"  <tag>shell</>: <str>bash</>",
			},
		},
		{
			name:  "markdown: a fence ends at a fence as long",
			path:  "x.md",
			lines: []string{"````markdown", "```go", "```", "````", "## After"},
			want:  []string{"<com>````markdown</>", "<com>```go</>", "<com>```</>", "<com>````</>", "<head>## After</>"},
		},
		{
			name:  "shell: escaped quotes, quotes in $( ), flags, <<\\EOF and a shift",
			path:  "x.sh",
			lines: []string{`echo 'it'\''s' "$(dirname "$0")/lib" -in /usr/local`, `cat <<\EOF`, "$HOME", "EOF", "x=$(( 1 << bit ))", "done"},
			want: []string{
				"echo <str>&#39;it&#39;</>\\&#39;<str>&#39;s&#39;</> <str>&quot;$(dirname &quot;$0&quot;)/lib&quot;</> -in /usr/local",
				`cat <kw>&lt;&lt;\EOF</>`,
				"<str>$HOME</>",
				"<str>EOF</>",
				"<var>x</>=$(( 1 &lt;&lt; bit ))",
				"<kw>done</>",
			},
		},
		{
			name:  "sql: escapes of E'…' and a one-line $$…$$",
			path:  "x.sql",
			lines: []string{`select E'it\'s', $$the customer's$$;`, "select 1;"},
			want:  []string{"<kw>select</> <str>E&#39;it\\&#39;s&#39;</>, <str>$$the customer&#39;s$$</>;", "<kw>select</> <con>1</>;"},
		},
		{
			name:  "hurl: a body over lines as an assert's value",
			path:  "x.hurl",
			lines: []string{"body == ```", `{"a": 1}`, "```", "GET https://x"},
			want:  []string{"<kw>body</> == <str>```</>", "<str>{&quot;a&quot;: 1}</>", "<str>```</>", "<kw>GET</> <str>https://x</>"},
		},
		{
			name:  "php: an apostrophe in the HTML, and a heredoc ending at SQL;",
			path:  "x.php",
			lines: []string{"<p>Don't</p>", "$sql = <<<SQL", "SELECT 1", "SQL;", "return $sql;"},
			want: []string{
				"&lt;p&gt;Don&#39;t&lt;/p&gt;",
				"<var>$sql</> = <kw>&lt;&lt;&lt;SQL</>",
				"<str>SELECT 1</>",
				"<str>SQL</>;",
				"<kw>return</> <var>$sql</>;",
			},
		},
		{
			name:  "rust: an attribute holding ], and a typed number",
			path:  "x.rs",
			lines: []string{`#[error("one of [a, b]")]`, "let mask = 255u8;"},
			want:  []string{"<kw>#[error(&quot;one of [a, b]&quot;)]</>", "<kw>let</> mask = <con>255u8</>;"},
		},
		{
			name:  "c++: a raw string over lines, and digit separators",
			path:  "x.cpp",
			lines: []string{`auto q = R"sql(`, `SELECT "x" /* y`, `)sql";`, "int n = 100'000;"},
			want: []string{
				"<kw>auto</> q = <str>R&quot;sql(</>",
				"<str>SELECT &quot;x&quot; /* y</>",
				"<str>)sql&quot;</>;",
				"<kw>int</> n = <con>100&#39;000</>;",
			},
		},
		{
			name:  "html: a script's body is code",
			path:  "x.html",
			lines: []string{"<script>", "  const ok = 'it';", "</script>"},
			want:  []string{"<tag>&lt;script&gt;</>", "  <kw>const</> ok = <str>&#39;it&#39;</>;", "<tag>&lt;/script&gt;</>"},
		},
		{
			name:  "tsx: the type parameters of an arrow are no tag",
			path:  "x.tsx",
			lines: []string{"const id = <T,>(x: T) => x;", "const f = <T extends object>(x: T) => x;"},
			want:  []string{"<kw>const</> id = &lt;T,&gt;(x: T) =&gt; x;", "<kw>const</> f = &lt;T <kw>extends</> <con>object</>&gt;(x: T) =&gt; x;"},
		},
		{
			name:  "typescript: type and from are keywords only where they declare or import",
			path:  "x.ts",
			lines: []string{"import type { A } from './a';", "type Foo = A;", "const type = from + 1;"},
			want: []string{
				"<kw>import</> <kw>type</> { A } <kw>from</> <str>&#39;./a&#39;</>;",
				"<kw>type</> <fn>Foo</> = A;",
				"<kw>const</> type = from + <con>1</>;",
			},
		},
		{
			name:  "yaml: flow maps and sequences, and a value on the next line",
			path:  "x.yaml",
			lines: []string{"- {os: ubuntu-latest, go: 1.22}", "needs: [build, test]", "url: http://x/{id}", "key:", "  value on the next line"},
			want: []string{
				"- {<tag>os</>: <str>ubuntu-latest</>, <tag>go</>: <con>1.22</>}",
				"<tag>needs</>: [<str>build</>, <str>test</>]",
				"<tag>url</>: <str>http://x/{id}</>",
				"<tag>key</>:",
				"  <str>value on the next line</>",
			},
		},
		{
			name:  "kotlin: a string in an interpolation, and data as a name",
			path:  "x.kt",
			lines: []string{`val label = "Hi ${user["name"]}"`, "val data = load()", "data class Invoice(val id: Long)"},
			want: []string{
				"<kw>val</> label = <str>&quot;Hi ${user[&quot;name&quot;]}&quot;</>",
				"<kw>val</> data = <fn>load</>()",
				"<kw>data</> <kw>class</> <fn>Invoice</>(<kw>val</> id: Long)",
			},
		},
		{
			name:  "swift: a string in an interpolation",
			path:  "x.swift",
			lines: []string{`let s = "Hi \(d["name"] ?? "guest")!"`},
			want:  []string{"<kw>let</> s = <str>&quot;Hi \\(d[&quot;name&quot;] ?? &quot;guest&quot;)!&quot;</>"},
		},
		{
			name:  "java: record is a keyword only before a record's name",
			path:  "x.java",
			lines: []string{"for (Rec record : records) {", "public record Point(int x) {}"},
			want:  []string{"<kw>for</> (Rec record : records) {", "<kw>public</> <kw>record</> <fn>Point</>(<kw>int</> x) {}"},
		},
		{
			name:  "graphql: a field named type",
			path:  "x.graphql",
			lines: []string{"type User {", "  type: UserType!"},
			want:  []string{"<kw>type</> <fn>User</> {", "  type: UserType!"},
		},
		{
			name:  "proto: a field named as a keyword",
			path:  "x.proto",
			lines: []string{"  google.protobuf.Timestamp to = 2;"},
			want:  []string{"  google.protobuf.Timestamp to = <con>2</>;"},
		},
		{
			name:  "a path git quotes",
			path:  `"src/caf\303\251.go"`,
			lines: []string{"package caf"},
			want:  []string{"<kw>package</> caf"},
		},
	}
	type syntaxCase struct {
		Path  string     `json:"path"`
		Lines []string   `json:"lines"`
		Marks [][][2]int `json:"marks"`
	}
	cases := make([]syntaxCase, len(tests))
	for i, tt := range tests {
		cases[i] = syntaxCase{tt.path, tt.lines, tt.marks}
	}
	input, err := json.Marshal(cases)
	if err != nil {
		t.Fatal(err)
	}
	src, err := os.ReadFile("../../web/src/lib/syntax.js")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("node", "--input-type=module", "-")
	cmd.Stdin = strings.NewReader(string(src) + "\nconst cases = " + string(input) + ";\n" + syntaxHarness)
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("node: %v", err)
	}
	var got [][]string
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("node gave %q: %v", out, err)
	}
	for i, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if !reflect.DeepEqual(got[i], tt.want) {
				t.Errorf("got  %q\nwant %q", got[i], tt.want)
			}
		})
	}
}

// TestSyntaxColours checks that every theme of diff.css colours every role
// of the syntax colours, so that no diff theme draws code in its text colour
// alone.
func TestSyntaxColours(t *testing.T) {
	css, err := os.ReadFile("../../web/src/styles/diff.css")
	if err != nil {
		t.Fatal(err)
	}
	roles := map[string]bool{}
	for _, m := range regexp.MustCompile(`var\((--syn-[\w-]+)\)`).FindAllStringSubmatch(string(css), -1) {
		roles[m[1]] = true
	}
	if len(roles) == 0 {
		t.Fatal("diff.css colours no syntax")
	}
	themes := 0
	for _, m := range regexp.MustCompile(`(?s)\n([^\n{}]*data-(?:diff-)?theme[^\n{}]*)\{([^{}]*--ansi-0:[^{}]*)\}`).FindAllStringSubmatch(string(css), -1) {
		themes++
		for role := range roles {
			if !strings.Contains(m[2], role+":") {
				t.Errorf("theme %s does not set %s", strings.TrimSpace(m[1]), role)
			}
		}
	}
	if themes < 8 {
		t.Errorf("found %d themes in diff.css, want 8", themes)
	}
}
