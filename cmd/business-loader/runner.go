package main

import (
	"context"
	"math/rand"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"quic-loader/internal/flow"
)

func runBusinessLoad(cfg BusinessConfig, scenarioFile BusinessScenarioFile, contexts []UserContext) BusinessRunResult {
	if cfg.ConnectionMode == "hold_open" {
		return runBusinessHoldOpen(cfg, scenarioFile, contexts)
	}
	if cfg.LoadPlan != nil {
		plan, err := normalizedBusinessPlan(cfg)
		if err != nil {
			return BusinessRunResult{WGStatsError: err.Error()}
		}
		return runUnifiedBusinessLoad(cfg, plan, scenarioFile, contexts)
	}
	stats := &runtimeStats{
		failureLimit:   cfg.FailureSampleLimit,
		failureSamples: make(chan BusinessFailureSample, maxInt(1, cfg.FailureSampleLimit)),
	}
	result := BusinessRunResult{metricState: newBusinessMetricAccumulator()}
	timeline, err := newBusinessTimelineWriter(cfg.OutputDir, cfg.Duration)
	if err != nil {
		result.timelineErr = err
	}
	if cfg.WGInterface != "" {
		if start, err := readWGInterfaceStats(cfg.WGInterface); err == nil {
			result.WGStart = start
		} else {
			result.WGStatsError = err.Error()
		}
	}

	runStartedAt := time.Now()
	deadline := runStartedAt.Add(cfg.Duration)
	metricsCh := make(chan BusinessMetric, 4096)
	var collect sync.WaitGroup
	collect.Add(1)
	go func() {
		defer collect.Done()
		ticker := time.NewTicker(time.Duration(maxInt(1, cfg.CollectIntervalSec)) * time.Second)
		defer ticker.Stop()
		for metric := range metricsCh {
			result.metricState.add(metric)
			if err := timeline.write(metric); err != nil && result.timelineErr == nil {
				result.timelineErr = err
			}
		Drain:
			for {
				select {
				case extra, ok := <-metricsCh:
					if !ok {
						return
					}
					result.metricState.add(extra)
					if err := timeline.write(extra); err != nil && result.timelineErr == nil {
						result.timelineErr = err
					}
				default:
					break Drain
				}
			}
			select {
			case <-ticker.C:
				writeLiveBusinessSummary(cfg, result, result.metricState, stats, runStartedAt, time.Now())
			default:
			}
		}
	}()

	var rate <-chan time.Time
	var rateTicker *time.Ticker
	if cfg.RPS > 0 {
		interval := time.Duration(float64(time.Second) / cfg.RPS)
		if interval <= 0 {
			interval = time.Nanosecond
		}
		rateTicker = time.NewTicker(interval)
		rate = rateTicker.C
		defer rateTicker.Stop()
	}

	client := newBusinessHTTPClient(cfg, stats)
	ifaces := interfaceIndex(scenarioFile)
	scenarios := enabledBusinessScenarios(scenarioFile.Scenarios)
	var nextContext uint64
	var workers sync.WaitGroup
	for i := 0; i < cfg.Concurrency; i++ {
		workers.Add(1)
		go func(workerID int) {
			defer workers.Done()
			rng := rand.New(rand.NewSource(time.Now().UnixNano() + int64(workerID)))
			iteration := 0
			for time.Now().Before(deadline) {
				if cfg.Iterations > 0 {
					if iteration >= cfg.Iterations {
						return
					}
					iteration++
				}
				if rate != nil {
					select {
					case <-rate:
					case <-time.After(time.Until(deadline)):
						return
					}
				}
				idx := int(atomic.AddUint64(&nextContext, 1)-1) % len(contexts)
				ctx := cloneUserContext(contexts[idx])
				curUsers := atomic.AddInt64(&stats.activeUsers, 1)
				updateMax(&stats.maxUsers, curUsers)
				runScenarioOnce(client, ctx, pickScenario(scenarios, rng), ifaces, metricsCh, deadline, rng)
				atomic.AddInt64(&stats.activeUsers, -1)
			}
		}(i)
	}
	workers.Wait()
	close(metricsCh)
	collect.Wait()
	if err := timeline.close(); result.timelineErr == nil {
		result.timelineErr = err
	}

	if cfg.WGInterface != "" {
		if end, err := readWGInterfaceStats(cfg.WGInterface); err == nil {
			result.WGEnd = end
		} else if result.WGStatsError == "" {
			result.WGStatsError = err.Error()
		}
	}
	close(stats.failureSamples)
	for sample := range stats.failureSamples {
		if len(result.FailureSample) < cfg.FailureSampleLimit {
			result.FailureSample = append(result.FailureSample, sample)
		}
	}
	result.Capacity = BusinessCapacitySummary{
		MaxVirtualUsers:                     int64(cfg.Concurrency),
		MaxBusinessUsers:                    atomic.LoadInt64(&stats.maxUsers),
		MaxBusinessTCPTLSConnections:        atomic.LoadInt64(&stats.maxConn),
		NewBusinessConnections:              atomic.LoadInt64(&stats.newConn),
		NewBusinessConnectionsPerSecPeak:    stats.newConnectionPeakPerSec(),
		NewBusinessConnectionsPerSecBuckets: stats.connectionRateBuckets(),
		ConnectionMode:                      cfg.ConnectionMode,
	}
	return result
}

func writeLiveBusinessSummary(cfg BusinessConfig, base BusinessRunResult, metrics *businessMetricAccumulator, stats *runtimeStats, start, now time.Time) {
	if cfg.OutputDir == "" {
		return
	}
	if cfg.ConnectionMode != "hold_open" && (metrics == nil || metrics.snapshot().scenarioAll.Total == 0) {
		return
	}
	snapshot := BusinessRunResult{
		metricState:  metrics,
		WGStart:      base.WGStart,
		WGEnd:        base.WGEnd,
		WGStatsError: base.WGStatsError,
		Capacity: BusinessCapacitySummary{
			MaxVirtualUsers:                     int64(cfg.Concurrency),
			MaxBusinessUsers:                    atomic.LoadInt64(&stats.maxUsers),
			MaxBusinessTCPTLSConnections:        atomic.LoadInt64(&stats.maxConn),
			NewBusinessConnections:              atomic.LoadInt64(&stats.newConn),
			NewBusinessConnectionsPerSecPeak:    stats.newConnectionPeakPerSec(),
			NewBusinessConnectionsPerSecBuckets: stats.connectionRateBuckets(),
			ConnectionMode:                      cfg.ConnectionMode,
		},
	}
	if cfg.ConnectionMode == "hold_open" {
		if snapshot.Capacity.MaxBusinessUsers == 0 {
			snapshot.Capacity.MaxBusinessUsers = atomic.LoadInt64(&stats.maxConn)
		}
		snapshot.Capacity.ConnectionPeakBasis = "overlapping_hold_open_windows"
		active := atomic.LoadInt64(&stats.activeConn)
		if active > 0 {
			snapshot.Capacity.HoldOpenConnectionWindows = []HoldOpenConnectionWindow{{
				StartedAtUnixMS: start.UnixMilli(),
				EndedAtUnixMS:   now.UnixMilli(),
				Connections:     active,
			}}
		}
	}
	if cfg.WGInterface != "" {
		if end, err := readWGInterfaceStats(cfg.WGInterface); err == nil {
			snapshot.WGEnd = end
		} else if snapshot.WGStatsError == "" {
			snapshot.WGStatsError = err.Error()
		}
	}
	_ = writeBusinessJSON(filepath.Join(cfg.OutputDir, "live_summary.json"), buildBusinessSummary(cfg, snapshot, start, now))
}

func runScenarioOnce(client *businessHTTPClient, ctx UserContext, scenario BusinessScenario, ifaces map[string]BusinessInterface, out chan<- BusinessMetric, deadline time.Time, rng *rand.Rand) {
	if len(scenario.Flow) > 0 {
		root, hasFlow, err := flow.FromScenario(map[string]any{"flow": scenario.Flow})
		if hasFlow && err == nil {
			_ = (&flow.Executor{Rand: rng, Action: func(_ context.Context, node flow.Node, _ int) error {
				interfaceID, _ := node.Action["interface_id"].(string)
				if iface, ok := ifaces[interfaceID]; ok && time.Now().Before(deadline) {
					out <- client.doStep(ctx, scenario, iface)
				}
				return nil
			}}).Execute(context.Background(), root)
			return
		}
	}
	if scenario.Mode == "weighted_random" {
		step := pickStep(scenario.Steps, rng)
		iface, ok := ifaces[step.InterfaceID]
		if ok && time.Now().Before(deadline) {
			out <- client.doStep(ctx, scenario, iface)
			sleepThink(step.ThinkMs, scenario.ThinkMs, deadline)
		}
		return
	}
	for _, step := range scenario.Steps {
		if !time.Now().Before(deadline) {
			return
		}
		iface, ok := ifaces[step.InterfaceID]
		if !ok {
			continue
		}
		out <- client.doStep(ctx, scenario, iface)
		sleepThink(step.ThinkMs, scenario.ThinkMs, deadline)
	}
}

func enabledBusinessScenarios(scenarios []BusinessScenario) []BusinessScenario {
	out := make([]BusinessScenario, 0, len(scenarios))
	for _, item := range scenarios {
		if !item.Disabled {
			out = append(out, item)
		}
	}
	return out
}

func pickScenario(scenarios []BusinessScenario, rng *rand.Rand) BusinessScenario {
	if len(scenarios) == 1 {
		return scenarios[0]
	}
	total := 0
	for _, item := range scenarios {
		total += maxInt(1, item.Weight)
	}
	n := rng.Intn(total)
	for _, item := range scenarios {
		n -= maxInt(1, item.Weight)
		if n < 0 {
			return item
		}
	}
	return scenarios[0]
}

func pickStep(steps []BusinessScenarioStep, rng *rand.Rand) BusinessScenarioStep {
	if len(steps) == 1 {
		return steps[0]
	}
	total := 0
	for _, item := range steps {
		total += maxInt(1, item.Weight)
	}
	n := rng.Intn(total)
	for _, item := range steps {
		n -= maxInt(1, item.Weight)
		if n < 0 {
			return item
		}
	}
	return steps[0]
}

func sleepThink(stepMs, scenarioMs int, deadline time.Time) {
	ms := stepMs
	if ms <= 0 {
		ms = scenarioMs
	}
	if ms <= 0 {
		return
	}
	d := time.Duration(ms) * time.Millisecond
	if time.Now().Add(d).After(deadline) {
		d = time.Until(deadline)
	}
	if d > 0 {
		time.Sleep(d)
	}
}

func cloneUserContext(in UserContext) UserContext {
	return UserContext{
		User:     in.User,
		CSV:      cloneMap(in.CSV),
		Control:  cloneMap(in.Control),
		Business: cloneMap(in.Business),
	}
}

func cloneMap(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		out[k] = v
	}
	return out
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
