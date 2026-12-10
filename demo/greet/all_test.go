package greet

import "testing"

func TestGreetAll(t *testing.T) {
	if got, want := GreetAll("Ada", "Alan"), "Hello, Ada and Alan!"; got != want {
		t.Errorf("GreetAll = %q, want %q", got, want)
	}
	if got, want := GreetAll("Ada", "Alan", "Grace"), "Hello, Ada, Alan and Grace!"; got != want {
		t.Errorf("GreetAll = %q, want %q", got, want)
	}
}
