import { Alert, Button, Card, Input, Select, Space, Table, Tag, Typography } from "antd";
import type { HistoryCompareRow } from "./historyCompare";
import type { RunHistoryRecord } from "./runHistory";

const { Text } = Typography;

function fixedNumber(value: unknown, digits = 2): string {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number.toFixed(digits) : "-";
}

function valueWithDelta(value: unknown, baseline?: unknown, unit = "", digits = 2): string {
  const current = Number(value || 0);
  const base = baseline === undefined || baseline === null ? undefined : Number(baseline || 0);
  if (!Number.isFinite(current)) return "-";
  if (base === undefined || !Number.isFinite(base)) return `${fixedNumber(current, digits)}${unit}`;
  const delta = current - base;
  const deltaText = delta > 0 ? `+${fixedNumber(delta, digits)}` : fixedNumber(delta, digits);
  return `${fixedNumber(current, digits)}${unit} (${deltaText}${unit})`;
}

export type HistoryOverview = {
  total: number;
  successRate: number;
  failed: number;
  running: number;
  remote: number;
  latestAt: string;
  latestName: string;
};

type HistoryViewProps = {
  historyOverview: HistoryOverview;
  historyBaselineRow?: HistoryCompareRow;
  historyCompareRows: HistoryCompareRow[];
  historyCompareSuggestions: string[];
  filteredHistory: RunHistoryRecord[];
  history: RunHistoryRecord[];
  historyCompareIds: string[];
  historyBaselineId: string;
  historySource: "manager" | "local";
  historyKeyword: string;
  historyStatusFilter: string;
  historyModeFilter: string;
  historyRangeFilter: string;
  onRefresh: () => void;
  onExportMarkdown: () => void;
  onExportCsv: () => void;
  onClearCompare: () => void;
  onClearBaseline: () => void;
  onKeywordChange: (value: string) => void;
  onStatusFilterChange: (value: string) => void;
  onModeFilterChange: (value: string) => void;
  onRangeFilterChange: (value: string) => void;
  onClearFilters: () => void;
  onCompareIdsChange: (ids: string[]) => void;
  onRestore: (record: RunHistoryRecord) => void;
  onSetBaseline: (record: RunHistoryRecord) => void;
  onRemove: (id: string) => void;
};

export function HistoryView({
  historyOverview,
  historyBaselineRow,
  historyCompareRows,
  historyCompareSuggestions,
  filteredHistory,
  history,
  historyCompareIds,
  historyBaselineId,
  historySource,
  historyKeyword,
  historyStatusFilter,
  historyModeFilter,
  historyRangeFilter,
  onRefresh,
  onExportMarkdown,
  onExportCsv,
  onClearCompare,
  onClearBaseline,
  onKeywordChange,
  onStatusFilterChange,
  onModeFilterChange,
  onRangeFilterChange,
  onClearFilters,
  onCompareIdsChange,
  onRestore,
  onSetBaseline,
  onRemove
}: HistoryViewProps) {
  return (
    <Card bordered={false} title="历史任务">
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div className="history-summary-grid">
          <Card size="small" className="metric-card">
            <Text type="secondary">历史任务</Text>
            <div>{historyOverview.total}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">完成率</Text>
            <div>{fixedNumber(historyOverview.successRate, 1)}%</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">失败 / 运行中</Text>
            <div>{historyOverview.failed} / {historyOverview.running}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">远程任务</Text>
            <div>{historyOverview.remote}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">当前基线</Text>
            <div>{historyBaselineRow ? "已设置" : "未设置"}</div>
          </Card>
        </div>
        <Alert
          type="info"
          showIcon
          message={`最近任务: ${historyOverview.latestName}${historyOverview.latestAt ? `，开始于 ${new Date(historyOverview.latestAt).toLocaleString()}` : ""}。历史对比建议选择同一测试环境、同一数据规模、同一执行模式的任务。`}
        />
        <Space>
          <Button onClick={onRefresh}>刷新历史</Button>
          <Button onClick={onExportMarkdown} disabled={historyCompareRows.length < 2}>导出对比Markdown</Button>
          <Button onClick={onExportCsv} disabled={historyCompareRows.length < 2}>导出对比CSV</Button>
          <Button onClick={onClearCompare} disabled={!historyCompareIds.length}>清空对比</Button>
          <Button onClick={onClearBaseline} disabled={!historyBaselineId}>清除基线</Button>
          <Text type="secondary">当前来源: {historySource === "manager" ? "Manager 持久化" : "浏览器本地缓存"}</Text>
        </Space>
        <Space wrap>
          <Input.Search
            allowClear
            placeholder="搜索任务ID、名称、场景、Agent"
            value={historyKeyword}
            style={{ width: 320 }}
            onChange={(event) => onKeywordChange(event.target.value)}
          />
          <Select
            value={historyStatusFilter}
            style={{ width: 130 }}
            onChange={onStatusFilterChange}
            options={[
              { value: "all", label: "全部状态" },
              { value: "running", label: "运行中" },
              { value: "done", label: "完成" },
              { value: "failed", label: "失败" },
              { value: "stopped", label: "已停止" }
            ]}
          />
          <Select
            value={historyModeFilter}
            style={{ width: 130 }}
            onChange={onModeFilterChange}
            options={[
              { value: "all", label: "全部模式" },
              { value: "local", label: "本地" },
              { value: "remote", label: "远程" }
            ]}
          />
          <Select
            value={historyRangeFilter}
            style={{ width: 140 }}
            onChange={onRangeFilterChange}
            options={[
              { value: "all", label: "全部时间" },
              { value: "7d", label: "最近7天" },
              { value: "30d", label: "最近30天" }
            ]}
          />
          <Button onClick={onClearFilters}>清空筛选</Button>
          <Text type="secondary">显示 {filteredHistory.length}/{history.length} 条，已选 {historyCompareIds.length} 条</Text>
        </Space>
        <Alert
          type={historyBaselineRow ? "success" : "info"}
          showIcon
          message={historyBaselineRow ? `当前基线: ${historyBaselineRow.name}` : "未设置历史基线。可在任务操作中选择“设基线”，后续对比和导出会自动计算相对基线差值。"}
        />
        {historyCompareRows.length > 0 && (
          <Card size="small" title="历史任务对比">
            <Space direction="vertical" style={{ width: "100%" }} size={10}>
              {historyCompareSuggestions.map((item, index) => (
                <Alert key={index} type={historyCompareRows.length >= 2 ? "info" : "warning"} showIcon message={item} />
              ))}
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                scroll={{ x: 1900 }}
                dataSource={historyCompareRows}
                columns={[
                  {
                    title: "任务",
                    dataIndex: "name",
                    width: 260,
                    fixed: "left",
                    render: (value: string, record: HistoryCompareRow) => (
                      <Space direction="vertical" size={0}>
                        <Space size={6}>
                          <Text strong>{value}</Text>
                          {historyBaselineRow?.id === record.id ? <Tag color="gold">基线</Tag> : null}
                        </Space>
                        <Text type="secondary">{record.id}</Text>
                      </Space>
                    )
                  },
                  { title: "状态", dataIndex: "status", width: 90, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "default"}>{value}</Tag> },
                  { title: "开始时间", dataIndex: "startedAt", width: 170, render: (value: string) => new Date(value).toLocaleString() },
                  { title: "场景", dataIndex: "scenarios", width: 220 },
                  { title: "Agent", dataIndex: "agents", width: 220 },
                  { title: "并发", dataIndex: "concurrency", width: 80 },
                  { title: "控制样本", dataIndex: "controlSamples", width: 100 },
                  { title: "控制TPS", dataIndex: "controlTps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlTps) },
                  { title: "控制P95", dataIndex: "controlP95", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.controlP95, " ms") },
                  { title: "控制错误率", dataIndex: "controlErrorRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` },
                  { title: "业务请求", dataIndex: "businessTotal", width: 100 },
                  { title: "业务成功率", dataIndex: "businessSuccessRate", width: 110, render: (value: number) => `${fixedNumber(value)}%` },
                  { title: "业务RPS", dataIndex: "businessRps", width: 130, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessRps) },
                  { title: "下载Mbps", dataIndex: "businessDownloadMbps", width: 140, render: (value: number) => valueWithDelta(value, historyBaselineRow?.businessDownloadMbps, " Mbps") },
                  { title: "连接峰值", dataIndex: "businessMaxConnections", width: 100 },
                  { title: "WG Ready", width: 100, render: (_: unknown, record: HistoryCompareRow) => `${record.wireGuardReady}/${record.wireGuardTotal}` },
                  { title: "隧道采样", dataIndex: "tunnelSamples", width: 100 },
                  { title: "隧道RX", dataIndex: "tunnelMaxRxMbps", width: 140, render: (value: number) => valueWithDelta(value, historyBaselineRow?.tunnelMaxRxMbps, " Mbps") },
                  { title: "隧道丢包", dataIndex: "tunnelMaxLossPercent", width: 100, render: (value: number) => `${fixedNumber(value, 3)}%` }
                ]}
              />
            </Space>
          </Card>
        )}
        <Table
          rowKey="id"
          rowSelection={{
            selectedRowKeys: historyCompareIds,
            preserveSelectedRowKeys: true,
            onChange: (keys) => onCompareIdsChange(keys.map(String))
          }}
          pagination={{ pageSize: 10 }}
          scroll={{ x: 1200 }}
          dataSource={filteredHistory}
          columns={[
            { title: "任务ID", dataIndex: "id", width: 170, ellipsis: true },
            { title: "名称", dataIndex: "name", width: 220, ellipsis: true },
            { title: "状态", dataIndex: "status", width: 110, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "default"}>{value}</Tag> },
            { title: "模式", dataIndex: "mode", width: 90 },
            { title: "场景", dataIndex: "scenarioNames", width: 220, ellipsis: true, render: (value: string[]) => value?.join(", ") || "-" },
            { title: "开始时间", dataIndex: "startedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
            { title: "更新时间", dataIndex: "updatedAt", width: 180, render: (value: string) => new Date(value).toLocaleString() },
            { title: "样本", width: 90, render: (_: unknown, record: RunHistoryRecord) => record.rows.find((row) => row.label === "overall")?.samples || 0 },
            {
              title: "操作",
              width: 240,
              render: (_: unknown, record: RunHistoryRecord) => (
                <Space>
                  <Button size="small" type="primary" onClick={() => onRestore(record)}>恢复</Button>
                  <Button size="small" onClick={() => onSetBaseline(record)}>{historyBaselineId === record.id ? "基线" : "设基线"}</Button>
                  <Button size="small" danger onClick={() => onRemove(record.id)}>删除</Button>
                </Space>
              )
            }
          ]}
        />
      </Space>
    </Card>
  );
}
