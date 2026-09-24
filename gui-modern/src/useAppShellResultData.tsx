import { useMemo, type Dispatch, type SetStateAction } from "react";
import { Button, Modal, Space, Table, Tag, Typography } from "antd";
import type { AppModel, ResultRow, ScenarioModel } from "./types";
import { analyzeStepConfig, BUILTIN_VARIABLES, uniqueStrings } from "./variablePlanner";
import { effectiveRealBusinessSteps } from "./flowModel";
import { buildScenarioInterfaceResultTree, type LayeredResultRow } from "./resultGrouper";
import { buildResultNodes } from "./resultTree";
import { buildTrendPoint, type TrendPoint } from "./runHistory";
import { clampPercent, isTerminalJobStatus, type BusinessExecutionJob, type ExecutionJob, type RunPhase, type TunnelExecutionJob, type WireGuardClientsExecutionJob } from "./runJob";
import { businessAgentRows, businessFailureRows, businessGroupRows, businessOverview } from "./businessResult";
import { splitWireGuardAllowedIps } from "./appShellDataHelpers";
import { agentDisplayName, displayPath, fixedNumber, jobsTimingText, latencyPercentileText, mixedJobErrorDetail, mixedReadyDiagnostics, normalizeBusinessP95ForDisplay, realBusinessScenarioMetrics } from "./appShellHelpers";
import { extractTemplateRefs } from "./scenarioBuilder";
import type { ReportMetricMappingRow } from "./reportExport";
import type { TunnelSummary } from "./tunnelResult";
import type { ReportCoverageRow } from "./ReportView";
import { stageScenarioAssignments, type UnifiedLoadPlan } from "./loadModel";
import type { Agent } from "./managerClient";
import type { BusinessTrendPoint } from "./businessResult";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";
import { REAL_BUSINESS_ACTION_LABELS, realBusinessStageForAction } from "./realBusinessScenarioHelpers";

type ReadinessRow = {
  key: string;
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

type TunnelSampleRow = TunnelSummary & {
  key: string;
  sampledAt: string;
  status: string;
  final?: boolean;
  jobId?: string;
};

type WireGuardClientHealthRow = {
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
  warnings?: string[];
  error?: string;
};

type ResultDataContext = {
  rows: ResultRow[];
  model: AppModel;
  runOrder: string[];
  executedControlScenarioIds: string[];
  controlSelectedScenarioIds: string[];
  summaryRaw: any;
  trendPoints: TrendPoint[];
  tunnelSamples: TunnelSampleRow[];
  tunnelSummaries: TunnelSummary[];
  tunnelJobs: TunnelExecutionJob[];
  wireGuardClientsJobs: WireGuardClientsExecutionJob[];
  businessSummaryRaw: any;
  businessJobs: BusinessExecutionJob[];
  businessTrendPoints: BusinessTrendPoint[];
  executionJobs: ExecutionJob[];
  tunnelPhase: RunPhase;
  agents: Agent[];
  resultFocusLabel: string;
  controlResultColumnWidths: Record<string, number>;
  activeEnvironment: AppModel["environment"];
  environmentController: string;
  getEffectiveCsvInput: (preferredPath?: string) => any;
  selectedAgents: Agent[];
  selectedWeightTotal: number;
  agentWeights: Record<string, number>;
  runDomain: string;
  controlLoadPlan: UnifiedLoadPlan;
  runEnabled: Record<string, boolean>;
  csvInspection: any;
  csvContent: string;
  csvName: string;
  csvVariableNames: string[];
  selectedBusinessScenarios: AppModel["business"]["scenarios"];
  enabledRealBusinessScenarios: AppModel["realBusiness"]["scenarios"];
  realBusinessLoadIssues: string[];
  realBusinessDependencyIssues: any[];
  realBusinessAgentPlanRows: Array<Record<string, any>>;
  realBusinessPeakConcurrency: number;
  realBusinessPlannedDurationSec: number;
  realBusinessUnifiedLoadPlan: UnifiedLoadPlan;
  realBusinessSelectedScenarios: AppModel["realBusiness"]["scenarios"];
  mixedLogDetailMode: boolean;
  activeScenario?: ScenarioModel;
  setView: (value: any) => void;
  setRunDomain: (value: any) => void;
  setResultFocusLabel: Dispatch<SetStateAction<string>>;
  setControlResultColumnWidths: Dispatch<SetStateAction<Record<string, number>>>;
  resolveResultLinks: (label: string) => any;
  focusTemplateFromResult: (label: string) => void;
  focusScenarioStepFromResult: (label: string) => void;
};

export function useAppShellResultData(context: ResultDataContext) {
  const { Text } = Typography;
  const { rows, model, runOrder, executedControlScenarioIds, controlSelectedScenarioIds, summaryRaw, trendPoints, tunnelSamples, tunnelSummaries, tunnelJobs, wireGuardClientsJobs, businessSummaryRaw, businessJobs, businessTrendPoints, executionJobs, tunnelPhase, agents, resultFocusLabel, controlResultColumnWidths, activeEnvironment, environmentController, getEffectiveCsvInput, selectedAgents, selectedWeightTotal, agentWeights, runDomain, controlLoadPlan, runEnabled, csvInspection, csvContent, csvName, csvVariableNames, selectedBusinessScenarios, enabledRealBusinessScenarios, realBusinessLoadIssues, realBusinessDependencyIssues, realBusinessAgentPlanRows, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessUnifiedLoadPlan, realBusinessSelectedScenarios, mixedLogDetailMode, activeScenario, setView, setRunDomain, setResultFocusLabel, setControlResultColumnWidths, resolveResultLinks, focusTemplateFromResult, focusScenarioStepFromResult } = context;

  const overallRow = useMemo(() => rows.find((row) => row.label === "overall") || rows[0], [rows]);
  const resultScenarioIds = executedControlScenarioIds.length ? executedControlScenarioIds : controlSelectedScenarioIds;
  const resultScenarioEnabled = useMemo(() => Object.fromEntries(runOrder.map((id) => [id, resultScenarioIds.includes(id)])), [resultScenarioIds, runOrder]);
  const layeredRows = useMemo(() => buildScenarioInterfaceResultTree(rows, model.scenarios, runOrder, resultScenarioEnabled), [rows, model.scenarios, resultScenarioEnabled, runOrder]);
  const controlStageRows = useMemo(() => (
    (Array.isArray(summaryRaw?.load_stages) ? summaryRaw.load_stages : []).map((stage: any, index: number) => ({
      key: String(stage.id || stage.name || index),
      name: String(stage.name || `阶段 ${index + 1}`),
      concurrency: Number(stage.concurrency || 0),
      durationSec: Number(stage.duration_sec || 0),
      samples: Number(stage.total_steps || 0),
      success: Number(stage.success || 0),
      fail: Number(stage.fail || 0),
      rps: Number(stage.rps || 0),
      avgMs: Number(stage.avg_ms || 0),
      p95: Number(stage.p95_ms || 0),
      p99: Number(stage.p99_ms || 0)
    }))
  ), [summaryRaw]);
  const controlTrendPoints = useMemo(() => {
    if (trendPoints.length) return trendPoints;
    const point = buildTrendPoint(rows);
    return point ? [point] : [];
  }, [trendPoints, rows]);
  const trendOverview = useMemo(() => {
    if (!controlTrendPoints.length) return null;
    const first = controlTrendPoints[0];
    const last = controlTrendPoints[controlTrendPoints.length - 1];
    const maxTps = Math.max(...controlTrendPoints.map((item) => Number(item.tps || 0)));
    const maxP95 = Math.max(...controlTrendPoints.map((item) => Number(item.p95 || 0)));
    const maxFail = Math.max(...controlTrendPoints.map((item) => Number(item.fail || 0)));
    return { first, last, maxTps, maxP95, maxFail, count: controlTrendPoints.length };
  }, [controlTrendPoints]);
  const trendDisplayRows = useMemo(() => {
    const reversed = [...controlTrendPoints].reverse();
    if (reversed.length <= 30) return reversed;
    return reversed.slice(0, 30);
  }, [controlTrendPoints]);
  const tunnelDisplayRows = useMemo(() => (
    tunnelSamples.length ? tunnelSamples : tunnelSummaries.map((summary, index) => ({
      ...summary,
      key: `${summary.agent}-${summary.server}-${summary.port}-${index}`,
      sampledAt: new Date().toISOString(),
      status: summary.error ? "failed" : summary.partial ? "running" : "done",
      final: !summary.partial
    } as TunnelSampleRow))
  ), [tunnelSamples, tunnelSummaries]);
  const tunnelChartRows = useMemo(() => {
    if (tunnelDisplayRows.length <= 300) return tunnelDisplayRows;
    return tunnelDisplayRows.slice(-300);
  }, [tunnelDisplayRows]);
  const tunnelTableRows = useMemo(() => {
    if (tunnelDisplayRows.length <= 120) return tunnelDisplayRows;
    return tunnelDisplayRows.slice(-120);
  }, [tunnelDisplayRows]);
  const tunnelClientLogJobs = useMemo(() => (
    tunnelJobs.filter((job) => Boolean(job.iperf3ClientLog || job.iperf3ClientLogPath))
  ), [tunnelJobs]);
  const wireGuardClientHealthRows = useMemo(() => (
    wireGuardClientsJobs.flatMap((job) => {
      const healthClients = Array.isArray(job.summary?.health_clients) ? job.summary.health_clients : [];
      const plannedClients = Array.isArray(job.summary?.clients) ? job.summary.clients : [];
      const clients = healthClients.length ? healthClients : plannedClients;
      const fallbackByKey = new Map<string, any>();
      plannedClients.forEach((item: any, index: number) => {
        fallbackByKey.set(String(item.namespace || index + 1), item);
        fallbackByKey.set(String(item.index || index + 1), item);
      });
      return clients.map((item: any, index: number) => {
        const fallback = fallbackByKey.get(String(item.namespace || "")) || fallbackByKey.get(String(item.index || index + 1)) || {};
        const observedRoutes = Array.isArray(item.observed_routes) ? item.observed_routes : (Array.isArray(item.observedRoutes) ? item.observedRoutes : []);
        const allowedIps = item.allowed_ips ?? item.allowedIps ?? fallback.allowed_ips ?? fallback.allowedIps;
        return {
          key: `${job.jobId}-${item.namespace || fallback.namespace || index}`,
          agent: job.label,
          index: Number(item.index || fallback.index || index + 1),
          namespace: String(item.namespace || fallback.namespace || ""),
          interface: String(item.interface || fallback.interface || ""),
          username: item.username || fallback.username,
          address: item.address || fallback.address,
          endpoint: item.endpoint || fallback.endpoint,
          allowedIps,
          observedRoutes: observedRoutes.length ? observedRoutes : splitWireGuardAllowedIps(allowedIps),
          namespaceExists: Boolean(item.namespace_exists ?? item.namespaceExists),
          interfaceExists: Boolean(item.interface_exists ?? item.interfaceExists),
          addressConfigured: Boolean(item.address_configured ?? item.addressConfigured),
          routesConfigured: Number(item.routes_configured ?? item.routesConfigured ?? observedRoutes.length ?? 0),
          peerConfigured: Boolean(item.peer_configured ?? item.peerConfigured),
          latestHandshakeAgeSec: item.latest_handshake_age_sec ?? item.latestHandshakeAgeSec,
          transferRxBytes: item.transfer_rx_bytes ?? item.transferRxBytes,
          transferTxBytes: item.transfer_tx_bytes ?? item.transferTxBytes,
          ready: Boolean(item.ready),
          warnings: Array.isArray(item.warnings) ? item.warnings : [],
          error: item.error
        } as WireGuardClientHealthRow;
      });
    })
  ), [wireGuardClientsJobs]);
  const wireGuardClientReadyCount = useMemo(() => {
    const fromRows = wireGuardClientHealthRows.filter((row) => row.ready).length;
    const fromJobs = wireGuardClientsJobs.reduce(
      (sum, job) => sum + Number(job.summary?.ready_clients ?? job.summary?.created_clients ?? 0),
      0
    );
    return Math.max(fromRows, fromJobs);
  }, [wireGuardClientHealthRows, wireGuardClientsJobs]);
  const wireGuardClientAgentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    wireGuardClientHealthRows.forEach((row) => counts.set(row.agent, (counts.get(row.agent) || 0) + 1));
    return [...counts.entries()].map(([agent, count]) => `${agent}: ${count}`).join(" · ");
  }, [wireGuardClientHealthRows]);
  const reportCoverageRows = useMemo<ReportCoverageRow[]>(() => {
    const controlSamples = layeredRows.find((row) => row.level === "overall")?.samples || 0;
    const businessTotal = Number(businessSummaryRaw?.total_requests || 0);
    const tunnelCount = tunnelDisplayRows.length;
    const wgTotal = wireGuardClientHealthRows.length;
    const wgReady = wireGuardClientReadyCount;
    const controlTrendCount = trendPoints.length;
    const rows: ReportCoverageRow[] = [
      {
        key: "meta",
        domain: "测试信息",
        status: "ready",
        content: "环境、执行模式、Agent、执行前检查、指标口径",
        evidence: "随报告生成"
      },
      {
        key: "control",
        domain: "控制层",
        status: controlSamples > 0 ? "ready" : "missing",
        content: "总体容量、场景/接口统计、失败排行、趋势",
        evidence: controlSamples > 0 ? `${controlSamples} 个控制层样本，${controlTrendCount} 个趋势点` : "暂无控制层结果"
      },
      {
        key: "business",
        domain: "业务层",
        status: businessTotal > 0 ? "ready" : "missing",
        content: "业务请求、吞吐、连接能力、失败样本、趋势",
        evidence: businessTotal > 0 ? `${businessTotal} 个业务请求` : "暂无业务层结果"
      },
      {
        key: "wireguard",
        domain: "客户端专项",
        status: wgTotal ? (wgReady === wgTotal ? "ready" : "warn") : "missing",
        content: "namespace 客户端健康验收、握手、RX/TX、告警",
        evidence: wgTotal ? `Ready ${wgReady}/${wgTotal}` : "暂无客户端池健康数据"
      },
      {
        key: "tunnel",
        domain: "网络链路专项",
        status: tunnelCount > 0 ? "ready" : "missing",
        content: "iperf3 吞吐、丢包、Jitter、Retransmits、原始日志",
        evidence: tunnelCount > 0 ? `${tunnelCount} 条网络链路采样` : "暂无网络链路采样"
      },
      {
        key: "raw",
        domain: "原始证据",
        status: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "ready" : "missing",
        content: "summary、业务 summary、隧道 summary、客户端池 job",
        evidence: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "已有原始数据" : "暂无原始数据"
      }
    ];
    return rows;
  }, [businessSummaryRaw, layeredRows, summaryRaw, trendPoints.length, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsJobs.length]);
  const reportPlanSuggestions = useMemo(() => {
    const missing = reportCoverageRows.filter((row) => row.status === "missing").map((row) => row.domain);
    const warn = reportCoverageRows.filter((row) => row.status === "warn").map((row) => row.domain);
    const out: string[] = [];
    if (!missing.length && !warn.length) out.push("报告证据链完整，可作为一次综合性能测试交付。");
    if (missing.includes("控制层")) out.push("缺少控制层结果时，报告无法说明控制面登录、策略和上下文生成能力。");
    if (missing.includes("业务层")) out.push("缺少业务层结果时，报告无法说明授权应用访问链路的端到端容量。");
    if (missing.includes("网络链路专项")) out.push("缺少网络链路采样时，报告无法单独证明 WireGuard 通道吞吐和丢包情况。");
    if (missing.includes("客户端专项")) out.push("缺少客户端专项健康验收时，报告无法证明多客户端 namespace 是否真实可用。");
    if (warn.includes("客户端专项")) out.push("客户端专项存在未 Ready 项，建议先处理健康验收告警后再交付报告。");
    if (missing.includes("原始证据")) out.push("缺少原始证据时，建议先恢复历史任务或完成一次实际执行再导出。");
    return out;
  }, [reportCoverageRows]);
  const reportReadyCount = useMemo(() => reportCoverageRows.filter((row) => row.status === "ready").length, [reportCoverageRows]);
  const reportOverview = useMemo(() => ({
    coverage: `${reportReadyCount}/${reportCoverageRows.length}`,
    controlSamples: layeredRows.find((row) => row.level === "overall")?.samples || 0,
    businessRequests: Number(businessSummaryRaw?.total_requests || 0),
    wireGuardReady: `${wireGuardClientReadyCount}/${wireGuardClientHealthRows.length}`,
    tunnelSamples: tunnelDisplayRows.length,
    rawEvidence: summaryRaw || businessSummaryRaw || tunnelSummaries.length || wireGuardClientsJobs.length ? "有" : "无"
  }), [businessSummaryRaw, layeredRows, reportCoverageRows.length, reportReadyCount, summaryRaw, tunnelDisplayRows.length, tunnelSummaries.length, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsJobs.length]);
  const tunnelOverview = useMemo(() => {
    const finalRows = tunnelDisplayRows.filter((item) => item.final);
    const source = finalRows.length ? finalRows : tunnelDisplayRows;
    if (!source.length) return null;
    const avg = (selector: (item: TunnelSampleRow) => number | undefined) => {
      const values = source.map(selector).filter((item): item is number => Number.isFinite(Number(item)));
      if (!values.length) return undefined;
      return values.reduce((acc, item) => acc + Number(item), 0) / values.length;
    };
    return {
      sent: avg((item) => item.sentMbps),
      received: avg((item) => item.receivedMbps),
      loss: avg((item) => item.lossPercent),
      jitter: avg((item) => item.jitterMs),
      count: tunnelDisplayRows.length,
      status: tunnelPhase
    };
  }, [tunnelDisplayRows, tunnelPhase]);
  const tunnelTimingText = useMemo(() => jobsTimingText(tunnelJobs), [tunnelJobs]);
  const tunnelResultSuggestions = useMemo(() => {
    const finalRows = tunnelDisplayRows.filter((item) => item.final);
    const source = finalRows.length ? finalRows : tunnelDisplayRows;
    if (!source.length) return [];
    const maxLoss = Math.max(0, ...source.map((item) => Number(item.lossPercent || 0)));
    const maxJitter = Math.max(0, ...source.map((item) => Number(item.jitterMs || 0)));
    const retransmits = source.reduce((acc, item) => acc + Number(item.retransmits || 0), 0);
    const maxSent = Math.max(0, ...source.map((item) => Number(item.sentMbps || 0)));
    const maxReceived = Math.max(0, ...source.map((item) => Number(item.receivedMbps || 0)));
    const out: string[] = [];
    if (source.some((item) => item.error)) out.push("隧道采样存在执行错误，请先查看明细中的备注列和 Agent 运行日志。");
    if (source.some((item) => item.partial)) out.push("结果包含部分采样，建议等待终态或确认任务是否被提前停止。");
    if (maxLoss > 1) out.push(`UDP 最大丢包率 ${fixedNumber(maxLoss, 3)}%，建议检查 WireGuard 隧道、网关队列、MTU 和链路限速。`);
    if (maxJitter > 30) out.push(`UDP 最大 Jitter ${fixedNumber(maxJitter, 3)}ms，建议关注链路抖动和压测机 CPU 调度。`);
    if (retransmits > 0) out.push(`TCP retransmits 合计 ${retransmits}，建议检查拥塞、丢包、网卡队列和网关转发压力。`);
    if (maxSent > 0 && maxReceived > 0 && maxReceived < maxSent * 0.7) out.push("接收吞吐低于发送吞吐 70%，建议确认测试方向、反向模式、服务端带宽和中间链路限速。");
    if (maxSent === 0 && maxReceived === 0) out.push("隧道吞吐为 0，建议确认 iperf3 server 地址、端口、防火墙以及 WireGuard 路由是否可达。");
    if (!out.length) out.push("网络链路专项暂未发现明显异常，可继续提高并行流、调整 UDP bandwidth 或延长测试时长观察稳定性。");
    return out;
  }, [tunnelDisplayRows]);
  const tunnelAnomalyRows = useMemo(() => {
    const rows: Array<{ key: string; kind: string; name: string; value: number }> = [];
    tunnelDisplayRows.forEach((row, index) => {
      const label = row.agent || `${row.server}:${row.port}`;
      if (row.error) rows.push({ key: `error-${index}`, kind: "错误", name: `${label}: ${row.error}`, value: 1 });
      if (Number(row.lossPercent || 0) > 0) rows.push({ key: `loss-${index}`, kind: "丢包率", name: label, value: Number(row.lossPercent || 0) });
      if (Number(row.retransmits || 0) > 0) rows.push({ key: `retrans-${index}`, kind: "Retransmits", name: label, value: Number(row.retransmits || 0) });
      if (Number(row.jitterMs || 0) > 0) rows.push({ key: `jitter-${index}`, kind: "Jitter", name: label, value: Number(row.jitterMs || 0) });
    });
    return rows.sort((a, b) => b.value - a.value).slice(0, 10);
  }, [tunnelDisplayRows]);
  const executionReadinessRows = useMemo(() => {
    const rows: ReadinessRow[] = [];
    const add = (level: ReadinessRow["level"], domain: string, item: string, detail: string, action = "-") => {
      rows.push({ key: `${domain}-${item}-${rows.length}`, level, domain, item, detail, action });
    };
    const wantsControl = runDomain === "control" || runDomain === "composite";
    const wantsBusiness = runDomain === "business" || runDomain === "composite";
    const wantsTunnel = runDomain === "tunnel" || runDomain === "composite";
    const wantsWireGuard = runDomain === "wireguard" || runDomain === "composite";
    if (!activeEnvironment.controllerHost.trim() || !activeEnvironment.controllerPort) {
      add("block", "测试环境", "控制层地址", "当前测试环境缺少控制层地址或端口。", "到测试环境页补齐控制层地址。");
    } else {
      add("ok", "测试环境", "控制层地址", environmentController);
    }
    if (model.run.remoteEnabled) {
      if (!selectedAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在压测环境中选择在线 Agent。");
      } else if (selectedWeightTotal !== 100 || selectedAgents.some((agent) => clampPercent(agentWeights[agent.id] || 0) <= 0)) {
        add("block", "Agent", "分压比例", `当前分压合计 ${selectedWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${selectedAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = selectedAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
    } else {
      add("ok", "Agent", "执行模式", "本次使用本地托管 Agent。");
    }
    if (wantsControl) {
      const selectedControl = runOrder.filter((id) => runEnabled[id]);
      const stagedControl = controlLoadPlan.model === "staircase"
        ? uniqueStrings(controlLoadPlan.stages.flatMap((stage) => stageScenarioAssignments(stage, selectedControl).map((item) => item.scenarioId)))
        : [];
      const effectiveControl = selectedControl.length ? selectedControl : stagedControl;
      if (!effectiveControl.length) add("block", "控制层", "执行场景", "未勾选任何控制层场景。", "在控制层专项测试中至少勾选一个场景。");
      else add("ok", "控制层", "执行场景", `已选择 ${effectiveControl.length} 个控制层场景。`);
      if (!getEffectiveCsvInput().content && !getEffectiveCsvInput().path.trim()) {
        add("block", "控制层", "CSV 数据", "未上传 CSV，且测试环境没有 CSV 路径。", "在测试环境上传 CSV 或填写执行端可读取路径。");
      } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
        add("block", "控制层", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
      } else if (csvInspection.mode === "path") {
        add("warn", "控制层", "CSV 字段", csvInspection.previewError ? `当前使用执行端路径，页面读取本机预览失败: ${csvInspection.previewError}` : "当前使用执行端路径，页面无法预检查远端文件表头。", "确认 Agent 机器可读取该路径文件。");
      } else {
        add("ok", "控制层", "CSV 字段", csvInspection.mode === "preview" ? `已读取本机 CSV 表头预览，估算 ${csvInspection.rowCount} 行数据。` : `已加载 CSV，${csvInspection.rowCount} 行数据。`);
      }
    }
    if (wantsBusiness) {
      if (!model.business.enabled) add("warn", "业务层", "业务开关", "业务层访问测试当前未开启。", "需要业务流量时打开业务层开关。");
      if (!model.business.interfaces.length || !model.business.scenarios.length) {
        add("block", "业务层", "接口与场景", "业务接口库或业务场景为空。", "先配置业务接口和业务场景。");
      } else if (!selectedBusinessScenarios.length) {
        add("block", "业务层", "执行场景", "暂无可执行的业务场景。", "在业务场景编排中创建场景并选择接口。");
      } else {
        add("ok", "业务层", "执行场景", `已选择 ${selectedBusinessScenarios.length} 个业务场景。`);
      }
      if (!model.business.contextContent && !model.business.contextPath.trim()) {
        add("warn", "业务层", "用户上下文", "未上传上下文，也没有填写 user_contexts.jsonl 路径。", "先跑控制层生成上下文，或上传/填写上下文路径。");
      } else {
        add("ok", "业务层", "用户上下文", model.business.contextContent ? "已加载上下文内容。" : `使用路径: ${displayPath(model.business.contextPath)}`);
      }
      if (!activeEnvironment.businessBaseUrl.trim()) add("warn", "业务层", "业务 Base URL", "测试环境未填写业务 Base URL。", "如业务接口使用相对地址，请补齐业务 Base URL。");
    }
    if (wantsWireGuard) {
      if (!model.wireguardClientSim.enabled) add("warn", "WireGuard", "客户端池开关", "WireGuard namespace 客户端池当前未开启。", "需要创建多客户端时打开开关。");
      if (model.wireguardClientSim.enabled && !model.run.remoteEnabled) {
        add("warn", "WireGuard", "执行节点", "namespace 客户端池通常需要 Linux Agent root 网络能力，本地 Windows 执行不可验证。", "切换远程模式并选择 Linux Agent。");
      }
      if (model.wireguardClientSim.enabled && model.run.remoteEnabled && !selectedAgents.some((agent) => agent.namespace_mode)) {
        add("block", "WireGuard", "namespace 能力", "已选 Agent 未报告 namespace 能力。", "在 Agent 管理刷新能力，或更新 Linux Agent。");
      }
      if (model.wireguardClientSim.clientCount <= 0) add("block", "WireGuard", "客户端数量", "客户端数量必须大于 0。", "填写要创建的客户端数量。");
    }
    if (wantsTunnel) {
      if (!model.tunnel.enabled) add("warn", "隧道", "隧道开关", "网络链路专项当前未开启。", "需要 iperf3 指标时打开隧道开关。");
      if (model.tunnel.enabled && !model.tunnel.autoServerEnabled && !model.tunnel.server.trim()) {
        add("block", "隧道", "Server 地址", "未启用自动 Server，且未填写 iperf3 server。", "填写 Server 地址或启用自动启动 Server。");
      }
      if (model.tunnel.enabled && model.tunnel.port <= 0) add("block", "隧道", "端口", "iperf3 端口必须大于 0。", "填写可用端口。");
      if (model.tunnel.enabled && model.tunnel.protocol === "udp" && !(model.tunnel.bandwidth || "").trim()) {
        add("warn", "隧道", "UDP 带宽", "UDP 模式未填写 bandwidth，将使用执行器默认值。", "建议填写如 100M、1G。");
      }
    }
    return rows;
  }, [
    activeEnvironment.businessBaseUrl,
    activeEnvironment.controllerHost,
    activeEnvironment.controllerPort,
    activeEnvironment.csvPath,
    csvInspection,
    csvContent,
    csvName,
    environmentController,
    model.business,
    model.run.csvPath,
    model.run.remoteEnabled,
    model.tunnel,
    model.wireguardClientSim,
    runDomain,
    runEnabled,
    runOrder,
    selectedAgents,
    selectedBusinessScenarios,
    selectedWeightTotal,
    agentWeights
  ]);
  const realBusinessReadinessRows = useMemo(() => {
    const rows: ReadinessRow[] = [];
    const add = (level: ReadinessRow["level"], domain: string, item: string, detail: string, action = "-") => {
      rows.push({ key: `real-${domain}-${item}-${rows.length}`, level, domain, item, detail, action });
    };
    if (!activeEnvironment.controllerHost.trim() || !activeEnvironment.controllerPort) {
      add("block", "测试环境", "控制层地址", "当前测试环境缺少控制层地址或端口。", "到测试环境页补齐控制层地址。");
    } else {
      add("ok", "测试环境", "控制层地址", environmentController);
    }
    const effectiveCsv = getEffectiveCsvInput(activeEnvironment.csvPath.trim() || model.run.csvPath.trim());
    if (!effectiveCsv.content.trim() && !effectiveCsv.path.trim()) {
      add("block", "测试环境", "CSV 数据", "真实业务场景需要 CSV 用户数据。", "在测试环境上传 CSV 或填写执行端可读取路径。");
    } else if (csvInspection.mode !== "path" && csvInspection.missing.length) {
      add("block", "测试环境", "CSV 字段", `CSV 缺少字段: ${csvInspection.missing.join(", ")}`, "重新上传包含必需字段的 CSV。");
    } else {
      add("ok", "测试环境", "CSV 数据", effectiveCsv.content.trim() ? `已加载 CSV，${csvInspection.rowCount} 行数据。` : csvInspection.mode === "preview" ? `使用路径: ${displayPath(effectiveCsv.path)}，已读取本机表头预览。` : `使用路径: ${displayPath(effectiveCsv.path)}`);
    }
    if (model.run.remoteEnabled) {
      if (!selectedAgents.length) {
        add("block", "Agent", "远程执行节点", "远程模式已开启，但没有选择 Agent。", "在压测环境中选择在线 Agent。");
      } else if (selectedWeightTotal !== 100 || selectedAgents.some((agent) => clampPercent(agentWeights[agent.id] || 0) <= 0)) {
        add("block", "Agent", "分压比例", `当前分压合计 ${selectedWeightTotal}%，且每个选中 Agent 必须大于 0。`, "调整 Agent 分压比例为合计 100%。");
      } else {
        add("ok", "Agent", "分压比例", `已选择 ${selectedAgents.length} 个 Agent，分压合计 100%。`);
      }
      const offline = selectedAgents.filter((agent) => agent.status !== "online");
      if (offline.length) add("warn", "Agent", "在线状态", `存在非在线 Agent: ${offline.map((agent) => agentDisplayName(agent)).join(", ")}`, "执行前刷新 Agent 状态。");
      const unsupported = selectedAgents.filter((agent) => agent.version !== EXPECTED_AGENT_VERSION || agent.mixed_journey === false || agent.real_business === false);
      if (unsupported.length) {
        add("block", "Agent", "版本能力", `真实业务场景需要 Agent ${EXPECTED_AGENT_VERSION} 且支持 mixed_journey/real_business，当前不匹配: ${unsupported.map((agent) => `${agentDisplayName(agent)}=版本${agent.version || "未知"}, mixed_journey=${agent.mixed_journey === undefined ? "未透传" : agent.mixed_journey ? "是" : "否"}, real_business=${agent.real_business === undefined ? "未透传" : agent.real_business ? "是" : "否"}`).join(", ")}`, "在压测环境点击更新，或复制安装/更新命令重新安装 Agent。");
      } else {
        add("ok", "Agent", "版本能力", `已满足真实业务场景能力版本 ${EXPECTED_AGENT_VERSION}；若旧 manager 未透传能力字段，启动前会直连 /health 再确认。`);
      }
      const busy = selectedAgents.filter((agent) => Number(agent.jobs_running || 0) > 0);
      if (busy.length) add("warn", "Agent", "运行中任务", `存在运行中任务: ${busy.map((agent) => `${agentDisplayName(agent)}=${agent.jobs_running}`).join("，")}`, "建议等待任务结束或清理后再启动真实业务压测。");
      const toolBroken = selectedAgents.filter((agent) => agent.ip_cmd_error || agent.wg_cmd_error || !agent.ip_cmd_path || !agent.wg_cmd_path);
      if (toolBroken.length) add("block", "Agent", "ip/wg 能力", `存在 ip/wg 能力异常 Agent: ${toolBroken.map((agent) => `${agentDisplayName(agent)}`).join("，")}`, "更新 Agent 安装脚本，或在 Linux 节点安装 iproute/wireguard-tools。");
      const overloadRisk = realBusinessAgentPlanRows.filter((row: any) => Number(row.cpu || 0) > 0 && Number(row.concurrency || 0) > Number(row.cpu || 0) * 200);
      if (overloadRisk.length) add("warn", "Agent", "单节点并发风险", `部分 Agent 单节点计划并发超过 CPU*200: ${overloadRisk.map((row: any) => `${row.agent}=${row.concurrency}/${row.cpu}核`).join("，")}`, "建议增加 Agent 或降低单节点分片，避免压测端先成为瓶颈。");
    } else {
      add("ok", "Agent", "执行模式", "本次使用本地托管 Agent。");
    }
    if (!enabledRealBusinessScenarios.length) {
      add("block", "真实业务场景", "业务场景", "至少启用一个真实业务场景。", "在真实业务场景中新增或启用场景。");
    } else {
      add("ok", "真实业务场景", "业务场景", `已启用 ${enabledRealBusinessScenarios.length} 个真实业务场景。`);
    }
    realBusinessLoadIssues.forEach((issue) => add("block", "真实业务场景", "压测模型", issue, "调整真实业务场景的压测模型配置。"));
    realBusinessDependencyIssues.slice(0, 8).forEach((issue) => add(
      "block",
      "真实业务场景",
      "变量依赖",
      `${issue.scenarioName} 第${issue.index}步 ${issue.stepName} 缺少上游变量: ${issue.missing.join(", ")}`,
      "调整动作顺序，或在变量流中补齐上游输出。"
    ));
    if (realBusinessDependencyIssues.length > 8) {
      add("block", "真实业务场景", "变量依赖", `还有 ${realBusinessDependencyIssues.length - 8} 个变量依赖问题未展示。`, "打开真实业务场景页逐项处理。")
    }
    const enabledSteps = enabledRealBusinessScenarios.flatMap((scenario) => effectiveRealBusinessSteps(scenario));
    const needsNamespace = enabledSteps.some((step) => step.type === "client" || step.action === "create_client" || step.action === "wait_ready" || step.action === "business_access");
    const needsBusinessLoader = enabledSteps.some((step) => step.action === "business_access");
    if (needsNamespace && model.run.remoteEnabled && !selectedAgents.some((agent) => agent.namespace_mode)) {
      add("block", "WireGuard", "namespace 能力", "真实业务场景包含客户端/业务访问动作，但已选 Agent 未报告 namespace 能力。", "在压测环境刷新能力，或更新 Linux Agent。");
    }
    if (needsBusinessLoader && model.run.remoteEnabled) {
      const missingBusinessLoader = selectedAgents.filter((agent) => agent.business_loader === false);
      if (missingBusinessLoader.length) {
        add("block", "Agent", "business-loader", `真实业务场景包含业务访问，但以下 Agent 未报告 business-loader: ${missingBusinessLoader.map((agent) => agentDisplayName(agent)).join("，")}`, "重新安装或更新 Agent，确认 business-loader 已随包部署。");
      }
    }
    if (csvInspection.mode === "content" && csvInspection.rowCount > 0 && csvInspection.rowCount < realBusinessPeakConcurrency) {
      add("block", "测试环境", "CSV 行数", `当前 CSV 只有 ${csvInspection.rowCount} 行，峰值并发需要 ${realBusinessPeakConcurrency} 个用户。`, "补充 CSV 用户数据，或降低真实业务峰值并发。");
    }
    if (model.run.remoteEnabled && csvInspection.mode === "content" && csvInspection.rowCount > 0) {
      const insufficientShards = realBusinessAgentPlanRows.filter((row: any) => Number(row.concurrency || 0) > csvInspection.rowCount);
      if (insufficientShards.length && selectedAgents.length === 1) {
        add("block", "测试环境", "CSV 分片", `单 Agent 计划并发 ${insufficientShards[0].concurrency}，CSV 行数 ${csvInspection.rowCount}。`, "补充 CSV 或降低该 Agent 分片并发。");
      } else if (selectedAgents.length > 1) {
        add("ok", "测试环境", "CSV 分片", `GUI 启动时会按 Agent 权重分片 CSV，当前峰值并发 ${realBusinessPeakConcurrency}。`);
      }
    }
    if (mixedLogDetailMode && realBusinessPeakConcurrency >= 1000) {
      add("warn", "日志", "详细日志模式", `当前峰值并发 ${realBusinessPeakConcurrency} 且开启详细日志，可能增加 GUI 和 Agent 回传压力。`, "正式压测建议切换为简洁日志，仅排障时开启详细日志。");
    } else {
      add("ok", "日志", "日志模式", mixedLogDetailMode ? "详细日志，仅建议排障使用。" : "简洁日志，适合正式压测。");
    }
    const missingControl = enabledSteps.filter((step) => step.type === "control" && !step.assetRef?.id && !step.config.controlScenarioId && !step.config.controlInterfaceId);
    if (missingControl.length) add("block", "真实业务场景", "控制动作资产", "存在控制动作未选择接口或场景。", "在业务场景动作表中补齐引用资产。");
    const missingBusiness = enabledSteps.filter((step) => step.type === "business" && !(step.config.businessScenarioIds || []).length && !(step.config.businessInterfaceIds || []).length);
    if (missingBusiness.length) add("block", "真实业务场景", "业务访问资产", "存在业务访问动作未选择业务接口或业务场景。", "在业务场景动作表中补齐引用资产。");
    return rows;
  }, [
    activeEnvironment.controllerHost,
    activeEnvironment.controllerPort,
    activeEnvironment.csvPath,
    agentWeights,
    csvInspection,
    enabledRealBusinessScenarios,
    environmentController,
    mixedLogDetailMode,
    model.run.csvPath,
    model.run.remoteEnabled,
    realBusinessPeakConcurrency,
    realBusinessLoadIssues,
    realBusinessDependencyIssues,
    realBusinessAgentPlanRows,
    selectedAgents,
    selectedWeightTotal
  ]);

  const jumpToReadinessTarget = (row: ReadinessRow) => {
    if (row.domain === "测试环境") {
      setView("environment");
      return;
    }
    if (row.domain === "Agent") {
      setView("run");
      setRunDomain("env");
      return;
    }
    if (row.domain === "控制层") {
      setView("run");
      setRunDomain("control");
      return;
    }
    if (row.domain === "业务层") {
      setView("run");
      setRunDomain("business");
      return;
    }
    if (row.domain === "WireGuard") {
      setView("run");
      setRunDomain("wireguard");
      return;
    }
    if (row.domain === "隧道") {
      setView("run");
      setRunDomain("tunnel");
    }
  };
  const renderReadinessAction = (_: string, row: ReadinessRow) => (
    <Space direction="vertical" size={4}>
      <Text type="secondary">{row.action}</Text>
      {row.level !== "ok" ? (
        <Button size="small" onClick={() => jumpToReadinessTarget(row)}>去处理</Button>
      ) : null}
    </Space>
  );
  const confirmStartWithReadiness = async (title: string, starter: () => Promise<void>, readinessRows = executionReadinessRows) => {
    const blocks = readinessRows.filter((row) => row.level === "block");
    if (blocks.length) {
      Modal.error({
        title: `${title} 已被执行前检查阻断`,
        width: 720,
        content: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Text>请先处理以下阻断项，再启动任务。</Text>
            <Table
              rowKey="key"
              size="small"
              pagination={false}
              dataSource={blocks}
              columns={[
                { title: "域", dataIndex: "domain", width: 100 },
                { title: "检查项", dataIndex: "item", width: 140 },
                { title: "说明", dataIndex: "detail" },
                { title: "建议动作", dataIndex: "action", width: 220, render: renderReadinessAction }
              ]}
            />
          </Space>
        )
      });
      return;
    }
    const warnings = readinessRows.filter((row) => row.level === "warn");
    if (warnings.length) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: `${title} 存在 ${warnings.length} 个提醒项`,
          width: 720,
          okText: "继续启动",
          cancelText: "先去处理",
          content: (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Text>这些问题不一定阻断执行，但可能影响结果解释或现场稳定性。</Text>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={warnings}
                columns={[
                  { title: "域", dataIndex: "domain", width: 100 },
                  { title: "检查项", dataIndex: "item", width: 140 },
                  { title: "说明", dataIndex: "detail" },
                  { title: "建议动作", dataIndex: "action", width: 220, render: renderReadinessAction }
                ]}
              />
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    await starter();
  };
  const businessOverviewData = useMemo(() => businessOverview(businessSummaryRaw), [businessSummaryRaw]);
  const normalizedBusinessNodes = useMemo(() => buildResultNodes(businessSummaryRaw, "business_app"), [businessSummaryRaw]);
  const businessTimingText = useMemo(() => jobsTimingText(businessJobs), [businessJobs]);
  const businessCurrentPhase = useMemo(() => businessJobs.find((job) => !isTerminalJobStatus(job.status))?.phaseName || businessJobs[businessJobs.length - 1]?.phaseName || "-", [businessJobs]);
  const wireGuardBusinessJobs = useMemo(() => businessJobs.filter((job) => job.label.includes("WG客户端池")), [businessJobs]);
  const wireGuardBusinessActive = wireGuardBusinessJobs.some((job) => !isTerminalJobStatus(job.status));
  const wireGuardBusinessPhase = wireGuardBusinessJobs.length
    ? (wireGuardBusinessActive ? "running" : (wireGuardBusinessJobs.some((job) => job.status === "failed") ? "failed" : "done"))
    : "idle";
  const wireGuardBusinessOverviewData = wireGuardBusinessJobs.length ? businessOverviewData : businessOverview(null);
  const wireGuardBusinessTimingText = useMemo(() => jobsTimingText(wireGuardBusinessJobs), [wireGuardBusinessJobs]);
  const businessAgentSummaryRows = useMemo(() => businessAgentRows(businessJobs), [businessJobs]);
  const businessScenarioRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_scenarios, "scenario", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessInterfaceRows = useMemo(() => businessGroupRows(businessSummaryRaw?.business_interfaces, "interface", Number(businessSummaryRaw?.elapsed_sec || 0)), [businessSummaryRaw]);
  const businessFailureDetails = useMemo(() => businessFailureRows(businessSummaryRaw), [businessSummaryRaw]);
  const businessPhaseRows = useMemo(() => {
    const rows = Array.isArray(businessSummaryRaw?.business_phases) ? businessSummaryRaw.business_phases : [];
    return rows.map((item: any, index: number) => {
      const total = Number(item?.total_requests || 0);
      const success = Number(item?.successful_count || 0);
      const fail = Number(item?.failed_count || 0);
      return {
        key: `${item?.name || "phase"}-${index}`,
        name: item?.name || `阶段${index + 1}`,
        elapsedSec: Number(item?.elapsed_sec || 0),
        total,
        success,
        fail,
        successRate: total > 0 ? success / total : 0,
        rps: Number(item?.business_rps || 0),
        uploadMbps: Number(item?.business_upload_mbps || 0),
        downloadMbps: Number(item?.business_download_mbps || 0)
      };
    });
  }, [businessSummaryRaw]);
  const businessErrorRankingRows = useMemo(() => {
    const byType = new Map<string, number>();
    const byMsg = new Map<string, number>();
    const add = (map: Map<string, number>, key: string, count = 1) => map.set(key || "-", (map.get(key || "-") || 0) + Number(count || 0));
    for (const row of businessFailureDetails) {
      add(byType, row.errorType);
      add(byMsg, row.errorMsg);
    }
    Object.entries(businessSummaryRaw?.error_counter || {}).forEach(([name, count]) => add(byType, name, Number(count || 0)));
    const top = (kind: string, map: Map<string, number>) => [...map.entries()]
      .map(([name, count]) => ({ key: `${kind}-${name}`, kind, name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    return [...top("错误类型", byType), ...top("错误信息", byMsg)];
  }, [businessFailureDetails, businessSummaryRaw]);
  const businessResultSuggestions = useMemo(() => {
    const out: string[] = [];
    const total = Number(businessSummaryRaw?.total_requests || 0);
    const fail = Number(businessSummaryRaw?.failed_count || 0);
    const maxP95 = businessInterfaceRows.reduce((acc, item) => Math.max(acc, Number(item.p95Ms || 0)), 0);
    if (total > 0 && fail / total > 0.05) out.push("业务层错误率超过 5%，建议先查看业务错误排行榜和失败样本，再继续扩大并发。");
    if (maxP95 > 3000) out.push("业务接口最大 P95 超过 3s，建议用阶梯加压复跑，定位业务链路容量拐点。");
    if (businessFailureDetails.some((item) => item.missingVars.length)) out.push("失败样本中存在缺失变量，优先检查 user_contexts.jsonl、业务变量流和上游提取变量。");
    if (businessFailureDetails.some((item) => /timeout|deadline|connection|tls|handshake/i.test(`${item.errorType} ${item.errorMsg}`))) out.push("存在 timeout/connection/TLS 类错误，建议同步检查 Agent、WireGuard 隧道路由、网关和业务服务。");
    if (total > 0 && Number(businessSummaryRaw?.business_download_mbps || 0) <= 0 && Number(businessSummaryRaw?.business_upload_mbps || 0) <= 0) out.push("业务吞吐为 0 或接近 0，建议确认业务 URL 是否返回有效响应体，以及隧道路由是否真正经过业务链路。");
    if (!out.length && total > 0) out.push("业务层结果暂未发现明显异常，可继续延长稳态时间或切换阶梯加压寻找容量边界。");
    return out;
  }, [businessFailureDetails, businessInterfaceRows, businessSummaryRaw]);
  const businessTrendDisplayRows = useMemo(() => {
    const reversed = [...businessTrendPoints].reverse();
    return reversed.length <= 60 ? reversed : reversed.slice(0, 60);
  }, [businessTrendPoints]);
  const mixedStageRows = useMemo(() => {
    if (!summaryRaw || !String(summaryRaw.kind || "").startsWith("mixed_journey")) return [];
    const labels: Record<string, string> = {
      login: "登录",
      policy: "策略获取",
      tunnel_ready: "客户端/隧道 Ready",
      business: "业务访问",
      refresh: "refreshToken",
      app_list: "应用列表",
      logout: "登出",
      cleanup: "清理"
    };
    return Object.entries(summaryRaw.stages || {}).map(([key, value]: [string, any]) => {
      const success = Number(value?.success || 0);
      const fail = Number(value?.fail || 0);
      const total = success + fail;
      return {
        key,
        stage: labels[key] || key,
        success,
        fail,
        errorRate: total > 0 ? fail / total * 100 : 0,
        rps: Number(value?.rps || 0),
        avgMs: Number(value?.avg_ms || 0),
        p95Ms: Number(value?.p95_ms || 0)
      };
    });
  }, [summaryRaw]);
  const mixedLoadStageRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.load_stages) ? summaryRaw.load_stages : [];
    return rows.map((item: any, index: number) => {
      const stages = item?.stages || {};
      const business = stages.business || {};
      const tunnel = stages.tunnel_ready || {};
      return {
        key: item?.id || `load-stage-${index}`,
        index: Number(item?.index || index + 1),
        name: item?.name || item?.id || `阶段${index + 1}`,
        durationSec: Number(item?.duration_sec || 0),
        concurrency: Number(item?.concurrency || 0),
        totalUsers: Number(item?.total_users || 0),
        completedUsers: Number(item?.completed_users || 0),
        failedUsers: Number(item?.failed_users || 0),
        readyClients: Number(item?.peak_ready || tunnel.success || 0),
        businessRps: Number(business.rps || item?.business?.business_rps || 0),
        avgMs: Number(business.avg_ms || item?.business?.avg_ms || 0),
        businessP95: normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0))
      };
    });
  }, [summaryRaw]);

  const mixedThresholdRows = useMemo(() => {
    const checks = Array.isArray(summaryRaw?.thresholds?.checks) ? summaryRaw.thresholds.checks : [];
    return checks.map((item: any, index: number) => ({
      key: `${item?.name || "threshold"}-${index}`,
      label: item?.label || item?.name || "-",
      type: item?.type === "p95_ms" ? "P95" : "错误率",
      value: Number(item?.value || 0),
      threshold: Number(item?.threshold || 0),
      pass: item?.pass !== false
    }));
  }, [summaryRaw]);
  const mixedFailureTopRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.failure_top) ? summaryRaw.failure_top : [];
    return rows.map((item: any, index: number) => ({
      key: `${item?.stage || "failure"}-${index}`,
      stage: item?.stage || "-",
      reason: item?.reason || "-",
      count: Number(item?.count || 0)
    }));
  }, [summaryRaw]);
  const realBusinessReadyDiagnostics = useMemo(() => mixedReadyDiagnostics(summaryRaw), [summaryRaw]);
  const realBusinessScenarioMetricRows = useMemo(() => realBusinessScenarioMetrics(summaryRaw), [summaryRaw]);
  const mixedFailureEvidenceRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.failure_attribution) ? summaryRaw.failure_attribution : [];
    return rows.map((item: any, index: number) => ({
      key: `${item?.stage || "failure"}-${item?.reason || index}-${index}`,
      domain: item?.domain || "-",
      stage: item?.stage || "-",
      reason: item?.reason || "-",
      count: Number(item?.count || 0),
      sampleUser: item?.sample_user || "-",
      sampleNamespace: item?.sample_namespace || "-",
      sampleUrl: item?.sample_url || "-",
      sampleError: item?.sample_error || "-",
      evidenceFile: item?.evidence_file || "-"
    }));
  }, [summaryRaw]);
  const mixedFailureAttributionRows = useMemo(() => {
    if (!mixedStageRows.length) return [];
    const groups = [
      { key: "control", domain: "控制层", stages: ["login", "policy"], advice: "优先检查控制器认证/策略接口容量、超时、变量提取和服务端错误。" },
      { key: "client", domain: "客户端/隧道", stages: ["tunnel_ready"], advice: "优先检查 Agent namespace、WireGuard handshake、allowedIps、MTU 和网关 peer。" },
      { key: "business", domain: "业务访问", stages: ["business"], advice: "优先检查授权应用、业务接口成功率、隧道路由和网关到应用链路。" },
      { key: "session", domain: "会话维护", stages: ["refresh", "app_list", "logout"], advice: "优先检查 refreshToken、应用列表、登出接口和 token 生命周期。" },
      { key: "cleanup", domain: "资源清理", stages: ["cleanup"], advice: "优先检查 namespace/interface 残留和 Agent 清理权限。" }
    ];
    return groups.map((group) => {
      const rows = mixedStageRows.filter((row) => group.stages.includes(row.key));
      const success = rows.reduce((acc, row) => acc + Number(row.success || 0), 0);
      const fail = rows.reduce((acc, row) => acc + Number(row.fail || 0), 0);
      const total = success + fail;
      const p95 = rows.reduce((acc, row) => Math.max(acc, Number(row.p95Ms || 0)), 0);
      const rps = rows.reduce((acc, row) => acc + Number(row.rps || 0), 0);
      return {
        key: group.key,
        domain: group.domain,
        success,
        fail,
        errorRate: total > 0 ? fail / total * 100 : 0,
        p95,
        rps,
        advice: group.advice
      };
    }).filter((row) => row.success > 0 || row.fail > 0 || row.key === "control" || row.key === "client" || row.key === "business");
  }, [mixedStageRows]);

  const mixedPrimaryBottleneck = useMemo(() => {
    if (!mixedFailureAttributionRows.length) return null;
    const failed = [...mixedFailureAttributionRows].filter((row) => row.fail > 0).sort((a, b) => b.fail - a.fail || b.errorRate - a.errorRate);
    if (failed.length) return failed[0];
    const slow = [...mixedFailureAttributionRows].filter((row) => row.p95 > 3000).sort((a, b) => b.p95 - a.p95);
    return slow[0] || null;
  }, [mixedFailureAttributionRows]);

  const realBusinessScenarioResultRows = useMemo(() => {
    const rows = Array.isArray(summaryRaw?.scenario_results) ? summaryRaw.scenario_results : [];
    const byScenario = new Map<string, any>();
    rows.forEach((item: any, index: number) => {
      const id = item?.scenario_id || `scenario-${index}`;
      const stages = item?.stages || {};
      const business = stages.business || {};
      const tunnel = stages.tunnel_ready || {};
      const current = byScenario.get(id) || {
        key: id,
        name: item?.scenario_name || id || "-",
        totalUsers: 0,
        completedUsers: 0,
        failedUsers: 0,
        readyClients: 0,
        businessSuccess: 0,
        businessFail: 0,
        businessRps: 0,
        businessP95: 0,
        samples: 0,
        stepMap: new Map<string, any>()
      };
      current.samples += 1;
      current.totalUsers += Number(item?.total_users || 0);
      current.completedUsers += Number(item?.completed_users || 0);
      current.failedUsers += Number(item?.failed_users || 0);
      current.readyClients = Math.max(current.readyClients, Number(item?.peak_ready_clients || tunnel.success || 0));
      current.businessSuccess += Number(business.success || 0);
      current.businessFail += Number(business.fail || 0);
      current.businessRps += Number(business.rps || item?.business?.business_rps || 0);
      current.businessP95 = Math.max(current.businessP95, normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0)));
      if (Array.isArray(item?.step_results)) {
        item.step_results.forEach((step: any, stepIndex: number) => {
          const stepKey = `${step?.step_id || step?.action || stepIndex}`;
          const existing = current.stepMap.get(stepKey) || {
            key: `${id}-step-${stepKey}`,
            index: Number(step?.index || stepIndex + 1),
            name: step?.step_name || step?.action || "-",
            flowNodeKind: step?.flow_node_kind || "",
            flowIteration: Number(step?.flow_iteration || 0),
            flowPath: step?.flow_path || "",
            flowBranch: step?.flow_branch || "",
            action: step?.action || "-",
            stage: step?.stage || "-",
            phase: step?.phase || "-",
            runMode: step?.run_mode || "-",
            schedule: step?.schedule || {},
            asset: step?.asset || "-",
            success: 0,
            fail: 0,
            inputVars: Array.isArray(step?.input_vars) ? step.input_vars.join(", ") : "-",
            outputVars: Array.isArray(step?.output_vars) ? step.output_vars.join(", ") : "-",
            missingVars: new Set<string>(),
            reasons: new Set<string>()
          };
          const ok = step?.status ? step.status === "success" : Boolean(step?.success);
          const successCount = Number(step?.success || 0);
          const failCount = Number(step?.fail || 0);
          const skippedCount = Number(step?.skipped || 0);
          if (successCount > 0 || failCount > 0 || skippedCount > 0) {
            existing.success += successCount;
            existing.fail += failCount;
            existing.skipped = Number(existing.skipped || 0) + skippedCount;
          } else if (ok) existing.success += 1;
          else existing.fail += 1;
          (Array.isArray(step?.missing_vars) ? step.missing_vars : []).forEach((name: string) => existing.missingVars.add(name));
          if (step?.reason) existing.reasons.add(String(step.reason));
          current.stepMap.set(stepKey, existing);
        });
      }
      byScenario.set(id, current);
    });
    return [...byScenario.values()].map((item) => ({
      ...item,
      stepResults: [...item.stepMap.values()]
        .sort((a: any, b: any) => Number(a.index || 0) - Number(b.index || 0))
        .map((step: any) => ({
          ...step,
          missingVars: [...step.missingVars].join(", "),
          reason: [...step.reasons].slice(0, 3).join("；")
        })),
      stepMap: undefined
    }));
  }, [summaryRaw]);

  const realBusinessJourneyDebugRows = useMemo(() => {
    const rows: any[] = [];
    executionJobs.forEach((job) => {
      const debug = job.journeyDebug;
      if (!debug || typeof debug !== "object") return;
      const virtualUser = debug.virtual_user && typeof debug.virtual_user === "object" ? debug.virtual_user : {};
      const steps = Array.isArray(debug.steps) ? debug.steps : [];
      steps.forEach((step: any, index: number) => {
        rows.push({
          key: `${job.agentId || job.label || job.jobId || "agent"}-${index}`,
          agent: formatJobAgentName(job),
          user: virtualUser.id || virtualUser.user_id || virtualUser.virtual_user_id || "-",
          scenario: virtualUser.scenario || debug.scenario || "-",
          state: virtualUser.state || debug.state || "-",
          index: Number(step.index || step.step_index || index + 1),
          name: step.step_name || step.name || step.action || "-",
          action: step.action || "-",
          phase: step.phase || "-",
          runMode: step.run_mode || step.runMode || "-",
          status: step.status || "-",
          inputVars: Array.isArray(step.input_vars) ? step.input_vars.join(", ") : Array.isArray(step.inputVars) ? step.inputVars.join(", ") : "",
          outputVars: Array.isArray(step.output_vars) ? step.output_vars.join(", ") : Array.isArray(step.outputVars) ? step.outputVars.join(", ") : "",
          missingVars: Array.isArray(step.missing_vars) ? step.missing_vars.join(", ") : Array.isArray(step.missingVars) ? step.missingVars.join(", ") : "",
          reason: step.reason || step.error || "",
          contextPath: debug.context_path || debug.contextPath || ""
        });
      });
    });
    return rows.slice(0, 200);
  }, [executionJobs]);

  const realBusinessLiveObservation = useMemo(() => {
    const mixedJobs = executionJobs.filter((job) => String(job.jobId || "").startsWith("mixed-"));
    const liveSummaries = mixedJobs.map((job) => job.summary).filter(Boolean);
    const isFinalMixedSummary = summaryRaw && String(summaryRaw.kind || "").startsWith("mixed_journey");
    const aggregateStage = (stageKey: string) => liveSummaries.reduce((acc: any, item: any) => {
      const stage = item?.stages?.[stageKey] || {};
      acc.success += Number(stage.success || 0);
      acc.fail += Number(stage.fail || 0);
      acc.rps += Number(stage.rps || 0);
      acc.p95_ms = Math.max(Number(acc.p95_ms || 0), Number(stage.p95_ms || 0));
      return acc;
    }, { success: 0, fail: 0, rps: 0, p95_ms: 0 });
    const liveRemainingValues = liveSummaries.map((item: any) => Number(item?.remaining_sec ?? Math.max(0, Number(item?.planned_duration_sec || 0) - Number(item?.elapsed_sec || 0))));
    const liveSummary = liveSummaries.length ? {
      kind: "mixed_journey_live",
      configured_concurrency: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.configured_concurrency || item?.worker_count || item?.runtime?.target || 0), 0),
      worker_count: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.worker_count || item?.configured_concurrency || item?.runtime?.target || 0), 0),
      active_workers: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.active_workers || item?.runtime?.started || 0), 0),
      journey_attempts: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.journey_attempts || item?.cumulative_journeys || item?.total_users || 0), 0),
      cumulative_journeys: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.cumulative_journeys || item?.journey_attempts || item?.total_users || 0), 0),
      completed_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.completed_users || 0), 0),
      failed_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.failed_users || 0), 0),
      online_effective_current: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_current || item?.runtime?.online || 0), 0),
      online_effective_peak: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || item?.runtime?.online || 0), 0),
      peak_online_users: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.online_effective_peak || item?.peak_online_users || item?.runtime?.online || 0), 0),
      peak_ready_clients: liveSummaries.reduce((acc: number, item: any) => acc + Number(item?.peak_ready_clients || item?.runtime?.ready || 0), 0),
      elapsed_sec: Math.max(...liveSummaries.map((item: any) => Number(item?.elapsed_sec || 0))),
      planned_duration_sec: Math.max(...liveSummaries.map((item: any) => Number(item?.planned_duration_sec || item?.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0))),
      remaining_sec: Math.max(...liveRemainingValues),
      stages: {
        login: aggregateStage("login"),
        policy: aggregateStage("policy"),
        tunnel_ready: aggregateStage("tunnel_ready"),
        refresh: aggregateStage("refresh"),
        business: aggregateStage("business")
      }
    } : null;
    const sourceSummary = isFinalMixedSummary ? summaryRaw : liveSummary;
    if (!sourceSummary) return null;
    const stages = sourceSummary.stages || {};
    const login = stages.login || {};
    const policy = stages.policy || {};
    const tunnel = stages.tunnel_ready || {};
    const refresh = stages.refresh || {};
    const business = stages.business || {};
    const configuredConcurrency = Number(sourceSummary.configured_concurrency || sourceSummary.worker_count || realBusinessPeakConcurrency || 0);
    const journeyAttempts = Number(sourceSummary.journey_attempts || sourceSummary.cumulative_journeys || sourceSummary.total_users || 0);
    const completedJourneys = Number(sourceSummary.completed_users || 0);
    const failedJourneys = Number(sourceSummary.failed_users || 0);
    const onlineEffective = Number(sourceSummary.online_effective_current || sourceSummary.online_effective_peak || sourceSummary.peak_online_users || 0);
    const readyClients = Number(sourceSummary.peak_ready_clients || tunnel.success || 0);
    const elapsedSecValue = Number(sourceSummary.elapsed_sec || 0);
    const plannedSecValue = Number(sourceSummary.planned_duration_sec || sourceSummary.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0);
    const rawUserStates = sourceSummary.metric_model?.user_states || sourceSummary.user_states || {};
    const rawUserStateTotal = ["pending", "initializing", "ready", "online", "business_running", "cleanup", "done", "failed"].reduce((acc, key) => acc + Number(rawUserStates[key] || 0), 0);
    const normalizedUserStates = rawUserStateTotal > 0 ? rawUserStates : {
      pending: Math.max(0, configuredConcurrency - completedJourneys - failedJourneys - readyClients),
      initializing: 0,
      ready: readyClients,
      online: onlineEffective,
      business_running: 0,
      cleanup: 0,
      done: completedJourneys,
      failed: failedJourneys
    };
    const userStateRows = [
      { key: "pending", name: "待启动", value: Number(normalizedUserStates.pending || 0) },
      { key: "initializing", name: "初始化中", value: Number(normalizedUserStates.initializing || 0) },
      { key: "ready", name: "Ready", value: Number(normalizedUserStates.ready || 0) },
      { key: "online", name: "在线有效", value: Number(normalizedUserStates.online || 0) },
      { key: "business_running", name: "业务中", value: Number(normalizedUserStates.business_running || 0) },
      { key: "cleanup", name: "清理中", value: Number(normalizedUserStates.cleanup || 0) },
      { key: "done", name: "完成", value: Number(normalizedUserStates.done || 0) },
      { key: "failed", name: "失败", value: Number(normalizedUserStates.failed || 0) }
    ];
    const rawActionMetrics = Array.isArray(sourceSummary.metric_model?.action_metrics)
      ? sourceSummary.metric_model.action_metrics
      : Array.isArray(sourceSummary.action_metrics) ? sourceSummary.action_metrics : [];
    const actionMetricRows = rawActionMetrics.map((item: any, index: number) => ({
      key: item?.action_id || item?.name || `action-${index}`,
      name: item?.name || item?.action_id || "-",
      type: item?.type || "-",
      samples: Number(item?.samples || 0),
      success: Number(item?.success || 0),
      fail: Number(item?.fail || 0),
      rps: Number(item?.rps || 0),
      avgMs: Number(item?.avg_ms || item?.avgMs || 0),
      p95Ms: Number(item?.p95_ms || item?.p95Ms || 0),
      p99Ms: Number(item?.p99_ms || item?.p99Ms || 0)
    }));
    const configuredSteps = realBusinessSelectedScenarios.flatMap((scenario) =>
      effectiveRealBusinessSteps(scenario).map((step, index) => ({ scenario, step, index }))
    );
    const summaryStepRows = Array.isArray(sourceSummary.step_results) ? sourceSummary.step_results : [];
    const summaryStepById = new Map<string, any>();
    summaryStepRows.forEach((step: any, index: number) => {
      const keys = [
        String(step?.step_id || ""),
        String(step?.action || ""),
        String(step?.step_name || ""),
        `${String(step?.action || "")}-${index}`
      ].filter(Boolean);
      keys.forEach((key) => summaryStepById.set(key, step));
    });
    const stageRows = configuredSteps.map(({ scenario, step, index }) => {
      const stageKey = realBusinessStageForAction(step.action);
      const matched = summaryStepById.get(step.id) || summaryStepById.get(step.action) || summaryStepById.get(step.name || "") || {};
      const stage = stages[stageKey] || {};
      return {
        key: `${scenario.id}-${step.id || index}`,
        name: step.name || REAL_BUSINESS_ACTION_LABELS[step.action] || step.action,
        stage: stageKey,
        phase: step.phase || matched?.phase || "-",
        runMode: step.runMode || matched?.run_mode || "-",
        success: Number(matched?.success_count ?? matched?.success ?? stage.success ?? 0),
        fail: Number(matched?.fail_count ?? matched?.fail ?? stage.fail ?? 0),
        skipped: Number(matched?.skipped || 0),
        reason: matched?.reason || ""
      };
    });
    return {
      configuredConcurrency,
      activeWorkers: Number(sourceSummary.active_workers || configuredConcurrency || 0),
      journeyAttempts,
      completedJourneys,
      failedJourneys,
      onlineEffective,
      readyClients,
      loginOk: Number(login.success || 0),
      policyOk: Number(policy.success || 0),
      refreshOk: Number(refresh.success || 0),
      refreshFail: Number(refresh.fail || 0),
      businessRps: Number(business.rps || sourceSummary.business?.business_rps || 0),
      businessFail: Number(business.fail || sourceSummary.business?.failed_count || 0),
      currentStage: String(sourceSummary.runtime?.stage_id || sourceSummary.current_stage_id || ""),
      elapsedSec: elapsedSecValue,
      plannedSec: plannedSecValue,
      remainingSec: Number(sourceSummary.remaining_sec ?? Math.max(0, plannedSecValue - elapsedSecValue)),
      onlineRate: configuredConcurrency > 0 ? onlineEffective / configuredConcurrency * 100 : 0,
      readyRate: configuredConcurrency > 0 ? readyClients / configuredConcurrency * 100 : 0,
      userStateRows,
      actionMetricRows,
      selectedScenarioNames: Array.isArray(sourceSummary.real_business_selected_scenario_names) ? sourceSummary.real_business_selected_scenario_names : [],
      stageRows,
      jobRows: mixedJobs.map((job) => ({
        key: job.jobId || job.label,
        agent: job.label || job.agentId || "-",
        jobId: job.jobId || "-",
        status: job.status || "-",
        concurrency: Number(job.concurrency || 0),
        error: job.error || mixedJobErrorDetail(job)
      }))
    };
  }, [executionJobs, realBusinessPeakConcurrency, realBusinessPlannedDurationSec, realBusinessSelectedScenarios, summaryRaw]);

  const mixedBusinessConclusion = useMemo(() => {
    if (!mixedStageRows.length) return null;
    const stage = (key: string) => mixedStageRows.find((item) => item.key === key);
    const totalUsers = Number(summaryRaw?.total_users || 0);
    const completedUsers = Number(summaryRaw?.completed_users || 0);
    const failedUsers = Number(summaryRaw?.failed_users || 0);
    const configuredConcurrency = Number(summaryRaw?.configured_concurrency || summaryRaw?.worker_count || realBusinessPeakConcurrency || 0);
    const journeyAttempts = Number(summaryRaw?.journey_attempts || summaryRaw?.cumulative_journeys || totalUsers || 0);
    const business = stage("business");
    const online = stage("tunnel_ready");
    return {
      totalUsers,
      completedUsers,
      failedUsers,
      configuredConcurrency,
      journeyAttempts,
      onlineUsers: Number(summaryRaw?.online_effective_peak || summaryRaw?.peak_online_users || summaryRaw?.peak_ready_clients || online?.success || 0),
      readyClients: Number(summaryRaw?.peak_ready_clients || online?.success || 0),
      elapsedSec: Number(summaryRaw?.elapsed_sec || 0),
      plannedSec: Number(summaryRaw?.real_business?.planned_duration_sec || realBusinessPlannedDurationSec || 0),
      pass: summaryRaw?.thresholds?.pass !== false && failedUsers <= 0,
      businessRequests: Number(businessSummaryRaw?.total_requests || 0),
      businessSuccessRate: businessOverviewData.successRate,
      businessRps: businessOverviewData.rps,
      avgMs: Number(business?.avgMs || businessInterfaceRows.reduce((acc, item) => acc + Number(item.avgMs || 0) * Number(item.count || 0), 0) / Math.max(1, businessInterfaceRows.reduce((acc, item) => acc + Number(item.count || 0), 0)) || 0),
      businessP95: normalizeBusinessP95ForDisplay(Number(business?.p95Ms || 0)) || businessInterfaceRows.reduce((acc, item) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p95Ms || 0))), 0),
      businessFail: business?.fail || Number(businessSummaryRaw?.failed_count || 0)
    };
  }, [businessInterfaceRows, businessOverviewData, businessSummaryRaw, mixedStageRows, realBusinessPlannedDurationSec, summaryRaw]);
  const mixedBusinessSuggestions = useMemo(() => {
    if (!mixedBusinessConclusion) return ["暂无真实业务场景结果。运行真实业务场景压测后，这里会显示业务结论。"];
    const out: string[] = [];
    if (mixedBusinessConclusion.pass) out.push("当前真实业务场景通过验收标准，可以作为本轮容量结果的候选基线。");
    if (mixedPrimaryBottleneck) out.push(`主瓶颈候选：${mixedPrimaryBottleneck.domain}，失败 ${mixedPrimaryBottleneck.fail}，错误率 ${fixedNumber(mixedPrimaryBottleneck.errorRate)}%，${mixedPrimaryBottleneck.advice}`);
    if (mixedBusinessConclusion.failedUsers > 0) out.push(`存在 ${mixedBusinessConclusion.failedUsers} 个用户场景失败，优先查看失败阶段 Top 和失败样本。`);
    if (mixedBusinessConclusion.onlineUsers < mixedBusinessConclusion.configuredConcurrency) out.push("在线有效峰值低于计划并发，优先检查认证、策略下发、隧道创建、refresh 和 Agent namespace 能力。");
    if (mixedBusinessConclusion.businessRequests > 0 && mixedBusinessConclusion.businessSuccessRate < 0.97) out.push("业务访问成功率低于 97%，建议先定位失败业务接口或应用授权/路由问题。");
    if (mixedBusinessConclusion.businessP95 > 3000) out.push("业务 P95 超过 3s，建议降低并发或用阶梯压测定位容量拐点。");
    if (!mixedBusinessConclusion.businessP95 && mixedBusinessConclusion.businessFail > 0) out.push("业务请求存在失败或超时，P95 已隐藏超时哨兵值，请优先查看失败集中位置和业务错误样本。");
    if (!out.length) out.push("结果已生成，建议结合历史任务对比确认是否达到目标容量。");
    return out;
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck]);
  const realBusinessCapacityModel = useMemo(() => {
    const raw = summaryRaw?.metric_model?.capacity_model || summaryRaw?.capacity_model;
    return raw && typeof raw === "object" ? raw as any : null;
  }, [summaryRaw]);
  const realBusinessCapacityConclusionRows = useMemo(() => {
    if (!mixedBusinessConclusion) return [];
    if (realBusinessCapacityModel) {
      const passed = Boolean(realBusinessCapacityModel.passed);
      const reasons = Array.isArray(realBusinessCapacityModel.blocking_reasons) ? realBusinessCapacityModel.blocking_reasons.filter(Boolean).join("；") : "";
      const readyRate = Number(realBusinessCapacityModel.ready_rate || 0);
      const completionRate = Number(realBusinessCapacityModel.completion_rate || 0);
      const businessSuccessRate = Number(realBusinessCapacityModel.business_success_rate || 0);
      return [
        { key: "capacity", name: "容量用户数", value: passed ? `${Number(realBusinessCapacityModel.capacity_users || 0)} 用户` : "未形成通过容量", status: passed ? "ready" : "warn", detail: passed ? String(realBusinessCapacityModel.capacity_formula || "通过阈值时取压测模型目标并发。") : `未通过容量判定：${reasons || "未满足容量阈值"}。` },
        { key: "peak", name: "峰值并发", value: `${Number(realBusinessCapacityModel.peak_concurrency || 0)} 用户`, status: "ready", detail: "压测模型配置的峰值并发，不等同于容量结论；容量只取满足稳定通过规则的最高并发。" },
        { key: "online", name: "在线有效峰值", value: `${Number(realBusinessCapacityModel.max_online_users || 0)} 用户`, status: readyRate >= 95 ? "ready" : "warn", detail: `${realBusinessCapacityModel.online_formula || "登录/策略成功且隧道Ready的在线有效用户。"} Ready率 ${fixedNumber(readyRate)}%。` },
        { key: "complete", name: "场景完成率", value: `${fixedNumber(completionRate)}%`, status: completionRate >= 95 ? "ready" : "warn", detail: `完成 ${Number(realBusinessCapacityModel.completed_users || 0)}，失败 ${Number(realBusinessCapacityModel.failed_users || 0)}。${realBusinessCapacityModel.cumulative_journey_policy || ""}` },
        { key: "business", name: "业务访问能力", value: `${fixedNumber(Number(realBusinessCapacityModel.business_rps || 0))} RPS / 平均 ${fixedNumber(Number(realBusinessCapacityModel.business_avg_ms || 0))} ms / P95 ${fixedNumber(Number(realBusinessCapacityModel.business_p95_ms || 0))} ms`, status: businessSuccessRate >= 97 ? "ready" : "warn", detail: `业务成功率 ${fixedNumber(businessSuccessRate)}%；数据来源 ${realBusinessCapacityModel.source || "metric_model"}。` }
      ];
    }
    const maxBusinessP95 = Math.max(1, Number(model.mixedScenario.thresholds.maxBusinessP95Ms || 3000));
    const minReadyRate = 95;
    const minCompletionRate = 95;
    const minBusinessSuccessRate = 97;
    const stageRows = mixedLoadStageRows.length ? mixedLoadStageRows : [{
      name: "本轮",
      concurrency: mixedBusinessConclusion.configuredConcurrency || realBusinessPeakConcurrency,
      completedUsers: mixedBusinessConclusion.completedUsers,
      failedUsers: mixedBusinessConclusion.failedUsers,
      readyClients: mixedBusinessConclusion.onlineUsers,
      businessRps: mixedBusinessConclusion.businessRps,
      avgMs: mixedBusinessConclusion.avgMs,
      businessP95: mixedBusinessConclusion.businessP95,
      totalUsers: mixedBusinessConclusion.journeyAttempts || mixedBusinessConclusion.totalUsers,
      businessSuccessRate: mixedBusinessConclusion.businessSuccessRate * 100
    }];
    const judgedStages = stageRows.map((row: any) => {
      const concurrency = Math.max(0, Number(row.concurrency || 0));
      const totalUsers = Math.max(0, Number(row.totalUsers || row.completedUsers || concurrency || 0));
      const completedUsers = Math.max(0, Number(row.completedUsers || 0));
      const failedUsers = Math.max(0, Number(row.failedUsers || 0));
      const readyClients = Math.max(0, Number(row.readyClients || 0));
      const businessP95 = normalizeBusinessP95ForDisplay(Number(row.businessP95 || 0));
      const avgMs = Number(row.avgMs || 0);
      const readyRate = concurrency > 0 ? readyClients / concurrency * 100 : 0;
      const completionRate = totalUsers > 0 ? completedUsers / totalUsers * 100 : 0;
      const businessSuccessRate = Number(row.businessSuccessRate ?? (mixedBusinessConclusion.businessSuccessRate * 100));
      const reasons: string[] = [];
      if (failedUsers > 0) reasons.push(`失败场景 ${failedUsers}`);
      if (readyRate < minReadyRate) reasons.push(`Ready率 ${fixedNumber(readyRate)}% < ${minReadyRate}%`);
      if (completionRate < minCompletionRate) reasons.push(`完成率 ${fixedNumber(completionRate)}% < ${minCompletionRate}%`);
      if (businessSuccessRate < minBusinessSuccessRate) reasons.push(`业务成功率 ${fixedNumber(businessSuccessRate)}% < ${minBusinessSuccessRate}%`);
      if (businessP95 > 0 && businessP95 > maxBusinessP95) reasons.push(`业务P95 ${fixedNumber(businessP95)}ms > ${maxBusinessP95}ms`);
      return {
        ...row,
        concurrency,
        totalUsers,
        completedUsers,
        failedUsers,
        readyClients,
        businessP95,
        avgMs,
        readyRate,
        completionRate,
        businessSuccessRate,
        passed: reasons.length === 0,
        reasons
      };
    });
    const passedStages = judgedStages.filter((row: any) => row.passed);
    const capacityStage = passedStages.length ? passedStages.reduce((best: any, row: any) => Number(row.concurrency || 0) > Number(best.concurrency || 0) ? row : best, passedStages[0]) : null;
    const peakStage = judgedStages.reduce((best: any, row: any) => Number(row.concurrency || 0) > Number(best.concurrency || 0) ? row : best, judgedStages[0]);
    const firstFailedStage = judgedStages.find((row: any) => !row.passed);
    const readyRate = mixedBusinessConclusion.configuredConcurrency > 0 ? mixedBusinessConclusion.onlineUsers / mixedBusinessConclusion.configuredConcurrency * 100 : 0;
    const completionRate = mixedBusinessConclusion.journeyAttempts > 0 ? mixedBusinessConclusion.completedUsers / mixedBusinessConclusion.journeyAttempts * 100 : 0;
    const capacityDetail = capacityStage
      ? `最高通过阶段：${capacityStage.name}；Ready率 ${fixedNumber(capacityStage.readyRate)}%，完成率 ${fixedNumber(capacityStage.completionRate)}%，业务成功率 ${fixedNumber(capacityStage.businessSuccessRate)}%，P95 ${fixedNumber(capacityStage.businessP95)}ms。`
      : firstFailedStage
        ? `未形成通过容量；首个未通过阶段：${firstFailedStage.name}，原因：${firstFailedStage.reasons.join("；") || "未满足容量阈值"}。`
        : "本轮存在失败、Ready不足或阈值未通过，不能给出稳定容量值。";
    return [
      { key: "capacity", name: "容量用户数", value: capacityStage ? `${capacityStage.concurrency} 用户` : "未形成通过容量", status: capacityStage ? "ready" : "warn", detail: capacityDetail },
      { key: "peak", name: "峰值并发", value: `${Number(peakStage?.concurrency || realBusinessPeakConcurrency || 0)} 用户`, status: "ready", detail: "压测模型配置的峰值并发，不等同于容量结论；容量只取满足稳定通过规则的最高阶段。" },
      { key: "online", name: "在线有效峰值", value: `${mixedBusinessConclusion.onlineUsers} 用户`, status: readyRate >= minReadyRate ? "ready" : "warn", detail: `相对计划并发 ${mixedBusinessConclusion.configuredConcurrency} 的在线有效率 ${fixedNumber(readyRate)}%；口径为登录/策略成功且隧道 Ready，启用 refresh 时要求刷新成功。` },
      { key: "complete", name: "场景完成率", value: `${fixedNumber(completionRate)}%`, status: completionRate >= minCompletionRate ? "ready" : "warn", detail: `累计场景完成 ${mixedBusinessConclusion.completedUsers}/${mixedBusinessConclusion.journeyAttempts}，失败 ${mixedBusinessConclusion.failedUsers}。` },
      { key: "business", name: "业务访问能力", value: `${fixedNumber(mixedBusinessConclusion.businessRps)} RPS / 平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms / P95 ${fixedNumber(mixedBusinessConclusion.businessP95)} ms`, status: mixedBusinessConclusion.businessSuccessRate * 100 >= minBusinessSuccessRate && (!mixedBusinessConclusion.businessP95 || mixedBusinessConclusion.businessP95 <= maxBusinessP95) ? "ready" : "warn", detail: `成功率 ${fixedNumber(mixedBusinessConclusion.businessSuccessRate * 100)}%，业务请求 ${mixedBusinessConclusion.businessRequests}，平均 ${fixedNumber(mixedBusinessConclusion.avgMs)} ms。容量判定阈值：成功率 >= ${minBusinessSuccessRate}%，P95 <= ${maxBusinessP95}ms。` }
    ];
  }, [mixedBusinessConclusion, mixedLoadStageRows, model.mixedScenario.thresholds.maxBusinessP95Ms, realBusinessCapacityModel, realBusinessPeakConcurrency]);

  const formatJobAgentName = (job: ExecutionJob) => {
    const normalizedBaseUrl = String(job.baseUrl || "").replace(/\/+$/, "");
    const matched = agents.find((agent) => agent.id === job.agentId || String(agent.base_url || "").replace(/\/+$/, "") === normalizedBaseUrl);
    return matched ? agentDisplayName(matched) : job.label || job.agentId || "-";
  };

  const realBusinessAgentResultRows = useMemo(() => {
    return executionJobs
      .filter((job) => job.summary && String(job.summary?.kind || "").startsWith("mixed_journey"))
      .map((job) => {
        const summary = job.summary || {};
        const stages = summary.stages || {};
        const business = stages.business || {};
        const tunnel = stages.tunnel_ready || {};
        const total = Number(summary.total_users || 0);
        const failed = Number(summary.failed_users || 0);
        const ready = Number(summary.peak_ready_clients || tunnel.success || 0);
        return {
          key: job.agentId || job.label || job.jobId,
          agent: formatJobAgentName(job),
          status: job.status,
          plannedConcurrency: Number(job.concurrency || summary.configured_concurrency || 0),
          totalUsers: total,
          completedUsers: Number(summary.completed_users || 0),
          failedUsers: failed,
          readyClients: ready,
          readyRate: total > 0 ? ready / total * 100 : 0,
          businessRps: Number(business.rps || summary.business?.business_rps || 0),
          businessP95: normalizeBusinessP95ForDisplay(Number(business.p95_ms || 0)),
          error: mixedJobErrorDetail(job)
        };
      });
  }, [agents, executionJobs]);

  const realBusinessAcceptanceConclusion = useMemo(() => {
    if (!mixedBusinessConclusion) return null;
    const capacityRow = realBusinessCapacityConclusionRows.find((row) => row.key === "capacity");
    const onlineRow = realBusinessCapacityConclusionRows.find((row) => row.key === "online");
    const businessRow = realBusinessCapacityConclusionRows.find((row) => row.key === "business");
    const failedReasons: string[] = [];
    if (mixedBusinessConclusion.failedUsers > 0) failedReasons.push(`存在 ${mixedBusinessConclusion.failedUsers} 个用户场景失败`);
    if (onlineRow?.status === "warn") failedReasons.push("在线有效峰值 未达到预期，隧道或客户端上线能力需复核");
    if (businessRow?.status === "warn") failedReasons.push("业务访问成功率或 P95 未达到验收阈值");
    if (mixedPrimaryBottleneck) failedReasons.push(`主瓶颈候选为 ${mixedPrimaryBottleneck.domain}`);
    const capacityValue = capacityRow?.status === "ready" ? String(capacityRow.value || "-") : "未形成稳定容量";
    const accepted = Boolean(mixedBusinessConclusion.pass && capacityRow?.status === "ready" && !failedReasons.some((item) => !item.includes("主瓶颈候选")));
    const nextActions: string[] = [];
    if (accepted) {
      nextActions.push("使用阶梯加压或提高 20%-30% 并发复跑，确认容量拐点和安全余量。");
      nextActions.push("至少保留本轮 HTML/JSON 报告和服务端监控截图，作为容量基线证据。");
    } else {
      if (mixedPrimaryBottleneck?.key === "control") nextActions.push("先降低并发或拆分登录/策略接口复跑，定位控制层超时、服务端异常和变量提取问题。");
      if (mixedPrimaryBottleneck?.key === "client") nextActions.push("先验证 Agent namespace、WireGuard handshake、allowedIps、MTU 和网关 peer，再复跑业务访问。");
      if (mixedPrimaryBottleneck?.key === "business") nextActions.push("先查看业务失败样本和授权应用链路，确认业务 URL、路由、网关到应用服务是否稳定。");
      if (mixedPrimaryBottleneck?.key === "session") nextActions.push("先检查 refreshToken、应用列表和登出动作的 token 生命周期，再复跑长稳态场景。");
      if (!nextActions.length) nextActions.push("建议切换为阶梯加压，从低并发开始复跑，观察 Ready、业务RPS和P95的拐点。");
      nextActions.push("复跑前请确认失败样本中请求/响应原文，避免把接口参数错误误判为容量瓶颈。");
    }
    return {
      status: accepted ? "accepted" : "review",
      title: accepted ? "本轮可作为容量候选结论" : "本轮暂不建议作为容量结论",
      recommendedCapacity: capacityValue,
      peakConcurrency: realBusinessCapacityConclusionRows.find((row) => row.key === "peak")?.value || "-",
      maxReadyUsers: onlineRow?.value || "-",
      businessCapability: businessRow?.value || "-",
      evidence: [
        `计划/峰值并发：${realBusinessCapacityConclusionRows.find((row) => row.key === "peak")?.value || "-"}`,
        `在线有效峰值：${onlineRow?.value || "-"}`,
        `业务访问能力：${businessRow?.value || "-"}`,
        `场景完成：${mixedBusinessConclusion.completedUsers}/${mixedBusinessConclusion.totalUsers}，失败 ${mixedBusinessConclusion.failedUsers}`
      ],
      failedReasons: failedReasons.length ? failedReasons : ["未发现阻断容量结论的失败项"],
      nextActions
    };
  }, [mixedBusinessConclusion, mixedPrimaryBottleneck, realBusinessCapacityConclusionRows]);

  const realBusinessMetricRows = useMemo<ReportMetricMappingRow[]>(() => {
    const valueText = (value: unknown, digits = 2) => {
      if (value === undefined || value === null || value === "") return "-";
      const n = Number(value);
      if (!Number.isFinite(n)) return String(value);
      return digits < 0 ? String(Math.round(n)) : fixedNumber(n, digits);
    };
    const stage = (key: string) => mixedStageRows.find((item) => item.key === key);
    const controlP95 = Math.max(Number(stage("login")?.p95Ms || 0), Number(stage("policy")?.p95Ms || 0));
    const tunnelStage = stage("tunnel_ready");
    const maxStageConcurrency = mixedLoadStageRows.reduce((acc: number, item: any) => Math.max(acc, Number(item.concurrency || 0)), 0);
    const peakConcurrency = Math.max(realBusinessPeakConcurrency, maxStageConcurrency);
    const cap = businessOverviewData.capacity || {};
    const maxBusinessP99 = businessInterfaceRows.reduce((acc: number, item: any) => Math.max(acc, normalizeBusinessP95ForDisplay(Number(item.p99Ms || 0))), 0);
    const encryptedTraffic = Number(businessOverviewData.wgTxMbps || 0) > 0 || Number(businessOverviewData.wgRxMbps || 0) > 0
      ? `TX ${fixedNumber(businessOverviewData.wgTxMbps)} / RX ${fixedNumber(businessOverviewData.wgRxMbps)}`
      : "-";
    const capacityValue = realBusinessCapacityConclusionRows.find((row) => row.key === "capacity")?.value || (mixedBusinessConclusion ? "未形成稳定容量" : "-");
    const hasBusinessAccess = enabledRealBusinessScenarios.some((scenario) => effectiveRealBusinessSteps(scenario).some((step) => step.action === "business_access"));
    const onlineInterpretation = hasBusinessAccess
      ? "表示业务场景中同时满足在线有效条件的客户端峰值；若要证明产品最大在线用户数，建议使用不含业务访问的在线保持场景复跑。"
      : "表示在线保持场景中同时满足登录、策略、隧道 Ready 和 refresh 条件的客户端峰值，可作为产品在线承载能力候选值。";
    const onlineLimitation = hasBusinessAccess
      ? "业务访问失败可能来自第三方应用或应用链路，不能单独用于否定产品在线能力。"
      : "仍建议结合服务端会话、网关 peer 和 refresh 成功率监控交叉确认。";
    const rows: ReportMetricMappingRow[] = [
      {
        key: "planned-concurrency",
        layer: "压测模型",
        metric: "计划并发用户数",
        value: valueText(peakConcurrency, -1),
        unit: "用户",
        sourceType: "配置值",
        source: "真实业务场景压测模型",
        formula: "固定/权重模型取总并发；阶梯模型取阶段峰值并发",
        interpretation: "本轮计划同时驱动的虚拟用户线程上限，用于校验任务是否按预期施压。",
        limitation: "这是调度目标，不等于服务端真实在线用户。"
      },
      {
        key: "max-active-users",
        layer: "压测模型",
        metric: "最大并发用户数",
        value: valueText(peakConcurrency, -1),
        unit: "用户",
        sourceType: "计算值",
        source: "压测阶段配置 + Agent分片计划",
        formula: "max(阶段并发, 计划峰值并发)",
        interpretation: "压测引擎在同一时间窗口内尝试维持的最大活跃用户规模。",
        limitation: "若 Agent 资源不足或服务端大量超时，实际完成场景会低于该值。"
      },
      {
        key: "max-online-users",
        layer: "客户端/隧道",
        metric: "最大在线用户数",
        value: valueText(mixedBusinessConclusion?.onlineUsers, -1),
        unit: "用户",
        sourceType: "近似采集值",
        source: "mixed summary online_effective_peak / peak_ready_clients",
        formula: "登录成功 + 策略成功 + WireGuard handshake Ready；启用 refresh 时要求 refresh 成功",
        interpretation: onlineInterpretation,
        limitation: onlineLimitation
      },
      {
        key: "capacity-users",
        layer: "容量结论",
        metric: "容量用户数",
        value: capacityValue,
        unit: mixedBusinessConclusion?.pass ? "用户" : "",
        sourceType: "推导值",
        source: "验收阈值 + 本轮压测模型 + 失败场景数",
        formula: "固定/权重模型通过稳定窗口时取本轮并发；阶梯模型取最高通过阶段并发；未通过时不输出容量值",
        interpretation: "代表当前业务场景在验收阈值内可稳定承载的候选用户规模。",
        limitation: "正式容量需要稳定窗口、服务端监控和至少一次复测确认，不能由累计场景数推导。"
      },
      {
        key: "new-connections",
        layer: "业务访问",
        metric: "新建连接数",
        value: valueText(cap.new_business_connections, -1),
        unit: "个",
        sourceType: "采集值",
        source: "business summary capacity.new_business_connections",
        interpretation: "业务访问阶段累计新建的 TCP/TLS 连接数量。",
        limitation: "仅覆盖业务访问执行器可观测连接，不包含控制层 HTTP 连接和服务端内部连接。"
      },
      {
        key: "new-connections-per-sec",
        layer: "业务访问",
        metric: "每秒新建连接数",
        value: valueText(cap.new_business_connections_per_sec),
        unit: "个/s",
        sourceType: "计算值",
        source: "business summary capacity.new_business_connections_per_sec",
        formula: "新建连接数 / 业务执行耗时",
        interpretation: "用于评估业务访问链路的新建连接压力。",
        limitation: "连接复用策略会显著影响该指标，不能直接等同于请求 RPS。"
      },
      {
        key: "max-business-connections",
        layer: "业务访问",
        metric: "最大业务连接数",
        value: valueText(cap.max_business_tcp_tls_connections, -1),
        unit: "个",
        sourceType: "采集值",
        source: "business summary capacity.max_business_tcp_tls_connections",
        interpretation: "业务访问阶段观测到的 TCP/TLS 连接峰值。",
        limitation: "这是执行端口径；服务端连接峰值建议结合网关和应用服务器监控交叉验证。"
      },
      {
        key: "encrypted-throughput",
        layer: "加密隧道",
        metric: "最大加密流量",
        value: encryptedTraffic,
        unit: "Mbps",
        sourceType: "采集值",
        source: "WireGuard 网卡 TX/RX 统计",
        interpretation: "WireGuard 隧道接口侧的加密流量吞吐，用于观察加解密链路压力。",
        limitation: "该值是隧道接口流量，不等同于应用层响应体吞吐；网卡统计不可用时显示为空。"
      },
      {
        key: "business-latency",
        layer: "业务访问",
        metric: "访问应用延时",
        value: `P95 ${valueText(mixedBusinessConclusion?.businessP95)} / P99 ${valueText(maxBusinessP99)}`,
        unit: "ms",
        sourceType: "采集值",
        source: "业务接口请求耗时统计",
        interpretation: "客户端经隧道访问授权应用的端到端 HTTP 延时。",
        limitation: "包含客户端执行器、隧道、网关转发和应用服务耗时，需结合阶段归因定位瓶颈。"
      },
      {
        key: "control-latency",
        layer: "控制层",
        metric: "控制层延时",
        value: valueText(controlP95),
        unit: "ms(P95)",
        sourceType: "采集值",
        source: "登录/策略阶段耗时统计",
        interpretation: "真实业务场景中控制面认证与策略获取的高分位耗时。",
        limitation: "这里只取登录和策略阶段较大 P95；接口级详情需查看控制层结果页。"
      },
      {
        key: "tunnel-ready",
        layer: "客户端/隧道",
        metric: "隧道 Ready 成功数",
        value: `${valueText(tunnelStage?.success, -1)} / ${valueText(Number(tunnelStage?.success || 0) + Number(tunnelStage?.fail || 0), -1)}`,
        unit: "客户端",
        sourceType: "采集值",
        source: "tunnel_ready 阶段结果",
        interpretation: "创建客户端并完成 WireGuard handshake 的数量，是业务访问前置条件。",
        limitation: "Ready 不代表业务应用一定可达，仍需 allowedIps、路由和授权共同满足。"
      },
      {
        key: "business-rps",
        layer: "业务访问",
        metric: "业务 RPS",
        value: valueText(businessOverviewData.rps),
        unit: "req/s",
        sourceType: "计算值",
        source: "业务请求总量 / 业务执行耗时",
        interpretation: "授权应用访问请求吞吐，用于观察业务层承压效果是否持续。",
        limitation: "多场景混跑时是整体 RPS，单接口 RPS 需查看业务层明细。"
      },
      {
        key: "failed-users",
        layer: "结果质量",
        metric: "失败场景数",
        value: valueText(mixedBusinessConclusion?.failedUsers, -1),
        unit: "用户",
        sourceType: "采集值",
        source: "mixed summary failed_users",
        interpretation: "任一关键动作失败的用户场景数量，用于判断容量结论是否可信。",
        limitation: "失败原因需结合瓶颈归因、失败集中位置和原始失败样本继续定位。"
      }
    ];
    return rows;
  }, [businessInterfaceRows, businessOverviewData, enabledRealBusinessScenarios, mixedBusinessConclusion, mixedLoadStageRows, mixedStageRows, realBusinessCapacityConclusionRows, realBusinessPeakConcurrency]);

  const variableFlowRows = useMemo(() => {
    if (!activeScenario) return [];
    const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
    return activeScenario.steps.map((step, index) => {
      const tpl = model.templates.find((item) => item.id === step.templateId);
      const refs = extractTemplateRefs(tpl?.bodyTemplate || "");
      const produces = (tpl?.extractors || []).map((item) => item.key).filter(Boolean);
      const analysis = analyzeStepConfig(activeScenario, model.templates, step, index, csvVariableNames);
      return {
        key: `${step.alias}-${index}`,
        order: index + 1,
        alias: step.alias,
        template: tpl?.name || step.templateId,
        consumes: refs,
        consumeSources: refs.map((name) => ({
          name,
          source: csvKeys.has(name.toLowerCase())
            ? "csv"
            : (step.variableBindings || []).some((binding) => binding.to === name)
              ? "binding"
              : BUILTIN_VARIABLES.has(name)
                ? "runtime"
                : "context"
        })),
        produces,
        bindings: step.variableBindings || [],
        analysis
      };
    });
  }, [activeScenario, model.templates, csvVariableNames]);
  const failureDetails = useMemo(() => {
    const perStepErrors = summaryRaw?.per_step_errors || {};
    const perStepErrorMsgs = summaryRaw?.per_step_error_msgs || {};
    const details: Array<{ key: string; label: string; errorType: string; errorMsg: string; count: number }> = [];
    Object.entries(perStepErrors).forEach(([label, typeMap]) => {
      const msgMap = perStepErrorMsgs[label] || {};
      const topMsgs = Object.entries(msgMap).sort((a, b) => Number(b[1]) - Number(a[1]));
      Object.entries(typeMap as Record<string, number>).forEach(([errorType, count]) => {
        const matchedMsg = topMsgs.find(([, msgCount]) => Number(msgCount) === Number(count))?.[0] || topMsgs[0]?.[0] || "-";
        details.push({
          key: `${label}_${errorType}_${matchedMsg}`,
          label,
          errorType,
          errorMsg: matchedMsg,
          count: Number(count || 0)
        });
      });
    });
    return details.sort((a, b) => b.count - a.count);
  }, [summaryRaw]);
  const controlErrorRanking = useMemo(() => {
    const byType = Object.entries(summaryRaw?.error_type_counter || {})
      .map(([name, count]) => ({ key: `type-${name}`, kind: "错误类型", name, count: Number(count || 0) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    const byMsg = Object.entries(summaryRaw?.error_msg_counter || {})
      .map(([name, count]) => ({ key: `msg-${name}`, kind: "错误信息", name, count: Number(count || 0) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
    return [...byType, ...byMsg];
  }, [summaryRaw]);
  const controlFailureSamples = useMemo(() => {
    const samples = Array.isArray(summaryRaw?.failure_samples) ? summaryRaw.failure_samples : [];
    const grouped = new Map<string, {
      key: string;
      at: string;
      user: string;
      steps: Set<string>;
      statusCode: number;
      errorType: string;
      errorMsg: string;
      request: string;
      response: string;
      sampleCount: number;
    }>();
    samples.forEach((item: any, index: number) => {
      const statusCode = Number(item.status_code || 0);
      const errorType = String(item.error_type || "-");
      const errorMsg = String(item.error_msg || "-");
      const key = `${statusCode}\u0000${errorType}\u0000${errorMsg}`;
      const step = String(item.step || "-");
      const existing = grouped.get(key);
      if (existing) {
        existing.steps.add(step);
        existing.sampleCount += 1;
        return;
      }
      grouped.set(key, {
        key: `control-failure-${index}`,
        at: item.at || "",
        user: item.user || "",
        steps: new Set([step]),
        statusCode,
        errorType,
        errorMsg,
        request: item.request || "",
        response: item.response || "",
        sampleCount: 1
      });
    });
    return [...grouped.values()]
      .map((item) => ({ ...item, step: [...item.steps].sort().join("、") }))
      .sort((a, b) => b.sampleCount - a.sampleCount || a.errorType.localeCompare(b.errorType));
  }, [summaryRaw]);
  const controlFailureTotal = useMemo(() => (
    failureDetails.reduce((total, item) => total + Number(item.count || 0), 0)
  ), [failureDetails]);
  const controlResultSuggestions = useMemo(() => {
    const out: string[] = [];
    const fail = Number(overallRow?.fail || 0);
    const samples = Number(overallRow?.samples || 0);
    const p95 = Number(overallRow?.p95 || 0);
    if (samples > 0 && fail / samples > 0.05) out.push("错误率超过 5%，建议先查看错误排行榜和失败接口，不要直接扩大并发。");
    if (fail > 0) out.push("当前存在失败请求，P95/P99 已隐藏；请优先按错误排行榜定位失败根因，再看平均响应时间。");
    if (fail <= 0 && p95 > 3000) out.push("P95 超过 3s，建议用阶梯加压复跑，定位从哪个并发台阶开始劣化。");
    if (failureDetails.some((item) => item.errorMsg.includes("preTicket") || item.errorMsg.includes("token"))) out.push("失败信息包含 preTicket/token，优先检查变量绑定、CSV 第一条数据和登录链路提取器。");
    if (failureDetails.some((item) => item.errorType.includes("http") || item.errorMsg.includes("timeout"))) out.push("存在 HTTP/timeout 类错误，建议同时观察 Agent 资源、控制器负载和网络丢包。");
    if (!out.length && samples > 0) out.push("控制层结果暂未发现明显异常，可继续提高并发或切换为三阶段稳态压测。");
    return out;
  }, [failureDetails, overallRow]);
  const resultColumns = useMemo(() => ([
    {
      title: "Label",
      dataIndex: "label",
      render: (value: string, row: ResultRow) => {
        const active = resultFocusLabel === row.label;
        return <Text strong={active}>{value}</Text>;
      }
    },
    { title: "样本数", dataIndex: "samples", width: 100 },
    { title: "成功", dataIndex: "success", width: 100 },
    { title: "失败", dataIndex: "fail", width: 100 },
    { title: "TPS(RPS)", dataIndex: "tps", width: 120 },
    { title: "平均(ms)", dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", dataIndex: "p99", width: 140, render: (value: number, row: ResultRow) => latencyPercentileText(row, value) },
    {
      title: "关联定位",
      width: 280,
      render: (_: unknown, row: ResultRow) => {
        const resolved = resolveResultLinks(row.label);
        if (row.label === "overall") return <Text type="secondary">总体汇总</Text>;
        return (
          <Space wrap>
            <Button size="small" disabled={!resolved.template} onClick={() => { setResultFocusLabel(row.label); focusTemplateFromResult(row.label); }}>接口模板</Button>
            <Button size="small" disabled={!resolved.scenarioMatches.length} onClick={() => { setResultFocusLabel(row.label); focusScenarioStepFromResult(row.label); }}>场景步骤</Button>
            {!resolved.template && !resolved.scenarioMatches.length ? <Text type="secondary">未匹配</Text> : null}
          </Space>
        );
      }
    }
  ]), [resultFocusLabel, rows, model]);
  const layeredResultColumns = useMemo(() => ([
    {
      title: "层级",
      dataIndex: "level",
      width: 100,
      render: (value: LayeredResultRow["level"]) => {
        const label = value === "overall" ? "总览" : value === "scenario" ? "场景" : "接口";
        const color = value === "overall" ? "blue" : value === "scenario" ? "purple" : "default";
        return <Tag color={color}>{label}</Tag>;
      }
    },
    {
      title: "名称",
      dataIndex: "label",
      render: (value: string, row: LayeredResultRow) => (
        <Text strong={row.level !== "interface"} style={{ paddingLeft: row.level === "interface" ? 20 : 0 }}>{value}</Text>
      )
    },
    { title: "场景", dataIndex: "scenarioName", width: 180, render: (value: string) => value || "-" },
    { title: "样本数", dataIndex: "samples", width: 100 },
    { title: "成功", dataIndex: "success", width: 100 },
    { title: "失败", dataIndex: "fail", width: 100, render: (value: number) => <Text type={value > 0 ? "danger" : undefined}>{value}</Text> },
    { title: "异常率(%)", dataIndex: "errorRate", width: 110 },
    { title: "TPS(RPS)", dataIndex: "tps", width: 120 },
    { title: "平均(ms)", dataIndex: "avgMs", width: 120 },
    { title: "P95(ms)", dataIndex: "p95", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
    { title: "P99(ms)", dataIndex: "p99", width: 140, render: (value: number, row: LayeredResultRow) => latencyPercentileText(row, value) },
  ]), []);
  const resizableLayeredResultColumns = useMemo(() => layeredResultColumns.map((column: any, index: number) => {
    const key = String(column.dataIndex || `column-${index}`);
    const width = controlResultColumnWidths[key] || Number(column.width || 180);
    return {
      ...column,
      width,
      onHeaderCell: () => ({
        width,
        onResize: (_event: unknown, data: { size: { width: number } }) => setControlResultColumnWidths((current) => ({ ...current, [key]: Math.max(80, Math.round(data.size.width)) }))
      })
    };
  }), [controlResultColumnWidths, layeredResultColumns]);

  return {
    overallRow,
    resultScenarioIds,
    resultScenarioEnabled,
    layeredRows,
    controlStageRows,
    controlTrendPoints,
    trendOverview,
    trendDisplayRows,
    tunnelDisplayRows,
    tunnelChartRows,
    tunnelTableRows,
    tunnelClientLogJobs,
    wireGuardClientHealthRows,
    wireGuardClientReadyCount,
    wireGuardClientAgentCounts,
    reportCoverageRows,
    reportPlanSuggestions,
    reportReadyCount,
    reportOverview,
    tunnelOverview,
    tunnelTimingText,
    tunnelResultSuggestions,
    tunnelAnomalyRows,
    executionReadinessRows,
    realBusinessReadinessRows,
    jumpToReadinessTarget,
    renderReadinessAction,
    confirmStartWithReadiness,
    businessOverviewData,
    normalizedBusinessNodes,
    businessTimingText,
    businessCurrentPhase,
    wireGuardBusinessJobs,
    wireGuardBusinessActive,
    wireGuardBusinessPhase,
    wireGuardBusinessOverviewData,
    wireGuardBusinessTimingText,
    businessAgentSummaryRows,
    businessScenarioRows,
    businessInterfaceRows,
    businessFailureDetails,
    businessPhaseRows,
    businessErrorRankingRows,
    businessResultSuggestions,
    businessTrendDisplayRows,
    mixedStageRows,
    mixedLoadStageRows,
    mixedThresholdRows,
    mixedFailureTopRows,
    realBusinessReadyDiagnostics,
    realBusinessScenarioMetricRows,
    mixedFailureEvidenceRows,
    mixedFailureAttributionRows,
    mixedPrimaryBottleneck,
    realBusinessScenarioResultRows,
    realBusinessJourneyDebugRows,
    realBusinessLiveObservation,
    mixedBusinessConclusion,
    mixedBusinessSuggestions,
    realBusinessCapacityModel,
    realBusinessCapacityConclusionRows,
    realBusinessAgentResultRows,
    realBusinessAcceptanceConclusion,
    realBusinessMetricRows,
    variableFlowRows,
    failureDetails,
    controlErrorRanking,
    controlFailureSamples,
    controlFailureTotal,
    controlResultSuggestions,
    resultColumns,
    layeredResultColumns,
    resizableLayeredResultColumns
  };
}
