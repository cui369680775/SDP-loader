import { Collapse, Space, Typography } from "antd";
import { LoadPlanEditor } from "./loadPlanEditor";
import { WorkloadSceneEditor } from "./WorkloadSceneEditor";
import type { UnifiedLoadPlan } from "./loadModel";
import type { WorkloadPlan } from "./workloadPlan";

const { Text } = Typography;

type Props = {
  plan: WorkloadPlan;
  flows: Array<{ value: string; label: string }>;
  onPlanChange: (plan: WorkloadPlan) => void;
  loadPlan: UnifiedLoadPlan;
  onLoadPlanChange: (plan: UnifiedLoadPlan) => void;
};

/**
 * Advanced controls are intentionally isolated from the common run form.
 * They edit the same WorkloadPlan/UnifiedLoadPlan used by the runner; no
 * second set of values is persisted by this component.
 */
export function RealBusinessAdvancedConfig({ plan, flows, onPlanChange, loadPlan, onLoadPlanChange }: Props) {
  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <div>
        <Text strong>高级负载与行为分配</Text>
        <div className="real-business-config-subtitle">
          用于自定义行为组、用户分配比例或底层负载模式。常规场景不需要修改这里。
        </div>
      </div>
      <WorkloadSceneEditor value={plan} flows={flows} onChange={onPlanChange} />
      <Collapse
        size="small"
        items={[{
          key: "advanced-load",
          label: "高级负载曲线",
          children: (
            <LoadPlanEditor
              value={loadPlan}
              onChange={onLoadPlanChange}
              title="在线用户规模曲线"
              fixedModelLabel="固定用户规模"
              staircaseModelLabel="阶梯用户规模"
              targetLabel="目标在线用户"
              peakLabel="峰值在线用户"
              hideFixedDetailsOnStaircase
              hideFixedInputs
            />
          )
        }]}
      />
    </Space>
  );
}
