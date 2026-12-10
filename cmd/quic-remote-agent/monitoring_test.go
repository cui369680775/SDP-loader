package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/golang/snappy"
	"github.com/prometheus/prometheus/prompb"
	"quic-loader/internal/agentupdate"
)

func TestInstallManagedCategrafArchive(t *testing.T) {
	var archive bytes.Buffer
	gzipWriter := gzip.NewWriter(&archive)
	tarWriter := tar.NewWriter(gzipWriter)
	if err := tarWriter.WriteHeader(&tar.Header{Name: "categraf-v0.5.16", Typeflag: tar.TypeDir, Mode: 0o750}); err != nil {
		t.Fatal(err)
	}
	binary := []byte("#!/bin/sh\n")
	if err := tarWriter.WriteHeader(&tar.Header{Name: "categraf-v0.5.16/categraf", Typeflag: tar.TypeReg, Mode: 0o750, Size: int64(len(binary))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tarWriter.Write(binary); err != nil {
		t.Fatal(err)
	}
	if err := tarWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(archive.Bytes())
	encoded := base64.StdEncoding.EncodeToString(archive.Bytes())
	workDir := t.TempDir()
	path, err := installManagedCategrafArchive(workDir, "", encoded, hex.EncodeToString(digest[:]))
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(path) != "categraf" {
		t.Fatalf("unexpected binary path: %s", path)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != string(binary) {
		t.Fatalf("unexpected binary content: %q", content)
	}
	second, err := installManagedCategrafArchive(workDir, "", encoded, hex.EncodeToString(digest[:]))
	if err != nil || second != path {
		t.Fatalf("expected idempotent install, path=%q err=%v", second, err)
	}
}

func TestCopyManagedCategrafConfigCopiesInputsWithoutOverwritingRuntimeConfig(t *testing.T) {
	root := t.TempDir()
	binaryPath := filepath.Join(root, "categraf-v0.5.17", "categraf")
	sourceDir := filepath.Join(root, "categraf-v0.5.17", "conf")
	if err := os.MkdirAll(filepath.Join(sourceDir, "input.cpu"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binaryPath, []byte("binary"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sourceDir, "config.toml"), []byte("old runtime config"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sourceDir, "input.cpu", "cpu.toml"), []byte("collect_per_cpu = false"), 0o600); err != nil {
		t.Fatal(err)
	}
	targetDir := filepath.Join(root, "run", "conf")
	if err := copyManagedCategrafConfig(binaryPath, targetDir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(targetDir, "input.cpu", "cpu.toml")); err != nil {
		t.Fatalf("input config was not copied: %v", err)
	}
	if _, err := os.Stat(filepath.Join(targetDir, "config.toml")); !os.IsNotExist(err) {
		t.Fatalf("runtime config should be generated after input copy, err=%v", err)
	}
}

func TestManagedCategrafFingerprintSurvivesRestart(t *testing.T) {
	var archive bytes.Buffer
	gzipWriter := gzip.NewWriter(&archive)
	tarWriter := tar.NewWriter(gzipWriter)
	if err := tarWriter.WriteHeader(&tar.Header{Name: "categraf-v0.5.17", Typeflag: tar.TypeDir, Mode: 0o750}); err != nil {
		t.Fatal(err)
	}
	binary := []byte("#!/bin/sh\n")
	if err := tarWriter.WriteHeader(&tar.Header{Name: "categraf-v0.5.17/categraf", Typeflag: tar.TypeReg, Mode: 0o750, Size: int64(len(binary))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tarWriter.Write(binary); err != nil {
		t.Fatal(err)
	}
	if err := tarWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gzipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(archive.Bytes())
	expectedFingerprint := hex.EncodeToString(digest[:])[:managedCategrafFingerprintLength]
	workDir := t.TempDir()

	// A fresh Agent has nothing installed, so the manager must ship the archive.
	fresh := &Server{workDir: workDir}
	if binaryPath, fingerprint := fresh.managedCategrafFingerprint(); binaryPath != "" || fingerprint != "" {
		t.Fatalf("expected no managed release, got path=%q fingerprint=%q", binaryPath, fingerprint)
	}

	installed, err := installManagedCategrafArchive(workDir, "", base64.StdEncoding.EncodeToString(archive.Bytes()), hex.EncodeToString(digest[:]))
	if err != nil {
		t.Fatal(err)
	}

	// A restarted Agent has an empty categrafBin but must still find the release
	// on disk, otherwise the manager resends the whole archive every time.
	restarted := &Server{workDir: workDir}
	binaryPath, fingerprint := restarted.managedCategrafFingerprint()
	if binaryPath != installed {
		t.Fatalf("fingerprint scan binary = %q, want %q", binaryPath, installed)
	}
	if fingerprint != expectedFingerprint {
		t.Fatalf("fingerprint = %q, want %q", fingerprint, expectedFingerprint)
	}
	if resolved, err := restarted.resolveCategraf(); err != nil || resolved != installed {
		t.Fatalf("resolveCategraf after restart = %q err=%v, want %q", resolved, err, installed)
	}
}

func TestInstallManagedCategrafArchiveRejectsTraversal(t *testing.T) {
	var archive bytes.Buffer
	gzipWriter := gzip.NewWriter(&archive)
	tarWriter := tar.NewWriter(gzipWriter)
	payload := []byte("bad")
	if err := tarWriter.WriteHeader(&tar.Header{Name: "../categraf", Typeflag: tar.TypeReg, Mode: 0o750, Size: int64(len(payload))}); err != nil {
		t.Fatal(err)
	}
	_, _ = tarWriter.Write(payload)
	_ = tarWriter.Close()
	_ = gzipWriter.Close()
	digest := sha256.Sum256(archive.Bytes())
	_, err := installManagedCategrafArchive(t.TempDir(), "", base64.StdEncoding.EncodeToString(archive.Bytes()), hex.EncodeToString(digest[:]))
	if err == nil || !strings.Contains(err.Error(), "unsafe") {
		t.Fatalf("expected unsafe path error, got %v", err)
	}
}

func TestMonitoringPrometheusCollectsAndPersists(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/query" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer monitor-secret" {
			t.Fatalf("authorization=%q", got)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "success", "data": map[string]any{"resultType": "vector", "result": []any{map[string]any{"value": []any{float64(time.Now().Unix()), "42.5"}}}}})
	}))
	defer server.Close()

	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-prometheus-test",
		Source:       "prometheus",
		IntervalSec:  5,
		Prometheus:   MonitoringPrometheusConfig{URL: server.URL, BearerToken: "monitor-secret"},
		Nodes:        []MonitoringNode{{NodeID: "app-01", Selector: `instance="app-01:9100"`}},
	})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(manager.snapshot(run, time.Time{}).Series) > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	snapshot := manager.snapshot(run, time.Time{})
	if snapshot.Coverage.Reporting != 1 || len(snapshot.Series) == 0 {
		t.Fatalf("expected resource samples, got %+v", snapshot)
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
	if snapshot := manager.snapshot(run, time.Time{}); snapshot.State != "completed" {
		t.Fatalf("state=%s", snapshot.State)
	}
}

func TestMonitoringPrometheusUsesPerNodeAuthenticationWithoutExposingTokens(t *testing.T) {
	seenTokens := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenTokens <- r.Header.Get("Authorization")
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "success", "data": map[string]any{"resultType": "vector", "result": []any{map[string]any{"value": []any{float64(time.Now().Unix()), "1"}}}}})
	}))
	defer server.Close()

	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-node-auth-test",
		Source:       "prometheus",
		IntervalSec:  120,
		Nodes: []MonitoringNode{
			{NodeID: "app-01", Source: "prometheus", PrometheusURL: server.URL, BearerToken: "token-one"},
			{NodeID: "app-02", Source: "prometheus", PrometheusURL: server.URL, BearerToken: "token-two"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer manager.stop(run.id) //nolint:errcheck

	want := map[string]bool{"Bearer token-one": false, "Bearer token-two": false}
	deadline := time.After(2 * time.Second)
	for remaining := 2; remaining > 0; {
		select {
		case token := <-seenTokens:
			if _, ok := want[token]; ok && !want[token] {
				want[token] = true
				remaining--
			}
		case <-deadline:
			t.Fatalf("did not observe both node tokens: %+v", want)
		}
	}
	for _, node := range manager.snapshot(run, time.Time{}).Nodes {
		if node.BearerToken != "" {
			t.Fatalf("snapshot exposed bearer token for %s", node.NodeID)
		}
	}
}

func TestSelfUpdatePreflightVerifiesManagerBundleReachability(t *testing.T) {
	manager := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bundle/info" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"bundle_ready":    true,
			"bundle_version":  agentVersion,
			"bundle_manifest": map[string]any{"bundle_revision": "release-revision"},
		})
	}))
	defer manager.Close()

	server := &Server{}
	req := httptest.NewRequest(http.MethodPost, "/api/self/update/preflight", strings.NewReader(`{"manager_url":"`+manager.URL+`"}`))
	rec := httptest.NewRecorder()
	server.handleSelfUpdatePreflight(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["reachable"] != true || got["bundle_version"] != agentVersion || got["bundle_revision"] != "release-revision" {
		t.Fatalf("unexpected preflight response: %#v", got)
	}
}

func TestSelfUpdatePreflightUsesConfiguredManagerTLSPolicy(t *testing.T) {
	manager := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bundle/info" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"bundle_ready":    true,
			"bundle_version":  agentVersion,
			"bundle_manifest": map[string]any{"bundle_revision": "release-revision"},
		})
	}))
	defer manager.Close()

	server := &Server{managerInsecureSkipVerify: true}
	req := httptest.NewRequest(http.MethodPost, "/api/self/update/preflight", strings.NewReader(`{"manager_url":"`+manager.URL+`"}`))
	rec := httptest.NewRecorder()
	server.handleSelfUpdatePreflight(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200 from self-signed Manager, got %d: %s", rec.Code, rec.Body.String())
	}
}

func newBundleInfoManager(t *testing.T) *httptest.Server {
	t.Helper()
	manager := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bundle/info" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"bundle_ready":    true,
			"bundle_version":  agentVersion,
			"bundle_manifest": map[string]any{"bundle_revision": "release-revision"},
		})
	}))
	t.Cleanup(manager.Close)
	return manager
}

func TestSelfUpdatePreflightFallsBackToConfiguredManagerURL(t *testing.T) {
	manager := newBundleInfoManager(t)
	server := &Server{managerURLs: []string{manager.URL}}
	req := httptest.NewRequest(http.MethodPost, "/api/self/update/preflight", strings.NewReader(`{"manager_url":"http://127.0.0.1:1"}`))
	rec := httptest.NewRecorder()
	server.handleSelfUpdatePreflight(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["reachable"] != true {
		t.Fatalf("expected reachable response, got: %#v", got)
	}
	if got["manager_url"] != manager.URL {
		t.Fatalf("expected fallback to configured manager URL %s, got: %v", manager.URL, got["manager_url"])
	}
}

func TestSelfUpdatePreflightReportsAllCandidatesUnreachable(t *testing.T) {
	server := &Server{managerURLs: []string{"http://127.0.0.1:1"}}
	req := httptest.NewRequest(http.MethodPost, "/api/self/update/preflight", strings.NewReader(`{"manager_url":"http://127.0.0.1:2"}`))
	rec := httptest.NewRecorder()
	server.handleSelfUpdatePreflight(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected HTTP 502, got %d: %s", rec.Code, rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["reachable"] != false {
		t.Fatalf("expected unreachable response, got: %#v", got)
	}
	tried, _ := got["tried_urls"].(string)
	if !strings.Contains(tried, "http://127.0.0.1:2") || !strings.Contains(tried, "http://127.0.0.1:1") {
		t.Fatalf("expected tried_urls to list every candidate, got: %v", tried)
	}
}

func TestResolveReachableManagerURLPrefersPreferredThenFallback(t *testing.T) {
	manager := newBundleInfoManager(t)
	server := &Server{managerURLs: []string{manager.URL}}
	got, err := server.resolveReachableManagerURL("http://127.0.0.1:1")
	if err != nil {
		t.Fatalf("expected fallback URL, got error: %v", err)
	}
	if got != manager.URL {
		t.Fatalf("expected %s, got %s", manager.URL, got)
	}
}

func TestResolveReachableManagerURLRejectsWhenNothingAnswers(t *testing.T) {
	server := &Server{managerURLs: []string{"http://127.0.0.1:1"}}
	if _, err := server.resolveReachableManagerURL("http://127.0.0.1:2"); err == nil {
		t.Fatal("expected error when no candidate Manager URL answers")
	}
}

func TestManagerURLCandidatesDeduplicatesAndNormalizes(t *testing.T) {
	got := managerURLCandidates("1.203.158.118:10025/", []string{"http://1.203.158.118:10025", "http://172.11.3.16:18081", ""})
	want := []string{"http://1.203.158.118:10025", "http://172.11.3.16:18081"}
	if len(got) != len(want) {
		t.Fatalf("candidates = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("candidates = %#v, want %#v", got, want)
		}
	}
}

func TestReleaseVersionAtLeastAllowsUpgradeAndRejectsDowngrade(t *testing.T) {
	if !agentupdate.ReleaseVersionAtLeast("0.5.46", "0.5.45") {
		t.Fatal("newer manager bundle should be accepted for self update")
	}
	if !agentupdate.ReleaseVersionAtLeast("v0.5.45", "0.5.45") {
		t.Fatal("matching release with v prefix should be accepted")
	}
	if agentupdate.ReleaseVersionAtLeast("0.5.44", "0.5.45") {
		t.Fatal("older manager bundle must be rejected")
	}
}

func TestMonitoringCPUQueryUsesInstantRateWindow(t *testing.T) {
	query := monitoringMetricDefinitions[0].query(`job="node-exporter",instance="127.0.0.1"`)
	if !strings.Contains(query, `irate(node_cpu_seconds_total{mode="idle",job="node-exporter",instance="127.0.0.1"}[3m])`) {
		t.Fatalf("unexpected cpu query: %s", query)
	}
}

func TestMonitoringDefaultsToTenSecondInterval(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-default-interval",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if run.req.IntervalSec != 10 {
		t.Fatalf("interval=%d, want 10", run.req.IntervalSec)
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
}

func TestMonitoringListReturnsSummariesWithoutSeries(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-list-summary",
		TestRunID:    "test-list-summary",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = manager.stop(run.id) })
	value := 42.0
	manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: time.Now(), Value: &value})

	list := manager.list()
	if len(list) != 1 {
		t.Fatalf("list length=%d, want 1", len(list))
	}
	if list[0].MonitorRunID != run.id || list[0].TestRunID != "test-list-summary" {
		t.Fatalf("unexpected run identity: %+v", list[0])
	}
	if list[0].Coverage != (MonitoringCoverage{Expected: 1, Reporting: 1}) {
		t.Fatalf("unexpected coverage: %+v", list[0].Coverage)
	}
	if list[0].Series != nil {
		t.Fatalf("task list must not include full series: %+v", list[0].Series)
	}

	server := &Server{monitoring: manager}
	recorder := httptest.NewRecorder()
	server.handleMonitoringRuns(recorder, httptest.NewRequest(http.MethodGet, "/api/monitor/runs", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("list endpoint status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var response struct {
		Runs []MonitoringSnapshot `json:"runs"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if len(response.Runs) != 1 || response.Runs[0].MonitorRunID != run.id {
		t.Fatalf("unexpected endpoint response: %+v", response.Runs)
	}
}

func TestMonitoringMixedSourcesKeepsCategrafOutOfPrometheusQueries(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-mixed-sources",
		Source:       "mixed",
		Prometheus:   MonitoringPrometheusConfig{URL: "http://127.0.0.1:1"},
		Nodes: []MonitoringNode{
			{NodeID: "prometheus-node", Source: "prometheus"},
			{NodeID: "categraf-node", Source: "categraf"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if run.req.Source != "mixed" {
		t.Fatalf("source=%q, want mixed", run.req.Source)
	}
	if !monitoringHasSource(run.req.Nodes, "categraf") || !monitoringHasSource(run.req.Nodes, "prometheus") {
		t.Fatalf("unexpected node sources: %+v", run.req.Nodes)
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
}

func TestMonitoringRemoteWriteRejectsUnknownAndAcceptsWhitelistedMetric(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-categraf-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01", LabelName: "ident", LabelValue: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	request := prompb.WriteRequest{Timeseries: []prompb.TimeSeries{
		{Labels: []prompb.Label{{Name: "__name__", Value: "cpu_usage_active"}, {Name: "ident", Value: "app-01"}}, Samples: []prompb.Sample{{Timestamp: time.Now().UnixMilli(), Value: 77.1}}},
		{Labels: []prompb.Label{{Name: "__name__", Value: "unknown_metric"}, {Name: "ident", Value: "app-01"}}, Samples: []prompb.Sample{{Timestamp: time.Now().UnixMilli(), Value: 1}}},
	}}
	body, err := request.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{monitoring: manager}
	httpRequest := httptest.NewRequest(http.MethodPost, "/api/monitor/runs/monitor-categraf-test/remote-write", strings.NewReader(string(snappy.Encode(nil, body))))
	httpRequest.Header.Set("X-Monitor-Token", run.writeToken)
	recorder := httptest.NewRecorder()
	server.handleMonitoringRun(recorder, httpRequest)
	if recorder.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	snapshot := manager.snapshot(run, time.Time{})
	if len(snapshot.Series) != 1 || snapshot.Series[0].Metric != "cpu_usage_pct" {
		t.Fatalf("unexpected series: %+v", snapshot.Series)
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
}

// TestMonitoringAddPointCapsSeriesLengthAndKeepsNewest guards against
// unbounded growth of a single (node, metric) series. Before
// monitoringMaxPointsPerSeries existed, a long-running monitor run would
// accumulate points forever; a full snapshot of that series is what a
// since-less poll returns, and that response is proxied through the reverse
// command channel's fixed 32 MiB ceiling (reverseMaxResponseBytes in
// reverse_session.go), so an unbounded series eventually makes every future
// snapshot poll for this run fail outright.
func TestMonitoringAddPointCapsSeriesLengthAndKeepsNewest(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-cap-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-24 * time.Hour)
	total := monitoringMaxPointsPerSeries + 50
	for i := 0; i < total; i++ {
		value := float64(i)
		manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: base.Add(time.Duration(i) * time.Second), Value: &value})
	}
	snapshot := manager.snapshot(run, time.Time{})
	if len(snapshot.Series) != 1 {
		t.Fatalf("expected exactly one series, got %d", len(snapshot.Series))
	}
	points := snapshot.Series[0].Points
	if len(points) != monitoringMaxPointsPerSeries {
		t.Fatalf("series length=%d, want %d (cap not enforced)", len(points), monitoringMaxPointsPerSeries)
	}
	// The oldest points (value 0..49) must have been dropped, not the newest.
	if *points[0].Value != 50 {
		t.Fatalf("oldest retained point value=%v, want 50 (points 0-49 should have been evicted)", *points[0].Value)
	}
	if last := *points[len(points)-1].Value; last != float64(total-1) {
		t.Fatalf("newest retained point value=%v, want %v", last, float64(total-1))
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
}

// TestMonitoringSnapshotCursorUsesSampleClockNotWallClock guards against the
// Cursor field regressing back to the collector process's wall clock. If a
// caller polls with `since=<returned cursor>` and the sample source's clock
// lags behind this process's clock, a wall-clock cursor would silently and
// permanently filter out every sample in between on the next poll (see the
// snapshot function's cursorAt comment). The cursor must instead track the
// latest point.At actually returned.
func TestMonitoringSnapshotCursorUsesSampleClockNotWallClock(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-cursor-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a sample source whose clock lags a full hour behind this
	// process's wall clock.
	sampleAt := time.Now().Add(-time.Hour)
	value := 12.5
	manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: sampleAt, Value: &value})

	snapshot := manager.snapshot(run, time.Time{})
	if snapshot.Cursor == "" {
		t.Fatal("expected a non-empty cursor after at least one point was recorded")
	}
	cursorMillis, parseErr := strconv.ParseInt(snapshot.Cursor, 10, 64)
	if parseErr != nil {
		t.Fatalf("cursor %q is not a millisecond timestamp: %v", snapshot.Cursor, parseErr)
	}
	cursorAt := time.UnixMilli(cursorMillis)
	// Cursor is serialized with millisecond precision (UnixMilli), while
	// sampleAt retains sub-millisecond precision in memory, so compare with a
	// millisecond-scale tolerance rather than exact equality.
	if diff := cursorAt.Sub(sampleAt); diff < -time.Millisecond || diff > time.Millisecond {
		t.Fatalf("cursor=%v, want it to equal the sample timestamp %v (not time.Now(), which would be ~1h later)", cursorAt, sampleAt)
	}
	if _, err := manager.stop(run.id); err != nil {
		t.Fatal(err)
	}
}

// TestMonitoringCoverageCountsEverReportedNodesNotJustSinceWindow guards
// against Coverage.Reporting collapsing on an incremental (since-filtered)
// poll. verifyMonitoringConfiguration in the GUI treats
// coverage.reporting >= coverage.expected as "every node has been observed",
// and polls repeatedly with an ever-advancing since cursor; if Reporting were
// computed only from points inside the since window, a node that reported
// once and then had no new sample in the latest short window would look like
// it stopped reporting even though the run is healthy.
func TestMonitoringCoverageCountsEverReportedNodesNotJustSinceWindow(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-coverage-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}, {NodeID: "app-02"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	value := 1.0
	manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: time.Now().Add(-time.Minute), Value: &value})
	manager.addPoint(run, "app-02", "cpu_usage_pct", "pct", MonitoringPoint{At: time.Now().Add(-time.Minute), Value: &value})

	full := manager.snapshot(run, time.Time{})
	if full.Coverage.Reporting != 2 {
		t.Fatalf("full snapshot coverage.reporting=%d, want 2", full.Coverage.Reporting)
	}
	// A since cursor set to "now" excludes both existing points from the
	// returned series, simulating the next poll in a run that has gone quiet
	// for a moment (e.g. between collection intervals).
	incremental := manager.snapshot(run, time.Now())
	if len(incremental.Series) != 0 {
		t.Fatalf("expected the since filter to exclude all points, got %d series", len(incremental.Series))
	}
	if incremental.Coverage.Reporting != 2 {
		t.Fatalf("incremental snapshot coverage.reporting=%d, want 2 (must count nodes that ever reported, not just this window)", incremental.Coverage.Reporting)
	}
}

func TestMonitoringManagerPrunesExpiredTerminalRuns(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	now := time.Now()
	oldFinished := now.Add(-monitoringRunRetention - time.Minute)
	recentFinished := now.Add(-time.Minute)
	manager.runs["old"] = &monitoringRun{id: "old", state: "completed", finishedAt: &oldFinished}
	manager.runs["recent"] = &monitoringRun{id: "recent", state: "partial", finishedAt: &recentFinished}
	manager.runs["active"] = &monitoringRun{id: "active", state: "collecting"}
	manager.mu.Lock()
	manager.pruneRunsLocked(now)
	manager.mu.Unlock()
	if manager.runs["old"] != nil {
		t.Fatal("expired terminal run was retained")
	}
	if manager.runs["recent"] == nil || manager.runs["active"] == nil {
		t.Fatal("recent terminal or active run was pruned")
	}
}

func TestAppendRotatingJSONLineBoundsTimelineFiles(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "resource_timeline.jsonl")
	for i := 0; i < 20; i++ {
		if err := appendRotatingJSONLine(filePath, map[string]any{"index": i, "value": "0123456789"}, 100, 2); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(filePath + ".1"); err != nil {
		t.Fatalf("timeline backup was not created: %v", err)
	}
	for _, name := range []string{filePath, filePath + ".1", filePath + ".2"} {
		if info, err := os.Stat(name); err == nil && info.Size() > 100 {
			t.Fatalf("timeline file %s exceeded rotation limit: %d", name, info.Size())
		}
	}
}

func TestPruneOldestRemoteCounterBoundsState(t *testing.T) {
	base := time.Now()
	counters := make(map[string]remoteCounter, monitoringMaxRemoteCounters)
	for i := 0; i < monitoringMaxRemoteCounters; i++ {
		counters[strconv.Itoa(i)] = remoteCounter{at: base.Add(time.Duration(i) * time.Second)}
	}
	pruneOldestRemoteCounterLocked(counters)
	if len(counters) != monitoringMaxRemoteCounters-1 {
		t.Fatalf("counter length = %d", len(counters))
	}
	if _, exists := counters["0"]; exists {
		t.Fatal("oldest counter was not evicted")
	}
}

func TestCategrafDeploymentConfigUsesStableNodeLabelAndReceiver(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-config-test",
		TestRunID:    "test-001",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	config, err := buildCategrafRemoteWriteConfig(run, "https://coordinator.example:18080", "app-01")
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{
		`node_id = "app-01"`,
		`url = "https://coordinator.example:18080/api/monitor/runs/monitor-config-test/remote-write"`,
		`X-Monitor-Token`,
	} {
		if !strings.Contains(config, expected) {
			t.Fatalf("missing %q in config: %s", expected, config)
		}
	}
	if _, err := buildCategrafRemoteWriteConfig(run, "not-a-url", "app-01"); err == nil {
		t.Fatal("expected receiver URL validation error")
	}

	ipConfig, err := buildCategrafRemoteWriteConfig(run, "http://10.19.174.104:18082", "10.19.174.104")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(ipConfig, `node_id = "10.19.174.104"`) {
		t.Fatalf("missing IP node ID in config: %s", ipConfig)
	}
	if _, err := buildCategrafRemoteWriteConfig(run, "http://10.19.174.104:18082", "bad\nnode"); err == nil {
		t.Fatal("expected unsafe node ID validation error")
	}
}

func TestNormalizeOfficialCategrafMetrics(t *testing.T) {
	cases := []struct {
		name, want string
		labels     map[string]string
	}{
		{"cpu_usage_active", "cpu_usage_pct", map[string]string{"cpu": "cpu-total"}},
		{"cpu_usage_user", "cpu_user_pct", map[string]string{"cpu": "cpu-total"}},
		{"cpu_usage_system", "cpu_system_pct", map[string]string{"cpu": "cpu-total"}},
		{"cpu_usage_iowait", "cpu_iowait_pct", map[string]string{"cpu": "cpu-total"}},
		{"mem_used_percent", "memory_used_pct", nil},
		{"mem_available", "memory_available_bytes", nil},
		{"mem_free", "memory_free_bytes", nil},
		{"mem_swap_used_percent", "memory_swap_used_pct", nil},
		{"system_load1", "load_1", nil},
		{"system_load5", "load_5", nil},
		{"disk_used_percent", "filesystem_used_pct", map[string]string{"path": "/"}},
		{"disk_io_util", "disk_io_util_pct", nil},
		{"diskio_iops_in_progress", "disk_io_queue_depth", map[string]string{"name": "sda"}},
		{"diskio_io_await", "disk_io_await_ms", map[string]string{"name": "sda"}},
		{"diskio_read_bytes", "disk_read_MBps", map[string]string{"name": "sda"}},
		{"diskio_write_bytes", "disk_write_MBps", map[string]string{"name": "sda"}},
		{"diskio_reads", "disk_read_iops", map[string]string{"name": "sda"}},
		{"diskio_writes", "disk_write_iops", map[string]string{"name": "sda"}},
		{"net_bits_recv", "network_rx_bps", map[string]string{"interface": "eth0"}},
		{"net_bits_sent", "network_tx_bps", map[string]string{"interface": "eth0"}},
		{"netstat_tcp_established", "tcp_established", nil},
		{"cpu_usage_softirq", "cpu_softirq_pct", map[string]string{"cpu": "cpu-total"}},
		{"cpu_usage_softirq", "cpu_softirq_pct_cpu0", map[string]string{"cpu": "cpu0"}},
		{"conntrack_ip_conntrack_count", "nf_conntrack_count", nil},
	}
	for _, tc := range cases {
		got, _, ok := normalizeRemoteMetric(tc.name, tc.labels)
		if !ok || got != tc.want {
			t.Fatalf("%s => %q, %v; want %q, true", tc.name, got, ok, tc.want)
		}
	}
	if _, _, ok := normalizeRemoteMetric("cpu_usage_active", map[string]string{"cpu": "cpu0"}); ok {
		t.Fatal("per-CPU Categraf sample must not duplicate the aggregate CPU curve")
	}
	if _, _, ok := normalizeRemoteMetric("diskio_read_bytes", map[string]string{"name": "dm-0"}); ok {
		t.Fatal("logical volume sample must not duplicate the physical disk throughput curve")
	}
	// MemFree 与 MemAvailable 同拍各来一条时会撞在同一时间戳上，addPoint 只留
	// 先到的那条，可用内存曲线就在两个量之间来回跳（历史 run 反推总内存波动
	// 高达1600%）。两者必须分开落库。
	if got, _, _ := normalizeRemoteMetric("mem_free", nil); got == "memory_available_bytes" {
		t.Fatal("mem_free must not share memory_available_bytes with mem_available")
	}
}

// 速率类指标按设备求和，只要有一个设备这一拍没算出速率，汇总就比真实值低，
// 看起来就是「网络带宽掉到 0」「iops 骤降」。这里断言这种拍不发点、改记缺口。
func TestMonitoringRemoteWriteSkipsPartialRateAggregate(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-rate-guard",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01", LabelName: "ident", LabelValue: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-2 * time.Minute)
	ts := func(offsetSec int) int64 { return base.Add(time.Duration(offsetSec) * time.Second).UnixMilli() }
	request := prompb.WriteRequest{Timeseries: []prompb.TimeSeries{
		{
			Labels: []prompb.Label{
				{Name: "__name__", Value: "net_bits_recv"},
				{Name: "ident", Value: "app-01"},
				{Name: "interface", Value: "eth0"},
			},
			Samples: []prompb.Sample{
				{Timestamp: ts(0), Value: 0},
				{Timestamp: ts(10), Value: 1000},
				{Timestamp: ts(20), Value: 500}, // 计数器重置
				{Timestamp: ts(30), Value: 1500},
			},
		},
		{
			Labels: []prompb.Label{
				{Name: "__name__", Value: "net_bits_recv"},
				{Name: "ident", Value: "app-01"},
				{Name: "interface", Value: "eth1"},
			},
			Samples: []prompb.Sample{
				{Timestamp: ts(0), Value: 0},
				{Timestamp: ts(10), Value: 2000},
				{Timestamp: ts(20), Value: 3000},
				{Timestamp: ts(30), Value: 4000},
			},
		},
	}}
	body, err := request.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{monitoring: manager}
	httpRequest := httptest.NewRequest(http.MethodPost, "/api/monitor/runs/monitor-rate-guard/remote-write", strings.NewReader(string(snappy.Encode(nil, body))))
	httpRequest.Header.Set("X-Monitor-Token", run.writeToken)
	recorder := httptest.NewRecorder()
	server.handleMonitoringRun(recorder, httpRequest)
	if recorder.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}

	snapshot := manager.snapshot(run, time.Time{})
	var series *MonitoringSeries
	for i := range snapshot.Series {
		if snapshot.Series[i].Metric == "network_rx_bps" {
			series = &snapshot.Series[i]
		}
	}
	if series == nil {
		t.Fatalf("network_rx_bps series missing: %+v", snapshot.Series)
	}

	values := map[int64]float64{}
	for _, point := range series.Points {
		values[point.At.UnixMilli()] = *point.Value
	}
	if len(series.Points) != 2 {
		t.Fatalf("points=%d, want 2 (首拍 priming 不算，重置那拍不发)", len(series.Points))
	}
	if got := values[ts(10)]; got != 300 {
		t.Fatalf("point at +10s = %v, want 300 (eth0 100 + eth1 200)", got)
	}
	if got := values[ts(30)]; got != 200 {
		t.Fatalf("point at +30s = %v, want 200 (eth0 100 + eth1 100)", got)
	}
	if _, leaked := values[ts(20)]; leaked {
		t.Fatal("partial aggregate at +20s must not be emitted as a fake low value")
	}

	foundGap := false
	for _, gap := range snapshot.Gaps {
		if gap.At.UnixMilli() == ts(20) && strings.Contains(gap.Reason, "计数器重置") {
			foundGap = true
		}
	}
	if !foundGap {
		t.Fatalf("gaps=%+v, want a 计数器重置 gap at +20s", snapshot.Gaps)
	}
}

func TestRemoteRateFactorDiskBandwidth(t *testing.T) {
	want := 1.0 / (1024 * 1024)
	if got := remoteRateFactor("disk_read_MBps"); got != want || got == 0 {
		t.Fatalf("disk_read_MBps factor = %v, want %v (integer constant division would truncate to 0)", got, want)
	}
	if got := remoteRateFactor("disk_write_MBps"); got != want || got == 0 {
		t.Fatalf("disk_write_MBps factor = %v, want %v", got, want)
	}
	if got := remoteRateFactor("disk_read_iops"); got != 1 {
		t.Fatalf("disk_read_iops factor = %v, want 1", got)
	}
	if got := remoteRateFactor("network_rx_bps"); got != 1 {
		t.Fatalf("network_rx_bps factor = %v, want 1", got)
	}
}

// TestMonitoringRemoteWriteDiskBandwidthComputesMegabytesPerSecond is the
// end-to-end guard for the disk throughput charts: two cumulative
// diskio_read_bytes samples with a 10 MiB delta over 10s must land as
// 1.0 MB/s in the snapshot. Before the remoteRateFactor fix the factor was
// an untyped integer division (`1 / (1024 * 1024)` == 0), so every
// disk_read_MBps / disk_write_MBps point across history was exactly 0 while
// IOPS (factor 1) looked fine.
func TestMonitoringRemoteWriteDiskBandwidthComputesMegabytesPerSecond(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-bandwidth-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01", LabelName: "ident", LabelValue: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-time.Minute)
	request := prompb.WriteRequest{Timeseries: []prompb.TimeSeries{
		{
			Labels: []prompb.Label{
				{Name: "__name__", Value: "diskio_read_bytes"},
				{Name: "ident", Value: "app-01"},
				{Name: "name", Value: "sda"},
			},
			Samples: []prompb.Sample{
				{Timestamp: base.UnixMilli(), Value: 0},
				{Timestamp: base.Add(10 * time.Second).UnixMilli(), Value: 10 * 1024 * 1024},
			},
		},
	}}
	body, err := request.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{monitoring: manager}
	httpRequest := httptest.NewRequest(http.MethodPost, "/api/monitor/runs/monitor-bandwidth-test/remote-write", strings.NewReader(string(snappy.Encode(nil, body))))
	httpRequest.Header.Set("X-Monitor-Token", run.writeToken)
	recorder := httptest.NewRecorder()
	server.handleMonitoringRun(recorder, httpRequest)
	if recorder.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	snapshot := manager.snapshot(run, time.Time{})
	var bandwidth *MonitoringSeries
	for i := range snapshot.Series {
		if snapshot.Series[i].Metric == "disk_read_MBps" {
			bandwidth = &snapshot.Series[i]
		}
	}
	if bandwidth == nil || len(bandwidth.Points) == 0 || bandwidth.Points[0].Value == nil {
		t.Fatalf("disk_read_MBps series missing or empty: %+v", snapshot.Series)
	}
	got := *bandwidth.Points[0].Value
	if got < 0.9999 || got > 1.0001 {
		t.Fatalf("disk_read_MBps = %v, want 1.0 MB/s for a 10 MiB / 10s delta", got)
	}
}

// addPoint must settle duplicates and out-of-order arrivals without scanning or
// re-sorting the whole series, otherwise a 24h run costs billions of
// comparisons while holding the write lock that snapshot reads need.
func TestMonitoringAddPointKeepsSeriesOrderedAndDeduplicated(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run, err := manager.start(MonitoringStartRequest{
		MonitorRunID: "monitor-order-test",
		Source:       "categraf",
		Nodes:        []MonitoringNode{{NodeID: "app-01"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-time.Hour)
	add := func(offset time.Duration, value float64) {
		manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: base.Add(offset), Value: &value})
	}

	add(2*time.Second, 2)
	add(time.Second, 1) // late arrival, must land in order
	add(3*time.Second, 3)
	add(2*time.Second, 99) // duplicate timestamp, must be ignored
	add(0, 0)              // earlier than everything, must land first

	snapshot := manager.snapshot(run, time.Time{})
	points := snapshot.Series[0].Points
	if len(points) != 4 {
		t.Fatalf("points = %d, want 4 (duplicate must be dropped): %+v", len(points), points)
	}
	wantValues := []float64{0, 1, 2, 3}
	for i, point := range points {
		if *point.Value != wantValues[i] {
			t.Fatalf("point %d value = %v, want %v", i, *point.Value, wantValues[i])
		}
		if i > 0 && point.At.Before(points[i-1].At) {
			t.Fatalf("point %d is out of order", i)
		}
	}
}

// Retention used to be enforced only from start(), so a long-lived Agent that
// finished its runs and stopped starting new ones never released their points.
func TestMonitoringPruneRunsDropsExpiredFinishedRuns(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	finished := time.Now().Add(-2 * monitoringRunRetention)
	manager.mu.Lock()
	manager.runs["expired"] = &monitoringRun{
		id:         "expired",
		state:      "completed",
		finishedAt: &finished,
		series:     map[string]*MonitoringSeries{},
	}
	manager.runs["fresh"] = &monitoringRun{
		id:         "fresh",
		state:      "completed",
		finishedAt: func() *time.Time { now := time.Now(); return &now }(),
		series:     map[string]*MonitoringSeries{},
	}
	manager.pruneRunsLocked(time.Now())
	_, hasExpired := manager.runs["expired"]
	_, hasFresh := manager.runs["fresh"]
	manager.mu.Unlock()

	if hasExpired {
		t.Fatal("expired finished run was retained")
	}
	if !hasFresh {
		t.Fatal("recent finished run was pruned")
	}
}

func TestCategrafSweeperStopsCollectorOfTerminalRun(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	finished := time.Now()
	manager.runs["done"] = &monitoringRun{id: "done", state: "completed", finishedAt: &finished}
	server := &Server{monitoring: manager, categrafJobs: map[string]*managedCategraf{}}
	exited := make(chan struct{})
	close(exited)
	server.categrafJobs["categraf-done-1"] = &managedCategraf{ID: "categraf-done-1", MonitorRunID: "done", HostsRun: true, Status: "running", done: exited}

	server.sweepCategrafJobsForRuns()

	if got := server.categrafJobs["categraf-done-1"].Status; got != "stopped" {
		t.Fatalf("collector bound to a terminal run is still %q, want stopped", got)
	}
}

func TestCategrafSweeperStopsCollectorWhoseRunWasPruned(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	server := &Server{monitoring: manager, categrafJobs: map[string]*managedCategraf{}}
	exited := make(chan struct{})
	close(exited)
	server.categrafJobs["categraf-ghost-1"] = &managedCategraf{ID: "categraf-ghost-1", MonitorRunID: "ghost", HostsRun: true, Status: "running", done: exited}

	server.sweepCategrafJobsForRuns()

	if got := server.categrafJobs["categraf-ghost-1"].Status; got != "stopped" {
		t.Fatalf("collector of a pruned run is still %q, want stopped", got)
	}
}

func TestCategrafSweeperKeepsCollectorOfActiveRun(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	manager.runs["live"] = &monitoringRun{id: "live", state: "collecting"}
	server := &Server{monitoring: manager, categrafJobs: map[string]*managedCategraf{}}
	server.categrafJobs["categraf-live-1"] = &managedCategraf{ID: "categraf-live-1", MonitorRunID: "live", HostsRun: true, Status: "running", done: make(chan struct{})}

	server.sweepCategrafJobsForRuns()

	if got := server.categrafJobs["categraf-live-1"].Status; got != "running" {
		t.Fatalf("collector bound to an active run was stopped (status %q)", got)
	}
}

// A collector-only Agent never has the run it feeds in its own run table, so
// that absence must not be read as a terminal run -- otherwise every remote
// collector is stopped one sweep interval after it starts.
func TestCategrafSweeperKeepsCollectorWhoseRunLivesOnAnotherAgent(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	server := &Server{monitoring: manager, categrafJobs: map[string]*managedCategraf{}}
	server.categrafJobs["categraf-remote-1"] = &managedCategraf{ID: "categraf-remote-1", MonitorRunID: "hosted-elsewhere", HostsRun: false, Status: "running", done: make(chan struct{})}

	server.sweepCategrafJobsForRuns()

	if got := server.categrafJobs["categraf-remote-1"].Status; got != "running" {
		t.Fatalf("collector feeding a run on another Agent was stopped (status %q)", got)
	}
}

func TestCategrafJobMetaRoundTrip(t *testing.T) {
	dir := t.TempDir()
	meta := categrafJobMeta{MonitorRunID: "monitor-243", NodeID: "243", HostsRun: true}
	if err := writeCategrafJobMeta(dir, meta); err != nil {
		t.Fatal(err)
	}
	if got := readCategrafJobMeta(dir); got != meta {
		t.Fatalf("sidecar round trip = %+v, want %+v", got, meta)
	}
	if got := readCategrafJobMeta(t.TempDir()); got != (categrafJobMeta{}) {
		t.Fatalf("missing sidecar = %+v, want zero value", got)
	}
}

// A pid file that cannot be tied back to a live collector is adopted as
// "stopped" (so status keeps answering) but is never signalled and never
// removed.
func TestCategrafSweepSparesUnverifiablePidFile(t *testing.T) {
	workDir := t.TempDir()
	dir := filepath.Join(workDir, "categraf", "categraf-stale-1")
	if err := os.MkdirAll(filepath.Join(dir, "conf"), 0o750); err != nil {
		t.Fatal(err)
	}
	pidPath := filepath.Join(dir, "pid")
	if err := os.WriteFile(pidPath, []byte("999999999\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := &Server{workDir: workDir, monitoring: newMonitoringManager(t.TempDir()), categrafJobs: map[string]*managedCategraf{}}

	if reaped := server.sweepOrphanCategrafJobs(); reaped != 0 {
		t.Fatalf("reaped %d processes without a verifiable cmdline, want 0", reaped)
	}
	if _, err := os.Stat(pidPath); err != nil {
		t.Fatalf("pid file of an unverifiable process was removed: %v", err)
	}
	if runtime.GOOS == "linux" {
		if adopted := server.categrafJobs["categraf-stale-1"]; adopted == nil || adopted.Status != "stopped" {
			t.Fatalf("dead collector directory was not adopted as stopped: %+v", adopted)
		}
	}
}

// After a restart the collector this Agent spawned is still alive while the
// job table is empty: the survivor must be re-adopted (so status/stop keep
// reaching it), a survivor whose run lives on another Agent must keep running,
// and only the collector of a run this Agent hosted -- and no longer has -- may
// be reaped.
func TestCategrafSweepAdoptsSurvivorAndReapsRunlessOrphan(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("orphan verification reads /proc cmdline")
	}
	workDir := t.TempDir()
	startCollector := func(name string, hostsRun bool) int {
		dir := filepath.Join(workDir, "categraf", name)
		if err := os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := writeCategrafJobMeta(dir, categrafJobMeta{MonitorRunID: "monitor-" + name, HostsRun: hostsRun}); err != nil {
			t.Fatal(err)
		}
		// The directory path is passed as $0 so the /proc cmdline references it
		// exactly like a real Categraf invocation (-configs <dir>/conf).
		command := exec.Command("sh", "-c", "sleep 60", dir)
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(command.Process.Pid)+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = command.Process.Kill()
			_, _ = command.Process.Wait()
		})
		return command.Process.Pid
	}
	orphanPid := startCollector("categraf-hosted-1", true)
	survivorPid := startCollector("categraf-remote-1", false)
	trackedPid := startCollector("categraf-tracked-1", true)
	server := &Server{workDir: workDir, monitoring: newMonitoringManager(t.TempDir()), categrafJobs: map[string]*managedCategraf{}}
	server.categrafJobs["categraf-tracked-1"] = &managedCategraf{ID: "categraf-tracked-1", MonitorRunID: "live", HostsRun: true, Status: "running", done: make(chan struct{})}

	reaped := server.sweepOrphanCategrafJobs()

	if reaped != 1 {
		t.Fatalf("reaped %d orphan collectors, want 1", reaped)
	}
	waitForCategrafExit(t, orphanPid)
	if !categrafProcessAlive(survivorPid) {
		t.Fatal("collector feeding a run on another Agent was reaped")
	}
	if !categrafProcessAlive(trackedPid) {
		t.Fatal("collector tracked by this process must not be signalled by the sweeper")
	}
	if _, err := os.Stat(filepath.Join(workDir, "categraf", "categraf-tracked-1", "pid")); err != nil {
		t.Fatalf("pid file of a tracked job was removed: %v", err)
	}
	server.mu.Lock()
	survivor := server.categrafJobs["categraf-remote-1"]
	server.mu.Unlock()
	if survivor == nil || survivor.Status != "running" {
		t.Fatalf("surviving collector was not re-adopted as running: %+v", survivor)
	}
	rec := httptest.NewRecorder()
	server.handleCategrafStatus(rec, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id=categraf-remote-1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status of the re-adopted collector = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
}

// A collector that outlived its Agent must still be reachable: the job table is
// rebuilt from the directory, status reports it instead of the 404 the Manager
// used to turn into a failed collector on every poll, and stop terminates it.
func TestCategrafStatusAndStopAdoptCollectorSurvivingRestart(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("collector adoption verifies the /proc cmdline")
	}
	workDir := t.TempDir()
	id := "categraf-monitor-2-1700000000"
	dir := filepath.Join(workDir, "categraf", id)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := writeCategrafJobMeta(dir, categrafJobMeta{MonitorRunID: "monitor-2", NodeID: "243", HostsRun: false}); err != nil {
		t.Fatal(err)
	}
	command := exec.Command("sh", "-c", "sleep 60", dir)
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	pid := command.Process.Pid
	t.Cleanup(func() {
		_ = command.Process.Kill()
		_, _ = command.Process.Wait()
	})
	if err := os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(pid)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "categraf.log"), []byte("remote-write rejected"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := &Server{workDir: workDir, categrafJobs: map[string]*managedCategraf{}}

	rec := httptest.NewRecorder()
	server.handleCategrafStatus(rec, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id="+id, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status after restart = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	var reported struct {
		ID           string `json:"id"`
		MonitorRunID string `json:"monitor_run_id"`
		NodeID       string `json:"node_id"`
		Status       string `json:"status"`
		LogTail      string `json:"log_tail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &reported); err != nil {
		t.Fatal(err)
	}
	if reported.ID != id || reported.Status != "running" || reported.NodeID != "243" || reported.MonitorRunID != "monitor-2" {
		t.Fatalf("unexpected status payload: %+v", reported)
	}
	if !strings.Contains(reported.LogTail, "remote-write rejected") {
		t.Fatalf("log tail missing from the adopted job: %q", reported.LogTail)
	}

	stopRec := httptest.NewRecorder()
	stopReq := httptest.NewRequest(http.MethodPost, "/api/monitor/categraf/stop", strings.NewReader(`{"id":"`+id+`"}`))
	server.handleCategrafStop(stopRec, stopReq)
	if stopRec.Code != http.StatusOK {
		t.Fatalf("stop of the adopted collector = %d, want 200; body=%s", stopRec.Code, stopRec.Body.String())
	}
	waitForCategrafExit(t, pid)
}

// Unknown and traversal ids stay 404 and never build a filesystem path.
func TestCategrafStatusReportsUnknownJob(t *testing.T) {
	server := &Server{workDir: t.TempDir(), categrafJobs: map[string]*managedCategraf{}}
	for _, id := range []string{"", "categraf-never-started", "../escape"} {
		rec := httptest.NewRecorder()
		server.handleCategrafStatus(rec, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id="+id, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("status for id %q = %d, want 404; body=%s", id, rec.Code, rec.Body.String())
		}
	}
}

// A collector directory whose process already exited is adopted as stopped so
// the Manager sees a terminal state instead of "Categraf job not found".
func TestCategrafStatusAdoptsFinishedCollectorFromDisk(t *testing.T) {
	workDir := t.TempDir()
	id := "categraf-monitor-3-1"
	dir := filepath.Join(workDir, "categraf", id)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := writeCategrafJobMeta(dir, categrafJobMeta{MonitorRunID: "monitor-3", NodeID: "243"}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "categraf.log"), []byte("connection refused"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := &Server{workDir: workDir, categrafJobs: map[string]*managedCategraf{}}

	rec := httptest.NewRecorder()
	server.handleCategrafStatus(rec, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id="+id, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status of a finished collector = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	var reported struct {
		Status  string `json:"status"`
		NodeID  string `json:"node_id"`
		LogTail string `json:"log_tail"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &reported); err != nil {
		t.Fatal(err)
	}
	if reported.Status != "stopped" || reported.NodeID != "243" || !strings.Contains(reported.LogTail, "connection refused") {
		t.Fatalf("unexpected status payload: %+v", reported)
	}
}

func waitForCategrafExit(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	for categrafProcessAlive(pid) && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if categrafProcessAlive(pid) {
		t.Fatalf("collector pid %d is still alive", pid)
	}
}

// TestTrimSnapshotForResponseBoundsFullPull guards the WAN-bound full pull: a
// long run over many nodes accumulates up to monitoringMaxPointsPerSeries per
// series, and shipping all of it in the first (since-less) snapshot response
// would blow the reverse-tunnel dispatch deadline. The response path must cap
// every series to the newest monitoringSnapshotMaxPointsPerSeries points, keep
// the newest point of the kept window as the cursor (so the next incremental
// poll continues exactly where this one ended), and flag the response.
func TestTrimSnapshotForResponseBoundsFullPull(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run := &monitoringRun{
		id:         "monitor-trim-test",
		state:      "collecting",
		series:     make(map[string]*MonitoringSeries),
		gaps:       []MonitoringGap{},
		alerts:     []MonitoringAlert{},
		startedAt:  time.Now().Add(-6 * time.Hour),
		outputDir:  t.TempDir(),
		req:        MonitoringStartRequest{Nodes: []MonitoringNode{{NodeID: "app-01"}}},
	}

	const total = monitoringMaxPointsPerSeries + monitoringSnapshotMaxPointsPerSeries + 500
	base := time.Now().Add(-6 * time.Hour)
	value := 1.0
	for i := 0; i < total; i++ {
		manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: base.Add(time.Duration(i) * 15 * time.Second), Value: &value})
	}

	full := manager.snapshot(run, time.Time{})
	if got := len(full.Series); got != 1 {
		t.Fatalf("series count=%d, want 1", got)
	}
	if got := len(full.Series[0].Points); got != monitoringMaxPointsPerSeries {
		t.Fatalf("in-memory series points=%d, want the full %d retained on the Agent", got, monitoringMaxPointsPerSeries)
	}

	trimmed := trimSnapshotForResponse(full)
	if !trimmed.Truncated {
		t.Fatal("expected truncated=true when a series exceeds the response cap")
	}
	if got := len(trimmed.Series[0].Points); got != monitoringSnapshotMaxPointsPerSeries {
		t.Fatalf("trimmed series points=%d, want %d", got, monitoringSnapshotMaxPointsPerSeries)
	}
	newest := base.Add(time.Duration(total-1) * 15 * time.Second)
	if trimmed.Series[0].Points[len(trimmed.Series[0].Points)-1].At != newest {
		t.Fatal("trim kept the wrong end: the newest point must survive, older ones are dropped")
	}
	// The cursor must stay on the newest point that was actually returned, so
	// the next since=poll continues from here rather than replaying trimmed
	// history or skipping samples.
	if trimmed.Cursor != strconv.FormatInt(newest.UnixMilli(), 10) {
		t.Fatalf("cursor=%q, want the newest returned point %d", trimmed.Cursor, newest.UnixMilli())
	}

	// An incremental poll right after the trimmed full pull must not resend
	// anything that was already delivered.
	incremental := trimSnapshotForResponse(manager.snapshot(run, newest))
	if len(incremental.Series) != 0 {
		t.Fatalf("incremental poll after trimmed pull returned %d series, want 0", len(incremental.Series))
	}
	if incremental.Cursor != trimmed.Cursor {
		t.Fatalf("incremental cursor=%q, want it held at %q", incremental.Cursor, trimmed.Cursor)
	}
	if incremental.Truncated {
		t.Fatal("an incremental poll within the cap must not report truncated")
	}
}

// A short run must pass through untouched: trimming only ever removes history
// beyond the response window, never recent samples.
func TestTrimSnapshotForResponseKeepsShortRunsIntact(t *testing.T) {
	manager := newMonitoringManager(t.TempDir())
	run := &monitoringRun{
		id:        "monitor-short",
		state:     "collecting",
		series:    make(map[string]*MonitoringSeries),
		gaps:      []MonitoringGap{},
		alerts:    []MonitoringAlert{},
		startedAt: time.Now().Add(-10 * time.Minute),
		outputDir: t.TempDir(),
		req:       MonitoringStartRequest{Nodes: []MonitoringNode{{NodeID: "app-01"}}},
	}
	value := 1.0
	for i := 0; i < 30; i++ {
		manager.addPoint(run, "app-01", "cpu_usage_pct", "pct", MonitoringPoint{At: time.Now().Add(time.Duration(i) * 15 * time.Second), Value: &value})
	}
	trimmed := trimSnapshotForResponse(manager.snapshot(run, time.Time{}))
	if trimmed.Truncated {
		t.Fatal("a 30-point series must not be flagged truncated")
	}
	if got := len(trimmed.Series[0].Points); got != 30 {
		t.Fatalf("points=%d, want all 30 preserved", got)
	}
}
