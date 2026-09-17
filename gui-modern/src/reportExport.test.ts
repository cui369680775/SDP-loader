import { describe, expect, it } from "vitest";
import { buildCsvReport, buildHtmlReport, buildJsonReport, buildMarkdownReport, buildWireGuardAuditIssueRows, normalizeWireGuardClientAuditRecord } from "./reportExport";

describe("assessment report export", () => {
  const meta = {
    generatedAt: "2026-08-04T00:00:00Z",
    assessment: {
      state: "inconclusive",
      title: "无法判断",
      confidence: "low",
      limitations: ["Agent 无效"],
      recommendations: ["补齐证据后重跑"]
    }
  };

  it("keeps the three-state assessment in HTML, Markdown and JSON", () => {
    expect(buildHtmlReport([], [], meta)).toContain("统一验收评估");
    expect(buildHtmlReport([], [], meta)).toContain("Agent 无效");
    expect(buildMarkdownReport([], [], meta)).toContain("无法判断");
    expect(buildJsonReport([], [], meta)).toContain('"assessment"');
  });

  it("exports the specification acceptance matrix without treating missing rows as failures", () => {
    const specificationAcceptance = {
      enabled: true,
      profile: { name: "规格一 · 1000 最大在线用户" },
      complianceRate: null,
      passedCount: 0,
      failedCount: 0,
      inconclusiveCount: 0,
      notMeasuredCount: 4,
      rows: [{
        metric: "最大在线用户数",
        productLayer: "控制层 + WireGuard",
        specialty: "客户端专项 / 真实业务场景",
        targetText: ">= 1000 用户",
        actualText: "未测",
        state: "not_measured",
        source: "当前任务结果",
        explanation: "本轮没有在线用户证据。",
        limitation: "需要在线稳定窗口。"
      }]
    };
    const reportMeta = { ...meta, specificationAcceptance };
    expect(buildMarkdownReport([], [], reportMeta)).toContain("产品规格验收矩阵");
    expect(buildMarkdownReport([], [], reportMeta)).toContain("暂无可判定项");
    expect(buildMarkdownReport([], [], reportMeta)).toContain("未测");
    expect(buildCsvReport([], [], [], reportMeta)).toContain("specification_acceptance");
    expect(buildHtmlReport([], [], reportMeta)).toContain("规格一 · 1000 最大在线用户");
    expect(buildJsonReport([], [], reportMeta)).toContain('"specificationAcceptance"');
  });

  it("labels specialty and composite reports by scope", () => {
    const specialty = { ...meta, scope: "specialty" as const, domain: "business" as const, domainLabel: "业务访问" };
    const composite = { ...meta, scope: "composite" as const, domain: "composite" as const, domainLabel: "综合" };

    expect(buildHtmlReport([], [], specialty)).toContain("SDP 业务访问性能报告");
    expect(buildMarkdownReport([], [], specialty)).toContain("# SDP 业务访问性能报告");
    expect(buildHtmlReport([], [], composite)).toContain("SDP 综合性能评估报告");
    expect(buildJsonReport([], [], specialty)).toContain('"scope": "specialty"');
  });

  it("keeps a specialty report scoped to the selected domain", () => {
    const control = {
      ...meta,
      scope: "specialty" as const,
      domain: "control" as const,
      domainLabel: "控制器",
      metricMappings: [
        { key: "control-latency", layer: "控制层", metric: "控制层延时", value: "20", unit: "ms", sourceType: "采集值", source: "控制层" },
        { key: "max-online-users", layer: "客户端/隧道", metric: "最大在线用户数", value: "100", unit: "用户", sourceType: "采集值", source: "真实业务" },
        { key: "business-latency", layer: "业务访问", metric: "业务访问延时", value: "30", unit: "ms", sourceType: "采集值", source: "真实业务" },
        { key: "business-rps", layer: "业务访问", metric: "业务 TPS", value: "10", unit: "req/s", sourceType: "计算值", source: "真实业务" }
      ],
      realBusinessAcceptance: { title: "真实业务通过" },
      realBusinessCapacity: [{ name: "真实业务容量", value: "100" }]
    };
    const html = buildHtmlReport([], [], control);
    const markdown = buildMarkdownReport([], [], control);
    const csv = buildCsvReport([], [], [], control);
    const json = JSON.parse(buildJsonReport([], [], control)) as { diagnostics: Record<string, unknown> };

    expect(html).toContain("控制层诊断建议");
    expect(html).not.toContain("业务层诊断建议");
    expect(html).not.toContain("真实业务验收结论");
    expect(html).not.toContain("真实业务容量评估");
    expect(html).not.toContain("最大在线用户数");
    expect(html).not.toContain("业务 TPS");
    expect(markdown).not.toContain("最大在线用户数");
    expect(markdown).not.toContain("业务 TPS");
    expect(csv).not.toContain("最大在线用户数");
    expect(csv).not.toContain("业务 TPS");
    expect(JSON.stringify(json)).not.toContain("最大在线用户数");
    expect(JSON.stringify(json)).not.toContain("业务 TPS");
    expect((json as { metricMappings: Array<{ key?: string }> }).metricMappings.map((row) => row.key)).toEqual(["control-latency"]);
    expect(Object.keys(json.diagnostics)).toEqual(["control"]);
  });

  it("keeps real business reports focused on business and client evidence", () => {
    const realBusiness = {
      ...meta,
      scope: "specialty" as const,
      domain: "realBusiness" as const,
      domainLabel: "真实业务场景"
    };
    const json = JSON.parse(buildJsonReport([], [], realBusiness)) as { diagnostics: Record<string, unknown> };

    expect(Object.keys(json.diagnostics)).toEqual(["real_business_business", "real_business_wireguard"]);
    expect(buildMarkdownReport([], [], realBusiness)).toContain("真实业务场景业务链路诊断建议");
  });

  it("includes dual-axis trend charts for control and business performance", () => {
    const controlTrend = [
      { at: "2026-08-04T00:00:00Z", samples: 10, success: 10, fail: 0, tps: 100, avgMs: 15, p95: 25, p99: 30, concurrency: 50 },
      { at: "2026-08-04T00:00:10Z", samples: 20, success: 20, fail: 0, tps: 200, avgMs: 20, p95: 35, p99: 45, concurrency: 100 }
    ];
    const html = buildHtmlReport([], [], meta, [], {}, undefined, controlTrend);
    expect(html).toContain("控制器吞吐量与响应时间趋势");
    expect(html).toContain("控制器并发量与响应时间趋势");
    expect(html).toContain("chart-legend");
  });

  it("includes client business evidence and audit records in a client specialty report", () => {
    const wireguard = {
      ...meta,
      scope: "specialty" as const,
      domain: "wireguard" as const,
      domainLabel: "客户端",
    };
    const business = {
      summary: { total_requests: 32, success_rate: 1, business_rps: 32, avg_response_ms: 46.09 },
      interfaces: [{ name: "业务系统健康检查", count: 32, success: 32, fail: 0, rps: 32, p50Ms: 40, avgMs: 46.09, p95Ms: 100, p99Ms: 100 }]
    };
    const auditRecords = [
      { agent: "agent-1", clientIndex: 1, namespace: "ns-1", user: "testuser", targetType: "allowed", url: "http://oa/health", expected: "HTTP 200/放行", status: "200 OK", httpStatus: 200, latencyMs: 15, passed: true },
      { agent: "agent-1", clientIndex: 1, namespace: "ns-1", user: "testuser", targetType: "blocked", url: "http://finance/", expected: "阻断(403/超时/拒绝)", status: "403 Forbidden", httpStatus: 403, latencyMs: 8, passed: true }
    ];
    const html = buildHtmlReport([], [], wireguard, [], business, {
      clients: [{ agent: "agent-1", index: 1, namespace: "ns-1", interface: "wg-1", ready: true, namespaceExists: true, interfaceExists: true, addressConfigured: true, routesConfigured: 1, peerConfigured: true }],
      auditRecords
    });

    expect(html).toContain("客户端业务验证");
    expect(html).toContain("客户端策略合规与连通验收明细");
    expect(html).toContain("http://oa/health");
    expect(html).toContain("http://finance/");
    expect(html).toContain("业务层场景与接口结果");
    expect(html).toContain("WireGuard 客户端池健康验收");
  });

  it("keeps legacy successful audit records compliant and groups repeated issues", () => {
    const legacyPass = normalizeWireGuardClientAuditRecord({
      client_index: 1, namespace: "ns-1", user: "alice", scenario: "连通与策略验收巡检",
      interface: "正向放行连通探测", success: true, status_code: 200
    }, "agent-1");
    const firstFailure = normalizeWireGuardClientAuditRecord({
      client_index: 2, namespace: "ns-2", user: "bob", scenario: "连通与策略验收巡检",
      interface: "反向越权阻断探测", success: false, status_code: 200, error_msg: "unexpected HTTP status 200"
    }, "agent-1");
    const secondFailure = normalizeWireGuardClientAuditRecord({
      client_index: 3, namespace: "ns-3", user: "carol", scenario: "连通与策略验收巡检",
      interface: "反向越权阻断探测", success: false, status_code: 200, error_msg: "unexpected HTTP status 200"
    }, "agent-1");

    expect(legacyPass.passed).toBe(true);
    expect(legacyPass.httpStatus).toBe(200);
    expect(buildWireGuardAuditIssueRows([legacyPass, firstFailure, secondFailure])).toMatchObject([{
      targetType: "blocked", occurrences: 2, affectedClients: 2, httpStatus: 200
    }]);
  });

  it("exports CSV metadata and escapes quotes in failure details", () => {
    const csv = buildCsvReport([], [{ label: "login", errorType: "http", errorMsg: 'bad "request"', count: 2 }], [], meta);

    expect(csv).toContain("section,key,value");
    expect(csv).toContain('"bad ""request"""');
    expect(csv).toContain(',2');
  });

  it("keeps empty reports valid instead of throwing", () => {
    expect(() => buildCsvReport([], [], [], {})).not.toThrow();
    expect(() => buildHtmlReport([], [], {})).not.toThrow();
    expect(() => buildMarkdownReport([], [], {})).not.toThrow();
    expect(() => buildJsonReport([], [], {})).not.toThrow();
  });

  it("labels missing composite evidence as not executed instead of measured zero", () => {
    const report = buildMarkdownReport([], [], { scope: "composite", domain: "composite", domainLabel: "综合" });

    expect(report).toContain("控制层容量：未执行，暂无控制层结果。");
    expect(report).toContain("业务访问链路：未执行，暂无业务层请求结果。");
    expect(report).toContain("隧道链路能力：未执行，暂无网络链路采样。");
    expect(report).not.toContain("控制层容量：样本 0，成功 0");
  });
});
