import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Button, Collapse, Input, InputNumber, Select, Space, Switch, Tag, Tooltip, Tree, Typography, message } from "antd";
import { SyncOutlined } from "@ant-design/icons";
import { Resizable } from "react-resizable";
import "react-resizable/css/styles.css";
import type { RealBusinessFlowNode } from "./types";
import { appendFlowNode, FLOW_SCOPE_OPTIONS, flowTreeData, findFlowNode, nextFlowNodeID, removeFlowNode, relocateFlowNode, updateFlowNode } from "./flowTreeModel";

const { Text } = Typography;

function collectFlowTreeKeys(nodes: Array<{ key: string; children?: Array<{ key: string; children?: any[] }> }>): string[] {
  return nodes.flatMap((node) => [node.key, ...(node.children ? collectFlowTreeKeys(node.children) : [])]);
}

export const FLOW_NODE_KIND_LABELS: Record<RealBusinessFlowNode["kind"], string> = {
  sequence: "顺序执行",
  action: "动作",
  once: "仅执行一次",
  loop: "循环",
  random: "随机分支",
  condition: "条件分支",
  wait: "等待",
  cleanup: "清理"
};

export function FlowConfigEditor({
  scenario,
  actionOptions,
  initialActionOptions,
  onChange
}: {
  scenario: { id: string; name: string; flow?: RealBusinessFlowNode };
  actionOptions: Array<{ label: string; value: string }>;
  initialActionOptions?: Array<{ label: string; value: string }>;
  onChange: (flow: RealBusinessFlowNode | undefined) => void;
}) {
  const [selectedID, setSelectedID] = useState("");
  const [expandedKeys, setExpandedKeys] = useState<string[]>(() => scenario.flow ? [scenario.flow.id] : []);
  const flow = scenario.flow;
  const treeData = useMemo(() => flowTreeData(flow, FLOW_NODE_KIND_LABELS), [flow]);
  const treeKeys = useMemo(() => new Set(collectFlowTreeKeys(treeData)), [treeData]);

  useEffect(() => {
    if (!flow) {
      setSelectedID("");
      setExpandedKeys([]);
      return;
    }
    // 场景切换或 JSON 更新后，旧选中节点可能已经不存在；回到流程根节点。
    setSelectedID((current) => current && findFlowNode(flow, current) ? current : flow.id);
    setExpandedKeys((current) => {
      const next = current.filter((key) => treeKeys.has(key));
      if (!next.includes(flow.id)) next.unshift(flow.id);
      return next.length === current.length && next.every((key, index) => key === current[index]) ? current : next;
    });
  }, [flow, treeKeys]);

  const createFlow = () => {
    const id = `${scenario.id}-flow`;
    onChange({ id, name: `${scenario.name}流程`, kind: "sequence", enabled: true, scope: "user", children: [] });
    setSelectedID(id);
    setExpandedKeys([id]);
  };
  const createFromActions = () => {
    const id = `${scenario.id}-flow`;
    const initialActions = initialActionOptions || actionOptions;
    onChange({
      id, name: `${scenario.name}流程`, kind: "sequence", enabled: true, scope: "user",
      children: initialActions.map((action, index) => ({
        id: `${id}-action-${index + 1}`, name: action.label, kind: "action", enabled: true, scope: "user",
        action: { interface_id: action.value }
      }))
    });
    setSelectedID(id);
    setExpandedKeys([id]);
  };
  const addNode = (kind: RealBusinessFlowNode["kind"], actionID = actionOptions[0]?.value || "") => {
    if (!flow) return;
    const id = nextFlowNodeID(flow);
    const node: RealBusinessFlowNode = {
      id, name: kind === "action" ? actionOptions.find((item) => item.value === actionID)?.label || "未选择接口" : `新${FLOW_NODE_KIND_LABELS[kind]}`, kind, enabled: true, scope: "user",
      ...(kind === "action" ? { action: { interface_id: actionID } } : {}),
      ...(kind === "loop" ? { loop: { count: 1 } } : {}),
      ...(kind === "random" ? { branches: [{ id: `${id}-a`, weight: 1, children: [] }] } : {}),
      ...(kind === "condition" ? { condition: "变量名 == 值" } : {})
    };
    const insertionTarget = selectedID || flow.id;
    onChange(appendFlowNode(flow, insertionTarget, node));
    setSelectedID(id);
    // 新增动作/容器后保持其父容器展开，连续点击“添加接口”时目标关系可见。
    setExpandedKeys((current) => Array.from(new Set([...current, flow.id, insertionTarget, id])));
  };
  if (!flow) return <Space direction="vertical" size={8} style={{ width: "100%" }}>
    <Text type="secondary">流程树会替代步骤表的顺序或随机执行，动作节点引用本场景已选接口。</Text>
    <Space wrap><Button type="primary" onClick={createFlow}>新建流程树</Button><Button onClick={createFromActions} disabled={!actionOptions.length}>从现有接口生成</Button></Space>
  </Space>;
  const selected = findFlowNode(flow, selectedID || flow.id);
  const patchSelected = (patch: Partial<RealBusinessFlowNode>) => {
    const id = selectedID || flow.id;
    onChange(updateFlowNode(flow, id, (node) => ({ ...node, ...patch })));
  };
  return <Space direction="vertical" size={10} style={{ width: "100%" }}>
    <div className="flow-editor-layout">
      <section className="flow-editor-palette" aria-label="组件库">
        <Text strong>组件库</Text><Text type="secondary">拖到流程区，或直接选择后插入当前节点。</Text>
        <Select placeholder="选择并插入接口动作" options={actionOptions} onChange={(value) => addNode("action", value)} />
        {(["once", "loop", "random", "condition", "wait", "cleanup"] as RealBusinessFlowNode["kind"][]).map((kind) => <Button key={kind} className="flow-palette-item" draggable onDragStart={(event) => event.dataTransfer.setData("flow-kind", kind)} onClick={() => addNode(kind)}>{FLOW_NODE_KIND_LABELS[kind]}</Button>)}
      </section>
      <section className="flow-editor-tree" aria-label="流程树" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { const kind = event.dataTransfer.getData("flow-kind") as RealBusinessFlowNode["kind"]; if (kind) addNode(kind); }}><Text strong>流程结构</Text><Text type="secondary">节点可拖动排序，拖到容器节点可建立嵌套。</Text><Tree expandedKeys={expandedKeys} onExpand={(keys) => setExpandedKeys((keys as Array<string | number>).map(String))} blockNode draggable selectedKeys={[selectedID || flow.id]} onSelect={(keys) => setSelectedID(String(keys[0] || flow.id))} onDrop={(info: any) => { const dropPos = Number(String(info.node.pos).split("-").pop()); const targetKey = String(info.node.key); onChange(relocateFlowNode(flow, String(info.dragNode.key), targetKey, !info.dropToGap, info.dropPosition > dropPos)); setSelectedID(String(info.dragNode.key)); if (!info.dropToGap) setExpandedKeys((current) => Array.from(new Set([...current, targetKey, flow.id]))); }} treeData={treeData} /></section>
      <section className="flow-editor-properties" aria-label="节点属性"><Text strong>节点属性</Text>{selected ? <Space direction="vertical" size={8} style={{ width: "100%" }}>
        {selected.kind !== "action" ? <Input addonBefore="名称" value={selected.name} onChange={(event) => patchSelected({ name: event.target.value })} /> : null}
        <Text type="secondary">节点类型：{FLOW_NODE_KIND_LABELS[selected.kind]}</Text>
        <Text type="secondary">作用域：{selected.scope === "client" ? "客户端级" : selected.scope === "job" ? "任务级" : "用户级"}</Text>
        <Select value={selected.scope || "user"} options={FLOW_SCOPE_OPTIONS} onChange={(scope) => patchSelected({ scope })} />
        <Switch checked={selected.enabled} checkedChildren="启用" unCheckedChildren="禁用" onChange={(enabled) => patchSelected({ enabled })} />
        {selected.kind === "action" ? <Select value={String((selected.action as { interface_id?: string } | undefined)?.interface_id || "")} options={actionOptions} placeholder="选择接口动作" onChange={(interface_id) => patchSelected({ name: actionOptions.find((item) => item.value === interface_id)?.label || String(interface_id), action: { interface_id } })} /> : null}
        {selected.kind === "condition" ? <Input addonBefore="条件" value={selected.condition || ""} onChange={(event) => patchSelected({ condition: event.target.value })} placeholder="变量名 == 值" /> : null}
        {selected.kind === "wait" ? <InputNumber min={0} value={selected.waitSec || 0} onChange={(waitSec) => patchSelected({ waitSec: Number(waitSec || 0) })} addonAfter="秒" /> : null}
        {selected.kind === "loop" ? <InputNumber min={1} value={selected.loop?.count || 1} onChange={(count) => patchSelected({ loop: { ...selected.loop, count: Number(count || 1) } })} addonAfter="轮" /> : null}
        {selected.id !== flow.id ? <Button danger onClick={() => { onChange(removeFlowNode(flow, selected.id)); setSelectedID(flow.id); }}>删除当前节点</Button> : null}
      </Space> : <Text type="secondary">请选择流程节点。</Text>}</section>
    </div>
    <Collapse className="flow-json-collapse" size="small" items={[{ key: "json", label: "高级配置（JSON）", children: <Input.TextArea key={flow.id} autoSize={{ minRows: 12, maxRows: 28 }} defaultValue={JSON.stringify(flow, null, 2)} onBlur={(event) => { try { onChange(JSON.parse(event.target.value)); message.success("流程树已更新"); } catch { message.error("流程 JSON 格式错误"); } }} /> }]} />
  </Space>;
}

export function ResizableHeaderCell({ width, onResize, ...props }: any) {
  if (!width) return <th {...props} />;
  return (
    <Resizable width={width} height={0} handle={<span className="react-resizable-handle" onClick={(event) => event.stopPropagation()} />} onResize={onResize} draggableOpts={{ enableUserSelectHack: false }}>
      <th {...props} />
    </Resizable>
  );
}

export function HelpTip({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <Tooltip trigger={["hover", "click"]} title={title}>
      <Text style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, borderRadius: 9, border: "1px solid #d9d9d9", color: "#1677ff", fontSize: 12, cursor: "help", userSelect: "none" }}>
        {children || "?"}
      </Text>
    </Tooltip>
  );
}

export function SectionTitle({ title, help }: { title: string; help?: ReactNode }) {
  return <Space size={6}><Text strong>{title}</Text>{help ? <HelpTip title={help} /> : null}</Space>;
}

export function RunDomainLabel({ title, desc }: { title: string; desc: string }) {
  return <Space direction="vertical" size={0} style={{ minWidth: 118, lineHeight: 1.2 }}><Text strong>{title}</Text><Text type="secondary" style={{ fontSize: 12 }}>{desc}</Text></Space>;
}

export function agentStatusTag(status?: string) {
  if (status === "connecting") return <Tag color="processing" icon={<SyncOutlined spin />}>等待回连</Tag>;
  if (status === "online") return <Tag color="green">在线</Tag>;
  if (status === "offline") return <Tag color="red">离线</Tag>;
  return <Tag color="orange">{status || "未知"}</Tag>;
}

export function capabilityTag(ok: boolean | undefined, readyText: string, missingText: string, warn = false) {
  if (ok) return <Tag color="green">{readyText}</Tag>;
  return <Tag color={warn ? "orange" : "red"}>{missingText}</Tag>;
}
