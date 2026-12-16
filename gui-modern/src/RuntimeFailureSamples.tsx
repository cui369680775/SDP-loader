import { Table, Tag, Tooltip, Typography } from "antd";
import { normalizeRuntimeFailureSamples, type RuntimeFailureRow } from "./runtimeFailureModel";

const { Text } = Typography;

type RuntimeFailureSamplesProps = {
  samples?: unknown;
  totalFailures?: number;
  totalLabel?: string;
  limit?: number;
  emptyText?: string;
};

function FailureDetailBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="runtime-failure-detail-block">
      <Text type="secondary">{label}</Text>
      <pre>{value || "未记录"}</pre>
    </div>
  );
}

export function RuntimeFailureSamples({
  samples,
  totalFailures,
  totalLabel = "失败计数",
  limit = 20,
  emptyText
}: RuntimeFailureSamplesProps) {
  const rows = normalizeRuntimeFailureSamples(samples, limit);
  const hasTotal = typeof totalFailures === "number" && Number.isFinite(totalFailures);
  const totalIsPositive = hasTotal && totalFailures > 0;
  const emptyMessage = emptyText || (totalIsPositive
    ? "已有失败计数，但当前刷新周期尚未收到样本详情（可能刚启动或已超过样本保留上限）。"
    : "当前暂无失败样本。");

  return (
    <div className="runtime-failure-panel" data-testid="runtime-failure-samples">
      <div className="runtime-failure-head">
        <div className="runtime-failure-title">
          <Text strong>失败样本</Text>
          {hasTotal ? (
            <Tag color={totalIsPositive ? "error" : "default"}>{totalLabel} {totalFailures}</Tag>
          ) : null}
          <Text type="secondary">
            最近 {rows.length} 条{rows.length ? `（按时间倒序，最多显示 ${limit} 条）` : ""}
          </Text>
        </div>
        <Text type="secondary" className="runtime-failure-note">
          样本由执行端按上限循环保留，失败总数不受样本上限影响；列表不做聚合，持续刷新。
        </Text>
      </div>
      {rows.length ? (
        <Table<RuntimeFailureRow>
          className="runtime-failure-table"
          size="small"
          rowKey="key"
          pagination={false}
          scroll={{ x: 860, y: 280 }}
          dataSource={rows}
          expandable={{
            expandedRowRender: (row) => (
              <div className="runtime-failure-detail">
                <div className="runtime-failure-detail-meta">
                  <Text type="secondary">时间：{row.atText}</Text>
                  {row.stage ? <Tag>{row.stage}</Tag> : null}
                  {row.user ? <Tag color="blue">用户 {row.user}</Tag> : null}
                  {row.namespace ? <Tag color="purple">Namespace {row.namespace}</Tag> : null}
                  {row.requestUrl ? <Text code>{row.requestUrl}</Text> : null}
                  {row.missingVars.length ? <Text type="warning">缺失变量：{row.missingVars.join(", ")}</Text> : null}
                </div>
                <div className="runtime-failure-detail-grid">
                  <FailureDetailBlock label="请求参数" value={row.request} />
                  <FailureDetailBlock label="响应内容" value={row.response} />
                </div>
              </div>
            )
          }}
          columns={[
            {
              title: "时间",
              dataIndex: "atText",
              width: 176,
              render: (value: string) => <Text className="runtime-failure-time">{value}</Text>
            },
            {
              title: "请求 / 用例标识",
              dataIndex: "identifier",
              width: 260,
              render: (_: unknown, row) => (
                <div className="runtime-failure-ident">
                  <Tooltip title={row.identifier}><Text strong ellipsis>{row.identifier}</Text></Tooltip>
                  {row.requestUrl ? <Tooltip title={row.requestUrl}><Text type="secondary" ellipsis>{row.requestUrl}</Text></Tooltip> : null}
                  <div className="runtime-failure-tags">
                    {row.stage ? <Tag>{row.stage}</Tag> : null}
                    {row.user ? <Tag color="blue">{row.user}</Tag> : null}
                    {row.namespace ? <Tag color="purple">{row.namespace}</Tag> : null}
                  </div>
                </div>
              )
            },
            {
              title: "失败原因",
              dataIndex: "errorMsg",
              render: (_: unknown, row) => (
                <div className="runtime-failure-reason">
                  <div className="runtime-failure-tags">
                    {row.statusCode > 0 ? <Tag color={row.statusCode >= 500 ? "error" : "warning"}>HTTP {row.statusCode}</Tag> : null}
                    {row.errorType ? <Tag>{row.errorType}</Tag> : null}
                  </div>
                  <Tooltip title={row.errorMsg}><Text type="danger" ellipsis>{row.errorMsg}</Text></Tooltip>
                </div>
              )
            }
          ]}
        />
      ) : (
        <div className="runtime-failure-empty">{emptyMessage}</div>
      )}
    </div>
  );
}
