// .docx template: parse the section skeleton, fill generated blocks back into
// a copy of the original file.
//
// docx 是 zip + OOXML XML，这里直接在原文件副本上回填，模板的样式、编号、
// 页眉页脚、logo 全部原样保留——这正是"严格按模板格式"要求的。
//
// 解析与回填分别走一遍 document.xml：解析只读，回填做 DOM 级手术。二者通过
// "body 元素下标"对齐，所以同一批字节上先 parse 后 fill 一定对得上。

import JSZip from "jszip";
import type { ReportBlock, ReportSectionSpec } from "./reportBlocks";

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const NS_CT = "http://schemas.openxmlformats.org/package/2006/content-types";
const REL_IMAGE_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

const EMU_PER_PIXEL = 9525;
// 插入图片的默认宽度：Word 页面去掉页边距后的常见可用宽度（约 15cm @96dpi）。
const IMAGE_WIDTH_PX = 567;
const IMAGE_WIDTH_EMU = IMAGE_WIDTH_PX * EMU_PER_PIXEL;

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

export type TemplateBlockKind = "heading" | "paragraph" | "table";

export type TemplateBlock = {
  index: number;
  kind: TemplateBlockKind;
  text: string;
  styleId?: string;
  level?: number;
};

export type ParsedTemplate = {
  fileName: string;
  blocks: TemplateBlock[];
  sections: ReportSectionSpec[];
  /** Heading paragraph element index for each section id (stable for these bytes). */
  headingIndex: Record<string, number>;
  /** Every heading element index, ascending — bounds each section's own body. */
  headingIndexes: number[];
  /** Style used for the template's own body paragraphs; new paragraphs reuse it. */
  defaultBodyStyleId?: string;
};

export type TemplateFillSection = {
  id: string;
  mode: "replace" | "keep" | "append";
  blocks: ReportBlock[];
};

/** Sections the template owns outright: their body is never replaced. */
const FIXED_TITLE_RE = /目录|术语|缩略语|缩略词|修订记录|版本历史|参考文档|参考资料|致谢|修订历史|变[更改]记录/i;

// ---------------------------------------------------------------- parse

export async function parseTemplate(bytes: Uint8Array, fileName: string): Promise<ParsedTemplate> {
  const zip = await JSZip.loadAsync(bytes);
  const documentFile = zip.file("word/document.xml");
  if (!documentFile) throw new Error("所选文件不是有效的 .docx 模板（缺少 word/document.xml）");
  const documentXML = await documentFile.async("string");
  const doc = new DOMParser().parseFromString(documentXML, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error("模板的 document.xml 解析失败，文件可能已损坏");
  }
  const body = firstElement(doc, "body", "document");
  if (!body) throw new Error("模板缺少文档正文");

  const outlineLevels = await readStyleOutlineLevels(zip);
  const elements = Array.from(body.children);

  const blocks: TemplateBlock[] = [];
  const headingIndex: Record<string, number> = {};
  const headingIndexes: number[] = [];
  const sections: ReportSectionSpec[] = [];
  const bodyStyleCounts = new Map<string, number>();

  // 第一遍：识别标题并把每个标题之后、下一个标题之前的段落算作该节正文。
  // 顺序很重要——先建立结构，再累加 guidance。
  const headingLevels: number[] = elements.map((element) =>
    element.localName === "p" ? headingLevelOf(element, attrOf(element, "pStyle", "val"), outlineLevels) : 0
  );
  elements.forEach((element, index) => {
    const level = headingLevels[index];
    if (level > 0) {
      const text = textOf(element).trim();
      const id = `s${index}`;
      headingIndex[id] = index;
      headingIndexes.push(index);
      sections.push({
        id,
        title: text || `章节 ${sections.length + 1}`,
        level,
        guidance: "",
        fixed: FIXED_TITLE_RE.test(text)
      });
      blocks.push({ index, kind: "heading", text, styleId: attrOf(element, "pStyle", "val"), level });
      return;
    }
    if (element.localName === "tbl") {
      // 表格属于模板固定内容：替换正文时保留原表。
      blocks.push({ index, kind: "table", text: tableText(element).slice(0, 500) });
      return;
    }
    if (element.localName !== "p") {
      blocks.push({ index, kind: "paragraph", text: "" });
      return;
    }
    const styleId = attrOf(element, "pStyle", "val");
    const text = textOf(element).trim();
    if (text && styleId) bodyStyleCounts.set(styleId, (bodyStyleCounts.get(styleId) || 0) + 1);
    blocks.push({ index, kind: "paragraph", text, styleId });

    const owner = sections.filter((section) => section.id && headingIndex[section.id] < index).pop();
    if (owner && text && !owner.fixed) {
      owner.guidance = `${owner.guidance || ""}${text}\n`.slice(0, 4000);
    }
  });

  if (!sections.length) throw new Error("模板中没有识别到任何标题层级（Word 标题 1/2 样式）");

  const defaultBodyStyleId = pickBodyStyle(bodyStyleCounts);
  return {
    fileName,
    blocks,
    sections: sections.map((section) => ({
      ...section,
      guidance: (section.guidance || "").trim(),
      fixed: Boolean(section.fixed)
    })),
    headingIndex,
    headingIndexes,
    defaultBodyStyleId
  };
}

// 新生成的段落要挂在模板自己的正文样式上。首选公认的正文样式，否则取出现
// 次数最多的那个——按出现顺序取第一个会误把封面/标题样式当成正文样式，
// 插进去的大段正文就会带着封面的版式。
const PREFERRED_BODY_STYLES = ["Normal", "正文", "BodyText", "Body", "a3"];

function pickBodyStyle(counts: Map<string, number>): string | undefined {
  if (!counts.size) return undefined;
  for (const preferred of PREFERRED_BODY_STYLES) {
    if (counts.has(preferred)) return preferred;
  }
  let best: { styleId: string; count: number } | undefined;
  for (const [styleId, count] of counts) {
    if (!best || count > best.count) best = { styleId, count };
  }
  return best?.styleId;
}

// ---------------------------------------------------------------- fill

/**
 * fillTemplate writes generated blocks into a copy of the template.
 *
 * images maps `${sectionId}#${blockIndex}` to a PNG data URL; only blocks that
 * have an entry are rendered as pictures, everything else falls back to text.
 */
export async function fillTemplate(
  bytes: Uint8Array,
  parsed: ParsedTemplate,
  sections: TemplateFillSection[],
  images: Record<string, string> = {}
): Promise<Blob> {
  const zip = await JSZip.loadAsync(bytes);
  const documentFile = zip.file("word/document.xml");
  if (!documentFile) throw new Error("模板缺少 word/document.xml");
  const doc = new DOMParser().parseFromString(await documentFile.async("string"), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error("模板的 document.xml 解析失败，无法回填内容");
  }
  const documentElement = doc.documentElement;
  declareNamespaces(documentElement);

  const body = firstElement(doc, "body", "document");
  if (!body) throw new Error("模板缺少文档正文");
  const elements = Array.from(body.children);

  const media: Array<{ path: string; base64: string; extension: string }> = [];
  const rels = await readRelationships(zip);
  let nextImageIndex = 1;

  // 先把每节的"标题节点 + 该节自有段落"算出来再动 DOM：一旦删除/插入，
  // elements 数组里的下标就对不上原文档了。
  const headingIndexes = parsed.headingIndexes;
  const plan: Array<{ section: TemplateFillSection; heading: Element; owned: Element[] }> = [];
  for (const section of sections) {
    if (section.mode === "keep" || !section.blocks.length) continue;
    const headingAt = parsed.headingIndex[section.id];
    const heading = headingAt === undefined ? undefined : elements[headingAt];
    if (!heading || heading.localName !== "p") continue;
    const nextHeadingAt = headingIndexes.find((value) => value > headingAt) ?? elements.length;
    const owned: Element[] = [];
    for (let cursor = headingAt + 1; cursor < nextHeadingAt; cursor++) {
      const element = elements[cursor];
      // 只替换段落；模板表格与分节符等保持原样。
      if (element && element.localName === "p") owned.push(element);
    }
    plan.push({ section, heading, owned });
  }

  for (const { section, heading, owned } of plan) {
    const fragment: Node[] = [];
    for (let blockIndex = 0; blockIndex < section.blocks.length; blockIndex++) {
      const block = section.blocks[blockIndex];
      const imageKey = `${section.id}#${blockIndex}`;
      if (block.type === "table" && block.headers?.length && block.rows?.length) {
        if (block.caption) fragment.push(captionParagraph(doc, block.caption, "above"));
        fragment.push(buildTable(doc, block.headers, block.rows));
        continue;
      }
      if (block.type === "figure" || block.type === "diagram") {
        const dataURL = images[imageKey];
        if (dataURL) {
          const converted = dataUrlToBase64(dataURL);
          const path = `word/media/image${nextImageIndex}.${converted.extension}`;
          // 关系文件在 word/_rels 下，Target 相对 word/ 目录，写成包内全路径
          // 会让 Word 找不到图片。
          const relId = addImageRelationship(rels, path.replace(/^word\//, ""));
          media.push({ path, base64: converted.base64, extension: converted.extension });
          fragment.push(imageParagraph(doc, relId, imageKey, nextImageIndex));
          nextImageIndex += 1;
        }
        if (block.caption) fragment.push(captionParagraph(doc, block.caption, "below"));
        continue;
      }
      if (block.text) {
        for (const line of block.text.split(/\n+/).map((item) => item.trim()).filter(Boolean)) {
          fragment.push(textParagraph(doc, line, parsed.defaultBodyStyleId));
        }
      }
    }
    if (!fragment.length) continue;

    if (section.mode === "replace") {
      for (const node of owned) node.remove();
      insertAfter(heading, fragment);
    } else {
      // append：模板正文保留，生成内容接在其后。
      insertAfter(owned[owned.length - 1] || heading, fragment);
    }
  }

  // w:sectPr 必须是 body 的最后一个子节点（Word 分节符）。
  const sectPr = body.getElementsByTagNameNS(NS_W, "sectPr")[0];
  if (sectPr && body.lastElementChild !== sectPr) body.appendChild(sectPr);

  zip.file("word/document.xml", XML_DECLARATION + new XMLSerializer().serializeToString(doc));
  for (const item of media) zip.file(item.path, item.base64, { base64: true });
  await writeRelationships(zip, rels);
  await ensureContentTypeDefaults(zip);

  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", compression: "DEFLATE" });
}

// ------------------------------------------------------------ XML helpers

function firstElement(doc: Document, localName: string, parentLocalName?: string): Element | null {
  const all = doc.getElementsByTagName("*");
  for (let index = 0; index < all.length; index++) {
    const candidate = all[index];
    if (candidate.localName !== localName) continue;
    if (!parentLocalName || candidate.parentElement?.localName === parentLocalName) return candidate;
  }
  return null;
}

function attrOf(element: Element, childLocalName: string, attributeLocalName: string): string | undefined {
  const child = element.getElementsByTagNameNS(NS_W, childLocalName)[0];
  if (!child) return undefined;
  return child.getAttributeNS(NS_W, attributeLocalName) || child.getAttribute(`w:${attributeLocalName}`) || undefined;
}

function textOf(element: Element): string {
  const parts = element.getElementsByTagNameNS(NS_W, "t");
  let text = "";
  for (let index = 0; index < parts.length; index++) text += parts[index].textContent || "";
  return text;
}

function tableText(element: Element): string {
  const cells = element.getElementsByTagNameNS(NS_W, "t");
  const values: string[] = [];
  for (let index = 0; index < cells.length && values.length < 6; index++) values.push((cells[index].textContent || "").trim());
  return values.join(" | ");
}

async function readStyleOutlineLevels(zip: JSZip): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const file = zip.file("word/styles.xml");
  if (!file) return map;
  const xml = await file.async("string");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const styles = doc.getElementsByTagNameNS(NS_W, "style");
  for (let index = 0; index < styles.length; index++) {
    const style = styles[index];
    const styleId = style.getAttributeNS(NS_W, "styleId");
    if (!styleId) continue;
    const outline = style.getElementsByTagNameNS(NS_W, "outlineLvl")[0];
    const outlineValue = outline ? outline.getAttributeNS(NS_W, "val") : "";
    const name = style.getElementsByTagNameNS(NS_W, "name")[0]?.getAttributeNS(NS_W, "val") || "";
    if (outlineValue !== "" && outlineValue !== null) {
      map.set(styleId, Number(outlineValue) + 1);
      continue;
    }
    const match = /^heading\s*(\d)|^标题\s*(\d)/i.exec(name);
    if (match) map.set(styleId, Number(match[1] || match[2]));
  }
  return map;
}

function headingLevelOf(element: Element, styleId: string | undefined, outlineLevels: Map<string, number>): number {
  const direct = element.getElementsByTagNameNS(NS_W, "outlineLvl")[0];
  if (direct) {
    const value = Number(direct.getAttributeNS(NS_W, "val"));
    if (Number.isFinite(value)) return value + 1;
  }
  if (styleId && outlineLevels.has(styleId)) return outlineLevels.get(styleId)!;
  if (styleId) {
    const match = /^(?:Heading|heading)\s*(\d)$/.exec(styleId) || /^标题\s*(\d)$/.exec(styleId);
    if (match) return Number(match[1]);
  }
  return 0;
}

function el(doc: Document, qualifiedName: string, namespace: string, attributes: Array<[string, string]> = []): Element {
  const element = doc.createElementNS(namespace, qualifiedName);
  for (const [name, value] of attributes) {
    element.setAttributeNS(namespace, name, value);
  }
  return element;
}

function textParagraph(doc: Document, text: string, styleId?: string): Element {
  const paragraph = el(doc, "w:p", NS_W);
  if (styleId) {
    const pPr = el(doc, "w:pPr", NS_W);
    pPr.appendChild(el(doc, "w:pStyle", NS_W, [["w:val", styleId]]));
    paragraph.appendChild(pPr);
  }
  const run = el(doc, "w:r", NS_W);
  const textNode = el(doc, "w:t", NS_W);
  textNode.setAttribute("xml:space", "preserve");
  textNode.textContent = text;
  run.appendChild(textNode);
  paragraph.appendChild(run);
  return paragraph;
}

function captionParagraph(doc: Document, caption: string, position: "above" | "below"): Element {
  const paragraph = el(doc, "w:p", NS_W);
  const pPr = el(doc, "w:pPr", NS_W);
  // 表题在表格上方（段后留白），图题在图片下方（段前留白）——与模板惯例一致。
  pPr.appendChild(el(doc, "w:spacing", NS_W, position === "above" ? [["w:after", "80"]] : [["w:before", "80"]]));
  pPr.appendChild(el(doc, "w:jc", NS_W, [["w:val", "center"]]));
  paragraph.appendChild(pPr);
  const run = el(doc, "w:r", NS_W);
  const rPr = el(doc, "w:rPr", NS_W);
  rPr.appendChild(el(doc, "w:b", NS_W));
  rPr.appendChild(el(doc, "w:sz", NS_W, [["w:val", "21"]]));
  run.appendChild(rPr);
  const textNode = el(doc, "w:t", NS_W);
  textNode.textContent = caption;
  run.appendChild(textNode);
  paragraph.appendChild(run);
  return paragraph;
}

function buildTable(doc: Document, headers: string[], rows: string[][]): Element {
  const table = el(doc, "w:tbl", NS_W);
  const tblPr = el(doc, "w:tblPr", NS_W);
  tblPr.appendChild(el(doc, "w:tblW", NS_W, [["w:w", "5000"], ["w:type", "pct"]]));
  const borders = el(doc, "w:tblBorders", NS_W);
  for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) {
    borders.appendChild(el(doc, `w:${side}`, NS_W, [["w:val", "single"], ["w:sz", "4"], ["w:color", "BFBFBF"]]));
  }
  tblPr.appendChild(borders);
  table.appendChild(tblPr);
  table.appendChild(el(doc, "w:tblGrid", NS_W));

  const makeRow = (values: string[], isHeader: boolean): Element => {
    const row = el(doc, "w:tr", NS_W);
    for (const value of values) {
      const cell = el(doc, "w:tc", NS_W);
      const tcPr = el(doc, "w:tcPr", NS_W);
      if (isHeader) tcPr.appendChild(el(doc, "w:shd", NS_W, [["w:val", "clear"], ["w:fill", "D9E2F3"]]));
      cell.appendChild(tcPr);
      const paragraph = textParagraph(doc, value === undefined || value === null ? "" : String(value));
      if (isHeader) {
        const run = paragraph.getElementsByTagNameNS(NS_W, "r")[0];
        if (run) {
          const rPr = el(doc, "w:rPr", NS_W);
          rPr.appendChild(el(doc, "w:b", NS_W));
          run.insertBefore(rPr, run.firstChild);
        }
      }
      cell.appendChild(paragraph);
      row.appendChild(cell);
    }
    return row;
  };

  table.appendChild(makeRow(headers, true));
  for (const row of rows) table.appendChild(makeRow(row, false));
  return table;
}

function imageParagraph(doc: Document, relId: string, name: string, id: number): Element {
  const cx = IMAGE_WIDTH_EMU;
  const cy = Math.round(IMAGE_WIDTH_EMU * 0.55);
  const paragraph = el(doc, "w:p", NS_W);
  const pPr = el(doc, "w:pPr", NS_W);
  pPr.appendChild(el(doc, "w:jc", NS_W, [["w:val", "center"]]));
  paragraph.appendChild(pPr);

  const run = el(doc, "w:r", NS_W);
  const drawing = el(doc, "w:drawing", NS_W);
  const inline = el(doc, "wp:inline", NS_WP, [["distT", "0"], ["distB", "0"], ["distL", "0"], ["distR", "0"]]);
  inline.appendChild(el(doc, "wp:extent", NS_WP, [["cx", String(cx)], ["cy", String(cy)]]));
  inline.appendChild(el(doc, "wp:effectExtent", NS_WP, [["l", "0"], ["t", "0"], ["r", "0"], ["b", "0"]]));
  inline.appendChild(el(doc, "wp:docPr", NS_WP, [["id", String(id)], ["name", name]]));
  const frameLocks = el(doc, "a:graphicFrameLocks", NS_A, [["noChangeAspect", "1"]]);
  const framePr = el(doc, "wp:cNvGraphicFramePr", NS_WP);
  framePr.appendChild(frameLocks);
  inline.appendChild(framePr);

  const graphic = el(doc, "a:graphic", NS_A);
  const graphicData = el(doc, "a:graphicData", NS_A, [["uri", NS_PIC]]);
  const pic = el(doc, "pic:pic", NS_PIC);
  const nvPicPr = el(doc, "pic:nvPicPr", NS_PIC);
  nvPicPr.appendChild(el(doc, "pic:cNvPr", NS_PIC, [["id", "0"], ["name", name]]));
  nvPicPr.appendChild(el(doc, "pic:cNvPicPr", NS_PIC));
  pic.appendChild(nvPicPr);

  const blipFill = el(doc, "pic:blipFill", NS_PIC);
  const blip = el(doc, "a:blip", NS_A);
  blip.setAttributeNS(NS_R, "r:embed", relId);
  const stretch = el(doc, "a:stretch", NS_A);
  stretch.appendChild(el(doc, "a:fillRect", NS_A));
  blipFill.appendChild(blip);
  blipFill.appendChild(stretch);
  pic.appendChild(blipFill);

  const spPr = el(doc, "pic:spPr", NS_PIC);
  const xfrm = el(doc, "a:xfrm", NS_A);
  xfrm.appendChild(el(doc, "a:off", NS_A, [["x", "0"], ["y", "0"]]));
  xfrm.appendChild(el(doc, "a:ext", NS_A, [["cx", String(cx)], ["cy", String(cy)]]));
  spPr.appendChild(xfrm);
  const prstGeom = el(doc, "a:prstGeom", NS_A, [["prst", "rect"]]);
  prstGeom.appendChild(el(doc, "a:avLst", NS_A));
  spPr.appendChild(prstGeom);
  pic.appendChild(spPr);

  graphicData.appendChild(pic);
  graphic.appendChild(graphicData);
  inline.appendChild(graphic);
  drawing.appendChild(inline);
  run.appendChild(drawing);
  paragraph.appendChild(run);
  return paragraph;
}

function declareNamespaces(documentElement: Element): void {
  const declarations: Array<[string, string]> = [
    ["xmlns:wp", NS_WP],
    ["xmlns:a", NS_A],
    ["xmlns:pic", NS_PIC],
    ["xmlns:r", NS_R],
    ["xmlns:w", NS_W]
  ];
  for (const [name, value] of declarations) {
    try {
      documentElement.setAttributeNS("http://www.w3.org/2000/xmlns/", name, value);
    } catch {
      // 已声明过就跳过：setAttributeNS 对重复前缀会抛错。
    }
  }
}

function insertAfter(reference: Node, nodes: Node[]): void {
  const parent = reference.parentNode;
  if (!parent) return;
  let cursor: Node = reference;
  for (const node of nodes) {
    parent.insertBefore(node, cursor.nextSibling);
    cursor = node;
  }
}

// ------------------------------------------------------ relationships

type Relationships = { root: Element; nextId: number; entries: Element[] };

function relIdSort(rel: string): number {
  const match = /^rId(\d+)$/.exec(rel);
  return match ? Number(match[1]) : 0;
}

async function readRelationships(zip: JSZip): Promise<Relationships> {
  const path = "word/_rels/document.xml.rels";
  const file = zip.file(path);
  const xml = file ? await file.async("string") : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_REL}"/>`;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const root = doc.documentElement;
  const entries = Array.from(root.getElementsByTagName("*")).filter((element) => element.localName === "Relationship");
  let nextId = 1;
  for (const entry of entries) {
    nextId = Math.max(nextId, relIdSort(entry.getAttribute("Id") || "") + 1);
  }
  return { root, nextId, entries };
}

function addImageRelationship(rels: Relationships, target: string): string {
  const ownerDocument = rels.root.ownerDocument!;
  const relationship = ownerDocument.createElementNS(NS_REL, "Relationship");
  const id = `rId${rels.nextId}`;
  rels.nextId += 1;
  relationship.setAttribute("Id", id);
  relationship.setAttribute("Type", REL_IMAGE_TYPE);
  relationship.setAttribute("Target", target);
  rels.root.appendChild(relationship);
  rels.entries.push(relationship);
  return id;
}

async function writeRelationships(zip: JSZip, rels: Relationships): Promise<void> {
  if (!rels.entries.length) return;
  const serialized = new XMLSerializer().serializeToString(rels.root.ownerDocument!);
  zip.file("word/_rels/document.xml.rels", serialized.startsWith("<?xml") ? serialized : XML_DECLARATION + serialized);
}

async function ensureContentTypeDefaults(zip: JSZip): Promise<void> {
  const path = "[Content_Types].xml";
  const file = zip.file(path);
  if (!file) return;
  const doc = new DOMParser().parseFromString(await file.async("string"), "application/xml");
  const root = doc.documentElement;
  const existing = Array.from(root.getElementsByTagName("*")).filter((element) => element.localName === "Default");
  for (const extension of ["png", "jpeg", "jpg", "gif"]) {
    const present = existing.some((element) => (element.getAttribute("Extension") || "").toLowerCase() === extension);
    if (present) continue;
    const node = doc.createElementNS(NS_CT, "Default");
    node.setAttribute("Extension", extension);
    node.setAttribute("ContentType", `image/${extension === "jpg" ? "jpeg" : extension}`);
    root.insertBefore(node, root.firstChild);
  }
  zip.file(path, XML_DECLARATION + new XMLSerializer().serializeToString(doc));
}

// --------------------------------------------------------------- misc

function dataUrlToBase64(dataURL: string): { base64: string; extension: string } {
  const match = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.*)$/.exec(dataURL);
  if (!match) throw new Error("图片数据格式不正确（需要 base64 data URL）");
  const mime = match[1].toLowerCase();
  // Word 里可靠嵌入的是位图；SVG 必须先在浏览器侧光栅化成 PNG。
  if (mime !== "png" && mime !== "jpeg" && mime !== "jpg") {
    throw new Error(`图片格式 ${mime} 无法嵌入 Word，请改用 PNG`);
  }
  return { base64: match[2], extension: mime === "jpeg" || mime === "jpg" ? "jpg" : "png" };
}
