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
  Modal,
  Row,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message
} from "antd";
import ReactECharts from "echarts-for-react";
import { loadModel, saveModel } from "./storage";
import type { AppModel, InterfaceTemplate, ResultRow } from "./types";

const { Title, Text } = Typography;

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

export default function AppModern() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [running, setRunning] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);

  const cmdLine = useMemo(() => buildCommand(model), [model]);
  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);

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
    setRows([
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
        key: "login",
        label: "login",
        samples: 2500,
        success: 2491,
        fail: 9,
        avgMs: 43,
        minMs: 11,
        maxMs: 281,
        stddev: 15.6,
        errorRate: 0.36,
        tps: 208.4,
        p95: 69,
        p99: 92
      }
    ]);
  }

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Row justify="space-between" align="middle">
          <Col>
            <Title level={3} style={{ margin: 0 }}>
              QUIC 压测工具（现代版 MVP）
            </Title>
            <Text type="secondary">目标 → 配置接口 → 配置场景和参数 → 开始执行 → 结果展示 → 导出报告</Text>
          </Col>
          <Col>
            <Space>
              <Text>语言</Text>
              <Select
                style={{ width: 130 }}
                value={model.language}
                options={[
                  { label: "中文", value: "zh" },
                  { label: "English", value: "en" }
                ]}
                onChange={(v) => patch({ ...model, language: v })}
              />
            </Space>
          </Col>
        </Row>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps
          current={3}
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

      <Tabs
        size="large"
        items={[
          {
            key: "goal",
            label: "目标",
            children: (
              <Card bordered={false}>
                <Input.TextArea rows={4} value={model.goal} onChange={(e) => patch({ ...model, goal: e.target.value })} />
              </Card>
            )
          },
          {
            key: "interfaces",
            label: "配置接口",
            children: (
              <Card bordered={false}>
                <Space style={{ marginBottom: 12 }}>
                  <Button type="primary" onClick={addTemplate}>
                    新增接口模板
                  </Button>
                  <Button onClick={() => message.info("支持模板勾选为主，保留手工新增。")}>模板勾选模式</Button>
                </Space>
                <Table
                  rowKey="id"
                  pagination={false}
                  dataSource={model.templates}
                  columns={[
                    { title: "名称", dataIndex: "name" },
                    { title: "方法", dataIndex: "method", width: 100 },
                    { title: "路径", dataIndex: "path" },
                    { title: "提取变量", render: (_, r: InterfaceTemplate) => r.extractors.map((x) => <Tag key={x.key}>{x.key}</Tag>) },
                    {
                      title: "操作",
                      width: 160,
                      render: (_, r: InterfaceTemplate) => (
                        <Space>
                          <Button
                            size="small"
                            onClick={() => {
                              setEditingTemplate(r);
                              setTemplateModalOpen(true);
                            }}
                          >
                            编辑
                          </Button>
                          <Button
                            size="small"
                            danger
                            onClick={() => patch({ ...model, templates: model.templates.filter((x) => x.id !== r.id) })}
                          >
                            删除
                          </Button>
                        </Space>
                      )
                    }
                  ]}
                />
              </Card>
            )
          },
          {
            key: "scenario",
            label: "配置场景和参数",
            children: (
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
                    </Space>
                  </Col>
                </Row>
                <Divider />
                <Table
                  rowKey="alias"
                  pagination={false}
                  dataSource={activeScenario?.steps || []}
                  columns={[
                    { title: "接口别名", dataIndex: "alias" },
                    { title: "模板 ID", dataIndex: "templateId" },
                    { title: "依赖", render: (_, r) => (r.dependsOn.length ? r.dependsOn.join(", ") : "-") },
                    { title: "变量绑定", render: (_, r) => (r.variableBindings.length ? r.variableBindings.map((b) => `${b.to} <= ${b.from}`).join(", ") : "-") }
                  ]}
                />
              </Card>
            )
          },
          {
            key: "run",
            label: "开始执行",
            children: (
              <Card bordered={false}>
                <Form layout="vertical">
                  <Row gutter={12}>
                    <Col span={6}>
                      <Form.Item label="服务 IP">
                        <Input value={model.run.host} onChange={(e) => patch({ ...model, run: { ...model.run, host: e.target.value } })} />
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label="端口">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.port}
                          onChange={(v) => patch({ ...model, run: { ...model.run, port: Number(v) || 0 } })}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label="并发">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.concurrency}
                          onChange={(v) => patch({ ...model, run: { ...model.run, concurrency: Number(v) || 1 } })}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item label="CSV 文件">
                        <Input value={model.run.csvPath} onChange={(e) => patch({ ...model, run: { ...model.run, csvPath: e.target.value } })} />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={12}>
                    <Col span={6}>
                      <Form.Item label="时长(秒)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.durationSec}
                          onChange={(v) => patch({ ...model, run: { ...model.run, durationSec: Number(v) || 1 } })}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label="超时(秒)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.timeoutSec}
                          onChange={(v) => patch({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label="模式">
                        <Select
                          value={model.run.mode}
                          options={[
                            { label: "连接复用", value: "reuse_connection" },
                            { label: "新建连接", value: "new_connection" }
                          ]}
                          onChange={(v) => patch({ ...model, run: { ...model.run, mode: v } })}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item label="AccessPolicy RPS">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.accessPolicyRps}
                          onChange={(v) => patch({ ...model, run: { ...model.run, accessPolicyRps: Number(v) || 0 } })}
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={12}>
                    <Col span={6}>
                      <Form.Item label="启用远程">
                        <Switch checked={model.run.remoteEnabled} onChange={(v) => patch({ ...model, run: { ...model.run, remoteEnabled: v } })} />
                      </Form.Item>
                    </Col>
                    <Col span={10}>
                      <Form.Item label="远程地址">
                        <Input
                          value={model.run.remoteUrl}
                          onChange={(e) => patch({ ...model, run: { ...model.run, remoteUrl: e.target.value } })}
                          disabled={!model.run.remoteEnabled}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label="拉取频率(秒)">
                        <InputNumber
                          style={{ width: "100%" }}
                          value={model.run.remotePullSec}
                          onChange={(v) => patch({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 } })}
                          disabled={!model.run.remoteEnabled}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={4}>
                      <Form.Item label="跳过 TLS 校验">
                        <Switch checked={model.run.insecure} onChange={(v) => patch({ ...model, run: { ...model.run, insecure: v } })} />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Alert type="info" showIcon message="默认仅正式压测。Precheck 手动触发。停止压测会同时停止本地与远程任务。" />
                  <Divider />
                  <Space>
                    <Button type="primary" onClick={startRun} loading={running}>
                      开始压测
                    </Button>
                    <Button danger onClick={stopRun} disabled={!running}>
                      停止压测
                    </Button>
                    <Button onClick={() => navigator.clipboard.writeText(cmdLine)}>复制执行命令</Button>
                    <Button onClick={importSampleResult}>导入示例结果</Button>
                  </Space>
                  <Divider />
                  <Text strong>执行命令（Linux 压测机）</Text>
                  <Input.TextArea rows={3} value={cmdLine} readOnly />
                </Form>
              </Card>
            )
          },
          {
            key: "result",
            label: "结果展示",
            children: (
              <Card bordered={false}>
                <Title level={5}>总览表</Title>
                <Table
                  rowKey="key"
                  pagination={false}
                  dataSource={rows}
                  columns={[
                    { title: "Label", dataIndex: "label" },
                    { title: "样本", dataIndex: "samples" },
                    { title: "成功", dataIndex: "success" },
                    { title: "失败", dataIndex: "fail" },
                    { title: "平均(ms)", dataIndex: "avgMs" },
                    { title: "最小(ms)", dataIndex: "minMs" },
                    { title: "最大(ms)", dataIndex: "maxMs" },
                    { title: "标准差", dataIndex: "stddev" },
                    { title: "异常率(%)", dataIndex: "errorRate" },
                    { title: "TPS(RPS)", dataIndex: "tps" },
                    { title: "P95(ms)", dataIndex: "p95" },
                    { title: "P99(ms)", dataIndex: "p99" }
                  ]}
                />
                <Divider />
                <Title level={5}>接口明细趋势</Title>
                <ReactECharts
                  style={{ height: 320 }}
                  option={{
                    tooltip: { trigger: "axis" },
                    legend: { data: ["TPS", "P95(ms)"] },
                    xAxis: { type: "category", data: rows.map((_, i) => `T${i + 1}`) },
                    yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
                    series: [
                      { type: "line", name: "TPS", data: rows.map((r) => r.tps), smooth: true },
                      { type: "line", name: "P95(ms)", yAxisIndex: 1, data: rows.map((r) => r.p95), smooth: true }
                    ]
                  }}
                />
              </Card>
            )
          },
          {
            key: "report",
            label: "导出报告",
            children: (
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
            )
          }
        ]}
      />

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
