package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"quic-loader/internal/jobrunner"
)

func withWireGuardProbeStub(t *testing.T, kernelAvailable bool) {
	t.Helper()
	previous := cachedWireGuardKernelProbe
	previousGoBin := wireGuardGoBin
	cachedWireGuardKernelProbe = func() bool { return kernelAvailable }
	t.Cleanup(func() {
		cachedWireGuardKernelProbe = previous
		wireGuardGoBin = previousGoBin
	})
}

func TestNormalizeWireGuardMode(t *testing.T) {
	for input, want := range map[string]string{
		"":             "auto",
		"auto":         "auto",
		"AUTO":         "auto",
		"  auto  ":     "auto",
		"kernel":       "kernel",
		" Kernel ":     "kernel",
		"userspace":    "userspace",
		"user":         "userspace",
		"wireguard-go": "userspace",
		"UserSpace":    "userspace",
		"nonsense":     "auto",
	} {
		if got := normalizeWireGuardMode(input); got != want {
			t.Fatalf("normalizeWireGuardMode(%q)=%q, want %q", input, got, want)
		}
	}
}

func TestResolveWireGuardModeAutoPrefersKernelWhenAvailable(t *testing.T) {
	withWireGuardProbeStub(t, true)
	wireGuardGoBin = ""
	mode, note := resolveWireGuardMode("auto")
	if mode != "kernel" {
		t.Fatalf("expected kernel, got %q (note=%q)", mode, note)
	}
	if note != "" {
		t.Fatalf("unexpected fallback note: %q", note)
	}
}

func TestResolveWireGuardModeAutoFallsBackToUserspace(t *testing.T) {
	withWireGuardProbeStub(t, false)
	wireGuardGoBin = "/opt/sdp-agent/wireguard-go"
	mode, note := resolveWireGuardMode("")
	if mode != "userspace" {
		t.Fatalf("expected userspace fallback, got %q (note=%q)", mode, note)
	}
	if !strings.Contains(note, "wireguard-go") {
		t.Fatalf("fallback note should mention wireguard-go, got %q", note)
	}
}

// Without wireguard-go there is no automatic path left; the error must name
// both missing prerequisites instead of silently attempting the kernel again.
func TestResolveWireGuardModeAutoFailsWithoutKernelOrWireGuardGo(t *testing.T) {
	withWireGuardProbeStub(t, false)
	wireGuardGoBin = ""
	mode, note := resolveWireGuardMode("auto")
	if mode != "" {
		t.Fatalf("expected no usable mode, got %q", mode)
	}
	for _, want := range []string{"kernel", "wireguard_go", "wireguard-go"} {
		if !strings.Contains(note, want) {
			t.Fatalf("note %q should mention %q", note, want)
		}
	}
}

func TestAnnotateWireGuardResolvedModeAcceptsUserspaceFallback(t *testing.T) {
	previousProbe := cachedWireGuardKernelProbe
	previousGoBin := wireGuardGoBin
	t.Cleanup(func() {
		cachedWireGuardKernelProbe = previousProbe
		wireGuardGoBin = previousGoBin
	})
	cachedWireGuardKernelProbe = func() bool { return false }
	wireGuardGoBin = "/opt/quic-agent/wireguard-go"
	result := wireGuardProbeResult{Error: "kernel device unavailable"}
	annotateWireGuardResolvedMode(&result)
	if !result.Available || result.KernelAvailable || !result.UserspaceAvailable {
		t.Fatalf("userspace fallback should be advertised as usable: %+v", result)
	}
	if result.ResolvedMode != "userspace" {
		t.Fatalf("resolved mode = %q, want userspace", result.ResolvedMode)
	}
}

// An explicit request must never be second-guessed: pinning kernel on a host
// without kernel support has to fail loudly instead of silently degrading.
func TestResolveWireGuardModeExplicitRequestIsHonoured(t *testing.T) {
	withWireGuardProbeStub(t, false)
	wireGuardGoBin = "/opt/sdp-agent/wireguard-go"
	if mode, note := resolveWireGuardMode("kernel"); mode != "kernel" || note != "" {
		t.Fatalf("explicit kernel changed: mode=%q note=%q", mode, note)
	}
	if mode, note := resolveWireGuardMode("userspace"); mode != "userspace" || note != "" {
		t.Fatalf("explicit userspace changed: mode=%q note=%q", mode, note)
	}
}

func TestCreateWireGuardClientInstanceFailsFastWhenNoBackendExists(t *testing.T) {
	withWireGuardProbeStub(t, false)
	wireGuardGoBin = ""

	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()
	var executed []string
	jobrunner.CommandOutputWithTimeoutFn = func(_ time.Duration, name string, args ...string) (string, error) {
		executed = append(executed, name+" "+strings.Join(args, " "))
		return "", nil
	}

	dir := t.TempDir()
	confPath := filepath.Join(dir, "wg0.conf")
	if err := os.WriteFile(confPath, []byte("[Interface]\nPrivateKey = testkey\n"), 0600); err != nil {
		t.Fatal(err)
	}
	job := &jobrunner.Job{ID: "test-job", OutputDir: dir}
	inst := WireGuardClientInstance{
		Index:          7,
		Namespace:      "sdp-test-ns",
		Interface:      "wg-test",
		Endpoint:       "192.168.91.243:60002",
		PrivateKeyFile: confPath,
	}

	err := createWireGuardClientInstance(job, &inst, false)
	if err == nil {
		t.Fatal("expected an error when neither kernel nor wireguard-go can work")
	}
	if !strings.Contains(err.Error(), "wireguard-go") {
		t.Fatalf("error should explain the missing fallback: %v", err)
	}
	// The netns is created before the backend is chosen, so the failure must
	// not leave it behind.
	for _, cmd := range executed {
		if strings.Contains(cmd, "netns delete") {
			t.Fatalf("cleanup should roll back the namespace, commands=%v", executed)
		}
	}
}
