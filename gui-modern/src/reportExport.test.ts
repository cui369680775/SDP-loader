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

  it("exports behavior-group results before detailed scenario diagnostics", () => {
    const realBusiness = {
      ...meta,
      scope: "specialty" as const,
      domain: "realBusiness" as const,
      domainLabel: "真实业务场景",
      summary: {
        groups: [{
          id: "stability-active",
          name: "业务访问用户",
          desired_users: 200,
          online_peak: 198,
          scenario_success: 200,
          failed_users: 0,
          mode: "continuous",
          business: { total_requests: 1000, successful_count: 999, business_rps: 20, p95_ms: 85 }
        }]
      }
    };
    const markdown = buildMarkdownReport([], [], realBusiness);
    const html = buildHtmlReport([], [], realBusiness);
    const csv = buildCsvReport([], [], [], realBusiness);
    const json = JSON.parse(buildJsonReport([], [], realBusiness)) as { stabilityGroups: unknown[] };

    expect(markdown).toContain("## 行为组稳定性结果");
    expect(markdown).toContain("业务访问用户");
    expect(html).toContain("行为组稳定性结果");
    expect(html).toContain("业务访问用户");
    expect(csv).toContain("stability_group,name,planned_users");
    expect(json.stabilityGroups).toHaveLength(1);
  });

  it("renders control trend charts in HTML and preserves controlTrend in JSON", () => {
    const controlTrend = [
      { at: "2026-08-04T00:00:00Z", samples: 10, success: 10, fail: 0, tps: 100, avgMs: 15, p95: 25, p99: 30, concurrency: 50 },
      { at: "2026-08-04T00:00:10Z", samples: 20, success: 20, fail: 0, tps: 200, avgMs: 20, p95: 35, p99: 45, concurrency: 100 }
    ];
    const html = buildHtmlReport([], [], meta, [], {}, undefined, controlTrend);
    expect(html).toContain("控制层性能趋势");
    expect(html).toContain("控制器吞吐量与响应时间趋势");
    expect(html).toContain("<svg");
    expect(JSON.parse(buildJsonReport([], [], meta, [], {}, undefined, controlTrend)).controlTrend).toEqual(controlTrend);
  });

  it("shows KPI cards and flags unmatched-scenario failures in the overview", () => {
    const rows = [{
      key: "scenario-1",
      label: "完整登录链路",
      level: "scenario",
      samples: 4422,
      success: 4411,
      fail: 11,
      avgMs: 275.14,
      tps: 71.84,
      p95: 918.92,
      p99: 2410.26,
      errorRate: 0.25
    }, {
      key: "unmatched",
      label: "未匹配场景",
      level: "scenario",
      samples: 11,
      success: 0,
      fail: 11,
      avgMs: 0,
      tps: 0.18,
      p95: 0,
      p99: 0,
      errorRate: 100
    }] as any;
    const html = buildHtmlReport(rows, [], {
      scope: "specialty",
      domain: "control",
      domainLabel: "控制层",
      concurrency: 20,
      durationSec: 60
    });
    expect(html).toContain("核心指标概览");
    expect(html).toContain("样本总数");
    expect(html).toContain("异常提示");
    expect(html).toContain("未匹配场景失败：11/11（100.00%）");
    expect(html).toContain("控制层诊断建议");
    expect(html).toContain("不能将本结果判为“未发现明显异常”");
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

describe("report measurement caveats", () => {
  it("discloses Agent runtime limits in markdown, html and json", () => {
    const meta = {
      generatedAt: "2026-08-04T00:00:00Z",
      runtimeLimitations: ["namespace request does not reuse connections across requests"]
    } as any;
    const markdown = buildMarkdownReport([], [], meta);
    const html = buildHtmlReport([], [], meta);
    const json = JSON.parse(buildJsonReport([], [], meta));

    expect(markdown).toContain("namespace request does not reuse connections across requests");
    expect(html).toContain("namespace request does not reuse connections across requests");
    expect(json.caveats.join("\n")).toContain("namespace request does not reuse connections across requests");
  });

  it("marks a request-mode peak as unusable for hold-open acceptance", () => {
    const meta = { connectionMode: "request", connectionPeakBasis: "" } as any;
    const markdown = buildMarkdownReport([], [], meta);
    expect(markdown).toContain("不作为 hold_open 交叠窗口口径的验收证据");
  });

  it("explains the tunnel sum versus max difference with multiple jobs", () => {
    const markdown = buildMarkdownReport([], [], {} as any, [{ name: "t1" }, { name: "t2" }] as any);
    expect(markdown).toContain("单任务最高接收吞吐");
  });

  it("states that wireguard ready excludes handshake verification", () => {
    const markdown = buildMarkdownReport([], [], { wireguardClientSim: { enabled: true } } as any);
    expect(markdown).toContain("不包含握手成功校验");
  });

  it("prefers explicit caveats over derived ones", () => {
    const markdown = buildMarkdownReport([], [], { caveats: ["自定义限定"] } as any, [{ name: "t1" }, { name: "t2" }] as any);
    expect(markdown).toContain("自定义限定");
    expect(markdown).not.toContain("单任务最高接收吞吐");
  });

  it("adds no caveat section when nothing applies", () => {
    const markdown = buildMarkdownReport([], [], {} as any);
    expect(markdown).not.toContain("本次运行的测量限定");
  });
});

describe("report data provenance", () => {
  it("adds the collector source column to the monitoring series table", () => {
    const meta = {
      monitoring: {
        source: "categraf",
        series: [{ node_id: "app-01", metric: "cpu_usage_pct", unit: "pct", points: [{ at: "2026-08-04T00:00:00Z", value: 10 }, { at: "2026-08-04T00:01:00Z", value: 20 }] }]
      }
    } as any;
    const csv = buildCsvReport([], [], [], meta);
    expect(csv).toContain("monitoring_series,node,metric,source,samples");
    const seriesLine = csv.split("\n").find((row) => row.includes("cpu_usage_pct") && row.includes("app-01")) || "";
    expect(seriesLine).toContain("categraf");
    expect(seriesLine).toContain("2");

    const markdown = buildMarkdownReport([], [], meta);
    expect(markdown).toContain("采集源");
    expect(markdown).toContain("categraf");
  });

  it("warns that a mixed collector source mixes definitions", () => {
    const markdown = buildMarkdownReport([], [], {
      monitoring: { source: "mixed", series: [] }
    } as any);
    expect(markdown).toContain("混合模式");
    expect(markdown).toContain("MemAvailable");
  });

  it("never exports a concrete percentile for a bucket marked as insufficient", () => {
    const csv = buildCsvReport([], [], [], {}, {}, {}, [
      { at: "2026-08-04T00:00:00Z", samples: 3, success: 3, fail: 0, tps: 1, avgMs: 5, p95: 123, p99: 123, latencyPercentilesHidden: true }
    ]);
    const line = csv.split("\n").find((row) => row.includes("2026-08-04T00:00:00Z")) || "";
    expect(line).toContain("insufficient_samples");
    // The percentile cells must be empty rather than carrying the hidden value.
    expect(line).not.toContain("123");
  });

  it("still exports percentiles for buckets with enough samples", () => {
    const csv = buildCsvReport([], [], [], {}, {}, {}, [
      { at: "2026-08-04T00:00:00Z", samples: 900, success: 900, fail: 0, tps: 100, avgMs: 5, p95: 123, p99: 200 }
    ]);
    const line = csv.split("\n").find((row) => row.includes("2026-08-04T00:00:00Z")) || "";
    expect(line).toContain("123");
    expect(line).toContain("200");
  });
});

describe("AI 智能评估 report export", () => {
  const meta = {
    scope: "specialty",
    domain: "control",
    domainLabel: "控制层",
    aiAnalysis: {
      analyzed_at: "2026-09-28T12:00:00Z",
      model: "qwen-max",
      report: {
        summary: "CPU 尖峰与业务超时日志时间吻合。",
        confidence: "high",
        data_quality: "partial",
        findings: [
          { title: "CPU 尖峰", severity: "warning", detail: "峰值 96.4%", evidence_refs: ["data.monitoring"] },
          { title: "超时日志", severity: "critical", detail: "dial timeout", evidence_refs: ["data.logs"] }
        ],
        limitations: ["监控覆盖 1/2"],
        recommendations: ["排查 svc-a"]
      }
    }
  } as any;

  it("renders the AI section with the acceptance disclaimer in every format", () => {
    const markdown = buildMarkdownReport([], [], meta);
    expect(markdown).toContain("## AI 智能评估结论");
    expect(markdown).toContain("容量验收判定以规则引擎");
    expect(markdown).toContain("### 整体结论");
    expect(markdown).toContain("### 诊断发现（2）");

    const html = buildHtmlReport([], [], meta);
    expect(html).toContain("AI 智能评估结论");
    expect(html).toContain("容量验收判定以规则引擎");

    const json = buildJsonReport([], [], meta);
    expect(json).toContain('"aiAnalysis"');
    expect(json).toContain("CPU 尖峰与业务超时日志时间吻合。");

    const csv = buildCsvReport([], [], [], meta);
    expect(csv).toContain("ai_analysis,key,value");
    expect(csv).toContain("finding_1");
  });

  it("omits the AI section entirely when no analysis was stored", () => {
    expect(buildMarkdownReport([], [], {} as any)).not.toContain("AI 智能评估结论");
    expect(buildHtmlReport([], [], {} as any)).not.toContain("AI 智能评估结论");
    expect(buildJsonReport([], [], {} as any)).not.toContain('"aiAnalysis":{');
    expect(buildCsvReport([], [], [], {} as any)).not.toContain("ai_analysis,key,value");
  });
});
