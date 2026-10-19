package main

import (
	"reflect"
	"testing"
)

func TestNormalizeWireGuardPurgePrefixes(t *testing.T) {
	got, err := normalizeWireGuardPurgePrefixes([]string{" sdp-client-aaa ", "", "sdp-client-bbb", "sdp-client-aaa"})
	if err != nil {
		t.Fatalf("normalize prefixes: %v", err)
	}
	want := []string{"sdp-client-aaa", "sdp-client-bbb"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("prefixes=%v want=%v", got, want)
	}
	for _, invalid := range [][]string{nil, {""}, {"other-client"}, {"sdp-client-a/b"}, {"../sdp-client"}} {
		if _, err := normalizeWireGuardPurgePrefixes(invalid); err == nil {
			t.Fatalf("prefixes %v should be rejected", invalid)
		}
	}
}

func TestWireGuardNamespaceNames(t *testing.T) {
	output := "sdp-client-a-001 (id: 1)\nsdp-client-b-002\n\n"
	got := wireGuardNamespaceNames(output)
	want := []string{"sdp-client-a-001", "sdp-client-b-002"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("namespaces=%v want=%v", got, want)
	}
}

func TestWireGuardNamespaceLinkNames(t *testing.T) {
	output := "1: lo: <LOOPBACK> mtu 65536\n2: wgun03v8hq2@if211715: <BROADCAST> mtu 1500\n3: eth0: <UP> mtu 1500\n"
	got := wireGuardNamespaceLinkNames(output)
	want := []string{"wgun03v8hq2", "eth0"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("links=%v want=%v", got, want)
	}
}

func TestWireGuardGoCmdlineMatchesInterfaces(t *testing.T) {
	interfaces := []string{"wgun03v8hq2"}
	tests := []struct {
		cmdline string
		want    bool
	}{
		{"/usr/bin/wireguard-go\x00wgun03v8hq2\x00", true},
		{"/opt/wireguard-go.exe\x00wgun03v8hq2\x00", true},
		{"/usr/bin/wireguard-go\x00wgun-other\x00", false},
		{"/usr/bin/other-helper\x00wgun03v8hq2\x00", false},
	}
	for _, tt := range tests {
		if got := wireGuardGoCmdlineMatchesInterfaces(tt.cmdline, interfaces); got != tt.want {
			t.Fatalf("cmdline=%q got=%v want=%v", tt.cmdline, got, tt.want)
		}
	}
}
