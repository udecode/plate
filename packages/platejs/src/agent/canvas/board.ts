import { isRecord } from '../../internal/engine-kit';
import { clamp, defined, isFiniteNumber } from '../shared';
import {
  clampSide,
  escapeCanvasXml,
  formatCoord,
  resolveCanvasActorColor,
  safeCanvasColor,
  sanitizeBoundedText,
  svgDocument,
  svgLabel,
} from './svg';

const MAX_BOARD_SHAPES = 200;
const MAX_OVERLAY_SHAPE_IDS = 64;
const DEFAULT_OVERLAY_TTL_MS = 8000;
const OVERLAY_KINDS = ['clear', 'highlight'] as const;
const OVERLAY_STATES = ['idle', 'reading', 'thinking', 'writing'] as const;

type BoardCanvasPoint = Readonly<{ x: number; y: number }>;

/** Rectangle on a board, from its top left corner. */
export type BoardCanvasRect = BoardCanvasPoint &
  Readonly<{ height: number; width: number }>;

/** What an agent points at on a board for a short time. */
export type BoardCanvasOverlayPayload = Readonly<{
  actor: string;
  area?: BoardCanvasRect;
  boardId: string;
  color?: string;
  kind: (typeof OVERLAY_KINDS)[number];
  label?: string;
  point?: BoardCanvasPoint;
  shapeIds?: readonly string[];
  state: (typeof OVERLAY_STATES)[number];
  tool?: string;
  ts: number;
  ttlMs: number;
}>;

/** A board shape as a client sends it. */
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

type BoardCanvasShapeSummary = BoardCanvasRect &
  Readonly<{
    frame?: string;
    locked: boolean;
    shapeId: string;
    text: string;
    type: string;
  }>;

type BoardSelectionContext = Readonly<{
  boardId: string;
  bounds: BoardCanvasRect | null;
  frameIds: readonly string[];
  shapeIds: readonly string[];
  shapes: readonly BoardCanvasShapeSummary[];
  truncated: boolean;
}>;

/** The selection of a board as a chip of a prompt. */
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
  | (BoardCanvasRect &
      Readonly<{ label: string; op: 'create_frame'; ref: string }>)
  | (BoardCanvasPoint &
      Readonly<{ frameRef: string; op: 'move_to_frame'; shapeId: string }>)
  | Readonly<{
      fromShapeId: string;
      label?: string;
      op: 'create_arrow';
      ref: string;
      toShapeId: string;
    }>
  | (BoardCanvasPoint &
      Readonly<{
        frameRef?: string;
        op: 'create_note';
        ref: string;
        text: string;
      }>);

/** The board operations of one agent action, with the overlay that shows it. */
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
  blocks: ReadonlyArray<
    Readonly<{ children: ReadonlyArray<Readonly<{ text: string }>> }> &
      (
        | Readonly<{ level: 3; type: 'heading' }>
        | Readonly<{ type: 'paragraph' }>
      )
  >;
  boardId: string;
  frameCount: number;
  markdown: string;
  shapeCount: number;
}>;

const isFrame = ({ type }: Readonly<{ type: string }>): boolean =>
  type === 'boardFrame' || type === 'frame';

function parsePoint(raw: unknown): BoardCanvasPoint | null {
  return isRecord(raw) && isFiniteNumber(raw.x) && isFiniteNumber(raw.y)
    ? { x: raw.x, y: raw.y }
    : null;
}

function parseRect(raw: unknown): BoardCanvasRect | null {
  const point = parsePoint(raw);

  if (!point || !isRecord(raw)) return null;
  const { height, width } = raw;

  return isFiniteNumber(height) &&
    isFiniteNumber(width) &&
    height >= 0 &&
    width >= 0
    ? { ...point, height, width }
    : null;
}

/** Bounds an overlay that came over the wire. Null where a field is invalid. */
export function sanitizeBoardOverlayPayload(
  raw: unknown
): BoardCanvasOverlayPayload | null {
  if (!isRecord(raw)) return null;
  const actor = sanitizeBoundedText(raw.actor, 96);
  const boardId = sanitizeBoundedText(raw.boardId, 128);
  const kind = OVERLAY_KINDS.find((name) => name === raw.kind);
  const state = OVERLAY_STATES.find((name) => name === raw.state);
  const area = raw.area === undefined ? undefined : parseRect(raw.area);
  const point = raw.point === undefined ? undefined : parsePoint(raw.point);
  const color = safeCanvasColor(raw.color);
  const { shapeIds = [], ts, ttlMs } = raw;

  if (
    !actor ||
    !boardId ||
    !kind ||
    !state ||
    !isFiniteNumber(ts) ||
    area === null ||
    point === null ||
    !Array.isArray(shapeIds) ||
    (raw.color !== undefined && !color)
  ) {
    return null;
  }
  const ids = new Set<string>();

  for (const item of shapeIds) {
    if (ids.size >= MAX_OVERLAY_SHAPE_IDS) break;
    const id = sanitizeBoundedText(item, 128);

    if (id) ids.add(id);
  }

  return defined({
    actor,
    area,
    boardId,
    color,
    kind,
    label: sanitizeBoundedText(raw.label, 120),
    point,
    shapeIds: ids.size ? [...ids] : undefined,
    state,
    tool: sanitizeBoundedText(raw.tool, 64),
    ts,
    ttlMs: clamp(
      Math.round(isFiniteNumber(ttlMs) ? ttlMs : DEFAULT_OVERLAY_TTL_MS),
      250,
      60_000
    ),
  });
}

function overlaySvg(
  overlay: BoardCanvasOverlayPayload,
  width: number,
  height: number
): string {
  const { actor, area, boardId, label } = overlay;
  const at = area ?? overlay.point;

  if (!at) return '';
  const color = escapeCanvasXml(
    overlay.color ?? resolveCanvasActorColor(actor)
  );
  const x = clamp(at.x, 0, width);
  const y = clamp(at.y, 0, height);
  const text = label ? `${actor}: ${label}` : actor;
  let mark = `<circle cx="${formatCoord(x)}" cy="${formatCoord(y)}" r="6" fill="${color}" />${svgLabel(x + 10, y + 4, color, 12, text)}`;

  if (area) {
    const w = clamp(area.width, 8, Math.max(8, width - x));
    const h = clamp(area.height, 8, Math.max(8, height - y));

    mark = `<rect x="${formatCoord(x)}" y="${formatCoord(y)}" width="${formatCoord(w)}" height="${formatCoord(h)}" rx="6" fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-width="2" stroke-dasharray="6 4" />${svgLabel(x + 6, Math.max(14, y - 6), color, 12, text)}`;
  }

  return `<g data-actor="${escapeCanvasXml(actor)}" data-board-id="${escapeCanvasXml(boardId)}">${mark}</g>`;
}

/** Draws the highlights of agents over a board as escaped SVG. */
export function renderBoardCanvasOverlaySvg(
  overlays: readonly BoardCanvasOverlayPayload[],
  options?: Readonly<{ height?: number; width?: number }>
): string {
  const width = clampSide(options?.width ?? 960);
  const height = clampSide(options?.height ?? 600);
  const marks = overlays.map((raw) => {
    const overlay = sanitizeBoardOverlayPayload(raw);

    return overlay?.kind === 'highlight'
      ? overlaySvg(overlay, width, height)
      : '';
  });

  return svgDocument(width, height, marks.join(''));
}

function boundsOf(shapes: readonly BoardCanvasRect[]): BoardCanvasRect | null {
  if (!shapes.length) return null;
  const x = Math.min(...shapes.map((shape) => shape.x));
  const y = Math.min(...shapes.map((shape) => shape.y));

  return {
    height: Math.max(...shapes.map((shape) => shape.y + shape.height)) - y,
    width: Math.max(...shapes.map((shape) => shape.x + shape.width)) - x,
    x,
    y,
  };
}

/** Reads the selected shapes of a board, or all of them, for a prompt. */
export function extractBoardSelectionContext(
  input: Readonly<{
    boardId: string;
    selectedShapeIds?: readonly string[];
    shapes: readonly BoardCanvasShapeInput[];
  }>
): BoardSelectionContext {
  const selected = new Set(input.selectedShapeIds);
  const sizeOr = (value: unknown, fallback: number) =>
    isFiniteNumber(value) && value > 0 ? value : fallback;
  const found = input.shapes.flatMap((raw, index) => {
    if (!raw) return [];
    const shapeId =
      sanitizeBoundedText(raw.shapeId ?? raw.id, 128) ?? `shape-${index + 1}`;

    if (selected.size && !selected.has(shapeId)) return [];

    return defined({
      frame: sanitizeBoundedText(raw.frame, 128),
      height: sizeOr(raw.height, 96),
      locked: raw.locked === true,
      shapeId,
      text: sanitizeBoundedText(raw.text ?? raw.label, 240) ?? raw.type,
      type: raw.type,
      width: sizeOr(raw.width, 160),
      x: isFiniteNumber(raw.x) ? raw.x : 0,
      y: isFiniteNumber(raw.y) ? raw.y : 0,
    });
  });
  const shapes = found.slice(0, MAX_BOARD_SHAPES);

  return {
    boardId: sanitizeBoundedText(input.boardId, 128) ?? 'board-main',
    bounds: boundsOf(shapes),
    frameIds: shapes.filter(isFrame).map(({ shapeId }) => shapeId),
    shapeIds: shapes.map(({ shapeId }) => shapeId),
    shapes,
    truncated: found.length > shapes.length,
  };
}

/** Makes the prompt chip of a board selection. */
export function buildBoardChatPromptChip(
  context: BoardSelectionContext
): BoardChatPromptChip {
  const { boardId, frameIds, shapeIds, shapes } = context;
  const frame = shapes.find(isFrame);
  const count = shapes.length;

  return {
    boardId,
    chipId: `board-chip-${boardId}-${shapeIds.slice(0, 3).join('_') || 'empty'}`,
    frameIds,
    label: frame
      ? `${frame.text} (${count})`
      : `Board cluster (${count} ${count === 1 ? 'item' : 'items'})`,
    markdownRef: `@board:${boardId}[${shapeIds.slice(0, 6).join(',')}]`,
    shapeIds,
    summaryLines: shapes
      .slice(0, 8)
      .map(({ text, type }) => `- [${type}] ${text}`),
  };
}

/** Outlines a board as a heading for each frame, with its shapes below it. */
export function projectBoardArtifactSummary(
  input: Readonly<{
    boardId: string;
    shapes: readonly BoardCanvasShapeSummary[];
  }>
): BoardArtifactSummary {
  const frames = input.shapes.filter(isFrame);
  const items = input.shapes.filter((shape) => !isFrame(shape));
  const loose = items.filter(({ frame }) => !frame);
  const sections = [
    ...frames.map(({ shapeId, text }) => ({
      items: items.filter(({ frame }) => frame === shapeId),
      title: text,
    })),
    ...(loose.length ? [{ items: loose, title: 'Unframed items' }] : []),
  ];

  return {
    blocks: sections.flatMap((section) => [
      {
        children: [{ text: section.title }],
        level: 3 as const,
        type: 'heading' as const,
      },
      ...section.items.map(({ text }) => ({
        children: [{ text: `- ${text}` }],
        type: 'paragraph' as const,
      })),
    ]),
    boardId: input.boardId,
    frameCount: frames.length,
    markdown: sections
      .map((section) =>
        [
          `### ${section.title}`,
          ...section.items.map((i) => `- ${i.text}`),
        ].join('\n')
      )
      .join('\n\n')
      .trim(),
    shapeCount: input.shapes.length,
  };
}

type FairyDraft = Readonly<{
  label: string;
  ops: readonly BoardFairyBatchOp[];
  summary: string;
}>;

function draftFairyAction(
  action: BoardFairyActionKind,
  fairy: string,
  { boardId, bounds, shapes }: BoardSelectionContext
): FairyDraft {
  const items = shapes.filter((shape) => !isFrame(shape) && !shape.locked);
  const { x, y } = bounds ?? { x: 40, y: 40 };

  switch (action) {
    case 'cluster': {
      const cols = clamp(items.length, 1, 3);
      const rows = Math.max(1, Math.ceil(items.length / cols));
      const frameRef = '$frame_cluster_1';

      return {
        label: `${fairy} clustered ${items.length} shapes`,
        ops: [
          {
            height: rows * 120 + 64,
            label: `${fairy}: Clustered Group`,
            op: 'create_frame',
            ref: frameRef,
            width: cols * 190 + 48,
            x,
            y,
          },
          ...items.map(({ shapeId }, index) => ({
            frameRef,
            op: 'move_to_frame' as const,
            shapeId,
            x: 24 + (index % cols) * 190,
            y: 44 + Math.floor(index / cols) * 120,
          })),
        ],
        summary: `### ${fairy} cluster plan\n\nGrouped ${items.length} board items into one frame.`,
      };
    }
    case 'connect': {
      const ops = items.slice(1).map(({ shapeId }, index) => ({
        fromShapeId: items[index].shapeId,
        label: `step ${index + 1}`,
        op: 'create_arrow' as const,
        ref: `$arrow_${index + 1}`,
        toShapeId: shapeId,
      }));

      return {
        label: `${fairy} wired ${ops.length} links`,
        ops,
        summary: `### ${fairy} flow connections\n\nLinked ${items.length} shapes with ${ops.length} directed arrows.`,
      };
    }
    case 'compare-matrix': {
      const frameRef = '$frame_matrix_1';
      const texts = items.length
        ? items.slice(0, 4).map(({ text }) => text)
        : ['Option A', 'Option B'];

      return {
        label: `${fairy} drafted tradeoff matrix`,
        ops: [
          {
            height: 260,
            label: `${fairy}: Tradeoff Matrix`,
            op: 'create_frame',
            ref: frameRef,
            width: 440,
            x: x + 24,
            y: y + 24,
          },
          ...texts.map((text, index) => ({
            frameRef,
            op: 'create_note' as const,
            ref: `$matrix_note_${index + 1}`,
            text: `Compare: ${text}`,
            x: 24 + (index % 2) * 200,
            y: 48 + Math.floor(index / 2) * 100,
          })),
        ],
        summary: `### ${fairy} comparison matrix\n\nBuilt a comparison frame from ${items.length} selected items.`,
      };
    }
    default: {
      return {
        label: `${fairy} summarized ${shapes.length} items`,
        ops: [],
        summary: projectBoardArtifactSummary({ boardId, shapes }).markdown,
      };
    }
  }
}

/** Plans one agent action on a selection. The same input gives the same plan. */
export function planBoardFairyAction(
  input: Readonly<{
    action: BoardFairyActionKind;
    actor: string;
    context: BoardSelectionContext;
    fairyName?: string;
    nowMs?: number;
  }>
): BoardFairyActionPlan {
  const { action, context } = input;
  const { boardId, bounds, shapeIds } = context;
  const actor = sanitizeBoundedText(input.actor, 96) ?? 'agent:fairy';
  const fairyName = sanitizeBoundedText(input.fairyName, 40) ?? 'Pip';
  const { label, ops, summary } = draftFairyAction(action, fairyName, context);

  return {
    action,
    actor,
    boardId,
    fairyName,
    ops,
    overlay: defined({
      actor,
      area: bounds ?? undefined,
      boardId,
      color: resolveCanvasActorColor(actor),
      kind: 'highlight',
      label,
      shapeIds: shapeIds.length
        ? shapeIds.slice(0, MAX_OVERLAY_SHAPE_IDS)
        : undefined,
      state: 'writing',
      tool: `board_${action}`,
      ts: isFiniteNumber(input.nowMs) ? Math.trunc(input.nowMs) : Date.now(),
      ttlMs: DEFAULT_OVERLAY_TTL_MS,
    } as const),
    summaryMarkdown: summary,
    targetShapeIds: shapeIds,
  };
}
