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

const MAX_CANVAS_REPLY_BLOCKS = 128;

export const MAX_CANVAS_INK_STROKES = 128;

const MAX_CANVAS_STROKE_POINTS = 512;

const MAX_CANVAS_STROKE_LABEL_CHARS = 160;

export const MAX_CANVAS_INSTRUCTION_CHARS = 2000;

const MAX_CANVAS_SCREENSHOT_BYTES = 4 * 1024 * 1024;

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

export const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?Z?)?$/;

export const CURRENCY_RE =
  /^[+-]?\s*(?:[$€£¥]|USD|EUR|GBP)\s*\d[\d,]*(?:\.\d+)?$|^[+-]?\s*\d[\d,]*(?:\.\d+)?\s*(?:[$€£¥]|USD|EUR|GBP)$/;

export const PERCENT_RE = /^[+-]?\s*\d[\d,]*(?:\.\d+)?\s*%$/;

export const NUMBER_RE = /^[+-]?\s*\d[\d,]*(?:\.\d+)?$/;

const BLOCKED_PROPERTY_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'prototype',
]);

export const OVERLAY_STATES = new Set([
  'idle',
  'reading',
  'thinking',
  'writing',
]);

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

type MarkdownReplyBlockKind =
  | 'blockquote'
  | 'code'
  | 'heading'
  | 'list'
  | 'paragraph'
  | 'table';

/** Parsed section of an assistant Markdown reply addressable by ink steer strokes and inline actions. */
export type MarkdownReplyBlock = Readonly<{
  blockId: string;
  index: number;
  kind: MarkdownReplyBlockKind;
  lineEnd: number;
  lineStart: number;
  text: string;
}>;

/** Annotation stroke tool supported on the agent ink-steer overlay. */
export type InkSteerTool =
  | 'arrow'
  | 'callout'
  | 'circle'
  | 'pen'
  | 'scratchout';

/** Normalized canvas coordinate and optional stylus pressure sample along an ink steer stroke. */
export type InkSteerPoint = Readonly<{
  pressure?: number;
  x: number;
  y: number;
}>;

/** Single hand-drawn steer annotation attached to an assistant reply block or screenshot. */
export type InkSteerStroke = Readonly<{
  blockId?: string;
  color: string;
  id: string;
  label?: string;
  points: readonly InkSteerPoint[];
  tool: InkSteerTool;
  width: number;
}>;

/** Structured steer payload bundling drawn strokes, target blocks, and user instruction for the next model turn. */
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

/** Rendered SVG artifacts pairing user ink strokes alone and composited over a vetted screenshot. */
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

/** Axis-aligned bounding rectangle on a whiteboard canvas. */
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

/** Ephemeral agent highlight, cursor, or region overlay rendered atop a board canvas. */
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

/** Untrusted shape summary supplied when building board selection context for AI prompts. */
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

/** Compact prompt chip summarizing selected board frames and shapes for chat injection. */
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

/** Deterministic set of board mutation operations planned by an agent fairy action. */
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

/** Inferred formatting and header metadata for one column of a streamed Markdown chat table. */
export type ChatTableColumnMeta = Readonly<{
  currencySymbol?: string;
  format: ChatTableColumnFormat;
  header: string;
  index: number;
  slug: string;
  summaryFormula?: 'AVG' | 'SUM';
}>;

/** Parsed GFM table extracted incrementally from a streaming assistant response. */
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeNewlines(text: string): string {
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

export function sanitizeBoundedText(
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

/** Deterministically assigns a consistent accent color to a canvas actor identifier. */
export function resolveCanvasActorColor(actor: string): string {
  let hash = 2_166_136_261;
  for (let i = 0; i < actor.length; i += 1) {
    hash ^= actor.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  const index = (hash >>> 0) % ACTOR_PALETTE.length;
  return ACTOR_PALETTE[index] ?? '#2563eb';
}

/** Converts a Markdown table column header into a stable lowercase identifier. */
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

/** Validates that a screenshot data URL uses an allowed raster image MIME type within byte limits. */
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

export function isGfmSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|');
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

export function splitMarkdownTableRow(line: string): string[] {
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
