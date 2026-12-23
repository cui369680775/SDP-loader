package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/flow"
	"quic-loader/internal/jobrunner"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

func mixedObservationMode(req MixedStartRequest) string {
	mode := strings.TrimSpace(strings.ToLower(stringFromAny(mapFromAny(req.RealBusiness)["observation_mode"])))
	switch mode {
	case "formal", "sampled", "debug":
		return mode
	default:
		return "formal"
	}
}

func mixedReadySampleLimit(req MixedStartRequest) int {
	switch mixedObservationMode(req) {
	case "debug":
		return 200
	case "sampled":
		return 50
	default:
		return 20
	}
}

func mixedReadyPreflightUsers(req MixedStartRequest) int {
	n := intFromAny(mapFromAny(req.RealBusiness)["ready_preflight_users"])
	if n <= 0 {
		return 10
	}
	if req.Concurrency > 0 && n > req.Concurrency {
		return req.Concurrency
	}
	return n
}

type SeedStartRequest struct {
	ConfigContent   string `json:"config_content"`
	ConfigName      string `json:"config_name"`
	ConfigPath      string `json:"config_path"`
	PullIntervalSec int    `json:"pull_interval_sec"`
}

func (s *Server) runMixedJourneySkeleton(job *jobrunner.Job, req MixedStartRequest) {
	if req.WorkloadPlan != nil || req.LoadPlan != nil {
		s.runUnifiedMixedJob(job, req)
		return
	}
	if stages := buildMixedScenarioStages(req); len(stages) > 0 {
		s.runMixedScenarioStages(job, req, stages)
		return
	}
	if parts := buildMixedScenarioParts(req); len(parts) > 0 {
		s.runMixedScenarioParts(job, req, parts)
		return
	}
	if boolFromAny(mapFromAny(req.RealBusiness)["enabled"]) && !boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) {
		scenario := map[string]any{
			"id":   "default",
			"name": "真实业务场景",
		}
		if scenarios := sliceFromAny(mapFromAny(req.RealBusiness)["scenarios"]); len(scenarios) > 0 {
			scenario = mapFromAny(scenarios[0])
		}
		partReq := req
		partReq.RealBusiness = singleScenarioRealBusiness(req.RealBusiness, scenario, req.Concurrency)
		applyRealBusinessScenarioToMixedRequest(&partReq, scenario)
		s.runMixedScenarioParts(job, req, []mixedScenarioPart{{
			ID:          firstNonEmptyString(stringFromAny(scenario["id"]), "default"),
			Name:        firstNonEmptyString(stringFromAny(scenario["name"]), "真实业务场景"),
			Mode:        firstNonEmptyString(stringFromAny(scenario["mode"]), "transactional"),
			Concurrency: maxInt(1, req.Concurrency),
			Request:     partReq,
		}})
		return
	}
	if boolFromAny(mapFromAny(req.RealBusiness)["enabled"]) && boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) && len(enabledRealBusinessSteps(req)) > 0 {
		s.runMixedJourneyStepChain(job, req)
		return
	}
	started := time.Now()
	controlOK := 0
	policyOK := 0
	tunnelOK := 0
	businessOK := 0
	businessFailed := 0
	appListOK := 0
	appListFailed := 0
	refreshOK := 0
	refreshFailed := 0
	logoutOK := 0
	logoutFailed := 0
	cleanupOK := 0
	cleanupFailed := 0
	var businessSummary map[string]any
	var readyDiag *readyDiagnostics
	contextPath := ""
	writeLiveSummary := func() map[string]any {
		summary := buildMixedJourneySummary(req, started, controlOK, policyOK, tunnelOK, businessOK, businessFailed, appListOK, appListFailed, refreshOK, refreshFailed, logoutOK, logoutFailed, cleanupOK, cleanupFailed, businessSummary)
		attachReadyDiagnosticsSummary(summary, readyDiag)
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
		return summary
	}
	if err := s.runMixedControlStage(job, req); err != nil {
		jobrunner.AppendJobLog(job, "[ERR] control stage failed: "+err.Error())
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		summary := buildMixedSkeletonSummary(req)
		summary["completed_users"] = 0
		summary["failed_users"] = maxInt(1, req.Concurrency)
		summary["failure_top"] = []any{map[string]any{"stage": "login", "reason": err.Error(), "count": maxInt(1, req.Concurrency)}}
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
		return
	}
	contextPath = filepath.Join(job.OutputDir, "user_contexts.jsonl")
	if contexts, err := loadWireGuardClientContexts(contextPath, req.Concurrency); err == nil {
		controlOK = len(contexts)
		policyOK = len(contexts)
	} else {
		jobrunner.AppendJobLog(job, "[WARN] read control user contexts failed: "+err.Error())
		if reason := extractMixedControlFailure(filepath.Join(job.OutputDir, "control-loader.log")); reason != "" {
			jobrunner.AppendJobLog(job, "[ERR] control failure detail: "+reason)
		}
	}
	writeLiveSummary()
	if runtime.GOOS == "linux" && controlOK > 0 {
		readyDiag = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
		if created, err := s.runMixedWireGuardStage(job, req, contextPath, controlOK, readyDiag); err != nil {
			stage, reason := classifyReadyError(err)
			readyDiag.RecordFailure(stage, reason, ReadyFailureSample{Error: err.Error()})
			jobrunner.AppendJobLog(job, "[ERR] wireguard stage failed: "+err.Error())
		} else {
			tunnelOK = created
		}
	} else if runtime.GOOS != "linux" {
		readyDiag = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
		readyDiag.RecordFailure(ReadyStageAgent, ReadyReasonIPCommandMissing, ReadyFailureSample{Error: "non-linux agent"})
		jobrunner.AppendJobLog(job, "[WARN] skip wireguard namespace stage on non-linux agent")
	}
	writeLiveSummary()
	if boolFromAny(req.Business["enabled"]) && tunnelOK > 0 {
		if summary, done, failed, err := s.runMixedBusinessStage(job, req, contextPath, tunnelOK); err != nil {
			businessSummary = summary
			businessOK = done
			businessFailed = maxInt(1, failed)
			if detail := mixedBusinessFailureSampleDetail(summary); detail != "" {
				jobrunner.AppendJobLog(job, "[ERR] business failure sample: "+detail)
			}
			jobrunner.AppendJobLog(job, "[ERR] business stage failed: "+err.Error())
		} else {
			businessSummary = summary
			businessOK = done
			businessFailed = failed
		}
	} else if boolFromAny(req.Business["enabled"]) {
		jobrunner.AppendJobLog(job, "[WARN] skip business stage because no ready wireguard clients")
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		jobrunner.AppendJobLog(job, "[stop] stopping after business stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["app_list_poll"]) && tunnelOK > 0 {
		appListOK, appListFailed = runMixedAppListStage(job, req, contextPath, tunnelOK, nil)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		jobrunner.AppendJobLog(job, "[stop] stopping after app_list stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["refresh_token"]) && tunnelOK > 0 {
		refreshOK, refreshFailed = runMixedTokenRefreshOnce(job, req, contextPath, tunnelOK)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		jobrunner.AppendJobLog(job, "[stop] stopping after refresh stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["logout"]) && tunnelOK > 0 {
		logoutOK, logoutFailed = runMixedLogoutStage(job, req, contextPath, tunnelOK)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		jobrunner.AppendJobLog(job, "[stop] stopping after logout stage")
		goto finishStages
	}
	cleanupOK, cleanupFailed = runMixedCleanupStage(job, req, tunnelOK, businessFailed+refreshFailed+logoutFailed)
	writeLiveSummary()
finishStages:
	stages := []string{"login", "policy", "tunnel_ready"}
	if boolFromAny(req.Business["enabled"]) {
		stages = append(stages, "business")
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		stages = append(stages, "refresh")
	}
	if boolFromAny(req.Journey["app_list_poll"]) {
		stages = append(stages, "app_list")
	}
	if boolFromAny(req.Journey["logout"]) {
		stages = append(stages, "logout")
	}
	stages = append(stages, "cleanup")
	for _, stage := range stages {
		jobrunner.AppendJobLog(job, fmt.Sprintf("stage %s completed", stage))
	}
	plannedDuration := secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	if plannedDuration > 0 && !boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) {
		remaining := time.Duration(plannedDuration)*time.Second - time.Since(started)
		if remaining > 0 {
			jobrunner.AppendJobLog(job, fmt.Sprintf("hold mixed scenario until planned duration: remaining=%s", remaining.Round(time.Second)))
			sleepMixedStage(job, remaining)
		}
	}
	if mixedJobStopping(job) {
		job.Mu.Lock()
		job.Status = "stopped"
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}
	summary := writeLiveSummary()
	stageFailures := intFromAny(summary["failed_users"])
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	job.Mu.Lock()
	thresholdFailed := mapFromAny(summary["thresholds"])["pass"] == false
	if stageFailures > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("mixed scenario has %d stage failures", stageFailures)
	} else if thresholdFailed {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "mixed scenario thresholds failed"
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.FinishedAt = time.Now()
	job.LogLines = append(job.LogLines, "mixed scenario completed")
	job.Mu.Unlock()
}

type mixedScenarioPart struct {
	ID          string
	Name        string
	Mode        string
	Concurrency int
	CSVOffset   int
	Request     MixedStartRequest
}

func buildMixedScenarioParts(req MixedStartRequest) []mixedScenarioPart {
	real := mapFromAny(req.RealBusiness)
	if !boolFromAny(real["enabled"]) {
		return nil
	}
	if boolFromAny(real["__single_execution"]) {
		return nil
	}
	if stringFromAny(real["load_mode"]) == "staged" && !boolFromAny(real["__stage_execution"]) {
		return nil
	}
	scenarios := sliceFromAny(real["scenarios"])
	assignments := sliceFromAny(real["assignments"])
	if len(scenarios) == 0 || len(assignments) == 0 {
		return nil
	}
	enabledAssignments := make([]any, 0, len(assignments))
	for _, raw := range assignments {
		item := mapFromAny(raw)
		if item["enabled"] == false {
			continue
		}
		enabledAssignments = append(enabledAssignments, raw)
	}
	if len(enabledAssignments) == 0 {
		return nil
	}
	scenarioByID := map[string]map[string]any{}
	for _, raw := range scenarios {
		scenario := mapFromAny(raw)
		id := stringFromAny(scenario["id"])
		if id != "" {
			scenarioByID[id] = scenario
		}
	}
	parts := []mixedScenarioPart{}
	remaining := maxInt(1, req.Concurrency)
	totalWeight := 0
	for _, raw := range enabledAssignments {
		item := mapFromAny(raw)
		if intFromAny(item["concurrency"]) <= 0 {
			totalWeight += intFromAny(item["weight"])
		}
	}
	for index, raw := range enabledAssignments {
		item := mapFromAny(raw)
		id := stringFromAny(item["scenario_id"])
		scenario := scenarioByID[id]
		if len(scenario) == 0 {
			continue
		}
		partConcurrency := intFromAny(item["concurrency"])
		if partConcurrency <= 0 && totalWeight > 0 {
			if index == len(enabledAssignments)-1 {
				partConcurrency = remaining
			} else {
				partConcurrency = maxInt(1, int(math.Round(float64(req.Concurrency)*float64(intFromAny(item["weight"]))/float64(totalWeight))))
			}
		}
		if partConcurrency <= 0 {
			continue
		}
		if partConcurrency > remaining && remaining > 0 {
			partConcurrency = remaining
		}
		partReq := req
		csvOffset := req.Concurrency - remaining
		partReq.Concurrency = partConcurrency
		partReq.Journey = cloneAnyMap(req.Journey)
		partReq.Business = cloneAnyMap(req.Business)
		partReq.WireGuard = cloneAnyMap(req.WireGuard)
		partReq.Control = cloneAnyMap(req.Control)
		partReq.Thresholds = cloneAnyMap(req.Thresholds)
		applyRealBusinessScenarioToMixedRequest(&partReq, scenario)
		partReq.RealBusiness = singleScenarioRealBusiness(req.RealBusiness, scenario, partConcurrency)
		if prefix := stringFromAny(partReq.WireGuard["namespace_prefix"]); prefix != "" {
			partReq.WireGuard["namespace_prefix"] = fmt.Sprintf("%s-%s", prefix, safeNameFragment(id))
		}
		parts = append(parts, mixedScenarioPart{
			ID:          id,
			Name:        firstNonEmptyString(stringFromAny(scenario["name"]), id),
			Mode:        firstNonEmptyString(stringFromAny(scenario["mode"]), "transactional"),
			Concurrency: partConcurrency,
			CSVOffset:   csvOffset,
			Request:     partReq,
		})
		remaining -= partConcurrency
		if remaining <= 0 {
			break
		}
	}
	return parts
}

func singleScenarioRealBusiness(raw map[string]any, scenario map[string]any, concurrency int) map[string]any {
	real := cloneAnyMap(raw)
	id := stringFromAny(scenario["id"])
	real["scenarios"] = []any{scenario}
	real["assignments"] = []any{map[string]any{
		"scenario_id": id,
		"concurrency": maxInt(1, concurrency),
		"weight":      100,
	}}
	return real
}

func applyRealBusinessScenarioToMixedRequest(req *MixedStartRequest, scenario map[string]any) {
	steps := realBusinessScenarioActions(scenario)
	hasBusiness := false
	hasLogout := false
	hasRefresh := false
	hasAppList := false
	businessDuration := ""
	businessScenarioIDs := []string{}
	for _, raw := range steps {
		step := normalizeFlowAction(raw)
		action := stringFromAny(step["action"])
		config := mapFromAny(step["config"])
		schedule := mapFromAny(step["schedule"])
		switch action {
		case "business_access":
			hasBusiness = true
			if intFromAny(config["durationSec"]) > 0 {
				businessDuration = fmt.Sprintf("%ds", intFromAny(config["durationSec"]))
			}
			for _, id := range sliceFromAny(config["businessScenarioIds"]) {
				if s := stringFromAny(id); s != "" {
					businessScenarioIDs = append(businessScenarioIDs, s)
				}
			}
		case "logout":
			hasLogout = true
		case "refresh_token":
			hasRefresh = true
			if interval := firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])); interval > 0 {
				req.Journey["refresh_token_interval"] = fmt.Sprintf("%ds", interval)
			}
		case "app_list":
			hasAppList = true
			if interval := firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])); interval > 0 {
				req.Journey["app_list_poll_interval"] = fmt.Sprintf("%ds", interval)
			}
		}
	}
	if hasBusiness {
		req.Journey["type"] = "login_business"
		if hasLogout {
			req.Journey["type"] = "login_business_logout"
		}
	} else {
		req.Journey["type"] = "login_tunnel"
	}
	req.Business["enabled"] = hasBusiness
	if businessDuration != "" {
		req.Business["duration"] = businessDuration
	}
	if len(businessScenarioIDs) > 0 {
		req.Business["selected_scenario_ids"] = businessScenarioIDs
	}
	req.Journey["logout"] = hasLogout
	req.Journey["refresh_token"] = hasRefresh
	req.Journey["app_list_poll"] = hasAppList
}

// realBusinessScenarioActions makes the flow tree the source of configuration
// when it exists. The traversal intentionally includes all conditional and
// random branches so referenced assets and scheduler defaults are available
// before a virtual user picks its path.
func realBusinessScenarioActions(scenario map[string]any) []map[string]any {
	root, hasFlow, err := flow.FromScenario(scenario)
	if hasFlow && err == nil {
		out := []map[string]any{}
		var visit func(flow.Node)
		visit = func(node flow.Node) {
			if !node.Enabled {
				return
			}
			if node.Kind == flow.KindAction && len(node.Action) > 0 {
				out = append(out, cloneAnyMap(node.Action))
			}
			for _, child := range node.Children {
				visit(child)
			}
			for _, child := range node.ElseChildren {
				visit(child)
			}
			for _, branch := range node.Branches {
				for _, child := range branch.Children {
					visit(child)
				}
			}
		}
		visit(root)
		return out
	}
	steps := []map[string]any{}
	for _, raw := range sliceFromAny(scenario["steps"]) {
		steps = append(steps, mapFromAny(raw))
	}
	return steps
}

type mixedScenarioStage struct {
	ID          string
	Name        string
	DurationSec int
	Concurrency int
	Request     MixedStartRequest
	Parts       []mixedScenarioPart
}

func buildMixedScenarioStages(req MixedStartRequest) []mixedScenarioStage {
	real := mapFromAny(req.RealBusiness)
	if !boolFromAny(real["enabled"]) || boolFromAny(real["__single_execution"]) || boolFromAny(real["__stage_execution"]) {
		return nil
	}
	if stringFromAny(real["load_mode"]) != "staged" {
		return nil
	}
	stages := sliceFromAny(real["stages"])
	if len(stages) == 0 {
		return nil
	}
	out := []mixedScenarioStage{}
	for index, raw := range stages {
		stage := mapFromAny(raw)
		duration := intFromAny(stage["duration_sec"])
		if duration <= 0 {
			duration = intFromAny(stage["durationSec"])
		}
		if duration <= 0 {
			duration = 1
		}
		concurrency := intFromAny(stage["concurrency"])
		if concurrency <= 0 {
			concurrency = req.Concurrency
		}
		if concurrency <= 0 {
			concurrency = 1
		}
		stageReq := cloneMixedStartRequest(req)
		stageReq.Duration = fmt.Sprintf("%ds", duration)
		stageReq.RampUp = "0s"
		stageReq.Concurrency = concurrency
		stageReq.CSVContent = sliceCSVRows(req.CSVContent, 0, concurrency)
		stageReal := cloneAnyMap(stageReq.RealBusiness)
		stageReal["__stage_execution"] = true
		stageReal["current_stage"] = map[string]any{
			"id":           firstNonEmptyString(stringFromAny(stage["id"]), fmt.Sprintf("stage-%d", index+1)),
			"name":         firstNonEmptyString(stringFromAny(stage["name"]), fmt.Sprintf("阶段%d", index+1)),
			"duration_sec": duration,
			"concurrency":  concurrency,
		}
		if assignments := sliceFromAny(stage["assignments"]); len(assignments) > 0 {
			stageReal["assignments"] = assignments
		}
		stageReq.RealBusiness = stageReal
		parts := buildMixedScenarioParts(stageReq)
		if len(parts) == 0 {
			continue
		}
		out = append(out, mixedScenarioStage{
			ID:          firstNonEmptyString(stringFromAny(stage["id"]), fmt.Sprintf("stage-%d", index+1)),
			Name:        firstNonEmptyString(stringFromAny(stage["name"]), fmt.Sprintf("阶段%d", index+1)),
			DurationSec: duration,
			Concurrency: concurrency,
			Request:     stageReq,
			Parts:       parts,
		})
	}
	return out
}

func (s *Server) runMixedScenarioStages(job *jobrunner.Job, req MixedStartRequest, stages []mixedScenarioStage) {
	started := time.Now()
	jobrunner.AppendJobLog(job, fmt.Sprintf("real business staged scheduler started: stages=%d", len(stages)))
	stageSummaries := []map[string]any{}
	writeMergedSummary := func(final bool) map[string]any {
		summary := mergeMixedScenarioStageSummaries(req, started, stageSummaries)
		if final {
			writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		} else {
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		}
		return summary
	}
	writeMergedSummary(false)
	for index, stage := range stages {
		if mixedJobStopping(job) {
			break
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("stage %d/%d started: %s concurrency=%d duration=%ds", index+1, len(stages), stage.Name, stage.Concurrency, stage.DurationSec))
		stageJob := &jobrunner.Job{
			ID:        fmt.Sprintf("%s-stage-%02d-%s", job.ID, index+1, safeNameFragment(stage.ID)),
			Status:    "running",
			OutputDir: filepath.Join(job.OutputDir, fmt.Sprintf("stage-%02d-%s", index+1, safeNameFragment(stage.ID))),
			StartedAt: time.Now(),
			Command:   fmt.Sprintf("mixed stage %s concurrency=%d duration=%ds", stage.Name, stage.Concurrency, stage.DurationSec),
			LogLines:  []string{},
			Kind:      "mixed_journey_stage",
			LogMode:   job.LogMode,
		}
		_ = os.MkdirAll(stageJob.OutputDir, 0o755)
		s.runMixedScenarioParts(stageJob, stage.Request, stage.Parts)
		summary := readSummaryMap(filepath.Join(stageJob.OutputDir, "summary.json"))
		if len(summary) == 0 {
			summary = buildMixedSkeletonSummary(stage.Request)
			summary["failed_users"] = maxInt(1, stage.Concurrency)
		}
		summary["load_stage_id"] = stage.ID
		summary["load_stage_name"] = stage.Name
		summary["load_stage_index"] = index + 1
		summary["load_stage_duration_sec"] = stage.DurationSec
		summary["load_stage_concurrency"] = stage.Concurrency
		stageSummaries = append(stageSummaries, summary)
		jobrunner.AppendJobLog(job, fmt.Sprintf("stage %d/%d completed: %s status=%s", index+1, len(stages), stage.Name, stageJob.Status))
		for _, line := range importantMixedChildLogTail(stageJob, 8) {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[stage %s] %s", stage.Name, line))
		}
		writeMergedSummary(false)
	}
	summary := writeMergedSummary(true)
	failed := intFromAny(summary["failed_users"])
	stopping := mixedJobStopping(job)
	job.Mu.Lock()
	if stopping {
		job.Status = "stopped"
		job.FinishedAt = time.Now()
	} else if failed > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business staged scenario has %d failed users", failed)
		job.FinishedAt = time.Now()
	} else if mapFromAny(summary["thresholds"])["pass"] == false {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "real business staged thresholds failed"
		job.FinishedAt = time.Now()
	} else {
		job.Status = "done"
		job.ExitCode = 0
		job.FinishedAt = time.Now()
	}
	job.Mu.Unlock()
}

func mergeMixedScenarioStageSummaries(req MixedStartRequest, started time.Time, summaries []map[string]any) map[string]any {
	merged := mergeMixedScenarioPartSummaries(req, started, summaries)
	loadStages := []any{}
	peak := 0
	planned := 0
	for _, summary := range summaries {
		concurrency := intFromAny(summary["load_stage_concurrency"])
		if concurrency > peak {
			peak = concurrency
		}
		planned += intFromAny(summary["load_stage_duration_sec"])
		loadStages = append(loadStages, map[string]any{
			"id":              summary["load_stage_id"],
			"name":            summary["load_stage_name"],
			"index":           summary["load_stage_index"],
			"duration_sec":    summary["load_stage_duration_sec"],
			"concurrency":     summary["load_stage_concurrency"],
			"total_users":     summary["total_users"],
			"completed_users": summary["completed_users"],
			"failed_users":    summary["failed_users"],
			"peak_online":     summary["peak_online_users"],
			"peak_ready":      summary["peak_ready_clients"],
			"stages":          summary["stages"],
			"business":        summary["business"],
			"failure_top":     summary["failure_top"],
		})
	}
	if peak <= 0 {
		peak = maxInt(1, req.Concurrency)
	}
	if planned <= 0 {
		planned = secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	}
	merged["kind"] = "mixed_journey_staged"
	merged["load_mode"] = "staged"
	merged["load_stages"] = loadStages
	merged["configured_concurrency"] = peak
	merged["planned_duration_sec"] = planned
	merged["elapsed_sec"] = time.Since(started).Seconds()
	merged["implementation"] = "real_business_staged_v1"
	merged["real_business"] = req.RealBusiness
	merged["thresholds"] = evaluateMixedThresholds(merged, req)
	return merged
}

func (s *Server) runMixedScenarioParts(job *jobrunner.Job, req MixedStartRequest, parts []mixedScenarioPart) {
	started := time.Now()
	plannedDuration := secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	if plannedDuration <= 0 {
		plannedDuration = 60
	}
	deadline := time.Time{}
	if plannedDuration > 0 {
		deadline = started.Add(time.Duration(plannedDuration) * time.Second)
	}
	workers := buildMixedScenarioWorkers(req, parts)
	jobrunner.AppendJobLog(job, fmt.Sprintf("real business scenario scheduler started: scenarios=%d workers=%d planned_duration=%ds", len(parts), len(workers), plannedDuration))
	summaries := []map[string]any{}
	var summariesMu sync.Mutex
	var summaryWriteMu sync.Mutex
	journeyAttempts := 0
	maxWorkerIterations := 0
	var activeWorkers int64
	writeMergedSummary := func(final bool) map[string]any {
		summaryWriteMu.Lock()
		defer summaryWriteMu.Unlock()
		summariesMu.Lock()
		copied := append([]map[string]any(nil), summaries...)
		attempts := journeyAttempts
		maxIterations := maxWorkerIterations
		summariesMu.Unlock()
		summary := mergeMixedScenarioPartSummaries(req, started, copied)
		summary["configured_concurrency"] = maxInt(1, req.Concurrency)
		summary["worker_count"] = len(workers)
		summary["active_workers"] = int(atomic.LoadInt64(&activeWorkers))
		summary["journey_attempts"] = attempts
		summary["journey_rounds"] = maxIterations
		summary["planned_duration_sec"] = plannedDuration
		if !deadline.IsZero() {
			remaining := int64(time.Until(deadline).Seconds())
			if remaining < 0 {
				remaining = 0
			}
			summary["remaining_sec"] = remaining
		}
		if final {
			writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		} else {
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		}
		return summary
	}
	writeMergedSummary(false)
	// 运行态摘要按照 GUI 的全局日志拉取频率刷新，避免为观测额外高频采集日志。
	liveSummaryInterval := time.Duration(maxInt(1, minInt(60, req.LiveSummaryIntervalSec))) * time.Second
	stopLiveSummary := make(chan struct{})
	liveSummaryStopped := make(chan struct{})
	go func() {
		defer close(liveSummaryStopped)
		ticker := time.NewTicker(liveSummaryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				writeMergedSummary(false)
			case <-stopLiveSummary:
				return
			}
		}
	}()
	defer func() {
		close(stopLiveSummary)
		<-liveSummaryStopped
	}()
	var wg sync.WaitGroup
	for _, worker := range workers {
		worker := worker
		wg.Add(1)
		go func() {
			defer wg.Done()
			if worker.StartDelay > 0 {
				sleepMixedStage(job, worker.StartDelay)
			}
			iteration := 0
			lastIterationDuration := time.Duration(0)
			for {
				if mixedJobStopping(job) {
					return
				}
				if !deadline.IsZero() && !time.Now().Before(deadline) {
					return
				}
				if !shouldStartMixedWorkerIteration(job, worker, iteration, deadline, lastIterationDuration) {
					return
				}
				iteration++
				atomic.AddInt64(&activeWorkers, 1)
				writeMergedSummary(false)
				partJob, summary := s.runMixedScenarioWorkerIteration(job, worker, iteration, deadline)
				atomic.AddInt64(&activeWorkers, -1)
				if !partJob.StartedAt.IsZero() {
					finished := partJob.FinishedAt
					if finished.IsZero() {
						finished = time.Now()
					}
					lastIterationDuration = finished.Sub(partJob.StartedAt)
				}
				summariesMu.Lock()
				summaries = append(summaries, summary)
				journeyAttempts++
				if iteration > maxWorkerIterations {
					maxWorkerIterations = iteration
				}
				summariesMu.Unlock()
				writeMergedSummary(false)
				jobrunner.AppendJobLog(job, fmt.Sprintf("worker %03d scenario completed: %s iteration=%d status=%s", worker.WorkerIndex, worker.Part.Name, iteration, partJob.Status))
				for _, line := range importantMixedChildLogTail(partJob, 6) {
					jobrunner.AppendJobLog(job, fmt.Sprintf("[worker %03d][%s] %s", worker.WorkerIndex, worker.Part.Name, line))
				}
				if mixedScenarioPartLongLived(worker.Part) {
					return
				}
				if !sleepMixedWorkerPacing(job, worker.Part.Request, partJob.StartedAt, deadline) {
					return
				}
			}
		}()
	}
	wg.Wait()
	summary := writeMergedSummary(true)
	failed := intFromAny(summary["failed_users"])
	stopping := mixedJobStopping(job)
	job.Mu.Lock()
	if stopping {
		job.Status = "stopped"
		job.FinishedAt = time.Now()
	} else if failed > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business scenario has %d failed users", failed)
		job.FinishedAt = time.Now()
	} else {
		job.Status = "done"
		job.ExitCode = 0
		job.FinishedAt = time.Now()
	}
	job.Mu.Unlock()
}

func mixedScenarioPartLongLived(part mixedScenarioPart) bool {
	mode := strings.ToLower(strings.TrimSpace(part.Mode))
	return mode == "long_lived" || mode == "hybrid"
}

func shouldStartMixedWorkerIteration(job *jobrunner.Job, worker mixedScenarioWorker, completedIterations int, deadline time.Time, lastDuration time.Duration) bool {
	if deadline.IsZero() {
		return true
	}
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return false
	}
	if completedIterations <= 0 {
		return true
	}
	budget := lastDuration + 2*time.Second
	if budget < 5*time.Second {
		budget = 5 * time.Second
	}
	if remaining < budget {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] worker %03d stop starting new scenario: remaining=%s estimated_next=%s", worker.WorkerIndex, remaining.Round(time.Second), budget.Round(time.Second)))
		return false
	}
	return true
}

func realBusinessSelectedScenarioMeta(req MixedStartRequest) ([]string, []string) {
	real := mapFromAny(req.RealBusiness)
	scenarios := sliceFromAny(real["scenarios"])
	assignments := sliceFromAny(real["assignments"])
	scenarioNames := map[string]string{}
	for _, raw := range scenarios {
		scenario := mapFromAny(raw)
		id := stringFromAny(scenario["id"])
		if id == "" {
			continue
		}
		scenarioNames[id] = firstNonEmptyString(stringFromAny(scenario["name"]), id)
	}
	ids := []string{}
	names := []string{}
	seen := map[string]bool{}
	for _, raw := range assignments {
		item := mapFromAny(raw)
		if item["enabled"] == false {
			continue
		}
		id := stringFromAny(item["scenario_id"])
		if id == "" || seen[id] {
			continue
		}
		if intFromAny(item["concurrency"]) <= 0 && intFromAny(item["weight"]) <= 0 {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
		names = append(names, scenarioNames[id])
	}
	if len(ids) == 0 {
		for _, raw := range scenarios {
			scenario := mapFromAny(raw)
			if !boolFromAny(scenario["enabled"]) {
				continue
			}
			id := stringFromAny(scenario["id"])
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			ids = append(ids, id)
			names = append(names, firstNonEmptyString(stringFromAny(scenario["name"]), id))
		}
	}
	return ids, names
}

type mixedScenarioWorker struct {
	WorkerIndex int
	WorkerCount int
	CSVOffset   int
	Part        mixedScenarioPart
	StartDelay  time.Duration
}

func shortWireGuardNamespacePrefix(prefix string, workerIndex int) string {
	suffix := fmt.Sprintf("-u%03d", workerIndex)
	baseMax := 28 - len(suffix)
	if baseMax < 1 {
		baseMax = 1
	}
	base := sanitizeLinuxNameLimit(prefix, "sdp-client", baseMax)
	return base + suffix
}

func shortWireGuardInterfacePrefix(prefix string) string {
	prefix = strings.TrimSpace(prefix)
	if len(prefix) <= 12 {
		return prefix
	}
	return prefix[:12]
}

func mixedIterationWireGuardRequest(req MixedStartRequest, workerIndex int, iteration int) MixedStartRequest {
	out := cloneMixedStartRequest(req)
	out.WireGuard = cloneAnyMap(req.WireGuard)
	if prefix := stringFromAny(out.WireGuard["namespace_prefix"]); prefix != "" {
		suffix := fmt.Sprintf("-w%03d-i%03d", workerIndex, iteration)
		baseMax := 32 - len(suffix)
		if baseMax < 1 {
			baseMax = 1
		}
		out.WireGuard["namespace_prefix"] = sanitizeLinuxNameLimit(prefix, "sdp-client", baseMax) + suffix
	}
	if stringFromAny(out.WireGuard["interface_prefix"]) != "" {
		out.WireGuard["interface_prefix"] = fmt.Sprintf("wg%03di%03d", workerIndex%1000, iteration%1000)
	}
	return out
}

func buildMixedScenarioWorkers(req MixedStartRequest, parts []mixedScenarioPart) []mixedScenarioWorker {
	total := 0
	for _, part := range parts {
		total += maxInt(0, part.Concurrency)
	}
	if total <= 0 {
		total = maxInt(1, req.Concurrency)
	}
	ramp := time.Duration(secondsFromAny(req.RampUp)) * time.Second
	workers := make([]mixedScenarioWorker, 0, total)
	workerIndex := 0
	for _, part := range parts {
		for i := 0; i < part.Concurrency; i++ {
			workerIndex++
			workerPart := part
			workerPart.Concurrency = 1
			workerPart.Request = cloneMixedStartRequest(part.Request)
			workerPart.Request.Concurrency = 1
			workerPart.Request.RealBusiness = singleScenarioRealBusiness(workerPart.Request.RealBusiness, firstScenarioFromRealBusiness(workerPart.Request.RealBusiness), 1)
			workerPart.Request.RealBusiness["__single_execution"] = true
			workerPart.Request.Business["concurrency"] = 1
			if prefix := stringFromAny(workerPart.Request.WireGuard["namespace_prefix"]); prefix != "" {
				workerPart.Request.WireGuard["namespace_prefix"] = shortWireGuardNamespacePrefix(prefix, workerIndex)
			}
			if prefix := stringFromAny(workerPart.Request.WireGuard["interface_prefix"]); prefix != "" {
				workerPart.Request.WireGuard["interface_prefix"] = shortWireGuardInterfacePrefix(fmt.Sprintf("%s-u%03d", prefix, workerIndex))
			}
			delay := time.Duration(0)
			if ramp > 0 && total > 1 {
				delay = time.Duration(float64(ramp) * float64(workerIndex-1) / float64(total))
			}
			workers = append(workers, mixedScenarioWorker{
				WorkerIndex: workerIndex,
				WorkerCount: total,
				CSVOffset:   part.CSVOffset + i,
				Part:        workerPart,
				StartDelay:  delay,
			})
		}
	}
	return workers
}

func (s *Server) runMixedScenarioWorkerIteration(parent *jobrunner.Job, worker mixedScenarioWorker, iteration int, deadline time.Time) (*jobrunner.Job, map[string]any) {
	part := worker.Part
	part.Request.CSVContent = mixedWorkerIterationCSVContent(part.Request.CSVContent, worker.CSVOffset, worker.WorkerCount, iteration)
	part.Request = mixedIterationWireGuardRequest(part.Request, worker.WorkerIndex, iteration)
	part.Request.RealBusiness = cloneAnyMap(part.Request.RealBusiness)
	part.Request.RealBusiness["__journey_mode"] = firstNonEmptyString(worker.Part.Mode, "transactional")
	part.Request.RealBusiness["__worker_index"] = worker.WorkerIndex
	part.Request.RealBusiness["__iteration"] = iteration
	part.Request.RealBusiness["__virtual_user_id"] = fmt.Sprintf("vu-%03d-i%03d", worker.WorkerIndex, iteration)
	if !deadline.IsZero() {
		part.Request.RealBusiness["__deadline_unix"] = deadline.Unix()
	}
	outputDir := filepath.Join(parent.OutputDir, fmt.Sprintf("worker-%03d", worker.WorkerIndex), fmt.Sprintf("iteration-%03d", iteration))
	partJob := &jobrunner.Job{
		ID:        fmt.Sprintf("%s-w%03d-i%03d-%s", parent.ID, worker.WorkerIndex, iteration, safeNameFragment(part.ID)),
		Status:    "running",
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   fmt.Sprintf("mixed user scenario worker=%d iteration=%d scenario=%s", worker.WorkerIndex, iteration, part.Name),
		LogLines:  []string{},
		Kind:      "mixed_journey_part",
		LogMode:   parent.LogMode,
	}
	_ = os.MkdirAll(partJob.OutputDir, 0o755)
	jobrunner.AppendJobLog(parent, fmt.Sprintf("worker %03d scenario started: scenario=%s iteration=%d", worker.WorkerIndex, part.Name, iteration))
	stopPropagated := make(chan struct{})
	go propagateMixedStop(parent, partJob, stopPropagated)
	done := make(chan struct{})
	go func() {
		s.runMixedJourneySingle(partJob, part.Request)
		close(done)
	}()
	if deadline.IsZero() {
		<-done
	} else {
		remaining := time.Until(deadline)
		grace := time.Duration(maxInt(30, secondsFromAny(part.Request.Timeout)+secondsFromAny(part.Request.Business["action_duration"])+secondsFromAny(part.Request.WireGuard["ready_timeout"]))) * time.Second
		if remaining <= 0 {
			select {
			case <-done:
			case <-time.After(grace):
				jobrunner.StopJobProcessTree(partJob, "real business planned duration grace elapsed")
			}
		} else {
			select {
			case <-done:
			case <-time.After(remaining):
				jobrunner.AppendJobLog(parent, fmt.Sprintf("[INFO] worker %03d reached planned duration; waiting up to %s for current scenario to finish", worker.WorkerIndex, grace.Round(time.Second)))
				select {
				case <-done:
				case <-time.After(grace):
					jobrunner.StopJobProcessTree(partJob, "real business planned duration grace elapsed")
					select {
					case <-done:
					case <-time.After(15 * time.Second):
						jobrunner.AppendJobLog(parent, fmt.Sprintf("[WARN] worker %03d did not stop within 15s after grace elapsed", worker.WorkerIndex))
					}
				}
			}
		}
	}
	close(stopPropagated)
	partJob.Mu.Lock()
	partChildren := append([]*exec.Cmd(nil), partJob.Children...)
	partStatus := partJob.Status
	partJob.Mu.Unlock()
	if len(partChildren) > 0 {
		parent.Mu.Lock()
		parent.Children = append(parent.Children, partChildren...)
		parent.Mu.Unlock()
	}
	summary := readSummaryMap(filepath.Join(partJob.OutputDir, "summary.json"))
	if len(summary) == 0 {
		summary = buildMixedSkeletonSummary(part.Request)
		summary["failed_users"] = 1
	}
	if reason := extractMixedControlFailure(filepath.Join(partJob.OutputDir, "control-loader.log")); reason != "" {
		summary["control_failure"] = reason
		if intFromAny(summary["failed_users"]) > 0 {
			summary["failure_top"] = []any{map[string]any{"stage": "login", "reason": reason, "count": maxInt(1, intFromAny(summary["failed_users"]))}}
		}
	}
	summary["scenario_id"] = part.ID
	summary["scenario_name"] = part.Name
	summary["worker_index"] = worker.WorkerIndex
	summary["iteration"] = iteration
	summary["part_status"] = partStatus
	summary["output_dir"] = partJob.OutputDir
	return partJob, summary
}

func sleepMixedWorkerPacing(job *jobrunner.Job, req MixedStartRequest, started time.Time, deadline time.Time) bool {
	_ = req
	// 事务型场景允许补充用户，但每个虚拟用户至少间隔一秒启动下一轮，避免空转把场景次数冲到数亿。
	const minScenarioInterval = time.Second
	for remaining := minScenarioInterval - time.Since(started); remaining > 0; remaining = minScenarioInterval - time.Since(started) {
		if mixedJobStopping(job) || (!deadline.IsZero() && !time.Now().Before(deadline)) {
			return false
		}
		wait := remaining
		if wait > 100*time.Millisecond {
			wait = 100 * time.Millisecond
		}
		time.Sleep(wait)
	}
	return !mixedJobStopping(job) && (deadline.IsZero() || time.Now().Before(deadline))
}

func importantMixedChildLogTail(job *jobrunner.Job, limit int) []string {
	if limit <= 0 {
		return nil
	}
	job.Mu.Lock()
	lines := append([]string(nil), job.LogLines...)
	job.Mu.Unlock()
	out := []string{}
	for i := len(lines) - 1; i >= 0 && len(out) < limit; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if strings.Contains(line, "[ERR]") || strings.Contains(line, "[WARN]") || strings.Contains(line, "failed") {
			out = append(out, line)
		}
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

func firstScenarioFromRealBusiness(real map[string]any) map[string]any {
	scenarios := sliceFromAny(real["scenarios"])
	if len(scenarios) == 0 {
		return map[string]any{"id": "default", "name": "真实业务场景"}
	}
	return mapFromAny(scenarios[0])
}

func cloneMixedStartRequest(req MixedStartRequest) MixedStartRequest {
	req.Journey = cloneAnyMap(req.Journey)
	req.Control = cloneAnyMap(req.Control)
	req.WireGuard = cloneAnyMap(req.WireGuard)
	req.Business = cloneAnyMap(req.Business)
	req.Thresholds = cloneAnyMap(req.Thresholds)
	req.RealBusiness = cloneAnyMap(req.RealBusiness)
	return req
}

type mixedStepChainState struct {
	started          time.Time
	deadline         time.Time
	vars             map[string]bool
	virtualUser      *realBusinessVirtualUser
	stepResults      []any
	controlOK        int
	policyOK         int
	tunnelOK         int
	businessOK       int
	businessFailed   int
	appListOK        int
	appListFailed    int
	refreshOK        int
	refreshFailed    int
	logoutOK         int
	logoutFailed     int
	cleanupOK        int
	cleanupFailed    int
	businessSummary  map[string]any
	contextPath      string
	readyDiagnostics *readyDiagnostics
	controlReady     bool
	tunnelReady      bool
	failedUser       bool
}

type realBusinessVirtualUser struct {
	ID          string
	WorkerIndex int
	Iteration   int
	ScenarioID  string
	Scenario    string
	State       string
	Phase       string
	Action      string
	ActionName  string
	Reason      string
	StartedAt   time.Time
	UpdatedAt   time.Time
}

type realBusinessActionSchedulePlan struct {
	RunMode        string
	IntervalSec    int
	DurationSec    int
	WaitTimeoutSec int
	MaxTimes       int
	DelaySec       int
	StopWhen       string
}

func buildRealBusinessActionSchedulePlan(step map[string]any, req MixedStartRequest, fallbackDurationSec int) realBusinessActionSchedulePlan {
	schedule := mapFromAny(step["schedule"])
	config := mapFromAny(step["config"])
	runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), stringFromAny(step["runMode"]), "once")
	plan := realBusinessActionSchedulePlan{
		RunMode:        runMode,
		IntervalSec:    firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])),
		DurationSec:    firstPositiveInt(intFromAny(schedule["durationSec"]), intFromAny(schedule["duration_sec"]), intFromAny(config["durationSec"]), intFromAny(config["duration_sec"]), fallbackDurationSec),
		WaitTimeoutSec: firstPositiveInt(intFromAny(schedule["waitTimeoutSec"]), intFromAny(schedule["wait_timeout_sec"]), intFromAny(config["waitSec"]), intFromAny(config["wait_sec"]), intFromAny(req.WireGuard["ready_timeout"]), secondsFromAny(req.Timeout)),
		MaxTimes:       firstPositiveInt(intFromAny(schedule["maxTimes"]), intFromAny(schedule["max_times"]), intFromAny(config["maxTimes"]), intFromAny(config["max_times"])),
		DelaySec:       firstPositiveInt(intFromAny(schedule["delaySec"]), intFromAny(schedule["delay_sec"]), intFromAny(config["delaySec"]), intFromAny(config["delay_sec"])),
		StopWhen:       firstNonEmptyString(stringFromAny(schedule["stopWhen"]), stringFromAny(schedule["stop_when"]), "journey_end"),
	}
	if plan.IntervalSec <= 0 {
		switch stringFromAny(step["action"]) {
		case "refresh_token":
			plan.IntervalSec = firstPositiveInt(secondsFromAny(req.Journey["refresh_token_interval"]), 300)
		case "app_list":
			plan.IntervalSec = firstPositiveInt(secondsFromAny(req.Journey["app_list_poll_interval"]), 60)
		default:
			plan.IntervalSec = 1
		}
	}
	if plan.DurationSec <= 0 {
		plan.DurationSec = 1
	}
	if plan.WaitTimeoutSec <= 0 {
		plan.WaitTimeoutSec = 30
	}
	return plan
}

func firstPositiveInt(values ...int) int {
	for _, value := range values {
		if value > 0 {
			return value
		}
	}
	return 0
}

func newRealBusinessVirtualUser(req MixedStartRequest) *realBusinessVirtualUser {
	real := mapFromAny(req.RealBusiness)
	scenario := firstScenarioFromRealBusiness(real)
	workerIndex := intFromAny(real["__worker_index"])
	iteration := intFromAny(real["__iteration"])
	id := firstNonEmptyString(stringFromAny(real["__virtual_user_id"]), fmt.Sprintf("vu-%03d-i%03d", maxInt(1, workerIndex), maxInt(1, iteration)))
	now := time.Now()
	return &realBusinessVirtualUser{
		ID:          id,
		WorkerIndex: workerIndex,
		Iteration:   iteration,
		ScenarioID:  firstNonEmptyString(stringFromAny(scenario["id"]), stringFromAny(real["scenario_id"]), "default"),
		Scenario:    firstNonEmptyString(stringFromAny(scenario["name"]), stringFromAny(real["scenario_name"]), "真实业务场景"),
		State:       "pending",
		StartedAt:   now,
		UpdatedAt:   now,
	}
}

func (vu *realBusinessVirtualUser) transition(state, phase, action, actionName, reason string) {
	if vu == nil {
		return
	}
	vu.State = firstNonEmptyString(state, vu.State)
	vu.Phase = phase
	vu.Action = action
	vu.ActionName = actionName
	vu.Reason = reason
	vu.UpdatedAt = time.Now()
}

func (vu *realBusinessVirtualUser) snapshot() map[string]any {
	if vu == nil {
		return nil
	}
	return map[string]any{
		"id":            vu.ID,
		"worker_index":  vu.WorkerIndex,
		"iteration":     vu.Iteration,
		"scenario_id":   vu.ScenarioID,
		"scenario_name": vu.Scenario,
		"state":         vu.State,
		"phase":         vu.Phase,
		"action":        vu.Action,
		"action_name":   vu.ActionName,
		"reason":        vu.Reason,
		"started_at":    vu.StartedAt.Format(time.RFC3339),
		"updated_at":    vu.UpdatedAt.Format(time.RFC3339),
	}
}

func enabledRealBusinessSteps(req MixedStartRequest) []map[string]any {
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	steps := []map[string]any{}
	for _, raw := range sliceFromAny(scenario["steps"]) {
		step := mapFromAny(raw)
		if !boolFromAny(step["enabled"]) {
			continue
		}
		steps = append(steps, step)
	}
	return steps
}

func (s *Server) runMixedJourneyStepChain(job *jobrunner.Job, req MixedStartRequest) {
	state := &mixedStepChainState{
		started:     time.Now(),
		deadline:    realBusinessSingleJourneyDeadline(req),
		vars:        initialRealBusinessVars(),
		virtualUser: newRealBusinessVirtualUser(req),
		contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl"),
	}
	state.virtualUser.transition("initializing", "init", "", "", "")
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	root, hasFlow, flowErr := flow.FromScenario(scenario)
	if hasFlow {
		jobrunner.AppendJobLog(job, fmt.Sprintf("real business flow start root=%s", root.ID))
		if flowErr != nil {
			state.failedUser = true
			jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] real business flow validation failed: %v", flowErr))
		} else {
			flowCtx := context.Background()
			cancel := func() {}
			if !state.deadline.IsZero() {
				flowCtx, cancel = context.WithDeadline(flowCtx, state.deadline)
			}
			defer cancel()
			stepIndex := 0
			flowEvent := flow.Event{}
			executor := &flow.Executor{
				Stop: func() bool { return mixedJobStopping(job) },
				Condition: func(expression string) (bool, error) {
					return evaluateRealBusinessFlowCondition(state.vars, expression)
				},
				StopLoop: func(spec flow.Loop) bool {
					return (spec.StopWhen == "stage_end" || spec.StopWhen == "journey_end") && !state.deadline.IsZero() && !time.Now().Before(state.deadline)
				},
				OnAction: func(event flow.Event) { flowEvent = event },
				Action: func(_ context.Context, node flow.Node, iteration int) error {
					stepIndex++
					step := normalizeFlowAction(node.Action)
					step["id"] = node.ID
					step["flow_node_id"] = node.ID
					step["flow_node_kind"] = string(node.Kind)
					step["flow_iteration"] = iteration
					step["flow_path"] = flowEvent.Path
					step["flow_branch"] = flowEvent.BranchID
					if stringFromAny(step["name"]) == "" {
						step["name"] = node.Name
					}
					if !s.runMixedJourneyStep(job, req, state, step, stepIndex-1) && stringFromAny(step["failure_policy"]) == "stop_user" {
						return fmt.Errorf("flow action %q failed with stop_user", node.ID)
					}
					return nil
				},
			}
			if err := executor.Execute(flowCtx, root); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
				state.failedUser = true
				jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] real business flow failed: %v", err))
			}
		}
	} else {
		steps := enabledRealBusinessSteps(req)
		jobrunner.AppendJobLog(job, fmt.Sprintf("real business step chain start steps=%d", len(steps)))
		journeyMode := firstNonEmptyString(stringFromAny(mapFromAny(req.RealBusiness)["__journey_mode"]), stringFromAny(scenario["mode"]), "transactional")
		longLived := journeyMode == "long_lived" || journeyMode == "hybrid"
		executionSteps := steps
		cleanupSteps := []map[string]any{}
		if longLived {
			executionSteps = []map[string]any{}
			for _, step := range steps {
				if realBusinessStepIsCleanup(step) {
					cleanupSteps = append(cleanupSteps, step)
				} else {
					executionSteps = append(executionSteps, step)
				}
			}
		}
		for index, step := range executionSteps {
			if mixedJobStopping(job) {
				break
			}
			if longLived && realBusinessStepIsWindowAction(step) {
				continue
			}
			if !s.runMixedJourneyStep(job, req, state, step, index) && stringFromAny(step["failure_policy"]) == "stop_user" {
				break
			}
		}
		if longLived && !state.failedUser {
			state.virtualUser.transition("online", "online", "", "在线窗口", "")
			s.runMixedLongLivedOnlineWindow(job, req, state, executionSteps)
		}
		if longLived {
			state.virtualUser.transition("cleanup", "cleanup", "", "退出清理", "")
			for index, step := range cleanupSteps {
				if mixedJobStopping(job) {
					break
				}
				_ = s.runMixedJourneyStep(job, req, state, step, len(executionSteps)+index)
			}
		}
	}
	ensureMixedStepChainRelease(job, req, state)
	summary := buildMixedJourneySummary(req, state.started, state.controlOK, state.policyOK, state.tunnelOK, state.businessOK, state.businessFailed, state.appListOK, state.appListFailed, state.refreshOK, state.refreshFailed, state.logoutOK, state.logoutFailed, state.cleanupOK, state.cleanupFailed, state.businessSummary)
	if state.failedUser && intFromAny(summary["failed_users"]) == 0 {
		summary["failed_users"] = 1
	}
	if state.failedUser {
		state.virtualUser.transition("failed", state.virtualUser.Phase, state.virtualUser.Action, state.virtualUser.ActionName, state.virtualUser.Reason)
	} else if mixedJobStopping(job) {
		state.virtualUser.transition("cleanup", state.virtualUser.Phase, state.virtualUser.Action, state.virtualUser.ActionName, "任务停止")
	} else {
		state.virtualUser.transition("done", "done", "", "场景完成", "")
	}
	summary["step_results"] = state.stepResults
	if vu := state.virtualUser.snapshot(); len(vu) > 0 {
		summary["virtual_users"] = []any{vu}
	}
	attachReadyDiagnosticsSummary(summary, state.readyDiagnostics)
	enrichRealBusinessMetricModel(summary)
	summary["implementation"] = "real_business_step_chain_v1"
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	writeMixedJourneySnapshot(job.OutputDir, summary)
	writeMixedJourneyDebug(job.OutputDir, req, state)
	thresholdFailed := mapFromAny(summary["thresholds"])["pass"] == false
	stopping := mixedJobStopping(job)
	job.Mu.Lock()
	if stopping {
		job.Status = "stopped"
	} else if intFromAny(summary["failed_users"]) > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business step chain has %d failed users", intFromAny(summary["failed_users"]))
	} else if thresholdFailed {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "real business step chain thresholds failed"
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.FinishedAt = time.Now()
	job.Mu.Unlock()
	jobrunner.AppendJobLog(job, "real business step chain completed")
}

func evaluateRealBusinessFlowCondition(vars map[string]bool, expression string) (bool, error) {
	expression = strings.TrimSpace(expression)
	for _, operator := range []string{"!=", "=="} {
		if parts := strings.SplitN(expression, operator, 2); len(parts) == 2 {
			key := strings.TrimSpace(parts[0])
			if key == "" {
				return false, errors.New("condition variable is empty")
			}
			want := strings.EqualFold(strings.Trim(strings.TrimSpace(parts[1]), "\"'"), "true")
			matched := vars[key] == want
			if operator == "!=" {
				matched = !matched
			}
			return matched, nil
		}
	}
	if expression == "" {
		return false, errors.New("condition is empty")
	}
	return vars[expression], nil
}

func ensureMixedStepChainRelease(job *jobrunner.Job, req MixedStartRequest, state *mixedStepChainState) {
	if state == nil {
		return
	}
	logoutEnabled := true
	if raw, exists := req.Journey["logout"]; exists {
		logoutEnabled = boolFromAny(raw)
	}
	if logoutEnabled && state.logoutOK == 0 && state.logoutFailed == 0 && state.controlReady && state.controlOK > 0 {
		limit := state.controlOK
		if state.tunnelOK > 0 {
			limit = state.tunnelOK
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("release guard: best-effort logout clients=%d", limit))
		ok, failed := runMixedLogoutStage(job, req, state.contextPath, limit)
		state.logoutOK += ok
		state.logoutFailed += failed
	}
	if state.cleanupOK == 0 && state.cleanupFailed == 0 && state.tunnelOK > 0 && firstNonEmptyString(stringFromAny(req.Journey["cleanup_policy"]), "always") == "always" {
		state.cleanupOK, state.cleanupFailed = runMixedCleanupStage(job, req, state.tunnelOK, state.businessFailed+state.refreshFailed+state.logoutFailed)
	}
}

func realBusinessSingleJourneyDeadline(req MixedStartRequest) time.Time {
	real := mapFromAny(req.RealBusiness)
	if unix := int64(numberFromAny(real["__deadline_unix"])); unix > 0 {
		return time.Unix(unix, 0)
	}
	durationSec := secondsFromAny(req.Duration)
	if durationSec <= 0 {
		durationSec = intFromAny(real["planned_duration_sec"])
	}
	if durationSec <= 0 {
		return time.Time{}
	}
	return time.Now().Add(time.Duration(durationSec) * time.Second)
}

func realBusinessStepIsCleanup(step map[string]any) bool {
	action := stringFromAny(step["action"])
	phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	runMode := stringFromAny(step["run_mode"])
	return phase == "cleanup" || runMode == "on_exit" || action == "logout" || action == "cleanup_client"
}

func realBusinessStepIsWindowAction(step map[string]any) bool {
	action := stringFromAny(step["action"])
	phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), "once")
	return runMode == "interval" || runMode == "continuous" || phase == "online" || phase == "business" || action == "refresh_token" || action == "app_list" || action == "business_access"
}

func realBusinessVirtualUserStateForAction(action, phase string) string {
	switch {
	case action == "business_access" || phase == "business":
		return "business_running"
	case phase == "cleanup" || action == "logout" || action == "cleanup_client":
		return "cleanup"
	case phase == "online" || action == "refresh_token" || action == "app_list":
		return "online"
	default:
		return "initializing"
	}
}

func realBusinessVirtualUserStateAfterAction(action, phase string) string {
	switch action {
	case "create_client", "wait_ready":
		return "ready"
	case "business_access":
		return "online"
	case "logout", "cleanup_client":
		return "cleanup"
	}
	if phase == "online" || phase == "business" {
		return "online"
	}
	if phase == "cleanup" {
		return "cleanup"
	}
	return "initializing"
}

func (s *Server) runMixedLongLivedOnlineWindow(job *jobrunner.Job, req MixedStartRequest, state *mixedStepChainState, steps []map[string]any) {
	if state == nil || state.deadline.IsZero() || !time.Now().Before(state.deadline) {
		return
	}
	onlineSteps := []map[string]any{}
	businessSteps := []map[string]any{}
	for _, step := range steps {
		runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), "once")
		phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(stringFromAny(step["action"])))
		if runMode == "interval" || phase == "online" {
			onlineSteps = append(onlineSteps, step)
		}
		if runMode == "continuous" || phase == "business" {
			businessSteps = append(businessSteps, step)
		}
	}
	remaining := time.Until(state.deadline)
	if remaining <= 0 || (len(onlineSteps) == 0 && len(businessSteps) == 0) {
		return
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("long-lived online window start remaining=%s online_actions=%d business_actions=%d", remaining.Round(time.Second), len(onlineSteps), len(businessSteps)))
	if len(businessSteps) > 0 && state.tunnelReady {
		req.Business = cloneAnyMap(req.Business)
		req.Duration = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business["action_duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		for _, step := range businessSteps {
			if mixedJobStopping(job) || time.Now().After(state.deadline) {
				break
			}
			_ = s.runMixedJourneyStep(job, req, state, step, intFromAny(step["index"]))
		}
	} else {
		req.Duration = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business = cloneAnyMap(req.Business)
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		for _, step := range onlineSteps {
			if mixedJobStopping(job) || time.Now().After(state.deadline) {
				break
			}
			if stringFromAny(step["action"]) == "refresh_token" || stringFromAny(step["action"]) == "app_list" {
				_ = s.runMixedJourneyStep(job, req, state, step, intFromAny(step["index"]))
			}
		}
	}
	if time.Now().Before(state.deadline) {
		sleepMixedStage(job, time.Until(state.deadline))
	}
	jobrunner.AppendJobLog(job, "long-lived online window completed")
}

func (s *Server) runMixedJourneyStep(job *jobrunner.Job, req MixedStartRequest, state *mixedStepChainState, step map[string]any, index int) bool {
	action := stringFromAny(step["action"])
	stageName := realBusinessActionStage(action)
	if stageName == "" {
		stageName = action
	}
	phaseName := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	actionName := firstNonEmptyString(stringFromAny(step["name"]), action)
	if state != nil && state.virtualUser != nil {
		stateName := realBusinessVirtualUserStateForAction(action, phaseName)
		state.virtualUser.transition(stateName, phaseName, action, actionName, "")
	}
	missing := missingRealBusinessVars(state.vars, stringSliceFromAny(step["input_vars"]))
	if len(missing) > 0 {
		reason := "缺少输入变量: " + strings.Join(missing, ",")
		status := "failed"
		if state.failedUser {
			status = "skipped"
			reason = "上游动作失败，" + reason
		} else {
			state.failedUser = true
		}
		if state.virtualUser != nil {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
		state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, status, reason, missing))
		level := "[ERR]"
		verb := "blocked"
		if status == "skipped" {
			level = "[WARN]"
			verb = "skipped"
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("%s step %s %s: %s", level, firstNonEmptyString(stringFromAny(step["name"]), action), verb, reason))
		return false
	}
	if skip, reason := shouldSkipMixedJourneyStep(state, action); skip {
		if state.virtualUser != nil && state.failedUser {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
		state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, "skipped", reason, nil))
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] step %s skipped: %s", firstNonEmptyString(stringFromAny(step["name"]), action), reason))
		return false
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("step %d start: %s action=%s", index+1, firstNonEmptyString(stringFromAny(step["name"]), action), action))
	success := true
	reason := ""
	switch action {
	case "login", "access_policy", "device_report":
		success, reason = s.ensureMixedControlContext(job, req, state)
	case "create_client", "wait_ready":
		success, reason = s.ensureMixedTunnelReady(job, req, state, step)
	case "business_access":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，业务访问未执行"
			state.failedUser = true
			if state.controlOK > 0 && state.tunnelOK == 0 {
				state.tunnelOK = 0
			}
			break
		}
		plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Duration))
		if strings.EqualFold(plan.RunMode, "once") {
			plan.DurationSec = 1
			req.Business = cloneAnyMap(req.Business)
			req.Business["iterations"] = 1
		}
		req.Business = cloneAnyMap(req.Business)
		req.Business["action_duration"] = fmt.Sprintf("%ds", maxInt(1, plan.DurationSec))
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, plan.DurationSec))
		var summary map[string]any
		var done, failed int
		var err error
		summary, done, failed, err = s.runMixedBusinessStage(job, req, state.contextPath, state.tunnelOK)
		state.businessSummary = summary
		state.businessOK += done
		state.businessFailed += failed
		if err != nil {
			success = false
			reason = err.Error()
		}
	case "app_list":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，应用列表刷新未执行"
			state.failedUser = true
			break
		}
		ok, failed := runMixedAppListStage(job, req, state.contextPath, state.tunnelOK, step)
		state.appListOK += ok
		state.appListFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("应用列表刷新失败 %d 次", failed)
		}
	case "refresh_token":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，refreshToken 未执行"
			state.failedUser = true
			break
		}
		ok, failed := runMixedTokenRefreshStage(job, req, state.contextPath, state.tunnelOK, step)
		state.refreshOK += ok
		state.refreshFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("refreshToken 失败 %d 次", failed)
		}
	case "logout":
		if !state.controlReady {
			success = false
			reason = "控制层上下文未 Ready，登出未执行"
			state.failedUser = true
			break
		}
		limit := state.controlOK
		if state.tunnelOK > 0 {
			limit = state.tunnelOK
		}
		ok, failed := runMixedLogoutStage(job, req, state.contextPath, limit)
		state.logoutOK += ok
		state.logoutFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("登出失败 %d 次", failed)
		}
	case "cleanup_client":
		ok, failed := runMixedCleanupStage(job, req, state.tunnelOK, state.businessFailed+state.refreshFailed+state.logoutFailed)
		state.cleanupOK += ok
		state.cleanupFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("客户端清理失败 %d 次", failed)
		}
	case "wait":
		plan := buildRealBusinessActionSchedulePlan(step, req, 0)
		waitSec := plan.DelaySec
		if waitSec <= 0 {
			waitSec = intFromAny(mapFromAny(step["config"])["waitSec"])
		}
		if waitSec > 0 {
			sleepMixedStage(job, time.Duration(waitSec)*time.Second)
		}
	default:
		success = false
		reason = "不支持的真实业务动作: " + action
	}
	status := "success"
	if !success {
		status = "failed"
		state.failedUser = true
		if state.virtualUser != nil {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
	}
	if success {
		for _, name := range stringSliceFromAny(step["output_vars"]) {
			if name != "" {
				state.vars[name] = true
			}
		}
		for _, name := range realBusinessStageOutputVars(stageName) {
			state.vars[name] = true
		}
		if state.virtualUser != nil {
			nextState := realBusinessVirtualUserStateAfterAction(action, phaseName)
			state.virtualUser.transition(nextState, phaseName, action, actionName, "")
		}
	}
	state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, status, reason, nil))
	if success {
		sleepMixedStepAfterAction(job, step, action)
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("step %d done: %s status=%s", index+1, firstNonEmptyString(stringFromAny(step["name"]), action), status))
	return success
}

func sleepMixedStepAfterAction(job *jobrunner.Job, step map[string]any, action string) {
	if action == "wait" {
		return
	}
	config := mapFromAny(step["config"])
	seconds := intFromAny(config["waitSec"])
	if seconds <= 0 {
		seconds = intFromAny(config["thinkSec"])
	}
	if seconds <= 0 && action != "business_access" {
		seconds = intFromAny(config["durationSec"])
	}
	if seconds > 0 {
		jobrunner.AppendJobLog(job, fmt.Sprintf("step %s wait %ds", firstNonEmptyString(stringFromAny(step["name"]), action), seconds))
		sleepMixedStage(job, time.Duration(seconds)*time.Second)
	}
}

func shouldSkipMixedJourneyStep(state *mixedStepChainState, action string) (bool, string) {
	switch action {
	case "create_client", "wait_ready":
		if state.failedUser && !state.controlReady {
			return true, "控制层上下文未就绪，上游控制动作已失败"
		}
	case "business_access", "app_list", "refresh_token":
		if state.failedUser && !state.tunnelReady {
			return true, "客户端隧道未 Ready，上游动作已失败"
		}
	case "logout":
		if state.failedUser && !state.controlReady {
			return true, "控制层上下文未 Ready，上游控制动作已失败"
		}
	case "cleanup_client":
		if state.tunnelOK <= 0 {
			return true, "没有已创建客户端，清理动作跳过"
		}
	}
	return false, ""
}

func (s *Server) ensureMixedControlContext(job *jobrunner.Job, req MixedStartRequest, state *mixedStepChainState) (bool, string) {
	if state.controlReady {
		// 同一虚拟用户的控制上下文只生成一次，后续节点明确标记为复用，避免结果页误认为重复发送了控制请求。
		return true, "复用本虚拟用户已生成的登录/访问策略上下文，未重复发送控制层请求"
	}
	if err := s.runMixedControlStage(job, req); err != nil {
		state.failedUser = true
		return false, err.Error()
	}
	contexts, err := loadWireGuardClientContexts(state.contextPath, req.Concurrency)
	if err != nil {
		state.failedUser = true
		return false, err.Error()
	}
	state.controlOK = len(contexts)
	state.policyOK = len(contexts)
	state.controlReady = len(contexts) > 0
	if !state.controlReady {
		state.failedUser = true
		return false, "控制层未生成可用用户上下文"
	}
	for _, name := range realBusinessStageOutputVars("login") {
		state.vars[name] = true
	}
	for _, name := range realBusinessStageOutputVars("policy") {
		state.vars[name] = true
	}
	return true, ""
}

func (s *Server) ensureMixedTunnelReady(job *jobrunner.Job, req MixedStartRequest, state *mixedStepChainState, step map[string]any) (bool, string) {
	if state.readyDiagnostics == nil {
		state.readyDiagnostics = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
	}
	if state.tunnelReady {
		// namespace 与握手已就绪时仅复用已有隧道，保留执行回执以说明真实运行路径。
		return true, "复用已创建且握手就绪的客户端隧道，未重复创建 namespace"
	}
	if !state.controlReady {
		state.readyDiagnostics.RecordFailure(ReadyStageContext, ReadyReasonContextMissingVIP4, ReadyFailureSample{Error: "control context is not ready"})
		return false, "控制层上下文未就绪，无法创建客户端隧道"
	}
	if runtime.GOOS != "linux" {
		state.readyDiagnostics.RecordFailure(ReadyStageAgent, ReadyReasonIPCommandMissing, ReadyFailureSample{Error: "non-linux agent"})
		return false, "非 Linux Agent 不支持 WireGuard namespace 客户端"
	}
	if step != nil {
		plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Timeout))
		if plan.WaitTimeoutSec > 0 {
			req.WireGuard = cloneAnyMap(req.WireGuard)
			req.WireGuard["ready_timeout"] = fmt.Sprintf("%ds", plan.WaitTimeoutSec)
		}
	}
	created, err := s.runMixedWireGuardStage(job, req, state.contextPath, state.controlOK, state.readyDiagnostics)
	if err != nil {
		state.failedUser = true
		stage, reason := classifyReadyError(err)
		state.readyDiagnostics.RecordFailure(stage, reason, ReadyFailureSample{Error: err.Error()})
		return false, err.Error()
	}
	state.tunnelOK = created
	state.tunnelReady = created >= maxInt(1, state.controlOK)
	if !state.tunnelReady {
		state.failedUser = true
		return false, fmt.Sprintf("客户端隧道 handshake Ready 数不足: ready=%d expected=%d", created, maxInt(1, state.controlOK))
	}
	for _, name := range realBusinessStageOutputVars("tunnel_ready") {
		state.vars[name] = true
	}
	return true, ""
}

func attachReadyDiagnosticsSummary(summary map[string]any, d *readyDiagnostics) {
	if summary == nil || d == nil {
		return
	}
	summary["ready_diagnostics"] = d.Summary()
	observation := cloneAnyMap(mapFromAny(summary["observation"]))
	observation["mode"] = d.mode
	observation["sample_limit"] = d.sampleLimit
	observation["detail_logs"] = d.mode == "debug"
	summary["observation"] = observation
}

func attachMixedObservationSummary(summary map[string]any, req MixedStartRequest) {
	if summary == nil {
		return
	}
	mode := mixedObservationMode(req)
	summary["observation"] = map[string]any{
		"mode":                  mode,
		"sample_limit":          mixedReadySampleLimit(req),
		"detail_logs":           mode == "debug",
		"ready_preflight_users": mixedReadyPreflightUsers(req),
	}
}

func classifyReadyError(err error) (ReadyStage, ReadyReason) {
	text := strings.ToLower(errorText(err))
	switch {
	case strings.Contains(text, "ip command"):
		return ReadyStageAgent, ReadyReasonIPCommandMissing
	case strings.Contains(text, "wg command"):
		return ReadyStageAgent, ReadyReasonWGCommandMissing
	case strings.Contains(text, "namespace"):
		return ReadyStageLocal, ReadyReasonNamespaceCreateFailed
	case strings.Contains(text, "route"):
		return ReadyStageLocal, ReadyReasonRouteConfigFailed
	case strings.Contains(text, "wg") || strings.Contains(text, "wireguard"):
		return ReadyStageLocal, ReadyReasonWGInterfaceCreateFailed
	case strings.Contains(text, "endpoint"):
		return ReadyStageServer, ReadyReasonEndpointUnreachable
	case strings.Contains(text, "peer"):
		return ReadyStageServer, ReadyReasonServerPeerNotFound
	case strings.Contains(text, "handshake"):
		return ReadyStageHandshake, ReadyReasonHandshakeTimeout
	default:
		return ReadyStageHandshake, ReadyReasonUnknown
	}
}

func classifyReadyHealth(item WireGuardClientHealth) (ReadyStage, ReadyReason) {
	switch {
	case strings.TrimSpace(item.Error) != "":
		return classifyReadyError(errors.New(item.Error))
	case !item.NamespaceExists:
		return ReadyStageLocal, ReadyReasonNamespaceCreateFailed
	case !item.InterfaceExists:
		return ReadyStageLocal, ReadyReasonWGInterfaceCreateFailed
	case !item.AddressConfigured || item.RoutesConfigured <= 0:
		return ReadyStageLocal, ReadyReasonRouteConfigFailed
	case !item.PeerConfigured:
		return ReadyStageServer, ReadyReasonServerPeerNotFound
	case item.LatestHandshakeUnix <= 0:
		return ReadyStageHandshake, ReadyReasonHandshakeTimeout
	default:
		return ReadyStageHandshake, ReadyReasonUnknown
	}
}

func readyFailureSampleFromHealth(item WireGuardClientHealth) ReadyFailureSample {
	return ReadyFailureSample{
		User:       item.Username,
		Namespace:  item.Namespace,
		VIP4:       item.Address,
		AllowedIPs: strings.Join(item.ObservedRoutes, ","),
		Endpoint:   item.Endpoint,
		Error:      firstNonEmptyString(item.Error, strings.Join(item.Warnings, "; ")),
	}
}

func missingRealBusinessVars(vars map[string]bool, inputs []string) []string {
	missing := []string{}
	for _, name := range inputs {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if !vars[name] {
			missing = append(missing, name)
		}
	}
	return missing
}

func buildMixedStepExecutionResult(step map[string]any, index int, stageName, phaseName, status, reason string, missing []string) map[string]any {
	action := stringFromAny(step["action"])
	return map[string]any{
		"index":          index + 1,
		"step_id":        step["id"],
		"flow_node_id":   firstNonEmptyString(stringFromAny(step["flow_node_id"]), stringFromAny(step["id"])),
		"flow_node_kind": stringFromAny(step["flow_node_kind"]),
		"flow_iteration": intFromAny(step["flow_iteration"]),
		"flow_path":      stringFromAny(step["flow_path"]),
		"flow_branch":    stringFromAny(step["flow_branch"]),
		"step_name":      firstNonEmptyString(stringFromAny(step["name"]), action),
		"action":         action,
		"type":           step["type"],
		"stage":          stageName,
		"phase":          phaseName,
		"run_mode":       firstNonEmptyString(stringFromAny(step["run_mode"]), "once"),
		"schedule":       mapFromAny(step["schedule"]),
		"status":         status,
		"success":        status == "success",
		"asset":          firstNonEmptyString(stringFromAny(mapFromAny(step["asset_ref"])["name"]), stringFromAny(mapFromAny(step["asset_ref"])["id"]), "-"),
		"asset_ref":      step["asset_ref"],
		"input_vars":     stringSliceFromAny(step["input_vars"]),
		"output_vars":    stringSliceFromAny(step["output_vars"]),
		"missing_vars":   missing,
		"failure_policy": step["failure_policy"],
		"retry_policy":   mapFromAny(step["retry_policy"]),
		"reason":         reason,
	}
}

// normalizeFlowAction bridges GUI camelCase action fields to the legacy
// executor contract while leaving nested action config untouched.
func normalizeFlowAction(raw map[string]any) map[string]any {
	step := cloneAnyMap(raw)
	for camel, snake := range map[string]string{
		"runMode": "run_mode", "inputVars": "input_vars", "outputVars": "output_vars",
		"assetRef": "asset_ref", "failurePolicy": "failure_policy", "retryPolicy": "retry_policy",
		"variableBindings": "variable_bindings",
	} {
		if _, exists := step[snake]; !exists && step[camel] != nil {
			step[snake] = step[camel]
		}
	}
	return step
}

func (s *Server) runMixedJourneySingle(job *jobrunner.Job, req MixedStartRequest) {
	req.RealBusiness = cloneAnyMap(req.RealBusiness)
	req.RealBusiness["__single_execution"] = true
	s.runMixedJourneySkeleton(job, req)
}

func (s *Server) runMixedControlStage(job *jobrunner.Job, req MixedStartRequest) error {
	control := req.Control
	host := stringFromAny(control["host"])
	port := intFromAny(control["port"])
	if host == "" || port <= 0 {
		return errors.New("control.host/control.port is required")
	}
	jobDir := filepath.Dir(job.OutputDir)
	csvPath := filepath.Join(jobDir, cleanName(firstNonEmptyString(req.CSVName, "users.csv"), "users.csv"))
	if strings.TrimSpace(req.CSVContent) == "" {
		return errors.New("csv_content is required")
	}
	if err := os.WriteFile(csvPath, []byte(req.CSVContent), 0o644); err != nil {
		return err
	}
	scenarioPath := filepath.Join(jobDir, "mixed-control-scenario.json")
	contextOut := filepath.Join(job.OutputDir, "user_contexts.jsonl")
	controlDuration := firstNonEmptyString(stringFromAny(control["duration"]), req.RampUp, "60s")
	controlIterations := "0"
	singleExecution := boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"])
	if singleExecution {
		controlIterations = "1"
		controlDuration = firstNonEmptyString(stringFromAny(control["action_duration"]), stringFromAny(control["timeout"]), req.Timeout, "10s")
	}
	scenarioContent := prepareMixedControlScenarioContent(stringFromAny(control["scenario_content"]), csvPath, req.Concurrency, controlDuration, firstNonEmptyString(stringFromAny(control["timeout"]), req.Timeout, "10s"), singleExecution)
	if err := os.WriteFile(scenarioPath, []byte(scenarioContent), 0o644); err != nil {
		return err
	}
	args := []string{
		"-host", host,
		"-port", fmt.Sprintf("%d", port),
		"-csv", csvPath,
		"-public-key", stringFromAny(control["public_key"]),
		"-duration", controlDuration,
		"-iterations", controlIterations,
		"-concurrency", fmt.Sprintf("%d", maxInt(1, req.Concurrency)),
		"-timeout", firstNonEmptyString(stringFromAny(control["timeout"]), req.Timeout, "10s"),
		"-mode", firstNonEmptyString(stringFromAny(control["mode"]), "reuse_connection"),
		"-scenario", "full",
		fmt.Sprintf("-insecure=%t", boolFromAny(control["insecure"])),
		"-wireguard-key-strategy", firstNonEmptyString(stringFromAny(control["wireguard_key_strategy"]), "per_user"),
		"-wireguard-peer-public-key", firstNonEmptyString(stringFromAny(control["wireguard_peer_public_key"]), defaultWireGuardPeerPublicKey),
		"-wireguard-endpoint", stringFromAny(control["wireguard_endpoint"]),
		"-scenario-file", scenarioPath,
		"-user-context-output", contextOut,
		"-output", filepath.Join(job.OutputDir, "control"),
	}
	jobrunner.AppendJobLog(job, "stage login/policy start")
	out, err := runCommandCombinedForJob(job, s.loaderBin, args, jobDir, mixedControlCommandTimeout(req))
	_ = os.WriteFile(filepath.Join(job.OutputDir, "control-loader.log"), out, 0o644)
	for _, line := range strings.Split(string(out), "\n") {
		if strings.TrimSpace(line) != "" {
			jobrunner.AppendJobLog(job, "[control] "+strings.TrimSpace(line))
		}
	}
	if err != nil {
		return err
	}
	if _, err := os.Stat(contextOut); err != nil {
		return fmt.Errorf("user_contexts.jsonl not generated: %w", err)
	}
	jobrunner.AppendJobLog(job, "stage login/policy done")
	return nil
}

func prepareMixedControlScenarioContent(raw string, csvPath string, concurrency int, duration string, timeoutText string, singleExecution bool) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return raw
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(trimmed), &body); err != nil {
		return raw
	}
	body["csv"] = csvPath
	body["csv_path"] = csvPath
	body["concurrency"] = maxInt(1, concurrency)
	if strings.TrimSpace(stringFromAny(body["wireguardEndpoint"])) == "" {
		if endpoint := defaultWireGuardEndpointForScenario(body); endpoint != "" {
			body["wireguardEndpoint"] = endpoint
		}
	}
	if strings.TrimSpace(duration) != "" {
		body["duration"] = duration
	}
	if strings.TrimSpace(timeoutText) != "" {
		body["timeout"] = timeoutText
	}
	if singleExecution {
		body["iterations"] = 1
		delete(body, "phases")
		body["precheck"] = false
		body["accessPolicyRps"] = 0
	}
	b, err := json.MarshalIndent(body, "", "  ")
	if err != nil {
		return raw
	}
	return string(b)
}

func defaultWireGuardEndpointForScenario(body map[string]any) string {
	host := strings.TrimSpace(stringFromAny(body["host"]))
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		if parsedHost, _, err := net.SplitHostPort(host); err == nil && strings.TrimSpace(parsedHost) != "" {
			host = parsedHost
		}
	}
	return net.JoinHostPort(host, "60002")
}

func (s *Server) runMixedWireGuardStage(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int, diag *readyDiagnostics) (int, error) {
	if probe := probeWireGuard(true); !probe.Available {
		return 0, errors.New(probe.Error)
	}
	wgReq := WireGuardClientsStartRequest{
		ClientCount:              maxInt(1, limit),
		NamespacePrefix:          firstNonEmptyString(stringFromAny(req.WireGuard["namespace_prefix"]), "sdp-client"),
		WireGuardInterfacePrefix: firstNonEmptyString(stringFromAny(req.WireGuard["interface_prefix"]), "wg-sdp"),
		ContextPath:              contextPath,
		CleanupPolicy:            "manual",
		CleanupExisting:          true,
	}
	if err := validateWireGuardClientsRequest(&wgReq); err != nil {
		return 0, err
	}
	// Namespace and interface names must be unique per job, exactly like the
	// /api/wireguard/clients/start handler. The mixed journey used to reuse
	// names such as sdp-client-real-online-w001-i001 across runs; a later run
	// then hit the cached namespace dialer from the previous (already deleted)
	// namespace, and every business request failed with
	// "dial tcp <target>: no such device" before any packet left the host.
	wgReq.NamespacePrefix = poolScopedNamespacePrefix(wgReq.NamespacePrefix, job.ID)
	wgReq.WireGuardInterfacePrefix = poolScopedWireGuardInterfacePrefix(wgReq.WireGuardInterfacePrefix, job.ID)
	contexts, err := loadWireGuardClientContexts(contextPath, wgReq.ClientCount)
	if err != nil {
		return 0, err
	}
	instances, err := buildWireGuardClientInstances(contexts, wgReq, job.OutputDir)
	if err != nil {
		return 0, err
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage wireguard start clients=%d", len(instances)))
	createJob := &jobrunner.Job{
		ID:        job.ID + "-wireguard",
		Status:    "running",
		OutputDir: job.OutputDir,
		StartedAt: time.Now(),
		Command:   "mixed embedded wireguard clients",
		LogLines:  []string{},
		Kind:      "wireguard_clients",
	}
	// The embedded WireGuard stage must run on the live Server: job pool
	// bookkeeping scans s.workDir (the Agent's remote-jobs directory) to detect
	// duplicate/leftover pools. A bare &Server{} has an empty workDir and made
	// every real-business journey fail at tunnel_ready with
	// "scan existing WireGuard pools: open : no such file or directory".
	s.runWireGuardClientsJobInline(createJob, instances, wgReq)
	for _, line := range createJob.LogLines {
		jobrunner.AppendJobLog(job, "[wireguard] "+line)
	}
	if createJob.Status != "done" {
		return 0, errors.New(createJob.Error)
	}
	probeURL := ""
	if strings.EqualFold(strings.TrimSpace(stringFromAny(req.WireGuard["ready_mode"])), "business_probe") {
		probeURL = firstNonEmptyString(
			firstBusinessProbeURLFromScenarioContent(stringFromAny(req.Business["scenario_content"])),
			stringFromAny(req.WireGuard["business_probe_url"]),
		)
		if probeURL == "" {
			jobrunner.AppendJobLog(job, "[WARN] wireguard business probe skipped: no business_probe_url or business interface URL")
		}
	}
	return waitMixedWireGuardHandshakeReady(job, req, instances, len(instances), probeURL, boolFromAny(req.Business["insecure_tls"]), diag), nil
}

func waitMixedWireGuardHandshakeReady(job *jobrunner.Job, req MixedStartRequest, instances []WireGuardClientInstance, expected int, probeURL string, insecureTLS bool, diag *readyDiagnostics) int {
	if expected <= 0 || len(instances) == 0 {
		return 0
	}
	timeoutSec := secondsFromAny(req.WireGuard["ready_timeout"])
	if timeoutSec <= 0 {
		timeoutSec = secondsFromAny(req.Timeout)
	}
	if timeoutSec < 5 {
		timeoutSec = 30
	}
	deadline := time.Now().Add(time.Duration(timeoutSec) * time.Second)
	lastReady := 0
	lastHandshakeReady := 0
	lastHealth := []WireGuardClientHealth{}
	for {
		health := collectWireGuardClientHealth(nil, instances)
		lastHealth = health
		lastReady = countConfiguredReadyWireGuardClients(health)
		lastHandshakeReady = countHandshakeReadyWireGuardClients(health)
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, health, "", "manual")
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard configured ready=%d/%d handshake=%d/%d", lastReady, expected, lastHandshakeReady, expected))
		if lastHandshakeReady >= expected || mixedJobStopping(job) || time.Now().After(deadline) {
			break
		}
		if strings.TrimSpace(probeURL) != "" {
			pending := wireGuardInstancesWithoutHandshake(instances, health)
			if len(pending) > 0 {
				triggerWireGuardBusinessProbe(job, pending, probeURL, insecureTLS, 2)
				health = collectWireGuardClientHealth(nil, instances)
				lastHealth = health
				lastReady = countConfiguredReadyWireGuardClients(health)
				lastHandshakeReady = countHandshakeReadyWireGuardClients(health)
				writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, health, "", "manual")
				jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard after business probe ready=%d/%d handshake=%d/%d", lastReady, expected, lastHandshakeReady, expected))
				if lastHandshakeReady >= expected || mixedJobStopping(job) || time.Now().After(deadline) {
					break
				}
			}
		}
		sleepMixedStage(job, time.Second)
	}
	if lastReady >= expected && lastHandshakeReady < expected {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] wireguard configured ready but handshake not observed for all clients: handshake=%d expected=%d timeout=%ds", lastHandshakeReady, expected, timeoutSec))
	}
	if lastHandshakeReady < expected {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] wireguard handshake timeout: configured=%d expected=%d handshake=%d timeout=%ds", lastReady, expected, lastHandshakeReady, timeoutSec))
		writeMixedWireGuardReadyDiagnostics(job, instances, lastHealth, expected, lastReady, lastHandshakeReady, timeoutSec)
		for _, item := range lastHealth {
			if item.Ready && item.LatestHandshakeUnix > 0 {
				continue
			}
			warnings := strings.Join(item.Warnings, "; ")
			if warnings == "" {
				warnings = "no warnings"
			}
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] wireguard health detail namespace=%s interface=%s ready=%t namespace_exists=%t interface_exists=%t address=%t routes=%d peer=%t handshake=%d age=%d warnings=%s",
				item.Namespace, item.Interface, item.Ready, item.NamespaceExists, item.InterfaceExists, item.AddressConfigured, item.RoutesConfigured, item.PeerConfigured, item.LatestHandshakeUnix, item.LatestHandshakeAgeSec, warnings))
		}
	}
	recordMixedReadyDiagnostics(diag, instances, lastHealth, expected)
	return lastHandshakeReady
}

func recordMixedReadyDiagnostics(diag *readyDiagnostics, instances []WireGuardClientInstance, health []WireGuardClientHealth, expected int) {
	if diag == nil {
		return
	}
	total := maxInt(expected, len(instances))
	for i := 0; i < total; i++ {
		if i < len(health) {
			item := health[i]
			if item.Ready && item.LatestHandshakeUnix > 0 {
				diag.RecordSuccess(ReadyStageHandshake, item.LatestHandshakeAgeSec)
				continue
			}
			stage, reason := classifyReadyHealth(item)
			diag.RecordFailure(stage, reason, readyFailureSampleFromHealth(item))
			continue
		}
		if i < len(instances) {
			diag.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, readyFailureSampleFromInstance(instances[i], "health not collected"))
			continue
		}
		diag.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{Error: "health not collected"})
	}
}

func readyFailureSampleFromInstance(inst WireGuardClientInstance, errText string) ReadyFailureSample {
	return ReadyFailureSample{
		User:       inst.Username,
		Namespace:  inst.Namespace,
		VIP4:       inst.Address,
		AllowedIPs: inst.AllowedIPs,
		Endpoint:   inst.Endpoint,
		Error:      errText,
	}
}

func wireGuardInstancesWithoutHandshake(instances []WireGuardClientInstance, health []WireGuardClientHealth) []WireGuardClientInstance {
	out := []WireGuardClientInstance{}
	for i, inst := range instances {
		if i < len(health) && health[i].Ready && health[i].LatestHandshakeUnix > 0 {
			continue
		}
		out = append(out, inst)
	}
	return out
}

func writeMixedWireGuardReadyDiagnostics(job *jobrunner.Job, instances []WireGuardClientInstance, health []WireGuardClientHealth, expected, configuredReady, handshakeReady, timeoutSec int) {
	if job == nil || strings.TrimSpace(job.OutputDir) == "" {
		return
	}
	clients := make([]map[string]any, 0, len(instances))
	for i, inst := range instances {
		var item WireGuardClientHealth
		if i < len(health) {
			item = health[i]
		} else {
			item = inspectWireGuardClientHealth(inst)
		}
		clients = append(clients, map[string]any{
			"index":                     inst.Index,
			"namespace":                 inst.Namespace,
			"interface":                 inst.Interface,
			"username":                  inst.Username,
			"dev_id":                    inst.DevID,
			"address":                   inst.Address,
			"endpoint":                  inst.Endpoint,
			"allowed_ips":               inst.AllowedIPs,
			"gateway_tunnel_ip":         inst.GatewayTunnelIP,
			"mtu":                       inst.MTU,
			"namespace_exists":          item.NamespaceExists,
			"interface_exists":          item.InterfaceExists,
			"address_configured":        item.AddressConfigured,
			"routes_configured":         item.RoutesConfigured,
			"observed_routes":           item.ObservedRoutes,
			"peer_configured":           item.PeerConfigured,
			"expected_peer_public_key":  shortPeerKey(item.ExpectedPeerPublicKey),
			"observed_peer_public_keys": shortPeerKeys(item.ObservedPeerPublicKeys),
			"latest_handshake_unix":     item.LatestHandshakeUnix,
			"latest_handshake_age_sec":  item.LatestHandshakeAgeSec,
			"transfer_rx_bytes":         item.TransferRxBytes,
			"transfer_tx_bytes":         item.TransferTxBytes,
			"persistent_keepalive_sec":  item.PersistentKeepaliveSec,
			"ready_configured":          item.Ready,
			"handshake_ready":           item.Ready && item.LatestHandshakeUnix > 0,
			"warnings":                  item.Warnings,
			"error":                     item.Error,
		})
	}
	writeJSONFile(filepath.Join(job.OutputDir, "wireguard_ready_diagnostics.json"), map[string]any{
		"expected":         expected,
		"configured_ready": configuredReady,
		"handshake_ready":  handshakeReady,
		"timeout_sec":      timeoutSec,
		"clients":          clients,
	})
}

func triggerWireGuardBusinessProbe(job *jobrunner.Job, instances []WireGuardClientInstance, probeURL string, insecureTLS bool, maxTimeSec int) {
	if len(instances) == 0 {
		return
	}
	probeURL = strings.TrimSpace(probeURL)
	if probeURL == "" {
		return
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard business probe start url=%s clients=%d", probeURL, len(instances)))
	if maxTimeSec <= 0 {
		maxTimeSec = 8
	}
	maxTime := strconv.Itoa(maxTimeSec)
	results := make([]map[string]any, 0, len(instances))
	for _, inst := range instances {
		before := inspectWireGuardClientHealth(inst)
		args := []string{"netns", "exec", inst.Namespace, "curl", "-sS", "-o", "/dev/null", "-w", "http_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}", "--max-time", maxTime, probeURL}
		if insecureTLS {
			args = append([]string{"netns", "exec", inst.Namespace, "curl", "-k", "-sS", "-o", "/dev/null", "-w", "http_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}", "--max-time", maxTime}, probeURL)
		}
		out, err := jobrunner.CommandOutput("ip", args...)
		after := inspectWireGuardClientHealth(inst)
		result := map[string]any{
			"namespace":           inst.Namespace,
			"interface":           inst.Interface,
			"username":            inst.Username,
			"address":             inst.Address,
			"allowed_ips":         inst.AllowedIPs,
			"endpoint":            inst.Endpoint,
			"probe_url":           probeURL,
			"probe_output":        strings.TrimSpace(out),
			"probe_error":         errorText(err),
			"ready_before":        before.Ready,
			"handshake_before":    before.LatestHandshakeUnix,
			"ready_after":         after.Ready,
			"handshake_after":     after.LatestHandshakeUnix,
			"handshake_age_after": after.LatestHandshakeAgeSec,
			"routes":              after.ObservedRoutes,
			"peer_configured":     after.PeerConfigured,
			"warnings":            after.Warnings,
		}
		results = append(results, result)
		if err != nil {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] wireguard business probe namespace=%s user=%s url=%s failed: %v output=%s allowed_ips=%s routes=%s",
				inst.Namespace, inst.Username, probeURL, err, strings.TrimSpace(out), inst.AllowedIPs, strings.Join(after.ObservedRoutes, ",")))
			continue
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard business probe namespace=%s user=%s url=%s output=%s handshake_before=%d handshake_after=%d allowed_ips=%s",
			inst.Namespace, inst.Username, probeURL, strings.TrimSpace(out), before.LatestHandshakeUnix, after.LatestHandshakeUnix, inst.AllowedIPs))
	}
	writeJSONFile(filepath.Join(job.OutputDir, "wireguard_probe_diagnostics.json"), map[string]any{
		"probe_url": probeURL,
		"clients":   results,
	})
	jobrunner.AppendJobLog(job, "wireguard business probe completed")
}

func firstBusinessProbeURLFromScenarioContent(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		return ""
	}
	interfaces := map[string]map[string]any{}
	for _, item := range sliceFromAny(body["interfaces"]) {
		iface := mapFromAny(item)
		id := stringFromAny(iface["id"])
		if id != "" {
			interfaces[id] = iface
		}
	}
	for _, rawScenario := range sliceFromAny(body["scenarios"]) {
		scenario := mapFromAny(rawScenario)
		for _, rawStep := range sliceFromAny(scenario["steps"]) {
			step := mapFromAny(rawStep)
			if step["enabled"] == false {
				continue
			}
			if url := stringFromAny(interfaces[stringFromAny(step["interface_id"])]["url"]); url != "" {
				return url
			}
		}
	}
	for _, iface := range interfaces {
		if url := stringFromAny(iface["url"]); url != "" {
			return url
		}
	}
	return ""
}

func countConfiguredReadyWireGuardClients(items []WireGuardClientHealth) int {
	count := 0
	for _, item := range items {
		if item.Ready {
			count++
		}
	}
	return count
}

func countHandshakeReadyWireGuardClients(items []WireGuardClientHealth) int {
	count := 0
	for _, item := range items {
		if item.Ready && item.LatestHandshakeUnix > 0 {
			count++
		}
	}
	return count
}

func (s *Server) runWireGuardClientsJobInline(job *jobrunner.Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest) {
	s.runWireGuardClientsJob(job, instances, req)
}

func (s *Server) runMixedBusinessStage(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int) (map[string]any, int, int, error) {
	return s.runMixedBusinessStageWithStartHook(job, req, contextPath, limit, nil)
}

// readMixedBusinessStageSummary always returns a usable map. A business stage
// that just started has not written any summary yet, and writing into the nil
// map used to panic the whole Agent ("assignment to entry in nil map"), which
// also tore down the reverse tunnel and left the page reporting "timed out
// waiting for reverse Agent" instead of the real failure.
// waitMixedBusinessStageDone blocks until the asynchronous business stage reaches a
// terminal state. Without it the caller judged the still-"running" job as failed.
func waitMixedBusinessStageDone(parentJob, businessJob *jobrunner.Job, duration string) {
	deadline := time.Now().Add(mixedStageWaitBudget(duration))
	for {
		businessJob.Mu.Lock()
		status := businessJob.Status
		businessJob.Mu.Unlock()
		if status != "running" && status != "starting" && status != "stopping" {
			return
		}
		if mixedJobStopping(parentJob) {
			return
		}
		if time.Now().After(deadline) {
			jobrunner.AppendJobLog(parentJob, fmt.Sprintf("[WARN] business stage wait budget exhausted, status=%s", status))
			return
		}
		time.Sleep(150 * time.Millisecond)
	}
}

// mixedStageWaitBudget derives how long the business stage may run: its own
// planned duration (e.g. "45s") plus generous slack for slow targets, with a
// sane floor so a zero/absent duration still waits a little.
func mixedStageWaitBudget(duration string) time.Duration {
	budget := 90 * time.Second
	parsed, err := time.ParseDuration(strings.TrimSpace(duration))
	if err != nil || parsed <= 0 {
		return budget
	}
	return parsed + 60*time.Second
}

func readMixedBusinessStageSummary(outputDir string) map[string]any {
	summary, _ := readSummaryPreferLive(outputDir, false)
	if len(summary) == 0 {
		if b, err := os.ReadFile(filepath.Join(outputDir, "business_summary.json")); err == nil {
			_ = json.Unmarshal(b, &summary)
		}
	}
	if summary == nil {
		return map[string]any{}
	}
	return summary
}

func (s *Server) runMixedBusinessStageWithStartHook(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int, onStart func(*jobrunner.Job)) (map[string]any, int, int, error) {
	if strings.TrimSpace(s.businessLoaderBin) == "" {
		return nil, 0, limit, errors.New("business-loader unavailable")
	}
	if _, err := exec.LookPath("ip"); err != nil {
		return nil, 0, limit, fmt.Errorf("ip command unavailable: %w", err)
	}
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		return nil, 0, limit, err
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		return nil, 0, limit, err
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	if limit <= 0 {
		return nil, 0, 0, errors.New("no wireguard clients available for business stage")
	}
	jobDir := filepath.Dir(job.OutputDir)
	scenarioPath := filepath.Join(jobDir, "mixed-business-scenario.json")
	scenarioContent := stringFromAny(req.Business["scenario_content"])
	if strings.TrimSpace(scenarioContent) == "" {
		return nil, 0, limit, errors.New("business.scenario_content is required")
	}
	if err := os.WriteFile(scenarioPath, []byte(scenarioContent), 0o644); err != nil {
		return nil, 0, limit, err
	}
	iterations := maxInt(1, intFromAny(req.Business["iterations"]))
	if boolFromAny(req.Business["__continuous"]) {
		iterations = 0
	}
	businessReq := WireGuardClientsBusinessStartRequest{
		BusinessStartRequest: BusinessStartRequest{
			Duration:           firstNonEmptyString(stringFromAny(req.Business["action_duration"]), stringFromAny(req.Business["duration"]), req.Timeout, "10s"),
			Iterations:         iterations,
			Concurrency:        maxInt(1, intFromAny(req.Business["concurrency"])),
			RPS:                numberFromAny(req.Business["rps"]),
			Timeout:            firstNonEmptyString(stringFromAny(req.Business["timeout"]), req.Timeout, "10s"),
			InsecureTLS:        boolFromAny(req.Business["insecure_tls"]),
			KeepAlive:          boolFromAny(req.Business["keep_alive"]),
			ConnectionMode:     firstNonEmptyString(stringFromAny(req.Business["connection_mode"]), "request"),
			FailureSampleLimit: intFromAny(req.Business["failure_sample_limit"]),
			PullIntervalSec:    intFromAny(req.Business["pull_interval_sec"]),
			ScenarioPath:       scenarioPath,
		},
		ClientCount:     limit,
		TokenRefreshSec: secondsFromAny(req.Journey["refresh_token_interval"]),
	}
	if businessReq.FailureSampleLimit <= 0 {
		businessReq.FailureSampleLimit = 20
	}
	if businessReq.PullIntervalSec <= 0 {
		businessReq.PullIntervalSec = 5
	}
	if err := validateWireGuardClientsBusinessStart(&businessReq.BusinessStartRequest); err != nil {
		return nil, 0, limit, err
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage business start clients=%d duration=%s rps=%.2f", limit, businessReq.Duration, businessReq.RPS))
	businessJob := &jobrunner.Job{
		ID:        job.ID + "-business",
		Status:    "running",
		OutputDir: filepath.Join(job.OutputDir, "mixed_business"),
		StartedAt: time.Now(),
		Command:   fmt.Sprintf("mixed embedded namespace business clients=%d", limit),
		LogLines:  []string{},
		Kind:      "wireguard_business",
	}
	if err := os.MkdirAll(businessJob.OutputDir, 0o755); err != nil {
		return nil, 0, limit, err
	}
	if onStart != nil {
		onStart(businessJob)
	}
	if strings.EqualFold(businessReq.ConnectionMode, "hold_open") {
		go s.runWireGuardClientsBusinessJob(businessJob, scenarioPath, instances[:limit], contexts[:limit], businessReq)
	} else {
		go s.runNamespaceWorkerPoolBusinessJob(businessJob, scenarioPath, instances[:limit], contexts[:limit], businessReq)
	}
	// The business stage runs in its own goroutine: reading the status right
	// after start always sees "running", which used to fail every mixed journey
	// with "business stage failed" even though the requests all succeeded.
	// Wait for the terminal state (bounded by the planned duration plus slack,
	// and abortable via stop) before judging the stage.
	waitMixedBusinessStageDone(job, businessJob, businessReq.Duration)
	for _, line := range businessJob.LogLines {
		jobrunner.AppendJobLog(job, "[business] "+line)
	}
	summary := readMixedBusinessStageSummary(businessJob.OutputDir)
	if businessScenarioContentHasWork(scenarioContent) {
		summary["configured_business_work"] = true
	}
	done, failed := mixedBusinessStageClientCounts(summary, limit, businessJob.Status)
	if businessRequestFailures, businessReason := businessSummaryFailure(summary); businessRequestFailures > 0 {
		if businessJob.Status == "done" {
			businessJob.Status = "failed"
			businessJob.ExitCode = 1
			businessJob.Error = businessReason
		}
	}
	if businessJob.Status != "done" && businessJob.Status != "stopped" {
		return summary, done, failed, errors.New(firstNonEmptyString(businessJob.Error, "business stage failed"))
	}
	if businessJob.Status == "stopped" {
		jobrunner.AppendJobLog(job, fmt.Sprintf("stage business stopped success=%d failed=%d", done, failed))
	} else {
		jobrunner.AppendJobLog(job, fmt.Sprintf("stage business done success=%d failed=%d", done, failed))
	}
	return summary, done, failed, nil
}

func runMixedAppListStage(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int, step map[string]any) (int, int) {
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] app_list stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] app_list stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	success, failed := 0, 0
	if step == nil {
		step = map[string]any{"action": "app_list", "run_mode": "interval"}
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, firstPositiveInt(secondsFromAny(req.Business["duration"]), secondsFromAny(req.Duration)))
	rounds := realBusinessScheduleRounds(plan)
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage app_list schedule start clients=%d interval=%ds rounds=%d", limit, plan.IntervalSec, rounds))
	for round := 0; round < rounds; round++ {
		if round > 0 {
			sleepMixedStage(job, time.Duration(plan.IntervalSec)*time.Second)
		}
		if mixedJobStopping(job) {
			break
		}
		for i := 0; i < limit; i++ {
			ctx, err := parseWireGuardTokenContext(contexts[i])
			if err != nil {
				failed++
				jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s appList context invalid: %v", instances[i].Namespace, err))
				continue
			}
			if err := requestWireGuardAppListInNamespace(instances[i].Namespace, ctx, boolFromAny(req.Business["insecure_tls"])); err != nil {
				failed++
				jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s appList user=%s round=%d failed: %v", instances[i].Namespace, ctx.Username, round+1, err))
				continue
			}
			success++
		}
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage app_list schedule done success=%d failed=%d", success, failed))
	return success, failed
}

func mixedJobStopping(job *jobrunner.Job) bool {
	job.Mu.Lock()
	defer job.Mu.Unlock()
	return job.Status == "stopping" || job.StopReason != ""
}

func sleepMixedStage(job *jobrunner.Job, duration time.Duration) {
	if duration <= 0 {
		return
	}
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.Now().Add(duration)
	for time.Now().Before(deadline) {
		if mixedJobStopping(job) {
			return
		}
		<-ticker.C
	}
}

func runMixedTokenRefreshOnce(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int) (int, int) {
	return runMixedTokenRefreshRound(job, req, contextPath, limit, 1)
}

func runMixedTokenRefreshStage(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int, step map[string]any) (int, int) {
	plan := buildRealBusinessActionSchedulePlan(step, req, firstPositiveInt(secondsFromAny(req.Business["duration"]), secondsFromAny(req.Duration)))
	rounds := realBusinessScheduleRounds(plan)
	success, failed := 0, 0
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage refresh schedule start clients=%d interval=%ds rounds=%d", limit, plan.IntervalSec, rounds))
	for round := 0; round < rounds; round++ {
		if mixedJobStopping(job) {
			break
		}
		if round > 0 {
			sleepMixedStage(job, time.Duration(plan.IntervalSec)*time.Second)
		}
		ok, fail := runMixedTokenRefreshRound(job, req, contextPath, limit, round+1)
		success += ok
		failed += fail
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage refresh schedule done success=%d failed=%d", success, failed))
	return success, failed
}

func realBusinessScheduleRounds(plan realBusinessActionSchedulePlan) int {
	interval := maxInt(1, plan.IntervalSec)
	duration := maxInt(interval, plan.DurationSec)
	rounds := maxInt(1, int(math.Ceil(float64(duration)/float64(interval))))
	if plan.MaxTimes > 0 && rounds > plan.MaxTimes {
		rounds = plan.MaxTimes
	}
	return rounds
}

func runMixedTokenRefreshRound(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int, round int) (int, int) {
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] refresh stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] refresh stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	success, failed := 0, 0
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage refresh round=%d start clients=%d", round, limit))
	for i := 0; i < limit; i++ {
		ctx, err := parseWireGuardTokenContext(contexts[i])
		if err != nil {
			failed++
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s refresh context invalid: %v", instances[i].Namespace, err))
			continue
		}
		nextToken, err := refreshWireGuardTokenInNamespace(instances[i].Namespace, ctx, boolFromAny(req.Business["insecure_tls"]))
		if err != nil {
			failed++
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken user=%s round=%d failed: %v", instances[i].Namespace, ctx.Username, round, err))
			continue
		}
		if nextToken != "" {
			ctx.Token = nextToken
		}
		success++
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage refresh round=%d done success=%d failed=%d", round, success, failed))
	return success, failed
}

func runMixedLogoutStage(job *jobrunner.Job, req MixedStartRequest, contextPath string, limit int) (int, int) {
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] logout stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	instances, instErr := readWireGuardClientInstances(job.OutputDir)
	if instErr != nil {
		jobrunner.AppendJobLog(job, "[WARN] logout stage has no client namespace list, continue with control contexts: "+instErr.Error())
	}
	limit = minInt(limit, len(contexts))
	if limit <= 0 {
		return 0, 0
	}
	success, failed := 0, 0
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage logout start clients=%d", limit))
	for i := 0; i < limit; i++ {
		label := fmt.Sprintf("context-%03d", i+1)
		if i < len(instances) && strings.TrimSpace(instances[i].Namespace) != "" {
			label = instances[i].Namespace
		}
		ctx, err := parseWireGuardTokenContext(contexts[i])
		if err != nil {
			failed++
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s logout context invalid: %v", label, err))
			continue
		}
		if err := logoutWireGuardClient(ctx, boolFromAny(req.Business["insecure_tls"])); err != nil {
			failed++
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s logout user=%s failed: %v", label, ctx.Username, err))
			continue
		}
		success++
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage logout done success=%d failed=%d", success, failed))
	return success, failed
}

func runMixedCleanupStage(job *jobrunner.Job, req MixedStartRequest, created int, stageFailures int) (int, int) {
	policy := firstNonEmptyString(stringFromAny(req.Journey["cleanup_policy"]), "always")
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		jobrunner.AppendJobLog(job, "[WARN] cleanup stage skipped: "+err.Error())
		return 0, maxInt(0, created)
	}
	if policy == "manual" {
		jobrunner.AppendJobLog(job, "stage cleanup skipped by manual policy")
		return 0, 0
	}
	if policy == "on_success" && stageFailures > 0 {
		jobrunner.AppendJobLog(job, "stage cleanup skipped by on_success policy")
		return 0, 0
	}
	cleanupWireGuardClientInstances(job, instances)
	writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, nil, "", policy)
	jobrunner.AppendJobLog(job, fmt.Sprintf("stage cleanup done clients=%d policy=%s", len(instances), policy))
	return len(instances), 0
}

func mixedControlCommandTimeout(req MixedStartRequest) time.Duration {
	seconds := secondsFromAny(req.Control["duration"]) + secondsFromAny(req.Timeout) + 10
	if seconds < 20 {
		seconds = 20
	}
	return time.Duration(seconds) * time.Second
}

func runCommandCombinedForJob(job *jobrunner.Job, bin string, args []string, dir string, timeout time.Duration) ([]byte, error) {
	ctx := context.Background()
	cancel := func() {}
	if timeout > 0 {
		var timeoutCancel context.CancelFunc
		ctx, timeoutCancel = context.WithTimeout(ctx, timeout)
		cancel = timeoutCancel
	}
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	applyHiddenProcess(cmd)
	job.Mu.Lock()
	job.Children = append(job.Children, cmd)
	job.Mu.Unlock()
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return out, fmt.Errorf("command timed out after %s", timeout.Round(time.Second))
	}
	return out, err
}

func propagateMixedStop(parent, child *jobrunner.Job, done <-chan struct{}) {
	for {
		select {
		case <-done:
			return
		default:
		}
		if !mixedJobStopping(parent) {
			time.Sleep(200 * time.Millisecond)
			continue
		}
		jobrunner.StopJobProcessTree(child, "stopped by parent mixed scenario")
		return
	}
}

func logoutWireGuardClient(ctx wireGuardTokenContext, insecureTLS bool) error {
	url := fmt.Sprintf("https://%s:%s/controller/authn/logout", ctx.Host, ctx.Port)
	body := map[string]any{
		"riskData": buildWireGuardRefreshRiskData(ctx),
		"extData":  map[string]any{"token": ctx.Token},
	}
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	args := []string{"-sS", "-X", "POST", url, "-H", "Content-Type: application/json", "--data-binary", string(b), "--max-time", "10"}
	if insecureTLS {
		args = append([]string{"-k"}, args...)
	}
	out, err := jobrunner.CommandOutput("curl", args...)
	if err != nil {
		return err
	}
	var resp map[string]any
	if err := json.Unmarshal([]byte(out), &resp); err != nil {
		return fmt.Errorf("invalid logout response: %w; body=%s", err, strings.TrimSpace(out))
	}
	if code := strings.TrimSpace(stringFromAny(resp["code"])); code != "" && code != "0" {
		return fmt.Errorf("business code=%s msg=%s", code, stringFromAny(resp["msg"]))
	}
	return nil
}

func requestWireGuardAppListInNamespace(namespace string, ctx wireGuardTokenContext, insecureTLS bool) error {
	url := fmt.Sprintf("https://%s:%s/controller/strategy/appList", ctx.Host, ctx.Port)
	body := map[string]any{
		"riskData": buildWireGuardRefreshRiskData(ctx),
		"extData": map[string]any{
			"token": ctx.Token,
			"app": map[string]any{
				"pageNum":  1,
				"pageSize": 20,
				"tag":      "",
				"appIds":   []any{},
			},
		},
	}
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	args := []string{"netns", "exec", namespace, "curl", "-sS", "-X", "POST", url, "-H", "Content-Type: application/json", "--data-binary", string(b), "--max-time", "10"}
	if insecureTLS {
		args = append([]string{"netns", "exec", namespace, "curl", "-k"}, args[4:]...)
	}
	out, err := jobrunner.CommandOutput("ip", args...)
	if err != nil {
		return err
	}
	var resp map[string]any
	if err := json.Unmarshal([]byte(out), &resp); err != nil {
		return fmt.Errorf("invalid appList response: %w; body=%s", err, strings.TrimSpace(out))
	}
	if code := strings.TrimSpace(stringFromAny(resp["code"])); code != "" && code != "0" {
		return fmt.Errorf("business code=%s msg=%s", code, stringFromAny(resp["msg"]))
	}
	return nil
}

func findMixedBusinessP95(summary map[string]any) float64 {
	if len(summary) == 0 {
		return 0
	}
	for _, key := range []string{"p95_ms", "business_p95_ms", "business_p95", "p95"} {
		if v := numberFromAny(summary[key]); v > 0 {
			return v
		}
	}
	normalize := func(group map[string]any) float64 {
		v := numberFromAny(group["p95_ms"])
		if v <= 0 {
			return 0
		}
		if intFromAny(group["success"]) <= 0 {
			return 0
		}
		return v
	}
	maxP95 := 0.0
	for _, group := range mapFromAny(summary["business_scenarios"]) {
		if p95 := normalize(mapFromAny(group)); p95 > maxP95 {
			maxP95 = p95
		}
	}
	for _, group := range mapFromAny(summary["business_interfaces"]) {
		if p95 := normalize(mapFromAny(group)); p95 > maxP95 {
			maxP95 = p95
		}
	}
	return maxP95
}

func findMixedBusinessAvg(summary map[string]any) float64 {
	if len(summary) == 0 {
		return 0
	}
	for _, key := range []string{"avg_ms", "business_avg_ms", "business_avg", "average_ms", "average"} {
		if v := numberFromAny(summary[key]); v > 0 {
			return v
		}
	}
	var weighted float64
	var total int
	add := func(group map[string]any) {
		success := intFromAny(group["success"])
		if success <= 0 {
			return
		}
		count := intFromAny(group["count"])
		if count <= 0 {
			count = success
		}
		avg := numberFromAny(group["avg_ms"])
		if avg <= 0 {
			avg = numberFromAny(group["p50_ms"])
		}
		if avg <= 0 {
			return
		}
		weighted += avg * float64(count)
		total += count
	}
	for _, group := range mapFromAny(summary["business_scenarios"]) {
		add(mapFromAny(group))
	}
	if total == 0 {
		for _, group := range mapFromAny(summary["business_interfaces"]) {
			add(mapFromAny(group))
		}
	}
	if total <= 0 {
		return 0
	}
	return weighted / float64(total)
}

func evaluateMixedThresholds(summary map[string]any, req MixedStartRequest) map[string]any {
	stageMap := mapFromAny(summary["stages"])
	checks := []map[string]any{}
	pass := true
	addRateCheck := func(name, label string, threshold any) {
		stage := mapFromAny(stageMap[name])
		success := intFromAny(stage["success"])
		failed := intFromAny(stage["fail"])
		total := success + failed
		rate := 0.0
		if total > 0 {
			rate = float64(failed) * 100 / float64(total)
		}
		limit := numberFromAny(threshold)
		ok := limit <= 0 || rate <= limit
		if !ok {
			pass = false
		}
		checks = append(checks, map[string]any{
			"name":      name,
			"label":     label,
			"type":      "error_rate",
			"value":     rate,
			"threshold": limit,
			"pass":      ok,
			"success":   success,
			"fail":      failed,
		})
	}
	addP95Check := func(name, label string, value, threshold any) {
		v := numberFromAny(value)
		limit := numberFromAny(threshold)
		ok := limit <= 0 || v <= limit
		if !ok {
			pass = false
		}
		checks = append(checks, map[string]any{
			"name":      name,
			"label":     label,
			"type":      "p95_ms",
			"value":     v,
			"threshold": limit,
			"pass":      ok,
		})
	}
	thresholds := req.Thresholds
	addRateCheck("login", "登录失败率", thresholds["max_login_error_rate"])
	addRateCheck("policy", "策略失败率", thresholds["max_policy_error_rate"])
	addRateCheck("tunnel_ready", "隧道失败率", thresholds["max_tunnel_error_rate"])
	if boolFromAny(req.Business["enabled"]) {
		addRateCheck("business", "业务错误率", thresholds["max_business_error_rate"])
		addP95Check("business_p95", "业务 P95", mapFromAny(stageMap["business"])["p95_ms"], thresholds["max_business_p95_ms"])
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		addRateCheck("refresh", "刷新失败率", thresholds["max_refresh_error_rate"])
	}
	if boolFromAny(req.Journey["logout"]) {
		addRateCheck("logout", "登出失败率", thresholds["max_logout_error_rate"])
	}
	addP95Check("login_p95", "登录 P95", mapFromAny(stageMap["login"])["p95_ms"], thresholds["max_login_p95_ms"])
	addP95Check("tunnel_ready_p95", "隧道 Ready P95", mapFromAny(stageMap["tunnel_ready"])["p95_ms"], thresholds["max_tunnel_ready_p95_ms"])
	return map[string]any{
		"pass":   pass,
		"checks": checks,
	}
}

func buildMixedJourneySummary(req MixedStartRequest, started time.Time, controlOK, policyOK, tunnelOK, businessOK, businessFailed, appListOK, appListFailed, refreshOK, refreshFailed, logoutOK, logoutFailed, cleanupOK, cleanupFailed int, businessSummary map[string]any) map[string]any {
	summary := buildMixedSkeletonSummary(req)
	attachMixedObservationSummary(summary, req)
	total := maxInt(1, req.Concurrency)
	stageFailures := maxInt(0, total-controlOK) + maxInt(0, controlOK-tunnelOK) + businessFailed + appListFailed + refreshFailed + logoutFailed
	failedUsers := minInt(total, maxInt(0, stageFailures))
	completed := maxInt(0, total-failedUsers)
	onlineEffective := minInt(controlOK, policyOK)
	onlineEffective = minInt(onlineEffective, tunnelOK)
	if boolFromAny(req.Journey["refresh_token"]) && refreshOK+refreshFailed > 0 {
		onlineEffective = minInt(onlineEffective, refreshOK)
	}
	summary["completed_users"] = completed
	summary["failed_users"] = failedUsers
	summary["peak_online_users"] = onlineEffective
	summary["online_effective_peak"] = onlineEffective
	summary["online_effective_current"] = onlineEffective
	summary["peak_ready_clients"] = tunnelOK
	summary["configured_concurrency"] = total
	summary["journey_attempts"] = total
	summary["cumulative_journeys"] = total
	if stageMap, ok := summary["stages"].(map[string]any); ok {
		stageMap["login"] = map[string]any{"success": controlOK, "fail": maxInt(0, total-controlOK), "p95_ms": 0}
		stageMap["policy"] = map[string]any{"success": policyOK, "fail": maxInt(0, total-policyOK), "p95_ms": 0}
		stageMap["tunnel_ready"] = map[string]any{"success": tunnelOK, "fail": maxInt(0, controlOK-tunnelOK), "p95_ms": 0}
		if boolFromAny(req.Business["enabled"]) {
			stageMap["business"] = map[string]any{
				"success": businessOK,
				"fail":    businessFailed,
				"rps":     numberFromAny(businessSummary["business_rps"]),
				"avg_ms":  findMixedBusinessAvg(businessSummary),
				"p95_ms":  findMixedBusinessP95(businessSummary),
			}
		}
		if boolFromAny(req.Journey["refresh_token"]) {
			stageMap["refresh"] = map[string]any{"success": refreshOK, "fail": refreshFailed}
		}
		if boolFromAny(req.Journey["app_list_poll"]) {
			stageMap["app_list"] = map[string]any{"success": appListOK, "fail": appListFailed}
		}
		if boolFromAny(req.Journey["logout"]) {
			stageMap["logout"] = map[string]any{"success": logoutOK, "fail": logoutFailed}
		}
		stageMap["cleanup"] = map[string]any{"success": cleanupOK, "fail": cleanupFailed}
	}
	if len(businessSummary) > 0 {
		summary["business"] = businessSummary
		if samples := mixedBusinessFailureSamples(businessSummary); len(samples) > 0 {
			summary["failure_samples"] = samples
		}
	}
	summary["failure_top"] = mixedFailureTop(summary)
	summary["elapsed_sec"] = time.Since(started).Seconds()
	summary["thresholds"] = evaluateMixedThresholds(summary, req)
	if ids, names := realBusinessSelectedScenarioMeta(req); len(ids) > 0 {
		summary["real_business_selected_scenario_ids"] = ids
		summary["real_business_selected_scenario_names"] = names
	}
	if stepResults := buildRealBusinessStepResults(req, summary); len(stepResults) > 0 {
		summary["step_results"] = stepResults
	}
	enrichRealBusinessMetricModel(summary)
	summary["implementation"] = "control_wireguard_business_v1"
	return summary
}

func buildRealBusinessStepResults(req MixedStartRequest, summary map[string]any) []any {
	real := mapFromAny(req.RealBusiness)
	scenarios := sliceFromAny(real["scenarios"])
	if !boolFromAny(real["enabled"]) || len(scenarios) == 0 {
		return nil
	}
	scenario := mapFromAny(scenarios[0])
	steps := sliceFromAny(scenario["steps"])
	if len(steps) == 0 {
		return nil
	}
	stages := mapFromAny(summary["stages"])
	vars := initialRealBusinessVars()
	results := []any{}
	for index, raw := range steps {
		step := mapFromAny(raw)
		if !boolFromAny(step["enabled"]) {
			continue
		}
		action := stringFromAny(step["action"])
		stageName := realBusinessActionStage(action)
		stage := mapFromAny(stages[stageName])
		inputs := stringSliceFromAny(step["input_vars"])
		outputs := stringSliceFromAny(step["output_vars"])
		missingVars := []string{}
		for _, name := range inputs {
			if name != "" && !vars[name] {
				missingVars = append(missingVars, name)
			}
		}
		assetOK, assetLabel, assetReason := realBusinessStepAssetStatus(real, step)
		success := true
		failed := 0
		if stageName != "" {
			failed = intFromAny(stage["fail"])
			success = intFromAny(stage["success"]) > 0 && failed == 0
		}
		if len(missingVars) > 0 || !assetOK {
			success = false
		}
		status := "success"
		if !success {
			status = "failed"
		}
		if stageName == "wait" {
			status = "success"
			success = true
		}
		if success {
			for _, name := range outputs {
				if name != "" {
					vars[name] = true
				}
			}
			for _, name := range realBusinessStageOutputVars(stageName) {
				vars[name] = true
			}
		}
		reasonParts := []string{}
		if assetReason != "" {
			reasonParts = append(reasonParts, assetReason)
		}
		if len(missingVars) > 0 {
			reasonParts = append(reasonParts, "缺少输入变量: "+strings.Join(missingVars, ","))
		}
		if stageName != "" && failed > 0 {
			reasonParts = append(reasonParts, fmt.Sprintf("执行阶段 %s 失败 %d 次", stageName, failed))
		}
		results = append(results, map[string]any{
			"index":          index + 1,
			"step_id":        step["id"],
			"step_name":      firstNonEmptyString(stringFromAny(step["name"]), action),
			"action":         action,
			"type":           step["type"],
			"stage":          stageName,
			"phase":          firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action)),
			"run_mode":       firstNonEmptyString(stringFromAny(step["run_mode"]), "once"),
			"schedule":       mapFromAny(step["schedule"]),
			"status":         status,
			"success":        success,
			"asset":          assetLabel,
			"asset_ref":      step["asset_ref"],
			"input_vars":     inputs,
			"output_vars":    outputs,
			"missing_vars":   missingVars,
			"failure_policy": step["failure_policy"],
			"retry_policy":   mapFromAny(step["retry_policy"]),
			"reason":         strings.Join(reasonParts, "；"),
		})
	}
	return results
}

func initialRealBusinessVars() map[string]bool {
	vars := map[string]bool{}
	for _, name := range []string{
		"csv.username", "csv.password", "csv.devId", "csv.devFp", "csv.mac", "csv.ipPrivate",
		"csv.ipPublic", "csv.ipController", "username", "password", "devId", "devFp",
		"mac", "ipPrivate", "ipPublic", "ipController", "pubkey", "publicKey",
		"public_key",
	} {
		vars[name] = true
	}
	return vars
}

func realBusinessStageOutputVars(stageName string) []string {
	switch stageName {
	case "login":
		return []string{"token", "accessToken", "refreshToken", "preTicket", "sessionId"}
	case "policy":
		return []string{"privateKey", "private_key", "publicKey", "public_key", "pubkey", "peerPublicKey", "peer_public_key", "vip4", "address", "allowIps", "allowedIps", "allowed_ips", "MTU", "mtu", "l4gwVip", "gateway_tunnel_ip", "endpoint", "appList"}
	case "tunnel_ready":
		return []string{"namespace", "wgInterface", "clientReady", "tunnelReady"}
	case "business":
		return []string{"businessResult", "businessMetrics", "businessRps", "businessP95"}
	case "refresh":
		return []string{"token", "accessToken", "refreshToken"}
	case "app_list":
		return []string{"appList"}
	case "logout":
		return []string{"logoutResult"}
	case "cleanup":
		return []string{"cleanupResult"}
	default:
		return nil
	}
}

func realBusinessActionStage(action string) string {
	switch action {
	case "login":
		return "login"
	case "access_policy":
		return "policy"
	case "create_client", "wait_ready":
		return "tunnel_ready"
	case "business_access":
		return "business"
	case "app_list":
		return "app_list"
	case "refresh_token":
		return "refresh"
	case "logout":
		return "logout"
	case "cleanup_client":
		return "cleanup"
	case "wait":
		return "wait"
	default:
		return ""
	}
}

func realBusinessActionPhase(action string) string {
	switch action {
	case "login", "access_policy", "device_report", "create_client", "wait_ready":
		return "init"
	case "app_list", "refresh_token":
		return "online"
	case "business_access":
		return "business"
	case "logout", "cleanup_client":
		return "cleanup"
	case "wait":
		return "online"
	default:
		return ""
	}
}

func realBusinessStepAssetStatus(real map[string]any, step map[string]any) (bool, string, string) {
	ref := mapFromAny(step["asset_ref"])
	kind := stringFromAny(ref["kind"])
	id := stringFromAny(ref["id"])
	name := firstNonEmptyString(stringFromAny(ref["name"]), id)
	if kind == "" || id == "" {
		action := stringFromAny(step["action"])
		if action == "wait" || action == "cleanup_client" {
			return true, firstNonEmptyString(stringFromAny(step["name"]), action), ""
		}
		return false, "-", "未配置引用资产"
	}
	if realBusinessAssetExists(real, kind, id) {
		return true, name, ""
	}
	return false, name, fmt.Sprintf("引用资产不存在: %s/%s", kind, id)
}

func realBusinessAssetExists(real map[string]any, kind, id string) bool {
	assets := mapFromAny(real["assets_snapshot"])
	var list []any
	switch kind {
	case "control_scenario":
		list = sliceFromAny(assets["control_scenarios"])
	case "control_interface":
		list = sliceFromAny(assets["control_interfaces"])
	case "business_scenario":
		list = sliceFromAny(assets["business_scenarios"])
	case "business_interface":
		list = sliceFromAny(assets["business_interfaces"])
	case "client_action":
		list = sliceFromAny(assets["client_actions"])
	case "system_action":
		return true
	default:
		return false
	}
	for _, raw := range list {
		item := mapFromAny(raw)
		if stringFromAny(item["id"]) == id || stringFromAny(item["value"]) == id {
			return true
		}
	}
	return false
}

func mergeMixedScenarioPartSummaries(req MixedStartRequest, started time.Time, summaries []map[string]any) map[string]any {
	totalUsers := 0
	completedUsers := 0
	failedUsers := 0
	peakOnline := 0
	peakReady := 0
	onlineWorkers := map[int]bool{}
	readyWorkers := map[int]bool{}
	stageMap := map[string]any{}
	scenarioResults := []any{}
	businessSummaries := []map[string]any{}
	failureSamples := []any{}
	stepResults := []any{}
	virtualUsers := []any{}
	for _, summary := range summaries {
		totalUsers += intFromAny(summary["total_users"])
		completedUsers += intFromAny(summary["completed_users"])
		failedUsers += intFromAny(summary["failed_users"])
		summaryOnline := intFromAny(summary["peak_online_users"])
		summaryReady := intFromAny(summary["peak_ready_clients"])
		peakOnline = maxInt(peakOnline, summaryOnline)
		peakReady = maxInt(peakReady, summaryReady)
		if workerIndex := intFromAny(summary["worker_index"]); workerIndex > 0 {
			if summaryOnline > 0 {
				onlineWorkers[workerIndex] = true
			}
			if summaryReady > 0 {
				readyWorkers[workerIndex] = true
			}
		}
		for key, raw := range mapFromAny(summary["stages"]) {
			src := mapFromAny(raw)
			dst := mapFromAny(stageMap[key])
			dst["success"] = intFromAny(dst["success"]) + intFromAny(src["success"])
			dst["fail"] = intFromAny(dst["fail"]) + intFromAny(src["fail"])
			if numberFromAny(src["p95_ms"]) > numberFromAny(dst["p95_ms"]) {
				dst["p95_ms"] = src["p95_ms"]
			}
			dst["rps"] = numberFromAny(dst["rps"]) + numberFromAny(src["rps"])
			stageMap[key] = dst
		}
		if samples := sliceFromAny(summary["failure_samples"]); len(samples) > 0 {
			failureSamples = append(failureSamples, samples...)
		}
		if steps := sliceFromAny(summary["step_results"]); len(steps) > 0 {
			stepResults = append(stepResults, steps...)
		}
		if users := sliceFromAny(summary["virtual_users"]); len(users) > 0 {
			virtualUsers = append(virtualUsers, users...)
		}
		if business := mapFromAny(summary["business"]); len(business) > 0 {
			businessSummaries = append(businessSummaries, business)
			if samples := sliceFromAny(business["failure_samples"]); len(samples) > 0 {
				failureSamples = append(failureSamples, samples...)
			}
		}
		scenarioResults = append(scenarioResults, map[string]any{
			"scenario_id":        summary["scenario_id"],
			"scenario_name":      summary["scenario_name"],
			"total_users":        summary["total_users"],
			"completed_users":    summary["completed_users"],
			"failed_users":       summary["failed_users"],
			"peak_online_users":  summary["peak_online_users"],
			"peak_ready_clients": summary["peak_ready_clients"],
			"stages":             summary["stages"],
			"step_results":       summary["step_results"],
			"business":           summary["business"],
			"failure_top":        summary["failure_top"],
		})
	}
	if len(onlineWorkers) > peakOnline {
		peakOnline = len(onlineWorkers)
	}
	if len(readyWorkers) > peakReady {
		peakReady = len(readyWorkers)
	}
	if totalUsers <= 0 {
		totalUsers = maxInt(1, req.Concurrency)
	}
	configuredConcurrency := maxInt(1, req.Concurrency)
	if configured := intFromAny(req.RealBusiness["configured_concurrency"]); configured > 0 {
		configuredConcurrency = configured
	}
	merged := map[string]any{
		"kind":                     "mixed_journey_multi_scenario",
		"journey_type":             "real_business_scenarios",
		"total_users":              totalUsers,
		"started_users":            totalUsers,
		"completed_users":          completedUsers,
		"failed_users":             failedUsers,
		"configured_concurrency":   configuredConcurrency,
		"worker_count":             configuredConcurrency,
		"journey_attempts":         totalUsers,
		"cumulative_journeys":      totalUsers,
		"peak_online_users":        peakOnline,
		"online_effective_peak":    peakOnline,
		"online_effective_current": peakOnline,
		"peak_ready_clients":       peakReady,
		"stages":                   stageMap,
		"scenario_results":         scenarioResults,
		"real_business":            req.RealBusiness,
		"samples":                  []any{},
		"elapsed_sec":              time.Since(started).Seconds(),
		"implementation":           "real_business_multi_scenario_v1",
	}
	if mergedBusiness := mergeWireGuardClientBusinessSummaries(businessSummaries); len(mergedBusiness) > 0 {
		merged["business"] = mergedBusiness
		if samples := sliceFromAny(mergedBusiness["failure_samples"]); len(samples) > 0 {
			failureSamples = append(failureSamples, samples...)
		}
	}
	failureSamples = uniqueMixedFailureSamples(failureSamples, 100)
	if len(failureSamples) > 0 {
		merged["failure_samples"] = failureSamples
	}
	if rolledSteps := rollupMixedStepResults(stepResults); len(rolledSteps) > 0 {
		merged["step_results"] = rolledSteps
	}
	if len(virtualUsers) > 0 {
		merged["virtual_users"] = limitAnySlice(virtualUsers, 200)
	}
	merged["failure_top"] = mergeMixedFailureTopWithScenarioReasons(merged, scenarioResults)
	if attribution := buildMixedFailureAttribution(merged, failureSamples); len(attribution) > 0 {
		merged["failure_attribution"] = attribution
	}
	merged["thresholds"] = evaluateMixedThresholds(merged, req)
	enrichRealBusinessMetricModel(merged)
	return merged
}

func enrichRealBusinessMetricModel(summary map[string]any) {
	if summary == nil {
		return
	}
	userStates := buildMixedUserStatesFromSummary(summary)
	actionMetrics := buildMixedActionMetricsFromSummary(summary)
	capacityModel := buildRealBusinessCapacityModel(summary, userStates, actionMetrics)
	summary["user_states"] = userStates
	summary["action_metrics"] = actionMetrics
	summary["capacity_model"] = capacityModel
	summary["metric_model"] = map[string]any{
		"user_states":     userStates,
		"journey_metrics": buildMixedJourneyMetricsFromSummary(summary),
		"action_metrics":  actionMetrics,
		"virtual_users":   limitAnySlice(sliceFromAny(summary["virtual_users"]), 200),
		"capacity_model":  capacityModel,
	}
}

func buildRealBusinessCapacityModel(summary map[string]any, userStates map[string]any, actionMetrics []any) map[string]any {
	configured := firstPositiveInt(intFromAny(summary["configured_concurrency"]), intFromAny(summary["worker_count"]), intFromAny(summary["total_users"]))
	ready := intFromAny(userStates["ready"])
	online := intFromAny(userStates["online"])
	failed := intFromAny(userStates["failed"])
	done := intFromAny(userStates["done"])
	total := firstPositiveInt(intFromAny(summary["total_users"]), configured)
	business := findRealBusinessActionMetric(actionMetrics, "business")
	businessSuccess := intFromAny(business["success"])
	businessFail := intFromAny(business["fail"])
	businessSamples := firstPositiveInt(intFromAny(business["samples"]), businessSuccess+businessFail)
	businessSuccessRate := 100.0
	if businessSamples > 0 {
		businessSuccessRate = float64(businessSuccess) * 100 / float64(businessSamples)
	}
	readyRate := 0.0
	if configured > 0 {
		readyRate = float64(ready) * 100 / float64(configured)
	}
	completionRate := 0.0
	if total > 0 {
		completionRate = float64(done) * 100 / float64(total)
	}
	reasons := []string{}
	if failed > 0 {
		reasons = append(reasons, fmt.Sprintf("失败用户 %d", failed))
	}
	if configured > 0 && readyRate < 95 {
		reasons = append(reasons, fmt.Sprintf("Ready率 %.2f%% < 95%%", readyRate))
	}
	if total > 0 && completionRate < 95 {
		reasons = append(reasons, fmt.Sprintf("完成率 %.2f%% < 95%%", completionRate))
	}
	if businessSamples > 0 && businessSuccessRate < 97 {
		reasons = append(reasons, fmt.Sprintf("业务成功率 %.2f%% < 97%%", businessSuccessRate))
	}
	passed := len(reasons) == 0
	capacityUsers := 0
	if passed {
		capacityUsers = configured
	}
	return map[string]any{
		"passed":                    passed,
		"capacity_users":            capacityUsers,
		"peak_concurrency":          configured,
		"max_online_users":          online,
		"max_ready_users":           ready,
		"completed_users":           done,
		"failed_users":              failed,
		"ready_rate":                readyRate,
		"completion_rate":           completionRate,
		"business_success_rate":     businessSuccessRate,
		"business_rps":              numberFromAny(business["rps"]),
		"business_avg_ms":           numberFromAny(business["avg_ms"]),
		"business_p95_ms":           numberFromAny(business["p95_ms"]),
		"business_p99_ms":           numberFromAny(business["p99_ms"]),
		"blocking_reasons":          reasons,
		"source":                    "metric_model",
		"capacity_formula":          "通过阈值时取压测模型目标并发；未通过时不输出稳定容量",
		"online_formula":            "登录/策略成功且隧道Ready，启用refresh时要求刷新成功的在线有效用户",
		"cumulative_journey_policy": "累计场景数只用于吞吐和完成量，不用于推导在线用户数",
	}
}

func findRealBusinessActionMetric(metrics []any, actionID string) map[string]any {
	for _, raw := range metrics {
		item := mapFromAny(raw)
		if stringFromAny(item["action_id"]) == actionID {
			return item
		}
	}
	return map[string]any{}
}

func writeMixedJourneySnapshot(outputDir string, summary map[string]any) {
	if strings.TrimSpace(outputDir) == "" || len(summary) == 0 {
		return
	}
	model := mapFromAny(summary["metric_model"])
	snapshot := map[string]any{
		"kind":                   "real_business_journey_snapshot",
		"generated_at":           time.Now().Format(time.RFC3339),
		"configured_concurrency": intFromAny(summary["configured_concurrency"]),
		"worker_count":           intFromAny(summary["worker_count"]),
		"active_workers":         intFromAny(summary["active_workers"]),
		"planned_duration_sec":   intFromAny(summary["planned_duration_sec"]),
		"remaining_sec":          intFromAny(summary["remaining_sec"]),
		"journey_attempts":       intFromAny(summary["journey_attempts"]),
		"journey_rounds":         intFromAny(summary["journey_rounds"]),
		"user_states":            firstNonEmptyMap(mapFromAny(model["user_states"]), mapFromAny(summary["user_states"])),
		"journey_metrics":        limitAnySlice(sliceFromAny(model["journey_metrics"]), 32),
		"action_metrics":         limitAnySlice(sliceFromAny(model["action_metrics"]), 64),
		"virtual_users":          limitAnySlice(firstNonEmptySlice(sliceFromAny(model["virtual_users"]), sliceFromAny(summary["virtual_users"])), 200),
		"capacity_model":         firstNonEmptyMap(mapFromAny(model["capacity_model"]), mapFromAny(summary["capacity_model"])),
		"failure_top":            limitAnySlice(sliceFromAny(summary["failure_top"]), 20),
		"failure_attribution":    limitAnySlice(sliceFromAny(summary["failure_attribution"]), 20),
	}
	if len(sliceFromAny(snapshot["action_metrics"])) == 0 {
		snapshot["action_metrics"] = limitAnySlice(sliceFromAny(summary["action_metrics"]), 32)
	}
	writeJSONFile(filepath.Join(outputDir, "journey_snapshot.json"), snapshot)
}

func writeMixedJourneyDebug(outputDir string, req MixedStartRequest, state *mixedStepChainState) {
	if strings.TrimSpace(outputDir) == "" || state == nil {
		return
	}
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	debug := map[string]any{
		"kind":             "real_business_journey_debug",
		"generated_at":     time.Now().Format(time.RFC3339),
		"scenario_id":      firstNonEmptyString(stringFromAny(scenario["id"]), "default"),
		"scenario_name":    firstNonEmptyString(stringFromAny(scenario["name"]), "真实业务场景"),
		"virtual_user":     state.virtualUser.snapshot(),
		"steps":            state.stepResults,
		"available_vars":   sortedBoolMapKeys(state.vars),
		"control_ready":    state.controlReady,
		"tunnel_ready":     state.tunnelReady,
		"failed_user":      state.failedUser,
		"context_path":     state.contextPath,
		"business_summary": state.businessSummary,
		"diagnostic_scope": "single_virtual_user",
		"capacity_counted": false,
	}
	writeJSONFile(filepath.Join(outputDir, "journey_debug.json"), debug)
}

func sortedBoolMapKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key, enabled := range values {
		if enabled {
			out = append(out, key)
		}
	}
	sort.Strings(out)
	return out
}

func firstNonEmptyMap(values ...map[string]any) map[string]any {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return map[string]any{}
}

func firstNonEmptySlice(values ...[]any) []any {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return nil
}

func limitAnySlice(values []any, limit int) []any {
	if limit <= 0 || len(values) == 0 {
		return nil
	}
	if len(values) <= limit {
		return values
	}
	return values[:limit]
}

func buildMixedUserStatesFromSummary(summary map[string]any) map[string]any {
	total := maxInt(0, intFromAny(summary["configured_concurrency"]))
	if total <= 0 {
		total = maxInt(0, intFromAny(summary["total_users"]))
	}
	failed := maxInt(0, intFromAny(summary["failed_users"]))
	done := maxInt(0, intFromAny(summary["completed_users"]))
	if total > 0 {
		failed = minInt(total, failed)
		done = minInt(maxInt(0, total-failed), done)
	}
	ready := maxInt(0, intFromAny(summary["peak_ready_clients"]))
	online := maxInt(0, intFromAny(summary["online_effective_current"]))
	if online <= 0 {
		online = maxInt(0, intFromAny(summary["online_effective_peak"]))
	}
	if online > total && total > 0 {
		online = total
	}
	if ready > total && total > 0 {
		ready = total
	}
	active := maxInt(0, total-done-failed)
	businessRunning := 0
	if stage := mapFromAny(mapFromAny(summary["stages"])["business"]); intFromAny(stage["success"])+intFromAny(stage["fail"]) > 0 {
		businessRunning = maxInt(0, minInt(active, ready))
	}
	return map[string]any{
		"pending":          0,
		"initializing":     maxInt(0, active-ready),
		"ready":            ready,
		"online":           online,
		"business_running": businessRunning,
		"cleanup":          0,
		"done":             done,
		"failed":           failed,
	}
}

func buildMixedJourneyMetricsFromSummary(summary map[string]any) []any {
	name := firstNonEmptyString(stringFromAny(summary["scenario_name"]), stringFromAny(summary["journey_type"]), "真实业务场景")
	total := maxInt(0, intFromAny(summary["total_users"]))
	completed := maxInt(0, intFromAny(summary["completed_users"]))
	failed := maxInt(0, intFromAny(summary["failed_users"]))
	successRate := 0.0
	if total > 0 {
		successRate = float64(completed) / float64(total) * 100
	}
	return []any{map[string]any{
		"journey_id":   firstNonEmptyString(stringFromAny(summary["scenario_id"]), "mixed"),
		"name":         name,
		"active":       maxInt(0, total-completed-failed),
		"completed":    completed,
		"failed":       failed,
		"success_rate": successRate,
		"avg_ms":       0,
		"p95_ms":       0,
		"p99_ms":       0,
	}}
}

func buildMixedActionMetricsFromSummary(summary map[string]any) []any {
	steps := sliceFromAny(summary["step_results"])
	if len(steps) > 0 {
		out := make([]any, 0, len(steps))
		for _, raw := range steps {
			step := mapFromAny(raw)
			success := intFromAny(step["success"])
			fail := intFromAny(step["fail"])
			if success == 0 && fail == 0 && boolFromAny(step["success"]) {
				success = 1
			}
			if success == 0 && fail == 0 && strings.EqualFold(stringFromAny(step["status"]), "failed") {
				fail = 1
			}
			out = append(out, map[string]any{
				"action_id":    firstNonEmptyString(stringFromAny(step["step_id"]), stringFromAny(step["action"])),
				"step_id":      step["step_id"],
				"action":       step["action"],
				"name":         firstNonEmptyString(stringFromAny(step["step_name"]), stringFromAny(step["action"])),
				"type":         step["type"],
				"stage":        step["stage"],
				"phase":        step["phase"],
				"run_mode":     step["run_mode"],
				"samples":      success + fail + intFromAny(step["skipped"]),
				"success":      success,
				"fail":         fail,
				"skipped":      intFromAny(step["skipped"]),
				"reason":       step["reason"],
				"missing_vars": step["missing_vars"],
				"rps":          numberFromAny(step["rps"]),
				"avg_ms":       numberFromAny(step["avg_ms"]),
				"p95_ms":       numberFromAny(step["p95_ms"]),
				"p99_ms":       numberFromAny(step["p99_ms"]),
			})
		}
		return out
	}
	stageMap := mapFromAny(summary["stages"])
	keys := []string{"login", "policy", "tunnel_ready", "refresh", "app_list", "business", "logout", "cleanup"}
	out := []any{}
	for _, key := range keys {
		stage := mapFromAny(stageMap[key])
		if len(stage) == 0 {
			continue
		}
		success := intFromAny(stage["success"])
		fail := intFromAny(stage["fail"])
		out = append(out, map[string]any{
			"action_id": key,
			"name":      realBusinessStageDisplayName(key),
			"type":      realBusinessStageActionType(key),
			"samples":   success + fail,
			"success":   success,
			"fail":      fail,
			"rps":       numberFromAny(stage["rps"]),
			"avg_ms":    numberFromAny(stage["avg_ms"]),
			"p95_ms":    numberFromAny(stage["p95_ms"]),
			"p99_ms":    numberFromAny(stage["p99_ms"]),
		})
	}
	return out
}

func realBusinessStageDisplayName(stage string) string {
	switch stage {
	case "login":
		return "客户端登录"
	case "policy":
		return "获取访问策略"
	case "tunnel_ready":
		return "隧道 Ready"
	case "refresh":
		return "refreshToken"
	case "app_list":
		return "应用列表"
	case "business":
		return "业务访问"
	case "logout":
		return "退出登录"
	case "cleanup":
		return "客户端清理"
	default:
		return stage
	}
}

func realBusinessStageActionType(stage string) string {
	switch stage {
	case "business":
		return "business"
	case "tunnel_ready":
		return "client"
	case "cleanup":
		return "cleanup"
	default:
		return "control"
	}
}

func rollupMixedStepResults(results []any) []any {
	if len(results) == 0 {
		return nil
	}
	type stepAgg struct {
		Index         int
		StepID        string
		StepName      string
		Action        string
		Stage         string
		Phase         string
		RunMode       string
		Schedule      any
		Type          string
		Asset         string
		AssetRef      any
		InputVars     []string
		OutputVars    []string
		FailurePolicy any
		Success       int
		Fail          int
		Skip          int
		MissingVars   map[string]bool
		Reasons       map[string]bool
	}
	order := []string{}
	byKey := map[string]*stepAgg{}
	for idx, raw := range results {
		step := mapFromAny(raw)
		key := firstNonEmptyString(stringFromAny(step["step_id"]), fmt.Sprintf("%03d-%s", intFromAny(step["index"]), stringFromAny(step["action"])))
		if key == "" {
			key = fmt.Sprintf("step-%d", idx+1)
		}
		agg := byKey[key]
		if agg == nil {
			agg = &stepAgg{
				Index:         intFromAny(step["index"]),
				StepID:        stringFromAny(step["step_id"]),
				StepName:      firstNonEmptyString(stringFromAny(step["step_name"]), stringFromAny(step["name"]), stringFromAny(step["action"])),
				Action:        stringFromAny(step["action"]),
				Stage:         stringFromAny(step["stage"]),
				Phase:         stringFromAny(step["phase"]),
				RunMode:       stringFromAny(step["run_mode"]),
				Schedule:      step["schedule"],
				Type:          stringFromAny(step["type"]),
				Asset:         stringFromAny(step["asset"]),
				AssetRef:      step["asset_ref"],
				InputVars:     stringSliceFromAny(step["input_vars"]),
				OutputVars:    stringSliceFromAny(step["output_vars"]),
				FailurePolicy: step["failure_policy"],
				MissingVars:   map[string]bool{},
				Reasons:       map[string]bool{},
			}
			if agg.Index <= 0 {
				agg.Index = len(order) + 1
			}
			byKey[key] = agg
			order = append(order, key)
		}
		status := strings.ToLower(strings.TrimSpace(stringFromAny(step["status"])))
		switch {
		case status == "skipped":
			agg.Skip++
		case boolFromAny(step["success"]) || status == "success":
			agg.Success++
		default:
			agg.Fail++
		}
		for _, name := range stringSliceFromAny(step["missing_vars"]) {
			if name != "" {
				agg.MissingVars[name] = true
			}
		}
		if reason := strings.TrimSpace(stringFromAny(step["reason"])); reason != "" {
			agg.Reasons[reason] = true
		}
	}
	sort.Slice(order, func(i, j int) bool {
		return byKey[order[i]].Index < byKey[order[j]].Index
	})
	out := make([]any, 0, len(order))
	for _, key := range order {
		agg := byKey[key]
		missing := sortedStringKeys(agg.MissingVars)
		reasons := sortedStringKeys(agg.Reasons)
		status := "success"
		if agg.Fail > 0 {
			status = "failed"
		} else if agg.Skip > 0 && agg.Success == 0 {
			status = "skipped"
		}
		out = append(out, map[string]any{
			"index":          agg.Index,
			"step_id":        agg.StepID,
			"step_name":      agg.StepName,
			"action":         agg.Action,
			"type":           agg.Type,
			"stage":          agg.Stage,
			"phase":          agg.Phase,
			"run_mode":       agg.RunMode,
			"schedule":       agg.Schedule,
			"status":         status,
			"success":        agg.Success,
			"fail":           agg.Fail,
			"skipped":        agg.Skip,
			"asset":          agg.Asset,
			"asset_ref":      agg.AssetRef,
			"input_vars":     agg.InputVars,
			"output_vars":    agg.OutputVars,
			"missing_vars":   missing,
			"failure_policy": agg.FailurePolicy,
			"reason":         strings.Join(firstNStrings(reasons, 5), "；"),
		})
	}
	return out
}

func buildMixedFailureAttribution(summary map[string]any, samples []any) []any {
	top := sliceFromAny(summary["failure_top"])
	if len(top) == 0 && len(samples) == 0 {
		return nil
	}
	sampleByStage := map[string]map[string]any{}
	for _, raw := range samples {
		sample := mapFromAny(raw)
		stage := firstNonEmptyString(stringFromAny(sample["stage"]), "unknown")
		if len(sampleByStage[stage]) == 0 {
			sampleByStage[stage] = sample
		}
	}
	rows := []any{}
	seen := map[string]bool{}
	for _, raw := range top {
		item := mapFromAny(raw)
		stage := firstNonEmptyString(stringFromAny(item["stage"]), "unknown")
		reason := firstNonEmptyString(stringFromAny(item["reason"]), stage)
		key := stage + "||" + reason
		if seen[key] {
			continue
		}
		seen[key] = true
		sample := sampleByStage[stage]
		rows = append(rows, map[string]any{
			"domain":           mixedFailureDomain(stage),
			"stage":            stage,
			"reason":           reason,
			"count":            intFromAny(item["count"]),
			"sample_user":      stringFromAny(sample["user"]),
			"sample_worker":    sample["worker"],
			"sample_iteration": sample["iteration"],
			"sample_namespace": stringFromAny(sample["namespace"]),
			"sample_interface": stringFromAny(sample["interface"]),
			"sample_url":       stringFromAny(sample["url"]),
			"sample_error":     firstNonEmptyString(stringFromAny(sample["error_msg"]), stringFromAny(sample["error"]), stringFromAny(sample["error_type"])),
			"evidence_file":    firstNonEmptyString(stringFromAny(sample["evidence_file"]), stringFromAny(sample["output_dir"])),
		})
	}
	sort.Slice(rows, func(i, j int) bool {
		return intFromAny(mapFromAny(rows[i])["count"]) > intFromAny(mapFromAny(rows[j])["count"])
	})
	return rows
}

func mixedFailureDomain(stage string) string {
	switch stage {
	case "login", "policy":
		return "control"
	case "tunnel_ready":
		return "client"
	case "business":
		return "business"
	case "refresh", "app_list", "logout":
		return "session"
	case "cleanup":
		return "cleanup"
	default:
		return "unknown"
	}
}

func sortedStringKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key := range values {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

func firstNStrings(values []string, limit int) []string {
	if limit <= 0 || len(values) <= limit {
		return values
	}
	return values[:limit]
}

func uniqueMixedFailureSamples(samples []any, limit int) []any {
	if limit <= 0 || len(samples) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]any, 0, minInt(limit, len(samples)))
	// Summaries are appended through the run; scan from the newest end so the
	// window keeps current failures during long runs, then restore chronological
	// order for the existing list contract.
	for i := len(samples) - 1; i >= 0; i-- {
		raw := samples[i]
		item := mapFromAny(raw)
		key := strings.Join([]string{
			stringFromAny(item["stage"]),
			stringFromAny(item["user"]),
			stringFromAny(item["namespace"]),
			stringFromAny(item["interface"]),
			stringFromAny(item["request"]),
			stringFromAny(item["error_type"]),
			stringFromAny(item["error_msg"]),
		}, "\x00")
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, raw)
		if len(out) >= limit {
			break
		}
	}
	for left, right := 0, len(out)-1; left < right; left, right = left+1, right-1 {
		out[left], out[right] = out[right], out[left]
	}
	return out
}

func latestAnySlice(values []any, limit int) []any {
	if limit <= 0 || len(values) == 0 {
		return nil
	}
	if len(values) <= limit {
		return append([]any(nil), values...)
	}
	return append([]any(nil), values[len(values)-limit:]...)
}

func extractMixedControlFailure(path string) string {
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 {
		return ""
	}
	lines := strings.Split(string(data), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if strings.Contains(line, "step=") && strings.Contains(line, " fail ") {
			return strings.TrimPrefix(line, "[debug] ")
		}
		if strings.Contains(line, "accessPolicy returned no usable wireguard data") {
			return strings.TrimPrefix(line, "[debug] ")
		}
		if strings.Contains(line, "[ERR]") || strings.Contains(strings.ToLower(line), "failed") {
			return line
		}
	}
	return ""
}

func mergeMixedFailureTopWithScenarioReasons(summary map[string]any, scenarioResults []any) []any {
	base := mixedFailureTop(summary)
	seen := map[string]bool{}
	failures := make([]any, 0, len(base))
	for _, item := range base {
		failure := mapFromAny(item)
		key := stringFromAny(failure["stage"]) + "||" + stringFromAny(failure["reason"])
		seen[key] = true
		failures = append(failures, item)
	}
	addFailure := func(stage, reason string, count int) {
		stage = firstNonEmptyString(strings.TrimSpace(stage), "unknown")
		reason = strings.TrimSpace(reason)
		if reason == "" || count <= 0 {
			return
		}
		key := stage + "||" + reason
		if seen[key] {
			return
		}
		seen[key] = true
		failures = append(failures, map[string]any{"stage": stage, "reason": reason, "count": count})
	}
	for _, raw := range scenarioResults {
		result := mapFromAny(raw)
		failed := maxInt(1, intFromAny(result["failed_users"]))
		if reason := strings.TrimSpace(stringFromAny(result["control_failure"])); reason != "" {
			addFailure("login", reason, failed)
			continue
		}
		for _, item := range sliceFromAny(result["failure_top"]) {
			failure := mapFromAny(item)
			count := intFromAny(failure["count"])
			if count <= 0 {
				count = failed
			}
			addFailure(stringFromAny(failure["stage"]), stringFromAny(failure["reason"]), count)
		}
	}
	sort.Slice(failures, func(i, j int) bool {
		return intFromAny(mapFromAny(failures[i])["count"]) > intFromAny(mapFromAny(failures[j])["count"])
	})
	return failures
}

func mixedFailureTop(summary map[string]any) []any {
	stageMap := mapFromAny(summary["stages"])
	labels := map[string]string{
		"login":        "登录失败",
		"policy":       "策略获取失败",
		"tunnel_ready": "客户端/隧道未Ready",
		"business":     "业务访问失败",
		"app_list":     "应用列表失败",
		"refresh":      "refreshToken失败",
		"logout":       "登出失败",
		"cleanup":      "清理失败",
	}
	failures := []any{}
	for key, raw := range stageMap {
		failed := intFromAny(mapFromAny(raw)["fail"])
		if failed <= 0 {
			continue
		}
		failures = append(failures, map[string]any{
			"stage":  key,
			"reason": firstNonEmptyString(labels[key], key),
			"count":  failed,
		})
	}
	sort.Slice(failures, func(i, j int) bool {
		return intFromAny(mapFromAny(failures[i])["count"]) > intFromAny(mapFromAny(failures[j])["count"])
	})
	return failures
}

func buildMixedSkeletonSummary(req MixedStartRequest) map[string]any {
	total := maxInt(1, req.Concurrency)
	stages := map[string]any{
		"login":        map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"policy":       map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"tunnel_ready": map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"cleanup":      map[string]any{"success": total, "fail": 0},
	}
	if boolFromAny(req.Business["enabled"]) {
		stages["business"] = map[string]any{"success": 0, "fail": 0, "rps": 0, "avg_ms": 0, "p95_ms": 0}
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		stages["refresh"] = map[string]any{"success": 0, "fail": 0}
	}
	if boolFromAny(req.Journey["app_list_poll"]) {
		stages["app_list"] = map[string]any{"success": 0, "fail": 0}
	}
	if boolFromAny(req.Journey["logout"]) {
		stages["logout"] = map[string]any{"success": total, "fail": 0}
	}
	return map[string]any{
		"kind":                     "mixed_journey",
		"journey_type":             stringFromAny(req.Journey["type"]),
		"total_users":              total,
		"started_users":            total,
		"completed_users":          0,
		"failed_users":             0,
		"configured_concurrency":   total,
		"worker_count":             total,
		"journey_attempts":         0,
		"cumulative_journeys":      0,
		"peak_online_users":        0,
		"online_effective_peak":    0,
		"online_effective_current": 0,
		"peak_ready_clients":       0,
		"stages":                   stages,
		"user_states":              buildMixedUserStatesFromSummary(map[string]any{"total_users": total, "started_users": total, "completed_users": 0, "failed_users": 0, "peak_ready_clients": 0, "online_effective_current": 0}),
		"action_metrics":           []any{},
		"metric_model":             map[string]any{"user_states": buildMixedUserStatesFromSummary(map[string]any{"total_users": total, "started_users": total, "completed_users": 0, "failed_users": 0, "peak_ready_clients": 0, "online_effective_current": 0}), "journey_metrics": []any{}, "action_metrics": []any{}},
		"failure_top":              []any{},
		"samples":                  []any{},
		"implementation":           "skeleton",
	}
}
