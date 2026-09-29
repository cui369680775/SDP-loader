import type { AIAnalysisReport, AIAnalysisResponse } from "./analysisReport";
import type { SuspiciousPoint } from "./suspiciousPoints";

const DEFAULT_TIMEOUT_MS = 30_000;
const ANALYSIS_TIMEOUT_MS = 300_000;

export type LLMConfig = {
  base_url: string;
  api_key?: string;
  model: string;
  timeout_sec?: number;
  max_tokens?: number;
  temperature?: number;
  json_mode?: boolean;
  /** false（默认）= 发送前脱敏；true = 原样发送（仅建议内网端点） */
  keep_sensitive?: boolean;
  /** true = 日志内容完全不发送 */
  hide_logs?: boolean;
};

export type LLMConfigResponse = {
  config: LLMConfig;
  api_key_set?: boolean;
  configured?: boolean;
};

export type AnalysisRunPayload = {
  record_id?: string;
  record?: unknown;
  suspicious_points?: SuspiciousPoint[];
  max_chars?: number;
  extra_notes?: string;
};

async function request<T>(managerBase: string, path: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${managerBase.replace(/\/+$/, "")}${path}`, { ...init, signal: controller.signal });
    const text = await resp.text();
    if (!resp.ok) {
      let message = `HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(text);
        if (parsed?.error) message = String(parsed.error);
      } catch {
        if (text) message = text.slice(0, 300);
      }
      throw new Error(message);
    }
    return JSON.parse(text) as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`网络请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchLLMConfig(managerBase: string): Promise<LLMConfigResponse> {
  return request<LLMConfigResponse>(managerBase, "/api/analysis/config");
}

export function saveLLMConfig(managerBase: string, config: LLMConfig): Promise<LLMConfigResponse & { ok?: boolean }> {
  return request(managerBase, "/api/analysis/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });
}

export async function testLLMConnection(managerBase: string): Promise<{ ok?: boolean; message?: string; model?: string; models?: string[] }> {
  return request(managerBase, "/api/analysis/test", { method: "POST" }, 60_000);
}

export function runAIAnalysis(managerBase: string, payload: AnalysisRunPayload): Promise<AIAnalysisResponse> {
  return request<AIAnalysisResponse>(
    managerBase,
    "/api/analysis/llm",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    ANALYSIS_TIMEOUT_MS
  );
}

// ---- Phase 4: authorized deep-dive loop ----

export type DiagAction = {
  tool: string;
  summary: string;
  command: string;
  args?: Record<string, unknown>;
  reason: string;
  risk: string;
  target: string;
};

export type DiagResponse = {
  status: "pending_authorization" | "done";
  session_id?: string;
  action?: DiagAction;
  iterations: number;
  record_id?: string;
  report?: AIAnalysisReport;
  model?: string;
  evidence_keys?: string[];
  omitted_sections?: string[];
  knowledge_docs?: string[];
  truncated?: boolean;
  warnings?: string[];
  analyzed_at?: string;
  attempts?: number;
};

export function startDiagAnalysis(managerBase: string, payload: AnalysisRunPayload): Promise<DiagResponse> {
  return request<DiagResponse>(
    managerBase,
    "/api/analysis/diag/start",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    ANALYSIS_TIMEOUT_MS
  );
}

export function authorizeDiagAction(managerBase: string, sessionId: string, approve: boolean): Promise<DiagResponse> {
  return request<DiagResponse>(
    managerBase,
    "/api/analysis/diag/authorize",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, approve })
    },
    ANALYSIS_TIMEOUT_MS
  );
}
