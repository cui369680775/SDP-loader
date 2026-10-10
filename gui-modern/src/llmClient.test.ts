import { afterEach, describe, expect, it, vi } from "vitest";
import { analysisTimeoutMs, authorizeDiagAction, fetchLLMConfig, runAIAnalysis, saveLLMConfig, startDiagAnalysis, testLLMConnection } from "./llmClient";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("llm client", () => {
  it("loads the masked config from the Manager", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      config: { base_url: "http://llm.test/v1", api_key: "sk-t****1234", model: "qwen-max" },
      api_key_set: true,
      configured: true
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchLLMConfig("http://manager.test/");
    expect(fetchMock).toHaveBeenCalledWith("http://manager.test/api/analysis/config", expect.objectContaining({ signal: expect.anything() }));
    expect(response.configured).toBe(true);
    expect(response.api_key_set).toBe(true);
    expect(response.config.model).toBe("qwen-max");
  });

  it("posts the config unchanged so an empty api_key keeps the stored secret", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await saveLLMConfig("http://manager.test", { base_url: "http://llm.test/v1", api_key: "", model: "qwen-max" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ base_url: "http://llm.test/v1", api_key: "", model: "qwen-max" });
  });

  it("surfaces the Manager error payload as the thrown message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "LLM 未配置：请先填写 base_url 与 model" }), { status: 400, headers: { "Content-Type": "application/json" } })));
    await expect(testLLMConnection("http://manager.test")).rejects.toThrow("LLM 未配置");
  });

  it("analysisTimeoutMs follows the configured server budget", () => {
    expect(analysisTimeoutMs(180)).toBe(300_000);
    expect(analysisTimeoutMs(600)).toBe(720_000);
    expect(analysisTimeoutMs(900)).toBe(1_020_000);
    expect(analysisTimeoutMs(5000)).toBe(1_230_000);
    expect(analysisTimeoutMs(undefined)).toBe(300_000);
    expect(analysisTimeoutMs(0)).toBe(300_000);
  });

  it("testLLMConnection carries an unsaved config without touching the save endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, models: ["qwen-max"] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await testLLMConnection("http://manager.test/", { base_url: "http://127.0.0.1:11434/v1", model: "", api_key: "sk-typed" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://manager.test/api/analysis/test");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toMatchObject({ base_url: "http://127.0.0.1:11434/v1", api_key: "sk-typed" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the analysis payload and parses the report", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      report: { summary: "ok", confidence: "high", data_quality: "complete", findings: [{ title: "t", severity: "info", detail: "d", evidence_refs: ["data.basic"] }], limitations: [], recommendations: [] },
      record_id: "run-1",
      model: "m",
      evidence_keys: ["data.basic"],
      omitted_sections: [],
      truncated: false,
      warnings: [],
      analyzed_at: "2026-09-28T12:00:00Z",
      attempts: 1
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await runAIAnalysis("http://manager.test", { record_id: "run-1", suspicious_points: [] });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://manager.test/api/analysis/llm");
    expect(JSON.parse(String(init.body))).toEqual({ record_id: "run-1", suspicious_points: [] });
    expect(response.report.summary).toBe("ok");
    expect(response.attempts).toBe(1);
  });

  it("aborts a long analysis at the analysis timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError")));
    })));

    const request = runAIAnalysis("http://manager.test", { record_id: "run-1" });
    const assertion = expect(request).rejects.toThrow("网络请求超时（300 秒）");
    await vi.advanceTimersByTimeAsync(300_000);
    await assertion;
  });

  it("starts a deep-dive session and posts authorization decisions", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({
      status: "pending_authorization",
      session_id: "sess-1",
      iterations: 1,
      action: { tool: "process", summary: "进程快照", command: "pidstat -tur 1 3", reason: "CPU 归因", risk: "只读", target: "http://a" }
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const pending = await startDiagAnalysis("http://manager.test", { record_id: "run-1" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://manager.test/api/analysis/diag/start");
    expect(pending.status).toBe("pending_authorization");
    expect(pending.action?.tool).toBe("process");

    await authorizeDiagAction("http://manager.test", "sess-1", false);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("http://manager.test/api/analysis/diag/authorize");
    const body = JSON.parse(String((fetchMock.mock.calls[1]?.[1] as RequestInit).body));
    expect(body).toEqual({ session_id: "sess-1", approve: false });
  });
});
