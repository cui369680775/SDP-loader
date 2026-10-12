package main

import (
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
	"time"
)

func TestEnrichTunnelFailurePreservesValidCompletion(t *testing.T) {
	dir := t.TempDir()
	raw := `{"event":"start","data":{}}
{"event":"end","data":{"sum_sent":{"bits_per_second":104000000},"sum_received":{"bits_per_second":101500000}}}`
	if err := os.WriteFile(filepath.Join(dir, "iperf3.json"), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	job := &jobrunner.Job{
		Status:    "done",
		ExitCode:  0,
		OutputDir: dir,
		TunnelReq: jobrunner.TunnelStartRequest{Server: "192.168.91.202", Port: 5201, Protocol: "tcp", DurationSec: 30},
	}

	(&Server{}).enrichTunnelFailure(job)

	if job.Status != "done" || job.ExitCode != 0 || job.Error != "" {
		t.Fatalf("valid completion changed to status=%q exit=%d error=%q", job.Status, job.ExitCode, job.Error)
	}
}

func TestEnrichTunnelFailureRejectsIncompleteCompletion(t *testing.T) {
	tests := []struct {
		name       string
		content    string
		writeFile  bool
		errorMatch string
	}{
		{name: "summary error", content: `{"event":"start","data":{}}
{"event":"error","data":"connection refused"}`, writeFile: true, errorMatch: "connection refused"},
		{name: "partial summary", content: `{"event":"start","data":{}}
{"event":"interval","data":{"sum":{"bits_per_second":100000000}}}`, writeFile: true, errorMatch: "without a final summary"},
		{name: "missing summary", errorMatch: "without a readable summary"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if tt.writeFile {
				if err := os.WriteFile(filepath.Join(dir, "iperf3.json"), []byte(tt.content), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			job := &jobrunner.Job{
				Status:    "done",
				ExitCode:  0,
				OutputDir: dir,
				TunnelReq: jobrunner.TunnelStartRequest{Server: "192.168.91.202", Port: 5201, Protocol: "tcp", DurationSec: 30},
			}

			(&Server{}).enrichTunnelFailure(job)

			if job.Status != "failed" || job.ExitCode != 1 || !strings.Contains(job.Error, tt.errorMatch) {
				t.Fatalf("status=%q exit=%d error=%q, want failed/1 containing %q", job.Status, job.ExitCode, job.Error, tt.errorMatch)
			}
		})
	}
}

func TestReadSummaryPreferLiveTerminalPrefersSummary(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "live_summary.json"), []byte(`{"kind":"control","total_steps":100,"source":"live"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "summary.json"), []byte(`{"kind":"control","total_steps":120,"source":"final"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	summary, source := readSummaryPreferLive(dir, true)
	if source != "summary.json" {
		t.Fatalf("terminal source = %q, want summary.json", source)
	}
	if summary["total_steps"] != float64(120) {
		t.Fatalf("terminal total_steps = %v, want 120", summary["total_steps"])
	}

	summary, source = readSummaryPreferLive(dir, false)
	if source != "live_summary.json" {
		t.Fatalf("running source = %q, want live_summary.json", source)
	}
	if summary["total_steps"] != float64(100) {
		t.Fatalf("running total_steps = %v, want 100", summary["total_steps"])
	}

	if err := os.Remove(filepath.Join(dir, "summary.json")); err != nil {
		t.Fatal(err)
	}
	summary, source = readSummaryPreferLive(dir, true)
	if source != "live_summary.json" || summary == nil {
		t.Fatalf("terminal fallback = (%q, %v), want live_summary.json", source, summary)
	}
}

func TestTunnelServerPortFromCommand(t *testing.T) {
	cases := map[string]int{
		"iperf3 -s -p 10022 --forceflush":           10022,
		"\"C:/iperf3.exe\" -s -p 5201 --forceflush": 5201,
		"iperf3 -s --forceflush":                    -1,
		"iperf3 -s -p abc":                          -1,
		"":                                          -1,
	}
	for command, want := range cases {
		if got := tunnelServerPortFromCommand(command); got != want {
			t.Fatalf("tunnelServerPortFromCommand(%q) = %d, want %d", command, got, want)
		}
	}
}

// A running tunnel server must survive while its GUI keeps polling (any job
// being polled means the session is alive), and must be reclaimed once the
// whole Agent has seen no polling activity past the idle timeout.
func TestSweepOrphanTunnelServers(t *testing.T) {
	newServer := func(last time.Time) *jobrunner.Job {
		return &jobrunner.Job{ID: "tunnel-server-1", Kind: "tunnel_iperf3_server", Status: "running", LastPolledAt: last}
	}

	// Active session: a client job is polled right now, so the server stays even
	// though its own last poll is older than the timeout.
	active := &Server{jobs: map[string]*jobrunner.Job{}, order: []string{"server", "client"}}
	active.jobs["server"] = newServer(time.Now().Add(-30 * time.Minute))
	active.jobs["client"] = &jobrunner.Job{ID: "tunnel-client-1", Kind: "tunnel_iperf3", Status: "running", LastPolledAt: time.Now()}
	active.sweepOrphanTunnelServers()
	if status := active.jobs["server"].Status; status != "running" {
		t.Fatalf("active session: server status = %q, want running", status)
	}

	// Abandoned session: nothing polled for longer than the timeout, so the
	// orphan server is stopped.
	abandoned := &Server{jobs: map[string]*jobrunner.Job{}, order: []string{"server"}}
	abandoned.jobs["server"] = newServer(time.Now().Add(-tunnelServerIdleTimeout - time.Minute))
	abandoned.sweepOrphanTunnelServers()
	if status := abandoned.jobs["server"].Status; status == "running" {
		t.Fatal("abandoned session: orphan server was not reclaimed")
	}
}

func TestTunnelServerIdleTimeoutOutlastsGuiPollInterval(t *testing.T) {
	// The GUI polls on a seconds-level interval, so anything under a few
	// minutes risks reaping a server that is actually mid-run.
	if tunnelServerIdleTimeout < 5*time.Minute {
		t.Fatalf("idle timeout %s is too short to safely distinguish an active run from a gone GUI", tunnelServerIdleTimeout)
	}
}
