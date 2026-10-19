package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

type wireGuardProbeResult struct {
	Available           bool      `json:"available"`
	CheckedAt           time.Time `json:"checked_at"`
	IPPath              string    `json:"ip_path,omitempty"`
	WGPath              string    `json:"wg_path,omitempty"`
	Error               string    `json:"error,omitempty"`
	ModuleLoadAttempted bool      `json:"module_load_attempted"`
	ModuleLoadSucceeded bool      `json:"module_load_succeeded"`
	ModuleLoadError     string    `json:"module_load_error,omitempty"`
	InstallAttempted    bool      `json:"install_attempted,omitempty"`
	InstallSucceeded    bool      `json:"install_succeeded,omitempty"`
	InstallError        string    `json:"install_error,omitempty"`
	CleanupError        string    `json:"cleanup_error,omitempty"`
	KernelAvailable     bool      `json:"kernel_available"`
	UserspaceAvailable  bool      `json:"userspace_available"`
	UserspacePath       string    `json:"userspace_path,omitempty"`
	ResolvedMode        string    `json:"resolved_mode,omitempty"`
	ResolvedModeReason  string    `json:"resolved_mode_reason,omitempty"`
}

type wireGuardProbeRunner struct {
	goos     string
	lookPath func(string) (string, error)
	run      func(string, ...string) error
}

func probeWireGuard(loadModule bool) wireGuardProbeResult {
	return (wireGuardProbeRunner{runtime.GOOS, exec.LookPath, runWireGuardProbeCommand}).check(loadModule)
}

func runWireGuardProbeCommand(bin string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, args...).CombinedOutput()
	if ctx.Err() != nil {
		return fmt.Errorf("%s %s: %w", bin, strings.Join(args, " "), ctx.Err())
	}
	if err != nil {
		return fmt.Errorf("%s %s: %w: %s", bin, strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (runner wireGuardProbeRunner) check(loadModule bool) (result wireGuardProbeResult) {
	result.CheckedAt = time.Now()
	if runner.goos != "linux" {
		result.Error = "WireGuard namespace clients require Linux"
		return
	}
	var err error
	if result.IPPath, err = runner.lookPath("ip"); err != nil {
		result.Error = "ip command unavailable: " + err.Error()
		return
	}
	if result.WGPath, err = runner.lookPath("wg"); err != nil {
		result.Error = "wg command unavailable: " + err.Error()
		return
	}
	var nonce [6]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		result.Error = "create probe name: " + err.Error()
		return
	}
	namespace := "sdp-wg-check-" + hex.EncodeToString(nonce[:])
	if err = runner.run(result.IPPath, "netns", "add", namespace); err != nil {
		result.Error = "network namespace probe failed (requires root/CAP_SYS_ADMIN): " + err.Error()
		return
	}
	defer func() {
		if cleanupErr := runner.run(result.IPPath, "netns", "delete", namespace); cleanupErr != nil {
			result.Available = false
			result.CleanupError = cleanupErr.Error()
			result.Error = strings.TrimSpace(result.Error + " probe cleanup failed: " + cleanupErr.Error())
		}
	}()
	create := func() error {
		return runner.run(result.IPPath, "netns", "exec", namespace, result.IPPath, "link", "add", "wg-check0", "type", "wireguard")
	}
	err = create()
	if err != nil && loadModule && wireGuardDeviceTypeUnavailable(err) {
		result.ModuleLoadAttempted = true
		modprobe, loadErr := runner.lookPath("modprobe")
		if loadErr == nil {
			loadErr = runner.run(modprobe, "wireguard")
		}
		if loadErr != nil {
			result.ModuleLoadError = loadErr.Error()
		} else {
			result.ModuleLoadSucceeded = true
			err = create()
		}
	}
	if err != nil {
		result.Error = "WireGuard device probe failed (kernel support and CAP_NET_ADMIN required): " + err.Error()
		if result.ModuleLoadError != "" {
			result.Error += "; modprobe wireguard failed: " + result.ModuleLoadError + "; install a WireGuard module matching the running kernel"
		}
		return
	}
	if err = runner.run(result.IPPath, "netns", "exec", namespace, result.WGPath, "show", "wg-check0"); err != nil {
		result.Error = "WireGuard userspace probe failed: " + err.Error()
		return
	}
	result.Available = true
	return
}

func wireGuardDeviceTypeUnavailable(err error) bool {
	text := strings.ToLower(err.Error())
	return strings.Contains(text, "unknown device type") || strings.Contains(text, "operation not supported") || strings.Contains(text, "not supported")
}

func (s *Server) wireGuardCapability(force, loadModule bool) wireGuardProbeResult {
	s.wireGuardProbeMu.Lock()
	defer s.wireGuardProbeMu.Unlock()
	ttl := 30 * time.Second
	if s.wireGuardProbe.Available {
		ttl = 5 * time.Minute
	}
	needsModuleAttempt := loadModule && !s.wireGuardProbe.Available && !s.wireGuardProbe.ModuleLoadAttempted
	if !force && !needsModuleAttempt && !s.wireGuardProbe.CheckedAt.IsZero() && time.Since(s.wireGuardProbe.CheckedAt) < ttl {
		return s.wireGuardProbe
	}
	s.wireGuardProbe = probeWireGuard(loadModule)
	return s.wireGuardProbe
}

// cachedWireGuardKernelProbe lets the client builder reuse the Server-side
// probe cache instead of re-probing for every instance in a 1000-client pool.
// It is installed by newServer wiring; when nil the probe runs on demand.
var cachedWireGuardKernelProbe func() bool

func installWireGuardKernelModule() (bool, string) {
	if runtime.GOOS != "linux" {
		return false, "WireGuard kernel modules require Linux"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	commands := []string{
		"echo KERNEL=$(uname -r); ls -ld /lib/modules/$(uname -r)/build /lib/modules/$(uname -r)/source /usr/src/kernels/* 2>&1 || true; ls -l /dev/net/tun 2>&1 || true; command -v dkms || true",
		"if command -v dnf >/dev/null 2>&1; then dnf list available '*wireguard*' 2>&1 || true; elif command -v yum >/dev/null 2>&1; then yum list available '*wireguard*' 2>&1 || true; fi",
		"if command -v dnf >/dev/null 2>&1; then dnf install -y kernel-modules-extra-$(uname -r) kmod-wireguard wireguard-kmod wireguard; elif command -v yum >/dev/null 2>&1; then yum install -y kernel-modules-extra-$(uname -r) kmod-wireguard wireguard-kmod wireguard; elif command -v apt-get >/dev/null 2>&1; then apt-get update || true; apt-get install -y linux-modules-extra-$(uname -r) linux-headers-$(uname -r) wireguard-dkms; else exit 127; fi",
		"depmod -a $(uname -r) 2>/dev/null || true; modprobe wireguard",
	}
	for _, command := range commands {
		out, err := exec.CommandContext(ctx, "sh", "-c", command).CombinedOutput()
		if err != nil {
			return false, strings.TrimSpace(string(out) + ": " + err.Error())
		}
	}
	return true, ""
}

func (s *Server) handleWireGuardPreflight(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		LoadModule bool `json:"load_module"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	result := s.wireGuardCapability(true, req.LoadModule)
	if req.LoadModule && !result.Available && result.ModuleLoadAttempted && !result.ModuleLoadSucceeded {
		result.InstallAttempted = true
		if ok, errText := installWireGuardKernelModule(); ok {
			result.InstallSucceeded = true
			result = s.wireGuardCapability(true, true)
			result.InstallAttempted = true
			result.InstallSucceeded = true
		} else {
			result.InstallError = errText
		}
	}
	annotateWireGuardResolvedMode(&result)
	writeJSON(w, http.StatusOK, result)
}

// annotateWireGuardResolvedMode records which implementation the Agent will
// actually use for wireguard_mode=auto, so the GUI can explain a fallback
// instead of showing a bare "kernel support required" error.
func annotateWireGuardResolvedMode(result *wireGuardProbeResult) {
	if result == nil {
		return
	}
	kernelAvailable := result.Available
	result.KernelAvailable = kernelAvailable
	result.UserspacePath = strings.TrimSpace(wireGuardGoBin)
	result.UserspaceAvailable = result.UserspacePath != ""
	mode, reason := resolveWireGuardMode("auto")
	result.ResolvedMode = mode
	result.ResolvedModeReason = reason
	// The preflight contract is whether the Agent can create a WireGuard
	// namespace client, not whether the running kernel exposes a WireGuard
	// device type. auto mode deliberately falls back to wireguard-go.
	if !kernelAvailable && result.UserspaceAvailable && mode == "userspace" {
		result.Available = true
	}
}
