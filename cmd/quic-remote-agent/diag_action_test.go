package main

import (
	"strings"
	"testing"
)

func TestNormalizeDiagActionRejectsUnknownAction(t *testing.T) {
	req := diagActionRequest{Action: "rm_rf", Reason: "x"}
	if err := normalizeDiagAction(&req); err == nil {
		t.Fatal("unknown action must be rejected")
	}
}

func TestNormalizeDiagActionRequiresReasonForWrites(t *testing.T) {
	for _, action := range []string{"service_restart", "service_stop", "compose_up", "etcd_compact", "etcd_defrag", "etcd_disarm"} {
		req := diagActionRequest{Action: action, Target: "xd-sdp-admin"}
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("%s must require reason", action)
		}
	}
}

func TestNormalizeDiagActionAllowsReadWithoutReason(t *testing.T) {
	for _, action := range []string{"service_status", "service_logs", "etcd_status"} {
		req := diagActionRequest{Action: action, Target: "xd-sdp-admin"}
		if err := normalizeDiagAction(&req); err != nil {
			t.Fatalf("%s read action rejected: %v", action, err)
		}
	}
}

func TestNormalizeDiagActionTargetRejectsShellMetacharacters(t *testing.T) {
	bad := []string{
		"xd-sdp-admin; rm -rf /",
		"$(id)",
		"`id`",
		"a b",
		"--force",
		"../../etc/passwd",
		"a|b",
		"a&&b",
	}
	for _, target := range bad {
		req := diagActionRequest{Action: "service_restart", Target: target, Reason: "x"}
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("target %q must be rejected", target)
		}
	}
}

func TestNormalizeDiagActionAcceptsLegalTargets(t *testing.T) {
	for _, target := range []string{"xd-sdp-admin", "xd-sdp-identity_1", "etcd1", "a.b-c"} {
		req := diagActionRequest{Action: "service_status", Target: target}
		if err := normalizeDiagAction(&req); err != nil {
			t.Fatalf("target %q rejected: %v", target, err)
		}
	}
}

func TestNormalizeDiagActionPortProbeDefaultsHost(t *testing.T) {
	req := diagActionRequest{Action: "port_probe", Port: 60040}
	if err := normalizeDiagAction(&req); err != nil {
		t.Fatal(err)
	}
	if req.Host != "127.0.0.1" {
		t.Fatalf("host = %q, want 127.0.0.1", req.Host)
	}
}

func TestNormalizeDiagActionPortProbeRequiresPort(t *testing.T) {
	req := diagActionRequest{Action: "port_probe"}
	if err := normalizeDiagAction(&req); err == nil {
		t.Fatal("port_probe without port must be rejected")
	}
}

func TestNormalizeDiagActionClampsTailAndWait(t *testing.T) {
	req := diagActionRequest{Action: "service_logs", Target: "xd-sdp-admin", Tail: 999999, WaitSec: 999999}
	if err := normalizeDiagAction(&req); err != nil {
		t.Fatal(err)
	}
	if req.Tail != diagActionMaxTail {
		t.Fatalf("tail = %d, want %d", req.Tail, diagActionMaxTail)
	}
	if req.WaitSec != diagActionMaxWaitSec {
		t.Fatalf("wait = %d, want %d", req.WaitSec, diagActionMaxWaitSec)
	}
}

func TestEtcdArgsNeverUsesShell(t *testing.T) {
	argv := dockerEtcd("etcd1", "alarm", "disarm")
	if argv[0] != "docker" || argv[1] != "exec" {
		t.Fatalf("unexpected argv: %v", argv)
	}
	if strings.Contains(strings.Join(argv, " "), "sh -c") {
		t.Fatalf("etcd action must not use a shell: %v", argv)
	}
	for _, item := range argv {
		if item == "sh" || item == "-c" {
			t.Fatalf("etcd action must not use a shell: %v", argv)
		}
	}
}

func TestBuildDiagActionStepsPortProbeHasNoSubprocess(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "port_probe", Host: "127.0.0.1", Port: 60040})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 0 {
		t.Fatalf("port_probe must not spawn a process, got %v", steps)
	}
}

func TestBuildDiagActionStepsContainerList(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "container_list"})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 {
		t.Fatalf("container_list must be a single docker ps step, got %v", steps)
	}
	argv := strings.Join(steps[0].argv, " ")
	if !strings.HasPrefix(argv, "docker ps -a ") {
		t.Fatalf("container_list must use docker ps -a, got %q", argv)
	}
	for _, item := range steps[0].argv {
		if item == "sh" || item == "-c" {
			t.Fatalf("container_list must not use a shell: %v", steps[0].argv)
		}
	}
}

func TestNormalizeDiagActionContainerListNeedsNoTarget(t *testing.T) {
	req := diagActionRequest{Action: "container_list"}
	if err := normalizeDiagAction(&req); err != nil {
		t.Fatalf("container_list read action rejected: %v", err)
	}
}

func TestNormalizeDiagActionHTTPProbeDefaultsAndRejectsRemote(t *testing.T) {
	req := diagActionRequest{Action: "http_probe", Target: "zts-sdp-ace", Port: 60041, Path: "/decision/v1/govern/gatewayInfo"}
	if err := normalizeDiagAction(&req); err != nil {
		t.Fatal(err)
	}
	if req.Host != "127.0.0.1" || req.Method != "GET" {
		t.Fatalf("host=%q method=%q, want loopback GET", req.Host, req.Method)
	}
	for _, host := range []string{"10.19.174.103", "169.254.169.254", "localhost;id"} {
		bad := diagActionRequest{Action: "http_probe", Target: "zts-sdp-ace", Port: 60041, Host: host}
		if err := normalizeDiagAction(&bad); err == nil {
			t.Fatalf("host %q must be rejected", host)
		}
	}
	for _, path := range []string{"/../../etc/passwd", "http://evil/x", "/a b"} {
		bad := diagActionRequest{Action: "http_probe", Target: "zts-sdp-ace", Port: 60041, Path: path}
		if err := normalizeDiagAction(&bad); err == nil {
			t.Fatalf("path %q must be rejected", path)
		}
	}
}

func TestBuildDiagActionStepsHTTPProbeUsesDockerExecCurl(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "http_probe", Target: "zts-sdp-ace", Host: "127.0.0.1", Port: 60041, Path: "/decision/v1/govern/gatewayInfo", Method: "POST"})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 {
		t.Fatalf("want one step, got %v", steps)
	}
	argv := steps[0].argv
	if argv[0] != "docker" || argv[1] != "exec" || argv[2] != "zts-sdp-ace" || argv[3] != "curl" {
		t.Fatalf("unexpected argv: %v", argv)
	}
	joined := strings.Join(argv, " ")
	if !strings.Contains(joined, "http://127.0.0.1:60041/decision/v1/govern/gatewayInfo") {
		t.Fatalf("url not loopback: %v", argv)
	}
	for _, item := range argv {
		if item == "sh" || item == "-c" {
			t.Fatalf("http_probe must not use a shell: %v", argv)
		}
	}
}

func TestBuildDiagActionStepsContainerReadIsAllowlisted(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "container_read", Target: "zts-sdp-ace", Command: "toolchain"})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].argv[0] != "docker" || steps[0].argv[1] != "exec" {
		t.Fatalf("unexpected steps: %v", steps)
	}
	if _, err := buildDiagActionSteps(diagActionRequest{Action: "container_read", Target: "zts-sdp-ace", Command: "rm -rf /"}); err == nil {
		t.Fatal("unknown container_read command must be rejected")
	}
	for name, argv := range diagContainerReadCommands {
		if len(argv) == 0 || argv[0] == "sh" && name != "toolchain" {
			t.Fatalf("unexpected argv for %s: %v", name, argv)
		}
	}
}

func TestNormalizeDiagActionHTTPProbeInPayloadAllowlist(t *testing.T) {
	req := diagActionRequest{Action: "http_probe_in", Target: "xd-sdp-controller", Port: 60041, Path: "/decision/v1/govern/gatewayInfo", Payload: "gateway", Method: "POST"}
	if err := normalizeDiagAction(&req); err != nil {
		t.Fatalf("gateway payload must be accepted: %v", err)
	}
	bad := diagActionRequest{Action: "http_probe_in", Target: "xd-sdp-controller", Port: 60041, Payload: "rm -rf /"}
	if err := normalizeDiagAction(&bad); err == nil {
		t.Fatal("unknown payload must be rejected")
	}
}

func TestBuildDiagActionStepsHTTPProbeInHasNoSubprocess(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "http_probe_in", Target: "xd-sdp-controller", Host: "127.0.0.1", Port: 60041, Path: "/decision/v1/govern/gatewayInfo", Method: "POST"})
	if err != nil {
		t.Fatal(err)
	}
	if steps != nil {
		t.Fatalf("http_probe_in must not spawn a process, got %v", steps)
	}
}

func TestBuildDiagActionStepsContainerSpec(t *testing.T) {
	steps, err := buildDiagActionSteps(diagActionRequest{Action: "container_spec", Target: "xd-sdp-controller"})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0].argv[0] != "docker" || steps[0].argv[1] != "inspect" {
		t.Fatalf("unexpected steps: %v", steps)
	}
	joined := strings.Join(steps[0].argv, " ")
	for _, want := range []string{"NanoCpus", "CpuQuota", "NetworkMode"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("container_spec must report %s: %s", want, joined)
		}
	}
}
