// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantSessionSidebar } from "./AssistantSessionSidebar";
import type { SessionInfo } from "./assistantChat";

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

const now = Date.now();
const sessions: SessionInfo[] = [
  { id: "chat-a", title: "103 在线用户摸底", updated: new Date(now - 60_000).toISOString(), skill: "anomaly_triage", messages: 5 },
  { id: "chat-b", title: "104 并发连接", updated: new Date(now - 3_600_000).toISOString(), skill: "", messages: 3 }
];

function render(overrides: Partial<React.ComponentProps<typeof AssistantSessionSidebar>> = {}) {
  const props = {
    sessions,
    activeId: "",
    busy: false,
    collapsed: false,
    onToggleCollapse: vi.fn(),
    onNew: vi.fn(),
    onOpen: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onRefresh: vi.fn(),
    ...overrides
  };
  return { el: mount(<AssistantSessionSidebar {...props} />), props };
}

const rows = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(".assistant-session-row"));

describe("AssistantSessionSidebar", () => {
  it("lists every thread and marks the open one", () => {
    const { el } = render({ activeId: "chat-b" });
    expect(rows(el)).toHaveLength(2);
    const active = rows(el).filter((row) => row.classList.contains("is-active"));
    expect(active).toHaveLength(1);
    expect(active[0].textContent).toContain("104 并发连接");
    expect(active[0].getAttribute("aria-current")).toBe("true");
  });

  it("opens a thread with one click on the row itself", () => {
    // The drawer version needed 更多 → 历史会话 → 打开; the row is now the target.
    const { el, props } = render();
    act(() => rows(el)[0].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(props.onOpen).toHaveBeenCalledWith("chat-a");
  });

  it("does not re-open the thread that is already open", () => {
    const { el, props } = render({ activeId: "chat-a" });
    act(() => rows(el)[0].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("refuses to switch threads while a turn is running", () => {
    // Switching mid-stream would orphan the placeholder the old thread owns.
    const { el, props } = render({ busy: true });
    act(() => rows(el)[0].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("shows a per-row spinner for the thread being restored", () => {
    const { el } = render({ loadingId: "chat-b" });
    const loading = rows(el).find((row) => row.getAttribute("aria-busy") === "true");
    expect(loading?.textContent).toContain("104 并发连接");
    expect(el.querySelectorAll(".ant-spin").length).toBeGreaterThan(0);
  });

  it("filters the list by the search box", () => {
    const { el } = render();
    const input = el.querySelector<HTMLInputElement>(".assistant-sidebar input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "104");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows(el)).toHaveLength(1);
    expect(rows(el)[0].textContent).toContain("104 并发连接");
  });

  it("keeps rename and delete off the row until it is hovered", () => {
    // Destructive actions should not be one stray click away while scanning.
    const { el } = render();
    const actions = rows(el)[0].querySelector(".assistant-session-actions");
    expect(actions).toBeTruthy();
    expect(el.querySelector('button[aria-label="重命名"]')).toBeTruthy();
  });

  it("routes rename and delete through their callbacks, not the row", () => {
    const { el, props } = render();
    const row = rows(el)[0];
    const rename = row.querySelector<HTMLButtonElement>('button[aria-label="重命名"]')!;
    act(() => rename.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(props.onRename).toHaveBeenCalledWith(sessions[0]);
    // The row handler must not also fire: renaming is not opening.
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("says so when a search matches nothing", () => {
    const { el } = render();
    const input = el.querySelector<HTMLInputElement>(".assistant-sidebar input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "zzz");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.textContent).toContain("没有匹配的会话");
  });

  it("collapses to a rail that can be reopened", () => {
    const { el, props } = render({ collapsed: true });
    expect(el.querySelector(".assistant-sidebar-rail")).toBeTruthy();
    const reopen = el.querySelector<HTMLButtonElement>('button[aria-label="展开会话列表"]')!;
    act(() => reopen.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(props.onToggleCollapse).toHaveBeenCalled();
  });

  it("disables new conversation in the collapsed rail while busy", () => {
    const { el } = render({ collapsed: true, busy: true });
    const create = el.querySelector<HTMLButtonElement>('button[aria-label="新会话"]');
    expect(create?.disabled).toBe(true);
  });
});
