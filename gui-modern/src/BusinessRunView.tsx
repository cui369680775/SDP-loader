import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Alert, Button, Card, Checkbox, Input, InputNumber, Select, Space, Switch, Table, Tabs, Tag, Typography } from "antd";
import type { AppModel, BusinessInterface } from "./types";
import type { BusinessExecutionJob, RunPhase } from "./runJob";
import { LoadPlanEditor } from "./loadPlanEditor";
import type { ScenarioAssignment, UnifiedLoadStage } from "./loadModel";
import { BusinessScenarioVariableFlowCell, BusinessScenarioVariableFlowExpandedRow } from "./BusinessScenarioVariableFlowView";
import { RunDomainLabel, SectionTitle } from "./AppShellPrimitives";

const { Text } = Typography;

type BusinessWorkStep = "interfaces" | "scenarios" | "execution" | "status";
type BusinessScenario = AppModel["business"]["scenarios"][number];
type BusinessLoadPlan = Parameters<typeof LoadPlanEditor>[0]["value"];

type BusinessOverviewData = {
  total: number;
  successRate: number;
  rps: number;
  downloadMbps: number;
  uploadMbps: number;
};

type BusinessPhaseRow = {
  key: string;
  name: string;
  total: number;
  success: number;
  fail: number;
  rps: number;
};

type BusinessRunViewProps = {
  model: AppModel;
  assetMode: string;
  businessWorkStep: BusinessWorkStep;
  setBusinessWorkStep: (value: BusinessWorkStep) => void;
  patchBusinessConfig: (patch: Partial<AppModel["business"]>) => void;
  businessLoadPlan: BusinessLoadPlan;
  patchBusinessLoadPlan: (value: BusinessLoadPlan) => void;
  businessSelectedScenarioIds: string[];
  orderedBusinessScenarios: AppModel["business"]["scenarios"];
  patchBusinessRunScenarioSelection: (ids: string[]) => void;
  renderStageScenarioPicker: (stage: UnifiedLoadStage, options: Array<{ label: string; value: string }>, fallbackIds: string[], onChange: (assignments: ScenarioAssignment[]) => void) => ReactNode;
  renderAgentAssignmentCard: (title?: string) => ReactNode;
  addBusinessInterface: () => void;
  patchBusinessInterface: (id: string, patch: Partial<BusinessInterface>) => void;
  openBusinessInterfaceEditor: (row: BusinessInterface) => void;
  openBusinessDebug: (row: BusinessInterface) => void;
  removeBusinessInterface: (id: string) => void;
  expandedBusinessScenarioRowKeys: string[];
  setExpandedBusinessScenarioRowKeys: Dispatch<SetStateAction<string[]>>;
  addBusinessScenario: () => void;
  patchBusinessScenario: (id: string, patch: Partial<BusinessScenario>) => void;
  updateBusinessScenarioMode: (id: string, mode: "sequence" | "weighted_random") => void;
  updateBusinessScenarioInterfaces: (id: string, interfaceIds: string[]) => void;
  businessStepWeightTotal: (steps: any[]) => number;
  updateBusinessScenarioStepWeight: (scenarioId: string, interfaceId: string, weight: number) => void;
  setEditingBusinessFlowScenarioId: (id: string) => void;
  removeBusinessScenario: (id: string) => void;
  businessPhase: RunPhase;
  businessJobId: string;
  businessRunning: boolean;
  businessJobs: BusinessExecutionJob[];
  businessSummaryRaw: any;
  businessCurrentPhase: string;
  businessTimingText: string;
  businessOverviewData: BusinessOverviewData;
  businessPhaseRows: BusinessPhaseRow[];
  confirmStartWithReadiness: (title: string, starter: () => Promise<void>) => Promise<void>;
  startBusinessTest: () => Promise<void>;
  stopBusinessTest: () => Promise<void>;
  businessLog: string[];
  onOpenBusinessResult: () => void;
};

function fixedNumber(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

export function BusinessRunView({
  model,
  assetMode,
  businessWorkStep,
  setBusinessWorkStep,
  patchBusinessConfig,
  businessLoadPlan,
  patchBusinessLoadPlan,
  businessSelectedScenarioIds,
  orderedBusinessScenarios,
  patchBusinessRunScenarioSelection,
  renderStageScenarioPicker,
  renderAgentAssignmentCard,
  addBusinessInterface,
  patchBusinessInterface,
  openBusinessInterfaceEditor,
  openBusinessDebug,
  removeBusinessInterface,
  expandedBusinessScenarioRowKeys,
  setExpandedBusinessScenarioRowKeys,
  addBusinessScenario,
  patchBusinessScenario,
  updateBusinessScenarioMode,
  updateBusinessScenarioInterfaces,
  businessStepWeightTotal,
  updateBusinessScenarioStepWeight,
  setEditingBusinessFlowScenarioId,
  removeBusinessScenario,
  businessPhase,
  businessJobId,
  businessRunning,
  businessJobs,
  businessSummaryRaw,
  businessCurrentPhase,
  businessTimingText,
  businessOverviewData,
  businessPhaseRows,
  confirmStartWithReadiness,
  startBusinessTest,
  stopBusinessTest,
  businessLog,
  onOpenBusinessResult
}: BusinessRunViewProps) {
  return (
    <Card
      id="business-test-card"
      size="small"
      title={<SectionTitle title={assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? "业务访问资产" : "业务层访问测试"} help="业务接口库和业务场景库作为可复用资产；业务访问专项和真实业务场景会引用这些资产执行压测。" />}
      extra={assetMode === "none" ? <Switch checked={model.business.enabled} onChange={(enabled) => patchBusinessConfig({ enabled })} /> : null}
    >
      {model.business.enabled || assetMode === "businessInterfaces" || assetMode === "businessScenarios" ? (
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          {assetMode === "none" ? (
            <Tabs
              activeKey={businessWorkStep}
              onChange={(key) => setBusinessWorkStep(key as BusinessWorkStep)}
              items={[
                { key: "execution", label: <RunDomainLabel title="执行配置" desc="负载/上下文/选择" /> },
                { key: "status", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
              ]}
            />
          ) : null}
          {businessWorkStep === "execution" && (
            <>
              <LoadPlanEditor
                value={businessLoadPlan}
                onChange={patchBusinessLoadPlan}
                title="业务访问统一压测模型"
                extra={<Checkbox checked={model.business.insecureTLS} onChange={(event) => patchBusinessConfig({ insecureTLS: event.target.checked })}>跳过业务 TLS 校验</Checkbox>}
                renderFixedDetails={() => <Checkbox.Group value={businessSelectedScenarioIds} options={orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchBusinessRunScenarioSelection(ids as string[])} />}
                renderStageDetails={(stage) => renderStageScenarioPicker(stage, orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id })), businessSelectedScenarioIds, (scenarioAssignments) => patchBusinessLoadPlan({ ...businessLoadPlan, model: "staircase", stages: businessLoadPlan.model === "staircase" ? businessLoadPlan.stages.map((item) => item.id === stage.id ? { ...item, scenarioIds: scenarioAssignments.map((assignment) => assignment.scenarioId), scenarioAssignments } : item) : [] }))}
              />
              {renderAgentAssignmentCard("业务访问 Agent 压测分配")}
              <Space wrap>
                <Button onClick={() => setBusinessWorkStep("scenarios")}>返回场景编排</Button>
                <Button type="primary" onClick={() => setBusinessWorkStep("status")}>下一步：执行状态</Button>
              </Space>
            </>
          )}
          {businessWorkStep === "interfaces" && (
            <>
              <Card size="small" title="业务接口库" extra={<Button size="small" type="primary" onClick={addBusinessInterface}>新增业务接口</Button>}>
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={model.business.interfaces}
                  columns={[
                    { title: "接口ID", dataIndex: "id", width: 170 },
                    { title: "名称", width: 190, render: (_: unknown, row: BusinessInterface) => <Input value={row.name} onChange={(event) => patchBusinessInterface(row.id, { name: event.target.value })} /> },
                    {
                      title: "类型",
                      width: 120,
                      render: (_: unknown, row: BusinessInterface) => <Select value={row.kind} style={{ width: 105 }} options={[{ label: "HTTP", value: "http" }, { label: "下载", value: "download" }, { label: "上传", value: "upload" }]} onChange={(value) => patchBusinessInterface(row.id, { kind: value })} />
                    },
                    {
                      title: "方法",
                      width: 110,
                      render: (_: unknown, row: BusinessInterface) => <Select value={row.method} style={{ width: 95 }} options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))} onChange={(value) => patchBusinessInterface(row.id, { method: value })} />
                    },
                    { title: "业务URL", render: (_: unknown, row: BusinessInterface) => <Input value={row.url} placeholder="https://10.0.0.10/api" onChange={(event) => patchBusinessInterface(row.id, { url: event.target.value })} /> },
                    {
                      title: "校验HTTP",
                      width: 140,
                      render: (_: unknown, row: BusinessInterface) => <Input value={(row.validation?.status_codes || [200]).join(",")} onChange={(event) => patchBusinessInterface(row.id, { validation: { ...(row.validation || {}), status_codes: event.target.value.split(",").map((item) => Number(item.trim())).filter(Boolean) } })} />
                    },
                    {
                      title: "操作",
                      width: 210,
                      render: (_: unknown, row: BusinessInterface) => (
                        <Space>
                          <Button size="small" onClick={() => openBusinessInterfaceEditor(row)}>编辑</Button>
                          <Button size="small" onClick={() => openBusinessDebug(row)}>调试</Button>
                          <Button danger size="small" onClick={() => removeBusinessInterface(row.id)}>删除</Button>
                        </Space>
                      )
                    }
                  ]}
                  scroll={{ x: 1050 }}
                />
              </Card>
              <Space wrap>
                <Button type="primary" onClick={() => setBusinessWorkStep("scenarios")}>下一步：场景编排（查看变量流）</Button>
                {assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("execution")}>直接去执行配置</Button> : null}
              </Space>
            </>
          )}
          {businessWorkStep === "scenarios" && (
            <>
              <Card size="small" title="业务场景编排" extra={<Button size="small" type="primary" onClick={addBusinessScenario}>新增业务场景</Button>}>
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  expandable={{
                    expandedRowKeys: expandedBusinessScenarioRowKeys,
                    onExpandedRowsChange: (keys) => setExpandedBusinessScenarioRowKeys(keys as string[]),
                    expandedRowRender: (row) => <BusinessScenarioVariableFlowExpandedRow scenario={row} interfaces={model.business.interfaces} />
                  }}
                  dataSource={model.business.scenarios}
                  columns={[
                    { title: "场景ID", dataIndex: "id", width: 190 },
                    { title: "名称", width: 200, render: (_: unknown, row: BusinessScenario) => <Input value={row.name} onChange={(event) => patchBusinessScenario(row.id, { name: event.target.value })} /> },
                    {
                      title: "模式",
                      width: 150,
                      render: (_: unknown, row: BusinessScenario) => <Select value={row.mode} style={{ width: 135 }} options={[{ label: "顺序执行", value: "sequence" }, { label: "权重随机", value: "weighted_random" }]} onChange={(value) => updateBusinessScenarioMode(row.id, value)} />
                    },
                    {
                      title: "接口顺序",
                      render: (_: unknown, row: BusinessScenario) => <Select mode="multiple" style={{ width: "100%" }} value={(row.steps || []).map((step) => step.interface_id)} options={model.business.interfaces.map((item) => ({ label: `${item.name} (${item.id})`, value: item.id }))} onChange={(ids) => updateBusinessScenarioInterfaces(row.id, ids)} />
                    },
                    {
                      title: "接口权重",
                      width: 260,
                      render: (_: unknown, row: BusinessScenario) => {
                        if (row.mode !== "weighted_random") return <Text type="secondary">顺序执行时按选择顺序调用</Text>;
                        const total = businessStepWeightTotal(row.steps || []);
                        return (
                          <Space direction="vertical" size={4} style={{ width: "100%" }}>
                            {(row.steps || []).filter((step) => step.enabled !== false).map((step) => {
                              const iface = model.business.interfaces.find((item) => item.id === step.interface_id);
                              return (
                                <Space key={step.interface_id} size={6}>
                                  <Text style={{ width: 100 }} ellipsis>{iface?.name || step.interface_id}</Text>
                                  <InputNumber min={0} max={100} addonAfter="%" value={Number(step.weight || 0)} style={{ width: 120 }} onChange={(value) => updateBusinessScenarioStepWeight(row.id, step.interface_id, Number(value) || 0)} />
                                </Space>
                              );
                            })}
                            <Text type={total === 100 ? "secondary" : "danger"}>合计 {total}/100</Text>
                          </Space>
                        );
                      }
                    },
                    {
                      title: "变量流",
                      width: 300,
                      render: (_: unknown, row: BusinessScenario) => <BusinessScenarioVariableFlowCell scenario={row} interfaces={model.business.interfaces} isRowExpanded={expandedBusinessScenarioRowKeys.includes(row.id)} onToggleRowExpand={(scenarioId) => setExpandedBusinessScenarioRowKeys((prev) => prev.includes(scenarioId) ? prev.filter((key) => key !== scenarioId) : [...prev, scenarioId])} />
                    },
                    {
                      title: "操作",
                      width: 170,
                      render: (_: unknown, row: BusinessScenario) => <Space><Button size="small" onClick={() => setEditingBusinessFlowScenarioId(row.id)}>流程树</Button><Button danger size="small" onClick={() => removeBusinessScenario(row.id)}>删除</Button></Space>
                    }
                  ]}
                  scroll={{ x: 1350 }}
                />
              </Card>
              <Space wrap>
                <Button onClick={() => setBusinessWorkStep("interfaces")}>返回接口与变量</Button>
                {assetMode === "none" ? <Button type="primary" onClick={() => setBusinessWorkStep("execution")}>下一步：执行配置</Button> : null}
                {assetMode === "none" ? <Button onClick={() => setBusinessWorkStep("status")}>跳到执行状态</Button> : null}
              </Space>
            </>
          )}
          {businessWorkStep === "status" && (
            <>
              <Alert
                type={businessPhase === "failed" ? "error" : businessRunning ? "warning" : "success"}
                showIcon
                message={<Space wrap><Text strong>状态: {businessPhase}</Text><Text>业务任务ID: {businessJobId || "-"}</Text><Text>执行模式: {model.run.remoteEnabled ? "远程 Agent" : "本地 Agent"}</Text><Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text></Space>}
              />
              {(businessRunning || businessJobs.length || businessSummaryRaw) ? (
                <Card size="small" title="运行时观测">
                  <Space direction="vertical" style={{ width: "100%" }} size={8}>
                    <Space wrap size={20}>
                      <Text>任务数: <Text strong>{businessJobs.length}</Text></Text>
                      <Text>当前阶段: <Text strong>{businessCurrentPhase}</Text></Text>
                      <Text>计时: <Text strong>{businessJobs.length ? businessTimingText : "未启动"}</Text></Text>
                      <Text>请求数: <Text strong>{businessOverviewData.total || 0}</Text></Text>
                      <Text>成功率: <Text strong>{fixedNumber((businessOverviewData.successRate || 0) * 100)}%</Text></Text>
                      <Text>RPS: <Text strong>{fixedNumber(businessOverviewData.rps)}</Text></Text>
                      <Text>下载: <Text strong>{fixedNumber(businessOverviewData.downloadMbps, 3)} Mbps</Text></Text>
                      <Text>上传: <Text strong>{fixedNumber(businessOverviewData.uploadMbps, 3)} Mbps</Text></Text>
                    </Space>
                    <Table
                      rowKey="jobId"
                      size="small"
                      pagination={false}
                      dataSource={businessJobs}
                      locale={{ emptyText: "启动业务层压测后显示执行端任务状态。" }}
                      columns={[
                        { title: "任务", dataIndex: "label", width: 180 },
                        { title: "任务ID", dataIndex: "jobId", width: 260 },
                        { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                        { title: "场景", dataIndex: "scenarioNames", width: 240, render: (value?: string[]) => (value || []).join(" -> ") || "-" },
                        { title: "并发", dataIndex: "concurrency", width: 90 }
                      ]}
                      scroll={{ x: 980 }}
                    />
                    {businessPhaseRows.length ? <Table rowKey="key" size="small" pagination={false} dataSource={businessPhaseRows} columns={[{ title: "阶段", dataIndex: "name" }, { title: "样本", dataIndex: "total", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "RPS", dataIndex: "rps", width: 90, render: (value: number) => fixedNumber(value) }]} /> : null}
                  </Space>
                </Card>
              ) : null}
              <Space>
                <Button type="primary" onClick={() => confirmStartWithReadiness("业务层压测", startBusinessTest)} loading={businessPhase === "starting"} disabled={businessRunning}>开始业务层压测</Button>
                <Button danger onClick={stopBusinessTest} loading={businessPhase === "stopping"} disabled={!businessRunning || businessPhase === "stopping"}>停止业务层压测</Button>
                <Button onClick={onOpenBusinessResult}>查看业务层结果</Button>
              </Space>
              <Space wrap>
                <Button onClick={() => setBusinessWorkStep("interfaces")}>回到接口与变量</Button>
                <Button onClick={() => setBusinessWorkStep("scenarios")}>回到场景编排</Button>
                <Button onClick={() => setBusinessWorkStep("execution")}>回到执行配置</Button>
              </Space>
              <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly />
            </>
          )}
        </Space>
      ) : <Text type="secondary">关闭。开启后可基于控制层登录上下文独立启动业务层访问测试。</Text>}
    </Card>
  );
}
