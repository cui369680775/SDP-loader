package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const (
	historyEmptyJobGrace    = 2 * time.Minute
	historyProbeAfter       = 2 * time.Minute
	historyUnreachableAfter = 15 * time.Minute
	historyProbeTimeout     = 3 * time.Second
)

type historyJobProbe struct {
	status  string
	payload map[string]any
	err     error
	missing bool
}

// reconcileHistoryRecords turns persisted running snapshots into a terminal
// state only when there is enough evidence that the workload is no longer
// trackable. A recent record is left untouched because a task can legitimately
// be between history creation and its first Agent job update.
//
// A probe failure (Agent offline, reverse channel down, local Agent not
// resolved) is not evidence that a job ended: the workload may still be
// running after the browser that drove history polling was closed. Only an
// explicit 404 from a reachable Agent marks an old running job interrupted.
// Records previously mis-marked because the local Agent could not be resolved
// are re-probed so their real terminal state and final summary can be restored.
func (s *Server) reconcileHistoryRecords(records []map[string]any, now time.Time) ([]map[string]any, bool) {
	changed := false
	for i, record := range records {
		running := historyRunningState(stringValue(record["status"]))
		recovering := false
		for _, job := range historyRecordJobs(record) {
			if recoverableInterruptedHistoryJob(job) {
				recovering = true
				break
			}
		}
		if !running && !recovering {
			continue
		}
		age := historyRecordAge(record, now)
		if running && !recovering && age < historyProbeAfter {
			continue
		}

		// readHistoryRecords 只复制切片，元素里的 map 仍归 historyCache 所有，
		// 而 writeHistoryRecords 持 historyMu 正在 marshal 同一批 map。这里在
		// 任何改写之前深拷贝：原地改会与它构成 map 读/写并发，Go 运行时直接
		// 终止进程（concurrent map read and map write 不可 recover）。
		record = cloneHistoryRecord(record)
		records[i] = record

		jobs := historyRecordJobs(record)
		if len(jobs) == 0 {
			if running {
				markHistoryInterrupted(record, now, "任务未生成执行端任务，已从历史运行态收敛为已中断")
				changed = true
			}
			continue
		}

		recordChanged := false
		for _, job := range jobs {
			recoverable := recoverableInterruptedHistoryJob(job)
			if historyTerminalState(stringValue(job["status"])) && !recoverable {
				continue
			}
			probe := s.probeHistoryJob(record, job)
			if probe.err == nil && probe.status != "" {
				recordChanged = applyHistoryJobProbe(job, probe.status, probe.payload, now) || recordChanged
				continue
			}
			if recoverable {
				// Still unreachable: keep the existing evidence instead of
				// inventing another terminal transition.
				continue
			}
			// Missing (HTTP 404) is the only probe failure that proves the
			// job is gone. Unreachable Agent/channel errors leave the record
			// running so a temporary network problem cannot fabricate an
			// interruption for a multi-day workload.
			if running && age >= historyUnreachableAfter && probe.missing {
				markHistoryJobInterrupted(job, now, "执行端已找不到该任务")
				recordChanged = true
			}
		}

		nextStatus := historyAggregateStatus(jobs)
		previousStatus := stringValue(record["status"])
		recordUpdated := false
		if nextStatus != "" && nextStatus != previousStatus {
			record["status"] = nextStatus
			recordUpdated = true
		}
		if historyAllTerminal(jobs) && (recordUpdated || recordChanged) {
			finished := latestHistoryJobFinishedAt(jobs, now)
			if strings.TrimSpace(stringValue(record["finishedAt"])) != finished {
				record["finishedAt"] = finished
				recordUpdated = true
			}
		}
		if nextStatus == "done" {
			if errorText := firstHistoryJobError(jobs); errorText != "" {
				if stringValue(record["error"]) != errorText {
					record["error"] = errorText
					recordUpdated = true
				}
			} else if _, has := record["error"]; has {
				delete(record, "error")
				recordUpdated = true
			}
		} else if recordUpdated {
			if errorText := firstHistoryJobError(jobs); errorText != "" && stringValue(record["error"]) != errorText {
				record["error"] = errorText
			}
		}
		if historyAllTerminal(jobs) && nextStatus == "done" && (running || recovering) {
			// The browser built rows/summary/trend from earlier polls. This
			// reconciliation may have recovered a finished run while no page
			// was open, so ask the UI to rebuild those derived fields from
			// the freshly probed job summaries.
			if stringValue(record["resultStale"]) != "true" {
				record["resultStale"] = true
				recordUpdated = true
			}
		}
		if recordUpdated || recordChanged {
			record["updatedAt"] = now.UTC().Format(time.RFC3339Nano)
			changed = true
		}
	}
	return records, changed
}

func (s *Server) probeHistoryJob(record map[string]any, job map[string]any) historyJobProbe {
	jobID := strings.TrimSpace(stringValue(job["jobId"]))
	if jobID == "" {
		return historyJobProbe{err: fmt.Errorf("历史记录缺少执行端任务 ID")}
	}
	agent, ok := s.resolveHistoryAgent(job)
	if !ok {
		return historyJobProbe{err: fmt.Errorf("历史记录对应的 Agent 不存在")}
	}
	requestPath := historyJobStatusPath(record, job, jobID)
	response, err := s.dispatchAgentRequest(agent, http.MethodGet, requestPath, nil, nil, historyProbeTimeout)
	if err != nil {
		return historyJobProbe{err: err}
	}
	if response.StatusCode == http.StatusNotFound {
		return historyJobProbe{missing: true, err: fmt.Errorf("HTTP 404")}
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return historyJobProbe{err: fmt.Errorf("Agent status HTTP %d", response.StatusCode)}
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body, &payload); err != nil {
		return historyJobProbe{err: fmt.Errorf("解析 Agent 状态失败: %w", err)}
	}
	status := normalizeHistoryJobStatus(stringValue(payload["status"]))
	if status == "" {
		return historyJobProbe{err: fmt.Errorf("Agent 状态响应缺少 status")}
	}
	return historyJobProbe{status: status, payload: payload}
}

func (s *Server) resolveHistoryAgent(job map[string]any) (Agent, bool) {
	id := strings.TrimSpace(stringValue(job["agentId"]))
	baseURL := strings.TrimRight(strings.TrimSpace(stringValue(job["baseUrl"])), "/")
	label := strings.TrimSpace(stringValue(job["label"]))
	if index := strings.Index(label, "/"); index >= 0 {
		label = strings.TrimSpace(label[:index])
	}

	s.mu.Lock()
	for _, agent := range s.agents {
		if id != "" && agent.ID == id {
			s.mu.Unlock()
			return agent, true
		}
		if baseURL != "" && strings.TrimRight(agent.BaseURL, "/") == baseURL {
			s.mu.Unlock()
			return agent, true
		}
	}
	s.mu.Unlock()
	// The local Agent is hosted by the Manager itself and never registers in
	// s.agents; /api/agent/list synthesizes it on demand. Without the same
	// fallback here every historical job whose agentId is "local" probed as
	// "历史记录对应的 Agent 不存在" and was wrongly turned into interrupted.
	localURL := strings.TrimRight(strings.TrimSpace(s.localAgentURL), "/")
	if localURL == "" {
		localURL = fmt.Sprintf("http://127.0.0.1:%d", defaultLocalAgentPort)
	}
	if strings.EqualFold(id, LocalAgentID) || (baseURL != "" && strings.EqualFold(baseURL, localURL)) {
		return Agent{
			ID:        LocalAgentID,
			BaseURL:   localURL,
			Name:      "local",
			Transport: "local",
			Local:     true,
			Status:    "online",
			AuthToken: s.localAgentAuthTokenValue(),
		}, true
	}
	if label == "" {
		return Agent{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, agent := range s.agents {
		for _, candidate := range []string{agent.DisplayName, agent.Name, agent.Label, agent.Host} {
			if strings.EqualFold(strings.TrimSpace(candidate), label) {
				return agent, true
			}
		}
	}
	return Agent{}, false
}

func historyJobStatusPath(record map[string]any, job map[string]any, jobID string) string {
	kind := strings.ToLower(strings.TrimSpace(stringValue(job["kind"])))
	if kind == "tunnel" {
		return "/api/tunnel/iperf3/" + jobID + "/status?log_tail=0"
	}
	if kind == "business" {
		if strings.EqualFold(strings.TrimSpace(stringValue(job["strategy"])), "wireguard_namespace") {
			return "/api/wireguard/clients/" + jobID + "/status?log_tail=0"
		}
		return "/api/business/" + jobID + "/status?log_tail=0"
	}
	if kind == "wireguard_clients" {
		return "/api/wireguard/clients/" + jobID + "/status?log_tail=0"
	}
	if strings.EqualFold(strings.TrimSpace(stringValue(record["domain"])), "composite") {
		return "/api/mixed/" + jobID + "/status?log_tail=0"
	}
	return "/api/run/" + jobID + "/status?log_tail=0"
}

func applyHistoryJobProbe(job map[string]any, status string, payload map[string]any, now time.Time) bool {
	changed := false
	if stringValue(job["status"]) != status {
		job["status"] = status
		changed = true
	}
	for _, field := range []struct {
		remote string
		local  string
	}{
		{remote: "started_at", local: "startedAt"},
		{remote: "finished_at", local: "finishedAt"},
		{remote: "output_dir", local: "outputDir"},
		{remote: "command", local: "command"},
		{remote: "error", local: "error"},
	} {
		value, ok := payload[field.remote]
		if !ok || value == nil || strings.TrimSpace(fmt.Sprint(value)) == "" {
			continue
		}
		if fmt.Sprint(job[field.local]) != fmt.Sprint(value) {
			job[field.local] = value
			changed = true
		}
	}
	if summary, ok := payload["summary"]; ok && summary != nil {
		if fmt.Sprint(job["summary"]) != fmt.Sprint(summary) {
			job["summary"] = summary
			changed = true
		}
	}
	if historyTerminalState(status) {
		// A successful terminal probe clears an error left by an earlier
		// reconcile/lost-contact pass. Failed jobs keep their error.
		if status != "failed" && strings.TrimSpace(stringValue(job["error"])) != "" {
			job["error"] = ""
			changed = true
		}
		if status == "failed" && strings.TrimSpace(stringValue(job["error"])) == "" {
			job["error"] = "执行端任务失败"
			changed = true
		}
		if strings.TrimSpace(stringValue(job["finishedAt"])) == "" {
			finished := ""
			if summary, ok := payload["summary"].(map[string]any); ok {
				finished = strings.TrimSpace(stringValue(summary["run_ended_at"]))
			}
			if finished == "" {
				finished = now.UTC().Format(time.RFC3339Nano)
			}
			job["finishedAt"] = finished
			changed = true
		}
	}
	return changed
}

// recoverableInterruptedHistoryJob identifies the specific false-negative
// produced by older reconcile passes: the local Agent was never looked up, so
// a still-finished job was recorded as interrupted. Such jobs get another
// probe; genuine interruptions and user stops are left alone.
func recoverableInterruptedHistoryJob(job map[string]any) bool {
	if normalizeHistoryJobStatus(stringValue(job["status"])) != "interrupted" {
		return false
	}
	return strings.Contains(stringValue(job["error"]), "历史记录对应的 Agent 不存在")
}

// latestHistoryJobFinishedAt picks the real completion time reported by the
// Agents instead of stamping the record with the moment reconciliation ran.
func latestHistoryJobFinishedAt(jobs []map[string]any, fallback time.Time) string {
	latest := time.Time{}
	raw := ""
	for _, job := range jobs {
		value := strings.TrimSpace(stringValue(job["finishedAt"]))
		if value == "" {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, value)
		if err != nil {
			continue
		}
		if at.After(latest) {
			latest = at
			raw = value
		}
	}
	if raw != "" {
		return raw
	}
	return fallback.UTC().Format(time.RFC3339Nano)
}

func historyRecordJobs(record map[string]any) []map[string]any {
	var jobs []map[string]any
	for _, key := range []string{"jobs", "businessJobs", "wireGuardClientsJobs", "tunnelJobs"} {
		items, ok := record[key].([]any)
		if !ok {
			continue
		}
		for _, item := range items {
			if job, ok := item.(map[string]any); ok {
				jobs = append(jobs, job)
			}
		}
	}
	return jobs
}

func historyRecordAge(record map[string]any, now time.Time) time.Duration {
	for _, key := range []string{"updatedAt", "startedAt"} {
		value := strings.TrimSpace(stringValue(record[key]))
		if value == "" {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, value)
		if err == nil && now.After(at) {
			return now.Sub(at)
		}
	}
	return 0
}

func historyRunningState(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "running", "starting", "stopping":
		return true
	default:
		return false
	}
}

func historyTerminalState(status string) bool {
	switch normalizeHistoryJobStatus(status) {
	case "done", "failed", "stopped", "interrupted":
		return true
	default:
		return false
	}
}

func normalizeHistoryJobStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "completed", "complete", "success", "succeeded":
		return "done"
	case "cancelled", "canceled":
		return "stopped"
	default:
		return strings.ToLower(strings.TrimSpace(status))
	}
}

func historyAllTerminal(jobs []map[string]any) bool {
	return len(jobs) > 0 && allHistoryJobsTerminal(jobs)
}

func allHistoryJobsTerminal(jobs []map[string]any) bool {
	for _, job := range jobs {
		if !historyTerminalState(stringValue(job["status"])) {
			return false
		}
	}
	return true
}

func historyAggregateStatus(jobs []map[string]any) string {
	if len(jobs) == 0 {
		return "interrupted"
	}
	hasRunning := false
	hasFailed := false
	hasInterrupted := false
	hasStopped := false
	for _, job := range jobs {
		switch normalizeHistoryJobStatus(stringValue(job["status"])) {
		case "failed":
			hasFailed = true
		case "interrupted":
			hasInterrupted = true
		case "stopped":
			hasStopped = true
		case "done":
		default:
			hasRunning = true
		}
	}
	if hasRunning {
		return "running"
	}
	if hasFailed {
		return "failed"
	}
	if hasInterrupted {
		return "interrupted"
	}
	if hasStopped {
		return "stopped"
	}
	return "done"
}

func firstHistoryJobError(jobs []map[string]any) string {
	for _, job := range jobs {
		if value := strings.TrimSpace(stringValue(job["error"])); value != "" {
			return value
		}
	}
	return ""
}

func markHistoryInterrupted(record map[string]any, now time.Time, reason string) {
	record["status"] = "interrupted"
	record["error"] = reason
	record["finishedAt"] = now.UTC().Format(time.RFC3339Nano)
	record["updatedAt"] = now.UTC().Format(time.RFC3339Nano)
}

func markHistoryJobInterrupted(job map[string]any, now time.Time, reason string) {
	job["status"] = "interrupted"
	job["error"] = reason
	job["finishedAt"] = now.UTC().Format(time.RFC3339Nano)
}
