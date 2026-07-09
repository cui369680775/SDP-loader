import { useMemo, useRef, useState } from "react";
import { Button, Card, Checkbox, Col, Input, Layout, Menu, Row, Select, Space, Steps, Table, Typography, message } from "antd";
import type { AppModel, InterfaceTemplate, ResultRow, ScenarioModel, ScenarioStep } from "./types";
import { loadModel, saveModel } from "./storage";

const { Sider, Content } = Layout;
const { Title, Text } = Typography;

const JMX_DEFAULT_TEMPLATES: InterfaceTemplate[] = [
  { id: "authInfo", name: "authInfo", method: "POST", path: "/auth/v1/info", headers: { "Content-Type": "application/json" }, bodyTemplate: "{\"username\":\"${username}\"}", extractors: [{ key: "preTicket", jsonPath: "$.data.preTicket" }] },
  { id: "mfa", name: "mfa", method: "POST", path: "/auth/v1/mfa", headers: { "Content-Type": "application/json" }, bodyTemplate: "{\"username\":\"${username}\",\"code\":\"${code}\"}", extractors: [] },
  { id: "login", name: "login", method: "POST", path: "/auth/v1/login", headers: { "Content-Type": "application/json" }, bodyTemplate: "{\"username\":\"${username}\",\"preTicket\":\"${preTicket}\"}", extractors: [{ key: "token", jsonPath: "$.data.token" }] },
  { id: "accessPolicy", name: "accessPolicy", method: "POST", path: "/auth/v1/access-policy", headers: { "Content-Type": "application/json", Authorization: "Bearer ${token}" }, bodyTemplate: "{\"username\":\"${username}\"}", extractors: [] }
];

type ViewKey = "interfaces" | "scenario" | "run" | "result" | "report";
type SummaryFile = { total_steps: number; successful_steps: number; failed_steps: number; overall_rps: number; overall_p95_ms: number; overall_p99_ms: number; steps: Record<string, { count: number; success: number; fail: number; rps: number; p95_ms: number; p99_ms: number }> };

export default function AppShellClean() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [view, setView] = useState<ViewKey>("interfaces");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, true])));
  const [rows, setRows] = useState<ResultRow[]>([]);
  const summaryInputRef = useRef<HTMLInputElement>(null);

  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);
  const byLabel = new Map(rows.filter((r) => r.key !== "overall").map((r) => [r.label, r]));
  const treeData = useMemo(() => {
    const sc = model.scenarios.map((s) => {
      const children = s.steps.map((x) => byLabel.get(x.alias) || byLabel.get(x.templateId)).filter(Boolean).map((r) => ({ ...r!, key: `if:${s.id}:${r!.label}` }));
      const sum = children.reduce((a, c) => ({ samples: a.samples + c.samples, success: a.success + c.success, fail: a.fail + c.fail, tps: a.tps + c.tps, p95: Math.max(a.p95, c.p95), p99: Math.max(a.p99, c.p99) }), { samples: 0, success: 0, fail: 0, tps: 0, p95: 0, p99: 0 });
      return { key: `sc:${s.id}`, label: s.name, samples: sum.samples, success: sum.success, fail: sum.fail, tps: Number(sum.tps.toFixed(2)), p95: sum.p95, p99: sum.p99, children };
    });
    const total = sc.reduce((a, c) => ({ samples: a.samples + c.samples, success: a.success + c.success, fail: a.fail + c.fail, tps: a.tps + c.tps, p95: Math.max(a.p95, c.p95), p99: Math.max(a.p99, c.p99) }), { samples: 0, success: 0, fail: 0, tps: 0, p95: 0, p99: 0 });
    return [{ key: "total", label: "总体", ...total, children: sc }];
  }, [model.scenarios, rows]);

  const patch = (next: AppModel) => { setModel(next); saveModel(next); };
  const move = <T,>(arr: T[], i: number, j: number) => { const n = [...arr]; const [x] = n.splice(i, 1); n.splice(j, 0, x); return n; };

  const importJmxDefault = () => {
    const merged = [...model.templates];
    for (const t of JMX_DEFAULT_TEMPLATES) { const i = merged.findIndex((x) => x.id === t.id || x.name === t.name); if (i >= 0) merged[i] = t; else merged.push(t); }
    patch({ ...model, templates: merged }); message.success("已导入 JMX 默认模板");
  };

  const createScenario = () => {
    const name = newScenarioName.trim(); if (!name) return;
    const id = `scenario_${Date.now()}`; const next: ScenarioModel = { id, name, steps: [] };
    patch({ ...model, scenarios: [...model.scenarios, next], activeScenarioId: id });
    setRunOrder([...runOrder, id]); setRunEnabled({ ...runEnabled, [id]: true }); setNewScenarioName("");
  };

  const addStepToScenario = () => {
    if (!activeScenario || !newStepTemplateId) return;
    const tpl = model.templates.find((x) => x.id === newStepTemplateId); if (!tpl) return;
    const alias = `${tpl.name}_${activeScenario.steps.length + 1}`;
    const step: ScenarioStep = { templateId: tpl.id, alias, dependsOn: [], variableBindings: [] };
    const updated = { ...activeScenario, steps: [...activeScenario.steps, step] };
    patch({ ...model, scenarios: model.scenarios.map((s) => (s.id === updated.id ? updated : s)) });
  };

  const loadSummary = async (f?: File) => {
    if (!f) return;
    const text = await f.text(); const s = JSON.parse(text) as SummaryFile;
    const out: ResultRow[] = [{ key: "overall", label: "overall", samples: s.total_steps, success: s.successful_steps, fail: s.failed_steps, avgMs: 0, minMs: 0, maxMs: 0, stddev: 0, errorRate: 0, tps: Number((s.overall_rps || 0).toFixed(2)), p95: s.overall_p95_ms || 0, p99: s.overall_p99_ms || 0 }];
    for (const [k, v] of Object.entries(s.steps || {})) out.push({ key: k, label: k, samples: v.count, success: v.success, fail: v.fail, avgMs: 0, minMs: 0, maxMs: 0, stddev: 0, errorRate: 0, tps: Number((v.rps || 0).toFixed(2)), p95: v.p95_ms || 0, p99: v.p99_ms || 0 });
    setRows(out); message.success("summary.json 导入成功");
  };

  const runRows = runOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter(Boolean) as ScenarioModel[];

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Row justify="space-between"><Col><Title level={3} style={{ margin: 0 }}>QUIC 压测工具</Title><Text type="secondary">目标 → 配置接口 → 配置场景和参数 → 开始执行 → 结果展示 → 导出报告</Text></Col></Row>
      </Card>
      <Card className="steps-card" bordered={false}><Steps current={{ interfaces: 1, scenario: 2, run: 3, result: 4, report: 5 }[view]} items={[{ title: "目标" }, { title: "配置接口" }, { title: "配置场景和参数" }, { title: "开始执行" }, { title: "结果展示" }, { title: "导出报告" }]} /></Card>
      <Layout className="tree-layout">
        <Sider width={250} className="tree-sider"><Menu mode="inline" selectedKeys={[view]} items={[{ key: "interfaces", label: "接口库" }, { key: "scenario", label: "场景设计" }, { key: "run", label: "执行计划" }, { key: "result", label: "结果展示" }, { key: "report", label: "导出报告" }]} onClick={(e) => setView(e.key as ViewKey)} /></Sider>
        <Content className="tree-content">
          {view === "interfaces" && <Card bordered={false}><Space style={{ marginBottom: 12 }}><Button type="primary" onClick={importJmxDefault}>导入 JMX 默认模板</Button></Space><Table rowKey="id" pagination={false} dataSource={model.templates} columns={[{ title: "名称", dataIndex: "name" }, { title: "方法", dataIndex: "method", width: 90 }, { title: "路径", dataIndex: "path" }]} /></Card>}
          {view === "scenario" && <Card bordered={false}><Space style={{ marginBottom: 12 }}><Select style={{ width: 220 }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patch({ ...model, activeScenarioId: v })} /><Input style={{ width: 200 }} placeholder="新场景名称" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} /><Button onClick={createScenario}>创建场景</Button></Space><Space style={{ marginBottom: 12 }}><Select style={{ width: 360 }} placeholder="接口库接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} /><Button type="primary" onClick={addStepToScenario}>添加到场景</Button></Space><Table rowKey="alias" pagination={false} dataSource={activeScenario?.steps || []} columns={[{ title: "接口别名", dataIndex: "alias" }, { title: "模板ID", dataIndex: "templateId" }, { title: "顺序", render: (_, r: ScenarioStep, i) => <Space><Button size="small" onClick={() => activeScenario && patch({ ...model, scenarios: model.scenarios.map((s) => s.id === activeScenario.id ? { ...activeScenario, steps: i > 0 ? move(activeScenario.steps, i, i - 1) : activeScenario.steps } : s) })}>上移</Button><Button size="small" onClick={() => activeScenario && patch({ ...model, scenarios: model.scenarios.map((s) => s.id === activeScenario.id ? { ...activeScenario, steps: i < activeScenario.steps.length - 1 ? move(activeScenario.steps, i, i + 1) : activeScenario.steps } : s) })}>下移</Button></Space> }]} /></Card>}
          {view === "run" && <Card bordered={false}><Title level={5}>场景执行计划（勾选 + 排序）</Title><Table rowKey="id" pagination={false} dataSource={runRows} columns={[{ title: "启用", width: 80, render: (_, s: ScenarioModel) => <Checkbox checked={!!runEnabled[s.id]} onChange={(e) => setRunEnabled({ ...runEnabled, [s.id]: e.target.checked })} /> }, { title: "场景", dataIndex: "name" }, { title: "顺序", width: 140, render: (_, s: ScenarioModel) => { const i = runOrder.indexOf(s.id); return <Space><Button size="small" onClick={() => i > 0 && setRunOrder(move(runOrder, i, i - 1))}>上移</Button><Button size="small" onClick={() => i < runOrder.length - 1 && setRunOrder(move(runOrder, i, i + 1))}>下移</Button></Space>; } }]} /><Text type="secondary">执行顺序：{runOrder.filter((id) => runEnabled[id]).join(" → ") || "未选择场景"}</Text></Card>}
          {view === "result" && <Card bordered={false}><Space style={{ marginBottom: 12 }}><Button type="primary" onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button><Text type="secondary">按总体 → 场景 → 接口分层展示</Text></Space><input ref={summaryInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => loadSummary(e.target.files?.[0])} /><Table rowKey="key" pagination={false} dataSource={treeData as any} defaultExpandAllRows columns={[{ title: "Label", dataIndex: "label" }, { title: "样本", dataIndex: "samples", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "TPS", dataIndex: "tps", width: 90 }, { title: "P95", dataIndex: "p95", width: 90 }, { title: "P99", dataIndex: "p99", width: 90 }]} /></Card>}
          {view === "report" && <Card bordered={false}><Space direction="vertical"><Text>报告结构：总体 → 场景 → 接口</Text><Text>导出格式：Excel / HTML</Text><Text>导出范围：最近7天 / 自定义区间 / 多次结果汇总</Text></Space></Card>}
        </Content>
      </Layout>
    </div>
  );
}
