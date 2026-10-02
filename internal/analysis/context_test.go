package analysis

import (
	"encoding/json"
	"strings"
	"testing"
)

func fixtureRecord() map[string]any {
	return map[string]any{
		"id":         "run-1",
		"name":       "控制层专项",
		"status":     "done",
		"mode":       "remote",
		"domain":     "control",
		"startedAt":  "2026-09-28T10:00:00Z",
		"finishedAt": "2026-09-28T10:10:00Z",
		"scenarioNames": []any{
			"登录鉴权",
		},
		"run": map[string]any{
			"host":        "192.168.91.10",
			"port":        float64(443),
			"concurrency": float64(200),
			"durationSec": float64(300),
		},
		"rows": []any{
			map[string]any{"label": "overall", "samples": float64(10000), "success": float64(9900), "fail": float64(100), "tps": float64(150.5), "avgMs": float64(80), "p95": float64(210), "p99": float64(450)},
		},
		"trend": []any{
			map[string]any{"at": "2026-09-28T10:00:00Z", "tps": float64(140), "p95": float64(200), "p99": float64(400), "success": float64(100), "fail": float64(0), "samples": float64(100)},
			map[string]any{"at": "2026-09-28T10:05:00Z", "tps": float64(160), "p95": float64(260), "p99": float64(520), "success": float64(90), "fail": float64(10), "samples": float64(100)},
		},
		"summary": map[string]any{
			"total_requests":  float64(10000),
			"failed_requests": float64(100),
			"assessment": map[string]any{
				"state":      "inconclusive",
				"title":      "无法判断",
				"confidence": "low",
				"evidence": []any{
					map[string]any{"key": "monitoring", "status": "inconclusive", "value": "1/2", "detail": "被测节点资源监控覆盖不足"},
					map[string]any{"key": "error_rate", "status": "pass", "value": "1.00%", "detail": "错误率在目标范围内"},
				},
				"limitations":     []any{"监控覆盖不足"},
				"recommendations": []any{"补齐监控后重新测试"},
			},
		},
		"monitoringSnapshot": map[string]any{
			"state":    "completed",
			"coverage": map[string]any{"expected": float64(2), "reporting": float64(1)},
			"alerts": []any{
				map[string]any{"node_id": "svc-a", "metric": "cpu_usage_pct", "threshold": float64(85), "value": float64(96.4), "at": "2026-09-28T10:03:00Z"},
			},
			"gaps": []any{
				map[string]any{"node_id": "svc-b", "metric": "cpu_usage_pct", "at": "2026-09-28T10:02:00Z", "reason": "no samples"},
			},
			"series": []any{
				map[string]any{
					"node_id": "svc-a",
					"metric":  "cpu_usage_pct",
					"unit":    "%",
					"points": []any{
						map[string]any{"at": "2026-09-28T10:01:00Z", "value": float64(30)},
						map[string]any{"at": "2026-09-28T10:02:00Z", "value": float64(55)},
						map[string]any{"at": "2026-09-28T10:03:00Z", "value": float64(96.4)},
					},
				},
			},
		},
		"execLog": []any{
			"2026-09-28T10:03:01 INFO run started",
			"2026-09-28T10:03:12 ERROR dial tcp timeout to 192.168.91.10:443",
			"2026-09-28T10:03:40 WARN slow response 4.5s",
		},
	}
}

func TestBuildContextContainsAllEvidenceSections(t *testing.T) {
	built := BuildContext(fixtureRecord(), nil, 0)
	if built.JSON == "" {
		t.Fatal("empty context JSON")
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(built.JSON), &payload); err != nil {
		t.Fatalf("context is not valid JSON: %v", err)
	}
	for _, section := range []string{"basic", "assessment", "monitoring", "result_rows", "trend_stats", "run_summary", "logs"} {
		if _, ok := payload[section]; !ok {
			t.Errorf("missing section %q", section)
		}
	}
	wantKeys := []string{
		"data.basic", "data.assessment", "data.monitoring", "data.result_rows",
		"data.trend_stats", "data.run_summary", "data.logs",
		"assess.monitoring", "assess.error_rate",
		"alert.svc-a.cpu_usage_pct",
	}
	have := map[string]bool{}
	for _, key := range built.EvidenceKeys {
		have[key] = true
	}
	for _, key := range wantKeys {
		if !have[key] {
			t.Errorf("missing evidence key %q (have %v)", key, built.EvidenceKeys)
		}
	}
	if built.Truncated || len(built.Omitted) > 0 {
		t.Fatalf("unbounded build should not truncate: %+v", built)
	}
}

func TestBuildContextMonitoringStatsIncludePeaks(t *testing.T) {
	built := BuildContext(fixtureRecord(), nil, 0)
	var payload map[string]any
	if err := json.Unmarshal([]byte(built.JSON), &payload); err != nil {
		t.Fatal(err)
	}
	monitoring := payload["monitoring"].(map[string]any)
	stats := monitoring["series_stats"].([]any)
	if len(stats) != 1 {
		t.Fatalf("expected 1 series stat, got %d", len(stats))
	}
	stat := stats[0].(map[string]any)
	if stat["max"] != 96.4 {
		t.Fatalf("unexpected max: %v", stat["max"])
	}
	peaks, ok := stat["peaks"].([]any)
	if !ok || len(peaks) == 0 {
		t.Fatalf("expected peaks in series stats: %v", stat)
	}
}

func TestBuildContextFitsSmallBudget(t *testing.T) {
	record := fixtureRecord()
	// bloat the logs far beyond the budget
	big := make([]any, 0, 2000)
	noise := strings.Repeat("x", 200)
	for i := 0; i < 2000; i++ {
		big = append(big, "2026-09-28T10:03:12 ERROR dial tcp timeout to 192.168.91.10:443 "+noise)
	}
	record["execLog"] = big

	built := BuildContext(record, nil, 2500)
	if !built.Truncated {
		t.Fatal("expected truncation under a 2500 char budget")
	}
	if len(built.Omitted) == 0 {
		t.Fatalf("expected omitted sections, got none (json len=%d)", len(built.JSON))
	}
	if len(built.JSON) > 2500 {
		t.Fatalf("payload exceeds budget: %d > 2500", len(built.JSON))
	}
	// dropped sections must lose their evidence key
	have := map[string]bool{}
	for _, key := range built.EvidenceKeys {
		have[key] = true
	}
	if have["data.logs"] {
		t.Fatal("logs evidence key must be removed when the logs section is dropped")
	}
	if !have["data.basic"] || !have["data.assessment"] {
		t.Fatal("highest-priority sections must survive budget pressure")
	}
}

func TestBuildContextSuspiciousPointsAreKeyed(t *testing.T) {
	points := []SuspiciousPoint{{
		Metric:          "cpu_usage_pct",
		NodeID:          "svc-a",
		StartAt:         "2026-09-28T10:02:00Z",
		EndAt:           "2026-09-28T10:04:00Z",
		PeakValue:       96.4,
		Severity:        "critical",
		Reason:          "CPU 超阈值",
		RelatedLogLines: []string{"ERROR dial tcp timeout"},
	}}
	built := BuildContext(fixtureRecord(), points, 0)
	have := map[string]bool{}
	for _, key := range built.EvidenceKeys {
		have[key] = true
	}
	if !have["suspicious.0"] || !have["data.suspicious_points"] {
		t.Fatalf("suspicious point keys missing: %v", built.EvidenceKeys)
	}
	if !strings.Contains(built.JSON, "ERROR dial tcp timeout") {
		t.Fatal("related log lines must reach the prompt payload")
	}
}

func TestBuildContextSurvivesOddShapes(t *testing.T) {
	record := map[string]any{
		"id":    "run-empty",
		"rows":  "not-a-slice",
		"trend": nil,
		"summary": map[string]any{
			"assessment": map[string]any{"state": "inconclusive", "evidence": "not-a-slice"},
		},
		"monitoringSnapshot": map[string]any{"series": "nope"},
		"execLog":            []any{123, nil, "  "},
	}
	built := BuildContext(record, nil, 0)
	if built.JSON == "" {
		t.Fatal("must produce a payload even for degenerate records")
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(built.JSON), &payload); err != nil {
		t.Fatalf("invalid JSON for degenerate record: %v", err)
	}
	if _, ok := payload["basic"]; !ok {
		t.Fatal("basic section required")
	}
}

func TestResolveMaxChars(t *testing.T) {
	cases := map[int]int{
		0:                 DefaultMaxChars,
		-1:                DefaultMaxChars,
		1234:              1234,
		MaxCharsLimit:     MaxCharsLimit,
		MaxCharsLimit + 1: MaxCharsLimit,
		10_000_000:        MaxCharsLimit,
	}
	for requested, want := range cases {
		if got := resolveMaxChars(requested); got != want {
			t.Fatalf("resolveMaxChars(%d) = %d, want %d", requested, got, want)
		}
	}
}

// Redaction runs over the serialized payload, so a credential-shaped key whose
// value is an object lets the rule consume the opening brace: the payload
// would reach the model unparseable. The tree fallback must keep it valid and
// still mask the value.
func TestRedactionKeepsPayloadValidWhenCredentialValueIsObject(t *testing.T) {
	record := fixtureRecord()
	record["businessSummary"] = map[string]any{
		"token":  map[string]any{"value": "supersecretvalue", "issued_at": "2026-01-01"},
		"device": map[string]any{"devFp": "fp-not-really"},
		"plain":  "INFO ok",
	}
	built := BuildContext(record, nil, 0)
	if built.JSON == "" {
		t.Fatal("empty context")
	}
	if !json.Valid([]byte(built.JSON)) {
		t.Fatalf("redaction broke the payload: %s", built.JSON)
	}
	if strings.Contains(built.JSON, "supersecretvalue") || strings.Contains(built.JSON, "fp-not-really") {
		t.Fatalf("secrets under credential/identity keys must be masked: %s", built.JSON)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(built.JSON), &payload); err != nil {
		t.Fatalf("payload must stay parseable: %v", err)
	}
	summary, ok := payload["business_summary"].(map[string]any)
	if !ok {
		t.Fatalf("business_summary missing or wrong type: %#v", payload["business_summary"])
	}
	if summary["token"] != "[REDACTED]" {
		t.Fatalf("credential key must be masked outright: %#v", summary)
	}
	if device, ok := summary["device"].(map[string]any); !ok || device["devFp"] != "[REDACTED-ID]" {
		t.Fatalf("nested identity key must be masked: %#v", summary["device"])
	}
}
