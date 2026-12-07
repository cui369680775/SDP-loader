package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestNormalizeAgentListen(t *testing.T) {
	valid := map[string]string{
		"":                "",
		"  ":              "",
		":18082":          ":18082",
		" :18082 ":        ":18082",
		"127.0.0.1:18082": "127.0.0.1:18082",
		"0.0.0.0:18090":   "0.0.0.0:18090",
		"[::1]:18082":     "[::1]:18082",
	}
	for raw, want := range valid {
		got, err := normalizeAgentListen(raw)
		if err != nil {
			t.Fatalf("normalizeAgentListen(%q) error: %v", raw, err)
		}
		if got != want {
			t.Fatalf("normalizeAgentListen(%q)=%q, want %q", raw, got, want)
		}
	}

	invalid := []string{
		"18082",            // 缺少冒号，无法确定端口
		":0",               // 端口越界
		":70000",           // 端口越界
		":18082; rm -rf /", // 会被拼进远端 shell 命令
		"a b:18082",        // 主机名含空白
		":1808x",           // 非数字端口
		"[::1]18082",       // 缺少端口分隔
	}
	for _, raw := range invalid {
		if got, err := normalizeAgentListen(raw); err == nil {
			t.Fatalf("normalizeAgentListen(%q)=%q, want error", raw, got)
		}
	}
}

func TestAgentRemoteInstallCommandListenOverride(t *testing.T) {
	server := &Server{}
	base := "mkdir -p quic-agent && cd quic-agent && curl -fsSL http://172.11.3.16:18081/api/bundle/install.sh | bash"
	if got := server.agentRemoteInstallCommand("172.11.3.16:18081", ""); got != base {
		t.Fatalf("command without listen = %q, want %q", got, base)
	}
	if got, want := server.agentRemoteInstallCommand("172.11.3.16:18081", ":18082"), base+" -s -- --listen :18082"; got != want {
		t.Fatalf("command with listen = %q, want %q", got, want)
	}

	// A web Manager serves TLS with a self-signed certificate: the generated
	// command must use https and tolerate that certificate.
	tlsServer := &Server{webTLS: true}
	tlsBase := "mkdir -p quic-agent && cd quic-agent && curl -fsSLk https://172.11.3.16:60443/api/bundle/install.sh | bash"
	if got := tlsServer.agentRemoteInstallCommand("172.11.3.16:60443", ""); got != tlsBase {
		t.Fatalf("tls command = %q, want %q", got, tlsBase)
	}
}

func TestHandleDeployRejectsInvalidListen(t *testing.T) {
	server := &Server{}
	body := strings.NewReader(`{"host":"192.168.91.204","user":"root","password":"x","listen":"18082"}`)
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/agent/deploy", body)

	server.handleDeploy(recorder, request)

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%q, want 400", recorder.Code, recorder.Body.String())
	}
	if strings.Contains(recorder.Body.String(), "deploying") {
		t.Fatalf("invalid listen must not start a deployment: %q", recorder.Body.String())
	}
}

func TestHandleBundleInfoAppendsListenOverride(t *testing.T) {
	server := &Server{bundleDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/bundle/info?listen="+url.QueryEscape(":18082"), nil)
	request.Host = "manager.local:18081"

	server.handleBundleInfo(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status=%d body=%q", recorder.Code, recorder.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	want := "curl -fsSL http://manager.local:18081/api/bundle/install.sh | sudo bash -s -- --listen :18082"
	for _, key := range []string{"curl_command", "secure_curl_command"} {
		if got := body[key]; got != want {
			t.Fatalf("%s=%q, want %q", key, got, want)
		}
	}
}

func TestHandleBundleInfoRejectsInvalidListen(t *testing.T) {
	server := &Server{bundleDir: t.TempDir()}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/bundle/info?listen="+url.QueryEscape(":18082;id"), nil)
	request.Host = "manager.local:18081"

	server.handleBundleInfo(recorder, request)

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%q, want 400", recorder.Code, recorder.Body.String())
	}
}
