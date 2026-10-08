import { describe, expect, it } from "vitest";
import {
  diagramBlockSpecs,
  figureBlockSpecs,
  makeDiagramBlockId,
  makeFigureBlockId,
  parsePictureBlockId
} from "./reportFigures";
import { buildDiagramSvg } from "./reportDiagram";

describe("图片块 id", () => {
  it("按记录命名空间化，避免不同记录的同名图表冲突", () => {
    const first = makeFigureBlockId("run-1", "figure.control_tps_trend");
    const second = makeFigureBlockId("run-2", "figure.control_tps_trend");
    expect(first).not.toBe(second);
    expect(parsePictureBlockId(first)).toEqual({ kind: "figure", recordId: "run-1", baseId: "figure.control_tps_trend" });
    expect(parsePictureBlockId(makeDiagramBlockId("run-1", "architecture"))).toEqual({
      kind: "diagram",
      recordId: "run-1",
      baseId: "architecture"
    });
  });

  it("拒绝伪造或残缺的块 id", () => {
    expect(parsePictureBlockId("table.run_matrix")).toBeNull();
    expect(parsePictureBlockId("figure:run-1")).toBeNull();
    expect(parsePictureBlockId("figure::missing")).toBeNull();
    expect(parsePictureBlockId("")).toBeNull();
    // 记录 id 里可能带冒号之外的分隔符，baseId 允许包含冒号。
    expect(parsePictureBlockId("figure:r1:figure.resource:node-a.cpu_usage_pct")).toEqual({
      kind: "figure",
      recordId: "r1",
      baseId: "figure.resource:node-a.cpu_usage_pct"
    });
  });
});

describe("图片块目录", () => {
  it("只有真的有图的记录才登记条目", () => {
    const specs = figureBlockSpecs([
      { recordId: "run-1", figures: [{ id: "figure.a", title: "吞吐趋势", svg: "<svg/>" }] },
      { recordId: "run-2", figures: [] },
      { recordId: "run-3", figures: [{ id: "", title: "空 id", svg: "<svg/>" }] }
    ]);
    expect(specs).toHaveLength(1);
    expect(specs[0]).toEqual({ id: "figure:run-1:figure.a", kind: "figure", title: "吞吐趋势", record_id: "run-1" });
  });

  it("架构图目录按记录登记", () => {
    const specs = diagramBlockSpecs(["run-1", "run-2"]);
    expect(specs).toHaveLength(2);
    expect(specs[0].kind).toBe("diagram");
    expect(specs.every((spec) => /^diagram:run-\d+:architecture$/.test(spec.id))).toBe(true);
  });
});

describe("架构图接线", () => {
  it("节点/边来自模型，布局由本地渲染", () => {
    const svg = buildDiagramSvg({
      layers: ["控制层", "业务层"],
      nodes: [
        { id: "gw", label: "网关", layer: "控制层" },
        { id: "app", label: "业务", layer: "业务层" }
      ],
      edges: [{ from: "gw", to: "app", label: "转发" }]
    });
    expect(svg).toContain("网关");
    expect(svg).toContain("转发");
    expect(svg).toContain('marker-end="url(#diag-arrow)"');
  });
});
