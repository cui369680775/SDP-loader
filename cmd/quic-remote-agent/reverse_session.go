package main

import (
	"bytes"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime/debug"
	"strings"
	"time"
	"unicode/utf8"

	"quic-loader/internal/agentgateway"
	"quic-loader/internal/agentupdate"
	"quic-loader/internal/license"
)

const reverseMaxResponseBytes = 32 * 1024 * 1024

const reverseSnapshotRefreshInterval = 5 * time.Second

const reverseSnapshotPrewarmTimeout = 2 * time.Second

const (
	reverseResultUploadAttempts = 5
	reverseResultRetryDelay     = 100 * time.Millisecond
	reverseIdempotencyLimit     = 1024
	reverseIdempotencyTTL       = 10 * time.Minute
)

type reverseCommandExecution struct {
	done        chan struct{}
	result      agentgateway.CommandResult
	completedAt time.Time
}

// startReverseSession supervises the poll loop. The loop itself is the Agent's
// only control-plane lifeline: if it ever panics, the process stays up and the
// local API keeps answering, so the Manager sees a healthy Agent that never
// polls again and marks it offline forever (2026-10-22, 10.19.240.29).
// Restarting the loop keeps that failure self-healing instead of requiring a
// manual service restart.
func (s *Server) startReverseSession(insecureSkipVerify bool) {
	for {
		if !s.runReverseSessionOnce(insecureSkipVerify) {
			return
		}
		time.Sleep(3 * time.Second)
	}
}

// runReverseSessionOnce runs one poll loop and reports whether it must be
// restarted after a panic.
func (s *Server) runReverseSessionOnce(insecureSkipVerify bool) (restart bool) {
	return s.runReverseSessionOnceWith(func() { s.reverseSessionLoop(insecureSkipVerify) })
}

// runReverseSessionOnceWith is the testable core: a panic in body means the
// loop died, so the caller must rebuild it rather than leave the Agent
// registered-but-silent.
func (s *Server) runReverseSessionOnceWith(body func()) (restart bool) {
	defer func() {
		if recovered := recover(); recovered != nil {
			log.Printf("[error] reverse Agent session panic: %v\n%s", recovered, debug.Stack())
			restart = true
		}
	}()
	body()
	return false
}

func (s *Server) reverseSessionLoop(insecureSkipVerify bool) {
	if len(s.managerURLs) == 0 {
		log.Printf("reverse Agent session disabled: manager.urls is empty")
		return
	}
	// Wait briefly for the first async health snapshot so the initial poll is a
	// full registration payload. registrationSnapshot itself never blocks on
	// the health handler (see TestRegistrationSnapshotDoesNotBlockOnHealthHandler);
	// this only runs once before the reverse loop starts.
	s.prewarmReverseSnapshot(reverseSnapshotPrewarmTimeout)
	transport := &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: insecureSkipVerify}} //nolint:gosec // Explicit per-Agent configuration for test environments.
	client := &http.Client{Timeout: 40 * time.Second, Transport: transport}
	managerIndex := 0
	sessionID := ""
	ackCommandID := ""
	consecutiveFailures := 0
	for {
		managerURL := strings.TrimRight(s.managerURLs[managerIndex%len(s.managerURLs)], "/")
		poll := agentgateway.PollRequest{
			ProtocolVersion:  agentgateway.ProtocolVersionV1,
			AgentID:          s.agentID,
			SessionID:        sessionID,
			AckCommandID:     ackCommandID,
			SupportsTextBody: true,
			AuthToken:        s.currentAuthToken(),
			Agent:            s.registrationSnapshot(),
		}
		var response agentgateway.PollResponse
		if err := postReverseJSON(client, managerURL+"/api/agent/session/poll", poll, &response); err != nil {
			consecutiveFailures++
			if consecutiveFailures == 1 || consecutiveFailures%6 == 0 {
				log.Printf("reverse Agent poll failed manager=%s failures=%d error=%v", managerURL, consecutiveFailures, err)
			}
			if consecutiveFailures%3 == 0 && len(s.managerURLs) > 1 {
				managerIndex = (managerIndex + 1) % len(s.managerURLs)
				sessionID = ""
			}
			time.Sleep(reverseBackoff(consecutiveFailures))
			continue
		}
		if response.ProtocolVersion != agentgateway.ProtocolVersionV1 {
			log.Printf("reverse Agent poll rejected unsupported protocol=%q", response.ProtocolVersion)
			time.Sleep(5 * time.Second)
			continue
		}
		if sessionID != response.SessionID {
			log.Printf("reverse Agent connected manager=%s session=%s", managerURL, response.SessionID)
		}
		sessionID = response.SessionID
		ackCommandID = ""
		consecutiveFailures = 0
		if response.IssuedAuthToken != "" {
			s.updateAuthToken(response.IssuedAuthToken)
			s.requestAuthTokenPersistence(response.IssuedAuthToken)
		}
		if response.LicenseDat != "" {
			s.persistManagerLicense(response.LicenseDat)
		}
		if response.Command == nil {
			if response.PollAfterMS > 0 {
				time.Sleep(time.Duration(response.PollAfterMS) * time.Millisecond)
			}
			continue
		}
		// Execute commands asynchronously so a long-running workload or monitoring
		// request cannot stop the session heartbeat/poll loop. The Manager keeps
		// command results correlated by command ID.
		command := *response.Command
		ackCommandID = command.ID
		supportsTextBody := response.SupportsTextBody
		go func(sessionID, managerURL string, command agentgateway.Command, supportsTextBody bool) {
			result := s.executeReverseCommand(sessionID, command)
			if err := uploadReverseResult(client, managerURL+"/api/agent/session/result", result, supportsTextBody); err != nil {
				log.Printf("reverse Agent result upload failed command=%s error=%v", command.ID, err)
			}
		}(sessionID, managerURL, command, supportsTextBody)
	}
}

func uploadReverseResult(client *http.Client, endpoint string, result agentgateway.CommandResult, supportsTextBody bool) error {
	wireResult := result
	if supportsTextBody && wireResult.BodyText == "" && utf8.Valid(wireResult.Body) {
		wireResult.BodyText = string(wireResult.Body)
		wireResult.Body = nil
	}
	var lastErr error
	for attempt := 1; attempt <= reverseResultUploadAttempts; attempt++ {
		lastErr = postReverseJSON(client, endpoint, wireResult, nil)
		if lastErr == nil {
			return nil
		}
		if statusErr, ok := lastErr.(*reverseHTTPError); ok {
			// A lost success response can make the retry arrive after the Manager
			// already delivered or retired the pending result. Either response is
			// terminal; further uploads cannot improve the outcome.
			if statusErr.StatusCode == http.StatusConflict || statusErr.StatusCode == http.StatusGone {
				return nil
			}
			if statusErr.StatusCode < 500 && statusErr.StatusCode != http.StatusRequestTimeout && statusErr.StatusCode != http.StatusTooManyRequests {
				return lastErr
			}
		}
		if attempt < reverseResultUploadAttempts {
			time.Sleep(time.Duration(attempt) * reverseResultRetryDelay)
		}
	}
	return lastErr
}

func reverseBackoff(failures int) time.Duration {
	if failures <= 1 {
		return 1 * time.Second
	}
	if failures == 2 {
		return 2 * time.Second
	}
	return 3 * time.Second
}

func (s *Server) registrationSnapshot() map[string]any {
	s.requestRegistrationSnapshotRefresh()
	s.reverseSnapshotMu.RLock()
	snapshot := cloneAnyMap(s.reverseSnapshot)
	s.reverseSnapshotMu.RUnlock()
	if snapshot == nil {
		snapshot = map[string]any{}
	}
	snapshot["id"] = s.agentID
	snapshot["agent_id"] = s.agentID
	snapshot["name"] = s.displayName
	snapshot["display_name"] = s.displayName
	snapshot["base_url"] = "reverse://" + s.agentID
	snapshot["transport"] = "reverse"
	if port := agentupdate.ListenPort(s.listen); port > 0 {
		snapshot["agent_port"] = port
	}
	if host := agentupdate.FirstNonLoopbackIPv4(); host != "" {
		snapshot["host"] = host
	}
	snapshot["version"] = agentVersion
	// Always carry config-declared policy fields. A cold-start first poll can
	// race the async health snapshot; without these keys the Manager records an
	// identity-only agent and the GUI shows empty capabilities/roles until a
	// later full snapshot or a manual policy save.
	snapshot["allowed_roles"] = append([]string(nil), s.allowedRoles...)
	snapshot["labels"] = cloneStringMap(s.labels)
	return snapshot
}

func (s *Server) prewarmReverseSnapshot(timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		s.reverseSnapshotMu.RLock()
		ready := !s.reverseSnapshotAt.IsZero() && !s.reverseSnapshotRefreshing
		s.reverseSnapshotMu.RUnlock()
		if ready {
			return
		}
		s.requestRegistrationSnapshotRefresh()
		time.Sleep(20 * time.Millisecond)
	}
}

func (s *Server) requestRegistrationSnapshotRefresh() {
	now := time.Now()
	s.reverseSnapshotMu.Lock()
	if s.reverseSnapshotRefreshing || (!s.reverseSnapshotAt.IsZero() && now.Sub(s.reverseSnapshotAt) < reverseSnapshotRefreshInterval) {
		s.reverseSnapshotMu.Unlock()
		return
	}
	s.reverseSnapshotRefreshing = true
	s.reverseSnapshotMu.Unlock()

	go func() {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "http://agent.local/health", nil)
		s.handler.ServeHTTP(recorder, request)
		snapshot := map[string]any{}
		if err := json.Unmarshal(recorder.Body.Bytes(), &snapshot); err != nil {
			log.Printf("reverse Agent health snapshot decode failed: %v", err)
			snapshot = nil
		}

		s.reverseSnapshotMu.Lock()
		if snapshot != nil {
			s.reverseSnapshot = snapshot
			s.reverseSnapshotAt = time.Now()
		}
		s.reverseSnapshotRefreshing = false
		s.reverseSnapshotMu.Unlock()
	}()

}

func (s *Server) executeReverseCommand(sessionID string, command agentgateway.Command) agentgateway.CommandResult {
	key := strings.TrimSpace(command.IdemKey)
	if key == "" {
		return s.executeReverseCommandOnce(sessionID, command)
	}
	s.reverseCommandMu.Lock()
	s.pruneReverseCommandsLocked(time.Now())
	if existing := s.reverseCommands[key]; existing != nil {
		done := existing.done
		s.reverseCommandMu.Unlock()
		<-done
		s.reverseCommandMu.Lock()
		result := cloneReverseCommandResult(existing.result)
		s.reverseCommandMu.Unlock()
		result.SessionID = sessionID
		result.CommandID = command.ID
		result.AuthToken = s.currentAuthToken()
		return result
	}
	if s.reverseCommands == nil {
		s.reverseCommands = map[string]*reverseCommandExecution{}
	}
	execution := &reverseCommandExecution{done: make(chan struct{})}
	s.reverseCommands[key] = execution
	s.reverseCommandMu.Unlock()

	result := s.executeReverseCommandOnce(sessionID, command)
	s.reverseCommandMu.Lock()
	execution.result = cloneReverseCommandResult(result)
	execution.completedAt = time.Now()
	close(execution.done)
	s.reverseCommandMu.Unlock()
	return result
}

func (s *Server) executeReverseCommandOnce(sessionID string, command agentgateway.Command) agentgateway.CommandResult {
	result := agentgateway.CommandResult{
		ProtocolVersion: agentgateway.ProtocolVersionV1,
		AgentID:         s.agentID,
		SessionID:       sessionID,
		CommandID:       command.ID,
		AuthToken:       s.currentAuthToken(),
	}
	if !command.ExpiresAt.IsZero() && time.Now().After(command.ExpiresAt) {
		result.StatusCode = http.StatusGatewayTimeout
		result.Error = "command expired before Agent execution"
		return result
	}
	path := command.Path
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	request := httptest.NewRequest(strings.ToUpper(command.Method), "http://agent.local"+path, bytes.NewReader(command.Payload()))
	for key, value := range command.Headers {
		request.Header.Set(key, value)
	}
	if token := s.currentAuthToken(); token != "" {
		request.Header.Set("X-Agent-Token", token)
	}
	recorder := httptest.NewRecorder()
	s.handler.ServeHTTP(recorder, request)
	response := recorder.Result()
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, reverseMaxResponseBytes+1))
	if err != nil {
		result.StatusCode = http.StatusInternalServerError
		result.Error = err.Error()
		return result
	}
	if len(body) > reverseMaxResponseBytes {
		result.StatusCode = http.StatusRequestEntityTooLarge
		result.Error = fmt.Sprintf("Agent response exceeds %d bytes", reverseMaxResponseBytes)
		return result
	}
	result.StatusCode = response.StatusCode
	result.Headers = response.Header.Clone()
	// Compress large responses (job summaries, timeline exports, context dumps)
	// so they cross the reverse tunnel within the dispatch deadline.
	result.Body, result.BodyEncoding = agentgateway.EncodeBody(body)
	return result
}

func (s *Server) pruneReverseCommandsLocked(now time.Time) {
	for key, execution := range s.reverseCommands {
		if !execution.completedAt.IsZero() && now.Sub(execution.completedAt) >= reverseIdempotencyTTL {
			delete(s.reverseCommands, key)
		}
	}
	for len(s.reverseCommands) >= reverseIdempotencyLimit {
		oldestKey := ""
		var oldest time.Time
		for key, execution := range s.reverseCommands {
			if execution.completedAt.IsZero() {
				continue
			}
			if oldestKey == "" || execution.completedAt.Before(oldest) {
				oldestKey, oldest = key, execution.completedAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(s.reverseCommands, oldestKey)
	}
}

func cloneReverseCommandResult(result agentgateway.CommandResult) agentgateway.CommandResult {
	result.Body = append([]byte(nil), result.Body...)
	if result.Headers != nil {
		headers := make(map[string][]string, len(result.Headers))
		for key, values := range result.Headers {
			headers[key] = append([]string(nil), values...)
		}
		result.Headers = headers
	}
	return result
}

// persistManagerLicense stores the license the Manager shipped at session
// establishment, but only when the local copy is missing or different. That
// must never block the current process: a missing/expired license is still
// fatal at startup, so this file only matters for the next restart or for
// agents that already held a valid but stale copy.
func (s *Server) persistManagerLicense(encoded string) {
	persistManagerLicenseBase64(encoded, s.configPath)
}

// persistManagerLicenseBase64 stores the license the Manager shipped with the
// same rules as persistManagerLicense: never replace nil/absent with noise,
// never block startup on it — only the next process reads it.
func persistManagerLicenseBase64(encoded, configPath string) {
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(data) == 0 {
		return
	}
	target := license.PathBeside(configPath)
	if existing, err := os.ReadFile(target); err == nil && bytes.Equal(existing, data) {
		return
	}
	if err := os.WriteFile(target, data, 0o600); err != nil {
		log.Printf("persist manager license failed: %v", err)
		return
	}
	log.Printf("manager license persisted to %s", target)
}

func postReverseJSON(client *http.Client, endpoint string, payload any, result any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	request, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		data, _ := io.ReadAll(io.LimitReader(response.Body, 2048))
		return &reverseHTTPError{StatusCode: response.StatusCode, Body: strings.TrimSpace(string(data))}
	}
	if result == nil {
		return nil
	}
	if err := json.NewDecoder(response.Body).Decode(result); err != nil {
		return fmt.Errorf("decode reverse response: %w", err)
	}
	return nil
}

type reverseHTTPError struct {
	StatusCode int
	Body       string
}

func (e *reverseHTTPError) Error() string {
	return fmt.Sprintf("HTTP %d: %s", e.StatusCode, e.Body)
}
