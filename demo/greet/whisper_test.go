package greet

import "testing"

func TestWhisper(t *testing.T) {
	if got, want := Whisper("Ada"), "hello, ada"; got != want {
		t.Errorf("Whisper(%q) = %q, want %q", "Ada", got, want)
	}
}
