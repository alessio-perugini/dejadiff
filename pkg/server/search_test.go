package server

import (
	"bytes"
	"cmp"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestSearchDiff(t *testing.T) {
	handler, base, head, _ := fileDiffsFixture(t)
	aGo := searchFile{Old: "a.go", New: "a.go"}
	jsTS := searchFile{Old: "js.ts", New: "js.ts"}
	vendored := searchFile{Old: "vendor/f1.go", New: "vendor/f1.go", Generated: true}
	tests := []struct {
		name       string
		q          string
		files      []searchFile
		cap        int
		wantStatus int
		want       []searchHit
		wantCapped bool
	}{
		{
			name: "lower case matches either case, every match of a line", q: "a", files: []searchFile{aGo},
			want: []searchHit{{At: 5, Side: "-", Line: 1, Len: 1}, {At: 6, Side: "+", Line: 1, Len: 1}, {At: 6, Side: "+", Line: 1, Col: 4, Len: 1}},
		},
		{name: "upper case matches its case alone", q: "A", files: []searchFile{aGo}, want: []searchHit{{At: 6, Side: "+", Line: 1, Len: 1}}},
		{name: "plain text, not a pattern", q: "a.", files: []searchFile{aGo}, want: []searchHit{}},
		{name: "headers are not searched", q: "a.go", files: []searchFile{aGo}, want: []searchHit{}},
		{
			name: "generated files come last", q: "o", files: []searchFile{vendored, jsTS},
			want: []searchHit{
				{File: 1, At: 6, Side: "+", Line: 1, Len: 1}, {File: 1, At: 7, Side: "+", Line: 2, Col: 2, Len: 1},
				{File: 1, At: 9, Side: "+", Line: 4, Col: 1, Len: 1}, {File: 0, At: 6, Side: "+", Line: 1, Col: 4, Len: 1},
			},
		},
		{
			name: "capped", q: "o", files: []searchFile{vendored, jsTS}, cap: 2, wantCapped: true,
			want: []searchHit{{File: 1, At: 6, Side: "+", Line: 1, Len: 1}, {File: 1, At: 7, Side: "+", Line: 2, Col: 2, Len: 1}},
		},
		{name: "empty search", q: "", files: []searchFile{aGo}, wantStatus: http.StatusBadRequest},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			defer func(n int) { searchHitCap = n }(searchHitCap)
			searchHitCap = cmp.Or(tt.cap, searchHitCap)
			body, _ := json.Marshal(searchRequest{From: base, To: head, Files: tt.files, Query: tt.q})
			req := httptest.NewRequest(http.MethodPost, "http://localhost/api/prs/o/r/1/search", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if want := cmp.Or(tt.wantStatus, http.StatusOK); rec.Code != want {
				t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body)
			}
			if tt.wantStatus != 0 {
				return
			}
			var got struct {
				Hits   []searchHit
				Capped bool
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got.Hits, tt.want) || got.Capped != tt.wantCapped {
				t.Errorf("got %+v capped %v\nwant %+v capped %v", got.Hits, got.Capped, tt.want, tt.wantCapped)
			}
		})
	}
}
