package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strconv"
	"testing"
)

func TestFileLines(t *testing.T) {
	handler, _, head, _ := fileDiffsFixture(t)
	const blob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
	tests := []struct {
		name       string
		rev        string
		path       string
		start      int
		count      int
		old        string // the blob on the left side
		wantStatus int
		wantLines  []string
		wantTotal  int
	}{
		{name: "lines in the middle", rev: head, path: "new.go", start: 2, count: 1, wantLines: []string{"unchanged"}, wantTotal: 3},
		{name: "count past the end", rev: head, path: "new.go", start: 2, count: 20, wantLines: []string{"unchanged", "content"}, wantTotal: 3},
		{name: "start past the end", rev: head, path: "new.go", start: 9, count: 1, wantLines: []string{}, wantTotal: 3},
		{name: "a directory is not a file", rev: head, path: "vendor", start: 1, count: 1, wantStatus: http.StatusInternalServerError},
		{name: "a missing file", rev: head, path: "nope.go", start: 1, count: 1, wantStatus: http.StatusInternalServerError},
		{name: "revision that is not an object id", rev: "HEAD", path: "new.go", start: 1, count: 1, wantStatus: http.StatusBadRequest},
		{name: "path with a line break", rev: head, path: "new\n.go", start: 1, count: 1, wantStatus: http.StatusBadRequest},
		{name: "zero count", rev: head, path: "new.go", start: 1, count: 0, wantStatus: http.StatusBadRequest},
		{name: "a left side that is not a blob id", rev: head, path: "new.go", start: 1, count: 1, old: "--output=x", wantStatus: http.StatusBadRequest},
		{name: "zero start", rev: head, path: "new.go", start: 0, count: 1, wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			q := url.Values{"rev": {tt.rev}, "path": {tt.path}, "start": {strconv.Itoa(tt.start)}, "count": {strconv.Itoa(tt.count)}}
			if tt.old != "" {
				q.Set("old", tt.old)
				q.Set("new", blob)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://localhost/api/prs/o/r/1/lines?"+q.Encode(), nil))
			if want := max(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				return
			}
			var got struct {
				Total int      `json:"total"`
				Lines []string `json:"lines"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Lines, tt.wantLines) || got.Total != tt.wantTotal {
				t.Errorf("got %d lines %q, total %d; want %q, total %d", len(got.Lines), got.Lines, got.Total, tt.wantLines, tt.wantTotal)
			}
		})
	}
}
