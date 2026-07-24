package main

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// namespaceBusinessScenario mirrors the portable business scenario JSON. It is
// deliberately small: uploads/download persistence remain the responsibility of
// the dedicated business-loader, while pool traffic is HTTP/3-only.
type namespaceBusinessScenario struct {
	Interfaces []namespaceBusinessInterface `json:"interfaces"`
	Scenarios  []namespaceBusinessFlow      `json:"scenarios"`
}
type namespaceBusinessInterface struct {
	ID         string                       `json:"id"`
	Name       string                       `json:"name"`
	Kind       string                       `json:"kind"`
	Method     string                       `json:"method"`
	URL        string                       `json:"url"`
	Headers    map[string]string            `json:"headers"`
	Body       string                       `json:"body"`
	Validation namespaceBusinessValidation  `json:"validation"`
	Extractors []namespaceBusinessExtractor `json:"extractors"`
}
type namespaceBusinessValidation struct {
	StatusCodes []int             `json:"status_codes"`
	Contains    []string          `json:"contains"`
	JSONEquals  map[string]string `json:"json_equals"`
}
type namespaceBusinessExtractor struct {
	Name string `json:"name"`
	From string `json:"from"`
	Path string `json:"path"`
}
type namespaceBusinessFlow struct {
	ID       string                  `json:"id"`
	Name     string                  `json:"name"`
	Mode     string                  `json:"mode"`
	Disabled bool                    `json:"disabled"`
	ThinkMs  int                     `json:"think_ms"`
	Steps    []namespaceBusinessStep `json:"steps"`
}
type namespaceBusinessStep struct {
	InterfaceID string `json:"interface_id"`
	ThinkMs     int    `json:"think_ms"`
	Enabled     *bool  `json:"enabled,omitempty"`
}
type namespaceBusinessContext struct {
	User     string            `json:"user"`
	Username string            `json:"username"`
	CSV      map[string]string `json:"csv"`
	Control  map[string]string `json:"control"`
	Business map[string]string `json:"business"`
}
type namespaceBusinessMetric struct {
	At         time.Time `json:"at"`
	User       string    `json:"user"`
	Scenario   string    `json:"scenario"`
	Interface  string    `json:"interface"`
	Success    bool      `json:"success"`
	StatusCode int       `json:"status_code"`
	LatencyMs  int64     `json:"latency_ms"`
	BytesSent  int64     `json:"bytes_sent"`
	BytesRecv  int64     `json:"bytes_recv"`
	ErrorType  string    `json:"error_type,omitempty"`
	ErrorMsg   string    `json:"error_msg,omitempty"`
}
type namespaceBusinessTask struct {
	client int
	due    time.Time
}

var namespaceTemplateRE = regexp.MustCompile(`\$\{([A-Za-z0-9_.-]+)\}`)

func (s *Server) runNamespaceWorkerPoolBusinessJob(job *Job, scenarioPath string, instances []WireGuardClientInstance, rawContexts []json.RawMessage, req WireGuardClientsBusinessStartRequest) {
	started := time.Now()
	duration, err := time.ParseDuration(req.Duration)
	if err != nil {
		s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, err)
		return
	}
	if len(instances) == 0 || len(rawContexts) < len(instances) {
		s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, fmt.Errorf("namespace instances and contexts are required"))
		return
	}
	content, err := os.ReadFile(scenarioPath)
	if err != nil {
		s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, err)
		return
	}
	var scenario namespaceBusinessScenario
	if err := json.Unmarshal(content, &scenario); err != nil {
		s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, fmt.Errorf("parse business scenario: %w", err))
		return
	}
	interfaces := map[string]namespaceBusinessInterface{}
	for _, item := range scenario.Interfaces {
		interfaces[item.ID] = item
	}
	flows := make([]namespaceBusinessFlow, 0, len(scenario.Scenarios))
	for _, item := range scenario.Scenarios {
		if !item.Disabled && len(item.Steps) > 0 {
			flows = append(flows, item)
		}
	}
	if len(flows) == 0 || len(interfaces) == 0 {
		s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, fmt.Errorf("business scenario has no enabled requests"))
		return
	}
	contexts := make([]namespaceBusinessContext, len(instances))
	for i := range instances {
		if err := json.Unmarshal(rawContexts[i], &contexts[i]); err != nil {
			s.finishNamespaceBusinessJob(job, started, nil, nil, 0, 0, fmt.Errorf("parse context %d: %w", i+1, err))
			return
		}
		if contexts[i].User == "" {
			contexts[i].User = firstNonEmptyString(contexts[i].Username, instances[i].Username)
		}
		if contexts[i].Business == nil {
			contexts[i].Business = map[string]string{}
		}
	}
	workers := namespaceBusinessWorkerCount(len(instances))
	job.mu.Lock()
	job.Command = fmt.Sprintf("namespace QUIC business worker-pool clients=%d workers=%d duration=%s", len(instances), workers, duration)
	job.mu.Unlock()
	appendJobLog(job, fmt.Sprintf("namespace QUIC worker pool started: clients=%d workers=%d", len(instances), workers))
	stop := make(chan struct{})
	defer close(stop)
	var refreshWG sync.WaitGroup
	var refresh *wireGuardTokenKeepaliveStats
	if req.TokenRefreshSec > 0 {
		refresh = startWireGuardTokenKeepalive(job, instances, rawContexts, req.TokenRefreshSec, req.InsecureTLS, stop, &refreshWG)
	}
	tasks := make(chan namespaceBusinessTask, workers*2)
	metrics := make(chan namespaceBusinessMetric, workers*4)
	var workerWG sync.WaitGroup
	var queueTotal int64
	var queueCount int64
	var active int64
	var activePeak int64
	for n := 0; n < workers; n++ {
		workerWG.Add(1)
		go func(seed int64) {
			defer workerWG.Done()
			rng := rand.New(rand.NewSource(time.Now().UnixNano() + seed))
			for task := range tasks {
				queued := time.Since(task.due)
				atomic.AddInt64(&queueTotal, queued.Milliseconds())
				atomic.AddInt64(&queueCount, 1)
				nowActive := atomic.AddInt64(&active, 1)
				updateNamespaceBusinessMax(&activePeak, nowActive)
				flow := flows[rng.Intn(len(flows))]
				for _, step := range flow.Steps {
					if step.Enabled != nil && !*step.Enabled {
						continue
					}
					iface, ok := interfaces[step.InterfaceID]
					if !ok {
						continue
					}
					metrics <- doNamespaceBusinessStep(instances[task.client], &contexts[task.client], flow, iface, req)
					if step.ThinkMs > 0 {
						time.Sleep(time.Duration(step.ThinkMs) * time.Millisecond)
					}
				}
				atomic.AddInt64(&active, -1)
			}
		}(int64(n))
	}
	deadline := started.Add(duration)
	interval := time.Duration(req.PullIntervalSec) * time.Second
	if interval <= 0 {
		interval = time.Millisecond
	}
	go func() {
		defer close(tasks)
		next := make([]time.Time, len(instances))
		for i := range next {
			next[i] = started.Add(time.Duration(i%maxInt(1, minInt(len(instances), workers))) * time.Millisecond)
		}
		for time.Now().Before(deadline) {
			if mixedJobStopping(job) {
				return
			}
			now := time.Now()
			earliest := deadline
			submitted := false
			for i := range next {
				if !now.Before(next[i]) {
					select {
					case tasks <- namespaceBusinessTask{client: i, due: next[i]}:
						next[i] = now.Add(interval)
						submitted = true
					default:
					}
				}
				if next[i].Before(earliest) {
					earliest = next[i]
				}
			}
			if !submitted {
				wait := time.Until(earliest)
				if wait > 20*time.Millisecond {
					wait = 20 * time.Millisecond
				}
				if wait > 0 {
					time.Sleep(wait)
				}
			}
		}
	}()
	go func() { workerWG.Wait(); close(metrics) }()
	all := make([]namespaceBusinessMetric, 0, 1024)
	for metric := range metrics {
		all = append(all, metric)
	}
	close(stop)
	refreshWG.Wait()
	s.finishNamespaceBusinessJob(job, started, all, refresh, atomic.LoadInt64(&queueTotal), atomic.LoadInt64(&queueCount), nil)
}

func namespaceBusinessWorkerCount(clients int) int {
	if clients <= 0 {
		return 0
	}
	workers := clients / 200
	if workers < 4 {
		workers = 4
	}
	if workers > 64 {
		workers = 64
	}
	return workers
}

func doNamespaceBusinessStep(instance WireGuardClientInstance, ctx *namespaceBusinessContext, flow namespaceBusinessFlow, iface namespaceBusinessInterface, req WireGuardClientsBusinessStartRequest) namespaceBusinessMetric {
	started := time.Now()
	metric := namespaceBusinessMetric{At: started, User: ctx.User, Scenario: firstNonEmptyString(flow.Name, flow.ID), Interface: firstNonEmptyString(iface.Name, iface.ID)}
	method := strings.ToUpper(strings.TrimSpace(iface.Method))
	if method == "" {
		method = "GET"
	}
	target, missing := renderNamespaceBusiness(iface.URL, *ctx)
	headers, missingHeaders := renderNamespaceBusinessMap(iface.Headers, *ctx)
	body, missingBody := renderNamespaceBusiness(iface.Body, *ctx)
	missing = append(append(missing, missingHeaders...), missingBody...)
	if len(missing) > 0 {
		metric.ErrorType = "missing_variable"
		metric.ErrorMsg = "missing variables: " + strings.Join(uniqueNamespaceBusinessStrings(missing), ",")
		return metric
	}
	metric.BytesSent = int64(len(body))
	timeout, _ := time.ParseDuration(req.Timeout)
	response, status, responseHeaders, err := namespaceQUICDo(instance.Namespace, method, target, headers, []byte(body), req.InsecureTLS, timeout)
	metric.LatencyMs = time.Since(started).Milliseconds()
	metric.StatusCode = status
	metric.BytesRecv = int64(len(response))
	if err != nil {
		metric.ErrorType = "transport"
		metric.ErrorMsg = err.Error()
		return metric
	}
	if err := validateNamespaceBusinessResponse(status, response, iface.Validation); err != nil {
		metric.ErrorType = "validation"
		metric.ErrorMsg = err.Error()
		return metric
	}
	applyNamespaceBusinessExtractors(ctx, iface.Extractors, responseHeaders, response)
	metric.Success = true
	return metric
}

func renderNamespaceBusiness(input string, ctx namespaceBusinessContext) (string, []string) {
	missing := map[string]bool{}
	rendered := namespaceTemplateRE.ReplaceAllStringFunc(input, func(token string) string {
		name := namespaceTemplateRE.FindStringSubmatch(token)[1]
		for _, values := range []map[string]string{ctx.Business, ctx.Control, ctx.CSV} {
			if value, ok := values[name]; ok {
				return value
			}
		}
		if name == "user" && ctx.User != "" {
			return ctx.User
		}
		missing[name] = true
		return token
	})
	return rendered, sortedNamespaceBusinessKeys(missing)
}
func renderNamespaceBusinessMap(input map[string]string, ctx namespaceBusinessContext) (map[string]string, []string) {
	out := map[string]string{}
	missing := []string{}
	for key, value := range input {
		out[key], missing = renderNamespaceBusiness(value, ctx)
	}
	return out, missing
}
func sortedNamespaceBusinessKeys(values map[string]bool) []string {
	out := make([]string, 0, len(values))
	for key := range values {
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}
func validateNamespaceBusinessResponse(status int, body []byte, cfg namespaceBusinessValidation) error {
	allowed := cfg.StatusCodes
	if len(allowed) == 0 {
		allowed = []int{200, 201, 202, 204, 206, 301, 302}
	}
	ok := false
	for _, code := range allowed {
		if status == code {
			ok = true
		}
	}
	if !ok {
		return fmt.Errorf("unexpected HTTP status %d", status)
	}
	text := string(body)
	for _, part := range cfg.Contains {
		if part != "" && !strings.Contains(text, part) {
			return fmt.Errorf("response does not contain %q", part)
		}
	}
	if len(cfg.JSONEquals) > 0 {
		var value any
		if err := json.Unmarshal(body, &value); err != nil {
			return fmt.Errorf("json validation parse failed: %w", err)
		}
		for path, want := range cfg.JSONEquals {
			got, found := namespaceJSONPath(value, path)
			if !found || got != want {
				return fmt.Errorf("json %s mismatch", path)
			}
		}
	}
	return nil
}
func namespaceJSONPath(value any, path string) (string, bool) {
	cur := value
	for _, part := range strings.Split(strings.TrimPrefix(strings.TrimSpace(path), "$."), ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return "", false
		}
		var found bool
		cur, found = m[part]
		if !found {
			return "", false
		}
	}
	return fmt.Sprint(cur), true
}
func applyNamespaceBusinessExtractors(ctx *namespaceBusinessContext, extractors []namespaceBusinessExtractor, headers map[string][]string, body []byte) {
	var value any
	_ = json.Unmarshal(body, &value)
	for _, ext := range extractors {
		if ext.Name == "" {
			continue
		}
		switch strings.ToLower(ext.From) {
		case "header":
			if values := headers[ext.Path]; len(values) > 0 {
				ctx.Business[ext.Name] = values[0]
			}
		case "body":
			ctx.Business[ext.Name] = strings.TrimSpace(string(body))
		default:
			if v, ok := namespaceJSONPath(value, ext.Path); ok {
				ctx.Business[ext.Name] = v
			}
		}
	}
}
func (s *Server) finishNamespaceBusinessJob(job *Job, started time.Time, metrics []namespaceBusinessMetric, refresh *wireGuardTokenKeepaliveStats, queueTotal, queueCount int64, runErr error) {
	ended := time.Now()
	summary := map[string]any{"kind": "wireguard_clients_namespace_quic_worker_pool", "implementation": "namespace_quic_worker_pool_v1", "started_at": started, "finished_at": ended, "elapsed_sec": ended.Sub(started).Seconds(), "total_requests": len(metrics), "successful_count": 0, "failed_count": 0, "failure_samples": []map[string]any{}, "business_interfaces": map[string]any{}, "business_scenarios": map[string]any{}, "active_clients": 0, "queue_delay_avg_ms": 0}
	if queueCount > 0 {
		summary["queue_delay_avg_ms"] = float64(queueTotal) / float64(queueCount)
	}
	failures := summary["failure_samples"].([]map[string]any)
	interfaces := summary["business_interfaces"].(map[string]any)
	scenarios := summary["business_scenarios"].(map[string]any)
	for _, m := range metrics {
		if m.Success {
			summary["successful_count"] = intFromAny(summary["successful_count"]) + 1
		} else {
			summary["failed_count"] = intFromAny(summary["failed_count"]) + 1
			if len(failures) < 50 {
				failures = append(failures, map[string]any{"user": m.User, "scenario": m.Scenario, "interface": m.Interface, "error_type": m.ErrorType, "error": m.ErrorMsg})
			}
		}
		for groupIndex, groups := range []map[string]any{interfaces, scenarios} {
			key := m.Interface
			if groupIndex == 1 {
				key = m.Scenario
			}
			g := mapFromAny(groups[key])
			g["count"] = intFromAny(g["count"]) + 1
			if m.Success {
				g["success"] = intFromAny(g["success"]) + 1
			} else {
				g["fail"] = intFromAny(g["fail"]) + 1
			}
			groups[key] = g
		}
	}
	summary["failure_samples"] = failures
	total := intFromAny(summary["total_requests"])
	if total > 0 {
		summary["success_rate"] = float64(intFromAny(summary["successful_count"])) / float64(total)
		summary["business_rps"] = float64(total) / maxFloat(1, ended.Sub(started).Seconds())
	}
	if refresh != nil {
		summary["token_keepalive"] = refresh.snapshot()
	}
	writeJSONFile(filepath.Join(job.OutputDir, "summary.json"), summary)
	writeJSONFile(filepath.Join(job.OutputDir, "live_summary.json"), summary)
	job.mu.Lock()
	defer job.mu.Unlock()
	job.FinishedAt = ended
	if mixedJobStopping(job) {
		job.Status = "stopped"
		job.ExitCode = 130
	} else if runErr != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = runErr.Error()
	} else {
		job.Status = "done"
		job.ExitCode = 0
	}
}
func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}

func updateNamespaceBusinessMax(target *int64, value int64) {
	for {
		previous := atomic.LoadInt64(target)
		if value <= previous || atomic.CompareAndSwapInt64(target, previous, value) {
			return
		}
	}
}

func uniqueNamespaceBusinessStrings(values []string) []string {
	seen := map[string]bool{}
	for _, value := range values {
		if value != "" {
			seen[value] = true
		}
	}
	return sortedNamespaceBusinessKeys(seen)
}
