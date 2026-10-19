package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestBuildDiagCommandWhitelistKinds(t *testing.T) {
	for _, kind := range []string{"system", "process", "sockets", "dmesg"} {
		argv, display, err := buildDiagCommand(diagCollectRequest{Kind: kind})
		if err != nil {
			t.Fatalf("%s: %v", kind, err)
		}
		if len(argv) < 3 || argv[0] != "sh" || argv[1] != "-c" {
			t.Fatalf("%s: expected fixed sh -c argv, got %v", kind, argv)
		}
		if display == "" {
			t.Fatalf("%s: empty display", kind)
		}
	}
}

func TestBuildDiagCommandNetworkIncludesUserSpaceRouteTable(t *testing.T) {
	argv, _, err := buildDiagCommand(diagCollectRequest{Kind: "network"})
	if err != nil {
		t.Fatal(err)
	}
	script := strings.Join(argv, " ")
 if strings.Count(script, "ip route show table 200") < 2 {
   t.Fatalf("network diagnostics must include host and namespace table 200 routes: %s", script)
 }
 if !strings.Contains(script, "wg show all") || strings.Contains(script, "wg show all dump") {
   t.Fatalf("network diagnostics must show runtime state without private-key dump output")
 }
}

func TestBuildDiagCommandRejectsUnknownKind(t *testing.T) {
	if _, _, err := buildDiagCommand(diagCollectRequest{Kind: "rm_rf"}); err == nil {
		t.Fatal("unknown kind must be rejected")
	}
	if _, _, err := buildDiagCommand(diagCollectRequest{Kind: ""}); err == nil {
		t.Fatal("empty kind must be rejected")
	}
}

func TestBuildDiagCommandLogGrepValidation(t *testing.T) {
	// 合法：白名单目录 + 安全正则
	argv, _, err := buildDiagCommand(diagCollectRequest{
		Kind:    "log_grep",
		Path:    "/home/xindun/sdp/xd-sdp-controller/logs/error.log",
		Pattern: "ERROR|timeout",
		Lines:   100,
	})
	if err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
	if argv[0] != "grep" || argv[1] != "-E" {
		t.Fatalf("unexpected argv: %v", argv)
	}
	joined := strings.Join(argv, " ")
	if !strings.Contains(joined, "-- ERROR|timeout /home/xindun/sdp") {
		t.Fatalf("pattern/path not passed as args: %v", argv)
	}

	// 路径逃逸
	for _, path := range []string{
		"/etc/shadow",
		"/home/xindun/sdp/../.ssh/id_rsa",
		"/home/xindun/sdp/xd-sdp-controller/logs/../../secrets",
		"/home/xindun/middleware/etcd/data",
		"/home/xindun/sdp/mysql_data/ibdata1",
	} {
		if _, _, err := buildDiagCommand(diagCollectRequest{Kind: "log_grep", Path: path, Pattern: "x"}); err == nil {
			t.Errorf("path must be rejected: %s", path)
		}
	}

	// pattern 注入面
	for _, pattern := range []string{
		"x; rm -rf /",
		"x`id`",
		"x\ny",
		"--foo",
		strings.Repeat("a", 200),
	} {
		if _, _, err := buildDiagCommand(diagCollectRequest{Kind: "log_grep", Path: "/home/xindun/sdp/xd-sdp-controller/logs/error.log", Pattern: pattern}); err == nil {
			t.Errorf("pattern must be rejected: %q", pattern)
		}
	}
}

func TestBuildDiagCommandLogGrepLinesClamped(t *testing.T) {
	argv, _, err := buildDiagCommand(diagCollectRequest{
		Kind:    "log_grep",
		Path:    "/home/xindun/agw/logs/access.log",
		Pattern: "error",
		Lines:   99999,
	})
	if err != nil {
		t.Fatal(err)
	}
	if argv[3] != "500" {
		t.Fatalf("lines must clamp to 500, got %v", argv)
	}
}

func TestHandleDiagCollectHTTP(t *testing.T) {
	// 非法路径 → 400
	bad := httptest.NewRequest(http.MethodPost, "/api/diag/collect", strings.NewReader(
		`{"kind":"log_grep","path":"/etc/shadow","pattern":"x"}`))
	rec := httptest.NewRecorder()
	handleDiagCollect(rec, bad)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "白名单") {
		t.Fatalf("expected whitelist error: %s", rec.Body.String())
	}

	// 未知 kind → 400
	unknown := httptest.NewRequest(http.MethodPost, "/api/diag/collect", strings.NewReader(`{"kind":"reboot"}`))
	rec2 := httptest.NewRecorder()
	handleDiagCollect(rec2, unknown)
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec2.Code)
	}

	// 合法 system → 200（本机无 sh 也允许，exit_code 记录失败原因）
	ok := httptest.NewRequest(http.MethodPost, "/api/diag/collect", strings.NewReader(`{"kind":"system"}`))
	rec3 := httptest.NewRecorder()
	handleDiagCollect(rec3, ok)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec3.Code, rec3.Body.String())
	}
	var resp diagCollectResponse
	if err := json.Unmarshal(rec3.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Kind != "system" || resp.Command == "" {
		t.Fatalf("unexpected response: %+v", resp)
	}
}

func TestTrimUTF8BytesNeverSplitsRune(t *testing.T) {
	// 4-byte runes straddling the limit must be dropped whole, not cut.
	text := strings.Repeat("a", 9) + "🚀🚀🚀"
	got := trimUTF8Bytes(text, 10)
	if len(got) > 10 {
		t.Fatalf("over budget: %d bytes", len(got))
	}
	if !utf8.ValidString(got) {
		t.Fatalf("cut produced invalid UTF-8: %q", got)
	}
	if got != strings.Repeat("a", 9) {
		t.Fatalf("expected the partial rune dropped, got %q", got)
	}
	if back := trimUTF8Bytes("short", 100); back != "short" {
		t.Fatalf("under-budget text must be returned unchanged, got %q", back)
	}
}
