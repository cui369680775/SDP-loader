import { Button, Card, InputNumber, Select, Space, Table, Tag, Typography } from "antd";
import type { UnifiedLoadPlan, UnifiedLoadStage } from "./loadModel";
import { planDurationSec, planPeakConcurrency } from "./loadModel";
import { warmupSteadyCooldownPreset } from "./loadPlanCore.mjs";

type Props = {
  value: UnifiedLoadPlan;
  onChange: (plan: UnifiedLoadPlan) => void;
  title?: string;
};

const fixedPlan = (value: UnifiedLoadPlan): Extract<UnifiedLoadPlan, { model: "fixed" }> => value.model === "fixed"
  ? value
  : { model: "fixed", targetConcurrency: value.stages[value.stages.length - 1]?.targetConcurrency || 1, rampUpSec: 0, holdSec: value.stages.reduce((sum, stage) => sum + stage.holdSec, 0) || 60 };

const staircasePlan = (value: UnifiedLoadPlan): Extract<UnifiedLoadPlan, { model: "staircase" }> => value.model === "staircase"
  ? value
  : { model: "staircase", stages: [{ id: "stage-1", name: "阶段 1", targetConcurrency: value.targetConcurrency, transitionSec: value.rampUpSec, holdSec: value.holdSec }] };

function presetStages(kind: string, current: UnifiedLoadPlan): UnifiedLoadStage[] {
  const target = Math.max(1, planPeakConcurrency(current));
  if (kind === "warmup-steady-cooldown") {
    return warmupSteadyCooldownPreset(target).stages;
  }
  if (kind === "step") {
    return [
      { id: `stage-${Date.now()}-1`, name: "阶段 1", targetConcurrency: Math.max(1, Math.round(target * 0.25)), transitionSec: 30, holdSec: 120 },
      { id: `stage-${Date.now()}-2`, name: "阶段 2", targetConcurrency: Math.max(1, Math.round(target * 0.5)), transitionSec: 30, holdSec: 120 },
      { id: `stage-${Date.now()}-3`, name: "阶段 3", targetConcurrency: target, transitionSec: 30, holdSec: 120 }
    ];
  }
  return staircasePlan(current).stages;
}

export function LoadPlanEditor({ value, onChange, title = "压测模型" }: Props) {
  const updateFixed = (patch: Partial<Extract<UnifiedLoadPlan, { model: "fixed" }>>) => onChange({ ...fixedPlan(value), ...patch });
  const updateStages = (stages: UnifiedLoadStage[]) => onChange({ model: "staircase", stages });
  const currentStages = staircasePlan(value).stages;
  const duration = planDurationSec(value);
  const peak = planPeakConcurrency(value);

  return (
    <Card size="small" title={title}>
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        <Space wrap>
          <Select
            value={value.model}
            style={{ width: 180 }}
            options={[{ label: "固定并发", value: "fixed" }, { label: "阶梯压测", value: "staircase" }]}
            onChange={(model: "fixed" | "staircase") => onChange(model === "fixed" ? fixedPlan(value) : { model: "staircase", stages: currentStages })}
          />
          <Tag color="blue">计划时长 {duration}s</Tag>
          <Tag color="cyan">峰值并发 {peak}</Tag>
        </Space>
        {value.model === "fixed" ? (
          <Space wrap>
            <InputNumber addonBefore="目标并发" min={1} value={value.targetConcurrency} onChange={(next) => updateFixed({ targetConcurrency: Math.max(1, Number(next) || 1) })} />
            <InputNumber addonBefore="启动爬坡" addonAfter="秒" min={0} value={value.rampUpSec} onChange={(next) => updateFixed({ rampUpSec: Math.max(0, Number(next) || 0) })} />
            <InputNumber addonBefore="稳定保持" addonAfter="秒" min={1} value={value.holdSec} onChange={(next) => updateFixed({ holdSec: Math.max(1, Number(next) || 1) })} />
          </Space>
        ) : (
          <>
            <Space wrap>
              <Select
                placeholder="阶段预设"
                style={{ width: 220 }}
                allowClear
                options={[{ label: "三阶段快捷预设", value: "warmup-steady-cooldown" }, { label: "三步阶梯预设", value: "step" }]}
                onChange={(kind) => kind && updateStages(presetStages(kind, value))}
              />
              <Button onClick={() => updateStages([...currentStages, { id: `stage-${Date.now()}`, name: `阶段 ${currentStages.length + 1}`, targetConcurrency: Math.max(1, peak), transitionSec: 30, holdSec: 60 }])}>添加阶段</Button>
            </Space>
            <Table<UnifiedLoadStage>
              size="small"
              pagination={false}
              rowKey="id"
              dataSource={currentStages}
              columns={[
                { title: "阶段", dataIndex: "name", render: (name: string, row) => <Typography.Text>{name}</Typography.Text> },
                { title: "目标并发", render: (_, row) => <InputNumber min={1} value={row.targetConcurrency} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, targetConcurrency: Math.max(1, Number(next) || 1) } : item))} /> },
                { title: "变更时长(s)", render: (_, row) => <InputNumber min={0} value={row.transitionSec} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, transitionSec: Math.max(0, Number(next) || 0) } : item))} /> },
                { title: "保持时长(s)", render: (_, row) => <InputNumber min={1} value={row.holdSec} onChange={(next) => updateStages(currentStages.map((item) => item.id === row.id ? { ...item, holdSec: Math.max(1, Number(next) || 1) } : item))} /> },
                { title: "操作", render: (_, row) => <Button danger size="small" disabled={currentStages.length <= 1} onClick={() => updateStages(currentStages.filter((item) => item.id !== row.id))}>删除</Button> }
              ]}
            />
          </>
        )}
      </Space>
    </Card>
  );
}
