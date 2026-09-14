package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
		"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

// WireGuardStormRequest defines the payload for triggering a reconnect storm.
type WireGuardStormRequest struct {
	Concurrency int  `json:"concurrency,omitempty"` // Goroutines to trigger storm (default 32)
	ProbeSync   bool `json:"probe_sync,omitempty"`   // Wait and probe handshake recovery (default true)
	TimeoutSec  int  `json:"timeout_sec,omitempty"`  // Max wait time for recovery in seconds (default 30)
}

// WireGuardStormResponse returns the results of the thundering herd reconnect storm.
type WireGuardStormResponse struct {
	OK                  bool     `json:"ok"`
	JobID               string   `json:"job_id"`
	TotalClients        int      `json:"total_clients"`
	TriggeredClients    int      `json:"triggered_clients"`
	TriggerFailed       int      `json:"trigger_failed"`
	TriggerDurationMs   int64    `json:"trigger_duration_ms"`
	RecoveredClients    int      `json:"recovered_clients"`
	RecoveryRatePercent float64  `json:"recovery_rate_percent"`
	RecoveryDurationMs  int64    `json:"recovery_duration_ms"`
	Messages            []string `json:"messages,omitempty"`
}

// handleWireGuardClientsStorm triggers a thundering herd reconnect storm across netns instances.
func (s *Server) handleWireGuardClientsStorm(w http.ResponseWriter, r *http.Request, parent *Job) {
	var req WireGuardStormRequest
	if r.Body != nil {
		_ = decodeJSON(r.Body, &req)
	}
	if req.Concurrency <= 0 {
		req.Concurrency = 32
	}
	if req.TimeoutSec <= 0 {
		req.TimeoutSec = 30
	}

	instances, err := readWireGuardClientInstances(parent.OutputDir)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if len(instances) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no client instances found"})
		return
	}

	resp := executeWireGuardStorm(parent, instances, req)
	writeJSON(w, http.StatusOK, resp)
}

// executeWireGuardStorm performs concurrent reconnect triggers and measures recovery.
func executeWireGuardStorm(job *Job, instances []WireGuardClientInstance, req WireGuardStormRequest) WireGuardStormResponse {
	startTime := time.Now()
	total := len(instances)

	concurrency := req.Concurrency
	if concurrency > total {
		concurrency = total
	}
	if concurrency <= 0 {
		concurrency = 1
	}

	var triggered int64
	var failed int64
	var wg sync.WaitGroup
	ch := make(chan WireGuardClientInstance, total)
	for _, inst := range instances {
		ch <- inst
	}
	close(ch)

	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for inst := range ch {
				if err := triggerSingleClientReconnect(inst); err != nil {
					atomic.AddInt64(&failed, 1)
				} else {
					atomic.AddInt64(&triggered, 1)
				}
			}
		}()
	}
	wg.Wait()
	triggerDuration := time.Since(startTime).Milliseconds()

	resp := WireGuardStormResponse{
		OK:                failed == 0,
		JobID:             job.ID,
		TotalClients:      total,
		TriggeredClients:  int(triggered),
		TriggerFailed:     int(failed),
		TriggerDurationMs: triggerDuration,
		Messages:          make([]string, 0),
	}

	// If probe_sync is requested, poll handshake recovery up to TimeoutSec
	if req.ProbeSync && total > 0 {
		recoveryStart := time.Now()
		deadline := recoveryStart.Add(time.Duration(req.TimeoutSec) * time.Second)
		recovered := 0

		for time.Now().Before(deadline) {
			recovered = probeHandshakeRecoveredCount(instances)
			if recovered >= total {
				break
			}
			time.Sleep(500 * time.Millisecond)
		}

		recoveryDuration := time.Since(recoveryStart).Milliseconds()
		resp.RecoveredClients = recovered
		resp.RecoveryRatePercent = float64(recovered) / float64(total) * 100.0
		resp.RecoveryDurationMs = recoveryDuration
		if recovered < total {
			resp.Messages = append(resp.Messages, fmt.Sprintf("storm recovery timeout: %d/%d recovered in %dms", recovered, total, recoveryDuration))
		}
	}

	// Persist storm event record into job's output directory
	persistStormResult(job.OutputDir, resp)

	return resp
}

// triggerSingleClientReconnect resets the peer endpoint or runs a quick probe to force a Noise handshake.
func triggerSingleClientReconnect(inst WireGuardClientInstance) error {
	if inst.Namespace == "" || inst.Interface == "" {
		return fmt.Errorf("invalid instance namespace or interface")
	}

	// If PeerPublicKey and Endpoint are known, refresh peer endpoint to force re-handshake
	if inst.PeerPublicKey != "" && inst.Endpoint != "" {
		_, err := commandOutputWithTimeout(5*time.Second, "ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "peer", inst.PeerPublicKey, "endpoint", inst.Endpoint)
		if err == nil {
			return nil
		}
	}

	// Fallback: ping gateway tunnel IP with 1 packet to trigger Noise handshake
	target := inst.GatewayTunnelIP
	if target == "" {
		target = "1.1.1.1"
	}
	_, err := commandOutputWithTimeout(3*time.Second, "ip", "netns", "exec", inst.Namespace, "ping", "-c", "1", "-W", "1", target)
	return err
}

// probeHandshakeRecoveredCount counts how many instances have completed a handshake within the last 15 seconds.
func probeHandshakeRecoveredCount(instances []WireGuardClientInstance) int {
	recovered := 0
	now := time.Now().Unix()
	for _, inst := range instances {
		if inst.Namespace == "" || inst.Interface == "" {
			continue
		}
		// Inspect dump
		out, err := commandOutputWithTimeout(3*time.Second, "ip", "netns", "exec", inst.Namespace, "wg", "show", inst.Interface, "latest-handshakes")
		if err == nil {
			var peer string
			var hs int64
			if _, scanErr := fmt.Sscanf(string(out), "%s %d", &peer, &hs); scanErr == nil && hs > 0 {
				if now-hs <= 15 {
					recovered++
				}
			}
		}
	}
	return recovered
}

func persistStormResult(outputDir string, result WireGuardStormResponse) {
	if outputDir == "" {
		return
	}
	b, err := json.MarshalIndent(result, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(filepath.Join(outputDir, "storm_result.json"), b, 0o644)
}
