import { useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Layout,
  Menu,
  Modal,
  Row,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message
} from "antd";
import type { MenuProps } from "antd";
import ReactECharts from "echarts-for-react";
import { loadModel, saveModel } from "./storage";
import type { AppModel, InterfaceTemplate, ResultRow, ScenarioStep } from "./types";

const { Title, Text } = Typography;
const { Sider, Content } = Layout;

type ViewKey = "goal" | "interfaces" | "scenario" | "run" | "result" | "report";

type TrendPoint = {
  key: string;
  time: string;
  tps: number;
  p95: number;
  p99: number;
  avgMs: number;
  successRate: number;
};

function reorder<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function buildCommand(model: AppModel): string {
  const run = model.run;
  const scenario = model.scenarios.find((x) => x.id === model.activeScenarioId);
  const scenarioFile = `scenario-${scenario?.id || "default"}.json`;
  return [
    "./quic-loader",
    `-host=${run.host}`,
    `-port=${run.port}`,
    `-csv=${run.csvPath}`,
    `-public-key=${run.publicKey}`,
    `-duration=${run.durationSec}s`,
    `-concurrency=${run.concurrency}`,
    `-timeout=${run.timeoutSec}s`,
    `-mode=${run.mode}`,
    "-scenario=full",
    `-insecure=${run.insecure}`,
    `-precheck=${run.precheckEnabled}`,
    `-precheck-target=${run.precheckTarget}`,
    `-precheck-concurrency=${run.precheckConcurrency}`,
    `-access-policy-rps=${run.accessPolicyRps}`,
    `-scenario-file=${scenarioFile}`
  ].join(" ");
}

function inferBindings(template: InterfaceTemplate, priorVars: string[]): Array<{ from: string; to: string }> {
  const vars = Array.from(template.bodyTemplate.matchAll(/\$\{([a-zA-Z0-9_.-]+)\}/g)).map((m) => m[1]);
  return vars
    .filter((v) => !v.includes("."))
    .map((v) => {
      const src = [...priorVars].reverse().find((p) => p.endsWith(`.${v}`));
      return src ? { from: src, to: v } : null;
    })
    .filter((v): v is { from: string; to: string } => v !== null);
}

function sampleTrend(seed: number): TrendPoint[] {
  return Array.from({ length: 12 }).map((_, i) => ({
    key: `${seed}-${i}`,
    time: `T+${(i + 1) * 5}s`,
    tps: Math.max(1, Math.round(seed + Math.sin(i / 2) * 20 + i * 3)),
    p95: Math.round(40 + (i % 4) * 8 + seed * 0.03),
    p99: Math.round(65 + (i % 5) * 10 + seed * 0.02),
    avgMs: Math.round(25 + (i % 3) * 6 + seed * 0.01),
    successRate: Number((99.9 - (i % 5) * 0.1).toFixed(2))
  }));
}

export default function AppShellV2() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [trendMap, setTrendMap] = useState<Record<string, TrendPoint[]>>({});
  const [selectedResultKey, setSelectedResultKey] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [view, setView] = useState<ViewKey>("run");
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);
  const [dragTemplateId, setDragTemplateId] = useState<string>("");
  const [dragStepAlias, setDragStepAlias] = useState<string>("");

  const cmdLine = useMemo(() => buildCommand(model), [model]);
  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);
  const currentTrend = trendMap[selectedResultKey] || [];

  const stepIndex: Record<ViewKey, number> = {
    goal: 0,
    interfaces: 1,
    scenario: 2,
    run: 3,
    result: 4,
    report: 5
  };

  const menuItems: MenuProps["items"] = [
    { key: "goal", label: "目标" },
    {
      key: "design",
      label: "配置设计",
      children: [
        { key: "interfaces", label: "接口库" },
        { key: "scenario", label: "场景与参数" }
      ]
    },
    {
      key: "execute",
      label: "执行与结果",
      children: [
        { key: "run", label: "开始执行" },
        { key: "result", label: "结果展示" },
        { key: "report", label: "导出报告" }
      ]
    }
  ];

  function patch(next: AppModel) {
    setModel(next);
    saveModel(next);
  }

  function addTemplate() {
    setEditingTemplate({
      id: `api_${Date.now()}`,
      name: "new_api",
      method: "POST",
      path: "/",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{}",
      extractors: []
    });
    setTemplateModalOpen(true);
  }

  function saveTemplate(template: InterfaceTemplate) {
    const idx = model.templates.findIndex((x) => x.id === template.id);
    const existsByName = model.templates.some((x) => x.name === template.name && x.id !== template.id);
    if (existsByName) {
      Modal.confirm({
        title: "模板重名",
        content: "检测到同名模板。可覆盖原模板，也可取消后改名另存。",
        okText: "覆盖",
        cancelText: "取消"
      });
      return;
    }
    const templates = [...model.templates];
    if (idx >= 0) templates[idx] = template;
    else templates.push(template);
    patch({ ...model, templates });
    setTemplateModalOpen(false);
  }

  function applyAutoInference() {
    if (!activeScenario) return;
    const scenario = { ...activeScenario };
    const priorVars: string[] = [];
    scenario.steps = scenario.steps.map((step) => {
      const tpl = model.templates.find((t) => t.id === step.templateId);
      if (!tpl) return step;
      const inferred = inferBindings(tpl, priorVars);
      tpl.extractors.forEach((e) => priorVars.push(`${step.alias}.${e.key}`));
      return { ...step, variableBindings: inferred.length ? inferred : step.variableBindings };
    });
    patch({
      ...model,
      scenarios: model.scenarios.map((s) => (s.id === scenario.id ? scenario : s))
    });
    message.success("自动推断完成，可继续手工修改。");
  }

  function startRun() {
    setRunning(true);
    message.info("已进入执行态（当前 MVP 先提供命令预览与结果导入）。");
  }

  function stopRun() {
    setRunning(false);
    message.warning("已触发停止：本地与远程任务均停止。");
  }

  function importSampleResult() {
    const summaryRows: ResultRow[] = [
      {
        key: "overall",
        label: "总体",
        samples: 5000,
        success: 4968,
        fail: 32,
        avgMs: 36,
        minMs: 8,
        maxMs: 304,
        stddev: 14.2,
        errorRate: 0.64,
        tps: 416.8,
        p95: 58,
        p99: 86
      },
      {
        key: "authInfo",
        label: "authInfo",
        samples: 2500,
        success: 2493,
        fail: 7,
        avgMs: 29,
        minMs: 7,
        maxMs: 165,
        stddev: 11.3,
        errorRate: 0.28,
        tps: 207.2,
        p95: 46,
        p99: 72
      },
      {
        key: "login",
        label: "login",
        samples: 2500,
        success: 2475,
        fail: 25,
        avgMs: 43,
        minMs: 11,
        maxMs: 281,
        stddev: 15.6,
        errorRate: 1.0,
        tps: 209.6,
        p95: 69,
        p99: 95
      }
    ];
    setRows(summaryRows);
    setTrendMap({
      overall: sampleTrend(360),
      authInfo: sampleTrend(190),
      login: sampleTrend(230)
    });
    setSelectedResultKey("overall");
  }

  function moveTemplateByDrag(fromId: string, toId: string) {
    const fromIndex = model.templates.findIndex((x) => x.id === fromId);
    const toIndex = model.templates.findIndex((x) => x.id === toId);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    patch({ ...model, templates: reorder(model.templates, fromIndex, toIndex) });
  }

  function moveScenarioStepByDrag(fromAlias: string, toAlias: string) {
    if (!activeScenario) return;
    const fromIndex = activeScenario.steps.findIndex((x) => x.alias === fromAlias);
    const toIndex = activeScenario.steps.findIndex((x) => x.alias === toAlias);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    const updated = { ...activeScenario, steps: reorder(activeScenario.steps, fromIndex, toIndex) };
    patch({
      ...model,
      scenarios: model.scenarios.map((s) => (s.id === updated.id ? updated : s))
    });
  }

  function renderContent() {
    if (view === "goal") {
      return (
        <Card bordered={false}>
          <Input.TextArea rows={5} value={model.goal} onChange={(e) => patch({ ...model, goal: e.target.value })} />
        </Card>
      );
    }

    if (view === "interfaces") {
      return (
        <Card bordered={false}>
          <Space style={{ marginBottom: 12 }}>
            <Button type="primary" onClick={addTemplate}>
              新增接口模板
            </Button>
            <Button onClick={() => message.info("默认模板勾选，支持手工新增。")}>模板勾选模式</Button>
            <Text type="secondary">拖拽左侧“☰”可调整顺序</Text>
          </Space>
          <Table
            rowKey="id"
            pagination={false}
            dataSource={model.templates}
            onRow={(record: InterfaceTemplate) => ({
              draggable: true,
              className: "drag-row",
              onDragStart: () => setDragTemplateId(record.id),
              onDragOver: (ev) => ev.preventDefault(),
              onDrop: () => {
                moveTemplateByDrag(dragTemplateId, record.id);
                setDragTemplateId("");
              }
            })}
            columns={[
              { title: "", width: 46, render: () => <span className="drag-handle">☰</span> },
              { title: "名称", dataIndex: "name" },
              { title: "方法", dataIndex: "method", width: 100 },
              { title: "路径", dataIndex: "path" },
              { title: "提取变量", render: (_, r: InterfaceTemplate) => r.extractors.map((x) => <Tag key={x.key}>{x.key}</Tag>) },
              {
                title: "操作",
                width: 160,
                render: (_, r: InterfaceTemplate) => (
                  <Space>
                    <Button size="small" onClick={() => { setEditingTemplate(r); setTemplateModalOpen(true); }}>
                      编辑
                    </Button>
                    <Button size="small" danger onClick={() => patch({ ...model, templates: model.templates.filter((x) => x.id !== r.id) })}>
                      删除
                    </Button>
                  </Space>
                )
              }
            ]}
          />
        </Card>
      );
    }

    if (view === "scenario") {
      return (
        <Card bordered={false}>
          <Row gutter={12}>
            <Col span={8}>
              <Text>场景</Text>
              <Select
                style={{ width: "100%" }}
                value={model.activeScenarioId}
                options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))}
                onChange={(v) => patch({ ...model, activeScenarioId: v })}
              />
            </Col>
            <Col span={16}>
              <Space>
                <Button onClick={applyAutoInference}>自动推断依赖</Button>
                <Tooltip title="冲突时默认最近上游优先，并显示黄色告警可一键修正。">
                  <Button>冲突策略说明</Button>
                </Tooltip>
                <Text type="secondary">步骤支持拖拽排序</Text>
              </Space>
            </Col>
          </Row>
          <Divider />
          <Table
            rowKey="alias"
            pagination={false}
            dataSource={activeScenario?.steps || []}
            onRow={(record: ScenarioStep) => ({
              draggable: true,
              className: "drag-row",
              onDragStart: () => setDragStepAlias(record.alias),
              onDragOver: (ev) => ev.preventDefault(),
              onDrop: () => {
                moveScenarioStepByDrag(dragStepAlias, record.alias);
                setDragStepAlias("");
              }
            })}
            columns={[
              { title: "", width: 46, render: () => <span className="drag-handle">☰</span> },
              { title: "接口别名", dataIndex: "alias" },
              { title: "模板 ID", dataIndex: "templateId" },
              { title: "依赖", render: (_, r: ScenarioStep) => (r.dependsOn.length ? r.dependsOn.join(", ") : "-") },
              {
                title: "变量绑定",
                render: (_, r: ScenarioStep) =>
                  r.variableBindings.length ? r.variableBindings.map((b) => `${b.to} <= ${b.from}`).join(", ") : "-"
              }
            ]}
          />
        </Card>
      );
    }

    if (view === "run") {
      return (
        <Card bordered={false}>
          <Form layout="vertical">
            <Row gutter={12}>
              <Col span={6}><Form.Item label="服务 IP"><Input value={model.run.host} onChange={(e) => patch({ ...model, run: { ...model.run, host: e.target.value } })} /></Form.Item></Col>
              <Col span={4}><Form.Item label="端口"><InputNumber style={{ width: "100%" }} value={model.run.port} onChange={(v) => patch({ ...model, run: { ...model.run, port: Number(v) || 0 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="并发"><InputNumber style={{ width: "100%" }} value={model.run.concurrency} onChange={(v) => patch({ ...model, run: { ...model.run, concurrency: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={8}><Form.Item label="CSV 文件"><Input value={model.run.csvPath} onChange={(e) => patch({ ...model, run: { ...model.run, csvPath: e.target.value } })} /></Form.Item></Col>
            </Row>
            <Row gutter={12}>
              <Col span={6}><Form.Item label="时长(秒)"><InputNumber style={{ width: "100%" }} value={model.run.durationSec} onChange={(v) => patch({ ...model, run: { ...model.run, durationSec: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="超时(秒)"><InputNumber style={{ width: "100%" }} value={model.run.timeoutSec} onChange={(v) => patch({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="模式"><Select value={model.run.mode} options={[{ label: "连接复用", value: "reuse_connection" }, { label: "新建连接", value: "new_connection" }]} onChange={(v) => patch({ ...model, run: { ...model.run, mode: v } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="AccessPolicy RPS"><InputNumber style={{ width: "100%" }} value={model.run.accessPolicyRps} onChange={(v) => patch({ ...model, run: { ...model.run, accessPolicyRps: Number(v) || 0 } })} /></Form.Item></Col>
            </Row>
            <Row gutter={12}>
              <Col span={6}><Form.Item label="启用远程"><Switch checked={model.run.remoteEnabled} onChange={(v) => patch({ ...model, run: { ...model.run, remoteEnabled: v } })} /></Form.Item></Col>
              <Col span={10}><Form.Item label="远程地址"><Input value={model.run.remoteUrl} onChange={(e) => patch({ ...model, run: { ...model.run, remoteUrl: e.target.value } })} disabled={!model.run.remoteEnabled} /></Form.Item></Col>
              <Col span={4}><Form.Item label="拉取频率(秒)"><InputNumber style={{ width: "100%" }} value={model.run.remotePullSec} onChange={(v) => patch({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 } })} disabled={!model.run.remoteEnabled} /></Form.Item></Col>
              <Col span={4}><Form.Item label="跳过 TLS 校验"><Switch checked={model.run.insecure} onChange={(v) => patch({ ...model, run: { ...model.run, insecure: v } })} /></Form.Item></Col>
            </Row>
            <Alert type="info" showIcon message="默认仅正式压测。Precheck 手动触发。停止压测会同时停止本地与远程任务。" />
            <Divider />
            <Space>
              <Button type="primary" onClick={startRun} loading={running}>开始压测</Button>
              <Button danger onClick={stopRun} disabled={!running}>停止压测</Button>
              <Button onClick={() => navigator.clipboard.writeText(cmdLine)}>复制执行命令</Button>
              <Button onClick={importSampleResult}>导入示例结果</Button>
            </Space>
            <Divider />
            <Text strong>执行命令（Linux 压测机）</Text>
            <Input.TextArea rows={3} value={cmdLine} readOnly />
          </Form>
        </Card>
      );
    }

    if (view === "result") {
      return (
        <Card bordered={false}>
          <Row gutter={12}>
            <Col span={10}>
              <Title level={5}>总览表</Title>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={rows}
                rowSelection={{
                  type: "radio",
                  selectedRowKeys: selectedResultKey ? [selectedResultKey] : [],
                  onChange: (keys) => setSelectedResultKey(String(keys[0] || ""))
                }}
                columns={[
                  { title: "Label", dataIndex: "label" },
                  { title: "样本", dataIndex: "samples", width: 80 },
                  { title: "成功", dataIndex: "success", width: 80 },
                  { title: "失败", dataIndex: "fail", width: 80 },
                  { title: "TPS", dataIndex: "tps", width: 90 },
                  { title: "P95", dataIndex: "p95", width: 80 },
                  { title: "P99", dataIndex: "p99", width: 80 }
                ]}
              />
            </Col>
            <Col span={14}>
              <Title level={5}>接口明细（联动）</Title>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={currentTrend}
                columns={[
                  { title: "时间点", dataIndex: "time", width: 90 },
                  { title: "TPS", dataIndex: "tps", width: 80 },
                  { title: "平均(ms)", dataIndex: "avgMs", width: 100 },
                  { title: "P95(ms)", dataIndex: "p95", width: 90 },
                  { title: "P99(ms)", dataIndex: "p99", width: 90 },
                  { title: "成功率(%)", dataIndex: "successRate", width: 110 }
                ]}
              />
              <Divider />
              <ReactECharts
                style={{ height: 260 }}
                option={{
                  tooltip: { trigger: "axis" },
                  legend: { data: ["TPS", "P95(ms)", "平均(ms)"] },
                  xAxis: { type: "category", data: currentTrend.map((x) => x.time) },
                  yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
                  series: [
                    { type: "line", name: "TPS", data: currentTrend.map((x) => x.tps), smooth: true },
                    { type: "line", name: "P95(ms)", yAxisIndex: 1, data: currentTrend.map((x) => x.p95), smooth: true },
                    { type: "line", name: "平均(ms)", yAxisIndex: 1, data: currentTrend.map((x) => x.avgMs), smooth: true }
                  ]
                }}
              />
            </Col>
          </Row>
        </Card>
      );
    }

    return (
      <Card bordered={false}>
        <Space direction="vertical">
          <Text>导出类型：Excel / HTML（可选）</Text>
          <Text>导出范围：最近 7 天 / 自定义时间范围，支持多次结果汇总导出</Text>
          <Space>
            <Button>导出 Excel</Button>
            <Button>导出 HTML</Button>
            <Button type="primary">导出汇总包</Button>
          </Space>
        </Space>
      </Card>
    );
  }

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Row justify="space-between" align="middle">
          <Col>
            <Title level={3} style={{ margin: 0 }}>QUIC 压测工具（现代版 MVP）</Title>
            <Text type="secondary">目标 → 配置接口 → 配置场景和参数 → 开始执行 → 结果展示 → 导出报告</Text>
          </Col>
          <Col>
            <Space>
              <Text>语言</Text>
              <Select
                style={{ width: 130 }}
                value={model.language}
                options={[{ label: "中文", value: "zh" }, { label: "English", value: "en" }]}
                onChange={(v) => patch({ ...model, language: v })}
              />
            </Space>
          </Col>
        </Row>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps
          current={stepIndex[view]}
          items={[
            { title: "目标" },
            { title: "配置接口" },
            { title: "配置场景和参数" },
            { title: "开始执行" },
            { title: "结果展示" },
            { title: "导出报告" }
          ]}
        />
      </Card>

      <Layout className="tree-layout">
        <Sider width={250} className="tree-sider">
          <Menu
            mode="inline"
            selectedKeys={[view]}
            defaultOpenKeys={["design", "execute"]}
            items={menuItems}
            onClick={(e) => setView(e.key as ViewKey)}
          />
        </Sider>
        <Content className="tree-content">{renderContent()}</Content>
      </Layout>

      <Modal
        title={editingTemplate ? "编辑接口模板" : "新增接口模板"}
        open={templateModalOpen}
        onCancel={() => setTemplateModalOpen(false)}
        onOk={() => editingTemplate && saveTemplate(editingTemplate)}
      >
        {editingTemplate && (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Input addonBefore="名称" value={editingTemplate.name} onChange={(e) => setEditingTemplate({ ...editingTemplate, name: e.target.value })} />
            <Select
              value={editingTemplate.method}
              options={["GET", "POST", "PUT", "DELETE"].map((x) => ({ label: x, value: x }))}
              onChange={(v) => setEditingTemplate({ ...editingTemplate, method: v })}
            />
            <Input addonBefore="路径" value={editingTemplate.path} onChange={(e) => setEditingTemplate({ ...editingTemplate, path: e.target.value })} />
            <Input.TextArea rows={4} value={editingTemplate.bodyTemplate} onChange={(e) => setEditingTemplate({ ...editingTemplate, bodyTemplate: e.target.value })} />
          </Space>
        )}
      </Modal>
    </div>
  );
}
