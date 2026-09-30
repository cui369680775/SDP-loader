package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// WireGuardStormRequest defines the payload for triggering a reconnect storm.
type WireGuardStormRequest struct {
	Concurrency int   `json:"concurrency,omitempty"` // 工作协程数（默认 32）
	Workers     int   `json:"workers,omitempty"`     // GUI 早期字段名，等价于 concurrency
	ProbeSync   *bool `json:"probe_sync,omitempty"`  // 等待并探测握手恢复；缺省为 true
	TimeoutSec  int   `json:"timeout_sec,omitempty"` // 恢复等待上限秒数（默认 30）
}

// WireGuardStormResponse returns the results of the thundering herd reconnect storm.
type WireGuardStormResponse struct {
	OK                  bool     `json:"ok"`
	JobID               string   `json:"job_id"`
	TotalClients        int      `json:"total_clients"`
	TriggeredClients    int      `json:"triggered_clients"`
	TriggerFailed       int      `json:"trigger_failed"`
	TriggerDurationMs   int64    `json:"trigger_duration_ms"`
	TriggerErrors       []string `json:"trigger_errors,omitempty"`
	RecoveredClients    int      `json:"recovered_clients"`
	RecoveryRatePercent float64  `json:"recovery_rate_percent"`
	RecoveryDurationMs  int64    `json:"recovery_duration_ms"`
	// MaxRecoveryMs/AvgRecoveryMs 是从触发到观测到新握手的恢复耗时，
	// GUI 端展示为"最大/平均 RTO"。
	MaxRecoveryMs int64    `json:"max_recovery_ms"`
	AvgRecoveryMs int64    `json:"avg_recovery_ms"`
	Messages      []string `json:"messages,omitempty"`
}

// handleWireGuardClientsStorm triggers a thundering herd reconnect storm across netns instances.
func (s *Server) handleWireGuardClientsStorm(w http.ResponseWriter, r *http.Request, parent *jobrunner.Job) {
	var req WireGuardStormRequest
	if r.Body != nil {
		_ = decodeJSON(r.Body, &req)
	}
	if req.Concurrency <= 0 {
		req.Concurrency = req.Workers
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

func stormInstanceKey(inst WireGuardClientInstance) string {
	return inst.Namespace + "|" + inst.Interface
}

// executeWireGuardStorm performs concurrent reconnect triggers and measures recovery.
//
// 三个历史缺陷在这里修复：
//  1. probe_sync 此前默认 false，旧 GUI 不传该字段时恢复探测被整体跳过，
//     "成功恢复 0、恢复耗时 0ms" 是必然结果而不是环境结论；
//  2. 观测"恢复"只看 15 秒内握手、没有触发时刻基线，既会漏掉慢恢复，
//     也会把风暴前就存在的新握手误计为恢复；
//  3. 逐个串行探测 500 个 namespace 一轮就要数秒到数十秒，远超轮询节奏。
//     现在：并发探测 + 每实例触发时刻基线 + 恢复耗时（RTO）统计。
func executeWireGuardStorm(job *jobrunner.Job, instances []WireGuardClientInstance, req WireGuardStormRequest) WireGuardStormResponse {
	startTime := time.Now()
	total := len(instances)

	concurrency := req.Concurrency
	if concurrency > total {
		concurrency = total
	}
	if concurrency <= 0 {
		concurrency = 1
	}
	probeSync := req.ProbeSync == nil || *req.ProbeSync

	var triggered int64
	var failed int64
	var triggerErrMu sync.Mutex
	triggerErrors := make([]string, 0, 4)
	var triggerWg sync.WaitGroup
	triggerTimes := &sync.Map{} // instance key → trigger time
	ch := make(chan WireGuardClientInstance, total)
	for _, inst := range instances {
		ch <- inst
	}
	close(ch)

	for i := 0; i < concurrency; i++ {
		triggerWg.Add(1)
		go func() {
			defer triggerWg.Done()
			for inst := range ch {
				triggeredAt := time.Now()
				if err := triggerSingleClientReconnect(inst); err != nil {
					atomic.AddInt64(&failed, 1)
					triggerErrMu.Lock()
					if len(triggerErrors) < 10 {
						triggerErrors = append(triggerErrors, fmt.Sprintf("%s/%s: %v", inst.Namespace, inst.Interface, err))
					}
					triggerErrMu.Unlock()
				} else {
					atomic.AddInt64(&triggered, 1)
					triggerTimes.Store(stormInstanceKey(inst), triggeredAt)
				}
			}
		}()
	}
	triggerWg.Wait()
	triggerDuration := time.Since(startTime).Milliseconds()

	resp := WireGuardStormResponse{
		OK:                failed == 0,
		JobID:             job.ID,
		TotalClients:      total,
		TriggeredClients:  int(triggered),
		TriggerFailed:     int(failed),
		TriggerDurationMs: triggerDuration,
		TriggerErrors:     triggerErrors,
		Messages:          make([]string, 0),
	}

	if probeSync && triggered > 0 {
		recoveryStart := time.Now()
		deadline := recoveryStart.Add(time.Duration(req.TimeoutSec) * time.Second)
		recoveredAt := &sync.Map{} // instance key → first-seen recovery time

		for {
			probeStormRecoveryPass(instances, triggerTimes, recoveredAt, concurrency)
			count, maxMs, avgMs := stormRecoveryStats(triggerTimes, recoveredAt)
			resp.RecoveredClients = count
			resp.MaxRecoveryMs = maxMs
			resp.AvgRecoveryMs = avgMs
			if count >= int(triggered) || time.Now().After(deadline) {
				break
			}
			time.Sleep(500 * time.Millisecond)
		}

		resp.RecoveryDurationMs = time.Since(recoveryStart).Milliseconds()
		resp.RecoveryRatePercent = float64(resp.RecoveredClients) / float64(total) * 100.0
		if resp.RecoveredClients < int(triggered) {
			resp.Messages = append(resp.Messages,
				fmt.Sprintf("storm recovery timeout: %d/%d triggered clients recovered in %dms", resp.RecoveredClients, triggered, resp.RecoveryDurationMs))
		}
	}

	persistStormResult(job.OutputDir, resp)
	return resp
}

// probeStormRecoveryPass scans every instance once, in parallel: a client
// counts as recovered when its latest handshake is not older than its own
// trigger moment (second granularity with 1s skew allowance).
func probeStormRecoveryPass(instances []WireGuardClientInstance, triggerTimes *sync.Map, recoveredAt *sync.Map, workers int) {
	if workers <= 0 {
		workers = 32
	}
	if workers > len(instances) {
		workers = len(instances)
	}
	if workers <= 0 {
		return
	}
	var wg sync.WaitGroup
	ch := make(chan WireGuardClientInstance, len(instances))
	for _, inst := range instances {
		ch <- inst
	}
	close(ch)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for inst := range ch {
				key := stormInstanceKey(inst)
				if _, done := recoveredAt.Load(key); done {
					continue
				}
				triggerRaw, ok := triggerTimes.Load(key)
				if !ok {
					continue // 触发失败的实例不参与恢复统计
				}
				triggeredAt := triggerRaw.(time.Time)
				handshake := latestHandshakeSeconds(inst.Namespace, inst.Interface)
				if handshake <= 0 || handshake+1 < triggeredAt.Unix() {
					continue
				}
				recoveredAt.Store(key, time.Now())
			}
		}()
	}
	wg.Wait()
}

func stormRecoveryStats(triggerTimes *sync.Map, recoveredAt *sync.Map) (count int, maxMs int64, avgMs int64) {
	var sum int64
	recoveredAt.Range(func(key, value any) bool {
		triggerRaw, ok := triggerTimes.Load(key.(string))
		if !ok {
			return true
		}
		rto := value.(time.Time).Sub(triggerRaw.(time.Time)).Milliseconds()
		if rto < 0 {
			rto = 0
		}
		count++
		sum += rto
		if rto > maxMs {
			maxMs = rto
		}
		return true
	})
	if count > 0 {
		avgMs = sum / int64(count)
	}
	return count, maxMs, avgMs
}

// latestHandshakeSeconds returns the newest latest-handshakes timestamp for
// the interface's peers (0 when unavailable). Tolerates multi-peer output and
// the "none" placeholder that fmt.Sscanf("%s %d") used to choke on.
func latestHandshakeSeconds(namespace, iface string) int64 {
	if namespace == "" || iface == "" {
		return 0
	}
	out, err := jobrunner.CommandOutputWithTimeout(3*time.Second, "ip", "netns", "exec", namespace, "wg", "show", iface, "latest-handshakes")
	if err != nil {
		return 0
	}
	var latest int64
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		ts, err := strconv.ParseInt(fields[len(fields)-1], 10, 64)
		if err == nil && ts > latest {
			latest = ts
		}
	}
	return latest
}

// triggerSingleClientReconnect forces a Noise handshake: refresh the peer
// endpoint (when known) AND always generate traffic with one ping.
//
// 关键修复：仅 `wg set endpoint` 并不会主动发起握手——没有流量时握手根本不会
// 重新开始，探测窗口内自然观测不到恢复。ping 是触发握手的必要动作，而不是
// wg set 失败时的兜底。
func triggerSingleClientReconnect(inst WireGuardClientInstance) error {
	if inst.Namespace == "" || inst.Interface == "" {
		return fmt.Errorf("invalid instance namespace or interface")
	}

	var wgErr error
	wgOK := false
	if inst.PeerPublicKey != "" && inst.Endpoint != "" {
		if _, err := jobrunner.CommandOutputWithTimeout(5*time.Second, "ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "peer", inst.PeerPublicKey, "endpoint", inst.Endpoint); err != nil {
			wgErr = err
		} else {
			wgOK = true
		}
	}

	target := inst.GatewayTunnelIP
	if target == "" {
		target = "1.1.1.1"
	}
	_, pingErr := jobrunner.CommandOutputWithTimeout(3*time.Second, "ip", "netns", "exec", inst.Namespace, "ping", "-c", "1", "-W", "1", target)

	if wgOK || pingErr == nil {
		return nil
	}
	if wgErr != nil {
		return fmt.Errorf("wg set endpoint: %v; ping: %v", wgErr, pingErr)
	}
	return pingErr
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
