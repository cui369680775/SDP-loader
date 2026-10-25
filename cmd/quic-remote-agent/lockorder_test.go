package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"quic-loader/internal/jobrunner"
)

// A job runner appends log lines while holding job.Mu, and several handlers
// take job.Mu and then s.mu. Taking s.mu and then job.Mu therefore inverts the
// lock order and wedges the Agent permanently: the holder waits for a job lock
// that the job goroutine will never release. This reproduces the shape of the
// 2026-10-20 outage, where /health, /api/run/list and every write endpoint on
// all three Agents hung until the processes were restarted by hand.
func TestStatusHandlersDoNotHoldServerLockWhileLockingJobs(t *testing.T) {
	job := &jobrunner.Job{ID: "job-1", Kind: "wireguard_clients", Status: "running"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}, order: []string{job.ID}}

	// Emulate a job goroutine that holds job.Mu and needs s.mu, exactly like
	// AppendJobLog followed by a registry update.
	holderDone := make(chan struct{})
	started := make(chan struct{})
	go func() {
		defer close(holderDone)
		job.Mu.Lock()
		close(started)
		server.mu.Lock()
		server.mu.Unlock()
		job.Mu.Unlock()
	}()
	<-started

	calls := []struct {
		name    string
		handler func(http.ResponseWriter, *http.Request)
	}{
		{"health", server.handleHealth},
		{"preflight", server.handlePreflight},
	}
	for _, call := range calls {
		done := make(chan struct{})
		go func(h func(http.ResponseWriter, *http.Request)) {
			defer close(done)
			h(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
		}(call.handler)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatalf("%s blocked: server.mu is held while waiting for job.Mu", call.name)
		}
	}

	// Release the emulated job goroutine before the test ends so a regression
	// fails fast instead of leaking a blocked goroutine into later tests.
	select {
	case <-holderDone:
	case <-time.After(3 * time.Second):
		t.Fatal("emulated job goroutine never completed")
	}
}

func TestSnapshotJobsReturnsCopiesWithoutLockingJobs(t *testing.T) {
	job := &jobrunner.Job{ID: "job-1", Status: "running"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}

	// Holding job.Mu must not block the snapshot: the snapshot only reads the
	// registry map, never the job payload.
	job.Mu.Lock()
	defer job.Mu.Unlock()

	done := make(chan struct{})
	var total int
	var jobs []*jobrunner.Job
	go func() {
		defer close(done)
		total, jobs = server.snapshotJobs()
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("snapshotJobs blocked on job.Mu")
	}
	if total != 1 || len(jobs) != 1 || jobs[0] != job {
		t.Fatalf("snapshotJobs = (%d, %v), want (1, [job-1])", total, jobs)
	}
}
