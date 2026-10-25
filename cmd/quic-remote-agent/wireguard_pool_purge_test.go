package main

import (
	"errors"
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

// A corrupt bind mount under /var/run/netns makes `ip netns delete` fail with
// "seting the network namespace ... failed: Invalid argument" on every retry.
// Retrying cannot fix that, so it must be routed to the forced path instead of
// burning four attempts and leaking the namespace forever.
func TestIsCorruptWireGuardNamespaceError(t *testing.T) {
	corrupt := []error{
		errors.New(`ip netns delete sdp-client-x failed: exit status 1: seting the network namespace "sdp-client-x" failed: Invalid argument`),
		errors.New("bad file descriptor"),
	}
	for _, err := range corrupt {
		if !isCorruptWireGuardNamespaceError(err) {
			t.Fatalf("%v should be treated as a corrupt mount", err)
		}
	}
	retryable := []error{
		nil,
		errors.New(`Cannot remove namespace file "/var/run/netns/sdp-client-x": No such file or directory`),
		errors.New("device or resource busy"),
	}
	for _, err := range retryable {
		if isCorruptWireGuardNamespaceError(err) {
			t.Fatalf("%v must not be treated as a corrupt mount", err)
		}
	}
}
