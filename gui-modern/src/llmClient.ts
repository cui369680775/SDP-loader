import type { AIAnalysisReport, AIAnalysisResponse } from "./analysisReport";
import type { SuspiciousPoint } from "./suspiciousPoints";
import type { BlockSpec, PriorSection, ReportSectionResult, ReportSectionSpec } from "./reportBlocks";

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

async function request<T>(
  managerBase: string,
  path: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // The report generator cancels the in-flight section when the operator hits
  // 取消: propagate that to the underlying request without racing the timeout.
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }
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
    if (externalSignal?.aborted) {
      throw new Error("已取消本次生成");
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`网络请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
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

// ---- 模板化报告：逐节生成 ----

export type ReportSectionPayload = {
  record_ids: string[];
  /** 预检可疑点，按记录 id 分组。 */
  suspicious_points?: Record<string, SuspiciousPoint[]>;
  section: ReportSectionSpec;
  prior_sections?: PriorSection[];
  /** 浏览器能渲染的 figure/diagram 块 id，服务端会并入可引用目录。 */
  available_blocks?: BlockSpec[];
  max_chars?: number;
  extra_notes?: string;
  include_knowledge?: boolean;
};

/**
 * runReportSection generates exactly one template section. The caller drives
 * the section loop so a single failure only costs that section and progress
 * stays visible, and passes a signal so 取消 stops the in-flight call.
 */
export function runReportSection(
  managerBase: string,
  payload: ReportSectionPayload,
  signal?: AbortSignal
): Promise<ReportSectionResult> {
  return request<ReportSectionResult>(
    managerBase,
    "/api/analysis/report/section",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    ANALYSIS_TIMEOUT_MS,
    signal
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
