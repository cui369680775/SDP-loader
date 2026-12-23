import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCsvDispatchCacheForTest, resolveCsvDispatch } from "./csvDispatch";

const pool = "username,ip\n" + Array.from({ length: 200 }, (_, i) => `user${i},10.0.0.${i % 255}`).join("\n");

describe("resolveCsvDispatch", () => {
  beforeEach(() => {
    resetCsvDispatchCacheForTest();
  });

  it("stays path-only when no CSV was uploaded", async () => {
    const proxyAgent = vi.fn();
    const dispatch = await resolveCsvDispatch({
      proxyAgent: proxyAgent as never,
      baseUrl: "http://10.0.0.2:18080",
      content: "",
      path: "samples/users_base_info.csv",
    });
    expect(dispatch.strategy).toBe("path-only");
    expect(dispatch.content).toBe("");
    expect(proxyAgent).not.toHaveBeenCalled();
  });

  it("inlines when the Agent has no matching copy", async () => {
    const proxyAgent = vi.fn().mockResolvedValue({ match: false });
    const dispatch = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    expect(dispatch.strategy).toBe("inline");
    expect(dispatch.content).toBe(pool);
  });

  it("drops the content and uses the Agent cache path once the hash matches", async () => {
    const cachedPath = "/opt/sdp/work/csv-cache/users_base_info.csv";
    const proxyAgent = vi.fn().mockResolvedValue({ match: true, source: "cache", path: cachedPath });
    const dispatch = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    expect(dispatch.strategy).toBe("path");
    expect(dispatch.content).toBe("");
    expect(dispatch.path).toBe(cachedPath);
  });

  it("does not re-ask the Agent for an already confirmed match", async () => {
    const proxyAgent = vi.fn().mockResolvedValue({ match: true, source: "path", path: "samples/users_base_info.csv" });
    const first = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    const second = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    expect(first.strategy).toBe("path");
    expect(second.strategy).toBe("path");
    expect(proxyAgent).toHaveBeenCalledTimes(1);
  });

  it("carries the Agent's CSV row count so path mode can be sharded", async () => {
    const proxyAgent = vi.fn().mockResolvedValue({ match: true, source: "path", path: "samples/users_base_info.csv", rows: 30000 });
    const dispatch = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    expect(dispatch.strategy).toBe("path");
    expect(dispatch.rows).toBe(30000);
  });

  it("re-checks after a mismatch so an edited pool gets synced", async () => {
    const proxyAgent = vi.fn().mockResolvedValueOnce({ match: false }).mockResolvedValueOnce({ match: true, source: "path" });
    const first = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    const second = await resolveCsvDispatch({
      proxyAgent,
      baseUrl: "http://10.0.0.2:18080",
      content: pool,
      path: "samples/users_base_info.csv",
    });
    expect(first.strategy).toBe("inline");
    expect(second.strategy).toBe("path");
    expect(proxyAgent).toHaveBeenCalledTimes(2);
  });
});
