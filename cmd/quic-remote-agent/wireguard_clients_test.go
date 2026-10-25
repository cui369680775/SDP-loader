package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"quic-loader/internal/clientruntime"
	"quic-loader/internal/jobrunner"
)

func TestPoolScopedNamespacePrefixIsolatesPools(t *testing.T) {
	a := poolScopedNamespacePrefix("sdp-client", "wg-clients-req-7c41382634153cdf")
	b := poolScopedNamespacePrefix("sdp-client", "wg-clients-req-c81b713212d13535")
	if a == b {
		t.Fatalf("pools share prefix %q", a)
	}
	for _, prefix := range []string{a, b} {
		if !strings.HasPrefix(prefix, "sdp-client-") {
			t.Fatalf("prefix=%q lost base name", prefix)
		}
		if len(prefix) > 40 {
			t.Fatalf("prefix=%q too long", prefix)
		}
	}
	if got := poolScopedNamespacePrefix("", "wg-clients-req-7c41382634153cdf"); !strings.HasPrefix(got, "sdp-client-") {
		t.Fatalf("empty base prefix=%q", got)
	}
}

func TestWireGuardPipelineShortfallReasonNamesControlFailure(t *testing.T) {
	dir := t.TempDir()
	controlDir := filepath.Join(dir, "control")
	if err := os.MkdirAll(controlDir, 0o755); err != nil {
		t.Fatal(err)
	}
	summary := map[string]any{
		"total_steps":      20,
		"successful_steps": 0,
		"failed_steps":     20,
		"error_msg_counter": map[string]int{
			"business code 1112B0201: msg=请求参数校验错误": 20,
		},
		"failure_samples": []map[string]any{
			{"user": "test1", "step": "authInfo (authInfo)", "error_type": "biz_1112b0201", "error_msg": "business code 1112B0201: msg=请求参数校验错误"},
		},
	}
	b, _ := json.Marshal(summary)
	if err := os.WriteFile(filepath.Join(controlDir, "summary.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	reason := wireGuardPipelineShortfallReason(dir, 0, 20, nil)
	for _, want := range []string{"0/20", "0/20 步成功", "1112B0201"} {
		if !strings.Contains(reason, want) {
			t.Fatalf("reason=%q missing %q", reason, want)
		}
	}
}

func TestWireGuardPipelineShortfallReasonWithoutSummary(t *testing.T) {
	dir := t.TempDir()
	if reason := wireGuardPipelineShortfallReason(dir, 3, 20, nil); !strings.Contains(reason, "3/20") || !strings.Contains(reason, "未产出任何用户上下文") {
		t.Fatalf("reason=%q", reason)
	}
	if reason := wireGuardPipelineShortfallReason(dir, 3, 20, errors.New("boom")); !strings.Contains(reason, "boom") {
		t.Fatalf("reason=%q", reason)
	}
}

func TestTopWireGuardPipelineErrorPicksMostFrequent(t *testing.T) {
	if msg := topWireGuardPipelineError(map[string]int{"a": 1, "b": 5, "c": 3}); msg != "b" {
		t.Fatalf("msg=%q", msg)
	}
	if msg := topWireGuardPipelineError(map[string]int{}); msg != "" {
		t.Fatalf("msg=%q", msg)
	}
}

func TestClassifyWireGuardClientsStartInput(t *testing.T) {
	t.Run("streaming when both scenario and csv are present", func(t *testing.T) {
		mode, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ScenarioContent: `{"interfaces":[],"scenarios":[]}`,
			CSVContent:      "username,password\nalice,pw\n",
		})
		if err != nil || mode != "streaming" {
			t.Fatalf("mode=%q err=%v", mode, err)
		}
	})

	t.Run("rejects incomplete streaming payload", func(t *testing.T) {
		_, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ScenarioContent: `{"interfaces":[],"scenarios":[]}`,
		})
		if err == nil || !strings.Contains(err.Error(), "csv_content") {
			t.Fatalf("expected missing csv_content error, got %v", err)
		}

		_, err = classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			CSVContent: "username,password\nalice,pw\n",
		})
		if err == nil || !strings.Contains(err.Error(), "scenario_content") {
			t.Fatalf("expected missing scenario_content error, got %v", err)
		}
	})

	t.Run("streaming when scenario plus csv_path is present without inline content", func(t *testing.T) {
		mode, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ScenarioContent: `{"interfaces":[],"scenarios":[]}`,
			CSVPath:         "samples/users_base_info.csv",
		})
		if err != nil || mode != "streaming" {
			t.Fatalf("mode=%q err=%v", mode, err)
		}
	})

	t.Run("still rejects streaming when neither csv content nor path is present", func(t *testing.T) {
		_, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ScenarioContent: `{"interfaces":[],"scenarios":[]}`,
		})
		if err == nil || !strings.Contains(err.Error(), "csv_content/csv_path") {
			t.Fatalf("expected missing csv_content/csv_path error, got %v", err)
		}
	})

	t.Run("context mode when only context fields are set", func(t *testing.T) {
		mode, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ContextContent: "{\"username\":\"alice\"}\n",
		})
		if err != nil || mode != "context" {
			t.Fatalf("mode=%q err=%v", mode, err)
		}
		mode, err = classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{
			ContextPath: "/tmp/user_contexts.jsonl",
		})
		if err != nil || mode != "context" {
			t.Fatalf("mode=%q err=%v", mode, err)
		}
	})

	t.Run("rejects empty input with actionable message", func(t *testing.T) {
		_, err := classifyWireGuardClientsStartInput(&WireGuardClientsStartRequest{})
		if err == nil || !strings.Contains(err.Error(), "empty input") {
			t.Fatalf("expected empty input error, got %v", err)
		}
		if err != nil && !strings.Contains(err.Error(), "context_content") {
			t.Fatalf("expected actionable field names, got %v", err)
		}
	})
}

func TestBuildWireGuardClientInstancesFromContexts(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"username":"alice","devId":"dev-1","wireguard":{"private_key":"priv1","public_key":"pub1","peer_public_key":"peer1","endpoint":"192.168.91.249:60002","address":"10.11.112.136","allowed_ips":"10.255.255.1/32,192.0.2.10/32","mtu":"1420","dns":"10.255.255.53,10.255.255.54"}}` + "\n" +
		`{"username":"bob","devId":"dev-2","wireguard":{"private_key":"priv2","peer_public_key":"peer2","endpoint":"192.168.91.249:60002","address":"10.11.112.137/32","allowed_ips":"10.255.255.1/32","mtu":"1380"}}` + "\n"
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 2)
	if err != nil {
		t.Fatal(err)
	}
	req := WireGuardClientsStartRequest{
		ClientCount:              2,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, req, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(instances) != 2 {
		t.Fatalf("expected 2 instances, got %d", len(instances))
	}
	if instances[0].Namespace != "sdp-client-001" || instances[0].Interface != "wg-sdp1" {
		t.Fatalf("unexpected first instance naming: %+v", instances[0])
	}
	if instances[0].Address != "10.11.112.136/32" {
		t.Fatalf("expected address to gain /32, got %q", instances[0].Address)
	}
	if instances[1].Address != "10.11.112.137/32" {
		t.Fatalf("expected existing cidr to be preserved, got %q", instances[1].Address)
	}
	if instances[0].DNS != "10.255.255.53,10.255.255.54" {
		t.Fatalf("unexpected DNS: %q", instances[0].DNS)
	}
	keyBytes, err := os.ReadFile(instances[0].PrivateKeyFile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(keyBytes)) != "priv1" {
		t.Fatalf("unexpected private key file content: %q", string(keyBytes))
	}
}

func TestBuildWireGuardClientInstancesAssignsUniqueInterfaceNames(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	var sb strings.Builder
	for i := 1; i <= 12; i++ {
		fmt.Fprintf(&sb, `{"username":"u%d","wireguard":{"private_key":"priv%d","endpoint":"192.168.91.249:60002","address":"10.11.112.%d","allowed_ips":"10.255.255.1/32"}}`+"\n", i, i, i)
	}
	if err := os.WriteFile(contextPath, []byte(sb.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 12)
	if err != nil {
		t.Fatal(err)
	}
	req := WireGuardClientsStartRequest{
		ClientCount:              12,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, req, dir)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for i, inst := range instances {
		want := fmt.Sprintf("wg-sdp%d", i+1)
		if inst.Interface != want {
			t.Fatalf("instance %d interface = %q, want %q", i+1, inst.Interface, want)
		}
		if seen[inst.Interface] {
			t.Fatalf("duplicate interface %q at instance %d", inst.Interface, i+1)
		}
		seen[inst.Interface] = true
		if len(inst.Interface) > 15 {
			t.Fatalf("instance %d interface %q exceeds IFNAMSIZ-1", i+1, inst.Interface)
		}
	}
}

func TestWireGuardNamespaceResolverContent(t *testing.T) {
	content, err := wireGuardNamespaceResolverContent(`["10.255.255.53", "fd00::53", "10.255.255.53"]`)
	if err != nil {
		t.Fatal(err)
	}
	if content != "nameserver 10.255.255.53\nnameserver fd00::53\n" {
		t.Fatalf("unexpected resolver content: %q", content)
	}
	if _, err := wireGuardNamespaceResolverContent("not-a-dns-server"); err == nil {
		t.Fatal("expected invalid DNS to fail")
	}
}

func TestBuildWireGuardClientInstancesPreservesUserContextUserField(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"user":"alice","csv":{"username":"alice"},"wireguard":{"private_key":"priv1","endpoint":"192.168.91.249:60002","address":"10.11.112.136","allowed_ips":"10.255.255.1/32"}}` + "\n"
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 1)
	if err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, WireGuardClientsStartRequest{
		ClientCount:              1,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}, dir)
	if err != nil {
		t.Fatal(err)
	}
	if instances[0].Username != "alice" {
		t.Fatalf("username = %q, want alice", instances[0].Username)
	}
}

func TestBuildWireGuardClientInstancesAcceptsTopLevelAliases(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"username":"alice","devId":"dev-1","wireguard_private_key":"priv1","wireguard_peer_public_key":"peer1","wireguard_endpoint":"192.168.91.249:60002","wireguard_address":"10.11.112.136","wireguard_allowed_ips":"10.255.255.1/32,192.0.2.10/32","wireguard_gateway_tunnel_ip":"10.255.255.1","wireguard_mtu":"1420"}` + "\n" +
		`{"username":"bob","devId":"dev-2","private_key":"priv2","l4gwPubkey":"peer2","l4gwIp":"192.168.91.249:60002","vip4":"10.11.112.137","l4gwVip":"10.255.255.2","allowIps":["10.255.255.1/32","192.0.2.20/32"],"MTU":1380}` + "\n"
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 2)
	if err != nil {
		t.Fatal(err)
	}
	req := WireGuardClientsStartRequest{
		ClientCount:              2,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, req, dir)
	if err != nil {
		t.Fatal(err)
	}
	if instances[0].PeerPublicKey != "peer1" || instances[1].PeerPublicKey != "peer2" {
		t.Fatalf("unexpected peers: %+v", instances)
	}
	if instances[1].AllowedIPs != "10.255.255.1/32,192.0.2.20/32" {
		t.Fatalf("allowed ips = %q", instances[1].AllowedIPs)
	}
	if instances[0].GatewayTunnelIP != "10.255.255.1" || instances[1].GatewayTunnelIP != "10.255.255.2" {
		t.Fatalf("gateway tunnel ips: %+v", instances)
	}
	if instances[1].MTU != "1380" {
		t.Fatalf("mtu = %q", instances[1].MTU)
	}
}

func TestBuildWireGuardClientInstancesAcceptsNestedControlAliases(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"username":"alice","wireguard":{"private_key":"priv1","peer_public_key":"peer1","endpoint":"192.168.91.249:60002","allowed_ips":"10.255.255.1/32"},"control":{"vip4":"10.11.112.136"}}` + "\n" +
		`{"username":"bob","control":{"private_key":"priv2","peer_public_key":"peer2","endpoint":"192.168.91.249:60002","vip4":"10.11.112.137","allowed_ips":"10.255.255.1/32"}}` + "\n"
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 2)
	if err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, WireGuardClientsStartRequest{
		ClientCount:              2,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}, dir)
	if err != nil {
		t.Fatal(err)
	}
	if instances[0].Address != "10.11.112.136/32" || instances[1].Address != "10.11.112.137/32" {
		t.Fatalf("nested control vip4 aliases were not applied: %q, %q", instances[0].Address, instances[1].Address)
	}
}

func TestBuildWireGuardClientInstancesRejectsDuplicatePrivateKeys(t *testing.T) {
	dir := t.TempDir()
	contexts := []WireGuardClientContext{
		{Username: "alice", WireGuard: map[string]string{"private_key": "same", "endpoint": "192.168.91.249:60002", "address": "10.11.112.136", "allowed_ips": "10.255.255.1/32"}},
		{Username: "bob", WireGuard: map[string]string{"private_key": "same", "endpoint": "192.168.91.249:60002", "address": "10.11.112.137", "allowed_ips": "10.255.255.1/32"}},
	}
	req := WireGuardClientsStartRequest{
		ClientCount:              2,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
	}

	_, err := buildWireGuardClientInstances(contexts, req, dir)
	if err == nil || !strings.Contains(err.Error(), "duplicates private_key") {
		t.Fatalf("expected duplicate private key error, got %v", err)
	}
}

func TestWireGuardNamespaceListedMatchesFirstFieldOnly(t *testing.T) {
	output := "sdp-client-001 (id: 3)\nsdp-client-010 (id: 4)\n"
	if !wireGuardNamespaceListed(output, "sdp-client-001") {
		t.Fatal("expected namespace to be listed")
	}
	if wireGuardNamespaceListed(output, "sdp-client-00") {
		t.Fatal("partial namespace should not match")
	}
}

func TestIsMissingWireGuardNamespaceError(t *testing.T) {
	err := errors.New(`ip netns delete sdp-client-003 failed: exit status 1: Cannot remove namespace file "/var/run/netns/sdp-client-003": No such file or directory`)
	if !isMissingWireGuardNamespaceError(err) {
		t.Fatalf("expected missing namespace error to be ignored, got %v", err)
	}
}

func TestWriteJobOutputFileReadsOnlyJobOutput(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "user_contexts.jsonl"), []byte("ctx\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	nestedDir := filepath.Join(dir, "business", "sdp-client-001")
	if err := os.MkdirAll(nestedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nestedDir, "summary.json"), []byte(`{"kind":"business"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	job := &jobrunner.Job{ID: "job-1", OutputDir: dir}
	req := httptest.NewRequest(http.MethodGet, "/api/run/job-1/file?name=user_contexts.jsonl", nil)
	rec := httptest.NewRecorder()
	writeJobOutputFile(rec, req, job)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp JobFileResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Content != "ctx\n" {
		t.Fatalf("unexpected content: %#v", resp)
	}

	nestedReq := httptest.NewRequest(http.MethodGet, "/api/run/job-1/file?name=business/sdp-client-001/summary.json", nil)
	nestedRec := httptest.NewRecorder()
	writeJobOutputFile(nestedRec, nestedReq, job)
	if nestedRec.Code != http.StatusOK {
		t.Fatalf("nested status=%d body=%s", nestedRec.Code, nestedRec.Body.String())
	}

	badReq := httptest.NewRequest(http.MethodGet, "/api/run/job-1/file?name=../secret", nil)
	badRec := httptest.NewRecorder()
	writeJobOutputFile(badRec, badReq, job)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected bad request for path traversal, got %d", badRec.Code)
	}
}

func TestValidateWireGuardClientsRequestSanitizesInterfacePrefix(t *testing.T) {
	req := WireGuardClientsStartRequest{
		ClientCount:              1,
		NamespacePrefix:          "bad name!*",
		WireGuardInterfacePrefix: "very-long-wireguard-interface-name",
		CleanupPolicy:            "always",
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	if req.NamespacePrefix != "bad-name" {
		t.Fatalf("unexpected namespace prefix: %q", req.NamespacePrefix)
	}
	if len(req.WireGuardInterfacePrefix) > 14 {
		t.Fatalf("interface prefix too long: %q", req.WireGuardInterfacePrefix)
	}
}

func TestValidateWireGuardClientsRequestSupportsTenThousandClients(t *testing.T) {
	req := WireGuardClientsStartRequest{ClientCount: 10000, NamespacePrefix: "sdp-client", WireGuardInterfacePrefix: "wireguard-prefix", CleanupPolicy: "manual"}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	if len(req.WireGuardInterfacePrefix) != 10 {
		t.Fatalf("prefix=%q len=%d, want 10 chars for a five-digit interface suffix", req.WireGuardInterfacePrefix, len(req.WireGuardInterfacePrefix))
	}
}

func TestValidateWireGuardClientsRequestNormalizesCapacityPlan(t *testing.T) {
	req := WireGuardClientsStartRequest{ClientCount: 1000, NamespacePrefix: "sdp", WireGuardInterfacePrefix: "wg", CleanupPolicy: "manual", CapacityInitialClients: 100, CapacityStepClients: 200}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	if req.CapacityMinReadyRate != 0.95 {
		t.Fatalf("min ready rate=%v, want 0.95", req.CapacityMinReadyRate)
	}
	if req.CapacityMaxFailureRate != 0 {
		t.Fatalf("max failure rate=%v, want 0", req.CapacityMaxFailureRate)
	}
}

func TestValidateWireGuardClientsRequestRejectsInvalidCapacityRate(t *testing.T) {
	req := WireGuardClientsStartRequest{ClientCount: 100, NamespacePrefix: "sdp", WireGuardInterfacePrefix: "wg", CleanupPolicy: "manual", CapacityStepClients: 10, CapacityMinReadyRate: 1.1}
	if err := validateWireGuardClientsRequest(&req); err == nil {
		t.Fatal("expected invalid capacity rate error")
	}
}

func TestLoadWireGuardClientContextsRequiresEnoughContexts(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	if err := os.WriteFile(contextPath, []byte(`{"wireguard":{"private_key":"priv","endpoint":"e","address":"10.0.0.1","allowed_ips":"10.0.0.0/24"}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := loadWireGuardClientContexts(contextPath, 2)
	if err == nil || !strings.Contains(err.Error(), "only 1 wireguard contexts found") {
		t.Fatalf("expected not enough contexts error, got %v", err)
	}
}

func TestLoadWireGuardClientRawContextsPreservesRecords(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	lines := []string{
		`{"username":"alice","wireguard":{"address":"10.11.112.136"}}`,
		`{"username":"bob","wireguard":{"address":"10.11.112.137"}}`,
	}
	if err := os.WriteFile(contextPath, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	raw, err := loadWireGuardClientRawContexts(contextPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != 2 {
		t.Fatalf("expected 2 raw contexts, got %d", len(raw))
	}
	for i, item := range raw {
		var decoded map[string]any
		if err := json.Unmarshal(item, &decoded); err != nil {
			t.Fatalf("raw context %d is not valid json: %v", i, err)
		}
	}
	if !strings.Contains(string(raw[0]), `"alice"`) || !strings.Contains(string(raw[1]), `"bob"`) {
		t.Fatalf("unexpected raw contexts: %q %q", string(raw[0]), string(raw[1]))
	}
}

func TestValidateWireGuardClientsBusinessStartDoesNotRequireContextInput(t *testing.T) {
	req := BusinessStartRequest{
		ScenarioContent: `{"interfaces":[],"scenarios":[]}`,
		Duration:        "1s",
		Concurrency:     1,
		Timeout:         "2s",
	}
	if err := validateWireGuardClientsBusinessStart(&req); err != nil {
		t.Fatalf("expected namespace business validation to use parent contexts, got %v", err)
	}
}

func TestWireGuardTokenKeepaliveWorkersAreBounded(t *testing.T) {
	cases := []struct {
		clients int
		want    int
	}{
		{clients: 0, want: 0},
		{clients: 1, want: 8},
		{clients: 1000, want: 8},
		{clients: 3000, want: 15},
		{clients: 10000, want: 50},
		{clients: 50000, want: 64},
	}
	for _, tc := range cases {
		if got := wireGuardTokenKeepaliveWorkers(tc.clients); got != tc.want {
			t.Errorf("workers(%d)=%d, want %d", tc.clients, got, tc.want)
		}
	}
}

func TestNamespaceBusinessWorkerPoolHonorsConfiguredParallelism(t *testing.T) {
	cases := []struct{ clients, configured, want int }{
		{0, 64, 0}, {1, 64, 1}, {500, 64, 64}, {500, 1, 1}, {500, 0, 4}, {500, 100, 100}, {500, 128, 128}, {500, 256, 128},
	}
	for _, tc := range cases {
		if got := namespaceBusinessWorkerCount(tc.clients, tc.configured); got != tc.want {
			t.Errorf("workers(%d,%d)=%d, want %d", tc.clients, tc.configured, got, tc.want)
		}
	}
}

func TestFinishNamespaceBusinessJobDoesNotDeadlockOnCompletion(t *testing.T) {
	job := &jobrunner.Job{ID: "business-finish", Status: "running", ExitCode: -1, OutputDir: t.TempDir()}
	done := make(chan struct{})
	go func() {
		(&Server{}).finishNamespaceBusinessJob(job, time.Now().Add(-time.Second), clientruntime.Snapshot{}, clientruntime.Snapshot{}, nil, 0, 0, 0, 0, nil, nil)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("namespace business completion deadlocked while finalizing job status")
	}
	if job.Status != "failed" || job.ExitCode != 1 {
		t.Fatalf("unexpected completed job state: status=%s exit=%d", job.Status, job.ExitCode)
	}
}

func TestNamespaceBusinessRenderValidationAndExtractors(t *testing.T) {
	ctx := namespaceBusinessContext{User: "alice", Control: map[string]string{"token": "secret"}, Business: map[string]string{}}
	rendered, missing := renderNamespaceBusiness("https://app/${token}/${missing}", ctx)
	if rendered != "https://app/secret/${missing}" || len(missing) != 1 || missing[0] != "missing" {
		t.Fatalf("unexpected render: %q %#v", rendered, missing)
	}
	if err := validateNamespaceBusinessResponse(200, []byte(`{"data":{"id":"42"},"ok":true}`), namespaceBusinessValidation{JSONEquals: map[string]string{"data.id": "42"}, Contains: []string{"ok"}}); err != nil {
		t.Fatal(err)
	}
	applyNamespaceBusinessExtractors(&ctx, []namespaceBusinessExtractor{{Name: "id", Path: "data.id"}, {Name: "trace", From: "header", Path: "X-Trace"}}, map[string][]string{"X-Trace": {"abc"}}, []byte(`{"data":{"id":"42"}}`))
	if ctx.Business["id"] != "42" || ctx.Business["trace"] != "abc" {
		t.Fatalf("extractors did not update private context: %#v", ctx.Business)
	}
}

func TestWireGuardObserveSummaryHasPerClientCountersAndNoTokens(t *testing.T) {
	started := time.Now().Add(-time.Minute)
	keepalive := &wireGuardTokenKeepaliveStats{Clients: 2, Workers: 8, Interval: 20 * time.Second, StartedAt: started, Attempts: 3, Succeeded: 2, Failed: 1, byNS: map[string]*wireGuardTokenClientKeepaliveStats{}}
	keepalive.record("sdp-client-001", time.Now(), nil, false)
	keepalive.record("sdp-client-002", time.Now(), errors.New("refresh failed"), false)
	health := []WireGuardClientHealth{
		{Index: 1, Namespace: "sdp-client-001", Username: "alice", Ready: true},
		{Index: 2, Namespace: "sdp-client-002", Username: "bob", Ready: false, Error: "handshake stale"},
	}
	summary := wireGuardObserveSummary(started, []WireGuardClientInstance{{Index: 1}, {Index: 2}}, health, health, 2, 2, 2, 10, keepalive)
	if got := intFromAny(summary["ready"]); got != 1 {
		t.Fatalf("ready=%d, want 1", got)
	}
	if got := intFromAny(summary["not_ready"]); got != 1 {
		t.Fatalf("not_ready=%d, want 1", got)
	}
	if got := len(summary["failure_samples"].([]map[string]any)); got != 1 {
		t.Fatalf("failure samples=%d, want 1", got)
	}
	if got := stringFromAny(summary["health_mode"]); got != "full" {
		t.Fatalf("health mode=%q, want full", got)
	}
	tokenKeepalive := mapFromAny(summary["token_keepalive"])
	byNamespace := mapFromAny(tokenKeepalive["by_namespace"])
	if got := intFromAny(mapFromAny(byNamespace["sdp-client-001"])["succeeded"]); got != 1 {
		t.Fatalf("client succeeded=%d, want 1", got)
	}
	if got := intFromAny(mapFromAny(byNamespace["sdp-client-002"])["failed"]); got != 1 {
		t.Fatalf("client failed=%d, want 1", got)
	}
	encoded, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "access_token") || strings.Contains(string(encoded), `"token":"`) {
		t.Fatalf("observe summary must not expose tokens: %s", encoded)
	}
}

func TestWireGuardObserveHealthSamplingRotatesAndCapsAutomaticSize(t *testing.T) {
	instances := make([]WireGuardClientInstance, 150)
	for i := range instances {
		instances[i].Index = i + 1
	}
	if got := wireGuardObserveHealthSampleSize(len(instances), 0); got != 64 {
		t.Fatalf("automatic sample size=%d, want 64", got)
	}
	first, next := wireGuardObserveHealthSample(instances, 0, 64)
	second, _ := wireGuardObserveHealthSample(instances, next, 64)
	if len(first) != 64 || len(second) != 64 {
		t.Fatalf("sample sizes=%d/%d, want 64/64", len(first), len(second))
	}
	if first[0].Index != 1 || first[63].Index != 64 || second[0].Index != 65 {
		t.Fatalf("unexpected rotation: first=%d..%d second=%d", first[0].Index, first[63].Index, second[0].Index)
	}
	if got := wireGuardObserveHealthSampleSize(80, 0); got != 80 {
		t.Fatalf("small pools should use full health scan, got %d", got)
	}
}

func TestWireGuardTokenKeepaliveLagUsesAverageAndPreservesEvidence(t *testing.T) {
	keepalive := &wireGuardTokenKeepaliveStats{Attempts: 4, LagMillis: 100, LagMaxMillis: 70, byNS: map[string]*wireGuardTokenClientKeepaliveStats{}}
	snapshot := keepalive.snapshot()
	if got := numberFromAny(snapshot["schedule_lag_ms"]); got != 25 {
		t.Fatalf("schedule_lag_ms = %v, want average 25", got)
	}
	if got := intFromAny(snapshot["schedule_lag_max_ms"]); got != 70 {
		t.Fatalf("schedule_lag_max_ms = %d, want 70", got)
	}
	if got := intFromAny(snapshot["schedule_lag_total_ms"]); got != 100 {
		t.Fatalf("schedule_lag_total_ms = %d, want 100", got)
	}
}

func TestWireGuardClientsRunAcceptsNestedBusinessStartPath(t *testing.T) {
	dir := t.TempDir()
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "done"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/business/start", strings.NewReader(`{}`))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code == http.StatusNotFound {
		t.Fatalf("nested business/start path should not be rejected as not found: %s", rec.Body.String())
	}
}

func TestWireGuardClientsRunStatusAcceptsBusinessJob(t *testing.T) {
	dir := t.TempDir()
	job := &jobrunner.Job{ID: "wg-business-1", Kind: "wireguard_business", OutputDir: dir, Status: "done", ExitCode: 0}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodGet, "/api/wireguard/clients/wg-business-1/status", nil)
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("business job status should be accepted, status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "wireguard clients job not found") {
		t.Fatalf("business job status should not use clients-only resolver: %s", rec.Body.String())
	}
}

func TestResolveWireGuardClientsJobRecoversFromDisk(t *testing.T) {
	workDir := t.TempDir()
	outputDir := filepath.Join(workDir, "wg-clients-recover", "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardClientInstances(outputDir, []WireGuardClientInstance{{
		Index:      1,
		Namespace:  "sdp-client-001",
		Interface:  "wg-sdp1",
		Address:    "10.11.112.136/32",
		AllowedIPs: "10.255.255.1/32",
	}})
	server := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}

	job, err := server.resolveWireGuardClientsJob("wg-clients-recover")
	if err != nil {
		t.Fatal(err)
	}
	if job.ID != "wg-clients-recover" || job.Kind != "wireguard_clients" || job.Status != "done" {
		t.Fatalf("unexpected recovered job: %+v", job)
	}
	if job.OutputDir != outputDir {
		t.Fatalf("output dir = %q", job.OutputDir)
	}
	if server.jobs[job.ID] == nil {
		t.Fatalf("recovered job was not registered")
	}
}

func TestWireGuardClientsCleanupRecoversJobFromDisk(t *testing.T) {
	if _, err := exec.LookPath("ip"); err != nil {
		t.Skip("requires Linux ip command to verify namespace cleanup")
	}
	workDir := t.TempDir()
	outputDir := filepath.Join(workDir, "wg-clients-cleanup", "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardClientInstances(outputDir, []WireGuardClientInstance{{
		Index:      1,
		Namespace:  "sdp-client-001",
		Interface:  "wg-sdp1",
		Address:    "10.11.112.136/32",
		AllowedIPs: "10.255.255.1/32",
	}})
	// 先登记一个池：cleanup 删完命名空间后它必须一起消失，否则页面上会一直
	// 看到一个“还在”的死池。
	writeWireGuardClientPoolMeta(outputDir, "wg-clients-cleanup", WireGuardClientsStartRequest{NamespacePrefix: "sdp-client"}, 1, 1, 1)
	if _, err := readWireGuardPoolMeta(outputDir); err != nil {
		t.Fatalf("pool meta should exist before cleanup: %v", err)
	}
	server := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-cleanup/cleanup", nil)
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var response struct {
		OK            bool `json:"ok"`
		Requested     int  `json:"requested"`
		AlreadyAbsent int  `json:"already_absent"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || response.Requested != 1 || response.AlreadyAbsent != 1 {
		t.Fatalf("unexpected cleanup response: %s", rec.Body.String())
	}
	job := server.jobs["wg-clients-cleanup"]
	if job == nil {
		t.Fatalf("expected recovered cleanup job")
	}
	if job.Status != "done" || job.ExitCode != 0 || job.Error != "" {
		t.Fatalf("cleanup should mark job done: %+v", job)
	}
	if _, err := readWireGuardPoolMeta(outputDir); err == nil {
		t.Fatalf("cleanup must remove pool_meta.json so the dead pool stops being advertised")
	}
}

// namespace 名不带池标识，清掉一个已经清理过的旧 job 时如果还按名字删，
// 会把后来新建的池的同名 namespace 一起删掉。meta 已经不在 = 这个池早就清理过，
// cleanup 必须是 no-op。
func TestWireGuardClientsCleanupSkipsStaleJobWithoutPoolMeta(t *testing.T) {
	workDir := t.TempDir()
	outputDir := filepath.Join(workDir, "wg-clients-stale", "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardClientInstances(outputDir, []WireGuardClientInstance{{
		Index:      1,
		Namespace:  "sdp-client-001",
		Interface:  "wg-sdp1",
		Address:    "10.11.112.136/32",
		AllowedIPs: "10.255.255.1/32",
	}})
	server := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-stale/cleanup", nil)
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var response struct {
		OK       bool   `json:"ok"`
		StaleJob bool   `json:"stale_job"`
		Deleted  int    `json:"deleted"`
		Failures []string `json:"failures"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if !response.OK || !response.StaleJob || response.Deleted != 0 || len(response.Failures) != 0 {
		t.Fatalf("stale cleanup must be a no-op, got: %s", rec.Body.String())
	}
}

func TestWireGuardClientsBusinessStartRecoversJobFromDisk(t *testing.T) {
	workDir := t.TempDir()
	outputDir := filepath.Join(workDir, "wg-clients-business", "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardClientInstances(outputDir, []WireGuardClientInstance{{
		Index:      1,
		Namespace:  "sdp-client-001",
		Interface:  "wg-sdp1",
		Address:    "10.11.112.136/32",
		AllowedIPs: "10.255.255.1/32",
	}})
	if err := os.WriteFile(filepath.Join(outputDir, "user_contexts.jsonl"), []byte(`{"username":"alice","control":{"token":"token","ipController":"127.0.0.1:1"}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	body := `{"scenario_content":"{\"interfaces\":[],\"scenarios\":[]}","duration":"1s","concurrency":1,"timeout":"1s"}`
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-business/business/start", strings.NewReader(body))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code == http.StatusNotFound {
		t.Fatalf("business/start should recover clients job instead of 404: %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "wireguard clients job not found") {
		t.Fatalf("business/start should not report missing recovered job: %s", rec.Body.String())
	}
}

func TestParseWireGuardTokenContext(t *testing.T) {
	raw := json.RawMessage(`{
		"user":"alice",
		"csv":{"username":"alice","ipPrivate":"172.11.3.16","ipPublic":"1.203.158.118","agentVersion":"V6.2.6_1","devId":"dev-1","osVersion":"Windows 11","osName":"Windows","os":"windows","devType":"1","devName":"pc","brand":"Windows","isRoot":"0","mac":"00:11"},
		"control":{"token":"token-1","ipController":"192.168.91.249:60001"}
	}`)

	ctx, err := parseWireGuardTokenContext(raw)
	if err != nil {
		t.Fatal(err)
	}
	if ctx.Username != "alice" || ctx.Token != "token-1" || ctx.Host != "192.168.91.249" || ctx.Port != "60001" {
		t.Fatalf("unexpected ctx: %+v", ctx)
	}
	risk := buildWireGuardRefreshRiskData(ctx)
	if risk["ipController"] != "192.168.91.249:60001" || risk["userId"] != "alice" {
		t.Fatalf("unexpected risk data: %#v", risk)
	}
}

func TestParseWireGuardTokenContextFallsBackToCSVControllerFields(t *testing.T) {
	raw := json.RawMessage(`{
		"user":"alice",
		"csv":{"username":"alice","NginxIP":"192.168.91.243","acePort":"60041"},
		"control":{"token":"token-1"}
	}`)

	ctx, err := parseWireGuardTokenContext(raw)
	if err != nil {
		t.Fatal(err)
	}
	if ctx.Host != "192.168.91.243" || ctx.Port != "60041" {
		t.Fatalf("unexpected fallback controller: %+v", ctx)
	}
}

func TestExpiredTokenRefreshErrorIsTerminal(t *testing.T) {
	cases := []struct {
		err  error
		want bool
	}{
		{errors.New("business code=1121B3044-1112B0103 msg=登录过期，请重新登录"), true},
		{errors.New("token expired"), true},
		{errors.New("HTTP 502: upstream unavailable"), false},
		{nil, false},
	}
	for _, tc := range cases {
		if got := isExpiredTokenRefreshError(tc.err); got != tc.want {
			t.Fatalf("isExpiredTokenRefreshError(%v)=%v, want %v", tc.err, got, tc.want)
		}
	}
}

func TestMergeWireGuardClientBusinessSummaries(t *testing.T) {
	merged := mergeWireGuardClientBusinessSummaries([]map[string]any{
		{
			"kind":             "business",
			"elapsed_sec":      10.0,
			"total_requests":   10,
			"successful_count": 9,
			"failed_count":     1,
			"business_interfaces": map[string]any{
				"pullApp": map[string]any{"count": 10, "success": 9, "fail": 1, "p95_ms": 20, "sent_bytes": 1000, "received_bytes": 2000},
			},
			"error_counter": map[string]any{"HTTP_500": 1},
			"capacity": map[string]any{
				"new_business_connections_per_sec_buckets": map[string]any{"100": 300, "101": 10},
				"connection_rate_basis":                    "successful_dials_one_second_bucket",
			},
		},
		{
			"kind":             "business",
			"elapsed_sec":      8.0,
			"total_requests":   5,
			"successful_count": 5,
			"failed_count":     0,
			"business_interfaces": map[string]any{
				"pullApp": map[string]any{"count": 5, "success": 5, "fail": 0, "p95_ms": 12, "sent_bytes": 500, "received_bytes": 1000},
			},
			"capacity": map[string]any{
				"new_business_connections_per_sec_buckets": map[string]any{"100": 480, "102": 600},
				"connection_rate_basis":                    "successful_dials_one_second_bucket",
			},
		},
	})

	if merged == nil || merged["kind"] != "business" {
		t.Fatalf("unexpected merged summary: %#v", merged)
	}
	if got := intFromAny(merged["total_requests"]); got != 15 {
		t.Fatalf("total_requests=%d", got)
	}
	if got := numberFromAny(merged["success_rate"]); got < 0.93 || got > 0.94 {
		t.Fatalf("success_rate=%f", got)
	}
	group := mapFromAny(mapFromAny(merged["business_interfaces"])["pullApp"])
	if intFromAny(group["count"]) != 15 || int64FromAny(group["sent_bytes"]) != 1500 || int64FromAny(group["p95_ms"]) != 20 {
		t.Fatalf("unexpected merged group: %#v", group)
	}
	capacity := mapFromAny(merged["capacity"])
	if got := numberFromAny(capacity["new_business_connections_per_sec_peak"]); got != 780 {
		t.Fatalf("same-second connection peak=%v, want 780", got)
	}
	if got := stringFromAny(capacity["connection_rate_basis"]); got != "successful_dials_one_second_bucket" {
		t.Fatalf("connection rate basis=%q", got)
	}
}

func TestHoldOpenConnectionPeakUsesOnlyOverlappingWindows(t *testing.T) {
	peak := holdOpenConnectionPeak([]any{
		map[string]any{"started_at_unix_ms": 100, "ended_at_unix_ms": 300, "connections": 60},
		map[string]any{"started_at_unix_ms": 200, "ended_at_unix_ms": 400, "connections": 60},
		map[string]any{"started_at_unix_ms": 400, "ended_at_unix_ms": 500, "connections": 20},
	})
	if peak != 120 {
		t.Fatalf("overlapping hold-open peak=%d, want 120", peak)
	}
}

func TestMergeWireGuardClientBusinessSummariesUsesHoldOpenWindows(t *testing.T) {
	merged := mergeWireGuardClientBusinessSummaries([]map[string]any{
		{"capacity": map[string]any{
			"connection_mode":                  "hold_open",
			"connection_peak_basis":            "overlapping_hold_open_windows",
			"max_business_tcp_tls_connections": 60,
			"hold_open_connection_windows": []any{
				map[string]any{"started_at_unix_ms": 100, "ended_at_unix_ms": 300, "connections": 60},
			},
		}},
		{"capacity": map[string]any{
			"connection_mode":                  "hold_open",
			"connection_peak_basis":            "overlapping_hold_open_windows",
			"max_business_tcp_tls_connections": 60,
			"hold_open_connection_windows": []any{
				map[string]any{"started_at_unix_ms": 200, "ended_at_unix_ms": 400, "connections": 60},
			},
		}},
	})
	if got := int64FromAny(mapFromAny(merged["capacity"])["max_business_tcp_tls_connections"]); got != 120 {
		t.Fatalf("merged hold-open peak=%d, want 120", got)
	}
	if got := stringFromAny(mapFromAny(merged["capacity"])["connection_peak_basis"]); got != "overlapping_hold_open_windows" {
		t.Fatalf("connection peak basis=%q", got)
	}
}

func TestApplyWireGuardDumpHealthParsesPeerLine(t *testing.T) {
	health := WireGuardClientHealth{
		NamespaceExists:   true,
		InterfaceExists:   true,
		AddressConfigured: true,
		RoutesConfigured:  2,
		Interface:         "wg-sdp1",
	}
	dump := "wg-sdp1\tprivate-key\tlocal-public\t51820\toff\n" +
		"wg-sdp1\tpeer-public\t(none)\t192.168.91.204:60002\t10.255.255.1/32,10.0.0.0/24\t1710000000\t12345\t67890\t25\n"

	applyWireGuardDumpHealth(&health, dump, "peer-public")
	health = finalizeWireGuardClientHealth(health)

	if health.Ready || !health.PeerConfigured {
		t.Fatalf("expected parsed peer with stale handshake to be unavailable: %+v", health)
	}
	if health.Endpoint != "192.168.91.204:60002" {
		t.Fatalf("endpoint = %q", health.Endpoint)
	}
	if health.LatestHandshakeUnix != 1710000000 {
		t.Fatalf("latest handshake = %d", health.LatestHandshakeUnix)
	}
	if health.TransferRxBytes != 12345 || health.TransferTxBytes != 67890 {
		t.Fatalf("transfer = %d/%d", health.TransferRxBytes, health.TransferTxBytes)
	}
	if health.PersistentKeepaliveSec != 25 {
		t.Fatalf("keepalive = %d", health.PersistentKeepaliveSec)
	}
}

func TestApplyWireGuardDumpHealthParsesInterfaceScopedPeerLine(t *testing.T) {
	health := WireGuardClientHealth{
		NamespaceExists:   true,
		InterfaceExists:   true,
		AddressConfigured: true,
		RoutesConfigured:  2,
		Interface:         "wg-sdp100",
	}
	dump := "private-key\tlocal-public\t34666\toff\n" +
		"gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=\t(none)\t192.168.91.243:60002\t10.255.255.1/32,192.153.0.33/32\t1710000000\t92\t180\t25\n"

	applyWireGuardDumpHealth(&health, dump, "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=")
	health = finalizeWireGuardClientHealth(health)

	if health.Ready || !health.PeerConfigured {
		t.Fatalf("expected parsed interface scoped peer with stale handshake to be unavailable: %+v", health)
	}
	if health.Endpoint != "192.168.91.243:60002" {
		t.Fatalf("endpoint = %q", health.Endpoint)
	}
	if health.TransferRxBytes != 92 || health.TransferTxBytes != 180 {
		t.Fatalf("transfer = %d/%d", health.TransferRxBytes, health.TransferTxBytes)
	}
}

func TestApplyWireGuardDumpHealthReportsObservedPeerMismatch(t *testing.T) {
	health := WireGuardClientHealth{
		NamespaceExists:       true,
		InterfaceExists:       true,
		AddressConfigured:     true,
		RoutesConfigured:      1,
		Interface:             "wg-sdp1",
		ExpectedPeerPublicKey: "expected-peer",
	}
	dump := "wg-sdp1\tprivate-key\tlocal-public\t51820\toff\n" +
		"wg-sdp1\tactual-peer\t(none)\t192.168.91.204:60002\t10.255.255.1/32\t0\t0\t0\t25\n"

	applyWireGuardDumpHealth(&health, dump, "expected-peer")
	health = finalizeWireGuardClientHealth(health)

	if health.PeerConfigured {
		t.Fatalf("peer should not match: %+v", health)
	}
	if len(health.ObservedPeerPublicKeys) != 1 || health.ObservedPeerPublicKeys[0] != "actual-peer" {
		t.Fatalf("observed peers = %#v", health.ObservedPeerPublicKeys)
	}
	if len(health.Warnings) == 0 || !strings.Contains(strings.Join(health.Warnings, "\n"), "peer 未匹配") {
		t.Fatalf("expected peer mismatch warning, got %#v", health.Warnings)
	}
}

func TestResolveWireGuardStatusJobReportsRestartInsteadOfLookingForClients(t *testing.T) {
	dir := t.TempDir()
	jobID := "wg-business-20260727-180213-35196"
	outputDir := filepath.Join(dir, jobID, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	s := &Server{workDir: dir, jobs: map[string]*jobrunner.Job{}}
	job, err := s.resolveWireGuardStatusJob(jobID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Kind != "wireguard_business" || job.Status != "failed" {
		t.Fatalf("unexpected recovered job: %+v", job)
	}
	if !strings.Contains(job.Error, "Agent restarted") || strings.Contains(job.Error, "clients.json") {
		t.Fatalf("restart error should be explicit, got %q", job.Error)
	}
}

func TestResolveWireGuardStatusJobRecoversCompletedBusinessSummary(t *testing.T) {
	dir := t.TempDir()
	jobID := "wg-business-20260727-180213-35196"
	outputDir := filepath.Join(dir, jobID, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outputDir, "summary.json"), []byte(`{"wireguard_clients_business":{"failed":0}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{workDir: dir, jobs: map[string]*jobrunner.Job{}}
	job, err := s.resolveWireGuardStatusJob(jobID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Kind != "wireguard_business" || job.Status != "done" || job.ExitCode != 0 {
		t.Fatalf("unexpected recovered completed job: %+v", job)
	}
}

func TestWireGuardBusinessWorkersAreBounded(t *testing.T) {
	if got := wireGuardBusinessWorkers(1500, 0); got != defaultWireGuardBusinessWorkers {
		t.Fatalf("default workers = %d, want %d", got, defaultWireGuardBusinessWorkers)
	}
	if got := wireGuardBusinessWorkers(1500, 1500); got != maxWireGuardBusinessWorkers {
		t.Fatalf("workers = %d, want %d", got, maxWireGuardBusinessWorkers)
	}
	if got := wireGuardBusinessWorkers(3, 16); got != 3 {
		t.Fatalf("workers = %d, want 3", got)
	}
	if got := wireGuardBusinessPlannedDurationSec("10s", 1000, 4); got != 2500 {
		t.Fatalf("planned duration = %d, want 2500", got)
	}
	if got := wireGuardBusinessPlannedDurationSec("invalid", 3, 2); got != 2 {
		t.Fatalf("fallback planned duration = %d, want 2", got)
	}
}

func TestNamespaceBusinessWorkerCountUsesSafeDefaultAnd128Cap(t *testing.T) {
	cases := []struct {
		clients, configured, want int
	}{
		{0, 128, 0},
		{1, 128, 1},
		{500, 64, 64},
		{500, 1, 1},
		{500, 0, defaultWireGuardBusinessWorkers},
		{500, 100, 100},
		{500, 128, 128},
		{500, 256, 128},
	}
	for _, tc := range cases {
		if got := namespaceBusinessWorkerCount(tc.clients, tc.configured); got != tc.want {
			t.Errorf("workers(%d,%d)=%d, want %d", tc.clients, tc.configured, got, tc.want)
		}
	}
}

func TestQueueDelayMillisUsesMicrosecondPrecision(t *testing.T) {
	if got := queueDelayMillis(2500, 2); got != 1.25 {
		t.Fatalf("queue delay average=%v, want 1.25ms", got)
	}
	if got := queueDelayMillis(2500, 0); got != 0 {
		t.Fatalf("empty queue delay=%v, want 0", got)
	}
}

func TestWriteWireGuardClientProgressUsesLatestCapacityReadyCount(t *testing.T) {
	dir := t.TempDir()
	writeWireGuardClientProgress(dir, 2, []WireGuardClientInstance{{Index: 1, Namespace: "sdp-client-001", PrivateKeyFile: "/tmp/secret.key"}, {Index: 2}}, 0, "", "manual", []map[string]any{
		{"planned_clients": 2, "created_clients": 2, "ready_clients": 2},
	})
	summary := readSummaryMap(filepath.Join(dir, "live_summary.json"))
	if got := intFromAny(summary["ready_clients"]); got != 2 {
		t.Fatalf("ready_clients = %d, want 2", got)
	}
	clients, _ := summary["clients"].([]any)
	if len(clients) != 2 {
		t.Fatalf("clients = %d, want 2", len(clients))
	}
	first, _ := clients[0].(map[string]any)
	if _, ok := first["private_key_file"]; ok {
		t.Fatal("live progress must not include private key paths")
	}
	if first["namespace"] != "sdp-client-001" {
		t.Fatalf("namespace = %v", first["namespace"])
	}
	plain := t.TempDir()
	writeWireGuardClientProgress(plain, 2, []WireGuardClientInstance{{Index: 1, Namespace: "sdp-client-001"}}, 0, "", "manual", nil)
	live := readSummaryMap(filepath.Join(plain, "live_summary.json"))
	if got := intFromAny(live["ready_clients"]); got != 1 {
		t.Fatalf("ready_clients without capacity steps = %d, want created count 1", got)
	}
	rows, _ := live["clients"].([]any)
	row, _ := rows[0].(map[string]any)
	if row["ready"] != true {
		t.Fatalf("created client ready = %v, want true", row["ready"])
	}
}

func TestBuildWireGuardClientInstancesWithWeakNetwork(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := ""
	for i := 1; i <= 10; i++ {
		content += `{"username":"u` + string(rune('0'+i)) + `","devId":"dev","wireguard":{"private_key":"priv` + string(rune('0'+i)) + `","endpoint":"192.168.1.1:51820","address":"10.0.0.` + string(rune('0'+i)) + `/32","allowed_ips":"10.0.0.0/24"}}` + "\n"
	}
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 10)
	if err != nil {
		t.Fatal(err)
	}
	req := WireGuardClientsStartRequest{
		ClientCount:              10,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		WeakNetworkRatio:         0.3, // 30% weak network
		WeakNetworkDelayMs:       50,
		WeakNetworkJitterMs:      15,
		WeakNetworkLossPercent:   2.5,
		WeakNetworkRateKbps:      800,
	}
	instances, err := buildWireGuardClientInstances(contexts, req, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(instances) != 10 {
		t.Fatalf("expected 10 instances, got %d", len(instances))
	}
	weakCount := 0
	for _, inst := range instances {
		if inst.WeakNetwork != nil && inst.WeakNetwork.Enabled {
			weakCount++
			if inst.WeakNetwork.DelayMs != 50 || inst.WeakNetwork.LossPercent != 2.5 {
				t.Fatalf("unexpected weak profile in instance: %+v", inst.WeakNetwork)
			}
		}
	}
	if weakCount == 0 || weakCount > 6 {
		t.Fatalf("expected around 3 weak network instances for ratio 0.3, got %d", weakCount)
	}
}

func TestBuildNetemTcCommand(t *testing.T) {
	profile := &WeakNetworkProfile{
		Enabled:     true,
		DelayMs:     60,
		JitterMs:    20,
		LossPercent: 3.5,
		RateKbps:    1000,
	}
	cmd := buildNetemTcCommand("sdp-ns-1", "wg0", profile)
	expected := "ip netns exec sdp-ns-1 tc qdisc add dev wg0 root netem delay 60ms 20ms loss 3.50% rate 1000kbit"
	if strings.Join(cmd, " ") != expected {
		t.Fatalf("expected %q, got %q", expected, strings.Join(cmd, " "))
	}
}

func TestCreateWireGuardClientInstanceAppliesTcNetemAndUnderlay(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	var executedCommands []string
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		cmdStr := name + " " + strings.Join(args, " ")
		executedCommands = append(executedCommands, cmdStr)
		// The underlay setup asks the routing table which interface reaches
		// the WireGuard endpoint; answer like the kernel would.
		if name == "ip" && len(args) >= 2 && args[0] == "route" {
			return "192.168.91.243 via 192.168.91.1 dev ens32 src 192.168.91.201 uid 0", nil
		}
		// The masquerade rule is probed with -C before being appended;
		// report it absent so the append is exercised.
		if name == "iptables" && strings.Contains(strings.Join(args, " "), " -C ") {
			return "", os.ErrNotExist
		}
		return "", nil
	}

	dir := t.TempDir()
	confPath := filepath.Join(dir, "wg0.conf")
	if err := os.WriteFile(confPath, []byte("[Interface]\nPrivateKey = testkey\n"), 0600); err != nil {
		t.Fatal(err)
	}

	inst := WireGuardClientInstance{
		Index:          1,
		Namespace:      "sdp-test-ns",
		Interface:      "wg-test",
		Endpoint:       "192.168.91.243:60002",
		PrivateKeyFile: confPath,
		// Pin the implementation: this test asserts tc netem + underlay
		// wiring, not mode resolution. "auto" now probes the kernel and
		// would fall back to wireguard-go, which is covered separately.
		WireGuardMode: "kernel",
		WeakNetwork: &WeakNetworkProfile{
			Enabled:     true,
			DelayMs:     50,
			JitterMs:    10,
			LossPercent: 2.0,
			RateKbps:    1000,
		},
	}

	job := &jobrunner.Job{ID: "test-job", OutputDir: dir}
	err := createWireGuardClientInstance(job, &inst, false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	hostVeth, nsVeth := wireGuardUnderlayVethNames("sdp-test-ns")
	expectedTc := "ip netns exec sdp-test-ns tc qdisc add dev wg-test root netem delay 50ms 10ms loss 2.00% rate 1000kbit"
	expected := []string{
		expectedTc,
		"ip link add " + hostVeth + " type veth peer name " + nsVeth,
		"ip link set " + nsVeth + " netns sdp-test-ns",
		"ip netns exec sdp-test-ns ip route replace default via 10.253.0.1 dev " + nsVeth + " table " + wireGuardUnderlayRouteTable,
		"ip netns exec sdp-test-ns ip rule add fwmark " + wireGuardUnderlayFwMark + " lookup " + wireGuardUnderlayRouteTable + " priority " + wireGuardUnderlayRulePriority,
		"ip netns exec sdp-test-ns wg set wg-test fwmark " + wireGuardUnderlayFwMark,
		"sysctl -q -w net.ipv4.ip_forward=1",
		"iptables " + strings.Join(wireGuardIptablesArgs("-t", "nat", "-A", "POSTROUTING", "-s", wireGuardUnderlayNet, "-o", "ens32", "-j", "MASQUERADE"), " "),
	}
	for _, want := range expected {
		var found bool
		for _, cmd := range executedCommands {
			if cmd == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("command %q was not executed! Executed commands: %v", want, executedCommands)
		}
	}
}

func TestNamespaceBusinessAuditRecordIncludesComplianceFields(t *testing.T) {
	record := namespaceBusinessAuditRecord(namespaceBusinessMetric{
		ClientIdx:       3,
		Namespace:       "sdp-client-003",
		User:            "alice",
		Scenario:        "连通与策略验收巡检",
		Interface:       "反向越权阻断探测",
		Target:          "https://forbidden.example.test/health",
		Audit:           true,
		AuditTargetType: "blocked",
		AuditExpected:   "应阻断（401/403/404/502/503/504）",
		Success:         true,
		StatusCode:      403,
		LatencyMs:       12,
	})

	if record["passed"] != true || record["audit"] != true {
		t.Fatalf("audit pass flags = %#v", record)
	}
	if record["http_status"] != 403 || record["status"] != "HTTP 403" {
		t.Fatalf("audit HTTP status = %#v", record)
	}
	if record["target_type"] != "blocked" || record["url"] != "https://forbidden.example.test/health" {
		t.Fatalf("audit target fields = %#v", record)
	}
}

func TestStopActiveWireGuardObserveJobs(t *testing.T) {
	s := &Server{
		jobs: map[string]*jobrunner.Job{
			"obs-1": {ID: "obs-1", Status: "running", Kind: "wireguard_observe"},
			"obs-2": {ID: "obs-2", Status: "running", Kind: "wireguard_observe"},
			"cli-1": {ID: "cli-1", Status: "running", Kind: "wireguard_clients"},
		},
	}
	stopped := s.stopActiveWireGuardObserveJobs("obs-2")
	if stopped != 1 {
		t.Fatalf("stopped = %d, want 1", stopped)
	}
	if s.jobs["obs-1"].Status != "stopping" {
		t.Fatalf("obs-1 status = %s, want stopping", s.jobs["obs-1"].Status)
	}
	if s.jobs["obs-2"].Status != "running" {
		t.Fatalf("obs-2 status = %s, want running", s.jobs["obs-2"].Status)
	}
	if s.jobs["cli-1"].Status != "running" {
		t.Fatalf("cli-1 status = %s, want running", s.jobs["cli-1"].Status)
	}

	stoppedAll := s.stopActiveWireGuardObserveJobs("")
	if stoppedAll != 1 {
		t.Fatalf("stoppedAll = %d, want 1", stoppedAll)
	}
	if s.jobs["obs-2"].Status != "stopping" {
		t.Fatalf("obs-2 status = %s, want stopping", s.jobs["obs-2"].Status)
	}
}

func TestStopActiveWireGuardObserveJobsForParentKeepsSiblingPools(t *testing.T) {
	// One Agent regularly hosts several client pools; starting an observation for
	// one pool must not revoke another pool's running observation (that revoked the
	// pool under test within milliseconds and froze its token keepalive at
	// attempts=0, leaving the client list stuck on the creation-phase snapshot).
	s := &Server{
		jobs: map[string]*jobrunner.Job{
			"obs-poolA": {ID: "obs-poolA", Status: "running", Kind: "wireguard_observe", ParentJobID: "pool-a"},
			"obs-poolB": {ID: "obs-poolB", Status: "running", Kind: "wireguard_observe", ParentJobID: "pool-b"},
			"cli-poolA": {ID: "cli-poolA", Status: "done", Kind: "wireguard_clients"},
		},
	}
	stopped := s.stopActiveWireGuardObserveJobsForParent("pool-b")
	if stopped != 1 {
		t.Fatalf("stopped = %d, want 1", stopped)
	}
	if s.jobs["obs-poolA"].Status != "running" {
		t.Fatalf("sibling pool observation must survive, got %s", s.jobs["obs-poolA"].Status)
	}
	if s.jobs["obs-poolB"].Status != "stopping" {
		t.Fatalf("same-pool observation = %s, want stopping", s.jobs["obs-poolB"].Status)
	}

	// Re-observing the same pool stays idempotent: it replaces its own previous
	// observation instead of stacking a second one.
	s.jobs["obs-poolB"].Status = "running"
	stopped = s.stopActiveWireGuardObserveJobsForParent("pool-b")
	if stopped != 1 {
		t.Fatalf("re-observe stopped = %d, want 1", stopped)
	}
	if got := s.stopActiveWireGuardObserveJobsForParent(""); got != 0 {
		t.Fatalf("empty parent stopped = %d, want 0", got)
	}
}

func TestWireGuardPoolMetaTTLRules(t *testing.T) {
	if got := normalizeWireGuardPoolTTLHours(0); got != defaultWireGuardPoolTTLHours {
		t.Fatalf("default ttl = %v, want %v", got, defaultWireGuardPoolTTLHours)
	}
	if got := normalizeWireGuardPoolTTLHours(100); got != 24 {
		t.Fatalf("clamped ttl = %v, want 24", got)
	}
	fresh := &WireGuardClientPoolMeta{PoolID: "p1", CreatedAt: time.Now(), TTLHours: 2}
	if fresh.expired(time.Now()) {
		t.Fatal("fresh pool must not be expired")
	}
	stale := &WireGuardClientPoolMeta{PoolID: "p2", CreatedAt: time.Now().Add(-3 * time.Hour), TTLHours: 2}
	if !stale.expired(time.Now()) {
		t.Fatal("3h-old pool with 2h ttl must be expired")
	}
	// 复用续期：创建已 3h，但 10 分钟前刚被 touch 过 → 不能过期（GUI 承诺「每次复用自动续期」）。
	reused := &WireGuardClientPoolMeta{PoolID: "p3", CreatedAt: time.Now().Add(-3 * time.Hour), LastUsedAt: time.Now().Add(-10 * time.Minute), TTLHours: 2}
	if reused.expired(time.Now()) {
		t.Fatal("pool reused 10min ago must not be expired despite its age")
	}
	// 忘记复用：最后使用也在 3h 前 → 过期，后台回收兜底仍然生效。
	idle := &WireGuardClientPoolMeta{PoolID: "p4", CreatedAt: time.Now().Add(-6 * time.Hour), LastUsedAt: time.Now().Add(-3 * time.Hour), TTLHours: 2}
	if !idle.expired(time.Now()) {
		t.Fatal("pool idle past its ttl must be expired even with LastUsedAt set")
	}
}

func TestWireGuardPoolMetaRoundTrip(t *testing.T) {
	dir := t.TempDir()
	meta := &WireGuardClientPoolMeta{PoolID: "pool-1", ClientsJobID: "wg-clients-1", ClientCount: 10, ReadyClients: 9, CreatedAt: time.Now(), LastUsedAt: time.Now(), TTLHours: 2}
	writeWireGuardPoolMeta(dir, meta)
	loaded, err := readWireGuardPoolMeta(dir)
	if err != nil || loaded.PoolID != "pool-1" || loaded.ReadyClients != 9 {
		t.Fatalf("round trip failed: %+v err=%v", loaded, err)
	}
	before := loaded.LastUsedAt
	touched, err := touchWireGuardPoolMeta(dir, 4)
	if err != nil || touched.TTLHours != 4 || touched.LastUsedAt.Before(before.Add(-time.Minute)) {
		t.Fatalf("touch failed: %+v err=%v", touched, err)
	}
}

func TestKeepaliveTaskIndexUsesInstanceIndex(t *testing.T) {
	job := &jobrunner.Job{ID: "keepalive-index", LogMode: "quiet"}
	instances := []WireGuardClientInstance{
		{Index: 5, Namespace: "sdp-client-005"},
		{Index: 9, Namespace: "sdp-client-009"},
	}
	contexts := []json.RawMessage{
		json.RawMessage(`{"username":"u5","token":"t5","controller":"10.0.0.1:443"}`),
		json.RawMessage(`{"username":"u9","token":"t9","controller":"10.0.0.1:443"}`),
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	stats := startWireGuardTokenKeepaliveDeferred(job, instances, contexts, 20, false, true, stop, &wg, nil)
	if stats == nil {
		t.Fatal("keepalive stats must not be nil")
	}
	defer func() { close(stop); wg.Wait() }()
	if !stats.hasTask(5, "sdp-client-005") || !stats.hasTask(9, "sdp-client-009") {
		t.Fatal("tasks must be keyed by instance index, not slice position")
	}
	stats.activate(5)
	if !stats.byIndex[5].active.Load() {
		t.Fatal("activate(5) must activate the instance-indexed task")
	}
	if !stats.activateByNamespace("sdp-client-009") || !stats.byIndex[9].active.Load() {
		t.Fatal("activateByNamespace must activate the matching task")
	}
}

// 页面上的 Token 续存状态直接读 snapshot 里的 phase。真机上 500 个客户端
// 全部激活、续存全部成功，phase 却卡在 "creating"，页面就一直显示"创建期
// 已结束，等待稳态保活启动"。phase 必须由所有任务是否激活派生：全部激活即
// steady，否则 creating。
func TestKeepalivePhaseDerivesFromTaskActivation(t *testing.T) {
	job := &jobrunner.Job{ID: "keepalive-phase", LogMode: "quiet"}
	instances := []WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-client-001"},
		{Index: 2, Namespace: "sdp-client-002"},
	}
	contexts := []json.RawMessage{
		json.RawMessage(`{"username":"u1","token":"t1","controller":"10.0.0.1:443"}`),
		json.RawMessage(`{"username":"u2","token":"t2","controller":"10.0.0.1:443"}`),
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	stats := startWireGuardTokenKeepaliveDeferred(job, instances, contexts, 20, false, true, stop, &wg, nil)
	if stats == nil {
		t.Fatal("keepalive stats must not be nil")
	}
	defer func() { close(stop); wg.Wait() }()

	if phase := stats.currentPhase(); phase != "creating" {
		t.Fatalf("deferred keepalive with unactivated tasks must read creating, got %q", phase)
	}
	stats.activate(1)
	if phase := stats.currentPhase(); phase != "creating" {
		t.Fatalf("one task still pending, phase must stay creating, got %q", phase)
	}
	stats.activate(2)
	if phase := stats.currentPhase(); phase != "steady" {
		t.Fatalf("all tasks active must flip phase to steady, got %q", phase)
	}
	if phase, _ := stats.snapshot()["phase"].(string); phase != "steady" {
		t.Fatalf("snapshot must expose the derived phase, got %v", stats.snapshot()["phase"])
	}
}

func TestCreationKeepaliveForwardsInsecureTLS(t *testing.T) {
	originalRefresh := refreshWireGuardTokenInNamespaceFn
	defer func() { refreshWireGuardTokenInNamespaceFn = originalRefresh }()
	var mu sync.Mutex
	var gotInsecure []bool
	refreshWireGuardTokenInNamespaceFn = func(_ string, _ wireGuardTokenContext, insecureTLS bool) (string, error) {
		mu.Lock()
		gotInsecure = append(gotInsecure, insecureTLS)
		mu.Unlock()
		return "", nil
	}

	job := &jobrunner.Job{ID: "keepalive-insecure", LogMode: "quiet", OutputDir: t.TempDir()}
	instances := []WireGuardClientInstance{{Index: 1, Namespace: "sdp-client-001"}}
	contexts := []json.RawMessage{
		json.RawMessage(`{"username":"alice","token":"t1","controller":"10.0.0.1:443"}`),
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	stats := startWireGuardTokenKeepaliveDeferred(job, instances, contexts, 1, true, true, stop, &wg, nil)
	if stats == nil {
		t.Fatal("keepalive stats must not be nil")
	}
	stats.activate(1)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		seen := append([]bool(nil), gotInsecure...)
		mu.Unlock()
		if len(seen) > 0 {
			close(stop)
			wg.Wait()
			if !seen[0] {
				t.Fatal("creation keepalive must forward insecure_tls=true to refreshToken")
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stop)
	wg.Wait()
	t.Fatal("creation keepalive never invoked refreshToken")
}

func TestDeferredKeepaliveActivatesIndependentOfProgressThrottle(t *testing.T) {
	job := &jobrunner.Job{ID: "keepalive-throttle", LogMode: "quiet", OutputDir: t.TempDir()}
	instances := []WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-client-001"},
		{Index: 2, Namespace: "sdp-client-002"},
	}
	contexts := []json.RawMessage{
		json.RawMessage(`{"username":"u1","token":"t1","controller":"10.0.0.1:443"}`),
		json.RawMessage(`{"username":"u2","token":"t2","controller":"10.0.0.1:443"}`),
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	stats := startWireGuardTokenKeepaliveDeferred(job, instances, contexts, 20, false, true, stop, &wg, nil)
	if stats == nil {
		t.Fatal("keepalive stats must not be nil")
	}
	defer func() { close(stop); wg.Wait() }()

	lastLiveWrite := time.Now()
	activateCreated := func(batch []WireGuardClientInstance) {
		for _, inst := range batch {
			stats.activate(inst.Index)
		}
	}
	// Mirrors the creation progress callback: activation runs before the
	// 1s live-summary throttle so a final sub-second batch still starts.
	for _, batch := range [][]WireGuardClientInstance{
		{instances[0]},
		{instances[0], instances[1]},
	} {
		activateCreated(batch)
		if time.Since(lastLiveWrite) < time.Second {
			continue
		}
		lastLiveWrite = time.Now()
	}
	if !stats.byIndex[1].active.Load() || !stats.byIndex[2].active.Load() {
		t.Fatal("every created client must activate keepalive even when progress writes are throttled")
	}
	snapshot := stats.snapshot()
	byNS := mapFromAny(snapshot["by_namespace"])
	if len(byNS) != 2 {
		t.Fatalf("by_namespace size = %d, want 2", len(byNS))
	}
	// 全部客户端都激活了，phase 必须已经是 steady：否则页面会在所有客户端
	// 实际上线后仍然显示"创建期已结束，等待稳态保活启动"。
	if stringFromAny(snapshot["phase"]) != "steady" {
		t.Fatalf("phase = %v, want steady once every client is activated", snapshot["phase"])
	}
}

func TestSweepExpiredWireGuardPools(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()
	// `ip netns list` reports nothing: the namespaces are already gone, which
	// is the cleanest success path (already-absent) on any OS.
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		if name == "ip" {
			return "", nil
		}
		return "", fmt.Errorf("unexpected command %s", name)
	}

	workDir := t.TempDir()
	mkPool := func(jobID string, age time.Duration, namespace string) {
		outDir := filepath.Join(workDir, jobID, "output")
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			t.Fatal(err)
		}
		writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{PoolID: "pool-" + jobID, ClientsJobID: jobID, NamespacePrefix: "sdp-test", CreatedAt: time.Now().Add(-age), LastUsedAt: time.Now().Add(-age), TTLHours: 2})
		writeWireGuardClientInstances(outDir, []WireGuardClientInstance{{Index: 1, Namespace: namespace, Interface: "wg-test1"}})
	}
	mkPool("wg-clients-fresh", 30*time.Minute, "sdp-test-fresh-001")
	mkPool("wg-clients-stale", 3*time.Hour, "sdp-test-stale-001")
	s := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	if got := s.sweepExpiredWireGuardPools(); got != 1 {
		t.Fatalf("swept = %d, want 1", got)
	}
	if _, err := readWireGuardPoolMeta(filepath.Join(workDir, "wg-clients-stale", "output")); err == nil {
		t.Fatal("stale pool meta should be removed")
	}
	if _, err := readWireGuardPoolMeta(filepath.Join(workDir, "wg-clients-fresh", "output")); err != nil {
		t.Fatalf("fresh pool meta should survive: %v", err)
	}
}

func TestSweepExpiredWireGuardPoolsKeepsMetaOnCleanupFailure(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	workDir := t.TempDir()
	outDir := filepath.Join(workDir, "wg-clients-fail", "output")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{PoolID: "pool-fail", ClientsJobID: "wg-clients-fail", NamespacePrefix: "sdp-fail", CreatedAt: time.Now().Add(-3 * time.Hour), LastUsedAt: time.Now().Add(-3 * time.Hour), TTLHours: 2})
	writeWireGuardClientInstances(outDir, []WireGuardClientInstance{{Index: 1, Namespace: "sdp-fail-001", Interface: "wg-fail1"}})

	// The namespace exists but deleting it fails: the sweep must keep the
	// meta instead of dropping the only record that allows a retry.
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "netns list") {
			return "sdp-fail-001\n", nil
		}
		if strings.Contains(joined, "netns delete") {
			return "", errors.New("netlink busy")
		}
		return "", nil
	}
	s := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	if got := s.sweepExpiredWireGuardPools(); got != 0 {
		t.Fatalf("swept = %d, want 0 while cleanup fails", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err != nil {
		t.Fatalf("meta must survive a failed sweep for retry: %v", err)
	}

	// Once deletion works, the next sweep converges and reclaims the pool.
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		return "", nil
	}
	if got := s.sweepExpiredWireGuardPools(); got != 1 {
		t.Fatalf("swept = %d, want 1 after cleanup recovers", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err == nil {
		t.Fatal("meta should be gone once cleanup succeeds")
	}
}

func TestSweepExpiredWireGuardPoolsSkipsRunningJob(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		return "", nil
	}

	workDir := t.TempDir()
	outDir := filepath.Join(workDir, "wg-clients-run", "output")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{PoolID: "pool-run", ClientsJobID: "wg-clients-run", NamespacePrefix: "sdp-run", CreatedAt: time.Now().Add(-3 * time.Hour), LastUsedAt: time.Now().Add(-3 * time.Hour), TTLHours: 2})
	writeWireGuardClientInstances(outDir, []WireGuardClientInstance{{Index: 1, Namespace: "sdp-run-001", Interface: "wg-run1"}})

	s := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{
		"wg-clients-run": {ID: "wg-clients-run", Kind: "wireguard_clients", Status: "running", OutputDir: outDir, LogMode: "quiet"},
	}}
	if got := s.sweepExpiredWireGuardPools(); got != 0 {
		t.Fatalf("swept = %d, want 0 while the pool job is running", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err != nil {
		t.Fatalf("meta of a running pool must survive: %v", err)
	}
	s.jobs["wg-clients-run"].Status = "done"
	if got := s.sweepExpiredWireGuardPools(); got != 1 {
		t.Fatalf("swept = %d, want 1 after the job finished", got)
	}
}

func TestSweepExpiredWireGuardPoolsKeepsLivePoolNamespaces(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	var deleted []string
	jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "netns list") {
			return "sdp-share-003\n", nil
		}
		if strings.Contains(joined, "netns delete") {
			deleted = append(deleted, args[len(args)-1])
		}
		return "", nil
	}

	workDir := t.TempDir()
	mkPool := func(jobID string, age time.Duration, namespaces []string) {
		outDir := filepath.Join(workDir, jobID, "output")
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			t.Fatal(err)
		}
		writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{PoolID: "pool-" + jobID, ClientsJobID: jobID, NamespacePrefix: "sdp-share", CreatedAt: time.Now().Add(-age), LastUsedAt: time.Now().Add(-age), TTLHours: 2})
		instances := make([]WireGuardClientInstance, 0, len(namespaces))
		for i, ns := range namespaces {
			instances = append(instances, WireGuardClientInstance{Index: i + 1, Namespace: ns, Interface: "wg-" + ns})
		}
		writeWireGuardClientInstances(outDir, instances)
	}
	// Pools created with the same namespace_prefix share sdp-share-NNN names:
	// when the old pool expires, the live pool still owns 001/002.
	mkPool("wg-clients-old", 3*time.Hour, []string{"sdp-share-001", "sdp-share-002", "sdp-share-003"})
	mkPool("wg-clients-new", 10*time.Minute, []string{"sdp-share-001", "sdp-share-002"})

	s := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	if got := s.sweepExpiredWireGuardPools(); got != 1 {
		t.Fatalf("swept = %d, want 1", got)
	}
	if len(deleted) != 1 || deleted[0] != "sdp-share-003" {
		t.Fatalf("deleted = %v, want only the abandoned [sdp-share-003]", deleted)
	}
	if _, err := readWireGuardPoolMeta(filepath.Join(workDir, "wg-clients-new", "output")); err != nil {
		t.Fatalf("live pool meta must survive: %v", err)
	}
	if _, err := readWireGuardPoolMeta(filepath.Join(workDir, "wg-clients-old", "output")); err == nil {
		t.Fatal("expired pool meta should be removed")
	}
}

func TestReclaimStaleWireGuardPoolsKeepsUnhandshakedLivePool(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	newServer := func(t *testing.T, withInterface bool) (*Server, string, *[]string) {
		t.Helper()
		deleted := &[]string{}
		jobrunner.CommandOutputWithTimeoutFn = func(timeout time.Duration, name string, args ...string) (string, error) {
			joined := strings.Join(args, " ")
			if strings.Contains(joined, "netns list") {
				return "sdp-fresh-001", nil
			}
			if strings.Contains(joined, "wg show interfaces") {
				if withInterface {
					return "wg-pool1", nil
				}
				return "", nil
			}
			if strings.Contains(joined, "netns delete") {
				*deleted = append(*deleted, args[len(args)-1])
			}
			return "", nil
		}
		workDir := t.TempDir()
		outDir := filepath.Join(workDir, "wg-clients-fresh", "output")
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			t.Fatal(err)
		}
		now := time.Now()
		writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{
			PoolID:          "pool-fresh",
			ClientsJobID:    "wg-clients-fresh",
			NamespacePrefix: "sdp-fresh",
			ClientCount:     1,
			ReadyClients:    0,
			CreatedAt:       now,
			LastUsedAt:      now,
			TTLHours:        2,
		})
		writeWireGuardClientInstances(outDir, []WireGuardClientInstance{{Index: 1, Namespace: "sdp-fresh-001", Interface: "wg-pool1"}})
		return &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}, outDir, deleted
	}

	// ready_clients=0 is the normal state before the first handshake. A live
	// pool must survive the minute-level sweeper in that window.
	s, outDir, deleted := newServer(t, true)
	if got := s.reclaimStaleWireGuardPools(); got != 0 {
		t.Fatalf("reclaimed = %d, want 0 for live but unhandshaked pool", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err != nil {
		t.Fatalf("fresh pool meta must survive: %v", err)
	}
	if len(*deleted) != 0 {
		t.Fatalf("deleted namespaces = %v, want none", *deleted)
	}

	// A pool whose interfaces are gone is still reclaimed.
	s, outDir, deleted = newServer(t, false)
	if got := s.reclaimStaleWireGuardPools(); got != 1 {
		t.Fatalf("reclaimed = %d, want 1 for dead pool", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err == nil {
		t.Fatal("dead pool meta should be removed")
	}
	if len(*deleted) != 1 || (*deleted)[0] != "sdp-fresh-001" {
		t.Fatalf("deleted namespaces = %v, want [sdp-fresh-001]", *deleted)
	}
}
func TestSweepExpiredWireGuardPoolsKeepsMetaWhenClientsMissing(t *testing.T) {
	workDir := t.TempDir()
	outDir := filepath.Join(workDir, "wg-clients-noclients", "output")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeWireGuardPoolMeta(outDir, &WireGuardClientPoolMeta{PoolID: "pool-noclients", ClientsJobID: "wg-clients-noclients", NamespacePrefix: "sdp-none", CreatedAt: time.Now().Add(-3 * time.Hour), LastUsedAt: time.Now().Add(-3 * time.Hour), TTLHours: 2})

	s := &Server{workDir: workDir, jobs: map[string]*jobrunner.Job{}}
	if got := s.sweepExpiredWireGuardPools(); got != 0 {
		t.Fatalf("swept = %d, want 0 when the client list is unreadable", got)
	}
	if _, err := readWireGuardPoolMeta(outDir); err != nil {
		t.Fatalf("meta must be kept so the sweep can retry: %v", err)
	}
}

func TestWireGuardLoginInNamespaceIssuesAuthChain(t *testing.T) {
	originalRequest := wireGuardLoginRequestFn
	defer func() { wireGuardLoginRequestFn = originalRequest }()

	type call struct {
		path      string
		body      map[string]any
		insecure  bool
		namespace string
	}
	var calls []call
	wireGuardLoginRequestFn = func(namespace, _, target string, _ map[string]string, body []byte, insecureTLS bool, _ time.Duration) ([]byte, int, error) {
		decoded := map[string]any{}
		if err := json.Unmarshal(body, &decoded); err != nil {
			return nil, 0, err
		}
		calls = append(calls, call{path: target, body: decoded, insecure: insecureTLS, namespace: namespace})
		switch len(calls) {
		case 1:
			return []byte(`{"code":"0"}`), http.StatusOK, nil
		case 2:
			return []byte(`{"code":"0","data":{"preTicket":"pre-ticket-1"}}`), http.StatusOK, nil
		default:
			return []byte(`{"code":"0","data":{"token":"fresh-login-token"}}`), http.StatusOK, nil
		}
	}

	ctx := wireGuardTokenContext{
		Username: "alice",
		Host:     "sdp.example.com",
		Port:     "8443",
		Data: map[string]string{
			"code":            "Trusfort@20151010",
			"authType":        "PASSWORD",
			"isSecondAuth":    "false",
			"sessionId":       "session-1",
			"cpuArchitecture": "x86_64",
			"brandName":       "Kylin",
			"brandModel":      "V10",
		},
	}
	token, err := wireGuardLoginInNamespace("ns-1", ctx, true)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	if token != "fresh-login-token" {
		t.Fatalf("token = %q, want fresh-login-token", token)
	}
	wantPaths := []string{
		"https://sdp.example.com:8443/controller/authn/authInfo",
		"https://sdp.example.com:8443/controller/authn/mfa",
		"https://sdp.example.com:8443/controller/authn/login",
	}
	if len(calls) != len(wantPaths) {
		t.Fatalf("calls = %d, want %d", len(calls), len(wantPaths))
	}
	for i, want := range wantPaths {
		if calls[i].path != want {
			t.Fatalf("call %d path = %s, want %s", i, calls[i].path, want)
		}
		if !calls[i].insecure {
			t.Fatalf("call %d did not forward insecureTLS", i)
		}
		if calls[i].namespace != "ns-1" {
			t.Fatalf("call %d namespace = %q, want ns-1", i, calls[i].namespace)
		}
	}
	principal := stringFromAny(mapFromAny(calls[1].body["extData"])["principal"])
	if principal != "alice" {
		t.Fatalf("mfa principal = %q, want alice", principal)
	}
	loginExt := mapFromAny(calls[2].body["extData"])
	authn := mapFromAny(loginExt["authn"])
	if got := stringFromAny(mapFromAny(authn["credentials"])["code"]); got != "Trusfort@20151010" {
		t.Fatalf("login credentials.code = %q", got)
	}
	if got := stringFromAny(authn["preTicket"]); got != "pre-ticket-1" {
		t.Fatalf("login preTicket = %q", got)
	}
	if got := stringFromAny(authn["authType"]); got != "PASSWORD" {
		t.Fatalf("login authType = %q", got)
	}
	if loginExt["isSecondAuth"] != false {
		t.Fatalf("isSecondAuth = %#v, want false", loginExt["isSecondAuth"])
	}
}

func TestWireGuardLoginRejectsMissingCredential(t *testing.T) {
	_, err := wireGuardLoginInNamespace("ns-1", wireGuardTokenContext{Username: "alice", Host: "h", Port: "1", Data: map[string]string{}}, true)
	if err == nil || !strings.Contains(err.Error(), "credential") {
		t.Fatalf("err = %v, want credential rejection", err)
	}
	_, err = wireGuardLoginInNamespace("ns-1", wireGuardTokenContext{Username: "alice", Data: map[string]string{"code": "x"}}, true)
	if err == nil || !strings.Contains(err.Error(), "host/port") {
		t.Fatalf("err = %v, want host/port rejection", err)
	}
}

func TestParseWireGuardLoginResponseKeepsBusinessError(t *testing.T) {
	if _, err := parseWireGuardLoginResponse([]byte(`{"code":"1121B3044-1112B0103","msg":"登录过期，请重新登录"}`)); err == nil || !isExpiredTokenRefreshError(err) {
		t.Fatalf("business failure must stay recognisable as expired: %v", err)
	}
	if _, err := parseWireGuardLoginResponse([]byte(`{"code":"0"}`)); err == nil {
		t.Fatal("missing token must be an error")
	}
	token, err := parseWireGuardLoginResponse([]byte(`{"code":"0","data":{"token":"t-1"}}`))
	if err != nil || token != "t-1" {
		t.Fatalf("token=%q err=%v", token, err)
	}
}

func TestKeepaliveRebuildsExpiredSessionWithLogin(t *testing.T) {
	originalRefresh := refreshWireGuardTokenInNamespaceFn
	originalLogin := wireGuardLoginInNamespaceFn
	defer func() {
		refreshWireGuardTokenInNamespaceFn = originalRefresh
		wireGuardLoginInNamespaceFn = originalLogin
	}()
	refreshWireGuardTokenInNamespaceFn = func(string, wireGuardTokenContext, bool) (string, error) {
		return "", errors.New("business code=1121B3044-1112B0103 msg=登录过期，请重新登录")
	}
	wireGuardLoginInNamespaceFn = func(string, wireGuardTokenContext, bool) (string, error) {
		return "recovered-token", nil
	}

	job := &jobrunner.Job{ID: "token-login-recovery", Status: "running", OutputDir: t.TempDir()}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	var published string
	var publishedMu sync.Mutex
	stats := startWireGuardTokenKeepalive(job, []WireGuardClientInstance{{Namespace: "ns1"}}, []json.RawMessage{
		json.RawMessage(`{"user":"alice","control":{"token":"old-token","ipController":"127.0.0.1:1"}}`),
	}, 1, true, stop, &wg, func(_ int, token string) {
		publishedMu.Lock()
		published = token
		publishedMu.Unlock()
	})
	if stats == nil {
		t.Fatal("keepalive did not start")
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if int64FromAny(stats.snapshot()["recovered"]) >= 1 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stop)
	wg.Wait()

	if int64FromAny(stats.snapshot()["recovered"]) < 1 {
		t.Fatalf("recovered counter = %#v, want >= 1 (published=%q log=%v)", stats.snapshot()["recovered"], published, job.LogLines)
	}
	publishedMu.Lock()
	got := published
	publishedMu.Unlock()
	if got != "recovered-token" {
		t.Fatalf("published token = %q, want recovered-token", got)
	}
	stats.mu.RLock()
	terminal := stats.byNS["ns1"].Terminal
	stats.mu.RUnlock()
	if terminal {
		t.Fatal("recovered namespace must not be marked terminal")
	}
	if !jobLogContains(job, "re-login restored a fresh token") {
		t.Fatalf("job log must record the recovery: %v", job.LogLines)
	}
	if jobLogContains(job, "refreshToken stopped") {
		t.Fatalf("recovery must not stop the keepalive: %v", job.LogLines)
	}
}

func TestKeepaliveGivesUpWhenReLoginFails(t *testing.T) {
	originalRefresh := refreshWireGuardTokenInNamespaceFn
	originalLogin := wireGuardLoginInNamespaceFn
	defer func() {
		refreshWireGuardTokenInNamespaceFn = originalRefresh
		wireGuardLoginInNamespaceFn = originalLogin
	}()
	refreshWireGuardTokenInNamespaceFn = func(string, wireGuardTokenContext, bool) (string, error) {
		return "", errors.New("business code=1121B3044-1112B0103 msg=登录过期，请重新登录")
	}
	wireGuardLoginInNamespaceFn = func(string, wireGuardTokenContext, bool) (string, error) {
		return "", errors.New("business code=1121B3044-1112B0103 msg=登录过期，请重新登录")
	}

	job := &jobrunner.Job{ID: "token-login-recovery-fail", Status: "running", OutputDir: t.TempDir()}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	stats := startWireGuardTokenKeepalive(job, []WireGuardClientInstance{{Namespace: "ns1"}}, []json.RawMessage{
		json.RawMessage(`{"user":"alice","control":{"token":"old-token","ipController":"127.0.0.1:1"}}`),
	}, 1, true, stop, &wg, nil)
	if stats == nil {
		t.Fatal("keepalive did not start")
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		stats.mu.RLock()
		item := stats.byNS["ns1"]
		terminal := item != nil && item.Terminal
		stats.mu.RUnlock()
		if terminal {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stop)
	wg.Wait()

	stats.mu.RLock()
	item := stats.byNS["ns1"]
	stats.mu.RUnlock()
	if item == nil || !item.Terminal {
		t.Fatalf("namespace should stay terminal when re-login fails: %#v", item)
	}
	if !jobLogContains(job, "re-login failed") {
		t.Fatalf("job log must carry the re-login failure: %v", job.LogLines)
	}
	if !jobLogContains(job, "refreshToken stopped") {
		t.Fatalf("job log must record the terminal stop: %v", job.LogLines)
	}
	if int64FromAny(stats.snapshot()["recovered"]) != 0 {
		t.Fatalf("recovered counter = %#v, want 0", stats.snapshot()["recovered"])
	}
}

func jobLogContains(job *jobrunner.Job, needle string) bool {
	job.Mu.Lock()
	defer job.Mu.Unlock()
	for _, line := range job.LogLines {
		if strings.Contains(line, needle) {
			return true
		}
	}
	return false
}

func TestEnsureWireGuardUnderlayMasqueradeWaitsForLockAndRetries(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	var mu sync.Mutex
	addCalls := 0
	sawWaitFlag := false
	jobrunner.CommandOutputWithTimeoutFn = func(_ time.Duration, name string, args ...string) (string, error) {
		if name != "iptables" {
			return "", fmt.Errorf("unexpected command %s", name)
		}
		joined := strings.Join(args, " ")
		mu.Lock()
		defer mu.Unlock()
		if strings.Contains(joined, "-w ") {
			sawWaitFlag = true
		}
		if strings.Contains(joined, " -C ") {
			// rule not present yet
			return "", errors.New("iptables: Bad rule (does a matching rule exist in that chain?).")
		}
		// add path: the first attempt loses the xtables lock race exactly as the
		// real parallel pool build did, the retry then succeeds.
		addCalls++
		if addCalls == 1 {
			return "", errors.New("iptables: Another app is currently holding the xtables lock. Perhaps you want to use the -w option?")
		}
		return "", nil
	}

	job := &jobrunner.Job{ID: "masq-retry", LogMode: "quiet", OutputDir: t.TempDir()}
	if err := ensureWireGuardUnderlayMasquerade(job, "ens32"); err != nil {
		t.Fatalf("expected the retry to succeed despite the xtables lock, got %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if addCalls < 2 {
		t.Fatalf("expected an initial add plus a retry, got %d add attempts", addCalls)
	}
	if !sawWaitFlag {
		t.Fatal("iptables invocations must pass -w so they wait for the xtables lock")
	}
}

func TestEnsureWireGuardUnderlayMasqueradeSkipsWhenRulePresent(t *testing.T) {
	oldFn := jobrunner.CommandOutputWithTimeoutFn
	defer func() { jobrunner.CommandOutputWithTimeoutFn = oldFn }()

	addCalls := 0
	jobrunner.CommandOutputWithTimeoutFn = func(_ time.Duration, name string, args ...string) (string, error) {
		if name != "iptables" {
			return "", fmt.Errorf("unexpected command %s", name)
		}
		if strings.Contains(strings.Join(args, " "), " -C ") {
			return "", nil // rule already present
		}
		addCalls++
		return "", nil
	}

	job := &jobrunner.Job{ID: "masq-present", LogMode: "quiet", OutputDir: t.TempDir()}
	if err := ensureWireGuardUnderlayMasquerade(job, "ens32"); err != nil {
		t.Fatalf("unexpected error when the rule already exists: %v", err)
	}
	if addCalls != 0 {
		t.Fatalf("must not append when the rule is present, got %d add attempts", addCalls)
	}
}

func TestBuildWireGuardClientInstancesContinuesIndexOffset(t *testing.T) {
	dir := t.TempDir()
	contextPath := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"username":"carol","wireguard":{"private_key":"priv-c","peer_public_key":"peer1","endpoint":"192.168.91.249:60002","address":"10.11.112.140","allowed_ips":"10.255.255.1/32"}}` + "\n" +
		`{"username":"dave","wireguard":{"private_key":"priv-d","peer_public_key":"peer1","endpoint":"192.168.91.249:60002","address":"10.11.112.141","allowed_ips":"10.255.255.1/32"}}` + "\n"
	if err := os.WriteFile(contextPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadWireGuardClientContexts(contextPath, 2)
	if err != nil {
		t.Fatal(err)
	}
	// A top-up continues the pool numbering: restarting at 1 would hand the new
	// clients namespaces that are already online.
	req := WireGuardClientsStartRequest{
		ClientCount:              2,
		NamespacePrefix:          "sdp-client",
		WireGuardInterfacePrefix: "wg-sdp",
		CleanupPolicy:            "manual",
		IndexOffset:              500,
	}
	if err := validateWireGuardClientsRequest(&req); err != nil {
		t.Fatal(err)
	}
	instances, err := buildWireGuardClientInstances(contexts, req, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(instances) != 2 {
		t.Fatalf("expected 2 instances, got %d", len(instances))
	}
	if instances[0].Index != 501 || instances[0].Namespace != "sdp-client-501" || instances[0].Interface != "wg-sdp501" {
		t.Fatalf("first appended instance must continue the sequence, got %+v", instances[0])
	}
	if instances[1].Index != 502 || instances[1].Namespace != "sdp-client-502" {
		t.Fatalf("second appended instance must follow the first, got %+v", instances[1])
	}
}

func TestDeriveWireGuardTopUpPrefixes(t *testing.T) {
	ns, iface := deriveWireGuardTopUpPrefixes([]WireGuardClientInstance{
		{Index: 1, Namespace: "sdp-client-001", Interface: "wg-sdp1"},
		{Index: 12, Namespace: "pool-a-012", Interface: "wg-pa12"},
		{Index: 3, Namespace: "pool-a-003", Interface: "wg-pa3"},
	})
	if ns != "pool-a" || iface != "wg-pa" {
		t.Fatalf("unexpected derived prefixes: ns=%q iface=%q", ns, iface)
	}
}

func TestSliceCSVForTopUp(t *testing.T) {
	csv := "username,password\ntest1,a\ntest2,b\ntest3,c\ntest4,d\n"
	out, err := sliceCSVForTopUp([]byte(csv), 2, 2)
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != "username,password\ntest3,c\ntest4,d\n" {
		t.Fatalf("unexpected slice: %q", string(out))
	}
	if _, err := sliceCSVForTopUp([]byte(csv), 3, 2); err == nil {
		t.Fatal("expected an error when the csv cannot cover the requested rows")
	}
}

func TestResetWireGuardStreamingContextOutput(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "user_contexts_topup.jsonl")
	if err := os.WriteFile(path, []byte("previous top-up context\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := resetWireGuardStreamingContextOutput(path); err != nil {
		t.Fatal(err)
	}
	if lines := readLinesFromOffset(path, 0); len(lines) != 0 {
		t.Fatalf("consumer replayed previous top-up: %v", lines)
	}
	if err := resetWireGuardStreamingContextOutput(path); err != nil {
		t.Fatalf("absent output should be valid: %v", err)
	}
	blocked := filepath.Join(dir, "blocked")
	if err := os.Mkdir(blocked, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(blocked, "entry"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := resetWireGuardStreamingContextOutput(blocked); err == nil {
		t.Fatal("reset failure must stop the pipeline before starting its consumer")
	}
}

func TestWriteWireGuardClientContextsFileKeepsPoolOrder(t *testing.T) {
	dir := t.TempDir()
	writeWireGuardClientContextsFile(dir, []json.RawMessage{json.RawMessage(`{"username":"a"}`), json.RawMessage(`{"username":"b"}`)})
	raw, err := loadWireGuardClientRawContexts(filepath.Join(dir, "user_contexts.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != 2 {
		t.Fatalf("expected 2 contexts, got %d", len(raw))
	}
	if !bytes.Contains(raw[0], []byte(`"a"`)) || !bytes.Contains(raw[1], []byte(`"b"`)) {
		t.Fatalf("context order must be preserved for positional pairing, got %s / %s", raw[0], raw[1])
	}
}

func writeTestPoolClients(t *testing.T, outputDir string, indexes []int) {
	t.Helper()
	instances := make([]WireGuardClientInstance, 0, len(indexes))
	for _, idx := range indexes {
		instances = append(instances, WireGuardClientInstance{
			Index:     idx,
			Namespace: fmt.Sprintf("sdp-client-%03d", idx),
			Interface: fmt.Sprintf("wg-sdp%d", idx),
			Username:  fmt.Sprintf("user%d", idx),
		})
	}
	writeWireGuardClientInstances(outputDir, instances)
}

func TestWireGuardClientsTopUpRejectsRunningPool(t *testing.T) {
	dir := t.TempDir()
	writeTestPoolClients(t, dir, []int{1, 2})
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "running"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/topup", strings.NewReader(`{"client_count":5}`))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusConflict {
		t.Fatalf("expected conflict while the pool job is still running, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestWireGuardClientsTopUpNoopWhenPoolAlreadyCoversTarget(t *testing.T) {
	dir := t.TempDir()
	writeTestPoolClients(t, dir, []int{1, 2, 3})
	if err := os.WriteFile(filepath.Join(dir, "user_contexts.jsonl"), []byte("{\"username\":\"u\"}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "done", ExitCode: 0}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/topup", strings.NewReader(`{"client_count":2}`))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("a top-up at or below the current size must be a no-op, got %d: %s", rec.Code, rec.Body.String())
	}
	if job.Status != "done" {
		t.Fatalf("no-op top-up must not re-open the finished job, status=%s", job.Status)
	}
	var resp struct {
		OK           bool `json:"ok"`
		AddedClients int  `json:"added_clients"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || resp.AddedClients != 0 {
		t.Fatalf("unexpected no-op response: %s", rec.Body.String())
	}
}

func TestWireGuardClientsTopUpRejectsNonPositiveTotal(t *testing.T) {
	dir := t.TempDir()
	writeTestPoolClients(t, dir, []int{1})
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "done"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/topup", strings.NewReader(`{"client_count":0}`))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected bad request for client_count<=0, got %d: %s", rec.Code, rec.Body.String())
	}
}

// topup 在持锁状态下不能再调用 AppendJobLog（它自己也要锁 job.Mu）。
// 这里复现“池 meta 的 ContextEnd 大于请求游标”这一触发分支：handler 必须
// 正常返回，而不是在 job.Mu 上永久自锁。
func TestWireGuardClientsTopUpDoesNotSelfDeadlockOnCursorOverride(t *testing.T) {
	dir := t.TempDir()
	writeTestPoolClients(t, dir, []int{1, 2})
	if err := os.WriteFile(filepath.Join(dir, "user_contexts.jsonl"), []byte("{\"username\":\"u1\"}\n{\"username\":\"u2\"}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeWireGuardClientPoolMeta(dir, "wg-clients-1", WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: 0}, 2, 2, 2)
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "done", ExitCode: 0}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}, workDir: t.TempDir()}
	// csv_start_row=0 while the pool already consumed 2 rows forces the
	// "cursor overridden by pool meta" branch that used to deadlock.
	body := `{"client_count":4,"csv_start_row":0,"csv_content":"user,password\nu3,p\nu4,p\n","scenario_content":"{}","namespace_prefix":"sdp-client","wireguard_interface_prefix":"wg-sdp","control_host":"127.0.0.1","control_port":60001,"control_public_key":"k","control_endpoint":"127.0.0.1:60002"}`
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/topup", strings.NewReader(body))
	rec := httptest.NewRecorder()

	done := make(chan struct{})
	go func() {
		server.handleWireGuardClientsRun(rec, req)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("top-up handler did not return: job.Mu is self-deadlocked")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected the top-up to start, got %d: %s", rec.Code, rec.Body.String())
	}
	// The handler returns as soon as the pipeline is dispatched, so the
	// background top-up is still writing into dir. Let it settle before
	// t.TempDir cleanup runs, otherwise RemoveAll races the writer and the
	// test fails on Windows with "directory is not empty".
	waitForWireGuardJobSettled(t, job)
}

// waitForWireGuardJobSettled blocks until the job leaves the running state, so
// a test that starts a background pipeline does not race TempDir cleanup.
func waitForWireGuardJobSettled(t *testing.T, job *jobrunner.Job) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		job.Mu.Lock()
		status := job.Status
		job.Mu.Unlock()
		if status != "running" && status != "starting" && status != "stopping" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Logf("job %s did not settle within 5s; TempDir cleanup may race the pipeline", job.ID)
}

func TestWireGuardClientsTopUpRejectsPoolWithoutClients(t *testing.T) {
	dir := t.TempDir()
	job := &jobrunner.Job{ID: "wg-clients-1", Kind: "wireguard_clients", OutputDir: dir, Status: "done"}
	server := &Server{jobs: map[string]*jobrunner.Job{job.ID: job}}
	req := httptest.NewRequest(http.MethodPost, "/api/wireguard/clients/wg-clients-1/topup", strings.NewReader(`{"client_count":10}`))
	rec := httptest.NewRecorder()

	server.handleWireGuardClientsRun(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected bad request when there is no pool to extend, got %d: %s", rec.Code, rec.Body.String())
	}
}

// 每条建池路径收尾都必须写下 pool_meta.json，否则池在
// /api/wireguard/pools 里不可见，后续任务无法复用或增量扩容。
// 跨会话 discover 出来的池要能接着往下补用户，必须知道这个池已经消耗到 CSV
// 的第几行：context_start/end 记的就是这个，topup 后还要把它往后推。
func TestWireGuardPoolMetaTracksConsumedContextRows(t *testing.T) {
	dir := t.TempDir()
	writeWireGuardClientPoolMeta(dir, "job-a", WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: 0}, 500, 500, 500)
	meta, err := readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if meta.ContextStart != 0 || meta.ContextEnd != 500 {
		t.Fatalf("fresh pool consumed rows [0,500), got [%d,%d)", meta.ContextStart, meta.ContextEnd)
	}

	// topup 从第 500 行接着补 200 行，池现在消耗到第 700 行。
	meta.ContextEnd = 500 + 200
	writeWireGuardPoolMeta(dir, meta)
	reloaded, err := readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.ContextEnd != 700 {
		t.Fatalf("top-up must advance the consumed row cursor, got %d", reloaded.ContextEnd)
	}

	// 一个从中间起步的池（模拟复用时 csv_start_row 非 0）也要如实记录。
	dir2 := t.TempDir()
	writeWireGuardClientPoolMeta(dir2, "job-b", WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: 500}, 200, 200, 200)
	meta2, err := readWireGuardPoolMeta(dir2)
	if err != nil {
		t.Fatal(err)
	}
	if meta2.ContextStart != 500 || meta2.ContextEnd != 700 {
		t.Fatalf("resumed pool must keep its absolute row window, got [%d,%d)", meta2.ContextStart, meta2.ContextEnd)
	}
}

// A streaming top-up must advance the cursor by the rows it consumed, not by
// the size of the merged pool. Recording the merged size (3 -> 6 wrote 9) made
// the next top-up slice rows 7-9, which were already online, so per-user
// WireGuard keys collided and the pool stalled on "duplicates private_key".
func TestWireGuardPoolMetaTopUpAdvancesCursorByConsumedRows(t *testing.T) {
	dir := t.TempDir()
	// Fresh pool: 3 clients off rows 0-2.
	writeWireGuardClientPoolMeta(dir, "job-a", WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: 0}, 3, 3, 3)
	meta, err := readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if meta.ContextEnd != 3 {
		t.Fatalf("fresh pool cursor = %d, want 3", meta.ContextEnd)
	}

	// Streaming top-up 3 -> 6 consumes three more rows (3-5), so the cursor is
	// 6. Writing the merged pool size would have produced 3+6 = 9.
	topUpReq := WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: meta.ContextEnd}
	writeWireGuardClientPoolMeta(dir, "job-a", topUpReq, 6, 6, 3)
	meta, err = readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if meta.ContextEnd != 6 {
		t.Fatalf("top-up 3->6 cursor = %d, want 6 (merged size must not inflate the cursor)", meta.ContextEnd)
	}

	// A second top-up 6 -> 9 continues from row 6, never replaying rows 3-5.
	topUpReq = WireGuardClientsStartRequest{NamespacePrefix: "sdp-client", CSVStartRow: meta.ContextEnd}
	writeWireGuardClientPoolMeta(dir, "job-a", topUpReq, 9, 9, 3)
	meta, err = readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if meta.ContextEnd != 9 {
		t.Fatalf("top-up 6->9 cursor = %d, want 9", meta.ContextEnd)
	}
}

func TestWriteWireGuardClientPoolMetaRegistersPoolForReuse(t *testing.T) {
	dir := t.TempDir()
	req := WireGuardClientsStartRequest{NamespacePrefix: "sdp-onboard", TokenRefreshSec: 20}
	writeWireGuardClientPoolMeta(dir, "wg-clients-req-abc", req, 500, 498, 500)

	meta, err := readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatalf("pool meta must be readable after a finished creation run: %v", err)
	}
	if meta.PoolID != "pool-wg-clients-req-abc" || meta.ClientsJobID != "wg-clients-req-abc" {
		t.Fatalf("pool identity mismatch: %+v", meta)
	}
	if meta.ClientCount != 500 || meta.ReadyClients != 498 {
		t.Fatalf("pool size must record what was created: %+v", meta)
	}
	if meta.NamespacePrefix != "sdp-onboard" {
		t.Fatalf("namespace prefix mismatch: %+v", meta)
	}
	if meta.TTLHours != defaultWireGuardPoolTTLHours {
		t.Fatalf("ttl must fall back to the default: %+v", meta)
	}
	if !meta.KeepaliveOn {
		t.Fatalf("keepalive-onboarding pools must record keepalive: %+v", meta)
	}

	explicit := t.TempDir()
	writeWireGuardClientPoolMeta(explicit, "job-2", WireGuardClientsStartRequest{PoolID: "pool-online-700", PoolTTLHours: 6}, 700, 700, 700)
	meta2, err := readWireGuardPoolMeta(explicit)
	if err != nil || meta2.PoolID != "pool-online-700" || meta2.TTLHours != 6 {
		t.Fatalf("explicit pool id/ttl must survive: %+v err=%v", meta2, err)
	}
}
