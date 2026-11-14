package main

import (
	"cmp"
	"context"
	"net/url"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

type testRepo struct {
	t    *testing.T
	dir  string
	head string
	repo *Repo
}

// newTestRepo creates a work repository whose .git directory doubles as the mirror under test.
func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", "/dev/null")
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"} {
		t.Setenv(k, "dejadiff")
	}
	for _, k := range []string{"GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "dejadiff@example.com")
	}
	g := &testRepo{t: t, dir: t.TempDir()}
	g.git("init", "--quiet")
	g.repo = &Repo{dir: filepath.Join(g.dir, ".git")}
	return g
}

func (g *testRepo) git(args ...string) string {
	g.t.Helper()
	return g.gitIn("", args...)
}

func (g *testRepo) gitIn(stdin string, args ...string) string {
	g.t.Helper()
	cmd := exec.Command("git", args...) // #nosec G204 -- test helper with fixed arguments.
	cmd.Dir = g.dir
	cmd.Stdin = strings.NewReader(stdin)
	out, err := cmd.CombinedOutput()
	if err != nil {
		g.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// stage puts the files in the index with mode, taking out those mapped to "".
// They never reach the work tree, so names Windows or macOS would refuse on
// disk, like "a*b" or one that is not UTF-8, work everywhere.
func (g *testRepo) stage(mode string, files map[string]string) {
	g.t.Helper()
	var info strings.Builder
	for name, content := range files {
		m, blob := mode, strings.Repeat("0", 40)
		if content == "" {
			m = "0"
		} else {
			blob = g.gitIn(content, "hash-object", "-w", "--stdin")
		}
		info.WriteString(m + " " + blob + "\t" + name + "\x00")
	}
	// Git for Windows refuses such names in the index unless told otherwise.
	// It only says "Ignoring path" for a name it refuses, like "c:d" on Windows.
	if out := g.gitIn(info.String(), "-c", "core.protectNTFS=false", "update-index", "--add", "--replace", "-z", "--index-info"); out != "" {
		g.t.Fatal(out)
	}
}

// commit stages the files, taking out those mapped to "", and commits them.
func (g *testRepo) commit(files map[string]string) string {
	g.t.Helper()
	g.stage("100644", files)
	args := []string{"commit-tree", "-m", "change", g.git("write-tree")}
	if g.head != "" {
		args = append(args, "-p", g.head)
	}
	g.head = g.git(args...)
	g.git("update-ref", "HEAD", g.head)
	return g.head
}

func (g *testRepo) checkout(rev string) {
	g.t.Helper()
	// Git for Windows refuses names like "a*b" here too unless told otherwise.
	g.git("-c", "core.protectNTFS=false", "read-tree", rev)
	g.git("update-ref", "--no-deref", "HEAD", rev)
	g.head = rev
}

// changedLines keeps the +/- lines of a diff, without file headers.
func changedLines(diff string) []string {
	var lines []string
	for l := range strings.SplitSeq(diff, "\n") {
		if strings.HasPrefix(l, "+++ ") || strings.HasPrefix(l, "--- ") {
			continue
		}
		if strings.HasPrefix(l, "+") || strings.HasPrefix(l, "-") {
			lines = append(lines, l)
		}
	}
	return lines
}

func TestGitVersionOK(t *testing.T) {
	tests := []struct {
		version string
		want    bool
	}{
		{version: "git version 2.56.0\n", want: true},
		{version: "git version 2.52.0.windows.1\n", want: true},
		{version: "git version 3.0.0\n", want: true},
		{version: "git version 2.51.2\n", want: false},
		{version: "git version 2.39.5 (Apple Git-154)\n", want: false},
		{version: "xcode-select: note: No developer tools were found, requesting install.\n", want: false},
	}
	for _, tt := range tests {
		t.Run(tt.version, func(t *testing.T) {
			if got := gitVersionOK(tt.version); got != tt.want {
				t.Errorf("gitVersionOK(%q) = %v, want %v", tt.version, got, tt.want)
			}
		})
	}
}

func TestPin(t *testing.T) {
	g := newTestRepo(t)
	a := g.commit(map[string]string{"f": "a\n"})
	b := g.commit(map[string]string{"f": "b\n"})
	tests := []struct {
		name string
		shas []string
	}{
		{name: "distinct commits", shas: []string{a, b}},
		{name: "same commit twice, as consecutive force pushes report it", shas: []string{a, b, a, b}},
	}
	for i, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if err := g.repo.Pin(context.Background(), i+1, tt.shas); err != nil {
				t.Fatal(err)
			}
			refs := g.git("for-each-ref", "--format=%(objectname)", "refs/dejadiff/pull/"+strconv.Itoa(i+1))
			if want := a + "\n" + b; refs != want && refs != b+"\n"+a {
				t.Errorf("pinned %q, want %s and %s", refs, a, b)
			}
		})
	}
}

func TestAbsent(t *testing.T) {
	g := newTestRepo(t)
	a := g.commit(map[string]string{"f": "a\n"})
	b := g.commit(map[string]string{"f": "b\n"})
	blob := g.git("rev-parse", "HEAD:f")
	g.git("tag", "--annotate", "--message", "v1", "v1", a)
	tag := g.git("rev-parse", "v1")
	const gone = "1111111111111111111111111111111111111111"
	tests := []struct {
		name string
		shas []string
		want []string
	}{
		{name: "nothing to check", shas: nil, want: nil},
		{name: "all there", shas: []string{a, b}, want: nil},
		{name: "missing commit, asked twice, reported once", shas: []string{gone, a, gone}, want: []string{gone}},
		{name: "a blob is not a commit", shas: []string{blob, b}, want: []string{blob}},
		{name: "an annotated tag stands for its commit", shas: []string{tag}, want: nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := g.repo.absent(context.Background(), tt.shas); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("absent = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestFetchAvailable(t *testing.T) {
	src := newTestRepo(t)
	src.git("config", "uploadpack.allowAnySHA1InWant", "true")
	var commits []string
	for i := range 5 {
		commits = append(commits, src.commit(map[string]string{"f": strconv.Itoa(i) + "\n"}))
	}
	const gone1, gone2 = "1111111111111111111111111111111111111111", "2222222222222222222222222222222222222222"
	tests := []struct {
		name        string
		remote      string
		shas        []string
		wantMissing map[string]bool
		wantErr     bool
	}{
		{name: "all on the remote", shas: commits, wantMissing: map[string]bool{}},
		{name: "one gone", shas: []string{commits[0], commits[1], gone1, commits[3], commits[4]}, wantMissing: map[string]bool{gone1: true}},
		{name: "two gone", shas: []string{gone1, commits[2], gone2}, wantMissing: map[string]bool{gone1: true, gone2: true}},
		{
			name:        "unreachable remote is an error, not missing commits",
			remote:      filepath.Join(t.TempDir(), "nowhere"),
			shas:        []string{commits[0], commits[1]},
			wantMissing: map[string]bool{},
			wantErr:     true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			remote := cmp.Or(tt.remote, src.dir)
			mirror, err := OpenRepo(ctx, filepath.Join(t.TempDir(), "mirror.git"), remote, nil)
			if err != nil {
				t.Fatal(err)
			}
			missing, err := mirror.FetchAvailable(ctx, tt.shas)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if !reflect.DeepEqual(missing, tt.wantMissing) {
				t.Errorf("missing = %v, want %v", missing, tt.wantMissing)
			}
			for _, sha := range tt.shas {
				if !tt.wantErr && !tt.wantMissing[sha] && len(mirror.absent(ctx, []string{sha})) > 0 {
					t.Errorf("%s was not fetched", sha)
				}
			}
		})
	}
}

func TestRebaseTreeInterdiff(t *testing.T) {
	base := map[string]string{"f": "a\nb\nc\nd\ne\n", "g": "g\n"}
	tests := []struct {
		name          string
		oldRev        map[string]string // r1, on top of base
		upstream      map[string]string // base branch changes r2 was rebased onto; nil means no rebase
		newRev        map[string]string // r2, on top of upstream
		wantLines     []string
		wantConflicts []string
	}{
		{
			name:      "same base compares heads directly",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n"},
			newRev:    map[string]string{"f": "a\nB\nc\nD\ne\n"},
			wantLines: []string{"-d", "+D"},
		},
		{
			name:      "rebase hides upstream changes",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n"},
			upstream:  map[string]string{"f": "a\nb\nc\nd\nE\n", "h": "upstream\n"},
			newRev:    map[string]string{"f": "a\nB\nC\nd\nE\n"},
			wantLines: []string{"-c", "+C"},
		},
		{
			name:      "rebase with an unchanged patch is empty",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n", "n": "new\n"},
			upstream:  map[string]string{"g": "g2\n", "h": "upstream\n"},
			newRev:    map[string]string{"f": "a\nB\nc\nd\ne\n", "n": "new\n"},
			wantLines: nil,
		},
		{
			name:          "conflict keeps markers to show the resolution",
			oldRev:        map[string]string{"f": "a\nB\nc\nd\ne\n"},
			upstream:      map[string]string{"f": "a\nX\nc\nd\ne\n"},
			newRev:        map[string]string{"f": "a\nY\nc\nd\ne\n"},
			wantLines:     []string{"-<<<<<<< {newBase}", "-X", "-=======", "-B", "->>>>>>> {oldRev}", "+Y"},
			wantConflicts: []string{"f"},
		},
		{
			name:          "file deleted upstream but changed by the old revision",
			oldRev:        map[string]string{"g": "g changed\n"},
			upstream:      map[string]string{"g": ""},
			newRev:        map[string]string{},
			wantLines:     []string{"-g changed"},
			wantConflicts: []string{"g"},
		},
		{
			name:          "file deleted by the old revision but changed upstream",
			oldRev:        map[string]string{"g": ""},
			upstream:      map[string]string{"g": "g upstream\n"},
			newRev:        map[string]string{"g": ""},
			wantLines:     []string{"-g upstream"},
			wantConflicts: []string{"g"},
		},
		{
			name:      "file renamed upstream follows the old revision's change",
			oldRev:    map[string]string{"f": "a\nB\nc\nd\ne\n"},
			upstream:  map[string]string{"f": "", "renamed": "a\nb\nc\nd\ne\n"},
			newRev:    map[string]string{"renamed": "a\nB\nc\nd\nE\n"},
			wantLines: []string{"-e", "+E"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := newTestRepo(t)
			oldBase := g.commit(base)
			oldRev := g.commit(tt.oldRev)
			g.checkout(oldBase)
			newBase := oldBase
			if tt.upstream != nil {
				newBase = g.commit(tt.upstream)
			}
			newRev := g.commit(tt.newRev)

			ctx := context.Background()
			tree, conflicts, err := g.repo.RebaseTree(ctx, oldBase, newBase, oldRev)
			if err != nil {
				t.Fatal(err)
			}
			diff, err := g.repo.Diff(ctx, tree, newRev, DiffOptions{})
			if err != nil {
				t.Fatal(err)
			}
			var want []string
			ids := strings.NewReplacer("{newBase}", newBase, "{oldRev}", oldRev)
			for _, l := range tt.wantLines {
				want = append(want, ids.Replace(l))
			}
			if got := changedLines(diff); !reflect.DeepEqual(got, want) {
				t.Errorf("changed lines = %q, want %q\n%s", got, want, diff)
			}
			if !reflect.DeepEqual(conflicts, tt.wantConflicts) {
				t.Errorf("conflicts = %q, want %q", conflicts, tt.wantConflicts)
			}
		})
	}
}

// TestDiffAlgorithm checks that the algorithm reaches both the patch and the
// counts of the file list, on blocks that swap places and one of them grows:
// Myers pairs their alike lines up, histogram keeps the block that stays whole.
func TestDiffAlgorithm(t *testing.T) {
	g := newTestRepo(t)
	from := g.commit(map[string]string{"a.css": ".foo1 {\n    margin: 0;\n}\n\n.bar {\n    margin: 0;\n}\n"})
	to := g.commit(map[string]string{"a.css": ".bar {\n    margin: 0;\n}\n\n.foo1 {\n    margin: 0;\n    color: green;\n}\n"})
	tests := []struct {
		algorithm  string
		want       []string
		wantCounts [2]int
	}{
		{
			algorithm:  "",
			want:       []string{"-.foo1 {", "+.bar {", "-.bar {", "+.foo1 {", "+    color: green;"},
			wantCounts: [2]int{3, 2},
		},
		{
			algorithm: "histogram",
			want: []string{"-.foo1 {", "-    margin: 0;", "-}", "-", "+", "+.foo1 {", "+    margin: 0;",
				"+    color: green;", "+}"},
			wantCounts: [2]int{5, 4},
		},
	}
	for _, tt := range tests {
		t.Run(cmp.Or(tt.algorithm, "myers"), func(t *testing.T) {
			o := DiffOptions{Context: 3, Algorithm: tt.algorithm}
			diff, err := g.repo.Diff(context.Background(), from, to, o)
			if err != nil {
				t.Fatal(err)
			}
			if got := changedLines(diff); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("changed lines %q, want %q", got, tt.want)
			}
			files, err := g.repo.Changes(context.Background(), from, to, o)
			if err != nil {
				t.Fatal(err)
			}
			if len(files) != 1 || [2]int{files[0].Additions, files[0].Deletions} != tt.wantCounts {
				t.Errorf("changes %+v, want +%d -%d", files, tt.wantCounts[0], tt.wantCounts[1])
			}
		})
	}
}

func TestDiffAlgorithmOption(t *testing.T) {
	tests := []struct {
		query   string
		want    string
		wantErr bool
	}{
		{query: "", want: ""},
		{query: "algo=myers", want: ""},
		{query: "algo=histogram", want: "histogram"},
		{query: "algo=patience", wantErr: true},
		{query: "algo=--output=x", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.query, func(t *testing.T) {
			q, _ := url.ParseQuery(tt.query)
			o, err := diffOptions(q)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if o.Algorithm != tt.want {
				t.Errorf("Algorithm = %q, want %q", o.Algorithm, tt.want)
			}
		})
	}
}

// rdHeadRe reads how git range-diff paired two commits: "1:  abc1234 ! 1:  def5678 subject".
var rdHeadRe = regexp.MustCompile(`^\s*(?:-|\d+):\s+\S+\s+([=!<>])\s`)

func TestRangeDiff(t *testing.T) {
	g := newTestRepo(t)
	base := g.commit(map[string]string{"f": "f\n"})
	one := g.commit(map[string]string{"a": "a\n"})
	two := g.commit(map[string]string{"b": "b\n"})
	g.checkout(base)
	side := g.commit(map[string]string{"c": "c\n"})
	merge := g.git("commit-tree", "-m", "merge", "-p", two, "-p", side, two+"^{tree}")
	tests := []struct {
		name                               string
		oldBase, oldHead, newBase, newHead string
		want                               []string // how the commits pair up
	}{
		{name: "both sides with commits", oldBase: base, oldHead: one, newBase: base, newHead: two, want: []string{"=", ">"}},
		{name: "a merge left out", oldBase: base, oldHead: one, newBase: base, newHead: merge, want: []string{"=", ">", ">"}},
		{name: "old side without commits", oldBase: one, oldHead: one, newBase: base, newHead: two, want: []string{">", ">"}},
		{name: "new side without commits", oldBase: base, oldHead: two, newBase: two, newHead: two, want: []string{"<", "<"}},
		{name: "no commits on either side", oldBase: one, oldHead: one, newBase: two, newHead: two},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			text, err := g.repo.RangeDiff(context.Background(), tt.oldBase, tt.oldHead, tt.newBase, tt.newHead)
			if err != nil {
				t.Fatal(err)
			}
			var got []string
			for line := range strings.SplitSeq(text, "\n") {
				if m := rdHeadRe.FindStringSubmatch(line); m != nil {
					got = append(got, m[1])
				}
			}
			slices.Sort(got)
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %v, want %v:\n%s", got, tt.want, text)
			}
			// The commits of the new side but merges are those it pairs,
			// as the Commits tab counts them.
			log, err := g.repo.Log(context.Background(), tt.newBase, tt.newHead)
			if err != nil {
				t.Fatal(err)
			}
			paired := len(got) - strings.Count(strings.Join(got, ""), "<")
			commits := 0
			for _, c := range log {
				if !c.Merge {
					commits++
				}
			}
			if commits != paired {
				t.Errorf("%d commits but merges, %d paired on the new side", commits, paired)
			}
		})
	}
}

func TestPathspecs(t *testing.T) {
	tests := []struct {
		name      string
		lossy     bool
		paths     []string
		want      []string
		wantLoose bool
	}{
		{name: "UTF-8 is literal", lossy: true, paths: []string{"a/b*c.go", "café.go"}, want: []string{":(top,literal)a/b*c.go", ":(top,literal)café.go"}},
		{name: "not UTF-8 is literal where arguments carry any byte", paths: []string{"\xff.go"}, want: []string{":(top,literal)\xff.go"}},
		{name: "not UTF-8 is a glob where arguments are lossy", lossy: true, paths: []string{"é\xff*[?\\.go", "a.go"},
			want: []string{":(top,glob)é?????.go", ":(top,literal)a.go"}, wantLoose: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			was := lossyArgs
			lossyArgs = tt.lossy
			t.Cleanup(func() { lossyArgs = was })
			got, loose := pathspecs(tt.paths)
			if !slices.Equal(got, tt.want) || loose != tt.wantLoose {
				t.Errorf("pathspecs(%q) = %q, %v; want %q, %v", tt.paths, got, loose, tt.want, tt.wantLoose)
			}
		})
	}
}
