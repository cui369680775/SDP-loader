import type { SuspiciousPoint } from "./suspiciousPoints";

export type AISeverity = "info" | "warning" | "critical";
export type AIConfidence = "high" | "medium" | "low";
type AIDataQuality = "complete" | "partial" | "missing";

export type AIFinding = {
  title: string;
  severity: AISeverity;
  detail: string;
  evidence_refs: string[];
};

export type AIAnalysisReport = {
  summary: string;
  confidence: AIConfidence;
  data_quality: AIDataQuality;
  findings: AIFinding[];
  limitations: string[];
  recommendations: string[];
};

export type AIAnalysisResponse = {
  report: AIAnalysisReport;
  record_id: string;
  model: string;
  evidence_keys: string[];
  omitted_sections: string[];
  knowledge_docs?: string[];
  truncated: boolean;
  warnings: string[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  analyzed_at: string;
  attempts: number;
};

export type AIStoredAnalysis = {
  report: AIAnalysisReport;
  analyzed_at: string;
  model?: string;
  evidence_keys?: string[];
  warnings?: string[];
  omitted_sections?: string[];
  knowledge_docs?: string[];
  truncated?: boolean;
  suspicious_points?: SuspiciousPoint[];
};

export const AI_SEVERITY_LABEL: Record<string, string> = {
  info: "信息",
  warning: "警告",
  critical: "严重"
};

export const AI_CONFIDENCE_LABEL: Record<string, string> = {
  high: "高",
  medium: "中",
  low: "低"
};

export const AI_DATA_QUALITY_LABEL: Record<string, string> = {
  complete: "完整",
  partial: "部分缺失",
  missing: "缺失"
};

const VALID_SEVERITY = new Set(["info", "warning", "critical"]);

/**
 * validateAnalysisResponse re-checks the server response on the client:
 * every evidence ref must exist in the returned evidence key list. The server
 * already sanitizes; this catches a stale/mismatched response before it is
 * written into history or a report.
 */
export function validateAnalysisResponse(response: AIAnalysisResponse): string[] {
  const issues: string[] = [];
  if (!response?.report) {
    return ["缺少 report 字段"];
  }
  const report = response.report;
  if (!String(report.summary || "").trim()) issues.push("summary 为空");
  const allowed = new Set(response.evidence_keys || []);
  (report.findings || []).forEach((finding, index) => {
    if (!String(finding?.title || "").trim() || !String(finding?.detail || "").trim()) {
      issues.push(`第 ${index + 1} 条 finding 缺少标题或分析内容`);
      return;
    }
    if (!VALID_SEVERITY.has(finding.severity)) issues.push(`第 ${index + 1} 条 finding 严重度非法: ${finding.severity}`);
    const refs = finding.evidence_refs || [];
    if (!refs.length) {
      issues.push(`第 ${index + 1} 条 finding 没有证据引用`);
      return;
    }
    const invalid = refs.filter((ref) => !allowed.has(ref));
    if (invalid.length) issues.push(`第 ${index + 1} 条 finding 含非法证据引用: ${invalid.join(", ")}`);
  });
  return issues;
}

export type AIRenderSection = { key: string; title: string; lines: string[] };

/** Pure rendering of a report into display/export lines. */
export function aiReportSections(report: AIAnalysisReport, options: { includeMeta?: boolean; model?: string; analyzedAt?: string } = {}): AIRenderSection[] {
  if (!report) return [];
  const sections: AIRenderSection[] = [];
  sections.push({ key: "summary", title: "整体结论", lines: [report.summary || "-"] });
  if (options.includeMeta) {
    const meta: string[] = [
      `置信度：${AI_CONFIDENCE_LABEL[report.confidence] || report.confidence || "-"}`,
      `数据质量：${AI_DATA_QUALITY_LABEL[report.data_quality] || report.data_quality || "-"}`
    ];
    if (options.model) meta.push(`模型：${options.model}`);
    if (options.analyzedAt) meta.push(`分析时间：${options.analyzedAt}`);
    sections.push({ key: "meta", title: "评估元信息", lines: meta });
  }
  const severityRank: Record<string, number> = { critical: 0, warning: 1, info: 2 };
  const findings = [...(report.findings || [])].sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));
  sections.push({
    key: "findings",
    title: `诊断发现（${findings.length}）`,
    lines: findings.flatMap((finding) => [
      `[${AI_SEVERITY_LABEL[finding.severity] || finding.severity}] ${finding.title}`,
      `  ${finding.detail}`,
      `  证据：${(finding.evidence_refs || []).join("、") || "-"}`
    ])
  });
  if ((report.limitations || []).length) {
    sections.push({ key: "limitations", title: "证据局限", lines: report.limitations.map((item) => `- ${item}`) });
  }
  if ((report.recommendations || []).length) {
    sections.push({ key: "recommendations", title: "排查与优化建议", lines: report.recommendations.map((item) => `- ${item}`) });
  }
  return sections;
}

export function aiReportToMarkdown(report: AIAnalysisReport, options: Parameters<typeof aiReportSections>[1] = {}): string {
  const sections = aiReportSections(report, options);
  if (!sections.length) return "";
  const header = `## AI 智能评估结论\n\n> 本段为 LLM 基于真实压测证据生成的诊断参考；容量验收判定以规则引擎（assessment）与纯函数结论为准。`;
  const body = sections
    .map((section) => `### ${section.title}\n\n${section.lines.join("\n")}`)
    .join("\n\n");
  return `${header}\n\n${body}`;
}
