package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func serveCategrafArchive(t *testing.T, archive []byte, capture *[]string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if capture != nil {
			*capture = append(*capture, r.Header.Get("X-Agent-ID")+"|"+r.Header.Get("X-Agent-Token")+"|"+r.URL.Path)
		}
		if r.URL.Path != "/api/monitor/categraf/archive" || r.URL.Query().Get("arch") != "amd64" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(archive)
	}))
	t.Cleanup(server.Close)
	return server
}

func buildCategrafArchiveFixture(t *testing.T) ([]byte, string) {
	t.Helper()
	var archive bytes.Buffer
	gzipWriter := gzip.NewWriter(&archive)
	tarWriter := tar.NewWriter(gzipWriter)
	writeEntry := func(name string, mode int64, body []byte) {
		t.Helper()
		typeflag := byte(tar.TypeReg)
		if body == nil {
			typeflag = tar.TypeDir
		}
		size := int64(len(body))
		if body == nil {
			size = 0
		}
		if err := tarWriter.WriteHeader(&tar.Header{Name: name, Typeflag: typeflag, Mode: mode, Size: size}); err != nil {
			t.Fatal(err)
		}
		if body != nil {
			if _, err := tarWriter.Write(body); err != nil {
				t.Fatal(err)
			}
		}
	}
	writeEntry("categraf-v0.5.17", 0o750, nil)
	writeEntry("categraf-v0.5.17/categraf", 0o750, []byte("#!/bin/sh\n"))
	writeEntry("categraf-v0.5.17/conf", 0o750, nil)
	writeEntry("categraf-v0.5.17/conf/config.toml", 0o640, []byte("# placeholder\n"))
	if err := tarWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(archive.Bytes())
	return archive.Bytes(), hex.EncodeToString(digest[:])
}

// The pull download must authenticate as this Agent and land on the Manager's
// archive route, so a slow reverse poll channel never carries the payload.
func TestDownloadCategrafArchiveFetchesAndAuthenticates(t *testing.T) {
	content := []byte("archive-bytes")
	digest := sha256.Sum256(content)
	var captured []string
	manager := serveCategrafArchive(t, content, &captured)
	server := &Server{
		managerURLs: []string{manager.URL},
		managerURL:  manager.URL,
		agentID:     "agt-1",
		authToken:   "issued-token",
	}

	data, err := server.downloadCategrafArchive("/api/monitor/categraf/archive?arch=amd64", hex.EncodeToString(digest[:]))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, content) {
		t.Fatalf("downloaded %q, want %q", data, content)
	}
	if len(captured) != 1 {
		t.Fatalf("captured %d requests, want 1: %v", len(captured), captured)
	}
	want := "agt-1|issued-token|/api/monitor/categraf/archive"
	if captured[0] != want {
		t.Fatalf("request = %q, want %q", captured[0], want)
	}
}

func TestDownloadCategrafArchiveUsesConfiguredManagerTLSPolicy(t *testing.T) {
	content := []byte("archive-bytes")
	digest := sha256.Sum256(content)
	manager := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/monitor/categraf/archive" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(content)
	}))
	t.Cleanup(manager.Close)
	server := &Server{
		managerURLs:               []string{manager.URL},
		managerInsecureSkipVerify: true,
		agentID:                   "agt-1",
		authToken:                 "tok",
	}

	data, err := server.downloadCategrafArchive("/api/monitor/categraf/archive?arch=amd64", hex.EncodeToString(digest[:]))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, content) {
		t.Fatalf("downloaded %q, want %q", data, content)
	}
}

// A corrupt answer from one Manager URL must fall through to the next instead
// of failing the install with a wrong digest.
func TestDownloadCategrafArchiveFallsBackAcrossManagerURLs(t *testing.T) {
	content := []byte("archive-bytes")
	digest := sha256.Sum256(content)
	corrupt := serveCategrafArchive(t, []byte("tampered"), nil)
	good := serveCategrafArchive(t, content, nil)
	server := &Server{managerURLs: []string{corrupt.URL, good.URL}, agentID: "agt-1", authToken: "tok"}

	data, err := server.downloadCategrafArchive("/api/monitor/categraf/archive?arch=amd64", hex.EncodeToString(digest[:]))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(data, content) {
		t.Fatalf("downloaded %q, want %q", data, content)
	}
}

func TestDownloadCategrafArchiveRejectsMismatchedDigest(t *testing.T) {
	manager := serveCategrafArchive(t, []byte("archive-bytes"), nil)
	server := &Server{managerURLs: []string{manager.URL}, agentID: "agt-1", authToken: "tok"}

	if _, err := server.downloadCategrafArchive("/api/monitor/categraf/archive?arch=amd64", strings.Repeat("0", 64)); err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("digest mismatch should fail the download, got %v", err)
	}
}

// A Manager that cannot serve the archive (route missing, credentials
// rejected) must surface as a 502, distinct from the 409 that triggers the
// legacy inline fallback.
func TestCategrafStartReportsDownloadFailureAsBadGateway(t *testing.T) {
	manager := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "route missing", http.StatusNotFound)
	}))
	t.Cleanup(manager.Close)
	server := &Server{
		workDir:     t.TempDir(),
		managerURLs: []string{manager.URL},
		agentID:     "agt-1",
		authToken:   "tok",
	}
	body, err := json.Marshal(ManagedCategrafRequest{
		MonitorRunID:  "monitor-1",
		NodeID:        "103",
		ConfigTOML:    "[[inputs.cpu]]",
		ArchivePath:   "/api/monitor/categraf/archive?arch=amd64",
		ArchiveSHA256: strings.Repeat("a", 64),
	})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	server.handleCategrafStart(recorder, httptest.NewRequest(http.MethodPost, "/api/monitor/categraf/start", bytes.NewReader(body)))
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("start handler = %d, want 502; body=%s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "download Categraf archive") {
		t.Fatalf("start error should explain the download failure: %s", recorder.Body.String())
	}
	if binaryPath, _ := server.managedCategrafFingerprint(); binaryPath != "" {
		t.Fatalf("nothing should be installed after a failed download: %s", binaryPath)
	}
}

// The happy path: the archive is pulled, verified, unpacked and the managed
// release becomes recognisable to the fingerprint probe. The process launch
// itself is platform-dependent for the fixture (a shebang script), so only the
// install outcome is asserted.
func TestCategrafStartInstallsPulledArchive(t *testing.T) {
	content, archiveSHA := buildCategrafArchiveFixture(t)
	manager := serveCategrafArchive(t, content, nil)
	server := &Server{
		workDir:      t.TempDir(),
		managerURLs:  []string{manager.URL},
		agentID:      "agt-1",
		authToken:    "tok",
		categrafJobs: map[string]*managedCategraf{},
	}
	body, err := json.Marshal(ManagedCategrafRequest{
		MonitorRunID:  "monitor-1",
		NodeID:        "103",
		ConfigTOML:    "[[inputs.cpu]]",
		ArchivePath:   "/api/monitor/categraf/archive?arch=amd64",
		ArchiveSHA256: archiveSHA,
		HostsRun:      boolPtr(false),
	})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	server.handleCategrafStart(recorder, httptest.NewRequest(http.MethodPost, "/api/monitor/categraf/start", bytes.NewReader(body)))
	// 200 = started; 502 = installed but the shebang fixture cannot be executed
	// on this platform. Anything else means the install path itself was
	// rejected (400/409) or the setup around it failed (500).
	switch recorder.Code {
	case http.StatusBadRequest, http.StatusConflict, http.StatusInternalServerError:
		t.Fatalf("start handler = %d; body=%s", recorder.Code, recorder.Body.String())
	}
	binaryPath, fingerprint := server.managedCategrafFingerprint()
	if binaryPath == "" || fingerprint != archiveSHA[:12] {
		t.Fatalf("managed fingerprint = %q (binary %q), want %q", fingerprint, binaryPath, archiveSHA[:12])
	}
	if server.categrafBin != binaryPath {
		t.Fatalf("categrafBin = %q, want the installed binary %q", server.categrafBin, binaryPath)
	}
}
