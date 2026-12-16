package clientruntime

import (
	"math"
	"strconv"
	"sync"
)

// 30000 matches the common request-timeout sentinel used across the loader
// binaries (business HTTP clients typically time out around 30s); GUI result
// views treat a p95/p99 landing at or above this bound as a timeout signal
// rather than a real latency value (see e.g. gui-modern/src/businessResult.ts
// displayLatencyValue and AppShellJmxV5.tsx normalizeBusinessP95ForDisplay).
// Capping the histogram at 10000 would fold every timed-out sample into the
// 10000 bucket, making PercentileMs report a plausible-looking "10000ms"
// instead of surfacing the timeout.
var latencyBoundsMs = [...]int64{1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000}

// LatencyBucketBounds returns the fixed latency histogram bucket upper bounds
// (in milliseconds) that GroupSnapshot.Histogram is keyed by, in ascending
// order. Callers that render a full bucket list (including empty buckets) use
// this instead of iterating the sparse Histogram map directly.
func LatencyBucketBounds() []int64 {
	return append([]int64(nil), latencyBoundsMs[:]...)
}

// DefaultFailureSampleLimit is the total number of failure samples written to
// summary when the caller does not ask for a specific number. The budget is
// shared fairly across steps: a single fast-failing step must not be able to
// starve every other step of request/response evidence.
const DefaultFailureSampleLimit = 50

type Metric struct {
	Group     string
	Success   bool
	LatencyMs int64
	BytesSent int64
	BytesRecv int64
	Failure   map[string]any
}

type GroupSnapshot struct {
	Count      int64            `json:"count"`
	Success    int64            `json:"success"`
	Fail       int64            `json:"fail"`
	LatencySum int64            `json:"latency_sum_ms"`
	Histogram  map[string]int64 `json:"latency_histogram"`
	BytesSent  int64            `json:"bytes_sent"`
	BytesRecv  int64            `json:"bytes_recv"`
}

type Snapshot struct {
	Total          int64                    `json:"total"`
	Success        int64                    `json:"success"`
	Fail           int64                    `json:"fail"`
	Groups         map[string]GroupSnapshot `json:"groups"`
	FailureSamples []map[string]any         `json:"failure_samples"`
}

type Aggregator struct {
	mu      sync.Mutex
	total   int64
	success int64
	fail    int64
	groups  map[string]*GroupSnapshot
	// 失败样本按 Group（步骤/接口）分桶保存，Snapshot 时再轮询混合。
	// 原来的实现是一个全局先到先得的列表，配额被「先落库」的失败占满。
	// 快失败会挤掉慢失败：accessPolicy 返回 HTTP 200 + 业务错误码，立即落库；
	// authInfo 的超时要等满 timeout_ms 才落库。真实数据里 20 条配额全被
	// accessPolicy 占掉，2160 次超时的 authInfo 一条报文都没留下。
	failures     map[string]*failureBucket
	failureOrder []string
	failureLimit int
}

// failureBucket 是容量固定的环形缓冲，保留该步骤最近 failureLimit 条失败。
// 长时间压测里持续失败时内存上界不变，同时页面能看到最新失败而不是最早一批。
type failureBucket struct {
	items []map[string]any
	next  int
	count int
}

func NewAggregator(failureLimit int) *Aggregator {
	if failureLimit < 0 {
		failureLimit = 0
	}
	return &Aggregator{
		groups:       map[string]*GroupSnapshot{},
		failures:     map[string]*failureBucket{},
		failureLimit: failureLimit,
	}
}

func (a *Aggregator) Add(metric Metric) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.total++
	if metric.Success {
		a.success++
	} else {
		a.fail++
		// 每个 group 各自最多缓存 failureLimit 条，输出时再按 limit 总量轮询。
		// 分桶缓存保证「步骤数 × limit」这个内存上界（步骤数来自场景定义，通常个位数），
		// 也不会因为某个步骤刷得太快而把别人的样本挤掉。
		if metric.Failure != nil && a.failureLimit > 0 {
			bucket, seen := a.failures[metric.Group]
			if !seen {
				bucket = &failureBucket{items: make([]map[string]any, a.failureLimit)}
				a.failures[metric.Group] = bucket
				a.failureOrder = append(a.failureOrder, metric.Group)
			}
			bucket.items[bucket.next] = cloneMap(metric.Failure)
			bucket.next = (bucket.next + 1) % a.failureLimit
			if bucket.count < a.failureLimit {
				bucket.count++
			}
		}
	}
	group := a.groups[metric.Group]
	if group == nil {
		group = &GroupSnapshot{Histogram: map[string]int64{}}
		a.groups[metric.Group] = group
	}
	group.Count++
	if metric.Success {
		group.Success++
	} else {
		group.Fail++
	}
	group.LatencySum += metric.LatencyMs
	group.BytesSent += metric.BytesSent
	group.BytesRecv += metric.BytesRecv
	group.Histogram[latencyBucket(metric.LatencyMs)]++
}

func (a *Aggregator) Snapshot() Snapshot {
	a.mu.Lock()
	defer a.mu.Unlock()
	groups := make(map[string]GroupSnapshot, len(a.groups))
	for key, value := range a.groups {
		copyValue := *value
		copyValue.Histogram = cloneHistogram(value.Histogram)
		groups[key] = copyValue
	}
	failures := a.interleaveFailures()
	return Snapshot{Total: a.total, Success: a.success, Fail: a.fail, Groups: groups, FailureSamples: failures}
}

// interleaveFailures 按顺序在各 group 之间轮询取样本，直到用完 failureLimit。
// 组内保持时间顺序，组间公平：只要有 N 个步骤失败过，前 N 条样本就覆盖 N 个步骤，
// 不会出现「一个步骤吃掉全部配额」。
func (a *Aggregator) interleaveFailures() []map[string]any {
	if a.failureLimit <= 0 || len(a.failureOrder) == 0 {
		return make([]map[string]any, 0)
	}
	limit := a.failureLimit
	total := 0
	for _, group := range a.failureOrder {
		if bucket := a.failures[group]; bucket != nil {
			total += bucket.count
		}
	}
	if total < limit {
		limit = total
	}
	out := make([]map[string]any, 0, limit)
	for cursor := 0; len(out) < limit; cursor++ {
		progressed := false
		for _, group := range a.failureOrder {
			bucket := a.failures[group]
			if bucket == nil || cursor >= bucket.count {
				continue
			}
			progressed = true
			start := (bucket.next - bucket.count + len(bucket.items)) % len(bucket.items)
			item := bucket.items[(start+cursor)%len(bucket.items)]
			out = append(out, cloneMap(item))
			if len(out) >= limit {
				break
			}
		}
		if !progressed {
			break
		}
	}
	return out
}

func PercentileMs(group GroupSnapshot, quantile float64) int64 {
	if group.Count <= 0 || quantile <= 0 {
		return 0
	}
	// Nearest-rank percentiles use ceil(q*n). Truncating here biased every
	// non-integral rank downward, which is especially misleading for small
	// groups (for three samples, p95 incorrectly selected the second sample).
	target := math.Ceil(float64(group.Count) * quantile)
	if target < 1 {
		target = 1
	}
	var prevBound int64 = 0
	var prevCumulative int64 = 0
	var cumulative int64 = 0
	for _, bound := range latencyBoundsMs {
		count := group.Histogram[bucketName(bound)]
		cumulative += count
		if cumulative >= int64(target) {
			if count <= 0 {
				return bound
			}
			// Linearly interpolate within the bucket to avoid staircase jumps
			fraction := (target - float64(prevCumulative)) / float64(count)
			if fraction < 0 {
				fraction = 0
			} else if fraction > 1 {
				fraction = 1
			}
			val := float64(prevBound) + float64(bound-prevBound)*fraction
			res := int64(math.Round(val))
			if res < 1 && group.LatencySum > 0 {
				res = 1
			}
			return res
		}
		prevBound = bound
		prevCumulative = cumulative
	}
	return latencyBoundsMs[len(latencyBoundsMs)-1]
}

// AvgMs returns the mean latency for a group, rounding a positive
// sub-millisecond average up to 1ms so a group with only fast-but-nonzero
// samples doesn't display as 0 (matching the historical exact-percentile
// loader behavior callers depended on).
func AvgMs(group GroupSnapshot) int64 {
	if group.Count <= 0 {
		return 0
	}
	avg := group.LatencySum / group.Count
	if group.LatencySum > 0 && avg == 0 {
		return 1
	}
	return avg
}

// MergeGroups combines multiple GroupSnapshots (e.g. per-step groups from the
// same Aggregator) into one, for callers that need an aggregate view across
// groups (an "overall" histogram/percentile) without re-scanning raw samples.
func MergeGroups(groups ...GroupSnapshot) GroupSnapshot {
	merged := GroupSnapshot{Histogram: map[string]int64{}}
	for _, group := range groups {
		merged.Count += group.Count
		merged.Success += group.Success
		merged.Fail += group.Fail
		merged.LatencySum += group.LatencySum
		merged.BytesSent += group.BytesSent
		merged.BytesRecv += group.BytesRecv
		for bucket, count := range group.Histogram {
			merged.Histogram[bucket] += count
		}
	}
	return merged
}

func latencyBucket(value int64) string {
	for _, bound := range latencyBoundsMs {
		if value <= bound {
			return bucketName(bound)
		}
	}
	return "+Inf"
}

func bucketName(value int64) string {
	return strconv.FormatInt(value, 10)
}

func cloneHistogram(source map[string]int64) map[string]int64 {
	result := make(map[string]int64, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func cloneMap(source map[string]any) map[string]any {
	result := make(map[string]any, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}
