import type { Agent } from "./managerClient";
import type { AppModel } from "./types";
import { agentHostName } from "./AppShellJmxV5Shared";

// Agent 重装/重连后 id 会变（agt-xxxx 是每次安装生成的新 id），而 GUI 持久化的配置里
// 还留着旧 id。Select 找不到匹配 option 时会直接把原始 id 文本显示出来（agt-xxxx），
// 看起来就像"节点名丢了"。这里在每次拿到最新 agent 列表后，把配置里已经不存在的
// agent id 清掉，让选择回到占位提示、可以重新挑选，避免展示陈旧 id。
const AGENT_ID_FIELDS = [
  "seedData.agentId",
  "tunnel.serverAgentId"
] as const;

function readField(model: AppModel, path: string): unknown {
  return path.split(".").reduce<any>((acc, key) => (acc == null ? acc : acc[key]), model);
}

function writeField(model: AppModel, path: string, value: unknown): AppModel {
  const next: any = { ...model };
  const keys = path.split(".");
  let cursor = next;
  for (let i = 0; i < keys.length - 1; i += 1) {
    cursor[keys[i]] = { ...(cursor[keys[i]] || {}) };
    cursor = cursor[keys[i]];
  }
  cursor[keys[keys.length - 1]] = value;
  return next;
}

export function reconcileAgentSelection(model: AppModel, agents: Agent[]): AppModel {
  // 列表为空多半是拉取失败，此时不动配置，避免误清
  if (!Array.isArray(agents) || agents.length === 0) return model;
  const valid = new Set(agents.map((agent) => agent.id).filter(Boolean));
  let next = model;
  for (const path of AGENT_ID_FIELDS) {
    const current = readField(next, path);
    if (typeof current === "string" && current && !valid.has(current)) {
      next = writeField(next, path, "");
    }
  }
  const idArrayFields = [
    "run.selectedAgentIds",
    "wireguardClientSim.selectedAgentIds",
    "tunnel.clientAgentIds"
  ] as const;
  for (const path of idArrayFields) {
    const current = readField(next, path);
    if (!Array.isArray(current)) continue;
    const kept = current.filter((id) => !id || valid.has(id));
    if (kept.length !== current.length) {
      next = writeField(next, path, kept);
    }
  }
  const coordinator = readField(next, "monitoring.coordinatorAgentId");
  if (typeof coordinator === "string" && coordinator && !valid.has(coordinator)) {
    next = writeField(next, "monitoring.coordinatorAgentId", "");
  }
  const targetAgentIds = readField(next, "monitoring.categrafTargetAgentIds");
  if (Array.isArray(targetAgentIds)) {
    const kept = targetAgentIds.filter((id) => !id || valid.has(id));
    if (kept.length !== targetAgentIds.length) {
      next = writeField(next, "monitoring.categrafTargetAgentIds", kept);
    }
  }
  const nodes = readField(next, "monitoring.nodes");
  if (Array.isArray(nodes)) {
    let nodesChanged = false;
    const keptNodes = nodes.map((node: any) => {
      const boundId = String(node?.categraf_agent_id || "").trim();
      if (boundId && !valid.has(boundId)) {
        nodesChanged = true;
        return { ...node, categraf_agent_id: "" };
      }
      if (boundId) {
        const agent = agents.find((item) => item.id === boundId);
        const nodeHost = String(node?.node_id || "").trim();
        if (agent && nodeHost && !nodeHostMatchesAgent(nodeHost, agent)) {
          nodesChanged = true;
          return { ...node, categraf_agent_id: "" };
        }
      }
      return node;
    });
    if (nodesChanged) {
      next = writeField(next, "monitoring.nodes", keptNodes);
    }
  }
  return next;
}

// node_id is either a routable address or an opaque label ("node-1", "103").
// Only addresses are compared: a short label like "103" must never be treated
// as a mismatch, or every hand-written node would silently unbind (and the
// collector set would then swallow the load agents again).
function nodeHostMatchesAgent(nodeId: string, agent: Agent): boolean {
  if (!isAddressLike(nodeId)) return true;
  const host = String(agentHostName(agent) || "").trim();
  if (!host) return true;
  return nodeId === host;
}

function isAddressLike(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  if (value.includes(":")) return true;
  // Hostnames need a dot; bare words/numbers are labels, not addresses.
  return /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value);
}

// 供 UI 做提示去重：把"这次对账清掉了哪些字段、原本是什么 id"编码成一个签名。
// 同一个签名重复出现说明还是同一批失效 id 在被反复写回（例如旧页面/旧配置回灌），
// 提示只需要弹一次；签名变了才弹新提示，并顺手把 id 暴露给用户便于定位。
export function describeClearedAgentSelections(before: AppModel, after: AppModel): string[] {
  if (before === after) return [];
  const cleared: string[] = [];
  const fields = [...AGENT_ID_FIELDS, "monitoring.coordinatorAgentId"] as const;
  for (const path of fields) {
    const prev = readField(before, path);
    const next = readField(after, path);
    if (typeof prev === "string" && prev && !next) {
      cleared.push(`${path}:${prev}`);
    }
  }
  const arrayFields = [
    "run.selectedAgentIds",
    "wireguardClientSim.selectedAgentIds",
    "tunnel.clientAgentIds",
    "monitoring.categrafTargetAgentIds"
  ] as const;
  for (const path of arrayFields) {
    const prev = readField(before, path);
    const next = readField(after, path);
    if (!Array.isArray(prev) || !Array.isArray(next)) continue;
    const removed = prev.filter((id) => typeof id === "string" && id && !next.includes(id));
    for (const id of removed) {
      cleared.push(`${path}:${id}`);
    }
  }
  return cleared.sort();
}
