package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type WireGuardClientsStartRequest struct {
	ClientCount              int    `json:"client_count"`
	NamespacePrefix          string `json:"namespace_prefix"`
	WireGuardInterfacePrefix string `json:"wireguard_interface_prefix"`
	ContextContent           string `json:"context_content"`
	ContextName              string `json:"context_name"`
	ContextPath              string `json:"context_path"`
	CleanupPolicy            string `json:"cleanup_policy"`
	CleanupExisting          bool   `json:"cleanup_existing"`
	TokenRefreshSec          int    `json:"token_refresh_sec,omitempty"`
	InsecureTLS              bool   `json:"insecure_tls,omitempty"`
	ScenarioContent          string `json:"scenario_content,omitempty"`
	CSVContent               string `json:"csv_content,omitempty"`
	// CSVPath lets the GUI hand over a pool the Agent already holds on disk
	// instead of re-pushing tens of MB through the reverse tunnel on every
	// start. An empty CSVContent keeps the classic inline route.
	CSVPath   string `json:"csv_path,omitempty"`
	CSVName   string `json:"csv_name,omitempty"`
	RampUpSec int    `json:"ramp_up_sec,omitempty"`
	// IndexOffset continues the per-job instance numbering from an existing pool
	// (incremental top-up). Namespaces are named after the index, so a top-up
	// that restarted at 1 would collide with the clients already online.
	IndexOffset int `json:"index_offset,omitempty"`
	// CSVStartRow skips the already-consumed user rows when a streaming top-up
	// reuses the CSV the Agent already holds (csv_path): the new clients must
	// authenticate as users that are not already in the pool.
	CSVStartRow          int    `json:"csv_start_row,omitempty"`
	ControlHost          string `json:"control_host,omitempty"`
	ControlPort          int    `json:"control_port,omitempty"`
	ControlPublicKey     string `json:"control_public_key,omitempty"`
	ControlPeerPublicKey string `json:"control_peer_public_key,omitempty"`
	ControlEndpoint      string `json:"control_endpoint,omitempty"`
	ControlKeyStrategy   string `json:"control_key_strategy,omitempty"`
	ControlInsecureTLS   bool   `json:"control_insecure_tls,omitempty"`
	ControlTimeoutSec    int    `json:"control_timeout_sec,omitempty"`
	// ControlConcurrency bounds how many users authenticate in parallel while
	// a pool is being built. It used to be hard-capped at 16, which made pool
	// creation spend most of its time waiting on the control plane's login
	// chain (accessPolicy p50 ~6.9s) instead of building namespaces.
	ControlConcurrency     int     `json:"control_concurrency,omitempty"`
	CapacityInitialClients int     `json:"capacity_initial_clients,omitempty"`
	CapacityStepClients    int     `json:"capacity_step_clients,omitempty"`
	CapacityHoldSec        int     `json:"capacity_hold_sec,omitempty"`
	CapacityMinReadyRate   float64 `json:"capacity_min_ready_rate,omitempty"`
	CapacityMaxFailureRate float64 `json:"capacity_max_failure_rate,omitempty"`
	PoolTTLHours           float64 `json:"pool_ttl_hours,omitempty"`
	PoolID                 string  `json:"pool_id,omitempty"`
	WeakNetworkRatio       float64 `json:"weak_network_ratio,omitempty"`
	WireGuardMode          string  `json:"wireguard_mode,omitempty"`
	WeakNetworkDelayMs     int     `json:"weak_network_delay_ms,omitempty"`
	WeakNetworkJitterMs    int     `json:"weak_network_jitter_ms,omitempty"`
	WeakNetworkLossPercent float64 `json:"weak_network_loss_percent,omitempty"`
	WeakNetworkRateKbps    int     `json:"weak_network_rate_kbps,omitempty"`
}

type WeakNetworkProfile struct {
	Enabled     bool    `json:"enabled"`
	DelayMs     int     `json:"delay_ms,omitempty"`
	JitterMs    int     `json:"jitter_ms,omitempty"`
	LossPercent float64 `json:"loss_percent,omitempty"`
	RateKbps    int     `json:"rate_kbps,omitempty"`
}

type WireGuardClientContext struct {
	Username  string            `json:"username"`
	DevID     string            `json:"devId"`
	WireGuard map[string]string `json:"wireguard"`
}

type WireGuardClientInstance struct {
	Index           int                 `json:"index"`
	Namespace       string              `json:"namespace"`
	Interface       string              `json:"interface"`
	Address         string              `json:"address"`
	Endpoint        string              `json:"endpoint"`
	AllowedIPs      string              `json:"allowed_ips"`
	GatewayTunnelIP string              `json:"gateway_tunnel_ip,omitempty"`
	PeerPublicKey   string              `json:"peer_public_key"`
	MTU             string              `json:"mtu,omitempty"`
	DNS             string              `json:"dns,omitempty"`
	PrivateKeyFile  string              `json:"private_key_file"`
	Username        string              `json:"username,omitempty"`
	DevID           string              `json:"devId,omitempty"`
	WeakNetwork     *WeakNetworkProfile `json:"weak_network,omitempty"`
	WireGuardMode   string              `json:"wireguard_mode,omitempty"`
	// UnderlaySlot pins the namespace's /30 underlay subnet. It is allocated
	// once from a host-wide table and persisted here, so a client keeps the
	// same veth address for its whole life and two pools can never collide.
	UnderlaySlot int `json:"underlay_slot,omitempty"`
}

const defaultWireGuardPoolTTLHours = 2.0

// WireGuardClientPoolMeta describes a reusable client pool asset owned by one
// Agent. The pool outlives individual jobs: reuse refreshes LastUsedAt, and a
// background sweeper reclaims pools past their TTL.
type WireGuardClientPoolMeta struct {
	PoolID             string    `json:"pool_id"`
	ClientsJobID       string    `json:"clients_job_id"`
	NamespacePrefix    string    `json:"namespace_prefix,omitempty"`
	ClientCount        int       `json:"client_count"`
	ReadyClients       int       `json:"ready_clients"`
	CreatedAt          time.Time `json:"created_at"`
	LastUsedAt         time.Time `json:"last_used_at"`
	TTLHours           float64   `json:"ttl_hours"`
	OwnerHistory       string    `json:"owner_history,omitempty"`
	KeepaliveOn        bool      `json:"keepalive_on"`
	ControlInsecureTLS bool      `json:"control_insecure_tls,omitempty"`
	// ContextStart/ContextEnd record how many CSV rows this pool has consumed,
	// so a later session can top the pool up from the correct next user row
	// instead of restarting at the top of the file.
	ContextStart int `json:"context_start"`
	ContextEnd   int `json:"context_end"`
}

func normalizeWireGuardPoolTTLHours(hours float64) float64 {
	if hours <= 0 {
		return defaultWireGuardPoolTTLHours
	}
	if hours < 0.25 {
		return 0.25
	}
	if hours > 24 {
		return 24
	}
	return hours
}

// expired reports whether the pool is past its TTL. The clock starts at the
// last reuse: touchWireGuardPoolMeta refreshes LastUsedAt, so an actively
// reused pool never dies between campaigns while an abandoned one still
// expires TTL hours after its last use (matching the GUI promise "复用时续期，
// 到期后后台自动回收"). Metas without LastUsedAt fall back to CreatedAt.
func (m *WireGuardClientPoolMeta) expired(now time.Time) bool {
	if m == nil {
		return true
	}
	base := m.LastUsedAt
	if base.IsZero() {
		base = m.CreatedAt
	}
	ttl := normalizeWireGuardPoolTTLHours(m.TTLHours)
	return !now.Before(base.Add(time.Duration(ttl * float64(time.Hour))))
}

type WireGuardClientHealth struct {
	Index                  int                 `json:"index"`
	Namespace              string              `json:"namespace"`
	Interface              string              `json:"interface"`
	Username               string              `json:"username,omitempty"`
	Address                string              `json:"address"`
	Endpoint               string              `json:"endpoint"`
	AllowedIPs             string              `json:"allowed_ips,omitempty"`
	ObservedRoutes         []string            `json:"observed_routes,omitempty"`
	NamespaceExists        bool                `json:"namespace_exists"`
	InterfaceExists        bool                `json:"interface_exists"`
	AddressConfigured      bool                `json:"address_configured"`
	RoutesConfigured       int                 `json:"routes_configured"`
	PeerConfigured         bool                `json:"peer_configured"`
	ExpectedPeerPublicKey  string              `json:"expected_peer_public_key,omitempty"`
	ObservedPeerPublicKeys []string            `json:"observed_peer_public_keys,omitempty"`
	LatestHandshakeUnix    int64               `json:"latest_handshake_unix,omitempty"`
	LatestHandshakeAgeSec  int64               `json:"latest_handshake_age_sec,omitempty"`
	TransferRxBytes        int64               `json:"transfer_rx_bytes,omitempty"`
	TransferTxBytes        int64               `json:"transfer_tx_bytes,omitempty"`
	PersistentKeepaliveSec int                 `json:"persistent_keepalive_sec,omitempty"`
	Ready                  bool                `json:"ready"`
	WeakNetwork            *WeakNetworkProfile `json:"weak_network,omitempty"`
	Warnings               []string            `json:"warnings,omitempty"`
	Error                  string              `json:"error,omitempty"`
}

type WireGuardClientsBusinessSummary struct {
	Kind           string           `json:"kind"`
	StartedAt      time.Time        `json:"started_at"`
	FinishedAt     time.Time        `json:"finished_at,omitempty"`
	Clients        int              `json:"clients"`
	Done           int              `json:"done"`
	Failed         int              `json:"failed"`
	Results        []map[string]any `json:"results"`
	TokenKeepalive map[string]any   `json:"token_keepalive,omitempty"`
	Error          string           `json:"error,omitempty"`
}

const defaultWireGuardPeerPublicKey = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg="

// namespace 业务仅用于客户端可达性验证；默认保守并行，同时给用户可控的上限。
const defaultWireGuardBusinessWorkers = 4

const maxWireGuardBusinessWorkers = 128

func wireGuardBusinessWorkers(clientCount, requestedWorkers int) int {
	if clientCount <= 0 {
		return 0
	}
	if requestedWorkers <= 0 {
		requestedWorkers = defaultWireGuardBusinessWorkers
	}
	return minInt(minInt(maxWireGuardBusinessWorkers, requestedWorkers), clientCount)
}

// 客户端验证按 worker 分批执行，计划时间应反映最慢创建节点的全部批次，而不是单个客户端时长。
func wireGuardBusinessPlannedDurationSec(duration string, clientCount, workers int) int {
	perClient := 1
	if parsed, err := time.ParseDuration(strings.TrimSpace(duration)); err == nil && parsed > 0 {
		perClient = maxInt(1, int(math.Ceil(parsed.Seconds())))
	}
	return maxInt(1, (clientCount+maxInt(1, workers)-1)/maxInt(1, workers)) * perClient
}

func (s *Server) handleWGLoadStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if strings.TrimSpace(s.wgLoaderBin) == "" {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "wg-loader unavailable"})
		return
	}

	var req WGLoadStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeAgentJSONSyntaxError(w, r, "wireguard.load_start", err)
		return
	}
	if err := validateWGLoadStart(&req); err != nil {
		writeAgentInputValidationError(w, r, "wireguard.load_start", err)
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "wg-", "wg-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	headers := make([]string, 0, len(req.Headers))
	for k, v := range req.Headers {
		k = strings.TrimSpace(k)
		if k == "" {
			continue
		}
		headers = append(headers, fmt.Sprintf("%s=%s", k, v))
	}
	args := []string{
		"-url", strings.TrimSpace(req.URL),
		"-method", strings.ToUpper(strings.TrimSpace(req.Method)),
		"-duration", req.Duration,
		"-concurrency", fmt.Sprintf("%d", req.Concurrency),
		"-timeout", req.Timeout,
		fmt.Sprintf("-insecure=%t", req.Insecure),
		"-output", outputDir,
	}
	if strings.TrimSpace(req.Body) != "" {
		args = append(args, "-body", req.Body)
	}
	if len(headers) > 0 {
		args = append(args, "-headers", strings.Join(headers, ";"))
	}
	if strings.TrimSpace(req.BindIP) != "" {
		args = append(args, "-bind-ip", strings.TrimSpace(req.BindIP))
	}

	cmd := exec.Command(s.wgLoaderBin, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   jobrunner.BuildCommandLine(s.wgLoaderBin, args),
		LogLines:  make([]string, 0, 128),
		Kind:      "wg",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	if err := cmd.Start(); err != nil {
		job.Mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job.Mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.Mu.Unlock()
	go jobrunner.StreamLogs(job, stdout, "")
	go jobrunner.StreamLogs(job, stderr, "[ERR] ")
	go jobrunner.WaitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command})
}

func (s *Server) handleWGLoadRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/wg/")
}

func (s *Server) handleWireGuardClientsStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if runtime.GOOS != "linux" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "wireguard namespace clients require linux agent"})
		return
	}
	if _, err := exec.LookPath("ip"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "ip command unavailable: " + err.Error()})
		return
	}
	if _, err := exec.LookPath("wg"); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "wg command unavailable: " + err.Error()})
		return
	}

	var req WireGuardClientsStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	// A host without kernel WireGuard is still usable through wireguard-go, so
	// only reject when neither implementation can work. Explicit mode requests
	// are honoured as-is; "auto" is resolved later, per client instance.
	if mode, reason := resolveWireGuardMode(req.WireGuardMode); mode == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": reason})
		return
	}

	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	if activeID, ok := s.activeWireGuardClientJob(""); ok {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "wireguard client pool operation already running: " + activeID})
		return
	}
	// Stop observers and reclaim every non-healthy pool before allocating a new
	// pool. A dead pool can keep the gateway peer/address reservation alive even
	// after its job says done; allowing a second pool here makes both peers race
	// for the same tunnel address and produces a one-way WireGuard link.
	s.stopActiveWireGuardObserveJobs("")
	s.reclaimStaleWireGuardPoolsLocked()

	jobID, handled := s.beginRequestScopedStart(w, r, "wg-clients-", "wg-clients-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	mode, classifyErr := classifyWireGuardClientsStartInput(&req)
	if classifyErr != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": classifyErr.Error()})
		return
	}
	req.NamespacePrefix = poolScopedNamespacePrefix(req.NamespacePrefix, jobID)
	req.WireGuardInterfacePrefix = poolScopedWireGuardInterfacePrefix(req.WireGuardInterfacePrefix, jobID)
	if mode == "streaming" {
		command := fmt.Sprintf("stream create %d wireguard namespace clients from scenario prefix=%s", req.ClientCount, req.NamespacePrefix)
		job := &jobrunner.Job{
			ID:        jobID,
			Status:    "running",
			ExitCode:  -1,
			OutputDir: outputDir,
			StartedAt: time.Now(),
			Command:   command,
			LogLines:  []string{fmt.Sprintf("streaming wireguard client onboarding pipeline started: %s", jobID)},
			Kind:      "wireguard_clients",
		}
		s.mu.Lock()
		s.jobs[jobID] = job
		// The job owns the id now, so any in-flight start reservation is done.
		delete(s.startReservations, jobID)
		s.order = append(s.order, jobID)
		s.mu.Unlock()

		runGuarded("wireguard-clients-pipeline", func() { s.runStreamingWireGuardClientsPipeline(job, req, nil) })
		writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command, StartedAt: job.StartedAt.Format(time.RFC3339Nano)})
		return
	}

	contextPath, err := materializeJobInput(jobDir, req.ContextName, "user_contexts.jsonl", req.ContextContent, req.ContextPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "context input failed: " + err.Error()})
		return
	}
	if b, err := os.ReadFile(contextPath); err == nil {
		_ = os.WriteFile(filepath.Join(outputDir, "user_contexts.jsonl"), b, 0o644)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, req.ClientCount)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	instances, err := buildWireGuardClientInstances(contexts, req, outputDir)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	command := fmt.Sprintf("create %d wireguard namespace clients prefix=%s interface=%s cleanup=%s", len(instances), req.NamespacePrefix, req.WireGuardInterfacePrefix, req.CleanupPolicy)
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "running",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   command,
		LogLines:  []string{fmt.Sprintf("wireguard namespace client job started: %s", jobID), fmt.Sprintf("context: %s", contextPath)},
		Kind:      "wireguard_clients",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()

	runGuarded("wireguard-clients-job", func() { s.runWireGuardClientsJob(job, instances, req) })
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: command})
}

func (s *Server) handleWireGuardClientsRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/wireguard/clients/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) < 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id := parts[0]
	action := strings.Join(parts[1:], "/")

	switch action {
	case "business/start":
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		s.handleWireGuardClientsBusinessStart(w, r, job)
	case "topup":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		s.handleWireGuardClientsTopUp(w, r, job)
	case "observe/start":
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		s.handleWireGuardClientsObserveStart(w, r, job)
	case "status":
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job, err := s.resolveWireGuardStatusJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		writeJobStatus(w, r, job)
	case "stop":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job, err := s.resolveWireGuardStatusJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		job.Mu.Lock()
		if job.Status == "running" || job.Status == "starting" {
			job.Status = "stopping"
			job.StopReason = "stopped by user"
			job.LogLines = append(job.LogLines, "stop requested by user")
		}
		status := job.Status
		job.Mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
	case "cleanup":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		s.wireGuardPoolLifecycleMu.Lock()
		defer s.wireGuardPoolLifecycleMu.Unlock()
		s.stopActiveWireGuardObserveJobs("")
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		job.Mu.Lock()
		jobStatus := job.Status
		job.Mu.Unlock()
		if jobStatus == "running" || jobStatus == "starting" || jobStatus == "stopping" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "cannot cleanup a pool while its job is " + jobStatus})
			return
		}
		// namespace 名（sdp-client-001）是池无关的，两个池会撞同名。成功 cleanup
		// 时 pool_meta.json 已被移除；再对同一个旧 job 跑一次 cleanup，如果还按
		// 名字删 namespace，删掉的可能是后来新建的池的同名 namespace（真机上已经
		// 发生过：清旧池把新池 300 个 namespace 全删了）。meta 不在 = 这个池早就
		// 清理过了，直接报已清理，不再碰 namespace。
		if _, metaErr := readWireGuardPoolMeta(job.OutputDir); metaErr != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":             true,
				"status":         "cleanup_done",
				"clients":        0,
				"requested":      0,
				"deleted":        0,
				"already_absent": 0,
				"failed":         0,
				"failures":       nil,
				"stale_job":      true,
			})
			return
		}
		instances, err := readWireGuardClientInstances(job.OutputDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		cleanup := cleanupWireGuardClientInstances(job, instances)
		job.Mu.Lock()
		if cleanup.Failed > 0 {
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = fmt.Sprintf("namespace cleanup failed: %d/%d", cleanup.Failed, cleanup.Requested)
		} else {
			job.Status = "done"
			job.ExitCode = 0
			job.Error = ""
		}
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, nil, nil, "", "manual")
		// cleanup 删光了命名空间，这个池已经不存在了；不移除 pool_meta.json
		// 的话 /api/wireguard/pools 会一直把它当成可复用池报出来，页面就会
		// 看到一个“还在”但其实全空的死池。
		if cleanup.Failed == 0 {
			_ = os.Remove(wireGuardPoolMetaPath(job.OutputDir))
		}
		response := map[string]any{
			"ok":             cleanup.Failed == 0,
			"status":         "cleanup_done",
			"clients":        len(instances),
			"requested":      cleanup.Requested,
			"deleted":        cleanup.Deleted,
			"already_absent": cleanup.AlreadyAbsent,
			"failed":         cleanup.Failed,
			"failures":       cleanup.Failures,
		}
		if cleanup.Failed > 0 {
			response["status"] = "cleanup_failed"
			writeJSON(w, http.StatusInternalServerError, response)
			return
		}
		writeJSON(w, http.StatusOK, response)
	case "storm":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		s.handleWireGuardClientsStorm(w, r, job)
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

// listWireGuardClientPools scans job output dirs for pool_meta.json assets.
// A pool is owned by its Agent: callers reuse it via touch and release it
// explicitly or let the TTL sweeper reclaim it.
func (s *Server) listWireGuardClientPools() []map[string]any {
	now := time.Now()
	out := []map[string]any{}
	entries, err := os.ReadDir(s.workDir)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		meta, err := readWireGuardPoolMeta(outputDir)
		if err != nil {
			continue
		}
		instances, _ := readWireGuardClientInstances(outputDir)
		alive := 0
		if len(instances) > 0 {
			alive = countWireGuardInterfaceAlive(instances)
		}
		out = append(out, map[string]any{
			"pool_id":          meta.PoolID,
			"clients_job_id":   meta.ClientsJobID,
			"namespace_prefix": meta.NamespacePrefix,
			"client_count":     meta.ClientCount,
			"ready_clients":    minInt(meta.ReadyClients, alive),
			"alive_clients":    alive,
			"created_at":       meta.CreatedAt,
			"last_used_at":     meta.LastUsedAt,
			"ttl_hours":        meta.TTLHours,
			"context_start":    meta.ContextStart,
			"context_end":      meta.ContextEnd,
			"expired":          meta.expired(now),
			"owner_history":    meta.OwnerHistory,
			"keepalive_on":     meta.KeepaliveOn,
		})
	}
	return out
}

func countWireGuardNamespaceAlive(instances []WireGuardClientInstance) int {
	alive := 0
	for _, inst := range instances {
		if jobrunner.CommandOK("ip", "netns", "exec", inst.Namespace, "true") == nil {
			alive++
		}
	}
	return alive
}

func countWireGuardInterfaceAlive(instances []WireGuardClientInstance) int {
	alive := 0
	for _, inst := range instances {
		if !wireGuardInterfacePresent(inst) {
			continue
		}
		alive++
	}
	return alive
}

func wireGuardInterfacePresent(inst WireGuardClientInstance) bool {
	if strings.TrimSpace(inst.Namespace) == "" || strings.TrimSpace(inst.Interface) == "" {
		return false
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "exec", inst.Namespace, "wg", "show", "interfaces")
	if err != nil {
		return false
	}
	for _, iface := range strings.Fields(out) {
		if iface == inst.Interface {
			return true
		}
	}
	return false
}

func (s *Server) handleWireGuardPools(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pools": s.listWireGuardClientPools()})
}

func (s *Server) handleWireGuardPoolRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/wireguard/pools/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 1 && parts[0] == "purge" {
		s.handleWireGuardPoolPurge(w, r)
		return
	}
	if len(parts) != 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	jobID, action := parts[0], parts[1]
	// /api/wireguard/pools returns "pool_id":"pool-<job>", but release/touch take
	// the bare job id. Callers that feed pool_id straight back (scripts, the GUI
	// pool table) used to get "job not found" and silently leaked every namespace.
	// Accept both spellings so the list output is round-trippable.
	jobID = strings.TrimPrefix(jobID, "pool-")
	job, err := s.resolveWireGuardClientsJob(jobID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	switch action {
	case "touch":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		var req struct {
			TTLHours float64 `json:"ttl_hours"`
		}
		_ = decodeJSON(r.Body, &req)
		meta, err := touchWireGuardPoolMeta(job.OutputDir, req.TTLHours)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "pool_id": meta.PoolID, "last_used_at": meta.LastUsedAt, "ttl_hours": meta.TTLHours})
	case "release":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		s.stopActiveWireGuardObserveJobs("")
		instances, err := readWireGuardClientInstances(job.OutputDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		cleanup := cleanupWireGuardClientInstances(job, instances)
		_ = os.Remove(wireGuardPoolMetaPath(job.OutputDir))
		writeJSON(w, http.StatusOK, map[string]any{"ok": cleanup.Failed == 0, "deleted": cleanup.Deleted, "failed": cleanup.Failed})
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

type wireGuardPoolPurgeRequest struct {
	Prefixes []string `json:"prefixes"`
	Force    bool     `json:"force,omitempty"`
}

// handleWireGuardPoolPurge is the administrative cleanup path for client
// namespaces that no longer have pool metadata, for example a failed creation
// job or a namespace left behind before the Agent was restarted. Requiring an
// explicit sdp-client prefix keeps this endpoint from becoming a general
// arbitrary-namespace delete primitive.
func (s *Server) handleWireGuardPoolPurge(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req wireGuardPoolPurgeRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request: " + err.Error()})
		return
	}
	prefixes, err := normalizeWireGuardPurgePrefixes(req.Prefixes)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if activeID, active := s.activeWireGuardClientJob(""); active && !req.Force {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "wireguard client job is running: " + activeID})
		return
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "list")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "list namespaces: " + err.Error()})
		return
	}
	targets := make([]string, 0)
	for _, namespace := range wireGuardNamespaceNames(out) {
		for _, prefix := range prefixes {
			if namespace == prefix || strings.HasPrefix(namespace, prefix+"-") {
				targets = append(targets, namespace)
				break
			}
		}
	}
	result := wireGuardCleanupResult{Requested: len(targets)}
	if len(targets) > 0 {
		cleanupJob := &jobrunner.Job{
			ID:        "wg-pool-purge-" + time.Now().Format("20060102-150405"),
			OutputDir: s.workDir,
			LogMode:   "quiet",
		}
		for _, namespace := range targets {
			if purgeErr := purgeWireGuardNamespace(cleanupJob, namespace); purgeErr != nil {
				result.Failed++
				result.Failures = append(result.Failures, purgeErr.Error())
				continue
			}
			result.Deleted++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       result.Failed == 0,
		"prefixes": prefixes,
		"purged":   result,
	})
}

func normalizeWireGuardPurgePrefixes(raw []string) ([]string, error) {
	prefixes := make([]string, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, value := range raw {
		prefix := strings.TrimSpace(value)
		if prefix == "" {
			continue
		}
		if filepath.Base(prefix) != prefix || !strings.HasPrefix(prefix, "sdp-client") {
			return nil, fmt.Errorf("invalid namespace prefix %q: expected a single sdp-client name component", prefix)
		}
		if _, ok := seen[prefix]; ok {
			continue
		}
		seen[prefix] = struct{}{}
		prefixes = append(prefixes, prefix)
	}
	if len(prefixes) == 0 {
		return nil, errors.New("at least one sdp-client namespace prefix is required")
	}
	return prefixes, nil
}

func wireGuardNamespaceNames(output string) []string {
	names := make([]string, 0)
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) > 0 {
			names = append(names, fields[0])
		}
	}
	return names
}

func (s *Server) resolveWireGuardStatusJob(id string) (*jobrunner.Job, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") || strings.Contains(id, "\\") || strings.Contains(id, "..") {
		return nil, errors.New("invalid wireguard job id")
	}
	s.mu.Lock()
	job := s.jobs[id]
	s.mu.Unlock()
	if job != nil {
		if job.Kind == "wireguard_clients" || job.Kind == "wireguard_business" || job.Kind == "wireguard_observe" {
			return job, nil
		}
		return nil, errors.New("wireguard job not found")
	}
	if strings.HasPrefix(id, "wg-business-") {
		return s.recoverWireGuardRuntimeJob(id, "wireguard_business")
	}
	if strings.HasPrefix(id, "wg-observe-") {
		return s.recoverWireGuardRuntimeJob(id, "wireguard_observe")
	}
	return s.resolveWireGuardClientsJob(id)
}

// recoverWireGuardRuntimeJob handles the only recoverable state after an Agent
// restart: a task that had already written its terminal summary. Running
// business/observe tasks keep their scheduler state in memory, so reporting a
// clear interruption is safer than trying to resume against a different Agent
// process (and must never be mistaken for a clients job).
func (s *Server) recoverWireGuardRuntimeJob(id, kind string) (*jobrunner.Job, error) {
	outputDir := filepath.Join(s.workDir, id, "output")
	summaryPath := filepath.Join(outputDir, "summary.json")
	summary := readSummaryMap(summaryPath)
	status := "failed"
	exitCode := 1
	errText := "Agent restarted before this task completed; real-time business/online observation was interrupted and must be started again"
	command := "recovered interrupted wireguard runtime task"
	logLines := []string{"Agent restart detected; running task state was not recoverable."}
	finishedAt := time.Now()
	if len(summary) > 0 {
		status = "done"
		exitCode = 0
		errText = ""
		command = "recovered completed wireguard runtime task from output"
		logLines = []string{fmt.Sprintf("recovered completed %s task from %s", kind, outputDir)}
		if kind == "wireguard_business" {
			business := mapFromAny(summary["wireguard_clients_business"])
			if intFromAny(business["failed"]) > 0 {
				status = "failed"
				exitCode = 1
				errText = firstNonEmptyString(stringFromAny(business["error"]), "one or more namespace business processes ended before producing a summary")
			}
		}
	} else if _, err := os.Stat(outputDir); err != nil {
		return nil, fmt.Errorf("wireguard runtime job not found: %v", err)
	}
	recovered := &jobrunner.Job{
		ID: id, Status: status, ExitCode: exitCode, Error: errText, OutputDir: outputDir,
		StartedAt: finishedAt, FinishedAt: finishedAt, Command: command, LogLines: logLines, Kind: kind,
	}
	s.mu.Lock()
	if existing := s.jobs[id]; existing != nil {
		recovered = existing
	} else {
		s.jobs[id] = recovered
		s.order = append(s.order, id)
	}
	s.mu.Unlock()
	return recovered, nil
}

func (s *Server) resolveWireGuardClientsJob(id string) (*jobrunner.Job, error) {
	id = strings.TrimSpace(id)
	if id == "" || strings.Contains(id, "/") || strings.Contains(id, "\\") || strings.Contains(id, "..") {
		return nil, errors.New("invalid wireguard clients job id")
	}
	s.mu.Lock()
	job := s.jobs[id]
	s.mu.Unlock()
	if job != nil {
		if job.Kind != "wireguard_clients" {
			return nil, errors.New("wireguard clients job not found")
		}
		return job, nil
	}
	outputDir := filepath.Join(s.workDir, id, "output")
	// A job with a readable clients.json is resolvable even when it has zero
	// clients, so an empty pool can be released instead of lingering forever.
	if _, err := readWireGuardClientInstances(outputDir); err != nil {
		return nil, fmt.Errorf("wireguard clients job not found: %v", err)
	}
	recovered := &jobrunner.Job{
		ID:         id,
		Status:     "done",
		ExitCode:   0,
		OutputDir:  outputDir,
		StartedAt:  time.Now(),
		FinishedAt: time.Now(),
		Command:    "recovered wireguard namespace clients job from output",
		LogLines:   []string{fmt.Sprintf("recovered wireguard clients job from %s", outputDir)},
		Kind:       "wireguard_clients",
	}
	s.mu.Lock()
	if existing := s.jobs[id]; existing != nil {
		recovered = existing
	} else {
		s.jobs[id] = recovered
		s.order = append(s.order, id)
	}
	s.mu.Unlock()
	return recovered, nil
}

func (s *Server) handleWireGuardClientsBusinessStart(w http.ResponseWriter, r *http.Request, parent *jobrunner.Job) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req WireGuardClientsBusinessStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeAgentJSONSyntaxError(w, r, "wireguard.clients_business_start", err)
		return
	}
	if err := validateWireGuardClientsBusinessStart(&req.BusinessStartRequest); err != nil {
		writeAgentInputValidationError(w, r, "wireguard.clients_business_start", err)
		return
	}
	if meta, metaErr := readWireGuardPoolMeta(parent.OutputDir); metaErr == nil && meta != nil {
		req.ControlInsecureTLS = meta.ControlInsecureTLS
	}
	req.CapacityMode = strings.ToLower(strings.TrimSpace(req.CapacityMode))
	if req.CapacityMode != "" && req.CapacityMode != "concurrent_connections" && req.CapacityMode != "new_connections" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "capacity_mode must be concurrent_connections or new_connections"})
		return
	}
	if req.ConnectionsPerClient < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "connections_per_client must be >= 0"})
		return
	}
	if req.TotalConnections != nil && *req.TotalConnections < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "total_connections must be >= 0"})
		return
	}
	instances, err := readWireGuardClientInstances(parent.OutputDir)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	contexts, err := loadWireGuardClientRawContexts(filepath.Join(parent.OutputDir, "user_contexts.jsonl"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if len(contexts) < len(instances) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("context count %d is less than client count %d", len(contexts), len(instances))})
		return
	}
	limit := req.ClientCount
	if limit <= 0 || limit > len(instances) {
		limit = len(instances)
	}
	if len(req.ClientNamespaces) > 0 {
		instances, contexts, err = selectWireGuardBusinessClients(instances, contexts, req.ClientNamespaces)
		if err != nil || (req.ClientCount > 0 && len(instances) != req.ClientCount) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("invalid client namespace allocation: count=%d requested=%d error=%v", len(instances), req.ClientCount, err)})
			return
		}
		limit = len(instances)
	}
	jobID := "wg-business-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	scenarioPath, err := materializeJobInput(jobDir, req.ScenarioName, "business-scenario.json", req.ScenarioContent, req.ScenarioPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "scenario input failed: " + err.Error()})
		return
	}
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "running",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   fmt.Sprintf("run namespace QUIC worker pool for %d clients from %s", limit, parent.ID),
		LogLines:  []string{fmt.Sprintf("wireguard namespace business job started: %s", jobID), fmt.Sprintf("parent clients job: %s", parent.ID)},
		Kind:      "wireguard_business",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()

	if req.CapacityMode != "" || req.ConnectionMode == "hold_open" {
		runGuarded("wireguard-business-job", func() { s.runWireGuardClientsBusinessJob(job, scenarioPath, instances[:limit], contexts[:limit], req) })
	} else {
		runGuarded("wireguard-business-job", func() {
			s.runNamespaceWorkerPoolBusinessJob(job, scenarioPath, instances[:limit], contexts[:limit], req)
		})
	}
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command, StartedAt: job.StartedAt.Format(time.RFC3339Nano)})
}

func (s *Server) stopActiveWireGuardObserveJobs(exceptID string) int {
	stopped := 0
	_, jobs := s.snapshotJobs()
	for _, job := range jobs {
		if job == nil || job.Kind != "wireguard_observe" || job.ID == exceptID {
			continue
		}
		job.Mu.Lock()
		if job.Status == "running" || job.Status == "starting" {
			job.Status = "stopping"
			job.StopReason = "superseded by new observe or client pool task"
			job.LogLines = append(job.LogLines, "observation stopped automatically: superseded by newer task")
			stopped++
		}
		job.Mu.Unlock()
	}
	return stopped
}

// stopActiveWireGuardObserveJobsForParent stops only the observe jobs that belong
// to parentID. One Agent regularly hosts several client pools at once (leftover
// pools from earlier runs, or a per-Agent split), and every pool observes its own
// disjoint set of namespaces. Stopping every observe on the Agent meant a sibling
// pool starting its observation revoked the observation of the pool actually under
// test within milliseconds; the victim's token_keepalive_runtime.json then froze at
// attempts=0 while still reporting phase=steady, and the client list stayed on
// "创建期已结束，等待稳态保活启动" for the whole run. Re-observing the SAME pool
// still replaces its own previous observe, so this stays idempotent per pool.
func (s *Server) stopActiveWireGuardObserveJobsForParent(parentID string) int {
	parentID = strings.TrimSpace(parentID)
	if parentID == "" {
		return 0
	}
	stopped := 0
	_, jobs := s.snapshotJobs()
	for _, job := range jobs {
		if job == nil || job.Kind != "wireguard_observe" || job.ParentJobID != parentID {
			continue
		}
		job.Mu.Lock()
		if job.Status == "running" || job.Status == "starting" {
			job.Status = "stopping"
			job.StopReason = "superseded by a newer observation of the same client pool"
			job.LogLines = append(job.LogLines, "observation stopped automatically: superseded by a newer observation of the same client pool")
			stopped++
		}
		job.Mu.Unlock()
	}
	return stopped
}

func (s *Server) handleWireGuardClientsObserveStart(w http.ResponseWriter, r *http.Request, parent *jobrunner.Job) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req WireGuardClientsObserveStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if meta, metaErr := readWireGuardPoolMeta(parent.OutputDir); metaErr == nil && meta != nil {
		req.InsecureTLS = req.InsecureTLS || meta.ControlInsecureTLS
	}
	// duration_sec 为 0 表示持续在线观测，直到用户主动停止或清理客户端池。
	if req.DurationSec < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "duration_sec must be >= 0"})
		return
	}
	if req.HealthIntervalSec <= 0 {
		req.HealthIntervalSec = 30
	}
	if req.HealthIntervalSec < 5 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "health_interval_sec must be >= 5"})
		return
	}
	if req.FailureSampleLimit <= 0 {
		req.FailureSampleLimit = 50
	}
	instances, err := readWireGuardClientInstances(parent.OutputDir)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	contexts, err := loadWireGuardClientRawContexts(filepath.Join(parent.OutputDir, "user_contexts.jsonl"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	limit := req.ClientCount
	if limit <= 0 || limit > len(instances) {
		limit = len(instances)
	}
	if len(contexts) < limit {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("context count %d is less than observe clients %d", len(contexts), limit)})
		return
	}
	// Only replace THIS pool's own previous observation; sibling pools on the same
	// Agent keep theirs. See stopActiveWireGuardObserveJobsForParent for why a
	// blanket stop revoked the pool under test within milliseconds.
	s.stopActiveWireGuardObserveJobsForParent(parent.ID)

	jobID := "wg-observe-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	outputDir := filepath.Join(s.workDir, jobID, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job := &jobrunner.Job{
		ID:           jobID,
		Status:       "running",
		ExitCode:     -1,
		OutputDir:    outputDir,
		StartedAt:    time.Now(),
		Command:      fmt.Sprintf("observe %d wireguard namespace clients from %s", limit, parent.ID),
		LogLines:     []string{fmt.Sprintf("wireguard online observation started: %s", jobID), fmt.Sprintf("parent clients job: %s", parent.ID)},
		Kind:         "wireguard_observe",
		ParentJobID:  parent.ID,
		ParentJob:    parent,
		LastPolledAt: time.Now(),
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	baselineHealth := readWireGuardClientHealth(parent.OutputDir, limit)
	runGuarded("wireguard-observe-job", func() { s.runWireGuardClientsObserveJob(job, instances[:limit], contexts[:limit], baselineHealth, req) })
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: job.Status, Command: job.Command})
}

func (s *Server) handleRunWithPrefix(w http.ResponseWriter, r *http.Request, prefix string) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, prefix)
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) != 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id := parts[0]
	action := parts[1]

	s.mu.Lock()
	job := s.jobs[id]
	s.mu.Unlock()
	if job == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "job not found"})
		return
	}
	if action == "stop" {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		stopJob(w, job)
		return
	}
	if action == "file" {
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		writeJobOutputFile(w, r, job)
		return
	}
	if action != "status" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJobStatus(w, r, job)
}

func stopJob(w http.ResponseWriter, job *jobrunner.Job) {
	job.Mu.Lock()
	p := job.Process
	status := job.Status
	children := append([]*exec.Cmd(nil), job.Children...)
	job.Mu.Unlock()
	if status != "running" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
		return
	}
	if p == nil && len(children) == 0 {
		job.Mu.Lock()
		job.Status = "stopping"
		job.StopReason = "stopped by user"
		job.Mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopping"})
		return
	}
	if p != nil {
		if err := p.Kill(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
	}
	for _, child := range children {
		if child != nil && child.Process != nil {
			_ = child.Process.Kill()
		}
	}
	job.Mu.Lock()
	job.Status = "stopping"
	job.StopReason = "stopped by user"
	job.Mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopping"})
}

// classifyWireGuardClientsStartInput decides streaming vs context start and rejects
// incomplete streaming payloads before falling through to empty context materialize.
// poolScopedNamespacePrefix gives every pool job its own namespace prefix.
// Without it two live pools share sdp-client-001..N: the second pool deletes and
// recreates the first pool's namespaces, yet /api/wireguard/pools still reports
// both as ready_clients=20, so online/concurrency verdicts count the same 20
// clients several times and destroying one pool breaks the other.
func poolScopedNamespacePrefix(prefix, jobID string) string {
	prefix = sanitizeLinuxName(prefix, "sdp-client")
	h := fnv.New32a()
	_, _ = h.Write([]byte(jobID))
	suffix := fmt.Sprintf("%08x", h.Sum32())
	scoped := prefix + "-" + suffix
	// netns names may be long, but keep the namespace prefix itself modest so the
	// -NNN suffix and any derived tooling stay readable.
	if len(scoped) > 40 {
		scoped = scoped[:40]
	}
	return scoped
}

func poolScopedWireGuardInterfacePrefix(prefix, jobID string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(jobID))
	return "wg" + fmt.Sprintf("%06x", h.Sum32()&0xffffff)
}

func classifyWireGuardClientsStartInput(req *WireGuardClientsStartRequest) (string, error) {
	scenarioEmpty := strings.TrimSpace(req.ScenarioContent) == ""
	csvEmpty := strings.TrimSpace(req.CSVContent) == "" && strings.TrimSpace(req.CSVPath) == ""
	if !scenarioEmpty && !csvEmpty {
		return "streaming", nil
	}
	if !scenarioEmpty || !csvEmpty {
		var missing []string
		if scenarioEmpty {
			missing = append(missing, "scenario_content")
		}
		if csvEmpty {
			missing = append(missing, "csv_content/csv_path")
		}
		return "", fmt.Errorf("streaming onboarding payload incomplete: missing %s; provide both scenario_content and csv_content (or csv_path), or send context_content/context_path", strings.Join(missing, ", "))
	}
	if strings.TrimSpace(req.ContextContent) == "" && strings.TrimSpace(req.ContextPath) == "" {
		return "", errors.New("context input failed: empty input (need context_content or context_path, or streaming scenario_content+csv_content/csv_path)")
	}
	return "context", nil
}

func validateWireGuardClientsRequest(req *WireGuardClientsStartRequest) error {
	if req.ClientCount <= 0 {
		req.ClientCount = 1
	}
	if req.ClientCount > 10000 {
		return fmt.Errorf("client_count too large: %d, max 10000", req.ClientCount)
	}
	req.NamespacePrefix = sanitizeLinuxName(req.NamespacePrefix, "sdp-client")
	req.WireGuardInterfacePrefix = sanitizeLinuxName(req.WireGuardInterfacePrefix, "wg-sdp")
	maxPrefixLen := 15 - len(strconv.Itoa(req.ClientCount))
	if maxPrefixLen < 1 {
		return errors.New("client_count leaves no room for wireguard interface prefix")
	}
	if len(req.WireGuardInterfacePrefix) > maxPrefixLen {
		req.WireGuardInterfacePrefix = req.WireGuardInterfacePrefix[:maxPrefixLen]
	}
	req.CleanupPolicy = strings.TrimSpace(req.CleanupPolicy)
	if req.CleanupPolicy == "" {
		req.CleanupPolicy = "always"
	}
	switch req.CleanupPolicy {
	case "always", "on_success", "manual":
	default:
		return fmt.Errorf("cleanup_policy must be always, on_success, or manual")
	}
	if req.CapacityStepClients > 0 || req.CapacityInitialClients > 0 {
		if req.CapacityInitialClients <= 0 {
			req.CapacityInitialClients = minInt(req.ClientCount, req.CapacityStepClients)
		}
		if req.CapacityStepClients <= 0 {
			req.CapacityStepClients = req.CapacityInitialClients
		}
		if req.CapacityInitialClients > req.ClientCount || req.CapacityStepClients <= 0 {
			return errors.New("invalid capacity client step configuration")
		}
		if req.CapacityHoldSec < 0 {
			return errors.New("capacity_hold_sec must be >= 0")
		}
		if req.CapacityMinReadyRate <= 0 {
			req.CapacityMinReadyRate = 0.95
		}
		if req.CapacityMinReadyRate > 1 || req.CapacityMaxFailureRate < 0 || req.CapacityMaxFailureRate > 1 {
			return errors.New("capacity ready/failure rates must be between 0 and 1")
		}
	}
	return nil
}

func loadWireGuardClientContexts(path string, limit int) ([]WireGuardClientContext, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []WireGuardClientContext
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1024*1024), 8*1024*1024)
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var ctx WireGuardClientContext
		if err := json.Unmarshal([]byte(line), &ctx); err != nil {
			return nil, fmt.Errorf("context line %d invalid json: %w", lineNo, err)
		}
		mergeWireGuardContextAliases([]byte(line), &ctx)
		if len(ctx.WireGuard) == 0 {
			continue
		}
		out = append(out, ctx)
		if len(out) >= limit {
			break
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("no wireguard contexts found in user_contexts.jsonl")
	}
	if len(out) < limit {
		return nil, fmt.Errorf("only %d wireguard contexts found, requested %d", len(out), limit)
	}
	return out, nil
}

func loadWireGuardClientRawContexts(path string) ([]json.RawMessage, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	out := []json.RawMessage{}
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		copied := append([]byte(nil), line...)
		out = append(out, json.RawMessage(copied))
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("no contexts found in user_contexts.jsonl")
	}
	return out, nil
}

func buildSingleWireGuardClientInstance(ctx WireGuardClientContext, index int, req WireGuardClientsStartRequest, outputDir string, seenPrivateKeys map[string]int) (WireGuardClientInstance, error) {
	wg := ctx.WireGuard
	privateKey := wireGuardContextValue(wg, "private_key", "wireguard_private_key", "wg_private_key")
	peerPublicKey := firstNonEmptyString(wireGuardContextValue(wg, "peer_public_key", "wireguard_peer_public_key", "wg_peer_public_key", "l4gwPubkey"), req.ControlPeerPublicKey, defaultWireGuardPeerPublicKey)
	endpoint := firstNonEmptyString(wireGuardContextValue(wg, "endpoint", "wireguard_endpoint", "wg_endpoint"), req.ControlEndpoint)
	address := normalizeCIDRAddress(wireGuardContextValue(wg, "address", "wireguard_address", "wg_address", "tunnel_address", "vip4"))
	allowedIPs := wireGuardContextValue(wg, "allowed_ips", "wireguard_allowed_ips", "wg_allowed_ips", "allowIps")
	gatewayTunnelIP := wireGuardContextValue(wg, "gateway_tunnel_ip", "wireguard_gateway_tunnel_ip", "wg_gateway_tunnel_ip", "l4gwVip")
	mtu := wireGuardContextValue(wg, "mtu", "wireguard_mtu", "wg_mtu", "MTU")
	dns := wireGuardContextValue(wg, "dns", "wireguard_dns", "wg_dns", "dnsServers")
	if privateKey == "" {
		return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d missing private_key", index)
	}
	if endpoint == "" {
		return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d missing endpoint", index)
	}
	if address == "" {
		return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d missing address/vip4", index)
	}
	if allowedIPs == "" {
		return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d missing allowed_ips", index)
	}
	if _, err := wireGuardNamespaceResolverContent(dns); err != nil {
		return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d invalid dns: %w", index, err)
	}
	if seenPrivateKeys != nil {
		if prev := seenPrivateKeys[privateKey]; prev > 0 {
			return WireGuardClientInstance{}, fmt.Errorf("wireguard context %d duplicates private_key with context %d", index, prev)
		}
		seenPrivateKeys[privateKey] = index
	}
	ns := fmt.Sprintf("%s-%03d", req.NamespacePrefix, index)
	iface := fmt.Sprintf("%s%d", req.WireGuardInterfacePrefix, index)
	keyPath := filepath.Join(outputDir, fmt.Sprintf("%s.key", ns))
	if err := os.WriteFile(keyPath, []byte(privateKey+"\n"), 0o600); err != nil {
		return WireGuardClientInstance{}, err
	}

	var weakProfile *WeakNetworkProfile
	if req.WeakNetworkRatio > 0 {
		threshold := int(req.WeakNetworkRatio * 100.0)
		if ((index * 37) % 100) < threshold {
			weakProfile = &WeakNetworkProfile{
				Enabled:     true,
				DelayMs:     req.WeakNetworkDelayMs,
				JitterMs:    req.WeakNetworkJitterMs,
				LossPercent: req.WeakNetworkLossPercent,
				RateKbps:    req.WeakNetworkRateKbps,
			}
		}
	}

	return WireGuardClientInstance{
		Index:           index,
		Namespace:       ns,
		Interface:       iface,
		Address:         address,
		Endpoint:        endpoint,
		AllowedIPs:      allowedIPs,
		GatewayTunnelIP: gatewayTunnelIP,
		PeerPublicKey:   peerPublicKey,
		MTU:             mtu,
		DNS:             dns,
		PrivateKeyFile:  keyPath,
		Username:        ctx.Username,
		DevID:           ctx.DevID,
		WeakNetwork:     weakProfile,
		WireGuardMode:   normalizeWireGuardMode(req.WireGuardMode),
	}, nil
}

func normalizeWireGuardMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "userspace", "user", "wireguard-go":
		return "userspace"
	case "kernel":
		return "kernel"
	default:
		return "auto"
	}
}

// resolveWireGuardMode turns the requested mode into the mode that will really
// be used. "auto" means "prefer the kernel implementation, fall back to
// wireguard-go when the running kernel has no usable WireGuard device type" —
// it must never be treated as plain "kernel", otherwise every host without
// kernel WireGuard support fails the client build instead of degrading.
var (
	wireGuardKernelFallbackProbeMu sync.Mutex
	wireGuardKernelFallbackProbe   bool
	wireGuardKernelFallbackProbeAt time.Time
)

func resolveWireGuardMode(requested string) (string, string) {
	mode := normalizeWireGuardMode(requested)
	if mode != "auto" {
		return mode, ""
	}
	if wireGuardKernelSupported() {
		return "kernel", ""
	}
	if strings.TrimSpace(wireGuardGoBin) == "" {
		return "", "WireGuard kernel module is unavailable for this kernel and wireguard-go is not installed; " +
			"set binaries.wireguard_go in the agent config or install the wireguard-go binary from the offline bundle"
	}
	return "userspace", "kernel WireGuard is unavailable on this host; falling back to userspace wireguard-go"
}

// wireGuardKernelSupported answers the cached probe so repeated client builds
// do not each pay for a namespace create/attach/cleanup cycle.
func wireGuardKernelSupported() bool {
	if cachedWireGuardKernelProbe != nil {
		return cachedWireGuardKernelProbe()
	}
	wireGuardKernelFallbackProbeMu.Lock()
	defer wireGuardKernelFallbackProbeMu.Unlock()
	if !wireGuardKernelFallbackProbeAt.IsZero() && time.Since(wireGuardKernelFallbackProbeAt) < time.Minute {
		return wireGuardKernelFallbackProbe
	}
	wireGuardKernelFallbackProbe = probeWireGuard(false).Available
	wireGuardKernelFallbackProbeAt = time.Now()
	return wireGuardKernelFallbackProbe
}

func buildWireGuardClientInstances(contexts []WireGuardClientContext, req WireGuardClientsStartRequest, outputDir string) ([]WireGuardClientInstance, error) {
	instances := make([]WireGuardClientInstance, 0, len(contexts))
	seenPrivateKeys := map[string]int{}
	indexOffset := maxInt(0, req.IndexOffset)
	for i, ctx := range contexts {
		inst, err := buildSingleWireGuardClientInstance(ctx, indexOffset+i+1, req, outputDir, seenPrivateKeys)
		if err != nil {
			return nil, err
		}
		instances = append(instances, inst)
	}
	return instances, nil
}

func readLinesFromOffset(path string, skipLines int) []string {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	current := 0
	var out []string
	for sc.Scan() {
		current++
		if current > skipLines {
			line := strings.TrimSpace(sc.Text())
			if line != "" {
				out = append(out, line)
			}
		}
	}
	if err := sc.Err(); err != nil {
		log.Printf("[error] read log file aborted at line %d: %v", current, err)
	}
	return out
}

func (s *Server) runStreamingWireGuardClientsPipeline(job *jobrunner.Job, req WireGuardClientsStartRequest, base *wireGuardStreamingAppendBase) {
	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	outputDir := job.OutputDir
	jobDir := filepath.Dir(outputDir)
	indexOffset := 0
	if base != nil {
		// The added clients continue the pool's numbering: namespaces are named
		// after the index, so restarting at 1 would collide with the online ones.
		indexOffset = maxWireGuardClientIndex(base.instances)
	}

	scenarioPath := filepath.Join(jobDir, "streaming-scenario.json")
	if err := os.WriteFile(scenarioPath, []byte(req.ScenarioContent), 0o644); err != nil {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] failed to write scenario: %v", err))
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}

	csvPath := filepath.Join(jobDir, "users.csv")
	csvBytes := []byte(req.CSVContent)
	if len(bytes.TrimSpace(csvBytes)) == 0 && strings.TrimSpace(req.CSVPath) != "" {
		// 复用 Agent 已有的用户池：csv_content 为空时按路径读，避免每次下发都把
		// 几十 MB 的 CSV 重新推一遍反向隧道。与 /api/run/start 的契约一致。
		b, _, err := readCSVPathForJob(req.CSVPath, s.workDir)
		if err != nil {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] failed to read csv_path: %v", err))
			job.Mu.Lock()
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = "csv_path read failed: " + err.Error()
			job.FinishedAt = time.Now()
			job.Mu.Unlock()
			return
		}
		csvBytes = b
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] streaming pool csv loaded from path %s (%d bytes), no inline push needed", req.CSVPath, len(b)))
	}
	if req.CSVStartRow > 0 {
		sliced, sliceErr := sliceCSVForTopUp(csvBytes, req.CSVStartRow, req.ClientCount)
		if sliceErr != nil {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] top-up csv slice failed: %v", sliceErr))
			job.Mu.Lock()
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = "csv_start_row slice failed: " + sliceErr.Error()
			job.FinishedAt = time.Now()
			job.Mu.Unlock()
			return
		}
		csvBytes = sliced
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] top-up csv sliced from user row %d, %d new users", req.CSVStartRow+1, req.ClientCount))
	}
	if err := os.WriteFile(csvPath, csvBytes, 0o644); err != nil {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] failed to write csv: %v", err))
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}

	contextOut := filepath.Join(outputDir, "user_contexts.jsonl")
	if base != nil {
		// The loader only knows about the new users; the pool's context file is
		// rewritten from base+new once the added clients are known.
		contextOut = filepath.Join(jobDir, "user_contexts_topup.jsonl")
	}
	// The consumer starts before the loader opens its output. Never replay a
	// previous top-up's contexts during that startup window.
	if err := resetWireGuardStreamingContextOutput(contextOut); err != nil {
		job.Mu.Lock()
		job.Status, job.ExitCode, job.Error, job.FinishedAt = "failed", 1, err.Error(), time.Now()
		job.Mu.Unlock()
		return
	}
	controlDuration := "60s"
	if req.RampUpSec > 0 {
		controlDuration = fmt.Sprintf("%ds", req.RampUpSec)
	}

	// Pool creation is bounded by the control plane's login latency, not by
	// local namespace work: with a hard cap of 16 a 60-client pool needed four
	// serial rounds of a ~7s accessPolicy step. Let the caller raise it; the
	// default keeps the historical behaviour for hosts that are sensitive to
	// login bursts.
	loginConcurrency := 16
	if req.ControlConcurrency > 0 {
		loginConcurrency = req.ControlConcurrency
	}
	concurrency := maxInt(1, minInt(loginConcurrency, req.ClientCount))
	args := []string{
		"-host", req.ControlHost,
		"-port", fmt.Sprintf("%d", req.ControlPort),
		"-csv", csvPath,
		"-public-key", req.ControlPublicKey,
		"-duration", controlDuration,
		"-iterations", fmt.Sprintf("%d", req.ClientCount),
		"-concurrency", fmt.Sprintf("%d", concurrency),
		// precheck-target must cover the whole request: the loader's default of
		// 500 truncates the valid-user list, and the iteration loop then wraps
		// around it and reuses identities, which the pool rejects as
		// "duplicates private_key".
		"-precheck-target", fmt.Sprintf("%d", maxInt(1, req.ClientCount)),
		"-timeout", fmt.Sprintf("%ds", maxInt(5, req.ControlTimeoutSec)),
		"-mode", "reuse_connection",
		"-scenario", "full",
		fmt.Sprintf("-insecure=%t", req.ControlInsecureTLS),
		"-wireguard-key-strategy", firstNonEmptyString(req.ControlKeyStrategy, "per_user"),
		"-wireguard-peer-public-key", firstNonEmptyString(req.ControlPeerPublicKey, defaultWireGuardPeerPublicKey),
		"-wireguard-endpoint", req.ControlEndpoint,
		"-user-context-output", contextOut,
		"-output", filepath.Join(outputDir, "control"),
	}
	// The business scenario is not a control scenario: quic-loader parses
	// steps[].path in a scenario file and aborted the whole onboarding
	// pipeline with "step <name> missing path" before any login. The control
	// chain is already fixed by "-scenario full"; the business scenario is
	// still handed to the business sub-job further down.
	jobrunner.AppendJobLog(job, "[INFO] business scenario parked at "+scenarioPath)

	jobrunner.AppendJobLog(job, fmt.Sprintf("starting streaming user authentication pipeline for %d clients (concurrency=%d ramp_up=%s)...", req.ClientCount, concurrency, controlDuration))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	cmd := exec.CommandContext(ctx, s.loaderBin, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	job.Mu.Lock()
	job.Children = append(job.Children, cmd)
	job.Mu.Unlock()

	var loaderBuf bytes.Buffer
	cmd.Stdout = &loaderBuf
	cmd.Stderr = &loaderBuf

	if err := cmd.Start(); err != nil {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] failed to start quic-loader: %v", err))
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		return
	}

	loaderDone := make(chan error, 1)
	go func() {
		waitErr := cmd.Wait()
		if waitErr != nil {
			// The onboarding pipeline's failure used to surface as a bare
			// "exit status 2" with no cause, which made an API-driven pool
			// impossible to diagnose without replaying the run from the GUI.
			// The process has exited here, so the buffer is complete and safe
			// to read; keep the tail only, a failing precheck can print a lot.
			if output := strings.TrimSpace(loaderBuf.String()); output != "" {
				jobrunner.AppendJobLog(job, "[ERR] quic-loader output (tail):\n"+tailRunes(output, 4000))
			}
			jobrunner.AppendJobLog(job, "[ERR] quic-loader args: "+strings.Join(args, " "))
		}
		loaderDone <- waitErr
	}()

	created := make([]WireGuardClientInstance, 0, req.ClientCount)
	appendedRaw := make([]json.RawMessage, 0, req.ClientCount)
	seenPrivateKeys := map[string]int{}
	if base != nil {
		// A top-up that re-authenticates an already-online user would fight the
		// live namespace for the same control-plane session; fail loudly instead.
		for _, inst := range base.instances {
			if b, readErr := os.ReadFile(inst.PrivateKeyFile); readErr == nil {
				key := strings.TrimSpace(string(b))
				if key != "" {
					seenPrivateKeys[key] = inst.Index
				}
			}
		}
	}
	failedCount := 0
	failureMessages := make([]string, 0, 5)
	lastLiveWrite := time.Time{}
	processedLines := 0
	plannedTotal := req.ClientCount
	if base != nil {
		plannedTotal = len(base.instances) + req.ClientCount
	}
	// While a top-up runs, progress must show the whole pool: the online
	// clients are still part of it and the GUI counts ready_clients as the pool.
	published := func() []WireGuardClientInstance {
		if base == nil {
			return created
		}
		return append(append([]WireGuardClientInstance{}, base.instances...), created...)
	}

	var keepaliveStop chan struct{}
	var keepaliveWG sync.WaitGroup
	var keepalive *wireGuardTokenKeepaliveStats
	ensureStreamingKeepalive := func() {
		if req.TokenRefreshSec <= 0 || keepaliveStop == nil || keepalive != nil {
			return
		}
		if rawContexts, err := loadWireGuardClientRawContexts(contextOut); err == nil && len(rawContexts) > 0 {
			instances := make([]WireGuardClientInstance, 0, len(rawContexts))
			for i, raw := range rawContexts {
				var c WireGuardClientContext
				if jsonErr := json.Unmarshal(raw, &c); jsonErr == nil {
					mergeWireGuardContextAliases(raw, &c)
					ns := fmt.Sprintf("%s-%03d", req.NamespacePrefix, indexOffset+i+1)
					instances = append(instances, WireGuardClientInstance{Index: indexOffset + i + 1, Namespace: ns})
				}
			}
			keepalive = startWireGuardTokenKeepaliveDeferred(
				job,
				instances,
				rawContexts,
				req.TokenRefreshSec,
				req.InsecureTLS || req.ControlInsecureTLS,
				true,
				keepaliveStop,
				&keepaliveWG,
				nil,
			)
			if keepalive != nil {
				writeJSONFile(filepath.Join(outputDir, "token_keepalive_runtime.json"), keepalive.snapshot())
			}
		}
	}
	if req.TokenRefreshSec > 0 {
		keepaliveStop = make(chan struct{})
		ensureStreamingKeepalive()
		defer func() {
			if keepaliveStop != nil {
				close(keepaliveStop)
				keepaliveWG.Wait()
			}
		}()
	}

	streamError := error(nil)
	seenPrivateKeyMu := &sync.Mutex{}
	// Provisioning a client is ~1s of serial shell work (netns add, veth pair,
	// wg set, routes, wg show). The authentication pipeline already produces
	// contexts concurrently, but this consumer used to build namespaces inline,
	// one per loop iteration, which capped a pool at ~1 client/second no matter
	// how many agents or how much CPU were available: 1200 clients needed ~20
	// minutes of pure namespace work. Fan the build out to a bounded worker pool
	// while keeping deterministic indexes and output order.
	// Namespace work per client is dominated by process spawns, not by CPU, and
	// every client owns its own namespace, veth names and /30, so a bounded
	// fan-out is safe. It is required for throughput: the streaming path used to
	// stay serial (1/s) even though the login pipeline produced contexts
	// concurrently. QUIC_PROVISION_WORKERS=1 restores the serial path.
	provisionWorkers := maxInt(1, minInt(8, runtime.NumCPU()))
	if raw := strings.TrimSpace(os.Getenv("QUIC_PROVISION_WORKERS")); raw != "" {
		if n, convErr := strconv.Atoi(raw); convErr == nil && n > 0 {
			provisionWorkers = minInt(32, n)
		}
	}
	if req.ClientCount < provisionWorkers {
		provisionWorkers = maxInt(1, req.ClientCount)
	}
	poolCache := newWireGuardBuildCache()
	type provisionInput struct {
		line  string
		index int
	}
	type provisionResult struct {
		inst    WireGuardClientInstance
		raw     json.RawMessage
		index   int
		slot    int
		built   bool
		err     error
		confErr error
	}
	// Buffer both sides to the whole pool: the read loop pushes contexts faster
	// than one worker provisions them, and a small buffer deadlocks (producer
	// blocked on a full work channel while the worker is blocked on a full
	// result channel). Sizing by ClientCount makes the hand-off non-blocking.
	provisionCh := make(chan provisionInput, maxInt(4, req.ClientCount))
	provisionOut := make(chan provisionResult, maxInt(4, req.ClientCount))
	provisionStop := make(chan struct{})
	var provisionWG sync.WaitGroup
	for i := 0; i < provisionWorkers; i++ {
		provisionWG.Add(1)
		go func() {
			defer provisionWG.Done()
			for in := range provisionCh {
				res := provisionResult{index: in.index}
				if wireGuardJobStopped(job) {
					res.err = errors.New("stopped by user")
					select {
					case provisionOut <- res:
					case <-provisionStop:
						return
					}
					continue
				}
				var c WireGuardClientContext
				if jsonErr := json.Unmarshal([]byte(in.line), &c); jsonErr != nil {
					continue
				}
				mergeWireGuardContextAliases([]byte(in.line), &c)
				// Private-key dedupe is a shared map; do it under a lock so two
				// workers cannot both accept the same key.
				seenPrivateKeyMu.Lock()
				inst, buildErr := buildSingleWireGuardClientInstance(c, in.index, req, outputDir, seenPrivateKeys)
				seenPrivateKeyMu.Unlock()
				if buildErr != nil {
					res.err = buildErr
					select {
					case provisionOut <- res:
					case <-provisionStop:
						return
					}
					continue
				}
				// Pre-assign the underlay slot so parallel workers never race for
				// the same /30. createWireGuardClientInstance keeps it as-is.
				if inst.UnderlaySlot <= 0 {
					slot, ok := reserveWireGuardUnderlaySlotCached(inst.Index, poolCache)
					if !ok {
						res.err = fmt.Errorf("client %d: no free underlay /30 left in %s", inst.Index, wireGuardUnderlayNet)
						select {
						case provisionOut <- res:
						case <-provisionStop:
							return
						}
						continue
					}
					inst.UnderlaySlot = slot
					res.slot = slot
				}
				if conflictErr := s.cleanupDuplicateWireGuardPrivateKeyPoolsCached(job, []WireGuardClientInstance{inst}, poolCache); conflictErr != nil {
					res.confErr = conflictErr
					select {
					case provisionOut <- res:
					case <-provisionStop:
						return
					}
					continue
				}
				if provErr := createWireGuardClientInstanceWithCache(job, &inst, req.CleanupExisting, poolCache); provErr != nil {
					res.err = provErr
					releaseWireGuardUnderlaySlotCached(res.slot, poolCache)
					res.slot = 0
					select {
					case provisionOut <- res:
					case <-provisionStop:
						return
					}
					continue
				}
				res.built = true
				res.inst = inst
				res.raw = json.RawMessage(in.line)
				select {
				case provisionOut <- res:
				case <-provisionStop:
					return
				}
			}
		}()
	}
	// Close the fan-out only once the read loop is done so workers never spin on
	// a channel nobody feeds.
	provisionClose := func() {
		close(provisionStop)
		close(provisionCh)
		provisionWG.Wait()
	}
	defer provisionClose()
	nextIndex := indexOffset + 1
	// dispatchIndex is the index the *next* context line gets. It must be
	// independent of `pending`: the read loop decrements pending as soon as a
	// result is drained, so deriving the index from nextIndex+pending re-used
	// indexes that were already handed to a worker. Two workers then ran
	// `ip netns add` for the same namespace and the loser failed with
	// `Cannot create namespace file ...: File exists`, which silently capped a
	// 60-client pool at ~28 clients.
	dispatchIndex := indexOffset + 1
	pending := 0
	// Results must be applied in index order: clients.json, user_contexts.jsonl
	// and the ready counts are positional, and a shuffled append would pair a
	// context with the wrong namespace.
	reorder := map[int]provisionResult{}
	applyResult := func(res provisionResult) {
		// Only a failed build releases the reservation. On success the veth now
		// exists, so wireGuardUnderlayUsedSlots() reports the /30 and the slot
		// must stay claimed until the pool is torn down: releasing it here would
		// let the next client in the same pool take an in-use subnet.
		if res.slot > 0 && !res.built {
			releaseWireGuardUnderlaySlotCached(res.slot, poolCache)
		}
		if res.confErr != nil {
			failedCount++
			if len(failureMessages) < 5 {
				failureMessages = append(failureMessages, res.confErr.Error())
			}
			jobrunner.AppendJobLog(job, "[ERR] "+res.confErr.Error())
			return
		}
		if !res.built {
			failedCount++
			if res.err != nil && len(failureMessages) < 5 {
				failureMessages = append(failureMessages, res.err.Error())
			}
			return
		}
		created = append(created, res.inst)
		if base != nil {
			appendedRaw = append(appendedRaw, res.raw)
		}
		if keepalive != nil {
			keepalive.activate(res.inst.Index)
			if !keepalive.hasTask(res.inst.Index, res.inst.Namespace) {
				keepaliveStop, keepalive = restartStreamingKeepalive(job, req, contextOut, outputDir, created, keepaliveStop, &keepaliveWG, keepalive)
				if keepalive != nil {
					keepalive.activate(res.inst.Index)
				}
			}
		}
	}
	drainOrdered := func(final bool) {
		for {
			res, ok := reorder[nextIndex]
			if !ok {
				if !final {
					return
				}
				// final: no more results will arrive; flush any leftovers so a
				// gap caused by a dropped line cannot wedge the loop.
				if len(reorder) == 0 {
					return
				}
				for idx := range reorder {
					applyResult(reorder[idx])
					delete(reorder, idx)
				}
				return
			}
			delete(reorder, nextIndex)
			applyResult(res)
			nextIndex++
		}
	}
	for len(created)+failedCount < req.ClientCount && !wireGuardJobStopped(job) {
		ensureStreamingKeepalive()
		lines := readLinesFromOffset(contextOut, processedLines)
		if len(lines) == 0 {
			select {
			case err := <-loaderDone:
				streamError = err
				if err != nil {
					jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] authentication pipeline loader exited: %v", err))
				}
				goto pipelineFinished
			default:
			}
			time.Sleep(150 * time.Millisecond)
			continue
		}

		for _, line := range lines {
			processedLines++
			idx := dispatchIndex
			dispatchIndex++
			pending++
			select {
			case provisionCh <- provisionInput{line: line, index: idx}:
			case <-provisionStop:
			}
		}
		// Collect whatever the workers have finished without blocking the
		// pipeline read loop: contexts keep arriving while namespaces build.
		for {
			select {
			case res := <-provisionOut:
				pending--
				reorder[res.index] = res
			default:
				goto drained
			}
		}
	drained:
		drainOrdered(false)
		if time.Since(lastLiveWrite) >= time.Second {
			writeWireGuardClientProgress(outputDir, plannedTotal, published(), failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
			lastLiveWrite = time.Now()
		}
	}

pipelineFinished:
	// Every queued context must be applied before the pool is summarised: the
	// workers may still be provisioning when the read loop exits on
	// ClientCount, and dropping those results would under-report the pool.
	for pending > 0 {
		res := <-provisionOut
		pending--
		reorder[res.index] = res
		drainOrdered(false)
	}
	drainOrdered(true)
	writeWireGuardClientProgress(outputDir, plannedTotal, published(), failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
	// consumedRows is how many onboarding rows this round took off the CSV.
	// The loader is handed exactly req.ClientCount rows (a top-up hands over the
	// missing ones only), so the cursor must advance by that count even when a
	// row failed to build: re-slicing a row that already produced a live client
	// would collide on that user's per-user WireGuard key.
	consumedRows := req.ClientCount
	if base != nil {
		mergedRaw := make([]json.RawMessage, 0, len(base.contexts)+len(appendedRaw))
		mergedRaw = append(mergedRaw, base.contexts...)
		mergedRaw = append(mergedRaw, appendedRaw...)
		writeWireGuardClientContextsFile(outputDir, mergedRaw)
		merged := make([]WireGuardClientInstance, 0, len(base.instances)+len(created))
		merged = append(merged, base.instances...)
		merged = append(merged, created...)
		sort.Slice(merged, func(i, j int) bool { return merged[i].Index < merged[j].Index })
		writeWireGuardClientInstances(outputDir, merged)
		created = merged
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] top-up merged pool: %d clients total", len(merged)))
	} else {
		writeWireGuardClientInstances(outputDir, created)
	}
	if loaderErr := func() error {
		select {
		case err := <-loaderDone:
			return err
		default:
			return nil
		}
	}(); loaderErr != nil {
		streamError = loaderErr
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] authentication pipeline loader exited: %v", loaderErr))
	}
	writeWireGuardClientProgress(outputDir, plannedTotal, created, failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
	// Terminal health verification covers every client: status polls are
	// served by other goroutines and the worker pool keeps a 1000+ client pass
	// to a few seconds. Fabricated ready flags for an unsampled tail would
	// undermine the ready-count acceptance evidence, so never inherit the
	// creation-time baseline as "checked" health here.
	health := collectWireGuardReadyClientHealth(job, created)
	jobrunner.AppendJobLog(job, fmt.Sprintf("terminal health sampling mode=full sample=%d total=%d", len(health), len(created)))
	finalError := strings.Join(failureMessages, "; ")
	if finalError == "" && !wireGuardJobStopped(job) && len(created) < plannedTotal {
		// 登录/建命名空间全部失败时 failureMessages 可能为空（一个客户端都没走到创建
		// 阶段），而 loader 退出码又可能仍是 0。以前这里会判成成功：池子 0 客户端、
		// status=done、还写进 pool_meta 污染 /api/wireguard/pools，页面只能靠
		// "observe 启动失败" 侧写猜原因。建池数量不足本身就是失败，必须把控制层
		// summary 里的真实错误（风控/参数校验等）带出去。
		finalError = wireGuardPipelineShortfallReason(outputDir, len(created), plannedTotal, streamError)
	}
	writeWireGuardClientSummaryWithHealth(outputDir, created, created, health, finalError, req.CleanupPolicy)
	_ = os.Remove(filepath.Join(outputDir, "live_summary.json"))
	if finalError == "" || base != nil {
		// A partial append remains a failed task, but every retained live client
		// and consumed CSV row must be registered for safe reuse and cleanup.
		// 流式上线是验收页面真正走的管线，它和普通管线一样必须把池登记成
		// 可复用资产：漏写 pool_meta.json 会让 /api/wireguard/pools 看不到
		// 这个池，后续任务既不能复用也不能增量扩容，只能整池重建。
		writeWireGuardClientPoolMeta(outputDir, job.ID, req, len(created), countReadyWireGuardClients(health), consumedRows)
	}

	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if finalError != "" {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = finalError
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

// wireGuardPipelineControlSummary mirrors the loader control summary fields that
// explain why an onboarding pipeline produced fewer client contexts than asked.
type wireGuardPipelineControlSummary struct {
	TotalSteps       int            `json:"total_steps"`
	SuccessfulSteps  int            `json:"successful_steps"`
	FailedSteps      int            `json:"failed_steps"`
	ErrorMsgCounter  map[string]int `json:"error_msg_counter"`
	ErrorTypeCounter map[string]int `json:"error_type_counter"`
	FailureSamples   []struct {
		User      string `json:"user"`
		Step      string `json:"step"`
		ErrorType string `json:"error_type"`
		ErrorMsg  string `json:"error_msg"`
	} `json:"failure_samples"`
}

// topWireGuardPipelineError picks the most frequent control-layer error message so
// the pool job error names the real cause (e.g. risk-control rejections) instead of
// a bare client count.
func topWireGuardPipelineError(counter map[string]int) string {
	bestMsg := ""
	bestCount := 0
	for msg, count := range counter {
		msg = strings.TrimSpace(msg)
		if msg == "" {
			continue
		}
		if count > bestCount || (count == bestCount && bestMsg != "" && msg < bestMsg) {
			bestMsg = msg
			bestCount = count
		}
	}
	return bestMsg
}

func truncateWireGuardPipelineError(msg string) string {
	msg = strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(msg, "\n", " "), "\r", " "))
	if len(msg) > 240 {
		return msg[:240] + "..."
	}
	return msg
}

// wireGuardPipelineShortfallReason explains a streaming pool that produced fewer
// clients than requested. The loader writes control/summary.json with per-step
// errors; without it a fully rejected onboarding run looks like a successful job.
func wireGuardPipelineShortfallReason(outputDir string, created, planned int, streamErr error) string {
	reason := fmt.Sprintf("客户端上线管线只创建了 %d/%d 个客户端", created, planned)
	b, err := os.ReadFile(filepath.Join(outputDir, "control", "summary.json"))
	if err == nil {
		var summary wireGuardPipelineControlSummary
		if json.Unmarshal(b, &summary) == nil && (summary.FailedSteps > 0 || len(summary.ErrorMsgCounter) > 0 || len(summary.FailureSamples) > 0) {
			reason += fmt.Sprintf("：控制层 %d/%d 步成功", summary.SuccessfulSteps, summary.TotalSteps)
			if msg := topWireGuardPipelineError(summary.ErrorMsgCounter); msg != "" {
				reason += "，主要错误 " + truncateWireGuardPipelineError(msg)
			} else if len(summary.FailureSamples) > 0 {
				sample := summary.FailureSamples[0]
				if sample.ErrorType != "" || sample.ErrorMsg != "" {
					reason += fmt.Sprintf("，首个失败样本 user=%s step=%s %s", sample.User, sample.Step, truncateWireGuardPipelineError(sample.ErrorType+" "+sample.ErrorMsg))
				}
			}
			return reason
		}
	}
	if streamErr != nil {
		return reason + fmt.Sprintf("：登录管线异常退出 %v", streamErr)
	}
	return reason + "：登录管线未产出任何用户上下文（请检查控制层登录是否全部被拒绝）"
}

// wireGuardStreamingAppendBase carries the pool an incremental top-up appends
// to: the clients already online and their contexts in clients.json order.
// Observe and the token keepalive pair instances with contexts positionally,
// so both lists must keep the same order once the new clients are merged in.
type wireGuardStreamingAppendBase struct {
	instances []WireGuardClientInstance
	contexts  []json.RawMessage
}

func maxWireGuardClientIndex(instances []WireGuardClientInstance) int {
	top := 0
	for _, inst := range instances {
		if inst.Index > top {
			top = inst.Index
		}
	}
	return top
}

// deriveWireGuardTopUpPrefixes keeps the naming scheme of the pool being
// extended: new clients must continue the existing -001..N sequence instead of
// restarting it, which would collide with the namespaces already online.
func deriveWireGuardTopUpPrefixes(instances []WireGuardClientInstance) (string, string) {
	top := instances[0]
	for _, inst := range instances[1:] {
		if inst.Index > top.Index {
			top = inst
		}
	}
	nsPrefix := strings.TrimSpace(top.Namespace)
	if idx := strings.LastIndex(nsPrefix, "-"); idx > 0 {
		nsPrefix = nsPrefix[:idx]
	}
	ifacePrefix := strings.TrimRight(strings.TrimSpace(top.Interface), "0123456789")
	return nsPrefix, ifacePrefix
}

func writeWireGuardClientContextsFile(outputDir string, contexts []json.RawMessage) {
	var buf bytes.Buffer
	for _, raw := range contexts {
		line := bytes.TrimSpace(raw)
		if len(line) == 0 {
			continue
		}
		buf.Write(line)
		buf.WriteByte('\n')
	}
	writeFileAtomic(filepath.Join(outputDir, "user_contexts.jsonl"), buf.Bytes(), 0o644)
}

// sliceCSVForTopUp takes the next rows user rows after the ones the pool has
// already consumed. A streaming top-up authenticates brand new clients, so
// replaying the pools own users would fight the live namespaces for the same
// control-plane session.
func sliceCSVForTopUp(csvBytes []byte, startRow, rows int) ([]byte, error) {
	lines := strings.Split(strings.ReplaceAll(string(csvBytes), "\r\n", "\n"), "\n")
	header := ""
	data := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if header == "" {
			header = line
			continue
		}
		data = append(data, line)
	}
	if header == "" {
		return nil, errors.New("csv has no header row")
	}
	if startRow < 0 {
		startRow = 0
	}
	if startRow+rows > len(data) {
		return nil, fmt.Errorf("csv has %d user rows, top-up needs rows %d-%d", len(data), startRow+1, startRow+rows)
	}
	out := make([]string, 0, rows+1)
	out = append(out, header)
	out = append(out, data[startRow:startRow+rows]...)
	return []byte(strings.Join(out, "\n") + "\n"), nil
}

// handleWireGuardClientsTopUp grows an existing pool in place: only the
// missing clients are created, the ones already online are never touched.
// client_count is the desired total pool size, not the number of additions.
func (s *Server) handleWireGuardClientsTopUp(w http.ResponseWriter, r *http.Request, parent *jobrunner.Job) {
	var req WireGuardClientsStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.ClientCount <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "client_count must be the desired total pool size"})
		return
	}
	job := parent
	job.Mu.Lock()
	if job.Status == "running" || job.Status == "starting" || job.Status == "stopping" {
		status := job.Status
		job.Mu.Unlock()
		writeJSON(w, http.StatusConflict, map[string]string{"error": "pool job is still " + status})
		return
	}
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		job.Mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no pool to top up: " + err.Error()})
		return
	}
	existingCount := len(instances)
	missing := req.ClientCount - existingCount
	if missing <= 0 {
		status := job.Status
		job.Mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "job_id": job.ID, "status": status, "existing_clients": existingCount, "added_clients": 0})
		return
	}
	baseContexts, ctxErr := loadWireGuardClientRawContexts(filepath.Join(job.OutputDir, "user_contexts.jsonl"))
	if ctxErr != nil {
		job.Mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "pool contexts unavailable: " + ctxErr.Error()})
		return
	}
	// The Agent owns the onboarding-row cursor. pool_meta.json records how many
	// rows this pool has already consumed, so a top-up always continues past the
	// users that are online instead of trusting whatever offset a client sent.
	// A stale/rewound offset re-authenticates live users, whose per-user
	// WireGuard keys then collide ("duplicates private_key") and stall the pool.
	cursorNote := ""
	if meta, metaErr := readWireGuardPoolMeta(job.OutputDir); metaErr == nil && meta != nil && meta.ContextEnd > req.CSVStartRow {
		// job.Mu is held here and AppendJobLog takes the same mutex, so defer the
		// line until after the unlock below instead of self-deadlocking.
		cursorNote = fmt.Sprintf("[INFO] top-up csv cursor overridden by pool meta: %d -> %d", req.CSVStartRow, meta.ContextEnd)
		req.CSVStartRow = meta.ContextEnd
	}
	// The pool scheme always wins for the prefixes: the payload may omit them,
	// and honoring a different prefix could collide with the live namespaces.
	nsPrefix, ifacePrefix := deriveWireGuardTopUpPrefixes(instances)
	req.NamespacePrefix = nsPrefix
	req.WireGuardInterfacePrefix = ifacePrefix
	if strings.TrimSpace(req.CleanupPolicy) == "" {
		// Never "always": a top-up that fails halfway must not wipe the clients
		// that were already online when it started.
		req.CleanupPolicy = "manual"
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		job.Mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	mode, classifyErr := classifyWireGuardClientsStartInput(&req)
	if classifyErr != nil {
		job.Mu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": classifyErr.Error()})
		return
	}
	targetTotal := req.ClientCount
	addRequest := req
	addRequest.ClientCount = missing
	addRequest.IndexOffset = maxWireGuardClientIndex(instances)
	addRequest.CleanupExisting = false
	command := fmt.Sprintf("topup %d wireguard namespace clients onto %s (pool %d -> %d)", missing, job.ID, existingCount, targetTotal)
	job.Status = "running"
	job.Error = ""
	job.StopReason = ""
	job.ExitCode = -1
	job.FinishedAt = time.Time{}
	job.Command = command
	job.LogLines = append(job.LogLines, fmt.Sprintf("[INFO] incremental pool top-up started: %s", command))
	if cursorNote != "" {
		job.LogLines = append(job.LogLines, cursorNote)
	}
	startedAt := time.Now()
	job.Mu.Unlock()
	base := &wireGuardStreamingAppendBase{instances: instances, contexts: baseContexts}
	if mode == "streaming" {
		runGuarded("wireguard-clients-topup", func() { s.runStreamingWireGuardClientsPipeline(job, addRequest, base) })
	} else {
		runGuarded("wireguard-clients-topup", func() { s.runWireGuardClientsTopUpBatch(job, addRequest, base) })
	}
	writeJSON(w, http.StatusOK, StartResponse{JobID: job.ID, Status: "running", Command: command, StartedAt: startedAt.Format(time.RFC3339Nano)})
}

// runWireGuardClientsTopUpBatch adds pre-generated contexts to a live pool. It
// mirrors runWireGuardClientsJob but merges into the existing clients.json /
// user_contexts.jsonl instead of overwriting them.
func (s *Server) runWireGuardClientsTopUpBatch(job *jobrunner.Job, req WireGuardClientsStartRequest, base *wireGuardStreamingAppendBase) {
	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	outputDir := job.OutputDir
	jobDir := filepath.Dir(outputDir)
	failTopUp := func(format string, args ...any) {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] "+format, args...))
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf(format, args...)
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
	}
	contextPath, err := materializeJobInput(jobDir, req.ContextName, "user_contexts_topup.jsonl", req.ContextContent, req.ContextPath)
	if err != nil {
		failTopUp("context input failed: %v", err)
		return
	}
	contexts, err := loadWireGuardClientContexts(contextPath, req.ClientCount)
	if err != nil {
		failTopUp("%v", err)
		return
	}
	instances, err := buildWireGuardClientInstances(contexts, req, outputDir)
	if err != nil {
		failTopUp("%v", err)
		return
	}
	mergedContexts := make([]json.RawMessage, 0, len(base.contexts)+len(contexts))
	mergedContexts = append(mergedContexts, base.contexts...)
	if newRaw, rawErr := loadWireGuardClientRawContexts(contextPath); rawErr == nil {
		mergedContexts = append(mergedContexts, newRaw...)
	}
	writeWireGuardClientContextsFile(outputDir, mergedContexts)
	planned := make([]WireGuardClientInstance, 0, len(base.instances)+len(instances))
	planned = append(planned, base.instances...)
	planned = append(planned, instances...)
	sort.Slice(planned, func(i, j int) bool { return planned[i].Index < planned[j].Index })
	// Written up front so a crashed top-up still leaves the added namespaces
	// listed in clients.json and therefore cleanable.
	writeWireGuardClientInstances(outputDir, planned)

	var keepaliveStop chan struct{}
	var keepaliveWG sync.WaitGroup
	var keepalive *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		keepaliveStop = make(chan struct{})
		keepalive = startWireGuardTokenKeepaliveDeferred(job, planned, mergedContexts, req.TokenRefreshSec, req.InsecureTLS || req.ControlInsecureTLS, true, keepaliveStop, &keepaliveWG, nil)
		if keepalive != nil {
			writeJSONFile(filepath.Join(outputDir, "token_keepalive_runtime.json"), keepalive.snapshot())
		}
		defer func() {
			if keepaliveStop != nil {
				close(keepaliveStop)
				keepaliveWG.Wait()
			}
		}()
	}
	activateCreated := func(batch []WireGuardClientInstance) {
		if keepalive == nil {
			return
		}
		for _, inst := range batch {
			keepalive.activate(inst.Index)
		}
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("top-up creating %d new clients on top of %d online ones (index offset %d)", len(instances), len(base.instances), req.IndexOffset))
	var failedCount int
	var failureMessages []string
	// failedCount/failureMessages are pre-declared because the progress
	// callback below runs before createWireGuardClientBatch returns.
	created, failedCount, failureMessages := createWireGuardClientBatch(job, instances, req, func(batchCreated []WireGuardClientInstance, batchFailed int, batchMessages []string) {
		activateCreated(batchCreated)
		visible := make([]WireGuardClientInstance, 0, len(base.instances)+len(batchCreated))
		visible = append(visible, base.instances...)
		visible = append(visible, batchCreated...)
		writeWireGuardClientProgress(outputDir, len(planned), visible, failedCount+batchFailed, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
	})
	activateCreated(created)
	merged := make([]WireGuardClientInstance, 0, len(base.instances)+len(created))
	merged = append(merged, base.instances...)
	merged = append(merged, created...)
	sort.Slice(merged, func(i, j int) bool { return merged[i].Index < merged[j].Index })
	writeWireGuardClientInstances(outputDir, merged)
	health := collectWireGuardReadyClientHealth(job, merged)
	ready := countReadyWireGuardClients(health)
	finalError := strings.Join(failureMessages, "; ")
	if failedCount > len(failureMessages) {
		finalError = fmt.Sprintf("%s; plus %d additional client failures", finalError, failedCount-len(failureMessages))
	}
	writeWireGuardClientSummaryWithHealth(outputDir, planned, merged, health, finalError, req.CleanupPolicy)
	_ = os.Remove(filepath.Join(outputDir, "live_summary.json"))
	if meta, metaErr := readWireGuardPoolMeta(outputDir); metaErr == nil && meta != nil {
		// The pool grew: refresh size/ready/last-used so asset listings and the
		// TTL sweeper see the pool that is actually online.
		meta.ClientCount = len(merged)
		meta.ReadyClients = ready
		meta.LastUsedAt = time.Now()
		// The top-up consumed the next slice of user rows; a later session that
		// discovers this pool must continue after them, not rewind.
		// Advance by the rows this top-up consumed, not by the merged pool size.
		meta.ContextEnd = req.CSVStartRow + req.ClientCount
		writeWireGuardPoolMeta(outputDir, meta)
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("top-up done: pool %d clients, ready %d", len(merged), ready))
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if finalError != "" {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = finalError
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

func createWireGuardClientBatch(job *jobrunner.Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest, onProgress func([]WireGuardClientInstance, int, []string)) ([]WireGuardClientInstance, int, []string) {
	type result struct {
		instance WireGuardClientInstance
		err      error
	}
	workers := minInt(32, maxInt(4, minInt(len(instances), maxInt(12, runtime.NumCPU()*3))))
	// One cache for the whole batch: the uplink lookup, ip_forward, the
	// FORWARD/MASQUERADE rules and the underlay slot scan are host-wide and do
	// not change between namespaces of the same pool.
	cache := newWireGuardBuildCache()
	work := make(chan WireGuardClientInstance)
	results := make(chan result, workers)
	// stop is closed once the consumer has all the results it will ever take.
	// Without it a worker blocked on a full results channel never returns, so
	// createWireGuardClientBatch hangs in workerWG.Wait() and the job stays in
	// "stopping" forever (observed as orphaned wg-clients-* tasks that hold the
	// pool mutex and make every later start time out on the reverse Agent).
	stop := make(chan struct{})
	var workerWG sync.WaitGroup
	for i := 0; i < workers; i++ {
		workerWG.Add(1)
		go func() {
			defer workerWG.Done()
			for instance := range work {
				item := result{instance: instance, err: errors.New("stopped by user")}
				if !wireGuardJobStopped(job) {
					item.err = createWireGuardClientInstanceWithCache(job, &instance, req.CleanupExisting, cache)
				}
				select {
				case results <- item:
				case <-stop:
					return
				}
			}
		}()
	}
	go func() {
		defer close(work)
		for _, instance := range instances {
			select {
			case work <- instance:
			case <-stop:
				return
			}
		}
	}()
	created := make([]WireGuardClientInstance, 0, len(instances))
	failed := 0
	messages := make([]string, 0, 5)
	// Take at most len(instances) results; a stopped job cannot deliver more.
	for range instances {
		item, ok := <-results
		if !ok {
			break
		}
		if item.err == nil {
			created = append(created, item.instance)
		} else {
			failed++
			if len(messages) < 5 {
				messages = append(messages, fmt.Sprintf("client %d: %v", item.instance.Index, item.err))
			}
			jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] client %d: %v", item.instance.Index, item.err))
		}
		if onProgress != nil {
			onProgress(created, failed, messages)
		}
	}
	// Unblock any worker still parked on a full results channel, then wait.
	close(stop)
	workerWG.Wait()
	return created, failed, messages
}

func (s *Server) runWireGuardClientsJob(job *jobrunner.Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest) {
	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	// A context carries a per-user private key. Never let two pools with the same
	// identity live at once: the gateway stores one endpoint per peer key, so an
	// older pool would steal the endpoint and create a one-way tunnel.
	if err := s.cleanupDuplicateWireGuardPrivateKeyPools(job, instances); err != nil {
		jobrunner.AppendJobLog(job, "[ERR] "+err.Error())
		job.Mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, nil, nil, err.Error(), req.CleanupPolicy)
		return
	}
	writeWireGuardClientInstances(job.OutputDir, instances)
	writeWireGuardClientProgress(job.OutputDir, len(instances), nil, 0, "", req.CleanupPolicy, nil)
	var keepaliveStop chan struct{}
	var keepaliveWG sync.WaitGroup
	var keepalive *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		if rawContexts, err := loadWireGuardClientRawContexts(filepath.Join(job.OutputDir, "user_contexts.jsonl")); err == nil {
			keepaliveStop = make(chan struct{})
			keepalive = startWireGuardTokenKeepaliveDeferred(job, instances, rawContexts, req.TokenRefreshSec, req.InsecureTLS || req.ControlInsecureTLS, true, keepaliveStop, &keepaliveWG, nil)
		}
	}
	activateCreated := func(batch []WireGuardClientInstance) {
		if keepalive == nil {
			return
		}
		for _, inst := range batch {
			keepalive.activate(inst.Index)
		}
	}
	if keepalive != nil {
		writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), keepalive.snapshot())
	}
	defer func() {
		if keepaliveStop != nil {
			close(keepaliveStop)
			keepaliveWG.Wait()
		}
	}()
	created := make([]WireGuardClientInstance, 0, len(instances))
	failedCount := 0
	failureMessages := make([]string, 0, 5)
	capacitySteps := []map[string]any{}
	latestHealth := []WireGuardClientHealth(nil)
	if req.CapacityStepClients > 0 {
		next, stepSize := 0, req.CapacityInitialClients
		for next < len(instances) && !wireGuardJobStopped(job) {
			end := minInt(len(instances), next+stepSize)
			lastLiveWrite := time.Time{}
			writeBatchProgress := func(batchCreated []WireGuardClientInstance, batchFailed int, batchMessages []string, force bool) {
				// Activation must not share the live-summary throttle: a client
				// created in the final sub-second window would otherwise stay
				// inactive and the UI keeps showing 等待首次 refreshToken.
				activateCreated(batchCreated)
				if !force && time.Since(lastLiveWrite) < time.Second {
					return
				}
				visible := append(append([]WireGuardClientInstance{}, created...), batchCreated...)
				messages := append(append([]string{}, failureMessages...), batchMessages...)
				currentStep := map[string]any{"planned_clients": end, "created_clients": len(visible), "ready_clients": len(visible), "failed_clients": failedCount + batchFailed, "in_progress": true, "at": time.Now()}
				steps := append(append([]map[string]any{}, capacitySteps...), currentStep)
				writeWireGuardClientProgress(job.OutputDir, len(instances), visible, failedCount+batchFailed, strings.Join(messages, "; "), req.CleanupPolicy, steps)
				lastLiveWrite = time.Now()
			}
			batchCreated, batchFailed, batchMessages := createWireGuardClientBatch(job, instances[next:end], req, func(batchCreated []WireGuardClientInstance, batchFailed int, batchMessages []string) {
				writeBatchProgress(batchCreated, batchFailed, batchMessages, false)
			})
			activateCreated(batchCreated)
			created = append(created, batchCreated...)
			failedCount += batchFailed
			for _, text := range batchMessages {
				if len(failureMessages) < 5 {
					failureMessages = append(failureMessages, text)
				}
			}
			health := collectWireGuardClientHealth(job, created)
			latestHealth = health
			ready := countReadyWireGuardClients(health)
			planned := end
			readyRate := float64(ready) / float64(maxInt(1, len(created)))
			failureRate := float64(failedCount) / float64(maxInt(1, planned))
			step := map[string]any{"planned_clients": planned, "created_clients": len(created), "ready_clients": ready, "failed_clients": failedCount, "ready_rate": readyRate, "failure_rate": failureRate, "agent_resources": agentResourceSnapshot(), "at": time.Now()}
			capacitySteps = append(capacitySteps, step)
			writeJSONFile(filepath.Join(job.OutputDir, "capacity_steps.json"), map[string]any{"steps": capacitySteps})
			writeWireGuardClientProgress(job.OutputDir, len(instances), created, failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, capacitySteps)
			jobrunner.AppendJobLog(job, fmt.Sprintf("capacity step planned=%d created=%d ready=%d ready_rate=%.2f%% failure_rate=%.2f%%", planned, len(created), ready, readyRate*100, failureRate*100))
			if failureRate > req.CapacityMaxFailureRate || readyRate < req.CapacityMinReadyRate {
				step["stopped"] = true
				step["stop_reason"] = fmt.Sprintf("threshold reached: ready_rate=%.4f min=%.4f failure_rate=%.4f max=%.4f", readyRate, req.CapacityMinReadyRate, failureRate, req.CapacityMaxFailureRate)
				break
			}
			if req.CapacityHoldSec > 0 && end < len(instances) {
				until := time.Now().Add(time.Duration(req.CapacityHoldSec) * time.Second)
				for time.Now().Before(until) && !wireGuardJobStopped(job) {
					time.Sleep(250 * time.Millisecond)
				}
			}
			next = end
			stepSize = req.CapacityStepClients
		}
	} else {
		lastLiveWrite := time.Time{}
		batchCreated, batchFailed, batchMessages := createWireGuardClientBatch(job, instances, req, func(batchCreated []WireGuardClientInstance, batchFailed int, batchMessages []string) {
			activateCreated(batchCreated)
			if time.Since(lastLiveWrite) < time.Second {
				return
			}
			writeWireGuardClientProgress(job.OutputDir, len(instances), batchCreated, batchFailed, strings.Join(batchMessages, "; "), req.CleanupPolicy, nil)
			lastLiveWrite = time.Now()
		})
		activateCreated(batchCreated)
		created = batchCreated
		failedCount = batchFailed
		failureMessages = batchMessages
	}
	sort.Slice(created, func(i, j int) bool { return created[i].Index < created[j].Index })
	failed := strings.Join(failureMessages, "; ")
	if failedCount > len(failureMessages) {
		failed = fmt.Sprintf("%s; plus %d additional client failures", failed, failedCount-len(failureMessages))
	}
	health := latestHealth
	if len(health) != len(created) {
		health = collectWireGuardReadyClientHealth(job, created)
	}
	if failed != "" {
		if req.CleanupPolicy == "always" {
			cleanupWireGuardClientInstances(job, created)
		}
		job.Mu.Lock()
		job.FinishedAt = time.Now()
		if job.StopReason != "" {
			job.Status = "stopped"
			job.ExitCode = 130
			job.Error = job.StopReason
		} else {
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = failed
		}
		job.Mu.Unlock()
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, failed, req.CleanupPolicy)
		_ = os.Remove(filepath.Join(job.OutputDir, "live_summary.json"))
		return
	}
	ready := countReadyWireGuardClients(health)
	jobrunner.AppendJobLog(job, fmt.Sprintf("created %d wireguard namespace clients, ready=%d", len(created), ready))
	writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, "", req.CleanupPolicy)
	_ = os.Remove(filepath.Join(job.OutputDir, "live_summary.json"))
	writeWireGuardClientPoolMeta(job.OutputDir, job.ID, req, len(created), ready, len(created))
	if req.CleanupPolicy == "on_success" || req.CleanupPolicy == "always" {
		cleanupWireGuardClientInstances(job, created)
	}
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	job.Status = "done"
	job.ExitCode = 0
	job.Mu.Unlock()
	if req.CleanupPolicy == "on_success" || req.CleanupPolicy == "always" {
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, "", req.CleanupPolicy)
	}
}

func createWireGuardClientInstance(job *jobrunner.Job, inst *WireGuardClientInstance, cleanupExisting bool) error {
	return createWireGuardClientInstanceWithCache(job, inst, cleanupExisting, nil)
}

// createWireGuardClientInstanceWithCache provisions one client namespace. The
// cache carries the host-wide steps that do not change between clients of the
// same pool; nil keeps the historical per-client behaviour.
func createWireGuardClientInstanceWithCache(job *jobrunner.Job, inst *WireGuardClientInstance, cleanupExisting bool, cache *wireGuardBuildCache) error {
	if inst.Index <= 3 || inst.Index%100 == 0 {
		jobrunner.AppendJobLog(job, fmt.Sprintf("creating client %d namespace=%s interface=%s address=%s endpoint=%s", inst.Index, inst.Namespace, inst.Interface, inst.Address, inst.Endpoint))
	}
	timing := wireGuardProvisionTiming{Client: inst.Index}
	startedAt := time.Now()
	if cache != nil {
		timing.StartMs = startedAt.Sub(cache.startedAt).Milliseconds()
	}
	var phaseStarted time.Time
	defer func() {
		timing.TotalMs = provisionTimingSince(startedAt)
		if cache != nil {
			timing.EndMs = time.Since(cache.startedAt).Milliseconds()
		}
		appendWireGuardProvisionTiming(job.OutputDir, timing)
	}()
	// A fresh pool has no namespaces yet: the build cache knows that from the
	// one `ip netns list` snapshot taken at build start, so skipping the purge
	// keeps parallel workers out of the destructive path for namespaces that do
	// not exist (which also produced `Cannot find device wgxxxx`).
	if cleanupExisting && cache.namespaceExists(inst.Namespace) {
		phaseStarted = time.Now()
		if err := purgeWireGuardNamespace(job, inst.Namespace); err != nil {
			timing.Error = err.Error()
			return err
		}
		_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", inst.Interface)
		timing.PurgeMs = provisionTimingSince(phaseStarted)
	}
	if inst.UnderlaySlot <= 0 {
		slot, ok := reserveWireGuardUnderlaySlotCached(inst.Index, cache)
		if !ok {
			err := fmt.Errorf("client %d: no free underlay /30 left in %s", inst.Index, wireGuardUnderlayNet)
			timing.Error = err.Error()
			return err
		}
		inst.UnderlaySlot = slot
	}
	if err := writeWireGuardNamespaceResolver(*inst); err != nil {
		timing.Error = err.Error()
		return err
	}
	mode, fallbackNote := resolveWireGuardMode(inst.WireGuardMode)
	timing.WireGuardMode = mode
	if mode == "" {
		err := fmt.Errorf("client %d: %s", inst.Index, fallbackNote)
		timing.Error = err.Error()
		return err
	}
	if fallbackNote != "" {
		jobrunner.AppendJobLog(job, fmt.Sprintf("client %d: %s", inst.Index, fallbackNote))
	}
	createdNamespace := false
	createdInterface := false
	rollback := func() {
		if createdNamespace {
			_ = purgeWireGuardNamespace(job, inst.Namespace)
		} else {
			stopWireGuardGoDaemons(job, inst.Namespace)
		}
		if createdInterface {
			_ = jobrunner.RunJobCommand(job, "ip", "link", "delete", inst.Interface)
		}
		deleteWireGuardUnderlay(job, inst.Namespace)
		_ = removeWireGuardNamespaceResolver(inst.Namespace)
	}
	fail := func(err error) error {
		timing.Error = err.Error()
		rollback()
		return err
	}
	commands := [][]string{{"ip", "netns", "add", inst.Namespace}}
	if mode == "userspace" {
		phaseStarted = time.Now()
		if err := jobrunner.RunJobCommand(job, commands[0][0], commands[0][1:]...); err != nil {
			timing.Error = err.Error()
			return err
		}
		createdNamespace = true
		timing.NamespaceMs = provisionTimingSince(phaseStarted)
		phaseStarted = time.Now()
		if err := setupWireGuardClientUnderlayWithCache(job, *inst, cache, true); err != nil {
			return fail(err)
		}
		timing.UnderlayMs = provisionTimingSince(phaseStarted)
		phaseStarted = time.Now()
		if err := startWireGuardGoDaemon(job, inst.Namespace, inst.Interface); err != nil {
			return fail(err)
		}
		timing.DaemonMs = provisionTimingSince(phaseStarted)
		createdInterface = true
		commands = commands[1:]
	} else {
		commands = append(commands, []string{"ip", "link", "add", inst.Interface, "type", "wireguard"}, []string{"ip", "link", "set", inst.Interface, "netns", inst.Namespace})
	}
	// Namespace-side configuration stays one exec per command: a single
	// `sh -c` wrapper looks cheaper, but purgeWireGuardNamespace kills every
	// process inside the namespace, and the wrapper's own `ip` children then
	// die with it mid-command (observed as a pool wedged at created=4).
	commands = append(commands,
		[]string{"ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "private-key", inst.PrivateKeyFile, "peer", inst.PeerPublicKey, "endpoint", inst.Endpoint, "allowed-ips", inst.AllowedIPs, "persistent-keepalive", "25"},
		[]string{"ip", "netns", "exec", inst.Namespace, "ip", "addr", "add", inst.Address, "dev", inst.Interface},
		[]string{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", inst.Interface, "up"},
	)
	if mtu := strings.TrimSpace(instMTU(*inst)); mtu != "" {
		commands = append(commands[:len(commands)-1], []string{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", "mtu", mtu, "dev", inst.Interface}, commands[len(commands)-1])
	}
	phaseStarted = time.Now()
	// `ip netns exec` costs a few hundred milliseconds per spawn, and this loop
	// is three to four spawns per client (wg set, addr add, [mtu], link up).
	// `wg` is not an ip(8) subcommand, so it keeps its own exec; consecutive ip
	// commands are folded into one `ip -batch` inside the namespace. Batches
	// are flushed before every non-ip step so the original order is preserved.
	batch := make([][]string, 0, len(commands))
	// `wg` must not go through `ip -batch`, but it can be deferred: running it
	// together with the ip commands of one client is fine as long as the order
	// (peer configured before the interface is brought up) is kept.
	flushBatch := func() error {
		if len(batch) == 0 {
			return nil
		}
		err := runWireGuardIPBatch(job, []string{"netns", "exec", inst.Namespace}, batch)
		batch = batch[:0]
		return err
	}
	for _, cmd := range commands {
		if cache != nil && len(cmd) >= 6 && cmd[0] == "ip" && cmd[1] == "netns" && cmd[2] == "exec" && cmd[4] == "wg" && cmd[5] == "set" {
			// Retry through the userspace helper: it is the only step that talks
			// to the wireguard-go UAPI socket, and that socket can still be
			// warming up right after the interface appears.
			if err := flushBatch(); err != nil {
				return fail(err)
			}
			if err := runWireGuardUserSpaceSet(job, inst.Namespace, cmd[5:]...); err != nil {
				return fail(err)
			}
			continue
		}
		if cache != nil && len(cmd) >= 6 && cmd[0] == "ip" && cmd[1] == "netns" && cmd[2] == "exec" && cmd[4] == "ip" {
			batch = append(batch, cmd[5:])
			continue
		}
		if err := flushBatch(); err != nil {
			return fail(err)
		}
		if err := jobrunner.RunJobCommand(job, cmd[0], cmd[1:]...); err != nil {
			if cmd[0] == "ip" && len(cmd) >= 4 && cmd[1] == "link" && cmd[2] == "add" {
				createdInterface = true
			}
			return fail(err)
		}
		if cmd[0] == "ip" && len(cmd) >= 4 && cmd[1] == "netns" && cmd[2] == "add" {
			createdNamespace = true
		}
	}
	if err := flushBatch(); err != nil {
		return fail(err)
	}
	timing.ConfigureMs = provisionTimingSince(phaseStarted)
	phaseStarted = time.Now()
	if mode != "userspace" {
		for _, route := range splitAllowedIPs(inst.AllowedIPs) {
			if err := jobrunner.RunJobCommand(job, "ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", route, "dev", inst.Interface); err != nil {
				return fail(err)
			}
		}
	}
	// wireguard-go does not implement the kernel fwmark UAPI on older hosts;
	// keep its endpoint route in the main table while kernel WireGuard uses the
	// marked underlay route above.
	if mode == "userspace" {
		if err := setupWireGuardUserspaceEndpointRoute(job, *inst, cache); err != nil {
			return fail(err)
		}
	}
	// The namespace is a sealed island by itself: without the underlay veth
	// pair the handshake packets WireGuard emits to the endpoint have no way
	// out and every load test over the tunnel dies on the first connect. Only
	// WireGuard transport packets carry the fwmark; tunnel payloads stay on
	// the wg interface.
	if mode != "userspace" {
		if err := setupWireGuardClientUnderlayWithCache(job, *inst, cache, false); err != nil {
			return fail(err)
		}
	}
	timing.RouteMs = provisionTimingSince(phaseStarted)
	if inst.WeakNetwork != nil && inst.WeakNetwork.Enabled {
		tcCmd := buildNetemTcCommand(inst.Namespace, inst.Interface, inst.WeakNetwork)
		if len(tcCmd) > 0 {
			if err := jobrunner.RunJobCommand(job, tcCmd[0], tcCmd[1:]...); err != nil {
				log.Printf("warning: failed to apply tc netem on namespace %s dev %s: %v", inst.Namespace, inst.Interface, err)
			}
		}
	}
	phaseStarted = time.Now()
	if err := jobrunner.RunJobCommand(job, "ip", "netns", "exec", inst.Namespace, "wg", "show", inst.Interface); err != nil {
		return fail(err)
	}
	timing.VerifyMs = provisionTimingSince(phaseStarted)
	return nil
}

func buildNetemTcCommand(namespace, iface string, weak *WeakNetworkProfile) []string {
	if weak == nil || !weak.Enabled {
		return nil
	}
	cmd := []string{"ip", "netns", "exec", namespace, "tc", "qdisc", "add", "dev", iface, "root", "netem"}
	if weak.DelayMs > 0 {
		cmd = append(cmd, "delay", fmt.Sprintf("%dms", weak.DelayMs))
		if weak.JitterMs > 0 {
			cmd = append(cmd, fmt.Sprintf("%dms", weak.JitterMs))
		}
	}
	if weak.LossPercent > 0 {
		cmd = append(cmd, "loss", fmt.Sprintf("%.2f%%", weak.LossPercent))
	}
	if weak.RateKbps > 0 {
		cmd = append(cmd, "rate", fmt.Sprintf("%dkbit", weak.RateKbps))
	}
	if len(cmd) == 11 { // only "ip netns exec ... tc qdisc add dev ... root netem" without args
		return nil
	}
	return cmd
}

func instMTU(inst WireGuardClientInstance) string { return strings.TrimSpace(inst.MTU) }

func wireGuardNamespaceResolverContent(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "[") {
		var parsed any
		if err := json.Unmarshal([]byte(raw), &parsed); err == nil {
			if normalized := stringFromAny(parsed); normalized != "" {
				raw = normalized
			}
		}
	}
	if raw == "" {
		return "", nil
	}
	var values []string
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &values); err != nil {
			return "", fmt.Errorf("parse dns list: %w", err)
		}
	} else {
		values = strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == ';' || r == ' ' || r == '\t' || r == '\n'
		})
	}
	servers := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		value = strings.Trim(strings.TrimSpace(strings.TrimPrefix(value, "nameserver")), "[]\"")
		if value == "" || net.ParseIP(value) == nil || seen[value] {
			continue
		}
		seen[value] = true
		servers = append(servers, value)
	}
	if len(servers) == 0 {
		return "", fmt.Errorf("no valid DNS server")
	}
	return strings.Join(func() []string {
		lines := make([]string, 0, len(servers))
		for _, server := range servers {
			lines = append(lines, "nameserver "+server)
		}
		return lines
	}(), "\n") + "\n", nil
}

func wireGuardNamespaceResolverPath(namespace string) (string, error) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" || filepath.Base(namespace) != namespace {
		return "", fmt.Errorf("invalid namespace for resolver: %q", namespace)
	}
	return filepath.Join("/etc/netns", namespace, "resolv.conf"), nil
}

func writeWireGuardNamespaceResolver(inst WireGuardClientInstance) error {
	if runtime.GOOS != "linux" || strings.TrimSpace(inst.DNS) == "" {
		return nil
	}
	content, err := wireGuardNamespaceResolverContent(inst.DNS)
	if err != nil {
		return err
	}
	resolverPath, err := wireGuardNamespaceResolverPath(inst.Namespace)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(resolverPath), 0o755); err != nil {
		return fmt.Errorf("create namespace resolver directory: %w", err)
	}
	if err := os.WriteFile(resolverPath, []byte(content), 0o644); err != nil {
		return fmt.Errorf("write namespace resolver: %w", err)
	}
	return nil
}

func removeWireGuardNamespaceResolver(namespace string) error {
	if runtime.GOOS != "linux" {
		return nil
	}
	resolverPath, err := wireGuardNamespaceResolverPath(namespace)
	if err != nil {
		return err
	}
	if err := os.Remove(resolverPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.Remove(filepath.Dir(resolverPath)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

type wireGuardCleanupResult struct {
	Requested     int      `json:"requested"`
	Deleted       int      `json:"deleted"`
	AlreadyAbsent int      `json:"already_absent"`
	Failed        int      `json:"failed"`
	Failures      []string `json:"failures,omitempty"`
}

// sweepExpiredWireGuardPools reclaims pools past their TTL. It runs in the
// background so abandoned pools (GUI closed, Manager restarted) never
// accumulate into thousands of stale namespaces again. A pool is only
// reclaimed when its own job is not running and none of its namespaces are
// still owned by a live pool (pools created with the same namespace_prefix
// share <prefix>-NNN names, so an expired pool must not delete the names its
// successor now uses). Cleanup failures and unreadable client lists keep the
// meta for the next sweep instead of silently leaking namespaces forever.
func (s *Server) sweepExpiredWireGuardPools() int {
	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	return s.sweepExpiredWireGuardPoolsLocked()
}

// sweepExpiredWireGuardPoolsLocked is the lock-free body used by the
// background sweeper while it already owns wireGuardPoolLifecycleMu.
func (s *Server) sweepExpiredWireGuardPoolsLocked() int {
	now := time.Now()
	entries, err := os.ReadDir(s.workDir)
	if err != nil {
		return 0
	}
	type poolRecord struct {
		dir       string
		outputDir string
		meta      *WireGuardClientPoolMeta
		job       *jobrunner.Job
	}
	pools := make([]poolRecord, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		meta, err := readWireGuardPoolMeta(outputDir)
		if err != nil {
			continue
		}
		pools = append(pools, poolRecord{dir: entry.Name(), outputDir: outputDir, meta: meta})
	}
	// Namespaces owned by pools that are still alive: not yet expired, or
	// expired but with a job still running/starting/stopping.
	claimed := make(map[string]struct{})
	blockedPrefixes := make(map[string]struct{})
	expired := make([]poolRecord, 0, len(pools))
	for _, p := range pools {
		if !p.meta.expired(now) {
			if !claimWireGuardPoolNamespaces(p.outputDir, claimed) {
				claimWireGuardPoolPrefix(p.meta, blockedPrefixes)
			}
			continue
		}
		job, _ := s.resolveWireGuardClientsJob(p.dir)
		if job != nil && (job.Status == "running" || job.Status == "starting" || job.Status == "stopping") {
			if !claimWireGuardPoolNamespaces(p.outputDir, claimed) {
				claimWireGuardPoolPrefix(p.meta, blockedPrefixes)
			}
			continue
		}
		p.job = job
		expired = append(expired, p)
	}
	reclaimed := 0
	for _, p := range expired {
		prefix := strings.TrimSpace(p.meta.NamespacePrefix)
		if prefix != "" {
			if _, blocked := blockedPrefixes[prefix]; blocked {
				log.Printf("[wireguard-pool] sweep deferred dir=%s: namespace prefix %q is owned by a live pool with an unreadable client list", p.dir, prefix)
				continue
			}
		}
		instances, err := readWireGuardClientInstances(p.outputDir)
		if err != nil {
			// Keep the meta: dropping it would leak the namespaces forever
			// with no record left to retry the sweep from.
			log.Printf("[wireguard-pool] sweep deferred dir=%s: read clients: %v", p.dir, err)
			continue
		}
		reclaimable := make([]WireGuardClientInstance, 0, len(instances))
		for _, inst := range instances {
			ns := strings.TrimSpace(inst.Namespace)
			if ns == "" {
				// Nothing to delete; carrying it would fail the sweep forever.
				continue
			}
			if _, keep := claimed[ns]; keep {
				continue
			}
			reclaimable = append(reclaimable, inst)
		}
		if len(reclaimable) > 0 {
			job := p.job
			if job == nil {
				job = &jobrunner.Job{ID: p.dir, OutputDir: p.outputDir, LogMode: "quiet"}
			}
			result := cleanupWireGuardClientInstances(job, reclaimable)
			if result.Failed > 0 {
				// Keep the meta so the next sweep retries the leftovers;
				// deleting it would orphan the failed namespaces for good.
				log.Printf("[wireguard-pool] sweep incomplete dir=%s deleted=%d failed=%d, keeping meta for retry: %s",
					p.dir, result.Deleted, result.Failed, strings.Join(result.Failures, "; "))
				continue
			}
		}
		_ = os.Remove(wireGuardPoolMetaPath(p.outputDir))
		reclaimed++
	}
	return reclaimed
}

// claimWireGuardPoolNamespaces records every namespace of the pool's client
// list in claimed. It reports false when the list is unreadable.
func claimWireGuardPoolNamespaces(outputDir string, claimed map[string]struct{}) bool {
	instances, err := readWireGuardClientInstances(outputDir)
	if err != nil {
		return false
	}
	for _, inst := range instances {
		if ns := strings.TrimSpace(inst.Namespace); ns != "" {
			claimed[ns] = struct{}{}
		}
	}
	return true
}

func claimWireGuardPoolPrefix(meta *WireGuardClientPoolMeta, blocked map[string]struct{}) {
	if meta == nil {
		return
	}
	if prefix := strings.TrimSpace(meta.NamespacePrefix); prefix != "" {
		blocked[prefix] = struct{}{}
	}
}

func (s *Server) startWireGuardPoolSweeper() {
	runGuarded("wireguard-pool-sweeper", func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			// One malformed pool record must not end the sweep forever: the
			// previous shape let a panic escape with the lifecycle mutex held,
			// which wedged every later pool create/release on the Agent.
			func() {
				defer func() {
					if recovered := recover(); recovered != nil {
						log.Printf("[error] wireguard pool sweep panic: %v", recovered)
					}
				}()
				s.wireGuardPoolLifecycleMu.Lock()
				defer s.wireGuardPoolLifecycleMu.Unlock()
				s.sweepExpiredWireGuardPoolsLocked()
				s.reclaimStaleWireGuardPoolsLocked()
			}()
		}
	})
}

// reclaimStaleWireGuardPools is the invariant enforcement path for pool
// ownership. TTL cleanup alone is insufficient: a failed job can leave a
// namespace/interface record with alive_clients=0, and the gateway may still
// retain its peer. Such a pool must never be advertised or coexist with a new
// pool. A pool with live interfaces is left untouched until its TTL expires,
// even when ready_clients is still zero: freshly created clients do not
// complete their first WireGuard handshake until traffic or keepalive flows,
// so ready=0 is not evidence that the pool is dead.
func (s *Server) reclaimStaleWireGuardPools() int {
	s.wireGuardPoolLifecycleMu.Lock()
	defer s.wireGuardPoolLifecycleMu.Unlock()
	return s.reclaimStaleWireGuardPoolsLocked()
}

func (s *Server) reclaimStaleWireGuardPoolsLocked() int {
	entries, err := os.ReadDir(s.workDir)
	if err != nil {
		return 0
	}
	claimed := make(map[string]struct{})
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		meta, metaErr := readWireGuardPoolMeta(outputDir)
		if metaErr != nil || meta == nil {
			continue
		}
		job, _ := s.resolveWireGuardClientsJob(entry.Name())
		if job != nil && (job.Status == "running" || job.Status == "starting" || job.Status == "stopping") {
			claimWireGuardPoolNamespaces(outputDir, claimed)
			continue
		}
		instances, readErr := readWireGuardClientInstances(outputDir)
		if readErr != nil {
			continue
		}
		alive := countWireGuardInterfaceAlive(instances)
		if alive > 0 && !meta.expired(time.Now()) {
			claimWireGuardPoolNamespaces(outputDir, claimed)
		}
	}
	removed := 0
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		meta, metaErr := readWireGuardPoolMeta(outputDir)
		if metaErr != nil || meta == nil {
			continue
		}
		job, _ := s.resolveWireGuardClientsJob(entry.Name())
		if job != nil && (job.Status == "running" || job.Status == "starting" || job.Status == "stopping") {
			continue
		}
		instances, readErr := readWireGuardClientInstances(outputDir)
		if readErr != nil {
			continue
		}
		alive := countWireGuardInterfaceAlive(instances)
		if alive > 0 && !meta.expired(time.Now()) {
			continue
		}
		reclaimable := make([]WireGuardClientInstance, 0, len(instances))
		for _, inst := range instances {
			if _, keep := claimed[strings.TrimSpace(inst.Namespace)]; !keep {
				reclaimable = append(reclaimable, inst)
			}
		}
		cleanupJob := job
		if cleanupJob == nil {
			cleanupJob = &jobrunner.Job{ID: entry.Name(), OutputDir: outputDir, LogMode: "quiet"}
		}
		result := cleanupWireGuardClientInstances(cleanupJob, reclaimable)
		if result.Failed > 0 {
			log.Printf("[wireguard-pool] stale pool cleanup incomplete dir=%s deleted=%d failed=%d: %s", entry.Name(), result.Deleted, result.Failed, strings.Join(result.Failures, "; "))
			continue
		}
		_ = os.Remove(wireGuardPoolMetaPath(outputDir))
		removed++
	}
	return removed
}

func (s *Server) activeWireGuardClientJob(exceptID string) (string, bool) {
	s.mu.Lock()
	jobs := make([]*jobrunner.Job, 0, len(s.jobs))
	for _, job := range s.jobs {
		jobs = append(jobs, job)
	}
	s.mu.Unlock()
	for _, job := range jobs {
		if job == nil || job.ID == exceptID || job.Kind != "wireguard_clients" {
			continue
		}
		job.Mu.Lock()
		active := job.Status == "running" || job.Status == "starting" || job.Status == "stopping"
		jobID := job.ID
		job.Mu.Unlock()
		if active {
			return jobID, true
		}
	}
	return "", false
}

// wireGuardPoolIdentityKeys is the invariant used before a new pool is
// created.  A WireGuard gateway has one effective peer/address mapping; two
// namespaces using the same tunnel address, device identity, or private key
// make the newer peer one-way even though both local interfaces look healthy.
// The address key is deliberately first because it catches the production
// failure where the control plane returned the same 10.11.x.x address again
// with a newly generated key.
func wireGuardPoolIdentityKeys(inst WireGuardClientInstance) []string {
	keys := make([]string, 0, 4)
	if address := wireGuardIdentityAddress(inst.Address); address != "" {
		keys = append(keys, "address:"+address)
	}
	if devID := strings.ToLower(strings.TrimSpace(inst.DevID)); devID != "" {
		keys = append(keys, "dev:"+devID)
	}
	if username := strings.ToLower(strings.TrimSpace(inst.Username)); username != "" && strings.TrimSpace(inst.DevID) != "" {
		keys = append(keys, "identity:"+username+"|"+strings.ToLower(strings.TrimSpace(inst.DevID)))
	}
	if b, err := os.ReadFile(inst.PrivateKeyFile); err == nil {
		if privateKey := strings.TrimSpace(string(b)); privateKey != "" {
			keys = append(keys, "private:"+privateKey)
		}
	}
	return keys
}

func wireGuardIdentityAddress(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if ip, _, err := net.ParseCIDR(value); err == nil {
		return ip.String()
	}
	if ip := net.ParseIP(strings.Trim(value, "[]")); ip != nil {
		return ip.String()
	}
	return strings.ToLower(value)
}

func wireGuardPoolIdentityOverlap(left, right []WireGuardClientInstance) bool {
	seen := make(map[string]struct{}, len(left)*2)
	for _, inst := range left {
		for _, key := range wireGuardPoolIdentityKeys(inst) {
			seen[key] = struct{}{}
		}
	}
	for _, inst := range right {
		for _, key := range wireGuardPoolIdentityKeys(inst) {
			if _, ok := seen[key]; ok {
				return true
			}
		}
	}
	return false
}

// cleanupDuplicateWireGuardPrivateKeyPools retires a completed pool before a
// replacement can install the same gateway identity.  The historical helper
// only compared private keys; that missed the more common case where a fresh
// control-plane response reused the tunnel address but rotated the key.
func (s *Server) cleanupDuplicateWireGuardPrivateKeyPools(job *jobrunner.Job, instances []WireGuardClientInstance) error {
	return s.cleanupDuplicateWireGuardPrivateKeyPoolsCached(job, instances, nil)
}

// wireGuardExistingPool is one already-advertised pool with its recorded
// clients. Scanning and parsing every pool's clients.json for every new client
// was O(clients x pools) disk work during a streaming build.
type wireGuardExistingPool struct {
	dir       string
	outputDir string
	instances []WireGuardClientInstance
}

// existingPools returns the pool index, memoised for the duration of one
// build. Pools retired during the build are dropped from the cached slice.
func (s *Server) existingPools(cache *wireGuardBuildCache) ([]wireGuardExistingPool, error) {
	if cache == nil {
		return s.scanExistingPools()
	}
	if pools, ok := cache.cachedPools(); ok {
		return pools, nil
	}
	pools, err := s.scanExistingPools()
	if err != nil {
		return nil, err
	}
	cache.storePools(pools)
	return pools, nil
}

func (s *Server) scanExistingPools() ([]wireGuardExistingPool, error) {
	entries, err := os.ReadDir(s.workDir)
	if err != nil {
		return nil, fmt.Errorf("scan existing WireGuard pools: %w", err)
	}
	pools := make([]wireGuardExistingPool, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		// Only an advertised pool has a proven ownership record.  Do not delete
		// an untracked namespace by guessing its owner; the sweeper keeps such
		// records observable for a later explicit recovery.
		if _, metaErr := readWireGuardPoolMeta(outputDir); metaErr != nil {
			continue
		}
		oldInstances, readErr := readWireGuardClientInstances(outputDir)
		if readErr != nil {
			continue
		}
		pools = append(pools, wireGuardExistingPool{dir: entry.Name(), outputDir: outputDir, instances: oldInstances})
	}
	return pools, nil
}

func (s *Server) cleanupDuplicateWireGuardPrivateKeyPoolsCached(job *jobrunner.Job, instances []WireGuardClientInstance, cache *wireGuardBuildCache) error {
	if len(instances) == 0 {
		return nil
	}
	pools, err := s.existingPools(cache)
	if err != nil {
		return err
	}
	retired := make(map[string]bool, 1)
	for _, entry := range pools {
		if retired[entry.dir] || entry.dir == job.ID {
			continue
		}
		outputDir := entry.outputDir
		oldInstances := entry.instances
		if !wireGuardPoolIdentityOverlap(instances, oldInstances) {
			continue
		}
		retired[entry.dir] = true
		oldJob, _ := s.resolveWireGuardClientsJob(entry.dir)
		if oldJob != nil {
			oldJob.Mu.Lock()
			oldStatus := oldJob.Status
			oldJob.Mu.Unlock()
			if oldStatus == "running" || oldStatus == "starting" || oldStatus == "stopping" {
				return fmt.Errorf("WireGuard identity conflict with active pool %s (status=%s); wait for it to finish or clean it explicitly", entry.dir, oldStatus)
			}
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] retiring duplicate WireGuard pool %s before creating the replacement", entry.dir))
		cleanup := cleanupWireGuardClientInstances(job, oldInstances)
		if cleanup.Failed > 0 {
			return fmt.Errorf("duplicate pool %s cleanup incomplete: %d/%d namespaces failed", entry.dir, cleanup.Failed, cleanup.Requested)
		}
		if removeErr := os.Remove(wireGuardPoolMetaPath(outputDir)); removeErr != nil && !os.IsNotExist(removeErr) {
			return fmt.Errorf("remove duplicate pool %s metadata: %w", entry.dir, removeErr)
		}
	}
	return nil
}

func cleanupWireGuardClientInstances(job *jobrunner.Job, instances []WireGuardClientInstance) wireGuardCleanupResult {
	result := wireGuardCleanupResult{}
	for i := len(instances) - 1; i >= 0; i-- {
		inst := instances[i]
		if strings.TrimSpace(inst.Namespace) == "" {
			result.Failed++
			result.Failures = append(result.Failures, "empty namespace in client record")
			continue
		}
		result.Requested++
		deleted, alreadyAbsent, err := deleteWireGuardNamespace(job, inst.Namespace)
		switch {
		case err != nil:
			result.Failed++
			if len(result.Failures) < 20 {
				result.Failures = append(result.Failures, err.Error())
			}
		case deleted:
			result.Deleted++
		case alreadyAbsent:
			result.AlreadyAbsent++
		}
	}
	return result
}

func resetWireGuardStreamingContextOutput(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("reset streaming context output: %w", err)
	}
	return nil
}

func deleteWireGuardNamespace(job *jobrunner.Job, namespace string) (deleted, alreadyAbsent bool, cleanupErr error) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return false, false, fmt.Errorf("namespace is empty")
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("cleanup namespace=%s", namespace))
	exists, err := wireGuardNamespaceExists(namespace)
	if err == nil && !exists {
		jobrunner.AppendJobLog(job, fmt.Sprintf("namespace %s already absent, cleanup skipped", namespace))
		deleteWireGuardUnderlay(job, namespace)
		if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
			return false, false, removeErr
		}
		return false, true, nil
	}
	if err := purgeWireGuardNamespace(job, namespace); err != nil {
		return false, false, err
	}
	return true, false, nil
}

// purgeWireGuardNamespace is the only destructive cleanup path for a client
// namespace. A plain ip netns delete is not enough: wireguard-go can keep a
// TUN fd open after the namespace name is unlinked, and failed pool attempts
// can leave extra WireGuard interfaces in the next incarnation of the same
// namespace. Remove every process and every WG link, then retry the namespace
// deletion until the name is really gone.
func purgeWireGuardNamespace(job *jobrunner.Job, namespace string) error {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return fmt.Errorf("namespace is empty")
	}
	stopWireGuardGoDaemons(job, namespace)
	var lastErr error
	for attempt := 0; attempt < 4; attempt++ {
		exists, err := wireGuardNamespaceExists(namespace)
		if err != nil {
			lastErr = err
		} else if !exists {
			deleteWireGuardUnderlay(job, namespace)
			if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
				return fmt.Errorf("namespace resolver %s: %w", namespace, removeErr)
			}
			return nil
		}

		killWireGuardNamespaceProcesses(job, namespace)
		links := make([]string, 0)
		seenLinks := make(map[string]struct{})
		if out, listErr := jobrunner.CommandOutput("ip", "netns", "exec", namespace, "wg", "show", "interfaces"); listErr == nil {
			links = append(links, strings.Fields(out)...)
		}
		// A wireguard-go daemon killed during an Agent restart may leave the
		// wgun* TUN link behind while `wg show` can no longer enumerate it.
		// Fall back to the kernel link list so `ip netns delete` is not blocked
		// by a NIC that no WireGuard control socket owns anymore.
		if out, listErr := jobrunner.CommandOutput("ip", "netns", "exec", namespace, "ip", "-o", "link", "show"); listErr == nil {
			links = append(links, wireGuardNamespaceLinkNames(out)...)
		}
		for _, iface := range links {
			iface = strings.TrimSpace(iface)
			if iface == "" || iface == "lo" {
				continue
			}
			if _, seen := seenLinks[iface]; seen {
				continue
			}
			seenLinks[iface] = struct{}{}
			_ = jobrunner.RunJobCommand(job, "ip", "netns", "exec", namespace, "ip", "link", "delete", iface)
		}
		killWireGuardNamespaceProcesses(job, namespace)
		if deleteErr := jobrunner.RunJobCommand(job, "ip", "netns", "delete", namespace); deleteErr == nil || isMissingWireGuardNamespaceError(deleteErr) {
			deleteWireGuardUnderlay(job, namespace)
			if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
				return fmt.Errorf("namespace resolver %s: %w", namespace, removeErr)
			}
			return nil
		} else {
			lastErr = deleteErr
		}
		if attempt < 3 {
			time.Sleep(time.Duration(attempt+1) * 250 * time.Millisecond)
		}
	}
	// A namespace whose bind mount was corrupted (Agent killed mid-setup, or a
	// leaked mount from an earlier incarnation) makes `ip netns delete` fail with
	// "seting the network namespace ... failed: Invalid argument" on every retry,
	// so the name can never be reclaimed and later pools collide with it. The
	// mount under /var/run/netns is the only thing left holding the name: detach
	// it lazily, delete again, and unlink the stub as the final step.
	if lastErr != nil && isCorruptWireGuardNamespaceError(lastErr) {
		if forceRemoveWireGuardNamespace(job, namespace) {
			deleteWireGuardUnderlay(job, namespace)
			if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
				return fmt.Errorf("namespace resolver %s: %w", namespace, removeErr)
			}
			jobrunner.AppendJobLog(job, fmt.Sprintf("cleanup namespace=%s recovered from corrupt mount", namespace))
			return nil
		}
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] cleanup namespace=%s failed after retries: %v", namespace, lastErr))
	return fmt.Errorf("namespace %s: %w", namespace, lastErr)
}

// isCorruptWireGuardNamespaceError reports the failures that retrying cannot
// fix: the namespace file is a broken mount, not a temporarily busy namespace.
func isCorruptWireGuardNamespaceError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "invalid argument") || strings.Contains(message, "bad file descriptor")
}

// forceRemoveWireGuardNamespace tears down a namespace whose bind mount is
// corrupt. `umount -l` detaches the mount even while something still holds it,
// after which `ip netns delete` can unlink the name; if that still fails the
// stub file is unlinked directly. Returns true only when the name is really gone.
func forceRemoveWireGuardNamespace(job *jobrunner.Job, namespace string) bool {
	path := filepath.Join("/var/run/netns", namespace)
	// Ignore the error: an already-detached mount is exactly what we want.
	if err := jobrunner.RunJobCommand(job, "umount", "-l", path); err != nil {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] lazy umount %s: %v", path, err))
	}
	if err := jobrunner.RunJobCommand(job, "ip", "netns", "delete", namespace); err == nil || isMissingWireGuardNamespaceError(err) {
		return true
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] unlink netns stub %s: %v", path, err))
	}
	exists, err := wireGuardNamespaceExists(namespace)
	return err == nil && !exists
}

func wireGuardNamespaceLinkNames(output string) []string {
	names := make([]string, 0)
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 2 {
			continue
		}
		name := strings.TrimSuffix(fields[1], ":")
		if at := strings.Index(name, "@"); at > 0 {
			name = name[:at]
		}
		if name != "" && name != "lo" {
			names = append(names, name)
		}
	}
	return names
}

func wireGuardNamespaceExists(namespace string) (bool, error) {
	out, err := jobrunner.CommandOutput("ip", "netns", "list")
	if err != nil {
		return false, err
	}
	return wireGuardNamespaceListed(out, namespace), nil
}

func wireGuardNamespaceListed(output, namespace string) bool {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return false
	}
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) > 0 && fields[0] == namespace {
			return true
		}
	}
	return false
}

func isMissingWireGuardNamespaceError(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "no such file or directory") || strings.Contains(text, "cannot remove namespace file") || strings.Contains(text, "no such process")
}

func wireGuardHealthWorkers(total int) int {
	workers := runtime.NumCPU() * 8
	if workers < 16 {
		workers = 16
	}
	if workers > 64 {
		workers = 64
	}
	if total < workers {
		workers = total
	}
	if workers < 1 {
		workers = 1
	}
	return workers
}

func collectWireGuardClientHealth(job *jobrunner.Job, instances []WireGuardClientInstance) []WireGuardClientHealth {
	out := make([]WireGuardClientHealth, len(instances))
	workers := wireGuardHealthWorkers(len(instances))
	if workers > 0 {
		indexes := make(chan int)
		var wg sync.WaitGroup
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for index := range indexes {
					out[index] = inspectWireGuardClientHealth(instances[index])
				}
			}()
		}
		for index := range instances {
			indexes <- index
		}
		close(indexes)
		wg.Wait()
	}
	if job != nil && len(out) > 0 {
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard client health checked: ready=%d total=%d", countReadyWireGuardClients(out), len(out)))
	}
	return out
}

func collectWireGuardReadyClientHealth(job *jobrunner.Job, instances []WireGuardClientInstance) []WireGuardClientHealth {
	health := collectWireGuardClientHealth(job, instances)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		pending := make([]WireGuardClientInstance, 0)
		indices := make([]int, 0)
		for index, item := range health {
			if !item.Ready {
				pending = append(pending, instances[index])
				indices = append(indices, index)
			}
		}
		if len(pending) == 0 || (job != nil && wireGuardJobStopped(job)) {
			break
		}
		time.Sleep(time.Second)
		for index, item := range collectWireGuardClientHealth(job, pending) {
			health[indices[index]] = item
		}
	}
	return health
}

func inspectWireGuardClientHealth(inst WireGuardClientInstance) WireGuardClientHealth {
	health := WireGuardClientHealth{
		Index:                 inst.Index,
		Namespace:             inst.Namespace,
		Interface:             inst.Interface,
		Username:              inst.Username,
		Address:               inst.Address,
		Endpoint:              inst.Endpoint,
		AllowedIPs:            inst.AllowedIPs,
		ExpectedPeerPublicKey: inst.PeerPublicKey,
		WeakNetwork:           inst.WeakNetwork,
		Warnings:              []string{},
	}
	if err := jobrunner.CommandOK("ip", "netns", "exec", inst.Namespace, "true"); err == nil {
		health.NamespaceExists = true
	} else {
		health.Error = err.Error()
		health.Warnings = append(health.Warnings, "namespace 不存在或不可进入")
		return finalizeWireGuardClientHealth(health)
	}
	if err := jobrunner.CommandOK("ip", "netns", "exec", inst.Namespace, "ip", "link", "show", "dev", inst.Interface); err == nil {
		health.InterfaceExists = true
	} else {
		health.Error = err.Error()
		health.Warnings = append(health.Warnings, "wg interface 不存在")
		return finalizeWireGuardClientHealth(health)
	}
	if out, err := jobrunner.CommandOutput("ip", "netns", "exec", inst.Namespace, "ip", "-o", "addr", "show", "dev", inst.Interface); err == nil {
		health.AddressConfigured = strings.Contains(out, inst.Address)
		if !health.AddressConfigured {
			health.Warnings = append(health.Warnings, "隧道地址未匹配")
		}
	} else {
		health.Warnings = append(health.Warnings, "读取接口地址失败: "+err.Error())
	}
	if routes, err := collectWireGuardInterfaceRoutes(inst); err == nil {
		health.RoutesConfigured = len(routes)
		health.ObservedRoutes = routes
		if health.RoutesConfigured == 0 {
			health.Warnings = append(health.Warnings, "未发现指向 wg interface 的路由")
		}
	} else {
		health.Warnings = append(health.Warnings, "读取路由失败: "+err.Error())
	}
	if out, err := jobrunner.CommandOutput("ip", "netns", "exec", inst.Namespace, "wg", "show", inst.Interface, "dump"); err == nil {
		applyWireGuardDumpHealth(&health, out, inst.PeerPublicKey)
	} else {
		health.Warnings = append(health.Warnings, "读取 wg peer 状态失败: "+err.Error())
	}
	return finalizeWireGuardClientHealth(health)
}

// collectWireGuardInterfaceRoutes reports the payload routes that point at the
// tunnel device. The two tables are alternatives, not a pipeline: kernel-mode
// clients carry their routes in the main table, userspace clients in table 200.
// A missing table is therefore NOT an error -- the kernel only materialises an
// FIB table once something writes to it, so `ip route show table 200` exits 2
// with "FIB table does not exist" on every kernel-mode host. Treating that as
// a hard error returned zero routes and marked a perfectly healthy, handshaked
// client as not-ready, which under-reported online users on exactly the hosts
// that use the kernel data path.
func collectWireGuardInterfaceRoutes(inst WireGuardClientInstance) ([]string, error) {
	routes := make([]string, 0)
	mainRoutes, mainErr := jobrunner.CommandOutput("ip", "netns", "exec", inst.Namespace, "ip", "route", "show", "dev", inst.Interface)
	if mainErr == nil {
		routes = append(routes, splitNonEmptyLines(mainRoutes)...)
	}
	userspaceRoutes, userspaceErr := jobrunner.CommandOutput(
		"ip", "netns", "exec", inst.Namespace, "ip", "route", "show",
		"table", wireGuardUserspaceTunnelRouteTable, "dev", inst.Interface,
	)
	if userspaceErr == nil {
		for _, route := range splitNonEmptyLines(userspaceRoutes) {
			routes = append(routes, fmt.Sprintf("table %s: %s", wireGuardUserspaceTunnelRouteTable, route))
		}
	}
	// Only surface an error when neither table could be read at all.
	if mainErr != nil && userspaceErr != nil {
		return nil, mainErr
	}
	return routes, nil
}

func wireGuardHealthRouteLines(mainRoutes, userspaceRoutes string) []string {
	routes := splitNonEmptyLines(mainRoutes)
	if len(routes) > 0 {
		return routes
	}
	for _, route := range splitNonEmptyLines(userspaceRoutes) {
		routes = append(routes, fmt.Sprintf("table %s: %s", wireGuardUserspaceTunnelRouteTable, route))
	}
	return routes
}

func finalizeWireGuardClientHealth(health WireGuardClientHealth) WireGuardClientHealth {
	health.Ready = health.NamespaceExists && health.InterfaceExists && health.AddressConfigured && health.RoutesConfigured > 0 && health.PeerConfigured && health.LatestHandshakeUnix > 0 && health.LatestHandshakeAgeSec <= 180
	if !health.PeerConfigured {
		if len(health.ObservedPeerPublicKeys) > 0 {
			health.Warnings = append(health.Warnings, fmt.Sprintf("peer 未匹配: expected=%s observed=%s", shortPeerKey(health.ExpectedPeerPublicKey), strings.Join(shortPeerKeys(health.ObservedPeerPublicKeys), ",")))
		} else {
			health.Warnings = append(health.Warnings, "peer 未配置")
		}
	}
	if health.LatestHandshakeUnix == 0 {
		health.Warnings = append(health.Warnings, "尚未发生 WireGuard handshake，首次业务流量或 keepalive 后再观察")
	} else if health.LatestHandshakeAgeSec > 180 {
		health.Warnings = append(health.Warnings, "WireGuard handshake 超过 180 秒未更新，隧道当前未就绪")
	}
	if len(health.Warnings) == 0 {
		health.Warnings = nil
	}
	return health
}

func applyWireGuardDumpHealth(health *WireGuardClientHealth, dump string, peerPublicKey string) {
	lines := strings.Split(strings.TrimSpace(dump), "\n")
	now := time.Now().Unix()
	expectedPeer := strings.TrimSpace(peerPublicKey)
	for _, line := range lines {
		fields := strings.Split(strings.TrimSpace(line), "\t")
		peer, endpoint, handshake, rx, tx, keepalive, ok := parseWireGuardDumpPeer(fields, health.Interface)
		if !ok {
			continue
		}
		if peer != "" {
			health.ObservedPeerPublicKeys = appendUniqueString(health.ObservedPeerPublicKeys, peer)
		}
		if expectedPeer != "" && peer != expectedPeer {
			continue
		}
		health.PeerConfigured = true
		if endpoint != "" && endpoint != "(none)" {
			health.Endpoint = endpoint
		}
		health.LatestHandshakeUnix = parseInt64Default(handshake, 0)
		if health.LatestHandshakeUnix > 0 && now >= health.LatestHandshakeUnix {
			health.LatestHandshakeAgeSec = now - health.LatestHandshakeUnix
		}
		health.TransferRxBytes = parseInt64Default(rx, 0)
		health.TransferTxBytes = parseInt64Default(tx, 0)
		health.PersistentKeepaliveSec = int(parseInt64Default(keepalive, 0))
		return
	}
}

func parseWireGuardDumpPeer(fields []string, iface string) (peer, endpoint, handshake, rx, tx, keepalive string, ok bool) {
	for i := range fields {
		fields[i] = strings.TrimSpace(fields[i])
	}
	if len(fields) >= 9 {
		if fields[0] != iface || fields[1] == "private-key" {
			return "", "", "", "", "", "", false
		}
		return fields[1], fields[3], fields[5], fields[6], fields[7], fields[8], true
	}
	if len(fields) >= 8 {
		if fields[0] == "private-key" {
			return "", "", "", "", "", "", false
		}
		return fields[0], fields[2], fields[4], fields[5], fields[6], fields[7], true
	}
	return "", "", "", "", "", "", false
}

func appendUniqueString(items []string, value string) []string {
	for _, item := range items {
		if item == value {
			return items
		}
	}
	return append(items, value)
}

func shortPeerKeys(keys []string) []string {
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		out = append(out, shortPeerKey(key))
	}
	return out
}

func shortPeerKey(key string) string {
	key = strings.TrimSpace(key)
	if len(key) <= 12 {
		return key
	}
	return key[:8] + "..." + key[len(key)-4:]
}

func countReadyWireGuardClients(items []WireGuardClientHealth) int {
	count := 0
	for _, item := range items {
		if item.Ready {
			count++
		}
	}
	return count
}

type wireGuardTokenContext struct {
	Username string
	Token    string
	Host     string
	Port     string
	Data     map[string]string
}

type wireGuardTokenClientKeepaliveStats struct {
	Attempts   int64
	Succeeded  int64
	Failed     int64
	Recoveries int64
	LastAt     time.Time
	LastError  string
	Terminal   bool
}

// wireGuardTokenKeepaliveStats reports aggregate capacity information as well
// as per-namespace counters. Token values are deliberately never persisted.
// The snapshot exposes a derived phase that distinguishes creation-time
// refresh (creating) from steady-state refresh (steady) so the UI never
// mixes the two counters or gets stuck in "creating" after every client
// has come online.
type wireGuardTokenKeepaliveStats struct {
	Workers   int
	Clients   int
	Interval  time.Duration
	StartedAt time.Time
	Attempts  int64
	Succeeded int64
	Failed    int64
	// Recoveries counts sessions that refreshToken reported as expired and
	// that a credential-driven re-login rebuilt. Without it the UI cannot
	// tell "the pool silently lost its sessions" from "it healed itself".
	Recoveries   int64
	LagMillis    int64
	LagMaxMillis int64
	mu           sync.RWMutex
	byNS         map[string]*wireGuardTokenClientKeepaliveStats
	byIndex      map[int]*wireGuardTokenRefreshTask
}

func wireGuardTokenKeepaliveWorkers(clientCount int) int {
	if clientCount <= 0 {
		return 0
	}
	// One worker per 200 clients keeps a 20-second refresh cadence practical,
	// while the cap prevents a large client pool from exhausting Agent threads.
	return minInt(64, maxInt(8, (clientCount+199)/200))
}

// currentPhase derives the lifecycle phase from whether every registered
// refresh task has been activated. Deferred keepalives start as "creating" and
// flip each task to active as its client finishes coming online; deriving the
// phase instead of storing it means the UI can never be stuck showing
// "创建期已结束，等待稳态保活启动" after every client is actually live.
func (s *wireGuardTokenKeepaliveStats) currentPhase() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, task := range s.byIndex {
		if task != nil && !task.active.Load() {
			return "creating"
		}
	}
	return "steady"
}

func (s *wireGuardTokenKeepaliveStats) snapshot() map[string]any {
	byNamespace := make(map[string]any, len(s.byNS))
	s.mu.RLock()
	for namespace, item := range s.byNS {
		byNamespace[namespace] = map[string]any{
			"attempts":   item.Attempts,
			"succeeded":  item.Succeeded,
			"failed":     item.Failed,
			"recovered":  item.Recoveries,
			"last_at":    item.LastAt,
			"last_error": item.LastError,
			"terminal":   item.Terminal,
		}
	}
	s.mu.RUnlock()
	attempts := atomic.LoadInt64(&s.Attempts)
	lagTotal := atomic.LoadInt64(&s.LagMillis)
	lagAverage := float64(0)
	if attempts > 0 {
		lagAverage = float64(lagTotal) / float64(attempts)
	}
	return map[string]any{
		"clients":               s.Clients,
		"workers":               s.Workers,
		"interval_sec":          int(s.Interval.Seconds()),
		"started_at":            s.StartedAt,
		"phase":                 s.currentPhase(),
		"attempts":              attempts,
		"succeeded":             atomic.LoadInt64(&s.Succeeded),
		"failed":                atomic.LoadInt64(&s.Failed),
		"recovered":             atomic.LoadInt64(&s.Recoveries),
		"schedule_lag_ms":       lagAverage,
		"schedule_lag_avg_ms":   lagAverage,
		"schedule_lag_max_ms":   atomic.LoadInt64(&s.LagMaxMillis),
		"schedule_lag_total_ms": lagTotal,
		"by_namespace":          byNamespace,
	}
}

func (s *wireGuardTokenKeepaliveStats) record(namespace string, completed time.Time, err error, recovered bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	item := s.byNS[namespace]
	if item == nil {
		item = &wireGuardTokenClientKeepaliveStats{}
		s.byNS[namespace] = item
	}
	item.Attempts++
	item.LastAt = completed
	item.LastError = ""
	if recovered {
		item.Recoveries++
	}
	if err != nil {
		item.Failed++
		item.LastError = err.Error()
		return
	}
	item.Succeeded++
}

type wireGuardTokenRefreshTask struct {
	index    int
	instance WireGuardClientInstance
	context  wireGuardTokenContext
	nextDue  time.Time
	queued   bool
	terminal bool
	active   atomic.Bool
}

type wireGuardTokenRefreshResult struct {
	task      *wireGuardTokenRefreshTask
	completed time.Time
	lag       time.Duration
	err       error
	// recovered marks a round where refreshToken reported the session as
	// expired and a credential-driven re-login rebuilt it.
	recovered bool
}

// startWireGuardTokenKeepalive uses a bounded namespace worker pool. Each task
// is rescheduled only after its previous request finishes, preventing duplicate
// refresh requests for a slow namespace and avoiding one goroutine per client.
func (s *wireGuardTokenKeepaliveStats) activate(index int) {
	if s == nil {
		return
	}
	s.mu.RLock()
	task := s.byIndex[index]
	s.mu.RUnlock()
	if task == nil {
		return
	}
	s.activateTask(task)
}

func (s *wireGuardTokenKeepaliveStats) activateByNamespace(namespace string) bool {
	if s == nil || strings.TrimSpace(namespace) == "" {
		return false
	}
	var target *wireGuardTokenRefreshTask
	s.mu.RLock()
	for _, task := range s.byIndex {
		if task != nil && task.instance.Namespace == namespace {
			target = task
			break
		}
	}
	s.mu.RUnlock()
	if target == nil {
		return false
	}
	s.activateTask(target)
	return true
}

func (s *wireGuardTokenKeepaliveStats) activateTask(task *wireGuardTokenRefreshTask) {
	if task == nil {
		return
	}
	if task.active.CompareAndSwap(false, true) {
		task.nextDue = time.Now()
	}
}

func (s *wireGuardTokenKeepaliveStats) hasTask(index int, namespace string) bool {
	if s == nil {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if task := s.byIndex[index]; task != nil && (namespace == "" || task.instance.Namespace == namespace) {
		return true
	}
	for _, task := range s.byIndex {
		if task != nil && namespace != "" && task.instance.Namespace == namespace {
			return true
		}
	}
	return false
}

// restartStreamingKeepalive rebuilds the deferred keepalive snapshot from all
// contexts produced so far, preserving already-activated tasks. It returns the
// (possibly new) stop channel, wait group and stats so late-created clients
// join token refresh during creation instead of waiting for steady state.
func restartStreamingKeepalive(job *jobrunner.Job, req WireGuardClientsStartRequest, contextOut, outputDir string, created []WireGuardClientInstance, stop chan struct{}, wg *sync.WaitGroup, old *wireGuardTokenKeepaliveStats) (chan struct{}, *wireGuardTokenKeepaliveStats) {
	rawContexts, err := loadWireGuardClientRawContexts(contextOut)
	if err != nil || len(rawContexts) == 0 {
		return stop, old
	}
	byNS := make(map[string]json.RawMessage, len(rawContexts))
	order := make([]string, 0, len(rawContexts))
	for _, raw := range rawContexts {
		var c WireGuardClientContext
		if json.Unmarshal(raw, &c) != nil {
			continue
		}
		mergeWireGuardContextAliases(raw, &c)
		ns := ""
		for _, inst := range created {
			if inst.Username == c.Username && (c.DevID == "" || inst.DevID == c.DevID) {
				ns = inst.Namespace
				break
			}
		}
		if ns == "" {
			continue
		}
		if _, ok := byNS[ns]; !ok {
			order = append(order, ns)
		}
		byNS[ns] = raw
	}
	orderedRaw := make([]json.RawMessage, 0, len(order))
	orderedInst := make([]WireGuardClientInstance, 0, len(order))
	for _, ns := range order {
		for _, inst := range created {
			if inst.Namespace == ns {
				orderedRaw = append(orderedRaw, byNS[ns])
				orderedInst = append(orderedInst, inst)
				break
			}
		}
	}
	if len(orderedRaw) == 0 {
		return stop, old
	}
	if stop != nil {
		close(stop)
		wg.Wait()
	}
	freshStop := make(chan struct{})
	fresh := startWireGuardTokenKeepaliveDeferred(job, orderedInst, orderedRaw, req.TokenRefreshSec, req.InsecureTLS || req.ControlInsecureTLS, true, freshStop, wg, nil)
	if fresh == nil {
		return freshStop, old
	}
	// Preserve activation state so already-refreshing clients are not reset.
	if old != nil {
		old.mu.RLock()
		for _, task := range old.byIndex {
			if task != nil && task.active.Load() && !task.terminal {
				fresh.activateByNamespace(task.instance.Namespace)
			}
		}
		old.mu.RUnlock()
	}
	for _, inst := range created {
		fresh.activateByNamespace(inst.Namespace)
	}
	writeJSONFile(filepath.Join(outputDir, "token_keepalive_runtime.json"), fresh.snapshot())
	return freshStop, fresh
}

func startWireGuardTokenKeepalive(job *jobrunner.Job, instances []WireGuardClientInstance, contexts []json.RawMessage, intervalSec int, insecureTLS bool, stop <-chan struct{}, wg *sync.WaitGroup, onTokenUpdate func(index int, token string)) *wireGuardTokenKeepaliveStats {
	return startWireGuardTokenKeepaliveDeferred(job, instances, contexts, intervalSec, insecureTLS, false, stop, wg, onTokenUpdate)
}

func startWireGuardTokenKeepaliveDeferred(job *jobrunner.Job, instances []WireGuardClientInstance, contexts []json.RawMessage, intervalSec int, insecureTLS bool, deferred bool, stop <-chan struct{}, wg *sync.WaitGroup, onTokenUpdate func(index int, token string)) *wireGuardTokenKeepaliveStats {
	interval := time.Duration(intervalSec) * time.Second
	if interval <= 0 {
		return nil
	}
	tasks := make([]*wireGuardTokenRefreshTask, 0, minInt(len(instances), len(contexts)))
	for i, inst := range instances {
		if i >= len(contexts) {
			break
		}
		ctx, err := parseWireGuardTokenContext(contexts[i])
		if err != nil {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s token keepalive disabled: %v", inst.Namespace, err))
			continue
		}
		tasks = append(tasks, &wireGuardTokenRefreshTask{index: inst.Index, instance: inst, context: ctx})
	}
	if len(tasks) == 0 {
		return nil
	}
	stats := &wireGuardTokenKeepaliveStats{Workers: wireGuardTokenKeepaliveWorkers(len(tasks)), Clients: len(tasks), Interval: interval, StartedAt: time.Now(), byNS: make(map[string]*wireGuardTokenClientKeepaliveStats, len(tasks)), byIndex: make(map[int]*wireGuardTokenRefreshTask, len(tasks))}
	for _, task := range tasks {
		stats.byNS[task.instance.Namespace] = &wireGuardTokenClientKeepaliveStats{}
		stats.byIndex[task.instance.Index] = task
	}
	for i, task := range tasks {
		if deferred {
			continue
		}
		task.active.Store(true)
		// Spread the first round across the refresh interval instead of creating
		// a synchronized request burst when a pool becomes active.
		task.nextDue = stats.StartedAt.Add(time.Duration(i) * interval / time.Duration(len(tasks)))
	}
	work := make(chan *wireGuardTokenRefreshTask, stats.Workers*2)
	results := make(chan wireGuardTokenRefreshResult, stats.Workers*2)
	for i := 0; i < stats.Workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				case task := <-work:
					if task == nil {
						return
					}
					started := time.Now()
					nextToken, err := refreshWireGuardTokenInNamespaceFn(task.instance.Namespace, task.context, insecureTLS)
					recovered := false
					if err != nil && isExpiredTokenRefreshError(err) {
						// The controller dropped the session outright, so
						// refreshToken cannot revive it. Rebuild one from the
						// credentials the context CSV carries before giving up
						// on this namespace.
						if freshToken, loginErr := wireGuardLoginInNamespaceFn(task.instance.Namespace, task.context, insecureTLS); loginErr == nil && freshToken != "" {
							nextToken, err, recovered = freshToken, nil, true
						} else if loginErr != nil {
							err = fmt.Errorf("%w; re-login failed: %v", err, loginErr)
						} else {
							err = fmt.Errorf("%w; re-login returned no token", err)
						}
					}
					if err == nil && nextToken != "" {
						task.context.Token = nextToken
						task.context.Data["token"] = nextToken
						if onTokenUpdate != nil {
							onTokenUpdate(task.index, nextToken)
						}
					}
					result := wireGuardTokenRefreshResult{task: task, completed: time.Now(), lag: started.Sub(task.nextDue), err: err, recovered: recovered}
					select {
					case <-stop:
						return
					case results <- result:
					}
				}
			}
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		ticker := time.NewTicker(200 * time.Millisecond)
		defer ticker.Stop()
		lastSnapshot := time.Now()
		for {
			now := time.Now()
			for {
				select {
				case result := <-results:
					result.task.queued = false
					result.task.nextDue = result.completed.Add(interval)
					atomic.AddInt64(&stats.Attempts, 1)
					stats.record(result.task.instance.Namespace, result.completed, result.err, result.recovered)
					if result.recovered {
						atomic.AddInt64(&stats.Recoveries, 1)
						jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s login expired; re-login restored a fresh token", result.task.instance.Namespace))
					}
					if result.err != nil {
						atomic.AddInt64(&stats.Failed, 1)
						jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken failed: %v", result.task.instance.Namespace, result.err))
						if isExpiredTokenRefreshError(result.err) {
							result.task.terminal = true
							stats.mu.Lock()
							if item := stats.byNS[result.task.instance.Namespace]; item != nil {
								item.Terminal = true
							}
							stats.mu.Unlock()
							jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken stopped: login session expired; regenerate user_contexts.jsonl", result.task.instance.Namespace))
						}
					} else {
						atomic.AddInt64(&stats.Succeeded, 1)
					}
					if result.lag > 0 {
						lagMillis := result.lag.Milliseconds()
						atomic.AddInt64(&stats.LagMillis, lagMillis)
						updateNamespaceBusinessMax(&stats.LagMaxMillis, lagMillis)
					}
				default:
					goto drained
				}
			}
		drained:
			for _, task := range tasks {
				if !task.active.Load() || task.terminal || task.queued || now.Before(task.nextDue) {
					continue
				}
				select {
				case work <- task:
					task.queued = true
				default:
					// Preserve the due time so the scheduler records queue delay
					// instead of silently dropping a refresh cycle.
				}
			}
			if now.Sub(lastSnapshot) >= 5*time.Second {
				writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), stats.snapshot())
				lastSnapshot = now
			}
			select {
			case <-stop:
				writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), stats.snapshot())
				return
			case <-ticker.C:
			}
		}
	}()
	return stats
}

func parseWireGuardTokenContext(raw json.RawMessage) (wireGuardTokenContext, error) {
	var record map[string]any
	if err := json.Unmarshal(raw, &record); err != nil {
		return wireGuardTokenContext{}, err
	}
	data := map[string]string{}
	mergeContextMap(data, record["csv"])
	mergeContextMap(data, record["control"])
	mergeContextMap(data, record["business"])
	mergeContextMap(data, record["wireguard"])
	mergeContextMap(data, record)
	username := firstNonEmptyString(stringFromAny(record["user"]), data["username"], data["userId"], data["user_id"])
	token := firstNonEmptyString(data["token"], data["access_token"], data["accessToken"])
	controller := firstNonEmptyString(data["ipController"], data["controller"], data["controller_addr"])
	if controller == "" {
		controller = joinHostPort(firstNonEmptyString(data["NginxIP"], data["nginxIP"], data["IP"], data["host"]), firstNonEmptyString(data["acePort"], data["ControllerPort"], data["port"]))
	}
	host, port := splitHostPortDefault(controller, data["IP"], data["host"], data["ControllerPort"], data["port"])
	if username == "" {
		return wireGuardTokenContext{}, errors.New("username missing")
	}
	if token == "" {
		return wireGuardTokenContext{}, errors.New("token missing")
	}
	if host == "" || port == "" {
		return wireGuardTokenContext{}, errors.New("controller host/port missing")
	}
	return wireGuardTokenContext{Username: username, Token: token, Host: host, Port: port, Data: data}, nil
}

func joinHostPort(host, port string) string {
	host = strings.TrimSpace(host)
	port = strings.TrimSpace(port)
	if host == "" || port == "" {
		return ""
	}
	return net.JoinHostPort(host, port)
}

func mergeContextMap(out map[string]string, raw any) {
	m, ok := raw.(map[string]any)
	if !ok {
		return
	}
	for key, value := range m {
		if text := stringFromAny(value); text != "" {
			out[key] = text
		}
	}
}

func splitHostPortDefault(controller, host1, host2, port1, port2 string) (string, string) {
	controller = strings.TrimSpace(controller)
	if controller != "" {
		if host, port, err := net.SplitHostPort(controller); err == nil {
			return strings.Trim(host, "[]"), port
		}
		if strings.Contains(controller, ":") {
			parts := strings.Split(controller, ":")
			if len(parts) >= 2 {
				return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[len(parts)-1])
			}
		}
	}
	return firstNonEmptyString(host1, host2), firstNonEmptyString(port1, port2)
}

func refreshWireGuardTokenInNamespace(namespace string, ctx wireGuardTokenContext, insecureTLS bool) (string, error) {
	url := fmt.Sprintf("https://%s:%s/controller/authn/refreshToken", ctx.Host, ctx.Port)
	body := map[string]any{
		"riskData": buildWireGuardRefreshRiskData(ctx),
		"extData":  map[string]any{"token": ctx.Token},
	}
	b, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	// refreshToken belongs to the controller plane and must use HTTP/3 over the
	// client's namespace. Business scenario requests deliberately use HTTP/1.1/2.
	out, status, _, err := namespaceQUICDo(namespace, http.MethodPost, url, map[string]string{"Content-Type": "application/json"}, b, insecureTLS, 10*time.Second)
	if err != nil {
		return "", err
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return "", fmt.Errorf("HTTP %d: %s", status, strings.TrimSpace(string(out)))
	}
	return parseWireGuardRefreshTokenResponse(out)
}

func parseWireGuardRefreshTokenResponse(out []byte) (string, error) {
	var response any
	if err := json.Unmarshal(out, &response); err != nil {
		return "", fmt.Errorf("invalid refreshToken response: %w; body=%s", err, strings.TrimSpace(string(out)))
	}
	successWithoutReplacement := false
	if envelope, ok := response.(map[string]any); ok {
		if code := strings.TrimSpace(stringFromAny(envelope["code"])); code != "" && code != "0" {
			return "", fmt.Errorf("business code=%s msg=%s", code, stringFromAny(envelope["msg"]))
		} else if code == "0" {
			// The controller's refreshToken endpoint extends the server-side
			// session and commonly returns only {"code":"0"}. A replacement
			// token is optional; callers keep the current token when it is absent.
			successWithoutReplacement = true
		}
	}
	if token := wireGuardRefreshToken(response); token != "" {
		return token, nil
	}
	if successWithoutReplacement {
		return "", nil
	}
	return "", errors.New("refreshToken response did not contain a token")
}

func wireGuardRefreshToken(response any) string {
	envelope, ok := response.(map[string]any)
	if !ok {
		token, _ := response.(string)
		return strings.TrimSpace(token)
	}
	for _, candidate := range []any{
		envelope,
		envelope["data"],
		mapFromAny(envelope["data"])["content"],
		envelope["result"],
	} {
		if token := refreshTokenValue(candidate); token != "" {
			return token
		}
	}
	return ""
}

func refreshTokenValue(raw any) string {
	if token, ok := raw.(string); ok {
		return strings.TrimSpace(token)
	}
	values, ok := raw.(map[string]any)
	if !ok {
		return ""
	}
	for _, key := range []string{"token", "access_token", "accessToken"} {
		if token, ok := values[key].(string); ok && strings.TrimSpace(token) != "" {
			return strings.TrimSpace(token)
		}
	}
	return ""
}

// wireGuardLoginRequestFn is the transport the credential-driven re-login
// uses. It is a variable so tests can drive the auth chain without a Linux
// network namespace (namespaceQUICDo is Linux-only).
var wireGuardLoginRequestFn = func(namespace, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, error) {
	out, status, _, err := namespaceQUICDo(namespace, method, target, headers, body, insecureTLS, timeout)
	return out, status, err
}

// wireGuardLoginInNamespace rebuilds a session the controller already dropped.
// refreshToken only extends a live session (see refreshWireGuardTokenInNamespace),
// so an expired login cannot be revived that way -- the authInfo -> mfa -> login
// chain the control loader runs (builtinStep in cmd/quic-loader) is the only
// path back to a usable token. The context CSV carries the credential, so the
// keepalive can heal itself instead of abandoning the namespace.
func wireGuardLoginInNamespace(namespace string, ctx wireGuardTokenContext, insecureTLS bool) (string, error) {
	if ctx.Host == "" || ctx.Port == "" {
		return "", errors.New("controller host/port missing")
	}
	credential := strings.TrimSpace(ctx.Data["code"])
	if credential == "" {
		return "", errors.New("context csv carries no credential (code); cannot re-login")
	}
	authType := firstNonEmptyString(ctx.Data["authType"], "PASSWORD")
	riskData := buildWireGuardRefreshRiskData(ctx)
	sessionID := ctx.Data["sessionId"]
	post := func(path string, body map[string]any) ([]byte, error) {
		payload, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		target := fmt.Sprintf("https://%s:%s%s", ctx.Host, ctx.Port, path)
		out, status, err := wireGuardLoginRequestFn(namespace, http.MethodPost, target, map[string]string{"Content-Type": "application/json"}, payload, insecureTLS, 10*time.Second)
		if err != nil {
			return nil, err
		}
		if status < http.StatusOK || status >= http.StatusMultipleChoices {
			return nil, fmt.Errorf("HTTP %d: %s", status, strings.TrimSpace(string(out)))
		}
		return out, nil
	}
	if _, err := post("/controller/authn/authInfo", map[string]any{
		"riskData": riskData,
		"extData":  map[string]any{"sessionId": sessionID},
	}); err != nil {
		return "", fmt.Errorf("authInfo: %w", err)
	}
	mfaOut, err := post("/controller/authn/mfa", map[string]any{
		"riskData": riskData,
		"extData": map[string]any{
			"authType":  authType,
			"sessionId": sessionID,
			"token":     "",
			"principal": ctx.Username,
		},
	})
	if err != nil {
		return "", fmt.Errorf("mfa: %w", err)
	}
	preTicket := wireGuardEnvelopeString(mfaOut, "preTicket")
	if preTicket == "" {
		return "", fmt.Errorf("mfa response did not contain a preTicket; body=%s", strings.TrimSpace(string(mfaOut)))
	}
	loginOut, err := post("/controller/authn/login", map[string]any{
		"riskData": riskData,
		"extData": map[string]any{
			"token":        "",
			"isSecondAuth": wireGuardIsSecondAuth(ctx),
			"authn": map[string]any{
				"authType":    authType,
				"preTicket":   preTicket,
				"credentials": map[string]any{"code": credential},
			},
			"devInfoExt": map[string]any{
				"cpuArchitecture": firstNonEmptyString(ctx.Data["cpuArchitecture"], ctx.Data["architecture"]),
				"brandName":       firstNonEmptyString(ctx.Data["brandName"], ctx.Data["brand"]),
				"brandModel":      ctx.Data["brandModel"],
			},
		},
	})
	if err != nil {
		return "", fmt.Errorf("login: %w", err)
	}
	return parseWireGuardLoginResponse(loginOut)
}

// parseWireGuardLoginResponse keeps the same envelope contract as the refresh
// parser so a business failure (including another 登录过期) stays recognisable
// to isExpiredTokenRefreshError.
func parseWireGuardLoginResponse(out []byte) (string, error) {
	var response any
	if err := json.Unmarshal(out, &response); err != nil {
		return "", fmt.Errorf("invalid login response: %w; body=%s", err, strings.TrimSpace(string(out)))
	}
	if envelope, ok := response.(map[string]any); ok {
		if code := strings.TrimSpace(stringFromAny(envelope["code"])); code != "" && code != "0" {
			return "", fmt.Errorf("business code=%s msg=%s", code, stringFromAny(envelope["msg"]))
		}
	}
	if token := wireGuardRefreshToken(response); token != "" {
		return token, nil
	}
	return "", errors.New("login response did not contain a token")
}

// wireGuardEnvelopeString reads a scalar field from the usual controller
// envelope shapes (root, data, data.content, result).
func wireGuardEnvelopeString(out []byte, key string) string {
	var response any
	if err := json.Unmarshal(out, &response); err != nil {
		return ""
	}
	envelope, ok := response.(map[string]any)
	if !ok {
		return ""
	}
	if code := strings.TrimSpace(stringFromAny(envelope["code"])); code != "" && code != "0" {
		return ""
	}
	for _, candidate := range []any{
		envelope,
		envelope["data"],
		mapFromAny(envelope["data"])["content"],
		envelope["result"],
	} {
		if value := strings.TrimSpace(stringFromAny(mapFromAny(candidate)[key])); value != "" {
			return value
		}
	}
	return ""
}

// wireGuardIsSecondAuth mirrors User.IsSecondAuthValue in cmd/quic-loader so
// the recovery login sends the same isSecondAuth shape the control loader does.
func wireGuardIsSecondAuth(ctx wireGuardTokenContext) any {
	raw := strings.TrimSpace(ctx.Data["isSecondAuth"])
	if i, err := strconv.Atoi(raw); err == nil {
		return i
	}
	switch strings.ToLower(raw) {
	case "true":
		return true
	case "false":
		return false
	}
	return false
}

var refreshWireGuardTokenInNamespaceFn = refreshWireGuardTokenInNamespace

// wireGuardLoginInNamespaceFn is swapped by tests, mirroring
// refreshWireGuardTokenInNamespaceFn above.
var wireGuardLoginInNamespaceFn = wireGuardLoginInNamespace

func isExpiredTokenRefreshError(err error) bool {
	if err == nil {
		return false
	}
	detail := strings.ToLower(err.Error())
	return strings.Contains(detail, "1121b3044-1112b0103") ||
		strings.Contains(detail, "登录过期") ||
		strings.Contains(detail, "token expired") ||
		strings.Contains(detail, "login expired")
}

func buildWireGuardRefreshRiskData(ctx wireGuardTokenContext) map[string]any {
	return map[string]any{
		"ipPrivate":    firstNonEmptyString(ctx.Data["ipPrivate"], "10.3.56.157"),
		"ipController": ctx.Host + ":" + ctx.Port,
		"ipPublic":     firstNonEmptyString(ctx.Data["ipPublic"], "52.60.74.73"),
		"userId":       ctx.Username,
		"agentVersion": firstNonEmptyString(ctx.Data["agentVersion"], "V6.1.5_6"),
		"devId":        firstNonEmptyString(ctx.Data["devId"], ctx.Data["devID"], "3o634cS0585sosA43i49nT49J3j776X7"),
		"devInfo": map[string]any{
			"osVersion": firstNonEmptyString(ctx.Data["osVersion"], "Kylinv10"),
			"osName":    firstNonEmptyString(ctx.Data["osName"], "Kylin"),
			"os":        firstNonEmptyString(ctx.Data["os"], "linux"),
			"devType":   firstNonEmptyString(ctx.Data["devType"], "3"),
			"devName":   firstNonEmptyString(ctx.Data["devName"], "CRIME"),
			"brand":     firstNonEmptyString(ctx.Data["brand"], "Kylinv10"),
			"isRoot":    firstNonEmptyString(ctx.Data["isRoot"], "0"),
			"mac":       firstNonEmptyString(ctx.Data["mac"], "72:9e:bc:cb:50:15"),
		},
	}
}

func findStringDeep(raw any, keys ...string) string {
	switch v := raw.(type) {
	case map[string]any:
		for _, key := range keys {
			if text := stringFromAny(v[key]); text != "" {
				return text
			}
		}
		for _, value := range v {
			if text := findStringDeep(value, keys...); text != "" {
				return text
			}
		}
	case []any:
		for _, item := range v {
			if text := findStringDeep(item, keys...); text != "" {
				return text
			}
		}
	}
	return ""
}

func (s *Server) runWireGuardClientsBusinessJob(job *jobrunner.Job, scenarioPath string, instances []WireGuardClientInstance, contexts []json.RawMessage, req WireGuardClientsBusinessStartRequest) {
	started := time.Now()
	businessReq := req.BusinessStartRequest
	interval := businessReq.PullIntervalSec
	if interval <= 0 {
		interval = 5
	}
	keepaliveStop := make(chan struct{})
	var keepaliveWG sync.WaitGroup
	var keepaliveStats *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		keepaliveStats = startWireGuardTokenKeepalive(job, instances, contexts, req.TokenRefreshSec, businessReq.InsecureTLS || req.ControlInsecureTLS, keepaliveStop, &keepaliveWG, nil)
		if keepaliveStats != nil {
			jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard token keepalive enabled interval=%ds clients=%d workers=%d", req.TokenRefreshSec, keepaliveStats.Clients, keepaliveStats.Workers))
		}
	}
	// Stop monitor: watches for external stop signal and kills child business-loader processes.
	// Without this, wg.Wait() blocks until all business-loader processes finish naturally,
	// making the job unresponsive to stop requests.
	go func() {
		for {
			select {
			case <-keepaliveStop:
				return
			default:
			}
			if mixedJobStopping(job) {
				job.Mu.Lock()
				children := append([]*exec.Cmd(nil), job.Children...)
				job.Mu.Unlock()
				for _, cmd := range children {
					if cmd != nil && cmd.Process != nil {
						jobrunner.AppendJobLog(job, fmt.Sprintf("[stop] killing business-loader pid=%d", cmd.Process.Pid))
						_ = cmd.Process.Kill()
					}
				}
				return
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()
	type result struct {
		Index     int
		Namespace string
		User      string
		OutputDir string
		ExitCode  int
		Error     string
		Summary   map[string]any
	}
	results := make([]result, len(instances))
	var wg sync.WaitGroup
	var activeClients int64
	var completedClients int64
	capacityRun := req.CapacityMode != "" || strings.EqualFold(businessReq.ConnectionMode, "hold_open")
	workers := wireGuardBusinessWorkers(len(instances), req.ClientParallelism)
	if capacityRun {
		// Capacity evidence requires all namespaces to share the observation
		// window; batching would understate the observed peak.
		workers = len(instances)
	}
	plannedDurationSec := wireGuardBusinessPlannedDurationSec(businessReq.Duration, len(instances), workers)
	if capacityRun {
		duration, _ := time.ParseDuration(businessReq.Duration)
		plannedDurationSec = maxInt(1, int(duration.Seconds()))
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard namespace capacity run scheduled clients=%d workers=%d connections_per_client=%d", len(instances), workers, maxInt(1, req.ConnectionsPerClient)))
	} else {
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard namespace business scheduled clients=%d workers=%d; full coverage runs in safe batches", len(instances), workers))
	}
	work := make(chan int)
	runClient := func(i int) {
		inst := instances[i]
		clientConcurrency := wireGuardClientConnectionBudget(req, businessReq.Concurrency, i, len(instances))
		if clientConcurrency == 0 {
			results[i] = result{Index: inst.Index, Namespace: inst.Namespace, User: inst.Username}
			atomic.AddInt64(&completedClients, 1)
			return
		}
		if mixedJobStopping(job) {
			results[i] = result{Index: inst.Index, Namespace: inst.Namespace, User: inst.Username, ExitCode: 130, Error: "stopped before business-loader started"}
			atomic.AddInt64(&completedClients, 1)
			return
		}
		atomic.AddInt64(&activeClients, 1)
		defer func() {
			atomic.AddInt64(&activeClients, -1)
			atomic.AddInt64(&completedClients, 1)
		}()
		clientDir := filepath.Join(job.OutputDir, "business", inst.Namespace)
		if err := os.MkdirAll(clientDir, 0o755); err != nil {
			results[i] = result{Index: inst.Index, Namespace: inst.Namespace, User: inst.Username, OutputDir: clientDir, ExitCode: 1, Error: err.Error()}
			return
		}
		contextPath := filepath.Join(clientDir, "user_contexts.jsonl")
		if err := os.WriteFile(contextPath, append([]byte(contexts[i]), '\n'), 0o644); err != nil {
			results[i] = result{Index: inst.Index, Namespace: inst.Namespace, User: inst.Username, OutputDir: clientDir, ExitCode: 1, Error: err.Error()}
			return
		}
		args := []string{
			"netns", "exec", inst.Namespace,
			s.businessLoaderBin,
			"-scenario-file", scenarioPath,
			"-context-file", contextPath,
			"-duration", businessReq.Duration,
			"-iterations", fmt.Sprintf("%d", maxInt(0, businessReq.Iterations)),
			"-concurrency", fmt.Sprintf("%d", clientConcurrency),
			"-rps", fmt.Sprintf("%.4f", businessReq.RPS),
			"-timeout", businessReq.Timeout,
			fmt.Sprintf("-insecure-tls=%t", businessReq.InsecureTLS),
			fmt.Sprintf("-keep-alive=%t", businessReq.KeepAlive),
			"-connection-mode", firstNonEmptyString(businessReq.ConnectionMode, "request"),
			"-failure-sample-limit", fmt.Sprintf("%d", businessReq.FailureSampleLimit),
			"-collect-interval-sec", fmt.Sprintf("%d", interval),
			"-output", clientDir,
			"-wireguard-interface", inst.Interface,
		}
		cmd := exec.Command("ip", args...)
		applyHiddenProcess(cmd)
		job.Mu.Lock()
		job.Children = append(job.Children, cmd)
		job.Mu.Unlock()
		output, err := cmd.CombinedOutput()
		if len(output) > 0 {
			_ = os.WriteFile(filepath.Join(clientDir, "business-loader.log"), output, 0o644)
		}
		childSummary := map[string]any{}
		if b, readErr := os.ReadFile(filepath.Join(clientDir, "summary.json")); readErr == nil && len(b) > 0 {
			_ = json.Unmarshal(b, &childSummary)
		}
		exitCode := 0
		errText := ""
		if err != nil {
			exitCode = 1
			errText = err.Error()
			if ee, ok := err.(*exec.ExitError); ok {
				exitCode = ee.ExitCode()
			}
			jobrunner.AppendJobLog(job, fmt.Sprintf("[ERR] %s business failed: %s", inst.Namespace, errText))
		} else {
			jobrunner.AppendJobLog(job, fmt.Sprintf("%s business done", inst.Namespace))
		}
		results[i] = result{Index: inst.Index, Namespace: inst.Namespace, User: inst.Username, OutputDir: clientDir, ExitCode: exitCode, Error: errText, Summary: childSummary}
	}
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				runClient(i)
			}
		}()
	}
	go func() {
		for i := range instances {
			work <- i
		}
		close(work)
	}()
	stopLiveSummary := make(chan struct{})
	var liveSummaryWG sync.WaitGroup
	liveSummaryWG.Add(1)
	go func() {
		defer liveSummaryWG.Done()
		writeLiveSummary := func() {
			childSummaries := make([]map[string]any, 0, len(instances))
			for _, inst := range instances {
				if summary := readSummaryMap(filepath.Join(job.OutputDir, "business", inst.Namespace, "live_summary.json")); len(summary) > 0 {
					childSummaries = append(childSummaries, summary)
				}
			}
			summary := mergeWireGuardClientBusinessSummaries(childSummaries)
			if summary == nil {
				summary = map[string]any{}
			}
			summary["kind"] = "wireguard_clients_business"
			summary["implementation"] = "namespace_business_loader_aggregate"
			summary["started_at"] = started
			summary["updated_at"] = time.Now()
			summary["elapsed_sec"] = time.Since(started).Seconds()
			summary["planned_duration_sec"] = plannedDurationSec
			summary["clients"] = len(instances)
			summary["scheduled_clients"] = len(instances)
			summary["active_clients"] = atomic.LoadInt64(&activeClients)
			summary["completed_clients"] = atomic.LoadInt64(&completedClients)
			summary["worker_limit"] = workers
			if keepaliveStats != nil {
				summary["token_keepalive"] = keepaliveStats.snapshot()
			}
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
		}
		writeLiveSummary()
		ticker := time.NewTicker(time.Duration(maxInt(1, interval)) * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stopLiveSummary:
				writeLiveSummary()
				return
			case <-ticker.C:
				writeLiveSummary()
			}
		}
	}()
	wg.Wait()
	close(stopLiveSummary)
	liveSummaryWG.Wait()
	close(keepaliveStop)
	keepaliveWG.Wait()
	done, failed := 0, 0
	summaryRows := make([]map[string]any, 0, len(results))
	childSummaries := make([]map[string]any, 0, len(results))
	for _, item := range results {
		requestFailures, _ := businessSummaryFailure(item.Summary)
		// business-loader uses a non-zero exit code when individual HTTP requests
		// fail. That is a measurement result, not a failed client-pool execution:
		// the aggregate summary and failure samples remain available to the UI.
		// Mark a namespace failed only when its loader did not produce any summary.
		execFailed := item.ExitCode != 0 && len(item.Summary) == 0
		if execFailed {
			failed++
		} else {
			done++
		}
		rowError := item.Error
		if !execFailed {
			rowError = ""
		}
		summaryRows = append(summaryRows, map[string]any{
			"index":           item.Index,
			"namespace":       item.Namespace,
			"user":            item.User,
			"output_dir":      item.OutputDir,
			"exit_code":       item.ExitCode,
			"error":           rowError,
			"business_failed": requestFailures,
		})
		if len(item.Summary) > 0 {
			childSummaries = append(childSummaries, item.Summary)
		}
	}
	summary := WireGuardClientsBusinessSummary{
		Kind:       "wireguard_clients_business",
		StartedAt:  started,
		FinishedAt: time.Now(),
		Clients:    len(results),
		Done:       done,
		Failed:     failed,
		Results:    summaryRows,
	}
	if failed > 0 {
		summary.Error = fmt.Sprintf("%d namespace business executions failed", failed)
	}
	if keepaliveStats != nil {
		summary.TokenKeepalive = keepaliveStats.snapshot()
		writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), summary.TokenKeepalive)
	}
	writeJSONFile(filepath.Join(job.OutputDir, "business_summary.json"), summary)
	if mergedSummary := mergeWireGuardClientBusinessSummaries(childSummaries); mergedSummary != nil {
		mergedSummary["planned_duration_sec"] = plannedDurationSec
		mergedSummary["elapsed_sec"] = time.Since(started).Seconds()
		mergedSummary["scheduled_clients"] = len(instances)
		mergedSummary["active_clients"] = 0
		mergedSummary["completed_clients"] = len(instances)
		mergedSummary["wireguard_clients_business"] = summary
		if summary.TokenKeepalive != nil {
			mergedSummary["token_keepalive"] = summary.TokenKeepalive
		}
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), mergedSummary)
	} else {
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	}
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if failed > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = summary.Error
	} else if job.Status == "stopping" || job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

func wireGuardObserveHealthSampleSize(total, requested int) int {
	if total <= 0 {
		return 0
	}
	if requested > 0 {
		return minInt(total, requested)
	}
	if total <= 100 {
		return total
	}
	return minInt(total, 64)
}

func wireGuardObserveHealthSample(instances []WireGuardClientInstance, offset, size int) ([]WireGuardClientInstance, int) {
	if len(instances) == 0 || size <= 0 {
		return nil, 0
	}
	size = minInt(size, len(instances))
	offset %= len(instances)
	out := make([]WireGuardClientInstance, 0, size)
	for i := 0; i < size; i++ {
		out = append(out, instances[(offset+i)%len(instances)])
	}
	return out, (offset + size) % len(instances)
}

func wireGuardObserveHealthSnapshot(instances []WireGuardClientInstance, byIndex map[int]WireGuardClientHealth) []WireGuardClientHealth {
	out := make([]WireGuardClientHealth, 0, len(instances))
	for _, instance := range instances {
		if health, ok := byIndex[instance.Index]; ok {
			out = append(out, health)
			continue
		}
		out = append(out, WireGuardClientHealth{
			Index: instance.Index, Namespace: instance.Namespace, Interface: instance.Interface,
			Username: instance.Username, Address: instance.Address, Endpoint: instance.Endpoint,
			AllowedIPs: instance.AllowedIPs, ExpectedPeerPublicKey: instance.PeerPublicKey,
			Warnings: []string{"尚未获得客户端健康基线或运行期采样"},
		})
	}
	return out
}

func wireGuardObserveSummary(started time.Time, instances []WireGuardClientInstance, health, lastSample []WireGuardClientHealth, sampleSize, baselineClients, observedClients, sampleLimit int, keepalive *wireGuardTokenKeepaliveStats) map[string]any {
	ready := countReadyWireGuardClients(health)
	mode := "full"
	if sampleSize < len(instances) {
		mode = "rotating_sample"
	}
	samples := make([]map[string]any, 0, minInt(sampleLimit, len(health)))
	for _, item := range health {
		if item.Ready {
			continue
		}
		if len(samples) >= sampleLimit {
			break
		}
		samples = append(samples, map[string]any{
			"index": item.Index, "namespace": item.Namespace, "username": item.Username,
			"latest_handshake_age_sec": item.LatestHandshakeAgeSec,
			"warnings":                 item.Warnings, "error": item.Error,
		})
	}
	summary := map[string]any{
		"kind":                         "wireguard_clients_observe",
		"started_at":                   started,
		"updated_at":                   time.Now(),
		"clients":                      len(instances),
		"ready":                        ready,
		"not_ready":                    len(health) - ready,
		"failure_samples":              samples,
		"health_clients":               health,
		"health_mode":                  mode,
		"health_snapshot_basis":        "creation_baseline_plus_rotating_samples",
		"health_sample_size":           sampleSize,
		"health_last_sample_clients":   len(lastSample),
		"health_last_sample_ready":     countReadyWireGuardClients(lastSample),
		"health_last_sample_not_ready": len(lastSample) - countReadyWireGuardClients(lastSample),
		"health_baseline_clients":      baselineClients,
		"health_observed_clients":      observedClients,
		"health_coverage_rate":         float64(observedClients) / float64(maxInt(1, len(instances))),
	}
	if keepalive != nil {
		summary["token_keepalive"] = keepalive.snapshot()
	}
	return summary
}

func (s *Server) runWireGuardClientsObserveJob(job *jobrunner.Job, instances []WireGuardClientInstance, contexts []json.RawMessage, baselineHealth []WireGuardClientHealth, req WireGuardClientsObserveStartRequest) {
	started := time.Now()
	stop := make(chan struct{})
	// The pool can grow underneath a running observation (incremental top-up),
	// so the keepalive stop channel has to be swappable: the syncPoolGrowth
	// closure below retires the old one and installs a new one covering the
	// whole enlarged pool.
	keepaliveStop := stop
	var keepaliveWG sync.WaitGroup
	refreshInterval := req.RefreshIntervalSec
	keepalive := startWireGuardTokenKeepalive(job, instances, contexts, refreshInterval, req.InsecureTLS, stop, &keepaliveWG, nil)
	if keepalive != nil {
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard online refresh enabled interval=%ds clients=%d workers=%d", refreshInterval, keepalive.Clients, keepalive.Workers))
	}
	var deadline time.Time
	if req.DurationSec > 0 {
		deadline = started.Add(time.Duration(req.DurationSec) * time.Second)
	}
	healthSampleSize := wireGuardObserveHealthSampleSize(len(instances), req.HealthSampleSize)
	healthMode := "full"
	if healthSampleSize < len(instances) {
		healthMode = "rotating_sample"
	}
	healthByIndex := make(map[int]WireGuardClientHealth, len(instances))
	for _, health := range baselineHealth {
		healthByIndex[health.Index] = health
	}
	observed := make(map[int]struct{}, len(instances))
	healthOffset := 0
	var lastSummary map[string]any
	lastHealth := wireGuardObserveHealthSnapshot(instances, healthByIndex)
	var lastSample []WireGuardClientHealth
	lastLiveWrite := time.Time{}
	writeLiveSummary := func() {
		lastSummary = wireGuardObserveSummary(started, instances, lastHealth, lastSample, healthSampleSize, len(baselineHealth), len(observed), req.FailureSampleLimit, keepalive)
		writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), lastSummary)
		lastLiveWrite = time.Now()
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard health observation mode=%s sample=%d total=%d", healthMode, healthSampleSize, len(instances)))
	// An observation is started with the pool as it exists right then. Incremental
	// top-up later appends namespaces to the same pool job, and the frozen
	// snapshot used to make the new clients invisible forever: their rows stayed
	// on "等待首次 refreshToken" and the online-user verdict was computed from a
	// stale client set. Re-read the pool at the top of every health round and
	// widen both the health set and the token keepalive to cover the additions.
	syncPoolGrowth := func() {
		parent := job.ParentJob
		if parent == nil {
			return
		}
		latest, err := readWireGuardClientInstances(parent.OutputDir)
		if err != nil || len(latest) <= len(instances) {
			return
		}
		rawContexts, ctxErr := loadWireGuardClientRawContexts(filepath.Join(parent.OutputDir, "user_contexts.jsonl"))
		if ctxErr != nil || len(rawContexts) == 0 {
			jobrunner.AppendJobLog(job, fmt.Sprintf("[WARN] pool grew to %d clients but contexts are unavailable: %v", len(latest), ctxErr))
			return
		}
		previousCount := len(instances)
		instances = latest
		contexts = rawContexts
		if refreshInterval > 0 {
			previous := keepalive
			if keepaliveStop != nil {
				close(keepaliveStop)
				keepaliveWG.Wait()
			}
			keepaliveStop = make(chan struct{})
			keepalive = startWireGuardTokenKeepaliveDeferred(job, instances, contexts, refreshInterval, req.InsecureTLS, true, keepaliveStop, &keepaliveWG, nil)
			if keepalive != nil {
				// Carry the already-running refreshers across the rebuild so their
				// counters keep advancing instead of snapping back to zero.
				if previous != nil {
					previous.mu.RLock()
					for _, task := range previous.byIndex {
						if task != nil && task.active.Load() && !task.terminal {
							keepalive.activateByNamespace(task.instance.Namespace)
						}
					}
					previous.mu.RUnlock()
				}
				for _, inst := range instances {
					keepalive.activateByNamespace(inst.Namespace)
				}
				writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), keepalive.snapshot())
			}
		}
		// Seed the added namespaces from the pool's own health summary so they
		// enter the list as live clients instead of "no baseline yet".
		for _, health := range readWireGuardClientHealth(parent.OutputDir, 0) {
			if _, ok := healthByIndex[health.Index]; !ok {
				healthByIndex[health.Index] = health
			}
		}
		healthSampleSize = wireGuardObserveHealthSampleSize(len(instances), req.HealthSampleSize)
		lastHealth = wireGuardObserveHealthSnapshot(instances, healthByIndex)
		jobrunner.AppendJobLog(job, fmt.Sprintf("[INFO] pool grew %d -> %d clients; observation and token keepalive expanded to cover the new namespaces", previousCount, len(instances)))
	}
	for {
		syncPoolGrowth()
		if mixedJobStopping(job) || (!deadline.IsZero() && !time.Now().Before(deadline)) {
			break
		}
		if job.ParentJob != nil {
			job.ParentJob.Mu.Lock()
			parentDead := job.ParentJob.Status == "stopping" || job.ParentJob.Status == "stopped" || job.ParentJob.Status == "failed"
			job.ParentJob.Mu.Unlock()
			if parentDead {
				jobrunner.AppendJobLog(job, "parent wireguard client pool is no longer active; stopping observation automatically")
				break
			}
		}
		if req.DurationSec == 0 {
			const observeInactivityTimeout = 5 * time.Minute
			lastPoll := job.LastPollTime()
			if !lastPoll.IsZero() && time.Since(lastPoll) > observeInactivityTimeout {
				jobrunner.AppendJobLog(job, "observation stopped automatically: no status poll received for 5 minutes (controller inactive)")
				break
			} else if lastPoll.IsZero() && time.Since(started) > observeInactivityTimeout {
				jobrunner.AppendJobLog(job, "observation stopped automatically: no initial status poll received for 5 minutes")
				break
			}
		}
		var sampleInstances []WireGuardClientInstance
		sampleInstances, healthOffset = wireGuardObserveHealthSample(instances, healthOffset, healthSampleSize)
		lastSample = collectWireGuardClientHealth(job, sampleInstances)
		for _, health := range lastSample {
			healthByIndex[health.Index] = health
			observed[health.Index] = struct{}{}
		}
		lastHealth = wireGuardObserveHealthSnapshot(instances, healthByIndex)
		writeLiveSummary()
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard online observation: ready=%d total=%d sample_ready=%d sample=%d coverage=%d", countReadyWireGuardClients(lastHealth), len(lastHealth), countReadyWireGuardClients(lastSample), len(lastSample), len(observed)))
		nextHealth := time.Now().Add(time.Duration(req.HealthIntervalSec) * time.Second)
		for time.Now().Before(nextHealth) && !mixedJobStopping(job) {
			if time.Since(lastLiveWrite) >= time.Second {
				writeLiveSummary()
			}
			wait := minInt(500, int(time.Until(nextHealth).Milliseconds()))
			if wait > 0 {
				time.Sleep(time.Duration(wait) * time.Millisecond)
			}
		}
	}
	close(keepaliveStop)
	keepaliveWG.Wait()
	if lastSummary == nil {
		lastSummary = wireGuardObserveSummary(started, instances, lastHealth, lastSample, healthSampleSize, len(baselineHealth), len(observed), req.FailureSampleLimit, keepalive)
	}
	lastSummary["finished_at"] = time.Now()
	lastSummary["token_keepalive"] = map[string]any{}
	if keepalive != nil {
		lastSummary["token_keepalive"] = keepalive.snapshot()
		writeJSONFile(filepath.Join(job.OutputDir, "token_keepalive_runtime.json"), lastSummary["token_keepalive"])
	}
	writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), lastSummary)
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), lastSummary)
	job.Mu.Lock()
	job.FinishedAt = time.Now()
	if job.Status == "stopping" || job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.Mu.Unlock()
}

func mixedBusinessFailureSamples(summary map[string]any) []any {
	if len(summary) == 0 {
		return nil
	}
	rawSamples := sliceFromAny(summary["failure_samples"])
	if len(rawSamples) == 0 {
		return nil
	}
	clientByUser := map[string]map[string]any{}
	clientByNamespace := map[string]map[string]any{}
	clientRows := []map[string]any{}
	if nested := mapFromAny(summary["wireguard_clients_business"]); len(nested) > 0 {
		for _, raw := range sliceFromAny(nested["results"]) {
			row := mapFromAny(raw)
			clientRows = append(clientRows, row)
			if user := stringFromAny(row["user"]); user != "" {
				clientByUser[user] = row
			}
			if namespace := stringFromAny(row["namespace"]); namespace != "" {
				clientByNamespace[namespace] = row
			}
		}
	}
	out := make([]any, 0, len(rawSamples))
	for _, raw := range rawSamples {
		sample := cloneAnyMap(mapFromAny(raw))
		if stringFromAny(sample["stage"]) == "" {
			sample["stage"] = "business"
		}
		var client map[string]any
		if user := stringFromAny(sample["user"]); user != "" {
			client = clientByUser[user]
		}
		if len(client) == 0 {
			if namespace := stringFromAny(sample["namespace"]); namespace != "" {
				client = clientByNamespace[namespace]
			}
		}
		if len(client) == 0 && len(clientRows) == 1 {
			client = clientRows[0]
		}
		if len(client) > 0 {
			if stringFromAny(sample["user"]) == "" {
				sample["user"] = client["user"]
			}
			if stringFromAny(sample["namespace"]) == "" {
				sample["namespace"] = client["namespace"]
			}
			if stringFromAny(sample["output_dir"]) == "" {
				sample["output_dir"] = client["output_dir"]
			}
		}
		out = append(out, sample)
	}
	return out
}

func mixedBusinessFailureSampleDetail(summary map[string]any) string {
	samples := mixedBusinessFailureSamples(summary)
	if len(samples) == 0 {
		return ""
	}
	first := mapFromAny(samples[0])
	parts := []string{}
	for _, key := range []string{"user", "namespace", "scenario", "interface", "url", "error_type", "error_msg", "output_dir"} {
		if value := stringFromAny(first[key]); value != "" {
			parts = append(parts, fmt.Sprintf("%s=%s", key, value))
		}
	}
	if status := intFromAny(first["status_code"]); status > 0 {
		parts = append(parts, fmt.Sprintf("status=%d", status))
	}
	return strings.Join(parts, " ")
}

func mixedBusinessStageClientCounts(summary map[string]any, limit int, businessJobStatus string) (int, int) {
	done := limit
	failed := 0
	if nested := mapFromAny(summary["wireguard_clients_business"]); len(nested) > 0 {
		done = intFromAny(nested["done"])
		failed = intFromAny(nested["failed"])
	} else {
		done = intFromAny(summary["done"])
		failed = intFromAny(summary["failed"])
		if done == 0 && failed == 0 && businessJobStatus == "done" {
			done = limit
		}
	}
	if requestFailures, _ := businessSummaryFailure(summary); requestFailures > 0 {
		if failed <= 0 {
			failed = 1
		}
		if done > 0 {
			done = maxInt(0, done-failed)
		} else {
			done = maxInt(0, limit-failed)
		}
	}
	return done, failed
}

func businessSummaryFailure(summary map[string]any) (int, string) {
	if len(summary) == 0 {
		return 0, ""
	}
	failed := intFromAny(summary["failed_count"])
	if failed <= 0 && intFromAny(summary["total_requests"]) <= 0 && businessSummaryHasConfiguredWork(summary) {
		return 1, "business stage produced zero requests"
	}
	if failed <= 0 {
		return 0, ""
	}
	reason := "business requests failed"
	if samples := sliceFromAny(summary["failure_samples"]); len(samples) > 0 {
		first := mapFromAny(samples[0])
		msg := firstNonEmptyString(stringFromAny(first["error_msg"]), stringFromAny(first["error_type"]))
		status := intFromAny(first["status_code"])
		iface := firstNonEmptyString(stringFromAny(first["interface"]), stringFromAny(first["scenario"]))
		parts := []string{}
		if iface != "" {
			parts = append(parts, iface)
		}
		if status > 0 {
			parts = append(parts, fmt.Sprintf("HTTP %d", status))
		}
		if msg != "" {
			parts = append(parts, msg)
		}
		if len(parts) > 0 {
			reason = strings.Join(parts, ": ")
		}
	}
	return failed, reason
}

func businessSummaryHasConfiguredWork(summary map[string]any) bool {
	if boolFromAny(summary["configured_business_work"]) {
		return true
	}
	if len(mapFromAny(summary["business_scenarios"])) > 0 || len(mapFromAny(summary["business_interfaces"])) > 0 {
		return true
	}
	for _, item := range sliceFromAny(summary["scenario_definitions"]) {
		if len(mapFromAny(item)) > 0 {
			return true
		}
	}
	return false
}

func businessScenarioContentHasWork(raw string) bool {
	var body map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &body); err != nil {
		return false
	}
	if len(sliceFromAny(body["interfaces"])) == 0 || len(sliceFromAny(body["scenarios"])) == 0 {
		return false
	}
	for _, rawScenario := range sliceFromAny(body["scenarios"]) {
		scenario := mapFromAny(rawScenario)
		if boolFromAny(scenario["disabled"]) {
			continue
		}
		for _, rawStep := range sliceFromAny(scenario["steps"]) {
			step := mapFromAny(rawStep)
			if step["enabled"] == false {
				continue
			}
			if strings.TrimSpace(stringFromAny(step["interface_id"])) != "" {
				return true
			}
		}
	}
	return false
}

func mergeWireGuardClientBusinessSummaries(summaries []map[string]any) map[string]any {
	valid := make([]map[string]any, 0, len(summaries))
	for _, summary := range summaries {
		if len(summary) > 0 {
			valid = append(valid, summary)
		}
	}
	if len(valid) == 0 {
		return nil
	}
	if len(valid) == 1 {
		return valid[0]
	}
	merged := map[string]any{
		"kind":                   "business",
		"elapsed_sec":            0.0,
		"total_requests":         0,
		"successful_count":       0,
		"failed_count":           0,
		"business_rps":           0.0,
		"business_upload_mbps":   0.0,
		"business_download_mbps": 0.0,
		"wireguard_tx_mbps":      0.0,
		"wireguard_rx_mbps":      0.0,
		"capacity": map[string]any{
			"max_virtual_users":                        0,
			"max_business_users":                       0,
			"max_business_tcp_tls_connections":         0,
			"hold_open_connection_windows":             []any{},
			"new_business_connections":                 0,
			"new_business_connections_per_sec":         0.0,
			"new_business_connections_per_sec_peak":    0.0,
			"new_business_connections_per_sec_buckets": map[string]any{},
			"connection_mode":                          "request",
			"connection_peak_basis":                    "",
			"connection_rate_basis":                    "",
		},
		"business_scenarios":  map[string]any{},
		"business_interfaces": map[string]any{},
		"error_counter":       map[string]any{},
		"failure_samples":     []any{},
	}
	maxElapsed := 0.0
	for _, summary := range valid {
		elapsed := numberFromAny(summary["elapsed_sec"])
		if elapsed > maxElapsed {
			maxElapsed = elapsed
		}
		merged["total_requests"] = intFromAny(merged["total_requests"]) + intFromAny(summary["total_requests"])
		merged["successful_count"] = intFromAny(merged["successful_count"]) + intFromAny(summary["successful_count"])
		merged["failed_count"] = intFromAny(merged["failed_count"]) + intFromAny(summary["failed_count"])
		merged["business_rps"] = numberFromAny(merged["business_rps"]) + effectiveBusinessRPS(summary)
		merged["business_upload_mbps"] = numberFromAny(merged["business_upload_mbps"]) + numberFromAny(summary["business_upload_mbps"])
		merged["business_download_mbps"] = numberFromAny(merged["business_download_mbps"]) + numberFromAny(summary["business_download_mbps"])
		merged["wireguard_tx_mbps"] = numberFromAny(merged["wireguard_tx_mbps"]) + numberFromAny(summary["wireguard_tx_mbps"])
		merged["wireguard_rx_mbps"] = numberFromAny(merged["wireguard_rx_mbps"]) + numberFromAny(summary["wireguard_rx_mbps"])
		capacity := mapFromAny(summary["capacity"])
		mergedCapacity := mapFromAny(merged["capacity"])
		mergedCapacity["max_virtual_users"] = intFromAny(mergedCapacity["max_virtual_users"]) + intFromAny(capacity["max_virtual_users"])
		mergedCapacity["max_business_users"] = intFromAny(mergedCapacity["max_business_users"]) + intFromAny(capacity["max_business_users"])
		mergedCapacity["max_business_tcp_tls_connections"] = intFromAny(mergedCapacity["max_business_tcp_tls_connections"]) + intFromAny(capacity["max_business_tcp_tls_connections"])
		mergedCapacity["hold_open_connection_windows"] = append(sliceFromAny(mergedCapacity["hold_open_connection_windows"]), sliceFromAny(capacity["hold_open_connection_windows"])...)
		mergedCapacity["new_business_connections"] = intFromAny(mergedCapacity["new_business_connections"]) + intFromAny(capacity["new_business_connections"])
		mergedCapacity["new_business_connections_per_sec"] = numberFromAny(mergedCapacity["new_business_connections_per_sec"]) + numberFromAny(capacity["new_business_connections_per_sec"])
		mergeCountMap(mapFromAny(mergedCapacity["new_business_connections_per_sec_buckets"]), mapFromAny(capacity["new_business_connections_per_sec_buckets"]))
		if mode := stringFromAny(capacity["connection_mode"]); mode != "" && mode != "request" {
			mergedCapacity["connection_mode"] = mode
		}
		if basis := stringFromAny(capacity["connection_peak_basis"]); basis != "" {
			mergedCapacity["connection_peak_basis"] = basis
		}
		if basis := stringFromAny(capacity["connection_rate_basis"]); basis != "" {
			mergedCapacity["connection_rate_basis"] = basis
		}
		mergeBusinessGroupMaps(mapFromAny(merged["business_scenarios"]), mapFromAny(summary["business_scenarios"]))
		mergeBusinessGroupMaps(mapFromAny(merged["business_interfaces"]), mapFromAny(summary["business_interfaces"]))
		mergeCountMap(mapFromAny(merged["error_counter"]), mapFromAny(summary["error_counter"]))
		merged["failure_samples"] = append(merged["failure_samples"].([]any), sliceFromAny(summary["failure_samples"])...)
	}
	if samples, ok := merged["failure_samples"].([]any); ok {
		merged["failure_samples"] = latestAnySlice(samples, 100)
	}
	merged["elapsed_sec"] = maxElapsed
	// 多命名空间汇总时保留真实的运行起止时间包络。前端要用它给"实测 0 连接"
	// 的并发验收画出带真实时间轴的 0 曲线；丢了这个包络就只能显示"暂无采样"。
	runStart := ""
	runEnd := ""
	for _, summary := range valid {
		start := stringFromAny(summary["run_started_at"])
		end := stringFromAny(summary["run_ended_at"])
		if start != "" && (runStart == "" || start < runStart) {
			runStart = start
		}
		if end != "" && end > runEnd {
			runEnd = end
		}
	}
	if runStart != "" {
		merged["run_started_at"] = runStart
	}
	if runEnd != "" {
		merged["run_ended_at"] = runEnd
	}
	total := intFromAny(merged["total_requests"])
	success := intFromAny(merged["successful_count"])
	if total > 0 {
		merged["success_rate"] = float64(success) / float64(total)
	}
	if numberFromAny(merged["business_rps"]) <= 0 && maxElapsed > 0 {
		merged["business_rps"] = float64(total) / maxElapsed
	}
	connectionPeak := 0.0
	for _, count := range mapFromAny(mapFromAny(merged["capacity"])["new_business_connections_per_sec_buckets"]) {
		if value := numberFromAny(count); value > connectionPeak {
			connectionPeak = value
		}
	}
	mergedCapacity := mapFromAny(merged["capacity"])
	mergedCapacity["new_business_connections_per_sec_peak"] = connectionPeak
	if heldPeak := holdOpenConnectionPeak(sliceFromAny(mergedCapacity["hold_open_connection_windows"])); heldPeak > 0 {
		mergedCapacity["max_business_tcp_tls_connections"] = heldPeak
	}
	return merged
}

func writeWireGuardClientInstances(outputDir string, instances []WireGuardClientInstance) {
	b, _ := json.MarshalIndent(map[string]any{"clients": instances}, "", "  ")
	writeFileAtomic(filepath.Join(outputDir, "clients.json"), b, 0o644)
}

func wireGuardPoolMetaPath(outputDir string) string {
	return filepath.Join(outputDir, "pool_meta.json")
}

func wireGuardClientConnectionBudget(req WireGuardClientsBusinessStartRequest, concurrency, index, clients int) int {
	if req.TotalConnections != nil && clients > 0 {
		budget := maxInt(0, *req.TotalConnections) / clients
		if index < *req.TotalConnections%clients {
			budget++
		}
		return budget
	}
	return maxInt(1, concurrency*maxInt(1, req.ConnectionsPerClient))
}

func selectWireGuardBusinessClients(instances []WireGuardClientInstance, contexts []json.RawMessage, namespaces []string) ([]WireGuardClientInstance, []json.RawMessage, error) {
	wanted := make(map[string]bool, len(namespaces))
	for _, namespace := range namespaces {
		if namespace == "" || wanted[namespace] {
			return nil, nil, fmt.Errorf("empty or duplicate namespace %q", namespace)
		}
		wanted[namespace] = true
	}
	selected := make([]WireGuardClientInstance, 0, len(namespaces))
	selectedContexts := make([]json.RawMessage, 0, len(namespaces))
	for index, instance := range instances {
		if wanted[instance.Namespace] {
			if index >= len(contexts) {
				return nil, nil, fmt.Errorf("namespace %s has no context", instance.Namespace)
			}
			selected = append(selected, instance)
			selectedContexts = append(selectedContexts, contexts[index])
		}
	}
	if len(selected) != len(namespaces) {
		return nil, nil, fmt.Errorf("some allocated namespaces are absent from the pool")
	}
	return selected, selectedContexts, nil
}

// writeWireGuardClientPoolMeta registers a finished client pool as a reusable
// asset. Every creation path must go through here: a pool without
// pool_meta.json is invisible to /api/wireguard/pools, so later tasks can
// neither reuse it nor top it up.
//
// consumedRows is how many user rows this round took off the onboarding CSV.
// The cursor must advance by that count, never by the size of the merged pool:
// a top-up that grows 3 -> 6 consumes three rows, and recording six would push
// the cursor past rows 7-9, which a later top-up then re-authenticates against
// the live namespaces (per-user WireGuard keys, so a repeat user collides and
// the pool stalls on "duplicates private_key").
func writeWireGuardClientPoolMeta(outputDir, jobID string, req WireGuardClientsStartRequest, clientCount, ready, consumedRows int) {
	poolID := strings.TrimSpace(req.PoolID)
	if poolID == "" {
		poolID = "pool-" + jobID
	}
	if consumedRows <= 0 {
		// Batch pools built from an explicit context have no separate row count:
		// the clients themselves are the rows.
		consumedRows = clientCount
	}
	now := time.Now()
	meta := &WireGuardClientPoolMeta{
		PoolID:             poolID,
		ClientsJobID:       jobID,
		NamespacePrefix:    req.NamespacePrefix,
		ClientCount:        clientCount,
		ReadyClients:       ready,
		CreatedAt:          now,
		LastUsedAt:         now,
		TTLHours:           normalizeWireGuardPoolTTLHours(req.PoolTTLHours),
		KeepaliveOn:        req.TokenRefreshSec > 0,
		ControlInsecureTLS: req.ControlInsecureTLS,
		ContextStart:       req.CSVStartRow,
		ContextEnd:         req.CSVStartRow + consumedRows,
	}
	if previous, err := readWireGuardPoolMeta(outputDir); err == nil && previous.ClientsJobID == jobID {
		meta.PoolID = previous.PoolID
		meta.CreatedAt = previous.CreatedAt
		meta.ContextStart = previous.ContextStart
		meta.ContextEnd = maxInt(previous.ContextEnd, meta.ContextEnd)
	}
	writeWireGuardPoolMeta(outputDir, meta)
}

func writeWireGuardPoolMeta(outputDir string, meta *WireGuardClientPoolMeta) {
	if meta == nil {
		return
	}
	b, _ := json.MarshalIndent(meta, "", "  ")
	writeFileAtomic(wireGuardPoolMetaPath(outputDir), b, 0o644)
}

func readWireGuardPoolMeta(outputDir string) (*WireGuardClientPoolMeta, error) {
	b, err := os.ReadFile(wireGuardPoolMetaPath(outputDir))
	if err != nil {
		return nil, err
	}
	var meta WireGuardClientPoolMeta
	if err := json.Unmarshal(b, &meta); err != nil {
		return nil, err
	}
	if strings.TrimSpace(meta.PoolID) == "" {
		return nil, errors.New("pool_meta.json has no pool_id")
	}
	return &meta, nil
}

func touchWireGuardPoolMeta(outputDir string, ttlHours float64) (*WireGuardClientPoolMeta, error) {
	meta, err := readWireGuardPoolMeta(outputDir)
	if err != nil {
		return nil, err
	}
	meta.LastUsedAt = time.Now()
	if ttlHours > 0 {
		meta.TTLHours = normalizeWireGuardPoolTTLHours(ttlHours)
	}
	writeWireGuardPoolMeta(outputDir, meta)
	return meta, nil
}

func readWireGuardClientInstances(outputDir string) ([]WireGuardClientInstance, error) {
	b, err := os.ReadFile(filepath.Join(outputDir, "clients.json"))
	if err != nil {
		return nil, err
	}
	var data struct {
		Clients []WireGuardClientInstance `json:"clients"`
	}
	if err := json.Unmarshal(b, &data); err != nil {
		return nil, err
	}
	// An empty list is a legitimate state (pool created, zero clients kept,
	// or all clients already reclaimed). Callers that truly need at least one
	// client must check len() themselves; returning an error here made an empty
	// pool impossible to release and left a ghost entry in the pool table.
	return data.Clients, nil
}

func readWireGuardClientHealth(outputDir string, limit int) []WireGuardClientHealth {
	fallbackFromInstances := func() []WireGuardClientHealth {
		instances, err := readWireGuardClientInstances(outputDir)
		if err != nil || len(instances) == 0 {
			return nil
		}
		out := make([]WireGuardClientHealth, 0, len(instances))
		for _, inst := range instances {
			out = append(out, WireGuardClientHealth{
				Index:                 inst.Index,
				Namespace:             inst.Namespace,
				Interface:             inst.Interface,
				Username:              inst.Username,
				Address:               inst.Address,
				Endpoint:              inst.Endpoint,
				AllowedIPs:            inst.AllowedIPs,
				ExpectedPeerPublicKey: inst.PeerPublicKey,
				Ready:                 true,
				NamespaceExists:       true,
				InterfaceExists:       true,
				AddressConfigured:     true,
				RoutesConfigured:      1,
				PeerConfigured:        true,
			})
		}
		if limit > 0 && len(out) > limit {
			return out[:limit]
		}
		return out
	}

	b, err := os.ReadFile(filepath.Join(outputDir, "summary.json"))
	if err != nil {
		b, err = os.ReadFile(filepath.Join(outputDir, "live_summary.json"))
	}
	if err != nil {
		return fallbackFromInstances()
	}
	var data struct {
		HealthClients []WireGuardClientHealth `json:"health_clients"`
	}
	if json.Unmarshal(b, &data) != nil || len(data.HealthClients) == 0 {
		return fallbackFromInstances()
	}
	if limit > 0 && len(data.HealthClients) > limit {
		return data.HealthClients[:limit]
	}
	return data.HealthClients
}

func writeWireGuardClientSummary(outputDir string, planned, created []WireGuardClientInstance, errorText string) {
	writeWireGuardClientSummaryWithHealth(outputDir, planned, created, nil, errorText, "")
}

// writeWireGuardClientProgress keeps status polling cheap while a large pool is being created.
func writeWireGuardClientProgress(outputDir string, planned int, created []WireGuardClientInstance, failed int, errorText, cleanupPolicy string, capacitySteps []map[string]any) {
	// A successful create already configures namespace, interface, address,
	// routes and peer, which is the Ready definition. Publish that count while
	// the batch is still running so the UI does not stay at 0 until the end.
	ready := len(created)
	if len(capacitySteps) > 0 {
		ready = intFromAny(capacitySteps[len(capacitySteps)-1]["ready_clients"])
	}
	summary := map[string]any{
		"kind":            "wireguard_clients",
		"planned_clients": planned,
		"created_clients": len(created),
		"failed_clients":  failed,
		"ready_clients":   ready,
		"cleanup_policy":  cleanupPolicy,
		"error":           errorText,
		// Live polls run every few seconds. Full instances include keys and
		// routes, and a 1000-client payload times out the reverse Agent, which
		// makes the GUI drop the task while creation is still running.
		"clients": compactWireGuardProgressClients(created),
	}
	if len(capacitySteps) > 0 {
		summary["capacity_steps"] = capacitySteps
	}
	b, _ := json.Marshal(summary)
	writeFileAtomic(filepath.Join(outputDir, "live_summary.json"), b, 0o644)
}

func compactWireGuardProgressClients(created []WireGuardClientInstance) []map[string]any {
	out := make([]map[string]any, 0, len(created))
	for _, item := range created {
		out = append(out, map[string]any{
			"index":     item.Index,
			"namespace": item.Namespace,
			"interface": item.Interface,
			"address":   item.Address,
			"username":  item.Username,
			"endpoint":  item.Endpoint,
			"ready":     true,
		})
	}
	return out
}

func writeWireGuardClientSummaryWithHealth(outputDir string, planned, created []WireGuardClientInstance, health []WireGuardClientHealth, errorText string, cleanupPolicy string) {
	summary := map[string]any{
		"kind":            "wireguard_clients",
		"planned_clients": len(planned),
		"created_clients": len(created),
		"ready_clients":   countReadyWireGuardClients(health),
		"cleanup_policy":  cleanupPolicy,
		"clients":         created,
		"health_clients":  health,
		"error":           errorText,
	}
	b, _ := json.MarshalIndent(summary, "", "  ")
	writeFileAtomic(filepath.Join(outputDir, "summary.json"), b, 0o644)
}

func sanitizeLinuxName(value, fallback string) string {
	return sanitizeLinuxNameLimit(value, fallback, 32)
}

func sanitizeLinuxNameLimit(value, fallback string, maxLen int) string {
	value = strings.TrimSpace(value)
	if value == "" {
		value = fallback
	}
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-_.")
	if out == "" {
		out = fallback
	}
	if maxLen > 0 && len(out) > maxLen {
		return out[:maxLen]
	}
	return out
}

func normalizeCIDRAddress(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if strings.Contains(value, "/") {
		return value
	}
	if strings.Contains(value, ":") {
		return value + "/128"
	}
	return value + "/32"
}

func mergeWireGuardContextAliases(line []byte, ctx *WireGuardClientContext) {
	var raw map[string]any
	if err := json.Unmarshal(line, &raw); err != nil {
		return
	}
	if ctx.Username == "" {
		ctx.Username = stringFromAny(firstRawValue(raw, "user", "username", "userId", "user_id"))
	}
	if ctx.DevID == "" {
		ctx.DevID = stringFromAny(firstRawValue(raw, "devId", "dev_id"))
	}
	if ctx.WireGuard == nil {
		ctx.WireGuard = map[string]string{}
	}
	if nested, ok := raw["wireguard"].(map[string]any); ok {
		for key, value := range nested {
			if text := stringFromAny(value); text != "" {
				ctx.WireGuard[key] = text
			}
		}
	}
	// Older and externally generated contexts keep access-policy fields under
	// `control` instead of `wireguard`. Preserve existing wireguard values, but
	// copy missing fields so aliases such as control.vip4 remain usable when the
	// client instances are built below.
	control, _ := raw["control"].(map[string]any)
	nestedWireGuard, _ := raw["wireguard"].(map[string]any)
	aliases := map[string][]string{
		"private_key":     {"private_key", "wireguard_private_key", "wg_private_key"},
		"public_key":      {"public_key", "wireguard_public_key", "wg_public_key"},
		"peer_public_key": {"peer_public_key", "wireguard_peer_public_key", "wg_peer_public_key", "l4gwPubkey"},
		"address":         {"address", "wireguard_address", "wg_address", "tunnel_address", "vip4"},
		"endpoint":        {"endpoint", "wireguard_endpoint", "wg_endpoint", "l4gwIp"},
		"gateway_tunnel_ip": {
			"gateway_tunnel_ip", "wireguard_gateway_tunnel_ip", "wg_gateway_tunnel_ip", "l4gwVip",
		},
		"allowed_ips": {"allowed_ips", "wireguard_allowed_ips", "wg_allowed_ips", "allowIps"},
		"dns":         {"dns", "wireguard_dns", "wg_dns", "dnsServers"},
		"mtu":         {"mtu", "wireguard_mtu", "wg_mtu", "MTU"},
	}
	for target, keys := range aliases {
		if strings.TrimSpace(ctx.WireGuard[target]) != "" {
			continue
		}
		for _, source := range []map[string]any{nestedWireGuard, control, raw} {
			if value := stringFromAny(firstRawValue(source, keys...)); value != "" {
				ctx.WireGuard[target] = value
				break
			}
		}
	}
	if len(ctx.WireGuard) == 0 {
		ctx.WireGuard = nil
	}
}

func wireGuardContextValue(wg map[string]string, keys ...string) string {
	for _, key := range keys {
		if value := strings.TrimSpace(wg[key]); value != "" {
			return value
		}
	}
	return ""
}

// shellQuote single-quotes a value for the bundled `sh -c` scripts so paths,
// keys and CIDRs with special characters reach the command unchanged.
func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", `'"'"'`) + "'"
}

// tailRunes keeps the last limit runes of value, so a failing loader that
// prints thousands of lines still leaves a usable diagnostic in the job log.
func tailRunes(value string, limit int) string {
	if limit <= 0 {
		return value
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[len(runes)-limit:])
}
