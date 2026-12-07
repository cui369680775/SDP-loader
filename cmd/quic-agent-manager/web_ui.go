package main

import (
	"bytes"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// webUI serves the built GUI (gui-modern/dist) straight from disk when the
// Manager runs as a Linux web service. It is a single-page React app, so any
// path that is not an existing file and not an /api endpoint falls back to
// index.html; without that fallback a browser refresh would 404.
type webUI struct {
	dir   string
	index []byte
}

func newWebUI(dir string) (*webUI, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(abs, "index.html"))
	if err != nil {
		return nil, err
	}
	return &webUI{dir: abs, index: injectWebRuntime(raw)}, nil
}

// injectWebRuntime marks the page as Manager-served. The frontend uses that
// marker to call window.location.origin instead of 127.0.0.1:60443, which in a
// browser would point at the operator's own machine.
func injectWebRuntime(index []byte) []byte {
	const marker = `<meta name="sdp-web-runtime" content="manager">`
	if bytes.Contains(index, []byte(marker)) {
		return index
	}
	i := bytes.Index(index, []byte("</head>"))
	if i < 0 {
		return index
	}
	out := make([]byte, 0, len(index)+len(marker))
	out = append(out, index[:i]...)
	out = append(out, marker...)
	out = append(out, index[i:]...)
	return out
}

func (u *webUI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "same-origin")

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	clean := path.Clean("/" + strings.TrimPrefix(r.URL.Path, "/"))
	if clean == "/api" || strings.HasPrefix(clean, "/api/") {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"not found"}`))
		return
	}

	rel := strings.TrimPrefix(clean, "/")
	if rel != "" {
		full := filepath.Join(u.dir, filepath.FromSlash(rel))
		if strings.HasPrefix(full, u.dir+string(filepath.Separator)) {
			if info, err := os.Stat(full); err == nil && !info.IsDir() {
				setWebAssetCache(w, rel)
				http.ServeFile(w, r, full)
				return
			}
		}
		// A missing asset must be a 404, never index.html: returning HTML for a
		// .js request turns a packaging mistake into a confusing syntax error.
		if ext := path.Ext(clean); ext != "" && ext != ".html" {
			http.NotFound(w, r)
			return
		}
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(u.index))
}

func setWebAssetCache(w http.ResponseWriter, rel string) {
	normalized := strings.ReplaceAll(rel, "\\", "/")
	switch {
	case strings.HasPrefix(normalized, "assets/"):
		// Vite fingerprints these names, so the bytes never change in place.
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	case normalized == "build-info.json":
		w.Header().Set("Cache-Control", "no-store")
	default:
		w.Header().Set("Cache-Control", "no-cache")
	}
}
