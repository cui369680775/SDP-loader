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

// 回归：某个步骤先落库不能吃掉全部采样配额。
// 真实数据里 accessPolicy 的快速业务错误在毫秒级落库，占满了 20 条配额；
// authInfo 的超时要等满 timeout 才落库，2160 次失败一条报文都没留下。
func TestAggregatorSamplesFailuresPerStep(t *testing.T) {
	aggregator := NewAggregator(4)
	for i := 0; i < 100; i++ {
		aggregator.Add(Metric{Group: "authInfo", Success: false, Failure: map[string]any{"step": "authInfo", "index": i}})
	}
	for i := 0; i < 3; i++ {
		aggregator.Add(Metric{Group: "accessPolicy", Success: false, Failure: map[string]any{"step": "accessPolicy", "index": i}})
	}
	snapshot := aggregator.Snapshot()
	if len(snapshot.FailureSamples) != 4 {
		t.Fatalf("failure samples=%d want 4", len(snapshot.FailureSamples))
	}
	byStep := map[string]int{}
	for _, sample := range snapshot.FailureSamples {
		byStep[sample["step"].(string)]++
	}
	// 轮询取样：a0 b0 a1 b1，配额 4 正好各占一半
	if byStep["accessPolicy"] != 2 || byStep["authInfo"] != 2 {
		t.Fatalf("per-step sampling not interleaved: %+v", byStep)
	}
}

func TestAggregatorInterleavesGroupsBeforeFillingOne(t *testing.T) {
	aggregator := NewAggregator(6)
	for i := 0; i < 10; i++ {
		aggregator.Add(Metric{Group: "a", Success: false, Failure: map[string]any{"step": "a", "index": i}})
	}
	for i := 0; i < 10; i++ {
		aggregator.Add(Metric{Group: "b", Success: false, Failure: map[string]any{"step": "b", "index": i}})
	}
	snapshot := aggregator.Snapshot()
	if len(snapshot.FailureSamples) != 6 {
		t.Fatalf("failure samples=%d want 6", len(snapshot.FailureSamples))
	}
	// 交替输出：a0 b0 a1 b1 a2 b2
	want := []string{"a", "b", "a", "b", "a", "b"}
	for i, sample := range snapshot.FailureSamples {
		if sample["step"].(string) != want[i] {
			t.Fatalf("sample %d = %v, want %s", i, sample["step"], want[i])
		}
	}
}

func TestAggregatorRetainsLatestFailureSamples(t *testing.T) {
	aggregator := NewAggregator(3)
	for i := 0; i < 10; i++ {
		aggregator.Add(Metric{Group: "flow", Success: false, Failure: map[string]any{"index": i}})
	}
	snapshot := aggregator.Snapshot()
	if len(snapshot.FailureSamples) != 3 {
		t.Fatalf("failure samples=%d want 3", len(snapshot.FailureSamples))
	}
	for i, sample := range snapshot.FailureSamples {
		if got := sample["index"].(int); got != i+7 {
			t.Fatalf("sample %d index=%d want %d", i, got, i+7)
		}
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
