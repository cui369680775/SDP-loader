import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Collapse, Input, InputNumber, Select, Segmented, Space, Steps, Table, Tag, Typography } from "antd";
import { CheckCircleOutlined, CloudServerOutlined, CodeOutlined, ExperimentOutlined, LockOutlined, SettingOutlined, StopOutlined } from "@ant-design/icons";
import type { Agent } from "./managerClient";
import type { TunnelTestConfig } from "./types";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { SPECIFICATION_PROFILES, specificationProfile, type SpecificationProfileId } from "./specification";
import { evaluateCapacityAcceptance, evaluateTunnelAcceptance, nextTunnelPeakProbe, type CapacityAcceptanceMetric } from "./acceptanceTask";
import { summarizeWireGuardContextContent } from "./appShellDataHelpers";
import { checkIperfServerRbac } from "./rbacCheck";
import { RbacBlockModal } from "./RbacBlockModal";
import { Field, FieldGrid, MetricGrid, MetricTile, Section, Stack } from "./ui/Layout";

type AcceptanceMode = "guarantee" | "peak";
type AcceptanceMetric = "tunnel" | CapacityAcceptanceMetric;
type CapacityTask = {
  metric: CapacityAcceptanceMetric;
  target: number;
  clientCount: number;
  connectionsPerClient: number;
  durationSec: number;
  stage: "launching_pool" | "waiting_pool" | "launching_business" | "waiting_business" | "complete" | "failed";
  poolSeen?: boolean;
  businessSeen?: boolean;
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
	startWireGuardClients,
	stopWireGuardClients,
	businessPhase,
	businessRunning,
	businessSummaryRaw,
	startWireGuardClientsBusiness,
	stopBusinessTest
  } = useAppShellJmxV5Context();
  const [profileId, setProfileId] = useState<SpecificationProfileId>(model.specification.profileId);
  const [protocol, setProtocol] = useState<"udp" | "tcp">(model.tunnel.protocol || "udp");
  const [durationSec, setDurationSec] = useState(Math.max(10, Number(model.tunnel.durationSec || 60)));
  const [parallel, setParallel] = useState(Math.max(1, Number(model.tunnel.parallel || 4)));
  const [acceptanceMode, setAcceptanceMode] = useState<AcceptanceMode>("guarantee");
	const [acceptanceMetric, setAcceptanceMetric] = useState<AcceptanceMetric>("tunnel");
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
	const capacityReadiness = selectedCapacityMetric ? [
		{ label: "客户端执行端", ok: remote && Boolean(model.wireguardClientSim.selectedAgentIds?.length), detail: remote ? model.wireguardClientSim.selectedAgentIds?.length ? "已选择远程 WireGuard 客户端 Agent" : "请选择至少一个远程 WireGuard 客户端 Agent" : "容量验收必须使用远程 Linux Agent" },
		{ label: "用户上下文", ok: Boolean(model.business.contextContent?.trim()), detail: model.business.contextContent?.trim() ? "已缓存 user_contexts.jsonl，将按任务数量切分" : "请先执行控制层登录/策略链路生成用户上下文" },
		...(selectedCapacityMetric === "online_users" ? [] : [{ label: "隧道内业务目标", ok: Boolean(model.business.scenarios.length && selectedBusinessScenarioIds.length), detail: model.business.scenarios.length && selectedBusinessScenarioIds.length ? "已选择业务场景，连接将通过隧道访问该目标" : "请选择一个已配置的业务场景" }])
	] : [];

	useEffect(() => {
		if (!capacityTask || capacityTask.stage !== "launching_pool") return;
		setCapacityTask((previous) => previous ? { ...previous, stage: "waiting_pool" } : previous);
		void startWireGuardClients().then((started) => {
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
		setCapacityTask((previous) => previous ? { ...previous, stage: previous.metric === "online_users" ? "complete" : "launching_business" } : previous);
	}, [capacityTask, wireGuardClientReadyCount, wireGuardClientsPhase, wireGuardClientsRunning]);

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
    serverPort: number;
    username: string;
    allowedIps: string[];
  }>({
    open: false,
    serverIp: "",
    serverPort: 5201,
    username: "",
    allowedIps: []
  });

  const effectiveUsername = useMemo(() => {
    return (model.tunnel.username?.trim()) || model.environment?.defaultUsername || "测试账号";
  }, [model.tunnel.username, model.environment?.defaultUsername]);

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

  const serverPort = model.tunnel.port || 5201;

  const previewCommand = useMemo(() => {
    const s = (model.tunnel.server || "").trim() || "10.255.255.10";
    const p = model.tunnel.port || 5201;
    const d = durationSec;
    const par = parallel;
    const proto = protocol;
    const bw = proto === "udp" ? `${perAgentTargetMbps}M` : "";
    const extra = (model.tunnel.customArgs || "").trim();
    const base = `iperf3 -c ${s} -p ${p} -t ${d}${proto === "udp" ? ` -u -b ${bw}` : ""}${par > 1 ? ` -P ${par}` : ""}${model.tunnel.reverse ? " -R" : ""}${extra ? ` ${extra}` : ""}`;
    return remote ? `ip netns exec sdp-ns-1 ${base}` : base;
  }, [model.tunnel.server, model.tunnel.port, durationSec, parallel, protocol, perAgentTargetMbps, model.tunnel.customArgs, model.tunnel.reverse, remote]);

  const checkRbacPrerequisite = useCallback((): boolean => {
    const effectiveServer = (model.tunnel.autoServerEnabled
      ? (pressureTestAgents.find((a) => a.id === model.tunnel.serverAgentId)?.host || model.tunnel.server)
      : model.tunnel.server).trim();
    const effectivePort = model.tunnel.port || 5201;
    const allowedIps = contextStats?.allowedIps || [];

    const rbac = checkIperfServerRbac({
      serverIp: effectiveServer,
      serverPort: effectivePort,
      allowedIps,
      username: effectiveUsername
    });

    if (!rbac.ok) {
      setRbacModalState({
        open: true,
        serverIp: effectiveServer,
        serverPort: effectivePort,
        username: effectiveUsername,
        allowedIps: rbac.parsedAllowedIps
      });
      return false;
    }
    return true;
  }, [contextStats, effectiveUsername, model.tunnel.autoServerEnabled, model.tunnel.port, model.tunnel.server, model.tunnel.serverAgentId, pressureTestAgents]);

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
      label: "RBAC 授权",
      ok: Boolean(contextStats && contextStats.allowedIpCount > 0),
      detail: contextStats && contextStats.allowedIpCount > 0
        ? `已加载 ${contextStats.allowedIpCount} 条 AllowedIPs 策略路由（账号：${effectiveUsername}）`
        : "未检测到已缓存的 AllowedIPs 路由策略，请先在客户端专项生成上下文或配置测试账号"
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
  const canStart = !tunnelRunning && !peakProbeActive && readiness.every((item) => item.ok);

  const patchTunnel = (next: Partial<TunnelTestConfig>) => {
    const tunnel = { ...model.tunnel, ...next };
    patchModel({
      ...model,
      specification: { ...model.specification, profileId, tunnelTargetMbps: targetMbps },
      tunnel
    });
  };

  const buildTunnelConfig = useCallback((totalTargetMbps: number): TunnelTestConfig => {
    const isAuto = Boolean(model.tunnel.autoServerEnabled);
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
      namespace: remote ? "sdp-ns-1" : undefined
    };
  }, [clientIds, customServer, durationSec, executionAgentCount, model.tunnel, parallel, protocol, remote]);

  const startAcceptance = async () => {
    if (!checkRbacPrerequisite()) return;
    const nextTunnel = buildTunnelConfig(targetMbps);
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: targetMbps }, tunnel: nextTunnel });
    await startTunnelTest(nextTunnel);
  };

  const launchPeakStep = useCallback(async (nextTargetMbps: number) => {
    const nextTunnel = buildTunnelConfig(nextTargetMbps);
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
    const initial: PeakProbeState = {
      status: "launching",
      currentTargetMbps: targetMbps,
      ceilingMbps: Math.max(targetMbps, peakCeilingMbps),
      resolutionMbps: peakResolutionMbps,
      records: [],
      explanation: `从设定的起始目标 ${targetMbps} Mbps 开始探测。`
    };
    setPeakProbe(initial);
    await launchPeakStep(initial.currentTargetMbps);
  };

	const startCapacityAcceptance = () => {
		if (!selectedCapacityMetric || !capacityReadiness.every((item) => item.ok)) return;
		const target = Math.max(1, Number(capacityInputTarget) || 1);
		const selectedCapacityScenarioIds = selectedCapacityMetric === "online_users" ? [] : selectedBusinessScenarioIds.slice(0, 1);
		const clientCount = selectedCapacityMetric === "online_users"
			? target
			: Math.max(1, Number(capacityClientCount) || 1);
		const connectionsPerClient = Math.max(1, Math.ceil(target / clientCount));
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
					selectedScenarioIds: selectedCapacityScenarioIds
				},
				enabled: true,
				clientCount,
				executionClientCount: clientCount,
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
          <Typography.Title level={3} style={{ margin: 0 }}>目标验收</Typography.Title>
          <Typography.Text type="secondary">从产品指标出发创建一次可解释的验收任务，工具负责执行链路检查、打流和结论汇总。</Typography.Text>
        </div>
        <Tag icon={<ExperimentOutlined />} color="blue">不需要手动穿插专项</Tag>
      </div>

      <Alert
        showIcon
        type="info"
        message={acceptanceMetric === "tunnel" ? (acceptanceMode === "peak" ? "隧道吞吐峰值探测" : "隧道吞吐验收") : capacityMetricLabel(acceptanceMetric)}
        description={acceptanceMetric === "tunnel"
          ? acceptanceMode === "peak"
            ? "从设定的起始目标逐级加压；首次未达标后按设定分辨率收敛。结果表示当前测试路径和发压资源下已验证的最高接收吞吐。"
            : "本任务以设定的吞吐保证线验收，并以 iperf3 接收侧最终汇总判定结果；它不把一次固定带宽测试冒充“最大值”。"
          : acceptanceMetric === "online_users"
            ? "自动创建并核验指定数量的 WireGuard 隧道客户端，以最终已就绪数量判定。"
            : acceptanceMetric === "concurrent_connections"
              ? "自动创建隧道客户端，并在每个 namespace 内实际保持 TCP/TLS 连接，以全量峰值判定。"
              : "自动创建隧道客户端并关闭连接复用，以跨 namespace 同一秒的成功建连总数判定。"}
      />

      <Section title="1. 设置本次验收目标" description="先选择要验证的产品指标；参考规格只用于预填，任务结论始终使用本次填写的目标值。">
        <Segmented
          block
          aria-label="验收指标"
          className="acceptance-metric-picker"
          value={acceptanceMetric}
          disabled={tunnelRunning || peakProbeActive || capacityTaskBusy}
          options={[
            { label: "最大隧道吞吐量", value: "tunnel" },
            { label: "最大在线用户数", value: "online_users" },
            { label: "最大并发连接数", value: "concurrent_connections" },
            { label: "新建连接数（个/秒）", value: "new_connections" }
          ]}
          onChange={(value) => { setAcceptanceMetric(value as AcceptanceMetric); setCapacityTask(null); setPeakProbe(null); }}
        />
        <FieldGrid columns={3} minColumnWidth={220}>
          <Field label="参考规格">
            <Select
              value={profileId}
				disabled={tunnelRunning || peakProbeActive || capacityTaskBusy}
              style={{ width: "100%" }}
              options={Object.values(SPECIFICATION_PROFILES).map((item) => ({ label: item.name, value: item.id }))}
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
			{acceptanceMetric === "tunnel" ? <>
				<Field label={acceptanceMode === "peak" ? "峰值探测起始目标" : "吞吐保证线"} hint="可直接修改；任务和结论会使用此值。">
					<InputNumber min={1} max={100000} addonAfter="Mbps" disabled={tunnelRunning || peakProbeActive} style={{ width: "100%" }} value={targetMbps} onChange={(value) => {
						const nextTargetMbps = Math.max(1, Number(value) || 1);
						setTargetMbps(nextTargetMbps); setPeakProbe(null); setPeakCeilingMbps((previous) => Math.max(nextTargetMbps, previous));
						patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId, tunnelTargetMbps: nextTargetMbps } });
					}} />
				</Field>
				<Field label="任务类型">
					<Segmented block value={acceptanceMode} options={[{ label: "保证线验收", value: "guarantee" }, { label: "峰值探测", value: "peak" }]} disabled={tunnelRunning || peakProbeActive} onChange={(value) => { setAcceptanceMode(value as AcceptanceMode); setPeakProbe(null); }} />
				</Field>
			</> : <>
				<Field label={capacityMetricLabel(acceptanceMetric)} hint="可直接修改；任务和结论会使用此值。">
					<InputNumber min={1} max={1000000} addonAfter={capacityMetricUnit(acceptanceMetric)} disabled={capacityTaskBusy} style={{ width: "100%" }} value={capacityInputTarget} onChange={(value) => {
						const target = Math.max(1, Number(value) || 1);
						resetCapacityTask();
						const specification = { ...model.specification, enabled: true, profileId };
						if (acceptanceMetric === "online_users") { setOnlineUsersTarget(target); patchModel({ ...model, specification: { ...specification, onlineUsersTarget: target } }); }
						if (acceptanceMetric === "concurrent_connections") { setConcurrentConnectionsTarget(target); patchModel({ ...model, specification: { ...specification, concurrentConnectionsTarget: target } }); }
						if (acceptanceMetric === "new_connections") { setNewConnectionsPerSecTarget(target); patchModel({ ...model, specification: { ...specification, newConnectionsPerSecTarget: target } }); }
					}} />
				</Field>
				{acceptanceMetric !== "online_users" ? <Field label="参与隧道用户数" hint="自动建池并以该数量分摊连接压测；可按实际部署修改。">
					<InputNumber min={1} max={100000} addonAfter="用户" disabled={capacityTaskBusy} style={{ width: "100%" }} value={capacityClientCount} onChange={(value) => { resetCapacityTask(); setCapacityClientCount(Math.max(1, Number(value) || 1)); }} />
				</Field> : null}
			</>}
        </FieldGrid>
      </Section>

		{acceptanceMetric === "tunnel" ? <>
      <Section title="2. 确认测试路径" description="Server 地址必须命中 WireGuard 业务路由，执行前会自动校验控制器下发的 AllowedIPs 授权。">
        <FieldGrid columns={2} minColumnWidth={280}>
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
            {model.tunnel.autoServerEnabled ? (
              <Select
                style={{ width: "100%", marginTop: 8 }}
                placeholder={remote ? "选择在线 Server Agent" : "本地执行端"}
                value={remote ? (model.tunnel.serverAgentId || undefined) : "local"}
                disabled={!remote}
                options={remote ? pressureTestAgents.map((agent) => ({ label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : "离线"} (${agent.host || agent.base_url})`, value: agent.id, disabled: agent.status !== "online" })) : [{ label: "本地执行端 (127.0.0.1)", value: "local", disabled: false }]}
                onChange={(value) => patchTunnel({ serverAgentId: value })}
              />
            ) : (
              <Space.Compact style={{ width: "100%", marginTop: 8 }}>
                <Input
                  style={{ width: "68%" }}
                  placeholder="例如 10.255.255.10"
                  value={model.tunnel.server}
                  onChange={(event) => patchTunnel({ server: event.target.value })}
                />
                <InputNumber
                  style={{ width: "32%" }}
                  addonBefore="端口"
                  min={1}
                  max={65535}
                  value={model.tunnel.port || 5201}
                  onChange={(value) => patchTunnel({ port: Number(value) || 5201 })}
                />
              </Space.Compact>
            )}
            <Typography.Text type="secondary">
              {model.tunnel.autoServerEnabled
                ? "系统将在启动时自动在该 Agent 节点拉起 iperf3 服务端。"
                : "必须是经 WireGuard 业务路由可达的 Server 地址与端口。"}
            </Typography.Text>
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
            <Typography.Text type="secondary">至少需要一个在线客户端；流量将通过 WireGuard 命名空间（sdp-ns）发送。</Typography.Text>
          </Field>
        </FieldGrid>

        <Collapse
          style={{ marginTop: 12 }}
          items={[
            {
              key: "auth",
              label: (
                <Space>
                  <LockOutlined />
                  <span>控制器与认证账号设置（默认使用当前环境：{effectiveUsername} @ {effectiveControllerHost || "未配置"}:{effectiveControllerPort}）</span>
                </Space>
              ),
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={8}>
                  <Typography.Text type="secondary">
                    默认留空，直接使用当前测试环境配置；若需要指定特定测试账号验证 RBAC 策略，请在下方填写本次验收专用的配置：
                  </Typography.Text>
                  <FieldGrid columns={2} minColumnWidth={240}>
                    <Field label="控制器 IP">
                      <Input
                        placeholder={model.environment?.controllerHost || "控制器 IP 地址"}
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
            },
            {
              key: "customCmd",
              label: (
                <Space>
                  <CodeOutlined />
                  <span>iperf3 命令自定义与预览（高级参数）</span>
                </Space>
              ),
              children: (
                <Space direction="vertical" style={{ width: "100%" }} size={8}>
                  <div>
                    <Typography.Text strong>执行端实时命令预览：</Typography.Text>
                    <pre style={{ margin: "6px 0", padding: "8px 12px", background: "#f5f5f5", borderRadius: 4, fontFamily: "monospace", fontSize: 12 }}>
                      {previewCommand}
                    </pre>
                  </div>
                  <Field label="自定义附加命令行参数" hint="支持注入自定义 iperf3 参数（如 -l 1400 调整报文大小适配 WireGuard MTU、-w 256k 调整 TCP 窗口、--omit 3 忽略预热阶段等）。留空则使用标准命令。">
                    <Input
                      placeholder="例如：-l 1400 -w 256k --omit 3"
                      value={model.tunnel.customArgs || ""}
                      onChange={(e) => patchTunnel({ customArgs: e.target.value })}
                    />
                  </Field>
                </Space>
              )
            }
          ]}
        />
      </Section>

      <Section title="3. 执行与结论" description={acceptanceMode === "peak" ? "自动逐级加压并在首次未达标后收敛；不需要手动组合多次任务。" : "启动后自动完成预检、启动 Server、稳定采样和结果汇总。"}>
        <Steps
          size="small"
          current={tunnelRunning ? 2 : taskResult.state === "pass" || taskResult.state === "fail" || taskResult.state === "inconclusive" ? 4 : 0}
          items={[{ title: "检查路径" }, { title: "启动 iperf3" }, { title: "稳定采样" }, { title: "整理证据" }]}
        />
        <MetricGrid className="acceptance-metric-grid">
          <MetricTile label={acceptanceMode === "peak" ? "当前探测档" : "任务目标"} value={activeTargetMbps} suffix="Mbps" />
          <MetricTile label={taskResult.measurement === "offered" ? "当前发送" : "接收实测"} value={taskResult.actualMbps === undefined ? "-" : taskResult.actualMbps.toFixed(1)} suffix="Mbps" tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : "default"} footnote={taskResult.measurement === "offered" ? "运行中观测，不能作为验收结论" : "以最终接收侧汇总判定"} />
          <MetricTile label={acceptanceMode === "peak" ? "探测状态" : "任务状态"} value={acceptanceMode === "peak" && peakProbe ? peakProbeLabel(peakProbe.status) : stateLabel(taskResult.state)} tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "running" ? "warning" : "default"} />
          <MetricTile label="执行耗时" value={tunnelTiming?.value || "-"} footnote={tunnelTiming?.footnote} />
        </MetricGrid>
        <Alert
          showIcon
          type={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "inconclusive" ? "warning" : "info"}
          message={acceptanceMode === "peak" && peakProbe ? peakProbeLabel(peakProbe.status) : taskResult.state === "not_measured" ? "准备开始" : stateLabel(taskResult.state)}
          description={acceptanceMode === "peak" && peakProbe ? peakProbe.explanation : taskResult.explanation}
        />
        <div className="acceptance-readiness-list">
          {readiness.map((item) => <div key={item.label} className="acceptance-readiness-row"><Tag color={item.ok ? "green" : "red"}>{item.ok ? "就绪" : "待处理"}</Tag><strong>{item.label}</strong><span>{item.detail}</span></div>)}
        </div>
        <Space wrap>
          <Button type="primary" icon={<CheckCircleOutlined />} onClick={acceptanceMode === "peak" ? startPeakProbe : startAcceptance} loading={tunnelPhase === "starting" || peakProbe?.status === "launching"} disabled={!canStart}>{acceptanceMode === "peak" ? "开始峰值探测" : "开始隧道吞吐验收"}</Button>
          <Button danger icon={<StopOutlined />} onClick={stopTunnelTest} disabled={!tunnelRunning}>停止任务</Button>
          <Button icon={<CloudServerOutlined />} onClick={openTunnelResult} disabled={!tunnelJobs.length && !tunnelDisplayRows.length}>查看原始链路证据</Button>
          {!readiness.every((item) => item.ok) ? <Button type="link" icon={<SettingOutlined />} onClick={openAgentSetup}>去处理执行节点</Button> : null}
          <Button type="link" onClick={() => setView("run")}>进入专项诊断</Button>
        </Space>
      </Section>

      {acceptanceMode === "peak" && peakProbe ? (
        <Section title="峰值探测记录" description="结论取最高通过档的接收侧汇总；若达到探测上限，只能证明峰值不低于该值。">
          <MetricGrid className="acceptance-metric-grid">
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
            columns={[
              { title: "目标档", dataIndex: "targetMbps", render: (value: number) => `${value} Mbps` },
              { title: "接收实测", dataIndex: "actualMbps", render: (value?: number) => value === undefined ? "-" : `${value.toFixed(1)} Mbps` },
              { title: "结论", dataIndex: "state", render: (value: string) => <Tag color={value === "pass" ? "green" : value === "fail" ? "orange" : "red"}>{stateLabel(value)}</Tag> },
              { title: "说明", dataIndex: "explanation" }
            ]}
          />
        </Section>
      ) : null}

      <Collapse
        items={[{
          key: "advanced",
          label: "高级参数（通常不需要修改）",
          children: (
            <>
              <FieldGrid columns={3} minColumnWidth={220}>
                <Field label="传输协议" hint="UDP 更适合验证可控的规格吞吐线；TCP 用于观察拥塞控制下的表现。">
                  <Segmented block value={protocol} options={[{ label: "UDP（推荐）", value: "udp" }, { label: "TCP", value: "tcp" }]} onChange={(value) => setProtocol(value as "udp" | "tcp")} />
                </Field>
                <Field label="稳定采样时长">
                  <InputNumber min={10} max={3600} addonAfter="秒" style={{ width: "100%" }} value={durationSec} onChange={(value) => setDurationSec(Math.max(10, Number(value) || 60))} />
                </Field>
                <Field label="并行流数">
                  <InputNumber min={1} max={64} style={{ width: "100%" }} value={parallel} onChange={(value) => setParallel(Math.max(1, Number(value) || 1))} />
                </Field>
              </FieldGrid>
              {acceptanceMode === "peak" ? (
                <FieldGrid columns={2} minColumnWidth={220}>
                  <Field label="峰值探测上限" hint="达到上限后任务结束；结果只证明峰值不低于此值。">
                    <InputNumber min={targetMbps} max={100000} addonAfter="Mbps" disabled={tunnelRunning || peakProbeActive} style={{ width: "100%" }} value={peakCeilingMbps} onChange={(value) => setPeakCeilingMbps(Math.max(targetMbps, Number(value) || targetMbps))} />
                  </Field>
                  <Field label="收敛分辨率" hint="首次未达标后，以此精度确定最高通过档。">
                    <InputNumber min={10} max={1000} step={10} addonAfter="Mbps" disabled={tunnelRunning || peakProbeActive} style={{ width: "100%" }} value={peakResolutionMbps} onChange={(value) => setPeakResolutionMbps(Math.max(10, Number(value) || 50))} />
                  </Field>
                </FieldGrid>
              ) : null}
            </>
          )
        }]}
      />

      {tunnelJobs.length ? (
        <Section title="任务进度" description="这里只展示任务级状态；逐秒样本和 iperf3 原始输出可在链路结果中查看。">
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
          <Collapse ghost items={[{ key: "log", label: `任务日志（${tunnelLog.length} 条）`, children: <pre className="acceptance-task-log">{tunnelLog.join("\n") || "暂无日志"}</pre> }]} />
        </Section>
      ) : null}
		</> : <>
			<Section title="2. 确认容量测试路径" description={acceptanceMetric === "online_users" ? "任务将建立独立的 WireGuard namespace 客户端池，并按最终就绪隧道数判定。" : "任务先建立 WireGuard namespace 客户端池，再从每个隧道内向选定业务目标发起真实连接。"}>
				<FieldGrid columns={acceptanceMetric === "online_users" ? 1 : 3} minColumnWidth={240}>
					{acceptanceMetric !== "online_users" ? <Field label="业务场景" required hint="连接目标取自该场景第一个已启用业务接口，必须经当前用户策略路由可达。">
						<Select allowClear style={{ width: "100%" }} placeholder="选择业务场景" value={selectedBusinessScenarioIds[0]} options={model.business.scenarios.map((scenario) => ({ label: scenario.name, value: scenario.id }))} disabled={capacityTaskBusy} onChange={(value) => { resetCapacityTask(); patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, clientBusiness: { ...(model.wireguardClientSim.clientBusiness || model.business), selectedScenarioIds: value ? [String(value)] : [] } } }); }} />
					</Field> : null}
					{acceptanceMetric !== "online_users" ? <Field label="稳定观测时长" hint="并发连接会在整个时段内保持；新建连接按每秒成功建连桶汇总。">
						<InputNumber min={5} max={3600} addonAfter="秒" style={{ width: "100%" }} value={capacityDurationSec} disabled={capacityTaskBusy} onChange={(value) => { resetCapacityTask(); setCapacityDurationSec(Math.max(5, Number(value) || 5)); }} />
					</Field> : null}
					{acceptanceMetric !== "online_users" ? <Field label="自动分摊" hint="无需手工组合专项。">
						<Typography.Text>{acceptanceMetric === "concurrent_connections" ? `每个隧道用户保持 ${Math.max(1, Math.ceil(concurrentConnectionsTarget / Math.max(1, capacityClientCount)))} 条连接` : `每个隧道用户最多 ${Math.max(1, Math.ceil(newConnectionsPerSecTarget / Math.max(1, capacityClientCount)))} 个建连 Worker`}</Typography.Text>
					</Field> : null}
				</FieldGrid>
			</Section>

			<Section title="3. 执行与结论" description="工具会自动完成客户端池创建、就绪核验和所需的连接测量；失败或证据不完整时只会给出无法判断，不会伪造通过或失败。">
				<Steps size="small" current={capacityTaskBusy ? (capacityTask?.stage === "waiting_business" || capacityTask?.stage === "launching_business" ? 2 : 1) : capacityResult?.state === "pass" || capacityResult?.state === "fail" || capacityResult?.state === "inconclusive" ? 3 : 0} items={[{ title: "检查前提" }, { title: "创建隧道用户" }, { title: acceptanceMetric === "online_users" ? "核验就绪" : "测量连接" }, { title: "整理证据" }]} />
				<MetricGrid className="acceptance-metric-grid">
					<MetricTile label="任务目标" value={capacityTask?.target || capacityInputTarget} suffix={capacityMetricUnit(acceptanceMetric)} />
					<MetricTile label={acceptanceMetric === "online_users" ? "已就绪用户" : acceptanceMetric === "concurrent_connections" ? "连接峰值" : "同秒建连峰值"} value={capacityResult?.actual === undefined ? "-" : capacityResult.actual.toFixed(acceptanceMetric === "new_connections" ? 1 : 0)} suffix={capacityMetricUnit(acceptanceMetric)} tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : "default"} />
					<MetricTile label="任务状态" value={capacityTaskBusy ? (capacityTask?.stage === "waiting_business" || capacityTask?.stage === "launching_business" ? "连接测量中" : "创建隧道用户中") : stateLabel(capacityResult?.state || "not_measured")} tone={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : capacityTaskBusy ? "warning" : "default"} />
					<MetricTile label={acceptanceMetric === "online_users" ? "计划用户" : "参与用户"} value={capacityTask?.clientCount || (acceptanceMetric === "online_users" ? onlineUsersTarget : capacityClientCount)} suffix="用户" />
				</MetricGrid>
				<Alert showIcon type={capacityResult?.state === "pass" ? "success" : capacityResult?.state === "fail" ? "error" : capacityResult?.state === "inconclusive" || capacityTask?.stage === "failed" ? "warning" : "info"} message={capacityTask?.stage === "failed" ? "任务未形成完整证据" : capacityTaskBusy ? "正在执行目标验收" : stateLabel(capacityResult?.state || "not_measured")} description={capacityTask?.stage === "failed" ? "客户端池或连接测量没有完整成功结束，请检查任务日志和执行节点后重新执行。" : capacityResult?.explanation || "确认前提后即可启动。"} />
				<div className="acceptance-readiness-list">
					{capacityReadiness.map((item) => <div key={item.label} className="acceptance-readiness-row"><Tag color={item.ok ? "green" : "red"}>{item.ok ? "就绪" : "待处理"}</Tag><strong>{item.label}</strong><span>{item.detail}</span></div>)}
				</div>
				<Space wrap>
					<Button type="primary" icon={<CheckCircleOutlined />} onClick={startCapacityAcceptance} loading={capacityTaskBusy} disabled={capacityTaskBusy || !capacityReadiness.every((item) => item.ok)}>开始{capacityMetricLabel(acceptanceMetric)}验收</Button>
					<Button danger icon={<StopOutlined />} onClick={capacityTask?.stage === "waiting_business" ? stopBusinessTest : stopWireGuardClients} disabled={!capacityTaskBusy}>停止任务</Button>
					<Button icon={<CloudServerOutlined />} onClick={() => { setView("result"); setResultSubView("wireguard"); }} disabled={!businessSummaryRaw && !wireGuardClientHealthRows.length}>查看原始证据</Button>
					{!capacityReadiness.every((item) => item.ok) ? <Button type="link" icon={<SettingOutlined />} onClick={openAgentSetup}>去处理执行节点</Button> : null}
				</Space>
			</Section>
		</>}

      <RbacBlockModal
        open={rbacModalState.open}
        onClose={() => setRbacModalState((prev) => ({ ...prev, open: false }))}
        serverIp={rbacModalState.serverIp}
        serverPort={rbacModalState.serverPort}
        username={rbacModalState.username}
        allowedIps={rbacModalState.allowedIps}
        controllerHost={effectiveControllerHost}
        controllerPort={effectiveControllerPort}
      />
    </div>
  );
}
