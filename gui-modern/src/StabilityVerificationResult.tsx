import { useMemo, useState } from "react";
import { Alert, Card, Checkbox, Collapse, Popover, Space, Table, Tag, Typography } from "antd";
import {
  groupBusinessSuccessRate,
  stabilityGroupCards,
  type StabilityGroupCard
} from "./stabilityVerification";

const { Text } = Typography;

type MetricCategory = "users" | "reliability" | "performance" | "actions";

const metricOptions: Array<{ label: string; value: MetricCategory }> = [
  { label: "用户规模", value: "users" },
  { label: "成功与失败", value: "reliability" },
  { label: "业务性能", value: "performance" },
  { label: "关键动作", value: "actions" }
];

function readMetricCategories(): MetricCategory[] {
  try {
    const raw = window.localStorage.getItem("stability-result-categories");
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed) && parsed.length) {
      return parsed.filter((item): item is MetricCategory => metricOptions.some((option) => option.value === item));
    }
  } catch {
    // Use the defaults when storage is unavailable or invalid.
  }
  return ["users", "reliability", "performance", "actions"];
}

function number(value: unknown): number {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function fixed(value: unknown, digits = 1): string {
  const parsed = number(value);
  return parsed ? parsed.toFixed(digits) : "0";
}

function duration(seconds: unknown): string {
  const total = Math.max(0, Math.round(number(seconds)));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function groupSuccessRate(group: StabilityGroupCard): number | undefined {
  if (!group.scenarioAttempts) return undefined;
  return group.scenarioSuccess / group.scenarioAttempts;
}

function groupTone(group: StabilityGroupCard): { color: string; text: string } {
  if (group.failedUsers > 0 || group.scenarioFail > 0) return { color: "red", text: "存在失败" };
  if (!group.scenarioAttempts && !group.startedUsers) return { color: "default", text: "尚未执行" };
  return { color: "green", text: "正常" };
}

function Metric({ label, value, suffix }: { label: string; value: string; suffix?: string }) {
  return (
    <div className="stability-result-metric">
      <span>{label}</span>
      <strong>{value}{suffix ? <small>{suffix}</small> : null}</strong>
    </div>
  );
}

export function StabilityVerificationResult({ summary }: { summary: Record<string, any> }) {
  const groups = useMemo(() => stabilityGroupCards(summary), [summary]);
  const [selectedId, setSelectedId] = useState(groups[0]?.id || "");
  const [categories, setCategories] = useState<MetricCategory[]>(readMetricCategories);
  const selected = groups.find((group) => group.id === selectedId) || groups[0];
  const business = summary.business || {};
  const businessTotal = number(business.total_requests);
  const businessSuccess = businessTotal ? number(business.successful_count) / businessTotal : 0;
  const verdict = groups.some((group) => group.failedUsers > 0 || group.scenarioFail > 0) ? "存在失败" : "已完成";
  const verdictColor = verdict === "存在失败" ? "red" : "blue";
  const visible = new Set(categories);

  const updateCategories = (next: MetricCategory[]) => {
    if (!next.length) return;
    setCategories(next);
    try {
      window.localStorage.setItem("stability-result-categories", JSON.stringify(next));
    } catch {
      // UI preference only.
    }
  };

  return (
    <div className="stability-result">
      <div className="stability-result-overview">
        <div>
          <Space size={8} wrap>
            <Text strong>总体观测</Text>
            <Tag color={verdictColor}>{verdict}</Tag>
          </Space>
          <div className="stability-result-subtitle">
            先看本次真实业务场景的整体结果，再按行为组查看用户、业务和动作；共享节点资源不会虚假拆分到单组。
          </div>
        </div>
        <Popover
          trigger="click"
          placement="bottomRight"
          title="卡片显示指标"
          content={
            <Checkbox.Group
              value={categories}
              options={metricOptions}
              onChange={(values) => updateCategories(values as MetricCategory[])}
            />
          }
        >
          <button className="stability-result-settings" type="button">指标设置</button>
        </Popover>
      </div>

      <div className="stability-result-metric-grid">
        <Metric label="行为组" value={String(groups.length)} />
        <Metric label="计划时长" value={duration(summary.planned_duration_sec)} />
        <Metric label="实际时长" value={duration(summary.elapsed_sec)} />
        <Metric label="在线有效峰值" value={String(number(summary.online_effective_peak || summary.peak_online_users))} suffix="人" />
        <Metric label="业务请求" value={String(number(business.total_requests))} />
        <Metric label="业务成功率" value={fixed(businessSuccess * 100)} suffix="%" />
        <Metric label="业务 RPS" value={fixed(business.business_rps)} />
        <Metric label="业务 P95" value={fixed(business.p95_ms)} suffix="ms" />
      </div>

      <div className="stability-result-groups">
        {groups.map((group) => {
          const tone = groupTone(group);
          const successRate = groupSuccessRate(group);
          const businessRate = groupBusinessSuccessRate(group);
          const businessRps = number(group.business.business_rps || summary.business?.business_rps);
          return (
            <Card
              key={group.id}
              size="small"
              hoverable
              role="button"
              tabIndex={0}
              className={`stability-result-card${selected?.id === group.id ? " is-selected" : ""}`}
              onClick={() => setSelectedId(group.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") setSelectedId(group.id);
              }}
            >
              <div className="stability-result-card-head">
                <div>
                  <Text strong>{group.name}</Text>
                  <div className="stability-result-card-mode">{group.mode === "interval" ? "固定间隔短会话" : "常驻行为组"}</div>
                </div>
                <Tag color={tone.color}>{tone.text}</Tag>
              </div>
              <div className="stability-result-card-metrics">
                {visible.has("users") ? (
                  <>
                    <Metric label="计划用户" value={String(group.desiredUsers)} />
                    <Metric label="在线峰值" value={String(group.onlinePeak)} />
                  </>
                ) : null}
                {visible.has("reliability") ? (
                  <>
                    <Metric label="场景成功" value={String(group.scenarioSuccess)} />
                    <Metric label="失败用户" value={String(group.failedUsers)} />
                  </>
                ) : null}
                {visible.has("performance") && Number(group.business.total_requests || 0) > 0 ? (
                  <>
                    <Metric label="业务成功率" value={fixed((businessRate || 0) * 100)} suffix="%" />
                    <Metric label="业务 P95" value={fixed(group.business.p95_ms)} suffix="ms" />
                  </>
                ) : null}
                {visible.has("actions") ? (
                  <>
                    <Metric label="短会话轮次" value={String(group.scenarioAttempts)} />
                    <Metric label="短会话成功率" value={successRate === undefined ? "-" : `${fixed(successRate * 100)}%`} />
                  </>
                ) : null}
              </div>
              {visible.has("performance") && Number(group.business.total_requests || 0) > 0 ? (
                <div className="stability-result-card-foot">业务 RPS {fixed(businessRps)} · 请求 {number(group.business.total_requests)}</div>
              ) : null}
            </Card>
          );
        })}
      </div>

      {selected ? (
        <Card
          size="small"
          title={<Space size={8}><span>{selected.name}明细</span><Tag>{selected.id}</Tag></Space>}
          extra={<Text type="secondary">计划 {selected.desiredUsers} 人</Text>}
        >
          <div className="stability-result-detail-summary">
            <Metric label="已启动工作用户" value={String(selected.startedUsers)} />
            <Metric label="在线峰值" value={String(selected.onlinePeak)} />
            <Metric label="场景尝试" value={String(selected.scenarioAttempts)} />
            <Metric label="场景成功 / 失败" value={`${selected.scenarioSuccess} / ${selected.scenarioFail}`} />
          </div>
          <Table
            size="small"
            pagination={false}
            rowKey={(row: Record<string, any>) => String(row.step_id || row.action || row.name)}
            dataSource={selected.actionMetrics}
            columns={[
              { title: "关键动作", dataIndex: "name" },
              { title: "成功", dataIndex: "success", width: 80 },
              { title: "失败", dataIndex: "fail", width: 80 },
              { title: "平均耗时", dataIndex: "avg_ms", width: 110, render: (value) => `${fixed(value, 0)} ms` }
            ]}
          />
          {selected.failureTop.length ? (
            <Alert
              style={{ marginTop: 12 }}
              type="warning"
              showIcon
              message={`主要失败：${String(selected.failureTop[0].reason || "未知原因")}`}
              description={`${number(selected.failureTop[0].count)} 次；完整失败样本和节点资源证据保留在下方诊断区。`}
            />
          ) : (
            <Alert style={{ marginTop: 12 }} type="success" showIcon message="该行为组未记录失败原因" />
          )}
        </Card>
      ) : null}

      <Collapse
        size="small"
        items={[
          {
            key: "diagnostics",
            label: "全局诊断与原始证据",
            children: (
              <Space direction="vertical" style={{ width: "100%" }}>
                <Text type="secondary">以下证据属于整个 Run，可能由多个行为组共享，不能直接归因到某一个场景。</Text>
                <Table
                  size="small"
                  pagination={{ pageSize: 8, showSizeChanger: false }}
                  rowKey={(row: Record<string, any>) => String(row.stage || row.reason || row.name)}
                  dataSource={Array.isArray(summary.failure_top) ? summary.failure_top : []}
                  columns={[
                    { title: "阶段", dataIndex: "stage", width: 140 },
                    { title: "原因", dataIndex: "reason" },
                    { title: "次数", dataIndex: "count", width: 80 }
                  ]}
                />
              </Space>
            )
          }
        ]}
      />
    </div>
  );
}
