package main

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"path"
	"slices"
	"strconv"
	"strings"
)

// A dependency update's diff is mostly a lock file, whose raw diff can't be
// read. These parsers read the formats that keep one entry per package
// version, so the page can list which packages changed and how, above the
// raw diff. Every other lock file keeps its raw diff alone.

// DepChange is a package whose versions a lock file changes.
type DepChange struct {
	Name string `json:"name"`
	// Change is "added" or "removed" when the package comes in or goes out
	// of the lock file, else "updated".
	Change string `json:"change"`
	// Old are the versions the change takes out and New those it brings
	// in, lowest first. A lock file may hold several versions of a package,
	// so an updated one may also only gain or lose one of them.
	Old []string `json:"old,omitempty"`
	New []string `json:"new,omitempty"`
	// Major is set when the highest version's major number goes up or down.
	Major bool `json:"major,omitempty"`
}

// packages are the versions of each package a lock file holds.
type packages map[string]map[string]bool

func (p packages) add(name, version string) {
	if name == "" || version == "" {
		return
	}
	if p[name] == nil {
		p[name] = map[string]bool{}
	}
	p[name][version] = true
}

// lockParsers read the lock files dejadiff can list the packages of, by
// base name.
var lockParsers = map[string]func([]byte) (packages, error){
	"go.sum":              parseGoSum,
	"go.work.sum":         parseGoSum,
	"package-lock.json":   parseNpmLock,
	"npm-shrinkwrap.json": parseNpmLock,
	"yarn.lock":           parseYarnLock,
	"pnpm-lock.yaml":      parsePnpmLock,
	"Cargo.lock":          parseTomlPackages,
	"uv.lock":             parseTomlPackages,
	"poetry.lock":         parseTomlPackages,
}

// lockParser is the parser of the lock file at p, nil when it is none
// dejadiff reads.
func lockParser(p string) func([]byte) (packages, error) {
	return lockParsers[path.Base(p)]
}

// parseGoSum reads go.sum: "<module> <version>[/go.mod] <hash>" per line. A
// module needed only for its go.mod has only that line, and still counts.
func parseGoSum(data []byte) (packages, error) {
	pkgs := packages{}
	for line := range strings.Lines(string(data)) {
		f := strings.Fields(line)
		if len(f) != 3 {
			continue
		}
		pkgs.add(f[0], strings.TrimSuffix(f[1], "/go.mod"))
	}
	return pkgs, nil
}

// npmDep is a package of a package-lock.json of lockfileVersion 1, with
// those nested under it.
type npmDep struct {
	Version      string            `json:"version"`
	Dependencies map[string]npmDep `json:"dependencies"`
}

// parseNpmLock reads package-lock.json. Versions 2 and 3 list every package
// under "packages" by its path in node_modules, the root as "" and the
// workspaces by their folders; version 1 nests them under "dependencies".
func parseNpmLock(data []byte) (packages, error) {
	var lock struct {
		Packages map[string]struct {
			Version string `json:"version"`
			Name    string `json:"name"`
			Link    bool   `json:"link"`
		} `json:"packages"`
		Dependencies map[string]npmDep `json:"dependencies"`
	}
	if err := json.Unmarshal(data, &lock); err != nil {
		return nil, err
	}
	pkgs := packages{}
	if lock.Packages != nil {
		for p, pkg := range lock.Packages {
			i := strings.LastIndex(p, "node_modules/")
			if i < 0 || pkg.Link {
				continue
			}
			// An alias ("npm:other@1") is installed under its alias.
			name := cmp.Or(pkg.Name, p[i+len("node_modules/"):])
			pkgs.add(name, pkg.Version)
		}
		return pkgs, nil
	}
	var walk func(map[string]npmDep)
	walk = func(deps map[string]npmDep) {
		for name, d := range deps {
			pkgs.add(name, d.Version)
			walk(d.Dependencies)
		}
	}
	walk(lock.Dependencies)
	return pkgs, nil
}

// parseYarnLock reads yarn.lock, of Yarn 1 and of Yarn 2 and later, which
// write it alike: a line of specifiers at the left margin, then the
// package's fields indented, its version among them.
//
//	"@babel/core@^7.0.0", "@babel/core@^7.1.0":   (Yarn 1)
//	  version "7.1.2"
//	"@babel/core@npm:^7.0.0, @babel/core@npm:^7.1.0":   (Yarn 2+)
//	  version: 7.1.2
func parseYarnLock(data []byte) (packages, error) {
	pkgs := packages{}
	name := ""
	for line := range strings.Lines(string(data)) {
		line = strings.TrimRight(line, "\r\n")
		switch {
		case line == "" || line[0] == '#':
		case line[0] != ' ':
			name = ""
			spec := strings.TrimSpace(strings.Split(strings.TrimSuffix(line, ":"), ",")[0])
			spec = strings.Trim(spec, `"`)
			// The name ends at the first @ after its scope's. A workspace of
			// the project is no dependency.
			if i := strings.IndexByte(spec[min(1, len(spec)):], '@'); i >= 0 && !strings.Contains(line, "@workspace:") && spec != "__metadata" {
				name = spec[:i+1]
			}
		case name != "" && strings.HasPrefix(line, "  version"):
			v := strings.TrimPrefix(strings.TrimPrefix(line, "  version"), ":")
			pkgs.add(name, strings.Trim(strings.TrimSpace(v), `"`))
		}
	}
	return pkgs, nil
}

// parsePnpmLock reads pnpm-lock.yaml: its "packages" section has a key per
// package version, "/name/1.0.0" (and "/name/1.0.0_peer@2" with peers) in
// lockfileVersion 5, "/name@1.0.0" in 6, "name@1.0.0" from 9 on, scoped
// names quoted. Peers in parentheses come after from 6 on. pnpm 10 may put
// a document of its own tools first, with its own packages.
func parsePnpmLock(data []byte) (packages, error) {
	pkgs := packages{}
	slashes, in := false, false
	for line := range strings.Lines(string(data)) {
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			continue
		}
		if line[0] != ' ' {
			if v, ok := strings.CutPrefix(line, "lockfileVersion:"); ok {
				slashes = strings.HasPrefix(strings.Trim(strings.TrimSpace(v), `'"`), "5")
			}
			in = line == "packages:"
			continue
		}
		if !in || len(line) < 3 || line[2] == ' ' || !strings.HasSuffix(line, ":") {
			continue
		}
		key := strings.Trim(strings.TrimSuffix(strings.TrimSpace(line), ":"), `'"`)
		key, _, _ = strings.Cut(key, "(")
		var name, version string
		if slashes {
			key = strings.TrimPrefix(key, "/")
			i := strings.LastIndexByte(key, '/')
			if i < 0 {
				continue
			}
			name, version = key[:i], key[i+1:]
			version, _, _ = strings.Cut(version, "_")
		} else {
			key = strings.TrimPrefix(key, "/")
			i := strings.IndexByte(key[min(1, len(key)):], '@')
			if i < 0 {
				continue
			}
			name, version = key[:i+1], key[i+2:]
		}
		pkgs.add(name, version)
	}
	return pkgs, nil
}

// parseTomlPackages reads the lock files that are TOML with a [[package]]
// table per package version, its name and version at the left margin:
// Cargo.lock, uv.lock and poetry.lock. Any other table ends the package's
// own fields, so the names of its dependencies are not taken for its own.
func parseTomlPackages(data []byte) (packages, error) {
	pkgs := packages{}
	in := false
	var name, version string
	flush := func() {
		if in {
			pkgs.add(name, version)
		}
		name, version = "", ""
	}
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(nil, 1<<20)
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if strings.HasPrefix(line, "[") {
			flush()
			in = line == "[[package]]"
			continue
		}
		if !in {
			continue
		}
		key, value, ok := strings.Cut(line, " = ")
		if !ok || !strings.HasPrefix(value, `"`) {
			continue
		}
		value, err := strconv.Unquote(value)
		if err != nil {
			continue
		}
		switch key {
		case "name":
			name = value
		case "version":
			version = value
		}
	}
	flush()
	return pkgs, sc.Err()
}

// changeOrder puts the updated packages first, which a dependency update is
// about, then those it brings in and those it drops.
var changeOrder = map[string]int{"updated": 0, "added": 1, "removed": 2}

// diffPackages lists the packages whose versions differ from old to new,
// the updated ones first, then the added and the removed, each by name.
func diffPackages(old, new packages) []DepChange {
	changes := []DepChange{}
	names := map[string]bool{}
	for n := range old {
		names[n] = true
	}
	for n := range new {
		names[n] = true
	}
	for _, name := range slices.Sorted(maps.Keys(names)) {
		c := DepChange{Name: name, Old: missing(old[name], new[name]), New: missing(new[name], old[name])}
		switch {
		case len(c.Old) == 0 && len(c.New) == 0:
			continue
		case old[name] == nil:
			c.Change = "added"
		case new[name] == nil:
			c.Change = "removed"
		default:
			c.Change = "updated"
			highest := func(set map[string]bool) string {
				return slices.MaxFunc(slices.Collect(maps.Keys(set)), compareVersions)
			}
			c.Major = majorBump(highest(old[name]), highest(new[name]))
		}
		changes = append(changes, c)
	}
	slices.SortStableFunc(changes, func(a, b DepChange) int { return changeOrder[a.Change] - changeOrder[b.Change] })
	return changes
}

// missing are the versions of a that b lacks, lowest first.
func missing(a, b map[string]bool) []string {
	var out []string
	for v := range a {
		if !b[v] {
			out = append(out, v)
		}
	}
	slices.SortFunc(out, compareVersions)
	return out
}

// versionNumbers are the leading dotted numbers of a version, "v" or not:
// [1 2 3] for "v1.2.3-rc.1" and for "1.2.3+incompatible".
func versionNumbers(v string) []int {
	v = strings.TrimPrefix(v, "v")
	var nums []int
	for part := range strings.SplitSeq(v, ".") {
		end := strings.IndexFunc(part, func(r rune) bool { return r < '0' || r > '9' })
		if end < 0 {
			end = len(part)
		}
		n, err := strconv.Atoi(part[:end])
		if err != nil {
			break
		}
		nums = append(nums, n)
		if end < len(part) {
			break
		}
	}
	return nums
}

// compareVersions orders versions by their numbers, then as text.
func compareVersions(a, b string) int {
	return cmp.Or(slices.Compare(versionNumbers(a), versionNumbers(b)), strings.Compare(a, b))
}

// majorBump tells whether going from a to b changes the major number. Under
// 1.0 semver promises nothing, but Go's golang.org/x modules, among many,
// bump their minor number every month: marking those would mark everything.
func majorBump(a, b string) bool {
	x, y := versionNumbers(a), versionNumbers(b)
	return len(x) > 0 && len(y) > 0 && x[0] != y[0]
}

// maxLockBytes is the biggest lock file whose packages are read: a big
// project's package-lock.json can reach tens of megabytes.
const maxLockBytes = 64 << 20

// LockChanges lists the packages whose versions a lock file at p changes,
// from the blob old to the blob new, either of them the null id when the
// file is added or deleted.
func (r *Repo) LockChanges(ctx context.Context, p, old, new string) ([]DepChange, error) {
	parse := lockParser(p)
	if parse == nil {
		return nil, fmt.Errorf("%s is no lock file dejadiff reads", path.Base(p))
	}
	read := func(blob string) (packages, error) {
		if blob == nullBlob {
			return packages{}, nil
		}
		size, err := r.git(ctx, "cat-file", "-s", blob)
		if err != nil {
			return nil, err
		}
		if n, err := strconv.Atoi(size); err != nil || n > maxLockBytes {
			return nil, fmt.Errorf("%s is too big to read its packages", path.Base(p))
		}
		data, err := r.run(ctx, nil, nil, "cat-file", "blob", blob)
		if err != nil {
			return nil, err
		}
		return parse(data)
	}
	before, err := read(old)
	if err != nil {
		return nil, err
	}
	after, err := read(new)
	if err != nil {
		return nil, err
	}
	return diffPackages(before, after), nil
}
