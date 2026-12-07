import { beginDispatchProgress, endDispatchProgress } from "./dispatchProgress";

export interface Agent {
  id: string;
  label?: string;
  name?: string;
  display_name?: string;
  host?: string;
  agent_port: number;
  base_url: string;
  status: string;
  last_seen: string;
  /** Manager 自己托管的“本机”压测节点，不能部署/更新/删除。 */
  local?: boolean;
  last_error?: string;
  version?: string;
  bundle_revision?: string;
  bundle_built_at?: string;
  update_available?: boolean;
  bundle_mismatch?: boolean;
  bundle_mismatch_reason?: string;
  auth_configured?: boolean;
  iperf3_available?: boolean;
  iperf3_version?: string;
  iperf3_path?: string;
  iperf3_source?: string;
  iperf3_error?: string;
  pid?: number;
  os?: string;
  arch?: string;
  cpu_num?: number;
  goroutines?: number;
  uptime_sec?: number;
  mem_alloc_mb?: number;
  mem_sys_mb?: number;
  host_metrics?: { cpu_count?: number; cpu_model?: string; os_name?: string; os_version?: string; os_pretty_name?: string; kernel_release?: string; load_1?: number; memory_total_bytes?: number; memory_available_bytes?: number; memory_type?: string; memory_speed_mhz?: number; disk_total_bytes?: number; disk_devices?: Array<{ name?: string; size_bytes?: number; rotational?: boolean; model?: string; media_type?: string }>; fd_limit?: number; fd_used?: number; namespace_supported?: boolean };
  capacity?: { status?: "valid" | "degraded" | "invalid"; suggested_max_online_users?: number; headroom_users?: number; reasons?: string[] };
  agent_validity?: { status?: "valid" | "degraded" | "invalid"; suggested_max_online_users?: number; headroom_users?: number; reasons?: string[] };
  jobs_total?: number;
  jobs_running?: number;
  business_loader?: boolean;
  business_loader_path?: string;
  namespace_business_pool?: boolean;
  client_runtime?: string;
  wg_loader?: boolean;
  wg_loader_path?: string;
  mixed_journey?: boolean;
  real_business?: boolean;
  namespace_mode?: boolean;
  ip_cmd_path?: string;
  ip_cmd_error?: string;
  wg_cmd_path?: string;
  wg_cmd_error?: string;
  transport?: string;
  ssh_host?: string;
  ssh_port?: number;
  ssh_user?: string;
  ssh_auto_reconnect?: boolean;
  remote_agent_url?: string;
  capabilities?: string[];
  capability_status?: Record<string, { available?: boolean; path?: string; version?: string; error?: string; [key: string]: unknown }>;
  resource_categraf_managed?: boolean;
  categraf_available?: boolean;
  categraf_path?: string;
  categraf_error?: string;
  allowed_roles?: string[];
  labels?: Record<string, string>;
  session_id?: string;
  session_generation?: number;
}

export interface AgentUpdateResponse {
  job_id?: string;
  status?: string;
  command?: string;
  expected_version?: string;
  expected_bundle_revision?: string;
  manager_url?: string;
  message?: string;
  preflight?: string;
}

export interface SSHManagedAgentRequest {
  name?: string;
  host: string;
  port?: number;
  user: string;
  password?: string;
  private_key?: string;
  remote_agent_host?: string;
  remote_agent_port?: number;
  local_port?: number;
  install_dir?: string;
  auth_token?: string;
  ensure_agent?: boolean;
  upload_bundle?: boolean;
  auto_reconnect?: boolean;
}

export interface SSHManagedAgentResponse {
  ok?: boolean;
  agent?: Agent;
  tunnel_id?: string;
  local_port?: number;
  base_url?: string;
  remote_url?: string;
  logs?: string[];
  message?: string;
}

export type CategrafDeployment = {
  id: string;
  monitor_run_id: string;
  coordinator_agent_id: string;
  target_agent_id: string;
  node_id: string;
  remote_dir?: string;
  cleanup_on_stop: boolean;
  started_at?: string;
  status: string;
  error?: string;
  log_tail?: string;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

async function fetchWithContext(url: string, init: RequestInit = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = init.signal ? undefined : new AbortController();
  const timeout = controller ? globalThis.setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    return await fetch(url, controller ? { ...init, signal: controller.signal } : init);
  } catch (error) {
    if (controller?.signal.aborted) {
      throw new Error(`网络请求超时（${Math.round(timeoutMs / 1000)} 秒）：${url}`);
    }
    throw new Error(`网络请求失败：${url}。请确认 quic-agent-manager 已启动，且当前桌面端可访问。原始错误：${(error as Error).message}`);
  } finally {
    if (timeout) globalThis.clearTimeout(timeout);
  }
}

export function normalizeAgents(agents: Agent[]): Agent[] {
  const deduped = new Map<string, Agent>();
  for (const agent of agents) {
    const key = trimBaseUrl(agent.base_url || agent.id || "");
    if (!key) continue;
    const previous = deduped.get(key);
    if (!previous || agent.status === "online" || new Date(agent.last_seen || 0).getTime() > new Date(previous.last_seen || 0).getTime()) {
      deduped.set(key, agent);
    }
  }
  return [...deduped.values()];
}

export async function listAgents(managerBase: string): Promise<Agent[]> {
  const url = `${trimBaseUrl(managerBase)}/api/agent/list`;
  const resp = await fetchWithContext(url);
  if (!resp.ok) throw new Error(`Agent 列表获取失败: HTTP ${resp.status} | ${await resp.text()}`);
  const data = await resp.json();
  return normalizeAgents(data.agents || []);
}

export async function refreshAgents(managerBase: string): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/refresh`);
  if (!resp.ok) throw new Error(`Agent 状态刷新失败: HTTP ${resp.status} | ${await resp.text()}`);
}

// 反向隧道带宽有限，几 MB 的任务包下发要十几秒。给出可感知的"正在下发 X，
// 已等待 Ns"反馈，避免用户面对一个没有任何动静的按钮。
const DISPATCH_LABEL_BY_SUFFIX: Array<[string, string]> = [
  ["/api/run/start", "控制层任务"],
  ["/api/business/start", "业务层任务"],
  ["/api/mixed/start", "真实业务场景任务"],
  ["/api/wireguard/clients/start", "WireGuard 客户端任务"],
  ["/api/tunnel/iperf3/start", "隧道测速任务"],
  ["/api/tunnel/iperf3/server/start", "隧道服务端任务"],
  ["/api/monitor/runs/start", "资源监控任务"],
];

function dispatchLabelForPath(path: string) {
  const clean = path.split("?")[0] || path;
  return DISPATCH_LABEL_BY_SUFFIX.find(([suffix]) => clean.endsWith(suffix))?.[1] || "";
}

export async function proxyAgentRequest(managerBase: string, baseUrl: string, path: string, method = "GET", body?: unknown, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, requestId?: string): Promise<unknown> {
  const target = `${trimBaseUrl(baseUrl)}${path}`;
  const proxyUrl = `${trimBaseUrl(managerBase)}/api/agent/proxy`;
  // The idempotency key is forwarded to the Agent, which turns a retried job
  // start into the same job id instead of a second loader on the same target.
  const forwardedHeaders: Record<string, string> = body === undefined ? {} : { "Content-Type": "application/json" };
  if (requestId) forwardedHeaders["X-Request-Id"] = requestId;
  const serializedBody = body === undefined ? "" : JSON.stringify(body);
  // 只有真正下发任务的 POST 才计入进度，状态轮询/健康检查体积小且频繁，不该弹进度。
  const dispatchKey = method === "POST" && dispatchLabelForPath(path)
    ? beginDispatchProgress(dispatchLabelForPath(path), baseUrl, serializedBody.length)
    : "";
  let resp: Response;
  try {
    resp = await fetchWithContext(proxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_url: target,
        method,
        headers: forwardedHeaders,
        body: serializedBody
      })
    }, timeoutMs);
  } finally {
    endDispatchProgress(dispatchKey);
  }
  const text = await resp.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Keep raw text for non-JSON errors.
  }
  if (!resp.ok) {
    const detail = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    throw new Error(`节点请求失败：${target}，HTTP ${resp.status}，${detail}`);
  }
  return parsed;
}

export function explainAgentProxyError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error || "未知错误");
  if (/HTTP 401|agent token required or invalid/i.test(detail)) {
    return "Agent Token 校验失败：Manager 保存的 Token 与节点当前 Token 不一致。请在该节点“更多 -> 修改 Token”中录入当前 Token 后重试。";
  }
  if (/\/api\/wireguard\/clients\/start/i.test(detail) && /context input failed:\s*empty input/i.test(detail)) {
    return `${detail}（执行端过旧：该 Agent 不识别新版流式流水上线字段 scenario_content/csv_content，且未收到 context_content/context_path。请在终端管理将该 Agent 更新到最新版本后重试。）`;
  }
  return detail;
}

export async function registerAgent(managerBase: string, baseUrl: string, name: string, authToken = ""): Promise<void> {
  const normalized = trimBaseUrl(baseUrl.trim());
  const parsed = new URL(normalized);
  const defaultNameHost = parsed.hostname.replace(/^jmeter-/i, "") || "local";
  const displayName = name.trim() || `sdp-agent-${defaultNameHost}`;
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: `${parsed.hostname}:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}`,
      name: displayName,
      display_name: displayName,
      host: parsed.hostname,
      agent_port: Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)),
      base_url: normalized,
      auth_token: authToken.trim()
    })
  });
  if (!resp.ok) throw new Error(await resp.text());
}

export async function deleteAgentById(managerBase: string, id: string): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  });
  if (!resp.ok) throw new Error(await resp.text());
}

export type AgentUninstallResult = {
  ok: boolean;
  /** ssh = 走 Manager 保存的 SSH 凭据；self = 让 Agent 自己清理 */
  method: "ssh" | "self" | string;
  steps: string[];
  removed: string;
};

/**
 * 卸载远端 Agent：Manager 先清掉目标机上的服务、二进制、配置与 sdp-client-*
 * 命名空间，**成功后**才把记录从列表里移除；失败会保留记录以便重试。
 * 超时给到 90 秒：SSH 连接 + 脚本执行，失败后还要回退到 Agent 自清理。
 */
export async function uninstallAgent(managerBase: string, id: string): Promise<AgentUninstallResult> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/uninstall`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  }, 90_000);
  if (!resp.ok) throw new Error(await resp.text());
  return resp.json();
}


export async function renameAgent(managerBase: string, agent: Pick<Agent, "id" | "base_url">, displayName: string): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agent.id, base_url: agent.base_url, display_name: displayName.trim() })
  });
  if (!resp.ok) throw new Error(`Agent 名称保存失败: HTTP ${resp.status} | ${await resp.text()}`);
}

export async function updateAgent(managerBase: string, agent: Pick<Agent, "id" | "base_url">): Promise<AgentUpdateResponse> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 45_000);
  try {
    const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: agent.id, base_url: agent.base_url }),
      signal: controller.signal
    });
    const text = await resp.text();
    let parsed: AgentUpdateResponse = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { status: text };
    }
    if (!resp.ok) throw new Error(`Agent 更新失败: HTTP ${resp.status} | ${text}`);
    return parsed;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Agent 更新请求在 45 秒内未被 Manager 确认，请检查 Agent 诊断或重新执行更新。");
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export async function updateAgentAuthToken(managerBase: string, agent: Pick<Agent, "id" | "base_url">, authToken: string): Promise<{ ok?: boolean; message?: string }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/auth-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agent.id, base_url: agent.base_url, auth_token: authToken.trim() })
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Agent Token 更新失败: HTTP ${resp.status} | ${text}`);
  try {
    return JSON.parse(text) as { ok?: boolean; message?: string };
  } catch {
    return { ok: true, message: text };
  }
}

export async function resetReverseAgentCredential(managerBase: string, agentId: string): Promise<{ message?: string }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/reverse-credential/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agentId })
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`恢复反向连接失败: HTTP ${resp.status} | ${text}`);
  try {
    return JSON.parse(text) as { message?: string };
  } catch {
    return {};
  }
}

export async function updateAgentPolicy(managerBase: string, agentId: string, allowedRoles: string[], labels: Record<string, string>): Promise<Agent | undefined> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/policy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agentId, allowed_roles: allowedRoles, labels })
  });
  if (!resp.ok) throw new Error(`Agent 用途策略更新失败: HTTP ${resp.status} | ${await resp.text()}`);
  const data = await resp.json() as { agent?: Agent };
  return data.agent;
}

export async function deployOfficialCategraf(managerBase: string, payload: {
  coordinator_agent_id: string;
  monitor_run_id: string;
  receiver_url: string;
  target_agent_ids: string[];
  node_ids: Record<string, string>;
  install_dir?: string;
  cleanup_on_stop: boolean;
}): Promise<{ version: string; archive_sha256: string; deployments: CategrafDeployment[] }> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 105_000);
  try {
    const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/monitor/categraf/deploy`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: controller.signal
    });
    if (!resp.ok) throw new Error(`Categraf 部署失败: HTTP ${resp.status} | ${await resp.text()}`);
    return resp.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Categraf 部署等待超过 105 秒；请检查 Agent 反向通道、GitHub 下载连通性和目标节点磁盘空间");
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

export async function stopOfficialCategraf(managerBase: string, deploymentIds: string[], cleanup?: boolean): Promise<{ deployments: CategrafDeployment[] }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/monitor/categraf/stop`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deployment_ids: deploymentIds, cleanup })
  });
  if (!resp.ok) throw new Error(`Categraf 停止失败: HTTP ${resp.status} | ${await resp.text()}`);
  return resp.json();
}

export async function stopOfficialCategrafByRun(managerBase: string, monitorRunId: string, cleanup?: boolean): Promise<{ deployments: CategrafDeployment[] }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/monitor/categraf/stop-by-run`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ monitor_run_id: monitorRunId, cleanup })
  });
  if (!resp.ok) throw new Error(`Categraf 停止失败: HTTP ${resp.status} | ${await resp.text()}`);
  return resp.json();
}

export async function fetchOfficialCategrafStatus(managerBase: string, deploymentIds: string[]): Promise<{ deployments: CategrafDeployment[] }> {
  const query = deploymentIds.map((id) => `id=${encodeURIComponent(id)}`).join("&");
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/monitor/categraf/status?${query}`, { method: "GET" });
  if (!resp.ok) throw new Error(`Categraf 状态查询失败: HTTP ${resp.status} | ${await resp.text()}`);
  return resp.json();
}

export async function testSSHManagedAgent(managerBase: string, req: SSHManagedAgentRequest): Promise<{ ok?: boolean; output?: string }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/ssh/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req)
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`SSH 测试失败: HTTP ${resp.status} | ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return { ok: true, output: text };
  }
}

export async function connectSSHManagedAgent(managerBase: string, req: SSHManagedAgentRequest): Promise<SSHManagedAgentResponse> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/ssh/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req)
  });
  const text = await resp.text();
  if (!resp.ok) {
    try {
      const parsed = JSON.parse(text);
      const logs = Array.isArray(parsed.logs) ? parsed.logs.filter(Boolean).join("\n") : "";
      const detail = [parsed.error || text, logs].filter(Boolean).join("\n\n");
      throw new Error(`SSH 托管 Agent 连接失败: HTTP ${resp.status} | ${detail}`);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error(`SSH 托管 Agent 连接失败: HTTP ${resp.status} | ${text}`);
      }
      throw error;
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return { ok: true, message: text };
  }
}

export async function disconnectSSHManagedAgent(managerBase: string, agent: Pick<Agent, "id" | "base_url">): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/ssh/disconnect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agent.id, base_url: agent.base_url })
  });
  if (!resp.ok) throw new Error(`SSH 隧道断开失败: HTTP ${resp.status} | ${await resp.text()}`);
}

export async function ensureLocalAgent(managerBase: string): Promise<{ base_url?: string }> {
  const url = `${trimBaseUrl(managerBase)}/api/local-agent/ensure`;
  const resp = await fetchWithContext(url, { method: "POST" });
  if (!resp.ok) throw new Error(`本地 Agent 启动失败: ${await resp.text()}`);
  return resp.json();
}

export async function fetchBundleInfo(managerBase: string, listen?: string): Promise<{ curl_command?: string; secure_curl_command?: string; enrollment_token?: string; archive_url?: string; bundle_dir?: string }> {
  // listen lets the GUI regenerate the manual for hosts where 18080 is already
  // taken; the Manager appends the --listen override to the command.
  const listenArg = listen && listen.trim() ? `?listen=${encodeURIComponent(listen.trim())}` : "";
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/bundle/info${listenArg}`);
  if (!resp.ok) throw new Error(`安装命令获取失败: HTTP ${resp.status} | ${await resp.text()}`);
  return resp.json();
}

export async function openBundleFolder(managerBase: string): Promise<{ ok: boolean; path: string }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/bundle/open-folder`, { method: "POST" });
  if (!resp.ok) throw new Error(`打开安装包目录失败: HTTP ${resp.status}`);
  return resp.json();
}

export async function listManagerHistory<T = unknown>(managerBase: string): Promise<T[]> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/history/list`);
  if (!resp.ok) throw new Error(`历史任务获取失败: HTTP ${resp.status} | ${await resp.text()}`);
  const data = await resp.json();
  return Array.isArray(data.records) ? data.records : [];
}

export async function upsertManagerHistory(managerBase: string, record: unknown): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/history/upsert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(record)
  });
  if (!resp.ok) throw new Error(`历史任务保存失败: HTTP ${resp.status} | ${await resp.text()}`);
}

export async function deleteManagerHistory(managerBase: string, id: string): Promise<void> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/history/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  });
  if (!resp.ok) throw new Error(`历史任务删除失败: HTTP ${resp.status} | ${await resp.text()}`);
}
