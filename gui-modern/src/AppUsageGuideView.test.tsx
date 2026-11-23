// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShellJmxV5Context, type AppShellJmxV5ContextValue } from "./AppShellJmxV5Context";
import { AppUsageGuideView } from "./AppUsageGuideView";

let root: Root | null = null;
let host: HTMLDivElement | null = null;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  const value = {
    setView: vi.fn(),
    setRunDomain: vi.fn(),
    setAssetMode: vi.fn(),
    setControlWorkStep: vi.fn()
  } as unknown as AppShellJmxV5ContextValue;

  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <AppShellJmxV5Context.Provider value={value}>
        <AppUsageGuideView />
      </AppShellJmxV5Context.Provider>
    )
  );
  return { el: host, value };
}

function clickText(el: HTMLElement, text: string) {
  const button = Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find((item) =>
    item.textContent?.includes(text)
  );
  expect(button).toBeTruthy();
  act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe("AppUsageGuideView", () => {
  it("walks through chapters and exposes the first action", () => {
    const { el, value } = mount();
    expect(el.querySelector(".usage-guide-chapter-head h3")?.textContent).toContain("测试环境");

    clickText(el, "下一章");
    expect(el.querySelector(".usage-guide-chapter-head h3")?.textContent).toContain("铺底数据");

    clickText(el, "去创建铺底数据");
    expect(value.setView).toHaveBeenCalledWith("seed");
  });

  it("can jump directly to a chapter from the rail", () => {
    const { el } = mount();
    const railButtons = el.querySelectorAll<HTMLButtonElement>(".usage-guide-rail button");
    act(() => railButtons[5].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(el.querySelector(".usage-guide-chapter-head h3")?.textContent).toContain("AI");
  });
});
