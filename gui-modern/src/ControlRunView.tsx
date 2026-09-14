import type { Dispatch, RefObject, ReactNode, SetStateAction } from "react";
import { Button, Card, Checkbox, Input, InputNumber, Popconfirm, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import type { AppModel, InterfaceTemplate, ScenarioModel, WireGuardKeyStrategy } from "./types";
import { LoadPlanEditor } from "./loadPlanEditor";
import { ControlScenarioStepOrderCell, ControlScenarioStepOrderModal } from "./ControlScenarioStepOrderEditor";
import { ControlScenarioVariableFlowCell, ControlScenarioVariableFlowExpandedRow } from "./ControlScenarioVariableFlowView";
import { RunDomainLabel, SectionTitle } from "./AppShellPrimitives";
import { downloadText } from "./download";

const { Text } = Typography;

type ControlWorkStep = "interfaces" | "scenarios" | "execution" | "status";
type ControlLoadPlan = Parameters<typeof LoadPlanEditor>[0]["value"];

type ControlRunViewProps = {
  model: AppModel;
  assetMode: string;
  controlWorkStep: ControlWorkStep;
  setControlWorkStep: (value: ControlWorkStep) => void;
  jmxInputRef: RefObject<HTMLInputElement>;
  controlInterfacePageSize: number;
  setControlInterfacePageSize: (value: number) => void;
  csvVariableNames: string[];
  expandedControlScenarioRowKeys: string[];
  setExpandedControlScenarioRowKeys: Dispatch<SetStateAction<string[]>>;
  orderingControlScenario: ScenarioModel | null;
  setOrderingControlScenario: (value: ScenarioModel | null) => void;
  runRows: ScenarioModel[];
  controlSelectedScenarioIds: string[];
  controlLoadPlan: ControlLoadPlan;
  patchControlLoadPlan: (value: ControlLoadPlan) => void;
  patchControlRunScenarioSelection: (ids: string[]) => void;
  renderAgentAssignmentCard: (title?: string) => ReactNode;
  patchModel: (next: AppModel) => void;
  defaultWireGuardPeerPublicKey: string;
  createInterfaceTemplate: () => void;
  patchInterfaceTemplate: (id: string, patch: Partial<InterfaceTemplate>) => void;
  onEditInterfaceTemplate: (row: InterfaceTemplate) => void;
  onDebugInterfaceTemplate: (row: InterfaceTemplate) => void;
  removeInterfaceTemplate: (id: string) => void;
  createScenario: () => void;
  patchScenario: (scenario: ScenarioModel) => void;
  updateControlScenarioInterfaces: (scenarioId: string, interfaceIds: string[]) => void;
  setEditingControlFlowScenarioId: (id: string) => void;
  deleteScenarioById: (id: string) => void;
};

export function ControlRunView({
  model,
  assetMode,
  controlWorkStep,
  setControlWorkStep,
  jmxInputRef,
  controlInterfacePageSize,
  setControlInterfacePageSize,
  csvVariableNames,
  expandedControlScenarioRowKeys,
  setExpandedControlScenarioRowKeys,
  orderingControlScenario,
  setOrderingControlScenario,
  runRows,
  controlSelectedScenarioIds,
  controlLoadPlan,
  patchControlLoadPlan,
  patchControlRunScenarioSelection,
  renderAgentAssignmentCard,
  patchModel,
  defaultWireGuardPeerPublicKey,
  createInterfaceTemplate,
  patchInterfaceTemplate,
  onEditInterfaceTemplate,
  onDebugInterfaceTemplate,
  removeInterfaceTemplate,
  createScenario,
  patchScenario,
  updateControlScenarioInterfaces,
  setEditingControlFlowScenarioId,
  deleteScenarioById
}: ControlRunViewProps) {
  return (
    <Card
      size="small"
      title={assetMode === "controlInterfaces" ? "控制层接口库" : assetMode === "controlScenarios" ? "控制层场景库" : "控制层专项测试"}
    >
      {assetMode === "none" ? (
        <Tabs
          activeKey={controlWorkStep}
          onChange={(key) => setControlWorkStep(key as ControlWorkStep)}
          items={[
            { key: "execution", label: <RunDomainLabel title="执行配置" desc="负载/CSV/密钥" /> },
            { key: "status", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
          ]}
        />
      ) : null}
      {controlWorkStep === "interfaces" && (
        <Card size="small" title={assetMode === "none" ? "控制层接口库" : undefined}>
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Space wrap>
              <Tag color="blue">{model.templates.length} 个接口模板</Tag>
              <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
              <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
              <Button onClick={() => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")}>导出接口库(JSON)</Button>
            </Space>
            <Table
              rowKey="id"
              size="small"
              pagination={{
                pageSize: controlInterfacePageSize,
                showSizeChanger: true,
                pageSizeOptions: [20, 50, 100],
                onShowSizeChange: (_, size) => setControlInterfacePageSize(size),
                onChange: (_, size) => setControlInterfacePageSize(size)
              }}
              dataSource={model.templates}
              columns={[
                { title: "接口ID", dataIndex: "id", width: 170 },
                { title: "名称", width: 220, render: (_: unknown, row: InterfaceTemplate) => <Input value={row.name} onChange={(event) => patchInterfaceTemplate(row.id, { name: event.target.value })} /> },
                {
                  title: "方法",
                  width: 110,
                  render: (_: unknown, row: InterfaceTemplate) => <Select value={row.method} style={{ width: 95 }} options={["GET", "POST", "PUT", "DELETE"].map((item) => ({ label: item, value: item }))} onChange={(value) => patchInterfaceTemplate(row.id, { method: value })} />
                },
                {
                  title: "路径",
                  width: 460,
                  render: (_: unknown, row: InterfaceTemplate) => <Tooltip title={row.path || "未配置路径"}><Input value={row.path} style={{ width: "100%" }} onChange={(event) => patchInterfaceTemplate(row.id, { path: event.target.value })} /></Tooltip>
                },
                { title: "提取变量", width: 220, ellipsis: true, render: (_: unknown, row: InterfaceTemplate) => row.extractors.map((item) => item.key).join(", ") || "-" },
                {
                  title: "操作",
                  width: 210,
                  render: (_: unknown, row: InterfaceTemplate) => (
                    <Space>
                      <Button size="small" onClick={() => onEditInterfaceTemplate(row)}>编辑</Button>
                      <Button size="small" onClick={() => onDebugInterfaceTemplate(row)}>调试</Button>
                      <Popconfirm title="删除当前控制层接口？" description="删除后会从控制层场景中移除此接口。" okText="删除" cancelText="取消" onConfirm={() => removeInterfaceTemplate(row.id)}>
                        <Button danger size="small">删除</Button>
                      </Popconfirm>
                    </Space>
                  )
                }
              ]}
              scroll={{ x: 1280 }}
            />
            {assetMode === "none" ? (
              <Space wrap>
                <Button type="primary" onClick={() => setControlWorkStep("scenarios")}>下一步：场景编排</Button>
                <Button onClick={() => setControlWorkStep("execution")}>直接去执行配置</Button>
              </Space>
            ) : null}
          </Space>
        </Card>
      )}
      {controlWorkStep === "scenarios" && (
        <Card size="small" title={assetMode === "none" ? "控制层场景编排" : undefined} extra={<Button size="small" type="primary" onClick={createScenario}>新增场景</Button>}>
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              expandable={{
                expandedRowKeys: expandedControlScenarioRowKeys,
                onExpandedRowsChange: (keys) => setExpandedControlScenarioRowKeys(keys as string[]),
                expandedRowRender: (row) => <ControlScenarioVariableFlowExpandedRow scenario={row} templates={model.templates} csvVariableNames={csvVariableNames} />
              }}
              dataSource={model.scenarios}
              columns={[
                { title: "场景ID", dataIndex: "id", width: 170 },
                { title: "名称", width: 200, render: (_: unknown, row: ScenarioModel) => <Input value={row.name} onChange={(event) => patchScenario({ ...row, name: event.target.value })} /> },
                { title: "模式", width: 110, render: () => <Tag color="blue">顺序执行</Tag> },
                {
                  title: "接口顺序",
                  width: 440,
                  render: (_: unknown, row: ScenarioModel) => <ControlScenarioStepOrderCell scenario={row} templates={model.templates} onOpenOrderModal={(scenario) => setOrderingControlScenario(scenario)} onUpdateInterfaces={(scenarioId, ids) => updateControlScenarioInterfaces(scenarioId, ids)} />
                },
                {
                  title: "变量流",
                  width: 280,
                  render: (_: unknown, row: ScenarioModel) => <ControlScenarioVariableFlowCell scenario={row} templates={model.templates} csvVariableNames={csvVariableNames} isRowExpanded={expandedControlScenarioRowKeys.includes(row.id)} onToggleRowExpand={(scenarioId) => setExpandedControlScenarioRowKeys((prev) => prev.includes(scenarioId) ? prev.filter((key) => key !== scenarioId) : [...prev, scenarioId])} />
                },
                {
                  title: "操作",
                  width: 240,
                  render: (_: unknown, row: ScenarioModel) => (
                    <Space>
                      <Button size="small" onClick={() => setEditingControlFlowScenarioId(row.id)}>流程树</Button>
                      <Button size="small" onClick={() => downloadText(`${row.name || "scenario"}.json`, JSON.stringify(row, null, 2), "application/json")}>导出</Button>
                      <Popconfirm title="删除当前控制层场景？" description="删除后会从执行计划和真实业务场景引用中移除。" okText="删除" cancelText="取消" onConfirm={() => deleteScenarioById(row.id)} disabled={model.scenarios.length <= 1}>
                        <Button danger size="small" disabled={model.scenarios.length <= 1}>删除</Button>
                      </Popconfirm>
                    </Space>
                  )
                }
              ]}
              scroll={{ x: 1240 }}
            />
            <ControlScenarioStepOrderModal
              open={Boolean(orderingControlScenario)}
              scenario={orderingControlScenario}
              templates={model.templates}
              onClose={() => setOrderingControlScenario(null)}
              onSave={(scenarioId, steps) => {
                const scenario = model.scenarios.find((item) => item.id === scenarioId);
                if (scenario) {
                  const updated = { ...scenario, steps };
                  patchScenario(updated);
                  setOrderingControlScenario(updated);
                }
              }}
            />
            {assetMode === "none" ? (
              <Space wrap>
                <Button onClick={() => setControlWorkStep("interfaces")}>返回接口库</Button>
                <Button type="primary" onClick={() => setControlWorkStep("execution")}>下一步：执行配置</Button>
                <Button onClick={() => setControlWorkStep("status")}>跳到执行状态</Button>
              </Space>
            ) : null}
          </Space>
        </Card>
      )}
      {assetMode === "none" && controlWorkStep === "execution" && (
        <>
          <LoadPlanEditor
            value={controlLoadPlan}
            onChange={patchControlLoadPlan}
            title="控制层统一压测模型"
            renderFixedDetails={() => <Checkbox.Group value={controlSelectedScenarioIds} options={runRows.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchControlRunScenarioSelection(ids as string[])} />}
          />
          <Space wrap style={{ width: "100%" }}>
            <InputNumber addonBefore="并发" value={model.run.concurrency} style={{ width: 180, display: "none" }} onChange={(value) => patchModel({ ...model, run: { ...model.run, concurrency: Number(value) || 1 } })} />
            <InputNumber addonBefore="时长(s)" value={model.run.durationSec} style={{ width: 180, display: "none" }} onChange={(value) => patchModel({ ...model, run: { ...model.run, durationSec: Number(value) || 1 } })} />
            <InputNumber addonBefore="超时(s)" value={model.run.timeoutSec} style={{ width: 180 }} onChange={(value) => patchModel({ ...model, run: { ...model.run, timeoutSec: Number(value) || 1 } })} />
          </Space>
          {renderAgentAssignmentCard("控制器 Agent 压测分配")}
          <Space wrap style={{ width: "100%" }}>
            <Select style={{ width: 200 }} value={model.run.mode} options={[{ label: "连接复用", value: "reuse_connection" }, { label: "新建连接", value: "new_connection" }]} onChange={(value) => patchModel({ ...model, run: { ...model.run, mode: value } })} />
            <Space>
              <Text>客户端公钥策略</Text>
              <Select style={{ width: 220 }} value={model.run.wireGuardKeyStrategy || "per_user"} options={[{ label: "按用户/devId生成", value: "per_user" }, { label: "固定客户端公钥", value: "static" }, { label: "按并发worker生成", value: "per_worker" }]} onChange={(value) => patchModel({ ...model, run: { ...model.run, wireGuardKeyStrategy: value as WireGuardKeyStrategy } })} />
            </Space>
            <Input addonBefore="服务端Peer公钥" value={model.run.wireGuardPeerPublicKey ?? defaultWireGuardPeerPublicKey} placeholder={defaultWireGuardPeerPublicKey} style={{ width: 520 }} onChange={(event) => patchModel({ ...model, run: { ...model.run, wireGuardPeerPublicKey: event.target.value } })} />
            <Input addonBefore="WG Endpoint" value={model.run.wireGuardEndpoint || ""} placeholder="不填默认使用 控制器IP:60002" title="不填时使用当前控制器 IP + 60002；如果实际隧道接入地址不同，可手动填写 ip:port。" style={{ width: 320 }} onChange={(event) => patchModel({ ...model, run: { ...model.run, wireGuardEndpoint: event.target.value } })} />
          </Space>
          <Space wrap style={{ width: "100%" }}>
            <InputNumber addonBefore="Precheck目标" value={model.run.precheckTarget} style={{ width: 220 }} onChange={(value) => patchModel({ ...model, run: { ...model.run, precheckTarget: Number(value) || 0 } })} />
            <InputNumber addonBefore="Precheck并发" value={model.run.precheckConcurrency} style={{ width: 220 }} onChange={(value) => patchModel({ ...model, run: { ...model.run, precheckConcurrency: Number(value) || 0 } })} />
            <Checkbox checked={model.run.insecure} onChange={(event) => patchModel({ ...model, run: { ...model.run, insecure: event.target.checked } })}>跳过 TLS 校验</Checkbox>
            <Checkbox checked={model.run.precheckEnabled} onChange={(event) => patchModel({ ...model, run: { ...model.run, precheckEnabled: event.target.checked } })}>启用 Precheck</Checkbox>
          </Space>
          <Space wrap style={{ marginTop: 12 }}>
            <Button onClick={() => setControlWorkStep("scenarios")}>返回场景编排</Button>
            <Button type="primary" onClick={() => setControlWorkStep("status")}>下一步：执行状态</Button>
          </Space>
        </>
      )}
      {assetMode === "none" && controlWorkStep === "status" && (
        <Space wrap style={{ marginTop: 12 }}>
          <Button onClick={() => setControlWorkStep("interfaces")}>回到接口库</Button>
          <Button onClick={() => setControlWorkStep("scenarios")}>回到场景编排</Button>
          <Button onClick={() => setControlWorkStep("execution")}>回到执行配置</Button>
        </Space>
      )}
    </Card>
  );
}
