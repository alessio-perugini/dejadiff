package server

import (
	"cmp"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/alessio-perugini/dejadiff/pkg/github"
	"github.com/alessio-perugini/dejadiff/pkg/tracker"
)

func TestDescViewed(t *testing.T) {
	marked := tracker.DescViewed{Title: "Fix", Body: "Old text", At: time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)}
	tests := []struct {
		name       string
		prior      tracker.DescViewed // the mark stored before
		title      string             // the title dejadiff has
		mark       string             // what the page posts, if it does
		ghAtMark   string             // the description on GitHub when the page posts
		ghAtRead   string             // and when the page reads it after
		wantCode   int
		wantStored tracker.DescViewed // its At is not compared, only whether it is set
		wantViewed bool
		wantBefore *tracker.DescViewed
	}{
		{name: "never marked", title: "Fix", ghAtRead: "Old text"},
		{
			name: "marked as it is", title: "Fix", mark: `{"viewed":true,"title":"Fix","body":"Old text"}`,
			ghAtMark: "Old text", ghAtRead: "Old text",
			wantStored: tracker.DescViewed{Title: "Fix", Body: "Old text"}, wantViewed: true,
		},
		{name: "unchanged since an earlier mark", prior: marked, title: "Fix", ghAtRead: "Old text", wantStored: marked, wantViewed: true},
		{
			name: "edited after the mark", prior: marked, title: "Fix", ghAtRead: "New text",
			wantStored: marked, wantBefore: &marked,
		},
		{
			name: "edited while the page was open", title: "Fix", mark: `{"viewed":true,"title":"Fix","body":"Old text"}`,
			ghAtMark: "New text", ghAtRead: "New text",
			wantStored: tracker.DescViewed{Title: "Fix", Body: "Old text"}, wantBefore: &tracker.DescViewed{Title: "Fix", Body: "Old text"},
		},
		{name: "title changed", prior: marked, title: "Fix it", ghAtRead: "Old text", wantStored: marked, wantBefore: &marked},
		{
			name: "ticked again resets the baseline", prior: marked, title: "Fix", mark: `{"viewed":true,"title":"Fix","body":"New text"}`,
			ghAtMark: "New text", ghAtRead: "New text",
			wantStored: tracker.DescViewed{Title: "Fix", Body: "New text"}, wantViewed: true,
		},
		{name: "unticked clears the mark", prior: marked, title: "Fix", mark: `{"viewed":false}`, ghAtMark: "New text", ghAtRead: "New text"},
		{name: "not JSON", prior: marked, title: "Fix", mark: `viewed`, ghAtRead: "Old text", wantCode: http.StatusBadRequest, wantStored: marked, wantViewed: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			store, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			ref := github.PRRef{Owner: "o", Repo: "r", Number: 1}
			if _, err := store.Upsert(ref.Key(), func(p *tracker.PR) { *p = tracker.PR{PRRef: ref, Title: tt.title, DescViewed: tt.prior} }); err != nil {
				t.Fatal(err)
			}
			gh := tt.ghAtMark
			github := fakeGitHub(t, func(string, map[string]any) string {
				body, _ := json.Marshal(gh)
				return `{"data":{"repository":{"pullRequest":{"body":` + string(body) + `,"bodyHTML":"","createdAt":"2026-11-01T00:00:00Z",` +
					`"author":{"login":"ana"},"comments":{"nodes":[]},"reviews":{"nodes":[]}}}}}`
			})
			handler := NewServer(&tracker.Tracker{Store: store, GH: github}, store).Handler()

			if tt.mark != "" {
				req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/description/viewed", strings.NewReader(tt.mark))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				if want := cmp.Or(tt.wantCode, http.StatusOK); rec.Code != want {
					t.Fatalf("mark: status %d, want %d: %s", rec.Code, want, rec.Body)
				}
			}
			reloaded, err := tracker.LoadStore(path)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := reloaded.Get(ref.Key())
			if got.DescViewed.Title != tt.wantStored.Title || got.DescViewed.Body != tt.wantStored.Body ||
				got.DescViewed.At.IsZero() != (tt.wantStored == tracker.DescViewed{}) {
				t.Errorf("stored %+v, want %+v", got.DescViewed, tt.wantStored)
			}

			gh = tt.ghAtRead
			req := httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/conversation", nil)
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("conversation: status %d: %s", rec.Code, rec.Body)
			}
			var conv struct {
				Viewed bool
				Before *tracker.DescViewed
			}
			if err := json.NewDecoder(rec.Body).Decode(&conv); err != nil {
				t.Fatal(err)
			}
			if conv.Before != nil && tt.wantBefore != nil {
				conv.Before.At = tt.wantBefore.At
			}
			if conv.Viewed != tt.wantViewed || !reflect.DeepEqual(conv.Before, tt.wantBefore) {
				t.Errorf("conversation viewed %v, before %+v; want %v, %+v", conv.Viewed, conv.Before, tt.wantViewed, tt.wantBefore)
			}
		})
	}
}
