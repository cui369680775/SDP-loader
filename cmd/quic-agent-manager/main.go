package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"quic-loader/internal/agentgateway"
	"quic-loader/internal/apierr"
	"quic-loader/internal/assessment"
	"quic-loader/internal/license"
)

type Agent struct {
	ID                   string    `json:"id"`
	BaseURL              string    `json:"base_url"`
	Label                string    `json:"label"`
	Name                 string    `json:"name,omitempty"`
	DisplayName          string    `json:"display_name,omitempty"`
	Host                 string    `json:"host,omitempty"`
	AgentPort            int       `json:"agent_port,omitempty"`
	Status               string    `json:"status"`
	LastSeen             time.Time `json:"last_seen"`
	LastError            string    `json:"last_error,omitempty"`
	HealthFailures       int       `json:"health_failures,omitempty"`
	Version              string    `json:"version,omitempty"`
	BundleRevision       string    `json:"bundle_revision,omitempty"`
	BundleBuiltAt        string    `json:"bundle_built_at,omitempty"`
	UpdateAvailable      bool      `json:"update_available"`
	BundleMismatch       bool      `json:"bundle_mismatch,omitempty"`
	BundleMismatchReason string    `json:"bundle_mismatch_reason,omitempty"`
	AuthToken            string    `json:"auth_token,omitempty"`
	AuthConfigured       bool      `json:"auth_configured,omitempty"`
	// CredentialReset marks an Agent record whose AuthToken was cleared via
	// handleReverseCredentialReset (an explicit, authenticated administrator
	// action). It lets authorizeReverseAgent allow exactly this one Agent ID to
	// re-enroll without an enrollment token, without reopening that door for
	// every unknown agent_id -- see authorizeReverseAgent for why an empty
	// AuthToken can no longer mean "allow" by itself.
	CredentialReset       bool              `json:"credential_reset,omitempty"`
	DiskUsage             string            `json:"disk_usage"`
	Iperf3Available       bool              `json:"iperf3_available"`
	Iperf3Version         string            `json:"iperf3_version,omitempty"`
	Iperf3Path            string            `json:"iperf3_path,omitempty"`
	Iperf3Source          string            `json:"iperf3_source,omitempty"`
	Iperf3Error           string            `json:"iperf3_error,omitempty"`
	CategrafAvailable     bool              `json:"categraf_available,omitempty"`
	CategrafPath          string            `json:"categraf_path,omitempty"`
	CategrafFingerprint   string            `json:"categraf_fingerprint,omitempty"`
	CategrafError         string            `json:"categraf_error,omitempty"`
	PID                   int               `json:"pid,omitempty"`
	OS                    string            `json:"os,omitempty"`
	Arch                  string            `json:"arch,omitempty"`
	CPUNum                int               `json:"cpu_num,omitempty"`
	Goroutines            int               `json:"goroutines,omitempty"`
	UptimeSec             int64             `json:"uptime_sec,omitempty"`
	MemAllocMB            float64           `json:"mem_alloc_mb,omitempty"`
	MemSysMB              float64           `json:"mem_sys_mb,omitempty"`
	HostMetrics           map[string]any    `json:"host_metrics,omitempty"`
	Capacity              map[string]any    `json:"capacity,omitempty"`
	AgentValidity         map[string]any    `json:"agent_validity,omitempty"`
	JobsTotal             int               `json:"jobs_total,omitempty"`
	JobsRunning           int               `json:"jobs_running,omitempty"`
	BusinessLoader        bool              `json:"business_loader,omitempty"`
	BusinessLoaderPath    string            `json:"business_loader_path,omitempty"`
	NamespaceBusinessPool bool              `json:"namespace_business_pool,omitempty"`
	ClientRuntime         string            `json:"client_runtime,omitempty"`
	WGLoader              bool              `json:"wg_loader,omitempty"`
	WGLoaderPath          string            `json:"wg_loader_path,omitempty"`
	MixedJourney          bool              `json:"mixed_journey,omitempty"`
	RealBusiness          bool              `json:"real_business,omitempty"`
	NamespaceMode         bool              `json:"namespace_mode,omitempty"`
	IPCmdPath             string            `json:"ip_cmd_path,omitempty"`
	IPCmdError            string            `json:"ip_cmd_error,omitempty"`
	WGCmdPath             string            `json:"wg_cmd_path,omitempty"`
	WGCmdError            string            `json:"wg_cmd_error,omitempty"`
	Transport             string            `json:"transport,omitempty"`
	SSHHost               string            `json:"ssh_host,omitempty"`
	SSHPort               int               `json:"ssh_port,omitempty"`
	SSHUser               string            `json:"ssh_user,omitempty"`
	SSHPassword           string            `json:"ssh_password,omitempty"`
	SSHPrivateKey         string            `json:"ssh_private_key,omitempty"`
	SSHInstallDir         string            `json:"ssh_install_dir,omitempty"`
	SSHRemoteHost         string            `json:"ssh_remote_host,omitempty"`
	SSHRemotePort         int               `json:"ssh_remote_port,omitempty"`
	SSHLocalPort          int               `json:"ssh_local_port,omitempty"`
	SSHAutoReconnect      bool              `json:"ssh_auto_reconnect,omitempty"`
	SSHEnsureAgent        bool              `json:"ssh_ensure_agent,omitempty"`
	SSHUploadBundle       bool              `json:"ssh_upload_bundle,omitempty"`
	RemoteAgentURL        string            `json:"remote_agent_url,omitempty"`
	Capabilities          []string          `json:"capabilities,omitempty"`
	CapabilityStatus      map[string]any    `json:"capability_status,omitempty"`
	AllowedRoles          []string          `json:"allowed_roles,omitempty"`
	Labels                map[string]string `json:"labels,omitempty"`
	SessionID             string            `json:"session_id,omitempty"`
	SessionGeneration     int64             `json:"session_generation,omitempty"`
	// Local marks the synthetic entry for the Agent running on the Manager
	// host itself. It is not in s.agents and cannot be deployed, updated or
	// deleted; the GUI uses it to offer this node as a load generator.
	Local bool `json:"local,omitempty"`
}

type SSHTunnel struct {
	ID             string
	SSHHost        string
	SSHPort        int
	SSHUser        string
	LocalPort      int
	RemoteHost     string
	RemotePort     int
	AgentBaseURL   string
	DisplayName    string
	LastError      string
	StartedAt      time.Time
	listener       net.Listener
	client         *ssh.Client
	stop           chan struct{}
	stopOnce       sync.Once
	activeConnWait sync.WaitGroup
}

const reverseSessionStaleAfter = 90 * time.Second
const reverseStartupGracePeriod = 35 * time.Second

// defaultManagerPort is the control-plane port. 18081 is claimed by other
// daemons on hardened load hosts often enough that a failed bind looked like a
// broken release, so the default moved to an uncommon high port. Every code
// path that fills in a missing port must use this constant, not a literal.
const defaultManagerPort = 60443

type Server struct {
	mu                     sync.Mutex
	startedAt              time.Time
	agents                 map[string]Agent
	localWorkDir           string
	storePath              string
	localAgentBin          string
	localLoaderBin         string
	localBusinessLoaderBin string
	localSeedLoaderBin     string
	localAgentListen       string
	localAgentURL          string
	localRunWorkDir        string
	localAgentProcess      *os.Process
	localAgentTokenMu      sync.RWMutex
	localAgentToken        string
	bundleDir              string
	historyPath            string
	llmConfigPath          string
	knowledgeDir           string
	// analysisRemote relaxes the AI egress endpoints' loopback-only policy
	// (see rejectRemoteAnalysis). Default false: an exposed Manager port must
	// not hand out a way to repoint the LLM base_url or burn API credit.
	analysisRemote bool
	// reportCtx 缓存模板报告章节之间不变的证据上下文（见 report_context_cache.go）。
	reportCtxOnce       sync.Once
	reportCtx           *reportContextCache
	diagSessions        map[string]*diagSession
	diagMu              sync.Mutex
	historyMu           sync.RWMutex
	historyLoaded       bool
	historyCache        []map[string]any
	sshTunnels          map[string]*SSHTunnel
	categrafDeployments map[string]categrafDeployment
	reverseSessions     map[string]*reverseSession
	reversePending      map[string]chan agentgateway.CommandResult
	publicURL           string
	enrollmentToken     string
	iperfLeases         map[string]iperfLease
	licensePath         string
	licenseStatePath    string
	// licenseGate marks a web deployment that starts without a valid license
	// so the operator can upload one from the page. Desktop installs keep the
	// fatal startup check.
	licenseGate   bool
	licenseMu     sync.RWMutex
	licenseClaims *license.Claims
	licenseErr    string
	// webTLS is true when the Manager serves the web UI over its built-in
	// self-signed certificate. Install commands and Agent URLs must then use
	// https:// and tolerate that certificate, or Agents poll an HTTP address
	// that only speaks TLS and never register.
	webTLS bool
	// webMode marks a headless web deployment. Desktop-only actions (opening
	// the server's file manager, restarting local services) must not run.
	webMode bool
	// localName is the operator-assigned display name of the local Agent. The
	// local Agent has no registration record, so the name is stored beside the
	// Manager data instead of in the Agent store.
	localNameMu sync.RWMutex
	localName   string
	// leases enforces one load run per environment (see lease.go).
	leases *LeaseStore
	// mcpService hosts the MCP endpoint used by external agents (see mcp_service.go).
	// Guarded by mcpMu so a status read never races a start/stop.
	mcpMu            sync.Mutex
	mcpService       *mcpService
	mcpControlToken  string
	containerWrites  bool
	mcpBinPath       string
	mcpHTTPTokenPath string
	listenAddr       string
	// chatSessions holds the built-in agent's conversations (see analysis_chat.go).
	// Guarded by chatMu; each session has its own lock for the duration of a turn.
	chatMu       sync.Mutex
	chatSessions map[string]*chatSession
	// memory persists conversations and measured facts (see agent_memory.go).
	memory *AgentMemory
	// skills resolves the built-in assistant's behaviours (see agent_skills.go).
	skills *SkillLibrary
	// assistantSettings holds the tunables (step budget, attachment retention).
	// Loaded lazily and cached; see agent_settings.go.
	assistantSettings *AssistantSettings
	// runs is the run state machine store (see run_store.go / run_lifecycle.go).
	runs *RunStore
	// events is the append-only per-run event stream (see run_events.go).
	events *EventLog
	// matrices is the serial comparison walk store (see matrix.go).
	matrices   *MatrixStore
	matrixOnce sync.Once
	matrixCtl  *matrixRunner
}

// resolveLicensePath falls back to the machine-wide license location when the
// operator did not pass -license, so Manager and Agent share one file.
func resolveLicensePath(configured string) string {
	if value := strings.TrimSpace(configured); value != "" {
		return value
	}
	return license.DefaultPath()
}

// requireLicense gates Manager startup. Every refusal mode (missing file,
// bad signature, out-of-window dates, backwards clock) terminates here, which
// is what lets the GUI show a precise re-authorization prompt instead of a
// generic bind failure.
func enforceLicense(path, statePath string) (*license.Claims, error) {
	publicKey, err := license.EmbeddedPublicKey()
	if err != nil {
		return nil, err
	}
	return license.Enforce(path, statePath, publicKey, time.Now())
}

func requireLicense(path, statePath string) *license.Claims {
	claims, err := enforceLicense(path, statePath)
	if err != nil {
		log.Fatalf("license check failed: %v", err)
	}
	log.Printf("license ok id=%s customer=%s valid_until=%s (%d days left)",
		claims.LicenseID, claims.Customer, claims.NotAfter, claims.DaysRemaining(time.Now()))
	return claims
}

func main() {
	port := flag.Int("port", defaultManagerPort, "manager listen port")
	bind := flag.String("bind", "", "listen address (empty = all interfaces; web deployments usually pass 0.0.0.0)")
	workDir := flag.String("work-dir", "./manager-data", "directory for logs and results")
	storePath := flag.String("store", "./manager-data/agents.json", "persistence store for agents")
	localAgentBin := flag.String("local-agent-bin", "./quic-remote-agent"+exeSuffix(), "path to local quic-remote-agent binary")
	localLoaderBin := flag.String("local-loader-bin", "./quic-loader"+exeSuffix(), "path to local quic-loader binary")
	localBusinessLoaderBin := flag.String("local-business-loader-bin", "./business-loader"+exeSuffix(), "path to local business-loader binary")
	localSeedLoaderBin := flag.String("local-seed-loader-bin", "./seed-loader"+exeSuffix(), "path to local seed-loader binary")
	localAgentListen := flag.String("local-agent-listen", fmt.Sprintf(":%d", defaultLocalAgentPort), "listen address for local quic-remote-agent")
	localAgentURL := flag.String("local-agent-url", fmt.Sprintf("http://127.0.0.1:%d", defaultLocalAgentPort), "base url for local quic-remote-agent")
	localRunWorkDir := flag.String("local-work-dir", "./remote-jobs", "work dir for local quic-remote-agent")
	bundleDir := flag.String("bundle-dir", "./dist/sdp-agent-v"+expectedLocalAgentVersion+"-"+runtime.GOARCH, "directory containing linux remote agent bundle binaries")
	historyPath := flag.String("history-store", "./manager-data/run-history.json", "persistence store for run history records")
	llmConfigFile := flag.String("llm-config", "", "persistence file for AI智能评估 LLM endpoint configuration (api key, 0600); empty = <work-dir>/llm-config.json")
	knowledgeDirectory := flag.String("knowledge-dir", "", "directory of *.md knowledge documents for AI智能评估 (empty = built-in embedded knowledge)")
	mcpBin := flag.String("mcp-bin", "./sdp-perf-mcp"+exeSuffix(), "path to the sdp-perf-mcp binary exposed on the AI 智能诊断 page")
	containerWrites := flag.Bool("allow-container-writes", false, "allow sdp-perf-mcp container start/stop/restart calls")
	analysisRemote := flag.Bool("analysis-remote", false, "allow non-loopback callers to reach /api/analysis/* (default: loopback only, so an exposed Manager port cannot repoint the LLM endpoint or spend API credit)")
	publicURL := flag.String("public-url", "", "stable public Manager URL advertised to Agents and install bundles")
	enrollmentToken := flag.String("agent-enrollment-token", "", "shared enrollment token for first Agent registration; if empty, one is auto-generated and persisted next to -store")
	licenseFile := flag.String("license", "", "license file path (default: license.dat next to the Agent config)")
	webMode := flag.Bool("web", false, "serve the built GUI as a web app (Linux deployment); defaults -web-dir to ./web")
	webDir := flag.String("web-dir", "", "directory holding the built GUI (index.html + assets/); implies -web")
	webInsecure := flag.Bool("web-insecure", false, "serve web mode over plain HTTP instead of the built-in self-signed TLS certificate")
	tlsCert := flag.String("tls-cert", "", "TLS certificate for web mode (default: self-signed in <work-dir>/tls, regenerated when local addresses change)")
	tlsKey := flag.String("tls-key", "", "TLS private key for web mode")
	webUser := flag.String("web-user", os.Getenv("SDP_WEB_USER"), "initial web login account (default admin, only used when <work-dir>/web-auth.json does not exist)")
	webSecret := flag.String("web-secret", os.Getenv("SDP_WEB_SECRET"), "initial web login secret (only used when <work-dir>/web-auth.json does not exist; change it from the page afterwards)")
	webNoAuth := flag.Bool("web-no-auth", false, "disable the web login gate (only for an isolated network)")
	flag.Parse()

	// Web mode = the Manager itself hosts the GUI. The desktop shell keeps
	// spawning the Manager without these flags, so nothing changes there.
	webEnabled := *webMode || strings.TrimSpace(*webDir) != ""
	if webEnabled && strings.TrimSpace(*webDir) == "" {
		*webDir = "./web"
	}

	if err := os.MkdirAll(*workDir, 0o755); err != nil {
		log.Fatalf("failed to create work dir: %v", err)
	}

	// Desktop installs refuse to run without a valid license. A web deployment
	// starts in restricted mode instead, so the operator can log in and upload
	// license.dat from the page instead of having it on the install shell.
	licensePath := resolveLicensePath(*licenseFile)
	licenseStatePath := filepath.Join(*workDir, "license-state.json")
	var startupLicenseClaims *license.Claims
	startupLicenseErr := ""
	if webEnabled {
		claims, licenseErr := enforceLicense(licensePath, licenseStatePath)
		if licenseErr != nil {
			startupLicenseErr = licenseErr.Error()
			log.Printf("[web] 许可证无效：%v；登录后请在页面导入 license.dat", licenseErr)
		} else {
			startupLicenseClaims = claims
			log.Printf("license ok id=%s customer=%s valid_until=%s (%d days left)",
				claims.LicenseID, claims.Customer, claims.NotAfter, claims.DaysRemaining(time.Now()))
		}
	} else {
		startupLicenseClaims = requireLicense(licensePath, licenseStatePath)
	}

	resolvedEnrollmentToken := strings.TrimSpace(*enrollmentToken)
	if resolvedEnrollmentToken == "" {
		token, err := loadOrGenerateEnrollmentToken(*storePath)
		if err != nil {
			log.Fatalf("failed to load/generate enrollment token: %v", err)
		}
		resolvedEnrollmentToken = token
	}

	skills := NewSkillLibrary(*workDir)
	if scrubbed, err := skills.SanitizeStoredSkills(); err != nil {
		log.Printf("[skills] failed to sanitize stored skills: %v", err)
	} else if scrubbed > 0 {
		log.Printf("[skills] removed deployment addresses from %d stored skill file(s)", scrubbed)
	}
	memory := NewAgentMemory(*workDir)
	if scrubbed, err := memory.SanitizeStoredSystemMessages(); err != nil {
		log.Printf("[chat] failed to sanitize stored session prompts: %v", err)
	} else if scrubbed > 0 {
		log.Printf("[chat] removed deployment addresses from %d stored session prompt(s)", scrubbed)
	}

	s := &Server{
		startedAt:              time.Now(),
		agents:                 make(map[string]Agent),
		localWorkDir:           *workDir,
		storePath:              *storePath,
		localAgentBin:          *localAgentBin,
		localLoaderBin:         *localLoaderBin,
		localBusinessLoaderBin: *localBusinessLoaderBin,
		localSeedLoaderBin:     *localSeedLoaderBin,
		localAgentListen:       *localAgentListen,
		localAgentURL:          strings.TrimSuffix(*localAgentURL, "/"),
		localRunWorkDir:        *localRunWorkDir,
		bundleDir:              *bundleDir,
		historyPath:            *historyPath,
		llmConfigPath:          resolveLLMConfigPath(*llmConfigFile, *workDir),
		knowledgeDir:           strings.TrimSpace(*knowledgeDirectory),
		// A web deployment is reached from another machine by definition, so
		// the loopback-only AI policy would make those pages unusable. The
		// credential itself is still served only by this Manager.
		analysisRemote:      *analysisRemote || webEnabled,
		mcpBinPath:          *mcpBin,
		mcpControlToken:     processMCPManagerToken(),
		containerWrites:     *containerWrites,
		mcpHTTPTokenPath:    filepath.Join(*workDir, "mcp-http-token"),
		listenAddr:          listenAddrFor(*bind, *port),
		diagSessions:        map[string]*diagSession{},
		sshTunnels:          make(map[string]*SSHTunnel),
		categrafDeployments: make(map[string]categrafDeployment),
		reverseSessions:     make(map[string]*reverseSession),
		reversePending:      make(map[string]chan agentgateway.CommandResult),
		publicURL:           strings.TrimRight(strings.TrimSpace(*publicURL), "/"),
		enrollmentToken:     resolvedEnrollmentToken,
		iperfLeases:         make(map[string]iperfLease),
		licensePath:         licensePath,
		licenseStatePath:    licenseStatePath,
		licenseGate:         webEnabled,
		licenseClaims:       startupLicenseClaims,
		licenseErr:          startupLicenseErr,
		webTLS:              webEnabled && !*webInsecure,
		webMode:             webEnabled,
		leases:              NewLeaseStore(filepath.Join(*workDir, "env-leases.json")),
		runs:                NewRunStore(*workDir),
		matrices:            NewMatrixStore(*workDir),
		memory:              memory,
		skills:              skills,
	}
	if abs, err := filepath.Abs(s.localAgentBin); err == nil {
		s.localAgentBin = abs
	}
	if abs, err := filepath.Abs(s.localLoaderBin); err == nil {
		s.localLoaderBin = abs
	}
	if abs, err := filepath.Abs(s.localBusinessLoaderBin); err == nil {
		s.localBusinessLoaderBin = abs
	}
	if abs, err := filepath.Abs(s.localSeedLoaderBin); err == nil {
		s.localSeedLoaderBin = abs
	}
	if abs, err := filepath.Abs(s.localRunWorkDir); err == nil {
		s.localRunWorkDir = abs
	}
	// Deployment data must be applied before any handler reads the contract.
	// An absent environments.json leaves both lists empty, which is the honest
	// answer for a fresh install.
	s.loadEnvironmentConfig()
	// The event stream lives beside the run records so one directory holds
	// everything needed to explain a run.
	s.events = NewEventLog(s.runs.dir)
	s.runs.UseEventLog(s.events)
	if abs, err := filepath.Abs(s.bundleDir); err == nil {
		s.bundleDir = abs
	}
	if abs, err := filepath.Abs(s.historyPath); err == nil {
		s.historyPath = abs
	}
	if abs, err := filepath.Abs(s.llmConfigPath); err == nil {
		s.llmConfigPath = abs
	}
	if s.knowledgeDir != "" {
		if abs, err := filepath.Abs(s.knowledgeDir); err == nil {
			s.knowledgeDir = abs
		}
	}
	s.loadLocalAgentName()
	s.loadStore()
	httpToken, httpTokenSource := s.resolveMCPHTTPToken()
	mcpService := s.mcp()
	mcpService.configureSecurity(s.mcpControlToken, httpToken, s.containerWrites)
	mcpService.configureHTTPToken(httpToken, httpTokenSource)
	go s.restoreSSHTunnels()

	go s.startHealthCheckLoop()
	go s.startCategrafDeploymentSweeper()
	go s.startHistoryArchiver()
	// Attachment housekeeping: pasted screenshots are content-addressed and
	// would otherwise accumulate for the life of the install (see
	// agent_attach_sweep.go).
	go s.startAttachmentSweeper()

	// Routes are grouped by domain so that adding an endpoint means editing a
	// focused file rather than this one (see routes_agent.go / routes_run.go /
	// routes_analysis.go). Registered in one place so the full surface stays
	// greppable.
	var webAuthGate *webAuth
	if webEnabled {
		if *webNoAuth {
			log.Printf("[web] 警告：登录已关闭（-web-no-auth），能访问该端口的人都能操作控制台")
		} else {
			credential, err := loadOrCreateWebCredential(*workDir, *webUser, *webSecret)
			if err != nil {
				log.Fatalf("failed to prepare web credential: %v", err)
			}
			sessionKey, err := loadOrCreateSessionKey(*workDir)
			if err != nil {
				log.Fatalf("failed to prepare web session key: %v", err)
			}
			webAuthGate = newWebAuth(credential, sessionKey, !*webInsecure, s.mcpControlToken)
			logWebAuthStartup(credential)
		}
	}
	s.registerAgentRoutes()
	s.registerRunRoutes()
	s.registerAnalysisRoutes()

	if webEnabled {
		ui, err := newWebUI(*webDir)
		if err != nil {
			log.Fatalf("web UI not found in %s (build gui-modern first): %v", *webDir, err)
		}
		// "/" is the fallback pattern: every /api route registered above is
		// longer and keeps precedence, and everything else is the SPA.
		http.Handle("/", ui)
		s.registerWebRoutes(webAuthGate)
		// Same-origin page: echoing "*" would let unrelated sites drive the
		// control plane from the operator's browser.
		sameOriginOnly = true
		log.Printf("[web] serving GUI from %s", *webDir)
		log.Printf("[web] AI 接口随 Web 会话开放（-analysis-remote 在 Web 模式下默认生效）")
		// A web deployment has no desktop shell to start the local runtime.
		// Start it here so a single-node install can immediately act as both
		// the control node and a load node. Failure is not fatal: operators
		// may only use remote Agents, and the reason is printed for them.
		go func() {
			if _, err := s.ensureLocalAgent(); err != nil {
				log.Printf("[web] 本机压测节点未启动：%v", err)
				return
			}
			log.Printf("[web] 本机压测节点已就绪：%s（压测/专项中显示为“本机”）", s.localAgentURL)
		}()
	}

	certFile, keyFile := *tlsCert, *tlsKey
	if webEnabled && !*webInsecure && (certFile == "" || keyFile == "") {
		var err error
		certFile, keyFile, err = loadOrCreateSelfSignedCert(filepath.Join(*workDir, "tls"))
		if err != nil {
			log.Fatalf("failed to prepare web TLS certificate: %v", err)
		}
		log.Printf("[web] using self-signed certificate %s (the browser warns once)", certFile)
	}

	addr := listenAddrFor(*bind, *port)
	scheme := "http"
	if webEnabled && !*webInsecure {
		scheme = "https"
	}
	displayAddr := addr
	if strings.HasPrefix(addr, ":") {
		displayAddr = "0.0.0.0" + addr
	}
	log.Printf("Manager listening on %s (%s)", displayAddr, scheme)
	// A bare http.ListenAndServe(addr, nil) has no read/write/header timeouts at
	// all, so a client that opens a connection and trickles bytes (or never
	// sends a body) can hold a handler goroutine and its buffers open
	// indefinitely. ReadHeaderTimeout only bounds the time to receive request
	// headers; it must NOT be set on the request body itself, because
	// handleReversePoll deliberately holds the connection open for up to 25
	// seconds while long-polling for a command (reverse_gateway.go). Body size
	// is separately bounded per-handler via http.MaxBytesReader (decodeJSON,
	// handleAgentProxy, handleReversePoll, handleReverseResult).
	handler := managerHandler()
	if webAuthGate != nil {
		handler = webAuthGate.middleware(handler)
	}
	// Auth wraps the license gate: an unauthenticated caller gets 401 before it
	// can learn whether a license is installed, while login and the license
	// upload itself stay reachable.
	handler = s.licenseMiddleware(handler)
	server := &http.Server{Addr: addr, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 120 * time.Second, Handler: handler}
	var serveErr error
	if webEnabled && !*webInsecure {
		serveErr = server.ListenAndServeTLS(certFile, keyFile)
	} else {
		serveErr = server.ListenAndServe()
	}
	if serveErr != nil {
		// log.Fatal skips defers, so release the MCP child explicitly here.
		// The job object (process_windows.go) already covers hard kills, but a
		// clean stop also frees 18089 immediately for an instant relaunch.
		s.stopMCPOnShutdown()
		log.Fatal(serveErr)
	}
}

func (s *Server) handleAssessmentEvaluate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
		return
	}
	var input assessment.Input
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, decodeJSONMaxBytes)).Decode(&input); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	output, err := assessment.Evaluate(input)
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, output)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	writeJSON(w, map[string]string{"status": "ok"})
}

func (s *Server) handleEnsureLocalAgent(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeManagerMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	info, err := s.ensureLocalAgent()
	if err != nil {
		var apiErr *apierr.Error
		if errors.As(err, &apiErr) {
			writeManagerAPIError(w, r, apiErr)
			return
		}
		writeManagerAPIError(w, r, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_START_FAILED", "internal", "启动本机 Agent 失败").
			WithWhere(apierr.Where{Component: "local_agent.start", Target: s.localAgentURL}).
			WithCause(err.Error()).
			WithHint("查看 Manager 日志中的 local-agent 输出，确认端口、二进制路径与配置权限"))
		return
	}
	writeJSON(w, info)
}

// ensureLocalAgent starts the Agent that runs on the Manager host. It is the
// same work the desktop shell used to trigger through ensure_local_services;
// web deployments have no shell, so the Manager calls it itself at startup.
func (s *Server) ensureLocalAgent() (map[string]any, error) {
	configPath, token, configErr := s.ensureLocalAgentConfig("")
	if configErr != nil {
		return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_CONFIG_FAILED", "internal", "准备本机 Agent 配置失败").
			WithWhere(apierr.Where{Component: "local_agent.config", Target: s.localAgentConfigPath()}).
			WithCause(configErr.Error()).
			WithHint("检查 Manager 数据目录是否可写", "确认 local-agent.yaml 文件权限正常且未被其他进程锁定").
			WithDetails(map[string]any{"config_path": s.localAgentConfigPath()})
	}
	if s.localAgentHealthy() {
		ver := s.localAgentVersionInfo()
		if mismatch, _ := ver["mismatch"].(bool); !mismatch {
			if !s.localAgentTokenRejected(token) {
				return map[string]any{
					"ok":              true,
					"status":          "already_running",
					"base_url":        s.localAgentURL,
					"version":         ver,
					"auth_configured": strings.TrimSpace(token) != "",
				}, nil
			}
			// Another Agent instance is answering on the local port with a
			// different token (often a stale process from an older launch).
			// Replace it with the Manager-managed instance.
			if _, err := s.stopLocalAgentProcess(); err != nil {
				return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_RESTART_FAILED", "internal", "发现本机 Agent Token 不一致，但停止旧进程失败").
					WithWhere(apierr.Where{Component: "local_agent.restart", Target: s.localAgentURL}).
					WithCause(err.Error()).
					WithHint("确认本机 60442 端口进程是旧 quic-remote-agent 后手动结束该进程，再重启 Manager").
					WithDetails(map[string]any{"port": localAgentPort(s.localAgentListen), "config_path": configPath})
			}
			s.waitLocalAgentStopped()
		} else {
			if _, err := s.stopLocalAgentProcess(); err != nil {
				return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_RESTART_FAILED", "internal", "本机 Agent 版本不匹配，但停止旧进程失败").
					WithWhere(apierr.Where{Component: "local_agent.restart", Target: s.localAgentURL}).
					WithCause(err.Error()).
					WithHint("检查本机 60442 端口占用进程，结束旧 quic-remote-agent 后重启 Manager").
					WithDetails(map[string]any{"port": localAgentPort(s.localAgentListen)})
			}
			s.waitLocalAgentStopped()
		}
	}

	for _, bin := range []struct{ label, path string }{
		{"local-agent-bin", s.localAgentBin},
		{"local-loader-bin", s.localLoaderBin},
		{"local-business-loader-bin", s.localBusinessLoaderBin},
		{"local-seed-loader-bin", s.localSeedLoaderBin},
	} {
		if _, err := os.Stat(bin.path); err != nil {
			return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_BINARY_MISSING", "dependency", "本机 Agent 运行所需文件缺失").
				WithWhere(apierr.Where{Component: "local_agent.binary", Target: bin.path}).
				WithCause(fmt.Sprintf("%s 不存在或不可访问：%v", bin.label, err)).
				WithHint("确认复制的是完整发布目录：tools 下应包含 quic-agent-manager、quic-remote-agent、quic-loader、business-loader、seed-loader", "重新解压完整发布包后重启 Manager").
				WithDetails(map[string]any{"binary": bin.label, "path": bin.path})
		}
	}
	if err := os.MkdirAll(s.localRunWorkDir, 0o755); err != nil {
		return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_WORKDIR_FAILED", "resource", "创建本机 Agent 工作目录失败").
			WithWhere(apierr.Where{Component: "local_agent.workdir", Target: s.localRunWorkDir}).
			WithCause(err.Error()).
			WithHint("检查目录路径是否存在非法字符、当前用户是否有写权限，以及磁盘空间是否充足").
			WithDetails(map[string]any{"work_dir": s.localRunWorkDir})
	}

	cmd := exec.Command(s.localAgentBin,
		"-config", configPath,
		"-listen", s.localAgentListen,
		"-loader-bin", s.localLoaderBin,
		"-business-loader-bin", s.localBusinessLoaderBin,
		"-seed-loader-bin", s.localSeedLoaderBin,
		"-work-dir", s.localRunWorkDir,
	)
	applyHiddenProcess(cmd)
	cmd.Dir = filepath.Dir(s.localAgentBin)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return nil, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_START_FAILED", "dependency", "启动本机 Agent 进程失败").
			WithWhere(apierr.Where{Component: "local_agent.start", Target: s.localAgentBin}).
			WithCause(err.Error()).
			WithHint("确认 quic-remote-agent 二进制存在且有执行权限", "检查端口是否被其他进程占用，或改用 -local-agent-listen 指定空闲端口").
			WithDetails(map[string]any{"binary": s.localAgentBin, "port": localAgentPort(s.localAgentListen), "config_path": configPath})
	}
	s.mu.Lock()
	s.localAgentProcess = cmd.Process
	s.mu.Unlock()

	for i := 0; i < 10; i++ {
		time.Sleep(300 * time.Millisecond)
		if s.localAgentHealthy() {
			return map[string]any{
				"ok":              true,
				"status":          "started",
				"pid":             cmd.Process.Pid,
				"base_url":        s.localAgentURL,
				"version":         s.localAgentVersionInfo(),
				"auth_configured": strings.TrimSpace(token) != "",
			}, nil
		}
	}

	return nil, apierr.New(http.StatusGatewayTimeout, "LOCAL_AGENT_START_TIMEOUT", "internal", "本机 Agent 启动超时").
		WithWhere(apierr.Where{Component: "local_agent.start", Target: s.localAgentURL}).
		WithCause(fmt.Sprintf("Agent 未在约 3 秒内响应 %s/health", strings.TrimRight(s.localAgentURL, "/"))).
		WithHint(
			"确认端口 "+strconv.Itoa(localAgentPort(s.localAgentListen))+" 未被其他进程占用",
			"查看 Manager 日志中的 local-agent 子进程输出，确认配置和二进制是否正常",
			"如端口被占用，结束旧进程或使用 -local-agent-listen 指定空闲端口后重启 Manager",
		).
		WithDetails(map[string]any{"port": localAgentPort(s.localAgentListen), "binary": s.localAgentBin, "config_path": configPath})
}

func (s *Server) handleStopLocalAgent(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	stopped, err := s.stopLocalAgentProcess()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "stopped": stopped})
}

func (s *Server) handleStopLocalRuntime(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	stopped, err := s.stopLocalAgentProcess()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "local_agent_stopped": stopped, "manager_shutdown": true})
	go func() {
		time.Sleep(200 * time.Millisecond)
		os.Exit(0)
	}()
}

func (s *Server) stopLocalAgentProcess() (bool, error) {
	s.mu.Lock()
	p := s.localAgentProcess
	s.localAgentProcess = nil
	s.mu.Unlock()
	if p != nil {
		if err := p.Kill(); err != nil && !strings.Contains(strings.ToLower(err.Error()), "process already finished") {
			return false, err
		}
		return true, nil
	}
	pid, err := getListeningPID(localAgentPort(s.localAgentListen))
	if err != nil || pid <= 0 {
		return false, err
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return false, err
	}
	if err := proc.Kill(); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Server) localAgentHealthy() bool {
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Get(s.localAgentURL + "/health")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (s *Server) handleLocalAgentVersion(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	writeJSON(w, s.localAgentVersionInfo())
}

func (s *Server) handleHistoryList(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	records := s.readHistoryRecords()
	if reconciled, changed := s.reconcileHistoryRecords(records, time.Now()); changed {
		records = reconciled
		if err := s.writeHistoryRecords(records); err != nil {
			log.Printf("[warn] persist reconciled history failed: %v", err)
		}
	}
	writeJSON(w, map[string]any{"records": records})
}

func (s *Server) handleHistoryUpsert(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var record map[string]any
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	if err := decodeJSON(w, r, &record); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(fmt.Sprintf("%v", record["id"]))
	if id == "" || id == "<nil>" {
		http.Error(w, "history id is required", http.StatusBadRequest)
		return
	}
	records := s.readHistoryRecords()
	for _, existing := range records {
		if strings.TrimSpace(fmt.Sprintf("%v", existing["id"])) != id {
			continue
		}
		// Monitoring terminal snapshots are written by the proxy when the
		// Agent stop response arrives. A later status/history update may carry
		// the same task without that snapshot; preserve the terminal evidence.
		if _, hasExistingMonitoring := existing["monitoringSnapshot"]; hasExistingMonitoring {
			if _, hasIncomingMonitoring := record["monitoringSnapshot"]; !hasIncomingMonitoring {
				record["monitoring"] = existing["monitoring"]
				record["monitoringSnapshot"] = existing["monitoringSnapshot"]
			}
		}
		// A browser that has degraded its localStorage copy (or an older cached
		// bundle) can send summary/job stubs or shorter trend/monitoring data
		// back. Never let such a degraded update overwrite the Manager's
		// complete archived result.
		preserveUsableHistoryResult(existing, record)
		break
	}
	next := make([]map[string]any, 0, len(records)+1)
	next = append(next, compactIncomingHistoryRecord(record))
	for _, item := range records {
		if strings.TrimSpace(fmt.Sprintf("%v", item["id"])) != id {
			next = append(next, item)
		}
	}
	if len(next) > 50 {
		next = next[:50]
	}
	if err := s.writeHistoryRecords(next); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "id": id})
}

func compactIncomingHistoryRecord(record map[string]any) map[string]any {
	if record == nil {
		return record
	}
	capSlice := func(key string, limit int) {
		if rows, ok := record[key].([]any); ok && len(rows) > limit {
			record[key] = rows[len(rows)-limit:]
		}
	}
	downsampleKey := func(key string, limit int) {
		if rows, ok := record[key].([]any); ok && len(rows) > limit {
			record[key] = downsampleAnySlice(rows, limit)
		}
	}
	capSlice("wireGuardClientHealthRows", 30)
	downsampleKey("trend", 1200)
	downsampleKey("businessTrend", 1200)
	downsampleKey("tunnelSamples", 200)
	downsampleKey("tunnelSummaries", 50)
	capSlice("execLog", 300)
	capSlice("tunnelLog", 200)
	capSlice("businessLog", 240)
	capSlice("wireGuardClientsLog", 260)
	if rows, ok := record["rows"].([]any); ok && len(rows) > 400 {
		record["rows"] = append([]any{rows[0]}, rows[len(rows)-399:]...)
	}
	if summary, ok := record["summary"].(map[string]any); ok {
		compactHistorySummaryMap(summary)
	}
	if summary, ok := record["businessSummary"].(map[string]any); ok {
		compactHistorySummaryMap(summary)
	}
	for _, key := range []string{"jobs", "businessJobs", "wireGuardClientsJobs", "tunnelJobs"} {
		if jobs, ok := record[key].([]any); ok {
			for _, item := range jobs {
				job, ok := item.(map[string]any)
				if !ok {
					continue
				}
				if summary, ok := job["summary"].(map[string]any); ok {
					compactHistorySummaryMap(summary)
				}
			}
		}
	}
	if snapshot, ok := record["monitoringSnapshot"].(map[string]any); ok {
		if seriesList, ok := snapshot["series"].([]any); ok {
			for _, item := range seriesList {
				if seriesMap, ok := item.(map[string]any); ok {
					if points, ok := seriesMap["points"].([]any); ok && len(points) > 360 {
						seriesMap["points"] = downsampleAnySlice(points, 360)
					}
				}
			}
		}
	}
	return record
}

func downsampleAnySlice(items []any, limit int) []any {
	if limit <= 0 || len(items) <= limit {
		return items
	}
	out := make([]any, 0, limit)
	if limit == 1 {
		return []any{items[len(items)-1]}
	}
	for i := 0; i < limit; i++ {
		index := i * (len(items) - 1) / (limit - 1)
		out = append(out, items[index])
	}
	return out
}

func capMapEntries(value any, limit int) any {
	entries, ok := value.(map[string]any)
	if !ok || len(entries) <= limit {
		return value
	}
	keys := make([]string, 0, len(entries))
	for key := range entries {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		left, _ := entries[keys[i]].(float64)
		right, _ := entries[keys[j]].(float64)
		return left > right
	})
	kept := make(map[string]any, limit)
	var other float64
	for index, key := range keys {
		valueNumber, _ := entries[key].(float64)
		if index < limit-1 {
			kept[key] = entries[key]
		} else {
			other += valueNumber
		}
	}
	if other > 0 {
		existing, _ := kept["other"].(float64)
		kept["other"] = existing + other
	}
	return kept
}

func compactHistorySummaryMap(summary map[string]any) {
	if summary == nil {
		return
	}
	if timeline, ok := summary["runtime_timeline"].([]any); ok && len(timeline) > 600 {
		summary["runtime_timeline"] = downsampleAnySlice(timeline, 600)
	}
	if samples, ok := summary["failure_samples"].([]any); ok && len(samples) > 50 {
		summary["failure_samples"] = samples[:50]
	}
	if counter, ok := summary["error_msg_counter"]; ok {
		summary["error_msg_counter"] = capMapEntries(counter, 100)
	}
	if nested, ok := summary["per_step_error_msgs"].(map[string]any); ok {
		for step, value := range nested {
			nested[step] = capMapEntries(value, 60)
		}
	}
	if nested, ok := summary["per_step_errors"].(map[string]any); ok {
		for step, value := range nested {
			nested[step] = capMapEntries(value, 60)
		}
	}
	if business, ok := summary["business"].(map[string]any); ok {
		if samples, ok := business["failure_samples"].([]any); ok && len(samples) > 50 {
			business["failure_samples"] = samples[:50]
		}
		if counter, ok := business["error_msg_counter"]; ok {
			business["error_msg_counter"] = capMapEntries(counter, 100)
		}
	}
}

func (s *Server) handleHistoryDelete(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(req.ID)
	records := s.readHistoryRecords()
	next := make([]map[string]any, 0, len(records))
	for _, item := range records {
		if strings.TrimSpace(fmt.Sprintf("%v", item["id"])) != id {
			next = append(next, item)
		}
	}
	if err := s.writeHistoryRecords(next); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "deleted": id})
}

func (s *Server) localAgentVersionInfo() map[string]any {
	info := map[string]any{
		"running":          false,
		"mismatch":         false,
		"expected_version": expectedLocalAgentVersion,
	}
	if !s.localAgentHealthy() {
		info["reason"] = "not_running"
		return info
	}
	info["running"] = true
	// PID-based staleness checks are best effort: on Linux the Windows
	// process-table probe is unavailable, and the health endpoint already
	// proves the Agent is alive.
	pid, _ := getListeningPID(localAgentPort(s.localAgentListen))
	if pid > 0 {
		info["pid"] = pid
	}

	var binStat os.FileInfo
	var startAt time.Time
	if pid > 0 {
		if value, err := getProcessStartTime(pid); err == nil {
			startAt = value
			info["process_start"] = startAt.Format(time.RFC3339)
		}
	}
	if value, err := os.Stat(s.localAgentBin); err == nil {
		binStat = value
		info["local_bin_mtime"] = binStat.ModTime().Format(time.RFC3339)
	}
	if health := s.localAgentHealthInfo(); len(health) > 0 {
		info["health"] = health
		version := strings.TrimSpace(fmt.Sprintf("%v", health["version"]))
		if version == "" || version == "<nil>" {
			info["mismatch"] = true
			info["reason"] = "health_version_missing"
			return info
		}
		info["health_version"] = version
		if version != expectedLocalAgentVersion {
			info["mismatch"] = true
			info["reason"] = "health_version_mismatch"
			return info
		}
	}

	// If local binary was rebuilt after process start, running process is old version.
	if binStat != nil && !startAt.IsZero() && binStat.ModTime().After(startAt.Add(2*time.Second)) {
		info["mismatch"] = true
		info["reason"] = "binary_newer_than_process"
		return info
	}
	info["reason"] = "match"
	return info
}

func (s *Server) localAgentHealthInfo() map[string]any {
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Get(s.localAgentURL + "/health")
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil
	}
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil
	}
	return out
}

func getListeningPID(port int) (int, error) {
	script := fmt.Sprintf("$c=Get-NetTCPConnection -LocalPort %d -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if($c){$c.OwningProcess}", port)
	cmd := exec.Command("powershell", "-NoProfile", "-Command", script)
	applyHiddenProcess(cmd)
	out, err := cmd.Output()
	if err != nil {
		return 0, err
	}
	s := strings.TrimSpace(string(out))
	if s == "" {
		return 0, nil
	}
	pid, err := strconv.Atoi(s)
	if err != nil {
		return 0, err
	}
	return pid, nil
}

func getProcessStartTime(pid int) (time.Time, error) {
	script := fmt.Sprintf("(Get-Process -Id %d -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')", pid)
	cmd := exec.Command("powershell", "-NoProfile", "-Command", script)
	applyHiddenProcess(cmd)
	out, err := cmd.Output()
	if err != nil {
		return time.Time{}, err
	}
	s := strings.TrimSpace(string(out))
	if s == "" {
		return time.Time{}, fmt.Errorf("empty start time")
	}
	return time.Parse(time.RFC3339Nano, s)
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	var a Agent
	if err := decodeJSON(w, r, &a); err != nil {
		writeManagerValidationError(w, r, "VALIDATION_JSON_SYNTAX", "body", "Agent 注册请求体不是合法 JSON", err.Error(), "请求体需为 Agent JSON，至少包含 id、base_url，以及注册或已有 Agent 的 auth_token")
		return
	}
	if a.ID == "" || a.BaseURL == "" {
		missing := make([]string, 0, 2)
		if strings.TrimSpace(a.ID) == "" {
			missing = append(missing, "id")
		}
		if strings.TrimSpace(a.BaseURL) == "" {
			missing = append(missing, "base_url")
		}
		writeManagerAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_REQUIRED", "validation", "Agent 注册信息不完整").
			WithWhere(apierr.Where{Component: "agent.register", Field: strings.Join(missing, "/")}).
			WithCause("缺少必填字段："+strings.Join(missing, "、")).
			WithHint("在注册请求体中提供 Agent id 与 base_url（例如 http://192.168.1.10:60442）").
			WithDetails(map[string]any{"missing_fields": missing}))
		return
	}
	s.mu.Lock()
	existing, exists := s.agents[a.ID]
	enrollmentToken := s.enrollmentToken
	s.mu.Unlock()
	presentedToken := strings.TrimSpace(a.AuthToken)
	if exists && strings.TrimSpace(existing.AuthToken) != "" && presentedToken != strings.TrimSpace(existing.AuthToken) {
		writeManagerAPIError(w, r, apierr.New(http.StatusUnauthorized, "AUTH_TOKEN_INVALID", "auth", "Agent 凭据校验失败").
			WithWhere(apierr.Where{Component: "agent.register", Target: a.BaseURL}).
			WithCause("该 Agent 已注册，但请求携带的 auth_token 与 Manager 保存的 Token 不一致").
			WithHint("在 Agent 端确认当前 auth_token，并在终端管理使用「更多 → 修改 Token」同步", "如 Agent 已重装，请重新注册并从安装命令获取最新 Token").
			WithDetails(map[string]any{"agent_id": a.ID}))
		return
	}
	if !exists && strings.TrimSpace(enrollmentToken) != "" && !matchesEnrollmentToken(presentedToken, enrollmentToken) {
		writeManagerAPIError(w, r, apierr.New(http.StatusUnauthorized, "AUTH_ENROLLMENT_REQUIRED", "auth", "首次注册 Agent 需要有效的注册 Token").
			WithWhere(apierr.Where{Component: "agent.register", Target: a.BaseURL}).
			WithCause("该 Agent 尚未在 Manager 注册，且请求未提供与 Manager 一致的 enrollment token").
			WithHint("使用终端管理生成的安装命令部署 Agent（命令中已包含注册 Token）", "确认 Agent 配置的 enrollment_token / auth_token 与 Manager 当前 enrollment-token 一致后重试").
			WithDetails(map[string]any{"agent_id": a.ID}))
		return
	}
	a.LastSeen = time.Now()
	a.Status = "online"
	s.upsert(a)
	go s.refreshHealthOnce()
	response := map[string]any{"status": "registered"}
	// 离线部署的 Agent 没有任何渠道拿到 license.dat —— 服务端启动时就校验，
	// 没有这个文件进程直接退出，等于注册都发生不了。注册响应里带上一份，
	// Agent 若本地缺失/内容不一致就直接落盘，靠 systemd Restart=always 恢复。
	// 找不到 Manager 的 license（例如 licensePath 被删）就不带字段，不阻塞注册。
	if data, err := os.ReadFile(s.licensePath); err == nil && len(data) > 0 {
		response["license_dat"] = base64.StdEncoding.EncodeToString(data)
	}
	writeJSON(w, response)
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.mu.Lock()
	s.dedupeAgentsLocked()
	list := make([]Agent, 0, len(s.agents))
	for _, a := range s.agents {
		s.applyBundleUpdateState(&a)
		list = append(list, sanitizeAgentForResponse(a))
	}
	startupGrace := !s.startedAt.IsZero() && time.Since(s.startedAt) <= reverseStartupGracePeriod
	s.mu.Unlock()
	// The local Agent never registers itself, so it would otherwise be
	// invisible to the load-agent selectors even though it is running on this
	// host. A real registration for the same endpoint wins over the synthetic
	// entry, so a manually registered local Agent is not duplicated.
	if local, ok := s.localAgentSummary(r.Host); ok {
		duplicate := false
		for _, existing := range list {
			if strings.TrimSpace(existing.BaseURL) == strings.TrimSpace(local.BaseURL) {
				duplicate = true
				break
			}
		}
		if !duplicate {
			list = append(list, sanitizeAgentForResponse(local))
		}
	}
	writeJSON(w, map[string]any{"agents": list, "startup_grace": startupGrace})
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		http.Error(w, "missing id", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	delete(s.agents, id)
	s.mu.Unlock()
	s.saveStore()
	writeJSON(w, map[string]any{"ok": true, "deleted": id})
}

func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	// The desktop client reads the list after this request. Waiting until the
	// probe results are committed prevents a healthy Agent from briefly showing
	// the previous offline state.
	s.refreshHealthOnce()
	writeJSON(w, map[string]any{"ok": true, "refreshing": false})
}

func (s *Server) handleDeploy(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	var req struct {
		Host     string `json:"host"`
		Port     int    `json:"port"`
		User     string `json:"user"`
		Password string `json:"password"`
		Listen   string `json:"listen"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if req.Port == 0 {
		req.Port = 22
	}
	// The listen address becomes part of the remote install command. Validate it
	// here so a host with 18080 already taken (business nodes run cAdvisor on it)
	// can be on-boarded on another port instead of failing in a restart loop.
	listen, err := normalizeAgentListen(req.Listen)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	managerIP := r.Host
	if !strings.Contains(managerIP, ":") {
		managerIP = net.JoinHostPort(managerIP, strconv.Itoa(defaultManagerPort))
	}
	go s.deployAgent(req.Host, req.Port, req.User, req.Password, managerIP, listen)
	writeJSON(w, map[string]string{"status": "deploying", "message": "Deployment started in background"})
}

var agentListenHostPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]+$`)

// normalizeAgentListen validates an Agent listen-address override such as
// ":18082" or "127.0.0.1:18082" and returns the normalized form. An empty value
// means "keep the installer default" (:60442). Anything that is not a plain
// host:port is rejected rather than quoted, because the value is appended to a
// remote shell pipeline.
func normalizeAgentListen(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	host, port, err := net.SplitHostPort(value)
	if err != nil {
		return "", fmt.Errorf("监听地址需为 host:port 形式，例如 :18082（收到 %q）", value)
	}
	if host != "" && !agentListenHostPattern.MatchString(host) {
		return "", fmt.Errorf("监听地址 %q 含非法字符", value)
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return "", fmt.Errorf("监听端口 %q 无效，取值范围 1-65535", port)
	}
	return net.JoinHostPort(host, strconv.Itoa(portNumber)), nil
}

// agentInstallListenArgs renders the extra install.sh arguments for a custom
// listen address; empty keeps the installer default.
func agentInstallListenArgs(listen string) string {
	if listen == "" {
		return ""
	}
	return " -s -- --listen " + listen
}

func (s *Server) agentRemoteInstallCommand(managerIP, listen string) string {
	base := strings.TrimSpace(managerIP)
	if !strings.Contains(base, "://") {
		base = s.managerScheme() + "://" + base
	}
	return fmt.Sprintf(
		"mkdir -p quic-agent && cd quic-agent && curl %s %s/api/bundle/install.sh | bash%s",
		s.curlFlags(), base, agentInstallListenArgs(listen),
	)
}

type sshAgentRequest struct {
	Name            string `json:"name"`
	Host            string `json:"host"`
	Port            int    `json:"port"`
	User            string `json:"user"`
	Password        string `json:"password"`
	PrivateKey      string `json:"private_key"`
	RemoteAgentHost string `json:"remote_agent_host"`
	RemoteAgentPort int    `json:"remote_agent_port"`
	LocalPort       int    `json:"local_port"`
	InstallDir      string `json:"install_dir"`
	AuthToken       string `json:"auth_token"`
	EnsureAgent     bool   `json:"ensure_agent"`
	UploadBundle    bool   `json:"upload_bundle"`
	AutoReconnect   bool   `json:"auto_reconnect"`
}

func (s *Server) handleSSHTest(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req sshAgentRequest
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	client, err := sshDialFromRequest(req)
	if err != nil {
		http.Error(w, fmt.Sprintf("ssh connect failed: %v", err), http.StatusBadGateway)
		return
	}
	defer client.Close()
	out, err := runSSHCommand(client, "printf 'host='; hostname; printf 'user='; whoami; printf 'pwd='; pwd")
	if err != nil {
		http.Error(w, fmt.Sprintf("ssh command failed: %v; output=%s", err, out), http.StatusBadGateway)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "output": out})
}

func (s *Server) handleSSHConnect(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req sshAgentRequest
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	agent, tunnel, logs, err := s.connectSSHManagedAgent(req)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":    false,
			"error": err.Error(),
			"logs":  logs,
		})
		return
	}
	writeJSON(w, map[string]any{
		"ok":         true,
		"agent":      sanitizeAgentForResponse(agent),
		"tunnel_id":  tunnel.ID,
		"local_port": tunnel.LocalPort,
		"base_url":   agent.BaseURL,
		"remote_url": agent.RemoteAgentURL,
		"logs":       logs,
		"message":    "SSH tunnel established and agent registered",
		"started_at": tunnel.StartedAt,
	})
}

func sanitizeAgentForResponse(a Agent) Agent {
	a.AuthConfigured = strings.TrimSpace(a.AuthToken) != ""
	a.AuthToken = ""
	a.SSHPassword = ""
	a.SSHPrivateKey = ""
	return a
}

func (s *Server) handleSSHDisconnect(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID      string `json:"id"`
		BaseURL string `json:"base_url"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	key := strings.TrimSpace(req.ID)
	if key == "" && strings.TrimSpace(req.BaseURL) != "" {
		key = strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	}
	if key == "" {
		http.Error(w, "missing id or base_url", http.StatusBadRequest)
		return
	}
	stopped := s.stopSSHTunnel(key)
	s.mu.Lock()
	if agent, ok := s.agents[key]; ok {
		agent.Status = "offline"
		agent.LastError = "SSH 隧道已手动断开"
		agent.SSHAutoReconnect = false
		s.agents[key] = agent
	}
	s.mu.Unlock()
	s.saveStore()
	writeJSON(w, map[string]any{"ok": true, "stopped": stopped})
}

func (s *Server) handleAgentUpdate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID      string `json:"id"`
		BaseURL string `json:"base_url"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	agent, ok := s.findAgentForUpdate(req.ID, req.BaseURL)
	if !ok {
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	if err := s.validateRequiredRemoteBundle(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	managerURL := s.managerPublicURLForAgent(agent, r.Host)
	// Prefer the Manager URLs the Agent itself polls: they are proven reachable
	// from that Agent's site, while the advertised LAN address (or -public-url)
	// can be unroutable there — see learnAgentManagerURL.
	if learned := s.learnAgentManagerURL(agent); learned != "" && s.managerURLServesCurrentBundle(learned) {
		managerURL = learned
	} else if learned != "" {
		log.Printf("ignoring Agent learned Manager URL %s because it does not serve the current bundle revision %s", learned, s.expectedBundleRevision())
	}
	preflightData, preflightStatus, preflightErr := s.postAgentJSON(agent, "/api/self/update/preflight", map[string]any{"manager_url": managerURL})
	preflightMode := "verified"
	if preflightErr != nil {
		if preflightStatus != http.StatusNotFound && !(preflightStatus == http.StatusConflict && s.bundleInfoMatches(preflightData)) {
			http.Error(w, fmt.Sprintf("Agent 更新前可达性预检失败：Agent 无法确认访问 Manager 发布地址 %s。请检查网络/防火墙或使用 SSH 重新部署。原始错误：%v", managerURL, preflightErr), http.StatusBadGateway)
			return
		}
		if preflightStatus == http.StatusNotFound {
			// Older Agents do not expose preflight. Version-driven update remains
			// available through the self-update endpoint.
			preflightMode = "legacy-agent-no-preflight"
		} else {
			// An older Agent can report a version mismatch against the newer
			// Manager bundle. The Manager has already verified the bundle below.
			preflightMode = "legacy-agent-version-mismatch"
		}
	} else if !s.bundlePreflightMatches(preflightData) {
		http.Error(w, fmt.Sprintf("Agent 更新前可达性预检返回的发布包与当前 Manager 不一致：%s", strings.TrimSpace(string(preflightData))), http.StatusBadGateway)
		return
	}
	payload := map[string]any{"manager_url": managerURL}
	data, status, err := s.postAgentJSONWithTimeout(agent, "/api/self/update", payload, 30*time.Second)
	if err != nil {
		if isSelfUpdateConnectionDrop(err) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			writeJSON(w, map[string]any{
				"ok":                       true,
				"status":                   "accepted",
				"message":                  "Agent 自更新请求已进入提交窗口，但旧进程未及时返回响应；请等待 Agent 重连后刷新状态。",
				"detail":                   err.Error(),
				"expected_version":         expectedLocalAgentVersion,
				"expected_bundle_revision": s.expectedBundleRevision(),
				"manager_url":              managerURL,
				"preflight":                preflightMode,
			})
			return
		}
		if isSelfUpdateRequestTimeout(err) {
			http.Error(w, fmt.Sprintf("Agent 更新请求在 30 秒内未返回，未确认更新任务已接收：%v。请先停止当前任务并诊断 Agent，或使用 SSH/安装命令部署。", err), http.StatusGatewayTimeout)
			return
		}
		http.Error(w, fmt.Sprintf("%v. If the agent is stuck or returns an empty response, redeploy it through SSH/install script from Agent management.", err), http.StatusBadGateway)
		return
	}
	response := map[string]any{}
	if err := json.Unmarshal(data, &response); err != nil {
		response["detail"] = strings.TrimSpace(string(data))
	}
	response["ok"] = true
	response["expected_version"] = expectedLocalAgentVersion
	response["expected_bundle_revision"] = s.expectedBundleRevision()
	response["manager_url"] = managerURL
	response["preflight"] = preflightMode
	w.WriteHeader(status)
	writeJSON(w, response)
}

func (s *Server) handleAgentAuthTokenUpdate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeManagerMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	var req struct {
		ID        string `json:"id"`
		BaseURL   string `json:"base_url"`
		AuthToken string `json:"auth_token"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeManagerValidationError(w, r, "VALIDATION_JSON_SYNTAX", "body", "Agent Token 更新请求体不是合法 JSON", err.Error(), "请求体应为 {\"id\":\"<agent id>\",\"base_url\":\"<agent url>\",\"auth_token\":\"<new token>\"}")
		return
	}
	token := strings.TrimSpace(req.AuthToken)
	if token == "" {
		writeManagerValidationError(w, r, "VALIDATION_REQUIRED", "auth_token", "auth_token 不能为空", "请求体中的 auth_token 缺失或仅包含空白字符", "在请求体中提供非空的 auth_token 字段")
		return
	}
	agent, ok := s.findAgentForUpdate(req.ID, req.BaseURL)
	if !ok {
		writeManagerAPIError(w, r, apierr.New(http.StatusNotFound, "AGENT_NOT_FOUND", "not_found", "未找到要修改 Token 的 Agent").
			WithWhere(apierr.Where{Component: "agent.auth_token", Target: strings.TrimSpace(req.BaseURL)}).
			WithCause("Manager 注册表中不存在 id/base_url 对应的 Agent，且目标也不是 Manager 托管的本机 Agent").
			WithHint("刷新终端列表后重试", "远程节点请确认已注册且 base_url 一致", "本机节点请确认目标地址为当前 Manager 的 -local-agent-url（默认 http://127.0.0.1:60442）").
			WithDetails(map[string]any{"id": strings.TrimSpace(req.ID), "base_url": strings.TrimSpace(req.BaseURL)}))
		return
	}
	data, status, err := s.postAgentJSONWithTimeout(agent, "/api/self/auth-token", map[string]any{"auth_token": token}, 15*time.Second)
	if err != nil {
		writeManagerAPIError(w, r, apierr.New(http.StatusBadGateway, "AGENT_TOKEN_UPDATE_FAILED", "upstream", "Agent Token 更新失败").
			WithWhere(apierr.Where{Component: "agent.auth_token", Target: agent.BaseURL}).
			WithCause(err.Error()).
			WithHint("确认目标 Agent 在线且当前 Token 与 Manager 保存的一致", "如为本机节点，检查 60442 端口进程是否由当前 Manager 拉起", "必要时重启该 Agent / 本机运行时后再重试").
			WithDetails(map[string]any{"agent_id": agent.ID, "base_url": agent.BaseURL, "upstream_status": status, "retryable": true}))
		return
	}
	if agent.ID == LocalAgentID || agent.Local {
		if saveErr := s.saveLocalAgentToken(token); saveErr != nil {
			writeManagerAPIError(w, r, apierr.New(http.StatusInternalServerError, "LOCAL_AGENT_CONFIG_SAVE_FAILED", "internal", "本机 Agent Token 已更新，但写入 Manager 配置失败").
				WithWhere(apierr.Where{Component: "local_agent.config", Target: s.localAgentConfigPath()}).
				WithCause(saveErr.Error()).
				WithHint("检查 Manager 数据目录写权限与磁盘空间，确认 local-agent.yaml 未被其他进程锁定", "修复后重启 Manager 并重新同步本机 Agent Token").
				WithDetails(map[string]any{"config_path": s.localAgentConfigPath()}))
			return
		}
	}
	s.mu.Lock()
	if current, exists := s.agents[agent.ID]; exists {
		current.AuthToken = token
		s.agents[agent.ID] = current
	}
	s.mu.Unlock()
	s.saveStore()
	var response map[string]any
	if json.Unmarshal(data, &response) != nil {
		response = map[string]any{"detail": strings.TrimSpace(string(data))}
	}
	response["ok"] = true
	response["status"] = status
	writeJSON(w, response)
}

func (s *Server) bundlePreflightMatches(data []byte) bool {
	var result struct {
		Reachable      bool   `json:"reachable"`
		BundleVersion  string `json:"bundle_version"`
		BundleRevision string `json:"bundle_revision"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return false
	}
	return result.Reachable && s.bundleInfoMatches(data)
}

func (s *Server) bundleInfoMatches(data []byte) bool {
	var result struct {
		BundleVersion  string `json:"bundle_version"`
		BundleRevision string `json:"bundle_revision"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return false
	}
	return result.BundleVersion == expectedLocalAgentVersion && result.BundleRevision == s.expectedBundleRevision()
}

func (s *Server) handleAgentRename(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID          string `json:"id"`
		BaseURL     string `json:"base_url"`
		DisplayName string `json:"display_name"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	displayName := strings.TrimSpace(req.DisplayName)
	// The local Agent is synthetic (it never registers), so its display name is
	// stored beside the Manager data instead of in the Agent store. Without
	// this branch renaming the default node answered 404.
	if strings.TrimSpace(req.ID) == LocalAgentID ||
		(strings.TrimSpace(req.BaseURL) != "" &&
			strings.TrimRight(strings.TrimSpace(req.BaseURL), "/") == strings.TrimRight(s.localAgentURL, "/")) {
		if displayName == "" {
			http.Error(w, "display_name is required", http.StatusBadRequest)
			return
		}
		if err := s.setLocalAgentName(displayName); err != nil {
			log.Printf("[web] rename local agent failed: %v", err)
			http.Error(w, "failed to save display name", http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"ok": true, "id": LocalAgentID, "display_name": displayName})
		return
	}
	agent, ok := s.findAgentForUpdate(req.ID, req.BaseURL)
	if !ok {
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	s.mu.Lock()
	if current, exists := s.agents[agent.ID]; exists {
		current.DisplayName = displayName
		s.agents[agent.ID] = current
	} else {
		agent.DisplayName = displayName
		s.agents[agent.ID] = agent
	}
	s.mu.Unlock()
	s.saveStore()
	writeJSON(w, map[string]any{"ok": true, "id": agent.ID, "display_name": displayName})
}

// handleReverseCredentialReset permits an explicitly selected offline reverse
// Agent to exchange a stale persisted credential on its next poll. It never
// alters names, roles, labels, or any other Manager-owned Agent metadata.
func (s *Server) handleReverseCredentialReset(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	agent, exists := s.agents[id]
	if !exists {
		s.mu.Unlock()
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	if agent.Transport != "reverse" && !strings.HasPrefix(agent.BaseURL, "reverse://") {
		s.mu.Unlock()
		http.Error(w, "credential recovery is only supported for reverse agents", http.StatusBadRequest)
		return
	}
	agent.AuthToken = ""
	agent.CredentialReset = true
	s.agents[id] = agent
	s.mu.Unlock()
	s.saveStore()
	writeJSON(w, map[string]any{"ok": true, "id": id, "message": "stale reverse credential cleared; waiting for the Agent to reconnect"})
}

func (s *Server) handleAgentPolicy(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID           string            `json:"id"`
		AllowedRoles []string          `json:"allowed_roles"`
		Labels       map[string]string `json:"labels"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		http.Error(w, "id is required", http.StatusBadRequest)
		return
	}
	roles := make([]string, 0, len(req.AllowedRoles))
	seen := map[string]struct{}{}
	for _, role := range req.AllowedRoles {
		role = strings.TrimSpace(role)
		if role == "" {
			continue
		}
		if _, exists := seen[role]; exists {
			http.Error(w, "duplicate allowed role: "+role, http.StatusBadRequest)
			return
		}
		seen[role] = struct{}{}
		roles = append(roles, role)
	}
	labels := map[string]string{}
	for key, value := range req.Labels {
		key = strings.TrimSpace(key)
		if key == "" {
			http.Error(w, "label key cannot be empty", http.StatusBadRequest)
			return
		}
		labels[key] = strings.TrimSpace(value)
	}
	s.mu.Lock()
	agent, exists := s.agents[id]
	if !exists {
		s.mu.Unlock()
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	agent.AllowedRoles = roles
	agent.Labels = labels
	s.agents[id] = agent
	s.mu.Unlock()
	s.saveStore()
	writeJSON(w, map[string]any{"ok": true, "agent": sanitizeAgentForResponse(agent)})
}

func (s *Server) findAgentForUpdate(id, baseURL string) (Agent, bool) {
	id = strings.TrimSpace(id)
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	s.mu.Lock()
	if id != "" {
		if agent, ok := s.agents[id]; ok {
			s.mu.Unlock()
			return agent, true
		}
	}
	if baseURL != "" {
		for _, agent := range s.agents {
			if strings.TrimRight(agent.BaseURL, "/") == baseURL {
				s.mu.Unlock()
				return agent, true
			}
		}
	}
	localURL := strings.TrimRight(strings.TrimSpace(s.localAgentURL), "/")
	s.mu.Unlock()
	if strings.EqualFold(id, LocalAgentID) || (baseURL != "" && localURL != "" && strings.EqualFold(baseURL, localURL)) {
		return Agent{
			ID:        LocalAgentID,
			BaseURL:   localURL,
			Name:      "local",
			Transport: "local",
			Local:     true,
			AuthToken: s.localAgentAuthTokenValue(),
		}, true
	}
	return Agent{}, false
}

func isSelfUpdateConnectionDrop(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "connection reset") ||
		strings.Contains(text, "forcibly closed") ||
		strings.Contains(text, "eof") ||
		strings.Contains(text, "server closed idle connection") ||
		strings.Contains(text, "wsarecv")
}

func isSelfUpdateRequestTimeout(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "context deadline exceeded") ||
		strings.Contains(text, "client.timeout") ||
		strings.Contains(text, "awaiting headers") ||
		strings.Contains(text, "i/o timeout")
}

func (s *Server) postAgentJSON(agent Agent, apiPath string, payload any) ([]byte, int, error) {
	return s.postAgentJSONWithTimeout(agent, apiPath, payload, 10*time.Second)
}

func (s *Server) postAgentJSONWithTimeout(agent Agent, apiPath string, payload any, timeout time.Duration) ([]byte, int, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, 0, err
	}
	response, err := s.dispatchAgentRequest(agent, http.MethodPost, apiPath, map[string]string{"Content-Type": "application/json"}, body, timeout)
	if err != nil {
		return nil, 0, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return response.Body, response.StatusCode, fmt.Errorf("agent update request failed: HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(response.Body)))
	}
	return response.Body, response.StatusCode, nil
}

func (s *Server) handleInstallScript(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	base := s.managerPublicURL(r.Host)
	script := onlineInstallScript(base)
	w.Header().Set("Content-Type", "text/x-shellscript")
	_, _ = w.Write([]byte(script))
}

const DefaultBootstrapEnrollmentToken = "sdp-perf-token-2026"

func matchesEnrollmentToken(presented, managerToken string) bool {
	presented = strings.TrimSpace(presented)
	managerToken = strings.TrimSpace(managerToken)
	if presented == "" {
		return false
	}
	if managerToken != "" && presented == managerToken {
		return true
	}
	return presented == DefaultBootstrapEnrollmentToken
}

func (s *Server) handleBundleOneClickInstaller(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	base := s.managerPublicURL(r.Host)
	token := s.enrollmentToken
	if token == "" {
		token = DefaultBootstrapEnrollmentToken
	}
	scriptPath, ok := s.findBundleFile("install.sh")
	if ok {
		if data, err := os.ReadFile(scriptPath); err == nil {
			content := string(data)
			// 离线包里的 install.sh 被打包脚本写死了构建机地址（见
			// build-linux-bundle.ps1 的 DEFAULT_MANAGER_URL 替换），精确匹配
			// “空默认值”那套替换永远命中不了，管道安装就会把目标机注册到构建机上。
			// 按赋值行整体替换，保证“谁提供脚本，默认就连谁”。
			content = replaceShellAssignment(content, "DEFAULT_MANAGER_URL", base)
			content = replaceShellAssignment(content, "DEFAULT_TOKEN", token)
			// An installer packaged by an ANSI-decoding build step is still
			// valid UTF-8 after the damage, so a byte check cannot catch it.
			// Serve it only when the human-readable markers survived; otherwise
			// fall back to the generated online installer, which always parses.
			if installerLooksIntact(content) {
				w.Header().Set("Content-Type", "text/x-shellscript")
				_, _ = w.Write([]byte(content))
				return
			}
			log.Printf("[bundle] packaged install.sh is corrupted or incomplete; serving the generated installer instead")
		}
	}
	s.handleInstallScript(w, r)
}

// installerLooksIntact rejects a shell script whose text was re-encoded by a
// non-UTF-8 build step. The mojibake still decodes, but the Chinese markers
// and the argument-parser function disappear, and bash then fails on a quote
// before any diagnostic is printed.
func installerLooksIntact(script string) bool {
	if !strings.HasPrefix(script, "#!") {
		return false
	}
	hasNonASCII := false
	for _, char := range script {
		if char > 127 {
			hasNonASCII = true
			break
		}
	}
	// A purely ASCII script (custom or test stub) has nothing to mis-decode.
	// A real bundle carries the Chinese banner; if the text is non-ASCII but
	// that banner is gone, it was re-encoded and bash will fail on the quotes.
	if !hasNonASCII {
		return true
	}
	return strings.Contains(script, "SDP 性能压测 Agent 离线一键部署") && strings.Contains(script, "usage_cn")
}

// replaceShellAssignment rewrites one top-level shell assignment whatever value
// it currently carries. The replacement is produced by a function so that `$`
// in the value is never treated as a regex capture reference.
func replaceShellAssignment(content, name, value string) string {
	pattern := regexp.MustCompile(`(?m)^` + regexp.QuoteMeta(name) + `=.*$`)
	replacement := name + "=" + shellQuote(value)
	return pattern.ReplaceAllStringFunc(content, func(string) string {
		return replacement
	})
}

// bundleArchiveName resolves the versioned sdp-agent tarball, e.g.
// sdp-agent-v0.6.7-amd64.tar.gz. The name tracks release-version.json and
// GOARCH so one glance shows the version and target architecture.
func bundleArchiveName() string {
	return fmt.Sprintf("sdp-agent-v%s-%s.tar.gz", expectedLocalAgentVersion, runtime.GOARCH)
}

func (s *Server) findBundleArchive() (string, string, bool) {
	for _, name := range []string{bundleArchiveName(), "quic-remote-agent-linux-amd64.tar.gz"} {
		if path, ok := s.findBundleFile(name); ok {
			return path, name, true
		}
		if alt := filepath.Join(filepath.Dir(s.bundleDir), name); alt != "" {
			if _, err := os.Stat(alt); err == nil {
				return alt, name, true
			}
		}
	}
	// Fall back to any sdp-agent-v*.tar.gz next to the bundle dir so older
	// or arm64 builds remain downloadable without code changes.
	if dir := filepath.Dir(s.bundleDir); dir != "" {
		if entries, err := os.ReadDir(dir); err == nil {
			for _, entry := range entries {
				name := entry.Name()
				if !entry.IsDir() && strings.HasPrefix(name, "sdp-agent-v") && strings.HasSuffix(name, ".tar.gz") {
					return filepath.Join(dir, name), name, true
				}
			}
		}
	}
	return "", "", false
}

func (s *Server) handleBundleArchive(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	archivePath, archiveName, ok := s.findBundleArchive()
	if !ok {
		http.Error(w, "archive not found: "+bundleArchiveName(), http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, archiveName))
	http.ServeFile(w, r, archivePath)
}

func (s *Server) handleOpenBundleFolder(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	dir := s.bundleDir
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	if s.webMode {
		// Headless deployment: the operator is on another machine, so opening
		// the server's file manager is meaningless.
		writeJSON(w, map[string]any{"ok": false, "path": dir, "error": "web 模式无法打开服务器目录"})
		return
	}
	if runtime.GOOS == "windows" {
		_ = exec.Command("explorer", dir).Start()
	} else if runtime.GOOS == "darwin" {
		_ = exec.Command("open", dir).Start()
	} else {
		_ = exec.Command("xdg-open", dir).Start()
	}
	writeJSON(w, map[string]any{"ok": true, "path": dir})
}

func (s *Server) handleBundleInfo(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	listen, err := normalizeAgentListen(r.URL.Query().Get("listen"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	base := s.managerPublicURL(r.Host)
	manifest := s.bundleManifest()
	// The manual shown in the GUI reuses this command verbatim. Carrying the
	// listen override here keeps host:port knowledge in one place instead of
	// letting the frontend rewrite the pipeline.
	curlCommand := fmt.Sprintf("curl %s %s/api/bundle/install.sh | sudo bash%s", s.curlFlags(), base, agentInstallListenArgs(listen))
	writeJSON(w, map[string]any{
		"ok":                  true,
		"bundle_version":      expectedLocalAgentVersion,
		"base_url":            base,
		"install_script":      base + "/api/bundle/install.sh",
		"archive_url":         base + "/api/bundle/archive",
		"archive_name":        bundleArchiveName(),
		"loader_url":          base + "/api/bundle/quic-loader",
		"business_loader_url": base + "/api/bundle/business-loader",
		"seed_loader_url":     base + "/api/bundle/seed-loader",
		"wg_loader_url":       base + "/api/bundle/wg-loader",
		"agent_url":           base + "/api/bundle/quic-remote-agent",
		"agentctl_url":        base + "/api/bundle/agentctl",
		"iperf3_url":          base + "/api/bundle/iperf3",
		"bundle_ready":        s.validateRequiredRemoteBundle() == nil,
		"wg_loader_bundled":   s.bundleFileExists("wg-loader"),
		"samples_csv_bundled": s.bundleFileExists(filepath.Join("samples", "users_base_info.csv")),
		"seed_loader_bundled": s.bundleFileExists("seed-loader"),
		"iperf3_bundled":      s.bundleFileExists("iperf3"),
		"curl_command":        curlCommand,
		"secure_curl_command": curlCommand,
		"enrollment_token":    s.enrollmentToken,
		"bundle_dir":          s.bundleDir,
		"bundle_manifest":     manifest,
	})
}

func (s *Server) bundleManifest() map[string]any {
	out := map[string]any{}
	manifestPath, ok := s.findBundleFile("manifest.json")
	if !ok {
		return out
	}
	b, err := os.ReadFile(manifestPath)
	if err != nil {
		return out
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	_ = json.Unmarshal(b, &out)
	return out
}

func (s *Server) handleBundleManifest(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	manifestPath, ok := s.findBundleFile("manifest.json")
	if !ok {
		http.Error(w, "bundle manifest not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	http.ServeFile(w, r, manifestPath)
}

func (s *Server) expectedBundleRevision() string {
	return healthString(s.bundleManifest()["bundle_revision"])
}

func (s *Server) applyBundleUpdateState(agent *Agent) {
	agent.BundleMismatch = false
	agent.BundleMismatchReason = ""
	if strings.TrimSpace(agent.Version) == "" {
		agent.UpdateAvailable = false
		return
	}
	agent.UpdateAvailable = !agentVersionAtLeast(agent.Version, expectedLocalAgentVersion)
	// 修订闸门只针对"语义版本相同但构建不同"的情况：0.6.6 时期 agent 源码在版本号
	// 未 bump 的情况下继续演进（10+ 次提交），同版本旧构建被版本闸门放行、GUI 恒显
	// "已最新"、更新按钮被禁用，双端修复只生效一半时看起来像"修过的问题在新包里复现"。
	// 版本更低仍由版本闸门提示；版本更高的 Agent 不反向打扰。
	sameVersion := agentVersionAtLeast(agent.Version, expectedLocalAgentVersion) &&
		agentVersionAtLeast(expectedLocalAgentVersion, agent.Version)
	if !sameVersion {
		return
	}
	expected := strings.TrimSpace(s.expectedBundleRevision())
	actual := strings.TrimSpace(agent.BundleRevision)
	if expected == "" || actual == "" || actual == expected {
		return
	}
	agent.BundleMismatch = true
	agent.BundleMismatchReason = fmt.Sprintf("Agent 构建修订 %s 与 Manager 发布包 %s 不一致（版本号同为 %s），请在终端管理更新 Agent",
		revisionPrefix(actual), revisionPrefix(expected), agent.Version)
	agent.UpdateAvailable = true
}

func revisionPrefix(value string) string {
	if len(value) > 12 {
		return value[:12]
	}
	return value
}

func agentVersionAtLeast(version, expected string) bool {
	parse := func(value string) []int {
		value = strings.TrimPrefix(strings.TrimSpace(value), "v")
		parts := strings.Split(value, ".")
		if len(parts) > 3 {
			parts = parts[:3]
		}
		result := make([]int, 3)
		for i, part := range parts {
			result[i], _ = strconv.Atoi(part)
		}
		return result
	}
	actualParts, expectedParts := parse(version), parse(expected)
	for i := 0; i < 3; i++ {
		actual, wanted := actualParts[i], expectedParts[i]
		if actual != wanted {
			return actual > wanted
		}
	}
	return true
}

func managerPublicHost(requestHost string) string {
	host, port, err := net.SplitHostPort(requestHost)
	if err != nil {
		host = requestHost
		port = strconv.Itoa(defaultManagerPort)
	}
	if host != "127.0.0.1" && host != "localhost" && host != "::1" && host != "" {
		if port == "" {
			return host
		}
		return net.JoinHostPort(host, port)
	}
	ifaces, err := net.Interfaces()
	if err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, addrErr := iface.Addrs()
			if addrErr != nil {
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
				if ip == nil || ip.IsLoopback() {
					continue
				}
				if v4 := ip.To4(); v4 != nil {
					if isBadAdvertiseIPv4(v4) {
						continue
					}
					return net.JoinHostPort(v4.String(), port)
				}
			}
		}
	}
	return net.JoinHostPort("127.0.0.1", port)
}

func (s *Server) managerScheme() string {
	if s.webTLS {
		return "https"
	}
	return "http"
}

// curlFlags are the flags install commands use to fetch from this Manager.
// The built-in certificate is self-signed, so https downloads need -k; a
// deployment with a trusted certificate can edit the generated command.
func (s *Server) curlFlags() string {
	if s.webTLS {
		return "-fsSLk"
	}
	return "-fsSL"
}

func (s *Server) managerPublicURL(requestHost string) string {
	if strings.TrimSpace(s.publicURL) != "" {
		return strings.TrimRight(strings.TrimSpace(s.publicURL), "/")
	}
	return s.managerScheme() + "://" + managerPublicHost(requestHost)
}

// learnAgentManagerURL asks the Agent for the Manager URLs it actually polls
// (exposed on /health by every deployed release) and returns the first one,
// normalized. The Agent's own refresh loop proves those URLs work from its
// site, whereas the Manager's advertised address can be unroutable there: an
// Agent behind the public relay hangs for eight seconds on a LAN bundle URL
// and its update is rejected before it starts, while a -public-url relay
// address is unreachable from the office LAN (no NAT hairpin). Failing over to
// "" keeps the previous advertisement, so Agents that cannot answer keep
// working exactly as before.
func (s *Server) learnAgentManagerURL(agent Agent) string {
	response, err := s.dispatchAgentRequest(agent, http.MethodGet, "/health", nil, nil, 10*time.Second)
	if err != nil || response.StatusCode != http.StatusOK {
		return ""
	}
	var health struct {
		ManagerURLs []string `json:"manager_urls"`
	}
	if err := json.Unmarshal(response.Body, &health); err != nil {
		return ""
	}
	for _, raw := range health.ManagerURLs {
		base := strings.TrimRight(strings.TrimSpace(raw), "/")
		if base == "" {
			continue
		}
		if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
			base = "http://" + base
		}
		return base
	}
	return ""
}

func (s *Server) managerURLServesCurrentBundle(base string) bool {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/bundle/manifest", nil)
	if err != nil {
		return false
	}
	client := http.DefaultClient
	if s.webTLS && strings.HasPrefix(strings.ToLower(base), "https://") {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // The built-in Manager certificate is self-signed.
		client = &http.Client{Transport: transport}
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var manifest map[string]any
	if json.NewDecoder(resp.Body).Decode(&manifest) != nil {
		return false
	}
	return healthString(manifest["bundle_revision"]) == s.expectedBundleRevision()
}

func (s *Server) managerPublicURLForAgent(agent Agent, requestHost string) string {
	if strings.TrimSpace(s.publicURL) != "" {
		return strings.TrimRight(strings.TrimSpace(s.publicURL), "/")
	}
	host := strings.TrimSpace(agent.Host)
	if host == "" {
		if parsed, err := url.Parse(strings.TrimSpace(agent.BaseURL)); err == nil {
			host = parsed.Hostname()
		}
	}
	if source := localSourceIPv4ForHost(host); source != "" {
		_, port, err := net.SplitHostPort(requestHost)
		if err != nil || port == "" {
			port = strconv.Itoa(defaultManagerPort)
		}
		return s.managerScheme() + "://" + net.JoinHostPort(source, port)
	}
	return s.managerPublicURL(requestHost)
}

func localSourceIPv4ForHost(host string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return ""
	}
	dialer := net.Dialer{Timeout: 500 * time.Millisecond}
	conn, err := dialer.Dial("udp4", net.JoinHostPort(host, "9"))
	if err != nil {
		return ""
	}
	defer conn.Close()
	local := conn.LocalAddr().(*net.UDPAddr)
	if local == nil || local.IP == nil || local.IP.IsLoopback() {
		return ""
	}
	return local.IP.String()
}

func isBadAdvertiseIPv4(ip net.IP) bool {
	return ip[0] == 169 && ip[1] == 254 || ip[0] == 198 && (ip[1] == 18 || ip[1] == 19)
}

func (s *Server) handleBundleAgentBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "quic-remote-agent")
}

func (s *Server) handleBundleAgentctlBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "agentctl")
}

func (s *Server) handleBundleOfflineInstaller(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "install-agent.sh")
}

func (s *Server) handleBundleSHA256Sums(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "SHA256SUMS")
}

func (s *Server) handleBundleLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "quic-loader")
}

func (s *Server) handleBundleBusinessLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "business-loader")
}

func (s *Server) handleBundleSeedLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "seed-loader")
}

func (s *Server) handleBundleWGLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "wg-loader")
}

func (s *Server) handleBundleWireGuardGoBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "wireguard-go")
}

func (s *Server) handleBundleIperf3Binary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "iperf3")
}

func (s *Server) handleBundleLinuxRPM(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	name := path.Base(strings.TrimPrefix(r.URL.Path, "/api/bundle/linux-rpms/"))
	if name == "." || name == "/" || !strings.HasSuffix(name, ".rpm") {
		http.Error(w, "rpm not found", http.StatusNotFound)
		return
	}
	if s.bundleFileExists(filepath.Join("linux-rpms", name)) {
		s.serveBundleBinary(w, r, filepath.Join("linux-rpms", name))
		return
	}
	s.serveBundleBinary(w, r, name)
}

// The default user pool travels with the bundle so a fresh Agent can serve
// the GUI's csv_path from disk instead of downloading tens of MB per run.
func (s *Server) handleBundleSample(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	name := path.Base(strings.TrimPrefix(r.URL.Path, "/api/bundle/samples/"))
	if name == "." || name == "/" || !strings.EqualFold(filepath.Ext(name), ".csv") {
		http.Error(w, "sample not found", http.StatusNotFound)
		return
	}
	s.serveBundleBinary(w, r, filepath.Join("samples", name))
}

func (s *Server) handleBundleAsset(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	name := strings.TrimPrefix(r.URL.Path, "/api/bundle/assets/")
	if name == "" || name == "." || name == ".." || strings.Contains(name, "..") {
		http.Error(w, "asset not found", http.StatusNotFound)
		return
	}
	s.serveBundleBinary(w, r, filepath.Join("assets", filepath.FromSlash(name)))
}

func bundleFileExists(bundleDir, name string) bool {
	s := &Server{bundleDir: bundleDir}
	return s.bundleFileExists(name)
}

func (s *Server) bundleFileExists(name string) bool {
	_, ok := s.findBundleFile(name)
	return ok
}

func (s *Server) requiredRemoteBundleFiles() []string {
	return []string{"quic-remote-agent", "agentctl", "install-agent.sh", "SHA256SUMS", "quic-loader", "business-loader", "seed-loader", "wg-loader", "wireguard-go"}
}

func (s *Server) validateRequiredRemoteBundle() error {
	missing := []string{}
	for _, name := range s.requiredRemoteBundleFiles() {
		if !s.bundleFileExists(name) {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("Linux Agent bundle is incomplete under %s; missing: %s. Rebuild desktop package to generate dist/sdp-agent-v%s-%s before updating remote agents", s.bundleDir, strings.Join(missing, ", "), expectedLocalAgentVersion, runtime.GOARCH)
	}
	return nil
}

func (s *Server) serveBundleBinary(w http.ResponseWriter, r *http.Request, name string) {
	target, ok := s.findBundleFile(name)
	if !ok {
		http.Error(w, "bundle binary not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, path.Base(name)))
	http.ServeFile(w, r, target)
}

func (s *Server) handleAgentProxy(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}

	var req struct {
		TargetURL string            `json:"target_url"`
		Method    string            `json:"method"`
		Headers   map[string]string `json:"headers"`
		Body      string            `json:"body"`
	}

	// This proxy forwards CSV/scenario content the GUI attaches to job-start
	// requests, which is not size-capped at the Agent (large user pools can run
	// tens of MB), so it needs a much larger ceiling than decodeJSONMaxBytes.
	// The cap still exists -- without any limit, an unauthenticated body could
	// be made arbitrarily large.
	const agentProxyMaxBytes = 128 << 20
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, agentProxyMaxBytes)).Decode(&req); err != nil {
		writeManagerAPIError(w, r, apierr.New(http.StatusBadRequest, "PROXY_PAYLOAD_INVALID", "validation", "Manager 代理请求体格式错误").
			WithWhere(apierr.Where{Component: "agent.proxy", Field: "body"}).
			WithCause(err.Error()).
			WithHint("请求体应为 JSON，包含 target_url、method、headers、body 字段", "target_url 指向要调用的 Agent 完整接口地址，例如 http://127.0.0.1:60442/api/seed/start").
			WithDetails(map[string]any{"max_bytes": agentProxyMaxBytes}))
		return
	}

	targetURL := strings.TrimSpace(req.TargetURL)
	if targetURL == "" {
		writeManagerValidationError(w, r, "VALIDATION_REQUIRED", "target_url", "缺少代理目标地址 target_url", "请求体中的 target_url 为空", "在请求体提供目标 Agent 的完整 URL，例如 http://127.0.0.1:60442/api/seed/start")
		return
	}

	u, err := url.Parse(targetURL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		cause := "target_url 不是合法的绝对 URL"
		if err != nil {
			cause = err.Error()
		}
		writeManagerAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_FORMAT", "validation", "代理目标地址 target_url 格式不正确").
			WithWhere(apierr.Where{Component: "agent.proxy", Field: "target_url", Target: targetURL}).
			WithCause(cause).
			WithHint("target_url 需包含协议、主机和端口，例如 http://127.0.0.1:60442/api/seed/start").
			WithDetails(map[string]any{"field": "target_url", "target_url": targetURL}))
		return
	}
	if strings.HasSuffix(strings.TrimRight(u.Path, "/"), "/categraf-config") {
		writeManagerAPIError(w, r, apierr.New(http.StatusForbidden, "ENDPOINT_RESTRICTED", "auth", "该接口只能由 Manager 部署流程调用").
			WithWhere(apierr.Where{Component: "agent.proxy", Target: targetURL}).
			WithCause("/categraf-config 会下发改写后的采集端配置，禁止通过通用代理转发").
			WithHint("请使用 Manager 的资源监控部署流程，而不是直接代理该接口"))
		return
	}

	isDiagAction := isDiagActionPath(u.Path)
	if isDiagAction && !s.authorizeMCPControl(w, r) {
		return
	}
	// Loopback callers (desktop shell, CLI, MCP child) may address a manually
	// entered Agent. A remote web operator must target a registered Agent or the
	// local Agent; otherwise this endpoint would forward arbitrary intranet
	// requests on the operator's behalf.
	agent, requestPath, found := s.findAgentByTarget(targetURL, isLoopbackPeer(r.RemoteAddr))
	if !found {
		writeManagerAPIError(w, r, apierr.New(http.StatusNotFound, "AGENT_NOT_FOUND", "not_found", "未找到目标 Agent，或当前来源不允许代理该地址").
			WithWhere(apierr.Where{Component: "agent.proxy", Target: targetURL}).
			WithCause("target_url 未匹配任何已注册 Agent，也不是当前 Manager 托管的本机 Agent；非本机来源不允许访问未注册的直连地址").
			WithHint("刷新终端列表，确认目标 Agent 已注册且 base_url 与请求一致", "如为远程 Web 访问，请先在终端管理注册该 Agent", "如为本机节点，请确认请求地址与 Manager 的 -local-agent-url 一致（默认 http://127.0.0.1:60442）").
			WithDetails(map[string]any{"target_url": targetURL, "allow_unregistered_direct": isLoopbackPeer(r.RemoteAddr)}))
		return
	}
	if req.Headers == nil {
		req.Headers = map[string]string{}
	}
	if strings.TrimSpace(req.Headers[requestIDHeader]) == "" {
		if id := apierr.RequestIDFrom(r); id != "" {
			req.Headers[requestIDHeader] = id
		}
	}
	requestBody := []byte(req.Body)
	if isDiagAction {
		if err := s.authorizeContainerControl(r, agent, requestBody); err != nil {
			if writeContainerControlError(w, err) {
				return
			}
			writeManagerAPIError(w, r, apierr.New(http.StatusForbidden, "CONTAINER_CONTROL_DENIED", "auth", "容器诊断操作未通过 Manager 授权").
				WithWhere(apierr.Where{Component: "agent.proxy", Target: targetURL}).
				WithCause(err.Error()).
				WithHint("确认目标节点与容器属于允许的控制范围，且未违反只读/保护规则"))
			return
		}
		requestBody = enrichDiagControlBody(agent, requestBody)
		requestPath = "/api/diag/action"
		if u.RawQuery != "" {
			requestPath += "?" + u.RawQuery
		}
	}
	requestBody, lease, leaseErr := s.prepareIperfRequest(agent, requestPath, requestBody)
	if leaseErr != nil {
		writeManagerAPIError(w, r, apierr.New(http.StatusConflict, "IPERF_LEASE_CONFLICT", "conflict", "iperf3 端口租约冲突").
			WithWhere(apierr.Where{Component: "agent.proxy", Target: targetURL}).
			WithCause(leaseErr.Error()).
			WithHint("检查该 Agent 上是否已有 iperf3 服务端/客户端任务占用同一端口", "等待旧任务结束或停止旧任务后重试"))
		return
	}
	if strings.HasSuffix(strings.TrimSuffix(requestPath, "?"), "/stop") {
		s.prepareIperfStop(agent, requestPath)
	}
	// A start carries the caller's idempotency key. A duplicate that already
	// resolved to a job is answered with that job so the GUI keeps polling the
	// original run instead of adding a second loader against the same target.
	requestID := strings.TrimSpace(req.Headers[requestIDHeader])
	isStart := isJobStartRequest(req.Method, requestPath)
	if isStart && requestID != "" {
		if jobID, ok := resolvedStartJobID(agent.ID, requestID); ok {
			writeJSON(w, map[string]any{"job_id": jobID, "status": "duplicate", "duplicate": true})
			if lease != nil {
				s.releaseIperfLease(*lease)
			}
			return
		}
		if !reserveStartKey(agent.ID, requestID) {
			writeManagerAPIError(w, r, apierr.New(http.StatusConflict, "START_IN_FLIGHT", "conflict", "相同幂等键的启动请求正在处理中").
				WithWhere(apierr.Where{Component: "agent.proxy", Target: targetURL}).
				WithCause("请求头 X-Request-Id 与正在进行的启动请求重复："+requestID).
				WithHint("等待当前启动请求返回结果", "如确认需要重新发起，请更换新的 X-Request-Id").
				WithDetails(map[string]any{"request_id": requestID, "agent_id": agent.ID}).
				WithRetryable(true))
			if lease != nil {
				s.releaseIperfLease(*lease)
			}
			return
		}
	}
	dispatched, err := s.dispatchAgentRequest(agent, req.Method, requestPath, req.Headers, requestBody, agentProxyTimeout(requestPath, len(requestBody)))
	if err != nil {
		if lease != nil {
			s.releaseIperfLease(*lease)
		}
		if isStart && requestID != "" {
			releaseStartKey(agent.ID, requestID)
		}
		log.Printf("[error] proxy failed for %s: %v", targetURL, err)
		writeManagerAPIError(w, r, agentDispatchError(r, agent, targetURL, err))
		return
	}
	if isStart && requestID != "" {
		completeStartKey(agent.ID, requestID, dispatched.Body)
	}
	b := dispatched.Body
	if dispatched.StatusCode >= 200 && dispatched.StatusCode < 300 {
		s.persistMonitoringTerminalSnapshot(requestPath, b)
	}
	if lease != nil {
		if dispatched.StatusCode >= 200 && dispatched.StatusCode < 300 {
			s.commitIperfLease(lease, dispatched.Body)
		} else {
			s.releaseIperfLease(*lease)
		}
	}

	// Intercept and augment status/summary if it's a known agent or local.
	subPath := u.Path
	if strings.Contains(subPath, "/status") || strings.Contains(subPath, "/api/run/") {
		b = s.maybeFillStatusSummary(subPath, u.Hostname(), b)
	}

	for k, v := range dispatched.Headers {
		w.Header()[k] = v
	}
	w.WriteHeader(dispatched.StatusCode)
	_, _ = w.Write(b)
}

func (s *Server) rewriteRunStartBody(raw []byte) []byte {
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return raw
	}
	if payload["csv_content"] == nil || payload["csv_name"] == nil {
		return raw
	}
	csvContent := fmt.Sprint(payload["csv_content"])
	csvName := fmt.Sprint(payload["csv_name"])
	jobID := time.Now().Format("20060102-150405") + "-" + fmt.Sprintf("%d", time.Now().UnixNano()%100000)

	dir := filepath.Join(s.localWorkDir, jobID)
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(dir, csvName), []byte(csvContent), 0o644)

	if b, err := json.Marshal(payload); err == nil {
		return b
	}
	return raw
}

func (s *Server) maybeFillStatusSummary(reqPath string, targetHost string, raw []byte) []byte {
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return raw
	}
	if payload["summary"] != nil {
		return raw
	}
	if !isLoopbackHost(targetHost) {
		return raw
	}
	jobID := jobIDFromStatusPath(reqPath)
	if jobID == "" {
		return raw
	}
	summaryRel := "summary.json"
	liveRel := "live_summary.json"

	candidates := []string{
		filepath.Join(s.localWorkDir, jobID, summaryRel),
		filepath.Join(s.localWorkDir, jobID, liveRel),
		filepath.Join(s.localWorkDir, jobID, "output", summaryRel),
		filepath.Join(s.localWorkDir, jobID, "output", liveRel),
	}

	for _, p := range candidates {
		if st, statErr := os.Stat(p); statErr == nil && st.Size() > 0 && st.Size() <= 24<<20 {
			data, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			var sum map[string]any
			if err := json.Unmarshal(data, &sum); err == nil {
				payload["summary"] = sum
				if b, err := json.Marshal(payload); err == nil {
					return b
				}
			}
		}
	}
	return raw
}

func (s *Server) deployAgent(host string, port int, user, password, managerIP, listen string) {
	log.Printf("Starting deployment to %s (manager at %s)", host, managerIP)
	config := &ssh.ClientConfig{
		User: user,
		Auth: []ssh.AuthMethod{
			ssh.Password(password),
		},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         10 * time.Second,
	}
	client, err := ssh.Dial("tcp", fmt.Sprintf("%s:%d", host, port), config)
	if err != nil {
		log.Printf("deploy failed: %v", err)
		return
	}
	defer client.Close()

	session, err := client.NewSession()
	if err != nil {
		log.Printf("session failed: %v", err)
		return
	}
	defer session.Close()

	installCmd := s.agentRemoteInstallCommand(managerIP, listen)
	log.Printf("executing remote command: %s", installCmd)
	_ = session.Run(installCmd)
	log.Printf("deployment to %s finished", host)
}

func (s *Server) connectSSHManagedAgent(req sshAgentRequest) (Agent, *SSHTunnel, []string, error) {
	req.Host = strings.TrimSpace(req.Host)
	req.User = strings.TrimSpace(req.User)
	req.Name = strings.TrimSpace(req.Name)
	if req.Host == "" || req.User == "" {
		return Agent{}, nil, nil, fmt.Errorf("ssh host and user are required")
	}
	if req.Port <= 0 {
		req.Port = 22
	}
	if req.Name == "" {
		host := strings.TrimPrefix(strings.TrimPrefix(req.Host, "jmeter-"), "JMETER-")
		if host == "" {
			host = "local"
		}
		req.Name = "sdp-agent-" + host
	}
	if strings.TrimSpace(req.RemoteAgentHost) == "" {
		req.RemoteAgentHost = "127.0.0.1"
	}
	if req.RemoteAgentPort <= 0 {
		req.RemoteAgentPort = defaultLocalAgentPort
	}
	if strings.TrimSpace(req.InstallDir) == "" {
		req.InstallDir = defaultSSHInstallDir(req.User)
	}
	logs := []string{fmt.Sprintf("connecting ssh %s@%s:%d", req.User, req.Host, req.Port)}
	client, err := sshDialFromRequest(req)
	if err != nil {
		return Agent{}, nil, logs, fmt.Errorf("ssh connect failed: %w", err)
	}
	resolvedInstallDir, err := resolveSSHInstallDir(client, req.InstallDir)
	if err != nil {
		_ = client.Close()
		return Agent{}, nil, logs, fmt.Errorf("resolve remote install dir failed: %w", err)
	}
	if resolvedInstallDir != req.InstallDir {
		logs = append(logs, fmt.Sprintf("remote install dir resolved: %s -> %s", req.InstallDir, resolvedInstallDir))
		req.InstallDir = resolvedInstallDir
	}
	if req.User != "root" && strings.HasPrefix(req.InstallDir, "/opt/") {
		logs = append(logs, fmt.Sprintf("warning: user %s may not have write permission to %s; ordinary users should use $HOME/quic-remote or another writable directory", req.User, req.InstallDir))
	}
	if req.UploadBundle {
		out, uploadErr := s.uploadRemoteAgentBundleOverSSH(client, req)
		logs = append(logs, out)
		if uploadErr != nil {
			_ = client.Close()
			return Agent{}, nil, logs, fmt.Errorf("upload remote agent bundle failed: %w", uploadErr)
		}
	}
	if req.EnsureAgent {
		out, ensureErr := ensureRemoteAgentOverSSH(client, req)
		logs = append(logs, out)
		if ensureErr != nil {
			_ = client.Close()
			return Agent{}, nil, logs, fmt.Errorf("ensure remote agent failed: %w", ensureErr)
		}
	}
	localPort := req.LocalPort
	if localPort <= 0 {
		localPort, err = pickFreeLocalPort()
		if err != nil {
			_ = client.Close()
			return Agent{}, nil, logs, fmt.Errorf("allocate local port failed: %w", err)
		}
	}
	localAddr := fmt.Sprintf("127.0.0.1:%d", localPort)
	baseURL := "http://" + localAddr
	tunnelID := baseURL
	s.stopSSHTunnel(tunnelID)
	ln, err := net.Listen("tcp", localAddr)
	if err != nil {
		_ = client.Close()
		return Agent{}, nil, logs, fmt.Errorf("listen local tunnel %s failed: %w", localAddr, err)
	}
	tunnel := &SSHTunnel{
		ID:           tunnelID,
		SSHHost:      req.Host,
		SSHPort:      req.Port,
		SSHUser:      req.User,
		LocalPort:    localPort,
		RemoteHost:   req.RemoteAgentHost,
		RemotePort:   req.RemoteAgentPort,
		AgentBaseURL: baseURL,
		DisplayName:  firstNonEmpty(req.Name, req.Host),
		StartedAt:    time.Now(),
		listener:     ln,
		client:       client,
		stop:         make(chan struct{}),
	}
	s.mu.Lock()
	s.sshTunnels[tunnelID] = tunnel
	s.mu.Unlock()
	go tunnel.serve()
	if err := waitForAgentHealth(baseURL, 10*time.Second); err != nil {
		tunnel.stopTunnel()
		return Agent{}, nil, append(logs, fmt.Sprintf("ssh tunnel health failed: %v", err)), fmt.Errorf("ssh tunnel established but agent health check failed: %w", err)
	}
	logs = append(logs, "ssh managed agent health check passed")
	agent := Agent{
		ID:            tunnelID,
		BaseURL:       baseURL,
		Label:         firstNonEmpty(req.Name, req.Host),
		Name:          firstNonEmpty(req.Name, req.Host),
		DisplayName:   firstNonEmpty(req.Name, req.Host),
		Host:          "127.0.0.1",
		AgentPort:     localPort,
		Status:        "online",
		LastSeen:      time.Now(),
		AuthToken:     strings.TrimSpace(req.AuthToken),
		Transport:     "ssh_tunnel",
		SSHHost:       req.Host,
		SSHPort:       req.Port,
		SSHUser:       req.User,
		SSHInstallDir: req.InstallDir,
		SSHRemoteHost: req.RemoteAgentHost,
		SSHRemotePort: req.RemoteAgentPort,
		SSHLocalPort:  localPort,
		SSHAutoReconnect: req.AutoReconnect && (strings.TrimSpace(req.Password) != "" ||
			strings.TrimSpace(req.PrivateKey) != ""),
		SSHEnsureAgent:  req.EnsureAgent,
		SSHUploadBundle: req.UploadBundle,
		RemoteAgentURL:  fmt.Sprintf("http://%s:%d", req.RemoteAgentHost, req.RemoteAgentPort),
	}
	if agent.SSHAutoReconnect {
		agent.SSHPassword = req.Password
		agent.SSHPrivateKey = req.PrivateKey
	}
	s.upsert(agent)
	go func() {
		time.Sleep(2 * time.Second)
		s.refreshHealthOnce()
	}()
	logs = append(logs, fmt.Sprintf("ssh tunnel ready: %s -> %s:%d", baseURL, req.RemoteAgentHost, req.RemoteAgentPort))
	return agent, tunnel, logs, nil
}

func (s *Server) restoreSSHTunnels() {
	time.Sleep(300 * time.Millisecond)
	s.mu.Lock()
	agents := make([]Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		if agent.Transport == "ssh_tunnel" && agent.SSHAutoReconnect {
			agents = append(agents, agent)
		}
	}
	s.mu.Unlock()
	for _, agent := range agents {
		req := sshAgentRequest{
			Name:            firstNonEmpty(agent.DisplayName, agent.Name, agent.Label, agent.SSHHost),
			Host:            agent.SSHHost,
			Port:            agent.SSHPort,
			User:            agent.SSHUser,
			Password:        agent.SSHPassword,
			PrivateKey:      agent.SSHPrivateKey,
			RemoteAgentHost: firstNonEmpty(agent.SSHRemoteHost, remoteHostFromURL(agent.RemoteAgentURL), "127.0.0.1"),
			RemoteAgentPort: firstNonZero(agent.SSHRemotePort, remotePortFromURL(agent.RemoteAgentURL), defaultLocalAgentPort),
			LocalPort:       firstNonZero(agent.SSHLocalPort, agent.AgentPort, 0),
			InstallDir:      firstNonEmpty(agent.SSHInstallDir, defaultSSHInstallDir(agent.SSHUser)),
			AuthToken:       agent.AuthToken,
			EnsureAgent:     agent.SSHEnsureAgent,
			UploadBundle:    agent.SSHUploadBundle,
			AutoReconnect:   true,
		}
		if strings.TrimSpace(req.Host) == "" || strings.TrimSpace(req.User) == "" ||
			(strings.TrimSpace(req.Password) == "" && strings.TrimSpace(req.PrivateKey) == "") {
			s.markSSHRestoreFailed(agent.ID, "SSH 自动恢复缺少 host/user/password/private_key")
			continue
		}
		if _, _, logs, err := s.connectSSHManagedAgent(req); err != nil {
			detail := err.Error()
			if len(logs) > 0 {
				detail = detail + " | " + strings.Join(logs, " | ")
			}
			s.markSSHRestoreFailed(agent.ID, detail)
			log.Printf("restore ssh managed agent %s failed: %v", agent.ID, err)
			continue
		}
		log.Printf("restored ssh managed agent %s via %s:%d", agent.ID, req.Host, req.Port)
	}
}

func (s *Server) markSSHRestoreFailed(id string, detail string) {
	s.mu.Lock()
	if agent, ok := s.agents[id]; ok {
		agent.Status = "offline"
		agent.LastError = "SSH 自动恢复失败: " + detail
		s.agents[id] = agent
	}
	s.mu.Unlock()
	s.saveStore()
}

func remoteHostFromURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	return u.Hostname()
}

func remotePortFromURL(raw string) int {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return 0
	}
	port := u.Port()
	if port == "" {
		return 0
	}
	n, _ := strconv.Atoi(port)
	return n
}

func firstNonZero(values ...int) int {
	for _, value := range values {
		if value > 0 {
			return value
		}
	}
	return 0
}

func waitForAgentHealth(baseURL string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	client := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Internal SSH tunnel health probe.
		},
	}
	var lastErr error
	for time.Now().Before(deadline) {
		resp, err := client.Get(strings.TrimRight(baseURL, "/") + "/health")
		if err == nil && resp != nil && resp.StatusCode == http.StatusOK {
			_ = resp.Body.Close()
			return nil
		}
		if resp != nil {
			lastErr = fmt.Errorf("health status %d", resp.StatusCode)
			_ = resp.Body.Close()
		} else if err != nil {
			lastErr = err
		}
		time.Sleep(500 * time.Millisecond)
	}
	if lastErr == nil {
		lastErr = errors.New("health probe timed out")
	}
	return lastErr
}

func sshDialFromRequest(req sshAgentRequest) (*ssh.Client, error) {
	auths := []ssh.AuthMethod{}
	if strings.TrimSpace(req.Password) != "" {
		auths = append(auths, ssh.Password(req.Password))
	}
	if strings.TrimSpace(req.PrivateKey) != "" {
		signer, err := ssh.ParsePrivateKey([]byte(req.PrivateKey))
		if err != nil {
			return nil, fmt.Errorf("parse private key failed: %w", err)
		}
		auths = append(auths, ssh.PublicKeys(signer))
	}
	if len(auths) == 0 {
		return nil, fmt.Errorf("password or private_key is required")
	}
	port := req.Port
	if port <= 0 {
		port = 22
	}
	config := &ssh.ClientConfig{
		User:            strings.TrimSpace(req.User),
		Auth:            auths,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         10 * time.Second,
	}
	return ssh.Dial("tcp", net.JoinHostPort(strings.TrimSpace(req.Host), strconv.Itoa(port)), config)
}

func ensureRemoteAgentOverSSH(client *ssh.Client, req sshAgentRequest) (string, error) {
	dir := strings.TrimSpace(req.InstallDir)
	if dir == "" {
		dir = defaultSSHInstallDir(req.User)
	}
	resolvedDir, err := resolveSSHInstallDir(client, dir)
	if err != nil {
		return "", err
	}
	dir = resolvedDir
	listen := fmt.Sprintf("127.0.0.1:%d", req.RemoteAgentPort)
	tokenArg := ""
	if strings.TrimSpace(req.AuthToken) != "" {
		tokenArg = " -auth-token " + shellQuote(req.AuthToken)
	}
	cmd := fmt.Sprintf(`set -e
mkdir -p %[1]s/remote-jobs
if [ ! -x %[1]s/quic-remote-agent ]; then
  echo "remote agent binary not found: %[1]s/quic-remote-agent"
  exit 11
fi
if curl -fsS --max-time 2 http://127.0.0.1:%[2]d/health >/dev/null 2>&1; then
  echo "remote agent already running on 127.0.0.1:%[2]d"
  exit 0
fi
nohup %[1]s/quic-remote-agent -listen %[3]s -loader-bin %[1]s/quic-loader -business-loader-bin %[1]s/business-loader -seed-loader-bin %[1]s/seed-loader -work-dir %[1]s/remote-jobs -agent-name %[4]s%[5]s > %[1]s/ssh-managed-agent.log 2>&1 &
sleep 1
curl -fsS --max-time 5 http://127.0.0.1:%[2]d/health
`, shellQuote(dir), req.RemoteAgentPort, shellQuote(listen), shellQuote(firstNonEmpty(req.Name, req.Host)), tokenArg)
	return runSSHCommand(client, cmd)
}

func (s *Server) uploadRemoteAgentBundleOverSSH(client *ssh.Client, req sshAgentRequest) (string, error) {
	dir := strings.TrimSpace(req.InstallDir)
	if dir == "" {
		dir = defaultSSHInstallDir(req.User)
	}
	resolvedDir, err := resolveSSHInstallDir(client, dir)
	if err != nil {
		return "", err
	}
	dir = resolvedDir
	files, err := s.remoteBundleFiles()
	if err != nil {
		return "", err
	}
	// Ship the Categraf offline package for the remote architecture too, so
	// the uploaded bundle can preinstall the collector before the first
	// monitoring run instead of pulling it over the test link.
	if assetFile, ok := s.remoteCategrafAssetFile(remoteAgentArchitecture(client)); ok {
		files = append(files, assetFile)
	}
	tmpDir := fmt.Sprintf("%s/.upload-%d", dir, time.Now().UnixNano())
	var logs []string
	setupCmd := fmt.Sprintf(`if ! mkdir -p %[1]s %[2]s/remote-jobs %[2]s/tools/linux-rpms 2>&1; then
  echo "failed to create install dir %[2]s as user $(id -un). Use a writable directory such as $HOME/quic-remote, or grant permission to %[2]s."
  exit 21
fi
`, shellQuote(tmpDir), shellQuote(dir))
	if out, err := runSSHCommand(client, setupCmd); err != nil {
		return out, err
	} else if strings.TrimSpace(out) != "" {
		logs = append(logs, out)
	}
	for _, file := range files {
		remotePath := tmpDir + "/" + file.RemoteName
		if file.SubDir != "" {
			if out, err := runSSHCommand(client, fmt.Sprintf("mkdir -p %s", shellQuote(tmpDir+"/"+file.SubDir))); err != nil {
				return strings.Join(logs, "\n") + "\n" + out, err
			}
			remotePath = tmpDir + "/" + file.SubDir + "/" + file.RemoteName
		}
		if err := scpFileToRemote(client, file.LocalPath, remotePath, file.Mode); err != nil {
			return strings.Join(logs, "\n"), err
		}
		logs = append(logs, fmt.Sprintf("uploaded %s -> %s", filepath.Base(file.LocalPath), remotePath))
	}
	installCmd := fmt.Sprintf(`set -e
systemctl stop quic-remote-agent 2>/dev/null || true
systemctl stop sdp-perf-agent 2>/dev/null || true
for f in manifest.json quic-remote-agent quic-loader business-loader seed-loader wg-loader iperf3; do
  if [ -f %[1]s/$f ]; then
    mv -f %[1]s/$f %[2]s/$f
    chmod +x %[2]s/$f || true
  fi
done
if [ -d %[1]s/samples ]; then
  mkdir -p %[2]s/samples
  cp -f %[1]s/samples/users_base_info.csv %[2]s/samples/ 2>/dev/null || true
fi
if [ -d %[1]s/linux-rpms ]; then
  mkdir -p %[2]s/tools/linux-rpms
  cp -f %[1]s/linux-rpms/*.rpm %[2]s/tools/linux-rpms/ 2>/dev/null || true
fi
# Preinstall the bundled Categraf collector into the managed release layout
# (work_dir/categraf-managed/package-<sha12>) so the first monitoring run does
# not have to pull the archive over the test link. Stale releases from other
# bundle versions are removed while the service is stopped; any failure falls
# back to the Manager-side deploy instead of failing the bundle upload.
if [ -d %[1]s/assets ]; then
  for asset in %[1]s/assets/categraf-*-linux-*.tar.gz; do
    if [ -f "$asset" ]; then
      categraf_sha="$(sha256sum "$asset" | awk '{ print $1 }')"
      categraf_release=%[2]s/remote-jobs/categraf-managed/package-${categraf_sha:0:12}
      if find "$categraf_release" -maxdepth 3 -type f -name categraf 2>/dev/null | grep -q .; then
        echo "categraf collector already preinstalled at $categraf_release"
      else
        if [ -d %[2]s/remote-jobs/categraf-managed ]; then
          for stale in %[2]s/remote-jobs/categraf-managed/package-*; do
            if [ -e "$stale" ] && [ "$stale" != "$categraf_release" ]; then
              rm -rf "$stale"
            fi
          done
        fi
        rm -rf "$categraf_release"
        if mkdir -p "$categraf_release" && tar -xzf "$asset" -C "$categraf_release"; then
          find "$categraf_release" -maxdepth 3 -type f -name categraf -exec chmod 0750 {} + 2>/dev/null || true
          echo "categraf collector preinstalled at $categraf_release"
        else
          rm -rf "$categraf_release"
          echo "categraf preinstall failed; the Manager will deploy it on the first monitoring run"
        fi
      fi
    fi
  done
fi
rm -rf %[1]s
echo "bundle installed to %[2]s"
`, shellQuote(tmpDir), shellQuote(dir))
	out, err := runSSHCommand(client, installCmd)
	logs = append(logs, out)
	return strings.Join(logs, "\n"), err
}

type remoteBundleFile struct {
	LocalPath  string
	RemoteName string
	SubDir     string
	Mode       os.FileMode
	Required   bool
}

func (s *Server) remoteBundleFiles() ([]remoteBundleFile, error) {
	specs := []remoteBundleFile{
		{RemoteName: "manifest.json", Mode: 0o644, Required: true},
		{RemoteName: "quic-remote-agent", Mode: 0o755, Required: true},
		{RemoteName: "quic-loader", Mode: 0o755, Required: true},
		{RemoteName: "business-loader", Mode: 0o755, Required: true},
		{RemoteName: "seed-loader", Mode: 0o755, Required: true},
		{RemoteName: "wg-loader", Mode: 0o755},
		{RemoteName: "iperf3", Mode: 0o755},
		{RemoteName: "users_base_info.csv", SubDir: "samples", Mode: 0o644},
		{RemoteName: "wireguard-tools-1.0.20210914-1.el8.x86_64.rpm", SubDir: "linux-rpms", Mode: 0o644},
		{RemoteName: "kmod-wireguard.rpm", SubDir: "linux-rpms", Mode: 0o644},
		{RemoteName: "wireguard-kernel.rpm", SubDir: "linux-rpms", Mode: 0o644},
		{RemoteName: "wireguard-linux-compat-1.0.20220627.tar.xz", SubDir: "assets/wireguard-compat", Mode: 0o644},
		{RemoteName: "build-wireguard-compat.sh", SubDir: "assets/wireguard-compat", Mode: 0o755},
		{RemoteName: "check-wireguard-build-env.sh", SubDir: "assets/wireguard-compat", Mode: 0o755},
		{RemoteName: "WIREGUARD-COMPAT.md", SubDir: "assets/wireguard-compat", Mode: 0o644},
	}
	out := []remoteBundleFile{}
	for _, spec := range specs {
		name := spec.RemoteName
		if spec.SubDir != "" {
			name = filepath.Join(spec.SubDir, spec.RemoteName)
		}
		path, ok := s.findBundleFile(name)
		if !ok {
			if spec.Required {
				return nil, fmt.Errorf("required bundle file not found: %s under %s", name, s.bundleDir)
			}
			continue
		}
		spec.LocalPath = path
		out = append(out, spec)
	}
	return out, nil
}

// remoteAgentArchitecture probes the remote host with uname -m, defaulting to
// amd64 when the probe fails so a missing uname never blocks the upload.
func remoteAgentArchitecture(client *ssh.Client) string {
	out, err := runSSHCommand(client, "uname -m")
	if err != nil {
		return "amd64"
	}
	return normalizeCategrafArch(out)
}

// remoteCategrafAssetFile resolves the bundled Categraf offline package for a
// normalized architecture so the SSH upload path can ship it alongside the
// Agent binaries. A missing asset is not an error: the Manager-side deploy
// stays the fallback.
func (s *Server) remoteCategrafAssetFile(arch string) (remoteBundleFile, bool) {
	spec, ok := categrafArchives[arch]
	if !ok {
		return remoteBundleFile{}, false
	}
	path, found := s.findBundleFile("assets/" + spec.name)
	if !found {
		return remoteBundleFile{}, false
	}
	return remoteBundleFile{LocalPath: path, RemoteName: spec.name, SubDir: "assets", Mode: 0o644}, true
}

func (s *Server) findBundleFile(name string) (string, bool) {
	bases := []string{}
	if cwd, err := os.Getwd(); err == nil {
		bases = append(bases, cwd)
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		bases = append(bases, exeDir, filepath.Dir(exeDir))
	}
	if filepath.IsAbs(s.bundleDir) {
		bases = append(bases, filepath.Dir(filepath.Dir(s.bundleDir)))
	}
	for _, base := range bases {
		if path, ok := s.findBundleFileFromBase(base, name); ok {
			return path, true
		}
	}
	return "", false
}

func (s *Server) findBundleFileFromBase(base string, name string) (string, bool) {
	versionedBundle := "sdp-agent-v" + expectedLocalAgentVersion + "-" + runtime.GOARCH
	candidates := []string{
		filepath.Join(s.bundleDir, name),
		filepath.Join(base, "dist", versionedBundle, name),
		filepath.Join(base, "dist", "quic-remote-bundle-linux-amd64", name),
		filepath.Join(base, "..", "dist", versionedBundle, name),
		filepath.Join(base, "..", "dist", "quic-remote-bundle-linux-amd64", name),
		filepath.Join(base, "..", "..", "dist", versionedBundle, name),
		filepath.Join(base, "..", "..", "dist", "quic-remote-bundle-linux-amd64", name),
		filepath.Join(base, "tools", name),
		filepath.Join(base, "tools", "linux-rpms", filepath.Base(name)),
	}
	seen := map[string]struct{}{}
	for _, c := range candidates {
		cleaned := filepath.Clean(c)
		if _, ok := seen[cleaned]; ok {
			continue
		}
		seen[cleaned] = struct{}{}
		if st, err := os.Stat(cleaned); err == nil && !st.IsDir() {
			return cleaned, true
		}
	}
	return "", false
}

func scpFileToRemote(client *ssh.Client, localPath, remotePath string, mode os.FileMode) error {
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	session, err := client.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return err
	}
	var out bytes.Buffer
	session.Stdout = &out
	session.Stderr = &out
	if err := session.Start(fmt.Sprintf("scp -t %s", shellQuote(remotePath))); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(stdin, "C%04o %d %s\n", mode.Perm(), len(data), path.Base(remotePath)); err != nil {
		_ = stdin.Close()
		return err
	}
	if _, err := stdin.Write(data); err != nil {
		_ = stdin.Close()
		return err
	}
	if _, err := fmt.Fprint(stdin, "\x00"); err != nil {
		_ = stdin.Close()
		return err
	}
	if err := stdin.Close(); err != nil {
		return err
	}
	if err := session.Wait(); err != nil {
		return fmt.Errorf("scp failed: %w; output=%s", err, strings.TrimSpace(out.String()))
	}
	return nil
}

func runSSHCommand(client *ssh.Client, cmd string) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()
	var out bytes.Buffer
	session.Stdout = &out
	session.Stderr = &out
	type runResult struct {
		err error
	}
	done := make(chan runResult, 1)
	go func() {
		done <- runResult{err: session.Run(cmd)}
	}()
	select {
	case res := <-done:
		return out.String(), res.err
	case <-time.After(3 * time.Minute):
		// 远端脚本异常挂起时 session.Run 永远等不到终态，之前整个卸载请求
		// 就连同 GUI 的 90s 超时一起静默吞掉，用户只看到「确认后无反应」。
		_ = session.Signal(ssh.SIGKILL)
		_ = session.Close()
		return out.String(), fmt.Errorf("remote ssh command timed out after 3 minutes")
	}
}

func pickFreeLocalPort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		return 0, fmt.Errorf("unexpected listener addr %T", ln.Addr())
	}
	return addr.Port, nil
}

func (t *SSHTunnel) serve() {
	for {
		conn, err := t.listener.Accept()
		if err != nil {
			select {
			case <-t.stop:
				return
			default:
				t.LastError = err.Error()
				return
			}
		}
		t.activeConnWait.Add(1)
		go func() {
			defer t.activeConnWait.Done()
			t.handleConn(conn)
		}()
	}
}

func (t *SSHTunnel) handleConn(local net.Conn) {
	defer local.Close()
	remote, err := t.client.Dial("tcp", net.JoinHostPort(t.RemoteHost, strconv.Itoa(t.RemotePort)))
	if err != nil {
		t.LastError = err.Error()
		return
	}
	defer remote.Close()
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(remote, local)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(local, remote)
		done <- struct{}{}
	}()
	<-done
}

func (t *SSHTunnel) stopTunnel() {
	t.stopOnce.Do(func() {
		close(t.stop)
		if t.listener != nil {
			_ = t.listener.Close()
		}
		if t.client != nil {
			_ = t.client.Close()
		}
	})
}

func (s *Server) stopSSHTunnel(key string) bool {
	key = strings.TrimRight(strings.TrimSpace(key), "/")
	if key == "" {
		return false
	}
	s.mu.Lock()
	tunnel := s.sshTunnels[key]
	if tunnel == nil {
		for id, item := range s.sshTunnels {
			if strings.TrimRight(item.AgentBaseURL, "/") == key {
				tunnel = item
				key = id
				break
			}
		}
	}
	if tunnel != nil {
		delete(s.sshTunnels, key)
	}
	s.mu.Unlock()
	if tunnel == nil {
		return false
	}
	tunnel.stopTunnel()
	return true
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func isLegacyAgentDisplayName(value string) bool {
	lower := strings.ToLower(strings.TrimSpace(value))
	return strings.HasPrefix(lower, "jmeter-") || strings.HasPrefix(lower, "jemter-")
}

func normalizeLegacyAgentDisplayName(value string) string {
	trimmed := strings.TrimSpace(value)
	if !isLegacyAgentDisplayName(trimmed) {
		return trimmed
	}
	for _, prefix := range []string{"jmeter-", "jemter-"} {
		if len(trimmed) >= len(prefix) && strings.EqualFold(trimmed[:len(prefix)], prefix) {
			suffix := strings.TrimSpace(trimmed[len(prefix):])
			if suffix == "" {
				return "sdp-agent"
			}
			return "sdp-agent-" + suffix
		}
	}
	return trimmed
}

func defaultSSHInstallDir(user string) string {
	if strings.TrimSpace(user) == "root" {
		return "/opt/quic-remote"
	}
	return "$HOME/quic-remote"
}

func resolveSSHInstallDir(client *ssh.Client, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		raw = "$HOME/quic-remote"
	}
	if strings.HasPrefix(raw, "/") {
		return path.Clean(raw), nil
	}
	home, err := remoteHomeDir(client)
	if err != nil {
		return "", err
	}
	return normalizeSSHInstallDir(raw, home), nil
}

func remoteHomeDir(client *ssh.Client) (string, error) {
	out, err := runSSHCommand(client, `printf '%s' "$HOME"`)
	if err != nil {
		return "", err
	}
	home := strings.TrimSpace(out)
	if home == "" {
		return "", errors.New("remote $HOME is empty")
	}
	return home, nil
}

func normalizeSSHInstallDir(raw string, home string) string {
	raw = strings.TrimSpace(raw)
	home = strings.TrimRight(strings.TrimSpace(home), "/")
	if home == "" {
		home = "."
	}
	switch {
	case raw == "":
		return path.Clean(path.Join(home, "quic-remote"))
	case raw == "~", raw == "$HOME", raw == "${HOME}":
		return path.Clean(home)
	case strings.HasPrefix(raw, "~/"):
		return path.Clean(path.Join(home, strings.TrimPrefix(raw, "~/")))
	case strings.HasPrefix(raw, "$HOME/"):
		return path.Clean(path.Join(home, strings.TrimPrefix(raw, "$HOME/")))
	case strings.HasPrefix(raw, "${HOME}/"):
		return path.Clean(path.Join(home, strings.TrimPrefix(raw, "${HOME}/")))
	case strings.HasPrefix(raw, "/"):
		return path.Clean(raw)
	default:
		return path.Clean(path.Join(home, raw))
	}
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

func (s *Server) startHealthCheckLoop() {
	ticker := time.NewTicker(5 * time.Second)
	for {
		s.refreshHealthOnce()
		<-ticker.C
	}
}

func (s *Server) refreshHealthOnce() {
	s.mu.Lock()
	agents := make([]Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		agents = append(agents, agent)
	}
	s.mu.Unlock()

	var wg sync.WaitGroup
	updates := make(chan Agent, len(agents))
	for _, agent := range agents {
		agent := agent
		wg.Add(1)
		go func() {
			defer wg.Done()
			updates <- s.probeAgentHealth(agent)
		}()
	}
	wg.Wait()
	close(updates)

	shouldPersist := false
	s.mu.Lock()
	for agent := range updates {
		if existing, ok := s.agents[agent.ID]; ok {
			if agent.AuthToken == "" {
				agent.AuthToken = existing.AuthToken
			}
			if !reflect.DeepEqual(persistentReverseAgent(existing), persistentReverseAgent(agent)) {
				shouldPersist = true
			}
		} else {
			shouldPersist = true
		}
		s.agents[agent.ID] = agent
	}
	s.dedupeAgentsLocked()
	s.mu.Unlock()
	if shouldPersist {
		s.saveStore()
	}
}

func (s *Server) probeAgentHealth(a Agent) Agent {
	if strings.EqualFold(a.Transport, "reverse") || strings.HasPrefix(strings.ToLower(a.BaseURL), "reverse://") {
		s.mu.Lock()
		session := s.reverseSessions[a.ID]
		s.mu.Unlock()
		if session != nil && time.Since(session.LastSeen) <= reverseSessionStaleAfter {
			a.Status = "online"
			a.LastSeen = session.LastSeen
			a.LastError = ""
			a.HealthFailures = 0
			a.SessionID = session.ID
			a.SessionGeneration = session.Generation
		} else if !s.startedAt.IsZero() && time.Since(s.startedAt) <= reverseStartupGracePeriod && (a.Status == "online" || a.Status == "connecting" || !a.LastSeen.IsZero()) && !a.CredentialReset {
			a.Status = "connecting"
			a.LastError = "waiting for initial reverse heartbeat after manager startup"
		} else {
			a.HealthFailures++
			a.Status = "offline"
			a.LastError = "reverse Agent session heartbeat timed out"
		}
		s.applyBundleUpdateState(&a)
		return a
	}
	status := "offline"
	u := strings.TrimSuffix(a.BaseURL, "/") + "/health"
	client := newAgentHealthClient()
	resp, err := client.Get(u)
	if err != nil {
		a.LastError = err.Error()
		log.Printf("[debug] health check offline for agent %s (%s): %v", a.ID, u, err)
		a.HealthFailures++
		if a.Status != "online" || a.HealthFailures >= 3 {
			a.Status = status
		} else {
			a.LastError = fmt.Sprintf("health probe transient failure (%d/3): %v", a.HealthFailures, err)
		}
		return a
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		a.LastError = fmt.Sprintf("health status %d", resp.StatusCode)
		log.Printf("[debug] agent %s (%s) returned status %d", a.ID, u, resp.StatusCode)
		a.HealthFailures++
		if a.Status != "online" || a.HealthFailures >= 3 {
			a.Status = status
		} else {
			a.LastError = fmt.Sprintf("health probe transient failure (%d/3): HTTP %d", a.HealthFailures, resp.StatusCode)
		}
		return a
	}
	status = "online"
	a.HealthFailures = 0
	a.LastSeen = time.Now()
	a.LastError = ""
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err == nil {
		if version := strings.TrimSpace(fmt.Sprintf("%v", health["version"])); version != "" && version != "<nil>" {
			a.Version = version
		}
		// Direct Agents report the listener they actually expose. Keep an SSH
		// tunnel's local forwarding port authoritative: the remote listener is
		// intentionally different from the Manager's local proxy port.
		reportedAgentPort := healthInt(health["agent_port"])
		if a.Transport != "ssh_tunnel" && reportedAgentPort > 0 && reportedAgentPort <= 65535 {
			a.AgentPort = reportedAgentPort
		}
		a.BundleRevision = healthString(health["bundle_revision"])
		a.BundleBuiltAt = healthString(health["bundle_built_at"])
		if service := strings.TrimSpace(fmt.Sprintf("%v", health["service"])); service != "" && service != "<nil>" && a.Label == "" {
			a.Label = service
		}
		a.Iperf3Available = healthBool(health["iperf3_available"])
		a.Iperf3Version = healthString(health["iperf3_version"])
		a.Iperf3Path = healthString(health["iperf3_path"])
		a.Iperf3Source = healthString(health["iperf3_source"])
		a.Iperf3Error = healthString(health["iperf3_error"])
		a.CategrafAvailable = healthBool(health["categraf_available"])
		a.CategrafPath = healthString(health["categraf_path"])
		a.CategrafError = healthString(health["categraf_error"])
		a.CategrafFingerprint = healthString(health["categraf_fingerprint"])
		a.PID = healthInt(health["pid"])
		a.OS = healthString(health["os"])
		a.Arch = healthString(health["arch"])
		a.CPUNum = healthInt(health["cpu_num"])
		a.Goroutines = healthInt(health["goroutines"])
		a.UptimeSec = int64(healthInt(health["uptime_sec"]))
		a.MemAllocMB = healthFloat(health["mem_alloc_mb"])
		a.MemSysMB = healthFloat(health["mem_sys_mb"])
		a.HostMetrics = healthMap(health["host_metrics"])
		a.Capacity = healthMap(health["capacity"])
		a.AgentValidity = healthMap(health["agent_validity"])
		a.JobsTotal = healthInt(health["jobs_total"])
		a.JobsRunning = healthInt(health["jobs_running"])
		a.BusinessLoader = healthBool(health["business_loader"])
		a.BusinessLoaderPath = healthString(health["business_loader_path"])
		a.NamespaceBusinessPool = healthBool(health["namespace_business_pool"])
		a.ClientRuntime = healthString(health["client_runtime"])
		a.WGLoader = healthBool(health["wg_loader"])
		a.WGLoaderPath = healthString(health["wg_loader_path"])
		a.MixedJourney = healthBool(health["mixed_journey"])
		a.RealBusiness = healthBool(health["real_business"])
		a.NamespaceMode = healthBool(health["namespace_mode"])
		if status, ok := health["capability_status"].(map[string]any); ok {
			a.CapabilityStatus = status
		}
		a.IPCmdPath = healthString(health["ip_cmd_path"])
		a.IPCmdError = healthString(health["ip_cmd_error"])
		a.WGCmdPath = healthString(health["wg_cmd_path"])
		a.WGCmdError = healthString(health["wg_cmd_error"])
	}
	s.applyBundleUpdateState(&a)
	a.Status = status
	return a
}

func newAgentHealthClient() *http.Client {
	return &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Internal test health check.
			DisableKeepAlives: true,
		},
	}
}

func healthMap(value any) map[string]any {
	if result, ok := value.(map[string]any); ok {
		return result
	}
	return nil
}

func healthString(v any) string {
	s := strings.TrimSpace(fmt.Sprintf("%v", v))
	if s == "" || s == "<nil>" {
		return ""
	}
	return s
}

func healthInt(v any) int {
	switch t := v.(type) {
	case int:
		return t
	case int64:
		return int(t)
	case float64:
		return int(t)
	case json.Number:
		n, _ := t.Int64()
		return int(n)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(t))
		return n
	default:
		return 0
	}
}

func healthFloat(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case float32:
		return float64(t)
	case int:
		return float64(t)
	case int64:
		return float64(t)
	case json.Number:
		n, _ := t.Float64()
		return n
	case string:
		n, _ := strconv.ParseFloat(strings.TrimSpace(t), 64)
		return n
	default:
		return 0
	}
}

func healthBool(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case string:
		return strings.EqualFold(strings.TrimSpace(t), "true")
	default:
		return false
	}
}

func (s *Server) upsert(a Agent) {
	a.DisplayName = normalizeLegacyAgentDisplayName(a.DisplayName)
	s.mu.Lock()
	if existing, ok := s.agents[a.ID]; ok {
		if a.AuthToken == "" {
			a.AuthToken = existing.AuthToken
		}
		if existing.DisplayName != "" && !isLegacyAgentDisplayName(existing.DisplayName) {
			a.DisplayName = existing.DisplayName
		}
	}
	s.agents[a.ID] = a
	s.dedupeAgentsLocked()
	s.mu.Unlock()
	s.saveStore()
}

func (s *Server) agentTokenForTarget(targetURL string) string {
	u, err := url.Parse(targetURL)
	if err != nil {
		return ""
	}
	host := strings.ToLower(u.Host)
	normalized := strings.ToLower(strings.TrimRight(targetURL, "/"))
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, agent := range s.agents {
		baseURL := strings.ToLower(strings.TrimRight(agent.BaseURL, "/"))
		if agent.AuthToken == "" {
			continue
		}
		if normalized == baseURL || host == strings.ToLower(strings.TrimPrefix(strings.TrimPrefix(baseURL, "http://"), "https://")) {
			return agent.AuthToken
		}
	}
	return ""
}

// enrollmentTokenSidecarPath returns the persisted-token file path kept next
// to the agents store, so a restarted Manager reuses the same auto-generated
// enrollment token instead of minting a new one and locking out Agents that
// were already told the old value.
func enrollmentTokenSidecarPath(storePath string) string {
	return filepath.Join(filepath.Dir(storePath), "enrollment-token.txt")
}

// loadOrGenerateEnrollmentToken returns the Manager's persisted enrollment
// token, generating and saving a new random one on first run. This makes the
// "-agent-enrollment-token" flag optional: without it, the Manager still
// requires a token for any first-time Agent registration (direct or
// reverse), it just manages the value itself so operators don't have to
// remember to set one and can copy it from the GUI/API instead.
func loadOrGenerateEnrollmentToken(storePath string) (string, error) {
	sidecar := enrollmentTokenSidecarPath(storePath)
	if data, err := os.ReadFile(sidecar); err == nil {
		if token := strings.TrimSpace(string(data)); token != "" {
			return token, nil
		}
	}
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	token := hex.EncodeToString(buf)
	// Atomic replace: a torn sidecar would silently mint a new enrollment
	// token on the next restart, invalidating what operators recorded.
	if err := writeFileAtomic(sidecar, []byte(token+"\n"), 0o600); err != nil {
		return "", err
	}
	return token, nil
}

// loadStore loads the persisted agent registry. A missing store is a normal
// cold start, but a malformed store must never fail silently: the previous
// version swallowed the unmarshal error and started with an empty registry,
// which made authorizeReverseAgent reject every reverse poll with HTTP 401
// and took all Agents offline after a restart (agents.json was torn by an
// interrupted save on 2026-09-26 and did exactly that from 2026-09-27 09:51
// until it was repaired). Quarantine the original bytes as
// *.corrupt-<timestamp> so the failure is visible and recoverable, mirroring
// the manual agents.json.corrupt-20260924 precedent.
func (s *Server) loadStore() {
	data, err := os.ReadFile(s.storePath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("[error] agent store unreadable (%s): %v", s.storePath, err)
		}
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := json.Unmarshal(data, &s.agents); err != nil {
		// Unmarshal can leave partially decoded entries behind; start clean so
		// authorizeReverseAgent never validates against half-loaded garbage.
		s.agents = nil
		quarantined, qerr := quarantineCorruptStore(s.storePath)
		if qerr != nil {
			log.Printf("[error] agent store corrupt (%s): %v; quarantine also failed: %v", s.storePath, err, qerr)
			return
		}
		log.Printf("[error] agent store corrupt (%s): %v; quarantined to %s and starting with an empty registry (all reverse Agents will get HTTP 401 until the store is restored)", s.storePath, err, quarantined)
		return
	}
	for id, a := range s.agents {
		if id == "" || a.ID == "" {
			delete(s.agents, id)
		}
	}
	s.dedupeAgentsLocked()
}

// quarantineCorruptStore renames a malformed store out of the way: the next
// save starts from a clean path while the original bytes stay available for
// manual recovery. Collisions within the same second get a numeric suffix.
func quarantineCorruptStore(storePath string) (string, error) {
	base := fmt.Sprintf("%s.corrupt-%s", storePath, time.Now().Format("20060102-150405"))
	candidate := base
	for i := 1; ; i++ {
		if _, err := os.Lstat(candidate); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				break
			}
			return "", err
		}
		candidate = fmt.Sprintf("%s-%d", base, i)
	}
	if err := os.Rename(storePath, candidate); err != nil {
		return "", err
	}
	return candidate, nil
}

func (s *Server) readHistoryRecords() []map[string]any {
	s.historyMu.RLock()
	if s.historyLoaded {
		out := make([]map[string]any, len(s.historyCache))
		copy(out, s.historyCache)
		s.historyMu.RUnlock()
		return out
	}
	s.historyMu.RUnlock()

	s.historyMu.Lock()
	defer s.historyMu.Unlock()
	if s.historyLoaded {
		out := make([]map[string]any, len(s.historyCache))
		copy(out, s.historyCache)
		return out
	}
	b, err := os.ReadFile(s.historyPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("[error] run history unreadable (%s): %v", s.historyPath, err)
		}
		s.historyCache = []map[string]any{}
		s.historyLoaded = true
		return []map[string]any{}
	}
	var records []map[string]any
	if err := json.Unmarshal(b, &records); err != nil {
		// Same policy as agents.json: never fail silently, keep the broken
		// bytes recoverable, and let the next write start from a clean path.
		s.historyCache = []map[string]any{}
		s.historyLoaded = true
		if quarantined, qerr := quarantineCorruptStore(s.historyPath); qerr == nil {
			log.Printf("[error] run history corrupt (%s): %v; quarantined to %s", s.historyPath, err, quarantined)
		} else {
			log.Printf("[error] run history corrupt (%s): %v; quarantine failed: %v", s.historyPath, err, qerr)
		}
		return []map[string]any{}
	}
	s.historyCache = records
	s.historyLoaded = true
	out := make([]map[string]any, len(records))
	copy(out, records)
	return out
}

func (s *Server) writeHistoryRecords(records []map[string]any) error {
	s.historyMu.Lock()
	defer s.historyMu.Unlock()
	s.historyCache = records
	s.historyLoaded = true
	b, err := json.Marshal(records)
	if err != nil {
		return err
	}
	return writeFileAtomic(s.historyPath, b, 0o644)
}

// saveStore persists the registry through an atomic replace (write a temp
// file in the same directory, fsync, then rename over the target). The
// previous direct os.WriteFile, whose errors were also discarded, left a
// torn store with trailing stale bytes when the process died mid-save; that
// file then failed to load on the next restart and 401'd every Agent.
func (s *Server) saveStore() {
	s.mu.Lock()
	for id, a := range s.agents {
		if id == "" || a.ID == "" {
			delete(s.agents, id)
		}
	}
	s.dedupeAgentsLocked()
	data, err := json.MarshalIndent(s.agents, "", "  ")
	s.mu.Unlock()
	if err != nil {
		log.Printf("[error] encode agent store failed: %v", err)
		return
	}
	if err := writeFileAtomic(s.storePath, data, 0o644); err != nil {
		log.Printf("[error] persist agent store (%s) failed: %v", s.storePath, err)
	}
}

// cloneHistoryRecord deep-copies one run-history record. readHistoryRecords
// intentionally hands out a shallow slice copy so reads stay cheap, which means
// the maps inside are still owned by historyCache; any caller that needs to
// mutate must copy first, otherwise it races the write path that marshals that
// cache under historyMu and the Go runtime kills the process outright.
func cloneHistoryRecord(record map[string]any) map[string]any {
	if record == nil {
		return nil
	}
	raw, err := json.Marshal(record)
	if err != nil {
		log.Printf("[error] clone run history record failed: %v", err)
		return record
	}
	var cloned map[string]any
	if err := json.Unmarshal(raw, &cloned); err != nil {
		log.Printf("[error] clone run history record failed: %v", err)
		return record
	}
	return cloned
}

// writeFileAtomic writes data to path via a same-directory temp file and
// rename, so a crash mid-save can never leave a torn file at path.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		return err
	}
	// Keep the requested mode as a best effort; Windows ignores POSIX bits.
	_ = os.Chmod(tmpPath, perm)
	if err := os.Rename(tmpPath, path); err != nil {
		os.Remove(tmpPath)
		return err
	}
	return nil
}

func (s *Server) dedupeAgentsLocked() {
	byIdentity := make(map[string]Agent, len(s.agents))
	for id, a := range s.agents {
		baseURL := strings.TrimRight(strings.TrimSpace(a.BaseURL), "/")
		if id == "" || a.ID == "" || baseURL == "" {
			delete(s.agents, id)
			continue
		}
		a.BaseURL = baseURL
		a.DisplayName = normalizeLegacyAgentDisplayName(a.DisplayName)
		key := agentIdentityKey(a)
		current, exists := byIdentity[key]
		if !exists || shouldReplaceAgent(current, a) {
			if a.AuthToken == "" {
				a.AuthToken = current.AuthToken
			}
			if current.DisplayName != "" && !isLegacyAgentDisplayName(current.DisplayName) {
				a.DisplayName = current.DisplayName
			}
			byIdentity[key] = a
		}
	}
	next := make(map[string]Agent, len(byIdentity))
	for _, a := range byIdentity {
		next[a.ID] = a
	}
	s.agents = next
}

func agentIdentityKey(a Agent) string {
	host := strings.ToLower(strings.TrimSpace(a.Host))
	port := a.AgentPort
	if port <= 0 {
		if parsed, err := url.Parse(strings.TrimSpace(a.BaseURL)); err == nil && parsed.Port() != "" {
			port, _ = strconv.Atoi(parsed.Port())
		}
	}
	if port <= 0 && (a.Transport == "reverse" || strings.HasPrefix(strings.ToLower(strings.TrimSpace(a.BaseURL)), "reverse://")) {
		// Older reverse registrations did not persist agent_port. Reverse
		// Agents use the standard direct listener when they are also reachable
		// through a direct address, so keep the legacy record mergeable.
		// This is the port those historical records were installed with
		// (18080), not the current default: current Agents report agent_port,
		// so a new install never reaches this branch.
		port = 18080
	}
	if host != "" && port > 0 {
		return fmt.Sprintf("host:%s:%d", host, port)
	}
	return "url:" + strings.ToLower(strings.TrimRight(strings.TrimSpace(a.BaseURL), "/"))
}

func shouldReplaceAgent(current Agent, candidate Agent) bool {
	if current.Status != "online" && candidate.Status == "online" {
		return true
	}
	if current.Status == "online" && candidate.Status != "online" {
		return false
	}
	if candidate.LastSeen.After(current.LastSeen) {
		return true
	}
	if candidate.LastSeen.Equal(current.LastSeen) && len(candidate.ID) < len(current.ID) {
		return true
	}
	return false
}

func jobIDFromStatusPath(p string) string {
	parts := strings.Split(p, "/")
	for i, part := range parts {
		if part == "run" && i+1 < len(parts) {
			return parts[i+1]
		}
	}
	return ""
}

func isLoopbackHost(host string) bool {
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		return true
	}
	return false
}

// sameOriginOnly is set once, before the server starts, when the Manager hosts
// the GUI itself. Every request then comes from the same origin, so answering
// with a wildcard would only allow unrelated sites to drive the control plane.
var sameOriginOnly bool

func applyCORS(w http.ResponseWriter) {
	if sameOriginOnly {
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS,PUT,DELETE")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Requested-With,Access-Control-Request-Private-Network")
	w.Header().Set("Access-Control-Allow-Private-Network", "true")
	w.Header().Set("Access-Control-Max-Age", "600")
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// decodeJSONMaxBytes bounds control-plane request bodies (agent registration,
// deploy/rename/policy requests, etc). The one caller that can legitimately
// carry large payloads -- handleAgentProxy, which forwards CSV/scenario
// content to an Agent -- uses its own larger limit instead of this helper.
const decodeJSONMaxBytes = 8 << 20

func decodeJSON(w http.ResponseWriter, r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, decodeJSONMaxBytes)).Decode(v)
}
