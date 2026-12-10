package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"quic-loader/internal/agentconfig"
	"quic-loader/internal/agentupdate"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strings"
	"time"
)

func (s *Server) handleSelfUpdate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	_ = decodeJSON(r.Body, &req)
	managerURL, err := s.resolveReachableManagerURL(normalizeManagerBaseURL(firstNonEmptyString(req.ManagerURL, s.managerURL)))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	jobID := "self-update-" + time.Now().Format("20060102-150405") + fmt.Sprintf("-%d", time.Now().UnixNano()%100000)
	job := &jobrunner.Job{
		ID:        jobID,
		Status:    "running",
		ExitCode:  -1,
		StartedAt: time.Now(),
		Command:   "self-update via " + managerURL,
		Kind:      "self_update",
		LogMode:   "debug",
		LogLines:  []string{fmt.Sprintf("self update job started: %s", jobID)},
	}
	s.mu.Lock()
	s.jobs[jobID] = job
	// The job owns the id now, so any in-flight start reservation is done.
	delete(s.startReservations, jobID)
	s.order = append(s.order, jobID)
	s.mu.Unlock()
	go agentupdate.RunSelfUpdateJob(job, s.workDir, s.selfUpdateInstall(managerURL))
	writeJSON(w, http.StatusOK, StartResponse{JobID: job.ID, Status: job.Status, Command: job.Command})
}

// selfUpdateInstall describes this node's installation so the detached
// re-install lands on the same layout instead of the root defaults. Every value
// is read from the running Agent and nothing new is persisted, so nodes
// installed by earlier builds are covered without a migration step.
func (s *Server) selfUpdateInstall(managerURL string) agentupdate.SelfUpdateInstall {
	return agentupdate.SelfUpdateInstall{
		ManagerURL:  managerURL,
		Transport:   s.transport,
		DisplayName: s.displayName,
		ConfigPath:  s.configPath,
		InstallDir:  runningAgentDir(),
		Listen:      s.listen,
		UserMode:    !agentupdate.RunningUnderSystemd(),
		InsecureTLS: s.managerInsecureSkipVerify,
	}
}

// runningAgentDir is the directory holding the running binary, which is exactly
// the install dir install-agent.sh used: it installs every binary next to the
// one already running. Named to stay clear of agentInstallDir in uninstall.go,
// which is a different thing entirely (it tests whether a directory looks like
// an install dir).
func runningAgentDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

func (s *Server) handleSelfUpdatePreflight(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ManagerURL string `json:"manager_url"`
	}
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	candidates := managerURLCandidates(managerURL, s.managerURLs)
	var failureStatus int
	var failure map[string]any
	for _, base := range candidates {
		status, payload, unreachable := probeBundleReachability(base, s.managerInsecureSkipVerify)
		if !unreachable {
			writeJSON(w, status, payload)
			return
		}
		failureStatus, failure = status, payload
	}
	failure["tried_urls"] = strings.Join(candidates, ", ")
	writeJSON(w, failureStatus, failure)
}

// normalizeManagerBaseURL trims trailing slashes and adds a scheme so the same
// base can be compared for deduplication.
func normalizeManagerBaseURL(raw string) string {
	base := strings.TrimRight(strings.TrimSpace(raw), "/")
	if base == "" {
		return ""
	}
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "http://" + base
	}
	return base
}

// managerURLCandidates lists the preferred Manager URL first, then the Agent's
// own configured manager URLs, deduplicated. The Manager advertises the URL it
// believes Agents should use (its LAN address, or -public-url), but a site that
// reaches the Manager only through a public relay fails on that advertised
// address while its own configured URLs keep working — the reverse poll proves
// they work every few seconds.
func managerURLCandidates(preferred string, fallbacks []string) []string {
	seen := make(map[string]struct{}, 1+len(fallbacks))
	candidates := make([]string, 0, 1+len(fallbacks))
	for _, raw := range append([]string{preferred}, fallbacks...) {
		base := normalizeManagerBaseURL(raw)
		if base == "" {
			continue
		}
		if _, ok := seen[base]; ok {
			continue
		}
		seen[base] = struct{}{}
		candidates = append(candidates, base)
	}
	return candidates
}

// probeBundleReachability checks one Manager base URL. Only a transport error
// (connection refused, reset, timeout — no HTTP response at all) reports
// unreachable=true, which is the signal to fall back to the next candidate; a
// server that answered is authoritative for this Agent, whatever its status.
func probeBundleReachability(baseURL string, insecureSkipVerify bool) (int, map[string]any, bool) {
	client := newManagerHTTPClient(8*time.Second, insecureSkipVerify)
	resp, err := client.Get(baseURL + "/api/bundle/info")
	if err != nil {
		return http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": baseURL, "error": err.Error()}, true
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": baseURL, "error": fmt.Sprintf("bundle info HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))}, false
	}
	var info struct {
		BundleVersion  string         `json:"bundle_version"`
		BundleReady    bool           `json:"bundle_ready"`
		BundleManifest map[string]any `json:"bundle_manifest"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		return http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": baseURL, "error": "invalid bundle info: " + err.Error()}, false
	}
	revision, _ := info.BundleManifest["bundle_revision"].(string)
	revision = strings.TrimSpace(revision)
	if !info.BundleReady || !agentupdate.ReleaseVersionAtLeast(info.BundleVersion, agentVersion) || revision == "" {
		return http.StatusConflict, map[string]any{"reachable": false, "manager_url": baseURL, "bundle_version": info.BundleVersion, "bundle_revision": revision, "error": "manager bundle is incomplete or older than this Agent release"}, false
	}
	return http.StatusOK, map[string]any{"reachable": true, "manager_url": baseURL, "bundle_version": info.BundleVersion, "bundle_revision": revision}, false
}

// resolveReachableManagerURL picks the first candidate Manager URL that
// answers at HTTP level. The self-update download fetches install.sh directly
// from that URL, so it must be a URL this Agent's site can actually reach —
// the advertised address alone is not enough on relayed sites.
func (s *Server) resolveReachableManagerURL(preferred string) (string, error) {
	candidates := managerURLCandidates(preferred, s.managerURLs)
	if len(candidates) == 0 {
		return "", fmt.Errorf("manager_url is required; agent was not started with -manager-url")
	}
	var lastError any
	for _, base := range candidates {
		_, payload, unreachable := probeBundleReachability(base, s.managerInsecureSkipVerify)
		if !unreachable {
			return base, nil
		}
		lastError = payload["error"]
	}
	return "", fmt.Errorf("agent cannot reach manager from any configured URL (tried %s): %v", strings.Join(candidates, ", "), lastError)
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

func startManagerRegistrationLoop(managerURL, publicURL, listen, agentName string, authToken func() string, agentID string, allowedRoles []string, labels map[string]string, configPath string, insecureSkipVerify bool) {
	managerURL = strings.TrimRight(strings.TrimSpace(managerURL), "/")
	if managerURL == "" {
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
	}
	baseURL, host, port := agentupdate.AgentPublicEndpoint(publicURL, listen)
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

	client := newManagerHTTPClient(5*time.Second, insecureSkipVerify)
	registerURL := managerURL + "/api/agent/register"
	refreshURL := managerURL + "/api/agent/refresh"
	payload := map[string]any{
		"id":            firstNonEmptyString(strings.TrimSpace(agentID), fmt.Sprintf("%s:%d", host, port)),
		"name":          agentName,
		"display_name":  agentName,
		"host":          host,
		"agent_port":    port,
		"base_url":      baseURL,
		"version":       agentVersion,
		"transport":     agentconfig.TransportDirect,
		"allowed_roles": append([]string(nil), allowedRoles...),
		"labels":        cloneStringMap(labels),
	}
	attempt := 0
	for {
		attempt++
		if token := strings.TrimSpace(authToken()); token != "" {
			payload["auth_token"] = token
		} else {
			delete(payload, "auth_token")
		}
		resp, err := agentupdate.PostRegistration(client, registerURL, payload)
		if err != nil {
			log.Printf("agent self registration failed attempt=%d manager=%s error=%v", attempt, managerURL, err)
		} else {
			if data, ok := resp["license_dat"].(string); ok && data != "" {
				persistManagerLicenseBase64(data, configPath)
			}
			log.Printf("agent self registered to manager=%s base_url=%s", managerURL, baseURL)
			// The body must be closed, otherwise this loop leaks a connection
			// and its read loop every cycle for the life of the process.
			if resp, refreshErr := client.Get(refreshURL); refreshErr == nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
				_ = resp.Body.Close()
			}
			// A successful registration resets the backoff, so a Manager
			// restart is picked up at the fast cadence again.
			attempt = 0
			time.Sleep(15 * time.Second)
			continue
		}
		if attempt < 12 {
			time.Sleep(5 * time.Second)
		} else {
			time.Sleep(1 * time.Minute)
		}
	}
}
