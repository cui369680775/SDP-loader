package agentupdate

import (
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
	"time"
)

// systemd-run 成功只代表「已排队」，不代表安装脚本真的跑起来了。此前任务在排队后
// 立刻收工为 done，单元静默失败时任务永远是成功态，GUI 只能空等超时且无从诊断。
func TestVerifyDetachedSelfUpdateStartFailsWhenScriptNeverRuns(t *testing.T) {
	outputDir := t.TempDir()
	logPath := filepath.Join(outputDir, "self-update.log")
	job := &jobrunner.Job{
		ID:       "self-update-missing",
		Status:   "done",
		ExitCode: 0,
		LogMode:  "debug",
		LogLines: []string{"scheduling detached systemd update unit: self-update-missing"},
	}

	VerifyDetachedSelfUpdateStart(job, "self-update-unit-that-does-not-exist", logPath, 200*time.Millisecond)

	job.Mu.Lock()
	status, exitCode, jobErr := job.Status, job.ExitCode, job.Error
	job.Mu.Unlock()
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
	job := &jobrunner.Job{ID: "self-update-ok", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	VerifyDetachedSelfUpdateStart(job, "self-update-ok", logPath, 200*time.Millisecond)

	job.Mu.Lock()
	status, jobErr := job.Status, job.Error
	job.Mu.Unlock()
	if status != "done" || jobErr != "" {
		t.Fatalf("status=%q err=%q, want done with empty error", status, jobErr)
	}
	if !strings.Contains(strings.Join(job.LogLines, "\n"), "started writing log") {
		t.Fatalf("job log must record the log sighting:\n%v", job.LogLines)
	}
}

// 日志开始写之后的失败才是最常见的一类：curl 拉包失败、脚本非 0 退出、装完没重启
// 服务。systemd-run 不回传结果，任务停在 done，GUI 就只能等满 3 分钟报超时。
func TestDetachedUpdateOutcomeParsesTerminalMarkers(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "self-update.log")

	if _, ok := DetachedUpdateOutcome(logPath); ok {
		t.Fatal("an empty log must not report an outcome")
	}

	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\ninstall url: http://manager/api/bundle/install.sh\n"), 0o644)
	if _, ok := DetachedUpdateOutcome(logPath); ok {
		t.Fatal("an in-progress log must not report an outcome")
	}

	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\nself update FAILED with exit code 6\n"), 0o644)
	outcome, ok := DetachedUpdateOutcome(logPath)
	if !ok || !strings.Contains(outcome, "exit code 6") {
		t.Fatalf("outcome=%q ok=%v, want the failure marker", outcome, ok)
	}

	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\nself update finished at 2026-09-29T18:45:02+08:00\n"), 0o644)
	outcome, ok = DetachedUpdateOutcome(logPath)
	if !ok || !strings.HasPrefix(outcome, "finished:") {
		t.Fatalf("outcome=%q ok=%v, want the finishing marker", outcome, ok)
	}
}

func TestWatchDetachedSelfUpdateResultFailsJobOnInstallFailure(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "self-update.log")
	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\ncurl: (22) The requested URL returned error: 404\nself update FAILED with exit code 22\n"), 0o644)
	job := &jobrunner.Job{ID: "self-update-fail", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	WatchDetachedSelfUpdateResult(job, logPath, 5*time.Second, time.Millisecond)

	job.Mu.Lock()
	status, exitCode, jobErr := job.Status, job.ExitCode, job.Error
	job.Mu.Unlock()
	if status != "failed" || exitCode != 1 {
		t.Fatalf("status=%q exit=%d, want failed/1", status, exitCode)
	}
	if !strings.Contains(jobErr, "exit code 22") {
		t.Fatalf("error = %q, want the install exit code", jobErr)
	}
	if !strings.Contains(strings.Join(job.LogLines, "\n"), "requested URL returned error: 404") {
		t.Fatalf("job log must carry the install output:\n%s", strings.Join(job.LogLines, "\n"))
	}
}

// 装完了但当前进程还活着，说明 systemctl restart 没有替换掉正在运行的 Agent：
// 磁盘上可能是新版本，进程上报的仍是旧版本，GUI 会一直等下去。
func TestWatchDetachedSelfUpdateResultFailsJobWhenProcessSurvives(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "self-update.log")
	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\nAgent installed and healthy.\nself update finished at 2026-09-29T18:45:02+08:00\n"), 0o644)
	job := &jobrunner.Job{ID: "self-update-survive", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	WatchDetachedSelfUpdateResult(job, logPath, 5*time.Second, time.Millisecond)

	job.Mu.Lock()
	status, jobErr := job.Status, job.Error
	job.Mu.Unlock()
	if status != "failed" {
		t.Fatalf("status=%q, want failed when the Agent process survived the install", status)
	}
	if !strings.Contains(jobErr, "was not restarted") {
		t.Fatalf("error = %q, want the not-restarted reason", jobErr)
	}
}

func TestWatchDetachedSelfUpdateResultTimesOutWithLogTail(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "self-update.log")
	_ = os.WriteFile(logPath, []byte("self update started at 2026-09-29T18:44:22+08:00\nstill pulling the bundle\n"), 0o644)
	job := &jobrunner.Job{ID: "self-update-stuck", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	WatchDetachedSelfUpdateResult(job, logPath, 10*time.Millisecond, time.Millisecond)

	job.Mu.Lock()
	status, jobErr := job.Status, job.Error
	job.Mu.Unlock()
	if status != "failed" {
		t.Fatalf("status=%q, want failed after the watch window closed", status)
	}
	if !strings.Contains(jobErr, "no outcome within") {
		t.Fatalf("error = %q, want the watch-timeout reason", jobErr)
	}
	if !strings.Contains(strings.Join(job.LogLines, "\n"), "still pulling the bundle") {
		t.Fatalf("job log must keep the tail so the failure stays diagnosable:\n%s", strings.Join(job.LogLines, "\n"))
	}
}
