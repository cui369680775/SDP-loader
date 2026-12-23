package main

import (
	"strings"
	"testing"
)

func argValue(args []string, name string) (string, bool) {
	for i := 0; i < len(args); i++ {
		if args[i] == name && i+1 < len(args) {
			return args[i+1], true
		}
		if strings.HasPrefix(args[i], name+"=") {
			return strings.TrimPrefix(args[i], name+"="), true
		}
	}
	return "", false
}

func TestBuildLoaderRunArgsKeepsLegacyDefaultsWhenAdvancedUnset(t *testing.T) {
	req := validStartRequest()
	if err := validateStart(&req); err != nil {
		t.Fatal(err)
	}
	if req.IdentityCloneLimit != 1 {
		t.Fatalf("IdentityCloneLimit default = %d, want 1", req.IdentityCloneLimit)
	}
	args := buildLoaderRunArgs(req, "users.csv", "", "out", 5)
	joined := strings.Join(args, " ")
	for _, flag := range []string{
		"-global-rps", "-login-rps", "-logout-rps", "-refresh-rps",
		"-transient-retry-attempts", "-transient-retry-backoff",
		"-client-guard-max-heap-mb", "-client-guard-max-goroutines",
		"-identity-clone-limit", "-per-worker-transport",
	} {
		if strings.Contains(joined, flag) {
			t.Fatalf("default request must not pass %s: %v", flag, args)
		}
	}
}

func TestBuildLoaderRunArgsPassesAdvancedKnobs(t *testing.T) {
	req := validStartRequest()
	req.GlobalRPS = 200
	req.LoginRPS = 20
	req.LogoutRPS = 10
	req.RefreshRPS = 15
	req.TransientRetryAttempts = 2
	req.TransientRetryBackoff = "150ms"
	req.ClientGuardMaxHeapMB = 2048
	req.ClientGuardMaxGoroutines = 50000
	req.IdentityCloneLimit = 4
	req.PerWorkerTransport = true
	if err := validateStart(&req); err != nil {
		t.Fatal(err)
	}
	args := buildLoaderRunArgs(req, "users.csv", "scenario.json", "out", 5)
	for flag, want := range map[string]string{
		"-global-rps":                  "200",
		"-login-rps":                   "20",
		"-logout-rps":                  "10",
		"-refresh-rps":                 "15",
		"-transient-retry-attempts":    "2",
		"-transient-retry-backoff":     "150ms",
		"-client-guard-max-heap-mb":    "2048",
		"-client-guard-max-goroutines": "50000",
		"-identity-clone-limit":        "4",
	} {
		got, ok := argValue(args, flag)
		if !ok || got != want {
			t.Fatalf("%s = %q (present=%v), want %q; args=%v", flag, got, ok, want, args)
		}
	}
	if got, ok := argValue(args, "-per-worker-transport"); !ok || got != "true" {
		t.Fatalf("-per-worker-transport = %q (present=%v), want true; args=%v", got, ok, args)
	}
}

func TestValidateStartRejectsNegativeAdvancedKnobs(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*StartRequest)
		want   string
	}{
		{"global_rps", func(r *StartRequest) { r.GlobalRPS = -1 }, "global_rps"},
		{"login_rps", func(r *StartRequest) { r.LoginRPS = -1 }, "login_rps"},
		{"logout_rps", func(r *StartRequest) { r.LogoutRPS = -1 }, "logout_rps"},
		{"refresh_rps", func(r *StartRequest) { r.RefreshRPS = -1 }, "refresh_rps"},
		{"transient_retry_attempts", func(r *StartRequest) { r.TransientRetryAttempts = -1 }, "transient_retry_attempts"},
		{"transient_retry_backoff", func(r *StartRequest) { r.TransientRetryBackoff = "soon" }, "transient_retry_backoff"},
		{"client_guard_max_heap_mb", func(r *StartRequest) { r.ClientGuardMaxHeapMB = -1 }, "client_guard_max_heap_mb"},
		{"client_guard_max_goroutines", func(r *StartRequest) { r.ClientGuardMaxGoroutines = -1 }, "client_guard_max_goroutines"},
		{"identity_clone_limit", func(r *StartRequest) { r.IdentityCloneLimit = -1 }, "identity_clone_limit"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := validStartRequest()
			tc.mutate(&req)
			err := validateStart(&req)
			if err == nil {
				t.Fatalf("expected %s to be rejected", tc.name)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want mention of %s", err, tc.want)
			}
		})
	}
}
