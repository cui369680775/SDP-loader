package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"time"
)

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
	if req.GlobalRPS < 0 {
		return errors.New("global_rps must be >= 0")
	}
	if req.LoginRPS < 0 {
		return errors.New("login_rps must be >= 0")
	}
	if req.LogoutRPS < 0 {
		return errors.New("logout_rps must be >= 0")
	}
	if req.RefreshRPS < 0 {
		return errors.New("refresh_rps must be >= 0")
	}
	if req.TransientRetryAttempts < 0 {
		return errors.New("transient_retry_attempts must be >= 0")
	}
	req.TransientRetryBackoff = strings.TrimSpace(req.TransientRetryBackoff)
	if req.TransientRetryBackoff != "" {
		if _, err := time.ParseDuration(req.TransientRetryBackoff); err != nil {
			return fmt.Errorf("transient_retry_backoff invalid: %w", err)
		}
	}
	if req.ClientGuardMaxHeapMB < 0 {
		return errors.New("client_guard_max_heap_mb must be >= 0")
	}
	if req.ClientGuardMaxGoroutines < 0 {
		return errors.New("client_guard_max_goroutines must be >= 0")
	}
	if req.IdentityCloneLimit < 0 {
		return errors.New("identity_clone_limit must be >= 0")
	}
	if req.IdentityCloneLimit == 0 {
		req.IdentityCloneLimit = 1
	}
	return nil
}

func validateTunnelStart(req *jobrunner.TunnelStartRequest) error {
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
	return validateBusinessRuntimeFields(req)
}

func validateWireGuardClientsBusinessStart(req *BusinessStartRequest) error {
	return validateBusinessRuntimeFields(req)
}

func validateBusinessRuntimeFields(req *BusinessStartRequest) error {
	req.RunMode = strings.ToLower(strings.TrimSpace(req.RunMode))
	if req.RunMode != "" && req.RunMode != "validation" && req.RunMode != "load" {
		return errors.New("run_mode must be validation or load")
	}
	req.ConnectionMode = strings.ToLower(strings.TrimSpace(req.ConnectionMode))
	if req.ConnectionMode == "" {
		req.ConnectionMode = "request"
	}
	if req.ConnectionMode != "request" && req.ConnectionMode != "hold_open" {
		return errors.New("connection_mode must be request or hold_open")
	}
	req.Duration = normalizeDurationText(req.Duration, "60s")
	if _, err := time.ParseDuration(req.Duration); err != nil {
		return fmt.Errorf("duration invalid: %w", err)
	}
	if req.Concurrency <= 0 {
		return errors.New("concurrency must be > 0")
	}
	req.Timeout = normalizeDurationText(req.Timeout, "10s")
	if _, err := time.ParseDuration(req.Timeout); err != nil {
		return fmt.Errorf("timeout invalid: %w", err)
	}
	if req.RPS < 0 {
		return errors.New("rps must be >= 0")
	}
	if req.FailureSampleLimit <= 0 {
		req.FailureSampleLimit = 50
	}
	if req.PullIntervalSec <= 0 && req.RunMode != "load" {
		req.PullIntervalSec = 5
	}
	if strings.TrimSpace(req.ScenarioContent) == "" && strings.TrimSpace(req.ScenarioPath) == "" {
		return errors.New("scenario_content or scenario_path is required")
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
