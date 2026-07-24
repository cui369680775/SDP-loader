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
  last_error?: string;
  version?: string;
  bundle_revision?: string;
  bundle_built_at?: string;
  update_available?: boolean;
  auth_token?: string;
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
  jobs_total?: number;
  jobs_running?: number;
  business_loader?: boolean;
  business_loader_path?: string;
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
}

export interface AgentUpdateResponse {
  job_id?: string;
  status?: string;
  command?: string;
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

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

async function fetchWithContext(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new Error(`网络请求失败：${url}。请确认 quic-agent-manager 已启动，且当前桌面端可访问。原始错误：${(error as Error).message}`);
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

export async function proxyAgentRequest(managerBase: string, baseUrl: string, path: string, method = "GET", body?: unknown): Promise<unknown> {
  const target = `${trimBaseUrl(baseUrl)}${path}`;
  const proxyUrl = `${trimBaseUrl(managerBase)}/api/agent/proxy`;
  const resp = await fetchWithContext(proxyUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      target_url: target,
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? "" : JSON.stringify(body)
    })
  });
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

export async function registerAgent(managerBase: string, baseUrl: string, name: string, authToken = ""): Promise<void> {
  const normalized = trimBaseUrl(baseUrl.trim());
  const parsed = new URL(normalized);
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/agent/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: `${parsed.hostname}:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}`,
      name: name.trim() || parsed.hostname,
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
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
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
      throw new Error("Agent 更新请求在 12 秒内未被 Manager 确认，请检查 Agent 诊断或重新执行更新。");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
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

export async function fetchBundleInfo(managerBase: string): Promise<{ curl_command?: string; secure_curl_command?: string }> {
  const resp = await fetchWithContext(`${trimBaseUrl(managerBase)}/api/bundle/info`);
  if (!resp.ok) throw new Error(`安装命令获取失败: HTTP ${resp.status} | ${await resp.text()}`);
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
