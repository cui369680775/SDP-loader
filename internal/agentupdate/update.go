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

// RunningUnderSystemd reports whether this process was started by systemd.
// systemd exports INVOCATION_ID into every unit it starts, and
// install-agent.sh only writes a unit in the root install layout -- the
// user-mode layout runs the Agent under nohup with an agent.pid file and no
// systemd anywhere. So the variable's absence is what tells the two apart, and
// it needs no new on-disk marker to stay correct for already-installed nodes.
func RunningUnderSystemd() bool {
	return strings.TrimSpace(os.Getenv("INVOCATION_ID")) != ""
}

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

// SelfUpdateInstall describes how the running Agent was installed, so the
// detached re-install reproduces that same layout instead of guessing. A
// user-mode Agent keeps its binaries and config under the user's home with no
// systemd unit at all; re-running the installer with no arguments drops it back
// into the root layout (/opt/quic-remote + systemd + /etc/sdp-perf-agent),
// i.e. wrong directory, wrong config path, wrong restart, half-migrated node.
//
// Every field is something the running Agent already knows, so no new on-disk
// marker is needed and nodes installed by earlier builds keep working.
type SelfUpdateInstall struct {
	ManagerURL  string
	Transport   string
	DisplayName string
	ConfigPath  string
	InstallDir  string
	Listen      string
	UserMode    bool
	InsecureTLS bool
}

func RunSelfUpdateJob(job *jobrunner.Job, workDir string, install SelfUpdateInstall) {
	jobDir := filepath.Join(workDir, job.ID)
	outputDir := filepath.Join(jobDir, "output")
	_ = os.MkdirAll(outputDir, 0o755)
	job.Mu.Lock()
	job.OutputDir = outputDir
	job.Mu.Unlock()
	installURL := install.ManagerURL + "/api/bundle/install.sh"
	jobrunner.AppendJobLog(job, "starting self update from "+installURL)
	if runtime.GOOS == "linux" {
		unit, err := ScheduleLinuxSelfUpdate(job, installURL, outputDir, install)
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
		// 排队机制（systemd 单元或 user-mode 的 setsid 会话）都是异步的：schedule
		// 成功只代表「已交给后台」，脚本有没有真的跑起来完全无从得知。之前这里直接
		// 收工，后台静默失败时 GUI 只能空等 2 分钟然后报一个没有原因的超时。这里等
		// 一下日志落盘，拿不到就把 systemd 的现场（status/journal）抓回来写进任务，
		// 让失败立刻可见、可诊断。
		logPath := filepath.Join(outputDir, "self-update.log")
		if !VerifyDetachedSelfUpdateStart(job, unit, logPath, DetachedSelfUpdateStartGrace) {
			// A systemd transient unit that never ran must not strand the node:
			// fall back to the detached user-mode session so the very same install
			// script still gets a chance to run. When the systemd path was not used
			// (unit == "", already the user-mode path) there is nothing left to try.
			if unit != "" && RetrySelfUpdateAsUserMode(job, filepath.Join(outputDir, "self-update.sh"), logPath, DetachedSelfUpdateStartGrace) {
				WatchDetachedSelfUpdateResult(job, logPath, DetachedSelfUpdateWatchTimeout, DetachedSelfUpdateRestartGrace)
			}
			return
		}
		// 脚本跑起来之后还要继续盯到它收尾：日志一旦开始写，任何后续失败
		// （curl 失败、脚本退出码非 0、服务没被重启）都不会再被 systemd-run 反馈
		// 回来，任务会永久停在 done，GUI 只能等满窗口报一个没有原因的超时。
		WatchDetachedSelfUpdateResult(job, logPath, DetachedSelfUpdateWatchTimeout, DetachedSelfUpdateRestartGrace)
		return
	}
	shell := "sh"
	curlFlags := selfUpdateCurlFlags(install.InsecureTLS)
	args := []string{"-c", fmt.Sprintf("curl %s %s | bash", curlFlags, ShellQuote(installURL))}
	if runtime.GOOS == "windows" {
		shell = "powershell"
		download := fmt.Sprintf("iwr -UseBasicParsing '%s' | iex", strings.ReplaceAll(installURL, "'", "''"))
		if install.InsecureTLS {
			download = "[System.Net.ServicePointManager]::ServerCertificateValidationCallback={$true}; " + download
		}
		args = []string{"-NoProfile", "-Command", download}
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

func selfUpdateCurlFlags(insecureSkipVerify bool) string {
	if insecureSkipVerify {
		return "-fsSLk"
	}
	return "-fsSL"
}

// selfUpdateInstallArgs renders the installer flags that pin the re-install to
// this node's existing layout. Without them install.sh falls back to the root
// defaults (/opt/quic-remote, /etc/sdp-perf-agent/agent.yaml, systemd), so a
// user-mode node would be migrated into the root layout by its own update: the
// binaries land in an unwritable path and the restart targets a unit that was
// never installed. The resolved, reachable Manager URL is passed explicitly for
// the same reason -- the baked-in build-machine default is not necessarily
// reachable from this host, which is exactly what resolveReachableManagerURL
// exists to rule out.
func selfUpdateInstallArgs(install SelfUpdateInstall) string {
	managerURL := strings.TrimRight(strings.TrimSpace(install.ManagerURL), "/")
	args := []string{"--manager-url", managerURL}
	if value := strings.TrimSpace(install.Transport); value != "" {
		args = append(args, "--mode", value)
	}
	if value := strings.TrimSpace(install.DisplayName); value != "" {
		args = append(args, "--name", value)
	}
	if value := strings.TrimSpace(install.ConfigPath); value != "" {
		args = append(args, "--config", value)
	}
	if value := strings.TrimSpace(install.InstallDir); value != "" {
		args = append(args, "--install-dir", value)
	}
	if value := strings.TrimSpace(install.Listen); value != "" {
		args = append(args, "--listen", value)
	}
	if install.UserMode {
		args = append(args, "--user-mode")
	}
	quoted := make([]string, 0, len(args))
	for _, arg := range args {
		quoted = append(quoted, ShellQuote(arg))
	}
	return strings.Join(quoted, " ")
}

// selfUpdateScript renders the detached installer. It is kept apart from
// scheduling on purpose: running it for real means curling a bundle and
// executing install-agent.sh, which no test may do, while the rendering is the
// part that has to stay verifiable. The terminal markers are load bearing --
// DetachedUpdateOutcome reads them back to decide whether the install finished,
// so rewording them changes the protocol, not just the wording.
func selfUpdateScript(installURL, logPath string, install SelfUpdateInstall) string {
	installArgs := selfUpdateInstallArgs(install)
	curlFlags := selfUpdateCurlFlags(install.InsecureTLS)
	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail
rc=0
{
  echo "self update started at $(date -Is)"
  echo "install url: %s"
  echo "install args: %s"
  curl %s %s | bash -s -- %s || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "self update finished at $(date -Is)"
  else
    echo "self update FAILED with exit code $rc"
  fi
} >> %s 2>&1
exit "$rc"
`, installURL, installArgs, curlFlags, ShellQuote(installURL), installArgs, ShellQuote(logPath))
}

// systemdRunArgs builds the systemd-run invocation for the detached update
// unit. LimitNOFILE is pinned rather than inherited: a hardened PID1 with a
// multi-billion NOFILE makes any inheriting transient unit die with 205/LIMITS
// before the script runs. --collect is omitted on purpose so a unit that
// failed to start is still there for systemctl status to explain.
func systemdRunArgs(unit, scriptPath string) []string {
	return []string{"--unit", unit, "-p", "LimitNOFILE=1048576", "/bin/bash", scriptPath}
}

func ScheduleLinuxSelfUpdate(job *jobrunner.Job, installURL, outputDir string, install SelfUpdateInstall) (string, error) {
	logPath := filepath.Join(outputDir, "self-update.log")
	scriptPath := filepath.Join(outputDir, "self-update.sh")
	script := selfUpdateScript(installURL, logPath, install)
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		return "", err
	}
	// A user-mode node has neither root nor a systemd unit, so the systemd path
	// below cannot work there at all. Branch ahead of the LookPath so the
	// doomed attempt is never made.
	if install.UserMode {
		return scheduleUserModeSelfUpdate(job, scriptPath, logPath)
	}
	if _, err := exec.LookPath("systemd-run"); err != nil {
		return "", fmt.Errorf("systemd-run not found; self update must run outside quic-remote-agent service, please run manually: curl %s %s | sudo bash", selfUpdateCurlFlags(install.InsecureTLS), ShellQuote(installURL))
	}
	unit := strings.NewReplacer(":", "-", ".", "-", "_", "-").Replace(job.ID)
	jobrunner.AppendJobLog(job, "scheduling detached systemd update unit: "+unit)
	// Hardened images in the field (Kylin and friends) run PID1 with an
	// RLIMIT_NOFILE above 10^9. A transient unit inherits that value and then
	// dies instantly with 205/LIMITS -- "Failed to adjust resource limit
	// RLIMIT_NOFILE: Operation not permitted" at step LIMITS -- before the
	// script ever runs, which is why verification 20s later sees no log at all.
	// 1048576 is the same ceiling the Agent unit file itself pins, so it is
	// provably settable wherever the Agent already runs. --collect is
	// deliberately NOT passed: a reaped failed unit would leave the GUI with no
	// diagnosis, while a kept one still shows the LIMITS failure in
	// systemctl status.
	cmd := exec.Command("systemd-run", systemdRunArgs(unit, scriptPath)...)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(string(out), "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				jobrunner.AppendJobLog(job, line)
			}
		}
	}
	if err != nil {
		// systemd's own diagnosis ("Failed to connect to bus", "Unit already
		// exists", an option this host's systemd is too old to know) is the only
		// actionable part, and job.Error is the field the GUI renders, so it has
		// to travel with the wrapped error instead of being left behind in the
		// log lines the GUI never shows.
		if detail := strings.TrimSpace(string(out)); detail != "" {
			return "", fmt.Errorf("schedule systemd self update failed: %w: %s", err, TailLines(detail, 10))
		}
		return "", fmt.Errorf("schedule systemd self update failed: %w", err)
	}
	jobrunner.AppendJobLog(job, "self update has been scheduled; quic-remote-agent may restart shortly")
	jobrunner.AppendJobLog(job, "detached update log: "+logPath)
	return unit, nil
}

// scheduleUserModeSelfUpdate detaches the install script the same way a
// user-mode Agent itself is started: its own session, stdio on /dev/null, no
// systemd involved. systemd-run in system mode needs root and a system manager,
// so on a user-mode node it could only ever exit 1 -- that was the whole
// failure, surfaced as a bare "exit status 1" with no usable reason attached.
//
// setsid is preferred because a fresh child of the Agent is not a process group
// leader, so the child lands in a brand-new session and nothing the installer
// does to this process group can take the update down with it. Where setsid is
// unavailable, nohup still detaches stdio and ignores SIGHUP, which is enough to
// outlive the Agent.
func scheduleUserModeSelfUpdate(job *jobrunner.Job, scriptPath, logPath string) (string, error) {
	launcher := "setsid"
	if _, err := exec.LookPath("setsid"); err != nil {
		launcher = "nohup"
		jobrunner.AppendJobLog(job, "setsid not found; falling back to nohup for the detached update session")
	}
	jobrunner.AppendJobLog(job, "scheduling detached user-mode update session via "+launcher)
	// Nil stdio connects the child to /dev/null; the script writes everything
	// into logPath itself, so no pipe back to the Agent is needed.
	cmd := exec.Command(launcher, "/bin/bash", scriptPath)
	applyHiddenProcess(cmd)
	if err := cmd.Start(); err != nil {
		return "", fmt.Errorf("start detached user-mode self update failed: %w", err)
	}
	// The install script stops and replaces this very process, so it may still
	// be running when the Agent goes away. Releasing the handle keeps it out of
	// Go's wait bookkeeping instead of leaving a zombie behind.
	// A systemd-managed Agent runs with KillMode=control-group, so a script
	// still inside the unit cgroup is killed by the very "systemctl stop" the
	// installer performs -- the fallback would take the Agent down and never
	// bring it back. Moving the fresh session into a sibling cgroup first makes
	// it survive the restart. Where there is no cgroup tree to move into (a
	// user-mode node has no unit that could stop it), leaving it alone is
	// correct.
	moveProcessOutOfUnitCgroup(job, cmd.Process.Pid)
	_ = cmd.Process.Release()
	jobrunner.AppendJobLog(job, "self update has been scheduled; quic-remote-agent may restart shortly")
	jobrunner.AppendJobLog(job, "detached update log: "+logPath)
	// No unit name: nothing on this node has one, so the verification step must
	// not go hunting for a systemd unit that cannot exist.
	return "", nil
}

// selfUpdateCgroupName is the sibling cgroup a detached update session is
// moved into so the installer can restart the Agent without the restart
// taking the installer with it.
const selfUpdateCgroupName = "sdp-self-update"

// moveProcessOutOfUnitCgroup re-parents a freshly detached process under its
// own cgroup. cgroup v2 is the unified hierarchy at the root; v1 mounts one
// hierarchy per controller and the move has to happen in each of them, with
// "systemd" being the one systemd itself kills from.
func moveProcessOutOfUnitCgroup(job *jobrunner.Job, pid int) {
	const root = "/sys/fs/cgroup"
	if _, err := os.Stat(filepath.Join(root, "cgroup.procs")); err == nil {
		if moveProcessToCgroup(job, root, selfUpdateCgroupName+".scope", pid) {
			jobrunner.AppendJobLog(job, "detached update session moved out of the Agent cgroup ("+selfUpdateCgroupName+") so the Agent can be restarted underneath it")
		}
		return
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	moved := false
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		base := filepath.Join(root, entry.Name())
		if _, err := os.Stat(filepath.Join(base, "cgroup.procs")); err != nil {
			continue
		}
		if moveProcessToCgroup(job, base, selfUpdateCgroupName, pid) {
			moved = true
		}
	}
	if moved {
		jobrunner.AppendJobLog(job, "detached update session moved out of the Agent cgroup ("+selfUpdateCgroupName+") so the Agent can be restarted underneath it")
	}
	if !moved {
		jobrunner.AppendJobLog(job, "could not move the detached update session out of the Agent cgroup; a unit restart may take it down with the Agent")
	}
}

func moveProcessToCgroup(job *jobrunner.Job, base, name string, pid int) bool {
	dir := filepath.Join(base, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		jobrunner.AppendJobLog(job, "cannot create cgroup "+dir+": "+err.Error())
		return false
	}
	if err := os.WriteFile(filepath.Join(dir, "cgroup.procs"), []byte(strconv.Itoa(pid)), 0o644); err != nil {
		jobrunner.AppendJobLog(job, "cannot move the detached update session into "+dir+": "+err.Error())
		return false
	}
	return true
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
	if unit == "" {
		// user-mode 节点上根本没有 unit 可查，systemctl 的输出只会是噪音，
		// 真正该看的是脚本路径本身。
		detail += " [no systemd unit on this node; the update runs as a detached user-mode session]"
	} else if out, err := exec.Command("systemctl", "status", unit, "--no-pager", "-l", "-n", "20").CombinedOutput(); strings.TrimSpace(string(out)) != "" {
		// systemctl status exits non-zero for a failed unit and its output is the
		// only place the LIMITS/startup reason lives, so the text is what matters,
		// not the exit code.
		detail += "\n" + strings.TrimSpace(string(out))
		if err != nil {
			detail += fmt.Sprintf(" [systemctl status exit: %v]", err)
		}
	} else if err != nil {
		detail += fmt.Sprintf(" [systemctl status failed: %v]", err)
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

// RetrySelfUpdateAsUserMode re-runs a self-update whose systemd transient unit
// was accepted but never actually executed. Hosts that accept systemd-run and
// then silently drop the unit (containers, nested virtualization, locked-down
// systemd) used to leave the node permanently un-updatable: every attempt died
// in VerifyDetachedSelfUpdateStart against an empty log. Re-running the exact
// same install script as a detached user-mode session sidesteps the broken unit
// machinery, and the script's own restart logic still applies on success.
//
// It reports whether the detached session actually started writing its log.
func RetrySelfUpdateAsUserMode(job *jobrunner.Job, scriptPath, logPath string, grace time.Duration) bool {
	if _, err := os.Stat(scriptPath); err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "self update fallback unavailable: install script missing: " + err.Error()
		job.Mu.Unlock()
		return false
	}
	jobrunner.AppendJobLog(job, "systemd transient unit did not start; retrying the update as a detached user-mode session")
	// Clear the failure VerifyDetachedSelfUpdateStart just recorded: the job is
	// running again, not failed.
	job.Mu.Lock()
	job.Status = "running"
	job.ExitCode = -1
	job.Error = ""
	job.FinishedAt = time.Time{}
	job.Mu.Unlock()
	if _, err := scheduleUserModeSelfUpdate(job, scriptPath, logPath); err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return false
	}
	return VerifyDetachedSelfUpdateStart(job, "", logPath, grace)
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
