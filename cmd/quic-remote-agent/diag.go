package main

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// diag.go implements the read-only diagnostics collect endpoint used by the
// AI assessment's authorized deep-dive loop (Phase 4). Every kind maps to a
// FIXED argv; user/LLM-supplied values only ever reach grep as individual
// arguments after strict validation, and no shell ever sees them.

type diagCollectRequest struct {
	Kind    string `json:"kind"`
	Path    string `json:"path,omitempty"`
	Pattern string `json:"pattern,omitempty"`
	Lines   int    `json:"lines,omitempty"`
}

type diagCollectResponse struct {
	Kind       string `json:"kind"`
	Command    string `json:"command"`
	ExitCode   int    `json:"exit_code"`
	Output     string `json:"output"`
	Truncated  bool   `json:"truncated"`
	DurationMs int64  `json:"duration_ms"`
	Error      string `json:"error,omitempty"`
}

const (
	diagOutputMaxBytes  = 64 << 10
	diagExecTimeout     = 15 * time.Second
	diagMaxRequestBytes = 4096
)

// Log paths reachable by log_grep: only SDP service logs and the AGW log dir.
var diagLogPathPattern = regexp.MustCompile(`^/home/xindun/sdp/[^/]+/logs/[^/]+$|^/home/xindun/agw/logs/[^/]+$`)

// grep -E pattern charset: no newlines, no leading dash handling needed
// (passed after --), bounded length to keep evaluation cheap.
var diagLogSearchPattern = regexp.MustCompile(`^[A-Za-z0-9_.:|\[\](){}^$*+\\ -]{1,120}$`)

var diagKinds = map[string]string{
	"system":   "系统负载快照（uptime/free/vmstat）",
	"process":  "进程 CPU/内存快照（pidstat 或 top）",
	"sockets":  "连接统计与 ESTABLISHED 连接列表（ss）",
	"dmesg":    "内核环形缓冲区最近 100 行（dmesg）",
	"log_grep": "在白名单日志文件中按正则检索（grep -E）",
	"network":  "主机转发、NAT、路由与 WireGuard 命名空间快照",
	"gateway":  "只读采集四层网关 xd-sdp peer 状态",
	"toolchain_host": "宿主机可用的剖析工具与 CPU 型号（只读）",
}

// buildDiagCommand validates a collect request and returns the argv plus a
// human-readable command string. Errors are safe to surface to the caller.
func buildDiagCommand(req diagCollectRequest) ([]string, string, error) {
	switch req.Kind {
	case "network":
		// 192.0.2.1 is TEST-NET-1 (RFC 5737): a route probe needs some
		// destination, and a documentation address cannot be mistaken for a
		// real deployment host.
		script := "ip -brief addr; echo; ip route; echo; ip route show table 100 2>/dev/null || true; echo; ip route show table 200 2>/dev/null || true; echo; ip route get 192.0.2.1 2>/dev/null || true; echo; ip rule; echo; iptables -nvL INPUT 2>/dev/null || true; echo; iptables -nvL FORWARD 2>/dev/null || true; echo; iptables -t nat -nvL POSTROUTING 2>/dev/null || true; echo; ss -lntup 2>/dev/null || true; echo; ip netns list; echo; for ns in $(ip netns list | awk '{print $1}' | head -20); do echo === $ns ===; ip netns exec $ns ip -brief addr; ip netns exec $ns ip -s link; ip netns exec $ns ip route; ip netns exec $ns ip route show table 100 2>/dev/null || true; ip netns exec $ns ip route show table 200 2>/dev/null || true; ip netns exec $ns ip route get 192.0.2.1 2>/dev/null || true; ip netns exec $ns ip route get 192.0.2.1 mark 51820 2>/dev/null || true; ip netns exec $ns ip rule; ip netns exec $ns wg show all 2>/dev/null || true; done"
		return []string{"sh", "-c", script}, "network snapshot (routes/rules/forward/NAT/namespaces)", nil
	case "toolchain_host":
		script := "uname -a; echo; for t in perf bpftrace gdb py-spy; do printf '%s: ' $t; command -v $t || echo MISSING; done; echo; grep -m1 'model name' /proc/cpuinfo"
		return []string{"sh", "-c", script}, "host profiling toolchain + CPU model (read-only)", nil
	case "gateway":
		script := "docker exec zeg-mgw-go sh -c '/app/bin/zeg-mgw show xd-sdp 2>/dev/null || true'; echo; ip -s link show xd-sdp"
		return []string{"sh", "-c", script}, "docker exec zeg-mgw-go zeg-mgw show xd-sdp (read-only)", nil
	case "system":
		script := "uptime; echo; free -m; echo; vmstat 1 3 2>/dev/null || true"
		return []string{"sh", "-c", script}, "sh -c '" + script + "'", nil
	case "process":
		script := "if command -v pidstat >/dev/null 2>&1; then pidstat -tur 1 3; else top -b -n 3 -d 1 | head -80; fi"
		return []string{"sh", "-c", script}, "pidstat -tur 1 3 (fallback: top -b -n 3)", nil
	case "sockets":
		script := "ss -s; echo; ss -tnp state established 2>/dev/null | head -60"
		return []string{"sh", "-c", script}, "ss -s; ss -tnp state established | head -60", nil
	case "dmesg":
		script := "dmesg -T 2>/dev/null | tail -100 || dmesg | tail -100"
		return []string{"sh", "-c", script}, "dmesg | tail -100", nil
	case "log_grep":
		path := strings.TrimSpace(req.Path)
		pattern := strings.TrimSpace(req.Pattern)
		if !diagLogPathPattern.MatchString(path) {
			return nil, "", fmt.Errorf("path 不在白名单内（仅允许 /home/xindun/sdp/<服务>/logs/* 与 /home/xindun/agw/logs/*）")
		}
		if !diagLogSearchPattern.MatchString(pattern) {
			return nil, "", fmt.Errorf("pattern 含非法字符或超长（限 1-120 位 [A-Za-z0-9_.:|(){}^$*+\\-[] 空格]）")
		}
		// Defense in depth: the pattern is passed after "--", but a leading
		// dash is still rejected so no tool ever sees flag-shaped input.
		if strings.HasPrefix(pattern, "-") {
			return nil, "", fmt.Errorf("pattern 不能以 - 开头")
		}
		lines := req.Lines
		if lines <= 0 {
			lines = 200
		}
		if lines > 500 {
			lines = 500
		}
		argv := []string{"grep", "-E", "-m", fmt.Sprintf("%d", lines), "--", pattern, path}
		return argv, fmt.Sprintf("grep -E -m %d -- %q %s", lines, pattern, path), nil
	default:
		return nil, "", fmt.Errorf("未知采集类型 %q，可用: %s", req.Kind, kindList())
	}
}

func kindList() string {
	names := make([]string, 0, len(diagKinds))
	for name := range diagKinds {
		names = append(names, name)
	}
	// stable-ish order without importing sort for 5 items
	order := []string{"system", "process", "sockets", "network", "gateway", "toolchain_host", "dmesg", "log_grep"}
	out := make([]string, 0, len(order))
	for _, name := range order {
		for _, have := range names {
			if name == have {
				out = append(out, name)
				break
			}
		}
	}
	return strings.Join(out, ", ")
}

func handleDiagCollect(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req diagCollectRequest
	if err := decodeJSON(http.MaxBytesReader(w, r.Body, diagMaxRequestBytes), &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request: " + err.Error()})
		return
	}
	req.Kind = strings.TrimSpace(req.Kind)
	argv, display, err := buildDiagCommand(req)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), diagExecTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	started := time.Now()
	runErr := cmd.Run()
	duration := time.Since(started)

	exitCode := 0
	errText := ""
	if runErr != nil {
		if ctx.Err() != nil {
			errText = "采集超时（15s）"
			exitCode = -1
		} else if exitErr, ok := runErr.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else {
			errText = runErr.Error()
			exitCode = -1
		}
	}
	output := buf.String()
	truncated := false
	if len(output) > diagOutputMaxBytes {
		// Cutting on a byte count can split a multi-byte rune and put invalid
		// UTF-8 into the JSON response; back up to a rune boundary.
		output = trimUTF8Bytes(output, diagOutputMaxBytes) + "\n...[truncated]"
		truncated = true
	}
	if strings.TrimSpace(output) == "" && errText == "" {
		output = "(无输出)"
	}
	writeJSON(w, http.StatusOK, diagCollectResponse{
		Kind:       req.Kind,
		Command:    display,
		ExitCode:   exitCode,
		Output:     output,
		Truncated:  truncated,
		DurationMs: duration.Milliseconds(),
		Error:      errText,
	})
}

// trimUTF8Bytes returns at most limit bytes of text, never splitting a rune.
func trimUTF8Bytes(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	end := limit
	for end > 0 && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end]
}
