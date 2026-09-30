package agentupdate

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func ReleaseVersionAtLeast(version, minimum string) bool {
	parse := func(value string) []int {
		value = strings.TrimPrefix(strings.TrimSpace(value), "v")
		parts := strings.Split(value, ".")
		result := make([]int, len(parts))
		for i, part := range parts {
			result[i], _ = strconv.Atoi(part)
		}
		return result
	}
	actualParts, minimumParts := parse(version), parse(minimum)
	length := maxInt(len(actualParts), len(minimumParts))
	for i := 0; i < length; i++ {
		actual, required := 0, 0
		if i < len(actualParts) {
			actual = actualParts[i]
		}
		if i < len(minimumParts) {
			required = minimumParts[i]
		}
		if actual != required {
			return actual > required
		}
	}
	return true
}

func RunSelfUpdateJob(job *jobrunner.Job, workDir, managerURL string) {
	jobDir := filepath.Join(workDir, job.ID)
	outputDir := filepath.Join(jobDir, "output")
	_ = os.MkdirAll(outputDir, 0o755)
	job.Mu.Lock()
	job.OutputDir = outputDir
	job.Mu.Unlock()
	installURL := managerURL + "/api/bundle/install.sh"
	jobrunner.AppendJobLog(job, "starting self update from "+installURL)
	if runtime.GOOS == "linux" {
		unit, err := ScheduleLinuxSelfUpdate(job, installURL, outputDir)
		if err != nil {
			job.Mu.Lock()
			job.FinishedAt = time.Now()
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = err.Error()
			job.Mu.Unlock()
			return
		}
		job.Mu.Lock()
		job.FinishedAt = time.Now()
		job.Status = "done"
		job.ExitCode = 0
		job.Mu.Unlock()
		// systemd 单元是异步执行的：schedule 成功只代表「已排队」，脚本有没有真的
		// 跑起来完全无从得知。之前这里直接收工，单元静默失败时 GUI 只能空等 2 分钟
		// 然后报一个没有原因的超时。这里等一下日志落盘，拿不到就把 systemd 的现场
		// （status/journal）抓回来写进任务，让失败立刻可见、可诊断。
		if !VerifyDetachedSelfUpdateStart(job, unit, filepath.Join(outputDir, "self-update.log"), DetachedSelfUpdateStartGrace) {
			return
		}
		// 脚本跑起来之后还要继续盯到它收尾：日志一旦开始写，任何后续失败
		// （curl 失败、脚本退出码非 0、服务没被重启）都不会再被 systemd-run 反馈
		// 回来，任务会永久停在 done，GUI 只能等满窗口报一个没有原因的超时。
		WatchDetachedSelfUpdateResult(job, filepath.Join(outputDir, "self-update.log"), DetachedSelfUpdateWatchTimeout, DetachedSelfUpdateRestartGrace)
		return
	}
	shell := "sh"
	args := []string{"-c", fmt.Sprintf("curl -fsSL %s | bash", ShellQuote(installURL))}
	if runtime.GOOS == "windows" {
		shell = "powershell"
		args = []string{"-NoProfile", "-Command", fmt.Sprintf("iwr -UseBasicParsing '%s' | iex", strings.ReplaceAll(installURL, "'", "''"))}
	}
	cmd := exec.Command(shell, args...)
	applyHiddenProcess(cmd)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		_ = os.WriteFile(filepath.Join(outputDir, "self-update.log"), out, 0o644)
		for _, line := range strings.Split(strings.TrimRight(string(out), "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				jobrunner.AppendJobLog(job, line)
			}
		}
	}
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

func ScheduleLinuxSelfUpdate(job *jobrunner.Job, installURL, outputDir string) (string, error) {
	if _, err := exec.LookPath("systemd-run"); err != nil {
		return "", fmt.Errorf("systemd-run not found; self update must run outside quic-remote-agent service, please run manually: curl -fsSL %s | sudo bash", installURL)
	}
	logPath := filepath.Join(outputDir, "self-update.log")
	scriptPath := filepath.Join(outputDir, "self-update.sh")
	script := fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail
rc=0
{
  echo "self update started at $(date -Is)"
  echo "install url: %s"
  curl -fsSL %s | bash || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "self update finished at $(date -Is)"
  else
    echo "self update FAILED with exit code $rc"
  fi
} >> %s 2>&1
exit "$rc"
`, installURL, ShellQuote(installURL), ShellQuote(logPath))
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		return "", err
	}
	unit := strings.NewReplacer(":", "-", ".", "-", "_", "-").Replace(job.ID)
	jobrunner.AppendJobLog(job, "scheduling detached systemd update unit: "+unit)
	cmd := exec.Command("systemd-run", "--unit", unit, "--collect", "/bin/bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(string(out), "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				jobrunner.AppendJobLog(job, line)
			}
		}
	}
	if err != nil {
		return "", fmt.Errorf("schedule systemd self update failed: %w", err)
	}
	jobrunner.AppendJobLog(job, "self update has been scheduled; quic-remote-agent may restart shortly")
	jobrunner.AppendJobLog(job, "detached update log: "+logPath)
	return unit, nil
}

// DetachedSelfUpdateStartGrace is how long we wait for the detached update unit
// to actually start writing its log before declaring the update dead.
const DetachedSelfUpdateStartGrace = 20 * time.Second

// DetachedSelfUpdateWatchTimeout bounds how long we keep watching the detached
// unit for a terminal marker. On a healthy update this goroutine dies long
// before it with the Agent process, so the budget only ever costs anything when
// the install is genuinely still running or genuinely stuck.
const DetachedSelfUpdateWatchTimeout = 10 * time.Minute

// DetachedSelfUpdatePollInterval is how often the detached log is re-read.
const DetachedSelfUpdatePollInterval = 2 * time.Second

// DetachedSelfUpdateRestartGrace is the quiet period between seeing the install
// script finish and concluding this process was not restarted. `systemctl
// restart` blocks until the service has stopped, and the script only prints its
// finishing line after the restart, so a surviving process is not a race -- the
// grace is belt and braces for a slow supervisor.
const DetachedSelfUpdateRestartGrace = 10 * time.Second

// VerifyDetachedSelfUpdateStart closes the gap between "systemd-run accepted the
// unit" and "the install script is actually running". When the script never
// starts, the job used to stay "done" forever, so the GUI had nothing to report
// but a two-minute timeout with no reason; here the unit's systemd state is
// captured into the job instead, and the job is flipped to failed.
//
// It reports whether the unit started, because starting is only the beginning:
// see WatchDetachedSelfUpdateResult for what happens next.
func VerifyDetachedSelfUpdateStart(job *jobrunner.Job, unit, logPath string, grace time.Duration) bool {
	deadline := time.Now().Add(grace)
	for time.Now().Before(deadline) {
		if info, err := os.Stat(logPath); err == nil && info.Size() > 0 {
			jobrunner.AppendJobLog(job, fmt.Sprintf("detached update started writing log (%d bytes)", info.Size()))
			return true
		}
		time.Sleep(300 * time.Millisecond)
	}

	detail := fmt.Sprintf("detached update did not start within %s: no output at %s", grace, logPath)
	if out, err := exec.Command("systemctl", "status", unit, "--no-pager", "-l", "-n", "20").CombinedOutput(); err != nil {
		detail += fmt.Sprintf(" [systemctl status failed: %v]", err)
	} else if trimmed := strings.TrimSpace(string(out)); trimmed != "" {
		detail += "\n" + trimmed
	} else {
		detail += " [systemctl status returned nothing; unit is gone or was never started]"
	}
	job.Mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = fmt.Sprintf("detached self update did not start within %s", grace)
	job.Mu.Unlock()
	jobrunner.AppendJobLog(job, "detached self update verification failed: "+detail)
	log.Printf("[self-update] %s: %s", job.ID, detail)
	return false
}

// WatchDetachedSelfUpdateResult keeps tracking the detached install once it has
// started. systemd-run --collect tells us nothing after the hand-off, so the job
// used to stay "done" forever: an install that failed, or that completed without
// ever restarting the Agent, was indistinguishable from one still in flight, and
// the GUI could only burn its whole polling window and report a bare timeout.
//
// The script now writes a terminal marker, and this turns it into a job status
// the GUI can act on while the Agent process is still alive to report it. On the
// success path the Agent is restarted out from under us and this goroutine dies
// with it -- which is exactly the outcome the GUI is polling for -- so only the
// surviving (broken) cases reach the branches below.
func WatchDetachedSelfUpdateResult(job *jobrunner.Job, logPath string, timeout, restartGrace time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		outcome, ok := DetachedUpdateOutcome(logPath)
		if ok {
			FinishDetachedSelfUpdate(job, logPath, outcome, restartGrace)
			return
		}
		time.Sleep(DetachedSelfUpdatePollInterval)
	}
	job.Mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = fmt.Sprintf("detached self update produced no outcome within %s", timeout)
	job.Mu.Unlock()
	jobrunner.AppendJobLog(job, fmt.Sprintf("detached self update produced no outcome within %s; log: %s", timeout, logPath))
	jobrunner.AppendJobLog(job, "detached update log tail: "+TailLines(ReadTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update produced no outcome within %s", job.ID, timeout)
}

// DetachedUpdateOutcome reads the terminal marker the generated script writes.
// A failure marker is authoritative; a finishing marker only means the script
// ran to completion, which still has to be checked against this process.
func DetachedUpdateOutcome(logPath string) (string, bool) {
	content := ReadTextFile(logPath)
	if line := LastMatchingLine(content, "self update FAILED with exit code"); line != "" {
		return "failed: " + line, true
	}
	if line := LastMatchingLine(content, "self update finished at"); line != "" {
		return "finished: " + line, true
	}
	return "", false
}

// FinishDetachedSelfUpdate resolves a terminal marker into a job status.
func FinishDetachedSelfUpdate(job *jobrunner.Job, logPath, outcome string, restartGrace time.Duration) {
	if strings.HasPrefix(outcome, "failed: ") {
		detail := strings.TrimPrefix(outcome, "failed: ")
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = detail
		job.Mu.Unlock()
		jobrunner.AppendJobLog(job, "detached self update reported failure: "+detail)
		jobrunner.AppendJobLog(job, "detached update log tail: "+TailLines(ReadTextFile(logPath), 40))
		log.Printf("[self-update] %s: %s", job.ID, detail)
		return
	}

	// The script prints its finishing line after `systemctl restart`, which has
	// already stopped this process by then. Surviving it means the running Agent
	// was never replaced: the binary on disk may be new but this process still
	// reports the old version, which is precisely the state the GUI would wait
	// out its full window for.
	time.Sleep(restartGrace)
	job.Mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = "detached self update completed but the running Agent process was not restarted"
	job.Mu.Unlock()
	jobrunner.AppendJobLog(job, "detached self update finished but this Agent process survived; the service was not restarted")
	jobrunner.AppendJobLog(job, "detached update log tail: "+TailLines(ReadTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update finished but the Agent process was not restarted", job.ID)
}

func ReadTextFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

func LastMatchingLine(content, marker string) string {
	result := ""
	for _, line := range strings.Split(content, "\n") {
		if strings.Contains(line, marker) {
			result = strings.TrimSpace(line)
		}
	}
	return result
}

func TailLines(content string, count int) string {
	lines := strings.Split(strings.TrimRight(content, "\r\n"), "\n")
	if len(lines) > count {
		lines = lines[len(lines)-count:]
	}
	return strings.Join(lines, "\n")
}

func ShellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}
