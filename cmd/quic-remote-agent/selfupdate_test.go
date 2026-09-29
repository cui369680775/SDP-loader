package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// systemd-run 成功只代表「已排队」，不代表安装脚本真的跑起来了。此前任务在排队后
// 立刻收工为 done，单元静默失败时任务永远是成功态，GUI 只能空等超时且无从诊断。
func TestVerifyDetachedSelfUpdateStartFailsWhenScriptNeverRuns(t *testing.T) {
	outputDir := t.TempDir()
	logPath := filepath.Join(outputDir, "self-update.log")
	job := &Job{
		ID:       "self-update-missing",
		Status:   "done",
		ExitCode: 0,
		LogMode:  "debug",
		LogLines: []string{"scheduling detached systemd update unit: self-update-missing"},
	}

	verifyDetachedSelfUpdateStart(job, "self-update-unit-that-does-not-exist", logPath, 200*time.Millisecond)

	job.mu.Lock()
	status, exitCode, jobErr := job.Status, job.ExitCode, job.Error
	job.mu.Unlock()
	if status != "failed" || exitCode != 1 {
		t.Fatalf("status=%q exit=%d, want failed/1", status, exitCode)
	}
	if !strings.Contains(jobErr, "did not start within") {
		t.Fatalf("error = %q, want the did-not-start reason", jobErr)
	}
	logs := strings.Join(job.LogLines, "\n")
	if !strings.Contains(logs, "detached self update verification failed") {
		t.Fatalf("job log must carry the captured systemd state:\n%s", logs)
	}
}

func TestVerifyDetachedSelfUpdateStartKeepsDoneWhenLogAppears(t *testing.T) {
	outputDir := t.TempDir()
	logPath := filepath.Join(outputDir, "self-update.log")
	if err := os.WriteFile(logPath, []byte("self update started at 2026-09-29T14:02:16+08:00\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	job := &Job{ID: "self-update-ok", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	verifyDetachedSelfUpdateStart(job, "self-update-ok", logPath, 200*time.Millisecond)

	job.mu.Lock()
	status, jobErr := job.Status, job.Error
	job.mu.Unlock()
	if status != "done" || jobErr != "" {
		t.Fatalf("status=%q err=%q, want done with empty error", status, jobErr)
	}
	if !strings.Contains(strings.Join(job.LogLines, "\n"), "started writing log") {
		t.Fatalf("job log must record the log sighting:\n%v", job.LogLines)
	}
}
