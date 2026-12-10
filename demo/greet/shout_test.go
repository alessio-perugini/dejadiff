package greet

import "testing"

func TestShout(t *testing.T) {
	if got, want := Shout("Ada"), "HELLO, ADA!"; got != want {
		t.Errorf("Shout(%q) = %q, want %q", "Ada", got, want)
	}
}
