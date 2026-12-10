package greet

import "testing"

func TestGreetAll(t *testing.T) {
	if got, want := GreetAll("Ada", "Alan"), "Hello, Ada, Alan!"; got != want {
		t.Errorf("GreetAll = %q, want %q", got, want)
	}
}
