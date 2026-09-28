package main

import (
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// The GUI derives a start's idempotency key from the run history id plus the
// shard index, so a retry after its own client-side timeout (the browser gives
// up at 30s while the proxy waits 35s) or a double click resolves to the same
// key. Without this, either the Agent started a second loader against the same
// target - doubling the load and corrupting acceptance numbers - or the Manager
// held a 35s dispatch and an iperf port lease for a request nobody needs.
const (
	requestIDHeader = "X-Request-Id"
	// startKeyTTL bounds how long a finished start is remembered for dedup.
	startKeyTTL = 30 * time.Minute
	// startKeyGrace releases a reservation whose dispatch never completed.
	startKeyGrace = 2 * time.Minute
	// startKeyMaxEntries caps the map; entries are tiny.
	startKeyMaxEntries = 512
)

type recentStart struct {
	jobID     string
	createdAt time.Time
}

var (
	startKeyMu      sync.Mutex
	recentStartKeys = map[string]recentStart{}
)

func startKeyFor(agentID, requestID string) string {
	return agentID + "\x00" + requestID
}

func isJobStartRequest(method, requestPath string) bool {
	if !strings.EqualFold(strings.TrimSpace(method), "POST") {
		return false
	}
	return strings.HasSuffix(strings.TrimSuffix(strings.TrimSpace(requestPath), "?"), "/start")
}

func pruneStartKeysLocked(now time.Time) {
	for key, entry := range recentStartKeys {
		expired := now.Sub(entry.createdAt) > startKeyTTL
		unfinished := entry.jobID == "" && now.Sub(entry.createdAt) > startKeyGrace
		if expired || unfinished {
			delete(recentStartKeys, key)
		}
	}
	for len(recentStartKeys) > startKeyMaxEntries {
		for key := range recentStartKeys {
			delete(recentStartKeys, key)
		}
	}
}

// reserveStartKey claims the key for one dispatch. It reports false when the
// same key is already in flight, which is the request that must not be queued
// a second time.
func reserveStartKey(agentID, requestID string) bool {
	key := startKeyFor(agentID, requestID)
	now := time.Now()
	startKeyMu.Lock()
	defer startKeyMu.Unlock()
	pruneStartKeysLocked(now)
	if _, exists := recentStartKeys[key]; exists {
		return false
	}
	recentStartKeys[key] = recentStart{createdAt: now}
	return true
}

// resolvedStartJobID reports the job an earlier start with this key resolved to,
// so the caller is handed the original job instead of a new one.
func resolvedStartJobID(agentID, requestID string) (string, bool) {
	key := startKeyFor(agentID, requestID)
	startKeyMu.Lock()
	defer startKeyMu.Unlock()
	entry, exists := recentStartKeys[key]
	if !exists || entry.jobID == "" {
		return "", false
	}
	return entry.jobID, true
}

func completeStartKey(agentID, requestID string, body []byte) {
	var response struct {
		JobID string `json:"job_id"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return
	}
	jobID := strings.TrimSpace(response.JobID)
	if jobID == "" {
		return
	}
	key := startKeyFor(agentID, requestID)
	startKeyMu.Lock()
	defer startKeyMu.Unlock()
	entry, exists := recentStartKeys[key]
	if !exists {
		return
	}
	entry.jobID = jobID
	recentStartKeys[key] = entry
}

// releaseStartKey drops a reservation whose dispatch failed, so a genuine retry
// is not blocked by our own bookkeeping.
func releaseStartKey(agentID, requestID string) {
	key := startKeyFor(agentID, requestID)
	startKeyMu.Lock()
	defer startKeyMu.Unlock()
	entry, exists := recentStartKeys[key]
	if exists && entry.jobID == "" {
		delete(recentStartKeys, key)
	}
}
