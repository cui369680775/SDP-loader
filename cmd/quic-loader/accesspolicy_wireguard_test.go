package main

import "testing"

func TestApplyAccessPolicyWireGuardContextExtractsTunnelFields(t *testing.T) {
	cfg := Config{
		Host:              "192.168.91.249",
		Port:              60001,
		WireGuardEndpoint: "203.0.113.9:60002",
	}
	ctx := map[string]string{
		"private_key": "private",
		"public_key":  "public",
	}
	resp := APIResponse{Data: map[string]any{
		"dataCenterList": []any{
			map[string]any{
				"l4gwIp":     "192.168.91.204:60002",
				"l4gwPubkey": "peer-public",
				"allowIps":   []any{"10.255.255.1/32", "192.0.2.10/32"},
				"vip4":       "10.11.112.136",
				"l4gwVip":    "10.255.255.1",
				"MTU":        float64(1420),
				"dnsServers": []any{"10.255.255.53", "10.255.255.54"},
			},
		},
	}}

	if !applyAccessPolicyWireGuardContext(resp, cfg, ctx) {
		t.Fatalf("expected usable wireguard context")
	}

	if ctx["wireguard_peer_public_key"] != "peer-public" {
		t.Fatalf("peer key = %q", ctx["wireguard_peer_public_key"])
	}
	if ctx["wireguard_allowed_ips"] != "10.255.255.1/32,192.0.2.10/32" {
		t.Fatalf("allowed ips = %q", ctx["wireguard_allowed_ips"])
	}
	if ctx["wireguard_address"] != "10.11.112.136" {
		t.Fatalf("address = %q", ctx["wireguard_address"])
	}
	if ctx["wireguard_gateway_tunnel_ip"] != "10.255.255.1" {
		t.Fatalf("gateway tunnel ip = %q", ctx["wireguard_gateway_tunnel_ip"])
	}
	if ctx["wireguard_mtu"] != "1420" {
		t.Fatalf("mtu = %q", ctx["wireguard_mtu"])
	}
	if ctx["wireguard_dns"] != "10.255.255.53,10.255.255.54" {
		t.Fatalf("dns = %q", ctx["wireguard_dns"])
	}
	if ctx["wireguard_endpoint"] != "203.0.113.9:60002" {
		t.Fatalf("endpoint = %q", ctx["wireguard_endpoint"])
	}
}

func TestApplyAccessPolicyWireGuardContextDefaultsEndpointToControllerPort60002(t *testing.T) {
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	ctx := map[string]string{}
	resp := APIResponse{Data: map[string]any{
		"dataCenterList": []any{
			map[string]any{
				"l4gwIp":     "192.168.91.204:60002",
				"l4gwPubkey": "peer-public",
				"vip4":       "10.11.112.136",
			},
		},
	}}

	applyAccessPolicyWireGuardContext(resp, cfg, ctx)

	if ctx["wireguard_endpoint"] != "192.168.91.249:60002" {
		t.Fatalf("endpoint = %q", ctx["wireguard_endpoint"])
	}
}

func TestApplyAccessPolicyWireGuardContextRejectsEmptyDataCenterList(t *testing.T) {
	cfg := Config{Host: "192.168.91.249", Port: 60001}
	ctx := map[string]string{
		"private_key": "private",
		"public_key":  "public",
	}
	resp := APIResponse{Data: map[string]any{
		"dataCenterList": nil,
	}}

	if applyAccessPolicyWireGuardContext(resp, cfg, ctx) {
		t.Fatalf("empty dataCenterList should not produce usable wireguard context: %+v", ctx)
	}
	if hasUsableWireGuardContext(ctx) {
		t.Fatalf("partial key-only context should not be usable: %+v", ctx)
	}
}
