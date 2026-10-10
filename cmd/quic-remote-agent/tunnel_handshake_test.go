package main

import (
	"strings"
	"testing"
)

func TestParseWireGuardLatestHandshakesFromLatestHandshakesOutput(t *testing.T) {
	output := "hE4FRrQOKWZL1kMPmQxRFhJLdJcvJHhsoGmRoXQFxM=\t1730000012\nkZ9m0VvVQ2gFA2H7ykO8sN3dXy1rPqA5lT7uI9oP0eR4=\t0\n"
	if got := parseWireGuardLatestHandshakes(output); got != 1730000012 {
		t.Fatalf("expected newest handshake 1730000012, got %d", got)
	}
}

func TestParseWireGuardLatestHandshakesIgnoresKeepaliveColumn(t *testing.T) {
	// A dump row ends with persistent-keepalive (here 25). Reading the wrong
	// column would invent a plausible timestamp from it and make the probe
	// report a handshake that never happened.
	dump := "privkey=\t51820\toff\npeerkey=\t(none)\t192.168.91.243:60002\t192.168.91.243/32\t0\t148\t0\t25\n"
	if got := parseWireGuardLatestHandshakes(dump); got != 0 {
		t.Fatalf("expected no handshake from dump row, got %d", got)
	}
	dumpWithHandshake := "privkey=\t51820\toff\npeerkey=\t(none)\t192.168.91.243:60002\t192.168.91.243/32\t1730000099\t4096\t2048\t25\n"
	if got := parseWireGuardLatestHandshakes(dumpWithHandshake); got != 1730000099 {
		t.Fatalf("expected handshake 1730000099, got %d", got)
	}
}

func TestParseWireGuardLatestHandshakesEmpty(t *testing.T) {
	if got := parseWireGuardLatestHandshakes(""); got != 0 {
		t.Fatalf("expected 0 for empty output, got %d", got)
	}
}

func TestParseWireGuardDumpEndpoint(t *testing.T) {
	dump := "privkey=\t51820\toff\npeerkey=\t(none)\t192.168.91.243:60002\t192.168.91.243/32\t1730000099\t148\t0\t25\n"
	if got := parseWireGuardDumpEndpoint(dump); got != "192.168.91.243:60002" {
		t.Fatalf("unexpected endpoint: %q", got)
	}
	none := "privkey=\t51820\toff\npeerkey=\t(none)\t(none)\t(none)\t0\t0\t0\t25\n"
	if got := parseWireGuardDumpEndpoint(none); got != "" {
		t.Fatalf("expected empty endpoint for (none), got %q", got)
	}
}

func TestFmtHandshakeProbeMessagePointsAtDataPlane(t *testing.T) {
	msg := fmtHandshakeProbeMessage("sdp-client-001", []string{"wg-sdp1"}, "192.168.91.243:60002", "192.168.91.243", "")
	for _, want := range []string{"握手未建立", "sdp-client-001", "wg-sdp1", "192.168.91.243:60002", "SDP 网关", "客户端注册"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("message missing %q: %s", want, msg)
		}
	}
	if strings.Contains(msg, "iperf3") {
		t.Fatalf("message should not send the reader after iperf3: %s", msg)
	}
}

func TestFmtPoolMissingMessagePointsAtLocalRebuildNotGateway(t *testing.T) {
	msg := fmtPoolMissingMessage("sdp-client-001", "192.168.91.243", "")
	for _, want := range []string{"客户端池不存在或已失效", "sdp-client-001", "TTL", "重新创建客户端池"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("message missing %q: %s", want, msg)
		}
	}
	// 池没了的根因在本机，重建即可；把人送去查被测端网关是误导。
	if strings.Contains(msg, "SDP 网关") {
		t.Fatalf("pool-missing message must not blame the target gateway: %s", msg)
	}
	if strings.Contains(msg, "iperf3") {
		t.Fatalf("pool-missing message must not mention iperf3: %s", msg)
	}
}

func TestTailProbeOutputKeepsLastLines(t *testing.T) {
	got := tailProbeOutput("a\nb\nc\nd\ne\n")
	if got != "c; d; e" {
		t.Fatalf("unexpected tail: %q", got)
	}
	if tailProbeOutput("") != "" {
		t.Fatal("expected empty tail for empty output")
	}
}
