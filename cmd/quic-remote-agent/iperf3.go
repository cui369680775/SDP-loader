package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/iperf3"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strconv"
	"strings"
	"time"
)

func (s *Server) handleTunnelIperfStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req jobrunner.TunnelStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateTunnelStart(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "tunnel-", "tunnel-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	args := iperf3.BuildIperf3ClientArgs(req)

	iperf3Info := s.resolveIperf3()
	if !iperf3Info.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3Info.Error})
		return
	}

	ns := strings.TrimSpace(req.Namespace)
	var cmd *exec.Cmd
	var displayCmd string
	if ns != "" && runtime.GOOS == "linux" {
		fullArgs := append([]string{"netns", "exec", ns, iperf3Info.Path}, args...)
		cmd = exec.Command("ip", fullArgs...)
		displayCmd = jobrunner.BuildCommandLine("ip", fullArgs)
	} else {
		cmd = exec.Command(iperf3Info.Path, args...)
		displayCmd = jobrunner.BuildCommandLine(iperf3Info.Path, args)
	}
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)

	stdoutPath := filepath.Join(outputDir, "iperf3.json")
	stdoutFile, err := os.Create(stdoutPath)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	cmd.Stdout = stdoutFile

	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   displayCmd,
		LogLines:  make([]string, 0, 128),
		Kind:      "tunnel_iperf3",
		TunnelReq: req,
	}

	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()

	if err := cmd.Start(); err != nil {
		_ = stdoutFile.Close()
		job.Mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 start failed: " + err.Error()})
		return
	}

	job.Mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.Mu.Unlock()

	go jobrunner.StreamLogs(job, stderr, "[ERR] ")
	go func() {
		jobrunner.WaitCommand(job, cmd)
		_ = stdoutFile.Close()
		if job.Kind == "tunnel_iperf3" {
			s.enrichTunnelFailure(job)
		}
	}()

	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

// tunnelServerPortFromCommand extracts the listening port from an iperf3 server
// command line ("iperf3 -s -p 10021 --forceflush"). Returns -1 when the command
// does not carry an explicit -p, so callers never confuse "unknown" with a real
// port and stop an unrelated server.
func tunnelServerPortFromCommand(command string) int {
	args := iperf3.SplitCommandLineArgs(command)
	for i := 0; i+1 < len(args); i++ {
		if args[i] != "-p" {
			continue
		}
		if port, err := strconv.Atoi(args[i+1]); err == nil {
			return port
		}
	}
	return -1
}

const (
	// tunnelServerIdleSweepInterval is how often orphaned tunnel servers are checked.
	tunnelServerIdleSweepInterval = time.Minute
	// tunnelServerIdleTimeout is how long the Agent must see zero polling activity
	// before it treats every still-running tunnel server as an orphan. The GUI
	// polls every job it drives (client and server) on a short interval, so any
	// active test keeps this window full of fresh polls and nothing is reaped.
	// It only fires once the driving GUI has been gone that long.
	tunnelServerIdleTimeout = 10 * time.Minute
)

// startTunnelServerIdleSweeper reclaims iperf3 servers whose GUI session ended
// without a clean stop (desktop crash, forced close, network drop). The server
// is a long-lived iperf3 -s that never exits on its own; when the GUI that
// started it disappears it lingers and keeps the port bound, which would block
// the next run with "Address in use" and leave the receive-side console (the
// only source of throughput/loss/jitter during a run) unreadable.
func (s *Server) startTunnelServerIdleSweeper() {
	runGuarded("tunnel-server-sweeper", func() {
		ticker := time.NewTicker(tunnelServerIdleSweepInterval)
		defer ticker.Stop()
		for range ticker.C {
			s.sweepOrphanTunnelServers()
		}
	})
}

func (s *Server) sweepOrphanTunnelServers() {
	s.mu.Lock()
	jobs := make([]*jobrunner.Job, 0, len(s.jobs))
	for _, job := range s.jobs {
		jobs = append(jobs, job)
	}
	s.mu.Unlock()

	newestPoll := time.Time{}
	var orphans []*jobrunner.Job
	for _, job := range jobs {
		job.Mu.Lock()
		last := job.LastPolledAt
		status := job.Status
		kind := job.Kind
		job.Mu.Unlock()
		if last.After(newestPoll) {
			newestPoll = last
		}
		if kind == "tunnel_iperf3_server" && !jobrunner.IsTerminalStatus(status) {
			orphans = append(orphans, job)
		}
	}
	if len(orphans) == 0 || newestPoll.IsZero() || time.Since(newestPoll) < tunnelServerIdleTimeout {
		return
	}
	for _, job := range orphans {
		jobrunner.StopJobProcessTree(job, "tunnel server idle: GUI session gone")
		log.Printf("sweepOrphanTunnelServers: stopped idle iperf3 server %s (no Agent poll for %s)", job.ID, time.Since(newestPoll).Truncate(time.Second))
	}
}

// reclaimTunnelServerPort stops a leftover iperf3 -s that is still holding the
// requested port and waits for the socket to be released.
//
// Without this, a server job left behind by an earlier run keeps the port busy:
// the freshly started job dies immediately with "Address in use", the GUI polls
// a dead job, and the receive-side console (the only source of throughput/loss/
// jitter while a run is in flight) never arrives. The charts would then stay
// empty until the run finished and --get-server-output back-filled everything.
// Reclaiming the port hands the GUI a live, readable server job instead.
func (s *Server) reclaimTunnelServerPort(port int) {
	var stale []*jobrunner.Job
	_, jobs := s.snapshotJobs()
	for _, job := range jobs {
		if job == nil || job.Kind != "tunnel_iperf3_server" {
			continue
		}
		job.Mu.Lock()
		status, command, proc := job.Status, job.Command, job.Process
		job.Mu.Unlock()
		if jobrunner.IsTerminalStatus(status) || proc == nil {
			continue
		}
		if tunnelServerPortFromCommand(command) != port {
			continue
		}
		stale = append(stale, job)
	}

	if len(stale) == 0 {
		return
	}
	for _, job := range stale {
		job.Mu.Lock()
		proc := job.Process
		job.Status = "stopping"
		job.StopReason = "reclaimed iperf3 server port before restart"
		job.Mu.Unlock()
		if proc != nil {
			_ = proc.Kill()
		}
		log.Printf("reclaimTunnelServerPort: stopped leftover iperf3 server %s on port %d", job.ID, port)
	}
	if err := iperf3.WaitForPortFree(port, 5*time.Second); err != nil {
		log.Printf("reclaimTunnelServerPort: port %d not free yet: %v", port, err)
	}
}

func (s *Server) handleTunnelIperfServerStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req TunnelServerStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.Port <= 0 {
		req.Port = 10021
	}
	args, err := iperf3.BuildIperf3ServerArgs(req.Port, req.BindAddress)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	iperf3Info := s.resolveIperf3()
	if !iperf3Info.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3Info.Error})
		return
	}
	if err := ensureTunnelGatewayInputRule(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "WireGuard gateway input rule failed: " + err.Error()})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "tunnel-server-", "tunnel-server-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	s.reclaimTunnelServerPort(req.Port)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	cmd := exec.Command(iperf3Info.Path, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job := &jobrunner.Job{
		ID:           jobID,
		Status:       "starting",
		ExitCode:     -1,
		OutputDir:    outputDir,
		StartedAt:    time.Now(),
		Command:      jobrunner.BuildCommandLine(iperf3Info.Path, args),
		LogLines:     make([]string, 0, 128),
		Kind:         "tunnel_iperf3_server",
		LastPolledAt: time.Now(),
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	if err := cmd.Start(); err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 server start failed: " + err.Error()})
		return
	}
	job.Mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.Mu.Unlock()
	go jobrunner.StreamLogs(job, stdout, "[OUT] ")
	go jobrunner.StreamLogs(job, stderr, "[ERR] ")
	if err := iperf3.WaitForTCPListenerAt(req.BindAddress, req.Port, 3*time.Second); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		errorDetail := "iperf3 server did not become ready: " + err.Error()
		job.Mu.Lock()
		job.Status = "failed"
		job.Error = errorDetail
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": errorDetail})
		return
	}
	go jobrunner.WaitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

func ensureTunnelGatewayInputRule() error {
	check := []string{"-w", "15", "-C", "INPUT", "-i", "xd-sdp", "-s", "10.11.0.0/16", "-j", "ACCEPT"}
	if err := jobrunner.CommandOK("iptables", check...); err == nil {
		return nil
	}
	add := []string{"-w", "15", "-I", "INPUT", "1", "-i", "xd-sdp", "-s", "10.11.0.0/16", "-j", "ACCEPT"}
	return jobrunner.CommandOK("iptables", add...)
}

func (s *Server) handleTunnelIperfRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/tunnel/iperf3/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) < 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id := parts[0]
	action := strings.Join(parts[1:], "/")

	s.mu.Lock()
	job := s.jobs[id]
	s.mu.Unlock()
	if job == nil || (job.Kind != "tunnel_iperf3" && job.Kind != "tunnel_iperf3_server") {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "tunnel job not found"})
		return
	}

	if action == "stop" {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job.Mu.Lock()
		p := job.Process
		status := job.Status
		job.Mu.Unlock()
		if status != "running" || p == nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
			return
		}
		if err := p.Kill(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		job.Mu.Lock()
		job.Status = "stopping"
		job.StopReason = "stopped by user"
		job.Mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopping"})
		return
	}

	if action == "file" {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		writeJobOutputFile(w, r, job)
		return
	}
	if action != "status" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	resp := TunnelStatusResponse{}
	job.Mu.Lock()
	resp.JobID = job.ID
	resp.Status = job.Status
	resp.ExitCode = job.ExitCode
	resp.Error = job.Error
	resp.OutputDir = job.OutputDir
	resp.StartedAt = job.StartedAt
	resp.FinishedAt = job.FinishedAt
	resp.Command = job.Command
	logs, totalLogLines, logTail, logTrimmed := jobrunner.JobLogTail(job.LogLines, r)
	resp.Logs = logs
	resp.LogLines = totalLogLines
	resp.LogTail = logTail
	resp.LogTrimmed = logTrimmed
	req := job.TunnelReq
	job.Mu.Unlock()

	if job.Kind == "tunnel_iperf3" {
		resp.Summary = iperf3.ReadIperf3Summary(job.OutputDir, req)
		if resp.Summary != nil {
			resp.SummarySource = "iperf3.json"
		}
		// 客户端用 --json-stream --forceflush 运行，iperf3 每秒把 interval 事件
		// 刷进 iperf3.json，所以执行中也读得到已产生的逐秒数据。让 GUI 在采样
		// 过程中就能画出吞吐/丢包/Jitter 曲线，而不是等任务结束后一次性补齐。
		clientLog, clientLogPath, truncated := iperf3.ReadIperf3ClientLog(job.OutputDir, 32*1024*1024)
		resp.Iperf3ClientLog = clientLog
		resp.Iperf3ClientLogPath = clientLogPath
		resp.Iperf3ClientLogTruncated = truncated
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) resolveIperf3() iperf3.Iperf3Info {
	candidates := []struct {
		path   string
		source string
	}{}
	if strings.TrimSpace(s.iperf3Bin) != "" {
		candidates = append(candidates, struct {
			path   string
			source string
		}{s.iperf3Bin, "flag"})
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		candidates = append(candidates,
			struct {
				path   string
				source string
			}{filepath.Join(dir, iperf3.ExecutableName("iperf3")), "bundled"},
			struct {
				path   string
				source string
			}{filepath.Join(dir, "bin", iperf3.ExecutableName("iperf3")), "bundled-bin"},
		)
	}
	for _, c := range candidates {
		if strings.TrimSpace(c.path) == "" {
			continue
		}
		if st, err := os.Stat(c.path); err == nil && !st.IsDir() {
			version := iperf3Version(c.path)
			return iperf3.Iperf3Info{Available: true, Path: c.path, Source: c.source, Version: version}
		}
	}
	if p, err := exec.LookPath(iperf3.ExecutableName("iperf3")); err == nil {
		version := iperf3Version(p)
		return iperf3.Iperf3Info{Available: true, Path: p, Source: "path", Version: version}
	}
	return iperf3.Iperf3Info{
		Available: false,
		Error:     "iperf3 not found. Put iperf3 next to quic-remote-agent, or install iperf3 and add it to PATH.",
	}
}

func iperf3Version(path string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version")
	applyHiddenProcess(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	return line
}

func (s *Server) enrichTunnelFailure(job *jobrunner.Job) {
	summary := iperf3.ReadIperf3Summary(job.OutputDir, job.TunnelReq)
	job.Mu.Lock()
	defer job.Mu.Unlock()
	completionError := ""
	if summary != nil {
		rawErr := strings.TrimSpace(fmt.Sprintf("%v", summary["error"]))
		if rawErr != "" && rawErr != "<nil>" {
			completionError = rawErr
		} else if partial, _ := summary["partial"].(bool); partial {
			completionError = "iperf3 ended without a final summary"
		}
	} else if job.Status == "done" {
		completionError = "iperf3 completed without a readable summary"
	}
	if completionError != "" && !strings.Contains(job.Error, completionError) {
		if job.Error == "" {
			job.Error = completionError
		} else {
			job.Error += ": " + completionError
		}
	}
	if isGenericExitError(job.Error) {
		if detail := lastTunnelLogDetail(job.LogLines); detail != "" && !strings.Contains(job.Error, detail) {
			job.Error += ": " + detail
		}
	}
	if job.Status == "done" && completionError != "" {
		job.Status = "failed"
		job.ExitCode = 1
	}
}

func isGenericExitError(value string) bool {
	value = strings.TrimSpace(value)
	return strings.HasPrefix(strings.ToLower(value), "exit status ") && !strings.Contains(value, ":")
}

func lastTunnelLogDetail(lines []string) string {
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		line = strings.TrimSpace(strings.TrimPrefix(line, "[ERR]"))
		if line == "" || isGenericExitError(line) {
			continue
		}
		return line
	}
	return ""
}
