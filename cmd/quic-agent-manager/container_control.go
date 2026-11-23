package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"

	"quic-loader/internal/contract"
	"quic-loader/internal/diagaction"
)

type diagControlEnvelope struct {
	Action        string `json:"action"`
	Target        string `json:"target"`
	ExpectedState string `json:"expected_state"`
	Reason        string `json:"reason"`
	Operator      string `json:"operator"`
}

func isDiagActionPath(raw string) bool {
	return path.Clean(strings.TrimSpace(raw)) == "/api/diag/action"
}

func (s *Server) authorizeMCPControl(w http.ResponseWriter, r *http.Request) bool {
	if strings.TrimSpace(s.mcpControlToken) == "" {
		writeControlError(w, http.StatusServiceUnavailable, "CONTROL_UNAVAILABLE", "MCP control credential is not configured")
		return false
	}
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	const prefix = "Bearer "
	if len(header) <= len(prefix) || !strings.EqualFold(header[:len(prefix)], prefix) {
		writeControlError(w, http.StatusUnauthorized, "UNAUTHORIZED", "MCP control credential is required")
		return false
	}
	got := strings.TrimSpace(header[len(prefix):])
	if subtle.ConstantTimeCompare([]byte(got), []byte(strings.TrimSpace(s.mcpControlToken))) != 1 {
		writeControlError(w, http.StatusUnauthorized, "UNAUTHORIZED", "MCP control credential is invalid")
		return false
	}
	return true
}

func (s *Server) authorizeContainerControl(r *http.Request, agent Agent, body []byte) error {
	var req diagControlEnvelope
	if err := json.NewDecoder(bytes.NewReader(body)).Decode(&req); err != nil {
		return &containerControlError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST", Message: "invalid diag.action body"}
	}
	action := strings.TrimSpace(req.Action)
	spec, known := diagaction.Lookup(action)
	if !known {
		return &containerControlError{Status: http.StatusBadRequest, Code: "CONFIG_INVALID", Message: "unknown diag.action action"}
	}
	action = diagaction.Canonical(action)
	if !strings.HasPrefix(action, "container_") {
		return nil
	}
	if spec.Write && !s.containerWrites {
		return &containerControlError{Status: http.StatusForbidden, Code: "WRITE_DISABLED", Message: "container write capability is disabled"}
	}

	if !spec.Write {
		return nil
	}
	environment, ok := contract.FindEnvironment(agent.Host)
	if !ok {
		return &containerControlError{Status: http.StatusForbidden, Code: "TARGET_UNRESOLVED", Message: fmt.Sprintf("agent host %q is not a mapped SDP environment; container writes are limited to mapped SDP hosts", agent.Host)}
	}
	if strings.TrimSpace(req.Reason) == "" {
		return &containerControlError{Status: http.StatusBadRequest, Code: "CONFIG_INVALID", Message: "container writes require a reason"}
	}
	switch strings.ToLower(strings.TrimSpace(req.ExpectedState)) {
	case "running", "exited", "paused":
	default:
		return &containerControlError{Status: http.StatusBadRequest, Code: "CONFIG_INVALID", Message: "container writes require expected_state"}
	}
	if s.runs == nil {
		return &containerControlError{Status: http.StatusServiceUnavailable, Code: "RUN_CHECK_FAILED", Message: "could not verify the SDP run state"}
	}
	runs, err := s.runs.List(environment.ID, 50)
	if err != nil {
		return &containerControlError{Status: http.StatusServiceUnavailable, Code: "RUN_CHECK_FAILED", Message: "could not verify the SDP run state"}
	}
	for _, run := range runs {
		if run.State == RunRunning {
			return &containerControlError{
				Status:  http.StatusConflict,
				Code:    "RUN_ACTIVE",
				Message: fmt.Sprintf("environment %s has an active run %s; container writes are blocked", environment.ID, run.ID),
			}
		}
	}
	return nil
}

func (s *Server) containerActionWarning(action, agentRef string) string {
	action = diagaction.Canonical(strings.TrimSpace(action))
	if action != "container_start" && action != "container_restart" && action != "container_stop" {
		return ""
	}
	agentRef = strings.TrimSpace(agentRef)
	environment, ok := contract.FindEnvironment(agentRef)
	if !ok {
		s.mu.Lock()
		for _, agent := range s.agents {
			if agent.ID == agentRef || agent.Host == agentRef {
				environment, ok = contract.FindEnvironment(agent.Host)
				break
			}
		}
		s.mu.Unlock()
	}
	if !ok {
		return "无法把目标 Agent 唯一映射到 SDP 宿主；批准后 Manager 仍会执行二次校验。"
	}
	if s.runs == nil {
		return "当前无法预先确认运行中任务；批准后 Manager 仍会执行二次校验。"
	}
	runs, err := s.runs.List(environment.ID, 50)
	if err != nil {
		return "当前无法预先确认运行中任务；批准后 Manager 仍会执行二次校验。"
	}
	for _, run := range runs {
		if run.State == RunRunning {
			return fmt.Sprintf("环境 %s 存在运行中任务 %s；批准后会被 Manager 以 RUN_ACTIVE 拦截，请先停止任务或改用只读诊断。", environment.ID, run.ID)
		}
	}
	return ""
}

func enrichDiagControlBody(agent Agent, body []byte) []byte {
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil || payload == nil {
		return body
	}
	payload["agent_id"] = agent.ID
	payload["source"] = "mcp"
	if environment, ok := contract.FindEnvironment(agent.Host); ok {
		payload["environment_id"] = environment.ID
	}
	enriched, err := json.Marshal(payload)
	if err != nil {
		return body
	}
	return enriched
}

type containerControlError struct {
	Status  int
	Code    string
	Message string
}

func (e *containerControlError) Error() string {
	return e.Message
}

func writeControlError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":   code,
		"message": message,
	})
}

func writeContainerControlError(w http.ResponseWriter, err error) bool {
	var controlErr *containerControlError
	if errors.As(err, &controlErr) {
		writeControlError(w, controlErr.Status, controlErr.Code, controlErr.Message)
		return true
	}
	return false
}
