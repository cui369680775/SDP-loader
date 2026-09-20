import { Alert, Button, Card, Input, Space, Table, Tag, Typography } from "antd";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";
import type { ResultViewProps } from "./resultViewTypes";

type TunnelSampleRow = any;
const { Text } = Typography;

export function TunnelResultView(props: ResultViewProps) {
  const {
    tunnelOverview,
    tunnelTimingText,
    tunnelPhase,
    tunnelDisplayRows,
    tunnelResultSuggestions,
    tunnelAnomalyRows,
    tunnelChartRows,
    tunnelTableRows,
    tunnelClientLogJobs,
    copyTunnelClientLog,
    fixedNumber,
    tunnelThroughputChartOption,
    tunnelLossChartOption
  } = props;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Card size="small" title="隧道链路总览">
        <Space wrap size={24}>
          <Text>平均发送: <Text strong>{tunnelOverview?.sent === undefined ? "-" : fixedNumber(tunnelOverview.sent)}</Text> Mbps</Text>
          <Text>平均接收: <Text strong>{tunnelOverview?.received === undefined ? "-" : fixedNumber(tunnelOverview.received)}</Text> Mbps</Text>
          <Text>丢包率: <Text strong type={(tunnelOverview?.loss || 0) > 0 ? "warning" : undefined}>{tunnelOverview?.loss === undefined ? "-" : fixedNumber(tunnelOverview.loss, 3)}</Text>%</Text>
          <Text>Jitter: <Text strong>{tunnelOverview?.jitter === undefined ? "-" : fixedNumber(tunnelOverview.jitter, 3)}</Text> ms</Text>
          <Text>采样行数: <Text strong>{tunnelOverview?.count ?? 0}</Text></Text>
          <Text>计时: <Text strong>{tunnelTimingText}</Text></Text>
          <Text>状态: <Tag color={tunnelPhase === "failed" ? "red" : tunnelPhase === "running" ? "blue" : "green"}>{tunnelPhase}</Tag></Text>
        </Space>
      </Card>

      {tunnelDisplayRows.length ? (
        <Card size="small" title="隧道异常判断与排行">
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            {tunnelResultSuggestions.map((item: string, index: number) => (
              <Alert key={index} type={item.includes("暂未发现") ? "success" : "warning"} showIcon message={item} />
            ))}
            {tunnelAnomalyRows.length ? (
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={tunnelAnomalyRows}
                columns={[
                  { title: "维度", dataIndex: "kind", width: 130 },
                  { title: "内容", dataIndex: "name" },
                  { title: "数值", dataIndex: "value", width: 120, render: (value: number) => fixedNumber(value, 3) }
                ]}
              />
            ) : (
              <Text type="secondary">暂无隧道异常聚合数据。</Text>
            )}
          </Space>
        </Card>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(420px, 1fr))", gap: 12 }}>
        <Card size="small" title="隧道吞吐趋势">
          {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelThroughputChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="暂无隧道采样数据，启动隧道链路测试后显示。" />}
        </Card>
        <Card size="small" title="丢包率 / Jitter 趋势">
          {tunnelChartRows.length ? <ReactECharts style={{ height: 300 }} option={tunnelLossChartOption(tunnelChartRows)} /> : <Alert type="info" showIcon message="UDP 测试会显示丢包率和 Jitter；TCP 测试该图可为空。" />}
        </Card>
      </div>

      <Card size="small" title="隧道采样明细">
        {tunnelDisplayRows.length > tunnelTableRows.length ? (
          <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`长时间隧道测试已压缩展示，仅显示最近 ${tunnelTableRows.length} 个采样点；完整数据保留在任务结果和导出数据中。`} />
        ) : null}
        <Table<TunnelSampleRow>
          rowKey="key"
          size="small"
          pagination={{ pageSize: 12, showSizeChanger: true }}
          dataSource={tunnelTableRows}
          columns={[
            { title: "时间", dataIndex: "sampledAt", width: 180, render: (value: string, row) => row.final ? "最终汇总" : new Date(value).toLocaleString() },
            { title: "Agent", dataIndex: "agent", width: 150 },
            { title: "协议", dataIndex: "protocol", width: 90, render: (value: string) => value.toUpperCase() },
            { title: "Server", dataIndex: "server", width: 170 },
            { title: "发送 Mbps", dataIndex: "sentMbps", width: 120, render: (value: number) => fixedNumber(value, 3) },
            { title: "接收 Mbps", dataIndex: "receivedMbps", width: 120, render: (value: number) => fixedNumber(value, 3) },
            { title: "Retransmits", dataIndex: "retransmits", width: 120, render: (value?: number) => value ?? "-" },
            { title: "Jitter(ms)", dataIndex: "jitterMs", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
            { title: "丢包率(%)", dataIndex: "lossPercent", width: 110, render: (value?: number) => value === undefined ? "-" : fixedNumber(value, 3) },
            { title: "Lost/Total", width: 130, render: (_: unknown, row) => row.lostPackets === undefined ? "-" : `${row.lostPackets}/${row.packets ?? "-"}` },
            { title: "状态", dataIndex: "error", width: 130, render: (value?: string, row?: TunnelSampleRow) => value ? <Text type="danger">{value}</Text> : <Tag color={row?.final ? "green" : "blue"}>{row?.final ? "done" : row?.status || "running"}</Tag> }
          ]}
          scroll={{ x: 1300 }}
        />
      </Card>

      <Card size="small" title="iperf3 Client 原始日志">
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Alert type="info" showIcon message="实时趋势仍按日志拉取频率刷新；任务结束后这里展示 Agent 返回的完整 iperf3 client JSON stream，用于和客户端秒级日志对账。" />
          {tunnelClientLogJobs.length ? tunnelClientLogJobs.map((job: any) => (
            <Card key={job.jobId || job.label} size="small" title={`${job.label} ${job.jobId || ""}`}>
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <Space wrap>
                  <Tag color={job.iperf3ClientLogTruncated ? "orange" : "green"}>{job.iperf3ClientLogTruncated ? "已截断" : "完整日志"}</Tag>
                  <Text type="secondary">Agent路径: {job.iperf3ClientLogPath || "-"}</Text>
                  <Button size="small" onClick={() => copyTunnelClientLog(job.iperf3ClientLog || "")}>复制日志</Button>
                </Space>
                {job.iperf3ClientLogTruncated ? (
                  <Alert type="warning" showIcon message="本次 iperf3 client 日志超过 Agent 单次响应上限，页面展示最近一段完整 JSON 行；需要全量文件时请到 Agent 路径查看。" />
                ) : null}
                <Input.TextArea
                  rows={10}
                  readOnly
                  value={job.iperf3ClientLog || "终态响应暂未返回原始日志；如任务仍在运行，请等待完成后刷新。"}
                />
              </Space>
            </Card>
          )) : (
            <Text type="secondary">暂无终态 iperf3 client 原始日志。任务完成后 Agent 会返回 `iperf3.json` 内容。</Text>
          )}
        </Space>
      </Card>
    </Space>
  );
}
