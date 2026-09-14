// @ts-nocheck
import { useEffect } from "react";
import { message } from "antd";
import type { AppModel } from "./types";
import type { MonitoringNodeConfig, MonitoringSnapshot } from "./monitoringTypes";
import type { RunHistoryRecord } from "./runHistory";
import type { BusinessExecutionJob } from "./runJob";
import { constrainMonitoringSnapshot, getMonitoringSnapshot, mergeMonitoringSnapshot, startMonitoring, stopMonitoring } from "./monitoringClient";
import { deployOfficialCategraf, listAgents, listManagerHistory, stopOfficialCategrafByRun, upsertManagerHistory } from "./managerClient";
import { agentDisplayName, isAbsoluteHttpUrl, snapshotFromMonitoringStart } from "./appShellHelpers";
import { listRunHistory, saveRunHistory } from "./runHistory";

const MONITORING_TERMINAL_STATES = new Set(["completed", "partial", "failed"]);

export function useMonitoringController(context: Record<string, any>) {
  const { model, patchModel, monitoringSnapshotRef, monitoringSnapshot, monitoringRunId, monitoringAgentBaseUrl, monitoringLoading, agents, setAgents, setMonitoringSnapshot, setMonitoringError, setMonitoringRunId, setMonitoringAgentBaseUrl, setMonitoringLoading, managerBase, view, setHistory, setHistorySource, proxyAgent, getMonitoringValidationIssues } = context;

  const patchMonitoring = (patch: Partial<AppModel["monitoring"]>) => {
    patchModel({ ...model, monitoring: { ...model.monitoring, ...patch } });
  };

  const addMonitoringNode = () => {
    const existing = new Set(model.monitoring.nodes.map((node) => node.node_id));
    let index = model.monitoring.nodes.length + 1;
    let nodeId = `service-${index}`;
    while (existing.has(nodeId)) {
      index += 1;
      nodeId = `service-${index}`;
    }
    patchMonitoring({
      enabled: true,
      nodes: [...model.monitoring.nodes, {
        node_id: nodeId,
        display_name: `服务节点 ${index}`,
        source: model.monitoring.source === "categraf" ? "categraf" : "prometheus",
        selector: ""
      }]
    });
  };

  const patchMonitoringNode = (nodeId: string, patch: Partial<MonitoringNodeConfig>) => {
    patchMonitoring({ nodes: model.monitoring.nodes.map((node) => node.node_id === nodeId ? { ...node, ...patch } : node) });
  };

  const removeMonitoringNode = (nodeId: string) => {
    patchMonitoring({
      nodes: model.monitoring.nodes.filter((node) => node.node_id !== nodeId),
      selectedNodeIds: model.monitoring.selectedNodeIds.filter((id) => id !== nodeId)
    });
  };

  const applyMonitoringSnapshot = (incoming: MonitoringSnapshot) => {
    const merged = mergeMonitoringSnapshot(monitoringSnapshotRef.current, incoming);
    const visible = constrainMonitoringSnapshot(merged, model.monitoring.selectedNodeIds);
    monitoringSnapshotRef.current = visible;
    setMonitoringSnapshot(visible);
    setMonitoringError(visible.error || "");
    return visible;
  };

  const refreshMonitoringSnapshot = async () => {
    if (!monitoringRunId || !monitoringAgentBaseUrl) return null;
    const previous = monitoringSnapshotRef.current;
    const incoming = await getMonitoringSnapshot(managerBase, monitoringAgentBaseUrl, monitoringRunId, previous?.cursor);
    return applyMonitoringSnapshot(incoming);
  };

  const resolveMonitoringCoordinator = async () => {
    let available = agents;
    if (!available.length || !available.some((agent) => agent.id === model.monitoring.coordinatorAgentId)) {
      available = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(available);
    }
    const coordinator = available.find((agent) => agent.id === model.monitoring.coordinatorAgentId);
    if (!coordinator?.base_url) throw new Error("未找到监控协调 Agent，请先在终端管理中刷新并选择在线 Agent");
    if (coordinator.status !== "online") throw new Error(`监控协调 Agent 当前不是在线状态：${coordinator.status || "未知"}`);
    return coordinator;
  };

  const startMonitoringRun = async () => {
    if (!model.monitoring.enabled) {
      message.info("请先开启资源监控");
      return;
    }
    if (monitoringLoading) return;
    if (monitoringRunId && monitoringSnapshot && !MONITORING_TERMINAL_STATES.has(monitoringSnapshot.state)) {
      message.warning("当前已有资源监控任务，请先停止或等待任务结束");
      return;
    }
    const monitoringIssues = getMonitoringValidationIssues();
    if (monitoringIssues.length) {
      message.error(monitoringIssues[0]);
      return;
    }
    setMonitoringLoading(true);
    setMonitoringError("");
    monitoringSnapshotRef.current = null;
    setMonitoringSnapshot(null);
    let startedRunId = "";
    let coordinatorBaseUrl = "";
    try {
      const coordinator = await resolveMonitoringCoordinator();
      coordinatorBaseUrl = coordinator.base_url;
      const config = model.monitoring;
      const testRunId = `monitor-${Date.now()}`;
      const started = snapshotFromMonitoringStart(await startMonitoring(managerBase, coordinator.base_url, config, testRunId));
      startedRunId = started.monitor_run_id;
      setMonitoringRunId(startedRunId);
      setMonitoringAgentBaseUrl(coordinator.base_url);
      applyMonitoringSnapshot(started);

      const categrafNodes = config.nodes.filter((node) => (node.source || (config.source === "categraf" ? "categraf" : "prometheus")) === "categraf");
      if (categrafNodes.length) {
        const targetRows = categrafNodes.map((node) => ({ node, targetId: String(node.categraf_agent_id || "") })).filter((item) => item.targetId);
        const targetIds = [...new Set(targetRows.map((item) => item.targetId))];
        if (targetIds.length !== targetRows.length) throw new Error("每个 Categraf 目标 Agent 只能映射一个服务节点");
        const receiverUrl = config.categrafReceiverUrl.trim() || coordinator.base_url;
        if (!isAbsoluteHttpUrl(receiverUrl)) throw new Error("Categraf 接收地址必须是有效的 http(s) 地址");
        const deployment = await deployOfficialCategraf(managerBase, {
          coordinator_agent_id: coordinator.id,
          monitor_run_id: startedRunId,
          receiver_url: receiverUrl,
          target_agent_ids: targetIds,
          node_ids: Object.fromEntries(targetRows.map(({ node, targetId }) => [targetId, node.node_id])),
          install_dir: config.categrafInstallDir || undefined,
          cleanup_on_stop: config.categrafCleanupOnStop
        });
        const failed = (deployment.deployments || []).filter((item) => item.status === "failed");
        if (failed.length) throw new Error(`Categraf 部署失败：${failed.map((item) => item.error || item.target_agent_id || item.id).join("；")}`);
      }
      message.success("资源监控任务已启动");
      await refreshMonitoringSnapshot().catch(() => undefined);
    } catch (error) {
      if (startedRunId && coordinatorBaseUrl) {
        await stopMonitoring(managerBase, coordinatorBaseUrl, startedRunId).catch(() => undefined);
        await stopOfficialCategrafByRun(managerBase, startedRunId, model.monitoring.categrafCleanupOnStop).catch(() => undefined);
      }
      setMonitoringError((error as Error).message);
      message.error(`启动资源监控失败：${(error as Error).message}`);
    } finally {
      setMonitoringLoading(false);
    }
  };

  const stopMonitoringRun = async () => {
    if (!monitoringRunId || !monitoringAgentBaseUrl || monitoringLoading) return;
    setMonitoringLoading(true);
    try {
      const stopped = await stopMonitoring(managerBase, monitoringAgentBaseUrl, monitoringRunId);
      applyMonitoringSnapshot(stopped);
      await stopOfficialCategrafByRun(managerBase, monitoringRunId, model.monitoring.categrafCleanupOnStop).catch(() => undefined);
      message.success("资源监控任务已停止并完成收尾");
    } catch (error) {
      setMonitoringError((error as Error).message);
      message.error(`停止资源监控失败：${(error as Error).message}`);
    } finally {
      setMonitoringLoading(false);
    }
  };

  useEffect(() => {
    if (!monitoringRunId || !monitoringAgentBaseUrl || (monitoringSnapshot && MONITORING_TERMINAL_STATES.has(monitoringSnapshot.state))) {
      return;
    }
    const timer = window.setInterval(() => {
      refreshMonitoringSnapshot().catch((error) => setMonitoringError((error as Error).message));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [managerBase, monitoringAgentBaseUrl, monitoringRunId, monitoringSnapshot?.state, model.monitoring.selectedNodeIds.join(",")]);

  const businessJobApiPath = (job: BusinessExecutionJob, action: "status" | "stop") => (
    job.strategy === "wireguard_namespace"
      ? `/api/wireguard/clients/${job.jobId}/${action}`
      : `/api/business/${job.jobId}/${action}`
  );

  const probeAgentOnline = async (baseUrl: string): Promise<boolean> => {
    try {
      await proxyAgent(baseUrl, "/health");
      return true;
    } catch {
      return false;
    }
  };

  const formatAgentRequestError = (messageText: string, targetLabel?: string) => {
    const prefix = targetLabel ? `${targetLabel}: ` : "";
    if (messageText.includes("iperf3 unavailable") || messageText.includes("exec: \"iperf3\"") || messageText.includes("executable file not found")) {
      return `${prefix}执行端未找到可用 iperf3。请确认 Agent 安装包已内置 iperf3，或系统 PATH 中存在 iperf3；生产压测建议使用已更新的远程 Linux Agent。原始错误: ${messageText}`;
    }
    return `${prefix}${messageText}`;
  };

  const fetchAgentHealth = async (baseUrl: string): Promise<Record<string, any>> => {
    const health = await proxyAgent(baseUrl, "/health");
    return typeof health === "object" && health ? health as Record<string, any> : {};
  };

  const refreshHistory = async () => {
    try {
      const records = await listManagerHistory<RunHistoryRecord>(managerBase);
      setHistory(records);
      setHistorySource("manager");
    } catch {
      setHistory(listRunHistory());
      setHistorySource("local");
    }
  };

  useEffect(() => {
    if (view === "history") {
      refreshHistory().catch(() => undefined);
    }
  }, [view, managerBase]);

  const persistHistoryRecord = async (record: RunHistoryRecord) => {
    saveRunHistory(record);
    try {
      await upsertManagerHistory(managerBase, record);
      setHistorySource("manager");
    } catch {
      setHistorySource("local");
    }
    setHistory(listRunHistory());
  };

  return {
    patchMonitoring,
    addMonitoringNode,
    patchMonitoringNode,
    removeMonitoringNode,
    applyMonitoringSnapshot,
    refreshMonitoringSnapshot,
    resolveMonitoringCoordinator,
    startMonitoringRun,
    stopMonitoringRun,
    businessJobApiPath,
    probeAgentOnline,
    formatAgentRequestError,
    fetchAgentHealth,
    refreshHistory,
    persistHistoryRecord
  };
}
