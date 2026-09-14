import { Alert, Button, Card, Checkbox, Collapse, Input, InputNumber, Progress, Select, Space, Switch, Table, Tabs, Tag, Tree, Typography } from "antd";
import type { Agent } from "./managerClient";
import type { AppModel, RealBusinessFlowNode, RealBusinessJourneyConfig, RealBusinessScenario, RealBusinessScenarioStep } from "./types";
import type { UnifiedLoadPlan, UnifiedLoadStage } from "./loadModel";
import { LoadPlanEditor } from "./loadPlanEditor";
import { clampPercent, splitConcurrency, type RunPhase } from "./runJob";
import { effectiveRealBusinessSteps } from "./flowModel";
import { FLOW_SCOPE_OPTIONS, findFlowNode, flowTreeData, relocateFlowNode } from "./flowTreeModel";
import { FLOW_NODE_KIND_LABELS, RunDomainLabel, SectionTitle } from "./AppShellPrimitives";
import { RealBusinessJourneyEditor } from "./RealBusinessJourneyEditor";

const { Text } = Typography;

type SelectOption = { label: string; value: string };

type ReadinessRow = {
  key: string;
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

type CompositeWorkStep = "scenario" | "load" | "acceptance" | "status";
type RealBusinessAssignment = AppModel["realBusiness"]["assignments"][number];
type RealBusinessSelectedScenarioRow = {
  scenarioId: string;
  enabled: boolean;
  concurrency: number;
  weight: number;
};

type CompositeScenarioViewProps = {
  model: AppModel;
  compositeWorkStep: CompositeWorkStep;
  setCompositeWorkStep: (value: CompositeWorkStep) => void;
  patchModel: (next: AppModel) => void;
  patchRealBusiness: (patch: Partial<AppModel["realBusiness"]>) => void;
  patchRealBusinessScenario: (scenarioId: string, patch: Partial<RealBusinessScenario>) => void;
  patchRealBusinessJourney: (scenarioId: string, patch: Partial<RealBusinessJourneyConfig>) => void;
  activeRealBusinessScenario?: RealBusinessScenario;
  activeRealBusinessJourney: RealBusinessJourneyConfig;
  activeRealBusinessLegacyFlow: boolean;
  enabledRealBusinessScenarios: AppModel["realBusiness"]["scenarios"];
  realBusinessUnifiedLoadPlan: UnifiedLoadPlan;
  realBusinessAssignmentRows: RealBusinessAssignment[];
  realBusinessSelectedScenarioRows: RealBusinessSelectedScenarioRow[];
  realBusinessPlanSummary: { modelText: string; scenarioText: string; agentText: string; durationSec: number };
  realBusinessLoadIssues: string[];
  realBusinessDependencyIssues: any[];
  realBusinessScenarioPlanRows: any[];
  realBusinessAgentPlanRows: any[];
  realBusinessStagePlanRows: any[];
  realBusinessReadinessRows: ReadinessRow[];
  realBusinessLiveObservation: any;
  realBusinessPlannedDurationSec: number;
  effectiveRealBusinessLoadMode: string;
  realBusinessAllocationMode: "concurrency" | "weight";
  balancedRealBusinessAssignments: (allocationMode?: "concurrency" | "weight", total?: number) => RealBusinessAssignment[];
  patchRealBusinessUnifiedLoadPlan: (plan: UnifiedLoadPlan) => void;
  patchRealBusinessAssignment: (scenarioId: string, patch: Partial<RealBusinessAssignment>) => void;
  addRealBusinessScenario: () => void;
  duplicateRealBusinessScenario: () => void;
  deleteRealBusinessScenario: (scenarioId: string) => void;
  convertLegacyRealBusinessFlow: () => void;
  addRealBusinessFlowNode: (kind: RealBusinessFlowNode["kind"], actionType?: RealBusinessScenarioStep["action"]) => void;
  patchSelectedRealBusinessFlowNode: (patch: Partial<RealBusinessFlowNode>) => void;
  deleteRealBusinessFlowNode: () => void;
  updateRealBusinessFlowJSON: (value: string) => void;
  createEmptyRealBusinessFlow: () => void;
  createOnlineCapacityFlow: () => void;
  selectedRealBusinessFlowNode: string;
  setSelectedRealBusinessFlowNode: (value: string) => void;
  patchMixedScenario: (patch: Partial<AppModel["mixedScenario"]>) => void;
  patchMixedThresholds: (patch: Partial<AppModel["mixedScenario"]["thresholds"]>) => void;
  mixedLogDetailMode: boolean;
  setMixedLogDetailMode: (value: boolean) => void;
  compositePhase: RunPhase;
  compositeRunning: boolean;
  running: boolean;
  tunnelRunning: boolean;
  loadCandidateAgents: Agent[];
  selectedVisibleAgentIds: string[];
  agentWeights: Record<string, number>;
  selectedWeightTotal: number;
  agentDisplayName: (agent: Agent) => string;
  newRealBusinessStep: (action: RealBusinessScenarioStep["action"], index: number) => RealBusinessScenarioStep;
  realBusinessActionOptions: SelectOption[];
  realBusinessJourneyModeOptions: SelectOption[];
  realBusinessPhaseOptions: SelectOption[];
  realBusinessRunModeOptions: SelectOption[];
  realBusinessStepTypeLabels: Record<string, string>;
  formatDurationSec: (value: unknown) => string;
  fixedNumber: (value: unknown, digits?: number) => string;
  compositeLog: string[];
  confirmStartWithReadiness: (title: string, starter: () => Promise<void>, readinessRows?: ReadinessRow[]) => Promise<void>;
  startCompositeScenario: () => Promise<void>;
  stopCompositeScenario: () => Promise<void>;
  onOpenResult: () => void;
};

export function CompositeScenarioView({
  model,
  compositeWorkStep,
  setCompositeWorkStep,
  patchModel,
  patchRealBusiness,
  patchRealBusinessScenario,
  patchRealBusinessJourney,
  activeRealBusinessScenario,
  activeRealBusinessJourney,
  activeRealBusinessLegacyFlow,
  enabledRealBusinessScenarios,
  realBusinessUnifiedLoadPlan,
  realBusinessAssignmentRows,
  realBusinessSelectedScenarioRows,
  realBusinessPlanSummary,
  realBusinessLoadIssues,
  realBusinessDependencyIssues,
  realBusinessScenarioPlanRows,
  realBusinessAgentPlanRows,
  realBusinessStagePlanRows,
  realBusinessReadinessRows,
  realBusinessLiveObservation,
  realBusinessPlannedDurationSec,
  effectiveRealBusinessLoadMode,
  realBusinessAllocationMode,
  balancedRealBusinessAssignments,
  patchRealBusinessUnifiedLoadPlan,
  patchRealBusinessAssignment,
  addRealBusinessScenario,
  duplicateRealBusinessScenario,
  deleteRealBusinessScenario,
  convertLegacyRealBusinessFlow,
  addRealBusinessFlowNode,
  patchSelectedRealBusinessFlowNode,
  deleteRealBusinessFlowNode,
  updateRealBusinessFlowJSON,
  createEmptyRealBusinessFlow,
  createOnlineCapacityFlow,
  selectedRealBusinessFlowNode,
  setSelectedRealBusinessFlowNode,
  patchMixedScenario,
  patchMixedThresholds,
  mixedLogDetailMode,
  setMixedLogDetailMode,
  compositePhase,
  compositeRunning,
  running,
  tunnelRunning,
  loadCandidateAgents,
  selectedVisibleAgentIds,
  agentWeights,
  selectedWeightTotal,
  agentDisplayName,
  newRealBusinessStep,
  realBusinessActionOptions,
  realBusinessJourneyModeOptions,
  realBusinessPhaseOptions,
  realBusinessRunModeOptions,
  realBusinessStepTypeLabels,
  formatDurationSec,
  fixedNumber,
  compositeLog,
  confirmStartWithReadiness,
  startCompositeScenario,
  stopCompositeScenario,
  onOpenResult
}: CompositeScenarioViewProps) {
  return (
    <Card
      size="small"
      title={<SectionTitle title="真实业务仿真压测" help="面向业务场景配置：选择虚拟用户要完成的动作链、压测模型、场景组合和验收标准。控制层、客户端、业务访问和清理动作都作为场景节点按顺序或调度策略执行。" />}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Tabs
          activeKey={compositeWorkStep}
          onChange={(key) => setCompositeWorkStep(key as CompositeWorkStep)}
          items={[
            { key: "scenario", label: <RunDomainLabel title="业务场景" desc="用户要做什么" /> },
            { key: "load", label: <RunDomainLabel title="压测模型" desc="多少用户跑多久" /> },
            { key: "acceptance", label: <RunDomainLabel title="验收标准" desc="什么算通过" /> },
            { key: "status", label: <RunDomainLabel title="执行" desc="启动/停止/日志" /> }
          ]}
        />
        {compositeWorkStep === "scenario" && (
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap align="center">
              <Button size="small" onClick={addRealBusinessScenario}>新增场景</Button>
              <Button size="small" onClick={duplicateRealBusinessScenario} disabled={!activeRealBusinessScenario}>复制场景</Button>
              <Button size="small" danger onClick={() => activeRealBusinessScenario && deleteRealBusinessScenario(activeRealBusinessScenario.id)} disabled={!activeRealBusinessScenario || model.realBusiness.scenarios.length <= 1}>删除场景</Button>
            </Space>
            <Space wrap align="start">
              <Select
                style={{ width: 280 }}
                value={activeRealBusinessScenario?.id}
                options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                onChange={(v) => patchRealBusiness({ activeScenarioId: v })}
              />
              <Input
                addonBefore="场景名称"
                style={{ width: 360 }}
                value={activeRealBusinessScenario?.name}
                onChange={(e) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { name: e.target.value })}
              />
              <Select
                style={{ width: 180 }}
                value={activeRealBusinessScenario?.mode || "transactional"}
                options={realBusinessJourneyModeOptions}
                onChange={(v) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { mode: v as RealBusinessScenario["mode"] })}
              />
              <Checkbox
                checked={Boolean(activeRealBusinessScenario?.enabled)}
                onChange={(e) => activeRealBusinessScenario && patchRealBusinessScenario(activeRealBusinessScenario.id, { enabled: e.target.checked })}
              >
                参与压测
              </Checkbox>
            </Space>
            <Card size="small" title="用户旅程编排">
              <RealBusinessJourneyEditor
                journey={activeRealBusinessJourney}
                legacyFlow={activeRealBusinessLegacyFlow}
                onPatchJourney={(patch) => activeRealBusinessScenario && patchRealBusinessJourney(activeRealBusinessScenario.id, patch)}
                onConvertLegacyFlow={convertLegacyRealBusinessFlow}
                controlScenarioOptions={model.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                businessScenarioOptions={model.business.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                modelScenarios={model.scenarios}
                modelBusinessScenarios={model.business.scenarios}
                cleanupPolicy={model.realBusiness.cleanupPolicy}
                onPatchCleanupPolicy={(cleanupPolicy) => patchRealBusiness({ cleanupPolicy })}
              />
            </Card>
            <Collapse
              size="small"
              items={[{
                key: "advanced-flow",
                label: "高级流程树（兼容旧版场景）",
                children: (
                  <Card size="small" title="流程树编排">
                    {activeRealBusinessScenario?.flow ? (
                      <>
                        <Text type="secondary">当前流程：{activeRealBusinessScenario.flow.name}</Text>
                        <div className="flow-editor-layout">
                          <section className="flow-editor-palette" aria-label="组件库">
                            <Text strong>组件库</Text>
                            <Text type="secondary">直接选择动作插入当前节点，或把组件拖到流程区。</Text>
                            <Select placeholder="选择并插入动作" options={realBusinessActionOptions} onChange={(value) => addRealBusinessFlowNode("action", value as RealBusinessScenarioStep["action"])} />
                            {(["once", "loop", "random", "condition", "wait", "cleanup"] as RealBusinessFlowNode["kind"][]).map((kind) => <Button key={kind} className="flow-palette-item" draggable onDragStart={(event) => event.dataTransfer.setData("flow-kind", kind)} onClick={() => addRealBusinessFlowNode(kind)}>{FLOW_NODE_KIND_LABELS[kind]}</Button>)}
                          </section>
                          <section className="flow-editor-tree" aria-label="流程树" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const kind = event.dataTransfer.getData("flow-kind") as RealBusinessFlowNode["kind"]; if (kind) addRealBusinessFlowNode(kind); }}>
                            <Text strong>流程结构</Text>
                            <Text type="secondary">节点可拖动排序，拖到循环、条件等容器可建立嵌套。</Text>
                            <Tree defaultExpandAll blockNode draggable selectedKeys={selectedRealBusinessFlowNode ? [selectedRealBusinessFlowNode] : []} onSelect={(keys) => setSelectedRealBusinessFlowNode(String(keys[0] || ""))} onDrop={(info: any) => { const dropPos = Number(String(info.node.pos).split("-").pop()); patchRealBusinessScenario(activeRealBusinessScenario.id, { flow: relocateFlowNode(activeRealBusinessScenario.flow!, String(info.dragNode.key), String(info.node.key), !info.dropToGap, info.dropPosition > dropPos) }); setSelectedRealBusinessFlowNode(String(info.dragNode.key)); }} treeData={flowTreeData(activeRealBusinessScenario.flow, FLOW_NODE_KIND_LABELS)} />
                          </section>
                          {(() => {
                            const selected = findFlowNode(activeRealBusinessScenario.flow, selectedRealBusinessFlowNode);
                            return <section className="flow-editor-properties" aria-label="节点属性">
                              <Text strong>节点属性</Text>
                              {selected ? <Space direction="vertical" style={{ width: "100%" }} size={8}>
                                {selected.kind !== "action" ? <Input addonBefore="名称" value={selected.name} onChange={(event) => patchSelectedRealBusinessFlowNode({ name: event.target.value })} placeholder="节点名称" /> : null}
                                <Text type="secondary">节点类型：{FLOW_NODE_KIND_LABELS[selected.kind]}</Text>
                                <Text type="secondary">作用域：{selected.scope === "client" ? "客户端级" : selected.scope === "job" ? "任务级" : "用户级"}</Text>
                                <Select value={selected.scope || "user"} options={FLOW_SCOPE_OPTIONS} onChange={(scope) => patchSelectedRealBusinessFlowNode({ scope })} />
                                <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => patchSelectedRealBusinessFlowNode({ enabled })} />
                                {selected.kind === "action" ? <Select
                                  value={(selected.action as RealBusinessScenarioStep | undefined)?.action}
                                  options={realBusinessActionOptions}
                                  placeholder="选择动作类型"
                                  onChange={(action) => {
                                    const nextAction = newRealBusinessStep(action as RealBusinessScenarioStep["action"], 0);
                                    patchSelectedRealBusinessFlowNode({ name: nextAction.name, action: nextAction });
                                  }}
                                /> : null}
                                {selected.kind === "action" && (selected.action as RealBusinessScenarioStep | undefined) ? (() => {
                                  const action = selected.action as RealBusinessScenarioStep;
                                  const intervalMode = action.runMode === "interval";
                                  return <>
                                    <Select
                                      value={action.runMode || "once"}
                                      options={[{ label: "仅执行一次", value: "once" }, { label: "按周期执行", value: "interval" }, { label: "持续执行", value: "continuous" }, { label: "退出时执行", value: "on_exit" }]}
                                      onChange={(runMode) => patchSelectedRealBusinessFlowNode({ action: { ...action, runMode: runMode as RealBusinessScenarioStep["runMode"] } })}
                                    />
                                    {intervalMode ? <InputNumber addonBefore="执行间隔" addonAfter="秒" min={1} value={action.schedule?.intervalSec || action.config.intervalSec || 15} onChange={(intervalSec) => patchSelectedRealBusinessFlowNode({ action: { ...action, schedule: { ...action.schedule, intervalSec: Number(intervalSec || 1), stopWhen: action.schedule?.stopWhen || "journey_end" }, config: { ...action.config, intervalSec: Number(intervalSec || 1) } } })} /> : null}
                                    <Select mode="tags" tokenSeparators={[","]} value={action.inputVars || []} placeholder="输入变量：token、clientReady" onChange={(inputVars) => patchSelectedRealBusinessFlowNode({ action: { ...action, inputVars } })} />
                                    <Select mode="tags" tokenSeparators={[","]} value={action.outputVars || []} placeholder="输出变量：同名变量会覆盖，其他变量保留" onChange={(outputVars) => patchSelectedRealBusinessFlowNode({ action: { ...action, outputVars } })} />
                                    <Text type="secondary">变量在同一虚拟用户流程中持续保存；只有动作显式产出同名变量时才会覆盖。</Text>
                                  </>;
                                })() : null}
                                {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} onChange={(event) => patchSelectedRealBusinessFlowNode({ condition: event.target.value })} placeholder="变量名 == 值" /> : null}
                                {selected.kind === "wait" ? <InputNumber min={0} value={selected.waitSec || 0} onChange={(waitSec) => patchSelectedRealBusinessFlowNode({ waitSec: Number(waitSec || 0) })} addonAfter="秒" /> : null}
                                {selected.kind === "loop" ? <InputNumber min={1} value={selected.loop?.count || 1} onChange={(count) => patchSelectedRealBusinessFlowNode({ loop: { ...selected.loop, count: Number(count || 1) } })} addonAfter="轮" /> : null}
                                {selected.id !== activeRealBusinessScenario.flow.id ? <Button danger onClick={deleteRealBusinessFlowNode}>删除当前节点</Button> : null}
                              </Space> : <Text type="secondary">从左侧选择一个节点以编辑属性。</Text>}
                            </section>;
                          })()}
                        </div>
                        <Collapse
                          className="flow-json-collapse"
                          size="small"
                          items={[{ key: "json", label: "高级配置（JSON）", children: <Input.TextArea key={activeRealBusinessScenario.flow.id} autoSize={{ minRows: 12, maxRows: 28 }} defaultValue={JSON.stringify(activeRealBusinessScenario.flow, null, 2)} onBlur={(event) => updateRealBusinessFlowJSON(event.target.value)} /> }]}
                        />
                      </>
                    ) : (
                      <Space direction="vertical" style={{ width: "100%" }} size={8}>
                        <Text type="secondary">流程树是高级自定义编排入口，可组合动作、循环、随机分支、条件、等待和清理节点。</Text>
                        <Space wrap>
                          <Button type="primary" onClick={createEmptyRealBusinessFlow} disabled={!activeRealBusinessScenario}>新建流程树</Button>
                          <Button onClick={createOnlineCapacityFlow} disabled={!activeRealBusinessScenario}>在线保持容量预设</Button>
                        </Space>
                      </Space>
                    )}
                  </Card>
                )
              }]}
            />
          </Space>
        )}
        {compositeWorkStep === "load" && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <LoadPlanEditor
              value={realBusinessUnifiedLoadPlan}
              onChange={patchRealBusinessUnifiedLoadPlan}
              title="真实业务场景统一压测模型"
              renderFixedDetails={() => <Checkbox.Group value={realBusinessAssignmentRows.filter((item) => item.enabled).map((item) => item.scenarioId)} options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(values) => { const ids = values as string[]; const allocations = splitConcurrency(Math.max(1, model.realBusiness.totalConcurrency), ids.map(() => 1)); patchRealBusiness({ assignments: model.realBusiness.scenarios.map((scenario) => { const index = ids.indexOf(scenario.id); return { scenarioId: scenario.id, enabled: index >= 0, concurrency: index >= 0 ? allocations[index] : 0, weight: index >= 0 ? Math.round(100 / Math.max(1, ids.length)) : 0 }; }) }); }} />}
              renderStageDetails={(stage: UnifiedLoadStage) => {
                const sourceStage = model.realBusiness.stages.find((item) => item.id === stage.id);
                const assignments = sourceStage?.assignments || [];
                const selectedIds = assignments.filter((item) => item.enabled).map((item) => item.scenarioId);
                const setStageScenarios = (ids: string[]) => {
                  const weights = splitConcurrency(100, ids.map(() => 1));
                  const concurrency = splitConcurrency(Math.max(1, stage.targetConcurrency), ids.map(() => 1));
                  patchRealBusiness({
                    stages: model.realBusiness.stages.map((item) => item.id !== stage.id ? item : {
                      ...item,
                      assignments: model.realBusiness.scenarios.map((scenario) => {
                        const index = ids.indexOf(scenario.id);
                        return { scenarioId: scenario.id, enabled: index >= 0, concurrency: index >= 0 ? concurrency[index] : 0, weight: index >= 0 ? weights[index] : 0 };
                      })
                    })
                  });
                };
                return (
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <Checkbox.Group value={selectedIds} options={model.realBusiness.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => setStageScenarios(ids as string[])} />
                    {assignments.filter((item) => item.enabled).map((assignment) => {
                      const scenario = model.realBusiness.scenarios.find((item) => item.id === assignment.scenarioId);
                      return <Space key={assignment.scenarioId} size={4}><Text type="secondary">{scenario?.name || assignment.scenarioId}</Text><InputNumber addonBefore="权重" addonAfter="%" min={0} max={100} value={assignment.weight} onChange={(value) => patchRealBusiness({ stages: model.realBusiness.stages.map((item) => item.id !== stage.id ? item : { ...item, assignments: item.assignments.map((current) => current.scenarioId === assignment.scenarioId ? { ...current, weight: Number(value) || 0 } : current) }) })} /></Space>;
                    })}
                  </Space>
                );
              }}
            />
            <Card size="small" title="压测模型" style={{ display: "none" }}>
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap>
                  <Select
                    style={{ width: 180 }}
                    value={effectiveRealBusinessLoadMode as "fixed" | "staircase"}
                    options={[{ label: "固定并发", value: "fixed" }, { label: "阶梯压测", value: "staircase" }]}
                    onChange={(v: "fixed" | "staircase") => {
                      const assignments = v === "fixed" ? balancedRealBusinessAssignments(realBusinessAllocationMode) : model.realBusiness.assignments;
                      patchRealBusiness({ loadMode: v, assignments, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), profile: v, totalConcurrency: model.realBusiness.totalConcurrency, durationSec: realBusinessPlannedDurationSec, assignments, stages: model.realBusiness.stages } });
                    }}
                  />
                  {effectiveRealBusinessLoadMode !== "staircase" ? <InputNumber addonBefore="真实并发用户" min={1} value={model.realBusiness.totalConcurrency} style={{ width: 210 }} onChange={(v) => { const total = Number(v) || 1; const assignments = realBusinessAllocationMode === "concurrency" ? balancedRealBusinessAssignments("concurrency", total) : model.realBusiness.assignments; patchRealBusiness({ totalConcurrency: total, assignments, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), totalConcurrency: total, assignments } }); }} /> : null}
                  {effectiveRealBusinessLoadMode === "fixed" ? <InputNumber addonBefore="持续时间" addonAfter="秒" min={1} value={model.realBusiness.steadySec} style={{ width: 190 }} onChange={(v) => { const steadySec = Number(v) || 1; patchRealBusiness({ steadySec, rampUpSec: 0, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), durationSec: steadySec, rampUpSec: 0 } }); }} /> : null}
                </Space>
                {effectiveRealBusinessLoadMode === "staircase" ? (
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    dataSource={model.realBusiness.stages || []}
                    columns={[
                      { title: "阶段", dataIndex: "name", width: 160, render: (v: string, stage: any) => <Input value={v} onChange={(e) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, name: e.target.value } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages } }); }} /> },
                      { title: "时长(s)", dataIndex: "durationSec", width: 130, render: (v: number, stage: any) => <InputNumber min={1} value={v} onChange={(next) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, durationSec: Number(next) || 1 } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages } }); }} /> },
                      { title: "并发", dataIndex: "concurrency", width: 130, render: (v: number, stage: any) => <InputNumber min={1} value={v} onChange={(next) => { const stages = model.realBusiness.stages.map((item) => item.id === stage.id ? { ...item, concurrency: Number(next) || 1 } : item); patchRealBusiness({ stages, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), stages, totalConcurrency: Math.max(...stages.map((item) => Number(item.concurrency || 0)), model.realBusiness.totalConcurrency) } }); }} /> },
                      { title: "场景分配", render: (_: unknown, stage: any) => (stage.assignments || []).filter((item: any) => item.enabled).map((item: any) => `${model.realBusiness.scenarios.find((scenario) => scenario.id === item.scenarioId)?.name || item.scenarioId}:${item.weight || item.concurrency || 0}${item.weight ? "%" : "并发"}`).join("，") || "沿用场景组合配置" }
                    ]}
                  />
                ) : (
                  <Space direction="vertical" style={{ width: "100%" }} size={10}>
                    <Space wrap>
                      <Text>场景组合方式</Text>
                      <Select
                        style={{ width: 180 }}
                        value={realBusinessAllocationMode}
                        options={[{ label: "固定并发分配", value: "concurrency" }, { label: "权重分配", value: "weight" }]}
                        onChange={(v) => {
                          const assignments = balancedRealBusinessAssignments(v);
                          patchRealBusiness({ scenarioAllocationMode: v, assignments, loadPlan: { ...(model.realBusiness.loadPlan || {} as NonNullable<AppModel["realBusiness"]["loadPlan"]>), mixMode: v === "weight" ? "weighted" : "fixed_concurrency", assignments } });
                        }}
                      />
                    </Space>
                    <Table
                      size="small"
                      rowKey="scenarioId"
                      pagination={false}
                      dataSource={realBusinessAssignmentRows}
                      columns={[
                        { title: "参与", width: 72, render: (_: unknown, row: RealBusinessAssignment) => <Switch size="small" checked={row.enabled} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { enabled: v })} /> },
                        { title: "业务场景", render: (_: unknown, row: RealBusinessAssignment) => model.realBusiness.scenarios.find((item) => item.id === row.scenarioId)?.name || row.scenarioId },
                        ...(realBusinessAllocationMode === "concurrency" ? [{
                          title: "固定并发",
                          width: 180,
                          render: (_: unknown, row: RealBusinessAssignment) => (
                            <InputNumber min={0} disabled={!row.enabled} value={row.concurrency} style={{ width: 150 }} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { concurrency: Number(v) || 0 })} />
                          )
                        }] : [{
                          title: "权重",
                          width: 180,
                          render: (_: unknown, row: RealBusinessAssignment) => (
                            <InputNumber min={0} max={100} addonAfter="%" disabled={!row.enabled} value={row.weight} style={{ width: 150 }} onChange={(v) => patchRealBusinessAssignment(row.scenarioId, { weight: Number(v) || 0 })} />
                          )
                        }])
                      ]}
                    />
                  </Space>
                )}
                <Space wrap>
                  <Select style={{ width: 160 }} value={model.realBusiness.businessRpsMode} options={[{ label: "每用户RPS", value: "per_user" }, { label: "总RPS", value: "total" }]} onChange={(v) => patchRealBusiness({ businessRpsMode: v })} />
                  <InputNumber addonBefore="业务RPS" min={0} step={0.1} value={model.realBusiness.businessRps} style={{ width: 180 }} onChange={(v) => patchRealBusiness({ businessRps: Number(v) || 0 })} />
                  <Checkbox checked={model.realBusiness.keepAlive} onChange={(e) => patchRealBusiness({ keepAlive: e.target.checked })}>复用业务连接</Checkbox>
                </Space>
              </Space>
            </Card>
            <Card size="small" title="执行 Agent 分配">
              {model.run.remoteEnabled ? (
                <>
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={loadCandidateAgents}
                    columns={[
                      {
                        title: "选择",
                        width: 72,
                        render: (_: unknown, agent: Agent) => (
                          <Checkbox
                            checked={selectedVisibleAgentIds.includes(agent.id)}
                            onChange={(e) => {
                              const nextIds = e.target.checked ? Array.from(new Set([...selectedVisibleAgentIds, agent.id])) : selectedVisibleAgentIds.filter((id) => id !== agent.id);
                              const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
                              const nextWeights: Record<string, number> = {};
                              nextIds.forEach((id, index) => { nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg; });
                              patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
                            }}
                          />
                        )
                      },
                      { title: "Agent", width: 180, render: (_: unknown, agent: Agent) => agentDisplayName(agent) },
                      { title: "状态", width: 100, render: (_: unknown, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
                      { title: "分压权重", width: 160, render: (_: unknown, agent: Agent) => <InputNumber min={0} max={100} addonAfter="%" disabled={!selectedVisibleAgentIds.includes(agent.id)} value={clampPercent(agentWeights[agent.id] || 0)} onChange={(v) => patchModel({ ...model, run: { ...model.run, agentWeights: { ...agentWeights, [agent.id]: clampPercent(Number(v) || 0) } } })} /> }
                    ]}
                  />
                  <Text type={selectedWeightTotal === 100 ? "secondary" : "danger"}>Agent 分压总和: {selectedWeightTotal}%</Text>
                </>
              ) : <Alert type="info" showIcon message="当前为本地执行；开启远程执行后可在这里选择多 Agent 并配置分压权重。" />}
            </Card>
            <Alert
              type={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "error" : "success"}
              showIcon
              message={realBusinessLoadIssues.length || realBusinessDependencyIssues.length ? "执行计划需要调整" : "本轮执行计划"}
              description={realBusinessLoadIssues.length ? realBusinessLoadIssues.join("；") : realBusinessDependencyIssues.length ? `存在 ${realBusinessDependencyIssues.length} 个变量依赖问题，请回到业务场景页处理。` : `模型=${realBusinessPlanSummary.modelText}；场景=${realBusinessPlanSummary.scenarioText}；Agent=${realBusinessPlanSummary.agentText}；计划时长=${formatDurationSec(realBusinessPlanSummary.durationSec)}`}
            />
            <Card size="small" title="执行计划预览">
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={realBusinessScenarioPlanRows}
                  columns={[
                    { title: "业务场景", dataIndex: "name" },
                    { title: "动作数", dataIndex: "stepCount", width: 90 },
                    { title: "分配方式", dataIndex: "mode", width: 100 },
                    { title: "并发", dataIndex: "concurrency", width: 90, render: (v: number, row: any) => row.mode === "并发" ? v : "-" },
                    { title: "权重", dataIndex: "weight", width: 90, render: (v: number, row: any) => row.mode === "权重" ? `${v}%` : "-" },
                    { title: "依赖问题", dataIndex: "dependencies", width: 100, render: (v: number) => <Tag color={v > 0 ? "red" : "green"}>{v}</Tag> },
                    { title: "动作链", dataIndex: "steps", ellipsis: true }
                  ]}
                />
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={realBusinessStagePlanRows}
                  columns={[
                    { title: "阶段", dataIndex: "name", width: 140 },
                    { title: "时长", dataIndex: "durationSec", width: 100, render: (v: number) => formatDurationSec(v) },
                    { title: "并发", dataIndex: "concurrency", width: 90 },
                    { title: "场景分配", dataIndex: "assignments", ellipsis: true }
                  ]}
                />
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={realBusinessAgentPlanRows}
                  columns={[
                    { title: "Agent", dataIndex: "agent" },
                    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <Tag color={v === "online" || v === "local" ? "green" : "orange"}>{v}</Tag> },
                    { title: "版本", dataIndex: "version", width: 100 },
                    { title: "权重", dataIndex: "weight", width: 80, render: (v: number) => `${v}%` },
                    { title: "计划并发", dataIndex: "concurrency", width: 100 },
                    { title: "CPU", dataIndex: "cpu", width: 70, render: (v: number) => v || "-" },
                    { title: "运行任务", dataIndex: "jobsRunning", width: 90, render: (v: number) => <Tag color={v > 0 ? "orange" : "green"}>{v}</Tag> },
                    { title: "namespace", dataIndex: "namespaceMode", width: 110, render: (v: boolean) => <Tag color={v ? "green" : "red"}>{v ? "就绪" : "异常"}</Tag> },
                    { title: "ip/wg", width: 100, render: (_: unknown, row: any) => <Tag color={row.ipReady && row.wgReady ? "green" : "red"}>{row.ipReady && row.wgReady ? "就绪" : "异常"}</Tag> }
                  ]}
                />
              </Space>
            </Card>
          </Space>
        )}
        {compositeWorkStep === "acceptance" && (
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap>
              <Switch checked={model.mixedScenario.autoStopEnabled} onChange={(v) => patchMixedScenario({ autoStopEnabled: v })} />
              <Text>不满足验收标准时标记失败</Text>
            </Space>
            <Space wrap>
              <InputNumber addonBefore="登录失败率" addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxLoginErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxLoginErrorRate: Number(v) || 0 })} />
              <InputNumber addonBefore="上线失败率" addonAfter="%" min={0} value={model.mixedScenario.thresholds.maxTunnelErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxTunnelErrorRate: Number(v) || 0 })} />
              <InputNumber addonBefore="业务失败率" addonAfter="%" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessErrorRate} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxBusinessErrorRate: Number(v) || 0 })} />
              <InputNumber addonBefore="在线保持失败率" addonAfter="%" min={0} disabled={!model.mixedScenario.refreshTokenEnabled} value={model.mixedScenario.thresholds.maxRefreshErrorRate} style={{ width: 210 }} onChange={(v) => patchMixedThresholds({ maxRefreshErrorRate: Number(v) || 0 })} />
            </Space>
            <Space wrap>
              <InputNumber addonBefore="登录P95(ms)" min={0} value={model.mixedScenario.thresholds.maxLoginP95Ms} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxLoginP95Ms: Number(v) || 0 })} />
              <InputNumber addonBefore="上线P95(ms)" min={0} value={model.mixedScenario.thresholds.maxTunnelReadyP95Ms} style={{ width: 200 }} onChange={(v) => patchMixedThresholds({ maxTunnelReadyP95Ms: Number(v) || 0 })} />
              <InputNumber addonBefore="业务P95(ms)" min={0} disabled={!model.mixedScenario.businessEnabled} value={model.mixedScenario.thresholds.maxBusinessP95Ms} style={{ width: 190 }} onChange={(v) => patchMixedThresholds({ maxBusinessP95Ms: Number(v) || 0 })} />
            </Space>
            <Space wrap>
              <Select style={{ width: 180 }} value={model.realBusiness.cleanupPolicy} options={[{ label: "结束后总是清理", value: "always" }, { label: "成功后清理", value: "on_success" }, { label: "手动清理", value: "manual" }]} onChange={(v) => patchRealBusiness({ cleanupPolicy: v })} />
              <InputNumber addonBefore="失败样本" min={1} value={model.realBusiness.failureSampleLimit} style={{ width: 180 }} onChange={(v) => patchRealBusiness({ failureSampleLimit: Number(v) || 1 })} />
              <InputNumber addonBefore="Ready预检用户" min={1} max={Math.max(1, model.realBusiness.totalConcurrency || 1)} value={model.realBusiness.readyPreflightUsers || 10} style={{ width: 210 }} onChange={(v) => patchRealBusiness({ readyPreflightUsers: Number(v) || 10 })} />
              <Select style={{ width: 180 }} value={model.realBusiness.observationMode || "formal"} options={[{ label: "正式观测", value: "formal" }, { label: "采样诊断", value: "sampled" }, { label: "详细Debug", value: "debug" }]} onChange={(v) => patchRealBusiness({ observationMode: v })} />
            </Space>
          </Space>
        )}
        {compositeWorkStep === "status" && (
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Alert
              type={compositePhase === "failed" ? "error" : compositeRunning ? "warning" : compositePhase === "done" ? "success" : "info"}
              showIcon
              message={
                <Space wrap>
                  <Text strong>业务场景状态: {compositePhase}</Text>
                  <Text>真实用户并发: {model.realBusiness.totalConcurrency}</Text>
                  <Text>执行场景数: {(realBusinessLiveObservation?.selectedScenarioNames || []).length || realBusinessSelectedScenarioRows.length}</Text>
                  <Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text>
                  <Space size={8}>
                    <Text>日志模式</Text>
                    <Switch checked={mixedLogDetailMode} onChange={setMixedLogDetailMode} />
                    <Text type="secondary">{mixedLogDetailMode ? "详细" : "简洁"}</Text>
                  </Space>
                </Space>
              }
            />
            {realBusinessLiveObservation ? (
              <Card size="small" title="运行时观测">
                <Space direction="vertical" style={{ width: "100%" }} size={8}>
                  <Space wrap size={20}>
                    <Text>计划并发: <Text strong>{realBusinessLiveObservation?.configuredConcurrency || 0}</Text></Text>
                    <Text>活跃线程: <Text strong>{realBusinessLiveObservation?.activeWorkers || 0}</Text></Text>
                    <Text>在线有效: <Text strong>{realBusinessLiveObservation?.onlineEffective || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.onlineRate || 0)}%</Text>
                    <Text>Ready客户端: <Text strong>{realBusinessLiveObservation?.readyClients || 0}</Text> / {fixedNumber(realBusinessLiveObservation?.readyRate || 0)}%</Text>
                    <Text>累计场景: <Text strong>{realBusinessLiveObservation?.journeyAttempts || 0}</Text></Text>
                    <Text>失败场景: <Text strong type={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "danger" : undefined}>{realBusinessLiveObservation?.failedJourneys || 0}</Text></Text>
                    <Text>业务RPS: <Text strong>{fixedNumber(realBusinessLiveObservation?.businessRps || 0)}</Text></Text>
                    <Text>当前阶段: <Text strong>{realBusinessLiveObservation?.currentStage || "-"}</Text></Text>
                    <Text>剩余: <Text strong>{formatDurationSec(realBusinessLiveObservation?.remainingSec || 0)}</Text></Text>
                  </Space>
                  <Progress percent={(realBusinessLiveObservation?.plannedSec || 0) > 0 ? Math.min(100, Number((((realBusinessLiveObservation?.elapsedSec || 0) / (realBusinessLiveObservation?.plannedSec || 1) * 100).toFixed(1)))) : 0} status={(realBusinessLiveObservation?.failedJourneys || 0) > 0 ? "exception" : "active"} />
                  <Table
                    size="small"
                    rowKey="key"
                    pagination={false}
                    dataSource={realBusinessLiveObservation?.userStateRows || []}
                    columns={[
                      { title: "用户状态", dataIndex: "name", width: 140 },
                      { title: "数量", dataIndex: "value", width: 100, render: (v: number, row: any) => <Text strong type={row.key === "failed" && v > 0 ? "danger" : undefined}>{v}</Text> },
                      { title: "占比", width: 120, render: (_: unknown, row: any) => `${fixedNumber((Number(row.value || 0) / Math.max(1, Number(realBusinessLiveObservation?.configuredConcurrency || 1))) * 100)}%` },
                      { title: "口径", render: (_: unknown, row: any) => {
                        const details: Record<string, string> = {
                          pending: "已分配但尚未开始执行的虚拟用户。",
                          initializing: "已启动但尚未完成控制层与隧道 Ready 的虚拟用户。",
                          ready: "客户端隧道已 Ready 的虚拟用户。",
                          online: "登录/策略/隧道/refresh 条件满足的在线有效用户。",
                          business_running: "正在执行业务访问动作的虚拟用户。",
                          cleanup: "正在执行退出或资源清理的虚拟用户。",
                          done: "场景完成并退出统计的虚拟用户。",
                          failed: "任一关键动作失败后计入失败的虚拟用户。"
                        };
                        return details[row.key] || "-";
                      } }
                    ]}
                  />
                  <Table
                    size="small"
                    rowKey="key"
                    pagination={false}
                    dataSource={realBusinessLiveObservation?.stageRows || []}
                    columns={[
                      { title: "动作节点", dataIndex: "name", width: 180 },
                      { title: "生命周期", dataIndex: "phase", width: 110, render: (v: string) => realBusinessPhaseOptions.find((item) => item.value === v)?.label || v || "-" },
                      { title: "执行策略", dataIndex: "runMode", width: 110, render: (v: string) => realBusinessRunModeOptions.find((item) => item.value === v)?.label || v || "-" },
                      { title: "底层阶段", dataIndex: "stage", width: 110 },
                      { title: "成功", dataIndex: "success", width: 90 },
                      { title: "失败", dataIndex: "fail", width: 90, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                      { title: "跳过", dataIndex: "skipped", width: 90 },
                      { title: "定位信息", dataIndex: "reason", ellipsis: true, render: (v: string) => v || "-" }
                    ]}
                  />
                  {realBusinessLiveObservation?.actionMetricRows?.length ? (
                    <Table
                      size="small"
                      rowKey="key"
                      pagination={false}
                      dataSource={realBusinessLiveObservation.actionMetricRows}
                      columns={[
                        { title: "动作指标", dataIndex: "name", width: 180 },
                        { title: "类型", dataIndex: "type", width: 90, render: (v: string) => realBusinessStepTypeLabels[v] || v || "-" },
                        { title: "样本", dataIndex: "samples", width: 80 },
                        { title: "成功", dataIndex: "success", width: 80 },
                        { title: "失败", dataIndex: "fail", width: 80, render: (v: number) => <Text type={v > 0 ? "danger" : undefined}>{v}</Text> },
                        { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "Avg(ms)", dataIndex: "avgMs", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P95(ms)", dataIndex: "p95Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" },
                        { title: "P99(ms)", dataIndex: "p99Ms", width: 100, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
                      ]}
                    />
                  ) : null}
                  <Table
                    size="small"
                    rowKey="key"
                    pagination={false}
                    dataSource={realBusinessLiveObservation?.jobRows || []}
                    columns={[
                      { title: "Agent", dataIndex: "agent", width: 180 },
                      { title: "任务ID", dataIndex: "jobId", width: 260 },
                      { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                      { title: "并发", dataIndex: "concurrency", width: 90 },
                      { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                    ]}
                  />
                </Space>
              </Card>
            ) : null}
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={enabledRealBusinessScenarios.filter((scenario) => (realBusinessSelectedScenarioRows || []).some((row) => row.scenarioId === scenario.id))}
              columns={[
                { title: "场景", dataIndex: "name" },
                { title: "动作数", width: 100, render: (_: unknown, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).length },
                { title: "业务访问", width: 120, render: (_: unknown, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access") ? <Tag color="green">启用</Tag> : <Tag>无</Tag> },
                { title: "退出登录", width: 120, render: (_: unknown, scenario: RealBusinessScenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "logout") ? <Tag color="blue">启用</Tag> : <Tag>无</Tag> }
              ]}
            />
            <Space>
              <Button type="primary" onClick={() => confirmStartWithReadiness("真实业务场景压测", startCompositeScenario, realBusinessReadinessRows)} loading={compositePhase === "starting"} disabled={compositeRunning || running || tunnelRunning || !enabledRealBusinessScenarios.length}>开始业务场景压测</Button>
              <Button danger onClick={stopCompositeScenario} loading={compositePhase === "stopping"} disabled={!compositeRunning}>停止业务场景压测</Button>
              <Button onClick={onOpenResult}>查看业务场景结果</Button>
            </Space>
            <Input.TextArea rows={8} value={compositeLog.join("\n")} readOnly />
          </Space>
        )}
      </Space>
    </Card>
  );
}
