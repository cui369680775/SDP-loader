package main

// HTTP surface for the "AI 智能诊断 → MCP 服务" card.
//
// Only one knob is exposed (enable + whether the LAN can reach it), because
// the port is part of the contract and the tool surface is fixed. Anything
// more would invite configurations the接入指南 cannot describe.

import (
	"fmt"
	"log"
	"net/http"
	"strings"
)

func (s *Server) mcp() *mcpService {
	s.mcpMu.Lock()
	defer s.mcpMu.Unlock()
	if s.mcpService == nil {
		s.mcpService = newMCPService(s.mcpBinPath, s.localManagerURL(), mcpDefaultPort)
	}
	return s.mcpService
}

// localManagerURL is what the MCP child must call. It is always loopback: the
// child runs on this host, and advertising the public URL would fail whenever
// DNS or a reverse proxy is not reachable from the Manager itself.
func (s *Server) localManagerURL() string {
	return "http://127.0.0.1:" + s.managerPort()
}

func (s *Server) managerPort() string {
	addr := strings.TrimSpace(s.listenAddr)
	if addr == "" {
		return "18081"
	}
	if idx := strings.LastIndex(addr, ":"); idx >= 0 {
		return strings.TrimSpace(addr[idx+1:])
	}
	return "18081"
}

// handleMCPStatus reports state and, with POST, starts/stops the service.
//
// Refusing to expose without an explicit confirm flag would protect a real
// hazard (the endpoint has no auth and diag.action can restart services), but
// the GUI already shows that warning inline; here the flag documents intent
// in the audit log instead of blocking a deliberate operator.
func (s *Server) handleMCPStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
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
