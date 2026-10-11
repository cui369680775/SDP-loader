import type { AppModel, ScenarioModel } from "./types";
import type { Agent } from "./managerClient";
import type { TrendPoint } from "./runHistory";
import { effectiveControlScenarioSteps, type ControlLoadPhase } from "./scenarioBuilder";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";
import { splitConcurrency } from "./runJob";
import { defaultUnifiedLoadPlan, normalizeUnifiedLoadPlan, stageScenarioAssignments, type ScenarioAssignment } from "./loadModel";

export function agentVersionAtLeast(version: string, expected: string) {
  const parse = (value: string) => value.trim().replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const actualParts = parse(version);
  const expectedParts = parse(expected);
  const size = Math.max(actualParts.length, expectedParts.length);
  for (let index = 0; index < size; index += 1) {
    const actual = actualParts[index] || 0;
    const required = expectedParts[index] || 0;
    if (actual !== required) return actual > required;
  }
  return true;
}

export function agentVersionState(version?: string) {
  if (!version) return { status: "unknown", label: "版本未知", color: "orange" };
  if (agentVersionAtLeast(version, EXPECTED_AGENT_VERSION)) return { status: "latest", label: "已最新", color: "green" };
  return { status: "updatable", label: "可更新", color: "blue" };
}

export function agentUpdateState(agent: Pick<Agent, "version" | "update_available" | "bundle_mismatch">) {
  // 与 AppShellJmxV5Shared.agentUpdateState 保持同一判定顺序：修订不一致优先，
  // 同版本不同构建必须提示更新而不是"已最新"。
  if (agent.bundle_mismatch) return { status: "stale_build", label: "构建过旧", color: "gold" };
  if (agentVersionAtLeast(agent.version || "", EXPECTED_AGENT_VERSION)) return { status: "latest", label: "已最新", color: "green" };
  if (agent.update_available) return { status: "updatable", label: "需更新", color: "gold" };
  return agentVersionState(agent.version);
}

export function agentBuildRevisionLabel(agent: Pick<Agent, "bundle_revision" | "bundle_built_at">) {
  const revision = String(agent.bundle_revision || "").trim();
  if (!revision) return "构建修订未知";
  const builtAt = String(agent.bundle_built_at || "").trim();
  return `构建 ${revision.slice(0, 8)}${builtAt ? ` | ${builtAt}` : ""}`;
}

// 更新轮询要跟住「同一个」Agent，但它在重装过程中可能换掉身份：Manager 的
// reconcileReverseIdentity 会把旧记录迁到新 id，base_url 随之变成 reverse://<新 id>。
// 只按 id/base_url 匹配时，新 Agent 明明已经在线且已是最新版本，这里却一条都找不到，
// 轮询只会一路走到超时。回退只在同一台机器 + 同一显示名的唯一候选上生效。
export function resolveTrackedAgent(original: Agent, list: Agent[]): Agent | undefined {
  const exact = list.find((item) => item.id === original.id || item.base_url === original.base_url);
  const host = String(original.host || "").trim();
  const displayName = String(original.display_name || "").trim();
  const siblings = host
    ? list.filter((item) => String(item.host || "").trim() === host && String(item.display_name || "").trim() === displayName)
    : [];
  if (!exact) return siblings.length === 1 ? siblings[0] : undefined;
  if (!list.some((item) => item.id === original.id) || exact.status === "online") return exact;
  // 旧记录还在但已离线，而同机同名的新身份在线：那才是更新后真正回来的那一个。
  const online = siblings.filter((item) => item.status === "online");
  return online.length === 1 ? online[0] : exact;
}

export function hasRealBusinessAgentCapability(agent: Pick<Agent, "version" | "mixed_journey" | "real_business">) {
  return agent.version === EXPECTED_AGENT_VERSION && agent.mixed_journey === true && agent.real_business === true;
}

export function validateWireGuardContextContent(content: string): string | null {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const seenPrivate = new Map<string, number>();
  const seenPublic = new Map<string, number>();
  for (let i = 0; i < lines.length; i += 1) {
    let item: any;
    try {
      item = JSON.parse(lines[i]);
    } catch {
      return `user_contexts.jsonl 第 ${i + 1} 行不是有效 JSON`;
    }
    const privateKey = String(item?.wireguard?.private_key || item?.control?.wireguard_private_key || item?.control?.private_key || "").trim();
    const publicKey = String(item?.wireguard?.public_key || item?.control?.wireguard_public_key || item?.control?.public_key || "").trim();
    if (privateKey) {
      const prev = seenPrivate.get(privateKey);
      if (prev) return `user_contexts.jsonl 第 ${i + 1} 行 private_key 与第 ${prev} 行重复，请使用最新控制层任务刷新上下文缓存`;
      seenPrivate.set(privateKey, i + 1);
    }
    if (publicKey) {
      const prev = seenPublic.get(publicKey);
      if (prev) return `user_contexts.jsonl 第 ${i + 1} 行 public_key 与第 ${prev} 行重复，请使用最新控制层任务刷新上下文缓存`;
      seenPublic.set(publicKey, i + 1);
    }
  }
  return null;
}

export type WireGuardContextStats = {
  rows: number;
  uniquePrivateKeys: number;
  uniquePublicKeys: number;
  allowedIpCount: number;
  allowedIps: string[];
  firstAllowedIps: string[];
};

function wireGuardValue(item: any, keys: string[]): any {
  for (const key of keys) {
    const value = item?.wireguard?.[key] ?? item?.control?.[key] ?? item?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

export function splitWireGuardAllowedIps(value: any): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

export function splitWireGuardContextLines(content: string): string[] {
  return content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function mergeWireGuardContextContents(contents: string[]) {
  const lines: string[] = [];
  const seenPrivateKeys = new Set<string>();
  const seenPublicKeys = new Set<string>();
  let duplicatePrivateKeys = 0;
  let duplicatePublicKeys = 0;
  let skippedRows = 0;
  for (const content of contents) {
    for (const line of splitWireGuardContextLines(content)) {
      try {
        const item = JSON.parse(line);
        const privateKey = String(wireGuardValue(item, ["private_key", "wireguard_private_key"])).trim();
        const publicKey = String(wireGuardValue(item, ["public_key", "wireguard_public_key"])).trim();
        const duplicatePrivate = Boolean(privateKey && seenPrivateKeys.has(privateKey));
        const duplicatePublic = Boolean(publicKey && seenPublicKeys.has(publicKey));
        if (duplicatePrivate || duplicatePublic) {
          skippedRows += 1;
          if (duplicatePrivate) duplicatePrivateKeys += 1;
          if (duplicatePublic) duplicatePublicKeys += 1;
          continue;
        }
        if (privateKey) seenPrivateKeys.add(privateKey);
        if (publicKey) seenPublicKeys.add(publicKey);
      } catch {
        // Keep malformed records so the existing validation can identify the source line.
      }
      lines.push(line);
    }
  }
  return {
    content: lines.length ? `${lines.join("\n")}\n` : "",
    skippedRows,
    duplicatePrivateKeys,
    duplicatePublicKeys
  };
}

export function sliceWireGuardContextContent(content: string, start: number, count: number): string {
  const lines = splitWireGuardContextLines(content);
  const selected = lines.slice(Math.max(0, start), Math.max(0, start) + Math.max(0, count));
  return selected.length ? `${selected.join("\n")}\n` : "";
}

export function summarizeWireGuardContextContent(content: string): WireGuardContextStats {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const privateKeys = new Set<string>();
  const publicKeys = new Set<string>();
  const allowedIps = new Set<string>();
  for (const line of lines) {
    try {
      const item = JSON.parse(line);
      const privateKey = String(wireGuardValue(item, ["private_key", "wireguard_private_key"])).trim();
      const publicKey = String(wireGuardValue(item, ["public_key", "wireguard_public_key"])).trim();
      if (privateKey) privateKeys.add(privateKey);
      if (publicKey) publicKeys.add(publicKey);
      splitWireGuardAllowedIps(wireGuardValue(item, ["allowed_ips", "wireguard_allowed_ips", "wg_allowed_ips", "allowIps"])).forEach((ip) => allowedIps.add(ip));
    } catch {
      // Validation reports malformed lines before start; stats simply skips them.
    }
  }
  return {
    rows: lines.length,
    uniquePrivateKeys: privateKeys.size,
    uniquePublicKeys: publicKeys.size,
    allowedIpCount: allowedIps.size,
    allowedIps: Array.from(allowedIps),
    firstAllowedIps: Array.from(allowedIps).slice(0, 8)
  };
}

export function extractBusinessTargetHosts(content: string): string[] {
  const hosts = new Set<string>();
  if (!content) return [];
  try {
    const parsed = JSON.parse(content);
    for (const item of Array.isArray(parsed?.interfaces) ? parsed.interfaces : []) {
      const url = String(item?.url || "").trim();
      if (!url) continue;
      try {
        const host = new URL(url).hostname.trim();
        if (host) hosts.add(host);
      } catch {
        const match = url.match(/^(?:https?:\/\/)?([^/:?#\s]+)/i);
        if (match?.[1]) hosts.add(match[1].trim());
      }
    }
  } catch {
    return [];
  }
  return Array.from(hosts);
}

export function normalizeWireGuardAllowedIp(value: string): string {
  return String(value || "").trim().split("/")[0];
}

export function parseObjectText(text: string, fieldName: string): Record<string, any> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${fieldName} 必须是 JSON 对象`);
    }
    return parsed as Record<string, any>;
  } catch (error) {
    throw new Error(`${fieldName} JSON 格式错误: ${(error as Error).message}`);
  }
}

export function safeUrlHostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i += 1;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((item) => item.trim().replace(/^\uFEFF/, ""));
}

function percentileValue(values: number[], percentile: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1));
  return sorted[index] || 0;
}

export function parseControlTimelineCsv(content: string, bucketSec = 5, summary?: any): TrendPoint[] {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const atIndex = headers.indexOf("at");
  const successIndex = headers.indexOf("success");
  const latencyIndex = headers.indexOf("latency_ms");
  if (atIndex < 0 || successIndex < 0 || latencyIndex < 0) return [];
  const bucketMs = Math.max(1, bucketSec) * 1000;
  const stages = Array.isArray(summary?.load_stages) ? summary.load_stages.map((row: any) => ({ name: String(row?.name || row?.phase || "").trim(), durationSec: Math.max(0, Number(row?.duration_sec ?? row?.durationSec ?? 0)), concurrency: Math.max(0, Number(row?.concurrency ?? 0)) })).filter((row: any) => row.concurrency > 0) : [];
  const runtimeTimeline = Array.isArray(summary?.runtime_timeline) ? summary.runtime_timeline
    .map((item: any) => ({ at: new Date(item?.at || item?.At || 0).getTime(), target: Number(item?.target ?? item?.Target ?? 0) }))
    .filter((item: any) => Number.isFinite(item.at) && item.target >= 0)
    .sort((a: any, b: any) => a.at - b.at) : [];
  const buckets = new Map<number, { samples: number; success: number; fail: number; latencies: number[] }>();
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const ts = new Date(cols[atIndex] || "").getTime();
    if (!Number.isFinite(ts)) continue;
    const bucket = Math.floor(ts / bucketMs) * bucketMs;
    const item = buckets.get(bucket) || { samples: 0, success: 0, fail: 0, latencies: [] };
    const ok = String(cols[successIndex] || "").toLowerCase() === "true";
    const latency = Number(cols[latencyIndex] || 0);
    item.samples += 1;
    if (ok) item.success += 1;
    else item.fail += 1;
    if (ok && Number.isFinite(latency) && latency >= 0) item.latencies.push(latency);
    buckets.set(bucket, item);
  }
  const sortedBuckets = [...buckets.entries()].sort((a, b) => a[0] - b[0]);
  const firstBucket = sortedBuckets[0]?.[0] ?? 0;
  return sortedBuckets.map(([bucket, item]) => {
    const avgMs = item.latencies.length ? item.latencies.reduce((acc, value) => acc + value, 0) / item.latencies.length : 0;
    const elapsedSec = Math.max(0, (bucket - firstBucket) / 1000);
    let cursorSec = 0;
    const stage = stages.find((row: any) => { const duration = Math.max(0, Number(row.durationSec || 0)); const matched = duration === 0 || elapsedSec < cursorSec + duration; cursorSec += duration; return matched; }) || stages[stages.length - 1];
    const runtimePoint = runtimeTimeline.reduce((current: any, point: any) => point.at <= bucket ? point : current, null);
    return {
      at: new Date(bucket).toISOString(),
      phase: stage?.name || undefined,
      concurrency: runtimePoint ? runtimePoint.target : stage?.concurrency || undefined,
      samples: item.samples,
      success: item.success,
      fail: item.fail,
      tps: Number((item.samples / Math.max(1, bucketSec)).toFixed(2)),
      avgMs: Number(avgMs.toFixed(2)),
      p95: percentileValue(item.latencies, 95),
      p99: percentileValue(item.latencies, 99),
      latencyPercentilesHidden: item.success < 20
    };
  });
}

export function mergeControlTrendSeries(series: TrendPoint[][]): TrendPoint[] {
  const buckets = new Map<string, { samples: number; success: number; fail: number; tps: number; concurrency: number; avgWeighted: number; p95: number; p99: number; hidden: boolean }>();
  for (const points of series) {
    for (const point of points) {
      const item = buckets.get(point.at) || { samples: 0, success: 0, fail: 0, tps: 0, concurrency: 0, avgWeighted: 0, p95: 0, p99: 0, hidden: false };
      item.samples += Number(point.samples || 0);
      item.success += Number(point.success || 0);
      item.fail += Number(point.fail || 0);
      item.tps += Number(point.tps || 0);
      item.concurrency += Number(point.concurrency || 0);
      item.avgWeighted += Number(point.avgMs || 0) * Number(point.samples || 0);
      item.p95 = Math.max(item.p95, Number(point.p95 || 0));
      item.p99 = Math.max(item.p99, Number(point.p99 || 0));
      item.hidden = Boolean(item.hidden || point.latencyPercentilesHidden);
      buckets.set(point.at, item);
    }
  }
  return [...buckets.entries()].sort((a, b) => new Date(a[0]).getTime() - new Date(b[0]).getTime()).map(([at, item]) => ({
    at,
    samples: item.samples,
    success: item.success,
    fail: item.fail,
    tps: Number(item.tps.toFixed(2)),
    concurrency: item.concurrency > 0 ? item.concurrency : undefined,
    avgMs: item.samples > 0 ? Number((item.avgWeighted / item.samples).toFixed(2)) : 0,
    p95: item.p95,
    p99: item.p99,
    latencyPercentilesHidden: item.hidden
  }));
}

export function inspectCsvContent(content: string, requiredFields: string[]) {
  const lines = String(content || "").split(/\r?\n/).filter((line) => line.trim());
  const headers = lines.length ? parseCsvLine(lines[0]) : [];
  const firstRow = lines.length > 1 ? parseCsvLine(lines[1]) : [];
  const headerSet = new Set(headers.map((header) => header.toLowerCase()));
  const requiredSet = new Set(requiredFields.map((field) => field.toLowerCase()));
  const missing = requiredFields.filter((field) => !headerSet.has(field.toLowerCase()));
  const emptyInFirstRow = headers.filter((header, index) => requiredSet.has(header.toLowerCase()) && !String(firstRow[index] || "").trim());
  return {
    headers,
    rowCount: Math.max(0, lines.length - 1),
    missing,
    emptyInFirstRow
  };
}

export type CsvShardInfo = {
  content: string;
  rowCount: number;
  startRow: number;
  endRow: number;
  firstUser: string;
  lastUser: string;
};

function csvUsernameFromLine(headerLine: string, rowLine: string): string {
  const headers = parseCsvLine(headerLine).map((item) => item.trim().toLowerCase());
  const cols = parseCsvLine(rowLine);
  const usernameIndex = headers.findIndex((item) => ["username", "user", "account", "loginname", "login_name"].includes(item));
  const fallbackIndex = usernameIndex >= 0 ? usernameIndex : 0;
  return String(cols[fallbackIndex] || "").trim();
}

export function buildCsvContentShards(content: string, weights: number[]): CsvShardInfo[] {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim());
  if (lines.length < 2 || !weights.length) return [];
  const header = lines[0];
  const rows = lines.slice(1);
  const allocations = splitConcurrency(rows.length, weights.map((item) => Math.max(0, Number(item || 0))));
  let offset = 0;
  return weights.map((_, index) => {
    const take = Math.max(0, allocations[index] || 0);
    const shardRows = rows.slice(offset, offset + take);
    const startRow = shardRows.length ? offset + 1 : 0;
    const endRow = shardRows.length ? offset + shardRows.length : 0;
    offset += take;
    return {
      content: shardRows.length ? [header, ...shardRows].join("\n") : "",
      rowCount: shardRows.length,
      startRow,
      endRow,
      firstUser: shardRows.length ? csvUsernameFromLine(header, shardRows[0]) : "",
      lastUser: shardRows.length ? csvUsernameFromLine(header, shardRows[shardRows.length - 1]) : ""
    };
  });
}

// Streaming onboarding is opt-in via scenarioId/scenarioContent only. forceEnable
// alone must keep the context path so capacity/tunnel never send empty context.
export function resolveWireGuardStartMode(override?: { scenarioId?: string; scenarioContent?: string }) {
  const explicitScenarioId = String(override?.scenarioId || "").trim();
  const explicitScenarioContent = String(override?.scenarioContent || "").trim();
  const wantsStreaming = Boolean(explicitScenarioId || explicitScenarioContent);
  return { explicitScenarioId, explicitScenarioContent, wantsStreaming };
}

export function normalizeWireGuardContextContentInput(content: unknown): string {
  const text = String(content || "");
  return text.trim() ? text : "";
}

// Cached user_contexts.jsonl works for the pool start when it is present and long
// enough for the requested clients. Freshness is opt-in (maxAgeMs): the context
// carries the refreshToken plus the accessPolicy key material, so an online client
// that keeps renewing its token proves the credentials are still usable even when
// the cache itself is older than any fixed window.
export function isWireGuardContextUsable(options: {
  content: unknown;
  updatedAt?: string;
  requiredRows: number;
  maxAgeMs?: number;
  nowMs?: number;
}): boolean {
  const content = normalizeWireGuardContextContentInput(options.content);
  if (!content) return false;
  const requiredRows = Math.max(1, Math.floor(Number(options.requiredRows) || 0));
  if (summarizeWireGuardContextContent(content).rows < requiredRows) return false;
  if (options.maxAgeMs === undefined || !Number.isFinite(Number(options.maxAgeMs))) return true;
  const updatedAtMs = Date.parse(String(options.updatedAt || "").trim());
  if (!Number.isFinite(updatedAtMs)) return false;
  const ageMs = (options.nowMs ?? Date.now()) - updatedAtMs;
  return ageMs >= 0 && ageMs <= Number(options.maxAgeMs);
}

export type WireGuardPoolStartMode = "context" | "streaming" | "blocked";

// Acceptance pool start source: keep the batch-generated context path while it
// still works, otherwise fall back to streaming onboarding through a control
// scenario, and only report blocked when neither source can create the pool.
// 客户端池是独立可配的复用资源：验收的在线目标/连接目标只决定"要多少就绪",
// 不决定池子多大。池子比目标小时只补差额(增量扩容),已有客户端一个都不动;
// 池子够大时直接复用;池子不可用(没勾复用/没有就绪客户端)才整池重建。
export type PoolTopUpPlan = {
	mode: "reuse" | "topup" | "rebuild";
	existingClients: number;
	missingClients: number;
};
export function resolvePoolTopUpPlan(options: {
	reuseExistingPool: boolean;
	poolJobCount: number;
	existingClients: number;
	readyClients: number;
	targetClients: number;
}): PoolTopUpPlan {
	const target = Math.max(1, Math.floor(Number(options.targetClients) || 1));
	const existing = Math.max(0, Math.floor(Number(options.existingClients) || 0));
	const ready = Math.max(0, Math.floor(Number(options.readyClients) || 0));
	const hasPool = options.poolJobCount > 0 && existing > 0;
	// 池子规模够就直接复用：个别客户端掉线是验收口径要判定的事，不该触发重建。
	if (options.reuseExistingPool && hasPool && existing >= target) {
		return { mode: "reuse", existingClients: existing, missingClients: 0 };
	}
	// 池子还活着但不够大时只补差额;全灭的池子重建比往里补更干净。
	if (options.reuseExistingPool && hasPool && ready > 0 && existing < target) {
		return { mode: "topup", existingClients: existing, missingClients: target - existing };
	}
	return { mode: "rebuild", existingClients: existing, missingClients: target };
}

// buildStreamingOnboardingCsv pads the onboarding CSV up to requiredRows by
// cycling the available users and suffixing devId with the row ordinal, so a
// top-up that needs more rows than the pool consumed stays deterministic:
// row N of the padded CSV is the same user no matter which round built it.
/**
 * 「应用到执行配置」前的环境校验：名称/地址不能为空，端口必须落在 1-65535。
 * 以前 70000 这类非法端口能一路写进执行配置，压测启动后才失败，页面全程无提示。
 */
export function validateEnvironmentForApply(env: { name?: string; controllerHost?: string; controllerPort?: number }): string {
  if (!String(env.name || "").trim()) return "环境名称不能为空";
  if (!String(env.controllerHost || "").trim()) return "控制层地址（IP 或域名）不能为空";
  const port = Number(env.controllerPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return `控制层端口必须在 1-65535 之间（当前 ${Number.isFinite(port) ? port : "空"}）`;
  return "";
}

export function buildStreamingOnboardingCsv(csv: string, requiredRows: number): string {
	const lines = String(csv || "").split(/\r?\n/).filter((line) => line.trim());
	const headerLine = lines[0] || "username,password";
	const dataLines = lines.slice(1);
	if (dataLines.length === 0 || dataLines.length >= requiredRows) return String(csv || "");
	const headers = headerLine.split(",").map((h) => h.trim());
	let devIdIdx = headers.indexOf("devId");
	if (devIdIdx === -1) devIdIdx = headers.indexOf("dev_id");
	const newLines: string[] = [];
	for (let i = 0; i < requiredRows; i++) {
		const cols = dataLines[i % dataLines.length].split(",");
		if (devIdIdx !== -1) {
			cols[devIdIdx] = `${cols[devIdIdx] || "dev"}_${i + 1}`;
		}
		newLines.push(cols.join(","));
	}
	if (devIdIdx === -1) {
		return `${headerLine},devId\n` + newLines.map((line, idx) => `${line},dev_${idx + 1}`).join("\n") + "\n";
	}
	return `${headerLine}\n` + newLines.join("\n") + "\n";
}

export type WireGuardContextCsvInput = {
  content: string;
  path: string;
  displayName: string;
  source: "uploaded" | "path" | "fallback";
  rows: number;
};

// 客户端上下文生成需要少量账号登录控制层。以前路径模式下 content 为空就直接
// 丢弃路径、改用「环境默认账号」合成两列 CSV，并以原 CSV 名内联下发——Agent 会把
// 这份合成数据按同名写回共享 cache，覆盖真实的设备 CSV（且同账号多行只靠 devId
// 区分）。这里改为：路径模式按路径下发，只有既无内容又无路径时才用默认账号兜底。
export function resolveWireGuardContextCsvInput(options: {
  overrideCsv?: string;
  content: string;
  path: string;
  displayName: string;
  target: number;
  fallbackUser: string;
  fallbackPass: string;
}): WireGuardContextCsvInput {
  const override = String(options.overrideCsv || "").trim();
  if (override) {
    const rows = override.split(/\r?\n/).filter((line) => line.trim()).length - 1;
    return { content: override, path: "", displayName: "acceptance_account.csv", source: "uploaded", rows: Math.max(0, rows) };
  }
  const content = String(options.content || "");
  const path = String(options.path || "").trim();
  const displayName = String(options.displayName || "").trim();
  const target = Math.max(1, options.target);
  if (!content.trim() && !path) {
    const generated = "username,password\n" + options.fallbackUser + "," + options.fallbackPass + "\n";
    const padded = buildStreamingOnboardingCsv(generated, target);
    const rows = padded.split(/\r?\n/).filter((line) => line.trim()).length - 1;
    return { content: padded, path: "", displayName: "auto_user.csv", source: "fallback", rows: Math.max(0, rows) };
  }
  if (!content.trim()) {
    // Path mode: the Agent reads and slices the file itself. Never inline
    // synthetic content under the device CSV name.
    return { content: "", path, displayName, source: "path", rows: 0 };
  }
  const dataLines = content.split(/\r?\n/).filter((line) => line.trim()).slice(1);
  if (dataLines.length > 0 && dataLines.length < target) {
    const padded = buildStreamingOnboardingCsv(content, target);
    const rows = padded.split(/\r?\n/).filter((line) => line.trim()).length - 1;
    return { content: padded, path: "", displayName, source: "uploaded", rows: Math.max(0, rows) };
  }
  return { content, path: "", displayName, source: "uploaded", rows: Math.max(0, dataLines.length) };
}

// 验收路径在「账号不在池里」时会补一行账号覆盖上下文生成 CSV。但路径模式下
// GUI 侧本来就没有 CSV 内容，不能据此认为账号缺失——否则会用只有两列的合成
// CSV 覆盖真实设备数据，登录被风控拒绝（biz_1112B0201 请求参数校验错误）。
export function shouldOverrideContextAccount(options: {
  effectiveUsername?: string;
  content?: string;
  path?: string;
}): boolean {
  const user = String(options.effectiveUsername || "").trim();
  if (!user) return false;
  if (String(options.path || "").trim()) return false;
  const content = String(options.content || "");
  return !content.trim() || !content.includes(user);
}

export function resolveWireGuardPoolStartMode(options: {
  contextUsable: boolean;
  streamingScenarioId?: string;
}): WireGuardPoolStartMode {
  if (options.contextUsable) return "context";
  return String(options.streamingScenarioId || "").trim() ? "streaming" : "blocked";
}

// 手动建池的流式兜底场景选择，与验收页 streamingFallbackScenario 同规则：
// 只有“按用户/devId生成”公钥策略可以流式上线；优先取配置的上下文场景，
// 其次按顺序找第一个含 accessPolicy 步骤的场景；找不到返回空串表示不可流式。
export function pickWireGuardStreamingScenarioId(options: {
  scenarios: ScenarioModel[];
  preferredId?: string;
  keyStrategy?: string;
}): string {
  if ((options.keyStrategy || "per_user") !== "per_user") return "";
  const candidates: ScenarioModel[] = [];
  const preferredId = String(options.preferredId || "").trim();
  const preferred = preferredId ? options.scenarios.find((scenario) => scenario.id === preferredId) : undefined;
  if (preferred) candidates.push(preferred);
  for (const scenario of options.scenarios) {
    if (!candidates.some((candidate) => candidate.id === scenario.id)) candidates.push(scenario);
  }
  const found = candidates.find((scenario) =>
    effectiveControlScenarioSteps(scenario).some((step) => step.templateId === "accessPolicy" || step.alias === "accessPolicy")
  );
  return found ? found.id : "";
}
