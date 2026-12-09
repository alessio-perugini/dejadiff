package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path"
	"slices"
	"strings"

	"github.com/alessio-perugini/dejadiff/pkg/git"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

// The files the page shows as they look: an image's old and new versions,
// and a Markdown file rendered by GitHub. Their bytes come from the mirror,
// so whoever wrote the pull request wrote them, and the page talks to an
// API that acts with your token: nothing served here may run. An image goes
// out with the type of its extension, never one sniffed from its bytes, in
// a sandbox that lets no script run should it be opened as a page, and the
// page shows an SVG only in an <img>, where it runs nothing. Markdown goes
// out as GitHub's HTML, which the page sanitizes (lib/safehtml.ts). Either
// is read only from a diff of the pull request: both ends its own, and the
// path one the diff changes.

// imageTypes are the images the page shows, by extension, with the type
// they are served as.
var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
}

// markdownExts are the extensions GitHub renders a file of as Markdown.
var markdownExts = map[string]bool{".md": true, ".markdown": true, ".mdown": true, ".mkd": true, ".mkdn": true}

// blobCSP is the policy an image goes out with. An SVG opened as a page,
// not in an <img>, is a document: it loads nothing, its inline styles
// aside, and runs no script.
const blobCSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"

// maxMarkdownBytes caps the Markdown file sent to GitHub to render.
const maxMarkdownBytes = 1 << 20

// ext is the extension of a path, lower case.
func ext(p string) string { return strings.ToLower(path.Ext(p)) }

// blob serves an image of a diff of the pull request: the side old or new
// of path in the diff from..to.
func (s *Server) blob(w http.ResponseWriter, r *http.Request) {
	_, repo, rev, p, ok := s.diffFile(w, r, func(p string) bool { return imageTypes[ext(p)] != "" })
	if !ok {
		return
	}
	body, err := repo.Blob(r.Context(), rev, p, git.MaxBlobBytes)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", imageTypes[ext(p)])
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", blobCSP)
	// Only the page shows it: another site's <img> gets nothing.
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	// A side of a diff never changes: the ends are object ids.
	h.Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(body) //nolint:gosec // G705: an image, typed by its extension, never sniffed, and sandboxed by blobCSP
}

// markdown renders a Markdown file of a diff of the pull request, as
// GitHub renders it: the side old or new of path in the diff from..to.
func (s *Server) markdown(w http.ResponseWriter, r *http.Request) {
	_, repo, rev, p, ok := s.diffFile(w, r, func(p string) bool { return markdownExts[ext(p)] })
	if !ok {
		return
	}
	text, err := repo.Blob(r.Context(), rev, p, maxMarkdownBytes)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	html, err := s.tracker.GH.Markdown(r.Context(), string(text))
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"html": html})
}

// diffFile reads which file of a diff of the pull request a preview asks
// for, from, to, side and path, and checks the page shows it: the path is
// one that kind takes and the diff from..to changes, and from..to is a diff
// of the pull request, as diffOfPR tells it. It returns the pull request,
// the mirror and the file's revision: from for the old side, to for the new.
func (s *Server) diffFile(w http.ResponseWriter, r *http.Request, kind func(string) bool) (pr tracker.PR, repo *git.Repo, rev, p string, ok bool) {
	pr, ok = s.lookup(w, r)
	if !ok {
		return tracker.PR{}, nil, "", "", false
	}
	q := r.URL.Query()
	from, to, side, p := q.Get("from"), q.Get("to"), q.Get("side"), git.Path(q.Get("path"))
	if !git.SHARe.MatchString(from) || !git.SHARe.MatchString(to) || (side != "old" && side != "new") || p == "" || strings.ContainsAny(p, "\n\r") {
		writeError(w, http.StatusBadRequest, errors.New("expected from, to, side (old or new) and path"))
		return tracker.PR{}, nil, "", "", false
	}
	if !kind(p) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%s is not a file shown as it looks", git.JSONPath(p)))
		return tracker.PR{}, nil, "", "", false
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return tracker.PR{}, nil, "", "", false
	}
	shown, err := diffOfPR(r.Context(), repo, pr, from, to)
	if err == nil && !shown {
		writeError(w, http.StatusNotFound, fmt.Errorf("%s..%s is not a diff of %s", from, to, pr.Key()))
		return tracker.PR{}, nil, "", "", false
	}
	var paths []string
	if err == nil {
		paths, err = repo.Paths(r.Context(), from, to)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return tracker.PR{}, nil, "", "", false
	}
	if !slices.Contains(paths, git.JSONPath(p)) {
		writeError(w, http.StatusNotFound, fmt.Errorf("%s is not in the diff", git.JSONPath(p)))
		return tracker.PR{}, nil, "", "", false
	}
	if side == "old" {
		return pr, repo, from, p, true
	}
	return pr, repo, to, p, true
}

// diffOfPR tells whether from..to is a diff of the pull request: to is a
// revision, a commit or the base of one, and from one of those too, the
// parent of the commit to (the empty tree for a root commit), or a revision
// replayed onto the base of to, the tree compare writes for it.
func diffOfPR(ctx context.Context, repo *git.Repo, pr tracker.PR, from, to string) (bool, error) {
	own := map[string]bool{}
	for _, rev := range pr.Revisions {
		if rev.Missing {
			continue
		}
		own[rev.SHA] = true
		if rev.Base != "" {
			own[rev.Base] = true
		}
		for _, c := range rev.Commits {
			own[c.SHA] = true
		}
	}
	if !own[to] {
		return false, nil
	}
	if own[from] {
		return true, nil
	}
	if pr.HasCommit(to) {
		c, err := repo.CommitDetail(ctx, to)
		if err != nil {
			return false, err
		}
		if from == c.Parent || (c.Parent == "" && from == git.EmptyTree) {
			return true, nil
		}
	}
	for _, b := range pr.Revisions {
		if b.Missing || b.SHA != to {
			continue
		}
		for _, a := range pr.Revisions {
			if a.Missing || a.Base == "" || a.Base == b.Base {
				continue
			}
			tree, _, err := repo.RebaseTree(ctx, a.Base, b.Base, a.SHA)
			if err != nil {
				return false, err
			}
			if tree == from {
				return true, nil
			}
		}
	}
	return false, nil
}
