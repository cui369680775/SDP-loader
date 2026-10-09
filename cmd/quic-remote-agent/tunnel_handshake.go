package main

import (
	"context"
	"fmt"
	"net/http"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"quic-loader/internal/jobrunner"
)

// TunnelHandshakeProbeGrace bounds how long a probe waits for WireGuard to
// finish a handshake after the first stimulus. WireGuard retransmits the
// initiation on its own (REKEY_TIMEOUT is 5s), so a peer that is merely slow
// still lands inside this window; one that never answers does not, and that is
// exactly the case worth reporting before iperf3 spends its own timeout
// rediscovering it.
const TunnelHandshakeProbeGrace = 8 * time.Second

type tunnelHandshakeProbeRequest struct {
	Namespace string `json:"namespace"`
	ServerIP  string `json:"server_ip"`
}

type tunnelHandshakeProbeResponse struct {
	OK                  bool     `json:"ok"`
	Skipped             bool     `json:"skipped,omitempty"`
	Namespace           string   `json:"namespace,omitempty"`
	Interfaces          []string `json:"interfaces,omitempty"`
	Endpoint            string   `json:"endpoint,omitempty"`
	TargetIP            string   `json:"target_ip,omitempty"`
	LatestHandshakeUnix int64    `json:"latest_handshake_unix,omitempty"`
	ProbeSent           bool     `json:"probe_sent,omitempty"`
	Detail              string   `json:"detail,omitempty"`
	Message             string   `json:"message,omitempty"`
}

// handleTunnelHandshakeProbe answers one question before a tunnel throughput
// run burns its timeout: does the WireGuard client in this namespace actually
// have a live handshake with its peer? Configuration checks (interface, address,
// routes, allowed IPs) all pass on a tunnel whose peer never answers, so
// "ready" alone cannot tell a working link from a dead one -- the handshake can.
// The probe actively stimulates the link (a few ICMP echo packets through the
// tunnel, which is exactly the traffic that forces a handshake) and then
// reports what happened, so callers can fail fast with the real cause instead
// of "unable to connect to server ... Operation timed out".
func (s *Server) handleTunnelHandshakeProbe(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req tunnelHandshakeProbeRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	ns := strings.TrimSpace(req.Namespace)
	targetIP := strings.TrimSpace(req.ServerIP)
	if ns == "" || runtime.GOOS != "linux" {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:      true,
			Skipped: true,
			Detail:  "任务不经 WireGuard 命名空间执行，无需握手探测",
		})
		return
	}
	if err := jobrunner.CommandOK("ip", "netns", "exec", ns, "true"); err != nil {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:        false,
			Namespace: ns,
			Message:   fmtHandshakeProbeMessage(ns, nil, "", targetIP, false, "命名空间不存在或不可进入: "+err.Error()),
		})
		return
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", "interfaces")
	if err != nil {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:        false,
			Namespace: ns,
			Message:   fmtHandshakeProbeMessage(ns, nil, "", targetIP, false, "读取 WireGuard 接口失败: "+err.Error()),
		})
		return
	}
	interfaces := splitNonEmptyLines(out)
	if len(interfaces) == 0 {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:        true,
			Skipped:   true,
			Namespace: ns,
			Detail:    "命名空间内无 WireGuard 接口，本任务不经虚拟隧道",
		})
		return
	}
	endpoint := ""
	handshake := int64(0)
	for _, iface := range interfaces {
		if dumpOut, dumpErr := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", iface, "dump"); dumpErr == nil {
			if endpoint == "" {
				endpoint = parseWireGuardDumpEndpoint(dumpOut)
			}
			if ts := parseWireGuardLatestHandshakes(dumpOut); ts > handshake {
				handshake = ts
			}
			continue
		}
		if hsOut, hsErr := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", iface, "latest-handshakes"); hsErr == nil {
			if ts := parseWireGuardLatestHandshakes(hsOut); ts > handshake {
				handshake = ts
			}
		}
	}
	if handshake > 0 {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:                  true,
			Namespace:           ns,
			Interfaces:          interfaces,
			Endpoint:            endpoint,
			TargetIP:            targetIP,
			LatestHandshakeUnix: handshake,
			Detail:              "握手已建立，隧道链路可用",
		})
		return
	}
	// No handshake yet. That alone is not a verdict -- WireGuard handshakes are
	// lazy, so an idle tunnel legitimately has none. Stimulate the link first,
	// then give the retransmits a bounded window to land.
	probeSent := false
	probeDetail := ""
	if targetIP != "" && pingAvailable() {
		ctx, cancel := context.WithTimeout(context.Background(), TunnelHandshakeProbeGrace)
		ping := exec.CommandContext(ctx, "ip", "netns", "exec", ns, "ping", "-c", "3", "-W", "1", "-i", "0.3", targetIP)
		applyHiddenProcess(ping)
		if combined, pingErr := ping.CombinedOutput(); pingErr == nil {
			probeSent = true
		} else {
			probeSent = true
			probeDetail = tailProbeOutput(string(combined))
		}
		cancel()
	}
	deadline := time.Now().Add(TunnelHandshakeProbeGrace)
	for time.Now().Before(deadline) {
		for _, iface := range interfaces {
			if out, err := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", iface, "latest-handshakes"); err == nil {
				if ts := parseWireGuardLatestHandshakes(out); ts > handshake {
					handshake = ts
				}
			}
		}
		if handshake > 0 {
			break
		}
		time.Sleep(time.Second)
	}
	if handshake > 0 {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:                  true,
			Namespace:           ns,
			Interfaces:          interfaces,
			Endpoint:            endpoint,
			TargetIP:            targetIP,
			LatestHandshakeUnix: handshake,
			ProbeSent:           probeSent,
			Detail:              "主动探测后握手已建立，隧道链路可用",
		})
		return
	}
	writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
		OK:         false,
		Namespace:  ns,
		Interfaces: interfaces,
		Endpoint:   endpoint,
		TargetIP:   targetIP,
		ProbeSent:  probeSent,
		Detail:     probeDetail,
		Message:    fmtHandshakeProbeMessage(ns, interfaces, endpoint, targetIP, false, probeDetail),
	})
}

func pingAvailable() bool {
	_, err := exec.LookPath("ping")
	return err == nil
}

func tailProbeOutput(value string) string {
	lines := splitNonEmptyLines(value)
	if len(lines) == 0 {
		return ""
	}
	if len(lines) > 3 {
		lines = lines[len(lines)-3:]
	}
	return strings.Join(lines, "; ")
}

func fmtHandshakeProbeMessage(ns string, interfaces []string, endpoint, targetIP string, established bool, detail string) string {
	if established {
		return fmt.Sprintf("WireGuard 握手已建立（命名空间 %s，接口 %s，对端 %s）", ns, strings.Join(interfaces, ","), endpoint)
	}
	iface := strings.Join(interfaces, ",")
	if iface == "" {
		iface = "（未发现 WireGuard 接口）"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "WireGuard 握手未建立：命名空间 %s 内接口 %s", ns, iface)
	if endpoint != "" {
		fmt.Fprintf(&b, " 与对端 %s", endpoint)
	} else {
		b.WriteString(" 与配置的隧道端点")
	}
	if targetIP != "" {
		fmt.Fprintf(&b, "；已向目标 %s 发出探测包，对端始终无应答", targetIP)
	} else {
		b.WriteString("；未指定目标地址，仅检查握手状态")
	}
	b.WriteString("。控制器 AllowedIPs 放行不代表数据面可达，请排查被测端 SDP 网关/数据面服务是否在运行、UDP 端点端口是否放行、客户端注册是否仍有效")
	if detail != "" {
		b.WriteString("。探测输出: " + detail)
	}
	return b.String()
}

// parseWireGuardDumpEndpoint pulls the peer endpoint out of `wg show <if>
// dump` output. The first line describes the interface itself; every later
// line starts with the peer public key, and "(none)" means the peer has no
// learned endpoint yet.
func parseWireGuardDumpEndpoint(dump string) string {
	lines := strings.Split(strings.TrimSpace(dump), "\n")
	for i, line := range lines {
		if i == 0 || strings.TrimSpace(line) == "" {
			continue
		}
		fields := strings.Split(strings.TrimSpace(line), "\t")
		if len(fields) < 3 {
			continue
		}
		endpoint := strings.TrimSpace(fields[2])
		if endpoint != "" && endpoint != "(none)" {
			return endpoint
		}
	}
	return ""
}

// parseWireGuardLatestHandshakes returns the newest handshake unix timestamp
// from `wg show <if> latest-handshakes` (<peer> TAB <unix>) or from the
// per-peer rows of a dump. Zero means no handshake has ever completed. The two
// formats are told apart by column count on purpose: a dump row ends with the
// persistent-keepalive value, which would otherwise parse as a plausible
// timestamp.
func parseWireGuardLatestHandshakes(output string) int64 {
	newest := int64(0)
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		fields := strings.Split(strings.TrimSpace(line), "\t")
		var candidate string
		switch {
		case len(fields) == 2:
			candidate = fields[1]
		case len(fields) >= 8:
			// dump row: peer psk endpoint allowed-ips handshake rx tx keepalive
			candidate = fields[4]
		}
		if parsed, err := strconv.ParseInt(strings.TrimSpace(candidate), 10, 64); err == nil && parsed > newest {
			newest = parsed
		}
	}
	return newest
}
