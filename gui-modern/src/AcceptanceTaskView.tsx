import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Alert, Button, Checkbox, Collapse, Dropdown, Input, InputNumber, message, Popconfirm, Progress, Radio, Select, Segmented, Space, Steps, Table, Tag, Tooltip, Typography } from "antd";
import {
  BarChartOutlined,
  DownloadOutlined,
  CheckCircleOutlined,
  ClearOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  CodeOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  FieldTimeOutlined,
  InfoCircleOutlined,
  LineChartOutlined,
  LinkOutlined,
  LockOutlined,
  MonitorOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  StopOutlined,
  SyncOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined
} from "@ant-design/icons";
import type { Agent } from "./managerClient";
import type { ScenarioModel, TunnelTestConfig } from "./types";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { SPECIFICATION_PROFILES, specificationProfile, getSpecificationProfileLabel, type SpecificationProfileId } from "./specification";
import { updateRunHistory } from "./runHistory";
import { upsertManagerHistory } from "./managerClient";
import { acceptanceServicePorts, agentResourceGate, assertAcceptanceServicePorts, capacityBannerVerdict, evaluateCapacityAcceptance, evaluateTunnelAcceptance, hasUdpReceiverProof, isReusableWireGuardPool, isStaleWireGuardPool, nextCapacityPeakProbe, nextTunnelPeakProbe, readyWireGuardNamespace, resolvePeakProbeBounds, runningTunnelServerJobIds, tunnelServerStatusMatchesPort, udpOfferMbps, wireGuardNamespaceFromStatus, type CapacityAcceptanceMetric } from "./acceptanceTask";
import { allocateTunnelServerPorts, isWireGuardContextUsable, planWireGuardPoolAllocation, resolvePoolTargetClients, resolvePoolTopUpPlan, resolveWireGuardPoolStartMode, summarizeWireGuardContextContent, wireGuardPoolUsableClients, type WireGuardPoolStartMode } from "./appShellDataHelpers";
import { PersistentHoverChart } from "./ui/PersistentHoverChart";
import { resolveManagerBase } from "./webMode";
import { checkIperfServerRbac, checkTargetRbac } from "./rbacCheck";
import { RbacBlockModal } from "./RbacBlockModal";
import { reconstructConnectionTimeline, concurrentConnectionsTrendOption, connectionRateAndQualityOption, newConnectionsRateTrendOption, onlineUsersTrendOption, type OnlineUsersPoint } from "./connectionMonitoring";
import { tunnelThroughputChartOption, tunnelLossChartOption } from "./appShellChartOptions";
import { diagnoseTunnelConnectivity, type TunnelDiagnosticResult } from "./tunnelDiagnostics";
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";
import { TunnelDiagnosticModal } from "./TunnelDiagnosticModal";
import { Field, FieldGrid, MetricGrid, MetricStrip, MetricTile, Section, Stack, StepNav, type StepState } from "./ui/Layout";
import { effectiveControlScenarioSteps } from "./scenarioBuilder";
import { jobsTimingTile, formatDurationSec, tunnelTcpReliabilityChartOption } from "./AppShellJmxV5Shared";
import { isTerminalJobStatus, summarizeJobTiming, type TunnelExecutionJob } from "./runJob";
import { downloadText } from "./download";
import {
  acceptanceMetricLabel,
  buildAcceptanceCsvReport,
  buildAcceptanceHtmlReport,
  buildAcceptanceJsonReport,
  buildAcceptanceMarkdownReport,
  getAcceptanceVerdicts,
  isTerminalAcceptanceState,
  recordAcceptanceVerdict,
  subscribeAcceptanceVerdicts,
  type AcceptanceMetricKey,
  type AcceptanceProbeRow,
  type AcceptanceSeriesPoint,
  type AcceptanceVerdictRecord,
  type AcceptanceVerdictState,
  attachAcceptanceResources,
  attachAcceptanceResourcesToRecords,
  evaluateAcceptanceResources
} from "./acceptanceReport";
import { shouldOverrideContextAccount } from "./appShellDataHelpers";

type AcceptanceMode = "guarantee" | "peak";
type AcceptanceMetric = "tunnel" | CapacityAcceptanceMetric;
type CapacityTask = {
  metric: CapacityAcceptanceMetric;
  target: number;
  /** 本次实际参与执行的隧道客户端数（= 参与隧道用户数）。 */
  clientCount: number;
  /**
   * 客户端池的目标规模 = max(显式池规模, 参与数)。建池/增量扩容按它推进，
   * 这样"参与数大于池规模"会自动补差额扩建池子，而不是把参与数压回池规模。
   */
  poolTargetClients: number;
  connectionsPerClient: number;
  durationSec: number;
  /** 本档任务的统一起点，用于对前置阶段和业务启动共用运行态看门狗。 */
  stageStartedAt?: number;
  /** 前置阶段只允许成功推进一次，超时失败也不重复弹错误。 */
  stageWatchdogHandled?: boolean;
  stage: "generating_context" | "launching_pool" | "topping_up_pool" | "waiting_pool" | "waiting_monitoring" | "observing_online" | "launching_business" | "waiting_business" | "complete" | "failed";
  contextGenStartedAt?: number;
  poolSeen?: boolean;
  poolReadyCounts?: Record<string, number>;
  /** 首采样门禁只允许触发一次；池创建期间不能提前判定业务已就绪。 */
  monitoringWaitStarted?: boolean;
  businessSeen?: boolean;
  observeStartedAt?: number;
  observeRemainingSec?: number;
  observeStartFailed?: boolean;
  finalReadyCount?: number;
  historyId?: string;
  /** 并发验收的连接拨号发起速率（连接/秒，0=不限速）。 */
  dialRps?: number;
  /** 业务启动等待起点，用于给未进入运行态的任务加有限看门狗。 */
  businessStartedAt?: number;
  /** 业务启动 Promise 的唯一标识，避免 StrictMode/重复渲染重复发压。 */
  businessStartKey?: string;
};
type PeakProbeRecord = { targetMbps: number; actualMbps?: number; state: "pass" | "fail" | "inconclusive"; explanation: string };
type PeakProbeState = {
  status: "launching" | "awaiting" | "complete" | "inconclusive";
  currentTargetMbps: number;
  ceilingMbps: number;
  resolutionMbps: number;
  records: PeakProbeRecord[];
  explanation: string;
  historyId?: string;
};

function agentName(agent: Agent): string {
  return agent.display_name || agent.label || agent.name || agent.host || agent.base_url || agent.id;
}

function phaseLabel(phase: string): string {
  return ({ idle: "未执行", starting: "准备中", running: "采样中", done: "已完成", failed: "失败", stopped: "已停止" } as Record<string, string>)[phase] || phase || "未执行";
}

function stateLabel(state: string): string {
  return ({ not_measured: "未测", running: "执行中", pass: "达标", fail: "未达标", inconclusive: "无法判断" } as Record<string, string>)[state] || state;
}

function stageWatchdogLabel(stage: CapacityTask["stage"]): string {
  return ({
    generating_context: "生成客户端上下文",
    launching_pool: "创建客户端池",
    topping_up_pool: "扩容客户端池",
    waiting_pool: "等待客户端池就绪",
    waiting_monitoring: "等待资源监控首采样",
    launching_business: "启动业务压测",
    waiting_business: "等待业务压测进入运行态"
  } as Partial<Record<CapacityTask["stage"], string>>)[stage] || "容量验收";
}

function peakProbeLabel(state: PeakProbeState["status"]): string {
  return ({ launching: "准备下一档", awaiting: "探测中", complete: "已收敛", inconclusive: "无法判断" } as Record<PeakProbeState["status"], string>)[state];
}

// 容量三项的峰值探测状态：比隧道多一档 agent_limited —— 发压端自己的资源先到顶，
// 结论只能停在已验证峰值，不能继续加压，也不能算被测节点不达标。
type CapacityPeakProbeRecord = { target: number; actual?: number; state: "pass" | "fail" | "inconclusive"; explanation: string };
type CapacityPeakProbeState = {
  metric: CapacityAcceptanceMetric;
  status: "launching" | "awaiting" | "complete" | "inconclusive" | "agent_limited";
  currentTarget: number;
  ceiling: number;
  resolution: number;
  records: CapacityPeakProbeRecord[];
  explanation: string;
  historyId?: string;
  startingTarget: number;
  resourceCeiling?: number;
  stepIndex: number;
};

function capacityPeakProbeLabel(state: CapacityPeakProbeState["status"]): string {
  return ({ launching: "准备下一档", awaiting: "探测中", complete: "已收敛", inconclusive: "无法判断", agent_limited: "发压端触顶" } as Record<CapacityPeakProbeState["status"], string>)[state];
}

function capacityMetricLabel(metric: CapacityAcceptanceMetric): string {
  return ({ online_users: "最大在线用户", concurrent_connections: "最大并发连接数", new_connections: "新建连接数（个/秒）" } as Record<CapacityAcceptanceMetric, string>)[metric];
}

function capacityMetricUnit(metric: CapacityAcceptanceMetric): string {
  return ({ online_users: "用户", concurrent_connections: "连接", new_connections: "连接/秒" } as Record<CapacityAcceptanceMetric, string>)[metric];
}

// 收敛说明：把原先常驻在控件下方的文字说明收进标签右侧的问号提示，
// 表单只留控件本身，鼠标悬停问号才展开解释，保持面板干净。
function HelpTip({ text }: { text: ReactNode }) {
  return (
    <Tooltip title={text}>
      <QuestionCircleOutlined className="ui-field-help-icon" />
    </Tooltip>
  );
}

/** 自定义 div/span 按钮的键盘等效点击；antd 控件自带键盘支持，自定义控件补上。 */
const keyActivate = (e: ReactKeyboardEvent<HTMLElement>) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    e.currentTarget.click();
  }
};

export function AcceptanceTaskView() {
  const {
    model,
    patchModel,
    setView,
    setResultSubView,
    pressureTestAgents,
    tunnelServerAgents,
    proxyAgent,
    tunnelPhase,
    tunnelRunning,
    tunnelJobs,
    tunnelDisplayRows,
    tunnelLog,
    tunnelTiming,
    monitoringSnapshot,
    startTunnelTest,
	stopTunnelTest,
    tunnelServerJobsRef,
	wireGuardClientsPhase,
	wireGuardClientsRunning,
	wireGuardClientHealthRows: allWireGuardClientHealthRows,
	wireGuardClientsJobsRef,
	wireGuardClientsJobs: allWireGuardClientsJobs,
	cleanupWireGuardClients,
	startWireGuardClients,
	topUpWireGuardClients,
	stopWireGuardClients,
	fetchWireGuardPoolAssets,
	discoverWireGuardPoolJobs,
	touchWireGuardPoolAsset,
	generateWireGuardContexts,
	startWireGuardObserve,
	stopWireGuardObserve,
	setWireGuardContextTarget,
	setCsvContent,
	getEffectiveCsvInput,
	businessPhase,
	businessRunning,
	businessSummaryRaw: previousBusinessSummaryRaw,
	setBusinessSummaryRaw,
	startWireGuardClientsBusiness,
	stopBusinessTest,
	acceptanceSubMetric,
	setAcceptanceSubMetric,
	handleWireGuardContextScenarioChange,
	wireGuardContextScenario,
	wireGuardContextGenerating,
	wireGuardContextTarget,
	wireGuardTokenKeepaliveTotals,
	wireGuardClientAgentCounts,
	wireGuardObserveJobs,
	pollWireGuardClientsJobs,
	pollWireGuardObserveJobs,
	selectedMonitoringNodeIds,
	finalizeMonitoringForWorkload,
	activeHistoryIdRef,
	ensureMonitoringForWorkload,
	waitForMonitoringMetricReadiness,
  } = useAppShellJmxV5Context();
  const [diagnosticModalOpen, setDiagnosticModalOpen] = useState(false);
  const [diagnosticResult, setDiagnosticResult] = useState<TunnelDiagnosticResult | null>(null);
  const [probingServer, setProbingServer] = useState(false);
  const [startingServer, setStartingServer] = useState(false);
  const [serverRunningInfo, setServerRunningInfo] = useState<{ agentLabel: string; agentId: string; baseUrl: string; jobId: string; port: number; startedAt: string } | null>(null);
  const [pipelineRunning, setPipelineRunning] = useState(false);
  const [poolVerificationRunning, setPoolVerificationRunning] = useState(false);
  const [pipelineStage, setPipelineStage] = useState<string>("");
  const [pipelineStartedAtMs, setPipelineStartedAtMs] = useState<number | null>(null);
  const [keepaliveTick, setKeepaliveTick] = useState<{ active: boolean; lastRefreshAt: string }>({ active: false, lastRefreshAt: "" });
  const keepaliveTimerRef = useRef<number | null>(null);
  const tunnelAnchorRef = useRef<number | null>(null);
  const [localClockTick, setLocalClockTick] = useState(0);
  const [profileId, setProfileId] = useState<SpecificationProfileId>(model.specification.profileId);
  const [protocol, setProtocol] = useState<"udp" | "tcp">(model.tunnel.protocol || "udp");
  const [additionalServerPortsText, setAdditionalServerPortsText] = useState((model.tunnel.additionalServerPorts || []).join(","));
  const [durationSec, setDurationSec] = useState(Math.max(10, Number(model.tunnel.durationSec || 60)));
  const [parallel, setParallel] = useState(Math.max(1, Number(model.tunnel.parallel || 4)));
  const [acceptanceMode, setAcceptanceMode] = useState<AcceptanceMode>("guarantee");
  const acceptanceMetric: AcceptanceMetric = acceptanceSubMetric || "tunnel";
  const expectedConnectionMode = acceptanceMetric === "concurrent_connections" ? "hold_open" : "request";
  const businessSummaryRaw = acceptanceMetric === "concurrent_connections" || acceptanceMetric === "new_connections"
    ? (previousBusinessSummaryRaw?.capacity?.connection_mode === expectedConnectionMode ? previousBusinessSummaryRaw : null)
    : previousBusinessSummaryRaw;
  const profile = specificationProfile(profileId);
  const [targetMbps, setTargetMbps] = useState(() => Math.max(1, Number(model.specification.tunnelTargetMbps || profile.encryptedTrafficMinMbps)));
	const [onlineUsersTarget, setOnlineUsersTarget] = useState(() => Math.max(1, Number(model.specification.onlineUsersTarget || profile.maxOnlineUsers)));
	const [concurrentConnectionsTarget, setConcurrentConnectionsTarget] = useState(() => Math.max(1, Number(model.specification.concurrentConnectionsTarget || profile.maxConcurrentConnections)));
	const [newConnectionsPerSecTarget, setNewConnectionsPerSecTarget] = useState(() => Math.max(1, Number(model.specification.newConnectionsPerSecTarget || profile.newConnectionsPerSec)));
	// 「客户端池规模」和「参与隧道用户数」是两个独立概念：池是可跨任务复用的可用
	// 客户端列表，参与数是本次任务实际派去跑压的客户端数。参与数大于池规模时
	// 由 resolvePoolTopUpPlan 自动把池增量扩容到参与数，再由这些隧道客户端执行
	// 任务；过去两个输入框共用一份 state，页面上根本无法分别设置，池与承载手段
	// 被绑死，才会出现「页面写 600、池只有 300」这类自相矛盾。
	const [poolSizeInput, setPoolSizeInput] = useState(() => Math.max(1, Number(model.business.acceptancePoolSize || model.specification.onlineUsersTarget || profile.maxOnlineUsers)));
	const [tunnelClientCountInput, setTunnelClientCountInput] = useState(() => Math.max(1, Number(model.business.acceptanceParticipantCount || model.specification.onlineUsersTarget || profile.maxOnlineUsers)));
	const [capacityDurationSec, setCapacityDurationSec] = useState(60);
	const [storedCapacityTask, setCapacityTask] = useState<CapacityTask | null>(null);
	const capacityTask = storedCapacityTask?.metric === acceptanceMetric ? storedCapacityTask : null;
	const [onlineUsersPoints, setOnlineUsersPoints] = useState<OnlineUsersPoint[]>([]);
  const [reuseExistingPool, setReuseExistingPool] = useState<boolean>(true);
  // 并发验收专用：连接拨号的发起速率（连接/秒，0=不限速）。
  // 300 个命名空间在同一瞬间各拨 34 条会形成上万条 SYN 突发，把目标接受队列
  // 打满后全部 i/o timeout——实测 10200 条零成功。限速把突发摊到几秒内，
  // 让稳态维持峰值仍然是真实重叠观测到的目标值。
  const [concurrentDialRps, setConcurrentDialRps] = useState(2000);
	const [cleaningPool, setCleaningPool] = useState<boolean>(false);
	const [tableRefreshing, setTableRefreshing] = useState<boolean>(false);
	const [selectedTableAgent, setSelectedTableAgent] = useState<string>("all");
	const [tablePageSize, setTablePageSize] = useState<number>(10);
	const [capacityTargetMode, setCapacityTargetMode] = useState<"mock" | "business">("mock");
	const [mockServerAgentId, setMockServerAgentId] = useState<string>(() => model.business.mockServerAgentId || model.tunnel.serverAgentId || "");
	const [mockServerPort, setMockServerPort] = useState<number>(() => model.business?.mockServerPort ?? 10022);
	const servicePorts = acceptanceServicePorts(model.tunnel.port || 0, mockServerPort);
	// 两端口相同且落在同一台 Agent 上时，iperf3 与 Mock 服务会互相抢监听。
	const servicePortsConflict = servicePorts.conflict && (!mockServerAgentId || mockServerAgentId === (model.tunnel.serverAgentId || ""));
	// RBAC 只放行 10021/10022。端口"不冲突但不对"（如 10022/10027）历史上被放行过，
	// iperf3 报 cookie 失败时看起来像隧道故障，实际是端口被 DROP。这里提前给出提示。
	const servicePortsContractProblems = servicePorts.problems;
	const [contextGenElapsedSec, setContextGenElapsedSec] = useState<number>(0);
  const [peakCeilingMbps, setPeakCeilingMbps] = useState(() => Math.max(profile.encryptedTrafficPressureMbps || 0, targetMbps * 2));
  const [peakResolutionMbps, setPeakResolutionMbps] = useState(50);
  const [peakProbe, setPeakProbe] = useState<PeakProbeState | null>(null);
  const [storedCapacityPeakProbe, setCapacityPeakProbe] = useState<CapacityPeakProbeState | null>(null);
  const capacityPeakProbe = storedCapacityPeakProbe?.metric === acceptanceMetric ? storedCapacityPeakProbe : null;
  const [capacityPeakMode, setCapacityPeakMode] = useState<"guarantee" | "peak">("guarantee");
  const [capacityPeakCeiling, setCapacityPeakCeiling] = useState<number | null>(null);
  const [capacityPeakResolution, setCapacityPeakResolution] = useState<number | null>(null);
  // startCapacityAcceptance 可能因为前置条件未就绪直接返回，探测档必须知道这一档
  // 到底有没有真的拉起，否则状态会永远停在 launching。
  const capacityTaskStartedRef = useRef(false);
	const capacityProbeHistoryIdRef = useRef<string | null>(null);
	const capacityBusinessStartedKeyRef = useRef("");
  // 每一档的终态结果只消费一次：capacityResult 因快照数组每帧重建而频繁变身份，
  // 没有这把锁会把同一档的结果重复记进 records。
  const capacityProbeHandledRef = useRef("");
  const remote = Boolean(model.run.remoteEnabled);
  const configuredClientIds = [...new Set((model.tunnel.clientAgentIds?.length
    ? model.tunnel.clientAgentIds
    : model.run.selectedAgentIds?.length
      ? model.run.selectedAgentIds
      : model.wireguardClientSim.selectedAgentIds || []).filter(Boolean))];
  const clientIds = configuredClientIds;
  const scopedAgentIds = acceptanceMetric === "tunnel" ? clientIds : model.wireguardClientSim.selectedAgentIds || [];
  const scopedAgentKey = scopedAgentIds.join("|");
  const wireGuardClientsJobs = useMemo(() => allWireGuardClientsJobs.filter((job) => scopedAgentIds.includes(job.agentId)).map((job) => ({ ...job, summary: { ...job.summary, ready_clients: wireGuardPoolUsableClients(job, allWireGuardClientHealthRows) ?? 0 } })), [allWireGuardClientsJobs, allWireGuardClientHealthRows, scopedAgentKey]);
  const wireGuardClientHealthRows = useMemo(() => allWireGuardClientHealthRows.filter((row) => wireGuardClientsJobs.some((job) => row.agent === job.label || row.agent === job.agentId)), [allWireGuardClientHealthRows, wireGuardClientsJobs]);
  const wireGuardClientReadyCount = Math.max(
    wireGuardClientHealthRows.filter((row) => row.ready).length,
    wireGuardClientsJobs.reduce((sum, job) => sum + Number(job.summary?.ready_clients || 0), 0)
  );
  const onlineClients = pressureTestAgents.filter((agent) => scopedAgentIds.includes(agent.id) && agent.status === "online");
  const availableServerAgents = useMemo(() => {
    return (tunnelServerAgents && tunnelServerAgents.length > 0) ? tunnelServerAgents : pressureTestAgents;
  }, [tunnelServerAgents, pressureTestAgents]);

  const matchServerAgent = useCallback((serverInput: string) => {
    const trimmed = (serverInput || "").trim();
    if (!trimmed) return undefined;
    return availableServerAgents.find((a) =>
      a.status === "online" && (
        a.id === trimmed ||
        a.host === trimmed ||
        (a.base_url && (a.base_url === trimmed || a.base_url.includes(trimmed))) ||
        (a.name && a.name.toLowerCase() === trimmed.toLowerCase()) ||
        (a.display_name && a.display_name.toLowerCase() === trimmed.toLowerCase())
      )
    );
  }, [availableServerAgents]);

  const effectiveMockAgentId = mockServerAgentId || model.business.mockServerAgentId || model.tunnel.serverAgentId || availableServerAgents.find((agent) => agent.host === model.environment.controllerHost)?.id || availableServerAgents[0]?.id || "";
  const targetMockAgent = useMemo(() => {
    return availableServerAgents.find((a) => a.id === effectiveMockAgentId)
      || availableServerAgents.find((a) => a.status === "online")
      || availableServerAgents[0];
  }, [availableServerAgents, effectiveMockAgentId]);

  useEffect(() => {
    if (!capacityTask || capacityTask.stage !== "generating_context") {
      setContextGenElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setContextGenElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [capacityTask?.stage]);

  const customServer = model.tunnel.server.trim();
  const executionAgentCount = remote ? onlineClients.length : 1;
  const activeTargetMbps = acceptanceMode === "peak" && peakProbe ? peakProbe.currentTargetMbps : targetMbps;
  const perAgentTargetMbps = Math.ceil(activeTargetMbps / Math.max(1, executionAgentCount));
  const tunnelRows = (tunnelDisplayRows || []) as Array<{ jobId?: string; sentMbps?: unknown; receivedMbps?: unknown; status?: unknown; final?: boolean; error?: unknown }>;

  const taskResult = useMemo(() => evaluateTunnelAcceptance({
    targetMbps: activeTargetMbps,
    phase: tunnelPhase,
    rows: tunnelRows
  }), [activeTargetMbps, tunnelPhase, tunnelRows]);

  const liveTunnelTiming = useMemo(() => {
    if (!tunnelJobs || !tunnelJobs.length) return tunnelTiming;
    return jobsTimingTile(tunnelJobs, Date.now());
  }, [tunnelJobs, localClockTick, tunnelTiming]);

  const tunnelProgress = useMemo(() => {
    const planned = durationSec > 0 ? durationSec : 60;
    const sampling = tunnelRunning && !pipelineRunning;
    const anchorElapsed = sampling && tunnelAnchorRef.current
      ? Math.max(0, Math.floor((Date.now() - tunnelAnchorRef.current) / 1000))
      : 0;
    let jobElapsed = 0;
    let running = tunnelRunning;
    if (tunnelJobs?.length) {
      try {
        const timing = summarizeJobTiming(tunnelJobs as any, Date.now());
        jobElapsed = timing.elapsedSec;
        running = timing.running || tunnelRunning;
      } catch {
        jobElapsed = 0;
      }
    }
    // 本地锚点每秒必走，避免任务时间戳未回写时进度卡在 0。
    const rawElapsed = Math.max(jobElapsed, anchorElapsed);
    const elapsed = Math.min(planned, Math.max(0, rawElapsed));
    const percent = planned > 0 ? Math.min(100, Math.round((elapsed / planned) * 100)) : 0;
    return {
      percent,
      elapsedSec: elapsed,
      plannedSec: planned,
      remainingSec: running ? Math.max(0, planned - elapsed) : 0,
      running
    };
  }, [tunnelJobs, localClockTick, durationSec, tunnelRunning, pipelineRunning]);

  const pipelineElapsedSec = pipelineRunning && pipelineStartedAtMs ? Math.max(0, Math.floor((Date.now() - pipelineStartedAtMs) / 1000)) : 0;

  const peakMeasuredMbps = useMemo(() => Math.max(0, ...((peakProbe?.records || [])
    .filter((record) => record.state === "pass")
    .map((record) => Number(record.actualMbps || 0)))), [peakProbe]);
  const peakVerifiedTargetMbps = useMemo(() => Math.max(0, ...((peakProbe?.records || [])
    .filter((record) => record.state === "pass")
    .map((record) => record.targetMbps))), [peakProbe]);
	const selectedCapacityMetric = acceptanceMetric === "tunnel" ? undefined : acceptanceMetric;
	const capacityInputTarget = selectedCapacityMetric === "online_users"
		? onlineUsersTarget
		: selectedCapacityMetric === "concurrent_connections"
			? concurrentConnectionsTarget
			: newConnectionsPerSecTarget;
	// 在线指标的口径就是"多少个客户端保持在线"，池本身就是在线载体，所以在线目标
	// 直接与池对比：池小于目标时自动增量扩容到目标。其余两个指标（并发连接 /
	// 新建连接）由「参与隧道用户数」独立决定，可以大于池规模——那会自动扩容。
	const tunnelClientCount = selectedCapacityMetric === "online_users"
		? onlineUsersTarget
		: Math.max(1, Number(tunnelClientCountInput) || 1);
	// 池的目标规模 = max(显式池规模, 本次参与数)：
	//  · 参与数 ≤ 池规模：池够大，直接复用，池作为可复用资源维持既有规模；
	//  · 参与数 > 池规模：自动增量扩容到参与数，再由这些隧道客户端执行任务。
	// 扩容/建池的 ready 判定用参与数（clientCount），而池的规模目标是这个较大值。
	// 在线指标没有独立的池规模输入框，池规模就等于在线目标。
	const poolTargetClients = selectedCapacityMetric === "online_users"
		? tunnelClientCount
		: resolvePoolTargetClients({ poolSize: poolSizeInput, participantClients: tunnelClientCount });
	const capacityTaskMetric = capacityTask?.metric || selectedCapacityMetric;
	const capacityTaskBusy = poolVerificationRunning || Boolean(capacityTask && !["complete", "failed"].includes(capacityTask.stage));
	// 参与压测的客户端 Agent 资源快照：/health 里的 capacity 用空请求算，
	// 所以闸门拿"本档目标 vs 建议容量合计"自行判定，不能指望 headroom 现成可用。
	const capacityAgentSnapshots = onlineClients.map((agent) => agent.capacity || agent.agent_validity || {});
    const capacityAgentWeights = onlineClients.map((agent) => Number(model.wireguardClientSim.agentWeights?.[agent.id] || 0));
	const agentGate = agentResourceGate(capacityAgentSnapshots, capacityTask?.clientCount ?? capacityTask?.target, capacityAgentWeights);
	// 任务执行中固定按 running 处理：不让上一轮 businessSummaryRaw 或建池期
	// 快照在新任务启动后提前给出 pass/fail 终态结论（历史串台）。
	const capacityResult = useMemo(() => capacityTask && capacityTaskMetric ? evaluateCapacityAcceptance({
		metric: capacityTaskMetric,
		target: capacityTask.target,
		phase: capacityTaskBusy
			? "running"
			: capacityTaskMetric === "online_users" ? wireGuardClientsPhase : businessPhase,
		readyClients: capacityTaskMetric === "online_users" && ["complete", "failed"].includes(capacityTask.stage)
			? capacityTask.finalReadyCount ?? wireGuardClientReadyCount
			: wireGuardClientReadyCount,
		healthRows: wireGuardClientHealthRows.length,
		capacity: businessSummaryRaw?.capacity,
		agentValidity: capacityAgentSnapshots,
		clientCount: capacityTask?.clientCount,
		observationFailed: capacityTask?.observeStartFailed
	}) : null, [businessPhase, businessSummaryRaw, capacityAgentSnapshots, capacityInputTarget, capacityTask, capacityTaskBusy, capacityTaskMetric, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsPhase]);
	const wireGuardClientCreatedCount = useMemo(() => {
		const fromJobs = (wireGuardClientsJobs || []).reduce((sum, job) => {
			const summary = job.summary || {};
			const listed = Array.isArray(summary.clients) ? summary.clients.length : 0;
			return sum + Math.max(Number(summary.created_clients || 0), listed);
		}, 0);
		return Math.max(wireGuardClientHealthRows.length, fromJobs);
	}, [wireGuardClientHealthRows.length, wireGuardClientsJobs]);
	const resetCapacityTask = () => {
		const historyId = capacityPeakProbe?.historyId || capacityProbeHistoryIdRef.current || capacityTask?.historyId;
		capacityTaskStartedRef.current = false;
		capacityProbeHandledRef.current = "";
		capacityBusinessStartedKeyRef.current = "";
		setCapacityTask(null);
		setCapacityPeakProbe(null);
		capacityProbeHistoryIdRef.current = null;
		if (historyId) finalizeMonitoringForWorkload(historyId).catch(() => undefined);
	};
	const selectedBusinessScenarioIds = model.wireguardClientSim.clientBusiness?.selectedScenarioIds || model.wireguardClientSim.businessScenarioIds || [];

  const effectiveUsername = useMemo(() => {
    return (model.tunnel.username?.trim()) || model.environment?.defaultUsername || "测试账号";
  }, [model.tunnel.username, model.environment?.defaultUsername]);

  const effectivePassword = useMemo(() => {
    return (model.tunnel.password?.trim()) || model.environment?.defaultPassword || "";
  }, [model.tunnel.password, model.environment?.defaultPassword]);

  const effectiveControllerHost = useMemo(() => {
    return (model.tunnel.controllerHost?.trim()) || model.environment?.controllerHost || "";
  }, [model.tunnel.controllerHost, model.environment?.controllerHost]);

  const effectiveControllerPort = useMemo(() => {
    return model.tunnel.controllerPort || model.environment?.controllerPort || 443;
  }, [model.tunnel.controllerPort, model.environment?.controllerPort]);

  const contextStats = useMemo(() => {
    return model.business.contextContent?.trim()
      ? summarizeWireGuardContextContent(model.business.contextContent)
      : null;
  }, [model.business.contextContent]);

  // 流式流水上线兜底场景：Agent 侧执行控制层登录/策略场景自行生成 user_contexts 并建链。
  // 缓存上下文缺失/过期/行数不足时用它，验收在“没有任何上下文”的冷启动下也能拉起客户端池。
  const streamingFallbackScenario = useMemo<ScenarioModel | undefined>(() => {
    // 流式上线与上下文生成一样要求“按用户/devId生成”公钥策略，否则多客户端会共用密钥。
    if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") return undefined;
    const candidates: ScenarioModel[] = [];
    if (wireGuardContextScenario) candidates.push(wireGuardContextScenario);
    for (const scenario of model.scenarios) {
      if (!candidates.some((item) => item.id === scenario.id)) candidates.push(scenario);
    }
    return candidates.find((scenario) => effectiveControlScenarioSteps(scenario)
      .some((step) => step.templateId === "accessPolicy" || step.alias === "accessPolicy"));
  }, [model.run.wireGuardKeyStrategy, wireGuardContextScenario, model.scenarios]);
  const streamingFallbackScenarioId = streamingFallbackScenario?.id || "";

  const capacityPoolMode = useMemo<WireGuardPoolStartMode>(() => resolveWireGuardPoolStartMode({
    contextUsable: isWireGuardContextUsable({
      content: model.business.contextContent,
      updatedAt: model.business.contextUpdatedAt,
      requiredRows: tunnelClientCount,
    }),
    streamingScenarioId: streamingFallbackScenarioId
  }), [tunnelClientCount, model.business.contextContent, model.business.contextUpdatedAt, streamingFallbackScenarioId]);

  const [backendActiveConns, setBackendActiveConns] = useState<number | undefined>(undefined);
  const [backendTotalAccepted, setBackendTotalAccepted] = useState<number | undefined>(undefined);
  // 带时间戳的后端采样序列。以前只存一个"最新值"，再把它铺满整段历史，
  // 画出来的后端曲线是假的；现在保留每次轮询的真实观测，供双端对齐按时间对齐。
  const [backendConnSamples, setBackendConnSamples] = useState<Array<{ atMs: number; activeConnections: number }>>([]);

  // Poll backend mock server active connections during concurrent or new connections run
  useEffect(() => {
    if (!capacityTaskBusy || (acceptanceMetric !== "concurrent_connections" && acceptanceMetric !== "new_connections")) return;
    const serverTarget = capacityTargetMode === "mock" ? targetMockAgent : undefined;
    if (!serverTarget?.base_url || !proxyAgent) return;

    const timer = window.setInterval(() => {
      proxyAgent(serverTarget.base_url, "/api/mock/status", "GET")
        .then((res: any) => {
          if (res && res.running) {
            const active = Number(res.active_connections ?? 0);
            const sample = { atMs: Date.now(), activeConnections: active };
            setBackendActiveConns(active);
            setBackendConnSamples((previous) => [...previous.filter((item) => sample.atMs - item.atMs < 600000), sample]);
            setBackendTotalAccepted(Number(res.total_accepted ?? 0));
          }
        })
        .catch(() => {});
    }, 2000);

    return () => window.clearInterval(timer);
  }, [capacityTaskBusy, acceptanceMetric, capacityTargetMode, targetMockAgent, proxyAgent]);

  const businessRunRange = useMemo(() => {
    const startedAtMs = Date.parse(String(businessSummaryRaw?.run_started_at || ""));
    const endedAtMs = Date.parse(String(businessSummaryRaw?.run_ended_at || ""));
    return {
      startedAtMs: Number.isNaN(startedAtMs) ? 0 : startedAtMs,
      endedAtMs: Number.isNaN(endedAtMs) ? 0 : endedAtMs
    };
  }, [businessSummaryRaw?.run_started_at, businessSummaryRaw?.run_ended_at]);

  const connectionPoints = useMemo(() => {
    if (acceptanceMetric !== "concurrent_connections" && acceptanceMetric !== "new_connections") return [];
    return reconstructConnectionTimeline(
      businessSummaryRaw?.capacity,
      capacityTask?.target || capacityInputTarget,
      wireGuardClientReadyCount,
      businessRunRange,
      backendConnSamples
    );
  }, [acceptanceMetric, backendConnSamples, businessRunRange, businessSummaryRaw?.capacity, capacityInputTarget, capacityTask?.target, wireGuardClientReadyCount]);
	const selectedClientAgentIds = model.wireguardClientSim.selectedAgentIds || [];
	const selectedClientAgents = pressureTestAgents.filter((agent) => selectedClientAgentIds.includes(agent.id));
	const onlineClientAgents = selectedClientAgents.filter((agent) => agent.status === "online");
	const namespaceReadyClientAgents = onlineClientAgents.filter((agent) => Boolean(agent.namespace_mode));
	const capacityReadiness = selectedCapacityMetric ? [
		{
			label: "客户端执行端",
			ok: Boolean(model.run.remoteEnabled)
				&& onlineClientAgents.length > 0
                && onlineClientAgents.length === selectedClientAgentIds.length
				&& namespaceReadyClientAgents.length === onlineClientAgents.length,
			detail: !model.run.remoteEnabled
				? "WireGuard 客户端池需要远程 Linux Agent，请先开启远程模式"
				: !selectedClientAgentIds.length
					? "请选择至少一个远程 WireGuard 客户端 Agent"
					: !onlineClientAgents.length
						? "所选客户端 Agent 均不在线"
                        : onlineClientAgents.length !== selectedClientAgentIds.length
                            ? "所选客户端 Agent 中存在离线或未发现的节点"
						: namespaceReadyClientAgents.length === onlineClientAgents.length
							? `已选择 ${onlineClientAgents.length} 个在线远程 Linux Agent`
							: `${onlineClientAgents.filter((agent) => !agent.namespace_mode).map(agentName).join(", ")} 多WG验证未就绪，请先重新安装/更新 Agent`
		},
	{
		label: selectedCapacityMetric === "online_users" ? "控制层场景" : "用户上下文",
		ok: selectedCapacityMetric === "online_users"
			? Boolean(wireGuardContextScenario)
			: capacityPoolMode !== "blocked",
		detail: selectedCapacityMetric === "online_users"
			? (wireGuardContextScenario
				? `流式流水上线：场景「${wireGuardContextScenario.name || wireGuardContextScenario.id}」`
				: "请先创建控制层登录/策略场景，才能按流式流水上线模式验收")
			: (capacityPoolMode === "context"
				? `已就绪（缓存 ${contextStats?.rows || 0} 条，满足 ${tunnelClientCount} 个用户）`
				: capacityPoolMode === "streaming"
					? `缓存上下文缺失或不足，启动时改用流式流水上线（场景「${streamingFallbackScenario?.name || streamingFallbackScenario?.id || ""}」）`
					: `缓存上下文不可用（当前 ${contextStats?.rows || 0} 条），且无法回退流式上线：需要含登录/策略步骤的控制层场景，公钥策略需为“按用户/devId生成”`)
	},
	...(model.monitoring.enabled ? [{
		label: "资源监控",
		ok: selectedMonitoringNodeIds.length > 0 || Boolean(model.monitoring.continueOnFailure),
		detail: selectedMonitoringNodeIds.length
			? `已选择 ${selectedMonitoringNodeIds.length} 个监控节点`
			: (model.monitoring.continueOnFailure
				? "未选择监控节点，已允许监控失败仍继续"
				: "资源监控已启用，请选择至少一个被测服务节点，或勾选“监控失败仍继续压测”")
	}] : []),
		...(selectedCapacityMetric === "online_users" ? [] : [{
			label: capacityTargetMode === "mock" ? "Mock 服务端 Agent" : "隧道内业务目标",
			ok: capacityTargetMode === "mock"
				? Boolean(targetMockAgent && targetMockAgent.status === "online")
				: Boolean(model.business.scenarios.length && selectedBusinessScenarioIds.length),
			detail: capacityTargetMode === "mock"
				? (targetMockAgent && targetMockAgent.status === "online"
					? `已选择 ${agentName(targetMockAgent)} (${targetMockAgent.host || targetMockAgent.base_url}) 作为 Mock 终点`
					: "请选择在线的 Mock 服务端 Agent")
				: (model.business.scenarios.length && selectedBusinessScenarioIds.length
					? "已选择业务场景，连接将通过隧道访问该目标"
					: "请选择一个已配置的业务场景")
		}]),
		...(selectedCapacityMetric !== "online_users" && contextStats?.allowedIps?.length ? (() => {
			let targetUrl = "";
			let targetName = "";
			if (capacityTargetMode === "mock") {
				const host = targetMockAgent?.host || "127.0.0.1";
				targetUrl = `http://${host}:${mockServerPort}/test`;
				targetName = `Mock 服务 (${host}:${mockServerPort})`;
			} else {
				const sc = model.business.scenarios.find((s) => s.id === selectedBusinessScenarioIds[0]);
				const step = sc?.steps?.[0];
				const iface = model.business.interfaces.find((i) => i.id === step?.interface_id);
				targetUrl = iface?.url || "";
				targetName = iface?.name ? `业务接口【${iface.name}】` : "目标业务服务";
			}
			if (!targetUrl) return [];
			const rbac = checkTargetRbac({
				target: targetUrl,
				allowedIps: contextStats.allowedIps,
				username: effectiveUsername,
				targetName
			});
			return [{
				label: "RBAC 策略授权",
				ok: rbac.ok,
				detail: rbac.ok
					? `已核验 AllowedIPs 包含目标业务 ${rbac.serverIp}:${rbac.serverPort}`
					: `目标 ${rbac.serverIp}:${rbac.serverPort} 未在当前账号 AllowedIPs 授权范围内（将被网关拦截）`
			}];
		})() : [])
	] : [];

	// 本地秒级时钟：空依赖常驻单一定时器，用 ref 门控是否推进。
	// 之前版本把 tunnelJobs/peakProbe 对象放进依赖，轮询换身份会导致定时器被反复清除重建，
	// 极端情况下秒针永远走不到 1s，进度全部冻住；常驻方案不受任何状态抖动影响。
	const samplingActiveRef = useRef(false);
	samplingActiveRef.current = tunnelRunning || pipelineRunning || capacityTaskBusy
		|| peakProbe?.status === "launching" || peakProbe?.status === "awaiting";
	useEffect(() => {
		const timer = window.setInterval(() => {
			if (samplingActiveRef.current) setLocalClockTick((t) => (t + 1) % 100000);
		}, 1000);
		return () => window.clearInterval(timer);
	}, []);

	// 隧道采样本地锚点：打流开始时打点。ref 必须在进度 useMemo 之前声明，否则采样开始时会触发暂时性死区并白屏。
	useEffect(() => {
		const sampling = tunnelRunning && !pipelineRunning;
		if (sampling && tunnelAnchorRef.current == null) {
			tunnelAnchorRef.current = Date.now();
		} else if (!tunnelRunning) {
			tunnelAnchorRef.current = null;
		}
	}, [tunnelRunning, pipelineRunning]);

	const wireGuardClientReadyCountRef = useRef(wireGuardClientReadyCount);
	wireGuardClientReadyCountRef.current = wireGuardClientReadyCount;
	const capacityTaskRef = useRef(capacityTask);
	// 在线保持期（observing_online）内记录最低就绪数：期末按区间最小值判定，
	// 而不是只看最后一秒的快照，中途掉线再恢复不会被掩盖。
	const onlineMinReadyRef = useRef(Number.POSITIVE_INFINITY);
	// 稳态观测只能发起一次：waiting_pool → observing_online 的 stage 变化会让上面
	// 的 effect 重跑，第二次撞上 startWireGuardObserve 里进行中的 wireGuardObserveRunning
	// 会拿到假阴性，把明明已经起来（Agent 侧 observe 任务在跑、token 也在续存）的
	// 观测判成「未能启动」。
	const observeStartAttemptedRef = useRef("");
  const onlineObservationKeyRef = useRef("");
	capacityTaskRef.current = capacityTask;
	const onlineUsersTargetRef = useRef(onlineUsersTarget);
	onlineUsersTargetRef.current = onlineUsersTarget;
	const pollWireGuardClientsJobsRef = useRef(pollWireGuardClientsJobs);
	pollWireGuardClientsJobsRef.current = pollWireGuardClientsJobs;
	const pollWireGuardObserveJobsRef = useRef(pollWireGuardObserveJobs);
	pollWireGuardObserveJobsRef.current = pollWireGuardObserveJobs;
	const wireGuardObserveJobsRef = useRef(wireGuardObserveJobs);
	wireGuardObserveJobsRef.current = wireGuardObserveJobs;

	const handleCleanupPool = async () => {
		if (capacityTaskBusy || wireGuardClientsRunning) {
			message.warning("任务正在运行中，请先停止任务再清理客户端池");
			return;
		}
		setCleaningPool(true);
		try {
			await cleanupWireGuardClients({ skipConfirm: true });
			resetCapacityTask();
			setOnlineUsersPoints([]);
		} finally {
			setCleaningPool(false);
		}
	};

	// 验收结论落定后存进全局仓库：导出按钮直接读它，总报告（Markdown/HTML/CSV/JSON）
	// 也从同一个仓库取数，页面与报告不会出现两套结论。
	const [, setAcceptanceVerdictVersion] = useState(0);
	useEffect(() => subscribeAcceptanceVerdicts(() => setAcceptanceVerdictVersion((value) => value + 1)), []);
	const acceptanceVerdictRef = useRef<AcceptanceVerdictRecord | null>(null);
	const pendingVerdict = acceptanceVerdictRef.current;
	const pendingVerdictKey = pendingVerdict
		? `${pendingVerdict.metric}:${pendingVerdict.state}:${pendingVerdict.judgedAt}:${pendingVerdict.headline}`
		: "";
	useEffect(() => {
		const record = acceptanceVerdictRef.current;
		if (record && isTerminalAcceptanceState(record.state)) {
			// 结论同步写进本次历史记录：只落在内存仓库里时，刷新页面或从历史
			// 恢复后导出的报告会缺失整层「验收目标对照」。
			const historyId = capacityTask?.historyId || activeHistoryIdRef.current;
			recordAcceptanceVerdict({ ...record, testRunId: historyId || undefined });
			if (historyId) {
				const updated = updateRunHistory(historyId, { acceptanceVerdicts: getAcceptanceVerdicts().filter((verdict) => verdict.testRunId === historyId) });
				if (updated) {
					const base = resolveManagerBase(model?.run?.remoteUrl);
					upsertManagerHistory(base, updated).catch(() => undefined);
				}
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pendingVerdictKey]);

	const exportAcceptanceReport = async (format: "md" | "html" | "csv" | "json") => {
		const historyId = capacityTask?.historyId || activeHistoryIdRef.current;
		const storedRecords = getAcceptanceVerdicts().filter((record) => record.metric === acceptanceMetric && record.testRunId === historyId);
		const records = model.monitoring.enabled && monitoringSnapshot?.test_run_id === historyId
			? attachAcceptanceResourcesToRecords(storedRecords, monitoringSnapshot)
			: storedRecords;
		if (!records.length) {
			message.info("还没有已完成的验收结论：先在验收页把任意一项跑到达标/未达标/无法判定再导出。");
			return;
		}
		const stem = `验收结论-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
		if (format === "md") {
			await downloadText(`${stem}.md`, buildAcceptanceMarkdownReport(records), "text/markdown;charset=utf-8");
			return;
		}
		if (format === "html") {
			await downloadText(`${stem}.html`, buildAcceptanceHtmlReport(records), "text/html;charset=utf-8");
			return;
		}
		if (format === "csv") {
			await downloadText(`${stem}.csv`, buildAcceptanceCsvReport(records), "text/csv;charset=utf-8");
			return;
		}
		await downloadText(`${stem}.json`, buildAcceptanceJsonReport(records), "application/json;charset=utf-8");
	};

	const handleManualRefresh = async () => {
		setTableRefreshing(true);
		try {
			if (wireGuardClientsJobsRef.current?.length && pollWireGuardClientsJobsRef.current) {
				await pollWireGuardClientsJobsRef.current(wireGuardClientsJobsRef.current);
			}
			if (wireGuardObserveJobsRef.current?.length && pollWireGuardObserveJobsRef.current) {
				await pollWireGuardObserveJobsRef.current(wireGuardObserveJobsRef.current);
			}
			message.success("客户端状态明细已刷新");
		} catch (err) {
			message.error("刷新状态失败: " + (err as Error).message);
		} finally {
			setTableRefreshing(false);
		}
	};

	const uniqueAgentsInRows = useMemo(() => {
		const set = new Set<string>();
		wireGuardClientHealthRows.forEach((r) => {
			if (r.agent) set.add(r.agent);
		});
		return Array.from(set);
	}, [wireGuardClientHealthRows]);

	const filteredHealthRows = useMemo(() => {
		if (selectedTableAgent === "all") return wireGuardClientHealthRows;
		return wireGuardClientHealthRows.filter((r) => r.agent === selectedTableAgent);
	}, [selectedTableAgent, wireGuardClientHealthRows]);

	// 所有容量验收共用 3 秒明细轮询：池创建、业务执行和稳态期都要持续刷新
	// 客户端就绪、健康状态与 refreshToken 保活数据，不能只在在线用户页签启动。
	useEffect(() => {
		if (!capacityTaskBusy) return;
		const timer = window.setInterval(() => {
			if (wireGuardClientsJobsRef?.current?.length && pollWireGuardClientsJobsRef.current) {
				void pollWireGuardClientsJobsRef.current(wireGuardClientsJobsRef.current).catch(() => {});
			}
			if (wireGuardObserveJobsRef.current?.length && pollWireGuardObserveJobsRef.current) {
				void pollWireGuardObserveJobsRef.current(wireGuardObserveJobsRef.current).catch(() => {});
			}
			if (capacityTaskRef.current?.metric === "online_users") {
				const ready = wireGuardClientReadyCountRef.current;
				const tgt = capacityTaskRef.current.target || onlineUsersTargetRef.current;
				setOnlineUsersPoints((prev) => {
					const lastOnline = prev.length ? prev[prev.length - 1].online : 0;
					const isRunning = capacityTaskRef.current && !["complete", "failed"].includes(capacityTaskRef.current.stage);
					const safeOnline = (ready === 0 && lastOnline > 0 && isRunning) ? lastOnline : ready;
					return [
						...prev.slice(-199),
						{ time: new Date().toLocaleTimeString(), online: safeOnline, target: tgt }
					];
				});
			}
		}, 3000);
		return () => window.clearInterval(timer);
	}, [capacityTaskBusy, acceptanceMetric]);

	// 前置阶段也有明确预算：Agent 长时间不返回建池/首采样状态时，峰值档不能
	// 永久停在“探测中”，必须给出“无法判断”并释放监控会话。
	useEffect(() => {
		if (!capacityTask || ["complete", "failed", "observing_online"].includes(capacityTask.stage)) return;
		if (capacityTask.stage === "waiting_business" && capacityTask.businessSeen) return;
		if (capacityTask.stageWatchdogHandled) return;
		const historyId = capacityTask.historyId || "current";
		const stage = capacityTask.stage;
		const startedAt = capacityTask.stageStartedAt || Date.now();
		const budgetMs = Math.max(
			60_000,
			(stage === "waiting_monitoring"
				? Math.max(30_000, Number(model.monitoring.intervalSec || 10) * 4_000)
				: Number(capacityTask.durationSec || 5) * 1000) + 60_000
		);
		const timer = window.setTimeout(() => {
			setCapacityTask((previous) => {
				if (!previous
					|| (previous.historyId || "current") !== historyId
					|| previous.stage !== stage
					|| previous.stageStartedAt !== startedAt
					|| previous.stageWatchdogHandled) return previous;
				return { ...previous, stage: "failed", stageWatchdogHandled: true };
			});
			message.error(`「${stageWatchdogLabel(stage)}」阶段超过 ${Math.round(budgetMs / 1000)} 秒仍未进入下一状态，已按证据不足结束本档验收。`);
		}, budgetMs);
		return () => window.clearTimeout(timer);
	}, [capacityTask, model.monitoring.intervalSec]);

	// 阶段一：自动生成客户端上下文（执行场景）
	const contextGenStartedAtRef = useRef<number | null>(null);
	const generateWireGuardContextsRef = useRef(generateWireGuardContexts);
	generateWireGuardContextsRef.current = generateWireGuardContexts;
	const setWireGuardContextTargetRef = useRef(setWireGuardContextTarget);
	setWireGuardContextTargetRef.current = setWireGuardContextTarget;

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "generating_context") {
			contextGenStartedAtRef.current = null;
			return;
		}
		const startedAt = capacityTask.contextGenStartedAt || 1;
		if (contextGenStartedAtRef.current === startedAt) {
			return;
		}
		contextGenStartedAtRef.current = startedAt;

		let cancelled = false;
		// 上下文要覆盖真正要建出来的池规模（可能大于参与数），否则池补差额时无行可用。
		const clientCount = capacityTask.poolTargetClients;

		// 上下文只需要覆盖本轮客户端数：并发/新建指标的 target 是连接数，不能拿它当上下文行数。
		const runGen = async () => {
			if (setWireGuardContextTargetRef.current) {
				setWireGuardContextTargetRef.current(clientCount);
			}
			const genFn = generateWireGuardContextsRef.current;
			if (genFn) {
				try {
					const res = await genFn(clientCount);
					if (cancelled) return;
					if (res?.ok) {
						message.success(`上下文生成完成，正在自动进入创建 ${clientCount} 个 WireGuard 客户端隧道...`);
						setCapacityTask((prev) => prev ? { ...prev, stage: "launching_pool" } : prev);
					} else if (streamingFallbackScenarioId) {
						message.warning(`客户端上下文自动生成失败: ${res?.error || "请检查控制层配置"}，改用流式流水上线继续创建客户端池`);
						setCapacityTask((prev) => prev ? { ...prev, stage: "launching_pool" } : prev);
					} else {
						message.error(`客户端上下文自动生成失败: ${res?.error || "请检查控制层配置"}`);
						setCapacityTask((prev) => prev ? { ...prev, stage: "failed" } : prev);
					}
				} catch (err: any) {
					if (cancelled) return;
					if (streamingFallbackScenarioId) {
						message.warning(`上下文生成异常: ${err?.message || String(err)}，改用流式流水上线继续创建客户端池`);
						setCapacityTask((prev) => prev ? { ...prev, stage: "launching_pool" } : prev);
					} else {
						message.error(`生成异常: ${err?.message || String(err)}`);
						setCapacityTask((prev) => prev ? { ...prev, stage: "failed" } : prev);
					}
				}
			} else {
				setCapacityTask((prev) => prev ? { ...prev, stage: "launching_pool" } : prev);
			}
		};
		void runGen();
		return () => {
			cancelled = true;
		};
	}, [capacityTask?.stage, capacityTask?.contextGenStartedAt, capacityTask?.poolTargetClients, streamingFallbackScenarioId]);

	// 启动客户端池：仅在 startWireGuardClients 成功返回后进入 waiting_pool，
	// 避免旧的 phase=done/就绪数在新任务尚未拉起时被 waiting_pool 误判为创建失败。
	const poolLaunchStartedRef = useRef(false);
	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "launching_pool") {
			poolLaunchStartedRef.current = false;
			return;
		}
		if (poolLaunchStartedRef.current) return;
		poolLaunchStartedRef.current = true;
		void (async () => {
			if (!reuseExistingPool && wireGuardClientReadyCount > 0 && wireGuardClientsJobsRef?.current?.length) {
				try {
					await cleanupWireGuardClients({ skipConfirm: true });
				} catch {}
			}
			// Pool assets live on the Agent: refresh LastUsedAt on reuse so the
			// TTL sweeper keeps the pool across acceptance items.
			if (reuseExistingPool && wireGuardClientsJobsRef?.current?.length) {
				try {
					await Promise.allSettled(wireGuardClientsJobsRef.current.map((job) => touchWireGuardPoolAsset(job.baseUrl, job.jobId)));
				} catch {}
			}
		// online_users always streams (scenario+CSV). Other metrics prefer the batch
		// pre-generated context and fall back to streaming onboarding when it is
		// missing/expired/too short, so a cold start with no context can still run.
		const poolMode = resolveWireGuardPoolStartMode({
			contextUsable: isWireGuardContextUsable({
				content: model.business.contextContent,
				updatedAt: model.business.contextUpdatedAt,
				requiredRows: capacityTask.poolTargetClients,
			}),
			streamingScenarioId: streamingFallbackScenarioId
		});
		if (capacityTask.metric !== "online_users" && poolMode === "blocked") {
			message.error(`无法创建客户端池：缓存上下文不可用（需要 ${capacityTask.poolTargetClients} 条未过期的 user_contexts.jsonl），且无法回退流式上线（需要含登录/策略步骤的控制层场景，公钥策略需为“按用户/devId生成”）。请先生成上下文或修正配置后重试。`);
			setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
			return;
		}
		const useStreamingOnboarding = capacityTask.metric === "online_users" || poolMode === "streaming";
		const onboardingScenarioId = capacityTask.metric === "online_users"
			? String(wireGuardContextScenario?.id || model.wireguardClientSim.contextControlScenarioId || "").trim()
			: streamingFallbackScenarioId;
		if (useStreamingOnboarding && !onboardingScenarioId) {
			message.error("最大在线用户数验收缺少客户端上线编排场景，已阻止发送空 scenario_id。请先在上方选择控制层登录/策略场景后再启动。");
			setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
			return;
		}
		if (capacityTask.metric !== "online_users" && poolMode === "streaming") {
			message.info(`缓存上下文不可用，改用流式流水上线（场景「${streamingFallbackScenario?.name || onboardingScenarioId}」）创建 ${capacityTask.poolTargetClients} 个客户端`);
		}
		const started = await startWireGuardClients({
				forceEnable: true,
				clientCount: capacityTask.poolTargetClients,
				selectedAgentIds: model.wireguardClientSim.selectedAgentIds?.length ? model.wireguardClientSim.selectedAgentIds : undefined,
				tokenRefreshSec: 20,
				...(useStreamingOnboarding
					? { scenarioId: onboardingScenarioId }
					: {
						contextContent: model.business.contextContent,
						contextUpdatedAt: model.business.contextUpdatedAt
					}),
				historyId: capacityTask.historyId,
				holdMonitoring: true
			});
			setCapacityTask((previous) => {
				if (!previous || previous.stage !== "launching_pool") return previous;
				return started
					? { ...previous, stage: "waiting_pool", poolSeen: false }
					: { ...previous, stage: "failed" };
			});
		})();
			}, [capacityTask, model.wireguardClientSim.selectedAgentIds, startWireGuardClients, reuseExistingPool, wireGuardClientReadyCount, cleanupWireGuardClients, wireGuardContextScenario, streamingFallbackScenario, model.wireguardClientSim.contextControlScenarioId, model.business.contextContent, model.business.contextUpdatedAt]);

	// 阶段：增量扩容。池子还活着但规模不够时，只把差额补进同一个池任务，
	// 已在线的客户端不重建、不重新登录；扩容结束后回到 waiting_pool，
	// 由既有的就绪判定与稳态观测流程接手。
	const poolTopUpStartedRef = useRef("");
	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "topping_up_pool") {
			poolTopUpStartedRef.current = "";
			return;
		}
		const attemptKey = capacityTask.historyId || "current";
		if (poolTopUpStartedRef.current === attemptKey) return;
		poolTopUpStartedRef.current = attemptKey;
		void (async () => {
			const streaming = capacityTask.metric === "online_users";
			const scenarioId = streaming
				? String(wireGuardContextScenario?.id || model.wireguardClientSim.contextControlScenarioId || "").trim()
				: streamingFallbackScenarioId;
			if (streaming && !scenarioId) {
				message.error("增量扩容缺少客户端上线编排场景，请先选择控制层登录/策略场景。");
				setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
				return;
			}
			const started = await topUpWireGuardClients({
				clientCount: capacityTask.poolTargetClients,
                usableClientsByJob: capacityTask.poolReadyCounts,
				streaming,
				scenarioId,
				tokenRefreshSec: 20,
				historyId: capacityTask.historyId,
				holdMonitoring: true
			});
			setCapacityTask((previous) => {
				if (!previous || previous.stage !== "topping_up_pool") return previous;
				return started ? { ...previous, stage: "waiting_pool", poolSeen: false } : { ...previous, stage: "failed" };
			});
		})();
	}, [capacityTask, topUpWireGuardClients, wireGuardContextScenario, model.wireguardClientSim.contextControlScenarioId, streamingFallbackScenarioId]);

	const beginOnlineObservation = useCallback((task: CapacityTask, readyClients: number) => {
		const holdSec = task.durationSec || 60;
		onlineMinReadyRef.current = readyClients;
		const observeAttemptKey = task.historyId || "current";
		if (startWireGuardObserve && observeStartAttemptedRef.current !== observeAttemptKey) {
			observeStartAttemptedRef.current = observeAttemptKey;
			void startWireGuardObserve()
				.then((observeStarted) => {
					if (observeStarted) return;
					message.error("稳态在线观测未能启动：没有就绪的客户端池任务或上一次观测仍在运行，Token 续存与在线用户数不会有有效证据。");
					setCapacityTask((previous) => previous ? { ...previous, observeStartFailed: true } : previous);
				})
				.catch(() => {
					setCapacityTask((previous) => previous ? { ...previous, observeStartFailed: true } : previous);
				});
		}
		setCapacityTask((previous) => previous ? {
			...previous,
			stage: "observing_online",
			observeStartedAt: Date.now(),
			observeRemainingSec: holdSec
		} : previous);
		setOnlineUsersPoints((prev) => [
			...prev.slice(-199),
			{ time: new Date().toLocaleTimeString(), online: readyClients, target: task.target }
		]);
	}, [startWireGuardObserve]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "waiting_pool") return;
		const jobs = wireGuardClientsJobs || [];
        const assignedReady = planWireGuardPoolAllocation({
          targetClients: capacityTask.clientCount,
          agents: (model.wireguardClientSim.selectedAgentIds || []).map((id) => ({ id, weight: model.wireguardClientSim.agentWeights?.[id] })),
          pools: jobs.map((job) => ({ agentId: job.agentId, jobId: job.jobId, clients: Number(job.summary?.ready_clients || 0) }))
        });
        const insufficientAgent = assignedReady.find((plan) => plan.missingClients > 0);
		const stillCreating = jobs.some((job) => !isTerminalJobStatus(job.status));
		const transientSync = jobs.some((job) => String(job.error || "").includes("状态同步暂时中断"));
		// 复用/历史恢复的池不会经过 startWireGuardClients 的 phase 流转（phase 停在
		// idle），只看 phase 会把"池已就绪"误判成"创建未完成"：任务全部终态即视为
		// 池任务已结束。
		const settledPhase = jobs.length > 0 && !stillCreating ? "done" : wireGuardClientsPhase;
        const pendingHealthCoverage = jobs.some((job) => {
          const observe = wireGuardObserveJobs.find((item) => item.parentJobId === job.jobId && item.agentId === job.agentId && !isTerminalJobStatus(item.status));
          return observe && (Number(observe.summary?.clients || 0) < Math.max(Number(job.plannedClients || 0), Number(job.summary?.created_clients || 0)) || Number(observe.summary?.health_observed_clients || 0) < Number(observe.summary?.clients || 0));
        });
        if (pendingHealthCoverage) return;
		if (wireGuardClientsRunning || stillCreating || transientSync || ["starting", "running", "stopping"].includes(settledPhase)) {
			if (!capacityTask.poolSeen) setCapacityTask((previous) => previous ? { ...previous, poolSeen: true } : previous);
			return;
		}
		// 池任务已终态失败（topup 行数不足、namespace 冲突等）时立即收口：
		// 否则就绪数永远达不到目标，poolSeen 分支会一直等下去，页面停在
		// 「稳态保持状态：执行中」且没有任何失败提示。
		if (!stillCreating) {
			const failedJob = jobs.find((job) => isTerminalJobStatus(job.status) && (String(job.status) === "failed" || String(job.error || "").trim()));
			if (failedJob && (wireGuardClientReadyCount < capacityTask.clientCount || insufficientAgent)) {
				const reason = String(failedJob.error || "").trim() || `就绪 ${wireGuardClientReadyCount}/${capacityTask.clientCount}`;
				message.error(`客户端池创建未完成：${reason}`);
				setCapacityTask((previous) => previous ? { ...previous, stage: "failed", poolSeen: true } : previous);
				return;
			}
		}
		if (!capacityTask.poolSeen) {
			// 尚未观测到本轮创建/运行，不把上一轮遗留的 phase=done 当作启动完成，
			// 否则就绪数不足时会在 startWireGuardClients 仍执行时立刻弹错失败。
			if (settledPhase === "done" && jobs.length > 0) {
				setCapacityTask((previous) => previous ? { ...previous, poolSeen: true } : previous);
			}
			return;
		}
		if (settledPhase !== "done" || wireGuardClientReadyCount < capacityTask.clientCount || insufficientAgent) {
			const reason = jobs.find((job) => job.error)?.error || (insufficientAgent ? `Agent ${insufficientAgent.agentId} 就绪 ${insufficientAgent.existingClients}/${insufficientAgent.requestedClients}` : `就绪 ${wireGuardClientReadyCount}/${capacityTask.clientCount}`);
			message.error(`客户端池创建未完成：${reason}`);
			setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
			return;
		}
		if (model.monitoring.enabled) {
			// CPU、磁盘利用率和速率计数器需要至少一个采样间隔才有值。
			// 四个容量指标都先等首采样，再进入在线观测或业务发压，避免
			// business/start 与监控启动抢同一个 reverse command 通道。
			setCapacityTask((previous) => previous && previous.historyId === capacityTask.historyId
				? { ...previous, stage: "waiting_monitoring", monitoringWaitStarted: false, stageStartedAt: Date.now(), stageWatchdogHandled: undefined }
				: previous);
			return;
		}
		if (capacityTask.metric === "online_users") {
			beginOnlineObservation(capacityTask, wireGuardClientReadyCount);
		} else {
			setCapacityTask((previous) => previous ? { ...previous, stage: "launching_business" } : previous);
		}
	}, [beginOnlineObservation, capacityTask, model.monitoring.enabled, wireGuardClientReadyCount, wireGuardClientsJobs, wireGuardClientsPhase, wireGuardClientsRunning, wireGuardObserveJobs]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "waiting_monitoring" || !capacityTask.historyId) return;
		// 首采样等待必须在建池/上下文完成后才进入。启动时虽然也会先把任务放到
		// waiting_monitoring，但那只是占位；池就绪后再次进入本 effect 时，以
		// monitoringWaitStarted 保证只真正启动一次 readiness 任务。
		if (capacityTask.monitoringWaitStarted) return;
		const historyId = capacityTask.historyId;
		setCapacityTask((previous) => previous && previous.historyId === historyId
			? { ...previous, monitoringWaitStarted: true, stageStartedAt: Date.now(), stageWatchdogHandled: undefined }
			: previous);
		void waitForMonitoringMetricReadiness(historyId, selectedMonitoringNodeIds)
			.then((ready) => {
				if (activeHistoryIdRef.current !== historyId) return;
				const advance = (previous: CapacityTask | null): CapacityTask | null => {
					if (!previous || previous.historyId !== historyId || previous.stage !== "waiting_monitoring") return previous;
					if (previous.metric === "online_users") {
						onlineMinReadyRef.current = wireGuardClientReadyCount;
						return {
							...previous,
							stage: "observing_online",
							observeStartedAt: Date.now(),
							observeRemainingSec: previous.durationSec || 60
						};
					}
					return { ...previous, stage: "launching_business" };
				};
				if (!ready) {
					if (model.monitoring.continueOnFailure) {
						message.warning("资源监控未在限定时间内补齐 CPU、磁盘吞吐和连接跟踪表采样；已按“监控失败仍继续压测”设置继续执行。");
						setCapacityTask(advance);
						return;
					}
					message.error("资源监控未在限定时间内补齐 CPU、磁盘吞吐和连接跟踪表采样，无法保存完整的资源证据。");
					setCapacityTask((previous) => previous && previous.historyId === historyId
						? { ...previous, stage: "failed" }
						: previous);
					return;
				}
				setCapacityTask(advance);
			})
			.catch((error) => {
				if (activeHistoryIdRef.current !== historyId) return;
				message.error(`资源监控首轮采样未完成：${error instanceof Error ? error.message : String(error)}`);
				if (model.monitoring.continueOnFailure) {
					setCapacityTask((previous) => {
						if (!previous || previous.historyId !== historyId || previous.stage !== "waiting_monitoring") return previous;
						if (previous.metric === "online_users") {
							onlineMinReadyRef.current = wireGuardClientReadyCount;
							return {
								...previous,
								stage: "observing_online",
								observeStartedAt: Date.now(),
								observeRemainingSec: previous.durationSec || 60
							};
						}
						return { ...previous, stage: "launching_business" };
					});
					return;
				}
				setCapacityTask((previous) => previous && previous.historyId === historyId
					? { ...previous, stage: "failed" }
					: previous);
			});
	}, [activeHistoryIdRef, capacityTask, model.monitoring.continueOnFailure, selectedMonitoringNodeIds, waitForMonitoringMetricReadiness, wireGuardClientReadyCount]);

  useEffect(() => {
    if (!capacityTask || capacityTask.stage !== "observing_online" || !capacityTask.observeStartedAt) return;
    const key = `${capacityTask.historyId}:${capacityTask.observeStartedAt}`;
    if (onlineObservationKeyRef.current === key) return;
    onlineObservationKeyRef.current = key;
    void startWireGuardObserve({ quiet: true }).then((started) => {
      if (!started) setCapacityTask((previous) => previous && previous.observeStartedAt === capacityTask.observeStartedAt ? { ...previous, observeStartFailed: true } : previous);
    }).catch(() => setCapacityTask((previous) => previous && previous.observeStartedAt === capacityTask.observeStartedAt ? { ...previous, observeStartFailed: true } : previous));
  }, [capacityTask?.stage, capacityTask?.observeStartedAt, startWireGuardObserve]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "observing_online" || !capacityTask.observeStartedAt) return;
		const totalHoldSec = capacityTask.durationSec || 60;
		const timer = window.setInterval(() => {
			const elapsed = Math.floor((Date.now() - capacityTask.observeStartedAt!) / 1000);
			const remaining = Math.max(0, totalHoldSec - elapsed);
			// 只采信有就绪明细的轮次：Agent 状态瞬时失败/在途重连时 health rows 与
			// 任务列表会短暂为空，把它当成 0 会把整档永久钉死成未达标（就绪 5/5
			// 却判 0/5 就是这么来的）。缺证据不等于 0 在线。
			const tickHasEvidence = wireGuardClientHealthRows.length > 0 || (wireGuardClientsJobs || []).length > 0;
            const assignedReady = planWireGuardPoolAllocation({
              targetClients: capacityTask.clientCount,
              agents: (model.wireguardClientSim.selectedAgentIds || []).map((id) => ({ id, weight: model.wireguardClientSim.agentWeights?.[id] })),
              pools: wireGuardClientsJobs.map((job) => ({ agentId: job.agentId, jobId: job.jobId, clients: Number(job.summary?.ready_clients || 0) }))
            });
            const participatingReady = assignedReady.reduce((sum, plan) => sum + Math.min(plan.requestedClients, plan.existingClients), 0);
			if (tickHasEvidence) onlineMinReadyRef.current = Math.min(onlineMinReadyRef.current, participatingReady);
			if (remaining <= 0) {
				window.clearInterval(timer);
				// 同样口径：整档都没拿到过就绪明细 = 缺证据（无法判定），
				// 只有拿得到明细且低于目标才判未达标。
				const finalHasEvidence = onlineMinReadyRef.current !== Number.POSITIVE_INFINITY;
				const minReady = finalHasEvidence ? Math.min(onlineMinReadyRef.current, wireGuardClientReadyCount) : wireGuardClientReadyCount;
				// 观测没启动就没有 Token 续存证据，不能凭建池期快照判达标——
				// 否则横幅会盖过上面的 error toast，把「无法判定」显示成「达标」。
                const activeObserves = wireGuardObserveJobsRef.current.filter((job) => !isTerminalJobStatus(job.status) && Date.now() - Date.parse(job.summary?.updated_at || "") < 20000);
                const missingKeepalive = assignedReady.some((plan) => {
                  if (!plan.requestedClients) return false;
                  const observes = activeObserves.filter((job) => job.agentId === plan.agentId);
                  if (!observes.length) return true;
                  const rows = wireGuardClientHealthRows.filter((row) => row.ready && observes.some((job) => row.key.startsWith(`${job.parentJobId}-`))).slice(0, plan.requestedClients);
                  return rows.some((row) => !observes.some((job) => {
                    const token = job.summary?.token_keepalive?.by_namespace?.[row.namespace];
                    return Number(token?.succeeded || 0) > 0 && Date.parse(token?.last_at || "") >= capacityTask.observeStartedAt!;
                  }));
                });
                const observationFailed = capacityTask.observeStartFailed || missingKeepalive;
				const isPassed = finalHasEvidence && !observationFailed && minReady >= capacityTask.target;
				setCapacityTask((prev) => prev ? {
					...prev,
					stage: isPassed || !finalHasEvidence || observationFailed ? "complete" : "failed",
                    observeStartFailed: observationFailed,
					observeRemainingSec: 0,
					finalReadyCount: finalHasEvidence ? minReady : undefined
				} : prev);
				setOnlineUsersPoints((prev) => [
					...prev.slice(-199),
					{ time: new Date().toLocaleTimeString(), online: wireGuardClientReadyCount, target: capacityTask.target }
				]);
				if (!finalHasEvidence) {
					message.warning("稳态保持期内未取到任何客户端就绪明细，缺证据无法判定；请检查 Agent 状态轮询是否持续中断（不代表被测节点未达标）。");
				} else if (observationFailed) {
					message.error(`稳态在线观测未启动，Token 续存与在线用户数均无有效证据，本次验收无法判定（不代表被测节点未达标）：稳态期内最低就绪 ${minReady}/${capacityTask.target} 个客户端。`);
				} else if (isPassed) {
					message.success(`最大在线用户数验收达标！在 ${totalHoldSec} 秒稳态保持期内，最低就绪保持 ${minReady}/${capacityTask.target} 个客户端在线且 Token 续存正常。`);
				} else {
					message.error(`最大在线用户数未达标：稳态保持期内最低就绪 ${minReady}/${capacityTask.target} 个客户端在线（要求 >= 目标值 ${capacityTask.target}）。`);
				}
			} else {
				setCapacityTask((prev) => prev ? { ...prev, observeRemainingSec: remaining } : prev);
			}
		}, 1000);
		return () => window.clearInterval(timer);
	}, [capacityTask, wireGuardClientReadyCount, wireGuardClientsJobs, model.wireguardClientSim.selectedAgentIds, model.wireguardClientSim.agentWeights]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "launching_business") return;
		const startKey = `${capacityTask.historyId || ""}:${capacityTask.target}:${capacityTask.metric}`;
		if (capacityBusinessStartedKeyRef.current === startKey) return;
		capacityBusinessStartedKeyRef.current = startKey;
		setCapacityTask((previous) => previous ? {
			...previous,
			stage: "waiting_business",
			stageStartedAt: Date.now(),
			stageWatchdogHandled: undefined,
			businessStartKey: startKey,
			businessStartedAt: Date.now()
		} : previous);
		void startWireGuardClientsBusiness({
			completionBehavior: "stay",
			historyId: capacityTask.historyId,
			capacity: {
				metric: capacityTask.metric === "concurrent_connections" ? "concurrent_connections" : "new_connections",
				clientCount: capacityTask.clientCount,
				connectionsPerClient: capacityTask.connectionsPerClient,
				totalConnections: capacityTask.metric === "concurrent_connections" ? capacityTask.target : undefined,
				targetRps: capacityTask.metric === "new_connections" ? capacityTask.target : undefined,
				dialRps: capacityTask.dialRps,
				durationSec: capacityTask.durationSec
			}
		}).then((started) => {
			if (!started) {
				setCapacityTask((previous) => previous && previous.businessStartKey === startKey
					? { ...previous, stage: "failed", stageWatchdogHandled: true }
					: previous);
			}
		}).catch((error) => {
			message.error(`业务压测启动失败：${error instanceof Error ? error.message : String(error)}`);
			setCapacityTask((previous) => previous && previous.businessStartKey === startKey
				? { ...previous, stage: "failed", stageWatchdogHandled: true }
				: previous);
		});
	}, [capacityTask, startWireGuardClientsBusiness]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "waiting_business") return;
		if (businessRunning || ["starting", "running", "stopping"].includes(businessPhase)) {
			if (!capacityTask.businessSeen) setCapacityTask((previous) => previous ? { ...previous, businessSeen: true } : previous);
			return;
		}
		if (!capacityTask.businessSeen) return;
		setCapacityTask((previous) => previous ? { ...previous, stage: businessPhase === "done" ? "complete" : "failed" } : previous);
	}, [businessPhase, businessRunning, capacityTask]);

	useEffect(() => {
				if (!capacityTask || capacityTask.stage !== "waiting_business" || capacityTask.businessSeen || capacityTask.stageWatchdogHandled) return;
		const timer = window.setTimeout(() => {
			setCapacityTask((previous) => previous && previous.historyId === capacityTask.historyId && !previous.businessSeen
						? { ...previous, stage: "failed", stageWatchdogHandled: true }
						: previous);
			message.error("业务压测启动后未进入运行状态，已终止本档验收；请检查客户端池、业务场景和 Agent 连接。");
		}, Math.max(30_000, Number(capacityTask.durationSec || 5) * 1000 + 30_000));
		return () => window.clearTimeout(timer);
	}, [capacityTask, businessPhase, businessRunning]);

        useEffect(() => {
                if (!capacityTask?.historyId) return;
                if (!["complete", "failed"].includes(capacityTask.stage)) return;
                // 峰值探测中每一档都会经过 complete/failed；这里必须只在整轮
                // 探测已经收尾时归档，否则监控会在档位切换时反复重启。
                if (capacityPeakProbe?.status === "launching" || capacityPeakProbe?.status === "awaiting") return;
                if (capacityPeakProbe && capacityPeakProbe.historyId && capacityPeakProbe.historyId !== capacityTask.historyId) return;
                if (activeHistoryIdRef.current !== capacityTask.historyId) return;
                finalizeMonitoringForWorkload(capacityTask.historyId).catch(() => undefined);
        }, [capacityPeakProbe?.historyId, capacityPeakProbe?.status, capacityTask?.historyId, capacityTask?.stage, activeHistoryIdRef, finalizeMonitoringForWorkload]);

  const [rbacModalState, setRbacModalState] = useState<{
    open: boolean;
    serverIp: string;
    serverPort?: number;
    username: string;
    allowedIps: string[];
    targetType?: string;
  }>({
    open: false,
    serverIp: "",
    serverPort: 10021,
    username: "",
    allowedIps: [],
    targetType: "业务服务"
  });

  useEffect(() => {
    return () => {
      if (keepaliveTimerRef.current) {
        window.clearInterval(keepaliveTimerRef.current);
        keepaliveTimerRef.current = null;
      }
    };
  }, []);

  const serverPort = model.tunnel.port || 10021;

  const previewCommand = useMemo(() => {
    // In auto mode the target is the selected Server Agent's address, not
    // whatever custom address was last typed into model.tunnel.server. Showing
    // the stale value here contradicted the node the run actually uses.
    const s =
      (model.tunnel.autoServerEnabled
        ? availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server
        : model.tunnel.server
      )?.trim() || "10.255.255.10";
    const p = model.tunnel.port || 10021;
    const d = durationSec;
    const par = parallel;
    const proto = protocol;
    const bw = proto === "udp" ? `${udpOfferMbps(perAgentTargetMbps)}M` : "";
    const extra = (model.tunnel.customArgs || "").trim();
    // 预览也不猜命名空间：真实 ns 由执行时按 Agent 存活池解析，取不到时显示占位符。
    const activeNs = wireGuardClientHealthRows.find((r) => r.ready)?.namespace || wireGuardClientHealthRows[0]?.namespace || "<就绪命名空间>";
    const base = `iperf3 -c ${s} -p ${p} -t ${d}${proto === "udp" ? ` -u -b ${bw}` : ""}${par > 1 && proto !== "udp" ? ` -P ${par}` : ""}${model.tunnel.reverse && proto !== "udp" ? " -R" : ""}${extra ? ` ${extra}` : ""}`;
    return remote ? `ip netns exec ${activeNs} ${base}` : base;
  }, [model.tunnel.server, model.tunnel.port, model.tunnel.autoServerEnabled, model.tunnel.serverAgentId, availableServerAgents, durationSec, parallel, protocol, perAgentTargetMbps, model.tunnel.customArgs, model.tunnel.reverse, remote, wireGuardClientHealthRows, model.wireguardClientSim.namespacePrefix]);

  const checkRbacPrerequisite = useCallback((): boolean => {
    const effectiveServer = (model.tunnel.autoServerEnabled
      ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
      : model.tunnel.server).trim();
    const effectivePort = model.tunnel.port || 10021;
    const allowedIps = contextStats?.allowedIps || [];

    // 若当前尚未登录建立虚拟隧道生成 AllowedIPs 路由表，不在此处静态阻断，交由建链阶段动态下发核验
    if (!allowedIps.length) {
      return true;
    }

    const rbac = checkIperfServerRbac({
      serverIp: effectiveServer,
      serverPort: effectivePort,
      allowedIps,
      username: effectiveUsername
    });

    if (!rbac.ok) {
      const diag = diagnoseTunnelConnectivity({
        serverIp: effectiveServer,
        serverPort: effectivePort,
        allowedIps,
        username: effectiveUsername,
        rawError: "未在虚拟隧道下发的 AllowedIPs 路由表中找到目标 IP"
      });
      setDiagnosticResult(diag);
      setDiagnosticModalOpen(true);
      setRbacModalState({
        open: true,
        serverIp: effectiveServer,
        serverPort: effectivePort,
        username: effectiveUsername,
        allowedIps: rbac.parsedAllowedIps,
        targetType: "iperf server"
      });
      return false;
    }
    return true;
  }, [availableServerAgents, contextStats, effectiveUsername, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId]);

  const probeServerConnectivity = useCallback(async (namespaceOverride?: string): Promise<TunnelDiagnosticResult> => {
    const effectiveServer = (model.tunnel.autoServerEnabled
      ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
      : model.tunnel.server).trim();
    const effectivePort = model.tunnel.port || 10021;
    const allowedIps = contextStats?.allowedIps || [];

    // 1. 基础配置校验
    if (!effectiveServer) {
      return diagnoseTunnelConnectivity({
        serverIp: "",
        serverPort: effectivePort,
        allowedIps,
        username: effectiveUsername,
        rawError: "未配置目标 Server IP"
      });
    }

    // 2. 如果环境中已存在 AllowedIPs，校验 RBAC 授权
    if (allowedIps.length > 0) {
      const rbac = checkIperfServerRbac({
        serverIp: effectiveServer,
        serverPort: effectivePort,
        allowedIps,
        username: effectiveUsername
      });
      if (!rbac.ok) {
        return diagnoseTunnelConnectivity({
          serverIp: effectiveServer,
          serverPort: effectivePort,
          allowedIps,
          username: effectiveUsername,
          rawError: "未在虚拟隧道下发的 AllowedIPs 路由表中找到目标 IP"
        });
      }
    }

    // 3. 确定执行探测的客户端 Agent
    const targetAgent = remote
      ? (onlineClients[0] || pressureTestAgents.find((a) => a.status === "online"))
      : (pressureTestAgents.find((a) => a.id === "local" || a.base_url?.includes("127.0.0.1") || a.status === "online") || {
          id: "local",
          base_url: "http://127.0.0.1:8787"
        });

    if (!targetAgent || !targetAgent.base_url) {
      return diagnoseTunnelConnectivity({
        serverIp: effectiveServer,
        serverPort: effectivePort,
        allowedIps,
        username: effectiveUsername,
        rawError: remote ? "未找到在线的客户端 Agent，请先在终端管理中连接 Agent。" : "本地 Agent 未就绪。"
      });
    }

    // 4. 发送轻量连通性探测 (1s)
    let probeError = "";
    try {
      let activeNs = namespaceOverride?.trim() || "";
      if (!activeNs && remote && fetchWireGuardPoolAssets) {
        const pools = await fetchWireGuardPoolAssets(targetAgent.base_url);
        for (const pool of pools.filter(isReusableWireGuardPool)) {
          const candidate = `${String(pool.namespace_prefix).trim()}-001`;
          try {
            const health = await proxyAgent(targetAgent.base_url, "/api/tunnel/handshake/probe", "POST", { namespace: candidate, server_ip: effectiveServer, server_port: effectivePort }, 20000) as { ok?: boolean };
            if (health?.ok === true) {
              activeNs = candidate;
              break;
            }
          } catch {
          }
        }
      }
      if (remote && !activeNs) {
        throw new Error("没有从执行端当前池状态确认任何可复用 namespace（历史 UI 健康记录不能证明该池仍存在或可达）。请先重新建立客户端池。");
      }
      // 4.1 隧道握手主动探测：配置齐全但对端数据面无应答时，iperf 探测
      // 只会白等 5s 超时再报 unable to connect to server。先探握手，把根因
      // 换成对端数据面无响应，并省掉这次注定失败的 iperf 探测。
      // 探测接口是新增的，旧版本 Agent 上会 404：探测调用本身出错时按降级
      // 处理，继续走原 iperf 探测，不因此判定失败。
      if (remote) {
        try {
          const hs = await proxyAgent(
            targetAgent.base_url,
            "/api/tunnel/handshake/probe",
            "POST",
            { namespace: activeNs, server_ip: effectiveServer },
            20000,
            `tunnel-hs-${targetAgent.id || targetAgent.base_url}-${effectiveServer}-${activeNs}`
          ) as { ok?: boolean; message?: string };
          if (hs?.ok === false) {
            return diagnoseTunnelConnectivity({
              serverIp: effectiveServer,
              serverPort: effectivePort,
              allowedIps,
              username: effectiveUsername,
              rawError: hs.message || "WireGuard 握手未建立，对端 SDP 数据面无响应"
            });
          }
        } catch {
          // 旧版本 Agent 没有握手探测接口，降级继续
        }
      }

      const probePayload = {
        server: effectiveServer,
        port: effectivePort,
        protocol: protocol,
        duration_sec: protocol === "udp" ? 2 : 1,
        parallel: 1,
        bandwidth: "1M",
        reverse: false,
        namespace: remote ? activeNs : undefined,
        custom_args: protocol === "udp" ? "-l 1280" : undefined
      };
      // 5s 超时最容易触发重试，而隧道探针重复启动会互相抢端口，按幂等键去重。
      const startRes = await proxyAgent(
        targetAgent.base_url,
        "/api/tunnel/iperf3/start",
        "POST",
        probePayload,
        5000,
        `tunnel-probe-${targetAgent.id || targetAgent.base_url}-${effectiveServer}-${effectivePort}-${protocol}-${activeNs || "default"}`
      ) as { job_id?: string; error?: string };
      if (!startRes?.job_id) {
        probeError = startRes?.error || "执行端未返回探测任务ID";
      } else {
        const jobId = startRes.job_id;
        let completed = false;
        // 轮询等待探测真正完成：1s 探测加上套接字响应，通常耗时 1.5~3s，最多等待 12 轮 (约 4.8s)
        for (let i = 0; i < 40; i++) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          try {
            const statusRes = await proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${jobId}/status?log_tail=30`, "GET", undefined, 3000) as { status?: string; error?: string; logs?: string; summary?: { error?: string }; iperf3_client_log?: string };
            if (statusRes?.status === "failed") {
              probeError = statusRes.error || statusRes.summary?.error || (statusRes.logs ? statusRes.logs.trim().split("\n").pop() : "") || "连接探测失败";
              completed = true;
              break;
            }
            if (statusRes?.status === "done") {
              if (statusRes.error || statusRes.summary?.error) {
                probeError = statusRes.error || statusRes.summary?.error || "连接探测失败";
              } else if (protocol === "udp" && !hasUdpReceiverProof(statusRes.iperf3_client_log)) {
                probeError = "UDP receiver reported zero or missing packets (no positive server-side sum_received proof)";
              } else {
                probeError = "";
              }
              completed = true;
              break;
            }
          } catch {
            // 继续轮询
          }
        }
        // 若超过等待时间仍未结束，主动调用 stop 并捕获最终状态/日志
        if (!completed) {
          try {
            await proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${jobId}/stop`, "POST");
            const finalRes = await proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${jobId}/status?log_tail=30`, "GET", undefined, 3000) as { status?: string; error?: string; logs?: string; summary?: { error?: string }; iperf3_client_log?: string };
            const finalError = finalRes?.error || finalRes?.summary?.error;
            const noUdpReceiverProof = protocol === "udp" && !hasUdpReceiverProof(finalRes?.iperf3_client_log);
            const finalLog = finalRes?.logs ? finalRes.logs.trim().split("\n").pop() : "";
            probeError = noUdpReceiverProof && (finalRes?.status === "stopped" || finalError === "stopped by user")
              ? `UDP preflight timed out after 16 seconds without positive server-side sum_received evidence; the probe was stopped for cleanup. Verify that the SDP policy permits UDP to ${effectiveServer}:${effectivePort}; TCP control reachability is not UDP data-plane proof.`
              : finalError || (protocol === "udp" && !hasUdpReceiverProof(finalRes?.iperf3_client_log) ? "UDP receiver reported zero or missing packets (no positive server-side sum_received proof)" : "") || finalLog || "Tunnel preflight timed out without a final receiver result";
          } catch {
            probeError = "连接探测超时：未在 16 秒内完成并收到服务端响应";
          }
        }
      }
    } catch (err: any) {
      probeError = err?.message || String(err);
    }

    return diagnoseTunnelConnectivity({
      serverIp: effectiveServer,
      serverPort: effectivePort,
      allowedIps,
      username: effectiveUsername,
      rawError: probeError
    });
  }, [availableServerAgents, contextStats?.allowedIps, effectiveUsername, fetchWireGuardPoolAssets, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId, onlineClients, pressureTestAgents, protocol, proxyAgent, remote]);

  const handleProbeServer = useCallback(async () => {
    setProbingServer(true);
    try {
      const diag = await probeServerConnectivity();
      setDiagnosticResult(diag);
      setDiagnosticModalOpen(true);
    } finally {
      setProbingServer(false);
    }
  }, [probeServerConnectivity]);

  const verifyIperfServerJob = useCallback(async (targetAgent: Agent, port: number, preferredJobIds: string[] = []): Promise<{ ok: boolean; job?: TunnelExecutionJob; error?: string; incompatibleJobIds?: string[] }> => {
    const trackedJobs = (tunnelServerJobsRef.current || []).filter((job) => job.agentId === targetAgent.id && job.port === port);
    const candidates = new Set<string>([
      ...preferredJobIds,
      ...(serverRunningInfo?.agentId === targetAgent.id && serverRunningInfo.port === port ? [serverRunningInfo.jobId] : []),
      ...trackedJobs.map((job) => job.jobId)
    ].filter(Boolean));
    let lastError = "";
    const incompatibleJobIds: string[] = [];
    try {
      const list = await proxyAgent(targetAgent.base_url, "/api/run/list", "GET", undefined, 10000);
      for (const jobId of runningTunnelServerJobIds(list)) candidates.add(jobId);
    } catch (error: any) {
      lastError = error?.message || String(error);
    }

    for (const jobId of candidates) {
      try {
        const status = await proxyAgent(
          targetAgent.base_url,
          `/api/tunnel/iperf3/${encodeURIComponent(jobId)}/status?log_tail=0`,
          "GET",
          undefined,
          10000
        ) as { status?: string; command?: string; started_at?: string; error?: string };
        if (!tunnelServerStatusMatchesPort(status, port, targetAgent.host || "")) {
          if (tunnelServerStatusMatchesPort(status, port)) incompatibleJobIds.push(jobId);
          lastError = `${jobId}: status=${status?.status || "unknown"}, command=${status?.command || "missing"}`;
          continue;
        }
        const verifiedJob: TunnelExecutionJob = {
          kind: "tunnel",
          agentId: targetAgent.id,
          label: `${agentName(targetAgent)} Server`,
          baseUrl: targetAgent.base_url,
          jobId,
          port,
          status: "running",
          startedAt: status.started_at || new Date().toISOString(),
          localStartedAtMs: Date.now(),
          command: status.command
        };
        tunnelServerJobsRef.current = [
          verifiedJob,
          ...(tunnelServerJobsRef.current || []).filter((job) => !(job.agentId === targetAgent.id && job.port === port))
        ];
        setServerRunningInfo({
          agentLabel: agentName(targetAgent),
          agentId: targetAgent.id,
          baseUrl: targetAgent.base_url,
          jobId,
          port,
          startedAt: new Date().toLocaleTimeString()
        });
        return { ok: true, job: verifiedJob };
      } catch (error: any) {
        lastError = error?.message || String(error);
      }
    }

    tunnelServerJobsRef.current = (tunnelServerJobsRef.current || []).filter((job) => !(job.agentId === targetAgent.id && job.port === port));
    setServerRunningInfo((current) => current?.agentId === targetAgent.id && current.port === port ? null : current);
    return { ok: false, error: lastError || `No running iperf3 server job found for port ${port}`, incompatibleJobIds };
  }, [proxyAgent, serverRunningInfo, setServerRunningInfo, tunnelServerJobsRef]);

  const ensureIperfServer = useCallback(async (targetAgent: Agent, port: number): Promise<{ ok: boolean; error?: string }> => {
    const preferredJobId = serverRunningInfo?.agentId === targetAgent.id && serverRunningInfo.port === port
      ? serverRunningInfo.jobId
      : "";
    const existing = await verifyIperfServerJob(targetAgent, port, preferredJobId ? [preferredJobId] : []);
    if (existing.ok) return { ok: true };

    try {
      for (const jobId of existing.incompatibleJobIds || []) {
        await proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${encodeURIComponent(jobId)}/stop`, "POST", undefined, 10000);
      }
      const started = await proxyAgent(targetAgent.base_url, "/api/tunnel/iperf3/server/start", "POST", { port, bind_address: targetAgent.host || undefined }, 15000) as { job_id?: string; status?: string; error?: string };
      if (!started?.job_id) {
        return { ok: false, error: started?.error || `Agent returned no iperf3 server job id for port ${port}` };
      }
      const verified = await verifyIperfServerJob(targetAgent, port, [started.job_id]);
      if (verified.ok) return { ok: true };
      return { ok: false, error: `Server start returned ${started.job_id}, but live status did not confirm a running listener on port ${port}: ${verified.error || "status/command mismatch"}` };
    } catch (error: any) {
      const startError = error?.message || String(error);
      if (/409|already leased|already running|address already in use/i.test(startError)) {
        const recovered = await verifyIperfServerJob(targetAgent, port);
        if (recovered.ok) return { ok: true };
        return { ok: false, error: `Server start conflicted but no live job on port ${port} could be verified. Start error: ${startError}. Live check: ${recovered.error || "not found"}` };
      }
      return { ok: false, error: `Failed to start iperf3 server on ${agentName(targetAgent)}:${port}: ${startError}` };
    }
  }, [proxyAgent, serverRunningInfo, verifyIperfServerJob]);

  const handleStartIperfServer = useCallback(async () => {
    setStartingServer(true);
    try {
      const port = model.tunnel.port || 10021;
      const isAuto = model.tunnel.autoServerEnabled;
      const effectiveServer = (isAuto
        ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
        : model.tunnel.server).trim();

      // 确定下发启动指令的目标 Server Agent
      let targetAgent = isAuto
        ? availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId && a.status === "online")
        : undefined;
      if (!targetAgent && effectiveServer) {
        targetAgent = matchServerAgent(effectiveServer);
      }
      if (!targetAgent) {
        message.warning(`未找到与 Server 地址【${effectiveServer || "未指定"}】匹配的在线 Agent。如果是外部独立业务机，请确保其已在对应端口手动启动 iperf3 服务。`);
        return;
      }
      if (!targetAgent.base_url) {
        message.error("目标 Server Agent 缺少通信地址，请在终端管理中确认 Agent 在线");
        return;
      }
      const result = await ensureIperfServer(targetAgent, port);
      if (!result.ok) message.error(result.error || `Failed to verify iperf3 server on port ${port}`);
    } finally {
      setStartingServer(false);
    }
  }, [availableServerAgents, matchServerAgent, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId, ensureIperfServer]);

  const sendRateMbpsText = protocol === "udp" ? `${udpOfferMbps(perAgentTargetMbps)} Mbps` : `${perAgentTargetMbps} Mbps`;
  let tunnelPortAllocationError = "";
  try { allocateTunnelServerPorts(model.tunnel.port, model.tunnel.additionalServerPorts, remote ? clientIds.length : 1); }
  catch (error) { tunnelPortAllocationError = (error as Error).message; }
  const readiness = [
    ...(remote && clientIds.length > 1 ? [{ label: "接收端口分配", ok: !tunnelPortAllocationError, detail: tunnelPortAllocationError || [model.tunnel.port, ...(model.tunnel.additionalServerPorts || [])].slice(0, clientIds.length).join(", ") }] : []),
    {
      label: "执行端环境",
      ok: remote ? onlineClients.length > 0 && onlineClients.length === clientIds.length : true,
      detail: remote
        ? (onlineClients.length ? `已就绪（${onlineClients.map(agentName).join(", ")}）` : "未找到在线的客户端 Agent")
        : "本机环境就绪"
    },
    {
      label: "目标服务",
      ok: Boolean(model.tunnel.autoServerEnabled ? model.tunnel.serverAgentId : customServer),
      detail: model.tunnel.autoServerEnabled
        ? (model.tunnel.serverAgentId ? `使用已有 Agent 自动启动 Server (端口 ${serverPort})` : "请在测试路径中选择 Server Agent")
        : (customServer ? `${customServer}:${serverPort}` : "请填写隧道内可达的 iperf3 Server 地址")
    },
    {
      label: "测量口径",
      ok: true,
      detail: acceptanceMode === "peak"
        ? `${protocol.toUpperCase()} 接收侧峰值探测，当前档 ${activeTargetMbps} Mbps，稳定采样 ${durationSec}s${executionAgentCount > 1 ? `，${executionAgentCount} 个执行端各发约 ${sendRateMbpsText}` : ""}`
        : `${protocol.toUpperCase()} 接收侧保证线 ${targetMbps} Mbps，稳定采样 ${durationSec}s${executionAgentCount > 1 ? `，${executionAgentCount} 个执行端各发约 ${sendRateMbpsText}` : ""}`
    }
  ];
  const peakProbeActive = acceptanceMode === "peak" && (peakProbe?.status === "launching" || peakProbe?.status === "awaiting");
  const canStart = !tunnelRunning && !pipelineRunning && !probingServer && !peakProbeActive && readiness.every((item) => item.ok);
  const capacityPeakProbeActive = capacityPeakMode === "peak"
    && (capacityPeakProbe?.status === "launching" || capacityPeakProbe?.status === "awaiting");

  const patchTunnel = (next: Partial<TunnelTestConfig>) => {
    const tunnel = { ...model.tunnel, ...next };
    const run = { ...model.run };
    if (Object.prototype.hasOwnProperty.call(next, "controllerHost") && tunnel.controllerHost?.trim()) {
      run.host = tunnel.controllerHost.trim();
    }
    if (Object.prototype.hasOwnProperty.call(next, "controllerPort") && tunnel.controllerPort) {
      run.port = tunnel.controllerPort;
    }
    patchModel({
      ...model,
      specification: { ...model.specification, profileId, tunnelTargetMbps: targetMbps },
      tunnel,
      run
    });
  };

  const buildTunnelConfig = useCallback((totalTargetMbps: number, namespaceOverride?: string): TunnelTestConfig => {
    const isAuto = Boolean(model.tunnel.autoServerEnabled);
    // 不猜命名空间：poolScopedNamespacePrefix 给每池加了 jobID 哈希后缀，
    // `${prefix}-001` 几乎必然指向不存在的 ns 且会作为 namespace 下发压过
    // startTunnelTest 内按 Agent 存活池解析的正确路径。取不到就留空，交给下游查。
    const activeNamespace = namespaceOverride
      || wireGuardClientHealthRows.find((r) => r.ready)?.namespace
      || wireGuardClientHealthRows[0]?.namespace
      || undefined;
    let customArgs = model.tunnel.customArgs?.trim() || "";
    if (protocol === "udp" && !customArgs.includes("-l") && !customArgs.includes("--length")) {
      customArgs = customArgs ? `${customArgs} -l 1280` : "-l 1280";
    }
    return {
      ...model.tunnel,
      enabled: true,
      autoServerEnabled: isAuto,
      serverAgentId: isAuto ? model.tunnel.serverAgentId : "",
      server: isAuto ? model.tunnel.server : customServer,
      port: model.tunnel.port || 10021,
      protocol,
      durationSec,
      parallel: protocol === "udp" ? 1 : parallel,
      bandwidth: protocol === "udp" ? `${udpOfferMbps(totalTargetMbps / Math.max(1, executionAgentCount))}M` : model.tunnel.bandwidth,
      reverse: protocol === "udp" ? false : Boolean(model.tunnel.reverse),
      clientAgentIds: clientIds,
      customArgs: customArgs || undefined,
      namespace: activeNamespace
    };
  }, [clientIds, customServer, durationSec, executionAgentCount, model.tunnel, model.wireguardClientSim.namespacePrefix, parallel, protocol, remote, wireGuardClientHealthRows]);

  const prepareTunnelEnvironment = useCallback(async (): Promise<{ ok: boolean; namespace?: string; error?: string }> => {
    setPipelineRunning(true);
    setPipelineStartedAtMs(Date.now());
    try {
      const isCustom = !model.tunnel.autoServerEnabled;
      const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();
      const effectivePort = model.tunnel.port || 10021;

      // 阶段一：给 Agent 下发指令启动 iperf server 服务（容错 409 already leased / already running）
      // 自定义 Server 模式下 iperf3 server 是外部已存在的服务（如被测端 192.168.91.243:10021），
      // 不是平台纳管的 Agent。此时绝不能再去“找 Agent 启动 server”，否则必然因匹配不到
      // 注册 Agent 而报“未找到与 <ip> 匹配的在线 Agent”。可达性已由 probeServerConnectivity 预检负责。
      const shouldManageServer = model.tunnel.autoServerEnabled;
      setPipelineStage(shouldManageServer ? "阶段 1/4: 校验 iperf server 实时任务并按需启动..." : "阶段 1/4: 复用已运行的 iperf server 服务...");
      if (shouldManageServer) {
        let serverTarget = model.tunnel.autoServerEnabled
          ? availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId && a.status === "online")
          : undefined;
        if (!serverTarget && effectiveServer) {
          serverTarget = matchServerAgent(effectiveServer);
        }
        if (!serverTarget || !serverTarget.base_url) {
          return { ok: false, error: `未找到与 ${effectiveServer || "iperf3 Server"} 匹配的在线 Agent，无法在 ${effectivePort} 端口启动 iperf3 服务` };
        }
        const serverResult = await ensureIperfServer(serverTarget, effectivePort);
        if (!serverResult.ok) return { ok: false, error: serverResult.error || `Unable to verify iperf3 server on ${effectiveServer}:${effectivePort}` };
      }

      // 阶段二：重新请求控制层接口登录并拉取最新 AllowedIPs 报文
      setPipelineStage("阶段 2/4: 重新请求控制层接口登录并拉取最新 AllowedIPs 策略...");
let contextCsvOverride: string | undefined;
      if (effectiveUsername) {
        const effectiveCsv = getEffectiveCsvInput ? getEffectiveCsvInput() : { content: "", path: "" };
        if (shouldOverrideContextAccount({ effectiveUsername, content: effectiveCsv.content, path: effectiveCsv.path })) {
          // 账号不在用户池里：只给本次上下文生成临时补一行账号，不再替换全局 CSV 缓存。
          contextCsvOverride = `username,password\n${effectiveUsername},${effectivePassword || "123456"}\n`;
        }
      }
      if (setWireGuardContextTarget) {
        setWireGuardContextTarget(1);
      }

      let latestContextContent: string | undefined = model.business.contextContent;
      let latestContextUpdatedAt: string | undefined = model.business.contextUpdatedAt;
      let latestAllowedIps: string[] = contextStats?.allowedIps?.length
        ? contextStats.allowedIps
        : (latestContextContent ? summarizeWireGuardContextContent(latestContextContent).allowedIps : []);
      // Reuse a healthy pool before regenerating a context.
      let activeNamespace: string | undefined;
      let observedPools: Array<{ clients_job_id?: string; alive_clients?: unknown; ready_clients?: unknown; expired?: boolean; namespace_prefix?: unknown }> = [];
      const reuseBaseUrl = onlineClients[0]?.base_url || pressureTestAgents.find((agent) => agent.id === clientIds[0])?.base_url || "";
      if (remote && reuseBaseUrl && fetchWireGuardPoolAssets) {
        try {
          const pools = await fetchWireGuardPoolAssets(reuseBaseUrl);
          observedPools = pools;
          const alivePools = pools
            .filter(isReusableWireGuardPool)
            .sort((a, b) => String(b.last_used_at || b.created_at || "").localeCompare(String(a.last_used_at || a.created_at || "")));
          for (const pool of alivePools.slice(0, 4)) {
            const ns = String(pool.namespace_prefix) + "-001";
            try {
              const hs = await proxyAgent(reuseBaseUrl, "/api/tunnel/handshake/probe", "POST", { namespace: ns, server_ip: effectiveServer, server_port: effectivePort }, 20000) as { ok?: boolean };
              if (hs?.ok === true) {
                activeNamespace = ns;
                message.info(`Reusing healthy client pool ${String(pool.namespace_prefix)}`);
                break;
              }
            } catch {}
          }
        } catch {}
      }
      if (generateWireGuardContexts && !activeNamespace) {
        try {
          // 显式传目标数：setWireGuardContextTarget 是 React state，紧接着调用会读到旧值。
const genRes = await generateWireGuardContexts(1, contextCsvOverride ? { csvOverride: contextCsvOverride } : undefined);
          if (genRes?.ok && genRes?.contextContent) {
            latestContextContent = genRes.contextContent;
            latestContextUpdatedAt = new Date().toISOString();
            const newStats = summarizeWireGuardContextContent(genRes.contextContent);
            latestAllowedIps = newStats.allowedIps;
          } else if (latestContextContent && summarizeWireGuardContextContent(latestContextContent).rows > 0) {
            // 已有可用上下文，刷新未成功时平滑降级复用，避免打断链路
            if (!latestAllowedIps.length) {
              latestAllowedIps = summarizeWireGuardContextContent(latestContextContent).allowedIps;
            }
            message.info("已平滑复用现有缓存的客户端隧道配置与 AllowedIPs 策略");
          } else if (genRes?.error) {
            message.warning(`请求控制层刷新上下文提示: ${genRes.error}，将尝试使用已有配置`);
          }
        } catch (genErr: any) {
          if (latestContextContent && summarizeWireGuardContextContent(latestContextContent).rows > 0) {
            if (!latestAllowedIps.length) {
              latestAllowedIps = summarizeWireGuardContextContent(latestContextContent).allowedIps;
            }
            message.info("已平滑复用现有缓存的客户端隧道配置");
          } else if (!latestAllowedIps.length) {
            message.warning(`刷新上下文异常: ${genErr?.message || String(genErr)}`);
          }
        }
      }

      // 阶段三：从最新接口返回报文中动态核验 RBAC (AllowedIPs)
      setPipelineStage("阶段 3/4: 动态核验控制器下发的 AllowedIPs 路由授权...");
      if (latestAllowedIps.length > 0 && effectiveServer) {
        const rbac = checkIperfServerRbac({
          serverIp: effectiveServer,
          serverPort: effectivePort,
          allowedIps: latestAllowedIps,
          username: effectiveUsername
        });
        if (!rbac.ok) {
          const diag = diagnoseTunnelConnectivity({
            serverIp: effectiveServer,
            serverPort: effectivePort,
            allowedIps: latestAllowedIps,
            username: effectiveUsername,
            rawError: `控制器接口返回报文中未包含目标 Server (${effectiveServer}:${effectivePort})，RBAC 未授权放行流量`
          });
          setDiagnosticResult(diag);
          setDiagnosticModalOpen(true);
          setRbacModalState({
            open: true,
            serverIp: effectiveServer,
            serverPort: effectivePort,
            username: effectiveUsername,
            allowedIps: rbac.parsedAllowedIps
          });
          return { ok: false, error: `RBAC 鉴权未通过: 控制器下发的 AllowedIPs 路由表中未包含目标 iperf server (${effectiveServer}:${effectivePort})，请前往管理控制台为账号【${effectiveUsername}】授权` };
        }
      }

      // 阶段四：重新建立虚拟隧道（创建 WireGuard 命名空间客户端）并启动 20s refreshToken 续存保活
      if (remote) {
        setPipelineStage("阶段 4/4: 创建 WireGuard 客户端建立虚拟隧道并启动 20s Token 续存...");
        // 优先使用在线 Agent：配置里的 id 可能因为 Agent 重装后 id 变化而已失效，
        // 直接派发到不存在的 id 会导致任务永远不完成、隧道永远不就绪。
        const selectedAgentId = onlineClients[0]?.id || clientIds[0];
        const selectedAgentExists = pressureTestAgents.some((agent) => agent.id === selectedAgentId);
        if (clientIds.length > 0 && !selectedAgentExists) {
          return { ok: false, error: `选择的执行端 Agent 已失效（${selectedAgentId}），可能因 Agent 重装导致 ID 变化或节点已从终端管理移除。请重新选择在线 Agent 后再试。` };
        }
        if (clientIds.length > 0 && selectedAgentExists && !onlineClients.length) {
          return { ok: false, error: `选择的执行端 Agent 当前离线（${selectedAgentId}），请刷新终端管理确认节点在线，或改选其他在线 Agent。` };
        }
        patchModel({
          ...model,
          wireguardClientSim: {
            ...model.wireguardClientSim,
            enabled: true,
            clientCount: 1,
            tokenRefreshSec: 20, // 维持客户端在线，每 20s 请求 refreshToken 续存 token
            selectedAgentIds: selectedAgentId ? [selectedAgentId] : model.wireguardClientSim.selectedAgentIds
          }
        });

        // 阶段四启动来源：优先用未过期的缓存上下文，缺失时回退流式流水上线（冷启动也能建链）。
        const tunnelPoolMode = resolveWireGuardPoolStartMode({
          contextUsable: isWireGuardContextUsable({
            content: latestContextContent,
            updatedAt: latestContextUpdatedAt,
            requiredRows: 1,
                }),
          streamingScenarioId: streamingFallbackScenarioId
        });
        if (!activeNamespace && tunnelPoolMode === "blocked") {
          return { ok: false, error: "缓存上下文不可用，且无法回退流式上线（需要含登录/策略步骤的控制层场景，公钥策略需为“按用户/devId生成”），无法创建 WireGuard 隧道。请先生成上下文或修正配置后重试。" };
        }
        if (!activeNamespace && tunnelPoolMode === "streaming") {
          message.info(`未发现可用的用户上下文，改用流式流水上线（场景「${streamingFallbackScenario?.name || streamingFallbackScenarioId}」）建立 WireGuard 隧道`);
        }

        if (!activeNamespace) {
        if (remote && reuseBaseUrl) {
          for (const pool of observedPools.filter(isStaleWireGuardPool)) {
            const jobId = String(pool.clients_job_id);
            try {
              const cleanup = await proxyAgent(reuseBaseUrl, `/api/wireguard/clients/${encodeURIComponent(jobId)}/cleanup`, "POST", {}, 20000) as { ok?: boolean; status?: string };
              if (cleanup?.ok !== true && cleanup?.status !== "cleanup_done") {
                return { ok: false, error: `旧客户端池 ${jobId} 未就绪且清理未确认；为避免同一 WireGuard peer/address 被多个 namespace 同时占用，已阻止创建重复池。` };
              }
            } catch (cleanupError: any) {
              return { ok: false, error: `旧客户端池 ${jobId} 未就绪且清理失败；为避免重复 WireGuard peer/address 冲突，已阻止创建新池：${cleanupError?.message || String(cleanupError)}` };
            }
          }
        }
        const priorClientJobIds = new Set((wireGuardClientsJobsRef?.current || []).map((job) => job.jobId));
        const clientStarted = await startWireGuardClients({
          forceEnable: true,
          clientCount: 1,
          selectedAgentIds: selectedAgentId ? [selectedAgentId] : undefined,
          tokenRefreshSec: 20,
          ...(tunnelPoolMode === "context"
            ? { contextContent: latestContextContent, contextUpdatedAt: latestContextUpdatedAt }
            : { scenarioId: streamingFallbackScenarioId }),
          holdMonitoring: false
        });
        if (!clientStarted && !wireGuardClientsRunning) {
          return { ok: false, error: "启动 WireGuard 虚拟隧道创建失败，请检查客户端 Agent 状态" };
        }

        // 轮询等待客户端隧道建立就绪 (流式上线要等控制层登录换策略，放宽到 60s)
        const maxWaitMs = tunnelPoolMode === "streaming" ? 60000 : 25000;
        const startWait = Date.now();
        let tunnelReady = false;
        let lastDataPlaneProbeAt = 0;
        while (Date.now() - startWait < maxWaitMs) {
          await new Promise((r) => setTimeout(r, 600));
          const waitedSec = Math.floor((Date.now() - startWait) / 1000);
          setPipelineStage(`阶段 4/4: 创建 WireGuard 客户端建立虚拟隧道并启动 20s Token 续存...（已等待 ${waitedSec}s / 最长 ${Math.round(maxWaitMs / 1000)}s）`);
          const currentJobs = (wireGuardClientsJobsRef?.current || []).filter((job) => (!selectedAgentId || job.agentId === selectedAgentId) && !priorClientJobIds.has(job.jobId));
          if (currentJobs.some((j) => j.status === "failed")) {
            return { ok: false, error: "WireGuard 虚拟隧道创建失败，请查看客户端专项日志" };
          }
          // Agent 掉线/失效时任务永远不会完成，立刻中止并给出可读原因，避免干等超时。
          if (currentJobs.some((j) => /not connected|无法从执行端确认任务状态|节点已离线|agent not found/i.test(j.error || ""))) {
            return { ok: false, error: "创建 WireGuard 客户端失败：执行端 Agent 已掉线或失效（重装后 ID 变化也会导致失效）。请刷新终端管理确认节点在线，并重新选择在线 Agent 后重试。" };
          }
          const readyNamespaces = await Promise.all(currentJobs.map(async (job) => {
            try {
              const status = await proxyAgent(job.baseUrl, `/api/wireguard/clients/${encodeURIComponent(job.jobId)}/status?log_tail=0`, "GET", undefined, 10000);
              const readyNamespace = readyWireGuardNamespace(status);
              if (readyNamespace) return readyNamespace;
              const currentNamespace = wireGuardNamespaceFromStatus(status);
              if (!currentNamespace || Date.now() - lastDataPlaneProbeAt < 3000) return undefined;
              lastDataPlaneProbeAt = Date.now();
              const probe = await proxyAgent(job.baseUrl, "/api/tunnel/handshake/probe", "POST", { namespace: currentNamespace, server_ip: effectiveServer, server_port: effectivePort }, 10000) as { ok?: boolean };
              return probe?.ok === true ? currentNamespace : undefined;
            } catch {
              return undefined;
            }
          }));
          activeNamespace = readyNamespaces.find((namespace): namespace is string => Boolean(namespace)) || "";
          if (activeNamespace) {
            tunnelReady = true;
            break;
          }
        }
        if (!tunnelReady) {
          return { ok: false, error: `WireGuard 客户端隧道未在 ${Math.round(maxWaitMs / 1000)} 秒内就绪，请查看客户端专项日志确认登录与策略是否下发成功` };
        }

        // 只传真实存在的就绪命名空间。旧的 `${prefix}-001` 猜名兜底在
        // poolScopedNamespacePrefix（每池加 jobID 哈希后缀）之后必然指向不存在的
        // 命名空间，且会作为 override 压过 startTunnelTest 内按 target 的正确解析。
        // 取不到就留空，由下游按执行端匹配真实命名空间，或给出可诊断的阻断提示。
        if (!activeNamespace) {
          return { ok: false, error: "WireGuard 客户端任务已结束，但执行端健康状态未证明任何可用 namespace；拒绝用历史健康行继续启动吞吐测试。请查看客户端专项日志与执行端路由诊断。" };
        }
      }

        // 启动/确保 Token 续存机制运行 (每 20s 请求 refreshToken)
        try {
          if (startWireGuardObserve) {
            await startWireGuardObserve();
          }
        } catch {
          // 容错
        }
        setKeepaliveTick({ active: true, lastRefreshAt: new Date().toLocaleTimeString() });

        if (keepaliveTimerRef.current) {
          window.clearInterval(keepaliveTimerRef.current);
        }
        keepaliveTimerRef.current = window.setInterval(() => {
          setKeepaliveTick({ active: true, lastRefreshAt: new Date().toLocaleTimeString() });
        }, 20000);
      }

      return { ok: true, namespace: activeNamespace };
    } finally {
      setPipelineRunning(false);
      setPipelineStage("");
      setPipelineStartedAtMs(null);
    }
  }, [availableServerAgents, clientIds, contextStats?.allowedIps, effectivePassword, effectiveUsername, fetchWireGuardPoolAssets, generateWireGuardContexts, getEffectiveCsvInput, matchServerAgent, model, onlineClients, patchModel, pressureTestAgents, proxyAgent, remote, ensureIperfServer, setCsvContent, setWireGuardContextTarget, startWireGuardClients, startWireGuardObserve, streamingFallbackScenario, streamingFallbackScenarioId, wireGuardClientHealthRows, wireGuardClientReadyCount, wireGuardClientsPhase, wireGuardClientsRunning]);

  const startAcceptance = async () => {
    if (!checkRbacPrerequisite()) return;

    const prep = await prepareTunnelEnvironment();
    if (!prep.ok) {
      if (prep.error) message.error(prep.error);
      return;
    }

    const isCustom = !model.tunnel.autoServerEnabled;
    const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();

    // 自定义 Server 模式或 UDP 模式下预检连通性
    if (effectiveServer) {
      setProbingServer(true);
      try {
        const preflight = await probeServerConnectivity(prep.namespace);
        if (preflight.category !== "ok") {
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          message.error(`连通性预检未通过，已阻止启动正式验收: ${preflight.title}${preflight.summary ? `，${preflight.summary}` : ""}`);
          return;
        }
        } catch (error: any) {
          const preflight = diagnoseTunnelConnectivity({ serverIp: effectiveServer, serverPort: model.tunnel.port || 10021, allowedIps: contextStats?.allowedIps || [], username: effectiveUsername, rawError: error?.message || "连通性预检异常" });
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          message.error("连通性预检异常，已阻止启动正式验收");
          return;
      } finally {
        setProbingServer(false);
      }
    }

    const nextTunnel = buildTunnelConfig(targetMbps, prep.namespace);
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: targetMbps }, tunnel: nextTunnel });
    await startTunnelTest(nextTunnel, { completionBehavior: "stay", blackholeRunId: "accept-" + Date.now() });
  };

  const launchPeakStep = useCallback(async (nextTargetMbps: number, namespaceOverride?: string, historyId?: string) => {
    const nextTunnel = buildTunnelConfig(nextTargetMbps, namespaceOverride);
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: targetMbps }, tunnel: nextTunnel });
    const started = await startTunnelTest(nextTunnel, { completionBehavior: "stay", historyId, holdMonitoring: true, blackholeRunId: historyId || ("peak-" + Date.now()) });
    setPeakProbe((previous) => {
      if (!previous || previous.currentTargetMbps !== nextTargetMbps || previous.status !== "launching") return previous;
      return started
        ? { ...previous, status: "awaiting", explanation: `正在以 ${nextTargetMbps} Mbps 目标吞吐稳定采样。` }
        : { ...previous, status: "inconclusive", explanation: `无法启动 ${nextTargetMbps} Mbps 探测档。` };
    });
    if (!started && historyId) {
      finalizeMonitoringForWorkload(historyId).catch(() => undefined);
    }
  }, [buildTunnelConfig, finalizeMonitoringForWorkload, model, patchModel, profileId, startTunnelTest, targetMbps]);

  const startPeakProbe = async () => {
    if (!checkRbacPrerequisite()) return;

    const prep = await prepareTunnelEnvironment();
    if (!prep.ok) {
      if (prep.error) message.error(prep.error);
      return;
    }

    const isCustom = !model.tunnel.autoServerEnabled;
    const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();

    if (effectiveServer) {
      setProbingServer(true);
      try {
        const preflight = await probeServerConnectivity(prep.namespace);
        if (preflight.category !== "ok") {
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          message.error(`连通性预检未通过，已阻止启动正式验收: ${preflight.title}${preflight.summary ? `，${preflight.summary}` : ""}`);
          return;
        }
        } catch (error: any) {
          const preflight = diagnoseTunnelConnectivity({ serverIp: effectiveServer, serverPort: model.tunnel.port || 10021, allowedIps: contextStats?.allowedIps || [], username: effectiveUsername, rawError: error?.message || "连通性预检异常" });
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          message.error("连通性预检异常，已阻止启动正式验收");
          return;
      } finally {
        setProbingServer(false);
      }
    }

    const peakHistoryId = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
    const tunnelBounds = resolvePeakProbeBounds({
      starting: targetMbps,
      configuredCeiling: peakCeilingMbps,
      resolution: peakResolutionMbps
    });
    const initial: PeakProbeState = {
      status: "launching",
      currentTargetMbps: tunnelBounds.starting,
      ceilingMbps: tunnelBounds.ceiling,
      resolutionMbps: tunnelBounds.resolution,
      records: [],
      explanation: `起始档 ${tunnelBounds.starting} Mbps，有效上限 ${tunnelBounds.ceiling} Mbps，收敛分辨率 ${tunnelBounds.resolution} Mbps；档位按每档结果动态二分生成。`,
      historyId: peakHistoryId
    };
    setPeakProbe(initial);
    await launchPeakStep(initial.currentTargetMbps, prep.namespace, peakHistoryId);
  };

	const startCapacityAcceptance = async (override?: { target?: number; probe?: boolean }) => {
        if (poolVerificationRunning) return;
        const verifiedPoolReady: Record<string, number> = {};
		if (!selectedCapacityMetric) {
			message.warning("请选择要验收的容量指标");
			return;
		}
		const unready = capacityReadiness.find((item) => !item.ok);
		if (unready) {
			message.warning(`前置条件未就绪: 【${unready.label}】${unready.detail}`);
			return;
		}

		// 池子是 Agent 侧持久化的资产：换一个会话/刷新页面后，本页内存里没有
		// 池任务，若不先从 Agent 把还活着的池 discover 回来，复用/增量扩容
		// 判定就会误以为「没有池」而整池重建。
	if (reuseExistingPool) {
        setPoolVerificationRunning(true);
		try {
			const recovered = await discoverWireGuardPoolJobs?.();
				if (recovered > 0) {
					message.info(`已从 Agent 恢复 ${recovered} 个存活的客户端池，将优先复用而非重建`);
				}
                if ((wireGuardClientsJobsRef.current || []).some((job) => (model.wireguardClientSim.selectedAgentIds || []).includes(job.agentId))) {
                  message.info("正在核验现有客户端池的完整就绪状态");
                  if (!await startWireGuardObserve({ quiet: true, waitForHealth: true, onReadyCounts: (counts) => Object.assign(verifiedPoolReady, counts) })) { throw new Error("现有客户端池观测未启动"); }
                }
			} catch (error) {
                message.error(`客户端池核验失败，已停止任务分配：${(error as Error).message}`);
                return;
            } finally {
                setPoolVerificationRunning(false);
			}
		}

		const mockScenarioId = "capacity-mock-scenario";
		const mockIfaceId = "capacity-mock-iface";
		let currentInterfaces = [...model.business.interfaces];
		let currentScenarios = [...model.business.scenarios];

		// 若为并发连接或新建连接，执行目标服务就绪与前置 RBAC 授权核验
		if (selectedCapacityMetric !== "online_users") {
			if (capacityTargetMode === "mock") {
				if (!targetMockAgent || !targetMockAgent.base_url) {
					message.error("未找到可用的 Mock 服务端 Agent，请先连接或配置 Agent。");
					return;
				}
				const mockHost = targetMockAgent.host || "127.0.0.1";
				const mockPort = mockServerPort || 10022;
				if (servicePortsConflict) {
					message.error(`Mock 监听端口与 iperf 吞吐端口同为 ${servicePorts.iperfPort}，同一台 Agent 上两个服务会互相抢端口，请先把两端拆开再执行。`);
					return;
				}
				// 只判"不冲突"不够：10022/10027 既不冲突也都错，RBAC 会把回程包 DROP 掉，
				// iperf3 表现为 cookie 失败，看起来像隧道故障。这里硬性拦在起压之前。
				const strictPorts = assertAcceptanceServicePorts(model.tunnel.port || 0, mockPort);
				if (!strictPorts.contractCompliant) {
					message.error(`端口不符合验收契约：${strictPorts.problems.join("；")}`);
					return;
				}
				try {
					const mockRes = await proxyAgent(targetMockAgent.base_url, "/api/mock/start", "POST", {
						port: mockPort,
						protocol: "http"
					}) as { running?: boolean; error?: string };
					if (mockRes && mockRes.running === false) {
						throw new Error(mockRes.error || "Mock 服务未进入运行状态");
					}
				} catch (err: any) {
					const detail = err?.message || String(err);
					message.error(`Mock 服务启动失败（${mockHost}:${mockPort}）：${detail}。该端口可能被其他进程占用，请释放端口或更换 Mock 监听端口后重试。`);
					return;
				}

				const allowedIps = contextStats?.allowedIps || [];
				if (allowedIps.length > 0) {
					const rbac = checkTargetRbac({
						target: `http://${mockHost}:${mockPort}/test`,
						allowedIps,
						username: effectiveUsername,
						targetName: `Mock 服务 (${mockHost}:${mockPort})`
					});
					if (!rbac.ok) {
						setRbacModalState({
							open: true,
							serverIp: rbac.serverIp,
							serverPort: rbac.serverPort,
							username: effectiveUsername,
							allowedIps: rbac.parsedAllowedIps,
							targetType: `Mock 服务 (${mockHost}:${mockPort})`
						});
						return;
					}
				}

				// 自动注入/更新 Mock 业务接口与场景
				const ifaceIdx = currentInterfaces.findIndex((i) => i.id === mockIfaceId);
				const mockIface = {
					id: mockIfaceId,
					name: "Agent内置Mock服务",
					kind: "http" as const,
					url: `http://${mockHost}:${mockPort}/test`,
					method: "GET" as const,
					headers: {},
					body: "",
					content_type: "none" as const
				};
				if (ifaceIdx >= 0) {
					currentInterfaces[ifaceIdx] = mockIface;
				} else {
					currentInterfaces.push(mockIface);
				}
				const scenIdx = currentScenarios.findIndex((s) => s.id === mockScenarioId);
				const mockScenario = {
					id: mockScenarioId,
					name: "Agent内置Mock高并发场景",
					mode: "sequence" as const,
					weight: 1,
					think_ms: 0,
					steps: [{ interface_id: mockIfaceId, enabled: true }]
				};
				if (scenIdx >= 0) {
					currentScenarios[scenIdx] = mockScenario;
				} else {
					currentScenarios.push(mockScenario);
				}
			} else {
				const selectedScenarioId = selectedBusinessScenarioIds[0];
				const scenario = model.business.scenarios.find((s) => s.id === selectedScenarioId);
				const step = scenario?.steps?.[0];
				const iface = model.business.interfaces.find((i) => i.id === step?.interface_id);
				const targetUrl = iface?.url || "";

				const allowedIps = contextStats?.allowedIps || [];
				if (targetUrl && allowedIps.length > 0) {
					const rbac = checkTargetRbac({
						target: targetUrl,
						allowedIps,
						username: effectiveUsername,
						targetName: iface?.name ? `业务接口【${iface.name}】` : "目标业务服务"
					});
					if (!rbac.ok) {
						setRbacModalState({
							open: true,
							serverIp: rbac.serverIp,
							serverPort: rbac.serverPort,
							username: effectiveUsername,
							allowedIps: rbac.parsedAllowedIps,
							targetType: rbac.targetName
						});
						return;
					}
				}
			}
		}

		// 峰值探测每一档用自己的目标值，其余情况仍取输入框的保证线。
		const target = Math.max(1, Number(override?.target ?? capacityInputTarget) || 1);
		// 池规模与验收目标彻底解耦：在线/连接目标只管判定口径，"参与隧道用户数"
		// 决定本次派多少客户端跑压，池规模只决定可复用上限；池的目标规模取两者
		// 较大者（见 resolvePoolTargetClients），参与数大于池规模时自动增量扩容。
		// 峰值探测的每一档都必须按"本档目标"重新对齐池规模与参与客户端数。
		// 之前每档都沿用页面上那个固定值，于是第二档开始池不增长，目标拉不上去，
		// 页面停在 waiting_pool 或直接判未达标。
		const clientCount = selectedCapacityMetric === "online_users" ? target : tunnelClientCount;
		const stepPoolTargetClients = selectedCapacityMetric === "online_users"
			? target
			: resolvePoolTargetClients({ poolSize: poolSizeInput, participantClients: clientCount });
		const connectionsPerClient = Math.max(1, Math.ceil(target / clientCount));
		const connectionMode = selectedCapacityMetric === "concurrent_connections" ? "hold_open" : "request";
		const selectedCapacityScenarioIds = selectedCapacityMetric === "online_users"
			? []
			: (capacityTargetMode === "mock" ? [mockScenarioId] : selectedBusinessScenarioIds.slice(0, 1));

		const nextSpecification = {
			...model.specification,
			enabled: true,
			profileId,
			tunnelTargetMbps: targetMbps,
			onlineUsersTarget,
			concurrentConnectionsTarget,
			newConnectionsPerSecTarget
		};
		const nextBusiness = {
			...model.business,
			...(capacityTargetMode === "mock" ? { interfaces: currentInterfaces, scenarios: currentScenarios } : {})
		};
		patchModel({
			...model,
			business: nextBusiness,
			specification: nextSpecification,
			wireguardClientSim: {
				...model.wireguardClientSim,
				clientBusiness: selectedCapacityMetric === "online_users" ? model.wireguardClientSim.clientBusiness : {
					...(model.wireguardClientSim.clientBusiness || nextBusiness),
					selectedScenarioIds: selectedCapacityScenarioIds,
					connectionMode
				},
				enabled: true,
				clientCount,
				executionClientCount: clientCount,
				tokenRefreshSec: 20,
				capacityEnabled: false,
				businessRunMode: selectedCapacityMetric === "online_users" ? model.wireguardClientSim.businessRunMode : "load",
				loadDurationSec: Math.max(5, capacityDurationSec),
				loadTargetRps: selectedCapacityMetric === "new_connections" ? target : 0
			}
		});

		const isOnlineUsers = selectedCapacityMetric === "online_users";
		// 池子是独立可配的复用资源：够大直接复用，不够只补差额（增量扩容），
		// 池子不可用才整池重建。验收目标不再决定要不要重建池子。
        const knownPoolJobs = wireGuardClientsJobsRef?.current || [];
		const poolJobs = knownPoolJobs.filter((job) => (model.wireguardClientSim.selectedAgentIds || []).includes(job.agentId));
        const renewed = await Promise.all(poolJobs.map((job) => touchWireGuardPoolAsset(job.baseUrl, job.jobId)));
        if (renewed.some((ok) => !ok)) {
          message.error("客户端池复用续期失败，请检查所选 Agent 状态后重试");
          return;
        }
		const existingPoolClients = poolJobs.reduce((sum, job) => sum + Math.max(
			Array.isArray(job.summary?.clients) ? job.summary.clients.length : 0,
			Number(job.summary?.created_clients || 0) || 0,
			Number(job.plannedClients || 0) || 0
		), 0);
		// wireGuardClientReadyCount 来自 React state 的 useMemo，discover 刚同步
		// 回填的 job 还没触发重渲染，同一执行流里读到的仍是旧值 0，会把
		// "池活着但不够大" 误判成 rebuild 而整池重建。就绪数改从 ref 同步取
		// （与 poolJobs 同一个快照），再与页面展示值取大者。
		const readyFromPoolJobs = poolJobs.reduce((sum, job) => sum + (Number(job.summary?.ready_clients || 0) || 0), 0);
		const poolTopUpPlan = resolvePoolTopUpPlan({
			reuseExistingPool,
			poolJobCount: poolJobs.length,
			existingClients: existingPoolClients,
			readyClients: Math.max(wireGuardClientReadyCount, readyFromPoolJobs),
			targetClients: stepPoolTargetClients
		});
		const agentPoolPlan = planWireGuardPoolAllocation({
			targetClients: stepPoolTargetClients,
			agents: (model.wireguardClientSim.selectedAgentIds || []).map((id) => ({ id, weight: model.wireguardClientSim.agentWeights?.[id] })),
            pools: knownPoolJobs.map((job) => ({ agentId: job.agentId, jobId: job.jobId, clients: Math.max(Number(job.summary?.created_clients) || 0, Number(job.plannedClients) || 0), usableClients: verifiedPoolReady[job.jobId] ?? wireGuardPoolUsableClients(job, allWireGuardClientHealthRows), contextEnd: Math.max(Number(job.contextEnd) || 0, Number(job.poolSnapshot?.context_end) || 0) }))
		});
		const needsPoolCreate = !reuseExistingPool || knownPoolJobs.length === 0;
		const needsPoolTopUp = !needsPoolCreate && agentPoolPlan.some((item) => item.missingClients > 0);
		const canReusePool = !needsPoolCreate && !needsPoolTopUp && poolTopUpPlan.mode === "reuse";
		const needsContextGen = needsPoolCreate && !isOnlineUsers && !streamingFallbackScenarioId
			&& (contextStats?.rows || 0) < stepPoolTargetClients;
		setBackendConnSamples([]);
		setBusinessSummaryRaw(null);
		setBackendActiveConns(undefined);
		setBackendTotalAccepted(undefined);
		const initialStage: CapacityTask["stage"] = needsContextGen
			? "generating_context"
			: needsPoolCreate
				? "launching_pool"
				: needsPoolTopUp
					? "topping_up_pool"
					: (isOnlineUsers ? "waiting_pool" : "launching_business");

		if (selectedCapacityMetric === "online_users") {
			setOnlineUsersPoints([
				{
					time: new Date().toLocaleTimeString(),
					online: canReusePool ? wireGuardClientReadyCount : 0,
					target
				}
			]);
		}
                // 一整轮峰值探测只创建一次历史/监控；后续档位复用同一 historyId，
                // 否则每档都会归档并重启监控，形成“持续探测、监控反复重启”。
                const capacityHistoryId = override?.probe && capacityProbeHistoryIdRef.current
                        ? capacityProbeHistoryIdRef.current
                        : `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
                if (!override?.probe) capacityProbeHistoryIdRef.current = capacityHistoryId;
                activeHistoryIdRef.current = capacityHistoryId;
		capacityTaskStartedRef.current = false;
		capacityBusinessStartedKeyRef.current = "";
		setCapacityTask({
			metric: selectedCapacityMetric,
			target,
			clientCount,
			poolTargetClients: stepPoolTargetClients,
            poolReadyCounts: verifiedPoolReady,
			connectionsPerClient,
			durationSec: Math.max(5, capacityDurationSec),
			stageStartedAt: Date.now(),
			stageWatchdogHandled: undefined,
			// 监控启动必须先成为可等待的任务；旁路 IIFE 会让 business/start
			// 抢在监控 owner 建立前运行，随后 wait 就会报“资源监控未启动”。
			// monitoringWaitStarted 必须从 true 开始：这里的 waiting_monitoring 只是
			// 用于挂载监控启动 Promise 的占位，首采样 effect 必须等到上下文/池前置
			// 条件完成后由 waiting_pool 或直接复用分支显式解锁。
			// 在池创建/扩容/在线观测完成前，页面必须显示真实前置阶段；
			// waiting_monitoring 是“池已经就绪后的首采样门禁”，不能提前冒充。
			stage: model.monitoring.enabled && !needsContextGen && !needsPoolCreate && !needsPoolTopUp && !isOnlineUsers
				? "waiting_monitoring"
				: initialStage,
			monitoringWaitStarted: model.monitoring.enabled ? true : undefined,
			contextGenStartedAt: needsContextGen ? Date.now() : undefined,
			poolSeen: canReusePool,
			historyId: capacityHistoryId,
			dialRps: selectedCapacityMetric === "concurrent_connections" ? Math.max(0, Number(concurrentDialRps) || 0) : undefined
		});
		let monitoringReady = true;
		if (model.monitoring.enabled) {
			try {
				monitoringReady = await ensureMonitoringForWorkload(capacityHistoryId, selectedMonitoringNodeIds);
			} catch (error) {
				monitoringReady = false;
				message.error(`资源监控启动异常：${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (!monitoringReady) {
			activeHistoryIdRef.current = "";
			setCapacityTask((previous) => previous && previous.historyId === capacityHistoryId
				? { ...previous, stage: "failed" }
				: previous);
			return;
		}
		capacityTaskStartedRef.current = true;
		if (model.monitoring.enabled) {
			// 首采样门禁只在业务前置条件完成后进入：上下文生成、建池、扩池
			// 期间先执行各自阶段，池就绪后再统一等一次监控首采样。
			if (!needsContextGen && !needsPoolCreate && !needsPoolTopUp && !isOnlineUsers) {
				setCapacityTask((previous) => previous && previous.historyId === capacityHistoryId
					? { ...previous, stage: "waiting_monitoring", monitoringWaitStarted: false, stageStartedAt: Date.now(), stageWatchdogHandled: undefined }
					: previous);
			}
		}
	};

	// 拉起一个容量探测档：与单档验收共用同一条流水，区别只在目标值取探测档自己的。
	const launchCapacityPeakStep = async (nextTarget: number) => {
		capacityTaskStartedRef.current = false;
		await startCapacityAcceptance({ target: nextTarget, probe: true });
		setCapacityPeakProbe((previous) => {
			if (!previous || previous.currentTarget !== nextTarget || previous.status !== "launching") return previous;
			return capacityTaskStartedRef.current
				? { ...previous, status: "awaiting", explanation: `正在以 ${nextTarget} 为目标值跑一档容量验收。` }
				: { ...previous, status: "inconclusive", explanation: `无法启动 ${nextTarget} 档的容量探测。` };
		});
	};

	const startCapacityProbe = async () => {
		if (!selectedCapacityMetric) {
			message.warning("请选择要验收的容量指标");
			return;
		}
		const unready = capacityReadiness.find((item) => !item.ok);
		if (unready) {
			message.warning(`前置条件未就绪: 【${unready.label}】${unready.detail}`);
			return;
		}
		// 发压端自己已经到顶时继续加压没有意义：只会在发压侧资源上反复碰壁，
		// 探测启动前就直接拦下，避免产出一串 Agent 资源不足的 inconclusive。
		if (agentGate.exhausted) {
			message.warning(`发压端已到资源上限，无法继续加压探测：${agentGate.explanation}`);
			return;
		}
                const rawStarting = Math.max(1, Number(capacityInputTarget) || 1);
                // Agent 建议容量以在线客户端为单位，不能限制连接数或 CPS。
                const resourceCeiling = selectedCapacityMetric === "online_users" ? agentGate.suggested : undefined;
                const bounds = resolvePeakProbeBounds({
                        starting: rawStarting,
                        configuredCeiling: Number(capacityPeakCeiling) || undefined,
                        resourceCeiling,
                        resolution: Number(capacityPeakResolution) || undefined
                });
                const { starting, ceiling, resolution } = bounds;
                capacityProbeHistoryIdRef.current = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${Math.floor(Math.random() * 10000)}`;
                capacityProbeHandledRef.current = "";
                const initialHistoryId = capacityProbeHistoryIdRef.current;
                setCapacityPeakProbe({
                        metric: selectedCapacityMetric,
                        status: "launching",
                        currentTarget: starting,
                        ceiling,
                        resolution,
                        records: [],
                        historyId: initialHistoryId || undefined,
                        startingTarget: starting,
                        resourceCeiling,
                        stepIndex: 0,
                        explanation: `起始档 ${starting}，有效上限 ${ceiling}（${resourceCeiling === undefined ? "未取得资源上限" : `资源上限 ${resourceCeiling}`}），收敛分辨率 ${resolution} ${capacityMetricUnit(selectedCapacityMetric)}；档位按每档结果动态二分生成。`
                });
                if (!initialHistoryId) capacityProbeHistoryIdRef.current = null;
                await launchCapacityPeakStep(starting);
	};

	// 容量峰值探测循环：与隧道共用同一套二分数值核心，但每一档的容量证据必须各自
	// 独立结算——跨档合并 hold-open 窗口或建连桶会得到 AGENTS.md 禁止的非重叠局部
	// 峰值。发压端触顶时停在已验证峰值上，绝不把这一档当普通 fail 继续收敛。
	useEffect(() => {
		if (!capacityPeakProbe || capacityPeakProbe.status !== "awaiting") return;
		if (!capacityTask || capacityTaskBusy || !capacityResult) return;
                const stepKey = `${capacityTask.historyId || ""}:${capacityPeakProbe.stepIndex}`;
                if (capacityProbeHandledRef.current === stepKey) return;
                capacityProbeHandledRef.current = stepKey;

		// 建池、监控启动或业务启动失败必须按“证据不足”结束当前峰值档。
		// 旧逻辑依赖 capacityResult 恰好给出 inconclusive；业务阶段仍停在 running
		// 时会跳过整个 effect，探测状态便永远停在 awaiting。
		if (capacityTask.stage === "failed" && !(capacityTask.metric === "online_users" && capacityTask.finalReadyCount !== undefined && !capacityTask.observeStartFailed)) {
			const failureRecord: CapacityPeakProbeRecord = {
				target: capacityPeakProbe.currentTarget,
				state: "inconclusive",
				explanation: "本档执行未完成，未能形成可验收的业务证据；峰值探测已停止。"
			};
			setCapacityPeakProbe({
				...capacityPeakProbe,
				status: "inconclusive",
				records: [...capacityPeakProbe.records, failureRecord],
				explanation: failureRecord.explanation
			});
			if (capacityPeakProbe.historyId) {
				finalizeMonitoringForWorkload(capacityPeakProbe.historyId).catch(() => undefined);
			}
			return;
		}

		// 在线用户这一档的成败由建池观察自己算出（期内最低就绪数 vs 目标，无 95% 容忍），
		// 与 phase 无关：观察结束时客户端池仍在跑，wireGuardClientsPhase 可能还停在
		// running，直接采信它会把真实的 fail 误读成"尚未终态"，二分永远收敛不了。
		// 客户端就绪明细缺失时（healthRows 为 0）仍按证据不足处理，不凭 stage 下结论。
		const onlineObservationConcluded = capacityTaskMetric === "online_users"
			&& capacityTask.finalReadyCount !== undefined
			&& wireGuardClientHealthRows.length > 0;
        const concludedResult = onlineObservationConcluded ? evaluateCapacityAcceptance({ metric: "online_users", target: capacityTask.target, phase: "done", readyClients: capacityTask.finalReadyCount, healthRows: wireGuardClientHealthRows.length, observationFailed: capacityTask.observeStartFailed }) : capacityResult;
		const state: CapacityPeakProbeRecord["state"] = concludedResult.state === "pass" || concludedResult.state === "fail"
				? concludedResult.state
				: "inconclusive";
		const actual = onlineObservationConcluded ? capacityTask.finalReadyCount : capacityResult.actual;
		const records: CapacityPeakProbeRecord[] = [...capacityPeakProbe.records, {
			target: capacityPeakProbe.currentTarget,
			actual,
			state,
			explanation: onlineObservationConcluded
				? state === "inconclusive" ? concludedResult.explanation : state === "pass"
					? `稳态保持期内最低就绪 ${capacityTask.finalReadyCount}/${capacityTask.target} 个客户端在线，达到本档目标。`
					: `稳态保持期内最低就绪 ${capacityTask.finalReadyCount}/${capacityTask.target} 个客户端，低于本档目标 ${capacityTask.target}。`
				: capacityResult.explanation
		}];
		const passedTargets = records.filter((record) => record.state === "pass").map((record) => record.target);
		const failedTargets = records.filter((record) => record.state === "fail").map((record) => record.target);
		const previousPassed = passedTargets.length ? Math.max(...passedTargets) : undefined;
		const upperFailed = failedTargets.length ? Math.min(...failedTargets) : undefined;
		const peakProbeGateTarget = selectedCapacityMetric === "online_users"
			? capacityPeakProbe.currentTarget
			: tunnelClientCount;
		const gate = agentResourceGate(capacityAgentSnapshots, peakProbeGateTarget, capacityAgentWeights);
		const decision = nextCapacityPeakProbe({
			currentTarget: capacityPeakProbe.currentTarget,
			currentState: state,
			agentLimited: gate.exhausted,
			agentExplanation: gate.explanation,
			previousPassed,
			upperFailed,
			ceiling: capacityPeakProbe.ceiling,
			resolution: capacityPeakProbe.resolution
		});
                if (decision.state === "continue" && decision.nextTarget) {
                        setCapacityPeakProbe({
                                ...capacityPeakProbe,
                                status: "launching",
                                currentTarget: decision.nextTarget,
                                records,
                                stepIndex: capacityPeakProbe.stepIndex + 1,
                                explanation: decision.explanation
                        });
                        void launchCapacityPeakStep(decision.nextTarget);
                        return;
                }
                setCapacityPeakProbe({
                        ...capacityPeakProbe,
                        status: decision.state === "complete" ? "complete" : decision.state === "agent_limited" ? "agent_limited" : "inconclusive",
                        records,
                        explanation: decision.explanation
                });
                if (capacityPeakProbe.historyId) {
                        finalizeMonitoringForWorkload(capacityPeakProbe.historyId).catch(() => undefined);
                }
	}, [capacityAgentSnapshots, capacityPeakProbe, capacityResult, capacityTask, capacityTaskBusy, launchCapacityPeakStep]);

  useEffect(() => {
    if (!peakProbe || peakProbe.status !== "awaiting" || tunnelRunning || !["done", "failed", "stopped"].includes(tunnelPhase)) return;
    const stepResult = evaluateTunnelAcceptance({
      targetMbps: peakProbe.currentTargetMbps,
      phase: tunnelPhase,
      rows: tunnelRows
    });
    const state: PeakProbeRecord["state"] = stepResult.state === "pass" || stepResult.state === "fail" ? stepResult.state : "inconclusive";
    const records = [...peakProbe.records, {
      targetMbps: peakProbe.currentTargetMbps,
      actualMbps: stepResult.actualMbps,
      state,
      explanation: stepResult.explanation
    }];
    const previousPassedMbps = Math.max(...records.filter((record) => record.state === "pass").map((record) => record.targetMbps));
    const upperFailedMbps = Math.min(...records.filter((record) => record.state === "fail").map((record) => record.targetMbps));
    const decision = nextTunnelPeakProbe({
      currentTargetMbps: peakProbe.currentTargetMbps,
      currentState: state,
      previousPassedMbps: Number.isFinite(previousPassedMbps) ? previousPassedMbps : undefined,
      upperFailedMbps: Number.isFinite(upperFailedMbps) ? upperFailedMbps : undefined,
      ceilingMbps: peakProbe.ceilingMbps,
      resolutionMbps: peakProbe.resolutionMbps
    });
    if (decision.state === "continue" && decision.nextTargetMbps) {
      setPeakProbe({ ...peakProbe, status: "launching", currentTargetMbps: decision.nextTargetMbps, records, explanation: decision.explanation });
      void launchPeakStep(decision.nextTargetMbps, undefined, peakProbe.historyId);
      return;
    }
    setPeakProbe({ ...peakProbe, status: decision.state === "complete" ? "complete" : "inconclusive", records, explanation: decision.explanation });
    if (peakProbe.historyId) {
      finalizeMonitoringForWorkload(peakProbe.historyId).catch(() => undefined);
    }
  }, [finalizeMonitoringForWorkload, launchPeakStep, peakProbe, tunnelPhase, tunnelRows, tunnelRunning]);

  const openAgentSetup = () => {
    setView("agents");
  };

  const openTunnelResult = () => {
    setView("result");
    setResultSubView("tunnel");
  };

  return (
    <div className="acceptance-task-page">
      {/* 指标切换只在左侧「目标验收」分组里做，这里不再重复一遍 Segmented。 */}
      <div className="acceptance-task-heading">
        <div>
          <Space align="center" size={8}>
            <Typography.Title level={3} style={{ margin: 0 }}>
              {acceptanceMetric === "tunnel"
                ? "最大隧道吞吐量"
                : capacityMetricLabel(acceptanceMetric)}
            </Typography.Title>
            <Tag color="blue">全链路闭环</Tag>
          </Space>
          <Typography.Paragraph type="secondary" style={{ margin: "4px 0 0 0" }}>
            {acceptanceMetric === "tunnel"
              ? (acceptanceMode === "peak"
                ? "以 WireGuard 虚拟隧道（sdp-ns）为载体进行逐级打流加压探测，直至找到隧道吞吐真实峰值边界。"
                : "在 WireGuard 虚拟隧道（sdp-ns）内针对目标保证线持续稳定打流，以接收侧最终采样判定达标。")
              : acceptanceMetric === "online_users"
                ? "自动创建并核验指定数量的独立 WireGuard 虚拟隧道客户端，以真实已就绪隧道数量判定极限在线容量。"
                : acceptanceMetric === "concurrent_connections"
                  ? "在 WireGuard 客户端隧道内向业务目标发起并保持长连接（TCP/TLS），评估网关与隧道的高并发会话承载力。"
                  : "在 WireGuard 客户端隧道内关闭连接复用发起持续新建请求，评估网关跨隧道同一秒的瞬时新建（CPS）极限。"}
          </Typography.Paragraph>
        </div>
      </div>

      <StepNav
        onSelect={(key) => {
          const node = document.getElementById(key);
          node?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        steps={(() => {
          const readyList = acceptanceMetric === "tunnel" ? readiness : capacityReadiness;
          const blocked = readyList.filter((item) => !item.ok).length;
          const allReady = blocked === 0;
          const finished = taskResult.state === "pass" || taskResult.state === "fail";
          // 只允许一个 current：前面的条件满足即为 done，第一个未满足的为 current。
          const currentIndex = finished ? 4 : allReady ? 3 : blocked ? 2 : 1;
          // 尚未到达的步骤必须是 pending：之前把四步全初始化为 done，导致第 3 步还「待处理」时第 4 步已经打勾。
          const states: StepState[] = ["pending", "pending", "pending", "pending"];
          for (let index = 0; index < currentIndex; index += 1) states[index] = "done";
          if (currentIndex < 4) states[currentIndex] = "current";
          return [
            {
              key: "acc-step-target",
              label: "设定目标",
              state: states[0],
              hint: acceptanceMetric === "tunnel" ? `保证线 ${activeTargetMbps} Mbps` : capacityMetricLabel(acceptanceMetric)
            },
            {
              key: "acc-step-path",
              label: "测试路径",
              state: states[1],
              hint: acceptanceMetric === "tunnel" ? `${protocol.toUpperCase()} · ${serverPort}` : "WireGuard 客户端池"
            },
            {
              key: "acc-step-ready",
              label: "就绪核验",
              state: states[2],
              hint: blocked ? `${blocked} 项待处理` : "全部就绪"
            },
            {
              key: "acc-step-run",
              label: "执行验收",
              state: states[3],
              hint: taskResult.state === "pass" ? "已达标" : taskResult.state === "fail" ? "未达标" : "等待启动"
            }
          ];
        })()}
      />

      <div className="acceptance-dashboard-layout">
        {/* 左侧：目标配置与前置就绪面 (40% 宽，包含主操作 CTA) */}
        <div className="acceptance-pane-left">
          {/* 1. 目标指标与规格标准 */}
          <Section
            collapsible
            id="acc-step-target"
            storageKey="acc-target" title="1. 目标指标与规格标准">
            <FieldGrid columns={2} minColumnWidth={200}>
              <Field label="参考规格" span={2} help={<HelpTip text="参考规格只用于快速填入推荐值；实际验收与结论始终以本次填写的目标值为准。" />}>
                <Select
                  value={profileId}
                  disabled={tunnelRunning || peakProbeActive || capacityTaskBusy}
                  style={{ width: "100%" }}
                  options={Object.values(SPECIFICATION_PROFILES).map((item) => ({
                    label: getSpecificationProfileLabel(item, acceptanceMetric),
                    value: item.id
                  }))}
                  onChange={(value) => {
                    const next = value as SpecificationProfileId;
                    const nextProfile = specificationProfile(next);
                    const nextTargetMbps = nextProfile.encryptedTrafficMinMbps;
                    setProfileId(next);
                    setTargetMbps(nextTargetMbps);
                    setOnlineUsersTarget(nextProfile.maxOnlineUsers);
                    setConcurrentConnectionsTarget(nextProfile.maxConcurrentConnections);
                    setNewConnectionsPerSecTarget(nextProfile.newConnectionsPerSec);
                    setPoolSizeInput(nextProfile.maxOnlineUsers);
                    setTunnelClientCountInput(nextProfile.maxOnlineUsers);
                    resetCapacityTask();
                    setPeakProbe(null);
                    setPeakCeilingMbps(Math.max(nextProfile.encryptedTrafficPressureMbps || 0, nextTargetMbps * 2));
                    patchModel({
                      ...model,
                      specification: {
                        ...model.specification,
                        enabled: true,
                        profileId: next,
                        tunnelTargetMbps: nextTargetMbps,
                        onlineUsersTarget: nextProfile.maxOnlineUsers,
                        concurrentConnectionsTarget: nextProfile.maxConcurrentConnections,
                        newConnectionsPerSecTarget: nextProfile.newConnectionsPerSec
                      }
                    });
                  }}
                />
              </Field>

              {acceptanceMetric === "tunnel" ? (
                <>
                  <Field label={acceptanceMode === "peak" ? "峰值探测起始目标" : "吞吐保证线"} span={2} help={<HelpTip text="目标吞吐 Mbps，结论依此判定；可手动修改。" />}>
                    <InputNumber
                      min={1}
                      max={100000}
                      addonAfter="Mbps"
                      disabled={tunnelRunning || peakProbeActive}
                      style={{ width: "100%" }}
                      value={targetMbps}
                      onChange={(value) => {
                        const nextTargetMbps = Math.max(1, Number(value) || 1);
                        setTargetMbps(nextTargetMbps);
                        setPeakProbe(null);
                        setPeakCeilingMbps((previous) => Math.max(nextTargetMbps, previous));
                        patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: nextTargetMbps } });
                      }}
                    />
                  </Field>
                  <Field label="验收模式" span={2}>
                    <Segmented
                      block
                      value={acceptanceMode}
                      options={[
                        { label: "保证线验收 (恒定采样)", value: "guarantee" },
                        { label: "峰值探测 (逐级加压收敛)", value: "peak" }
                      ]}
                      disabled={tunnelRunning || peakProbeActive}
                      onChange={(value) => {
                        setAcceptanceMode(value as AcceptanceMode);
                        setPeakProbe(null);
                      }}
                    />
                  </Field>
                  {acceptanceMode === "peak" ? (
                    <>
                      <Field label="峰值探测上限" help={<HelpTip text="达到上限停止向上探测" />}>
                        <InputNumber
                          min={targetMbps}
                          max={100000}
                          addonAfter="Mbps"
                          disabled={tunnelRunning || peakProbeActive}
                          style={{ width: "100%" }}
                          value={peakCeilingMbps}
                          onChange={(value) => setPeakCeilingMbps(Math.max(targetMbps, Number(value) || targetMbps))}
                        />
                      </Field>
                      <Field label="收敛分辨率" help={<HelpTip text="未达标后的精细探测步长" />}>
                        <InputNumber
                          min={10}
                          max={1000}
                          step={10}
                          addonAfter="Mbps"
                          disabled={tunnelRunning || peakProbeActive}
                          style={{ width: "100%" }}
                          value={peakResolutionMbps}
                          onChange={(value) => setPeakResolutionMbps(Math.max(10, Number(value) || 50))}
                        />
                      </Field>
                    </>
                  ) : null}
                </>
              ) : acceptanceMetric === "online_users" ? (
                <>
                <Field label="最大在线用户数" span={2} help={<HelpTip text="自动批量创建独立的 WireGuard 客户端隧道，并进行稳态保持与 20s refreshToken 续存。" />}>
                  <InputNumber
                    min={1}
                    max={1000000}
                    addonAfter="用户"
                    disabled={capacityTaskBusy}
                    style={{ width: "100%" }}
                    value={capacityInputTarget}
                    onChange={(value) => {
                      const target = Math.max(1, Number(value) || 1);
                      resetCapacityTask();
                      // 在线目标只改观测口径，不再顺带改客户端池规模。
                      setOnlineUsersTarget(target);
                      patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, onlineUsersTarget: target } });
                    }}
                  />
                </Field>
                </>
              ) : acceptanceMetric === "concurrent_connections" ? (
                <>
                  <Field label="目标并发连接数" help={<HelpTip text="在所有隧道客户端内保持的长连接总数。" />}>
                    <InputNumber
                      min={1}
                      max={1000000}
                      addonAfter="连接"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={capacityInputTarget}
                      onChange={(value) => {
                        const target = Math.max(1, Number(value) || 1);
                        resetCapacityTask();
                        setConcurrentConnectionsTarget(target);
                        patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, concurrentConnectionsTarget: target } });
                      }}
                    />
                  </Field>
                  <Field label="客户端池规模" help={<HelpTip text="可跨任务复用的可用客户端列表。与参与隧道用户数分开设置：池不够时自动增量扩容，参与数不会被压回池规模。" />}>
                    <InputNumber
                      min={1}
                      max={100000}
                      addonAfter="用户"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={poolSizeInput}
                      onChange={(value) => {
                        resetCapacityTask();
                        const count = Math.max(1, Number(value) || 1);
                        setPoolSizeInput(count);
                        patchModel({ ...model, business: { ...model.business, acceptancePoolSize: count } });
                      }}
                    />
                  </Field>
                  <Field label="参与隧道用户数" help={<HelpTip text="本次实际派去跑压的客户端数。大于池规模时自动增量扩容到该数，再由这些隧道客户端执行任务。" />}>
                    <InputNumber
                      min={1}
                      max={100000}
                      addonAfter="用户"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={tunnelClientCountInput}
                      onChange={(value) => {
                        resetCapacityTask();
                        const count = Math.max(1, Number(value) || 1);
                        setTunnelClientCountInput(count);
                        patchModel({ ...model, business: { ...model.business, acceptanceParticipantCount: count } });
                      }}
                    />
                  </Field>
                </>
              ) : (
                <>
                  <Field label="目标新建速率 (CPS)" help={<HelpTip text="跨隧道每秒发起的瞬时短连接建连次数。" />}>
                    <InputNumber
                      min={1}
                      max={1000000}
                      addonAfter="CPS"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={capacityInputTarget}
                      onChange={(value) => {
                        const target = Math.max(1, Number(value) || 1);
                        resetCapacityTask();
                        setNewConnectionsPerSecTarget(target);
                        patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, newConnectionsPerSecTarget: target } });
                      }}
                    />
                  </Field>
                  <Field label="客户端池规模" help={<HelpTip text="可跨任务复用的可用客户端列表。与参与隧道用户数分开设置：池不够时自动增量扩容，参与数不会被压回池规模。" />}>
                    <InputNumber
                      min={1}
                      max={100000}
                      addonAfter="用户"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={poolSizeInput}
                      onChange={(value) => {
                        resetCapacityTask();
                        const count = Math.max(1, Number(value) || 1);
                        setPoolSizeInput(count);
                        patchModel({ ...model, business: { ...model.business, acceptancePoolSize: count } });
                      }}
                    />
                  </Field>
                  <Field label="参与隧道用户数" help={<HelpTip text="本次实际派去跑压的客户端数。大于池规模时自动增量扩容到该数，再由这些隧道客户端执行任务。" />}>
                    <InputNumber
                      min={1}
                      max={100000}
                      addonAfter="用户"
                      disabled={capacityTaskBusy}
                      style={{ width: "100%" }}
                      value={tunnelClientCountInput}
                      onChange={(value) => {
                        resetCapacityTask();
                        const count = Math.max(1, Number(value) || 1);
                        setTunnelClientCountInput(count);
                        patchModel({ ...model, business: { ...model.business, acceptanceParticipantCount: count } });
                      }}
                    />
                  </Field>
                </>
              )}
              {acceptanceMetric !== "tunnel" ? (
                <>
                  <Field label="验收模式" span={2}>
                    <Segmented
                      block
                      value={capacityPeakMode}
                      options={[
                        { label: "单档验收 (达标判定)", value: "guarantee" },
                        { label: "峰值探测 (逐级加压收敛)", value: "peak" }
                      ]}
                      disabled={capacityTaskBusy || capacityPeakProbeActive}
                      onChange={(value) => {
                        setCapacityPeakMode(value as "guarantee" | "peak");
                        setCapacityPeakProbe(null);
                      }}
                    />
                  </Field>
                  {capacityPeakMode === "peak" ? (
                    <>
                      <Field label="峰值探测上限" help={<HelpTip text="达到上限停止向上探测；发压端到顶则提前停止" />}>
                        <InputNumber
                          min={1}
                          max={100000000}
                          addonAfter={capacityMetricUnit(selectedCapacityMetric || "online_users")}
                          disabled={capacityTaskBusy || capacityPeakProbeActive}
                          style={{ width: "100%" }}
                          value={capacityPeakCeiling ?? capacityInputTarget * 4}
                          onChange={(value) => setCapacityPeakCeiling(Math.max(1, Number(value) || capacityInputTarget * 4))}
                        />
                      </Field>
                      <Field label="收敛分辨率" help={<HelpTip text="未达标后的精细探测步长" />}>
                        <InputNumber
                          min={1}
                          max={1000000}
                          addonAfter={capacityMetricUnit(selectedCapacityMetric || "online_users")}
                          disabled={capacityTaskBusy || capacityPeakProbeActive}
                          style={{ width: "100%" }}
                          value={capacityPeakResolution ?? Math.max(1, Math.round(capacityInputTarget / 50))}
                          onChange={(value) => setCapacityPeakResolution(Math.max(1, Number(value) || 1))}
                        />
                      </Field>
                    </>
                  ) : null}
                </>
              ) : null}
            </FieldGrid>
          </Section>

          {/* 2. 测试路径与发压环境 */}
          {acceptanceMetric === "tunnel" ? (
            <Section id="acc-step-path" title="2. 测试路径与发压环境" description="流量经 WireGuard 命名空间（sdp-ns）发送，启动后动态核验 AllowedIPs 授权。">
              <FieldGrid columns={2} minColumnWidth={220}>
                <Field label="iperf3 Server 来源">
                  <Segmented
                    block
                    value={model.tunnel.autoServerEnabled ? "agent" : "custom"}
                    options={[
                      { label: "自定义 Server", value: "custom" },
                      { label: "使用已有 Agent", value: "agent" }
                    ]}
                    onChange={(value) => patchTunnel({ autoServerEnabled: value === "agent" })}
                  />
                </Field>
                <Field label="业务流量执行端">
                  {remote ? (
                    <Select
                      mode="multiple"
                      allowClear
                      style={{ width: "100%" }}
                      placeholder="选择在线客户端 Agent"
                      value={clientIds}
                      options={pressureTestAgents.map((agent) => ({
                        label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : agent.status || "未知"}`,
                        value: agent.id,
                        disabled: agent.status !== "online"
                      }))}
                      onChange={(value) => patchTunnel({ clientAgentIds: value as string[] })}
                    />
                  ) : <Typography.Text type="secondary">本机 Agent 会作为 iperf3 Client 执行。</Typography.Text>}
                </Field>

                {model.tunnel.autoServerEnabled ? (
                  <Field label="Server Agent 节点" required help={<HelpTip text="将在该节点自动拉起 iperf3 服务端" />}>
                    <Select
                      style={{ width: "100%" }}
                      placeholder={remote ? "选择在线 Server Agent" : "本地执行端"}
                      value={remote ? (model.tunnel.serverAgentId || undefined) : "local"}
                      disabled={!remote}
                      options={remote ? availableServerAgents.map((agent) => ({
                        label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : "离线"} (${agent.host || agent.base_url})`,
                        value: agent.id,
                        disabled: agent.status !== "online"
                      })) : [{ label: "本地执行端 (127.0.0.1)", value: "local", disabled: false }]}
                      onChange={(value) => patchTunnel({ serverAgentId: value })}
                    />
                  </Field>
                ) : (
                  <Field label="iperf3 Server IP 地址" required help={<HelpTip text="必须在 WireGuard 虚拟隧道内可达" />}>
                    <Input
                      placeholder="例如 10.255.255.10"
                      value={model.tunnel.server}
                      onChange={(event) => patchTunnel({ server: event.target.value })}
                    />
                  </Field>
                )}

                <Field
                  label={
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                      <span>iperf3 Server 端口</span>
                      <Button
                        type="link"
                        size="small"
                        icon={<ThunderboltOutlined />}
                        loading={probingServer}
                        onClick={handleProbeServer}
                        style={{ padding: 0, height: "auto", fontSize: 12 }}
                      >
                        探测连通性
                      </Button>
                    </div>
                  }
                  required
                  help={<HelpTip text={`当前端口 ${model.tunnel.port || 10021}；可点击右上角「探测连通性」预先校验`} />}
                >
                  <InputNumber
                    style={{ width: "100%" }}
                    min={1}
                    max={65535}
                    placeholder="10021"
                    value={model.tunnel.port || 10021}
                    onChange={(value) => patchTunnel({ port: Number(value) || 10021 })}
                  />
                </Field>
                {remote && clientIds.length > 1 ? (
                  <Field label="附加 iperf3 服务端口" required>
                    <Input
                      value={additionalServerPortsText}
                      disabled={tunnelRunning || pipelineRunning || peakProbeActive}
                      onChange={(event) => setAdditionalServerPortsText(event.target.value)}
                      onBlur={() => patchTunnel({ additionalServerPorts: additionalServerPortsText.trim() ? additionalServerPortsText.split(",").map((value) => Number(value.trim())) : [] })}
                    />
                  </Field>
                ) : null}
              </FieldGrid>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
                <Space wrap>
                  <Button
                    icon={<ThunderboltOutlined />}
                    loading={startingServer}
                    onClick={handleStartIperfServer}
                  >
                    下发指令启动 iperf server 服务
                  </Button>
                  {serverRunningInfo ? (
                    <Tag color="success" icon={<CheckCircleOutlined />}>
                      iperf3 Server 已在节点【{serverRunningInfo.agentLabel}】运行 (端口 {serverRunningInfo.port})
                    </Tag>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      （阶段一：可直接由平台向 Agent 下发指令在指定端口拉起 iperf server 服务并确认监听）
                    </Typography.Text>
                  )}
                </Space>
              </div>

              {/* 核心打流参数与快捷 Tags */}
              <FieldGrid columns={2} minColumnWidth={180} style={{ marginTop: 12 }}>
                <Field span={2} label="传输协议" help={<HelpTip text="UDP 验证带宽线；TCP 验证拥塞" />}>
                  <Segmented
                    block
                    value={protocol}
                    options={[{ label: "UDP", value: "udp" }, { label: "TCP", value: "tcp" }]}
                    onChange={(value) => {
                      const nextProto = value as "udp" | "tcp";
                      setProtocol(nextProto);
                      if (nextProto === "udp") {
                        patchTunnel({ protocol: "udp", reverse: false });
                      } else {
                        patchTunnel({ protocol: "tcp" });
                      }
                    }}
                  />
                  {protocol === "udp" ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", marginTop: 4 }}>
                      提示：SDP 零信任架构下网关仅允许客户端主动出站（单向打流），UDP 模式已自动关闭反向模式（-R）；请确保 SDP 控制台策略已为目标服务端口授权 UDP 协议。
                    </Typography.Text>
                  ) : null}
                </Field>
                <Field label="压测采样时长" help={<HelpTip text="持续打流时间（秒）" />}>
                  <InputNumber
                    min={10}
                    max={3600}
                    addonAfter="秒"
                    style={{ width: "100%" }}
                    value={durationSec}
                    onChange={(value) => setDurationSec(Math.max(10, Number(value) || 60))}
                  />
                </Field>
                <Field label="并行流数" help={<HelpTip text="iperf3 -P 并行流" />}>
                  <InputNumber
                    min={1}
                    max={64}
                    addonAfter="流"
                    style={{ width: "100%" }}
                    value={parallel}
                    onChange={(value) => setParallel(Math.max(1, Number(value) || 1))}
                  />
                </Field>
              </FieldGrid>

              {/* 实时命令预览与附加参数 */}
              <div style={{ marginTop: 12 }}>
                <Typography.Text strong>执行端实时命令预览（随上方配置即时同步）：</Typography.Text>
                <pre style={{ margin: "6px 0", padding: "8px 12px", background: "#f5f5f5", borderRadius: 4, fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                  {previewCommand}
                </pre>
                <Field label="自定义附加命令行参数" help={<HelpTip text="可向 iperf3 注入附加参数（如 -l 1400 -w 256k --omit 3 等），留空使用默认" />}>
                  <Input
                    placeholder="例如：-l 1400 -w 256k --omit 3"
                    value={model.tunnel.customArgs || ""}
                    onChange={(e) => patchTunnel({ customArgs: e.target.value })}
                  />
                </Field>
              </div>

              {/* 折叠项：仅保留控制器与认证账号设置 */}
              <Collapse
                ghost
                style={{ marginTop: 8 }}
                items={[
                  {
                    key: "auth",
                    label: (
                      <Space>
                        <LockOutlined />
                        <span>控制器与认证账号设置（当前：{effectiveUsername} @ {effectiveControllerHost || "未配置"}:{effectiveControllerPort}）</span>
                      </Space>
                    ),
                    children: (
                      <Space direction="vertical" style={{ width: "100%" }} size={8}>
                        <Typography.Text type="secondary">
                          默认留空使用当前测试环境配置；填写则覆盖本次验收专用配置：
                        </Typography.Text>
                        <FieldGrid columns={2} minColumnWidth={200}>
                          <Field label="控制器 IP">
                            <Input
                              placeholder={model.environment?.controllerHost || "控制器 IP"}
                              value={model.tunnel.controllerHost || ""}
                              onChange={(e) => patchTunnel({ controllerHost: e.target.value })}
                            />
                          </Field>
                          <Field label="控制器端口">
                            <InputNumber
                              style={{ width: "100%" }}
                              placeholder={String(model.environment?.controllerPort || 443)}
                              min={1}
                              max={65535}
                              value={model.tunnel.controllerPort || undefined}
                              onChange={(v) => patchTunnel({ controllerPort: Number(v) || 0 })}
                            />
                          </Field>
                          <Field label="测试账号">
                            <Input
                              placeholder={model.environment?.defaultUsername || "例如 test_user_01"}
                              value={model.tunnel.username || ""}
                              onChange={(e) => patchTunnel({ username: e.target.value })}
                            />
                          </Field>
                          <Field label="测试密码">
                            <Input.Password
                              placeholder={model.environment?.defaultPassword ? "******（使用默认密码）" : "账号密码"}
                              value={model.tunnel.password || ""}
                              onChange={(e) => patchTunnel({ password: e.target.value })}
                            />
                          </Field>
                        </FieldGrid>
                      </Space>
                    )
                  }
                ]}
              />
            </Section>
          ) : (
            <Section
              id="acc-step-path"
              title="2. 容量测试路径与发压环境"
              description={acceptanceMetric === "online_users"
                ? "任务建立独立的 WireGuard namespace 客户端池并进行稳态保持与 20s refreshToken 续存观测。"
                : "任务先建立 WireGuard 客户端池，再由每个隧道内发起真实业务连接。"}
            >
              <FieldGrid columns={2} minColumnWidth={220}>
                {acceptanceMetric === "online_users" ? (
                  <>
                    <Field label="客户端上线行为编排场景 (Scenario)" span={2} required help={<HelpTip text="每个客户端按所选场景编排的接口动作流水执行（认证 ➔ 策略 ➔ 虚拟网卡 ➔ 稳态保持），全链路还原真实客户端行为。" />}>
                      <Select
                        style={{ width: "100%" }}
                        disabled={capacityTaskBusy}
                        value={wireGuardContextScenario?.id || model.wireguardClientSim.contextControlScenarioId || model.scenarios[0]?.id}
                        options={model.scenarios.map((s) => {
                          const steps = effectiveControlScenarioSteps(s);
                          const hasLogin = steps.some((st) => st.templateId === "login" || st.alias === "login");
                          const hasAP = steps.some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy");
                          let tag = "";
                          if (hasLogin && hasAP) {
                            tag = " [推荐: 完整认证与策略]";
                          } else if (!hasLogin && !hasAP) {
                            tag = " [缺登录与策略]";
                          } else if (!hasLogin) {
                            tag = " [缺少登录]";
                          } else if (!hasAP) {
                            tag = " [缺少策略]";
                          }
                          return {
                            label: `${s.name || s.id}${tag}`,
                            value: s.id
                          };
                        })}
                        onChange={(value) => {
                          resetCapacityTask();
                          if (handleWireGuardContextScenarioChange) {
                            handleWireGuardContextScenarioChange(value);
                          } else {
                            patchModel({
                              ...model,
                              wireguardClientSim: {
                                ...model.wireguardClientSim,
                                contextControlScenarioId: value
                              }
                            });
                          }
                        }}
                      />
                    </Field>
                    {wireGuardContextScenario ? (
                      <div style={{ gridColumn: "span 2", padding: "10px 14px", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6, minWidth: 0, overflowX: "auto" }}>
                        <Typography.Text strong style={{ fontSize: 12, color: "#475569", marginBottom: 12, display: "block" }}>
                          客户端端到端流水线链路编排预览（每位用户依次流水执行）:
                        </Typography.Text>
                        <Steps
                          size="small"
                          direction="horizontal"
                          labelPlacement="vertical"
                          style={{ minWidth: Math.max(560, effectiveControlScenarioSteps(wireGuardContextScenario).length * 150 + 300), paddingBottom: 4 }}
                          items={[
                            ...effectiveControlScenarioSteps(wireGuardContextScenario).map((step) => ({
                              title: <span title={step.alias || step.templateId}>{step.alias || step.templateId}</span>,
                              description: <span title={step.templateId === "login" ? "用户认证换取 Token" : step.templateId === "accessPolicy" ? "获取 VIP 与 AllowedIPs" : `执行接口动作 (${step.templateId})`}>{step.templateId === "login" ? "用户认证换取 Token" : step.templateId === "accessPolicy" ? "获取 VIP 与 AllowedIPs" : `执行接口动作 (${step.templateId})`}</span>
                            })),
                            { title: <span title="建立隧道">建立隧道</span>, description: <span title="创建网络命名空间与 WireGuard 接口">创建网络命名空间与 WireGuard 接口</span> },
                            { title: <span title="稳态保活">稳态保活</span>, description: <span title="建链后每 20s 发起 refreshToken 保持在线">建链后每 20s 发起 refreshToken 保持在线</span> }
                          ]}
                        />
                      </div>
                    ) : null}
                    {wireGuardContextScenario && !effectiveControlScenarioSteps(wireGuardContextScenario).some((st) => st.templateId === "login" || st.alias === "login") ? (
                      <div style={{ gridColumn: "span 2" }}>
                        <Alert
                          type="warning"
                          showIcon
                          message="所选场景缺少登录认证（login）步骤"
                          description="该场景未执行 login 换取最新 Token，可能因 Token 过期导致建链失败。建议选择包含登录的完整链路场景。"
                        />
                      </div>
                    ) : null}
                    {wireGuardContextScenario && !effectiveControlScenarioSteps(wireGuardContextScenario).some((st) => st.templateId === "accessPolicy" || st.alias === "accessPolicy") ? (
                      <div style={{ gridColumn: "span 2" }}>
                        <Alert
                          type="error"
                          showIcon
                          message="所选场景缺少策略获取（accessPolicy）步骤"
                          description="WireGuard 隧道所需 VIP、公钥与 allowIps 均由 accessPolicy 接口提取，当前场景无法生成有效 WireGuard 上下文。"
                        />
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Field label="目标服务模式" span={2} help={<HelpTip text="并发连接与新建连接需目标服务端承载。默认推荐使用 Agent 内置高性能 Mock 服务，亦可选择自定义真实业务场景。" />}>
                      <Segmented
                        block
                        value={capacityTargetMode}
                        options={[
                          { label: "Agent 内置高性能 Mock 服务 (默认推荐)", value: "mock" },
                          { label: "自定义业务场景 (真实业务接口)", value: "business" }
                        ]}
                        disabled={capacityTaskBusy}
                        onChange={(val) => {
                          resetCapacityTask();
                          setCapacityTargetMode(val as "mock" | "business");
                        }}
                      />
                    </Field>

                    {capacityTargetMode === "mock" ? (
                      <>
                        <Field label="Mock 服务端 Agent" required help={<HelpTip text="将在该 Agent 上自动拉起高速 HTTP/TCP Mock 服务，轻松承载海量长连接与高频新建连接。" />}>
                          <Select
                            style={{ width: "100%" }}
                            placeholder="选择 Mock 服务端 Agent"
                            value={targetMockAgent?.id}
                            disabled={capacityTaskBusy}
                            options={availableServerAgents.map((agent) => ({
                              label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : agent.status || "未知"} (${agent.host || agent.base_url})`,
                              value: agent.id,
                              disabled: agent.status !== "online"
                            }))}
                            onChange={(value) => {
                              resetCapacityTask();
                              setMockServerAgentId(String(value));
                              patchModel({ ...model, business: { ...model.business, mockServerAgentId: String(value) } });
                            }}
                          />
                        </Field>
                        <Field label="Mock 服务监听端口" required help={<HelpTip text="完全由您自定义，请确保与 SDP 管理控制台授权策略中的 AllowedIPs 端口保持一致。" />}>
                          <InputNumber
                            min={1}
                            max={65535}
                            style={{ width: "100%" }}
                            value={mockServerPort}
                            disabled={capacityTaskBusy}
                            onChange={(value) => {
                              resetCapacityTask();
                              setMockServerPort(Math.max(1, Number(value) || 10022));
                              patchModel({ ...model, business: { ...model.business, mockServerPort: Math.max(1, Number(value) || 10022) } });
                            }}
                          />
							{servicePortsConflict ? (
								<Typography.Text type="danger" style={{ fontSize: 12 }}>
									与 iperf 吞吐端口 {servicePorts.iperfPort} 相同且在同一台 Agent 上，后启动的一方会绑定失败，请拆分为两个端口。
								</Typography.Text>
							) : null}
							{servicePortsContractProblems.map((problem) => (
								<Typography.Text key={problem} type="warning" style={{ fontSize: 12, display: "block" }}>
									{problem}
								</Typography.Text>
							))}
						</Field>
                      </>
                    ) : (
                      <Field label="业务场景" required help={<HelpTip text="连接目标取自该场景第一个已启用接口。" />}>
                        <Select
                          allowClear
                          style={{ width: "100%" }}
                          placeholder="选择业务场景"
                          value={selectedBusinessScenarioIds[0]}
                          options={model.business.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))}
                          disabled={capacityTaskBusy}
                          onChange={(value) => {
                            resetCapacityTask();
                            patchModel({
                              ...model,
                              wireguardClientSim: {
                                ...model.wireguardClientSim,
                                clientBusiness: {
                                  ...(model.wireguardClientSim.clientBusiness || model.business),
                                  selectedScenarioIds: value ? [String(value)] : []
                                }
                              }
                            });
                          }}
                        />
                      </Field>
                    )}
                  </>
                )}

                <Field label="客户端执行 Agent" span={2} required help={<HelpTip text="支持选择多个在线 Linux Agent 协同分摊创建客户端池，共同承载目标在线用户数。" />}>
                  {remote ? (
                    <div>
                      <Select
                        mode="multiple"
                        allowClear
                        style={{ width: "100%" }}
                        placeholder="选择一个或多个在线客户端 Agent"
                        value={model.wireguardClientSim.selectedAgentIds || []}
                        options={pressureTestAgents.map((agent) => ({
                          label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : agent.status || "未知"} (${agent.host || agent.base_url})`,
                          value: agent.id,
                          disabled: agent.status !== "online"
                        }))}
                        onChange={(value) => {
                          resetCapacityTask();
                          const ids = value as string[];
                          const count = ids.length;
                          const equalWeight = count ? Math.floor(100 / count) : 0;
                          const remainder = count ? 100 - equalWeight * count : 0;
                          const newWeights: Record<string, number> = {};
                          ids.forEach((id, index) => {
                            newWeights[id] = equalWeight + (index === 0 ? remainder : 0);
                          });
                          patchModel({
                            ...model,
                            wireguardClientSim: {
                              ...model.wireguardClientSim,
                              selectedAgentIds: ids,
                              agentWeights: { ...model.wireguardClientSim.agentWeights, ...newWeights }
                            }
                          });
                        }}
                      />
                      {(model.wireguardClientSim.selectedAgentIds?.length || 0) > 0 && (
                        <div style={{ fontSize: 12, color: "#1677ff", marginTop: 4 }}>
                          已选 {model.wireguardClientSim.selectedAgentIds?.length} 个 Agent 协同执行，每个 Agent 平均分摊约 {Math.ceil((capacityTask?.clientCount || tunnelClientCount) / Math.max(1, model.wireguardClientSim.selectedAgentIds?.length || 1))} 个客户端。
                        </div>
                      )}
                    </div>
                  ) : (
                    <Typography.Text type="secondary">本机 Agent 会作为 WireGuard Client 执行。</Typography.Text>
                  )}
                </Field>

                {acceptanceMetric === "concurrent_connections" ? (
                  <Field label="连接模型" span={2}>
                    <Tag color="blue">TCP/TLS 长连接保持</Tag>
                  </Field>
                ) : null}

                {/* 新建连接数/秒：明确短连接建连机制 */}
                {acceptanceMetric === "new_connections" ? (
                  <Field label="连接机制" span={2}>
                    <div style={{ padding: "8px 12px", background: "#f0f5ff", border: "1px solid #adc6ff", borderRadius: 6 }}>
                      <Space>
                        <Tag color="blue">短连接建连模式</Tag>
                        <Typography.Text style={{ fontSize: 12, color: "#2f54eb" }}>
                          连接复用 (Keep-Alive) 已关闭，每次请求均独立经历 TCP/TLS 握手建连与 RBAC 鉴权，评估网关瞬时新建 CPS 上限。
                        </Typography.Text>
                      </Space>
                    </div>
                  </Field>
                ) : null}

                {/* 并发连接：拨号发起速率。目标端口的接受队列有限，全部连接同一瞬
                    刻涌过去会把队列打满并导致集体超时，按速率摊开才能量到真实维持峰值。 */}
                {acceptanceMetric === "concurrent_connections" ? (
                  <Field
                    label="连接发起速率"
                    help={<HelpTip text="每秒发起的连接数（0 = 不限速）。所有客户端的连接会按此速率摊开发起，避免瞬时突发打满目标端口的接受队列。" />}
                  >
                    <InputNumber
                      min={0}
                      max={100000}
                      step={100}
                      addonAfter="连接/秒"
                      style={{ width: "100%" }}
                      value={concurrentDialRps}
                      disabled={capacityTaskBusy}
                      onChange={(value) => {
                        resetCapacityTask();
                        setConcurrentDialRps(Math.max(0, Number(value) || 0));
                      }}
                    />
                  </Field>
                ) : null}

                {acceptanceMetric === "online_users" ? (
                  <Field label="稳态保持观测时长" span={2} help={<HelpTip text="客户端创建就绪后，维持 20s refreshToken 续存保活的观测时间。" />}>
                    <InputNumber
                      min={10}
                      max={3600}
                      addonAfter="秒"
                      style={{ width: "100%" }}
                      value={capacityDurationSec}
                      disabled={capacityTaskBusy}
                      onChange={(value) => {
                        resetCapacityTask();
                        setCapacityDurationSec(Math.max(10, Number(value) || 60));
                      }}
                    />
                  </Field>
                ) : (
                  <Field label="稳定观测时长" help={<HelpTip text="并发连接保持时长或新建连接采样时长。" />}>
                    <InputNumber
                      min={5}
                      max={3600}
                      addonAfter="秒"
                      style={{ width: "100%" }}
                      value={capacityDurationSec}
                      disabled={capacityTaskBusy}
                      onChange={(value) => {
                        resetCapacityTask();
                        setCapacityDurationSec(Math.max(5, Number(value) || 5));
                      }}
                    />
                  </Field>
                )}
              </FieldGrid>

              {/* RBAC 授权状态条：精简卡片替代大段警示 Alert */}
              {acceptanceMetric !== "online_users" && (() => {
                const sc = model.business.scenarios.find((s) => s.id === selectedBusinessScenarioIds[0]);
                const step = sc?.steps?.[0];
                const iface = model.business.interfaces.find((i) => i.id === step?.interface_id);
                const targetUrl = capacityTargetMode === "mock"
                  ? `http://${targetMockAgent?.host || "127.0.0.1"}:${mockServerPort || 10022}/test`
                  : (iface?.url || "");
                const allowedIps = contextStats?.allowedIps || [];
                let rbacOk = true;
                let rbacTarget = "";
                if (targetUrl && allowedIps.length > 0) {
                  const rbac = checkTargetRbac({
                    target: targetUrl,
                    allowedIps,
                    username: effectiveUsername,
                    targetName: iface?.name ? `业务接口【${iface.name}】` : "目标业务服务"
                  });
                  rbacOk = rbac.ok;
                  rbacTarget = `${rbac.serverIp}:${rbac.serverPort}`;
                }
                return (
                  <div style={{ marginTop: 10, padding: "8px 12px", background: rbacOk ? "#f6ffed" : "#fffbe6", border: `1px solid ${rbacOk ? "#b7eb8f" : "#ffe58f"}`, borderRadius: 6, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <Space size={8}>
                      {rbacOk ? <CheckCircleOutlined style={{ color: "#52c41a" }} /> : <InfoCircleOutlined style={{ color: "#faad14" }} />}
                      <Typography.Text style={{ fontSize: 12 }}>
                        <strong>RBAC 策略放行：</strong>
                        {rbacTarget
                          ? `目标 ${rbacTarget} ${rbacOk ? "已在当前账号 AllowedIPs 授权范围内" : "未在当前账号 AllowedIPs 授权范围（将被网关拦截）"}`
                          : "启动前将自动核验 AllowedIPs 策略授权"}
                      </Typography.Text>
                    </Space>
                    {!rbacOk && (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => {
                          const scSelected = model.business.scenarios.find((s) => s.id === selectedBusinessScenarioIds[0]);
                          const stepSelected = scSelected?.steps?.[0];
                          const ifaceSelected = model.business.interfaces.find((i) => i.id === stepSelected?.interface_id);
                          const targetUrlSelected = capacityTargetMode === "mock"
                            ? `http://${targetMockAgent?.host || "127.0.0.1"}:${mockServerPort || 10022}/test`
                            : (ifaceSelected?.url || "");
                          const allowedIpsCurrent = contextStats?.allowedIps || [];
                          const rbacCurrent = checkTargetRbac({ target: targetUrlSelected, allowedIps: allowedIpsCurrent, username: effectiveUsername, targetName: "目标业务服务" });
                          setRbacModalState({
                            open: true,
                            serverIp: rbacCurrent.serverIp,
                            serverPort: rbacCurrent.serverPort,
                            username: effectiveUsername,
                            allowedIps: rbacCurrent.parsedAllowedIps,
                            targetType: "目标业务服务"
                          });
                        }}
                      >
                        前往授权引导
                      </Button>
                    )}
                  </div>
                );
              })()}

              {/* 自动分摊与调度说明 */}
              <div style={{ marginTop: 8, fontSize: 12, color: "#8c8c8c", display: "flex", alignItems: "center", gap: 6 }}>
                <InfoCircleOutlined style={{ color: "#1677ff", flexShrink: 0 }} />
                <span>
                  {acceptanceMetric === "online_users"
                    ? `目标创建 ${onlineUsersTarget} 个独立 WireGuard 客户端，建链后自动以 20s 周期调度 refreshToken 维持在线并监测心跳。`
                    : acceptanceMetric === "concurrent_connections"
                    ? `自动分摊：${tunnelClientCount} 个隧道用户，每个用户平均维持 ${Math.max(1, Math.ceil(concurrentConnectionsTarget / Math.max(1, tunnelClientCount)))} 条长连接。`
                    : `自动分摊：${tunnelClientCount} 个隧道用户，每个用户平均承担 ${Math.max(1, Math.ceil(newConnectionsPerSecTarget / Math.max(1, tunnelClientCount)))} CPS 瞬时建连。`}
                </span>
              </div>
            </Section>
          )}

          {/* 3. 前置就绪核验与操作底栏 (Action Card) */}
          <Section
            collapsible
            id="acc-step-ready"
            storageKey="acc-ready" title="3. 前置就绪核验与执行控制" description="前置条件满足后即可直接在下方启动验收，操作动线顺畅闭环。">
            <div className="acceptance-readiness-list">
              {(acceptanceMetric === "tunnel" ? readiness : capacityReadiness).map((item) => (
                <div key={item.label} className="acceptance-readiness-row">
                  <Tag color={item.ok ? "green" : "red"}>{item.ok ? "就绪" : "待处理"}</Tag>
                  <strong>{item.label}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
            </div>

            {!(acceptanceMetric === "tunnel" ? readiness : capacityReadiness).every((item) => item.ok) ? (
              <Button type="link" icon={<SettingOutlined />} onClick={openAgentSetup} style={{ padding: 0, marginTop: 8 }}>
                去处理执行节点与环境配置 →
              </Button>
            ) : null}

            {/* 操作底栏卡片：整合运行进度、大尺寸 CTA 按钮、二次确认停止与证据入口 */}
            <div className="acceptance-action-card" style={{ marginTop: 14 }}>
              {/* 运行态反馈：准备阶段、保活指示、在线倒计时进度条 */}
              {acceptanceMetric === "tunnel" && pipelineRunning ? (
                <Alert
                  type="info"
                  showIcon
                  icon={<SyncOutlined spin />}
                  message={`全链路执行准备中（已耗时 ${pipelineElapsedSec}s）`}
                  description={`${pipelineStage || "正在初始化环境..."}${probingServer ? "（正在执行 UDP/TCP 连通性预检…）" : ""}`}
                />
              ) : null}

              {acceptanceMetric === "tunnel" && keepaliveTick.active ? (
                <Tag color="cyan" style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", maxWidth: "100%", whiteSpace: "normal", textAlign: "left" }}>
                  <span className="pulse-dot-green" style={{ flexShrink: 0 }} />
                  <span>虚拟隧道保活中（20s/次，最近：{keepaliveTick.lastRefreshAt}）</span>
                </Tag>
              ) : null}

              {acceptanceMetric === "online_users" && capacityTask?.stage === "observing_online" ? (
                <div style={{ padding: "10px 12px", background: "#f6ffed", border: "1px solid #b7eb8f", borderRadius: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                    <Typography.Text strong style={{ color: "#389e0d" }}>
                      <SyncOutlined spin style={{ marginRight: 6 }} />
                      稳态在线保持观测中
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      剩余 <strong>{capacityTask.observeRemainingSec || 0}</strong> 秒 / 共 {capacityTask.durationSec || 60} 秒
                    </Typography.Text>
                  </div>
                  <Progress
                    percent={Math.min(100, Math.round((((capacityTask.durationSec || 60) - (capacityTask.observeRemainingSec || 0)) / (capacityTask.durationSec || 60)) * 100))}
                    status="active"
                    strokeColor="#52c41a"
                  />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6, fontSize: 12 }}>
                    <span>在线客户端: <strong>{wireGuardClientReadyCount}</strong> / {capacityTask.target} ({Math.min(100, Math.round((wireGuardClientReadyCount / Math.max(1, capacityTask.target)) * 100))}%)</span>
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => {
                        setCapacityTask((prev) => prev ? { ...prev, stage: "complete", finalReadyCount: wireGuardClientReadyCount } : prev);
                        message.success("已提前确认在线达标并完成验收！");
                      }}
                    >
                      提前确认达标
                    </Button>
                  </div>
                </div>
              ) : null}

              {capacityTask?.stage === "generating_context" ? (
                <div style={{ padding: "12px 14px", background: "#f0f5ff", border: "1px solid #adc6ff", borderRadius: 6 }}>
                  <Space direction="vertical" style={{ width: "100%" }} size={6}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <Typography.Text strong style={{ color: "#1d39c4" }}>
                        <SyncOutlined spin style={{ marginRight: 6 }} />
                        阶段 1/2: 正在自动生成用户上下文 (已耗时 {contextGenElapsedSec} 秒)...
                      </Typography.Text>
                      <Tag color="blue">目标: {capacityTask.target} 用户</Tag>
                    </div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      已耗时 {contextGenElapsedSec} 秒。正在根据场景「{wireGuardContextScenario?.name || wireGuardContextScenario?.id || "控制器场景"}」自动执行登录认证并换取 WireGuard 策略路由，生成完成后自动进入阶段 2 建立客户端池。
                    </Typography.Text>
                    <Progress
                      percent={Math.min(95, Math.floor((contextGenElapsedSec / Math.max(5, Math.ceil(capacityTask.target / 10))) * 90) + 5)}
                      status="active"
                      strokeColor="#1677ff"
                    />
                  </Space>
                </div>
              ) : null}

              {capacityTaskBusy && capacityTask?.stage !== "observing_online" && capacityTask?.stage !== "generating_context" ? (
                <div style={{ padding: "12px 14px", background: "#f6ffed", border: "1px solid #b7eb8f", borderRadius: 6 }}>
                  <Space direction="vertical" style={{ width: "100%" }} size={6}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <Typography.Text strong style={{ color: "#237804" }}>
                        <SyncOutlined spin style={{ marginRight: 6 }} />
                        {capacityTask?.stage === "waiting_monitoring"
                          ? "客户端池已就绪，正在等待 CPU、磁盘和连接跟踪表完成首轮采样..."
                          : capacityTask?.stage === "topping_up_pool"
                          ? "正在向现有客户端池增量扩容（只补差额，已在线客户端不重建）..."
                          : capacityTask?.stage === "launching_pool" || capacityTask?.stage === "waiting_pool"
                          ? (acceptanceMetric === "online_users" ? "客户端正按编排场景流水上线并建立隧道..." : "正在拉起 WireGuard 隧道客户端池并接入网关...")
                          : capacityTask?.stage === "waiting_business"
                          ? (capacityTask.businessSeen ? "业务压测运行中，正在采集真实连接与稳态证据..." : "业务压测已下发，正在等待 Agent 任务进入运行态...")
                          : "正在通过虚拟隧道向目标服务发起连接与业务测量..."}
                      </Typography.Text>
                      {capacityTask?.stage === "launching_pool" || capacityTask?.stage === "waiting_pool" || capacityTask?.stage === "topping_up_pool" ? (
                        <Tag color="green">已上线就绪: {wireGuardClientReadyCount} / {capacityTask.poolTargetClients}</Tag>
                      ) : null}
                    </div>
                    {capacityTask?.stage === "launching_pool" || capacityTask?.stage === "waiting_pool" || capacityTask?.stage === "topping_up_pool" ? (
                      <>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {capacityTask?.stage === "topping_up_pool"
                              ? `池内已有 ${wireGuardClientReadyCount} 个客户端在线，本次只新增差额补齐到 ${capacityTask.poolTargetClients}（参与压测 ${capacityTask.clientCount} 个），已有客户端不重建、不重新登录。`
                              : acceptanceMetric === "online_users"
                            ? `正在依次执行场景认证、获取访问策略并建立 WireGuard 加密隧道，已上线 ${wireGuardClientReadyCount} 个客户端并进入在线保活。`
                            : "正在为每个虚拟客户端创建网络命名空间、配置 WireGuard 接口与密钥对，并建立加密隧道。"}
                        </Typography.Text>
                        <Progress
                          percent={Math.min(100, Math.round((wireGuardClientCreatedCount / Math.max(1, capacityTask.poolTargetClients)) * 100))}
                          status="active"
                          strokeColor="#52c41a"
                        />
                      </>
                    ) : capacityTask?.stage === "waiting_monitoring" ? (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        首轮采样完成前不启动业务发压，避免监控与业务任务抢占同一个 reverse command 通道。
                      </Typography.Text>
                    ) : capacityTask?.stage === "waiting_business" ? (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        已就绪 {wireGuardClientReadyCount} 个隧道客户端，{capacityTask.businessSeen ? "业务发压与采样正在进行中..." : "等待业务任务汇报运行态..."}
                      </Typography.Text>
                    ) : (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        已就绪 {wireGuardClientReadyCount} 个隧道客户端，正在进行连接保持与业务打流测量...
                      </Typography.Text>
                    )}
                  </Space>
                </div>
              ) : null}

              {tunnelRunning && !pipelineRunning ? (
                <div style={{ padding: "10px 12px", background: "#e6f4ff", border: "1px solid #91caff", borderRadius: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                    <Typography.Text strong style={{ color: "#0958d9" }}>
                      <SyncOutlined spin style={{ marginRight: 6 }} />
                      正在打流采样中（{protocol.toUpperCase()}）
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      已耗时 <strong>{tunnelProgress.elapsedSec}</strong> 秒 / 计划 {tunnelProgress.plannedSec} 秒（{formatDurationSec(tunnelProgress.elapsedSec)}）
                    </Typography.Text>
                  </div>
                  <Progress
                    percent={tunnelProgress.percent}
                    status="active"
                    strokeColor="#1677ff"
                  />
                  <div style={{ marginTop: 6, fontSize: 12 }}>
                    <Typography.Text type="secondary">
                      {tunnelPhase === "starting" ? "正在下发 iperf3 任务…" : `采样进度 ${tunnelProgress.percent}% · 计划 ${formatDurationSec(tunnelProgress.plannedSec)} · 剩余 ${formatDurationSec(tunnelProgress.remainingSec)}`}
                    </Typography.Text>
                  </div>
                </div>
              ) : null}

              {/* 客户端池生命周期与复用控制面板 */}
              {acceptanceMetric !== "tunnel" ? (
                <div style={{ padding: "10px 14px", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <Typography.Text strong style={{ fontSize: 13 }}>客户端池生命周期:</Typography.Text>
                    <Tag color={wireGuardClientReadyCount > 0 ? "blue" : "default"}>
                      {wireGuardClientReadyCount > 0
                        ? `已就绪 ${wireGuardClientReadyCount} 个客户端`
                        : wireGuardClientCreatedCount > 0
                          ? `创建中 ${wireGuardClientCreatedCount} 个客户端`
                          : "未建池（启动时自动建池）"}
                    </Tag>
                    {wireGuardClientReadyCount > 0 ? (
                      <Checkbox
                        checked={reuseExistingPool}
                        onChange={(e) => setReuseExistingPool(e.target.checked)}
                        disabled={capacityTaskBusy || wireGuardClientsRunning}
                      >
                        复用已有客户端池（免去重复建池）
                      </Checkbox>
                    ) : null}
                  </div>
                  <Popconfirm
                    title="确认销毁/清理客户端池？"
                    description="将清理所选 Agent 上的所有 WireGuard 网络命名空间、虚拟网卡接口及保活进程，释放系统资源。"
                    okText="确认销毁"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    disabled={capacityTaskBusy || wireGuardClientsRunning || (!wireGuardClientsJobs.length && wireGuardClientReadyCount <= 0)}
                    onConfirm={handleCleanupPool}
                  >
                    <Button
                      danger
                      size="small"
                      icon={<DeleteOutlined />}
                      loading={cleaningPool}
                      disabled={capacityTaskBusy || wireGuardClientsRunning || (!wireGuardClientsJobs.length && wireGuardClientReadyCount <= 0)}
                    >
                      销毁客户端池
                    </Button>
                  </Popconfirm>
                </div>
              ) : null}

              {/* 主操作按钮组 */}
              {/* 主按钮 flex:1 + 固定宽度的「停止」在窄栏会撑破卡片，允许主按钮收缩并压低内边距 */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, width: "100%", minWidth: 0 }}>
                {(() => {
                  const isTunnel = acceptanceMetric === "tunnel";
                  const isRunning = isTunnel
                    ? (tunnelRunning || pipelineRunning || peakProbeActive)
                    : (capacityTaskBusy || capacityPeakProbeActive);
                  const allReady = (isTunnel ? readiness : capacityReadiness).every((i) => i.ok);
                  const unreadyItems = (isTunnel ? readiness : capacityReadiness).filter((i) => !i.ok).map((i) => i.label);

                  const btnNode = (
                    <Button
                      type="primary"
                      size="large"
                      className="acceptance-cta-btn"
                      style={{ flex: "1 1 0", minWidth: 0, overflow: "hidden" }}
                      icon={<CheckCircleOutlined />}
                      loading={isTunnel
                        ? (tunnelPhase === "starting" || peakProbe?.status === "launching" || pipelineRunning)
                        : (capacityTaskBusy || capacityPeakProbeActive)}
                      disabled={!isRunning && !allReady}
                      onClick={isTunnel
                        ? (acceptanceMode === "peak" ? startPeakProbe : startAcceptance)
                        : capacityPeakMode === "peak"
                          ? () => { void startCapacityProbe(); }
                          : () => { setCapacityPeakProbe(null); void startCapacityAcceptance(); }}
                    >
                      {isRunning
                        ? (isTunnel
                            ? (pipelineRunning ? "准备全链路环境..." : "打流采样中...")
                            : capacityPeakMode === "peak"
                              ? (capacityPeakProbe?.status === "launching" ? "准备下一档..." : "容量峰值探测中...")
                              : (capacityTask?.stage === "generating_context" ? `生成上下文中 (${contextGenElapsedSec}s)...` : "任务执行中..."))
                        : (isTunnel
                            ? (acceptanceMode === "peak" ? "开始峰值探测" : "开始隧道吞吐验收")
                            : capacityPeakMode === "peak"
                              ? `开始${capacityMetricLabel(acceptanceMetric)}峰值探测`
                              : `开始${capacityMetricLabel(acceptanceMetric)}验收`)}
                    </Button>
                  );

                  if (!isRunning && !allReady) {
                    return (
                      <Tooltip title={`尚有前置条件待就绪: ${unreadyItems.join("、")}，请核对上方配置`}>
                        <span style={{ flex: 1, display: "inline-block" }}>{btnNode}</span>
                      </Tooltip>
                    );
                  }
                  return btnNode;
                })()}

                <Popconfirm
                  title="确定要停止正在执行的验收任务吗？"
                  description="停止后当前任务将立即中断，已采集到的数据将保留供分析。"
                  okText="确认停止"
                  cancelText="继续执行"
                  okButtonProps={{ danger: true }}
                  disabled={acceptanceMetric === "tunnel" ? (!tunnelRunning && !pipelineRunning) : !capacityTaskBusy}
                  onConfirm={async () => {
                    if (acceptanceMetric === "tunnel") {
                      if (keepaliveTimerRef.current) {
                        window.clearInterval(keepaliveTimerRef.current);
                        keepaliveTimerRef.current = null;
                      }
                      setKeepaliveTick({ active: false, lastRefreshAt: "" });
                      await stopTunnelTest();
                    } else {
                      if (capacityTask?.stage === "waiting_business") {
                        await stopBusinessTest();
                      } else {
                        if (stopWireGuardObserve) {
                          await stopWireGuardObserve().catch(() => {});
                        }
                        await stopWireGuardClients();
                      }
                      setCapacityTask((prev) => prev ? { ...prev, stage: "failed" } : null);
                      const stopHistoryId = capacityPeakProbe?.historyId || capacityProbeHistoryIdRef.current;
                      if (stopHistoryId) finalizeMonitoringForWorkload(stopHistoryId).catch(() => undefined);
                      setCapacityPeakProbe((prev) => prev && ["launching", "awaiting"].includes(prev.status)
                        ? { ...prev, status: "inconclusive", explanation: "用户停止了峰值探测。" }
                        : prev);
                      capacityProbeHistoryIdRef.current = null;
                    }
                  }}
                >
                  <Button
                    danger
                    size="large"
                    className="acceptance-cta-btn"
                    icon={<StopOutlined />}
                    style={{ flex: "0 0 auto" }}
                    disabled={acceptanceMetric === "tunnel" ? (!tunnelRunning && !pipelineRunning) : !capacityTaskBusy}
                  >
                    停止
                  </Button>
                </Popconfirm>
              </div>

              {/* 辅助操作链接 */}
              {/* 左栏在 1280 下只有 ~390px，三个按钮不换行会把「进入专项诊断」挤出卡片 */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
                <Space wrap>
                  {acceptanceMetric === "tunnel" ? (
                    <Button size="small" icon={<CloudServerOutlined />} onClick={openTunnelResult} disabled={!tunnelJobs.length && !tunnelDisplayRows.length}>
                      查看原始链路证据
                    </Button>
                  ) : (
                    <Button size="small" icon={<CloudServerOutlined />} onClick={() => { setView("result"); setResultSubView("wireguard"); }} disabled={!businessSummaryRaw && !wireGuardClientHealthRows.length}>
                      查看原始证据
                    </Button>
                  )}
                  <Dropdown
                    menu={{
                      items: [
                        { key: "md", label: "Markdown 报告（结论 + 趋势图）" },
                        { key: "html", label: "HTML 报告（结论 + 趋势图）" },
                        { key: "csv", label: "CSV 数据（结论 + 采样明细）" },
                        { key: "json", label: "JSON 数据（含 SVG 图）" }
                      ],
                      onClick: ({ key }) => { void exportAcceptanceReport(key as "md" | "html" | "csv" | "json"); }
                    }}
                  >
                    <Button size="small" icon={<DownloadOutlined />}>导出验收报告</Button>
                  </Dropdown>
                </Space>
                <Button size="small" type="link" onClick={() => setView("run")}>
                  进入专项诊断 →
                </Button>
              </div>
            </div>
          </Section>
        </div>

        {/* 右侧：实时监控与综合验收看板 (60% 宽) */}
        <div className="acceptance-pane-right">
          {/* 1. 验收结论 Banner */}
          {(() => {
            const isTunnel = acceptanceMetric === "tunnel";
            // 无法判定/未达标时把首个业务失败样本摆到横幅上：连接类验收拿不到证据时，
            // 只有失败样本能说明是隧道没建连、目标不可达还是被测节点拒绝。
            const firstBusinessFailure = (() => {
              const samples = Array.isArray(businessSummaryRaw?.failure_samples) ? businessSummaryRaw.failure_samples : [];
              const sample = samples.find((item: any) => item?.error_msg || item?.error_type) || samples[0];
              if (!sample) return "";
              const detail = [sample.error_type, sample.error_msg].filter(Boolean).join(": ");
              if (!detail) return "";
              return `首个失败样本：${sample.user || "-"} ${detail}${sample.status_code ? ` (HTTP ${sample.status_code})` : ""}`;
            })();
            let bannerClass = "idle";
            let verdictTag = <Tag color="default">待执行 IDLE</Tag>;
            let titleText = "";
            let descText = "";
            let rateText = "";
            let verdictState: AcceptanceVerdictState | "" = "";
            // 结论永远归到当前视图正在看的指标。页面大量分支读的是 acceptanceMetric，
            // 这里却用 selectedCapacityMetric / capacityTaskMetric，页签一切换就会把
            // 旧指标的结论按新指标写进历史仓库。
            let verdictMetric: AcceptanceMetricKey = isTunnel ? "tunnel" : (selectedCapacityMetric || "online_users");
            let verdictTarget = 0;
            let verdictActual: number | null = null;
            let verdictUnit = "";
            let verdictProbeRows: AcceptanceProbeRow[] | undefined;

            if (isTunnel) {
              if (taskResult.state === "pass") {
                bannerClass = "pass";
                verdictTag = <Tag color="success" icon={<CheckCircleOutlined />}>达标 PASS</Tag>;
                titleText = `最大隧道吞吐量：达标 (${taskResult.actualMbps?.toFixed(1)} / ${activeTargetMbps} Mbps)`;
                rateText = `达成率 ${((Number(taskResult.actualMbps || 0) / activeTargetMbps) * 100).toFixed(1)}%`;
                verdictState = "pass";
                verdictTarget = activeTargetMbps;
                verdictActual = taskResult.actualMbps === undefined ? null : Number(taskResult.actualMbps);
                verdictUnit = "Mbps";
              } else if (taskResult.state === "fail") {
                bannerClass = "fail";
                verdictTag = <Tag color="error" icon={<CloseCircleOutlined />}>未达标 FAIL</Tag>;
                titleText = `最大隧道吞吐量：未达标 (${taskResult.actualMbps === undefined ? "-" : taskResult.actualMbps.toFixed(1)} / ${activeTargetMbps} Mbps)`;
                verdictState = "fail";
                verdictTarget = activeTargetMbps;
                verdictActual = taskResult.actualMbps === undefined ? null : Number(taskResult.actualMbps);
                verdictUnit = "Mbps";
                rateText = taskResult.actualMbps ? `达成率 ${((Number(taskResult.actualMbps) / activeTargetMbps) * 100).toFixed(1)}%` : "未测得有效吞吐";
              } else if (tunnelRunning || pipelineRunning || peakProbeActive) {
                bannerClass = "running";
                verdictTag = <Tag color="processing" icon={<SyncOutlined spin />}>执行中 RUNNING</Tag>;
                titleText = `最大隧道吞吐量：正在采样... (目标保证线: ${activeTargetMbps} Mbps)`;
                rateText = liveTunnelTiming?.value ? `已耗时 ${liveTunnelTiming.value}` : "采样中";
              } else {
                titleText = `最大隧道吞吐量：准备就绪 (保证线: ${activeTargetMbps} Mbps)`;
                rateText = "基准线";
              }
              descText = acceptanceMode === "peak" && peakProbe ? peakProbe.explanation : taskResult.explanation;
            } else if (capacityPeakMode === "peak" && capacityPeakProbe
              && ["complete", "inconclusive", "agent_limited"].includes(capacityPeakProbe.status)) {
              // 探测收尾后不再用"最后一档达标/未达标"冒充结论：最后一档是二分上界，
              // 天然不达标。这里报的是已经过验证的最高档，以及为什么会停在这里。
              const peakMetric = capacityTaskMetric || selectedCapacityMetric || "online_users";
              const unit = capacityMetricUnit(peakMetric);
              const passedRecords = capacityPeakProbe.records.filter((record) => record.state === "pass");
              const verifiedPeak = passedRecords.length ? Math.max(...passedRecords.map((record) => record.target)) : 0;
              const bestActual = passedRecords.length
                ? Math.max(...passedRecords.map((record) => Number(record.actual ?? 0)))
                : Math.max(0, ...capacityPeakProbe.records.map((record) => Number(record.actual ?? 0)));
              const agentLimited = capacityPeakProbe.status === "agent_limited";
              // 起始档就是终态且从未有过达标档时，没有"已验证峰值"可言。
              // 这种情况必须报未达标（有效证据实测低于目标），绝不能因为
              // Math.max(0, ...) 兜底成 0 就挂上绿色"峰值已收敛 0 连接"。
              const noVerifiedPeak = capacityPeakProbe.status === "complete" && passedRecords.length === 0;
              bannerClass = noVerifiedPeak ? "fail" : capacityPeakProbe.status === "complete" ? "pass" : "idle";
              verdictTag = agentLimited
                ? <Tag color="warning" icon={<InfoCircleOutlined />}>发压端触顶</Tag>
                : capacityPeakProbe.status === "inconclusive"
                  ? <Tag color="warning" icon={<InfoCircleOutlined />}>无法判定</Tag>
                  : noVerifiedPeak
                    ? <Tag color="error" icon={<CloseCircleOutlined />}>未达标 FAIL</Tag>
                  : <Tag color="success" icon={<CheckCircleOutlined />}>峰值已收敛</Tag>;
              titleText = agentLimited
                ? `发压端资源先到顶，已验证峰值 ${verifiedPeak} ${unit}（实测 ${bestActual} ${unit}）`
                : capacityPeakProbe.status === "inconclusive"
                  ? `峰值探测未取得结论 (已验证 ${verifiedPeak} ${unit})`
                  : noVerifiedPeak
                    ? `${capacityMetricLabel(peakMetric)}：未达标 (${bestActual} / ${capacityPeakProbe.records[0]?.target ?? 0} ${unit})`
                  : `峰值已收敛：${verifiedPeak} ${unit} (共 ${capacityPeakProbe.records.length} 档)`;
              rateText = agentLimited
                ? `发压端建议上限 ${agentGate.suggested ?? "-"} 用户`
                : noVerifiedPeak
                  ? `起始档未达标，共 ${capacityPeakProbe.records.length} 档`
                  : `已完成 ${capacityPeakProbe.records.length} 档`;
              descText = capacityPeakProbe.explanation;
              verdictMetric = peakMetric;
              verdictState = noVerifiedPeak ? "fail" : capacityPeakProbe.status === "complete" ? "pass" : "inconclusive";
              verdictTarget = noVerifiedPeak ? (capacityPeakProbe.records[0]?.target ?? 0) : verifiedPeak;
              verdictActual = bestActual;
              verdictUnit = unit;
              verdictProbeRows = capacityPeakProbe.records.map((record) => ({
                target: record.target,
                actual: record.actual,
                state: record.state,
                explanation: record.explanation
              }));
            } else if (acceptanceMetric === "online_users") {
              const target = capacityTask?.target || onlineUsersTarget;
              const verdict = capacityBannerVerdict({ stage: capacityTask?.stage, busy: capacityTaskBusy, resultState: capacityResult?.state });
              const judgedReadyCount = capacityTask?.finalReadyCount ?? wireGuardClientReadyCount;
              if (verdict === "pass") {
                bannerClass = "pass";
                verdictTag = <Tag color="success" icon={<CheckCircleOutlined />}>达标 PASS</Tag>;
                titleText = `最大在线用户数：达标 (${judgedReadyCount} / ${target} 用户)`;
                rateText = `在线率 ${((judgedReadyCount / Math.max(1, target)) * 100).toFixed(1)}%`;
                verdictState = "pass";
                verdictTarget = target;
                verdictActual = judgedReadyCount;
                verdictUnit = "用户";
                descText = `在 ${capacityTask?.durationSec || 60} 秒稳态保持期内，最低就绪保持 ${judgedReadyCount}/${target} 个客户端在线且 Token 续存正常。`;
              } else if (verdict === "fail") {
                bannerClass = "fail";
                verdictTag = <Tag color="error" icon={<CloseCircleOutlined />}>未达标 FAIL</Tag>;
                titleText = `最大在线用户数：未达标 (${judgedReadyCount} / ${target} 用户)`;
                rateText = `在线率 ${((judgedReadyCount / Math.max(1, target)) * 100).toFixed(1)}%`;
                verdictState = "fail";
                verdictTarget = target;
                verdictActual = judgedReadyCount;
                verdictUnit = "用户";
                descText = capacityResult?.state === "inconclusive"
                  ? capacityResult.explanation
                  : `稳态保持期内最低就绪 ${judgedReadyCount}/${target} 个客户端在线（要求 >= 目标值 ${target}）。`;
                } else if (capacityResult?.state === "inconclusive" && capacityTask && !capacityTaskBusy) {
                bannerClass = "idle";
                verdictTag = <Tag color="warning" icon={<InfoCircleOutlined />}>无法判定</Tag>;
                titleText = `最大在线用户数：无法判定 (${judgedReadyCount} / ${target} 用户)`;
                rateText = `已就绪 ${judgedReadyCount} 人`;
                descText = capacityResult.explanation;
                verdictState = "inconclusive";
                verdictTarget = target;
                verdictActual = judgedReadyCount;
                verdictUnit = "用户";
                } else if (capacityTask?.stage === "generating_context") {
                  bannerClass = "running";
                  verdictTag = <Tag color="processing" icon={<SyncOutlined spin />}>预生成阶段（旧模式）</Tag>;
                  titleText = `最大在线用户数：正在自动批量生成上下文 (${contextGenElapsedSec}s)`;
                  rateText = `已耗时 ${contextGenElapsedSec}s · 阶段 1/2`;
                  descText = `旧模式预生成流程，仅用于兼容历史任务。新任务已改为流式流水上线，不再预先批量生成上下文。`;
                } else if (capacityTaskBusy) {
                bannerClass = "running";
                verdictTag = <Tag color="processing" icon={<SyncOutlined spin />}>
                  {capacityTask?.stage === "observing_online" ? "稳态保持中 RUNNING" : "客户端池拉起中 RUNNING"}
                </Tag>;
                titleText = capacityTask?.stage === "observing_online"
                  ? `最大在线用户数：稳态保持观测中 (剩余 ${capacityTask.observeRemainingSec || 0} 秒)`
                  : `最大在线用户数：正在批量拉起客户端池 (已创建 ${wireGuardClientCreatedCount} / ${target}，就绪 ${wireGuardClientReadyCount})`;
                rateText = capacityTask?.stage === "observing_online"
                  ? `当前就绪: ${wireGuardClientReadyCount} (${((wireGuardClientReadyCount / Math.max(1, target)) * 100).toFixed(1)}%)`
                  : `已创建 ${wireGuardClientCreatedCount} / ${target} (${((wireGuardClientCreatedCount / Math.max(1, target)) * 100).toFixed(1)}%)`;
                descText = capacityTask?.stage === "observing_online"
                  ? `正在维持 ${wireGuardClientReadyCount}/${target} 个虚拟隧道客户端在线，20s 周期 refreshToken 持续保活调度中。`
                  : `正在为每个虚拟客户端创建网络命名空间并建立加密隧道。已创建 ${wireGuardClientCreatedCount} 个，握手就绪 ${wireGuardClientReadyCount} 个。`;
              } else {
                titleText = `最大在线用户数：准备就绪 (目标: ${target} 用户)`;
                rateText = "基准线";
                descText = `将创建 ${target} 个独立命名空间客户端，并在建链后维持 ${capacityDurationSec} 秒稳态在线观测。`;
              }
            } else if (acceptanceMetric === "concurrent_connections") {
              const target = capacityTask?.target || capacityInputTarget;
              const maxConn = Number(businessSummaryRaw?.capacity?.max_business_tcp_tls_connections || 0);
              const isPass = capacityResult?.state === "pass";
              const isFail = capacityResult?.state === "fail";
              if (isPass) {
                bannerClass = "pass";
                verdictTag = <Tag color="success" icon={<CheckCircleOutlined />}>达标 PASS</Tag>;
                titleText = `最大并发连接数：达标 (${maxConn} / ${target} 连接)`;
                verdictState = "pass";
                verdictTarget = target;
                verdictActual = maxConn;
                verdictUnit = "连接";
                rateText = `达成率 ${((maxConn / Math.max(1, target)) * 100).toFixed(1)}%`;
              } else if (isFail) {
                bannerClass = "fail";
                verdictTag = <Tag color="error" icon={<CloseCircleOutlined />}>未达标 FAIL</Tag>;
                titleText = `最大并发连接数：未达标 (${maxConn} / ${target} 连接)`;
                verdictState = "fail";
                verdictTarget = target;
                verdictActual = maxConn;
                verdictUnit = "连接";
                rateText = `达成率 ${((maxConn / Math.max(1, target)) * 100).toFixed(1)}%`;
              } else if (capacityTaskBusy) {
                bannerClass = "running";
                verdictTag = <Tag color="processing" icon={<SyncOutlined spin />}>执行中 RUNNING</Tag>;
                titleText = "最大并发连接数：正在测量并发连接...";
                rateText = `当前维持: ${maxConn}`;
              } else if (capacityResult?.state === "inconclusive" && capacityTask) {
                bannerClass = "idle";
                verdictTag = <Tag color="warning" icon={<InfoCircleOutlined />}>无法判定</Tag>;
                titleText = `最大并发连接数：无法判定 (${maxConn} / ${target} 连接)`;
                verdictState = "inconclusive";
                verdictTarget = target;
                verdictActual = maxConn;
                verdictUnit = "连接";
                rateText = `实测维持 ${maxConn}`;
              } else {
                titleText = `最大并发连接数：准备就绪 (目标: ${target} 连接)`;
                rateText = "基准线";
              }
              descText = [capacityResult?.explanation || `将在 ${tunnelClientCount} 个隧道客户端内并发发起并保持 ${target} 条长连接。`, firstBusinessFailure].filter(Boolean).join("。");
            } else {
              const target = capacityTask?.target || capacityInputTarget;
              const cpsPeak = Number(businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak || 0);
              const isPass = capacityResult?.state === "pass";
              const isFail = capacityResult?.state === "fail";
              if (isPass) {
                bannerClass = "pass";
                verdictTag = <Tag color="success" icon={<CheckCircleOutlined />}>达标 PASS</Tag>;
                titleText = `新建连接数/秒：达标 (稳态 ${Number(capacityResult?.actual ?? cpsPeak).toFixed(0)} / ${target} CPS)`;
                verdictState = "pass";
                verdictTarget = target;
                verdictActual = Number(capacityResult?.actual ?? cpsPeak);
                verdictUnit = "CPS";
                rateText = `达成率 ${((Number(capacityResult?.actual ?? cpsPeak) / Math.max(1, target)) * 100).toFixed(1)}%`;
              } else if (isFail) {
                bannerClass = "fail";
                verdictTag = <Tag color="error" icon={<CloseCircleOutlined />}>未达标 FAIL</Tag>;
                titleText = `新建连接数/秒：未达标 (稳态 ${Number(capacityResult?.actual ?? cpsPeak).toFixed(0)} / ${target} CPS，峰值 ${cpsPeak.toFixed(0)})`;
                verdictState = "fail";
                verdictTarget = target;
                verdictActual = Number(capacityResult?.actual ?? cpsPeak);
                verdictUnit = "CPS";
                rateText = `达成率 ${((Number(capacityResult?.actual ?? cpsPeak) / Math.max(1, target)) * 100).toFixed(1)}%`;
              } else if (capacityTaskBusy) {
                bannerClass = "running";
                verdictTag = <Tag color="processing" icon={<SyncOutlined spin />}>执行中 RUNNING</Tag>;
                titleText = "新建连接数/秒：正在测量稳态新建速率...";
                rateText = `当前峰值: ${cpsPeak.toFixed(0)} CPS`;
              } else if (capacityResult?.state === "inconclusive" && capacityTask) {
                bannerClass = "idle";
                verdictTag = <Tag color="warning" icon={<InfoCircleOutlined />}>无法判定</Tag>;
                titleText = `新建连接数/秒：无法判定 (目标 ${target} CPS)`;
                verdictState = "inconclusive";
                verdictTarget = target;
                verdictActual = cpsPeak;
                verdictUnit = "CPS";
                rateText = `启动峰值 ${cpsPeak.toFixed(0)} CPS`;
              } else {
                titleText = `新建连接数/秒：准备就绪 (目标: ${target} CPS)`;
                rateText = "基准线";
              }
              descText = [capacityResult?.explanation || `将在 ${tunnelClientCount} 个隧道客户端内关闭连接复用发起持续新建请求，评估网关 CPS 极限。`, firstBusinessFailure].filter(Boolean).join("。");
            }

            // 资源门禁在业务终态落定后同步刷新横幅，页面结论与导出记录保持一致。
            const resourceAssessment = verdictState && model.monitoring.enabled
              ? evaluateAcceptanceResources(monitoringSnapshot)
              : null;
            if (resourceAssessment && resourceAssessment.state !== "pass") {
              bannerClass = resourceAssessment.state === "fail" ? "fail" : "idle";
              verdictTag = resourceAssessment.state === "fail"
                ? <Tag color="error" icon={<CloseCircleOutlined />}>资源红线 FAIL</Tag>
                : <Tag color="warning" icon={<InfoCircleOutlined />}>资源证据不完整</Tag>;
              titleText = `${titleText}；${resourceAssessment.state === "fail" ? "资源红线未满足" : "资源无法完整判定"}`;
              descText = [descText, resourceAssessment.summary].filter(Boolean).join("。 ");
            }

            const nextVerdict: AcceptanceVerdictRecord | null = verdictState
              ? {
                metric: verdictMetric,
                metricLabel: acceptanceMetricLabel(verdictMetric),
                state: verdictState,
                target: verdictTarget,
                actual: verdictActual,
                unit: verdictUnit,
                headline: titleText,
                rateText,
                description: descText,
                firstFailure: firstBusinessFailure || undefined,
                judgedAt: new Date().toLocaleString(),
                agents: onlineClients.map((agent) => agentName(agent)),
                targetEndpoint: verdictMetric === "tunnel"
                  ? `${model.tunnel.server}:${model.tunnel.port}`
                  : verdictMetric === "online_users"
                    ? model.environment?.businessBaseUrl || model.business.interfaces?.[0]?.url || undefined
                    // 并发/新建连接两项如果跑的是内置 Mock，报告里的目标必须是真正
                    // 被压的那个 Mock 端点，而不是环境里排第一的业务接口。
                    : capacityTargetMode === "mock"
                      ? `http://${targetMockAgent?.host || "127.0.0.1"}:${mockServerPort || 10022}/test`
                      : (() => {
                          const scenario = model.business.scenarios.find((item) => item.id === selectedBusinessScenarioIds[0]);
                          const iface = model.business.interfaces.find((item) => item.id === scenario?.steps?.[0]?.interface_id);
                          return iface?.url || model.environment?.businessBaseUrl || model.business.interfaces?.[0]?.url || undefined;
                        })(),
                seriesTitle: verdictMetric === "tunnel"
                  ? "隧道接收速率"
                  : verdictMetric === "online_users"
                    ? "就绪客户端数"
                    : verdictMetric === "concurrent_connections"
                      ? "客户端维持连接"
                      : "实测新建速率(CPS)",
                series: verdictMetric === "tunnel"
                  ? tunnelRows.map((row, index) => ({
                    time: String((row as { sampledAt?: string }).sampledAt || `#${index + 1}`),
                    value: Number((row as { receivedMbps?: unknown; sentMbps?: unknown }).receivedMbps
                      ?? (row as { sentMbps?: unknown }).sentMbps) || 0
                  }))
                  : verdictMetric === "online_users"
                    ? onlineUsersPoints.map((point) => ({ time: point.time, value: Number(point.online) || 0 }))
                    : connectionPoints.map((point) => ({
                      time: point.time,
                      value: verdictMetric === "concurrent_connections"
                        ? Number(point.clientConnections) || 0
                        : Number(point.newConnectionsPerSec) || 0
                    })),
                probeRows: verdictProbeRows,
              }
              : null;
            // 将本次验收所属的资源快照和业务结论绑定，导出/历史恢复使用同一证据。
            acceptanceVerdictRef.current = nextVerdict
              ? (model.monitoring.enabled ? attachAcceptanceResources(nextVerdict, monitoringSnapshot) : nextVerdict)
              : null;

            return (
              <div className={`acceptance-kpi-banner ${bannerClass}`}>
                <div style={{ flex: 1 }}>
                  <Space size={8} align="center">
                    {verdictTag}
                    <Typography.Text strong style={{ fontSize: 15 }}>
                      {titleText}
                    </Typography.Text>
                  </Space>
                  <Typography.Paragraph type="secondary" style={{ margin: "6px 0 0 0", fontSize: 13 }}>
                    {descText}
                  </Typography.Paragraph>
                </div>
                {rateText ? (
                  <Tag color={bannerClass === "pass" ? "green" : bannerClass === "fail" ? "red" : bannerClass === "running" ? "blue" : "default"} style={{ fontSize: 14, padding: "4px 12px", height: "auto" }}>
                    {rateText}
                  </Tag>
                ) : null}
              </div>
            );
          })()}

          {/* 2. 统一收敛的核心 KPI 矩阵 (5 个核心 Tile，杜绝任何重复) */}
          {/* 读数带与 ControlResultView 的结论区同款：目标、实测、达成率、状态一行读完，
              未测得的值显示「—」而不是 0；口径说明收进标题右侧的「口径」提示，不再常驻。 */}
          <Section
            collapsible
            storageKey="acc-summary"
            title="核心指标与结论"
            extra={
              <Tooltip title="所有结论均基于服务端接收侧汇总或实际连接峰值核验；未测得或样本不足的指标显示「—」，不显示 0。">
                <span className="acceptance-summary-note">
                  口径 <QuestionCircleOutlined />
                </span>
              </Tooltip>
            }
          >
            {acceptanceMetric === "tunnel" ? (
              <MetricStrip
                items={[
                  { label: acceptanceMode === "peak" ? "当前探测档" : "任务目标", value: activeTargetMbps, suffix: "Mbps" },
                  {
                    label: taskResult.measurement === "offered" ? "当前发送" : "接收实测",
                    value: taskResult.actualMbps === undefined ? "—" : taskResult.actualMbps.toFixed(1),
                    suffix: "Mbps",
                    tone: taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : "default",
                    hint: taskResult.measurement === "offered" ? "运行中观测" : "以接收汇总判定"
                  },
                  {
                    label: "达成率",
                    value: taskResult.actualMbps ? `${((taskResult.actualMbps / activeTargetMbps) * 100).toFixed(1)}%` : "—",
                    tone: taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : "default"
                  },
                  {
                    label: acceptanceMode === "peak" ? "探测状态" : "任务状态",
                    value: acceptanceMode === "peak" && peakProbe ? peakProbeLabel(peakProbe.status) : stateLabel(taskResult.state),
                    tone: taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "running" ? "warning" : "default",
                    emphasis: "text"
                  },
                  { label: "执行耗时", value: liveTunnelTiming?.value || "—", hint: liveTunnelTiming?.footnote }
                ]}
              />
            ) : acceptanceMetric === "online_users" ? (
              <MetricStrip
                items={[
                  { label: "目标在线用户", value: capacityTask?.target || onlineUsersTarget, suffix: "用户" },
                  {
                    label: "实测就绪在线",
                    value: capacityResult ? wireGuardClientReadyCount : "—",
                    suffix: capacityResult ? "用户" : undefined,
                    tone: capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default",
                    hint: capacityResult ? undefined : "尚未启动，启动后按就绪客户端实时计数"
                  },
                  {
                    label: "在线达成率",
                    value: capacityResult
                      ? `${((wireGuardClientReadyCount / Math.max(1, capacityTask?.target || onlineUsersTarget)) * 100).toFixed(1)}%`
                      : "—",
                    tone: capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default"
                  },
                  // 两个数分开报：Agent 建议容量是发压端自己的资源上限，实测就绪才是被测侧表现。
                  // 合在一起看会把"压不动"误读成"节点带不动"。
                  {
                    label: "Agent 建议容量",
                    value: agentGate.suggested ?? "—",
                    suffix: agentGate.suggested !== undefined ? "用户" : undefined,
                    tone: agentGate.exhausted ? "warning" : "default",
                    hint: agentGate.exhausted
                      ? `已到发压端上限（余量 ${agentGate.headroom ?? 0}）`
                      : agentGate.suggested !== undefined
                        ? `未占用时余量 ${agentGate.headroom ?? "—"}`
                        : "未取得 Agent 资源快照"
                  },
                  {
                    label: "Token 续存率",
                    value: wireGuardTokenKeepaliveTotals.attempts > 0
                      ? `${((wireGuardTokenKeepaliveTotals.succeeded / wireGuardTokenKeepaliveTotals.attempts) * 100).toFixed(1)}%`
                      : (capacityTask?.stage === "observing_online" ? "等待首轮续存" : (wireGuardClientReadyCount > 0 ? "稳态保持中启动" : "—")),
                    tone: wireGuardTokenKeepaliveTotals.failed > 0 ? "error" : wireGuardTokenKeepaliveTotals.succeeded > 0 ? "success" : "default",
                    emphasis: "text",
                    hint: wireGuardTokenKeepaliveTotals.attempts > 0
                      ? `成功 ${wireGuardTokenKeepaliveTotals.succeeded} / 失败 ${wireGuardTokenKeepaliveTotals.failed}`
                      : (capacityTask?.stage === "observing_online" ? "稳态期持续保活" : "建池完成后每20s保活")
                  },
                  {
                    label: "稳态保持状态",
                    value: capacityTask?.stage === "generating_context" ? "预生成（旧模式）" : capacityTask?.stage === "observing_online" ? "稳态保持中" : stateLabel(capacityResult?.state || "not_measured"),
                    tone: capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : capacityTaskBusy ? "warning" : "default",
                    emphasis: "text",
                    hint: capacityTask?.stage === "observing_online" ? `剩余 ${capacityTask?.observeRemainingSec ?? 0} 秒` : undefined
                  }
                ]}
              />
            ) : acceptanceMetric === "concurrent_connections" ? (
              <MetricStrip
                items={[
                  { label: "目标并发连接", value: capacityTask?.target || capacityInputTarget, suffix: "连接" },
                  {
                    label: "发压端维持峰值",
                    value: businessSummaryRaw?.capacity?.max_business_tcp_tls_connections != null
                      ? Number(businessSummaryRaw.capacity.max_business_tcp_tls_connections)
                      : "—",
                    suffix: businessSummaryRaw?.capacity?.max_business_tcp_tls_connections != null ? "连接" : undefined,
                    tone: capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default",
                    hint: businessSummaryRaw?.capacity?.max_business_tcp_tls_connections != null ? undefined : "尚无实测数据"
                  },
                  {
                    label: "后端实时维持",
                    value: backendActiveConns ?? "—",
                    suffix: backendActiveConns !== undefined ? "连接" : undefined,
                    tone: backendActiveConns !== undefined && backendActiveConns >= (capacityTask?.target || capacityInputTarget) * 0.95 ? "success" : "default",
                    hint: backendActiveConns !== undefined ? undefined : "未取得后端连接统计"
                  },
                  {
                    label: "新建连接峰值",
                    value: businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak != null
                      ? Number(businessSummaryRaw.capacity.new_business_connections_per_sec_peak).toFixed(0)
                      : "—",
                    suffix: businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak != null ? "CPS" : undefined
                  },
                  {
                    label: "参与客户端数",
                    value: capacityTask?.clientCount || tunnelClientCount,
                    suffix: "用户"
                  }
                ]}
              />
            ) : (
              <MetricStrip
                items={[
                  { label: "目标新建速率", value: capacityTask?.target || capacityInputTarget, suffix: "CPS" },
                  {
                    label: "稳态新建速率",
                    value: capacityResult?.actual != null
                      ? Number(capacityResult.actual).toFixed(0)
                      : businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak != null
                        ? Number(businessSummaryRaw.capacity.new_business_connections_per_sec_peak).toFixed(0)
                        : "—",
                    suffix: capacityResult?.actual != null || businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak != null ? "CPS" : undefined,
                    tone: capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default",
                    hint: businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak != null
                      ? `启动峰值 ${Number(businessSummaryRaw.capacity.new_business_connections_per_sec_peak).toFixed(0)} CPS，不作为达标依据`
                      : "尚无实测数据"
                  },
                  {
                    label: "后端接收总连接",
                    value: backendTotalAccepted ?? "—",
                    suffix: backendTotalAccepted !== undefined ? "连接" : undefined,
                    hint: backendTotalAccepted !== undefined ? undefined : "未取得后端连接统计"
                  },
                  {
                    label: "建连成功率",
                    value: businessSummaryRaw?.total_requests && !(businessSummaryRaw.successful_count === 0 && businessSummaryRaw?.capacity?.new_business_connections_per_sec_buckets)
                      ? `${((businessSummaryRaw.successful_count / businessSummaryRaw.total_requests) * 100).toFixed(1)}%`
                      : "—",
                    tone: businessSummaryRaw?.total_requests && businessSummaryRaw.successful_count === businessSummaryRaw.total_requests ? "success" : "default",
                    hint: businessSummaryRaw?.successful_count === 0 && businessSummaryRaw?.capacity?.new_business_connections_per_sec_buckets ? "HTTP 成功计数未覆盖建连，验收以一秒成功桶为准" : undefined
                  },
                  {
                    label: "平均响应时延",
                    value: businessSummaryRaw?.business_scenarios ? (Object.values(businessSummaryRaw.business_scenarios)[0] as any)?.avg_ms ?? "—" : "—",
                    suffix: "ms"
                  }
                ]}
              />
            )}
          </Section>

          {/* 3. 宽幅时序图表 (每幅 100% 宽度，上下垂直排布，消除水平挤压) */}
          {acceptanceMetric === "concurrent_connections" ? (
            <Section
              collapsible
              storageKey="acc-monitor" title="专项监控与双端对齐分析" description="实时监控客户端发起的跨隧道并发连接维持、双端对齐、新建速率 (CPS) 与连接稳定性。">
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <LineChartOutlined style={{ color: "#1677ff", marginRight: 6 }} />
                      并发活跃连接维持趋势（发压端 vs 后端双端对齐）
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      实测客户端维持 vs 后端业务端口接收维持
                    </Typography.Text>
                  </div>
                  {connectionPoints.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={concurrentConnectionsTrendOption(connectionPoints, capacityTask?.target || capacityInputTarget)}
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无连接维持采样数据，启动并发连接验收后实时展示。" />
                  )}
                </div>

                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <BarChartOutlined style={{ color: "#13c2c2", marginRight: 6 }} />
                      建连阶段新建速率 (CPS)
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      并发连接按「连接发起速率」分摊限速发起，柱子是每秒成功建连数，空秒不画柱；蓝线为含空秒的 3 秒滑动平均。验收结论以维持连接峰值为准
                    </Typography.Text>
                  </div>
                  {connectionPoints.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={connectionRateAndQualityOption(connectionPoints)}
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无新建连接采样数据，任务运行后显示。" />
                  )}
                </div>
              </div>
            </Section>
          ) : acceptanceMetric === "new_connections" ? (
            <Section
              collapsible
              storageKey="acc-cps" title="新建连接速率 (CPS) 专项监控与分析" description="实时监控客户端发起的跨隧道瞬时新建连接速率 (CPS)、目标基准线、建连质量与握手时延。">
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <LineChartOutlined style={{ color: "#1677ff", marginRight: 6 }} />
                      新建连接速率 (CPS) 实时趋势与目标达标线
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      实测每秒成功新建 CPS 与目标标定线（发起按目标的 1.25 倍分摊供给）
                    </Typography.Text>
                  </div>
                  {connectionPoints.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={newConnectionsRateTrendOption(connectionPoints, capacityTask?.target || capacityInputTarget)}
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无新建连接速率采样数据，启动新建连接验收后实时展示。" />
                  )}
                </div>

                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <BarChartOutlined style={{ color: "#fa8c16", marginRight: 6 }} />
                      新建连接质量与失败统计
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      每秒成功建连数（含 3 秒滑动平均）；失败拨号不计入新建速率
                    </Typography.Text>
                  </div>
                  {connectionPoints.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={connectionRateAndQualityOption(connectionPoints)}
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无连接质量采样数据，任务运行后显示。" />
                  )}
                </div>
              </div>
            </Section>
          ) : acceptanceMetric === "tunnel" ? (
            <Section
              collapsible
              storageKey="acc-tunnel" title="隧道吞吐量与质量时序监控" description="蓝线是发送侧每秒瞬时速率，TCP 会随拥塞窗口波动；验收结论用接收侧全程平均，不按单秒尖峰判定。">
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <LineChartOutlined style={{ color: "#1677ff", marginRight: 6 }} />
                      隧道吞吐量时序趋势（发送 vs 接收）
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      发送端 Offered 带宽与接收端实测吞吐
                    </Typography.Text>
                  </div>
                  {tunnelDisplayRows.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={tunnelThroughputChartOption(tunnelDisplayRows.slice(-300) as any)}
                    />
                  ) : (
                    <Alert
                      type={tunnelRunning ? "warning" : "info"}
                      showIcon
                      icon={tunnelRunning ? <SyncOutlined spin /> : undefined}
                      message={
                        tunnelRunning
                          ? `正在与目标 Server (${model.tunnel.server || "目标服务器"}:${model.tunnel.port || 10021}) 建立连接并等待首个采样周期...`
                          : "暂无隧道采样数据，启动隧道吞吐验收后实时展示。"
                      }
                      description={
                        tunnelRunning
                          ? "iperf3 正在网络命名空间内经由 WireGuard 虚拟隧道发起建链握手，首次建链成功后将每秒实时刷新吞吐曲线。若持续无数据，请确认目标服务器已有 iperf3 服务在指定端口监听。"
                          : undefined
                      }
                    />
                  )}
                </div>

                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <BarChartOutlined style={{ color: "#722ed1", marginRight: 6 }} />
                      {protocol === "tcp" ? "TCP 重传与吞吐差时序分析" : "丢包率与抖动 (Jitter) 时序分析"}
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {protocol === "tcp" ? "逐秒 TCP 重传与发送/接收吞吐差值，观察拥塞、重传和链路质量" : "UDP 测试显示丢包率与 Jitter"}
                    </Typography.Text>
                  </div>
                  {tunnelDisplayRows.length ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={protocol === "tcp"
                        ? tunnelTcpReliabilityChartOption(tunnelDisplayRows.slice(-300) as any)
                        : tunnelLossChartOption(tunnelDisplayRows.slice(-300) as any)}
                    />
                  ) : (
                    <Alert
                      type="info"
                      showIcon
                      message={protocol === "tcp" ? "暂无 TCP 重传采样数据，启动网络链路测试后显示。" : "暂无丢包率采样数据，启动网络链路测试后显示。"}
                    />
                  )}
                </div>
              </div>
            </Section>
          ) : (
            <Section
              collapsible
              storageKey="acc-online" title="客户端在线爬升与稳态保持监控" description="实时监控 WireGuard 虚拟隧道客户端从初始化、就绪到 20s 周期 refreshToken 稳态保持的全周期状态。">
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header">
                    <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                      <LineChartOutlined style={{ color: "#1677ff", marginRight: 6 }} />
                      客户端在线爬升与稳态保持趋势
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      实测在线客户端数与目标在线用户线
                    </Typography.Text>
                  </div>
                  {onlineUsersPoints.length > 0 ? (
                    <PersistentHoverChart
                      style={{ height: 240, width: "100%" }}
                      option={onlineUsersTrendOption(
                        wireGuardClientReadyCount,
                        capacityTask?.target || onlineUsersTarget,
                        capacityTask?.durationSec || 60,
                        capacityTask?.observeRemainingSec,
                        onlineUsersPoints
                      )}
                    />
                  ) : (
                    <Alert
                      type="info"
                      showIcon
                      message="暂无在线客户端采样数据，启动最大在线用户数验收后实时展示客户端在线爬升与稳态保持曲线。"
                    />
                  )}
                </div>

              </div>
            </Section>
          )}

          {acceptanceMetric !== "tunnel" ? (
            <Section title="客户端池状态">
                <div className="acceptance-chart-card">
                  <div className="acceptance-chart-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <Typography.Text strong style={{ fontSize: 13, display: "inline-flex", alignItems: "center" }}>
                        <BarChartOutlined style={{ color: "#13c2c2", marginRight: 6 }} />
                        客户端就绪与健康状态明细
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
                        各独立命名空间客户端就绪状态、所属 Agent 与 refreshToken 续存数据
                      </Typography.Text>
                    </div>
                    <Space wrap size={6}>
                      <Tag icon={<SyncOutlined spin={capacityTaskBusy} />}>3s 动态刷新</Tag>
                      {wireGuardClientAgentCounts ? <Tag color="blue">{wireGuardClientAgentCounts}</Tag> : null}
                      {wireGuardTokenKeepaliveTotals.attempts > 0 ? (
                        <Tag color={wireGuardTokenKeepaliveTotals.failed > 0 ? "error" : "green"}>
                          Token续存: {wireGuardTokenKeepaliveTotals.succeeded}/{wireGuardTokenKeepaliveTotals.attempts} 成功{wireGuardTokenKeepaliveTotals.failed > 0 ? `，${wireGuardTokenKeepaliveTotals.failed} 失败` : ""}
                        </Tag>
                      ) : null}
                      <Button
                        size="small"
                        icon={<ReloadOutlined spin={tableRefreshing} />}
                        loading={tableRefreshing}
                        onClick={handleManualRefresh}
                      >
                        立即刷新
                      </Button>
                      <Popconfirm
                        title="确认销毁/清理客户端池？"
                        description="将清理所选 Agent 上的所有 WireGuard 网络命名空间与虚拟网卡，释放系统资源。"
                        okText="确认销毁"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        disabled={capacityTaskBusy || wireGuardClientsRunning || (!wireGuardClientsJobs.length && wireGuardClientReadyCount <= 0)}
                        onConfirm={handleCleanupPool}
                      >
                        <Button
                          danger
                          size="small"
                          icon={<DeleteOutlined />}
                          loading={cleaningPool}
                          disabled={capacityTaskBusy || wireGuardClientsRunning || (!wireGuardClientsJobs.length && wireGuardClientReadyCount <= 0)}
                        >
                          销毁客户端池
                        </Button>
                      </Popconfirm>
                    </Space>
                  </div>
                  {uniqueAgentsInRows.length > 1 ? (
                    <div style={{ padding: "8px 16px", background: "#f8fafc", borderBottom: "1px solid #f0f0f0", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>筛选 Agent 客户端:</Typography.Text>
                      <Radio.Group
                        size="small"
                        value={selectedTableAgent}
                        onChange={(e) => setSelectedTableAgent(e.target.value)}
                      >
                        <Radio.Button value="all">全部 Agent ({wireGuardClientHealthRows.length})</Radio.Button>
                        {uniqueAgentsInRows.map((agent) => (
                          <Radio.Button key={agent} value={agent}>
                            {agent} ({wireGuardClientHealthRows.filter((r) => r.agent === agent).length})
                          </Radio.Button>
                        ))}
                      </Radio.Group>
                    </div>
                  ) : null}
                  {filteredHealthRows.length ? (
                    <Table
                      size="small"
                      pagination={{
                        pageSize: tablePageSize,
                        showSizeChanger: true,
                        pageSizeOptions: ["10", "20", "50", "100"],
                        onShowSizeChange: (_, size) => setTablePageSize(size),
                        showTotal: (total) => `共 ${total} 条客户端`
                      }}
                      rowKey="key"
                      dataSource={filteredHealthRows}
                      columns={[
                        { title: "序号", dataIndex: "index", width: 60 },
                        { title: "所属 Agent", dataIndex: "agent", width: 140, render: (agent: string) => <Tag color="geekblue">{agent || "默认节点"}</Tag> },
                        { title: "命名空间", dataIndex: "namespace", width: 140 },
                        { title: "隧道接口", dataIndex: "interface", width: 90 },
                        { title: "分配 IP", dataIndex: "address", width: 130 },
                        {
                          title: "Token 续存 (refreshToken)",
                          dataIndex: "tokenKeepalive",
                          width: 200,
                          render: (val: string, record: any) => {
                            if (record.tokenKeepaliveAttempts > 0) {
                              return (
                                <Space size={4}>
                                  <Tag color={record.tokenKeepaliveFailed > 0 ? "error" : "green"}>
                                    {record.tokenKeepaliveSucceeded}/{record.tokenKeepaliveAttempts} 成功
                                  </Tag>
                                  {record.latestHandshakeAgeSec !== undefined ? (
                                    <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                                      {record.latestHandshakeAgeSec}s 前握手
                                    </Typography.Text>
                                  ) : null}
                                </Space>
                              );
                            }
                            return <Tag color="default">{val || "未启动"}</Tag>;
                          }
                        },
                        { title: "状态", dataIndex: "ready", width: 100, render: (ready: boolean, row: any) => <Tooltip title={row.error || row.warnings?.join("；")}><Tag color={ready ? "green" : Number(row.latestHandshakeAgeSec) > 180 ? "red" : "orange"}>{ready ? "在线已就绪" : Number(row.latestHandshakeAgeSec) > 180 ? "隧道失活" : "未就绪"}</Tag></Tooltip> }
                      ]}
                    />
                  ) : (
                    <Alert
                      type={capacityTaskBusy ? "warning" : "info"}
                      showIcon
                      message={capacityTaskBusy
                        ? "客户端状态明细尚未返回：正在每 3 秒轮询客户端池与保活任务；本轮未取到明细时不会据此判定达标或未达标。"
                        : "任务启动后将实时列出各客户端命名空间及隧道就绪状态。"}
                    />
                  )}
                </div>
            </Section>
          ) : null}

          {/* 4. 异常定界、峰值探测记录与运行日志 */}
          {acceptanceMetric === "tunnel" && (() => {
            // 未达标是性能结论，不是连接故障。只有任务本身失败（或已终态却仍带错误）
            // 才进入逐层定界诊断：运行中的“状态同步暂时中断”是链路抖动提示，
            // 不是连接故障，弹在这里只会把跑完的测试说成异常。
            const failedJob = tunnelJobs.find((j) => j.status === "failed" || (isTerminalJobStatus(j.status) && Boolean(j.error)));
            if (!failedJob) return null;

            const rawError = failedJob.error ? String(failedJob.error) : "隧道任务未完整成功结束";
            if (!rawError) return null;

            const effectiveServer = (model.tunnel.autoServerEnabled
              ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
              : model.tunnel.server).trim();
            const effectivePort = model.tunnel.port || 10021;
            const allowedIps = contextStats?.allowedIps || [];

            const diag = diagnoseTunnelConnectivity({
              serverIp: effectiveServer,
              serverPort: effectivePort,
              allowedIps,
              username: effectiveUsername,
              rawError: rawError || undefined
            });

            return (
              <div
                style={{
                  marginTop: 12,
                  padding: "12px 16px",
                  borderRadius: 6,
                  border: `1px solid ${diag.category === "server_not_listening" ? "#ffd591" : "#ffccc7"}`,
                  background: diag.category === "server_not_listening" ? "#fffbe6" : "#fff2f0"
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                  <Space direction="vertical" size={4} style={{ flex: 1 }}>
                    <Space size={8}>
                      <Tag color={diag.category === "server_not_listening" || diag.category === "data_plane_blackhole" ? "warning" : "error"}>
                        {diag.category === "server_not_listening" ? "服务进程未监听" : diag.category === "rbac_unauthorized" ? "RBAC 未授权" : diag.category === "stream_socket_error" ? "UDP 传输异常" : diag.category === "data_plane_blackhole" ? "数据面黑洞" : "异常中断"}
                      </Tag>
                      <Typography.Text strong style={{ fontSize: 14 }}>{diag.title}</Typography.Text>
                    </Space>
                    <Typography.Paragraph type="secondary" style={{ margin: "4px 0 0 0", fontSize: 13 }}>
                      {diag.summary}
                    </Typography.Paragraph>
                  </Space>
                  <Space style={{ flexShrink: 0 }}>
                    <Button
                      type="primary"
                      size="small"
                      icon={<SearchOutlined />}
                      onClick={() => {
                        setDiagnosticResult(diag);
                        setDiagnosticModalOpen(true);
                      }}
                    >
                      查看逐层定界诊断
                    </Button>
                    <Button
                      size="small"
                      icon={<ThunderboltOutlined />}
                      loading={probingServer}
                      onClick={handleProbeServer}
                    >
                      重新探测
                    </Button>
                  </Space>
                </div>
              </div>
            );
          })()}

          {acceptanceMetric === "tunnel" && acceptanceMode === "peak" && peakProbe ? (
            <Section
              collapsible
              storageKey="acc-peaks" title="峰值探测记录" description="结论取最高通过档的接收侧汇总。">
              <MetricGrid className="acceptance-metric-grid" minTileWidth={100}>
                <MetricTile label="最高通过档" value={peakVerifiedTargetMbps || "-"} suffix="Mbps" />
                <MetricTile label="最高接收实测" value={peakMeasuredMbps ? peakMeasuredMbps.toFixed(1) : "-"} suffix="Mbps" />
                <MetricTile label="已完成档数" value={peakProbe.records.length} suffix="档" />
                <MetricTile label="收敛分辨率" value={peakProbe.resolutionMbps} suffix="Mbps" />
                <MetricTile label="起始档" value={targetMbps} suffix="Mbps" />
                <MetricTile label="有效上限" value={peakProbe.ceilingMbps} suffix="Mbps" />
              </MetricGrid>
              <Typography.Paragraph type="secondary" style={{ margin: "8px 0 0 0", fontSize: 13 }}>
                档位不是预先固定的阶梯：起始档通过后按分辨率和当前档动态升档，失败后在已知上下界之间二分收敛；一整轮只关联一个监控会话。
              </Typography.Paragraph>
              <Table
                size="small"
                pagination={false}
                rowKey="targetMbps"
                dataSource={peakProbe.records}
                style={{ marginTop: 10 }}
                columns={[
                  { title: "目标档", dataIndex: "targetMbps", render: (value: number) => `${value} Mbps` },
                  { title: "接收实测", dataIndex: "actualMbps", render: (value?: number) => value === undefined ? "-" : `${value.toFixed(1)} Mbps` },
                  { title: "结论", dataIndex: "state", render: (value: string) => <Tag color={value === "pass" ? "green" : value === "fail" ? "orange" : "red"}>{stateLabel(value)}</Tag> },
                  { title: "说明", dataIndex: "explanation" }
                ]}
              />
            </Section>
          ) : null}

          {acceptanceMetric !== "tunnel" && capacityPeakMode === "peak" && capacityPeakProbe ? (
            <Section
              title="容量峰值探测记录"
              description="结论取最高通过档；每一档的容量证据各自独立结算，发压端先到顶则停在已验证峰值并标记为发压端触顶。"
            >
              <MetricGrid className="acceptance-metric-grid" minTileWidth={100}>
                <MetricTile label="探测状态" value={capacityPeakProbeLabel(capacityPeakProbe.status)} />
                <MetricTile
                  label="最高通过档"
                  value={Math.max(0, ...capacityPeakProbe.records.filter((record) => record.state === "pass").map((record) => record.target)) || "-"}
                  suffix={capacityMetricUnit(selectedCapacityMetric || "online_users")}
                />
                <MetricTile label="已完成档数" value={capacityPeakProbe.records.length} suffix="档" />
                <MetricTile label="收敛分辨率" value={capacityPeakProbe.resolution} suffix={capacityMetricUnit(selectedCapacityMetric || "online_users")} />
                <MetricTile label="起始档" value={capacityPeakProbe.startingTarget} suffix={capacityMetricUnit(selectedCapacityMetric || "online_users")} />
                <MetricTile label="有效上限" value={capacityPeakProbe.ceiling} suffix={capacityMetricUnit(selectedCapacityMetric || "online_users")} />
                <MetricTile
                  label="发压端建议上限"
                  value={agentGate.suggested ?? "-"}
                  suffix="用户"
                  tone={agentGate.exhausted ? "warning" : "default"}
                  footnote={selectedCapacityMetric === "online_users"
                    ? `资源上限受在线目标 ${tunnelClientCount} 用户约束`
                    : agentGate.exhausted ? "发压端资源不足，已停止加压" : agentGate.suggested !== undefined ? "发压端仍有余量" : "未取得 Agent 资源快照"}
                />
              </MetricGrid>
              <Table
                size="small"
                pagination={false}
                dataSource={capacityPeakProbe.records.map((record, index) => ({ ...record, key: `${index}-${record.target}` }))}
                style={{ marginTop: 10 }}
                columns={[
                  { title: "目标档", dataIndex: "target", render: (value: number) => `${value} ${capacityMetricUnit(selectedCapacityMetric || "online_users")}` },
                  { title: "实测值", dataIndex: "actual", render: (value?: number) => value === undefined ? "-" : `${value} ${capacityMetricUnit(selectedCapacityMetric || "online_users")}` },
                  { title: "结论", dataIndex: "state", render: (value: string) => <Tag color={value === "pass" ? "green" : value === "fail" ? "orange" : "red"}>{stateLabel(value)}</Tag> },
                  { title: "说明", dataIndex: "explanation" }
                ]}
              />
              <Typography.Paragraph type="secondary" style={{ margin: "8px 0 0 0", fontSize: 13 }}>
                {capacityPeakProbe.explanation}
              </Typography.Paragraph>
              <Typography.Paragraph type="secondary" style={{ margin: "0 0 0 0", fontSize: 13 }}>
                档位不是预先固定的阶梯：起始档通过后按分辨率和当前档动态升档，失败后在已知上下界之间二分收敛；一整轮只关联一个监控会话。
              </Typography.Paragraph>
            </Section>
          ) : null}

          {acceptanceMetric === "tunnel" && tunnelJobs.length ? (
            <Section
              collapsible
              storageKey="acc-nodes" title="任务执行节点与日志" description="当前任务的执行端节点状态与输出日志。">
              <Table
                size="small"
                pagination={false}
                rowKey="jobId"
                dataSource={tunnelJobs}
                columns={[
                  { title: "执行端", dataIndex: "label" },
                  {
                    title: "状态",
                    dataIndex: "status",
                    render: (value: string) => {
                      const isConnecting = tunnelRunning && value === "running" && !tunnelDisplayRows.length;
                      return (
                        <Tag color={value === "done" ? "green" : value === "failed" ? "red" : isConnecting ? "orange" : "blue"}>
                          {isConnecting ? "连接建链中" : phaseLabel(value)}
                        </Tag>
                      );
                    }
                  },
                  { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                ]}
              />
              <Collapse ghost style={{ marginTop: 6 }} items={[{ key: "log", label: `控制台实时日志（${tunnelLog.length} 条）`, children: <pre className="acceptance-task-log">{tunnelLog.join("\n") || "暂无日志"}</pre> }]} />
            </Section>
          ) : null}
        </div>
      </div>

      <Collapse
        style={{ marginTop: 16 }}
        items={[{
          key: "acceptance-resource",
          label: (
            <Space>
              <span>被测服务资源监控（CPU、内存、网络、磁盘、软中断、连接跟踪）</span>
              {model.monitoring.enabled ? <Tag color="green">已启用</Tag> : <Tag color="default">未启用</Tag>}
              {monitoringSnapshot?.state ? <Tag color={monitoringSnapshot.state === "collecting" ? "processing" : "default"}>{monitoringSnapshot.state === "collecting" ? "采集中" : monitoringSnapshot.state}</Tag> : null}
            </Space>
          ),
          children: (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              {!model.monitoring.enabled ? (
                <Alert
                  type="info"
                  showIcon
                  message="资源监控当前处于未启用状态"
                  description={
                    <Space direction="vertical" size={8} style={{ marginTop: 4 }}>
                      <Typography.Text type="secondary">
                        开启后可在压测执行中实时采集并关联 192.168.91.243 的 CPU、内存、网络吞吐、软中断与连接跟踪趋势。
                      </Typography.Text>
                      <Button
                        type="primary"
                        size="small"
                        icon={<MonitorOutlined />}
                        onClick={() => {
                          patchModel({
                            ...model,
                            monitoring: {
                              ...model.monitoring,
                              enabled: true,
                              source: "prometheus",
                              prometheusUrl: "http://192.168.91.243:9100",
                              nodes: [{
                                node_id: "sdp-server-243",
                                display_name: "SDP服务端 (192.168.91.243)",
                                source: "prometheus",
                                prometheus_url: "http://192.168.91.243:9100",
                                selector: ""
                              }]
                            }
                          });
                          message.success("已一键启用 192.168.91.243 节点资源监控，下次启动压测任务时将自动关联并动态展示曲线");
                        }}
                      >
                        一键启用 192.168.91.243 资源监控
                      </Button>
                    </Space>
                  }
                />
              ) : null}
              <ResourceCorrelationPanel title="验收目标" snapshot={monitoringSnapshot} />
            </Space>
          )
        }]}
      />

      <RbacBlockModal
        open={rbacModalState.open}
        onClose={() => setRbacModalState((prev) => ({ ...prev, open: false }))}
        serverIp={rbacModalState.serverIp}
        serverPort={rbacModalState.serverPort}
        username={rbacModalState.username}
        allowedIps={rbacModalState.allowedIps}
        targetType={rbacModalState.targetType}
        controllerHost={effectiveControllerHost}
        controllerPort={effectiveControllerPort}
      />

      <TunnelDiagnosticModal
        open={diagnosticModalOpen}
        onClose={() => setDiagnosticModalOpen(false)}
        result={diagnosticResult}
        loading={probingServer}
        onRetry={handleProbeServer}
        onStartServer={handleStartIperfServer}
        startingServer={startingServer}
        controllerHost={effectiveControllerHost}
        controllerPort={effectiveControllerPort}
      />
    </div>
  );
}
