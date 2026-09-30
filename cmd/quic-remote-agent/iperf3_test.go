package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
	"testing"
)

func TestBuildIperf3SummaryUDP(t *testing.T) {
	raw := []byte(`{
		"end": {
			"sum": {
				"bits_per_second": 98250000,
				"jitter_ms": 1.75,
				"lost_packets": 3,
				"packets": 1000,
				"lost_percent": 0.3
			}
		}
	}`)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}

	summary := buildIperf3Summary(parsed, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 30,
	})

	if summary["kind"] != "tunnel_iperf3" {
		t.Fatalf("kind = %v", summary["kind"])
	}
	if summary["protocol"] != "udp" {
		t.Fatalf("protocol = %v", summary["protocol"])
	}
	if summary["sent_mbps"] != 98.25 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	if summary["received_mbps"] != 98.25 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
	if summary["jitter_ms"] != 1.75 {
		t.Fatalf("jitter_ms = %v", summary["jitter_ms"])
	}
	if summary["lost_packets"] != float64(3) {
		t.Fatalf("lost_packets = %v", summary["lost_packets"])
	}
	if summary["loss_percent"] != 0.3 {
		t.Fatalf("loss_percent = %v", summary["loss_percent"])
	}
}

func TestBuildIperf3SummaryUDPUsesReceivedStats(t *testing.T) {
	raw := []byte(`{
		"end": {
			"sum_sent": {
				"bits_per_second": 95510000,
				"packets": 8440
			},
			"sum_received": {
				"bits_per_second": 90030000,
				"jitter_ms": 0.109,
				"lost_packets": 17,
				"packets": 8014,
				"lost_percent": 0.21
			}
		}
	}`)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}

	summary := buildIperf3Summary(parsed, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.203",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 30,
	})

	if summary["sent_mbps"] != 95.51 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	if summary["received_mbps"] != 90.03 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
	if summary["jitter_ms"] != 0.109 {
		t.Fatalf("jitter_ms = %v", summary["jitter_ms"])
	}
	if summary["lost_packets"] != float64(17) {
		t.Fatalf("lost_packets = %v", summary["lost_packets"])
	}
	if summary["packets"] != float64(8014) {
		t.Fatalf("packets = %v", summary["packets"])
	}
	if summary["loss_percent"] != 0.21 {
		t.Fatalf("loss_percent = %v", summary["loss_percent"])
	}
}

func TestBuildIperf3IntervalSummaryUDPKeepsMissingReceiverStatsEmpty(t *testing.T) {
	summary := buildIperf3IntervalSummary(map[string]any{
		"sum": map[string]any{
			"bits_per_second": float64(95510000),
			"packets":         float64(8440),
		},
	}, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.203",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 30,
	})

	if summary["sent_mbps"] != 95.51 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	// interval 的 sum 只有本端发送侧数据，接收速率要等 end 块里的 sum_received。
	if _, ok := summary["received_mbps"]; ok {
		t.Fatalf("received_mbps should be omitted for sender-only interval: %v", summary)
	}
	if _, ok := summary["jitter_ms"]; ok {
		t.Fatalf("jitter_ms should be omitted for sender-only interval: %v", summary)
	}
	if _, ok := summary["lost_packets"]; ok {
		t.Fatalf("lost_packets should be omitted for sender-only interval: %v", summary)
	}
	if _, ok := summary["loss_percent"]; ok {
		t.Fatalf("loss_percent should be omitted for sender-only interval: %v", summary)
	}
}

func TestBuildIperf3IntervalSummaryReportsReceiverWhenPresent(t *testing.T) {
	summary := buildIperf3IntervalSummary(map[string]any{
		"sum":          map[string]any{"bits_per_second": float64(95510000)},
		"sum_received": map[string]any{"bits_per_second": float64(90030000)},
	}, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.203",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 30,
	})

	if summary["sent_mbps"] != 95.51 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	if summary["received_mbps"] != 90.03 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
}

// 区间边界是 GUI 把服务端 console 的接收侧行对到客户端区间上的唯一依据：压测
// 过程中的接收速率、丢包率与 Jitter 都来自服务端逐秒行。
func TestBuildIperf3IntervalSummaryCarriesIntervalBounds(t *testing.T) {
	summary := buildIperf3IntervalSummary(map[string]any{
		"sum": map[string]any{
			"bits_per_second": float64(95510000),
			"start":           float64(0),
			"end":             float64(1.014099),
		},
	}, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.203",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 30,
	})

	if summary["interval_start"] != float64(0) {
		t.Fatalf("interval_start = %v", summary["interval_start"])
	}
	if summary["interval_end"] != float64(1.014099) {
		t.Fatalf("interval_end = %v", summary["interval_end"])
	}

	// 边界缺失时不报字段，界面按“最新一条服务端区间行”兜底。
	withoutBounds := buildIperf3IntervalSummary(map[string]any{
		"sum": map[string]any{"bits_per_second": float64(95510000)},
	}, jobrunner.TunnelStartRequest{Protocol: "udp", DurationSec: 30})
	if _, ok := withoutBounds["interval_start"]; ok {
		t.Fatalf("interval_start should be omitted when the sum has no bounds: %v", withoutBounds)
	}
}

func TestBuildIperf3SummaryTCP(t *testing.T) {
	raw := []byte(`{
		"end": {
			"sum_sent": {
				"bits_per_second": 104000000,
				"retransmits": 7
			},
			"sum_received": {
				"bits_per_second": 101500000
			}
		}
	}`)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}

	summary := buildIperf3Summary(parsed, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        5201,
		Protocol:    "tcp",
		DurationSec: 30,
	})

	if summary["protocol"] != "tcp" {
		t.Fatalf("protocol = %v", summary["protocol"])
	}
	if summary["sent_mbps"] != 104.0 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	if summary["received_mbps"] != 101.5 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
	if summary["retransmits"] != float64(7) {
		t.Fatalf("retransmits = %v", summary["retransmits"])
	}
}

func TestParseIperf3StreamSummaryUsesLatestIntervalBeforeEnd(t *testing.T) {
	raw := []byte(`{"event":"start","data":{}}
{"event":"interval","data":{"sum":{"bits_per_second":100000000}}}
{"event":"interval","data":{"sum":{"bits_per_second":250000000}}}`)

	summary := parseIperf3SummaryBytes(raw, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        5201,
		Protocol:    "tcp",
		DurationSec: 30,
	})

	if summary["partial"] != true {
		t.Fatalf("partial = %v", summary["partial"])
	}
	if summary["sent_mbps"] != 250.0 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	// interval 只有发送侧数据，不能把它当接收速率上报。
	if _, ok := summary["received_mbps"]; ok {
		t.Fatalf("received_mbps should be absent for interval summary: %v", summary)
	}
}

func TestParseIperf3StreamSummaryUsesEndWhenPresent(t *testing.T) {
	raw := []byte(`{"event":"interval","data":{"sum":{"bits_per_second":100000000}}}
{"event":"end","data":{"sum_sent":{"bits_per_second":104000000,"retransmits":7},"sum_received":{"bits_per_second":101500000}}}`)

	summary := parseIperf3SummaryBytes(raw, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        5201,
		Protocol:    "tcp",
		DurationSec: 30,
	})

	if _, ok := summary["partial"]; ok {
		t.Fatalf("partial should not be present for end summary: %v", summary)
	}
	if summary["sent_mbps"] != 104.0 {
		t.Fatalf("sent_mbps = %v", summary["sent_mbps"])
	}
	if summary["received_mbps"] != 101.5 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
}

func TestParseIperf3StreamSummaryReturnsErrorEvent(t *testing.T) {
	raw := []byte(`{"event":"error","data":"unable to connect to server: Connection refused"}
{"event":"end","data":{}}`)

	summary := parseIperf3SummaryBytes(raw, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        5201,
		Protocol:    "tcp",
		DurationSec: 30,
	})

	if summary["error"] != "unable to connect to server: Connection refused" {
		t.Fatalf("error = %v", summary["error"])
	}
}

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

func TestBuildIperf3SummaryError(t *testing.T) {
	raw := []byte(`{"error":"unable to connect to server: Connection refused"}`)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}

	summary := buildIperf3Summary(parsed, jobrunner.TunnelStartRequest{
		Server:      "192.168.91.202",
		Port:        20022,
		Protocol:    "udp",
		DurationSec: 60,
	})

	if summary["error"] != "unable to connect to server: Connection refused" {
		t.Fatalf("error = %v", summary["error"])
	}
	if _, ok := summary["sent_mbps"]; ok {
		t.Fatalf("sent_mbps should not be present for iperf3 error summary: %v", summary)
	}
}

func TestReadIperf3ClientLog(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "iperf3.json")
	content := `{"event":"interval","data":{"sum":{"bits_per_second":100000000}}}` + "\n" +
		`{"event":"end","data":{"sum_received":{"bits_per_second":98000000}}}` + "\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	logText, logPath, truncated := readIperf3ClientLog(dir, 1024)
	if truncated {
		t.Fatalf("truncated = true")
	}
	if logPath != path {
		t.Fatalf("path = %v", logPath)
	}
	if logText != content {
		t.Fatalf("log = %q", logText)
	}

	logText, _, truncated = readIperf3ClientLog(dir, 72)
	if !truncated {
		t.Fatalf("truncated = false")
	}
	if strings.Contains(logText, `"interval"`) {
		t.Fatalf("truncated log should keep tail after first complete newline: %q", logText)
	}
	if !strings.Contains(logText, `"end"`) {
		t.Fatalf("truncated log should include final event: %q", logText)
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

func TestBuildIperf3ClientArgs_UDPNeverPassesParallel(t *testing.T) {
	req := jobrunner.TunnelStartRequest{
		Server:      "192.168.1.100",
		Port:        5201,
		Protocol:    "udp",
		DurationSec: 10,
		Parallel:    4,
		Bandwidth:   "100M",
		Reverse:     true,
	}
	args := buildIperf3ClientArgs(req)
	for _, arg := range args {
		if arg == "-P" {
			t.Fatalf("-P must never be passed in UDP mode, got args: %v", args)
		}
		if arg == "-R" {
			t.Fatalf("-R must never be passed in UDP mode, got args: %v", args)
		}
	}
	foundU := false
	foundL := false
	foundServerOutput := false
	for i, arg := range args {
		if arg == "-u" {
			foundU = true
		}
		if arg == "-l" && i+1 < len(args) && args[i+1] == "1280" {
			foundL = true
		}
		if arg == "--get-server-output" {
			foundServerOutput = true
		}
	}
	if !foundU {
		t.Fatalf("-u must be present in UDP mode: %v", args)
	}
	if !foundL {
		t.Fatalf("-l 1280 must be present in UDP mode: %v", args)
	}
	// UDP 每秒丢包/Jitter 时序依赖服务端回传的 server_output_text 事件。
	if !foundServerOutput {
		t.Fatalf("--get-server-output must be present in UDP mode: %v", args)
	}

	// In TCP mode, -P 4 and -R must be preserved
	tcpReq := jobrunner.TunnelStartRequest{
		Server:      "192.168.1.100",
		Port:        5201,
		Protocol:    "tcp",
		DurationSec: 10,
		Parallel:    4,
		Reverse:     true,
	}
	tcpArgs := buildIperf3ClientArgs(tcpReq)
	foundP := false
	foundR := false
	for i, arg := range tcpArgs {
		if arg == "-P" && i+1 < len(tcpArgs) && tcpArgs[i+1] == "4" {
			foundP = true
		}
		if arg == "-R" {
			foundR = true
		}
		if arg == "--get-server-output" {
			t.Fatalf("--get-server-output must stay UDP-only: %v", tcpArgs)
		}
	}
	if !foundP {
		t.Fatalf("-P 4 must be present in TCP mode when Parallel=4: %v", tcpArgs)
	}
	if !foundR {
		t.Fatalf("-R must be present in TCP mode when Reverse=true: %v", tcpArgs)
	}
}
