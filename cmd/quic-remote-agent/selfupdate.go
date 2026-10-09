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
	managerURL := strings.TrimRight(strings.TrimSpace(firstNonEmptyString(req.ManagerURL, s.managerURL)), "/")
	if managerURL == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "manager_url is required; agent was not started with -manager-url"})
		return
	}
	if !strings.HasPrefix(managerURL, "http://") && !strings.HasPrefix(managerURL, "https://") {
		managerURL = "http://" + managerURL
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
	go agentupdate.RunSelfUpdateJob(job, s.workDir, managerURL)
	writeJSON(w, http.StatusOK, StartResponse{JobID: job.ID, Status: job.Status, Command: job.Command})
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
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(managerURL + "/api/bundle/info")
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": err.Error()})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": fmt.Sprintf("bundle info HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))})
		return
	}
	var info struct {
		BundleVersion  string         `json:"bundle_version"`
		BundleReady    bool           `json:"bundle_ready"`
		BundleManifest map[string]any `json:"bundle_manifest"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"reachable": false, "manager_url": managerURL, "error": "invalid bundle info: " + err.Error()})
		return
	}
	revision, _ := info.BundleManifest["bundle_revision"].(string)
	revision = strings.TrimSpace(revision)
	if !info.BundleReady || !agentupdate.ReleaseVersionAtLeast(info.BundleVersion, agentVersion) || revision == "" {
		writeJSON(w, http.StatusConflict, map[string]any{"reachable": false, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision, "error": "manager bundle is incomplete or older than this Agent release"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reachable": true, "manager_url": managerURL, "bundle_version": info.BundleVersion, "bundle_revision": revision})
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

func startManagerRegistrationLoop(managerURL, publicURL, listen, agentName string, authToken func() string, agentID string, allowedRoles []string, labels map[string]string, configPath string) {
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

	client := &http.Client{Timeout: 5 * time.Second}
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
