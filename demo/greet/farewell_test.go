package greet

import "testing"

func TestFarewell(t *testing.T) {
	if got, want := Farewell("Ada"), "Goodbye, Ada!"; got != want {
		t.Errorf("Farewell(%q) = %q, want %q", "Ada", got, want)
	}
	if got, want := Farewell(" Ada  "), "Goodbye, Ada!"; got != want {
		t.Errorf("Farewell(%q) = %q, want %q", " Ada  ", got, want)
	}
}
