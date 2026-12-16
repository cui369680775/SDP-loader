package main

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"quic-loader/internal/jobrunner"
)

const (
	maxRetainedJobRecords      = 200
	terminalJobRecordRetention = 72 * time.Hour
	jobOutputRetention         = 7 * 24 * time.Hour
	minRetainedJobOutputDirs   = 30
	jobRetentionSweepInterval  = 30 * time.Minute
)

func (s *Server) startJobRetentionSweeper() {
	go func() {
		s.pruneJobRecords(time.Now())
		s.pruneOldJobOutputs(time.Now())
		ticker := time.NewTicker(jobRetentionSweepInterval)
		defer ticker.Stop()
		for now := range ticker.C {
			s.pruneJobRecords(now)
			s.pruneOldJobOutputs(now)
		}
	}()
}

// pruneJobRecords keeps Agent memory bounded on multi-day runs and repeated
// start/stop cycles. Running/stopping jobs are never evicted.
func (s *Server) pruneJobRecords(now time.Time) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	type entry struct {
		id       string
		finished time.Time
	}
	terminal := make([]entry, 0, len(s.jobs))
	for id, job := range s.jobs {
		if job == nil {
			continue
		}
		job.Mu.Lock()
		status := job.Status
		finished := job.FinishedAt
		started := job.StartedAt
		job.Mu.Unlock()
		if !jobrunner.IsTerminalStatus(status) {
			continue
		}
		if finished.IsZero() {
			finished = started
		}
		terminal = append(terminal, entry{id: id, finished: finished})
	}
	sort.Slice(terminal, func(i, j int) bool { return terminal[i].finished.Before(terminal[j].finished) })
	removed := 0
	for _, item := range terminal {
		if len(s.jobs) <= maxRetainedJobRecords && now.Sub(item.finished) <= terminalJobRecordRetention {
			continue
		}
		if _, ok := s.jobs[item.id]; !ok {
			continue
		}
		delete(s.jobs, item.id)
		removed++
	}
	if removed == 0 {
		return 0
	}
	order := s.order[:0]
	for _, id := range s.order {
		if _, ok := s.jobs[id]; ok {
			order = append(order, id)
		}
	}
	s.order = order
	return removed
}

func looksLikeJobOutputDir(name string) bool {
	for _, prefix := range []string{
		"mixed-", "business-", "seed-", "wg-", "tunnel-",
		"self-update-", "run-", "control-", "wireguard-",
	} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// pruneOldJobOutputs only removes old, non-active job directories beyond the
// newest minRetainedJobOutputDirs so recent results stay available.
func (s *Server) pruneOldJobOutputs(now time.Time) int {
	workDir := strings.TrimSpace(s.workDir)
	if workDir == "" {
		return 0
	}
	absWorkDir, err := filepath.Abs(workDir)
	if err != nil {
		return 0
	}
	entries, err := os.ReadDir(workDir)
	if err != nil {
		return 0
	}
	type dirInfo struct {
		name string
		path string
		mod  time.Time
	}
	s.mu.Lock()
	active := make(map[string]bool, len(s.jobs))
	for id, job := range s.jobs {
		if job == nil {
			continue
		}
		job.Mu.Lock()
		status := job.Status
		job.Mu.Unlock()
		if !jobrunner.IsTerminalStatus(status) {
			active[id] = true
		}
	}
	s.mu.Unlock()
	dirs := make([]dirInfo, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || !looksLikeJobOutputDir(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		fullPath := filepath.Join(absWorkDir, entry.Name())
		rel, relErr := filepath.Rel(absWorkDir, fullPath)
		if relErr != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
			continue
		}
		dirs = append(dirs, dirInfo{name: entry.Name(), path: fullPath, mod: info.ModTime()})
	}
	sort.Slice(dirs, func(i, j int) bool { return dirs[i].mod.After(dirs[j].mod) })
	removed := 0
	for index, dir := range dirs {
		if index < minRetainedJobOutputDirs {
			continue
		}
		if now.Sub(dir.mod) < jobOutputRetention || active[dir.name] {
			continue
		}
		if err := os.RemoveAll(dir.path); err == nil {
			removed++
		}
	}
	return removed
}
