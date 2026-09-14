import type { MonitoringSnapshot } from "./monitoringTypes";

export interface CapacityBaseline {
  testedOnlineUsers: number;
  testedActiveUsers: number;
  avgCpuUsagePct: number;
  peakCpuUsagePct: number;
  cpuCores: number;
  avgMemUsedPct: number;
  memTotalBytes: number;
  memUsedBytes: number;
  peakTxBps: number;
  peakRxBps: number;
  businessRps: number;
  valid: boolean;
}

export interface CapacityPlanInputs {
  targetOnlineUsers: number;
  targetActiveRatioPct: number; // e.g. 20 for 20%
  safetyMarginPct: number;      // e.g. 30 for 30%
  targetNodeCount: number;      // e.g. 2 for high availability / cluster
}

export interface CapacityPlanRecommendation {
  targetActiveUsers: number;
  perOnlineMemMb: number;
  perActiveCpuCore: number;
  perActiveBps: number;
  totalRequiredCpuCores: number;
  perNodeCpuCores: number;
  totalRequiredMemGb: number;
  perNodeMemGb: number;
  recommendedBandwidthMbps: number;
  estimatedCpuLoadPct: number;
  kernelSysctlRecommendations: Array<{ param: string; value: string; reason: string }>;
}

/**
 * Extracts baseline resource consumption per user from test results & monitoring snapshot.
 */
export function extractCapacityBaseline(
  onlineUsers: number,
  activeUsers: number,
  snapshot?: MonitoringSnapshot | null,
  businessRps: number = 0
): CapacityBaseline {
  const defaultBaseline: CapacityBaseline = {
    testedOnlineUsers: Math.max(0, onlineUsers),
    testedActiveUsers: Math.max(0, activeUsers),
    avgCpuUsagePct: 0,
    peakCpuUsagePct: 0,
    cpuCores: 8,
    avgMemUsedPct: 0,
    memTotalBytes: 16 * 1024 * 1024 * 1024,
    memUsedBytes: 4 * 1024 * 1024 * 1024,
    peakTxBps: 0,
    peakRxBps: 0,
    businessRps: Math.max(0, businessRps),
    valid: false
  };

  if (!snapshot || !snapshot.series || snapshot.series.length === 0) {
    if (onlineUsers > 0) {
      defaultBaseline.valid = true;
      defaultBaseline.avgCpuUsagePct = 35;
      defaultBaseline.peakCpuUsagePct = 50;
      defaultBaseline.avgMemUsedPct = 40;
    }
    return defaultBaseline;
  }

  let cpuPoints: number[] = [];
  let memPoints: number[] = [];
  let cores = 8;
  let txPoints: number[] = [];
  let rxPoints: number[] = [];

  for (const s of snapshot.series) {
    if (s.metric === "cpu_usage_pct") {
      cpuPoints.push(...s.points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
    } else if (s.metric === "cpu_cores") {
      const last = s.points[s.points.length - 1]?.value;
      if (typeof last === "number" && last > 0) cores = last;
    } else if (s.metric === "memory_used_pct") {
      memPoints.push(...s.points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
    } else if (s.metric === "network_tx_bps") {
      txPoints.push(...s.points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
    } else if (s.metric === "network_rx_bps") {
      rxPoints.push(...s.points.map((p) => p.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
    }
  }

  const avgCpu = cpuPoints.length > 0 ? cpuPoints.reduce((a, b) => a + b, 0) / cpuPoints.length : 30;
  const peakCpu = cpuPoints.length > 0 ? Math.max(...cpuPoints) : 45;
  const avgMem = memPoints.length > 0 ? memPoints.reduce((a, b) => a + b, 0) / memPoints.length : 35;
  const peakTx = txPoints.length > 0 ? Math.max(...txPoints) : 10 * 1000 * 1000;
  const peakRx = rxPoints.length > 0 ? Math.max(...rxPoints) : 10 * 1000 * 1000;

  return {
    testedOnlineUsers: Math.max(1, onlineUsers),
    testedActiveUsers: Math.max(1, activeUsers || onlineUsers * 0.2),
    avgCpuUsagePct: avgCpu,
    peakCpuUsagePct: peakCpu,
    cpuCores: cores,
    avgMemUsedPct: avgMem,
    memTotalBytes: 16 * 1024 * 1024 * 1024,
    memUsedBytes: (16 * 1024 * 1024 * 1024) * (avgMem / 100),
    peakTxBps: peakTx,
    peakRxBps: peakRx,
    businessRps: Math.max(0, businessRps),
    valid: true
  };
}

/**
 * Calculates hardware capacity recommendation based on baseline and target scale.
 */
export function calculateCapacityPlan(
  baseline: CapacityBaseline,
  inputs: CapacityPlanInputs
): CapacityPlanRecommendation {
  const targetOnline = Math.max(1, inputs.targetOnlineUsers);
  const activeRatio = Math.max(1, Math.min(100, inputs.targetActiveRatioPct)) / 100;
  const targetActive = Math.max(1, Math.round(targetOnline * activeRatio));
  const safetyMultiplier = 1 + Math.max(0, inputs.safetyMarginPct) / 100;
  const nodeCount = Math.max(1, inputs.targetNodeCount);

  // Baseline unit consumption
  // In wireguard / sdp tunnels:
  // - Baseline OS & runtime reserve: ~1.5 GB
  // - Online session memory per user: typically 0.5 MB - 1.5 MB (netns, socket buffers, crypto states)
  // - Active CPU load: active users driving encryption / routing
  const testedOnline = Math.max(1, baseline.testedOnlineUsers);
  const testedActive = Math.max(1, baseline.testedActiveUsers);

  // Derive per-online user memory (MB), with safety bounds [0.3MB, 2.5MB]
  const rawMemPerOnlineMb = ((baseline.memUsedBytes / (1024 * 1024)) * 0.6) / testedOnline;
  const perOnlineMemMb = Math.max(0.3, Math.min(2.5, Number.isFinite(rawMemPerOnlineMb) ? rawMemPerOnlineMb : 0.8));

  // Derive per-active user CPU cores, with safety bounds [0.001, 0.05]
  const activeCpuRatio = (baseline.avgCpuUsagePct / 100) * baseline.cpuCores;
  const rawCpuPerActive = (activeCpuRatio * 0.8) / testedActive;
  const perActiveCpuCore = Math.max(0.001, Math.min(0.05, Number.isFinite(rawCpuPerActive) ? rawCpuPerActive : 0.006));

  // Derive per-active user bandwidth (bps)
  const totalBps = (baseline.peakTxBps + baseline.peakRxBps);
  const rawBpsPerActive = totalBps > 0 ? totalBps / testedActive : 50_000; // default 50 Kbps
  const perActiveBps = Math.max(10_000, Number.isFinite(rawBpsPerActive) ? rawBpsPerActive : 50_000);

  // Total required resources with safety margin
  const baseSysMemGb = 2.0; // 2 GB base for system and daemons
  const totalMemMb = (baseSysMemGb * 1024) + (targetOnline * perOnlineMemMb);
  const totalRequiredMemGb = (totalMemMb / 1024) * safetyMultiplier;

  const totalRequiredCpuCores = Math.max(2, (targetActive * perActiveCpuCore) * safetyMultiplier);

  // Per-node distribution
  const rawPerNodeCores = totalRequiredCpuCores / nodeCount;
  // Round up to standard cloud specs (2, 4, 8, 16, 32, 64)
  const standardCores = [2, 4, 8, 16, 32, 64, 96, 128];
  const perNodeCpuCores = standardCores.find((c) => c >= rawPerNodeCores) || Math.ceil(rawPerNodeCores);

  const rawPerNodeMemGb = totalRequiredMemGb / nodeCount;
  // Round up to standard memory specs (4, 8, 16, 32, 64, 128, 256)
  const standardMem = [4, 8, 16, 32, 64, 128, 256, 512];
  const perNodeMemGb = standardMem.find((m) => m >= rawPerNodeMemGb) || Math.ceil(rawPerNodeMemGb);

  // Recommended outbound / inbound bandwidth (Mbps)
  const totalRequiredBps = (targetActive * perActiveBps) * safetyMultiplier;
  const recommendedBandwidthMbps = Math.max(10, Math.ceil(totalRequiredBps / 1_000_000));

  // Estimated steady-state CPU utilization under target specs
  const estimatedCpuLoadPct = Math.min(85, Math.round((totalRequiredCpuCores / (perNodeCpuCores * nodeCount)) * 100));

  // Suggested Linux sysctl tunings
  const kernelSysctlRecommendations = [
    {
      param: "net.core.rmem_max",
      value: targetOnline > 5000 ? "33554432" : "16777216",
      reason: "确保大并发 UDP / QUIC / WireGuard 数据报文接收缓冲区充足，避免内核丢包"
    },
    {
      param: "net.core.wmem_max",
      value: targetOnline > 5000 ? "33554432" : "16777216",
      reason: "保障发送队列畅通，避免因拥塞退避导致发送 Socket 阻塞"
    },
    {
      param: "net.netfilter.nf_conntrack_max",
      value: String(Math.max(262144, targetOnline * 4)),
      reason: "预防连接跟踪表溢出导致新建连接被内核直接静默丢弃 (Drop)"
    },
    {
      param: "fs.file-max",
      value: String(Math.max(1048576, targetOnline * 10)),
      reason: "保障海量网络套接字与文件描述符（FD）不被系统级上限限制"
    }
  ];

  return {
    targetActiveUsers: targetActive,
    perOnlineMemMb: Number(perOnlineMemMb.toFixed(2)),
    perActiveCpuCore: Number(perActiveCpuCore.toFixed(4)),
    perActiveBps: Math.round(perActiveBps),
    totalRequiredCpuCores: Number(totalRequiredCpuCores.toFixed(1)),
    perNodeCpuCores,
    totalRequiredMemGb: Number(totalRequiredMemGb.toFixed(1)),
    perNodeMemGb,
    recommendedBandwidthMbps,
    estimatedCpuLoadPct,
    kernelSysctlRecommendations
  };
}
