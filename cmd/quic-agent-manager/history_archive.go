package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"
)

const (
	historyArchiveInterval           = 30 * time.Second
	historyArchiveInitialDelay       = 5 * time.Second
	historyArchiveAgentTimeout       = 5 * time.Second
	historyArchiveMonitorTimeout     = 30 * time.Second
	historyArchiveMonitorStopTimeout = 90 * time.Second
	historyArchiveMaxSeriesPoints    = 1440
)

// startHistoryArchiver keeps long-running history records updated and finishes
// their report-ready results on the server. Previously the browser polled each
// Agent and upserted the history record; a multi-day run whose page was closed
// stopped archiving and could lose its final summary, trend and monitoring data
// once the Agent pruned the terminal job.
func (s *Server) startHistoryArchiver() {
	go func() {
		timer := time.NewTimer(historyArchiveInitialDelay)
		defer timer.Stop()
		for {
			<-timer.C
			s.archiveHistoryOnce()
			timer.Reset(historyArchiveInterval)
		}
	}()
}

func historyTruthy(value any) bool {
	switch typed := value.(type) {
	case bool:
		return typed
	case string:
		return strings.EqualFold(strings.TrimSpace(typed), "true")
	case float64:
		return typed != 0
	default:
		return false
	}
}

func historyMonitoringTerminal(state string) bool {
	switch strings.ToLower(strings.TrimSpace(state)) {
	case "completed", "partial", "failed":
		return true
	default:
		return false
	}
}

func historyMonitoringActive(record map[string]any) bool {
	monitoring := historyMap(record["monitoring"])
	snapshot := historyMap(record["monitoringSnapshot"])
	state := ""
	if monitoring != nil {
		state = stringValue(monitoring["state"])
	}
	if state == "" && snapshot != nil {
		state = stringValue(snapshot["state"])
	}
	if state == "" || historyMonitoringTerminal(state) {
		return false
	}
	runID := ""
	if monitoring != nil {
		runID = strings.TrimSpace(stringValue(monitoring["monitorRunId"]))
	}
	if runID == "" && snapshot != nil {
		runID = strings.TrimSpace(stringValue(snapshot["monitor_run_id"]))
	}
	return runID != ""
}

func historyRecordNeedsArchive(record map[string]any) bool {
	if historyRunningState(stringValue(record["status"])) {
		return true
	}
	if historyTruthy(record["resultStale"]) {
		return true
	}
	for _, job := range historyRecordJobs(record) {
		if recoverableInterruptedHistoryJob(job) {
			return true
		}
	}
	if historyMonitoringActive(record) {
		return true
	}
	return false
}

func historyRecordWorkloadTerminal(record map[string]any) bool {
	status := strings.ToLower(strings.TrimSpace(stringValue(record["status"])))
	if status == "done" || status == "failed" || status == "stopped" || status == "interrupted" {
		return true
	}
	jobs := historyRecordJobs(record)
	return len(jobs) > 0 && historyAllTerminal(jobs)
}

func (s *Server) archiveHistoryOnce() {
	records := s.readHistoryRecords()
	if len(records) == 0 {
		return
	}
	for _, original := range records {
		if !historyRecordNeedsArchive(original) {
			continue
		}
		id := strings.TrimSpace(stringValue(original["id"]))
		expectedUpdatedAt := strings.TrimSpace(stringValue(original["updatedAt"]))
		if id == "" {
			continue
		}
		record := cloneHistoryRecord(original)
		if record == nil || !s.archiveHistoryRecord(record) {
			continue
		}
		if !s.persistArchivedHistoryRecord(id, expectedUpdatedAt, record) {
			log.Printf("[history-archive] %s changed concurrently; retrying next tick", id)
		}
	}
}

// archiveHistoryRecord updates one cloned record in place and reports whether
// anything changed. It never holds historyMu across Agent network calls.
func (s *Server) archiveHistoryRecord(record map[string]any) bool {
	now := time.Now()
	changed := false
	jobs := historyRecordJobs(record)
	running := historyRunningState(stringValue(record["status"]))
	staleResults := historyTruthy(record["resultStale"])
	recovering := false
	for _, job := range jobs {
		if recoverableInterruptedHistoryJob(job) {
			recovering = true
			break
		}
	}
	if len(jobs) == 0 {
		if running {
			markHistoryInterrupted(record, now, "任务未生成执行端任务，已从历史运行态收敛为已中断")
			changed = true
		}
	} else {
		age := historyRecordAge(record, now)
		for _, job := range jobs {
			jobStatus := stringValue(job["status"])
			recoverable := recoverableInterruptedHistoryJob(job)
			terminal := historyTerminalState(jobStatus)
			// A resultStale record may still carry the compacted summary stub
			// written by an older GUI; re-probe those jobs so the archive can
			// rebuild rows from the Agent's final summary.json.
			needsFullSummary := staleResults && !historySummaryUsableForMerge(historyMap(job["summary"]))
			if terminal && !recoverable && !needsFullSummary {
				continue
			}
			probe := s.probeHistoryJob(record, job)
			if probe.err == nil && probe.status != "" {
				if applyHistoryJobProbe(job, probe.status, probe.payload, now) {
					changed = true
				}
				continue
			}
			if recoverable || terminal {
				continue
			}
			// Only an explicit 404 is evidence the job is gone; an unreachable
			// Agent must not fabricate an interruption for a long-running run.
			if running && age >= historyUnreachableAfter && probe.missing {
				markHistoryJobInterrupted(job, now, "执行端已找不到该任务")
				changed = true
			}
		}

		nextStatus := historyAggregateStatus(jobs)
		previousStatus := stringValue(record["status"])
		recordUpdated := false
		if nextStatus != "" && nextStatus != previousStatus {
			record["status"] = nextStatus
			recordUpdated = true
			if nextStatus == "done" || nextStatus == "failed" || nextStatus == "stopped" || nextStatus == "interrupted" {
				log.Printf("[history-archive] %s finished as %s", stringValue(record["id"]), nextStatus)
			}
		}
		if historyAllTerminal(jobs) && (recordUpdated || changed) {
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
		if recordUpdated || changed {
			changed = true
		}
		if historyAllTerminal(jobs) {
			if historyRecordControlDomain(record) {
				rebuilt := s.historyRebuildControlResult(record, jobs)
				if rebuilt {
					changed = true
				}
				if historyTruthy(record["resultStale"]) && rebuilt {
					// historyRebuildControlResult already removed the flag.
				}
			}
			if historyTruthy(record["resultStale"]) {
				// Could not rebuild (Agent summary pruned/unavailable); clear the
				// retry flag so the record does not spin forever.
				delete(record, "resultStale")
				changed = true
			}
		} else if historyTruthy(record["resultStale"]) && !recovering && !running {
			delete(record, "resultStale")
			changed = true
		}
	}
	if s.archiveHistoryMonitoring(record, now) {
		changed = true
	}
	if !changed {
		return false
	}
	historyStripFailureSamplePayloads(historyMap(record["summary"]))
	for _, job := range historyRecordJobs(record) {
		historyStripFailureSamplePayloads(historyMap(job["summary"]))
	}
	record["updatedAt"] = now.UTC().Format(time.RFC3339Nano)
	return true
}

func historyRecordControlDomain(record map[string]any) bool {
	domain := strings.ToLower(strings.TrimSpace(stringValue(record["domain"])))
	return domain == "" || domain == "control"
}

// persistArchivedHistoryRecord replaces a record only when nobody else wrote it
// since the archiver read it. When a browser is open its poll writes are newer
// and win; the archiver simply picks the record up again on the next tick.
func (s *Server) persistArchivedHistoryRecord(id, expectedUpdatedAt string, archived map[string]any) bool {
	s.readHistoryRecords()
	s.historyMu.Lock()
	defer s.historyMu.Unlock()
	if !s.historyLoaded {
		return false
	}
	index := -1
	for i, item := range s.historyCache {
		if strings.TrimSpace(stringValue(item["id"])) != id {
			continue
		}
		if strings.TrimSpace(stringValue(item["updatedAt"])) != expectedUpdatedAt {
			return false
		}
		index = i
		break
	}
	if index < 0 {
		return false
	}
	s.historyCache[index] = compactIncomingHistoryRecord(cloneHistoryRecord(archived))
	data, err := json.Marshal(s.historyCache)
	if err != nil {
		log.Printf("[history-archive] encode history failed: %v", err)
		return false
	}
	if err := writeFileAtomic(s.historyPath, data, 0o644); err != nil {
		log.Printf("[history-archive] persist history failed: %v", err)
		return false
	}
	return true
}

func (s *Server) historyArchiveAgents() []Agent {
	s.mu.Lock()
	agents := make([]Agent, 0, len(s.agents)+1)
	for _, agent := range s.agents {
		if strings.EqualFold(strings.TrimSpace(agent.Status), "offline") {
			continue
		}
		agents = append(agents, agent)
	}
	s.mu.Unlock()
	localURL := strings.TrimRight(strings.TrimSpace(s.localAgentURL), "/")
	if localURL == "" {
		localURL = fmt.Sprintf("http://127.0.0.1:%d", defaultLocalAgentPort)
	}
	for _, agent := range agents {
		if agent.ID == LocalAgentID || strings.EqualFold(strings.TrimRight(agent.BaseURL, "/"), localURL) {
			return agents
		}
	}
	agents = append(agents, Agent{
		ID: LocalAgentID, BaseURL: localURL, Name: "local",
		Transport: "local", Local: true, Status: "online",
		AuthToken: s.localAgentAuthTokenValue(),
	})
	return agents
}

func historyTimeSpanSeconds(value any) float64 {
	items := historySlice(value)
	if len(items) < 2 {
		return 0
	}
	first, okFirst := historyParseTimelineTime(stringValue(historyMap(items[0])["at"]))
	last, okLast := historyParseTimelineTime(stringValue(historyMap(items[len(items)-1])["at"]))
	if !okFirst || !okLast || last <= first {
		return 0
	}
	return (last - first) / 1000
}

func historyAverageTrendTPS(value any) float64 {
	items := historySlice(value)
	if len(items) == 0 {
		return 0
	}
	sum := 0.0
	count := 0
	for _, raw := range items {
		point := historyMap(raw)
		if point == nil {
			continue
		}
		if tps := historyNum(point["tps"]); tps > 0 {
			sum += tps
			count++
		}
	}
	if count == 0 {
		return 0
	}
	return sum / float64(count)
}

// preserveUsableHistoryResult keeps report-bearing fields from an existing
// record when an incoming history upsert carries degraded placeholders:
//   - a truncated summary stub or missing rows/trend must not erase real results
//   - a compacted job summary stub must not replace a usable one
//   - an older/collecting monitoring snapshot must not replace newer terminal data
func preserveUsableHistoryResult(existing, incoming map[string]any) {
	if existing == nil || incoming == nil {
		return
	}
	existingSummary := historyMap(existing["summary"])
	incomingSummary := historyMap(incoming["summary"])
	if historySummaryUsableForMerge(existingSummary) && !historySummaryUsableForMerge(incomingSummary) {
		incoming["summary"] = existing["summary"]
	}
	if len(historySlice(incoming["rows"])) == 0 && len(historySlice(existing["rows"])) > 0 {
		incoming["rows"] = existing["rows"]
	}
	existingTrendSpan := historyTimeSpanSeconds(existing["trend"])
	incomingTrendSpan := historyTimeSpanSeconds(incoming["trend"])
	existingTrendPoints := len(historySlice(existing["trend"]))
	incomingTrendPoints := len(historySlice(incoming["trend"]))
	keepExistingTrend := false
	if existingTrendSpan > 0 {
		if incomingTrendSpan < existingTrendSpan*0.98 {
			keepExistingTrend = true
		} else if incomingTrendSpan <= existingTrendSpan*1.02 && existingTrendPoints > 0 &&
			incomingTrendPoints < int(float64(existingTrendPoints)*0.75) &&
			historyAverageTrendTPS(incoming["trend"]) <= historyAverageTrendTPS(existing["trend"])*1.05 {
			// A browser syncing its 300-point localStorage copy must not shrink
			// the server-side 1200-point trend for the same time span.
			keepExistingTrend = true
		} else if historyAverageTrendTPS(incoming["trend"]) < historyAverageTrendTPS(existing["trend"])*0.85 {
			// A client that can only fetch a subset of Agent timeline files
			// produces a full-span but visibly thinner trend; keep the
			// complete server-side series.
			keepExistingTrend = true
		}
	}
	if keepExistingTrend {
		incoming["trend"] = existing["trend"]
	}
	existingJobs := map[string]map[string]any{}
	for _, job := range historyRecordJobs(existing) {
		if jobID := strings.TrimSpace(stringValue(job["jobId"])); jobID != "" {
			existingJobs[jobID] = job
		}
	}
	for _, key := range []string{"jobs", "businessJobs", "wireGuardClientsJobs", "tunnelJobs"} {
		for _, raw := range historySlice(incoming[key]) {
			job := historyMap(raw)
			if job == nil {
				continue
			}
			old := existingJobs[strings.TrimSpace(stringValue(job["jobId"]))]
			if old == nil {
				continue
			}
			if historySummaryUsableForMerge(historyMap(old["summary"])) && !historySummaryUsableForMerge(historyMap(job["summary"])) {
				job["summary"] = old["summary"]
			}
		}
	}
	existingSnapshot := historyMap(existing["monitoringSnapshot"])
	if existingSnapshot != nil {
		incomingSnapshot := historyMap(incoming["monitoringSnapshot"])
		existingLast := strings.TrimSpace(stringValue(existingSnapshot["last_sample_at"]))
		incomingLast := ""
		if incomingSnapshot != nil {
			incomingLast = strings.TrimSpace(stringValue(incomingSnapshot["last_sample_at"]))
		}
		existingTerminal := historyMonitoringTerminal(stringValue(existingSnapshot["state"]))
		incomingTerminal := incomingSnapshot != nil && historyMonitoringTerminal(stringValue(incomingSnapshot["state"]))
		existingExpected := 0
		if coverage := historyMap(existingSnapshot["coverage"]); coverage != nil {
			existingExpected = int(historyNum(coverage["expected"]))
		}
		incomingExpected := 0
		if incomingSnapshot != nil {
			if coverage := historyMap(incomingSnapshot["coverage"]); coverage != nil {
				incomingExpected = int(historyNum(coverage["expected"]))
			}
		}
		preferExisting := incomingSnapshot == nil
		if !preferExisting {
			switch {
			case existingExpected > incomingExpected:
				preferExisting = true
			case existingExpected == incomingExpected:
				preferExisting = existingLast > incomingLast || (existingTerminal && !incomingTerminal)
			}
		}
		if preferExisting {
			incoming["monitoringSnapshot"] = existingSnapshot
			if existingMonitoring := historyMap(existing["monitoring"]); existingMonitoring != nil {
				incoming["monitoring"] = existingMonitoring
			}
		}
	}
}

type historyMatchedMonitoringRun struct {
	agent Agent
	runID string
	state string
}

// archiveHistoryMonitoring discovers the monitoring run(s) that belong to this
// history record on every Agent (match by test_run_id or monitor_run_id),
// merges their snapshots into the record, and stops them once the workload has
// finished. That keeps the resource curves and lets Manager's existing categraf
// sweeper tear down collectors even when no browser is open.
func (s *Server) archiveHistoryMonitoring(record map[string]any, now time.Time) bool {
	monitoring := historyMap(record["monitoring"])
	snapshot := historyMap(record["monitoringSnapshot"])
	if monitoring == nil && snapshot == nil {
		return false
	}
	runID := ""
	if monitoring != nil {
		runID = strings.TrimSpace(stringValue(monitoring["monitorRunId"]))
	}
	if runID == "" && snapshot != nil {
		runID = strings.TrimSpace(stringValue(snapshot["monitor_run_id"]))
	}
	if runID == "" {
		return false
	}
	state := ""
	if monitoring != nil {
		state = strings.TrimSpace(stringValue(monitoring["state"]))
	}
	if state == "" && snapshot != nil {
		state = strings.TrimSpace(stringValue(snapshot["state"]))
	}
	workloadTerminal := historyRecordWorkloadTerminal(record)
	if historyMonitoringTerminal(state) && workloadTerminal {
		return false
	}
	recordID := strings.TrimSpace(stringValue(record["id"]))
	matched := s.findHistoryMonitoringRuns(recordID, runID)
	if len(matched) == 0 {
		if workloadTerminal {
			// The Agent no longer hosts the run (pruned or restarted); the
			// archived snapshot is necessarily partial.
			changed := false
			if snapshot != nil && stringValue(snapshot["state"]) != "partial" {
				snapshot["state"] = "partial"
				changed = true
			}
			if monitoring != nil && stringValue(monitoring["state"]) != "partial" {
				monitoring["state"] = "partial"
				changed = true
			}
			return changed
		}
		return false
	}
	if workloadTerminal {
		stoppedAny := false
		for _, item := range matched {
			if historyMonitoringTerminal(item.state) {
				continue
			}
			if _, err := s.dispatchAgentRequest(item.agent, http.MethodPost, "/api/monitor/runs/"+item.runID+"/stop", map[string]string{"Content-Type": "application/json"}, []byte("{}"), historyArchiveMonitorStopTimeout); err == nil {
				stoppedAny = true
			} else {
				log.Printf("[history-archive] stop monitoring run %s on %s: %v", item.runID, item.agent.ID, err)
			}
		}
		if stoppedAny {
			matched = s.findHistoryMonitoringRuns(recordID, runID)
		}
	}
	fresh := make([]map[string]any, 0, len(matched))
	for _, item := range matched {
		response, err := s.dispatchAgentRequest(item.agent, http.MethodGet, "/api/monitor/runs/"+item.runID+"/snapshot", nil, nil, historyArchiveMonitorTimeout)
		if err != nil || response.StatusCode < 200 || response.StatusCode >= 300 {
			continue
		}
		var payload map[string]any
		if err := json.Unmarshal(response.Body, &payload); err != nil {
			continue
		}
		if len(payload) > 0 {
			fresh = append(fresh, payload)
		}
	}
	if len(fresh) == 0 {
		return false
	}
	combined := historyCombineMonitoringSnapshots(fresh, runID)
	if combined == nil {
		return false
	}
	if snapshot != nil {
		historyCarryForwardMonitoringSeries(combined, snapshot)
	}
	combined["monitor_run_id"] = runID
	if recordID != "" && stringValue(combined["test_run_id"]) == "" {
		combined["test_run_id"] = recordID
	}
	updatedSnapshot := historyTruncateMonitoringSnapshot(combined)
	updatedSummary := historyMonitoringSummaryFromSnapshot(updatedSnapshot)
	changed := false
	if snapshot == nil || fmt.Sprint(snapshot) != fmt.Sprint(updatedSnapshot) {
		record["monitoringSnapshot"] = updatedSnapshot
		changed = true
	}
	if monitoring == nil || fmt.Sprint(monitoring) != fmt.Sprint(updatedSummary) {
		record["monitoring"] = updatedSummary
		changed = true
	}
	return changed
}

func (s *Server) findHistoryMonitoringRuns(recordID, monitorRunID string) []historyMatchedMonitoringRun {
	result := make([]historyMatchedMonitoringRun, 0)
	for _, agent := range s.historyArchiveAgents() {
		response, err := s.dispatchAgentRequest(agent, http.MethodGet, "/api/monitor/runs", nil, nil, historyArchiveAgentTimeout)
		if err != nil || response.StatusCode < 200 || response.StatusCode >= 300 {
			continue
		}
		var payload struct {
			Runs []struct {
				MonitorRunID string `json:"monitor_run_id"`
				TestRunID    string `json:"test_run_id"`
				State        string `json:"state"`
			} `json:"runs"`
		}
		if err := json.Unmarshal(response.Body, &payload); err != nil {
			continue
		}
		for _, run := range payload.Runs {
			if run.MonitorRunID == "" {
				continue
			}
			if run.MonitorRunID != monitorRunID && (recordID == "" || run.TestRunID != recordID) && run.TestRunID != monitorRunID {
				continue
			}
			result = append(result, historyMatchedMonitoringRun{agent: agent, runID: run.MonitorRunID, state: run.State})
		}
	}
	return result
}

func historyCombineMonitoringSnapshots(items []map[string]any, monitorRunID string) map[string]any {
	valid := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if item != nil {
			valid = append(valid, item)
		}
	}
	if len(valid) == 0 {
		return nil
	}
	first := valid[0]
	nodes := map[string]map[string]any{}
	series := map[string]map[string]any{}
	gaps := make([]any, 0)
	alerts := make([]any, 0)
	seenGaps := map[string]bool{}
	seenAlerts := map[string]bool{}
	errors := make([]string, 0)
	startedAt := stringValue(first["started_at"])
	finishedAt := ""
	lastSampleAt := ""
	truncated := false
	states := make([]string, 0, len(valid))
	for _, item := range valid {
		for _, rawNode := range historySlice(item["nodes"]) {
			node := historyMap(rawNode)
			if node == nil {
				continue
			}
			nodes[stringValue(node["node_id"])] = node
		}
		for _, rawSeries := range historySlice(item["series"]) {
			itemSeries := historyMap(rawSeries)
			if itemSeries == nil {
				continue
			}
			key := stringValue(itemSeries["node_id"]) + "\x00" + stringValue(itemSeries["metric"])
			points := historySlice(itemSeries["points"])
			existing := series[key]
			if existing == nil {
				copied := make(map[string]any, len(itemSeries))
				for field, value := range itemSeries {
					copied[field] = value
				}
				copied["points"] = append([]any{}, points...)
				series[key] = copied
				continue
			}
			seenAt := map[string]bool{}
			for _, rawPoint := range historySlice(existing["points"]) {
				if point := historyMap(rawPoint); point != nil {
					seenAt[stringValue(point["at"])] = true
				}
			}
			merged := append([]any{}, historySlice(existing["points"])...)
			for _, rawPoint := range points {
				point := historyMap(rawPoint)
				if point == nil {
					continue
				}
				at := stringValue(point["at"])
				if seenAt[at] {
					continue
				}
				seenAt[at] = true
				merged = append(merged, rawPoint)
			}
			sort.SliceStable(merged, func(i, j int) bool {
				return stringValue(historyMap(merged[i])["at"]) < stringValue(historyMap(merged[j])["at"])
			})
			if len(merged) > historyArchiveMaxSeriesPoints {
				merged = downsampleAnySlice(merged, historyArchiveMaxSeriesPoints)
			}
			existing["points"] = merged
			series[key] = existing
		}
		for _, rawGap := range historySlice(item["gaps"]) {
			gap := historyMap(rawGap)
			if gap == nil {
				continue
			}
			key := stringValue(gap["node_id"]) + "\x00" + stringValue(gap["metric"]) + "\x00" + stringValue(gap["at"]) + "\x00" + stringValue(gap["reason"])
			if seenGaps[key] {
				continue
			}
			seenGaps[key] = true
			gaps = append(gaps, rawGap)
		}
		for _, rawAlert := range historySlice(item["alerts"]) {
			alert := historyMap(rawAlert)
			if alert == nil {
				continue
			}
			key := stringValue(alert["node_id"]) + "\x00" + stringValue(alert["metric"]) + "\x00" + stringValue(alert["at"]) + "\x00" + fmt.Sprint(alert["threshold"]) + "\x00" + fmt.Sprint(alert["value"])
			if seenAlerts[key] {
				continue
			}
			seenAlerts[key] = true
			alerts = append(alerts, rawAlert)
		}
		if value := stringValue(item["started_at"]); value != "" && (startedAt == "" || value < startedAt) {
			startedAt = value
		}
		if value := stringValue(item["finished_at"]); value > finishedAt {
			finishedAt = value
		}
		if value := stringValue(item["last_sample_at"]); value > lastSampleAt {
			lastSampleAt = value
		}
		if historyTruthy(item["truncated"]) {
			truncated = true
		}
		if value := strings.TrimSpace(stringValue(item["error"])); value != "" {
			found := false
			for _, existing := range errors {
				if existing == value {
					found = true
					break
				}
			}
			if !found {
				errors = append(errors, value)
			}
		}
		states = append(states, strings.ToLower(strings.TrimSpace(stringValue(item["state"]))))
	}
	allTerminal := len(states) > 0
	for _, state := range states {
		if !historyMonitoringTerminal(state) {
			allTerminal = false
			break
		}
	}
	state := stringValue(first["state"])
	if allTerminal {
		allCompleted := true
		allFailed := true
		for _, value := range states {
			if value != "completed" {
				allCompleted = false
			}
			if value != "failed" {
				allFailed = false
			}
		}
		if allCompleted {
			state = "completed"
		} else if allFailed {
			state = "failed"
		} else {
			state = "partial"
		}
	} else {
		for _, candidate := range []string{"collecting", "finalizing", "ready", "validating"} {
			found := false
			for _, value := range states {
				if value == candidate {
					found = true
					break
				}
			}
			if found {
				state = candidate
				break
			}
		}
	}
	nodeList := make([]any, 0, len(nodes))
	nodeIDs := make([]string, 0, len(nodes))
	for id := range nodes {
		nodeIDs = append(nodeIDs, id)
	}
	sort.Strings(nodeIDs)
	for _, id := range nodeIDs {
		nodeList = append(nodeList, nodes[id])
	}
	seriesList := make([]any, 0, len(series))
	seriesKeys := make([]string, 0, len(series))
	for key := range series {
		seriesKeys = append(seriesKeys, key)
	}
	sort.Strings(seriesKeys)
	for _, key := range seriesKeys {
		seriesList = append(seriesList, series[key])
	}
	reportingNodes := map[string]bool{}
	for _, rawSeries := range seriesList {
		itemSeries := historyMap(rawSeries)
		for _, rawPoint := range historySlice(itemSeries["points"]) {
			point := historyMap(rawPoint)
			if point == nil || point["value"] == nil {
				continue
			}
			reportingNodes[stringValue(itemSeries["node_id"])] = true
			break
		}
	}
	expectedCount := len(nodeList)
	if expectedCount == 0 {
		for _, item := range valid {
			if coverage := historyMap(item["coverage"]); coverage != nil {
				expectedCount += int(historyNum(coverage["expected"]))
			}
		}
	}
	childReporting := 0
	for _, item := range valid {
		if coverage := historyMap(item["coverage"]); coverage != nil {
			childReporting += int(historyNum(coverage["reporting"]))
		}
	}
	reporting := len(reportingNodes)
	if childReporting > reporting {
		reporting = childReporting
	}
	if reporting > expectedCount {
		reporting = expectedCount
	}
	nodeSources := map[string]bool{}
	for _, rawNode := range nodeList {
		if source := strings.TrimSpace(stringValue(historyMap(rawNode)["source"])); source != "" {
			nodeSources[source] = true
		}
	}
	source := stringValue(first["source"])
	if len(nodeSources) > 1 {
		source = "mixed"
	} else {
		for value := range nodeSources {
			source = value
		}
	}
	result := map[string]any{
		"monitor_run_id": monitorRunID,
		"test_run_id":    stringValue(first["test_run_id"]),
		"state":          state,
		"source":         source,
		"interval_sec":   historyNum(first["interval_sec"]),
		"started_at":     startedAt,
		"last_sample_at": lastSampleAt,
		"coverage":       map[string]any{"expected": float64(expectedCount), "reporting": float64(reporting)},
		"nodes":          nodeList,
		"series":         seriesList,
		"gaps":           gaps,
		"alerts":         alerts,
		"truncated":      truncated,
	}
	if state == "completed" || state == "partial" || state == "failed" {
		if finishedAt != "" {
			result["finished_at"] = finishedAt
		}
	}
	if len(errors) > 0 {
		result["error"] = strings.Join(errors, "；")
	}
	if lastSampleAt == "" {
		delete(result, "last_sample_at")
	}
	return result
}

// historyCarryForwardMonitoringSeries folds the older archived points into the
// fresh combined snapshot. Agent snapshots only return the newest 720 points per
// series, so without this a 48h run would lose everything older than two hours
// once the first full snapshot rotated out.
func historyCarryForwardMonitoringSeries(combined, previous map[string]any) {
	if combined == nil || previous == nil {
		return
	}
	byKey := map[string]map[string]any{}
	for _, rawSeries := range historySlice(combined["series"]) {
		item := historyMap(rawSeries)
		if item == nil {
			continue
		}
		byKey[stringValue(item["node_id"])+"\x00"+stringValue(item["metric"])] = item
	}
	for _, rawSeries := range historySlice(previous["series"]) {
		oldSeries := historyMap(rawSeries)
		if oldSeries == nil {
			continue
		}
		key := stringValue(oldSeries["node_id"]) + "\x00" + stringValue(oldSeries["metric"])
		current := byKey[key]
		if current == nil {
			current = map[string]any{
				"node_id": oldSeries["node_id"],
				"metric":  oldSeries["metric"],
				"unit":    oldSeries["unit"],
				"points":  []any{},
			}
			byKey[key] = current
		}
		seenAt := map[string]bool{}
		for _, rawPoint := range historySlice(current["points"]) {
			if point := historyMap(rawPoint); point != nil {
				seenAt[stringValue(point["at"])] = true
			}
		}
		merged := append([]any{}, historySlice(current["points"])...)
		for _, rawPoint := range historySlice(oldSeries["points"]) {
			point := historyMap(rawPoint)
			if point == nil {
				continue
			}
			at := stringValue(point["at"])
			if seenAt[at] {
				continue
			}
			seenAt[at] = true
			merged = append(merged, rawPoint)
		}
		sort.SliceStable(merged, func(i, j int) bool {
			return stringValue(historyMap(merged[i])["at"]) < stringValue(historyMap(merged[j])["at"])
		})
		if len(merged) > historyArchiveMaxSeriesPoints {
			merged = downsampleAnySlice(merged, historyArchiveMaxSeriesPoints)
		}
		current["points"] = merged
	}
	keys := make([]string, 0, len(byKey))
	for key := range byKey {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	list := make([]any, 0, len(keys))
	for _, key := range keys {
		list = append(list, byKey[key])
	}
	combined["series"] = list
	// Nodes present only in the older snapshot still belong to the run.
	nodeMap := map[string]map[string]any{}
	for _, rawNode := range historySlice(combined["nodes"]) {
		node := historyMap(rawNode)
		if node != nil {
			nodeMap[stringValue(node["node_id"])] = node
		}
	}
	for _, rawNode := range historySlice(previous["nodes"]) {
		node := historyMap(rawNode)
		if node == nil {
			continue
		}
		id := stringValue(node["node_id"])
		if _, exists := nodeMap[id]; !exists {
			nodeMap[id] = node
		}
	}
	nodeIDs := make([]string, 0, len(nodeMap))
	for id := range nodeMap {
		nodeIDs = append(nodeIDs, id)
	}
	sort.Strings(nodeIDs)
	nodes := make([]any, 0, len(nodeIDs))
	for _, id := range nodeIDs {
		nodes = append(nodes, nodeMap[id])
	}
	combined["nodes"] = nodes
	reporting := map[string]bool{}
	for _, rawSeries := range list {
		item := historyMap(rawSeries)
		if item == nil {
			continue
		}
		for _, rawPoint := range historySlice(item["points"]) {
			point := historyMap(rawPoint)
			if point != nil && point["value"] != nil {
				reporting[stringValue(item["node_id"])] = true
				break
			}
		}
	}
	combined["coverage"] = map[string]any{
		"expected":  float64(len(nodeIDs)),
		"reporting": float64(len(reporting)),
	}
}

func historyTruncateMonitoringSnapshot(snapshot map[string]any) map[string]any {
	result := cloneHistoryRecord(snapshot)
	if result == nil {
		return nil
	}
	seriesList := historySlice(result["series"])
	for _, rawSeries := range seriesList {
		item := historyMap(rawSeries)
		if item == nil {
			continue
		}
		if points := historySlice(item["points"]); len(points) > 720 {
			item["points"] = points[len(points)-720:]
		}
	}
	if gaps := historySlice(result["gaps"]); len(gaps) > 100 {
		result["gaps"] = gaps[len(gaps)-100:]
	}
	if alerts := historySlice(result["alerts"]); len(alerts) > 100 {
		result["alerts"] = alerts[len(alerts)-100:]
	}
	return result
}

func historyMonitoringSummaryFromSnapshot(snapshot map[string]any) map[string]any {
	if snapshot == nil {
		return nil
	}
	gaps := make([]any, 0)
	rawGaps := historySlice(snapshot["gaps"])
	startGap := 0
	if len(rawGaps) > 20 {
		startGap = len(rawGaps) - 20
	}
	for _, raw := range rawGaps[startGap:] {
		if gap := historyMap(raw); gap != nil {
			gaps = append(gaps, map[string]any{
				"node_id": gap["node_id"],
				"metric":  gap["metric"],
				"reason":  gap["reason"],
			})
		}
	}
	alerts := make([]any, 0)
	rawAlerts := historySlice(snapshot["alerts"])
	startAlert := 0
	if len(rawAlerts) > 20 {
		startAlert = len(rawAlerts) - 20
	}
	for _, raw := range rawAlerts[startAlert:] {
		if alert := historyMap(raw); alert != nil {
			alerts = append(alerts, map[string]any{
				"node_id":   alert["node_id"],
				"metric":    alert["metric"],
				"threshold": alert["threshold"],
				"value":     alert["value"],
			})
		}
	}
	return map[string]any{
		"monitorRunId": stringValue(snapshot["monitor_run_id"]),
		"source":       snapshot["source"],
		"state":        snapshot["state"],
		"coverage":     snapshot["coverage"],
		"lastSampleAt": snapshot["last_sample_at"],
		"gaps":         gaps,
		"alerts":       alerts,
	}
}
