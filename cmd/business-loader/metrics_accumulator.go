package main

import (
	"encoding/csv"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/clientruntime"
)

const (
	businessTimelineFlushRows     = 100
	businessTimelineFlushInterval = time.Second
)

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
		a.errorCounter[metric.ErrorType]++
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

type businessTimelineWriter struct {
	mu      sync.Mutex
	file    *os.File
	writer  *csv.Writer
	pending int
	stop    chan struct{}
	done    chan struct{}
}

func newBusinessTimelineWriter(outputDir string) (*businessTimelineWriter, error) {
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
	w := &businessTimelineWriter{file: file, writer: csv.NewWriter(file), stop: make(chan struct{}), done: make(chan struct{})}
	if err := w.writer.Write([]string{"at", "user", "scenario", "interface", "kind", "success", "latency_ms", "status_code", "bytes_sent", "bytes_recv", "error_type", "error_msg"}); err != nil {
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
	if err := w.writer.Write([]string{
		metric.At.Format(time.RFC3339Nano), metric.User, metric.Scenario, metric.Interface, metric.Kind,
		strconv.FormatBool(metric.Success), strconv.FormatInt(metric.LatencyMs, 10), strconv.Itoa(metric.StatusCode),
		strconv.FormatInt(metric.BytesSent, 10), strconv.FormatInt(metric.BytesRecv, 10), metric.ErrorType, metric.ErrorMsg,
	}); err != nil {
		return err
	}
	w.pending++
	if w.pending >= businessTimelineFlushRows {
		return w.flushLocked()
	}
	return nil
}

func (w *businessTimelineWriter) flushLoop() {
	ticker := time.NewTicker(businessTimelineFlushInterval)
	defer ticker.Stop()
	defer close(w.done)
	for {
		select {
		case <-ticker.C:
			w.mu.Lock()
			_ = w.flushLocked()
			w.mu.Unlock()
		case <-w.stop:
			return
		}
	}
}

func (w *businessTimelineWriter) flushLocked() error {
	w.writer.Flush()
	w.pending = 0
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
