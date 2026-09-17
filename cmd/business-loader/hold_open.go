package main

import (
	"crypto/tls"
	"fmt"
	"net"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// runBusinessHoldOpen validates transport connection capacity independently
// from HTTP request volume. Each successful TCP/TLS dial stays open until the
// planned duration ends, so max_conn is a real hold-open observation.
func runBusinessHoldOpen(cfg BusinessConfig, scenarioFile BusinessScenarioFile, contexts []UserContext) BusinessRunResult {
	result := BusinessRunResult{metricState: newBusinessMetricAccumulator()}
	stats := &runtimeStats{
		failureLimit:      cfg.FailureSampleLimit,
		failureSamples:    make(chan BusinessFailureSample, maxInt(1, cfg.FailureSampleLimit)),
		connectionBuckets: make(map[int64]int64),
	}
	start := time.Now()
	target, err := firstHoldOpenTarget(scenarioFile)
	if err != nil {
		result.WGStatsError = err.Error()
		close(stats.failureSamples)
		return result
	}
	if cfg.Duration <= 0 {
		cfg.Duration = time.Minute
	}
	deadline := start.Add(cfg.Duration)
	connections := make([]net.Conn, 0, cfg.Concurrency)
	var wg sync.WaitGroup
	var nextContext uint64
	var rate <-chan time.Time
	var ticker *time.Ticker
	if cfg.RPS > 0 {
		interval := time.Duration(float64(time.Second) / cfg.RPS)
		if interval <= 0 {
			interval = time.Nanosecond
		}
		ticker = time.NewTicker(interval)
		rate = ticker.C
		defer ticker.Stop()
	}
	var connMu sync.Mutex
	for i := 0; i < cfg.Concurrency; i++ {
		if time.Now().After(deadline) {
			break
		}
		if rate != nil {
			select {
			case <-rate:
			case <-time.After(time.Until(deadline)):
				break
			}
			if !time.Now().Before(deadline) {
				break
			}
		}
		ctxName := "hold-open"
		if len(contexts) > 0 {
			ctxName = contexts[int(atomic.AddUint64(&nextContext, 1)-1)%len(contexts)].User
		}
		conn, dialErr := dialHoldOpenTarget(target, cfg)
		if dialErr != nil {
			stats.recordHoldOpenFailure(ctxName, target.String(), dialErr)
			continue
		}
		stats.recordConnectionOpened(time.Now())
		active := atomic.AddInt64(&stats.activeConn, 1)
		updateMax(&stats.maxConn, active)
		connMu.Lock()
		connections = append(connections, conn)
		connMu.Unlock()
	}

	for _, conn := range connections {
		wg.Add(1)
		go func(c net.Conn) {
			defer wg.Done()
			defer c.Close()
			timer := time.NewTimer(time.Until(deadline))
			if !timer.Stop() {
				<-timer.C
			}
			if timer.Reset(time.Until(deadline)) {
				<-timer.C
			}
			atomic.AddInt64(&stats.activeConn, -1)
		}(conn)
	}
	wg.Wait()
	result.Capacity = BusinessCapacitySummary{
		MaxVirtualUsers:                  int64(cfg.Concurrency),
		MaxBusinessUsers:                 int64(len(connections)),
		MaxBusinessTCPTLSConnections:     atomic.LoadInt64(&stats.maxConn),
		NewBusinessConnections:           atomic.LoadInt64(&stats.newConn),
		NewBusinessConnectionsPerSecPeak: stats.newConnectionPeakPerSec(),
		ConnectionMode:                   "hold_open",
	}
	close(stats.failureSamples)
	for sample := range stats.failureSamples {
		result.FailureSample = append(result.FailureSample, sample)
	}
	return result
}

func firstHoldOpenTarget(file BusinessScenarioFile) (*url.URL, error) {
	interfaces := interfaceIndex(file)
	for _, scenario := range enabledBusinessScenarios(file.Scenarios) {
		for _, step := range scenario.Steps {
			if iface, ok := interfaces[step.InterfaceID]; ok {
				return parseHoldOpenURL(iface.URL)
			}
		}
	}
	for _, iface := range file.Interfaces {
		return parseHoldOpenURL(iface.URL)
	}
	return nil, fmt.Errorf("hold_open requires at least one business interface")
}

func parseHoldOpenURL(raw string) (*url.URL, error) {
	target, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || target.Host == "" {
		return nil, fmt.Errorf("hold_open target URL is invalid: %q", raw)
	}
	if target.Scheme != "http" && target.Scheme != "https" {
		return nil, fmt.Errorf("hold_open target URL must use http or https: %q", raw)
	}
	return target, nil
}

func dialHoldOpenTarget(target *url.URL, cfg BusinessConfig) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: cfg.Timeout}
	if target.Scheme == "https" {
		return tls.DialWithDialer(dialer, "tcp", target.Host, &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}) //nolint:gosec
	}
	return dialer.Dial("tcp", target.Host)
}

func (s *runtimeStats) recordHoldOpenFailure(user, target string, err error) {
	if s.failureLimit <= 0 {
		return
	}
	sample := BusinessFailureSample{At: time.Now(), User: user, Scenario: "hold_open", Interface: target, ErrorType: "transport", ErrorMsg: err.Error()}
	select {
	case s.failureSamples <- sample:
	default:
	}
}
