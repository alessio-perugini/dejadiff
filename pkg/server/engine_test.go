package server

import (
	"testing"

	"github.com/alessio-perugini/dejadiff/pkg/git"
)

func TestRenderOptions(t *testing.T) {
	tests := []struct {
		name         string
		req          git.FileDiffsRequest
		want         git.RenderOptions
		wantExternal bool
		wantErr      bool
	}{
		{name: "built-in", req: git.FileDiffsRequest{Engine: git.EngineBuiltin}},
		{
			name:         "delta takes the syntax theme of the diff theme",
			req:          git.FileDiffsRequest{Engine: git.EngineDelta, Dark: true, Syntax: "ansi"},
			want:         git.RenderOptions{Engine: git.EngineDelta, Width: 160, Dark: true, SyntaxTheme: "ansi"},
			wantExternal: true,
		},
		{
			name:         "no diff theme leaves delta its own",
			req:          git.FileDiffsRequest{Engine: git.EngineDelta, Split: true, Width: 120},
			want:         git.RenderOptions{Engine: git.EngineDelta, Split: true, Width: 120},
			wantExternal: true,
		},
		{name: "unknown syntax theme", req: git.FileDiffsRequest{Engine: git.EngineDelta, Syntax: "Solarized (dark)"}, wantErr: true},
		{name: "unknown engine", req: git.FileDiffsRequest{Engine: "vimdiff"}, wantErr: true},
		{name: "width out of range", req: git.FileDiffsRequest{Engine: git.EngineDifftastic, Width: 20}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, external, err := renderOptions(tt.req)
			if (err != nil) != tt.wantErr || got != tt.want || external != tt.wantExternal {
				t.Errorf("got %+v, %v, %v; want %+v, %v, error %v", got, external, err, tt.want, tt.wantExternal, tt.wantErr)
			}
		})
	}
}
