package main

import (
	"context"
	"fmt"
	"math/rand"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
)

type businessAssignmentSource struct {
	contexts []UserContext
	next     int
}

func (s *businessAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if s.next >= len(s.contexts) {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	assignment := vuscheduler.Assignment{UserID: s.next + 1, CSVRow: s.next}
	s.next++
	return assignment, nil
}

func (s *businessAssignmentSource) Retire(vuscheduler.Assignment) {}

type businessUnifiedWorker struct {
	cfg        BusinessConfig
	context    UserContext
	scenario   BusinessScenario
	interfaces map[string]BusinessInterface
	client     *businessHTTPClient
	metrics    chan<- BusinessMetric
	stats      *runtimeStats
	rng        *rand.Rand
}

func (w *businessUnifiedWorker) Initialize(context.Context) error {
	if w.client == nil {
		return fmt.Errorf("business HTTP client is not initialized")
	}
	return nil
}

func (w *businessUnifiedWorker) Iterate(context.Context) error {
	active := atomic.AddInt64(&w.stats.activeUsers, 1)
	updateMax(&w.stats.maxUsers, active)
	defer atomic.AddInt64(&w.stats.activeUsers, -1)
	deadline := time.Now().Add(24 * time.Hour)
	runScenarioOnce(w.client, cloneUserContext(w.context), w.scenario, w.interfaces, w.metrics, deadline, w.rng)
	return nil
}

func (w *businessUnifiedWorker) Cleanup(context.Context) error { return nil }

func runUnifiedBusinessLoad(cfg BusinessConfig, plan loadplan.Plan, scenarioFile BusinessScenarioFile, contexts []UserContext) BusinessRunResult {
	result := BusinessRunResult{}
	if err := validateUnifiedBusinessCapacity(plan, contexts); err != nil {
		result.WGStatsError = err.Error()
		return result
	}
	stats := &runtimeStats{
		failureLimit:   cfg.FailureSampleLimit,
		failureSamples: make(chan BusinessFailureSample, maxInt(1, cfg.FailureSampleLimit)),
	}
	metricsCh := make(chan BusinessMetric, 4096)
	var collector sync.WaitGroup
	collector.Add(1)
	metrics := make([]BusinessMetric, 0, plan.PeakConcurrency()*2)
	var metricsMu sync.Mutex
	go func() {
		defer collector.Done()
		for metric := range metricsCh {
			metricsMu.Lock()
			metrics = append(metrics, metric)
			metricsMu.Unlock()
		}
	}()

	ifaces := interfaceIndex(scenarioFile)
	scenarios := enabledBusinessScenarios(scenarioFile.Scenarios)
	if len(scenarios) == 0 {
		close(metricsCh)
		collector.Wait()
		close(stats.failureSamples)
		result.WGStatsError = "no enabled business scenario"
		return result
	}
	client := newBusinessHTTPClient(cfg, stats)
	source := &businessAssignmentSource{contexts: contexts}
	selected := scenarios[0]
	factory := func(assignment vuscheduler.Assignment, _ vuscheduler.Reporter) vuscheduler.Worker {
		return &businessUnifiedWorker{
			cfg:        cfg,
			context:    contexts[assignment.CSVRow],
			scenario:   selected,
			interfaces: ifaces,
			client:     client,
			metrics:    metricsCh,
			stats:      stats,
			rng:        rand.New(rand.NewSource(time.Now().UnixNano() + int64(assignment.UserID))),
		}
	}
	runtimeSnapshots := make([]vuscheduler.Snapshot, 0, 600)
	var runtimeMu sync.Mutex
	writeRuntime := func(snapshot vuscheduler.Snapshot) {
		runtimeMu.Lock()
		runtimeSnapshots = append(runtimeSnapshots, snapshot)
		if len(runtimeSnapshots) > 600 {
			runtimeSnapshots = runtimeSnapshots[len(runtimeSnapshots)-600:]
		}
		timeline := append([]vuscheduler.Snapshot(nil), runtimeSnapshots...)
		runtimeMu.Unlock()
		if cfg.OutputDir != "" {
			_ = writeBusinessJSON(filepath.Join(cfg.OutputDir, "scheduler_runtime.json"), map[string]any{
				"load_model": plan.Model, "planned_duration_sec": int(plan.PlannedDuration() / time.Second), "runtime_timeline": timeline, "runtime": snapshot,
			})
		}
	}
	schedulerResult := runUnifiedBusinessPlan(context.Background(), plan, source, factory, vuscheduler.Options{Tick: 10 * time.Millisecond, Snapshot: writeRuntime})
	close(metricsCh)
	collector.Wait()
	close(stats.failureSamples)
	for sample := range stats.failureSamples {
		if len(result.FailureSample) < cfg.FailureSampleLimit {
			result.FailureSample = append(result.FailureSample, sample)
		}
	}
	result.Metrics = metrics
	result.RuntimeTimeline = schedulerResult.Snapshots
	result.Capacity = BusinessCapacitySummary{
		MaxVirtualUsers:              int64(plan.PeakConcurrency()),
		MaxBusinessUsers:             atomic.LoadInt64(&stats.maxUsers),
		MaxBusinessTCPTLSConnections: atomic.LoadInt64(&stats.maxConn),
		NewBusinessConnections:       atomic.LoadInt64(&stats.newConn),
	}
	return result
}

func runUnifiedBusinessPlan(ctx context.Context, plan loadplan.Plan, source vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, source, factory, opts)
}
