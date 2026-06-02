package main

import (
	"encoding/json"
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

	summary := buildIperf3Summary(parsed, TunnelStartRequest{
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

	summary := buildIperf3Summary(parsed, TunnelStartRequest{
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

	summary := parseIperf3SummaryBytes(raw, TunnelStartRequest{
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
	if summary["received_mbps"] != 250.0 {
		t.Fatalf("received_mbps = %v", summary["received_mbps"])
	}
}

func TestParseIperf3StreamSummaryUsesEndWhenPresent(t *testing.T) {
	raw := []byte(`{"event":"interval","data":{"sum":{"bits_per_second":100000000}}}
{"event":"end","data":{"sum_sent":{"bits_per_second":104000000,"retransmits":7},"sum_received":{"bits_per_second":101500000}}}`)

	summary := parseIperf3SummaryBytes(raw, TunnelStartRequest{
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

func TestBuildIperf3SummaryError(t *testing.T) {
	raw := []byte(`{"error":"unable to connect to server: Connection refused"}`)
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}

	summary := buildIperf3Summary(parsed, TunnelStartRequest{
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

func TestValidateStartDefaultsWireGuardKeyStrategy(t *testing.T) {
	req := validStartRequest()
	if err := validateStart(&req); err != nil {
		t.Fatal(err)
	}

	if req.WireGuardKeyStrategy != "static" {
		t.Fatalf("WireGuardKeyStrategy = %q", req.WireGuardKeyStrategy)
	}
	if req.WireGuardPeerPublicKey != defaultWireGuardPeerPublicKey {
		t.Fatalf("WireGuardPeerPublicKey = %q", req.WireGuardPeerPublicKey)
	}
}

func TestValidateStartRejectsUnknownWireGuardKeyStrategy(t *testing.T) {
	req := validStartRequest()
	body := []byte(`{"wireguard_key_strategy":"random"}`)
	if err := json.Unmarshal(body, &req); err != nil {
		t.Fatal(err)
	}

	err := validateStart(&req)
	if err == nil {
		t.Fatal("expected unknown wireguard key strategy to be rejected")
	}
	if !strings.Contains(err.Error(), "wireguard_key_strategy") {
		t.Fatalf("error = %v", err)
	}
}

func validStartRequest() StartRequest {
	return StartRequest{
		Host:        "127.0.0.1",
		Port:        60001,
		CSVContent:  "username,password\nu,p\n",
		Concurrency: 1,
	}
}
