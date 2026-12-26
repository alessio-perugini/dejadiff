package git

import (
	"net"
	"strings"
	"testing"
	"time"
)

// A server that takes the connection and never answers must not hold a sync
// forever.
func TestFetchGivesUpOnAStalledServer(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	was := stalled
	stalled = 1
	defer func() { stalled = was }()
	r, err := OpenRepo(t.Context(), t.TempDir()+"/m.git", "http://"+l.Addr().String()+"/o/r.git", nil)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- r.Fetch(t.Context(), strings.Repeat("1", 40)) }()
	select {
	case err := <-done:
		if err == nil {
			t.Error("fetched from a server that never answers")
		}
	case <-time.After(30 * time.Second):
		t.Error("still waiting after 30 seconds")
	}
}
