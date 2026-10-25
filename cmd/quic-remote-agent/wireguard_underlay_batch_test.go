package main

import (
	"strings"
	"testing"
)

// A kernel-mode pool used to fail with `Object "wg" is unknown` because
// `ip netns exec NS wg set ... fwmark ...` was appended to the namespace
// batch. `ip -batch` only accepts ip(8) subcommands, so that line must never
// reach it.
func TestPartitionUnderlayNamespaceStepsKeepsWgOutOfIPBatch(t *testing.T) {
	steps := [][]string{
		{"ip", "netns", "exec", "sdp-ns", "ip", "addr", "replace", "10.253.0.2/30", "dev", "veth1"},
		{"ip", "netns", "exec", "sdp-ns", "ip", "rule", "add", "fwmark", wireGuardUnderlayFwMark, "lookup", "100", "priority", "100"},
		{"ip", "netns", "exec", "sdp-ns", "wg", "set", "wg0", "fwmark", wireGuardUnderlayFwMark},
	}

	batch, deferred := partitionUnderlayNamespaceSteps(steps)

	if len(batch) != 2 {
		t.Fatalf("expected 2 batch steps, got %d: %v", len(batch), batch)
	}
	for _, step := range batch {
		if strings.Contains(strings.Join(step, " "), "wg ") {
			t.Fatalf("wg command must not be batched: %v", step)
		}
		if step[0] != "ip" {
			t.Fatalf("batch step is not an ip subcommand: %v", step)
		}
	}
	if len(deferred) != 1 {
		t.Fatalf("expected 1 deferred step, got %d: %v", len(deferred), deferred)
	}
	if got := strings.Join(deferred[0], " "); got != "ip netns exec sdp-ns wg set wg0 fwmark "+wireGuardUnderlayFwMark {
		t.Fatalf("unexpected deferred command: %q", got)
	}
}

// The userspace path has no wg step; everything must stay batched so pool
// creation keeps the speedup it was optimised for.
func TestPartitionUnderlayNamespaceStepsBatchesUserspace(t *testing.T) {
	steps := [][]string{
		{"ip", "netns", "exec", "sdp-ns", "ip", "addr", "replace", "10.253.0.2/30", "dev", "veth1"},
		{"ip", "netns", "exec", "sdp-ns", "ip", "link", "set", "veth1", "up"},
	}

	batch, deferred := partitionUnderlayNamespaceSteps(steps)

	if len(batch) != 2 || len(deferred) != 0 {
		t.Fatalf("userspace steps must all be batched, got batch=%v deferred=%v", batch, deferred)
	}
}

// tc(8) is not an ip subcommand either: weak-network shaping inside a namespace
// is applied separately and must never be folded into a batch.
func TestPartitionUnderlayNamespaceStepsDefersNonIPPrograms(t *testing.T) {
	steps := [][]string{
		{"ip", "netns", "exec", "sdp-ns", "tc", "qdisc", "add", "dev", "wg0", "root", "netem", "delay", "50ms"},
	}

	batch, deferred := partitionUnderlayNamespaceSteps(steps)

	if len(batch) != 0 {
		t.Fatalf("tc must not be batched, got %v", batch)
	}
	if len(deferred) != 1 {
		t.Fatalf("expected tc to be deferred, got %v", deferred)
	}
}
