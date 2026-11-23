import { describe, expect, it } from "vitest";
import { readAnalysisStream } from "./analysisStream";

function responseFrom(text: string, chunkSize = 5): Response {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < bytes.length; index += chunkSize) {
        controller.enqueue(bytes.slice(index, index + chunkSize));
      }
      controller.close();
    }
  }), { headers: { "Content-Type": "text/event-stream" } });
}

describe("readAnalysisStream", () => {
  it("reports progress and resolves only the final validated result event", async () => {
    const progress: Array<{ stage: string; chars: number }> = [];
    const result = await readAnalysisStream<{ report: { summary: string } }>(responseFrom(
      'event: progress\ndata: {"stage":"模型生成中","chars":24}\n\n' +
      'event: progress\ndata: {"stage":"正在校验结构与证据引用"}\n\n' +
      'event: result\ndata: {"report":{"summary":"validated"}}\n\n'
    ), (value) => progress.push(value));
    expect(progress).toEqual([
      { stage: "模型生成中", chars: 24 },
      { stage: "正在校验结构与证据引用", chars: 0 }
    ]);
    expect(result.report.summary).toBe("validated");
  });

  it("surfaces server errors and refuses streams without a result", async () => {
    await expect(readAnalysisStream(responseFrom('event: error\ndata: {"error":"provider failed"}\n\n')))
      .rejects.toThrow("provider failed");
    await expect(readAnalysisStream(responseFrom('event: progress\ndata: {"stage":"working"}\n\n')))
      .rejects.toThrow("未收到经过校验的结果");
  });
});
