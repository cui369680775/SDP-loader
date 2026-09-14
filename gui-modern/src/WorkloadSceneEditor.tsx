import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Collapse, InputNumber, Segmented, Select, Space, Tag, Typography } from "antd";
import { useMemo } from "react";
import { compileWorkloadPlan, constrainWorkloadAcceptance, type WorkloadBehavior, type WorkloadKind, type WorkloadPlan } from "./workloadPlan";

const { Text } = Typography;

type Props = {
  value: WorkloadPlan;
  flows: Array<{ value: string; label: string }>;
  onChange: (value: WorkloadPlan) => void;
};

export function WorkloadSceneEditor({ value, flows, onChange }: Props) {
  const result = useMemo(() => {
    try {
      return { runtime: compileWorkloadPlan(value), error: "" };
    } catch (error) {
      return { runtime: null, error: (error as Error).message };
    }
  }, [value]);
  const patch = (next: Partial<WorkloadPlan>) => onChange(constrainWorkloadAcceptance({ ...value, ...next }));
  const defaultBehavior = (): WorkloadBehavior => ({
    id: `behavior-${Date.now()}`,
    name: flows[0]?.label || "业务流程",
    active_users: Math.min(value.population.target_online_users, Math.max(1, Math.round(value.population.target_online_users * 0.2))),
    flow_ref: flows[0]?.value || "flow-default",
    mode: "interval",
    interval_sec: 30
  });
  const setKind = (kind: WorkloadKind) => {
    if (kind === "online") return patch({ kind, behaviors: [] });
    const behaviors = value.behaviors.length ? value.behaviors : [defaultBehavior()];
    patch({ kind, behaviors: kind === "active" ? behaviors.slice(0, 1) : behaviors });
  };
  const patchBehavior = (index: number, behaviorPatch: Partial<WorkloadBehavior>) => {
    const behaviors = value.behaviors.map((behavior, current) => current === index ? { ...behavior, ...behaviorPatch } : behavior);
    patch({ behaviors });
  };
  const stagedPopulation = Boolean(value.population.stages?.length);
  const stagedDurationSec = value.population.stages?.reduce((total, stage) => total + stage.transition_sec + stage.hold_sec, 0) || 0;
  const activeUsers = value.behaviors.reduce((total, behavior) => total + Number(behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * value.population.target_online_users)), 0);
  const onlineOnlyUsers = Math.max(0, value.population.target_online_users - activeUsers);

  return (
    <div className="workload-editor">
      <section className="workload-editor-section">
        <div className="workload-editor-heading">
          <Text strong>测试目标</Text>
          <Text type="secondary">在线保持 / 单一业务 / 多行为组合</Text>
        </div>
        <Segmented
          block
          value={value.kind}
          options={[{ label: "在线用户", value: "online" }, { label: "活跃用户", value: "active" }, { label: "自定义行为", value: "custom" }]}
          onChange={(kind) => setKind(kind as WorkloadKind)}
        />
      </section>

      <section className="workload-editor-section">
        <div className="workload-editor-heading">
          <Text strong>用户规模</Text>
          <Text type="secondary">在线用户/在线客户端口径</Text>
        </div>
        {!stagedPopulation ? <Space wrap>
          <InputNumber addonBefore="目标在线用户" min={1} value={value.population.target_online_users} onChange={(next) => patch({ population: { ...value.population, target_online_users: Number(next) || 1 } })} />
          <InputNumber addonBefore="达到目标" addonAfter="秒" min={0} value={value.population.ramp_up_sec} onChange={(next) => patch({ population: { ...value.population, ramp_up_sec: Number(next) || 0 } })} />
          <InputNumber addonBefore="稳定保持" addonAfter="秒" min={1} value={value.population.hold_sec} onChange={(next) => patch({ population: { ...value.population, hold_sec: Number(next) || 1 } })} />
        </Space> : <Space wrap>
          <Tag color="blue">阶梯用户规模</Tag>
          <Text>峰值在线用户 {value.population.target_online_users}</Text>
          <Text>计划时长 {stagedDurationSec} 秒</Text>
        </Space>}
      </section>

      {value.kind !== "online" ? <section className="workload-editor-section">
        <div className="workload-editor-heading">
          <Text strong>用户行为</Text>
          <Text type="secondary">在线用户中的业务行为分组</Text>
        </div>
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          {value.behaviors.map((behavior, index) => (
            <div className="workload-behavior-row" key={behavior.id}>
              <Text className="workload-behavior-index">行为 {index + 1}</Text>
              <Space wrap align="center">
                <Select aria-label={`行为 ${index + 1}业务场景`} style={{ width: 240 }} value={behavior.flow_ref} options={flows} onChange={(flowRef) => patchBehavior(index, { flow_ref: flowRef, name: flows.find((flow) => flow.value === flowRef)?.label || behavior.name })} />
                <InputNumber addonBefore="用户数" min={1} max={value.population.target_online_users} value={behavior.active_users ?? Math.round(Number(behavior.active_ratio || 0) * value.population.target_online_users)} onChange={(next) => patchBehavior(index, { active_users: Number(next) || 1, active_ratio: undefined })} />
                <Segmented value={behavior.mode} options={[{ label: "持续执行", value: "continuous" }, { label: "固定间隔", value: "interval" }]} onChange={(mode) => patchBehavior(index, { mode: mode as WorkloadBehavior["mode"], interval_sec: mode === "interval" ? Math.max(1, Number(behavior.interval_sec || 30)) : undefined })} />
                {behavior.mode === "interval" ? <InputNumber addonBefore="每隔" addonAfter="秒" min={1} value={behavior.interval_sec} onChange={(next) => patchBehavior(index, { interval_sec: Number(next) || 1 })} /> : null}
                {value.kind === "custom" && value.behaviors.length > 1 ? <Button icon={<DeleteOutlined />} aria-label={`删除行为 ${index + 1}`} onClick={() => patch({ behaviors: value.behaviors.filter((_, current) => current !== index) })} /> : null}
              </Space>
            </div>
          ))}
          {value.kind === "custom" ? <Button icon={<PlusOutlined />} onClick={() => patch({ behaviors: [...value.behaviors, defaultBehavior()] })}>添加行为组</Button> : null}
        </Space>
      </section> : <section className="workload-editor-section workload-editor-muted">
        <Tag color="default">仅保持在线</Tag>
        <Text type="secondary">本次不执行显式业务访问</Text>
      </section>}

      <section className="workload-editor-summary">
        {result.error ? <Alert type="error" showIcon message={result.error} /> : <Alert type="info" showIcon message="执行摘要" description={result.runtime?.summary || `${value.population.target_online_users} 个在线用户`} />}
        {value.kind !== "online" && onlineOnlyUsers > 0 ? <Text type="secondary">未分配行为的用户：{onlineOnlyUsers} 人，仅保持在线</Text> : null}
      </section>

      <Collapse size="small" items={[{
        key: "acceptance",
        label: "高级验收设置",
        children: <Space wrap>
          <InputNumber addonBefore="最低在线率" addonAfter="%" min={1} max={100} value={value.acceptance_policy.min_online_ratio * 100} onChange={(next) => patch({ acceptance_policy: { ...value.acceptance_policy, min_online_ratio: Number(next || 1) / 100 } })} />
          <InputNumber addonBefore="最短稳定" addonAfter="秒" min={1} value={value.acceptance_policy.min_stable_sec} onChange={(next) => patch({ acceptance_policy: { ...value.acceptance_policy, min_stable_sec: Number(next) || 1 } })} />
          <InputNumber addonBefore="最大错误率" addonAfter="%" min={0} max={100} value={value.acceptance_policy.max_error_rate * 100} onChange={(next) => patch({ acceptance_policy: { ...value.acceptance_policy, max_error_rate: Number(next || 0) / 100 } })} />
        </Space>
      }]} />
    </div>
  );
}
