import { Alert, Card, Input, Progress, Space, Table, Tag, Typography } from "antd";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";
import type { ReportMetricMappingRow } from "./reportExport";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

export function ScenarioResultView(props: ResultViewProps) {
  const {
    mixedBusinessConclusion,
    realBusinessScenarioMetricRows,
    realBusinessReadyDiagnostics,
    realBusinessLiveObservation,
    realBusinessAcceptanceConclusion,
    realBusinessCapacityConclusionRows,
    mixedBusinessSuggestions,
    mixedLoadStageRows,
    mixedFailureAttributionRows,
    mixedPrimaryBottleneck,
    realBusinessAgentResultRows,
    realBusinessMetricRows,
    realBusinessScenarioResultRows,
    realBusinessJourneyDebugRows,
    mixedStageRows,
    mixedFailureTopRows,
    mixedFailureEvidenceRows,
    mixedThresholdRows,
    businessSummaryRaw,
    businessOverviewData,
    businessInterfaceRows,
    fixedNumber,
    formatDurationSec,
    normalizeBusinessP95ForDisplay,
    realBusinessPhaseOptions,
    realBusinessRunModeOptions,
    realBusinessStageCapacityChartOption,
    realBusinessStageQualityChartOption,
    realBusinessBottleneckChartOption,
    realBusinessScenarioAttributionChartOption
  } = props;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      {mixedBusinessConclusion ? (
        <>
          <Card
            size="small"
            title="业务容量结论"
            extra={<Tag color={mixedBusinessConclusion.pass ? "green" : "red"}>{mixedBusinessConclusion.pass ? "通过" : "未通过"}</Tag>}
          >
            <Space wrap size={24}>
              <Text>计划并发: <Text strong>{mixedBusinessConclusion.configuredConcurrency}</Text></Text>
              <Text>累计场景: <Text strong>{mixedBusinessConclusion.journeyAttempts}</Text></Text>
              <Text>完成场景: <Text strong>{mixedBusinessConclusion.completedUsers}</Text></Text>
              <Text>失败场景: <Text strong type={mixedBusinessConclusion.failedUsers > 0 ? "danger" : undefined}>{mixedBusinessConclusion.failedUsers}</Text></Text>
              <Text>在线有效峰值: <Text strong>{mixedBusinessConclusion.onlineUsers}</Text></Text>
              <Text>Ready峰值: <Text strong>{mixedBusinessConclusion.readyClients}</Text></Text>
              <Text>业务请求: <Text strong>{mixedBusinessConclusion.businessRequests}</Text></Text>
              <Text>业务成功率: <Text strong>{fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)}%</Text></Text>
              <Text>业务RPS: <Text strong>{fixedNumber(mixedBusinessConclusion.businessRps)}</Text></Text>
              <Text>业务P95: <Text strong>{fixedNumber(mixedBusinessConclusion.businessP95)} ms</Text></Text>
              <Text>计划时长: <Text strong>{formatDurationSec(mixedBusinessConclusion.plannedSec)}</Text></Text>
              <Text>实际耗时: <Text strong>{formatDurationSec(mixedBusinessConclusion.elapsedSec)}</Text></Text>
            </Space>
          </Card>
          {realBusinessScenarioMetricRows.length ? (
            <Card size="small" title="业务场景性能">
              <Table
                rowKey="scenarioId"
                size="small"
                pagination={false}
                dataSource={realBusinessScenarioMetricRows}
                columns={[
                  { title: "场景", dataIndex: "scenarioName" },
                  { title: "场景TPS", dataIndex: "scenarioTps", width: 110, render: (v: number) => fixedNumber(v) },
                  { title: "完成", dataIndex: "completed", width: 90 },
                  { title: "失败", dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                  { title: "成功率", dataIndex: "successRate", width: 110, render: (v: number) => `${fixedNumber(Number(v || 0) * 100)}%` },
                  { title: "平均(ms)", dataIndex: "avgMs", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                  { title: "P95(ms)", dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                  { title: "P99(ms)", dataIndex: "p99Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                ]}
              />
            </Card>
          ) : null}
          {realBusinessReadyDiagnostics ? (
            <Card
              size="small"
              title="场景可信度"
              extra={
                <Tag color={realBusinessReadyDiagnostics.credibility.level === "trusted" ? "green" : realBusinessReadyDiagnostics.credibility.level === "review" ? "orange" : "red"}>
                  {realBusinessReadyDiagnostics.credibility.level === "trusted" ? "可信" : realBusinessReadyDiagnostics.credibility.level === "review" ? "需复核" : "不可信"}
                </Tag>
              }
            >
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap size={16}>
                  <Text>观测模式: <Text strong>{realBusinessReadyDiagnostics.mode}</Text></Text>
                  <Text>Ready成功: <Text strong>{realBusinessReadyDiagnostics.total_ok}</Text></Text>
                  <Text>Ready失败: <Text strong type={realBusinessReadyDiagnostics.total_fail > 0 ? "danger" : undefined}>{realBusinessReadyDiagnostics.total_fail}</Text></Text>
                  <Text>主要归因: <Text strong>{realBusinessReadyDiagnostics.credibility.primary_domain || "-"}</Text></Text>
                </Space>
                {(realBusinessReadyDiagnostics.credibility.reasons || []).length ? (
                  <Space direction="vertical" size={4}>
                    {(realBusinessReadyDiagnostics.credibility.reasons || []).map((reason: string) => <Text key={reason} type="secondary">{reason}</Text>)}
                  </Space>
                ) : null}
                {realBusinessReadyDiagnostics.reason_top?.length ? (
                  <Table
                    rowKey={(row: { stage?: string; reason?: string }) => `${row.stage}-${row.reason}`}
                    size="small"
                    pagination={false}
                    dataSource={realBusinessReadyDiagnostics.reason_top}
                    columns={[
                      { title: "阶段", dataIndex: "stage", width: 150 },
                      { title: "原因", dataIndex: "reason" },
                      { title: "次数", dataIndex: "count", width: 90 }
                    ]}
                  />
                ) : null}
              </Space>
            </Card>
          ) : null}
          {realBusinessLiveObservation ? (
            <Card size="small" title="运行时观测">
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap size={24}>
                  <Text>计划并发: <Text strong>{realBusinessLiveObservation?.configuredConcurrency || 0}</Text></Text>
                  <Text>活跃线程: <Text strong>{realBusinessLiveObservation?.activeWorkers || 0}</Text></Text>
                  <Text>在线有效: <Text strong>{realBusinessLiveObservation?.onlineEffective || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.onlineRate || 0)}%</Text>
                  <Text>Ready客户端: <Text strong>{realBusinessLiveObservation?.readyClients || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.readyRate || 0)}%</Text>
                  <Text>累计场景: <Text strong>{realBusinessLiveObservation?.journeyAttempts || 0}</Text></Text>
                  <Text>失败场景: <Text strong type={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "danger" : undefined}>{realBusinessLiveObservation?.failedJourneys || 0}</Text></Text>
                  <Text>业务RPS: <Text strong>{fixedNumber(realBusinessLiveObservation?.businessRps || 0)}</Text></Text>
                  <Text>剩余: <Text strong>{formatDurationSec(realBusinessLiveObservation?.remainingSec || 0)}</Text></Text>
                </Space>
                <Progress percent={(realBusinessLiveObservation?.plannedSec || 0) > 0 ? Math.min(100, Number((((realBusinessLiveObservation?.elapsedSec || 0) / (realBusinessLiveObservation?.plannedSec || 1) * 100).toFixed(1)))) : 0} status={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "exception" : "active"} />
              </Space>
            </Card>
          ) : null}
          {realBusinessAcceptanceConclusion ? (
            <Card
              size="small"
              title="真实业务验收结论"
              extra={<Tag color={realBusinessAcceptanceConclusion.status === "accepted" ? "green" : "orange"}>{realBusinessAcceptanceConclusion.status === "accepted" ? "可作为候选容量" : "需复核"}</Tag>}
            >
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Alert
                  type={realBusinessAcceptanceConclusion.status === "accepted" ? "success" : "warning"}
                  showIcon
                  message={realBusinessAcceptanceConclusion.title}
                  description={`推荐容量：${realBusinessAcceptanceConclusion.recommendedCapacity}；峰值并发：${realBusinessAcceptanceConclusion.peakConcurrency}；在线有效峰值：${realBusinessAcceptanceConclusion.maxReadyUsers}；业务能力：${realBusinessAcceptanceConclusion.businessCapability}`}
                />
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                  <Card size="small" title="结论证据">
                    <Space direction="vertical" size={4}>
                      {realBusinessAcceptanceConclusion.evidence.map((item: string, index: number) => <Text key={index}>{item}</Text>)}
                    </Space>
                  </Card>
                  <Card size="small" title="未通过/风险原因">
                    <Space direction="vertical" size={4}>
                      {realBusinessAcceptanceConclusion.failedReasons.map((item: string, index: number) => <Text key={index} type={item.includes("未发现") ? undefined : "warning"}>{item}</Text>)}
                    </Space>
                  </Card>
                  <Card size="small" title="下一轮建议">
                    <Space direction="vertical" size={4}>
                      {realBusinessAcceptanceConclusion.nextActions.map((item: string, index: number) => <Text key={index}>{index + 1}. {item}</Text>)}
                    </Space>
                  </Card>
                </div>
              </Space>
            </Card>
          ) : null}
          {realBusinessCapacityConclusionRows.length ? (
            <Card size="small" title="容量评估摘要">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={realBusinessCapacityConclusionRows}
                columns={[
                  { title: "评估项", dataIndex: "name", width: 150 },
                  { title: "结论值", dataIndex: "value", width: 180, render: (v: string, row: any) => <Text strong type={row.status === "warn" ? "warning" : undefined}>{v}</Text> },
                  { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "ready" ? "green" : "orange"}>{v === "ready" ? "可信" : "需复核"}</Tag> },
                  { title: "解释", dataIndex: "detail" }
                ]}
              />
            </Card>
          ) : null}
          <Card size="small" title="结论建议">
            <Space direction="vertical" style={{ width: "100%" }}>
              {mixedBusinessSuggestions.map((item: string, index: number) => (
                <Alert key={index} type={item.includes("通过") ? "success" : item.includes("暂无") ? "info" : "warning"} showIcon message={item} />
              ))}
            </Space>
          </Card>
          {mixedLoadStageRows.length ? (
            <Card size="small" title="真实业务压测阶段趋势">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 12 }}>
                <ReactECharts style={{ height: 300 }} option={realBusinessStageCapacityChartOption(mixedLoadStageRows)} />
                <ReactECharts style={{ height: 300 }} option={realBusinessStageQualityChartOption(mixedLoadStageRows)} />
              </div>
            </Card>
          ) : null}
          {mixedFailureAttributionRows.some((row: any) => row.fail > 0) ? (
            <Card size="small" title="瓶颈占比视图">
              <ReactECharts style={{ height: 280 }} option={realBusinessBottleneckChartOption(mixedFailureAttributionRows)} />
            </Card>
          ) : null}
          {realBusinessAgentResultRows.length ? (
            <Card size="small" title="Agent执行贡献">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={realBusinessAgentResultRows}
                columns={[
                  { title: "Agent", dataIndex: "agent" },
                  { title: "状态", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "done" ? "green" : v === "failed" ? "red" : "blue"}>{v}</Tag> },
                  { title: "分配并发", dataIndex: "plannedConcurrency", width: 100 },
                  { title: "完成/累计场景", width: 130, render: (_, row: any) => `${row.completedUsers}/${row.totalUsers}` },
                  { title: "Ready", dataIndex: "readyClients", width: 90 },
                  { title: "Ready率", dataIndex: "readyRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                  { title: "失败", dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                  { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                  { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                  { title: "错误", dataIndex: "error", ellipsis: true, render: (v: string) => v || "-" }
                ]}
              />
            </Card>
          ) : null}
          {realBusinessMetricRows.length ? (
            <Card size="small" title="性能指标解释与映射">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={realBusinessMetricRows}
                columns={[
                  { title: "层级", dataIndex: "layer", width: 120, render: (v: string) => <Tag>{v}</Tag> },
                  { title: "指标", dataIndex: "metric", width: 150 },
                  { title: "当前值", dataIndex: "value", width: 150, render: (v: string, row: ReportMetricMappingRow) => <Text strong>{v}{row.unit ? ` ${row.unit}` : ""}</Text> },
                  { title: "口径", dataIndex: "sourceType", width: 100 },
                  { title: "数据来源", dataIndex: "source", ellipsis: true },
                  { title: "解释", dataIndex: "interpretation", ellipsis: true },
                  { title: "口径限制", dataIndex: "limitation", ellipsis: true }
                ]}
              />
            </Card>
          ) : null}
          {mixedFailureAttributionRows.length ? (
            <Card size="small" title="瓶颈归因">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={mixedFailureAttributionRows}
                columns={[
                  { title: "归因域", dataIndex: "domain", width: 140, render: (v: string, row: any) => <Tag color={mixedPrimaryBottleneck?.key === row.key ? "red" : "blue"}>{v}</Tag> },
                  { title: "成功", dataIndex: "success", width: 90 },
                  { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                  { title: "错误率", dataIndex: "errorRate", width: 100, render: (v: number) => `${fixedNumber(v)}%` },
                  { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                  { title: "P95", dataIndex: "p95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" },
                  { title: "定位建议", dataIndex: "advice" }
                ]}
              />
            </Card>
          ) : null}
          {realBusinessScenarioResultRows.length ? (
            <Card size="small" title="业务场景归因">
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <ReactECharts style={{ height: 280 }} option={realBusinessScenarioAttributionChartOption(realBusinessScenarioResultRows)} />
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={realBusinessScenarioResultRows}
                  expandable={{
                    rowExpandable: (row: any) => Boolean(row.stepResults?.length),
                    expandedRowRender: (row: any) => (
                      <Table
                        rowKey="key"
                        size="small"
                        pagination={false}
                        dataSource={row.stepResults || []}
                        columns={[
                          { title: "序号", dataIndex: "index", width: 70 },
                          { title: "动作节点", dataIndex: "name", width: 160 },
                          { title: "流程节点", dataIndex: "flowNodeKind", width: 100, render: (v: string) => v || "步骤" },
                          { title: "循环", dataIndex: "flowIteration", width: 80, render: (v: number) => v > 0 ? `第${v}轮` : "-" },
                          { title: "节点路径", dataIndex: "flowPath", width: 240, ellipsis: true, render: (v: string) => v || "-" },
                          { title: "随机分支", dataIndex: "flowBranch", width: 120, render: (v: string) => v || "-" },
                          { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => realBusinessPhaseOptions.find((item: { value: string; label: string }) => item.value === v)?.label || v || "-" },
                          { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => realBusinessRunModeOptions.find((item: { value: string; label: string }) => item.value === v)?.label || v || "-" },
                          { title: "底层阶段", dataIndex: "stage", width: 110 },
                          { title: "引用资产", dataIndex: "asset", width: 220 },
                          { title: "成功", dataIndex: "success", width: 80 },
                          { title: "失败", dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                          { title: "输入变量", dataIndex: "inputVars", ellipsis: true },
                          { title: "输出变量", dataIndex: "outputVars", ellipsis: true },
                          {
                            title: "定位信息",
                            dataIndex: "reason",
                            ellipsis: true,
                            render: (v: string, step: any) => v || (step.missingVars ? `缺少变量: ${step.missingVars}` : "-")
                          }
                        ]}
                      />
                    )
                  }}
                  columns={[
                    { title: "业务场景", dataIndex: "name" },
                    { title: "样本轮次", dataIndex: "samples", width: 100 },
                    { title: "累计场景", dataIndex: "totalUsers", width: 100 },
                    { title: "完成场景", dataIndex: "completedUsers", width: 100 },
                    { title: "失败场景", dataIndex: "failedUsers", width: 100, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                    { title: "Ready峰值", dataIndex: "readyClients", width: 100 },
                    { title: "业务成功/失败", width: 130, render: (_: unknown, row: any) => `${row.businessSuccess}/${row.businessFail}` },
                    { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                    { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" }
                  ]}
                />
              </Space>
            </Card>
          ) : null}
          {mixedLoadStageRows.length ? (
            <Card size="small" title="压测阶段结果">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={mixedLoadStageRows}
                columns={[
                  { title: "序号", dataIndex: "index", width: 70 },
                  { title: "阶段", dataIndex: "name", width: 140 },
                  { title: "时长", dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) },
                  { title: "并发", dataIndex: "concurrency", width: 90 },
                  { title: "完成", dataIndex: "completedUsers", width: 90 },
                  { title: "失败", dataIndex: "failedUsers", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                  { title: "Ready客户端", dataIndex: "readyClients", width: 110 },
                  { title: "业务RPS", dataIndex: "businessRps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                  { title: "业务P95", dataIndex: "businessP95", width: 100, render: (v: number) => v > 0 ? `${fixedNumber(v)} ms` : "-" }
                ]}
              />
            </Card>
          ) : null}
          {realBusinessJourneyDebugRows.length ? (
            <Card size="small" title="场景调试样本">
              <Table
                rowKey="key"
                size="small"
                pagination={{ pageSize: 10, showSizeChanger: false }}
                dataSource={realBusinessJourneyDebugRows}
                columns={[
                  { title: "Agent", dataIndex: "agent", width: 140, ellipsis: true },
                  { title: "虚拟用户", dataIndex: "user", width: 120, ellipsis: true },
                  { title: "状态", dataIndex: "state", width: 90, render: (v: string) => <Tag color={v === "failed" ? "red" : v === "done" ? "green" : "blue"}>{v || "-"}</Tag> },
                  { title: "序号", dataIndex: "index", width: 70 },
                  { title: "动作节点", dataIndex: "name", width: 160, ellipsis: true },
                  { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => realBusinessPhaseOptions.find((item: { value: string; label: string }) => item.value === v)?.label || v || "-" },
                  { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => realBusinessRunModeOptions.find((item: { value: string; label: string }) => item.value === v)?.label || v || "-" },
                  { title: "结果", dataIndex: "status", width: 90, render: (v: string) => <Tag color={v === "failed" ? "red" : v === "success" ? "green" : "default"}>{v || "-"}</Tag> },
                  { title: "输入变量", dataIndex: "inputVars", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                  { title: "输出变量", dataIndex: "outputVars", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                  { title: "缺失变量", dataIndex: "missingVars", width: 160, ellipsis: true, render: (v: string) => v ? <Text type="danger">{v}</Text> : "-" },
                  { title: "失败原因", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                ]}
              />
            </Card>
          ) : null}
          <Card size="small" title="底层执行阶段诊断">
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={mixedStageRows}
              columns={[
                { title: "底层阶段", dataIndex: "stage", width: 160 },
                { title: "成功", dataIndex: "success", width: 90 },
                { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                { title: "失败率", dataIndex: "errorRate", width: 110, render: (v: number) => `${fixedNumber(v)}%` },
                { title: "RPS", dataIndex: "rps", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                { title: "P95(ms)", dataIndex: "p95Ms", width: 110, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
              ]}
            />
          </Card>
          {mixedFailureTopRows.length ? (
            <Card size="small" title="失败集中位置">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={mixedFailureEvidenceRows.length ? mixedFailureEvidenceRows : mixedFailureTopRows}
                columns={[
                  { title: "阶段", dataIndex: "stage", width: 160 },
                  { title: "原因", dataIndex: "reason" },
                  { title: "次数", dataIndex: "count", width: 90, render: (v: number) => <Text type="danger">{v}</Text> },
                  { title: "样本用户", dataIndex: "sampleUser", width: 120, render: (v: string) => v || "-" },
                  { title: "Namespace", dataIndex: "sampleNamespace", width: 150, ellipsis: true, render: (v: string) => v || "-" },
                  { title: "样本URL", dataIndex: "sampleUrl", width: 180, ellipsis: true, render: (v: string) => v || "-" },
                  { title: "样本错误", dataIndex: "sampleError", ellipsis: true, render: (v: string) => v || "-" }
                ]}
              />
            </Card>
          ) : null}
          {businessSummaryRaw ? (
            <Card size="small" title="业务层明细（真实业务场景内）">
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap size={24}>
                  <Text>请求数: <Text strong>{businessOverviewData.total}</Text></Text>
                  <Text>成功率: <Text strong>{fixedNumber(businessOverviewData.successRate * 100)}%</Text></Text>
                  <Text>RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                  <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps)} Mbps</Text></Text>
                  <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps)} Mbps</Text></Text>
                </Space>
                {businessInterfaceRows.length ? (
                  <Table
                    rowKey="key"
                    size="small"
                    pagination={false}
                    dataSource={businessInterfaceRows}
                    columns={[
                      { title: "接口", dataIndex: "name" },
                      { title: "请求", dataIndex: "total", width: 90 },
                      { title: "失败", dataIndex: "failed", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                      { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) },
                      { title: "P95", dataIndex: "p95Ms", width: 100, render: (v: number) => normalizeBusinessP95ForDisplay(v) ? `${fixedNumber(normalizeBusinessP95ForDisplay(v))} ms` : "-" }
                    ]}
                  />
                ) : null}
              </Space>
            </Card>
          ) : null}
          {mixedThresholdRows.length ? (
            <Card size="small" title="验收标准">
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={mixedThresholdRows}
                columns={[
                  { title: "验收项", dataIndex: "label", width: 180 },
                  { title: "类型", dataIndex: "type", width: 90 },
                  { title: "实际值", dataIndex: "value", width: 120, render: (v: number, row: any) => row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                  { title: "阈值", dataIndex: "threshold", width: 120, render: (v: number, row: any) => v <= 0 ? "不限制" : row.type === "P95" ? `${fixedNumber(v)} ms` : `${fixedNumber(v)}%` },
                  { title: "结论", dataIndex: "pass", width: 100, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "通过" : "失败"}</Tag> }
                ]}
              />
            </Card>
          ) : null}
        </>
      ) : (
        <Alert type="info" showIcon message="暂无真实业务场景结果" />
      )}
    </Space>
  );
}
