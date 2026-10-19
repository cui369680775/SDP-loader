package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestHandleBundleAssetServesWireGuardCompatFiles(t *testing.T) {
	bundleDir := t.TempDir()
	assetPath := filepath.Join(bundleDir, "assets", "wireguard-compat")
	if err := os.MkdirAll(assetPath, 0o755); err != nil {
		t.Fatal(err)
	}
	want := "wireguard bundle"
	if err := os.WriteFile(filepath.Join(assetPath, "wireguard-linux-compat.tar.xz"), []byte(want), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("GET", "/api/bundle/assets/wireguard-compat/wireguard-linux-compat.tar.xz", nil)

	server.handleBundleAsset(recorder, request)

	if recorder.Code != 200 {
		t.Fatalf("status=%d body=%q", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Body.String(); got != want {
		t.Fatalf("body=%q, want %q", got, want)
	}
}

func TestHandleBundleAssetRejectsTraversal(t *testing.T) {
	server := &Server{bundleDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest("GET", "/api/bundle/assets/../SHA256SUMS", nil)

	server.handleBundleAsset(recorder, request)

	if recorder.Code != 404 {
		t.Fatalf("status=%d, want 404", recorder.Code)
	}
}
