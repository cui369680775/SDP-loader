import { Alert, Button, Card, Checkbox, Input, InputNumber, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import type { AppModel } from "./types";
import type { Agent } from "./managerClient";
import { clampPercent, isTerminalJobStatus, type BusinessExecutionJob, type RunPhase, type WireGuardClientsExecutionJob } from "./runJob";
import { HelpTip, RunDomainLabel, SectionTitle } from "./AppShellPrimitives";

const { Text } = Typography;

type ClientWorkStep = "context" | "pool" | "business";

type WireGuardContextStats = {
  rows: number;
  uniquePrivateKeys: number;
  uniquePublicKeys: number;
  allowedIpCount: number;
  allowedIps: string[];
  firstAllowedIps: string[];
};

export type WireGuardClientHealthRow = {
  key: string;
  agent: string;
  index: number;
  namespace: string;
  interface: string;
  username?: string;
  address?: string;
  endpoint?: string;
  allowedIps?: string;
  observedRoutes?: string[];
  namespaceExists?: boolean;
  interfaceExists?: boolean;
  addressConfigured?: boolean;
  routesConfigured?: number;
  peerConfigured?: boolean;
  latestHandshakeAgeSec?: number;
  transferRxBytes?: number;
  transferTxBytes?: number;
  ready?: boolean;
  tokenKeepalive?: string;
  tokenKeepaliveAttempts?: number;
  tokenKeepaliveFailed?: number;
  warnings?: string[];
  error?: string;
};

type WireGuardObserveJob = {
  agentId: string;
  label: string;
  baseUrl: string;
  jobId: string;
  status: string;
  summary?: any;
};

type WireGuardClientAgentPlan = {
  key: string;
  agent: Agent;
  label: string;
  weight: number;
  clientCount: number;
  contextStart: number;
  contextEnd: number;
  contextRange: string;
};

type WireGuardClientViewProps = {
  model: AppModel;
  clientWorkStep: ClientWorkStep;
  setClientWorkStep: (value: ClientWorkStep) => void;
  patchModel: (next: AppModel) => void;
  clientExecutionCount: number;
  clientBusinessRunMode: "validation" | "load";
  clientBusinessProbeTimeoutSec: number;
  clientBusinessValidationRounds: number;
  clientBusinessParallelism: number;
  clientBusinessLoadDurationSec: number;
  clientBusinessTargetRps: number;
  clientTokenRefreshSec: number;
  orderedBusinessScenarios: AppModel["business"]["scenarios"];
  wireGuardBusinessScenarioIds: string[];
  wireGuardClientsJobs: WireGuardClientsExecutionJob[];
  wireGuardClientsPhase: RunPhase;
  wireGuardClientsRunning: boolean;
  wireGuardClientsLog: string[];
  wireGuardLoadCandidateAgents: Agent[];
  wireGuardSelectedAgentIds: string[];
  wireGuardSelectedAgents: Agent[];
  wireGuardSelectedWeightTotal: number;
  wireGuardAgentWeights: Record<string, number>;
  wireGuardClientAgentPlan: WireGuardClientAgentPlan[];
  wireGuardContextPath: string;
  setWireGuardContextPath: (value: string) => void;
  wireGuardContextStats: WireGuardContextStats | null;
  wireGuardContextTarget: number;
  setWireGuardContextTarget: (value: number) => void;
  wireGuardContextGenerating: boolean;
  wireGuardObserveJobs: WireGuardObserveJob[];
  wireGuardObserveRunning: boolean;
  wireGuardClientHealthRows: WireGuardClientHealthRow[];
  wireGuardClientReadyCount: number;
  wireGuardClientAgentCounts: string;
  wireGuardBusinessJobs: BusinessExecutionJob[];
  wireGuardBusinessTimingText: string;
  wireGuardBusinessPhase: string;
  wireGuardBusinessActive: boolean;
  wireGuardBusinessScenarios: AppModel["business"]["scenarios"];
  wireGuardBusinessOverviewData: { total?: number; rps?: number };
  businessRunning: boolean;
  businessPhase: RunPhase;
  businessLog: string[];
  startWireGuardClients: (override?: any) => Promise<any>;
  stopWireGuardClients: () => Promise<void>;
  cleanupWireGuardClients: (options?: unknown) => Promise<void>;
  startWireGuardObserve: () => Promise<void>;
  stopWireGuardObserve: () => Promise<void>;
  pollWireGuardObserveJobs: () => Promise<unknown>;
  startWireGuardClientsBusiness: () => Promise<boolean>;
  generateWireGuardContexts: () => Promise<any>;
  updateWireGuardSelectedAgentIds: (nextIds: string[]) => void;
  patchWireGuardAgentWeight: (agentId: string, weight: number) => void;
  confirmStartWithReadiness: (title: string, starter: () => Promise<void>) => Promise<void>;
  latestControlContextPath: () => string;
  wireGuardContextSourcePath: () => string;
  displayPath: (path: string) => string;
  onGoToControlExecution: () => void;
  onGoToPool: () => void;
  onGoToBusiness: () => void;
  onGoToTunnel: () => void;
  onOpenSharedBusinessScenarios: () => void;
};

function fixedNumber(value: unknown, digits = 2): string {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
}

function agentHostName(agent: Agent): string {
  if (agent.host) return agent.host;
  try {
    return new URL(agent.base_url || "").hostname;
  } catch {
    return String(agent.id || "").split(":")[0] || "";
  }
}

function agentDisplayName(agent: Agent): string {
  return agent.display_name?.trim() || agentHostName(agent) || agent.name || agent.label || agent.id || "-";
}

export function WireGuardClientView({
  model,
  clientWorkStep,
  setClientWorkStep,
  patchModel,
  clientExecutionCount,
  clientBusinessRunMode,
  clientBusinessProbeTimeoutSec,
  clientBusinessValidationRounds,
  clientBusinessParallelism,
  clientBusinessLoadDurationSec,
  clientBusinessTargetRps,
  clientTokenRefreshSec,
  orderedBusinessScenarios,
  wireGuardBusinessScenarioIds,
  wireGuardClientsJobs,
  wireGuardClientsPhase,
  wireGuardClientsRunning,
  wireGuardClientsLog,
  wireGuardLoadCandidateAgents,
  wireGuardSelectedAgentIds,
  wireGuardSelectedAgents,
  wireGuardSelectedWeightTotal,
  wireGuardAgentWeights,
  wireGuardClientAgentPlan,
  wireGuardContextPath,
  setWireGuardContextPath,
  wireGuardContextStats,
  wireGuardContextTarget,
  setWireGuardContextTarget,
  wireGuardContextGenerating,
  wireGuardObserveJobs,
  wireGuardObserveRunning,
  wireGuardClientHealthRows,
  wireGuardClientReadyCount,
  wireGuardClientAgentCounts,
  wireGuardBusinessJobs,
  wireGuardBusinessTimingText,
  wireGuardBusinessPhase,
  wireGuardBusinessActive,
  wireGuardBusinessScenarios,
  wireGuardBusinessOverviewData,
  businessRunning,
  businessPhase,
  businessLog,
  startWireGuardClients,
  stopWireGuardClients,
  cleanupWireGuardClients,
  startWireGuardObserve,
  stopWireGuardObserve,
  pollWireGuardObserveJobs,
  startWireGuardClientsBusiness,
  generateWireGuardContexts,
  updateWireGuardSelectedAgentIds,
  patchWireGuardAgentWeight,
  confirmStartWithReadiness,
  latestControlContextPath,
  wireGuardContextSourcePath,
  displayPath,
  onGoToControlExecution,
  onGoToPool,
  onGoToBusiness,
  onGoToTunnel,
  onOpenSharedBusinessScenarios
}: WireGuardClientViewProps) {
  const lastContextError = [...businessLog].reverse().find((line) => line.startsWith("客户端专项上下文生成失败:"));

  return (
    <Card
      size="small"
      title={
        <SectionTitle
          title="客户端专项创建与验证"
          help="会在选中的 Linux Agent 上真实创建 namespace 客户端池。请先用控制层按 per_user 或 per_worker 公钥策略生成 user_contexts.jsonl；执行器会读取 vip4、allowIps、l4gwVip、MTU、客户端私钥和服务端公钥来创建 wg interface 与路由。"
        />
      }
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Tabs
          activeKey={clientWorkStep}
          onChange={(key) => setClientWorkStep(key as ClientWorkStep)}
          items={[
            { key: "context", label: <RunDomainLabel title="上下文" desc="user_contexts/allowIps" /> },
            { key: "pool", label: <RunDomainLabel title="客户端池" desc="数量/Agent/清理" /> },
            { key: "business", label: <RunDomainLabel title="池内业务" desc="场景/客户端数" /> }
          ]}
        />
        {clientWorkStep === "business" ? <>
          <Card size="small" title="池内客户端执行配置">
            <Space direction="vertical" style={{ width: "100%" }} size={10}>
              <Space wrap>
                <InputNumber addonBefore="活跃客户端数" value={clientExecutionCount} min={1} max={model.wireguardClientSim.clientCount} style={{ width: 190 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, executionClientCount: Number(value) || 1 } })} />
                <Select
                  value={clientBusinessRunMode}
                  style={{ width: 190 }}
                  options={[{ value: "validation", label: "探测模式" }, { value: "load", label: "压测模式" }]}
                  onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessRunMode: value as "validation" | "load" } })}
                />
                {clientBusinessRunMode === "validation" ? <>
                  <Input
                    addonBefore="正向放行 URL"
                    placeholder="https://应用地址/health"
                    value={model.wireguardClientSim.probeAllowedUrl || model.wireguardClientSim.businessProbeUrl || ""}
                    style={{ width: 390 }}
                    onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeAllowedUrl: event.target.value, businessProbeUrl: event.target.value } })}
                  />
                  <Input
                    addonBefore="反向阻断 URL"
                    placeholder="https://未授权地址/health"
                    value={model.wireguardClientSim.probeBlockedUrl || ""}
                    style={{ width: 390 }}
                    onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeBlockedUrl: event.target.value } })}
                  />
                  <InputNumber addonBefore="探测超时" addonAfter="秒" value={clientBusinessProbeTimeoutSec} min={1} style={{ width: 170 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, probeTimeoutSec: Math.max(1, Number(value) || 1) } })} />
                  <InputNumber addonBefore="验证轮次" value={clientBusinessValidationRounds} min={1} style={{ width: 160 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessValidationRounds: Math.max(1, Math.floor(Number(value) || 1)) } })} />
                  <InputNumber addonBefore="客户端并行数" value={clientBusinessParallelism} min={1} style={{ width: 180 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessClientParallelism: Math.max(1, Math.floor(Number(value) || 1)) } })} />
                </> : <>
                  <InputNumber addonBefore="压测时长" addonAfter="秒" value={clientBusinessLoadDurationSec} min={1} style={{ width: 170 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, loadDurationSec: Math.max(1, Number(value) || 1), businessDurationSec: Math.max(1, Number(value) || 1) } })} />
                  <InputNumber addonBefore="目标RPS" value={clientBusinessTargetRps} min={0} step={0.1} style={{ width: 160 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, loadTargetRps: Math.max(0, Number(value) || 0) } })} />
                </>}
                <InputNumber addonBefore="refresh(秒)" value={clientTokenRefreshSec} min={0} style={{ width: 160 }} onChange={(value) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, tokenRefreshSec: Math.max(0, Number(value) || 0) } })} />
              </Space>
              {clientBusinessRunMode === "load" ? (
                <Checkbox.Group value={wireGuardBusinessScenarioIds} options={orderedBusinessScenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} onChange={(ids) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, businessScenarioIds: ids as string[] } })} />
              ) : <Text type="secondary">探测模式使用上方 URL，不依赖共享业务场景。</Text>}
            </Space>
          </Card>
          <Alert
            type={clientExecutionCount <= model.wireguardClientSim.clientCount ? "info" : "warning"}
            showIcon
            message={`池内活跃客户端 ${clientExecutionCount}；Ready 客户端池容量 ${model.wireguardClientSim.clientCount}`}
            description={clientBusinessRunMode === "load" ? "压测模式下每个活跃客户端都会在自己的 namespace 内持续访问到设定时长；目标 RPS 为 0 时按客户端并发全速运行。" : "探测模式下每个活跃客户端按设定轮次执行已选业务场景；探测超时只控制单次请求等待时间。"}
          />
        </> : null}
        <Space wrap style={{ display: clientWorkStep === "pool" ? undefined : "none" }}>
          <InputNumber addonBefore="客户端数" value={model.wireguardClientSim.clientCount} style={{ width: 180 }} min={1} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientCount: Number(v) || 1 } })} />
          <Input addonBefore="Namespace前缀" value={model.wireguardClientSim.namespacePrefix} style={{ width: 260 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, namespacePrefix: e.target.value } })} />
          <Input addonBefore="WG接口前缀" value={model.wireguardClientSim.wireguardInterfacePrefix} style={{ width: 240 }} onChange={(e) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, wireguardInterfacePrefix: e.target.value } })} />
        </Space>
        <Space wrap style={{ display: clientWorkStep === "pool" ? undefined : "none", marginTop: 8 }}>
          <Checkbox checked={Boolean(model.wireguardClientSim.capacityEnabled)} onChange={(event) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityEnabled: event.target.checked } })}>阶梯创建容量</Checkbox>
          {model.wireguardClientSim.capacityEnabled ? <>
            <InputNumber addonBefore="首阶客户端" min={1} max={model.wireguardClientSim.clientCount} value={model.wireguardClientSim.capacityInitialClients} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityInitialClients: Number(v) || 1 } })} />
            <InputNumber addonBefore="每阶增加" min={1} value={model.wireguardClientSim.capacityStepClients} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityStepClients: Number(v) || 1 } })} />
            <InputNumber addonBefore="观察秒" min={0} value={model.wireguardClientSim.capacityHoldSec} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityHoldSec: Number(v) || 0 } })} />
            <InputNumber addonBefore="最低Ready%" min={1} max={100} value={model.wireguardClientSim.capacityMinReadyRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMinReadyRate: Number(v) || 95 } })} />
            <InputNumber addonBefore="最大失败%" min={0} max={100} value={model.wireguardClientSim.capacityMaxFailureRate} onChange={(v) => patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, capacityMaxFailureRate: Number(v) || 0 } })} />
          </> : null}
        </Space>
        <Card
          size="small"
          title="客户端在线观测"
          style={{ display: clientWorkStep === "business" ? undefined : "none" }}
        >
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Space wrap>
              <Button type="primary" onClick={startWireGuardObserve} loading={wireGuardObserveRunning} disabled={!wireGuardClientsJobs.some((job) => job.status === "done")}>整池完成后继续观测</Button>
              <Button onClick={stopWireGuardObserve} disabled={!wireGuardObserveJobs.some((job) => !isTerminalJobStatus(job.status))}>停止观测</Button>
              <Button onClick={pollWireGuardObserveJobs} disabled={!wireGuardObserveJobs.length}>刷新结果</Button>
            </Space>
            {!wireGuardObserveJobs.length && wireGuardClientsJobs.length ? (
              <Alert type="info" showIcon message={`创建中 Ready ${wireGuardClientReadyCount}。已就绪客户端会立即开始 refreshToken，不必等全部创建完成。`} />
            ) : null}
            {wireGuardObserveJobs.length ? <Table
              size="small"
              pagination={false}
              rowKey="jobId"
              dataSource={wireGuardObserveJobs}
              columns={[
                { title: "Agent", dataIndex: "label" },
                { title: "状态", dataIndex: "status" },
                { title: "隧道 Ready", render: (_, row: WireGuardObserveJob) => `${Number(row.summary?.ready || 0)}/${Number(row.summary?.clients || 0)}` },
                { title: "Refresh", render: (_, row: WireGuardObserveJob) => `${Number(row.summary?.token_keepalive?.succeeded || 0)}/${Number(row.summary?.token_keepalive?.attempts || 0)}` },
                { title: "失败样本", render: (_, row: WireGuardObserveJob) => Number(row.summary?.failure_samples?.length || 0) }
              ]}
            /> : null}
          </Space>
        </Card>
        <Card
          size="small"
          title={<SectionTitle title="Agent 任务分配" help="客户端专项会按这里的权重把客户端数量和 user_contexts.jsonl 行分片分配给不同 Agent，避免多 Agent 重复使用同一批用户身份。" />}
          style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
        >
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={wireGuardLoadCandidateAgents}
            locale={{ emptyText: "暂无 Agent，请先在压测环境注册或刷新 Agent。" }}
            columns={[
              {
                title: "选择",
                width: 80,
                render: (_: unknown, agent: Agent) => <Checkbox checked={wireGuardSelectedAgentIds.includes(agent.id)} onChange={(event) => updateWireGuardSelectedAgentIds(event.target.checked ? [...wireGuardSelectedAgentIds, agent.id] : wireGuardSelectedAgentIds.filter((id) => id !== agent.id))} />
              },
              { title: "Agent", width: 180, render: (_: unknown, agent: Agent) => agentDisplayName(agent) },
              { title: "在线", width: 90, render: (_: unknown, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
              {
                title: "权重",
                width: 150,
                render: (_: unknown, agent: Agent) => (
                  <InputNumber
                    min={0}
                    max={100}
                    addonAfter="%"
                    disabled={!wireGuardSelectedAgentIds.includes(agent.id)}
                    value={clampPercent(wireGuardAgentWeights[agent.id] || 0)}
                    onChange={(v) => patchWireGuardAgentWeight(agent.id, Number(v) || 0)}
                  />
                )
              },
              { title: "Namespace", width: 120, render: (_: unknown, agent: Agent) => agent.namespace_mode ? <Tag color="green">可创建</Tag> : <Tag color="orange">未就绪</Tag> }
            ]}
          />
          <Text type={wireGuardSelectedAgents.length === 1 || wireGuardSelectedWeightTotal === 100 ? "secondary" : "danger"}>
            已选 Agent: {wireGuardSelectedAgents.length}；分配比例: {wireGuardSelectedWeightTotal}%{wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal < 100 ? `，剩余 ${100 - wireGuardSelectedWeightTotal}%` : wireGuardSelectedAgents.length > 1 && wireGuardSelectedWeightTotal > 100 ? `，超出 ${wireGuardSelectedWeightTotal - 100}%` : ""}
          </Text>
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={wireGuardClientAgentPlan}
            style={{ marginTop: 8 }}
            locale={{ emptyText: "选择在线 Agent 后显示客户端与上下文分片。" }}
            columns={[
              { title: "分配 Agent", dataIndex: "label", width: 180 },
              { title: "客户端", dataIndex: "clientCount", width: 120 },
              { title: "上下文行", dataIndex: "contextRange", width: 140 },
              { title: "权重", dataIndex: "weight", width: 100, render: (value: number) => `${value}%` }
            ]}
          />
        </Card>
        <Space wrap style={{ display: clientWorkStep === "context" ? undefined : "none" }}>
          <Input
            addonBefore="上下文路径"
            placeholder="默认使用最近控制层输出 user_contexts.jsonl"
            value={wireGuardContextPath}
            style={{ width: 560 }}
            onChange={(e) => setWireGuardContextPath(e.target.value)}
          />
          <Button onClick={() => setWireGuardContextPath(latestControlContextPath())}>使用最近控制层上下文</Button>
          <HelpTip title={model.business.contextContent ? "当前会优先上传已缓存的控制层上下文内容。" : `实际使用: ${displayPath(wireGuardContextSourcePath()) || "未找到上下文"}；远程 Linux Agent 需要先执行控制层专项测试来缓存内容。`} />
        </Space>
        <Card
          size="small"
          title={<SectionTitle title="当前 WireGuard 上下文" help="应用授权变更后，需要重新执行控制层登录/策略链路刷新 getUserAccessPolicy 返回值；客户端池会使用最新缓存的 user_contexts.jsonl 创建。" />}
          style={{ display: clientWorkStep === "context" ? undefined : "none" }}
        >
          <Space direction="vertical" style={{ width: "100%" }} size={6}>
            <Text>来源: {model.business.contextContent ? (model.business.contextPath || "GUI 已缓存/上传内容") : displayPath(wireGuardContextSourcePath())}</Text>
            {wireGuardContextStats ? (
              <>
                <Space wrap>
                  <Tag color="blue">{wireGuardContextStats.rows} 行上下文</Tag>
                  <Tag color="green">私钥 {wireGuardContextStats.uniquePrivateKeys}</Tag>
                  <Tag color="green">公钥 {wireGuardContextStats.uniquePublicKeys}</Tag>
                  <Tag color="purple">allowIps {wireGuardContextStats.allowedIpCount}</Tag>
                </Space>
                <Text type="secondary">allowIps样例: {wireGuardContextStats.allowedIps.slice(0, 20).join(", ") || "-"}</Text>
              </>
            ) : (
              <Text type="secondary">当前未缓存上下文内容。可在下方按 CSV 独立生成，不需要先运行控制层专项压测。</Text>
            )}
            {!wireGuardContextStats && lastContextError ? (
              <Alert
                type="warning"
                showIcon
                message="最近一次上下文生成未形成有效上下文"
                description={lastContextError.replace("客户端专项上下文生成失败: ", "")}
              />
            ) : null}
            <Space wrap>
              <InputNumber
                addonBefore="生成上下文数"
                min={1}
                value={wireGuardContextTarget}
                style={{ width: 210 }}
                onChange={(value) => setWireGuardContextTarget(Math.max(1, Number(value) || 1))}
              />
              <Button type="primary" loading={wireGuardContextGenerating} onClick={generateWireGuardContexts}>
                按 CSV 生成上下文
              </Button>
              <Button type="primary" onClick={onGoToPool}>下一步：配置客户端池</Button>
              <Button onClick={onGoToControlExecution}>去控制层刷新上下文</Button>
            </Space>
          </Space>
        </Card>
        <Card
          size="small"
          title={<SectionTitle title="Agent namespace 能力" help="如果 Namespace 显示未就绪，请在目标 Linux Agent 上重新执行 Agent 安装/更新命令。安装脚本会自动尝试补齐 iproute2/iproute 与 wireguard-tools；企业内网源不可用时，请按 Agent 手册中的命令手工安装。" />}
          style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
        >
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={wireGuardLoadCandidateAgents}
            locale={{ emptyText: "暂无 Agent，请先在压测环境中注册或刷新 Agent。" }}
            columns={[
              { title: "Agent", width: 180, render: (_: unknown, agent: Agent) => agentDisplayName(agent) },
              { title: "地址", dataIndex: "base_url" },
              { title: "状态", width: 90, render: (_: unknown, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
              { title: "Namespace", width: 120, render: (_: unknown, agent: Agent) => agent.namespace_mode ? <Tag color="green">可验证</Tag> : <Tag color="orange">未就绪</Tag> },
              { title: "ip 工具", width: 180, render: (_: unknown, agent: Agent) => agent.ip_cmd_path ? <Text>{agent.ip_cmd_path}</Text> : <Text type="danger">{agent.ip_cmd_error || "未发现 ip"}</Text> },
              { title: "wg 工具", width: 180, render: (_: unknown, agent: Agent) => agent.wg_cmd_path ? <Text>{agent.wg_cmd_path}</Text> : <Text type="danger">{agent.wg_cmd_error || "未发现 wg"}</Text> },
              { title: "wg-loader", width: 120, render: (_: unknown, agent: Agent) => agent.wg_loader ? <Tag color="green">可用</Tag> : <Tag color="orange">未安装</Tag> }
            ]}
            scroll={{ x: 980 }}
          />
        </Card>
        <Card
          size="small"
          title={<SectionTitle title="操作" help="推荐路径：先在 Agent 管理中确认 Linux Agent 多WG验证可用；再在控制层专项测试中用 per_user 或 per_worker 公钥策略生成 user_contexts.jsonl；然后创建客户端池并在池内执行业务场景。" />}
          style={{ display: clientWorkStep === "pool" ? undefined : "none" }}
        >
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Space wrap>
              <Button type="primary" onClick={() => confirmStartWithReadiness("客户端池创建", startWireGuardClients)} loading={wireGuardClientsPhase === "starting"} disabled={wireGuardClientsRunning}>创建客户端池</Button>
              <Button onClick={() => setClientWorkStep("business")} disabled={!wireGuardClientsJobs.some((job) => job.status === "done")}>下一步：池内业务执行</Button>
              <Button danger onClick={stopWireGuardClients} loading={wireGuardClientsPhase === "stopping"} disabled={!wireGuardClientsRunning}>停止创建</Button>
              <Button onClick={cleanupWireGuardClients} disabled={!wireGuardClientsJobs.length}>清理客户端池</Button>
              <Button onClick={onGoToBusiness}>打开业务层专项配置</Button>
              <Tooltip title="当前隧道专项仍是普通 Agent iperf3 测试，不会自动进入 WireGuard namespace。池内隧道压测需要后端新增 namespace iperf3 执行能力。">
                <Button onClick={onGoToTunnel}>打开隧道专项配置</Button>
              </Tooltip>
            </Space>
            <Alert
              type={wireGuardClientsPhase === "failed" ? "error" : wireGuardClientsRunning ? "warning" : wireGuardClientsPhase === "done" ? "success" : "info"}
              showIcon
              message={
                <Space wrap>
                  <Text strong>状态: {wireGuardClientsPhase}</Text>
                  <Text>任务: {wireGuardClientsJobs.map((job) => `${job.label}:${job.jobId}`).join(" | ") || "-"}</Text>
                  <Text>清理策略: 手动清理</Text>
                </Space>
              }
            />
            <Table
              rowKey="jobId"
              size="small"
              pagination={false}
              dataSource={wireGuardClientsJobs}
              locale={{ emptyText: "暂无客户端池任务" }}
              columns={[
                { title: "Agent", dataIndex: "label", width: 180 },
                { title: "任务ID", dataIndex: "jobId", width: 260 },
                { title: "状态", dataIndex: "status", width: 110, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                { title: "客户端", dataIndex: "plannedClients", width: 90, render: (value: number) => value || "-" },
                { title: "创建进度", width: 130, render: (_: unknown, job: WireGuardClientsExecutionJob) => `${Number(job.summary?.created_clients || 0)}/${Number(job.summary?.planned_clients || job.plannedClients || 0)}` },
                { title: "Ready", width: 110, render: (_: unknown, job: WireGuardClientsExecutionJob) => {
                  const planned = Number(job.summary?.planned_clients || job.plannedClients || 0);
                  const fromRows = wireGuardClientHealthRows.filter((row) => row.agent === job.label && row.ready).length;
                  return `${Math.max(Number(job.summary?.ready_clients || 0), fromRows)}/${planned}`;
                } },
                { title: "Refresh", width: 120, render: (_: unknown, job: WireGuardClientsExecutionJob) => `${Number(job.summary?.token_keepalive?.succeeded || 0)}/${Number(job.summary?.token_keepalive?.attempts || 0)}` },
                { title: "上下文行", width: 120, render: (_: unknown, job: WireGuardClientsExecutionJob) => job.contextStart ? `${job.contextStart}-${job.contextEnd}` : "-" },
                { title: "输出目录", dataIndex: "outputDir" },
                { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
              ]}
            />
            <Card
              size="small"
              title="客户端列表"
              extra={<Text type="secondary">总数 {wireGuardClientHealthRows.length} · {wireGuardClientAgentCounts || "按 Agent 汇总中"} · Ready {wireGuardClientReadyCount}/{wireGuardClientHealthRows.length || 0}</Text>}
            >
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <Alert
                  type={wireGuardClientHealthRows.length && wireGuardClientReadyCount === wireGuardClientHealthRows.length ? "success" : "info"}
                  showIcon
                  message="Ready 表示 namespace、wg interface、隧道地址、路由和客户端侧 peer 均已配置；握手时间、RX/TX 用于判断隧道是否真实存活。当前没有服务端网关 peer 反查接口时，不会把服务端 peer 存活伪装成已验证。"
                />
                <Table<WireGuardClientHealthRow>
                  rowKey="key"
                  size="small"
                  pagination={{ pageSize: 8, showSizeChanger: true }}
                  dataSource={wireGuardClientHealthRows}
                  locale={{ emptyText: "创建客户端池后显示每个 WireGuard namespace 的客户端状态。" }}
                  columns={[
                    { title: "状态", dataIndex: "ready", width: 90, render: (value: boolean) => value ? <Tag color="green">Ready</Tag> : <Tag color="orange">检查中</Tag> },
                    { title: "Token 续存", width: 180, render: (_: unknown, row: WireGuardClientHealthRow) => <Tag color={Number(row.tokenKeepaliveFailed || 0) > 0 ? "red" : Number(row.tokenKeepaliveAttempts || 0) > 0 ? "green" : "default"}>{row.tokenKeepalive || "未启动"}</Tag> },
                    { title: "序号", dataIndex: "index", width: 70 },
                    { title: "用户", dataIndex: "username", width: 120, render: (value?: string) => value || "-" },
                    { title: "Namespace", dataIndex: "namespace", width: 170 },
                    { title: "接口", dataIndex: "interface", width: 110 },
                    { title: "隧道IP", dataIndex: "address", width: 150 },
                    {
                      title: "基础项",
                      width: 240,
                      render: (_: unknown, row: WireGuardClientHealthRow) => (
                        <Space wrap size={4}>
                          <Tag color={row.namespaceExists ? "green" : "red"}>ns</Tag>
                          <Tag color={row.interfaceExists ? "green" : "red"}>iface</Tag>
                          <Tag color={row.addressConfigured ? "green" : "red"}>ip</Tag>
                          <Tag color={(row.routesConfigured || 0) > 0 ? "green" : "red"}>route {row.routesConfigured || 0}</Tag>
                          <Tag color={row.peerConfigured ? "green" : "red"}>peer</Tag>
                        </Space>
                      )
                    },
                    { title: "Endpoint", dataIndex: "endpoint", width: 180, render: (value?: string) => value || "-" },
                    { title: "allowIps", dataIndex: "allowedIps", width: 260, ellipsis: true, render: (value?: string) => value || "-" },
                    { title: "实际路由", dataIndex: "observedRoutes", width: 320, ellipsis: true, render: (value?: string[]) => (value || []).map((route) => route.split(/\s+/)[0]).join(", ") || "-" },
                    { title: "握手", dataIndex: "latestHandshakeAgeSec", width: 120, render: (value?: number) => value === undefined ? "未握手" : `${Math.max(0, Math.round(Number(value)))}s前` },
                    { title: "RX/TX(MB)", width: 130, render: (_: unknown, row: WireGuardClientHealthRow) => `${fixedNumber(Number(row.transferRxBytes || 0) / 1024 / 1024, 2)}/${fixedNumber(Number(row.transferTxBytes || 0) / 1024 / 1024, 2)}` },
                    {
                      title: "告警",
                      dataIndex: "warnings",
                      render: (value?: string[], row?: WireGuardClientHealthRow) => row?.error
                        ? <Text type="danger">{row.error}</Text>
                        : (value || []).length
                          ? <Text type="secondary">{(value || []).join("；")}</Text>
                          : "-"
                    }
                  ]}
                  scroll={{ x: 2080 }}
                />
              </Space>
            </Card>
            {wireGuardClientsJobs.some((job) => Array.isArray(job.summary?.capacity_steps) && job.summary.capacity_steps.length) ? <Table
              size="small"
              title={() => "客户端阶梯容量结果"}
              pagination={false}
              rowKey={(row: any, index) => `${row.agent}-${index}`}
              dataSource={wireGuardClientsJobs.flatMap((job) => (Array.isArray(job.summary?.capacity_steps) ? job.summary.capacity_steps : []).map((step: any) => ({ ...step, agent: job.label })))}
              columns={[
                { title: "Agent", dataIndex: "agent" },
                { title: "计划", dataIndex: "planned_clients" },
                { title: "创建", dataIndex: "created_clients" },
                { title: "Ready", dataIndex: "ready_clients" },
                { title: "Ready率", render: (_: unknown, row: any) => `${(Number(row.ready_rate || 0) * 100).toFixed(1)}%` },
                { title: "失败率", render: (_: unknown, row: any) => `${(Number(row.failure_rate || 0) * 100).toFixed(1)}%` },
                { title: "FD", render: (_: unknown, row: any) => row.agent_resources?.open_fds ?? "-" },
                { title: "RSS", render: (_: unknown, row: any) => row.agent_resources?.VmRSS ?? "-" }
              ]}
            /> : null}
            <Input.TextArea rows={8} value={wireGuardClientsLog.join("\n")} readOnly />
          </Space>
        </Card>
        <Card
          size="small"
          title="客户端池内业务执行"
          extra={<Text type="secondary">{wireGuardBusinessJobs.length ? wireGuardBusinessTimingText : "未启动"}</Text>}
          style={{ display: clientWorkStep === "business" ? undefined : "none" }}
        >
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Space wrap>
              <Button
                type="primary"
                onClick={() => confirmStartWithReadiness("客户端池业务场景", async () => { await startWireGuardClientsBusiness(); })}
                loading={businessRunning && businessPhase === "starting"}
                disabled={!wireGuardClientsJobs.some((job) => job.status === "done") || businessRunning}
              >
                在客户端池内执行业务场景
              </Button>
              <Button onClick={onOpenSharedBusinessScenarios}>管理共享业务场景</Button>
            </Space>
            <Alert
              type={wireGuardBusinessPhase === "failed" ? "error" : wireGuardBusinessActive ? "warning" : wireGuardBusinessJobs.length ? "success" : "info"}
              showIcon
              message={
                <Space wrap>
                  <Text strong>状态: {wireGuardBusinessPhase}</Text>
                  <Text>活跃客户端: {clientExecutionCount}</Text>
                  <Text>业务场景: {wireGuardBusinessScenarios.map((item) => item.name).join(" -> ") || "未选择"}</Text>
                  <Text>计时: {wireGuardBusinessJobs.length ? wireGuardBusinessTimingText : "未启动"}</Text>
                  <Text>结果请求数: {wireGuardBusinessOverviewData.total || 0}</Text>
                  <Text>RPS: {fixedNumber(wireGuardBusinessOverviewData.rps)}</Text>
                  <Text type="secondary">完成后自动跳转结果展示</Text>
                  <HelpTip title="如果执行结束但请求数为 0，请先展开业务日志和业务失败样本；常见原因是业务层专项未启用、未选择业务场景、业务接口地址不可达，或 namespace 内 DNS/路由不通。" />
                </Space>
              }
            />
            <Table
              rowKey="jobId"
              size="small"
              pagination={false}
              dataSource={wireGuardBusinessJobs}
              locale={{ emptyText: "点击“在客户端池内执行业务场景”后显示任务状态。" }}
              columns={[
                { title: "任务", dataIndex: "label", width: 180 },
                { title: "任务ID", dataIndex: "jobId", width: 260 },
                { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                { title: "策略", dataIndex: "strategy", width: 150, render: (value: string) => value === "wireguard_namespace" ? "namespace内业务" : "普通业务" },
                { title: "场景", dataIndex: "scenarioNames", width: 240, render: (value?: string[]) => (value || []).join(" -> ") || "-" },
                { title: "并发/客户端", dataIndex: "concurrency", width: 120 },
                { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
              ]}
              scroll={{ x: 900 }}
            />
            <Input.TextArea rows={6} value={businessLog.join("\n")} readOnly />
          </Space>
        </Card>
      </Space>
    </Card>
  );
}
