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
func (s *Server) reconcileHistoryRecords(records []map[string]any, now time.Time) ([]map[string]any, bool) {
	changed := false
	for i, record := range records {
		if !historyRunningState(stringValue(record["status"])) {
			continue
		}
		age := historyRecordAge(record, now)
		if age < historyProbeAfter {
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
			markHistoryInterrupted(record, now, "任务未生成执行端任务，已从历史运行态收敛为已中断")
			changed = true
			continue
		}

		for _, job := range jobs {
			if historyTerminalState(stringValue(job["status"])) {
				continue
			}
			probe := s.probeHistoryJob(record, job)
			if probe.err == nil && probe.status != "" {
				changed = applyHistoryJobProbe(job, probe.status, probe.payload, now) || changed
				continue
			}
			if age >= historyUnreachableAfter {
				reason := "无法从执行端确认任务状态"
				if probe.missing {
					reason = "执行端已找不到该任务"
				} else if probe.err != nil {
					reason = fmt.Sprintf("无法从执行端确认任务状态: %v", probe.err)
				}
				markHistoryJobInterrupted(job, now, reason)
				changed = true
			}
		}

		nextStatus := historyAggregateStatus(jobs)
		if nextStatus != "" && nextStatus != stringValue(record["status"]) {
			record["status"] = nextStatus
			record["updatedAt"] = now.UTC().Format(time.RFC3339Nano)
			if historyAllTerminal(jobs) {
				record["finishedAt"] = now.UTC().Format(time.RFC3339Nano)
			}
			if errorText := firstHistoryJobError(jobs); errorText != "" {
				record["error"] = errorText
			}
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
	defer s.mu.Unlock()
	for _, agent := range s.agents {
		if id != "" && agent.ID == id {
			return agent, true
		}
		if baseURL != "" && strings.TrimRight(agent.BaseURL, "/") == baseURL {
			return agent, true
		}
	}
	if label == "" {
		return Agent{}, false
	}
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
	if historyTerminalState(status) && strings.TrimSpace(stringValue(job["finishedAt"])) == "" {
		job["finishedAt"] = now.UTC().Format(time.RFC3339Nano)
		changed = true
	}
	return changed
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
