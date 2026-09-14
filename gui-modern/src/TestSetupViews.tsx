import type { RefObject } from "react";
import { Alert, Button, Card, Checkbox, Collapse, Input, InputNumber, Select, Space, Table, Tag, Typography, message } from "antd";
import type { AppModel, InterfaceTemplate, ScenarioModel, ScenarioStep } from "./types";
import type { Agent } from "./managerClient";
import type { RunPhase } from "./runJob";
import { downloadText } from "./download";
import { stringifyPretty } from "./debugLogParser";
import { uniqueStrings } from "./variablePlanner";
import { ActionBar, Field, FieldGrid, Section, Stack, Toolbar } from "./ui/Layout";

const { Text } = Typography;

export type CsvInspectionView = {
  mode: "content" | "preview" | "path";
  required: string[];
  rowCount: number;
  missing: string[];
  emptyInFirstRow: string[];
  previewError: string;
  headers: string[];
};

type EffectiveCsvInput = {
  content: string;
  name: string;
  path: string;
};

type EnvironmentViewProps = {
  model: AppModel;
  activeEnvironment: AppModel["environment"];
  environmentController: string;
  csvInspection: CsvInspectionView;
  csvInputRef: RefObject<HTMLInputElement>;
  patchModel: (next: AppModel) => void;
  patchEnvironment: (patch: Partial<AppModel["environment"]>) => void;
  getEffectiveCsvInput: (preferredPath?: string) => EffectiveCsvInput;
  updateEnvironmentCsvPath: (csvPath: string) => void;
  clearUploadedCsvCache: (notify?: boolean) => void;
  readCsvForRemote: (file?: File) => Promise<unknown>;
  applyEnvironmentToExecution: () => void;
  onNextSeed: () => void;
  onOpenLoadEnvironment: () => void;
};

export function EnvironmentView({
  model,
  activeEnvironment,
  environmentController,
  csvInspection,
  csvInputRef,
  patchModel,
  patchEnvironment,
  getEffectiveCsvInput,
  updateEnvironmentCsvPath,
  clearUploadedCsvCache,
  readCsvForRemote,
  applyEnvironmentToExecution,
  onNextSeed,
  onOpenLoadEnvironment
}: EnvironmentViewProps) {
  return (
    <Card bordered={false} title="测试环境">
      <Stack gap="md">
        <Alert
          type="info"
          showIcon
          message="接口调试、场景调试、控制层压测、业务访问测试都会引用这里的环境信息。切换项目或服务地址时，先在此修改并「应用到执行配置」，再执行调试或压测。"
        />
        <Section title="基础信息">
          <FieldGrid columns={3}>
            <Field label="环境名称" required>
              <Input value={activeEnvironment.name} onChange={(e) => patchEnvironment({ name: e.target.value })} />
            </Field>
            <Field label="控制层地址" required span={2} hint="协议 + IP/域名 + 端口，三者共同决定控制面接入点">
              <Space.Compact style={{ width: "100%" }}>
                <Select
                  style={{ width: 96 }}
                  value={activeEnvironment.controllerScheme}
                  options={[{ label: "HTTPS", value: "https" }, { label: "HTTP", value: "http" }]}
                  onChange={(v) => patchEnvironment({ controllerScheme: v })}
                />
                <Input
                  style={{ flex: 1 }}
                  placeholder="控制层 IP 或域名"
                  value={activeEnvironment.controllerHost}
                  onChange={(e) => patchEnvironment({ controllerHost: e.target.value })}
                />
                <InputNumber
                  style={{ width: 110 }}
                  prefix="端口"
                  value={activeEnvironment.controllerPort}
                  onChange={(v) => patchEnvironment({ controllerPort: Number(v) || 0 })}
                />
              </Space.Compact>
            </Field>
            <Field label="日志拉取频率" hint="远程执行时 Agent 日志/结果的轮询间隔">
              <InputNumber
                min={1}
                addonAfter="秒"
                value={model.run.remotePullSec}
                onChange={(v) => patchModel({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 }, environment: { ...model.environment, remotePullSec: Number(v) || 5 } })}
              />
            </Field>
            <Field label="TLS 校验" hint="控制层使用自签名证书时勾选">
              <Checkbox checked={activeEnvironment.tlsInsecure} onChange={(e) => patchEnvironment({ tlsInsecure: e.target.checked })}>跳过 TLS 校验</Checkbox>
            </Field>
          </FieldGrid>
        </Section>
        <Section
          title="账号与数据（CSV）"
          description="上传的 CSV 会同时用于接口调试和压测；只填路径时，页面无法预览，压测启动才由 Agent 读取。"
          extra={
            <Space>
              <Button onClick={() => csvInputRef.current?.click()}>上传 CSV</Button>
              {getEffectiveCsvInput().content ? <Button onClick={() => clearUploadedCsvCache(true)}>改用路径读取</Button> : null}
            </Space>
          }
        >
          <Stack gap="md">
            <FieldGrid columns={2} minColumnWidth={320}>
              <Field
                label="CSV 路径 / 已上传文件"
                span={2}
                hint={getEffectiveCsvInput().content
                  ? `当前使用已上传内容：${getEffectiveCsvInput().name || "CSV"}，调试和压测都会优先使用该内容`
                  : activeEnvironment.csvPath
                    ? "当前使用执行端路径读取，调试和压测启动时会读取该路径文件"
                    : "尚未配置 CSV"}
              >
                <Input
                  value={getEffectiveCsvInput().content ? getEffectiveCsvInput().name : activeEnvironment.csvPath}
                  placeholder="例如 /data/accounts.csv"
                  onChange={(e) => updateEnvironmentCsvPath(e.target.value)}
                />
              </Field>
            </FieldGrid>
            <input ref={csvInputRef} type="file" accept=".csv,text/csv" style={{ display: "none" }} onChange={(e) => readCsvForRemote(e.target.files?.[0])} />
            <Section bordered={false} title="字段体检">
              <Stack gap="sm">
                <Toolbar dense>
                  <Tag color={csvInspection.mode === "content" ? "green" : csvInspection.mode === "preview" ? "cyan" : "blue"}>
                    {csvInspection.mode === "content" ? "上传内容" : csvInspection.mode === "preview" ? "路径预览" : "路径模式"}
                  </Tag>
                  <Text type="secondary">期望字段：</Text>
                  <Text>{csvInspection.required.length ? csvInspection.required.join("、") : "当前场景未发现必须 CSV 字段"}</Text>
                  {csvInspection.mode !== "path" ? <Text type="secondary">数据行：<Text strong>{csvInspection.rowCount}</Text></Text> : null}
                </Toolbar>
                {csvInspection.mode === "path" ? (
                  <Alert type="info" showIcon message={csvInspection.previewError ? `已配置 CSV 路径，但本机预览失败：${csvInspection.previewError}` : "仅配置了 CSV 路径，页面无法读取执行端文件内容；压测启动时会在 Agent 上读取。团队协作时建议优先上传 CSV，便于调试与字段体检。"} />
                ) : csvInspection.missing.length ? (
                  <Alert type="error" showIcon message={`缺失字段：${csvInspection.missing.join("、")}`} description="这些字段被当前控制层场景引用，缺失后调试或压测大概率出现空变量。" />
                ) : csvInspection.emptyInFirstRow.length ? (
                  <Alert type="warning" showIcon message={`首行样本存在空字段：${csvInspection.emptyInFirstRow.join("、")}`} description="字段存在但第一条调试数据为空，接口调试通常只请求第一条数据，请先修正样本。" />
                ) : csvInspection.mode === "preview" ? (
                  <Alert type="success" showIcon message="已从本机 CSV 路径读取字段预览；远程 Agent 执行仍以配置路径读取完整 CSV。" />
                ) : (
                  <Alert type="success" showIcon message="CSV 字段满足当前控制层场景调试和压测要求。" />
                )}
              </Stack>
            </Section>
          </Stack>
        </Section>
        <ActionBar
          sticky
          primary={<Button type="primary" onClick={applyEnvironmentToExecution}>应用到执行配置</Button>}
          note="修改环境后需应用一次，压测与调试才会使用新地址"
          secondary={
            <>
              <Button type="link" onClick={onNextSeed}>下一步：铺底数据</Button>
              <Button type="link" onClick={onOpenLoadEnvironment}>跳到终端管理</Button>
            </>
          }
        />
      </Stack>
    </Card>
  );
}

type InterfaceLibraryViewProps = {
  model: AppModel;
  activeEnvironment: AppModel["environment"];
  environmentController: string;
  jmxInputRef: RefObject<HTMLInputElement>;
  createInterfaceTemplate: () => void;
  readJmx: (file?: File) => Promise<unknown>;
  patchModel: (next: AppModel) => void;
  onEditTemplate: (template: InterfaceTemplate) => void;
};

export function InterfaceLibraryView({
  model,
  activeEnvironment,
  environmentController,
  jmxInputRef,
  createInterfaceTemplate,
  readJmx,
  patchModel,
  onEditTemplate
}: InterfaceLibraryViewProps) {
  const importInterfaceLibrary = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = async (event) => {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const imported = JSON.parse(await file.text());
        if (Array.isArray(imported)) {
          patchModel({ ...model, templates: [...model.templates, ...imported] });
          message.success("接口库导入成功");
        }
      } catch {
        message.error("解析失败");
      }
    };
    input.click();
  };

  return (
    <Card bordered={false}>
      <Alert
        style={{ marginBottom: 12 }}
        type="info"
        showIcon
        message={`当前调试环境：${activeEnvironment.name}，控制层 ${environmentController}，账号数据 ${activeEnvironment.csvPath || model.run.csvPath || "未配置"}`}
        description="接口编辑页的调试会默认使用当前测试环境 CSV 的第一条账号数据，请求一次；场景步骤调试会按上游依赖执行到当前步骤。不同项目或不同服务地址时，请先到“测试环境”中修改。"
      />
      <Space style={{ marginBottom: 12 }} wrap>
        <Button type="primary" onClick={createInterfaceTemplate}>新增接口</Button>
        <Button onClick={() => jmxInputRef.current?.click()}>从 JMX 导入</Button>
        <Button onClick={() => downloadText("interfaces.json", JSON.stringify(model.templates, null, 2), "application/json")}>导出接口库(JSON)</Button>
        <Button onClick={importInterfaceLibrary}>导入接口库(JSON)</Button>
        <input ref={jmxInputRef} type="file" accept=".jmx,.xml" style={{ display: "none" }} onChange={(e) => readJmx(e.target.files?.[0])} />
      </Space>
      <Table
        rowKey="id"
        pagination={false}
        dataSource={model.templates}
        columns={[
          { title: "名称", dataIndex: "name", width: 260 },
          { title: "方法", dataIndex: "method", width: 80 },
          { title: "路径", dataIndex: "path" },
          { title: "提取变量", render: (_: unknown, row: InterfaceTemplate) => row.extractors.map((x) => x.key).join(", ") || "-" },
          {
            title: "操作",
            width: 100,
            render: (_: unknown, row: InterfaceTemplate) => <Button size="small" onClick={() => onEditTemplate(row)}>编辑</Button>
          }
        ]}
      />
    </Card>
  );
}

type ScenarioLibraryViewProps = {
  model: AppModel;
  activeEnvironment: AppModel["environment"];
  environmentController: string;
  activeScenario?: ScenarioModel;
  newScenarioName: string;
  newStepTemplateId: string;
  variableFlowRows: any[];
  csvInspection: Pick<CsvInspectionView, "mode" | "missing">;
  debugLoading: boolean;
  patchModel: (next: AppModel) => void;
  patchScenario: (scenario: ScenarioModel) => void;
  createScenario: (fallbackName?: string) => void;
  setNewScenarioName: (value: string) => void;
  setNewStepTemplateId: (value: string) => void;
  addStepToScenario: () => void;
  getStepConfigAnalysis: (step: ScenarioStep, index: number) => any;
  openStepConfig: (index: number) => void;
  debugTemplate: (template: InterfaceTemplate, scenario?: ScenarioModel, stepIndex?: number) => Promise<unknown>;
  moveScenarioStep: (index: number, offset: number) => void;
  removeStep: (index: number) => void;
};

export function ScenarioLibraryView({
  model,
  activeEnvironment,
  environmentController,
  activeScenario,
  newScenarioName,
  newStepTemplateId,
  variableFlowRows,
  csvInspection,
  debugLoading,
  patchModel,
  patchScenario,
  createScenario,
  setNewScenarioName,
  setNewStepTemplateId,
  addStepToScenario,
  getStepConfigAnalysis,
  openStepConfig,
  debugTemplate,
  moveScenarioStep,
  removeStep
}: ScenarioLibraryViewProps) {
  return (
    <Card bordered={false}>
      <Alert
        style={{ marginBottom: 12 }}
        type="info"
        showIcon
        message={`当前调试环境：${activeEnvironment.name}，控制层 ${environmentController}`}
        description="场景调试会按当前场景顺序执行上游接口，自动提取 preTicket、token 等变量，再执行当前步骤。调试账号来自测试环境配置的 CSV 或性能测试中已上传的 CSV。"
      />
      <Space style={{ marginBottom: 12 }} wrap>
        <Select style={{ width: 240 }} value={model.activeScenarioId} options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(v) => patchModel({ ...model, activeScenarioId: v })} />
        <Input addonBefore="场景名称" style={{ width: 300 }} value={activeScenario?.name || ""} onChange={(e) => activeScenario && patchScenario({ ...activeScenario, name: e.target.value })} />
        <Input style={{ width: 140 }} placeholder="新场景" value={newScenarioName} onChange={(e) => setNewScenarioName(e.target.value)} />
        <Button onClick={() => createScenario("")}>创建场景</Button>
        <Button onClick={() => downloadText(`${activeScenario?.name || "scenario"}.json`, JSON.stringify(activeScenario, null, 2), "application/json")}>导出场景</Button>
      </Space>
      <Space style={{ marginBottom: 12 }} wrap>
        <Select style={{ width: 460 }} placeholder="从接口库选择接口" value={newStepTemplateId || undefined} options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))} onChange={setNewStepTemplateId} />
        <Button type="primary" onClick={addStepToScenario}>添加到当前场景</Button>
      </Space>
      <Collapse
        defaultActiveKey={[]}
        style={{ marginBottom: 12 }}
        items={[{
          key: "variable-flow",
          label: <Space size={8}><Text strong>变量流视图</Text><Text type="secondary">默认折叠，展开查看当前场景</Text></Space>,
          children: (
            <>
        <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
          {variableFlowRows.some((row: any) => row.analysis.missingRefs?.length) ? (
            <Alert type="error" showIcon message={`当前场景存在缺失变量: ${uniqueStrings(variableFlowRows.flatMap((row: any) => row.analysis.missingRefs || [])).join(", ")}`} />
          ) : variableFlowRows.some((row: any) => row.analysis.unboundRefs?.length) ? (
            <Alert type="warning" showIcon message={`建议显式绑定上游变量: ${uniqueStrings(variableFlowRows.flatMap((row: any) => row.analysis.unboundRefs || [])).join(", ")}`} />
          ) : (
            <Alert type="success" showIcon message="当前场景变量链路检查通过" />
          )}
          {csvInspection.mode !== "path" && csvInspection.missing.length ? (
            <Alert type="error" showIcon message={`当前 CSV 缺少场景依赖字段: ${csvInspection.missing.join(", ")}`} />
          ) : null}
        </Space>
        <Table
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={variableFlowRows}
          locale={{ emptyText: "当前场景暂无步骤" }}
          columns={[
            { title: "顺序", dataIndex: "order", width: 70 },
            { title: "步骤", dataIndex: "alias", width: 180 },
            { title: "接口", dataIndex: "template", width: 220 },
            {
              title: "消费变量",
              render: (_: unknown, row: any) => row.consumeSources?.length ? row.consumeSources.map((item: { name: string; source: string }) => (
                <Tag key={item.name} color={item.source === "csv" ? "blue" : item.source === "binding" ? "green" : item.source === "runtime" ? "purple" : undefined}>
                  {item.name}{item.source === "csv" ? " CSV" : item.source === "binding" ? " 绑定" : item.source === "runtime" ? " 运行时" : ""}
                </Tag>
              )) : <Text type="secondary">无</Text>
            },
            {
              title: "产出变量",
              render: (_: unknown, row: any) => row.produces.length ? row.produces.map((item: string) => <Tag color="green" key={item}>{item}</Tag>) : <Text type="secondary">无</Text>
            },
            {
              title: "绑定关系",
              render: (_: unknown, row: any) => row.bindings.length ? row.bindings.map((item: { from: string; to: string }) => <Tag color="blue" key={`${item.from}-${item.to}`}>{`${item.to} <= ${item.from}`}</Tag>) : <Text type="secondary">无</Text>
            },
            {
              title: "状态",
              width: 180,
              render: (_: unknown, row: any) => {
                const color = row.analysis.status === "success" ? "green" : row.analysis.status === "error" ? "red" : "orange";
                return <Tag color={color}>{row.analysis.label}</Tag>;
              }
            }
          ]}
        />
            </>
          )
        }]}
      />
      <Table
        rowKey="alias"
        pagination={false}
        dataSource={activeScenario?.steps || []}
        columns={[
          { title: "接口别名", dataIndex: "alias" },
          { title: "模板 ID", dataIndex: "templateId" },
          { title: "依赖", render: (_: unknown, row: ScenarioStep) => row.dependsOn.join(", ") || "-" },
          { title: "变量绑定", render: (_: unknown, row: ScenarioStep) => row.variableBindings.map((x) => `${x.to} <= ${x.from}`).join(" | ") || "-" },
          {
            title: "配置状态",
            width: 160,
            render: (_: unknown, row: ScenarioStep, index: number) => {
              const analysis = getStepConfigAnalysis(row, index);
              const color = analysis.status === "success" ? "green" : analysis.status === "error" ? "red" : "blue";
              return <Tag color={color}>{analysis.label}</Tag>;
            }
          },
          {
            title: "顺序",
            width: 260,
            render: (_: unknown, step: ScenarioStep, index: number) => (
              <Space>
                <Button size="small" onClick={() => openStepConfig(index)}>配置</Button>
                <Button size="small" loading={debugLoading} onClick={() => {
                  const template = model.templates.find((item) => item.id === step.templateId);
                  if (template) debugTemplate(template, activeScenario, index);
                }}>调试</Button>
                <Button size="small" onClick={() => moveScenarioStep(index, -1)}>上移</Button>
                <Button size="small" onClick={() => moveScenarioStep(index, 1)}>下移</Button>
                <Button danger size="small" onClick={() => removeStep(index)}>删除</Button>
              </Space>
            )
          }
        ]}
      />
    </Card>
  );
}
