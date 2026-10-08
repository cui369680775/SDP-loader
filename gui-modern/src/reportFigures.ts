// Figure plumbing for the template report: block ids the model may cite, and
// SVG → PNG rasterization so charts and diagrams embed as real images in Word.

import type { BlockSpec, ReportBlock } from "./reportBlocks";
import type { ReportFigure } from "./reportExport";
import { buildDiagramSvg, type DiagramSpec } from "./reportDiagram";

const FONT_FAMILY = "Microsoft YaHei, PingFang SC, Segoe UI, sans-serif";

/**
 * Figure block ids are namespaced per record: two runs of the same specialty
 * produce the same base chart id, and the catalog must stay collision-free.
 * Shape: `figure:<recordId>:<baseFigureId>` / `diagram:<kind>:<recordId>`.
 */
export function makeFigureBlockId(recordId: string, figureId: string): string {
  return `figure:${recordId}:${figureId}`;
}

export function makeDiagramBlockId(recordId: string, kind: string): string {
  return `diagram:${recordId}:${kind}`;
}

export type PictureBlockId = { kind: "figure" | "diagram"; recordId: string; baseId: string };

export function parsePictureBlockId(blockId: string): PictureBlockId | null {
  const parts = String(blockId || "").split(":");
  if (parts.length < 3) return null;
  const kind = parts[0];
  if (kind !== "figure" && kind !== "diagram") return null;
  const recordId = parts[1];
  const baseId = parts.slice(2).join(":");
  if (!recordId || !baseId) return null;
  return { kind, recordId, baseId };
}

export function figureBlockSpecs(entries: Array<{ recordId: string; figures: ReportFigure[] }>): BlockSpec[] {
  const specs: BlockSpec[] = [];
  for (const entry of entries) {
    for (const figure of entry.figures) {
      if (!figure.id || !figure.svg) continue;
      specs.push({
        id: makeFigureBlockId(entry.recordId, figure.id),
        kind: "figure",
        title: figure.title || figure.id,
        record_id: entry.recordId
      });
    }
  }
  return specs;
}

export function diagramBlockSpecs(recordIds: string[]): BlockSpec[] {
  return recordIds.map((recordId) => ({
    id: makeDiagramBlockId(recordId, "architecture"),
    kind: "diagram",
    title: "系统架构图",
    record_id: recordId
  }));
}

/**
 * rasterizeSvgToPng renders standalone SVG markup to a PNG data URL.
 *
 * The chart engine emits `<svg viewBox>` without width/height, which an
 * <img> decodes at 0×0, so the size is injected here — along with the font
 * stack, since an SVG loaded through <img> does not inherit page CSS.
 */
export async function rasterizeSvgToPng(svg: string): Promise<string> {
  const sized = withExplicitSize(svg);
  const size = readSize(sized);
  // 2× for crisp print; Word downscales to 15cm anyway.
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前环境不支持画布渲染，无法生成报告图片");

  const blobURL = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await loadImage(blobURL);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(blobURL);
  }
  return canvas.toDataURL("image/png");
}

export function diagramSvg(spec: DiagramSpec): string {
  return buildDiagramSvg(spec);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片渲染失败"));
    image.src = src;
  });
}

function withExplicitSize(svg: string): string {
  if (!/<svg[\s>]/.test(svg)) return svg;
  const size = readSize(svg);
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length) return svg;
  const root = doc.documentElement;
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  if (!root.hasAttribute("xmlns")) root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  if (!root.hasAttribute("font-family")) root.setAttribute("font-family", FONT_FAMILY);
  return new XMLSerializer().serializeToString(doc);
}

function readSize(svg: string): { width: number; height: number } {
  const width = Number(/<svg[^>]*\swidth="(\d+(?:\.\d+)?)"/.exec(svg)?.[1]);
  const height = Number(/<svg[^>]*\sheight="(\d+(?:\.\d+)?)"/.exec(svg)?.[1]);
  if (width && height) return { width, height };
  const viewBox = /viewBox="([\d.\s-]+)"/.exec(svg)?.[1]?.trim().split(/\s+/).map(Number);
  if (viewBox && viewBox.length === 4 && viewBox[2] && viewBox[3]) {
    return { width: viewBox[2], height: viewBox[3] };
  }
  return { width: 760, height: 240 };
}

/** The image key fillTemplate expects for a given block position. */
export function imageKeyFor(sectionId: string, blockIndex: number): string {
  return `${sectionId}#${blockIndex}`;
}

/** Figure/diagram blocks that still need a raster before export. */
export function imageBlocksOf(blocks: ReportBlock[]): number[] {
  return blocks
    .map((block, index) => (block.type === "figure" || block.type === "diagram" ? index : -1))
    .filter((index) => index >= 0);
}
