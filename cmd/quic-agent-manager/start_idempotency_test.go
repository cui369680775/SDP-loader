package main

import "testing"

func resetStartKeys() {
	startKeyMu.Lock()
	recentStartKeys = map[string]recentStart{}
	startKeyMu.Unlock()
}

func TestReserveStartKeyRejectsDuplicate(t *testing.T) {
	resetStartKeys()
	t.Cleanup(resetStartKeys)

	if !reserveStartKey("agt-1", "req-1") {
		t.Fatal("first reservation was rejected")
	}
	if reserveStartKey("agt-1", "req-1") {
		t.Fatal("duplicate reservation was accepted")
	}
	if !reserveStartKey("agt-1", "req-2") {
		t.Fatal("a different request id was rejected")
	}
	if !reserveStartKey("agt-2", "req-1") {
		t.Fatal("the same request id on another Agent was rejected")
	}
}

func TestCompleteStartKeyExposesResolvedJob(t *testing.T) {
	resetStartKeys()
	t.Cleanup(resetStartKeys)

	if !reserveStartKey("agt-1", "req-1") {
		t.Fatal("reservation failed")
	}
	if _, ok := resolvedStartJobID("agt-1", "req-1"); ok {
		t.Fatal("unresolved key reported a job id")
	}
	completeStartKey("agt-1", "req-1", []byte(`{"job_id":"req-abc123","status":"running"}`))

	jobID, ok := resolvedStartJobID("agt-1", "req-1")
	if !ok || jobID != "req-abc123" {
		t.Fatalf("resolvedStartJobID = %q, %v; want req-abc123, true", jobID, ok)
	}
	// A resolved key still blocks a second concurrent dispatch.
	if reserveStartKey("agt-1", "req-1") {
		t.Fatal("a resolved start accepted a second dispatch")
	}
}

func TestCompleteStartKeyIgnoresNonStartResponse(t *testing.T) {
	resetStartKeys()
	t.Cleanup(resetStartKeys)

	reserveStartKey("agt-1", "req-1")
	completeStartKey("agt-1", "req-1", []byte(`not json`))
	completeStartKey("agt-1", "req-1", []byte(`{"status":"running"}`))
	if _, ok := resolvedStartJobID("agt-1", "req-1"); ok {
		t.Fatal("a response without job_id was treated as resolved")
	}
}

func TestReleaseStartKeyAllowsRetryAfterDispatchFailure(t *testing.T) {
	resetStartKeys()
	t.Cleanup(resetStartKeys)

	reserveStartKey("agt-1", "req-1")
	releaseStartKey("agt-1", "req-1")
	if !reserveStartKey("agt-1", "req-1") {
		t.Fatal("a released key still blocked a retry")
	}
	completeStartKey("agt-1", "req-1", []byte(`{"job_id":"job-1"}`))
	releaseStartKey("agt-1", "req-1")
	if _, ok := resolvedStartJobID("agt-1", "req-1"); !ok {
		t.Fatal("release dropped an already resolved start")
	}
}

func TestIsJobStartRequestOnlyMatchesStartPosts(t *testing.T) {
	cases := []struct {
		method string
		path   string
		want   bool
	}{
		{"POST", "/api/run/start", true},
		{"post", "/api/business/start", true},
		{"POST", "/api/run/abc/status", false},
		{"POST", "/api/run/abc/stop", false},
		{"GET", "/api/run/start", false},
	}
	for _, tc := range cases {
		if got := isJobStartRequest(tc.method, tc.path); got != tc.want {
			t.Fatalf("isJobStartRequest(%q, %q) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}
