export type DebugLogDetail = {
  state?: string;
  summary?: string;
  request?: string;
  response?: string;
  error?: string;
  extracts: string[];
};

export function stringifyPretty(value: any): string {
  if (value === undefined || value === null || value === "") return "-";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function parseDebugLogs(logs: string): Map<string, DebugLogDetail> {
  const detailMap = new Map<string, DebugLogDetail>();
  let currentAlias = "";
  // Aliases are free-form: the scenario editor lets a step be named
  // "authInfo (authInfo)" or "用户登录", so `step=([^\s]+)` used to truncate
  // them at the first space and every lookup by the real alias missed.
  // The loader appends a known tail after the alias, so match the whole
  // `<alias> <tail>` pair instead of guessing where the alias ends.
  const REQUEST_LINE = /^\[debug\]\s+request\s+step=(.+?)\s+method=([^\s]+)\s+path=([^\s]+)\s+body=(.*)$/;
  const RESPONSE_LINE = /^\[debug\]\s+response\s+step=(.+?)\s+body=(.*)$/;
  const STEP_OK_LINE = /^\[debug\]\s+step=(.+?)\s+ok\s+status=(\d+)\s+code=([^\s]+)\s+msg=(.*)$/;
  const STEP_FAIL_LINE = /^\[debug\]\s+step=(.+?)\s+fail\s+status=(\d+)\s+err=(.*)$/;
  for (const rawLine of String(logs || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const requestMatch = line.match(REQUEST_LINE);
    if (requestMatch) {
      const alias = requestMatch[1].trim();
      const item = detailMap.get(alias) || { extracts: [] };
      item.request = requestMatch[4] || "";
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const responseMatch = line.match(RESPONSE_LINE);
    if (responseMatch) {
      const alias = responseMatch[1].trim();
      const item = detailMap.get(alias) || { extracts: [] };
      item.response = responseMatch[2] || "";
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const okMatch = line.match(STEP_OK_LINE);
    if (okMatch) {
      const alias = okMatch[1].trim();
      const item = detailMap.get(alias) || { extracts: [] };
      item.state = "ok";
      item.summary = `HTTP ${okMatch[2]} | code=${okMatch[3]} | msg=${okMatch[4] || ""}`;
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const failMatch = line.match(STEP_FAIL_LINE);
    if (failMatch) {
      const alias = failMatch[1].trim();
      const item = detailMap.get(alias) || { extracts: [] };
      item.state = "fail";
      item.error = `HTTP ${failMatch[2]} | ${failMatch[3] || ""}`;
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const extractMatch = line.match(/^\[debug\]\s+extract\s+([^=]+)=(.*)$/);
    if (extractMatch && currentAlias) {
      const item = detailMap.get(currentAlias) || { extracts: [] };
      item.extracts.push(`${extractMatch[1]}=${extractMatch[2]}`);
      detailMap.set(currentAlias, item);
    }
  }
  return detailMap;
}
