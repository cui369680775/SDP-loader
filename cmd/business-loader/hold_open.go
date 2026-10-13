package main

import (
	"context"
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
	if cfg.WGInterface != "" {
		if start, err := readWGInterfaceStats(cfg.WGInterface); err == nil {
			result.WGStart = start
		} else {
			result.WGStatsError = err.Error()
		}
	}
	stats := &runtimeStats{
		failureLimit:      cfg.FailureSampleLimit,
		failureSamples:    make(chan BusinessFailureSample, maxInt(1, cfg.FailureSampleLimit)),
		connectionBuckets: make(map[int64]int64),
	}
	target, err := firstHoldOpenTarget(scenarioFile)
	if err != nil {
		result.WGStatsError = err.Error()
		close(stats.failureSamples)
		return result
	}
	if cfg.Duration <= 0 {
		cfg.Duration = time.Minute
	}

	runStartedAt := time.Now()
	stopLive := make(chan struct{})
	var liveWG sync.WaitGroup
	if cfg.OutputDir != "" {
		liveWG.Add(1)
		go func() {
			defer liveWG.Done()
			ticker := time.NewTicker(time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-stopLive:
					return
				case <-ticker.C:
					writeLiveBusinessSummary(cfg, result, result.metricState, stats, runStartedAt, time.Now())
				}
			}
		}()
	}

	connections := make([]net.Conn, 0, cfg.Concurrency)
	var connMu sync.Mutex
	dialWorkers := cfg.Concurrency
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
	work := make(chan int)
	var dialWG sync.WaitGroup
	for worker := 0; worker < dialWorkers; worker++ {
		dialWG.Add(1)
		go func() {
			defer dialWG.Done()
			for index := range work {
				if rate != nil {
					<-rate
				}
				ctxName := "hold-open"
				if len(contexts) > 0 {
					ctxName = contexts[index%len(contexts)].User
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
		}()
	}
	for index := 0; index < cfg.Concurrency; index++ {
		work <- index
	}
	close(work)
	dialWG.Wait()

	// The stable observation period begins only after all requested dials have
	// completed. This separates connection setup pressure from the concurrent
	// connection measurement and gives every successful connection the same
	// hold interval within this namespace.
	observationStarted := time.Now()
	observationEnded := observationStarted.Add(cfg.Duration)
	if len(connections) > 0 {
		time.Sleep(time.Until(observationEnded))
	}
	if cfg.OutputDir != "" {
		close(stopLive)
		liveWG.Wait()
		writeLiveBusinessSummary(cfg, result, result.metricState, stats, runStartedAt, time.Now())
	}
	if cfg.WGInterface != "" {
		if end, err := readWGInterfaceStats(cfg.WGInterface); err == nil {
			result.WGEnd = end
		} else if result.WGStatsError == "" {
			result.WGStatsError = err.Error()
		}
	}
	for _, conn := range connections {
		_ = conn.Close()
		atomic.AddInt64(&stats.activeConn, -1)
	}
	result.Capacity = BusinessCapacitySummary{
		MaxVirtualUsers:                     int64(cfg.Concurrency),
		MaxBusinessUsers:                    int64(len(connections)),
		MaxBusinessTCPTLSConnections:        atomic.LoadInt64(&stats.maxConn),
		NewBusinessConnections:              atomic.LoadInt64(&stats.newConn),
		NewBusinessConnectionsPerSecPeak:    stats.newConnectionPeakPerSec(),
		NewBusinessConnectionsPerSecBuckets: stats.connectionRateBuckets(),
		ConnectionMode:                      "hold_open",
		ConnectionPeakBasis:                 "overlapping_hold_open_windows",
	}
	if len(connections) > 0 {
		result.Capacity.HoldOpenConnectionWindows = []HoldOpenConnectionWindow{{
			StartedAtUnixMS: observationStarted.UnixMilli(),
			EndedAtUnixMS:   observationEnded.UnixMilli(),
			Connections:     int64(len(connections)),
		}}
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
	if target.Scheme == "https" {
		// WireGuard source binding must happen before the TLS handshake.
		dialer, err := businessNetDialer("tcp", target.Host, cfg.WGInterface, cfg.Timeout)
		if err != nil {
			return nil, err
		}
		tlsClient := tls.Dialer{NetDialer: dialer, Config: &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}} //nolint:gosec
		return tlsClient.DialContext(context.Background(), "tcp", target.Host)
	}
	return businessDialContext(context.Background(), "tcp", target.Host, cfg.WGInterface, cfg.Timeout)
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
