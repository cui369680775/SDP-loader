package main

import (
	"testing"
	"time"
)

func TestRequestGateSpacesRequestsAtConfiguredRate(t *testing.T) {
	gate := newRequestGate(100) // 10ms interval
	start := time.Now()
	for i := 0; i < 4; i++ {
		gate.Wait()
	}
	elapsed := time.Since(start)
	if elapsed < 25*time.Millisecond {
		t.Fatalf("requests were not paced: elapsed=%s", elapsed)
	}
	stats := gate.stats()
	if stats.Waits == 0 {
		t.Fatal("expected wait statistics")
	}
}

func TestStepRateKindCoversLoginLogoutRefreshAndAccessPolicy(t *testing.T) {
	cases := map[string]string{
		"/controller/authn/login":           "login",
		"/controller/authn/logout":          "logout",
		"/controller/authn/refreshToken":    "refresh",
		"/controller/strategy/accessPolicy": "accessPolicy",
		"/controller/authn/getUserInfo":     "other",
	}
	for path, want := range cases {
		if got := stepRateKind(path); got != want {
			t.Fatalf("stepRateKind(%q)=%q want %q", path, got, want)
		}
	}
}

func TestAttachRateLimitersCopiesSteps(t *testing.T) {
	limits := newRequestRateLimitSet(Config{GlobalRPS: 50, LoginRPS: 20}, -1)
	steps := []scenarioStep{{name: "login", path: "/controller/authn/login"}}
	out := attachRateLimiters(steps, limits)
	if out[0].rateLimits != limits || out[0].rateKind != "login" {
		t.Fatalf("limiters not attached: %+v", out[0])
	}
	if steps[0].rateLimits != nil {
		t.Fatal("input step slice was mutated")
	}
}
