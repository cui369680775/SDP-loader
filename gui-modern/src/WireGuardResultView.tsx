import { Alert, Card, Progress, Space, Table, Tag, Typography } from "antd";
import { SectionTitle } from "./AppShellPrimitives";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

function fixedNumber(value: unknown, digits = 2): string {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number.toFixed(digits) : "-";
}

function statusColor(status: string): string {
  if (status === "done") return "green";
  if (status === "failed") return "red";
  if (status === "running") return "blue";
  return "orange";
}

export function WireGuardResultView(props: ResultViewProps) {
  const {
    wireGuardClientHealthRows = [],
    wireGuardClientReadyCount = 0,
    wireGuardClientAgentCounts = "",
    wireGuardBusinessJobs = [],
    wireGuardBusinessActive = false,
    wireGuardBusinessPhase = "idle",
    wireGuardBusinessOverviewData = {},
    wireGuardBusinessTimingText = "未启动",
    wireGuardClientsJobs = [],
    businessLog = []
  } = props;
  const scheduledClients = wireGuardBusinessJobs.reduce((sum: number, job: any) => sum + Number(job.summary?.scheduled_clients ?? job.concurrency ?? 0), 0);
  const completedClients = wireGuardBusinessJobs.reduce((sum: number, job: any) => sum + Number(job.summary?.completed_clients ?? job.summary?.completed ?? 0), 0);
  const readyRate = wireGuardClientHealthRows.length ? wireGuardClientReadyCount / wireGuardClientHealthRows.length * 100 : 0;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Card size="small" title={<SectionTitle title="客户端业务验证总览" help="这里展示客户端池在 WireGuard namespace 内的健康状态、业务任务分片和请求结果；它与普通业务层结果分开统计。" />}>
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Space wrap size={24}>
            <Text>客户端 Ready: <Text strong>{wireGuardClientReadyCount}/{wireGuardClientHealthRows.length || "-"}</Text></Text>
            <Text>Agent 分片: <Text strong>{wireGuardClientAgentCounts || "-"}</Text></Text>
            <Text>业务请求: <Text strong>{wireGuardBusinessOverviewData.total || "-"}</Text></Text>
            <Text>业务成功率: <Text strong>{fixedNumber(Number(wireGuardBusinessOverviewData.successRate || 0) * 100)}%</Text></Text>
            <Text>RPS: <Text strong>{fixedNumber(wireGuardBusinessOverviewData.rps)}</Text></Text>
            <Text>计时: <Text strong>{wireGuardBusinessTimingText}</Text></Text>
            <Tag color={statusColor(wireGuardBusinessPhase)}>{wireGuardBusinessPhase}</Tag>
          </Space>
          <Progress percent={Math.round(Math.min(100, Math.max(0, readyRate)))} status={readyRate === 100 ? "success" : "active"} format={() => `Ready ${wireGuardClientReadyCount}/${wireGuardClientHealthRows.length || 0}`} />
          {wireGuardBusinessActive ? <Alert type="info" showIcon message="客户端池业务仍在执行，结果会随 Agent 状态轮询更新。" /> : null}
          {wireGuardBusinessOverviewData.wgError ? <Alert type="warning" showIcon message={`WireGuard 网卡统计不可用: ${wireGuardBusinessOverviewData.wgError}`} /> : null}
        </Space>
      </Card>

      <Card size="small" title="客户端池业务执行分片">
        <Table
          rowKey="jobId"
          size="small"
          pagination={false}
          dataSource={wireGuardBusinessJobs}
          locale={{ emptyText: "暂无客户端池业务任务；先在客户端专项的“池内业务”页执行探测或压测。" }}
          columns={[
            { title: "Agent", dataIndex: "label", width: 180 },
            { title: "任务ID", dataIndex: "jobId", width: 250 },
            { title: "状态", dataIndex: "status", width: 90, render: (value: string) => <Tag color={statusColor(value)}>{value || "-"}</Tag> },
            { title: "策略", dataIndex: "strategy", width: 150, render: (value: string) => value === "wireguard_namespace" ? "namespace 内业务" : value || "-" },
            { title: "场景", dataIndex: "scenarioNames", width: 220, render: (value?: string[]) => (value || []).join(" -> ") || "-" },
            { title: "并发/客户端", dataIndex: "concurrency", width: 110 },
            { title: "请求数", render: (_: unknown, row: any) => row.summary?.total_requests ?? row.summary?.total ?? "-", width: 100 },
            { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
          ]}
          scroll={{ x: 1200 }}
        />
        {wireGuardBusinessJobs.length ? <Text type="secondary">计划客户端 {scheduledClients || "-"}，完成客户端 {completedClients || "-"}。</Text> : null}
      </Card>

      <Card size="small" title="客户端健康验收">
        <Table
          rowKey="key"
          size="small"
          pagination={{ pageSize: 20, showSizeChanger: false }}
          dataSource={wireGuardClientHealthRows}
          locale={{ emptyText: wireGuardClientsJobs.length ? "客户端池尚未返回健康明细。" : "暂无客户端池任务结果。" }}
          columns={[
            { title: "Agent", dataIndex: "agent", width: 160 },
            { title: "Namespace", dataIndex: "namespace", width: 150 },
            { title: "WG接口", dataIndex: "interface", width: 120 },
            { title: "用户", dataIndex: "username", width: 140, render: (value: string) => value || "-" },
            { title: "地址", dataIndex: "address", width: 140, render: (value: string) => value || "-" },
            { title: "握手(s)", dataIndex: "latestHandshakeAgeSec", width: 100, render: (value: number) => value === undefined ? "-" : fixedNumber(value, 1) },
            { title: "RX/TX", width: 150, render: (_: unknown, row: any) => `${row.transferRxBytes ?? 0} / ${row.transferTxBytes ?? 0}` },
            { title: "状态", width: 90, render: (_: unknown, row: any) => <Tag color={row.ready ? "green" : "red"}>{row.ready ? "Ready" : "异常"}</Tag> },
            { title: "告警", dataIndex: "error", render: (value: string, row: any) => value || (row.warnings || []).join("；") || "-" }
          ]}
          scroll={{ x: 1250 }}
        />
      </Card>

      <Card size="small" title="客户端专项日志">
        <Typography.Paragraph type="secondary">池内业务日志用于核对探测/压测是否真实执行；任务完成时间和请求量以 Agent 返回结果为准。</Typography.Paragraph>
        <Typography.Paragraph ellipsis={{ rows: 12, expandable: true, symbol: "展开" }} copyable={{ text: businessLog.join("\n") }}>
          {businessLog.join("\n") || "暂无客户端业务日志"}
        </Typography.Paragraph>
      </Card>
    </Space>
  );
}
