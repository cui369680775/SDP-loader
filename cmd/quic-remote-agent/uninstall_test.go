package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strings"
	"testing"
)

// A shared directory must never be deleted wholesale: the desktop layout puts
// the local Agent next to the Manager itself.
func TestRemoveAgentArtifactsKeepsForeignFilesInSharedDir(t *testing.T) {
	dir := t.TempDir()
	files := []string{"quic-remote-agent", "quic-loader", "manifest.json", "quic-agent-manager"}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	steps, failures := removeAgentArtifacts(dir, "", "")

	if len(failures) != 0 {
		t.Fatalf("failures = %v, want none", failures)
	}
	if _, err := os.Stat(filepath.Join(dir, "quic-agent-manager")); err != nil {
		t.Fatalf("manager binary was removed: %v", err)
	}
	for _, name := range []string{"quic-remote-agent", "quic-loader", "manifest.json"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("agent file %s was not removed (err=%v)", name, err)
		}
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("shared directory was removed: %v", err)
	}
	if !strings.Contains(strings.Join(steps, "\n"), "目录被其它程序共用") {
		t.Fatalf("steps = %v, want the shared-directory note", steps)
	}
}

func TestRemoveAgentArtifactsDeletesStandardInstall(t *testing.T) {
	installDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(installDir, "quic-remote-agent"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(installDir, "remote-jobs", "tunnel-1"), 0o755); err != nil {
		t.Fatal(err)
	}
	configDir := filepath.Join(t.TempDir(), "sdp-perf-agent")
	if err := os.MkdirAll(configDir, 0o755); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(configDir, "agent.yaml")
	if err := os.WriteFile(configPath, []byte("listen: :18080\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	steps, failures := removeAgentArtifacts(installDir, configPath, filepath.Join(installDir, "remote-jobs"))

	if len(failures) != 0 {
		t.Fatalf("failures = %v, want none", failures)
	}
	if _, err := os.Stat(installDir); !os.IsNotExist(err) {
		t.Fatalf("install dir still present (err=%v)", err)
	}
	if _, err := os.Stat(configDir); !os.IsNotExist(err) {
		t.Fatalf("config dir still present (err=%v)", err)
	}
	joined := strings.Join(steps, "\n")
	for _, want := range []string{"已删除安装目录", "已删除配置文件", "已删除配置目录", "工作目录已随安装目录删除"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("steps = %v, want a step mentioning %q", steps, want)
		}
	}
}

// A directory that holds no Agent installation is refused rather than guessed
// at: `rm -rf` on someone else's folder is unrecoverable.
func TestRemoveAgentArtifactsRefusesUnknownDir(t *testing.T) {
	dir := t.TempDir()
	keep := filepath.Join(dir, "important.txt")
	if err := os.WriteFile(keep, []byte("data"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, failures := removeAgentArtifacts(dir, "", "")

	if len(failures) == 0 || !strings.Contains(strings.Join(failures, ";"), "不是 Agent 安装布局") {
		t.Fatalf("failures = %v, want a refused-directory failure", failures)
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("foreign file was deleted: %v", err)
	}
}

// work_dir outside the install directory is reported, never removed: it may be
// shared with other tooling and its contents are evidence.
func TestRemoveAgentArtifactsReportsCustomWorkDir(t *testing.T) {
	installDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(installDir, "quic-remote-agent"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	workDir := t.TempDir()

	steps, failures := removeAgentArtifacts(installDir, "", workDir)

	if len(failures) != 0 {
		t.Fatalf("failures = %v, want none", failures)
	}
	if _, err := os.Stat(workDir); err != nil {
		t.Fatalf("custom work dir was removed: %v", err)
	}
	if !strings.Contains(strings.Join(steps, "\n"), "自定义工作目录保留") {
		t.Fatalf("steps = %v, want the kept-work-dir note", steps)
	}
}

// The stop child must let the HTTP response reach the Manager first, and must
// stop the service explicitly: the unit is installed with Restart=always, so an
// internal exit would bring the Agent straight back.
func TestStopSelfUninstallCommandStopsServiceAfterDelay(t *testing.T) {
	command, args := stopSelfUninstallCommand(4321)
	joined := command + " " + strings.Join(args, " ")

	if runtime.GOOS == "windows" {
		if !strings.Contains(joined, "sc.exe stop sdp-perf-agent") {
			t.Fatalf("command = %q, want the Windows service stop", joined)
		}
		if !strings.Contains(joined, "taskkill /pid 4321") {
			t.Fatalf("command = %q, want a fallback that stops this pid", joined)
		}
		return
	}
	if !strings.Contains(joined, "sleep 1") {
		t.Fatalf("command = %q, want a delay so the response can flush", joined)
	}
	if !strings.Contains(joined, "systemctl disable --now sdp-perf-agent") {
		t.Fatalf("command = %q, want an explicit service stop (Restart=always)", joined)
	}
	if !strings.Contains(joined, "kill -TERM 4321") {
		t.Fatalf("command = %q, want a fallback that stops this pid", joined)
	}
}

func TestHandleSelfUninstallRequiresExplicitConfirmation(t *testing.T) {
	server := &Server{categrafJobs: map[string]*managedCategraf{}, jobs: map[string]*jobrunner.Job{}}

	recorder := httptest.NewRecorder()
	server.handleSelfUninstall(recorder, httptest.NewRequest(http.MethodPost, "/api/self/uninstall", strings.NewReader(`{}`)))

	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", recorder.Code, recorder.Body.String())
	}
	var payload map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(payload["error"], "confirm=uninstall") {
		t.Fatalf("error = %q, want the confirmation hint", payload["error"])
	}
}
