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
		"stop_processes_under_dir",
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

func TestOfflineUninstallScriptCoversManagerAndAgentModes(t *testing.T) {
	script := readOfflineUninstallScript(t)
	for _, want := range []string{
		"--manager",
		"--agent",
		"--all",
		`MANAGER_APP_NAME="sdp-perf-manager"`,
		`MANAGER_INSTALL_DIR="/opt/sdp-perf"`,
		`MANAGER_CONFIG_FILE="/opt/sdp-perf/config/manager.env"`,
		`MANAGER_LEGACY_CONFIG_FILE="/etc/sdp-perf-manager.env"`,
		`MANAGER_SERVICE_UNIT="/etc/systemd/system/sdp-perf-manager.service"`,
		"remove_manager_firewall_rule",
		"--keep-data",
		"uninstall_manager",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("offline uninstall.sh missing %q", want)
		}
	}
}

func TestManagerInstallerKeepsRuntimeConfigUnderInstallDir(t *testing.T) {
	path := filepath.Join("..", "..", "scripts", "install-manager.sh")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	script := string(data)
	for _, want := range []string{
		`CONFIG_DIR="$INSTALL_DIR/config"`,
		`ENV_FILE="$CONFIG_DIR/manager.env"`,
		`LEGACY_ENV_FILE="/etc/${APP_NAME}.env"`,
		"EnvironmentFile=$ENV_FILE",
		`rm -f "$LEGACY_ENV_FILE"`,
		`chmod 0755 "$INSTALL_DIR/$executable"`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("install-manager.sh missing runtime layout marker %q", want)
		}
	}
	stopIndex := strings.Index(script, `systemctl stop "$APP_NAME"`)
	copyIndex := strings.Index(script, `cp -a "$item" "$INSTALL_DIR/"`)
	if stopIndex < 0 || copyIndex < 0 || stopIndex > copyIndex {
		t.Fatalf("install-manager.sh must stop the running service before copying binaries (stop=%d copy=%d)", stopIndex, copyIndex)
	}
}

func TestOnlineInstallerDoesNotPrintAgentToken(t *testing.T) {
	path := filepath.Join("..", "..", "scripts", "install.sh")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	script := string(data)
	if strings.Contains(script, `echo ">> 接入凭证: $TOKEN"`) {
		t.Fatal("install.sh must not print the Agent token to stdout")
	}
	if !strings.Contains(script, `echo ">> 接入凭证: 已配置（值不输出）"`) {
		t.Fatal("install.sh must explicitly report that the Agent credential is configured")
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
		"agent.yaml":                            "listen: \":18080\"\n",
		"quic-remote-agent":                     "binary",
		"manifest.json":                         "{}",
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

// Kernel tuning is persisted to /etc/sysctl.d and applied at the next boot, so
// it outlives an uninstall. A host left with fs.nr_open pinned to 2097152 and
// systemd DefaultLimitNOFILE above it fails to start udevd on reboot, which
// takes /boot and /home down with it (SDP node 192.168.91.202, 2026-10-25).
// The uninstall script therefore has to remove its own two files, while leaving
// any similarly-named configuration written by the software under test intact.
func TestOfflineUninstallScriptRevertsKernelTuning(t *testing.T) {
	script := readOfflineUninstallScript(t)
	for _, want := range []string{
		"remove_kernel_tuning",
		"--keep-tuning",
		`/etc/sysctl.d/zz-sdp-perf-agent.conf`,
		`/etc/sysctl.d/99-sdp-perf-agent.conf`,
		`/etc/security/limits.d/99-sdp-agent.conf`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("offline uninstall.sh missing %q", want)
		}
	}

	// The tuning rollback is system-wide and must sit inside the root gate.
	rootGate := strings.Index(script, `if [ "$IS_ROOT" = 1 ]; then`)
	revert := strings.Index(script, "\n  remove_kernel_tuning\n")
	if rootGate < 0 || revert < 0 || revert < rootGate {
		t.Fatalf("kernel tuning rollback must run inside the root gate (gate=%d revert=%d)", rootGate, revert)
	}

	// The same knobs may be owned by the product under test. Only a file that
	// carries our marker may be deleted, and no "restore old value" guessing.
	if !strings.Contains(script, "SDP Performance") {
		t.Fatal("sysctl removal must verify the SDP marker before deleting")
	}
	// Only executable lines matter; the rationale above them may name paths.
	var code []string
	for _, line := range strings.Split(script, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		code = append(code, trimmed)
	}
	executable := strings.Join(code, "\n")
	for _, forbidden := range []string{
		"/usr/lib/sysctl.d",
		"/etc/sysctl.conf",
	} {
		if strings.Contains(executable, forbidden) {
			t.Fatalf("uninstall must never touch %q", forbidden)
		}
	}
}

// persistableSysctl is the online-deploy counterpart of the same fix: the
// generated sysctl file must never lower a limit below what the kernel already
// has, because it is applied at boot with nothing able to correct it.
func TestSystemTuneUsesMaxOfCurrentAndTarget(t *testing.T) {
	path := filepath.Join("..", "..", "cmd", "quic-remote-agent", "system_tune_linux.go")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	src := string(data)
	if !strings.Contains(src, "persistableSysctl") {
		t.Fatal("system_tune_linux.go must persist max(current, target), not a fixed floor")
	}
	// A bare literal assignment of fs.nr_open in the generated body would be the
	// regression that broke node 202.
	if strings.Contains(src, `"fs.nr_open = 2097152\n"`) {
		t.Fatal("system_tune_linux.go still hardcodes fs.nr_open = 2097152")
	}
}

// The offline installer writes the same file. It must compute the value rather
// than emit a fixed literal.
func TestInstallScriptComputesSysctlCeilings(t *testing.T) {
	path := filepath.Join("..", "..", "scripts", "install-agent.sh")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	src := string(data)
	if !strings.Contains(src, "max_sysctl()") {
		t.Fatal("install-agent.sh must define max_sysctl to avoid lowering kernel limits")
	}
	if !strings.Contains(src, "fs.nr_open = $(max_sysctl fs/nr_open 2097152)") {
		t.Fatal("install-agent.sh must persist max(current, target) for fs.nr_open")
	}
	if strings.Contains(src, "fs.nr_open = 2097152\n") {
		t.Fatal("install-agent.sh still hardcodes fs.nr_open = 2097152")
	}
	// systemd-sysctl sorts merged sysctl.d basenames, and the Kylin V10 vendor
	// file is "kylin.conf", which sorts after "99-". A 99- prefixed file is
	// therefore applied first and its socket tuning is silently overwritten at
	// boot. The prefix has to sort last.
	if !strings.Contains(src, `sysctl_conf="/etc/sysctl.d/zz-sdp-perf-agent.conf"`) {
		t.Fatal("install-agent.sh must write zz-sdp-perf-agent.conf so it applies after vendor kylin.conf")
	}
}

// The persisted filename is load-bearing: a "99-" prefix loses to the Kylin
// vendor file and the tuning is silently reverted on the next boot, so the Agent
// has to use the same late-sorting name as the installer.
func TestSystemTunePersistsUnderLateSortingName(t *testing.T) {
	path := filepath.Join("..", "..", "cmd", "quic-remote-agent", "system_tune_linux.go")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	src := string(data)
	if !strings.Contains(src, `"/etc/sysctl.d/zz-sdp-perf-agent.conf"`) {
		t.Fatal("system_tune_linux.go must persist zz-sdp-perf-agent.conf, not the 99- name that vendor kylin.conf overrides")
	}
	if strings.Contains(src, `sysctlConf := "/etc/sysctl.d/99-sdp-perf-agent.conf"`) {
		t.Fatal("system_tune_linux.go still writes the 99- name that loses to kylin.conf")
	}
}
