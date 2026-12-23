package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/csv"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go/http3"

	"quic-loader/internal/clientruntime"
	"quic-loader/internal/flow"
	"quic-loader/internal/loadplan"
)

type Mode string

const (
	ModeReuseConnection Mode = "reuse_connection"
	ModeNewConnection   Mode = "new_connection"

	// Context generation is a prerequisite for the client-pool workflow. Retry
	// transient transport and server failures so a short control-plane stall does
	// not discard an otherwise usable user context.
	userContextRequestAttempts = 5
	userContextRetryDelay      = 250 * time.Millisecond

	// exitCodeAcceptanceFailed is returned when the run finished (or was
	// rejected) without meeting its acceptance contract: identity pool
	// rejected the requested concurrency, or the target concurrency was never
	// reached. summary.json is still written so the report stays inspectable.
	exitCodeAcceptanceFailed = 3
)

type Scenario string

const (
	ScenarioFull      Scenario = "full"
	ScenarioAuthChain Scenario = "auth_chain"
)

type Config struct {
	Host                   string
	Port                   int
	PublicKey              string
	WireGuardKeyStrategy   WireGuardKeyStrategy
	WireGuardPeerPublicKey string
	WireGuardEndpoint      string
	Username               string

	CSVPath string

	Duration    time.Duration
	Iterations  int
	Concurrency int
	Timeout     time.Duration
	Mode        Mode
	Scenario    Scenario
	Insecure    bool

	Precheck                 bool
	PrecheckTarget           int
	PrecheckConcurrency      int
	AccessPolicyRPS          int
	GlobalRPS                int
	LoginRPS                 int
	LogoutRPS                int
	RefreshRPS               int
	TransientRetryAttempts   int
	TransientRetryBackoff    time.Duration
	ClientGuardMaxHeapMB     int
	ClientGuardMaxGoroutines int
	// IdentityCloneLimit permits each physical CSV account to back multiple
	// independent logical test identities (different devId/devFp/session).
	IdentityCloneLimit int
	// PerWorkerTransport isolates each active worker onto its own HTTP/3
	// transport so one degraded QUIC session cannot couple many concurrent users.
	PerWorkerTransport bool

	ScenarioFile   string
	CustomSteps    []scenarioStep
	NamedScenarios map[string][]scenarioStep
	NamedFlows     map[string]map[string]any
	ScenarioRef    string
	Phases         []LoadPhase
	LoadPlan       *loadplan.Plan

	OutputDir string

	LiveSummaryInterval time.Duration
	UserContextOutput   string

	// FailureSampleLimit caps how many failure samples are written to summary,
	// per step (see clientruntime.Aggregator). A single flaky step used to eat
	// the whole budget, leaving the step that actually failed 100% without any
	// request/response evidence to inspect.
	FailureSampleLimit int

	// CLIOverrides records execution knobs pinned by the command line so
	// mergeScenarioFile can keep them authoritative over the scenario file.
	CLIOverrides map[string]bool
}

// cliOverridesOf snapshots which execution parameters were explicitly set.
// Only parameters the Agent actually passes are considered, because the Agent
// is the component that owns per-Agent concurrency/duration accounting.
func cliOverridesOf(cfg Config) map[string]bool {
	overrides := map[string]bool{}
	set := flag.CommandLine
	visit := func(name string) bool {
		f := set.Lookup(name)
		if f == nil {
			return false
		}
		seen := false
		set.Visit(func(v *flag.Flag) {
			if v.Name == name {
				seen = true
			}
		})
		return seen
	}
	for _, name := range []string{"concurrency", "duration", "timeout", "iterations", "mode", "precheck", "precheck-target", "precheck-concurrency", "access-policy-rps", "global-rps", "login-rps", "logout-rps", "refresh-rps", "transient-retry-attempts", "transient-retry-backoff", "client-guard-max-heap-mb", "client-guard-max-goroutines", "identity-clone-limit"} {
		if visit(name) {
			overrides[name] = true
		}
	}
	_ = cfg
	return overrides
}

type LoadPhase struct {
	Name            string
	Duration        time.Duration
	Concurrency     int
	AccessPolicyRPS int
	ScenarioRef     string
}

type ScenarioFileConfig struct {
	Host                     string            `json:"host"`
	Port                     int               `json:"port"`
	PublicKey                string            `json:"publicKey"`
	WireGuardKeyStrategy     string            `json:"wireguardKeyStrategy"`
	WireGuardPeerPublicKey   string            `json:"wireguardPeerPublicKey"`
	WireGuardEndpoint        string            `json:"wireguardEndpoint"`
	CSVPath                  string            `json:"csv"`
	Username                 string            `json:"username"`
	Duration                 string            `json:"duration"`
	Iterations               int               `json:"iterations"`
	Concurrency              int               `json:"concurrency"`
	Timeout                  string            `json:"timeout"`
	Mode                     string            `json:"mode"`
	Scenario                 string            `json:"scenario"`
	Insecure                 *bool             `json:"insecure"`
	Precheck                 *bool             `json:"precheck"`
	PrecheckTarget           int               `json:"precheckTarget"`
	PrecheckConcurrency      int               `json:"precheckConcurrency"`
	AccessPolicyRPS          int               `json:"accessPolicyRps"`
	GlobalRPS                int               `json:"globalRps"`
	LoginRPS                 int               `json:"loginRps"`
	LogoutRPS                int               `json:"logoutRps"`
	RefreshRPS               int               `json:"refreshRps"`
	TransientRetryAttempts   int               `json:"transientRetryAttempts"`
	TransientRetryBackoff    string            `json:"transientRetryBackoff"`
	ClientGuardMaxHeapMB     int               `json:"clientGuardMaxHeapMb"`
	ClientGuardMaxGoroutines int               `json:"clientGuardMaxGoroutines"`
	IdentityCloneLimit       int               `json:"identityCloneLimit"`
	PerWorkerTransport       *bool             `json:"perWorkerTransport,omitempty"`
	OutputDir                string            `json:"output"`
	ScenarioRef              string            `json:"scenarioRef"`
	Phases                   []ScenarioPhase   `json:"phases"`
	Steps                    []ScenarioStepDef `json:"steps"`
	Interfaces               []ScenarioStepDef `json:"interfaces"`
	Scenarios                []ScenarioDef     `json:"scenarios"`
	LoadPlan                 *loadplan.Plan    `json:"loadPlan"`
}

type ScenarioPhase struct {
	Name            string `json:"name"`
	Duration        string `json:"duration"`
	Concurrency     int    `json:"concurrency"`
	AccessPolicyRPS int    `json:"accessPolicyRps"`
	ScenarioRef     string `json:"scenarioRef"`
}

type ScenarioDef struct {
	Name  string         `json:"name"`
	Steps []any          `json:"steps"`
	Flow  map[string]any `json:"flow,omitempty"`
}

type scenarioStepBinding struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type ScenarioStepDef struct {
	Name                string            `json:"name"`
	Builtin             string            `json:"builtin"`
	Method              string            `json:"method"`
	Path                string            `json:"path"`
	Body                any               `json:"body"`
	RateLimited         bool              `json:"rateLimited"`
	Headers             map[string]string `json:"headers"`
	SuccessCodes        []string          `json:"successCodes"`
	Extract             map[string]string `json:"extract"`
	ContinueOnFailure   bool              `json:"continueOnFailure"`
	SkipBusinessCodeChk bool              `json:"skipBusinessCodeCheck"`
}

type User struct {
	Username        string
	IPPrivate       string
	NginxIP         string
	AcePort         string
	IPPublic        string
	AgentVersion    string
	DevID           string
	OSVersion       string
	OSName          string
	OS              string
	DevType         string
	DevName         string
	Brand           string
	IsRoot          string
	Mac             string
	AuthType        string
	IsSecondAuthRaw string
	Code            string
	CPUArchitecture string
	BrandName       string
	BrandModel      string
	OSTypeDetails   string
	Token           string
	PreTicket       string
	CSV             map[string]string
}

func (u User) IsSecondAuth() bool {
	v := strings.TrimSpace(strings.ToLower(u.IsSecondAuthRaw))
	return v == "1" || v == "true" || v == "yes"
}

func (u User) IsSecondAuthValue() any {
	v := strings.TrimSpace(u.IsSecondAuthRaw)
	if i, err := strconv.Atoi(v); err == nil {
		return i
	}
	lv := strings.ToLower(v)
	if lv == "true" || lv == "false" {
		return lv == "true"
	}
	return u.IsSecondAuth()
}

type StepMetric struct {
	Phase      string        `json:"phase,omitempty"`
	Step       string        `json:"step"`
	User       string        `json:"user,omitempty"`
	Success    bool          `json:"success"`
	LatencyMs  int64         `json:"latency_ms"`
	StatusCode int           `json:"status_code"`
	ErrorType  string        `json:"error_type,omitempty"`
	ErrorMsg   string        `json:"error_msg,omitempty"`
	Request    string        `json:"request,omitempty"`
	Response   string        `json:"response,omitempty"`
	At         time.Time     `json:"at"`
	Duration   time.Duration `json:"-"`
}

// stepFailureError marks a step failure that has already produced its own
// StepMetric. The flow executor still stops on it, but runScenarioWithFlow
// skips the flow-level "flow_execute" report for these errors: the step sample
// already carries user/request/response evidence, and reporting the propagated
// error again would double-count the same failure.
type stepFailureError struct {
	Step string
	Err  error
}

func (e *stepFailureError) Error() string {
	if e == nil {
		return ""
	}
	detail := ""
	if e.Err != nil {
		detail = e.Err.Error()
	}
	if e.Step == "" {
		return detail
	}
	if detail == "" {
		return fmt.Sprintf("step %s failed", e.Step)
	}
	return fmt.Sprintf("step %s failed: %s", e.Step, detail)
}

func (e *stepFailureError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

func isStepFailure(err error) bool {
	var stepErr *stepFailureError
	return errors.As(err, &stepErr)
}

type FailureSample struct {
	At         time.Time `json:"at"`
	User       string    `json:"user,omitempty"`
	Step       string    `json:"step"`
	StatusCode int       `json:"status_code"`
	ErrorType  string    `json:"error_type"`
	ErrorMsg   string    `json:"error_msg"`
	Request    string    `json:"request,omitempty"`
	Response   string    `json:"response,omitempty"`
}

type UserContextRecord struct {
	User      string            `json:"user"`
	CSV       map[string]string `json:"csv"`
	Control   map[string]string `json:"control"`
	WireGuard map[string]string `json:"wireguard,omitempty"`
	Business  map[string]string `json:"business"`
}

type userContextWriter struct {
	mu  sync.Mutex
	f   *os.File
	enc *json.Encoder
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

type Summary struct {
	Config                   ConfigView                `json:"config"`
	RunStartedAt             time.Time                 `json:"run_started_at"`
	RunEndedAt               time.Time                 `json:"run_ended_at"`
	ElapsedSec               float64                   `json:"elapsed_sec"`
	TotalSteps               int                       `json:"total_steps"`
	SuccessfulSteps          int                       `json:"successful_steps"`
	FailedSteps              int                       `json:"failed_steps"`
	SuccessRate              float64                   `json:"success_rate"`
	OverallRPS               float64                   `json:"overall_rps"`
	OverallP50Ms             int64                     `json:"overall_p50_ms"`
	OverallAvgMs             int64                     `json:"overall_avg_ms"`
	OverallP95Ms             int64                     `json:"overall_p95_ms"`
	OverallP99Ms             int64                     `json:"overall_p99_ms"`
	Steps                    map[string]StepAgg        `json:"steps"`
	LoadStages               []LoadStageSummary        `json:"load_stages,omitempty"`
	ErrorTypeCounter         map[string]int            `json:"error_type_counter"`
	PerStepErrors            map[string]map[string]int `json:"per_step_errors"`
	ErrorMsgCounter          map[string]int            `json:"error_msg_counter,omitempty"`
	PerStepErrorMsgs         map[string]map[string]int `json:"per_step_error_msgs,omitempty"`
	FailureSamples           []FailureSample           `json:"failure_samples,omitempty"`
	LatencySuccess           LatencyStats              `json:"latency_success"`
	LatencyAllTimed          LatencyStats              `json:"latency_all_timed"`
	LatencyHistogramSuccess  LatencyHistogram          `json:"latency_histogram_success"`
	LatencyHistogramAllTimed LatencyHistogram          `json:"latency_histogram_all_timed"`
	TargetDurationSec        int                       `json:"target_duration_sec"`
	ConfiguredConcurrency    int                       `json:"configured_concurrency"`
	ActualPeakConcurrency    int                       `json:"actual_peak_concurrency"`
	TargetConcurrencyReached bool                      `json:"target_concurrency_reached"`
	// FailureReason is non-empty when the run could not honour its acceptance
	// contract (for example the identity pool rejected the requested
	// concurrency). The loader still writes summary.json, then exits with a
	// non-zero code so the job is reported as failed rather than done.
	FailureReason        string              `json:"failure_reason,omitempty"`
	ConnectionStats      ConnectionStats     `json:"connection_stats"`
	IdentityPool         IdentityPoolStats   `json:"identity_pool"`
	RateLimits           RateLimitStats      `json:"rate_limits"`
	SessionRecoveryCount int64               `json:"session_recovery_count"`
	ClientResources      ClientResourceStats `json:"client_resources"`
}

type LoadStageSummary struct {
	Name                     string           `json:"name"`
	DurationSec              int              `json:"duration_sec"`
	Concurrency              int              `json:"concurrency"`
	ScenarioRef              string           `json:"scenario_ref,omitempty"`
	TotalSteps               int              `json:"total_steps"`
	Success                  int              `json:"success"`
	Fail                     int              `json:"fail"`
	SuccessRate              float64          `json:"success_rate"`
	RPS                      float64          `json:"rps"`
	AvgMs                    int64            `json:"avg_ms"`
	P95Ms                    int64            `json:"p95_ms"`
	P99Ms                    int64            `json:"p99_ms"`
	LatencySuccess           LatencyStats     `json:"latency_success"`
	LatencyAllTimed          LatencyStats     `json:"latency_all_timed"`
	LatencyHistogramSuccess  LatencyHistogram `json:"latency_histogram_success"`
	LatencyHistogramAllTimed LatencyHistogram `json:"latency_histogram_all_timed"`
}

type ConfigView struct {
	Host                     string   `json:"host"`
	Port                     int      `json:"port"`
	PublicKey                string   `json:"public_key"`
	WireGuardKeyStrategy     string   `json:"wireguard_key_strategy"`
	WireGuardPeerPublicKey   string   `json:"wireguard_peer_public_key"`
	WireGuardEndpoint        string   `json:"wireguard_endpoint"`
	CSVPath                  string   `json:"csv_path"`
	DurationSec              int      `json:"duration_sec"`
	Iterations               int      `json:"iterations"`
	Concurrency              int      `json:"concurrency"`
	TimeoutMs                int64    `json:"timeout_ms"`
	Mode                     Mode     `json:"mode"`
	Scenario                 Scenario `json:"scenario"`
	InsecureTLS              bool     `json:"insecure_tls"`
	AccessPolicyRPS          int      `json:"access_policy_rps"`
	GlobalRPS                int      `json:"global_rps"`
	LoginRPS                 int      `json:"login_rps"`
	LogoutRPS                int      `json:"logout_rps"`
	RefreshRPS               int      `json:"refresh_rps"`
	IdentityCloneLimit       int      `json:"identity_clone_limit"`
	TransientRetryAttempts   int      `json:"transient_retry_attempts"`
	TransientRetryBackoffMs  int64    `json:"transient_retry_backoff_ms"`
	ClientGuardMaxHeapMB     int      `json:"client_guard_max_heap_mb"`
	ClientGuardMaxGoroutines int      `json:"client_guard_max_goroutines"`
	PerWorkerTransport       bool     `json:"per_worker_transport"`
	ScenarioFile             string   `json:"scenario_file,omitempty"`
	StepCount                int      `json:"step_count"`
	PhaseCount               int      `json:"phase_count"`
	TargetDurationSec        int      `json:"target_duration_sec"`
}

type StepAgg struct {
	Count                    int              `json:"count"`
	Success                  int              `json:"success"`
	Fail                     int              `json:"fail"`
	RPS                      float64          `json:"rps"`
	SuccessRate              float64          `json:"success_rate"`
	P50Ms                    int64            `json:"p50_ms"`
	AvgMs                    int64            `json:"avg_ms"`
	P95Ms                    int64            `json:"p95_ms"`
	P99Ms                    int64            `json:"p99_ms"`
	LatencySuccess           LatencyStats     `json:"latency_success"`
	LatencyAllTimed          LatencyStats     `json:"latency_all_timed"`
	LatencyHistogramSuccess  LatencyHistogram `json:"latency_histogram_success"`
	LatencyHistogramAllTimed LatencyHistogram `json:"latency_histogram_all_timed"`
}

type APIResponse struct {
	Code    any    `json:"code"`
	Message string `json:"message"`
	Msg     string `json:"msg"`
	Data    any    `json:"data"`
}

func main() {
	cfg := parseFlags()
	if err := validateConfig(cfg); err != nil {
		fmt.Fprintf(os.Stderr, "invalid config: %v\n", err)
		os.Exit(2)
	}

	resetConnectionStats()
	resetSessionRecoveryStats()
	users, err := loadUsers(cfg.CSVPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load csv failed: %v\n", err)
		os.Exit(2)
	}
	if len(users) == 0 {
		fmt.Fprintln(os.Stderr, "no users loaded from csv")
		os.Exit(2)
	}
	if cfg.Precheck {
		filtered, err := precheckUsers(cfg, users)
		if err != nil {
			fmt.Fprintf(os.Stderr, "precheck failed: %v\n", err)
			os.Exit(2)
		}
		if len(filtered) == 0 {
			fmt.Fprintln(os.Stderr, "precheck found no valid users")
			os.Exit(2)
		}
		fmt.Printf("precheck: %d/%d users valid\n", len(filtered), len(users))
		users = filtered
		// A fixed-iteration (client pool) run needs one distinct account per
		// iteration. precheck-target used to cap the valid list at a default of
		// 500 while -iterations stayed at the requested client count, so the
		// iteration loop wrapped around the shorter list and re-emitted an
		// identity already in the pool. The Agent then rejected the pool with
		// "duplicates private_key". Degrade to the accounts we actually have and
		// say so loudly instead of producing a pool that cannot be built.
		if cfg.Iterations > 0 && len(users) < cfg.Iterations && cfg.IdentityCloneLimit <= 1 {
			fmt.Fprintf(os.Stderr, "[WARN] requested %d clients but only %d distinct valid users are available; reducing iterations to %d\n", cfg.Iterations, len(users), len(users))
			cfg.Iterations = len(users)
		}
	}

	if err := os.MkdirAll(cfg.OutputDir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "create output dir failed: %v\n", err)
		os.Exit(2)
	}
	if cfg.UserContextOutput != "" && !filepath.IsAbs(cfg.UserContextOutput) {
		cfg.UserContextOutput = filepath.Join(cfg.OutputDir, cfg.UserContextOutput)
	}

	start := time.Now()
	resourceMonitor := startClientResourceMonitor(cfg.ClientGuardMaxHeapMB, cfg.ClientGuardMaxGoroutines)
	runResult := runLoad(cfg, users, start)
	resourceStats := resourceMonitor.Stop()
	end := time.Now()

	summary := buildSummaryFromSnapshot(cfg, start, end, runResult.metrics.snapshot())
	summary.ConnectionStats = snapshotConnectionStats()
	summary.IdentityPool = runResult.identityPool
	summary.RateLimits = runResult.rateLimitStats
	summary.SessionRecoveryCount = snapshotSessionRecoveryCount()
	summary.ClientResources = resourceStats
	summary.ActualPeakConcurrency = runResult.concurrency.peak
	summary.TargetConcurrencyReached = runResult.concurrency.reached
	summary.FailureReason = runResult.failure
	if runResult.concurrency.target > 0 {
		summary.ConfiguredConcurrency = runResult.concurrency.target
	}
	acceptanceFailed := runResult.failure != "" || (cfg.Concurrency > 0 && !summary.TargetConcurrencyReached)
	if runResult.failure != "" {
		fmt.Fprintf(os.Stderr, "[FAIL] %s\n", runResult.failure)
	} else if cfg.Concurrency > 0 && !summary.TargetConcurrencyReached {
		fmt.Fprintf(os.Stderr, "[FAIL] target concurrency not reached: configured=%d actual_peak=%d\n", summary.ConfiguredConcurrency, summary.ActualPeakConcurrency)
	}
	if err := writeOutputs(cfg.OutputDir, summary); err != nil {
		fmt.Fprintf(os.Stderr, "write outputs failed: %v\n", err)
		os.Exit(1)
	}
	if runResult.timelineErr != nil {
		fmt.Fprintf(os.Stderr, "write timeline failed: %v\n", runResult.timelineErr)
		os.Exit(1)
	}
	if acceptanceFailed {
		fmt.Fprintf(os.Stderr, "acceptance failed (exit %d); summary: %s\n", exitCodeAcceptanceFailed, filepath.Join(cfg.OutputDir, "summary.json"))
		os.Exit(exitCodeAcceptanceFailed)
	}

	fmt.Printf("done. summary: %s\n", filepath.Join(cfg.OutputDir, "summary.json"))
	fmt.Printf("done. timeline: %s\n", filepath.Join(cfg.OutputDir, "timeline.csv"))
}

func parseFlags() Config {
	host := flag.String("host", "10.64.68.95", "controller host")
	port := flag.Int("port", 60001, "controller port")
	publicKey := flag.String("public-key", "", "pubkey for accessPolicy request")
	wireGuardKeyStrategy := flag.String("wireguard-key-strategy", string(WireGuardKeyStrategyStatic), "wireguard key strategy: static, per_user, or per_worker")
	wireGuardPeerPublicKey := flag.String("wireguard-peer-public-key", defaultWireGuardPeerPublicKey, "fixed SDP server WireGuard public key")
	wireGuardEndpoint := flag.String("wireguard-endpoint", "", "WireGuard endpoint ip:port; defaults to controller host:60002")
	username := flag.String("username", "", "only run for specific username (optional)")

	csvPath := flag.String("csv", "sample-users-password.csv", "user csv path")
	duration := flag.Duration("duration", 5*time.Minute, "test duration")
	iterations := flag.Int("iterations", 0, "fixed iteration count; 0 means run by duration")
	concurrency := flag.Int("concurrency", 100, "number of virtual users")
	timeout := flag.Duration("timeout", 10*time.Second, "request timeout")
	mode := flag.String("mode", string(ModeReuseConnection), "reuse_connection or new_connection")
	scenario := flag.String("scenario", string(ScenarioFull), "full or auth_chain")
	insecure := flag.Bool("insecure", true, "skip tls verify")
	precheck := flag.Bool("precheck", true, "precheck users via authInfo before load test")
	precheckTarget := flag.Int("precheck-target", 500, "max valid users to collect in precheck")
	precheckConcurrency := flag.Int("precheck-concurrency", 20, "worker count for precheck")
	accessPolicyRPS := flag.Int("access-policy-rps", 0, "global max RPS for accessPolicy step, 0 means unlimited")
	globalRPS := flag.Int("global-rps", 0, "global max request RPS across all steps, 0 means unlimited")
	loginRPS := flag.Int("login-rps", 0, "max RPS for login step, 0 means unlimited")
	logoutRPS := flag.Int("logout-rps", 0, "max RPS for logout step, 0 means unlimited")
	refreshRPS := flag.Int("refresh-rps", 0, "max RPS for refreshToken step, 0 means unlimited")
	transientRetryAttempts := flag.Int("transient-retry-attempts", 0, "extra retries for transport-limited/5xx requests, 0 disables")
	transientRetryBackoff := flag.Duration("transient-retry-backoff", 250*time.Millisecond, "base backoff for transient retries")
	clientGuardMaxHeapMB := flag.Int("client-guard-max-heap-mb", 0, "record a client resource guard event when heap exceeds this MB (0 disables)")
	clientGuardMaxGoroutines := flag.Int("client-guard-max-goroutines", 0, "record a client resource guard event when goroutines exceed this count (0 disables)")
	identityCloneLimit := flag.Int("identity-clone-limit", 1, "maximum independent logical identities per physical account")
	perWorkerTransport := flag.Bool("per-worker-transport", false, "use one HTTP/3 transport per worker instead of a shared transport")
	scenarioFile := flag.String("scenario-file", "", "json scenario config path")
	output := flag.String("output", filepath.Join("results", "quic-loader-"+time.Now().Format("20060102-150405")), "output directory")
	liveSummaryInterval := flag.Duration("live-summary-interval", 0, "write live summary periodically, e.g. 5s; 0 disables")
	userContextOutput := flag.String("user-context-output", "", "optional JSONL output of successful user contexts for business traffic")
	failureSampleLimit := flag.Int("failure-sample-limit", 50, "max failure samples kept per step in summary")

	flag.Parse()

	cfg := Config{
		Host:                     *host,
		Port:                     *port,
		PublicKey:                *publicKey,
		WireGuardKeyStrategy:     normalizeWireGuardKeyStrategy(*wireGuardKeyStrategy),
		WireGuardPeerPublicKey:   strings.TrimSpace(*wireGuardPeerPublicKey),
		WireGuardEndpoint:        strings.TrimSpace(*wireGuardEndpoint),
		Username:                 *username,
		CSVPath:                  *csvPath,
		Duration:                 *duration,
		Iterations:               *iterations,
		Concurrency:              *concurrency,
		Timeout:                  *timeout,
		Mode:                     Mode(*mode),
		Scenario:                 Scenario(*scenario),
		Insecure:                 *insecure,
		Precheck:                 *precheck,
		PrecheckTarget:           *precheckTarget,
		PrecheckConcurrency:      *precheckConcurrency,
		AccessPolicyRPS:          *accessPolicyRPS,
		GlobalRPS:                *globalRPS,
		LoginRPS:                 *loginRPS,
		LogoutRPS:                *logoutRPS,
		RefreshRPS:               *refreshRPS,
		TransientRetryAttempts:   *transientRetryAttempts,
		TransientRetryBackoff:    *transientRetryBackoff,
		ClientGuardMaxHeapMB:     *clientGuardMaxHeapMB,
		ClientGuardMaxGoroutines: *clientGuardMaxGoroutines,
		IdentityCloneLimit:       *identityCloneLimit,
		PerWorkerTransport:       *perWorkerTransport,
		ScenarioFile:             strings.TrimSpace(*scenarioFile),
		OutputDir:                *output,
		LiveSummaryInterval:      *liveSummaryInterval,
		UserContextOutput:        strings.TrimSpace(*userContextOutput),
		FailureSampleLimit:       *failureSampleLimit,
	}
	if cfg.WireGuardPeerPublicKey == "" {
		cfg.WireGuardPeerPublicKey = defaultWireGuardPeerPublicKey
	}

	if cfg.ScenarioFile != "" {
		// Which execution knobs the caller pinned on the command line. The Agent
		// always passes them (it splits one global target across N Agents), so a
		// scenario file carrying the GUI's *global* concurrency must never win:
		// three Agents each running the global number triples the real load and
		// silently invalidates every capacity number.
		cfg.CLIOverrides = cliOverridesOf(cfg)
		merged, err := mergeScenarioFile(cfg, cfg.ScenarioFile)
		if err != nil {
			fmt.Fprintf(os.Stderr, "load scenario-file failed: %v\n", err)
			os.Exit(2)
		}
		cfg = merged
	}
	return cfg
}

func mergeScenarioFile(base Config, path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return base, err
	}
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})

	var sf ScenarioFileConfig
	if err := json.Unmarshal(data, &sf); err != nil {
		return base, err
	}

	cfg := base
	if strings.TrimSpace(sf.Host) != "" {
		cfg.Host = strings.TrimSpace(sf.Host)
	}
	if sf.Port > 0 {
		cfg.Port = sf.Port
	}
	if strings.TrimSpace(sf.PublicKey) != "" {
		cfg.PublicKey = strings.TrimSpace(sf.PublicKey)
	}
	if strings.TrimSpace(sf.WireGuardKeyStrategy) != "" {
		cfg.WireGuardKeyStrategy = normalizeWireGuardKeyStrategy(sf.WireGuardKeyStrategy)
	}
	if strings.TrimSpace(sf.WireGuardPeerPublicKey) != "" {
		cfg.WireGuardPeerPublicKey = strings.TrimSpace(sf.WireGuardPeerPublicKey)
	}
	if strings.TrimSpace(sf.WireGuardEndpoint) != "" {
		cfg.WireGuardEndpoint = strings.TrimSpace(sf.WireGuardEndpoint)
	}
	if strings.TrimSpace(sf.CSVPath) != "" {
		cfg.CSVPath = strings.TrimSpace(sf.CSVPath)
	}
	if strings.TrimSpace(sf.Username) != "" {
		cfg.Username = strings.TrimSpace(sf.Username)
	}
	// Execution knobs: the command line wins when it set them, because the Agent
	// has already apportioned this Agent's share of the global target.
	pinned := func(name string) bool { return base.CLIOverrides[name] }
	if strings.TrimSpace(sf.Duration) != "" && !pinned("duration") {
		d, e := time.ParseDuration(strings.TrimSpace(sf.Duration))
		if e != nil {
			return base, fmt.Errorf("scenario duration invalid: %w", e)
		}
		cfg.Duration = d
	}
	if sf.Iterations > 0 && !pinned("iterations") {
		cfg.Iterations = sf.Iterations
	}
	if sf.Concurrency > 0 && !pinned("concurrency") {
		cfg.Concurrency = sf.Concurrency
	}
	if strings.TrimSpace(sf.Timeout) != "" && !pinned("timeout") {
		d, e := time.ParseDuration(strings.TrimSpace(sf.Timeout))
		if e != nil {
			return base, fmt.Errorf("scenario timeout invalid: %w", e)
		}
		cfg.Timeout = d
	}
	if strings.TrimSpace(sf.Mode) != "" && !pinned("mode") {
		cfg.Mode = Mode(strings.TrimSpace(sf.Mode))
	}
	if strings.TrimSpace(sf.Scenario) != "" {
		cfg.Scenario = Scenario(strings.TrimSpace(sf.Scenario))
	}
	if sf.Insecure != nil {
		cfg.Insecure = *sf.Insecure
	}
	if sf.Precheck != nil && !pinned("precheck") {
		cfg.Precheck = *sf.Precheck
	}
	if sf.PrecheckTarget > 0 && !pinned("precheck-target") {
		cfg.PrecheckTarget = sf.PrecheckTarget
	}
	if sf.PrecheckConcurrency > 0 && !pinned("precheck-concurrency") {
		cfg.PrecheckConcurrency = sf.PrecheckConcurrency
	}
	if sf.AccessPolicyRPS >= 0 && !pinned("access-policy-rps") {
		cfg.AccessPolicyRPS = sf.AccessPolicyRPS
	}
	if sf.GlobalRPS > 0 && !pinned("global-rps") {
		cfg.GlobalRPS = sf.GlobalRPS
	}
	if sf.LoginRPS > 0 && !pinned("login-rps") {
		cfg.LoginRPS = sf.LoginRPS
	}
	if sf.LogoutRPS > 0 && !pinned("logout-rps") {
		cfg.LogoutRPS = sf.LogoutRPS
	}
	if sf.RefreshRPS > 0 && !pinned("refresh-rps") {
		cfg.RefreshRPS = sf.RefreshRPS
	}
	if sf.TransientRetryAttempts > 0 && !pinned("transient-retry-attempts") {
		cfg.TransientRetryAttempts = sf.TransientRetryAttempts
	}
	if strings.TrimSpace(sf.TransientRetryBackoff) != "" && !pinned("transient-retry-backoff") {
		d, e := time.ParseDuration(strings.TrimSpace(sf.TransientRetryBackoff))
		if e != nil {
			return base, fmt.Errorf("scenario transientRetryBackoff invalid: %w", e)
		}
		cfg.TransientRetryBackoff = d
	}
	if sf.ClientGuardMaxHeapMB > 0 && !pinned("client-guard-max-heap-mb") {
		cfg.ClientGuardMaxHeapMB = sf.ClientGuardMaxHeapMB
	}
	if sf.ClientGuardMaxGoroutines > 0 && !pinned("client-guard-max-goroutines") {
		cfg.ClientGuardMaxGoroutines = sf.ClientGuardMaxGoroutines
	}
	if sf.IdentityCloneLimit > 0 && !pinned("identity-clone-limit") {
		cfg.IdentityCloneLimit = sf.IdentityCloneLimit
	}
	if sf.PerWorkerTransport != nil {
		cfg.PerWorkerTransport = *sf.PerWorkerTransport
	}
	if strings.TrimSpace(sf.OutputDir) != "" {
		cfg.OutputDir = strings.TrimSpace(sf.OutputDir)
	}
	if strings.TrimSpace(sf.ScenarioRef) != "" {
		cfg.ScenarioRef = strings.TrimSpace(sf.ScenarioRef)
	}
	if sf.LoadPlan != nil {
		cfg.LoadPlan = sf.LoadPlan
	}
	if len(sf.Phases) > 0 {
		phases, e := buildPhases(sf.Phases, cfg)
		if e != nil {
			return base, e
		}
		cfg.Phases = phases
	}
	if len(sf.Interfaces) > 0 && len(sf.Scenarios) > 0 {
		scMap, e := buildNamedScenarios(sf.Interfaces, sf.Scenarios)
		if e != nil {
			return base, e
		}
		cfg.NamedScenarios = scMap
		cfg.NamedFlows = make(map[string]map[string]any, len(sf.Scenarios))
		for _, scenario := range sf.Scenarios {
			if len(scenario.Flow) > 0 {
				cfg.NamedFlows[scenario.Name] = scenario.Flow
			}
		}
		if cfg.ScenarioRef == "" {
			if len(cfg.Phases) > 0 {
				for _, p := range cfg.Phases {
					if strings.TrimSpace(p.ScenarioRef) != "" {
						cfg.ScenarioRef = strings.TrimSpace(p.ScenarioRef)
						break
					}
				}
			}
			if cfg.ScenarioRef == "" {
				keys := make([]string, 0, len(scMap))
				for k := range scMap {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				if len(keys) > 0 {
					cfg.ScenarioRef = keys[0]
				}
			}
		}
	}
	if len(sf.Steps) > 0 {
		steps, e := buildCustomSteps(sf.Steps)
		if e != nil {
			return base, e
		}
		cfg.CustomSteps = steps
	}
	cfg.ScenarioFile = path
	return cfg, nil
}

func buildPhases(defs []ScenarioPhase, cfg Config) ([]LoadPhase, error) {
	out := make([]LoadPhase, 0, len(defs))
	for i, p := range defs {
		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = fmt.Sprintf("phase_%d", i+1)
		}
		d := cfg.Duration
		if strings.TrimSpace(p.Duration) != "" {
			dd, err := time.ParseDuration(strings.TrimSpace(p.Duration))
			if err != nil {
				return nil, fmt.Errorf("phase %s duration invalid: %w", name, err)
			}
			d = dd
		}
		c := cfg.Concurrency
		if p.Concurrency > 0 {
			c = p.Concurrency
		}
		rps := cfg.AccessPolicyRPS
		if p.AccessPolicyRPS >= 0 {
			rps = p.AccessPolicyRPS
		}
		out = append(out, LoadPhase{
			Name:            name,
			Duration:        d,
			Concurrency:     c,
			AccessPolicyRPS: rps,
			ScenarioRef:     strings.TrimSpace(p.ScenarioRef),
		})
	}
	return out, nil
}

func interfaceRefName(v any) string {
	ref, _, _ := scenarioStepReference(v)
	return ref
}

func scenarioStepReference(v any) (string, string, []scenarioStepBinding) {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t), "", nil
	case map[string]any:
		ref := ""
		for _, k := range []string{"interface", "interfaceName", "name"} {
			if vv, ok := t[k]; ok {
				s := strings.TrimSpace(fmt.Sprintf("%v", vv))
				if s != "" {
					ref = s
					break
				}
			}
		}
		alias := ""
		if vv, ok := t["alias"]; ok {
			alias = strings.TrimSpace(fmt.Sprintf("%v", vv))
		}
		bindings := parseScenarioBindings(t["variableBindings"])
		if len(bindings) == 0 {
			bindings = parseScenarioBindings(t["bindings"])
		}
		return ref, alias, bindings
	}
	return "", "", nil
}

func parseScenarioBindings(raw any) []scenarioStepBinding {
	items, ok := raw.([]any)
	if !ok || len(items) == 0 {
		return nil
	}
	out := make([]scenarioStepBinding, 0, len(items))
	for _, item := range items {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		from := ""
		if v, ok := m["from"]; ok {
			from = strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		to := ""
		if v, ok := m["to"]; ok {
			to = strings.TrimSpace(fmt.Sprintf("%v", v))
		}
		if from != "" && to != "" {
			out = append(out, scenarioStepBinding{From: from, To: to})
		}
	}
	return out
}

func buildNamedScenarios(interfaces []ScenarioStepDef, scenarios []ScenarioDef) (map[string][]scenarioStep, error) {
	if len(interfaces) == 0 || len(scenarios) == 0 {
		return nil, nil
	}

	for _, d := range interfaces {
		if strings.TrimSpace(d.Name) == "" {
			return nil, errors.New("interfaces item missing name")
		}
	}
	baseSteps, err := buildCustomSteps(interfaces)
	if err != nil {
		return nil, err
	}
	stepMap := make(map[string]scenarioStep, len(baseSteps))
	for _, st := range baseSteps {
		stepMap[st.name] = st
	}

	out := make(map[string][]scenarioStep, len(scenarios))
	for _, sc := range scenarios {
		name := strings.TrimSpace(sc.Name)
		if name == "" {
			return nil, errors.New("scenario item missing name")
		}
		steps := make([]scenarioStep, 0, len(sc.Steps))
		for _, raw := range sc.Steps {
			ref, alias, bindings := scenarioStepReference(raw)
			if ref == "" {
				return nil, fmt.Errorf("scenario %s has empty interface reference", name)
			}
			step, ok := stepMap[ref]
			if !ok {
				return nil, fmt.Errorf("scenario %s references unknown interface: %s", name, ref)
			}
			step.interfaceRef = ref
			if alias != "" {
				step.name = alias
			}
			step.variableBindings = append([]scenarioStepBinding(nil), bindings...)
			steps = append(steps, step)
		}
		if len(steps) == 0 {
			return nil, fmt.Errorf("scenario %s has no steps", name)
		}
		out[name] = steps
	}
	return out, nil
}

func buildCustomSteps(defs []ScenarioStepDef) ([]scenarioStep, error) {
	out := make([]scenarioStep, 0, len(defs))
	for i, d := range defs {
		step := scenarioStep{}
		name := strings.TrimSpace(d.Name)
		if name == "" {
			name = fmt.Sprintf("step_%d", i+1)
		}
		step.name = name

		if strings.TrimSpace(d.Builtin) != "" {
			b, err := builtinStep(strings.TrimSpace(d.Builtin))
			if err != nil {
				return nil, err
			}
			step = b
			step.name = name
		}

		if strings.TrimSpace(d.Method) != "" {
			step.method = strings.ToUpper(strings.TrimSpace(d.Method))
		}
		if step.method == "" {
			step.method = http.MethodPost
		}
		if strings.TrimSpace(d.Path) != "" {
			step.path = strings.TrimSpace(d.Path)
		}
		if len(d.Headers) > 0 {
			step.headers = d.Headers
		}
		if d.Body != nil {
			template := d.Body
			stepPath := step.path
			step.body = func(user User, cfg Config, ctx map[string]string) any {
				rendered := renderTemplateAny(template, buildTemplateVars(user, cfg, ctx))
				rendered = coerceJSONLikeDeep(rendered, 0)
				return enrichBodyWithUser(stepPath, rendered, user, cfg)
			}
		}
		if step.body == nil {
			step.body = func(_ User, _ Config, _ map[string]string) any { return nil }
		}
		if len(d.SuccessCodes) > 0 {
			step.successCodes = make(map[string]struct{}, len(d.SuccessCodes))
			for _, code := range d.SuccessCodes {
				step.successCodes[strings.TrimSpace(code)] = struct{}{}
			}
		}
		step.continueOnFailure = d.ContinueOnFailure
		step.skipBusinessCodeChk = d.SkipBusinessCodeChk
		if len(d.Extract) > 0 {
			extracts := d.Extract
			stepName := step.name
			originAfter := step.after
			step.after = func(resp APIResponse, ctx map[string]string) {
				if originAfter != nil {
					originAfter(resp, ctx)
				}
				applyExtracts(resp, extracts, ctx)
				for key := range extracts {
					if v, ok := ctx[key]; ok {
						ctx[stepName+"."+key] = v
					}
				}
			}
		}
		if step.path == "" {
			return nil, fmt.Errorf("step %s missing path", step.name)
		}
		if d.RateLimited {
			step.rateLimited = true
		}
		out = append(out, step)
	}
	return out, nil
}

func buildTemplateVars(user User, cfg Config, ctx map[string]string) map[string]any {
	vars := map[string]any{
		"host":            cfg.Host,
		"port":            cfg.Port,
		"publicKey":       cfg.PublicKey,
		"IP":              cfg.Host,
		"ControllerPort":  cfg.Port,
		"PublicKey":       cfg.PublicKey,
		"username":        user.Username,
		"ipPrivate":       user.IPPrivate,
		"NginxIP":         user.NginxIP,
		"acePort":         user.AcePort,
		"ipPublic":        user.IPPublic,
		"agentVersion":    user.AgentVersion,
		"devId":           user.DevID,
		"osVersion":       user.OSVersion,
		"osName":          user.OSName,
		"os":              user.OS,
		"devType":         user.DevType,
		"devName":         user.DevName,
		"brand":           user.Brand,
		"isRoot":          user.IsRoot,
		"mac":             user.Mac,
		"authType":        user.AuthType,
		"isSecondAuth":    user.IsSecondAuthValue(),
		"code":            user.Code,
		"cpuArchitecture": user.CPUArchitecture,
		"brandName":       user.BrandName,
		"brandModel":      user.BrandModel,
		"osTypeDetails":   user.OSTypeDetails,
		"token":           user.Token,
		"preTicket":       user.PreTicket,
		"riskData":        buildRiskData(user, cfg),
	}
	for k, v := range user.CSV {
		k = strings.TrimSpace(k)
		if k == "" {
			continue
		}
		if _, ok := vars[k]; !ok {
			vars[k] = v
		}
	}
	for k, v := range ctx {
		vars[k] = v
	}
	return vars
}

func renderTemplateAny(v any, vars map[string]any) any {
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, vv := range t {
			out[k] = renderTemplateAny(vv, vars)
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, vv := range t {
			out[i] = renderTemplateAny(vv, vars)
		}
		return out
	case string:
		return renderTemplateString(t, vars)
	default:
		return t
	}
}

func renderTemplateString(in string, vars map[string]any) any {
	trim := strings.TrimSpace(in)
	if strings.HasPrefix(trim, "${") && strings.HasSuffix(trim, "}") && strings.Count(trim, "${") == 1 {
		key := strings.TrimSpace(trim[2 : len(trim)-1])
		if v, ok := lookupTemplateVar(vars, key); ok {
			return v
		}
	}
	out := in
	for {
		start := strings.Index(out, "${")
		if start < 0 {
			break
		}
		end := strings.Index(out[start+2:], "}")
		if end < 0 {
			break
		}
		end = start + 2 + end
		key := strings.TrimSpace(out[start+2 : end])
		repl := ""
		if v, ok := lookupTemplateVar(vars, key); ok {
			repl = fmt.Sprintf("%v", v)
		}
		out = out[:start] + repl + out[end+1:]
	}
	return out
}

func lookupTemplateVar(vars map[string]any, key string) (any, bool) {
	if v, ok := vars[key]; ok {
		return v, true
	}
	lowerKey := strings.ToLower(key)
	for k, v := range vars {
		if strings.ToLower(k) == lowerKey {
			return v, true
		}
	}
	return nil, false
}

func applyExtracts(resp APIResponse, extracts map[string]string, ctx map[string]string) {
	for key, path := range extracts {
		v := getByPathFromAPI(resp, path)
		if v == nil {
			v = findValueByKey(resp.Data, key)
		}
		if v == nil {
			continue
		}
		ctx[key] = strings.TrimSpace(fmt.Sprintf("%v", v))
		if normalized := normalizeListContextValue(v); normalized != "" {
			ctx[key] = normalized
			continue
		}
	}
}

func applyVariableBindings(bindings []scenarioStepBinding, ctx map[string]string) []scenarioStepBinding {
	if len(bindings) == 0 {
		return nil
	}
	applied := make([]scenarioStepBinding, 0, len(bindings))
	for _, b := range bindings {
		from := strings.TrimSpace(b.From)
		to := strings.TrimSpace(b.To)
		if from == "" || to == "" {
			continue
		}
		v, ok := ctx[from]
		if !ok && strings.Contains(from, ".") {
			short := from[strings.LastIndex(from, ".")+1:]
			v, ok = ctx[short]
		}
		if !ok {
			continue
		}
		ctx[to] = v
		applied = append(applied, scenarioStepBinding{From: from, To: to})
	}
	return applied
}

func getByPathFromAPI(resp APIResponse, path string) any {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil
	}
	path = strings.TrimPrefix(path, "$.")
	path = strings.TrimPrefix(path, "$")
	path = strings.TrimPrefix(path, ".")
	root := map[string]any{
		"code":    resp.Code,
		"message": resp.Message,
		"msg":     resp.Msg,
		"data":    resp.Data,
	}
	var curr any = root
	for _, seg := range strings.Split(path, ".") {
		seg = strings.TrimSpace(seg)
		if seg == "" {
			continue
		}
		m, ok := curr.(map[string]any)
		if !ok {
			return nil
		}
		curr = m[seg]
		if curr == nil {
			return nil
		}
	}
	return curr
}

func findValueByKey(data any, key string) any {
	key = strings.TrimSpace(key)
	if key == "" || data == nil {
		return nil
	}
	switch v := data.(type) {
	case map[string]any:
		if found, ok := v[key]; ok {
			return found
		}
		for _, child := range v {
			if found := findValueByKey(child, key); found != nil {
				return found
			}
		}
	case []any:
		for _, child := range v {
			if found := findValueByKey(child, key); found != nil {
				return found
			}
		}
	}
	return nil
}

func builtinStep(name string) (scenarioStep, error) {
	switch name {
	case "authInfo":
		return scenarioStep{
			name:   "authInfo",
			method: http.MethodPost,
			path:   "/controller/authn/authInfo",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyAuthInfo(user, cfg, s)
			},
		}, nil
	case "mfa":
		return scenarioStep{
			name:   "mfa",
			method: http.MethodPost,
			path:   "/controller/authn/mfa",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyMFA(user, cfg, s)
			},
			after: func(resp APIResponse, ctx map[string]string) {
				if v := extractString(resp.Data, "preTicket"); v != "" {
					ctx["preTicket"] = v
				}
			},
		}, nil
	case "login":
		return scenarioStep{
			name:   "login",
			method: http.MethodPost,
			path:   "/controller/authn/login",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyLogin(user, cfg, s)
			},
			after: func(resp APIResponse, ctx map[string]string) {
				if v := extractString(resp.Data, "token"); v != "" {
					ctx["token"] = v
				}
			},
		}, nil
	case "accessPolicy":
		return scenarioStep{
			name:        "accessPolicy",
			method:      http.MethodPost,
			path:        "/controller/strategy/accessPolicy",
			rateLimited: true,
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyAccessPolicy(user, cfg, s)
			},
		}, nil
	default:
		return scenarioStep{}, fmt.Errorf("unsupported builtin step: %s", name)
	}
}

func validateConfig(cfg Config) error {
	if cfg.Host == "" {
		return errors.New("host is required")
	}
	if cfg.Port <= 0 {
		return errors.New("port must be > 0")
	}
	if cfg.Duration <= 0 && cfg.Iterations <= 0 {
		return errors.New("duration must be > 0")
	}
	if cfg.Iterations < 0 {
		return errors.New("iterations must be >= 0")
	}
	if cfg.Concurrency <= 0 {
		return errors.New("concurrency must be > 0")
	}
	if cfg.Timeout <= 0 {
		return errors.New("timeout must be > 0")
	}
	if cfg.LiveSummaryInterval < 0 {
		return errors.New("live-summary-interval must be >= 0")
	}
	if err := validateWireGuardKeyStrategy(cfg.WireGuardKeyStrategy); err != nil {
		return err
	}
	if cfg.PrecheckTarget < 0 {
		return errors.New("precheck-target must be >= 0")
	}
	if cfg.PrecheckConcurrency <= 0 {
		return errors.New("precheck-concurrency must be > 0")
	}
	if cfg.Mode != ModeReuseConnection && cfg.Mode != ModeNewConnection {
		return fmt.Errorf("unsupported mode: %s", cfg.Mode)
	}
	if cfg.Scenario != ScenarioFull && cfg.Scenario != ScenarioAuthChain {
		return fmt.Errorf("unsupported scenario: %s", cfg.Scenario)
	}
	if cfg.AccessPolicyRPS < 0 {
		return errors.New("access-policy-rps must be >= 0")
	}
	if cfg.GlobalRPS < 0 || cfg.LoginRPS < 0 || cfg.LogoutRPS < 0 || cfg.RefreshRPS < 0 {
		return errors.New("request RPS limits must be >= 0")
	}
	if cfg.TransientRetryAttempts < 0 {
		return errors.New("transient-retry-attempts must be >= 0")
	}
	if cfg.TransientRetryBackoff < 0 {
		return errors.New("transient-retry-backoff must be >= 0")
	}
	if cfg.ClientGuardMaxHeapMB < 0 || cfg.ClientGuardMaxGoroutines < 0 {
		return errors.New("client guard limits must be >= 0")
	}
	if cfg.IdentityCloneLimit < 1 {
		return errors.New("identity-clone-limit must be >= 1")
	}
	if len(cfg.NamedScenarios) > 0 {
		if strings.TrimSpace(cfg.ScenarioRef) != "" {
			if _, ok := cfg.NamedScenarios[strings.TrimSpace(cfg.ScenarioRef)]; !ok {
				return fmt.Errorf("scenarioRef not found: %s", strings.TrimSpace(cfg.ScenarioRef))
			}
		}
	}
	for name, raw := range cfg.NamedFlows {
		if _, _, err := flow.FromScenario(map[string]any{"flow": raw}); err != nil {
			return fmt.Errorf("scenario %s flow invalid: %w", name, err)
		}
	}
	if cfg.AccessPolicyRPS > 0 {
		hasRateLimited := false
		for _, step := range scenarioStepsForRun(cfg, "") {
			if step.rateLimited {
				hasRateLimited = true
				break
			}
		}
		if !hasRateLimited {
			return errors.New("access-policy-rps requires at least one rate-limited step")
		}
	}
	// The normal concurrent worker paths need one distinct logical identity per
	// active worker. Fail at startup instead of silently reducing concurrency.
	if cfg.LoadPlan != nil {
		peak := effectivePeakConcurrency(cfg)
		if len(cfg.NamedScenarios) == 0 && cfg.Iterations == 0 && peak > 0 && cfg.IdentityCloneLimit < 1 {
			return errors.New("identity-clone-limit must be >= 1")
		}
	}
	for _, p := range resolvePhases(cfg) {
		if p.Duration <= 0 {
			return fmt.Errorf("phase %s duration must be > 0", p.Name)
		}
		if p.Concurrency <= 0 {
			return fmt.Errorf("phase %s concurrency must be > 0", p.Name)
		}
		if p.AccessPolicyRPS < 0 {
			return fmt.Errorf("phase %s accessPolicyRps must be >= 0", p.Name)
		}
		if len(cfg.NamedScenarios) > 0 && strings.TrimSpace(p.ScenarioRef) != "" {
			if _, ok := cfg.NamedScenarios[strings.TrimSpace(p.ScenarioRef)]; !ok {
				return fmt.Errorf("phase %s scenarioRef not found: %s", p.Name, strings.TrimSpace(p.ScenarioRef))
			}
		}
		if p.AccessPolicyRPS > 0 {
			hasRateLimited := false
			for _, step := range scenarioStepsForRun(cfg, p.ScenarioRef) {
				if step.rateLimited {
					hasRateLimited = true
					break
				}
			}
			if !hasRateLimited {
				return fmt.Errorf("phase %s accessPolicyRps requires rate-limited step", p.Name)
			}
		}
	}
	return nil
}

func loadUsers(path string) ([]User, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	br := bufio.NewReader(f)
	if bom, _ := br.Peek(3); len(bom) == 3 && bom[0] == 0xEF && bom[1] == 0xBB && bom[2] == 0xBF {
		_, _ = br.Discard(3)
	}

	r := csv.NewReader(br)
	r.TrimLeadingSpace = true

	header, err := r.Read()
	if err != nil {
		return nil, err
	}
	index := map[string]int{}
	for i, h := range header {
		index[strings.TrimSpace(h)] = i
	}

	var users []User
	for {
		row, e := r.Read()
		if errors.Is(e, io.EOF) {
			break
		}
		if e != nil {
			return nil, e
		}
		rawCSV := map[string]string{}
		for i, h := range header {
			key := strings.TrimSpace(h)
			if key == "" {
				continue
			}
			if i < len(row) {
				rawCSV[key] = strings.TrimSpace(row[i])
			} else {
				rawCSV[key] = ""
			}
		}
		u := User{
			Username:        value(row, index, "username"),
			IPPrivate:       value(row, index, "ipPrivate"),
			NginxIP:         value(row, index, "NginxIP"),
			AcePort:         value(row, index, "acePort"),
			IPPublic:        value(row, index, "ipPublic"),
			AgentVersion:    value(row, index, "agentVersion"),
			DevID:           value(row, index, "devId"),
			OSVersion:       value(row, index, "osVersion"),
			OSName:          value(row, index, "osName"),
			OS:              value(row, index, "os"),
			DevType:         value(row, index, "devType"),
			DevName:         value(row, index, "devName"),
			Brand:           value(row, index, "brand"),
			IsRoot:          value(row, index, "isRoot"),
			Mac:             value(row, index, "mac"),
			AuthType:        value(row, index, "authType"),
			IsSecondAuthRaw: value(row, index, "isSecondAuth"),
			Code:            value(row, index, "code"),
			CPUArchitecture: value(row, index, "cpuArchitecture"),
			BrandName:       value(row, index, "brandName"),
			BrandModel:      value(row, index, "brandModel"),
			OSTypeDetails:   value(row, index, "osTypeDetails"),
			Token:           value(row, index, "token"),
			PreTicket:       value(row, index, "preTicket"),
			CSV:             rawCSV,
		}
		if strings.TrimSpace(u.Username) == "" && len(row) > 0 {
			u.Username = strings.TrimSpace(row[0])
		}
		if u.Username == "" {
			continue
		}
		users = append(users, u)
	}
	return users, nil
}

func value(row []string, index map[string]int, key string) string {
	i, ok := index[key]
	if !ok || i < 0 || i >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[i])
}

func newUserContextWriter(path string) (*userContextWriter, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	return &userContextWriter{f: f, enc: json.NewEncoder(f)}, nil
}

func (w *userContextWriter) Close() error {
	if w == nil || w.f == nil {
		return nil
	}
	return w.f.Close()
}

func (w *userContextWriter) Write(user User, ctx map[string]string) error {
	if w == nil || w.enc == nil {
		return nil
	}
	record := UserContextRecord{
		User:      user.Username,
		CSV:       userCSVMap(user),
		Control:   cloneStringMap(ctx),
		WireGuard: extractWireGuardContext(ctx),
		Business:  map[string]string{},
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.enc.Encode(record)
}

func hasUsableWireGuardContext(ctx map[string]string) bool {
	wg := extractWireGuardContext(ctx)
	return strings.TrimSpace(wg["private_key"]) != "" && strings.TrimSpace(wg["public_key"]) != "" && strings.TrimSpace(wg["address"]) != "" && strings.TrimSpace(wg["allowed_ips"]) != ""
}

func writeSuccessfulUserContext(w *userContextWriter, user User, ctx map[string]string, cfg Config) {
	if w == nil {
		return
	}
	if _, ok := ctx["ipController"]; !ok {
		if ip := strings.TrimSpace(ctx["IP"]); ip != "" {
			if port := strings.TrimSpace(ctx["ControllerPort"]); port != "" {
				ctx["ipController"] = net.JoinHostPort(ip, port)
			}
		}
	}
	if extractWireGuardContext(ctx)["endpoint"] == "" {
		if endpoint := resolveWireGuardEndpoint(cfg); endpoint != "" {
			setWireGuardContextAliases(ctx, "endpoint", endpoint)
		}
	}
	if err := w.Write(user, ctx); err != nil {
		fmt.Fprintf(os.Stderr, "write user context failed: %v\n", err)
	}
}

func userCSVMap(u User) map[string]string {
	out := cloneStringMap(u.CSV)
	out["username"] = u.Username
	out["ipPrivate"] = u.IPPrivate
	out["NginxIP"] = u.NginxIP
	out["acePort"] = u.AcePort
	out["ipPublic"] = u.IPPublic
	out["agentVersion"] = u.AgentVersion
	out["devId"] = u.DevID
	out["osVersion"] = u.OSVersion
	out["osName"] = u.OSName
	out["os"] = u.OS
	out["devType"] = u.DevType
	out["devName"] = u.DevName
	out["brand"] = u.Brand
	out["isRoot"] = u.IsRoot
	out["mac"] = u.Mac
	out["authType"] = u.AuthType
	out["isSecondAuth"] = u.IsSecondAuthRaw
	out["code"] = u.Code
	out["cpuArchitecture"] = u.CPUArchitecture
	out["brandName"] = u.BrandName
	out["brandModel"] = u.BrandModel
	out["osTypeDetails"] = u.OSTypeDetails
	out["token"] = u.Token
	out["preTicket"] = u.PreTicket
	return out
}

func cloneStringMap(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		out[k] = v
	}
	return out
}

func extractWireGuardContext(ctx map[string]string) map[string]string {
	aliases := map[string][]string{
		"private_key":          {"wireguard_private_key", "wg_private_key", "private_key"},
		"public_key":           {"wireguard_public_key", "wg_public_key", "public_key"},
		"peer_public_key":      {"wireguard_peer_public_key", "wg_peer_public_key", "peer_public_key"},
		"preshared_key":        {"wireguard_preshared_key", "wg_preshared_key", "preshared_key"},
		"address":              {"wireguard_address", "wg_address", "tunnel_address", "address"},
		"endpoint":             {"wireguard_endpoint", "wg_endpoint", "endpoint"},
		"gateway_tunnel_ip":    {"wireguard_gateway_tunnel_ip", "wg_gateway_tunnel_ip", "gateway_tunnel_ip"},
		"allowed_ips":          {"wireguard_allowed_ips", "wg_allowed_ips", "allowed_ips"},
		"dns":                  {"wireguard_dns", "wg_dns", "dns"},
		"persistent_keepalive": {"wireguard_persistent_keepalive", "wg_persistent_keepalive", "persistent_keepalive"},
		"mtu":                  {"wireguard_mtu", "wg_mtu", "mtu"},
	}
	out := map[string]string{}
	for target, keys := range aliases {
		for _, key := range keys {
			if value := strings.TrimSpace(ctx[key]); value != "" {
				out[target] = value
				break
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func resolvePhases(cfg Config) []LoadPhase {
	if len(cfg.Phases) > 0 {
		return cfg.Phases
	}
	return []LoadPhase{
		{
			Name:            "default",
			Duration:        cfg.Duration,
			Concurrency:     cfg.Concurrency,
			AccessPolicyRPS: cfg.AccessPolicyRPS,
			ScenarioRef:     strings.TrimSpace(cfg.ScenarioRef),
		},
	}
}

func scenarioStepsForRun(cfg Config, scenarioRef string) []scenarioStep {
	if len(cfg.NamedScenarios) > 0 {
		name := strings.TrimSpace(scenarioRef)
		if name == "" {
			name = strings.TrimSpace(cfg.ScenarioRef)
		}
		if name != "" {
			if steps, ok := cfg.NamedScenarios[name]; ok && len(steps) > 0 {
				return steps
			}
		}
		keys := make([]string, 0, len(cfg.NamedScenarios))
		for k := range cfg.NamedScenarios {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		if len(keys) > 0 {
			return cfg.NamedScenarios[keys[0]]
		}
	}
	return buildScenarioSteps(cfg)
}

func runLoad(cfg Config, users []User, runStartedAt time.Time) loadRunResult {
	if cfg.Username != "" {
		filtered := make([]User, 0, 1)
		for _, u := range users {
			if strings.EqualFold(strings.TrimSpace(u.Username), strings.TrimSpace(cfg.Username)) {
				filtered = append(filtered, u)
			}
		}
		if len(filtered) > 0 {
			users = filtered
		}
	}
	if cfg.LoadPlan != nil {
		plan, err := normalizedControlPlan(cfg)
		if err != nil {
			fmt.Fprintf(os.Stderr, "invalid unified load plan: %v\n", err)
			return loadRunResult{metrics: newLoadMetricAccumulator(cfg, runStartedAt), failure: fmt.Sprintf("invalid unified load plan: %v", err)}
		}
		if cfg.IdentityCloneLimit < 1 {
			cfg.IdentityCloneLimit = 1
		}
		return runUnifiedControlLoad(cfg, users, plan, runStartedAt)
	}

	keyManager := newWireGuardKeyManager(cfg.WireGuardKeyStrategy, cfg.PublicKey, cfg.WireGuardPeerPublicKey)

	cloneLimit := cfg.IdentityCloneLimit
	if cloneLimit < 1 {
		cloneLimit = 1
	}

	metricsCh := make(chan StepMetric, 4096)
	var collectorDone sync.WaitGroup
	metrics := newLoadMetricAccumulator(cfg, runStartedAt)
	timeline, timelineErr := newStepTimelineWriter(cfg.OutputDir, cfg.Duration)
	result := loadRunResult{metrics: metrics, timelineErr: timelineErr}
	contextWriter, err := newUserContextWriter(cfg.UserContextOutput)
	if err != nil {
		fmt.Fprintf(os.Stderr, "create user context output failed: %v\n", err)
		result.failure = fmt.Sprintf("create user context output failed: %v", err)
		if closeErr := timeline.close(); result.timelineErr == nil {
			result.timelineErr = closeErr
		}
		return result
	}
	defer contextWriter.Close()

	collectorDone.Add(1)
	go func() {
		defer collectorDone.Done()
		for m := range metricsCh {
			metrics.add(m)
			if err := timeline.write(m); err != nil && result.timelineErr == nil {
				result.timelineErr = err
			}
		}
	}()

	stopLive := make(chan struct{})
	var liveWriter sync.WaitGroup
	if cfg.LiveSummaryInterval > 0 && strings.TrimSpace(cfg.OutputDir) != "" {
		liveWriter.Add(1)
		go func() {
			defer liveWriter.Done()
			ticker := time.NewTicker(cfg.LiveSummaryInterval)
			defer ticker.Stop()
			for {
				select {
				case <-stopLive:
					return
				case <-ticker.C:
					sum := buildSummaryFromSnapshot(cfg, runStartedAt, time.Now(), metrics.snapshot())
					_ = writeLiveSummary(cfg.OutputDir, sum)
				}
			}
		}()
	}

	var sharedClient *http.Client
	var sharedTransport *http3.Transport
	if cfg.Mode == ModeReuseConnection {
		// Always keep a fallback client for direct scenario calls/tests. The
		// worker loop below uses its own HTTP/3 transport when
		// PerWorkerTransport is enabled.
		sharedTransport = newHTTP3Transport(cfg)
		sharedClient = &http.Client{Transport: sharedTransport, Timeout: cfg.Timeout}
	}

	if cfg.Iterations > 0 {
		steps := scenarioStepsForRun(cfg, "")
		rateLimits := newRequestRateLimitSet(cfg, -1)
		steps = attachRateLimiters(steps, rateLimits)
		workers := cfg.Concurrency
		if workers < 1 {
			workers = 1
		}
		if workers > cfg.Iterations {
			workers = cfg.Iterations
		}
		identityPool, poolErr := NewIdentityPool(users, workers, cloneLimit)
		if poolErr != nil {
			fmt.Fprintf(os.Stderr, "identity pool rejected: %v\n", poolErr)
			result.failure = fmt.Sprintf("identity pool rejected: %v", poolErr)
			close(metricsCh)
			collectorDone.Wait()
			close(stopLive)
			liveWriter.Wait()
			return result
		}
		var fixedWorkers sync.WaitGroup
		tracker := newActiveConcurrencyTracker(workers)
		for workerIndex := 0; workerIndex < workers; workerIndex++ {
			fixedWorkers.Add(1)
			go func(start int) {
				defer fixedWorkers.Done()
				tracker.enter()
				defer tracker.leave()
				var workerTransport *http3.Transport
				if cfg.PerWorkerTransport && cfg.Mode == ModeReuseConnection {
					workerTransport = newHTTP3Transport(cfg)
					defer workerTransport.Close()
				}
				var workerPair *wireGuardKeyPair
				if cfg.WireGuardKeyStrategy == WireGuardKeyStrategyPerWorker {
					pair, err := generateWireGuardKeyPair()
					if err != nil {
						fmt.Fprintf(os.Stderr, "generate wireguard worker key failed: %v\n", err)
						return
					}
					workerPair = &pair
				}
				// One iteration == one virtual user. Pinning the worker to a single
				// account and looping it re-emitted the same user context on every
				// iteration, which made per_user WireGuard keys collide and capped
				// client pools at exactly concurrency (context 17 duplicated
				// context 6, 7, ...). Rotate the identity per iteration instead;
				// sessions stay keyed by username so a returning user keeps its
				// token and keys and never replays another identity's credentials.
				sessions := map[string]*userSession{}
				for i := start; i < cfg.Iterations; i += workers {
					identity, ok := identityPool.Acquire()
					if !ok {
						fmt.Fprintf(os.Stderr, "identity pool exhausted while starting iteration %d\n", i)
						break
					}
					user := identity.User
					session := sessions[user.Username]
					if session == nil {
						session = &userSession{}
						sessions[user.Username] = session
					}
					client := sharedClient
					if workerTransport != nil {
						client = &http.Client{Transport: workerTransport, Timeout: cfg.Timeout}
					}
					var transportToClose *http3.Transport
					if cfg.Mode == ModeNewConnection {
						transportToClose = newHTTP3Transport(cfg)
						client = &http.Client{Transport: transportToClose, Timeout: cfg.Timeout}
					}
					success, ctx := runScenarioWithFlow(cfg, user, client, steps, "固定负载", keyManager, workerPair, nil, metricsCh, true, selectedControlFlow(cfg), session)
					if success {
						writeSuccessfulUserContext(contextWriter, user, ctx, cfg)
					}
					if transportToClose != nil {
						_ = transportToClose.Close()
					}
					identityPool.Release(identity)
				}
			}(workerIndex)
		}
		fixedWorkers.Wait()
		close(metricsCh)
		collectorDone.Wait()
		close(stopLive)
		liveWriter.Wait()
		if err := timeline.close(); result.timelineErr == nil {
			result.timelineErr = err
		}
		if sharedTransport != nil {
			_ = sharedTransport.Close()
		}
		peak, reached := tracker.result()
		result.concurrency.target = workers
		result.concurrency.peak = peak
		result.concurrency.reached = reached
		result.identityPool = identityPool.Stats(workers, cloneLimit)
		result.rateLimitStats = rateLimits.Stats()
		return result
	}

	phases := resolvePhases(cfg)
	allPhasesReached := len(phases) > 0
	for _, phase := range phases {
		deadline := time.Now().Add(phase.Duration)
		phaseSteps := scenarioStepsForRun(cfg, phase.ScenarioRef)
		phaseCfg := cfg
		if strings.TrimSpace(phase.ScenarioRef) != "" {
			phaseCfg.ScenarioRef = phase.ScenarioRef
		}
		var accessPolicyLimiter <-chan time.Time
		rateLimits := newRequestRateLimitSet(cfg, phase.AccessPolicyRPS)
		phaseSteps = attachRateLimiters(phaseSteps, rateLimits)

		identityPool, poolErr := NewIdentityPool(users, phase.Concurrency, cloneLimit)
		if poolErr != nil {
			fmt.Fprintf(os.Stderr, "identity pool rejected for phase %s: %v\n", phase.Name, poolErr)
			result.failure = fmt.Sprintf("identity pool rejected for phase %s: %v", phase.Name, poolErr)
			allPhasesReached = false
			break
		}
		var workers sync.WaitGroup
		tracker := newActiveConcurrencyTracker(phase.Concurrency)
		for i := 0; i < phase.Concurrency; i++ {
			workers.Add(1)
			go func() {
				defer workers.Done()
				tracker.enter()
				defer tracker.leave()
				var workerTransport *http3.Transport
				if cfg.PerWorkerTransport && cfg.Mode == ModeReuseConnection {
					workerTransport = newHTTP3Transport(cfg)
					defer workerTransport.Close()
				}
				var workerPair *wireGuardKeyPair
				if cfg.WireGuardKeyStrategy == WireGuardKeyStrategyPerWorker {
					pair, err := generateWireGuardKeyPair()
					if err != nil {
						fmt.Fprintf(os.Stderr, "generate wireguard worker key failed: %v\n", err)
						return
					}
					workerPair = &pair
				}
				// A virtual user is a worker, not an iteration: it keeps the same
				// identity for the whole stage. Sessions are keyed by user because a
				// session carries that user's token and wireguard keys -- sharing one
				// across rotating users would replay the first user's credentials.
				identity, ok := identityPool.Acquire()
				if !ok {
					fmt.Fprintf(os.Stderr, "identity pool exhausted for phase %s\n", phase.Name)
					return
				}
				defer identityPool.Release(identity)
				user := identity.User
				sessions := map[string]*userSession{}
				for time.Now().Before(deadline) {
					session := sessions[user.Username]
					if session == nil {
						session = &userSession{}
						sessions[user.Username] = session
					}

					client := sharedClient
					if workerTransport != nil {
						client = &http.Client{Transport: workerTransport, Timeout: cfg.Timeout}
					}
					var transportToClose *http3.Transport
					if cfg.Mode == ModeNewConnection {
						transportToClose = newHTTP3Transport(cfg)
						client = &http.Client{Transport: transportToClose, Timeout: cfg.Timeout}
					}

					success, ctx := runScenarioWithFlow(phaseCfg, user, client, phaseSteps, phase.Name, keyManager, workerPair, accessPolicyLimiter, metricsCh, false, selectedControlFlow(phaseCfg), session)
					if success {
						writeSuccessfulUserContext(contextWriter, user, ctx, cfg)
					}

					if transportToClose != nil {
						_ = transportToClose.Close()
					}
				}
			}()
		}
		workers.Wait()
		result.rateLimitStats = mergeRateLimitStats(result.rateLimitStats, rateLimits.Stats())
		peak, reached := tracker.result()
		if peak > result.concurrency.peak {
			result.concurrency.peak = peak
		}
		if phase.Concurrency > result.concurrency.target {
			result.concurrency.target = phase.Concurrency
		}
		if !reached {
			allPhasesReached = false
		}
		if phase == phases[len(phases)-1] {
			result.identityPool = identityPool.Stats(phase.Concurrency, cloneLimit)
		}
	}
	if result.failure == "" {
		result.concurrency.reached = allPhasesReached && result.concurrency.target > 0 && result.concurrency.peak >= result.concurrency.target
	}

	close(metricsCh)
	collectorDone.Wait()
	close(stopLive)
	liveWriter.Wait()
	if err := timeline.close(); result.timelineErr == nil {
		result.timelineErr = err
	}
	if sharedTransport != nil {
		_ = sharedTransport.Close()
	}
	return result
}

// iterationUser picks the account for one iteration of the fixed-iteration
// (client-pool onboarding) path. Every iteration must consume a distinct row:
// reusing one account per worker re-emitted the same user context, and the
// Agent then rejected the pool with "duplicates private_key" once the pool
// exceeded the worker count.
func iterationUser(users []User, iteration int) User {
	if len(users) == 0 {
		return User{}
	}
	if iteration < 0 {
		iteration = 0
	}
	return users[iteration%len(users)]
}

func precheckUsers(cfg Config, users []User) ([]User, error) {
	target := cfg.PrecheckTarget
	if target <= 0 || target > len(users) {
		target = len(users)
	}

	transport := newHTTP3Transport(cfg)
	defer transport.Close()
	client := &http.Client{Transport: transport, Timeout: cfg.Timeout}

	jobs := make(chan User, cfg.PrecheckConcurrency*2)
	validCh := make(chan User, cfg.PrecheckConcurrency*2)

	var stop int32
	var validCount uint64
	var workers sync.WaitGroup
	var sampleMu sync.Mutex
	failureSamples := make([]string, 0, 5)

	for i := 0; i < cfg.PrecheckConcurrency; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for u := range jobs {
				if atomic.LoadInt32(&stop) == 1 {
					continue
				}
				state := map[string]string{"sessionId": newJMeterSessionID()}
				body := bodyAuthInfo(u, cfg, state)
				resp, status, respBody, err := doPOST(client, cfg, "/controller/authn/authInfo", nil, body)
				// doPOST returns a business error for code != 0/200, but a proxy or
				// gateway can still answer 200 with an empty envelope. Treat only a
				// real authInfo payload as "this account exists", otherwise a
				// non-existent user is admitted and then retried forever inside the
				// load loop (79500 failed authInfo calls in one 90s stage).
				if err == nil && !authInfoPayloadUsable(resp) {
					err = errors.New("authInfo returned no usable payload")
				}
				if err == nil {
					n := atomic.AddUint64(&validCount, 1)
					validCh <- u
					if int(n) >= target {
						atomic.StoreInt32(&stop, 1)
					}
				} else {
					sampleMu.Lock()
					if len(failureSamples) < 5 {
						failureSamples = append(failureSamples, fmt.Sprintf("username=%s devId=%s status=%d err=%v request=%s response=%s", u.Username, u.DevID, status, err, compactJSONForLog(body, 800), limitString(respBody, 800)))
					}
					sampleMu.Unlock()
				}
			}
		}()
	}

	go func() {
		for _, u := range users {
			if atomic.LoadInt32(&stop) == 1 {
				break
			}
			jobs <- u
		}
		close(jobs)
	}()

	go func() {
		workers.Wait()
		close(validCh)
	}()

	out := make([]User, 0, target)
	for u := range validCh {
		if len(out) >= target {
			continue
		}
		out = append(out, u)
	}

	if len(out) == 0 {
		if len(failureSamples) > 0 {
			return nil, fmt.Errorf("all users failed authInfo precheck; samples: %s", strings.Join(failureSamples, " || "))
		}
		return nil, errors.New("all users failed authInfo precheck; no failure sample captured")
	}
	return out, nil
}

// authInfoPayloadUsable reports whether an authInfo response actually proves the
// account exists. The controller answers 200/biz-OK for real users; anything
// without a data object (or with an explicit "用户不存在" message) is invalid.
func authInfoPayloadUsable(resp APIResponse) bool {
	if resp.Data == nil {
		return false
	}
	if m, ok := resp.Data.(map[string]any); ok && len(m) == 0 {
		return false
	}
	msg := strings.ToLower(strings.TrimSpace(resp.Msg))
	if strings.Contains(msg, "用户不存在") || strings.Contains(msg, "user not exist") {
		return false
	}
	return true
}

func compactJSONForLog(v any, max int) string {
	b, err := json.Marshal(v)
	if err != nil {
		return limitString(fmt.Sprintf("%v", v), max)
	}
	return limitString(string(b), max)
}

func newHTTP3Transport(cfg Config) *http3.Transport {
	return &http3.Transport{
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: cfg.Insecure, //nolint:gosec
			NextProtos:         []string{"h3"},
		},
	}
}

func runScenario(cfg Config, user User, client *http.Client, steps []scenarioStep, phaseName string, keyManager *wireGuardKeyManager, workerPair *wireGuardKeyPair, accessPolicyLimiter <-chan time.Time, metricsCh chan<- StepMetric, debugOnce bool) (bool, map[string]string) {
	return runScenarioWithFlow(cfg, user, client, steps, phaseName, keyManager, workerPair, accessPolicyLimiter, metricsCh, debugOnce, selectedControlFlow(cfg), nil)
}

// userSession is the per-virtual-user state that must outlive a single
// scenario iteration. A flow's "once" group means "once per user", not "once
// per iteration": a login chain followed by a refreshToken loop models a user
// who authenticates once and then keeps the session alive. Building a fresh
// Executor for every iteration silently reset its once-set, so every loop pass
// re-ran authInfo/mfa/login/accessPolicy and the run measured a login storm
// instead of a steady-state online-user load.
type userSession struct {
	ctx   map[string]string
	once  map[string]struct{}
	ready bool
	// tokenGeneration changes whenever login creates a new token. AccessPolicy
	// must not continue using an older generation after a re-login.
	tokenGeneration uint64
}

type activeConcurrencyTracker struct {
	target int
	mu     sync.Mutex
	active int
	peak   int
}

func newActiveConcurrencyTracker(target int) *activeConcurrencyTracker {
	return &activeConcurrencyTracker{target: target}
}

func (t *activeConcurrencyTracker) enter() {
	if t == nil {
		return
	}
	t.mu.Lock()
	t.active++
	if t.active > t.peak {
		t.peak = t.active
	}
	t.mu.Unlock()
}

func (t *activeConcurrencyTracker) leave() {
	if t == nil {
		return
	}
	t.mu.Lock()
	if t.active > 0 {
		t.active--
	}
	t.mu.Unlock()
}

func (t *activeConcurrencyTracker) result() (peak int, reached bool) {
	if t == nil {
		return 0, false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.peak, t.target > 0 && t.peak >= t.target
}

func selectedControlFlow(cfg Config) map[string]any {
	if len(cfg.NamedFlows) == 0 {
		return nil
	}
	if raw := cfg.NamedFlows[strings.TrimSpace(cfg.ScenarioRef)]; len(raw) > 0 {
		return raw
	}
	if len(cfg.NamedFlows) == 1 {
		for _, raw := range cfg.NamedFlows {
			return raw
		}
	}
	return nil
}

func runScenarioWithFlow(cfg Config, user User, client *http.Client, steps []scenarioStep, phaseName string, keyManager *wireGuardKeyManager, workerPair *wireGuardKeyPair, accessPolicyLimiter <-chan time.Time, metricsCh chan<- StepMetric, debugOnce bool, rawFlow map[string]any, session *userSession) (bool, map[string]string) {
	if session == nil {
		session = &userSession{}
	}
	var ctx map[string]string
	if session.ready && session.ctx != nil {
		// Same virtual user, next iteration: keep the variables the login chain
		// produced (token, accessPolicy keys) so the loop body refreshes the
		// existing session instead of authenticating again.
		ctx = session.ctx
	} else {
		sessionID := newJMeterSessionID()
		ctx = map[string]string{
			"token":          user.Token,
			"preTicket":      user.PreTicket,
			"sessionId":      sessionID,
			"IP":             cfg.Host,
			"ControllerPort": strconv.Itoa(cfg.Port),
			"ipController":   net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)),
		}
		if keyManager != nil {
			pair, err := keyManager.Resolve(user, workerPair)
			if err != nil {
				fmt.Fprintf(os.Stderr, "wireguard key setup failed for user=%s devId=%s: %v\n", user.Username, user.DevID, err)
				return false, ctx
			}
			injectWireGuardContext(ctx, pair, keyManager.PeerPublicKey())
		}
	}
	isLoginPath := func(path string) bool {
		path = strings.ToLower(strings.TrimSpace(path))
		return strings.Contains(path, "/controller/authn/login")
	}
	isAccessPolicyPath := func(path string) bool {
		return strings.Contains(strings.ToLower(strings.TrimSpace(path)), "/strategy/accesspolicy")
	}
	isLogoutPath := func(path string) bool {
		return strings.Contains(strings.ToLower(strings.TrimSpace(path)), "/controller/authn/logout")
	}
	if debugOnce {
		fmt.Printf("[debug] start user=%s steps=%d\n", user.Username, len(steps))
	}

	runStep := func(step scenarioStep) error {
		if step.rateLimits != nil && step.rateKind != "" {
			step.rateLimits.Wait(step.rateKind)
		}
		if step.rateLimited && accessPolicyLimiter != nil {
			<-accessPolicyLimiter
		}
		appliedBindings := applyVariableBindings(step.variableBindings, ctx)
		if isAccessPolicyPath(step.path) && strings.TrimSpace(ctx["token"]) == "" {
			err := errors.New("accessPolicy blocked: current token is missing")
			invalidateSession(session, &ctx)
			m := StepMetric{Phase: phaseName, Step: step.name, User: user.Username, Success: false, ErrorType: "token_lifecycle", ErrorMsg: err.Error(), At: time.Now()}
			metricsCh <- m
			return &stepFailureError{Step: step.name, Err: err}
		}
		if debugOnce {
			for _, b := range appliedBindings {
				fmt.Printf("[debug] bind %s<=%s\n", b.To, b.From)
			}
		}
		reqPayload := step.body(user, cfg, ctx)
		var requestPreview string
		if debugOnce {
			requestPreview = requestEvidence(step.method, cfg, step.path, step.headers, reqPayload)
		}
		if debugOnce {
			if bs, e := json.Marshal(reqPayload); e == nil {
				raw := string(bs)
				if len(raw) > 1800 {
					raw = raw[:1800] + "...(truncated)"
				}
				fmt.Printf("[debug] request step=%s method=%s path=%s body=%s\n", step.name, step.method, step.path, raw)
			}
		}
		start := time.Now()
		var resp APIResponse
		var status int
		var rawResponse string
		var err error
		attempts := retryAttemptsForConfig(cfg)
		for attempt := 0; attempt < attempts; attempt++ {
			resp, status, rawResponse, err = doRequest(
				client,
				cfg,
				step.method,
				step.path,
				step.headers,
				reqPayload,
				step.successCodes,
				step.skipBusinessCodeChk,
			)
			retryable := shouldRetryUserContextRequest(cfg, status, err)
			if !retryable && strings.TrimSpace(cfg.UserContextOutput) == "" {
				retryable = shouldRetryTransientRequest(status, err)
			}
			if err == nil || attempt+1 >= attempts || !retryable {
				break
			}
			backoff := userContextRetryDelay
			if strings.TrimSpace(cfg.UserContextOutput) == "" {
				backoff = cfg.TransientRetryBackoff
				if backoff <= 0 {
					backoff = 250 * time.Millisecond
				}
			}
			wait := time.Duration(attempt+1) * backoff
			if wait > 2*time.Second {
				wait = 2 * time.Second
			}
			time.Sleep(wait)
		}
		latency := time.Since(start)

		m := StepMetric{
			Phase:      phaseName,
			Step:       step.name,
			User:       user.Username,
			Success:    err == nil,
			LatencyMs:  latency.Milliseconds(),
			StatusCode: status,
			At:         time.Now(),
			Duration:   latency,
		}
		if err != nil {
			if requestPreview == "" {
				requestPreview = requestEvidence(step.method, cfg, step.path, step.headers, reqPayload)
			}
			m.ErrorMsg = err.Error()
			m.ErrorType = classifyError(err)
			m.Request = requestPreview
			m.Response = trimEvidence(rawResponse, 4000)
			if debugOnce {
				fmt.Printf("[debug] step=%s fail status=%d err=%s\n", step.name, status, err.Error())
			}
			metricsCh <- m
			if shouldInvalidateSessionOnError(err) {
				invalidateSession(session, &ctx)
			}
			// The current token lifecycle must stop even when a scenario marks the
			// failed step continueOnFailure; otherwise a stale token can reach
			// accessPolicy after logout/re-login and recreate the server-side race.
			return &stepFailureError{Step: step.name, Err: err}
		}
		before := map[string]string{}
		if debugOnce {
			for k, v := range ctx {
				before[k] = v
			}
		}
		if step.after != nil {
			step.after(resp, ctx)
			if isLoginPath(step.path) && strings.TrimSpace(ctx["token"]) != "" {
				session.tokenGeneration++
			}
		}
		if isLogoutPath(step.path) {
			delete(ctx, "token")
			session.tokenGeneration++
		}
		if isAccessPolicyStep(step) {
			if !applyAccessPolicyWireGuardContext(resp, cfg, ctx) && debugOnce {
				fmt.Printf("[debug] accessPolicy returned no usable wireguard data: dataCenterList/vip4/allowIps missing or empty\n")
			}
		}
		if debugOnce {
			msg := strings.TrimSpace(resp.Message)
			if msg == "" {
				msg = strings.TrimSpace(resp.Msg)
			}
			fmt.Printf("[debug] step=%s ok status=%d code=%v msg=%s\n", step.name, status, resp.Code, msg)
			debugResp := map[string]any{
				"code":    resp.Code,
				"message": resp.Message,
				"msg":     resp.Msg,
				"data":    resp.Data,
			}
			if bs, e := json.Marshal(debugResp); e == nil {
				raw := string(bs)
				if len(raw) > 1800 {
					raw = raw[:1800] + "...(truncated)"
				}
				fmt.Printf("[debug] response step=%s body=%s\n", step.name, raw)
			}
			for k, v := range ctx {
				if ov, ok := before[k]; !ok || ov != v {
					fmt.Printf("[debug] extract %s=%s\n", k, v)
				}
			}
		}
		metricsCh <- m
		return nil
	}
	if len(rawFlow) > 0 {
		root, _, err := flow.FromScenario(map[string]any{"flow": rawFlow})
		if err != nil {
			reportFlowFailure(metricsCh, phaseName, "flow_parse", err)
			return false, ctx
		}
		executor := &flow.Executor{Condition: func(expression string) (bool, error) {
			return evaluateFlowCondition(ctx, expression)
		}, Action: func(_ context.Context, node flow.Node, _ int) error {
			step, err := controlStepForFlowAction(node.Action, steps)
			if err != nil {
				return err
			}
			return runStep(step)
		}}
		// Carry the once-set across iterations of the same virtual user so a
		// "once" login group runs exactly once per user, not once per loop pass.
		if session.once != nil {
			executor.RestoreOnce(session.once)
		}
		if err := executor.Execute(context.Background(), root); err != nil {
			// Step failures already produced their own StepMetric above; only
			// flow-level errors with no step sample need the extra record, or a
			// single failed request would be counted twice.
			if !isStepFailure(err) {
				reportFlowFailure(metricsCh, phaseName, "flow_execute", err)
			}
			return false, ctx
		}
		session.ctx, session.once, session.ready = ctx, executor.OnceSet(), true
		return true, ctx
	}
	for _, step := range steps {
		if err := runStep(step); err != nil {
			return false, ctx
		}
	}
	return true, ctx
}

// reportFlowFailure makes a flow-level parse/execute error visible in the run
// metrics. Before this, both branches returned false without emitting a
// StepMetric, so a mis-parsed flow produced a 0% error rate and the caller
// could not tell "no flow" from "flow silently ignored".
func reportFlowFailure(metricsCh chan<- StepMetric, phaseName, step string, err error) {
	if metricsCh == nil {
		return
	}
	metricsCh <- StepMetric{
		Phase:     phaseName,
		Step:      step,
		Success:   false,
		ErrorType: "flow_error",
		ErrorMsg:  err.Error(),
		At:        time.Now(),
	}
}

func shouldRetryUserContextRequest(cfg Config, status int, err error) bool {
	if strings.TrimSpace(cfg.UserContextOutput) == "" || err == nil {
		return false
	}
	return status == 0 || status >= http.StatusInternalServerError
}

// evaluateFlowCondition supports the intentionally small expression grammar used
// by the editor: variable presence, "name == value", and "name != value".
func evaluateFlowCondition(vars map[string]string, expression string) (bool, error) {
	expression = strings.TrimSpace(expression)
	for _, operator := range []string{"!=", "=="} {
		if parts := strings.SplitN(expression, operator, 2); len(parts) == 2 {
			key := strings.TrimSpace(parts[0])
			want := strings.Trim(strings.TrimSpace(parts[1]), "\"'")
			if key == "" {
				return false, errors.New("condition variable is empty")
			}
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
	return strings.TrimSpace(vars[expression]) != "", nil
}

func controlStepForFlowAction(action map[string]any, steps []scenarioStep) (scenarioStep, error) {
	ref := ""
	for _, key := range []string{"step", "interface", "interface_id", "interfaceId", "name", "action"} {
		if value, ok := action[key].(string); ok && strings.TrimSpace(value) != "" {
			ref = strings.TrimSpace(value)
			break
		}
	}
	for _, step := range steps {
		if step.name == ref || step.interfaceRef == ref {
			return step, nil
		}
	}
	if ref == "" {
		return scenarioStep{}, errors.New("control flow action requires step or interface reference")
	}
	return scenarioStep{}, fmt.Errorf("control flow references unknown step %q", ref)
}

type scenarioStep struct {
	name                string
	interfaceRef        string
	method              string
	path                string
	headers             map[string]string
	body                func(User, Config, map[string]string) any
	after               func(APIResponse, map[string]string)
	rateLimited         bool
	successCodes        map[string]struct{}
	continueOnFailure   bool
	skipBusinessCodeChk bool
	rateKind            string
	rateLimits          *requestRateLimitSet
	variableBindings    []scenarioStepBinding
}

func buildScenarioSteps(cfg Config) []scenarioStep {
	if len(cfg.CustomSteps) > 0 {
		return cfg.CustomSteps
	}
	base := []scenarioStep{
		{
			name:   "authInfo",
			method: http.MethodPost,
			path:   "/controller/authn/authInfo",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyAuthInfo(user, cfg, s)
			},
		},
		{
			name:   "mfa",
			method: http.MethodPost,
			path:   "/controller/authn/mfa",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyMFA(user, cfg, s)
			},
			after: func(resp APIResponse, ctx map[string]string) {
				if v := extractString(resp.Data, "preTicket"); v != "" {
					ctx["preTicket"] = v
				}
			},
		},
		{
			name:   "login",
			method: http.MethodPost,
			path:   "/controller/authn/login",
			body: func(user User, cfg Config, s map[string]string) any {
				return bodyLogin(user, cfg, s)
			},
			after: func(resp APIResponse, ctx map[string]string) {
				if v := extractString(resp.Data, "token"); v != "" {
					ctx["token"] = v
				}
			},
		},
	}
	if cfg.Scenario == ScenarioAuthChain {
		return base
	}
	return append(base, scenarioStep{
		name:        "accessPolicy",
		method:      http.MethodPost,
		path:        "/controller/strategy/accessPolicy",
		rateLimited: true,
		body: func(user User, cfg Config, s map[string]string) any {
			return bodyAccessPolicy(user, cfg, s)
		},
	})
}

func bodyAuthInfo(u User, cfg Config, ctx map[string]string) any {
	return map[string]any{
		"riskData": buildControlRiskData(u, cfg),
		"extData": map[string]any{
			"sessionId": ctx["sessionId"],
		},
	}
}

func bodyMFA(u User, cfg Config, ctx map[string]string) any {
	return map[string]any{
		"riskData": buildControlRiskData(u, cfg),
		"extData": map[string]any{
			"authType":  u.AuthType,
			"sessionId": ctx["sessionId"],
			"token":     "",
			"principal": u.Username,
		},
	}
}

func bodyLogin(u User, cfg Config, ctx map[string]string) any {
	return map[string]any{
		"riskData": buildControlRiskData(u, cfg),
		"extData": map[string]any{
			"token":        "",
			"isSecondAuth": u.IsSecondAuthValue(),
			"authn": map[string]any{
				"authType":  u.AuthType,
				"preTicket": ctx["preTicket"],
				"credentials": map[string]any{
					"code": u.Code,
				},
			},
			"devInfoExt": map[string]any{
				"cpuArchitecture": u.CPUArchitecture,
				"brandName":       u.BrandName,
				"brandModel":      u.BrandModel,
			},
		},
	}
}

func bodyAccessPolicy(u User, cfg Config, ctx map[string]string) any {
	return map[string]any{
		"riskData": buildControlRiskData(u, cfg),
		"extData": map[string]any{
			"token":  ctx["token"],
			"pubkey": firstNonEmpty(ctx["PublicKey"], ctx["publicKey"], ctx["wireguard_public_key"]),
		},
	}
}

func isAccessPolicyStep(step scenarioStep) bool {
	return strings.Contains(strings.ToLower(step.path), "/strategy/accesspolicy")
}

func applyAccessPolicyWireGuardContext(resp APIResponse, cfg Config, ctx map[string]string) bool {
	if ctx == nil {
		return false
	}
	dc, ok := firstAccessPolicyDataCenter(resp)
	if !ok {
		return false
	}
	if value := extractStringFromMap(dc, "l4gwPubkey"); value != "" {
		setWireGuardContextAliases(ctx, "peer_public_key", value)
	}
	if value := extractStringFromMap(dc, "vip4"); value != "" {
		setWireGuardContextAliases(ctx, "address", value)
	}
	if value := extractStringFromMap(dc, "l4gwVip"); value != "" {
		setWireGuardContextAliases(ctx, "gateway_tunnel_ip", value)
	}
	if value := extractStringFromMap(dc, "MTU"); value != "" {
		setWireGuardContextAliases(ctx, "mtu", value)
	}
	if value := joinStringList(dc["allowIps"]); value != "" {
		setWireGuardContextAliases(ctx, "allowed_ips", value)
	}
	if value := joinStringList(dc["dnsServers"]); value != "" {
		setWireGuardContextAliases(ctx, "dns", value)
	}
	if endpoint := resolveWireGuardEndpoint(cfg); endpoint != "" {
		setWireGuardContextAliases(ctx, "endpoint", endpoint)
	}
	return hasUsableWireGuardContext(ctx)
}

func firstAccessPolicyDataCenter(resp APIResponse) (map[string]any, bool) {
	raw := findValueByKey(resp.Data, "dataCenterList")
	if raw == nil {
		return nil, false
	}
	items, ok := raw.([]any)
	if !ok || len(items) == 0 {
		return nil, false
	}
	dc, ok := items[0].(map[string]any)
	return dc, ok
}

func extractStringFromMap(m map[string]any, key string) string {
	value, ok := m[key]
	if !ok || value == nil {
		return ""
	}
	switch v := value.(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		if v == float64(int64(v)) {
			return fmt.Sprintf("%d", int64(v))
		}
		return fmt.Sprintf("%g", v)
	case int:
		return fmt.Sprintf("%d", v)
	case int64:
		return fmt.Sprintf("%d", v)
	default:
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
}

func normalizeListContextValue(raw any) string {
	switch value := raw.(type) {
	case []any, []string:
		return joinStringList(value)
	case string:
		text := strings.TrimSpace(value)
		if strings.HasPrefix(text, "[") {
			var parsed any
			if err := json.Unmarshal([]byte(text), &parsed); err == nil {
				return joinStringList(parsed)
			}
		}
	}
	return ""
}
func joinStringList(raw any) string {
	switch items := raw.(type) {
	case []any:
		out := make([]string, 0, len(items))
		for _, item := range items {
			value := strings.TrimSpace(fmt.Sprintf("%v", item))
			if value != "" {
				out = append(out, value)
			}
		}
		return strings.Join(out, ",")
	case []string:
		out := make([]string, 0, len(items))
		for _, item := range items {
			if value := strings.TrimSpace(item); value != "" {
				out = append(out, value)
			}
		}
		return strings.Join(out, ",")
	case string:
		return strings.TrimSpace(items)
	default:
		return ""
	}
}

func resolveWireGuardEndpoint(cfg Config) string {
	if endpoint := strings.TrimSpace(cfg.WireGuardEndpoint); endpoint != "" {
		return endpoint
	}
	host := strings.TrimSpace(cfg.Host)
	if host == "" {
		return ""
	}
	return fmt.Sprintf("%s:60002", host)
}

func setWireGuardContextAliases(ctx map[string]string, name, value string) {
	value = strings.TrimSpace(value)
	if value == "" {
		return
	}
	switch name {
	case "peer_public_key":
		ctx["wireguard_peer_public_key"] = value
		ctx["wg_peer_public_key"] = value
		ctx["peer_public_key"] = value
	case "address":
		ctx["wireguard_address"] = value
		ctx["wg_address"] = value
		ctx["tunnel_address"] = value
		ctx["address"] = value
	case "gateway_tunnel_ip":
		ctx["wireguard_gateway_tunnel_ip"] = value
		ctx["wg_gateway_tunnel_ip"] = value
		ctx["gateway_tunnel_ip"] = value
	case "mtu":
		ctx["wireguard_mtu"] = value
		ctx["wg_mtu"] = value
		ctx["mtu"] = value
	case "allowed_ips":
		ctx["wireguard_allowed_ips"] = value
		ctx["wg_allowed_ips"] = value
		ctx["allowed_ips"] = value
	case "dns":
		ctx["wireguard_dns"] = value
		ctx["wg_dns"] = value
		ctx["dns"] = value
	case "endpoint":
		ctx["wireguard_endpoint"] = value
		ctx["wg_endpoint"] = value
		ctx["endpoint"] = value
	}
}

func buildControlRiskData(u User, cfg Config) map[string]any {
	return map[string]any{
		"ipPrivate":    u.IPPrivate,
		"ipController": fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
		"ipPublic":     u.IPPublic,
		"userId":       u.Username,
		"agentVersion": u.AgentVersion,
		"devId":        u.DevID,
		"devInfo": map[string]any{
			"osVersion": u.OSVersion,
			"osName":    u.OSName,
			"os":        u.OS,
			"devType":   u.DevType,
			"devName":   u.DevName,
			"brand":     u.Brand,
			"isRoot":    u.IsRoot,
			"mac":       u.Mac,
		},
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func buildRiskData(u User, cfg Config) any {
	risk := buildControlRiskData(u, cfg)
	risk["brandName"] = u.BrandName
	risk["brandModel"] = u.BrandModel
	risk["osType"] = u.OSTypeDetails
	return risk
}

func doPOST(client *http.Client, cfg Config, path string, headers map[string]string, body any) (APIResponse, int, string, error) {
	return doRequestWithHTTPFallback(client, cfg, http.MethodPost, path, headers, body, nil, false)
}

func doRequest(client *http.Client, cfg Config, method, path string, headers map[string]string, body any, successCodes map[string]struct{}, skipBusinessCode bool) (APIResponse, int, string, error) {
	return doRequestWithHTTPFallback(client, cfg, method, path, headers, body, successCodes, skipBusinessCode)
}

func doRequestWithHTTPFallback(client *http.Client, cfg Config, method, path string, headers map[string]string, body any, successCodes map[string]struct{}, skipBusinessCode bool) (APIResponse, int, string, error) {
	body = coerceStructuredBody(body, headers)
	body = normalizeRequestBody(path, body)
	var bodyReader io.Reader
	if body != nil {
		bs, err := json.Marshal(body)
		if err != nil {
			return APIResponse{}, 0, "", err
		}
		bodyReader = bytes.NewReader(bs)
	}

	url := fmt.Sprintf("https://%s:%d%s", cfg.Host, cfg.Port, path)
	req, err := http.NewRequest(method, url, bodyReader)
	if err != nil {
		return APIResponse{}, 0, "", err
	}

	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := doRequestWithTransportFallback(client, cfg, req, body)
	if err != nil {
		return APIResponse{}, 0, "", err
	}
	defer resp.Body.Close()
	respBody, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		return APIResponse{}, resp.StatusCode, string(respBody), readErr
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if successCodes != nil {
			if _, ok := successCodes[strconv.Itoa(resp.StatusCode)]; ok {
				// Continue
			} else {
				return APIResponse{}, resp.StatusCode, string(respBody), fmt.Errorf("http status %d", resp.StatusCode)
			}
		} else {
			return APIResponse{}, resp.StatusCode, string(respBody), fmt.Errorf("http status %d", resp.StatusCode)
		}
	}

	var apiResp APIResponse
	if err := json.Unmarshal(respBody, &apiResp); err != nil {
		return APIResponse{}, resp.StatusCode, string(respBody), err
	}

	if !skipBusinessCode {
		codeStr := strings.TrimSpace(fmt.Sprintf("%v", apiResp.Code))
		if codeStr != "0" && codeStr != "200" {
			if successCodes != nil {
				if _, ok := successCodes[codeStr]; !ok {
					return apiResp, resp.StatusCode, string(respBody), fmt.Errorf("business code %s: %s", codeStr, apiFailureDetail(apiResp, respBody))
				}
			} else {
				return apiResp, resp.StatusCode, string(respBody), fmt.Errorf("business code %s: %s", codeStr, apiFailureDetail(apiResp, respBody))
			}
		}
	}

	return apiResp, resp.StatusCode, string(respBody), nil
}

func doRequestWithTransportFallback(client *http.Client, cfg Config, req *http.Request, body any) (*http.Response, error) {
	resp, err := client.Do(req)
	if err == nil || !isQUICTransportFailure(err) {
		return resp, err
	}
	connectionStats.quicFailures.Add(1)

	// Some customer networks forward TCP/443 but drop or mishandle QUIC
	// packets to the same endpoint. The SDP control endpoint advertises both
	// transports, so retry only QUIC handshakes/idle timeouts over HTTP/1.1.
	tlsConfig := &tls.Config{InsecureSkipVerify: cfg.Insecure} //nolint:gosec // Internal test endpoints use self-signed certificates.
	transport := &http.Transport{
		TLSClientConfig:   tlsConfig,
		DisableKeepAlives: cfg.Mode == ModeNewConnection,
	}
	defer transport.CloseIdleConnections()
	fallbackClient := &http.Client{Transport: transport, Timeout: cfg.Timeout}
	connectionStats.http1Fallbacks.Add(1)
	fallbackReq, err := cloneRequest(req, body)
	if err != nil {
		return nil, err
	}
	connectionStats.reconnectAttempts.Add(1)
	resp, err = fallbackClient.Do(fallbackReq)
	if err == nil {
		connectionStats.reconnectSuccess.Add(1)
	}
	return resp, err
}

func cloneRequest(req *http.Request, body any) (*http.Request, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(encoded)
	}
	clone, err := http.NewRequest(req.Method, req.URL.String(), reader)
	if err != nil {
		return nil, err
	}
	clone.Header = req.Header.Clone()
	return clone, nil
}

func isQUICTransportFailure(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "timeout: no recent network activity") ||
		strings.Contains(message, "handshake timeout") ||
		strings.Contains(message, "no recent network activity")
}

func requestEvidence(method string, cfg Config, path string, headers map[string]string, body any) string {
	url := fmt.Sprintf("https://%s:%d%s", cfg.Host, cfg.Port, path)
	return compactJSONForLog(map[string]any{
		"method":  method,
		"url":     url,
		"headers": headers,
		"body":    body,
	}, 4000)
}

func trimEvidence(value string, max int) string {
	return limitString(value, max)
}

func apiFailureDetail(resp APIResponse, raw []byte) string {
	parts := make([]string, 0, 3)
	if msg := strings.TrimSpace(resp.Message); msg != "" {
		parts = append(parts, "message="+msg)
	}
	if msg := strings.TrimSpace(resp.Msg); msg != "" && msg != strings.TrimSpace(resp.Message) {
		parts = append(parts, "msg="+msg)
	}
	if resp.Data != nil {
		if b, err := json.Marshal(resp.Data); err == nil {
			parts = append(parts, "data="+limitString(string(b), 800))
		}
	}
	if len(parts) == 0 {
		parts = append(parts, "raw="+limitString(string(raw), 800))
	}
	return strings.Join(parts, " | ")
}

func limitString(s string, max int) string {
	s = strings.TrimSpace(s)
	if max <= 0 || len(s) <= max {
		return s
	}
	if max <= 3 {
		return s[:max]
	}
	return s[:max-3] + "..."
}

func coerceStructuredBody(body any, headers map[string]string) any {
	if !isJSONBody(headers) {
		return body
	}
	return coerceJSONLikeDeep(body, 0)
}

func isJSONBody(headers map[string]string) bool {
	if len(headers) == 0 {
		return true
	}
	for k, v := range headers {
		if strings.EqualFold(strings.TrimSpace(k), "Content-Type") {
			ct := strings.ToLower(strings.TrimSpace(v))
			return strings.Contains(ct, "application/json") || strings.Contains(ct, "+json")
		}
	}
	return true
}

func coerceJSONLikeDeep(v any, depth int) any {
	if depth > 6 {
		return v
	}
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, vv := range t {
			out[k] = coerceJSONLikeDeep(vv, depth+1)
		}
		return out
	case []any:
		out := make([]any, len(t))
		for i, vv := range t {
			out[i] = coerceJSONLikeDeep(vv, depth+1)
		}
		return out
	case string:
		trim := strings.TrimSpace(t)
		if trim == "" {
			return t
		}
		if strings.HasPrefix(trim, "{") || strings.HasPrefix(trim, "[") {
			var parsed any
			if err := json.Unmarshal([]byte(trim), &parsed); err == nil {
				return coerceJSONLikeDeep(parsed, depth+1)
			}
		}
		return t
	default:
		return v
	}
}

func enrichBodyWithUser(path string, body any, user User, cfg Config) any {
	m, ok := body.(map[string]any)
	if !ok || m == nil {
		return body
	}
	riskAny, ok := m["riskData"]
	if !ok {
		return body
	}
	risk, ok := riskAny.(map[string]any)
	if !ok || risk == nil {
		return body
	}
	if strings.TrimSpace(asString(risk["ipController"])) == "" || strings.TrimSpace(asString(risk["ipController"])) == ":" {
		risk["ipController"] = fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)
	}
	if _, exists := risk["devInfo"]; !exists {
		risk["devInfo"] = map[string]any{
			"osVersion": user.OSVersion,
			"osName":    user.OSName,
			"os":        user.OS,
			"devType":   user.DevType,
			"devName":   user.DevName,
			"brand":     user.Brand,
			"isRoot":    user.IsRoot,
			"mac":       user.Mac,
		}
	}
	_ = path
	m["riskData"] = risk
	return m
}

func normalizeRequestBody(path string, body any) any {
	m, ok := body.(map[string]any)
	if !ok || m == nil {
		return body
	}
	riskAny, ok := m["riskData"]
	if !ok {
		return body
	}
	risk, ok := riskAny.(map[string]any)
	if !ok || risk == nil {
		return body
	}

	// Compatibility shim: older templates may omit riskData.devInfo,
	// but backend validator requires it for auth chain APIs.
	if _, exists := risk["devInfo"]; !exists {
		risk["devInfo"] = map[string]any{
			"osVersion": asString(risk["osVersion"]),
			"osName":    asString(risk["osName"]),
			"os":        asString(risk["os"]),
			"devType":   asString(risk["devType"]),
			"devName":   asString(risk["devName"]),
			"brand":     asString(risk["brand"]),
			"isRoot":    asString(risk["isRoot"]),
			"mac":       asString(risk["mac"]),
		}
	}

	// If ipController was rendered to ":", rebuild from host/port fields if possible.
	if v := strings.TrimSpace(asString(risk["ipController"])); v == ":" || v == "" {
		host := strings.TrimSpace(asString(risk["host"]))
		port := strings.TrimSpace(asString(risk["port"]))
		if host != "" && port != "" {
			risk["ipController"] = host + ":" + port
		}
	}

	_ = path
	m["riskData"] = risk
	return m
}

func asString(v any) string {
	if v == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprintf("%v", v))
}

func classifyError(err error) string {
	msg := strings.ToLower(err.Error())
	if i := strings.Index(msg, "business code "); i >= 0 {
		code := strings.TrimSpace(msg[i+len("business code "):])
		if j := strings.Index(code, ":"); j >= 0 {
			code = strings.TrimSpace(code[:j])
		}
		if code != "" {
			return "biz_" + code
		}
	}
	switch {
	case strings.Contains(msg, "no recent network activity"),
		strings.Contains(msg, "handshake timeout"),
		strings.Contains(msg, "connection reset"),
		strings.Contains(msg, "eof"):
		return "quic_transport"
	case strings.Contains(msg, "http status 429"), strings.Contains(msg, "rate limit"):
		return "rate_limited"
	case strings.Contains(msg, "timeout"):
		return "timeout"
	case strings.Contains(msg, "connection refused"):
		return "connection_refused"
	case strings.Contains(msg, "tls"):
		return "tls_error"
	default:
		return "other"
	}
}

func extractString(data any, key string) string {
	if m, ok := data.(map[string]any); ok {
		if v, ok := m[key]; ok {
			return strings.TrimSpace(fmt.Sprintf("%v", v))
		}
	}
	if v := findValueByKey(data, key); v != nil {
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
	return ""
}

func newJMeterSessionID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%x", b)
}

func buildLatencyStats(group clientruntime.GroupSnapshot, basis string) LatencyStats {
	return LatencyStats{
		Basis: basis, Samples: int(group.Count), AvgMs: clientruntime.AvgMs(group),
		P50Ms: clientruntime.PercentileMs(group, .50), P90Ms: clientruntime.PercentileMs(group, .90),
		P95Ms: clientruntime.PercentileMs(group, .95), P99Ms: clientruntime.PercentileMs(group, .99),
		MaxMs: clientruntime.PercentileMs(group, 1),
	}
}

func hideInsufficientPercentiles(stats LatencyStats) LatencyStats {
	if stats.Samples < 20 {
		stats.P95Ms = 0
		stats.P99Ms = 0
	}
	return stats
}

func buildLatencyHistogram(group clientruntime.GroupSnapshot) LatencyHistogram {
	bounds := clientruntime.LatencyBucketBounds()
	buckets := make([]LatencyBucket, len(bounds))
	for i, bound := range bounds {
		buckets[i] = LatencyBucket{LE: int(bound), Count: int(group.Histogram[strconv.FormatInt(bound, 10)])}
	}
	return LatencyHistogram{Unit: "ms", Buckets: buckets, OverflowCount: int(group.Histogram["+Inf"])}
}

// buildSummary remains as a small compatibility entry point for focused tests.
// Production runs aggregate each metric as it arrives and call buildSummaryFromSnapshot.
func buildSummary(cfg Config, start, end time.Time, metrics []StepMetric) Summary {
	accumulator := newLoadMetricAccumulator(cfg, start)
	for _, metric := range metrics {
		accumulator.add(metric)
	}
	return buildSummaryFromSnapshot(cfg, start, end, accumulator.snapshot())
}

func buildSummaryFromSnapshot(cfg Config, start, end time.Time, metrics loadMetricSnapshot) Summary {
	elapsedSec := end.Sub(start).Seconds()
	if elapsedSec <= 0 {
		elapsedSec = 0.001
	}
	stepAgg := make(map[string]StepAgg, len(metrics.all.Groups))
	for name, allGroup := range metrics.all.Groups {
		successGroup := metrics.success.Groups[name]
		successLatency := hideInsufficientPercentiles(buildLatencyStats(successGroup, "successful_samples"))
		step := StepAgg{
			Count: int(allGroup.Count), Success: int(allGroup.Success), Fail: int(allGroup.Fail),
			RPS:            float64(allGroup.Count) / elapsedSec,
			LatencySuccess: successLatency, LatencyAllTimed: buildLatencyStats(allGroup, "all_timed_samples"),
			LatencyHistogramSuccess: buildLatencyHistogram(successGroup), LatencyHistogramAllTimed: buildLatencyHistogram(allGroup),
			P50Ms: successLatency.P50Ms, AvgMs: successLatency.AvgMs, P95Ms: successLatency.P95Ms, P99Ms: successLatency.P99Ms,
		}
		if allGroup.Count > 0 {
			step.SuccessRate = float64(allGroup.Success) / float64(allGroup.Count)
		}
		stepAgg[name] = step
	}

	overallAll := mergeSnapshotGroups(metrics.all.Groups)
	overallSuccess := mergeSnapshotGroups(metrics.success.Groups)
	overallSuccessLatency := hideInsufficientPercentiles(buildLatencyStats(overallSuccess, "successful_samples"))
	successRate := 0.0
	if metrics.all.Total > 0 {
		successRate = float64(metrics.all.Success) / float64(metrics.all.Total)
	}
	return Summary{
		Config: ConfigView{
			Host:                     cfg.Host,
			Port:                     cfg.Port,
			PublicKey:                cfg.PublicKey,
			WireGuardKeyStrategy:     string(cfg.WireGuardKeyStrategy),
			WireGuardPeerPublicKey:   cfg.WireGuardPeerPublicKey,
			WireGuardEndpoint:        resolveWireGuardEndpoint(cfg),
			CSVPath:                  cfg.CSVPath,
			DurationSec:              effectiveDurationSec(cfg),
			Iterations:               cfg.Iterations,
			Concurrency:              effectivePeakConcurrency(cfg),
			TimeoutMs:                cfg.Timeout.Milliseconds(),
			Mode:                     cfg.Mode,
			Scenario:                 cfg.Scenario,
			InsecureTLS:              cfg.Insecure,
			AccessPolicyRPS:          cfg.AccessPolicyRPS,
			GlobalRPS:                cfg.GlobalRPS,
			LoginRPS:                 cfg.LoginRPS,
			LogoutRPS:                cfg.LogoutRPS,
			RefreshRPS:               cfg.RefreshRPS,
			IdentityCloneLimit:       cfg.IdentityCloneLimit,
			TransientRetryAttempts:   cfg.TransientRetryAttempts,
			TransientRetryBackoffMs:  cfg.TransientRetryBackoff.Milliseconds(),
			ClientGuardMaxHeapMB:     cfg.ClientGuardMaxHeapMB,
			ClientGuardMaxGoroutines: cfg.ClientGuardMaxGoroutines,
			PerWorkerTransport:       cfg.PerWorkerTransport,
			ScenarioFile:             cfg.ScenarioFile,
			StepCount:                len(scenarioStepsForRun(cfg, "")),
			PhaseCount:               len(resolvePhases(cfg)),
			TargetDurationSec:        effectiveDurationSec(cfg),
		},
		RunStartedAt:             start,
		RunEndedAt:               end,
		ElapsedSec:               elapsedSec,
		TotalSteps:               int(metrics.all.Total),
		SuccessfulSteps:          int(metrics.all.Success),
		FailedSteps:              int(metrics.all.Fail),
		SuccessRate:              successRate,
		OverallRPS:               float64(metrics.all.Total) / elapsedSec,
		OverallP50Ms:             overallSuccessLatency.P50Ms,
		OverallAvgMs:             overallSuccessLatency.AvgMs,
		OverallP95Ms:             overallSuccessLatency.P95Ms,
		OverallP99Ms:             overallSuccessLatency.P99Ms,
		Steps:                    stepAgg,
		LoadStages:               buildLoadStageSummariesFromSnapshot(cfg, metrics, elapsedSec),
		ErrorTypeCounter:         metrics.errorTypes,
		PerStepErrors:            metrics.perStepErrors,
		ErrorMsgCounter:          metrics.errorMessages,
		PerStepErrorMsgs:         metrics.perStepErrorMsgs,
		FailureSamples:           failureSamplesFromSnapshot(metrics.all.FailureSamples),
		LatencySuccess:           overallSuccessLatency,
		LatencyAllTimed:          buildLatencyStats(overallAll, "all_timed_samples"),
		LatencyHistogramSuccess:  buildLatencyHistogram(overallSuccess),
		LatencyHistogramAllTimed: buildLatencyHistogram(overallAll),
		TargetDurationSec:        effectiveDurationSec(cfg),
		ConfiguredConcurrency:    cfg.Concurrency,
	}
}

func buildLoadStageSummaries(cfg Config, metrics []StepMetric, started time.Time, elapsedSec float64) []LoadStageSummary {
	accumulator := newLoadMetricAccumulator(cfg, started)
	for _, metric := range metrics {
		accumulator.add(metric)
	}
	return buildLoadStageSummariesFromSnapshot(cfg, accumulator.snapshot(), elapsedSec)
}

func buildLoadStageSummariesFromSnapshot(cfg Config, metrics loadMetricSnapshot, elapsedSec float64) []LoadStageSummary {
	type stageDefinition struct {
		key         string
		name        string
		durationSec int
		concurrency int
		scenarioRef string
	}
	stages := []stageDefinition{}
	if cfg.LoadPlan != nil {
		for _, stage := range cfg.LoadPlan.Stages {
			stages = append(stages, stageDefinition{
				key: stage.ID, name: stage.Name, durationSec: int((stage.Transition + stage.Hold).Seconds()), concurrency: stage.TargetConcurrency,
			})
		}
	} else {
		for _, phase := range resolvePhases(cfg) {
			stages = append(stages, stageDefinition{
				key: phase.Name, name: phase.Name, durationSec: int(phase.Duration.Seconds()), concurrency: phase.Concurrency, scenarioRef: phase.ScenarioRef,
			})
		}
	}
	if len(stages) == 0 {
		return nil
	}
	out := make([]LoadStageSummary, 0, len(stages))
	for _, stage := range stages {
		allGroup := metrics.stageAll.Groups[stage.key]
		successGroup := metrics.stageSuccess.Groups[stage.key]
		stageElapsed := float64(stage.durationSec)
		if stageElapsed <= 0 {
			stageElapsed = elapsedSec
		}
		successRate := 0.0
		if allGroup.Count > 0 {
			successRate = float64(allGroup.Success) / float64(allGroup.Count)
		}
		successLatency := hideInsufficientPercentiles(buildLatencyStats(successGroup, "successful_samples"))
		out = append(out, LoadStageSummary{
			Name:                     stage.name,
			DurationSec:              stage.durationSec,
			Concurrency:              stage.concurrency,
			ScenarioRef:              stage.scenarioRef,
			TotalSteps:               int(allGroup.Count),
			Success:                  int(allGroup.Success),
			Fail:                     int(allGroup.Fail),
			SuccessRate:              successRate,
			RPS:                      float64(allGroup.Count) / stageElapsed,
			AvgMs:                    successLatency.AvgMs,
			P95Ms:                    successLatency.P95Ms,
			P99Ms:                    successLatency.P99Ms,
			LatencySuccess:           successLatency,
			LatencyAllTimed:          buildLatencyStats(allGroup, "all_timed_samples"),
			LatencyHistogramSuccess:  buildLatencyHistogram(successGroup),
			LatencyHistogramAllTimed: buildLatencyHistogram(allGroup),
		})
	}
	return out
}

func mergeSnapshotGroups(groups map[string]clientruntime.GroupSnapshot) clientruntime.GroupSnapshot {
	values := make([]clientruntime.GroupSnapshot, 0, len(groups))
	for _, group := range groups {
		values = append(values, group)
	}
	return clientruntime.MergeGroups(values...)
}

func failureSamplesFromSnapshot(items []map[string]any) []FailureSample {
	result := make([]FailureSample, 0, len(items))
	for _, item := range items {
		sample := FailureSample{}
		sample.At, _ = item["at"].(time.Time)
		sample.User, _ = item["user"].(string)
		sample.Step, _ = item["step"].(string)
		sample.StatusCode, _ = item["status_code"].(int)
		sample.ErrorType, _ = item["error_type"].(string)
		sample.ErrorMsg, _ = item["error_msg"].(string)
		sample.Request, _ = item["request"].(string)
		sample.Response, _ = item["response"].(string)
		result = append(result, sample)
	}
	return result
}

func writeOutputs(dir string, summary Summary) error {
	return writeJSONAtomic(filepath.Join(dir, "summary.json"), summary)
}

func writeLiveSummary(dir string, summary Summary) error {
	if strings.TrimSpace(dir) == "" {
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	path := filepath.Join(dir, "live_summary.json")
	return writeJSONAtomic(path, summary)
}

func writeJSONAtomic(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.tmp-%d", path, time.Now().UnixNano())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	// Windows does not reliably replace an existing destination with Rename.
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err != nil {
		if writeErr := os.WriteFile(path, data, 0o644); writeErr == nil {
			_ = os.Remove(tmp)
			return nil
		}
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
