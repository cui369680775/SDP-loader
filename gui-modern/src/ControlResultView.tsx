import { Alert, Card, Input, Space, Table, Typography } from "antd";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";
import type { TrendPoint } from "./runHistory";
import { ResizableHeaderCell } from "./AppShellPrimitives";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

export function ControlResultView(props: ResultViewProps) {
  const {
    overallRow,
    resultSource,
    remoteJobId,
    summaryRaw,
    controlTrendPoints,
    controlStageRows,
    layeredRows,
    resizableLayeredResultColumns,
    controlFailureTotal,
    controlFailureSamples,
    failureDetails,
    trendOverview,
    trendDisplayRows,
    fixedNumber,
    latencyPercentileText,
    controlLatencyChartOption,
    controlThroughputChartOption
  } = props;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Card size="small" title="控制层总览">
        <Space wrap size={24}>
          <Text>样本数: <Text strong>{overallRow?.samples ?? "-"}</Text></Text>
          <Text>成功: <Text strong>{overallRow?.success ?? "-"}</Text></Text>
          <Text>失败: <Text strong type={(overallRow?.fail || 0) > 0 ? "danger" : undefined}>{overallRow?.fail ?? "-"}</Text></Text>
          <Text>TPS(RPS): <Text strong>{overallRow?.tps ?? "-"}</Text></Text>
          <Text>平均(ms): <Text strong>{overallRow?.avgMs ?? "-"}</Text></Text>
          <Text>P95(ms): <Text strong>{latencyPercentileText(overallRow, overallRow?.p95)}</Text></Text>
          <Text>P99(ms): <Text strong>{latencyPercentileText(overallRow, overallRow?.p99)}</Text></Text>
          <Text type="secondary">来源: {resultSource || (remoteJobId ? `执行任务 ${remoteJobId}` : "导入/暂无")}</Text>
        </Space>
        {(overallRow?.fail || 0) > 0 ? (
          <Alert style={{ marginTop: 12 }} type="warning" showIcon message="当前结果包含失败请求。P95/P99 按成功样本口径展示；全计时口径和失败原因请查看明细。" />
        ) : null}
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
        <Card size="small" title="吞吐量与响应时间趋势">
          {controlTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlLatencyChartOption(controlTrendPoints)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
        </Card>
        <Card size="small" title="吞吐量与并发量趋势">
          {controlTrendPoints.length ? <ReactECharts style={{ height: 300 }} option={controlThroughputChartOption(controlTrendPoints)} /> : <Alert type="info" showIcon message="暂无趋势数据，运行压测或导入 summary 后显示。" />}
        </Card>
      </div>

      {controlStageRows.length ? (
        <Card size="small" title="阶段统计">
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={controlStageRows}
            scroll={{ x: 1050 }}
            columns={[
              { title: "阶段", dataIndex: "name", width: 180 },
              { title: "并发", dataIndex: "concurrency", width: 90 },
              { title: "时长(s)", dataIndex: "durationSec", width: 100 },
              { title: "样本数", dataIndex: "samples", width: 100 },
              { title: "成功", dataIndex: "success", width: 100 },
              { title: "失败", dataIndex: "fail", width: 100, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> },
              { title: "TPS(RPS)", dataIndex: "rps", width: 110, render: (value: number) => fixedNumber(value) },
              { title: "平均(ms)", dataIndex: "avgMs", width: 110 },
              { title: "P95(ms)", dataIndex: "p95", width: 110 },
              { title: "P99(ms)", dataIndex: "p99", width: 110 }
            ]}
          />
        </Card>
      ) : null}

      <Card size="small" title="场景 / 接口统计">
        <Table rowKey="key" defaultExpandAllRows pagination={false} dataSource={layeredRows} columns={resizableLayeredResultColumns} components={{ header: { cell: ResizableHeaderCell } }} scroll={{ x: 1100 }} />
      </Card>

      {controlFailureTotal > 0 || controlFailureSamples.length ? (
        <Card
          size="small"
          title="控制层失败统计与样本"
          extra={<Text type="secondary">全量失败 {controlFailureTotal} · 不同错误 {controlFailureSamples.length} / 采样 {Number(summaryRaw?.failure_samples?.length || 0)}</Text>}
        >
          {failureDetails.length ? (
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={failureDetails}
              style={{ marginBottom: 12 }}
              columns={[
                { title: "接口", dataIndex: "label", width: 220 },
                { title: "错误类型", dataIndex: "errorType", width: 180 },
                { title: "错误信息（代表）", dataIndex: "errorMsg" },
                { title: "失败次数", dataIndex: "count", width: 100, render: (value: number) => <Text type="danger">{value}</Text> }
              ]}
            />
          ) : null}
          {controlFailureSamples.length ? (
            <>
              <Text type="secondary">失败请求样本（相同 HTTP 状态、错误类型和错误信息已去重；仅展示采样记录，不代表失败总数）</Text>
              <Table
                rowKey="key"
                size="small"
                pagination={{ pageSize: 5 }}
                dataSource={controlFailureSamples}
                expandable={{
                  expandedRowRender: (row: (typeof controlFailureSamples)[number]) => (
                    <Space direction="vertical" style={{ width: "100%" }}>
                      <Text strong>请求报文</Text>
                      <Input.TextArea rows={5} value={row.request || "无"} readOnly />
                      <Text strong>响应报文</Text>
                      <Input.TextArea rows={5} value={row.response || "无响应体"} readOnly />
                    </Space>
                  )
                }}
                columns={[
                  { title: "时间", dataIndex: "at", width: 180, render: (v: string) => v ? new Date(v).toLocaleString() : "-" },
                  { title: "用户", dataIndex: "user", width: 130 },
                  { title: "接口", dataIndex: "step", width: 150 },
                  { title: "HTTP", dataIndex: "statusCode", width: 90 },
                  { title: "错误类型", dataIndex: "errorType", width: 180 },
                  { title: "样本命中", dataIndex: "sampleCount", width: 100 },
                  { title: "错误信息", dataIndex: "errorMsg" }
                ]}
              />
            </>
          ) : null}
        </Card>
      ) : null}

      {controlTrendPoints.length ? (
        <Card size="small" title="趋势采样明细">
          {trendOverview ? (
            <Space wrap size={24} style={{ marginBottom: 12 }}>
              <Text>采样点: <Text strong>{trendOverview.count}</Text></Text>
              <Text>时间范围: <Text strong>{new Date(trendOverview.first.at).toLocaleTimeString()} - {new Date(trendOverview.last.at).toLocaleTimeString()}</Text></Text>
              <Text>当前TPS: <Text strong>{trendOverview.last.tps}</Text></Text>
              <Text>峰值TPS: <Text strong>{trendOverview.maxTps}</Text></Text>
              <Text>当前平均: <Text strong>{trendOverview.last.avgMs}</Text></Text>
              <Text>峰值P95: <Text strong>{trendOverview.maxP95}</Text></Text>
            </Space>
          ) : null}
          {controlTrendPoints.length > trendDisplayRows.length ? (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间压测已压缩展示，仅显示最近 ${trendDisplayRows.length} 个趋势点；完整趋势仍保留在历史任务/导出数据中。`} />
          ) : null}
          <Table
            rowKey="at"
            size="small"
            pagination={{ pageSize: 10 }}
            dataSource={trendDisplayRows}
            columns={[
              { title: "时间", dataIndex: "at", width: 190, render: (value: string) => new Date(value).toLocaleString() },
              { title: "样本数", dataIndex: "samples", width: 100 },
              { title: "成功", dataIndex: "success", width: 100 },
              { title: "失败", dataIndex: "fail", width: 100 },
              { title: "TPS", dataIndex: "tps", width: 100 },
              { title: "平均(ms)", dataIndex: "avgMs", width: 100 },
              { title: "P95", dataIndex: "p95", width: 120, render: (value: number, row: TrendPoint) => latencyPercentileText(row, value) },
              { title: "P99", dataIndex: "p99", width: 120, render: (value: number, row: TrendPoint) => latencyPercentileText(row, value) }
            ]}
          />
        </Card>
      ) : null}
    </Space>
  );
}
