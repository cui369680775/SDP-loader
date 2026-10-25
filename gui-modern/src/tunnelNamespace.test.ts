// Tests for tunnel namespace selection.
//
// Every rule here was learned from a real failure on 2026-10-23/24, and each
// one produces the same misleading symptom (iperf3 "Operation timed out") when
// it is wrong, which is why they are pinned down instead of trusted to review.

import { describe, expect, it } from "vitest";
import {
  TUNNEL_BLACKHOLE_MAX_ATTEMPTS,
  blackholeRunIdFor,
  namespaceBelongsToPools,
  poolSampleNamespaces,
  shouldResetBlackhole,
  shouldRetryAfterBlackhole,
  tunnelNamespaceCandidates,
  usablePools
} from "./tunnelNamespace";

const pool = (prefix: string, overrides: Record<string, unknown> = {}) => ({
  pool_id: "pool-" + prefix,
  namespace_prefix: prefix,
  client_count: 100,
  alive_clients: 100,
  expired: false,
  created_at: "2026-10-24T10:00:00Z",
  last_used_at: "2026-10-24T12:00:00Z",
  ...overrides
});

describe("usablePools", () => {
  it("排除过期池与没有存活客户端的池", () => {
    const pools = [
      pool("alive"),
      pool("expired", { expired: true }),
      pool("dead", { alive_clients: 0 }),
      pool("noprefix", { namespace_prefix: "  " })
    ];
    expect(usablePools(pools).map((item) => item.namespace_prefix)).toEqual(["alive"]);
  });

  it("最近使用过的池排前面", () => {
    const pools = [
      pool("old", { last_used_at: "2026-10-20T00:00:00Z" }),
      pool("fresh", { last_used_at: "2026-10-24T00:00:00Z" })
    ];
    expect(usablePools(pools).map((item) => item.namespace_prefix)).toEqual(["fresh", "old"]);
  });

  it("没有时间戳的池排在最后，而不是最前", () => {
    const pools = [
      pool("notime", { last_used_at: undefined, created_at: undefined }),
      pool("timed", { last_used_at: "2026-10-01T00:00:00Z" })
    ];
    expect(usablePools(pools).map((item) => item.namespace_prefix)).toEqual(["timed", "notime"]);
  });

  it("空输入返回空数组而不是抛错", () => {
    expect(usablePools(undefined)).toEqual([]);
    expect(usablePools([])).toEqual([]);
  });
});

describe("namespaceBelongsToPools", () => {
  it("接受前缀本身与其编号后缀", () => {
    expect(namespaceBelongsToPools("sdp-client", ["sdp-client"])).toBe(true);
    expect(namespaceBelongsToPools("sdp-client-001", ["sdp-client"])).toBe(true);
    expect(namespaceBelongsToPools("sdp-client-100", ["sdp-client"])).toBe(true);
  });

  it("拒绝只是前缀相同开头的其它池（不能把 sdp-client2 当成 sdp-client）", () => {
    expect(namespaceBelongsToPools("sdp-client2-001", ["sdp-client"])).toBe(false);
  });

  it("接受 Agent 真实的 pool-scoped 命名空间（前缀-8位hex-序号）", () => {
    // poolScopedNamespacePrefix appends an 8-hex hash of the job id.
    expect(namespaceBelongsToPools("sdp-client-7c3b2922-001", ["sdp-client-7c3b2922"])).toBe(true);
    expect(namespaceBelongsToPools("sdp-client-7c3b2922-100", ["sdp-client-7c3b2922"])).toBe(true);
  });

  it("不把带 hex 段的其它池当成裸前缀池（这是真实踩过的错判）", () => {
    // Live pool is "sdp-client-7c3b2922"; the page remembers the bare base.
    // Accepting the ambiguous form would reject every live namespace AND
    // accept the stale one — exactly backwards.
    expect(namespaceBelongsToPools("sdp-client-7c3b2922-001", ["sdp-client"])).toBe(false);
    // The reported prefix (hash included) is the one that matches.
    expect(namespaceBelongsToPools("sdp-client-7c3b2922-001", ["sdp-client-7c3b2922"])).toBe(true);
  });

  it("拒绝形似但不是序号的后缀", () => {
    expect(namespaceBelongsToPools("sdp-client-abc", ["sdp-client"])).toBe(false);
    expect(namespaceBelongsToPools("sdp-client-", ["sdp-client"])).toBe(false);
    expect(namespaceBelongsToPools("sdp-client-7c3b2922-", ["sdp-client-7c3b2922"])).toBe(false);
  });

  it("拒绝空值与空前缀", () => {
    expect(namespaceBelongsToPools("", ["sdp-client"])).toBe(false);
    expect(namespaceBelongsToPools(undefined, ["sdp-client"])).toBe(false);
    expect(namespaceBelongsToPools("sdp-client-001", ["  "])).toBe(false);
  });
});

describe("poolSampleNamespaces", () => {
  it("每池默认抽样前 3 个，编号补零", () => {
    expect(poolSampleNamespaces([pool("sdp-client")])).toEqual([
      "sdp-client-001",
      "sdp-client-002",
      "sdp-client-003"
    ]);
  });

  it("存活数少于抽样数时只取存在的编号", () => {
    expect(poolSampleNamespaces([pool("p", { alive_clients: 2, client_count: 2 })])).toEqual(["p-001", "p-002"]);
  });

  it("存活数未知时至少抽 1 个", () => {
    // A pool that reports no count is still a pool with at least one client;
    // sampling nothing would make the caller conclude "no namespace found".
    const rows = [{ namespace_prefix: "p", alive_clients: 1 }];
    expect(poolSampleNamespaces(rows)).toEqual(["p-001"]);
  });

  it("跨池去重，且跳过不可用池", () => {
    const pools = [pool("a"), pool("a"), pool("b", { expired: true })];
    expect(poolSampleNamespaces(pools)).toEqual(["a-001", "a-002", "a-003"]);
  });
});

describe("tunnelNamespaceCandidates", () => {
  it("顺序：显式命名空间 -> 目标健康行 -> 任意就绪行 -> 池抽样", () => {
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "sdp-client-050",
      targetRow: { agent: "28", namespace: "sdp-client-010", ready: true },
      fallbackRow: { agent: "29", namespace: "sdp-client-020", ready: true },
      pools: [pool("sdp-client")],
      blacklist: []
    });
    expect(candidates).toEqual([
      "sdp-client-050",
      "sdp-client-010",
      "sdp-client-020",
      "sdp-client-001",
      "sdp-client-002",
      "sdp-client-003"
    ]);
  });

  it("黑名单里的命名空间不再出现（同档重试不重复踩同一个坏 peer）", () => {
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "sdp-client-001",
      pools: [pool("sdp-client")],
      blacklist: ["sdp-client-001"]
    });
    expect(candidates).not.toContain("sdp-client-001");
    expect(candidates).toContain("sdp-client-002");
  });

  it("查到存活池时，不属于任何存活池的命名空间被丢弃", () => {
    // The page still remembers a TTL-expired pool (7c3b2922). The Agent reports
    // one live pool (a1b2c3d4). Probing the stale one fails for a reason that
    // has nothing to do with the product.
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "sdp-client-7c3b2922-001",
      pools: [pool("sdp-client-a1b2c3d4")],
      blacklist: []
    });
    expect(candidates).not.toContain("sdp-client-7c3b2922-001");
    expect(candidates[0]).toBe("sdp-client-a1b2c3d4-001");
  });

  it("池列表为空数组（查询成功但无池）时不保留页面陈旧命名空间", () => {
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "stale-001",
      pools: [],
      blacklist: []
    });
    expect(candidates).toEqual([]);
  });

  it("池列表查询失败时允许回退到页面候选", () => {
    // poolsKnown:false is the "the Agent did not answer" case; the page's hint
    // is the only information left, so it is used.
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "page-hint-001",
      pools: [],
      poolsKnown: false,
      blacklist: []
    });
    expect(candidates).toEqual(["page-hint-001"]);
  });

  it("同一个命名空间出现多次只保留一次", () => {
    const candidates = tunnelNamespaceCandidates({
      overrideNamespace: "p-001",
      targetRow: { namespace: "p-001", ready: true },
      pools: [pool("p")],
      blacklist: []
    });
    expect(candidates.filter((item) => item === "p-001")).toHaveLength(1);
  });

  it("健康行没有 namespace 时不会塞入空字符串", () => {
    const candidates = tunnelNamespaceCandidates({
      targetRow: { agent: "28", ready: false },
      pools: [pool("p")],
      blacklist: []
    });
    expect(candidates.every((item) => item.trim().length > 0)).toBe(true);
  });
});

describe("blackhole retry policy", () => {
  it("整轮最多 3 次尝试（首发 + 2 次换池）", () => {
    expect(TUNNEL_BLACKHOLE_MAX_ATTEMPTS).toBe(2);
    expect(shouldRetryAfterBlackhole(0)).toBe(true);
    expect(shouldRetryAfterBlackhole(1)).toBe(true);
    expect(shouldRetryAfterBlackhole(2)).toBe(false);
    expect(shouldRetryAfterBlackhole(5)).toBe(false);
  });

  it("run id 为空时回落到 adhoc，保证同一次临时执行共用黑名单", () => {
    expect(blackholeRunIdFor(undefined)).toBe("adhoc");
    expect(blackholeRunIdFor("   ")).toBe("adhoc");
    expect(blackholeRunIdFor("run-42")).toBe("run-42");
  });

  it("换到新的一轮执行时清空黑名单，同一轮内重试则保留", () => {
    // First attempt of a new sweep: reset.
    expect(shouldResetBlackhole(0, "run-1", "run-2")).toBe(true);
    // Retry inside the same sweep: keep the blacklist, or every retry would
    // re-probe the pool it just proved dead.
    expect(shouldResetBlackhole(1, "run-1", "run-1")).toBe(false);
    // Same sweep, first attempt: nothing to reset.
    expect(shouldResetBlackhole(0, "run-1", "run-1")).toBe(false);
  });
});
