package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The user pool CSV is a large, rarely-changing static file. Inlining
// csv_content on every /api/run/start costs tens of MB per dispatch per Agent,
// which is pure waste once the Agent already holds the same bytes. The GUI
// asks this endpoint "do you have this exact CSV on disk, and where?" before
// deciding to inline or to dispatch by path.

type csvInfoResponse struct {
	Path       string `json:"path"`
	Exists     bool   `json:"exists"`
	Size       int64  `json:"size,omitempty"`
	SHA256     string `json:"sha256,omitempty"`
	Match      bool   `json:"match"`
	Source     string `json:"source,omitempty"`
	CachedPath string `json:"cached_path,omitempty"`
	PathError  string `json:"path_error,omitempty"`
}

func (s *Server) handleCSVInfo(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	query := r.URL.Query()
	csvPath := strings.TrimSpace(query.Get("path"))
	wantSHA := strings.ToLower(strings.TrimSpace(query.Get("sha256")))

	resp := csvInfoResponse{}
	resolved, err := resolveCSVPathForJob(csvPath, s.workDir)
	if err == nil {
		resp.Path = resolved
		if info, statErr := os.Stat(resolved); statErr == nil && !info.IsDir() {
			resp.Exists = true
			resp.Size = info.Size()
			if sum, hashErr := fileSHA256(resolved); hashErr == nil {
				resp.SHA256 = sum
				if wantSHA != "" && sum == wantSHA {
					resp.Match = true
					resp.Source = "path"
				}
			}
		}
	} else {
		resp.PathError = err.Error()
	}

	// Content-addressed fallback: the requested path may be empty or stale,
	// but an identical CSV pushed by an earlier inline dispatch sits in the
	// shared cache under a stable name.
	if wantSHA != "" && !resp.Match {
		if cached, ok := findCSVCachedBySHA(s.csvCacheDir(), wantSHA); ok {
			resp.Match = true
			resp.Source = "cache"
			resp.Path = cached
			resp.CachedPath = cached
			resp.SHA256 = wantSHA
			resp.Exists = true
			if info, statErr := os.Stat(cached); statErr == nil {
				resp.Size = info.Size()
			}
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

// persistSharedCSV keeps a copy of an inlined csv_content under a stable name
// in the Agent's shared cache so later dispatches can reference it by path or
// hash instead of re-uploading it. Identical content is left untouched.
func (s *Server) persistSharedCSV(name string, content string) (string, error) {
	if strings.TrimSpace(content) == "" {
		return "", nil
	}
	dir := s.csvCacheDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(dir, cleanName(name, "users.csv"))
	sum := sha256.Sum256([]byte(content))
	want := hex.EncodeToString(sum[:])
	if existing, err := fileSHA256(target); err == nil && existing == want {
		return target, nil
	}
	tmp, err := os.CreateTemp(dir, ".csv-*.tmp")
	if err != nil {
		return "", err
	}
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return "", err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	if err := os.Rename(tmp.Name(), target); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return target, nil
}

func (s *Server) csvCacheDir() string {
	return filepath.Join(s.workDir, "csv-cache")
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func findCSVCachedBySHA(dir string, wantSHA string) (string, bool) {
	wantSHA = strings.ToLower(strings.TrimSpace(wantSHA))
	if wantSHA == "" {
		return "", false
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !strings.EqualFold(filepath.Ext(name), ".csv") {
			continue
		}
		full := filepath.Join(dir, name)
		if sum, err := fileSHA256(full); err == nil && sum == wantSHA {
			return full, true
		}
	}
	return "", false
}

func logCSVCachePersist(csvName string, cachedPath string, err error) {
	if err != nil {
		log.Printf("csv cache: persist %s failed: %v", csvName, err)
		return
	}
	if cachedPath != "" {
		log.Printf("csv cache: kept shared copy %s", cachedPath)
	}
}
