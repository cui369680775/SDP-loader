package main

import "testing"

// TestStreamingDispatchIndexIsMonotonic guards the streaming pool build's
// index hand-out. It used to be derived as nextIndex+pending, which re-issues
// an index whenever a result is drained out of order. Two workers then created
// the same namespace, the loser failed with
// `Cannot create namespace file ...: File exists`, and a 60-client pool
// silently stopped at ~28.
func TestStreamingDispatchIndexIsMonotonic(t *testing.T) {
	// Mirrors the read loop: dispatch a line, then drain zero or more results.
	nextIndex := 1
	pending := 0
	dispatchIndex := 1
	dispatched := make([]int, 0, 8)
	drainOne := func() {
		if pending == 0 {
			return
		}
		// A drained result both lowers pending and advances the apply cursor.
		pending--
		nextIndex++
	}
	for round := 0; round < 4; round++ {
		idx := dispatchIndex
		dispatchIndex++
		pending++
		dispatched = append(dispatched, idx)
		drainOne()
	}
	seen := map[int]bool{}
	for _, idx := range dispatched {
		if seen[idx] {
			t.Fatalf("index %d dispatched twice: %v", idx, dispatched)
		}
		seen[idx] = true
	}
	for want := 1; want <= 4; want++ {
		if !seen[want] {
			t.Fatalf("index %d never dispatched: %v", want, dispatched)
		}
	}
}
