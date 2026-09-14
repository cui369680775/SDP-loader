import { Alert, Button, Card, Input, Modal, Select, Space, Table, Typography } from "antd";
import type { JmxImportPreview } from "./jmx_import_v2";
import type { InterfaceTemplate, ScenarioStep } from "./types";
import type { StepVariableAnalysis } from "./variablePlanner";
import { uniqueStrings } from "./variablePlanner";

const { Text } = Typography;

type JmxImportPreviewModalProps = {
  preview: JmxImportPreview | null;
  previewFileName: string;
  setPreview: (preview: JmxImportPreview | null) => void;
  applyImport: (replaceTemplates: boolean) => void;
};

export function JmxImportPreviewModal({ preview, previewFileName, setPreview, applyImport }: JmxImportPreviewModalProps) {
  return (
      <Modal
        title={`导入预览 - ${previewFileName || "JMX 文件"}`}
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        width={980}
        footer={[
          <Button key="cancel" onClick={() => setPreview(null)}>取消</Button>,
          <Button key="append" onClick={() => applyImport(false)}>追加导入</Button>,
          <Button key="replace" type="primary" danger onClick={() => applyImport(true)}>覆盖接口并导入</Button>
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
  );
}

type InterfaceEditorModalProps = {
  editingTemplate: InterfaceTemplate | null;
  templateModalOpen: boolean;
  setEditingTemplate: (template: InterfaceTemplate) => void;
  setTemplateModalOpen: (open: boolean) => void;
  saveTemplate: (template: InterfaceTemplate) => void;
  formatEditingTemplateBody: () => void;
  updateEditingExtractor: (index: number, patch: Partial<{ key: string; jsonPath: string }>) => void;
  removeEditingExtractor: (index: number) => void;
  addEditingExtractor: () => void;
};

export function InterfaceEditorModal({
  editingTemplate,
  templateModalOpen,
  setEditingTemplate,
  setTemplateModalOpen,
  saveTemplate,
  formatEditingTemplateBody,
  updateEditingExtractor,
  removeEditingExtractor,
  addEditingExtractor
}: InterfaceEditorModalProps) {
  return (
      <Modal
        title={editingTemplate ? "编辑/调试接口" : "新增接口"}
        open={templateModalOpen}
        onCancel={() => setTemplateModalOpen(false)}
        onOk={() => editingTemplate && saveTemplate(editingTemplate)}
        width={800}
      >
        {editingTemplate && (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Input addonBefore="名称" value={editingTemplate.name} onChange={(e) => setEditingTemplate({ ...editingTemplate, name: e.target.value })} />
            <Space wrap>
              <Select value={editingTemplate.method} options={["GET", "POST", "PUT", "DELETE"].map((x) => ({ label: x, value: x }))} onChange={(v) => setEditingTemplate({ ...editingTemplate, method: v })} />
              <Input addonBefore="路径" style={{ width: 400 }} value={editingTemplate.path} onChange={(e) => setEditingTemplate({ ...editingTemplate, path: e.target.value })} />
            </Space>
            <Space>
              <Text strong>请求 Body 模板</Text>
              <Button size="small" onClick={formatEditingTemplateBody}>格式化 JSON</Button>
            </Space>
            <Input.TextArea rows={10} placeholder="Body Template" value={editingTemplate.bodyTemplate} onChange={(e) => setEditingTemplate({ ...editingTemplate, bodyTemplate: e.target.value })} />
            <Card size="small" title="响应提取变量 / 标记产出变量" extra={<Button size="small" onClick={addEditingExtractor}>添加变量</Button>}>
              <Table
                size="small"
                rowKey={(_, index) => String(index)}
                pagination={false}
                dataSource={editingTemplate.extractors}
                locale={{ emptyText: "暂无提取变量" }}
                columns={[
                  {
                    title: "产出变量名",
                    width: 220,
                    render: (_, row, index) => (
                      <Input value={row.key} placeholder="如 token / vip4 / allowIps" onChange={(e) => updateEditingExtractor(index, { key: e.target.value })} />
                    )
                  },
                  {
                    title: "JSONPath",
                    render: (_, row, index) => (
                      <Input value={row.jsonPath} placeholder="如 $.data.token" onChange={(e) => updateEditingExtractor(index, { jsonPath: e.target.value })} />
                    )
                  },
                  {
                    title: "操作",
                    width: 90,
                    render: (_, row, index) => <Button danger size="small" onClick={() => removeEditingExtractor(index)}>删除</Button>
                  }
                ]}
              />
            </Card>
          </Space>
        )}
      </Modal>
  );
}

type StepConfigModalProps = {
  editingStepDraft: ScenarioStep | null;
  stepConfigOpen: boolean;
  setEditingStepDraft: (draft: ScenarioStep) => void;
  closeStepConfig: () => void;
  saveStepConfig: () => void;
  editingStepAnalysis: StepVariableAnalysis | null;
  editingStepRefs: string[];
  upstreamVariableOptions: Array<{ label: string; value: string; to: string }>;
  upstreamStepOptions: Array<{ label: string; value: string }>;
  bindingSource: string;
  bindingTarget: string;
  setBindingSource: (value: string) => void;
  setBindingTarget: (value: string) => void;
  inferCurrentStepBindings: () => void;
  addVariableBinding: () => void;
};

export function StepConfigModal({
  editingStepDraft,
  stepConfigOpen,
  setEditingStepDraft,
  closeStepConfig,
  saveStepConfig,
  editingStepAnalysis,
  editingStepRefs,
  upstreamVariableOptions,
  upstreamStepOptions,
  bindingSource,
  bindingTarget,
  setBindingSource,
  setBindingTarget,
  inferCurrentStepBindings,
  addVariableBinding
}: StepConfigModalProps) {
  return (
      <Modal
        title="步骤依赖与变量配置"
        open={stepConfigOpen}
        onCancel={closeStepConfig}
        onOk={saveStepConfig}
        width={860}
        okText="保存"
        cancelText="取消"
      >
        {editingStepDraft && (
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            {editingStepAnalysis ? (
              <Alert
                type={editingStepAnalysis.status === "success" ? "success" : editingStepAnalysis.status === "error" ? "error" : "info"}
                showIcon
                message={`当前状态: ${editingStepAnalysis.label}`}
                description={editingStepAnalysis.detail}
              />
            ) : null}
            <Input
              addonBefore="步骤别名"
              value={editingStepDraft.alias}
              onChange={(e) => setEditingStepDraft({ ...editingStepDraft, alias: e.target.value })}
            />
            <Card size="small" title="变量需求与上游变量">
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <Text>当前接口引用变量: {editingStepRefs.length ? editingStepRefs.join(", ") : "无"}</Text>
                <Text>上游可用变量: {upstreamVariableOptions.length ? upstreamVariableOptions.map((item) => item.value).join(", ") : "无"}</Text>
                {editingStepAnalysis?.unboundRefs?.length ? (
                  <Alert type="warning" showIcon message={`建议绑定: ${editingStepAnalysis.unboundRefs.join(", ")}`} />
                ) : null}
                {editingStepAnalysis?.missingRefs?.length ? (
                  <Alert type="error" showIcon message={`缺少来源: ${editingStepAnalysis.missingRefs.join(", ")}`} />
                ) : null}
              </Space>
            </Card>
            <Select
              mode="multiple"
              allowClear
              placeholder="选择当前步骤依赖的上游步骤"
              value={editingStepDraft.dependsOn}
              options={upstreamStepOptions}
              onChange={(value) => setEditingStepDraft({ ...editingStepDraft, dependsOn: value })}
            />
            <Space wrap>
              <Button onClick={inferCurrentStepBindings}>自动推断</Button>
              <Select
                style={{ width: 300 }}
                placeholder="上游变量来源"
                value={bindingSource || undefined}
                options={upstreamVariableOptions.map((item) => ({ label: item.label, value: item.value }))}
                onChange={(value) => {
                  setBindingSource(value);
                  const matched = upstreamVariableOptions.find((item) => item.value === value);
                  if (matched && !bindingTarget) setBindingTarget(matched.to);
                }}
              />
              <Input
                style={{ width: 220 }}
                placeholder="目标变量名(to)"
                value={bindingTarget}
                onChange={(e) => setBindingTarget(e.target.value)}
              />
              <Button onClick={addVariableBinding}>添加变量绑定</Button>
            </Space>
            <Table
              size="small"
              rowKey={(row) => `${row.from}_${row.to}`}
              pagination={false}
              dataSource={editingStepDraft.variableBindings}
              locale={{ emptyText: "暂无变量绑定" }}
              columns={[
                { title: "来源变量", dataIndex: "from" },
                { title: "目标变量", dataIndex: "to", width: 180 },
                {
                  title: "操作",
                  width: 100,
                  render: (_, row, index) => (
                    <Button
                      danger
                      size="small"
                      onClick={() => setEditingStepDraft({
                        ...editingStepDraft,
                        variableBindings: editingStepDraft.variableBindings.filter((_, i) => i !== index)
                      })}
                    >
                      删除
                    </Button>
                  )
                }
              ]}
            />
            {editingStepAnalysis?.inferredBindings?.length ? (
              <Card size="small" title="自动推断建议">
                <Text type="secondary">
                  依赖建议: {uniqueStrings(editingStepAnalysis.inferredBindings.map((item) => item.from.split(".")[0])).join(", ") || "-"}
                </Text>
                <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>
                  {editingStepAnalysis.inferredBindings.map((item) => `${item.to} <= ${item.from}`).join("\n")}
                </pre>
              </Card>
            ) : null}
            <Alert
              type="info"
              showIcon
              message="调试当前步骤时，会按场景顺序从第 1 步执行到当前步骤；这里的依赖和变量绑定用于标注链路关系，并辅助人工核对变量传递。"
            />
          </Space>
        )}
      </Modal>
  );
}

