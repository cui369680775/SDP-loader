import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Collapse, InputNumber, Select, Space, Switch, Tag, Tooltip } from "antd";
import {
  REAL_BUSINESS_GROUP_DEFS,
  REAL_BUSINESS_TIME_UNITS,
  realBusinessDraftSummary,
  realBusinessPlanDraft,
  realBusinessPlanFromDraft,
  type RealBusinessGroupDraft,
  type RealBusinessGroupKey,
  type RealBusinessPlanDraft,
  type RealBusinessTimeUnitKey
} from "./realBusinessPresets";
import type { WorkloadPlan } from "./workloadPlan";

type Props = {
  value: WorkloadPlan;
  running: boolean;
  disabled?: boolean;
  onChange: (plan: WorkloadPlan) => void;
  onStart: () => void;
  advancedContent?: ReactNode;
};

const MAX_GROUP_USERS = 1_000_000;
const DURATION_PRESETS = [1, 24, 48];
const TIME_UNIT_KEYS = Object.keys(REAL_BUSINESS_TIME_UNITS) as RealBusinessTimeUnitKey[];

/**
 * 真实业务场景配置面板。
 *
 * 计划（value: WorkloadPlan）是唯一真源：页面状态每次由 realBusinessPlanDraft(value) 派生，
 * 每次编辑都用 realBusinessPlanFromDraft 写回整份计划，不在组件里另存一份会与计划分叉的配置。
 *
 * 行为用多选开关表达：在线保持 / 业务访问 / 登录登出循环各自独立开关、各自填写用户数，
 * 选中的行为同时运行，总在线用户数 = 各组之和。「在线保持 + 业务访问」不再是一个单独的预设，
 * 同时打开这两个开关就是原来的「业务访问组合」。
 */
export function StabilityVerificationPanel({ value, running, disabled = false, onChange, onStart, advancedContent }: Props) {
  const locked = disabled || running;
  const draft = useMemo(() => realBusinessPlanDraft(value), [value]);
  const enabledCount = REAL_BUSINESS_GROUP_DEFS.filter((def) => draft.groups[def.key].enabled).length;
  const holdSec = Math.max(1, Math.round(Number(value.population.hold_sec) || 1));

  // 时长单位只是展示偏好，计划里只存秒。切单位时把时长取整到新单位；
  // 外部（如阶梯曲线）改了总时长且当前单位除不尽时，回到计划推荐的单位。
  const [unitKey, setUnitKey] = useState<RealBusinessTimeUnitKey>(() => draft.durationUnit.key);
  const unit = REAL_BUSINESS_TIME_UNITS[unitKey];
  const previousHoldSecRef = useRef(holdSec);
  useEffect(() => {
    if (previousHoldSecRef.current === holdSec) return;
    previousHoldSecRef.current = holdSec;
    if (holdSec % unit.multiplier !== 0) setUnitKey(draft.durationUnit.key);
  }, [draft.durationUnit.key, holdSec, unit.multiplier]);

  const commit = (next: RealBusinessPlanDraft) => onChange(realBusinessPlanFromDraft(next, value));

  const patchGroup = (key: RealBusinessGroupKey, patch: Partial<RealBusinessGroupDraft & { reloginDelaySec: number; cycleIntervalSec: number }>) => {
    commit({ ...draft, groups: { ...draft.groups, [key]: { ...draft.groups[key], ...patch } } });
  };

  const toggleGroup = (key: RealBusinessGroupKey, enabled: boolean) => {
    if (locked) return;
    const group = draft.groups[key];
    if (group.enabled === enabled) return;
    if (!enabled) {
      if (enabledCount <= 1) return; // 至少保留一种行为，最后一种由开关的 disabled + Tooltip 拦住
      commit({ ...draft, groups: { ...draft.groups, [key]: { ...group, enabled: false } } });
      return;
    }
    if (draft.staircase) {
      // 阶梯模式的峰值固定：新开启的行为只能用尚未分配的空闲用户
      if (draft.onlineOnlyUsers < 1) return;
      commit({ ...draft, groups: { ...draft.groups, [key]: { ...group, enabled: true, users: Math.min(group.users, draft.onlineOnlyUsers) } } });
      return;
    }
    commit({ ...draft, groups: { ...draft.groups, [key]: { ...group, enabled: true } } });
  };

  const setDurationValue = (next: number | null) => {
    const amount = Math.max(1, Math.floor(Number(next) || 1));
    commit({ ...draft, durationValue: amount, durationUnit: unit });
  };
  const changeUnit = (nextKey: RealBusinessTimeUnitKey) => {
    const nextUnit = REAL_BUSINESS_TIME_UNITS[nextKey];
    setUnitKey(nextKey);
    if (holdSec % nextUnit.multiplier === 0) return; // 已是整数倍，只换显示单位，不改计划
    commit({ ...draft, durationValue: Math.max(1, Math.round(holdSec / nextUnit.multiplier)), durationUnit: nextUnit });
  };
  const setDurationPreset = (hours: number) => {
    setUnitKey("hour");
    commit({ ...draft, durationValue: hours, durationUnit: REAL_BUSINESS_TIME_UNITS.hour });
  };

  return (
    <div className="real-business-config">
      <div className="real-business-config-head">
        <div className="real-business-config-subtitle">
          勾选本次要模拟的用户行为，可多选：选中的行为同时运行，各组用户数相加就是本次的在线用户总数。登录、建连、会话保持与清理由对应流程完成。
        </div>
        <Button type="primary" onClick={onStart} loading={running} disabled={disabled || running}>
          开始真实业务场景
        </Button>
      </div>

      <div className="real-business-groups" role="group" aria-label="用户行为（可多选）">
        {REAL_BUSINESS_GROUP_DEFS.map((def) => {
          const group = draft.groups[def.key];
          const intervalField = def.intervalField;
          const intervalValue = intervalField ? Number((group as unknown as Record<string, number>)[intervalField]) || 1 : 0;
          const lastEnabled = group.enabled && enabledCount <= 1;
          const staircaseFull = !group.enabled && draft.staircase && draft.onlineOnlyUsers < 1;
          const blockedReason = lastEnabled
            ? "至少保留一种用户行为；要关闭它，请先开启另一种行为"
            : staircaseFull
              ? `阶梯负载峰值 ${draft.targetOnlineUsers} 人已被现有行为占满：先调小其他行为的用户数，或在高级配置里提高负载曲线峰值`
              : undefined;
          // 阶梯模式下已开启的行为最多占用「自己的用户数 + 尚未分配的空闲用户」；固定模式下总人数随各组之和变化
          const usersMax = draft.staircase && group.enabled ? Math.max(1, group.users + draft.onlineOnlyUsers) : MAX_GROUP_USERS;
          return (
            <div key={def.key} className={`real-business-group${group.enabled ? " is-enabled" : ""}`}>
              <div className="real-business-group-head">
                <Tooltip title={blockedReason}>
                  <span className="real-business-group-switch">
                    <Switch
                      size="small"
                      checked={group.enabled}
                      disabled={locked || lastEnabled || staircaseFull}
                      aria-label={`${def.label}开关`}
                      onChange={(checked) => toggleGroup(def.key, checked)}
                    />
                  </span>
                </Tooltip>
                <strong>{def.label}</strong>
                <Tag color={group.enabled ? "blue" : "default"}>{group.enabled ? "已开启" : "已关闭"}</Tag>
              </div>
              <p className="real-business-group-desc">{def.description}</p>
              <div className="real-business-group-fields">
                <label htmlFor={`real-business-users-${def.key}`}>用户数</label>
                <InputNumber
                  id={`real-business-users-${def.key}`}
                  size="small"
                  min={1}
                  max={usersMax}
                  precision={0}
                  addonAfter="人"
                  disabled={!group.enabled || locked}
                  value={group.users}
                  onChange={(next) => patchGroup(def.key, { users: Math.min(usersMax, Math.max(1, Math.floor(Number(next) || 1))) })}
                />
                {intervalField && group.enabled ? (
                  <>
                    <label htmlFor={`real-business-${intervalField}`}>{def.intervalLabel}</label>
                    <InputNumber
                      id={`real-business-${intervalField}`}
                      size="small"
                      min={1}
                      precision={0}
                      addonAfter="秒"
                      disabled={locked}
                      value={intervalValue}
                      onChange={(next) => patchGroup(def.key, { [intervalField]: Math.max(1, Math.floor(Number(next) || 1)) } as Partial<RealBusinessGroupDraft & { reloginDelaySec: number; cycleIntervalSec: number }>)}
                    />
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="real-business-main-config">
        <div className="real-business-field">
          <label htmlFor="real-business-duration">执行时长</label>
          <div className="real-business-inline">
            <InputNumber
              id="real-business-duration"
              min={1}
              precision={0}
              disabled={locked || draft.staircase}
              value={holdSec / unit.multiplier}
              onChange={setDurationValue}
            />
            <Select
              aria-label="执行时长单位"
              value={unitKey}
              style={{ width: 84 }}
              disabled={locked || draft.staircase}
              options={TIME_UNIT_KEYS.map((key) => ({ value: key, label: REAL_BUSINESS_TIME_UNITS[key].label }))}
              onChange={(key) => changeUnit(key as RealBusinessTimeUnitKey)}
            />
            <Space size={6} wrap>
              {DURATION_PRESETS.map((hours) => (
                <Button key={hours} size="small" disabled={locked || draft.staircase} onClick={() => setDurationPreset(hours)}>
                  {hours} 小时
                </Button>
              ))}
            </Space>
          </div>
        </div>
        <div className="real-business-field">
          <label htmlFor="real-business-ramp">爬坡时间</label>
          <InputNumber
            id="real-business-ramp"
            min={0}
            max={holdSec}
            precision={0}
            addonAfter="秒"
            disabled={locked || draft.staircase}
            value={draft.rampUpSec}
            onChange={(next) => commit({ ...draft, rampUpSec: Math.min(holdSec, Math.max(0, Math.floor(Number(next) || 0))) })}
          />
        </div>
      </div>

      {draft.staircase ? (
        <div className="real-business-note">
          当前为阶梯用户规模：峰值与总时长由「高级配置 › 高级负载曲线」决定，本页只调整各行为的用户分配（合计不超过峰值 {draft.targetOnlineUsers} 人）。
        </div>
      ) : null}
      {draft.customBehaviorCount > 0 ? (
        <div className="real-business-note">
          当前计划还包含 {draft.customBehaviorCount} 个自定义行为（来自旧版配置或高级编辑），本页不改写它们，保存时原样保留。
        </div>
      ) : null}

      {advancedContent ? (
        <Collapse
          size="small"
          items={[{
            key: "advanced",
            label: "高级配置：验收口径与阶梯负载曲线",
            children: <div className="real-business-advanced">{advancedContent}</div>
          }]}
        />
      ) : null}

      <div className="real-business-summary" role="status">
        {realBusinessDraftSummary(draft)}
      </div>
    </div>
  );
}
