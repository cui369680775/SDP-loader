import { describe, expect, it } from "vitest";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport } from "./reportExport";
import type { AcceptanceVerdictRecord } from "./acceptanceReport";

const verdict: AcceptanceVerdictRecord = {
  metric: "online_users",
  metricLabel: "最大在线用户数",
  state: "fail",
  target: 500,
  actual: 498,
  unit: "用户",
  headline: "最大在线用户数：未达标 (498 / 500 用户)",
  rateText: "在线率 99.6%",
  description: "稳态保持期内最低就绪 498/500 个客户端在线。",
  firstFailure: "首个失败样本：user-22 timeout",
  judgedAt: "2026-10-11 23:20:00",
  agents: ["jmeter-slave-201"],
  targetEndpoint: "http://192.168.91.243:10022/index_128.html",
  seriesTitle: "就绪客户端数",
  series: [{ time: "2026-10-11T23:19:40", value: 500 }, { time: "2026-10-11T23:19:50", value: 498 }],
  probeRows: [{ target: 400, actual: 400, state: "pass", explanation: "达标" }, { target: 500, actual: 498, state: "fail", explanation: "差 2 个" }]
};

describe("acceptance verdicts in total report", () => {
  const meta = { generatedAt: "2026-10-11 23:25:00", acceptance: [verdict] };

  it("markdown 报告含验收目标对照章节、判定说明与探测档位", () => {
    const md = buildMarkdownReport([], [], meta);
    expect(md).toContain("## 验收目标对照");
    expect(md).toContain("| 最大在线用户数 | 500 用户 | 498 用户 | 未达标 | 99.6% |");
    expect(md).toContain("首个失败样本：user-22 timeout");
    expect(md).toContain("探测档位：400(400 达标)；500(498 未达标)");
  });

  it("HTML 报告含验收目标对照表格与明细", () => {
    const html = buildHtmlReport([], [], meta);
    expect(html).toContain("验收目标对照");
    expect(html).toContain("最大在线用户数：未达标 (498 / 500 用户)");
  });

  it("CSV 报告含结论行与时序行", () => {
    const csv = buildCsvReport([], [], [], meta);
    expect(csv).toContain("acceptance_verdict,metric,target");
    expect(csv).toContain("最大在线用户数");
    expect(csv).toContain("acceptance_series,metric");
  });

  it("JSON 报告原样带上验收结论", () => {
    const json = JSON.parse(buildJsonReport([], [], meta));
    expect(json.meta.acceptance[0].headline).toContain("未达标");
  });

  it("没有验收结论时不生成该章节", () => {
    expect(buildMarkdownReport([], [], { generatedAt: "x" })).not.toContain("验收目标对照");
    expect(buildHtmlReport([], [], { generatedAt: "x" })).not.toContain("验收目标对照");
  });
});
