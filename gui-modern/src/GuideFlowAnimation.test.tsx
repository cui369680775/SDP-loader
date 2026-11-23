// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuideFlowAnimation } from "./GuideFlowAnimation";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function setReducedMotion(reduced: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduced,
      media: query,
      onchange: null,
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
      addListener: (listener: () => void) => listeners.add(listener),
      removeListener: (listener: () => void) => listeners.delete(listener),
      dispatchEvent: () => true
    }))
  );
}

function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<GuideFlowAnimation scene="environment" />));
  return host;
}

function click(el: Element) {
  act(() => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  setReducedMotion(false);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GuideFlowAnimation", () => {
  it("starts paused and plays the real environment form once", () => {
    const el = mount();
    expect(el.querySelector(".guide-flow-center-play")).toBeTruthy();
    expect(el.textContent).toContain("IP 或域名");

    click(el.querySelector(".guide-flow-center-play")!);
    act(() => vi.advanceTimersByTime(2100));
    expect(el.textContent).toContain("192.168.91.243");
    expect(el.querySelector(".guide-flow-live")?.textContent).toContain("正在播放");
  });

  it("stops at completion instead of looping", () => {
    const el = mount();
    click(el.querySelector(".guide-flow-center-play")!);
    act(() => vi.advanceTimersByTime(11000));

    expect(el.querySelector(".guide-flow-live")?.textContent).toContain("演示完成");
    expect(el.querySelector(".guide-flow-center-play")).toBeNull();
    expect(el.querySelector(".guide-flow-play")?.getAttribute("aria-label")).toBe("重新播放");
    expect(el.querySelector(".guide-flow-timeline i")?.getAttribute("style")).toContain("100%");
  });

  it("remains manually playable when reduced motion is requested", () => {
    setReducedMotion(true);
    const el = mount();
    const play = el.querySelector<HTMLButtonElement>(".guide-flow-play")!;
    expect(play.disabled).toBe(false);
    expect(el.querySelector(".guide-flow-center-play")).toBeTruthy();

    click(play);
    expect(play.getAttribute("aria-label")).toBe("暂停演示");
    expect(el.querySelector(".guide-flow-live")?.textContent).toContain("正在播放");
  });
});
