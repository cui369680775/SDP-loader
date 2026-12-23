package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
	"time"
)


func TestMixedStageWaitBudgetCoversPlannedDuration(t *testing.T) {
	if got := mixedStageWaitBudget("45s"); got < 45*time.Second {
		t.Fatalf("budget=%v must cover the planned duration", got)
	}
	if got := mixedStageWaitBudget(""); got < 30*time.Second {
		t.Fatalf("budget=%v for empty duration should keep a sane floor", got)
	}
	if got := mixedStageWaitBudget("garbage"); got <= 0 {
		t.Fatalf("budget=%v for unparsable duration", got)
	}
}

func TestReadMixedBusinessStageSummaryNeverReturnsNil(t *testing.T) {
	// A business stage that just started has no summary file yet; writing into
	// the nil map used to panic the whole Agent mid-journey.
	summary := readMixedBusinessStageSummary(t.TempDir())
	if summary == nil {
		t.Fatal("summary must never be nil")
	}
	summary["configured_business_work"] = true
}

func TestMixedObservationModeDefaultsToFormal(t *testing.T) {
	req := MixedStartRequest{RealBusiness: map[string]any{"enabled": true}}
	mode := mixedObservationMode(req)
	if mode != "formal" {
		t.Fatalf("mode = %q, want formal", mode)
	}
}

func TestContinuousBusinessActionUsesRequestDurationWhenUnset(t *testing.T) {
	plan := buildRealBusinessActionSchedulePlan(
		map[string]any{"action": "business_access", "run_mode": "continuous"},
		MixedStartRequest{Duration: "60s"},
		60,
	)
	if plan.DurationSec != 60 {
		t.Fatalf("continuous action duration = %d, want request duration 60", plan.DurationSec)
	}
}

func TestMixedStepChainReleaseHonorsDisabledLogout(t *testing.T) {
	job := &jobrunner.Job{ID: "release-disabled-logout", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	state := &mixedStepChainState{controlReady: true, controlOK: 1, contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl")}
	ensureMixedStepChainRelease(job, MixedStartRequest{Journey: map[string]any{"logout": false}}, state)
	if state.logoutOK != 0 || state.logoutFailed != 0 {
		t.Fatalf("disabled logout should not run: ok=%d failed=%d", state.logoutOK, state.logoutFailed)
	}
}

func TestRealBusinessFlowScenarioIsParsedBeforeExecution(t *testing.T) {
	job := &jobrunner.Job{ID: "flow", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	req := MixedStartRequest{
		Concurrency: 1,
		Journey:     map[string]any{},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"scenarios": []any{map[string]any{
				"id": "flow-scenario",
				"flow": map[string]any{
					"id": "root", "name": "根流程", "kind": "sequence", "enabled": true,
					"children": []any{map[string]any{"id": "pause", "name": "等待", "kind": "wait", "enabled": true, "waitSec": 0}},
				},
			}},
		},
	}
	(&Server{}).runMixedJourneyStepChain(job, req)
	data, err := os.ReadFile(filepath.Join(job.OutputDir, "summary.json"))
	if err != nil {
		t.Fatal(err)
	}
	var summary map[string]any
	if err := json.Unmarshal(data, &summary); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(job.LogLines, "\n"), "real business flow start root=root") {
		t.Fatalf("flow executor was not selected: %+v", job.LogLines)
	}
	if stringFromAny(summary["implementation"]) != "real_business_step_chain_v1" {
		t.Fatalf("unexpected flow summary: %+v", summary)
	}
}

func TestApplyRealBusinessScenarioReadsActionsAndIntervalFromFlow(t *testing.T) {
	req := MixedStartRequest{Journey: map[string]any{}, Business: map[string]any{}}
	scenario := map[string]any{
		"flow": map[string]any{
			"id": "root", "name": "在线保持", "kind": "sequence", "enabled": true,
			"children": []any{map[string]any{
				"id": "refresh", "name": "刷新令牌", "kind": "action", "enabled": true,
				"action": map[string]any{"action": "refresh_token", "schedule": map[string]any{"intervalSec": 20}},
			}},
		},
		// A flow must win over stale compatibility steps.
		"steps": []any{map[string]any{"action": "logout", "enabled": true}},
	}
	applyRealBusinessScenarioToMixedRequest(&req, scenario)
	if !boolFromAny(req.Journey["refresh_token"]) || stringFromAny(req.Journey["refresh_token_interval"]) != "20s" {
		t.Fatalf("flow refresh configuration not applied: %+v", req.Journey)
	}
	if boolFromAny(req.Journey["logout"]) {
		t.Fatalf("legacy steps must not override a configured flow: %+v", req.Journey)
	}
}

func TestEvaluateRealBusinessFlowCondition(t *testing.T) {
	vars := map[string]bool{"tunnelReady": true}
	matched, err := evaluateRealBusinessFlowCondition(vars, "tunnelReady == true")
	if err != nil || !matched {
		t.Fatalf("expected matching condition, got matched=%v err=%v", matched, err)
	}
	matched, err = evaluateRealBusinessFlowCondition(vars, "tunnelReady != true")
	if err != nil || matched {
		t.Fatalf("expected non-matching condition, got matched=%v err=%v", matched, err)
	}
}

func TestMixedObservationModeReadsRealBusinessConfig(t *testing.T) {
	req := MixedStartRequest{RealBusiness: map[string]any{"observation_mode": "sampled"}}
	mode := mixedObservationMode(req)
	if mode != "sampled" {
		t.Fatalf("mode = %q, want sampled", mode)
	}
}

func TestMixedSummaryIncludesReadyDiagnostics(t *testing.T) {
	d := newReadyDiagnostics("formal", 5)
	d.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{Agent: "201", User: "test1"})
	summary := map[string]any{"stages": map[string]any{}}
	attachReadyDiagnosticsSummary(summary, d)

	ready, ok := summary["ready_diagnostics"].(ReadyDiagnosticsSummary)
	if !ok {
		t.Fatalf("ready_diagnostics missing or wrong type: %#v", summary["ready_diagnostics"])
	}
	if ready.TotalFail != 1 || ready.ReasonTop[0].Reason != string(ReadyReasonHandshakeTimeout) {
		t.Fatalf("unexpected ready summary: %+v", ready)
	}
}

func TestReadyPreflightUsesSmallConcurrency(t *testing.T) {
	req := MixedStartRequest{Concurrency: 500, RealBusiness: map[string]any{"ready_preflight_users": 10}}
	got := mixedReadyPreflightUsers(req)
	if got != 10 {
		t.Fatalf("preflight users = %d, want 10", got)
	}
}

func TestRealBusinessSingleScenarioProducesStepResults(t *testing.T) {
	req := MixedStartRequest{
		Duration:    "10s",
		Concurrency: 3,
		Journey:     map[string]any{"type": "login_tunnel"},
		Control:     map[string]any{},
		WireGuard:   map[string]any{"namespace_prefix": "sdp-client", "interface_prefix": "wg-sdp"},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"assets_snapshot": map[string]any{
				"control_scenarios":  []any{map[string]any{"id": "login_full_chain", "name": "登录获取策略"}},
				"business_scenarios": []any{map[string]any{"id": "business-default", "name": "访问应用"}},
				"client_actions":     []any{map[string]any{"value": "create_namespace_client", "label": "创建客户端"}},
			},
			"scenarios": []any{map[string]any{
				"id":   "journey-a",
				"name": "登录后访问应用",
				"steps": []any{
					map[string]any{
						"id":          "login",
						"enabled":     true,
						"type":        "control",
						"action":      "login",
						"name":        "客户端登录",
						"asset_ref":   map[string]any{"kind": "control_scenario", "id": "login_full_chain"},
						"output_vars": []any{"token", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"},
					},
					map[string]any{
						"id":          "client",
						"enabled":     true,
						"type":        "client",
						"action":      "create_client",
						"name":        "创建客户端",
						"asset_ref":   map[string]any{"kind": "client_action", "id": "create_namespace_client"},
						"input_vars":  []any{"privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"},
						"output_vars": []any{"namespace", "wgInterface", "clientReady"},
					},
					map[string]any{
						"id":         "business",
						"enabled":    true,
						"type":       "business",
						"action":     "business_access",
						"name":       "访问应用",
						"asset_ref":  map[string]any{"kind": "business_scenario", "id": "business-default"},
						"input_vars": []any{"namespace", "wgInterface", "appList", "allowIps"},
						"config":     map[string]any{"businessScenarioIds": []any{"business-default"}, "durationSec": 10},
					},
				},
			}},
			"assignments": []any{map[string]any{"scenario_id": "journey-a", "concurrency": 3}},
		},
	}

	parts := buildMixedScenarioParts(req)
	if len(parts) != 1 {
		t.Fatalf("expected one scenario part, got %d", len(parts))
	}
	if parts[0].Concurrency != 3 {
		t.Fatalf("part concurrency = %d", parts[0].Concurrency)
	}
	if !boolFromAny(parts[0].Request.Business["enabled"]) {
		t.Fatalf("business stage should be enabled by business_access step")
	}

	summary := buildMixedJourneySummary(parts[0].Request, time.Now(), 3, 3, 3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, map[string]any{"business_rps": 12.5})
	steps := sliceFromAny(summary["step_results"])
	if len(steps) != 3 {
		t.Fatalf("expected 3 step results, got %d", len(steps))
	}
	last := mapFromAny(steps[2])
	if !boolFromAny(last["success"]) {
		t.Fatalf("business step should succeed: %+v", last)
	}
	if stringFromAny(last["asset"]) != "business-default" {
		t.Fatalf("unexpected business asset label: %+v", last["asset"])
	}
}

func TestRealBusinessStepResultsReportMissingVariables(t *testing.T) {
	req := MixedStartRequest{
		Concurrency: 1,
		Journey:     map[string]any{},
		Business:    map[string]any{"enabled": true},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"assets_snapshot": map[string]any{
				"business_scenarios": []any{map[string]any{"id": "business-default"}},
			},
			"scenarios": []any{map[string]any{
				"id":   "broken",
				"name": "缺少客户端变量",
				"steps": []any{map[string]any{
					"id":         "business",
					"enabled":    true,
					"type":       "business",
					"action":     "business_access",
					"asset_ref":  map[string]any{"kind": "business_scenario", "id": "business-default"},
					"input_vars": []any{"namespace"},
				}},
			}},
		},
	}
	summary := buildMixedJourneySummary(req, time.Now(), 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, nil)
	steps := sliceFromAny(summary["step_results"])
	if len(steps) != 1 {
		t.Fatalf("expected one step result, got %d", len(steps))
	}
	step := mapFromAny(steps[0])
	if boolFromAny(step["success"]) {
		t.Fatalf("step should fail because namespace variable is missing: %+v", step)
	}
	if len(stringSliceFromAny(step["missing_vars"])) != 1 {
		t.Fatalf("missing vars not reported: %+v", step)
	}
}

func TestRealBusinessScenarioWorkersRotateCSVUsersByIteration(t *testing.T) {
	req := MixedStartRequest{
		Duration:    "30s",
		RampUp:      "6s",
		Concurrency: 3,
		CSVContent:  "username,password,devId\ntest1,p1,dev1\ntest2,p2,dev2\ntest3,p3,dev3\ntest4,p4,dev4\ntest5,p5,dev5\ntest6,p6,dev6\n",
		Journey:     map[string]any{},
		Control:     map[string]any{},
		WireGuard:   map[string]any{"namespace_prefix": "sdp-client", "interface_prefix": "wg-sdp"},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"scenarios": []any{map[string]any{
				"id":   "journey-a",
				"name": "登录后访问应用",
				"steps": []any{map[string]any{
					"id":      "business",
					"enabled": true,
					"type":    "business",
					"action":  "business_access",
					"config":  map[string]any{"durationSec": 10},
				}},
			}},
			"assignments": []any{map[string]any{"scenario_id": "journey-a", "concurrency": 3}},
		},
	}
	parts := buildMixedScenarioParts(req)
	workers := buildMixedScenarioWorkers(req, parts)
	if len(workers) != 3 {
		t.Fatalf("expected 3 user workers, got %d", len(workers))
	}
	wantUsers := []string{"test1", "test2", "test3"}
	for i, worker := range workers {
		if worker.Part.Concurrency != 1 || worker.Part.Request.Concurrency != 1 {
			t.Fatalf("worker %d should represent one user thread: %+v", i+1, worker.Part)
		}
		firstCSV := mixedWorkerIterationCSVContent(worker.Part.Request.CSVContent, worker.CSVOffset, worker.WorkerCount, 1)
		if !strings.Contains(firstCSV, wantUsers[i]+",") {
			t.Fatalf("worker %d first iteration csv should contain %s, got %q", i+1, wantUsers[i], firstCSV)
		}
		for _, other := range wantUsers {
			if other != wantUsers[i] && strings.Contains(firstCSV, other+",") {
				t.Fatalf("worker %d first iteration csv leaked another user %s: %q", i+1, other, firstCSV)
			}
		}
		prefix := stringFromAny(worker.Part.Request.WireGuard["namespace_prefix"])
		if !strings.Contains(prefix, fmt.Sprintf("u%03d", i+1)) {
			t.Fatalf("worker %d namespace prefix should be unique, got %q", i+1, prefix)
		}
		ifacePrefix := stringFromAny(worker.Part.Request.WireGuard["interface_prefix"])
		if !strings.Contains(ifacePrefix, fmt.Sprintf("u%03d", i+1)) {
			t.Fatalf("worker %d interface prefix should be unique, got %q", i+1, ifacePrefix)
		}
		if intFromAny(worker.Part.Request.Business["concurrency"]) != 1 {
			t.Fatalf("worker %d business concurrency should be one user, got %+v", i+1, worker.Part.Request.Business["concurrency"])
		}
	}
	if workers[1].StartDelay <= workers[0].StartDelay || workers[2].StartDelay <= workers[1].StartDelay {
		t.Fatalf("ramp-up should stagger worker start delays: %v, %v, %v", workers[0].StartDelay, workers[1].StartDelay, workers[2].StartDelay)
	}
	secondRound := []string{
		mixedWorkerIterationCSVContent(workers[0].Part.Request.CSVContent, workers[0].CSVOffset, workers[0].WorkerCount, 2),
		mixedWorkerIterationCSVContent(workers[1].Part.Request.CSVContent, workers[1].CSVOffset, workers[1].WorkerCount, 2),
		mixedWorkerIterationCSVContent(workers[2].Part.Request.CSVContent, workers[2].CSVOffset, workers[2].WorkerCount, 2),
	}
	for i, want := range []string{"test4", "test5", "test6"} {
		if !strings.Contains(secondRound[i], want+",") {
			t.Fatalf("worker %d second iteration should rotate to %s, got %q", i+1, want, secondRound[i])
		}
	}
	wrapped := mixedWorkerIterationCSVContent(workers[0].Part.Request.CSVContent, workers[0].CSVOffset, workers[0].WorkerCount, 3)
	if !strings.Contains(wrapped, "test1,") {
		t.Fatalf("worker should wrap only after csv rows are exhausted, got %q", wrapped)
	}
}

func TestBuildMixedScenarioPartsSkipsDisabledAssignments(t *testing.T) {
	req := MixedStartRequest{
		Concurrency: 10,
		Journey:     map[string]any{},
		Control:     map[string]any{},
		WireGuard:   map[string]any{},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"scenarios": []any{
				map[string]any{"id": "journey-a", "name": "场景A", "steps": []any{}},
				map[string]any{"id": "journey-b", "name": "场景B", "steps": []any{}},
			},
			"assignments": []any{
				map[string]any{"scenario_id": "journey-a", "concurrency": 10, "enabled": true},
				map[string]any{"scenario_id": "journey-b", "concurrency": 10, "enabled": false},
			},
		},
	}
	parts := buildMixedScenarioParts(req)
	if len(parts) != 1 {
		t.Fatalf("disabled assignments should not produce scenario parts: %+v", parts)
	}
	if parts[0].ID != "journey-a" || parts[0].Name != "场景A" {
		t.Fatalf("unexpected selected part: %+v", parts[0])
	}
	ids, names := realBusinessSelectedScenarioMeta(parts[0].Request)
	if len(ids) != 1 || ids[0] != "journey-a" || names[0] != "场景A" {
		t.Fatalf("selected scenario meta should only contain enabled assignment: ids=%+v names=%+v", ids, names)
	}
}

func TestRealBusinessScenarioPartKeepsJourneyMode(t *testing.T) {
	req := MixedStartRequest{
		Duration:    "60s",
		Concurrency: 2,
		Journey:     map[string]any{},
		Control:     map[string]any{},
		WireGuard:   map[string]any{},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled": true,
			"scenarios": []any{map[string]any{
				"id":    "online-idle",
				"name":  "在线不操作",
				"mode":  "long_lived",
				"steps": []any{},
			}},
			"assignments": []any{map[string]any{"scenario_id": "online-idle", "concurrency": 2, "enabled": true}},
		},
	}
	parts := buildMixedScenarioParts(req)
	if len(parts) != 1 {
		t.Fatalf("expected one part, got %+v", parts)
	}
	if parts[0].Mode != "long_lived" {
		t.Fatalf("journey mode should be carried to worker part, got %+v", parts[0])
	}
	if !mixedScenarioPartLongLived(parts[0]) {
		t.Fatalf("long_lived part should use lifecycle runner")
	}
}

func TestRealBusinessStepResultCarriesLifecycleFields(t *testing.T) {
	step := map[string]any{
		"id":             "refresh",
		"name":           "保持在线会话",
		"type":           "control",
		"action":         "refresh_token",
		"phase":          "online",
		"run_mode":       "interval",
		"schedule":       map[string]any{"intervalSec": 15},
		"failure_policy": "retry_then_continue",
		"retry_policy":   map[string]any{"maxRetries": 1, "backoff": "fixed", "intervalSec": 2},
	}
	result := buildMixedStepExecutionResult(step, 0, "refresh", "online", "success", "", nil)
	if stringFromAny(result["phase"]) != "online" || stringFromAny(result["run_mode"]) != "interval" {
		t.Fatalf("lifecycle fields missing from step result: %+v", result)
	}
	if intFromAny(mapFromAny(result["schedule"])["intervalSec"]) != 15 {
		t.Fatalf("schedule should be carried in step result: %+v", result)
	}
	if stringFromAny(result["failure_policy"]) != "retry_then_continue" || intFromAny(mapFromAny(result["retry_policy"])["maxRetries"]) != 1 {
		t.Fatalf("retry/failure policy should be carried in step result: %+v", result)
	}
}

func TestRealBusinessMetricModelSummarizesUserStatesAndActions(t *testing.T) {
	req := MixedStartRequest{Concurrency: 10, Journey: map[string]any{"refresh_token": true}, Business: map[string]any{"enabled": true}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true}}
	summary := buildMixedJourneySummary(req, time.Now(), 10, 10, 8, 7, 1, 0, 0, 8, 0, 0, 0, 0, 0, map[string]any{"business_rps": 12.5, "avg_ms": 100, "p95_ms": 200})
	model := mapFromAny(summary["metric_model"])
	states := mapFromAny(model["user_states"])
	if intFromAny(states["ready"]) != 8 || intFromAny(states["online"]) != 8 {
		t.Fatalf("metric_model should expose ready/online states, got %+v", states)
	}
	actions := sliceFromAny(model["action_metrics"])
	if len(actions) == 0 {
		t.Fatalf("metric_model should expose action metrics: %+v", model)
	}
	foundBusiness := false
	for _, raw := range actions {
		item := mapFromAny(raw)
		if stringFromAny(item["action_id"]) == "business" {
			foundBusiness = true
			if numberFromAny(item["rps"]) <= 0 || numberFromAny(item["p95_ms"]) <= 0 {
				t.Fatalf("business action metric should carry rps/p95: %+v", item)
			}
		}
	}
	if !foundBusiness {
		t.Fatalf("business action metric not found: %+v", actions)
	}
	capacity := mapFromAny(model["capacity_model"])
	if boolFromAny(capacity["passed"]) {
		t.Fatalf("capacity should not pass when ready users are below configured concurrency: %+v", capacity)
	}
	if intFromAny(capacity["capacity_users"]) != 0 || intFromAny(capacity["peak_concurrency"]) != 10 {
		t.Fatalf("capacity model should separate peak and accepted capacity: %+v", capacity)
	}
}

func TestRealBusinessActionMetricsPreserveSkipAndReason(t *testing.T) {
	metrics := buildMixedActionMetricsFromSummary(map[string]any{
		"step_results": []any{map[string]any{
			"step_id":      "branch-download",
			"step_name":    "文件下载",
			"action":       "business_access",
			"type":         "business",
			"stage":        "business",
			"phase":        "business",
			"run_mode":     "once",
			"success":      0,
			"fail":         0,
			"skipped":      2,
			"reason":       "条件分支未命中",
			"missing_vars": []string{"downloadUrl"},
		}},
	})
	if len(metrics) != 1 {
		t.Fatalf("expected one action metric, got %+v", metrics)
	}
	metric := mapFromAny(metrics[0])
	if intFromAny(metric["skipped"]) != 2 || stringFromAny(metric["reason"]) != "条件分支未命中" {
		t.Fatalf("skip count and reason should be preserved: %+v", metric)
	}
	if stringFromAny(metric["phase"]) != "business" || stringFromAny(metric["run_mode"]) != "once" {
		t.Fatalf("action lifecycle should be preserved: %+v", metric)
	}
	if missing := stringSliceFromAny(metric["missing_vars"]); len(missing) != 1 || missing[0] != "downloadUrl" {
		t.Fatalf("missing vars should be preserved: %+v", metric)
	}
}

func TestMixedUserStatesDoNotUseCumulativeJourneysAsConcurrentUsers(t *testing.T) {
	states := buildMixedUserStatesFromSummary(map[string]any{
		"configured_concurrency":   300,
		"completed_users":          43839008,
		"failed_users":             0,
		"peak_ready_clients":       300,
		"online_effective_current": 300,
	})
	if got := intFromAny(states["done"]); got != 300 {
		t.Fatalf("done users = %d, want capped concurrent users 300; states=%+v", got, states)
	}
	if total := intFromAny(states["done"]) + intFromAny(states["failed"]); total > 300 {
		t.Fatalf("terminal user states must not exceed configured concurrency: %+v", states)
	}
}

func TestCompactLogModeFiltersVerboseRealBusinessLines(t *testing.T) {
	if jobrunner.ShouldKeepJobLogLine("compact", "step 1 start: 客户端登录 action=login") {
		t.Fatalf("compact log mode should filter per-step verbose lines")
	}
	if !jobrunner.ShouldKeepJobLogLine("compact", "[WARN] wireguard handshake timeout: configured=5 expected=5 handshake=0 timeout=10s") {
		t.Fatalf("compact log mode should keep actionable warnings")
	}
	if !jobrunner.ShouldKeepJobLogLine("debug", "step 1 start: 客户端登录 action=login") {
		t.Fatalf("debug log mode should keep verbose lines")
	}
}

func TestMixedJourneySnapshotCarriesLightweightMetricModel(t *testing.T) {
	dir := t.TempDir()
	summary := map[string]any{
		"configured_concurrency": 10,
		"worker_count":           10,
		"active_workers":         3,
		"planned_duration_sec":   60,
		"remaining_sec":          12,
		"journey_attempts":       10,
		"journey_rounds":         1,
		"metric_model": map[string]any{
			"user_states":     map[string]any{"ready": 8, "failed": 2},
			"journey_metrics": []any{map[string]any{"journey_id": "a", "completed": 8, "failed": 2}},
			"action_metrics":  []any{map[string]any{"action_id": "business", "rps": 12.5, "p95_ms": 200}},
			"virtual_users":   []any{map[string]any{"id": "vu-001-i001", "state": "online", "action": "refresh_token"}},
			"capacity_model":  map[string]any{"passed": false, "capacity_users": 0, "peak_concurrency": 10},
		},
		"failure_top": []any{map[string]any{"stage": "business", "reason": "timeout", "count": 2}},
	}
	writeMixedJourneySnapshot(dir, summary)
	b, err := os.ReadFile(filepath.Join(dir, "journey_snapshot.json"))
	if err != nil {
		t.Fatalf("snapshot should be written: %v", err)
	}
	var snapshot map[string]any
	if err := json.Unmarshal(b, &snapshot); err != nil {
		t.Fatalf("snapshot should be json: %v", err)
	}
	if stringFromAny(snapshot["kind"]) != "real_business_journey_snapshot" {
		t.Fatalf("unexpected snapshot kind: %+v", snapshot)
	}
	if intFromAny(mapFromAny(snapshot["user_states"])["ready"]) != 8 {
		t.Fatalf("snapshot should carry user states: %+v", snapshot)
	}
	actions := sliceFromAny(snapshot["action_metrics"])
	if len(actions) != 1 || numberFromAny(mapFromAny(actions[0])["p95_ms"]) != 200 {
		t.Fatalf("snapshot should carry action metrics: %+v", snapshot)
	}
	users := sliceFromAny(snapshot["virtual_users"])
	if len(users) != 1 || stringFromAny(mapFromAny(users[0])["state"]) != "online" {
		t.Fatalf("snapshot should carry sampled virtual users: %+v", snapshot)
	}
	if intFromAny(mapFromAny(snapshot["capacity_model"])["peak_concurrency"]) != 10 {
		t.Fatalf("snapshot should carry capacity model: %+v", snapshot)
	}
}

func TestRealBusinessCapacityModelPassesOnlyStableMetricModel(t *testing.T) {
	summary := map[string]any{
		"configured_concurrency": 5,
		"total_users":            5,
	}
	userStates := map[string]any{"ready": 5, "online": 5, "done": 5, "failed": 0}
	actions := []any{map[string]any{"action_id": "business", "samples": 5, "success": 5, "fail": 0, "rps": 10, "avg_ms": 30, "p95_ms": 50}}
	capacity := buildRealBusinessCapacityModel(summary, userStates, actions)
	if !boolFromAny(capacity["passed"]) || intFromAny(capacity["capacity_users"]) != 5 {
		t.Fatalf("stable metric model should produce capacity candidate: %+v", capacity)
	}
	if stringFromAny(capacity["cumulative_journey_policy"]) == "" {
		t.Fatalf("capacity model should document cumulative journey policy: %+v", capacity)
	}
}

func TestRealBusinessVirtualUserStateTransitions(t *testing.T) {
	req := MixedStartRequest{RealBusiness: map[string]any{
		"__worker_index":    7,
		"__iteration":       2,
		"__virtual_user_id": "vu-007-i002",
		"scenarios":         []any{map[string]any{"id": "journey-a", "name": "在线用户"}},
	}}
	vu := newRealBusinessVirtualUser(req)
	if vu.ID != "vu-007-i002" || vu.State != "pending" || vu.ScenarioID != "journey-a" {
		t.Fatalf("virtual user baseline mismatch: %+v", vu)
	}
	vu.transition(realBusinessVirtualUserStateForAction("wait_ready", "init"), "init", "wait_ready", "等待隧道 Ready", "")
	if vu.State != "initializing" {
		t.Fatalf("wait_ready should start in initializing, got %+v", vu)
	}
	vu.transition(realBusinessVirtualUserStateAfterAction("wait_ready", "init"), "init", "wait_ready", "等待隧道 Ready", "")
	if vu.State != "ready" {
		t.Fatalf("wait_ready success should mark ready, got %+v", vu)
	}
	vu.transition(realBusinessVirtualUserStateForAction("business_access", "business"), "business", "business_access", "访问应用", "")
	if vu.State != "business_running" {
		t.Fatalf("business action should mark business_running, got %+v", vu)
	}
	vu.transition("failed", "business", "business_access", "访问应用", "timeout")
	snap := vu.snapshot()
	if stringFromAny(snap["state"]) != "failed" || stringFromAny(snap["reason"]) != "timeout" {
		t.Fatalf("snapshot should expose failed reason: %+v", snap)
	}
}

func TestRealBusinessActionSchedulePlanNormalizesIntervalAndRounds(t *testing.T) {
	req := MixedStartRequest{
		Duration: "60s",
		Journey:  map[string]any{"refresh_token_interval": "15s"},
		Business: map[string]any{},
	}
	step := map[string]any{
		"action":   "refresh_token",
		"run_mode": "interval",
		"schedule": map[string]any{"maxTimes": 3},
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Duration))
	if plan.IntervalSec != 15 || plan.DurationSec != 60 || plan.MaxTimes != 3 {
		t.Fatalf("schedule plan mismatch: %+v", plan)
	}
	if rounds := realBusinessScheduleRounds(plan); rounds != 3 {
		t.Fatalf("rounds should be limited by maxTimes, got %d from %+v", rounds, plan)
	}
}

func TestRealBusinessActionSchedulePlanReadsBusinessDuration(t *testing.T) {
	req := MixedStartRequest{Business: map[string]any{}, WireGuard: map[string]any{}, Timeout: "9s"}
	step := map[string]any{
		"action":   "business_access",
		"run_mode": "continuous",
		"schedule": map[string]any{"durationSec": 45},
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, 10)
	if plan.DurationSec != 45 {
		t.Fatalf("business duration should come from schedule, got %+v", plan)
	}
	if plan.WaitTimeoutSec != 9 {
		t.Fatalf("wait timeout should fall back to request timeout, got %+v", plan)
	}
}

func TestRealBusinessActionSchedulePlanSupportsAppListSchedule(t *testing.T) {
	req := MixedStartRequest{
		Duration: "120s",
		Journey:  map[string]any{"app_list_poll_interval": "20s"},
		Business: map[string]any{"duration": "90s"},
	}
	step := map[string]any{
		"action":   "app_list",
		"run_mode": "interval",
		"schedule": map[string]any{"maxTimes": 4},
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, firstPositiveInt(secondsFromAny(req.Business["duration"]), secondsFromAny(req.Duration)))
	if plan.IntervalSec != 20 || plan.DurationSec != 90 || plan.MaxTimes != 4 {
		t.Fatalf("app_list schedule should use journey interval and business duration, got %+v", plan)
	}
	if rounds := realBusinessScheduleRounds(plan); rounds != 4 {
		t.Fatalf("app_list rounds should be capped by maxTimes, got %d from %+v", rounds, plan)
	}
}

func TestRealBusinessActionSchedulePlanSupportsWaitReadyTimeout(t *testing.T) {
	req := MixedStartRequest{
		Timeout:   "10s",
		WireGuard: map[string]any{"ready_timeout": "15s"},
	}
	step := map[string]any{
		"action":   "wait_ready",
		"run_mode": "wait_until",
		"schedule": map[string]any{"waitTimeoutSec": 45},
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Timeout))
	if plan.WaitTimeoutSec != 45 {
		t.Fatalf("wait_ready should prefer schedule waitTimeoutSec, got %+v", plan)
	}
}

func TestMixedJourneyDebugWritesStepAndVariableSnapshot(t *testing.T) {
	dir := t.TempDir()
	req := MixedStartRequest{RealBusiness: map[string]any{"scenarios": []any{map[string]any{"id": "journey-a", "name": "调试旅程"}}}}
	state := &mixedStepChainState{
		vars:         map[string]bool{"token": true, "unused": false, "allowIps": true},
		controlReady: true,
		tunnelReady:  true,
		contextPath:  filepath.Join(dir, "user_contexts.jsonl"),
		virtualUser:  newRealBusinessVirtualUser(req),
		stepResults: []any{map[string]any{
			"step_id":    "login",
			"step_name":  "登录",
			"status":     "success",
			"input_vars": []any{"username"},
		}},
	}
	writeMixedJourneyDebug(dir, req, state)
	b, err := os.ReadFile(filepath.Join(dir, "journey_debug.json"))
	if err != nil {
		t.Fatalf("journey debug should be written: %v", err)
	}
	var debug map[string]any
	if err := json.Unmarshal(b, &debug); err != nil {
		t.Fatalf("journey debug should be json: %v", err)
	}
	if stringFromAny(debug["kind"]) != "real_business_journey_debug" || boolFromAny(debug["capacity_counted"]) {
		t.Fatalf("debug metadata mismatch: %+v", debug)
	}
	vars := stringSliceFromAny(debug["available_vars"])
	if strings.Join(vars, ",") != "allowIps,token" {
		t.Fatalf("debug should expose sorted enabled vars only, got %+v", vars)
	}
	if len(sliceFromAny(debug["steps"])) != 1 {
		t.Fatalf("debug should carry step result: %+v", debug)
	}
}

func TestMixedIterationWireGuardRequestUsesUniqueWorkerIterationNames(t *testing.T) {
	req := MixedStartRequest{
		WireGuard: map[string]any{"namespace_prefix": "sdp-client-real-login-business-logout", "interface_prefix": "wg-sdp"},
	}
	first := mixedIterationWireGuardRequest(req, 58, 1)
	second := mixedIterationWireGuardRequest(req, 58, 2)
	firstNS := stringFromAny(first.WireGuard["namespace_prefix"])
	secondNS := stringFromAny(second.WireGuard["namespace_prefix"])
	if firstNS == secondNS {
		t.Fatalf("iteration namespace prefixes should differ: %q", firstNS)
	}
	if !strings.Contains(firstNS, "w058-i001") || !strings.Contains(secondNS, "w058-i002") {
		t.Fatalf("namespace prefixes should include worker and iteration: %q / %q", firstNS, secondNS)
	}
	firstIface := stringFromAny(first.WireGuard["interface_prefix"])
	secondIface := stringFromAny(second.WireGuard["interface_prefix"])
	if firstIface == secondIface {
		t.Fatalf("iteration interface prefixes should differ: %q", firstIface)
	}
	if len(firstIface) > 11 || len(secondIface) > 11 {
		t.Fatalf("interface prefix must leave room for client index: %q / %q", firstIface, secondIface)
	}
	if got := stringFromAny(req.WireGuard["namespace_prefix"]); got != "sdp-client-real-login-business-logout" {
		t.Fatalf("original request should not be mutated, got %q", got)
	}
}

func TestPrepareMixedControlScenarioContentOverridesRuntimeFields(t *testing.T) {
	raw := `{"host":"192.168.91.249","csv":".\\users-platform-password.csv","duration":"5s","concurrency":50,"timeout":"10s","precheck":true,"accessPolicyRps":10,"phases":[{"name":"steady","duration":"30s","concurrency":50}]}`
	out := prepareMixedControlScenarioContent(raw, "/opt/quic-remote/remote-jobs/job/users.csv", 1, "8s", "8s", true)
	m := map[string]any{}
	if err := json.Unmarshal([]byte(out), &m); err != nil {
		t.Fatalf("prepared scenario should remain json: %v\n%s", err, out)
	}
	if got := stringFromAny(m["csv"]); got != "/opt/quic-remote/remote-jobs/job/users.csv" {
		t.Fatalf("csv not overridden: %q", got)
	}
	if got := intFromAny(m["concurrency"]); got != 1 {
		t.Fatalf("concurrency not overridden: %d", got)
	}
	if got := stringFromAny(m["duration"]); got != "8s" {
		t.Fatalf("duration not overridden: %q", got)
	}
	if got := stringFromAny(m["wireguardEndpoint"]); got != "192.168.91.249:60002" {
		t.Fatalf("wireguardEndpoint not defaulted: %q", got)
	}
	if _, ok := m["phases"]; ok {
		t.Fatalf("single execution should remove phases: %+v", m["phases"])
	}
	if boolFromAny(m["precheck"]) {
		t.Fatalf("single execution should disable precheck")
	}
}

func TestRealBusinessStagedBuildsSeparateStageWorkers(t *testing.T) {
	req := MixedStartRequest{
		Duration:    "99s",
		Concurrency: 5,
		CSVContent:  "username,password,devId\ntest1,p1,dev1\ntest2,p2,dev2\ntest3,p3,dev3\ntest4,p4,dev4\ntest5,p5,dev5\n",
		Journey:     map[string]any{},
		Control:     map[string]any{},
		WireGuard:   map[string]any{"namespace_prefix": "sdp-client"},
		Business:    map[string]any{},
		Thresholds:  map[string]any{},
		RealBusiness: map[string]any{
			"enabled":   true,
			"load_mode": "staged",
			"scenarios": []any{
				map[string]any{"id": "journey-a", "name": "场景A", "steps": []any{map[string]any{"id": "business", "enabled": true, "type": "business", "action": "business_access", "config": map[string]any{"durationSec": 1}}}},
				map[string]any{"id": "journey-b", "name": "场景B", "steps": []any{map[string]any{"id": "business", "enabled": true, "type": "business", "action": "business_access", "config": map[string]any{"durationSec": 1}}}},
			},
			"assignments": []any{map[string]any{"scenario_id": "journey-a", "concurrency": 5}},
			"stages": []any{
				map[string]any{
					"id": "warmup", "name": "预热", "duration_sec": 10, "concurrency": 2,
					"assignments": []any{map[string]any{"scenario_id": "journey-a", "concurrency": 2, "enabled": true}},
				},
				map[string]any{
					"id": "steady", "name": "稳态", "duration_sec": 20, "concurrency": 5,
					"assignments": []any{
						map[string]any{"scenario_id": "journey-a", "concurrency": 3, "enabled": true},
						map[string]any{"scenario_id": "journey-b", "concurrency": 2, "enabled": true},
					},
				},
			},
		},
	}
	if parts := buildMixedScenarioParts(req); len(parts) != 0 {
		t.Fatalf("outer staged request should not build ordinary parts, got %d", len(parts))
	}
	stages := buildMixedScenarioStages(req)
	if len(stages) != 2 {
		t.Fatalf("expected two stages, got %d", len(stages))
	}
	if stages[0].DurationSec != 10 || stages[0].Concurrency != 2 || len(buildMixedScenarioWorkers(stages[0].Request, stages[0].Parts)) != 2 {
		t.Fatalf("unexpected warmup stage: %+v", stages[0])
	}
	if stages[1].DurationSec != 20 || stages[1].Concurrency != 5 || len(buildMixedScenarioWorkers(stages[1].Request, stages[1].Parts)) != 5 {
		t.Fatalf("unexpected steady stage: %+v", stages[1])
	}
	if len(stages[1].Parts) != 2 || stages[1].Parts[0].Concurrency != 3 || stages[1].Parts[1].Concurrency != 2 {
		t.Fatalf("steady stage should keep scenario concurrency split: %+v", stages[1].Parts)
	}
}

func TestRealBusinessStagedSummaryKeepsLoadStages(t *testing.T) {
	req := MixedStartRequest{Concurrency: 5, Journey: map[string]any{}, Business: map[string]any{}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true, "load_mode": "staged"}}
	summaries := []map[string]any{
		{"load_stage_id": "warmup", "load_stage_name": "预热", "load_stage_index": 1, "load_stage_duration_sec": 10, "load_stage_concurrency": 2, "total_users": 2, "completed_users": 2, "failed_users": 0, "peak_online_users": 2, "peak_ready_clients": 2, "stages": map[string]any{"login": map[string]any{"success": 2, "fail": 0}}},
		{"load_stage_id": "steady", "load_stage_name": "稳态", "load_stage_index": 2, "load_stage_duration_sec": 20, "load_stage_concurrency": 5, "total_users": 5, "completed_users": 4, "failed_users": 1, "peak_online_users": 5, "peak_ready_clients": 4, "stages": map[string]any{"login": map[string]any{"success": 4, "fail": 1}}},
	}
	merged := mergeMixedScenarioStageSummaries(req, time.Now(), summaries)
	if stringFromAny(merged["kind"]) != "mixed_journey_staged" {
		t.Fatalf("unexpected kind: %+v", merged["kind"])
	}
	if intFromAny(merged["configured_concurrency"]) != 5 || intFromAny(merged["planned_duration_sec"]) != 30 {
		t.Fatalf("unexpected staged plan fields: %+v", merged)
	}
	if stages := sliceFromAny(merged["load_stages"]); len(stages) != 2 {
		t.Fatalf("expected stage summaries, got %+v", merged["load_stages"])
	}
}

func TestRealBusinessBusinessStepRequiresTunnelReady(t *testing.T) {
	job := &jobrunner.Job{ID: "test-step", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	req := MixedStartRequest{Concurrency: 1, Journey: map[string]any{}, Business: map[string]any{"enabled": true}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true, "__single_execution": true}}
	state := &mixedStepChainState{
		started:      time.Now(),
		vars:         initialRealBusinessVars(),
		controlOK:    1,
		policyOK:     1,
		controlReady: true,
		contextPath:  filepath.Join(job.OutputDir, "user_contexts.jsonl"),
	}
	for _, name := range realBusinessStageOutputVars("login") {
		state.vars[name] = true
	}
	for _, name := range realBusinessStageOutputVars("policy") {
		state.vars[name] = true
	}
	step := map[string]any{
		"id":             "business",
		"enabled":        true,
		"type":           "business",
		"action":         "business_access",
		"name":           "访问应用",
		"input_vars":     []any{"allowIps"},
		"failure_policy": "stop_user",
	}
	server := &Server{}
	if server.runMixedJourneyStep(job, req, state, step, 0) {
		t.Fatalf("business step should not run before tunnel ready")
	}
	if state.businessFailed != 0 || state.businessOK != 0 {
		t.Fatalf("blocked business step should not be counted as business failure: ok=%d failed=%d", state.businessOK, state.businessFailed)
	}
	if !state.failedUser || len(state.stepResults) != 1 {
		t.Fatalf("blocked step should mark user failed and record result: %+v", state)
	}
	result := mapFromAny(state.stepResults[0])
	if stringFromAny(result["stage"]) != "business" || !strings.Contains(stringFromAny(result["reason"]), "隧道未 Ready") {
		t.Fatalf("unexpected step result: %+v", result)
	}
}

func TestMixedWireGuardBusinessProbeUrlIsAcceptedInRequest(t *testing.T) {
	req := MixedStartRequest{
		WireGuard: map[string]any{
			"ready_mode":         "business_probe",
			"business_probe_url": "https://10.0.0.10/health",
		},
	}
	if got := stringFromAny(req.WireGuard["business_probe_url"]); got != "https://10.0.0.10/health" {
		t.Fatalf("business_probe_url should round-trip in request, got %q", got)
	}
}

func TestValidateBusinessRuntimeFieldsTreatsNumericDurationAsSeconds(t *testing.T) {
	req := BusinessStartRequest{
		Duration:        "1",
		Timeout:         "5",
		Concurrency:     1,
		ScenarioContent: "{}",
	}
	if err := validateWireGuardClientsBusinessStart(&req); err != nil {
		t.Fatalf("numeric duration should be accepted as seconds: %v", err)
	}
	if req.Duration != "1s" || req.Timeout != "5s" {
		t.Fatalf("numeric durations should be normalized to seconds, got duration=%q timeout=%q", req.Duration, req.Timeout)
	}
}

func TestBusinessSummaryFailureRejectsConfiguredZeroRequestRun(t *testing.T) {
	summary := map[string]any{
		"configured_business_work": true,
		"total_requests":           0,
		"failed_count":             0,
	}
	failed, reason := businessSummaryFailure(summary)
	if failed != 1 || !strings.Contains(reason, "zero requests") {
		t.Fatalf("configured zero-request business run should fail, got failed=%d reason=%q", failed, reason)
	}
	if !businessScenarioContentHasWork(`{"interfaces":[{"id":"home"}],"scenarios":[{"id":"s","steps":[{"interface_id":"home","enabled":true}]}]}`) {
		t.Fatalf("scenario content with enabled interface should be detected as configured work")
	}
}

func TestFirstBusinessProbeURLFromScenarioContentUsesSelectedBusinessInterface(t *testing.T) {
	content := `{
		"interfaces": [
			{"id":"default","url":"http://192.168.91.203:10022/index_128.html"},
			{"id":"fallback","url":"https://10.0.0.10/"}
		],
		"scenarios": [
			{"id":"s1","steps":[{"interface_id":"default","enabled":true}]}
		]
	}`
	got := firstBusinessProbeURLFromScenarioContent(content)
	if got != "http://192.168.91.203:10022/index_128.html" {
		t.Fatalf("probe url = %q", got)
	}
}

func TestRealBusinessStepBlocksOnMissingInputVars(t *testing.T) {
	job := &jobrunner.Job{ID: "test-missing-var", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	req := MixedStartRequest{Concurrency: 1, Journey: map[string]any{}, Business: map[string]any{}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true, "__single_execution": true}}
	state := &mixedStepChainState{started: time.Now(), vars: initialRealBusinessVars(), contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl")}
	step := map[string]any{
		"id":             "client",
		"enabled":        true,
		"type":           "client",
		"action":         "create_client",
		"name":           "创建客户端",
		"input_vars":     []any{"privateKey", "allowIps"},
		"failure_policy": "stop_user",
	}
	server := &Server{}
	if server.runMixedJourneyStep(job, req, state, step, 0) {
		t.Fatalf("step should fail when required vars are missing")
	}
	result := mapFromAny(state.stepResults[0])
	missing := stringSliceFromAny(result["missing_vars"])
	if len(missing) != 2 || missing[0] != "privateKey" || missing[1] != "allowIps" {
		t.Fatalf("missing vars not reported: %+v", result)
	}
}

func TestRealBusinessMissingVarsAfterUpstreamFailureAreSkipped(t *testing.T) {
	job := &jobrunner.Job{ID: "test-upstream-skip", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	req := MixedStartRequest{Concurrency: 1, Journey: map[string]any{}, Business: map[string]any{}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true, "__single_execution": true}}
	state := &mixedStepChainState{started: time.Now(), vars: initialRealBusinessVars(), failedUser: true, contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl")}
	step := map[string]any{
		"id":         "client",
		"enabled":    true,
		"type":       "client",
		"action":     "create_client",
		"name":       "创建客户端",
		"input_vars": []any{"privateKey", "allowIps"},
	}
	server := &Server{}
	if server.runMixedJourneyStep(job, req, state, step, 0) {
		t.Fatalf("step should not run when upstream failed")
	}
	result := mapFromAny(state.stepResults[0])
	if stringFromAny(result["status"]) != "skipped" || !strings.Contains(stringFromAny(result["reason"]), "上游动作失败") {
		t.Fatalf("expected skipped upstream result, got %+v", result)
	}
}

func TestRealBusinessCleanupWithoutClientsIsSkipped(t *testing.T) {
	job := &jobrunner.Job{ID: "test-cleanup-skip", Status: "running", OutputDir: t.TempDir(), StartedAt: time.Now()}
	req := MixedStartRequest{Concurrency: 1, Journey: map[string]any{}, Business: map[string]any{}, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true, "__single_execution": true}}
	state := &mixedStepChainState{started: time.Now(), vars: initialRealBusinessVars(), failedUser: true, contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl")}
	step := map[string]any{
		"id":      "cleanup",
		"enabled": true,
		"type":    "client",
		"action":  "cleanup_client",
		"name":    "清理客户端",
	}
	server := &Server{}
	if server.runMixedJourneyStep(job, req, state, step, 0) {
		t.Fatalf("cleanup step should be skipped when no client was created")
	}
	if state.cleanupFailed != 0 || state.cleanupOK != 0 {
		t.Fatalf("skipped cleanup should not be counted: ok=%d failed=%d", state.cleanupOK, state.cleanupFailed)
	}
	result := mapFromAny(state.stepResults[0])
	if stringFromAny(result["status"]) != "skipped" || !strings.Contains(stringFromAny(result["reason"]), "没有已创建客户端") {
		t.Fatalf("expected skipped cleanup result, got %+v", result)
	}
}

func TestMixedHandshakeReadyRequiresLatestHandshake(t *testing.T) {
	health := []WireGuardClientHealth{
		{Ready: true, LatestHandshakeUnix: 0},
		{Ready: true, LatestHandshakeUnix: time.Now().Unix()},
		{Ready: false, LatestHandshakeUnix: time.Now().Unix()},
	}
	if got := countHandshakeReadyWireGuardClients(health); got != 1 {
		t.Fatalf("handshake ready count = %d, want 1", got)
	}
}

func TestMixedWorkerNamespacePrefixPreservesWorkerSuffixWhenLong(t *testing.T) {
	prefix := shortWireGuardNamespacePrefix("sdp-client-real-login-business-logout", 15)
	if !strings.Contains(prefix, "u015") {
		t.Fatalf("worker suffix should be preserved, got %q", prefix)
	}
	if len(prefix) > 28 {
		t.Fatalf("namespace prefix should leave room for instance suffix, got len=%d prefix=%q", len(prefix), prefix)
	}
	instanceName := fmt.Sprintf("%s-%03d", prefix, 1)
	if len(instanceName) > 32 {
		t.Fatalf("final namespace should fit sanitizeLinuxName limit, got len=%d name=%q", len(instanceName), instanceName)
	}
}

func TestBusinessSummaryFailureUsesRequestFailures(t *testing.T) {
	summary := map[string]any{
		"failed_count": 3,
		"failure_samples": []any{map[string]any{
			"interface":   "访问128_index",
			"status_code": 404,
			"error_msg":   "unexpected http status 404",
		}},
	}
	failed, reason := businessSummaryFailure(summary)
	if failed != 3 {
		t.Fatalf("failed = %d", failed)
	}
	for _, want := range []string{"访问128_index", "HTTP 404", "unexpected http status 404"} {
		if !strings.Contains(reason, want) {
			t.Fatalf("reason %q should contain %q", reason, want)
		}
	}
}

func TestMixedBusinessStageRequestFailuresDoNotBecomeRequestSizedUserFailures(t *testing.T) {
	summary := map[string]any{
		"failed_count": 50,
		"failure_samples": []any{map[string]any{
			"interface":   "访问128_index",
			"status_code": 404,
			"error_msg":   "unexpected http status 404",
		}},
		"wireguard_clients_business": map[string]any{"done": 6, "failed": 0},
	}
	done, failed := mixedBusinessStageClientCounts(summary, 6, "done")
	if done != 5 || failed != 1 {
		t.Fatalf("request failures should mark one affected client, not 50 users: done=%d failed=%d", done, failed)
	}
	if intFromAny(summary["failed_count"]) != 50 {
		t.Fatalf("request failed_count should remain available for business error metrics")
	}
}

func TestFindMixedBusinessP95IgnoresAllFailedGroups(t *testing.T) {
	summary := map[string]any{
		"business_interfaces": map[string]any{
			"bad":  map[string]any{"success": 0, "fail": 50, "p95_ms": 30002},
			"good": map[string]any{"success": 10, "fail": 0, "p95_ms": 14},
		},
	}
	if got := findMixedBusinessP95(summary); got != 14 {
		t.Fatalf("p95 should use successful business latency only, got %.2f", got)
	}
}

func TestMergeBusinessGroupMapsIgnoresLatencyFromAllFailedGroups(t *testing.T) {
	dst := map[string]any{}
	mergeBusinessGroupMaps(dst, map[string]any{"访问": map[string]any{"success": 0, "fail": 50, "p95_ms": 30002}})
	mergeBusinessGroupMaps(dst, map[string]any{"访问": map[string]any{"success": 10, "fail": 0, "p95_ms": 14}})
	group := mapFromAny(dst["访问"])
	if got := int64FromAny(group["p95_ms"]); got != 14 {
		t.Fatalf("merged p95 should ignore all-failed latency sentinel, got %d group=%+v", got, group)
	}
}

func TestMergeMixedFailureTopPreservesScenarioFailureStage(t *testing.T) {
	summary := map[string]any{
		"stages": map[string]any{
			"business": map[string]any{"success": 0, "fail": 6},
			"login":    map[string]any{"success": 6, "fail": 0},
		},
	}
	merged := mergeMixedFailureTopWithScenarioReasons(summary, []any{map[string]any{
		"failed_users": 6,
		"failure_top":  []any{map[string]any{"stage": "business", "reason": "业务访问失败", "count": 6}},
	}})
	for _, raw := range merged {
		item := mapFromAny(raw)
		if stringFromAny(item["reason"]) == "业务访问失败" && stringFromAny(item["stage"]) == "login" {
			t.Fatalf("business failure should not be reclassified as login: %+v", merged)
		}
	}
}

func TestBuildMixedJourneySummaryRollsUpBusinessFailureSamples(t *testing.T) {
	businessSummary := map[string]any{
		"failed_count": 1,
		"failure_samples": []any{map[string]any{
			"interface":  "访问应用",
			"error_type": "transport",
			"error_msg":  "context deadline exceeded",
		}},
		"wireguard_clients_business": map[string]any{
			"results": []any{map[string]any{
				"user":       "test1",
				"namespace":  "sdp-client-001",
				"output_dir": "/tmp/job/business/sdp-client-001",
				"error":      "context deadline exceeded",
			}},
		},
	}
	req := MixedStartRequest{
		Concurrency: 1,
		Business:    map[string]any{"enabled": true},
	}
	summary := buildMixedJourneySummary(req, time.Now(), 1, 1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, businessSummary)
	samples := sliceFromAny(summary["failure_samples"])
	if len(samples) != 1 {
		t.Fatalf("failure samples should roll up to mixed summary, got %+v", summary)
	}
	first := mapFromAny(samples[0])
	for key, want := range map[string]string{
		"stage":      "business",
		"user":       "test1",
		"namespace":  "sdp-client-001",
		"output_dir": "/tmp/job/business/sdp-client-001",
		"error_msg":  "context deadline exceeded",
	} {
		if got := stringFromAny(first[key]); got != want {
			t.Fatalf("sample %s = %q, want %q; sample=%+v", key, got, want, first)
		}
	}
	if detail := mixedBusinessFailureSampleDetail(businessSummary); !strings.Contains(detail, "namespace=sdp-client-001") || !strings.Contains(detail, "error_msg=context deadline exceeded") {
		t.Fatalf("detail should include namespace and error, got %q", detail)
	}
}

func TestMergeMixedScenarioPartSummariesDoesNotTreatJourneyAttemptsAsOnlineUsers(t *testing.T) {
	req := MixedStartRequest{Concurrency: 10, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true}}
	summaries := []map[string]any{}
	for i := 0; i < 30; i++ {
		summaries = append(summaries, map[string]any{
			"total_users":        1,
			"completed_users":    1,
			"failed_users":       0,
			"peak_online_users":  1,
			"peak_ready_clients": 1,
			"worker_index":       i%10 + 1,
			"stages": map[string]any{
				"login":        map[string]any{"success": 1, "fail": 0},
				"policy":       map[string]any{"success": 1, "fail": 0},
				"tunnel_ready": map[string]any{"success": 1, "fail": 0},
			},
		})
	}
	merged := mergeMixedScenarioPartSummaries(req, time.Now(), summaries)
	if got := intFromAny(merged["journey_attempts"]); got != 30 {
		t.Fatalf("journey_attempts = %d, want 30", got)
	}
	if got := intFromAny(merged["configured_concurrency"]); got != 10 {
		t.Fatalf("configured_concurrency = %d, want 10", got)
	}
	if got := intFromAny(merged["peak_online_users"]); got != 10 {
		t.Fatalf("peak_online_users = %d, want distinct worker peak 10, not cumulative journeys", got)
	}
	if got := intFromAny(merged["peak_ready_clients"]); got != 10 {
		t.Fatalf("peak_ready_clients = %d, want distinct worker peak 10", got)
	}
}

func TestMergeMixedScenarioPartSummariesPreservesFailureSamples(t *testing.T) {
	req := MixedStartRequest{Concurrency: 2, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true}}
	summaries := []map[string]any{
		{
			"total_users":        1,
			"completed_users":    0,
			"failed_users":       1,
			"peak_online_users":  1,
			"peak_ready_clients": 1,
			"stages":             map[string]any{"business": map[string]any{"success": 0, "fail": 1}},
			"business": map[string]any{
				"failed_count": 1,
				"failure_samples": []any{map[string]any{
					"stage":     "business",
					"interface": "访问index_128",
					"error_msg": "context deadline exceeded",
				}},
			},
		},
	}
	merged := mergeMixedScenarioPartSummaries(req, time.Now(), summaries)
	samples := sliceFromAny(merged["failure_samples"])
	if len(samples) != 1 {
		t.Fatalf("merged failure_samples = %+v, want one sample; merged=%+v", samples, merged)
	}
	first := mapFromAny(samples[0])
	if stringFromAny(first["interface"]) != "访问index_128" || !strings.Contains(stringFromAny(first["error_msg"]), "deadline") {
		t.Fatalf("unexpected merged sample: %+v", first)
	}
}

func TestMergeMixedScenarioPartSummariesAggregatesStepResultsAndAttribution(t *testing.T) {
	req := MixedStartRequest{Concurrency: 2, Thresholds: map[string]any{}, RealBusiness: map[string]any{"enabled": true}}
	summaries := []map[string]any{
		{
			"total_users":        1,
			"completed_users":    1,
			"failed_users":       0,
			"peak_online_users":  1,
			"peak_ready_clients": 1,
			"worker_index":       1,
			"stages":             map[string]any{"business": map[string]any{"success": 1, "fail": 0}},
			"step_results": []any{
				map[string]any{"step_id": "login", "step_name": "登录", "action": "login", "stage": "login", "status": "success", "success": true},
				map[string]any{"step_id": "biz", "step_name": "访问应用", "action": "business_access", "stage": "business", "status": "success", "success": true},
			},
		},
		{
			"total_users":        1,
			"completed_users":    0,
			"failed_users":       1,
			"peak_online_users":  1,
			"peak_ready_clients": 1,
			"worker_index":       2,
			"stages":             map[string]any{"business": map[string]any{"success": 0, "fail": 1}},
			"step_results": []any{
				map[string]any{"step_id": "login", "step_name": "登录", "action": "login", "stage": "login", "status": "success", "success": true},
				map[string]any{"step_id": "biz", "step_name": "访问应用", "action": "business_access", "stage": "business", "status": "failed", "success": false, "reason": "HTTP 500"},
			},
			"failure_samples": []any{map[string]any{"stage": "business", "user": "test2", "namespace": "sdp-client-002", "error_msg": "HTTP 500"}},
		},
	}
	merged := mergeMixedScenarioPartSummaries(req, time.Now(), summaries)
	steps := sliceFromAny(merged["step_results"])
	if len(steps) != 2 {
		t.Fatalf("merged step_results should contain two configured steps, got %+v", steps)
	}
	biz := mapFromAny(steps[1])
	if intFromAny(biz["success"]) != 1 || intFromAny(biz["fail"]) != 1 || !strings.Contains(stringFromAny(biz["reason"]), "HTTP 500") {
		t.Fatalf("business step rollup mismatch: %+v", biz)
	}
	attribution := sliceFromAny(merged["failure_attribution"])
	if len(attribution) == 0 {
		t.Fatalf("expected failure attribution rows: %+v", merged)
	}
	first := mapFromAny(attribution[0])
	if stringFromAny(first["stage"]) != "business" || stringFromAny(first["sample_user"]) != "test2" || !strings.Contains(stringFromAny(first["sample_error"]), "HTTP 500") {
		t.Fatalf("failure attribution should include concrete sample evidence: %+v", first)
	}
}

func businessGroupWithHistogram(success int, bucketBound int, p95 int64) map[string]any {
	return map[string]any{
		"count": success, "success": success, "fail": 0, "p95_ms": p95, "p99_ms": p95, "p50_ms": p95,
		"latency_success":           map[string]any{"samples": success, "p50_ms": p95, "p90_ms": p95, "p95_ms": p95, "p99_ms": p95, "max_ms": p95},
		"latency_all_timed":         map[string]any{"samples": success, "p50_ms": p95, "p90_ms": p95, "p95_ms": p95, "p99_ms": p95, "max_ms": p95},
		"latency_histogram_success": map[string]any{"unit": "ms", "buckets": []any{map[string]any{"le": bucketBound, "count": success}}, "overflow_count": 0},
		"latency_histogram_all_timed": map[string]any{"unit": "ms", "buckets": []any{map[string]any{"le": bucketBound, "count": success}}, "overflow_count": 0},
	}
}

func TestMergeBusinessGroupMapsRecomputesPercentilesFromMergedHistograms(t *testing.T) {
	dst := map[string]any{}
	// 命名空间 A：100 条成功样本全部约 10ms，单看 P95=10ms。
	// 命名空间 B：100 条成功样本全部约 100ms，单看 P95=98ms。
	// 合并后 200 条样本的 P95 是 95ms：既不是 A 的 10ms，也不是两者最大值 98ms。
	mergeBusinessGroupMaps(dst, map[string]any{"访问": businessGroupWithHistogram(100, 10, 10)})
	mergeBusinessGroupMaps(dst, map[string]any{"访问": businessGroupWithHistogram(100, 100, 98)})
	group := mapFromAny(dst["访问"])
	if got := intFromAny(group["p95_ms"]); got != 95 {
		t.Fatalf("merged p95=%d want 95 (max of per-namespace p95 would be 98)", got)
	}
	stats := mapFromAny(group["latency_success"])
	if got := intFromAny(stats["p95_ms"]); got != 95 {
		t.Fatalf("merged latency_success.p95_ms=%d want 95", got)
	}
	if got := intFromAny(stats["samples"]); got != 200 {
		t.Fatalf("merged latency_success.samples=%d want 200", got)
	}
	if got := intFromAny(group["p50_ms"]); got != 10 {
		t.Fatalf("merged p50=%d want 10 from merged all-timed histogram", got)
	}
	buckets := sliceFromAny(mapFromAny(group["latency_histogram_success"])["buckets"])
	if len(buckets) != 2 {
		t.Fatalf("merged histogram should keep both populated buckets, got %#v", buckets)
	}
}

func TestMergeBusinessGroupMapsHidesPercentilesBelowMinimumSamples(t *testing.T) {
	dst := map[string]any{}
	mergeBusinessGroupMaps(dst, map[string]any{"访问": businessGroupWithHistogram(5, 10, 10)})
	mergeBusinessGroupMaps(dst, map[string]any{"访问": businessGroupWithHistogram(5, 100, 98)})
	group := mapFromAny(dst["访问"])
	if got := intFromAny(group["p95_ms"]); got != 0 {
		t.Fatalf("merged p95=%d want 0 when merged success samples are below 20", got)
	}
	if got := intFromAny(mapFromAny(group["latency_success"])["p95_ms"]); got != 0 {
		t.Fatalf("merged latency_success.p95_ms=%d want 0 below minimum samples", got)
	}
}
