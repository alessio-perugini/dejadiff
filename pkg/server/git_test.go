package server

import (
	"net/url"
	"testing"
)

func TestDiffAlgorithmOption(t *testing.T) {
	tests := []struct {
		query   string
		want    string
		wantErr bool
	}{
		{query: "", want: ""},
		{query: "algo=myers", want: ""},
		{query: "algo=histogram", want: "histogram"},
		{query: "algo=patience", wantErr: true},
		{query: "algo=--output=x", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.query, func(t *testing.T) {
			q, _ := url.ParseQuery(tt.query)
			o, err := diffOptions(q)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if o.Algorithm != tt.want {
				t.Errorf("Algorithm = %q, want %q", o.Algorithm, tt.want)
			}
		})
	}
}
