import type { AIAnalysisReport, AIAnalysisResponse } from "./analysisReport";
import type { SuspiciousPoint } from "./suspiciousPoints";
import type { BlockSpec, PriorSection, ReportSectionResult, ReportSectionSpec } from "./reportBlocks";
import { readAnalysisStream } from "./analysisStream";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_ANALYSIS_TIMEOUT_SEC = 180;

/**
 * analysisTimeoutMs 对齐服务端单节请求的预算：服务端允许 timeout_sec + 90s
 * （上限 20 分钟），前端再多留 30s 收尾余量。以前这里写死 300s，用户把
 * timeout_sec 调到 600 也不生效——浏览器会先断开，请求白跑。
 */
export function analysisTimeoutMs(timeoutSec?: number): number {
  const seconds = typeof timeoutSec === "number" && timeoutSec > 0 ? timeoutSec : DEFAULT_ANALYSIS_TIMEOUT_SEC;
  const serverBudget = Math.min(seconds + 90, 20 * 60);
  return (serverBudget + 30) * 1000;
}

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
  /** 服务端风险提示（如远程模式下换了 base_url 但沿用旧密钥）。 */
  warning?: string;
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

async function requestAnalysisStream<T>(
  managerBase: string,
  path: string,
  payload: unknown,
  timeoutMs: number,
  onProgress?: (progress: { stage: string; chars: number }) => void,
  externalSignal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const resp = await fetch(`${managerBase.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!resp.ok) {
      const text = await resp.text();
      let detail = text.slice(0, 300);
      try {
        detail = String(JSON.parse(text)?.error || detail);
      } catch {
        // Keep the response snippet for non-JSON proxy errors.
      }
      throw new Error(detail || `HTTP ${resp.status}`);
    }
    return await readAnalysisStream<T>(resp, onProgress);
  } catch (error) {
    if (externalSignal?.aborted) throw new Error("已取消本次生成");
    if (error instanceof DOMException && error.name === "AbortError") throw new Error(`网络请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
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

/**
 * testLLMConnection 可携带尚未保存的配置：服务端按它做一次性测试且不落盘，
 * 避免"测试即保存"把写错的 Key/地址覆盖掉原本能用的配置。
 */
export async function testLLMConnection(managerBase: string, config?: LLMConfig): Promise<{ ok?: boolean; message?: string; model?: string; models?: string[] }> {
  return request(
    managerBase,
    "/api/analysis/test",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(config ? { body: JSON.stringify(config) } : {})
    },
    60_000
  );
}

export function runAIAnalysis(managerBase: string, payload: AnalysisRunPayload, timeoutSec?: number, onProgress?: (progress: { stage: string; chars: number }) => void): Promise<AIAnalysisResponse> {
  return requestAnalysisStream<AIAnalysisResponse>(
    managerBase,
    "/api/analysis/llm",
    payload,
    analysisTimeoutMs(timeoutSec),
    onProgress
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
  signal?: AbortSignal,
  timeoutSec?: number,
  onProgress?: (progress: { stage: string; chars: number }) => void
): Promise<ReportSectionResult> {
  return requestAnalysisStream<ReportSectionResult>(
    managerBase,
    "/api/analysis/report/section",
    payload,
    analysisTimeoutMs(timeoutSec),
    onProgress,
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
  /** true = 纯只读采集；用户首次确认后，本轮后续只读采集由前端自动放行并记日志。 */
  read_only?: boolean;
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

export function startDiagAnalysis(managerBase: string, payload: AnalysisRunPayload, timeoutSec?: number): Promise<DiagResponse> {
  return request<DiagResponse>(
    managerBase,
    "/api/analysis/diag/start",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    analysisTimeoutMs(timeoutSec)
  );
}

export function authorizeDiagAction(managerBase: string, sessionId: string, approve: boolean, timeoutSec?: number): Promise<DiagResponse> {
  return request<DiagResponse>(
    managerBase,
    "/api/analysis/diag/authorize",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, approve })
    },
    analysisTimeoutMs(timeoutSec)
  );
}

// ---- 模板化报告：导出装配 ----

export type ReportExportSectionPayload = {
  id: string;
  mode: string;
  blocks: unknown[];
  /** `${sectionId}#${blockIndex}` → PNG data URL */
  images: Record<string, string>;
};

export type ReportExportPayload = {
  /** 原始 .docx 的 base64（不带 data URL 前缀）。 */
  template_base64: string;
  file_name: string;
  heading_index: Record<string, number>;
  heading_indexes: number[];
  default_body_style_id?: string;
  sections: ReportExportSectionPayload[];
};

/** bytesToBase64 分块转换：大模板一次性 fromCharCode.apply 会撑爆调用栈。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + CHUNK)) as unknown as number[]);
  }
  return btoa(binary);
}

/**
 * exportReportDocx 让 Manager（Go 侧 archive/zip）装配最终 docx：模板字节、
 * 所有 PNG 与 zip 堆都不再压在 WebView 上。返回二进制 blob；
 * Manager 不可达或版本旧（404）时调用方回退到浏览器装配。
 */
export async function exportReportDocx(managerBase: string, payload: ReportExportPayload): Promise<Blob> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10 * 60_000);
  try {
    const resp = await fetch(`${managerBase.replace(/\/+$/, "")}/api/analysis/report/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!resp.ok) {
      const text = await resp.text();
      let message = `HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(text);
        if (parsed?.error) message = String(parsed.error);
      } catch {
        if (text) message = text.slice(0, 300);
      }
      throw new Error(message);
    }
    return await resp.blob();
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("报告导出超时（10 分钟）");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
