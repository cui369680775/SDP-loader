package main

import (
	"encoding/csv"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/clientruntime"
)

const (
	timelineFlushRows     = 100
	timelineFlushInterval = time.Second
	maxErrorCounterKeys   = 200
	maxStepErrorKeys      = 60
)

var (
	errorEndpointPortRE = regexp.MustCompile(`(?i)(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]):\d{1,5}`)
	errorTimestampRE    = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b`)
	errorHexIDRE        = regexp.MustCompile(`\b[0-9a-fA-F]{16,}\b`)
)

func normalizeMetricErrorMessage(message string) string {
	text := strings.Join(strings.Fields(strings.TrimSpace(message)), " ")
	if text == "" {
		return ""
	}
	text = errorEndpointPortRE.ReplaceAllString(text, "HOST:PORT")
	text = errorTimestampRE.ReplaceAllString(text, "TIME")
	text = errorHexIDRE.ReplaceAllString(text, "ID")
	if len(text) > 240 {
		text = text[:240] + "..."
	}
	return text
}

func incrementBoundedCounter(counter map[string]int, key string, limit int) {
	if counter == nil {
		return
	}
	key = strings.TrimSpace(key)
	if key == "" {
		key = "unknown"
	}
	if _, exists := counter[key]; !exists && limit > 1 && len(counter) >= limit-1 {
		key = "other"
	}
	counter[key]++
}

type loadRunResult struct {
	metrics     *loadMetricAccumulator
	timelineErr error
	// failure records a fatal acceptance error (for example the identity pool
	// cannot cover the requested concurrency). main writes the summary and then
	// exits non-zero so the Agent/Manager/GUI never report such a run as done.
	failure     string
	concurrency struct {
		target  int
		peak    int
		reached bool
	}
	identityPool   IdentityPoolStats
	rateLimitStats RateLimitStats
}

type loadMetricSnapshot struct {
	all              clientruntime.Snapshot
	success          clientruntime.Snapshot
	stageAll         clientruntime.Snapshot
	stageSuccess     clientruntime.Snapshot
	errorTypes       map[string]int
	perStepErrors    map[string]map[string]int
	errorMessages    map[string]int
	perStepErrorMsgs map[string]map[string]int
}

type loadMetricAccumulator struct {
	mu               sync.Mutex
	cfg              Config
	started          time.Time
	all              *clientruntime.Aggregator
	success          *clientruntime.Aggregator
	stageAll         *clientruntime.Aggregator
	stageSuccess     *clientruntime.Aggregator
	errorTypes       map[string]int
	perStepErrors    map[string]map[string]int
	errorMessages    map[string]int
	perStepErrorMsgs map[string]map[string]int
}

func newLoadMetricAccumulator(cfg Config, started time.Time) *loadMetricAccumulator {
	// Aggregator 已按 step 分桶，这里是每步上限。
	// 0 表示调用方没指定（老 Agent/测试），用默认值；负数才是显式关闭。
	failureLimit := cfg.FailureSampleLimit
	if failureLimit == 0 {
		failureLimit = clientruntime.DefaultFailureSampleLimit
	}
	if failureLimit < 0 {
		failureLimit = 0
	}
	return &loadMetricAccumulator{
		cfg:              cfg,
		started:          started,
		all:              clientruntime.NewAggregator(failureLimit),
		success:          clientruntime.NewAggregator(0),
		stageAll:         clientruntime.NewAggregator(0),
		stageSuccess:     clientruntime.NewAggregator(0),
		errorTypes:       map[string]int{},
		perStepErrors:    map[string]map[string]int{},
		errorMessages:    map[string]int{},
		perStepErrorMsgs: map[string]map[string]int{},
	}
}

func (a *loadMetricAccumulator) add(metric StepMetric) {
	if a == nil {
		return
	}
	latencyMs := metric.LatencyMs
	if latencyMs == 0 && metric.Duration > 0 {
		latencyMs = metric.Duration.Milliseconds()
	}
	base := clientruntime.Metric{Group: metric.Step, Success: metric.Success, LatencyMs: latencyMs}
	if !metric.Success {
		base.Failure = map[string]any{
			"at":          metric.At,
			"user":        metric.User,
			"step":        metric.Step,
			"status_code": metric.StatusCode,
			"error_type":  metric.ErrorType,
			"error_msg":   metric.ErrorMsg,
			"request":     trimEvidence(metric.Request, 4000),
			"response":    trimEvidence(metric.Response, 4000),
		}
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	a.all.Add(base)
	if metric.Success {
		a.success.Add(base)
	} else {
		incrementBoundedCounter(a.errorTypes, metric.ErrorType, maxErrorCounterKeys)
		incrementNestedCounter(a.perStepErrors, metric.Step, metric.ErrorType)
		if msg := normalizeMetricErrorMessage(metric.ErrorMsg); msg != "" {
			incrementBoundedCounter(a.errorMessages, msg, maxErrorCounterKeys)
			if a.perStepErrorMsgs[metric.Step] == nil {
				a.perStepErrorMsgs[metric.Step] = map[string]int{}
			}
			incrementBoundedCounter(a.perStepErrorMsgs[metric.Step], msg, maxStepErrorKeys)
		}
	}
	if stageKey := loadMetricStageKey(a.cfg, a.started, metric); stageKey != "" {
		base.Group = stageKey
		base.Failure = nil
		a.stageAll.Add(base)
		if metric.Success {
			a.stageSuccess.Add(base)
		}
	}
}

func (a *loadMetricAccumulator) snapshot() loadMetricSnapshot {
	if a == nil {
		return loadMetricSnapshot{
			all: clientruntime.NewAggregator(0).Snapshot(), success: clientruntime.NewAggregator(0).Snapshot(),
			stageAll: clientruntime.NewAggregator(0).Snapshot(), stageSuccess: clientruntime.NewAggregator(0).Snapshot(),
			errorTypes: map[string]int{}, perStepErrors: map[string]map[string]int{},
			errorMessages: map[string]int{}, perStepErrorMsgs: map[string]map[string]int{},
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return loadMetricSnapshot{
		all:              a.all.Snapshot(),
		success:          a.success.Snapshot(),
		stageAll:         a.stageAll.Snapshot(),
		stageSuccess:     a.stageSuccess.Snapshot(),
		errorTypes:       cloneIntCounter(a.errorTypes),
		perStepErrors:    cloneNestedIntCounter(a.perStepErrors),
		errorMessages:    cloneIntCounter(a.errorMessages),
		perStepErrorMsgs: cloneNestedIntCounter(a.perStepErrorMsgs),
	}
}

func loadMetricStageKey(cfg Config, started time.Time, metric StepMetric) string {
	if cfg.LoadPlan != nil {
		if stage, ok := cfg.LoadPlan.StageAt(metric.At.Sub(started)); ok {
			return stage.ID
		}
		return ""
	}
	if phase := strings.TrimSpace(metric.Phase); phase != "" {
		return phase
	}
	return "固定负载"
}

func incrementNestedCounter(counter map[string]map[string]int, outer, inner string) {
	if counter[outer] == nil {
		counter[outer] = map[string]int{}
	}
	counter[outer][inner]++
}

func cloneIntCounter(source map[string]int) map[string]int {
	result := make(map[string]int, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func cloneNestedIntCounter(source map[string]map[string]int) map[string]map[string]int {
	result := make(map[string]map[string]int, len(source))
	for key, value := range source {
		result[key] = cloneIntCounter(value)
	}
	return result
}

// timelineBucketSeconds keeps timeline.csv bounded for multi-day runs: at most
// roughly 2000-3000 bucket rows regardless of duration or request rate.
// Short runs (<10s) keep 1s buckets for detail; regular runs use at least 5s
// buckets so each row carries enough samples for a stable P95/P99 instead of
// letting a handful of requests swing the percentile between fast and slow
// paths.
func timelineBucketSeconds(totalDuration time.Duration) int {
	seconds := int(totalDuration.Seconds())
	if seconds <= 0 {
		seconds = 3600
	}
	bucket := (seconds + 1999) / 2000
	if bucket < 1 {
		bucket = 1
	}
	if seconds >= 10 && bucket < 5 {
		bucket = 5
	}
	if bucket > 60 {
		bucket = 60
	}
	return bucket
}

type stepTimelineBucket struct {
	start  time.Time
	phase  string
	stat   stepLatencyStat
	byStep map[string]*stepLatencyStat
	lastAt time.Time
}

type stepLatencyStat struct {
	samples    int
	success    int
	fail       int
	latencySum int64
	latencies  []int64
}

func (s *stepLatencyStat) add(metric StepMetric) {
	s.samples++
	if metric.Success {
		s.success++
		s.latencySum += metric.LatencyMs
		s.latencies = append(s.latencies, metric.LatencyMs)
	} else {
		s.fail++
	}
}

type stepTimelineWriter struct {
	mu        sync.Mutex
	file      *os.File
	writer    *csv.Writer
	bucketSec int
	bucketMs  int64
	buckets   map[int64]*stepTimelineBucket
	latestKey int64
	stop      chan struct{}
	done      chan struct{}
}

func newStepTimelineWriter(outputDir string, totalDuration time.Duration) (*stepTimelineWriter, error) {
	if strings.TrimSpace(outputDir) == "" {
		return nil, nil
	}
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return nil, err
	}
	file, err := os.Create(filepath.Join(outputDir, "timeline.csv"))
	if err != nil {
		return nil, err
	}
	bucketSec := timelineBucketSeconds(totalDuration)
	w := &stepTimelineWriter{
		file:      file,
		writer:    csv.NewWriter(file),
		bucketSec: bucketSec,
		bucketMs:  int64(bucketSec) * 1000,
		buckets:   map[int64]*stepTimelineBucket{},
		stop:      make(chan struct{}),
		done:      make(chan struct{}),
	}
	if err := w.writer.Write([]string{"at", "bucket_sec", "phase", "step", "samples", "success", "fail", "avg_ms", "p95_ms", "p99_ms", "error_type", "error_msg"}); err != nil {
		_ = file.Close()
		return nil, err
	}
	w.writer.Flush()
	if err := w.writer.Error(); err != nil {
		_ = file.Close()
		return nil, err
	}
	go w.flushLoop()
	return w, nil
}

func (w *stepTimelineWriter) write(metric StepMetric) error {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	key := (metric.At.UnixMilli() / w.bucketMs) * w.bucketMs
	bucket := w.buckets[key]
	if bucket == nil {
		bucket = &stepTimelineBucket{start: time.UnixMilli(key).UTC(), phase: metric.Phase}
		w.buckets[key] = bucket
	}
	if bucket.phase == "" && metric.Phase != "" {
		bucket.phase = metric.Phase
	}
	bucket.stat.add(metric)
	// 同一时间桶内再按步骤拆分：整体行（step 为空）保留全部步骤的混合口径，
	// 每个步骤另写一行，供趋势按接口下钻。只有整体行参与“总体趋势”的汇总，
	// 下游解析器必须跳过 step 非空的行，否则会重复计数。
	if step := strings.TrimSpace(metric.Step); step != "" {
		if bucket.byStep == nil {
			bucket.byStep = map[string]*stepLatencyStat{}
		}
		stat := bucket.byStep[step]
		if stat == nil {
			stat = &stepLatencyStat{}
			bucket.byStep[step] = stat
		}
		stat.add(metric)
	}
	if metric.At.After(bucket.lastAt) {
		bucket.lastAt = metric.At
	}
	if key > w.latestKey {
		w.latestKey = key
	}
	// Emit closed buckets eagerly; two recent buckets stay open for out-of-order writes.
	if w.latestKey > 0 {
		cutoff := w.latestKey - w.bucketMs
		for k := range w.buckets {
			if k < cutoff {
				w.writeBucketLocked(w.buckets[k])
				delete(w.buckets, k)
			}
		}
	}
	return w.writer.Error()
}

func (w *stepTimelineWriter) writeBucketLocked(bucket *stepTimelineBucket) {
	if bucket == nil || bucket.stat.samples == 0 {
		return
	}
	w.writeStatRowLocked(bucket, "", &bucket.stat)
	if len(bucket.byStep) == 0 {
		return
	}
	names := make([]string, 0, len(bucket.byStep))
	for name := range bucket.byStep {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		w.writeStatRowLocked(bucket, name, bucket.byStep[name])
	}
}

func (w *stepTimelineWriter) writeStatRowLocked(bucket *stepTimelineBucket, step string, stat *stepLatencyStat) {
	avgMs := 0.0
	p95Ms := 0.0
	p99Ms := 0.0
	if stat.success > 0 {
		avgMs = float64(stat.latencySum) / float64(stat.success)
		p95Ms, p99Ms = latencyPercentiles(stat.latencies)
	}
	_ = w.writer.Write([]string{
		bucket.start.Format(time.RFC3339),
		strconv.Itoa(w.bucketSec),
		bucket.phase,
		step,
		strconv.Itoa(stat.samples),
		strconv.Itoa(stat.success),
		strconv.Itoa(stat.fail),
		strconv.FormatFloat(avgMs, 'f', 2, 64),
		strconv.FormatFloat(p95Ms, 'f', 2, 64),
		strconv.FormatFloat(p99Ms, 'f', 2, 64),
		"",
		"",
	})
}

func latencyPercentiles(values []int64) (float64, float64) {
	if len(values) == 0 {
		return 0, 0
	}
	sorted := append([]int64(nil), values...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	percentile := func(p float64) float64 {
		index := int(math.Ceil((p/100)*float64(len(sorted)))) - 1
		if index < 0 {
			index = 0
		}
		if index >= len(sorted) {
			index = len(sorted) - 1
		}
		return float64(sorted[index])
	}
	return percentile(95), percentile(99)
}

func (w *stepTimelineWriter) flushLoop() {
	ticker := time.NewTicker(timelineFlushInterval)
	defer ticker.Stop()
	defer close(w.done)
	for {
		select {
		case <-ticker.C:
			w.mu.Lock()
			nowMs := time.Now().UnixMilli()
			for k, bucket := range w.buckets {
				// Keep one bucket of grace for late-arriving metrics.
				if nowMs >= k+2*w.bucketMs {
					w.writeBucketLocked(bucket)
					delete(w.buckets, k)
				}
			}
			w.writer.Flush()
			w.mu.Unlock()
		case <-w.stop:
			return
		}
	}
}

func (w *stepTimelineWriter) flushLocked() error {
	keys := make([]int64, 0, len(w.buckets))
	for k := range w.buckets {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	for _, k := range keys {
		w.writeBucketLocked(w.buckets[k])
		delete(w.buckets, k)
	}
	w.writer.Flush()
	return w.writer.Error()
}

func (w *stepTimelineWriter) close() error {
	if w == nil {
		return nil
	}
	close(w.stop)
	<-w.done
	w.mu.Lock()
	err := w.flushLocked()
	w.mu.Unlock()
	closeErr := w.file.Close()
	if err != nil {
		return err
	}
	return closeErr
}
