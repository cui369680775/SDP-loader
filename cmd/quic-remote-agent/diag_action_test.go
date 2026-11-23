package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"text/template"
	"time"
)

func TestNormalizeDiagActionRejectsUnknownAction(t *testing.T) {
	req := diagActionRequest{Action: "rm_rf", Reason: "x"}
	if err := normalizeDiagAction(&req); err == nil {
		t.Fatal("unknown action must be rejected")
	}
}

func TestNormalizeDiagActionRequiresReasonForWrites(t *testing.T) {
	for _, action := range []string{"container_start", "container_restart", "container_stop", "service_restart", "service_stop", "compose_up", "etcd_compact", "etcd_defrag", "etcd_disarm"} {
		req := diagActionRequest{Action: action, Target: "xd-sdp-admin", ExpectedState: "running"}
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("%s must require reason", action)
		}
	}
}

func TestNormalizeDiagActionContainerWritesRequireExpectedState(t *testing.T) {
	for _, action := range []string{"container_start", "container_restart", "container_stop", "service_start", "service_restart", "service_stop"} {
		req := diagActionRequest{Action: action, Target: "xd-sdp-admin", Reason: "change window"}
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("%s must require expected_state", action)
		}
		req.ExpectedState = "deleted"
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("%s must reject unknown expected_state", action)
		}
		req.ExpectedState = "running"
		if err := normalizeDiagAction(&req); err != nil {
			t.Fatalf("%s should accept running: %v", action, err)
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

func TestContainerReadAcceptsExactDockerExecForm(t *testing.T) {
	cases := map[string]string{
		"docker exec zts-sdp-ace cat /etc/hosts":          "hosts",
		"docker exec -i zts-sdp-ace cat /etc/resolv.conf": "resolv",
		"cat /proc/1/limits":                              "limits",
		`docker exec zts-sdp-ace cat "/proc/net/route"`:   "net_route",
		"docker exec zts-sdp-ace ss -lntup":               "ss_ports",
	}
	for input, want := range cases {
		req := diagActionRequest{Action: "container_read", Target: "zts-sdp-ace", Command: input}
		if err := normalizeDiagAction(&req); err != nil {
			t.Fatalf("%q rejected: %v", input, err)
		}
		if req.Command != want {
			t.Fatalf("%q normalized to %q, want %q", input, req.Command, want)
		}
		steps, err := buildDiagActionSteps(req)
		if err != nil {
			t.Fatalf("%q build failed: %v", input, err)
		}
		if len(steps) != 1 || steps[0].argv[2] != "zts-sdp-ace" {
			t.Fatalf("%q produced unexpected argv: %v", input, steps)
		}
	}
	for _, input := range []string{
		"docker exec other-container cat /etc/hosts",
		"docker exec zts-sdp-ace rm -rf /",
		"cat /etc/shadow",
	} {
		req := diagActionRequest{Action: "container_read", Target: "zts-sdp-ace", Command: input}
		if err := normalizeDiagAction(&req); err == nil {
			t.Fatalf("%q must be rejected; only the fixed argv table is executable", input)
		}
	}
}

func TestHostReadIsBareMetalAndAllowlisted(t *testing.T) {
	for _, command := range []string{"cpu", "mem", "disk", "loadavg", "ps", "net", "os"} {
		req := diagActionRequest{Action: "host_read", Command: command}
		if err := normalizeDiagAction(&req); err != nil {
			t.Fatalf("host_read %s rejected: %v", command, err)
		}
		steps, err := buildDiagActionSteps(req)
		if err != nil {
			t.Fatalf("host_read %s failed: %v", command, err)
		}
		if len(steps) != 1 || steps[0].argv[0] == "docker" {
			t.Fatalf("host_read %s must execute a fixed host command: %v", command, steps)
		}
	}
	bad := diagActionRequest{Action: "host_read", Target: "jmeter-slave-201", Command: "cat /proc/meminfo"}
	if err := normalizeDiagAction(&bad); err == nil {
		t.Fatal("host_read must reject arbitrary commands")
	}
	badTarget := diagActionRequest{Action: "host_read", Target: "jmeter-slave-201", Command: "mem"}
	if err := normalizeDiagAction(&badTarget); err == nil {
		t.Fatal("host_read must reject Agent/container identity in target")
	}
	missingCommand := diagActionRequest{Action: "host_read"}
	if err := normalizeDiagAction(&missingCommand); err == nil {
		t.Fatal("host_read must require a fixed command")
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

func TestBuildDiagActionStepsContainerAliasesUseCanonicalDockerVerb(t *testing.T) {
	for alias, want := range map[string]string{
		"service_start":   "start",
		"service_restart": "restart",
		"service_stop":    "stop",
	} {
		previous := dockerContainerExists
		t.Cleanup(func() { dockerContainerExists = previous })
		dockerContainerExists = func(string) (bool, error) { return true, nil }
		steps, err := buildDiagActionSteps(diagActionRequest{Action: alias, Target: "xd-sdp-controller", ExpectedState: "running"})
		if err != nil {
			t.Fatalf("%s: %v", alias, err)
		}
		if len(steps) != 1 || len(steps[0].argv) < 3 {
			t.Fatalf("%s: unexpected steps: %v", alias, steps)
		}
		if steps[0].argv[1] != want {
			t.Fatalf("%s must use docker %s, got %v", alias, want, steps[0].argv)
		}
	}
}

func TestContainerReadHasNoEnvironmentDump(t *testing.T) {
	if _, ok := diagContainerReadCommands["env"]; ok {
		t.Fatal("container_read must not expose /proc/1/environ")
	}
}

// docker inspect executes the format against map[string]any. A container
// without a healthcheck has no "Healthcheck" key at all, and dot access on a
// missing map key is a template execution error (exit 1), not an empty value.
func TestContainerInspectTemplatesTolerateMissingHealthFields(t *testing.T) {
	data := map[string]any{
		"HostConfig": map[string]any{
			"CpuQuota": 0, "CpuPeriod": 0, "NanoCpus": 0, "CpusetCpus": "",
			"Memory": 0, "MemoryReservation": 0, "PidsLimit": nil,
			"NetworkMode": "bridge", "RestartPolicy": map[string]any{"Name": "always"},
			"PidMode": "", "Privileged": false,
		},
		"Config":       map[string]any{},
		"State":        map[string]any{"Status": "running", "ExitCode": 0, "StartedAt": "2026-11-11T00:00:00Z"},
		"RestartCount": 3,
	}
	for name, format := range map[string]string{
		"inspect": diagContainerInspectFormat,
		"status":  diagContainerStatusFormat,
	} {
		tmpl, err := template.New(name).Parse(format)
		if err != nil {
			t.Fatalf("%s template does not parse: %v", name, err)
		}
		if err := tmpl.Execute(io.Discard, data); err != nil {
			t.Fatalf("%s template must tolerate a container without health data: %v", name, err)
		}
	}
}

func TestInspectContainerStateParsesFixedDockerOutput(t *testing.T) {
	previous := dockerInspectOutput
	t.Cleanup(func() { dockerInspectOutput = previous })
	dockerInspectOutput = func(target string) ([]byte, error) {
		if target != "xd-sdp-controller" {
			t.Fatalf("target = %q", target)
		}
		return []byte("status=running exit=0 restarts=2 started=2026-11-02T08:00:00Z health=healthy\n"), nil
	}
	state, err := inspectContainerState("xd-sdp-controller")
	if err != nil {
		t.Fatal(err)
	}
	if state["status"] != "running" || state["exit"] != 0 || state["restarts"] != 2 || state["health"] != "healthy" {
		t.Fatalf("unexpected state: %#v", state)
	}
}

func TestInspectContainerStateFailsClosedOnDockerError(t *testing.T) {
	previous := dockerInspectOutput
	t.Cleanup(func() { dockerInspectOutput = previous })
	dockerInspectOutput = func(string) ([]byte, error) {
		return nil, errors.New("docker unavailable")
	}
	if _, err := inspectContainerState("xd-sdp-controller"); err == nil {
		t.Fatal("Docker error must prevent a write")
	}
}

func TestContainerWriteAuditUsesPendingThenSameIDResult(t *testing.T) {
	previous := diagActionAuditDir
	t.Cleanup(func() { diagActionAuditDir = previous })
	diagActionAuditDir = t.TempDir()

	var response diagActionResponse
	id, err := beginContainerWriteAudit(&response, map[string]any{
		"action": "container_restart", "result": "pending", "audit_status": "pending",
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.AuditID != id || response.AuditError != "" {
		t.Fatalf("pending audit response = %+v", response)
	}
	if err := writeAuditRecord(id, map[string]any{
		"action": "container_restart", "result": "completed", "audit_status": "completed",
	}); err != nil {
		t.Fatal(err)
	}

	files, err := os.ReadDir(diagActionAuditDir)
	if err != nil || len(files) != 1 {
		t.Fatalf("audit files = %v, err=%v", files, err)
	}
	raw, err := os.ReadFile(filepath.Join(diagActionAuditDir, files[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("audit lines = %d, want 2: %s", len(lines), raw)
	}
	var records []map[string]any
	for _, line := range lines {
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatal(err)
		}
		records = append(records, record)
	}
	if records[0]["audit_id"] != id || records[1]["audit_id"] != id {
		t.Fatalf("pending and final records must share an audit id: %v", records)
	}
	if records[0]["result"] != "pending" || records[1]["result"] != "completed" {
		t.Fatalf("unexpected audit lifecycle: %v", records)
	}
}

func TestContainerWriteAuditRecordsControlIdentity(t *testing.T) {
	previousDir := diagActionAuditDir
	previousInspect := dockerInspectOutput
	previousRunner := runDiagActionStep
	previousExists := dockerContainerExists
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerInspectOutput = previousInspect
		runDiagActionStep = previousRunner
		dockerContainerExists = previousExists
	})

	diagActionAuditDir = t.TempDir()
	dockerContainerExists = func(string) (bool, error) { return true, nil }
	dockerInspectOutput = func(string) ([]byte, error) {
		return []byte("status=running exit=0 restarts=0 started=2026-11-02T08:00:00Z health=healthy"), nil
	}
	runDiagActionStep = func(diagActionStep) (int, string, string, time.Duration) {
		return 0, "", "", 0
	}

	body := `{"action":"container_restart","target":"xd-sdp-controller","reason":"approved","expected_state":"running","wait_sec":1,"agent_id":"agt-103","environment_id":"103","source":"mcp"}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))
	if response.Code != http.StatusOK {
		t.Fatalf("container restart status = %d body=%s", response.Code, response.Body.String())
	}

	files, err := os.ReadDir(diagActionAuditDir)
	if err != nil || len(files) != 1 {
		t.Fatalf("audit files = %v, err=%v", files, err)
	}
	raw, err := os.ReadFile(filepath.Join(diagActionAuditDir, files[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("audit lines = %d, want 2: %s", len(lines), raw)
	}
	for index, line := range lines {
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatal(err)
		}
		if record["agent_id"] != "agt-103" || record["environment_id"] != "103" || record["source"] != "mcp" {
			t.Fatalf("audit record %d lacks control identity: %v", index, record)
		}
	}
}

func TestContainerWriteFailsClosedWhenPendingAuditCannotBeWritten(t *testing.T) {
	previousDir := diagActionAuditDir
	previousInspect := dockerInspectOutput
	previousExists := dockerContainerExists
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerInspectOutput = previousInspect
		dockerContainerExists = previousExists
	})

	blockedPath := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(blockedPath, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	diagActionAuditDir = blockedPath
	dockerInspectOutput = func(string) ([]byte, error) {
		return []byte("status=running exit=0 restarts=0 started=2026-11-02T08:00:00Z health=healthy"), nil
	}
	dockerContainerExists = func(string) (bool, error) { return true, nil }

	body := `{"action":"container_restart","target":"xd-sdp-controller","reason":"approved","expected_state":"running","wait_sec":1}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload diagActionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v body=%s", err, response.Body.String())
	}
	if response.Code != http.StatusServiceUnavailable || payload.Error != "AUDIT_FAILED" {
		t.Fatalf("pre-audit failure must fail closed: status=%d payload=%+v", response.Code, payload)
	}
	if payload.AuditID == "" || payload.AuditError == "" {
		t.Fatalf("audit failure must be visible: %+v", payload)
	}
}

func TestContainerWriteStateConflictDoesNotRunDocker(t *testing.T) {
	previousDir := diagActionAuditDir
	previousExists := dockerContainerExists
	previousInspect := dockerInspectOutput
	previousRunner := runDiagActionStep
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerContainerExists = previousExists
		dockerInspectOutput = previousInspect
		runDiagActionStep = previousRunner
	})
	diagActionAuditDir = t.TempDir()
	dockerContainerExists = func(string) (bool, error) { return true, nil }
	dockerInspectOutput = func(string) ([]byte, error) {
		return []byte("status=exited exit=1 restarts=0 started=2026-11-02T08:00:00Z health=-"), nil
	}
	called := false
	runDiagActionStep = func(diagActionStep) (int, string, string, time.Duration) {
		called = true
		return 0, "", "", 0
	}

	body := `{"action":"container_restart","target":"xd-sdp-controller","reason":"approved","expected_state":"running","wait_sec":1}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload diagActionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusConflict || payload.Error != "STATE_CONFLICT" {
		t.Fatalf("state mismatch must be rejected: status=%d payload=%+v", response.Code, payload)
	}
	if called {
		t.Fatal("Docker write ran despite expected_state mismatch")
	}
}

func TestContainerWriteNotFoundIsAuditedWithoutRunningDocker(t *testing.T) {
	previousDir := diagActionAuditDir
	previousExists := dockerContainerExists
	previousRunner := runDiagActionStep
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerContainerExists = previousExists
		runDiagActionStep = previousRunner
	})

	diagActionAuditDir = t.TempDir()
	dockerContainerExists = func(string) (bool, error) { return false, nil }
	called := false
	runDiagActionStep = func(diagActionStep) (int, string, string, time.Duration) {
		called = true
		return 0, "", "", 0
	}

	body := `{"action":"container_restart","target":"missing-container","reason":"approved","expected_state":"running","wait_sec":1}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload diagActionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusNotFound || payload.Error != "NOT_FOUND" {
		t.Fatalf("missing container must be rejected as NOT_FOUND: status=%d payload=%+v", response.Code, payload)
	}
	if payload.AuditID == "" || payload.AuditError != "" {
		t.Fatalf("missing container attempt must be audited: %+v", payload)
	}
	if called {
		t.Fatal("Docker write ran for a missing container")
	}
	files, err := os.ReadDir(diagActionAuditDir)
	if err != nil || len(files) != 1 {
		t.Fatalf("audit files = %v, err=%v", files, err)
	}
	raw, err := os.ReadFile(filepath.Join(diagActionAuditDir, files[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(string(raw))), &record); err != nil {
		t.Fatal(err)
	}
	if record["result"] != "not_found" || record["audit_status"] != "not_found" {
		t.Fatalf("unexpected missing-container audit: %v", record)
	}
}

func TestContainerStatusNotFoundUsesStructuredError(t *testing.T) {
	previousExists := dockerContainerExists
	t.Cleanup(func() { dockerContainerExists = previousExists })
	dockerContainerExists = func(string) (bool, error) { return false, nil }

	body := `{"action":"container_status","target":"missing-container"}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusNotFound || payload["error"] != "NOT_FOUND" {
		t.Fatalf("missing container status must be NOT_FOUND: status=%d payload=%v", response.Code, payload)
	}
	if payload["action"] != "container_status" || payload["target"] != "missing-container" {
		t.Fatalf("structured error must retain action and target: %v", payload)
	}
}

func TestContainerWriteStateCheckFailureIsAuditedWithoutRunningDocker(t *testing.T) {
	previousDir := diagActionAuditDir
	previousExists := dockerContainerExists
	previousInspect := dockerInspectOutput
	previousRunner := runDiagActionStep
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerContainerExists = previousExists
		dockerInspectOutput = previousInspect
		runDiagActionStep = previousRunner
	})

	diagActionAuditDir = t.TempDir()
	dockerContainerExists = func(string) (bool, error) { return true, nil }
	dockerInspectOutput = func(string) ([]byte, error) {
		return nil, errors.New("docker daemon unavailable")
	}
	called := false
	runDiagActionStep = func(diagActionStep) (int, string, string, time.Duration) {
		called = true
		return 0, "", "", 0
	}

	body := `{"action":"container_restart","target":"xd-sdp-controller","reason":"approved","expected_state":"running","wait_sec":1}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload diagActionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusBadGateway || payload.Error != "STATE_CHECK_FAILED" {
		t.Fatalf("state check failure must be reported: status=%d payload=%+v", response.Code, payload)
	}
	if payload.AuditID == "" || payload.AuditError != "" {
		t.Fatalf("state check failure must be audited: %+v", payload)
	}
	if called {
		t.Fatal("Docker write ran after a failed state check")
	}
}

func TestContainerWriteVerificationFailureIsReported(t *testing.T) {
	previousDir := diagActionAuditDir
	previousInspect := dockerInspectOutput
	previousRunner := runDiagActionStep
	previousExists := dockerContainerExists
	t.Cleanup(func() {
		diagActionAuditDir = previousDir
		dockerInspectOutput = previousInspect
		runDiagActionStep = previousRunner
		dockerContainerExists = previousExists
	})
	diagActionAuditDir = t.TempDir()
	dockerContainerExists = func(string) (bool, error) { return true, nil }
	inspects := 0
	dockerInspectOutput = func(string) ([]byte, error) {
		inspects++
		if inspects == 1 {
			return []byte("status=running exit=0 restarts=0 started=2026-11-02T08:00:00Z health=healthy"), nil
		}
		return []byte("status=exited exit=1 restarts=0 started=2026-11-02T08:00:00Z health=-"), nil
	}
	runDiagActionStep = func(diagActionStep) (int, string, string, time.Duration) {
		return 0, "", "", 0
	}

	body := `{"action":"container_restart","target":"xd-sdp-controller","reason":"approved","expected_state":"running","wait_sec":1}`
	response := httptest.NewRecorder()
	handleDiagAction(response, httptest.NewRequest(http.MethodPost, "/api/diag/action", strings.NewReader(body)))

	var payload diagActionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusBadGateway || !strings.HasPrefix(payload.Error, "VERIFY_FAILED") {
		t.Fatalf("post-write mismatch must be visible: status=%d payload=%+v", response.Code, payload)
	}
	if payload.AuditID == "" || payload.Before == nil || payload.After == nil {
		t.Fatalf("verification failure must retain audit and state evidence: %+v", payload)
	}
}

func TestWaitForContainerStateUsesBoundedTimeout(t *testing.T) {
	previous := dockerInspectOutput
	t.Cleanup(func() { dockerInspectOutput = previous })
	dockerInspectOutput = func(string) ([]byte, error) {
		return []byte("status=exited exit=1 restarts=0 started=2026-11-02T08:00:00Z health=-"), nil
	}
	started := time.Now()
	state, ok := waitForContainerState("xd-sdp-controller", "running", 20*time.Millisecond)
	if ok || state["status"] != "exited" {
		t.Fatalf("state verification must report the observed state: ok=%t state=%v", ok, state)
	}
	if time.Since(started) > time.Second {
		t.Fatal("state verification exceeded its small test timeout")
	}
}
