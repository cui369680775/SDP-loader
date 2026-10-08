// Structured node/edge model → layered architecture diagram SVG.
//
// 与 reportExport 的图表引擎同一套视觉语言（配色、字号、坐标），这样嵌进
// Word 的架构图和报告里的曲线图看起来是一套东西。纯字符串生成，可在 node
// 环境下直接单测；浏览器侧再把 SVG 光栅化成 PNG 嵌入 docx。

export type DiagramNode = {
  id: string;
  label: string;
  layer: string;
  note?: string;
};

export type DiagramEdge = {
  from: string;
  to: string;
  label?: string;
};

export type DiagramSpec = {
  title?: string;
  layers: string[];
  nodes: DiagramNode[];
  edges: DiagramEdge[];
};

const FONT = "Microsoft YaHei, PingFang SC, Segoe UI, sans-serif";
const LAYER_LABEL_WIDTH = 96;
const NODE_WIDTH = 148;
const NODE_HEIGHT = 52;
const NODE_GAP = 28;
const ROW_GAP = 68;
const PAD_X = 20;
const PAD_Y = 24;
const TITLE_HEIGHT = 34;

// 与图表面板一致的克制配色：分层用低饱和底色，文字统一深灰。
const LAYER_FILLS = ["#eff6ff", "#f0fdf4", "#fffbeb", "#fdf2f8", "#f5f3ff", "#f8fafc"];
const LAYER_STROKES = ["#93c5fd", "#86efac", "#fcd34d", "#f9a8d4", "#c4b5fd", "#cbd5e1"];
const TEXT_COLOR = "#334155";
const NOTE_COLOR = "#64748b";
const EDGE_COLOR = "#94a3b8";
const EDGE_LABEL_COLOR = "#475467";

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// CJK 基本等宽，按字符数折行即可；ASCII 单词不切开，避免出现 "Contro / l"。
function wrapLabel(text: string, perLine: number): string[] {
  const clean = String(text || "").trim();
  if (!clean) return [""];
  const lines: string[] = [];
  let current = "";
  const tokens = clean.match(/[A-Za-z0-9_.\-/]+|\s+|[^\s]/g) || [clean];
  for (const token of tokens) {
    const candidate = current + token;
    const width = [...candidate].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e80 ? 1 : 0.55), 0);
    if (current && width > perLine) {
      lines.push(current.trim());
      current = token.trimStart();
    } else {
      current = candidate;
    }
    if (lines.length >= 3) break;
  }
  if (current.trim() && lines.length < 3) lines.push(current.trim());
  if (!lines.length) lines.push(clean);
  return lines;
}

type LaidOutNode = DiagramNode & { x: number; y: number; lines: string[] };

/**
 * buildDiagramSvg renders a layered architecture diagram.
 *
 * Layers run top to bottom; nodes inside a layer are laid out left to right
 * and centered as a group, so the picture reads the same way the knowledge
 * base describes SDP: 控制层 → 数据面 → 业务层.
 */
export function buildDiagramSvg(spec: DiagramSpec): string {
  const nodes = (spec.nodes || []).filter((node) => node && node.id && node.label);
  if (!nodes.length) return "";

  const declaredLayers = (spec.layers || []).map((layer) => layer.trim()).filter(Boolean);
  const presentLayers: string[] = [];
  const seen = new Set<string>();
  const layerOf = new Map<string, string>();
  for (const node of nodes) {
    const layer = (node.layer || "").trim() || declaredLayers[0] || "其他";
    layerOf.set(node.id, layer);
    if (!seen.has(layer)) {
      seen.add(layer);
      presentLayers.push(layer);
    }
  }
  // 声明顺序优先，未声明的层按出现顺序补在后面。
  const orderedLayers = [...declaredLayers.filter((layer) => seen.has(layer)), ...presentLayers.filter((layer) => !declaredLayers.includes(layer))];

  const rows = orderedLayers.map((layer, rowIndex) => {
    const members = nodes.filter((node) => layerOf.get(node.id) === layer);
    const contentWidth = members.length * NODE_WIDTH + Math.max(0, members.length - 1) * NODE_GAP;
    const laidOut: LaidOutNode[] = [];
    let x = LAYER_LABEL_WIDTH + PAD_X;
    for (const node of members) {
      laidOut.push({ ...node, x, y: PAD_Y + TITLE_HEIGHT + rowIndex * (NODE_HEIGHT + ROW_GAP), lines: wrapLabel(node.label, 8) });
      x += NODE_WIDTH + NODE_GAP;
    }
    return { layer, rowIndex, nodes: laidOut, contentWidth };
  });

  const widest = Math.max(...rows.map((row) => LAYER_LABEL_WIDTH + PAD_X + row.contentWidth), 520);
  const width = widest + PAD_X;
  const height = PAD_Y + TITLE_HEIGHT + rows.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP + PAD_Y + 12;
  const centerYOf = (node: LaidOutNode) => node.y + NODE_HEIGHT / 2;
  const nodeIndex = new Map<string, LaidOutNode>();
  for (const row of rows) {
    for (const node of row.nodes) nodeIndex.set(node.id, node);
  }

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escapeXml(FONT)}">`);
  parts.push(`<defs><marker id="diag-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${EDGE_COLOR}"/></marker></defs>`);
  parts.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);

  if (spec.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="14" font-weight="600" fill="${TEXT_COLOR}">${escapeXml(spec.title)}</text>`);
  }

  for (const row of rows) {
    const fill = LAYER_FILLS[row.rowIndex % LAYER_FILLS.length];
    const stroke = LAYER_STROKES[row.rowIndex % LAYER_STROKES.length];
    const rowTop = PAD_Y + TITLE_HEIGHT + row.rowIndex * (NODE_HEIGHT + ROW_GAP) - 14;
    parts.push(`<rect x="${LAYER_LABEL_WIDTH + 4}" y="${rowTop}" width="${width - LAYER_LABEL_WIDTH - PAD_X - 8}" height="${NODE_HEIGHT + 28}" rx="8" fill="${fill}" stroke="${stroke}" stroke-dasharray="4 3"/>`);
    parts.push(`<text x="${LAYER_LABEL_WIDTH - 8}" y="${rowTop + (NODE_HEIGHT + 28) / 2}" text-anchor="end" font-size="13" font-weight="600" fill="${TEXT_COLOR}">${escapeXml(row.layer)}</text>`);
    for (const node of row.nodes) {
      const lines = node.lines;
      const firstY = node.y + NODE_HEIGHT / 2 - (lines.length - 1) * 8 + 5;
      parts.push(`<rect x="${node.x}" y="${node.y}" width="${NODE_WIDTH}" height="${NODE_HEIGHT}" rx="6" fill="#ffffff" stroke="${stroke}" stroke-width="1.5"/>`);
      lines.forEach((line, index) => {
        parts.push(`<text x="${node.x + NODE_WIDTH / 2}" y="${firstY + index * 16}" text-anchor="middle" font-size="12.5" fill="${TEXT_COLOR}">${escapeXml(line)}</text>`);
      });
      if (node.note) {
        parts.push(`<text x="${node.x + NODE_WIDTH / 2}" y="${node.y + NODE_HEIGHT + 13}" text-anchor="middle" font-size="10.5" fill="${NOTE_COLOR}">${escapeXml(node.note.slice(0, 18))}</text>`);
      }
    }
  }

  for (const edge of spec.edges || []) {
    const from = nodeIndex.get(edge.from);
    const to = nodeIndex.get(edge.to);
    if (!from || !to || from.id === to.id) continue;
    const fallbackLayer = orderedLayers[0] || "";
    const fromLayer = layerOf.get(from.id) || fallbackLayer;
    const toLayer = layerOf.get(to.id) || fallbackLayer;
    const fromIndex = orderedLayers.indexOf(fromLayer);
    const toIndex = orderedLayers.indexOf(toLayer);
    const x1 = from.x + NODE_WIDTH / 2;
    const y1 = from.y + NODE_HEIGHT;
    const x2 = to.x + NODE_WIDTH / 2;
    const y2 = to.y;
    let d: string;
    if (toIndex > fromIndex) {
      // 下一层：从底边中心垂直到上边中心。
      d = `M ${x1} ${y1} C ${x1} ${y1 + 24}, ${x2} ${y2 - 24}, ${x2} ${y2 - 2}`;
    } else if (toIndex < fromIndex) {
      // 反向（自下而上）：从右侧绕行，避免与下行箭头重叠。
      const startX = from.x + NODE_WIDTH;
      const startY = centerYOf(from);
      const endX = to.x + NODE_WIDTH;
      const endY = centerYOf(to);
      d = `M ${startX} ${startY} C ${startX + 40} ${startY}, ${endX + 40} ${endY}, ${endX} ${endY}`;
    } else {
      // 同层：从右到左的水平连线，走盒子下方。
      const startX = from.x + NODE_WIDTH / 2;
      const startY = from.y + NODE_HEIGHT;
      const endX = to.x + NODE_WIDTH / 2;
      const endY = to.y;
      d = `M ${startX} ${startY} L ${startX} ${startY + 16} L ${endX} ${startY + 16} L ${endX} ${endY - 2}`;
    }
    parts.push(`<path d="${d}" fill="none" stroke="${EDGE_COLOR}" stroke-width="1.6" marker-end="url(#diag-arrow)"/>`);
    if (edge.label) {
      const labelX = (x1 + x2) / 2;
      const labelY = (y1 + y2) / 2;
      const label = edge.label.slice(0, 14);
      parts.push(`<rect x="${labelX - (label.length * 6 + 8) / 2}" y="${labelY - 9}" width="${label.length * 6 + 8}" height="16" rx="3" fill="#ffffff" opacity="0.92"/>`);
      parts.push(`<text x="${labelX}" y="${labelY + 3}" text-anchor="middle" font-size="10.5" fill="${EDGE_LABEL_COLOR}">${escapeXml(label)}</text>`);
    }
  }

  parts.push("</svg>");
  return parts.join("");
}
