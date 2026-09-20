import { Alert, Card, Space, Table, Tag, Typography } from "antd";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";
import { SectionTitle } from "./AppShellPrimitives";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

export function BusinessResultView(props: ResultViewProps) {
  const {
    businessSummaryRaw,
    businessOverviewData,
    businessInterfaceRows,
    businessTimingText,
    businessPhase,
    normalizedBusinessNodes,
    businessPhaseRows,
    businessResultSuggestions,
    businessErrorRankingRows,
    businessAgentSummaryRows,
    businessScenarioRows,
    businessTrendPoints,
    businessTrendDisplayRows,
    businessFailureDetails,
    fixedNumber,
    businessLatencyTrendChartOption,
    businessTrafficTrendChartOption,
    businessThroughputChartOption
  } = props;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Card
        size="small"
        title={<SectionTitle title="业务层总览" help="这里展示授权应用访问链路的端到端容量，不单独等同于 SDP 产品总容量。若要证明网关自身容量，需要结合网关 CPU、内存、连接数、加解密吞吐和转发吞吐一起解释。" />}
      >
        <Space wrap size={24}>
          <Text>请求数: <Text strong>{businessOverviewData.total || "-"}</Text></Text>
          <Text>成功: <Text strong>{businessOverviewData.success || "-"}</Text></Text>
          <Text>失败: <Text strong type={businessOverviewData.fail > 0 ? "danger" : undefined}>{businessOverviewData.fail || "-"}</Text></Text>
          <Text>成功率: <Text strong>{fixedNumber(businessOverviewData.successRate * 100, 2)}</Text>%</Text>
          <Text>业务RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
          <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps)}</Text> Mbps</Text>
          <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps)}</Text> Mbps</Text>
          <Text>WG TX/RX: <Text strong>{fixedNumber(businessOverviewData.wgTxMbps)} / {fixedNumber(businessOverviewData.wgRxMbps)}</Text> Mbps</Text>
          <Text>计时: <Text strong>{businessTimingText}</Text></Text>
          <Text>状态: <Tag color={businessPhase === "failed" ? "red" : businessPhase === "running" ? "blue" : "green"}>{businessPhase}</Tag></Text>
        </Space>
        {businessOverviewData.wgError ? <Alert style={{ marginTop: 12 }} type="warning" showIcon message={`WireGuard 网卡统计不可用: ${businessOverviewData.wgError}`} /> : null}
      </Card>

      {normalizedBusinessNodes.length ? (
        <Card size="small" title="统一结果树">
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={normalizedBusinessNodes}
            columns={[
              { title: "层级", dataIndex: "level", width: 100 },
              { title: "对象", dataIndex: "name", width: 220 },
              { title: "样本", dataIndex: "samples", width: 90 },
              { title: "成功率", width: 110, render: (_: unknown, row: any) => `${fixedNumber(Number(row.successRate || 0) * 100, 2)}%` },
              { title: "RPS", width: 100, render: (_: unknown, row: any) => fixedNumber(row.actualTps) },
              { title: "平均(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.avgMs) },
              { title: "P95(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p95Ms) },
              { title: "P99(ms)", width: 110, render: (_: unknown, row: any) => fixedNumber(row.latency?.success?.p99Ms) },
              { title: "口径", width: 160, render: (_: unknown, row: any) => row.warnings?.length ? "旧摘要口径" : "成功样本" }
            ]}
            scroll={{ x: 1100 }}
          />
        </Card>
      ) : null}

      <Card size="small" title="业务链路容量指标">
        <Space wrap size={24}>
          <Text>最大虚拟用户数: <Text strong>{businessOverviewData.capacity.max_virtual_users ?? "-"}</Text></Text>
          <Text>最大业务并发用户数: <Text strong>{businessOverviewData.capacity.max_business_users ?? "-"}</Text></Text>
          <Text>最大业务 TCP/TLS 连接数: <Text strong>{businessOverviewData.capacity.max_business_tcp_tls_connections ?? "-"}</Text> 个</Text>
          <Text>新建业务连接数: <Text strong>{businessOverviewData.capacity.new_business_connections ?? "-"}</Text> 个</Text>
          <Text>每秒新建业务连接数: <Text strong>{fixedNumber(businessOverviewData.capacity.new_business_connections_per_sec)}</Text> 个/s</Text>
        </Space>
      </Card>

      {businessPhaseRows.length ? (
        <Card
          size="small"
          title={<SectionTitle title="业务阶段明细" help="预热、稳态、冷却等阶段是串行执行的，这里单独展示每个阶段的请求量、RPS 和吞吐；业务层总览会按总请求数 / 总阶段时长重新计算整体 RPS。" />}
        >
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={businessPhaseRows}
            columns={[
              { title: "阶段", dataIndex: "name", width: 140 },
              { title: "时长(s)", dataIndex: "elapsedSec", width: 100, render: (v: number) => fixedNumber(v, 1) },
              { title: "请求数", dataIndex: "total", width: 100 },
              { title: "成功", dataIndex: "success", width: 90 },
              { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
              { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
              { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
              { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
              { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
            ]}
            scroll={{ x: 980 }}
          />
        </Card>
      ) : null}

      {businessOverviewData.total ? (
        <Card size="small" title="业务异常判断与错误排行榜">
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            {businessResultSuggestions.map((item: string, index: number) => (
              <Alert key={index} type={item.includes("暂未发现") ? "success" : "warning"} showIcon message={item} />
            ))}
            {businessErrorRankingRows.length ? (
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={businessErrorRankingRows}
                columns={[
                  { title: "维度", dataIndex: "kind", width: 120 },
                  { title: "内容", dataIndex: "name" },
                  { title: "次数", dataIndex: "count", width: 100 }
                ]}
              />
            ) : (
              <Text type="secondary">暂无业务错误聚合数据。</Text>
            )}
          </Space>
        </Card>
      ) : null}

      <Card size="small" title="Agent 维度统计">
        <Table
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={businessAgentSummaryRows}
          locale={{ emptyText: "暂无 Agent 维度数据，远程或本地业务层执行后显示。" }}
          columns={[
            { title: "Agent", dataIndex: "agent", width: 180 },
            { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <Tag color={v === "done" ? "green" : v === "failed" ? "red" : "blue"}>{v}</Tag> },
            { title: "并发", dataIndex: "concurrency", width: 90 },
            { title: "请求数", dataIndex: "total", width: 100 },
            { title: "成功", dataIndex: "success", width: 90 },
            { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
            { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(v * 100, 2)}%` },
            { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
            { title: "平均(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
            { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
            { title: "连接峰值(个)", dataIndex: "maxConnections", width: 120 },
            { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
            { title: "错误", dataIndex: "error", render: (v: string) => v || "-" }
          ]}
          scroll={{ x: 1300 }}
        />
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
        <Card size="small" title="业务响应时间趋势">
          {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessLatencyTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后按日志拉取频率生成。" />}
        </Card>
        <Card size="small" title="业务吞吐与连接趋势">
          {businessTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={businessTrafficTrendChartOption(businessTrendPoints)} /> : <Alert type="info" showIcon message="暂无业务层趋势数据，启动业务层访问测试后显示 RPS、上传/下载 Mbps 和连接数。" />}
        </Card>
      </div>

      <Card size="small" title="业务场景吞吐对比">
        {businessScenarioRows.length ? <ReactECharts style={{ height: 320 }} option={businessThroughputChartOption(businessSummaryRaw)} /> : <Alert type="info" showIcon message="暂无业务层结果，启动业务层访问测试后显示。" />}
      </Card>

      <Card size="small" title="业务场景统计">
        <Table
          rowKey="key"
          size="small"
          pagination={{ pageSize: 10 }}
          dataSource={businessScenarioRows}
          columns={[
            { title: "场景", dataIndex: "name" },
            { title: "请求数", dataIndex: "count", width: 100 },
            { title: "成功", dataIndex: "success", width: 100 },
            { title: "失败", dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
            { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
            { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
            { title: "P95(ms)", dataIndex: "p95Ms", width: 110 },
            { title: "P99(ms)", dataIndex: "p99Ms", width: 110 },
            { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
            { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
          ]}
          scroll={{ x: 1100 }}
        />
      </Card>

      <Card size="small" title="业务接口明细">
        <Table
          rowKey="key"
          size="small"
          pagination={{ pageSize: 10 }}
          dataSource={businessInterfaceRows}
          columns={[
            { title: "接口", dataIndex: "name" },
            { title: "请求数", dataIndex: "count", width: 100 },
            { title: "成功", dataIndex: "success", width: 100 },
            { title: "失败", dataIndex: "fail", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
            { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => fixedNumber(v) },
            { title: "P50(ms)", dataIndex: "p50Ms", width: 110 },
            { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
            { title: "P95(ms)", dataIndex: "p95Ms", width: 110 },
            { title: "P99(ms)", dataIndex: "p99Ms", width: 110 },
            { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
            { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) }
          ]}
          scroll={{ x: 1200 }}
        />
      </Card>

      {businessTrendPoints.length ? (
        <Card size="small" title="业务趋势采样明细">
          {businessTrendPoints.length > businessTrendDisplayRows.length ? (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间业务压测已压缩展示，仅显示最近 ${businessTrendDisplayRows.length} 个趋势点；完整趋势保留在历史任务与导出数据中。`} />
          ) : null}
          <Table
            rowKey="at"
            size="small"
            pagination={{ pageSize: 10 }}
            dataSource={businessTrendDisplayRows}
            columns={[
              { title: "时间", dataIndex: "at", width: 190, render: (value: string) => new Date(value).toLocaleString() },
              { title: "请求数", dataIndex: "total", width: 100 },
              { title: "成功", dataIndex: "success", width: 90 },
              { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
              { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) },
              { title: "平均(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
              { title: "P95(ms)", dataIndex: "p95Ms", width: 100 },
              { title: "P99(ms)", dataIndex: "p99Ms", width: 100 },
              { title: "上传Mbps", dataIndex: "uploadMbps", width: 120, render: (v: number) => fixedNumber(v) },
              { title: "下载Mbps", dataIndex: "downloadMbps", width: 120, render: (v: number) => fixedNumber(v) },
              { title: "连接峰值(个)", dataIndex: "maxConnections", width: 120 },
              { title: "新建连接/s", dataIndex: "newConnectionsPerSec", width: 120, render: (v: number) => fixedNumber(v) }
            ]}
            scroll={{ x: 1300 }}
          />
        </Card>
      ) : null}

      {businessFailureDetails.length ? (
        <Card size="small" title="业务失败样本">
          <Table
            rowKey="key"
            size="small"
            pagination={{ pageSize: 5 }}
            dataSource={businessFailureDetails}
            expandable={{
              expandedRowRender: (row: any) => (
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Text strong>请求报文</Text>
                  <Input.TextArea rows={5} value={row.request || "无"} readOnly />
                  <Text strong>响应报文</Text>
                  <Input.TextArea rows={5} value={row.response || "无"} readOnly />
                  {row.missingVars.length ? <Alert type="warning" showIcon message={`缺失变量: ${row.missingVars.join(", ")}`} /> : null}
                </Space>
              )
            }}
            columns={[
              { title: "时间", dataIndex: "at", width: 180, render: (v: string) => v ? new Date(v).toLocaleString() : "-" },
              { title: "用户", dataIndex: "user", width: 120 },
              { title: "场景", dataIndex: "scenario", width: 160 },
              { title: "接口", dataIndex: "interface", width: 160 },
              { title: "HTTP", dataIndex: "statusCode", width: 90 },
              { title: "错误类型", dataIndex: "errorType", width: 180 },
              { title: "错误信息", dataIndex: "errorMsg" }
            ]}
          />
        </Card>
      ) : null}
    </Space>
  );
}
