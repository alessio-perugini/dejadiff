package git

import (
	"context"
	"slices"
	"strconv"
	"strings"
)

// BlobAt is the blob of path at rev, "" when rev has no file there.
func (r *Repo) BlobAt(ctx context.Context, rev, path string) (string, error) {
	p := Path(path)
	if strings.ContainsAny(p, "\n\r") { // cat-file reads one object name per line
		return "", nil
	}
	out, err := r.run(ctx, nil, strings.NewReader(rev+":"+p+"\n"), "cat-file", "--batch-check=%(objecttype) %(objectname)")
	if err != nil {
		return "", err
	}
	kind, sha, _ := strings.Cut(strings.TrimSpace(string(out)), " ")
	if kind != "blob" {
		return "", nil
	}
	return sha, nil
}

// BlobHunks are the hunks of the diff of blob from to blob to, without
// lines around them.
func (r *Repo) BlobHunks(ctx context.Context, from, to string) ([][4]int, error) {
	out, err := r.run(ctx, nil, nil, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", from, to)
	if err != nil {
		return nil, err
	}
	return ParseHunks(string(out)), nil
}

// BlobIDLines reads lines start to end of a blob, none of a blob too big to
// show.
func (r *Repo) BlobIDLines(ctx context.Context, blob string, start, end int) ([]string, error) {
	size, err := r.git(ctx, "cat-file", "-s", blob)
	if err != nil {
		return nil, err
	}
	if n, err := strconv.Atoi(size); err != nil || n > MaxBlobBytes {
		return []string{}, nil
	}
	body, err := r.run(ctx, nil, nil, "cat-file", "blob", blob)
	if err != nil {
		return nil, err
	}
	all := strings.Split(strings.TrimSuffix(string(body), "\n"), "\n")
	from, to := min(start-1, len(all)), min(end, len(all))
	return slices.Clone(all[from:to]), nil
}

// ParseHunks reads the hunks of a file's patch: [old start, old lines, new
// start, new lines] each, with 1 line where the header leaves the count out.
func ParseHunks(patch string) [][4]int {
	hunks := [][4]int{}
	for line := range strings.SplitSeq(patch, "\n") {
		m := HunkRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		h := [4]int{0, 1, 0, 1}
		for i, s := range m[1:] {
			if s != "" {
				h[i], _ = strconv.Atoi(s)
			}
		}
		hunks = append(hunks, h)
	}
	return hunks
}
