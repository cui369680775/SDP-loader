import { useMemo } from "react";
import { Alert, Card, Space, Table, Tag, Tooltip, Typography } from "antd";
import { SafetyCertificateOutlined } from "@ant-design/icons";
import { EmptyGuide, Section, Stack } from "./ui/Layout";
import {
  ACCEPTANCE_METRIC_ORDER,
  acceptanceMetricLabel,
  acceptanceRate,
  acceptanceStateLabel,
  getAcceptanceVerdicts,
  normalizeResourceUnit,
  type AcceptanceMetricKey,
  type AcceptanceVerdictRecord
} from "./acceptanceReport";
import type { RunHistoryRecord } from "./runHistory";

const { Text, Paragraph } = Typography;

const STATE_COLOR: Record<string, string> = { pass: "green", fail: "red", inconclusive: "orange" };
const STATE_TEXT: Record<string, string> = { pass: "达标", fail: "未达标", inconclusive: "无法判定" };

function fmtValue(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${unit}`.trim();
}

function verdictFor(record: RunHistoryRecord, metric: AcceptanceMetricKey): AcceptanceVerdictRecord | undefined {
  return (record.acceptanceVerdicts || []).find((item) => item.metric === metric);
}

/**
 * 验收目标 → 智能评估的入口。
 *
 * 之前验收结论只活在「目标验收」页的本地 state 里，AI 评估页看到的只有压测
 * 结果和监控，验收是否达标、卡在哪一条，模型完全不知道，写出来的结论自然
 * 绕开验收口径。这里把随历史记录保存的 acceptanceVerdicts 直接摊开：四项
 * 指标的判定、实测/目标、达成率、首次失败原因与资源证据。
 */
export function AcceptanceVerdictSection(props: { record: RunHistoryRecord | null }) {
  const { record } = props;

  const verdicts = useMemo(() => {
    if (!record) return [] as AcceptanceVerdictRecord[];
    const stored = record.acceptanceVerdicts || [];
    if (stored.length) return stored;
    // 兼容老记录：结论可能还在全局 store 里但没回写历史。
    return getAcceptanceVerdicts().filter((item) => item.testRunId === record.id);
  }, [record]);

  const counts = useMemo(() => {
    const base = { pass: 0, fail: 0, inconclusive: 0 };
    for (const item of verdicts) base[item.state] = (base[item.state] || 0) + 1;
    return base;
  }, [verdicts]);

  const ordered = useMemo(
    () =>
      [...verdicts].sort(
        (a, b) => ACCEPTANCE_METRIC_ORDER.indexOf(a.metric) - ACCEPTANCE_METRIC_ORDER.indexOf(b.metric)
      ),
    [verdicts]
  );

  const failed = ordered.filter((item) => item.state !== "pass");

  return (
    <Section
      id="ai-step-verdict"
      title="验收目标的测试任务"
      collapsible
      storageKey="ai-assessment-section-acceptance"
      extra={
        <Space wrap>
          {record ? <Tag>{record.name || record.id}</Tag> : <Tag>未选择记录</Tag>}
          {verdicts.length ? (
            <>
              <Tag color="green">达标 {counts.pass}</Tag>
              <Tag color="red">未达标 {counts.fail}</Tag>
              <Tag color="orange">无法判定 {counts.inconclusive}</Tag>
            </>
          ) : (
            <Tag>无验收结论</Tag>
          )}
        </Space>
      }
    >
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        四项验收目标（隧道吞吐 / 最大在线 / 最大并发 / 新建连接）的结论随记录保存。
        这里的数字来自规则引擎与实测采样，AI 只负责解释，不参与判定。
      </Paragraph>

      {!record ? (
        <EmptyGuide
          icon={<SafetyCertificateOutlined />}
          title="还没有选中压测记录"
          reason="验收结论跟着历史任务走：先在上一步勾选一条记录，这里才会显示它保存的四项验收判定与资源证据。"
          preview={[
            { label: "隧道吞吐量", hint: "目标值 / 实测值与达成率" },
            { label: "最大在线 / 并发", hint: "规则引擎判定与首次失败点" },
            { label: "资源证据", hint: "CPU、内存、网卡是否成为瓶颈" }
          ]}
        />
      ) : !ordered.length ? (
        <EmptyGuide
          icon={<SafetyCertificateOutlined />}
          title="这条记录没有验收结论"
          reason={`「${record.name || record.id}」不是从目标验收页跑出来的任务，因此没有保存四项验收判定，无法给出目标对照。`}
          preview={[
            { label: "可用的替代证据", hint: "结果页 TPS / P95 与资源监控" },
            { label: "补齐方式", hint: "去目标验收页跑一次对应专项" }
          ]}
        />
      ) : (
        <Stack gap="sm">
          {ordered.map((item) => (
            <Card
              key={item.metric}
              size="small"
              title={
                <Space size={6} wrap>
                  <SafetyCertificateOutlined />
                  <Text strong>{acceptanceMetricLabel(item.metric)}</Text>
                  <Tag color={STATE_COLOR[item.state]}>{acceptanceStateLabel(item.state)}</Tag>
                </Space>
              }
              extra={<Text type="secondary">达成率 {acceptanceRate(item)}</Text>}
            >
              <Space size={24} wrap>
                <Text>
                  目标：<Text strong>{fmtValue(item.target, item.unit)}</Text>
                </Text>
                <Text>
                  实测：<Text strong type={item.state === "fail" ? "danger" : undefined}>{fmtValue(item.actual, item.unit)}</Text>
                </Text>
                {item.agents?.length ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>施压 Agent：{item.agents.join(" / ")}</Text>
                ) : null}
                {item.targetEndpoint ? (
                  <Tooltip title={item.targetEndpoint}>
                    <Text type="secondary" style={{ fontSize: 12 }}>被测端：{item.targetEndpoint}</Text>
                  </Tooltip>
                ) : null}
              </Space>
              <Paragraph style={{ margin: "8px 0 0", whiteSpace: "pre-wrap" }}>{item.description}</Paragraph>
              {item.firstFailure ? (
                <Alert
                  style={{ marginTop: 8 }}
                  type="error"
                  showIcon
                  message="首次失败"
                  description={<Text style={{ whiteSpace: "pre-wrap" }}>{item.firstFailure}</Text>}
                />
              ) : null}
              {item.resource ? (
                <Alert
                  style={{ marginTop: 8 }}
                  type={item.resource.state === "pass" ? "success" : item.resource.state === "fail" ? "error" : "warning"}
                  showIcon
                  message={`资源证据：${STATE_TEXT[item.resource.state] || item.resource.state}`}
                  description={
                    <div>
                      <div>{item.resource.summary}</div>
                      {item.resource.checks?.length ? (
                        <Table
                          style={{ marginTop: 8 }}
                          size="small"
                          rowKey={(check) => `${check.node}-${check.metric}`}
                          pagination={false}
                          dataSource={item.resource.checks}
                          columns={[
                            { title: "节点", dataIndex: "node", width: 130 },
                            { title: "指标", dataIndex: "label", width: 130 },
                            {
                              title: "峰值 / 阈值",
                              key: "value",
                              width: 150,
                              render: (_: unknown, check: typeof item.resource.checks[number]) => {
                                const unit = normalizeResourceUnit(check.unit, "");
                                const peak = check.peak === null ? "-" : `${Math.round(check.peak * 10) / 10}${unit}`;
                                return `${peak} / ${check.threshold}${unit}`;
                              }
                            },
                            {
                              title: "结论",
                              dataIndex: "state",
                              width: 90,
                              render: (value: string) => <Tag color={STATE_COLOR[value] || "default"}>{STATE_TEXT[value] || value}</Tag>
                            }
                          ]}
                        />
                      ) : null}
                    </div>
                  }
                />
              ) : null}
            </Card>
          ))}

          {failed.length ? (
            <Alert
              type="warning"
              showIcon
              message={`有 ${failed.length} 项未达标或无法判定`}
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {failed.map((item) => (
                    <li key={item.metric}>
                      {acceptanceMetricLabel(item.metric)}：{acceptanceStateLabel(item.state)}，
                      实测 {fmtValue(item.actual, item.unit)} / 目标 {fmtValue(item.target, item.unit)}
                      {item.firstFailure ? `；${item.firstFailure}` : ""}
                    </li>
                  ))}
                </ul>
              }
            />
          ) : (
            <Alert type="success" showIcon message="四项验收目标全部达标" />
          )}

          {ordered.some((item) => item.probeRows?.length) ? (
            <Table
              size="small"
              rowKey={(row) => `${row.target}-${row.state}`}
              pagination={false}
              dataSource={ordered.flatMap((item) =>
                (item.probeRows || []).map((row) => ({ ...row, metric: acceptanceMetricLabel(item.metric) }))
              )}
              columns={[
                { title: "验收项", dataIndex: "metric", width: 140 },
                { title: "目标", dataIndex: "target", width: 100 },
                { title: "实测", dataIndex: "actual", width: 100, render: (value: number | undefined) => (value === undefined ? "-" : value) },
                { title: "结论", dataIndex: "state", width: 100, render: (value: string) => <Tag color={STATE_COLOR[value] || "default"}>{STATE_TEXT[value] || value}</Tag> },
                { title: "说明", dataIndex: "explanation" }
              ]}
            />
          ) : null}
        </Stack>
      )}
    </Section>
  );
}
