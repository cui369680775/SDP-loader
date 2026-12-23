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

	"quic-loader/internal/clientruntime"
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
		dstHadSamples := intFromAny(dstGroup["count"]) > 0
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
		// 上面的 max 只是没有直方图时的保守回退。两段分布各自的 P95 取最大既不是
		// 合并后的 P95 上界也不是下界（快的 100 条 10ms 与慢的 100 条 100ms 合并，
		// 合并 P95 约 95ms，而单看最大是 98ms），有直方图时必须合并后重算。
		recomputeMergedBusinessGroupLatency(dstGroup, srcGroup, dstHadSamples)
		dst[key] = dstGroup
	}
}

// businessLatencyMinSamples 与 business-loader 的 hideInsufficientPercentiles
// 一致：成功样本不足 20 时不报 P95/P99。
const businessLatencyMinSamples = 20

type mergedLatencyHistogram struct {
	buckets  map[int]int64
	overflow int64
	total    int64
}

func readLatencyHistogramMap(raw any) (mergedLatencyHistogram, bool) {
	value := mapFromAny(raw)
	if len(value) == 0 {
		return mergedLatencyHistogram{}, false
	}
	if unit := stringFromAny(value["unit"]); unit != "" && unit != "ms" {
		return mergedLatencyHistogram{}, false
	}
	buckets := map[int]int64{}
	total := int64(0)
	for _, item := range sliceFromAny(value["buckets"]) {
		bucket := mapFromAny(item)
		bound := intFromAny(bucket["le"])
		count := int64FromAny(bucket["count"])
		if bound <= 0 || count <= 0 {
			continue
		}
		buckets[bound] += count
		total += count
	}
	overflow := int64FromAny(value["overflow_count"])
	if total+overflow <= 0 {
		return mergedLatencyHistogram{}, false
	}
	return mergedLatencyHistogram{buckets: buckets, overflow: overflow, total: total + overflow}, true
}

func (h mergedLatencyHistogram) add(other mergedLatencyHistogram) mergedLatencyHistogram {
	merged := mergedLatencyHistogram{buckets: map[int]int64{}, overflow: h.overflow + other.overflow, total: h.total + other.total}
	for bound, count := range h.buckets {
		merged.buckets[bound] += count
	}
	for bound, count := range other.buckets {
		merged.buckets[bound] += count
	}
	return merged
}

func (h mergedLatencyHistogram) raw() map[string]any {
	bounds := make([]int, 0, len(h.buckets))
	for bound := range h.buckets {
		bounds = append(bounds, bound)
	}
	sort.Ints(bounds)
	buckets := make([]any, 0, len(bounds))
	for _, bound := range bounds {
		buckets = append(buckets, map[string]any{"le": bound, "count": h.buckets[bound]})
	}
	return map[string]any{"unit": "ms", "buckets": buckets, "overflow_count": h.overflow}
}

// percentileMs 复用 clientruntime 的 nearest-rank + 桶内线性插值口径，
// 保证多命名空间合并后的分位数与单次运行输出同一定义。
func (h mergedLatencyHistogram) percentileMs(quantile float64) int64 {
	if h.total <= 0 || quantile <= 0 {
		return 0
	}
	histogram := make(map[string]int64, len(h.buckets))
	for bound, count := range h.buckets {
		histogram[strconv.Itoa(bound)] = count
	}
	return clientruntime.PercentileMs(clientruntime.GroupSnapshot{Count: h.total, Histogram: histogram}, quantile)
}

// recomputeMergedBusinessGroupLatency 在两侧都带延迟直方图时合并直方图并按合并后
// 的样本重算分位数；任一侧缺少直方图（旧版本 loader 或精简摘要）时保持调用方
// 已写入的保守 max 结果不动。
func recomputeMergedBusinessGroupLatency(dstGroup, srcGroup map[string]any, dstHadSamples bool) {
	dstSuccess, dstOK := readLatencyHistogramMap(dstGroup["latency_histogram_success"])
	srcSuccess, srcOK := readLatencyHistogramMap(srcGroup["latency_histogram_success"])
	if dstOK && srcOK {
		merged := dstSuccess.add(srcSuccess)
		dstGroup["latency_histogram_success"] = merged.raw()
		success := intFromAny(dstGroup["success"])
		var p50, p90, p95, p99, maxMs int64
		if success >= businessLatencyMinSamples {
			p50 = merged.percentileMs(0.50)
			p90 = merged.percentileMs(0.90)
			p95 = merged.percentileMs(0.95)
			p99 = merged.percentileMs(0.99)
			maxMs = merged.percentileMs(1)
		}
		dstGroup["p95_ms"] = p95
		dstGroup["p99_ms"] = p99
		if stats := mapFromAny(dstGroup["latency_success"]); len(stats) > 0 {
			stats["samples"] = success
			stats["p50_ms"] = p50
			stats["p90_ms"] = p90
			stats["p95_ms"] = p95
			stats["p99_ms"] = p99
			stats["max_ms"] = maxMs
		}
	} else if srcOK && !dstHadSamples {
		// 合并进空目标：原样继承第一段样本的直方图与分位统计。
		dstGroup["latency_histogram_success"] = srcSuccess.raw()
		copyLatencyStatsMap(dstGroup, srcGroup, "latency_success")
	}
	dstAllTimed, dstAllOK := readLatencyHistogramMap(dstGroup["latency_histogram_all_timed"])
	srcAllTimed, srcAllOK := readLatencyHistogramMap(srcGroup["latency_histogram_all_timed"])
	if dstAllOK && srcAllOK {
		merged := dstAllTimed.add(srcAllTimed)
		dstGroup["latency_histogram_all_timed"] = merged.raw()
		// 与 business-loader 一致：组级 p50_ms 取全部计时样本（含失败）的 P50。
		p50 := merged.percentileMs(0.50)
		dstGroup["p50_ms"] = p50
		if stats := mapFromAny(dstGroup["latency_all_timed"]); len(stats) > 0 {
			stats["samples"] = intFromAny(dstGroup["count"])
			stats["p50_ms"] = p50
			stats["p90_ms"] = merged.percentileMs(0.90)
			stats["p95_ms"] = merged.percentileMs(0.95)
			stats["p99_ms"] = merged.percentileMs(0.99)
			stats["max_ms"] = merged.percentileMs(1)
		}
	} else if srcAllOK && !dstHadSamples {
		dstGroup["latency_histogram_all_timed"] = srcAllTimed.raw()
		copyLatencyStatsMap(dstGroup, srcGroup, "latency_all_timed")
	}
}

func copyLatencyStatsMap(dstGroup, srcGroup map[string]any, key string) {
	source := mapFromAny(srcGroup[key])
	if len(source) == 0 {
		return
	}
	cloned := make(map[string]any, len(source))
	for field, value := range source {
		cloned[field] = value
	}
	dstGroup[key] = cloned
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
