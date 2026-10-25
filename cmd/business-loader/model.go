package main

import (
	"time"

	"quic-loader/internal/loadplan"
	"quic-loader/internal/vuscheduler"
)

type BusinessConfig struct {
	ScenarioFile       string         `json:"scenario_file"`
	ContextFile        string         `json:"context_file"`
	OutputDir          string         `json:"output_dir"`
	Duration           time.Duration  `json:"-"`
	DurationText       string         `json:"duration"`
	Iterations         int            `json:"iterations"`
	Concurrency        int            `json:"concurrency"`
	RPS                float64        `json:"rps"`
	Timeout            time.Duration  `json:"-"`
	TimeoutText        string         `json:"timeout"`
	InsecureTLS        bool           `json:"insecure_tls"`
	KeepAlive          bool           `json:"keep_alive"`
	ConnectionMode     string         `json:"connection_mode,omitempty"`
	FailureSampleLimit int            `json:"failure_sample_limit"`
	WGInterface        string         `json:"wireguard_interface"`
	CollectIntervalSec int            `json:"collect_interval_sec"`
	DebugInterfaceID   string         `json:"debug_interface_id"`
	DebugScenarioID    string         `json:"debug_scenario_id"`
	LoadPlan           *loadplan.Plan `json:"load_plan,omitempty"`
	LoadPlanFile       string         `json:"-"`
}

type BusinessScenarioFile struct {
	Interfaces []BusinessInterface `json:"interfaces"`
	Scenarios  []BusinessScenario  `json:"scenarios"`
}

type BusinessInterface struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Kind        string            `json:"kind"`
	Method      string            `json:"method"`
	URL         string            `json:"url"`
	Headers     map[string]string `json:"headers"`
	Cookies     map[string]string `json:"cookies"`
	Body        string            `json:"body"`
	ContentType string            `json:"content_type,omitempty"`
	TimeoutSec  int               `json:"timeout_sec"`
	Validation  ValidationConfig  `json:"validation"`
	Extractors  []Extractor       `json:"extractors"`
	Download    DownloadConfig    `json:"download"`
	Upload      UploadConfig      `json:"upload"`
}

type ValidationConfig struct {
	StatusCodes []int             `json:"status_codes"`
	JSONEquals  map[string]string `json:"json_equals"`
	Contains    []string          `json:"contains"`
}

type Extractor struct {
	Name string `json:"name"`
	From string `json:"from"`
	Path string `json:"path"`
}

type DownloadConfig struct {
	SaveBody bool `json:"save_body"`
}

type UploadConfig struct {
	FieldName string `json:"field_name"`
	FilePath  string `json:"file_path"`
	FileName  string `json:"file_name"`
}

type BusinessScenario struct {
	ID       string                 `json:"id"`
	Name     string                 `json:"name"`
	Mode     string                 `json:"mode"`
	Weight   int                    `json:"weight"`
	Steps    []BusinessScenarioStep `json:"steps"`
	Flow     map[string]any         `json:"flow,omitempty"`
	ThinkMs  int                    `json:"think_ms"`
	Disabled bool                   `json:"disabled"`
}

type BusinessScenarioStep struct {
	InterfaceID string `json:"interface_id"`
	Weight      int    `json:"weight"`
	ThinkMs     int    `json:"think_ms"`
	Enabled     *bool  `json:"enabled,omitempty"`
}

type UserContext struct {
	User     string            `json:"user"`
	CSV      map[string]string `json:"csv"`
	Control  map[string]string `json:"control"`
	Business map[string]string `json:"business"`
}

type BusinessMetric struct {
	At          time.Time     `json:"at"`
	User        string        `json:"user"`
	ScenarioID  string        `json:"scenario_id"`
	Scenario    string        `json:"scenario"`
	InterfaceID string        `json:"interface_id"`
	Interface   string        `json:"interface"`
	Kind        string        `json:"kind"`
	Success     bool          `json:"success"`
	StatusCode  int           `json:"status_code"`
	LatencyMs   int64         `json:"latency_ms"`
	BytesSent   int64         `json:"bytes_sent"`
	BytesRecv   int64         `json:"bytes_recv"`
	ErrorType   string        `json:"error_type,omitempty"`
	ErrorMsg    string        `json:"error_msg,omitempty"`
	Duration    time.Duration `json:"-"`
}

type CapacityMetrics struct {
	MaxVirtualUsers              int     `json:"max_virtual_users"`
	MaxControlUsers              int     `json:"max_control_users"`
	MaxBusinessUsers             int     `json:"max_business_users"`
	MaxLoggedInContextUsers      int     `json:"max_logged_in_context_users"`
	MaxControlQUICSessions       int     `json:"max_control_quic_sessions"`
	MaxBusinessTCPTLSConnections int     `json:"max_business_tcp_tls_connections"`
	NewQUICSessionsPerSec        float64 `json:"new_quic_sessions_per_sec"`
	NewBusinessConnectionsPerSec float64 `json:"new_business_connections_per_sec"`
	BusinessUploadMbps           float64 `json:"business_upload_mbps"`
	BusinessDownloadMbps         float64 `json:"business_download_mbps"`
	WireGuardTXMbps              float64 `json:"wireguard_tx_mbps"`
	WireGuardRXMbps              float64 `json:"wireguard_rx_mbps"`
}

type BusinessRunResult struct {
	// Metrics is retained for small synthetic tests and callers that construct a
	// result directly. Production runs populate metricState instead of retaining
	// every raw request in memory.
	Metrics         []BusinessMetric
	metricState     *businessMetricAccumulator
	timelineErr     error
	Capacity        BusinessCapacitySummary
	WGStart         WGInterfaceStats
	WGEnd           WGInterfaceStats
	WGStatsError    string
	FailureSample   []BusinessFailureSample
	RuntimeTimeline []vuscheduler.Snapshot
}

type BusinessSummary struct {
	Kind                     string                         `json:"kind"`
	RunStartedAt             time.Time                      `json:"run_started_at"`
	RunEndedAt               time.Time                      `json:"run_ended_at"`
	ElapsedSec               float64                        `json:"elapsed_sec"`
	TotalRequests            int                            `json:"total_requests"`
	SuccessfulCount          int                            `json:"successful_count"`
	FailedCount              int                            `json:"failed_count"`
	SuccessRate              float64                        `json:"success_rate"`
	BusinessRPS              float64                        `json:"business_rps"`
	BusinessUploadMbps       float64                        `json:"business_upload_mbps"`
	BusinessDownloadMbps     float64                        `json:"business_download_mbps"`
	WireGuardTXMbps          float64                        `json:"wireguard_tx_mbps"`
	WireGuardRXMbps          float64                        `json:"wireguard_rx_mbps"`
	WireGuardStatsError      string                         `json:"wireguard_stats_error,omitempty"`
	Capacity                 BusinessCapacitySummary        `json:"capacity"`
	Scenarios                map[string]BusinessMetricGroup `json:"business_scenarios"`
	Interfaces               map[string]BusinessMetricGroup `json:"business_interfaces"`
	ErrorCounter             map[string]int                 `json:"error_counter"`
	FailureSamples           []BusinessFailureSample        `json:"failure_samples,omitempty"`
	LoadModel                string                         `json:"load_model,omitempty"`
	PlannedDurationSec       int                            `json:"planned_duration_sec,omitempty"`
	RuntimeTimeline          []vuscheduler.Snapshot         `json:"runtime_timeline,omitempty"`
	LatencySuccess           LatencyStats                   `json:"latency_success"`
	LatencyAllTimed          LatencyStats                   `json:"latency_all_timed"`
	LatencyHistogramSuccess  LatencyHistogram               `json:"latency_histogram_success"`
	LatencyHistogramAllTimed LatencyHistogram               `json:"latency_histogram_all_timed"`
}

type BusinessCapacitySummary struct {
	MaxVirtualUsers                     int64                      `json:"max_virtual_users"`
	MaxBusinessUsers                    int64                      `json:"max_business_users"`
	MaxBusinessTCPTLSConnections        int64                      `json:"max_business_tcp_tls_connections"`
	HoldOpenConnectionWindows           []HoldOpenConnectionWindow `json:"hold_open_connection_windows,omitempty"`
	NewBusinessConnections              int64                      `json:"new_business_connections"`
	NewBusinessConnectionsPerSec        float64                    `json:"new_business_connections_per_sec"`
	NewBusinessConnectionsPerSecAvg     float64                    `json:"new_business_connections_per_sec_avg"`
	NewBusinessConnectionsPerSecPeak    float64                    `json:"new_business_connections_per_sec_peak"`
	NewBusinessConnectionsPerSecBuckets map[string]int64           `json:"new_business_connections_per_sec_buckets,omitempty"`
	ConnectionMode                      string                     `json:"connection_mode,omitempty"`
	ConnectionPeakBasis                 string                     `json:"connection_peak_basis,omitempty"`
	ConnectionRateBasis                 string                     `json:"connection_rate_basis,omitempty"`
	// ConnectionRateSource states which statistic NewBusinessConnectionsPerSec
	// actually holds. Without it a consumer cannot tell a steady one-second
	// median from a cumulative average, and 27's fixed-window run reported
	// 9727.8/s while only holding 4886 connections.
	ConnectionRateSource                string                     `json:"connection_rate_source,omitempty"`
}

// HoldOpenConnectionWindow is the interval during which a namespace held the
// stated number of successfully established TCP/TLS connections at once.
// Parent jobs use overlapping windows, rather than local peaks, to calculate
// a truthful cross-namespace connection peak.
type HoldOpenConnectionWindow struct {
	StartedAtUnixMS int64 `json:"started_at_unix_ms"`
	EndedAtUnixMS   int64 `json:"ended_at_unix_ms"`
	Connections     int64 `json:"connections"`
}

type LatencyStats struct {
	Basis   string `json:"basis"`
	Samples int    `json:"samples"`
	AvgMs   int64  `json:"avg_ms"`
	P50Ms   int64  `json:"p50_ms"`
	P90Ms   int64  `json:"p90_ms"`
	P95Ms   int64  `json:"p95_ms"`
	P99Ms   int64  `json:"p99_ms"`
	MaxMs   int64  `json:"max_ms"`
}

type LatencyHistogram struct {
	Unit          string          `json:"unit"`
	Buckets       []LatencyBucket `json:"buckets"`
	OverflowCount int             `json:"overflow_count"`
}

type LatencyBucket struct {
	LE    int `json:"le"`
	Count int `json:"count"`
}

type BusinessMetricGroup struct {
	Count                    int              `json:"count"`
	Success                  int              `json:"success"`
	Fail                     int              `json:"fail"`
	RPS                      float64          `json:"rps"`
	P50Ms                    int64            `json:"p50_ms"`
	AvgMs                    int64            `json:"avg_ms"`
	P95Ms                    int64            `json:"p95_ms"`
	P99Ms                    int64            `json:"p99_ms"`
	SentBytes                int64            `json:"sent_bytes"`
	ReceivedBytes            int64            `json:"received_bytes"`
	UploadMbps               float64          `json:"upload_mbps"`
	DownloadMbps             float64          `json:"download_mbps"`
	LatencySuccess           LatencyStats     `json:"latency_success"`
	LatencyAllTimed          LatencyStats     `json:"latency_all_timed"`
	LatencyHistogramSuccess  LatencyHistogram `json:"latency_histogram_success"`
	LatencyHistogramAllTimed LatencyHistogram `json:"latency_histogram_all_timed"`
}

type BusinessFailureSample struct {
	At          time.Time `json:"at"`
	User        string    `json:"user"`
	Scenario    string    `json:"scenario"`
	Interface   string    `json:"interface"`
	StatusCode  int       `json:"status_code"`
	ErrorType   string    `json:"error_type"`
	ErrorMsg    string    `json:"error_msg"`
	Request     string    `json:"request,omitempty"`
	Response    string    `json:"response,omitempty"`
	MissingVars []string  `json:"missing_vars,omitempty"`
}

type BusinessDebugStep struct {
	ScenarioID  string            `json:"scenario_id"`
	Scenario    string            `json:"scenario"`
	InterfaceID string            `json:"interface_id"`
	Interface   string            `json:"interface"`
	Method      string            `json:"method"`
	URL         string            `json:"url"`
	Success     bool              `json:"success"`
	StatusCode  int               `json:"status_code"`
	LatencyMs   int64             `json:"latency_ms"`
	ErrorType   string            `json:"error_type,omitempty"`
	ErrorMsg    string            `json:"error_msg,omitempty"`
	MissingVars []string          `json:"missing_vars,omitempty"`
	Request     string            `json:"request"`
	Response    string            `json:"response"`
	Extracted   map[string]string `json:"extracted,omitempty"`
}

type BusinessDebugSummary struct {
	Kind              string              `json:"kind"`
	User              string              `json:"user"`
	DebugScenarioID   string              `json:"debug_scenario_id"`
	DebugInterfaceID  string              `json:"debug_interface_id"`
	StartedAt         time.Time           `json:"started_at"`
	EndedAt           time.Time           `json:"ended_at"`
	Success           bool                `json:"success"`
	Steps             []BusinessDebugStep `json:"steps"`
	Context           UserContext         `json:"context"`
	FinalBusinessVars map[string]string   `json:"final_business_vars,omitempty"`
}
