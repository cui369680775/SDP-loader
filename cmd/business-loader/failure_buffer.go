package main

import "sync"

// failureBuffer keeps the most recent failure samples in a fixed-size ring.
// Live summaries read it on every status refresh; the run result reads the
// same snapshot at the end. Memory stays bounded regardless of run duration
// or failure volume.
type failureBuffer struct {
	mu    sync.Mutex
	limit int
	items []BusinessFailureSample
	next  int
	count int
}

func newFailureBuffer(limit int) *failureBuffer {
	if limit < 0 {
		limit = 0
	}
	return &failureBuffer{limit: limit}
}

func (b *failureBuffer) record(sample BusinessFailureSample) {
	if b == nil || b.limit <= 0 {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.items) == 0 {
		b.items = make([]BusinessFailureSample, b.limit)
	}
	b.items[b.next] = sample
	b.next = (b.next + 1) % b.limit
	if b.count < b.limit {
		b.count++
	}
}

func (b *failureBuffer) snapshot() []BusinessFailureSample {
	if b == nil || b.limit <= 0 {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.count == 0 {
		return nil
	}
	out := make([]BusinessFailureSample, 0, b.count)
	start := (b.next - b.count + len(b.items)) % len(b.items)
	for i := 0; i < b.count; i++ {
		out = append(out, b.items[(start+i)%len(b.items)])
	}
	return out
}

func newRuntimeStats(failureLimit int) *runtimeStats {
	if failureLimit < 0 {
		failureLimit = 0
	}
	return &runtimeStats{
		failureLimit:      failureLimit,
		failures:          newFailureBuffer(failureLimit),
		connectionBuckets: make(map[int64]int64),
	}
}

func (s *runtimeStats) recordFailureSample(sample BusinessFailureSample) {
	if s == nil || s.failureLimit <= 0 {
		return
	}
	s.failures.record(sample)
}

func (s *runtimeStats) failureSamples() []BusinessFailureSample {
	if s == nil || s.failureLimit <= 0 {
		return nil
	}
	return s.failures.snapshot()
}
