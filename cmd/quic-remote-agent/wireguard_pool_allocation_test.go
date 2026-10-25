package main

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestWireGuardBusinessClientSelectionKeepsContextMapping(t *testing.T) {
	instances := []WireGuardClientInstance{{Index: 1, Namespace: "dead"}, {Index: 2, Namespace: "healthy-a"}, {Index: 3, Namespace: "healthy-b"}}
	contexts := []json.RawMessage{json.RawMessage(`{"user":"dead"}`), json.RawMessage(`{"user":"a"}`), json.RawMessage(`{"user":"b"}`)}
	selected, selectedContexts, err := selectWireGuardBusinessClients(instances, contexts, []string{"healthy-b", "healthy-a"})
	if err != nil || len(selected) != 2 || selected[0].Index != 2 || string(selectedContexts[0]) != string(contexts[1]) || selected[1].Index != 3 {
		t.Fatalf("selection = %+v, %s, %v", selected, selectedContexts, err)
	}
	for _, invalid := range [][]string{{"missing"}, {"healthy-a", "healthy-a"}, {""}} {
		if _, _, err := selectWireGuardBusinessClients(instances, contexts, invalid); err == nil {
			t.Fatalf("accepted invalid allocation %v", invalid)
		}
	}
}

func TestWireGuardReadyRequiresRecentHandshake(t *testing.T) {
	base := WireGuardClientHealth{NamespaceExists: true, InterfaceExists: true, AddressConfigured: true, RoutesConfigured: 1, PeerConfigured: true, LatestHandshakeUnix: time.Now().Unix(), LatestHandshakeAgeSec: 10}
	if !finalizeWireGuardClientHealth(base).Ready {
		t.Fatal("recent healthy handshake should be ready")
	}
	base.LatestHandshakeAgeSec = 181
	if finalizeWireGuardClientHealth(base).Ready {
		t.Fatal("stale handshake must not be ready")
	}
	base.LatestHandshakeUnix = 0
	if finalizeWireGuardClientHealth(base).Ready {
		t.Fatal("configured but unhandshaken client must not be ready")
	}
}

func TestWireGuardHealthRouteLinesUsesUserspaceTableWhenMainTableIsEmpty(t *testing.T) {
	routes := wireGuardHealthRouteLines("", "10.19.174.103 dev wg-test table 200")
	if len(routes) != 1 || routes[0] != "table 200: 10.19.174.103 dev wg-test table 200" {
		t.Fatalf("routes = %#v", routes)
	}
	mainRoutes := wireGuardHealthRouteLines("10.11.0.0/16 dev wg-test", "10.19.174.103 dev wg-test table 200")
	if len(mainRoutes) != 1 || mainRoutes[0] != "10.11.0.0/16 dev wg-test" {
		t.Fatalf("main routes = %#v", mainRoutes)
	}
}

// Kernel-mode clients keep their payload routes in the main table; the kernel
// only creates a FIB table once something writes to it, so reading table 200
// fails with "FIB table does not exist" on those hosts. That must not be read
// as "no routes", or every healthy kernel-mode client is reported not-ready
// and the online-user count silently under-reports on those environments.
func TestWireGuardHealthRouteLinesKernelModeHasNoTable200(t *testing.T) {
	mainRoutes := "10.11.0.0/16 dev wg-test\n10.255.255.1 dev wg-test"
	routes := wireGuardHealthRouteLines(mainRoutes, "")
	if len(routes) != 2 {
		t.Fatalf("kernel-mode routes = %#v", routes)
	}
	if routes[0] != "10.11.0.0/16 dev wg-test" {
		t.Fatalf("unexpected first route = %#v", routes[0])
	}
}

func TestWireGuardHealthReadyWithKernelModeRoutesOnly(t *testing.T) {
	health := WireGuardClientHealth{
		NamespaceExists:      true,
		InterfaceExists:      true,
		AddressConfigured:    true,
		RoutesConfigured:     2,
		PeerConfigured:       true,
		LatestHandshakeUnix:  1792597549,
		LatestHandshakeAgeSec: 10,
	}
	if !finalizeWireGuardClientHealth(health).Ready {
		t.Fatal("kernel-mode client with main-table routes and a fresh handshake must be ready")
	}
}

func TestWireGuardClientConnectionBudgetExactTotal(t *testing.T) {
	for _, total := range []int{0, 1, 301, 1000, 10001} {
		for _, clients := range []int{1, 2, 3, 300, 480} {
			req := WireGuardClientsBusinessStartRequest{TotalConnections: &total}
			sum, minimum, maximum := 0, total+1, 0
			for i := 0; i < clients; i++ {
				got := wireGuardClientConnectionBudget(req, 1, i, clients)
				sum += got
				if got < minimum {
					minimum = got
				}
				if got > maximum {
					maximum = got
				}
			}
			if sum != total || maximum-minimum > 1 {
				t.Fatalf("total=%d clients=%d: sum=%d range=%d..%d", total, clients, sum, minimum, maximum)
			}
		}
	}
	if got := wireGuardClientConnectionBudget(WireGuardClientsBusinessStartRequest{ConnectionsPerClient: 3}, 2, 0, 10); got != 6 {
		t.Fatalf("legacy budget = %d, want 6", got)
	}
}

func TestWireGuardPoolMetaKeepsOriginalIdentityAcrossTopUp(t *testing.T) {
	dir := t.TempDir()
	created := time.Now().Add(-time.Hour)
	writeWireGuardPoolMeta(dir, &WireGuardClientPoolMeta{PoolID: "existing", ClientsJobID: "job", NamespacePrefix: "old", ClientCount: 300, ContextStart: 0, ContextEnd: 600, CreatedAt: created})
	writeWireGuardClientPoolMeta(dir, "job", WireGuardClientsStartRequest{NamespacePrefix: "old", CSVStartRow: 900}, 400, 400, 100)
	got, err := readWireGuardPoolMeta(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got.PoolID != "existing" || got.ContextStart != 0 || got.ContextEnd != 1000 || !got.CreatedAt.Equal(created) || got.ClientCount != 400 {
		t.Fatalf("unexpected metadata after top-up: %+v", got)
	}
	writeWireGuardClientPoolMeta(dir, "job", WireGuardClientsStartRequest{NamespacePrefix: "old", CSVStartRow: 600}, 400, 400, 100)
	got, err = readWireGuardPoolMeta(dir)
	if err != nil || got.ContextEnd != 1000 {
		t.Fatalf("cursor rewound: %+v, %v", got, err)
	}
}

func TestWireGuardPoolIdentityOverlapDetectsReusedAddressWithRotatedKey(t *testing.T) {
	leftKey := t.TempDir() + "/left.key"
	rightKey := t.TempDir() + "/right.key"
	if err := os.WriteFile(leftKey, []byte("private-left"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightKey, []byte("private-right"), 0o600); err != nil {
		t.Fatal(err)
	}
	left := []WireGuardClientInstance{{Address: "10.11.32.7/32", DevID: "device-old", Username: "user-old", PrivateKeyFile: leftKey}}
	right := []WireGuardClientInstance{{Address: "10.11.32.7", DevID: "device-new", Username: "user-new", PrivateKeyFile: rightKey}}
	if !wireGuardPoolIdentityOverlap(left, right) {
		t.Fatal("same tunnel address must conflict even when device and private key changed")
	}
}

func TestWireGuardPoolIdentityOverlapIgnoresDistinctIdentities(t *testing.T) {
	leftKey := t.TempDir() + "/left.key"
	rightKey := t.TempDir() + "/right.key"
	if err := os.WriteFile(leftKey, []byte("private-left"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightKey, []byte("private-right"), 0o600); err != nil {
		t.Fatal(err)
	}
	left := []WireGuardClientInstance{{Address: "10.11.32.7/32", DevID: "device-a", Username: "alice", PrivateKeyFile: leftKey}}
	right := []WireGuardClientInstance{{Address: "10.11.32.8/32", DevID: "device-b", Username: "bob", PrivateKeyFile: rightKey}}
	if wireGuardPoolIdentityOverlap(left, right) {
		t.Fatal("distinct tunnel addresses, devices, users, and keys must not conflict")
	}
}

func TestWireGuardIdentityAddressNormalizesHostPrefixes(t *testing.T) {
	if got := wireGuardIdentityAddress(" 10.11.32.7/32 "); got != "10.11.32.7" {
		t.Fatalf("normalized CIDR address = %q, want 10.11.32.7", got)
	}
	if got := wireGuardIdentityAddress("10.11.32.7"); got != "10.11.32.7" {
		t.Fatalf("normalized host address = %q, want 10.11.32.7", got)
	}
}
