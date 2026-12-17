package main

// HTTP surface for the "AI 智能诊断 → MCP 服务" card.
//
// Only one knob is exposed (enable + whether the LAN can reach it), because
// the port is part of the contract and the tool surface is fixed. Anything
// more would invite configurations the接入指南 cannot describe.

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"unicode"
)

var mcpHTTPTokenOnce sync.Once
var mcpHTTPTokenValue string
var mcpManagerTokenOnce sync.Once
var mcpManagerTokenValue string

func (s *Server) mcp() *mcpService {
	s.mcpMu.Lock()
	defer s.mcpMu.Unlock()
	if s.mcpService == nil {
		s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), mcpDefaultPort)
	}
	return s.mcpService
}

// resolveMCPHTTPToken keeps the deployment override above the page setting.
// The saved value is read from a 0600 file and never returned by status APIs.
func (s *Server) resolveMCPHTTPToken() (string, string) {
	if token := strings.TrimSpace(os.Getenv("SDP_MCP_HTTP_TOKEN")); token != "" {
		return token, "environment"
	}
	path := strings.TrimSpace(s.mcpHTTPTokenPath)
	if path != "" {
		data, err := os.ReadFile(path)
		if err == nil {
			token := strings.TrimSpace(string(data))
			if validateMCPHTTPToken(token) == nil {
				return token, "saved"
			}
			log.Printf("[mcp] ignored invalid token file %s", path)
		} else if !os.IsNotExist(err) {
			log.Printf("[mcp] failed to read token file %s: %v", path, err)
		}
	}
	return processMCPHTTPToken(), "process"
}

func processMCPHTTPToken() string {
	mcpHTTPTokenOnce.Do(func() {
		mcpHTTPTokenValue = strings.TrimSpace(os.Getenv("SDP_MCP_HTTP_TOKEN"))
		if mcpHTTPTokenValue != "" {
			return
		}
		mcpHTTPTokenValue = randomMCPToken()
	})
	return mcpHTTPTokenValue
}

// processMCPManagerToken authenticates the adapter-to-Manager control path.
// Operators can share a fixed token with standalone stdio adapters through
// SDP_MCP_MANAGER_TOKEN; otherwise Manager generates one and injects it only
// into its managed child.
func processMCPManagerToken() string {
	mcpManagerTokenOnce.Do(func() {
		mcpManagerTokenValue = strings.TrimSpace(os.Getenv("SDP_MCP_MANAGER_TOKEN"))
		if mcpManagerTokenValue != "" {
			return
		}
		mcpManagerTokenValue = randomMCPToken()
	})
	return mcpManagerTokenValue
}

func randomMCPToken() string {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return ""
	}
	return base64.RawURLEncoding.EncodeToString(buf)
}

func validateMCPHTTPToken(token string) error {
	if len(token) < 32 {
		return fmt.Errorf("服务令牌至少需要 32 个字符")
	}
	if len(token) > 512 {
		return fmt.Errorf("服务令牌不能超过 512 个字符")
	}
	for _, r := range token {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return fmt.Errorf("服务令牌不能包含空白或控制字符")
		}
	}
	return nil
}

// localManagerURL is what the MCP child must call. It is always loopback: the
// child runs on this host, and advertising the public URL would fail whenever
// DNS or a reverse proxy is not reachable from the Manager itself. Web mode
// serves HTTPS on the Manager port, so the child must use the same scheme.
func (s *Server) localManagerURL() string {
	scheme := "http"
	if s.webTLS {
		scheme = "https"
	}
	return scheme + "://127.0.0.1:" + s.managerPort()
}

func (s *Server) managerPort() string {
	addr := strings.TrimSpace(s.listenAddr)
	if addr == "" {
		return fmt.Sprintf("%d", defaultManagerPort)
	}
	if idx := strings.LastIndex(addr, ":"); idx >= 0 {
		return strings.TrimSpace(addr[idx+1:])
	}
	return fmt.Sprintf("%d", defaultManagerPort)
}

// handleMCPStatus reports state and, with POST, starts/stops the service.
//
// Exposure is allowed only when the deployment supplied SDP_MCP_HTTP_TOKEN;
// generated local tokens remain private to the managed child and built-in
// assistant. The GUI shows that requirement inline.
func (s *Server) handleMCPStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	svc := s.mcp()
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, svc.status())
	case http.MethodPost:
		var req struct {
			Enabled bool `json:"enabled"`
			Expose  bool `json:"expose"`
		}
		if err := decodeJSON(w, r, &req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		if !req.Enabled {
			if err := svc.stop(); err != nil {
				w.WriteHeader(http.StatusInternalServerError)
				writeJSON(w, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, svc.status())
			return
		}
		if err := svc.start(req.Expose); err != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": err.Error(), "status": fmt.Sprint(svc.status())})
			return
		}
		writeJSON(w, svc.status())
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

// handleMCPToken stores a page-managed HTTP token. The plaintext is accepted
// only from a loopback request, written with owner-only permissions, and never
// echoed by the status endpoint.
func (s *Server) handleMCPToken(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
		return
	}
	if strings.TrimSpace(os.Getenv("SDP_MCP_HTTP_TOKEN")) != "" {
		w.WriteHeader(http.StatusConflict)
		writeJSON(w, map[string]string{"error": "当前令牌由 SDP_MCP_HTTP_TOKEN 环境变量提供，页面不能覆盖；请移除环境变量后重启 Manager"})
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	token := strings.TrimSpace(req.Token)
	if err := validateMCPHTTPToken(token); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	path := strings.TrimSpace(s.mcpHTTPTokenPath)
	if path == "" {
		w.WriteHeader(http.StatusInternalServerError)
		writeJSON(w, map[string]string{"error": "Manager 未配置 MCP 令牌存储路径"})
		return
	}
	if err := writeFileAtomic(path, []byte(token+"\n"), 0o600); err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		writeJSON(w, map[string]string{"error": "服务令牌保存失败: " + err.Error()})
		return
	}
	svc := s.mcp()
	if err := svc.replaceHTTPToken(token, "saved"); err != nil {
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": "服务令牌已保存，但 MCP 服务重启失败: " + err.Error(), "status": svc.status()})
		return
	}
	log.Printf("[mcp] HTTP token saved from local page")
	writeJSON(w, svc.status())
}

// stopMCPOnShutdown releases the child during a clean exit. It must not
// create a service that was never started: instantiating one here would spawn
// nothing but would still log a spurious stop.
func (s *Server) stopMCPOnShutdown() {
	s.mcpMu.Lock()
	svc := s.mcpService
	s.mcpMu.Unlock()
	if svc == nil {
		return
	}
	if err := svc.stop(); err != nil {
		log.Printf("[mcp] shutdown stop failed: %v", err)
	}
}
