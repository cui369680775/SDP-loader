import { useMemo, type ReactNode } from "react";
import {
  Button,
  Card,
  Divider,
  Empty,
  Popover,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography
} from "antd";
import {
  CheckCircleOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  ImportOutlined,
  TableOutlined
} from "@ant-design/icons";
import type { InterfaceTemplate, ScenarioModel } from "./types";
import { httpMethodTagColor } from "./ControlScenarioStepOrderEditor";
import {
  analyzeStepConfig,
  BUILTIN_VARIABLES,
  uniqueStrings
} from "./variablePlanner";
import {
  effectiveControlScenarioSteps,
  extractTemplateRefs
} from "./scenarioBuilder";

const { Text } = Typography;

export interface VariableConsumeSource {
  name: string;
  source: "csv" | "binding" | "runtime" | "context";
}

export interface ScenarioVariableFlowDetailItem {
  key: string;
  order: number;
  alias: string;
  templateId: string;
  templateName: string;
  tpl?: InterfaceTemplate;
  consumes: string[];
  consumeSources: VariableConsumeSource[];
  produces: string[];
  extractors: Array<{ key: string; jsonPath: string }>;
  bindings: Array<{ from: string; to: string }>;
  analysis: ReturnType<typeof analyzeStepConfig>;
}

export function computeScenarioVariableFlow(
  scenario: ScenarioModel | undefined,
  templates: InterfaceTemplate[],
  csvVariableNames: string[] = []
): {
  steps: ScenarioVariableFlowDetailItem[];
  allConsumes: VariableConsumeSource[];
  allProduces: Array<{ key: string; jsonPath: string; fromStepOrder: number; fromTemplateName: string }>;
  uniqueConsumesCount: number;
  uniqueProducesCount: number;
} {
  if (!scenario) {
    return {
      steps: [],
      allConsumes: [],
      allProduces: [],
      uniqueConsumesCount: 0,
      uniqueProducesCount: 0
    };
  }

  const steps = effectiveControlScenarioSteps(scenario);
  const analysisScenario = { ...scenario, steps };
  const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));

  const flowSteps: ScenarioVariableFlowDetailItem[] = steps.map((step, index) => {
    const tpl = templates.find((item) => item.id === step.templateId);
    const refs = extractTemplateRefs(
      [tpl?.path || "", JSON.stringify(tpl?.headers || {}), tpl?.bodyTemplate || ""].join("\n")
    );
    const produces = (tpl?.extractors || []).map((item) => item.key).filter(Boolean);
    const analysis = analyzeStepConfig(analysisScenario, templates, step, index, csvVariableNames);

    return {
      key: `${scenario.id}-${step.alias}-${index}`,
      order: index + 1,
      alias: step.alias,
      templateId: step.templateId,
      templateName: tpl?.name || step.templateId,
      tpl,
      consumes: refs,
      consumeSources: refs.map((name) => ({
        name,
        source: csvKeys.has(name.toLowerCase())
          ? "csv"
          : (step.variableBindings || []).some((binding) => binding.to === name)
            ? "binding"
            : BUILTIN_VARIABLES.has(name)
              ? "runtime"
              : "context"
      })),
      produces,
      extractors: tpl?.extractors || [],
      bindings: step.variableBindings || [],
      analysis
    };
  });

  // Unique consumes with source
  const seenConsumes = new Map<string, VariableConsumeSource>();
  flowSteps.forEach((step) => {
    step.consumeSources.forEach((cs) => {
      if (!seenConsumes.has(cs.name)) {
        seenConsumes.set(cs.name, cs);
      }
    });
  });

  // Unique produces with step metadata
  const allProduces: Array<{ key: string; jsonPath: string; fromStepOrder: number; fromTemplateName: string }> = [];
  flowSteps.forEach((step) => {
    (step.tpl?.extractors || []).forEach((ext) => {
      allProduces.push({
        key: ext.key,
        jsonPath: ext.jsonPath || "(未指定表达式)",
        fromStepOrder: step.order,
        fromTemplateName: step.templateName
      });
    });
  });

  return {
    steps: flowSteps,
    allConsumes: Array.from(seenConsumes.values()),
    allProduces,
    uniqueConsumesCount: seenConsumes.size,
    uniqueProducesCount: uniqueStrings(flowSteps.flatMap((s) => s.produces)).length
  };
}

interface ControlScenarioVariableFlowCellProps {
  scenario: ScenarioModel;
  templates: InterfaceTemplate[];
  csvVariableNames?: string[];
  isRowExpanded?: boolean;
  onToggleRowExpand?: (scenarioId: string) => void;
}

export function ControlScenarioVariableFlowCell({
  scenario,
  templates,
  csvVariableNames = [],
  isRowExpanded,
  onToggleRowExpand
}: ControlScenarioVariableFlowCellProps) {
  const flowData = useMemo(
    () => computeScenarioVariableFlow(scenario, templates, csvVariableNames),
    [scenario, templates, csvVariableNames]
  );

  const popoverContent = (
    <div style={{ width: 420, maxHeight: 460, overflowY: "auto" }}>
      <div style={{ marginBottom: 12 }}>
        <Space size={6} align="center">
          <Text strong style={{ fontSize: 14 }}>变量流数据详情</Text>
          <Tag color="blue">{scenario.name || scenario.id}</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>({flowData.steps.length} 个步骤)</Text>
        </Space>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Consumes Section */}
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <ImportOutlined style={{ color: "#fa8c16" }} />
            <Text strong>消费变量 (依赖输入)</Text>
            <Tag color="orange" style={{ margin: 0 }}>{flowData.allConsumes.length}</Tag>
          </div>
          {flowData.allConsumes.length > 0 ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {flowData.allConsumes.map((item) => {
                const sourceColor =
                  item.source === "csv"
                    ? "blue"
                    : item.source === "binding"
                      ? "green"
                      : item.source === "runtime"
                        ? "purple"
                        : "orange";
                const sourceText =
                  item.source === "csv"
                    ? "CSV数据"
                    : item.source === "binding"
                      ? "上游绑定"
                      : item.source === "runtime"
                        ? "运行时"
                        : "上下文";
                return (
                  <Tag key={item.name} color={sourceColor} style={{ padding: "2px 6px", margin: 0 }}>
                    <strong>{`\${${item.name}}`}</strong>
                    <span style={{ opacity: 0.75, fontSize: 11, marginLeft: 4 }}>({sourceText})</span>
                  </Tag>
                );
              })}
            </div>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>当前场景无需任何外部或上游输入变量</Text>
          )}
        </div>

        <Divider style={{ margin: "4px 0" }} />

        {/* Produces Section */}
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <ExportOutlined style={{ color: "#52c41a" }} />
            <Text strong>产出变量 (响应提取输出)</Text>
            <Tag color="green" style={{ margin: 0 }}>{flowData.allProduces.length}</Tag>
          </div>
          {flowData.allProduces.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {flowData.allProduces.map((ext, idx) => (
                <div
                  key={`${ext.key}-${idx}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "4px 8px",
                    background: "#f6ffed",
                    border: "1px solid #b7eb8f",
                    borderRadius: 4
                  }}
                >
                  <Space size={6}>
                    <Tag color="green" style={{ margin: 0, fontWeight: 600 }}>{ext.key}</Tag>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      来自第 {ext.fromStepOrder} 步 [{ext.fromTemplateName}]
                    </Text>
                  </Space>
                  <Text code style={{ fontSize: 11 }}>{ext.jsonPath}</Text>
                </div>
              ))}
            </div>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>当前场景接口未配置任何变量提取器</Text>
          )}
        </div>

        {onToggleRowExpand ? (
          <>
            <Divider style={{ margin: "4px 0" }} />
            <div style={{ textAlign: "right" }}>
              <Button
                type="link"
                size="small"
                icon={<TableOutlined />}
                onClick={() => onToggleRowExpand(scenario.id)}
              >
                {isRowExpanded ? "收起下方完整表格 ↑" : "在下方展开完整步骤链路表格 ↓"}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );

  return (
    <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
      <Tag color="orange" style={{ margin: 0 }}>消费 {flowData.uniqueConsumesCount}</Tag>
      <Tag color="green" style={{ margin: 0 }}>产出 {flowData.uniqueProducesCount}</Tag>
      <Text type="secondary" style={{ fontSize: 12 }}>{flowData.steps.length} 步</Text>

      <Popover trigger="click" placement="bottomRight" content={popoverContent}>
        <Button
          type="link"
          size="small"
          icon={<DownOutlined />}
          style={{ padding: "0 4px", height: "auto", fontSize: 12 }}
        >
          查看数据
        </Button>
      </Popover>
    </div>
  );
}

interface ControlScenarioVariableFlowExpandedRowProps {
  scenario: ScenarioModel;
  templates: InterfaceTemplate[];
  csvVariableNames?: string[];
}

export function ControlScenarioVariableFlowExpandedRow({
  scenario,
  templates,
  csvVariableNames = []
}: ControlScenarioVariableFlowExpandedRowProps) {
  const flowData = useMemo(
    () => computeScenarioVariableFlow(scenario, templates, csvVariableNames),
    [scenario, templates, csvVariableNames]
  );

  if (!flowData.steps.length) {
    return (
      <div style={{ padding: "12px 24px", background: "#fafafa" }}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前场景暂无可执行接口动作，请先在接口顺序中添加接口" />
      </div>
    );
  }

  return (
    <div style={{ padding: "12px 16px", background: "#fcfdfe", borderRadius: 6, border: "1px solid #e8e8e8", margin: "4px 0" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <Space size={8}>
          <Text strong style={{ fontSize: 13 }}>
            步骤级变量流转链路明细
          </Text>
          <Tag color="blue">{scenario.name || scenario.id}</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>
            展示每一步骤所消费的输入变量来源与产出的响应提取变量
          </Text>
        </Space>
        <Space size={6}>
          <Tag color="orange">总消费变量：{flowData.uniqueConsumesCount}</Tag>
          <Tag color="green">总产出变量：{flowData.uniqueProducesCount}</Tag>
        </Space>
      </div>

      <Table
        size="small"
        dataSource={flowData.steps}
        pagination={false}
        rowKey="key"
        columns={[
          {
            title: "顺序",
            dataIndex: "order",
            width: 75,
            align: "center",
            render: (order: number) => (
              <Tag color="processing" style={{ borderRadius: 10, margin: 0, padding: "0 8px" }}>
                {order}
              </Tag>
            )
          },
          {
            title: "步骤与接口模板",
            width: 260,
            render: (_, row) => {
              const tpl = row.tpl;
              return (
                <Space direction="vertical" size={2}>
                  <Space size={6}>
                    <Tag color={httpMethodTagColor(tpl?.method)} style={{ margin: 0 }}>
                      {tpl?.method || "GET"}
                    </Tag>
                    <Text strong>{row.templateName}</Text>
                  </Space>
                  <Text type="secondary" style={{ fontSize: 11, fontFamily: "monospace" }} ellipsis>
                    {tpl?.path || "-"}
                  </Text>
                </Space>
              );
            }
          },
          {
            title: "消费变量 (输入依赖)",
            render: (_, row) => {
              if (!row.consumeSources.length) {
                return <Text type="secondary" style={{ fontSize: 12 }}>无依赖输入</Text>;
              }
              return (
                <Space size={4} wrap>
                  {row.consumeSources.map((cs) => {
                    const color =
                      cs.source === "csv"
                        ? "blue"
                        : cs.source === "binding"
                          ? "green"
                          : cs.source === "runtime"
                            ? "purple"
                            : "orange";
                    const label =
                      cs.source === "csv"
                        ? "CSV"
                        : cs.source === "binding"
                          ? "上游提取"
                          : cs.source === "runtime"
                            ? "内置"
                            : "上下文";
                    return (
                      <Tag key={cs.name} color={color} style={{ margin: "2px 0" }}>
                        <span>{`\${${cs.name}}`}</span>
                        <span style={{ fontSize: 10, opacity: 0.8, marginLeft: 4 }}>[{label}]</span>
                      </Tag>
                    );
                  })}
                </Space>
              );
            }
          },
          {
            title: "产出变量 (响应提取)",
            render: (_, row) => {
              if (!row.extractors.length) {
                return <Text type="secondary" style={{ fontSize: 12 }}>无产出变量</Text>;
              }
              return (
                <Space size={6} wrap>
                  {row.extractors.map((ext) => (
                    <Tooltip key={ext.key} title={`JSONPath: ${ext.jsonPath || "无"}`}>
                      <Tag color="green" style={{ margin: "2px 0", cursor: "pointer" }}>
                        <strong>{ext.key}</strong>
                        <span style={{ fontSize: 11, opacity: 0.8, marginLeft: 4 }}>
                          {ext.jsonPath ? `(${ext.jsonPath})` : ""}
                        </span>
                      </Tag>
                    </Tooltip>
                  ))}
                </Space>
              );
            }
          },
          {
            title: "依赖诊断",
            width: 130,
            render: (_, row) => {
              const missing = row.analysis?.missingRefs || [];
              if (missing.length > 0) {
                return (
                  <Tooltip title={`缺失依赖变量: ${missing.join(", ")}，执行时可能报错`}>
                    <Tag color="error" icon={<ExclamationCircleOutlined />}>
                      缺 {missing.length} 变量
                    </Tag>
                  </Tooltip>
                );
              }
              return (
                <Tag color="success" icon={<CheckCircleOutlined />}>
                  依赖正常
                </Tag>
              );
            }
          }
        ]}
      />
    </div>
  );
}
