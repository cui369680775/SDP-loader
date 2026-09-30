package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// holdOpenConnectionPeak calculates the maximum number of connections that
// were actually held at the same time. Summing each namespace's local maximum
// is not valid evidence because their observation periods can differ.
func holdOpenConnectionPeak(windows []any) int64 {
	events := make(map[int64]int64)
	for _, raw := range windows {
		window := mapFromAny(raw)
		started := int64FromAny(window["started_at_unix_ms"])
		ended := int64FromAny(window["ended_at_unix_ms"])
		connections := int64FromAny(window["connections"])
		if started <= 0 || ended <= started || connections <= 0 {
			continue
		}
		events[started] += connections
		events[ended] -= connections
	}
	points := make([]int64, 0, len(events))
	for at := range events {
		points = append(points, at)
	}
	sort.Slice(points, func(i, j int) bool { return points[i] < points[j] })
	var active, peak int64
	for _, at := range points {
		active += events[at]
		if active > peak {
			peak = active
		}
	}
	return peak
}

func numberFromAny(v any) float64 {
	switch n := v.(type) {
	case nil:
		return 0
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case float64:
		return n
	case float32:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	default:
		f, _ := strconv.ParseFloat(strings.TrimSpace(fmt.Sprint(v)), 64)
		return f
	}
}

func intFromAny(v any) int {
	return int(numberFromAny(v))
}

func secondsFromAny(v any) int {
	text := stringFromAny(v)
	if text != "" {
		if d, err := time.ParseDuration(text); err == nil {
			return int(d.Seconds())
		}
	}
	return intFromAny(v)
}

func normalizeDurationText(value string, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		value = strings.TrimSpace(fallback)
	}
	if value == "" {
		return value
	}
	if _, err := time.ParseDuration(value); err == nil {
		return value
	}
	if n, err := strconv.ParseFloat(value, 64); err == nil && n > 0 {
		return value + "s"
	}
	return value
}

func int64FromAny(v any) int64 {
	return int64(numberFromAny(v))
}

func mapFromAny(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

func sliceFromAny(v any) []any {
	if s, ok := v.([]any); ok {
		return s
	}
	return []any{}
}

func stringSliceFromAny(v any) []string {
	switch s := v.(type) {
	case []string:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if text := strings.TrimSpace(item); text != "" {
				out = append(out, text)
			}
		}
		return out
	case []any:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if text := stringFromAny(item); text != "" {
				out = append(out, text)
			}
		}
		return out
	default:
		if text := stringFromAny(v); text != "" {
			return []string{text}
		}
		return []string{}
	}
}

func cloneAnyMap(src map[string]any) map[string]any {
	dst := map[string]any{}
	for key, value := range src {
		dst[key] = value
	}
	return dst
}

func sliceCSVRows(content string, offset, limit int) string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) <= 1 || limit <= 0 {
		return content
	}
	header := lines[0]
	rows := []string{}
	for _, line := range lines[1:] {
		if strings.TrimSpace(line) != "" {
			rows = append(rows, line)
		}
	}
	if offset < 0 {
		offset = 0
	}
	if offset >= len(rows) {
		offset = 0
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	selected := append([]string{header}, rows[offset:end]...)
	return strings.Join(selected, "\n") + "\n"
}

func countCSVRows(content string) int {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	if len(lines) <= 1 {
		return 0
	}
	count := 0
	for _, line := range lines[1:] {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}

func mixedWorkerIterationCSVContent(content string, baseOffset, workerCount, iteration int) string {
	totalRows := countCSVRows(content)
	if totalRows <= 0 {
		return content
	}
	if workerCount <= 0 {
		workerCount = 1
	}
	if iteration <= 0 {
		iteration = 1
	}
	offset := baseOffset + (iteration-1)*workerCount
	offset %= totalRows
	if offset < 0 {
		offset += totalRows
	}
	return sliceCSVRows(content, offset, 1)
}

func safeNameFragment(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "scenario"
	}
	var b strings.Builder
	for _, r := range strings.ToLower(value) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	out := b.String()
	if out == "" {
		return "scenario"
	}
	if len(out) > 40 {
		return out[:40]
	}
	return out
}

func readSummaryMap(path string) map[string]any {
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 {
		return map[string]any{}
	}
	out := map[string]any{}
	_ = json.Unmarshal(data, &out)
	return out
}

func mergeBusinessGroupMaps(dst, src map[string]any) {
	for key, raw := range src {
		srcGroup := mapFromAny(raw)
		dstGroup := mapFromAny(dst[key])
		dstGroup["count"] = intFromAny(dstGroup["count"]) + intFromAny(srcGroup["count"])
		dstGroup["success"] = intFromAny(dstGroup["success"]) + intFromAny(srcGroup["success"])
		dstGroup["fail"] = intFromAny(dstGroup["fail"]) + intFromAny(srcGroup["fail"])
		dstGroup["rps"] = numberFromAny(dstGroup["rps"]) + numberFromAny(srcGroup["rps"])
		dstGroup["p50_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p50_ms")
		dstGroup["avg_ms"] = weightedLatencyFromAny(dstGroup, srcGroup, "avg_ms")
		dstGroup["p95_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p95_ms")
		dstGroup["p99_ms"] = maxSuccessfulLatencyFromAny(dstGroup, srcGroup, "p99_ms")
		dstGroup["sent_bytes"] = int64FromAny(dstGroup["sent_bytes"]) + int64FromAny(srcGroup["sent_bytes"])
		dstGroup["received_bytes"] = int64FromAny(dstGroup["received_bytes"]) + int64FromAny(srcGroup["received_bytes"])
		dstGroup["upload_mbps"] = numberFromAny(dstGroup["upload_mbps"]) + numberFromAny(srcGroup["upload_mbps"])
		dstGroup["download_mbps"] = numberFromAny(dstGroup["download_mbps"]) + numberFromAny(srcGroup["download_mbps"])
		dst[key] = dstGroup
	}
}

func mergeCountMap(dst, src map[string]any) {
	for key, value := range src {
		dst[key] = intFromAny(dst[key]) + intFromAny(value)
	}
}

func maxInt64FromAny(a, b any) int64 {
	av := int64FromAny(a)
	bv := int64FromAny(b)
	if bv > av {
		return bv
	}
	return av
}

func maxSuccessfulLatencyFromAny(dstGroup, srcGroup map[string]any, key string) int64 {
	av := int64(0)
	if intFromAny(dstGroup["success"]) > 0 {
		av = int64FromAny(dstGroup[key])
	}
	bv := int64(0)
	if intFromAny(srcGroup["success"]) > 0 {
		bv = int64FromAny(srcGroup[key])
	}
	if bv > av {
		return bv
	}
	return av
}

func weightedLatencyFromAny(dstGroup, srcGroup map[string]any, key string) int64 {
	dstCount := intFromAny(dstGroup["count"])
	srcCount := intFromAny(srcGroup["count"])
	dstAvg := numberFromAny(dstGroup[key])
	srcAvg := numberFromAny(srcGroup[key])
	if dstAvg <= 0 {
		dstAvg = numberFromAny(dstGroup["p50_ms"])
	}
	if srcAvg <= 0 {
		srcAvg = numberFromAny(srcGroup["p50_ms"])
	}
	total := dstCount + srcCount
	if total <= 0 {
		return 0
	}
	weighted := dstAvg*float64(dstCount) + srcAvg*float64(srcCount)
	return int64(weighted / float64(total))
}

func effectiveBusinessRPS(summary map[string]any) float64 {
	rps := numberFromAny(summary["business_rps"])
	if rps > 0 {
		return rps
	}
	total := intFromAny(summary["total_requests"])
	elapsed := numberFromAny(summary["elapsed_sec"])
	if elapsed > 0 {
		return float64(total) / elapsed
	}
	return 0
}

func firstRawValue(raw map[string]any, keys ...string) any {
	for _, key := range keys {
		if value, ok := raw[key]; ok {
			return value
		}
	}
	return nil
}

func stringFromAny(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(v)
	case []any:
		items := make([]string, 0, len(v))
		for _, item := range v {
			if text := stringFromAny(item); text != "" {
				items = append(items, text)
			}
		}
		return strings.Join(items, ",")
	case []string:
		items := make([]string, 0, len(v))
		for _, item := range v {
			if text := strings.TrimSpace(item); text != "" {
				items = append(items, text)
			}
		}
		return strings.Join(items, ",")
	case float64:
		if v == float64(int64(v)) {
			return fmt.Sprintf("%d", int64(v))
		}
		return fmt.Sprintf("%g", v)
	case int:
		return strconv.Itoa(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case json.Number:
		return v.String()
	default:
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
}

func boolFromAny(value any) bool {
	switch v := value.(type) {
	case bool:
		return v
	case string:
		text := strings.TrimSpace(v)
		return strings.EqualFold(text, "true") || text == "1"
	case float64:
		return v != 0
	case int:
		return v != 0
	case json.Number:
		n, _ := v.Float64()
		return n != 0
	default:
		return false
	}
}

func safeFileName(value, fallback string) string {
	value = strings.TrimSpace(filepath.Base(strings.ReplaceAll(value, "\\", "/")))
	if value == "" || value == "." {
		return fallback
	}
	return value
}

func splitAllowedIPs(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool { return r == ',' || r == ';' || r == ' ' || r == '\n' || r == '\t' })
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func countNonEmptyLines(value string) int {
	count := 0
	for _, line := range strings.Split(value, "\n") {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}

func splitNonEmptyLines(value string) []string {
	lines := make([]string, 0)
	for _, line := range strings.Split(value, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

func parseInt64Default(value string, fallback int64) int64 {
	n, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil {
		return fallback
	}
	return n
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func mapValue(m map[string]any, key string) map[string]any {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	return map[string]any{}
}

func setOptionalNumber(out map[string]any, key string, value any) {
	if n, ok := optionalNumberValue(value); ok {
		out[key] = n
	}
}

func writeJSONFile(path string, value any) {
	b, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return
	}
	writeFileAtomic(path, b, 0o644)
}

// writeFileAtomic writes data to a temp file in the same directory and renames
// it into place. GUI/status polling reads these files concurrently while a job
// is running (readJSONMap, readSummaryPreferLive, etc.); a plain os.WriteFile
// truncates before writing, so a poll landing mid-write can observe an empty or
// partially-written file and the caller silently loses that summary. Rename
// within the same directory is atomic on both POSIX and Windows (NTFS), so
// concurrent readers only ever see the old complete file or the new complete
// file, never a partial one.
func writeFileAtomic(path string, data []byte, perm os.FileMode) {
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.tmp-%d", filepath.Base(path), time.Now().UnixNano()))
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return
	}
	// Windows does not reliably replace an existing destination with Rename, so
	// the stale target is removed first; POSIX rename() already replaces the
	// destination atomically and ignores a missing target here.
	_ = os.Remove(path)
	if err := os.Rename(tmp, path); err != nil {
		// Rename across devices or other transient failures: fall back to a
		// direct write rather than losing the data outright.
		_ = os.WriteFile(path, data, perm)
		_ = os.Remove(tmp)
	}
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// agentResourceSnapshot keeps capacity conclusions evidence-based without
// performing a full namespace scan on each UI poll. It is sampled only at a
// capacity step boundary.
func agentResourceSnapshot() map[string]any {
	out := map[string]any{"pid": os.Getpid()}
	if entries, err := os.ReadDir("/proc/self/fd"); err == nil {
		out["open_fds"] = len(entries)
	}
	if data, err := os.ReadFile("/proc/self/status"); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			if strings.HasPrefix(line, "VmRSS:") || strings.HasPrefix(line, "VmSize:") || strings.HasPrefix(line, "Threads:") {
				fields := strings.Fields(line)
				if len(fields) >= 2 {
					out[strings.TrimSuffix(fields[0], ":")] = fields[1]
				}
			}
		}
	}
	return out
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func numberValue(v any) float64 {
	n, ok := optionalNumberValue(v)
	if !ok {
		return 0
	}
	return n
}

func optionalNumberValue(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	default:
		return 0, false
	}
}

func bpsToMbps(v float64) float64 {
	return v / 1000 / 1000
}
