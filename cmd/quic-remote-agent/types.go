package main

import (
	"os"
	"os/exec"
	"quic-loader/internal/loadplan"
	"quic-loader/internal/workload"
	"sync"
	"time"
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

var processStartedAt = time.Now()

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
