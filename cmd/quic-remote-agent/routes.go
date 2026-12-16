package main

import (
	"crypto/subtle"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"

	"quic-loader/internal/agentconfig"
	"quic-loader/internal/apierr"
)

func buildAgentMux(s *Server) *http.ServeMux {
	mux := http.NewServeMux()
	guard := func(next http.HandlerFunc) http.HandlerFunc { return requireAgentTokenDynamic(s, next) }
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/preflight", guard(s.handlePreflight))
	mux.HandleFunc("/api/self/auth-token", guard(s.handleAuthTokenUpdate))
	mux.HandleFunc("/api/run/start", guard(s.handleStart))
	mux.HandleFunc("/api/csv/info", guard(s.handleCSVInfo))
	mux.HandleFunc("/api/run/list", guard(s.handleList))
	mux.HandleFunc("/api/run/", guard(s.handleRun))
	mux.HandleFunc("/api/seed/start", guard(s.handleSeedStart))
	mux.HandleFunc("/api/seed/", guard(s.handleSeedRun))
	mux.HandleFunc("/api/business/start", guard(s.handleBusinessStart))
	mux.HandleFunc("/api/business/", guard(s.handleBusinessRun))
	mux.HandleFunc("/api/mixed/start", guard(s.handleMixedStart))
	mux.HandleFunc("/api/mixed/", guard(s.handleMixedRun))
	mux.HandleFunc("/api/wg/start", guard(s.handleWGLoadStart))
	mux.HandleFunc("/api/wg/", guard(s.handleWGLoadRun))
	mux.HandleFunc("/api/wireguard/clients/start", guard(s.handleWireGuardClientsStart))
	mux.HandleFunc("/api/wireguard/preflight", guard(s.handleWireGuardPreflight))
	mux.HandleFunc("/api/wireguard/clients/", guard(s.handleWireGuardClientsRun))
	mux.HandleFunc("/api/wireguard/pools", guard(s.handleWireGuardPools))
	mux.HandleFunc("/api/wireguard/pools/", guard(s.handleWireGuardPoolRun))
	mux.HandleFunc("/api/tunnel/handshake/probe", guard(s.handleTunnelHandshakeProbe))
	mux.HandleFunc("/api/tunnel/iperf3/start", guard(s.handleTunnelIperfStart))
	mux.HandleFunc("/api/tunnel/iperf3/server/start", guard(s.handleTunnelIperfServerStart))
	mux.HandleFunc("/api/tunnel/iperf3/", guard(s.handleTunnelIperfRun))
	mux.HandleFunc("/api/monitor/runs/start", guard(s.handleMonitoringStart))
	mux.HandleFunc("/api/monitor/runs", guard(s.handleMonitoringRuns))
	mux.HandleFunc("/api/monitor/runs/", s.handleMonitoringRun)
	mux.HandleFunc("/api/monitor/categraf/start", guard(s.handleCategrafStart))
	mux.HandleFunc("/api/monitor/categraf/stop", guard(s.handleCategrafStop))
	mux.HandleFunc("/api/monitor/categraf/status", guard(s.handleCategrafStatus))
	mux.HandleFunc("/api/diag/collect", guard(handleDiagCollect))
	mux.HandleFunc("/api/diag/action", guard(handleDiagAction))
	mux.HandleFunc("/api/mock/start", guard(s.handleMockStart))
	mux.HandleFunc("/api/mock/status", guard(s.handleMockStatus))
	mux.HandleFunc("/api/mock/stop", guard(s.handleMockStop))
	mux.HandleFunc("/api/self/update/preflight", guard(s.handleSelfUpdatePreflight))
	mux.HandleFunc("/api/self/update", guard(s.handleSelfUpdate))
	mux.HandleFunc("/api/self/uninstall", guard(s.handleSelfUninstall))
	return mux
}

func cloneStringMap(values map[string]string) map[string]string {
	result := make(map[string]string, len(values))
	for key, value := range values {
		result[key] = value
	}
	return result
}

func requireAgentToken(token string, next http.HandlerFunc) http.HandlerFunc {
	token = strings.TrimSpace(token)
	return func(w http.ResponseWriter, r *http.Request) {
		if token == "" || r.Method == http.MethodOptions {
			next(w, r)
			return
		}
		presented := strings.TrimSpace(r.Header.Get("X-Agent-Token"))
		if presented == "" {
			writeAgentAuthError(w, r, "AUTH_TOKEN_MISSING", "请求头 X-Agent-Token 缺失或为空")
			return
		}
		if subtle.ConstantTimeCompare([]byte(presented), []byte(token)) != 1 {
			writeAgentAuthError(w, r, "AUTH_TOKEN_INVALID", "X-Agent-Token 与当前 Agent Token 不匹配")
			return
		}
		next(w, r)
	}
}

func requireAgentTokenDynamic(server *Server, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if agentTokenRejected(w, r, server) {
			return
		}
		next(w, r)
	}
}

func (s *Server) currentAuthToken() string {
	s.authTokenMu.RLock()
	defer s.authTokenMu.RUnlock()
	return s.authToken
}

func (s *Server) updateAuthToken(value string) {
	s.authTokenMu.Lock()
	s.authToken = strings.TrimSpace(value)
	s.authTokenMu.Unlock()
}

func (s *Server) handleAuthTokenUpdate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAgentMethodNotAllowed(w, r, http.MethodPost)
		return
	}
	var req struct {
		AuthToken string `json:"auth_token"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_JSON_SYNTAX", "validation", "请求体不是合法 JSON").
			WithCause(err.Error()).
			WithHint("请求体应为 {\"auth_token\":\"<新 Token>\"}").
			WithDetails(map[string]any{"field": "auth_token"}))
		return
	}
	token := strings.TrimSpace(req.AuthToken)
	if token == "" {
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_REQUIRED", "validation", "auth_token 不能为空").
			WithWhere(apierr.Where{Field: "auth_token"}).
			WithCause("请求体中的 auth_token 缺失或仅包含空白字符").
			WithHint("在请求体中提供非空的 auth_token 字段").
			WithDetails(map[string]any{"field": "auth_token"}))
		return
	}
	s.updateAuthToken(token)
	s.requestAuthTokenPersistence(token)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Agent Token 已更新"})
}

// Keep token persistence out of the reverse poll loop. Disk stalls must not
// stop heartbeats, and repeated token responses collapse into one worker.
func (s *Server) requestAuthTokenPersistence(token string) {
	token = strings.TrimSpace(token)
	if token == "" || strings.TrimSpace(s.configPath) == "" {
		return
	}
	s.authTokenPersistMu.Lock()
	s.authTokenPersistPending = token
	if s.authTokenPersistRunning {
		s.authTokenPersistMu.Unlock()
		return
	}
	s.authTokenPersistRunning = true
	s.authTokenPersistMu.Unlock()
	go func() {
		for {
			s.authTokenPersistMu.Lock()
			pending := s.authTokenPersistPending
			if pending == "" {
				s.authTokenPersistRunning = false
				s.authTokenPersistMu.Unlock()
				return
			}
			s.authTokenPersistPending = ""
			s.authTokenPersistMu.Unlock()
			cfg, found, err := agentconfig.Load(s.configPath)
			if err == nil && found {
				cfg.Manager.AuthToken = pending
				if saveErr := agentconfig.Save(s.configPath, cfg); saveErr != nil {
					log.Printf("persist issued Agent token failed: %v", saveErr)
				}
			} else if err != nil {
				log.Printf("load Agent config for issued token failed: %v", err)
			}
		}
	}()
}
