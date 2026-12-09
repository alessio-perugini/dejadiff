package git

import (
	"cmp"
	"context"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git/gittest"
)

// testRepo is a gittest repository with the Repo over its .git directory.
type testRepo struct {
	*gittest.Repo
	repo *Repo
}

func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	g := gittest.New(t)
	return &testRepo{Repo: g, repo: &Repo{Dir: g.GitDir()}}
}

var changedLines = gittest.ChangedLines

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
	a := g.Commit(map[string]string{"f": "a\n"})
	b := g.Commit(map[string]string{"f": "b\n"})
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
			refs := g.Git("for-each-ref", "--format=%(objectname)", "refs/dejadiff/pull/"+strconv.Itoa(i+1))
			if want := a + "\n" + b; refs != want && refs != b+"\n"+a {
				t.Errorf("pinned %q, want %s and %s", refs, a, b)
			}
		})
	}
}

func TestAbsent(t *testing.T) {
	g := newTestRepo(t)
	a := g.Commit(map[string]string{"f": "a\n"})
	b := g.Commit(map[string]string{"f": "b\n"})
	blob := g.Git("rev-parse", "HEAD:f")
	g.Git("tag", "--annotate", "--message", "v1", "v1", a)
	tag := g.Git("rev-parse", "v1")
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
			if got := g.repo.Absent(context.Background(), tt.shas); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("absent = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestFetchAvailable(t *testing.T) {
	src := newTestRepo(t)
	src.Git("config", "uploadpack.allowAnySHA1InWant", "true")
	var commits []string
	for i := range 5 {
		commits = append(commits, src.Commit(map[string]string{"f": strconv.Itoa(i) + "\n"}))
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
			remote := cmp.Or(tt.remote, src.Dir)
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
				if !tt.wantErr && !tt.wantMissing[sha] && len(mirror.Absent(ctx, []string{sha})) > 0 {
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
			oldBase := g.Commit(base)
			oldRev := g.Commit(tt.oldRev)
			g.Checkout(oldBase)
			newBase := oldBase
			if tt.upstream != nil {
				newBase = g.Commit(tt.upstream)
			}
			newRev := g.Commit(tt.newRev)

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
	from := g.Commit(map[string]string{"a.css": ".foo1 {\n    margin: 0;\n}\n\n.bar {\n    margin: 0;\n}\n"})
	to := g.Commit(map[string]string{"a.css": ".bar {\n    margin: 0;\n}\n\n.foo1 {\n    margin: 0;\n    color: green;\n}\n"})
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

// rdHeadRe reads how git range-diff paired two commits: "1:  abc1234 ! 1:  def5678 subject".
var rdHeadRe = regexp.MustCompile(`^\s*(?:-|\d+):\s+\S+\s+([=!<>])\s`)

func TestRangeDiff(t *testing.T) {
	g := newTestRepo(t)
	base := g.Commit(map[string]string{"f": "f\n"})
	one := g.Commit(map[string]string{"a": "a\n"})
	two := g.Commit(map[string]string{"b": "b\n"})
	g.Checkout(base)
	side := g.Commit(map[string]string{"c": "c\n"})
	merge := g.Git("commit-tree", "-m", "merge", "-p", two, "-p", side, two+"^{tree}")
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
