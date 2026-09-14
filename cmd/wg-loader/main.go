package main

import (
	"bytes"
	"crypto/tls"
	"encoding/csv"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Config struct {
	URL         string
	Method      string
	Body        string
	Headers     map[string]string
	Duration    time.Duration
	Concurrency int
	Timeout     time.Duration
	Insecure    bool
	BindIP      string
	OutputDir   string
}

type Metric struct {
	At         time.Time     `json:"at"`
	Success    bool          `json:"success"`
	StatusCode int           `json:"status_code"`
	LatencyMs  int64         `json:"latency_ms"`
	ErrorType  string        `json:"error_type,omitempty"`
	ErrorMsg   string        `json:"error_msg,omitempty"`
	Duration   time.Duration `json:"-"`
}

type Summary struct {
	Config          ConfigView     `json:"config"`
	RunStartedAt    time.Time      `json:"run_started_at"`
	RunEndedAt      time.Time      `json:"run_ended_at"`
	ElapsedSec      float64        `json:"elapsed_sec"`
	TotalRequests   int            `json:"total_requests"`
	SuccessfulCount int            `json:"successful_count"`
	FailedCount     int            `json:"failed_count"`
	SuccessRate     float64        `json:"success_rate"`
	RPS             float64        `json:"rps"`
	P50Ms           int64          `json:"p50_ms"`
	AvgMs           int64          `json:"avg_ms"`
	P95Ms           int64          `json:"p95_ms"`
	P99Ms           int64          `json:"p99_ms"`
	StatusCounter   map[string]int `json:"status_counter"`
	ErrorCounter    map[string]int `json:"error_counter"`
}

type ConfigView struct {
	URL         string            `json:"url"`
	Method      string            `json:"method"`
	DurationSec int               `json:"duration_sec"`
	Concurrency int               `json:"concurrency"`
	TimeoutMs   int64             `json:"timeout_ms"`
	InsecureTLS bool              `json:"insecure_tls"`
	BindIP      string            `json:"bind_ip"`
	Headers     map[string]string `json:"headers"`
}

func main() {
	cfg := parseFlags()
	if err := validateConfig(cfg); err != nil {
		fmt.Fprintf(os.Stderr, "invalid config: %v\n", err)
		os.Exit(2)
	}
	if err := os.MkdirAll(cfg.OutputDir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "create output dir failed: %v\n", err)
		os.Exit(2)
	}

	start := time.Now()
	metrics := runLoad(cfg)
	end := time.Now()

	summary := buildSummary(cfg, start, end, metrics)
	if err := writeOutputs(cfg.OutputDir, summary, metrics); err != nil {
		fmt.Fprintf(os.Stderr, "write outputs failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("done. summary: %s\n", filepath.Join(cfg.OutputDir, "summary.json"))
	fmt.Printf("done. timeline: %s\n", filepath.Join(cfg.OutputDir, "timeline.csv"))
}

func parseFlags() Config {
	url := flag.String("url", "", "target business url (through WireGuard route)")
	method := flag.String("method", http.MethodGet, "http method")
	body := flag.String("body", "", "request body string")
	headers := flag.String("headers", "", "http headers: k=v;k2=v2")
	duration := flag.Duration("duration", 1*time.Minute, "test duration")
	concurrency := flag.Int("concurrency", 50, "number of virtual users")
	timeout := flag.Duration("timeout", 10*time.Second, "request timeout")
	insecure := flag.Bool("insecure", true, "skip tls verify")
	bindIP := flag.String("bind-ip", "", "optional local source ip bind (wg client ip)")
	output := flag.String("output", filepath.Join("results", "wg-loader-"+time.Now().Format("20060102-150405")), "output directory")
	flag.Parse()

	return Config{
		URL:         strings.TrimSpace(*url),
		Method:      strings.ToUpper(strings.TrimSpace(*method)),
		Body:        *body,
		Headers:     parseHeaders(*headers),
		Duration:    *duration,
		Concurrency: *concurrency,
		Timeout:     *timeout,
		Insecure:    *insecure,
		BindIP:      strings.TrimSpace(*bindIP),
		OutputDir:   *output,
	}
}

func parseHeaders(raw string) map[string]string {
	out := map[string]string{}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return out
	}
	parts := strings.Split(raw, ";")
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		kv := strings.SplitN(item, "=", 2)
		if len(kv) != 2 {
			continue
		}
		k := strings.TrimSpace(kv[0])
		v := strings.TrimSpace(kv[1])
		if k != "" {
			out[k] = v
		}
	}
	return out
}

func validateConfig(cfg Config) error {
	if cfg.URL == "" {
		return fmt.Errorf("url is required")
	}
	if cfg.Duration <= 0 {
		return fmt.Errorf("duration must be > 0")
	}
	if cfg.Concurrency <= 0 {
		return fmt.Errorf("concurrency must be > 0")
	}
	if cfg.Timeout <= 0 {
		return fmt.Errorf("timeout must be > 0")
	}
	if cfg.Method == "" {
		return fmt.Errorf("method is required")
	}
	return nil
}

func runLoad(cfg Config) []Metric {
	deadline := time.Now().Add(cfg.Duration)
	metricsCh := make(chan Metric, 4096)

	var all []Metric
	var mu sync.Mutex
	var collect sync.WaitGroup
	collect.Add(1)
	go func() {
		defer collect.Done()
		for m := range metricsCh {
			mu.Lock()
			all = append(all, m)
			mu.Unlock()
		}
	}()

	var addr *net.TCPAddr
	if cfg.BindIP != "" {
		addr = &net.TCPAddr{IP: net.ParseIP(cfg.BindIP)}
	}

	transport := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: cfg.Insecure}, //nolint:gosec
		DialContext: (&net.Dialer{
			Timeout:   cfg.Timeout,
			LocalAddr: addr,
		}).DialContext,
		ForceAttemptHTTP2: true,
	}
	client := &http.Client{
		Timeout:   cfg.Timeout,
		Transport: transport,
	}
	defer transport.CloseIdleConnections()

	var reqID uint64
	var workers sync.WaitGroup
	for i := 0; i < cfg.Concurrency; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for time.Now().Before(deadline) {
				_ = atomic.AddUint64(&reqID, 1)
				metricsCh <- doOnce(client, cfg)
			}
		}()
	}

	workers.Wait()
	close(metricsCh)
	collect.Wait()
	return all
}

func doOnce(client *http.Client, cfg Config) Metric {
	start := time.Now()
	req, err := http.NewRequest(cfg.Method, cfg.URL, bytes.NewBufferString(cfg.Body))
	if err != nil {
		return Metric{
			At:        time.Now(),
			Success:   false,
			ErrorType: "request_build",
			ErrorMsg:  err.Error(),
		}
	}
	for k, v := range cfg.Headers {
		req.Header.Set(k, v)
	}
	if cfg.Body != "" && req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := client.Do(req)
	lat := time.Since(start)
	m := Metric{
		At:        time.Now(),
		LatencyMs: lat.Milliseconds(),
		Duration:  lat,
	}
	if err != nil {
		m.Success = false
		m.ErrorMsg = err.Error()
		m.ErrorType = classifyError(err)
		return m
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)

	m.StatusCode = resp.StatusCode
	m.Success = resp.StatusCode >= 200 && resp.StatusCode < 400
	if !m.Success {
		m.ErrorType = "http_status"
		m.ErrorMsg = strconv.Itoa(resp.StatusCode)
	}
	return m
}

func classifyError(err error) string {
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "timeout"):
		return "timeout"
	case strings.Contains(msg, "connection refused"), strings.Contains(msg, "actively refused"):
		return "connection_refused"
	case strings.Contains(msg, "no route to host"), strings.Contains(msg, "network is unreachable"):
		return "route_unreachable"
	case strings.Contains(msg, "tls"):
		return "tls"
	default:
		return "other"
	}
}

func buildSummary(cfg Config, start, end time.Time, metrics []Metric) Summary {
	durations := make([]time.Duration, 0, len(metrics))
	successCount := 0
	statusCounter := map[string]int{}
	errorCounter := map[string]int{}
	for _, m := range metrics {
		durations = append(durations, m.Duration)
		if m.Success {
			successCount++
		} else {
			if m.ErrorType != "" {
				errorCounter[m.ErrorType]++
			}
		}
		statusKey := strconv.Itoa(m.StatusCode)
		if m.StatusCode == 0 {
			statusKey = "0"
		}
		statusCounter[statusKey]++
	}
	elapsedSec := end.Sub(start).Seconds()
	if elapsedSec <= 0 {
		elapsedSec = 1
	}
	total := len(metrics)
	successRate := 0.0
	if total > 0 {
		successRate = float64(successCount) / float64(total)
	}

	return Summary{
		Config: ConfigView{
			URL:         cfg.URL,
			Method:      cfg.Method,
			DurationSec: int(cfg.Duration.Seconds()),
			Concurrency: cfg.Concurrency,
			TimeoutMs:   cfg.Timeout.Milliseconds(),
			InsecureTLS: cfg.Insecure,
			BindIP:      cfg.BindIP,
			Headers:     cfg.Headers,
		},
		RunStartedAt:    start,
		RunEndedAt:      end,
		ElapsedSec:      elapsedSec,
		TotalRequests:   total,
		SuccessfulCount: successCount,
		FailedCount:     total - successCount,
		SuccessRate:     successRate,
		RPS:             float64(total) / elapsedSec,
		P50Ms:           percentileMs(durations, 50),
		AvgMs:           averageDurationMs(durations),
		P95Ms:           percentileMs(durations, 95),
		P99Ms:           percentileMs(durations, 99),
		StatusCounter:   statusCounter,
		ErrorCounter:    errorCounter,
	}
}

func averageDurationMs(durations []time.Duration) int64 {
	if len(durations) == 0 {
		return 0
	}
	var total int64
	for _, d := range durations {
		total += d.Milliseconds()
	}
	return total / int64(len(durations))
}

func percentileMs(durations []time.Duration, p int) int64 {
	if len(durations) == 0 {
		return 0
	}
	cp := make([]time.Duration, len(durations))
	copy(cp, durations)
	sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
	if p <= 0 {
		return cp[0].Milliseconds()
	}
	if p >= 100 {
		return cp[len(cp)-1].Milliseconds()
	}
	rank := int(float64(len(cp)-1) * (float64(p) / 100.0))
	return cp[rank].Milliseconds()
}

// writeFileAtomic writes via a temp file + rename so a concurrent reader (the
// Agent polls summary.json while this process is running) never observes a
// truncated or partially-written file.
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.tmp-%d", filepath.Base(path), time.Now().UnixNano()))
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	// Windows does not reliably replace an existing destination with Rename.
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err != nil {
		if writeErr := os.WriteFile(path, data, perm); writeErr == nil {
			_ = os.Remove(tmp)
			return nil
		}
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func writeOutputs(dir string, summary Summary, metrics []Metric) error {
	sumPath := filepath.Join(dir, "summary.json")
	data, err := json.MarshalIndent(summary, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(sumPath, data, 0o644); err != nil {
		return err
	}

	csvPath := filepath.Join(dir, "timeline.csv")
	f, err := os.Create(csvPath)
	if err != nil {
		return err
	}
	defer f.Close()

	w := csv.NewWriter(f)
	defer w.Flush()
	if err := w.Write([]string{"at", "success", "status_code", "latency_ms", "error_type", "error_msg"}); err != nil {
		return err
	}
	for _, m := range metrics {
		if err := w.Write([]string{
			m.At.Format(time.RFC3339Nano),
			strconv.FormatBool(m.Success),
			strconv.Itoa(m.StatusCode),
			strconv.FormatInt(m.LatencyMs, 10),
			m.ErrorType,
			m.ErrorMsg,
		}); err != nil {
			return err
		}
	}
	return nil
}
