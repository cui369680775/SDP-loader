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

// A semantic version is not sufficient to confirm an Agent update: release
// versions may remain unchanged while bundle contents change. If the Manager
// supplies a revision, require the running Agent to report that exact revision.
// Without an expected revision there is no reliable evidence to report success.
export function agentUpdateConfirmed(
  agent: Pick<Agent, "status" | "version" | "bundle_revision"> | undefined,
  expectedVersion: string,
  expectedBundleRevision: string | undefined
) {
  // Stored version fields survive a restart/offline interval. Only health from
  // the new live process is evidence that the installed binary is running.
  if (!agent || agent.status !== "online" || !agentVersionAtLeast(agent.version || "", expectedVersion)) return false;
  const expectedRevision = String(expectedBundleRevision || "").trim();
  return Boolean(expectedRevision) && String(agent.bundle_revision || "").trim() === expectedRevision;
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

export type WireGuardAuthorizedApp = {
	name: string;
	host: string;
	port: number;
	url: string;
};

// The SDP access policy hands every session an appList: the applications this
// account is actually allowed to reach through the tunnel. It is a
// host:port whitelist, not just a route list -- a host can sit inside
// AllowedIPs and still be unreachable because its port was never published as
// an application. Readiness checks that only look at AllowedIPs therefore
// report "ready" for a target the gateway will silently drop.
//
// The list arrives as the control plane's Go map rendering
// (map[list:[map[... names:xxx ... params:[http://h:p/] ...]]]), so pull the
// URLs out of the params/releaseAddress values instead of parsing the map.
export function extractWireGuardAuthorizedApps(content: string): WireGuardAuthorizedApp[] {
	const lines = splitWireGuardContextLines(content);
	const apps: WireGuardAuthorizedApp[] = [];
	const seen = new Set<string>();
	for (const line of lines) {
		let item: any;
		try {
			item = JSON.parse(line);
		} catch {
			continue;
		}
		const raw = String(wireGuardValue(item, ["appList", "app_list"]) || "").trim();
		if (!raw) continue;
		const nameByUrl = new Map<string, string>();
		// "names:<label> ... params:[<urls>]" pairs a display name with its URLs.
		for (const match of raw.matchAll(/names:([^\s\]]+)[^\]]*?(?:params|releaseAddress):\[([^\]]*)\]/g)) {
			const name = String(match[1] || "").trim();
			for (const url of String(match[2] || "").match(/https?:\/\/[^\s,\]]+/g) || []) {
				nameByUrl.set(url.replace(/\/+$/, ""), name);
			}
		}
		for (const url of raw.match(/https?:\/\/[^\s,\]]+/g) || []) {
			const clean = url.replace(/\/+$/, "");
			let parsed: URL;
			try {
				parsed = new URL(clean);
			} catch {
				continue;
			}
			const port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
			const key = `${parsed.hostname}:${port}`;
			if (seen.has(key)) continue;
			seen.add(key);
			apps.push({ name: nameByUrl.get(clean) || "", host: parsed.hostname, port, url: clean });
		}
	}
	return apps;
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

export type CsvRowWindow = {
  startRow: number;
  endRow: number;
  rowCount: number;
};

export function countCsvDataRows(content: string): number {
  const lines = String(content || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter((line) => line.trim());
  return Math.max(0, lines.length - 1);
}

// buildCsvRowWindows returns one 0-based inclusive data-row window per weight.
// Multi-agent dispatches must use these so two Agents cannot lease the same
// account: the SDP server keeps one session per account, so a duplicate login
// from a second Agent invalidates the first session and every follow-up step
// (accessPolicy/getDistributeServer) fails with "登录过期".
export function buildCsvRowWindows(totalRows: number, weights: number[]): CsvRowWindow[] {
  const total = Math.max(0, Math.floor(Number(totalRows) || 0));
  if (!total || !weights.length) return [];
  const allocations = splitConcurrency(total, weights.map((item) => Math.max(0, Number(item || 0))));
  let offset = 0;
  return allocations.map((take) => {
    const rowCount = Math.max(0, take);
    const startRow = offset;
    const endRow = rowCount > 0 ? offset + rowCount - 1 : -1;
    offset += rowCount;
    return { startRow, endRow, rowCount };
  });
}

// buildCsvDemandWindows hands each target only the data rows it will actually
// lease: a duration-based loader takes at most its peak concurrency of distinct
// accounts, so slicing the whole pool proportionally (buildCsvRowWindows) is
// unnecessary and unsafe. An uploaded pool may list more rows than the SDP
// environment really has accounts; the extra tail rows then land entirely in
// the last targets' windows and every request from those Agents fails with
// "用户不存在". Sizing windows by demand keeps all targets inside the head of
// the pool while still giving every target a disjoint 0-based inclusive range.
// If the pool cannot even cover the total demand, fall back to the proportional
// split so the caller's existing "CSV 数据不足" validation reports it.
export function buildCsvDemandWindows(totalRows: number, demands: number[]): CsvRowWindow[] {
  const total = Math.max(0, Math.floor(Number(totalRows) || 0));
  if (!total || !demands.length) return [];
  const wanted = demands.map((item) => Math.max(0, Math.ceil(Number(item) || 0)));
  const need = wanted.reduce((sum, item) => sum + item, 0);
  if (need <= 0) return [];
  if (need > total) return buildCsvRowWindows(total, wanted);
  let offset = 0;
  return wanted.map((rowCount) => {
    const startRow = offset;
    const endRow = rowCount > 0 ? offset + rowCount - 1 : -1;
    offset += rowCount;
    return { startRow, endRow, rowCount };
  });
}

// buildCsvJobWindows assigns one data-row window per dispatched loader job.
// A control-layer job is a (scenario x Agent) pair and every job starts its own
// loader process, so windows must be disjoint per job, not merely per Agent:
// two scenarios enabled on the same Agent used to share that Agent's window and
// both leased accounts from its first row, logging the same account in twice
// ("登录过期"). A single job keeps the legacy whole-pool window; two or more
// jobs each receive only the rows their own peak concurrency will lease,
// carved from the head of the pool. Falls back to the proportional split when
// the pool cannot cover the summed demand, which the caller's existing
// "CSV 用户数据不足" validation rejects.
export function buildCsvJobWindows(totalRows: number, peaks: number[]): CsvRowWindow[] {
  const total = Math.max(0, Math.floor(Number(totalRows) || 0));
  if (!total || !peaks.length) return [];
  if (peaks.length === 1) return buildCsvRowWindows(total, [1]);
  return buildCsvDemandWindows(total, peaks.map((peak) => Math.max(1, Math.ceil(Number(peak) || 0))));
}

// Streaming onboarding is opt-in via scenarioId/scenarioContent only. forceEnable
// alone must keep the context path so capacity/tunnel never send empty context.
export function resolveWireGuardStartMode(override?: { scenarioId?: string; scenarioContent?: string }) {
  const explicitScenarioId = String(override?.scenarioId || "").trim();
  const explicitScenarioContent = String(override?.scenarioContent || "").trim();
  const wantsStreaming = Boolean(explicitScenarioId || explicitScenarioContent);
  return { explicitScenarioId, explicitScenarioContent, wantsStreaming };
}

function normalizeWireGuardContextListValue(value: any): string {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean).join(",");
  if (typeof value === "string") {
    const text = value.trim();
    if (text.startsWith("[")) {
      try {
        return JSON.parse(text).map((item: any) => String(item).trim()).filter(Boolean).join(",");
      } catch {
        return text;
      }
    }
  }
  return "";
}

export function normalizeWireGuardContextContentInput(content: unknown): string {
  const text = String(content || "");
  if (!text.trim()) return "";
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed);
      const wg = item?.wireguard && typeof item.wireguard === "object" ? item.wireguard : null;
      if (wg) {
        for (const [key, value] of Object.entries(wg)) {
          if (["dns", "wireguard_dns", "wg_dns", "dnsServers"].includes(key)) {
            const normalized = normalizeWireGuardContextListValue(value);
            if (normalized) wg[key] = normalized;
          }
        }
      }
      out.push(JSON.stringify(item));
    } catch {
      out.push(trimmed);
    }
  }
  return out.join("\n") + (out.length ? "\n" : "");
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
// 池子够大时直接复用;池子不可用(没勾复用/没有存活池)才整池重建。
export type PoolTopUpPlan = {
	mode: "reuse" | "topup" | "rebuild";
	existingClients: number;
	missingClients: number;
};

// 池规模与参与数是两个独立概念：池是可跨任务复用的可用客户端列表，参与数是本次
// 实际派去跑压的客户端数。参与数大于池规模时不能把参与数压回池规模（那会让
// 目标跑不起来），而应把池增量扩容到参与数，再由这些隧道客户端执行任务。
export function resolvePoolTargetClients(input: {
	poolSize?: number;
	participantClients?: number;
}): number {
	const poolSize = Math.max(1, Math.floor(Number(input.poolSize) || 1));
	const participants = Math.max(1, Math.floor(Number(input.participantClients) || 1));
	return Math.max(poolSize, participants);
}

// 增量扩容会从 contextEnd 之后切走 missing 行用户。偏移如果不跟着前移，下一次
// 扩容会重新切同一段用户，把池里已经在线的账号再认证一遍；控制层按用户/devId
// 派生 WireGuard 私钥，于是必然报 "duplicates private_key"，池卡住、页面随后失败。
// Agent 池元数据里的 context_end 是权威值，只在它缺失时才退回本地推进。
export function advanceWireGuardContextEnd(input: {
	currentContextEnd: number;
	addedClients: number;
	agentContextEnd?: number;
}): number {
	const current = Math.max(0, Math.floor(Number(input.currentContextEnd) || 0));
	const added = Math.max(0, Math.floor(Number(input.addedClients) || 0));
	const authoritative = Math.max(0, Math.floor(Number(input.agentContextEnd) || 0));
	// 游标只能前进。状态轮询里的 pool_meta 常常还是本次扩容之前的旧快照，
	// 直接采信它等于把偏移倒回去，下一次扩容又会切到已占用的用户行——这正是
	// "duplicates private_key" 卡池的成因。因此取"本地已推进"和"Agent 元数据"
	// 中更大的那个：既不会回退，也能在 Agent 推进更多时跟上。
	return Math.max(current + added, authoritative);
}

export function resolvePoolTopUpPlan(options: {
	reuseExistingPool: boolean;
	poolJobCount: number;
	existingClients: number;
	readyClients: number;
	targetClients: number;
}): PoolTopUpPlan {
	const target = Math.max(1, Math.floor(Number(options.targetClients) || 1));
	const existing = Math.max(0, Math.floor(Number(options.existingClients) || 0));
	const hasPool = options.poolJobCount > 0 && existing > 0;
	// 池子规模够就直接复用：个别客户端掉线是验收口径要判定的事，不该触发重建。
	if (options.reuseExistingPool && hasPool && existing >= target) {
		return { mode: "reuse", existingClients: existing, missingClients: 0 };
	}
	// ready_clients 只是健康轮询的即时快照；发现出来的池已经保证 alive_clients > 0，
	// 轮询延迟导致 ready 暂时为 0 时仍必须复用或增量扩容，不能整池重建。
	if (options.reuseExistingPool && hasPool && existing < target) {
		return { mode: "topup", existingClients: existing, missingClients: target - existing };
	}
	return { mode: "rebuild", existingClients: existing, missingClients: target };
}

export function planWireGuardPoolAllocation(input: {
  targetClients: number;
  agents: Array<{ id: string; weight?: number }>;
  pools: Array<{ agentId: string; jobId: string; clients: number; usableClients?: number; contextEnd?: number }>;
}) {
  const weights = input.agents.map((agent) => Math.max(0, Number(agent.weight) || 0));
  const allocations = splitConcurrency(Math.max(1, input.targetClients), weights.some(Boolean) ? weights : weights.map(() => 1));
  // Legacy sharded pools stored local cursors; reserve at least their combined size.
  let nextRow = Math.max(input.pools.reduce((sum, pool) => sum + pool.clients, 0), ...input.pools.map((pool) => Number(pool.contextEnd) || 0), 0);
  return input.agents.map((agent, index) => {
    const pools = input.pools.filter((pool) => pool.agentId === agent.id);
    const primary = pools.slice().sort((a, b) => b.clients - a.clients)[0];
    const existingClients = pools.reduce((sum, pool) => sum + Math.max(0, pool.usableClients ?? pool.clients), 0);
    const requestedClients = allocations[index] || 0;
    const missingClients = Math.max(0, requestedClients - existingClients);
    const csvStartRow = nextRow;
    nextRow += missingClients;
    return { agentId: agent.id, jobId: primary?.jobId, existingClients, requestedClients, missingClients, poolTargetClients: (primary?.clients || 0) + missingClients, csvStartRow, contextEnd: nextRow };
  });
}

export function wireGuardPoolUsableClients(
  job: { jobId: string; plannedClients?: number; summary?: { created_clients?: number; ready_clients?: number } },
  healthRows: Array<{ key: string; ready?: boolean }>
): number | undefined {
  const rows = healthRows.filter((row) => row.key.startsWith(`${job.jobId}-`));
  const count = Math.max(Number(job.summary?.created_clients || 0), Number(job.plannedClients || 0));
  if (rows.length === count && count > 0) return rows.filter((row) => row.ready).length;
  return typeof job.summary?.ready_clients === "number" ? Math.max(0, job.summary.ready_clients) : undefined;
}

export function allocateTunnelServerPorts(port: number, additional: number[] | undefined, agents: number): number[] {
  const ports = [port, ...(additional || [])];
  if (ports.some((value) => !Number.isInteger(value) || value < 1 || value > 65535) || new Set(ports).size !== ports.length) {
    throw new Error("iperf3 服务端口必须在 1-65535 范围内且不能重复");
  }
  if (ports.length < agents) {
    throw new Error(`${agents} 个执行端同时进行吞吐测试需要 ${agents} 个独立的 iperf3 服务端口；请配置并授权附加服务端口，同一端口无法同时承接多个 iperf3 测试`);
  }
  return ports.slice(0, agents);
}

export function allocateWireGuardParticipants(
  targetClients: number,
  jobs: Array<{ agentId: string; jobId: string; plannedClients?: number; summary?: any }>,
  agentIds: string[],
  weights: Record<string, number>
): number[] {
  const plans = planWireGuardPoolAllocation({
    targetClients,
    agents: agentIds.map((id) => ({ id, weight: weights[id] })),
    pools: jobs.map((job) => ({ agentId: job.agentId, jobId: job.jobId, clients: Number(job.summary?.created_clients || job.plannedClients || 0) }))
  });
  const allocations = jobs.map(() => 0);
  for (const plan of plans) {
    const indices = jobs.map((job, index) => job.agentId === plan.agentId ? index : -1).filter((index) => index >= 0);
    const ready = indices.map((index) => Math.max(0, Number(jobs[index].summary?.ready_clients || 0)));
    if (ready.reduce((sum, count) => sum + count, 0) < plan.requestedClients) {
      throw new Error(`Agent ${plan.agentId} 就绪客户端不足，需要 ${plan.requestedClients}，当前 ${ready.reduce((sum, count) => sum + count, 0)}`);
    }
    const shares = splitConcurrency(plan.requestedClients || 1, ready);
    indices.forEach((index, position) => { allocations[index] = plan.requestedClients > 0 ? shares[position] || 0 : 0; });
  }
  return allocations;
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
