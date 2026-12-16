package main

import (
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"quic-loader/internal/agentconfig"
	"quic-loader/internal/apierr"
	"quic-loader/internal/jobrunner"
	"quic-loader/internal/license"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var wireGuardGoBin string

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
	listen                  string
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
	// Serializes namespace-backed pool creation, cleanup, and reclamation.
	wireGuardPoolLifecycleMu sync.Mutex
	wireGuardProbeMu         sync.Mutex
	wireGuardProbe           wireGuardProbeResult
	// uninstalling guards the one-shot self-uninstall: the destructive part
	// runs in-process, so a second request must not start it again.
	uninstalling atomic.Bool

	// Manager TLS policy for direct downloads outside the reverse session.
	managerInsecureSkipVerify bool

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
	jobs        map[string]*jobrunner.Job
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
	// 授权闸门只放在 Manager/GUI 端：远端 Agent 不做 license 校验，否则离线
	// 部署的新机没有 license.dat 时无法启动、也永远注册不上，入口就不是拦住
	// 非法用户而是挡住整个印包流程。Manager 端启动失败、GUI 的许可页仍会
	// 触发。Agent 仍然接收并落盘 Manager 下发的 license.dat，供本机/本地
	// 共用同一份授权时复用。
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
	wireGuardGoBin, _ = resolveOptionalBin(cfg.Binaries.WireGuardGo)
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
		listen:            cfg.Listen,
		agentID:           cfg.AgentID,
		displayName:       cfg.DisplayName,
		transport:         cfg.Manager.Transport,
		allowedRoles:      append([]string(nil), cfg.AllowedRoles...),
		labels:            cloneStringMap(cfg.Labels),
		monitoring:        newMonitoringManager(cfg.WorkDir),
		authToken:         effectiveAuthToken,
		jobs:              map[string]*jobrunner.Job{},
		startReservations: map[string]time.Time{},
		runtimeJobs:       map[string]agentRuntimeSnapshot{},
		categrafJobs:      map[string]*managedCategraf{},
	}
	s.managerInsecureSkipVerify = cfg.Manager.InsecureSkipVerify

	probe := s.wireGuardCapability(true, true)
	// Client creation resolves wireguard_mode=auto per instance; share this
	// probe so a 1000-client pool does not repeat the namespace probe 1000
	// times, and so both surfaces agree on which implementation is in use.
	cachedWireGuardKernelProbe = func() bool {
		return s.wireGuardCapability(false, false).Available
	}
	annotateWireGuardResolvedMode(&probe)
	log.Printf("WireGuard capability kernel=%t resolved_mode=%s userspace=%s module_load_attempted=%t error=%s", probe.KernelAvailable, probe.ResolvedMode, probe.UserspacePath, probe.ModuleLoadAttempted, probe.Error)
	mux := buildAgentMux(s)
	// Wrapped once here so both the real listener and the reverse channel's
	// direct handler calls (reverse_session.go) are covered.
	s.handler = recoverHandler("agent", apierr.RequestIDMiddleware(mux))
	s.startWireGuardPoolSweeper()
	s.startCategrafSweeper()
	s.startTunnelServerIdleSweeper()
	s.startJobRetentionSweeper()

	log.Printf("quic-remote-agent id=%s transport=%s listening on %s config=%s", s.agentID, s.transport, cfg.Listen, options.ConfigPath)
	if s.transport == agentconfig.TransportReverse {
		// The reverse poll loop is the Agent's only control-plane lifeline on a
		// cross-subnet install; a panic here must not take the process (and every
		// running test) with it.
		runGuarded("reverse-session", func() { s.startReverseSession(cfg.Manager.InsecureSkipVerify) })
	} else {
		runGuarded("manager-registration", func() {
			startManagerRegistrationLoop(managerURL, cfg.PublicURL, cfg.Listen, cfg.DisplayName, s.currentAuthToken, cfg.AgentID, cfg.AllowedRoles, cfg.Labels, options.ConfigPath, cfg.Manager.InsecureSkipVerify)
		})
	}
	httpServer := &http.Server{
		Addr:              cfg.Listen,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	log.Fatal(httpServer.ListenAndServe())
}
