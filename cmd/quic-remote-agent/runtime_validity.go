package main

import (
	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/clientruntime"
)

type agentRuntimeSnapshot struct {
	WorkerLimit     int
	WorkerUsed      int
	QueueDepth      int
	SchedulingP95Ms float64
	MissedTasks     int64
}

func (s *Server) updateRuntimeJob(id string, snapshot agentRuntimeSnapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.runtimeJobs == nil {
		s.runtimeJobs = map[string]agentRuntimeSnapshot{}
	}
	s.runtimeJobs[id] = snapshot
}

func (s *Server) clearRuntimeJob(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.runtimeJobs, id)
}

func (s *Server) currentAgentRuntime(cpuCount, runningJobs int) agentcapacity.RuntimeSnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := agentcapacity.RuntimeSnapshot{WorkerLimit: maxInt(64, cpuCount*8), WorkerUsed: runningJobs}
	runtimeJobCount := 0
	runtimeWorkerUsed := 0
	for _, item := range s.runtimeJobs {
		runtimeJobCount++
		result.WorkerLimit += item.WorkerLimit
		runtimeWorkerUsed += item.WorkerUsed
		result.QueueDepth += item.QueueDepth
		if item.SchedulingP95Ms > result.SchedulingP95Ms {
			result.SchedulingP95Ms = item.SchedulingP95Ms
		}
		result.MissedTasks += item.MissedTasks
	}
	if runtimeJobCount > 0 {
		result.WorkerUsed = maxInt(0, runningJobs-runtimeJobCount) + runtimeWorkerUsed
	}
	return result
}

func runtimeSchedulingP95(aggregator *clientruntime.Aggregator) float64 {
	if aggregator == nil {
		return 0
	}
	snapshot := aggregator.Snapshot()
	group, ok := snapshot.Groups["scheduler"]
	if !ok {
		return 0
	}
	return float64(clientruntime.PercentileMs(group, 0.95))
}
