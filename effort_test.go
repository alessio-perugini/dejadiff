package main

import "testing"

func TestEstimateEffort(t *testing.T) {
	// lines is one file read as n lines: n-5 added, plus the 5 a file adds.
	lines := func(n int) []FileChange { return []FileChange{{Status: "M", New: "a.go", Additions: n - fileLines}} }
	tests := []struct {
		name  string
		files []FileChange
		want  Effort
	}{
		{name: "no files", want: Effort{Level: "XS"}},
		{
			name:  "removed lines count half",
			files: []FileChange{{Status: "M", New: "a.go", Deletions: 80}},
			want:  Effort{Level: "XS", Minutes: 9, Deletions: 80, Files: 1},
		},
		{
			name:  "deleted file counts as a file only",
			files: []FileChange{{Status: "D", New: "old.go", Deletions: 500}},
			want:  Effort{Level: "XS", Minutes: 1, Files: 1, DeletedLines: 500},
		},
		{
			name: "pure renames are left out, a binary file counts as a file",
			files: []FileChange{
				{Status: "R", Old: "a.go", New: "b.go"},
				{Status: "R", Old: "a.png", New: "b.png", Binary: true},
				{Status: "R", Old: "c.go", New: "d.go", Additions: 3, Deletions: 1},
				{Status: "M", New: "logo.png", Binary: true},
			},
			want: Effort{Level: "XS", Minutes: 3, Additions: 3, Deletions: 1, Files: 2, Renames: 2},
		},
		{
			name: "generated, vendored and lock files are left out",
			files: []FileChange{
				{Status: "A", New: "api/generated.go", Additions: 13000},
				{Status: "M", New: "go.sum", Additions: 40, Deletions: 40},
				{Status: "R", Old: "x.go", New: "vendor/x.go"},
				{Status: "M", New: "main.go", Additions: 1},
			},
			want: Effort{Level: "XS", Minutes: 1, Additions: 1, Files: 1, Generated: 3, GeneratedLines: 13080},
		},
		{name: "50 lines are XS", files: lines(50), want: Effort{Level: "XS", Minutes: 10, Additions: 45, Files: 1}},
		{name: "51 lines are S", files: lines(51), want: Effort{Level: "S", Minutes: 10, Additions: 46, Files: 1}},
		{name: "200 lines are S", files: lines(200), want: Effort{Level: "S", Minutes: 40, Additions: 195, Files: 1}},
		{name: "201 lines are M", files: lines(201), want: Effort{Level: "M", Minutes: 40, Additions: 196, Files: 1}},
		{name: "400 lines are M", files: lines(400), want: Effort{Level: "M", Minutes: 80, Additions: 395, Files: 1}},
		{name: "401 lines are L", files: lines(401), want: Effort{Level: "L", Minutes: 80, Additions: 396, Files: 1}},
		{name: "1200 lines are L", files: lines(1200), want: Effort{Level: "L", Minutes: 240, Additions: 1195, Files: 1}},
		{name: "1201 lines are XL", files: lines(1201), want: Effort{Level: "XL", Minutes: 240, Additions: 1196, Files: 1}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := EstimateEffort(tt.files); got != tt.want {
				t.Errorf("got  %+v\nwant %+v", got, tt.want)
			}
		})
	}
}

func TestLeftOut(t *testing.T) {
	tests := []struct {
		path string
		want bool
	}{
		{"src/unified/api/v5/generated.go", true},
		{"src/sign-at/snat/api/client.generated.go", true},
		{"pkg/apis/zz_generated.deepcopy.go", true},
		{"api/v1/service.pb.go", true},
		{"api/v1/service_grpc.pb.go", true},
		{"api/v1/service.pb.gw.go", true},
		{"internal/kind_gen.go", true},
		{"api/server.gen.go", true},
		{"persistence/sqlc/webhook.sql.go", true},
		{"api/v1/service.swagger.json", true},
		{"api/v1/service.openapi.yaml", true},
		{"go.sum", true},
		{"src/sign-it/go.work.sum", true},
		{"web/package-lock.json", true},
		{"yarn.lock", true},
		{"web/pnpm-lock.yaml", true},
		{".github/workflows/assess-architecture.lock.yml", true},
		{"vendor/github.com/x/y.go", true},
		{"web/node_modules/left-pad/index.js", true},
		{"testdata/generated/schema.xml", true},
		{"static/app.min.js", true},
		{"web/src/__snapshots__/App.test.tsx.snap", true},
		{"testdata/render.golden", true},
		{"main.go", false},
		{"api/generated_test.go", false},
		{"cmd/regenerated.go", false},
		{"internal/lock/lock.go", false},
		{"sync/deadlock.json", false},
		{"api/openapi.json", false},
		{"api/v1/service.proto", false},
		{"docs/vendoring.md", false},
		{"go.mod", false},
	}
	for _, tt := range tests {
		if got := leftOut(tt.path); got != tt.want {
			t.Errorf("leftOut(%q) = %v, want %v", tt.path, got, tt.want)
		}
	}
}
