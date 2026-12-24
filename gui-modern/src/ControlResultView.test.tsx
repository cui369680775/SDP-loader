// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ControlResultView } from "./ControlResultView";
import type { ControlFailureSample } from "./ControlResultView";
import type { LayeredResultRow } from "./resultGrouper";
import type { ResultRow } from "./types";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// antd 的 Table/Tabs 会读响应式断点，jsdom 里没有这两个 API
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
}

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const row = (overrides: Partial<ResultRow> & Pick<ResultRow, "key" | "label">): ResultRow => ({
  samples: 0,
  success: 0,
  fail: 0,
  avgMs: 0,
  minMs: 0,
  maxMs: 0,
  stddev: 0,
  errorRate: 0,
  tps: 0,
  p95: 0,
  p99: 0,
  ...overrides
});

const overallRow = row({ key: "overall", label: "总体", samples: 100, success: 90, fail: 10, tps: 3, avgMs: 20, p95: 40, p99: 50 });

const hop = (
  stepId: string,
  label: string,
  samples: number,
  fail: number
): LayeredResultRow => ({
  ...row({ key: `scenario-1:${stepId}`, label, samples, success: samples - fail, fail }),
  level: "interface"
});

const layeredRows: LayeredResultRow[] = [
  {
    ...row({ key: "scenario-1", label: "登录流程", samples: 100, success: 90, fail: 10 }),
    level: "scenario",
    scenarioId: "scenario-1",
    scenarioName: "登录流程",
    children: [
      hop("authInfo", "authInfo", 100, 10),
      hop("mfa", "mfa", 90, 0),
      hop("accessPolicy", "accessPolicy", 30, 30)
    ]
  }
];

const failureDetails = [
  { key: "accessPolicy_timeout", label: "accessPolicy", errorType: "timeout", errorMsg: "deadline exceeded", count: 6 },
  { key: "authInfo_biz_1112b0201", label: "authInfo", errorType: "biz_1112b0201", errorMsg: "msg=参数错误", count: 4 }
];

const samples: ControlFailureSample[] = [
  {
    key: "s1",
    at: "2026-10-11T07:44:53+08:00",
    user: "test1",
    step: "accessPolicy",
    statusCode: 200,
    errorType: "timeout",
    errorMsg: "deadline exceeded",
    request: "{}",
    response: "{}",
    sampleCount: 6
  }
];

function render(parts: { samples?: ControlFailureSample[]; failureDetails?: typeof failureDetails; summaryRaw?: Record<string, unknown>; overallRow?: ResultRow } = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <ControlResultView
        overallRow={parts.overallRow ?? overallRow}
        summaryRaw={parts.summaryRaw ?? {}}
        layeredRows={layeredRows}
        stageRows={[]}
        trendPoints={[]}
        trendDisplayRows={[]}
        failureDetails={parts.failureDetails ?? failureDetails}
        failureSamples={parts.samples ?? samples}
        failureTotal={10}
        scenarioLabel="登录流程"
      />
    );
  });
  return host;
}

const click = (element: Element | null) => {
  act(() => {
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

describe("ControlResultView 失败样本跳转", () => {
  // antd Table/Tabs 在 jsdom 里首次挂载要 1s 以上，默认 5s 超时不够
  const TIMEOUT = 20000;

  it("默认展示趋势采样，并按趋势、接口、阶段顺序排列", () => {
    const el = render();
    expect(el.querySelector(".ant-tabs-tab-active")?.textContent).toContain("趋势采样");
    const labels = [...el.querySelectorAll(".ant-tabs-nav .ant-tabs-tab")].map((node) => node.textContent || "");
    expect(labels.slice(0, 3).map((label) => label.trim())).toEqual(["趋势采样", "接口明细", "阶段统计"]);
  }, TIMEOUT);

  it("点逐跳行的「样本」跳到失败样本页签并按步骤筛选", () => {
    const el = render();
    const accessRow = [...el.querySelectorAll(".cr-hop")].find((node) => node.textContent?.includes("拉取访问策略"));
    click(accessRow?.querySelector(".cr-hop-action .ant-btn-link") ?? null);

    expect(el.querySelector(".ant-tabs-tab-active")?.textContent).toContain("失败样本");
    const pane = el.querySelector(".ant-tabs-tabpane-active");
    expect(pane?.textContent).toContain("仅看 拉取访问策略 的失败样本");
    expect(pane?.querySelector(".cr-detail-count")?.textContent).toContain("1 / 1");
  }, TIMEOUT);

  it("有失败计数但没有采样报文时说明原因，而不是显示空表", () => {
    const el = render();
    const authRow = [...el.querySelectorAll(".cr-hop")].find((node) => node.textContent?.includes("取认证信息"));
    click(authRow?.querySelector(".cr-hop-action .ant-btn-link") ?? null);

    const pane = el.querySelector(".ant-tabs-tabpane-active");
    expect(pane?.querySelector(".cr-empty")?.textContent).toContain("没有留下这个步骤的采样报文");
    expect(pane?.querySelector("table")).toBeNull();
  }, TIMEOUT);

  it("归因行只有存在采样报文时才可点", () => {
    const el = render();
    const linked = el.querySelectorAll(".cr-error.is-linked");
    expect(linked).toHaveLength(1);
    click(linked[0]);
    expect(el.querySelector(".ant-tabs-tabpane-active")?.textContent).toContain("仅看 timeout");
  }, TIMEOUT);

  it("全成功的步骤不提供样本入口", () => {
    const el = render();
    const mfaRow = [...el.querySelectorAll(".cr-hop")].find((node) => node.textContent?.includes("MFA 校验"));
    expect(mfaRow?.querySelector(".cr-hop-action .ant-btn-link")).toBeNull();
    // 另外两步都失败过，各自有一个入口
    expect(el.querySelectorAll(".cr-hop-action .ant-btn-link")).toHaveLength(2);
  }, TIMEOUT);
});

describe("ControlResultView 验收结论", () => {
  const TIMEOUT = 20000;

  it("结论区只展示实测 TPS 与 P95，不再保留无数据的目标位", () => {
    const el = render();
    const facts = el.querySelector(".cr-verdict-facts");
    expect(facts?.textContent).toContain("实测 TPS");
    expect(facts?.textContent).toContain("3.00");
    expect(facts?.textContent).toContain("实测 P95");
    expect(facts?.textContent).toContain("40ms");
    expect(facts?.textContent).not.toContain("目标");
    expect(facts?.textContent).not.toContain("—");
  }, TIMEOUT);

  it("summary 带 failure_reason 时显示执行失败而不是无结果", () => {
    const el = render({ summaryRaw: { failure_reason: "identity pool rejected: capacity 2 < target 4" } });
    const verdict = el.querySelector(".cr-verdict-line");
    expect(verdict?.textContent).toContain("执行失败");
    expect(el.querySelector(".cr-verdict-summary")?.textContent).toContain("identity pool rejected");
  }, TIMEOUT);

  it("目标并发未达成时即使零失败也不能显示全部成功", () => {
    const allOk = row({ key: "overall", label: "总体", samples: 100, success: 100, fail: 0, tps: 3, avgMs: 20, p95: 40, p99: 50 });
    const el = render({
      overallRow: allOk,
      failureDetails: [],
      samples: [],
      summaryRaw: { target_concurrency_reached: false, configured_concurrency: 100, actual_peak_concurrency: 50 }
    });
    const verdict = el.querySelector(".cr-verdict-line");
    expect(verdict?.textContent).toContain("目标并发未达成");
    expect(verdict?.textContent).not.toContain("全部成功");
    expect(el.querySelector(".cr-verdict-summary")?.textContent).toContain("实际峰值");
  }, TIMEOUT);
});
