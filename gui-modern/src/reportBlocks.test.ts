import { describe, expect, it } from "vitest";
import {
  blocksOf,
  captionWithNumbers,
  chapterOf,
  domainLabel,
  isGeneratable,
  suggestRecordIdsForSection,
  warningsOf,
  type ReportBlock,
  type ReportSectionSpec,
  type SectionState
} from "./reportBlocks";

const records = [
  { id: "r-control", domain: "control" },
  { id: "r-tunnel", domain: "tunnel" },
  { id: "r-business", domain: "business" },
  { id: "r-wireguard", domain: "wireguard" }
];

const section = (id: string, title: string, level = 2, fixed = false): ReportSectionSpec => ({ id, title, level, fixed });

describe("章节与数据源映射", () => {
  it("按章节标题把专项记录映射到该节", () => {
    expect(suggestRecordIdsForSection(section("5.1", "控制面并发登录性能测试"), records)).toEqual(["r-control"]);
    expect(suggestRecordIdsForSection(section("5.3", "数据面最大网络吞吐量测试"), records)).toEqual(["r-tunnel"]);
    expect(suggestRecordIdsForSection(section("5.4", "业务长连接最大并发维持测试"), records)).toEqual(["r-business"]);
    expect(suggestRecordIdsForSection(section("5.2", "WireGuard 客户端 Ready 在线数测试"), records)).toEqual(["r-wireguard"]);
  });

  it("读不出专项的章节回退到全部记录", () => {
    expect(suggestRecordIdsForSection(section("1.1", "编写背景与目的"), records)).toHaveLength(4);
  });

  it("匹配不到该专项的记录时也回退到全部记录", () => {
    expect(suggestRecordIdsForSection(section("5.1", "控制面并发登录"), [{ id: "only-tunnel", domain: "tunnel" }])).toEqual(["only-tunnel"]);
  });

  it("模板固定内容不参与生成", () => {
    expect(isGeneratable(section("toc", "目录", 1, true))).toBe(false);
    expect(isGeneratable(section("5.1", "测试结果"))).toBe(true);
  });

  it("章节号取点号前的章号", () => {
    expect(chapterOf("5.1")).toBe("5");
    expect(chapterOf("12")).toBe("12");
    expect(chapterOf("")).toBe("");
  });

  it("专项中文名可读", () => {
    expect(domainLabel("tunnel")).toBe("网络链路");
    expect(domainLabel(undefined)).toBe("未标记");
  });
});

describe("图题表题编号", () => {
  const paragraph: ReportBlock = { type: "paragraph", text: "正文", evidence_refs: ["runs[0].data.basic"] };
  const table: ReportBlock = { type: "table", block_id: "table.run_matrix", caption: "执行结果" };
  const figure: ReportBlock = { type: "figure", block_id: "figure:r-control:control_tps_trend", caption: "TPS 趋势" };
  const numbered: ReportBlock = { type: "figure", block_id: "figure:x", caption: "图 9-9 已编号" };

  it("按章分组编号，表图各自计数", () => {
    const counters = captionWithNumbers(
      [section("5.1", "控制面"), section("5.2", "隧道"), section("6.1", "监控")],
      {
        "5.1": [paragraph, table, figure],
        "5.2": [paragraph, table],
        "6.1": [paragraph, figure]
      }
    );
    expect(counters[0].blocks[1].caption).toBe("表 5-1 执行结果");
    expect(counters[0].blocks[2].caption).toBe("图 5-1 TPS 趋势");
    expect(counters[1].blocks[1].caption).toBe("表 5-2 执行结果");
    expect(counters[2].blocks[1].caption).toBe("图 6-1 TPS 趋势");
  });

  it("模型自带的编号不会与后续自动编号撞号", () => {
    const numbered = captionWithNumbers(
      [{ id: "5.1", title: "压测结果", level: 2 }],
      { "5.1": [{ type: "figure", block_id: "figure.a", caption: "图5-2 TPS 趋势" }, { type: "figure", block_id: "figure.b" }] }
    );
    expect(numbered[0].blocks.map((block) => block.caption)).toEqual(["图5-2 TPS 趋势", "图 5-3"]);
  });

  it("模型自带的编号不被覆盖，无图题时只留编号", () => {
    const [result] = captionWithNumbers([section("5.1", "控制面")], { "5.1": [numbered, { ...figure, caption: "" }] });
    expect(result.blocks[0].caption).toBe("图 9-9 已编号");
    expect(result.blocks[1].caption).toBe("图 5-1");
  });

  it("固定章节与未生成章节不参与编号", () => {
    const counters = captionWithNumbers([section("toc", "目录", 1, true), section("5.1", "控制面")], {
      toc: [table],
      "5.1": [table]
    });
    expect(counters).toHaveLength(1);
    expect(counters[0].section.id).toBe("5.1");
    expect(counters[0].blocks[0].caption).toBe("表 5-1 执行结果");
  });
});

describe("章节状态读取", () => {
  it("没有结果时返回空列表与空告警", () => {
    expect(blocksOf(undefined)).toEqual([]);
    expect(blocksOf({ status: "pending", recordIds: [], mode: "replace" })).toEqual([]);
    expect(warningsOf(undefined)).toEqual([]);
  });

  it("同节内完全重复的块只保留一份", () => {
    const state = {
      status: "done" as const,
      recordIds: ["r1"],
      mode: "replace" as const,
      result: {
        section_id: "3.1",
        data_quality: "complete" as const,
        digest: "",
        blocks: [
          { type: "paragraph" as const, text: "延迟随并发升高而抬升。" },
          { type: "paragraph" as const, text: "延迟随并发升高而抬升。 " },
          { type: "table" as const, block_id: "table.acceptance" },
          { type: "table" as const, block_id: "table.acceptance" },
          { type: "table" as const, block_id: "table.run_matrix" }
        ]
      }
    };
    expect(blocksOf(state).map((block) => block.block_id || block.text)).toEqual([
      "延迟随并发升高而抬升。",
      "table.acceptance",
      "table.run_matrix"
    ]);
  });

  it("回传生成结果与告警", () => {
    const state: SectionState = {
      status: "done",
      recordIds: ["r-control"],
      mode: "replace",
      result: {
        section_id: "5.1",
        blocks: [{ type: "paragraph", text: "正文", evidence_refs: ["runs[0].data.basic"] }],
        data_quality: "partial",
        digest: "摘要",
        warnings: ["引用被剔除"]
      }
    };
    expect(blocksOf(state)).toHaveLength(1);
    expect(warningsOf(state)).toEqual(["引用被剔除"]);
  });
});
