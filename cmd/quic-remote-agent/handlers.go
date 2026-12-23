package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/agentconfig"
	"quic-loader/internal/agentupdate"
	"quic-loader/internal/apierr"
	"quic-loader/internal/iperf3"
	"quic-loader/internal/jobrunner"
	"runtime"
	"sort"
	"strings"
	"time"
)

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	applyCORS(w)
	bundleRevision, bundleBuiltAt := installedBundleMetadata()
	iperf3Info := s.resolveIperf3()
	ipPath, ipErr := exec.LookPath("ip")
	wgPath, wgErr := exec.LookPath("wg")
	curlPath, curlErr := exec.LookPath("curl")
	wireGuard := s.wireGuardCapability(false, false)
	namespaceSupported := s.wireGuardClientModeAvailable(wireGuard)
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	// Snapshot the job set under s.mu, then take each job.Mu after releasing it.
	// Holding s.mu while locking job.Mu inverts the lock order used by the job
	// runners (job.Mu -> s.mu) and deadlocked every write endpoint on the Agent.
	totalJobs, jobs := s.snapshotJobs()
	runningJobs := countActiveJobs(jobs)
	host := agentcapacity.CollectHost(namespaceSupported)
	runtimeState := s.currentAgentRuntime(host.CPUCount, runningJobs)
	capacity := agentcapacity.Evaluate(host, runtimeState, agentcapacity.Request{})
	capabilities, capabilityStatus := s.detectedCapabilities(namespaceSupported, iperf3Info)
	probeWithMode := wireGuard
	annotateWireGuardResolvedMode(&probeWithMode)
	// A missing kernel device is diagnostic information when userspace wireguard-go is available, not a capability failure.
	capabilityStatus["wireguard_namespace"]["error"] = wireGuard.Error
	if probeWithMode.ResolvedMode == "userspace" {
		capabilityStatus["wireguard_namespace"]["error"] = ""
		capabilityStatus["wireguard_namespace"]["mode_message"] = "用户态 wireguard-go 已就绪（内核态不可用，auto 已自动回退）"
	}
	capabilityStatus["wireguard_namespace"]["probe"] = probeWithMode
	if resolved := probeWithMode.ResolvedMode; resolved != "" {
		capabilityStatus["wireguard_namespace"]["resolved_mode"] = resolved
		capabilityStatus["wireguard_namespace"]["resolved_mode_reason"] = probeWithMode.ResolvedModeReason
	}
	categrafPath, categrafErr := s.resolveCategraf()
	_, categrafFingerprint := s.managedCategrafFingerprint()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                       true,
		"service":                  "quic-remote-agent",
		"agent_id":                 s.agentID,
		"display_name":             s.displayName,
		"transport":                s.transport,
		"auth_configured":          strings.TrimSpace(s.currentAuthToken()) != "",
		"agent_port":               agentupdate.ListenPort(s.listen),
		"manager_urls":             append([]string(nil), s.managerURLs...),
		"capabilities":             capabilities,
		"capability_status":        capabilityStatus,
		"allowed_roles":            append([]string(nil), s.allowedRoles...),
		"labels":                   cloneStringMap(s.labels),
		"version":                  agentVersion,
		"bundle_revision":          bundleRevision,
		"bundle_built_at":          bundleBuiltAt,
		"pid":                      os.Getpid(),
		"os":                       runtime.GOOS,
		"arch":                     runtime.GOARCH,
		"cpu_num":                  runtime.NumCPU(),
		"goroutines":               runtime.NumGoroutine(),
		"uptime_sec":               int64(time.Since(processStartedAt).Seconds()),
		"started_at":               processStartedAt.Format(time.RFC3339),
		"mem_alloc_mb":             float64(mem.Alloc) / 1024 / 1024,
		"mem_sys_mb":               float64(mem.Sys) / 1024 / 1024,
		"jobs_total":               totalJobs,
		"jobs_running":             runningJobs,
		"host_metrics":             host,
		"capacity":                 capacity,
		"agent_validity":           capacity,
		"business_loader":          strings.TrimSpace(s.businessLoaderBin) != "",
		"business_loader_path":     s.businessLoaderBin,
		"namespace_business_pool":  true,
		"client_runtime":           "namespace_quic_worker_pool_v2",
		"seed_loader":              strings.TrimSpace(s.seedLoaderBin) != "",
		"seed_loader_path":         s.seedLoaderBin,
		"wg_loader":                strings.TrimSpace(s.wgLoaderBin) != "",
		"wg_loader_path":           s.wgLoaderBin,
		"mixed_journey":            true,
		"real_business":            true,
		"namespace_mode":           namespaceSupported,
		"wireguard_mode":           probeWithMode.ResolvedMode,
		"wireguard_userspace_path": probeWithMode.UserspacePath,
		"ip_cmd_path":              ipPath,
		"ip_cmd_error":             errorText(ipErr),
		"wg_cmd_path":              wgPath,
		"wg_cmd_error":             errorText(wgErr),
		"curl_cmd_path":            curlPath,
		"curl_cmd_error":           errorText(curlErr),
		"categraf_available":       categrafPath != "",
		"categraf_path":            categrafPath,
		"categraf_error":           errorText(categrafErr),
		"categraf_fingerprint":     categrafFingerprint,
		"iperf3_available":         iperf3Info.Available,
		"iperf3_path":              iperf3Info.Path,
		"iperf3_source":            iperf3Info.Source,
		"iperf3_version":           iperf3Info.Version,
		"iperf3_error":             iperf3Info.Error,
		"time":                     time.Now().Format(time.RFC3339),
	})
}

func (s *Server) detectedCapabilities(namespaceSupported bool, iperf3Info iperf3.Iperf3Info) ([]string, map[string]map[string]any) {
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
	set("iperf3_client", iperf3Info.Available, map[string]any{"version": iperf3Info.Version, "path": iperf3Info.Path})
	set("iperf3_server", iperf3Info.Available, map[string]any{"version": iperf3Info.Version, "path": iperf3Info.Path})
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
		writeAgentMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	var req agentcapacity.Request
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAgentJSONSyntaxError(w, r, "agent.preflight", err)
		return
	}
	assessment := s.assessAgentCapacity(req)
	status := http.StatusOK
	if assessment.Status == agentcapacity.StatusInvalid {
		status = http.StatusUnprocessableEntity
	}
	writeJSON(w, status, assessment)
}

// snapshotJobs copies the live job set while holding s.mu, then returns it so
// callers can lock individual jobs after s.mu is released. Every caller that
// inspects job status must use this instead of ranging over s.jobs directly:
// job.Mu -> s.mu is the order the job runners use, so holding s.mu while
// acquiring job.Mu is a lock-order inversion that wedges the whole Agent.
func (s *Server) snapshotJobs() (int, []*jobrunner.Job) {
	s.mu.Lock()
	defer s.mu.Unlock()
	jobs := make([]*jobrunner.Job, 0, len(s.jobs))
	for _, job := range s.jobs {
		if job != nil {
			jobs = append(jobs, job)
		}
	}
	return len(s.jobs), jobs
}

// countActiveJobs locks each job in turn, never while holding s.mu.
func countActiveJobs(jobs []*jobrunner.Job) int {
	running := 0
	for _, job := range jobs {
		job.Mu.Lock()
		if job.Status == "running" || job.Status == "starting" || job.Status == "stopping" {
			running++
		}
		job.Mu.Unlock()
	}
	return running
}

func (s *Server) assessAgentCapacity(req agentcapacity.Request) agentcapacity.Assessment {
	wireGuard := s.wireGuardCapability(req.RequireNamespace, req.RequireNamespace)
	namespaceSupported := s.wireGuardClientModeAvailable(wireGuard)
	_, jobs := s.snapshotJobs()
	runningJobs := countActiveJobs(jobs)
	host := agentcapacity.CollectHost(namespaceSupported)
	runtimeState := s.currentAgentRuntime(host.CPUCount, runningJobs)
	assessment := agentcapacity.Evaluate(host, runtimeState, req)
	if req.RequireNamespace && !namespaceSupported {
		assessment.Reasons = append(assessment.Reasons, wireGuard.Error)
		if mode, reason := resolveWireGuardMode("auto"); mode == "" {
			assessment.Reasons = append(assessment.Reasons, reason)
		}
	}
	return assessment
}

// wireGuardClientModeAvailable reports whether this Agent can create
// WireGuard clients at all. Kernel WireGuard is preferred, but a host whose
// kernel has no WireGuard device type can still build tunnels through
// wireguard-go, so reporting those hosts as unsupported would wrongly lock
// them out of the whole multi-WG workflow.
func (s *Server) wireGuardClientModeAvailable(probe wireGuardProbeResult) bool {
	mode, _ := resolveWireGuardMode("auto")
	if mode != "" {
		return true
	}
	// Fall back to the cached probe so a host that was healthy a moment ago is
	// not flipped to unsupported by a transient probe failure.
	return probe.Available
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
		writeAgentJSONSyntaxError(w, r, "run.start", err)
		return
	}
	if err := validateStart(&req); err != nil {
		writeAgentInputValidationError(w, r, "run.start", err)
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
	// A multi-agent dispatch hands every shard its own 0-based inclusive window
	// of the pool. Applying it here (rather than at the loader) keeps the
	// window in one place for both inline and path dispatches, and leaves the
	// shared CSV cache holding the full pool.
	csvWindowNote := ""
	if req.CSVStartRow != nil || req.CSVEndRow != nil {
		start, end := 0, 0
		if req.CSVStartRow != nil {
			start = *req.CSVStartRow
		}
		if req.CSVEndRow != nil {
			end = *req.CSVEndRow
		} else {
			end = start
		}
		windowed, rowsTaken, err := applyCSVRowWindow(csvBytes, start, end)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		csvBytes = windowed
		csvWindowNote = describeCSVRowWindow(start, end, rowsTaken)
	}
	if err := os.WriteFile(csvPath, csvBytes, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	// Remember an inlined pool under a stable name so the next dispatch can
	// reference it by path instead of pushing tens of MB again.
	cachedCSVPath, cacheErr := s.persistSharedCSV(req.CSVName, req.CSVContent)
	logCSVCachePersist(req.CSVName, cachedCSVPath, cacheErr)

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
	args := buildLoaderRunArgs(req, csvPath, scenarioPath, outputDir, interval)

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

	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   jobrunner.BuildCommandLine(s.loaderBin, args),
		LogLines:  make([]string, 0, 256),
	}
	if csvWindowNote != "" {
		job.LogLines = append(job.LogLines, csvWindowNote)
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

	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

// buildLoaderRunArgs maps a run.start request onto quic-loader flags. Advanced
// pacing/retry/guard knobs are only appended when the caller set them, so an
// old Manager that never sends the new fields keeps landing on loader defaults.
func buildLoaderRunArgs(req StartRequest, csvPath, scenarioPath, outputDir string, interval int) []string {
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
	// 只在明确配置时透传，保持老 Manager 的请求落在 loader 默认值上。
	if req.FailureSampleLimit > 0 {
		args = append(args, "-failure-sample-limit", fmt.Sprintf("%d", req.FailureSampleLimit))
	}
	if req.GlobalRPS > 0 {
		args = append(args, "-global-rps", fmt.Sprintf("%d", req.GlobalRPS))
	}
	if req.LoginRPS > 0 {
		args = append(args, "-login-rps", fmt.Sprintf("%d", req.LoginRPS))
	}
	if req.LogoutRPS > 0 {
		args = append(args, "-logout-rps", fmt.Sprintf("%d", req.LogoutRPS))
	}
	if req.RefreshRPS > 0 {
		args = append(args, "-refresh-rps", fmt.Sprintf("%d", req.RefreshRPS))
	}
	if req.TransientRetryAttempts > 0 {
		args = append(args, "-transient-retry-attempts", fmt.Sprintf("%d", req.TransientRetryAttempts))
	}
	if strings.TrimSpace(req.TransientRetryBackoff) != "" {
		args = append(args, "-transient-retry-backoff", strings.TrimSpace(req.TransientRetryBackoff))
	}
	if req.ClientGuardMaxHeapMB > 0 {
		args = append(args, "-client-guard-max-heap-mb", fmt.Sprintf("%d", req.ClientGuardMaxHeapMB))
	}
	if req.ClientGuardMaxGoroutines > 0 {
		args = append(args, "-client-guard-max-goroutines", fmt.Sprintf("%d", req.ClientGuardMaxGoroutines))
	}
	if req.IdentityCloneLimit > 1 {
		args = append(args, "-identity-clone-limit", fmt.Sprintf("%d", req.IdentityCloneLimit))
	}
	if req.PerWorkerTransport {
		args = append(args, "-per-worker-transport=true")
	}
	return args
}

func readCSVPathForJob(csvPath string, workDir string) ([]byte, string, error) {
	resolved, err := resolveCSVPathForJob(csvPath, workDir)
	if err != nil {
		return nil, normalizeIncomingCSVPath(csvPath), err
	}
	b, err := os.ReadFile(resolved)
	if err != nil {
		return nil, resolved, err
	}
	return b, resolved, nil
}

// resolveCSVPathForJob maps an incoming csv_path onto a file this Agent can
// actually read, without loading it. Callers that only need to know "do I
// already hold this CSV, and where" use it to avoid pulling tens of MB of
// csv_content across the tunnel on every start.
func resolveCSVPathForJob(csvPath string, workDir string) (string, error) {
	csvPath = normalizeIncomingCSVPath(csvPath)
	if csvPath == "" {
		return "", errors.New("csv_path is empty")
	}
	if info, err := os.Stat(csvPath); err == nil && !info.IsDir() {
		return csvPath, nil
	} else if filepath.IsAbs(csvPath) {
		return "", err
	}

	seen := map[string]struct{}{}
	tryPath := func(path string) (string, bool) {
		if strings.TrimSpace(path) == "" {
			return "", false
		}
		cleaned := filepath.Clean(path)
		if _, ok := seen[cleaned]; ok {
			return "", false
		}
		seen[cleaned] = struct{}{}
		if info, err := os.Stat(cleaned); err == nil && !info.IsDir() {
			return cleaned, true
		}
		return "", false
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
		if resolved, ok := tryPath(filepath.Join(base, csvPath)); ok {
			return resolved, nil
		}
	}
	return "", os.ErrNotExist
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
	// A bare /api/run/{id} is the shorthand every client reaches for first.
	// Returning "not found" for it while /api/run/{id}/status works made
	// callers believe the job had vanished, which then triggered pointless
	// retries and re-runs. Treat it as an alias of the status action.
	if len(parts) == 1 && parts[0] != "" {
		parts = append(parts, "status")
	}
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

func (s *Server) handleSeedStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeAgentMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	if strings.TrimSpace(s.seedLoaderBin) == "" {
		writeAgentAPIError(w, r, apierr.New(http.StatusServiceUnavailable, "SEED_LOADER_UNAVAILABLE", "dependency", "Agent 未配置铺底数据生成程序 seed-loader").
			WithWhere(apierr.Where{Component: "seed.start", Target: r.Host}).
			WithCause("Agent 启动时未解析到可用的 -seed-loader-bin 路径，或该文件不存在").
			WithHint(
				"确认 Agent 安装目录存在 tools/seed-loader.exe（Linux 为 tools/seed-loader）且有执行权限",
				"检查 Agent 启动参数 -seed-loader-bin 是否指向正确路径",
				"补齐二进制或修正参数后重启 Agent 再重试",
			).
			WithDetails(map[string]any{"configured_path": s.seedLoaderBin}))
		return
	}
	var req SeedStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_JSON_SYNTAX", "validation", "铺底任务请求体不是合法 JSON").
			WithWhere(apierr.Where{Component: "seed.start", Field: "body"}).
			WithCause(err.Error()).
			WithHint("请求体需为合法 JSON，并至少提供 config_content 或 config_path 之一").
			WithDetails(map[string]any{"field": "body"}))
		return
	}
	jobID, handled := s.beginRequestScopedStart(w, r, "seed-", "seed-"+time.Now().Format("20060102-150405")+fmt.Sprintf("-%d", time.Now().UnixNano()%100000))
	if handled {
		return
	}
	defer s.releaseStartReservation(jobID)
	jobDir := filepath.Join(s.workDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeAgentAPIError(w, r, apierr.New(http.StatusInternalServerError, "RESOURCE_DIR_CREATE_FAILED", "internal", "创建铺底任务工作目录失败").
			WithWhere(apierr.Where{Component: "seed.start", Target: jobDir}).
			WithCause(err.Error()).
			WithHint("检查 Agent 的 -work-dir 是否存在且当前用户有写权限，或磁盘空间是否充足").
			WithDetails(map[string]any{"job_id": jobID, "job_dir": jobDir}))
		return
	}
	configPath, err := materializeJobInput(jobDir, req.ConfigName, "seed-config.json", req.ConfigContent, req.ConfigPath)
	if err != nil {
		writeSeedConfigInputError(w, r, req, err)
		return
	}
	outputDir := filepath.Join(jobDir, "output")
	args := []string{"-config", configPath, "-output", outputDir}
	cmd := exec.Command(s.seedLoaderBin, args...)
	cmd.Dir = jobDir
	applyHiddenProcess(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		writeAgentAPIError(w, r, apierr.New(http.StatusInternalServerError, "SEED_LOADER_START_FAILED", "dependency", "创建 seed-loader 输出管道失败").
			WithWhere(apierr.Where{Component: "seed.start", Target: s.seedLoaderBin}).
			WithCause(err.Error()).
			WithHint("检查 seed-loader 二进制是否可执行，以及 Agent 所在宿主机的进程/管道资源是否正常").
			WithDetails(map[string]any{"job_id": jobID, "binary": s.seedLoaderBin}))
		return
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		writeAgentAPIError(w, r, apierr.New(http.StatusInternalServerError, "SEED_LOADER_START_FAILED", "dependency", "创建 seed-loader 错误输出管道失败").
			WithWhere(apierr.Where{Component: "seed.start", Target: s.seedLoaderBin}).
			WithCause(err.Error()).
			WithHint("检查 seed-loader 二进制是否可执行，以及 Agent 所在宿主机的进程/管道资源是否正常").
			WithDetails(map[string]any{"job_id": jobID, "binary": s.seedLoaderBin}))
		return
	}
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   jobrunner.BuildCommandLine(s.seedLoaderBin, args),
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
		job.Mu.Lock()
		job.Status = "failed"
		job.Error = err.Error()
		job.ExitCode = 1
		job.FinishedAt = time.Now()
		job.Mu.Unlock()
		writeAgentAPIError(w, r, apierr.New(http.StatusInternalServerError, "SEED_LOADER_START_FAILED", "dependency", "启动 seed-loader 进程失败").
			WithWhere(apierr.Where{Component: "seed.start", Target: s.seedLoaderBin}).
			WithCause(err.Error()).
			WithHint("确认 seed-loader 二进制存在、有执行权限且与 Agent 操作系统/架构匹配", "查看 Agent 日志确认是否存在权限、路径或工作目录问题").
			WithDetails(map[string]any{"job_id": jobID, "binary": s.seedLoaderBin, "config_path": configPath}))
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
		writeAgentJSONSyntaxError(w, r, "business.start", err)
		return
	}
	if err := validateBusinessStart(&req); err != nil {
		writeAgentInputValidationError(w, r, "business.start", err)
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

	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "starting",
		ExitCode:  -1,
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   jobrunner.BuildCommandLine(s.businessLoaderBin, args),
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

func (s *Server) handleBusinessRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/business/")
}

func (s *Server) handleMixedStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeAgentMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	var req MixedStartRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAgentJSONSyntaxError(w, r, "mixed.start", err)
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
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "running",
		OutputDir: outputDir,
		StartedAt: time.Now(),
		Command:   command,
		LogLines:  []string{fmt.Sprintf("mixed scenario job started: %s", jobID), command},
		Kind:      "mixed_journey",
		LogMode:   jobrunner.NormalizeJobLogMode(req.LogMode),
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	runGuarded("mixed-journey", func() { s.runMixedJourneySkeleton(job, req) })
	writeJSON(w, http.StatusOK, StartResponse{JobID: jobID, Status: "running", Command: command})
}

func (s *Server) handleMixedRun(w http.ResponseWriter, r *http.Request) {
	s.handleRunWithPrefix(w, r, "/api/mixed/")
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
	jobs := make([]*jobrunner.Job, 0, len(order))
	for i := len(order) - 1; i >= 0; i-- {
		if j := s.jobs[order[i]]; j != nil {
			jobs = append(jobs, j)
		}
	}
	s.mu.Unlock()

	out := make([]jobrunner.JobInfo, 0, len(jobs))
	for _, j := range jobs {
		j.Mu.Lock()
		out = append(out, jobrunner.JobInfo{
			JobID:      j.ID,
			Status:     j.Status,
			ExitCode:   j.ExitCode,
			StartedAt:  j.StartedAt,
			FinishedAt: j.FinishedAt,
			OutputDir:  j.OutputDir,
		})
		j.Mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
}
