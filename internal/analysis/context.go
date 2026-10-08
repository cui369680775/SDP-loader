package analysis

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// DefaultMaxChars bounds the serialized context that is sent to the LLM.
// ~96k chars ≈ 24-48k tokens depending on content mix; safe for both
// cloud (32k+) and self-hosted (vLLM/Ollama default) contexts.
const DefaultMaxChars = 96000

// MaxCharsLimit caps an operator-supplied max_chars. That field is a budget
// hint, not permission to build an arbitrarily large prompt: unbounded it
// turns every run into a large, expensive call and can exceed the endpoint's
// context window outright. Requests above the cap are silently clamped.
const MaxCharsLimit = 400000

// BuiltContext is the token-budgeted evidence bundle for one run.
type BuiltContext struct {
	// EvidenceKeys lists every ref the LLM is allowed to cite.
	EvidenceKeys []string `json:"evidence_keys"`
	// Omitted names whole sections dropped to fit the budget.
	Omitted []string `json:"omitted_sections"`
	// Knowledge names the background documents actually injected.
	Knowledge []string `json:"knowledge_docs,omitempty"`
	// Truncated is true when any section was dropped or clipped.
	Truncated bool `json:"truncated"`
	// JSON is the payload embedded into the user prompt.
	JSON string `json:"-"`
	// CatalogJSON lists the block ids the model may reference. Set only by
	// the template-report path; the diagnosis path leaves it empty.
	CatalogJSON string `json:"-"`
}

// BlockCatalogJSON returns the catalog for the prompt, or an empty array when
// this context was built for a diagnosis rather than a report section.
func (b BuiltContext) BlockCatalogJSON() string {
	if strings.TrimSpace(b.CatalogJSON) == "" {
		return "[]"
	}
	return b.CatalogJSON
}

// Options tunes BuildContextWithOptions.
type Options struct {
	MaxChars int
	// Knowledge is the product-background document set; injected only when
	// IncludeKnowledge is true.
	Knowledge        []KnowledgeDoc
	IncludeKnowledge bool
	// KeepSensitive disables egress redaction. Default false: everything
	// record-derived is scrubbed of credential/identity shapes before it
	// leaves for the LLM endpoint.
	KeepSensitive bool
	// ExcludeLogs drops the logs chapter (and suspicious-point log lines)
	// from the outgoing context entirely.
	ExcludeLogs bool
}

type section struct {
	key   string
	value any
	// dropRank: lower is dropped first when over budget.
	dropRank int
}

// BuildContext extracts a compact, evidence-keyed view of a run record.
// record is the raw RunHistoryRecord as stored by the Manager (map form).
func BuildContext(record map[string]any, points []SuspiciousPoint, maxChars int) BuiltContext {
	return BuildContextWithOptions(record, points, Options{MaxChars: maxChars})
}

// BuildContextWithOptions builds the context and, unless KeepSensitive is
// set, scrubs credential/identity shapes from the outgoing payload.
func BuildContextWithOptions(record map[string]any, points []SuspiciousPoint, opts Options) BuiltContext {
	built := buildContextCore(record, points, opts)
	if !opts.KeepSensitive && built.JSON != "" {
		built.JSON = redactContextJSON(built.JSON)
	}
	return built
}

// redactContextJSON masks the serialized payload. The text-level pass is the
// fast path; when its replacement breaks structure — a credential-shaped key
// whose value is an object makes the rule swallow the opening brace, leaving
// the payload unparseable — the same masking is re-applied over the parsed
// tree, where no rule can touch structure at all.
func redactContextJSON(raw string) string {
	redacted := RedactText(raw)
	if json.Valid([]byte(redacted)) {
		return redacted
	}
	return redactJSONTree(raw)
}

// redactJSONTree parses the payload, masks every string leaf, and fully masks
// any value held under a credential/identity key, then re-serializes. The
// parse is a defensive fallback: the input comes from marshalPayload, so it
// is valid JSON by construction.
func redactJSONTree(raw string) string {
	var tree any
	if err := json.Unmarshal([]byte(raw), &tree); err != nil {
		return RedactText(raw)
	}
	obj, ok := tree.(map[string]any)
	if !ok {
		return RedactText(raw)
	}
	redactJSONNode(obj)
	out, err := marshalPayload(obj)
	if err != nil {
		return RedactText(raw)
	}
	return string(out)
}

// Same key sets as credentialShape/identityShape in redact.go, anchored as
// whole keys so a JSON field name masks its value outright.
var (
	sensitiveKeyRe = regexp.MustCompile(`(?i)^(authorization|access_token|refresh_token|refreshToken|token|password|passwd|pwd|secret|api_key|apikey|private_key|privateKey|preTicket|sessionId|cookie|devFp|device_fp|deviceId|device_id|sdp-device|userId|user_id|username)$`)
	identityKeyRe  = regexp.MustCompile(`(?i)^(devFp|device_fp|deviceId|device_id|sdp-device|userId|user_id|username)$`)
)

// redactJSONNode mutates the tree in place: masked strings, masked secrets
// under sensitive keys. Non-string values under a sensitive key are replaced
// wholesale rather than descended into, so a nested secret cannot leak.
func redactJSONNode(node any) {
	switch typed := node.(type) {
	case map[string]any:
		for key, value := range typed {
			if sensitiveKeyRe.MatchString(key) {
				if identityKeyRe.MatchString(key) {
					typed[key] = "[REDACTED-ID]"
				} else {
					typed[key] = "[REDACTED]"
				}
				continue
			}
			if child, ok := value.(string); ok {
				typed[key] = RedactText(child)
				continue
			}
			redactJSONNode(value)
		}
	case []any:
		for index, value := range typed {
			if child, ok := value.(string); ok {
				typed[index] = RedactText(child)
				continue
			}
			redactJSONNode(value)
		}
	}
}

func buildContextCore(record map[string]any, points []SuspiciousPoint, opts Options) BuiltContext {
	maxChars := resolveMaxChars(opts.MaxChars)
	keys := make([]string, 0, 32)
	addKey := func(key string) {
		keys = append(keys, key)
	}

	payload := map[string]any{}
	var sections []section
	var knowledgeNames []string

	// 0. knowledge (product background — highest dropRank so run evidence is
	// evicted first under budget pressure)
	if opts.IncludeKnowledge && len(opts.Knowledge) > 0 {
		if chapter := buildKnowledge(opts.Knowledge); len(chapter.Docs) > 0 {
			payload["knowledge"] = chapter.Docs
			sections = append(sections, section{key: "knowledge", value: chapter.Docs, dropRank: 110})
			addKey("data.knowledge")
			keys = append(keys, chapter.Keys...)
			knowledgeNames = chapter.Names
		}
	}

	// 1. basic
	basic := buildBasic(record)
	payload["basic"] = basic
	sections = append(sections, section{key: "basic", value: basic, dropRank: 100})
	addKey("data.basic")

	// 2. assessment (rule engine evidence — highest value for grounding)
	if assessment, akeys, ok := buildAssessment(record); ok {
		payload["assessment"] = assessment
		sections = append(sections, section{key: "assessment", value: assessment, dropRank: 95})
		addKey("data.assessment")
		keys = append(keys, akeys...)
	}

	// 3. monitoring
	if monitoring, mkeys, ok := buildMonitoring(record); ok {
		payload["monitoring"] = monitoring
		sections = append(sections, section{key: "monitoring", value: monitoring, dropRank: 90})
		addKey("data.monitoring")
		keys = append(keys, mkeys...)
	}

	// 4. suspicious points
	if len(points) > 0 {
		normalized := make([]map[string]any, 0, len(points))
		for i, point := range points {
			item := map[string]any{
				"metric":     point.Metric,
				"start_at":   point.StartAt,
				"end_at":     point.EndAt,
				"peak_value": point.PeakValue,
			}
			if point.NodeID != "" {
				item["node_id"] = point.NodeID
			}
			if point.Severity != "" {
				item["severity"] = point.Severity
			}
			if point.Reason != "" {
				item["reason"] = clip(point.Reason, 300)
			}
			if !opts.ExcludeLogs && len(point.RelatedLogLines) > 0 {
				lines := make([]string, 0, len(point.RelatedLogLines))
				for _, line := range point.RelatedLogLines {
					if line = clip(strings.TrimSpace(line), 300); line != "" {
						lines = append(lines, line)
					}
					if len(lines) >= 8 {
						break
					}
				}
				if len(lines) > 0 {
					item["related_log_lines"] = lines
				}
			}
			normalized = append(normalized, item)
			keys = append(keys, fmt.Sprintf("suspicious.%d", i))
		}
		payload["suspicious_points"] = normalized
		sections = append(sections, section{key: "suspicious_points", value: normalized, dropRank: 88})
		addKey("data.suspicious_points")
	}

	// 5. result rows
	if rows, ok := buildRows(record); ok {
		payload["result_rows"] = rows
		sections = append(sections, section{key: "result_rows", value: rows, dropRank: 85})
		addKey("data.result_rows")
	}

	// 6. trend stats
	if trend, ok := buildTrendStats(record); ok {
		payload["trend_stats"] = trend
		sections = append(sections, section{key: "trend_stats", value: trend, dropRank: 40})
		addKey("data.trend_stats")
	}

	// 7. run summary (compact, assessment removed to avoid duplication)
	if summary, ok := buildRunSummary(record); ok {
		payload["run_summary"] = summary
		sections = append(sections, section{key: "run_summary", value: summary, dropRank: 35})
		addKey("data.run_summary")
	}

	// 8. business summary
	if summary, ok := record["businessSummary"]; ok && summary != nil {
		compact := compactAny(summary, 9000)
		payload["business_summary"] = compact
		sections = append(sections, section{key: "business_summary", value: compact, dropRank: 30})
		addKey("data.business_summary")
	}

	// 9. logs (error lines first; dropped first under pressure)
	if !opts.ExcludeLogs {
		if logs, ok := buildLogs(record); ok {
			payload["logs"] = logs
			sections = append(sections, section{key: "logs", value: logs, dropRank: 10})
			addKey("data.logs")
		}
	}

	built := BuiltContext{EvidenceKeys: uniqueStrings(keys), Knowledge: knowledgeNames}

	// Fit the budget: pop the lowest-ranked section, first clipping it,
	// then dropping it entirely on a later pass; never leave the payload
	// over budget while sections remain.
	sort.SliceStable(sections, func(i, j int) bool { return sections[i].dropRank < sections[j].dropRank })
	clipped := map[string]bool{}
	for {
		raw, err := marshalPayload(payload)
		if err != nil {
			built.Truncated = true
			break
		}
		if len(raw) <= maxChars {
			built.JSON = string(raw)
			return built
		}
		if len(sections) == 0 {
			built.JSON = string(raw)
			built.Truncated = true
			return built
		}
		victim := sections[0]
		sections = sections[1:]
		value := payload[victim.key]
		if !clipped[victim.key] {
			clipped[victim.key] = true
			payload[victim.key] = compactAny(value, 6000)
			sections = append([]section{victim}, sections...)
			built.Truncated = true
			continue
		}
		delete(payload, victim.key)
		built.Omitted = append(built.Omitted, victim.key)
		if victim.key == "knowledge" {
			built.EvidenceKeys = filterKnowledgeKeys(built.EvidenceKeys)
			built.Knowledge = nil
		} else {
			built.EvidenceKeys = filterOutKey(built.EvidenceKeys, "data."+victim.key)
		}
		built.Truncated = true
	}
	return built
}

// resolveMaxChars turns the operator's budget hint into the value the builder
// actually enforces: unset means the default, anything above the cap is
// clamped so one request cannot ask for an arbitrarily large prompt.
func resolveMaxChars(requested int) int {
	if requested <= 0 {
		return DefaultMaxChars
	}
	if requested > MaxCharsLimit {
		return MaxCharsLimit
	}
	return requested
}

func marshalPayload(payload map[string]any) ([]byte, error) {
	var builder strings.Builder
	encoder := json.NewEncoder(&builder)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(payload); err != nil {
		return nil, err
	}
	return []byte(builder.String()), nil
}

// ---------------------------------------------------------------- basic

func buildBasic(record map[string]any) map[string]any {
	out := map[string]any{}
	for _, field := range []string{"id", "name", "status", "mode", "domain", "startedAt", "finishedAt", "error"} {
		if value, ok := record[field]; ok && value != nil {
			out[field] = clip(fmt.Sprintf("%v", value), 400)
		}
	}
	if names, ok := record["scenarioNames"]; ok {
		if list, ok := names.([]any); ok {
			items := make([]string, 0, len(list))
			for _, item := range list {
				items = append(items, clip(fmt.Sprintf("%v", item), 120))
				if len(items) >= 20 {
					break
				}
			}
			out["scenario_names"] = items
		}
	}
	if run, ok := record["run"].(map[string]any); ok {
		selected := map[string]any{}
		for _, field := range []string{"host", "port", "concurrency", "durationSec", "mode", "remoteEnabled", "remoteUrl", "tps", "rampUpSec"} {
			if value, ok := run[field]; ok && value != nil {
				switch value.(type) {
				case string:
					if clip(value.(string), 200) != "" {
						selected[field] = clip(value.(string), 200)
					}
				default:
					selected[field] = value
				}
			}
		}
		if len(selected) > 0 {
			out["run"] = selected
		}
	}
	return out
}

// ------------------------------------------------------------ assessment

func buildAssessment(record map[string]any) (any, []string, bool) {
	var source map[string]any
	if summary, ok := record["summary"].(map[string]any); ok {
		if inner, ok := summary["assessment"].(map[string]any); ok {
			source = inner
		}
	}
	if source == nil {
		if inner, ok := record["assessment"].(map[string]any); ok {
			source = inner
		}
	}
	if source == nil {
		return nil, nil, false
	}
	out := map[string]any{}
	for _, field := range []string{"state", "title", "confidence", "schema_version", "rule_version"} {
		if value, ok := source[field]; ok && value != nil {
			out[field] = fmt.Sprintf("%v", value)
		}
	}
	keys := make([]string, 0, 8)
	if list, ok := source["evidence"].([]any); ok {
		items := make([]map[string]any, 0, len(list))
		for _, raw := range list {
			item, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			entry := map[string]any{
				"key":    fmt.Sprintf("%v", item["key"]),
				"status": fmt.Sprintf("%v", item["status"]),
			}
			if value := fmt.Sprintf("%v", item["value"]); value != "" && value != "<nil>" {
				entry["value"] = clip(value, 200)
			}
			if detail := fmt.Sprintf("%v", item["detail"]); detail != "" && detail != "<nil>" {
				entry["detail"] = clip(detail, 300)
			}
			items = append(items, entry)
			if key := fmt.Sprintf("%v", item["key"]); key != "" && key != "<nil>" {
				keys = append(keys, "assess."+key)
			}
			if len(items) >= 40 {
				break
			}
		}
		if len(items) > 0 {
			out["evidence"] = items
		}
	}
	for _, field := range []string{"limitations", "recommendations"} {
		if list, ok := source[field].([]any); ok {
			items := make([]string, 0, len(list))
			for _, item := range list {
				items = append(items, clip(fmt.Sprintf("%v", item), 300))
				if len(items) >= 10 {
					break
				}
			}
			if len(items) > 0 {
				out[field] = items
			}
		}
	}
	return out, keys, true
}

// ------------------------------------------------------------ monitoring

func buildMonitoring(record map[string]any) (any, []string, bool) {
	snapshot, ok := record["monitoringSnapshot"].(map[string]any)
	if !ok {
		return nil, nil, false
	}
	out := map[string]any{}
	if coverage, ok := snapshot["coverage"].(map[string]any); ok {
		out["coverage"] = map[string]any{
			"expected":  coverage["expected"],
			"reporting": coverage["reporting"],
		}
	}
	if state := fmt.Sprintf("%v", snapshot["state"]); state != "" && state != "<nil>" {
		out["state"] = state
	}
	keys := make([]string, 0, 32)

	if gaps, ok := snapshot["gaps"].([]any); ok && len(gaps) > 0 {
		out["gap_count"] = len(gaps)
		items := make([]map[string]any, 0, 10)
		for _, raw := range gaps {
			gap, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			items = append(items, map[string]any{
				"node_id": fmt.Sprintf("%v", gap["node_id"]),
				"metric":  fmt.Sprintf("%v", gap["metric"]),
				"at":      fmt.Sprintf("%v", gap["at"]),
				"reason":  clip(fmt.Sprintf("%v", gap["reason"]), 120),
			})
			if len(items) >= 10 {
				break
			}
		}
		out["gaps"] = items
	}

	if alerts, ok := snapshot["alerts"].([]any); ok && len(alerts) > 0 {
		items := make([]map[string]any, 0, len(alerts))
		for _, raw := range alerts {
			alert, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			node := fmt.Sprintf("%v", alert["node_id"])
			metric := fmt.Sprintf("%v", alert["metric"])
			at := fmt.Sprintf("%v", alert["at"])
			items = append(items, map[string]any{
				"node_id":   node,
				"metric":    metric,
				"threshold": alert["threshold"],
				"value":     alert["value"],
				"at":        at,
			})
			keys = append(keys, fmt.Sprintf("alert.%s.%s", node, metric))
			if len(items) >= 60 {
				break
			}
		}
		out["alerts"] = items
	}

	if series, ok := snapshot["series"].([]any); ok && len(series) > 0 {
		stats := make([]map[string]any, 0, 30)
		for _, raw := range series {
			entry, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			stat := summarizeSeries(entry)
			if stat == nil {
				continue
			}
			stats = append(stats, stat)
			if len(stats) >= 30 {
				break
			}
		}
		if len(stats) > 0 {
			out["series_stats"] = stats
		}
	}
	if len(out) == 0 {
		return nil, nil, false
	}
	return out, uniqueStrings(keys), true
}

func summarizeSeries(entry map[string]any) map[string]any {
	points, ok := entry["points"].([]any)
	if !ok || len(points) == 0 {
		return nil
	}
	type sample struct {
		at    string
		value float64
	}
	samples := make([]sample, 0, len(points))
	values := make([]float64, 0, len(points))
	for _, raw := range points {
		point, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		value, ok := toFloat(point["value"])
		if !ok || math.IsNaN(value) {
			continue
		}
		samples = append(samples, sample{at: fmt.Sprintf("%v", point["at"]), value: value})
		values = append(values, value)
	}
	if len(values) == 0 {
		return nil
	}
	sort.Float64s(values)
	stat := map[string]any{
		"node_id": fmt.Sprintf("%v", entry["node_id"]),
		"metric":  fmt.Sprintf("%v", entry["metric"]),
		"samples": len(values),
		"min":     round(values[0]),
		"max":     round(values[len(values)-1]),
		"avg":     round(average(values)),
		"p95":     round(percentile(values, 0.95)),
	}
	if unit := fmt.Sprintf("%v", entry["unit"]); unit != "" && unit != "<nil>" {
		stat["unit"] = unit
	}
	// Top-3 peaks with timestamps: the shortest path from a metric to the
	// moment it happened, so the LLM can align with log lines.
	sort.SliceStable(samples, func(i, j int) bool { return samples[i].value > samples[j].value })
	peaks := make([]map[string]any, 0, 3)
	seen := map[string]bool{}
	for _, item := range samples {
		if seen[item.at] {
			continue
		}
		seen[item.at] = true
		peaks = append(peaks, map[string]any{"at": item.at, "value": round(item.value)})
		if len(peaks) >= 3 {
			break
		}
	}
	stat["peaks"] = peaks
	return stat
}

// --------------------------------------------------------------- rows

func buildRows(record map[string]any) (any, bool) {
	raw, ok := record["rows"].([]any)
	if !ok || len(raw) == 0 {
		return nil, false
	}
	rows := make([]map[string]any, 0, 60)
	for _, item := range raw {
		row, ok := item.(map[string]any)
		if !ok {
			continue
		}
		entry := map[string]any{}
		for _, field := range []string{"label", "samples", "success", "fail", "tps", "avgMs", "p95", "p99"} {
			if value, ok := row[field]; ok && value != nil {
				entry[field] = value
			}
		}
		rows = append(rows, entry)
		if len(rows) >= 60 {
			break
		}
	}
	if len(rows) == 0 {
		return nil, false
	}
	return rows, true
}

// ---------------------------------------------------------- trend stats

func buildTrendStats(record map[string]any) (any, bool) {
	raw, ok := record["trend"].([]any)
	if !ok || len(raw) == 0 {
		return nil, false
	}
	var tpsValues, p95Values, p99Values []float64
	var successSum, failSum, samplesSum float64
	firstAt, lastAt := "", ""
	for _, item := range raw {
		point, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if firstAt == "" {
			firstAt = fmt.Sprintf("%v", point["at"])
		}
		lastAt = fmt.Sprintf("%v", point["at"])
		if value, ok := toFloat(point["tps"]); ok {
			tpsValues = append(tpsValues, value)
		}
		if value, ok := toFloat(point["p95"]); ok {
			p95Values = append(p95Values, value)
		}
		if value, ok := toFloat(point["p99"]); ok {
			p99Values = append(p99Values, value)
		}
		successSum += toFloatOrZero(point["success"])
		failSum += toFloatOrZero(point["fail"])
		samplesSum += toFloatOrZero(point["samples"])
	}
	if len(tpsValues) == 0 {
		return nil, false
	}
	out := map[string]any{
		"points":  len(raw),
		"from":    firstAt,
		"to":      lastAt,
		"success": successSum,
		"fail":    failSum,
		"samples": samplesSum,
		"tps_avg": round(average(tpsValues)),
		"tps_min": round(min(tpsValues)),
		"tps_max": round(max(tpsValues)),
	}
	if len(p95Values) > 0 {
		out["p95_max"] = round(max(p95Values))
	}
	if len(p99Values) > 0 {
		out["p99_max"] = round(max(p99Values))
	}
	return out, true
}

// ------------------------------------------------------------ run summary

func buildRunSummary(record map[string]any) (any, bool) {
	summary, ok := record["summary"].(map[string]any)
	if !ok || len(summary) == 0 {
		return nil, false
	}
	filtered := make(map[string]any, len(summary))
	for key, value := range summary {
		if key == "assessment" {
			continue
		}
		filtered[key] = value
	}
	if len(filtered) == 0 {
		return nil, false
	}
	return compactAny(filtered, 9000), true
}

// ----------------------------------------------------------------- logs

var logErrorPattern = regexp.MustCompile(`(?i)(error|fail(ed|ure)?|panic|fatal|timeout|timed out|refused|denied|exception|reset by peer|unreachable|dial tcp|tls handshake|50[0-9]\b|错误|失败|超时|拒绝|异常|中断|不可用|不可达)`)

func buildLogs(record map[string]any) (any, bool) {
	const (
		maxLines    = 90
		maxLineChar = 240
	)
	sources := []struct {
		name  string
		field string
	}{
		{name: "execLog", field: "execLog"},
		{name: "businessLog", field: "businessLog"},
		{name: "tunnelLog", field: "tunnelLog"},
		{name: "wireGuardClientsLog", field: "wireGuardClientsLog"},
	}
	selected := map[string][]string{}
	total := 0
	for _, source := range sources {
		raw, ok := record[source.field].([]any)
		if !ok {
			continue
		}
		matched := make([]string, 0, 8)
		tail := make([]string, 0, 4)
		for _, item := range raw {
			line, ok := item.(string)
			if !ok {
				line = fmt.Sprintf("%v", item)
			}
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			line = clip(line, maxLineChar)
			if logErrorPattern.MatchString(line) {
				matched = append(matched, line)
			}
			tail = append(tail, line)
			if len(tail) > 4 {
				tail = tail[1:]
			}
		}
		chosen := matched
		if len(chosen) == 0 {
			chosen = tail
		}
		if len(chosen) > maxLines/2 {
			// keep the most recent half
			chosen = chosen[len(chosen)-maxLines/2:]
		}
		if len(chosen) > 0 {
			selected[source.name] = chosen
			total += len(chosen)
		}
		if total >= maxLines {
			break
		}
	}
	if len(selected) == 0 {
		return nil, false
	}
	return selected, true
}

// --------------------------------------------------------------- helpers

func clip(text string, maxChars int) string {
	if maxChars <= 0 {
		return ""
	}
	runes := []rune(text)
	if len(runes) <= maxChars {
		return text
	}
	return string(runes[:maxChars]) + "…"
}

// compactAny shrinks a value so its JSON form fits maxChars: maps keep the
// largest-fit keys, arrays keep a prefix, strings are clipped. Values of any
// Go shape are normalized through JSON first so nested slices/maps of any
// concrete type behave the same.
func compactAny(value any, maxChars int) any {
	raw, err := json.Marshal(value)
	if err != nil {
		return map[string]any{"note": "unsupported payload"}
	}
	if len(raw) <= maxChars {
		return value
	}
	var normalized any
	if err := json.Unmarshal(raw, &normalized); err != nil {
		return fmt.Sprintf("[truncated %d bytes]", len(raw))
	}
	switch typed := normalized.(type) {
	case map[string]any:
		out := make(map[string]any, len(typed))
		spent := 0
		keys := make([]string, 0, len(typed))
		for key := range typed {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			itemRaw, err := json.Marshal(typed[key])
			if err != nil {
				continue
			}
			if spent+len(itemRaw) > maxChars*9/10 && len(out) > 0 {
				out["truncated_fields"] = keys[len(keys)-1:]
				break
			}
			if len(itemRaw) > maxChars/2 {
				out[key] = compactAny(typed[key], maxChars/2)
			} else {
				out[key] = typed[key]
			}
			spent += len(itemRaw)
		}
		return out
	case []any:
		out := make([]any, 0, len(typed))
		spent := 0
		for _, item := range typed {
			itemRaw, err := json.Marshal(item)
			if err != nil {
				continue
			}
			if spent+len(itemRaw) > maxChars*9/10 && len(out) > 0 {
				out = append(out, map[string]any{"truncated": true, "omitted_items": len(typed) - len(out)})
				break
			}
			out = append(out, item)
			spent += len(itemRaw)
		}
		return out
	case string:
		return clip(typed, maxChars/2)
	default:
		return fmt.Sprintf("[truncated %d bytes]", len(raw))
	}
}

func toFloat(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, !math.IsNaN(typed)
	case int:
		return float64(typed), true
	case int64:
		return float64(typed), true
	case json.Number:
		parsed, err := typed.Float64()
		return parsed, err == nil
	default:
		return 0, false
	}
}

func toFloatOrZero(value any) float64 {
	parsed, ok := toFloat(value)
	if !ok {
		return 0
	}
	return parsed
}

func average(values []float64) float64 {
	if len(values) == 0 {
		return 0
	}
	total := 0.0
	for _, value := range values {
		total += value
	}
	return total / float64(len(values))
}

func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	index := int(math.Ceil(p*float64(len(sorted)))) - 1
	if index < 0 {
		index = 0
	}
	if index >= len(sorted) {
		index = len(sorted) - 1
	}
	return sorted[index]
}

func min(values []float64) float64 {
	result := math.Inf(1)
	for _, value := range values {
		if value < result {
			result = value
		}
	}
	return result
}

func max(values []float64) float64 {
	result := math.Inf(-1)
	for _, value := range values {
		if value > result {
			result = value
		}
	}
	return result
}

func round(value float64) float64 {
	return math.Round(value*100) / 100
}

func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
	}
	return out
}

func filterOutKey(values []string, drop string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == drop {
			continue
		}
		out = append(out, value)
	}
	return out
}
