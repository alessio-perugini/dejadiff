package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestRemoveWaitsForSync(t *testing.T) {
	ref := github.PRRef{Owner: "o", Repo: "r", Number: 7}
	tests := []struct {
		name   string
		remove func(*tracker.Tracker, *tracker.Store) error
	}{
		{name: "remove a pull request", remove: func(tr *tracker.Tracker, _ *tracker.Store) error { return tr.Remove(ref) }},
		{name: "stop watching its repository", remove: func(tr *tracker.Tracker, _ *tracker.Store) error {
			return tr.Unwatch(github.RepoRef{Owner: "o", Repo: "r"})
		}},
		{
			name: "remove button",
			remove: func(tr *tracker.Tracker, s *tracker.Store) error {
				req := httptest.NewRequest(http.MethodDelete, "http://localhost/api/prs/o/r/7", nil)
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				NewServer(tr, s).Handler().ServeHTTP(rec, req)
				if rec.Code != http.StatusNoContent {
					return fmt.Errorf("status %d: %s", rec.Code, rec.Body)
				}
				return nil
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			store, err := tracker.LoadStore(filepath.Join(t.TempDir(), "state.json"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { p.PRRef, p.State = ref, "OPEN" }); err != nil {
				t.Fatal(err)
			}
			tracker := &tracker.Tracker{Store: store}
			tracker.SyncMu.Lock()
			done := make(chan error, 1)
			go func() { done <- tt.remove(tracker, store) }()
			select {
			case err := <-done:
				t.Fatalf("returned while a sync held the lock: %v", err)
			case <-time.After(50 * time.Millisecond):
			}
			if _, ok := store.Get(ref.Key()); !ok {
				t.Error("removed while a sync held the lock")
			}
			tracker.SyncMu.Unlock()
			if err := <-done; err != nil {
				t.Fatal(err)
			}
			if _, ok := store.Get(ref.Key()); ok {
				t.Error("still tracked once the sync let go")
			}
		})
	}
}
