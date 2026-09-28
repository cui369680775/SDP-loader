import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLLMConfig, runAIAnalysis, saveLLMConfig, testLLMConnection } from "./llmClient";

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
});
