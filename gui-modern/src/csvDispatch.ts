// The user pool CSV is a large, rarely-changing static file. Before inlining it
// into a /api/run/start dispatch (tens of MB over the tunnel), ask the target
// Agent whether it already holds the exact same bytes and dispatch by path
// instead. Mismatch falls back to the inline push, which the Agent then keeps
// under a shared cache name so the next start hits the path-only route.

export type CsvDispatchStrategy = "path-only" | "path" | "inline";

export type CsvDispatch = {
  content: string;
  path: string;
  strategy: CsvDispatchStrategy;
  // Data-row count of the pool the Agent holds (header excluded). Multi-agent
  // dispatches need it to hand every shard a disjoint 0-based row window when
  // the CSV is dispatched by path and the browser itself has no content.
  rows: number;
};

export async function sha256Hex(content: string): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return "";
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(content));
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return "";
  }
}

type AgentProxyFn = (baseUrl: string, path: string, method?: string, body?: unknown) => Promise<unknown>;

type CSVInfo = { path?: string; match?: boolean; source?: string; exists?: boolean; rows?: number };

// Only confirmed matches are remembered. A mismatch must re-check, because
// the very next dispatch may be the one that syncs the Agent's copy.
const confirmedMatches = new Map<string, boolean>();

export function resetCsvDispatchCacheForTest() {
  confirmedMatches.clear();
}

async function agentCsvInfo(
  proxyAgent: AgentProxyFn,
  baseUrl: string,
  csvPath: string,
  sha256: string
): Promise<CSVInfo | null> {
  try {
    const query = new URLSearchParams({ path: csvPath, sha256 });
    const parsed = (await proxyAgent(baseUrl, `/api/csv/info?${query.toString()}`, "GET")) as CSVInfo | null;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function resolveCsvDispatch(args: {
  proxyAgent: AgentProxyFn;
  baseUrl: string;
  content: string;
  path: string;
}): Promise<CsvDispatch> {
  const content = args.content || "";
  const rawPath = args.path || "";
  const csvPath = rawPath.trim();

  if (!content.trim()) return { content: "", path: rawPath, strategy: "path-only", rows: 0 };
  if (!csvPath) return { content, path: rawPath, strategy: "inline", rows: 0 };

  const sha256 = await sha256Hex(content);
  if (!sha256) return { content, path: rawPath, strategy: "inline", rows: 0 };

  const cacheKey = `${args.baseUrl}|${csvPath}|${sha256}`;
  let matched = confirmedMatches.get(cacheKey);
  let agentPath = "";
  let agentRows = 0;
  if (matched === undefined) {
    const info = await agentCsvInfo(args.proxyAgent, args.baseUrl, csvPath, sha256);
    matched = Boolean(info?.match);
    agentRows = Math.max(0, Math.floor(Number(info?.rows || 0)));
    if (matched) {
      confirmedMatches.set(cacheKey, true);
      agentPath = String(info?.path || "").trim();
    }
  }
  if (!matched) return { content, path: rawPath, strategy: "inline", rows: 0 };

  return { content: "", path: agentPath || rawPath, strategy: "path", rows: agentRows };
}

// Path-only dispatches have no browser-side content, so the row count has to
// come from the Agent. A failure to read it is not fatal: the caller falls back
// to the previous behaviour (no window) rather than blocking the run.
export async function resolveAgentCsvRows(
  proxyAgent: AgentProxyFn,
  baseUrl: string,
  csvPath: string
): Promise<number> {
  const info = await agentCsvInfo(proxyAgent, baseUrl, csvPath, "");
  return Math.max(0, Math.floor(Number(info?.rows || 0)));
}
