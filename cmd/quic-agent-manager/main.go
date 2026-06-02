package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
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
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type Agent struct {
	ID                 string    `json:"id"`
	BaseURL            string    `json:"base_url"`
	Label              string    `json:"label"`
	Name               string    `json:"name,omitempty"`
	Host               string    `json:"host,omitempty"`
	AgentPort          int       `json:"agent_port,omitempty"`
	Status             string    `json:"status"`
	LastSeen           time.Time `json:"last_seen"`
	LastError          string    `json:"last_error,omitempty"`
	Version            string    `json:"version,omitempty"`
	AuthToken          string    `json:"auth_token,omitempty"`
	DiskUsage          string    `json:"disk_usage"`
	Iperf3Available    bool      `json:"iperf3_available"`
	Iperf3Version      string    `json:"iperf3_version,omitempty"`
	Iperf3Path         string    `json:"iperf3_path,omitempty"`
	Iperf3Source       string    `json:"iperf3_source,omitempty"`
	Iperf3Error        string    `json:"iperf3_error,omitempty"`
	PID                int       `json:"pid,omitempty"`
	OS                 string    `json:"os,omitempty"`
	Arch               string    `json:"arch,omitempty"`
	CPUNum             int       `json:"cpu_num,omitempty"`
	Goroutines         int       `json:"goroutines,omitempty"`
	UptimeSec          int64     `json:"uptime_sec,omitempty"`
	MemAllocMB         float64   `json:"mem_alloc_mb,omitempty"`
	MemSysMB           float64   `json:"mem_sys_mb,omitempty"`
	JobsTotal          int       `json:"jobs_total,omitempty"`
	JobsRunning        int       `json:"jobs_running,omitempty"`
	BusinessLoader     bool      `json:"business_loader,omitempty"`
	BusinessLoaderPath string    `json:"business_loader_path,omitempty"`
	WGLoader           bool      `json:"wg_loader,omitempty"`
	WGLoaderPath       string    `json:"wg_loader_path,omitempty"`
	NamespaceMode      bool      `json:"namespace_mode,omitempty"`
	IPCmdPath          string    `json:"ip_cmd_path,omitempty"`
	IPCmdError         string    `json:"ip_cmd_error,omitempty"`
	WGCmdPath          string    `json:"wg_cmd_path,omitempty"`
	WGCmdError         string    `json:"wg_cmd_error,omitempty"`
}

type Server struct {
	mu                     sync.Mutex
	agents                 map[string]Agent
	localWorkDir           string
	storePath              string
	statusRetry            map[string]int
	localAgentBin          string
	localLoaderBin         string
	localBusinessLoaderBin string
	localAgentListen       string
	localAgentURL          string
	localRunWorkDir        string
	localAgentProcess      *os.Process
	bundleDir              string
	historyPath            string
}

const expectedLocalAgentVersion = "0.4.0"

func main() {
	port := flag.Int("port", 18081, "manager listen port")
	workDir := flag.String("work-dir", "./manager-data", "directory for logs and results")
	storePath := flag.String("store", "./manager-data/agents.json", "persistence store for agents")
	localAgentBin := flag.String("local-agent-bin", "./quic-remote-agent.exe", "path to local quic-remote-agent binary")
	localLoaderBin := flag.String("local-loader-bin", "./quic-loader.exe", "path to local quic-loader binary")
	localBusinessLoaderBin := flag.String("local-business-loader-bin", "./business-loader.exe", "path to local business-loader binary")
	localAgentListen := flag.String("local-agent-listen", ":18080", "listen address for local quic-remote-agent")
	localAgentURL := flag.String("local-agent-url", "http://127.0.0.1:18080", "base url for local quic-remote-agent")
	localRunWorkDir := flag.String("local-work-dir", "./remote-jobs", "work dir for local quic-remote-agent")
	bundleDir := flag.String("bundle-dir", "./dist/quic-remote-bundle-linux-amd64", "directory containing linux remote agent bundle binaries")
	historyPath := flag.String("history-store", "./manager-data/run-history.json", "persistence store for run history records")
	flag.Parse()

	if err := os.MkdirAll(*workDir, 0o755); err != nil {
		log.Fatalf("failed to create work dir: %v", err)
	}

	s := &Server{
		agents:                 make(map[string]Agent),
		localWorkDir:           *workDir,
		storePath:              *storePath,
		statusRetry:            make(map[string]int),
		localAgentBin:          *localAgentBin,
		localLoaderBin:         *localLoaderBin,
		localBusinessLoaderBin: *localBusinessLoaderBin,
		localAgentListen:       *localAgentListen,
		localAgentURL:          strings.TrimSuffix(*localAgentURL, "/"),
		localRunWorkDir:        *localRunWorkDir,
		bundleDir:              *bundleDir,
		historyPath:            *historyPath,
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
	if abs, err := filepath.Abs(s.localRunWorkDir); err == nil {
		s.localRunWorkDir = abs
	}
	if abs, err := filepath.Abs(s.bundleDir); err == nil {
		s.bundleDir = abs
	}
	if abs, err := filepath.Abs(s.historyPath); err == nil {
		s.historyPath = abs
	}
	s.loadStore()

	go s.startHealthCheckLoop()

	http.HandleFunc("/api/agent/register", s.handleRegister)
	http.HandleFunc("/api/agent/list", s.handleList)
	http.HandleFunc("/api/agent/delete", s.handleDelete)
	http.HandleFunc("/api/agent/refresh", s.handleRefresh)
	http.HandleFunc("/api/agent/deploy", s.handleDeploy)
	http.HandleFunc("/api/agent/proxy", s.handleAgentProxy)
	http.HandleFunc("/api/agent/proxy/", s.handleAgentProxy)
	http.HandleFunc("/api/bundle/install.sh", s.handleInstallScript)
	http.HandleFunc("/api/bundle/info", s.handleBundleInfo)
	http.HandleFunc("/api/bundle/quic-remote-agent", s.handleBundleAgentBinary)
	http.HandleFunc("/api/bundle/quic-loader", s.handleBundleLoaderBinary)
	http.HandleFunc("/api/bundle/business-loader", s.handleBundleBusinessLoaderBinary)
	http.HandleFunc("/api/bundle/wg-loader", s.handleBundleWGLoaderBinary)
	http.HandleFunc("/api/bundle/iperf3", s.handleBundleIperf3Binary)
	http.HandleFunc("/api/health", s.handleHealth)
	http.HandleFunc("/api/local-agent/ensure", s.handleEnsureLocalAgent)
	http.HandleFunc("/api/local-agent/stop", s.handleStopLocalAgent)
	http.HandleFunc("/api/local-runtime/stop", s.handleStopLocalRuntime)
	http.HandleFunc("/api/local-agent/version", s.handleLocalAgentVersion)
	http.HandleFunc("/api/history/list", s.handleHistoryList)
	http.HandleFunc("/api/history/upsert", s.handleHistoryUpsert)
	http.HandleFunc("/api/history/delete", s.handleHistoryDelete)

	addr := fmt.Sprintf(":%d", *port)
	log.Printf("Manager listening on %s", addr)
	if err := http.ListenAndServe(addr, nil); err != nil {
		log.Fatal(err)
	}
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
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if s.localAgentHealthy() {
		ver := s.localAgentVersionInfo()
		if mismatch, _ := ver["mismatch"].(bool); !mismatch {
			writeJSON(w, map[string]any{
				"ok":       true,
				"status":   "already_running",
				"base_url": s.localAgentURL,
				"version":  ver,
			})
			return
		}
		if _, err := s.stopLocalAgentProcess(); err != nil {
			http.Error(w, fmt.Sprintf("local agent version mismatch and restart failed: %v", err), http.StatusInternalServerError)
			return
		}
		time.Sleep(300 * time.Millisecond)
	}

	if _, err := os.Stat(s.localAgentBin); err != nil {
		http.Error(w, fmt.Sprintf("local-agent-bin not found: %v", err), http.StatusInternalServerError)
		return
	}
	if _, err := os.Stat(s.localLoaderBin); err != nil {
		http.Error(w, fmt.Sprintf("local-loader-bin not found: %v", err), http.StatusInternalServerError)
		return
	}
	if _, err := os.Stat(s.localBusinessLoaderBin); err != nil {
		http.Error(w, fmt.Sprintf("local-business-loader-bin not found: %v", err), http.StatusInternalServerError)
		return
	}
	if err := os.MkdirAll(s.localRunWorkDir, 0o755); err != nil {
		http.Error(w, fmt.Sprintf("mkdir local work dir failed: %v", err), http.StatusInternalServerError)
		return
	}

	cmd := exec.Command(s.localAgentBin,
		"-listen", s.localAgentListen,
		"-loader-bin", s.localLoaderBin,
		"-business-loader-bin", s.localBusinessLoaderBin,
		"-work-dir", s.localRunWorkDir,
	)
	applyHiddenProcess(cmd)
	cmd.Dir = filepath.Dir(s.localAgentBin)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		http.Error(w, fmt.Sprintf("failed to start local agent: %v", err), http.StatusInternalServerError)
		return
	}
	s.mu.Lock()
	s.localAgentProcess = cmd.Process
	s.mu.Unlock()

	for i := 0; i < 10; i++ {
		time.Sleep(300 * time.Millisecond)
		if s.localAgentHealthy() {
			writeJSON(w, map[string]any{
				"ok":       true,
				"status":   "started",
				"pid":      cmd.Process.Pid,
				"base_url": s.localAgentURL,
				"version":  s.localAgentVersionInfo(),
			})
			return
		}
	}

	http.Error(w, "local agent start timeout", http.StatusGatewayTimeout)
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
	pid, err := getListeningPID(18080)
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
	writeJSON(w, map[string]any{"records": s.readHistoryRecords()})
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
	if err := decodeJSON(r, &record); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	id := strings.TrimSpace(fmt.Sprintf("%v", record["id"]))
	if id == "" || id == "<nil>" {
		http.Error(w, "history id is required", http.StatusBadRequest)
		return
	}
	records := s.readHistoryRecords()
	next := make([]map[string]any, 0, len(records)+1)
	next = append(next, record)
	for _, item := range records {
		if strings.TrimSpace(fmt.Sprintf("%v", item["id"])) != id {
			next = append(next, item)
		}
	}
	if len(next) > 200 {
		next = next[:200]
	}
	if err := s.writeHistoryRecords(next); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "id": id})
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
	if err := decodeJSON(r, &req); err != nil {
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
	pid, err := getListeningPID(18080)
	if err != nil || pid <= 0 {
		info["reason"] = "not_running"
		return info
	}
	info["running"] = true
	info["pid"] = pid

	startAt, err := getProcessStartTime(pid)
	if err != nil {
		info["reason"] = "start_time_unknown"
		return info
	}
	binStat, err := os.Stat(s.localAgentBin)
	if err != nil {
		info["reason"] = "local_bin_missing"
		return info
	}
	info["process_start"] = startAt.Format(time.RFC3339)
	info["local_bin_mtime"] = binStat.ModTime().Format(time.RFC3339)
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
	if binStat.ModTime().After(startAt.Add(2 * time.Second)) {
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
	if err := decodeJSON(r, &a); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if a.ID == "" || a.BaseURL == "" {
		http.Error(w, "missing id or base_url", 400)
		return
	}
	a.LastSeen = time.Now()
	a.Status = "online"
	s.upsert(a)
	go s.refreshHealthOnce()
	writeJSON(w, map[string]string{"status": "registered"})
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.mu.Lock()
	s.dedupeAgentsLocked()
	list := make([]Agent, 0, len(s.agents))
	for _, a := range s.agents {
		list = append(list, a)
	}
	s.mu.Unlock()
	writeJSON(w, map[string]any{"agents": list})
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
	if err := decodeJSON(r, &req); err != nil {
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
	s.refreshHealthOnce()
	writeJSON(w, map[string]any{"ok": true})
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
	}
	if err := decodeJSON(r, &req); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if req.Port == 0 {
		req.Port = 22
	}

	managerIP := r.Host
	if !strings.Contains(managerIP, ":") {
		managerIP = fmt.Sprintf("%s:18081", managerIP)
	}
	go s.deployAgent(req.Host, req.Port, req.User, req.Password, managerIP)
	writeJSON(w, map[string]string{"status": "deploying", "message": "Deployment started in background"})
}

func (s *Server) handleInstallScript(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	managerIP := managerPublicHost(r.Host)
	script := fmt.Sprintf(`#!/bin/bash
set -e
echo "Installing quic-remote-agent..."
mkdir -p /opt/quic-remote
cd /opt/quic-remote

tmp_dir="$(mktemp -d /opt/quic-remote/.install.XXXXXX)"
cleanup() {
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

curl -fL http://%s/api/bundle/quic-remote-agent -o "$tmp_dir/quic-remote-agent"
chmod +x "$tmp_dir/quic-remote-agent"
	curl -fL http://%s/api/bundle/quic-loader -o "$tmp_dir/quic-loader"
chmod +x "$tmp_dir/quic-loader"
curl -fL http://%s/api/bundle/business-loader -o "$tmp_dir/business-loader"
chmod +x "$tmp_dir/business-loader"
if curl -fL http://%s/api/bundle/wg-loader -o "$tmp_dir/wg-loader"; then
  chmod +x "$tmp_dir/wg-loader"
  echo "Bundled wg-loader installed: /opt/quic-remote/wg-loader"
else
  rm -f "$tmp_dir/wg-loader"
  echo "Bundled wg-loader not found in manager bundle; WireGuard routed traffic validation will be unavailable."
fi
if curl -fL http://%s/api/bundle/iperf3 -o "$tmp_dir/iperf3"; then
  chmod +x "$tmp_dir/iperf3"
  echo "Bundled iperf3 installed: /opt/quic-remote/iperf3"
else
  rm -f "$tmp_dir/iperf3"
  echo "Bundled iperf3 not found in manager bundle; system iperf3 will be used if available."
fi

# Do not curl directly into a running executable. Linux returns "Text file busy"
# when overwriting the same inode that systemd is executing.
systemctl stop quic-remote-agent 2>/dev/null || true
mv -f "$tmp_dir/quic-remote-agent" /opt/quic-remote/quic-remote-agent
mv -f "$tmp_dir/quic-loader" /opt/quic-remote/quic-loader
mv -f "$tmp_dir/business-loader" /opt/quic-remote/business-loader
if [ -f "$tmp_dir/wg-loader" ]; then
  mv -f "$tmp_dir/wg-loader" /opt/quic-remote/wg-loader
fi
if [ -f "$tmp_dir/iperf3" ]; then
  mv -f "$tmp_dir/iperf3" /opt/quic-remote/iperf3
fi

AGENT_HOST="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [ -z "$AGENT_HOST" ]; then
  AGENT_HOST="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}')"
fi
AGENT_NAME="$(hostname 2>/dev/null || echo quic-remote-agent)"
AGENT_AUTH_ARG=""
if [ -n "${SDP_AGENT_TOKEN:-}" ]; then
  AGENT_AUTH_ARG=" -auth-token ${SDP_AGENT_TOKEN}"
fi

cat <<EOF > /etc/systemd/system/quic-remote-agent.service
[Unit]
Description=SDP Perfload Remote Agent
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/quic-remote
ExecStart=/opt/quic-remote/quic-remote-agent -listen :18080 -loader-bin /opt/quic-remote/quic-loader -business-loader-bin /opt/quic-remote/business-loader -work-dir /opt/quic-remote/remote-jobs -manager-url http://%s -public-url http://${AGENT_HOST}:18080 -agent-name ${AGENT_NAME}${AGENT_AUTH_ARG}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable quic-remote-agent
systemctl restart quic-remote-agent
sleep 1
systemctl --no-pager --full status quic-remote-agent || true
if [ -n "$AGENT_HOST" ]; then
  echo "Registering agent to manager: http://%s"
  curl -fsS -X POST "http://%s/api/agent/register" \
    -H "Content-Type: application/json" \
    -d "{\"id\":\"${AGENT_HOST}:18080\",\"name\":\"${AGENT_NAME}\",\"host\":\"${AGENT_HOST}\",\"agent_port\":18080,\"base_url\":\"http://${AGENT_HOST}:18080\",\"auth_token\":\"${SDP_AGENT_TOKEN:-}\"}" || true
  curl -fsS "http://%s/api/agent/refresh" >/dev/null 2>&1 || true
fi
echo "Install complete."
	`, managerIP, managerIP, managerIP, managerIP, managerIP, managerIP, managerIP, managerIP, managerIP)
	w.Header().Set("Content-Type", "text/x-shellscript")
	_, _ = w.Write([]byte(script))
}

func (s *Server) handleBundleInfo(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	base := fmt.Sprintf("http://%s", managerPublicHost(r.Host))
	manifest := s.bundleManifest()
	writeJSON(w, map[string]any{
		"ok":                  true,
		"base_url":            base,
		"install_script":      base + "/api/bundle/install.sh",
		"loader_url":          base + "/api/bundle/quic-loader",
		"business_loader_url": base + "/api/bundle/business-loader",
		"wg_loader_url":       base + "/api/bundle/wg-loader",
		"agent_url":           base + "/api/bundle/quic-remote-agent",
		"iperf3_url":          base + "/api/bundle/iperf3",
		"wg_loader_bundled":   bundleFileExists(s.bundleDir, "wg-loader"),
		"iperf3_bundled":      bundleFileExists(s.bundleDir, "iperf3"),
		"curl_command":        fmt.Sprintf("curl -fsSL %s/api/bundle/install.sh | sudo bash", base),
		"secure_curl_command": fmt.Sprintf(
			"curl -fsSL %s/api/bundle/install.sh | sudo env SDP_AGENT_TOKEN='<token>' bash",
			base,
		),
		"bundle_dir":      s.bundleDir,
		"bundle_manifest": manifest,
	})
}

func (s *Server) bundleManifest() map[string]any {
	out := map[string]any{}
	b, err := os.ReadFile(filepath.Join(s.bundleDir, "manifest.json"))
	if err != nil {
		return out
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	_ = json.Unmarshal(b, &out)
	return out
}

func managerPublicHost(requestHost string) string {
	host, port, err := net.SplitHostPort(requestHost)
	if err != nil {
		host = requestHost
		port = "18081"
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

func isBadAdvertiseIPv4(ip net.IP) bool {
	return ip[0] == 169 && ip[1] == 254 || ip[0] == 198 && (ip[1] == 18 || ip[1] == 19)
}

func (s *Server) handleBundleAgentBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "quic-remote-agent")
}

func (s *Server) handleBundleLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "quic-loader")
}

func (s *Server) handleBundleBusinessLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "business-loader")
}

func (s *Server) handleBundleWGLoaderBinary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "wg-loader")
}

func (s *Server) handleBundleIperf3Binary(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	s.serveBundleBinary(w, r, "iperf3")
}

func bundleFileExists(bundleDir, name string) bool {
	candidates := []string{
		filepath.Join(bundleDir, name),
		filepath.Join(".", "dist", "quic-remote-bundle-linux-amd64", name),
		filepath.Join("..", "..", "dist", "quic-remote-bundle-linux-amd64", name),
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return true
		}
	}
	return false
}

func (s *Server) serveBundleBinary(w http.ResponseWriter, r *http.Request, name string) {
	candidates := []string{
		filepath.Join(s.bundleDir, name),
		filepath.Join(".", "dist", "quic-remote-bundle-linux-amd64", name),
		filepath.Join("..", "..", "dist", "quic-remote-bundle-linux-amd64", name),
	}
	var target string
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			target = c
			break
		}
	}
	if target == "" {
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

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid proxy payload", 400)
		return
	}

	targetURL := req.TargetURL
	if targetURL == "" {
		http.Error(w, "missing target_url", 400)
		return
	}

	u, err := url.Parse(targetURL)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}

	// Important: Identify which agent we are talking to.
	// We check our registered agents to see if this host matches any BaseURL.
	// If not, we just proxy it anyway if it's a valid URL.

	proxyReq, err := http.NewRequest(req.Method, targetURL, strings.NewReader(req.Body))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}

	for k, v := range req.Headers {
		if strings.ToLower(k) == "host" || strings.ToLower(k) == "origin" {
			continue
		}
		proxyReq.Header.Set(k, v)
	}
	if token := s.agentTokenForTarget(targetURL); token != "" {
		proxyReq.Header.Set("X-Agent-Token", token)
	}

	client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Internal test proxy; target services often use self-signed certs.
		},
	}
	resp, err := client.Do(proxyReq)
	if err != nil {
		log.Printf("[error] proxy failed for %s: %v", targetURL, err)
		http.Error(w, err.Error(), 502)
		return
	}
	defer resp.Body.Close()

	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode == http.StatusBadRequest && u.Scheme == "http" && strings.Contains(string(b), "Client sent an HTTP request to an HTTPS server") {
		_ = resp.Body.Close()
		u.Scheme = "https"
		retryReq, retryErr := http.NewRequest(req.Method, u.String(), strings.NewReader(req.Body))
		if retryErr == nil {
			for k, v := range req.Headers {
				if strings.ToLower(k) == "host" || strings.ToLower(k) == "origin" {
					continue
				}
				retryReq.Header.Set(k, v)
			}
			if token := s.agentTokenForTarget(u.String()); token != "" {
				retryReq.Header.Set("X-Agent-Token", token)
			}
			retryResp, retryDoErr := client.Do(retryReq)
			if retryDoErr != nil {
				log.Printf("[error] proxy https retry failed for %s: %v", u.String(), retryDoErr)
				http.Error(w, retryDoErr.Error(), 502)
				return
			}
			defer retryResp.Body.Close()
			resp = retryResp
			b, _ = io.ReadAll(retryResp.Body)
		}
	}

	// Intercept and augment status/summary if it's a known agent or local.
	subPath := u.Path
	if strings.Contains(subPath, "/status") || strings.Contains(subPath, "/api/run/") {
		b = s.maybeFillStatusSummary(subPath, u.Hostname(), b)
		b = s.maybeForceRunningForMissingSummary(subPath, u.Hostname(), b)
	}

	for k, v := range resp.Header {
		w.Header()[k] = v
	}
	w.WriteHeader(resp.StatusCode)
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
		if data, err := os.ReadFile(p); err == nil {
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

func (s *Server) maybeForceRunningForMissingSummary(reqPath string, targetHost string, raw []byte) []byte {
	var payload map[string]any
	if err := json.Unmarshal(raw, &payload); err != nil {
		return raw
	}
	status := strings.ToLower(strings.TrimSpace(fmt.Sprint(payload["status"])))
	if status != "done" {
		return raw
	}
	if payload["summary"] != nil {
		jobID := jobIDFromStatusPath(reqPath)
		if jobID != "" {
			s.mu.Lock()
			delete(s.statusRetry, jobID)
			s.mu.Unlock()
		}
		return raw
	}
	if !isLoopbackHost(targetHost) {
		jobID := jobIDFromStatusPath(reqPath)
		if jobID == "" {
			return raw
		}
		s.mu.Lock()
		hit := s.statusRetry[jobID] + 1
		s.statusRetry[jobID] = hit
		s.mu.Unlock()
		if hit <= 10 {
			payload["status"] = "running"
			if b, err := json.Marshal(payload); err == nil {
				return b
			}
		}
		return raw
	}

	jobID := jobIDFromStatusPath(reqPath)
	if jobID == "" {
		return raw
	}
	s.mu.Lock()
	hit := s.statusRetry[jobID] + 1
	s.statusRetry[jobID] = hit
	s.mu.Unlock()
	if hit <= 3 {
		payload["status"] = "running"
		if b, err := json.Marshal(payload); err == nil {
			return b
		}
	}
	return raw
}

func (s *Server) deployAgent(host string, port int, user, password, managerIP string) {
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

	installCmd := fmt.Sprintf("mkdir -p quic-agent && cd quic-agent && curl -fsSL http://%s/api/bundle/install.sh | bash", managerIP)
	log.Printf("executing remote command: %s", installCmd)
	_ = session.Run(installCmd)
	log.Printf("deployment to %s finished", host)
}

func (s *Server) startHealthCheckLoop() {
	ticker := time.NewTicker(15 * time.Second)
	for {
		s.refreshHealthOnce()
		<-ticker.C
	}
}

func (s *Server) refreshHealthOnce() {
	s.mu.Lock()
	ids := make([]string, 0, len(s.agents))
	for id := range s.agents {
		ids = append(ids, id)
	}
	s.mu.Unlock()

	for _, id := range ids {
		s.mu.Lock()
		a, ok := s.agents[id]
		s.mu.Unlock()
		if !ok {
			continue
		}

		status := "offline"
		u := strings.TrimSuffix(a.BaseURL, "/") + "/health"
		client := &http.Client{
			Timeout: 3 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Internal test health check.
			},
		}
		resp, err := client.Get(u)
		if err != nil {
			a.LastError = err.Error()
			log.Printf("[debug] health check offline for agent %s (%s): %v", id, u, err)
		} else {
			if resp.StatusCode == http.StatusOK {
				status = "online"
				a.LastSeen = time.Now()
				a.LastError = ""
				var health map[string]any
				if err := json.NewDecoder(resp.Body).Decode(&health); err == nil {
					if version := strings.TrimSpace(fmt.Sprintf("%v", health["version"])); version != "" && version != "<nil>" {
						a.Version = version
					}
					if service := strings.TrimSpace(fmt.Sprintf("%v", health["service"])); service != "" && service != "<nil>" && a.Label == "" {
						a.Label = service
					}
					a.Iperf3Available = healthBool(health["iperf3_available"])
					a.Iperf3Version = healthString(health["iperf3_version"])
					a.Iperf3Path = healthString(health["iperf3_path"])
					a.Iperf3Source = healthString(health["iperf3_source"])
					a.Iperf3Error = healthString(health["iperf3_error"])
					a.PID = healthInt(health["pid"])
					a.OS = healthString(health["os"])
					a.Arch = healthString(health["arch"])
					a.CPUNum = healthInt(health["cpu_num"])
					a.Goroutines = healthInt(health["goroutines"])
					a.UptimeSec = int64(healthInt(health["uptime_sec"]))
					a.MemAllocMB = healthFloat(health["mem_alloc_mb"])
					a.MemSysMB = healthFloat(health["mem_sys_mb"])
					a.JobsTotal = healthInt(health["jobs_total"])
					a.JobsRunning = healthInt(health["jobs_running"])
					a.BusinessLoader = healthBool(health["business_loader"])
					a.BusinessLoaderPath = healthString(health["business_loader_path"])
					a.WGLoader = healthBool(health["wg_loader"])
					a.WGLoaderPath = healthString(health["wg_loader_path"])
					a.NamespaceMode = healthBool(health["namespace_mode"])
					a.IPCmdPath = healthString(health["ip_cmd_path"])
					a.IPCmdError = healthString(health["ip_cmd_error"])
					a.WGCmdPath = healthString(health["wg_cmd_path"])
					a.WGCmdError = healthString(health["wg_cmd_error"])
				}
			} else {
				a.LastError = fmt.Sprintf("health status %d", resp.StatusCode)
				log.Printf("[debug] agent %s (%s) returned status %d", id, u, resp.StatusCode)
			}
			resp.Body.Close()
		}
		a.Status = status
		s.upsert(a)
	}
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
	s.mu.Lock()
	if existing, ok := s.agents[a.ID]; ok && a.AuthToken == "" {
		a.AuthToken = existing.AuthToken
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

func (s *Server) loadStore() {
	data, err := os.ReadFile(s.storePath)
	if err != nil {
		return
	}
	s.mu.Lock()
	if err := json.Unmarshal(data, &s.agents); err == nil {
		for id, a := range s.agents {
			if id == "" || a.ID == "" {
				delete(s.agents, id)
			}
		}
		s.dedupeAgentsLocked()
	}
	s.mu.Unlock()
}

func (s *Server) readHistoryRecords() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.historyPath)
	if err != nil {
		return []map[string]any{}
	}
	var records []map[string]any
	if err := json.Unmarshal(b, &records); err != nil {
		return []map[string]any{}
	}
	return records
}

func (s *Server) writeHistoryRecords(records []map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.historyPath), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.historyPath, b, 0o644)
}

func (s *Server) saveStore() {
	s.mu.Lock()
	for id, a := range s.agents {
		if id == "" || a.ID == "" {
			delete(s.agents, id)
		}
	}
	s.dedupeAgentsLocked()
	data, _ := json.MarshalIndent(s.agents, "", "  ")
	s.mu.Unlock()
	_ = os.MkdirAll(path.Dir(s.storePath), 0o755)
	_ = os.WriteFile(s.storePath, data, 0o644)
}

func (s *Server) dedupeAgentsLocked() {
	byBaseURL := make(map[string]Agent, len(s.agents))
	for id, a := range s.agents {
		baseURL := strings.TrimRight(strings.TrimSpace(a.BaseURL), "/")
		if id == "" || a.ID == "" || baseURL == "" {
			delete(s.agents, id)
			continue
		}
		a.BaseURL = baseURL
		key := strings.ToLower(baseURL)
		current, exists := byBaseURL[key]
		if !exists || shouldReplaceAgent(current, a) {
			if a.AuthToken == "" {
				a.AuthToken = current.AuthToken
			}
			byBaseURL[key] = a
		}
	}
	next := make(map[string]Agent, len(byBaseURL))
	for _, a := range byBaseURL {
		next[a.ID] = a
	}
	s.agents = next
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

func applyCORS(w http.ResponseWriter) {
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

func decodeJSON(r *http.Request, v any) error {
	return json.NewDecoder(r.Body).Decode(v)
}
