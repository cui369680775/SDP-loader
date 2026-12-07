package main

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"quic-loader/internal/license"
)

// licensePathExempt keeps the login page, the license upload itself, health and
// static assets reachable while the deployment has no valid license. Everything
// else answers 503 so the GUI cannot pretend to be usable without a license.
func licensePathExempt(path string) bool {
	if path != "/api" && !strings.HasPrefix(path, "/api/") {
		return true
	}
	switch path {
	case "/api/health", "/api/web/session", "/api/web/login", "/api/web/logout", "/api/web/license":
		return true
	}
	return false
}

func (s *Server) licenseReady() bool {
	s.licenseMu.RLock()
	defer s.licenseMu.RUnlock()
	return s.licenseErr == ""
}

func (s *Server) licenseSummary() map[string]any {
	s.licenseMu.RLock()
	defer s.licenseMu.RUnlock()
	out := map[string]any{"valid": s.licenseErr == "", "error": s.licenseErr}
	if s.licenseClaims != nil {
		out["license_id"] = s.licenseClaims.LicenseID
		out["customer"] = s.licenseClaims.Customer
		out["not_after"] = s.licenseClaims.NotAfter
		out["days_remaining"] = s.licenseClaims.DaysRemaining(time.Now())
	}
	return out
}

func (s *Server) licenseMiddleware(next http.Handler) http.Handler {
	if !s.licenseGate {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.licenseReady() || licensePathExempt(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		s.licenseMu.RLock()
		message := s.licenseErr
		s.licenseMu.RUnlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":   "license_required",
			"message": message,
		})
	})
}

// handleWebLicense reports the current license and accepts a new one from the
// browser. The upload is verified with the embedded public key before anything
// is written, so a bad file never replaces a working license.
func (s *Server) handleWebLicense(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		writeJSON(w, s.licenseSummary())
	case http.MethodPost:
		var req struct {
			Content string `json:"content"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "请求格式错误"})
			return
		}
		content := strings.TrimSpace(req.Content)
		if content == "" {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "许可证内容为空"})
			return
		}
		publicKey, err := license.EmbeddedPublicKey()
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			writeJSON(w, map[string]string{"error": "内置公钥不可用"})
			return
		}
		claims, err := license.Decode([]byte(content), publicKey)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "许可证校验失败：" + err.Error()})
			return
		}
		now := time.Now()
		if err := claims.ValidateAt(now); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		if err := license.CheckRollback(s.licenseStatePath, now); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		if err := writeFileAtomic(s.licensePath, []byte(content+"\n"), 0o600); err != nil {
			log.Printf("[web] save license failed: %v", err)
			w.WriteHeader(http.StatusInternalServerError)
			writeJSON(w, map[string]string{"error": "写入许可证失败"})
			return
		}
		if err := license.TouchRollback(s.licenseStatePath, now); err != nil {
			log.Printf("[web] touch license state failed: %v", err)
		}
		s.licenseMu.Lock()
		s.licenseClaims = claims
		s.licenseErr = ""
		s.licenseMu.Unlock()
		log.Printf("license imported via web: id=%s customer=%s valid_until=%s (%d days left)",
			claims.LicenseID, claims.Customer, claims.NotAfter, claims.DaysRemaining(now))
		writeJSON(w, s.licenseSummary())
	default:
		w.Header().Set("Allow", "GET, HEAD, POST")
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
