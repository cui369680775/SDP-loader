import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { getInstanceByDom } from "echarts";
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";
import type { MonitoringSnapshot } from "./monitoringTypes";

export type MonitoringScreenshot = {
  testRunId: string;
  nodeId: string;
  title: string;
  dataUrl: string;
};

export async function captureMonitoringScreenshots(snapshot?: MonitoringSnapshot | null): Promise<MonitoringScreenshot[]> {
  if (!snapshot?.series?.length) return [];
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:-16000px;top:0;width:1400px;background:white;pointer-events:none";
  container.setAttribute("aria-hidden", "true");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    flushSync(() => root.render(<ResourceCorrelationPanel title="任务导出" snapshot={snapshot} />));
    if (!container.querySelector(".resource-metric-chart")) return [];
    const deadline = Date.now() + 10000;
    let elements: HTMLElement[] = [];
    while (Date.now() < deadline) {
      elements = Array.from(container.querySelectorAll<HTMLElement>(".resource-metric-chart .echarts-for-react"));
      const expected = container.querySelectorAll(".resource-metric-chart").length;
      if (expected > 0 && elements.length === expected && elements.every((element) => getInstanceByDom(element)?.getOption()?.series)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!elements.length || elements.length !== container.querySelectorAll(".resource-metric-chart").length) {
      throw new Error("监控图表尚未完成渲染，请重试导出");
    }
    return elements.map((element) => {
      const chart = getInstanceByDom(element);
      if (!chart?.getOption()?.series) throw new Error("监控图表尚未完成渲染，请重试导出");
      chart.resize();
      return {
        testRunId: snapshot.test_run_id || "",
        nodeId: element.closest<HTMLElement>("[data-monitor-node]")?.dataset.monitorNode || "",
        title: element.closest(".resource-metric-chart-section")?.querySelector(".resource-metric-chart-title")?.textContent
          || element.closest(".resource-metric-card")?.querySelector(".ant-card-head-title")?.textContent || "资源监控",
        dataUrl: chart.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#fff", excludeComponents: ["toolbox", "dataZoom"] })
      };
    });
  } finally {
    root.unmount();
    container.remove();
  }
}
