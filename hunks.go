package main

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

// Hunk is one run of changed lines of a file, as the summary of a diff
// lists it: the line it starts at, on the new side or, for lines only
// deleted, the old one, how many lines it adds and deletes, and the
// function git names in its header.
type Hunk struct {
	Line int    `json:"line"`
	Side string `json:"side"` // "+" or "-": the side Line counts on
	Add  int    `json:"add"`
	Del  int    `json:"del"`
	Func string `json:"func,omitempty"`
}

// fileHunks are the hunks of one file, named by its paths as the file list
// names them.
type fileHunks struct {
	Old   string `json:"old"`
	New   string `json:"new"`
	Hunks []Hunk `json:"hunks"`
}

// listHunks reads the hunk headers of a unified diff made with no lines of
// context, file by file, so each hunk is one run of changes. A file with no
// hunk, as a binary one or a mode change, is left out. A changed line never
// starts with @@: it starts with its sign.
func listHunks(diff string) []fileHunks {
	files := []fileHunks{}
	for _, section := range diffSections(diff) {
		oldPath, newPath := sectionPaths(section)
		f := fileHunks{Old: jsonPath(oldPath), New: jsonPath(newPath), Hunks: []Hunk{}}
		for line := range strings.SplitSeq(section, "\n") {
			m := hunkRe.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			// What follows the header is the function git names.
			h := Hunk{Line: atoi(m[3]), Side: "+", Add: spanOf(m[4]), Del: spanOf(m[2]), Func: strings.TrimSpace(line[len(m[0]):])}
			if h.Add == 0 {
				h.Line, h.Side = atoi(m[1]), "-"
			}
			f.Hunks = append(f.Hunks, h)
		}
		if len(f.Hunks) > 0 {
			files = append(files, f)
		}
	}
	return files
}

// spanOf is a side's line count in a hunk's header, which git leaves out
// when it is 1.
func spanOf(s string) int {
	if s == "" {
		return 1
	}
	return atoi(s)
}

func atoi(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

// hunks lists the hunks of the diff between two trees, as the diff of the
// pull request gave them: from may be a tree replayed by RebaseTree.
func (s *Server) hunks(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	from, to := q.Get("from"), q.Get("to")
	if !shaRe.MatchString(from) || !shaRe.MatchString(to) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected from and to as object ids"))
		return
	}
	o, err := diffOptions(q)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	o.Context = 0
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	text, err := repo.DiffPaths(r.Context(), from, to, nil, o)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": listHunks(text)})
}
