import { describe, expect, it } from "vitest";
import { averageMetricValue, buildMetricTrendOption } from "./ResourceCorrelationPanel";
import { buildCsvReport, buildHtmlReport } from "./reportExport";

describe("resource monitoring report data", () => {
  it("calculates the test-window average from valid resource samples", () => {
    expect(averageMetricValue([
      { at: "2026-01-01T00:00:00Z", value: 20 },
      { at: "2026-01-01T00:00:10Z", value: null },
      { at: "2026-01-01T00:00:20Z", value: 40 }
    ])).toBe(30);
    expect(averageMetricValue([{ at: "2026-01-01T00:00:00Z", value: null }])).toBeNull();
  });

  it("keeps percent and bytes on separate axes and formats tooltips correctly", () => {
    const option = buildMetricTrendOption([
      { name: "内存使用率", unit: "percent", color: "#1", points: [{ at: "2026-01-01T00:00:00Z", value: 50 }], yAxisIndex: 0 },
      { name: "MemAvailable", unit: "bytes", color: "#2", points: [{ at: "2026-01-01T00:00:00Z", value: 154517504 }], yAxisIndex: 1 }
    ], "raw", [{ unit: "percent", position: "left" }, { unit: "bytes", position: "right" }]);
    expect(option.yAxis).toHaveLength(2);
    expect(option.series.map((line) => line.yAxisIndex)).toEqual([0, 1]);
    const tooltipHtml = (option.tooltip as any).formatter([
      { seriesIndex: 0, seriesName: "内存使用率", value: ["2026-01-01T00:00:00Z", 84.9] },
      { seriesIndex: 1, seriesName: "MemAvailable", value: ["2026-01-01T00:00:00Z", 154517504] }
    ]);
    expect(tooltipHtml).toContain("84.9%");
    expect(tooltipHtml).toContain("147 MiB");
    expect(tooltipHtml).not.toContain("154517504.0%");
  });

  it("renders monitoring trend charts from samples and keeps downloadable raw samples", () => {
    const html = buildHtmlReport([], [], {
      jobId: "task-1",
      monitoringScreenshots: [{ testRunId: "task-1", nodeId: "node-1", title: "CPU 使用率", dataUrl: "data:image/png;base64,aGVsbG8=" }],
      monitoring: {
        source: "prometheus",
        state: "completed",
        coverage: { expected: 1, reporting: 1 },
        series: [{ metric: "cpu_usage_pct", points: [
          { at: "2026-01-01T00:00:00Z", value: 76 },
          { at: "2026-01-01T00:00:10Z", value: 82 }
        ] }]
      }
    });
    expect(html).toContain("资源监控趋势");
    expect(html).toContain("<svg");
    expect(html).toContain("核心指标概览");
    expect(html).not.toContain("data:image/png;base64,aGVsbG8=");
    expect(html).toContain("资源监控证据");
    expect(html).toContain("采样点");
    expect(html).toContain("最新");
    expect(html).toContain("平均");
    expect(html).not.toContain("资源原始采样");
    const jsonDownload = /download="monitoring.json" href="data:application\/json;charset=utf-8,([^"]+)"/.exec(html);
    expect(JSON.parse(decodeURIComponent(jsonDownload![1])).series[0].points).toHaveLength(2);
    expect(html).toContain('download="monitoring.csv"');
  });

  it("falls back to node-grouped screenshots when no monitoring series are available", () => {
    const html = buildHtmlReport([], [], {
      jobId: "task-1",
      monitoringScreenshots: [
        { testRunId: "task-1", nodeId: "node-1", title: "CPU 使用率", dataUrl: "data:image/png;base64,aGVsbG8=" },
        { testRunId: "task-1", nodeId: "node-2", title: "系统负载", dataUrl: "data:image/png;base64,d29ybGQ=" }
      ]
    });
    expect(html).toContain("资源监控截图（兼容回退）");
    expect(html).toContain("节点：node-1");
    expect(html).toContain("节点：node-2");
    expect(html).toContain('class="chart-grid"');
    expect(html).toContain("data:image/png;base64,aGVsbG8=");
  });

  it("keeps raw monitoring samples in CSV instead of the report body", () => {
    const csv = buildCsvReport([], [], [], {
      monitoring: {
        series: [{ metric: "cpu_usage_pct", points: [
          { at: "2026-01-01T00:00:00Z", value: 76 },
          { at: "2026-01-01T00:00:10Z", value: 82 }
        ] }]
      }
    });
    expect(csv).toContain("monitoring_sample_at,node,metric,value,unit");
    expect(csv).toContain("2026-01-01T00:00:10Z");
  });

  it("keeps every collected metric instead of limiting evidence to six key series", () => {
    const metrics = [
      "cpu_usage_pct",
      "cpu_user_pct",
      "load_1",
      "memory_used_pct",
      "disk_io_util_pct",
      "network_tx_bps",
      "network_rx_bps"
    ];
    const html = buildHtmlReport([], [], {
      monitoring: {
        series: metrics.map((metric) => ({ metric, points: [{ at: "2026-01-01T00:00:00Z", value: 1 }] }))
      }
    });
    expect(html).toContain("<svg");
    for (const metric of metrics) expect(html).toContain(`<td>${metric}</td>`);
  });

  it("separates multi-node evidence into comparison and node sections", () => {
    const html = buildHtmlReport([], [], {
      monitoring: {
        coverage: { expected: 2, reporting: 2 },
        nodes: [
          { node_id: "node-1", display_name: "10.144.243.101" },
          { node_id: "node-2", display_name: "10.144.243.102" }
        ],
        series: [
          { node_id: "node-1", metric: "cpu_usage_pct", unit: "percent", points: [{ at: "2026-01-01T00:00:00Z", value: 40 }, { at: "2026-01-01T00:00:05Z", value: 80 }] },
          { node_id: "node-2", metric: "cpu_usage_pct", unit: "percent", points: [{ at: "2026-01-01T00:00:00Z", value: 20 }, { at: "2026-01-01T00:00:05Z", value: 30 }] }
        ]
      }
    });
    expect(html).toContain("跨节点核心指标对比");
    expect(html).toContain("各节点指标明细");
    expect(html).toContain("节点：10.144.243.101（node-1）");
    expect(html).toContain("节点：10.144.243.102（node-2）");
    expect(html.match(/monitoring-node-section/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("峰值 80.00%");
  });

  it("summarizes configuration metadata instead of dumping nested JSON", () => {
    const html = buildHtmlReport([], [], {
      environment: {
        name: "默认测试环境",
        controllerHost: "192.168.91.243",
        controllerPort: 60001,
        businessBaseUrl: "https://10.0.0.10",
        variables: { password: "secret" }
      },
      readiness: [
        { level: "ok", item: "控制器地址" },
        { level: "warn", item: "业务地址" }
      ],
      wireguardClientSim: {
        enabled: true,
        executionClientCount: 64,
        clientBusiness: { concurrency: 32 }
      }
    });
    expect(html).toContain("控制器 192.168.91.243");
    expect(html).toContain("检查 2 项 · 正常 1 · 告警 1 · 阻断 0");
    expect(html).not.toContain("variables");
    expect(html).not.toContain("password");
  });

  it("previews long client detail tables in HTML", () => {
    const clients = Array.from({ length: 25 }, (_, index) => ({
      agent: "agent-1",
      index: index + 1,
      namespace: `ns-${index + 1}`,
      interface: `wg-${index + 1}`,
      username: `user-${index + 1}`,
      ready: true,
      namespaceExists: true,
      interfaceExists: true,
      addressConfigured: true,
      routesConfigured: 1,
      peerConfigured: true
    }));
    const html = buildHtmlReport([], [], {
      scope: "specialty",
      domain: "wireguard",
      domainLabel: "客户端"
    }, [], {}, { clients });
    expect(html).toContain("正文展示前 24 条，共 25 条");
    expect(html).toContain("user-24");
    expect(html).not.toContain("user-25");
  });

  it("does not put request and response bodies into the HTML failure table", () => {
    const html = buildHtmlReport([], [], {
      scope: "specialty",
      domain: "business",
      domainLabel: "业务访问"
    }, [], {
      failures: [{
        user: "user-1",
        scenario: "业务场景",
        interface: "接口203",
        statusCode: 500,
        errorType: "http",
        errorMsg: "服务器错误",
        request: "SECRET_REQUEST_BODY",
        response: "SECRET_RESPONSE_BODY"
      }]
    });
    expect(html).toContain("业务层失败样本");
    expect(html).toContain("服务器错误");
    expect(html).not.toContain("SECRET_REQUEST_BODY");
    expect(html).not.toContain("SECRET_RESPONSE_BODY");
  });
});
