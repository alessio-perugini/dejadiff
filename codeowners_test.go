package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

// owned spells the owners of a file as "names:[lines]", ":[line]" for a rule
// that leaves it without one and "" for none.
func owned(o *Owners) string {
	if o == nil {
		return ""
	}
	var lines []int
	for _, r := range o.Rules {
		lines = append(lines, r.Line)
	}
	return fmt.Sprintf("%s:%v", strings.Join(o.Names, ","), lines)
}

func TestCodeowners(t *testing.T) {
	tests := []struct {
		name  string
		rules string
		// want is what owns each path, "old => new" for a renamed file.
		want map[string]string
	}{
		{
			name:  "last matching rule wins",
			rules: "# default owners\n*       @global-owner1 @global-owner2\n\n*.js    @js-owner\n",
			want:  map[string]string{"x.go": "@global-owner1,@global-owner2:[2]", "src/x.js": "@js-owner:[4]"},
		},
		{
			name:  "inline comment, email and team",
			rules: "*.js @js-owner #This is an inline comment.\n*.go docs@example.com\n*.txt @octo-org/octocats\n",
			want:  map[string]string{"a.js": "@js-owner:[1]", "a.go": "docs@example.com:[2]", "a/b.txt": "@octo-org/octocats:[3]"},
		},
		{
			name:  "directory anywhere",
			rules: "apps/ @octocat\n",
			want:  map[string]string{"apps/x": "@octocat:[1]", "a/apps/b/c": "@octocat:[1]", "apps": "", "myapps/x": ""},
		},
		{
			name:  "directory at the top",
			rules: "/docs/ @doctocat\n",
			want:  map[string]string{"docs/a/b.md": "@doctocat:[1]", "src/docs/a.md": ""},
		},
		{
			name:  "trailing /* owns only the files right in the directory",
			rules: "docs/* docs@example.com\n/* @top\n",
			want: map[string]string{
				"docs/getting-started.md": "docs@example.com:[1]", "docs/build-app/troubleshooting.md": "", "src/docs/x.md": "",
				"README.md": "@top:[2]", "src/a.go": "",
			},
		},
		{
			name:  "leading ** at any depth",
			rules: "**/logs @octocat\n",
			want:  map[string]string{"build/logs/x": "@octocat:[1]", "deeply/nested/logs/y": "@octocat:[1]", "logs/z": "@octocat:[1]", "logsx/a": ""},
		},
		{
			name:  "** in the middle is any directories, none too",
			rules: "/src/unified/domain/**/it_adaptations.go @fiskaly/lupa\n",
			want: map[string]string{
				"src/unified/domain/it_adaptations.go": "@fiskaly/lupa:[1]", "src/unified/domain/a/b/it_adaptations.go": "@fiskaly/lupa:[1]",
				"lib/src/unified/domain/a/it_adaptations.go": "", "src/unified/domain/a/fr_adaptations.go": "",
			},
		},
		{
			name:  "trailing ** is what is under the directory",
			rules: "/docs/** @d\n",
			want:  map[string]string{"docs/a/b": "@d:[1]", "docs": ""},
		},
		{
			name:  "* in the middle is one directory",
			rules: "/etc/test/unified/*/cz/ @ppaulweber\n/etc/deployment/*/monitoring/einvoice* @fiskaly/squirrel\n",
			want: map[string]string{
				"etc/test/unified/v5/cz/a.hurl": "@ppaulweber:[1]", "etc/test/unified/v5/x/cz/a.hurl": "",
				"etc/deployment/live/monitoring/einvoice_dashboard.yaml": "@fiskaly/squirrel:[2]",
			},
		},
		{
			name:  "name without a slash at any depth",
			rules: "fiscal-hashes.txt @p\n*.go-integrity @p\n",
			want:  map[string]string{"fiscal-hashes.txt": "@p:[1]", "a/b/fiscal-hashes.txt": "@p:[1]", "x/.go-integrity": "@p:[2]"},
		},
		{
			name:  "pattern from the top owns the file or the directory",
			rules: "/lib/safe @fiskaly/phoenix\n/src/sign-it/toe.* @ppaulweber\n",
			want: map[string]string{
				"lib/safe": "@fiskaly/phoenix:[1]", "lib/safe/x.go": "@fiskaly/phoenix:[1]", "lib/safely.go": "", "x/lib/safe": "",
				"src/sign-it/toe.typ": "@ppaulweber:[2]", "src/sign-it/toe/architecture.typ": "",
			},
		},
		{
			name:  "rule without owners leaves the files without one",
			rules: "/apps/ @octocat\n/apps/github\n/doc/ew/*/tickets/\n",
			want:  map[string]string{"apps/github/x": ":[2]", "apps/x": "@octocat:[1]", "doc/ew/META-1/tickets/a.md": ":[3]"},
		},
		{
			name:  "case counts",
			rules: "/Docs/ @a\n",
			want:  map[string]string{"Docs/x": "@a:[1]", "docs/x": ""},
		},
		{
			name:  "? is one character, other glob characters stand for themselves",
			rules: "/v?/ @a\n/x[1]+/ @b\n",
			want:  map[string]string{"v1/x": "@a:[1]", "v10/x": "", "x[1]+/y": "@b:[2]", "x1/y": ""},
		},
		{
			name:  "escaped space",
			rules: `/my\ dir/ @a` + "\n",
			want:  map[string]string{"my dir/x": "@a:[1]", "my/x": ""},
		},
		{
			name:  "lines GitHub cannot read are skipped",
			rules: "* @a\n!*.go @b\n*.md not-an-owner\n*.txt @c @@bad\n/ @d\n***/*.rb @e\n\\#notes @f\n",
			want:  map[string]string{"x.go": "@a:[1]", "x.md": "@a:[1]", "x.txt": "@a:[1]", "lib/x.rb": "@a:[1]", "#notes": "@a:[1]"},
		},
		{
			name:  "Windows line endings",
			rules: "* @a\r\n*.go @b\r\n",
			want:  map[string]string{"x.go": "@b:[2]", "x.md": "@a:[1]"},
		},
		{
			name:  "renamed file has the owners of both paths",
			rules: "*.js @js\n/lib/ @lib\n",
			want:  map[string]string{"src/a.js => lib/a.js": "@js,@lib:[1 2]", "src/a.js => src/b.js": "@js:[1]", "a.txt => lib/a.txt": "@lib:[2]"},
		},
		{
			name:  "name that is not UTF-8, quoted as the file list sends it",
			rules: "caf*.txt @c\n",
			want:  map[string]string{`"caf\xe9.txt"`: "@c:[1]"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := &Codeowners{rules: parseCodeowners(tt.rules)}
			for path, want := range tt.want {
				old, nu, renamed := strings.Cut(path, " => ")
				if !renamed {
					nu = old
				}
				files := []FileChange{{Old: old, New: nu}}
				c.mark(files)
				if got := owned(files[0].Owners); got != want {
					t.Errorf("%s: owners %q, want %q", path, got, want)
				}
			}
		})
	}
}

func TestRepoCodeowners(t *testing.T) {
	tests := []struct {
		name     string
		files    map[string]string
		wantPath string // none for no CODEOWNERS
	}{
		{
			name:     ".github first",
			files:    map[string]string{".github/CODEOWNERS": "* @github\n", "CODEOWNERS": "* @root\n", "docs/CODEOWNERS": "* @docs\n"},
			wantPath: ".github/CODEOWNERS",
		},
		{name: "then the top", files: map[string]string{"CODEOWNERS": "* @root\n", "docs/CODEOWNERS": "* @docs\n"}, wantPath: "CODEOWNERS"},
		{name: "then docs", files: map[string]string{"docs/CODEOWNERS": "* @docs\n", "a.go": "a\n"}, wantPath: "docs/CODEOWNERS"},
		{name: "a directory by the name is not one", files: map[string]string{"CODEOWNERS/x": "* @dir\n", "docs/CODEOWNERS": "* @docs\n"}, wantPath: "docs/CODEOWNERS"},
		{name: "none", files: map[string]string{"a.go": "a\n"}},
		{name: "too big for GitHub", files: map[string]string{"CODEOWNERS": "* @root\n" + strings.Repeat("#\n", maxCodeowners/2)}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			rev := g.commit(tt.files)
			c, err := g.repo.Codeowners(context.Background(), rev)
			if err != nil {
				t.Fatal(err)
			}
			if tt.wantPath == "" {
				if c != nil {
					t.Fatalf("found %s, want none", c.Path)
				}
				return
			}
			if c == nil || c.Path != tt.wantPath || c.Commit != rev {
				t.Fatalf("found %+v, want %s at %s", c, tt.wantPath, rev)
			}
			want := "@" + strings.TrimSuffix(strings.TrimPrefix(tt.files[tt.wantPath], "* @"), "\n")
			if r := c.match("x.go"); r == nil || len(r.owners) != 1 || r.owners[0] != want {
				t.Errorf("x.go owned by %+v, want %s", r, want)
			}
		})
	}
}
