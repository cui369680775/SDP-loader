package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestWebDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	index := `<!doctype html><html><head><title>SDP</title></head><body><div id="root"></div></body></html>`
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(index), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app-abc.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestWebUIServesInjectedIndex(t *testing.T) {
	ui, err := newWebUI(writeTestWebDir(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ui.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `name="sdp-web-runtime"`) {
		t.Fatal("runtime marker missing from served index")
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("index cache-control=%q", got)
	}
}

func TestWebUIFallsBackToIndexForSpaRoutes(t *testing.T) {
	ui, err := newWebUI(writeTestWebDir(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ui.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/workspace/run/123", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `id="root"`) {
		t.Fatalf("status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestWebUIMissingAssetIsNotFound(t *testing.T) {
	ui, err := newWebUI(writeTestWebDir(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ui.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/missing.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status=%d", rec.Code)
	}
}

func TestWebUIUnknownAPIIsJSON404(t *testing.T) {
	ui, err := newWebUI(writeTestWebDir(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ui.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status=%d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("content-type=%q", ct)
	}
}

func TestWebUIAssetIsImmutable(t *testing.T) {
	ui, err := newWebUI(writeTestWebDir(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	ui.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app-abc.js", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Fatalf("cache-control=%q", got)
	}
}

func TestWebModelRoundTrip(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	put := httptest.NewRequest(http.MethodPut, "/api/web/model", strings.NewReader(`{"run":{"concurrency":5}}`))
	rec := httptest.NewRecorder()
	s.handleWebModel(rec, put)
	if rec.Code != http.StatusOK {
		t.Fatalf("put status=%d body=%s", rec.Code, rec.Body.String())
	}

	get := httptest.NewRequest(http.MethodGet, "/api/web/model", nil)
	rec = httptest.NewRecorder()
	s.handleWebModel(rec, get)
	if rec.Code != http.StatusOK {
		t.Fatalf("get status=%d", rec.Code)
	}
	if got := strings.TrimSpace(rec.Body.String()); got != `{"run":{"concurrency":5}}` {
		t.Fatalf("body=%q", got)
	}
}

func TestWebModelRejectsNonObject(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	rec := httptest.NewRecorder()
	s.handleWebModel(rec, httptest.NewRequest(http.MethodPut, "/api/web/model", strings.NewReader(`[1,2]`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d", rec.Code)
	}
}

func TestWebModelEmptyStoreIsNull(t *testing.T) {
	s := &Server{localWorkDir: t.TempDir()}
	rec := httptest.NewRecorder()
	s.handleWebModel(rec, httptest.NewRequest(http.MethodGet, "/api/web/model", nil))
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "null" {
		t.Fatalf("status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestSelfSignedCertIsUsable(t *testing.T) {
	certFile, keyFile, err := loadOrCreateSelfSignedCert(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tls.LoadX509KeyPair(certFile, keyFile); err != nil {
		t.Fatalf("generated pair is not loadable: %v", err)
	}
	// A second call must reuse the pair rather than churning it on every start.
	certBefore, err := os.ReadFile(certFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := loadOrCreateSelfSignedCert(filepath.Dir(certFile)); err != nil {
		t.Fatal(err)
	}
	certAfter, err := os.ReadFile(certFile)
	if err != nil {
		t.Fatal(err)
	}
	if string(certBefore) != string(certAfter) {
		t.Fatal("certificate was regenerated although local names did not change")
	}
}
