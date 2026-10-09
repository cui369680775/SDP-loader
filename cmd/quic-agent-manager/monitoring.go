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

	// categrafArchiveRoutePath is the Manager endpoint Agents pull the bundled
	// archive from (archive_path in the start command). The path is relative so
	// the Agent can resolve it against any of its configured manager.urls.
	categrafArchiveRoutePath = "/api/monitor/categraf/archive"

	// categrafArchiveShipTimeout bounds the asynchronous reverse-transport
	// start dispatch. The Agent downloads the ~55 MiB archive itself over its
	// own HTTP client, so the Manager must keep waiting long past the old 90s
	// inline window -- on a slow link the pull alone can take minutes -- while
	// the deploy HTTP response returns immediately.
	categrafArchiveShipTimeout = 15 * time.Minute

	// categrafArchiveInlineTimeout is the legacy inline-archive window, used
	// only when an older Agent answers 409 and the archive has to travel
	// inside the command body instead.
	categrafArchiveInlineTimeout = 90 * time.Second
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
		deployment, plan, deployErr := s.deployCategrafToAgent(req, strings.TrimSpace(targetID))
		if deployErr != nil {
			deployment.Status, deployment.Error = "failed", deployErr.Error()
		}
		s.mu.Lock()
		s.categrafDeployments[deployment.ID] = deployment
		s.mu.Unlock()
		deployments = append(deployments, deployment)
		// The reverse start runs asynchronously: its dispatch can span minutes
		// while the Agent pulls the archive, so the response above returns with
		// the record in "deploying" and the GUI polls status until finish.
		if deployErr == nil && plan != nil {
			go s.runCategrafStartPlan(plan)
		}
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
			if item.RemoteJobID == "" && !categrafDeploymentTerminal(item.Status) {
				// The asynchronous start dispatch has not reported a remote job
				// yet -- the first install is likely still downloading the
				// archive. Record the stop intent instead of asking the Agent
				// about a deployment id it has never heard of; finishCategrafStart
				// dispatches the real stop the moment the job exists, so a stop
				// requested mid-install cannot leak a running collector.
				item.Status, item.Error = "stopping", ""
				item.LogTail = ""
				s.mu.Lock()
				s.categrafDeployments[item.ID] = item
				s.mu.Unlock()
				results = append(results, item)
				continue
			}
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
			if item.RemoteJobID == "" || strings.EqualFold(item.Status, "stopping") {
				// The asynchronous start is still in flight (or a stop is queued
				// for after it), so the deployment id is not a remote job id:
				// asking the Agent about it would 404 and fabricate a terminal
				// state for a record that is still installing.
				results = append(results, item)
				continue
			}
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

// handleCategrafArchive serves the bundled Categraf archive to an Agent that
// is installing it (archive_path in the start command). Pulling beats pushing:
// the download runs on the Agent's own HTTP connection with its own timeout
// and retries, so a slow Manager->Agent link can no longer sit inside a
// reverse poll response and starve every other queued monitoring command.
func (s *Server) handleCategrafArchive(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.authorizeReverseAgent(r.Header.Get("X-Agent-ID"), r.Header.Get("X-Agent-Token")) {
		http.Error(w, "invalid Agent credential", http.StatusUnauthorized)
		return
	}
	archive, _, err := s.ensureBundledCategrafArchive(r.URL.Query().Get("arch"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	http.ServeFile(w, r, archive)
}

// categrafStartPlan carries everything the asynchronous reverse-transport
// start dispatch needs after deployCategrafToAgent has validated the request
// and fetched the configuration. The synchronous half (validation, archive
// verification, coordinator config fetch) still runs inside the deploy HTTP
// request; only the dispatch itself moves to a goroutine.
type categrafStartPlan struct {
	deploymentID string
	targetID     string
	req          categrafDeployRequest
	nodeID       string
	configTOML   string
	binaryPath   string
	archiveFile  string
	archiveSpec  categrafArchiveSpec
	downloadPath string
	hostsRun     bool
}

// marshalStartPayload builds the Agent start command. The pull mode (default)
// only references the archive by route, so the command body stays a few KiB;
// the inline mode is the legacy path for an older Agent that answered 409.
func (p *categrafStartPlan) marshalStartPayload(inlineArchive bool) ([]byte, error) {
	payload := map[string]any{
		"monitor_run_id": p.req.MonitorRunID,
		"node_id":        p.nodeID,
		"receiver_url":   p.req.ReceiverURL,
		"config_toml":    p.configTOML,
		"binary_path":    p.binaryPath,
		"install_dir":    p.req.InstallDir,
		"archive_sha256": p.archiveSpec.sha256,
		"hosts_run":      p.hostsRun,
	}
	if inlineArchive {
		archiveData, err := os.ReadFile(p.archiveFile)
		if err != nil {
			return nil, fmt.Errorf("read verified Categraf archive: %w", err)
		}
		if len(archiveData) > maxInlineCategrafArchiveBytes {
			return nil, fmt.Errorf("verified Categraf archive exceeds %d MiB", maxInlineCategrafArchiveBytes>>20)
		}
		payload["archive_base64"] = base64.StdEncoding.EncodeToString(archiveData)
	} else {
		payload["archive_path"] = p.downloadPath
	}
	return json.Marshal(payload)
}

// runCategrafStartPlan dispatches the reverse start command without blocking
// the deploy response. The Agent pulls the archive itself (archive_path), so
// this wait can span minutes on a slow link; the deployment record stays in
// "deploying" until the result arrives, and the GUI polls status meanwhile.
func (s *Server) runCategrafStartPlan(plan *categrafStartPlan) {
	s.mu.Lock()
	target, ok := s.agents[plan.targetID]
	s.mu.Unlock()
	if !ok {
		s.finishCategrafStart(plan, dispatchedAgentResponse{}, fmt.Errorf("target agent not found"), false)
		return
	}
	payload, err := plan.marshalStartPayload(false)
	if err != nil {
		s.finishCategrafStart(plan, dispatchedAgentResponse{}, err, false)
		return
	}
	response, dispatchErr := s.dispatchAgentRequest(target, http.MethodPost, "/api/monitor/categraf/start", map[string]string{"Content-Type": "application/json"}, payload, categrafArchiveShipTimeout)
	inlineFallback := false
	if dispatchErr == nil && response.StatusCode == http.StatusConflict {
		// An Agent that does not understand archive_path (older release) or has
		// no usable binary answers 409; re-send the archive the legacy way so a
		// first deployment on an old Agent still works. A pull failure answers
		// 502 instead and is reported as-is -- re-inlining the archive over a
		// link that is already too slow would only re-create the poll-channel
		// jam this design removed.
		inlineFallback = true
		payload, err = plan.marshalStartPayload(true)
		if err == nil {
			response, dispatchErr = s.dispatchAgentRequest(target, http.MethodPost, "/api/monitor/categraf/start", map[string]string{"Content-Type": "application/json"}, payload, categrafArchiveInlineTimeout)
		}
	}
	s.finishCategrafStart(plan, response, dispatchErr, inlineFallback)
}

// finishCategrafStart folds the start result into the deployment record. A
// stop that arrived while the archive was still downloading (record status
// "stopping") is honored immediately after the job id becomes known.
func (s *Server) finishCategrafStart(plan *categrafStartPlan, response dispatchedAgentResponse, dispatchErr error, inlineFallback bool) {
	s.mu.Lock()
	item, exists := s.categrafDeployments[plan.deploymentID]
	if !exists {
		s.mu.Unlock()
		return
	}
	priorStatus := item.Status
	succeeded := false
	switch {
	case dispatchErr != nil:
		item.Status, item.Error = "failed", dispatchErr.Error()
	case response.StatusCode < 200 || response.StatusCode >= 300:
		item.Status = "failed"
		item.Error = fmt.Sprintf("reverse Agent Categraf start HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(response.Body)))
	default:
		var started struct {
			ID        string `json:"id"`
			RemoteDir string `json:"remote_dir"`
			Status    string `json:"status"`
		}
		if err := json.Unmarshal(response.Body, &started); err != nil {
			item.Status, item.Error = "failed", fmt.Sprintf("invalid reverse Agent Categraf start response: %v", err)
		} else if strings.TrimSpace(started.ID) == "" {
			item.Status, item.Error = "failed", "reverse Agent Categraf start response did not include a job id"
		} else {
			item.RemoteDir = started.RemoteDir
			item.RemoteJobID = started.ID
			item.Status = firstNonEmpty(started.Status, "awaiting_samples")
			item.Error = ""
			succeeded = true
		}
	}
	if succeeded && inlineFallback {
		item.ArchiveShipped = true
	}
	s.categrafDeployments[item.ID] = item
	s.mu.Unlock()
	log.Printf("categraf deploy %s (target %s): start finished status=%s remote_job=%q error=%q", item.ID, item.TargetID, item.Status, item.RemoteJobID, item.Error)
	if succeeded && priorStatus == "stopping" {
		s.stopCategrafDeployments([]string{item.ID}, nil)
	}
}

func (s *Server) deployCategrafToAgent(req categrafDeployRequest, targetID string) (categrafDeployment, *categrafStartPlan, error) {
	s.mu.Lock()
	coordinator, coordinatorOK := s.agents[req.CoordinatorAgentID]
	target, targetOK := s.agents[targetID]
	s.mu.Unlock()
	nodeID := strings.TrimSpace(req.NodeIDs[targetID])
	if nodeID == "" {
		return categrafDeployment{TargetID: targetID, Status: "failed"}, nil, fmt.Errorf("node_ids[%s] is required", targetID)
	}
	item := categrafDeployment{ID: fmt.Sprintf("categraf-%d", time.Now().UnixNano()), MonitorRunID: req.MonitorRunID, CoordinatorID: req.CoordinatorAgentID, TargetID: targetID, NodeID: nodeID, CleanupOnStop: req.CleanupOnStop, StartedAt: time.Now(), Status: "deploying"}
	if !coordinatorOK {
		return item, nil, fmt.Errorf("coordinator agent not found")
	}
	if !targetOK {
		return item, nil, fmt.Errorf("target agent not found")
	}
	archive, spec, err := s.ensureBundledCategrafArchive(target.Arch)
	if err != nil {
		return item, nil, err
	}
	item.ArchiveName = spec.name
	item.ArchiveSHA256 = spec.sha256
	configToml, err := s.fetchCategrafConfig(coordinator, req.MonitorRunID, req.ReceiverURL, nodeID)
	if err != nil {
		return item, nil, err
	}
	if strings.EqualFold(target.Transport, "reverse") || strings.HasPrefix(strings.ToLower(target.BaseURL), "reverse://") {
		// Validation is done; hand the dispatch to runCategrafStartPlan. The
		// Agent pulls the archive from /api/monitor/categraf/archive itself, so
		// no base64-inflated ~55 MiB payload ever travels inside a single poll
		// response -- the slow-link path that used to monopolize the reverse
		// channel and time out every other monitoring command.
		item.ArchiveShipped = !targetHasCategrafRelease(target, spec)
		plan := &categrafStartPlan{
			deploymentID: item.ID,
			targetID:     targetID,
			req:          req,
			nodeID:       nodeID,
			configTOML:   configToml,
			binaryPath:   target.CategrafPath,
			archiveFile:  archive,
			archiveSpec:  spec,
			downloadPath: categrafArchiveRoutePath + "?arch=" + url.QueryEscape(normalizeCategrafArch(target.Arch)),
			// The run lives on the coordinator, so a collector deployed to any
			// other target must never be judged from that Agent's own run table
			// -- its absence there is by design, not a terminal run.
			hostsRun: strings.EqualFold(strings.TrimSpace(targetID), strings.TrimSpace(req.CoordinatorAgentID)),
		}
		return item, plan, nil
	}
	client, err := sshDialFromRequest(sshRequestFromAgent(target))
	if err != nil {
		return item, nil, fmt.Errorf("ssh connect failed: %w", err)
	}
	defer client.Close()
	base := strings.TrimSpace(req.InstallDir)
	if base == "" {
		base = defaultSSHInstallDir(target.SSHUser) + "/categraf-monitoring"
	}
	base, err = resolveSSHInstallDir(client, base)
	if err != nil {
		return item, nil, err
	}
	item.RemoteDir = strings.TrimRight(base, "/") + "/" + item.ID
	if _, err = runSSHCommand(client, fmt.Sprintf("mkdir -p %s", shellQuote(item.RemoteDir))); err != nil {
		return item, nil, err
	}
	if err = scpFileToRemote(client, archive, item.RemoteDir+"/categraf.tar.gz", 0o644); err != nil {
		return item, nil, err
	}
	if err = scpTextToRemote(client, configToml, item.RemoteDir+"/config.toml", 0o600); err != nil {
		return item, nil, err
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
		return item, nil, fmt.Errorf("Categraf start failed: %w; output=%s", err, strings.TrimSpace(out))
	}
	item.Status = "awaiting_samples"
	return item, nil, nil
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

// normalizeCategrafArch maps the architectures an Agent reports (uname-style,
// GOARCH-style or empty) onto the keys of categrafArchives.
func normalizeCategrafArch(agentArch string) string {
	normalizedArch := strings.ToLower(strings.TrimSpace(agentArch))
	switch normalizedArch {
	case "", "x86_64", "x64":
		return "amd64"
	case "aarch64":
		return "arm64"
	}
	return normalizedArch
}

func (s *Server) ensureBundledCategrafArchive(agentArch string) (string, categrafArchiveSpec, error) {
	normalizedArch := normalizeCategrafArch(agentArch)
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
