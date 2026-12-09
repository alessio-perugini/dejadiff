package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

// searchRequest asks for the lines of some files of a diff that hold a text,
// with the diff's own options, so the patches searched are the ones drawn.
type searchRequest struct {
	From           string       `json:"from"`
	To             string       `json:"to"`
	Files          []searchFile `json:"files"`
	IgnoreSpace    bool         `json:"ws"`
	IgnoreComments bool         `json:"nocom"` // leave out the changes made only to comments
	Algorithm      string       `json:"algo"`
	Query          string       `json:"q"`
}

// searchFile is a file of the diff searched; a generated one's hits come
// after the others'.
type searchFile struct {
	Old       string `json:"old"`
	New       string `json:"new"`
	Generated bool   `json:"gen,omitempty"`
}

// searchHit is where the text is: the file, by its index in the request, the
// line of its patch (At, from the patch's first line), the side ("-" a removed
// line, "+" an added one, " " context) and its number on that side, the new
// one for context, and the column and length of the match in UTF-16 code
// units, as the page counts them.
type searchHit struct {
	File int    `json:"file"`
	At   int    `json:"at"`
	Side string `json:"side"`
	Line int    `json:"line"`
	Col  int    `json:"col"`
	Len  int    `json:"len"`
}

// searchHitCap is the most hits a search returns; it says when there were
// more.
var searchHitCap = 1000

// maxSearchFiles bounds the files one search goes through.
const maxSearchFiles = 100000

// searchDiff finds a text in the patches of the files of a diff, drawn or
// not, in the order asked, the generated files last. It reads the patches as
// the page does, a batch at a time, and stops at searchHitCap hits.
func (s *Server) searchDiff(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var req searchRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if !git.SHARe.MatchString(req.From) || !git.SHARe.MatchString(req.To) || len(req.Files) == 0 || len(req.Files) > maxSearchFiles {
		writeError(w, http.StatusBadRequest, fmt.Errorf("expected from, to and 1 to %d files", maxSearchFiles))
		return
	}
	re, err := searchPattern(req.Query)
	if err == nil {
		req.Algorithm, err = diffAlgorithm(req.Algorithm)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	order := make([]int, len(req.Files))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(a, b int) int {
		return boolOrder(req.Files[a].Generated, req.Files[b].Generated)
	})
	resp := struct {
		Hits   []searchHit `json:"hits"`
		Capped bool        `json:"capped"`
	}{Hits: []searchHit{}}
	for start := 0; start < len(order) && !resp.Capped; start += maxFileDiffs {
		batch := order[start:min(start+maxFileDiffs, len(order))]
		pairs := make([]git.FilePair, len(batch))
		for k, i := range batch {
			pairs[k] = git.FilePair{Old: git.Path(req.Files[i].Old), New: git.Path(req.Files[i].New)}
		}
		text, err := git.Patches(r.Context(), repo, git.FileDiffsRequest{From: req.From, To: req.To, Files: pairs, IgnoreSpace: req.IgnoreSpace,
			IgnoreComments: req.IgnoreComments, Algorithm: req.Algorithm})
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		byPaths := git.SectionsByPaths(text)
		for k, i := range batch {
			hits := patchHits(byPaths[[2]string{pairs[k].Old, pairs[k].New}], re, i, searchHitCap-len(resp.Hits)+1)
			resp.Hits = append(resp.Hits, hits...)
			if len(resp.Hits) > searchHitCap {
				resp.Hits, resp.Capped = resp.Hits[:searchHitCap], true
				break
			}
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func boolOrder(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return 1
	default:
		return -1
	}
}

// searchPattern matches q as plain text, in either case unless q holds an
// upper-case letter: vim's smartcase.
func searchPattern(q string) (*regexp.Regexp, error) {
	if q == "" || len(q) > 1000 {
		return nil, errors.New("expected a search of 1 to 1000 bytes")
	}
	pattern := regexp.QuoteMeta(q)
	if !strings.ContainsFunc(q, unicode.IsUpper) {
		pattern = "(?i)" + pattern
	}
	return regexp.Compile(pattern)
}

// patchHits finds re in the lines of a file's patch, at most limit of them,
// file being the file's index for the hits. The headers are left out, the
// file's and its hunks'.
func patchHits(patch string, re *regexp.Regexp, file, limit int) []searchHit {
	var hits []searchHit
	inHunk := false
	oldNo, newNo := 0, 0
	for at, line := range strings.Split(patch, "\n") {
		if line == "" {
			continue
		}
		side := line[:1]
		switch side {
		case "@":
			if m := git.HunkRe.FindStringSubmatch(line); m != nil {
				oldNo, _ = strconv.Atoi(m[1])
				newNo, _ = strconv.Atoi(m[3])
				inHunk = true
			}
			continue
		case "-", "+", " ":
			if !inHunk {
				continue
			}
		default:
			continue
		}
		n := newNo
		switch side {
		case "-":
			n = oldNo
			oldNo++
		case "+":
			newNo++
		default:
			oldNo++
			newNo++
		}
		text := line[1:]
		for _, m := range re.FindAllStringIndex(text, -1) {
			if len(hits) == limit {
				return hits
			}
			hits = append(hits, searchHit{File: file, At: at, Side: side, Line: n, Col: utf16Len(text[:m[0]]), Len: utf16Len(text[m[0]:m[1]])})
		}
	}
	return hits
}

// utf16Len is how many UTF-16 code units s takes, as JavaScript counts a
// string's length; a byte that is not UTF-8 is one, as U+FFFD.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xFFFF {
			n++
		}
	}
	return n
}
