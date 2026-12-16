package main

import (
	"encoding/csv"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/clientruntime"
)

const (
	businessTimelineFlushRows     = 100
	businessTimelineFlushInterval = time.Second
	maxBusinessErrorKeys          = 200
)

func incrementBoundedBusinessError(counter map[string]int, key string) {
	if counter == nil {
		return
	}
	key = strings.TrimSpace(key)
	if key == "" {
		key = "unknown"
	}
	if len(key) > 160 {
		key = key[:160]
	}
	if _, exists := counter[key]; !exists && len(counter) >= maxBusinessErrorKeys-1 {
		key = "other"
	}
	counter[key]++
}

type businessMetricSnapshot struct {
	scenarioAll      clientruntime.Snapshot
	scenarioSuccess  clientruntime.Snapshot
	interfaceAll     clientruntime.Snapshot
	interfaceSuccess clientruntime.Snapshot
	errorCounter     map[string]int
}

type businessMetricAccumulator struct {
	mu               sync.Mutex
	scenarioAll      *clientruntime.Aggregator
	scenarioSuccess  *clientruntime.Aggregator
	interfaceAll     *clientruntime.Aggregator
	interfaceSuccess *clientruntime.Aggregator
	errorCounter     map[string]int
}

func newBusinessMetricAccumulator() *businessMetricAccumulator {
	return &businessMetricAccumulator{
		scenarioAll:      clientruntime.NewAggregator(0),
		scenarioSuccess:  clientruntime.NewAggregator(0),
		interfaceAll:     clientruntime.NewAggregator(0),
		interfaceSuccess: clientruntime.NewAggregator(0),
		errorCounter:     map[string]int{},
	}
}

func (a *businessMetricAccumulator) add(metric BusinessMetric) {
	if a == nil {
		return
	}
	base := clientruntime.Metric{
		Success: metric.Success, LatencyMs: metric.LatencyMs,
		BytesSent: metric.BytesSent, BytesRecv: metric.BytesRecv,
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	base.Group = metric.Scenario
	a.scenarioAll.Add(base)
	if metric.Success {
		a.scenarioSuccess.Add(base)
	}
	base.Group = metric.Interface
	a.interfaceAll.Add(base)
	if metric.Success {
		a.interfaceSuccess.Add(base)
	} else {
		incrementBoundedBusinessError(a.errorCounter, metric.ErrorType)
	}
}

func (a *businessMetricAccumulator) snapshot() businessMetricSnapshot {
	if a == nil {
		empty := clientruntime.NewAggregator(0).Snapshot()
		return businessMetricSnapshot{
			scenarioAll: empty, scenarioSuccess: empty, interfaceAll: empty,
			interfaceSuccess: empty, errorCounter: map[string]int{},
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return businessMetricSnapshot{
		scenarioAll:      a.scenarioAll.Snapshot(),
		scenarioSuccess:  a.scenarioSuccess.Snapshot(),
		interfaceAll:     a.interfaceAll.Snapshot(),
		interfaceSuccess: a.interfaceSuccess.Snapshot(),
		errorCounter:     cloneBusinessCounter(a.errorCounter),
	}
}

func cloneBusinessCounter(source map[string]int) map[string]int {
	result := make(map[string]int, len(source))
	for key, value := range source {
		result[key] = value
	}
	return result
}

func businessTimelineBucketSeconds(totalDuration time.Duration) int {
	seconds := int(totalDuration.Seconds())
	if seconds <= 0 {
		seconds = 3600
	}
	bucket := (seconds + 1999) / 2000
	if bucket < 1 {
		bucket = 1
	}
	if bucket > 60 {
		bucket = 60
	}
	return bucket
}

type businessTimelineBucket struct {
	start      time.Time
	scenario   string
	iface      string
	samples    int
	success    int
	fail       int
	latencySum int64
	latencies  []int64
	bytesSent  int64
	bytesRecv  int64
	lastAt     time.Time
}

type businessTimelineWriter struct {
	mu        sync.Mutex
	file      *os.File
	writer    *csv.Writer
	bucketSec int
	bucketMs  int64
	buckets   map[int64]map[string]*businessTimelineBucket
	latestKey int64
	stop      chan struct{}
	done      chan struct{}
}

func newBusinessTimelineWriter(outputDir string, totalDuration time.Duration) (*businessTimelineWriter, error) {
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
	bucketSec := businessTimelineBucketSeconds(totalDuration)
	w := &businessTimelineWriter{
		file:      file,
		writer:    csv.NewWriter(file),
		bucketSec: bucketSec,
		bucketMs:  int64(bucketSec) * 1000,
		buckets:   map[int64]map[string]*businessTimelineBucket{},
		stop:      make(chan struct{}),
		done:      make(chan struct{}),
	}
	if err := w.writer.Write([]string{"at", "bucket_sec", "scenario", "interface", "samples", "success", "fail", "avg_ms", "p95_ms", "p99_ms", "bytes_sent", "bytes_recv", "error_type", "error_msg"}); err != nil {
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

func (w *businessTimelineWriter) write(metric BusinessMetric) error {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	key := (metric.At.UnixMilli() / w.bucketMs) * w.bucketMs
	group := w.buckets[key]
	if group == nil {
		group = map[string]*businessTimelineBucket{}
		w.buckets[key] = group
	}
	groupKey := metric.Scenario + "\x00" + metric.Interface
	bucket := group[groupKey]
	if bucket == nil {
		bucket = &businessTimelineBucket{
			start:    time.UnixMilli(key).UTC(),
			scenario: metric.Scenario,
			iface:    metric.Interface,
		}
		group[groupKey] = bucket
	}
	bucket.samples++
	bucket.bytesSent += metric.BytesSent
	bucket.bytesRecv += metric.BytesRecv
	if metric.Success {
		bucket.success++
		bucket.latencySum += metric.LatencyMs
		bucket.latencies = append(bucket.latencies, metric.LatencyMs)
	} else {
		bucket.fail++
	}
	if metric.At.After(bucket.lastAt) {
		bucket.lastAt = metric.At
	}
	if key > w.latestKey {
		w.latestKey = key
	}
	if w.latestKey > 0 {
		cutoff := w.latestKey - w.bucketMs
		for k, buckets := range w.buckets {
			if k < cutoff {
				w.writeBucketGroupLocked(buckets)
				delete(w.buckets, k)
			}
		}
	}
	return w.writer.Error()
}

func (w *businessTimelineWriter) writeBucketGroupLocked(buckets map[string]*businessTimelineBucket) {
	keys := make([]string, 0, len(buckets))
	for k := range buckets {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		bucket := buckets[k]
		if bucket == nil || bucket.samples == 0 {
			continue
		}
		avgMs, p95Ms, p99Ms := 0.0, 0.0, 0.0
		if bucket.success > 0 {
			avgMs = float64(bucket.latencySum) / float64(bucket.success)
			if len(bucket.latencies) > 0 {
				sorted := append([]int64(nil), bucket.latencies...)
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
				p95Ms, p99Ms = percentile(95), percentile(99)
			}
		}
		_ = w.writer.Write([]string{
			bucket.start.Format(time.RFC3339),
			strconv.Itoa(w.bucketSec),
			bucket.scenario,
			bucket.iface,
			strconv.Itoa(bucket.samples),
			strconv.Itoa(bucket.success),
			strconv.Itoa(bucket.fail),
			strconv.FormatFloat(avgMs, 'f', 2, 64),
			strconv.FormatFloat(p95Ms, 'f', 2, 64),
			strconv.FormatFloat(p99Ms, 'f', 2, 64),
			strconv.FormatInt(bucket.bytesSent, 10),
			strconv.FormatInt(bucket.bytesRecv, 10),
			"",
			"",
		})
	}
}

func (w *businessTimelineWriter) flushLoop() {
	ticker := time.NewTicker(businessTimelineFlushInterval)
	defer ticker.Stop()
	defer close(w.done)
	for {
		select {
		case <-ticker.C:
			w.mu.Lock()
			nowMs := time.Now().UnixMilli()
			for k, buckets := range w.buckets {
				if nowMs >= k+2*w.bucketMs {
					w.writeBucketGroupLocked(buckets)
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

func (w *businessTimelineWriter) flushLocked() error {
	keys := make([]int64, 0, len(w.buckets))
	for k := range w.buckets {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	for _, k := range keys {
		w.writeBucketGroupLocked(w.buckets[k])
		delete(w.buckets, k)
	}
	w.writer.Flush()
	return w.writer.Error()
}

func (w *businessTimelineWriter) close() error {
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
