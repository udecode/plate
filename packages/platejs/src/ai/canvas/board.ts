import { isRecord } from '../../internal/engine-kit';
import {
  isFiniteNumber,
  sanitizeBoundedText,
  isSafeCanvasColor,
  clamp,
  escapeCanvasXml,
  resolveCanvasActorColor,
  formatCoord,
} from './drawing';

const MAX_CANVAS_BOARD_SHAPES = 200;

const MAX_CANVAS_OVERLAY_ACTOR_CHARS = 96;

const MAX_CANVAS_OVERLAY_BOARD_ID_CHARS = 128;

const MAX_CANVAS_OVERLAY_LABEL_CHARS = 120;

const MAX_CANVAS_OVERLAY_TOOL_CHARS = 64;

const MAX_CANVAS_OVERLAY_SHAPE_IDS = 64;

const DEFAULT_CANVAS_OVERLAY_TTL_MS = 8000;

const MIN_CANVAS_OVERLAY_TTL_MS = 250;

const MAX_CANVAS_OVERLAY_TTL_MS = 60_000;

const OVERLAY_STATES = new Set(['idle', 'reading', 'thinking', 'writing']);

type BoardCanvasOverlayState = 'idle' | 'reading' | 'thinking' | 'writing';

/** Axis-aligned bounding rectangle on a whiteboard canvas. */
export type BoardCanvasRect = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

type BoardCanvasPoint = Readonly<{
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

type BoardCanvasShapeSummary = Readonly<{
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

type BoardSelectionContext = Readonly<{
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

type BoardFairyActionKind =
  | 'cluster'
  | 'compare-matrix'
  | 'connect'
  | 'summarize-to-doc';

type BoardFairyBatchOp =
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

type BoardArtifactSummary = Readonly<{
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

/** Renders sanitized SVG markup for ephemeral agent overlays on a board viewport. */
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

/** Filters and summarizes selected board shapes and frames into a bounded prompt context. */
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

/** Formats selected board context into a chat prompt chip with Markdown summary. */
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

/** Projects board shapes into a compact structural overview for artifact cards. */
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

/** Computes deterministic layout or grouping operations for a requested board fairy action. */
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
