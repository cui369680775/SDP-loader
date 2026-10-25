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
	timelineFlushRows     = 100
	timelineFlushInterval = time.Second
)

type loadRunResult struct {
	metrics     *loadMetricAccumulator
	timelineErr error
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
		a.errorTypes[metric.ErrorType]++
		incrementNestedCounter(a.perStepErrors, metric.Step, metric.ErrorType)
		if msg := strings.TrimSpace(metric.ErrorMsg); msg != "" {
			a.errorMessages[msg]++
			incrementNestedCounter(a.perStepErrorMsgs, metric.Step, msg)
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

type stepTimelineWriter struct {
	mu      sync.Mutex
	file    *os.File
	writer  *csv.Writer
	pending int
	stop    chan struct{}
	done    chan struct{}
}

func newStepTimelineWriter(outputDir string) (*stepTimelineWriter, error) {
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
	w := &stepTimelineWriter{file: file, writer: csv.NewWriter(file), stop: make(chan struct{}), done: make(chan struct{})}
	if err := w.writer.Write([]string{"at", "phase", "step", "success", "latency_ms", "status_code", "error_type", "error_msg"}); err != nil {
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
	if err := w.writer.Write([]string{
		metric.At.Format(time.RFC3339Nano), metric.Phase, metric.Step,
		strconv.FormatBool(metric.Success), strconv.FormatInt(metric.LatencyMs, 10),
		strconv.Itoa(metric.StatusCode), metric.ErrorType, metric.ErrorMsg,
	}); err != nil {
		return err
	}
	w.pending++
	if w.pending >= timelineFlushRows {
		return w.flushLocked()
	}
	return nil
}

func (w *stepTimelineWriter) flushLoop() {
	ticker := time.NewTicker(timelineFlushInterval)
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

func (w *stepTimelineWriter) flushLocked() error {
	w.writer.Flush()
	w.pending = 0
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
