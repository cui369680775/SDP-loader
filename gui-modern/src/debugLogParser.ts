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
  for (const rawLine of String(logs || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const requestMatch = line.match(/^\[debug\]\s+request\s+step=([^\s]+)\s+method=([^\s]+)\s+path=([^\s]+)\s+body=(.*)$/);
    if (requestMatch) {
      const alias = requestMatch[1];
      const item = detailMap.get(alias) || { extracts: [] };
      item.request = requestMatch[4] || "";
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const responseMatch = line.match(/^\[debug\]\s+response\s+step=([^\s]+)\s+body=(.*)$/);
    if (responseMatch) {
      const alias = responseMatch[1];
      const item = detailMap.get(alias) || { extracts: [] };
      item.response = responseMatch[2] || "";
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const okMatch = line.match(/^\[debug\]\s+step=([^\s]+)\s+ok\s+status=(\d+)\s+code=([^\s]+)\s+msg=(.*)$/);
    if (okMatch) {
      const alias = okMatch[1];
      const item = detailMap.get(alias) || { extracts: [] };
      item.state = "ok";
      item.summary = `HTTP ${okMatch[2]} | code=${okMatch[3]} | msg=${okMatch[4] || ""}`;
      detailMap.set(alias, item);
      currentAlias = alias;
      continue;
    }
    const failMatch = line.match(/^\[debug\]\s+step=([^\s]+)\s+fail\s+status=(\d+)\s+err=(.*)$/);
    if (failMatch) {
      const alias = failMatch[1];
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
