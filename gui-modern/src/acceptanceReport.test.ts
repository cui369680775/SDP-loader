import { describe, expect, it, beforeEach } from "vitest";
import {
  acceptanceFigureDataUri,
  acceptanceRate,
  acceptanceStateLabel,
  buildAcceptanceCsvReport,
  buildAcceptanceFigure,
  buildAcceptanceHtmlReport,
  buildAcceptanceJsonReport,
  buildAcceptanceMarkdownReport,
  clearAcceptanceVerdicts,
  getAcceptanceVerdicts,
  isTerminalAcceptanceState,
  recordAcceptanceVerdict,
  restoreAcceptanceVerdicts,
  subscribeAcceptanceVerdicts,
  type AcceptanceVerdictRecord
} from "./acceptanceReport";

function record(overrides: Partial<AcceptanceVerdictRecord> = {}): AcceptanceVerdictRecord {
  return {
    metric: "online_users",
    metricLabel: "最大在线用户数",
    state: "pass",
    target: 300,
    actual: 300,
    unit: "用户",
    headline: "最大在线用户数：达标 (300 / 300 用户)",
    rateText: "在线率 100.0%",
    description: "在 60 秒稳态保持期内，最低就绪保持 300/300 个客户端在线且 Token 续存正常。",
    judgedAt: "2026-10-11 23:10:00",
    agents: ["jmeter-slave-201"],
    targetEndpoint: "http://192.168.91.243:10022/index_128.html",
    seriesTitle: "就绪客户端数",
    series: [
      { time: "2026-10-11T23:09:00", value: 120 },
      { time: "2026-10-11T23:09:20", value: 260 },
      { time: "2026-10-11T23:09:40", value: 300 }
    ],
    ...overrides
  };
}

describe("acceptanceReport", () => {
  beforeEach(() => clearAcceptanceVerdicts());

  it("每项验收只保留最近一条终态结论并通知订阅者", () => {
    let hits = 0;
    const off = subscribeAcceptanceVerdicts(() => { hits += 1; });
    recordAcceptanceVerdict(record({ actual: 100, state: "fail", judgedAt: "first" }));
    recordAcceptanceVerdict(record({ actual: 300, state: "pass", judgedAt: "second" }));
    recordAcceptanceVerdict(record({ metric: "tunnel", metricLabel: "最大隧道吞吐量", unit: "Mbps", target: 1000, actual: 973.1, series: [] }));
    off();

    const verdicts = getAcceptanceVerdicts();
    expect(verdicts.map((item) => item.metric)).toEqual(["tunnel", "online_users"]);
    expect(verdicts[1].judgedAt).toBe("second");
    expect(hits).toBe(3);
  });

  it("内容未变化时不触发订阅", () => {
    let hits = 0;
    const off = subscribeAcceptanceVerdicts(() => { hits += 1; });
    recordAcceptanceVerdict(record());
    recordAcceptanceVerdict(record());
    off();
    expect(hits).toBe(1);
  });

  it("终态判定只认达标/未达标/无法判定", () => {
    expect(isTerminalAcceptanceState("pass")).toBe(true);
    expect(isTerminalAcceptanceState("fail")).toBe(true);
    expect(isTerminalAcceptanceState("inconclusive")).toBe(true);
    expect(isTerminalAcceptanceState("running")).toBe(false);
    expect(acceptanceStateLabel("inconclusive")).toBe("无法判定");
    expect(acceptanceRate({ target: 1000, actual: 973.1 })).toBe("97.3%");
    expect(acceptanceRate({ target: 0, actual: null })).toBe("-");
  });

  it("Markdown 报告含总览、结论、图与采样数据", () => {
    const md = buildAcceptanceMarkdownReport([record()], { generatedAt: "2026-10-11 23:10:00" });
    expect(md).toContain("# 验收结论报告");
    expect(md).toContain("| 最大在线用户数 | 300 用户 | 300 用户 | 达标 | 100.0% |");
    expect(md).toContain("判定说明：在 60 秒稳态保持期内");
    expect(md).toContain("data:image/svg+xml;base64,");
    expect(md).toContain("| 2026-10-11T23:09:40 | 300 |");
  });

  it("HTML 报告内嵌 SVG 图并转义文本", () => {
    const html = buildAcceptanceHtmlReport([record({ description: "<script>x</script>" })]);
    expect(html).toContain("<h1>验收结论报告</h1>");
    expect(html).toContain("data:image/svg+xml;base64,");
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("CSV 报告含结论行与时序行，JSON 报告可反序列化且带图", () => {
    const csv = buildAcceptanceCsvReport([record()]);
    expect(csv).toContain("acceptance_verdict,metric,target");
    expect(csv).toContain("最大在线用户数");
    expect(csv).toContain("acceptance_series,metric");
    expect(csv).toContain("report_meta,generated_at");

    const json = JSON.parse(buildAcceptanceJsonReport([record()], { generatedAt: "2026-10-11T23:10:00+08:00" }));
    expect(json.verdictCount).toBe(1);
    expect(json.summary).toBe("最大在线用户数=达标");
    expect(json.records[0].stateLabel).toBe("达标");
    expect(json.records[0].figureSvg).toContain("<svg");
  });

  it("空记录导出给出提示而不是空文件", () => {
    expect(buildAcceptanceMarkdownReport([])).toContain("暂无已完成的验收结论记录");
    expect(buildAcceptanceHtmlReport([])).toContain("暂无已完成的验收结论记录");
  });

  it("图少于两个采样点时不画图", () => {
    expect(buildAcceptanceFigure(record({ series: [{ time: "t1", value: 1 }] }))).toBeNull();
    const figure = buildAcceptanceFigure(record())!;
    expect(figure.svg).toContain("polyline");
    expect(figure.svg).toContain("目标 300 用户");
    expect(acceptanceFigureDataUri(figure.svg).startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("结论持久化到本地存储并可从历史记录恢复", () => {
    const original = (globalThis as any).localStorage;
    const map = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); }
    };
    try {
      recordAcceptanceVerdict(record({ metric: "tunnel", metricLabel: "最大隧道吞吐量", unit: "Mbps" }));
      recordAcceptanceVerdict(record());
      // 模拟刷新页面：模块状态丢失，只剩 localStorage
      const raw = map.get("quic-loader-acceptance-verdicts-v1");
      expect(raw).toBeTruthy();
      const saved = JSON.parse(raw as string);
      expect(saved.map((item: AcceptanceVerdictRecord) => item.metric)).toEqual(["tunnel", "online_users"]);

      clearAcceptanceVerdicts();
      expect(getAcceptanceVerdicts()).toEqual([]);

      restoreAcceptanceVerdicts(saved);
      expect(getAcceptanceVerdicts().map((item) => item.metric)).toEqual(["tunnel", "online_users"]);
      restoreAcceptanceVerdicts(undefined);
      expect(getAcceptanceVerdicts()).toHaveLength(2);
    } finally {
      (globalThis as any).localStorage = original;
      clearAcceptanceVerdicts();
    }
  });
});
