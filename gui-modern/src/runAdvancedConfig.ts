import type { RunConfig } from "./types";

/**
 * 控制层压测的高级稳定性开关。
 *
 * 默认值刻意保持"不限流、不重试、不克隆账号、不拆分传输"：
 * - RPS 默认 0 表示不限速，避免默认值改变容量测量的口径；
 * - 重试默认关闭，避免把瞬时错误从失败率里抹掉；
 * - 账号克隆默认 1，一个物理账号只对应一个逻辑身份；
 * - 客户端资源保护阈值默认 0（只采样、不记告警事件）。
 *
 * 需要抑制登录风暴、隔离单个降级 QUIC 连接或复用账号时，再由用户在界面上显式打开。
 */
export const DEFAULT_RUN_ADVANCED = {
  identityCloneLimit: 1,
  globalRps: 0,
  loginRps: 0,
  logoutRps: 0,
  refreshRps: 0,
  transientRetryAttempts: 0,
  transientRetryBackoffMs: 250,
  clientGuardMaxHeapMb: 0,
  clientGuardMaxGoroutines: 0,
  perWorkerTransport: false
} as const;

type AdvancedRunFields = Pick<
  RunConfig,
  | "identityCloneLimit"
  | "globalRps"
  | "loginRps"
  | "logoutRps"
  | "refreshRps"
  | "transientRetryAttempts"
  | "transientRetryBackoffMs"
  | "clientGuardMaxHeapMb"
  | "clientGuardMaxGoroutines"
  | "perWorkerTransport"
>;

const nonNegativeInt = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

export function normalizedRunAdvanced(run: Partial<AdvancedRunFields> | undefined | null): {
  identityCloneLimit: number;
  globalRps: number;
  loginRps: number;
  logoutRps: number;
  refreshRps: number;
  transientRetryAttempts: number;
  transientRetryBackoffMs: number;
  clientGuardMaxHeapMb: number;
  clientGuardMaxGoroutines: number;
  perWorkerTransport: boolean;
} {
  const source = run || {};
  return {
    identityCloneLimit: Math.max(1, nonNegativeInt(source.identityCloneLimit) || 1),
    globalRps: nonNegativeInt(source.globalRps),
    loginRps: nonNegativeInt(source.loginRps),
    logoutRps: nonNegativeInt(source.logoutRps),
    refreshRps: nonNegativeInt(source.refreshRps),
    transientRetryAttempts: nonNegativeInt(source.transientRetryAttempts),
    transientRetryBackoffMs: source.transientRetryBackoffMs === undefined
      ? DEFAULT_RUN_ADVANCED.transientRetryBackoffMs
      : nonNegativeInt(source.transientRetryBackoffMs),
    clientGuardMaxHeapMb: nonNegativeInt(source.clientGuardMaxHeapMb),
    clientGuardMaxGoroutines: nonNegativeInt(source.clientGuardMaxGoroutines),
    perWorkerTransport: Boolean(source.perWorkerTransport)
  };
}

/** 映射为 Agent `/api/run/start` 的 snake_case 请求字段。 */
export function controlRunAdvancedPayload(run: Partial<AdvancedRunFields> | undefined | null): Record<string, unknown> {
  const v = normalizedRunAdvanced(run);
  return {
    identity_clone_limit: v.identityCloneLimit,
    global_rps: v.globalRps,
    login_rps: v.loginRps,
    logout_rps: v.logoutRps,
    refresh_rps: v.refreshRps,
    transient_retry_attempts: v.transientRetryAttempts,
    transient_retry_backoff: `${v.transientRetryBackoffMs}ms`,
    client_guard_max_heap_mb: v.clientGuardMaxHeapMb,
    client_guard_max_goroutines: v.clientGuardMaxGoroutines,
    per_worker_transport: v.perWorkerTransport
  };
}

/** 映射为 scenario.generated.json 的 camelCase 字段（loader 的 ScenarioFileConfig）。 */
export function controlRunAdvancedScenarioFields(run: Partial<AdvancedRunFields> | undefined | null): Record<string, unknown> {
  const v = normalizedRunAdvanced(run);
  return {
    identityCloneLimit: v.identityCloneLimit,
    globalRps: v.globalRps,
    loginRps: v.loginRps,
    logoutRps: v.logoutRps,
    refreshRps: v.refreshRps,
    transientRetryAttempts: v.transientRetryAttempts,
    transientRetryBackoff: `${v.transientRetryBackoffMs}ms`,
    clientGuardMaxHeapMb: v.clientGuardMaxHeapMb,
    clientGuardMaxGoroutines: v.clientGuardMaxGoroutines,
    perWorkerTransport: v.perWorkerTransport
  };
}
