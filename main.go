// Command dejadiff tracks GitHub pull requests and shows what changed between
// every push, force pushes included, the way Reviewable does with revisions.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:7777", "address to listen on")
	dataDir := flag.String("data", defaultDataDir(), "directory for tracked pull requests, saved filters and repository mirrors")
	poll := flag.Duration("poll", 10*time.Minute, "how often to re-sync open pull requests in the background (0 disables)")
	jiraURL := flag.String("jira-url", os.Getenv("DEJADIFF_JIRA_URL"), "Jira base URL that ticket keys like ABC-123 link to, as <url>/browse/ABC-123 (none links nothing; default $DEJADIFF_JIRA_URL)")
	jiraProjects := flag.String("jira-projects", os.Getenv("DEJADIFF_JIRA_PROJECTS"), "comma-separated Jira project keys to link, any when empty (default $DEJADIFF_JIRA_PROJECTS)")
	flag.Parse()

	jira, err := NewJira(*jiraURL, *jiraProjects)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, *addr, *dataDir, *poll, jira); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, addr, dataDir string, poll time.Duration, jira Jira) error {
	if err := checkGit(ctx); err != nil {
		return err
	}
	token, err := githubToken(ctx)
	if err != nil {
		return err
	}
	store, err := LoadStore(filepath.Join(dataDir, "state.json"))
	if err != nil {
		return err
	}
	tracker := NewTracker(NewGitHub(token), store, filepath.Join(dataDir, "repos"), filepath.Join(dataDir, "lists.json"), gitEnv(token))
	if poll > 0 {
		go tracker.Poll(ctx, poll)
	}

	server := NewServer(tracker, store)
	server.jira = jira
	srv := &http.Server{Addr: addr, Handler: server.Handler(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()
	log.Printf("dejadiff on http://%s (data in %s)", addr, dataDir)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func defaultDataDir() string {
	if d := os.Getenv("XDG_DATA_HOME"); d != "" {
		return filepath.Join(d, "dejadiff")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "dejadiff-data"
	}
	return filepath.Join(home, ".local", "share", "dejadiff")
}
