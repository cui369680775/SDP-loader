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
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type StartRequest struct {
	Host                   string `json:"host"`
	Port                   int    `json:"port"`
	PublicKey              string `json:"public_key"`
	WireGuardKeyStrategy   string `json:"wireguard_key_strategy"`
	WireGuardPeerPublicKey string `json:"wireguard_peer_public_key"`
	WireGuardEndpoint      string `json:"wireguard_endpoint"`
	Username               string `json:"username"`
	Duration               string `json:"duration"`
	Iterations             int    `json:"iterations"`
	Concurrency            int    `json:"concurrency"`
	Timeout                string `json:"timeout"`
	Mode                   string `json:"mode"`
	Scenario               string `json:"scenario"`
	Insecure               bool   `json:"insecure"`
	Precheck               bool   `json:"precheck"`
	PrecheckTarget         int    `json:"precheck_target"`
	PrecheckConcurrency    int    `json:"precheck_concurrency"`
	AccessPolicyRPS        int    `json:"access_policy_rps"`
	PullIntervalSec        int    `json:"pull_interval_sec"`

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
}

type TunnelServerStartRequest struct {
	Port int `json:"port"`
}

type BusinessStartRequest struct {
	Duration           string  `json:"duration"`
	Concurrency        int     `json:"concurrency"`
	RPS                float64 `json:"rps"`
	Timeout            string  `json:"timeout"`
	InsecureTLS        bool    `json:"insecure_tls"`
	KeepAlive          bool    `json:"keep_alive"`
	FailureSampleLimit int     `json:"failure_sample_limit"`
	WireGuardInterface string  `json:"wireguard_interface"`
	PullIntervalSec    int     `json:"pull_interval_sec"`
	ScenarioContent    string  `json:"scenario_content"`
	ScenarioName       string  `json:"scenario_name"`
	ContextContent     string  `json:"context_content"`
	ContextName        string  `json:"context_name"`
	ScenarioPath       string  `json:"scenario_path"`
	ContextPath        string  `json:"context_path"`
	DebugInterfaceID   string  `json:"debug_interface_id"`
	DebugScenarioID    string  `json:"debug_scenario_id"`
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
	JobID   string `json:"job_id"`
	Status  string `json:"status"`
	Command string `json:"command"`
}

type StatusResponse struct {
	JobID         string         `json:"job_id"`
	Status        string         `json:"status"`
	ExitCode      int            `json:"exit_code"`
	Error         string         `json:"error,omitempty"`
	OutputDir     string         `json:"output_dir"`
	StartedAt     time.Time      `json:"started_at"`
	FinishedAt    time.Time      `json:"finished_at,omitempty"`
	Command       string         `json:"command"`
	Logs          string         `json:"logs"`
	LogLines      int            `json:"log_lines"`
	LogTail       int            `json:"log_tail"`
	LogTrimmed    bool           `json:"log_trimmed"`
	SummarySource string         `json:"summary_source,omitempty"`
	Summary       map[string]any `json:"summary,omitempty"`
}

type TunnelStatusResponse = StatusResponse

const agentVersion = "0.4.0"
const defaultWireGuardPeerPublicKey = "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg="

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
	ID         string
	Status     string
	ExitCode   int
	Error      string
	OutputDir  string
	StartedAt  time.Time
	FinishedAt time.Time
	Command    string
	LogLines   []string
	Process    *os.Process
	StopReason string
	Kind       string
	TunnelReq  TunnelStartRequest
	mu         sync.Mutex
}

type Server struct {
	loaderBin         string
	businessLoaderBin string
	wgLoaderBin       string
	workDir           string
	iperf3Bin         string

	mu    sync.Mutex
	jobs  map[string]*Job
	order []string
}

func main() {
	listen := flag.String("listen", ":18080", "listen address")
	loaderBin := flag.String("loader-bin", "./quic-loader", "path to quic-loader binary")
	businessLoaderBin := flag.String("business-loader-bin", "./business-loader", "path to business-loader binary")
	workDir := flag.String("work-dir", "./remote-jobs", "working directory for remote jobs")
	iperf3Bin := flag.String("iperf3-bin", "", "optional iperf3 binary path; defaults to bundled iperf3 next to agent, then PATH")
	managerURL := flag.String("manager-url", "", "optional manager base url for agent self registration")
	publicURL := flag.String("public-url", "", "optional public base url used when registering to manager")
	agentName := flag.String("agent-name", "", "optional display name used when registering to manager")
	authToken := flag.String("auth-token", "", "optional token required for /api requests")
	flag.Parse()

	if err := os.MkdirAll(*workDir, 0o755); err != nil {
		log.Fatalf("mkdir work-dir failed: %v", err)
	}
	resolvedLoaderBin, err := resolveLoaderBin(*loaderBin)
	if err != nil {
		log.Fatalf("loader-bin not found: %v", err)
	}
	resolvedBusinessLoaderBin, err := resolveOptionalBin(*businessLoaderBin)
	if err != nil {
		log.Printf("business-loader-bin not found: %v", err)
	}
	resolvedWGLoaderBin, _ := resolveOptionalBin("wg-loader")

	s := &Server{
		loaderBin:         resolvedLoaderBin,
		businessLoaderBin: resolvedBusinessLoaderBin,
		wgLoaderBin:       resolvedWGLoaderBin,
		workDir:           *workDir,
		iperf3Bin:         *iperf3Bin,
		jobs:              map[string]*Job{},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/run/start", requireAgentToken(*authToken, s.handleStart))
	mux.HandleFunc("/api/run/list", requireAgentToken(*authToken, s.handleList))
	mux.HandleFunc("/api/run/", requireAgentToken(*authToken, s.handleRun))
	mux.HandleFunc("/api/business/start", requireAgentToken(*authToken, s.handleBusinessStart))
	mux.HandleFunc("/api/business/", requireAgentToken(*authToken, s.handleBusinessRun))
	mux.HandleFunc("/api/wg/start", requireAgentToken(*authToken, s.handleWGLoadStart))
	mux.HandleFunc("/api/wg/", requireAgentToken(*authToken, s.handleWGLoadRun))
	mux.HandleFunc("/api/tunnel/iperf3/start", requireAgentToken(*authToken, s.handleTunnelIperfStart))
	mux.HandleFunc("/api/tunnel/iperf3/server/start", requireAgentToken(*authToken, s.handleTunnelIperfServerStart))
	mux.HandleFunc("/api/tunnel/iperf3/", requireAgentToken(*authToken, s.handleTunnelIperfRun))

	log.Printf("quic-remote-agent listening on %s", *listen)
	go startManagerRegistrationLoop(*managerURL, *publicURL, *listen, *agentName, *authToken)
	log.Fatal(http.ListenAndServe(*listen, mux))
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

func startManagerRegistrationLoop(managerURL, publicURL, listen, agentName, authToken string) {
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
		"id":         fmt.Sprintf("%s:%d", host, port),
		"name":       agentName,
		"host":       host,
		"agent_port": port,
		"base_url":   baseURL,
		"version":    agentVersion,
	}
	if strings.TrimSpace(authToken) != "" {
		payload["auth_token"] = strings.TrimSpace(authToken)
	}

	for attempt := 1; ; attempt++ {
		if err := postRegistration(client, registerURL, payload); err != nil {
			log.Printf("agent self registration failed attempt=%d manager=%s error=%v", attempt, managerURL, err)
		} else {
			log.Printf("agent self registered to manager=%s base_url=%s", managerURL, baseURL)
			_, _ = client.Get(refreshURL)
			if attempt >= 12 {
				time.Sleep(5 * time.Minute)
			} else {
				time.Sleep(30 * time.Second)
			}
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

	jobID := "tunnel-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	jobDir := filepath.Join(s.workDir, jobID)
	outputDir := filepath.Join(jobDir, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	args := []string{
		"--json-stream",
		"--forceflush",
		"-i", "1",
		"-c", req.Server,
		"-p", fmt.Sprintf("%d", req.Port),
		"-t", fmt.Sprintf("%d", req.DurationSec),
	}
	if req.Protocol == "udp" {
		args = append(args, "-u", "-b", req.Bandwidth)
	}
	if req.Parallel > 1 {
		args = append(args, "-P", fmt.Sprintf("%d", req.Parallel))
	}
	if req.Reverse {
		args = append(args, "-R")
	}

	iperf3 := s.resolveIperf3()
	if !iperf3.Available {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "iperf3 unavailable: " + iperf3.Error})
		return
	}

	cmd := exec.Command(iperf3.Path, args...)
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
		Command:   buildCommandLine(iperf3.Path, args),
		LogLines:  make([]string, 0, 128),
		Kind:      "tunnel_iperf3",
		TunnelReq: req,
	}

	s.mu.Lock()
	s.jobs[jobID] = job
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

	jobID := "tunnel-server-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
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
	go s.waitCommand(job, cmd)
	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
}

func (s *Server) handleTunnelIperfRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/tunnel/iperf3/")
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
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	applyCORS(w)
	iperf3 := s.resolveIperf3()
	ipPath, ipErr := exec.LookPath("ip")
	wgPath, wgErr := exec.LookPath("wg")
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
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                   true,
		"service":              "quic-remote-agent",
		"version":              agentVersion,
		"pid":                  os.Getpid(),
		"os":                   runtime.GOOS,
		"arch":                 runtime.GOARCH,
		"cpu_num":              runtime.NumCPU(),
		"goroutines":           runtime.NumGoroutine(),
		"uptime_sec":           int64(time.Since(processStartedAt).Seconds()),
		"started_at":           processStartedAt.Format(time.RFC3339),
		"mem_alloc_mb":         float64(mem.Alloc) / 1024 / 1024,
		"mem_sys_mb":           float64(mem.Sys) / 1024 / 1024,
		"jobs_total":           totalJobs,
		"jobs_running":         runningJobs,
		"business_loader":      strings.TrimSpace(s.businessLoaderBin) != "",
		"business_loader_path": s.businessLoaderBin,
		"wg_loader":            strings.TrimSpace(s.wgLoaderBin) != "",
		"wg_loader_path":       s.wgLoaderBin,
		"namespace_mode":       namespaceSupported,
		"ip_cmd_path":          ipPath,
		"ip_cmd_error":         errorText(ipErr),
		"wg_cmd_path":          wgPath,
		"wg_cmd_error":         errorText(wgErr),
		"iperf3_available":     iperf3.Available,
		"iperf3_path":          iperf3.Path,
		"iperf3_source":        iperf3.Source,
		"iperf3_version":       iperf3.Version,
		"iperf3_error":         iperf3.Error,
		"time":                 time.Now().Format(time.RFC3339),
	})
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

	jobID := time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	jobDir := filepath.Join(s.workDir, jobID)
	if err := os.MkdirAll(jobDir, 0o755); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	csvPath := filepath.Join(jobDir, cleanName(req.CSVName, "users.csv"))
	csvBytes := []byte(req.CSVContent)
	if strings.TrimSpace(req.CSVContent) == "" && strings.TrimSpace(req.CSVPath) != "" {
		b, err := os.ReadFile(req.CSVPath)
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

	writeJSON(w, http.StatusOK, StartResponse{
		JobID:   jobID,
		Status:  "running",
		Command: job.Command,
	})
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

	jobID := "business-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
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
	contextPath, err := materializeJobInput(jobDir, req.ContextName, "user_contexts.jsonl", req.ContextContent, req.ContextPath)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "context input failed: " + err.Error()})
		return
	}

	outputDir := filepath.Join(jobDir, "output")
	interval := req.PullIntervalSec
	if interval <= 0 {
		interval = 5
	}
	args := []string{
		"-scenario-file", scenarioPath,
		"-context-file", contextPath,
		"-duration", req.Duration,
		"-concurrency", fmt.Sprintf("%d", req.Concurrency),
		"-rps", fmt.Sprintf("%.4f", req.RPS),
		"-timeout", req.Timeout,
		fmt.Sprintf("-insecure-tls=%t", req.InsecureTLS),
		fmt.Sprintf("-keep-alive=%t", req.KeepAlive),
		"-failure-sample-limit", fmt.Sprintf("%d", req.FailureSampleLimit),
		"-collect-interval-sec", fmt.Sprintf("%d", interval),
		"-output", outputDir,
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

	jobID := "wg-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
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
}

func writeJobStatus(w http.ResponseWriter, r *http.Request, job *Job) {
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

	resp.Summary, resp.SummarySource = readSummaryPreferLive(job.OutputDir)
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
	if summary == nil {
		return
	}
	rawErr := strings.TrimSpace(fmt.Sprintf("%v", summary["error"]))
	if rawErr == "" || rawErr == "<nil>" {
		return
	}
	job.mu.Lock()
	defer job.mu.Unlock()
	if job.Error == "" {
		job.Error = rawErr
	} else if !strings.Contains(job.Error, rawErr) {
		job.Error = job.Error + ": " + rawErr
	}
	if job.Status == "done" {
		job.Status = "failed"
		job.ExitCode = 1
	}
}

func (s *Server) streamLogs(job *Job, r io.Reader, prefix string) {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		job.mu.Lock()
		job.LogLines = append(job.LogLines, prefix+sc.Text())
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.mu.Unlock()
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

func readSummaryPreferLive(outputDir string) (map[string]any, string) {
	livePath := filepath.Join(outputDir, "live_summary.json")
	sumPath := filepath.Join(outputDir, "summary.json")

	if m, ok := readJSONMap(livePath); ok {
		return m, "live_summary.json"
	}
	if m, ok := readJSONMap(sumPath); ok {
		return m, "summary.json"
	}

	return nil, ""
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
		data := mapValue(event, "data")
		switch name {
		case "end":
			return buildIperf3Summary(map[string]any{"end": data}, req)
		case "interval":
			latest = buildIperf3IntervalSummary(data, req)
		}
	}
	return latest
}

func buildIperf3IntervalSummary(data map[string]any, req TunnelStartRequest) map[string]any {
	out := baseIperf3Summary(req)
	out["partial"] = true
	sum := mapValue(data, "sum")
	mbps := bpsToMbps(numberValue(sum["bits_per_second"]))
	out["sent_mbps"] = mbps
	out["received_mbps"] = mbps
	if strings.EqualFold(strings.TrimSpace(req.Protocol), "udp") {
		out["jitter_ms"] = numberValue(sum["jitter_ms"])
		out["lost_packets"] = numberValue(sum["lost_packets"])
		out["packets"] = numberValue(sum["packets"])
		out["loss_percent"] = numberValue(sum["lost_percent"])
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
		mbps := bpsToMbps(numberValue(sum["bits_per_second"]))
		out["sent_mbps"] = mbps
		out["received_mbps"] = mbps
		out["jitter_ms"] = numberValue(sum["jitter_ms"])
		out["lost_packets"] = numberValue(sum["lost_packets"])
		out["packets"] = numberValue(sum["packets"])
		out["loss_percent"] = numberValue(sum["lost_percent"])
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

func numberValue(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case float32:
		return float64(n)
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	default:
		return 0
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
	req.Duration = strings.TrimSpace(req.Duration)
	if req.Duration == "" {
		req.Duration = "60s"
	}
	if _, err := time.ParseDuration(req.Duration); err != nil {
		return fmt.Errorf("duration invalid: %w", err)
	}
	if req.Concurrency <= 0 {
		return errors.New("concurrency must be > 0")
	}
	if req.Timeout == "" {
		req.Timeout = "10s"
	}
	if _, err := time.ParseDuration(req.Timeout); err != nil {
		return fmt.Errorf("timeout invalid: %w", err)
	}
	if req.RPS < 0 {
		return errors.New("rps must be >= 0")
	}
	if req.FailureSampleLimit <= 0 {
		req.FailureSampleLimit = 50
	}
	if req.PullIntervalSec <= 0 {
		req.PullIntervalSec = 5
	}
	if strings.TrimSpace(req.ScenarioContent) == "" && strings.TrimSpace(req.ScenarioPath) == "" {
		return errors.New("scenario_content or scenario_path is required")
	}
	if strings.TrimSpace(req.ContextContent) == "" && strings.TrimSpace(req.ContextPath) == "" {
		return errors.New("context_content or context_path is required")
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
