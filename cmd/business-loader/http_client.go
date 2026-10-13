package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type businessHTTPClient struct {
	client *http.Client
	stats  *runtimeStats
}

type runtimeStats struct {
	activeUsers       int64
	maxUsers          int64
	activeConn        int64
	maxConn           int64
	newConn           int64
	connectionMu      sync.Mutex
	connectionBuckets map[int64]int64
	newConnPeakPerSec int64
	failureLimit      int
	failureSamples    chan BusinessFailureSample
}

func newBusinessHTTPClient(cfg BusinessConfig, stats *runtimeStats) *businessHTTPClient {
	if stats.connectionBuckets == nil {
		stats.connectionBuckets = make(map[int64]int64)
	}
	dialer := &net.Dialer{Timeout: cfg.Timeout}
	transport := &http.Transport{
		TLSClientConfig:   &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}, //nolint:gosec
		DisableKeepAlives: !cfg.KeepAlive,
		ForceAttemptHTTP2: true,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			conn, err := businessDialContext(ctx, network, address, cfg.WGInterface, dialer.Timeout)
			if err != nil {
				return nil, err
			}
			stats.recordConnectionOpened(time.Now())
			cur := atomic.AddInt64(&stats.activeConn, 1)
			updateMax(&stats.maxConn, cur)
			return &trackedConn{Conn: conn, onClose: func() { atomic.AddInt64(&stats.activeConn, -1) }}, nil
		},
	}
	return &businessHTTPClient{
		client: &http.Client{Timeout: cfg.Timeout, Transport: transport},
		stats:  stats,
	}
}

// recordConnectionOpened retains successful dials by their actual second so a
// parent job can calculate a truthful cross-namespace peak.
func (s *runtimeStats) recordConnectionOpened(at time.Time) {
	atomic.AddInt64(&s.newConn, 1)
	second := at.Unix()
	s.connectionMu.Lock()
	if s.connectionBuckets == nil {
		s.connectionBuckets = make(map[int64]int64)
	}
	s.connectionBuckets[second]++
	current := s.connectionBuckets[second]
	s.connectionMu.Unlock()
	updateMax(&s.newConnPeakPerSec, current)
}

func (s *runtimeStats) newConnectionPeakPerSec() float64 {
	return float64(atomic.LoadInt64(&s.newConnPeakPerSec))
}

func (s *runtimeStats) connectionRateBuckets() map[string]int64 {
	s.connectionMu.Lock()
	defer s.connectionMu.Unlock()
	if len(s.connectionBuckets) == 0 {
		return nil
	}
	buckets := make(map[string]int64, len(s.connectionBuckets))
	for second, count := range s.connectionBuckets {
		buckets[strconv.FormatInt(second, 10)] = count
	}
	return buckets
}

type trackedConn struct {
	net.Conn
	closed  atomic.Bool
	onClose func()
}

func (c *trackedConn) Close() error {
	if !c.closed.Swap(true) && c.onClose != nil {
		c.onClose()
	}
	return c.Conn.Close()
}

func (c *businessHTTPClient) doStep(ctx UserContext, scenario BusinessScenario, iface BusinessInterface) BusinessMetric {
	start := time.Now()
	metric := BusinessMetric{
		At:          start,
		User:        ctx.User,
		ScenarioID:  scenario.ID,
		Scenario:    scenario.Name,
		InterfaceID: iface.ID,
		Interface:   iface.Name,
		Kind:        iface.Kind,
	}
	req, requestPreview, missing, sent, err := buildHTTPRequest(ctx, iface)
	if err != nil {
		metric.Success = false
		metric.ErrorType = "request_build"
		metric.ErrorMsg = err.Error()
		c.recordFailure(metric, requestPreview, "", missing)
		return metric
	}
	metric.BytesSent = sent
	if len(missing) > 0 {
		metric.Success = false
		metric.ErrorType = "missing_variable"
		metric.ErrorMsg = "missing variables: " + strings.Join(missing, ",")
		c.recordFailure(metric, requestPreview, "", missing)
		return metric
	}

	resp, err := c.client.Do(req)
	metric.Duration = time.Since(start)
	metric.LatencyMs = metric.Duration.Milliseconds()
	if err != nil {
		metric.Success = false
		metric.ErrorType = "transport"
		metric.ErrorMsg = err.Error()
		c.recordFailure(metric, requestPreview, "", nil)
		return metric
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	metric.BytesRecv = int64(len(body))
	metric.StatusCode = resp.StatusCode
	responsePreview := string(body)
	if readErr != nil {
		metric.Success = false
		metric.ErrorType = "response_read"
		metric.ErrorMsg = readErr.Error()
		c.recordFailure(metric, requestPreview, responsePreview, nil)
		return metric
	}
	if err := validateResponse(resp.StatusCode, body, iface.Validation); err != nil {
		metric.Success = false
		metric.ErrorType = "validation"
		metric.ErrorMsg = err.Error()
		c.recordFailure(metric, requestPreview, responsePreview, nil)
		return metric
	}
	applyBusinessExtractors(ctx, iface.Extractors, resp.Header, body)
	metric.Success = true
	return metric
}

func buildHTTPRequest(ctx UserContext, iface BusinessInterface) (*http.Request, string, []string, int64, error) {
	method := strings.ToUpper(strings.TrimSpace(iface.Method))
	if method == "" {
		method = http.MethodGet
	}
	url, missingURL := renderString(iface.URL, ctx)
	headers, missingHeaders := renderMap(iface.Headers, ctx)
	body, missingBody := renderString(iface.Body, ctx)
	missing := append(append(missingURL, missingHeaders...), missingBody...)
	contentType := strings.ToLower(strings.TrimSpace(iface.ContentType))
	switch contentType {
	case "json":
		headers["Content-Type"] = "application/json"
	case "form-urlencoded":
		headers["Content-Type"] = "application/x-www-form-urlencoded"
	case "text":
		headers["Content-Type"] = "text/plain"
	}
	var reader io.Reader
	var sent int64
	if iface.Kind == "upload" && iface.Upload.FilePath != "" {
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		field := strings.TrimSpace(iface.Upload.FieldName)
		if field == "" {
			field = "file"
		}
		fileName := strings.TrimSpace(iface.Upload.FileName)
		if fileName == "" {
			fileName = filepath.Base(iface.Upload.FilePath)
		}
		part, err := writer.CreateFormFile(field, fileName)
		if err != nil {
			return nil, "", missing, 0, err
		}
		f, err := os.Open(iface.Upload.FilePath)
		if err != nil {
			return nil, "", missing, 0, err
		}
		_, copyErr := io.Copy(part, f)
		closeErr := f.Close()
		if copyErr != nil {
			return nil, "", missing, 0, copyErr
		}
		if closeErr != nil {
			return nil, "", missing, 0, closeErr
		}
		if err := writer.Close(); err != nil {
			return nil, "", missing, 0, err
		}
		reader = &buf
		sent = int64(buf.Len())
		headers["Content-Type"] = writer.FormDataContentType()
	} else if body != "" {
		reader = bytes.NewBufferString(body)
		sent = int64(len(body))
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		return nil, "", missing, sent, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	for k, v := range iface.Cookies {
		value, cookieMissing := renderString(v, ctx)
		missing = append(missing, cookieMissing...)
		req.AddCookie(&http.Cookie{Name: k, Value: value})
	}
	if body != "" && req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, requestPreview(method, url, headers, body), uniqueStrings(missing), sent, nil
}

func validateResponse(status int, body []byte, cfg ValidationConfig) error {
	allowed := cfg.StatusCodes
	if len(allowed) == 0 {
		allowed = []int{200, 201, 202, 204, 206, 301, 302}
	}
	ok := false
	for _, code := range allowed {
		if status == code {
			ok = true
			break
		}
	}
	if !ok {
		return fmt.Errorf("unexpected http status %d", status)
	}
	text := string(body)
	for _, item := range cfg.Contains {
		if item != "" && !strings.Contains(text, item) {
			return fmt.Errorf("response does not contain %q", item)
		}
	}
	if len(cfg.JSONEquals) > 0 {
		var data any
		if err := json.Unmarshal(body, &data); err != nil {
			return fmt.Errorf("json validation parse failed: %w", err)
		}
		for path, want := range cfg.JSONEquals {
			got, ok := jsonPathString(data, path)
			if !ok || got != want {
				return fmt.Errorf("json %s mismatch: got %q want %q", path, got, want)
			}
		}
	}
	return nil
}

func applyBusinessExtractors(ctx UserContext, extractors []Extractor, headers http.Header, body []byte) {
	if len(extractors) == 0 {
		return
	}
	var data any
	_ = json.Unmarshal(body, &data)
	if ctx.Business == nil {
		ctx.Business = map[string]string{}
	}
	for _, ext := range extractors {
		if strings.TrimSpace(ext.Name) == "" {
			continue
		}
		from := strings.ToLower(strings.TrimSpace(ext.From))
		switch from {
		case "header":
			if value := headers.Get(strings.TrimSpace(ext.Path)); value != "" {
				ctx.Business[ext.Name] = value
			}
		case "body":
			if value := extractBodyText(string(body), ext.Path); value != "" {
				ctx.Business[ext.Name] = value
			}
		default:
			if data != nil {
				if value, ok := jsonPathString(data, ext.Path); ok {
					ctx.Business[ext.Name] = value
				}
			}
		}
	}
}

func extractBodyText(body, rule string) string {
	rule = strings.TrimSpace(rule)
	if rule == "" {
		return strings.TrimSpace(body)
	}
	if strings.HasPrefix(rule, "contains:") {
		want := strings.TrimSpace(strings.TrimPrefix(rule, "contains:"))
		if want != "" && strings.Contains(body, want) {
			return want
		}
		return ""
	}
	if strings.HasPrefix(rule, "prefix:") {
		prefix := strings.TrimPrefix(rule, "prefix:")
		idx := strings.Index(body, prefix)
		if idx < 0 {
			return ""
		}
		return strings.TrimSpace(body[idx+len(prefix):])
	}
	return strings.TrimSpace(body)
}

func jsonPathString(data any, path string) (string, bool) {
	path = strings.TrimPrefix(strings.TrimSpace(path), "$.")
	if path == "" {
		return "", false
	}
	cur := data
	for _, part := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return "", false
		}
		cur, ok = m[part]
		if !ok {
			return "", false
		}
	}
	return strings.TrimSpace(fmt.Sprintf("%v", cur)), true
}

func (c *businessHTTPClient) recordFailure(metric BusinessMetric, request, response string, missing []string) {
	if c.stats.failureLimit <= 0 {
		return
	}
	sample := BusinessFailureSample{
		At:          metric.At,
		User:        metric.User,
		Scenario:    metric.Scenario,
		Interface:   metric.Interface,
		StatusCode:  metric.StatusCode,
		ErrorType:   metric.ErrorType,
		ErrorMsg:    metric.ErrorMsg,
		Request:     trimLong(request, 4000),
		Response:    trimLong(response, 4000),
		MissingVars: missing,
	}
	select {
	case c.stats.failureSamples <- sample:
	default:
	}
}

func requestPreview(method, url string, headers map[string]string, body string) string {
	b, _ := json.Marshal(map[string]any{"method": method, "url": url, "headers": headers, "body": body})
	return string(b)
}

func trimLong(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "...[truncated]"
}

func uniqueStrings(items []string) []string {
	set := map[string]bool{}
	for _, item := range items {
		if item != "" {
			set[item] = true
		}
	}
	return sortedKeys(set)
}

func updateMax(target *int64, value int64) {
	for {
		old := atomic.LoadInt64(target)
		if value <= old || atomic.CompareAndSwapInt64(target, old, value) {
			return
		}
	}
}
