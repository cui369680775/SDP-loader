package agentupdate

import (
	"runtime"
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

// user-mode 节点自更新曾经必然失败：脚本不带参数地跑 install.sh，会把 Agent
// 装回 root 形态（/opt/quic-remote + systemd + /etc/sdp-perf-agent）。这里锁定
// 真实的安装参数必须一路透传到脚本里，否则重装等于把节点迁移到错误的形态。
func TestSelfUpdateScriptCarriesUserModeInstallLayout(t *testing.T) {
	install := SelfUpdateInstall{
		ManagerURL:  "http://10.0.0.9:18081",
		Transport:   "reverse",
		DisplayName: "monitor-01",
		ConfigPath:  "/home/monitor/quic-remote/agent.yaml",
		InstallDir:  "/home/monitor/quic-remote",
		Listen:      "127.0.0.1:18081",
		UserMode:    true,
	}
	script := selfUpdateScript("http://10.0.0.9:18081/api/bundle/install.sh", "/tmp/self-update.log", install)

	for _, want := range []string{
		"'--user-mode'",
		"'--manager-url' 'http://10.0.0.9:18081'",
		"'--config' '/home/monitor/quic-remote/agent.yaml'",
		"'--install-dir' '/home/monitor/quic-remote'",
		"'--listen' '127.0.0.1:18081'",
		"'--mode' 'reverse'",
		// 参数必须真正喂给 install.sh，而不是只打印出来。
		"| bash -s -- ",
		// 终止标记被 DetachedUpdateOutcome 读回判断安装是否收尾，改文案等于改协议。
		"self update finished at",
		"self update FAILED with exit code",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("self update script missing %q\nscript:\n%s", want, script)
		}
	}
}

// root 安装不能被误判成 user-mode：一旦多传一个 --user-mode，install-agent.sh
// 就会跳过 systemd 改用 nohup，等于把一个 systemd 节点悄悄降级。
func TestSelfUpdateScriptOmitsUserModeForSystemdInstall(t *testing.T) {
	script := selfUpdateScript("http://10.0.0.9:18081/api/bundle/install.sh", "/tmp/self-update.log", SelfUpdateInstall{
		ManagerURL: "http://10.0.0.9:18081",
		ConfigPath: "/etc/sdp-perf-agent/agent.yaml",
		InstallDir: "/opt/quic-remote",
	})
	if strings.Contains(script, "--user-mode") {
		t.Fatalf("a systemd install must not be re-installed as user-mode:\n%s", script)
	}
	if !strings.Contains(script, "/opt/quic-remote") || !strings.Contains(script, "/etc/sdp-perf-agent/agent.yaml") {
		t.Fatalf("root install layout must still be pinned:\n%s", script)
	}
}

// Manager 地址末尾带斜杠时不能拼出 //api/bundle；同时空的可选参数不该产生
// 空的命令行参数，那会让 install.sh 的 while 循环吃到空串。
func TestSelfUpdateInstallArgsTrimAndSkipEmptyValues(t *testing.T) {
	args := selfUpdateInstallArgs(SelfUpdateInstall{ManagerURL: "http://10.0.0.9:18081/"})
	if !strings.Contains(args, "'--manager-url' 'http://10.0.0.9:18081'") {
		t.Fatalf("manager url must be trimmed, got %q", args)
	}
	if strings.Contains(args, "''") {
		t.Fatalf("empty optional values must be skipped, got %q", args)
	}
}

func TestSelfUpdateScriptAddsInsecureCurlOnlyWhenConfigured(t *testing.T) {
	trusted := selfUpdateScript("https://manager.example/api/bundle/install.sh", "/tmp/self-update.log", SelfUpdateInstall{
		ManagerURL: "https://manager.example",
	})
	if strings.Contains(trusted, "curl -fsSLk") {
		t.Fatalf("a trusted Manager certificate must keep curl verification:\n%s", trusted)
	}
	if !strings.Contains(trusted, "curl -fsSL 'https://manager.example/api/bundle/install.sh'") {
		t.Fatalf("trusted self-update curl command missing:\n%s", trusted)
	}

	selfSigned := selfUpdateScript("https://192.168.91.208:60443/api/bundle/install.sh", "/tmp/self-update.log", SelfUpdateInstall{
		ManagerURL:  "https://192.168.91.208:60443",
		InsecureTLS: true,
	})
	if !strings.Contains(selfSigned, "curl -fsSLk 'https://192.168.91.208:60443/api/bundle/install.sh'") {
		t.Fatalf("self-signed self-update must skip certificate verification:\n%s", selfSigned)
	}
}

// user-mode 路径不返回 unit 名，验证阶段就不能去查一个根本不存在的 systemd unit。
func TestVerifyDetachedSelfUpdateStartWithoutUnitSkipsSystemctl(t *testing.T) {
	job := &jobrunner.Job{ID: "self-update-user-mode", Status: "done", ExitCode: 0, LogMode: "debug", LogLines: []string{}}

	VerifyDetachedSelfUpdateStart(job, "", filepath.Join(t.TempDir(), "self-update.log"), 100*time.Millisecond)

	job.Mu.Lock()
	status, jobErr, logs := job.Status, job.Error, strings.Join(job.LogLines, "\n")
	job.Mu.Unlock()
	if status != "failed" {
		t.Fatalf("status=%q, want failed when the detached session never wrote a log", status)
	}
	if !strings.Contains(jobErr, "did not start within") {
		t.Fatalf("error = %q, want the did-not-start reason", jobErr)
	}
	if strings.Contains(logs, "systemctl status") {
		t.Fatalf("a node without a systemd unit must not go looking for one:\n%s", logs)
	}
}

// INVOCATION_ID 是区分两种安装形态的唯一依据：install-agent.sh 只在 root 形态
// 下写 unit，user-mode 形态只有 nohup + agent.pid。
func TestRunningUnderSystemdFollowsInvocationID(t *testing.T) {
	t.Setenv("INVOCATION_ID", "")
	if RunningUnderSystemd() {
		t.Fatal("an unset INVOCATION_ID means nohup-started, i.e. not systemd-managed")
	}
	t.Setenv("INVOCATION_ID", "  ")
	if RunningUnderSystemd() {
		t.Fatal("a blank INVOCATION_ID must not count as systemd-managed")
	}
	t.Setenv("INVOCATION_ID", "5f3a1b2c4d5e6f")
	if !RunningUnderSystemd() {
		t.Fatal("systemd exports INVOCATION_ID into every unit it starts")
	}
}

// 201 这类节点上 systemd-run 会「接受」瞬态单元却从不真正执行，脚本连第一行
// 都没写进日志。systemd 路径失败后必须自动回退到 setsid 分离会话，节点才不是
// 永久更新不了；这里覆盖回退把 failed 复位并真的把脚本拉起来。
func TestRetrySelfUpdateAsUserModeRestartsTheJobAndDetachesScript(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("detached user-mode session needs a POSIX shell and setsid/nohup")
	}
	outputDir := t.TempDir()
	scriptPath := filepath.Join(outputDir, "self-update.sh")
	logPath := filepath.Join(outputDir, "self-update.log")
	// 脚本一启动就往日志写一行：VerifyDetachedSelfUpdateStart 靠的正是这个信号。
	script := "#!/usr/bin/env bash\necho \"self update started\" >> " + logPath + "\nsleep 5\n"
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	job := &jobrunner.Job{ID: "self-update-fallback", Status: "failed", ExitCode: 1, Error: "detached self update did not start within 20s", LogMode: "debug", LogLines: []string{}}

	if !RetrySelfUpdateAsUserMode(job, scriptPath, logPath, 10*time.Second) {
		t.Fatalf("fallback should have detached the script and seen its log; job=%+v", job)
	}

	job.Mu.Lock()
	status, jobErr, logs := job.Status, job.Error, strings.Join(job.LogLines, "\n")
	job.Mu.Unlock()
	if status == "failed" || jobErr != "" {
		t.Fatalf("fallback must clear the previous failure, got status=%q err=%q", status, jobErr)
	}
	if !strings.Contains(logs, "retrying the update as a detached user-mode session") {
		t.Fatalf("the fallback decision must be visible in the job log:\n%s", logs)
	}
}

// 201 的 PID1 把 RLIMIT_NOFILE 顶到 10 亿以上，继承该值的瞬态单元会在
// LIMITS 步直接EPERM 退出（205/LIMITS），脚本一行都跑不到。参数里必须显式
// 钉住和 Agent unit 同一个 NOFILE 上限，且不能带 --collect 把失败现场回收掉。
func TestSystemdRunArgsPinNoFileLimitAndKeepFailedUnit(t *testing.T) {
	args := systemdRunArgs("self-update-x", "/tmp/self-update.sh")
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "-p LimitNOFILE=1048576") {
		t.Fatalf("transient unit must pin LimitNOFILE, got %q", joined)
	}
	if strings.Contains(joined, "--collect") {
		t.Fatalf("a reaped failed unit hides the 205/LIMITS reason from the GUI, got %q", joined)
	}
	if args[len(args)-1] != "/tmp/self-update.sh" || args[len(args)-2] != "/bin/bash" {
		t.Fatalf("the install script must be the systemd-run payload, got %q", args)
	}
}

func TestRetrySelfUpdateAsUserModeFailsWhenScriptIsGone(t *testing.T) {
	outputDir := t.TempDir()
	job := &jobrunner.Job{ID: "self-update-noscript", Status: "failed", ExitCode: 1, LogMode: "debug", LogLines: []string{}}

	if RetrySelfUpdateAsUserMode(job, filepath.Join(outputDir, "missing.sh"), filepath.Join(outputDir, "self-update.log"), 100*time.Millisecond) {
		t.Fatal("fallback must not report success when the install script is missing")
	}

	job.Mu.Lock()
	defer job.Mu.Unlock()
	if job.Status != "failed" || !strings.Contains(job.Error, "install script missing") {
		t.Fatalf("expected a clear missing-script failure, got status=%q err=%q", job.Status, job.Error)
	}
}
