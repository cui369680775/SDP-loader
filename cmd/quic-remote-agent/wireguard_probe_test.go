package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWireGuardProbe(t *testing.T) {
	for _, test := range []struct {
		name          string
		missing       string
		failStage     string
		loadModule    bool
		moduleFails   bool
		wantAvailable bool
		wantLoad      bool
		wantError     string
		wantCleanup   bool
	}{
		{name: "real creation succeeds", wantAvailable: true, wantCleanup: true},
		{name: "missing tools", missing: "wg", wantError: "wg command unavailable"},
		{name: "namespace permission denied", failStage: "namespace", wantError: "CAP_SYS_ADMIN"},
		{name: "installed tools but missing kernel support", failStage: "device", wantError: "Unknown device type", wantCleanup: true},
		{name: "load available kernel module", failStage: "device", loadModule: true, wantLoad: true, wantAvailable: true, wantCleanup: true},
		{name: "missing matching kernel module", failStage: "device", loadModule: true, moduleFails: true, wantLoad: true, wantError: "Module wireguard not found", wantCleanup: true},
		{name: "do not modprobe on permission failure", failStage: "permission", loadModule: true, wantError: "Operation not permitted", wantCleanup: true},
		{name: "wg cannot query device", failStage: "wg", wantError: "userspace probe failed", wantCleanup: true},
		{name: "cleanup failure is not healthy", failStage: "cleanup", wantError: "probe cleanup failed", wantCleanup: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			var namespace string
			var cleaned, loaded bool
			creates := 0
			runner := wireGuardProbeRunner{
				goos: "linux",
				lookPath: func(bin string) (string, error) {
					if bin == test.missing {
						return "", errors.New("not found")
					}
					return "/usr/bin/" + bin, nil
				},
				run: func(bin string, args ...string) error {
					if strings.HasSuffix(bin, "/modprobe") {
						if len(args) != 1 || args[0] != "wireguard" {
							t.Fatalf("unexpected module args: %v", args)
						}
						loaded = true
						if test.moduleFails {
							return errors.New("Module wireguard not found in directory /lib/modules/test-kernel")
						}
						return nil
					}
					if args[0] == "netns" && args[1] == "add" {
						namespace = args[2]
						if !strings.HasPrefix(namespace, "sdp-wg-check-") {
							t.Fatalf("unsafe namespace: %s", namespace)
						}
						if test.failStage == "namespace" {
							return errors.New("Operation not permitted")
						}
					}
			if len(args) >= 6 && args[0] == "netns" && args[1] == "exec" && args[2] == namespace && args[4] == "link" && args[5] == "add" {
				creates++
				if args[2] != namespace {
					t.Fatal("device created outside owned namespace")
				}
						if test.failStage == "permission" {
							return errors.New("Operation not permitted")
						}
						if test.failStage == "device" && !loaded {
							return errors.New("Error: Unknown device type.")
						}
					}
			if len(args) >= 5 && args[0] == "netns" && args[1] == "exec" && args[3] == "/usr/bin/wg" && args[4] == "show" && test.failStage == "wg" {
						return errors.New("cannot query interface")
					}
					if args[0] == "netns" && args[1] == "delete" {
						if args[2] != namespace {
							t.Fatal("deleted an unowned namespace")
						}
						cleaned = true
						if test.failStage == "cleanup" {
							return errors.New("cleanup denied")
						}
					}
					return nil
				},
			}
			result := runner.check(test.loadModule)
			if result.Available != test.wantAvailable || result.ModuleLoadAttempted != test.wantLoad || cleaned != test.wantCleanup || !strings.Contains(result.Error, test.wantError) {
				t.Fatalf("result=%+v cleaned=%v", result, cleaned)
			}
			if test.wantLoad && !test.moduleFails && (creates != 2 || !result.ModuleLoadSucceeded) {
				t.Fatalf("did not retry after module load: creates=%d result=%+v", creates, result)
			}
		})
	}
}

func TestWireGuardCapabilityCache(t *testing.T) {
	for _, available := range []bool{true, false} {
		cached := wireGuardProbeResult{Available: available, CheckedAt: time.Now(), Error: "cached diagnostic"}
		server := &Server{wireGuardProbe: cached}
		if got := server.wireGuardCapability(false, false); got != cached {
			t.Fatalf("cache ignored: %+v", got)
		}
	}
}

func TestWireGuardPreflightRequiresTokenAndValidRequest(t *testing.T) {
	server := &Server{authToken: "test-token"}
	mux := buildAgentMux(server)
	for _, test := range []struct {
		method string
		body   string
		token  string
		status int
	}{
		{"POST", `{}`, "", http.StatusUnauthorized},
		{"GET", `{}`, "test-token", http.StatusMethodNotAllowed},
		{"POST", `invalid`, "test-token", http.StatusBadRequest},
	} {
		req := httptest.NewRequest(test.method, "/api/wireguard/preflight", strings.NewReader(test.body))
		req.Header.Set("X-Agent-Token", test.token)
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, req)
		if response.Code != test.status {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
	}
}

func TestHealthReportsKernelProbeFailure(t *testing.T) {
	server := &Server{wireGuardProbe: wireGuardProbeResult{CheckedAt: time.Now(), Error: "Unknown device type"}}
	response := httptest.NewRecorder()
	server.handleHealth(response, httptest.NewRequest("GET", "/health", nil))
	var health struct {
		NamespaceMode    bool `json:"namespace_mode"`
		CapabilityStatus map[string]struct {
			Available bool   `json:"available"`
			Error     string `json:"error"`
		} `json:"capability_status"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	capability := health.CapabilityStatus["wireguard_namespace"]
	if health.NamespaceMode || capability.Available || capability.Error != "Unknown device type" {
		t.Fatalf("health=%+v", health)
	}
}
