import { useMemo, useRef, useState } from "react";
import { Button, Card, Checkbox, Input, Layout, Menu, Modal, Select, Space, Steps, Table, Typography, message } from "antd";
import type { AppModel, InterfaceTemplate, ResultRow, ScenarioModel, ScenarioStep } from "./types";
import { loadModel, saveModel } from "./storage";
import { JMX_DEFAULT_TEMPLATES } from "./defaults_jmx";
import type { JmxImportPreview } from "./jmx_import_v2";
import { parseJmxPreviewV2 } from "./jmx_import_v2";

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

function move<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function normalizeImported(preview: JmxImportPreview, existing: InterfaceTemplate[], replaceTemplates: boolean): JmxImportPreview {
  const idMap = new Map<string, string>();
  const used = new Set<string>(replaceTemplates ? [] : existing.map((t) => t.id));
  const templates: InterfaceTemplate[] = [];

  for (const tpl of preview.templates) {
    let nextId = tpl.id;
    let idx = 2;
    while (used.has(nextId)) {
      nextId = `${tpl.id}_${idx}`;
      idx += 1;
    }
    used.add(nextId);
    idMap.set(tpl.id, nextId);
    templates.push({ ...tpl, id: nextId });
  }

  const aliasUsed = new Set<string>();
  const steps = preview.autoScenario.steps.map((step) => {
    const remappedId = idMap.get(step.templateId) || step.templateId;
    let alias = step.alias;
    let i = 2;
    while (aliasUsed.has(alias)) {
      alias = `${step.alias}_${i}`;
      i += 1;
    }
    aliasUsed.add(alias);
    return { ...step, templateId: remappedId, alias };
  });

  return {
    templates,
    autoScenario: {
      ...preview.autoScenario,
      steps
    }
  };
}

export default function AppShellJmxV3() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [view, setView] = useState<ViewKey>("interfaces");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runOrder, setRunOrder] = useState<string[]>(model.scenarios.map((s) => s.id));
  const [runEnabled, setRunEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(model.scenarios.map((s) => [s.id, true])));
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [preview, setPreview] = useState<JmxImportPreview | null>(null);
  const [previewFileName, setPreviewFileName] = useState("");
  const summaryInputRef = useRef<HTMLInputElement>(null);
  const jmxInputRef = useRef<HTMLInputElement>(null);

  const patchModel = (next: AppModel) => {
    setModel(next);
    saveModel(next);
  };

  const patchScenario = (scenario: ScenarioModel) => {
    patchModel({
      ...model,
      scenarios: model.scenarios.map((s) => (s.id === scenario.id ? scenario : s))
    });
  };

  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);

  const importBuiltin = () => {
    patchModel({ ...model, templates: [...JMX_DEFAULT_TEMPLATES] });
    message.success("已导入内置模板");
  };

  const readJmx = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseJmxPreviewV2(text);
      setPreview(parsed);
      setPreviewFileName(file.name);
    } catch (e) {
      message.error(`JMX 解析失败: ${(e as Error).message}`);
    }
  };

  const applyImport = (replaceTemplates: boolean) => {
    if (!preview) return;
    const normalized = normalizeImported(preview, model.templates, replaceTemplates);
    const scenarioId = `scenario_${Date.now()}`;
    const scenarioName = `${previewFileName || "JMX"} 导入场景`;
    const nextScenario: ScenarioModel = {
      ...normalized.autoScenario,
      id: scenarioId,
      name: scenarioName
    };

    const nextTemplates = replaceTemplates ? normalized.templates : [...model.templates, ...normalized.templates];
    patchModel({
      ...model,
      templates: nextTemplates,
      scenarios: [...model.scenarios, nextScenario],
      activeScenarioId: scenarioId
    });
    setRunOrder((prev) => [...prev, scenarioId]);
    setRunEnabled((prev) => ({ ...prev, [scenarioId]: true }));
    setPreview(null);
    message.success(`已导入 ${normalized.templates.length} 个接口，并创建场景`);
  };

  const createScenario = () => {
    const name = newScenarioName.trim();
    if (!name) {
      message.warning("请输入场景名称");
      return;
    }
    const id = `scenario_${Date.now()}`;
    const created: ScenarioModel = { id, name, steps: [] };
    patchModel({ ...model, scenarios: [...model.scenarios, created], activeScenarioId: id });
    setRunOrder((prev) => [...prev, id]);
    setRunEnabled((prev) => ({ ...prev, [id]: true }));
    setNewScenarioName("");
  };

  const deleteScenario = () => {
    if (!activeScenario || model.scenarios.length <= 1) {
      message.warning("至少保留一个场景");
      return;
    }
    const remain = model.scenarios.filter((s) => s.id !== activeScenario.id);
    patchModel({ ...model, scenarios: remain, activeScenarioId: remain[0].id });
    setRunOrder((prev) => prev.filter((id) => id !== activeScenario.id));
    setRunEnabled((prev) => {
      const next = { ...prev };
      delete next[activeScenario.id];
      return next;
    });
  };

  const addStepToScenario = () => {
    if (!activeScenario || !newStepTemplateId) {
      message.warning("请选择接口模板");
      return;
    }
    const tpl = model.templates.find((x) => x.id === newStepTemplateId);
    if (!tpl) return;
    const step: ScenarioStep = {
      templateId: tpl.id,
      alias: `${tpl.id}_${activeScenario.steps.length + 1}`,
      dependsOn: [],
      variableBindings: []
    };
    patchScenario({ ...activeScenario, steps: [...activeScenario.steps, step] });
  };

  const removeStep = (index: number) => {
    if (!activeScenario) return;
    patchScenario({ ...activeScenario, steps: activeScenario.steps.filter((_, i) => i !== index) });
  };

  const byLabel = new Map(rows.filter((r) => r.key !== "overall").map((r) => [r.label, r]));

  const resultTree = useMemo(() => {
    const scenarioNodes = model.scenarios.map((scenario) => {
      const children = scenario.steps
        .map((step) => byLabel.get(step.alias) || byLabel.get(step.templateId))
        .filter((x): x is ResultRow => Boolean(x))
        .map((row) => ({ ...row, key: `if:${scenario.id}:${row.key}` }));
      const sum = children.reduce(
        (acc, cur) => ({
          samples: acc.samples + cur.samples,
          success: acc.success + cur.success,
          fail: acc.fail + cur.fail,
          tps: Number((acc.tps + cur.tps).toFixed(2)),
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
        tps: Number((acc.tps + cur.tps).toFixed(2)),
        p95: Math.max(acc.p95, cur.p95),
        p99: Math.max(acc.p99, cur.p99)
      }),
      { samples: 0, success: 0, fail: 0, tps: 0, p95: 0, p99: 0 }
    );
    return [{ key: "total", label: "总体", ...total, children: scenarioNodes }];
  }, [model.scenarios, byLabel]);

  const loadSummary = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      const summary = JSON.parse(text) as SummaryFile;
      const parsed: ResultRow[] = [
        {
          key: "overall",
          label: "overall",
          samples: summary.total_steps || 0,
          success: summary.successful_steps || 0,
          fail: summary.failed_steps || 0,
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
          samples: value.count || 0,
          success: value.success || 0,
          fail: value.fail || 0,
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
    } catch {
      message.error("summary.json 格式错误");
    }
  };

  const runRows = runOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter((x): x is ScenarioModel => Boolean(x));
  const runOrderText = runOrder
    .filter((id) => runEnabled[id])
    .map((id) => model.scenarios.find((s) => s.id === id)?.name || id)
    .join(" → ");

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Title level={3} style={{ margin: 0 }}>
          QUIC 压测工具
        </Title>
        <Text type="secondary">目标 → 配置接口 → 配置场景和参数 → 开始执行 → 结果展示 → 导出报告</Text>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps
          current={{ interfaces: 0, scenario: 1, run: 2, result: 3, report: 4 }[view]}
          items={[{ title: "接口库" }, { title: "场景编排" }, { title: "执行计划" }, { title: "结果展示" }, { title: "导出报告" }]}
        />
      </Card>

      <Layout className="tree-layout">
        <Sider width={220} className="tree-sider">
          <Menu
            mode="inline"
            selectedKeys={[view]}
            items={[
              { key: "interfaces", label: "接口库" },
              { key: "scenario", label: "场景编排" },
              { key: "run", label: "执行计划" },
              { key: "result", label: "结果展示" },
              { key: "report", label: "导出报告" }
            ]}
            onClick={(e) => setView(e.key as ViewKey)}
          />
        </Sider>

        <Content className="tree-content">
          {view === "interfaces" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }} wrap>
                <Button type="primary" onClick={importBuiltin}>
                  导入内置模板
                </Button>
                <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 文件导入</Button>
                <input
                  ref={jmxInputRef}
                  type="file"
                  accept=".jmx,.xml,text/xml,application/xml"
                  style={{ display: "none" }}
                  onChange={(e) => readJmx(e.target.files?.[0])}
                />
              </Space>
              <Table
                rowKey="id"
                pagination={false}
                dataSource={model.templates}
                columns={[
                  { title: "名称", dataIndex: "name", width: 280 },
                  { title: "方法", dataIndex: "method", width: 90 },
                  { title: "路径", dataIndex: "path" },
                  { title: "提取变量", render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" }
                ]}
              />
            </Card>
          )}

          {view === "scenario" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }} wrap>
                <Select
                  style={{ width: 240 }}
                  value={model.activeScenarioId}
                  options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))}
                  onChange={(v) => patchModel({ ...model, activeScenarioId: v })}
                />
                <Input style={{ width: 240 }} placeholder="新场景名称" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
                <Button onClick={createScenario}>创建场景</Button>
                <Button danger onClick={deleteScenario}>
                  删除场景
                </Button>
              </Space>
              <Space style={{ marginBottom: 12 }} wrap>
                <Select
                  style={{ width: 460 }}
                  placeholder="从接口库选择接口"
                  value={newStepTemplateId || undefined}
                  options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))}
                  onChange={setNewStepTemplateId}
                />
                <Button type="primary" onClick={addStepToScenario}>
                  添加到当前场景
                </Button>
              </Space>
              <Table
                rowKey="alias"
                pagination={false}
                dataSource={activeScenario?.steps || []}
                columns={[
                  { title: "接口别名", dataIndex: "alias" },
                  { title: "模板 ID", dataIndex: "templateId" },
                  { title: "依赖", render: (_, row: ScenarioStep) => row.dependsOn.join(", ") || "-" },
                  { title: "变量绑定", render: (_, row: ScenarioStep) => row.variableBindings.map((x) => `${x.from} -> ${x.to}`).join(" | ") || "-" },
                  {
                    title: "顺序",
                    width: 190,
                    render: (_, __, index) => (
                      <Space>
                        <Button
                          size="small"
                          onClick={() => {
                            if (!activeScenario || index <= 0) return;
                            patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index - 1) });
                          }}
                        >
                          上移
                        </Button>
                        <Button
                          size="small"
                          onClick={() => {
                            if (!activeScenario || index >= (activeScenario?.steps.length || 0) - 1) return;
                            patchScenario({ ...activeScenario, steps: move(activeScenario.steps, index, index + 1) });
                          }}
                        >
                          下移
                        </Button>
                        <Button danger size="small" onClick={() => removeStep(index)}>
                          删除
                        </Button>
                      </Space>
                    )
                  }
                ]}
              />
            </Card>
          )}

          {view === "run" && (
            <Card bordered={false}>
              <Table
                rowKey="id"
                pagination={false}
                dataSource={runRows}
                columns={[
                  {
                    title: "启用",
                    width: 80,
                    render: (_, scenario: ScenarioModel) => (
                      <Checkbox
                        checked={Boolean(runEnabled[scenario.id])}
                        onChange={(e) => setRunEnabled((prev) => ({ ...prev, [scenario.id]: e.target.checked }))}
                      />
                    )
                  },
                  { title: "场景", dataIndex: "name" },
                  {
                    title: "顺序",
                    width: 140,
                    render: (_, scenario: ScenarioModel) => {
                      const idx = runOrder.indexOf(scenario.id);
                      return (
                        <Space>
                          <Button size="small" onClick={() => idx > 0 && setRunOrder((prev) => move(prev, idx, idx - 1))}>
                            上移
                          </Button>
                          <Button size="small" onClick={() => idx < runOrder.length - 1 && setRunOrder((prev) => move(prev, idx, idx + 1))}>
                            下移
                          </Button>
                        </Space>
                      );
                    }
                  }
                ]}
              />
              <Text type="secondary">执行顺序：{runOrderText || "未选择场景"}</Text>
            </Card>
          )}

          {view === "result" && (
            <Card bordered={false}>
              <Space style={{ marginBottom: 12 }}>
                <Button type="primary" onClick={() => summaryInputRef.current?.click()}>
                  导入 summary.json
                </Button>
                <Text type="secondary">统计层级：总体 → 场景 → 接口</Text>
              </Space>
              <input
                ref={summaryInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                onChange={(e) => loadSummary(e.target.files?.[0])}
              />
              <Table
                rowKey="key"
                pagination={false}
                dataSource={resultTree as Array<object>}
                defaultExpandAllRows
                columns={[
                  { title: "Label", dataIndex: "label" },
                  { title: "样本数", dataIndex: "samples", width: 100 },
                  { title: "成功", dataIndex: "success", width: 100 },
                  { title: "失败", dataIndex: "fail", width: 100 },
                  { title: "TPS(RPS)", dataIndex: "tps", width: 120 },
                  { title: "P95(ms)", dataIndex: "p95", width: 120 },
                  { title: "P99(ms)", dataIndex: "p99", width: 120 }
                ]}
              />
            </Card>
          )}

          {view === "report" && (
            <Card bordered={false}>
              <Space direction="vertical">
                <Text>报告结构：总体 → 场景 → 接口</Text>
                <Text>导出格式：Excel / HTML</Text>
              </Space>
            </Card>
          )}
        </Content>
      </Layout>

      <Modal
        title={`导入预览 - ${previewFileName || "JMX 文件"}`}
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        width={980}
        footer={[
          <Button key="cancel" onClick={() => setPreview(null)}>
            取消
          </Button>,
          <Button key="append" onClick={() => applyImport(false)}>
            追加导入
          </Button>,
          <Button key="replace" type="primary" danger onClick={() => applyImport(true)}>
            覆盖接口并导入
          </Button>
        ]}
      >
        <Space direction="vertical" style={{ width: "100%" }} size={10}>
          <Text>识别接口数：{preview?.templates.length || 0}</Text>
          <Text>自动场景步骤数：{preview?.autoScenario.steps.length || 0}</Text>
          <Table
            rowKey="id"
            pagination={{ pageSize: 8 }}
            dataSource={preview?.templates || []}
            columns={[
              { title: "模板ID", dataIndex: "id", width: 180 },
              { title: "名称", dataIndex: "name", width: 260 },
              { title: "方法", dataIndex: "method", width: 80 },
              { title: "路径", dataIndex: "path" },
              { title: "提取变量", render: (_, row) => row.extractors.map((x) => x.key).join(", ") || "-" }
            ]}
          />
        </Space>
      </Modal>
    </div>
  );
}
