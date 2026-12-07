package main

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
)

// The desktop GUI keeps its model in localStorage, which is per browser
// profile. A Linux web deployment is opened from whichever machine the
// operator is on, so the same JSON is mirrored to <work-dir>/web-model.json.
// The deployment is single-user, so last write wins and no merge is attempted.
const webModelMaxBytes = 32 << 20

func (s *Server) webModelPath() string {
	return filepath.Join(s.localWorkDir, "web-model.json")
}

// registerWebRoutes is called only when the Manager serves the GUI itself, so
// the desktop install (Tauri shell) never writes a server-side model.
func (s *Server) registerWebRoutes(auth *webAuth) {
	http.HandleFunc("/api/web/model", s.handleWebModel)
	http.HandleFunc("/api/web/license", s.handleWebLicense)
	if auth == nil {
		// Login disabled (-web-no-auth) or a manual run without a secret: the
		// frontend gate must not block, so report "no login required".
		http.HandleFunc("/api/web/session", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, map[string]any{"required": false, "authenticated": true})
		})
		return
	}
	http.HandleFunc("/api/web/session", auth.handleSession)
	http.HandleFunc("/api/web/login", auth.handleLogin)
	http.HandleFunc("/api/web/logout", auth.handleLogout)
	http.HandleFunc("/api/web/change-secret", auth.handleChangeSecret)
}

func (s *Server) handleWebModel(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	modelPath := s.webModelPath()
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		raw, err := os.ReadFile(modelPath)
		if err != nil {
			if os.IsNotExist(err) {
				_, _ = w.Write([]byte("null"))
				return
			}
			log.Printf("[web] read model failed: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"读取配置失败"}`))
			return
		}
		_, _ = w.Write(raw)
	case http.MethodPut, http.MethodPost:
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, webModelMaxBytes))
		if err != nil {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			_, _ = w.Write([]byte(`{"error":"配置过大"}`))
			return
		}
		trimmed := bytes.TrimSpace(body)
		if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"配置必须是 JSON 对象"}`))
			return
		}
		// 0600: the model carries agent auth tokens and other deployment detail.
		if err := writeFileAtomic(modelPath, trimmed, 0o600); err != nil {
			log.Printf("[web] save model failed: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"保存配置失败"}`))
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		w.Header().Set("Allow", "GET, HEAD, PUT, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
