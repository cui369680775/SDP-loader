import { type ReactNode } from "react";
import {
  Alert,
  Button,
  Card,
  Divider,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography
} from "antd";
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CloudServerOutlined,
  InfoCircleOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SyncOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import type {
  BusinessScenario,
  RealBusinessJourneyConfig,
  ScenarioModel
} from "./types";
import { Field, FieldGrid, Stack } from "./ui/Layout";

const { Text, Title } = Typography;

interface RealBusinessJourneyEditorProps {
  journey: RealBusinessJourneyConfig;
  legacyFlow?: boolean;
  onPatchJourney: (patch: Partial<RealBusinessJourneyConfig>) => void;
  onConvertLegacyFlow?: () => void;
  controlScenarioOptions: Array<{ label: string; value: string }>;
  businessScenarioOptions: Array<{ label: string; value: string }>;
  modelScenarios: ScenarioModel[];
  modelBusinessScenarios: BusinessScenario[];
  cleanupPolicy: "always" | "on_success" | "manual";
  onPatchCleanupPolicy: (cleanupPolicy: "always" | "on_success" | "manual") => void;
}

export function RealBusinessJourneyEditor({
  journey,
  legacyFlow,
  onPatchJourney,
  onConvertLegacyFlow,
  controlScenarioOptions,
  businessScenarioOptions,
  modelScenarios,
  modelBusinessScenarios,
  cleanupPolicy,
  onPatchCleanupPolicy
}: RealBusinessJourneyEditorProps) {
  const controlScenario = modelScenarios.find((item) => item.id === journey.controlScenarioId);
  const businessScenario = modelBusinessScenarios.find((item) => item.id === journey.business.scenarioId);

  const modeLabel =
    journey.business.mode === "once"
      ? "单次执行"
      : journey.business.mode === "continuous"
        ? "持续执行"
        : `每 ${journey.business.intervalSec}s 执行`;

  return (
    <Stack gap="md">
      {legacyFlow ? (
        <Alert
          type="warning"
          showIcon
          message="当前场景使用旧版高级流程"
          description="旧流程仍可执行。转换为简化旅程后，将按控制层场景、客户端生命周期、业务场景和系统处理组清晰编排。"
          action={
            onConvertLegacyFlow ? (
              <Button size="small" type="primary" onClick={onConvertLegacyFlow}>
                转换为现代化旅程
              </Button>
            ) : null
          }
        />
      ) : null}

      {/* Top Visual Journey Pipeline */}
      <Card
        size="small"
        style={{
          background: "linear-gradient(135deg, #f0f7ff 0%, #f6faff 100%)",
          borderColor: "#bae0ff",
          boxShadow: "0 2px 6px rgba(24, 144, 255, 0.06)"
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Space size={8}>
              <ThunderboltOutlined style={{ color: "#1890ff", fontSize: 16 }} />
              <Text strong style={{ fontSize: 14 }}>
                虚拟用户全生命周期旅程流 (Virtual User Journey Pipeline)
              </Text>
            </Space>
            <Tag color={controlScenario && journey.business.enabled && businessScenario ? "success" : "processing"}>
              {controlScenario && journey.business.enabled && businessScenario ? "完整业务闭环" : "配置中"}
            </Tag>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr auto 1fr auto 1fr auto 1fr",
              alignItems: "center",
              gap: 8,
              padding: "8px 0"
            }}
          >
            {/* Step 1: Control */}
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #d9d9d9",
                borderRadius: 6,
                padding: "8px 12px",
                borderColor: journey.controlScenarioId ? "#91caff" : "#ffccc7",
                boxShadow: "0 1px 2px rgba(0,0,0,0.03)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <ApartmentOutlined style={{ color: "#1890ff" }} />
                <Text strong style={{ fontSize: 12 }}>1. 控制层接入</Text>
              </div>
              <div style={{ fontSize: 12 }}>
                {controlScenario ? (
                  <Tag color="blue" style={{ margin: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", verticalAlign: "bottom" }}>
                    {controlScenario.name}
                  </Tag>
                ) : (
                  <Text type="danger" style={{ fontSize: 11 }}>未选择控制层场景</Text>
                )}
              </div>
            </div>

            <ArrowRightOutlined style={{ color: "#8c8c8c", fontSize: 14 }} />

            {/* Step 2: Client */}
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #d9d9d9",
                borderRadius: 6,
                padding: "8px 12px",
                borderColor: journey.client.enabled ? "#b7eb8f" : "#d9d9d9",
                boxShadow: "0 1px 2px rgba(0,0,0,0.03)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <CloudServerOutlined style={{ color: journey.client.enabled ? "#52c41a" : "#8c8c8c" }} />
                <Text strong style={{ fontSize: 12 }}>2. 客户端隧道</Text>
              </div>
              <div style={{ fontSize: 12 }}>
                {journey.client.enabled ? (
                  <Tag color="green" style={{ margin: 0 }}>
                    等待 Ready ({journey.client.readyTimeoutSec}s)
                  </Tag>
                ) : (
                  <Tag style={{ margin: 0, color: "#8c8c8c" }}>跳过客户端</Tag>
                )}
              </div>
            </div>

            <ArrowRightOutlined style={{ color: "#8c8c8c", fontSize: 14 }} />

            {/* Step 3: Business */}
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #d9d9d9",
                borderRadius: 6,
                padding: "8px 12px",
                borderColor: journey.business.enabled ? "#ffd591" : "#d9d9d9",
                boxShadow: "0 1px 2px rgba(0,0,0,0.03)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <RocketOutlined style={{ color: journey.business.enabled ? "#fa8c16" : "#8c8c8c" }} />
                <Text strong style={{ fontSize: 12 }}>3. 业务压测执行</Text>
              </div>
              <div style={{ fontSize: 12 }}>
                {journey.business.enabled ? (
                  <Space size={4} wrap>
                    <Tag color="orange" style={{ margin: 0 }}>
                      {businessScenario?.name || "未选场景"}
                    </Tag>
                    <span style={{ fontSize: 11, color: "#595959" }}>({modeLabel})</span>
                  </Space>
                ) : (
                  <Tag style={{ margin: 0, color: "#8c8c8c" }}>关闭业务访问</Tag>
                )}
              </div>
            </div>

            <ArrowRightOutlined style={{ color: "#8c8c8c", fontSize: 14 }} />

            {/* Step 4: Maintenance & Teardown */}
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #d9d9d9",
                borderRadius: 6,
                padding: "8px 12px",
                borderColor: "#d9d9d9",
                boxShadow: "0 1px 2px rgba(0,0,0,0.03)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <SafetyCertificateOutlined style={{ color: "#722ed1" }} />
                <Text strong style={{ fontSize: 12 }}>4. 保活与清理</Text>
              </div>
              <div style={{ fontSize: 11, color: "#595959", display: "flex", gap: 4, flexWrap: "wrap" }}>
                {journey.onlineMaintenance.refreshTokenEnabled ? (
                  <Tag color="purple" style={{ margin: 0, padding: "0 4px" }}>Token刷新</Tag>
                ) : null}
                {journey.onlineMaintenance.appListEnabled ? (
                  <Tag color="cyan" style={{ margin: 0, padding: "0 4px" }}>应用列表</Tag>
                ) : null}
                {journey.logoutEnabled ? (
                  <Tag color="blue" style={{ margin: 0, padding: "0 4px" }}>退出注销</Tag>
                ) : null}
                {!journey.onlineMaintenance.refreshTokenEnabled &&
                !journey.onlineMaintenance.appListEnabled &&
                !journey.logoutEnabled ? (
                  <Text type="secondary" style={{ fontSize: 11 }}>无附加保活动作</Text>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Stage Cards Grid (2x2 or Stack of 4) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(460px, 1fr))", gap: 16 }}>
        {/* Phase 1: Control Scenario */}
        <Card
          size="small"
          bordered
          title={
            <Space size={8}>
              <Tag color="blue" style={{ margin: 0, fontWeight: 700 }}>阶段 1</Tag>
              <ApartmentOutlined style={{ color: "#1890ff" }} />
              <span>控制层接入 (登录鉴权与策略获取)</span>
            </Space>
          }
          style={{ height: "100%" }}
        >
          <Stack gap="sm">
            <Text type="secondary" style={{ fontSize: 12 }}>
              虚拟用户初始登录认证并获取网关接入策略与客户端连接凭证（Token / 虚拟IP / 路由表）。
            </Text>

            <Field label="控制层完整场景" hint="只引用控制层场景库中已编排的完整登录/策略流程" required>
              <Select
                style={{ width: "100%" }}
                allowClear
                disabled={legacyFlow}
                value={journey.controlScenarioId || undefined}
                options={controlScenarioOptions}
                placeholder="选择登录/策略场景..."
                onChange={(controlScenarioId) =>
                  onPatchJourney({ controlScenarioId: String(controlScenarioId || "") })
                }
              />
            </Field>

            <div
              style={{
                padding: "8px 10px",
                background: "#f0f5ff",
                border: "1px solid #d6e4ff",
                borderRadius: 4,
                fontSize: 12,
                color: "#1d39c4"
              }}
            >
              <InfoCircleOutlined style={{ marginRight: 6 }} />
              控制层执行完毕后，产出的 Token、预共享凭证、VIP 与策略将自动绑定并传递给后续阶段。
            </div>
          </Stack>
        </Card>

        {/* Phase 2: Client Lifecycle */}
        <Card
          size="small"
          bordered
          title={
            <Space size={8}>
              <Tag color="green" style={{ margin: 0, fontWeight: 700 }}>阶段 2</Tag>
              <CloudServerOutlined style={{ color: "#52c41a" }} />
              <span>客户端隧道生命周期 (创建与就绪)</span>
            </Space>
          }
          style={{ height: "100%" }}
        >
          <Stack gap="sm">
            <Text type="secondary" style={{ fontSize: 12 }}>
              创建独立的 WireGuard / QUIC 虚拟网络命名空间隧道，并等待网络连通与握手 Ready。
            </Text>

            <FieldGrid columns={2}>
              <Field label="客户端隧道创建">
                <Switch
                  disabled={legacyFlow}
                  checked={journey.client.enabled}
                  checkedChildren="创建并等待 Ready"
                  unCheckedChildren="跳过客户端创建"
                  onChange={(enabled) =>
                    onPatchJourney({ client: { ...journey.client, enabled } })
                  }
                />
              </Field>

              <Field label="Ready 等待超时上限" hint="在此时间内未完成握手则判定该用户初始化失败">
                <InputNumber
                  style={{ width: "100%" }}
                  disabled={legacyFlow || !journey.client.enabled}
                  min={1}
                  addonAfter="秒"
                  value={journey.client.readyTimeoutSec}
                  onChange={(readyTimeoutSec) =>
                    onPatchJourney({
                      client: { ...journey.client, readyTimeoutSec: Number(readyTimeoutSec || 1) }
                    })
                  }
                />
              </Field>
            </FieldGrid>

            <div
              style={{
                padding: "8px 10px",
                background: journey.client.enabled ? "#f6ffed" : "#fafafa",
                border: `1px solid ${journey.client.enabled ? "#b7eb8f" : "#d9d9d9"}`,
                borderRadius: 4,
                fontSize: 12,
                color: journey.client.enabled ? "#389e0d" : "#8c8c8c"
              }}
            >
              <CheckCircleOutlined style={{ marginRight: 6 }} />
              {journey.client.enabled
                ? "客户端进入 Ready 状态后，即可通过已分配的虚拟 IP 和内网路由直接发起真实业务流量。"
                : "当前关闭了客户端创建，测试流程将在控制层完成后直接执行后续操作（适用于纯控制层压测）。"}
            </div>
          </Stack>
        </Card>

        {/* Phase 3: Business Access */}
        <Card
          size="small"
          bordered
          title={
            <Space size={8}>
              <Tag color="orange" style={{ margin: 0, fontWeight: 700 }}>阶段 3</Tag>
              <RocketOutlined style={{ color: "#fa8c16" }} />
              <span>真实业务场景压测 (流量循环与加压)</span>
            </Space>
          }
          style={{ height: "100%" }}
        >
          <Stack gap="sm">
            <Text type="secondary" style={{ fontSize: 12 }}>
              在客户端隧道内执行业务场景库中的接口访问，测试目标业务系统的吞吐、延迟与可用性。
            </Text>

            <FieldGrid columns={2}>
              <Field label="业务访问总开关">
                <Switch
                  disabled={legacyFlow}
                  checked={journey.business.enabled}
                  checkedChildren="启用业务场景访问"
                  unCheckedChildren="关闭业务场景访问"
                  onChange={(enabled) =>
                    onPatchJourney({ business: { ...journey.business, enabled } })
                  }
                />
              </Field>

              <Field label="业务访问场景" hint="接口顺序、变量流与权重在业务场景库维护">
                <Select
                  style={{ width: "100%" }}
                  allowClear
                  disabled={legacyFlow || !journey.business.enabled}
                  value={journey.business.scenarioId || undefined}
                  options={businessScenarioOptions}
                  placeholder="选择业务访问场景..."
                  onChange={(scenarioId) =>
                    onPatchJourney({
                      business: {
                        ...journey.business,
                        scenarioId: String(scenarioId || ""),
                        enabled: Boolean(scenarioId)
                      }
                    })
                  }
                />
              </Field>
            </FieldGrid>

            {journey.business.enabled ? (
              <FieldGrid columns={2}>
                <Field label="业务执行方式">
                  <Select
                    style={{ width: "100%" }}
                    disabled={legacyFlow || !journey.business.enabled}
                    value={journey.business.mode}
                    options={[
                      { label: "单次执行 (once)", value: "once" },
                      { label: "持续执行 (continuous)", value: "continuous" },
                      { label: "按周期执行 (interval)", value: "interval" }
                    ]}
                    onChange={(mode) =>
                      onPatchJourney({
                        business: { ...journey.business, mode: mode as RealBusinessJourneyConfig["business"]["mode"] }
                      })
                    }
                  />
                </Field>

                <Field
                  label="业务执行间隔"
                  hint={journey.business.mode === "interval" ? "每轮业务场景执行完毕后的休眠间隔" : "仅在按周期执行时生效"}
                >
                  <InputNumber
                    style={{ width: "100%" }}
                    disabled={legacyFlow || !journey.business.enabled || journey.business.mode !== "interval"}
                    min={1}
                    addonAfter="秒"
                    value={journey.business.intervalSec}
                    onChange={(intervalSec) =>
                      onPatchJourney({
                        business: { ...journey.business, intervalSec: Number(intervalSec || 1) }
                      })
                    }
                  />
                </Field>
              </FieldGrid>
            ) : null}
          </Stack>
        </Card>

        {/* Phase 4: Maintenance and Teardown */}
        <Card
          size="small"
          bordered
          title={
            <Space size={8}>
              <Tag color="purple" style={{ margin: 0, fontWeight: 700 }}>阶段 4</Tag>
              <ThunderboltOutlined style={{ color: "#722ed1" }} />
              <span>会话保活与结束清理 (运维与资源回收)</span>
            </Space>
          }
          style={{ height: "100%" }}
        >
          <Stack gap="sm">
            <Text type="secondary" style={{ fontSize: 12 }}>
              在虚拟用户在线期间持续刷新保持会话不过期，并在压测结束时注销登录并回收客户端资源。
            </Text>

            <div style={{ background: "#fafafa", padding: "10px 12px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                <SyncOutlined style={{ color: "#1890ff" }} />
                <Text strong style={{ fontSize: 12 }}>长连接在线维护组</Text>
              </div>

              <FieldGrid columns={2}>
                <Field label="Token 刷新保活" hint="避免长周期压测中 Token 过期失效">
                  <Space.Compact style={{ width: "100%" }}>
                    <Switch
                      disabled={legacyFlow}
                      checked={journey.onlineMaintenance.refreshTokenEnabled}
                      checkedChildren="开启"
                      unCheckedChildren="关闭"
                      onChange={(refreshTokenEnabled) =>
                        onPatchJourney({
                          onlineMaintenance: {
                            ...journey.onlineMaintenance,
                            refreshTokenEnabled
                          }
                        })
                      }
                    />
                    <InputNumber
                      style={{ flex: 1 }}
                      disabled={legacyFlow || !journey.onlineMaintenance.refreshTokenEnabled}
                      min={1}
                      addonBefore="每隔"
                      addonAfter="秒刷新"
                      value={journey.onlineMaintenance.refreshTokenIntervalSec}
                      onChange={(refreshTokenIntervalSec) =>
                        onPatchJourney({
                          onlineMaintenance: {
                            ...journey.onlineMaintenance,
                            refreshTokenIntervalSec: Number(refreshTokenIntervalSec || 1)
                          }
                        })
                      }
                    />
                  </Space.Compact>
                </Field>

                <Field label="应用列表刷新保活" hint="保持控制通道长连接并获取动态策略变更">
                  <Space.Compact style={{ width: "100%" }}>
                    <Switch
                      disabled={legacyFlow}
                      checked={journey.onlineMaintenance.appListEnabled}
                      checkedChildren="开启"
                      unCheckedChildren="关闭"
                      onChange={(appListEnabled) =>
                        onPatchJourney({
                          onlineMaintenance: {
                            ...journey.onlineMaintenance,
                            appListEnabled
                          }
                        })
                      }
                    />
                    <InputNumber
                      style={{ flex: 1 }}
                      disabled={legacyFlow || !journey.onlineMaintenance.appListEnabled}
                      min={1}
                      addonBefore="每隔"
                      addonAfter="秒刷新"
                      value={journey.onlineMaintenance.appListIntervalSec}
                      onChange={(appListIntervalSec) =>
                        onPatchJourney({
                          onlineMaintenance: {
                            ...journey.onlineMaintenance,
                            appListIntervalSec: Number(appListIntervalSec || 1)
                          }
                        })
                      }
                    />
                  </Space.Compact>
                </Field>
              </FieldGrid>
            </div>

            <div style={{ background: "#fafafa", padding: "10px 12px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                <ClearOutlined style={{ color: "#fa541c" }} />
                <Text strong style={{ fontSize: 12 }}>压测结束处理组</Text>
              </div>

              <FieldGrid columns={2}>
                <Field label="注销登录 (Logout)">
                  <Switch
                    disabled={legacyFlow}
                    checked={journey.logoutEnabled}
                    checkedChildren="压测结束向服务端注销登录"
                    unCheckedChildren="不注销登录 (保留服务端会话)"
                    onChange={(logoutEnabled) => onPatchJourney({ logoutEnabled })}
                  />
                </Field>

                <Field label="客户端命名空间清理策略" hint="正常完成、失败、超时或停止时的清理机制">
                  <Select
                    style={{ width: "100%" }}
                    disabled={legacyFlow}
                    value={cleanupPolicy}
                    options={[
                      { label: "总是清理客户端 (推荐，回收网络接口)", value: "always" },
                      { label: "压测成功后清理 (失败时保留用于排查)", value: "on_success" },
                      { label: "手动清理客户端 (完全保留网络环境)", value: "manual" }
                    ]}
                    onChange={onPatchCleanupPolicy}
                  />
                </Field>
              </FieldGrid>
            </div>
          </Stack>
        </Card>
      </div>
    </Stack>
  );
}
