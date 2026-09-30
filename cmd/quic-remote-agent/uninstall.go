package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strings"
)

// agentInstallFileNames are the files install-agent.sh drops into the binary
// directory. They are removed individually when the directory also holds other
// programs (see sharedInstallDir), so an uninstall never takes a neighbour
// down with it.
var agentInstallFileNames = []string{
	"quic-remote-agent",
	"quic-remote-agent.exe",
	"quic-loader",
	"business-loader",
	"seed-loader",
	"wg-loader",
	"iperf3",
	"agentctl",
	"manifest.json",
	"restart-agent.sh",
	"agent.pid",
	"agent.log",
}

// handleSelfUninstall takes this Agent off a host the Manager has no SSH
// credentials for (installed with `curl install.sh | sudo bash`).
//
// Everything verifiable runs synchronously so the caller gets a report and a
// half-done uninstall can be retried; the service stop is handed to a detached
// child afterwards, because `systemctl stop` takes this very process down and
// Restart=always would bring an os.Exit back.
func (s *Server) handleSelfUninstall(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Confirm string `json:"confirm"`
	}
	_ = decodeJSON(r.Body, &req)
	if strings.TrimSpace(req.Confirm) != "uninstall" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "confirm=uninstall is required"})
		return
	}
	if !s.uninstalling.CompareAndSwap(false, true) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "卸载已在进行中"})
		return
	}
	steps, failures := s.runSelfUninstall()
	ok := len(failures) == 0
	writeJSON(w, http.StatusOK, map[string]any{"ok": ok, "steps": steps, "failures": failures})
	if ok {
		go s.stopSelfAfterUninstall()
		return
	}
	// 半途失败时把控制权还回来，允许 Manager 重试（或改走 SSH 卸载）。
	s.uninstalling.Store(false)
}

// runSelfUninstall does the destructive work in-process: tracked jobs first
// (user-mode installs have no systemd cgroup to sweep them up), then the
// install artifacts, config and leftover namespaces.
func (s *Server) runSelfUninstall() ([]string, []string) {
	steps := []string{}
	failures := []string{}

	jobSteps, jobFailures := s.stopTrackedJobsForUninstall()
	steps = append(steps, jobSteps...)
	failures = append(failures, jobFailures...)

	artifactSteps, artifactFailures := removeAgentArtifacts(executableDir(), s.configPath, s.workDir)
	steps = append(steps, artifactSteps...)
	failures = append(failures, artifactFailures...)

	nsSteps, nsFailures := cleanupSdpClientNamespaces()
	steps = append(steps, nsSteps...)
	failures = append(failures, nsFailures...)

	return steps, failures
}

// stopTrackedJobsForUninstall kills what this process spawned (loaders, iperf3,
// ...) plus the managed Categraf collectors. Under systemd those would die with
// the service cgroup anyway; user-mode (nohup) installs have nothing to catch
// them, and an uninstall that leaves loaders running is not a cleanup.
func (s *Server) stopTrackedJobsForUninstall() ([]string, []string) {
	steps := []string{}
	failures := []string{}
	killed := 0

	s.mu.Lock()
	jobs := make([]*jobrunner.Job, 0, len(s.jobs))
	for _, job := range s.jobs {
		jobs = append(jobs, job)
	}
	s.mu.Unlock()
	for _, job := range jobs {
		job.Mu.Lock()
		processes := make([]*os.Process, 0, 2)
		if job.Process != nil {
			processes = append(processes, job.Process)
		}
		for _, child := range job.Children {
			if child != nil && child.Process != nil {
				processes = append(processes, child.Process)
			}
		}
		job.Mu.Unlock()
		for _, process := range processes {
			if err := process.Kill(); err == nil {
				killed++
			}
		}
	}
	if killed > 0 {
		steps = append(steps, fmt.Sprintf("已停止 %d 个本进程托管的任务", killed))
	}

	s.mu.Lock()
	collectorIDs := make([]string, 0, len(s.categrafJobs))
	for id := range s.categrafJobs {
		collectorIDs = append(collectorIDs, id)
	}
	s.mu.Unlock()
	for _, id := range collectorIDs {
		// cleanup=true：进程和它自己的 per-run 目录一起收走。
		if _, ok := s.stopCategrafJob(id, true); !ok {
			failures = append(failures, fmt.Sprintf("回收采集器 %s 失败：任务已不存在", id))
		} else {
			steps = append(steps, "已回收采集器 "+id)
		}
	}

	if killed == 0 && len(collectorIDs) == 0 {
		steps = append(steps, "没有仍在运行的压测任务")
	}
	return steps, failures
}

// stopSelfAfterUninstall hands the service stop to a detached child: stopping
// the unit takes this process down (KillMode=control-group), so the HTTP
// response would never reach the Manager, and Restart=always means a plain
// os.Exit would just bring the Agent back.
func (s *Server) stopSelfAfterUninstall() {
	command, args := stopSelfUninstallCommand(os.Getpid())
	cmd := exec.Command(command, args...)
	applyHiddenProcess(cmd)
	if err := cmd.Start(); err != nil {
		log.Printf("[uninstall] 无法安排服务停止：%v", err)
		return
	}
	go func() { _, _ = cmd.Process.Wait() }()
}

// stopSelfUninstallCommand is separated for testability: the child waits so the
// response can flush, then stops the service explicitly (the unit is installed
// with Restart=always, so exiting on our own would restart the Agent).
func stopSelfUninstallCommand(pid int) (string, []string) {
	if runtime.GOOS == "windows" {
		return "cmd", []string{"/c", fmt.Sprintf("sc.exe stop sdp-perf-agent >nul 2>&1 || taskkill /pid %d /f", pid)}
	}
	return "sh", []string{"-c", fmt.Sprintf("sleep 1; systemctl disable --now sdp-perf-agent >/dev/null 2>&1 || kill -TERM %d", pid)}
}

// removeAgentArtifacts deletes the installed files. Two safety rails keep it
// from damaging a host it does not own: a directory shared with other programs
// (the Manager's own folder for the bundled local Agent) only loses the Agent
// files, and a directory that does not look like an Agent install is refused.
func removeAgentArtifacts(installDir, configPath, workDir string) ([]string, []string) {
	steps := []string{}
	failures := []string{}

	installDir = strings.TrimSpace(installDir)
	switch {
	case installDir == "":
		// No executable path: only the config removal below applies.
	case sharedInstallDir(installDir):
		removed := 0
		for _, name := range agentInstallFileNames {
			target := filepath.Join(installDir, name)
			if _, err := os.Stat(target); err != nil {
				continue
			}
			if err := os.Remove(target); err != nil {
				failures = append(failures, fmt.Sprintf("删除 %s 失败：%v", target, err))
				continue
			}
			removed++
		}
		steps = append(steps, fmt.Sprintf("已删除安装目录中的 %d 个 Agent 文件（目录被其它程序共用，保留 %s）", removed, installDir))
	case agentInstallDir(installDir):
		if err := os.RemoveAll(installDir); err != nil {
			failures = append(failures, fmt.Sprintf("删除安装目录 %s 失败：%v", installDir, err))
		} else {
			steps = append(steps, "已删除安装目录 "+installDir)
		}
	default:
		failures = append(failures, fmt.Sprintf("目录不是 Agent 安装布局，已跳过删除：%s", installDir))
	}

	if strings.TrimSpace(configPath) != "" {
		if err := os.Remove(configPath); err == nil {
			steps = append(steps, "已删除配置文件 "+configPath)
		} else if !os.IsNotExist(err) {
			failures = append(failures, fmt.Sprintf("删除配置文件 %s 失败：%v", configPath, err))
		}
		configDir := filepath.Dir(configPath)
		// 只回收 Agent 自己的配置目录（/etc/sdp-perf-agent），绝不动它的上层。
		if filepath.Base(configDir) == "sdp-perf-agent" {
			if err := os.RemoveAll(configDir); err != nil && !os.IsNotExist(err) {
				failures = append(failures, fmt.Sprintf("删除配置目录 %s 失败：%v", configDir, err))
			} else {
				steps = append(steps, "已删除配置目录 "+configDir)
			}
		}
	}

	if strings.TrimSpace(workDir) != "" {
		if absWork, err := filepath.Abs(workDir); err == nil {
			absInstall, _ := filepath.Abs(installDir)
			switch {
			case absInstall == "" || absInstall == ".":
			case strings.HasPrefix(absWork+string(filepath.Separator), absInstall+string(filepath.Separator)):
				// 标准安装把 work_dir 放在安装目录里（remote-jobs），已随目录删除。
				steps = append(steps, "工作目录已随安装目录删除："+workDir)
			case absWork == absInstall:
			default:
				// 自定义工作目录可能被多个工具共用，不猜、不删，只报给调用方。
				steps = append(steps, "自定义工作目录保留："+workDir)
			}
		}
	}

	return steps, failures
}

// sharedInstallDir reports whether the directory also holds the Manager (the
// desktop layout for the bundled local Agent). Removing such a directory would
// take the Manager itself down, so only the Agent files are removed there.
func sharedInstallDir(dir string) bool {
	for _, name := range []string{"quic-agent-manager", "quic-agent-manager.exe"} {
		if fileExists(filepath.Join(dir, name)) {
			return true
		}
	}
	return false
}

func agentInstallDir(dir string) bool {
	for _, name := range []string{"quic-remote-agent", "quic-remote-agent.exe", "manifest.json"} {
		if fileExists(filepath.Join(dir, name)) {
			return true
		}
	}
	return false
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// cleanupSdpClientNamespaces removes the WireGuard namespaces the test runs
// left behind. It needs root/CAP_NET_ADMIN, so failures are reported instead of
// aborting the uninstall.
func cleanupSdpClientNamespaces() ([]string, []string) {
	if runtime.GOOS != "linux" {
		return nil, nil
	}
	if _, err := exec.LookPath("ip"); err != nil {
		return nil, nil
	}
	output, err := exec.Command("ip", "netns", "list").CombinedOutput()
	if err != nil {
		return nil, []string{fmt.Sprintf("列出网络命名空间失败：%v", err)}
	}
	names := []string{}
	for _, line := range strings.Split(string(output), "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) > 0 && strings.HasPrefix(fields[0], "sdp-client-") {
			names = append(names, fields[0])
		}
	}
	if len(names) == 0 {
		return []string{"没有残留的 sdp-client-* 网络命名空间"}, nil
	}
	steps := []string{}
	failures := []string{}
	removed := 0
	for _, name := range names {
		if out, err := exec.Command("ip", "netns", "delete", name).CombinedOutput(); err != nil {
			failures = append(failures, fmt.Sprintf("删除命名空间 %s 失败：%v %s", name, err, strings.TrimSpace(string(out))))
			continue
		}
		removed++
	}
	if removed > 0 {
		steps = append(steps, fmt.Sprintf("已删除 %d 个网络命名空间（%s）", removed, strings.Join(names, ", ")))
	}
	return steps, failures
}

// executableDir is where the binaries live, and on a standard install where
// work_dir (remote-jobs) lives too.
func executableDir() string {
	self, err := os.Executable()
	if err != nil {
		return ""
	}
	resolved, err := filepath.EvalSymlinks(self)
	if err != nil {
		resolved = self
	}
	return filepath.Dir(resolved)
}
