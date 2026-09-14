package main

import (
	"testing"

	"quic-loader/internal/clientruntime"
)

func TestCurrentAgentRuntimeAggregatesNamespaceJobs(t *testing.T) {
	server := &Server{runtimeJobs: map[string]agentRuntimeSnapshot{
		"job-a": {WorkerLimit: 4, WorkerUsed: 2, QueueDepth: 3, SchedulingP95Ms: 25, MissedTasks: 1},
		"job-b": {WorkerLimit: 8, WorkerUsed: 5, QueueDepth: 7, SchedulingP95Ms: 50, MissedTasks: 2},
	}}

	got := server.currentAgentRuntime(8, 3)
	if got.WorkerLimit != 76 || got.WorkerUsed != 8 || got.QueueDepth != 10 || got.SchedulingP95Ms != 50 || got.MissedTasks != 3 {
		t.Fatalf("runtime snapshot = %+v", got)
	}
}

func TestRuntimeSchedulingP95UsesSchedulerHistogram(t *testing.T) {
	aggregator := clientruntime.NewAggregator(0)
	for _, latency := range []int64{1, 5, 10, 25, 100} {
		aggregator.Add(clientruntime.Metric{Group: "scheduler", Success: true, LatencyMs: latency})
	}
	if got := runtimeSchedulingP95(aggregator); got != 100 {
		t.Fatalf("scheduling p95 = %v, want 100", got)
	}
}
