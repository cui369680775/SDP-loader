// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { fillTemplate, parseTemplate, type ParsedTemplate } from "./docxTemplate";
import type { ReportBlock } from "./reportBlocks";

const NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "http://schemas.openxmlformats.org/package/2006/content-types";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${CT}">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${PKG_REL}">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${NS}">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`;

const paragraph = (style: string, text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${paragraph("Title", "性能测试报告封面")}
    ${paragraph("Heading1", "1. 测试概述")}
    ${paragraph("Normal", "本节写背景占位文字。")}
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>模板表格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    ${paragraph("Heading2", "1.1 核心测试指标")}
    ${paragraph("Normal", "二级正文占位。")}
    ${paragraph("Heading1", "2. 测试结果")}
    ${paragraph("Normal", "二级章节的正文占位。")}
    ${paragraph("Heading1", "目录")}
    ${paragraph("Normal", "目录条目模板文字。")}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>`;

async function buildFixture(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", CONTENT_TYPES);
  zip.file("word/document.xml", DOCUMENT);
  zip.file("word/styles.xml", STYLES);
  zip.file("word/_rels/document.xml.rels", DOCUMENT_RELS);
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

// 1×1 透明 PNG，够验证 media + rels 通路。
const PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const textBlock = (text: string): ReportBlock => ({
  type: "paragraph",
  text,
  evidence_refs: ["runs[0].data.basic"]
});

async function outputXml(parsed: ParsedTemplate, sections: Parameters<typeof fillTemplate>[2], images: Record<string, string> = {}) {
  const bytes = await buildFixture();
  const blob = await fillTemplate(bytes, parsed, sections, images);
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return {
    xml: await zip.file("word/document.xml")!.async("string"),
    rels: await zip.file("word/_rels/document.xml.rels")!.async("string"),
    contentTypes: await zip.file("[Content_Types].xml")!.async("string"),
    media: Object.keys(zip.files).filter((name) => name.startsWith("word/media/") && !name.endsWith("/"))
  };
}

describe("docx 模板解析", () => {
  it("按标题层级切分章节并保留模板固定内容", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    expect(parsed.sections.map((section) => section.title)).toEqual([
      "1. 测试概述",
      "1.1 核心测试指标",
      "2. 测试结果",
      "目录"
    ]);
    expect(parsed.sections.map((section) => section.level)).toEqual([1, 2, 1, 1]);
    const overview = parsed.sections.find((section) => section.title === "1. 测试概述")!;
    expect(overview.fixed).toBe(false);
    expect(overview.guidance).toContain("本节写背景占位文字。");
    expect(overview.guidance).not.toContain("二级正文占位");
    const toc = parsed.sections.find((section) => section.title === "目录")!;
    expect(toc.fixed).toBe(true);
    expect(toc.guidance).toBe("");
    // 正文样式取公认的正文样式，而不是模板里第一个段落样式（本例是封面 Title）。
    expect(parsed.defaultBodyStyleId).toBe("Normal");
  });

  it("没有标题层级的文件直接报错", async () => {
    const zip = new JSZip();
    zip.file("[Content_Types].xml", CONTENT_TYPES);
    zip.file("word/document.xml", `<w:document xmlns:w="${NS}"><w:body>${paragraph("Normal", "只有正文")}</w:body></w:document>`);
    zip.file("word/styles.xml", STYLES);
    const bytes = new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
    await expect(parseTemplate(bytes, "bad.docx")).rejects.toThrow("标题层级");
  });

  it("不是 docx 的文件给出可操作的错误", async () => {
    await expect(parseTemplate(new Uint8Array([1, 2, 3]), "x.docx")).rejects.toThrow();
  });
});

describe("docx 模板回填", () => {
  it("replace 模式替换本节正文，保留模板表格与子章节", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const overview = parsed.sections[0];
    const { xml } = await outputXml(parsed, [
      { id: overview.id, mode: "replace", blocks: [textBlock("生成的正文段落。"), { type: "table", headers: ["任务", "TPS"], rows: [["控制层", "150.00"]] }] }
    ]);
    expect(xml).toContain("生成的正文段落。");
    expect(xml).not.toContain("本节写背景占位文字。");
    expect(xml).toContain("模板表格");
    expect(xml).toContain("二级正文占位。");
    expect(xml).toContain("1.1 核心测试指标");
    expect(xml).toContain("模板表格");

    // 表格与标题顺序不变，插入内容紧跟标题。
    expect(xml.indexOf("生成的正文段落。")).toBeLessThan(xml.indexOf("模板表格"));
  });

  it("append 模式保留模板正文，生成内容接在其后", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const overview = parsed.sections[0];
    const { xml } = await outputXml(parsed, [{ id: overview.id, mode: "append", blocks: [textBlock("追加的正文。")] }]);
    expect(xml).toContain("本节写背景占位文字。");
    expect(xml).toContain("追加的正文。");
    expect(xml.indexOf("本节写背景占位文字。")).toBeLessThan(xml.indexOf("追加的正文。"));
  });

  it("keep 模式不动模板内容", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const before = await outputXml(parsed, []);
    const kept = await outputXml(parsed, [{ id: parsed.sections[0].id, mode: "keep", blocks: [textBlock("不该出现。")] }]);
    expect(kept.xml).not.toContain("不该出现。");
    expect(kept.xml).toBe(before.xml);
  });

  it("分节符仍是正文最后一个子节点", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const { xml } = await outputXml(parsed, [{ id: parsed.sections[0].id, mode: "replace", blocks: [textBlock("插入内容。")] }]);
    const bodyStart = xml.indexOf("<w:body");
    const bodyEnd = xml.indexOf("</w:body>");
    const sectIndex = xml.indexOf("<w:sectPr");
    expect(sectIndex).toBeGreaterThan(bodyStart);
    expect(sectIndex).toBeLessThan(bodyEnd);
    expect(xml.lastIndexOf("<w:p>")).toBeLessThan(sectIndex);
  });

  it("图片写入 media、rels 与内容类型表", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const section = parsed.sections[0];
    const { xml, rels, contentTypes, media } = await outputXml(
      parsed,
      [{ id: section.id, mode: "replace", blocks: [{ type: "figure", caption: "图 1-1 TPS 趋势", block_id: "figure:x:y" }] }],
      { [`${section.id}#0`]: PIXEL_PNG }
    );
    expect(media).toEqual(["word/media/image1.png"]);
    expect(rels).toContain("relationships/image");
    expect(rels).toContain('Target="media/image1.png"');
    expect(contentTypes).toContain('Extension="png"');
    expect(xml).toContain("<w:drawing>");
    expect(xml).toMatch(/r:embed="rId\d+"/);
    expect(xml).toContain("图 1-1 TPS 趋势");
  });

  it("缺少图片数据时仍导出图题，不写坏文件", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const section = parsed.sections[0];
    const { xml, media } = await outputXml(parsed, [
      { id: section.id, mode: "replace", blocks: [{ type: "figure", caption: "图 1-1 TPS 趋势", block_id: "figure:x:y" }] }
    ]);
    expect(media).toEqual([]);
    expect(xml).toContain("图 1-1 TPS 趋势");
    expect(xml).not.toContain("<w:drawing>");
  });

  it("表格块写出表头与数据行", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const section = parsed.sections[2];
    const { xml } = await outputXml(parsed, [
      {
        id: section.id,
        mode: "replace",
        blocks: [
          { type: "table", caption: "表 2-1 执行结果", headers: ["任务", "状态"], rows: [["控制层", "done"], ["隧道", "done"]] }
        ]
      }
    ]);
    expect(xml).toContain("表 2-1 执行结果");
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain(">任务<");
    expect(xml).toContain(">控制层<");
    expect(xml).toContain(">隧道<");
  });

  it("生成的正文按换行拆成多个段落", async () => {
    const parsed = await parseTemplate(await buildFixture(), "报告模板.docx");
    const section = parsed.sections[0];
    const { xml } = await outputXml(parsed, [{ id: section.id, mode: "replace", blocks: [textBlock("第一段。\n第二段。")] }]);
    expect(xml).toContain("第一段。");
    expect(xml).toContain("第二段。");
    const first = xml.indexOf("第一段。");
    const second = xml.indexOf("第二段。");
    expect(xml.slice(first, second)).toContain("</w:p>");
  });
});
