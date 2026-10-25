// Namespace selection for the tunnel (网络链路) specialty.
//
// This logic used to live inline inside startTunnelTest, where it was the
// hardest part of a 460-line function to reason about and impossible to test
// without a browser, a live Agent and a WireGuard pool. It is pure: given the
// Agent's pool list and the page's health rows it returns the ordered list of
// namespaces to probe. The caller still owns the probing (fetch) and the
// blacklist ref (mutation).
//
// Why it is subtle enough to deserve its own file: a WireGuard pool holds many
// client namespaces (-001 .. -100). One stale peer blackholes its namespace
// while its neighbours work, so "the pool is fine" and "this namespace is dead"
// are different facts. Picking -001 only would condemn a healthy 100-client
// pool; picking a namespace from a pool the Agent has already TTL-expired would
// blame the product for a client-pool problem. Both mistakes produce the same
// symptom — iperf3 "Operation timed out" — so the rules are spelled out here
// instead of being re-derived at each call site.

/** One pool as reported by GET /api/wireguard/pools on an Agent. */
export type WireGuardPoolRow = {
  pool_id?: string;
  clients_job_id?: string;
  namespace_prefix?: string;
  client_count?: number;
  ready_clients?: number;
  alive_clients?: number;
  expired?: boolean;
  last_used_at?: string;
  created_at?: string;
};

/** One row of the page's client-health table (may be stale). */
export type ClientHealthRow = {
  agent?: string;
  namespace?: string;
  ready?: boolean;
};

/**
 * A pool is usable when it is not expired and still reports live clients.
 * A prefix is required: without it there is nothing to build a namespace from,
 * and guessing the "-001" suffix from a pool id is how the old code ended up
 * probing a namespace that never existed.
 */
export function usablePools(pools: WireGuardPoolRow[] | undefined): WireGuardPoolRow[] {
  return (Array.isArray(pools) ? pools : [])
    .filter((pool) => !pool.expired && Number(pool.alive_clients || 0) > 0 && String(pool.namespace_prefix || "").trim())
    // Most recently used first: the freshest pool is the one whose handshakes
    // are still alive. Missing timestamps sort last rather than first.
    .sort((a, b) => String(b.last_used_at || b.created_at || "").localeCompare(String(a.last_used_at || a.created_at || "")));
}

/**
 * True when a namespace belongs to one of the given pool prefixes.
 *
 * poolScopedNamespacePrefix makes every reported prefix "<base>-<8 hex>", and
 * the namespace is that prefix plus a zero-padded index: "sdp-client-7c3b2922-001".
 * The reported prefix therefore ALREADY contains the hash, so membership is
 * "equals the prefix, or the prefix followed by a numeric index".
 *
 * Do not also accept "<prefix>-<8 hex>-<digits>": the string
 * "sdp-client-7c3b2922-001" is then ambiguous between pool "sdp-client" and
 * pool "sdp-client-7c3b2922", and a page that still remembers the bare base
 * name would accept namespaces from a TTL-expired pool while rejecting the
 * live one. Matching only the reported prefix keeps the decision with the
 * Agent, which is the only side that knows which pools exist.
 */
export function namespaceBelongsToPools(namespace: string | undefined, poolPrefixes: string[]): boolean {
  const value = String(namespace || "").trim();
  if (!value) return false;
  return poolPrefixes.some((prefix) => {
    const trimmed = String(prefix || "").trim();
    if (!trimmed) return false;
    if (value === trimmed) return true;
    // Anchor on the prefix CONTENT, not just its length: two pool hashes have
    // the same width, so slice(prefix.length) on a different pool leaves a
    // perfectly valid "-001" and the membership test silently passes. This is
    // the bug that made a stale pool look alive.
    if (!value.startsWith(trimmed + "-")) return false;
    return /^-\d+$/.test(value.slice(trimmed.length));
  });
}

/**
 * Namespaces to probe inside each usable pool, in order.
 *
 * One pool holds many clients and a single stale peer blackholes only its own
 * namespace, so the first few are sampled rather than just -001: the field
 * failure this encodes is "pool -001 stale, -050 reachable, whole pool declared
 * broken". Exported separately from tunnelNamespaceCandidates so the caller can
 * append them after its own preferred namespaces.
 */
export function poolSampleNamespaces(pools: WireGuardPoolRow[], samplesPerPool = 3): string[] {
  const limit = Math.max(1, Math.min(3, Number(samplesPerPool || 3)));
  const out: string[] = [];
  usablePools(pools).forEach((pool) => {
    const prefix = String(pool.namespace_prefix || "").trim();
    if (!prefix) return;
    const alive = Math.max(1, Number(pool.alive_clients || pool.client_count || 1));
    const samples = Math.min(limit, alive);
    for (let index = 1; index <= samples; index += 1) {
      const ns = prefix + "-" + String(index).padStart(3, "0");
      if (!out.includes(ns)) out.push(ns);
    }
  });
  return out;
}

export type CandidateInput = {
  /** Explicit namespace from the page (first candidate, but never trusted blindly). */
  overrideNamespace?: string;
  /** The health row for the Agent this run targets, if any. */
  targetRow?: ClientHealthRow;
  /** Any ready row, used as a cross-check when the target row is absent. */
  fallbackRow?: ClientHealthRow;
  pools: WireGuardPoolRow[];
  /**
   * Whether the pool list was read successfully. This is NOT "pools.length > 0":
   * an empty successful read means every pool expired and must NOT fall back to
   * the page's stale hint, while a failed read must. Defaults to true when
   * omitted, so a caller that passes pools has already decided it knows them.
   */
  poolsKnown?: boolean;
  /** Namespaces already proven dead this run; probing them again only costs a timeout. */
  blacklist: string[];
  /** How many namespaces per pool to sample. A single bad peer must not sink the pool. */
  samplesPerPool?: number;
  /** Namespaces already rejected; returned so the caller can report them. */
  rejected?: string[];
};

/**
 * Ordered candidates to probe, deduplicated, blacklist-free.
 *
 * Order matters and is the whole point of this function:
 *   1. the page's explicit namespace (a hint, not an answer),
 *   2. the target Agent's health row,
 *   3. any ready health row,
 *   4. sampled namespaces from each usable pool, -001 first.
 *
 * When the Agent's pool list was read successfully, candidates that do not
 * belong to a usable pool are dropped: a stale namespace from a TTL-expired
 * pool fails the probe for a reason that has nothing to do with the product.
 */
export function tunnelNamespaceCandidates(input: CandidateInput): string[] {
  const pools = usablePools(input.pools);
  const poolPrefixes = pools.map((pool) => String(pool.namespace_prefix || "").trim()).filter(Boolean);
  const blacklist = new Set((input.blacklist || []).map((item) => String(item || "").trim()).filter(Boolean));
  const poolsKnown = input.poolsKnown !== false;

  const candidates: string[] = [];
  const push = (namespace?: string) => {
    const value = String(namespace || "").trim();
    if (!value) return;
    if (blacklist.has(value)) return;
    if (poolsKnown && !namespaceBelongsToPools(value, poolPrefixes)) return;
    if (!candidates.includes(value)) candidates.push(value);
  };

  push(input.overrideNamespace);
  push(input.targetRow?.namespace);
  push(input.fallbackRow?.namespace);

  poolSampleNamespaces(input.pools, input.samplesPerPool).forEach((ns) => push(ns));

  return candidates;
}

/**
 * How many blackhole retries a single run may spend.
 *
 * Three attempts (the first run plus two pool swaps) is enough to step over a
 * bad pool; beyond that the failure is not "this peer", it is the environment,
 * and retrying hides the real cause behind a long wait.
 */
export const TUNNEL_BLACKHOLE_MAX_ATTEMPTS = 2;

export function shouldRetryAfterBlackhole(attempt: number): boolean {
  return Number(attempt || 0) < TUNNEL_BLACKHOLE_MAX_ATTEMPTS;
}

/**
 * A run id groups the attempts of ONE capacity sweep. The blacklist must reset
 * between sweeps but must survive the retries inside a sweep, otherwise every
 * retry would re-probe the pool it just proved dead.
 */
export function blackholeRunIdFor(historyId: string | undefined, fallback = "adhoc"): string {
  return String(historyId || "").trim() || fallback;
}

export function shouldResetBlackhole(attempt: number, currentRunId: string, nextRunId: string): boolean {
  return Number(attempt || 0) === 0 && currentRunId !== nextRunId;
}
