package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"quic-loader/internal/agentgateway"
)

// reverseCommandLog records what a reverse Agent was asked to do.
type reverseCommandLog struct {
	mu    sync.Mutex
	paths []string
}

func (l *reverseCommandLog) add(path string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.paths = append(l.paths, path)
}

func (l *reverseCommandLog) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.paths...)
}

// answerReverseCommands serves a reverse session for the duration of the test:
// every queued command is answered with replyFor's result, which is how
// dispatchReverseRequest completes without a real Agent behind it.
func answerReverseCommands(t *testing.T, server *Server, session *reverseSession, agentID string, replyFor func(command agentgateway.Command) agentgateway.CommandResult) *reverseCommandLog {
	t.Helper()
	log := &reverseCommandLog{}
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	go func() {
		for {
			select {
			case <-done:
				return
			case command := <-session.Commands:
				log.add(command.Path)
				result := replyFor(command)
				result.ProtocolVersion = agentgateway.ProtocolVersionV1
				result.AgentID = agentID
				result.SessionID = session.ID
				result.CommandID = command.ID
				server.mu.Lock()
				channel := server.reversePending[command.ID]
				server.mu.Unlock()
				if channel == nil {
					continue
				}
				channel <- result
			}
		}
	}()
	return log
}

// newCategrafSweepFixture wires a coordinator Agent whose run list is served
// over HTTP and a reverse target Agent that acknowledges every command with
// replyFor (nil means a plain stop acknowledgement).
func newCategrafSweepFixture(t *testing.T, runsHandler http.HandlerFunc, replyFor func(command agentgateway.Command) agentgateway.CommandResult) (*Server, *reverseCommandLog) {
	t.Helper()
	coordinator := httptest.NewServer(runsHandler)
	t.Cleanup(coordinator.Close)
	if replyFor == nil {
		replyFor = func(agentgateway.Command) agentgateway.CommandResult {
			return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"status":"stopped"}`)}
		}
	}
	server := &Server{
		agents: map[string]Agent{
			"agt-coord":  {ID: "agt-coord", BaseURL: coordinator.URL, DisplayName: "coordinator"},
			"agt-target": {ID: "agt-target", BaseURL: "reverse://agt-target", Transport: "reverse", Status: "online"},
		},
		categrafDeployments: map[string]categrafDeployment{},
		reverseSessions:     map[string]*reverseSession{},
		reversePending:      map[string]chan agentgateway.CommandResult{},
		bundleDir:           t.TempDir(),
		storePath:           t.TempDir() + "/agents.json",
	}
	session := server.touchReverseSession("agt-target", "")
	return server, answerReverseCommands(t, server, session, "agt-target", replyFor)
}

func runsList(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

// The Agent only sweeps runs it hosts itself, so a collector whose run lives on
// the coordinator is reaped here: the Manager is the only party that can see
// the coordinator's run table.
func TestSweepCategrafDeploymentsByCoordinatorRunState(t *testing.T) {
	cases := []struct {
		name       string
		runs       http.HandlerFunc
		wantStatus string
		wantStops  int
	}{
		{
			name:       "finished run",
			runs:       runsList(http.StatusOK, `{"runs":[{"monitor_run_id":"monitor-1","state":"completed"}]}`),
			wantStatus: "stopped",
			wantStops:  1,
		},
		{
			name:       "run the Agent no longer lists",
			runs:       runsList(http.StatusOK, `{"runs":[]}`),
			wantStatus: "stopped",
			wantStops:  1,
		},
		{
			name:       "live run",
			runs:       runsList(http.StatusOK, `{"runs":[{"monitor_run_id":"monitor-1","state":"collecting"}]}`),
			wantStatus: "awaiting_samples",
			wantStops:  0,
		},
		{
			name:       "coordinator unavailable",
			runs:       runsList(http.StatusInternalServerError, `{"error":"boom"}`),
			wantStatus: "awaiting_samples",
			wantStops:  0,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, log := newCategrafSweepFixture(t, tc.runs, nil)
			server.categrafDeployments["dep-1"] = categrafDeployment{
				ID: "dep-1", MonitorRunID: "monitor-1", CoordinatorID: "agt-coord",
				TargetID: "agt-target", NodeID: "243", RemoteJobID: "categraf-monitor-1-1", Status: "awaiting_samples",
			}

			server.sweepCategrafDeployments()

			if got := server.categrafDeployments["dep-1"].Status; got != tc.wantStatus {
				t.Fatalf("deployment status = %q, want %q", got, tc.wantStatus)
			}
			paths := log.all()
			stops := 0
			for _, path := range paths {
				if strings.Contains(path, "/api/monitor/categraf/stop") {
					stops++
				}
			}
			if stops != tc.wantStops {
				t.Fatalf("issued %d stop commands (%v), want %d", stops, paths, tc.wantStops)
			}
		})
	}
}

// Terminal deployments are never swept again, so an already stopped collector
// is not asked to stop a second time.
func TestSweepCategrafDeploymentsSkipsTerminalDeployments(t *testing.T) {
	server, log := newCategrafSweepFixture(t, runsList(http.StatusOK, `{"runs":[]}`), nil)
	server.categrafDeployments["dep-1"] = categrafDeployment{
		ID: "dep-1", MonitorRunID: "monitor-1", CoordinatorID: "agt-coord",
		TargetID: "agt-target", NodeID: "243", Status: "stopped",
	}

	server.sweepCategrafDeployments()

	if paths := log.all(); len(paths) != 0 {
		t.Fatalf("terminal deployment was stopped again: %v", paths)
	}
}

// Stopping a job the Agent no longer has is a no-op, not a failure: the
// collector directory is already gone, so there is nothing left to warn about.
func TestCategrafStopMapsMissingJobAsStopped(t *testing.T) {
	server, _ := newCategrafSweepFixture(t, runsList(http.StatusOK, `{"runs":[]}`), func(agentgateway.Command) agentgateway.CommandResult {
		return agentgateway.CommandResult{StatusCode: http.StatusNotFound, Body: []byte(`{"error":"Categraf job not found"}`)}
	})
	server.categrafDeployments["dep-1"] = categrafDeployment{
		ID: "dep-1", RemoteJobID: "categraf-monitor-1-1", TargetID: "agt-target", NodeID: "243", Status: "awaiting_samples",
	}

	results := server.stopCategrafDeployments([]string{"dep-1"}, nil)

	if len(results) != 1 {
		t.Fatalf("stop returned %d deployments, want 1", len(results))
	}
	if results[0].Status != "stopped" {
		t.Fatalf("deployment status = %q, want stopped", results[0].Status)
	}
	if !strings.Contains(results[0].Error, "Agent 上已无该采集任务") {
		t.Fatalf("deployment error = %q, want the missing-job reason", results[0].Error)
	}
}

// A collector the Agent no longer knows about becomes a terminal state with the
// reason attached instead of a failure that keeps interrupting the GUI's
// refresh; an Agent that cannot be reached must not change the last known state.
func TestCategrafStatusMapsAgentAnswers(t *testing.T) {
	cases := []struct {
		name        string
		reply       func(command agentgateway.Command) agentgateway.CommandResult
		unreachable bool
		wantStatus  string
		wantError   string
	}{
		{
			name: "job unknown to the Agent",
			reply: func(agentgateway.Command) agentgateway.CommandResult {
				return agentgateway.CommandResult{StatusCode: http.StatusNotFound, Body: []byte(`{"error":"Categraf job not found"}`)}
			},
			wantStatus: "stopped",
			wantError:  "Agent 上已无该采集任务",
		},
		{
			name: "collector still running",
			reply: func(agentgateway.Command) agentgateway.CommandResult {
				return agentgateway.CommandResult{StatusCode: http.StatusOK, Body: []byte(`{"status":"running","log_tail":"remote-write rejected"}`)}
			},
			wantStatus: "running",
			wantError:  "",
		},
		{
			name:        "Agent unreachable",
			unreachable: true,
			wantStatus:  "awaiting_samples",
			wantError:   "not connected",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, _ := newCategrafSweepFixture(t, runsList(http.StatusOK, `{"runs":[]}`), tc.reply)
			if tc.unreachable {
				server.reverseSessions["agt-target"].LastSeen = time.Now().Add(-4 * time.Minute)
			}
			server.categrafDeployments["dep-1"] = categrafDeployment{
				ID: "dep-1", MonitorRunID: "monitor-1", CoordinatorID: "agt-coord",
				TargetID: "agt-target", NodeID: "243", RemoteJobID: "categraf-monitor-1-1", Status: "awaiting_samples",
			}

			recorder := httptest.NewRecorder()
			server.handleCategrafStatus(recorder, httptest.NewRequest(http.MethodGet, "/api/monitor/categraf/status?id=dep-1", nil))

			if recorder.Code != http.StatusOK {
				t.Fatalf("status handler = %d, want 200; body=%s", recorder.Code, recorder.Body.String())
			}
			var payload struct {
				Deployments []struct {
					Status string `json:"status"`
					Error  string `json:"error"`
				} `json:"deployments"`
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if len(payload.Deployments) != 1 {
				t.Fatalf("unexpected payload: %s", recorder.Body.String())
			}
			got := payload.Deployments[0]
			if got.Status != tc.wantStatus {
				t.Fatalf("deployment status = %q, want %q", got.Status, tc.wantStatus)
			}
			if tc.wantError != "" && !strings.Contains(got.Error, tc.wantError) {
				t.Fatalf("deployment error = %q, want it to contain %q", got.Error, tc.wantError)
			}
			if tc.wantError == "" && got.Error != "" {
				t.Fatalf("deployment error = %q, want empty", got.Error)
			}
		})
	}
}
