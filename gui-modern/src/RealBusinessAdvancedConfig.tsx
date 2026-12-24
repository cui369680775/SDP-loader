import { Collapse, InputNumber, Typography } from "antd";
import { LoadPlanEditor } from "./loadPlanEditor";
import type { UnifiedLoadPlan } from "./loadModel";
import { Field, FieldGrid } from "./ui/Layout";
import { constrainWorkloadAcceptance, type WorkloadPlan } from "./workloadPlan";

const { Text } = Typography;

type Props = {
  plan: WorkloadPlan;
  onPlanChange: (plan: WorkloadPlan) => void;
  loadPlan: UnifiedLoadPlan;
  onLoadPlanChange: (plan: UnifiedLoadPlan) => void;
};

/**
 * 真实业务场景的「高级配置」内容：验收口径 + 阶梯负载曲线。
 *
 * 用户行为与各组用户数只在上方的真实业务场景面板里编辑（多选开关 + 每组用户数），
 * 这里不再放第二套「测试目标 / 行为组」编辑器，避免两套控件用不同口径描述同一份计划。
 * 两个区块都直接改写传入的 WorkloadPlan / UnifiedLoadPlan，不另存状态。
 */
export function RealBusinessAdvancedConfig({ plan, onPlanChange, loadPlan, onLoadPlanChange }: Props) {
  const holdSec = Math.max(1, Math.round(Number(plan.population.hold_sec) || 1));
  const patchAcceptance = (patch: Partial<WorkloadPlan["acceptance_policy"]>) => {
    onPlanChange(constrainWorkloadAcceptance({ ...plan, acceptance_policy: { ...plan.acceptance_policy, ...patch } }));
  };
  return (
    <div className="real-business-advanced-config">
      <section className="real-business-advanced-section">
        <div className="workload-editor-heading">
          <Text strong>高级验收设置</Text>
          <Text type="secondary">只影响本次计划的验收判定口径，不改变用户行为与负载规模</Text>
        </div>
        <FieldGrid columns={3} minColumnWidth={180}>
          <Field label="最低在线率">
            <InputNumber
              addonAfter="%"
              min={1}
              max={100}
              precision={0}
              style={{ width: "100%" }}
              value={Math.round(plan.acceptance_policy.min_online_ratio * 100)}
              onChange={(next) => patchAcceptance({ min_online_ratio: Math.min(100, Math.max(1, Number(next) || 1)) / 100 })}
            />
          </Field>
          <Field label="最短稳定时长">
            <InputNumber
              addonAfter="秒"
              min={1}
              max={holdSec}
              precision={0}
              style={{ width: "100%" }}
              value={plan.acceptance_policy.min_stable_sec}
              onChange={(next) => patchAcceptance({ min_stable_sec: Math.min(holdSec, Math.max(1, Number(next) || 1)) })}
            />
          </Field>
          <Field label="最大错误率">
            <InputNumber
              addonAfter="%"
              min={0}
              max={100}
              precision={0}
              style={{ width: "100%" }}
              value={Math.round(plan.acceptance_policy.max_error_rate * 100)}
              onChange={(next) => patchAcceptance({ max_error_rate: Math.min(100, Math.max(0, Number(next) || 0)) / 100 })}
            />
          </Field>
        </FieldGrid>
      </section>
      <Collapse
        size="small"
        items={[{
          key: "advanced-load",
          label: "高级负载曲线（阶梯用户规模）",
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
    </div>
  );
}
