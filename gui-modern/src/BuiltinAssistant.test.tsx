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

describe("AssistantBubble long-content rendering", () => {
  it("collapses a long reply and offers expand", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    expect(el.textContent).toContain("展开全文");
    expect(el.textContent).toContain("还有");
    // The tail of the reply must not be rendered while collapsed.
    expect(el.textContent).not.toContain("第 40 条证据");
  });

  it("expands to the full text on click", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    const button = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "展开全文");
    expect(button).toBeTruthy();
    act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(el.textContent).toContain("第 40 条证据");
    expect(el.textContent).toContain("收起");
  });

  it("renders fenced blocks in a bounded pre, not inline", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: longReply }} />);
    const button = Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "展开全文");
    act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const pre = el.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(pre!.textContent).toContain('"env":"103"');
    expect(pre!.getAttribute("style")).toContain("max-height");
  });

  it("shows the tool-call count when steps are present", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: "短回复", steps: ["env_list", "evidence_get"] }} />);
    expect(el.textContent).toContain("调用 2 次工具");
  });

  it("does not collapse a short reply", () => {
    const el = mount(<AssistantBubble item={{ role: "assistant", text: "103 在线 600 用户。" }} />);
    expect(el.textContent).not.toContain("展开全文");
  });
});
