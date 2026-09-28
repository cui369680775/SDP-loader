// Package analysis builds a size-budgeted evidence context from one run
// history record, prompts an LLM for a structured diagnosis, and validates
// the answer against the evidence keys that were actually provided.
//
// 验收红线：本包只产出诊断结论（诊断/归因/建议），不产出验收判定。
// 验收判定始终由 internal/assessment 与 GUI 纯函数负责。
package analysis

// SuspiciousPoint is a pre-detected anomaly window (metric spike + aligned
// log lines) produced by the GUI before calling the LLM.
type SuspiciousPoint struct {
	Metric          string   `json:"metric"`
	NodeID          string   `json:"node_id,omitempty"`
	StartAt         string   `json:"start_at"`
	EndAt           string   `json:"end_at"`
	PeakValue       float64  `json:"peak_value"`
	Severity        string   `json:"severity,omitempty"`
	Reason          string   `json:"reason,omitempty"`
	RelatedLogLines []string `json:"related_log_lines,omitempty"`
}

type Finding struct {
	Title        string   `json:"title"`
	Severity     string   `json:"severity"`
	Detail       string   `json:"detail"`
	EvidenceRefs []string `json:"evidence_refs"`
}

// Report is the LLM diagnosis contract. It deliberately has no
// pass/fail acceptance field (see package comment).
type Report struct {
	Summary         string    `json:"summary"`
	Confidence      string    `json:"confidence"`
	DataQuality     string    `json:"data_quality"`
	Findings        []Finding `json:"findings"`
	Limitations     []string  `json:"limitations"`
	Recommendations []string  `json:"recommendations"`
}

const (
	ConfidenceHigh   = "high"
	ConfidenceMedium = "medium"
	ConfidenceLow    = "low"

	DataQualityComplete = "complete"
	DataQualityPartial  = "partial"
	DataQualityMissing  = "missing"

	SeverityInfo     = "info"
	SeverityWarning  = "warning"
	SeverityCritical = "critical"
)

var validConfidence = map[string]bool{ConfidenceHigh: true, ConfidenceMedium: true, ConfidenceLow: true}
var validDataQuality = map[string]bool{DataQualityComplete: true, DataQualityPartial: true, DataQualityMissing: true}
var validSeverity = map[string]bool{SeverityInfo: true, SeverityWarning: true, SeverityCritical: true}
