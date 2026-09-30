package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"quic-loader/internal/jobrunner"
	"quic-loader/internal/vuscheduler"
)

type wireGuardBusinessAssignmentSource struct {
	next  int
	count int
}

func (s *wireGuardBusinessAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if s.next >= s.count {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	row := s.next
	s.next++
	return vuscheduler.Assignment{UserID: row + 1, CSVRow: row}, nil
}

func (s *wireGuardBusinessAssignmentSource) Retire(vuscheduler.Assignment) {}

type unifiedWireGuardBusinessWorker struct {
	server       *Server
	parent       *jobrunner.Job
	scenarioPath string
	instance     WireGuardClientInstance
	context      json.RawMessage
	request      WireGuardClientsBusinessStartRequest
	clientDir    string
	cmd          *exec.Cmd
	outputFile   *os.File
	done         chan error
	mu           sync.Mutex
	result       error
	started      bool
}

func (w *unifiedWireGuardBusinessWorker) Initialize(ctx context.Context) error {
	w.clientDir = filepath.Join(w.parent.OutputDir, "business", w.instance.Namespace)
	if err := os.MkdirAll(w.clientDir, 0o755); err != nil {
		return err
	}
	contextPath := filepath.Join(w.clientDir, "user_contexts.jsonl")
	if err := os.WriteFile(contextPath, append(append([]byte(nil), w.context...), '\n'), 0o644); err != nil {
		return err
	}
	duration := w.request.Duration
	if duration == "" {
		duration = "60s"
	}
	interval := w.request.PullIntervalSec
	if interval <= 0 {
		interval = 5
	}
	args := []string{
		"netns", "exec", w.instance.Namespace,
		w.server.businessLoaderBin,
		"-scenario-file", w.scenarioPath,
		"-context-file", contextPath,
		"-duration", duration,
		"-iterations", "0",
		"-concurrency", "1",
		"-rps", fmt.Sprintf("%.4f", w.request.RPS),
		"-timeout", w.request.Timeout,
		fmt.Sprintf("-insecure-tls=%t", w.request.InsecureTLS),
		fmt.Sprintf("-keep-alive=%t", w.request.KeepAlive),
		"-failure-sample-limit", fmt.Sprintf("%d", w.request.FailureSampleLimit),
		"-collect-interval-sec", fmt.Sprintf("%d", interval),
		"-output", w.clientDir,
		"-wireguard-interface", w.instance.Interface,
	}
	w.cmd = exec.Command("ip", args...)
	applyHiddenProcess(w.cmd)
	outputPath := filepath.Join(w.clientDir, "business-loader.log")
	output, err := os.OpenFile(outputPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	w.outputFile = output
	w.cmd.Stdout = output
	w.cmd.Stderr = output
	w.done = make(chan error, 1)
	if err := w.cmd.Start(); err != nil {
		_ = output.Close()
		return err
	}
	w.started = true
	w.parent.Mu.Lock()
	w.parent.Children = append(w.parent.Children, w.cmd)
	w.parent.Mu.Unlock()
	go func() {
		err := w.cmd.Wait()
		_ = output.Close()
		w.done <- err
		close(w.done)
	}()
	return nil
}

func (w *unifiedWireGuardBusinessWorker) Iterate(ctx context.Context) error {
	w.mu.Lock()
	done := w.done
	w.mu.Unlock()
	if done == nil {
		return fmt.Errorf("namespace business worker %s was not started", w.instance.Namespace)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case err := <-done:
		if err != nil {
			return fmt.Errorf("namespace %s business-loader exited: %w", w.instance.Namespace, err)
		}
		return fmt.Errorf("namespace %s business-loader exited before scheduler deadline", w.instance.Namespace)
	case <-time.After(100 * time.Millisecond):
		return nil
	}
}

func (w *unifiedWireGuardBusinessWorker) Cleanup(ctx context.Context) error {
	w.mu.Lock()
	cmd := w.cmd
	done := w.done
	started := w.started
	w.mu.Unlock()
	if !started || cmd == nil || done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	default:
	}
	if cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) runUnifiedWireGuardClientsBusinessJob(job *jobrunner.Job, scenarioPath string, instances []WireGuardClientInstance, contexts []json.RawMessage, req WireGuardClientsBusinessStartRequest) {
	plan, err := req.LoadPlan.Validated()
	if err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("invalid unified client load plan: %v", err)
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}
	peak := plan.PeakConcurrency()
	if peak > len(instances) || peak > len(contexts) {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("unified client peak %d exceeds namespace/context capacity %d/%d", peak, len(instances), len(contexts))
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}
	if peak <= 0 {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "unified client load plan peak must be greater than zero"
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}
	if err := os.MkdirAll(filepath.Join(job.OutputDir, "business"), 0o755); err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}
	planJSON, _ := json.MarshalIndent(plan, "", "  ")
	_ = os.WriteFile(filepath.Join(job.OutputDir, "load-plan.json"), planJSON, 0o644)
	job.Mu.Lock()
	job.Command = fmt.Sprintf("unified namespace business model=%s peak=%d duration=%ds", plan.Model, peak, int(plan.PlannedDuration()/time.Second))
	job.Mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stopWatcher := make(chan struct{})
	defer close(stopWatcher)
	go func() {
		ticker := time.NewTicker(200 * time.Millisecond)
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

	request := req
	request.Duration = fmt.Sprintf("%ds", maxInt(1, int(plan.PlannedDuration()/time.Second)))
	request.Concurrency = 1
	source := &wireGuardBusinessAssignmentSource{count: len(instances)}
	workers := make([]*unifiedWireGuardBusinessWorker, 0, peak)
	var workersMu sync.Mutex
	result := vuscheduler.Run(ctx, plan, source, func(assignment vuscheduler.Assignment, _ vuscheduler.Reporter) vuscheduler.Worker {
		if assignment.CSVRow < 0 || assignment.CSVRow >= len(instances) || assignment.CSVRow >= len(contexts) {
			return &unifiedWireGuardBusinessWorker{parent: job, instance: WireGuardClientInstance{Namespace: fmt.Sprintf("invalid-%d", assignment.CSVRow)}, request: request, done: closedErrorChan(fmt.Errorf("client assignment %d is out of range", assignment.CSVRow))}
		}
		worker := &unifiedWireGuardBusinessWorker{
			server:       s,
			parent:       job,
			scenarioPath: scenarioPath,
			instance:     instances[assignment.CSVRow],
			context:      contexts[assignment.CSVRow],
			request:      request,
		}
		workersMu.Lock()
		workers = append(workers, worker)
		workersMu.Unlock()
		return worker
	}, vuscheduler.Options{Tick: 100 * time.Millisecond, CleanupTimeout: 10 * time.Second})

	rows := make([]map[string]any, 0, len(workers))
	childSummaries := make([]map[string]any, 0, len(workers))
	failed := 0
	for _, worker := range workers {
		childSummary, _ := readSummaryPreferLive(worker.clientDir, true)
		requestFailures, reason := businessSummaryFailure(childSummary)
		workerError := ""
		if requestFailures > 0 {
			workerError = reason
		}
		if len(childSummary) > 0 {
			childSummaries = append(childSummaries, childSummary)
		}
		if workerError != "" {
			failed++
		}
		rows = append(rows, map[string]any{
			"index":           worker.instance.Index,
			"namespace":       worker.instance.Namespace,
			"user":            worker.instance.Username,
			"output_dir":      worker.clientDir,
			"error":           workerError,
			"business_failed": requestFailures,
		})
	}
	done := len(rows) - failed
	summary := WireGuardClientsBusinessSummary{
		Kind:       "wireguard_clients_business_unified",
		StartedAt:  time.Now().Add(-plan.PlannedDuration()),
		FinishedAt: time.Now(),
		Clients:    len(rows),
		Done:       done,
		Failed:     failed,
		Results:    rows,
	}
	if failed > 0 {
		summary.Error = fmt.Sprintf("%d namespace business executions failed", failed)
	}
	writeJSONFile(filepath.Join(job.OutputDir, "business_summary.json"), summary)
	if merged := mergeWireGuardClientBusinessSummaries(childSummaries); merged != nil {
		merged["wireguard_clients_business"] = summary
		merged["load_plan"] = plan
		merged["runtime"] = result.Snapshots
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), merged)
	} else {
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), map[string]any{"wireguard_clients_business": summary, "load_plan": plan, "runtime": result.Snapshots})
	}
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if job.Status == "stopping" || job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
	} else if failed > 0 || result.AssignmentErrs > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		if job.Error == "" {
			job.Error = summary.Error
		}
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

func closedErrorChan(err error) chan error {
	ch := make(chan error, 1)
	ch <- err
	close(ch)
	return ch
}
