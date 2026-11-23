// Minimal SSE reader for the assistant stream.
//
// fetch() exposes the response body as a byte stream; decoding it by hand is
// what lets the UI paint tokens as they arrive (EventSource cannot POST).
//
// The parser is deliberately forgiving. A chunk boundary can land anywhere,
// including in the middle of a UTF-8 sequence or a JSON payload, so:
//   - bytes are decoded with a streaming TextDecoder (never per-chunk decode),
//   - complete lines are buffered until a newline arrives,
//   - an event is dispatched on the blank line that terminates it,
//   - an unknown event name is ignored rather than crashing the turn.
//
// Kept free of React and fetch so the framing rules can be tested directly.

import type { AssistantActivity } from "./assistantChat";

export type AssistantStreamEvent = {
  event: string;
  data: any;
};

/**
 * Parse an SSE byte stream, invoking onEvent for each complete event.
 *
 * Resolves when the stream ends. Errors thrown by onEvent propagate: a handler
 * failure is a programming error, not a transport problem, and swallowing it
 * would leave the caller waiting for a completion that never comes.
 */
export async function readAssistantStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: AssistantStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const dispatch = (rawLines: string[]) => {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of rawLines) {
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
      // ":" comment lines and "id:"/"retry:" fields are ignored: the assistant
      // stream never sends them, and tolerating them costs nothing.
    }
    if (!dataLines.length) return;
    const raw = dataLines.join("\n");
    let data: any = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      // A non-JSON payload is passed through as text instead of being dropped.
    }
    onEvent({ event, data });
  };

  let pending: string[] = [];
  try {
    for (;;) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line === "") {
          if (pending.length) {
            dispatch(pending);
            pending = [];
          }
        } else {
          pending.push(line);
        }
        newline = buffer.indexOf("\n");
      }
    }
    // Flush whatever the server sent without a trailing blank line: some
    // gateways close immediately after the last data line.
    buffer += decoder.decode();
    if (buffer.trim()) {
      pending.push(...buffer.split("\n").map((line) => line.replace(/\r$/, "")));
    }
    if (pending.length) dispatch(pending);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Cancelling an already-closed stream is not an error worth surfacing.
    }
  }
}

/**
 * Accumulates stream events into one displayable assistant message.
 *
 * Kept as a small state machine rather than inline setState calls so the
 * "what should the bubble look like after these events" rule is testable —
 * the failure this guards against is a final event replacing text the user
 * already saw with a shorter or empty string.
 */
export type StreamAccumulator = {
  text: string;
  reasoning: string;
  tools: string[];
  activities: AssistantActivity[];
  step: string;
  actions: AssistantStreamAction[];
  status: string;
  limit: number;
  done: boolean;
  error: string;
};

export type AssistantStreamAction = {
  tool?: string;
  summary?: string;
  args?: Record<string, unknown>;
  reason?: string;
  write?: boolean;
};

export function emptyAccumulator(): StreamAccumulator {
  return { text: "", reasoning: "", tools: [], activities: [], step: "", actions: [], status: "", limit: 0, done: false, error: "" };
}

export function applyStreamEvent(state: StreamAccumulator, event: AssistantStreamEvent): StreamAccumulator {
  switch (event.event) {
    case "step": {
      const step = Number(event.data?.step) || 0;
      const max = Number(event.data?.max_steps) || 0;
      return { ...state, step: max > 0 ? `${step}/${max}` : String(step) };
    }
    case "tool_start": {
      const id = String(event.data?.id || "").trim();
      const label = String(event.data?.label || "").trim();
      if (!label) return state;
      const activityID = id || `${label}-${state.activities.length}`;
      const activity: AssistantActivity = {
        id: activityID,
        label,
        summary: String(event.data?.summary || "").trim(),
        status: "running"
      };
      return { ...state, activities: [...state.activities, activity] };
    }
    case "tool": {
      const id = String(event.data?.id || "").trim();
      const label = String(event.data?.label || "").trim();
      if (!label) return state;
      const ok = event.data?.ok !== false;
      const detail = String(event.data?.detail || "").trim();
      const summary = String(event.data?.summary || "").trim();
      let found = false;
      const activities = state.activities.map((item) => {
        if (!found && (item.id === id || (!id && item.label === label))) {
          found = true;
          return { ...item, summary: summary || item.summary, status: ok ? "done" as const : "error" as const, detail };
        }
        return item;
      });
      if (!found) {
        activities.push({
          id: id || `${label}-${activities.length}`,
          label,
          summary,
          status: ok ? "done" : "error",
          detail
        });
      }
      return { ...state, tools: [...state.tools, label], activities };
    }
    case "delta": {
      const text = String(event.data?.text || "");
      if (!text) return state;
      return { ...state, text: state.text + text };
    }
    case "reasoning": {
      const text = String(event.data?.text || "");
      if (!text) return state;
      return { ...state, reasoning: state.reasoning + text };
    }
    case "final": {
      // Prefer the authoritative reply, but never lose streamed text when the
      // server sends an empty one (a wrapping-up turn can legitimately be
      // empty when the provider refused the final call).
      const reply = String(event.data?.reply || "");
      const trace = Array.isArray(event.data?.trace) ? event.data.trace.map(String) : [];
      const actions = Array.isArray(event.data?.actions) ? event.data.actions : [];
      return {
        ...state,
        text: reply.trim() ? reply : state.text,
        tools: trace.length ? trace : state.tools,
        activities: state.activities.map((item) =>
          item.status === "running" ? { ...item, status: "done" as const } : item
        ),
        actions,
        status: String(event.data?.status || ""),
        limit: Number(event.data?.limit) || 0,
        done: true
      };
    }
    case "error": {
      const message = String(event.data?.error || "未知错误");
      return { ...state, error: message, done: true };
    }
    default:
      return state;
  }
}

export function streamCompletionError(state: StreamAccumulator): string {
  if (state.error) return state.error;
  if (!state.done) return "流式响应在完成事件前结束，请重试";
  return "";
}
