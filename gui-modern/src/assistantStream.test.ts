import { describe, expect, it } from "vitest";
import {
  applyStreamEvent,
  emptyAccumulator,
  readAssistantStream,
  streamCompletionError,
  type AssistantStreamEvent
} from "./assistantStream";

function streamOf(chunks: string[], chunkBytes = 0): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const pieces = chunks.map((chunk) => encoder.encode(chunk));
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        if (chunkBytes > 0) {
          for (let i = 0; i < piece.length; i += chunkBytes) {
            controller.enqueue(piece.slice(i, i + chunkBytes));
          }
        } else {
          controller.enqueue(piece);
        }
      }
      controller.close();
    }
  });
}

async function collect(chunks: string[], chunkBytes = 0): Promise<AssistantStreamEvent[]> {
  const events: AssistantStreamEvent[] = [];
  await readAssistantStream(streamOf(chunks, chunkBytes), (event) => events.push(event));
  return events;
}

describe("readAssistantStream", () => {
  it("parses one event per blank-line-terminated block", async () => {
    const events = await collect([
      'event: session\ndata: {"session_id":"s1"}\n\n',
      'event: delta\ndata: {"text":"a"}\n\n',
      'event: final\ndata: {"reply":"a"}\n\n'
    ]);
    expect(events.map((e) => e.event)).toEqual(["session", "delta", "final"]);
    expect(events[0].data).toEqual({ session_id: "s1" });
    expect(events[1].data).toEqual({ text: "a" });
  });

  it("handles an event split across arbitrary byte boundaries", async () => {
    // 1 byte at a time is the worst case: every multi-byte char and every
    // escape sequence is split.
    const events = await collect(['event: delta\ndata: {"text":"吞吐量"}\n\n'], 1);
    expect(events).toHaveLength(1);
    expect(events[0].data.text).toBe("吞吐量");
  });

  it("joins multiline data fields", async () => {
    const events = await collect(['event: note\ndata: line1\ndata: line2\n\n']);
    expect(events[0].data).toBe("line1\nline2");
  });

  it("defaults the event name to message when none is given", async () => {
    const events = await collect(['data: {"x":1}\n\n']);
    expect(events[0].event).toBe("message");
  });

  it("ignores comment lines", async () => {
    const events = await collect([': keep-alive\n\nevent: delta\ndata: {"text":"a"}\n\n']);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("delta");
  });

  it("flushes a trailing event with no blank line", async () => {
    // Some gateways close right after the last data line.
    const events = await collect(['event: final\ndata: {"reply":"done"}']);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("final");
  });

  it("passes non-JSON payloads through as text", async () => {
    const events = await collect(["event: delta\ndata: plain text\n\n"]);
    expect(events[0].data).toBe("plain text");
  });

  it("tolerates CRLF line endings", async () => {
    const events = await collect(['event: delta\r\ndata: {"text":"a"}\r\n\r\n']);
    expect(events[0].data).toEqual({ text: "a" });
  });
});

describe("applyStreamEvent", () => {
  it("accumulates deltas in order", () => {
    let state = emptyAccumulator();
    for (const text of ["吞吐 ", "780", " Mbps"]) {
      state = applyStreamEvent(state, { event: "delta", data: { text } });
    }
    expect(state.text).toBe("吞吐 780 Mbps");
    expect(state.done).toBe(false);
  });

  it("records the step as n/max", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "step", data: { step: 2, max_steps: 18 } });
    expect(state.step).toBe("2/18");
  });

  it("shows a bare step when the server sends no max", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "step", data: { step: 3 } });
    expect(state.step).toBe("3");
  });

  it("collects tool labels", () => {
    let state = emptyAccumulator();
    state = applyStreamEvent(state, { event: "tool", data: { label: "env_list" } });
    state = applyStreamEvent(state, { event: "tool", data: { label: "run_status:103" } });
    expect(state.tools).toEqual(["env_list", "run_status:103"]);
    expect(state.activities.map((item) => item.status)).toEqual(["done", "done"]);
  });

  it("ignores a tool event with no label", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "tool", data: {} });
    expect(state.tools).toEqual([]);
  });

  it("updates a running tool activity when the same call finishes", () => {
    let state = applyStreamEvent(emptyAccumulator(), {
      event: "tool_start",
      data: { id: "call-1", label: "agent_list", summary: "读取终端管理中的 Agent 清单" }
    });
    expect(state.activities).toEqual([
      {
        id: "call-1",
        label: "agent_list",
        summary: "读取终端管理中的 Agent 清单",
        status: "running"
      }
    ]);
    state = applyStreamEvent(state, {
      event: "tool",
      data: {
        id: "call-1",
        label: "agent_list",
        summary: "读取终端管理中的 Agent 清单",
        ok: true,
        detail: "6 个 Agent"
      }
    });
    expect(state.activities).toEqual([
      {
        id: "call-1",
        label: "agent_list",
        summary: "读取终端管理中的 Agent 清单",
        status: "done",
        detail: "6 个 Agent"
      }
    ]);
    expect(state.tools).toEqual(["agent_list"]);
  });

  it("marks an in-flight activity done when the stream finalizes early", () => {
    let state = applyStreamEvent(emptyAccumulator(), {
      event: "tool_start",
      data: { id: "call-1", label: "diag_action:container_status" }
    });
    state = applyStreamEvent(state, { event: "final", data: { reply: "完成" } });
    expect(state.activities[0].status).toBe("done");
  });

  it("prefers the final reply over streamed text", () => {
    const streamed = applyStreamEvent(emptyAccumulator(), { event: "delta", data: { text: "部分" } });
    const done = applyStreamEvent(streamed, { event: "final", data: { reply: "完整结论" } });
    expect(done.text).toBe("完整结论");
    expect(done.done).toBe(true);
  });

  it("keeps streamed text when the final reply is empty", () => {
    // The wrap-up call can fail, leaving a final with no reply. Replacing the
    // visible text with "" would look like the answer vanished.
    const streamed = applyStreamEvent(emptyAccumulator(), { event: "delta", data: { text: "已取到的数据" } });
    const done = applyStreamEvent(streamed, { event: "final", data: { reply: "" } });
    expect(done.text).toBe("已取到的数据");
    expect(done.done).toBe(true);
  });

  it("uses the final trace for the tool checklist when present", () => {
    let state = applyStreamEvent(emptyAccumulator(), { event: "tool", data: { label: "a" } });
    state = applyStreamEvent(state, { event: "final", data: { reply: "x", trace: ["b", "c"] } });
    expect(state.tools).toEqual(["b", "c"]);
  });

  it("carries approval actions and the step limit from the final event", () => {
    const state = applyStreamEvent(emptyAccumulator(), {
      event: "final",
      data: {
        status: "pending_approval",
        reply: "need approval",
        actions: [{ tool: "env_create", summary: "create env", write: true }],
        limit: 18
      }
    });
    expect(state.actions).toEqual([{ tool: "env_create", summary: "create env", write: true }]);
    expect(state.status).toBe("pending_approval");
    expect(state.limit).toBe(18);
  });

  it("marks done and records the message on error", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "error", data: { error: "bad key" } });
    expect(state.error).toBe("bad key");
    expect(state.done).toBe(true);
  });

  it("defaults an error message when the server sends none", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "error", data: {} });
    expect(state.error).toBe("未知错误");
  });

  it("ignores unknown event names", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "heartbeat", data: {} });
    expect(state).toEqual(emptyAccumulator());
  });
});

describe("streamCompletionError", () => {
  it("reports a stream that closes without final or error", () => {
    const state = applyStreamEvent(emptyAccumulator(), { event: "delta", data: { text: "partial" } });
    expect(streamCompletionError(state)).toContain("完成事件前结束");
  });

  it("accepts a final event and preserves the server error", () => {
    const done = applyStreamEvent(emptyAccumulator(), { event: "final", data: { reply: "ok" } });
    expect(streamCompletionError(done)).toBe("");

    const failed = applyStreamEvent(emptyAccumulator(), { event: "error", data: { error: "bad key" } });
    expect(streamCompletionError(failed)).toBe("bad key");
  });
});
