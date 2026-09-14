import type { MonitoringSnapshot } from "./monitoringTypes";

export type BottleneckSeverity = "critical" | "warning" | "info";

export interface BottleneckDiagnosis {
  id: string;
  category: "cpu_softirq" | "conntrack" | "udp_buffer" | "memory_swap" | "tcp_tw" | "io_saturation";
  title: string;
  severity: BottleneckSeverity;
  nodeId?: string;
  evidence: string;
  impact: string;
  recommendation: string;
  kernelParamFix?: string;
}

export interface DiagnosticsContext {
  snapshot?: MonitoringSnapshot;
  errorRate?: number;
  p95LatencyMs?: number;
  totalRequests?: number;
  failedRequests?: number;
}

export function diagnoseSystemBottlenecks(ctx: DiagnosticsContext): BottleneckDiagnosis[] {
  const diagnoses: BottleneckDiagnosis[] = [];
  const snapshot = ctx.snapshot;
  if (!snapshot || !snapshot.series || snapshot.series.length === 0) {
    return diagnoses;
  }

  const nodeMap = new Map<string, Map<string, number[]>>();

  for (const item of snapshot.series) {
    const node = item.node_id || "default";
    if (!nodeMap.has(node)) {
      nodeMap.set(node, new Map());
    }
    const metrics = nodeMap.get(node)!;
    const values = (item.points || []).map(p => p.value).filter((v): v is number => typeof v === "number" && !isNaN(v));
    metrics.set(item.metric, values);
  }

  const hasHighLatencyOrErrors = (ctx.errorRate !== undefined && ctx.errorRate > 0.01) ||
                                (ctx.p95LatencyMs !== undefined && ctx.p95LatencyMs > 200);

  for (const [nodeId, metrics] of nodeMap.entries()) {
    // 1. softirq / 单核网络软中断瓶颈
    const softirqVals = metrics.get("cpu_softirq_pct") || metrics.get("cpu_softirq") || [];
    const cpuTotalVals = metrics.get("cpu_used_pct") || metrics.get("cpu_utilization") || [];
    const maxSoftIrq = softirqVals.length > 0 ? Math.max(...softirqVals) : 0;
    const avgCpu = cpuTotalVals.length > 0 ? cpuTotalVals.reduce((a, b) => a + b, 0) / cpuTotalVals.length : 0;

    if (maxSoftIrq >= 40) {
      const isCritical = maxSoftIrq >= 70;
      diagnoses.push({
        id: `softirq-${nodeId}`,
        category: "cpu_softirq",
        title: "网卡软中断 (SoftIRQ) 严重积压倾斜",
        severity: isCritical ? "critical" : "warning",
        nodeId,
        evidence: `单核软中断使用率达到峰值 ${maxSoftIrq.toFixed(1)}%（全局平均 CPU 仅 ${avgCpu.toFixed(1)}%）`,
        impact: "网络数据包接收堆积在单核 ksoftirqd 处理，导致高并发 UDP/WireGuard 丢包与尾部延迟剧增。",
        recommendation: "启用网卡多队列并绑定 RSS 中断到多核；或启动 irqbalance 服务避免网卡中断全砸在 CPU0。",
        kernelParamFix: "ethtool -L <eth> combined <cores> && systemctl restart irqbalance"
      });
    }

    // 2. conntrack 跟踪表耗尽
    const conntrackCount = metrics.get("netfilter_conntrack_count") || metrics.get("conntrack_entries") || [];
    const conntrackMax = metrics.get("netfilter_conntrack_max") || metrics.get("conntrack_max") || [];
    if (conntrackCount.length > 0 && conntrackMax.length > 0) {
      const peakCount = Math.max(...conntrackCount);
      const maxLimit = Math.max(...conntrackMax);
      if (maxLimit > 0) {
        const usagePct = (peakCount / maxLimit) * 100;
        if (usagePct >= 80) {
          diagnoses.push({
            id: `conntrack-${nodeId}`,
            category: "conntrack",
            title: "Linux 内核连接跟踪表 (nf_conntrack) 接近打满",
            severity: usagePct >= 95 ? "critical" : "warning",
            nodeId,
            evidence: `连接跟踪表条目峰值达到 ${peakCount} / ${maxLimit} (${usagePct.toFixed(1)}%)`,
            impact: "超出最大条目限制的新建 UDP/TCP 会话将被内核无声直接丢弃 (nf_conntrack: table full, dropping packet)。",
            recommendation: "调大 nf_conntrack_max 上限，并调低 udp_timeout_stream 保活时长。",
            kernelParamFix: "sysctl -w net.netfilter.nf_conntrack_max=1048576 && sysctl -w net.netfilter.nf_conntrack_udp_timeout_stream=60"
          });
        }
      }
    }

    // 3. UDP Socket Buffer 溢出
    const udpRcvBufErrors = metrics.get("net_snmp_udp_rcvbuferrors") || metrics.get("udp_rcv_buf_errors") || [];
    if (udpRcvBufErrors.length > 1) {
      const first = udpRcvBufErrors[0];
      const last = udpRcvBufErrors[udpRcvBufErrors.length - 1];
      const diff = last - first;
      if (diff > 0) {
        diagnoses.push({
          id: `udp-buffer-${nodeId}`,
          category: "udp_buffer",
          title: "内核 UDP 接收队列溢出 (RcvbufErrors 增长)",
          severity: diff > 100 ? "critical" : "warning",
          nodeId,
          evidence: `测试期间内核 UDP RcvbufErrors 增长了 ${diff} 次`,
          impact: "网关应用层读取套接字速度不及网卡收包速率，套接字缓冲区满导致操作系统直接丢包。",
          recommendation: "大幅增加 Linux 默认与最大套接字接收缓存 (rmem_max, rmem_default)。",
          kernelParamFix: "sysctl -w net.core.rmem_max=67108864 && sysctl -w net.core.rmem_default=16777216"
        });
      }
    }

    // 4. 内存耗尽与 Swap 严重缺页
    const swapUsedPct = metrics.get("memory_swap_used_pct") || [];
    const memUsedPct = metrics.get("memory_used_pct") || [];
    const peakSwap = swapUsedPct.length > 0 ? Math.max(...swapUsedPct) : 0;
    const peakMem = memUsedPct.length > 0 ? Math.max(...memUsedPct) : 0;

    if (peakMem >= 90 || (peakSwap > 10 && peakMem >= 80)) {
      diagnoses.push({
        id: `memory-swap-${nodeId}`,
        category: "memory_swap",
        title: "节点内存饱和并发生 Swap 换页",
        severity: peakMem >= 95 ? "critical" : "warning",
        nodeId,
        evidence: `物理内存使用率高达 ${peakMem.toFixed(1)}%，Swap 占用 ${peakSwap.toFixed(1)}%`,
        impact: "系统陷入页面换出与缺页异常中断，进程停顿，造成业务时延严重抖动与潜在 OOM Killer 杀进程风险。",
        recommendation: "降低单节点连接分配数量，增加宿主机物理内存，设置 vm.swappiness=0。",
        kernelParamFix: "sysctl -w vm.swappiness=0"
      });
    }

    // 5. 磁盘 IO 饱和导致应用停顿
    const diskUtil = metrics.get("disk_io_util_pct") || metrics.get("disk_util") || [];
    const peakDiskUtil = diskUtil.length > 0 ? Math.max(...diskUtil) : 0;
    if (peakDiskUtil >= 85 && hasHighLatencyOrErrors) {
      diagnoses.push({
        id: `disk-io-${nodeId}`,
        category: "io_saturation",
        title: "磁盘 I/O 饱和打满引发请求阻塞",
        severity: peakDiskUtil >= 95 ? "critical" : "warning",
        nodeId,
        evidence: `磁盘 IO 利用率高达 ${peakDiskUtil.toFixed(1)}% 且伴随应用请求延迟增加`,
        impact: "日志刷盘（Access Log/Debug 日志）或持久化阻塞了同步调用，拖慢全局事件循环。",
        recommendation: "调高应用日志级别减少同步写盘，将日志挂载到 tmpfs 内存盘或升级 NVMe SSD。",
        kernelParamFix: "mount -t tmpfs -o size=2G tmpfs /var/log/sdp-gateway"
      });
    }
  }

  return diagnoses;
}
