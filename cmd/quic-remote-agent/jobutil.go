package main

import (
	"net/http"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
)

func writeJobOutputFile(w http.ResponseWriter, r *http.Request, job *jobrunner.Job) {
	job.RecordPoll()
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name is required"})
		return
	}
	job.Mu.Lock()
	outputDir := job.OutputDir
	jobID := job.ID
	job.Mu.Unlock()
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
	// Cap the single-file read so the whole response still fits the reverse
	// tunnel result envelope: the Agent gzips the body, but the envelope itself
	// is marshalled as JSON where []byte becomes base64 (4/3 size), and the
	// Manager bounds that envelope at 48MB (reverseResultMaxBytes). A 64MB read
	// would blow the envelope and the result upload would be rejected outright.
	const maxBytes = 32 * 1024 * 1024
	b, truncated, err := jobrunner.ReadFileLimited(target, maxBytes)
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

func wireGuardJobStopped(job *jobrunner.Job) bool {
	job.Mu.Lock()
	defer job.Mu.Unlock()
	return job.StopReason != "" || job.Status == "stopping" || job.Status == "stopped"
}

func writeJobStatus(w http.ResponseWriter, r *http.Request, job *jobrunner.Job) {
	job.RecordPoll()
	resp := StatusResponse{}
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
	job.Mu.Unlock()

	resp.Summary, resp.SummarySource = readSummaryPreferLive(job.OutputDir, jobrunner.IsTerminalStatus(resp.Status))
	if resp.Summary == nil {
		resp.Summary = readSummaryFromLogs(resp.OutputDir, resp.Logs)
		if resp.Summary != nil {
			resp.SummarySource = "logs"
		}
	}
	writeJSON(w, http.StatusOK, resp)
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
		m, ok := jobrunner.ReadJSONMap(path)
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
	if runtime, ok := jobrunner.ReadJSONMap(filepath.Join(outputDir, "token_keepalive_runtime.json")); ok {
		summary["token_keepalive"] = runtime
	}
}

func attachCapacitySteps(summary map[string]any, outputDir string) {
	if summary == nil || summary["capacity_steps"] != nil {
		return
	}
	if steps, ok := jobrunner.ReadJSONMap(filepath.Join(outputDir, "capacity_steps.json")); ok {
		summary["capacity_steps"] = steps["steps"]
	}
}

func attachSchedulerRuntime(summary map[string]any, runtimePath string) {
	if summary == nil {
		return
	}
	runtime, ok := jobrunner.ReadJSONMap(runtimePath)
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
		if m, ok := jobrunner.ReadJSONMap(p); ok {
			return m
		}
		// Fallback to path relative to job working directory.
		if !filepath.IsAbs(p) {
			if m, ok := jobrunner.ReadJSONMap(filepath.Join(jobDir, p)); ok {
				return m
			}
		}
	}
	return nil
}
