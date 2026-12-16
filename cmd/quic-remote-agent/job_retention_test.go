package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"quic-loader/internal/jobrunner"
)

func TestPruneJobRecordsDropsOldTerminalButKeepsRunning(t *testing.T) {
	now := time.Now()
	server := &Server{jobs: map[string]*jobrunner.Job{}, order: []string{}}
	add := func(id, status string, finished time.Time) {
		server.jobs[id] = &jobrunner.Job{ID: id, Status: status, FinishedAt: finished}
		server.order = append(server.order, id)
	}
	add("old-done", "done", now.Add(-100*time.Hour))
	add("recent-done", "done", now.Add(-time.Hour))
	add("active", "running", time.Time{})
	if removed := server.pruneJobRecords(now); removed != 1 {
		t.Fatalf("removed=%d want 1", removed)
	}
	if _, ok := server.jobs["old-done"]; ok {
		t.Fatalf("old terminal job should be pruned")
	}
	if _, ok := server.jobs["recent-done"]; !ok {
		t.Fatalf("recent terminal job must remain")
	}
	if _, ok := server.jobs["active"]; !ok {
		t.Fatalf("running job must never be pruned")
	}
	if len(server.order) != 2 {
		t.Fatalf("order should be compacted, got %v", server.order)
	}
}

func TestPruneOldJobOutputsKeepsRecentDirectories(t *testing.T) {
	workDir := t.TempDir()
	server := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	old := time.Now().Add(-10 * 24 * time.Hour)
	for i := 0; i < 30; i++ {
		name := "mixed-old-" + string(rune('a'+i%26)) + "-" + itoaSmall(i)
		dir := filepath.Join(workDir, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		_ = os.Chtimes(dir, old, old)
	}
	recent := filepath.Join(workDir, "business-recent")
	if err := os.MkdirAll(recent, 0o755); err != nil {
		t.Fatal(err)
	}
	if removed := server.pruneOldJobOutputs(time.Now()); removed != 1 {
		t.Fatalf("removed=%d want 1", removed)
	}
	entries, err := os.ReadDir(workDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 30 {
		t.Fatalf("remaining dirs=%d want 30 (29 newest old + 1 recent)", len(entries))
	}
}

func itoaSmall(value int) string {
	if value == 0 {
		return "0"
	}
	out := ""
	for value > 0 {
		out = string(rune('0'+value%10)) + out
		value /= 10
	}
	return out
}
