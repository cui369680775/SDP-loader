package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/agentconfig"
	"quic-loader/internal/flow"
	"quic-loader/internal/license"
	"quic-loader/internal/loadplan"
	"quic-loader/internal/workload"
)

type StartRequest struct {
	Host                   string         `json:"host"`
	Port                   int            `json:"port"`
	PublicKey              string         `json:"public_key"`
	WireGuardKeyStrategy   string         `json:"wireguard_key_strategy"`
	WireGuardPeerPublicKey string         `json:"wireguard_peer_public_key"`
	WireGuardEndpoint      string         `json:"wireguard_endpoint"`
	Username               string         `json:"username"`
	Duration               string         `json:"duration"`
	Iterations             int            `json:"iterations"`
	Concurrency            int            `json:"concurrency"`
	Timeout                string         `json:"timeout"`
	Mode                   string         `json:"mode"`
	Scenario               string         `json:"scenario"`
	LoadPlan               *loadplan.Plan `json:"load_plan,omitempty"`
	Insecure               bool           `json:"insecure"`
	Precheck               bool           `json:"precheck"`
	PrecheckTarget         int            `json:"precheck_target"`
	PrecheckConcurrency    int            `json:"precheck_concurrency"`
	AccessPolicyRPS        int            `json:"access_policy_rps"`
	PullIntervalSec        int            `json:"pull_interval_sec"`

	CSVContent string `json:"csv_content"`
	CSVName    string `json:"csv_name"`
	CSVPath    string `json:"csv_path"`

	ScenarioContent   string `json:"scenario_content"`
	ScenarioName      string `json:"scenario_name"`
	UserContextOutput string `json:"user_context_output"`
}

type TunnelStartRequest struct {
	Server      string `json:"server"`
	Port        int    `json:"port"`
	Protocol    string `json:"protocol"`
	DurationSec int    `json:"duration_sec"`
	Parallel    int    `json:"parallel"`
	Bandwidth   string `json:"bandwidth"`
	Reverse     bool   `json:"reverse"`
	Namespace   string `json:"namespace,omitempty"`
	CustomArgs  string `json:"custom_args,omitempty"`
}

type TunnelServerStartRequest struct {
	Port int `json:"port"`
}

type BusinessStartRequest struct {
	Duration           string         `json:"duration"`
	RunMode            string         `json:"run_mode,omitempty"`
	Iterations         int            `json:"iterations"`
	Concurrency        int            `json:"concurrency"`
	RPS                float64        `json:"rps"`
	Timeout            string         `json:"timeout"`
	InsecureTLS        bool           `json:"insecure_tls"`
	KeepAlive          bool           `json:"keep_alive"`
	ConnectionMode     string         `json:"connection_mode,omitempty"`
	FailureSampleLimit int            `json:"failure_sample_limit"`
	WireGuardInterface string         `json:"wireguard_interface"`
	PullIntervalSec    int            `json:"pull_interval_sec"`
	ScenarioContent    string         `json:"scenario_content"`
	ScenarioName       string         `json:"scenario_name"`
	ContextContent     string         `json:"context_content"`
	ContextName        string         `json:"context_name"`
	ScenarioPath       string         `json:"scenario_path"`
	ContextPath        string         `json:"context_path"`
	DebugInterfaceID   string         `json:"debug_interface_id"`
	DebugScenarioID    string         `json:"debug_scenario_id"`
	LoadPlan           *loadplan.Plan `json:"load_plan,omitempty"`
}

type WireGuardClientsBusinessStartRequest struct {
	BusinessStartRequest
	ClientCount          int    `json:"client_count"`
	ClientParallelism    int    `json:"client_parallelism"`
	TokenRefreshSec      int    `json:"token_refresh_sec"`
	CapacityMode         string `json:"capacity_mode,omitempty"`
	ConnectionsPerClient int    `json:"connections_per_client,omitempty"`
}

type WireGuardClientsObserveStartRequest struct {
	ClientCount        int  `json:"client_count"`
	DurationSec        int  `json:"duration_sec"`
	RefreshIntervalSec int  `json:"refresh_interval_sec"`
	HealthIntervalSec  int  `json:"health_interval_sec"`
	HealthSampleSize   int  `json:"health_sample_size"`
	FailureSampleLimit int  `json:"failure_sample_limit"`
	InsecureTLS        bool `json:"insecure_tls"`
}

type MixedStartRequest struct {
	Duration               string             `json:"duration"`
	Concurrency            int                `json:"concurrency"`
	RampUp                 string             `json:"ramp_up"`
	LoadPlan               *loadplan.Plan     `json:"load_plan,omitempty"`
	WorkloadPlan           *workload.Plan     `json:"workload_plan,omitempty"`
	AgentShard             *AgentShardRequest `json:"agent_shard,omitempty"`
	LogMode                string             `json:"log_mode,omitempty"`
	LiveSummaryIntervalSec int                `json:"live_summary_interval_sec,omitempty"`
	CSVContent             string             `json:"csv_content"`
	CSVName                string             `json:"csv_name"`
	Timeout                string             `json:"timeout"`
	Journey                map[string]any     `json:"journey"`
	Control                map[string]any     `json:"control"`
	WireGuard              map[string]any     `json:"wireguard"`
	Business               map[string]any     `json:"business"`
	Thresholds             map[string]any     `json:"thresholds"`
	RealBusiness           map[string]any     `json:"real_business"`
}

type AgentShardRequest struct {
	AgentID     string `json:"agent_id,omitempty"`
	CSVStartRow int    `json:"csv_start_row"`
	CSVEndRow   int    `json:"csv_end_row"`
}

func mixedObservationMode(req MixedStartRequest) string {
	mode := strings.TrimSpace(strings.ToLower(stringFromAny(mapFromAny(req.RealBusiness)["observation_mode"])))
	switch mode {
	case "formal", "sampled", "debug":
		return mode
	default:
		return "formal"
	}
}

func mixedReadySampleLimit(req MixedStartRequest) int {
	switch mixedObservationMode(req) {
	case "debug":
		return 200
	case "sampled":
		return 50
	default:
		return 20
	}
}

func mixedReadyPreflightUsers(req MixedStartRequest) int {
	n := intFromAny(mapFromAny(req.RealBusiness)["ready_preflight_users"])
	if n <= 0 {
		return 10
	}
	if req.Concurrency > 0 && n > req.Concurrency {
		return req.Concurrency
	}
	return n
}

type SeedStartRequest struct {
	ConfigContent   string `json:"config_content"`
	ConfigName      string `json:"config_name"`
	ConfigPath      string `json:"config_path"`
	PullIntervalSec int    `json:"pull_interval_sec"`
}

type WGLoadStartRequest struct {
	URL         string            `json:"url"`
	Method      string            `json:"method"`
	Body        string            `json:"body"`
	Headers     map[string]string `json:"headers"`
	Duration    string            `json:"duration"`
	Concurrency int               `json:"concurrency"`
	Timeout     string            `json:"timeout"`
	Insecure    bool              `json:"insecure"`
	BindIP      string            `json:"bind_ip"`
}

type WireGuardClientsStartRequest struct {
	ClientCount              int     `json:"client_count"`
	NamespacePrefix          string  `json:"namespace_prefix"`
	WireGuardInterfacePrefix string  `json:"wireguard_interface_prefix"`
	ContextContent           string  `json:"context_content"`
	ContextName              string  `json:"context_name"`
	ContextPath              string  `json:"context_path"`
	CleanupPolicy            string  `json:"cleanup_policy"`
	CleanupExisting          bool    `json:"cleanup_existing"`
	TokenRefreshSec          int     `json:"token_refresh_sec,omitempty"`
	InsecureTLS              bool    `json:"insecure_tls,omitempty"`
	ScenarioContent          string  `json:"scenario_content,omitempty"`
	CSVContent               string  `json:"csv_content,omitempty"`
	CSVName                  string  `json:"csv_name,omitempty"`
	RampUpSec                int     `json:"ramp_up_sec,omitempty"`
	ControlHost              string  `json:"control_host,omitempty"`
	ControlPort              int     `json:"control_port,omitempty"`
	ControlPublicKey         string  `json:"control_public_key,omitempty"`
	ControlPeerPublicKey     string  `json:"control_peer_public_key,omitempty"`
	ControlEndpoint          string  `json:"control_endpoint,omitempty"`
	ControlKeyStrategy       string  `json:"control_key_strategy,omitempty"`
	ControlInsecureTLS       bool    `json:"control_insecure_tls,omitempty"`
	ControlTimeoutSec        int     `json:"control_timeout_sec,omitempty"`
	CapacityInitialClients   int     `json:"capacity_initial_clients,omitempty"`
	CapacityStepClients      int     `json:"capacity_step_clients,omitempty"`
	CapacityHoldSec          int     `json:"capacity_hold_sec,omitempty"`
	CapacityMinReadyRate     float64 `json:"capacity_min_ready_rate,omitempty"`
	CapacityMaxFailureRate   float64 `json:"capacity_max_failure_rate,omitempty"`
	PoolTTLHours             float64 `json:"pool_ttl_hours,omitempty"`
	PoolID                   string  `json:"pool_id,omitempty"`
	WeakNetworkRatio         float64 `json:"weak_network_ratio,omitempty"`
	WeakNetworkDelayMs       int     `json:"weak_network_delay_ms,omitempty"`
	WeakNetworkJitterMs      int     `json:"weak_network_jitter_ms,omitempty"`
	WeakNetworkLossPercent   float64 `json:"weak_network_loss_percent,omitempty"`
	WeakNetworkRateKbps      int     `json:"weak_network_rate_kbps,omitempty"`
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
}

const defaultWireGuardPoolTTLHours = 2.0

// WireGuardClientPoolMeta describes a reusable client pool asset owned by one
// Agent. The pool outlives individual jobs: reuse refreshes LastUsedAt, and a
// background sweeper reclaims pools past their TTL.
type WireGuardClientPoolMeta struct {
	PoolID          string    `json:"pool_id"`
	ClientsJobID    string    `json:"clients_job_id"`
	NamespacePrefix string    `json:"namespace_prefix,omitempty"`
	ClientCount     int       `json:"client_count"`
	ReadyClients    int       `json:"ready_clients"`
	CreatedAt       time.Time `json:"created_at"`
	LastUsedAt      time.Time `json:"last_used_at"`
	TTLHours        float64   `json:"ttl_hours"`
	OwnerHistory    string    `json:"owner_history,omitempty"`
	KeepaliveOn     bool      `json:"keepalive_on"`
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

func (m *WireGuardClientPoolMeta) expired(now time.Time) bool {
	if m == nil {
		return true
	}
	ttl := normalizeWireGuardPoolTTLHours(m.TTLHours)
	return !now.Before(m.CreatedAt.Add(time.Duration(ttl * float64(time.Hour))))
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

type StartResponse struct {
	JobID     string `json:"job_id"`
	Status    string `json:"status"`
	Command   string `json:"command"`
	StartedAt string `json:"started_at,omitempty"`
	// Duplicate marks a start that was already accepted under the same request
	// id, so the caller keeps polling the original job instead of adding load.
	Duplicate bool `json:"duplicate,omitempty"`
}

type StatusResponse struct {
	JobID                    string         `json:"job_id"`
	Status                   string         `json:"status"`
	ExitCode                 int            `json:"exit_code"`
	Error                    string         `json:"error,omitempty"`
	OutputDir                string         `json:"output_dir"`
	StartedAt                time.Time      `json:"started_at"`
	FinishedAt               time.Time      `json:"finished_at,omitempty"`
	Command                  string         `json:"command"`
	Logs                     string         `json:"logs"`
	LogLines                 int            `json:"log_lines"`
	LogTail                  int            `json:"log_tail"`
	LogTrimmed               bool           `json:"log_trimmed"`
	SummarySource            string         `json:"summary_source,omitempty"`
	Summary                  map[string]any `json:"summary,omitempty"`
	Iperf3ClientLog          string         `json:"iperf3_client_log,omitempty"`
	Iperf3ClientLogPath      string         `json:"iperf3_client_log_path,omitempty"`
	Iperf3ClientLogTruncated bool           `json:"iperf3_client_log_truncated,omitempty"`
}

type TunnelStatusResponse = StatusResponse

type JobFileResponse struct {
	JobID     string `json:"job_id"`
	Name      string `json:"name"`
	Path      string `json:"path"`
	Content   string `json:"content"`
	Truncated bool   `json:"truncated,omitempty"`
}

const defaultWireGuardPeerPublicKey = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg="

// namespace 业务仅用于客户端可达性验证；默认保守并行，同时给用户可控的上限。
const defaultWireGuardBusinessWorkers = 4
const maxWireGuardBusinessWorkers = 128

var processStartedAt = time.Now()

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

type JobInfo struct {
	JobID      string    `json:"job_id"`
	Status     string    `json:"status"`
	ExitCode   int       `json:"exit_code"`
	StartedAt  time.Time `json:"started_at"`
	FinishedAt time.Time `json:"finished_at,omitempty"`
	OutputDir  string    `json:"output_dir"`
}

type Job struct {
	ID           string
	Status       string
	ExitCode     int
	Error        string
	OutputDir    string
	StartedAt    time.Time
	FinishedAt   time.Time
	Command      string
	LogLines     []string
	Process      *os.Process
	StopReason   string
	Kind         string
	LogMode      string
	TunnelReq    TunnelStartRequest
	Children     []*exec.Cmd
	ParentJobID  string
	ParentJob    *Job
	LastPolledAt time.Time
	mu           sync.Mutex
}

type Server struct {
	loaderBin               string
	businessLoaderBin       string
	seedLoaderBin           string
	wgLoaderBin             string
	workDir                 string
	iperf3Bin               string
	categrafBin             string
	managerURL              string
	managerURLs             []string
	configPath              string
	agentID                 string
	displayName             string
	transport               string
	allowedRoles            []string
	labels                  map[string]string
	monitoring              *monitoringManager
	authToken               string
	authTokenMu             sync.RWMutex
	authTokenPersistMu      sync.Mutex
	authTokenPersistPending string
	authTokenPersistRunning bool
	handler                 http.Handler
	startReservations       map[string]time.Time
	categrafJobs            map[string]*managedCategraf
	// uninstalling guards the one-shot self-uninstall: the destructive part
	// runs in-process, so a second request must not start it again.
	uninstalling atomic.Bool

	// Reverse polling must remain independent from workload and health handlers.
	// The cache is refreshed asynchronously so a blocked health request cannot
	// stop the control-plane heartbeat and make this Agent appear offline.
	reverseSnapshotMu         sync.RWMutex
	reverseSnapshot           map[string]any
	reverseSnapshotAt         time.Time
	reverseSnapshotRefreshing bool
	reverseCommandMu          sync.Mutex
	reverseCommands           map[string]*reverseCommandExecution

	mu          sync.Mutex
	jobs        map[string]*Job
	order       []string
	runtimeJobs map[string]agentRuntimeSnapshot
	mockServer  *managedMockServer
}

// requireAgentLicense is the Agent half of the startup gate. The Agent lives
// in the customer's test environment and frequently runs without a GUI, so it
// must reject an invalid license on its own instead of waiting for the Manager
// to notice. Placed here rather than in parseAgentStartupOptions so -h and the
// existing startup unit tests stay free of license I/O.
func requireAgentLicense(options agentStartupOptions, cfg agentconfig.Config) *license.Claims {
	path := strings.TrimSpace(options.LicensePath)
	if path == "" {
		path = license.PathBeside(options.ConfigPath)
	}
	statePath := filepath.Join(cfg.WorkDir, "license-state.json")
	publicKey, err := license.EmbeddedPublicKey()
	if err != nil {
		log.Fatalf("license check failed: %v", err)
	}
	claims, err := license.Enforce(path, statePath, publicKey, time.Now())
	if err != nil {
		log.Fatalf("license check failed: %v", err)
	}
	log.Printf("license ok id=%s customer=%s valid_until=%s (%d days left)",
		claims.LicenseID, claims.Customer, claims.NotAfter, claims.DaysRemaining(time.Now()))
	return claims
}

func main() {
	options, err := parseAgentStartupOptions(os.Args[1:], os.Stderr)
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		log.Fatalf("invalid Agent configuration: %v", err)
	}
	cfg := options.Config
	requireAgentLicense(options, cfg)
	autoTuneLinuxKernelParameters()
	managerURL := ""
	if len(cfg.Manager.URLs) > 0 {
		managerURL = cfg.Manager.URLs[0]
	}

	if err := os.MkdirAll(cfg.WorkDir, 0o755); err != nil {
		log.Fatalf("mkdir work-dir failed: %v", err)
	}
	resolvedLoaderBin, err := resolveLoaderBin(cfg.Binaries.Loader)
	if err != nil {
		log.Fatalf("loader-bin not found: %v", err)
	}
	resolvedBusinessLoaderBin, err := resolveOptionalBin(cfg.Binaries.BusinessLoader)
	if err != nil {
		log.Printf("business-loader-bin not found: %v", err)
	}
	resolvedSeedLoaderBin, err := resolveOptionalBin(cfg.Binaries.SeedLoader)
	if err != nil {
		log.Printf("seed-loader-bin not found: %v", err)
	}
	resolvedWGLoaderBin, _ := resolveOptionalBin(cfg.Binaries.WGLoader)
	effectiveAuthToken := firstNonEmptyString(cfg.Manager.AuthToken, cfg.Manager.EnrollmentToken)

	s := &Server{
		loaderBin:         resolvedLoaderBin,
		businessLoaderBin: resolvedBusinessLoaderBin,
		seedLoaderBin:     resolvedSeedLoaderBin,
		wgLoaderBin:       resolvedWGLoaderBin,
		workDir:           cfg.WorkDir,
		iperf3Bin:         cfg.Binaries.Iperf3,
		categrafBin:       cfg.Binaries.Categraf,
		managerURL:        managerURL,
		managerURLs:       append([]string(nil), cfg.Manager.URLs...),
		configPath:        options.ConfigPath,
		agentID:           cfg.AgentID,
		displayName:       cfg.DisplayName,
		transport:         cfg.Manager.Transport,
		allowedRoles:      append([]string(nil), cfg.AllowedRoles...),
		labels:            cloneStringMap(cfg.Labels),
		monitoring:        newMonitoringManager(cfg.WorkDir),
		authToken:         effectiveAuthToken,
		jobs:              map[string]*Job{},
		startReservations: map[string]time.Time{},
		runtimeJobs:       map[string]agentRuntimeSnapshot{},
		categrafJobs:      map[string]*managedCategraf{},
	}

	mux := buildAgentMux(s)
	// Wrapped once here so both the real listener and the reverse channel's
	// direct handler calls (reverse_session.go) are covered.
	s.handler = recoverHandler("agent", mux)
	s.startWireGuardPoolSweeper()
	s.startCategrafSweeper()

	log.Printf("quic-remote-agent id=%s transport=%s listening on %s config=%s", s.agentID, s.transport, cfg.Listen, options.ConfigPath)
	if s.transport == agentconfig.TransportReverse {
		go s.startReverseSession(cfg.Manager.InsecureSkipVerify)
	} else {
		go startManagerRegistrationLoop(managerURL, cfg.PublicURL, cfg.Listen, cfg.DisplayName, s.currentAuthToken, cfg.AgentID, cfg.AllowedRoles, cfg.Labels)
	}
	log.Fatal(http.ListenAndServe(cfg.Listen, mux))
}

func buildAgentMux(s *Server) *http.ServeMux {
	mux := http.NewServeMux()
	guard := func(next http.HandlerFunc) http.HandlerFunc { return requireAgentTokenDynamic(s, next) }
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/preflight", guard(s.handlePreflight))
	mux.HandleFunc("/api/self/auth-token", guard(s.handleAuthTokenUpdate))
	mux.HandleFunc("/api/run/start", guard(s.handleStart))
	mux.HandleFunc("/api/run/list", guard(s.handleList))
	mux.HandleFunc("/api/run/", guard(s.handleRun))
	mux.HandleFunc("/api/seed/start", guard(s.handleSeedStart))
	mux.HandleFunc("/api/seed/", guard(s.handleSeedRun))
	mux.HandleFunc("/api/business/start", guard(s.handleBusinessStart))
	mux.HandleFunc("/api/business/", guard(s.handleBusinessRun))
	mux.HandleFunc("/api/mixed/start", guard(s.handleMixedStart))
	mux.HandleFunc("/api/mixed/", guard(s.handleMixedRun))
	mux.HandleFunc("/api/wg/start", guard(s.handleWGLoadStart))
	mux.HandleFunc("/api/wg/", guard(s.handleWGLoadRun))
	mux.HandleFunc("/api/wireguard/clients/start", guard(s.handleWireGuardClientsStart))
	mux.HandleFunc("/api/wireguard/clients/", guard(s.handleWireGuardClientsRun))
	mux.HandleFunc("/api/wireguard/pools", guard(s.handleWireGuardPools))
	mux.HandleFunc("/api/wireguard/pools/", guard(s.handleWireGuardPoolRun))
	mux.HandleFunc("/api/tunnel/iperf3/start", guard(s.handleTunnelIperfStart))
	mux.HandleFunc("/api/tunnel/iperf3/server/start", guard(s.handleTunnelIperfServerStart))
	mux.HandleFunc("/api/tunnel/iperf3/", guard(s.handleTunnelIperfRun))
	mux.HandleFunc("/api/monitor/runs/start", guard(s.handleMonitoringStart))
	mux.HandleFunc("/api/monitor/runs", guard(s.handleMonitoringRuns))
	mux.HandleFunc("/api/monitor/runs/", s.handleMonitoringRun)
	mux.HandleFunc("/api/monitor/categraf/start", guard(s.handleCategrafStart))
	mux.HandleFunc("/api/monitor/categraf/stop", guard(s.handleCategrafStop))
	mux.HandleFunc("/api/monitor/categraf/status", guard(s.handleCategrafStatus))
	mux.HandleFunc("/api/diag/collect", guard(handleDiagCollect))
	mux.HandleFunc("/api/mock/start", guard(s.handleMockStart))
	mux.HandleFunc("/api/mock/status", guard(s.handleMockStatus))
	mux.HandleFunc("/api/mock/stop", guard(s.handleMockStop))
	mux.HandleFunc("/api/self/update/preflight", guard(s.handleSelfUpdatePreflight))
	mux.HandleFunc("/api/self/update", guard(s.handleSelfUpdate))
	mux.HandleFunc("/api/self/uninstall", guard(s.handleSelfUninstall))
	return mux
}

func cloneStringMap(values map[string]string) map[string]string {
	result := make(map[string]string, len(values))
	for key, value := range values {
		result[key] = value
	}
	return result
}

func requireAgentToken(token string, next http.HandlerFunc) http.HandlerFunc {
	token = strings.TrimSpace(token)
	return func(w http.ResponseWriter, r *http.Request) {
		if token == "" || r.Method == http.MethodOptions {
			next(w, r)
			return
		}
		if r.Header.Get("X-Agent-Token") != token {
			applyCORS(w)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "agent token required or invalid"})
			return
		}
		next(w, r)
	}
}

func requireAgentTokenDynamic(server *Server, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := server.currentAuthToken()
		if token == "" || r.Method == http.MethodOptions {
			next(w, r)
			return
		}
		if r.Header.Get("X-Agent-Token") != token {
			applyCORS(w)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "agent token required or invalid"})
			return
		}
		next(w, r)
	}
}

func (s *Server) currentAuthToken() string {
	s.authTokenMu.RLock()
	defer s.authTokenMu.RUnlock()
	return s.authToken
}

func (s *Server) updateAuthToken(value string) {
	s.authTokenMu.Lock()
	s.authToken = strings.TrimSpace(value)
	s.authTokenMu.Unlock()
}

func (s *Server) handleAuthTokenUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		AuthToken string `json:"auth_token"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	token := strings.TrimSpace(req.AuthToken)
	if token == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "auth_token is required"})
		return
	}
	s.updateAuthToken(token)
	s.requestAuthTokenPersistence(token)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Agent Token 已更新"})
}

// Keep token persistence out of the reverse poll loop. Disk stalls must not
// stop heartbeats, and repeated token responses collapse into one worker.
func (s *Server) requestAuthTokenPersistence(token string) {
	token = strings.TrimSpace(token)
	if token == "" || strings.TrimSpace(s.configPath) == "" {
		return
	}
	s.authTokenPersistMu.Lock()
	s.authTokenPersistPending = token
	if s.authTokenPersistRunning {
		s.authTokenPersistMu.Unlock()
		return
	}
	s.authTokenPersistRunning = true
	s.authTokenPersistMu.Unlock()
	go func() {
		for {
			s.authTokenPersistMu.Lock()
			pending := s.authTokenPersistPending
			if pending == "" {
				s.authTokenPersistRunning = false
				s.authTokenPersistMu.Unlock()
				return
			}
			s.authTokenPersistPending = ""
			s.authTokenPersistMu.Unlock()
			cfg, found, err := agentconfig.Load(s.configPath)
			if err == nil && found {
				cfg.Manager.AuthToken = pending
				if saveErr := agentconfig.Save(s.configPath, cfg); saveErr != nil {
					log.Printf("persist issued Agent token failed: %v", saveErr)
				}
			} else if err != nil {
				log.Printf("load Agent config for issued token failed: %v", err)
			}
		}
	}()
}

func (s *Server) handleSelfUpdate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	_ = decodeJSON(r.Body, &req)
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required; agent was not started with -manager-url"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	jobID := "self-update-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	job := &Job{
		ID:        jobID,
		Status:    "running",
		ExitCode:  -1,
		StartedAt: time.Now(),
		Command:   "self-update via " + managerURL,
		Kind:      "self_update",
		LogMode:   "debug",
		LogLines:  []string{fmt.Sprintf("self update job started: %s", jobID)},
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	go s.runSelfUpdateJob(job, managerURL)
	writeJSON(w, http.StatusOK, StartResponse{JobID: job.ID, Status: job.Status, Command: job.Command})
}

func (s *Server) handleSelfUpdatePreflight(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(managerURL + "/api/bundle/info")
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": err.Error()})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": fmt.Sprintf("bundle info HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))})
		return
	}
	var info struct {
		BundleVersion  string         `json:"bundle_version"`
		BundleReady    bool           `json:"bundle_ready"`
		BundleManifest map[string]any `json:"bundle_manifest"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": "invalid bundle info: " + err.Error()})
		return
	}
	revision, _ := info.BundleManifest["bundle_revision"].(string)
	revision = strings.TrimSpace(revision)
	if !info.BundleReady || !releaseVersionAtLeast(info.BundleVersion, agentVersion) || revision == "" {
		writeJSON(w, http.StatusConflict, map[string]any{"reachable": false, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision, "error": "manager bundle is incomplete or older than this Agent release"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reachable": true, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision})
}

func releaseVersionAtLeast(version, minimum string) bool {
	parse := func(value string) []int {
		value = strings.TrimPrefix(strings.TrimSpace(value), "v")
		parts := strings.Split(value, ".")
		result := make([]int, len(parts))
		for i, part := range parts {
			result[i], _ = strconv.Atoi(part)
		}
		return result
	}
	actualParts, minimumParts := parse(version), parse(minimum)
	length := maxInt(len(actualParts), len(minimumParts))
	for i := 0; i < length; i++ {
		actual, required := 0, 0
		if i < len(actualParts) {
			actual = actualParts[i]
		}
		if i < len(minimumParts) {
			required = minimumParts[i]
		}
		if actual != required {
			return actual > required
		}
	}
	return true
}

func (s *Server) runSelfUpdateJob(job *Job, managerURL string) {
	jobDir := filepath.Join(s.workDir, job.ID)
	outputDir := filepath.Join(jobDir, "output")
	_ = os.MkdirAll(outputDir, 0o755)
	job.mu.Lock()
	job.OutputDir = outputDir
	job.mu.Unlock()
	installURL := managerURL + "/api/bundle/install.sh"
	appendJobLog(job, "starting self update from "+installURL)
	if runtime.GOOS == "linux" {
		unit, err := scheduleLinuxSelfUpdate(job, installURL, outputDir)
		if err != nil {
			job.mu.Lock()
			job.FinishedAt = time.Now()
			job.Status = "failed"
			job.ExitCode = 1
			job.Error = err.Error()
			job.mu.Unlock()
			return
		}
		job.mu.Lock()
		job.FinishedAt = time.Now()
		job.Status = "done"
		job.ExitCode = 0
		job.mu.Unlock()
		// systemd 单元是异步执行的：schedule 成功只代表「已排队」，脚本有没有真的
		// 跑起来完全无从得知。之前这里直接收工，单元静默失败时 GUI 只能空等 2 分钟
		// 然后报一个没有原因的超时。这里等一下日志落盘，拿不到就把 systemd 的现场
		// （status/journal）抓回来写进任务，让失败立刻可见、可诊断。
		if !verifyDetachedSelfUpdateStart(job, unit, filepath.Join(outputDir, "self-update.log"), detachedSelfUpdateStartGrace) {
			return
		}
		// 脚本跑起来之后还要继续盯到它收尾：日志一旦开始写，任何后续失败
		// （curl 失败、脚本退出码非 0、服务没被重启）都不会再被 systemd-run 反馈
		// 回来，任务会永久停在 done，GUI 只能等满窗口报一个没有原因的超时。
		watchDetachedSelfUpdateResult(job, filepath.Join(outputDir, "self-update.log"), detachedSelfUpdateWatchTimeout, detachedSelfUpdateRestartGrace)
		return
	}
	shell := "sh"
	args := []string{"-c", fmt.Sprintf("curl -fsSL %s | bash", shellQuote(installURL))}
	if runtime.GOOS == "windows" {
		shell = "powershell"
		args = []string{"-NoProfile", "-Command", fmt.Sprintf("iwr -UseBasicParsing '%s' | iex", strings.ReplaceAll(installURL, "'", "''"))}
	}
	cmd := exec.Command(shell, args...)
	applyHiddenProcess(cmd)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		_ = os.WriteFile(filepath.Join(outputDir, "self-update.log"), out, 0o644)
		for _, line := range strings.Split(strings.TrimRight(string(out), "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				appendJobLog(job, line)
			}
		}
	}
	job.mu.Lock()
	job.FinishedAt = time.Now()
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.mu.Unlock()
}

func scheduleLinuxSelfUpdate(job *Job, installURL, outputDir string) (string, error) {
	if _, err := exec.LookPath("systemd-run"); err != nil {
		return "", fmt.Errorf("systemd-run not found; self update must run outside quic-remote-agent service, please run manually: curl -fsSL %s | sudo bash", installURL)
	}
	logPath := filepath.Join(outputDir, "self-update.log")
	scriptPath := filepath.Join(outputDir, "self-update.sh")
	script := fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail
rc=0
{
  echo "self update started at $(date -Is)"
  echo "install url: %s"
  curl -fsSL %s | bash || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "self update finished at $(date -Is)"
  else
    echo "self update FAILED with exit code $rc"
  fi
} >> %s 2>&1
exit "$rc"
`, installURL, shellQuote(installURL), shellQuote(logPath))
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		return "", err
	}
	unit := strings.NewReplacer(":", "-", ".", "-", "_", "-").Replace(job.ID)
	appendJobLog(job, "scheduling detached systemd update unit: "+unit)
	cmd := exec.Command("systemd-run", "--unit", unit, "--collect", "/bin/bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(string(out), "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				appendJobLog(job, line)
			}
		}
	}
	if err != nil {
		return "", fmt.Errorf("schedule systemd self update failed: %w", err)
	}
	appendJobLog(job, "self update has been scheduled; quic-remote-agent may restart shortly")
	appendJobLog(job, "detached update log: "+logPath)
	return unit, nil
}

// detachedSelfUpdateStartGrace is how long we wait for the detached update unit
// to actually start writing its log before declaring the update dead.
const detachedSelfUpdateStartGrace = 20 * time.Second

// detachedSelfUpdateWatchTimeout bounds how long we keep watching the detached
// unit for a terminal marker. On a healthy update this goroutine dies long
// before it with the Agent process, so the budget only ever costs anything when
// the install is genuinely still running or genuinely stuck.
const detachedSelfUpdateWatchTimeout = 10 * time.Minute

// detachedSelfUpdatePollInterval is how often the detached log is re-read.
const detachedSelfUpdatePollInterval = 2 * time.Second

// detachedSelfUpdateRestartGrace is the quiet period between seeing the install
// script finish and concluding this process was not restarted. `systemctl
// restart` blocks until the service has stopped, and the script only prints its
// finishing line after the restart, so a surviving process is not a race -- the
// grace is belt and braces for a slow supervisor.
const detachedSelfUpdateRestartGrace = 10 * time.Second

// verifyDetachedSelfUpdateStart closes the gap between "systemd-run accepted the
// unit" and "the install script is actually running". When the script never
// starts, the job used to stay "done" forever, so the GUI had nothing to report
// but a two-minute timeout with no reason; here the unit's systemd state is
// captured into the job instead, and the job is flipped to failed.
//
// It reports whether the unit started, because starting is only the beginning:
// see watchDetachedSelfUpdateResult for what happens next.
func verifyDetachedSelfUpdateStart(job *Job, unit, logPath string, grace time.Duration) bool {
	deadline := time.Now().Add(grace)
	for time.Now().Before(deadline) {
		if info, err := os.Stat(logPath); err == nil && info.Size() > 0 {
			appendJobLog(job, fmt.Sprintf("detached update started writing log (%d bytes)", info.Size()))
			return true
		}
		time.Sleep(300 * time.Millisecond)
	}

	detail := fmt.Sprintf("detached update did not start within %s: no output at %s", grace, logPath)
	if out, err := exec.Command("systemctl", "status", unit, "--no-pager", "-l", "-n", "20").CombinedOutput(); err != nil {
		detail += fmt.Sprintf(" [systemctl status failed: %v]", err)
	} else if trimmed := strings.TrimSpace(string(out)); trimmed != "" {
		detail += "\n" + trimmed
	} else {
		detail += " [systemctl status returned nothing; unit is gone or was never started]"
	}
	job.mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = fmt.Sprintf("detached self update did not start within %s", grace)
	job.mu.Unlock()
	appendJobLog(job, "detached self update verification failed: "+detail)
	log.Printf("[self-update] %s: %s", job.ID, detail)
	return false
}

// watchDetachedSelfUpdateResult keeps tracking the detached install once it has
// started. systemd-run --collect tells us nothing after the hand-off, so the job
// used to stay "done" forever: an install that failed, or that completed without
// ever restarting the Agent, was indistinguishable from one still in flight, and
// the GUI could only burn its whole polling window and report a bare timeout.
//
// The script now writes a terminal marker, and this turns it into a job status
// the GUI can act on while the Agent process is still alive to report it. On the
// success path the Agent is restarted out from under us and this goroutine dies
// with it -- which is exactly the outcome the GUI is polling for -- so only the
// surviving (broken) cases reach the branches below.
func watchDetachedSelfUpdateResult(job *Job, logPath string, timeout, restartGrace time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		outcome, ok := detachedUpdateOutcome(logPath)
		if ok {
			finishDetachedSelfUpdate(job, logPath, outcome, restartGrace)
			return
		}
		time.Sleep(detachedSelfUpdatePollInterval)
	}
	job.mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = fmt.Sprintf("detached self update produced no outcome within %s", timeout)
	job.mu.Unlock()
	appendJobLog(job, fmt.Sprintf("detached self update produced no outcome within %s; log: %s", timeout, logPath))
	appendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update produced no outcome within %s", job.ID, timeout)
}

// detachedUpdateOutcome reads the terminal marker the generated script writes.
// A failure marker is authoritative; a finishing marker only means the script
// ran to completion, which still has to be checked against this process.
func detachedUpdateOutcome(logPath string) (string, bool) {
	content := readTextFile(logPath)
	if line := lastMatchingLine(content, "self update FAILED with exit code"); line != "" {
		return "failed: " + line, true
	}
	if line := lastMatchingLine(content, "self update finished at"); line != "" {
		return "finished: " + line, true
	}
	return "", false
}

// finishDetachedSelfUpdate resolves a terminal marker into a job status.
func finishDetachedSelfUpdate(job *Job, logPath, outcome string, restartGrace time.Duration) {
	if strings.HasPrefix(outcome, "failed: ") {
		detail := strings.TrimPrefix(outcome, "failed: ")
		job.mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = detail
		job.mu.Unlock()
		appendJobLog(job, "detached self update reported failure: "+detail)
		appendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
		log.Printf("[self-update] %s: %s", job.ID, detail)
		return
	}

	// The script prints its finishing line after `systemctl restart`, which has
	// already stopped this process by then. Surviving it means the running Agent
	// was never replaced: the binary on disk may be new but this process still
	// reports the old version, which is precisely the state the GUI would wait
	// out its full window for.
	time.Sleep(restartGrace)
	job.mu.Lock()
	job.Status = "failed"
	job.ExitCode = 1
	job.Error = "detached self update completed but the running Agent process was not restarted"
	job.mu.Unlock()
	appendJobLog(job, "detached self update finished but this Agent process survived; the service was not restarted")
	appendJobLog(job, "detached update log tail: "+tailLines(readTextFile(logPath), 40))
	log.Printf("[self-update] %s: detached self update finished but the Agent process was not restarted", job.ID)
}

func readTextFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return string(data)
}

func lastMatchingLine(content, marker string) string {
	result := ""
	for _, line := range strings.Split(content, "\n") {
		if strings.Contains(line, marker) {
			result = strings.TrimSpace(line)
		}
	}
	return result
}

func tailLines(content string, count int) string {
	lines := strings.Split(strings.TrimRight(content, "\r\n"), "\n")
	if len(lines) > count {
		lines = lines[len(lines)-count:]
	}
	return strings.Join(lines, "\n")
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

func startManagerRegistrationLoop(managerURL, publicURL, listen, agentName string, authToken func() string, agentID string, allowedRoles []string, labels map[string]string) {
	managerURL = strings.TrimRight(strings.TrimSpace(managerURL), "/")
	if managerURL == "" {
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	baseURL, host, port := agentPublicEndpoint(publicURL, listen)
	if baseURL == "" || host == "" || port == 0 {
		log.Printf("agent self registration disabled: cannot infer public endpoint from listen=%q public-url=%q", listen, publicURL)
		return
	}
	if strings.TrimSpace(agentName) == "" {
		if hn, err := os.Hostname(); err == nil && strings.TrimSpace(hn) != "" {
			agentName = strings.TrimSpace(hn)
		} else {
			agentName = host
		}
	}

	client := &http.Client{Timeout: 5 * time.Second}
	registerURL := managerURL + "/api/agent/register"
	refreshURL := managerURL + "/api/agent/refresh"
	payload := map[string]any{
		"id":            firstNonEmptyString(strings.TrimSpace(agentID), fmt.Sprintf("%s:%d", host, port)),
		"name":          agentName,
		"display_name":  agentName,
		"host":          host,
		"agent_port":    port,
		"base_url":      baseURL,
		"version":       agentVersion,
		"transport":     agentconfig.TransportDirect,
		"allowed_roles": append([]string(nil), allowedRoles...),
		"labels":        cloneStringMap(labels),
	}
	attempt := 0
	for {
		attempt++
		if token := strings.TrimSpace(authToken()); token != "" {
			payload["auth_token"] = token
		} else {
			delete(payload, "auth_token")
		}
		if err := postRegistration(client, registerURL, payload); err != nil {
			log.Printf("agent self registration failed attempt=%d manager=%s error=%v", attempt, managerURL, err)
		} else {
			log.Printf("agent self registered to manager=%s base_url=%s", managerURL, baseURL)
			// The body must be closed, otherwise this loop leaks a connection
			// and its read loop every cycle for the life of the process.
			if resp, refreshErr := client.Get(refreshURL); refreshErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
				_ = resp.Body.Close()
			}
			// A successful registration resets the backoff, so a Manager
			// restart is picked up at the fast cadence again.
			attempt = 0
			time.Sleep(15 * time.Second)
			continue
		}
		if attempt < 12 {
			time.Sleep(5 * time.Second)
		} else {
			time.Sleep(1 * time.Minute)
		}
	}
}

func postRegistration(client *http.Client, registerURL string, payload map[string]any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	resp, err := client.Post(registerURL, "application/json", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	return nil
}

func agentPublicEndpoint(publicURL, listen string) (baseURL string, host string, port int) {
	publicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if publicURL != "" {
		u, err := urlParse(publicURL)
		if err == nil && u.Hostname() != "" {
			p, _ := strconv.Atoi(u.Port())
			if p == 0 {
				if u.Scheme == "https" {
					p = 443
				} else {
					p = 80
				}
			}
			return publicURL, u.Hostname(), p
		}
	}
	port = listenPort(listen)
	if port == 0 {
		port = 18080
	}
	host = firstNonLoopbackIPv4()
	if host == "" {
		host = "127.0.0.1"
	}
	return fmt.Sprintf("http://%s:%d", host, port), host, port
}

func urlParse(raw string) (*url.URL, error) {
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		raw = "http://" + raw
	}
	return url.Parse(raw)
}

func listenPort(listen string) int {
	_, portText, err := net.SplitHostPort(listen)
	if err != nil {
		if strings.HasPrefix(listen, ":") {
			portText = strings.TrimPrefix(listen, ":")
		} else {
			return 0
		}
	}
	port, _ := strconv.Atoi(portText)
	return port
}

func firstNonLoopbackIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip4 := ip.To4(); ip4 != nil && !ip4.IsLoopback() {
				return ip4.String()
			}
		}
	}
	return ""
}

func resolveLoaderBin(configured string) (string, error) {
	candidates := []string{configured}
	if runtime.GOOS == "windows" && filepath.Ext(configured) == "" {
		candidates = append(candidates, configured+".exe")
	}
	if filepath.Base(configured) == configured || strings.HasPrefix(configured, "."+string(os.PathSeparator)) {
		if exe, err := os.Executable(); err == nil {
			dir := filepath.Dir(exe)
			base := filepath.Base(configured)
			candidates = append(candidates, filepath.Join(dir, base))
			if runtime.GOOS == "windows" && filepath.Ext(base) == "" {
				candidates = append(candidates, filepath.Join(dir, base+".exe"))
			}
		}
	}
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("%s", configured)
}

func resolveOptionalBin(configured string) (string, error) {
	resolved, err := resolveLoaderBin(configured)
	if err == nil {
		return resolved, nil
	}
	if exe, exeErr := os.Executable(); exeErr == nil {
		dir := filepath.Dir(exe)
		for _, name := range []string{"business-loader", "business-loader.exe"} {
			candidate := filepath.Join(dir, name)
			if runtime.GOOS != "windows" && strings.HasSuffix(candidate, ".exe") {
				continue
			}
			if _, statErr := os.Stat(candidate); statErr == nil {
				return candidate, nil
			}
			toolCandidate := filepath.Join(dir, "tools", name)
			if runtime.GOOS != "windows" && strings.HasSuffix(toolCandidate, ".exe") {
				continue
			}
			if _, statErr := os.Stat(toolCandidate); statErr == nil {
				return toolCandidate, nil
			}
		}
	}
	return "", err
}

func splitCommandLineArgs(s string) []string {
	var args []string
	var current strings.Builder
	inQuote := rune(0)
	for _, r := range s {
		switch {
		case r == '"' || r == '\'':
			if inQuote == r {
				inQuote = 0
			} else if inQuote == 0 {
				inQuote = r
			} else {
				current.WriteRune(r)
			}
		case unicode.IsSpace(r) && inQuote == 0:
			if current.Len() > 0 {
				args = append(args, current.String())
				current.Reset()
			}
		default:
			current.WriteRune(r)
		}
	}
	if current.Len() > 0 {
		args = append(args, current.String())
	}
	return args
}

func (s *Server) handleTunnelIperfStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req TunnelStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateTunnelStart(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "tunnel-", "tunnel-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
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

	args := buildIperf3ClientArgs(req)

	iperf3 := s.resolveIperf3()
	if !iperf3.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3.Error})
		return
	}

	ns := strings.TrimSpace(req.Namespace)
	var cmd *exec.Cmd
	var displayCmd string
	if ns != "" && runtime.GOOS == "linux" {
		fullArgs := append([]string{"netns", "exec", ns, iperf3.Path}, args...)
		cmd = exec.Command("ip", fullArgs...)
		displayCmd = buildCommandLine("ip", fullArgs)
	} else {
		cmd = exec.Command(iperf3.Path, args...)
		displayCmd = buildCommandLine(iperf3.Path, args)
	}
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)

	stdoutPath := filepath.Join(outputDir, "iperf3.json")
	stdoutFile, err := os.Create(stdoutPath)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	cmd.Stdout = stdoutFile

	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   displayCmd,
		LogLines:  make([]string, 0, 128),
		Kind:      "tunnel_iperf3",
		TunnelReq: req,
	}

	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()

	if err := cmd.Start(); err != nil {
		_ = stdoutFile.Close()
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 start failed: " + err.Error()})
		return
	}

	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()

	go s.streamLogs(job, stderr, "[ERR] ")
	go func() {
		s.waitCommand(job, cmd)
		_ = stdoutFile.Close()
		if job.Kind == "tunnel_iperf3" {
			s.enrichTunnelFailure(job)
		}
	}()

	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

func buildIperf3ClientArgs(req TunnelStartRequest) []string {
	args := []string{
		"--json-stream",
		"--forceflush",
		"-i", "1",
		"-c", req.Server,
		"-p", fmt.Sprintf("%d", req.Port),
		"-t", fmt.Sprintf("%d", req.DurationSec),
	}
	if req.Protocol == "udp" {
		bw := req.Bandwidth
		if strings.TrimSpace(bw) == "" {
			bw = "100M"
		}
		args = append(args, "-u", "-b", bw)
		custom := req.CustomArgs
		if !strings.Contains(custom, "-l") && !strings.Contains(custom, "--length") {
			args = append(args, "-l", "1280")
		}
		// 客户端 interval 只有发送侧数据；每秒接收侧丢包/Jitter 只在服务端控制台。
		// --get-server-output 让 iperf3 在 end 前追加 server_output_text 事件，
		// 界面据此还原丢包率与 Jitter 的秒级时序曲线。
		if !strings.Contains(custom, "get-server-output") {
			args = append(args, "--get-server-output")
		}
	}
	if req.Parallel > 1 && req.Protocol != "udp" {
		args = append(args, "-P", fmt.Sprintf("%d", req.Parallel))
	}
	if req.Reverse && req.Protocol != "udp" {
		args = append(args, "-R")
	}
	if strings.TrimSpace(req.CustomArgs) != "" {
		args = append(args, splitCommandLineArgs(req.CustomArgs)...)
	}
	return args
}

func (s *Server) handleTunnelIperfServerStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req TunnelServerStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if req.Port <= 0 {
		req.Port = 5201
	}
	iperf3 := s.resolveIperf3()
	if !iperf3.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3.Error})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "tunnel-server-", "tunnel-server-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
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
	args := []string{"-s", "-p", fmt.Sprintf("%d", req.Port), "--forceflush"}
	cmd := exec.Command(iperf3.Path, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   buildCommandLine(iperf3.Path, args),
		LogLines:  make([]string, 0, 128),
		Kind:      "tunnel_iperf3_server",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	if err := cmd.Start(); err != nil {
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 server start failed: " + err.Error()})
		return
	}
	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()
	go s.streamLogs(job, stdout, "[OUT] ")
	go s.streamLogs(job, stderr, "[ERR] ")
	if err := waitForTCPListener(req.Port, 3*time.Second); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		errorDetail := "iperf3 server did not become ready: " + err.Error()
		job.mu.Lock()
		job.Status = "failed"
		job.Error = errorDetail
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": errorDetail})
		return
	}
	go s.waitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

func waitForTCPListener(port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	var lastErr error
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp", address, 150*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return nil
		}
		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("listener %s unavailable: %w", address, lastErr)
}

func (s *Server) handleTunnelIperfRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/tunnel/iperf3/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) < 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id := parts[0]
	action := strings.Join(parts[1:], "/")

	s.mu.Lock()
	job := s.jobs[id]
	s.mu.Unlock()
	if job == nil || (job.Kind != "tunnel_iperf3" && job.Kind != "tunnel_iperf3_server") {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "tunnel job not found"})
		return
	}

	if action == "stop" {
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		job.mu.Lock()
		p := job.Process
		status := job.Status
		job.mu.Unlock()
		if status != "running" || p == nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
			return
		}
		if err := p.Kill(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		job.mu.Lock()
		job.Status = "stopping"
		job.StopReason = "stopped by user"
		job.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopping"})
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

	resp := TunnelStatusResponse{}
	job.mu.Lock()
	resp.JobID = job.ID
	resp.Status = job.Status
	resp.ExitCode = job.ExitCode
	resp.Error = job.Error
	resp.OutputDir = job.OutputDir
	resp.StartedAt = job.StartedAt
	resp.FinishedAt = job.FinishedAt
	resp.Command = job.Command
	logs, totalLogLines, logTail, logTrimmed := jobLogTail(job.LogLines, r)
	resp.Logs = logs
	resp.LogLines = totalLogLines
	resp.LogTail = logTail
	resp.LogTrimmed = logTrimmed
	req := job.TunnelReq
	job.mu.Unlock()

	if job.Kind == "tunnel_iperf3" {
		resp.Summary = readIperf3Summary(job.OutputDir, req)
		if resp.Summary != nil {
			resp.SummarySource = "iperf3.json"
		}
		if isTerminalStatus(resp.Status) {
			clientLog, clientLogPath, truncated := readIperf3ClientLog(job.OutputDir, 32*1024*1024)
			resp.Iperf3ClientLog = clientLog
			resp.Iperf3ClientLogPath = clientLogPath
			resp.Iperf3ClientLogTruncated = truncated
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	applyCORS(w)
	bundleRevision, bundleBuiltAt := installedBundleMetadata()
	iperf3 := s.resolveIperf3()
	ipPath, ipErr := exec.LookPath("ip")
	wgPath, wgErr := exec.LookPath("wg")
	curlPath, curlErr := exec.LookPath("curl")
	namespaceSupported := runtime.GOOS == "linux" && ipErr == nil && wgErr == nil
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	s.mu.Lock()
	totalJobs := len(s.jobs)
	runningJobs := 0
	for _, job := range s.jobs {
		job.mu.Lock()
		if job.Status == "running" || job.Status == "starting" || job.Status == "stopping" {
			runningJobs++
		}
		job.mu.Unlock()
	}
	s.mu.Unlock()
	host := agentcapacity.CollectHost(namespaceSupported)
	runtimeState := s.currentAgentRuntime(host.CPUCount, runningJobs)
	capacity := agentcapacity.Evaluate(host, runtimeState, agentcapacity.Request{})
	capabilities, capabilityStatus := s.detectedCapabilities(namespaceSupported, iperf3)
	categrafPath, categrafErr := s.resolveCategraf()
	_, categrafFingerprint := s.managedCategrafFingerprint()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                      true,
		"service":                 "quic-remote-agent",
		"agent_id":                s.agentID,
		"display_name":            s.displayName,
		"transport":               s.transport,
		"manager_urls":            append([]string(nil), s.managerURLs...),
		"capabilities":            capabilities,
		"capability_status":       capabilityStatus,
		"allowed_roles":           append([]string(nil), s.allowedRoles...),
		"labels":                  cloneStringMap(s.labels),
		"version":                 agentVersion,
		"bundle_revision":         bundleRevision,
		"bundle_built_at":         bundleBuiltAt,
		"pid":                     os.Getpid(),
		"os":                      runtime.GOOS,
		"arch":                    runtime.GOARCH,
		"cpu_num":                 runtime.NumCPU(),
		"goroutines":              runtime.NumGoroutine(),
		"uptime_sec":              int64(time.Since(processStartedAt).Seconds()),
		"started_at":              processStartedAt.Format(time.RFC3339),
		"mem_alloc_mb":            float64(mem.Alloc) / 1024 / 1024,
		"mem_sys_mb":              float64(mem.Sys) / 1024 / 1024,
		"jobs_total":              totalJobs,
		"jobs_running":            runningJobs,
		"host_metrics":            host,
		"capacity":                capacity,
		"agent_validity":          capacity,
		"business_loader":         strings.TrimSpace(s.businessLoaderBin) != "",
		"business_loader_path":    s.businessLoaderBin,
		"namespace_business_pool": true,
		"client_runtime":          "namespace_quic_worker_pool_v2",
		"seed_loader":             strings.TrimSpace(s.seedLoaderBin) != "",
		"seed_loader_path":        s.seedLoaderBin,
		"wg_loader":               strings.TrimSpace(s.wgLoaderBin) != "",
		"wg_loader_path":          s.wgLoaderBin,
		"mixed_journey":           true,
		"real_business":           true,
		"namespace_mode":          namespaceSupported,
		"ip_cmd_path":             ipPath,
		"ip_cmd_error":            errorText(ipErr),
		"wg_cmd_path":             wgPath,
		"wg_cmd_error":            errorText(wgErr),
		"curl_cmd_path":           curlPath,
		"curl_cmd_error":          errorText(curlErr),
		"categraf_available":      categrafPath != "",
		"categraf_path":           categrafPath,
		"categraf_error":          errorText(categrafErr),
		"categraf_fingerprint":    categrafFingerprint,
		"iperf3_available":        iperf3.Available,
		"iperf3_path":             iperf3.Path,
		"iperf3_source":           iperf3.Source,
		"iperf3_version":          iperf3.Version,
		"iperf3_error":            iperf3.Error,
		"time":                    time.Now().Format(time.RFC3339),
	})
}

func (s *Server) detectedCapabilities(namespaceSupported bool, iperf3 Iperf3Info) ([]string, map[string]map[string]any) {
	status := map[string]map[string]any{}
	set := func(name string, available bool, detail map[string]any) {
		if detail == nil {
			detail = map[string]any{}
		}
		detail["available"] = available
		status[name] = detail
	}
	set("control_load", strings.TrimSpace(s.loaderBin) != "", map[string]any{"path": s.loaderBin})
	set("business_load", strings.TrimSpace(s.businessLoaderBin) != "", map[string]any{"path": s.businessLoaderBin})
	set("client_runtime", true, map[string]any{"runtime": "namespace_quic_worker_pool_v2"})
	set("wireguard_namespace", namespaceSupported, nil)
	set("resource_prometheus", s.monitoring != nil, nil)
	categrafPath, categrafErr := s.resolveCategraf()
	set("resource_categraf_managed", categrafPath != "", map[string]any{"path": categrafPath, "error": errorText(categrafErr)})
	set("iperf3_client", iperf3.Available, map[string]any{"version": iperf3.Version, "path": iperf3.Path})
	set("iperf3_server", iperf3.Available, map[string]any{"version": iperf3.Version, "path": iperf3.Path})
	set("reverse_channel", s.transport == agentconfig.TransportReverse, nil)
	set("self_update", strings.TrimSpace(s.managerURL) != "", nil)
	capabilities := make([]string, 0, len(status))
	for name, item := range status {
		if available, _ := item["available"].(bool); available {
			capabilities = append(capabilities, name)
		}
	}
	sort.Strings(capabilities)
	return capabilities, status
}

func (s *Server) resolveCategraf() (string, error) {
	if configured := strings.TrimSpace(s.categrafBin); configured != "" {
		if _, err := os.Stat(configured); err == nil {
			return configured, nil
		} else {
			return configured, err
		}
	}
	// A previously deployed managed release survives an Agent restart, but
	// categrafBin only holds an install performed by this process. Rediscover it
	// so the manager is not forced to resend the whole archive.
	if managed, _ := s.managedCategrafFingerprint(); managed != "" {
		return managed, nil
	}
	path, err := exec.LookPath("categraf")
	if err != nil {
		return "", err
	}
	return path, nil
}

func (s *Server) handlePreflight(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req agentcapacity.Request
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	assessment := s.assessAgentCapacity(req)
	status := http.StatusOK
	if assessment.Status == agentcapacity.StatusInvalid {
		status = http.StatusUnprocessableEntity
	}
	writeJSON(w, status, assessment)
}

func (s *Server) assessAgentCapacity(req agentcapacity.Request) agentcapacity.Assessment {
	namespaceSupported := false
	if runtime.GOOS == "linux" {
		_, ipErr := exec.LookPath("ip")
		_, wgErr := exec.LookPath("wg")
		namespaceSupported = ipErr == nil && wgErr == nil
	}
	s.mu.Lock()
	runningJobs := 0
	for _, job := range s.jobs {
		job.mu.Lock()
		if job.Status == "running" || job.Status == "starting" || job.Status == "stopping" {
			runningJobs++
		}
		job.mu.Unlock()
	}
	s.mu.Unlock()
	host := agentcapacity.CollectHost(namespaceSupported)
	runtimeState := s.currentAgentRuntime(host.CPUCount, runningJobs)
	return agentcapacity.Evaluate(host, runtimeState, req)
}

func installedBundleMetadata() (string, string) {
	executable, err := os.Executable()
	if err != nil {
		return "", ""
	}
	return bundleMetadataFromFile(filepath.Join(filepath.Dir(executable), "manifest.json"))
}

func bundleMetadataFromFile(path string) (string, string) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", ""
	}
	var manifest struct {
		BundleRevision string `json:"bundle_revision"`
		BuiltAt        string `json:"built_at"`
	}
	if err := json.Unmarshal(bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF}), &manifest); err != nil {
		return "", ""
	}
	return strings.TrimSpace(manifest.BundleRevision), strings.TrimSpace(manifest.BuiltAt)
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func (s *Server) handleStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req StartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateStart(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	generatedID := time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	jobID, handled := s.beginRequestScopedStart(w, r, "", generatedID)
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	csvPath := filepath.Join(jobDir, cleanName(req.CSVName, "users.csv"))
	csvBytes := []byte(req.CSVContent)
	if strings.TrimSpace(req.CSVContent) == "" && strings.TrimSpace(req.CSVPath) != "" {
		b, _, err := readCSVPathForJob(req.CSVPath, s.workDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "csv_path read failed: " + err.Error()})
			return
		}
		csvBytes = b
	}
	if len(bytes.TrimSpace(csvBytes)) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "csv content is empty"})
		return
	}
	if err := os.WriteFile(csvPath, csvBytes, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	scenarioPath := ""
	if strings.TrimSpace(req.ScenarioContent) != "" {
		scenarioPath = filepath.Join(jobDir, cleanName(req.ScenarioName, "scenario.json"))
		if err := os.WriteFile(scenarioPath, []byte(req.ScenarioContent), 0o644); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		if req.LoadPlan != nil {
			if err := injectLoadPlanIntoScenarioFile(scenarioPath, req.LoadPlan); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "load plan input failed: " + err.Error()})
				return
			}
		}
	}

	outputDir := filepath.Join(jobDir, "output")
	interval := req.PullIntervalSec
	if interval <= 0 {
		interval = 5
	}
	args := []string{
		"-host", req.Host,
		"-port", fmt.Sprintf("%d", req.Port),
		"-csv", csvPath,
		"-public-key", req.PublicKey,
		"-duration", req.Duration,
		"-iterations", fmt.Sprintf("%d", req.Iterations),
		"-concurrency", fmt.Sprintf("%d", req.Concurrency),
		"-timeout", req.Timeout,
		"-mode", req.Mode,
		"-scenario", req.Scenario,
		fmt.Sprintf("-insecure=%t", req.Insecure),
		fmt.Sprintf("-precheck=%t", req.Precheck),
		"-precheck-target", fmt.Sprintf("%d", req.PrecheckTarget),
		"-precheck-concurrency", fmt.Sprintf("%d", req.PrecheckConcurrency),
		"-access-policy-rps", fmt.Sprintf("%d", req.AccessPolicyRPS),
		"-wireguard-key-strategy", strings.TrimSpace(req.WireGuardKeyStrategy),
		"-wireguard-peer-public-key", strings.TrimSpace(req.WireGuardPeerPublicKey),
		"-wireguard-endpoint", strings.TrimSpace(req.WireGuardEndpoint),
		"-live-summary-interval", fmt.Sprintf("%ds", interval),
		"-output", outputDir,
	}
	if strings.TrimSpace(req.Username) != "" {
		args = append(args, "-username", req.Username)
	}
	if scenarioPath != "" {
		args = append(args, "-scenario-file", scenarioPath)
	}
	if strings.TrimSpace(req.UserContextOutput) != "" {
		args = append(args, "-user-context-output", strings.TrimSpace(req.UserContextOutput))
	}

	cmd := exec.Command(s.loaderBin, args...)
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

	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   buildCommandLine(s.loaderBin, args),
		LogLines:  make([]string, 0, 256),
	}

	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	// The registered job now owns the id, so the in-flight reservation is done.
	delete(s.startReservations, jobID)
	s.mu.Unlock()

	if err := cmd.Start(); err != nil {
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()

	go s.streamLogs(job, stdout, "")
	go s.streamLogs(job, stderr, "[ERR] ")
	go s.waitCommand(job, cmd)

	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

func readCSVPathForJob(csvPath string, workDir string) ([]byte, string, error) {
	csvPath = normalizeIncomingCSVPath(csvPath)
	if csvPath == "" {
		return nil, "", errors.New("csv_path is empty")
	}
	if b, err := os.ReadFile(csvPath); err == nil {
		return b, csvPath, nil
	} else if filepath.IsAbs(csvPath) {
		return nil, csvPath, err
	}

	var firstErr error
	seen := map[string]struct{}{}
	tryPath := func(path string) ([]byte, string, bool) {
		if strings.TrimSpace(path) == "" {
			return nil, "", false
		}
		cleaned := filepath.Clean(path)
		if _, ok := seen[cleaned]; ok {
			return nil, "", false
		}
		seen[cleaned] = struct{}{}
		b, err := os.ReadFile(cleaned)
		if err == nil {
			return b, cleaned, true
		}
		if firstErr == nil {
			firstErr = err
		}
		return nil, "", false
	}
	addAncestors := func(base string, out *[]string) {
		base = strings.TrimSpace(base)
		if base == "" {
			return
		}
		cur := filepath.Clean(base)
		for i := 0; i < 5; i++ {
			*out = append(*out, cur)
			parent := filepath.Dir(cur)
			if parent == cur || parent == "." {
				break
			}
			cur = parent
		}
	}

	bases := []string{}
	addAncestors(workDir, &bases)
	if cwd, err := os.Getwd(); err == nil {
		addAncestors(cwd, &bases)
	}
	if exe, err := os.Executable(); err == nil {
		addAncestors(filepath.Dir(exe), &bases)
	}
	for _, base := range bases {
		if b, resolved, ok := tryPath(filepath.Join(base, csvPath)); ok {
			return b, resolved, nil
		}
	}
	if firstErr != nil {
		return nil, csvPath, firstErr
	}
	return nil, csvPath, os.ErrNotExist
}

func normalizeIncomingCSVPath(csvPath string) string {
	csvPath = strings.TrimSpace(csvPath)
	if csvPath == "" {
		return ""
	}
	csvPath = strings.ReplaceAll(csvPath, "\\", "/")
	csvPath = path.Clean(csvPath)
	if csvPath == "." {
		return ""
	}
	return filepath.FromSlash(csvPath)
}

func (s *Server) handleRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/run/")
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

func writeJobOutputFile(w http.ResponseWriter, r *http.Request, job *Job) {
	job.recordPoll()
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name is required"})
		return
	}
	job.mu.Lock()
	outputDir := job.OutputDir
	jobID := job.ID
	job.mu.Unlock()
	if strings.TrimSpace(outputDir) == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "job output dir not available"})
		return
	}
	target := filepath.Clean(filepath.Join(outputDir, name))
	cleanOutput := filepath.Clean(outputDir)
	rel, err := filepath.Rel(cleanOutput, target)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid file path"})
		return
	}
	const maxBytes = 64 * 1024 * 1024
	b, truncated, err := readFileLimited(target, maxBytes)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, JobFileResponse{
		JobID:     jobID,
		Name:      name,
		Path:      target,
		Content:   string(b),
		Truncated: truncated,
	})
}

func readFileLimited(path string, maxBytes int64) ([]byte, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		return b, false, err
	}
	limited := io.LimitReader(f, maxBytes)
	b, err := io.ReadAll(limited)
	return b, true, err
}

func (s *Server) handleSeedStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if strings.TrimSpace(s.seedLoaderBin) == "" {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "seed-loader unavailable"})
		return
	}
	var req SeedStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	jobID, handled := s.beginRequestScopedStart(w, r, "seed-", "seed-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	configPath, err := materializeJobInput(jobDir, req.ConfigName, "seed-config.json", req.ConfigContent, req.ConfigPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "config input failed: " + err.Error()})
		return
	}
	outputDir := filepath.Join(jobDir, "output")
	args := []string{"-config", configPath, "-output", outputDir}
	cmd := exec.Command(s.seedLoaderBin, args...)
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
	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   buildCommandLine(s.seedLoaderBin, args),
		LogLines:  make([]string, 0, 256),
		Kind:      "seed",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	if err := cmd.Start(); err != nil {
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()
	go s.streamLogs(job, stdout, "")
	go s.streamLogs(job, stderr, "[ERR] ")
	go s.waitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command})
}

func (s *Server) handleSeedRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/seed/")
}

func (s *Server) handleBusinessStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if strings.TrimSpace(s.businessLoaderBin) == "" {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "business-loader unavailable"})
		return
	}

	var req BusinessStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateBusinessStart(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	jobID, handled := s.beginRequestScopedStart(w, r, "business-", "business-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	scenarioPath, err := materializeJobInput(jobDir, req.ScenarioName, "business-scenario.json", req.ScenarioContent, req.ScenarioPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "scenario input failed: " + err.Error()})
		return
	}
	contextPath := ""
	if strings.TrimSpace(req.ContextContent) != "" || strings.TrimSpace(req.ContextPath) != "" {
		var err error
		contextPath, err = materializeJobInput(jobDir, req.ContextName, "user_contexts.jsonl", req.ContextContent, req.ContextPath)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "context input failed: " + err.Error()})
			return
		}
	}
	loadPlanPath := ""
	if req.LoadPlan != nil {
		loadPlanPath = filepath.Join(jobDir, "load-plan.json")
		body, marshalErr := json.Marshal(req.LoadPlan)
		if marshalErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "load plan encode failed: " + marshalErr.Error()})
			return
		}
		if writeErr := os.WriteFile(loadPlanPath, body, 0o644); writeErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "load plan write failed: " + writeErr.Error()})
			return
		}
	}

	outputDir := filepath.Join(jobDir, "output")
	interval := req.PullIntervalSec
	if interval <= 0 {
		interval = 5
	}
	args := []string{
		"-scenario-file", scenarioPath,
		"-duration", req.Duration,
		"-iterations", fmt.Sprintf("%d", req.Iterations),
		"-concurrency", fmt.Sprintf("%d", req.Concurrency),
		"-rps", fmt.Sprintf("%.4f", req.RPS),
		"-timeout", req.Timeout,
		fmt.Sprintf("-insecure-tls=%t", req.InsecureTLS),
		fmt.Sprintf("-keep-alive=%t", req.KeepAlive),
		"-failure-sample-limit", fmt.Sprintf("%d", req.FailureSampleLimit),
		"-collect-interval-sec", fmt.Sprintf("%d", interval),
		"-output", outputDir,
	}
	if contextPath != "" {
		args = append(args, "-context-file", contextPath)
	}
	if strings.TrimSpace(req.WireGuardInterface) != "" {
		args = append(args, "-wireguard-interface", strings.TrimSpace(req.WireGuardInterface))
	}
	if strings.TrimSpace(req.DebugInterfaceID) != "" {
		args = append(args, "-debug-interface-id", strings.TrimSpace(req.DebugInterfaceID))
	}
	if strings.TrimSpace(req.DebugScenarioID) != "" {
		args = append(args, "-debug-scenario-id", strings.TrimSpace(req.DebugScenarioID))
	}
	if loadPlanPath != "" {
		args = append(args, "-load-plan-file", loadPlanPath)
	}

	cmd := exec.Command(s.businessLoaderBin, args...)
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

	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   buildCommandLine(s.businessLoaderBin, args),
		LogLines:  make([]string, 0, 256),
		Kind:      "business",
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()

	if err := cmd.Start(); err != nil {
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()

	go s.streamLogs(job, stdout, "")
	go s.streamLogs(job, stderr, "[ERR] ")
	go s.waitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command})
}

func (s *Server) handleBusinessRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/business/")
}

func (s *Server) handleMixedStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req MixedStartRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if req.Concurrency <= 0 {
		req.Concurrency = 1
	}
	jobID, handled := s.beginRequestScopedStart(w, r, "mixed-", "mixed-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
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
	if strings.TrimSpace(req.CSVContent) != "" {
		name := safeFileName(firstNonEmptyString(req.CSVName, "users.csv"), "users.csv")
		_ = os.WriteFile(filepath.Join(jobDir, name), []byte(req.CSVContent), 0o644)
	}
	writeJSONFile(filepath.Join(outputDir, "mixed_request.json"), req)
	command := fmt.Sprintf("mixed scenario %s concurrency=%d duration=%s ramp_up=%s", stringFromAny(req.Journey["type"]), req.Concurrency, req.Duration, req.RampUp)
	job := &Job{
		ID:        jobID,
		Status:    "running",
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   command,
		LogLines:  []string{fmt.Sprintf("mixed scenario job started: %s", jobID), command},
		Kind:      "mixed_journey",
		LogMode:   normalizeJobLogMode(req.LogMode),
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	go s.runMixedJourneySkeleton(job, req)
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: command})
}

func (s *Server) handleMixedRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/mixed/")
}

func (s *Server) runMixedJourneySkeleton(job *Job, req MixedStartRequest) {
	if req.WorkloadPlan != nil || req.LoadPlan != nil {
		s.runUnifiedMixedJob(job, req)
		return
	}
	if stages := buildMixedScenarioStages(req); len(stages) > 0 {
		s.runMixedScenarioStages(job, req, stages)
		return
	}
	if parts := buildMixedScenarioParts(req); len(parts) > 0 {
		s.runMixedScenarioParts(job, req, parts)
		return
	}
	if boolFromAny(mapFromAny(req.RealBusiness)["enabled"]) && !boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) {
		scenario := map[string]any{
			"id":   "default",
			"name": "真实业务场景",
		}
		if scenarios := sliceFromAny(mapFromAny(req.RealBusiness)["scenarios"]); len(scenarios) > 0 {
			scenario = mapFromAny(scenarios[0])
		}
		partReq := req
		partReq.RealBusiness = singleScenarioRealBusiness(req.RealBusiness, scenario, req.Concurrency)
		applyRealBusinessScenarioToMixedRequest(&partReq, scenario)
		s.runMixedScenarioParts(job, req, []mixedScenarioPart{{
			ID:          firstNonEmptyString(stringFromAny(scenario["id"]), "default"),
			Name:        firstNonEmptyString(stringFromAny(scenario["name"]), "真实业务场景"),
			Mode:        firstNonEmptyString(stringFromAny(scenario["mode"]), "transactional"),
			Concurrency: maxInt(1, req.Concurrency),
			Request:     partReq,
		}})
		return
	}
	if boolFromAny(mapFromAny(req.RealBusiness)["enabled"]) && boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) && len(enabledRealBusinessSteps(req)) > 0 {
		s.runMixedJourneyStepChain(job, req)
		return
	}
	started := time.Now()
	controlOK := 0
	policyOK := 0
	tunnelOK := 0
	businessOK := 0
	businessFailed := 0
	appListOK := 0
	appListFailed := 0
	refreshOK := 0
	refreshFailed := 0
	logoutOK := 0
	logoutFailed := 0
	cleanupOK := 0
	cleanupFailed := 0
	var businessSummary map[string]any
	var readyDiag *readyDiagnostics
	contextPath := ""
	writeLiveSummary := func() map[string]any {
		summary := buildMixedJourneySummary(req, started, controlOK, policyOK, tunnelOK, businessOK, businessFailed, appListOK, appListFailed, refreshOK, refreshFailed, logoutOK, logoutFailed, cleanupOK, cleanupFailed, businessSummary)
		attachReadyDiagnosticsSummary(summary, readyDiag)
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
		return summary
	}
	if err := s.runMixedControlStage(job, req); err != nil {
		appendJobLog(job, "[ERR] control stage failed: "+err.Error())
		job.mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		summary := buildMixedSkeletonSummary(req)
		summary["completed_users"] = 0
		summary["failed_users"] = maxInt(1, req.Concurrency)
		summary["failure_top"] = []any{map[string]any{"stage": "login", "reason": err.Error(), "count": maxInt(1, req.Concurrency)}}
		writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
		return
	}
	contextPath = filepath.Join(job.OutputDir, "user_contexts.jsonl")
	if contexts, err := loadWireGuardClientContexts(contextPath, req.Concurrency); err == nil {
		controlOK = len(contexts)
		policyOK = len(contexts)
	} else {
		appendJobLog(job, "[WARN] read control user contexts failed: "+err.Error())
		if reason := extractMixedControlFailure(filepath.Join(job.OutputDir, "control-loader.log")); reason != "" {
			appendJobLog(job, "[ERR] control failure detail: "+reason)
		}
	}
	writeLiveSummary()
	if runtime.GOOS == "linux" && controlOK > 0 {
		readyDiag = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
		if created, err := runMixedWireGuardStage(job, req, contextPath, controlOK, readyDiag); err != nil {
			stage, reason := classifyReadyError(err)
			readyDiag.RecordFailure(stage, reason, ReadyFailureSample{Error: err.Error()})
			appendJobLog(job, "[ERR] wireguard stage failed: "+err.Error())
		} else {
			tunnelOK = created
		}
	} else if runtime.GOOS != "linux" {
		readyDiag = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
		readyDiag.RecordFailure(ReadyStageAgent, ReadyReasonIPCommandMissing, ReadyFailureSample{Error: "non-linux agent"})
		appendJobLog(job, "[WARN] skip wireguard namespace stage on non-linux agent")
	}
	writeLiveSummary()
	if boolFromAny(req.Business["enabled"]) && tunnelOK > 0 {
		if summary, done, failed, err := s.runMixedBusinessStage(job, req, contextPath, tunnelOK); err != nil {
			businessSummary = summary
			businessOK = done
			businessFailed = maxInt(1, failed)
			if detail := mixedBusinessFailureSampleDetail(summary); detail != "" {
				appendJobLog(job, "[ERR] business failure sample: "+detail)
			}
			appendJobLog(job, "[ERR] business stage failed: "+err.Error())
		} else {
			businessSummary = summary
			businessOK = done
			businessFailed = failed
		}
	} else if boolFromAny(req.Business["enabled"]) {
		appendJobLog(job, "[WARN] skip business stage because no ready wireguard clients")
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		appendJobLog(job, "[stop] stopping after business stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["app_list_poll"]) && tunnelOK > 0 {
		appListOK, appListFailed = runMixedAppListStage(job, req, contextPath, tunnelOK, nil)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		appendJobLog(job, "[stop] stopping after app_list stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["refresh_token"]) && tunnelOK > 0 {
		refreshOK, refreshFailed = runMixedTokenRefreshOnce(job, req, contextPath, tunnelOK)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		appendJobLog(job, "[stop] stopping after refresh stage")
		goto finishStages
	}
	if boolFromAny(req.Journey["logout"]) && tunnelOK > 0 {
		logoutOK, logoutFailed = runMixedLogoutStage(job, req, contextPath, tunnelOK)
	}
	writeLiveSummary()
	if mixedJobStopping(job) {
		appendJobLog(job, "[stop] stopping after logout stage")
		goto finishStages
	}
	cleanupOK, cleanupFailed = runMixedCleanupStage(job, req, tunnelOK, businessFailed+refreshFailed+logoutFailed)
	writeLiveSummary()
finishStages:
	stages := []string{"login", "policy", "tunnel_ready"}
	if boolFromAny(req.Business["enabled"]) {
		stages = append(stages, "business")
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		stages = append(stages, "refresh")
	}
	if boolFromAny(req.Journey["app_list_poll"]) {
		stages = append(stages, "app_list")
	}
	if boolFromAny(req.Journey["logout"]) {
		stages = append(stages, "logout")
	}
	stages = append(stages, "cleanup")
	for _, stage := range stages {
		appendJobLog(job, fmt.Sprintf("stage %s completed", stage))
	}
	plannedDuration := secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	if plannedDuration > 0 && !boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"]) {
		remaining := time.Duration(plannedDuration)*time.Second - time.Since(started)
		if remaining > 0 {
			appendJobLog(job, fmt.Sprintf("hold mixed scenario until planned duration: remaining=%s", remaining.Round(time.Second)))
			sleepMixedStage(job, remaining)
		}
	}
	if mixedJobStopping(job) {
		job.mu.Lock()
		job.Status = "stopped"
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		return
	}
	summary := writeLiveSummary()
	stageFailures := intFromAny(summary["failed_users"])
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	job.mu.Lock()
	thresholdFailed := mapFromAny(summary["thresholds"])["pass"] == false
	if stageFailures > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("mixed scenario has %d stage failures", stageFailures)
	} else if thresholdFailed {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "mixed scenario thresholds failed"
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.FinishedAt = time.Now()
	job.LogLines = append(job.LogLines, "mixed scenario completed")
	job.mu.Unlock()
}

type mixedScenarioPart struct {
	ID          string
	Name        string
	Mode        string
	Concurrency int
	CSVOffset   int
	Request     MixedStartRequest
}

func buildMixedScenarioParts(req MixedStartRequest) []mixedScenarioPart {
	real := mapFromAny(req.RealBusiness)
	if !boolFromAny(real["enabled"]) {
		return nil
	}
	if boolFromAny(real["__single_execution"]) {
		return nil
	}
	if stringFromAny(real["load_mode"]) == "staged" && !boolFromAny(real["__stage_execution"]) {
		return nil
	}
	scenarios := sliceFromAny(real["scenarios"])
	assignments := sliceFromAny(real["assignments"])
	if len(scenarios) == 0 || len(assignments) == 0 {
		return nil
	}
	enabledAssignments := make([]any, 0, len(assignments))
	for _, raw := range assignments {
		item := mapFromAny(raw)
		if item["enabled"] == false {
			continue
		}
		enabledAssignments = append(enabledAssignments, raw)
	}
	if len(enabledAssignments) == 0 {
		return nil
	}
	scenarioByID := map[string]map[string]any{}
	for _, raw := range scenarios {
		scenario := mapFromAny(raw)
		id := stringFromAny(scenario["id"])
		if id != "" {
			scenarioByID[id] = scenario
		}
	}
	parts := []mixedScenarioPart{}
	remaining := maxInt(1, req.Concurrency)
	totalWeight := 0
	for _, raw := range enabledAssignments {
		item := mapFromAny(raw)
		if intFromAny(item["concurrency"]) <= 0 {
			totalWeight += intFromAny(item["weight"])
		}
	}
	for index, raw := range enabledAssignments {
		item := mapFromAny(raw)
		id := stringFromAny(item["scenario_id"])
		scenario := scenarioByID[id]
		if len(scenario) == 0 {
			continue
		}
		partConcurrency := intFromAny(item["concurrency"])
		if partConcurrency <= 0 && totalWeight > 0 {
			if index == len(enabledAssignments)-1 {
				partConcurrency = remaining
			} else {
				partConcurrency = maxInt(1, int(math.Round(float64(req.Concurrency)*float64(intFromAny(item["weight"]))/float64(totalWeight))))
			}
		}
		if partConcurrency <= 0 {
			continue
		}
		if partConcurrency > remaining && remaining > 0 {
			partConcurrency = remaining
		}
		partReq := req
		csvOffset := req.Concurrency - remaining
		partReq.Concurrency = partConcurrency
		partReq.Journey = cloneAnyMap(req.Journey)
		partReq.Business = cloneAnyMap(req.Business)
		partReq.WireGuard = cloneAnyMap(req.WireGuard)
		partReq.Control = cloneAnyMap(req.Control)
		partReq.Thresholds = cloneAnyMap(req.Thresholds)
		applyRealBusinessScenarioToMixedRequest(&partReq, scenario)
		partReq.RealBusiness = singleScenarioRealBusiness(req.RealBusiness, scenario, partConcurrency)
		if prefix := stringFromAny(partReq.WireGuard["namespace_prefix"]); prefix != "" {
			partReq.WireGuard["namespace_prefix"] = fmt.Sprintf("%s-%s", prefix, safeNameFragment(id))
		}
		parts = append(parts, mixedScenarioPart{
			ID:          id,
			Name:        firstNonEmptyString(stringFromAny(scenario["name"]), id),
			Mode:        firstNonEmptyString(stringFromAny(scenario["mode"]), "transactional"),
			Concurrency: partConcurrency,
			CSVOffset:   csvOffset,
			Request:     partReq,
		})
		remaining -= partConcurrency
		if remaining <= 0 {
			break
		}
	}
	return parts
}

func singleScenarioRealBusiness(raw map[string]any, scenario map[string]any, concurrency int) map[string]any {
	real := cloneAnyMap(raw)
	id := stringFromAny(scenario["id"])
	real["scenarios"] = []any{scenario}
	real["assignments"] = []any{map[string]any{
		"scenario_id": id,
		"concurrency": maxInt(1, concurrency),
		"weight":      100,
	}}
	return real
}

func applyRealBusinessScenarioToMixedRequest(req *MixedStartRequest, scenario map[string]any) {
	steps := realBusinessScenarioActions(scenario)
	hasBusiness := false
	hasLogout := false
	hasRefresh := false
	hasAppList := false
	businessDuration := ""
	businessScenarioIDs := []string{}
	for _, raw := range steps {
		step := normalizeFlowAction(raw)
		action := stringFromAny(step["action"])
		config := mapFromAny(step["config"])
		schedule := mapFromAny(step["schedule"])
		switch action {
		case "business_access":
			hasBusiness = true
			if intFromAny(config["durationSec"]) > 0 {
				businessDuration = fmt.Sprintf("%ds", intFromAny(config["durationSec"]))
			}
			for _, id := range sliceFromAny(config["businessScenarioIds"]) {
				if s := stringFromAny(id); s != "" {
					businessScenarioIDs = append(businessScenarioIDs, s)
				}
			}
		case "logout":
			hasLogout = true
		case "refresh_token":
			hasRefresh = true
			if interval := firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])); interval > 0 {
				req.Journey["refresh_token_interval"] = fmt.Sprintf("%ds", interval)
			}
		case "app_list":
			hasAppList = true
			if interval := firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])); interval > 0 {
				req.Journey["app_list_poll_interval"] = fmt.Sprintf("%ds", interval)
			}
		}
	}
	if hasBusiness {
		req.Journey["type"] = "login_business"
		if hasLogout {
			req.Journey["type"] = "login_business_logout"
		}
	} else {
		req.Journey["type"] = "login_tunnel"
	}
	req.Business["enabled"] = hasBusiness
	if businessDuration != "" {
		req.Business["duration"] = businessDuration
	}
	if len(businessScenarioIDs) > 0 {
		req.Business["selected_scenario_ids"] = businessScenarioIDs
	}
	req.Journey["logout"] = hasLogout
	req.Journey["refresh_token"] = hasRefresh
	req.Journey["app_list_poll"] = hasAppList
}

// realBusinessScenarioActions makes the flow tree the source of configuration
// when it exists. The traversal intentionally includes all conditional and
// random branches so referenced assets and scheduler defaults are available
// before a virtual user picks its path.
func realBusinessScenarioActions(scenario map[string]any) []map[string]any {
	root, hasFlow, err := flow.FromScenario(scenario)
	if hasFlow && err == nil {
		out := []map[string]any{}
		var visit func(flow.Node)
		visit = func(node flow.Node) {
			if !node.Enabled {
				return
			}
			if node.Kind == flow.KindAction && len(node.Action) > 0 {
				out = append(out, cloneAnyMap(node.Action))
			}
			for _, child := range node.Children {
				visit(child)
			}
			for _, child := range node.ElseChildren {
				visit(child)
			}
			for _, branch := range node.Branches {
				for _, child := range branch.Children {
					visit(child)
				}
			}
		}
		visit(root)
		return out
	}
	steps := []map[string]any{}
	for _, raw := range sliceFromAny(scenario["steps"]) {
		steps = append(steps, mapFromAny(raw))
	}
	return steps
}

type mixedScenarioStage struct {
	ID          string
	Name        string
	DurationSec int
	Concurrency int
	Request     MixedStartRequest
	Parts       []mixedScenarioPart
}

func buildMixedScenarioStages(req MixedStartRequest) []mixedScenarioStage {
	real := mapFromAny(req.RealBusiness)
	if !boolFromAny(real["enabled"]) || boolFromAny(real["__single_execution"]) || boolFromAny(real["__stage_execution"]) {
		return nil
	}
	if stringFromAny(real["load_mode"]) != "staged" {
		return nil
	}
	stages := sliceFromAny(real["stages"])
	if len(stages) == 0 {
		return nil
	}
	out := []mixedScenarioStage{}
	for index, raw := range stages {
		stage := mapFromAny(raw)
		duration := intFromAny(stage["duration_sec"])
		if duration <= 0 {
			duration = intFromAny(stage["durationSec"])
		}
		if duration <= 0 {
			duration = 1
		}
		concurrency := intFromAny(stage["concurrency"])
		if concurrency <= 0 {
			concurrency = req.Concurrency
		}
		if concurrency <= 0 {
			concurrency = 1
		}
		stageReq := cloneMixedStartRequest(req)
		stageReq.Duration = fmt.Sprintf("%ds", duration)
		stageReq.RampUp = "0s"
		stageReq.Concurrency = concurrency
		stageReq.CSVContent = sliceCSVRows(req.CSVContent, 0, concurrency)
		stageReal := cloneAnyMap(stageReq.RealBusiness)
		stageReal["__stage_execution"] = true
		stageReal["current_stage"] = map[string]any{
			"id":           firstNonEmptyString(stringFromAny(stage["id"]), fmt.Sprintf("stage-%d", index+1)),
			"name":         firstNonEmptyString(stringFromAny(stage["name"]), fmt.Sprintf("阶段%d", index+1)),
			"duration_sec": duration,
			"concurrency":  concurrency,
		}
		if assignments := sliceFromAny(stage["assignments"]); len(assignments) > 0 {
			stageReal["assignments"] = assignments
		}
		stageReq.RealBusiness = stageReal
		parts := buildMixedScenarioParts(stageReq)
		if len(parts) == 0 {
			continue
		}
		out = append(out, mixedScenarioStage{
			ID:          firstNonEmptyString(stringFromAny(stage["id"]), fmt.Sprintf("stage-%d", index+1)),
			Name:        firstNonEmptyString(stringFromAny(stage["name"]), fmt.Sprintf("阶段%d", index+1)),
			DurationSec: duration,
			Concurrency: concurrency,
			Request:     stageReq,
			Parts:       parts,
		})
	}
	return out
}

func (s *Server) runMixedScenarioStages(job *Job, req MixedStartRequest, stages []mixedScenarioStage) {
	started := time.Now()
	appendJobLog(job, fmt.Sprintf("real business staged scheduler started: stages=%d", len(stages)))
	stageSummaries := []map[string]any{}
	writeMergedSummary := func(final bool) map[string]any {
		summary := mergeMixedScenarioStageSummaries(req, started, stageSummaries)
		if final {
			writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		} else {
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		}
		return summary
	}
	writeMergedSummary(false)
	for index, stage := range stages {
		if mixedJobStopping(job) {
			break
		}
		appendJobLog(job, fmt.Sprintf("stage %d/%d started: %s concurrency=%d duration=%ds", index+1, len(stages), stage.Name, stage.Concurrency, stage.DurationSec))
		stageJob := &Job{
			ID:        fmt.Sprintf("%s-stage-%02d-%s", job.ID, index+1, safeNameFragment(stage.ID)),
			Status:    "running",
			OutputDir: filepath.Join(job.OutputDir, fmt.Sprintf("stage-%02d-%s", index+1, safeNameFragment(stage.ID))),
			StartedAt: time.Now(),
			Command:   fmt.Sprintf("mixed stage %s concurrency=%d duration=%ds", stage.Name, stage.Concurrency, stage.DurationSec),
			LogLines:  []string{},
			Kind:      "mixed_journey_stage",
			LogMode:   job.LogMode,
		}
		_ = os.MkdirAll(stageJob.OutputDir, 0o755)
		s.runMixedScenarioParts(stageJob, stage.Request, stage.Parts)
		summary := readSummaryMap(filepath.Join(stageJob.OutputDir, "summary.json"))
		if len(summary) == 0 {
			summary = buildMixedSkeletonSummary(stage.Request)
			summary["failed_users"] = maxInt(1, stage.Concurrency)
		}
		summary["load_stage_id"] = stage.ID
		summary["load_stage_name"] = stage.Name
		summary["load_stage_index"] = index + 1
		summary["load_stage_duration_sec"] = stage.DurationSec
		summary["load_stage_concurrency"] = stage.Concurrency
		stageSummaries = append(stageSummaries, summary)
		appendJobLog(job, fmt.Sprintf("stage %d/%d completed: %s status=%s", index+1, len(stages), stage.Name, stageJob.Status))
		for _, line := range importantMixedChildLogTail(stageJob, 8) {
			appendJobLog(job, fmt.Sprintf("[stage %s] %s", stage.Name, line))
		}
		writeMergedSummary(false)
	}
	summary := writeMergedSummary(true)
	failed := intFromAny(summary["failed_users"])
	stopping := mixedJobStopping(job)
	job.mu.Lock()
	if stopping {
		job.Status = "stopped"
		job.FinishedAt = time.Now()
	} else if failed > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business staged scenario has %d failed users", failed)
		job.FinishedAt = time.Now()
	} else if mapFromAny(summary["thresholds"])["pass"] == false {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "real business staged thresholds failed"
		job.FinishedAt = time.Now()
	} else {
		job.Status = "done"
		job.ExitCode = 0
		job.FinishedAt = time.Now()
	}
	job.mu.Unlock()
}

func mergeMixedScenarioStageSummaries(req MixedStartRequest, started time.Time, summaries []map[string]any) map[string]any {
	merged := mergeMixedScenarioPartSummaries(req, started, summaries)
	loadStages := []any{}
	peak := 0
	planned := 0
	for _, summary := range summaries {
		concurrency := intFromAny(summary["load_stage_concurrency"])
		if concurrency > peak {
			peak = concurrency
		}
		planned += intFromAny(summary["load_stage_duration_sec"])
		loadStages = append(loadStages, map[string]any{
			"id":              summary["load_stage_id"],
			"name":            summary["load_stage_name"],
			"index":           summary["load_stage_index"],
			"duration_sec":    summary["load_stage_duration_sec"],
			"concurrency":     summary["load_stage_concurrency"],
			"total_users":     summary["total_users"],
			"completed_users": summary["completed_users"],
			"failed_users":    summary["failed_users"],
			"peak_online":     summary["peak_online_users"],
			"peak_ready":      summary["peak_ready_clients"],
			"stages":          summary["stages"],
			"business":        summary["business"],
			"failure_top":     summary["failure_top"],
		})
	}
	if peak <= 0 {
		peak = maxInt(1, req.Concurrency)
	}
	if planned <= 0 {
		planned = secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	}
	merged["kind"] = "mixed_journey_staged"
	merged["load_mode"] = "staged"
	merged["load_stages"] = loadStages
	merged["configured_concurrency"] = peak
	merged["planned_duration_sec"] = planned
	merged["elapsed_sec"] = time.Since(started).Seconds()
	merged["implementation"] = "real_business_staged_v1"
	merged["real_business"] = req.RealBusiness
	merged["thresholds"] = evaluateMixedThresholds(merged, req)
	return merged
}

func (s *Server) runMixedScenarioParts(job *Job, req MixedStartRequest, parts []mixedScenarioPart) {
	started := time.Now()
	plannedDuration := secondsFromAny(req.Duration) + secondsFromAny(req.RampUp)
	if plannedDuration <= 0 {
		plannedDuration = 60
	}
	deadline := time.Time{}
	if plannedDuration > 0 {
		deadline = started.Add(time.Duration(plannedDuration) * time.Second)
	}
	workers := buildMixedScenarioWorkers(req, parts)
	appendJobLog(job, fmt.Sprintf("real business scenario scheduler started: scenarios=%d workers=%d planned_duration=%ds", len(parts), len(workers), plannedDuration))
	summaries := []map[string]any{}
	var summariesMu sync.Mutex
	var summaryWriteMu sync.Mutex
	journeyAttempts := 0
	maxWorkerIterations := 0
	var activeWorkers int64
	writeMergedSummary := func(final bool) map[string]any {
		summaryWriteMu.Lock()
		defer summaryWriteMu.Unlock()
		summariesMu.Lock()
		copied := append([]map[string]any(nil), summaries...)
		attempts := journeyAttempts
		maxIterations := maxWorkerIterations
		summariesMu.Unlock()
		summary := mergeMixedScenarioPartSummaries(req, started, copied)
		summary["configured_concurrency"] = maxInt(1, req.Concurrency)
		summary["worker_count"] = len(workers)
		summary["active_workers"] = int(atomic.LoadInt64(&activeWorkers))
		summary["journey_attempts"] = attempts
		summary["journey_rounds"] = maxIterations
		summary["planned_duration_sec"] = plannedDuration
		if !deadline.IsZero() {
			remaining := int64(time.Until(deadline).Seconds())
			if remaining < 0 {
				remaining = 0
			}
			summary["remaining_sec"] = remaining
		}
		if final {
			writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		} else {
			writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
			writeMixedJourneySnapshot(job.OutputDir, summary)
		}
		return summary
	}
	writeMergedSummary(false)
	// 运行态摘要按照 GUI 的全局日志拉取频率刷新，避免为观测额外高频采集日志。
	liveSummaryInterval := time.Duration(maxInt(1, minInt(60, req.LiveSummaryIntervalSec))) * time.Second
	stopLiveSummary := make(chan struct{})
	liveSummaryStopped := make(chan struct{})
	go func() {
		defer close(liveSummaryStopped)
		ticker := time.NewTicker(liveSummaryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				writeMergedSummary(false)
			case <-stopLiveSummary:
				return
			}
		}
	}()
	defer func() {
		close(stopLiveSummary)
		<-liveSummaryStopped
	}()
	var wg sync.WaitGroup
	for _, worker := range workers {
		worker := worker
		wg.Add(1)
		go func() {
			defer wg.Done()
			if worker.StartDelay > 0 {
				sleepMixedStage(job, worker.StartDelay)
			}
			iteration := 0
			lastIterationDuration := time.Duration(0)
			for {
				if mixedJobStopping(job) {
					return
				}
				if !deadline.IsZero() && !time.Now().Before(deadline) {
					return
				}
				if !shouldStartMixedWorkerIteration(job, worker, iteration, deadline, lastIterationDuration) {
					return
				}
				iteration++
				atomic.AddInt64(&activeWorkers, 1)
				writeMergedSummary(false)
				partJob, summary := s.runMixedScenarioWorkerIteration(job, worker, iteration, deadline)
				atomic.AddInt64(&activeWorkers, -1)
				if !partJob.StartedAt.IsZero() {
					finished := partJob.FinishedAt
					if finished.IsZero() {
						finished = time.Now()
					}
					lastIterationDuration = finished.Sub(partJob.StartedAt)
				}
				summariesMu.Lock()
				summaries = append(summaries, summary)
				journeyAttempts++
				if iteration > maxWorkerIterations {
					maxWorkerIterations = iteration
				}
				summariesMu.Unlock()
				writeMergedSummary(false)
				appendJobLog(job, fmt.Sprintf("worker %03d scenario completed: %s iteration=%d status=%s", worker.WorkerIndex, worker.Part.Name, iteration, partJob.Status))
				for _, line := range importantMixedChildLogTail(partJob, 6) {
					appendJobLog(job, fmt.Sprintf("[worker %03d][%s] %s", worker.WorkerIndex, worker.Part.Name, line))
				}
				if mixedScenarioPartLongLived(worker.Part) {
					return
				}
				if !sleepMixedWorkerPacing(job, worker.Part.Request, partJob.StartedAt, deadline) {
					return
				}
			}
		}()
	}
	wg.Wait()
	summary := writeMergedSummary(true)
	failed := intFromAny(summary["failed_users"])
	stopping := mixedJobStopping(job)
	job.mu.Lock()
	if stopping {
		job.Status = "stopped"
		job.FinishedAt = time.Now()
	} else if failed > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business scenario has %d failed users", failed)
		job.FinishedAt = time.Now()
	} else {
		job.Status = "done"
		job.ExitCode = 0
		job.FinishedAt = time.Now()
	}
	job.mu.Unlock()
}

func mixedScenarioPartLongLived(part mixedScenarioPart) bool {
	mode := strings.ToLower(strings.TrimSpace(part.Mode))
	return mode == "long_lived" || mode == "hybrid"
}

func shouldStartMixedWorkerIteration(job *Job, worker mixedScenarioWorker, completedIterations int, deadline time.Time, lastDuration time.Duration) bool {
	if deadline.IsZero() {
		return true
	}
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return false
	}
	if completedIterations <= 0 {
		return true
	}
	budget := lastDuration + 2*time.Second
	if budget < 5*time.Second {
		budget = 5 * time.Second
	}
	if remaining < budget {
		appendJobLog(job, fmt.Sprintf("[INFO] worker %03d stop starting new scenario: remaining=%s estimated_next=%s", worker.WorkerIndex, remaining.Round(time.Second), budget.Round(time.Second)))
		return false
	}
	return true
}

func realBusinessSelectedScenarioMeta(req MixedStartRequest) ([]string, []string) {
	real := mapFromAny(req.RealBusiness)
	scenarios := sliceFromAny(real["scenarios"])
	assignments := sliceFromAny(real["assignments"])
	scenarioNames := map[string]string{}
	for _, raw := range scenarios {
		scenario := mapFromAny(raw)
		id := stringFromAny(scenario["id"])
		if id == "" {
			continue
		}
		scenarioNames[id] = firstNonEmptyString(stringFromAny(scenario["name"]), id)
	}
	ids := []string{}
	names := []string{}
	seen := map[string]bool{}
	for _, raw := range assignments {
		item := mapFromAny(raw)
		if item["enabled"] == false {
			continue
		}
		id := stringFromAny(item["scenario_id"])
		if id == "" || seen[id] {
			continue
		}
		if intFromAny(item["concurrency"]) <= 0 && intFromAny(item["weight"]) <= 0 {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
		names = append(names, scenarioNames[id])
	}
	if len(ids) == 0 {
		for _, raw := range scenarios {
			scenario := mapFromAny(raw)
			if !boolFromAny(scenario["enabled"]) {
				continue
			}
			id := stringFromAny(scenario["id"])
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			ids = append(ids, id)
			names = append(names, firstNonEmptyString(stringFromAny(scenario["name"]), id))
		}
	}
	return ids, names
}

type mixedScenarioWorker struct {
	WorkerIndex int
	WorkerCount int
	CSVOffset   int
	Part        mixedScenarioPart
	StartDelay  time.Duration
}

func shortWireGuardNamespacePrefix(prefix string, workerIndex int) string {
	suffix := fmt.Sprintf("-u%03d", workerIndex)
	baseMax := 28 - len(suffix)
	if baseMax < 1 {
		baseMax = 1
	}
	base := sanitizeLinuxNameLimit(prefix, "sdp-client", baseMax)
	return base + suffix
}

func shortWireGuardInterfacePrefix(prefix string) string {
	prefix = strings.TrimSpace(prefix)
	if len(prefix) <= 12 {
		return prefix
	}
	return prefix[:12]
}

func mixedIterationWireGuardRequest(req MixedStartRequest, workerIndex int, iteration int) MixedStartRequest {
	out := cloneMixedStartRequest(req)
	out.WireGuard = cloneAnyMap(req.WireGuard)
	if prefix := stringFromAny(out.WireGuard["namespace_prefix"]); prefix != "" {
		suffix := fmt.Sprintf("-w%03d-i%03d", workerIndex, iteration)
		baseMax := 32 - len(suffix)
		if baseMax < 1 {
			baseMax = 1
		}
		out.WireGuard["namespace_prefix"] = sanitizeLinuxNameLimit(prefix, "sdp-client", baseMax) + suffix
	}
	if stringFromAny(out.WireGuard["interface_prefix"]) != "" {
		out.WireGuard["interface_prefix"] = fmt.Sprintf("wg%03di%03d", workerIndex%1000, iteration%1000)
	}
	return out
}

func buildMixedScenarioWorkers(req MixedStartRequest, parts []mixedScenarioPart) []mixedScenarioWorker {
	total := 0
	for _, part := range parts {
		total += maxInt(0, part.Concurrency)
	}
	if total <= 0 {
		total = maxInt(1, req.Concurrency)
	}
	ramp := time.Duration(secondsFromAny(req.RampUp)) * time.Second
	workers := make([]mixedScenarioWorker, 0, total)
	workerIndex := 0
	for _, part := range parts {
		for i := 0; i < part.Concurrency; i++ {
			workerIndex++
			workerPart := part
			workerPart.Concurrency = 1
			workerPart.Request = cloneMixedStartRequest(part.Request)
			workerPart.Request.Concurrency = 1
			workerPart.Request.RealBusiness = singleScenarioRealBusiness(workerPart.Request.RealBusiness, firstScenarioFromRealBusiness(workerPart.Request.RealBusiness), 1)
			workerPart.Request.RealBusiness["__single_execution"] = true
			workerPart.Request.Business["concurrency"] = 1
			if prefix := stringFromAny(workerPart.Request.WireGuard["namespace_prefix"]); prefix != "" {
				workerPart.Request.WireGuard["namespace_prefix"] = shortWireGuardNamespacePrefix(prefix, workerIndex)
			}
			if prefix := stringFromAny(workerPart.Request.WireGuard["interface_prefix"]); prefix != "" {
				workerPart.Request.WireGuard["interface_prefix"] = shortWireGuardInterfacePrefix(fmt.Sprintf("%s-u%03d", prefix, workerIndex))
			}
			delay := time.Duration(0)
			if ramp > 0 && total > 1 {
				delay = time.Duration(float64(ramp) * float64(workerIndex-1) / float64(total))
			}
			workers = append(workers, mixedScenarioWorker{
				WorkerIndex: workerIndex,
				WorkerCount: total,
				CSVOffset:   part.CSVOffset + i,
				Part:        workerPart,
				StartDelay:  delay,
			})
		}
	}
	return workers
}

func (s *Server) runMixedScenarioWorkerIteration(parent *Job, worker mixedScenarioWorker, iteration int, deadline time.Time) (*Job, map[string]any) {
	part := worker.Part
	part.Request.CSVContent = mixedWorkerIterationCSVContent(part.Request.CSVContent, worker.CSVOffset, worker.WorkerCount, iteration)
	part.Request = mixedIterationWireGuardRequest(part.Request, worker.WorkerIndex, iteration)
	part.Request.RealBusiness = cloneAnyMap(part.Request.RealBusiness)
	part.Request.RealBusiness["__journey_mode"] = firstNonEmptyString(worker.Part.Mode, "transactional")
	part.Request.RealBusiness["__worker_index"] = worker.WorkerIndex
	part.Request.RealBusiness["__iteration"] = iteration
	part.Request.RealBusiness["__virtual_user_id"] = fmt.Sprintf("vu-%03d-i%03d", worker.WorkerIndex, iteration)
	if !deadline.IsZero() {
		part.Request.RealBusiness["__deadline_unix"] = deadline.Unix()
	}
	outputDir := filepath.Join(parent.OutputDir, fmt.Sprintf("worker-%03d", worker.WorkerIndex), fmt.Sprintf("iteration-%03d", iteration))
	partJob := &Job{
		ID:        fmt.Sprintf("%s-w%03d-i%03d-%s", parent.ID, worker.WorkerIndex, iteration, safeNameFragment(part.ID)),
		Status:    "running",
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   fmt.Sprintf("mixed user scenario worker=%d iteration=%d scenario=%s", worker.WorkerIndex, iteration, part.Name),
		LogLines:  []string{},
		Kind:      "mixed_journey_part",
		LogMode:   parent.LogMode,
	}
	_ = os.MkdirAll(partJob.OutputDir, 0o755)
	appendJobLog(parent, fmt.Sprintf("worker %03d scenario started: scenario=%s iteration=%d", worker.WorkerIndex, part.Name, iteration))
	stopPropagated := make(chan struct{})
	go propagateMixedStop(parent, partJob, stopPropagated)
	done := make(chan struct{})
	go func() {
		s.runMixedJourneySingle(partJob, part.Request)
		close(done)
	}()
	if deadline.IsZero() {
		<-done
	} else {
		remaining := time.Until(deadline)
		grace := time.Duration(maxInt(30, secondsFromAny(part.Request.Timeout)+secondsFromAny(part.Request.Business["action_duration"])+secondsFromAny(part.Request.WireGuard["ready_timeout"]))) * time.Second
		if remaining <= 0 {
			select {
			case <-done:
			case <-time.After(grace):
				stopJobProcessTree(partJob, "real business planned duration grace elapsed")
			}
		} else {
			select {
			case <-done:
			case <-time.After(remaining):
				appendJobLog(parent, fmt.Sprintf("[INFO] worker %03d reached planned duration; waiting up to %s for current scenario to finish", worker.WorkerIndex, grace.Round(time.Second)))
				select {
				case <-done:
				case <-time.After(grace):
					stopJobProcessTree(partJob, "real business planned duration grace elapsed")
					select {
					case <-done:
					case <-time.After(15 * time.Second):
						appendJobLog(parent, fmt.Sprintf("[WARN] worker %03d did not stop within 15s after grace elapsed", worker.WorkerIndex))
					}
				}
			}
		}
	}
	close(stopPropagated)
	partJob.mu.Lock()
	partChildren := append([]*exec.Cmd(nil), partJob.Children...)
	partStatus := partJob.Status
	partJob.mu.Unlock()
	if len(partChildren) > 0 {
		parent.mu.Lock()
		parent.Children = append(parent.Children, partChildren...)
		parent.mu.Unlock()
	}
	summary := readSummaryMap(filepath.Join(partJob.OutputDir, "summary.json"))
	if len(summary) == 0 {
		summary = buildMixedSkeletonSummary(part.Request)
		summary["failed_users"] = 1
	}
	if reason := extractMixedControlFailure(filepath.Join(partJob.OutputDir, "control-loader.log")); reason != "" {
		summary["control_failure"] = reason
		if intFromAny(summary["failed_users"]) > 0 {
			summary["failure_top"] = []any{map[string]any{"stage": "login", "reason": reason, "count": maxInt(1, intFromAny(summary["failed_users"]))}}
		}
	}
	summary["scenario_id"] = part.ID
	summary["scenario_name"] = part.Name
	summary["worker_index"] = worker.WorkerIndex
	summary["iteration"] = iteration
	summary["part_status"] = partStatus
	summary["output_dir"] = partJob.OutputDir
	return partJob, summary
}

func sleepMixedWorkerPacing(job *Job, req MixedStartRequest, started time.Time, deadline time.Time) bool {
	_ = req
	// 事务型场景允许补充用户，但每个虚拟用户至少间隔一秒启动下一轮，避免空转把场景次数冲到数亿。
	const minScenarioInterval = time.Second
	for remaining := minScenarioInterval - time.Since(started); remaining > 0; remaining = minScenarioInterval - time.Since(started) {
		if mixedJobStopping(job) || (!deadline.IsZero() && !time.Now().Before(deadline)) {
			return false
		}
		wait := remaining
		if wait > 100*time.Millisecond {
			wait = 100 * time.Millisecond
		}
		time.Sleep(wait)
	}
	return !mixedJobStopping(job) && (deadline.IsZero() || time.Now().Before(deadline))
}

func importantMixedChildLogTail(job *Job, limit int) []string {
	if limit <= 0 {
		return nil
	}
	job.mu.Lock()
	lines := append([]string(nil), job.LogLines...)
	job.mu.Unlock()
	out := []string{}
	for i := len(lines) - 1; i >= 0 && len(out) < limit; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if strings.Contains(line, "[ERR]") || strings.Contains(line, "[WARN]") || strings.Contains(line, "failed") {
			out = append(out, line)
		}
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out
}

func firstScenarioFromRealBusiness(real map[string]any) map[string]any {
	scenarios := sliceFromAny(real["scenarios"])
	if len(scenarios) == 0 {
		return map[string]any{"id": "default", "name": "真实业务场景"}
	}
	return mapFromAny(scenarios[0])
}

func cloneMixedStartRequest(req MixedStartRequest) MixedStartRequest {
	req.Journey = cloneAnyMap(req.Journey)
	req.Control = cloneAnyMap(req.Control)
	req.WireGuard = cloneAnyMap(req.WireGuard)
	req.Business = cloneAnyMap(req.Business)
	req.Thresholds = cloneAnyMap(req.Thresholds)
	req.RealBusiness = cloneAnyMap(req.RealBusiness)
	return req
}

type mixedStepChainState struct {
	started          time.Time
	deadline         time.Time
	vars             map[string]bool
	virtualUser      *realBusinessVirtualUser
	stepResults      []any
	controlOK        int
	policyOK         int
	tunnelOK         int
	businessOK       int
	businessFailed   int
	appListOK        int
	appListFailed    int
	refreshOK        int
	refreshFailed    int
	logoutOK         int
	logoutFailed     int
	cleanupOK        int
	cleanupFailed    int
	businessSummary  map[string]any
	contextPath      string
	readyDiagnostics *readyDiagnostics
	controlReady     bool
	tunnelReady      bool
	failedUser       bool
}

type realBusinessVirtualUser struct {
	ID          string
	WorkerIndex int
	Iteration   int
	ScenarioID  string
	Scenario    string
	State       string
	Phase       string
	Action      string
	ActionName  string
	Reason      string
	StartedAt   time.Time
	UpdatedAt   time.Time
}

type realBusinessActionSchedulePlan struct {
	RunMode        string
	IntervalSec    int
	DurationSec    int
	WaitTimeoutSec int
	MaxTimes       int
	DelaySec       int
	StopWhen       string
}

func buildRealBusinessActionSchedulePlan(step map[string]any, req MixedStartRequest, fallbackDurationSec int) realBusinessActionSchedulePlan {
	schedule := mapFromAny(step["schedule"])
	config := mapFromAny(step["config"])
	runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), stringFromAny(step["runMode"]), "once")
	plan := realBusinessActionSchedulePlan{
		RunMode:        runMode,
		IntervalSec:    firstPositiveInt(intFromAny(schedule["intervalSec"]), intFromAny(schedule["interval_sec"]), intFromAny(config["intervalSec"]), intFromAny(config["interval_sec"])),
		DurationSec:    firstPositiveInt(intFromAny(schedule["durationSec"]), intFromAny(schedule["duration_sec"]), intFromAny(config["durationSec"]), intFromAny(config["duration_sec"]), fallbackDurationSec),
		WaitTimeoutSec: firstPositiveInt(intFromAny(schedule["waitTimeoutSec"]), intFromAny(schedule["wait_timeout_sec"]), intFromAny(config["waitSec"]), intFromAny(config["wait_sec"]), intFromAny(req.WireGuard["ready_timeout"]), secondsFromAny(req.Timeout)),
		MaxTimes:       firstPositiveInt(intFromAny(schedule["maxTimes"]), intFromAny(schedule["max_times"]), intFromAny(config["maxTimes"]), intFromAny(config["max_times"])),
		DelaySec:       firstPositiveInt(intFromAny(schedule["delaySec"]), intFromAny(schedule["delay_sec"]), intFromAny(config["delaySec"]), intFromAny(config["delay_sec"])),
		StopWhen:       firstNonEmptyString(stringFromAny(schedule["stopWhen"]), stringFromAny(schedule["stop_when"]), "journey_end"),
	}
	if plan.IntervalSec <= 0 {
		switch stringFromAny(step["action"]) {
		case "refresh_token":
			plan.IntervalSec = firstPositiveInt(secondsFromAny(req.Journey["refresh_token_interval"]), 300)
		case "app_list":
			plan.IntervalSec = firstPositiveInt(secondsFromAny(req.Journey["app_list_poll_interval"]), 60)
		default:
			plan.IntervalSec = 1
		}
	}
	if plan.DurationSec <= 0 {
		plan.DurationSec = 1
	}
	if plan.WaitTimeoutSec <= 0 {
		plan.WaitTimeoutSec = 30
	}
	return plan
}

func firstPositiveInt(values ...int) int {
	for _, value := range values {
		if value > 0 {
			return value
		}
	}
	return 0
}

func newRealBusinessVirtualUser(req MixedStartRequest) *realBusinessVirtualUser {
	real := mapFromAny(req.RealBusiness)
	scenario := firstScenarioFromRealBusiness(real)
	workerIndex := intFromAny(real["__worker_index"])
	iteration := intFromAny(real["__iteration"])
	id := firstNonEmptyString(stringFromAny(real["__virtual_user_id"]), fmt.Sprintf("vu-%03d-i%03d", maxInt(1, workerIndex), maxInt(1, iteration)))
	now := time.Now()
	return &realBusinessVirtualUser{
		ID:          id,
		WorkerIndex: workerIndex,
		Iteration:   iteration,
		ScenarioID:  firstNonEmptyString(stringFromAny(scenario["id"]), stringFromAny(real["scenario_id"]), "default"),
		Scenario:    firstNonEmptyString(stringFromAny(scenario["name"]), stringFromAny(real["scenario_name"]), "真实业务场景"),
		State:       "pending",
		StartedAt:   now,
		UpdatedAt:   now,
	}
}

func (vu *realBusinessVirtualUser) transition(state, phase, action, actionName, reason string) {
	if vu == nil {
		return
	}
	vu.State = firstNonEmptyString(state, vu.State)
	vu.Phase = phase
	vu.Action = action
	vu.ActionName = actionName
	vu.Reason = reason
	vu.UpdatedAt = time.Now()
}

func (vu *realBusinessVirtualUser) snapshot() map[string]any {
	if vu == nil {
		return nil
	}
	return map[string]any{
		"id":            vu.ID,
		"worker_index":  vu.WorkerIndex,
		"iteration":     vu.Iteration,
		"scenario_id":   vu.ScenarioID,
		"scenario_name": vu.Scenario,
		"state":         vu.State,
		"phase":         vu.Phase,
		"action":        vu.Action,
		"action_name":   vu.ActionName,
		"reason":        vu.Reason,
		"started_at":    vu.StartedAt.Format(time.RFC3339),
		"updated_at":    vu.UpdatedAt.Format(time.RFC3339),
	}
}

func enabledRealBusinessSteps(req MixedStartRequest) []map[string]any {
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	steps := []map[string]any{}
	for _, raw := range sliceFromAny(scenario["steps"]) {
		step := mapFromAny(raw)
		if !boolFromAny(step["enabled"]) {
			continue
		}
		steps = append(steps, step)
	}
	return steps
}

func (s *Server) runMixedJourneyStepChain(job *Job, req MixedStartRequest) {
	state := &mixedStepChainState{
		started:     time.Now(),
		deadline:    realBusinessSingleJourneyDeadline(req),
		vars:        initialRealBusinessVars(),
		virtualUser: newRealBusinessVirtualUser(req),
		contextPath: filepath.Join(job.OutputDir, "user_contexts.jsonl"),
	}
	state.virtualUser.transition("initializing", "init", "", "", "")
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	root, hasFlow, flowErr := flow.FromScenario(scenario)
	if hasFlow {
		appendJobLog(job, fmt.Sprintf("real business flow start root=%s", root.ID))
		if flowErr != nil {
			state.failedUser = true
			appendJobLog(job, fmt.Sprintf("[ERR] real business flow validation failed: %v", flowErr))
		} else {
			flowCtx := context.Background()
			cancel := func() {}
			if !state.deadline.IsZero() {
				flowCtx, cancel = context.WithDeadline(flowCtx, state.deadline)
			}
			defer cancel()
			stepIndex := 0
			flowEvent := flow.Event{}
			executor := &flow.Executor{
				Stop: func() bool { return mixedJobStopping(job) },
				Condition: func(expression string) (bool, error) {
					return evaluateRealBusinessFlowCondition(state.vars, expression)
				},
				StopLoop: func(spec flow.Loop) bool {
					return (spec.StopWhen == "stage_end" || spec.StopWhen == "journey_end") && !state.deadline.IsZero() && !time.Now().Before(state.deadline)
				},
				OnAction: func(event flow.Event) { flowEvent = event },
				Action: func(_ context.Context, node flow.Node, iteration int) error {
					stepIndex++
					step := normalizeFlowAction(node.Action)
					step["id"] = node.ID
					step["flow_node_id"] = node.ID
					step["flow_node_kind"] = string(node.Kind)
					step["flow_iteration"] = iteration
					step["flow_path"] = flowEvent.Path
					step["flow_branch"] = flowEvent.BranchID
					if stringFromAny(step["name"]) == "" {
						step["name"] = node.Name
					}
					if !s.runMixedJourneyStep(job, req, state, step, stepIndex-1) && stringFromAny(step["failure_policy"]) == "stop_user" {
						return fmt.Errorf("flow action %q failed with stop_user", node.ID)
					}
					return nil
				},
			}
			if err := executor.Execute(flowCtx, root); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
				state.failedUser = true
				appendJobLog(job, fmt.Sprintf("[ERR] real business flow failed: %v", err))
			}
		}
	} else {
		steps := enabledRealBusinessSteps(req)
		appendJobLog(job, fmt.Sprintf("real business step chain start steps=%d", len(steps)))
		journeyMode := firstNonEmptyString(stringFromAny(mapFromAny(req.RealBusiness)["__journey_mode"]), stringFromAny(scenario["mode"]), "transactional")
		longLived := journeyMode == "long_lived" || journeyMode == "hybrid"
		executionSteps := steps
		cleanupSteps := []map[string]any{}
		if longLived {
			executionSteps = []map[string]any{}
			for _, step := range steps {
				if realBusinessStepIsCleanup(step) {
					cleanupSteps = append(cleanupSteps, step)
				} else {
					executionSteps = append(executionSteps, step)
				}
			}
		}
		for index, step := range executionSteps {
			if mixedJobStopping(job) {
				break
			}
			if longLived && realBusinessStepIsWindowAction(step) {
				continue
			}
			if !s.runMixedJourneyStep(job, req, state, step, index) && stringFromAny(step["failure_policy"]) == "stop_user" {
				break
			}
		}
		if longLived && !state.failedUser {
			state.virtualUser.transition("online", "online", "", "在线窗口", "")
			s.runMixedLongLivedOnlineWindow(job, req, state, executionSteps)
		}
		if longLived {
			state.virtualUser.transition("cleanup", "cleanup", "", "退出清理", "")
			for index, step := range cleanupSteps {
				if mixedJobStopping(job) {
					break
				}
				_ = s.runMixedJourneyStep(job, req, state, step, len(executionSteps)+index)
			}
		}
	}
	ensureMixedStepChainRelease(job, req, state)
	summary := buildMixedJourneySummary(req, state.started, state.controlOK, state.policyOK, state.tunnelOK, state.businessOK, state.businessFailed, state.appListOK, state.appListFailed, state.refreshOK, state.refreshFailed, state.logoutOK, state.logoutFailed, state.cleanupOK, state.cleanupFailed, state.businessSummary)
	if state.failedUser && intFromAny(summary["failed_users"]) == 0 {
		summary["failed_users"] = 1
	}
	if state.failedUser {
		state.virtualUser.transition("failed", state.virtualUser.Phase, state.virtualUser.Action, state.virtualUser.ActionName, state.virtualUser.Reason)
	} else if mixedJobStopping(job) {
		state.virtualUser.transition("cleanup", state.virtualUser.Phase, state.virtualUser.Action, state.virtualUser.ActionName, "任务停止")
	} else {
		state.virtualUser.transition("done", "done", "", "场景完成", "")
	}
	summary["step_results"] = state.stepResults
	if vu := state.virtualUser.snapshot(); len(vu) > 0 {
		summary["virtual_users"] = []any{vu}
	}
	attachReadyDiagnosticsSummary(summary, state.readyDiagnostics)
	enrichRealBusinessMetricModel(summary)
	summary["implementation"] = "real_business_step_chain_v1"
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	writeMixedJourneySnapshot(job.OutputDir, summary)
	writeMixedJourneyDebug(job.OutputDir, req, state)
	thresholdFailed := mapFromAny(summary["thresholds"])["pass"] == false
	stopping := mixedJobStopping(job)
	job.mu.Lock()
	if stopping {
		job.Status = "stopped"
	} else if intFromAny(summary["failed_users"]) > 0 {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = fmt.Sprintf("real business step chain has %d failed users", intFromAny(summary["failed_users"]))
	} else if thresholdFailed {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = "real business step chain thresholds failed"
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.FinishedAt = time.Now()
	job.mu.Unlock()
	appendJobLog(job, "real business step chain completed")
}

func evaluateRealBusinessFlowCondition(vars map[string]bool, expression string) (bool, error) {
	expression = strings.TrimSpace(expression)
	for _, operator := range []string{"!=", "=="} {
		if parts := strings.SplitN(expression, operator, 2); len(parts) == 2 {
			key := strings.TrimSpace(parts[0])
			if key == "" {
				return false, errors.New("condition variable is empty")
			}
			want := strings.EqualFold(strings.Trim(strings.TrimSpace(parts[1]), "\"'"), "true")
			matched := vars[key] == want
			if operator == "!=" {
				matched = !matched
			}
			return matched, nil
		}
	}
	if expression == "" {
		return false, errors.New("condition is empty")
	}
	return vars[expression], nil
}

func ensureMixedStepChainRelease(job *Job, req MixedStartRequest, state *mixedStepChainState) {
	if state == nil {
		return
	}
	logoutEnabled := true
	if raw, exists := req.Journey["logout"]; exists {
		logoutEnabled = boolFromAny(raw)
	}
	if logoutEnabled && state.logoutOK == 0 && state.logoutFailed == 0 && state.controlReady && state.controlOK > 0 {
		limit := state.controlOK
		if state.tunnelOK > 0 {
			limit = state.tunnelOK
		}
		appendJobLog(job, fmt.Sprintf("release guard: best-effort logout clients=%d", limit))
		ok, failed := runMixedLogoutStage(job, req, state.contextPath, limit)
		state.logoutOK += ok
		state.logoutFailed += failed
	}
	if state.cleanupOK == 0 && state.cleanupFailed == 0 && state.tunnelOK > 0 && firstNonEmptyString(stringFromAny(req.Journey["cleanup_policy"]), "always") == "always" {
		state.cleanupOK, state.cleanupFailed = runMixedCleanupStage(job, req, state.tunnelOK, state.businessFailed+state.refreshFailed+state.logoutFailed)
	}
}

func realBusinessSingleJourneyDeadline(req MixedStartRequest) time.Time {
	real := mapFromAny(req.RealBusiness)
	if unix := int64(numberFromAny(real["__deadline_unix"])); unix > 0 {
		return time.Unix(unix, 0)
	}
	durationSec := secondsFromAny(req.Duration)
	if durationSec <= 0 {
		durationSec = intFromAny(real["planned_duration_sec"])
	}
	if durationSec <= 0 {
		return time.Time{}
	}
	return time.Now().Add(time.Duration(durationSec) * time.Second)
}

func realBusinessStepIsCleanup(step map[string]any) bool {
	action := stringFromAny(step["action"])
	phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	runMode := stringFromAny(step["run_mode"])
	return phase == "cleanup" || runMode == "on_exit" || action == "logout" || action == "cleanup_client"
}

func realBusinessStepIsWindowAction(step map[string]any) bool {
	action := stringFromAny(step["action"])
	phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), "once")
	return runMode == "interval" || runMode == "continuous" || phase == "online" || phase == "business" || action == "refresh_token" || action == "app_list" || action == "business_access"
}

func realBusinessVirtualUserStateForAction(action, phase string) string {
	switch {
	case action == "business_access" || phase == "business":
		return "business_running"
	case phase == "cleanup" || action == "logout" || action == "cleanup_client":
		return "cleanup"
	case phase == "online" || action == "refresh_token" || action == "app_list":
		return "online"
	default:
		return "initializing"
	}
}

func realBusinessVirtualUserStateAfterAction(action, phase string) string {
	switch action {
	case "create_client", "wait_ready":
		return "ready"
	case "business_access":
		return "online"
	case "logout", "cleanup_client":
		return "cleanup"
	}
	if phase == "online" || phase == "business" {
		return "online"
	}
	if phase == "cleanup" {
		return "cleanup"
	}
	return "initializing"
}

func (s *Server) runMixedLongLivedOnlineWindow(job *Job, req MixedStartRequest, state *mixedStepChainState, steps []map[string]any) {
	if state == nil || state.deadline.IsZero() || !time.Now().Before(state.deadline) {
		return
	}
	onlineSteps := []map[string]any{}
	businessSteps := []map[string]any{}
	for _, step := range steps {
		runMode := firstNonEmptyString(stringFromAny(step["run_mode"]), "once")
		phase := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(stringFromAny(step["action"])))
		if runMode == "interval" || phase == "online" {
			onlineSteps = append(onlineSteps, step)
		}
		if runMode == "continuous" || phase == "business" {
			businessSteps = append(businessSteps, step)
		}
	}
	remaining := time.Until(state.deadline)
	if remaining <= 0 || (len(onlineSteps) == 0 && len(businessSteps) == 0) {
		return
	}
	appendJobLog(job, fmt.Sprintf("long-lived online window start remaining=%s online_actions=%d business_actions=%d", remaining.Round(time.Second), len(onlineSteps), len(businessSteps)))
	if len(businessSteps) > 0 && state.tunnelReady {
		req.Business = cloneAnyMap(req.Business)
		req.Duration = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business["action_duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		for _, step := range businessSteps {
			if mixedJobStopping(job) || time.Now().After(state.deadline) {
				break
			}
			_ = s.runMixedJourneyStep(job, req, state, step, intFromAny(step["index"]))
		}
	} else {
		req.Duration = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		req.Business = cloneAnyMap(req.Business)
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, int(remaining.Seconds())))
		for _, step := range onlineSteps {
			if mixedJobStopping(job) || time.Now().After(state.deadline) {
				break
			}
			if stringFromAny(step["action"]) == "refresh_token" || stringFromAny(step["action"]) == "app_list" {
				_ = s.runMixedJourneyStep(job, req, state, step, intFromAny(step["index"]))
			}
		}
	}
	if time.Now().Before(state.deadline) {
		sleepMixedStage(job, time.Until(state.deadline))
	}
	appendJobLog(job, "long-lived online window completed")
}

func (s *Server) runMixedJourneyStep(job *Job, req MixedStartRequest, state *mixedStepChainState, step map[string]any, index int) bool {
	action := stringFromAny(step["action"])
	stageName := realBusinessActionStage(action)
	if stageName == "" {
		stageName = action
	}
	phaseName := firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action))
	actionName := firstNonEmptyString(stringFromAny(step["name"]), action)
	if state != nil && state.virtualUser != nil {
		stateName := realBusinessVirtualUserStateForAction(action, phaseName)
		state.virtualUser.transition(stateName, phaseName, action, actionName, "")
	}
	missing := missingRealBusinessVars(state.vars, stringSliceFromAny(step["input_vars"]))
	if len(missing) > 0 {
		reason := "缺少输入变量: " + strings.Join(missing, ",")
		status := "failed"
		if state.failedUser {
			status = "skipped"
			reason = "上游动作失败，" + reason
		} else {
			state.failedUser = true
		}
		if state.virtualUser != nil {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
		state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, status, reason, missing))
		level := "[ERR]"
		verb := "blocked"
		if status == "skipped" {
			level = "[WARN]"
			verb = "skipped"
		}
		appendJobLog(job, fmt.Sprintf("%s step %s %s: %s", level, firstNonEmptyString(stringFromAny(step["name"]), action), verb, reason))
		return false
	}
	if skip, reason := shouldSkipMixedJourneyStep(state, action); skip {
		if state.virtualUser != nil && state.failedUser {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
		state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, "skipped", reason, nil))
		appendJobLog(job, fmt.Sprintf("[WARN] step %s skipped: %s", firstNonEmptyString(stringFromAny(step["name"]), action), reason))
		return false
	}
	appendJobLog(job, fmt.Sprintf("step %d start: %s action=%s", index+1, firstNonEmptyString(stringFromAny(step["name"]), action), action))
	success := true
	reason := ""
	switch action {
	case "login", "access_policy", "device_report":
		success, reason = s.ensureMixedControlContext(job, req, state)
	case "create_client", "wait_ready":
		success, reason = ensureMixedTunnelReady(job, req, state, step)
	case "business_access":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，业务访问未执行"
			state.failedUser = true
			if state.controlOK > 0 && state.tunnelOK == 0 {
				state.tunnelOK = 0
			}
			break
		}
		plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Duration))
		if strings.EqualFold(plan.RunMode, "once") {
			plan.DurationSec = 1
			req.Business = cloneAnyMap(req.Business)
			req.Business["iterations"] = 1
		}
		req.Business = cloneAnyMap(req.Business)
		req.Business["action_duration"] = fmt.Sprintf("%ds", maxInt(1, plan.DurationSec))
		req.Business["duration"] = fmt.Sprintf("%ds", maxInt(1, plan.DurationSec))
		var summary map[string]any
		var done, failed int
		var err error
		summary, done, failed, err = s.runMixedBusinessStage(job, req, state.contextPath, state.tunnelOK)
		state.businessSummary = summary
		state.businessOK += done
		state.businessFailed += failed
		if err != nil {
			success = false
			reason = err.Error()
		}
	case "app_list":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，应用列表刷新未执行"
			state.failedUser = true
			break
		}
		ok, failed := runMixedAppListStage(job, req, state.contextPath, state.tunnelOK, step)
		state.appListOK += ok
		state.appListFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("应用列表刷新失败 %d 次", failed)
		}
	case "refresh_token":
		if !state.tunnelReady {
			success = false
			reason = "客户端隧道未 Ready，refreshToken 未执行"
			state.failedUser = true
			break
		}
		ok, failed := runMixedTokenRefreshStage(job, req, state.contextPath, state.tunnelOK, step)
		state.refreshOK += ok
		state.refreshFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("refreshToken 失败 %d 次", failed)
		}
	case "logout":
		if !state.controlReady {
			success = false
			reason = "控制层上下文未 Ready，登出未执行"
			state.failedUser = true
			break
		}
		limit := state.controlOK
		if state.tunnelOK > 0 {
			limit = state.tunnelOK
		}
		ok, failed := runMixedLogoutStage(job, req, state.contextPath, limit)
		state.logoutOK += ok
		state.logoutFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("登出失败 %d 次", failed)
		}
	case "cleanup_client":
		ok, failed := runMixedCleanupStage(job, req, state.tunnelOK, state.businessFailed+state.refreshFailed+state.logoutFailed)
		state.cleanupOK += ok
		state.cleanupFailed += failed
		success = failed == 0
		if !success {
			reason = fmt.Sprintf("客户端清理失败 %d 次", failed)
		}
	case "wait":
		plan := buildRealBusinessActionSchedulePlan(step, req, 0)
		waitSec := plan.DelaySec
		if waitSec <= 0 {
			waitSec = intFromAny(mapFromAny(step["config"])["waitSec"])
		}
		if waitSec > 0 {
			sleepMixedStage(job, time.Duration(waitSec)*time.Second)
		}
	default:
		success = false
		reason = "不支持的真实业务动作: " + action
	}
	status := "success"
	if !success {
		status = "failed"
		state.failedUser = true
		if state.virtualUser != nil {
			state.virtualUser.transition("failed", phaseName, action, actionName, reason)
		}
	}
	if success {
		for _, name := range stringSliceFromAny(step["output_vars"]) {
			if name != "" {
				state.vars[name] = true
			}
		}
		for _, name := range realBusinessStageOutputVars(stageName) {
			state.vars[name] = true
		}
		if state.virtualUser != nil {
			nextState := realBusinessVirtualUserStateAfterAction(action, phaseName)
			state.virtualUser.transition(nextState, phaseName, action, actionName, "")
		}
	}
	state.stepResults = append(state.stepResults, buildMixedStepExecutionResult(step, index, stageName, phaseName, status, reason, nil))
	if success {
		sleepMixedStepAfterAction(job, step, action)
	}
	appendJobLog(job, fmt.Sprintf("step %d done: %s status=%s", index+1, firstNonEmptyString(stringFromAny(step["name"]), action), status))
	return success
}

func sleepMixedStepAfterAction(job *Job, step map[string]any, action string) {
	if action == "wait" {
		return
	}
	config := mapFromAny(step["config"])
	seconds := intFromAny(config["waitSec"])
	if seconds <= 0 {
		seconds = intFromAny(config["thinkSec"])
	}
	if seconds <= 0 && action != "business_access" {
		seconds = intFromAny(config["durationSec"])
	}
	if seconds > 0 {
		appendJobLog(job, fmt.Sprintf("step %s wait %ds", firstNonEmptyString(stringFromAny(step["name"]), action), seconds))
		sleepMixedStage(job, time.Duration(seconds)*time.Second)
	}
}

func shouldSkipMixedJourneyStep(state *mixedStepChainState, action string) (bool, string) {
	switch action {
	case "create_client", "wait_ready":
		if state.failedUser && !state.controlReady {
			return true, "控制层上下文未就绪，上游控制动作已失败"
		}
	case "business_access", "app_list", "refresh_token":
		if state.failedUser && !state.tunnelReady {
			return true, "客户端隧道未 Ready，上游动作已失败"
		}
	case "logout":
		if state.failedUser && !state.controlReady {
			return true, "控制层上下文未 Ready，上游控制动作已失败"
		}
	case "cleanup_client":
		if state.tunnelOK <= 0 {
			return true, "没有已创建客户端，清理动作跳过"
		}
	}
	return false, ""
}

func (s *Server) ensureMixedControlContext(job *Job, req MixedStartRequest, state *mixedStepChainState) (bool, string) {
	if state.controlReady {
		// 同一虚拟用户的控制上下文只生成一次，后续节点明确标记为复用，避免结果页误认为重复发送了控制请求。
		return true, "复用本虚拟用户已生成的登录/访问策略上下文，未重复发送控制层请求"
	}
	if err := s.runMixedControlStage(job, req); err != nil {
		state.failedUser = true
		return false, err.Error()
	}
	contexts, err := loadWireGuardClientContexts(state.contextPath, req.Concurrency)
	if err != nil {
		state.failedUser = true
		return false, err.Error()
	}
	state.controlOK = len(contexts)
	state.policyOK = len(contexts)
	state.controlReady = len(contexts) > 0
	if !state.controlReady {
		state.failedUser = true
		return false, "控制层未生成可用用户上下文"
	}
	for _, name := range realBusinessStageOutputVars("login") {
		state.vars[name] = true
	}
	for _, name := range realBusinessStageOutputVars("policy") {
		state.vars[name] = true
	}
	return true, ""
}

func ensureMixedTunnelReady(job *Job, req MixedStartRequest, state *mixedStepChainState, step map[string]any) (bool, string) {
	if state.readyDiagnostics == nil {
		state.readyDiagnostics = newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
	}
	if state.tunnelReady {
		// namespace 与握手已就绪时仅复用已有隧道，保留执行回执以说明真实运行路径。
		return true, "复用已创建且握手就绪的客户端隧道，未重复创建 namespace"
	}
	if !state.controlReady {
		state.readyDiagnostics.RecordFailure(ReadyStageContext, ReadyReasonContextMissingVIP4, ReadyFailureSample{Error: "control context is not ready"})
		return false, "控制层上下文未就绪，无法创建客户端隧道"
	}
	if runtime.GOOS != "linux" {
		state.readyDiagnostics.RecordFailure(ReadyStageAgent, ReadyReasonIPCommandMissing, ReadyFailureSample{Error: "non-linux agent"})
		return false, "非 Linux Agent 不支持 WireGuard namespace 客户端"
	}
	if step != nil {
		plan := buildRealBusinessActionSchedulePlan(step, req, secondsFromAny(req.Timeout))
		if plan.WaitTimeoutSec > 0 {
			req.WireGuard = cloneAnyMap(req.WireGuard)
			req.WireGuard["ready_timeout"] = fmt.Sprintf("%ds", plan.WaitTimeoutSec)
		}
	}
	created, err := runMixedWireGuardStage(job, req, state.contextPath, state.controlOK, state.readyDiagnostics)
	if err != nil {
		state.failedUser = true
		stage, reason := classifyReadyError(err)
		state.readyDiagnostics.RecordFailure(stage, reason, ReadyFailureSample{Error: err.Error()})
		return false, err.Error()
	}
	state.tunnelOK = created
	state.tunnelReady = created >= maxInt(1, state.controlOK)
	if !state.tunnelReady {
		state.failedUser = true
		return false, fmt.Sprintf("客户端隧道 handshake Ready 数不足: ready=%d expected=%d", created, maxInt(1, state.controlOK))
	}
	for _, name := range realBusinessStageOutputVars("tunnel_ready") {
		state.vars[name] = true
	}
	return true, ""
}

func attachReadyDiagnosticsSummary(summary map[string]any, d *readyDiagnostics) {
	if summary == nil || d == nil {
		return
	}
	summary["ready_diagnostics"] = d.Summary()
	observation := cloneAnyMap(mapFromAny(summary["observation"]))
	observation["mode"] = d.mode
	observation["sample_limit"] = d.sampleLimit
	observation["detail_logs"] = d.mode == "debug"
	summary["observation"] = observation
}

func attachMixedObservationSummary(summary map[string]any, req MixedStartRequest) {
	if summary == nil {
		return
	}
	mode := mixedObservationMode(req)
	summary["observation"] = map[string]any{
		"mode":                  mode,
		"sample_limit":          mixedReadySampleLimit(req),
		"detail_logs":           mode == "debug",
		"ready_preflight_users": mixedReadyPreflightUsers(req),
	}
}

func classifyReadyError(err error) (ReadyStage, ReadyReason) {
	text := strings.ToLower(errorText(err))
	switch {
	case strings.Contains(text, "ip command"):
		return ReadyStageAgent, ReadyReasonIPCommandMissing
	case strings.Contains(text, "wg command"):
		return ReadyStageAgent, ReadyReasonWGCommandMissing
	case strings.Contains(text, "namespace"):
		return ReadyStageLocal, ReadyReasonNamespaceCreateFailed
	case strings.Contains(text, "route"):
		return ReadyStageLocal, ReadyReasonRouteConfigFailed
	case strings.Contains(text, "wg") || strings.Contains(text, "wireguard"):
		return ReadyStageLocal, ReadyReasonWGInterfaceCreateFailed
	case strings.Contains(text, "endpoint"):
		return ReadyStageServer, ReadyReasonEndpointUnreachable
	case strings.Contains(text, "peer"):
		return ReadyStageServer, ReadyReasonServerPeerNotFound
	case strings.Contains(text, "handshake"):
		return ReadyStageHandshake, ReadyReasonHandshakeTimeout
	default:
		return ReadyStageHandshake, ReadyReasonUnknown
	}
}

func classifyReadyHealth(item WireGuardClientHealth) (ReadyStage, ReadyReason) {
	switch {
	case strings.TrimSpace(item.Error) != "":
		return classifyReadyError(errors.New(item.Error))
	case !item.NamespaceExists:
		return ReadyStageLocal, ReadyReasonNamespaceCreateFailed
	case !item.InterfaceExists:
		return ReadyStageLocal, ReadyReasonWGInterfaceCreateFailed
	case !item.AddressConfigured || item.RoutesConfigured <= 0:
		return ReadyStageLocal, ReadyReasonRouteConfigFailed
	case !item.PeerConfigured:
		return ReadyStageServer, ReadyReasonServerPeerNotFound
	case item.LatestHandshakeUnix <= 0:
		return ReadyStageHandshake, ReadyReasonHandshakeTimeout
	default:
		return ReadyStageHandshake, ReadyReasonUnknown
	}
}

func readyFailureSampleFromHealth(item WireGuardClientHealth) ReadyFailureSample {
	return ReadyFailureSample{
		User:       item.Username,
		Namespace:  item.Namespace,
		VIP4:       item.Address,
		AllowedIPs: strings.Join(item.ObservedRoutes, ","),
		Endpoint:   item.Endpoint,
		Error:      firstNonEmptyString(item.Error, strings.Join(item.Warnings, "; ")),
	}
}

func missingRealBusinessVars(vars map[string]bool, inputs []string) []string {
	missing := []string{}
	for _, name := range inputs {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if !vars[name] {
			missing = append(missing, name)
		}
	}
	return missing
}

func buildMixedStepExecutionResult(step map[string]any, index int, stageName, phaseName, status, reason string, missing []string) map[string]any {
	action := stringFromAny(step["action"])
	return map[string]any{
		"index":          index + 1,
		"step_id":        step["id"],
		"flow_node_id":   firstNonEmptyString(stringFromAny(step["flow_node_id"]), stringFromAny(step["id"])),
		"flow_node_kind": stringFromAny(step["flow_node_kind"]),
		"flow_iteration": intFromAny(step["flow_iteration"]),
		"flow_path":      stringFromAny(step["flow_path"]),
		"flow_branch":    stringFromAny(step["flow_branch"]),
		"step_name":      firstNonEmptyString(stringFromAny(step["name"]), action),
		"action":         action,
		"type":           step["type"],
		"stage":          stageName,
		"phase":          phaseName,
		"run_mode":       firstNonEmptyString(stringFromAny(step["run_mode"]), "once"),
		"schedule":       mapFromAny(step["schedule"]),
		"status":         status,
		"success":        status == "success",
		"asset":          firstNonEmptyString(stringFromAny(mapFromAny(step["asset_ref"])["name"]), stringFromAny(mapFromAny(step["asset_ref"])["id"]), "-"),
		"asset_ref":      step["asset_ref"],
		"input_vars":     stringSliceFromAny(step["input_vars"]),
		"output_vars":    stringSliceFromAny(step["output_vars"]),
		"missing_vars":   missing,
		"failure_policy": step["failure_policy"],
		"retry_policy":   mapFromAny(step["retry_policy"]),
		"reason":         reason,
	}
}

// normalizeFlowAction bridges GUI camelCase action fields to the legacy
// executor contract while leaving nested action config untouched.
func normalizeFlowAction(raw map[string]any) map[string]any {
	step := cloneAnyMap(raw)
	for camel, snake := range map[string]string{
		"runMode": "run_mode", "inputVars": "input_vars", "outputVars": "output_vars",
		"assetRef": "asset_ref", "failurePolicy": "failure_policy", "retryPolicy": "retry_policy",
		"variableBindings": "variable_bindings",
	} {
		if _, exists := step[snake]; !exists && step[camel] != nil {
			step[snake] = step[camel]
		}
	}
	return step
}

func (s *Server) runMixedJourneySingle(job *Job, req MixedStartRequest) {
	req.RealBusiness = cloneAnyMap(req.RealBusiness)
	req.RealBusiness["__single_execution"] = true
	s.runMixedJourneySkeleton(job, req)
}

func (s *Server) runMixedControlStage(job *Job, req MixedStartRequest) error {
	control := req.Control
	host := stringFromAny(control["host"])
	port := intFromAny(control["port"])
	if host == "" || port <= 0 {
		return errors.New("control.host/control.port is required")
	}
	jobDir := filepath.Dir(job.OutputDir)
	csvPath := filepath.Join(jobDir, cleanName(firstNonEmptyString(req.CSVName, "users.csv"), "users.csv"))
	if strings.TrimSpace(req.CSVContent) == "" {
		return errors.New("csv_content is required")
	}
	if err := os.WriteFile(csvPath, []byte(req.CSVContent), 0o644); err != nil {
		return err
	}
	scenarioPath := filepath.Join(jobDir, "mixed-control-scenario.json")
	contextOut := filepath.Join(job.OutputDir, "user_contexts.jsonl")
	controlDuration := firstNonEmptyString(stringFromAny(control["duration"]), req.RampUp, "60s")
	controlIterations := "0"
	singleExecution := boolFromAny(mapFromAny(req.RealBusiness)["__single_execution"])
	if singleExecution {
		controlIterations = "1"
		controlDuration = firstNonEmptyString(stringFromAny(control["action_duration"]), stringFromAny(control["timeout"]), req.Timeout, "10s")
	}
	scenarioContent := prepareMixedControlScenarioContent(stringFromAny(control["scenario_content"]), csvPath, req.Concurrency, controlDuration, firstNonEmptyString(stringFromAny(control["timeout"]), req.Timeout, "10s"), singleExecution)
	if err := os.WriteFile(scenarioPath, []byte(scenarioContent), 0o644); err != nil {
		return err
	}
	args := []string{
		"-host", host,
		"-port", fmt.Sprintf("%d", port),
		"-csv", csvPath,
		"-public-key", stringFromAny(control["public_key"]),
		"-duration", controlDuration,
		"-iterations", controlIterations,
		"-concurrency", fmt.Sprintf("%d", maxInt(1, req.Concurrency)),
		"-timeout", firstNonEmptyString(stringFromAny(control["timeout"]), req.Timeout, "10s"),
		"-mode", firstNonEmptyString(stringFromAny(control["mode"]), "reuse_connection"),
		"-scenario", "full",
		fmt.Sprintf("-insecure=%t", boolFromAny(control["insecure"])),
		"-wireguard-key-strategy", firstNonEmptyString(stringFromAny(control["wireguard_key_strategy"]), "per_user"),
		"-wireguard-peer-public-key", firstNonEmptyString(stringFromAny(control["wireguard_peer_public_key"]), defaultWireGuardPeerPublicKey),
		"-wireguard-endpoint", stringFromAny(control["wireguard_endpoint"]),
		"-scenario-file", scenarioPath,
		"-user-context-output", contextOut,
		"-output", filepath.Join(job.OutputDir, "control"),
	}
	appendJobLog(job, "stage login/policy start")
	out, err := runCommandCombinedForJob(job, s.loaderBin, args, jobDir, mixedControlCommandTimeout(req))
	_ = os.WriteFile(filepath.Join(job.OutputDir, "control-loader.log"), out, 0o644)
	for _, line := range strings.Split(string(out), "\n") {
		if strings.TrimSpace(line) != "" {
			appendJobLog(job, "[control] "+strings.TrimSpace(line))
		}
	}
	if err != nil {
		return err
	}
	if _, err := os.Stat(contextOut); err != nil {
		return fmt.Errorf("user_contexts.jsonl not generated: %w", err)
	}
	appendJobLog(job, "stage login/policy done")
	return nil
}

func prepareMixedControlScenarioContent(raw string, csvPath string, concurrency int, duration string, timeoutText string, singleExecution bool) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return raw
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(trimmed), &body); err != nil {
		return raw
	}
	body["csv"] = csvPath
	body["csv_path"] = csvPath
	body["concurrency"] = maxInt(1, concurrency)
	if strings.TrimSpace(stringFromAny(body["wireguardEndpoint"])) == "" {
		if endpoint := defaultWireGuardEndpointForScenario(body); endpoint != "" {
			body["wireguardEndpoint"] = endpoint
		}
	}
	if strings.TrimSpace(duration) != "" {
		body["duration"] = duration
	}
	if strings.TrimSpace(timeoutText) != "" {
		body["timeout"] = timeoutText
	}
	if singleExecution {
		body["iterations"] = 1
		delete(body, "phases")
		body["precheck"] = false
		body["accessPolicyRps"] = 0
	}
	b, err := json.MarshalIndent(body, "", "  ")
	if err != nil {
		return raw
	}
	return string(b)
}

func defaultWireGuardEndpointForScenario(body map[string]any) string {
	host := strings.TrimSpace(stringFromAny(body["host"]))
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		if parsedHost, _, err := net.SplitHostPort(host); err == nil && strings.TrimSpace(parsedHost) != "" {
			host = parsedHost
		}
	}
	return net.JoinHostPort(host, "60002")
}

func runMixedWireGuardStage(job *Job, req MixedStartRequest, contextPath string, limit int, diag *readyDiagnostics) (int, error) {
	if _, err := exec.LookPath("ip"); err != nil {
		return 0, fmt.Errorf("ip command unavailable: %w", err)
	}
	if _, err := exec.LookPath("wg"); err != nil {
		return 0, fmt.Errorf("wg command unavailable: %w", err)
	}
	wgReq := WireGuardClientsStartRequest{
		ClientCount:              maxInt(1, limit),
		NamespacePrefix:          firstNonEmptyString(stringFromAny(req.WireGuard["namespace_prefix"]), "sdp-client"),
		WireGuardInterfacePrefix: firstNonEmptyString(stringFromAny(req.WireGuard["interface_prefix"]), "wg-sdp"),
		ContextPath:              contextPath,
		CleanupPolicy:            "manual",
		CleanupExisting:          true,
	}
	if err := validateWireGuardClientsRequest(&wgReq); err != nil {
		return 0, err
	}
	contexts, err := loadWireGuardClientContexts(contextPath, wgReq.ClientCount)
	if err != nil {
		return 0, err
	}
	instances, err := buildWireGuardClientInstances(contexts, wgReq, job.OutputDir)
	if err != nil {
		return 0, err
	}
	appendJobLog(job, fmt.Sprintf("stage wireguard start clients=%d", len(instances)))
	createJob := &Job{
		ID:        job.ID + "-wireguard",
		Status:    "running",
		OutputDir: job.OutputDir,
		StartedAt: time.Now(),
		Command:   "mixed embedded wireguard clients",
		LogLines:  []string{},
		Kind:      "wireguard_clients",
	}
	runWireGuardClientsJobInline(createJob, instances, wgReq)
	for _, line := range createJob.LogLines {
		appendJobLog(job, "[wireguard] "+line)
	}
	if createJob.Status != "done" {
		return 0, errors.New(createJob.Error)
	}
	probeURL := ""
	if strings.EqualFold(strings.TrimSpace(stringFromAny(req.WireGuard["ready_mode"])), "business_probe") {
		probeURL = firstNonEmptyString(
			firstBusinessProbeURLFromScenarioContent(stringFromAny(req.Business["scenario_content"])),
			stringFromAny(req.WireGuard["business_probe_url"]),
		)
		if probeURL == "" {
			appendJobLog(job, "[WARN] wireguard business probe skipped: no business_probe_url or business interface URL")
		}
	}
	return waitMixedWireGuardHandshakeReady(job, req, instances, len(instances), probeURL, boolFromAny(req.Business["insecure_tls"]), diag), nil
}

func waitMixedWireGuardHandshakeReady(job *Job, req MixedStartRequest, instances []WireGuardClientInstance, expected int, probeURL string, insecureTLS bool, diag *readyDiagnostics) int {
	if expected <= 0 || len(instances) == 0 {
		return 0
	}
	timeoutSec := secondsFromAny(req.WireGuard["ready_timeout"])
	if timeoutSec <= 0 {
		timeoutSec = secondsFromAny(req.Timeout)
	}
	if timeoutSec < 5 {
		timeoutSec = 30
	}
	deadline := time.Now().Add(time.Duration(timeoutSec) * time.Second)
	lastReady := 0
	lastHandshakeReady := 0
	lastHealth := []WireGuardClientHealth{}
	for {
		health := collectWireGuardClientHealth(nil, instances)
		lastHealth = health
		lastReady = countConfiguredReadyWireGuardClients(health)
		lastHandshakeReady = countHandshakeReadyWireGuardClients(health)
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, health, "", "manual")
		appendJobLog(job, fmt.Sprintf("wireguard configured ready=%d/%d handshake=%d/%d", lastReady, expected, lastHandshakeReady, expected))
		if lastHandshakeReady >= expected || mixedJobStopping(job) || time.Now().After(deadline) {
			break
		}
		if strings.TrimSpace(probeURL) != "" {
			pending := wireGuardInstancesWithoutHandshake(instances, health)
			if len(pending) > 0 {
				triggerWireGuardBusinessProbe(job, pending, probeURL, insecureTLS, 2)
				health = collectWireGuardClientHealth(nil, instances)
				lastHealth = health
				lastReady = countConfiguredReadyWireGuardClients(health)
				lastHandshakeReady = countHandshakeReadyWireGuardClients(health)
				writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, health, "", "manual")
				appendJobLog(job, fmt.Sprintf("wireguard after business probe ready=%d/%d handshake=%d/%d", lastReady, expected, lastHandshakeReady, expected))
				if lastHandshakeReady >= expected || mixedJobStopping(job) || time.Now().After(deadline) {
					break
				}
			}
		}
		sleepMixedStage(job, time.Second)
	}
	if lastReady >= expected && lastHandshakeReady < expected {
		appendJobLog(job, fmt.Sprintf("[WARN] wireguard configured ready but handshake not observed for all clients: handshake=%d expected=%d timeout=%ds", lastHandshakeReady, expected, timeoutSec))
	}
	if lastHandshakeReady < expected {
		appendJobLog(job, fmt.Sprintf("[WARN] wireguard handshake timeout: configured=%d expected=%d handshake=%d timeout=%ds", lastReady, expected, lastHandshakeReady, timeoutSec))
		writeMixedWireGuardReadyDiagnostics(job, instances, lastHealth, expected, lastReady, lastHandshakeReady, timeoutSec)
		for _, item := range lastHealth {
			if item.Ready && item.LatestHandshakeUnix > 0 {
				continue
			}
			warnings := strings.Join(item.Warnings, "; ")
			if warnings == "" {
				warnings = "no warnings"
			}
			appendJobLog(job, fmt.Sprintf("[WARN] wireguard health detail namespace=%s interface=%s ready=%t namespace_exists=%t interface_exists=%t address=%t routes=%d peer=%t handshake=%d age=%d warnings=%s",
				item.Namespace, item.Interface, item.Ready, item.NamespaceExists, item.InterfaceExists, item.AddressConfigured, item.RoutesConfigured, item.PeerConfigured, item.LatestHandshakeUnix, item.LatestHandshakeAgeSec, warnings))
		}
	}
	recordMixedReadyDiagnostics(diag, instances, lastHealth, expected)
	return lastHandshakeReady
}

func recordMixedReadyDiagnostics(diag *readyDiagnostics, instances []WireGuardClientInstance, health []WireGuardClientHealth, expected int) {
	if diag == nil {
		return
	}
	total := maxInt(expected, len(instances))
	for i := 0; i < total; i++ {
		if i < len(health) {
			item := health[i]
			if item.Ready && item.LatestHandshakeUnix > 0 {
				diag.RecordSuccess(ReadyStageHandshake, item.LatestHandshakeAgeSec)
				continue
			}
			stage, reason := classifyReadyHealth(item)
			diag.RecordFailure(stage, reason, readyFailureSampleFromHealth(item))
			continue
		}
		if i < len(instances) {
			diag.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, readyFailureSampleFromInstance(instances[i], "health not collected"))
			continue
		}
		diag.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{Error: "health not collected"})
	}
}

func readyFailureSampleFromInstance(inst WireGuardClientInstance, errText string) ReadyFailureSample {
	return ReadyFailureSample{
		User:       inst.Username,
		Namespace:  inst.Namespace,
		VIP4:       inst.Address,
		AllowedIPs: inst.AllowedIPs,
		Endpoint:   inst.Endpoint,
		Error:      errText,
	}
}

func wireGuardInstancesWithoutHandshake(instances []WireGuardClientInstance, health []WireGuardClientHealth) []WireGuardClientInstance {
	out := []WireGuardClientInstance{}
	for i, inst := range instances {
		if i < len(health) && health[i].Ready && health[i].LatestHandshakeUnix > 0 {
			continue
		}
		out = append(out, inst)
	}
	return out
}

func writeMixedWireGuardReadyDiagnostics(job *Job, instances []WireGuardClientInstance, health []WireGuardClientHealth, expected, configuredReady, handshakeReady, timeoutSec int) {
	if job == nil || strings.TrimSpace(job.OutputDir) == "" {
		return
	}
	clients := make([]map[string]any, 0, len(instances))
	for i, inst := range instances {
		var item WireGuardClientHealth
		if i < len(health) {
			item = health[i]
		} else {
			item = inspectWireGuardClientHealth(inst)
		}
		clients = append(clients, map[string]any{
			"index":                     inst.Index,
			"namespace":                 inst.Namespace,
			"interface":                 inst.Interface,
			"username":                  inst.Username,
			"dev_id":                    inst.DevID,
			"address":                   inst.Address,
			"endpoint":                  inst.Endpoint,
			"allowed_ips":               inst.AllowedIPs,
			"gateway_tunnel_ip":         inst.GatewayTunnelIP,
			"mtu":                       inst.MTU,
			"namespace_exists":          item.NamespaceExists,
			"interface_exists":          item.InterfaceExists,
			"address_configured":        item.AddressConfigured,
			"routes_configured":         item.RoutesConfigured,
			"observed_routes":           item.ObservedRoutes,
			"peer_configured":           item.PeerConfigured,
			"expected_peer_public_key":  shortPeerKey(item.ExpectedPeerPublicKey),
			"observed_peer_public_keys": shortPeerKeys(item.ObservedPeerPublicKeys),
			"latest_handshake_unix":     item.LatestHandshakeUnix,
			"latest_handshake_age_sec":  item.LatestHandshakeAgeSec,
			"transfer_rx_bytes":         item.TransferRxBytes,
			"transfer_tx_bytes":         item.TransferTxBytes,
			"persistent_keepalive_sec":  item.PersistentKeepaliveSec,
			"ready_configured":          item.Ready,
			"handshake_ready":           item.Ready && item.LatestHandshakeUnix > 0,
			"warnings":                  item.Warnings,
			"error":                     item.Error,
		})
	}
	writeJSONFile(filepath.Join(job.OutputDir, "wireguard_ready_diagnostics.json"), map[string]any{
		"expected":         expected,
		"configured_ready": configuredReady,
		"handshake_ready":  handshakeReady,
		"timeout_sec":      timeoutSec,
		"clients":          clients,
	})
}

func triggerWireGuardBusinessProbe(job *Job, instances []WireGuardClientInstance, probeURL string, insecureTLS bool, maxTimeSec int) {
	if len(instances) == 0 {
		return
	}
	probeURL = strings.TrimSpace(probeURL)
	if probeURL == "" {
		return
	}
	appendJobLog(job, fmt.Sprintf("wireguard business probe start url=%s clients=%d", probeURL, len(instances)))
	if maxTimeSec <= 0 {
		maxTimeSec = 8
	}
	maxTime := strconv.Itoa(maxTimeSec)
	results := make([]map[string]any, 0, len(instances))
	for _, inst := range instances {
		before := inspectWireGuardClientHealth(inst)
		args := []string{"netns", "exec", inst.Namespace, "curl", "-sS", "-o", "/dev/null", "-w", "http_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}", "--max-time", maxTime, probeURL}
		if insecureTLS {
			args = append([]string{"netns", "exec", inst.Namespace, "curl", "-k", "-sS", "-o", "/dev/null", "-w", "http_code=%{http_code} remote_ip=%{remote_ip} time_total=%{time_total}", "--max-time", maxTime}, probeURL)
		}
		out, err := commandOutput("ip", args...)
		after := inspectWireGuardClientHealth(inst)
		result := map[string]any{
			"namespace":           inst.Namespace,
			"interface":           inst.Interface,
			"username":            inst.Username,
			"address":             inst.Address,
			"allowed_ips":         inst.AllowedIPs,
			"endpoint":            inst.Endpoint,
			"probe_url":           probeURL,
			"probe_output":        strings.TrimSpace(out),
			"probe_error":         errorText(err),
			"ready_before":        before.Ready,
			"handshake_before":    before.LatestHandshakeUnix,
			"ready_after":         after.Ready,
			"handshake_after":     after.LatestHandshakeUnix,
			"handshake_age_after": after.LatestHandshakeAgeSec,
			"routes":              after.ObservedRoutes,
			"peer_configured":     after.PeerConfigured,
			"warnings":            after.Warnings,
		}
		results = append(results, result)
		if err != nil {
			appendJobLog(job, fmt.Sprintf("[WARN] wireguard business probe namespace=%s user=%s url=%s failed: %v output=%s allowed_ips=%s routes=%s",
				inst.Namespace, inst.Username, probeURL, err, strings.TrimSpace(out), inst.AllowedIPs, strings.Join(after.ObservedRoutes, ",")))
			continue
		}
		appendJobLog(job, fmt.Sprintf("wireguard business probe namespace=%s user=%s url=%s output=%s handshake_before=%d handshake_after=%d allowed_ips=%s",
			inst.Namespace, inst.Username, probeURL, strings.TrimSpace(out), before.LatestHandshakeUnix, after.LatestHandshakeUnix, inst.AllowedIPs))
	}
	writeJSONFile(filepath.Join(job.OutputDir, "wireguard_probe_diagnostics.json"), map[string]any{
		"probe_url": probeURL,
		"clients":   results,
	})
	appendJobLog(job, "wireguard business probe completed")
}

func firstBusinessProbeURLFromScenarioContent(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		return ""
	}
	interfaces := map[string]map[string]any{}
	for _, item := range sliceFromAny(body["interfaces"]) {
		iface := mapFromAny(item)
		id := stringFromAny(iface["id"])
		if id != "" {
			interfaces[id] = iface
		}
	}
	for _, rawScenario := range sliceFromAny(body["scenarios"]) {
		scenario := mapFromAny(rawScenario)
		for _, rawStep := range sliceFromAny(scenario["steps"]) {
			step := mapFromAny(rawStep)
			if step["enabled"] == false {
				continue
			}
			if url := stringFromAny(interfaces[stringFromAny(step["interface_id"])]["url"]); url != "" {
				return url
			}
		}
	}
	for _, iface := range interfaces {
		if url := stringFromAny(iface["url"]); url != "" {
			return url
		}
	}
	return ""
}

func countConfiguredReadyWireGuardClients(items []WireGuardClientHealth) int {
	count := 0
	for _, item := range items {
		if item.Ready {
			count++
		}
	}
	return count
}

func countHandshakeReadyWireGuardClients(items []WireGuardClientHealth) int {
	count := 0
	for _, item := range items {
		if item.Ready && item.LatestHandshakeUnix > 0 {
			count++
		}
	}
	return count
}

func runWireGuardClientsJobInline(job *Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest) {
	server := &Server{}
	server.runWireGuardClientsJob(job, instances, req)
}

func (s *Server) runMixedBusinessStage(job *Job, req MixedStartRequest, contextPath string, limit int) (map[string]any, int, int, error) {
	return s.runMixedBusinessStageWithStartHook(job, req, contextPath, limit, nil)
}

func (s *Server) runMixedBusinessStageWithStartHook(job *Job, req MixedStartRequest, contextPath string, limit int, onStart func(*Job)) (map[string]any, int, int, error) {
	if strings.TrimSpace(s.businessLoaderBin) == "" {
		return nil, 0, limit, errors.New("business-loader unavailable")
	}
	if _, err := exec.LookPath("ip"); err != nil {
		return nil, 0, limit, fmt.Errorf("ip command unavailable: %w", err)
	}
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		return nil, 0, limit, err
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		return nil, 0, limit, err
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	if limit <= 0 {
		return nil, 0, 0, errors.New("no wireguard clients available for business stage")
	}
	jobDir := filepath.Dir(job.OutputDir)
	scenarioPath := filepath.Join(jobDir, "mixed-business-scenario.json")
	scenarioContent := stringFromAny(req.Business["scenario_content"])
	if strings.TrimSpace(scenarioContent) == "" {
		return nil, 0, limit, errors.New("business.scenario_content is required")
	}
	if err := os.WriteFile(scenarioPath, []byte(scenarioContent), 0o644); err != nil {
		return nil, 0, limit, err
	}
	iterations := maxInt(1, intFromAny(req.Business["iterations"]))
	if boolFromAny(req.Business["__continuous"]) {
		iterations = 0
	}
	businessReq := WireGuardClientsBusinessStartRequest{
		BusinessStartRequest: BusinessStartRequest{
			Duration:           firstNonEmptyString(stringFromAny(req.Business["action_duration"]), stringFromAny(req.Business["duration"]), req.Timeout, "10s"),
			Iterations:         iterations,
			Concurrency:        maxInt(1, intFromAny(req.Business["concurrency"])),
			RPS:                numberFromAny(req.Business["rps"]),
			Timeout:            firstNonEmptyString(stringFromAny(req.Business["timeout"]), req.Timeout, "10s"),
			InsecureTLS:        boolFromAny(req.Business["insecure_tls"]),
			KeepAlive:          boolFromAny(req.Business["keep_alive"]),
			ConnectionMode:     firstNonEmptyString(stringFromAny(req.Business["connection_mode"]), "request"),
			FailureSampleLimit: intFromAny(req.Business["failure_sample_limit"]),
			PullIntervalSec:    intFromAny(req.Business["pull_interval_sec"]),
			ScenarioPath:       scenarioPath,
		},
		ClientCount:     limit,
		TokenRefreshSec: secondsFromAny(req.Journey["refresh_token_interval"]),
	}
	if businessReq.FailureSampleLimit <= 0 {
		businessReq.FailureSampleLimit = 20
	}
	if businessReq.PullIntervalSec <= 0 {
		businessReq.PullIntervalSec = 5
	}
	if err := validateWireGuardClientsBusinessStart(&businessReq.BusinessStartRequest); err != nil {
		return nil, 0, limit, err
	}
	appendJobLog(job, fmt.Sprintf("stage business start clients=%d duration=%s rps=%.2f", limit, businessReq.Duration, businessReq.RPS))
	businessJob := &Job{
		ID:        job.ID + "-business",
		Status:    "running",
		OutputDir: filepath.Join(job.OutputDir, "mixed_business"),
		StartedAt: time.Now(),
		Command:   fmt.Sprintf("mixed embedded namespace business clients=%d", limit),
		LogLines:  []string{},
		Kind:      "wireguard_business",
	}
	if err := os.MkdirAll(businessJob.OutputDir, 0o755); err != nil {
		return nil, 0, limit, err
	}
	if onStart != nil {
		onStart(businessJob)
	}
	if strings.EqualFold(businessReq.ConnectionMode, "hold_open") {
		go s.runWireGuardClientsBusinessJob(businessJob, scenarioPath, instances[:limit], contexts[:limit], businessReq)
	} else {
		go s.runNamespaceWorkerPoolBusinessJob(businessJob, scenarioPath, instances[:limit], contexts[:limit], businessReq)
	}
	for _, line := range businessJob.LogLines {
		appendJobLog(job, "[business] "+line)
	}
	summary, _ := readSummaryPreferLive(businessJob.OutputDir, false)
	if len(summary) == 0 {
		if b, err := os.ReadFile(filepath.Join(businessJob.OutputDir, "business_summary.json")); err == nil {
			_ = json.Unmarshal(b, &summary)
		}
	}
	if businessScenarioContentHasWork(scenarioContent) {
		summary["configured_business_work"] = true
	}
	done, failed := mixedBusinessStageClientCounts(summary, limit, businessJob.Status)
	if businessRequestFailures, businessReason := businessSummaryFailure(summary); businessRequestFailures > 0 {
		if businessJob.Status == "done" {
			businessJob.Status = "failed"
			businessJob.ExitCode = 1
			businessJob.Error = businessReason
		}
	}
	if businessJob.Status != "done" && businessJob.Status != "stopped" {
		return summary, done, failed, errors.New(firstNonEmptyString(businessJob.Error, "business stage failed"))
	}
	if businessJob.Status == "stopped" {
		appendJobLog(job, fmt.Sprintf("stage business stopped success=%d failed=%d", done, failed))
	} else {
		appendJobLog(job, fmt.Sprintf("stage business done success=%d failed=%d", done, failed))
	}
	return summary, done, failed, nil
}

func runMixedAppListStage(job *Job, req MixedStartRequest, contextPath string, limit int, step map[string]any) (int, int) {
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		appendJobLog(job, "[WARN] app_list stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		appendJobLog(job, "[WARN] app_list stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	success, failed := 0, 0
	if step == nil {
		step = map[string]any{"action": "app_list", "run_mode": "interval"}
	}
	plan := buildRealBusinessActionSchedulePlan(step, req, firstPositiveInt(secondsFromAny(req.Business["duration"]), secondsFromAny(req.Duration)))
	rounds := realBusinessScheduleRounds(plan)
	appendJobLog(job, fmt.Sprintf("stage app_list schedule start clients=%d interval=%ds rounds=%d", limit, plan.IntervalSec, rounds))
	for round := 0; round < rounds; round++ {
		if round > 0 {
			sleepMixedStage(job, time.Duration(plan.IntervalSec)*time.Second)
		}
		if mixedJobStopping(job) {
			break
		}
		for i := 0; i < limit; i++ {
			ctx, err := parseWireGuardTokenContext(contexts[i])
			if err != nil {
				failed++
				appendJobLog(job, fmt.Sprintf("[WARN] %s appList context invalid: %v", instances[i].Namespace, err))
				continue
			}
			if err := requestWireGuardAppListInNamespace(instances[i].Namespace, ctx, boolFromAny(req.Business["insecure_tls"])); err != nil {
				failed++
				appendJobLog(job, fmt.Sprintf("[WARN] %s appList user=%s round=%d failed: %v", instances[i].Namespace, ctx.Username, round+1, err))
				continue
			}
			success++
		}
	}
	appendJobLog(job, fmt.Sprintf("stage app_list schedule done success=%d failed=%d", success, failed))
	return success, failed
}

func mixedJobStopping(job *Job) bool {
	job.mu.Lock()
	defer job.mu.Unlock()
	return job.Status == "stopping" || job.StopReason != ""
}

func sleepMixedStage(job *Job, duration time.Duration) {
	if duration <= 0 {
		return
	}
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.Now().Add(duration)
	for time.Now().Before(deadline) {
		if mixedJobStopping(job) {
			return
		}
		<-ticker.C
	}
}

func runMixedTokenRefreshOnce(job *Job, req MixedStartRequest, contextPath string, limit int) (int, int) {
	return runMixedTokenRefreshRound(job, req, contextPath, limit, 1)
}

func runMixedTokenRefreshStage(job *Job, req MixedStartRequest, contextPath string, limit int, step map[string]any) (int, int) {
	plan := buildRealBusinessActionSchedulePlan(step, req, firstPositiveInt(secondsFromAny(req.Business["duration"]), secondsFromAny(req.Duration)))
	rounds := realBusinessScheduleRounds(plan)
	success, failed := 0, 0
	appendJobLog(job, fmt.Sprintf("stage refresh schedule start clients=%d interval=%ds rounds=%d", limit, plan.IntervalSec, rounds))
	for round := 0; round < rounds; round++ {
		if mixedJobStopping(job) {
			break
		}
		if round > 0 {
			sleepMixedStage(job, time.Duration(plan.IntervalSec)*time.Second)
		}
		ok, fail := runMixedTokenRefreshRound(job, req, contextPath, limit, round+1)
		success += ok
		failed += fail
	}
	appendJobLog(job, fmt.Sprintf("stage refresh schedule done success=%d failed=%d", success, failed))
	return success, failed
}

func realBusinessScheduleRounds(plan realBusinessActionSchedulePlan) int {
	interval := maxInt(1, plan.IntervalSec)
	duration := maxInt(interval, plan.DurationSec)
	rounds := maxInt(1, int(math.Ceil(float64(duration)/float64(interval))))
	if plan.MaxTimes > 0 && rounds > plan.MaxTimes {
		rounds = plan.MaxTimes
	}
	return rounds
}

func runMixedTokenRefreshRound(job *Job, req MixedStartRequest, contextPath string, limit int, round int) (int, int) {
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		appendJobLog(job, "[WARN] refresh stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		appendJobLog(job, "[WARN] refresh stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	limit = minInt(limit, len(instances))
	limit = minInt(limit, len(contexts))
	success, failed := 0, 0
	appendJobLog(job, fmt.Sprintf("stage refresh round=%d start clients=%d", round, limit))
	for i := 0; i < limit; i++ {
		ctx, err := parseWireGuardTokenContext(contexts[i])
		if err != nil {
			failed++
			appendJobLog(job, fmt.Sprintf("[WARN] %s refresh context invalid: %v", instances[i].Namespace, err))
			continue
		}
		nextToken, err := refreshWireGuardTokenInNamespace(instances[i].Namespace, ctx, boolFromAny(req.Business["insecure_tls"]))
		if err != nil {
			failed++
			appendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken user=%s round=%d failed: %v", instances[i].Namespace, ctx.Username, round, err))
			continue
		}
		if nextToken != "" {
			ctx.Token = nextToken
		}
		success++
	}
	appendJobLog(job, fmt.Sprintf("stage refresh round=%d done success=%d failed=%d", round, success, failed))
	return success, failed
}

func runMixedLogoutStage(job *Job, req MixedStartRequest, contextPath string, limit int) (int, int) {
	contexts, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		appendJobLog(job, "[WARN] logout stage skipped: "+err.Error())
		return 0, maxInt(1, limit)
	}
	instances, instErr := readWireGuardClientInstances(job.OutputDir)
	if instErr != nil {
		appendJobLog(job, "[WARN] logout stage has no client namespace list, continue with control contexts: "+instErr.Error())
	}
	limit = minInt(limit, len(contexts))
	if limit <= 0 {
		return 0, 0
	}
	success, failed := 0, 0
	appendJobLog(job, fmt.Sprintf("stage logout start clients=%d", limit))
	for i := 0; i < limit; i++ {
		label := fmt.Sprintf("context-%03d", i+1)
		if i < len(instances) && strings.TrimSpace(instances[i].Namespace) != "" {
			label = instances[i].Namespace
		}
		ctx, err := parseWireGuardTokenContext(contexts[i])
		if err != nil {
			failed++
			appendJobLog(job, fmt.Sprintf("[WARN] %s logout context invalid: %v", label, err))
			continue
		}
		if err := logoutWireGuardClient(ctx, boolFromAny(req.Business["insecure_tls"])); err != nil {
			failed++
			appendJobLog(job, fmt.Sprintf("[WARN] %s logout user=%s failed: %v", label, ctx.Username, err))
			continue
		}
		success++
	}
	appendJobLog(job, fmt.Sprintf("stage logout done success=%d failed=%d", success, failed))
	return success, failed
}

func runMixedCleanupStage(job *Job, req MixedStartRequest, created int, stageFailures int) (int, int) {
	policy := firstNonEmptyString(stringFromAny(req.Journey["cleanup_policy"]), "always")
	instances, err := readWireGuardClientInstances(job.OutputDir)
	if err != nil {
		appendJobLog(job, "[WARN] cleanup stage skipped: "+err.Error())
		return 0, maxInt(0, created)
	}
	if policy == "manual" {
		appendJobLog(job, "stage cleanup skipped by manual policy")
		return 0, 0
	}
	if policy == "on_success" && stageFailures > 0 {
		appendJobLog(job, "stage cleanup skipped by on_success policy")
		return 0, 0
	}
	cleanupWireGuardClientInstances(job, instances)
	writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, instances, nil, "", policy)
	appendJobLog(job, fmt.Sprintf("stage cleanup done clients=%d policy=%s", len(instances), policy))
	return len(instances), 0
}

func mixedControlCommandTimeout(req MixedStartRequest) time.Duration {
	seconds := secondsFromAny(req.Control["duration"]) + secondsFromAny(req.Timeout) + 10
	if seconds < 20 {
		seconds = 20
	}
	return time.Duration(seconds) * time.Second
}

func runCommandCombinedForJob(job *Job, bin string, args []string, dir string, timeout time.Duration) ([]byte, error) {
	ctx := context.Background()
	cancel := func() {}
	if timeout > 0 {
		var timeoutCancel context.CancelFunc
		ctx, timeoutCancel = context.WithTimeout(ctx, timeout)
		cancel = timeoutCancel
	}
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = dir
	applyHiddenProcess(cmd)
	job.mu.Lock()
	job.Children = append(job.Children, cmd)
	job.mu.Unlock()
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return out, fmt.Errorf("command timed out after %s", timeout.Round(time.Second))
	}
	return out, err
}

func stopJobProcessTree(job *Job, reason string) {
	job.mu.Lock()
	if job.Status == "running" || job.Status == "starting" {
		job.Status = "stopping"
	}
	if job.StopReason == "" {
		job.StopReason = reason
	}
	p := job.Process
	children := append([]*exec.Cmd(nil), job.Children...)
	job.mu.Unlock()
	if p != nil {
		_ = p.Kill()
	}
	for _, cmd := range children {
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	}
}

func propagateMixedStop(parent, child *Job, done <-chan struct{}) {
	for {
		select {
		case <-done:
			return
		default:
		}
		if !mixedJobStopping(parent) {
			time.Sleep(200 * time.Millisecond)
			continue
		}
		stopJobProcessTree(child, "stopped by parent mixed scenario")
		return
	}
}

func logoutWireGuardClient(ctx wireGuardTokenContext, insecureTLS bool) error {
	url := fmt.Sprintf("https://%s:%s/controller/authn/logout", ctx.Host, ctx.Port)
	body := map[string]any{
		"riskData": buildWireGuardRefreshRiskData(ctx),
		"extData":  map[string]any{"token": ctx.Token},
	}
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	args := []string{"-sS", "-X", "POST", url, "-H", "Content-Type: application/json", "--data-binary", string(b), "--max-time", "10"}
	if insecureTLS {
		args = append([]string{"-k"}, args...)
	}
	out, err := commandOutput("curl", args...)
	if err != nil {
		return err
	}
	var resp map[string]any
	if err := json.Unmarshal([]byte(out), &resp); err != nil {
		return fmt.Errorf("invalid logout response: %w; body=%s", err, strings.TrimSpace(out))
	}
	if code := strings.TrimSpace(stringFromAny(resp["code"])); code != "" && code != "0" {
		return fmt.Errorf("business code=%s msg=%s", code, stringFromAny(resp["msg"]))
	}
	return nil
}

func requestWireGuardAppListInNamespace(namespace string, ctx wireGuardTokenContext, insecureTLS bool) error {
	url := fmt.Sprintf("https://%s:%s/controller/strategy/appList", ctx.Host, ctx.Port)
	body := map[string]any{
		"riskData": buildWireGuardRefreshRiskData(ctx),
		"extData": map[string]any{
			"token": ctx.Token,
			"app": map[string]any{
				"pageNum":  1,
				"pageSize": 20,
				"tag":      "",
				"appIds":   []any{},
			},
		},
	}
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	args := []string{"netns", "exec", namespace, "curl", "-sS", "-X", "POST", url, "-H", "Content-Type: application/json", "--data-binary", string(b), "--max-time", "10"}
	if insecureTLS {
		args = append([]string{"netns", "exec", namespace, "curl", "-k"}, args[4:]...)
	}
	out, err := commandOutput("ip", args...)
	if err != nil {
		return err
	}
	var resp map[string]any
	if err := json.Unmarshal([]byte(out), &resp); err != nil {
		return fmt.Errorf("invalid appList response: %w; body=%s", err, strings.TrimSpace(out))
	}
	if code := strings.TrimSpace(stringFromAny(resp["code"])); code != "" && code != "0" {
		return fmt.Errorf("business code=%s msg=%s", code, stringFromAny(resp["msg"]))
	}
	return nil
}

func findMixedBusinessP95(summary map[string]any) float64 {
	if len(summary) == 0 {
		return 0
	}
	for _, key := range []string{"p95_ms", "business_p95_ms", "business_p95", "p95"} {
		if v := numberFromAny(summary[key]); v > 0 {
			return v
		}
	}
	normalize := func(group map[string]any) float64 {
		v := numberFromAny(group["p95_ms"])
		if v <= 0 {
			return 0
		}
		if intFromAny(group["success"]) <= 0 {
			return 0
		}
		return v
	}
	maxP95 := 0.0
	for _, group := range mapFromAny(summary["business_scenarios"]) {
		if p95 := normalize(mapFromAny(group)); p95 > maxP95 {
			maxP95 = p95
		}
	}
	for _, group := range mapFromAny(summary["business_interfaces"]) {
		if p95 := normalize(mapFromAny(group)); p95 > maxP95 {
			maxP95 = p95
		}
	}
	return maxP95
}

func findMixedBusinessAvg(summary map[string]any) float64 {
	if len(summary) == 0 {
		return 0
	}
	for _, key := range []string{"avg_ms", "business_avg_ms", "business_avg", "average_ms", "average"} {
		if v := numberFromAny(summary[key]); v > 0 {
			return v
		}
	}
	var weighted float64
	var total int
	add := func(group map[string]any) {
		success := intFromAny(group["success"])
		if success <= 0 {
			return
		}
		count := intFromAny(group["count"])
		if count <= 0 {
			count = success
		}
		avg := numberFromAny(group["avg_ms"])
		if avg <= 0 {
			avg = numberFromAny(group["p50_ms"])
		}
		if avg <= 0 {
			return
		}
		weighted += avg * float64(count)
		total += count
	}
	for _, group := range mapFromAny(summary["business_scenarios"]) {
		add(mapFromAny(group))
	}
	if total == 0 {
		for _, group := range mapFromAny(summary["business_interfaces"]) {
			add(mapFromAny(group))
		}
	}
	if total <= 0 {
		return 0
	}
	return weighted / float64(total)
}

func evaluateMixedThresholds(summary map[string]any, req MixedStartRequest) map[string]any {
	stageMap := mapFromAny(summary["stages"])
	checks := []map[string]any{}
	pass := true
	addRateCheck := func(name, label string, threshold any) {
		stage := mapFromAny(stageMap[name])
		success := intFromAny(stage["success"])
		failed := intFromAny(stage["fail"])
		total := success + failed
		rate := 0.0
		if total > 0 {
			rate = float64(failed) * 100 / float64(total)
		}
		limit := numberFromAny(threshold)
		ok := limit <= 0 || rate <= limit
		if !ok {
			pass = false
		}
		checks = append(checks, map[string]any{
			"name":      name,
			"label":     label,
			"type":      "error_rate",
			"value":     rate,
			"threshold": limit,
			"pass":      ok,
			"success":   success,
			"fail":      failed,
		})
	}
	addP95Check := func(name, label string, value, threshold any) {
		v := numberFromAny(value)
		limit := numberFromAny(threshold)
		ok := limit <= 0 || v <= limit
		if !ok {
			pass = false
		}
		checks = append(checks, map[string]any{
			"name":      name,
			"label":     label,
			"type":      "p95_ms",
			"value":     v,
			"threshold": limit,
			"pass":      ok,
		})
	}
	thresholds := req.Thresholds
	addRateCheck("login", "登录失败率", thresholds["max_login_error_rate"])
	addRateCheck("policy", "策略失败率", thresholds["max_policy_error_rate"])
	addRateCheck("tunnel_ready", "隧道失败率", thresholds["max_tunnel_error_rate"])
	if boolFromAny(req.Business["enabled"]) {
		addRateCheck("business", "业务错误率", thresholds["max_business_error_rate"])
		addP95Check("business_p95", "业务 P95", mapFromAny(stageMap["business"])["p95_ms"], thresholds["max_business_p95_ms"])
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		addRateCheck("refresh", "刷新失败率", thresholds["max_refresh_error_rate"])
	}
	if boolFromAny(req.Journey["logout"]) {
		addRateCheck("logout", "登出失败率", thresholds["max_logout_error_rate"])
	}
	addP95Check("login_p95", "登录 P95", mapFromAny(stageMap["login"])["p95_ms"], thresholds["max_login_p95_ms"])
	addP95Check("tunnel_ready_p95", "隧道 Ready P95", mapFromAny(stageMap["tunnel_ready"])["p95_ms"], thresholds["max_tunnel_ready_p95_ms"])
	return map[string]any{
		"pass":   pass,
		"checks": checks,
	}
}

func buildMixedJourneySummary(req MixedStartRequest, started time.Time, controlOK, policyOK, tunnelOK, businessOK, businessFailed, appListOK, appListFailed, refreshOK, refreshFailed, logoutOK, logoutFailed, cleanupOK, cleanupFailed int, businessSummary map[string]any) map[string]any {
	summary := buildMixedSkeletonSummary(req)
	attachMixedObservationSummary(summary, req)
	total := maxInt(1, req.Concurrency)
	stageFailures := maxInt(0, total-controlOK) + maxInt(0, controlOK-tunnelOK) + businessFailed + appListFailed + refreshFailed + logoutFailed
	failedUsers := minInt(total, maxInt(0, stageFailures))
	completed := maxInt(0, total-failedUsers)
	onlineEffective := minInt(controlOK, policyOK)
	onlineEffective = minInt(onlineEffective, tunnelOK)
	if boolFromAny(req.Journey["refresh_token"]) && refreshOK+refreshFailed > 0 {
		onlineEffective = minInt(onlineEffective, refreshOK)
	}
	summary["completed_users"] = completed
	summary["failed_users"] = failedUsers
	summary["peak_online_users"] = onlineEffective
	summary["online_effective_peak"] = onlineEffective
	summary["online_effective_current"] = onlineEffective
	summary["peak_ready_clients"] = tunnelOK
	summary["configured_concurrency"] = total
	summary["journey_attempts"] = total
	summary["cumulative_journeys"] = total
	if stageMap, ok := summary["stages"].(map[string]any); ok {
		stageMap["login"] = map[string]any{"success": controlOK, "fail": maxInt(0, total-controlOK), "p95_ms": 0}
		stageMap["policy"] = map[string]any{"success": policyOK, "fail": maxInt(0, total-policyOK), "p95_ms": 0}
		stageMap["tunnel_ready"] = map[string]any{"success": tunnelOK, "fail": maxInt(0, controlOK-tunnelOK), "p95_ms": 0}
		if boolFromAny(req.Business["enabled"]) {
			stageMap["business"] = map[string]any{
				"success": businessOK,
				"fail":    businessFailed,
				"rps":     numberFromAny(businessSummary["business_rps"]),
				"avg_ms":  findMixedBusinessAvg(businessSummary),
				"p95_ms":  findMixedBusinessP95(businessSummary),
			}
		}
		if boolFromAny(req.Journey["refresh_token"]) {
			stageMap["refresh"] = map[string]any{"success": refreshOK, "fail": refreshFailed}
		}
		if boolFromAny(req.Journey["app_list_poll"]) {
			stageMap["app_list"] = map[string]any{"success": appListOK, "fail": appListFailed}
		}
		if boolFromAny(req.Journey["logout"]) {
			stageMap["logout"] = map[string]any{"success": logoutOK, "fail": logoutFailed}
		}
		stageMap["cleanup"] = map[string]any{"success": cleanupOK, "fail": cleanupFailed}
	}
	if len(businessSummary) > 0 {
		summary["business"] = businessSummary
		if samples := mixedBusinessFailureSamples(businessSummary); len(samples) > 0 {
			summary["failure_samples"] = samples
		}
	}
	summary["failure_top"] = mixedFailureTop(summary)
	summary["elapsed_sec"] = time.Since(started).Seconds()
	summary["thresholds"] = evaluateMixedThresholds(summary, req)
	if ids, names := realBusinessSelectedScenarioMeta(req); len(ids) > 0 {
		summary["real_business_selected_scenario_ids"] = ids
		summary["real_business_selected_scenario_names"] = names
	}
	if stepResults := buildRealBusinessStepResults(req, summary); len(stepResults) > 0 {
		summary["step_results"] = stepResults
	}
	enrichRealBusinessMetricModel(summary)
	summary["implementation"] = "control_wireguard_business_v1"
	return summary
}

func buildRealBusinessStepResults(req MixedStartRequest, summary map[string]any) []any {
	real := mapFromAny(req.RealBusiness)
	scenarios := sliceFromAny(real["scenarios"])
	if !boolFromAny(real["enabled"]) || len(scenarios) == 0 {
		return nil
	}
	scenario := mapFromAny(scenarios[0])
	steps := sliceFromAny(scenario["steps"])
	if len(steps) == 0 {
		return nil
	}
	stages := mapFromAny(summary["stages"])
	vars := initialRealBusinessVars()
	results := []any{}
	for index, raw := range steps {
		step := mapFromAny(raw)
		if !boolFromAny(step["enabled"]) {
			continue
		}
		action := stringFromAny(step["action"])
		stageName := realBusinessActionStage(action)
		stage := mapFromAny(stages[stageName])
		inputs := stringSliceFromAny(step["input_vars"])
		outputs := stringSliceFromAny(step["output_vars"])
		missingVars := []string{}
		for _, name := range inputs {
			if name != "" && !vars[name] {
				missingVars = append(missingVars, name)
			}
		}
		assetOK, assetLabel, assetReason := realBusinessStepAssetStatus(real, step)
		success := true
		failed := 0
		if stageName != "" {
			failed = intFromAny(stage["fail"])
			success = intFromAny(stage["success"]) > 0 && failed == 0
		}
		if len(missingVars) > 0 || !assetOK {
			success = false
		}
		status := "success"
		if !success {
			status = "failed"
		}
		if stageName == "wait" {
			status = "success"
			success = true
		}
		if success {
			for _, name := range outputs {
				if name != "" {
					vars[name] = true
				}
			}
			for _, name := range realBusinessStageOutputVars(stageName) {
				vars[name] = true
			}
		}
		reasonParts := []string{}
		if assetReason != "" {
			reasonParts = append(reasonParts, assetReason)
		}
		if len(missingVars) > 0 {
			reasonParts = append(reasonParts, "缺少输入变量: "+strings.Join(missingVars, ","))
		}
		if stageName != "" && failed > 0 {
			reasonParts = append(reasonParts, fmt.Sprintf("执行阶段 %s 失败 %d 次", stageName, failed))
		}
		results = append(results, map[string]any{
			"index":          index + 1,
			"step_id":        step["id"],
			"step_name":      firstNonEmptyString(stringFromAny(step["name"]), action),
			"action":         action,
			"type":           step["type"],
			"stage":          stageName,
			"phase":          firstNonEmptyString(stringFromAny(step["phase"]), realBusinessActionPhase(action)),
			"run_mode":       firstNonEmptyString(stringFromAny(step["run_mode"]), "once"),
			"schedule":       mapFromAny(step["schedule"]),
			"status":         status,
			"success":        success,
			"asset":          assetLabel,
			"asset_ref":      step["asset_ref"],
			"input_vars":     inputs,
			"output_vars":    outputs,
			"missing_vars":   missingVars,
			"failure_policy": step["failure_policy"],
			"retry_policy":   mapFromAny(step["retry_policy"]),
			"reason":         strings.Join(reasonParts, "；"),
		})
	}
	return results
}

func initialRealBusinessVars() map[string]bool {
	vars := map[string]bool{}
	for _, name := range []string{
		"csv.username", "csv.password", "csv.devId", "csv.devFp", "csv.mac", "csv.ipPrivate",
		"csv.ipPublic", "csv.ipController", "username", "password", "devId", "devFp",
		"mac", "ipPrivate", "ipPublic", "ipController", "pubkey", "publicKey",
		"public_key",
	} {
		vars[name] = true
	}
	return vars
}

func realBusinessStageOutputVars(stageName string) []string {
	switch stageName {
	case "login":
		return []string{"token", "accessToken", "refreshToken", "preTicket", "sessionId"}
	case "policy":
		return []string{"privateKey", "private_key", "publicKey", "public_key", "pubkey", "peerPublicKey", "peer_public_key", "vip4", "address", "allowIps", "allowedIps", "allowed_ips", "MTU", "mtu", "l4gwVip", "gateway_tunnel_ip", "endpoint", "appList"}
	case "tunnel_ready":
		return []string{"namespace", "wgInterface", "clientReady", "tunnelReady"}
	case "business":
		return []string{"businessResult", "businessMetrics", "businessRps", "businessP95"}
	case "refresh":
		return []string{"token", "accessToken", "refreshToken"}
	case "app_list":
		return []string{"appList"}
	case "logout":
		return []string{"logoutResult"}
	case "cleanup":
		return []string{"cleanupResult"}
	default:
		return nil
	}
}

func realBusinessActionStage(action string) string {
	switch action {
	case "login":
		return "login"
	case "access_policy":
		return "policy"
	case "create_client", "wait_ready":
		return "tunnel_ready"
	case "business_access":
		return "business"
	case "app_list":
		return "app_list"
	case "refresh_token":
		return "refresh"
	case "logout":
		return "logout"
	case "cleanup_client":
		return "cleanup"
	case "wait":
		return "wait"
	default:
		return ""
	}
}

func realBusinessActionPhase(action string) string {
	switch action {
	case "login", "access_policy", "device_report", "create_client", "wait_ready":
		return "init"
	case "app_list", "refresh_token":
		return "online"
	case "business_access":
		return "business"
	case "logout", "cleanup_client":
		return "cleanup"
	case "wait":
		return "online"
	default:
		return ""
	}
}

func realBusinessStepAssetStatus(real map[string]any, step map[string]any) (bool, string, string) {
	ref := mapFromAny(step["asset_ref"])
	kind := stringFromAny(ref["kind"])
	id := stringFromAny(ref["id"])
	name := firstNonEmptyString(stringFromAny(ref["name"]), id)
	if kind == "" || id == "" {
		action := stringFromAny(step["action"])
		if action == "wait" || action == "cleanup_client" {
			return true, firstNonEmptyString(stringFromAny(step["name"]), action), ""
		}
		return false, "-", "未配置引用资产"
	}
	if realBusinessAssetExists(real, kind, id) {
		return true, name, ""
	}
	return false, name, fmt.Sprintf("引用资产不存在: %s/%s", kind, id)
}

func realBusinessAssetExists(real map[string]any, kind, id string) bool {
	assets := mapFromAny(real["assets_snapshot"])
	var list []any
	switch kind {
	case "control_scenario":
		list = sliceFromAny(assets["control_scenarios"])
	case "control_interface":
		list = sliceFromAny(assets["control_interfaces"])
	case "business_scenario":
		list = sliceFromAny(assets["business_scenarios"])
	case "business_interface":
		list = sliceFromAny(assets["business_interfaces"])
	case "client_action":
		list = sliceFromAny(assets["client_actions"])
	case "system_action":
		return true
	default:
		return false
	}
	for _, raw := range list {
		item := mapFromAny(raw)
		if stringFromAny(item["id"]) == id || stringFromAny(item["value"]) == id {
			return true
		}
	}
	return false
}

func mergeMixedScenarioPartSummaries(req MixedStartRequest, started time.Time, summaries []map[string]any) map[string]any {
	totalUsers := 0
	completedUsers := 0
	failedUsers := 0
	peakOnline := 0
	peakReady := 0
	onlineWorkers := map[int]bool{}
	readyWorkers := map[int]bool{}
	stageMap := map[string]any{}
	scenarioResults := []any{}
	businessSummaries := []map[string]any{}
	failureSamples := []any{}
	stepResults := []any{}
	virtualUsers := []any{}
	for _, summary := range summaries {
		totalUsers += intFromAny(summary["total_users"])
		completedUsers += intFromAny(summary["completed_users"])
		failedUsers += intFromAny(summary["failed_users"])
		summaryOnline := intFromAny(summary["peak_online_users"])
		summaryReady := intFromAny(summary["peak_ready_clients"])
		peakOnline = maxInt(peakOnline, summaryOnline)
		peakReady = maxInt(peakReady, summaryReady)
		if workerIndex := intFromAny(summary["worker_index"]); workerIndex > 0 {
			if summaryOnline > 0 {
				onlineWorkers[workerIndex] = true
			}
			if summaryReady > 0 {
				readyWorkers[workerIndex] = true
			}
		}
		for key, raw := range mapFromAny(summary["stages"]) {
			src := mapFromAny(raw)
			dst := mapFromAny(stageMap[key])
			dst["success"] = intFromAny(dst["success"]) + intFromAny(src["success"])
			dst["fail"] = intFromAny(dst["fail"]) + intFromAny(src["fail"])
			if numberFromAny(src["p95_ms"]) > numberFromAny(dst["p95_ms"]) {
				dst["p95_ms"] = src["p95_ms"]
			}
			dst["rps"] = numberFromAny(dst["rps"]) + numberFromAny(src["rps"])
			stageMap[key] = dst
		}
		if samples := sliceFromAny(summary["failure_samples"]); len(samples) > 0 {
			failureSamples = append(failureSamples, samples...)
		}
		if steps := sliceFromAny(summary["step_results"]); len(steps) > 0 {
			stepResults = append(stepResults, steps...)
		}
		if users := sliceFromAny(summary["virtual_users"]); len(users) > 0 {
			virtualUsers = append(virtualUsers, users...)
		}
		if business := mapFromAny(summary["business"]); len(business) > 0 {
			businessSummaries = append(businessSummaries, business)
			if samples := sliceFromAny(business["failure_samples"]); len(samples) > 0 {
				failureSamples = append(failureSamples, samples...)
			}
		}
		scenarioResults = append(scenarioResults, map[string]any{
			"scenario_id":        summary["scenario_id"],
			"scenario_name":      summary["scenario_name"],
			"total_users":        summary["total_users"],
			"completed_users":    summary["completed_users"],
			"failed_users":       summary["failed_users"],
			"peak_online_users":  summary["peak_online_users"],
			"peak_ready_clients": summary["peak_ready_clients"],
			"stages":             summary["stages"],
			"step_results":       summary["step_results"],
			"business":           summary["business"],
			"failure_top":        summary["failure_top"],
		})
	}
	if len(onlineWorkers) > peakOnline {
		peakOnline = len(onlineWorkers)
	}
	if len(readyWorkers) > peakReady {
		peakReady = len(readyWorkers)
	}
	if totalUsers <= 0 {
		totalUsers = maxInt(1, req.Concurrency)
	}
	configuredConcurrency := maxInt(1, req.Concurrency)
	if configured := intFromAny(req.RealBusiness["configured_concurrency"]); configured > 0 {
		configuredConcurrency = configured
	}
	merged := map[string]any{
		"kind":                     "mixed_journey_multi_scenario",
		"journey_type":             "real_business_scenarios",
		"total_users":              totalUsers,
		"started_users":            totalUsers,
		"completed_users":          completedUsers,
		"failed_users":             failedUsers,
		"configured_concurrency":   configuredConcurrency,
		"worker_count":             configuredConcurrency,
		"journey_attempts":         totalUsers,
		"cumulative_journeys":      totalUsers,
		"peak_online_users":        peakOnline,
		"online_effective_peak":    peakOnline,
		"online_effective_current": peakOnline,
		"peak_ready_clients":       peakReady,
		"stages":                   stageMap,
		"scenario_results":         scenarioResults,
		"real_business":            req.RealBusiness,
		"samples":                  []any{},
		"elapsed_sec":              time.Since(started).Seconds(),
		"implementation":           "real_business_multi_scenario_v1",
	}
	if mergedBusiness := mergeWireGuardClientBusinessSummaries(businessSummaries); len(mergedBusiness) > 0 {
		merged["business"] = mergedBusiness
		if samples := sliceFromAny(mergedBusiness["failure_samples"]); len(samples) > 0 {
			failureSamples = append(failureSamples, samples...)
		}
	}
	failureSamples = uniqueMixedFailureSamples(failureSamples, 100)
	if len(failureSamples) > 0 {
		merged["failure_samples"] = failureSamples
	}
	if rolledSteps := rollupMixedStepResults(stepResults); len(rolledSteps) > 0 {
		merged["step_results"] = rolledSteps
	}
	if len(virtualUsers) > 0 {
		merged["virtual_users"] = limitAnySlice(virtualUsers, 200)
	}
	merged["failure_top"] = mergeMixedFailureTopWithScenarioReasons(merged, scenarioResults)
	if attribution := buildMixedFailureAttribution(merged, failureSamples); len(attribution) > 0 {
		merged["failure_attribution"] = attribution
	}
	merged["thresholds"] = evaluateMixedThresholds(merged, req)
	enrichRealBusinessMetricModel(merged)
	return merged
}

func enrichRealBusinessMetricModel(summary map[string]any) {
	if summary == nil {
		return
	}
	userStates := buildMixedUserStatesFromSummary(summary)
	actionMetrics := buildMixedActionMetricsFromSummary(summary)
	capacityModel := buildRealBusinessCapacityModel(summary, userStates, actionMetrics)
	summary["user_states"] = userStates
	summary["action_metrics"] = actionMetrics
	summary["capacity_model"] = capacityModel
	summary["metric_model"] = map[string]any{
		"user_states":     userStates,
		"journey_metrics": buildMixedJourneyMetricsFromSummary(summary),
		"action_metrics":  actionMetrics,
		"virtual_users":   limitAnySlice(sliceFromAny(summary["virtual_users"]), 200),
		"capacity_model":  capacityModel,
	}
}

func buildRealBusinessCapacityModel(summary map[string]any, userStates map[string]any, actionMetrics []any) map[string]any {
	configured := firstPositiveInt(intFromAny(summary["configured_concurrency"]), intFromAny(summary["worker_count"]), intFromAny(summary["total_users"]))
	ready := intFromAny(userStates["ready"])
	online := intFromAny(userStates["online"])
	failed := intFromAny(userStates["failed"])
	done := intFromAny(userStates["done"])
	total := firstPositiveInt(intFromAny(summary["total_users"]), configured)
	business := findRealBusinessActionMetric(actionMetrics, "business")
	businessSuccess := intFromAny(business["success"])
	businessFail := intFromAny(business["fail"])
	businessSamples := firstPositiveInt(intFromAny(business["samples"]), businessSuccess+businessFail)
	businessSuccessRate := 100.0
	if businessSamples > 0 {
		businessSuccessRate = float64(businessSuccess) * 100 / float64(businessSamples)
	}
	readyRate := 0.0
	if configured > 0 {
		readyRate = float64(ready) * 100 / float64(configured)
	}
	completionRate := 0.0
	if total > 0 {
		completionRate = float64(done) * 100 / float64(total)
	}
	reasons := []string{}
	if failed > 0 {
		reasons = append(reasons, fmt.Sprintf("失败用户 %d", failed))
	}
	if configured > 0 && readyRate < 95 {
		reasons = append(reasons, fmt.Sprintf("Ready率 %.2f%% < 95%%", readyRate))
	}
	if total > 0 && completionRate < 95 {
		reasons = append(reasons, fmt.Sprintf("完成率 %.2f%% < 95%%", completionRate))
	}
	if businessSamples > 0 && businessSuccessRate < 97 {
		reasons = append(reasons, fmt.Sprintf("业务成功率 %.2f%% < 97%%", businessSuccessRate))
	}
	passed := len(reasons) == 0
	capacityUsers := 0
	if passed {
		capacityUsers = configured
	}
	return map[string]any{
		"passed":                    passed,
		"capacity_users":            capacityUsers,
		"peak_concurrency":          configured,
		"max_online_users":          online,
		"max_ready_users":           ready,
		"completed_users":           done,
		"failed_users":              failed,
		"ready_rate":                readyRate,
		"completion_rate":           completionRate,
		"business_success_rate":     businessSuccessRate,
		"business_rps":              numberFromAny(business["rps"]),
		"business_avg_ms":           numberFromAny(business["avg_ms"]),
		"business_p95_ms":           numberFromAny(business["p95_ms"]),
		"business_p99_ms":           numberFromAny(business["p99_ms"]),
		"blocking_reasons":          reasons,
		"source":                    "metric_model",
		"capacity_formula":          "通过阈值时取压测模型目标并发；未通过时不输出稳定容量",
		"online_formula":            "登录/策略成功且隧道Ready，启用refresh时要求刷新成功的在线有效用户",
		"cumulative_journey_policy": "累计场景数只用于吞吐和完成量，不用于推导在线用户数",
	}
}

func findRealBusinessActionMetric(metrics []any, actionID string) map[string]any {
	for _, raw := range metrics {
		item := mapFromAny(raw)
		if stringFromAny(item["action_id"]) == actionID {
			return item
		}
	}
	return map[string]any{}
}

func writeMixedJourneySnapshot(outputDir string, summary map[string]any) {
	if strings.TrimSpace(outputDir) == "" || len(summary) == 0 {
		return
	}
	model := mapFromAny(summary["metric_model"])
	snapshot := map[string]any{
		"kind":                   "real_business_journey_snapshot",
		"generated_at":           time.Now().Format(time.RFC3339),
		"configured_concurrency": intFromAny(summary["configured_concurrency"]),
		"worker_count":           intFromAny(summary["worker_count"]),
		"active_workers":         intFromAny(summary["active_workers"]),
		"planned_duration_sec":   intFromAny(summary["planned_duration_sec"]),
		"remaining_sec":          intFromAny(summary["remaining_sec"]),
		"journey_attempts":       intFromAny(summary["journey_attempts"]),
		"journey_rounds":         intFromAny(summary["journey_rounds"]),
		"user_states":            firstNonEmptyMap(mapFromAny(model["user_states"]), mapFromAny(summary["user_states"])),
		"journey_metrics":        limitAnySlice(sliceFromAny(model["journey_metrics"]), 32),
		"action_metrics":         limitAnySlice(sliceFromAny(model["action_metrics"]), 64),
		"virtual_users":          limitAnySlice(firstNonEmptySlice(sliceFromAny(model["virtual_users"]), sliceFromAny(summary["virtual_users"])), 200),
		"capacity_model":         firstNonEmptyMap(mapFromAny(model["capacity_model"]), mapFromAny(summary["capacity_model"])),
		"failure_top":            limitAnySlice(sliceFromAny(summary["failure_top"]), 20),
		"failure_attribution":    limitAnySlice(sliceFromAny(summary["failure_attribution"]), 20),
	}
	if len(sliceFromAny(snapshot["action_metrics"])) == 0 {
		snapshot["action_metrics"] = limitAnySlice(sliceFromAny(summary["action_metrics"]), 32)
	}
	writeJSONFile(filepath.Join(outputDir, "journey_snapshot.json"), snapshot)
}

func writeMixedJourneyDebug(outputDir string, req MixedStartRequest, state *mixedStepChainState) {
	if strings.TrimSpace(outputDir) == "" || state == nil {
		return
	}
	scenario := firstScenarioFromRealBusiness(mapFromAny(req.RealBusiness))
	debug := map[string]any{
		"kind":             "real_business_journey_debug",
		"generated_at":     time.Now().Format(time.RFC3339),
		"scenario_id":      firstNonEmptyString(stringFromAny(scenario["id"]), "default"),
		"scenario_name":    firstNonEmptyString(stringFromAny(scenario["name"]), "真实业务场景"),
		"virtual_user":     state.virtualUser.snapshot(),
		"steps":            state.stepResults,
		"available_vars":   sortedBoolMapKeys(state.vars),
		"control_ready":    state.controlReady,
		"tunnel_ready":     state.tunnelReady,
		"failed_user":      state.failedUser,
		"context_path":     state.contextPath,
		"business_summary": state.businessSummary,
		"diagnostic_scope": "single_virtual_user",
		"capacity_counted": false,
	}
	writeJSONFile(filepath.Join(outputDir, "journey_debug.json"), debug)
}

func sortedBoolMapKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key, enabled := range values {
		if enabled {
			out = append(out, key)
		}
	}
	sort.Strings(out)
	return out
}

func firstNonEmptyMap(values ...map[string]any) map[string]any {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return map[string]any{}
}

func firstNonEmptySlice(values ...[]any) []any {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return nil
}

func limitAnySlice(values []any, limit int) []any {
	if limit <= 0 || len(values) == 0 {
		return nil
	}
	if len(values) <= limit {
		return values
	}
	return values[:limit]
}

func buildMixedUserStatesFromSummary(summary map[string]any) map[string]any {
	total := maxInt(0, intFromAny(summary["configured_concurrency"]))
	if total <= 0 {
		total = maxInt(0, intFromAny(summary["total_users"]))
	}
	failed := maxInt(0, intFromAny(summary["failed_users"]))
	done := maxInt(0, intFromAny(summary["completed_users"]))
	if total > 0 {
		failed = minInt(total, failed)
		done = minInt(maxInt(0, total-failed), done)
	}
	ready := maxInt(0, intFromAny(summary["peak_ready_clients"]))
	online := maxInt(0, intFromAny(summary["online_effective_current"]))
	if online <= 0 {
		online = maxInt(0, intFromAny(summary["online_effective_peak"]))
	}
	if online > total && total > 0 {
		online = total
	}
	if ready > total && total > 0 {
		ready = total
	}
	active := maxInt(0, total-done-failed)
	businessRunning := 0
	if stage := mapFromAny(mapFromAny(summary["stages"])["business"]); intFromAny(stage["success"])+intFromAny(stage["fail"]) > 0 {
		businessRunning = maxInt(0, minInt(active, ready))
	}
	return map[string]any{
		"pending":          0,
		"initializing":     maxInt(0, active-ready),
		"ready":            ready,
		"online":           online,
		"business_running": businessRunning,
		"cleanup":          0,
		"done":             done,
		"failed":           failed,
	}
}

func buildMixedJourneyMetricsFromSummary(summary map[string]any) []any {
	name := firstNonEmptyString(stringFromAny(summary["scenario_name"]), stringFromAny(summary["journey_type"]), "真实业务场景")
	total := maxInt(0, intFromAny(summary["total_users"]))
	completed := maxInt(0, intFromAny(summary["completed_users"]))
	failed := maxInt(0, intFromAny(summary["failed_users"]))
	successRate := 0.0
	if total > 0 {
		successRate = float64(completed) / float64(total) * 100
	}
	return []any{map[string]any{
		"journey_id":   firstNonEmptyString(stringFromAny(summary["scenario_id"]), "mixed"),
		"name":         name,
		"active":       maxInt(0, total-completed-failed),
		"completed":    completed,
		"failed":       failed,
		"success_rate": successRate,
		"avg_ms":       0,
		"p95_ms":       0,
		"p99_ms":       0,
	}}
}

func buildMixedActionMetricsFromSummary(summary map[string]any) []any {
	steps := sliceFromAny(summary["step_results"])
	if len(steps) > 0 {
		out := make([]any, 0, len(steps))
		for _, raw := range steps {
			step := mapFromAny(raw)
			success := intFromAny(step["success"])
			fail := intFromAny(step["fail"])
			if success == 0 && fail == 0 && boolFromAny(step["success"]) {
				success = 1
			}
			if success == 0 && fail == 0 && strings.EqualFold(stringFromAny(step["status"]), "failed") {
				fail = 1
			}
			out = append(out, map[string]any{
				"action_id":    firstNonEmptyString(stringFromAny(step["step_id"]), stringFromAny(step["action"])),
				"step_id":      step["step_id"],
				"action":       step["action"],
				"name":         firstNonEmptyString(stringFromAny(step["step_name"]), stringFromAny(step["action"])),
				"type":         step["type"],
				"stage":        step["stage"],
				"phase":        step["phase"],
				"run_mode":     step["run_mode"],
				"samples":      success + fail + intFromAny(step["skipped"]),
				"success":      success,
				"fail":         fail,
				"skipped":      intFromAny(step["skipped"]),
				"reason":       step["reason"],
				"missing_vars": step["missing_vars"],
				"rps":          numberFromAny(step["rps"]),
				"avg_ms":       numberFromAny(step["avg_ms"]),
				"p95_ms":       numberFromAny(step["p95_ms"]),
				"p99_ms":       numberFromAny(step["p99_ms"]),
			})
		}
		return out
	}
	stageMap := mapFromAny(summary["stages"])
	keys := []string{"login", "policy", "tunnel_ready", "refresh", "app_list", "business", "logout", "cleanup"}
	out := []any{}
	for _, key := range keys {
		stage := mapFromAny(stageMap[key])
		if len(stage) == 0 {
			continue
		}
		success := intFromAny(stage["success"])
		fail := intFromAny(stage["fail"])
		out = append(out, map[string]any{
			"action_id": key,
			"name":      realBusinessStageDisplayName(key),
			"type":      realBusinessStageActionType(key),
			"samples":   success + fail,
			"success":   success,
			"fail":      fail,
			"rps":       numberFromAny(stage["rps"]),
			"avg_ms":    numberFromAny(stage["avg_ms"]),
			"p95_ms":    numberFromAny(stage["p95_ms"]),
			"p99_ms":    numberFromAny(stage["p99_ms"]),
		})
	}
	return out
}

func realBusinessStageDisplayName(stage string) string {
	switch stage {
	case "login":
		return "客户端登录"
	case "policy":
		return "获取访问策略"
	case "tunnel_ready":
		return "隧道 Ready"
	case "refresh":
		return "refreshToken"
	case "app_list":
		return "应用列表"
	case "business":
		return "业务访问"
	case "logout":
		return "退出登录"
	case "cleanup":
		return "客户端清理"
	default:
		return stage
	}
}

func realBusinessStageActionType(stage string) string {
	switch stage {
	case "business":
		return "business"
	case "tunnel_ready":
		return "client"
	case "cleanup":
		return "cleanup"
	default:
		return "control"
	}
}

func rollupMixedStepResults(results []any) []any {
	if len(results) == 0 {
		return nil
	}
	type stepAgg struct {
		Index         int
		StepID        string
		StepName      string
		Action        string
		Stage         string
		Phase         string
		RunMode       string
		Schedule      any
		Type          string
		Asset         string
		AssetRef      any
		InputVars     []string
		OutputVars    []string
		FailurePolicy any
		Success       int
		Fail          int
		Skip          int
		MissingVars   map[string]bool
		Reasons       map[string]bool
	}
	order := []string{}
	byKey := map[string]*stepAgg{}
	for idx, raw := range results {
		step := mapFromAny(raw)
		key := firstNonEmptyString(stringFromAny(step["step_id"]), fmt.Sprintf("%03d-%s", intFromAny(step["index"]), stringFromAny(step["action"])))
		if key == "" {
			key = fmt.Sprintf("step-%d", idx+1)
		}
		agg := byKey[key]
		if agg == nil {
			agg = &stepAgg{
				Index:         intFromAny(step["index"]),
				StepID:        stringFromAny(step["step_id"]),
				StepName:      firstNonEmptyString(stringFromAny(step["step_name"]), stringFromAny(step["name"]), stringFromAny(step["action"])),
				Action:        stringFromAny(step["action"]),
				Stage:         stringFromAny(step["stage"]),
				Phase:         stringFromAny(step["phase"]),
				RunMode:       stringFromAny(step["run_mode"]),
				Schedule:      step["schedule"],
				Type:          stringFromAny(step["type"]),
				Asset:         stringFromAny(step["asset"]),
				AssetRef:      step["asset_ref"],
				InputVars:     stringSliceFromAny(step["input_vars"]),
				OutputVars:    stringSliceFromAny(step["output_vars"]),
				FailurePolicy: step["failure_policy"],
				MissingVars:   map[string]bool{},
				Reasons:       map[string]bool{},
			}
			if agg.Index <= 0 {
				agg.Index = len(order) + 1
			}
			byKey[key] = agg
			order = append(order, key)
		}
		status := strings.ToLower(strings.TrimSpace(stringFromAny(step["status"])))
		switch {
		case status == "skipped":
			agg.Skip++
		case boolFromAny(step["success"]) || status == "success":
			agg.Success++
		default:
			agg.Fail++
		}
		for _, name := range stringSliceFromAny(step["missing_vars"]) {
			if name != "" {
				agg.MissingVars[name] = true
			}
		}
		if reason := strings.TrimSpace(stringFromAny(step["reason"])); reason != "" {
			agg.Reasons[reason] = true
		}
	}
	sort.Slice(order, func(i, j int) bool {
		return byKey[order[i]].Index < byKey[order[j]].Index
	})
	out := make([]any, 0, len(order))
	for _, key := range order {
		agg := byKey[key]
		missing := sortedStringKeys(agg.MissingVars)
		reasons := sortedStringKeys(agg.Reasons)
		status := "success"
		if agg.Fail > 0 {
			status = "failed"
		} else if agg.Skip > 0 && agg.Success == 0 {
			status = "skipped"
		}
		out = append(out, map[string]any{
			"index":          agg.Index,
			"step_id":        agg.StepID,
			"step_name":      agg.StepName,
			"action":         agg.Action,
			"type":           agg.Type,
			"stage":          agg.Stage,
			"phase":          agg.Phase,
			"run_mode":       agg.RunMode,
			"schedule":       agg.Schedule,
			"status":         status,
			"success":        agg.Success,
			"fail":           agg.Fail,
			"skipped":        agg.Skip,
			"asset":          agg.Asset,
			"asset_ref":      agg.AssetRef,
			"input_vars":     agg.InputVars,
			"output_vars":    agg.OutputVars,
			"missing_vars":   missing,
			"failure_policy": agg.FailurePolicy,
			"reason":         strings.Join(firstNStrings(reasons, 5), "；"),
		})
	}
	return out
}

func buildMixedFailureAttribution(summary map[string]any, samples []any) []any {
	top := sliceFromAny(summary["failure_top"])
	if len(top) == 0 && len(samples) == 0 {
		return nil
	}
	sampleByStage := map[string]map[string]any{}
	for _, raw := range samples {
		sample := mapFromAny(raw)
		stage := firstNonEmptyString(stringFromAny(sample["stage"]), "unknown")
		if len(sampleByStage[stage]) == 0 {
			sampleByStage[stage] = sample
		}
	}
	rows := []any{}
	seen := map[string]bool{}
	for _, raw := range top {
		item := mapFromAny(raw)
		stage := firstNonEmptyString(stringFromAny(item["stage"]), "unknown")
		reason := firstNonEmptyString(stringFromAny(item["reason"]), stage)
		key := stage + "||" + reason
		if seen[key] {
			continue
		}
		seen[key] = true
		sample := sampleByStage[stage]
		rows = append(rows, map[string]any{
			"domain":           mixedFailureDomain(stage),
			"stage":            stage,
			"reason":           reason,
			"count":            intFromAny(item["count"]),
			"sample_user":      stringFromAny(sample["user"]),
			"sample_worker":    sample["worker"],
			"sample_iteration": sample["iteration"],
			"sample_namespace": stringFromAny(sample["namespace"]),
			"sample_interface": stringFromAny(sample["interface"]),
			"sample_url":       stringFromAny(sample["url"]),
			"sample_error":     firstNonEmptyString(stringFromAny(sample["error_msg"]), stringFromAny(sample["error"]), stringFromAny(sample["error_type"])),
			"evidence_file":    firstNonEmptyString(stringFromAny(sample["evidence_file"]), stringFromAny(sample["output_dir"])),
		})
	}
	sort.Slice(rows, func(i, j int) bool {
		return intFromAny(mapFromAny(rows[i])["count"]) > intFromAny(mapFromAny(rows[j])["count"])
	})
	return rows
}

func mixedFailureDomain(stage string) string {
	switch stage {
	case "login", "policy":
		return "control"
	case "tunnel_ready":
		return "client"
	case "business":
		return "business"
	case "refresh", "app_list", "logout":
		return "session"
	case "cleanup":
		return "cleanup"
	default:
		return "unknown"
	}
}

func sortedStringKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key := range values {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

func firstNStrings(values []string, limit int) []string {
	if limit <= 0 || len(values) <= limit {
		return values
	}
	return values[:limit]
}

func uniqueMixedFailureSamples(samples []any, limit int) []any {
	if limit <= 0 || len(samples) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]any, 0, minInt(limit, len(samples)))
	for _, raw := range samples {
		item := mapFromAny(raw)
		key := strings.Join([]string{
			stringFromAny(item["stage"]),
			stringFromAny(item["user"]),
			stringFromAny(item["namespace"]),
			stringFromAny(item["interface"]),
			stringFromAny(item["request"]),
			stringFromAny(item["error_type"]),
			stringFromAny(item["error_msg"]),
		}, "\x00")
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, raw)
		if len(out) >= limit {
			break
		}
	}
	return out
}

func extractMixedControlFailure(path string) string {
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 {
		return ""
	}
	lines := strings.Split(string(data), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if strings.Contains(line, "step=") && strings.Contains(line, " fail ") {
			return strings.TrimPrefix(line, "[debug] ")
		}
		if strings.Contains(line, "accessPolicy returned no usable wireguard data") {
			return strings.TrimPrefix(line, "[debug] ")
		}
		if strings.Contains(line, "[ERR]") || strings.Contains(strings.ToLower(line), "failed") {
			return line
		}
	}
	return ""
}

func mergeMixedFailureTopWithScenarioReasons(summary map[string]any, scenarioResults []any) []any {
	base := mixedFailureTop(summary)
	seen := map[string]bool{}
	failures := make([]any, 0, len(base))
	for _, item := range base {
		failure := mapFromAny(item)
		key := stringFromAny(failure["stage"]) + "||" + stringFromAny(failure["reason"])
		seen[key] = true
		failures = append(failures, item)
	}
	addFailure := func(stage, reason string, count int) {
		stage = firstNonEmptyString(strings.TrimSpace(stage), "unknown")
		reason = strings.TrimSpace(reason)
		if reason == "" || count <= 0 {
			return
		}
		key := stage + "||" + reason
		if seen[key] {
			return
		}
		seen[key] = true
		failures = append(failures, map[string]any{"stage": stage, "reason": reason, "count": count})
	}
	for _, raw := range scenarioResults {
		result := mapFromAny(raw)
		failed := maxInt(1, intFromAny(result["failed_users"]))
		if reason := strings.TrimSpace(stringFromAny(result["control_failure"])); reason != "" {
			addFailure("login", reason, failed)
			continue
		}
		for _, item := range sliceFromAny(result["failure_top"]) {
			failure := mapFromAny(item)
			count := intFromAny(failure["count"])
			if count <= 0 {
				count = failed
			}
			addFailure(stringFromAny(failure["stage"]), stringFromAny(failure["reason"]), count)
		}
	}
	sort.Slice(failures, func(i, j int) bool {
		return intFromAny(mapFromAny(failures[i])["count"]) > intFromAny(mapFromAny(failures[j])["count"])
	})
	return failures
}

func mixedFailureTop(summary map[string]any) []any {
	stageMap := mapFromAny(summary["stages"])
	labels := map[string]string{
		"login":        "登录失败",
		"policy":       "策略获取失败",
		"tunnel_ready": "客户端/隧道未Ready",
		"business":     "业务访问失败",
		"app_list":     "应用列表失败",
		"refresh":      "refreshToken失败",
		"logout":       "登出失败",
		"cleanup":      "清理失败",
	}
	failures := []any{}
	for key, raw := range stageMap {
		failed := intFromAny(mapFromAny(raw)["fail"])
		if failed <= 0 {
			continue
		}
		failures = append(failures, map[string]any{
			"stage":  key,
			"reason": firstNonEmptyString(labels[key], key),
			"count":  failed,
		})
	}
	sort.Slice(failures, func(i, j int) bool {
		return intFromAny(mapFromAny(failures[i])["count"]) > intFromAny(mapFromAny(failures[j])["count"])
	})
	return failures
}

func buildMixedSkeletonSummary(req MixedStartRequest) map[string]any {
	total := maxInt(1, req.Concurrency)
	stages := map[string]any{
		"login":        map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"policy":       map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"tunnel_ready": map[string]any{"success": total, "fail": 0, "p95_ms": 0},
		"cleanup":      map[string]any{"success": total, "fail": 0},
	}
	if boolFromAny(req.Business["enabled"]) {
		stages["business"] = map[string]any{"success": 0, "fail": 0, "rps": 0, "avg_ms": 0, "p95_ms": 0}
	}
	if boolFromAny(req.Journey["refresh_token"]) {
		stages["refresh"] = map[string]any{"success": 0, "fail": 0}
	}
	if boolFromAny(req.Journey["app_list_poll"]) {
		stages["app_list"] = map[string]any{"success": 0, "fail": 0}
	}
	if boolFromAny(req.Journey["logout"]) {
		stages["logout"] = map[string]any{"success": total, "fail": 0}
	}
	return map[string]any{
		"kind":                     "mixed_journey",
		"journey_type":             stringFromAny(req.Journey["type"]),
		"total_users":              total,
		"started_users":            total,
		"completed_users":          0,
		"failed_users":             0,
		"configured_concurrency":   total,
		"worker_count":             total,
		"journey_attempts":         0,
		"cumulative_journeys":      0,
		"peak_online_users":        0,
		"online_effective_peak":    0,
		"online_effective_current": 0,
		"peak_ready_clients":       0,
		"stages":                   stages,
		"user_states":              buildMixedUserStatesFromSummary(map[string]any{"total_users": total, "started_users": total, "completed_users": 0, "failed_users": 0, "peak_ready_clients": 0, "online_effective_current": 0}),
		"action_metrics":           []any{},
		"metric_model":             map[string]any{"user_states": buildMixedUserStatesFromSummary(map[string]any{"total_users": total, "started_users": total, "completed_users": 0, "failed_users": 0, "peak_ready_clients": 0, "online_effective_current": 0}), "journey_metrics": []any{}, "action_metrics": []any{}},
		"failure_top":              []any{},
		"samples":                  []any{},
		"implementation":           "skeleton",
	}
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
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateWGLoadStart(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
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
	job := &Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   buildCommandLine(s.wgLoaderBin, args),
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
		job.mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job.mu.Lock()
	job.Status = "running"
	job.Process = cmd.Process
	job.mu.Unlock()
	go s.streamLogs(job, stdout, "")
	go s.streamLogs(job, stderr, "[ERR] ")
	go s.waitCommand(job, cmd)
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

	// Stop any existing observe jobs when creating a new client pool.
	s.stopActiveWireGuardObserveJobs("")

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
	if mode == "streaming" {
		command := fmt.Sprintf("stream create %d wireguard namespace clients from scenario prefix=%s", req.ClientCount, req.NamespacePrefix)
		job := &Job{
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

		go s.runStreamingWireGuardClientsPipeline(job, req)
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
	job := &Job{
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

	go s.runWireGuardClientsJob(job, instances, req)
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
		job.mu.Lock()
		if job.Status == "running" || job.Status == "starting" {
			job.Status = "stopping"
			job.StopReason = "stopped by user"
			job.LogLines = append(job.LogLines, "stop requested by user")
		}
		status := job.Status
		job.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
	case "cleanup":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		s.stopActiveWireGuardObserveJobs("")
		job, err := s.resolveWireGuardClientsJob(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		instances, err := readWireGuardClientInstances(job.OutputDir)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		cleanup := cleanupWireGuardClientInstances(job, instances)
		job.mu.Lock()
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
		job.mu.Unlock()
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, nil, nil, "", "manual")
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
			alive = countWireGuardNamespaceAlive(instances)
		}
		out = append(out, map[string]any{
			"pool_id":          meta.PoolID,
			"clients_job_id":   meta.ClientsJobID,
			"namespace_prefix": meta.NamespacePrefix,
			"client_count":     meta.ClientCount,
			"ready_clients":    meta.ReadyClients,
			"alive_clients":    alive,
			"created_at":       meta.CreatedAt,
			"last_used_at":     meta.LastUsedAt,
			"ttl_hours":        meta.TTLHours,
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
		if commandOK("ip", "netns", "exec", inst.Namespace, "true") == nil {
			alive++
		}
	}
	return alive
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
	if len(parts) != 2 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	jobID, action := parts[0], parts[1]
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

func (s *Server) resolveWireGuardStatusJob(id string) (*Job, error) {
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
func (s *Server) recoverWireGuardRuntimeJob(id, kind string) (*Job, error) {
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
	recovered := &Job{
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

func (s *Server) resolveWireGuardClientsJob(id string) (*Job, error) {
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
	if _, err := readWireGuardClientInstances(outputDir); err != nil {
		return nil, fmt.Errorf("wireguard clients job not found: %v", err)
	}
	recovered := &Job{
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

func (s *Server) handleWireGuardClientsBusinessStart(w http.ResponseWriter, r *http.Request, parent *Job) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req WireGuardClientsBusinessStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	if err := validateWireGuardClientsBusinessStart(&req.BusinessStartRequest); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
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
	job := &Job{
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
		go s.runWireGuardClientsBusinessJob(job, scenarioPath, instances[:limit], contexts[:limit], req)
	} else {
		go s.runNamespaceWorkerPoolBusinessJob(job, scenarioPath, instances[:limit], contexts[:limit], req)
	}
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: job.Command, StartedAt: job.StartedAt.Format(time.RFC3339Nano)})
}

func (j *Job) recordPoll() {
	if j == nil {
		return
	}
	j.mu.Lock()
	j.LastPolledAt = time.Now()
	j.mu.Unlock()
}

func (j *Job) lastPollTime() time.Time {
	if j == nil {
		return time.Time{}
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.LastPolledAt
}

func (s *Server) stopActiveWireGuardObserveJobs(exceptID string) int {
	s.mu.Lock()
	stopped := 0
	for _, job := range s.jobs {
		if job == nil || job.Kind != "wireguard_observe" || job.ID == exceptID {
			continue
		}
		job.mu.Lock()
		if job.Status == "running" || job.Status == "starting" {
			job.Status = "stopping"
			job.StopReason = "superseded by new observe or client pool task"
			job.LogLines = append(job.LogLines, "observation stopped automatically: superseded by newer task")
			stopped++
		}
		job.mu.Unlock()
	}
	s.mu.Unlock()
	return stopped
}

func (s *Server) handleWireGuardClientsObserveStart(w http.ResponseWriter, r *http.Request, parent *Job) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req WireGuardClientsObserveStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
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
	// Enforce single active observe job per Agent: stop any previous running observe jobs.
	s.stopActiveWireGuardObserveJobs("")

	jobID := "wg-observe-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	outputDir := filepath.Join(s.workDir, jobID, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	job := &Job{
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
	go s.runWireGuardClientsObserveJob(job, instances[:limit], contexts[:limit], baselineHealth, req)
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

func stopJob(w http.ResponseWriter, job *Job) {
	job.mu.Lock()
	p := job.Process
	status := job.Status
	children := append([]*exec.Cmd(nil), job.Children...)
	job.mu.Unlock()
	if status != "running" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
		return
	}
	if p == nil && len(children) == 0 {
		job.mu.Lock()
		job.Status = "stopping"
		job.StopReason = "stopped by user"
		job.mu.Unlock()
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
	job.mu.Lock()
	job.Status = "stopping"
	job.StopReason = "stopped by user"
	job.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopping"})
}

// classifyWireGuardClientsStartInput decides streaming vs context start and rejects
// incomplete streaming payloads before falling through to empty context materialize.
func classifyWireGuardClientsStartInput(req *WireGuardClientsStartRequest) (string, error) {
	scenarioEmpty := strings.TrimSpace(req.ScenarioContent) == ""
	csvEmpty := strings.TrimSpace(req.CSVContent) == ""
	if !scenarioEmpty && !csvEmpty {
		return "streaming", nil
	}
	if !scenarioEmpty || !csvEmpty {
		var missing []string
		if scenarioEmpty {
			missing = append(missing, "scenario_content")
		}
		if csvEmpty {
			missing = append(missing, "csv_content")
		}
		return "", fmt.Errorf("streaming onboarding payload incomplete: missing %s; provide both scenario_content and csv_content, or send context_content/context_path", strings.Join(missing, ", "))
	}
	if strings.TrimSpace(req.ContextContent) == "" && strings.TrimSpace(req.ContextPath) == "" {
		return "", errors.New("context input failed: empty input (need context_content or context_path, or streaming scenario_content+csv_content)")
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
	}, nil
}

func buildWireGuardClientInstances(contexts []WireGuardClientContext, req WireGuardClientsStartRequest, outputDir string) ([]WireGuardClientInstance, error) {
	instances := make([]WireGuardClientInstance, 0, len(contexts))
	seenPrivateKeys := map[string]int{}
	for i, ctx := range contexts {
		inst, err := buildSingleWireGuardClientInstance(ctx, i+1, req, outputDir, seenPrivateKeys)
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

func (s *Server) runStreamingWireGuardClientsPipeline(job *Job, req WireGuardClientsStartRequest) {
	outputDir := job.OutputDir
	jobDir := filepath.Dir(outputDir)

	scenarioPath := filepath.Join(jobDir, "streaming-scenario.json")
	if err := os.WriteFile(scenarioPath, []byte(req.ScenarioContent), 0o644); err != nil {
		appendJobLog(job, fmt.Sprintf("[ERR] failed to write scenario: %v", err))
		job.mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		return
	}

	csvPath := filepath.Join(jobDir, "users.csv")
	if err := os.WriteFile(csvPath, []byte(req.CSVContent), 0o644); err != nil {
		appendJobLog(job, fmt.Sprintf("[ERR] failed to write csv: %v", err))
		job.mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		return
	}

	contextOut := filepath.Join(outputDir, "user_contexts.jsonl")
	controlDuration := "60s"
	if req.RampUpSec > 0 {
		controlDuration = fmt.Sprintf("%ds", req.RampUpSec)
	}

	concurrency := maxInt(1, minInt(16, req.ClientCount))
	args := []string{
		"-host", req.ControlHost,
		"-port", fmt.Sprintf("%d", req.ControlPort),
		"-csv", csvPath,
		"-public-key", req.ControlPublicKey,
		"-duration", controlDuration,
		"-iterations", fmt.Sprintf("%d", req.ClientCount),
		"-concurrency", fmt.Sprintf("%d", concurrency),
		"-timeout", fmt.Sprintf("%ds", maxInt(5, req.ControlTimeoutSec)),
		"-mode", "reuse_connection",
		"-scenario", "full",
		fmt.Sprintf("-insecure=%t", req.ControlInsecureTLS),
		"-wireguard-key-strategy", firstNonEmptyString(req.ControlKeyStrategy, "per_user"),
		"-wireguard-peer-public-key", firstNonEmptyString(req.ControlPeerPublicKey, defaultWireGuardPeerPublicKey),
		"-wireguard-endpoint", req.ControlEndpoint,
		"-scenario-file", scenarioPath,
		"-user-context-output", contextOut,
		"-output", filepath.Join(outputDir, "control"),
	}

	appendJobLog(job, fmt.Sprintf("starting streaming user authentication pipeline for %d clients (concurrency=%d ramp_up=%s)...", req.ClientCount, concurrency, controlDuration))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	cmd := exec.CommandContext(ctx, s.loaderBin, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	job.mu.Lock()
	job.Children = append(job.Children, cmd)
	job.mu.Unlock()

	var loaderBuf bytes.Buffer
	cmd.Stdout = &loaderBuf
	cmd.Stderr = &loaderBuf

	if err := cmd.Start(); err != nil {
		appendJobLog(job, fmt.Sprintf("[ERR] failed to start quic-loader: %v", err))
		job.mu.Lock()
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.FinishedAt = time.Now()
		job.mu.Unlock()
		return
	}

	loaderDone := make(chan error, 1)
	go func() {
		loaderDone <- cmd.Wait()
	}()

	created := make([]WireGuardClientInstance, 0, req.ClientCount)
	seenPrivateKeys := map[string]int{}
	failedCount := 0
	failureMessages := make([]string, 0, 5)
	lastLiveWrite := time.Time{}
	processedLines := 0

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
					ns := fmt.Sprintf("%s-%03d", req.NamespacePrefix, i+1)
					instances = append(instances, WireGuardClientInstance{Index: i + 1, Namespace: ns})
				}
			}
			keepalive = startWireGuardTokenKeepaliveDeferred(
				job,
				instances,
				rawContexts,
				req.TokenRefreshSec,
				req.InsecureTLS,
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
	for len(created)+failedCount < req.ClientCount && !wireGuardJobStopped(job) {
		ensureStreamingKeepalive()
		lines := readLinesFromOffset(contextOut, processedLines)
		if len(lines) == 0 {
			select {
			case err := <-loaderDone:
				streamError = err
				if err != nil {
					appendJobLog(job, fmt.Sprintf("[WARN] authentication pipeline loader exited: %v", err))
				}
				goto pipelineFinished
			default:
			}
			time.Sleep(150 * time.Millisecond)
			continue
		}

		for _, line := range lines {
			processedLines++
			var c WireGuardClientContext
			if jsonErr := json.Unmarshal([]byte(line), &c); jsonErr != nil {
				continue
			}
			mergeWireGuardContextAliases([]byte(line), &c)
			inst, buildErr := buildSingleWireGuardClientInstance(c, len(created)+1, req, outputDir, seenPrivateKeys)
			if buildErr != nil {
				failedCount++
				if len(failureMessages) < 5 {
					failureMessages = append(failureMessages, buildErr.Error())
				}
				continue
			}
			if provErr := createWireGuardClientInstance(job, inst, req.CleanupExisting); provErr == nil {
				created = append(created, inst)
				if keepalive != nil {
					keepalive.activate(inst.Index)
					// Streaming keepalive tasks are snapshotted from contexts seen
					// so far; a client created after the snapshot has no task yet.
					// Rebuild the snapshot so late clients join keepalive now
					// instead of waiting for the steady-state observe phase.
					if !keepalive.hasTask(inst.Index, inst.Namespace) {
						keepaliveStop, keepalive = restartStreamingKeepalive(job, req, contextOut, outputDir, created, keepaliveStop, &keepaliveWG, keepalive)
						if keepalive != nil {
							keepalive.activate(inst.Index)
						}
					}
				}
			} else {
				failedCount++
				if len(failureMessages) < 5 {
					failureMessages = append(failureMessages, provErr.Error())
				}
			}
			if time.Since(lastLiveWrite) >= time.Second || len(created)+failedCount >= req.ClientCount {
				writeWireGuardClientProgress(outputDir, req.ClientCount, created, failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
				lastLiveWrite = time.Now()
			}
		}
	}

pipelineFinished:
	writeWireGuardClientInstances(outputDir, created)
	if loaderErr := func() error {
		select {
		case err := <-loaderDone:
			return err
		default:
			return nil
		}
	}(); loaderErr != nil {
		streamError = loaderErr
		appendJobLog(job, fmt.Sprintf("[WARN] authentication pipeline loader exited: %v", loaderErr))
	}
	writeWireGuardClientProgress(outputDir, req.ClientCount, created, failedCount, strings.Join(failureMessages, "; "), req.CleanupPolicy, nil)
	// Terminal health verification covers every client: status polls are
	// served by other goroutines and the worker pool keeps a 1000+ client pass
	// to a few seconds. Fabricated ready flags for an unsampled tail would
	// undermine the ready-count acceptance evidence, so never inherit the
	// creation-time baseline as "checked" health here.
	health := collectWireGuardClientHealth(job, created)
	appendJobLog(job, fmt.Sprintf("terminal health sampling mode=full sample=%d total=%d", len(health), len(created)))
	finalError := strings.Join(failureMessages, "; ")
	if finalError == "" && streamError != nil && len(created) < req.ClientCount {
		finalError = fmt.Sprintf("authentication pipeline loader exited before producing %d contexts: %v", req.ClientCount, streamError)
	}
	writeWireGuardClientSummaryWithHealth(outputDir, created, created, health, finalError, req.CleanupPolicy)
	_ = os.Remove(filepath.Join(outputDir, "live_summary.json"))

	job.mu.Lock()
	job.FinishedAt = time.Now()
	if finalError != "" {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = finalError
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.mu.Unlock()
}

func createWireGuardClientBatch(job *Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest, onProgress func([]WireGuardClientInstance, int, []string)) ([]WireGuardClientInstance, int, []string) {
	type result struct {
		instance WireGuardClientInstance
		err      error
	}
	workers := minInt(32, maxInt(4, minInt(len(instances), maxInt(12, runtime.NumCPU()*3))))
	work := make(chan WireGuardClientInstance)
	results := make(chan result, workers)
	var workerWG sync.WaitGroup
	for i := 0; i < workers; i++ {
		workerWG.Add(1)
		go func() {
			defer workerWG.Done()
			for instance := range work {
				if wireGuardJobStopped(job) {
					results <- result{instance: instance, err: errors.New("stopped by user")}
					continue
				}
				results <- result{instance: instance, err: createWireGuardClientInstance(job, instance, req.CleanupExisting)}
			}
		}()
	}
	go func() {
		defer close(work)
		for _, instance := range instances {
			work <- instance
		}
	}()
	created := make([]WireGuardClientInstance, 0, len(instances))
	failed := 0
	messages := make([]string, 0, 5)
	for range instances {
		item := <-results
		if item.err == nil {
			created = append(created, item.instance)
		} else {
			failed++
			if len(messages) < 5 {
				messages = append(messages, fmt.Sprintf("client %d: %v", item.instance.Index, item.err))
			}
			appendJobLog(job, fmt.Sprintf("[ERR] client %d: %v", item.instance.Index, item.err))
		}
		if onProgress != nil {
			onProgress(created, failed, messages)
		}
	}
	workerWG.Wait()
	return created, failed, messages
}

func (s *Server) runWireGuardClientsJob(job *Job, instances []WireGuardClientInstance, req WireGuardClientsStartRequest) {
	writeWireGuardClientInstances(job.OutputDir, instances)
	writeWireGuardClientProgress(job.OutputDir, len(instances), nil, 0, "", req.CleanupPolicy, nil)
	var keepaliveStop chan struct{}
	var keepaliveWG sync.WaitGroup
	var keepalive *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		if rawContexts, err := loadWireGuardClientRawContexts(filepath.Join(job.OutputDir, "user_contexts.jsonl")); err == nil {
			keepaliveStop = make(chan struct{})
			keepalive = startWireGuardTokenKeepaliveDeferred(job, instances, rawContexts, req.TokenRefreshSec, req.InsecureTLS, true, keepaliveStop, &keepaliveWG, nil)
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
			appendJobLog(job, fmt.Sprintf("capacity step planned=%d created=%d ready=%d ready_rate=%.2f%% failure_rate=%.2f%%", planned, len(created), ready, readyRate*100, failureRate*100))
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
		health = collectWireGuardClientHealth(job, created)
	}
	if failed != "" {
		if req.CleanupPolicy == "always" {
			cleanupWireGuardClientInstances(job, created)
		}
		job.mu.Lock()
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
		job.mu.Unlock()
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, failed, req.CleanupPolicy)
		_ = os.Remove(filepath.Join(job.OutputDir, "live_summary.json"))
		return
	}
	ready := countReadyWireGuardClients(health)
	appendJobLog(job, fmt.Sprintf("created %d wireguard namespace clients, ready=%d", len(created), ready))
	writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, "", req.CleanupPolicy)
	_ = os.Remove(filepath.Join(job.OutputDir, "live_summary.json"))
	now := time.Now()
	poolID := strings.TrimSpace(req.PoolID)
	if poolID == "" {
		poolID = "pool-" + job.ID
	}
	writeWireGuardPoolMeta(job.OutputDir, &WireGuardClientPoolMeta{
		PoolID:          poolID,
		ClientsJobID:    job.ID,
		NamespacePrefix: req.NamespacePrefix,
		ClientCount:     len(created),
		ReadyClients:    ready,
		CreatedAt:       now,
		LastUsedAt:      now,
		TTLHours:        normalizeWireGuardPoolTTLHours(req.PoolTTLHours),
		KeepaliveOn:     req.TokenRefreshSec > 0,
	})
	if req.CleanupPolicy == "on_success" || req.CleanupPolicy == "always" {
		cleanupWireGuardClientInstances(job, created)
	}
	job.mu.Lock()
	job.FinishedAt = time.Now()
	job.Status = "done"
	job.ExitCode = 0
	job.mu.Unlock()
	if req.CleanupPolicy == "on_success" || req.CleanupPolicy == "always" {
		writeWireGuardClientSummaryWithHealth(job.OutputDir, instances, created, health, "", req.CleanupPolicy)
	}
}

func createWireGuardClientInstance(job *Job, inst WireGuardClientInstance, cleanupExisting bool) error {
	if inst.Index <= 3 || inst.Index%100 == 0 {
		appendJobLog(job, fmt.Sprintf("creating client %d namespace=%s interface=%s address=%s endpoint=%s", inst.Index, inst.Namespace, inst.Interface, inst.Address, inst.Endpoint))
	}
	if cleanupExisting {
		_ = runJobCommand(job, "ip", "netns", "delete", inst.Namespace)
		_ = runJobCommand(job, "ip", "link", "delete", inst.Interface)
		_ = removeWireGuardNamespaceResolver(inst.Namespace)
	}
	if err := writeWireGuardNamespaceResolver(inst); err != nil {
		return err
	}
	commands := [][]string{
		{"ip", "netns", "add", inst.Namespace},
		{"ip", "link", "add", inst.Interface, "type", "wireguard"},
		{"ip", "link", "set", inst.Interface, "netns", inst.Namespace},
		{"ip", "netns", "exec", inst.Namespace, "wg", "set", inst.Interface, "private-key", inst.PrivateKeyFile, "peer", inst.PeerPublicKey, "endpoint", inst.Endpoint, "allowed-ips", inst.AllowedIPs, "persistent-keepalive", "25"},
		{"ip", "netns", "exec", inst.Namespace, "ip", "addr", "add", inst.Address, "dev", inst.Interface},
		{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", inst.Interface, "up"},
	}
	if mtu := strings.TrimSpace(instMTU(inst)); mtu != "" {
		commands = append(commands[:len(commands)-1], []string{"ip", "netns", "exec", inst.Namespace, "ip", "link", "set", "mtu", mtu, "dev", inst.Interface}, commands[len(commands)-1])
	}
	for _, cmd := range commands {
		if err := runJobCommand(job, cmd[0], cmd[1:]...); err != nil {
			if cleanupExisting {
				_ = runJobCommand(job, "ip", "netns", "delete", inst.Namespace)
				_ = runJobCommand(job, "ip", "link", "delete", inst.Interface)
				_ = removeWireGuardNamespaceResolver(inst.Namespace)
			}
			return err
		}
	}
	for _, route := range splitAllowedIPs(inst.AllowedIPs) {
		if err := runJobCommand(job, "ip", "netns", "exec", inst.Namespace, "ip", "route", "replace", route, "dev", inst.Interface); err != nil {
			return err
		}
	}
	if inst.WeakNetwork != nil && inst.WeakNetwork.Enabled {
		tcCmd := buildNetemTcCommand(inst.Namespace, inst.Interface, inst.WeakNetwork)
		if len(tcCmd) > 0 {
			if err := runJobCommand(job, tcCmd[0], tcCmd[1:]...); err != nil {
				log.Printf("warning: failed to apply tc netem on namespace %s dev %s: %v", inst.Namespace, inst.Interface, err)
			}
		}
	}
	if err := runJobCommand(job, "ip", "netns", "exec", inst.Namespace, "wg", "show", inst.Interface); err != nil {
		return err
	}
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
// accumulate into thousands of stale namespaces again.
func (s *Server) sweepExpiredWireGuardPools() int {
	now := time.Now()
	reclaimed := 0
	entries, err := os.ReadDir(s.workDir)
	if err != nil {
		return 0
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "wg-clients-") {
			continue
		}
		outputDir := filepath.Join(s.workDir, entry.Name(), "output")
		meta, err := readWireGuardPoolMeta(outputDir)
		if err != nil || !meta.expired(now) {
			continue
		}
		instances, err := readWireGuardClientInstances(outputDir)
		if err != nil {
			_ = os.Remove(wireGuardPoolMetaPath(outputDir))
			continue
		}
		job, _ := s.resolveWireGuardClientsJob(entry.Name())
		if job == nil {
			job = &Job{ID: entry.Name(), OutputDir: outputDir, LogMode: "quiet"}
		}
		cleanupWireGuardClientInstances(job, instances)
		_ = os.Remove(wireGuardPoolMetaPath(outputDir))
		reclaimed++
	}
	return reclaimed
}

func (s *Server) startWireGuardPoolSweeper() {
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			s.sweepExpiredWireGuardPools()
		}
	}()
}

func cleanupWireGuardClientInstances(job *Job, instances []WireGuardClientInstance) wireGuardCleanupResult {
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

func deleteWireGuardNamespace(job *Job, namespace string) (deleted, alreadyAbsent bool, cleanupErr error) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return false, false, fmt.Errorf("namespace is empty")
	}
	appendJobLog(job, fmt.Sprintf("cleanup namespace=%s", namespace))
	exists, err := wireGuardNamespaceExists(namespace)
	if err == nil && !exists {
		appendJobLog(job, fmt.Sprintf("namespace %s already absent, cleanup skipped", namespace))
		if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
			return false, false, removeErr
		}
		return false, true, nil
	}
	if err := runJobCommand(job, "ip", "netns", "delete", namespace); err != nil {
		if isMissingWireGuardNamespaceError(err) {
			appendJobLog(job, fmt.Sprintf("namespace %s already absent, cleanup skipped", namespace))
			if removeErr := removeWireGuardNamespaceResolver(namespace); removeErr != nil {
				return false, false, removeErr
			}
			return false, true, nil
		}
		appendJobLog(job, fmt.Sprintf("[WARN] cleanup namespace=%s failed: %v", namespace, err))
		return false, false, fmt.Errorf("namespace %s: %w", namespace, err)
	}
	if err := removeWireGuardNamespaceResolver(namespace); err != nil {
		return false, false, fmt.Errorf("namespace resolver %s: %w", namespace, err)
	}
	return true, false, nil
}

func wireGuardNamespaceExists(namespace string) (bool, error) {
	out, err := commandOutput("ip", "netns", "list")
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

func collectWireGuardClientHealth(job *Job, instances []WireGuardClientInstance) []WireGuardClientHealth {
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
		appendJobLog(job, fmt.Sprintf("wireguard client health checked: ready=%d total=%d", countReadyWireGuardClients(out), len(out)))
	}
	return out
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
	if err := commandOK("ip", "netns", "exec", inst.Namespace, "true"); err == nil {
		health.NamespaceExists = true
	} else {
		health.Error = err.Error()
		health.Warnings = append(health.Warnings, "namespace 不存在或不可进入")
		return finalizeWireGuardClientHealth(health)
	}
	if err := commandOK("ip", "netns", "exec", inst.Namespace, "ip", "link", "show", "dev", inst.Interface); err == nil {
		health.InterfaceExists = true
	} else {
		health.Error = err.Error()
		health.Warnings = append(health.Warnings, "wg interface 不存在")
		return finalizeWireGuardClientHealth(health)
	}
	if out, err := commandOutput("ip", "netns", "exec", inst.Namespace, "ip", "-o", "addr", "show", "dev", inst.Interface); err == nil {
		health.AddressConfigured = strings.Contains(out, inst.Address)
		if !health.AddressConfigured {
			health.Warnings = append(health.Warnings, "隧道地址未匹配")
		}
	} else {
		health.Warnings = append(health.Warnings, "读取接口地址失败: "+err.Error())
	}
	if out, err := commandOutput("ip", "netns", "exec", inst.Namespace, "ip", "route", "show", "dev", inst.Interface); err == nil {
		health.RoutesConfigured = countNonEmptyLines(out)
		health.ObservedRoutes = splitNonEmptyLines(out)
		if health.RoutesConfigured == 0 {
			health.Warnings = append(health.Warnings, "未发现指向 wg interface 的路由")
		}
	} else {
		health.Warnings = append(health.Warnings, "读取路由失败: "+err.Error())
	}
	if out, err := commandOutput("ip", "netns", "exec", inst.Namespace, "wg", "show", inst.Interface, "dump"); err == nil {
		applyWireGuardDumpHealth(&health, out, inst.PeerPublicKey)
	} else {
		health.Warnings = append(health.Warnings, "读取 wg peer 状态失败: "+err.Error())
	}
	return finalizeWireGuardClientHealth(health)
}

func finalizeWireGuardClientHealth(health WireGuardClientHealth) WireGuardClientHealth {
	health.Ready = health.NamespaceExists && health.InterfaceExists && health.AddressConfigured && health.RoutesConfigured > 0 && health.PeerConfigured
	if !health.PeerConfigured {
		if len(health.ObservedPeerPublicKeys) > 0 {
			health.Warnings = append(health.Warnings, fmt.Sprintf("peer 未匹配: expected=%s observed=%s", shortPeerKey(health.ExpectedPeerPublicKey), strings.Join(shortPeerKeys(health.ObservedPeerPublicKeys), ",")))
		} else {
			health.Warnings = append(health.Warnings, "peer 未配置")
		}
	}
	if health.LatestHandshakeUnix == 0 {
		health.Warnings = append(health.Warnings, "尚未发生 WireGuard handshake，首次业务流量或 keepalive 后再观察")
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
// Phase distinguishes creation-time refresh (creating) from steady-state
// observe refresh (steady) so the UI never mixes the two counters.
type wireGuardTokenKeepaliveStats struct {
	Workers   int
	Clients   int
	Interval  time.Duration
	StartedAt time.Time
	Phase     string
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
		"phase":                 s.Phase,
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
func restartStreamingKeepalive(job *Job, req WireGuardClientsStartRequest, contextOut, outputDir string, created []WireGuardClientInstance, stop chan struct{}, wg *sync.WaitGroup, old *wireGuardTokenKeepaliveStats) (chan struct{}, *wireGuardTokenKeepaliveStats) {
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
	fresh := startWireGuardTokenKeepaliveDeferred(job, orderedInst, orderedRaw, req.TokenRefreshSec, req.InsecureTLS, true, freshStop, wg, nil)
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

func startWireGuardTokenKeepalive(job *Job, instances []WireGuardClientInstance, contexts []json.RawMessage, intervalSec int, insecureTLS bool, stop <-chan struct{}, wg *sync.WaitGroup, onTokenUpdate func(index int, token string)) *wireGuardTokenKeepaliveStats {
	return startWireGuardTokenKeepaliveDeferred(job, instances, contexts, intervalSec, insecureTLS, false, stop, wg, onTokenUpdate)
}

func startWireGuardTokenKeepaliveDeferred(job *Job, instances []WireGuardClientInstance, contexts []json.RawMessage, intervalSec int, insecureTLS bool, deferred bool, stop <-chan struct{}, wg *sync.WaitGroup, onTokenUpdate func(index int, token string)) *wireGuardTokenKeepaliveStats {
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
			appendJobLog(job, fmt.Sprintf("[WARN] %s token keepalive disabled: %v", inst.Namespace, err))
			continue
		}
		tasks = append(tasks, &wireGuardTokenRefreshTask{index: inst.Index, instance: inst, context: ctx})
	}
	if len(tasks) == 0 {
		return nil
	}
	stats := &wireGuardTokenKeepaliveStats{Workers: wireGuardTokenKeepaliveWorkers(len(tasks)), Clients: len(tasks), Interval: interval, StartedAt: time.Now(), byNS: make(map[string]*wireGuardTokenClientKeepaliveStats, len(tasks)), byIndex: make(map[int]*wireGuardTokenRefreshTask, len(tasks))}
	if deferred {
		stats.Phase = "creating"
	} else {
		stats.Phase = "steady"
	}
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
						appendJobLog(job, fmt.Sprintf("[WARN] %s login expired; re-login restored a fresh token", result.task.instance.Namespace))
					}
					if result.err != nil {
						atomic.AddInt64(&stats.Failed, 1)
						appendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken failed: %v", result.task.instance.Namespace, result.err))
						if isExpiredTokenRefreshError(result.err) {
							result.task.terminal = true
							stats.mu.Lock()
							if item := stats.byNS[result.task.instance.Namespace]; item != nil {
								item.Terminal = true
							}
							stats.mu.Unlock()
							appendJobLog(job, fmt.Sprintf("[WARN] %s refreshToken stopped: login session expired; regenerate user_contexts.jsonl", result.task.instance.Namespace))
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

func (s *Server) runWireGuardClientsBusinessJob(job *Job, scenarioPath string, instances []WireGuardClientInstance, contexts []json.RawMessage, req WireGuardClientsBusinessStartRequest) {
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
		keepaliveStats = startWireGuardTokenKeepalive(job, instances, contexts, req.TokenRefreshSec, businessReq.InsecureTLS, keepaliveStop, &keepaliveWG, nil)
		if keepaliveStats != nil {
			appendJobLog(job, fmt.Sprintf("wireguard token keepalive enabled interval=%ds clients=%d workers=%d", req.TokenRefreshSec, keepaliveStats.Clients, keepaliveStats.Workers))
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
				job.mu.Lock()
				children := append([]*exec.Cmd(nil), job.Children...)
				job.mu.Unlock()
				for _, cmd := range children {
					if cmd != nil && cmd.Process != nil {
						appendJobLog(job, fmt.Sprintf("[stop] killing business-loader pid=%d", cmd.Process.Pid))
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
		appendJobLog(job, fmt.Sprintf("wireguard namespace capacity run scheduled clients=%d workers=%d connections_per_client=%d", len(instances), workers, maxInt(1, req.ConnectionsPerClient)))
	} else {
		appendJobLog(job, fmt.Sprintf("wireguard namespace business scheduled clients=%d workers=%d; full coverage runs in safe batches", len(instances), workers))
	}
	work := make(chan int)
	runClient := func(i int) {
		inst := instances[i]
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
			"-concurrency", fmt.Sprintf("%d", maxInt(1, businessReq.Concurrency*maxInt(1, req.ConnectionsPerClient))),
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
		job.mu.Lock()
		job.Children = append(job.Children, cmd)
		job.mu.Unlock()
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
			appendJobLog(job, fmt.Sprintf("[ERR] %s business failed: %s", inst.Namespace, errText))
		} else {
			appendJobLog(job, fmt.Sprintf("%s business done", inst.Namespace))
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
	job.mu.Lock()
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
	job.mu.Unlock()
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

func (s *Server) runWireGuardClientsObserveJob(job *Job, instances []WireGuardClientInstance, contexts []json.RawMessage, baselineHealth []WireGuardClientHealth, req WireGuardClientsObserveStartRequest) {
	started := time.Now()
	stop := make(chan struct{})
	var keepaliveWG sync.WaitGroup
	refreshInterval := req.RefreshIntervalSec
	keepalive := startWireGuardTokenKeepalive(job, instances, contexts, refreshInterval, req.InsecureTLS, stop, &keepaliveWG, nil)
	if keepalive != nil {
		appendJobLog(job, fmt.Sprintf("wireguard online refresh enabled interval=%ds clients=%d workers=%d", refreshInterval, keepalive.Clients, keepalive.Workers))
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
	appendJobLog(job, fmt.Sprintf("wireguard health observation mode=%s sample=%d total=%d", healthMode, healthSampleSize, len(instances)))
	for {
		if mixedJobStopping(job) || (!deadline.IsZero() && !time.Now().Before(deadline)) {
			break
		}
		if job.ParentJob != nil {
			job.ParentJob.mu.Lock()
			parentDead := job.ParentJob.Status == "stopping" || job.ParentJob.Status == "stopped" || job.ParentJob.Status == "failed"
			job.ParentJob.mu.Unlock()
			if parentDead {
				appendJobLog(job, "parent wireguard client pool is no longer active; stopping observation automatically")
				break
			}
		}
		if req.DurationSec == 0 {
			const observeInactivityTimeout = 5 * time.Minute
			lastPoll := job.lastPollTime()
			if !lastPoll.IsZero() && time.Since(lastPoll) > observeInactivityTimeout {
				appendJobLog(job, "observation stopped automatically: no status poll received for 5 minutes (controller inactive)")
				break
			} else if lastPoll.IsZero() && time.Since(started) > observeInactivityTimeout {
				appendJobLog(job, "observation stopped automatically: no initial status poll received for 5 minutes")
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
		appendJobLog(job, fmt.Sprintf("wireguard online observation: ready=%d total=%d sample_ready=%d sample=%d coverage=%d", countReadyWireGuardClients(lastHealth), len(lastHealth), countReadyWireGuardClients(lastSample), len(lastSample), len(observed)))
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
	close(stop)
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
	job.mu.Lock()
	job.FinishedAt = time.Now()
	if job.Status == "stopping" || job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
	job.mu.Unlock()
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
	merged["elapsed_sec"] = maxElapsed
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

// holdOpenConnectionPeak calculates the maximum number of connections that
// were actually held at the same time. Summing each namespace's local maximum
// is not valid evidence because their observation periods can differ.
func holdOpenConnectionPeak(windows []any) int64 {
	events := make(map[int64]int64)
	for _, raw := range windows {
		window := mapFromAny(raw)
		started := int64FromAny(window["started_at_unix_ms"])
		ended := int64FromAny(window["ended_at_unix_ms"])
		connections := int64FromAny(window["connections"])
		if started <= 0 || ended <= started || connections <= 0 {
			continue
		}
		events[started] += connections
		events[ended] -= connections
	}
	points := make([]int64, 0, len(events))
	for at := range events {
		points = append(points, at)
	}
	sort.Slice(points, func(i, j int) bool { return points[i] < points[j] })
	var active, peak int64
	for _, at := range points {
		active += events[at]
		if active > peak {
			peak = active
		}
	}
	return peak
}

func numberFromAny(v any) float64 {
	switch n := v.(type) {
	case nil:
		return 0
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case float64:
		return n
	case float32:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	default:
		f, _ := strconv.ParseFloat(strings.TrimSpace(fmt.Sprint(v)), 64)
		return f
	}
}

func intFromAny(v any) int {
	return int(numberFromAny(v))
}

func secondsFromAny(v any) int {
	text := stringFromAny(v)
	if text != "" {
		if d, err := time.ParseDuration(text); err == nil {
			return int(d.Seconds())
		}
	}
	return intFromAny(v)
}

func normalizeDurationText(value string, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		value = strings.TrimSpace(fallback)
	}
	if value == "" {
		return value
	}
	if _, err := time.ParseDuration(value); err == nil {
		return value
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil && n > 0 {
		return value + "s"
	}
	return value
}

func int64FromAny(v any) int64 {
	return int64(numberFromAny(v))
}

func mapFromAny(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

func sliceFromAny(v any) []any {
	if s, ok := v.([]any); ok {
		return s
	}
	return []any{}
}

func stringSliceFromAny(v any) []string {
	switch s := v.(type) {
	case []string:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if text := strings.TrimSpace(item); text != "" {
				out = append(out, text)
			}
		}
		return out
	case []any:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if text := stringFromAny(item); text != "" {
				out = append(out, text)
			}
		}
		return out
	default:
		if text := stringFromAny(v); text != "" {
			return []string{text}
		}
		return []string{}
	}
}

func cloneAnyMap(src map[string]any) map[string]any {
	dst := map[string]any{}
	for key, value := range src {
		dst[key] = value
	}
	return dst
}

func sliceCSVRows(content string, offset, limit int) string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) <= 1 || limit <= 0 {
		return content
	}
	header := lines[0]
	rows := []string{}
	for _, line := range lines[1:] {
		if strings.TrimSpace(line) != "" {
			rows = append(rows, line)
		}
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= len(rows) {
		offset = 0
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	selected := append([]string{header}, rows[offset:end]...)
	return strings.Join(selected, "\n") + "\n"
}

func countCSVRows(content string) int {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) <= 1 {
		return 0
	}
	count := 0
	for _, line := range lines[1:] {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}

func mixedWorkerIterationCSVContent(content string, baseOffset, workerCount, iteration int) string {
	totalRows := countCSVRows(content)
	if totalRows <= 0 {
		return content
	}
	if workerCount <= 0 {
		workerCount = 1
	}
	if iteration <= 0 {
		iteration = 1
	}
	offset := baseOffset + (iteration-1)*workerCount
	offset %= totalRows
	if offset < 0 {
		offset += totalRows
	}
	return sliceCSVRows(content, offset, 1)
}

func safeNameFragment(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "scenario"
	}
	var b strings.Builder
	for _, r := range strings.ToLower(value) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	out := b.String()
	if out == "" {
		return "scenario"
	}
	if len(out) > 40 {
		return out[:40]
	}
	return out
}

func readSummaryMap(path string) map[string]any {
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 {
		return map[string]any{}
	}
	out := map[string]any{}
	_ = json.Unmarshal(data, &out)
	return out
}

func mergeBusinessGroupMaps(dst, src map[string]any) {
	for key, raw := range src {
		srcGroup := mapFromAny(raw)
		dstGroup := mapFromAny(dst[key])
		dstGroup["count"] = intFromAny(dstGroup["count"]) + intFromAny(srcGroup["count"])
		dstGroup["success"] = intFromAny(dstGroup["success"]) + intFromAny(srcGroup["success"])
		dstGroup["fail"] = intFromAny(dstGroup["fail"]) + intFromAny(srcGroup["fail"])
		dstGroup["rps"] = numberFromAny(dstGroup["rps"]) + numberFromAny(srcGroup["rps"])
		dstGroup["p50_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p50_ms")
		dstGroup["avg_ms"] = weightedLatencyFromAny(dstGroup, srcGroup, "avg_ms")
		dstGroup["p95_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p95_ms")
		dstGroup["p99_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p99_ms")
		dstGroup["sent_bytes"] = int64FromAny(dstGroup["sent_bytes"]) + int64FromAny(srcGroup["sent_bytes"])
		dstGroup["received_bytes"] = int64FromAny(dstGroup["received_bytes"]) + int64FromAny(srcGroup["received_bytes"])
		dstGroup["upload_mbps"] = numberFromAny(dstGroup["upload_mbps"]) + numberFromAny(srcGroup["upload_mbps"])
		dstGroup["download_mbps"] = numberFromAny(dstGroup["download_mbps"]) + numberFromAny(srcGroup["download_mbps"])
		dst[key] = dstGroup
	}
}

func mergeCountMap(dst, src map[string]any) {
	for key, value := range src {
		dst[key] = intFromAny(dst[key]) + intFromAny(value)
	}
}

func maxInt64FromAny(a, b any) int64 {
	av := int64FromAny(a)
	bv := int64FromAny(b)
	if bv > av {
		return bv
	}
	return av
}

func maxSuccessfulLatencyFromAny(dstGroup, srcGroup map[string]any, key string) int64 {
	av := int64(0)
	if intFromAny(dstGroup["success"]) > 0 {
		av = int64FromAny(dstGroup[key])
	}
	bv := int64(0)
	if intFromAny(srcGroup["success"]) > 0 {
		bv = int64FromAny(srcGroup[key])
	}
	if bv > av {
		return bv
	}
	return av
}

func weightedLatencyFromAny(dstGroup, srcGroup map[string]any, key string) int64 {
	dstCount := intFromAny(dstGroup["count"])
	srcCount := intFromAny(srcGroup["count"])
	dstAvg := numberFromAny(dstGroup[key])
	srcAvg := numberFromAny(srcGroup[key])
	if dstAvg <= 0 {
		dstAvg = numberFromAny(dstGroup["p50_ms"])
	}
	if srcAvg <= 0 {
		srcAvg = numberFromAny(srcGroup["p50_ms"])
	}
	total := dstCount + srcCount
	if total <= 0 {
		return 0
	}
	weighted := dstAvg*float64(dstCount) + srcAvg*float64(srcCount)
	return int64(weighted / float64(total))
}

func effectiveBusinessRPS(summary map[string]any) float64 {
	rps := numberFromAny(summary["business_rps"])
	if rps > 0 {
		return rps
	}
	total := intFromAny(summary["total_requests"])
	elapsed := numberFromAny(summary["elapsed_sec"])
	if elapsed > 0 {
		return float64(total) / elapsed
	}
	return 0
}

func runJobCommand(job *Job, name string, args ...string) error {
	return runJobCommandWithTimeout(job, 15*time.Second, name, args...)
}

func runJobCommandWithTimeout(job *Job, timeout time.Duration, name string, args ...string) error {
	appendJobLog(job, "$ "+buildCommandLine(name, args))
	out, err := commandOutputWithTimeout(timeout, name, args...)
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(out, "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				appendJobLog(job, line)
			}
		}
	}
	if err != nil {
		return fmt.Errorf("%s failed: %w", buildCommandLine(name, args), err)
	}
	return nil
}

func commandOK(name string, args ...string) error {
	_, err := commandOutputWithTimeout(10*time.Second, name, args...)
	return err
}

func commandOutput(name string, args ...string) (string, error) {
	return commandOutputWithTimeout(10*time.Second, name, args...)
}

var commandOutputWithTimeoutFn = defaultCommandOutputWithTimeout

func commandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	return commandOutputWithTimeoutFn(timeout, name, args...)
}

func defaultCommandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(out), fmt.Errorf("%s timed out after %s", buildCommandLine(name, args), timeout.Round(time.Second))
	}
	if err != nil {
		text := strings.TrimSpace(string(out))
		if text == "" {
			return "", fmt.Errorf("%s failed: %w", buildCommandLine(name, args), err)
		}
		return text, fmt.Errorf("%s failed: %w: %s", buildCommandLine(name, args), err, text)
	}
	return string(out), nil
}

func wireGuardJobStopped(job *Job) bool {
	job.mu.Lock()
	defer job.mu.Unlock()
	return job.StopReason != "" || job.Status == "stopping" || job.Status == "stopped"
}

func appendJobLog(job *Job, line string) {
	job.mu.Lock()
	defer job.mu.Unlock()
	if !shouldKeepJobLogLine(job.LogMode, line) {
		return
	}
	job.LogLines = append(job.LogLines, line)
	if len(job.LogLines) > 2000 {
		job.LogLines = job.LogLines[len(job.LogLines)-2000:]
	}
}

func normalizeJobLogMode(mode string) string {
	mode = strings.ToLower(strings.TrimSpace(mode))
	switch mode {
	case "debug", "detail", "detailed", "verbose", "full":
		return "debug"
	case "quiet", "compact", "summary", "normal", "":
		return "compact"
	default:
		return mode
	}
}

func shouldKeepJobLogLine(mode, line string) bool {
	if normalizeJobLogMode(mode) == "debug" {
		return true
	}
	text := strings.TrimSpace(line)
	if text == "" {
		return false
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "ready detail user=") {
		return false
	}
	keywords := []string{
		"[err]", "[warn]", "[stop]", " failed", " failure", " timeout", " killed",
		"scheduler started", "job started", "stage ", "summary", "threshold",
		"journey completed", "scenario completed", "configured ready", "handshake timeout",
		"planned duration", "real business", "mixed journey", "mixed scenario",
	}
	for _, keyword := range keywords {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

func writeWireGuardClientInstances(outputDir string, instances []WireGuardClientInstance) {
	b, _ := json.MarshalIndent(map[string]any{"clients": instances}, "", "  ")
	writeFileAtomic(filepath.Join(outputDir, "clients.json"), b, 0o644)
}

func wireGuardPoolMetaPath(outputDir string) string {
	return filepath.Join(outputDir, "pool_meta.json")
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
	if len(data.Clients) == 0 {
		return nil, errors.New("clients.json has no clients")
	}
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
		if value := stringFromAny(firstRawValue(raw, keys...)); value != "" {
			ctx.WireGuard[target] = value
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

func firstRawValue(raw map[string]any, keys ...string) any {
	for _, key := range keys {
		if value, ok := raw[key]; ok {
			return value
		}
	}
	return nil
}

func stringFromAny(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(v)
	case []any:
		items := make([]string, 0, len(v))
		for _, item := range v {
			if text := stringFromAny(item); text != "" {
				items = append(items, text)
			}
		}
		return strings.Join(items, ",")
	case []string:
		items := make([]string, 0, len(v))
		for _, item := range v {
			if text := strings.TrimSpace(item); text != "" {
				items = append(items, text)
			}
		}
		return strings.Join(items, ",")
	case float64:
		if v == float64(int64(v)) {
			return fmt.Sprintf("%d", int64(v))
		}
		return fmt.Sprintf("%g", v)
	case int:
		return strconv.Itoa(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case json.Number:
		return v.String()
	default:
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
}

func boolFromAny(value any) bool {
	switch v := value.(type) {
	case bool:
		return v
	case string:
		text := strings.TrimSpace(v)
		return strings.EqualFold(text, "true") || text == "1"
	case float64:
		return v != 0
	case int:
		return v != 0
	case json.Number:
		n, _ := v.Float64()
		return n != 0
	default:
		return false
	}
}

func safeFileName(value, fallback string) string {
	value = strings.TrimSpace(filepath.Base(strings.ReplaceAll(value, "\\", "/")))
	if value == "" || value == "." {
		return fallback
	}
	return value
}

func splitAllowedIPs(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool { return r == ',' || r == ';' || r == ' ' || r == '\n' || r == '\t' })
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func countNonEmptyLines(value string) int {
	count := 0
	for _, line := range strings.Split(value, "\n") {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}

func splitNonEmptyLines(value string) []string {
	lines := make([]string, 0)
	for _, line := range strings.Split(value, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

func parseInt64Default(value string, fallback int64) int64 {
	n, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil {
		return fallback
	}
	return n
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func writeJobStatus(w http.ResponseWriter, r *http.Request, job *Job) {
	job.recordPoll()
	resp := StatusResponse{}
	job.mu.Lock()
	resp.JobID = job.ID
	resp.Status = job.Status
	resp.ExitCode = job.ExitCode
	resp.Error = job.Error
	resp.OutputDir = job.OutputDir
	resp.StartedAt = job.StartedAt
	resp.FinishedAt = job.FinishedAt
	resp.Command = job.Command
	logs, totalLogLines, logTail, logTrimmed := jobLogTail(job.LogLines, r)
	resp.Logs = logs
	resp.LogLines = totalLogLines
	resp.LogTail = logTail
	resp.LogTrimmed = logTrimmed
	job.mu.Unlock()

	resp.Summary, resp.SummarySource = readSummaryPreferLive(job.OutputDir, isTerminalStatus(resp.Status))
	if resp.Summary == nil {
		resp.Summary = readSummaryFromLogs(resp.OutputDir, resp.Logs)
		if resp.Summary != nil {
			resp.SummarySource = "logs"
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	s.mu.Lock()
	order := append([]string(nil), s.order...)
	jobs := make([]*Job, 0, len(order))
	for i := len(order) - 1; i >= 0; i-- {
		if j := s.jobs[order[i]]; j != nil {
			jobs = append(jobs, j)
		}
	}
	s.mu.Unlock()

	out := make([]JobInfo, 0, len(jobs))
	for _, j := range jobs {
		j.mu.Lock()
		out = append(out, JobInfo{
			JobID:      j.ID,
			Status:     j.Status,
			ExitCode:   j.ExitCode,
			StartedAt:  j.StartedAt,
			FinishedAt: j.FinishedAt,
			OutputDir:  j.OutputDir,
		})
		j.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
}

func (s *Server) waitCommand(job *Job, cmd *exec.Cmd) {
	err := cmd.Wait()
	job.mu.Lock()
	defer job.mu.Unlock()
	job.FinishedAt = time.Now()
	if job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
		job.Process = nil
		return
	}
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.Process = nil
		return
	}
	job.Status = "done"
	job.ExitCode = 0
	job.Process = nil
}

type Iperf3Info struct {
	Available bool
	Path      string
	Source    string
	Version   string
	Error     string
}

func (s *Server) resolveIperf3() Iperf3Info {
	candidates := []struct {
		path   string
		source string
	}{}
	if strings.TrimSpace(s.iperf3Bin) != "" {
		candidates = append(candidates, struct {
			path   string
			source string
		}{s.iperf3Bin, "flag"})
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		candidates = append(candidates,
			struct {
				path   string
				source string
			}{filepath.Join(dir, executableName("iperf3")), "bundled"},
			struct {
				path   string
				source string
			}{filepath.Join(dir, "bin", executableName("iperf3")), "bundled-bin"},
		)
	}
	for _, c := range candidates {
		if strings.TrimSpace(c.path) == "" {
			continue
		}
		if st, err := os.Stat(c.path); err == nil && !st.IsDir() {
			version := iperf3Version(c.path)
			return Iperf3Info{Available: true, Path: c.path, Source: c.source, Version: version}
		}
	}
	if p, err := exec.LookPath(executableName("iperf3")); err == nil {
		version := iperf3Version(p)
		return Iperf3Info{Available: true, Path: p, Source: "path", Version: version}
	}
	return Iperf3Info{
		Available: false,
		Error:     "iperf3 not found. Put iperf3 next to quic-remote-agent, or install iperf3 and add it to PATH.",
	}
}

func executableName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

func iperf3Version(path string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "--version")
	applyHiddenProcess(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	return line
}

func (s *Server) enrichTunnelFailure(job *Job) {
	summary := readIperf3Summary(job.OutputDir, job.TunnelReq)
	job.mu.Lock()
	defer job.mu.Unlock()
	completionError := ""
	if summary != nil {
		rawErr := strings.TrimSpace(fmt.Sprintf("%v", summary["error"]))
		if rawErr != "" && rawErr != "<nil>" {
			completionError = rawErr
		} else if partial, _ := summary["partial"].(bool); partial {
			completionError = "iperf3 ended without a final summary"
		}
	} else if job.Status == "done" {
		completionError = "iperf3 completed without a readable summary"
	}
	if completionError != "" && !strings.Contains(job.Error, completionError) {
		if job.Error == "" {
			job.Error = completionError
		} else {
			job.Error += ": " + completionError
		}
	}
	if isGenericExitError(job.Error) {
		if detail := lastTunnelLogDetail(job.LogLines); detail != "" && !strings.Contains(job.Error, detail) {
			job.Error += ": " + detail
		}
	}
	if job.Status == "done" && completionError != "" {
		job.Status = "failed"
		job.ExitCode = 1
	}
}

func isGenericExitError(value string) bool {
	value = strings.TrimSpace(value)
	return strings.HasPrefix(strings.ToLower(value), "exit status ") && !strings.Contains(value, ":")
}

func lastTunnelLogDetail(lines []string) string {
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		line = strings.TrimSpace(strings.TrimPrefix(line, "[ERR]"))
		if line == "" || isGenericExitError(line) {
			continue
		}
		return line
	}
	return ""
}

func (s *Server) streamLogs(job *Job, r io.Reader, prefix string) {
	// A loader that prints one line longer than the scanner buffer stops this
	// loop silently: the pipe is never drained again, the child blocks on write
	// and the job stays "running" forever with no error anywhere.
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		job.mu.Lock()
		job.LogLines = append(job.LogLines, prefix+sc.Text())
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.mu.Unlock()
	}
	if err := sc.Err(); err != nil {
		message := fmt.Sprintf("%slog stream aborted: %v", prefix, err)
		job.mu.Lock()
		job.LogLines = append(job.LogLines, message)
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.mu.Unlock()
		log.Printf("[error] job %s log stream aborted: %v", job.ID, err)
	}
}

func jobLogTail(lines []string, r *http.Request) (string, int, int, bool) {
	total := len(lines)
	tail := 200
	if raw := strings.TrimSpace(r.URL.Query().Get("log_tail")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			tail = n
		}
	}
	if tail < 0 {
		tail = 0
	}
	if tail > 2000 {
		tail = 2000
	}
	start := total - tail
	if start < 0 {
		start = 0
	}
	return strings.Join(lines[start:], "\n"), total, tail, start > 0
}

// readSummaryPreferLive returns the best available summary for polling.
// Terminal jobs must prefer summary.json: the final summary is written when
// the process exits, while live_summary.json stops one pull interval before
// the end, so preferring live would report stale totals (samples/success/fail)
// for a finished job and disagree with the timeline chart.
func readSummaryPreferLive(outputDir string, preferSummary bool) (map[string]any, string) {
	livePath := filepath.Join(outputDir, "live_summary.json")
	sumPath := filepath.Join(outputDir, "summary.json")
	runtimePath := filepath.Join(outputDir, "scheduler_runtime.json")

	read := func(path, source string) (map[string]any, string, bool) {
		m, ok := readJSONMap(path)
		if !ok {
			return nil, "", false
		}
		attachSchedulerRuntime(m, runtimePath)
		attachCapacitySteps(m, outputDir)
		attachTokenKeepalive(m, outputDir)
		return m, source, true
	}
	if preferSummary {
		if m, source, ok := read(sumPath, "summary.json"); ok {
			return m, source
		}
		if m, source, ok := read(livePath, "live_summary.json"); ok {
			return m, source
		}
		return nil, ""
	}
	if m, source, ok := read(livePath, "live_summary.json"); ok {
		return m, source
	}
	if m, source, ok := read(sumPath, "summary.json"); ok {
		return m, source
	}
	return nil, ""
}

func attachTokenKeepalive(summary map[string]any, outputDir string) {
	if summary == nil || summary["token_keepalive"] != nil {
		return
	}
	if runtime, ok := readJSONMap(filepath.Join(outputDir, "token_keepalive_runtime.json")); ok {
		summary["token_keepalive"] = runtime
	}
}

func attachCapacitySteps(summary map[string]any, outputDir string) {
	if summary == nil || summary["capacity_steps"] != nil {
		return
	}
	if steps, ok := readJSONMap(filepath.Join(outputDir, "capacity_steps.json")); ok {
		summary["capacity_steps"] = steps["steps"]
	}
}

func attachSchedulerRuntime(summary map[string]any, runtimePath string) {
	if summary == nil {
		return
	}
	runtime, ok := readJSONMap(runtimePath)
	if !ok {
		return
	}
	for key, value := range runtime {
		if key == "runtime_timeline" || key == "runtime" || key == "load_model" || key == "planned_duration_sec" {
			summary[key] = value
		}
	}
	if runtimeState := mapFromAny(runtime["runtime"]); len(runtimeState) > 0 {
		if numberFromAny(summary["configured_concurrency"]) <= 0 {
			summary["configured_concurrency"] = runtimeState["target"]
		}
		if numberFromAny(summary["active_workers"]) <= 0 {
			summary["active_workers"] = runtimeState["started"]
		}
		if numberFromAny(summary["online_effective_current"]) <= 0 {
			summary["online_effective_current"] = runtimeState["online"]
		}
		if numberFromAny(summary["peak_ready_clients"]) <= 0 {
			summary["peak_ready_clients"] = runtimeState["ready"]
		}
	}
}

func readSummaryFromLogs(outputDir, logs string) map[string]any {
	if strings.TrimSpace(logs) == "" {
		return nil
	}
	lines := strings.Split(logs, "\n")
	jobDir := filepath.Dir(outputDir)
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		const key = "done. summary:"
		idx := strings.Index(line, key)
		if idx < 0 {
			continue
		}
		p := strings.TrimSpace(line[idx+len(key):])
		if p == "" {
			continue
		}
		// Prefer as-is path first.
		if m, ok := readJSONMap(p); ok {
			return m
		}
		// Fallback to path relative to job working directory.
		if !filepath.IsAbs(p) {
			if m, ok := readJSONMap(filepath.Join(jobDir, p)); ok {
				return m
			}
		}
	}
	return nil
}

func readJSONMap(path string) (map[string]any, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, false
	}
	return out, true
}

func readIperf3Summary(outputDir string, req TunnelStartRequest) map[string]any {
	path := filepath.Join(outputDir, "iperf3.json")
	b, err := readTailFile(path, 4*1024*1024)
	if err != nil || len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	summary := parseIperf3SummaryBytes(b, req)
	if summary == nil {
		return nil
	}
	summary["raw_json_path"] = path
	return summary
}

func readIperf3ClientLog(outputDir string, maxBytes int64) (string, string, bool) {
	path := filepath.Join(outputDir, "iperf3.json")
	f, err := os.Open(path)
	if err != nil {
		return "", path, false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", path, false
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		if err != nil {
			return "", path, false
		}
		return string(b), path, false
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return "", path, true
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return "", path, true
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return string(b), path, true
}

func isTerminalStatus(status string) bool {
	return status == "done" || status == "failed" || status == "stopped"
}

func readTailFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if st.Size() <= maxBytes {
		return io.ReadAll(f)
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return b, nil
}

func parseIperf3SummaryBytes(b []byte, req TunnelStartRequest) map[string]any {
	var raw map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(b), &raw); err == nil {
		return buildIperf3Summary(raw, req)
	}
	return buildIperf3StreamSummary(b, req)
}

func buildIperf3StreamSummary(b []byte, req TunnelStartRequest) map[string]any {
	var latest map[string]any
	scanner := bufio.NewScanner(bytes.NewReader(b))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			continue
		}
		name := strings.TrimSpace(fmt.Sprintf("%v", event["event"]))
		switch name {
		case "error":
			detail := strings.TrimSpace(fmt.Sprintf("%v", event["data"]))
			if detail != "" && detail != "<nil>" {
				out := baseIperf3Summary(req)
				out["error"] = detail
				out["raw_error"] = detail
				return out
			}
		case "end":
			data := mapValue(event, "data")
			return buildIperf3Summary(map[string]any{"end": data}, req)
		case "interval":
			data := mapValue(event, "data")
			latest = buildIperf3IntervalSummary(data, req)
		}
	}
	return latest
}

func buildIperf3IntervalSummary(data map[string]any, req TunnelStartRequest) map[string]any {
	out := baseIperf3Summary(req)
	out["partial"] = true
	sum := mapValue(data, "sum")
	// 区间边界用于把服务端 console 的接收侧行按区间对上：压测过程中接收速率、
	// 丢包率与 Jitter 只有服务端逐秒行才有，客户端 interval 只有发送侧数据。
	if start, ok := optionalNumberValue(sum["start"]); ok {
		out["interval_start"] = start
	}
	if end, ok := optionalNumberValue(sum["end"]); ok {
		out["interval_end"] = end
	}
	// iperf3 客户端的 interval 只有本端发送侧的 sum，接收速率要等 end 块里服务端
	// 回报的 sum_received。把发送值复制成 received_mbps 会让界面得出
	// 「平均接收 == 平均发送」这种伪结论，所以未测得时不要上报该字段。
	out["sent_mbps"] = bpsToMbps(numberValue(sum["bits_per_second"]))
	if received := mapValue(data, "sum_received"); len(received) > 0 {
		out["received_mbps"] = bpsToMbps(numberValue(received["bits_per_second"]))
	}
	if strings.EqualFold(strings.TrimSpace(req.Protocol), "udp") {
		setOptionalNumber(out, "jitter_ms", sum["jitter_ms"])
		setOptionalNumber(out, "lost_packets", sum["lost_packets"])
		setOptionalNumber(out, "packets", sum["packets"])
		setOptionalNumber(out, "loss_percent", sum["lost_percent"])
	}
	return out
}

func buildIperf3Summary(raw map[string]any, req TunnelStartRequest) map[string]any {
	out := baseIperf3Summary(req)
	if rawErr := strings.TrimSpace(fmt.Sprintf("%v", raw["error"])); rawErr != "" && rawErr != "<nil>" {
		out["error"] = rawErr
		out["raw_error"] = rawErr
		return out
	}
	end := mapValue(raw, "end")
	if len(end) == 0 {
		return out
	}
	if strings.EqualFold(fmt.Sprintf("%v", out["protocol"]), "udp") {
		sum := mapValue(end, "sum")
		sumSent := mapValue(end, "sum_sent")
		sumReceived := mapValue(end, "sum_received")
		sent := sumSent
		if len(sent) == 0 {
			sent = sum
		}
		received := sumReceived
		if len(received) == 0 {
			received = sum
		}
		stats := udpStatsMap(sumReceived, sum)
		out["sent_mbps"] = bpsToMbps(numberValue(sent["bits_per_second"]))
		out["received_mbps"] = bpsToMbps(numberValue(received["bits_per_second"]))
		setOptionalNumber(out, "jitter_ms", stats["jitter_ms"])
		setOptionalNumber(out, "lost_packets", stats["lost_packets"])
		setOptionalNumber(out, "packets", stats["packets"])
		setOptionalNumber(out, "loss_percent", stats["lost_percent"])
		return out
	}
	sumSent := mapValue(end, "sum_sent")
	sumReceived := mapValue(end, "sum_received")
	out["sent_mbps"] = bpsToMbps(numberValue(sumSent["bits_per_second"]))
	out["received_mbps"] = bpsToMbps(numberValue(sumReceived["bits_per_second"]))
	out["retransmits"] = numberValue(sumSent["retransmits"])
	return out
}

func baseIperf3Summary(req TunnelStartRequest) map[string]any {
	protocol := strings.ToLower(strings.TrimSpace(req.Protocol))
	if protocol != "udp" {
		protocol = "tcp"
	}
	return map[string]any{
		"kind":         "tunnel_iperf3",
		"protocol":     protocol,
		"server":       req.Server,
		"port":         req.Port,
		"duration_sec": req.DurationSec,
	}
}

func mapValue(m map[string]any, key string) map[string]any {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	return map[string]any{}
}

func udpStatsMap(candidates ...map[string]any) map[string]any {
	for _, candidate := range candidates {
		if len(candidate) == 0 {
			continue
		}
		if _, ok := optionalNumberValue(candidate["jitter_ms"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_packets"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_percent"]); ok {
			return candidate
		}
	}
	for _, candidate := range candidates {
		if len(candidate) > 0 {
			return candidate
		}
	}
	return map[string]any{}
}

func setOptionalNumber(out map[string]any, key string, value any) {
	if n, ok := optionalNumberValue(value); ok {
		out[key] = n
	}
}

func writeJSONFile(path string, value any) {
	b, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return
	}
	writeFileAtomic(path, b, 0o644)
}

// writeFileAtomic writes data to a temp file in the same directory and renames
// it into place. GUI/status polling reads these files concurrently while a job
// is running (readJSONMap, readSummaryPreferLive, etc.); a plain os.WriteFile
// truncates before writing, so a poll landing mid-write can observe an empty or
// partially-written file and the caller silently loses that summary. Rename
// within the same directory is atomic on both POSIX and Windows (NTFS), so
// concurrent readers only ever see the old complete file or the new complete
// file, never a partial one.
func writeFileAtomic(path string, data []byte, perm os.FileMode) {
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.tmp-%d", filepath.Base(path), time.Now().UnixNano()))
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return
	}
	// Windows does not reliably replace an existing destination with Rename, so
	// the stale target is removed first; POSIX rename() already replaces the
	// destination atomically and ignores a missing target here.
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err != nil {
		// Rename across devices or other transient failures: fall back to a
		// direct write rather than losing the data outright.
		_ = os.WriteFile(path, data, perm)
		_ = os.Remove(tmp)
	}
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// agentResourceSnapshot keeps capacity conclusions evidence-based without
// performing a full namespace scan on each UI poll. It is sampled only at a
// capacity step boundary.
func agentResourceSnapshot() map[string]any {
	out := map[string]any{"pid": os.Getpid()}
	if entries, err := os.ReadDir("/proc/self/fd"); err == nil {
		out["open_fds"] = len(entries)
	}
	if data, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "VmRSS:") || strings.HasPrefix(line, "VmSize:") || strings.HasPrefix(line, "Threads:") {
				fields := strings.Fields(line)
				if len(fields) >= 2 {
					out[strings.TrimSuffix(fields[0], ":")] = fields[1]
				}
			}
		}
	}
	return out
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func numberValue(v any) float64 {
	n, ok := optionalNumberValue(v)
	if !ok {
		return 0
	}
	return n
}

func optionalNumberValue(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	default:
		return 0, false
	}
}

func bpsToMbps(v float64) float64 {
	return v / 1000 / 1000
}

func validateStart(req *StartRequest) error {
	if strings.TrimSpace(req.Host) == "" {
		return errors.New("host is required")
	}
	if req.Port <= 0 {
		return errors.New("port must be > 0")
	}
	if strings.TrimSpace(req.CSVContent) == "" && strings.TrimSpace(req.CSVPath) == "" {
		return errors.New("csv_content or csv_path is required")
	}
	if strings.TrimSpace(req.Duration) == "" {
		req.Duration = "60s"
	}
	if req.Iterations < 0 {
		return errors.New("iterations must be >= 0")
	}
	if req.Concurrency <= 0 {
		return errors.New("concurrency must be > 0")
	}
	if strings.TrimSpace(req.Timeout) == "" {
		req.Timeout = "10s"
	}
	if strings.TrimSpace(req.Mode) == "" {
		req.Mode = "reuse_connection"
	}
	if strings.TrimSpace(req.Scenario) == "" {
		req.Scenario = "full"
	}
	req.WireGuardKeyStrategy = strings.TrimSpace(req.WireGuardKeyStrategy)
	if req.WireGuardKeyStrategy == "" {
		req.WireGuardKeyStrategy = "static"
	}
	switch req.WireGuardKeyStrategy {
	case "static", "per_user", "per_worker":
	default:
		return fmt.Errorf("wireguard_key_strategy must be static, per_user, or per_worker")
	}
	req.WireGuardPeerPublicKey = strings.TrimSpace(req.WireGuardPeerPublicKey)
	if req.WireGuardPeerPublicKey == "" {
		req.WireGuardPeerPublicKey = defaultWireGuardPeerPublicKey
	}
	req.WireGuardEndpoint = strings.TrimSpace(req.WireGuardEndpoint)
	return nil
}

func validateTunnelStart(req *TunnelStartRequest) error {
	req.Server = strings.TrimSpace(req.Server)
	if req.Server == "" {
		return errors.New("server is required")
	}
	if req.Port <= 0 {
		return errors.New("port must be > 0")
	}
	req.Protocol = strings.ToLower(strings.TrimSpace(req.Protocol))
	if req.Protocol == "" {
		req.Protocol = "tcp"
	}
	if req.Protocol != "tcp" && req.Protocol != "udp" {
		return errors.New("protocol must be tcp or udp")
	}
	if req.DurationSec <= 0 {
		req.DurationSec = 60
	}
	if req.Parallel <= 0 {
		req.Parallel = 1
	}
	req.Bandwidth = strings.TrimSpace(req.Bandwidth)
	if req.Protocol == "udp" && req.Bandwidth == "" {
		req.Bandwidth = "100M"
	}
	return nil
}

func validateBusinessStart(req *BusinessStartRequest) error {
	return validateBusinessRuntimeFields(req)
}

func validateWireGuardClientsBusinessStart(req *BusinessStartRequest) error {
	return validateBusinessRuntimeFields(req)
}

func validateBusinessRuntimeFields(req *BusinessStartRequest) error {
	req.RunMode = strings.ToLower(strings.TrimSpace(req.RunMode))
	if req.RunMode != "" && req.RunMode != "validation" && req.RunMode != "load" {
		return errors.New("run_mode must be validation or load")
	}
	req.ConnectionMode = strings.ToLower(strings.TrimSpace(req.ConnectionMode))
	if req.ConnectionMode == "" {
		req.ConnectionMode = "request"
	}
	if req.ConnectionMode != "request" && req.ConnectionMode != "hold_open" {
		return errors.New("connection_mode must be request or hold_open")
	}
	req.Duration = normalizeDurationText(req.Duration, "60s")
	if _, err := time.ParseDuration(req.Duration); err != nil {
		return fmt.Errorf("duration invalid: %w", err)
	}
	if req.Concurrency <= 0 {
		return errors.New("concurrency must be > 0")
	}
	req.Timeout = normalizeDurationText(req.Timeout, "10s")
	if _, err := time.ParseDuration(req.Timeout); err != nil {
		return fmt.Errorf("timeout invalid: %w", err)
	}
	if req.RPS < 0 {
		return errors.New("rps must be >= 0")
	}
	if req.FailureSampleLimit <= 0 {
		req.FailureSampleLimit = 50
	}
	if req.PullIntervalSec <= 0 && req.RunMode != "load" {
		req.PullIntervalSec = 5
	}
	if strings.TrimSpace(req.ScenarioContent) == "" && strings.TrimSpace(req.ScenarioPath) == "" {
		return errors.New("scenario_content or scenario_path is required")
	}
	return nil
}

func validateWGLoadStart(req *WGLoadStartRequest) error {
	req.URL = strings.TrimSpace(req.URL)
	if req.URL == "" {
		return errors.New("url is required")
	}
	if _, err := url.ParseRequestURI(req.URL); err != nil {
		return fmt.Errorf("url invalid: %w", err)
	}
	req.Method = strings.ToUpper(strings.TrimSpace(req.Method))
	if req.Method == "" {
		req.Method = http.MethodGet
	}
	switch req.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete:
	default:
		return errors.New("method must be GET, POST, PUT or DELETE")
	}
	req.Duration = strings.TrimSpace(req.Duration)
	if req.Duration == "" {
		req.Duration = "60s"
	}
	if _, err := time.ParseDuration(req.Duration); err != nil {
		return fmt.Errorf("duration invalid: %w", err)
	}
	if req.Concurrency <= 0 {
		req.Concurrency = 1
	}
	req.Timeout = strings.TrimSpace(req.Timeout)
	if req.Timeout == "" {
		req.Timeout = "10s"
	}
	if _, err := time.ParseDuration(req.Timeout); err != nil {
		return fmt.Errorf("timeout invalid: %w", err)
	}
	if req.Headers == nil {
		req.Headers = map[string]string{}
	}
	return nil
}

func materializeJobInput(jobDir, name, fallback, content, sourcePath string) (string, error) {
	content = strings.TrimSpace(content)
	if content != "" {
		path := filepath.Join(jobDir, cleanName(name, fallback))
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			return "", err
		}
		return path, nil
	}
	sourcePath = strings.TrimSpace(sourcePath)
	if sourcePath == "" {
		return "", errors.New("empty input")
	}
	b, err := os.ReadFile(sourcePath)
	if err != nil {
		return "", err
	}
	if len(bytes.TrimSpace(b)) == 0 {
		return "", errors.New("input file is empty")
	}
	path := filepath.Join(jobDir, cleanName(name, filepath.Base(sourcePath)))
	if err := os.WriteFile(path, b, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

func cleanName(name, fallback string) string {
	n := strings.TrimSpace(filepath.Base(name))
	if n == "" || n == "." || n == string(filepath.Separator) {
		return fallback
	}
	return n
}

func buildCommandLine(bin string, args []string) string {
	var b bytes.Buffer
	b.WriteString(quote(bin))
	for _, a := range args {
		b.WriteByte(' ')
		b.WriteString(quote(a))
	}
	return b.String()
}

func quote(s string) string {
	if s == "" {
		return `""`
	}
	if strings.ContainsAny(s, " \t\"") {
		return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"`
	}
	return s
}

func decodeJSON(r io.Reader, out any) error {
	dec := json.NewDecoder(r)
	return dec.Decode(out)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	applyCORS(w)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func applyCORS(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Agent-Token,Access-Control-Request-Private-Network")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	w.Header().Set("Access-Control-Max-Age", "600")
}

func handleOptions(w http.ResponseWriter, r *http.Request) bool {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}
