export type RuntimeFailureRow = {
  key: string;
  timestampMs: number;
  at: string;
  atText: string;
  stage: string;
  user: string;
  namespace: string;
  identifier: string;
  requestUrl: string;
  statusCode: number;
  errorType: string;
  errorMsg: string;
  request: string;
  response: string;
  missingVars: string[];
};

const MAX_SAMPLE_FIELD_CHARS = 4000;

function sampleText(value: unknown, maxChars = MAX_SAMPLE_FIELD_CHARS): string {
  if (value === null || value === undefined) return "";
  let text = "";
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > maxChars ? `${text.slice(0, maxChars)}...[truncated]` : text;
}

function sampleTime(value: unknown): { ms: number; raw: string; text: string } {
  const raw = typeof value === "string" ? value : value ? String(value) : "";
  if (!raw) return { ms: 0, raw: "", text: "时间未知" };
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return { ms: 0, raw, text: raw };
  return { ms: date.getTime(), raw, text: date.toLocaleString("zh-CN", { hour12: false }) };
}

function requestUrlFromRequest(value: unknown): string {
  if (!value) return "";
  if (typeof value === "object") {
    const url = (value as Record<string, unknown>).url;
    return typeof url === "string" ? url : "";
  }
  if (typeof value !== "string") return "";
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && typeof (parsed as Record<string, unknown>).url === "string") {
      return (parsed as Record<string, unknown>).url as string;
    }
  } catch {
    // Plain-text request preview follows.
  }
  const match = value.match(/https?:\/\/[^\s"'<>]+/);
  return match?.[0] || "";
}

function uniqueParts(parts: unknown[]): string[] {
  return [...new Set(parts.map((item) => sampleText(item, 160).trim()).filter(Boolean))];
}

/**
 * Normalizes control, direct-business and mixed-journey failure samples into
 * one bounded, newest-first display model. Sorting and slicing happen only on
 * the small sample window returned by Agent live_summary (never on total
 * failures), so long runs do not grow DOM or client-side state.
 */
export function normalizeRuntimeFailureSamples(samples: unknown, limit = 20): RuntimeFailureRow[] {
  const input = Array.isArray(samples) ? samples : [];
  const normalized = input.map((raw, index) => {
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const time = sampleTime(item.at ?? item.timestamp ?? item.updated_at);
    const identifierParts = uniqueParts([
      item.scenario,
      item.interface,
      item.step,
      item.action_name,
      item.action,
      item.name
    ]);
    const request = sampleText(item.request);
    const response = sampleText(item.response);
    const errorType = sampleText(item.error_type ?? item.errorType, 160);
    const errorMsg = sampleText(item.error_msg ?? item.errorMsg ?? item.reason ?? item.error ?? item.message, 1200);
    return {
      key: `${time.raw || "unknown"}:${index}:${sampleText(item.user, 80)}:${identifierParts.join("|")}`,
      timestampMs: time.ms,
      at: time.raw,
      atText: time.text,
      stage: sampleText(item.stage, 80),
      user: sampleText(item.user ?? item.username, 160),
      namespace: sampleText(item.namespace, 160),
      identifier: identifierParts.join(" / ") || "未标识请求",
      requestUrl: requestUrlFromRequest(item.request) || sampleText(item.url, 1200),
      statusCode: Number(item.status_code ?? item.statusCode ?? 0) || 0,
      errorType,
      errorMsg: errorMsg || errorType || "失败样本未返回错误信息",
      request,
      response,
      missingVars: Array.isArray(item.missing_vars)
        ? item.missing_vars.map((value) => sampleText(value, 160)).filter(Boolean)
        : []
    };
  });
  normalized.sort((left, right) => right.timestampMs - left.timestampMs);
  const maxRows = Math.max(1, limit);
  return normalized.slice(0, maxRows).map((row, index) => ({
    ...row,
    key: `${row.key}:${index}`
  }));
}
