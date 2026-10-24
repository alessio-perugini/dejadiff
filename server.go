package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

//go:embed web
var webFS embed.FS

var (
	shaRe = regexp.MustCompile(`^[0-9a-f]{40}$`)
	// githubPathRe lets you swap github.com for the rediff address in a pull request URL.
	githubPathRe = regexp.MustCompile(`^/([\w.-]+)/([\w.-]+)/pull/(\d+)`)
)

type Server struct {
	tracker *Tracker
	store   *Store
}

func NewServer(tracker *Tracker, store *Store) *Server {
	return &Server{tracker: tracker, store: store}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/prs", s.listPRs)
	mux.HandleFunc("POST /api/prs", s.addPR)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}", s.getPR)
	mux.HandleFunc("DELETE /api/prs/{owner}/{repo}/{number}", s.deletePR)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/sync", s.syncPR)
	mux.HandleFunc("POST /api/prs/{owner}/{repo}/{number}/reviewed", s.markReviewed)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/diff", s.diff)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/rangediff", s.rangeDiff)
	mux.HandleFunc("GET /api/prs/{owner}/{repo}/{number}/commits/{sha}", s.commit)
	mux.Handle("GET /", s.static())
	return localOnly(mux)
}

// localOnly rejects requests whose Host is not loopback (DNS rebinding) and
// writes without a JSON content type (cross-site form posts), since the API
// acts with the user's GitHub token.
func localOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			http.Error(w, "rediff only answers on localhost", http.StatusForbidden)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead &&
			!strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			http.Error(w, "expected application/json", http.StatusUnsupportedMediaType)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) static() http.Handler {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		panic(err) // the directory is embedded at build time
	}
	files := http.FileServerFS(sub)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if m := githubPathRe.FindStringSubmatch(r.URL.Path); m != nil {
			// #nosec G710 -- same-origin path built from regexp-checked segments.
			http.Redirect(w, r, fmt.Sprintf("/#/pr/%s/%s/%s", m[1], m[2], m[3]), http.StatusFound)
			return
		}
		files.ServeHTTP(w, r)
	})
}

func (s *Server) listPRs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.List())
}

func (s *Server) addPR(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ref, err := ParsePRRef(body.URL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.sync(w, r, ref)
}

func (s *Server) getPR(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		writeJSON(w, http.StatusOK, pr)
	}
}

func (s *Server) deletePR(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	if err := s.store.Delete(pr.Key()); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) syncPR(w http.ResponseWriter, r *http.Request) {
	if pr, ok := s.lookup(w, r); ok {
		s.sync(w, r, pr.PRRef)
	}
}

func (s *Server) sync(w http.ResponseWriter, r *http.Request, ref PRRef) {
	// The first sync of a repository downloads it; let it finish even if the page goes away.
	pr, err := s.tracker.Sync(context.WithoutCancel(r.Context()), ref)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, pr)
}

func (s *Server) markReviewed(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	var body struct {
		SHA string `json:"sha"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if body.SHA != "" && !pr.hasRevision(body.SHA) {
		writeError(w, http.StatusBadRequest, fmt.Errorf("%s is not a revision of %s", body.SHA, pr.Key()))
		return
	}
	updated, err := s.store.Update(pr.Key(), func(p *PR) { p.Reviewed = body.SHA })
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

type diffResponse struct {
	Diff string `json:"diff"`
	// Rebased is set when the "from" revision was replayed onto the base of
	// the "to" revision, hiding the changes that came from the base branch.
	Rebased   bool     `json:"rebased"`
	Conflicts []string `json:"conflicts"`
}

// diff shows revision "to" against revision "from", or against its merge base
// when from is "base".
func (s *Server) diff(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	to, err := pr.revision(q.Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	opts, err := diffOptions(q)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	resp := diffResponse{Conflicts: []string{}}
	from := to.Base
	if f := q.Get("from"); f != "" && f != "base" {
		old, err := pr.revision(f)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		var conflicts []string
		if from, conflicts, err = repo.RebaseTree(r.Context(), old.Base, to.Base, old.SHA); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		resp.Rebased = old.Base != to.Base
		resp.Conflicts = append(resp.Conflicts, conflicts...)
	}
	if resp.Diff, err = repo.Diff(r.Context(), from, to.SHA, opts); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) rangeDiff(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	from, err := pr.revision(q.Get("from"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	to, err := pr.revision(q.Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	text, err := repo.RangeDiff(r.Context(), from.Base, from.SHA, to.Base, to.SHA)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"text": text})
}

func (s *Server) commit(w http.ResponseWriter, r *http.Request) {
	pr, ok := s.lookup(w, r)
	if !ok {
		return
	}
	sha := r.PathValue("sha")
	if !shaRe.MatchString(sha) || !pr.hasCommit(sha) {
		writeError(w, http.StatusNotFound, fmt.Errorf("%s is not a commit of %s", sha, pr.Key()))
		return
	}
	opts, err := diffOptions(r.URL.Query())
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	repo, err := s.tracker.Repo(r.Context(), pr.PRRef)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	c, err := repo.CommitDetail(r.Context(), sha)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	parent := c.Parent
	if parent == "" {
		parent = emptyTree
	}
	diff, err := repo.Diff(r.Context(), parent, sha, opts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		CommitDetail
		Diff string `json:"diff"`
	}{c, diff})
}

func (s *Server) lookup(w http.ResponseWriter, r *http.Request) (PR, bool) {
	n, _ := strconv.Atoi(r.PathValue("number"))
	ref := PRRef{Owner: r.PathValue("owner"), Repo: r.PathValue("repo"), Number: n}
	if !ref.valid() {
		writeError(w, http.StatusBadRequest, errors.New("invalid pull request reference"))
		return PR{}, false
	}
	pr, ok := s.store.Get(ref.Key())
	if !ok {
		writeError(w, http.StatusNotFound, errNotFound)
		return PR{}, false
	}
	return pr, true
}

func diffOptions(q url.Values) (DiffOptions, error) {
	o := DiffOptions{Context: 3, IgnoreSpace: q.Get("ws") == "1"}
	if c := q.Get("context"); c != "" {
		n, err := strconv.Atoi(c)
		if err != nil || n < 0 || n > 10000 {
			return DiffOptions{}, fmt.Errorf("invalid context %q", c)
		}
		o.Context = n
	}
	return o, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("write response: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}
