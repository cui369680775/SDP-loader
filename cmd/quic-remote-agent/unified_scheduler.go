package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
)

func runUnifiedMixed(ctx context.Context, plan loadplan.Plan, assignments vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, assignments, factory, opts)
}

type mixedCSVAssignmentSource struct {
	request MixedStartRequest
	nextRow int
	maxRows int
}

func newMixedCSVAssignmentSource(req MixedStartRequest, plan loadplan.Plan) *mixedCSVAssignmentSource {
	start := 0
	maxRows := maxInt(0, countCSVRows(req.CSVContent))
	if req.AgentShard != nil {
		start = maxInt(0, req.AgentShard.CSVStartRow)
		if req.AgentShard.CSVEndRow >= start {
			maxRows = minInt(maxRows, req.AgentShard.CSVEndRow-start+1)
		}
	}
	return &mixedCSVAssignmentSource{request: req, nextRow: start, maxRows: start + maxRows}
}

func (s *mixedCSVAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if s.nextRow >= s.maxRows {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	row := s.nextRow
	s.nextRow++
	return vuscheduler.Assignment{
		UserID:     row + 1,
		ScenarioID: firstMixedScenarioID(s.request),
		CSVRow:     row,
	}, nil
}

func (s *mixedCSVAssignmentSource) Retire(vuscheduler.Assignment) {}

type unifiedMixedUser struct {
	server       *Server
	job          *Job
	request      MixedStartRequest
	assignment   vuscheduler.Assignment
	state        *mixedStepChainState
	initSteps    []map[string]any
	loopSteps    []map[string]any
	cleanupSteps []map[string]any
}

func (u *unifiedMixedUser) Initialize(ctx context.Context) error {
	if u.state == nil {
		u.state = &mixedStepChainState{
			started:     time.Now(),
			vars:        initialRealBusinessVars(),
			virtualUser: newRealBusinessVirtualUser(u.request),
			contextPath: filepath.Join(u.job.OutputDir, "user_contexts.jsonl"),
		}
		u.state.virtualUser.transition("initializing", "init", "", "", "")
	}
	return u.runSteps(ctx, u.initSteps)
}

func (u *unifiedMixedUser) Iterate(ctx context.Context) error {
	if len(u.loopSteps) == 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
			return nil
		}
	}
	return u.runSteps(ctx, u.loopSteps)
}

func (u *unifiedMixedUser) Cleanup(ctx context.Context) error {
	if u.state == nil {
		return nil
	}
	if err := u.runSteps(ctx, u.cleanupSteps); err != nil {
		return err
	}
	ensureMixedStepChainRelease(u.job, u.request, u.state)
	return nil
}

func (u *unifiedMixedUser) runSteps(ctx context.Context, steps []map[string]any) error {
	for index, step := range steps {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !u.server.runMixedJourneyStep(u.job, u.request, u.state, step, index) {
			name := firstNonEmptyString(stringFromAny(step["name"]), stringFromAny(step["action"]), "unknown")
			return fmt.Errorf("user %d action %s failed", u.assignment.UserID, name)
		}
	}
	return nil
}

func (s *Server) newUnifiedMixedUser(parent *Job, req MixedStartRequest, assignment vuscheduler.Assignment) (*unifiedMixedUser, error) {
	userDir := filepath.Join(parent.OutputDir, "users", fmt.Sprintf("user-%06d", assignment.UserID))
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		return nil, err
	}
	userReq := cloneMixedStartRequest(req)
	userReq.LoadPlan = nil
	userReq.Concurrency = 1
	userReq.CSVContent = sliceCSVRows(req.CSVContent, assignment.CSVRow, 1)
	if strings.TrimSpace(userReq.CSVContent) == "" {
		return nil, fmt.Errorf("CSV row %d is unavailable for user %d", assignment.CSVRow, assignment.UserID)
	}
	userReq.RealBusiness = cloneAnyMap(req.RealBusiness)
	userReq.RealBusiness["__single_execution"] = true
	userReq.RealBusiness["__virtual_user_id"] = fmt.Sprintf("vu-%06d", assignment.UserID)
	userReq.RealBusiness["__worker_index"] = assignment.UserID
	userReq.RealBusiness["__iteration"] = 1
	if scenario := firstScenarioFromRealBusiness(userReq.RealBusiness); len(scenario) > 0 {
		userReq.RealBusiness["scenarios"] = []any{scenario}
	}
	userJob := &Job{
		ID:        fmt.Sprintf("%s-user-%06d", parent.ID, assignment.UserID),
		Status:    "running",
		OutputDir: userDir,
		StartedAt: time.Now(),
		Command:   "unified virtual user",
		LogLines:  make([]string, 0, 32),
		Kind:      "mixed_user",
		LogMode:   parent.LogMode,
	}
	steps := enabledRealBusinessSteps(userReq)
	user := &unifiedMixedUser{server: s, job: userJob, request: userReq}
	for _, step := range steps {
		switch unifiedMixedStepScope(step) {
		case "cleanup":
			user.cleanupSteps = append(user.cleanupSteps, step)
		case "loop":
			user.loopSteps = append(user.loopSteps, step)
		default:
			user.initSteps = append(user.initSteps, step)
		}
	}
	return user, nil
}

func unifiedMixedStepScope(step map[string]any) string {
	lifecycle := strings.ToLower(strings.TrimSpace(firstNonEmptyString(stringFromAny(step["lifecycle"]), stringFromAny(step["scope"]))))
	switch lifecycle {
	case "init", "initialization":
		return "init"
	case "loop", "online", "business":
		return "loop"
	case "cleanup", "exit":
		return "cleanup"
	}
	if realBusinessStepIsCleanup(step) {
		return "cleanup"
	}
	if realBusinessStepIsWindowAction(step) {
		return "loop"
	}
	return "init"
}

func firstMixedScenarioID(req MixedStartRequest) string {
	scenario := firstScenarioFromRealBusiness(req.RealBusiness)
	return firstNonEmptyString(stringFromAny(scenario["id"]), "default")
}

func (s *Server) runUnifiedMixedJob(job *Job, req MixedStartRequest) {
	plan, err := req.LoadPlan.Validated()
	if err != nil {
		s.finishUnifiedMixedJob(job, nil, fmt.Errorf("invalid load plan: %w", err))
		return
	}
	if strings.TrimSpace(req.CSVContent) == "" {
		s.finishUnifiedMixedJob(job, nil, errors.New("csv_content is required for unified mixed execution"))
		return
	}
	if err := validateUnifiedAgentShard(req, plan); err != nil {
		s.finishUnifiedMixedJob(job, nil, err)
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopWatcher := make(chan struct{})
	defer close(stopWatcher)
	go func() {
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopWatcher:
				return
			case <-ticker.C:
				if mixedJobStopping(job) {
					cancel()
					return
				}
			}
		}
	}()

	source := newMixedCSVAssignmentSource(req, plan)
	result := runUnifiedMixed(ctx, plan, source, func(assignment vuscheduler.Assignment, reporter vuscheduler.Reporter) vuscheduler.Worker {
		user, createErr := s.newUnifiedMixedUser(job, req, assignment)
		if createErr != nil {
			return &unifiedMixedErrorWorker{err: createErr}
		}
		return user
	}, vuscheduler.Options{Tick: 100 * time.Millisecond})
	s.writeUnifiedMixedSummary(job, req, plan, result)
	s.finishUnifiedMixedJob(job, &result, nil)
}

func validateUnifiedAgentShard(req MixedStartRequest, plan loadplan.Plan) error {
	if req.AgentShard == nil {
		return nil
	}
	start := maxInt(0, req.AgentShard.CSVStartRow)
	end := req.AgentShard.CSVEndRow
	if end < start {
		return fmt.Errorf("Agent CSV shard range is invalid: start=%d end=%d", start, end)
	}
	available := end - start + 1
	if available < plan.PeakConcurrency() {
		return fmt.Errorf("Agent CSV shard rows %d are insufficient for peak concurrency %d", available, plan.PeakConcurrency())
	}
	if countCSVRows(req.CSVContent) < end+1 {
		return fmt.Errorf("Agent CSV shard end row %d exceeds available CSV rows %d", end, countCSVRows(req.CSVContent))
	}
	return nil
}

type unifiedMixedErrorWorker struct{ err error }

func (w *unifiedMixedErrorWorker) Initialize(context.Context) error { return w.err }
func (w *unifiedMixedErrorWorker) Iterate(context.Context) error    { return w.err }
func (w *unifiedMixedErrorWorker) Cleanup(context.Context) error    { return nil }

func (s *Server) writeUnifiedMixedSummary(job *Job, req MixedStartRequest, plan loadplan.Plan, result vuscheduler.Result) {
	last := map[string]any{}
	if len(result.Snapshots) > 0 {
		lastSnapshot := result.Snapshots[len(result.Snapshots)-1]
		last = map[string]any{
			"stage_id":     lastSnapshot.StageID,
			"target":       lastSnapshot.Target,
			"started":      lastSnapshot.Started,
			"initializing": lastSnapshot.Initializing,
			"ready":        lastSnapshot.Ready,
			"online":       lastSnapshot.Online,
			"looping":      lastSnapshot.Looping,
			"cleaning":     lastSnapshot.Cleaning,
			"failed":       lastSnapshot.Failed,
		}
	}
	summary := map[string]any{
		"kind":                   "mixed_journey_unified_v1",
		"implementation":         "unified_virtual_user_scheduler_v1",
		"load_model":             plan.Model,
		"configured_concurrency": plan.PeakConcurrency(),
		"planned_duration_sec":   int(plan.PlannedDuration() / time.Second),
		"started_users":          result.StartedUsers,
		"retired_users":          result.RetiredUsers,
		"assignment_errors":      result.AssignmentErrs,
		"runtime":                last,
		"runtime_timeline":       result.Snapshots,
		"selected_scenario":      firstMixedScenarioID(req),
	}
	writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
}

func (s *Server) finishUnifiedMixedJob(job *Job, result *vuscheduler.Result, err error) {
	job.mu.Lock()
	defer job.mu.Unlock()
	job.FinishedAt = time.Now()
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		return
	}
	stopping := job.Status == "stopping" || job.StopReason != ""
	if stopping {
		job.Status = "stopped"
		return
	}
	if result != nil && result.AssignmentErrs > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("unified scheduler could not allocate %d users", result.AssignmentErrs)
		return
	}
	job.Status = "done"
	job.ExitCode = 0
}
