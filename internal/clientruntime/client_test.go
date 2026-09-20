package clientruntime

import (
	"sync"
	"sync/atomic"
	"testing"
)

func TestClientStatePreventsReentry(t *testing.T) {
	state := &ClientState{}
	var active, peak int64
	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			state.Do(func() {
				current := atomic.AddInt64(&active, 1)
				for {
					previous := atomic.LoadInt64(&peak)
					if current <= previous || atomic.CompareAndSwapInt64(&peak, previous, current) {
						break
					}
				}
				atomic.AddInt64(&active, -1)
			})
		}()
	}
	wg.Wait()
	if peak != 1 {
		t.Fatalf("client action peak=%d want 1", peak)
	}
}

func TestAggregatorKeepsBoundedEvidence(t *testing.T) {
	aggregator := NewAggregator(5)
	for i := 0; i < 100000; i++ {
		aggregator.Add(Metric{Group: "flow", Success: false, LatencyMs: int64(i % 20000), Failure: map[string]any{"index": i}})
	}
	snapshot := aggregator.Snapshot()
	if snapshot.Total != 100000 || len(snapshot.FailureSamples) != 5 || len(snapshot.Groups["flow"].Histogram) > len(latencyBoundsMs)+1 {
		t.Fatalf("aggregator is not bounded: %+v", snapshot)
	}
}

func TestPercentileMsUsesNearestRank(t *testing.T) {
	group := GroupSnapshot{Count: 3, Histogram: map[string]int64{"10": 1, "25": 1, "30000": 1}}
	if got := PercentileMs(group, .95); got != 30000 {
		t.Fatalf("p95 = %d, want nearest-rank third sample", got)
	}
}

func TestPercentileMsLinearInterpolation(t *testing.T) {
	group := GroupSnapshot{Count: 100, Histogram: map[string]int64{"1000": 90, "2500": 10}}
	if got := PercentileMs(group, .95); got != 1750 {
		t.Fatalf("p95 = %d, want linearly interpolated 1750", got)
	}
}

func TestClientTokenAtomicUpdate(t *testing.T) {
	state := &ClientState{}
	state.SetToken("before")
	state.SetToken("after")
	if state.Token() != "after" {
		t.Fatalf("token=%q", state.Token())
	}
}
