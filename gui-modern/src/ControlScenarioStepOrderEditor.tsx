import { useState, type ReactNode } from "react";
import {
  Button,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  Empty
} from "antd";
import {
  ArrowDownOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  OrderedListOutlined,
  PlusOutlined
} from "@ant-design/icons";
import type { InterfaceTemplate, ScenarioModel, ScenarioStep } from "./types";

const { Text } = Typography;

export function httpMethodTagColor(method?: string): string {
  switch ((method || "").toUpperCase()) {
    case "GET":
      return "cyan";
    case "POST":
      return "blue";
    case "PUT":
      return "orange";
    case "DELETE":
      return "red";
    default:
      return "default";
  }
}

interface StepOrderModalProps {
  open: boolean;
  scenario: ScenarioModel | null;
  templates: InterfaceTemplate[];
  onClose: () => void;
  onSave: (scenarioId: string, steps: ScenarioStep[]) => void;
}

export function ControlScenarioStepOrderModal({
  open,
  scenario,
  templates,
  onClose,
  onSave
}: StepOrderModalProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");

  if (!scenario) return null;

  const currentSteps = scenario.steps || [];
  const templateMap = new Map(templates.map((t) => [t.id, t]));

  const handleMoveUp = (index: number) => {
    if (index <= 0) return;
    const next = [...currentSteps];
    const temp = next[index - 1];
    next[index - 1] = next[index];
    next[index] = temp;
    onSave(scenario.id, next);
  };

  const handleMoveDown = (index: number) => {
    if (index >= currentSteps.length - 1) return;
    const next = [...currentSteps];
    const temp = next[index + 1];
    next[index + 1] = next[index];
    next[index] = temp;
    onSave(scenario.id, next);
  };

  const handleDelete = (index: number) => {
    const next = currentSteps.filter((_, i) => i !== index);
    onSave(scenario.id, next);
  };

  const handleAddStep = () => {
    if (!selectedTemplateId) return;
    const newStep: ScenarioStep = {
      templateId: selectedTemplateId,
      alias: `${selectedTemplateId}_${currentSteps.length + 1}`,
      dependsOn: [],
      variableBindings: []
    };
    onSave(scenario.id, [...currentSteps, newStep]);
    setSelectedTemplateId("");
  };

  const tableData = currentSteps.map((step, idx) => {
    const tpl = templateMap.get(step.templateId);
    return {
      key: `${step.templateId}-${idx}`,
      order: idx + 1,
      step,
      tpl
    };
  });

  return (
    <Modal
      open={open}
      title={
        <Space>
          <OrderedListOutlined />
          <span>控制层接口执行顺序编排</span>
          <Tag color="blue">{scenario.name || scenario.id}</Tag>
        </Space>
      }
      width={780}
      footer={[
        <Button key="close" type="primary" onClick={onClose}>
          完成
        </Button>
      ]}
      onCancel={onClose}
      destroyOnClose
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Text type="secondary">
          接口将严格按照下方列表的从上至下顺序依次执行。可通过「上移 / 下移」调整执行次序，或追加新接口步骤。
        </Text>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Select
            showSearch
            style={{ flex: 1 }}
            placeholder="选择要添加的接口模板..."
            value={selectedTemplateId || undefined}
            onChange={setSelectedTemplateId}
            optionFilterProp="label"
            options={templates.map((tpl) => ({
              value: tpl.id,
              label: `${tpl.method} ${tpl.name} (${tpl.path})`,
              template: tpl
            }))}
            optionRender={(option) => {
              const tpl = option.data.template;
              return (
                <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 0" }}>
                  <Tag color={httpMethodTagColor(tpl.method)} style={{ margin: 0, minWidth: 52, textAlign: "center" }}>
                    {tpl.method}
                  </Tag>
                  <Text strong>{tpl.name}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {tpl.path}
                  </Text>
                </div>
              );
            }}
          />
          <Button
            type="primary"
            icon={<PlusOutlined />}
            disabled={!selectedTemplateId}
            onClick={handleAddStep}
          >
            追加步骤
          </Button>
        </div>

        <Table
          size="small"
          dataSource={tableData}
          pagination={false}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前场景暂无接口步骤，请在上方添加" />
          }}
          columns={[
            {
              title: "顺序",
              dataIndex: "order",
              width: 70,
              align: "center",
              render: (order: number) => (
                <Tag color="processing" style={{ borderRadius: 10, padding: "0 8px" }}>
                  第 {order} 步
                </Tag>
              )
            },
            {
              title: "接口名称与方法",
              render: (_, record) => {
                const tpl = record.tpl;
                if (!tpl) {
                  return <Text type="danger">未知接口 ({record.step.templateId})</Text>;
                }
                return (
                  <Space direction="vertical" size={2}>
                    <Space size={6}>
                      <Tag color={httpMethodTagColor(tpl.method)} style={{ margin: 0 }}>
                        {tpl.method}
                      </Tag>
                      <Text strong>{tpl.name}</Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        ({tpl.id})
                      </Text>
                    </Space>
                    <Text type="secondary" style={{ fontSize: 12, fontFamily: "monospace" }}>
                      {tpl.path}
                    </Text>
                  </Space>
                );
              }
            },
            {
              title: "产出变量",
              width: 140,
              render: (_, record) => {
                const extractors = record.tpl?.extractors || [];
                if (!extractors.length) return <Text type="secondary">无</Text>;
                return (
                  <Space size={4} wrap>
                    {extractors.map((ext) => (
                      <Tag color="green" key={ext.key} style={{ margin: 0 }}>
                        {ext.key}
                      </Tag>
                    ))}
                  </Space>
                );
              }
            },
            {
              title: "顺序调整与操作",
              width: 170,
              align: "center",
              render: (_, __, index) => (
                <Space size={4}>
                  <Button
                    size="small"
                    icon={<ArrowUpOutlined />}
                    disabled={index === 0}
                    onClick={() => handleMoveUp(index)}
                    title="上移此步骤"
                  />
                  <Button
                    size="small"
                    icon={<ArrowDownOutlined />}
                    disabled={index === currentSteps.length - 1}
                    onClick={() => handleMoveDown(index)}
                    title="下移此步骤"
                  />
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={() => handleDelete(index)}
                    title="移除此步骤"
                  />
                </Space>
              )
            }
          ]}
        />
      </div>
    </Modal>
  );
}

interface ControlScenarioStepOrderCellProps {
  scenario: ScenarioModel;
  templates: InterfaceTemplate[];
  onOpenOrderModal: (scenario: ScenarioModel) => void;
  onUpdateInterfaces: (scenarioId: string, templateIds: string[]) => void;
}

export function ControlScenarioStepOrderCell({
  scenario,
  templates,
  onOpenOrderModal,
  onUpdateInterfaces
}: ControlScenarioStepOrderCellProps) {
  const steps = scenario.steps || [];
  const templateMap = new Map(templates.map((t) => [t.id, t]));

  // Options for rich select dropdown
  const selectOptions = templates.map((tpl) => ({
    value: tpl.id,
    label: `${tpl.method} ${tpl.name} (${tpl.path})`,
    template: tpl
  }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 280 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Select
          mode="multiple"
          style={{ flex: 1 }}
          placeholder="选择接口按顺序执行"
          value={steps.map((s) => s.templateId)}
          options={selectOptions}
          onChange={(ids) => onUpdateInterfaces(scenario.id, ids)}
          maxTagCount="responsive"
          optionFilterProp="label"
          tagRender={(tagProps) => {
            const { value, onClose } = tagProps;
            const tpl = templateMap.get(String(value));
            const stepIndex = steps.findIndex((s) => s.templateId === value);
            return (
              <Tag
                closable
                onClose={onClose}
                color={httpMethodTagColor(tpl?.method)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  margin: "1px 4px 1px 0"
                }}
              >
                <span style={{ fontWeight: 600, opacity: 0.85 }}>
                  {stepIndex >= 0 ? `${stepIndex + 1}.` : ""}
                </span>
                <span>{tpl?.name || value}</span>
              </Tag>
            );
          }}
          optionRender={(option) => {
            const tpl = option.data.template;
            return (
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 0" }}>
                <Tag color={httpMethodTagColor(tpl.method)} style={{ margin: 0, minWidth: 50, textAlign: "center" }}>
                  {tpl.method}
                </Tag>
                <Text strong>{tpl.name}</Text>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  ({tpl.id})
                </Text>
                <span style={{ color: "#8c8c8c", fontSize: 12, marginLeft: "auto" }}>
                  {tpl.path}
                </span>
              </div>
            );
          }}
        />
        <Tooltip title="以列表方式查看与调整步骤执行顺序 (上移/下移/增加/删除)">
          <Button
            size="middle"
            icon={<OrderedListOutlined />}
            onClick={() => onOpenOrderModal(scenario)}
          >
            编排
          </Button>
        </Tooltip>
      </div>

      {/* Visual sequence flow pill bar */}
      {steps.length > 0 ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 4,
            padding: "4px 8px",
            background: "#f7f9fa",
            borderRadius: 4,
            border: "1px solid #f0f0f0"
          }}
        >
          {steps.map((step, idx) => {
            const tpl = templateMap.get(step.templateId);
            return (
              <div key={`${step.templateId}-${idx}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Tooltip
                  title={
                    <Space direction="vertical" size={2}>
                      <div><strong>步骤 {idx + 1}：</strong>{tpl?.name || step.templateId}</div>
                      <div><strong>方法：</strong>{tpl?.method || "GET"}</div>
                      <div><strong>路径：</strong>{tpl?.path || "-"}</div>
                      {tpl?.extractors?.length ? (
                        <div><strong>提取变量：</strong>{tpl.extractors.map((x) => x.key).join(", ")}</div>
                      ) : null}
                    </Space>
                  }
                >
                  <Tag
                    color={httpMethodTagColor(tpl?.method)}
                    style={{
                      cursor: "pointer",
                      margin: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4
                    }}
                    onClick={() => onOpenOrderModal(scenario)}
                  >
                    <span style={{ fontWeight: 700, fontSize: 11 }}>{idx + 1}.</span>
                    <span>{tpl?.name || step.templateId}</span>
                  </Tag>
                </Tooltip>
                {idx < steps.length - 1 ? (
                  <ArrowRightOutlined style={{ fontSize: 10, color: "#bfbfbf" }} />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
