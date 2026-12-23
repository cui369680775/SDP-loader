package main

import (
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// requestGate spaces requests so they never exceed the configured rate. It is
// deliberately pacing-based rather than bursty: a shared limiter must not let
// every worker wake at once and recreate a login/session stampede.
type requestGate struct {
	mu       sync.Mutex
	interval time.Duration
	next     time.Time
	waits    atomic.Int64
	waitNS   atomic.Int64
}

func newRequestGate(rps int) *requestGate {
	if rps <= 0 {
		return nil
	}
	interval := time.Second / time.Duration(rps)
	if interval <= 0 {
		interval = time.Nanosecond
	}
	return &requestGate{interval: interval}
}

func (g *requestGate) Wait() {
	if g == nil {
		return
	}
	g.mu.Lock()
	now := time.Now()
	slot := g.next
	if slot.Before(now) {
		slot = now
	}
	g.next = slot.Add(g.interval)
	g.mu.Unlock()

	if wait := time.Until(slot); wait > 0 {
		g.waits.Add(1)
		g.waitNS.Add(int64(wait))
		time.Sleep(wait)
	}
}

func (g *requestGate) stats() RequestGateStats {
	if g == nil {
		return RequestGateStats{}
	}
	return RequestGateStats{Waits: g.waits.Load(), WaitMs: g.waitNS.Load() / int64(time.Millisecond)}
}

type RequestGateStats struct {
	Waits  int64 `json:"waits"`
	WaitMs int64 `json:"wait_ms"`
}

type RateLimitStats struct {
	Global       RequestGateStats `json:"global"`
	Login        RequestGateStats `json:"login"`
	Logout       RequestGateStats `json:"logout"`
	Refresh      RequestGateStats `json:"refresh"`
	AccessPolicy RequestGateStats `json:"access_policy"`
	Other        RequestGateStats `json:"other"`
}

type requestRateLimitSet struct {
	global       *requestGate
	login        *requestGate
	logout       *requestGate
	refresh      *requestGate
	accessPolicy *requestGate
}

func newRequestRateLimitSet(cfg Config, accessPolicyOverride int) *requestRateLimitSet {
	accessPolicyRPS := cfg.AccessPolicyRPS
	if accessPolicyOverride >= 0 {
		accessPolicyRPS = accessPolicyOverride
	}
	return &requestRateLimitSet{
		global:       newRequestGate(cfg.GlobalRPS),
		login:        newRequestGate(cfg.LoginRPS),
		logout:       newRequestGate(cfg.LogoutRPS),
		refresh:      newRequestGate(cfg.RefreshRPS),
		accessPolicy: newRequestGate(accessPolicyRPS),
	}
}

func (s *requestRateLimitSet) empty() bool {
	return s == nil || (s.global == nil && s.login == nil && s.logout == nil &&
		s.refresh == nil && s.accessPolicy == nil)
}

func (s *requestRateLimitSet) Wait(kind string) {
	if s == nil {
		return
	}
	s.global.Wait()
	switch kind {
	case "login":
		s.login.Wait()
	case "logout":
		s.logout.Wait()
	case "refresh":
		s.refresh.Wait()
	case "accessPolicy":
		s.accessPolicy.Wait()
	}
}

func (s *requestRateLimitSet) Stats() RateLimitStats {
	if s == nil {
		return RateLimitStats{}
	}
	var out RateLimitStats
	out.Global = s.global.stats()
	out.Login = s.login.stats()
	out.Logout = s.logout.stats()
	out.Refresh = s.refresh.stats()
	out.AccessPolicy = s.accessPolicy.stats()
	// "other" has no dedicated gate; its global gate covers it.
	out.Other = RequestGateStats{}
	return out
}

func mergeRequestGateStats(a, b RequestGateStats) RequestGateStats {
	return RequestGateStats{Waits: a.Waits + b.Waits, WaitMs: a.WaitMs + b.WaitMs}
}

func mergeRateLimitStats(a, b RateLimitStats) RateLimitStats {
	return RateLimitStats{
		Global:       mergeRequestGateStats(a.Global, b.Global),
		Login:        mergeRequestGateStats(a.Login, b.Login),
		Logout:       mergeRequestGateStats(a.Logout, b.Logout),
		Refresh:      mergeRequestGateStats(a.Refresh, b.Refresh),
		AccessPolicy: mergeRequestGateStats(a.AccessPolicy, b.AccessPolicy),
		Other:        mergeRequestGateStats(a.Other, b.Other),
	}
}

func stepRateKind(path string) string {
	p := strings.ToLower(strings.TrimSpace(path))
	switch {
	case strings.Contains(p, "/controller/authn/login"):
		return "login"
	case strings.Contains(p, "/controller/authn/logout"):
		return "logout"
	case strings.Contains(p, "refreshtoken"):
		return "refresh"
	case strings.Contains(p, "/strategy/accesspolicy"):
		return "accessPolicy"
	case p == "":
		return ""
	default:
		return "other"
	}
}

func attachRateLimiters(steps []scenarioStep, limits *requestRateLimitSet) []scenarioStep {
	if limits.empty() {
		return steps
	}
	out := make([]scenarioStep, len(steps))
	copy(out, steps)
	for i := range out {
		kind := stepRateKind(out[i].path)
		if kind == "" {
			continue
		}
		out[i].rateKind = kind
		out[i].rateLimits = limits
	}
	return out
}
