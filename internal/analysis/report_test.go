package analysis

import (
	"strings"
	"testing"
)

func TestParseReportPlain(t *testing.T) {
	report, err := ParseReport(`{"summary":"结论","confidence":"high","data_quality":"complete","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}],"limitations":[],"recommendations":[]}`)
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary != "结论" || len(report.Findings) != 1 {
		t.Fatalf("unexpected report: %+v", report)
	}
}

func TestParseReportFenced(t *testing.T) {
	raw := "```json\n{\"summary\":\"结论\",\"confidence\":\"low\",\"data_quality\":\"partial\",\"findings\":[]}\n```"
	report, err := ParseReport(raw)
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary != "结论" {
		t.Fatalf("unexpected: %+v", report)
	}
}

func TestParseReportWithProse(t *testing.T) {
	raw := "分析如下：\n{\"summary\":\"结论\",\"confidence\":\"medium\",\"data_quality\":\"partial\",\"findings\":[]}\n以上。"
	report, err := ParseReport(raw)
	if err != nil {
		t.Fatal(err)
	}
	if report.Summary != "结论" {
		t.Fatalf("unexpected: %+v", report)
	}
}

func TestParseReportRejectsGarbage(t *testing.T) {
	if _, err := ParseReport("没有任何对象"); err == nil {
		t.Fatal("expected error")
	}
	if _, err := ParseReport(`{"summary":`); err == nil {
		t.Fatal("expected error for truncated JSON")
	}
}

func TestSanitizeReportDropsHallucinatedRefs(t *testing.T) {
	built := BuiltContext{EvidenceKeys: []string{"data.basic", "data.monitoring"}}
	report := Report{
		Summary:     "结论",
		Confidence:  "high",
		DataQuality: "complete",
		Findings: []Finding{
			{Title: "合法", Severity: "critical", Detail: "CPU 96%", EvidenceRefs: []string{"data.monitoring"}},
			{Title: "幻觉", Severity: "warning", Detail: "编造", EvidenceRefs: []string{"data.nonexistent"}},
			{Title: "混合", Severity: "unknown", Detail: "部分合法", EvidenceRefs: []string{"data.basic", "made.up"}},
		},
	}
	result := SanitizeReport(&report, built)
	if len(report.Findings) != 2 {
		t.Fatalf("expected 2 findings after dropping hallucinated one, got %d: %+v", len(report.Findings), report.Findings)
	}
	if report.Findings[1].Severity != SeverityInfo {
		t.Fatalf("invalid severity must normalize to info: %+v", report.Findings[1])
	}
	if len(report.Findings[1].EvidenceRefs) != 1 || report.Findings[1].EvidenceRefs[0] != "data.basic" {
		t.Fatalf("illegal ref must be filtered: %+v", report.Findings[1])
	}
	if result.NeedsRepair() {
		t.Fatalf("partial validation issues must not trigger repair: %v", result.Structural)
	}
	if len(result.Warnings) == 0 {
		t.Fatal("repairs must be reported as warnings")
	}
}

func TestSanitizeReportDowngradesDataQualityWhenTruncated(t *testing.T) {
	built := BuiltContext{EvidenceKeys: []string{"data.basic"}, Truncated: true, Omitted: []string{"logs"}}
	report := Report{
		Summary:     "结论",
		Confidence:  "high",
		DataQuality: "complete",
		Findings:    []Finding{{Title: "t", Severity: "info", Detail: "d", EvidenceRefs: []string{"data.basic"}}},
	}
	SanitizeReport(&report, built)
	if report.DataQuality != DataQualityPartial {
		t.Fatalf("data_quality must downgrade to partial, got %q", report.DataQuality)
	}
}

func TestSanitizeReportRequiresFindings(t *testing.T) {
	built := BuiltContext{EvidenceKeys: []string{"data.basic"}}
	report := Report{Summary: "结论", Confidence: "high", DataQuality: "complete"}
	result := SanitizeReport(&report, built)
	if !result.NeedsRepair() {
		t.Fatal("zero validated findings must trigger repair")
	}
	if len(result.Structural) == 0 {
		t.Fatal("structural issue list must not be empty")
	}
}

func TestSanitizeReportNormalizesEnums(t *testing.T) {
	built := BuiltContext{EvidenceKeys: []string{"data.basic"}}
	report := Report{
		Summary:     "结论",
		Confidence:  "超级高",
		DataQuality: "完美",
		Findings:    []Finding{{Title: "t", Severity: "info", Detail: "d", EvidenceRefs: []string{"data.basic"}}},
	}
	SanitizeReport(&report, built)
	if report.Confidence != ConfidenceLow {
		t.Fatalf("invalid confidence must become low: %q", report.Confidence)
	}
	if report.DataQuality != DataQualityComplete {
		t.Fatalf("invalid data_quality must be recomputed: %q", report.DataQuality)
	}
}

func TestBuildMessagesCarriesEvidenceKeys(t *testing.T) {
	built := BuiltContext{
		JSON:         `{"basic":{"id":"run-1"}}`,
		EvidenceKeys: []string{"data.basic", "assess.monitoring"},
	}
	messages := BuildMessages(built, "重点看 CPU")
	if len(messages) != 2 {
		t.Fatalf("expected system+user messages, got %d", len(messages))
	}
	if !strings.Contains(messages[1].Content, `"data.basic"`) {
		t.Fatalf("user message must list evidence keys: %s", messages[1].Content)
	}
	if !strings.Contains(messages[1].Content, "重点看 CPU") {
		t.Fatal("extra notes must be included")
	}
	if !strings.Contains(messages[0].Content, "验收") {
		t.Fatal("system prompt must state the acceptance red line")
	}
}

func TestBuildRepairMessagesCarriesIssues(t *testing.T) {
	built := BuiltContext{JSON: "{}", EvidenceKeys: []string{"data.basic"}}
	messages := BuildRepairMessages(built, "", []string{"summary 为空"})
	if len(messages) != 4 {
		t.Fatalf("expected 4 messages, got %d", len(messages))
	}
	if !strings.Contains(messages[3].Content, "summary 为空") {
		t.Fatalf("repair message must carry issues: %s", messages[3].Content)
	}
}
