package analysis

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// ParseReport extracts the report JSON object from raw model output,
// tolerating markdown fences and surrounding prose.
func ParseReport(content string) (Report, error) {
	raw := strings.TrimSpace(content)
	raw = stripCodeFence(raw)
	var report Report
	if err := json.Unmarshal([]byte(raw), &report); err == nil {
		return report, nil
	}
	index := strings.Index(raw, "{")
	if index < 0 {
		return Report{}, fmt.Errorf("LLM 输出中找不到 JSON 对象")
	}
	decoder := json.NewDecoder(strings.NewReader(raw[index:]))
	if err := decoder.Decode(&report); err != nil {
		return Report{}, fmt.Errorf("LLM 输出不是合法 JSON: %w", err)
	}
	return report, nil
}

func stripCodeFence(raw string) string {
	if !strings.HasPrefix(raw, "```") {
		return raw
	}
	lines := strings.Split(raw, "\n")
	if len(lines) > 0 {
		first := strings.TrimSpace(lines[0])
		if first == "```" || strings.HasPrefix(first, "```") {
			lines = lines[1:]
		}
	}
	if len(lines) > 0 {
		last := strings.TrimSpace(lines[len(lines)-1])
		if last == "```" {
			lines = lines[:len(lines)-1]
		}
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// SanitizeResult reports what was repaired (warnings) and what is so broken
// that the answer must be regenerated (structural).
type SanitizeResult struct {
	Warnings   []string
	Structural []string
}

func (r SanitizeResult) NeedsRepair() bool { return len(r.Structural) > 0 }

// SanitizeReport enforces the evidence contract:
//   - enum fields are normalized,
//   - data_quality is downgraded when the context was truncated/omitted,
//   - evidence_refs are filtered to actually-provided keys (hallucinated
//     refs drop the finding instead of silently passing),
//   - overlong text is clipped to keep history records small.
func SanitizeReport(report *Report, built BuiltContext) SanitizeResult {
	var result SanitizeResult
	warnf := func(format string, args ...any) {
		result.Warnings = append(result.Warnings, fmt.Sprintf(format, args...))
	}

	report.Summary = clip(strings.TrimSpace(report.Summary), 2000)
	if report.Summary == "" {
		result.Structural = append(result.Structural, "summary 为空")
	}

	if !validConfidence[report.Confidence] {
		warnf("confidence 取值非法(%q)，已修正为 low", report.Confidence)
		report.Confidence = ConfidenceLow
	}

	contextDamaged := built.Truncated || len(built.Omitted) > 0
	if !validDataQuality[report.DataQuality] {
		warnf("data_quality 取值非法(%q)，已按上下文状态重算", report.DataQuality)
		report.DataQuality = ""
	}
	if report.DataQuality == "" {
		if contextDamaged {
			report.DataQuality = DataQualityPartial
		} else {
			report.DataQuality = DataQualityComplete
		}
	}
	if report.DataQuality == DataQualityComplete && contextDamaged {
		warnf("上下文存在截断/省略，data_quality 由 complete 下调为 partial")
		report.DataQuality = DataQualityPartial
	}
	if report.DataQuality == DataQualityMissing && len(report.Findings) > 0 && report.Summary != "" {
		// missing 仅当确实拿不到结论；模型既给出结论又标 missing 属矛盾，按 partial 处理。
		warnf("data_quality=missing 与已有结论矛盾，已下调为 partial")
		report.DataQuality = DataQualityPartial
	}

	allowed := make(map[string]bool, len(built.EvidenceKeys))
	for _, key := range built.EvidenceKeys {
		allowed[key] = true
	}

	kept := make([]Finding, 0, len(report.Findings))
	for i := range report.Findings {
		finding := &report.Findings[i]
		finding.Title = clip(strings.TrimSpace(finding.Title), 200)
		finding.Detail = clip(strings.TrimSpace(finding.Detail), 3000)
		if finding.Title == "" || finding.Detail == "" {
			warnf("第 %d 条 finding 缺少 title/detail，已丢弃", i+1)
			continue
		}
		if !validSeverity[finding.Severity] {
			warnf("第 %d 条 finding severity 非法(%q)，已修正为 info", i+1, finding.Severity)
			finding.Severity = SeverityInfo
		}
		original := len(finding.EvidenceRefs)
		finding.EvidenceRefs = filterAllowed(finding.EvidenceRefs, allowed)
		if len(finding.EvidenceRefs) == 0 {
			warnf("第 %d 条 finding「%s」的 evidence_refs 全部不在允许列表内（幻觉引用），已丢弃该条", i+1, finding.Title)
			continue
		}
		if len(finding.EvidenceRefs) != original {
			warnf("第 %d 条 finding「%s」有 %d 个非法引用被剔除", i+1, finding.Title, original-len(finding.EvidenceRefs))
		}
		kept = append(kept, *finding)
	}
	report.Findings = kept
	if len(kept) == 0 {
		result.Structural = append(result.Structural, "没有通过证据校验的 findings（至少需要 1 条合法引用的 finding）")
	}

	report.Limitations = clipList(report.Limitations, 20, 500)
	report.Recommendations = clipList(report.Recommendations, 20, 500)

	// Red line ①: acceptance verdicts belong to the platform's rule engine
	// (assessment), never to the model. The prompt forbids them; this makes
	// the violation visible in the UI instead of letting the sentence pass
	// as if the platform had judged it.
	if phrase := acceptanceVerdictPhrase(report); phrase != "" {
		warnf("输出含验收判定措辞（%q）：验收结论只由平台规则引擎给出，本报告的该句不作为验收依据", phrase)
	}
	return result
}

// acceptanceVerdictRe matches a verdict word next to an acceptance/target
// word, in either order, within a short span so an ordinary sentence about
// latency targets ("目标为 200ms") is not flagged.
var acceptanceVerdictRe = regexp.MustCompile(
	`(?:验收|目标|目标值|指标)[^。；\n]{0,12}(?:通过|不通过|未通过|达标|未达标|合格|不合格|满足|未满足|达成|未达成|达到|未达到)|(?:通过|不通过|未通过|达标|未达标|满足|未满足|达成|未达成|达到|未达到)[^。；\n]{0,12}(?:验收|目标|指标)`)

// acceptanceVerdictPhrase reports the first acceptance verdict found in the
// report body, or "" when the model stayed within its diagnostic lane.
func acceptanceVerdictPhrase(report *Report) string {
	candidates := []string{report.Summary}
	for _, finding := range report.Findings {
		candidates = append(candidates, finding.Title, finding.Detail)
	}
	candidates = append(candidates, report.Recommendations...)
	for _, text := range candidates {
		if match := acceptanceVerdictRe.FindString(text); match != "" {
			return clip(match, 80)
		}
	}
	return ""
}

func filterAllowed(refs []string, allowed map[string]bool) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(refs))
	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if ref == "" || seen[ref] {
			continue
		}
		if !allowed[ref] {
			continue
		}
		seen[ref] = true
		out = append(out, ref)
	}
	return out
}

func clipList(values []string, maxItems, maxChars int) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = clip(strings.TrimSpace(value), maxChars)
		if value != "" {
			out = append(out, value)
		}
		if len(out) >= maxItems {
			break
		}
	}
	return out
}
