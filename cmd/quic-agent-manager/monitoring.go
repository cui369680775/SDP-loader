package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	categrafVersion = "v0.5.17"

	// categrafDeploymentSweepInterval is how often deployments are checked
	// against the monitoring run they were started for.
	categrafDeploymentSweepInterval = 30 * time.Second

	// maxInlineCategrafArchiveBytes limits the raw archive that may be inlined
	// into a reverse-transport JSON command. The bundled v0.5.17 archives are
	// ~55 MiB (amd64) and ~49 MiB (arm64); base64 inflates the payload by 4/3,
	// so this ceiling must stay in step with the Agent-side decode limit in
	// cmd/quic-remote-agent/monitoring.go.
	maxInlineCategrafArchiveBytes = 64 << 20
)

type categrafArchiveSpec struct {
	name   string
	sha256 string
}

var categrafArchives = map[string]categrafArchiveSpec{
	"amd64": {name: "categraf-v0.5.17-linux-amd64.tar.gz", sha256: "012513eacc702359ab51352c96e2280be87b1fabe97b9a8ddd30f8b97ce0af03"},
	"arm64": {name: "categraf-v0.5.17-linux-arm64.tar.gz", sha256: "3c89456043221020b99e418453e6a287e6e19d507cfa5d9fd84bd741cfb2a08e"},
}

type categrafDeployRequest struct {
	CoordinatorAgentID string            `json:"coordinator_agent_id"`
	MonitorRunID       string            `json:"monitor_run_id"`
	ReceiverURL        string            `json:"receiver_url"`
	TargetAgentIDs     []string          `json:"target_agent_ids"`
	NodeIDs            map[string]string `json:"node_ids"`
	InstallDir         string            `json:"install_dir"`
	CleanupOnStop      bool              `json:"cleanup_on_stop"`
}

type categrafDeployment struct {
	ID             string    `json:"id"`
	MonitorRunID   string    `json:"monitor_run_id"`
	CoordinatorID  string    `json:"coordinator_agent_id"`
	TargetID       string    `json:"target_agent_id"`
	NodeID         string    `json:"node_id"`
	RemoteDir      string    `json:"remote_dir"`
	RemoteJobID    string    `json:"remote_job_id,omitempty"`
	ArchiveName    string    `json:"archive_name,omitempty"`
	ArchiveSHA256  string    `json:"archive_sha256,omitempty"`
	ArchiveShipped bool      `json:"archive_shipped"`
	CleanupOnStop  bool      `json:"cleanup_on_stop"`
	StartedAt      time.Time `json:"started_at"`
	Status         string    `json:"status"`
	Error          string    `json:"error,omitempty"`
	LogTail        string    `json:"log_tail,omitempty"`
}

func (s *Server) handleCategrafDeploy(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req categrafDeployRequest
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if len(req.TargetAgentIDs) == 0 || strings.TrimSpace(req.CoordinatorAgentID) == "" || strings.TrimSpace(req.MonitorRunID) == "" || strings.TrimSpace(req.ReceiverURL) == "" {
		http.Error(w, "coordinator_agent_id, monitor_run_id, receiver_url and target_agent_ids are required", http.StatusBadRequest)
		return
	}
	deployments := make([]categrafDeployment, 0, len(req.TargetAgentIDs))
	for _, targetID := range req.TargetAgentIDs {
		deployment, deployErr := s.deployCategrafToAgent(req, strings.TrimSpace(targetID))
		if deployErr != nil {
			deployment.Status, deployment.Error = "failed", deployErr.Error()
		}
		s.mu.Lock()
		s.categrafDeployments[deployment.ID] = deployment
		s.mu.Unlock()
		deployments = append(deployments, deployment)
	}
	writeJSON(w, map[string]any{"version": categrafVersion, "offline_bundle": true, "deployments": deployments})
}

func (s *Server) handleCategrafStop(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		DeploymentIDs []string `json:"deployment_ids"`
		Cleanup       *bool    `json:"cleanup"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"deployments": s.stopCategrafDeployments(req.DeploymentIDs, req.Cleanup)})
}

func (s *Server) stopCategrafDeployments(deploymentIDs []string, cleanupOverride *bool) []categrafDeployment {
	results := make([]categrafDeployment, 0, len(deploymentIDs))
	for _, deploymentID := range deploymentIDs {
		s.mu.Lock()
		item, found := s.categrafDeployments[deploymentID]
		s.mu.Unlock()
		if !found {
			results = append(results, categrafDeployment{ID: deploymentID, Status: "failed", Error: "deployment not found"})
			continue
		}
		cleanup := item.CleanupOnStop
		if cleanupOverride != nil {
			cleanup = *cleanupOverride
		}
		s.mu.Lock()
		agent, ok := s.agents[item.TargetID]
		s.mu.Unlock()
		if !ok {
			item.Status, item.Error = "failed", "target agent not found"
			results = append(results, item)
			continue
		}
		if strings.EqualFold(agent.Transport, "reverse") || strings.HasPrefix(strings.ToLower(agent.BaseURL), "reverse://") {
			payload, _ := json.Marshal(map[string]any{"id": firstNonEmpty(item.RemoteJobID, item.ID), "cleanup": cleanup})
			response, dispatchErr := s.dispatchAgentRequest(agent, http.MethodPost, "/api/monitor/categraf/stop", map[string]string{"Content-Type": "application/json"}, payload, 15*time.Second)
			switch {
			case dispatchErr != nil:
				item.Status, item.Error = "failed", dispatchErr.Error()
			case response.StatusCode == http.StatusNotFound:
				// The Agent rebuilds unknown jobs from disk, so a 404 here means
				// the collector directory is already gone: nothing is left to
				// stop, and reporting it as a failure would warn about a
				// collector that is not running anywhere.
				item.Status, item.Error = "stopped", "Agent 上已无该采集任务（Agent 可能已重启或任务已回收），无需停止"
				item.LogTail = ""
			case response.StatusCode < 200 || response.StatusCode >= 300:
				item.Status, item.Error = "failed", fmt.Sprintf("reverse Agent Categraf stop HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(response.Body)))
			default:
				var stopped struct {
					Status  string `json:"status"`
					Error   string `json:"error"`
					LogTail string `json:"log_tail"`
				}
				if err := json.Unmarshal(response.Body, &stopped); err != nil {
					item.Status, item.Error = "failed", fmt.Sprintf("invalid reverse Agent Categraf stop response: %v", err)
				} else {
					item.Status = firstNonEmpty(stopped.Status, "stopped")
					item.Error, item.LogTail = stopped.Error, stopped.LogTail
				}
			}
			s.mu.Lock()
			s.categrafDeployments[item.ID] = item
			s.mu.Unlock()
			results = append(results, item)
			continue
		}
		client, err := sshDialFromRequest(sshRequestFromAgent(agent))
		if err == nil {
			// Wait for Categraf to exit after SIGTERM so its final writer batch is
			// sent before the coordinator archives the monitor run.
			cmd := fmt.Sprintf("if [ -f %s/pid ]; then kill $(cat %s/pid) 2>/dev/null || true; for i in $(seq 1 10); do if ! kill -0 $(cat %s/pid) 2>/dev/null; then break; fi; sleep 1; done; if kill -0 $(cat %s/pid) 2>/dev/null; then kill -9 $(cat %s/pid) 2>/dev/null || true; fi; fi", shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir))
			_, err = runSSHCommand(client, cmd)
			if err == nil && cleanup {
				_, err = runSSHCommand(client, fmt.Sprintf("rm -rf %s", shellQuote(item.RemoteDir)))
			}
			_ = client.Close()
		}
		if err != nil {
			item.Status, item.Error = "failed", err.Error()
		} else {
			item.Status, item.Error = "stopped", ""
		}
		s.mu.Lock()
		s.categrafDeployments[item.ID] = item
		s.mu.Unlock()
		results = append(results, item)
	}
	return results
}

func (s *Server) handleCategrafStopByRun(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		MonitorRunID string `json:"monitor_run_id"`
		Cleanup      *bool  `json:"cleanup"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	monitorRunID := strings.TrimSpace(req.MonitorRunID)
	if monitorRunID == "" {
		http.Error(w, "monitor_run_id is required", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	deploymentIDs := make([]string, 0)
	for id, item := range s.categrafDeployments {
		if item.MonitorRunID == monitorRunID {
			deploymentIDs = append(deploymentIDs, id)
		}
	}
	s.mu.Unlock()
	writeJSON(w, map[string]any{"deployments": s.stopCategrafDeployments(deploymentIDs, req.Cleanup)})
}

func (s *Server) handleCategrafStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	ids := r.URL.Query()["id"]
	if len(ids) == 0 {
		http.Error(w, "at least one deployment id is required", http.StatusBadRequest)
		return
	}
	results := make([]categrafDeployment, 0, len(ids))
	for _, id := range ids {
		s.mu.Lock()
		item, found := s.categrafDeployments[strings.TrimSpace(id)]
		s.mu.Unlock()
		if !found {
			results = append(results, categrafDeployment{ID: id, Status: "failed", Error: "deployment not found"})
			continue
		}
		s.mu.Lock()
		agent, agentOK := s.agents[item.TargetID]
		s.mu.Unlock()
		if !agentOK {
			item.Status, item.Error = "failed", "target agent not found"
			results = append(results, item)
			continue
		}
		remoteID := firstNonEmpty(item.RemoteJobID, item.ID)
		if strings.EqualFold(agent.Transport, "reverse") || strings.HasPrefix(strings.ToLower(agent.BaseURL), "reverse://") {
			response, err := s.dispatchAgentRequest(agent, http.MethodGet, "/api/monitor/categraf/status?id="+url.QueryEscape(remoteID), nil, nil, 10*time.Second)
			switch {
			case err != nil:
				// Indeterminate: the Agent could not be reached. Only the error
				// is recorded -- the deployment keeps its last known state, so a
				// reconnecting Agent (or a busy channel) does not freeze a
				// still-running collector as failed, which the GUI treats as
				// terminal and stops polling.
				item.Error = err.Error()
			case response.StatusCode == http.StatusNotFound:
				// The Agent rebuilds unknown jobs from disk, so a 404 here means
				// the collector directory is really gone: report a terminal
				// state with the reason instead of a failure that would keep
				// interrupting the GUI's resource refresh.
				item.Status = "stopped"
				item.Error = "Agent 上已无该采集任务（Agent 可能已重启或任务已回收），采集进程已退出"
				item.LogTail = ""
			case response.StatusCode < 200 || response.StatusCode >= 300:
				item.Status, item.Error = "failed", fmt.Sprintf("Agent Categraf status HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(response.Body)))
			default:
				var remote struct {
					Status  string `json:"status"`
					Error   string `json:"error"`
					LogTail string `json:"log_tail"`
				}
				if err := json.Unmarshal(response.Body, &remote); err != nil {
					item.Error = fmt.Sprintf("invalid Agent Categraf status response: %v", err)
				} else {
					item.Status, item.Error = firstNonEmpty(remote.Status, item.Status), remote.Error
					item.LogTail = remote.LogTail
				}
			}
		} else {
			client, err := sshDialFromRequest(sshRequestFromAgent(agent))
			if err != nil {
				item.Error = fmt.Sprintf("ssh connect failed: %v", err)
			} else {
				out, commandErr := runSSHCommand(client, fmt.Sprintf("if [ -f %s/pid ] && kill -0 $(cat %s/pid) 2>/dev/null; then echo running; else echo stopped; fi; tail -n 80 %s/categraf.log 2>/dev/null || true", shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir)))
				_ = client.Close()
				lines := strings.SplitN(strings.TrimSpace(out), "\n", 2)
				switch {
				case commandErr != nil:
					item.Error = fmt.Sprintf("Categraf status probe failed: %v", commandErr)
				case len(lines) == 0 || (lines[0] != "running" && lines[0] != "stopped"):
					item.Error = "Categraf status probe returned no process state"
				default:
					item.Status = strings.TrimSpace(lines[0])
					if len(lines) > 1 {
						item.LogTail = strings.TrimSpace(lines[1])
					}
					if item.Status == "stopped" {
						item.Error = "Categraf 进程已退出"
					} else {
						item.Error = ""
					}
				}
			}
		}
		s.mu.Lock()
		s.categrafDeployments[item.ID] = item
		s.mu.Unlock()
		results = append(results, item)
	}
	writeJSON(w, map[string]any{"deployments": results})
}

func (s *Server) deployCategrafToAgent(req categrafDeployRequest, targetID string) (categrafDeployment, error) {
	s.mu.Lock()
	coordinator, coordinatorOK := s.agents[req.CoordinatorAgentID]
	target, targetOK := s.agents[targetID]
	s.mu.Unlock()
	nodeID := strings.TrimSpace(req.NodeIDs[targetID])
	if nodeID == "" {
		return categrafDeployment{TargetID: targetID, Status: "failed"}, fmt.Errorf("node_ids[%s] is required", targetID)
	}
	item := categrafDeployment{ID: fmt.Sprintf("categraf-%d", time.Now().UnixNano()), MonitorRunID: req.MonitorRunID, CoordinatorID: req.CoordinatorAgentID, TargetID: targetID, NodeID: nodeID, CleanupOnStop: req.CleanupOnStop, StartedAt: time.Now(), Status: "deploying"}
	if !coordinatorOK {
		return item, fmt.Errorf("coordinator agent not found")
	}
	if !targetOK {
		return item, fmt.Errorf("target agent not found")
	}
	archive, spec, err := s.ensureBundledCategrafArchive(target.Arch)
	if err != nil {
		return item, err
	}
	item.ArchiveName = spec.name
	item.ArchiveSHA256 = spec.sha256
	configToml, err := s.fetchCategrafConfig(coordinator, req.MonitorRunID, req.ReceiverURL, nodeID)
	if err != nil {
		return item, err
	}
	if strings.EqualFold(target.Transport, "reverse") || strings.HasPrefix(strings.ToLower(target.BaseURL), "reverse://") {
		// Ship the archive only when the target does not already run this exact
		// release. Skipping it avoids base64-inflating ~55 MiB into a single JSON
		// command on every deployment, which is both the slow path and the one
		// that trips the inline size ceiling.
		encodedArchive, archiveSHA := "", ""
		if !targetHasCategrafRelease(target, spec) {
			archiveData, readErr := os.ReadFile(archive)
			if readErr != nil {
				return item, fmt.Errorf("read verified Categraf archive: %w", readErr)
			}
			if len(archiveData) > maxInlineCategrafArchiveBytes {
				return item, fmt.Errorf("verified Categraf archive exceeds %d MiB", maxInlineCategrafArchiveBytes>>20)
			}
			archiveDigest := sha256.Sum256(archiveData)
			encodedArchive = base64.StdEncoding.EncodeToString(archiveData)
			archiveSHA = hex.EncodeToString(archiveDigest[:])
			item.ArchiveShipped = true
		}
		startPayload, marshalErr := json.Marshal(map[string]any{
			"monitor_run_id": req.MonitorRunID,
			"node_id":        nodeID,
			"receiver_url":   req.ReceiverURL,
			"config_toml":    configToml,
			"binary_path":    target.CategrafPath,
			"install_dir":    req.InstallDir,
			"archive_base64": encodedArchive,
			"archive_sha256": archiveSHA,
			// The run lives on the coordinator, so a collector deployed to any
			// other target must never be judged from that Agent's own run table
			// -- its absence there is by design, not a terminal run.
			"hosts_run": strings.EqualFold(strings.TrimSpace(targetID), strings.TrimSpace(req.CoordinatorAgentID)),
		})
		if marshalErr != nil {
			return item, fmt.Errorf("encode Categraf deployment request: %w", marshalErr)
		}
		response, dispatchErr := s.dispatchAgentRequest(target, http.MethodPost, "/api/monitor/categraf/start", map[string]string{"Content-Type": "application/json"}, startPayload, 90*time.Second)
		if dispatchErr != nil {
			return item, dispatchErr
		}
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			return item, fmt.Errorf("reverse Agent Categraf start HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(response.Body)))
		}
		var started struct {
			ID        string `json:"id"`
			RemoteDir string `json:"remote_dir"`
			Status    string `json:"status"`
		}
		if err := json.Unmarshal(response.Body, &started); err != nil {
			return item, err
		}
		item.RemoteDir = started.RemoteDir
		item.RemoteJobID = started.ID
		item.Status = firstNonEmpty(started.Status, "awaiting_samples")
		return item, nil
	}
	client, err := sshDialFromRequest(sshRequestFromAgent(target))
	if err != nil {
		return item, fmt.Errorf("ssh connect failed: %w", err)
	}
	defer client.Close()
	base := strings.TrimSpace(req.InstallDir)
	if base == "" {
		base = defaultSSHInstallDir(target.SSHUser) + "/categraf-monitoring"
	}
	base, err = resolveSSHInstallDir(client, base)
	if err != nil {
		return item, err
	}
	item.RemoteDir = strings.TrimRight(base, "/") + "/" + item.ID
	if _, err = runSSHCommand(client, fmt.Sprintf("mkdir -p %s", shellQuote(item.RemoteDir))); err != nil {
		return item, err
	}
	if err = scpFileToRemote(client, archive, item.RemoteDir+"/categraf.tar.gz", 0o644); err != nil {
		return item, err
	}
	if err = scpTextToRemote(client, configToml, item.RemoteDir+"/config.toml", 0o600); err != nil {
		return item, err
	}
	cmd := fmt.Sprintf(`set -e
top=$(tar -tzf %s | head -n 1 | cut -d/ -f1)
tar -xzf %s -C %s
app=%s/$top
test -x "$app/categraf"
cp %s "$app/conf/config.toml"
nohup "$app/categraf" -configs "$app/conf" > %s/categraf.log 2>&1 &
echo $! > %s/pid
sleep 1
kill -0 $(cat %s/pid)
`, shellQuote(item.RemoteDir+"/categraf.tar.gz"), shellQuote(item.RemoteDir+"/categraf.tar.gz"), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir+"/config.toml"), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir), shellQuote(item.RemoteDir))
	if out, err := runSSHCommand(client, cmd); err != nil {
		return item, fmt.Errorf("Categraf start failed: %w; output=%s", err, strings.TrimSpace(out))
	}
	item.Status = "awaiting_samples"
	return item, nil
}

// targetHasCategrafRelease reports whether the target Agent already has the
// bundled release installed, so the archive can be left out of the deployment
// command. The Agent reports the first 12 hex chars of the installed archive's
// SHA-256 as categraf_fingerprint; an empty fingerprint means "unknown", which
// is treated as "not installed" so deployment stays correct on older Agents
// that do not report the field yet.
func targetHasCategrafRelease(target Agent, spec categrafArchiveSpec) bool {
	fingerprint := strings.ToLower(strings.TrimSpace(target.CategrafFingerprint))
	if fingerprint == "" {
		return false
	}
	expected := strings.ToLower(spec.sha256)
	if len(expected) < len(fingerprint) {
		return false
	}
	return strings.HasPrefix(expected, fingerprint)
}

func (s *Server) ensureBundledCategrafArchive(agentArch string) (string, categrafArchiveSpec, error) {
	normalizedArch := strings.ToLower(strings.TrimSpace(agentArch))
	if normalizedArch == "" || normalizedArch == "x86_64" || normalizedArch == "x64" {
		normalizedArch = "amd64"
	}
	if normalizedArch == "aarch64" {
		normalizedArch = "arm64"
	}
	spec, supported := categrafArchives[normalizedArch]
	if !supported {
		return "", categrafArchiveSpec{}, fmt.Errorf("unsupported Agent architecture %q; bundled Categraf supports amd64 and arm64", agentArch)
	}
	archive, ok := s.findBundleFile("assets/" + spec.name)
	if !ok {
		return "", categrafArchiveSpec{}, fmt.Errorf("missing assets/%s under %s; rebuild from the offline asset tools/categraf/linux-%s/%s", spec.name, s.bundleDir, normalizedArch, spec.name)
	}
	actual, err := fileSHA256(archive)
	if err != nil {
		return "", categrafArchiveSpec{}, err
	}
	if !strings.EqualFold(actual, spec.sha256) {
		return "", categrafArchiveSpec{}, fmt.Errorf("SHA-256 mismatch for %s: got %s, expected %s", archive, actual, spec.sha256)
	}
	return archive, spec, nil
}

func fileSHA256(name string) (string, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func sshRequestFromAgent(agent Agent) sshAgentRequest {
	return sshAgentRequest{Host: agent.SSHHost, Port: agent.SSHPort, User: agent.SSHUser, Password: agent.SSHPassword, PrivateKey: agent.SSHPrivateKey, InstallDir: agent.SSHInstallDir}
}

func (s *Server) fetchCategrafConfig(agent Agent, runID, receiverURL, nodeID string) (string, error) {
	body, _ := json.Marshal(map[string]string{"receiver_url": receiverURL, "node_id": nodeID})
	response, err := s.dispatchAgentRequest(agent, http.MethodPost, "/api/monitor/runs/"+url.PathEscape(runID)+"/categraf-config", map[string]string{"Content-Type": "application/json"}, body, 15*time.Second)
	if err != nil {
		return "", err
	}
	data := response.Body
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("coordinator rejected Categraf deployment config: %s", strings.TrimSpace(string(data)))
	}
	var result struct {
		Config string `json:"config_toml"`
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return "", err
	}
	if result.Config == "" {
		return "", fmt.Errorf("coordinator returned an empty deployment configuration")
	}
	return result.Config, nil
}

func scpTextToRemote(client *ssh.Client, value, remotePath string, mode os.FileMode) error {
	file, err := os.CreateTemp("", "quic-monitor-config-*.toml")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if _, err = file.WriteString(value); err == nil {
		err = file.Close()
	} else {
		_ = file.Close()
	}
	if err != nil {
		return err
	}
	return scpFileToRemote(client, name, remotePath, mode)
}

// startCategrafDeploymentSweeper stops collectors whose monitoring run is over
// even though nobody called stop-by-run: the GUI closed, an API-only stop ran,
// or the Agent hosting the run restarted and dropped it from memory. The Agent
// only sweeps runs it hosts itself, so collectors deployed to other targets
// are covered here -- the coordinator's run table is authoritative for them.
// The loop blocks, so it is started as its own goroutine (see main).
func (s *Server) startCategrafDeploymentSweeper() {
	ticker := time.NewTicker(categrafDeploymentSweepInterval)
	defer ticker.Stop()
	for range ticker.C {
		s.sweepCategrafDeployments()
	}
}

func (s *Server) sweepCategrafDeployments() {
	type runGroup struct {
		coordinatorID string
		ids           []string
	}
	groups := map[string]*runGroup{}
	s.mu.Lock()
	for _, item := range s.categrafDeployments {
		if categrafDeploymentTerminal(item.Status) {
			continue
		}
		runID := strings.TrimSpace(item.MonitorRunID)
		coordinatorID := strings.TrimSpace(item.CoordinatorID)
		if runID == "" || coordinatorID == "" {
			continue
		}
		group := groups[runID]
		if group == nil {
			group = &runGroup{coordinatorID: coordinatorID}
			groups[runID] = group
		}
		group.ids = append(group.ids, item.ID)
	}
	s.mu.Unlock()
	if len(groups) == 0 {
		return
	}
	for runID, group := range groups {
		s.mu.Lock()
		coordinator, known := s.agents[group.coordinatorID]
		s.mu.Unlock()
		if !known {
			continue
		}
		state, found, err := s.monitoringRunState(coordinator, runID)
		if err != nil {
			// The coordinator did not answer, so nothing about the run can be
			// concluded; keep the collectors and try again next tick.
			continue
		}
		if found && !categrafMonitoringRunTerminal(state) {
			continue
		}
		label := "gone"
		if found {
			label = state
		}
		log.Printf("categraf sweeper: monitoring run %s on Agent %s is %s; stopping %d collector deployment(s)", runID, group.coordinatorID, label, len(group.ids))
		s.stopCategrafDeployments(group.ids, nil)
	}
}

// monitoringRunState reads the run table of the Agent that hosts it. A run the
// Agent no longer lists is reported as not found, which covers both a pruned
// run and an Agent that restarted without it.
func (s *Server) monitoringRunState(agent Agent, runID string) (state string, found bool, err error) {
	response, err := s.dispatchAgentRequest(agent, http.MethodGet, "/api/monitor/runs", nil, nil, 10*time.Second)
	if err != nil {
		return "", false, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", false, fmt.Errorf("Agent monitoring runs list HTTP %d", response.StatusCode)
	}
	var payload struct {
		Runs []struct {
			MonitorRunID string `json:"monitor_run_id"`
			State        string `json:"state"`
		} `json:"runs"`
	}
	if err := json.Unmarshal(response.Body, &payload); err != nil {
		return "", false, fmt.Errorf("invalid Agent monitoring runs list: %w", err)
	}
	for _, run := range payload.Runs {
		if run.MonitorRunID == runID {
			return run.State, true, nil
		}
	}
	return "", false, nil
}

// categrafMonitoringRunTerminal mirrors isMonitoringTerminal on the Agent side.
func categrafMonitoringRunTerminal(state string) bool {
	switch strings.TrimSpace(state) {
	case "completed", "partial", "failed":
		return true
	default:
		return false
	}
}

func categrafDeploymentTerminal(status string) bool {
	switch strings.TrimSpace(status) {
	case "stopped", "failed":
		return true
	default:
		return false
	}
}
