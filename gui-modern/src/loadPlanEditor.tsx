import { Button, Card, InputNumber, Select, Space, Table, Tag, Typography } from "antd";
import type { ReactNode } from "react";
import type { UnifiedLoadPlan, UnifiedLoadStage } from "./loadModel";
import { planDurationSec, planPeakConcurrency } from "./loadModel";

type Props = {
  value: UnifiedLoadPlan;
  onChange: (plan: UnifiedLoadPlan) => void;
  title?: string;
  extra?: ReactNode;
  fixedModelLabel?: string;
  staircaseModelLabel?: string;
  targetLabel?: string;
  peakLabel?: string;
  stageDetailsTitle?: string;
  peakValue?: number;
  showTargetConcurrency?: boolean;
  hideFixedInputs?: boolean;
  renderFixedDetails?: () => ReactNode;
  renderStageDetails?: (stage: UnifiedLoadStage) => ReactNode;
  /** 阶梯压测由阶段自行分配场景时，隐藏全局场景选择，避免两处配置含义冲突。 */
  hideFixedDetailsOnStaircase?: boolean;
};

const fixedPlan = (value: UnifiedLoadPlan): Extract<UnifiedLoadPlan, { model: "fixed" }> => value.model === "fixed"
  ? value
  : { model: "fixed", targetConcurrency: value.stages[value.stages.length - 1]?.targetConcurrency || 1, rampUpSec: 0, holdSec: value.stages.reduce((sum, stage) => sum + stage.holdSec, 0) || 60 };

const staircasePlan = (value: UnifiedLoadPlan): Extract<UnifiedLoadPlan, { model: "staircase" }> => value.model === "staircase"
  ? value
  : { model: "staircase", stages: [
    { id: "stage-1", name: "阶段 1", targetConcurrency: Math.max(1, Math.round(value.targetConcurrency * 0.33)), transitionSec: value.rampUpSec, holdSec: Math.max(1, Math.round(value.holdSec / 3)) },
    { id: "stage-2", name: "阶段 2", targetConcurrency: Math.max(1, Math.round(value.targetConcurrency * 0.66)), transitionSec: 30, holdSec: Math.max(1, Math.round(value.holdSec / 3)) },
    { id: "stage-3", name: "阶段 3", targetConcurrency: value.targetConcurrency, transitionSec: 30, holdSec: Math.max(1, value.holdSec - Math.max(1, Math.round(value.holdSec / 3)) * 2) }
  ] };

export function LoadPlanEditor({
  value,
  onChange,
  title = "压测模型",
  extra,
  fixedModelLabel = "固定用户规模",
  staircaseModelLabel = "阶梯用户规模",
  targetLabel = "目标在线用户",
  peakLabel = "峰值在线用户",
  stageDetailsTitle = "阶段行为覆盖",
  peakValue,
  showTargetConcurrency = true,
  hideFixedInputs = false,
  renderFixedDetails,
  renderStageDetails,
  hideFixedDetailsOnStaircase = false
}: Props) {
  const updateFixed = (patch: Partial<Extract<UnifiedLoadPlan, { model: "fixed" }>>) => onChange({ ...fixedPlan(value), ...patch });
  const updateStages = (stages: UnifiedLoadStage[]) => onChange({ model: "staircase", stages });
  const currentStages = staircasePlan(value).stages;
  const duration = planDurationSec(value);
  const peak = planPeakConcurrency(value);

  return (
    <Card size="small" title={title} extra={extra}>
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        <div className="load-plan-summary">
          <Space wrap>
            <Select
              value={value.model}
              style={{ width: 180 }}
              options={[{ label: fixedModelLabel, value: "fixed" }, { label: staircaseModelLabel, value: "staircase" }]}
              onChange={(model: "fixed" | "staircase") => onChange(model === "fixed" ? fixedPlan(value) : { model: "staircase", stages: currentStages })}
            />
            <Tag color="blue">计划时长 {duration}s</Tag>
            <Tag color="cyan">{peakLabel} {peakValue ?? peak}</Tag>
          </Space>
          {renderFixedDetails && (!hideFixedDetailsOnStaircase || value.model === "fixed") ? <div className="load-plan-scenario-picker"><Typography.Text strong>执行场景（必填）</Typography.Text>{renderFixedDetails()}</div> : null}
        </div>
        {value.model === "fixed" ? (!hideFixedInputs ? (
          <>
          <Space wrap>
            {showTargetConcurrency ? <InputNumber addonBefore={targetLabel} min={1} value={value.targetConcurrency} onChange={(next) => updateFixed({ targetConcurrency: Math.max(1, Number(next) || 1) })} /> : null}
            <InputNumber addonBefore="启动爬坡" addonAfter="秒" min={0} value={value.rampUpSec} onChange={(next) => updateFixed({ rampUpSec: Math.max(0, Number(next) || 0) })} />
            <InputNumber addonBefore="稳定保持" addonAfter="秒" min={1} value={value.holdSec} onChange={(next) => updateFixed({ holdSec: Math.max(1, Number(next) || 1) })} />
          </Space>
          </>
        ) : null) : (
          <>
            <Space wrap>
              <Button onClick={() => updateStages([...currentStages, { id: `stage-${Date.now()}`, name: `阶段 ${currentStages.length + 1}`, targetConcurrency: Math.max(1, peak), transitionSec: 30, holdSec: 60 }])}>添加用户阶段</Button>
            </Space>
            <Table<UnifiedLoadStage>
              size="small"
              pagination={false}
              rowKey="id"
              dataSource={currentStages}
              columns={[
                { title: "阶段", dataIndex: "name", render: (name: string, row) => <Typography.Text>{name}</Typography.Text> },
                ...(showTargetConcurrency ? [{ title: targetLabel, render: (_: unknown, row: UnifiedLoadStage) => <InputNumber min={1} value={row.targetConcurrency} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, targetConcurrency: Math.max(1, Number(next) || 1) } : item))} /> }] : []),
                { title: "变更时长(s)", render: (_, row) => <InputNumber min={0} value={row.transitionSec} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, transitionSec: Math.max(0, Number(next) || 0) } : item))} /> },
                { title: "保持时长(s)", render: (_, row) => <InputNumber min={1} value={row.holdSec} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, holdSec: Math.max(1, Number(next) || 1) } : item))} /> },
                ...(renderStageDetails ? [{ title: stageDetailsTitle, width: 360, render: (_: unknown, row: UnifiedLoadStage) => renderStageDetails(row) }] : []),
                { title: "操作", render: (_, row) => <Button danger size="small" disabled={currentStages.length <= 1} onClick={() => updateStages(currentStages.filter((item) => item.id !== row.id))}>删除</Button> }
              ]}
            />
          </>
        )}
      </Space>
    </Card>
  );
}
