import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Collapse, Input, InputNumber, Select, Space, Tag, Typography } from "antd";
import {
  buildRealBusinessWorkloadPlan,
  normalizeRealBusinessRunConfig,
  realBusinessDurationSec,
  realBusinessConfigFromPlan,
  realBusinessPresetSummary,
  type RealBusinessPreset,
  type RealBusinessRunConfig,
  type RealBusinessTimeUnit
} from "./realBusinessPresets";
import type { WorkloadPlan } from "./workloadPlan";

const { Text } = Typography;

type Props = {
  value: WorkloadPlan;
  running: boolean;
  disabled?: boolean;
  onChange: (plan: WorkloadPlan) => void;
  onStart: () => void;
  advancedContent?: ReactNode;
  effectiveSummary?: string;
};

const presetOptions: Array<{ value: RealBusinessPreset; label: string; description: string }> = [
  { value: "online", label: "在线保持", description: "登录并建立隧道，周期刷新会话，不访问业务页面。" },
  { value: "business", label: "访问业务应用", description: "登录并建立隧道，通过隧道持续访问配置的业务页面。" },
  { value: "session-cycle", label: "登录等待后登出", description: "登录并保持指定时间，登出后再等待指定时间重新登录。" },
  { value: "business-combo", label: "业务访问组合", description: "在线用户和业务访问用户同时运行，业务访问地址可调整。" }
];

function planSignature(plan: WorkloadPlan): string {
  return JSON.stringify(plan);
}

function timeSeconds(config: RealBusinessRunConfig): number {
  return realBusinessDurationSec(config);
}

export function StabilityVerificationPanel({ value, running, disabled = false, onChange, onStart, advancedContent, effectiveSummary }: Props) {
  const [config, setConfig] = useState<RealBusinessRunConfig>(() => realBusinessConfigFromPlan(value));
  const [pendingStart, setPendingStart] = useState(false);
  const initializedRef = useRef(false);
  const ownedPlanSignatureRef = useRef("");
  const valueSignature = JSON.stringify(value);
  const plan = useMemo(() => buildRealBusinessWorkloadPlan(config), [config]);
  const signature = planSignature(plan);

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      return;
    }
    const isOwnApply = valueSignature === ownedPlanSignatureRef.current;
    const external = realBusinessConfigFromPlan(value);
    if (!isOwnApply && JSON.stringify(external) !== JSON.stringify(config)) {
      setConfig(external);
    }
  }, [config, value, valueSignature]);

  useEffect(() => {
    if (!pendingStart) return;
    if (planSignature(value) === signature) {
      setPendingStart(false);
      onStart();
    }
  }, [onStart, pendingStart, signature, value]);

  const patch = (next: Partial<RealBusinessRunConfig>) => {
    const normalized = normalizeRealBusinessRunConfig({ ...config, ...next });
    setConfig(normalized);
    const nextPlan = buildRealBusinessWorkloadPlan(normalized);
    ownedPlanSignatureRef.current = planSignature(nextPlan);
    onChange(nextPlan);
  };

  const start = () => {
    if (planSignature(value) === signature) {
      onStart();
      return;
    }
    setPendingStart(true);
    ownedPlanSignatureRef.current = signature;
    onChange(plan);
  };

  return (
    <div className="real-business-config">
      <div className="real-business-config-head">
        <div>
          <Space size={8} wrap>
            <Text strong>真实业务场景</Text>
            <Tag color="blue">固定预设</Tag>
            <Tag>仅填写本次业务参数</Tag>
          </Space>
          <div className="real-business-config-subtitle">
            选择业务意图，填写本次访问参数；登录、建立隧道、会话保持、登出和清理由预设固定完成。执行时长支持自定义，常用时长仅作为快捷按钮。
          </div>
        </div>
        <Button type="primary" onClick={start} loading={running || pendingStart} disabled={disabled || running}>
          开始真实业务场景
        </Button>
      </div>

      <div className="real-business-presets" role="list">
        {presetOptions.map((preset) => (
          <button
            type="button"
            key={preset.value}
            role="listitem"
            className={`real-business-preset${config.preset === preset.value ? " is-selected" : ""}`}
            aria-pressed={config.preset === preset.value}
            onClick={() => patch({ preset: preset.value })}
          >
            <strong>{preset.label}</strong>
            <span>{preset.description}</span>
          </button>
        ))}
      </div>

      <div className="real-business-main-config">
        <div className="real-business-field">
          <label htmlFor="real-business-duration">执行时长</label>
          <div className="real-business-inline">
            <InputNumber
              id="real-business-duration"
              min={1}
              precision={0}
              value={config.durationValue}
              onChange={(next) => patch({ durationValue: Number(next) || 1 })}
            />
            <Select
              value={config.durationUnit.key}
              style={{ width: 88 }}
              options={[{ value: "second", label: "秒" }, { value: "minute", label: "分钟" }, { value: "hour", label: "小时" }]}
              onChange={(key) => {
                const unit = normalizeRealBusinessRunConfig({ ...config, durationUnit: { key: key as RealBusinessTimeUnit["key"], label: String(key), multiplier: 1 } }).durationUnit;
                patch({ durationUnit: { key, label: unit.label, multiplier: unit.multiplier } });
              }}
            />
            <Space size={6} wrap>
              {[1, 24, 48].map((hours) => (
                <Button key={hours} size="small" onClick={() => patch({ durationValue: hours, durationUnit: { key: "hour", label: "小时", multiplier: 3600 } })}>
                  {hours} 小时
                </Button>
              ))}
            </Space>
          </div>
        </div>

        <div className="real-business-field">
          <label htmlFor="real-business-users">用户数</label>
          <InputNumber id="real-business-users" min={1} precision={0} addonAfter="人" value={config.users} onChange={(next) => patch({ users: Number(next) || 1 })} />
        </div>
      </div>

      {(config.preset === "business" || config.preset === "business-combo") ? (
        <div className="real-business-business-config">
          <div className="real-business-field">
            <label htmlFor="real-business-page-url">业务页面地址</label>
            <Input id="real-business-page-url" value={config.businessUrl} placeholder="http://10.144.241.68/index.html" onChange={(event) => patch({ businessUrl: event.target.value })} />
          </div>
          <div className="real-business-field">
            <label htmlFor="real-business-page-host">Host 头</label>
            <Input id="real-business-page-host" value={config.businessHost} placeholder="留空则使用 URL 中的主机" onChange={(event) => patch({ businessHost: event.target.value })} />
          </div>
          <div className="real-business-field">
            <label htmlFor="real-business-interval">访问间隔</label>
            <InputNumber id="real-business-interval" min={1} precision={0} addonAfter="秒" value={config.businessIntervalSec} onChange={(next) => patch({ businessIntervalSec: Number(next) || 1 })} />
          </div>
        </div>
      ) : null}

      <Collapse
        size="small"
        items={[{
          key: "advanced",
          label: "高级配置",
          children: (
            <div className="real-business-advanced">
              {config.preset === "business-combo" ? (
                <div className="real-business-field">
                  <label htmlFor="real-business-online-users">在线保持用户</label>
                  <InputNumber id="real-business-online-users" min={0} precision={0} addonAfter="人" value={config.onlineUsers} onChange={(next) => patch({ onlineUsers: Number(next) || 0 })} />
                </div>
              ) : null}
              <div className="real-business-field">
                <label htmlFor="real-business-ramp">爬坡时间</label>
                <InputNumber id="real-business-ramp" min={0} precision={0} addonAfter="秒" value={config.rampUpSec} onChange={(next) => patch({ rampUpSec: Number(next) || 0 })} />
              </div>
              <div className="real-business-field">
                <label htmlFor="real-business-timeout">请求超时</label>
                <InputNumber id="real-business-timeout" min={1} precision={0} addonAfter="秒" value={config.requestTimeoutSec} onChange={(next) => patch({ requestTimeoutSec: Number(next) || 1 })} />
              </div>
              {config.preset === "session-cycle" ? (
                <>
                  <div className="real-business-field">
                    <label htmlFor="real-business-logout-delay">登录保持</label>
                    <InputNumber id="real-business-logout-delay" min={0} precision={0} addonAfter="秒" value={config.logoutDelaySec} onChange={(next) => patch({ logoutDelaySec: Number(next) || 0 })} />
                  </div>
                  <div className="real-business-field">
                    <label htmlFor="real-business-relogin">重登间隔</label>
                    <InputNumber id="real-business-relogin" min={1} precision={0} addonAfter="秒" value={config.reloginDelaySec} onChange={(next) => patch({ reloginDelaySec: Number(next) || 1 })} />
                  </div>
                </>
              ) : null}
              <div className="real-business-field">
                <label htmlFor="real-business-cache">页面缓存模式</label>
                <Select
                  id="real-business-cache"
                  value={config.cacheMode}
                  options={[{ value: "cold", label: "冷启动，全部回源" }, { value: "warm", label: "热缓存，静态资源免请求" }, { value: "origin", label: "强制回源" }]}
                  onChange={(cacheMode) => patch({ cacheMode })}
                />
              </div>
              {advancedContent ? <div className="real-business-advanced-external">{advancedContent}</div> : null}
            </div>
          )
        }]}
      />

      <Alert
        type="info"
        showIcon
        message={realBusinessPresetSummary(config)}
        description={effectiveSummary || `本次执行时长为 ${timeSeconds(config)} 秒。验收阈值不参与本页配置；结果页只展示实际观测到的在线、业务、登录登出和资源数据。`}
      />
    </div>
  );
}
