import type { MonitoringSnapshot, MonitoringSeries } from "./monitoringTypes";

export type MonitoringReadiness = {
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

export const CAPACITY_REQUIRED_MONITORING_METRICS = [
  "cpu_usage_pct",
  "disk_io_util_pct",
  "disk_read_MBps",
  "disk_write_MBps",
  "nf_conntrack_count"
] as const;

export type MonitoringMetricCoverage = {
  ready: boolean;
  missing: string[];
};

export function monitoringMetricCoverage(
  snapshot: MonitoringSnapshot | null,
  nodeIds: string[],
  requiredMetrics: readonly string[] = CAPACITY_REQUIRED_MONITORING_METRICS
): MonitoringMetricCoverage {
  if (!nodeIds.length) return { ready: true, missing: [] };
  const series = snapshot?.series || [];
  const byNode = new Map<string, MonitoringSeries[]>();
  for (const item of series) {
    const values = byNode.get(item.node_id) || [];
    values.push(item);
    byNode.set(item.node_id, values);
  }
  const missing: string[] = [];
  for (const nodeId of nodeIds) {
    for (const metric of requiredMetrics) {
      const hasValue = (byNode.get(nodeId) || []).some((item) =>
        item.metric === metric && item.points.some((point) => point.value !== null && Number.isFinite(Number(point.value)))
      );
      if (!hasValue) missing.push(`${nodeId}:${metric}`);
    }
  }
  return { ready: missing.length === 0, missing };
}

// 资源监控启用时，未选择监控节点应与执行前检查一致地阻断（未勾选「监控失败仍继续压测」时）或降级为警告。
export const monitoringReadiness = (
  enabled: boolean,
  continueOnFailure: boolean,
  selectedNodeCount: number
): MonitoringReadiness | null => {
  if (!enabled) return null;
  if (selectedNodeCount > 0) {
    return {
      level: "ok",
      domain: "资源监控",
      item: "监控节点",
      detail: `已选择 ${selectedNodeCount} 个被测服务节点，压测过程将关联资源曲线。`,
      action: "-"
    };
  }
  if (continueOnFailure) {
    return {
      level: "warn",
      domain: "资源监控",
      item: "监控节点",
      detail: "资源监控已启用但未选择监控节点，已勾选「监控失败仍继续压测」，本次不会启动资源监控。",
      action: "如需资源曲线，请勾选至少一个被测服务节点。"
    };
  }
  return {
    level: "block",
    domain: "资源监控",
    item: "监控节点",
    detail: "资源监控已启用，但没有选择任何监控节点。",
    action: "在资源监控区勾选至少一个被测服务节点，或勾选「监控失败仍继续压测」后再启动。"
  };
};
