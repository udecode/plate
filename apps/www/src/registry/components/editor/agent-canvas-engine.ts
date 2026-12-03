/**
 * Pure zero-import multimodal chat canvas engine shared byte-identically
 * across Free MIT (`apps/www/src/registry/components/editor/`), Pro
 * (`@plate-pro/board-workspace`), and Business (`@plate-business/security-kernel`).
 *
 * Strictly ES2023 + DOM (`"types": []`), zero external or sibling imports.
 * Formula evaluation and multi-view projections remain single-sourced in
 * `records-engine.ts`; this module emits canonical `LedgerTableNodeLike` and
 * `BasesQuerySpec` shapes that callers pass straight into `records-engine.ts`.
 */

export const BOARD_AGENT_OVERLAY_EVENT = 'board-agent-overlay' as const;

export const MAX_CANVAS_REPLY_BLOCKS = 128;
export const MAX_CANVAS_INK_STROKES = 128;
export const MAX_CANVAS_STROKE_POINTS = 512;
export const MAX_CANVAS_STROKE_LABEL_CHARS = 160;
export const MAX_CANVAS_INSTRUCTION_CHARS = 2000;
export const MAX_CANVAS_SCREENSHOT_BYTES = 4 * 1024 * 1024;
export const MAX_CANVAS_BOARD_SHAPES = 200;
export const MAX_CANVAS_OVERLAY_ACTOR_CHARS = 96;
export const MAX_CANVAS_OVERLAY_BOARD_ID_CHARS = 128;
export const MAX_CANVAS_OVERLAY_LABEL_CHARS = 120;
export const MAX_CANVAS_OVERLAY_TOOL_CHARS = 64;
export const MAX_CANVAS_OVERLAY_SHAPE_IDS = 64;
export const DEFAULT_CANVAS_OVERLAY_TTL_MS = 8000;
export const MIN_CANVAS_OVERLAY_TTL_MS = 250;
export const MAX_CANVAS_OVERLAY_TTL_MS = 60_000;
export const MAX_CANVAS_TABLE_COLS = 32;
export const MAX_CANVAS_TABLE_DATA_ROWS = 310;
export const MAX_CANVAS_TABLE_CELLS = 10_000;

const SAFE_COLOR_RE =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]{3,24})$/;
const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?Z?)?$/;
const CURRENCY_RE =
  /^[+-]?\s*(?:[$€£¥]|USD|EUR|GBP)\s*\d[\d,]*(?:\.\d+)?$|^[+-]?\s*\d[\d,]*(?:\.\d+)?\s*(?:[$€£¥]|USD|EUR|GBP)$/;
const PERCENT_RE = /^[+-]?\s*\d[\d,]*(?:\.\d+)?\s*%$/;
const NUMBER_RE = /^[+-]?\s*\d[\d,]*(?:\.\d+)?$/;
const BLOCKED_PROPERTY_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'prototype',
]);

const OVERLAY_STATES = new Set(['idle', 'reading', 'thinking', 'writing']);
const INK_STEER_TOOLS = new Set([
  'arrow',
  'callout',
  'circle',
  'pen',
  'scratchout',
]);
const ACTOR_PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#059669',
  '#d97706',
  '#dc2626',
  '#0891b2',
  '#db2777',
  '#4f46e5',
] as const;

export type MarkdownReplyBlockKind =
  | 'blockquote'
  | 'code'
  | 'heading'
  | 'list'
  | 'paragraph'
  | 'table';

export type MarkdownReplyBlock = Readonly<{
  blockId: string;
  index: number;
  kind: MarkdownReplyBlockKind;
  lineEnd: number;
  lineStart: number;
  text: string;
}>;

export type InkSteerTool =
  | 'arrow'
  | 'callout'
  | 'circle'
  | 'pen'
  | 'scratchout';

export type InkSteerPoint = Readonly<{
  pressure?: number;
  x: number;
  y: number;
}>;

export type InkSteerStroke = Readonly<{
  blockId?: string;
  color: string;
  id: string;
  label?: string;
  points: readonly InkSteerPoint[];
  tool: InkSteerTool;
  width: number;
}>;

export type AgentCanvasInkSteerPacket = Readonly<{
  createdAt: number;
  documentId?: string;
  instruction: string;
  packetId: string;
  revision?: string;
  roundId?: string;
  screenshotHeight?: number;
  screenshotWidth?: number;
  strokes: readonly InkSteerStroke[];
  targetBlockIds: readonly string[];
  targetKind: 'reply' | 'screenshot';
}>;

export type ScreenshotSteerSvgResult = Readonly<{
  embeddedScreenshot: boolean;
  height: number;
  inkAloneSvg: string;
  inkOnContextSvg: string;
  strokeCount: number;
  width: number;
}>;

export type BoardCanvasOverlayState =
  | 'idle'
  | 'reading'
  | 'thinking'
  | 'writing';

export type BoardCanvasRect = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

export type BoardCanvasPoint = Readonly<{
  x: number;
  y: number;
}>;

export type BoardCanvasOverlayPayload = Readonly<{
  actor: string;
  area?: BoardCanvasRect;
  boardId: string;
  color?: string;
  kind: 'clear' | 'highlight';
  label?: string;
  point?: BoardCanvasPoint;
  shapeIds?: readonly string[];
  state: BoardCanvasOverlayState;
  tool?: string;
  ts: number;
  ttlMs: number;
}>;

export type BoardCanvasShapeInput = Readonly<{
  frame?: string;
  height?: number;
  id?: string;
  label?: string;
  locked?: boolean;
  shapeId?: string;
  text?: string;
  type: string;
  width?: number;
  x?: number;
  y?: number;
}>;

export type BoardCanvasShapeSummary = Readonly<{
  frame?: string;
  height: number;
  locked: boolean;
  shapeId: string;
  text: string;
  type: string;
  width: number;
  x: number;
  y: number;
}>;

export type BoardSelectionContext = Readonly<{
  boardId: string;
  bounds: BoardCanvasRect | null;
  frameIds: readonly string[];
  shapeIds: readonly string[];
  shapes: readonly BoardCanvasShapeSummary[];
  truncated: boolean;
}>;

export type BoardChatPromptChip = Readonly<{
  boardId: string;
  chipId: string;
  frameIds: readonly string[];
  label: string;
  markdownRef: string;
  shapeIds: readonly string[];
  summaryLines: readonly string[];
}>;

export type BoardFairyActionKind =
  | 'cluster'
  | 'compare-matrix'
  | 'connect'
  | 'summarize-to-doc';

export type BoardFairyBatchOp =
  | Readonly<{
      height: number;
      label: string;
      op: 'create_frame';
      ref: string;
      width: number;
      x: number;
      y: number;
    }>
  | Readonly<{
      frameRef: string;
      op: 'move_to_frame';
      shapeId: string;
      x: number;
      y: number;
    }>
  | Readonly<{
      fromShapeId: string;
      label?: string;
      op: 'create_arrow';
      ref: string;
      toShapeId: string;
    }>
  | Readonly<{
      frameRef?: string;
      op: 'create_note';
      ref: string;
      text: string;
      x: number;
      y: number;
    }>;

export type BoardFairyActionPlan = Readonly<{
  action: BoardFairyActionKind;
  actor: string;
  boardId: string;
  fairyName: string;
  ops: readonly BoardFairyBatchOp[];
  overlay: BoardCanvasOverlayPayload;
  summaryMarkdown: string;
  targetShapeIds: readonly string[];
}>;

export type BoardArtifactSummary = Readonly<{
  boardId: string;
  blocks: ReadonlyArray<
    Readonly<{
      children: ReadonlyArray<Readonly<{ text: string }>>;
      type: 'h3' | 'p';
    }>
  >;
  frameCount: number;
  markdown: string;
  shapeCount: number;
}>;

export type ChatTableColumnFormat =
  | 'currency'
  | 'date'
  | 'number'
  | 'percent'
  | 'select'
  | 'text';

export type ChatTableColumnMeta = Readonly<{
  currencySymbol?: string;
  format: ChatTableColumnFormat;
  header: string;
  index: number;
  slug: string;
  summaryFormula?: 'AVG' | 'SUM';
}>;

export type StreamedMarkdownTable = Readonly<{
  cellCount: number;
  columns: readonly ChatTableColumnMeta[];
  complete: boolean;
  headers: readonly string[];
  id: string;
  index: number;
  rowIds: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  truncated: boolean;
  warning?: string;
}>;

export type ChatTableCellEdit = Readonly<{
  colIndex: number;
  rowIndex: number;
  value: string;
}>;

export type CanvasLedgerTableNode = Readonly<{
  children: ReadonlyArray<
    Readonly<{
      children: ReadonlyArray<
        Readonly<{
          children: ReadonlyArray<
            Readonly<{
              children: ReadonlyArray<Readonly<{ text: string }>>;
              type: 'p';
            }>
          >;
          type: 'td' | 'th';
        }>
      >;
      id: string;
      type: 'tr';
    }>
  >;
  id: string;
  type: 'table';
}>;

export type CanvasBasesViewPreset = Readonly<{
  chart?: Readonly<{
    agg: 'count' | 'sum';
    chartType: 'bar' | 'donut' | 'line';
    xField: string;
    yField?: string;
  }>;
  pivot?: Readonly<{
    agg: 'count' | 'sum';
    colFields?: readonly string[];
    rowFields: readonly string[];
    valueField?: string;
  }>;
  timeline?: Readonly<{
    endField?: string;
    startField: string;
  }>;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

function stripControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

function sanitizeBoundedText(
  value: unknown,
  maxChars: number
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

export function escapeCanvasXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function isSafeCanvasColor(value: unknown): value is string {
  return typeof value === 'string' && SAFE_COLOR_RE.test(value.trim());
}

export function resolveCanvasActorColor(actor: string): string {
  let hash = 2_166_136_261;
  for (let i = 0; i < actor.length; i += 1) {
    hash ^= actor.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  const index = (hash >>> 0) % ACTOR_PALETTE.length;
  return ACTOR_PALETTE[index] ?? '#2563eb';
}

export function slugifyCanvasColumnHeader(
  header: string,
  fallbackIndex: number
): string {
  const slug = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug || BLOCKED_PROPERTY_KEYS.has(slug)) {
    return `col_${fallbackIndex + 1}`;
  }
  return /^[0-9]/.test(slug) ? `col_${slug}` : slug;
}

export function isSafeScreenshotDataUrl(
  url: unknown,
  maxBytes = MAX_CANVAS_SCREENSHOT_BYTES
): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  const match = SAFE_RASTER_DATA_URL_RE.exec(trimmed);
  if (!match) return false;
  const base64Body = match[2] ?? '';
  if (base64Body.length === 0 || base64Body.length % 4 !== 0) return false;
  const padding = base64Body.endsWith('==')
    ? 2
    : base64Body.endsWith('=')
      ? 1
      : 0;
  const decodedBytes = Math.floor((base64Body.length * 3) / 4) - padding;
  return decodedBytes > 0 && decodedBytes <= maxBytes;
}

function isGfmSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|');
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Split an assistant Markdown reply into stable, block-anchored passages so
 * Ink strokes attach to logical blocks (`reply-<kind>-<ordinal>`) rather than
 * fixed viewport coordinates over reflowing prose.
 */
export function extractMarkdownReplyBlocks(
  markdown: string,
  options?: Readonly<{ maxBlocks?: number }>
): readonly MarkdownReplyBlock[] {
  const maxBlocks = Math.max(
    1,
    Math.min(
      MAX_CANVAS_REPLY_BLOCKS,
      options?.maxBlocks ?? MAX_CANVAS_REPLY_BLOCKS
    )
  );
  const lines = normalizeNewlines(markdown).split('\n');
  const blocks: MarkdownReplyBlock[] = [];
  const kindCounts = Object.create(null) as Record<string, number>;

  const pushBlock = (
    kind: MarkdownReplyBlockKind,
    lineStart: number,
    lineEnd: number,
    text: string
  ) => {
    const cleaned = text.trim();
    if (!cleaned || blocks.length >= maxBlocks) return;
    const ordinal = (kindCounts[kind] ?? 0) + 1;
    kindCounts[kind] = ordinal;
    blocks.push({
      blockId: `reply-${kind}-${ordinal}`,
      index: blocks.length,
      kind,
      lineEnd,
      lineStart,
      text: cleaned,
    });
  };

  let i = 0;
  while (i < lines.length && blocks.length < maxBlocks) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? '```';
      const start = i;
      const buf: string[] = [line];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        buf.push(cur);
        if (cur.trim().startsWith(fence)) {
          i += 1;
          break;
        }
        i += 1;
      }
      pushBlock('code', start, i - 1, buf.join('\n'));
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      pushBlock('heading', i, i, trimmed);
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isGfmSeparatorLine(lines[i + 1] ?? '')
    ) {
      const start = i;
      const buf: string[] = [line, lines[i + 1] ?? ''];
      i += 2;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        if (!cur.trim() || !cur.includes('|')) break;
        buf.push(cur);
        i += 1;
      }
      pushBlock('table', start, i - 1, buf.join('\n'));
      continue;
    }

    if (trimmed.startsWith('>')) {
      const start = i;
      const buf: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        buf.push(lines[i] ?? '');
        i += 1;
      }
      pushBlock('blockquote', start, i - 1, buf.join('\n'));
      continue;
    }

    if (/^(?:[-*+]\s+|\d+\.\s+)/.test(trimmed)) {
      const start = i;
      const buf: string[] = [];
      while (
        i < lines.length &&
        /^(?:[-*+]\s+|\d+\.\s+|\s{2,}\S)/.test(lines[i] ?? '')
      ) {
        buf.push(lines[i] ?? '');
        i += 1;
      }
      pushBlock('list', start, i - 1, buf.join('\n'));
      continue;
    }

    const start = i;
    const buf: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(`{3,}|~{3,})/.test(curTrim) ||
        /^#{1,6}\s+/.test(curTrim) ||
        curTrim.startsWith('>') ||
        /^(?:[-*+]\s+|\d+\.\s+)/.test(curTrim) ||
        (curTrim.includes('|') &&
          i + 1 < lines.length &&
          isGfmSeparatorLine(lines[i + 1] ?? ''))
      ) {
        break;
      }
      buf.push(cur);
      i += 1;
    }
    pushBlock('paragraph', start, i - 1, buf.join('\n'));
  }

  return blocks;
}

export function sanitizeInkSteerStroke(
  raw: unknown,
  fallbackIndex = 0
): InkSteerStroke | null {
  if (!isRecord(raw)) return null;
  const tool =
    typeof raw.tool === 'string' && INK_STEER_TOOLS.has(raw.tool)
      ? (raw.tool as InkSteerTool)
      : null;
  if (!tool) return null;
  if (!Array.isArray(raw.points) || raw.points.length === 0) return null;

  const points: InkSteerPoint[] = [];
  for (const pt of raw.points) {
    if (points.length >= MAX_CANVAS_STROKE_POINTS) break;
    if (!isRecord(pt) || !isFiniteNumber(pt.x) || !isFiniteNumber(pt.y)) {
      continue;
    }
    const pressure = isFiniteNumber(pt.pressure)
      ? clamp(pt.pressure, 0.05, 1)
      : undefined;
    points.push({
      ...(pressure === undefined ? {} : { pressure }),
      x: clamp(pt.x, 0, 1),
      y: clamp(pt.y, 0, 1),
    });
  }
  if (points.length === 0) return null;

  const id = sanitizeBoundedText(raw.id, 64) ?? `stroke-${fallbackIndex + 1}`;
  const color = isSafeCanvasColor(raw.color) ? raw.color.trim() : '#dc2626';
  const width = isFiniteNumber(raw.width) ? clamp(raw.width, 1, 24) : 3;
  const blockId = sanitizeBoundedText(raw.blockId, 96);
  const label = sanitizeBoundedText(raw.label, MAX_CANVAS_STROKE_LABEL_CHARS);

  return {
    ...(blockId ? { blockId } : {}),
    color,
    id,
    ...(label ? { label } : {}),
    points,
    tool,
    width,
  };
}

/**
 * Build a validated, client-SVG-free Ink steer packet for either an assistant
 * reply (block-anchored) or a screenshot/UI card (normalized `[0..1]` vector
 * strokes). Call `renderScreenshotSteerSvg` to derive SVG on demand.
 */
export function buildInkSteerPacket(
  input: Readonly<{
    createdAt?: number;
    documentId?: string;
    instruction: string;
    packetId?: string;
    revision?: string;
    roundId?: string;
    screenshotHeight?: number;
    screenshotWidth?: number;
    strokes: readonly unknown[];
    targetBlockIds?: readonly string[];
    targetKind: 'reply' | 'screenshot';
  }>
): AgentCanvasInkSteerPacket {
  const strokes: InkSteerStroke[] = [];
  for (let i = 0; i < input.strokes.length; i += 1) {
    if (strokes.length >= MAX_CANVAS_INK_STROKES) break;
    const stroke = sanitizeInkSteerStroke(input.strokes[i], i);
    if (stroke) strokes.push(stroke);
  }

  const blockIdSet = new Set<string>();
  for (const id of input.targetBlockIds ?? []) {
    const cleaned = sanitizeBoundedText(id, 96);
    if (cleaned) blockIdSet.add(cleaned);
  }
  for (const stroke of strokes) {
    if (stroke.blockId) blockIdSet.add(stroke.blockId);
  }

  const instruction =
    sanitizeBoundedText(input.instruction, MAX_CANVAS_INSTRUCTION_CHARS) ??
    'Apply the marked edits.';
  const createdAt = isFiniteNumber(input.createdAt)
    ? Math.trunc(input.createdAt)
    : Date.now();
  const packetId =
    sanitizeBoundedText(input.packetId, 96) ?? `ink-steer-${createdAt}`;
  const documentId = sanitizeBoundedText(input.documentId, 128);
  const revision = sanitizeBoundedText(input.revision, 128);
  const roundId = sanitizeBoundedText(input.roundId, 128);
  const screenshotWidth = isFiniteNumber(input.screenshotWidth)
    ? clamp(Math.round(input.screenshotWidth), 64, 4096)
    : undefined;
  const screenshotHeight = isFiniteNumber(input.screenshotHeight)
    ? clamp(Math.round(input.screenshotHeight), 64, 4096)
    : undefined;

  return {
    createdAt,
    ...(documentId ? { documentId } : {}),
    instruction,
    packetId,
    ...(revision ? { revision } : {}),
    ...(roundId ? { roundId } : {}),
    ...(screenshotHeight === undefined ? {} : { screenshotHeight }),
    ...(screenshotWidth === undefined ? {} : { screenshotWidth }),
    strokes,
    targetBlockIds: [...blockIdSet],
    targetKind: input.targetKind,
  };
}

function formatCoord(value: number): string {
  return Number(value.toFixed(2)).toString();
}

function renderStrokeSvgElement(
  stroke: InkSteerStroke,
  width: number,
  height: number
): string {
  const scaled = stroke.points.map((pt) => ({
    x: pt.x * width,
    y: pt.y * height,
  }));
  const first = scaled[0];
  if (!first) return '';
  const last = scaled.at(-1) ?? first;
  const color = escapeCanvasXml(stroke.color);
  const sw = formatCoord(stroke.width);

  if (stroke.tool === 'circle' && scaled.length >= 2) {
    let minX = first.x;
    let maxX = first.x;
    let minY = first.y;
    let maxY = first.y;
    for (const pt of scaled) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const rx = Math.max(6, (maxX - minX) / 2);
    const ry = Math.max(6, (maxY - minY) / 2);
    return `<ellipse cx="${formatCoord(cx)}" cy="${formatCoord(cy)}" rx="${formatCoord(rx)}" ry="${formatCoord(ry)}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`;
  }

  if (stroke.tool === 'arrow' && scaled.length >= 2) {
    const angle = Math.atan2(last.y - first.y, last.x - first.x);
    const headLen = Math.max(10, stroke.width * 3.5);
    const leftX = last.x - headLen * Math.cos(angle - Math.PI / 6);
    const leftY = last.y - headLen * Math.sin(angle - Math.PI / 6);
    const rightX = last.x - headLen * Math.cos(angle + Math.PI / 6);
    const rightY = last.y - headLen * Math.sin(angle + Math.PI / 6);
    const path = `M ${formatCoord(first.x)} ${formatCoord(first.y)} L ${formatCoord(last.x)} ${formatCoord(last.y)} M ${formatCoord(leftX)} ${formatCoord(leftY)} L ${formatCoord(last.x)} ${formatCoord(last.y)} L ${formatCoord(rightX)} ${formatCoord(rightY)}`;
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`;
  }

  const d = scaled
    .map(
      (pt, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${formatCoord(pt.x)} ${formatCoord(pt.y)}`
    )
    .join(' ');
  const dash = stroke.tool === 'scratchout' ? ' stroke-dasharray="6 4"' : '';
  const pathEl = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dash} />`;

  if (!stroke.label) return pathEl;
  const labelX = clamp(last.x + 8, 8, Math.max(8, width - 160));
  const labelY = clamp(last.y - 6, 16, Math.max(16, height - 8));
  return `${pathEl}<text x="${formatCoord(labelX)}" y="${formatCoord(labelY)}" fill="${color}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${escapeCanvasXml(stroke.label)}</text>`;
}

/**
 * Derive deterministic, XML-escaped vector SVGs (`inkAloneSvg` and
 * `inkOnContextSvg`) strictly from validated strokes. Only verified base64
 * raster screenshots (`data:image/(png|jpeg|webp);base64,...`) are embedded.
 */
export function renderScreenshotSteerSvg(
  input: Readonly<{
    contextLabel?: string;
    height?: number;
    screenshotDataUrl?: string;
    strokes: readonly InkSteerStroke[];
    width?: number;
  }>
): ScreenshotSteerSvgResult {
  const width = clamp(Math.round(input.width ?? 800), 64, 4096);
  const height = clamp(Math.round(input.height ?? 500), 64, 4096);
  const validStrokes: InkSteerStroke[] = [];
  for (let i = 0; i < input.strokes.length; i += 1) {
    if (validStrokes.length >= MAX_CANVAS_INK_STROKES) break;
    const cleaned = sanitizeInkSteerStroke(input.strokes[i], i);
    if (cleaned) validStrokes.push(cleaned);
  }

  const markup = validStrokes
    .map((stroke) => renderStrokeSvgElement(stroke, width, height))
    .join('');

  const inkAloneSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${markup}</svg>`;

  const safeScreenshotUrl =
    typeof input.screenshotDataUrl === 'string' &&
    isSafeScreenshotDataUrl(input.screenshotDataUrl)
      ? input.screenshotDataUrl.trim()
      : null;
  const embeddedScreenshot = safeScreenshotUrl !== null;
  const safeLabel = sanitizeBoundedText(input.contextLabel, 120);
  const contextBg = safeScreenshotUrl
    ? `<image href="${escapeCanvasXml(safeScreenshotUrl)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet" />`
    : `<rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#f8fafc" stroke="#e2e8f0" />${
        safeLabel
          ? `<text x="16" y="28" fill="#475569" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="600">${escapeCanvasXml(safeLabel)}</text>`
          : ''
      }`;

  const inkOnContextSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${contextBg}${markup}</svg>`;

  return {
    embeddedScreenshot,
    height,
    inkAloneSvg,
    inkOnContextSvg,
    strokeCount: validStrokes.length,
    width,
  };
}

function parseCanvasRect(raw: unknown): BoardCanvasRect | null {
  if (!isRecord(raw)) return null;
  if (
    !isFiniteNumber(raw.x) ||
    !isFiniteNumber(raw.y) ||
    !isFiniteNumber(raw.width) ||
    !isFiniteNumber(raw.height) ||
    raw.width < 0 ||
    raw.height < 0
  ) {
    return null;
  }
  return {
    height: raw.height,
    width: raw.width,
    x: raw.x,
    y: raw.y,
  };
}

function parseCanvasPoint(raw: unknown): BoardCanvasPoint | null {
  if (!isRecord(raw)) return null;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) return null;
  return { x: raw.x, y: raw.y };
}

/**
 * Validate and clamp a `BoardCanvasOverlayPayload` using the exact bounds and
 * shape of `api/pro/registry/board-workspace/board-overlay.ts`.
 */
export function sanitizeBoardOverlayPayload(
  raw: unknown
): BoardCanvasOverlayPayload | null {
  if (!isRecord(raw)) return null;
  const actor = sanitizeBoundedText(raw.actor, MAX_CANVAS_OVERLAY_ACTOR_CHARS);
  const boardId = sanitizeBoundedText(
    raw.boardId,
    MAX_CANVAS_OVERLAY_BOARD_ID_CHARS
  );
  const kind =
    raw.kind === 'clear' || raw.kind === 'highlight' ? raw.kind : null;
  const state =
    typeof raw.state === 'string' && OVERLAY_STATES.has(raw.state)
      ? (raw.state as BoardCanvasOverlayState)
      : null;
  if (!actor || !boardId || !kind || !state || !isFiniteNumber(raw.ts)) {
    return null;
  }

  const rawTtl = isFiniteNumber(raw.ttlMs)
    ? raw.ttlMs
    : DEFAULT_CANVAS_OVERLAY_TTL_MS;
  const ttlMs = Math.min(
    MAX_CANVAS_OVERLAY_TTL_MS,
    Math.max(MIN_CANVAS_OVERLAY_TTL_MS, Math.round(rawTtl))
  );

  const area = raw.area === undefined ? undefined : parseCanvasRect(raw.area);
  if (raw.area !== undefined && !area) return null;

  const point =
    raw.point === undefined ? undefined : parseCanvasPoint(raw.point);
  if (raw.point !== undefined && !point) return null;

  let shapeIds: readonly string[] | undefined;
  if (raw.shapeIds !== undefined) {
    if (!Array.isArray(raw.shapeIds)) return null;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of raw.shapeIds) {
      if (unique.length >= MAX_CANVAS_OVERLAY_SHAPE_IDS) break;
      const cleaned = sanitizeBoundedText(item, 128);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        unique.push(cleaned);
      }
    }
    shapeIds = unique;
  }

  const label = sanitizeBoundedText(raw.label, MAX_CANVAS_OVERLAY_LABEL_CHARS);
  const tool = sanitizeBoundedText(raw.tool, MAX_CANVAS_OVERLAY_TOOL_CHARS);
  if (raw.color !== undefined && !isSafeCanvasColor(raw.color)) {
    return null;
  }
  const color = isSafeCanvasColor(raw.color) ? raw.color.trim() : undefined;

  return {
    actor,
    ...(area ? { area } : {}),
    boardId,
    ...(color ? { color } : {}),
    kind,
    ...(label ? { label } : {}),
    ...(point ? { point } : {}),
    ...(shapeIds && shapeIds.length > 0 ? { shapeIds } : {}),
    state,
    ...(tool ? { tool } : {}),
    ts: raw.ts,
    ttlMs,
  };
}

export function renderBoardCanvasOverlaySvg(
  overlays: readonly BoardCanvasOverlayPayload[],
  options?: Readonly<{ height?: number; width?: number }>
): string {
  const width = clamp(Math.round(options?.width ?? 960), 64, 4096);
  const height = clamp(Math.round(options?.height ?? 600), 64, 4096);
  const parts: string[] = [];

  for (const overlay of overlays) {
    const clean = sanitizeBoardOverlayPayload(overlay);
    if (!clean || clean.kind !== 'highlight') continue;
    const color = escapeCanvasXml(
      clean.color ?? resolveCanvasActorColor(clean.actor)
    );
    const labelText = clean.label
      ? `${clean.actor}: ${clean.label}`
      : clean.actor;
    if (clean.area) {
      const x = clamp(clean.area.x, 0, width);
      const y = clamp(clean.area.y, 0, height);
      const w = clamp(clean.area.width, 8, Math.max(8, width - x));
      const h = clamp(clean.area.height, 8, Math.max(8, height - y));
      parts.push(
        `<g data-actor="${escapeCanvasXml(clean.actor)}" data-board-id="${escapeCanvasXml(clean.boardId)}">` +
          `<rect x="${formatCoord(x)}" y="${formatCoord(y)}" width="${formatCoord(w)}" height="${formatCoord(h)}" rx="6" fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-width="2" stroke-dasharray="6 4" />` +
          `<text x="${formatCoord(x + 6)}" y="${formatCoord(Math.max(14, y - 6))}" fill="${color}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600">${escapeCanvasXml(labelText)}</text>` +
          '</g>'
      );
    } else if (clean.point) {
      const px = clamp(clean.point.x, 0, width);
      const py = clamp(clean.point.y, 0, height);
      parts.push(
        `<g data-actor="${escapeCanvasXml(clean.actor)}" data-board-id="${escapeCanvasXml(clean.boardId)}">` +
          `<circle cx="${formatCoord(px)}" cy="${formatCoord(py)}" r="6" fill="${color}" />` +
          `<text x="${formatCoord(px + 10)}" y="${formatCoord(py + 4)}" fill="${color}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600">${escapeCanvasXml(labelText)}</text>` +
          '</g>'
      );
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
}

export function extractBoardSelectionContext(
  input: Readonly<{
    boardId: string;
    selectedShapeIds?: readonly string[];
    shapes: readonly BoardCanvasShapeInput[];
  }>
): BoardSelectionContext {
  const boardId =
    sanitizeBoundedText(input.boardId, MAX_CANVAS_OVERLAY_BOARD_ID_CHARS) ??
    'board-main';
  const selectedFilter =
    input.selectedShapeIds && input.selectedShapeIds.length > 0
      ? new Set(input.selectedShapeIds)
      : null;

  const shapes: BoardCanvasShapeSummary[] = [];
  const shapeIds: string[] = [];
  const frameIds: string[] = [];
  let truncated = false;

  for (let i = 0; i < input.shapes.length; i += 1) {
    const raw = input.shapes[i];
    if (!raw) continue;
    const shapeId =
      sanitizeBoundedText(raw.shapeId ?? raw.id, 128) ?? `shape-${i + 1}`;
    if (selectedFilter && !selectedFilter.has(shapeId)) continue;
    if (shapes.length >= MAX_CANVAS_BOARD_SHAPES) {
      truncated = true;
      break;
    }
    const text = sanitizeBoundedText(raw.text ?? raw.label, 240) ?? raw.type;
    const frame = sanitizeBoundedText(raw.frame, 128);
    const x = isFiniteNumber(raw.x) ? raw.x : 0;
    const y = isFiniteNumber(raw.y) ? raw.y : 0;
    const width = isFiniteNumber(raw.width) && raw.width > 0 ? raw.width : 160;
    const height =
      isFiniteNumber(raw.height) && raw.height > 0 ? raw.height : 96;

    shapes.push({
      ...(frame ? { frame } : {}),
      height,
      locked: raw.locked === true,
      shapeId,
      text,
      type: raw.type,
      width,
      x,
      y,
    });
    shapeIds.push(shapeId);
    if (raw.type === 'boardFrame' || raw.type === 'frame') {
      frameIds.push(shapeId);
    }
  }

  let bounds: BoardCanvasRect | null = null;
  if (shapes.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const s of shapes) {
      if (s.x < minX) minX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.x + s.width > maxX) maxX = s.x + s.width;
      if (s.y + s.height > maxY) maxY = s.y + s.height;
    }
    bounds = {
      height: Math.max(0, maxY - minY),
      width: Math.max(0, maxX - minX),
      x: minX,
      y: minY,
    };
  }

  return {
    boardId,
    bounds,
    frameIds,
    shapeIds,
    shapes,
    truncated,
  };
}

export function buildBoardChatPromptChip(
  context: BoardSelectionContext
): BoardChatPromptChip {
  const count = context.shapes.length;
  const firstFrame = context.shapes.find(
    (s) => s.type === 'boardFrame' || s.type === 'frame'
  );
  const label = firstFrame
    ? `${firstFrame.text} (${count})`
    : `Board cluster (${count} ${count === 1 ? 'item' : 'items'})`;
  const summaryLines = context.shapes
    .slice(0, 8)
    .map((s) => `- [${s.type}] ${s.text}`);
  const chipId = `board-chip-${context.boardId}-${context.shapeIds.slice(0, 3).join('_') || 'empty'}`;
  const markdownRef = `@board:${context.boardId}[${context.shapeIds.slice(0, 6).join(',')}]`;

  return {
    boardId: context.boardId,
    chipId,
    frameIds: context.frameIds,
    label,
    markdownRef,
    shapeIds: context.shapeIds,
    summaryLines,
  };
}

export function planBoardFairyAction(
  input: Readonly<{
    action: BoardFairyActionKind;
    actor: string;
    context: BoardSelectionContext;
    fairyName?: string;
    nowMs?: number;
  }>
): BoardFairyActionPlan {
  const actor =
    sanitizeBoundedText(input.actor, MAX_CANVAS_OVERLAY_ACTOR_CHARS) ??
    'agent:fairy';
  const fairyName = sanitizeBoundedText(input.fairyName, 40) ?? 'Pip';
  const nowMs = isFiniteNumber(input.nowMs)
    ? Math.trunc(input.nowMs)
    : Date.now();
  const baseX = input.context.bounds?.x ?? 40;
  const baseY = input.context.bounds?.y ?? 40;
  const nonFrames = input.context.shapes.filter(
    (s) => s.type !== 'boardFrame' && s.type !== 'frame' && !s.locked
  );
  const ops: BoardFairyBatchOp[] = [];
  let overlayLabel = `${fairyName} planning`;
  let summaryMarkdown = '';

  if (input.action === 'cluster') {
    const frameRef = '$frame_cluster_1';
    const cols = Math.max(1, Math.min(3, nonFrames.length));
    const rows = Math.max(1, Math.ceil(nonFrames.length / cols));
    ops.push({
      height: rows * 120 + 64,
      label: `${fairyName}: Clustered Group`,
      op: 'create_frame',
      ref: frameRef,
      width: cols * 190 + 48,
      x: baseX,
      y: baseY,
    });
    nonFrames.forEach((shape, idx) => {
      ops.push({
        frameRef,
        op: 'move_to_frame',
        shapeId: shape.shapeId,
        x: 24 + (idx % cols) * 190,
        y: 44 + Math.floor(idx / cols) * 120,
      });
    });
    overlayLabel = `${fairyName} clustered ${nonFrames.length} shapes`;
    summaryMarkdown = `### ${fairyName} cluster plan\n\nGrouped ${nonFrames.length} board items into one frame.`;
  } else if (input.action === 'connect') {
    for (let i = 0; i < nonFrames.length - 1; i += 1) {
      const from = nonFrames[i];
      const to = nonFrames[i + 1];
      if (!from || !to) continue;
      ops.push({
        fromShapeId: from.shapeId,
        label: `step ${i + 1}`,
        op: 'create_arrow',
        ref: `$arrow_${i + 1}`,
        toShapeId: to.shapeId,
      });
    }
    overlayLabel = `${fairyName} wired ${ops.length} links`;
    summaryMarkdown = `### ${fairyName} flow connections\n\nLinked ${nonFrames.length} shapes with ${ops.length} directed arrows.`;
  } else if (input.action === 'compare-matrix') {
    const frameRef = '$frame_matrix_1';
    ops.push({
      height: 260,
      label: `${fairyName}: Tradeoff Matrix`,
      op: 'create_frame',
      ref: frameRef,
      width: 440,
      x: baseX + 24,
      y: baseY + 24,
    });
    const labels = nonFrames.slice(0, 4).map((s) => s.text);
    (labels.length > 0 ? labels : ['Option A', 'Option B']).forEach(
      (text, idx) => {
        ops.push({
          frameRef,
          op: 'create_note',
          ref: `$matrix_note_${idx + 1}`,
          text: `Compare: ${text}`,
          x: 24 + (idx % 2) * 200,
          y: 48 + Math.floor(idx / 2) * 100,
        });
      }
    );
    overlayLabel = `${fairyName} drafted tradeoff matrix`;
    summaryMarkdown = `### ${fairyName} comparison matrix\n\nBuilt a comparison frame from ${nonFrames.length} selected items.`;
  } else {
    const summary = projectBoardArtifactSummary({
      boardId: input.context.boardId,
      shapes: input.context.shapes,
    });
    overlayLabel = `${fairyName} summarized ${input.context.shapes.length} items`;
    summaryMarkdown = summary.markdown;
  }

  const overlay: BoardCanvasOverlayPayload = {
    actor,
    ...(input.context.bounds ? { area: input.context.bounds } : {}),
    boardId: input.context.boardId,
    color: resolveCanvasActorColor(actor),
    kind: 'highlight',
    label: overlayLabel,
    ...(input.context.shapeIds.length > 0
      ? {
          shapeIds: input.context.shapeIds.slice(
            0,
            MAX_CANVAS_OVERLAY_SHAPE_IDS
          ),
        }
      : {}),
    state: 'writing',
    tool: `board_${input.action}`,
    ts: nowMs,
    ttlMs: DEFAULT_CANVAS_OVERLAY_TTL_MS,
  };

  return {
    action: input.action,
    actor,
    boardId: input.context.boardId,
    fairyName,
    ops,
    overlay,
    summaryMarkdown,
    targetShapeIds: input.context.shapeIds,
  };
}

export function projectBoardArtifactSummary(
  input: Readonly<{
    boardId: string;
    shapes: readonly BoardCanvasShapeSummary[];
  }>
): BoardArtifactSummary {
  const frames = input.shapes.filter(
    (s) => s.type === 'boardFrame' || s.type === 'frame'
  );
  const byFrame = new Map<string, BoardCanvasShapeSummary[]>();
  const loose: BoardCanvasShapeSummary[] = [];

  for (const shape of input.shapes) {
    if (shape.type === 'boardFrame' || shape.type === 'frame') continue;
    if (shape.frame) {
      const list = byFrame.get(shape.frame) ?? [];
      list.push(shape);
      byFrame.set(shape.frame, list);
    } else {
      loose.push(shape);
    }
  }

  const lines: string[] = [];
  const blocks: Array<{
    children: ReadonlyArray<Readonly<{ text: string }>>;
    type: 'h3' | 'p';
  }> = [];

  for (const frame of frames) {
    lines.push(`### ${frame.text}`);
    blocks.push({ children: [{ text: frame.text }], type: 'h3' });
    const members = byFrame.get(frame.shapeId) ?? [];
    for (const member of members) {
      lines.push(`- ${member.text}`);
      blocks.push({ children: [{ text: `- ${member.text}` }], type: 'p' });
    }
    lines.push('');
  }

  if (loose.length > 0) {
    lines.push('### Unframed items');
    blocks.push({ children: [{ text: 'Unframed items' }], type: 'h3' });
    for (const shape of loose) {
      lines.push(`- ${shape.text}`);
      blocks.push({ children: [{ text: `- ${shape.text}` }], type: 'p' });
    }
  }

  return {
    blocks,
    boardId: input.boardId,
    frameCount: frames.length,
    markdown: lines.join('\n').trim(),
    shapeCount: input.shapes.length,
  };
}

function inferColumnFormat(
  values: readonly string[]
): Readonly<{ currencySymbol?: string; format: ChatTableColumnFormat }> {
  const nonEmpty = values
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && !v.startsWith('='));
  if (nonEmpty.length === 0) return { format: 'text' };

  if (nonEmpty.every((v) => ISO_DATE_RE.test(v))) {
    return { format: 'date' };
  }
  if (nonEmpty.every((v) => CURRENCY_RE.test(v))) {
    const symMatch = /[$€£¥]/.exec(nonEmpty[0] ?? '');
    return {
      currencySymbol: symMatch?.[0] ?? '$',
      format: 'currency',
    };
  }
  if (nonEmpty.every((v) => PERCENT_RE.test(v))) {
    return { format: 'percent' };
  }
  if (nonEmpty.every((v) => NUMBER_RE.test(v))) {
    return { format: 'number' };
  }
  const distinct = new Set(nonEmpty.map((v) => v.toLowerCase()));
  if (
    nonEmpty.length >= 3 &&
    distinct.size >= 2 &&
    distinct.size <= Math.min(6, Math.ceil(nonEmpty.length * 0.6)) &&
    nonEmpty.every((v) => v.length <= 28)
  ) {
    return { format: 'select' };
  }
  return { format: 'text' };
}

export function buildChatTableOverrideKey(
  tableIndex: number,
  rowIndex: number,
  colSlug: string
): string {
  return `${tableIndex}:${rowIndex}:${colSlug}`;
}

/**
 * Incrementally extract GFM pipe tables from streaming or finished assistant
 * Markdown. Skips fenced code blocks, omits an unterminated trailing line
 * until `flush: true`, preserves caller cell overrides across appended rows,
 * matches `records-engine.ts` `slugifyColumnHeader`, and caps output to
 * `records-engine.ts`'s 10,000-cell (`310` data rows x `32` cols) budget.
 */
export function extractStreamedMarkdownTables(
  markdown: string,
  options?: Readonly<{
    flush?: boolean;
    maxCols?: number;
    maxDataRows?: number;
    overrides?: Readonly<Record<string, string>>;
  }>
): readonly StreamedMarkdownTable[] {
  const flush = options?.flush ?? true;
  const maxCols = clamp(
    Math.trunc(options?.maxCols ?? MAX_CANVAS_TABLE_COLS),
    1,
    MAX_CANVAS_TABLE_COLS
  );
  const maxDataRows = clamp(
    Math.trunc(options?.maxDataRows ?? MAX_CANVAS_TABLE_DATA_ROWS),
    1,
    MAX_CANVAS_TABLE_DATA_ROWS
  );
  const overrides = options?.overrides;
  const normalized = normalizeNewlines(markdown);
  const endsWithNewline = normalized.endsWith('\n');
  const rawLines = normalized.split('\n');
  const lines =
    !flush && !endsWithNewline && rawLines.length > 0
      ? rawLines.slice(0, -1)
      : rawLines;

  const tables: StreamedMarkdownTable[] = [];
  let inFence: string | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (inFence) {
      if (trimmed.startsWith(inFence)) inFence = null;
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1] ?? '```';
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isGfmSeparatorLine(lines[i + 1] ?? '')
    ) {
      const rawHeaders = splitMarkdownTableRow(line);
      let truncated = false;
      const headers = rawHeaders
        .slice(0, maxCols)
        .map((h, idx) => h || `Column ${idx + 1}`);
      if (rawHeaders.length > maxCols) truncated = true;

      const usedSlugs = new Set<string>();
      const slugs = headers.map((header, idx) => {
        const base = slugifyCanvasColumnHeader(header, idx);
        let candidate = base;
        let suffix = 2;
        while (usedSlugs.has(candidate)) {
          candidate = `${base}_${suffix}`;
          suffix += 1;
        }
        usedSlugs.add(candidate);
        return candidate;
      });

      const tableIndex = tables.length;
      const rows: string[][] = [];
      const rowIds: string[] = [];
      let cellCount = headers.length;
      i += 2;

      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        const rowTrim = rowLine.trim();
        if (!rowTrim || !rowTrim.includes('|')) break;

        if (
          rows.length >= maxDataRows ||
          cellCount + headers.length > MAX_CANVAS_TABLE_CELLS - headers.length
        ) {
          truncated = true;
          i += 1;
          continue;
        }

        const rawCells = splitMarkdownTableRow(rowLine);
        if (rawCells.length > headers.length) truncated = true;
        const rowIdx = rows.length;
        const normalizedRow: string[] = [];
        for (let c = 0; c < headers.length; c += 1) {
          const slug = slugs[c] ?? `col_${c + 1}`;
          const overrideKey = buildChatTableOverrideKey(
            tableIndex,
            rowIdx,
            slug
          );
          const overrideVal =
            overrides && Object.hasOwn(overrides, overrideKey)
              ? overrides[overrideKey]
              : undefined;
          normalizedRow.push(
            overrideVal !== undefined ? overrideVal : (rawCells[c] ?? '')
          );
        }
        rows.push(normalizedRow);
        rowIds.push(`chat-table-${tableIndex}-row-${rowIdx}`);
        cellCount += headers.length;
        i += 1;
      }

      const columns: ChatTableColumnMeta[] = headers.map((header, colIdx) => {
        const colValues = rows.map((r) => r[colIdx] ?? '');
        const inferred = inferColumnFormat(colValues);
        const summaryFormula =
          inferred.format === 'currency' || inferred.format === 'number'
            ? 'SUM'
            : inferred.format === 'percent'
              ? 'AVG'
              : undefined;
        return {
          ...(inferred.currencySymbol
            ? { currencySymbol: inferred.currencySymbol }
            : {}),
          format: inferred.format,
          header,
          index: colIdx,
          slug: slugs[colIdx] ?? `col_${colIdx + 1}`,
          ...(summaryFormula ? { summaryFormula } : {}),
        };
      });

      const complete = flush || i < lines.length;
      tables.push({
        cellCount,
        columns,
        complete,
        headers,
        id: `chat-table-${tableIndex}`,
        index: tableIndex,
        rowIds,
        rows,
        truncated,
        ...(truncated
          ? {
              warning: `Table clipped to ${maxDataRows} rows x ${maxCols} columns (${MAX_CANVAS_TABLE_CELLS} cell ledger budget).`,
            }
          : {}),
      });
      continue;
    }

    i += 1;
  }

  return tables;
}

function columnIndexToLetter(index: number): string {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

/**
 * Build a canonical Plate `LedgerTableNodeLike` ready to pass directly into
 * `records-engine.ts`'s `evaluateLedgerTable(node)`.
 */
export function buildLedgerTableNode(
  table: StreamedMarkdownTable,
  options?: Readonly<{ includeSummaryRow?: boolean }>
): CanvasLedgerTableNode {
  const makeCell = (type: 'td' | 'th', text: string) => ({
    children: [{ children: [{ text }], type: 'p' as const }],
    type,
  });

  const headerRow = {
    children: table.headers.map((header) => makeCell('th', header)),
    id: `${table.id}-header`,
    type: 'tr' as const,
  };

  const dataRows = table.rows.map((row, rowIdx) => ({
    children: table.headers.map((_, colIdx) =>
      makeCell('td', row[colIdx] ?? '')
    ),
    id: table.rowIds[rowIdx] ?? `${table.id}-row-${rowIdx}`,
    type: 'tr' as const,
  }));

  const includeSummaryRow =
    (options?.includeSummaryRow ?? true) &&
    table.rows.length > 0 &&
    table.columns.some((col) => col.summaryFormula !== undefined) &&
    (table.rows.length + 2) * table.headers.length <= MAX_CANVAS_TABLE_CELLS;

  const allRows = [headerRow, ...dataRows];
  if (includeSummaryRow) {
    const startRow = 2;
    const endRow = table.rows.length + 1;
    const summaryCells = table.columns.map((col, colIdx) => {
      if (colIdx === 0 && !col.summaryFormula) {
        return makeCell('td', 'Total');
      }
      if (col.summaryFormula) {
        const colLetter = columnIndexToLetter(colIdx);
        return makeCell(
          'td',
          `=${col.summaryFormula}(${colLetter}${startRow}:${colLetter}${endRow})`
        );
      }
      return makeCell('td', '');
    });
    allRows.push({
      children: summaryCells,
      id: `${table.id}-summary`,
      type: 'tr' as const,
    });
  }

  return {
    children: allRows,
    id: table.id,
    type: 'table',
  };
}

/**
 * Derive default `records-engine.ts` `Timeline`, `Chart`, and `Pivot` view
 * field bindings from a `StreamedMarkdownTable`'s exact column slugs.
 */
export function buildDefaultChatTableViews(
  table: StreamedMarkdownTable
): CanvasBasesViewPreset {
  const labelCol =
    table.columns.find((c) => c.format === 'text' || c.format === 'select') ??
    table.columns[0];
  const numericCol = table.columns.find(
    (c) =>
      c.format === 'currency' || c.format === 'number' || c.format === 'percent'
  );
  const groupCol = table.columns.find((c) => c.format === 'select') ?? labelCol;
  const dateCols = table.columns.filter((c) => c.format === 'date');

  return {
    ...(labelCol && numericCol
      ? {
          chart: {
            agg: 'sum' as const,
            chartType: 'bar' as const,
            xField: labelCol.slug,
            yField: numericCol.slug,
          },
        }
      : {}),
    ...(groupCol
      ? {
          pivot: {
            agg: numericCol ? ('sum' as const) : ('count' as const),
            rowFields: [groupCol.slug],
            ...(numericCol ? { valueField: numericCol.slug } : {}),
          },
        }
      : {}),
    ...(dateCols[0]
      ? {
          timeline: {
            ...(dateCols[1] ? { endField: dateCols[1].slug } : {}),
            startField: dateCols[0].slug,
          },
        }
      : {}),
  };
}

/**
 * Pure immutable single-cell edit on a `StreamedMarkdownTable`, returning both
 * the updated table (with refreshed column metadata) and the stable override
 * key so local edits survive subsequent streaming flushes.
 */
export function applyChatTableCellEdit(
  table: StreamedMarkdownTable,
  edit: ChatTableCellEdit
): Readonly<{
  overrideKey: string;
  table: StreamedMarkdownTable;
}> {
  if (
    edit.rowIndex < 0 ||
    edit.rowIndex >= table.rows.length ||
    edit.colIndex < 0 ||
    edit.colIndex >= table.headers.length
  ) {
    return { overrideKey: '', table };
  }

  const col = table.columns[edit.colIndex];
  const colSlug = col?.slug ?? `col_${edit.colIndex + 1}`;
  const overrideKey = buildChatTableOverrideKey(
    table.index,
    edit.rowIndex,
    colSlug
  );

  const nextRows = table.rows.map((row, rIdx) => {
    if (rIdx !== edit.rowIndex) return row;
    return row.map((cell, cIdx) =>
      cIdx === edit.colIndex ? edit.value : cell
    );
  });

  const nextColumns: ChatTableColumnMeta[] = table.columns.map((c, cIdx) => {
    if (cIdx !== edit.colIndex) return c;
    const inferred = inferColumnFormat(nextRows.map((r) => r[cIdx] ?? ''));
    const summaryFormula =
      inferred.format === 'currency' || inferred.format === 'number'
        ? 'SUM'
        : inferred.format === 'percent'
          ? 'AVG'
          : undefined;
    return {
      ...(inferred.currencySymbol
        ? { currencySymbol: inferred.currencySymbol }
        : {}),
      format: inferred.format,
      header: c.header,
      index: c.index,
      slug: c.slug,
      ...(summaryFormula ? { summaryFormula } : {}),
    };
  });

  return {
    overrideKey,
    table: {
      ...table,
      columns: nextColumns,
      rows: nextRows,
    },
  };
}
