import { describe, expect, it } from "vitest";
import { aiReportSections, aiReportToMarkdown, validateAnalysisResponse, type AIAnalysisResponse } from "./analysisReport";

function response(overrides: Partial<AIAnalysisResponse> = {}): AIAnalysisResponse {
  return {
    report: {
      summary: "CPU 尖峰与业务超时时间吻合。",
      confidence: "high",
      data_quality: "partial",
      findings: [
        { title: "CPU 尖峰", severity: "warning", detail: "峰值 96.4%", evidence_refs: ["data.monitoring"] },
        { title: "超时日志", severity: "critical", detail: "dial timeout", evidence_refs: ["data.logs"] }
      ],
      limitations: ["监控覆盖 1/2"],
      recommendations: ["排查 svc-a"]
    },
    record_id: "run-1",
    model: "qwen-max",
    evidence_keys: ["data.basic", "data.monitoring", "data.logs"],
    omitted_sections: [],
    truncated: false,
    warnings: [],
    analyzed_at: "2026-09-28T12:00:00Z",
    attempts: 1,
    ...overrides
  };
}

describe("validateAnalysisResponse", () => {
  it("accepts a fully grounded response", () => {
    expect(validateAnalysisResponse(response())).toEqual([]);
  });

  it("flags hallucinated evidence refs", () => {
    const bad = response();
    bad.report.findings[0].evidence_refs = ["data.nonexistent"];
    const issues = validateAnalysisResponse(bad);
    expect(issues.some((issue) => issue.includes("data.nonexistent"))).toBe(true);
  });

  it("flags empty summary and refs", () => {
    const bad = response();
    bad.report.summary = "";
    bad.report.findings[1].evidence_refs = [];
    const issues = validateAnalysisResponse(bad);
    expect(issues.some((issue) => issue.includes("summary"))).toBe(true);
    expect(issues.some((issue) => issue.includes("证据引用"))).toBe(true);
  });

  it("rejects a missing report", () => {
    expect(validateAnalysisResponse({} as AIAnalysisResponse)).toEqual(["缺少 report 字段"]);
  });
});

describe("aiReportSections", () => {
  it("sorts findings by severity and labels them in Chinese", () => {
    const sections = aiReportSections(response().report, { includeMeta: true, model: "qwen-max" });
    const findings = sections.find((section) => section.key === "findings");
    expect(findings?.lines[0]).toContain("[严重] 超时日志");
    expect(findings?.lines[3]).toContain("[警告] CPU 尖峰");
    const meta = sections.find((section) => section.key === "meta");
    expect(meta?.lines.join("\n")).toContain("置信度：高");
    expect(meta?.lines.join("\n")).toContain("数据质量：部分缺失");
    expect(meta?.lines.join("\n")).toContain("模型：qwen-max");
  });

  it("keeps limitations and recommendations", () => {
    const sections = aiReportSections(response().report);
    expect(sections.map((section) => section.key)).toEqual(["summary", "findings", "limitations", "recommendations"]);
  });
});

describe("aiReportToMarkdown", () => {
  it("renders sections with the acceptance red-line disclaimer", () => {
    const markdown = aiReportToMarkdown(response().report, { includeMeta: true });
    expect(markdown).toContain("## AI 智能评估结论");
    expect(markdown).toContain("容量验收判定以规则引擎");
    expect(markdown).toContain("### 整体结论");
    expect(markdown).toContain("### 诊断发现（2）");
    expect(markdown).toContain("### 证据局限");
    expect(markdown).toContain("### 排查与优化建议");
  });

  it("survives an empty report", () => {
    expect(aiReportToMarkdown(undefined as never)).toBe("");
  });
});
