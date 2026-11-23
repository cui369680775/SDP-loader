// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AssistantBubble } from "./BuiltinAssistant";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const longReply = [
  "## 结论",
  "103 环境在 600 在线用户时 CPU 62%。",
  "",
  "## 证据",
  ...Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 条证据：run-probe-${i} 的数值为 ${i * 7} Mbps。`),
  "",
  "```json",
  '{"env":"103","cpu":62,"users":600}',
  "```",
  ""
].join("\n");

describe("AssistantBubble conversation rendering", () => {
  it("renders the complete long reply without a nested scroll box", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    expect(el.textContent).toContain("第 40 条证据");
    expect(el.textContent).not.toContain("展开全文");
    expect(el.querySelector(".assistant-answer")?.getAttribute("style")).toBeNull();
  });

  it("renders headings and lists from assistant markdown", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    const headings = Array.from(el.querySelectorAll("h3")).map((item) => item.textContent || "");
    expect(headings.some((text) => text.includes("结论"))).toBe(true);
    expect(headings.some((text) => text.includes("证据"))).toBe(true);
    expect(el.querySelectorAll(".assistant-markdown-paragraph").length).toBeGreaterThanOrEqual(2);
  });

  it("renders fenced blocks in a bounded pre, not inline", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    const pre = el.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(pre!.textContent).toContain('"env":"103"');
    expect(el.querySelector(".assistant-code-block")).toBeTruthy();
  });

  it("keeps the execution trace collapsed until asked", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: "短回复", steps: ["env_list", "evidence_get"] }} />);
    // The answer is the answer: the trace must not push it off screen.
    expect(el.textContent).not.toContain("env_list");
    const toggle = Array.from(el.querySelectorAll("button")).find((button) => button.textContent?.includes("工具调用"));
    expect(toggle).toBeTruthy();
    act(() => toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(el.textContent).toContain("env_list");
    expect(el.textContent).toContain("evidence_get");
  });

  it("groups repeated identical tool calls into one row", () => {
    const calls = Array.from({ length: 4 }, (_, i) => ({
      id: `probe-${i}`,
      label: "http_probe_in",
      summary: "",
      status: "done" as const
    }));
    const el = mount(<AssistantBubble item={{ role: "assistant", text: "ok", activities: calls }} />);
    const toggle = Array.from(el.querySelectorAll("button")).find((button) => button.textContent?.includes("工具调用"));
    act(() => toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(el.textContent).toContain("http_probe_in");
    expect(el.textContent).toContain("×4");
  });

  it("hides the trace and the reasoning block on request", () => {
    const el = mount(
      <AssistantBubble
        item={{ role: "assistant", text: "结论", reasoning: "先看 243 的 CPU", steps: ["env_list"] }}
        hideThinking
        hideToolCalls
      />
    );
    expect(el.textContent).toContain("结论");
    expect(el.textContent).not.toContain("工具调用");
    expect(el.textContent).not.toContain("思考过程");
  });
});

describe("AssistantBubble streaming rendering", () => {
  it("shows a caret, live step and execution trace while tokens arrive", () => {
    const el = mount(
      <AssistantBubble
        item={{
          role: "assistant",
          text: "正在",
          streaming: true,
          liveStep: "2/18",
          liveTools: ["env_list"],
          activities: [{ id: "call-1", label: "agent_list", summary: "读取终端管理", status: "running" }]
        }}
      />
    );
    expect(el.textContent).toContain("第 2/18 步");
    expect(el.textContent).toContain("正在执行工具");
    const toggle = Array.from(el.querySelectorAll("button")).find((button) => button.textContent?.includes("正在执行工具"));
    act(() => toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(el.textContent).toContain("agent_list");
    expect(el.querySelector('[aria-label="正在生成"]')).toBeTruthy();
  });

  it("drops the caret once the stream ends", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply, streaming: false }} />);
    expect(el.querySelector('[aria-label="正在生成"]')).toBeNull();
    expect(el.textContent).toContain("第 40 条证据");
  });
});
