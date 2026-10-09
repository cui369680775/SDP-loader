import type { Agent } from "./managerClient";

// 生成客户端上下文 = 跑一次控制层 login + accessPolicy 的短任务。它必须落在
// 真正承担压测/客户端池的执行节点上：被测服务端（iperf3 server）和纯监控节点
// 既不该收到控制层任务，更不该为它们内联整份用户池。243 这类「被测服务 + 监控」
// 节点一旦被选中，登录任务会和 iperf3 server 抢资源，采样也会被污染。
export function isContextGenerationNode(agent: Agent, opts: { serverAgentId?: string; serverHost?: string }): boolean {
  const roles = agent.allowed_roles || [];
  if (roles.length > 0 && roles.every((role) => role === "monitor_collector")) return false;
  if (opts.serverAgentId && agent.id === opts.serverAgentId) return false;
  const host = String(opts.serverHost || "").trim();
  if (host) {
    const agentHost = agent.host || agent.base_url.replace(/^(?:reverse|https?):\/\//i, "").split(":")[0] || "";
    if (agentHost && agentHost === host) return false;
  }
  return true;
}

// WireGuard 客户端节点要用这份上下文建链，优先让它们执行登录；在线状态优先。
export function pickWireGuardContextAgent(
  agents: Agent[],
  opts: { wireGuardSelectedIds?: string[]; serverAgentId?: string; serverHost?: string }
): Agent | undefined {
  const candidates = agents.filter(
    (agent) => agent.status === "online" && agent.base_url && isContextGenerationNode(agent, opts)
  );
  const rank = (agent: Agent) =>
    ((opts.wireGuardSelectedIds || []).includes(agent.id) ? 0 : 2) + (agent.namespace_mode ? 0 : 1);
  return [...candidates].sort((a, b) => rank(a) - rank(b))[0];
}

// 上下文生成只需要 target 行账号：内联整份 20MB 用户池会把控制层任务的
// payload 放大到毫无必要的规模，也是「验收任务还在推 CSV」的根因。
export function sliceContextCsvContent(content: string, target: number): string {
  const lines = String(content || "").split(/\r?\n/).filter((line) => line.trim());
  const keep = Math.max(1, Math.floor(target) || 1) + 1;
  return lines.slice(0, keep).join("\n");
}