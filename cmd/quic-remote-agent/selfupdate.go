package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/agentconfig"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode"
)

func (s *Server) handleSelfUpdate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	_ = decodeJSON(r.Body, &req)
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required; agent was not started with -manager-url"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	jobID := "self-update-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "running",
		ExitCode:  -1,
		StartedAt: time.Now(),
		Command:   "self-update via " + managerURL,
		Kind:      "self_update",
		LogMode:   "debug",
		LogLines:  []string{fmt.Sprintf("self update job started: %s", jobID)},
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	go s.runSelfUpdateJob(job, managerURL)
	writeJSON(w, http.StatusOK, StartResponse{JobID: job.ID, Status: job.Status, Command: job.Command})
}

func (s *Server) handleSelfUpdatePreflight(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(managerURL + "/api/bundle/info")
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": err.Error()})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": fmt.Sprintf("bundle info HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))})
		return
	}
	var info struct {
		BundleVersion  string         `json:"bundle_version"`
		BundleReady    bool           `json:"bundle_ready"`
		BundleManifest map[string]any `json:"bundle_manifest"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": "invalid bundle info: " + err.Error()})
		return
	}
	revision, _ := info.BundleManifest["bundle_revision"].(string)
	revision = strings.TrimSpace(revision)
	if !info.BundleReady || !releaseVersionAtLeast(info.BundleVersion, agentVersion) || revision == "" {
		writeJSON(w, http.StatusConflict, map[string]any{"reachable": false, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision, "error": "manager bundle is incomplete or older than this Agent release"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reachable": true, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision})
}

func releaseVersionAtLeast(version, minimum string) bool {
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

func (s *Server) runSelfUpdateJob(job *jobrunner.Job, managerURL string) {
	jobDir := filepath.Join(s.workDir, job.ID)
	outputDir := filepath.Join(jobDir, "output")
	_ = os.MkdirAll(outputDir, 0o755)
	job.Mu.Lock()
	job.OutputDir = outputDir
	job.Mu.Unlock()
	installURL := managerURL + "/api/bundle/install.sh"
	jobrunner.AppendJobLog(job, "starting self update from "+installURL)
	if runtime.GOOS == "linux" {
		unit, err := scheduleLinuxSelfUpdate(job, installURL, outputDir)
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
		if !verifyDetachedSelfUpdateStart(job, unit, filepath.Join(outputDir, "self-update.log"), detachedSelfUpdateStartGrace) {
			return
		}
		// 脚本跑起来之后还要继续盯到它收尾：日志一旦开始写，任何后续失败
		// （curl 失败、脚本退出码非 0、服务没被重启）都不会再被 systemd-run 反馈
		// 回来，任务会永久停在 done，GUI 只能等满窗口报一个没有原因的超时。
		watchDetachedSelfUpdateResult(job, filepath.Join(outputDir, "self-update.log"), detachedSelfUpdateWatchTimeout, detachedSelfUpdateRestartGrace)
		return
	}
	shell := "sh"
	args := []string{"-c", fmt.Sprintf("curl -fsSL %s | bash", shellQuote(installURL))}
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

func scheduleLinuxSelfUpdate(job *jobrunner.Job, installURL, outputDir string) (string, error) {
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
`, installURL, shellQuote(installURL), shellQuote(logPath))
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

// detachedSelfUpdateStartGrace is how long we wait for the detached update unit
// to actually start writing its log before declaring the update dead.
const detachedSelfUpdateStartGrace = 20 * time.Second

// detachedSelfUpdateWatchTimeout bounds how long we keep watching the detached
// unit for a terminal marker. On a healthy update this goroutine dies long
// before it with the Agent process, so the budget only ever costs anything when
// the install is genuinely still running or genuinely stuck.
const detachedSelfUpdateWatchTimeout = 10 * time.Minute

// detachedSelfUpdatePollInterval is how often the detached log is re-read.
const detachedSelfUpdatePollInterval = 2 * time.Second

// detachedSelfUpdateRestartGrace is the quiet period between seeing the install
// script finish and concluding this process was not restarted. `systemctl
// restart` blocks until the service has stopped, and the script only prints its
// finishing line after the restart, so a surviving process is not a race -- the
// grace is belt and braces for a slow supervisor.
const detachedSelfUpdateRestartGrace = 10 * time.Second

// verifyDetachedSelfUpdateStart closes the gap between "systemd-run accepted the
// unit" and "the install script is actually running". When the script never
// starts, the job used to stay "done" forever, so the GUI had nothing to report
// but a two-minute timeout with no reason; here the unit's systemd state is
// captured into the job instead, and the job is flipped to failed.
//
// It reports whether the unit started, because starting is only the beginning:
// see watchDetachedSelfUpdateResult for what happens next.
func verifyDetachedSelfUpdateStart(job *jobrunner.Job, unit, logPath string, grace time.Duration) bool {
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

// watchDetachedSelfUpdateResult keeps tracking the detached install once it has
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
func watchDetachedSelfUpdateResult(job *jobrunner.Job, logPath string, timeout, restartGrace time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		outcome, ok := detachedUpdateOutcome(logPath)
		if ok {
			finishDetachedSelfUpdate(job, logPath, outcome, restartGrace)
			return
		}
		time.Sleep(detachedSelfUpdatePollInterval)
	}
	job.Mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = fmt.Sprintf("detached self update produced no outcome within %s", timeout)
	job.Mu.Unlock()
	jobrunner.AppendJobLog(job, fmt.Sprintf("detached self update produced no outcome within %s; log: %s", timeout, logPath))
	jobrunner.AppendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update produced no outcome within %s", job.ID, timeout)
}

// detachedUpdateOutcome reads the terminal marker the generated script writes.
// A failure marker is authoritative; a finishing marker only means the script
// ran to completion, which still has to be checked against this process.
func detachedUpdateOutcome(logPath string) (string, bool) {
	content := readTextFile(logPath)
	if line := lastMatchingLine(content, "self update FAILED with exit code"); line != "" {
		return "failed: " + line, true
	}
	if line := lastMatchingLine(content, "self update finished at"); line != "" {
		return "finished: " + line, true
	}
	return "", false
}

// finishDetachedSelfUpdate resolves a terminal marker into a job status.
func finishDetachedSelfUpdate(job *jobrunner.Job, logPath, outcome string, restartGrace time.Duration) {
	if strings.HasPrefix(outcome, "failed: ") {
		detail := strings.TrimPrefix(outcome, "failed: ")
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = detail
		job.Mu.Unlock()
		jobrunner.AppendJobLog(job, "detached self update reported failure: "+detail)
		jobrunner.AppendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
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
	jobrunner.AppendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update finished but the Agent process was not restarted", job.ID)
}

func readTextFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

func lastMatchingLine(content, marker string) string {
	result := ""
	for _, line := range strings.Split(content, "\n") {
		if strings.Contains(line, marker) {
			result = strings.TrimSpace(line)
		}
	}
	return result
}

func tailLines(content string, count int) string {
	lines := strings.Split(strings.TrimRight(content, "\r\n"), "\n")
	if len(lines) > count {
		lines = lines[len(lines)-count:]
	}
	return strings.Join(lines, "\n")
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

func startManagerRegistrationLoop(managerURL, publicURL, listen, agentName string, authToken func() string, agentID string, allowedRoles []string, labels map[string]string) {
	managerURL = strings.TrimRight(strings.TrimSpace(managerURL), "/")
	if managerURL == "" {
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	baseURL, host, port := agentPublicEndpoint(publicURL, listen)
	if baseURL == "" || host == "" || port == 0 {
		log.Printf("agent self registration disabled: cannot infer public endpoint from listen=%q public-url=%q", listen, publicURL)
		return
	}
	if strings.TrimSpace(agentName) == "" {
		if hn, err := os.Hostname(); err == nil && strings.TrimSpace(hn) != "" {
			agentName = strings.TrimSpace(hn)
		} else {
			agentName = host
		}
	}

	client := &http.Client{Timeout: 5 * time.Second}
	registerURL := managerURL + "/api/agent/register"
	refreshURL := managerURL + "/api/agent/refresh"
	payload := map[string]any{
		"id":            firstNonEmptyString(strings.TrimSpace(agentID), fmt.Sprintf("%s:%d", host, port)),
		"name":          agentName,
		"display_name":  agentName,
		"host":          host,
		"agent_port":    port,
		"base_url":      baseURL,
		"version":       agentVersion,
		"transport":     agentconfig.TransportDirect,
		"allowed_roles": append([]string(nil), allowedRoles...),
		"labels":        cloneStringMap(labels),
	}
	attempt := 0
	for {
		attempt++
		if token := strings.TrimSpace(authToken()); token != "" {
			payload["auth_token"] = token
		} else {
			delete(payload, "auth_token")
		}
		if err := postRegistration(client, registerURL, payload); err != nil {
			log.Printf("agent self registration failed attempt=%d manager=%s error=%v", attempt, managerURL, err)
		} else {
			log.Printf("agent self registered to manager=%s base_url=%s", managerURL, baseURL)
			// The body must be closed, otherwise this loop leaks a connection
			// and its read loop every cycle for the life of the process.
			if resp, refreshErr := client.Get(refreshURL); refreshErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
				_ = resp.Body.Close()
			}
			// A successful registration resets the backoff, so a Manager
			// restart is picked up at the fast cadence again.
			attempt = 0
			time.Sleep(15 * time.Second)
			continue
		}
		if attempt < 12 {
			time.Sleep(5 * time.Second)
		} else {
			time.Sleep(1 * time.Minute)
		}
	}
}

func postRegistration(client *http.Client, registerURL string, payload map[string]any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	resp, err := client.Post(registerURL, "application/json", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func agentPublicEndpoint(publicURL, listen string) (baseURL string, host string, port int) {
	publicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if publicURL != "" {
		u, err := urlParse(publicURL)
		if err == nil && u.Hostname() != "" {
			p, _ := strconv.Atoi(u.Port())
			if p == 0 {
				if u.Scheme == "https" {
					p = 443
				} else {
					p = 80
				}
			}
			return publicURL, u.Hostname(), p
		}
	}
	port = listenPort(listen)
	if port == 0 {
		port = 18080
	}
	host = firstNonLoopbackIPv4()
	if host == "" {
		host = "127.0.0.1"
	}
	return fmt.Sprintf("http://%s:%d", host, port), host, port
}

func urlParse(raw string) (*url.URL, error) {
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		raw = "http://" + raw
	}
	return url.Parse(raw)
}

func listenPort(listen string) int {
	_, portText, err := net.SplitHostPort(listen)
	if err != nil {
		if strings.HasPrefix(listen, ":") {
			portText = strings.TrimPrefix(listen, ":")
		} else {
			return 0
		}
	}
	port, _ := strconv.Atoi(portText)
	return port
}

func firstNonLoopbackIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip4 := ip.To4(); ip4 != nil && !ip4.IsLoopback() {
				return ip4.String()
			}
		}
	}
	return ""
}

func resolveLoaderBin(configured string) (string, error) {
	candidates := []string{configured}
	if runtime.GOOS == "windows" && filepath.Ext(configured) == "" {
		candidates = append(candidates, configured+".exe")
	}
	if filepath.Base(configured) == configured || strings.HasPrefix(configured, "."+string(os.PathSeparator)) {
		if exe, err := os.Executable(); err == nil {
			dir := filepath.Dir(exe)
			base := filepath.Base(configured)
			candidates = append(candidates, filepath.Join(dir, base))
			if runtime.GOOS == "windows" && filepath.Ext(base) == "" {
				candidates = append(candidates, filepath.Join(dir, base+".exe"))
			}
		}
	}
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%s", configured)
}

func resolveOptionalBin(configured string) (string, error) {
	resolved, err := resolveLoaderBin(configured)
	if err == nil {
		return resolved, nil
	}
	if exe, exeErr := os.Executable(); exeErr == nil {
		dir := filepath.Dir(exe)
		for _, name := range []string{"business-loader", "business-loader.exe"} {
			candidate := filepath.Join(dir, name)
			if runtime.GOOS != "windows" && strings.HasSuffix(candidate, ".exe") {
				continue
			}
			if _, statErr := os.Stat(candidate); statErr == nil {
				return candidate, nil
			}
			toolCandidate := filepath.Join(dir, "tools", name)
			if runtime.GOOS != "windows" && strings.HasSuffix(toolCandidate, ".exe") {
				continue
			}
			if _, statErr := os.Stat(toolCandidate); statErr == nil {
				return toolCandidate, nil
			}
		}
	}
	return "", err
}

func splitCommandLineArgs(s string) []string {
	var args []string
	var current strings.Builder
	inQuote := rune(0)
	for _, r := range s {
		switch {
		case r == '"' || r == '\'':
			if inQuote == r {
				inQuote = 0
			} else if inQuote == 0 {
				inQuote = r
			} else {
				current.WriteRune(r)
			}
		case unicode.IsSpace(r) && inQuote == 0:
			if current.Len() > 0 {
				args = append(args, current.String())
				current.Reset()
			}
		default:
			current.WriteRune(r)
		}
	}
	if current.Len() > 0 {
		args = append(args, current.String())
	}
	return args
}
