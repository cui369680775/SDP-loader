import { afterEach, describe, expect, it, vi } from "vitest";
import { explainAgentProxyError, listAgents, proxyAgentRequest, updateAgentAuthToken } from "./managerClient";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("manager client request lifecycle", () => {
  it("aborts a request that does not respond within the 120s default timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError")));
    })));

    const request = listAgents("http://manager.test");
    const assertion = expect(request).rejects.toThrow("网络请求超时");
    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
  });

  it("sends token rotation to the dedicated Manager endpoint", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await updateAgentAuthToken("http://manager.test", { id: "agent-1", base_url: "http://agent.test:18080" }, "new-token");

    expect(fetchMock).toHaveBeenCalledWith("http://manager.test/api/agent/auth-token", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ id: "agent-1", base_url: "http://agent.test:18080", auth_token: "new-token" })
    }));
  });

  it("supports a shorter timeout for status proxy polling", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError")));
    })));

    const request = proxyAgentRequest("http://manager.test", "http://agent.test:18080", "/api/business/job-1/status", "GET", undefined, 10_000);
    const assertion = expect(request).rejects.toThrow("网络请求超时");
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it("explains Agent token mismatch without exposing the token", () => {
    expect(explainAgentProxyError(new Error("节点请求失败：http://agent.test:18080/api/run/list，HTTP 401，{\"error\":\"agent token required or invalid\"}")))
      .toBe("Agent Token 校验失败：Manager 保存的 Token 与节点当前 Token 不一致。请在该节点“更多 -> 修改 Token”中录入当前 Token 后重试。");
    expect(explainAgentProxyError(new Error("网络请求超时（120 秒）：http://agent.test:18080/health")))
      .toBe("网络请求超时（120 秒）：http://agent.test:18080/health");
  });

  it("explains stale Agent for wireguard streaming empty input", () => {
    const detail = explainAgentProxyError(new Error('节点请求失败：reverse://agt-1/api/wireguard/clients/start，HTTP 400，{"error":"context input failed: empty input"}'));
    expect(detail).toContain("执行端过旧");
    expect(detail).toContain("更新到最新版本后重试");
  });

  it("forwards the start idempotency key to the Agent", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ job_id: "req-1", status: "running" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }));
    vi.stubGlobal("fetch", fetchMock);

    await proxyAgentRequest("http://manager.test", "http://agent.test:18080", "/api/run/start", "POST", { host: "h" }, 10_000, "control-run-1-0-0");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const payload = JSON.parse(String(init.body));
    expect(payload.headers["X-Request-Id"]).toBe("control-run-1-0-0");
  });

  it("omits the idempotency header when no key is supplied", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ job_id: "job-1" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    }));
    vi.stubGlobal("fetch", fetchMock);

    await proxyAgentRequest("http://manager.test", "http://agent.test:18080", "/api/run/start", "POST", { host: "h" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const payload = JSON.parse(String(init.body));
    expect(payload.headers["X-Request-Id"]).toBeUndefined();
  });
});
