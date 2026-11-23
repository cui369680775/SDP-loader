package main

import (
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"quic-loader/internal/runplan"
	"quic-loader/internal/testspec"
	"quic-loader/internal/workload"
)

// applyRun takes a planned run to queued and dispatches it to its Agents.
//
// The order matters: the environment lease is acquired before any load starts,
// so two runs can never press the same system at once. If dispatch fails
// halfway, the lease is released and the run is marked failed rather than left
// in a state that looks like it might still be running.
func (s *Server) applyRun(runID, actor string) (Run, error) {
	run, err := s.runs.Get(runID)
	if err != nil {
		return Run{}, err
	}
	if run.State != RunPlanned {
		return Run{}, fmt.Errorf("run %s is %s; only a planned run can be applied", run.ID, run.State)
	}

	lease, err := s.leases.Acquire(run.Environment, run.ID, actor, run.Specialty)
	if err != nil {
		return Run{}, err
	}
	run, err = s.runs.Update(run.ID, func(item *Run) error {
		return item.ApplyTransition(RunQueued, actor, "lease "+lease.Environment+" acquired", time.Now())
	})
	if err != nil {
		_ = s.leases.Release(run.Environment, run.ID)
		return Run{}, err
	}

	dispatched, dispatchErr := s.dispatchRun(run)
	if dispatchErr != nil {
		_, _ = s.runs.Update(run.ID, func(item *Run) error {
			item.StopReason = "DISPATCH_FAILED: " + dispatchErr.Error()
			if transitionErr := item.ApplyTransition(RunFailed, actor, dispatchErr.Error(), time.Now()); transitionErr != nil {
				// A partially dispatched run may already be running; stopping is
				// the only legal way out, and finalize will clean it up.
				_ = item.ApplyTransition(RunStopping, actor, dispatchErr.Error(), time.Now())
				_ = item.ApplyTransition(RunStopped, actor, dispatchErr.Error(), time.Now())
			}
			return nil
		})
		_ = s.leases.Release(run.Environment, run.ID)
		return dispatched, dispatchErr
	}

	return s.runs.Update(run.ID, func(item *Run) error {
		return item.ApplyTransition(RunRunning, actor, "dispatched to "+fmt.Sprint(len(dispatched.Jobs))+" agents", time.Now())
	})
}

// dispatchRun sends one shard to each Agent, using the same request shape the
// GUI uses so a Run is not a second, divergent execution path.
func (s *Server) dispatchRun(run Run) (Run, error) {
	var document testspec.Document
	if err := json.Unmarshal(run.Spec, &document); err != nil {
		return run, fmt.Errorf("run %s has an unreadable spec: %w", run.ID, err)
	}
	plan, err := document.WorkloadPlan()
	if err != nil {
		return run, err
	}
	// The Agent refuses to start without a user pool, and it refuses a shard
	// whose CSV window is smaller than that shard's peak concurrency. Both
	// facts have to be resolved here, from the same split that is dispatched:
	// letting the Agent discover them produced three instant failures with no
	// load generated and a Run that still looked like it was running.
	pool, poolErr := s.loadRunCSV(document, run.Plan.Shards)
	if poolErr != nil {
		return run, poolErr
	}

	jobs := make([]RunJob, 0, len(run.Plan.Shards))
	var firstErr error
	for _, shard := range run.Plan.Shards {
		agent, ok := s.findAgentForRun(shard.AgentID, shard.Host)
		if !ok {
			firstErr = fmt.Errorf("agent %s (%s) is not registered with the Manager", shard.AgentID, shard.Host)
			jobs = append(jobs, RunJob{AgentID: shard.AgentID, Host: shard.Host, Error: firstErr.Error(), Target: shard.Target})
			continue
		}
		sharded := shardPlanForRun(plan, shard, len(run.Plan.Shards))
		request := buildRunShardRequest(document, sharded, shard, run, pool.forShard(shard.Index))
		response, dispatchErr := s.callAgent(agent, "/api/mixed/start", request)
		if dispatchErr != nil {
			firstErr = dispatchErr
			jobs = append(jobs, RunJob{AgentID: agent.ID, Host: agent.Host, Error: dispatchErr.Error(), Target: shard.Target})
			continue
		}
		jobID := runStringFromAny(response["job_id"])
		if jobID == "" {
			firstErr = fmt.Errorf("agent %s returned no job_id", agent.Host)
			jobs = append(jobs, RunJob{AgentID: agent.ID, Host: agent.Host, Error: firstErr.Error(), Target: shard.Target})
			continue
		}
		jobs = append(jobs, RunJob{AgentID: agent.ID, Host: agent.Host, JobID: jobID, Target: shard.Target, Path: "/api/mixed/" + jobID})
	}

	updated, err := s.runs.Update(run.ID, func(item *Run) error {
		item.Jobs = jobs
		return nil
	})
	if err != nil {
		return run, err
	}
	return updated, firstErr
}

func (s *Server) findAgentForRun(agentID, host string) (Agent, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if agent, ok := s.agents[agentID]; ok {
		return agent, true
	}
	for _, agent := range s.agents {
		if host != "" && strings.EqualFold(agent.Host, host) {
			return agent, true
		}
	}
	return Agent{}, false
}

// stopRun ends a running run without cleaning up yet; finalize does that.
func (s *Server) stopRun(runID, actor, reason string) (Run, error) {
	if strings.TrimSpace(reason) == "" {
		return Run{}, fmt.Errorf("stop requires a reason: it becomes the recorded stop cause")
	}
	run, err := s.runs.Get(runID)
	if err != nil {
		return Run{}, err
	}
	switch run.State {
	case RunStopped, RunFailed, RunComplete, RunFinalized:
		return run, nil
	case RunQueued, RunRunning:
	default:
		return Run{}, fmt.Errorf("run %s is %s; only a queued or running run can be stopped", run.ID, run.State)
	}

	stopErrors := s.stopRunJobs(run)
	now := time.Now()
	return s.runs.Update(run.ID, func(item *Run) error {
		item.StopReason = reason
		if err := item.ApplyTransition(RunStopping, actor, reason, now); err != nil {
			return err
		}
		if len(stopErrors) > 0 {
			item.StopReason = reason + "; stop errors: " + strings.Join(stopErrors, " | ")
		}
		item.FinishedAt = &now
		return item.ApplyTransition(RunStopped, actor, "jobs signalled to stop", now)
	})
}

func (s *Server) stopRunJobs(run Run) []string {
	failures := []string{}
	for _, job := range run.Jobs {
		if job.JobID == "" {
			continue
		}
		agent, ok := s.findAgentForRun(job.AgentID, job.Host)
		if !ok {
			failures = append(failures, fmt.Sprintf("%s: agent not registered", job.Host))
			continue
		}
		if _, err := s.callAgent(agent, job.Path+"/stop", map[string]any{}); err != nil {
			failures = append(failures, fmt.Sprintf("%s: %v", job.Host, err))
		}
	}
	return failures
}

// finalizeRun releases leases, clears client pools and closes the run.
//
// It is safe to call twice: every step tolerates an already-clean state. That
// matters because a retried finalize must not fail and leave a run dirty.
func (s *Server) finalizeRun(runID, actor string) (Run, error) {
	run, err := s.runs.Get(runID)
	if err != nil {
		return Run{}, err
	}
	if run.State == RunFinalized {
		return run, nil
	}
	if !run.RequiresFinalize() {
		// A live run must be stopped first; otherwise finalize would look like
		// a successful cleanup while load is still being generated.
		return Run{}, fmt.Errorf("run %s is %s; stop it before finalizing", run.ID, run.State)
	}

	result := RunFinalize{}
	for _, job := range run.Jobs {
		agent, ok := s.findAgentForRun(job.AgentID, job.Host)
		if !ok {
			result.Errors = append(result.Errors, fmt.Sprintf("%s: agent not registered", job.Host))
			continue
		}
		released, failed := s.releaseRunPools(agent)
		result.PoolsReleased += released
		result.PoolsFailed += failed
		if s.stopRunMock(agent) {
			result.ServicesStop++
		}
	}
	if err := s.leases.Release(run.Environment, run.ID); err != nil {
		result.Errors = append(result.Errors, "release lease: "+err.Error())
	}

	now := time.Now()
	updated, err := s.runs.Update(run.ID, func(item *Run) error {
		item.Finalize = result
		item.FinalizedAt = &now
		return item.ApplyTransition(RunFinalized, actor, "pools released, services stopped", now)
	})
	if err != nil {
		return Run{}, err
	}
	// Remember the conclusion, not the promise. This runs after the state
	// transition succeeded and tolerates a missing or invalid evidence bundle
	// by writing nothing: a guessed number would be quoted as fact later.
	s.rememberRunConclusion(updated)
	return updated, nil
}

// rememberRunConclusion appends one measured fact for a finalized run. It is
// deliberately best-effort and logged rather than returned: failing to write a
// memory entry must never make a successful finalize look failed.
func (s *Server) rememberRunConclusion(run Run) {
	if s.memory == nil {
		return
	}
	fact, ok := s.factFromRun(run)
	if !ok {
		return
	}
	if err := s.memory.AppendFact(fact); err != nil {
		log.Printf("[run] remember conclusion for %s: %v", run.ID, err)
	}
}

// releaseRunPools clears WireGuard client pools on one Agent. The pool list is
// read first so this is a measurement, not a promise.
func (s *Server) releaseRunPools(agent Agent) (released, failed int) {
	pools, err := s.callAgent(agent, "/api/wireguard/pools", nil)
	if err != nil {
		log.Printf("[run] list pools on %s: %v", agent.Host, err)
		return 0, 1
	}
	for _, raw := range runAnySlice(pools["pools"]) {
		pool, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		poolID := runStringFromAny(pool["pool_id"])
		if poolID == "" {
			poolID = runStringFromAny(pool["job_id"])
		}
		if poolID == "" {
			continue
		}
		if _, err := s.callAgent(agent, "/api/wireguard/pools/"+poolID+"/release", map[string]any{}); err != nil {
			log.Printf("[run] release pool %s on %s: %v", poolID, agent.Host, err)
			failed++
			continue
		}
		released++
	}
	return released, failed
}

func (s *Server) stopRunMock(agent Agent) bool {
	if _, err := s.callAgent(agent, "/api/mock/stop", map[string]any{}); err != nil {
		log.Printf("[run] stop mock on %s: %v", agent.Host, err)
		return false
	}
	return true
}

// shardPlanForRun reproduces the CLI's per-agent split so both paths agree.
func shardPlanForRun(plan workload.Plan, shard runplan.Shard, total int) workload.Plan {
	result := plan
	result.Population.Stages = append([]workload.PopulationStage(nil), plan.Population.Stages...)
	result.Behaviors = append([]workload.BehaviorPlan(nil), plan.Behaviors...)
	result.Population.TargetOnlineUsers = shard.Target
	if total > 1 {
		ratio := float64(shard.Target) / float64(maxIntValue(plan.Population.TargetOnlineUsers, 1))
		for index := range result.Population.Stages {
			stage := &result.Population.Stages[index]
			stage.TargetOnlineUsers = int(float64(stage.TargetOnlineUsers) * ratio)
			if stage.TargetOnlineUsers < 1 {
				stage.TargetOnlineUsers = 1
			}
		}
		for index := range result.Behaviors {
			behavior := &result.Behaviors[index]
			if behavior.ActiveUsers != nil {
				value := int(float64(*behavior.ActiveUsers) * ratio)
				if value < 1 {
					value = 1
				}
				behavior.ActiveUsers = &value
			}
		}
	}
	result.AgentPolicy = workload.AgentPolicy{Allocation: workload.AllocationManual, SelectedAgentIDs: []string{shard.AgentID}}
	return result
}

func buildRunShardRequest(document testspec.Document, plan workload.Plan, shard runplan.Shard, run Run, pool runCSV) map[string]any {
	durationSec := plan.Population.RampUpSec + plan.Population.HoldSec
	agentShard := map[string]any{
		"agent_id":    shard.AgentID,
		"shard_index": shard.Index,
		"shard_total": shard.Total,
	}
	if pool.Window {
		agentShard["csv_start_row"] = pool.Start
		agentShard["csv_end_row"] = pool.End
	}
	request := map[string]any{
		// The run id doubles as the idempotency key, so a retried dispatch
		// cannot start a second loader against the same target.
		"duration":      fmt.Sprintf("%ds", maxIntValue(durationSec, 1)),
		"concurrency":   plan.Population.TargetOnlineUsers,
		"ramp_up":       fmt.Sprintf("%ds", plan.Population.RampUpSec),
		"workload_plan": plan,
		"timeout":       "10s",
		"journey":       map[string]any{"type": "sdp-perf", "name": document.Metadata.Name},
		"control":       document.Spec.Control,
		"business":      document.Spec.Business,
		"real_business": map[string]any{"enabled": plan.Kind != workload.KindOnline, "observation_mode": "formal"},
		"agent_shard":   agentShard,
		"run_id":        run.ID,
		"environment":   run.Plan.Host,
	}
	if pool.Content != "" {
		request["csv_content"] = pool.Content
		request["csv_name"] = pool.Name
	}
	return request
}

// runCSV is one Agent's slice of the user pool: the whole CSV plus the data
// rows that Agent owns. Both halves matter — the Agent needs the content to
// start at all, and it needs a window at least as large as its peak
// concurrency or it rejects the shard outright.
type runCSV struct {
	Content string
	Name    string
	Start   int
	End     int
	Window  bool
}

// runCSVSource is the pool plus the per-shard windows derived from the split.
type runCSVSource struct {
	content string
	name    string
	windows map[int][2]int
}

func (s runCSVSource) forShard(index int) runCSV {
	pool := runCSV{Content: s.content, Name: s.name}
	if window, ok := s.windows[index]; ok {
		pool.Start, pool.End, pool.Window = window[0], window[1], true
	}
	return pool
}

// loadRunCSV resolves the user pool and refuses to dispatch a run the Agents
// would reject: an empty pool, or a pool with fewer rows than the split needs.
func (s *Server) loadRunCSV(document testspec.Document, shards []runplan.Shard) (runCSVSource, error) {
	source := runCSVSource{content: document.Spec.CSVContent, name: "users.csv"}
	if strings.TrimSpace(source.content) == "" {
		path := strings.TrimSpace(document.Spec.CSVPath)
		if path == "" {
			return source, fmt.Errorf("the run has no user pool: set spec.csvContent or spec.csvPath")
		}
		data, err := os.ReadFile(resolveRunCSVPath(path))
		if err != nil {
			return source, fmt.Errorf("spec.csvPath %q cannot be read: %w", path, err)
		}
		source.content = string(data)
		source.name = filepath.Base(path)
	}
	needed := 0
	for _, shard := range shards {
		if shard.Target > 0 {
			needed += shard.Target
		}
	}
	rows := countRunCSVRows(source.content)
	if rows == 0 {
		return source, fmt.Errorf("the user pool is empty: the split needs %d users", needed)
	}
	if needed > rows {
		return source, fmt.Errorf("the user pool has %d data rows but the split needs %d users", rows, needed)
	}
	source.windows = shardCSVWindows(shards)
	return source, nil
}

// shardCSVWindows hands each shard a disjoint run of rows in shard order, so
// three Agents at 20/20/10 consume rows 0-19, 20-39 and 40-49 instead of all
// logging in as the same 20 accounts.
func shardCSVWindows(shards []runplan.Shard) map[int][2]int {
	ordered := append([]runplan.Shard(nil), shards...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Index < ordered[j].Index })
	windows := make(map[int][2]int, len(ordered))
	next := 0
	for _, shard := range ordered {
		if shard.Target <= 0 {
			continue
		}
		windows[shard.Index] = [2]int{next, next + shard.Target - 1}
		next += shard.Target
	}
	return windows
}

// countRunCSVRows mirrors the Agent's own count: header excluded, blank lines
// skipped. A mismatch here would only move the failure to the Agent.
func countRunCSVRows(content string) int {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) <= 1 {
		return 0
	}
	rows := 0
	for _, line := range lines[1:] {
		if strings.TrimSpace(line) != "" {
			rows++
		}
	}
	return rows
}

// resolveRunCSVPath accepts an absolute path, or a path relative to the
// Manager's working directory or its install directory (the GUI stores
// "samples/users_base_info.csv" relative to the latter).
func resolveRunCSVPath(path string) string {
	if filepath.IsAbs(path) {
		return path
	}
	candidates := []string{path}
	if executable, err := os.Executable(); err == nil {
		dir := filepath.Dir(executable)
		candidates = append(candidates, filepath.Join(dir, path), filepath.Join(filepath.Dir(dir), path))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return path
}

// callAgent performs one Manager->Agent request and decodes the JSON response.
// It goes through dispatchAgentRequest so reverse-channel Agents (the only kind
// reachable from this host) work exactly as they do for the GUI.
func (s *Server) callAgent(agent Agent, path string, payload any) (map[string]any, error) {
	var body []byte
	var err error
	if payload != nil {
		body, err = json.Marshal(payload)
		if err != nil {
			return nil, err
		}
	}
	headers := map[string]string{"Content-Type": "application/json"}
	response, err := s.dispatchAgentRequest(agent, "POST", path, headers, body, 60*time.Second)
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("agent %s %s returned %d: %s", agent.Host, path, response.StatusCode, strings.TrimSpace(string(response.Body)))
	}
	decoded := map[string]any{}
	if len(response.Body) == 0 {
		return decoded, nil
	}
	if err := json.Unmarshal(response.Body, &decoded); err != nil {
		return nil, fmt.Errorf("agent %s %s returned unparsable JSON: %w", agent.Host, path, err)
	}
	return decoded, nil
}

func runStringFromAny(value any) string {
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	case json.Number:
		return typed.String()
	}
	return ""
}

func runAnySlice(value any) []any {
	if list, ok := value.([]any); ok {
		return list
	}
	return nil
}

func maxIntValue(a, b int) int {
	if a > b {
		return a
	}
	return b
}
