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
	retired  []vuscheduler.Assignment
}

func (s *businessAssignmentSource) Next() (vuscheduler.Assignment, error) {
	if len(s.retired) > 0 {
		assignment := s.retired[0]
		s.retired = s.retired[1:]
		return assignment, nil
	}
	if s.next >= len(s.contexts) {
		return vuscheduler.Assignment{}, vuscheduler.ErrAssignmentExhausted
	}
	assignment := vuscheduler.Assignment{UserID: s.next + 1, CSVRow: s.next}
	s.next++
	return assignment, nil
}

// Retire keeps the assignment so a later ramp-up step hands the same CSV row
// (same user context) back to a new virtual user instead of consuming a fresh
// row. Without this an oscillating staircase plan (up-down-up) exhausted the
// context list even though it never exceeded its validated peak concurrency.
func (s *businessAssignmentSource) Retire(assignment vuscheduler.Assignment) {
	s.retired = append(s.retired, assignment)
}

type businessUnifiedWorker struct {
	cfg        BusinessConfig
	context    UserContext
	scenarios  []BusinessScenario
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
	runScenarioOnce(w.client, cloneUserContext(w.context), pickScenario(w.scenarios, w.rng), w.interfaces, w.metrics, deadline, w.rng)
	return nil
}

func (w *businessUnifiedWorker) Cleanup(context.Context) error { return nil }

func runUnifiedBusinessLoad(cfg BusinessConfig, plan loadplan.Plan, scenarioFile BusinessScenarioFile, contexts []UserContext) BusinessRunResult {
	result := BusinessRunResult{metricState: newBusinessMetricAccumulator()}
	if err := validateUnifiedBusinessCapacity(plan, contexts); err != nil {
		result.WGStatsError = err.Error()
		return result
	}
	timelineWriter, err := newBusinessTimelineWriter(cfg.OutputDir, plan.PlannedDuration())
	if err != nil {
		result.timelineErr = err
	}
	stats := newRuntimeStats(cfg.FailureSampleLimit)
	metricsCh := make(chan BusinessMetric, 4096)
	var collector sync.WaitGroup
	collector.Add(1)
	go func() {
		defer collector.Done()
		for metric := range metricsCh {
			result.metricState.add(metric)
			if err := timelineWriter.write(metric); err != nil && result.timelineErr == nil {
				result.timelineErr = err
			}
		}
	}()

	ifaces := interfaceIndex(scenarioFile)
	scenarios := enabledBusinessScenarios(scenarioFile.Scenarios)
	if len(scenarios) == 0 {
		close(metricsCh)
		collector.Wait()
		if closeErr := timelineWriter.close(); result.timelineErr == nil {
			result.timelineErr = closeErr
		}
		result.WGStatsError = "no enabled business scenario"
		return result
	}
	client := newBusinessHTTPClient(cfg, stats)
	runStartedAt := time.Now()
	source := &businessAssignmentSource{contexts: contexts}
	factory := func(assignment vuscheduler.Assignment, _ vuscheduler.Reporter) vuscheduler.Worker {
		return &businessUnifiedWorker{
			cfg:        cfg,
			context:    contexts[assignment.CSVRow],
			scenarios:  scenarios,
			interfaces: ifaces,
			client:     client,
			metrics:    metricsCh,
			stats:      stats,
			rng:        rand.New(rand.NewSource(time.Now().UnixNano() + int64(assignment.UserID))),
		}
	}
	const maxRetainedSnapshots = 1800
	runtimeSnapshots := make([]vuscheduler.Snapshot, 0, 256)
	var runtimeMu sync.Mutex
	retainInterval := vuscheduler.RetentionSnapshotInterval(plan.PlannedDuration(), maxRetainedSnapshots)
	lastRuntimeWrite := time.Time{}
	lastLiveSummaryAt := time.Time{}
	liveSummaryInterval := time.Duration(maxInt(1, cfg.CollectIntervalSec)) * time.Second
	writeRuntime := func(snapshot vuscheduler.Snapshot) {
		runtimeWrite := lastRuntimeWrite.IsZero() || snapshot.At.Sub(lastRuntimeWrite) >= retainInterval
		liveWrite := lastLiveSummaryAt.IsZero() || snapshot.At.Sub(lastLiveSummaryAt) >= liveSummaryInterval
		if !runtimeWrite && !liveWrite {
			return
		}
		var timeline []vuscheduler.Snapshot
		if runtimeWrite {
			lastRuntimeWrite = snapshot.At
			runtimeMu.Lock()
			runtimeSnapshots = append(runtimeSnapshots, snapshot)
			if len(runtimeSnapshots) > maxRetainedSnapshots {
				runtimeSnapshots = runtimeSnapshots[len(runtimeSnapshots)-maxRetainedSnapshots:]
			}
			timeline = append([]vuscheduler.Snapshot(nil), runtimeSnapshots...)
			runtimeMu.Unlock()
			if cfg.OutputDir != "" {
				_ = writeBusinessJSON(filepath.Join(cfg.OutputDir, "scheduler_runtime.json"), map[string]any{
					"load_model": plan.Model, "planned_duration_sec": int(plan.PlannedDuration() / time.Second), "runtime_timeline": timeline, "runtime": snapshot,
				})
			}
		}
		if cfg.OutputDir != "" && liveWrite {
			// The status endpoint prefers live_summary.json.  Unified scheduling used
			// to emit only scheduler_runtime.json, so a running business job exposed no
			// samples or elapsed time to the GUI until it had already finished.
			if timeline == nil {
				runtimeMu.Lock()
				timeline = append([]vuscheduler.Snapshot(nil), runtimeSnapshots...)
				runtimeMu.Unlock()
			}
			liveResult := BusinessRunResult{
				metricState:     result.metricState,
				RuntimeTimeline: timeline,
				FailureSample:   stats.failureSamples(),
				Capacity: BusinessCapacitySummary{
					MaxVirtualUsers:                     int64(plan.PeakConcurrency()),
					MaxBusinessUsers:                    atomic.LoadInt64(&stats.maxUsers),
					MaxBusinessTCPTLSConnections:        atomic.LoadInt64(&stats.maxConn),
					NewBusinessConnections:              atomic.LoadInt64(&stats.newConn),
					NewBusinessConnectionsPerSecPeak:    stats.newConnectionPeakPerSec(),
					NewBusinessConnectionsPerSecBuckets: stats.connectionRateBuckets(),
					ConnectionMode:                      cfg.ConnectionMode,
				},
			}
			_ = writeBusinessJSON(filepath.Join(cfg.OutputDir, "live_summary.json"), buildBusinessSummary(cfg, liveResult, runStartedAt, snapshot.At))
			lastLiveSummaryAt = snapshot.At
		}
	}
	schedulerResult := runUnifiedBusinessPlan(context.Background(), plan, source, factory, vuscheduler.Options{
		Tick:             10 * time.Millisecond,
		Snapshot:         writeRuntime,
		SnapshotInterval: retainInterval,
		MaxSnapshots:     maxRetainedSnapshots,
	})
	close(metricsCh)
	collector.Wait()
	if err := timelineWriter.close(); result.timelineErr == nil {
		result.timelineErr = err
	}
	result.FailureSample = stats.failureSamples()
	result.RuntimeTimeline = schedulerResult.Snapshots
	result.Capacity = BusinessCapacitySummary{
		MaxVirtualUsers:                     int64(plan.PeakConcurrency()),
		MaxBusinessUsers:                    atomic.LoadInt64(&stats.maxUsers),
		MaxBusinessTCPTLSConnections:        atomic.LoadInt64(&stats.maxConn),
		NewBusinessConnections:              atomic.LoadInt64(&stats.newConn),
		NewBusinessConnectionsPerSecPeak:    stats.newConnectionPeakPerSec(),
		NewBusinessConnectionsPerSecBuckets: stats.connectionRateBuckets(),
		ConnectionMode:                      cfg.ConnectionMode,
	}
	return result
}

func runUnifiedBusinessPlan(ctx context.Context, plan loadplan.Plan, source vuscheduler.AssignmentSource, factory vuscheduler.Factory, opts vuscheduler.Options) vuscheduler.Result {
	return vuscheduler.Run(ctx, plan, source, factory, opts)
}
