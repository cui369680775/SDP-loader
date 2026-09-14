import { useMemo } from "react";
import { Button, Empty, Popover, Space, Table, Tag, Typography } from "antd";
import { DownOutlined, ExportOutlined, ImportOutlined } from "@ant-design/icons";
import type { BusinessInterface, BusinessScenario } from "./types";
import { effectiveBusinessScenarioSteps, extractTemplateRefs } from "./scenarioBuilder";

const { Text } = Typography;

export interface BusinessScenarioVariableFlowStep {
  key: string;
  order: number;
  interfaceId: string;
  interfaceName: string;
  consumes: string[];
  produces: string[];
}

export function computeBusinessScenarioVariableFlow(
  scenario: BusinessScenario | undefined,
  interfaces: BusinessInterface[]
): {
  steps: BusinessScenarioVariableFlowStep[];
  consumes: string[];
  produces: string[];
} {
  if (!scenario) return { steps: [], consumes: [], produces: [] };
  const interfaceMap = new Map(interfaces.map((item) => [item.id, item]));
  const steps = effectiveBusinessScenarioSteps(scenario)
    .filter((step) => step.enabled !== false)
    .map((step, index) => {
      const iface = interfaceMap.get(step.interface_id);
      const source = [
        iface?.url || "",
        iface?.body || "",
        JSON.stringify(iface?.headers || {}),
        JSON.stringify(iface?.cookies || {})
      ].join("\n");
      return {
        key: `${scenario.id}-${step.interface_id}-${index}`,
        order: index + 1,
        interfaceId: step.interface_id,
        interfaceName: iface ? `${iface.name} (${iface.id})` : step.interface_id,
        consumes: extractTemplateRefs(source),
        produces: (iface?.extractors || []).map((item) => item.name).filter(Boolean)
      };
    });
  return {
    steps,
    consumes: [...new Set(steps.flatMap((step) => step.consumes))],
    produces: [...new Set(steps.flatMap((step) => step.produces))]
  };
}

interface BusinessScenarioVariableFlowCellProps {
  scenario: BusinessScenario;
  interfaces: BusinessInterface[];
  isRowExpanded?: boolean;
  onToggleRowExpand?: (scenarioId: string) => void;
}

export function BusinessScenarioVariableFlowCell({
  scenario,
  interfaces,
  isRowExpanded,
  onToggleRowExpand
}: BusinessScenarioVariableFlowCellProps) {
  const flow = useMemo(
    () => computeBusinessScenarioVariableFlow(scenario, interfaces),
    [scenario, interfaces]
  );
  const detail = (
    <Space direction="vertical" size={8} style={{ width: 360 }}>
      <Space size={6}>
        <Text strong>变量流数据详情</Text>
        <Tag color="blue">{scenario.name || scenario.id}</Tag>
      </Space>
      <Space wrap size={4}>
        <Tag icon={<ImportOutlined />} color="orange">消费 {flow.consumes.length}</Tag>
        <Tag icon={<ExportOutlined />} color="green">产出 {flow.produces.length}</Tag>
        <Text type="secondary">{flow.steps.length} 步</Text>
      </Space>
      <Text type="secondary">消费变量：{flow.consumes.join(", ") || "无"}</Text>
      <Text type="secondary">产出变量：{flow.produces.join(", ") || "无"}</Text>
    </Space>
  );
  return (
    <Space wrap size={6}>
      <Tag color="orange">消费 {flow.consumes.length}</Tag>
      <Tag color="green">产出 {flow.produces.length}</Tag>
      <Text type="secondary">{flow.steps.length} 步</Text>
      <Popover trigger="click" placement="bottomRight" content={detail}>
        <Button type="link" size="small" icon={<DownOutlined />} style={{ padding: "0 4px", height: "auto" }}>
          查看数据
        </Button>
      </Popover>
      {onToggleRowExpand ? (
        <Button type="link" size="small" onClick={() => onToggleRowExpand(scenario.id)} style={{ padding: "0 4px", height: "auto" }}>
          {isRowExpanded ? "收起" : "展开"}
        </Button>
      ) : null}
    </Space>
  );
}

export function BusinessScenarioVariableFlowExpandedRow({
  scenario,
  interfaces
}: {
  scenario: BusinessScenario;
  interfaces: BusinessInterface[];
}) {
  const flow = useMemo(
    () => computeBusinessScenarioVariableFlow(scenario, interfaces),
    [scenario, interfaces]
  );
  if (!flow.steps.length) {
    return <div style={{ padding: "12px 24px", background: "#fafafa" }}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前场景暂无可执行业务接口，请先在接口顺序中添加接口" /></div>;
  }
  return (
    <div style={{ padding: "12px 16px", background: "#fcfdfe", borderRadius: 6, border: "1px solid #e8e8e8", margin: "4px 0" }}>
      <Space wrap size={8} style={{ marginBottom: 10 }}>
        <Text strong>步骤级变量流转链路明细</Text>
        <Tag color="blue">{scenario.name || scenario.id}</Tag>
        <Tag color="orange">总消费变量：{flow.consumes.length}</Tag>
        <Tag color="green">总产出变量：{flow.produces.length}</Tag>
      </Space>
      <Table
        size="small"
        pagination={false}
        rowKey="key"
        dataSource={flow.steps}
        columns={[
          { title: "顺序", dataIndex: "order", width: 70 },
          { title: "业务接口", dataIndex: "interfaceName", width: 300 },
          {
            title: "消费变量",
            dataIndex: "consumes",
            render: (values: string[]) => values.length ? values.map((value) => <Tag key={value} color="orange">{value}</Tag>) : <Text type="secondary">无</Text>
          },
          {
            title: "产出变量",
            dataIndex: "produces",
            render: (values: string[]) => values.length ? values.map((value) => <Tag key={value} color="green">{value}</Tag>) : <Text type="secondary">无</Text>
          }
        ]}
      />
    </div>
  );
}
