import { useMemo, useRef, useState } from "react";
import { Button, Card, Checkbox, Col, Input, Layout, Menu, Row, Select, Space, Steps, Table, Typography, message } from "antd";
import type { AppModel, ResultRow, ScenarioModel, ScenarioStep } from "./types";
import { loadModel, saveModel } from "./storage";
import { JMX_DEFAULT_TEMPLATES } from "./defaults_clean";

const { Sider, Content } = Layout;
const { Title, Text } = Typography;

type ViewKey = "interfaces" | "scenario" | "run" | "result" | "report";
type SummaryFile = {
  total_steps: number;
  successful_steps: number;
  failed_steps: number;
  overall_rps: number;
  overall_p95_ms: number;
  overall_p99_ms: number;
  steps: Record<string, { count: number; success: number; fail: number; rps: number; p95_ms: number; p99_ms: number }>;
};

function move<T>(arr: T[], i: number, j: number): T[] {
  const next = [...arr];
  const [item] = next.splice(i, 1);
  next.splice(j, 0, item);
  return next;
}

export default function AppShellJmx() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [view, setView] = useState<ViewKey>("interfaces");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, true])));
  const [rows, setRows] = useState<ResultRow[]>([]);
  const summaryInputRef = useRef<HTMLInputElement>(null);

  const patch = (next: AppModel) => {
    setModel(next);
    saveModel(next);
  };

  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);
  const byLabel = new Map(rows.filter((r) => r.key !== "overall").map((r) => [r.label, r]));
  const treeData = useMemo(() => {
    const scenarioNodes = model.scenarios.map((scenario) => {
      const children = scenario.steps
        .map((step) => byLabel.get(step.alias) || byLabel.get(step.templateId))
        .filter(Boolean)
        .map((row) => ({ ...row!, key: `if:${scenario.id}:${row!.label}` }));
      const sum = children.reduce(
        (acc, cur) => ({
          samples: acc.samples + cur.samples,
          success: acc.success + cur.success,
          fail: acc.fail + cur.fail,
          tps: acc.tps + cur.tps,
          p95: Math.max(acc.p95, cur.p95),
          p99: Math.max(acc.p99, cur.p99)
        }),
        { samples: 0, success: 0, fail: 0, tps: 0, p95: 0, p99: 0 }
      );
      return { key: `sc:${scenario.id}`, label: scenario.name, ...sum, children };
    });
    const total = scenarioNodes.reduce(
      (acc, cur) => ({
        samples: acc.samples + cur.samples,
        success: acc.success + cur.success,
        fail: acc.fail + cur.fail,
        tps: acc.tps + cur.tps,
        p95: Math.max(acc.p95, cur.p95),
        p99: Math.max(acc.p99, cur.p99)
      }),
      { samples: 0, success: 0, fail: 0, tps: 0, p95: 0, p99: 0 }
    );
    return [{ key: "total", label: "总体", ...total, children: scenarioNodes }];
  }, [model.scenarios, rows]);

  const importJmxDefault = () => {
    patch({ ...model, templates: [...JMX_DEFAULT_TEMPLATES] });
    message.success("已按 JMX 导入默认接口模板");
  };

  const createScenario = () => {
    const name = newScenarioName.trim();
    if (!name) return;
    const id = `scenario_${Date.now()}`;
    const nextScenario: ScenarioModel = { id, name, steps: [] };
    patch({ ...model, scenarios: [...model.scenarios, nextScenario], activeScenarioId: id });
    setRunOrder([...runOrder, id]);
    setRunEnabled({ ...runEnabled, [id]: true });
    setNewScenarioName("");
  };

  const addStepToScenario = () => {
    if (!activeScenario || !newStepTemplateId) return;
    const tpl = model.templates.find((x) => x.id === newStepTemplateId);
    if (!tpl) return;
    const alias = `${tpl.name}_${activeScenario.steps.length + 1}`;
    const step: ScenarioStep = { templateId: tpl.id, alias, dependsOn: [], variableBindings: [] };
    const updated = { ...activeScenario, steps: [...activeScenario.steps, step] };
    patch({ ...model, scenarios: model.scenarios.map((s) => (s.id === updated.id ? updated : s)) });
  };

  const loadSummary = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    const summary = JSON.parse(text) as SummaryFile;
    const parsed: ResultRow[] = [
      {
        key: "overall",
        label: "overall",
        samples: summary.total_steps,
        success: summary.successful_steps,
        fail: summary.failed_steps,
        avgMs: 0,
        minMs: 0,
        maxMs: 0,
        stddev: 0,
        errorRate: 0,
        tps: Number((summary.overall_rps || 0).toFixed(2)),
        p95: summary.overall_p95_ms || 0,
        p99: summary.overall_p99_ms || 0
      }
    ];
    for (const [name, value] of Object.entries(summary.steps || {})) {
      parsed.push({
        key: name,
        label: name,
        samples: value.count,
        success: value.success,
        fail: value.fail,
        avgMs: 0,
        minMs: 0,
        maxMs: 0,
        stddev: 0,
        errorRate: 0,
        tps: Number((value.rps || 0).toFixed(2)),
        p95: value.p95_ms || 0,
        p99: value.p99_ms || 0
      });
    }
    setRows(parsed);
    message.success("summary.json 导入成功");
  };

  const runRows = runOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter(Boolean) as ScenarioModel[];

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Row justify="space-between">
          <Col>
            <Title level={3} style={{ margin: 0 }}>QUIC 压测工具</Title>
            <Text type="secondary">目标 -> 配置接口 -> 配置场景和参数 -> 开始执行 -> 结果展示 -> 导出报告</Text>
          </Col>
        </Row>
      </Card>
      <Card className="steps-card" bordered={false}>
        <Steps current={{ interfaces: 1, scenario: 2, run: 3, result: 4, report: 5 }[view]} items={[{ title: "目标" }, { title: "配置接口" }, { title: "配置场景和参数" }, { title: "开始执行" }, { title: "结果展示" }, { title: "导出报告" }]} />
      </Card>
      <Layout className="tree-layout">
        <Sider width={250} className="tree-sider">
          <Menu mode="inline" selectedKeys={[view]} items={[{ key: "interfaces", label: "接口库" }, { key: "scenario", label: "场景设计" }, { key: "run", label: "执行计划" }, { key: "result", label: "结果展示" }, { key: "report", label: "导出报告" }]} onClick={(e) => setView(e.key as ViewKey)} />
        </Sider>
        <Content className="tree-content">
          {view === "interfaces" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }}>
                <Button type="primary" onClick={importJmxDefault}>从 JMX 导入默认模板</Button>
              </Space>
              <Table rowKey="id" pagination={false} dataSource={model.templates} columns={[{ title: "名称", dataIndex: "name" }, { title: "方法", dataIndex: "method", width: 90 }, { title: "路径", dataIndex: "path" }]} />
            </Card>
          )}
          {view === "scenario" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }}>
                <Select style={{ width: 220 }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patch({ ...model, activeScenarioId: v })} />
                <Input style={{ width: 220 }} placeholder="新场景名称" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
                <Button onClick={createScenario}>创建场景</Button>
              </Space>
              <Space style={{ marginBottom: 12 }}>
                <Select style={{ width: 360 }} placeholder="从接口库选择接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} />
                <Button type="primary" onClick={addStepToScenario}>添加到场景</Button>
              </Space>
              <Table
                rowKey="alias"
                pagination={false}
                dataSource={activeScenario?.steps || []}
                columns={[
                  { title: "接口别名", dataIndex: "alias" },
                  { title: "模板 ID", dataIndex: "templateId" },
                  {
                    title: "顺序",
                    render: (_, row: ScenarioStep, index) => (
                      <Space>
                        <Button size="small" onClick={() => activeScenario && patch({ ...model, scenarios: model.scenarios.map((s) => s.id === activeScenario.id ? { ...activeScenario, steps: index > 0 ? move(activeScenario.steps, index, index - 1) : activeScenario.steps } : s) })}>上移</Button>
                        <Button size="small" onClick={() => activeScenario && patch({ ...model, scenarios: model.scenarios.map((s) => s.id === activeScenario.id ? { ...activeScenario, steps: index < activeScenario.steps.length - 1 ? move(activeScenario.steps, index, index + 1) : activeScenario.steps } : s) })}>下移</Button>
                      </Space>
                    )
                  }
                ]}
              />
            </Card>
          )}
          {view === "run" && (
            <Card bordered={false}>
              <Title level={5}>场景执行计划</Title>
              <Table
                rowKey="id"
                pagination={false}
                dataSource={runRows}
                columns={[
                  { title: "启用", width: 80, render: (_, scenario: ScenarioModel) => <Checkbox checked={!!runEnabled[scenario.id]} onChange={(e) => setRunEnabled({ ...runEnabled, [scenario.id]: e.target.checked })} /> },
                  { title: "场景", dataIndex: "name" },
                  {
                    title: "顺序",
                    width: 140,
                    render: (_, scenario: ScenarioModel) => {
                      const index = runOrder.indexOf(scenario.id);
                      return (
                        <Space>
                          <Button size="small" onClick={() => index > 0 && setRunOrder(move(runOrder, index, index - 1))}>上移</Button>
                          <Button size="small" onClick={() => index < runOrder.length - 1 && setRunOrder(move(runOrder, index, index + 1))}>下移</Button>
                        </Space>
                      );
                    }
                  }
                ]}
              />
              <Text type="secondary">执行顺序：{runOrder.filter((id) => runEnabled[id]).join(" -> ") || "未选择场景"}</Text>
            </Card>
          )}
          {view === "result" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }}>
                <Button type="primary" onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button>
                <Text type="secondary">结果按 总体 -> 场景 -> 接口 分层统计</Text>
              </Space>
              <input ref={summaryInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => loadSummary(e.target.files?.[0])} />
              <Table rowKey="key" pagination={false} dataSource={treeData as any} defaultExpandAllRows columns={[{ title: "Label", dataIndex: "label" }, { title: "样本", dataIndex: "samples", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "TPS", dataIndex: "tps", width: 90 }, { title: "P95", dataIndex: "p95", width: 90 }, { title: "P99", dataIndex: "p99", width: 90 }]} />
            </Card>
          )}
          {view === "report" && (
            <Card bordered={false}>
              <Space direction="vertical">
                <Text>报告结构：总体 -> 场景 -> 接口</Text>
                <Text>导出格式：Excel / HTML</Text>
              </Space>
            </Card>
          )}
        </Content>
      </Layout>
    </div>
  );
}
