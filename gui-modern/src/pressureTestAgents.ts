import type { Agent } from "./managerClient";
import type { MonitoringNodeConfig } from "./monitoringTypes";

// 承担 Categraf 采集的 Agent 默认不能同时发压：采集进程和压测客户端在同一台机器上
// 会互相抢 CPU/网卡，资源曲线描述的是混合负载，无法与纯发压数据横比。
// 但摸底测试需要更大的客户端池时，允许显式开启 allowCollectorAsLoadAgent，
// 此时采集端也进入发压候选池，界面上会标注“采集端”供报告区分口径。
export function categrafCollectorAgentIds(
  nodes: MonitoringNodeConfig[] | undefined,
  source: string,
  nodeSource: (node: MonitoringNodeConfig, globalSource: string) => string | undefined
): Set<string> {
  const ids = (nodes || [])
    .filter((node) => nodeSource(node, source) === "categraf")
    .map((node) => node.categraf_agent_id)
    .filter((agentId): agentId is string => Boolean(agentId));
  return new Set(ids);
}

export function resolvePressureTestAgents(
  agents: Agent[],
  collectorAgentIds: Set<string>,
  allowCollectorAsLoadAgent: boolean
): Agent[] {
  if (allowCollectorAsLoadAgent) return agents;
  return agents.filter((agent) => !collectorAgentIds.has(agent.id));
}
