import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, explainAgentProxyError, listAgents, proxyAgentRequest, updateAgentAuthToken } from "./managerClient";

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
    const remote = explainAgentProxyError(new Error("节点请求失败：http://agent.test:18080/api/run/list，HTTP 401，{\"error\":\"agent token required or invalid\"}"));
    expect(remote).toContain("位置：Manager → 节点（http://agent.test:18080）");
    expect(remote).toContain("原因：");
    expect(remote).toContain("更多 → 修改 Token");

    const local = explainAgentProxyError(new ApiError("节点请求失败：http://127.0.0.1:60442/api/seed/start，HTTP 401", {
      status: 401,
      target: "http://127.0.0.1:60442",
      payload: {
        error: "Agent 身份校验失败",
        code: "AUTH_TOKEN_MISSING",
        where: { target: "http://127.0.0.1:60442", endpoint: "POST /api/seed/start" },
        cause: "请求头 X-Agent-Token 缺失或为空",
        hint: ["检查 60442 端口进程", "请求头使用 X-Agent-Token"],
        request_id: "req-local-1"
      }
    }));
    expect(local).toContain("位置：Manager → 本机 Agent（http://127.0.0.1:60442）");
    expect(local).toContain("原因：请求头 X-Agent-Token 缺失或为空");
    expect(local).toContain("检查 60442 端口进程");
    expect(local).toContain("请求追踪：req-local-1");
    expect(local).not.toContain("更多 → 修改 Token");

    expect(explainAgentProxyError(new Error("网络请求超时（120 秒）：http://agent.test:18080/health")))
      .toBe("网络请求超时（120 秒）：http://agent.test:18080/health");
  });

  it("surfaces structured backend errors through proxyAgentRequest", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: "Agent 身份校验失败",
      code: "AUTH_TOKEN_MISSING",
      where: { service: "quic-remote-agent", component: "agent.token_guard", endpoint: "POST /api/seed/start", target: "http://127.0.0.1:60442" },
      cause: "请求头 X-Agent-Token 缺失或为空",
      hint: ["请求头加入 X-Agent-Token"],
      request_id: "req-401"
    }), { status: 401, headers: { "Content-Type": "application/json" } })));

    let caught: unknown;
    try {
      await proxyAgentRequest("http://manager.test", "http://127.0.0.1:60442", "/api/seed/start", "POST", {});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const apiError = caught as ApiError;
    expect(apiError.status).toBe(401);
    expect(apiError.payload.code).toBe("AUTH_TOKEN_MISSING");
    expect(apiError.payload.where?.target).toBe("http://127.0.0.1:60442");
    expect(explainAgentProxyError(apiError)).toContain("请求头加入 X-Agent-Token");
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
