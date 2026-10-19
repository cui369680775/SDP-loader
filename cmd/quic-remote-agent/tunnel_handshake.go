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

// TunnelHandshakeFreshSec bounds how old a completed handshake may be and
// still count as a live tunnel. A stale handshake (keepalive stopped, peer
// already gone on the gateway side) used to pass as OK here, and iperf3 then
// burned its own timeout before reporting Operation timed out, which hid the
// real cause: this pool tunnel is dead.
const TunnelHandshakeFreshSec = 180

type tunnelHandshakeProbeRequest struct {
	Namespace  string `json:"namespace"`
	ServerIP   string `json:"server_ip"`
	ServerPort int    `json:"server_port"`
}

type tunnelHandshakeProbeResponse struct {
	OK                    bool     `json:"ok"`
	Reason                string   `json:"reason,omitempty"`
	Skipped               bool     `json:"skipped,omitempty"`
	Namespace             string   `json:"namespace,omitempty"`
	Interfaces            []string `json:"interfaces,omitempty"`
	Endpoint              string   `json:"endpoint,omitempty"`
	TargetIP              string   `json:"target_ip,omitempty"`
	LatestHandshakeUnix   int64    `json:"latest_handshake_unix,omitempty"`
	LatestHandshakeAgeSec int64    `json:"latest_handshake_age_sec,omitempty"`
	ProbeSent             bool     `json:"probe_sent,omitempty"`
	Detail                string   `json:"detail,omitempty"`
	Message               string   `json:"message,omitempty"`
}

// handleTunnelHandshakeProbe answers one question before a tunnel throughput
// run burns its timeout: does the WireGuard client pool in this namespace still
// exist, and does it have a live handshake with its peer? Three distinct
// failures live behind the original question and each needs its own answer:
//
//   - pool gone (TTL cleanup): namespace and interfaces are absent. Blaming the
//     handshake here would send the reader after the target gateway when the
//     fix is entirely local -- rebuild the pool.
//   - pool present, handshake dead: configuration checks all pass yet the peer
//     never answers; that is the target-side data plane.
//   - non-WireGuard namespace: nothing to check, skip without blocking.
//
// The probe actively stimulates the link (a few ICMP echo packets through the
// tunnel, exactly the traffic that forces a handshake) so lazy WireGuard
// handshakes are told apart from dead ones before iperf3 spends its own
// timeout rediscovering the problem.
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
			Reason:    "pool_missing",
			Message:   fmtPoolMissingMessage(ns, targetIP, err.Error()),
		})
		return
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", "interfaces")
	if err != nil {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:        false,
			Namespace: ns,
			Reason:    "probe_error",
			Message:   "读取 WireGuard 接口失败: " + err.Error(),
		})
		return
	}
	interfaces := strings.Fields(out)
	if len(interfaces) == 0 {
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:        false,
			Namespace: ns,
			Reason:    "pool_missing",
			Message:   fmtPoolMissingMessage(ns, targetIP, "命名空间内已无 WireGuard 接口"),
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
	// A completed handshake only proves a live data plane while it is fresh.
	// Once pool keepalive stops, latest-handshake freezes in the past while
	// the peer no longer answers (seen in the field: keepalive every 25s,
	// packets with no reply). Passing that through sent iperf3 into its own
	// timeout; require a FRESH handshake instead.
	probeStarted := time.Now()
	handshakeAgeSec := int64(0)
	if handshake > 0 {
		handshakeAgeSec = int64(time.Since(time.Unix(handshake, 0)).Seconds())
	}
	fresh := handshakeFresh(probeStarted, handshake)
	staleHandshake := handshake > 0
	if fresh {
		// A fresh handshake is necessary but not sufficient. A one-way tunnel
		// (handshake healthy, packets only flow outwards) also has a fresh
		// handshake, and iperf3 still cannot complete its control connection.
		// Confirm the target port answers through this tunnel before declaring
		// the data plane usable.
		if reachable, dialDetail := probeTunnelTargetReachable(ns, targetIP, req.ServerPort); !reachable {
			writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
				OK:                    false,
				Namespace:             ns,
				Reason:                "target_unreachable",
				Interfaces:            interfaces,
				Endpoint:              endpoint,
				TargetIP:              targetIP,
				LatestHandshakeUnix:   handshake,
				LatestHandshakeAgeSec: handshakeAgeSec,
				Detail:                dialDetail,
				Message:               fmtTargetUnreachableMessage(ns, targetIP, req.ServerPort, handshakeAgeSec, dialDetail),
			})
			return
		}
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:                    true,
			Namespace:             ns,
			Interfaces:            interfaces,
			Endpoint:              endpoint,
			TargetIP:              targetIP,
			LatestHandshakeUnix:   handshake,
			LatestHandshakeAgeSec: handshakeAgeSec,
			Detail:                "握手新鲜且目标端口可达，隧道链路可用",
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
	freshFloor := probeStarted.Add(-2 * time.Second).Unix()
	deadline := time.Now().Add(TunnelHandshakeProbeGrace)
	for time.Now().Before(deadline) {
		for _, iface := range interfaces {
			if out, err := jobrunner.CommandOutput("ip", "netns", "exec", ns, "wg", "show", iface, "latest-handshakes"); err == nil {
				if ts := parseWireGuardLatestHandshakes(out); ts > freshFloor {
					handshake = ts
				}
			}
		}
		if handshake > freshFloor {
			break
		}
		time.Sleep(time.Second)
	}
	if handshake > freshFloor {
		// 同样是「需要主动刺激才刷新握手」的高风险命名空间（空闲/陈旧会话），不能只凭
		// 握手刷新就放行：单向隧道（只发不收）握手照样会刷新，iperf3 控制连接仍会超时。
		// 必须和上面 fresh 分支一样实拨目标端口，两条路径判据保持一致，避免放行黑洞命名
		// 空间后又让 iperf3 去撞 Operation timed out。
		freshAgeSec := int64(time.Since(time.Unix(handshake, 0)).Seconds())
		if reachable, dialDetail := probeTunnelTargetReachable(ns, targetIP, req.ServerPort); !reachable {
			writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
				OK:                    false,
				Namespace:             ns,
				Reason:                "target_unreachable",
				Interfaces:            interfaces,
				Endpoint:              endpoint,
				TargetIP:              targetIP,
				LatestHandshakeUnix:   handshake,
				LatestHandshakeAgeSec: freshAgeSec,
				ProbeSent:             probeSent,
				Detail:                dialDetail,
				Message:               fmtTargetUnreachableMessage(ns, targetIP, req.ServerPort, freshAgeSec, dialDetail),
			})
			return
		}
		writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
			OK:                    true,
			Namespace:             ns,
			Interfaces:            interfaces,
			Endpoint:              endpoint,
			TargetIP:              targetIP,
			LatestHandshakeUnix:   handshake,
			LatestHandshakeAgeSec: freshAgeSec,
			ProbeSent:             probeSent,
			Detail:                "主动探测后握手已刷新且目标端口可达，隧道链路可用",
		})
		return
	}
	reason := "handshake_failed"
	message := fmtHandshakeProbeMessage(ns, interfaces, endpoint, targetIP, probeDetail)
	if staleHandshake {
		reason = "handshake_stale"
		message = fmtHandshakeStaleMessage(ns, handshakeAgeSec, interfaces, endpoint, targetIP, probeDetail)
	}
	writeJSON(w, http.StatusOK, tunnelHandshakeProbeResponse{
		OK:                    false,
		Namespace:             ns,
		Reason:                reason,
		Interfaces:            interfaces,
		Endpoint:              endpoint,
		TargetIP:              targetIP,
		LatestHandshakeUnix:   handshake,
		LatestHandshakeAgeSec: handshakeAgeSec,
		ProbeSent:             probeSent,
		Detail:                probeDetail,
		Message:               message,
	})
}

// handshakeFresh answers whether a completed handshake still proves a live
// data plane. Zero means no handshake has ever completed, which is not a
// verdict on its own (WireGuard handshakes are lazy) -- the probe stimulates
// the link first and only then requires a fresh timestamp.
func handshakeFresh(now time.Time, unix int64) bool {
	if unix <= 0 {
		return false
	}
	return now.Sub(time.Unix(unix, 0)) <= TunnelHandshakeFreshSec*time.Second
}

// probeTunnelTargetReachable opens a TCP connection to the target service
// from inside the namespace. A one-way tunnel (handshake healthy, packets
// only flow outwards: 2.9 GiB sent / 2.4 MiB received on the pool that hit
// this) still has a fresh handshake, so the handshake gate alone cannot
// catch it -- the iperf3 control connection to the target port is what
// actually needs to succeed. bash /dev/tcp is used because the agent image
// has bash and timeout but no guarantee of nc/curl.
func probeTunnelTargetReachable(ns, targetIP string, targetPort int) (bool, string) {
	if targetIP == "" || targetPort <= 0 || targetPort > 65535 {
		return true, ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	script := fmt.Sprintf("exec 3<>/dev/tcp/%s/%d", targetIP, targetPort)
	// The TCP dial must run inside the candidate namespace; a host-side dial
	// only proves the Agent host route, not the WireGuard data plane.
	dial := exec.CommandContext(ctx, "ip", "netns", "exec", ns, "bash", "-c", script)
	applyHiddenProcess(dial)
	out, err := dial.CombinedOutput()
	if err == nil {
		return true, strings.TrimSpace(string(out))
	}
	if ctx.Err() == context.DeadlineExceeded {
		return false, fmt.Sprintf("TCP dial timed out after %s inside namespace %s", 5*time.Second, ns)
	}
	detail := strings.TrimSpace(string(out))
	if detail == "" {
		detail = err.Error()
	}
	return false, tailProbeOutput(detail)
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

// fmtPoolMissingMessage covers the case where the WireGuard client pool is
// gone -- most often a TTL cleanup, or a pool that was never created. The
// namespace and its interfaces are gone with it, so there is nothing to
// handshake with. It deliberately does NOT blame the target-side gateway: the
// fix lives entirely on this side, because rebuilding the pool recreates the
// namespace, the interfaces and the peers in a single task.
func fmtPoolMissingMessage(ns, targetIP, detail string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "WireGuard 客户端池不存在或已失效：命名空间 %s 及其 WireGuard 接口均不存在。", ns)
	if targetIP != "" {
		fmt.Fprintf(&b, "目标 %s 无法建立隧道。", targetIP)
	}
	b.WriteString("这通常是因为客户端池已被 TTL 清理（或尚未创建），与被测端 SDP 数据面无关。")
	b.WriteString("请先重新创建客户端池（WireGuard 客户端任务），等待命名空间与握手就绪后再执行隧道验收。")
	if detail != "" {
		b.WriteString("检测细节: " + detail)
	}
	return b.String()
}

// fmtTargetUnreachableMessage covers the one-way tunnel: the handshake is
// healthy and fresh, but a TCP connection to the target port never completes
// through this namespace. Observed on a pool that shipped 2.91 GiB and got
// 2.37 MiB back -- the control connection iperf3 needs cannot be established.
// The handshake said yes, so only a real dial to the target tells the truth.
func fmtTargetUnreachableMessage(ns, targetIP string, targetPort int, handshakeAgeSec int64, detail string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "隧道数据面单向不通：命名空间 %s 的 WireGuard 握手新鲜（%d 秒内），但目标 %s:%d 的 TCP 连接经隧道无法建立", ns, handshakeAgeSec, targetIP, targetPort)
	b.WriteString("。握手能建、数据回不来，这是典型的单向隧道：该池只往外发得出去、收不回来（iperf3 的控制连接因此超时，报 Operation timed out）。请在「客户端专项」重建该客户端池或换一个可用池；这不是被测业务侧的问题。")
	if detail != "" {
		b.WriteString("探测输出: " + detail)
	}
	return b.String()
}

// fmtHandshakeStaleMessage covers a pool that exists and is configured, whose
// last handshake is too old to prove a live data plane: the probe stimulated
// the link (ICMP through the tunnel, the traffic that forces a handshake) and
// no fresh handshake landed inside the grace window. That is pool-level
// deadness: keepalive is configured every 25s yet the peer never answers, so
// the session is stale on the gateway side. Rebuilding the pool (or picking
// another live pool) is the fix on this side; blaming the target data plane
// here would send the reader after the wrong machine.
func fmtHandshakeStaleMessage(ns string, ageSec int64, interfaces []string, endpoint, targetIP, detail string) string {
	iface := strings.Join(interfaces, ",")
	if iface == "" {
		iface = "（未发现 WireGuard 接口）"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "WireGuard 客户端池隧道数据面已失效：命名空间 %s 内接口 %s", ns, iface)
	if endpoint != "" {
		fmt.Fprintf(&b, " 与对端 %s", endpoint)
	} else {
		b.WriteString(" 与配置的隧道端点")
	}
	if ageSec > 0 {
		fmt.Fprintf(&b, "；最近一次握手在 %d 秒前（保活每 25 秒一次，超过 %d 秒即视为陈旧）", ageSec, TunnelHandshakeFreshSec)
	}
	if targetIP != "" {
		fmt.Fprintf(&b, "；已向目标 %s 发出探测包，仍无法刷新出新鲜握手", targetIP)
	}
	b.WriteString("。命名空间与接口都在，但握手刷新不出来——该池的隧道会话已死（保活/注册过期或对端已移除该 peer），iperf3 此时只会报 Operation timed out。请在「客户端专项」重建该客户端池，或换一个可用池后重试；这不是被测业务侧的问题。")
	if detail != "" {
		b.WriteString("探测输出: " + detail)
	}
	return b.String()
}

// fmtHandshakeProbeMessage is reserved for the case where the pool is alive
// and configured but the handshake with the peer never completes. Here the
// target-side data plane is the place to look.
func fmtHandshakeProbeMessage(ns string, interfaces []string, endpoint, targetIP, detail string) string {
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
	b.WriteString("。控制器 AllowedIPs 放行不代表数据面可达，请排查被测端 SDP 网关/数据面服务是否在运行、UDP 端点端口是否放行、客户端注册是否仍有效。")
	if detail != "" {
		b.WriteString("探测输出: " + detail)
	}
	return b.String()
}

// parseWireGuardDumpEndpoint pulls the peer endpoint out of "wg show iface
// dump" output. The first line describes the interface itself; every later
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
// from "wg show iface latest-handshakes" (peer TAB unix) or from the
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
