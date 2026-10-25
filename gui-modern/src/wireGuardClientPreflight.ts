// Start-time preflight for the WireGuard client pool.
//
// startWireGuardClients() interleaved six guards with planning and network
// calls, so the only way to know what an operator would see was to read 190
// lines. Each guard has its own message and its own recovery action, and the
// order is user-visible:
//
//   - "no Agent selected" has to come before "this Agent is not ready",
//     otherwise an empty selection produces a wall of per-Agent warnings.
//   - the weight guard only applies to a multi-Agent start that is not an
//     override start, and it sums over the Agents that actually take clients.
//     The acceptance flow passes explicit agent ids and splits evenly, so a
//     half-filled weight table must not block it.
//   - the streaming version guard runs last, because "streaming" is only
//     decided after the context fallback has been resolved.
//
// The three pieces are exported separately because they run at three different
// points in that flow: targets first (needed to decide the context mode), the
// split after that, the version guard once streaming is known.

import { planWireGuardClients, type WireGuardClientAllocation } from "./wireGuardClientPlan";

export type WireGuardPreflightAgent = {
  id: string;
  status?: string;
  name?: string;
  host?: string;
  base_url?: string;
  version?: string;
  namespace_mode?: boolean;
  capability_status?: { wireguard_namespace?: { error?: string } };
};

export type WireGuardPreflightOk<T> = { ok: true } & T;
export type WireGuardPreflightFailure = { ok: false; error: string };
export type WireGuardPreflightResult<T> = WireGuardPreflightOk<T> | WireGuardPreflightFailure;

export type WireGuardTargetInput<A extends WireGuardPreflightAgent = WireGuardPreflightAgent> = {
  /** model.wireguardClientSim.enabled, already resolved against forceEnable. */
  enabled: boolean;
  /** model.run.remoteEnabled */
  remoteEnabled: boolean;
  /** override.selectedAgentIds — wins over both selection sources. */
  overrideAgentIds?: string[];
  /** Ids ticked on the WireGuard panel. */
  selectedAgentIds: string[];
  /** model.run.selectedAgentIds, used when the panel selects nothing. */
  fallbackAgentIds: string[];
  agents: A[];
  labelFor: (agent: A) => string;
};

/**
 * Guards 1-4: is the pool usable at all, and which online Agents get clients.
 */
export function resolveWireGuardStartTargets<A extends WireGuardPreflightAgent = WireGuardPreflightAgent>(
  input: WireGuardTargetInput<A>
): WireGuardPreflightResult<{ targets: A[] }> {
  if (!input.enabled) {
    return { ok: false, error: "请先启用 WireGuard 客户端验证配置" };
  }
  if (!input.remoteEnabled) {
    return { ok: false, error: "WireGuard 客户端创建需要远程 Linux Agent，请先开启远程模式并选择 Agent" };
  }
  const effectiveAgentIds = input.overrideAgentIds?.length
    ? input.overrideAgentIds
    : (input.selectedAgentIds.length ? input.selectedAgentIds : input.fallbackAgentIds);
  const targets = (input.agents || []).filter(
    (agent) => effectiveAgentIds.includes(agent.id) && agent.status === "online"
  );
  if (!targets.length) {
    return { ok: false, error: "WireGuard 客户端创建需要至少选择 1 个在线 Linux Agent" };
  }
  const notReady = targets.filter((agent) => !agent.namespace_mode);
  if (notReady.length) {
    return {
      ok: false,
      error: notReady
        .map((agent) => `${input.labelFor(agent)} 多WG未就绪：${agent.capability_status?.wireguard_namespace?.error || "请在终端管理检测 WireGuard 命令、内核模块与权限"}`)
        .join("；")
    };
  }
  return { ok: true, targets };
}

export type WireGuardSplitInput<A extends WireGuardPreflightAgent = WireGuardPreflightAgent> = {
  targets: A[];
  clientCount: number;
  /** True when the caller passed explicit agent ids (acceptance flow). */
  overrideStart: boolean;
  weights: Record<string, number>;
  clampPercent: (value: number) => number;
  labelFor: (agent: A) => string;
};

export type WireGuardSplit<A extends WireGuardPreflightAgent = WireGuardPreflightAgent> = {
  /** Effective client total, at least 1. */
  clientCount: number;
  /** Agents that will actually receive clients (one client each at minimum). */
  activeTargets: A[];
  plan: Array<WireGuardClientAllocation & { agent: A }>;
  /** True when a multi-Agent start fell back to an even split. */
  evenSplit: boolean;
};

/**
 * Guards 5-6 plus the split itself: how many clients land on which Agent.
 */
export function planWireGuardStartSplit<A extends WireGuardPreflightAgent = WireGuardPreflightAgent>(
  input: WireGuardSplitInput<A>
): WireGuardPreflightResult<WireGuardSplit<A>> {
  const clientCount = Math.max(1, Number(input.clientCount || 1));
  // One client per Agent at most: extra Agents are dropped rather than listed
  // with a zero count.
  const activeTargets = (input.targets || []).slice(0, Math.max(1, clientCount));
  // The guard sums over the *participating* Agents, not over everything that is
  // still ticked. With 3 Agents selected and room for 2 clients, the third
  // Agent's weight never takes part, so requiring the whole selection to add up
  // to 100 would refuse a start that is perfectly well defined. (This is the
  // behaviour the inline code had; an appeal to "the panel shows 100%" is not a
  // reason to change it.)
  if (activeTargets.length > 1 && !input.overrideStart) {
    const clamped = activeTargets.map((agent) => input.clampPercent(input.weights[agent.id] || 0));
    const weightTotal = clamped.reduce((sum, weight) => sum + weight, 0);
    if (weightTotal !== 100 || clamped.some((weight) => weight <= 0)) {
      return { ok: false, error: "多 Agent 创建客户端池时，请在客户端池中配置分配比例，要求选中 Agent 权重均大于 0 且合计 100%" };
    }
  }
  const plan = planWireGuardClients({
    agents: activeTargets,
    clientCount,
    // An override start ignores the weight table on purpose.
    weights: input.overrideStart ? {} : input.weights,
    labelFor: input.labelFor,
    clampPercent: input.clampPercent
  });
  if (!plan.length) {
    return { ok: false, error: "客户端专项需要至少一个在线 Agent" };
  }
  const evenSplit = activeTargets.length > 1 && plan.every((row) => row.weight === 1);
  return { ok: true, clientCount, activeTargets, plan, evenSplit };
}

export type WireGuardVersionInput<A extends WireGuardPreflightAgent = WireGuardPreflightAgent> = {
  targets: A[];
  streaming: boolean;
  expectedAgentVersion: string;
  versionAtLeast: (actual: string, expected: string) => boolean;
  labelFor: (agent: A) => string;
};

/**
 * Guard 7: streaming onboarding needs an Agent new enough to accept inline
 * context. An old Agent answers "context input failed: empty input", which
 * reads as a pool failure rather than a version problem, so it is refused here.
 */
export function assertWireGuardAgentsVersion<A extends WireGuardPreflightAgent = WireGuardPreflightAgent>(
  input: WireGuardVersionInput<A>
): WireGuardPreflightResult<{}> {
  if (!input.streaming) return { ok: true };
  const outdated = (input.targets || []).filter(
    (agent) => !input.versionAtLeast(String(agent.version || ""), input.expectedAgentVersion)
  );
  if (!outdated.length) return { ok: true };
  return {
    ok: false,
    error: `流式流水上线需要 Agent ${input.expectedAgentVersion} 及以上版本，当前 ${outdated.map((agent) => `${input.labelFor(agent)}=版本${agent.version || "未知"}`).join("、")} 过旧会报 context input failed: empty input。请先在终端管理更新 Agent 后重试。`
  };
}
