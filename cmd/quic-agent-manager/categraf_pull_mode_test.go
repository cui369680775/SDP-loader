package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"quic-loader/internal/agentgateway"
)

// withFakeCategrafArchive writes a fake bundled Categraf archive and points
// the amd64 spec at its digest, so ensureBundledCategrafArchive verifies the
// local fixture instead of the real repository asset.
func withFakeCategrafArchive(t *testing.T, content []byte) string {
	t.Helper()
	bundleDir := t.TempDir()
	assetDir := filepath.Join(bundleDir, "assets")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	spec := categrafArchives["amd64"]
	if err := os.WriteFile(filepath.Join(assetDir, spec.name), content, 0o644); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(content)
	categrafArchives["amd64"] = categrafArchiveSpec{name: spec.name, sha256: hex.EncodeToString(digest[:])}
	t.Cleanup(func() { categrafArchives["amd64"] = spec })
	return bundleDir
}

// newCategrafPullModeServer wires a coordinator whose categraf-config endpoint
// is served over HTTP and a connected reverse target with no work in flight.
func newCategrafPullModeServer(t *testing.T) *Server {
	t.Helper()
	coordinator := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/categraf-config") {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"config_toml":"[[inputs.cpu]]"}`))
	}))
	t.Cleanup(coordinator.Close)
	server := &Server{
		agents: map[string]Agent{
			"agt-coord":  {ID: "agt-coord", BaseURL: coordinator.URL, DisplayName: "coordinator"},
			"agt-target": {ID: "agt-target", BaseURL: "reverse://agt-target", Transport: "reverse", Status: "online"},
		},
		categrafDeployments: map[string]categrafDeployment{},
		reverseSessions:     map[string]*reverseSession{},
		reversePending:      map[string]chan agentgateway.CommandResult{},
		bundleDir:           withFakeCategrafArchive(t, []byte("fake-categraf-archive")),
		storePath:           filepath.Join(t.TempDir(), "agents.json"),
	}
	server.touchReverseSession("agt-target", "")
	return server
}

func waitForCategrafDeployment(t *testing.T, server *Server, id string, cond func(categrafDeployment) bool) categrafDeployment {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	var item categrafDeployment
	for time.Now().Before(deadline) {
		server.mu.Lock()
		item = server.categrafDeployments[id]
		server.mu.Unlock()
		if cond(item) {
			return item
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("deployment %s did not reach the expected state: %+v", id, item)
	return categrafDeployment{}
}

func postCategrafDeploy(t *testing.T, server *Server) []categrafDeployment {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"coordinator_agent_id": "agt-coord",
		"monitor_run_id":       "monitor-1",
		"receiver_url":         "http://receiver.local/write",
		"target_agent_ids":     []string{"agt-target"},
		"node_ids":             map[string]string{"agt-target": "103"},
		"cleanup_on_stop":      true,
	})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	server.handleCategrafDeploy(recorder, httptest.NewRequest(http.MethodPost, "/api/monitor/categraf/deploy", bytes.NewReader(body)))
	if recorder.Code != http.StatusOK {
		t.Fatalf("deploy handler = %d, body=%s", recorder.Code, recorder.Body.String())
	}
	var payload struct {
		Deployments []categrafDeployment `json:"deployments"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	return payload.Deployments
}

func TestHandleCategrafArchiveRequiresAgentCredential(t *testing.T) {
	server := &Server{
		bundleDir: withFakeCategrafArchive(t, []byte("fake-categraf-archive")),
		agents:    map[string]Agent{"agt-1": {ID: "agt-1", AuthToken: "issued-token"}},
	}
	cases := []struct {
		name    string
		prepare func(r *http.Request)
	}{
		{"missing credential", func(r *http.Request) {}},
		{"wrong token", func(r *http.Request) {
			r.Header.Set("X-Agent-ID", "agt-1")
			r.Header.Set("X-Agent-Token", "wrong")
		}},
		{"unknown agent", func(r *http.Request) {
			r.Header.Set("X-Agent-ID", "agt-unknown")
			r.Header.Set("X-Agent-Token", "issued-token")
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodGet, categrafArchiveRoutePath+"?arch=amd64", nil)
			tc.prepare(request)
			server.handleCategrafArchive(recorder, request)
			if recorder.Code != http.StatusUnauthorized {
				t.Fatalf("archive handler = %d, want 401; body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestHandleCategrafArchiveServesBundledArchive(t *testing.T) {
	content := []byte("fake-categraf-archive")
	server := &Server{
		bundleDir: withFakeCategrafArchive(t, content),
		agents:    map[string]Agent{"agt-1": {ID: "agt-1", AuthToken: "issued-token"}},
	}
	request := httptest.NewRequest(http.MethodGet, categrafArchiveRoutePath+"?arch=amd64", nil)
	request.Header.Set("X-Agent-ID", "agt-1")
	request.Header.Set("X-Agent-Token", "issued-token")
	recorder := httptest.NewRecorder()
	server.handleCategrafArchive(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("archive handler = %d, want 200; body=%s", recorder.Code, recorder.Body.String())
	}
	if !bytes.Equal(recorder.Body.Bytes(), content) {
		t.Fatalf("archive body = %q, want %q", recorder.Body.Bytes(), content)
	}

	badArch := httptest.NewRequest(http.MethodGet, categrafArchiveRoutePath+"?arch=mips", nil)
	badArch.Header.Set("X-Agent-ID", "agt-1")
	badArch.Header.Set("X-Agent-Token", "issued-token")
	badRecorder := httptest.NewRecorder()
	server.handleCategrafArchive(badRecorder, badArch)
	if badRecorder.Code != http.StatusInternalServerError {
		t.Fatalf("unsupported arch handler = %d, want 500; body=%s", badRecorder.Code, badRecorder.Body.String())
	}
}

// The deploy response must not wait on the reverse Agent: the dispatch runs
// asynchronously and the record stays "deploying" until finish, with the
// archive referenced by route (never base64) so the poll channel stays small.
func TestCategrafDeployPullModeRespondsBeforeDispatchAndShipsArchivePath(t *testing.T) {
	server := newCategrafPullModeServer(t)
	session := server.reverseSessions["agt-target"]

	release := make(chan agentgateway.CommandResult, 1)
	replyDone := make(chan struct{})
	started := make(chan []byte, 1)
	answerReverseCommands(t, server, session, "agt-target", func(command agentgateway.Command) agentgateway.CommandResult {
		body := command.Body
		if body == nil {
			body = []byte(command.BodyText)
		}
		select {
		case started <- body:
		default:
		}
		select {
		case result := <-release:
			return result
		case <-replyDone:
			return agentgateway.CommandResult{StatusCode: http.StatusInternalServerError, Body: []byte(`{"error":"test finished"}`)}
		}
	})
	t.Cleanup(func() { close(replyDone) })

	begin := time.Now()
	deployments := postCategrafDeploy(t, server)
	if elapsed := time.Since(begin); elapsed > 5*time.Second {
		t.Fatalf("deploy waited on the Agent for %s", elapsed)
	}
	if len(deployments) != 1 {
		t.Fatalf("deploy returned %d deployments, want 1", len(deployments))
	}
	item := waitForCategrafDeployment(t, server, deployments[0].ID, func(item categrafDeployment) bool {
		return item.Status == "deploying" && item.RemoteJobID == ""
	})
	if !item.ArchiveShipped {
		t.Fatalf("archive_shipped = false, want true for a target without the release")
	}

	var startBody []byte
	select {
	case startBody = <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("start command never reached the Agent")
	}
	if !bytes.Contains(startBody, []byte(`"archive_path"`)) {
		t.Fatalf("start command should reference archive_path: %.240s", startBody)
	}
	if !bytes.Contains(startBody, []byte(categrafArchiveRoutePath)) {
		t.Fatalf("start command should carry the archive route: %.240s", startBody)
	}
	if bytes.Contains(startBody, []byte(`"archive_base64"`)) {
		t.Fatalf("start command must not inline the archive: %.120s", startBody)
	}

	release <- agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"id":"categraf-monitor-1-1","remote_dir":"/opt/categraf/categraf-monitor-1-1","status":"running"}`)}
	finished := waitForCategrafDeployment(t, server, deployments[0].ID, func(item categrafDeployment) bool {
		return item.Status == "running"
	})
	if finished.RemoteJobID != "categraf-monitor-1-1" {
		t.Fatalf("remote_job_id = %q, want categraf-monitor-1-1", finished.RemoteJobID)
	}
	if finished.Error != "" {
		t.Fatalf("deployment error = %q, want empty", finished.Error)
	}
}

// An older Agent that ignores archive_path answers 409; the Manager then
// re-sends the archive inline so a first deployment still completes.
func TestCategrafStartFallsBackToInlineArchiveOn409(t *testing.T) {
	server := newCategrafPullModeServer(t)
	session := server.reverseSessions["agt-target"]

	bodies := make(chan []byte, 2)
	var calls int32
	answerReverseCommands(t, server, session, "agt-target", func(command agentgateway.Command) agentgateway.CommandResult {
		body := command.Body
		if body == nil {
			body = []byte(command.BodyText)
		}
		bodies <- body
		if atomic.AddInt32(&calls, 1) == 1 {
			return agentgateway.CommandResult{StatusCode: http.StatusConflict, Body: []byte(`{"error":"Categraf binary is not installed on this Agent"}`)}
		}
		return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"id":"categraf-monitor-1-2","remote_dir":"/opt/categraf/categraf-monitor-1-2","status":"running"}`)}
	})

	deployments := postCategrafDeploy(t, server)
	if len(deployments) != 1 {
		t.Fatalf("deploy returned %d deployments, want 1", len(deployments))
	}
	finished := waitForCategrafDeployment(t, server, deployments[0].ID, func(item categrafDeployment) bool {
		return item.Status == "running"
	})
	if finished.RemoteJobID != "categraf-monitor-1-2" {
		t.Fatalf("remote_job_id = %q, want categraf-monitor-1-2", finished.RemoteJobID)
	}

	first, second := <-bodies, <-bodies
	if !bytes.Contains(first, []byte(`"archive_path"`)) || bytes.Contains(first, []byte(`"archive_base64"`)) {
		t.Fatalf("first start command should be pull mode: %.240s", first)
	}
	if !bytes.Contains(second, []byte(`"archive_base64"`)) || bytes.Contains(second, []byte(`"archive_path"`)) {
		t.Fatalf("fallback start command should be inline mode: %.240s", second)
	}
}

// A stop that lands while the install is still in flight records the intent
// instead of asking the Agent about a deployment id it has never seen; the
// real stop is dispatched by finishCategrafStart once the job exists.
func TestStopCategrafDeploymentsPendsInFlightReverseInstall(t *testing.T) {
	server := newCategrafPullModeServer(t)
	session := server.reverseSessions["agt-target"]
	log := answerReverseCommands(t, server, session, "agt-target", func(agentgateway.Command) agentgateway.CommandResult {
		return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"status":"stopped"}`)}
	})
	server.categrafDeployments["dep-1"] = categrafDeployment{
		ID: "dep-1", MonitorRunID: "monitor-1", TargetID: "agt-target", NodeID: "103", Status: "deploying",
	}

	results := server.stopCategrafDeployments([]string{"dep-1"}, nil)

	if len(results) != 1 || results[0].Status != "stopping" {
		t.Fatalf("stop returned %+v, want one deployment with status stopping", results)
	}
	if paths := log.all(); len(paths) != 0 {
		t.Fatalf("stop dispatched commands before the job existed: %v", paths)
	}
	if got := server.categrafDeployments["dep-1"].Status; got != "stopping" {
		t.Fatalf("stored status = %q, want stopping", got)
	}
}

// Querying status for a deployment whose remote job does not exist yet would
// 404 and fabricate a terminal state; the record is returned untouched.
func TestCategrafStatusKeepsInFlightReverseInstallWithoutAgentQuery(t *testing.T) {
	cases := []struct {
		name   string
		record categrafDeployment
	}{
		{"install in flight", categrafDeployment{Status: "deploying"}},
		{"stop queued behind install", categrafDeployment{Status: "stopping", RemoteJobID: "categraf-monitor-1-1"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := newCategrafPullModeServer(t)
			session := server.reverseSessions["agt-target"]
			log := answerReverseCommands(t, server, session, "agt-target", func(agentgateway.Command) agentgateway.CommandResult {
				return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"status":"running"}`)}
			})
			record := tc.record
			record.ID, record.TargetID, record.MonitorRunID, record.NodeID = "dep-1", "agt-target", "monitor-1", "103"
			server.categrafDeployments["dep-1"] = record

			recorder := httptest.NewRecorder()
			server.handleCategrafStatus(recorder, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id=dep-1", nil))

			if recorder.Code != http.StatusOK {
				t.Fatalf("status handler = %d, body=%s", recorder.Code, recorder.Body.String())
			}
			var payload struct {
				Deployments []categrafDeployment `json:"deployments"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if len(payload.Deployments) != 1 {
				t.Fatalf("unexpected payload: %s", recorder.Body.String())
			}
			got := payload.Deployments[0]
			if got.Status != record.Status || got.Error != "" {
				t.Fatalf("status = %q error = %q, want unchanged %q with no error", got.Status, got.Error, record.Status)
			}
			if paths := log.all(); len(paths) != 0 {
				t.Fatalf("status dispatched commands for an unknown job: %v", paths)
			}
		})
	}
}

// finishCategrafStart must honor a stop that arrived while the archive was
// still downloading, so the freshly started collector is stopped right away.
func TestFinishCategrafStartStopsCollectorWhenStopArrivedDuringInstall(t *testing.T) {
	server := newCategrafPullModeServer(t)
	session := server.reverseSessions["agt-target"]
	log := answerReverseCommands(t, server, session, "agt-target", func(agentgateway.Command) agentgateway.CommandResult {
		return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"status":"stopped"}`)}
	})
	server.categrafDeployments["dep-1"] = categrafDeployment{
		ID: "dep-1", MonitorRunID: "monitor-1", TargetID: "agt-target", NodeID: "103", Status: "stopping",
	}

	server.finishCategrafStart(
		&categrafStartPlan{deploymentID: "dep-1", targetID: "agt-target"},
		dispatchedAgentResponse{StatusCode: http.StatusOK, Body: []byte(`{"id":"categraf-monitor-1-9","remote_dir":"/opt/categraf/job","status":"running"}`)},
		nil,
		false,
	)

	item := server.categrafDeployments["dep-1"]
	if item.RemoteJobID != "categraf-monitor-1-9" {
		t.Fatalf("remote_job_id = %q, want the started job id", item.RemoteJobID)
	}
	if item.Status != "stopped" {
		t.Fatalf("status = %q, want stopped after the queued stop", item.Status)
	}
	stopped := false
	for _, path := range log.all() {
		if strings.Contains(path, "/api/monitor/categraf/stop") {
			stopped = true
		}
	}
	if !stopped {
		t.Fatalf("no stop command was dispatched for the started job: %v", log.all())
	}
}
