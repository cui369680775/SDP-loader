package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func writeJobOutputFile(w http.ResponseWriter, r *http.Request, job *Job) {
	job.recordPoll()
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name is required"})
		return
	}
	job.mu.Lock()
	outputDir := job.OutputDir
	jobID := job.ID
	job.mu.Unlock()
	if strings.TrimSpace(outputDir) == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "job output dir not available"})
		return
	}
	target := filepath.Clean(filepath.Join(outputDir, name))
	cleanOutput := filepath.Clean(outputDir)
	rel, err := filepath.Rel(cleanOutput, target)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid file path"})
		return
	}
	const maxBytes = 64 * 1024 * 1024
	b, truncated, err := readFileLimited(target, maxBytes)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, JobFileResponse{
		JobID:     jobID,
		Name:      name,
		Path:      target,
		Content:   string(b),
		Truncated: truncated,
	})
}

func readFileLimited(path string, maxBytes int64) ([]byte, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		return b, false, err
	}
	limited := io.LimitReader(f, maxBytes)
	b, err := io.ReadAll(limited)
	return b, true, err
}

func runJobCommand(job *Job, name string, args ...string) error {
	return runJobCommandWithTimeout(job, 15*time.Second, name, args...)
}

func runJobCommandWithTimeout(job *Job, timeout time.Duration, name string, args ...string) error {
	appendJobLog(job, "$ "+buildCommandLine(name, args))
	out, err := commandOutputWithTimeout(timeout, name, args...)
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(out, "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				appendJobLog(job, line)
			}
		}
	}
	if err != nil {
		return fmt.Errorf("%s failed: %w", buildCommandLine(name, args), err)
	}
	return nil
}

func commandOK(name string, args ...string) error {
	_, err := commandOutputWithTimeout(10*time.Second, name, args...)
	return err
}

func commandOutput(name string, args ...string) (string, error) {
	return commandOutputWithTimeout(10*time.Second, name, args...)
}

var commandOutputWithTimeoutFn = defaultCommandOutputWithTimeout

func commandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	return commandOutputWithTimeoutFn(timeout, name, args...)
}

func defaultCommandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(out), fmt.Errorf("%s timed out after %s", buildCommandLine(name, args), timeout.Round(time.Second))
	}
	if err != nil {
		text := strings.TrimSpace(string(out))
		if text == "" {
			return "", fmt.Errorf("%s failed: %w", buildCommandLine(name, args), err)
		}
		return text, fmt.Errorf("%s failed: %w: %s", buildCommandLine(name, args), err, text)
	}
	return string(out), nil
}

func wireGuardJobStopped(job *Job) bool {
	job.mu.Lock()
	defer job.mu.Unlock()
	return job.StopReason != "" || job.Status == "stopping" || job.Status == "stopped"
}

func appendJobLog(job *Job, line string) {
	job.mu.Lock()
	defer job.mu.Unlock()
	if !shouldKeepJobLogLine(job.LogMode, line) {
		return
	}
	job.LogLines = append(job.LogLines, line)
	if len(job.LogLines) > 2000 {
		job.LogLines = job.LogLines[len(job.LogLines)-2000:]
	}
}

func normalizeJobLogMode(mode string) string {
	mode = strings.ToLower(strings.TrimSpace(mode))
	switch mode {
	case "debug", "detail", "detailed", "verbose", "full":
		return "debug"
	case "quiet", "compact", "summary", "normal", "":
		return "compact"
	default:
		return mode
	}
}

func shouldKeepJobLogLine(mode, line string) bool {
	if normalizeJobLogMode(mode) == "debug" {
		return true
	}
	text := strings.TrimSpace(line)
	if text == "" {
		return false
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "ready detail user=") {
		return false
	}
	keywords := []string{
		"[err]", "[warn]", "[stop]", " failed", " failure", " timeout", " killed",
		"scheduler started", "job started", "stage ", "summary", "threshold",
		"journey completed", "scenario completed", "configured ready", "handshake timeout",
		"planned duration", "real business", "mixed journey", "mixed scenario",
	}
	for _, keyword := range keywords {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

func writeJobStatus(w http.ResponseWriter, r *http.Request, job *Job) {
	job.recordPoll()
	resp := StatusResponse{}
	job.mu.Lock()
	resp.JobID = job.ID
	resp.Status = job.Status
	resp.ExitCode = job.ExitCode
	resp.Error = job.Error
	resp.OutputDir = job.OutputDir
	resp.StartedAt = job.StartedAt
	resp.FinishedAt = job.FinishedAt
	resp.Command = job.Command
	logs, totalLogLines, logTail, logTrimmed := jobLogTail(job.LogLines, r)
	resp.Logs = logs
	resp.LogLines = totalLogLines
	resp.LogTail = logTail
	resp.LogTrimmed = logTrimmed
	job.mu.Unlock()

	resp.Summary, resp.SummarySource = readSummaryPreferLive(job.OutputDir, isTerminalStatus(resp.Status))
	if resp.Summary == nil {
		resp.Summary = readSummaryFromLogs(resp.OutputDir, resp.Logs)
		if resp.Summary != nil {
			resp.SummarySource = "logs"
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) waitCommand(job *Job, cmd *exec.Cmd) {
	err := cmd.Wait()
	job.mu.Lock()
	defer job.mu.Unlock()
	job.FinishedAt = time.Now()
	if job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
		job.Process = nil
		return
	}
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.Process = nil
		return
	}
	job.Status = "done"
	job.ExitCode = 0
	job.Process = nil
}

func (s *Server) streamLogs(job *Job, r io.Reader, prefix string) {
	// A loader that prints one line longer than the scanner buffer stops this
	// loop silently: the pipe is never drained again, the child blocks on write
	// and the job stays "running" forever with no error anywhere.
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		job.mu.Lock()
		job.LogLines = append(job.LogLines, prefix+sc.Text())
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.mu.Unlock()
	}
	if err := sc.Err(); err != nil {
		message := fmt.Sprintf("%slog stream aborted: %v", prefix, err)
		job.mu.Lock()
		job.LogLines = append(job.LogLines, message)
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.mu.Unlock()
		log.Printf("[error] job %s log stream aborted: %v", job.ID, err)
	}
}

func jobLogTail(lines []string, r *http.Request) (string, int, int, bool) {
	total := len(lines)
	tail := 200
	if raw := strings.TrimSpace(r.URL.Query().Get("log_tail")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			tail = n
		}
	}
	if tail < 0 {
		tail = 0
	}
	if tail > 2000 {
		tail = 2000
	}
	start := total - tail
	if start < 0 {
		start = 0
	}
	return strings.Join(lines[start:], "\n"), total, tail, start > 0
}

// readSummaryPreferLive returns the best available summary for polling.
// Terminal jobs must prefer summary.json: the final summary is written when
// the process exits, while live_summary.json stops one pull interval before
// the end, so preferring live would report stale totals (samples/success/fail)
// for a finished job and disagree with the timeline chart.
func readSummaryPreferLive(outputDir string, preferSummary bool) (map[string]any, string) {
	livePath := filepath.Join(outputDir, "live_summary.json")
	sumPath := filepath.Join(outputDir, "summary.json")
	runtimePath := filepath.Join(outputDir, "scheduler_runtime.json")

	read := func(path, source string) (map[string]any, string, bool) {
		m, ok := readJSONMap(path)
		if !ok {
			return nil, "", false
		}
		attachSchedulerRuntime(m, runtimePath)
		attachCapacitySteps(m, outputDir)
		attachTokenKeepalive(m, outputDir)
		return m, source, true
	}
	if preferSummary {
		if m, source, ok := read(sumPath, "summary.json"); ok {
			return m, source
		}
		if m, source, ok := read(livePath, "live_summary.json"); ok {
			return m, source
		}
		return nil, ""
	}
	if m, source, ok := read(livePath, "live_summary.json"); ok {
		return m, source
	}
	if m, source, ok := read(sumPath, "summary.json"); ok {
		return m, source
	}
	return nil, ""
}

func attachTokenKeepalive(summary map[string]any, outputDir string) {
	if summary == nil || summary["token_keepalive"] != nil {
		return
	}
	if runtime, ok := readJSONMap(filepath.Join(outputDir, "token_keepalive_runtime.json")); ok {
		summary["token_keepalive"] = runtime
	}
}

func attachCapacitySteps(summary map[string]any, outputDir string) {
	if summary == nil || summary["capacity_steps"] != nil {
		return
	}
	if steps, ok := readJSONMap(filepath.Join(outputDir, "capacity_steps.json")); ok {
		summary["capacity_steps"] = steps["steps"]
	}
}

func attachSchedulerRuntime(summary map[string]any, runtimePath string) {
	if summary == nil {
		return
	}
	runtime, ok := readJSONMap(runtimePath)
	if !ok {
		return
	}
	for key, value := range runtime {
		if key == "runtime_timeline" || key == "runtime" || key == "load_model" || key == "planned_duration_sec" {
			summary[key] = value
		}
	}
	if runtimeState := mapFromAny(runtime["runtime"]); len(runtimeState) > 0 {
		if numberFromAny(summary["configured_concurrency"]) <= 0 {
			summary["configured_concurrency"] = runtimeState["target"]
		}
		if numberFromAny(summary["active_workers"]) <= 0 {
			summary["active_workers"] = runtimeState["started"]
		}
		if numberFromAny(summary["online_effective_current"]) <= 0 {
			summary["online_effective_current"] = runtimeState["online"]
		}
		if numberFromAny(summary["peak_ready_clients"]) <= 0 {
			summary["peak_ready_clients"] = runtimeState["ready"]
		}
	}
}

func readSummaryFromLogs(outputDir, logs string) map[string]any {
	if strings.TrimSpace(logs) == "" {
		return nil
	}
	lines := strings.Split(logs, "\n")
	jobDir := filepath.Dir(outputDir)
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		const key = "done. summary:"
		idx := strings.Index(line, key)
		if idx < 0 {
			continue
		}
		p := strings.TrimSpace(line[idx+len(key):])
		if p == "" {
			continue
		}
		// Prefer as-is path first.
		if m, ok := readJSONMap(p); ok {
			return m
		}
		// Fallback to path relative to job working directory.
		if !filepath.IsAbs(p) {
			if m, ok := readJSONMap(filepath.Join(jobDir, p)); ok {
				return m
			}
		}
	}
	return nil
}

func readJSONMap(path string) (map[string]any, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, false
	}
	return out, true
}

func isTerminalStatus(status string) bool {
	return status == "done" || status == "failed" || status == "stopped"
}

func readTailFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if st.Size() <= maxBytes {
		return io.ReadAll(f)
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return b, nil
}
