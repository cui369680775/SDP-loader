package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// readOfflineUninstallScript loads the uninstall.sh shipped in the offline bundle.
func readOfflineUninstallScript(t *testing.T) string {
	t.Helper()
	path := filepath.Join("..", "..", "scripts", "uninstall.sh")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}

// The offline bundle also serves --user-mode installs, which live under the
// user's home directory and run without systemd. The old script refused to run
// at all without root and only knew /opt/quic-remote, so user-mode hosts could
// neither uninstall nor clean up.
func TestOfflineUninstallScriptSupportsUserMode(t *testing.T) {
	script := readOfflineUninstallScript(t)
	for _, want := range []string{
		`TARGET_DIRS+=("$HOME/quic-remote")`,
		"--user-mode",
		"agent.pid",
		`pkill -f "${dir%/}/"`,
		"is_safe_dir",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("offline uninstall.sh missing %q\nscript:\n%s", want, script)
		}
	}
	for _, unwanted := range []string{
		"卸载需要 root 权限",
		`if [ "$(id -u)" -ne 0 ]; then`,
	} {
		if strings.Contains(script, unwanted) {
			t.Fatalf("offline uninstall.sh must not contain %q", unwanted)
		}
	}
	// System-wide cleanup (systemd, /opt, netns) must be gated behind root.
	rootGate := strings.Index(script, `if [ "$IS_ROOT" = 1 ]; then`)
	systemd := strings.Index(script, "systemctl stop sdp-perf-agent")
	netns := strings.Index(script, "ip netns delete")
	if rootGate < 0 || systemd < 0 || netns < 0 || rootGate > systemd || rootGate > netns {
		t.Fatalf("system-level cleanup must live inside the root gate (gate=%d systemd=%d netns=%d)", rootGate, systemd, netns)
	}
}

// TestOfflineUninstallScriptRemovesUserModeInstall runs the script against a
// fake $HOME/quic-remote install, the same layout install-agent.sh --user-mode
// produces. Skipped when bash is unavailable (e.g. plain Windows checkouts).
func TestOfflineUninstallScriptRemovesUserModeInstall(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell behaviour is covered on Linux/macOS")
	}
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not available")
	}
	home := t.TempDir()
	installDir := filepath.Join(home, "quic-remote")
	if err := os.MkdirAll(filepath.Join(installDir, "remote-jobs"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"agent.yaml":         "listen: \":18080\"\n",
		"quic-remote-agent":  "binary",
		"manifest.json":      "{}",
		filepath.Join("remote-jobs", "job.log"): "running\n",
	} {
		if err := os.WriteFile(filepath.Join(installDir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	script, err := filepath.Abs(filepath.Join("..", "..", "scripts", "uninstall.sh"))
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bash, script, "--user-mode")
	cmd.Env = append(os.Environ(), "HOME="+home)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("uninstall.sh failed: %v\noutput:\n%s", err, output)
	}
	if _, statErr := os.Stat(installDir); !os.IsNotExist(statErr) {
		t.Fatalf("user-mode install dir should be gone, stat err = %v\noutput:\n%s", statErr, output)
	}
	if strings.Contains(string(output), "[错误]") {
		t.Fatalf("non-root uninstall must not error out\noutput:\n%s", output)
	}
}