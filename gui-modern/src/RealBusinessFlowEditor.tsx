import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Collapse,
  Divider,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Tree,
  Typography,
  message
} from "antd";
import {
  BranchesOutlined,
  ClearOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  PlusOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import type {
  RealBusinessFlowNode,
  RealBusinessFlowScope,
  RealBusinessScenario,
  RealBusinessScenarioStep
} from "./types";
import type { RealBusinessFlowAssetOption } from "./AppShellJmxV5Controller";
import {
  FLOW_SCOPE_OPTIONS,
  findFlowNode,
  nextFlowNodeID,
  removeFlowNode,
  relocateFlowNode,
  updateFlowNode
} from "./flowTreeModel";

const { Text } = Typography;

type FlowTreeItem = {
  key: string;
  title: string;
  children?: FlowTreeItem[];
  selectable?: boolean;
};

type ActionOption = {
  label: string;
  value: RealBusinessScenarioStep["action"];
};

type ActionGroup = {
  label: string;
  options: ActionOption[];
};

type AssetGroup = {
  label: string;
  options: RealBusinessFlowAssetOption[];
};

const FLOW_NODE_KIND_LABELS: Record<RealBusinessFlowNode["kind"], string> = {
  sequence: "顺序执行",
  action: "动作",
  once: "仅执行一次",
  loop: "循环",
  random: "随机分支",
  condition: "条件分支",
  wait: "等待",
  cleanup: "清理"
};

const LOOP_STOP_OPTIONS = [
  { label: "达到轮数", value: "count" },
  { label: "达到时长", value: "duration" },
  { label: "流程结束", value: "journey_end" },
  { label: "用户失败", value: "user_failed" },
  { label: "手动停止", value: "manual" }
];

function isActionStep(action: RealBusinessFlowNode["action"]): action is RealBusinessScenarioStep {
  return Boolean(action && typeof action === "object" && "action" in action);
}

function collectTreeKeys(items: FlowTreeItem[]): string[] {
  return items.flatMap((item) => [
    item.key,
    ...(item.children ? collectTreeKeys(item.children) : [])
  ]);
}

function actionAssetValue(step: RealBusinessScenarioStep | undefined, groups: AssetGroup[]): string | undefined {
  if (!step?.assetRef) return undefined;
  return groups
    .flatMap((group) => group.options)
    .find((item) => item.assetKind === step.assetRef?.kind && item.assetId === step.assetRef?.id)?.value;
}

export interface RealBusinessFlowEditorProps {
  scenario: RealBusinessScenario;
  selectedNodeID: string;
  onSelectNode: (id: string) => void;
  treeData: (flow: RealBusinessFlowNode | undefined) => FlowTreeItem[];
  branchKeyPrefix: string;
  actionGroups: ActionGroup[];
  assetGroups: AssetGroup[];
  initialVariables: readonly string[];
  runModeOptions: Array<{ label: string; value: string }>;
  failurePolicyOptions: Array<{ label: string; value: string }>;
  retryBackoffOptions: Array<{ label: string; value: string }>;
  stepOutputOptions: (step: RealBusinessScenarioStep) => Array<{ label: string; value: string }>;
  onChangeFlow: (flow: RealBusinessFlowNode) => void;
  onCreateEmptyFlow: () => void;
  onCreateFromSteps: () => void;
  onCreateOnlineCapacityFlow?: () => void;
  onAddNode: (kind: RealBusinessFlowNode["kind"], action?: RealBusinessScenarioStep["action"]) => void;
  onAddAsset: (value: string) => void;
  onAddRandomBranch: (nodeID: string) => void;
  onPatchRandomBranch: (
    nodeID: string,
    branchID: string,
    patch: Partial<NonNullable<RealBusinessFlowNode["branches"]>[number]>
  ) => void;
  onAddBranchAction: (
    nodeID: string,
    branchID: string,
    action: RealBusinessScenarioStep["action"],
    elseBranch?: boolean
  ) => void;
  onAddBranchAsset: (nodeID: string, branchID: string, value: string, elseBranch?: boolean) => void;
  onPatchSelectedNode: (patch: Partial<RealBusinessFlowNode>) => void;
  onDeleteSelectedNode: () => void;
  onNewStep: (action: RealBusinessScenarioStep["action"], index: number) => RealBusinessScenarioStep;
  onNewAssetStep: (asset: RealBusinessFlowAssetOption, index: number) => RealBusinessScenarioStep;
  onUpdateJSON: (value: string) => void;
}

export function RealBusinessFlowEditor({
  scenario,
  selectedNodeID,
  onSelectNode,
  treeData,
  branchKeyPrefix,
  actionGroups,
  assetGroups,
  initialVariables,
  runModeOptions,
  failurePolicyOptions,
  retryBackoffOptions,
  stepOutputOptions,
  onChangeFlow,
  onCreateEmptyFlow,
  onCreateFromSteps,
  onCreateOnlineCapacityFlow,
  onAddNode,
  onAddAsset,
  onAddRandomBranch,
  onPatchRandomBranch,
  onAddBranchAction,
  onAddBranchAsset,
  onPatchSelectedNode,
  onDeleteSelectedNode,
  onNewStep,
  onNewAssetStep,
  onUpdateJSON
}: RealBusinessFlowEditorProps) {
  const flow = scenario.flow;
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [jsonText, setJsonText] = useState(() => flow ? JSON.stringify(flow, null, 2) : "");
  const [actionPickerValue, setActionPickerValue] = useState<string | undefined>();
  const [assetPickerValue, setAssetPickerValue] = useState<string | undefined>();
  const groupedActionOptions = useMemo(() => actionGroups, [actionGroups]);
  const groupedAssetOptions = useMemo(
    () => assetGroups.map((group) => ({ label: group.label, options: group.options })),
    [assetGroups]
  );
  const selected = flow ? findFlowNode(flow, selectedNodeID || flow.id) : undefined;
  const selectedAction = selected?.kind === "action" && isActionStep(selected.action) ? selected.action : undefined;

  useEffect(() => {
    if (!flow) {
      setExpandedKeys([]);
      setJsonText("");
      return;
    }
    const data = treeData(flow);
    const validKeys = new Set(collectTreeKeys(data));
    const selectedNode = findFlowNode(flow, selectedNodeID || flow.id);
    setExpandedKeys((current) => {
      const next = current.filter((key) => validKeys.has(key));
      if (!next.length) next.push(...collectTreeKeys(data));
      if (!next.includes(flow.id)) next.unshift(flow.id);
      if (selectedNode && selectedNode.kind !== "action" && selectedNode.kind !== "wait" && !next.includes(selectedNode.id)) {
        next.push(selectedNode.id);
      }
      return Array.from(new Set(next));
    });
    setJsonText(JSON.stringify(flow, null, 2));
    if (!selectedNodeID || !findFlowNode(flow, selectedNodeID)) onSelectNode(flow.id);
  }, [flow, selectedNodeID, treeData, onSelectNode]);

  useEffect(() => {
    if (!flow && scenario.steps.some((step) => step.enabled !== false)) onCreateFromSteps();
  }, [flow, scenario.id, scenario.steps, onCreateFromSteps]);

  const addNode = (kind: RealBusinessFlowNode["kind"], action?: RealBusinessScenarioStep["action"]) => {
    onAddNode(kind, action);
  };

  const patchAction = (patch: Partial<RealBusinessScenarioStep>) => {
    if (!selected || !selectedAction) return;
    onPatchSelectedNode({ action: { ...selectedAction, ...patch } });
  };

  const patchLoop = (patch: Partial<NonNullable<RealBusinessFlowNode["loop"]>>) => {
    if (!selected) return;
    onPatchSelectedNode({ loop: { ...selected.loop, ...patch } });
  };

  const removeRandomBranch = (nodeID: string, branchID: string) => {
    if (!flow) return;
    const node = findFlowNode(flow, nodeID);
    if (!node?.branches || node.branches.length <= 1) return;
    onChangeFlow(updateFlowNode(flow, nodeID, (current) => ({
      ...current,
      branches: (current.branches || []).filter((branch) => branch.id !== branchID)
    })));
  };

  const insertConditionAction = (elseBranch: boolean, value: string) => {
    if (!selected) return;
    onAddBranchAction(selected.id, `${selected.id}-${elseBranch ? "else" : "then"}`, value as RealBusinessScenarioStep["action"], elseBranch);
  };

  const insertConditionAsset = (elseBranch: boolean, value: string) => {
    if (!selected) return;
    onAddBranchAsset(selected.id, `${selected.id}-${elseBranch ? "else" : "then"}`, value, elseBranch);
  };

  if (!flow) {
    return (
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Alert
          type="info"
          showIcon
          message="当前场景尚未生成流程树"
          description="保存的旧步骤会自动迁移为流程树；没有动作时可以从空流程开始，再插入场景、接口或系统动作。"
        />
        <Space wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={onCreateEmptyFlow}>新建流程树</Button>
          <Button icon={<ThunderboltOutlined />} disabled={!scenario.steps.length} onClick={onCreateFromSteps}>从当前步骤生成</Button>
          {onCreateOnlineCapacityFlow ? <Button icon={<BranchesOutlined />} onClick={onCreateOnlineCapacityFlow}>生成在线保持模板</Button> : null}
        </Space>
      </Space>
    );
  }

  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      <div className="flow-editor-toolbar">
        <Space wrap>
          <Tag color="blue">当前流程：{flow.name || scenario.name}</Tag>
          <Tag color={flow.enabled === false ? "default" : "green"}>{flow.enabled === false ? "已禁用" : "已启用"}</Tag>
          <Text type="secondary">节点 {collectTreeKeys(treeData(flow)).filter((key) => !key.startsWith(branchKeyPrefix)).length} 个</Text>
        </Space>
        <Space wrap>
          <Button size="small" icon={<PlusOutlined />} onClick={() => addNode("sequence")}>顺序组</Button>
          <Button size="small" icon={<ThunderboltOutlined />} onClick={() => onCreateFromSteps()}>用当前步骤重建</Button>
        </Space>
      </div>

      <div className="flow-editor-layout">
        <section className="flow-editor-palette" aria-label="组件库">
          <Text strong>组件库</Text>
          <Text type="secondary">动作会插入当前选中容器；选中循环后连续添加动作会保持在循环内。</Text>
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="选择并插入动作"
            value={actionPickerValue}
            options={groupedActionOptions}
            onChange={(value) => {
              addNode("action", value as RealBusinessScenarioStep["action"]);
              setActionPickerValue(undefined);
            }}
          />
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="选择并插入已有场景/接口"
            value={assetPickerValue}
            options={groupedAssetOptions}
            onChange={(value) => {
              onAddAsset(String(value));
              setAssetPickerValue(undefined);
            }}
          />
          <Divider style={{ margin: "10px 0" }} />
          {(["once", "loop", "random", "condition", "wait", "cleanup"] as RealBusinessFlowNode["kind"][]).map((kind) => (
            <Button
              key={kind}
              className="flow-palette-item"
              icon={kind === "loop" || kind === "random" || kind === "condition" ? <BranchesOutlined /> : kind === "wait" ? <ClockCircleOutlined /> : kind === "cleanup" ? <ClearOutlined /> : <PlusOutlined />}
              draggable
              onDragStart={(event) => event.dataTransfer.setData("flow-kind", kind)}
              onClick={() => addNode(kind)}
            >
              {FLOW_NODE_KIND_LABELS[kind]}
            </Button>
          ))}
        </section>

        <section
          className="flow-editor-tree"
          aria-label="流程树"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            const kind = event.dataTransfer.getData("flow-kind") as RealBusinessFlowNode["kind"];
            if (kind) {
              event.stopPropagation();
              addNode(kind);
            }
          }}
        >
          <Text strong>流程结构</Text>
          <Text type="secondary">直接拖动节点可排序或嵌套；随机、条件分支在节点属性中添加动作。</Text>
          <Tree
            showLine
            expandedKeys={expandedKeys}
            onExpand={(keys) => setExpandedKeys((keys as Array<string | number>).map(String))}
            blockNode
            draggable={{
              icon: false,
              nodeDraggable: (node: any) => !String(node.key).startsWith(branchKeyPrefix) && String(node.key) !== flow.id
            }}
            allowDrop={({ dropNode }: any) => !String(dropNode.key).startsWith(branchKeyPrefix)}
            selectedKeys={[selectedNodeID || flow.id]}
            onSelect={(keys) => onSelectNode(String(keys[0] || flow.id))}
            onDrop={(info: any) => {
              info.nativeEvent?.stopPropagation();
              const targetID = String(info.node.key);
              if (targetID.startsWith(branchKeyPrefix)) {
                message.info("请通过节点属性向指定分支添加动作");
                return;
              }
              const dropPos = Number(String(info.node.pos).split("-").pop());
              onChangeFlow(relocateFlowNode(
                flow,
                String(info.dragNode.key),
                targetID,
                !info.dropToGap,
                info.dropPosition > dropPos
              ));
              onSelectNode(String(info.dragNode.key));
            }}
            treeData={treeData(flow)}
          />
        </section>

        <section className="flow-editor-properties" aria-label="节点属性">
          <Text strong>节点属性</Text>
          {selected ? (
            <Space direction="vertical" size={8} style={{ width: "100%" }}>
              <Input
                addonBefore="名称"
                value={selected.name}
                onChange={(event) => onPatchSelectedNode({ name: event.target.value })}
              />
              <Space wrap>
                <Tag color="blue">{FLOW_NODE_KIND_LABELS[selected.kind]}</Tag>
                <Tag>{selected.scope === "client" ? "客户端级" : selected.scope === "job" ? "任务级" : "用户级"}</Tag>
              </Space>
              <Space.Compact style={{ width: "100%" }}>
                <Text style={{ padding: "4px 10px", border: "1px solid #d9d9d9", borderRight: 0, color: "#595959" }}>作用域</Text>
                <Select style={{ flex: 1 }} value={selected.scope || "user"} options={FLOW_SCOPE_OPTIONS} onChange={(scope) => onPatchSelectedNode({ scope: scope as RealBusinessFlowScope })} />
              </Space.Compact>
              <Space>
                <Text type="secondary">节点启用</Text>
                <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => onPatchSelectedNode({ enabled })} />
              </Space>

              {selected.kind === "action" && selectedAction ? (
                <>
                  <Select
                    showSearch
                    optionFilterProp="label"
                    value={selectedAction.action}
                    options={groupedActionOptions}
                    onChange={(action) => {
                      const next = onNewStep(action as RealBusinessScenarioStep["action"], scenario.steps.length);
                      onPatchSelectedNode({ name: next.name, action: next });
                    }}
                  />
                  <Select
                    showSearch
                    optionFilterProp="label"
                    allowClear
                    value={actionAssetValue(selectedAction, assetGroups)}
                    options={groupedAssetOptions}
                    placeholder="替换引用场景/接口"
                    onChange={(value) => {
                      const asset = assetGroups.flatMap((group) => group.options).find((item) => item.value === value);
                      if (asset) {
                        const next = onNewAssetStep(asset, scenario.steps.length);
                        onPatchSelectedNode({ name: next.name, action: next });
                      }
                    }}
                  />
                  <Text type="secondary">引用资产：{selectedAction.assetRef?.name || selectedAction.assetRef?.id || "系统动作"}</Text>
                  <Select
                    value={selectedAction.runMode || "once"}
                    options={runModeOptions}
                    onChange={(runMode) => patchAction({ runMode: runMode as RealBusinessScenarioStep["runMode"] })}
                  />
                  {selectedAction.runMode === "interval" ? (
                    <InputNumber
                      style={{ width: "100%" }}
                      min={1}
                      addonBefore="执行间隔"
                      addonAfter="秒"
                      value={selectedAction.schedule?.intervalSec || selectedAction.config.intervalSec || 15}
                      onChange={(intervalSec) => {
                        const value = Number(intervalSec || 1);
                        patchAction({
                          schedule: { ...selectedAction.schedule, intervalSec: value, stopWhen: selectedAction.schedule?.stopWhen || "journey_end" },
                          config: { ...selectedAction.config, intervalSec: value }
                        });
                      }}
                    />
                  ) : null}
                  <Text type="secondary">输入变量</Text>
                  <Select
                    mode="tags"
                    tokenSeparators={[",", "，"]}
                    value={selectedAction.inputVars || []}
                    options={initialVariables.map((value) => ({ value, label: value }))}
                    onChange={(inputVars) => patchAction({ inputVars })}
                  />
                  <Text type="secondary">产出变量</Text>
                  <Select
                    mode="tags"
                    tokenSeparators={[",", "，"]}
                    value={selectedAction.outputVars || []}
                    options={stepOutputOptions(selectedAction)}
                    onChange={(outputVars) => patchAction({ outputVars })}
                  />
                  <Space wrap>
                    {(selectedAction.inputVars || []).map((value) => <Tag key={`in-${value}`} color="blue">消费 {value}</Tag>)}
                    {(selectedAction.outputVars || []).map((value) => <Tag key={`out-${value}`} color="green">产出 {value}</Tag>)}
                  </Space>
                  <Select
                    value={selectedAction.failurePolicy}
                    options={failurePolicyOptions}
                    onChange={(failurePolicy) => patchAction({ failurePolicy: failurePolicy as RealBusinessScenarioStep["failurePolicy"] })}
                  />
                  <Space.Compact style={{ width: "100%" }}>
                    <InputNumber
                      style={{ flex: 1 }}
                      min={0}
                      addonBefore="重试"
                      addonAfter="次"
                      value={selectedAction.retryPolicy?.maxRetries || 0}
                      onChange={(maxRetries) => patchAction({ retryPolicy: { ...(selectedAction.retryPolicy || { backoff: "fixed", intervalSec: 1 }), maxRetries: Number(maxRetries || 0) } })}
                    />
                    <Select
                      style={{ width: 120 }}
                      value={selectedAction.retryPolicy?.backoff || "fixed"}
                      options={retryBackoffOptions}
                      onChange={(backoff) => patchAction({ retryPolicy: { ...(selectedAction.retryPolicy || { maxRetries: 0, intervalSec: 1 }), backoff: backoff as NonNullable<RealBusinessScenarioStep["retryPolicy"]>["backoff"] } })}
                    />
                  </Space.Compact>
                </>
              ) : null}

              {selected.kind === "loop" ? (
                <>
                  <InputNumber style={{ width: "100%" }} min={1} addonBefore="循环轮数" addonAfter="轮" value={selected.loop?.count || 1} onChange={(count) => patchLoop({ count: Number(count || 1) })} />
                  <InputNumber style={{ width: "100%" }} min={0} addonBefore="循环时长" addonAfter="秒" value={selected.loop?.durationSec} onChange={(durationSec) => patchLoop({ durationSec: Number(durationSec || 0) || undefined })} />
                  <Select value={selected.loop?.stopWhen || "count"} options={LOOP_STOP_OPTIONS} onChange={(stopWhen) => patchLoop({ stopWhen: stopWhen === "count" ? undefined : stopWhen as NonNullable<RealBusinessFlowNode["loop"]>["stopWhen"] })} />
                  <InputNumber style={{ width: "100%" }} min={1} addonBefore="最大轮数" addonAfter="轮" value={selected.loop?.maxIterations} onChange={(maxIterations) => patchLoop({ maxIterations: Number(maxIterations || 0) || undefined })} />
                </>
              ) : null}

              {selected.kind === "wait" ? <InputNumber style={{ width: "100%" }} min={0} addonBefore="等待" addonAfter="秒" value={selected.waitSec || 0} onChange={(waitSec) => onPatchSelectedNode({ waitSec: Number(waitSec || 0) })} /> : null}
              {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} placeholder="变量名 == 值" onChange={(event) => onPatchSelectedNode({ condition: event.target.value })} /> : null}

              {selected.kind === "random" ? (
                <Space direction="vertical" size={8} style={{ width: "100%" }}>
                  <Space style={{ justifyContent: "space-between", width: "100%" }}>
                    <Text strong>随机分支</Text>
                    <Button size="small" icon={<PlusOutlined />} onClick={() => onAddRandomBranch(selected.id)}>添加分支</Button>
                  </Space>
                  {(selected.branches || []).map((branch, index) => (
                    <div key={branch.id} className="flow-branch-editor">
                      <Space.Compact style={{ width: "100%" }}>
                        <Input value={`分支 ${index + 1}`} readOnly />
                        <InputNumber style={{ width: 120 }} min={0.01} max={100} addonAfter="%" value={branch.weight} onChange={(weight) => onPatchRandomBranch(selected.id, branch.id, { weight: Number(weight || 0.01) })} />
                        <Button danger disabled={(selected.branches || []).length <= 1} icon={<DeleteOutlined />} onClick={() => removeRandomBranch(selected.id, branch.id)} />
                      </Space.Compact>
                      <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="向该分支插入动作" options={groupedActionOptions} onChange={(action) => onAddBranchAction(selected.id, branch.id, action as RealBusinessScenarioStep["action"])} />
                      <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="向该分支插入已有场景/接口" options={groupedAssetOptions} onChange={(value) => onAddBranchAsset(selected.id, branch.id, String(value))} />
                    </div>
                  ))}
                </Space>
              ) : null}

              {selected.kind === "condition" ? (
                <Space direction="vertical" size={8} style={{ width: "100%" }}>
                  <Divider style={{ margin: "2px 0" }}>条件成立</Divider>
                  <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="插入成立分支动作" options={groupedActionOptions} onChange={(action) => insertConditionAction(false, action as RealBusinessScenarioStep["action"])} />
                  <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="插入成立分支场景/接口" options={groupedAssetOptions} onChange={(value) => insertConditionAsset(false, String(value))} />
                  <Divider style={{ margin: "2px 0" }}>否则</Divider>
                  <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="插入否则分支动作" options={groupedActionOptions} onChange={(action) => insertConditionAction(true, action as RealBusinessScenarioStep["action"])} />
                  <Select showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="插入否则分支场景/接口" options={groupedAssetOptions} onChange={(value) => insertConditionAsset(true, String(value))} />
                </Space>
              ) : null}

              {selected.id !== flow.id ? <Button danger icon={<DeleteOutlined />} onClick={onDeleteSelectedNode}>删除当前节点</Button> : null}
            </Space>
          ) : <Text type="secondary">请选择流程节点。</Text>}
        </section>
      </div>

      <Collapse
        className="flow-json-collapse"
        size="small"
        items={[{
          key: "json",
          label: "高级配置（JSON）",
          children: (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Input.TextArea value={jsonText} autoSize={{ minRows: 10, maxRows: 30 }} onChange={(event) => setJsonText(event.target.value)} onBlur={() => onUpdateJSON(jsonText)} />
              <Text type="secondary">JSON 保存会执行节点 ID、循环终止条件、分支权重和变量依赖校验。</Text>
            </Space>
          )
        }]}
      />
    </Space>
  );
}
