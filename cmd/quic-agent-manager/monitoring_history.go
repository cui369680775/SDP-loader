package main

import (
	"encoding/json"
	"strings"
	"time"
)

const monitoringHistoryPointLimit = 720

func (s *Server) persistMonitoringTerminalSnapshot(requestPath string, body []byte) {
	if !strings.Contains(requestPath, "/api/monitor/runs/") {
		return
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return
	}
	if nested, ok := payload["snapshot"].(map[string]any); ok {
		payload = nested
	}
	state := strings.ToLower(strings.TrimSpace(stringValue(payload["state"])))
	if state != "completed" && state != "partial" && state != "failed" {
		return
	}
	historyID := strings.TrimSpace(stringValue(payload["test_run_id"]))
	if historyID == "" {
		return
	}
	records := s.readHistoryRecords()
	found := false
	for i, record := range records {
		if strings.TrimSpace(stringValue(record["id"])) != historyID {
			continue
		}
		// 与 reconcileHistoryRecords 同理：先深拷贝再改，避免与持锁
		// marshal historyCache 的写路径构成 map 读写并发。
		record = cloneHistoryRecord(record)
		records[i] = record
		merged := compactMonitoringSnapshot(payload)
		// Multiple Agents can host pieces of one logical monitoring run (one per
		// collected node). A terminal stop response from one Agent must merge
		// into the existing snapshot instead of replacing the other nodes' data.
		if existingSnapshot := historyMap(record["monitoringSnapshot"]); existingSnapshot != nil &&
			stringValue(existingSnapshot["monitor_run_id"]) == stringValue(payload["monitor_run_id"]) {
			if combined := historyCombineMonitoringSnapshots([]map[string]any{payload}, stringValue(payload["monitor_run_id"])); combined != nil {
				historyCarryForwardMonitoringSeries(combined, existingSnapshot)
				merged = compactMonitoringSnapshot(historyTruncateMonitoringSnapshot(combined))
			}
		}
		record["monitoring"] = monitoringHistorySummary(merged)
		record["monitoringSnapshot"] = merged
		record["updatedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
		found = true
		break
	}
	if found {
		_ = s.writeHistoryRecords(records)
	}
}

func monitoringHistorySummary(snapshot map[string]any) map[string]any {
	return map[string]any{
		"monitorRunId": stringValue(snapshot["monitor_run_id"]),
		"source":       stringValue(snapshot["source"]),
		"state":        stringValue(snapshot["state"]),
		"coverage":     snapshot["coverage"],
		"lastSampleAt": snapshot["last_sample_at"],
		"gaps":         tailAnySlice(snapshot["gaps"], 20),
		"alerts":       tailAnySlice(snapshot["alerts"], 20),
	}
}

func compactMonitoringSnapshot(snapshot map[string]any) map[string]any {
	result := make(map[string]any, len(snapshot))
	for key, value := range snapshot {
		result[key] = value
	}
	if series, ok := snapshot["series"].([]any); ok {
		compacted := make([]any, 0, len(series))
		for _, item := range series {
			row, ok := item.(map[string]any)
			if !ok {
				compacted = append(compacted, item)
				continue
			}
			copyRow := make(map[string]any, len(row))
			for key, value := range row {
				copyRow[key] = value
			}
			copyRow["points"] = tailAnySlice(row["points"], monitoringHistoryPointLimit)
			compacted = append(compacted, copyRow)
		}
		result["series"] = compacted
	}
	result["gaps"] = tailAnySlice(snapshot["gaps"], 100)
	result["alerts"] = tailAnySlice(snapshot["alerts"], 100)
	return result
}

func tailAnySlice(value any, limit int) []any {
	items, _ := value.([]any)
	if len(items) > limit {
		items = items[len(items)-limit:]
	}
	return append([]any(nil), items...)
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}
