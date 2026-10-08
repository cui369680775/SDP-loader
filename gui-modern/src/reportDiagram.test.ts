import { describe, expect, it } from "vitest";
import { buildDiagramSvg, type DiagramSpec } from "./reportDiagram";

const spec = (): DiagramSpec => ({
  title: "压测系统架构",
  layers: ["控制层", "数据面", "业务层"],
  nodes: [
    { id: "gw", label: "接入网关", layer: "控制层" },
    { id: "ctrl", label: "控制面", layer: "控制层" },
    { id: "tun", label: "WireGuard 隧道", layer: "数据面", note: "加密通道" },
    { id: "app", label: "受保护业务", layer: "业务层" }
  ],
  edges: [
    { from: "gw", to: "ctrl", label: "鉴权" },
    { from: "ctrl", to: "tun", label: "下发策略" },
    { from: "tun", to: "app", label: "转发" },
    { from: "gw", to: "ghost", label: "悬空连线" },
    { from: "gw", to: "gw", label: "自环" }
  ]
});

describe("分层架构图", () => {
  it("输出可直接栅格化的 SVG（带宽高、命名空间与字体）", () => {
    const svg = buildDiagramSvg(spec());
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toMatch(/width="\d+/);
    expect(svg).toMatch(/height="\d+/);
    expect(svg).toContain('font-family="Microsoft YaHei');
    expect(svg).toContain("压测系统架构");
    expect(svg).toContain("</svg>");
  });

  it("按声明顺序排布分层并为每层画分组框", () => {
    const svg = buildDiagramSvg(spec());
    const controlAt = svg.indexOf(">控制层<");
    const dataAt = svg.indexOf(">数据面<");
    const businessAt = svg.indexOf(">业务层<");
    expect(controlAt).toBeGreaterThan(-1);
    expect(controlAt).toBeLessThan(dataAt);
    expect(dataAt).toBeLessThan(businessAt);
    expect(svg).toContain("WireGuard 隧道");
    expect(svg).toContain("加密通道");
  });

  it("剔除指向未知节点与自身的连线", () => {
    const svg = buildDiagramSvg(spec());
    // 3 条合法连线被画出，悬空与自环不会产生连线
    const arrowed = (svg.match(/marker-end="url\(#diag-arrow\)"/g) || []).length;
    expect(arrowed).toBe(3);
    expect(svg).not.toContain("悬空连线");
    expect(svg).not.toContain("自环");
  });

  it("节点标签超长时折行，且 HTML/XML 特殊字符被转义", () => {
    const svg = buildDiagramSvg({
      layers: ["控制层"],
      nodes: [{ id: "a", label: "这是一个非常非常长的组件名称用于验证折行行为", layer: "控制层" }],
      edges: []
    });
    expect(svg).toContain("<text");
    expect(svg).not.toContain("这是一个非常非常长的组件名称用于验证折行行为</text>");

    const escaped = buildDiagramSvg({
      layers: ["控制层"],
      nodes: [{ id: "a", label: "<注入>&\"'", layer: "控制层" }],
      edges: []
    });
    expect(escaped).toContain("&lt;注入&gt;");
    expect(escaped).toContain("&amp;");
  });

  it("未声明分层顺序时按节点出现顺序补齐", () => {
    const svg = buildDiagramSvg({
      nodes: [
        { id: "b", label: "下游", layer: "下游层" },
        { id: "a", label: "上游", layer: "上游层" }
      ],
      edges: [{ from: "a", to: "b" }]
    });
    const downstream = svg.indexOf(">下游层<");
    const upstream = svg.indexOf(">上游层<");
    expect(downstream).toBeGreaterThan(-1);
    expect(downstream).toBeLessThan(upstream);
    // 未在 layers 中声明时连线按层序绘制，不会丢边。
    expect((svg.match(/marker-end="url\(#diag-arrow\)"/g) || []).length).toBe(1);
  });

  it("空节点直接返回空串，不产出残缺 SVG", () => {
    expect(buildDiagramSvg({ layers: [], nodes: [], edges: [] })).toBe("");
    expect(buildDiagramSvg({ nodes: [{ id: "", label: "", layer: "" }] })).toBe("");
  });
});
