import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Collapse, Input, InputNumber, message, Select, Segmented, Space, Steps, Table, Tag, Typography } from "antd";
import { CheckCircleOutlined, CloudServerOutlined, CodeOutlined, ExperimentOutlined, FieldTimeOutlined, LinkOutlined, LockOutlined, SearchOutlined, SettingOutlined, StopOutlined, TeamOutlined, ThunderboltOutlined } from "@ant-design/icons";
import type { Agent } from "./managerClient";
import type { TunnelTestConfig } from "./types";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { SPECIFICATION_PROFILES, specificationProfile, getSpecificationProfileLabel, type SpecificationProfileId } from "./specification";
import { evaluateCapacityAcceptance, evaluateTunnelAcceptance, nextTunnelPeakProbe, type CapacityAcceptanceMetric } from "./acceptanceTask";
import { summarizeWireGuardContextContent } from "./appShellDataHelpers";
import ReactECharts from "echarts-for-react";
import { checkIperfServerRbac, checkTargetRbac } from "./rbacCheck";
import { RbacBlockModal } from "./RbacBlockModal";
import { reconstructConnectionTimeline, concurrentConnectionsTrendOption, connectionRateAndQualityOption, newConnectionsRateTrendOption } from "./connectionMonitoring";
import { diagnoseTunnelConnectivity, type TunnelDiagnosticResult } from "./tunnelDiagnostics";
import { TunnelDiagnosticModal } from "./TunnelDiagnosticModal";
import { Field, FieldGrid, MetricGrid, MetricTile, Section, Stack } from "./ui/Layout";

type AcceptanceMode = "guarantee" | "peak";
type AcceptanceMetric = "tunnel" | CapacityAcceptanceMetric;
type CapacityTask = {
  metric: CapacityAcceptanceMetric;
  target: number;
  clientCount: number;
  connectionsPerClient: number;
  durationSec: number;
  stage: "launching_pool" | "waiting_pool" | "observing_online" | "launching_business" | "waiting_business" | "complete" | "failed";
  poolSeen?: boolean;
  businessSeen?: boolean;
  observeStartedAt?: number;
  observeRemainingSec?: number;
  finalReadyCount?: number;
};
type PeakProbeRecord = { targetMbps: number; actualMbps?: number; state: "pass" | "fail" | "inconclusive"; explanation: string };
type PeakProbeState = {
  status: "launching" | "awaiting" | "complete" | "inconclusive";
  currentTargetMbps: number;
  ceilingMbps: number;
  resolutionMbps: number;
  records: PeakProbeRecord[];
  explanation: string;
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

function peakProbeLabel(state: PeakProbeState["status"]): string {
  return ({ launching: "准备下一档", awaiting: "探测中", complete: "已收敛", inconclusive: "无法判断" } as Record<PeakProbeState["status"], string>)[state];
}

function capacityMetricLabel(metric: CapacityAcceptanceMetric): string {
  return ({ online_users: "最大在线用户", concurrent_connections: "最大并发连接数", new_connections: "新建连接数（个/秒）" } as Record<CapacityAcceptanceMetric, string>)[metric];
}

function capacityMetricUnit(metric: CapacityAcceptanceMetric): string {
  return ({ online_users: "用户", concurrent_connections: "连接", new_connections: "连接/秒" } as Record<CapacityAcceptanceMetric, string>)[metric];
}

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
    startTunnelTest,
	stopTunnelTest,
	wireGuardClientsPhase,
	wireGuardClientsRunning,
	wireGuardClientReadyCount,
	wireGuardClientHealthRows,
	wireGuardClientsJobsRef,
	startWireGuardClients,
	stopWireGuardClients,
	generateWireGuardContexts,
	startWireGuardObserve,
	stopWireGuardObserve,
	setWireGuardContextTarget,
	setCsvContent,
	getEffectiveCsvInput,
	businessPhase,
	businessRunning,
	businessSummaryRaw,
	startWireGuardClientsBusiness,
	stopBusinessTest,
	acceptanceSubMetric,
	setAcceptanceSubMetric,
  } = useAppShellJmxV5Context();
  const [diagnosticModalOpen, setDiagnosticModalOpen] = useState(false);
  const [diagnosticResult, setDiagnosticResult] = useState<TunnelDiagnosticResult | null>(null);
  const [probingServer, setProbingServer] = useState(false);
  const [startingServer, setStartingServer] = useState(false);
  const [serverRunningInfo, setServerRunningInfo] = useState<{ agentLabel: string; port: number; startedAt: string } | null>(null);
  const [pipelineRunning, setPipelineRunning] = useState(false);
  const [pipelineStage, setPipelineStage] = useState<string>("");
  const [keepaliveTick, setKeepaliveTick] = useState<{ active: boolean; lastRefreshAt: string }>({ active: false, lastRefreshAt: "" });
  const keepaliveTimerRef = useRef<number | null>(null);
  const [profileId, setProfileId] = useState<SpecificationProfileId>(model.specification.profileId);
  const [protocol, setProtocol] = useState<"udp" | "tcp">(model.tunnel.protocol || "udp");
  const [durationSec, setDurationSec] = useState(Math.max(10, Number(model.tunnel.durationSec || 60)));
  const [parallel, setParallel] = useState(Math.max(1, Number(model.tunnel.parallel || 4)));
  const [acceptanceMode, setAcceptanceMode] = useState<AcceptanceMode>("guarantee");
  const acceptanceMetric: AcceptanceMetric = acceptanceSubMetric || "tunnel";
  const setAcceptanceMetric = useCallback((metric: AcceptanceMetric) => {
    setAcceptanceSubMetric(metric as any);
    setCapacityTask(null);
    setPeakProbe(null);
  }, [setAcceptanceSubMetric]);
  const profile = specificationProfile(profileId);
  const [targetMbps, setTargetMbps] = useState(() => Math.max(1, Number(model.specification.tunnelTargetMbps || profile.encryptedTrafficMinMbps)));
	const [onlineUsersTarget, setOnlineUsersTarget] = useState(() => Math.max(1, Number(model.specification.onlineUsersTarget || profile.maxOnlineUsers)));
	const [concurrentConnectionsTarget, setConcurrentConnectionsTarget] = useState(() => Math.max(1, Number(model.specification.concurrentConnectionsTarget || profile.maxConcurrentConnections)));
	const [newConnectionsPerSecTarget, setNewConnectionsPerSecTarget] = useState(() => Math.max(1, Number(model.specification.newConnectionsPerSecTarget || profile.newConnectionsPerSec)));
	const [capacityClientCount, setCapacityClientCount] = useState(() => Math.max(1, Number(model.specification.onlineUsersTarget || profile.maxOnlineUsers)));
	const [capacityDurationSec, setCapacityDurationSec] = useState(60);
	const [capacityTask, setCapacityTask] = useState<CapacityTask | null>(null);
  const [peakCeilingMbps, setPeakCeilingMbps] = useState(() => Math.max(profile.encryptedTrafficPressureMbps || 0, targetMbps * 2));
  const [peakResolutionMbps, setPeakResolutionMbps] = useState(50);
  const [peakProbe, setPeakProbe] = useState<PeakProbeState | null>(null);
  const remote = Boolean(model.run.remoteEnabled);
  const configuredClientIds = [...new Set((model.tunnel.clientAgentIds?.length
    ? model.tunnel.clientAgentIds
    : model.run.selectedAgentIds?.length
      ? model.run.selectedAgentIds
      : model.wireguardClientSim.selectedAgentIds || []).filter(Boolean))];
  const clientIds = configuredClientIds;
  const onlineClients = pressureTestAgents.filter((agent) => clientIds.includes(agent.id) && agent.status === "online");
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
	const capacityTaskMetric = capacityTask?.metric || selectedCapacityMetric;
	const capacityResult = useMemo(() => capacityTask && capacityTaskMetric ? evaluateCapacityAcceptance({
		metric: capacityTaskMetric,
		target: capacityTask.target,
		phase: capacityTaskMetric === "online_users" ? wireGuardClientsPhase : businessPhase,
		readyClients: wireGuardClientReadyCount,
		healthRows: wireGuardClientHealthRows.length,
		capacity: businessSummaryRaw?.capacity
	}) : null, [businessPhase, businessSummaryRaw, capacityInputTarget, capacityTask, capacityTaskMetric, wireGuardClientHealthRows.length, wireGuardClientReadyCount, wireGuardClientsPhase]);
	const capacityTaskBusy = Boolean(capacityTask && !["complete", "failed"].includes(capacityTask.stage));
	const resetCapacityTask = () => setCapacityTask(null);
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

  const [backendActiveConns, setBackendActiveConns] = useState<number | undefined>(undefined);
  const [backendTotalAccepted, setBackendTotalAccepted] = useState<number | undefined>(undefined);

  // Poll backend mock server active connections during concurrent or new connections run
  useEffect(() => {
    if (!capacityTaskBusy || (acceptanceMetric !== "concurrent_connections" && acceptanceMetric !== "new_connections")) return;
    const serverTarget = availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId);
    if (!serverTarget?.base_url || !proxyAgent) return;

    const timer = window.setInterval(() => {
      proxyAgent(serverTarget.base_url, "/api/mock/status", "GET")
        .then((res: any) => {
          if (res && res.running) {
            setBackendActiveConns(Number(res.active_connections ?? 0));
            setBackendTotalAccepted(Number(res.total_accepted ?? 0));
          }
        })
        .catch(() => {});
    }, 2000);

    return () => window.clearInterval(timer);
  }, [availableServerAgents, capacityTaskBusy, acceptanceMetric, model.tunnel.serverAgentId, proxyAgent]);

  const connectionPoints = useMemo(() => {
    if (acceptanceMetric !== "concurrent_connections" && acceptanceMetric !== "new_connections") return [];
    const basePoints = reconstructConnectionTimeline(
      businessSummaryRaw?.capacity,
      capacityTask?.target || capacityInputTarget,
      wireGuardClientReadyCount
    );
    if (backendActiveConns !== undefined && basePoints.length > 0) {
      return basePoints.map((p) => ({
        ...p,
        backendConnections: p.clientConnections > 0 ? backendActiveConns : 0
      }));
    }
    return basePoints;
  }, [acceptanceMetric, backendActiveConns, businessSummaryRaw?.capacity, capacityInputTarget, capacityTask?.target, wireGuardClientReadyCount]);
	const capacityReadiness = selectedCapacityMetric ? [
		{ label: "客户端执行端", ok: remote && Boolean(model.wireguardClientSim.selectedAgentIds?.length), detail: remote ? model.wireguardClientSim.selectedAgentIds?.length ? "已选择远程 WireGuard 客户端 Agent" : "请选择至少一个远程 WireGuard 客户端 Agent" : "容量验收必须使用远程 Linux Agent" },
		{ label: "用户上下文", ok: Boolean(model.business.contextContent?.trim()), detail: model.business.contextContent?.trim() ? "已缓存 user_contexts.jsonl，将按任务数量切分" : "请先执行控制层登录/策略链路生成用户上下文" },
		...(selectedCapacityMetric === "online_users" ? [] : [{ label: "隧道内业务目标", ok: Boolean(model.business.scenarios.length && selectedBusinessScenarioIds.length), detail: model.business.scenarios.length && selectedBusinessScenarioIds.length ? "已选择业务场景，连接将通过隧道访问该目标" : "请选择一个已配置的业务场景" }]),
		...(selectedCapacityMetric !== "online_users" && contextStats?.allowedIps?.length ? (() => {
			const sc = model.business.scenarios.find((s) => s.id === selectedBusinessScenarioIds[0]);
			const step = sc?.steps?.[0];
			const iface = model.business.interfaces.find((i) => i.id === step?.interface_id);
			const targetUrl = iface?.url || "";
			if (!targetUrl) return [];
			const rbac = checkTargetRbac({
				target: targetUrl,
				allowedIps: contextStats.allowedIps,
				username: effectiveUsername,
				targetName: iface?.name ? `业务接口【${iface.name}】` : "目标业务服务"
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

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "launching_pool") return;
		setCapacityTask((previous) => previous ? { ...previous, stage: "waiting_pool" } : previous);
		void startWireGuardClients({
			forceEnable: true,
			clientCount: capacityTask.clientCount,
			tokenRefreshSec: 20
		}).then((started) => {
			if (!started) setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
		});
	}, [capacityTask, startWireGuardClients]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "waiting_pool") return;
		if (wireGuardClientsRunning || ["starting", "running", "stopping"].includes(wireGuardClientsPhase)) {
			if (!capacityTask.poolSeen) setCapacityTask((previous) => previous ? { ...previous, poolSeen: true } : previous);
			return;
		}
		if (!capacityTask.poolSeen) return;
		if (wireGuardClientsPhase !== "done" || wireGuardClientReadyCount < capacityTask.clientCount) {
			setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
			return;
		}
		if (capacityTask.metric === "online_users") {
			// 自动拉起 Observe（保活与 20s refreshToken 调度）并进入稳态保持期
			const holdSec = capacityTask.durationSec || 60;
			if (startWireGuardObserve) {
				void startWireGuardObserve().catch(() => {});
			}
			setCapacityTask((previous) => previous ? {
				...previous,
				stage: "observing_online",
				observeStartedAt: Date.now(),
				observeRemainingSec: holdSec
			} : previous);
		} else {
			setCapacityTask((previous) => previous ? { ...previous, stage: "launching_business" } : previous);
		}
	}, [capacityTask, startWireGuardObserve, wireGuardClientReadyCount, wireGuardClientsPhase, wireGuardClientsRunning]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "observing_online" || !capacityTask.observeStartedAt) return;
		const totalHoldSec = capacityTask.durationSec || 60;
		const timer = window.setInterval(() => {
			const elapsed = Math.floor((Date.now() - capacityTask.observeStartedAt!) / 1000);
			const remaining = Math.max(0, totalHoldSec - elapsed);
			if (remaining <= 0) {
				window.clearInterval(timer);
				const minRequired = Math.floor(capacityTask.target * 0.95);
				const isPassed = wireGuardClientReadyCount >= minRequired;
				setCapacityTask((prev) => prev ? {
					...prev,
					stage: isPassed ? "complete" : "failed",
					observeRemainingSec: 0,
					finalReadyCount: wireGuardClientReadyCount
				} : prev);
				if (isPassed) {
					message.success(`最大在线用户数验收达标！在 ${totalHoldSec} 秒稳态保持期内，保持 ${wireGuardClientReadyCount}/${capacityTask.target} 个客户端在线且 Token 续存正常。`);
				} else {
					message.error(`最大在线用户数未达标：稳态期结束时仅有 ${wireGuardClientReadyCount}/${capacityTask.target} 个客户端在线（要求 >= 95%）。`);
				}
			} else {
				setCapacityTask((prev) => prev ? { ...prev, observeRemainingSec: remaining } : prev);
			}
		}, 1000);
		return () => window.clearInterval(timer);
	}, [capacityTask, wireGuardClientReadyCount]);

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "launching_business") return;
		setCapacityTask((previous) => previous ? { ...previous, stage: "waiting_business" } : previous);
		void startWireGuardClientsBusiness({
			completionBehavior: "stay",
			capacity: {
				metric: capacityTask.metric === "concurrent_connections" ? "concurrent_connections" : "new_connections",
				clientCount: capacityTask.clientCount,
				connectionsPerClient: capacityTask.connectionsPerClient,
				targetRps: capacityTask.metric === "new_connections" ? capacityTask.target : undefined,
				durationSec: capacityTask.durationSec
			}
		}).then((started) => {
			if (!started) setCapacityTask((previous) => previous ? { ...previous, stage: "failed" } : previous);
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
    serverPort: 5201,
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

  const serverPort = model.tunnel.port || 5201;

  const previewCommand = useMemo(() => {
    const s = (model.tunnel.server || "").trim() || "10.255.255.10";
    const p = model.tunnel.port || 5201;
    const d = durationSec;
    const par = parallel;
    const proto = protocol;
    const bw = proto === "udp" ? `${perAgentTargetMbps}M` : "";
    const extra = (model.tunnel.customArgs || "").trim();
    const activeNs = wireGuardClientHealthRows[0]?.namespace || `${model.wireguardClientSim.namespacePrefix || "sdp-client"}-001`;
    const base = `iperf3 -c ${s} -p ${p} -t ${d}${proto === "udp" ? ` -u -b ${bw}` : ""}${par > 1 ? ` -P ${par}` : ""}${model.tunnel.reverse ? " -R" : ""}${extra ? ` ${extra}` : ""}`;
    return remote ? `ip netns exec ${activeNs} ${base}` : base;
  }, [model.tunnel.server, model.tunnel.port, durationSec, parallel, protocol, perAgentTargetMbps, model.tunnel.customArgs, model.tunnel.reverse, remote, wireGuardClientHealthRows, model.wireguardClientSim.namespacePrefix]);

  const checkRbacPrerequisite = useCallback((): boolean => {
    const effectiveServer = (model.tunnel.autoServerEnabled
      ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
      : model.tunnel.server).trim();
    const effectivePort = model.tunnel.port || 5201;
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

  const probeServerConnectivity = useCallback(async (): Promise<TunnelDiagnosticResult> => {
    const effectiveServer = (model.tunnel.autoServerEnabled
      ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
      : model.tunnel.server).trim();
    const effectivePort = model.tunnel.port || 5201;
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
      const activeNs = wireGuardClientHealthRows.find((r) => r.ready)?.namespace || wireGuardClientHealthRows[0]?.namespace || `${model.wireguardClientSim.namespacePrefix || "sdp-client"}-001`;
      const probePayload = {
        server: effectiveServer,
        port: effectivePort,
        protocol: "tcp",
        duration_sec: 1,
        parallel: 1,
        bandwidth: "1M",
        reverse: false,
        namespace: remote ? activeNs : undefined
      };
      const startRes = await proxyAgent(targetAgent.base_url, "/api/tunnel/iperf3/start", "POST", probePayload, 5000) as { job_id?: string; error?: string };
      if (!startRes?.job_id) {
        probeError = startRes?.error || "执行端未返回探测任务ID";
      } else {
        const jobId = startRes.job_id;
        for (let i = 0; i < 6; i++) {
          await new Promise((resolve) => setTimeout(resolve, 350));
          try {
            const statusRes = await proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${jobId}/status`, "GET", undefined, 3000) as { status?: string; error?: string };
            if (statusRes?.status === "failed") {
              probeError = statusRes.error || "连接探测失败";
              break;
            }
            if (statusRes?.status === "done" || (statusRes?.status === "running" && i >= 3)) {
              if (statusRes?.status === "running") {
                void proxyAgent(targetAgent.base_url, `/api/tunnel/iperf3/${jobId}/stop`, "POST").catch(() => {});
              }
              probeError = "";
              break;
            }
          } catch {
            // 继续轮询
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
  }, [availableServerAgents, contextStats?.allowedIps, effectiveUsername, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId, model.wireguardClientSim.namespacePrefix, onlineClients, pressureTestAgents, proxyAgent, remote, wireGuardClientHealthRows]);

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

  const handleStartIperfServer = useCallback(async () => {
    setStartingServer(true);
    try {
      const port = model.tunnel.port || 5201;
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
      const label = agentName(targetAgent);
      try {
        const res = await proxyAgent(targetAgent.base_url, "/api/tunnel/iperf3/server/start", "POST", { port }) as { job_id?: string; status?: string; error?: string };
        if (res?.job_id) {
          setServerRunningInfo({ agentLabel: label, port, startedAt: new Date().toLocaleTimeString() });
          message.success(`iperf server 服务已在节点【${label}】成功启动 (端口 ${port})，正在监听！`);
        } else {
          throw new Error(res?.error || "执行端未返回任务ID");
        }
      } catch (reqErr: any) {
        const msg = reqErr?.message || String(reqErr);
        if (msg.includes("409") || msg.includes("already leased") || msg.includes("already running")) {
          setServerRunningInfo({ agentLabel: label, port, startedAt: "已处于运行监听状态" });
          message.success(`iperf server 服务已在节点【${label}】处于运行监听状态 (端口 ${port})`);
        } else {
          throw reqErr;
        }
      }

      if (diagnosticModalOpen) {
        void probeServerConnectivity().then((diag) => setDiagnosticResult(diag));
      }
    } catch (err: any) {
      message.error(`启动 iperf server 失败: ${err?.message || String(err)}`);
    } finally {
      setStartingServer(false);
    }
  }, [availableServerAgents, diagnosticModalOpen, matchServerAgent, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId, probeServerConnectivity, proxyAgent]);

  const readiness = [
    { label: "执行端", ok: !remote || onlineClients.length > 0, detail: remote ? `${onlineClients.length} 个在线客户端 Agent` : "使用本机托管 Agent" },
    {
      label: "Server",
      ok: Boolean(model.tunnel.autoServerEnabled ? model.tunnel.serverAgentId : customServer),
      detail: model.tunnel.autoServerEnabled
        ? (model.tunnel.serverAgentId ? `使用已有 Agent 自动启动 Server (端口 ${serverPort})` : "请在测试路径中选择 Server Agent")
        : (customServer ? `${customServer}:${serverPort}` : "请填写隧道内可达的 iperf3 Server 地址")
    },
    {
      label: "测量口径",
      ok: true,
      detail: acceptanceMode === "peak"
        ? `${protocol.toUpperCase()} 接收侧峰值探测，当前档 ${activeTargetMbps} Mbps，稳定采样 ${durationSec}s${executionAgentCount > 1 ? `，${executionAgentCount} 个执行端各发约 ${perAgentTargetMbps} Mbps` : ""}`
        : `${protocol.toUpperCase()} 接收侧保证线 ${targetMbps} Mbps，稳定采样 ${durationSec}s${executionAgentCount > 1 ? `，${executionAgentCount} 个执行端各发约 ${perAgentTargetMbps} Mbps` : ""}`
    }
  ];
  const peakProbeActive = acceptanceMode === "peak" && (peakProbe?.status === "launching" || peakProbe?.status === "awaiting");
  const canStart = !tunnelRunning && !pipelineRunning && !peakProbeActive && readiness.every((item) => item.ok);

  const patchTunnel = (next: Partial<TunnelTestConfig>) => {
    const tunnel = { ...model.tunnel, ...next };
    patchModel({
      ...model,
      specification: { ...model.specification, profileId, tunnelTargetMbps: targetMbps },
      tunnel
    });
  };

  const buildTunnelConfig = useCallback((totalTargetMbps: number, namespaceOverride?: string): TunnelTestConfig => {
    const isAuto = Boolean(model.tunnel.autoServerEnabled);
    const activeNamespace = namespaceOverride
      || wireGuardClientHealthRows.find((r) => r.ready)?.namespace
      || wireGuardClientHealthRows[0]?.namespace
      || (remote ? `${model.wireguardClientSim.namespacePrefix || "sdp-client"}-001` : undefined);
    return {
      ...model.tunnel,
      enabled: true,
      autoServerEnabled: isAuto,
      serverAgentId: isAuto ? model.tunnel.serverAgentId : "",
      server: isAuto ? model.tunnel.server : customServer,
      port: model.tunnel.port || 5201,
      protocol,
      durationSec,
      parallel,
      bandwidth: protocol === "udp" ? `${Math.ceil(totalTargetMbps / Math.max(1, executionAgentCount))}M` : model.tunnel.bandwidth,
      clientAgentIds: clientIds,
      customArgs: model.tunnel.customArgs?.trim() || undefined,
      namespace: activeNamespace
    };
  }, [clientIds, customServer, durationSec, executionAgentCount, model.tunnel, model.wireguardClientSim.namespacePrefix, parallel, protocol, remote, wireGuardClientHealthRows]);

  const prepareTunnelEnvironment = useCallback(async (): Promise<{ ok: boolean; namespace?: string; error?: string }> => {
    setPipelineRunning(true);
    try {
      const isCustom = !model.tunnel.autoServerEnabled;
      const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();
      const effectivePort = model.tunnel.port || 5201;

      // 阶段一：给 Agent 下发指令启动 iperf server 服务（容错 409 already leased / already running）
      setPipelineStage("阶段 1/4: 检查并启动 iperf server 服务...");
      if (model.tunnel.autoServerEnabled || !serverRunningInfo) {
        let serverTarget = model.tunnel.autoServerEnabled
          ? availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId && a.status === "online")
          : undefined;
        if (!serverTarget && effectiveServer) {
          serverTarget = matchServerAgent(effectiveServer);
        }
        if (serverTarget && serverTarget.base_url) {
          try {
            const sRes = await proxyAgent(serverTarget.base_url, "/api/tunnel/iperf3/server/start", "POST", { port: effectivePort }) as { job_id?: string; status?: string };
            if (sRes?.job_id) {
              setServerRunningInfo({ agentLabel: agentName(serverTarget), port: effectivePort, startedAt: new Date().toLocaleTimeString() });
            }
          } catch (sErr: any) {
            const sMsg = sErr?.message || String(sErr);
            if (sMsg.includes("409") || sMsg.includes("already leased") || sMsg.includes("already running")) {
              setServerRunningInfo({ agentLabel: agentName(serverTarget), port: effectivePort, startedAt: "已处于运行监听状态" });
            }
          }
        }
      }

      // 阶段二：重新请求控制层接口登录并拉取最新 AllowedIPs 报文
      setPipelineStage("阶段 2/4: 重新请求控制层接口登录并拉取最新 AllowedIPs 策略...");
      if (effectiveUsername) {
        const effectiveCsv = getEffectiveCsvInput ? getEffectiveCsvInput() : { content: "" };
        if (!effectiveCsv.content.trim() || !effectiveCsv.content.includes(effectiveUsername)) {
          if (setCsvContent) {
            setCsvContent(`username,password\n${effectiveUsername},${effectivePassword || "123456"}\n`);
          }
        }
      }
      if (setWireGuardContextTarget) {
        setWireGuardContextTarget(1);
      }

      let latestAllowedIps: string[] = contextStats?.allowedIps || [];
      if (generateWireGuardContexts) {
        try {
          const genRes = await generateWireGuardContexts();
          if (genRes?.ok && genRes?.contextContent) {
            const newStats = summarizeWireGuardContextContent(genRes.contextContent);
            latestAllowedIps = newStats.allowedIps;
          } else if (!latestAllowedIps.length && genRes?.error) {
            message.warning(`请求控制层刷新上下文提示: ${genRes.error}，将尝试使用已有配置`);
          }
        } catch (genErr: any) {
          if (!latestAllowedIps.length) {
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
      let activeNamespace: string | undefined = undefined;
      if (remote) {
        setPipelineStage("阶段 4/4: 创建 WireGuard 客户端建立虚拟隧道并启动 20s Token 续存...");
        const selectedAgentId = clientIds[0] || onlineClients[0]?.id;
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

        const clientStarted = await startWireGuardClients({
          forceEnable: true,
          clientCount: 1,
          selectedAgentIds: selectedAgentId ? [selectedAgentId] : undefined,
          tokenRefreshSec: 20
        });
        if (!clientStarted && !wireGuardClientsRunning && !wireGuardClientReadyCount) {
          return { ok: false, error: "启动 WireGuard 虚拟隧道创建失败，请检查客户端 Agent 状态" };
        }

        // 轮询等待客户端隧道建立就绪 (最高等待 25s)
        const maxWaitMs = 25000;
        const startWait = Date.now();
        let tunnelReady = false;
        while (Date.now() - startWait < maxWaitMs) {
          await new Promise((r) => setTimeout(r, 600));
          const currentJobs = wireGuardClientsJobsRef?.current || [];
          if (currentJobs.some((j) => j.status === "failed")) {
            return { ok: false, error: "WireGuard 虚拟隧道创建失败，请查看客户端专项日志" };
          }
          if (currentJobs.length > 0 && currentJobs.every((j) => j.status === "done")) {
            tunnelReady = true;
            break;
          }
          if (wireGuardClientReadyCount >= 1 || wireGuardClientHealthRows.some((r) => r.ready)) {
            tunnelReady = true;
            break;
          }
        }

        activeNamespace = wireGuardClientHealthRows.find((r) => r.ready)?.namespace || wireGuardClientHealthRows[0]?.namespace || `${model.wireguardClientSim.namespacePrefix || "sdp-client"}-001`;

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
    }
  }, [availableServerAgents, clientIds, contextStats?.allowedIps, effectivePassword, effectiveUsername, generateWireGuardContexts, getEffectiveCsvInput, matchServerAgent, model, onlineClients, patchModel, pressureTestAgents, proxyAgent, remote, serverRunningInfo, setCsvContent, setWireGuardContextTarget, startWireGuardClients, startWireGuardObserve, wireGuardClientHealthRows, wireGuardClientReadyCount, wireGuardClientsPhase, wireGuardClientsRunning]);

  const startAcceptance = async () => {
    if (!checkRbacPrerequisite()) return;

    const prep = await prepareTunnelEnvironment();
    if (!prep.ok) {
      if (prep.error) message.error(prep.error);
      return;
    }

    const isCustom = !model.tunnel.autoServerEnabled;
    const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();

    // 自定义 Server 模式下预检
    if (isCustom && effectiveServer && !serverRunningInfo) {
      setProbingServer(true);
      try {
        const preflight = await probeServerConnectivity();
        if (preflight.category === "server_not_listening" || preflight.category === "rbac_unauthorized") {
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          return;
        }
      } catch {
        // 忽略探测异常
      } finally {
        setProbingServer(false);
      }
    }

    const nextTunnel = buildTunnelConfig(targetMbps, prep.namespace);
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: targetMbps }, tunnel: nextTunnel });
    await startTunnelTest(nextTunnel, { completionBehavior: "stay" });
  };

  const launchPeakStep = useCallback(async (nextTargetMbps: number, namespaceOverride?: string) => {
    const nextTunnel = buildTunnelConfig(nextTargetMbps, namespaceOverride);
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: targetMbps }, tunnel: nextTunnel });
    const started = await startTunnelTest(nextTunnel, { completionBehavior: "stay" });
    setPeakProbe((previous) => {
      if (!previous || previous.currentTargetMbps !== nextTargetMbps || previous.status !== "launching") return previous;
      return started
        ? { ...previous, status: "awaiting", explanation: `正在以 ${nextTargetMbps} Mbps 目标吞吐稳定采样。` }
        : { ...previous, status: "inconclusive", explanation: `无法启动 ${nextTargetMbps} Mbps 探测档。` };
    });
  }, [buildTunnelConfig, model, patchModel, profileId, startTunnelTest, targetMbps]);

  const startPeakProbe = async () => {
    if (!checkRbacPrerequisite()) return;

    const prep = await prepareTunnelEnvironment();
    if (!prep.ok) {
      if (prep.error) message.error(prep.error);
      return;
    }

    const isCustom = !model.tunnel.autoServerEnabled;
    const effectiveServer = (isCustom ? model.tunnel.server : (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)).trim();

    if (isCustom && effectiveServer && !serverRunningInfo) {
      setProbingServer(true);
      try {
        const preflight = await probeServerConnectivity();
        if (preflight.category === "server_not_listening" || preflight.category === "rbac_unauthorized") {
          setDiagnosticResult(preflight);
          setDiagnosticModalOpen(true);
          return;
        }
      } catch {
        // 忽略探测异常
      } finally {
        setProbingServer(false);
      }
    }

    const initial: PeakProbeState = {
      status: "launching",
      currentTargetMbps: targetMbps,
      ceilingMbps: Math.max(targetMbps, peakCeilingMbps),
      resolutionMbps: peakResolutionMbps,
      records: [],
      explanation: `从设定的起始目标 ${targetMbps} Mbps 开始探测。`
    };
    setPeakProbe(initial);
    await launchPeakStep(initial.currentTargetMbps, prep.namespace);
  };

	const startCapacityAcceptance = () => {
		if (!selectedCapacityMetric || !capacityReadiness.every((item) => item.ok)) return;

		// 若为并发连接或新建连接，且存在已下发的 AllowedIPs，执行前置 RBAC 授权核验与拦截
		if (selectedCapacityMetric !== "online_users") {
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

		const target = Math.max(1, Number(capacityInputTarget) || 1);
		const selectedCapacityScenarioIds = selectedCapacityMetric === "online_users" ? [] : selectedBusinessScenarioIds.slice(0, 1);
		const clientCount = selectedCapacityMetric === "online_users"
			? target
			: Math.max(1, Number(capacityClientCount) || 1);
		const connectionsPerClient = Math.max(1, Math.ceil(target / clientCount));
		const connectionMode = model.wireguardClientSim.clientBusiness?.connectionMode || (selectedCapacityMetric === "concurrent_connections" ? "hold_open" : "request");
		const nextSpecification = {
			...model.specification,
			enabled: true,
			profileId,
			tunnelTargetMbps: targetMbps,
			onlineUsersTarget,
			concurrentConnectionsTarget,
			newConnectionsPerSecTarget
		};
		patchModel({
			...model,
			specification: nextSpecification,
			wireguardClientSim: {
				...model.wireguardClientSim,
				clientBusiness: selectedCapacityMetric === "online_users" ? model.wireguardClientSim.clientBusiness : {
					...(model.wireguardClientSim.clientBusiness || model.business),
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
		setCapacityTask({
			metric: selectedCapacityMetric,
			target,
			clientCount,
			connectionsPerClient,
			durationSec: Math.max(5, capacityDurationSec),
			stage: "launching_pool"
		});
	};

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
      void launchPeakStep(decision.nextTargetMbps);
      return;
    }
    setPeakProbe({ ...peakProbe, status: decision.state === "complete" ? "complete" : "inconclusive", records, explanation: decision.explanation });
  }, [launchPeakStep, peakProbe, tunnelPhase, tunnelRows, tunnelRunning]);

  const openAgentSetup = () => {
    setView("agents");
  };

  const openTunnelResult = () => {
    setView("result");
    setResultSubView("tunnel");
  };

  return (
    <div className="acceptance-task-page">
      <div className="acceptance-task-heading">
        <div>
          <Space align="center" size={8}>
            <Typography.Title level={3} style={{ margin: 0 }}>
              {acceptanceMetric === "tunnel"
                ? "目标验收 · 最大隧道吞吐量"
                : `目标验收 · ${capacityMetricLabel(acceptanceMetric)}`}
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
        <Segmented
          size="middle"
          value={acceptanceMetric}
          disabled={tunnelRunning || peakProbeActive || capacityTaskBusy}
          options={[
            { label: "最大隧道吞吐量", value: "tunnel", icon: <ThunderboltOutlined /> },
            { label: "最大在线用户数", value: "online_users", icon: <TeamOutlined /> },
            { label: "最大并发连接", value: "concurrent_connections", icon: <LinkOutlined /> },
            { label: "新建连接数/秒", value: "new_connections", icon: <FieldTimeOutlined /> }
          ]}
          onChange={(value) => setAcceptanceMetric(value as AcceptanceMetric)}
        />
      </div>

      <div className="acceptance-dashboard-layout">
        {/* 左侧：目标配置与前置就绪面 */}
        <div className="acceptance-pane-left">
          {/* 1. 验收目标规格 */}
          <Section title="1. 目标指标与规格标准" description="参考规格用于快速填入推荐值；实际验收与结论始终以本次填写的目标值为准。">
            <FieldGrid columns={2} minColumnWidth={200}>
              <Field label="参考规格">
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
                    setCapacityClientCount(nextProfile.maxOnlineUsers);
                    resetCapacityTask();
                    setPeakProbe(null);
                    setPeakCeilingMbps(Math.max(nextProfile.encryptedTrafficPressureMbps || 0, nextTargetMbps * 2));
                    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId: next, tunnelTargetMbps: nextTargetMbps, onlineUsersTarget: nextProfile.maxOnlineUsers, concurrentConnectionsTarget: nextProfile.maxConcurrentConnections, newConnectionsPerSecTarget: nextProfile.newConnectionsPerSec } });
                  }}
                />
              </Field>

              {acceptanceMetric === "tunnel" ? (
                <>
                  <Field label={acceptanceMode === "peak" ? "峰值探测起始目标" : "吞吐保证线"} hint="可直接修改；结论依此判定。">
                    <InputNumber min={1} max={100000} addonAfter="Mbps" disabled={tunnelRunning || peakProbeActive} style={{ width: "100%" }} value={targetMbps} onChange={(value) => {
                      const nextTargetMbps = Math.max(1, Number(value) || 1);
                      setTargetMbps(nextTargetMbps); setPeakProbe(null); setPeakCeilingMbps((previous) => Math.max(nextTargetMbps, previous));
                      patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: nextTargetMbps } });
                    }} />
                  </Field>
                  <Field label="验收模式" span={2}>
                    <Segmented block value={acceptanceMode} options={[{ label: "保证线验收", value: "guarantee" }, { label: "峰值探测", value: "peak" }]} disabled={tunnelRunning || peakProbeActive} onChange={(value) => { setAcceptanceMode(value as AcceptanceMode); setPeakProbe(null); }} />
                  </Field>
                </>
              ) : (
                <>
                  <Field label={capacityMetricLabel(acceptanceMetric)} hint="可直接修改；结论依此判定。">
                    <InputNumber min={1} max={1000000} addonAfter={capacityMetricUnit(acceptanceMetric)} disabled={capacityTaskBusy} style={{ width: "100%" }} value={capacityInputTarget} onChange={(value) => {
                      const target = Math.max(1, Number(value) || 1);
                      resetCapacityTask();
                      const specification = { ...model.specification, enabled: true, profileId };
                      if (acceptanceMetric === "online_users") { setOnlineUsersTarget(target); patchModel({ ...model, specification: { ...specification, onlineUsersTarget: target } }); }
                      if (acceptanceMetric === "concurrent_connections") { setConcurrentConnectionsTarget(target); patchModel({ ...model, specification: { ...specification, concurrentConnectionsTarget: target } }); }
                      if (acceptanceMetric === "new_connections") { setNewConnectionsPerSecTarget(target); patchModel({ ...model, specification: { ...specification, newConnectionsPerSecTarget: target } }); }
                    }} />
                  </Field>
                  {acceptanceMetric !== "online_users" ? (
                    <Field label="参与隧道用户数" hint="自动建池并分摊连接压测。">
                      <InputNumber min={1} max={100000} addonAfter="用户" disabled={capacityTaskBusy} style={{ width: "100%" }} value={capacityClientCount} onChange={(value) => { resetCapacityTask(); setCapacityClientCount(Math.max(1, Number(value) || 1)); }} />
                    </Field>
                  ) : null}
                </>
              )}
            </FieldGrid>
          </Section>

          {/* 2. 链路与发压环境 (按当前子指标隔离) */}
          {acceptanceMetric === "tunnel" ? (
            <Section title="2. 测试路径与发压环境" description="流量经 WireGuard 命名空间（sdp-ns）发送，启动后动态核验 AllowedIPs 授权。">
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
                      options={pressureTestAgents.map((agent) => ({ label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : agent.status || "未知"}`, value: agent.id, disabled: agent.status !== "online" }))}
                      onChange={(value) => patchTunnel({ clientAgentIds: value as string[] })}
                    />
                  ) : <Typography.Text type="secondary">本机 Agent 会作为 iperf3 Client 执行。</Typography.Text>}
                </Field>

                {model.tunnel.autoServerEnabled ? (
                  <Field label="Server Agent 节点" required hint="将在该节点自动拉起 iperf3 服务端">
                    <Select
                      style={{ width: "100%" }}
                      placeholder={remote ? "选择在线 Server Agent" : "本地执行端"}
                      value={remote ? (model.tunnel.serverAgentId || undefined) : "local"}
                      disabled={!remote}
                      options={remote ? availableServerAgents.map((agent) => ({ label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : "离线"} (${agent.host || agent.base_url})`, value: agent.id, disabled: agent.status !== "online" })) : [{ label: "本地执行端 (127.0.0.1)", value: "local", disabled: false }]}
                      onChange={(value) => patchTunnel({ serverAgentId: value })}
                    />
                  </Field>
                ) : (
                  <Field label="iperf3 Server IP 地址" required hint="必须在 WireGuard 虚拟隧道内可达">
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
                  hint="默认 5201 端口；可点击右上角「探测连通性」预先校验"
                >
                  <InputNumber
                    style={{ width: "100%" }}
                    min={1}
                    max={65535}
                    placeholder="5201"
                    value={model.tunnel.port || 5201}
                    onChange={(value) => patchTunnel({ port: Number(value) || 5201 })}
                  />
                </Field>
              </FieldGrid>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
                <Space wrap>
                  <Button
                    icon={<ThunderboltOutlined />}
                    loading={startingServer}
                    onClick={handleStartIperfServer}
                  >
                    🚀 下发指令启动 iperf server 服务
                  </Button>
                  {serverRunningInfo ? (
                    <Tag color="success">
                      ✅ iperf3 Server 已在节点【{serverRunningInfo.agentLabel}】运行 (端口 {serverRunningInfo.port})
                    </Tag>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      （阶段一：可直接由平台向 Agent 下发指令在指定端口拉起 iperf server 服务并确认监听）
                    </Typography.Text>
                  )}
                </Space>
              </div>

              {/* 核心打流参数直接外露为直观输入框 */}
              <FieldGrid columns={3} minColumnWidth={160} style={{ marginTop: 12 }}>
                <Field label="传输协议" hint="UDP 验证带宽线；TCP 验证拥塞">
                  <Segmented
                    block
                    value={protocol}
                    options={[{ label: "UDP", value: "udp" }, { label: "TCP", value: "tcp" }]}
                    onChange={(value) => setProtocol(value as "udp" | "tcp")}
                  />
                </Field>
                <Field label="压测采样时长" hint="持续打流时间（秒）">
                  <InputNumber
                    min={10}
                    max={3600}
                    addonAfter="秒"
                    style={{ width: "100%" }}
                    value={durationSec}
                    onChange={(value) => setDurationSec(Math.max(10, Number(value) || 60))}
                  />
                </Field>
                <Field label="并行流数" hint="iperf3 -P 并行流">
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

              {acceptanceMode === "peak" ? (
                <FieldGrid columns={2} minColumnWidth={180} style={{ marginTop: 12 }}>
                  <Field label="峰值探测上限" hint="达到上限停止向上探测">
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
                  <Field label="收敛分辨率" hint="未达标后的精细探测步长">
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
                </FieldGrid>
              ) : null}

              {/* 实时命令预览与附加参数 */}
              <div style={{ marginTop: 12 }}>
                <Typography.Text strong>执行端实时命令预览（随上方配置即时同步）：</Typography.Text>
                <pre style={{ margin: "6px 0", padding: "8px 12px", background: "#f5f5f5", borderRadius: 4, fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                  {previewCommand}
                </pre>
                <Field label="自定义附加命令行参数" hint="可向 iperf3 注入附加参数（如 -l 1400 -w 256k --omit 3 等），留空使用默认">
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
            <Section title="2. 容量测试路径与发压环境" description={acceptanceMetric === "online_users" ? "任务建立独立的 WireGuard namespace 客户端池并进行稳态保持与 20s refreshToken 续存观测。" : "任务先建立 WireGuard 客户端池，再由每个隧道内发起真实连接。"}>
              <FieldGrid columns={acceptanceMetric === "online_users" ? 1 : 2} minColumnWidth={220}>
                {acceptanceMetric !== "online_users" ? (
                  <Field label="业务场景" required hint="连接目标取自该场景第一个已启用接口。">
                    <Select allowClear style={{ width: "100%" }} placeholder="选择业务场景" value={selectedBusinessScenarioIds[0]} options={model.business.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} disabled={capacityTaskBusy} onChange={(value) => { resetCapacityTask(); patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientBusiness: { ...(model.wireguardClientSim.clientBusiness || model.business), selectedScenarioIds: value ? [String(value)] : [] } } }); }} />
                  </Field>
                ) : null}
                {acceptanceMetric === "concurrent_connections" ? (
                  <Field label="连接模型" hint="默认长连接挂起（低频心跳保活），可选持续业务交互">
                    <Segmented
                      block
                      value={model.wireguardClientSim.clientBusiness?.connectionMode || "hold_open"}
                      options={[
                        { label: "长连接挂起 (默认保活)", value: "hold_open" },
                        { label: "持续业务交互 (活跃请求)", value: "request" }
                      ]}
                      disabled={capacityTaskBusy}
                      onChange={(value) => {
                        resetCapacityTask();
                        patchModel({
                          ...model,
                          wireguardClientSim: {
                            ...model.wireguardClientSim,
                            clientBusiness: {
                              ...(model.wireguardClientSim.clientBusiness || model.business),
                              connectionMode: value as "hold_open" | "request"
                            }
                          }
                        });
                      }}
                    />
                  </Field>
                ) : null}
                {acceptanceMetric === "online_users" ? (
                  <Field label="稳态保持观测时长" hint="客户端创建就绪后，维持 20s refreshToken 续存保活的观测时间。">
                    <InputNumber min={10} max={3600} addonAfter="秒" style={{ width: "100%" }} value={capacityDurationSec} disabled={capacityTaskBusy} onChange={(value) => { resetCapacityTask(); setCapacityDurationSec(Math.max(10, Number(value) || 60)); }} />
                  </Field>
                ) : (
                  <Field label="稳定观测时长" hint="并发连接保持时长或新建连接采样时长。">
                    <InputNumber min={5} max={3600} addonAfter="秒" style={{ width: "100%" }} value={capacityDurationSec} disabled={capacityTaskBusy} onChange={(value) => { resetCapacityTask(); setCapacityDurationSec(Math.max(5, Number(value) || 5)); }} />
                  </Field>
                )}
              </FieldGrid>
              {acceptanceMetric === "concurrent_connections" && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginTop: 10 }}
                  message="SDP RBAC 策略授权前置要求与说明引导"
                  description="SDP 网关基于零信任 RBAC 策略放行流量。启动并发连接验收前，请确保在 SDP 管理控制台中已为当前测试账号授权目标业务 IP 及端口（即下发的 AllowedIPs 包含该目标网段/IP）。端口完全由您自定义配置，若未授权流量将被 SDP 网关或隧道直接拦截。"
                />
              )}
              {acceptanceMetric === "online_users" ? (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginTop: 10 }}
                  message="大规模在线保活与请求控制机制"
                  description={`目标创建 ${onlineUsersTarget} 个客户端命名空间，建链后自动开启 20s 周期 refreshToken 调度与健康心跳观测。首轮刷新采用时间平滑打散（平均约 ${Math.max(1, Math.round(onlineUsersTarget / 20))} QPS），稳态观测期内持续监测掉线率。`}
                />
              ) : (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginTop: 10 }}
                  message="自动分摊计算"
                  description={acceptanceMetric === "concurrent_connections"
                    ? `每个隧道用户保持 ${Math.max(1, Math.ceil(concurrentConnectionsTarget / Math.max(1, capacityClientCount)))} 条长连接 (${(model.wireguardClientSim.clientBusiness?.connectionMode || "hold_open") === "hold_open" ? "长连接挂起低频保活模式" : "持续业务交互活跃模式"})`
                    : `每个隧道用户分配 ${Math.max(1, Math.ceil(newConnectionsPerSecTarget / Math.max(1, capacityClientCount)))} 个建连 Worker`}
                />
              )}
            </Section>
          )}

          {/* 3. 前置就绪核验 */}
          <Section title="3. 前置条件就绪核验" description="执行前自动校验链路、节点和发压准备。">
            <div className="acceptance-readiness-list">
              {(acceptanceMetric === "tunnel" ? readiness : capacityReadiness).map((item) => (
                <div key={item.label} className="acceptance-readiness-row">
                  <Tag color={item.ok ? "green" : "red"}>{item.ok ? "就绪" : "待处理"}</Tag>
                  <strong>{item.label}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
            </div>
            {acceptanceMetric === "tunnel" ? (
              <Alert
                type="info"
                showIcon
                style={{ marginTop: 10 }}
                message="RBAC 策略路由动态校验提示"
                description={`测试账号登录并建立虚拟隧道时，控制器将下发 AllowedIPs 策略路由表。若写入路由表阶段检测到控制器未对 iperf3 Server (${model.tunnel.autoServerEnabled ? "自动选择的 Agent" : (model.tunnel.server || "未配置")}:${model.tunnel.port || 5201}) 授权，系统将自动拦截并弹窗引导前往管理平台授权。`}
              />
            ) : null}
            {!(acceptanceMetric === "tunnel" ? readiness : capacityReadiness).every((item) => item.ok) ? (
              <Button type="link" icon={<SettingOutlined />} onClick={openAgentSetup} style={{ padding: 0, marginTop: 8 }}>
                去处理执行节点与环境
              </Button>
            ) : null}
          </Section>
        </div>

        {/* 右侧：执行控制与实时结论面 */}
        <div className="acceptance-pane-right">
          {/* 执行控制台 */}
          <Section title="任务执行控制台" description="一键调度发压任务，全链路状态自动流转。">
            <Steps
              size="small"
              current={acceptanceMetric === "tunnel"
                ? (tunnelRunning ? 2 : taskResult.state === "pass" || taskResult.state === "fail" || taskResult.state === "inconclusive" ? 4 : 0)
                : (capacityTaskBusy
                    ? (capacityTask?.stage === "observing_online" || capacityTask?.stage === "waiting_business" || capacityTask?.stage === "launching_business" ? 2 : 1)
                    : capacityResult?.state === "pass" || capacityResult?.state === "fail" || capacityResult?.state === "inconclusive" || capacityTask?.stage === "complete" || capacityTask?.stage === "failed" ? 3 : 0)}
              items={acceptanceMetric === "tunnel"
                ? [{ title: "检查路径" }, { title: "启动服务" }, { title: "稳定采样" }, { title: "整理证据" }]
                : [{ title: "检查前提" }, { title: "创建客户端池" }, { title: acceptanceMetric === "online_users" ? "稳态在线保持" : "测量连接" }, { title: "整理证据" }]}
            />
            <Space wrap style={{ marginTop: 16 }}>
              {acceptanceMetric === "tunnel" ? (
                <>
                  <Button
                    type="primary"
                    icon={<CheckCircleOutlined />}
                    onClick={acceptanceMode === "peak" ? startPeakProbe : startAcceptance}
                    loading={tunnelPhase === "starting" || peakProbe?.status === "launching" || pipelineRunning}
                    disabled={!canStart}
                  >
                    {pipelineRunning ? (pipelineStage || "准备全链路环境中...") : (acceptanceMode === "peak" ? "开始峰值探测" : "开始隧道吞吐验收")}
                  </Button>
                  <Button
                    danger
                    icon={<StopOutlined />}
                    onClick={async () => {
                      if (keepaliveTimerRef.current) {
                        window.clearInterval(keepaliveTimerRef.current);
                        keepaliveTimerRef.current = null;
                      }
                      setKeepaliveTick({ active: false, lastRefreshAt: "" });
                      await stopTunnelTest();
                    }}
                    disabled={!tunnelRunning && !pipelineRunning}
                  >
                    停止任务
                  </Button>
                  <Button icon={<CloudServerOutlined />} onClick={openTunnelResult} disabled={!tunnelJobs.length && !tunnelDisplayRows.length}>查看原始链路证据</Button>
                </>
              ) : (
                <>
                  <Button type="primary" icon={<CheckCircleOutlined />} onClick={startCapacityAcceptance} loading={capacityTaskBusy} disabled={capacityTaskBusy || !capacityReadiness.every((item) => item.ok)}>
                    开始{capacityMetricLabel(acceptanceMetric)}验收
                  </Button>
                  <Button
                    danger
                    icon={<StopOutlined />}
                    onClick={async () => {
                      if (capacityTask?.stage === "waiting_business") {
                        await stopBusinessTest();
                      } else {
                        if (stopWireGuardObserve) {
                          await stopWireGuardObserve().catch(() => {});
                        }
                        await stopWireGuardClients();
                      }
                      setCapacityTask((prev) => prev ? { ...prev, stage: "failed" } : null);
                    }}
                    disabled={!capacityTaskBusy}
                  >
                    停止任务
                  </Button>
                  <Button icon={<CloudServerOutlined />} onClick={() => { setView("result"); setResultSubView("wireguard"); }} disabled={!businessSummaryRaw && !wireGuardClientHealthRows.length}>查看原始证据</Button>
                </>
              )}
              <Button type="link" onClick={() => setView("run")}>进入专项诊断</Button>
            </Space>
            {acceptanceMetric === "tunnel" && pipelineRunning ? (
              <Alert
                style={{ marginTop: 12 }}
                type="info"
                showIcon
                message="全链路执行准备中（重新登录 -> RBAC核验 -> 隧道建立 -> Token保活）"
                description={pipelineStage}
              />
            ) : null}
            {acceptanceMetric === "tunnel" && keepaliveTick.active ? (
              <div style={{ marginTop: 10 }}>
                <Tag color="cyan">
                  🟢 客户端虚拟隧道在线保活中（每 20s 自动请求 refreshToken 续存 Token，最近保活: {keepaliveTick.lastRefreshAt}）
                </Tag>
              </div>
            ) : null}
            {acceptanceMetric === "online_users" && capacityTask?.stage === "observing_online" ? (
              <Alert
                style={{ marginTop: 12 }}
                type="info"
                showIcon
                message={`稳态在线保持观测中 (剩余 ${capacityTask.observeRemainingSec || 0} 秒)`}
                description={
                  <div>
                    <div>已就绪客户端: {wireGuardClientReadyCount} / {capacityTask.target} (在线率: {Math.min(100, Math.round((wireGuardClientReadyCount / Math.max(1, capacityTask.target)) * 100))}%)</div>
                    <div>保活机制: 20s 周期 refreshToken 调度与健康心跳观测中，首轮已平滑打散</div>
                    <div style={{ marginTop: 8 }}>
                      <Button size="small" type="primary" onClick={() => {
                        setCapacityTask((prev) => prev ? { ...prev, stage: "complete", finalReadyCount: wireGuardClientReadyCount } : prev);
                        message.success("已提前确认在线达标并完成验收！");
                      }}>提前确认达标</Button>
                    </div>
                  </div>
                }
              />
            ) : null}
          </Section>

          {/* 核心指标与结论 */}
          <Section title="核心指标与结论" description="所有结论均基于服务端接收侧汇总或实际连接峰值核验。">
            {acceptanceMetric === "tunnel" ? (
              <>
                <MetricGrid className="acceptance-metric-grid" minTileWidth={110}>
                  <MetricTile label={acceptanceMode === "peak" ? "当前探测档" : "任务目标"} value={activeTargetMbps} suffix="Mbps" />
                  <MetricTile label={taskResult.measurement === "offered" ? "当前发送" : "接收实测"} value={taskResult.actualMbps === undefined ? "-" : taskResult.actualMbps.toFixed(1)} suffix="Mbps" tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : "default"} footnote={taskResult.measurement === "offered" ? "运行中观测" : "以接收汇总判定"} />
                  <MetricTile label={acceptanceMode === "peak" ? "探测状态" : "任务状态"} value={acceptanceMode === "peak" && peakProbe ? peakProbeLabel(peakProbe.status) : stateLabel(taskResult.state)} tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "running" ? "warning" : "default"} />
                  <MetricTile label="执行耗时" value={tunnelTiming?.value || "-"} footnote={tunnelTiming?.footnote} />
                </MetricGrid>
                <Alert
                  showIcon
                  style={{ marginTop: 12 }}
                  type={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "inconclusive" ? "warning" : "info"}
                  message={acceptanceMode === "peak" && peakProbe ? peakProbeLabel(peakProbe.status) : taskResult.state === "not_measured" ? "准备开始" : stateLabel(taskResult.state)}
                  description={acceptanceMode === "peak" && peakProbe ? peakProbe.explanation : taskResult.explanation}
                />
                {(() => {
                  const failedJob = tunnelJobs.find((j) => j.status === "failed" || j.error);
                  if (!failedJob && taskResult.state !== "fail") return null;

                  const rawError = failedJob?.error
                    ? String(failedJob.error)
                    : (taskResult.state === "fail" ? taskResult.explanation : "");
                  if (!rawError && taskResult.state !== "fail") return null;

                  const effectiveServer = (model.tunnel.autoServerEnabled
                    ? (availableServerAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
                    : model.tunnel.server).trim();
                  const effectivePort = model.tunnel.port || 5201;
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
                            <Tag color={diag.category === "server_not_listening" ? "warning" : "error"}>
                              {diag.category === "server_not_listening" ? "服务进程未监听" : diag.category === "rbac_unauthorized" ? "RBAC 未授权" : "异常中断"}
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
              </>
            ) : (
              <>
                <MetricGrid className="acceptance-metric-grid" minTileWidth={110}>
                  <MetricTile label="任务目标" value={capacityTask?.target || capacityInputTarget} suffix={capacityMetricUnit(acceptanceMetric)} />
                  <MetricTile label={acceptanceMetric === "online_users" ? "已就绪用户" : acceptanceMetric === "concurrent_connections" ? "连接峰值" : "同秒建连峰值"} value={capacityResult?.actual === undefined ? "-" : capacityResult.actual.toFixed(acceptanceMetric === "new_connections" ? 1 : 0)} suffix={capacityMetricUnit(acceptanceMetric)} tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default"} />
                  <MetricTile label="任务状态" value={capacityTaskBusy ? (capacityTask?.stage === "waiting_business" || capacityTask?.stage === "launching_business" ? "连接测量中" : capacityTask?.stage === "observing_online" ? `稳态观测中 (${capacityTask.observeRemainingSec || 0}s)` : "创建客户端中") : stateLabel(capacityResult?.state || "not_measured")} tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : capacityTaskBusy ? "warning" : "default"} />
                  <MetricTile label={acceptanceMetric === "online_users" ? "计划用户" : "参与用户"} value={capacityTask?.clientCount || (acceptanceMetric === "online_users" ? onlineUsersTarget : capacityClientCount)} suffix="用户" />
                </MetricGrid>
                <Alert
                  showIcon
                  style={{ marginTop: 12 }}
                  type={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : capacityResult?.state === "inconclusive" || capacityTask?.stage === "failed" ? "warning" : "info"}
                  message={capacityTask?.stage === "failed" ? "任务未形成完整证据" : capacityTask?.stage === "observing_online" ? `正在稳态保持期观测中 (剩余 ${capacityTask.observeRemainingSec || 0} 秒)` : capacityTaskBusy ? "正在执行目标验收" : stateLabel(capacityResult?.state || "not_measured")}
                  description={capacityTask?.stage === "failed" ? "客户端池或连接测量没有完整成功结束，请检查任务日志和执行节点后重新执行。" : capacityTask?.stage === "observing_online" ? `已就绪 ${wireGuardClientReadyCount}/${capacityTask.target} 个客户端。系统正以 20s 周期调度 refreshToken 维持在线并监测心跳，稳态期结束后自动给出最终判定。` : capacityResult?.explanation || "确认前提后即可启动。"}
                />
              </>
            )}
          </Section>

          {/* 并发连接数专项监控与双端对齐图表 */}
          {acceptanceMetric === "concurrent_connections" ? (
            <Section
              title="最大并发连接专项监控与双端对齐分析"
              description="实时监控客户端发起的跨隧道并发连接维持、双端对齐、新建速率 (CPS) 与连接稳定性。"
            >
              <MetricGrid className="acceptance-metric-grid" minTileWidth={100} style={{ marginBottom: 12 }}>
                <MetricTile label="目标并发连接" value={capacityTask?.target || capacityInputTarget} suffix="连接" />
                <MetricTile
                  label="发压端维持峰值"
                  value={Number(businessSummaryRaw?.capacity?.max_business_tcp_tls_connections || 0)}
                  suffix="连接"
                  tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default"}
                />
                {backendActiveConns !== undefined ? (
                  <MetricTile
                    label="后端实时维持"
                    value={backendActiveConns}
                    suffix="连接"
                    tone={backendActiveConns >= (capacityTask?.target || capacityInputTarget) * 0.95 ? "success" : "default"}
                  />
                ) : null}
                <MetricTile
                  label="新建连接峰值"
                  value={Number(businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak || 0).toFixed(0)}
                  suffix="CPS"
                />
                <MetricTile
                  label="参与客户端数"
                  value={wireGuardClientReadyCount}
                  suffix="用户"
                />
              </MetricGrid>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <div style={{ background: "#fff", padding: "12px 16px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
                  <Typography.Text strong style={{ fontSize: 13, marginBottom: 8, display: "block" }}>
                    📈 并发活跃连接维持趋势（发压端 vs 后端双端对齐）
                  </Typography.Text>
                  {connectionPoints.length ? (
                    <ReactECharts
                      style={{ height: 260 }}
                      option={concurrentConnectionsTrendOption(connectionPoints, capacityTask?.target || capacityInputTarget)}
                      notMerge
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无连接维持采样数据，启动并发连接验收后实时展示。" />
                  )}
                </div>

                <div style={{ background: "#fff", padding: "12px 16px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
                  <Typography.Text strong style={{ fontSize: 13, marginBottom: 8, display: "block" }}>
                    📊 新建连接速率 (CPS) 与连接质量
                  </Typography.Text>
                  {connectionPoints.length ? (
                    <ReactECharts
                      style={{ height: 260 }}
                      option={connectionRateAndQualityOption(connectionPoints)}
                      notMerge
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无新建连接采样数据，任务运行后显示。" />
                  )}
                </div>
              </div>
            </Section>
          ) : null}

          {/* 新建连接数/秒专项监控与分析图表 */}
          {acceptanceMetric === "new_connections" ? (
            <Section
              title="新建连接速率 (CPS) 专项监控与质量分析"
              description="实时监控客户端发起的跨隧道瞬时新建连接速率 (CPS)、目标基准线、建连质量与握手时延。"
            >
              <MetricGrid className="acceptance-metric-grid" minTileWidth={100} style={{ marginBottom: 12 }}>
                <MetricTile label="目标新建速率" value={capacityTask?.target || capacityInputTarget} suffix="CPS" />
                <MetricTile
                  label="实测新建峰值"
                  value={Number(businessSummaryRaw?.capacity?.new_business_connections_per_sec_peak || 0).toFixed(0)}
                  suffix="CPS"
                  tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default"}
                />
                {backendTotalAccepted !== undefined ? (
                  <MetricTile
                    label="后端接收总连接"
                    value={backendTotalAccepted}
                    suffix="连接"
                  />
                ) : null}
                <MetricTile
                  label="建连成功率"
                  value={
                    businessSummaryRaw?.total_requests
                      ? `${((businessSummaryRaw.successful_count / businessSummaryRaw.total_requests) * 100).toFixed(1)}%`
                      : "-"
                  }
                  tone={
                    businessSummaryRaw?.total_requests && businessSummaryRaw.successful_count === businessSummaryRaw.total_requests
                      ? "success"
                      : "default"
                  }
                />
                <MetricTile
                  label="平均建连/响应耗时"
                  value={
                    businessSummaryRaw?.business_scenarios
                      ? (Object.values(businessSummaryRaw.business_scenarios)[0] as any)?.avg_ms ?? "-"
                      : "-"
                  }
                  suffix="ms"
                />
              </MetricGrid>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <div style={{ background: "#fff", padding: "12px 16px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
                  <Typography.Text strong style={{ fontSize: 13, marginBottom: 8, display: "block" }}>
                    📈 新建连接速率 (CPS) 实时趋势与目标达标线
                  </Typography.Text>
                  {connectionPoints.length ? (
                    <ReactECharts
                      style={{ height: 260 }}
                      option={newConnectionsRateTrendOption(connectionPoints, capacityTask?.target || capacityInputTarget)}
                      notMerge
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无新建连接速率采样数据，启动新建连接验收后实时展示。" />
                  )}
                </div>

                <div style={{ background: "#fff", padding: "12px 16px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
                  <Typography.Text strong style={{ fontSize: 13, marginBottom: 8, display: "block" }}>
                    📊 新建连接质量与失败统计
                  </Typography.Text>
                  {connectionPoints.length ? (
                    <ReactECharts
                      style={{ height: 260 }}
                      option={connectionRateAndQualityOption(connectionPoints)}
                      notMerge
                    />
                  ) : (
                    <Alert type="info" showIcon message="暂无连接质量采样数据，任务运行后显示。" />
                  )}
                </div>
              </div>
            </Section>
          ) : null}

          {/* 探测记录 / 任务进度与日志 */}
          {acceptanceMetric === "tunnel" && acceptanceMode === "peak" && peakProbe ? (
            <Section title="峰值探测记录" description="结论取最高通过档的接收侧汇总。">
              <MetricGrid className="acceptance-metric-grid" minTileWidth={100}>
                <MetricTile label="最高通过档" value={peakVerifiedTargetMbps || "-"} suffix="Mbps" />
                <MetricTile label="最高接收实测" value={peakMeasuredMbps ? peakMeasuredMbps.toFixed(1) : "-"} suffix="Mbps" />
                <MetricTile label="已完成档数" value={peakProbe.records.length} suffix="档" />
                <MetricTile label="收敛分辨率" value={peakProbe.resolutionMbps} suffix="Mbps" />
              </MetricGrid>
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

          {acceptanceMetric === "tunnel" && tunnelJobs.length ? (
            <Section title="任务执行节点与日志" description="当前任务的执行端节点状态与输出日志。">
              <Table
                size="small"
                pagination={false}
                rowKey="jobId"
                dataSource={tunnelJobs}
                columns={[
                  { title: "执行端", dataIndex: "label" },
                  { title: "状态", dataIndex: "status", render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : "blue"}>{phaseLabel(value)}</Tag> },
                  { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                ]}
              />
              <Collapse ghost style={{ marginTop: 6 }} items={[{ key: "log", label: `控制台实时日志（${tunnelLog.length} 条）`, children: <pre className="acceptance-task-log">{tunnelLog.join("\n") || "暂无日志"}</pre> }]} />
            </Section>
          ) : null}
        </div>
      </div>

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
