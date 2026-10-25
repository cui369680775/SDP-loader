package main

import (
	"testing"
	"time"
)

// A panic inside a background goroutine used to kill the whole Agent: on a
// user-mode install nothing restarts it, so the node stayed offline for hours
// while the host was perfectly reachable (2026-10-22).
func TestRunGuardedRecoversPanic(t *testing.T) {
	done := make(chan struct{})
	runGuarded("test", func() {
		defer close(done)
		panic("boom")
	})
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("guarded goroutine did not run")
	}
}

func TestRunGuardedRunsFunction(t *testing.T) {
	done := make(chan struct{})
	runGuarded("test", func() { close(done) })
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("guarded goroutine did not run")
	}
}

// The reverse poll loop must survive a panic in one iteration instead of
// leaving the Agent registered-but-silent until a human restarts the service.
func TestRunReverseSessionOnceRestartsAfterPanic(t *testing.T) {
	server := &Server{}
	restart := server.runReverseSessionOnceWith(func() { panic("poll loop boom") })
	if !restart {
		t.Fatal("panic in the reverse poll loop must request a restart")
	}
}

func TestRunReverseSessionOnceNoRestartOnCleanExit(t *testing.T) {
	server := &Server{}
	restart := server.runReverseSessionOnceWith(func() {})
	if restart {
		t.Fatal("a clean exit must not be restarted")
	}
}
