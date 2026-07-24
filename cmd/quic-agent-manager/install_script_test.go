package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstallScriptIncludesNetworkDependencyInstall(t *testing.T) {
	server := &Server{bundleDir: t.TempDir()}
	req := httptest.NewRequest(http.MethodGet, "http://manager.local:18081/api/bundle/install.sh", nil)
	rec := httptest.NewRecorder()

	server.handleInstallScript(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}
	script := rec.Body.String()
	for _, want := range []string{
		"detect_pkg_manager()",
		"install_network_tools()",
		"apt-get install -y iproute2 wireguard-tools",
		"dnf install -y iproute wireguard-tools",
		"yum install -y iproute wireguard-tools",
		"install_bundled_wireguard_rpm()",
		"/api/bundle/linux-rpms/$rpm_name",
		"wireguard-tools-1.0.20210914-1.el8.x86_64.rpm",
		"/api/bundle/manifest",
		"/opt/quic-remote/manifest.json",
		"No supported package manager found",
		"ExecStart=/opt/quic-remote/quic-remote-agent",
		"-business-loader-bin /opt/quic-remote/business-loader",
		"Registering agent to manager: http://manager.local:18081",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("install script missing %q\nscript:\n%s", want, script)
		}
	}
	if strings.Contains(script, "%!") {
		t.Fatalf("install script contains fmt formatting error: %s", script)
	}
}

func TestBundleRevisionMarksOlderAgentForUpdate(t *testing.T) {
	bundleDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(bundleDir, "manifest.json"), []byte(`{"bundle_revision":"new-build"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir}

	older := Agent{BundleRevision: "old-build"}
	server.applyBundleUpdateState(&older)
	if !older.UpdateAvailable {
		t.Fatal("expected older bundle revision to require an update")
	}

	current := Agent{BundleRevision: "new-build"}
	server.applyBundleUpdateState(&current)
	if current.UpdateAvailable {
		t.Fatal("expected matching bundle revision to be current")
	}
}

func TestSelfUpdateConnectionDropIsAccepted(t *testing.T) {
	cases := []error{
		errors.New(`Post "http://127.0.0.1:25131/api/self/update": read tcp 127.0.0.1:25209->127.0.0.1:25131: wsarecv: An existing connection was forcibly closed by the remote host.`),
		errors.New("connection reset by peer"),
		errors.New("EOF"),
	}
	for _, err := range cases {
		if !isSelfUpdateConnectionDrop(err) {
			t.Fatalf("expected self update connection drop to be accepted: %v", err)
		}
	}
	if isSelfUpdateConnectionDrop(errors.New("dial tcp 127.0.0.1:25131: connect: connection refused")) {
		t.Fatalf("connection refused before update should not be treated as accepted")
	}
}

func TestAgentUpdateRejectsMissingRequiredBundleFiles(t *testing.T) {
	t.Chdir(t.TempDir())
	server := &Server{
		agents: map[string]Agent{
			"agent-1": {
				ID:        "agent-1",
				BaseURL:   "http://127.0.0.1:1",
				AgentPort: 1,
			},
		},
		bundleDir: t.TempDir(),
	}
	req := httptest.NewRequest(http.MethodPost, "http://manager.local:18081/api/agent/update", strings.NewReader(`{"id":"agent-1"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Host = "manager.local:18081"
	rec := httptest.NewRecorder()

	server.handleAgentUpdate(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected HTTP 400, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "Linux Agent bundle is incomplete") || !strings.Contains(body, "quic-remote-agent") {
		t.Fatalf("expected missing bundle details, got: %s", body)
	}
}

func TestBundleFilePathFindsPortableDistBundle(t *testing.T) {
	root := t.TempDir()
	bundleDir := filepath.Join(root, "dist", "quic-remote-bundle-linux-amd64")
	if err := os.MkdirAll(bundleDir, 0o755); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(bundleDir, "quic-remote-agent")
	if err := os.WriteFile(want, []byte("agent"), 0o755); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: filepath.Join(root, "missing")}

	got, ok := server.findBundleFileFromBase(root, "quic-remote-agent")
	if !ok {
		t.Fatal("expected portable dist bundle file to be found")
	}
	if got != want {
		t.Fatalf("bundle path = %q, want %q", got, want)
	}
}

func TestSanitizeAgentForResponseRemovesSSHSecrets(t *testing.T) {
	agent := Agent{
		ID:            "http://127.0.0.1:20080",
		BaseURL:       "http://127.0.0.1:20080",
		SSHPassword:   "secret-password",
		SSHPrivateKey: "secret-key",
		SSHHost:       "192.0.2.10",
		SSHUser:       "root",
	}

	got := sanitizeAgentForResponse(agent)

	if got.SSHPassword != "" || got.SSHPrivateKey != "" {
		t.Fatalf("expected SSH secrets to be removed from response, got password=%q private_key=%q", got.SSHPassword, got.SSHPrivateKey)
	}
	if got.SSHHost != agent.SSHHost || got.SSHUser != agent.SSHUser {
		t.Fatalf("expected non-sensitive SSH metadata to remain")
	}
}

func TestDefaultSSHInstallDirUsesUserHomeForNonRoot(t *testing.T) {
	if got := defaultSSHInstallDir("root"); got != "/opt/quic-remote" {
		t.Fatalf("root default install dir = %q, want /opt/quic-remote", got)
	}
	if got := defaultSSHInstallDir("xindun"); got != "$HOME/quic-remote" {
		t.Fatalf("non-root default install dir = %q, want $HOME/quic-remote", got)
	}
}

func TestNormalizeSSHInstallDir(t *testing.T) {
	home := "/home/xindun"
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{name: "empty uses quic remote under home", raw: "", want: "/home/xindun/quic-remote"},
		{name: "tilde root", raw: "~", want: "/home/xindun"},
		{name: "tilde child", raw: "~/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "home var child", raw: "$HOME/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "braced home var child", raw: "${HOME}/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "relative child", raw: "quic-remote", want: "/home/xindun/quic-remote"},
		{name: "absolute preserved", raw: "/data/quic-remote", want: "/data/quic-remote"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := normalizeSSHInstallDir(tc.raw, home); got != tc.want {
				t.Fatalf("normalizeSSHInstallDir(%q, %q) = %q, want %q", tc.raw, home, got, tc.want)
			}
		})
	}
}
