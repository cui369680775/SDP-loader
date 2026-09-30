package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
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

	args := buildIperf3ClientArgs(req)

	iperf3 := s.resolveIperf3()
	if !iperf3.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3.Error})
		return
	}

	ns := strings.TrimSpace(req.Namespace)
	var cmd *exec.Cmd
	var displayCmd string
	if ns != "" && runtime.GOOS == "linux" {
		fullArgs := append([]string{"netns", "exec", ns, iperf3.Path}, args...)
		cmd = exec.Command("ip", fullArgs...)
		displayCmd = jobrunner.BuildCommandLine("ip", fullArgs)
	} else {
		cmd = exec.Command(iperf3.Path, args...)
		displayCmd = jobrunner.BuildCommandLine(iperf3.Path, args)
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

func buildIperf3ClientArgs(req jobrunner.TunnelStartRequest) []string {
	args := []string{
		"--json-stream",
		"--forceflush",
		"-i", "1",
		"-c", req.Server,
		"-p", fmt.Sprintf("%d", req.Port),
		"-t", fmt.Sprintf("%d", req.DurationSec),
	}
	if req.Protocol == "udp" {
		bw := req.Bandwidth
		if strings.TrimSpace(bw) == "" {
			bw = "100M"
		}
		args = append(args, "-u", "-b", bw)
		custom := req.CustomArgs
		if !strings.Contains(custom, "-l") && !strings.Contains(custom, "--length") {
			args = append(args, "-l", "1280")
		}
		// 客户端 interval 只有发送侧数据；每秒接收侧丢包/Jitter 只在服务端控制台。
		// --get-server-output 让 iperf3 在 end 前追加 server_output_text 事件，
		// 界面据此还原丢包率与 Jitter 的秒级时序曲线。
		if !strings.Contains(custom, "get-server-output") {
			args = append(args, "--get-server-output")
		}
	}
	if req.Parallel > 1 && req.Protocol != "udp" {
		args = append(args, "-P", fmt.Sprintf("%d", req.Parallel))
	}
	if req.Reverse && req.Protocol != "udp" {
		args = append(args, "-R")
	}
	if strings.TrimSpace(req.CustomArgs) != "" {
		args = append(args, splitCommandLineArgs(req.CustomArgs)...)
	}
	return args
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
		req.Port = 5201
	}
	iperf3 := s.resolveIperf3()
	if !iperf3.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3.Error})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "tunnel-server-", "tunnel-server-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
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
	args := []string{"-s", "-p", fmt.Sprintf("%d", req.Port), "--forceflush"}
	cmd := exec.Command(iperf3.Path, args...)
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
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   jobrunner.BuildCommandLine(iperf3.Path, args),
		LogLines:  make([]string, 0, 128),
		Kind:      "tunnel_iperf3_server",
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
	if err := waitForTCPListener(req.Port, 3*time.Second); err != nil {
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

func waitForTCPListener(port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	var lastErr error
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp", address, 150*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return nil
		}
		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("listener %s unavailable: %w", address, lastErr)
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
		resp.Summary = readIperf3Summary(job.OutputDir, req)
		if resp.Summary != nil {
			resp.SummarySource = "iperf3.json"
		}
		if jobrunner.IsTerminalStatus(resp.Status) {
			clientLog, clientLogPath, truncated := readIperf3ClientLog(job.OutputDir, 32*1024*1024)
			resp.Iperf3ClientLog = clientLog
			resp.Iperf3ClientLogPath = clientLogPath
			resp.Iperf3ClientLogTruncated = truncated
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

type Iperf3Info struct {
	Available bool
	Path      string
	Source    string
	Version   string
	Error     string
}

func (s *Server) resolveIperf3() Iperf3Info {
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
			}{filepath.Join(dir, executableName("iperf3")), "bundled"},
			struct {
				path   string
				source string
			}{filepath.Join(dir, "bin", executableName("iperf3")), "bundled-bin"},
		)
	}
	for _, c := range candidates {
		if strings.TrimSpace(c.path) == "" {
			continue
		}
		if st, err := os.Stat(c.path); err == nil && !st.IsDir() {
			version := iperf3Version(c.path)
			return Iperf3Info{Available: true, Path: c.path, Source: c.source, Version: version}
		}
	}
	if p, err := exec.LookPath(executableName("iperf3")); err == nil {
		version := iperf3Version(p)
		return Iperf3Info{Available: true, Path: p, Source: "path", Version: version}
	}
	return Iperf3Info{
		Available: false,
		Error:     "iperf3 not found. Put iperf3 next to quic-remote-agent, or install iperf3 and add it to PATH.",
	}
}

func executableName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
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
	summary := readIperf3Summary(job.OutputDir, job.TunnelReq)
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

func readIperf3Summary(outputDir string, req jobrunner.TunnelStartRequest) map[string]any {
	path := filepath.Join(outputDir, "iperf3.json")
	b, err := jobrunner.ReadTailFile(path, 4*1024*1024)
	if err != nil || len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	summary := parseIperf3SummaryBytes(b, req)
	if summary == nil {
		return nil
	}
	summary["raw_json_path"] = path
	return summary
}

func readIperf3ClientLog(outputDir string, maxBytes int64) (string, string, bool) {
	path := filepath.Join(outputDir, "iperf3.json")
	f, err := os.Open(path)
	if err != nil {
		return "", path, false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", path, false
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		if err != nil {
			return "", path, false
		}
		return string(b), path, false
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return "", path, true
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return "", path, true
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return string(b), path, true
}

func parseIperf3SummaryBytes(b []byte, req jobrunner.TunnelStartRequest) map[string]any {
	var raw map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(b), &raw); err == nil {
		return buildIperf3Summary(raw, req)
	}
	return buildIperf3StreamSummary(b, req)
}

func buildIperf3StreamSummary(b []byte, req jobrunner.TunnelStartRequest) map[string]any {
	var latest map[string]any
	scanner := bufio.NewScanner(bytes.NewReader(b))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			continue
		}
		name := strings.TrimSpace(fmt.Sprintf("%v", event["event"]))
		switch name {
		case "error":
			detail := strings.TrimSpace(fmt.Sprintf("%v", event["data"]))
			if detail != "" && detail != "<nil>" {
				out := baseIperf3Summary(req)
				out["error"] = detail
				out["raw_error"] = detail
				return out
			}
		case "end":
			data := mapValue(event, "data")
			return buildIperf3Summary(map[string]any{"end": data}, req)
		case "interval":
			data := mapValue(event, "data")
			latest = buildIperf3IntervalSummary(data, req)
		}
	}
	return latest
}

func buildIperf3IntervalSummary(data map[string]any, req jobrunner.TunnelStartRequest) map[string]any {
	out := baseIperf3Summary(req)
	out["partial"] = true
	sum := mapValue(data, "sum")
	// 区间边界用于把服务端 console 的接收侧行按区间对上：压测过程中接收速率、
	// 丢包率与 Jitter 只有服务端逐秒行才有，客户端 interval 只有发送侧数据。
	if start, ok := optionalNumberValue(sum["start"]); ok {
		out["interval_start"] = start
	}
	if end, ok := optionalNumberValue(sum["end"]); ok {
		out["interval_end"] = end
	}
	// iperf3 客户端的 interval 只有本端发送侧的 sum，接收速率要等 end 块里服务端
	// 回报的 sum_received。把发送值复制成 received_mbps 会让界面得出
	// 「平均接收 == 平均发送」这种伪结论，所以未测得时不要上报该字段。
	out["sent_mbps"] = bpsToMbps(numberValue(sum["bits_per_second"]))
	if received := mapValue(data, "sum_received"); len(received) > 0 {
		out["received_mbps"] = bpsToMbps(numberValue(received["bits_per_second"]))
	}
	if strings.EqualFold(strings.TrimSpace(req.Protocol), "udp") {
		setOptionalNumber(out, "jitter_ms", sum["jitter_ms"])
		setOptionalNumber(out, "lost_packets", sum["lost_packets"])
		setOptionalNumber(out, "packets", sum["packets"])
		setOptionalNumber(out, "loss_percent", sum["lost_percent"])
	}
	return out
}

func buildIperf3Summary(raw map[string]any, req jobrunner.TunnelStartRequest) map[string]any {
	out := baseIperf3Summary(req)
	if rawErr := strings.TrimSpace(fmt.Sprintf("%v", raw["error"])); rawErr != "" && rawErr != "<nil>" {
		out["error"] = rawErr
		out["raw_error"] = rawErr
		return out
	}
	end := mapValue(raw, "end")
	if len(end) == 0 {
		return out
	}
	if strings.EqualFold(fmt.Sprintf("%v", out["protocol"]), "udp") {
		sum := mapValue(end, "sum")
		sumSent := mapValue(end, "sum_sent")
		sumReceived := mapValue(end, "sum_received")
		sent := sumSent
		if len(sent) == 0 {
			sent = sum
		}
		received := sumReceived
		if len(received) == 0 {
			received = sum
		}
		stats := udpStatsMap(sumReceived, sum)
		out["sent_mbps"] = bpsToMbps(numberValue(sent["bits_per_second"]))
		out["received_mbps"] = bpsToMbps(numberValue(received["bits_per_second"]))
		setOptionalNumber(out, "jitter_ms", stats["jitter_ms"])
		setOptionalNumber(out, "lost_packets", stats["lost_packets"])
		setOptionalNumber(out, "packets", stats["packets"])
		setOptionalNumber(out, "loss_percent", stats["lost_percent"])
		return out
	}
	sumSent := mapValue(end, "sum_sent")
	sumReceived := mapValue(end, "sum_received")
	out["sent_mbps"] = bpsToMbps(numberValue(sumSent["bits_per_second"]))
	out["received_mbps"] = bpsToMbps(numberValue(sumReceived["bits_per_second"]))
	out["retransmits"] = numberValue(sumSent["retransmits"])
	return out
}

func baseIperf3Summary(req jobrunner.TunnelStartRequest) map[string]any {
	protocol := strings.ToLower(strings.TrimSpace(req.Protocol))
	if protocol != "udp" {
		protocol = "tcp"
	}
	return map[string]any{
		"kind":         "tunnel_iperf3",
		"protocol":     protocol,
		"server":       req.Server,
		"port":         req.Port,
		"duration_sec": req.DurationSec,
	}
}

func udpStatsMap(candidates ...map[string]any) map[string]any {
	for _, candidate := range candidates {
		if len(candidate) == 0 {
			continue
		}
		if _, ok := optionalNumberValue(candidate["jitter_ms"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_packets"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_percent"]); ok {
			return candidate
		}
	}
	for _, candidate := range candidates {
		if len(candidate) > 0 {
			return candidate
		}
	}
	return map[string]any{}
}
