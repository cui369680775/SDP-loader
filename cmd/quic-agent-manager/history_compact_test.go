package main

import "testing"

func TestCompactIncomingHistoryRecordBoundsLargePayloads(t *testing.T) {
	makeList := func(count int) []any {
		items := make([]any, 0, count)
		for i := 0; i < count; i++ {
			items = append(items, map[string]any{"i": i})
		}
		return items
	}
	errorMap := map[string]any{}
	for i := 0; i < 500; i++ {
		errorMap["error-"+string(rune('a'+i%26))+"-"+itoa(i)] = float64(500 - i)
	}
	record := map[string]any{
		"rows":                      makeList(1200),
		"trend":                     makeList(5000),
		"businessTrend":             makeList(5000),
		"execLog":                   makeList(1000),
		"wireGuardClientHealthRows": makeList(200),
		"monitoringSnapshot": map[string]any{
			"series": []any{map[string]any{"points": makeList(5000)}},
		},
		"summary": map[string]any{
			"runtime_timeline":    makeList(5000),
			"error_msg_counter":   errorMap,
			"failure_samples":     makeList(200),
			"per_step_error_msgs": map[string]any{"login": errorMap},
		},
	}
	compactIncomingHistoryRecord(record)
	if got := len(record["rows"].([]any)); got != 400 {
		t.Fatalf("rows=%d want 400", got)
	}
	if got := len(record["trend"].([]any)); got != 1200 {
		t.Fatalf("trend=%d want 1200", got)
	}
	if got := len(record["execLog"].([]any)); got != 300 {
		t.Fatalf("execLog=%d want 300", got)
	}
	if got := len(record["wireGuardClientHealthRows"].([]any)); got != 30 {
		t.Fatalf("health rows=%d want 30", got)
	}
	snapshot := record["monitoringSnapshot"].(map[string]any)
	points := snapshot["series"].([]any)[0].(map[string]any)["points"].([]any)
	if len(points) != 360 {
		t.Fatalf("monitoring points=%d want 360", len(points))
	}
	summary := record["summary"].(map[string]any)
	if got := len(summary["runtime_timeline"].([]any)); got != 600 {
		t.Fatalf("runtime_timeline=%d want 600", got)
	}
	if got := len(summary["error_msg_counter"].(map[string]any)); got > 100 {
		t.Fatalf("error_msg_counter=%d want <=100", got)
	}
	if got := len(summary["failure_samples"].([]any)); got != 50 {
		t.Fatalf("failure_samples=%d want 50", got)
	}
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	digits := ""
	for value > 0 {
		digits = string(rune('0'+value%10)) + digits
		value /= 10
	}
	return digits
}
