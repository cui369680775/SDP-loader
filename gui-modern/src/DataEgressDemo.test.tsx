// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_EGRESS_DEMO_STEPS,
  DataEgressDemo
} from "./DataEgressDemo";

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
  act(() => root!.render(<DataEgressDemo />));
  return host;
}

function openDemo(el: HTMLElement) {
  const entry = el.querySelector<HTMLButtonElement>(".egress-demo-entry")!;
  act(() => entry.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

function clickButton(el: HTMLElement, selector: string) {
  const button = el.querySelector<HTMLButtonElement>(selector)!;
  act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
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

describe("DataEgressDemo", () => {
  it("stays folded until opened, then plays through the steps", () => {
    const el = mount();
    expect(el.querySelector("#egress-demo-panel")).toBeNull();

    openDemo(el);
    expect(el.textContent).toContain(DATA_EGRESS_DEMO_STEPS[0].title);
    expect(el.querySelector(".egress-demo-play")?.getAttribute("aria-label")).toBe("暂停演示");

    act(() => vi.advanceTimersByTime(DATA_EGRESS_DEMO_STEPS[1].at * 1000 + 100));
    expect(el.textContent).toContain(DATA_EGRESS_DEMO_STEPS[1].title);
    expect(el.querySelector(".egress-motion-stage")?.getAttribute("data-step")).toBe("1");
  });

  it("lets a step button jump directly to the final report state", () => {
    const el = mount();
    openDemo(el);

    clickButton(el, ".egress-demo-step-list button:last-child");
    expect(el.textContent).toContain(DATA_EGRESS_DEMO_STEPS[DATA_EGRESS_DEMO_STEPS.length - 1].title);
    expect(el.querySelector(".egress-demo-play")?.getAttribute("aria-label")).toBe("播放演示");
  });

  it("starts on the final state and does not autoplay when reduced motion is requested", () => {
    setReducedMotion(true);
    const el = mount();
    openDemo(el);

    expect(el.textContent).toContain(DATA_EGRESS_DEMO_STEPS[DATA_EGRESS_DEMO_STEPS.length - 1].title);
    expect(el.textContent).toContain("已减少动效");
    expect(el.querySelector(".egress-motion-stage")?.getAttribute("data-step")).toBe(
      String(DATA_EGRESS_DEMO_STEPS.length - 1)
    );

    act(() => vi.advanceTimersByTime(5000));
    expect(el.querySelector(".egress-motion-stage")?.getAttribute("data-step")).toBe(
      String(DATA_EGRESS_DEMO_STEPS.length - 1)
    );
  });
});
