package greet

import "testing"

func TestGreet(t *testing.T) {
	if got, want := Greet("Ada"), "Hello Ada!"; got != want {
		t.Errorf("Greet(%q) = %q, want %q", "Ada", got, want)
	}
}

func TestGreetTrims(t *testing.T) {
	if got, want := Greet("  Ada "), "Hello Ada!"; got != want {
		t.Errorf("Greet(%q) = %q, want %q", "  Ada ", got, want)
	}
	if got, want := Greet("   "), "Hello there!"; got != want {
		t.Errorf("Greet(%q) = %q, want %q", "   ", got, want)
	}
}
