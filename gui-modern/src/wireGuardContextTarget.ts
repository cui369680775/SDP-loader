import type { Agent } from "./managerClient";

// 生成客户端上下文 = 跑一次控制层 login + accessPolicy 的短任务。它必须落在
// 真正承担压测/客户端池的执行节点上：被测服务端（iperf3 server）和纯监控节点
// 既不该收到控制层任务，更不该为它们内联整份用户池。243 这类「被测服务 + 监控」
// 节点一旦被选中，登录任务会和 iperf3 server 抢资源，采样也会被污染。
// 上下文生成 = 跑一次控制层 login + accessPolicy 短任务，向测试环境配置的
// 控制器下发请求、拿回每用户 WireGuard 上下文。被测服务端（iperf3 server）
// 和纯监控节点（monitor_collector）不承载控制层任务，不应被选中。
export function isContextGenerationNode(agent: Agent): boolean {
  const roles = agent.allowed_roles || [];
  if (roles.length > 0 && roles.every((role) => role === "monitor_collector")) return false;
  return true;
}

function agentHost(agent: Agent): string {
  return String(agent.host || agent.base_url.replace(/^(?:reverse|https?):\/\//i, "").split(":")[0] || "").trim();
}

function isOnline(agent: Agent): boolean {
  return agent.status === "online" && Boolean(agent.base_url);
}

// 上下文生成必须发到测试环境里配置的那个控制器地址对应的节点——只有它才在
// 同一网络内、才能访问该环境的 SDP 控制器。不能从终端管理的在线节点里随意
// 挑选：那些节点可能根本不在这个环境里，访问不到目标控制器。
// 优先级：控制器地址匹配节点 > 显式选中的 WireGuard 客户端节点 > 任意在线节点。
export function pickWireGuardContextAgent(
  agents: Agent[],
  opts: { wireGuardSelectedIds?: string[]; controllerHost?: string; allAgents?: Agent[] }
): Agent | undefined {
  const ctrl = String(opts.controllerHost || "").trim();
  if (ctrl) {
    // 控制器地址匹配必须覆盖全部在线节点（allAgents），不能只在压测候选池里找。
    // 被测服务端经常同时被配置成 Categraf 监控节点（perftest-243 就是这种），
    // 在上游已经被 pressureTestAgents 过滤掉了；但它才是测试环境填写的控制器
    // 地址，控制层上下文任务必须发到它上面。之前只搜过滤后的候选池，匹配永远
    // 落空、回退到排序第一个在线节点（本例漂到 10.19.240.28 / v0.6.7）。
    const widePool = opts.allAgents && opts.allAgents.length ? opts.allAgents : agents;
    const onController = widePool.filter(isOnline).find((agent) => agentHost(agent) === ctrl);
    if (onController) return onController;
  }
  const candidates = agents.filter((agent) => isOnline(agent) && isContextGenerationNode(agent));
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
