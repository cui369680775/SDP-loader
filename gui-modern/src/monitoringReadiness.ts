export type MonitoringReadiness = {
  level: "ok" | "warn" | "block";
  domain: string;
  item: string;
  detail: string;
  action: string;
};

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
