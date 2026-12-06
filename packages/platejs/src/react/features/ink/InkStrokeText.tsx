import * as React from 'react';

import {
  defineIndex,
  defineRecordSet,
  defineRuntimePlugin,
  type Editor,
  ElementApi,
  getInternalEditorRuntimeOwner,
  type NodeEntry,
  type NodeKey,
  type Path,
  PathApi,
  property,
  RangeApi,
  subscribeEditorViewState,
  TextApi,
} from '../../../facade';
import type { InkBrush } from '../../../features/ink/lib';
import { useEditableRef } from '../../core';
import {
  type AnchorGeometry,
  type InlineReplaceDecoration,
  measureElementAnchorGeometry,
  resolveAnchorElement,
  useTimelineFrame,
} from '../../plite-react';

/** Document CRDT record set storing stroke-backed editable text bindings. */
export const INK_STROKE_TEXT_RECORD_SET = 'ink-stroke-text' as const;

/** Presentation mode of a stroke-backed text block. */
export type InkStrokeTextMode = 'stroke' | 'text';

const STROKE_TEXT_MODES = ['stroke', 'text'] as const;
const BLOB_URI_RE = /^blob:[0-9a-f]{64}$/;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const EMPTY_DECORATIONS: ReadonlyArray<
  InlineReplaceDecoration<React.ReactNode>
> = Object.freeze([]);
const EMPTY_BINDINGS: readonly InkStrokeTextBinding[] = Object.freeze([]);

/**
 * Typed mutable CRDT record set binding an editable Plate text block (`blockId`)
 * to content-addressed stroke-playback geometry (`blobUri`) and its timing window.
 */
export const inkStrokeTextRecordSet = defineRecordSet(
  INK_STROKE_TEXT_RECORD_SET,
  {
    fields: {
      blockId: property.string({ required: true }),
      blobUri: property.string({ required: true }),
      endMs: property.number({ required: true }),
      mode: property.enum(STROKE_TEXT_MODES, { required: true }),
      startMs: property.number({ required: true }),
      textSnapshot: property.string({ required: true }),
    },
    mutable: true,
    scope: 'document',
    unknownFields: 'reject',
  }
);

/** Runtime plugin registering the `ink-stroke-text` CRDT record set on an editor. */
export const inkStrokeTextRecords = defineRuntimePlugin(
  'inkStrokeTextRecords',
  {
    schema: {
      records: {
        [INK_STROKE_TEXT_RECORD_SET]: inkStrokeTextRecordSet,
      },
    },
  }
);

/** One timed polyline stroke inside a stroke-backed text playback payload. */
export type InkPlaybackStroke = Readonly<{
  brush: InkBrush;
  endMs: number;
  halfWidths?: readonly number[];
  points: ReadonlyArray<readonly [x: number, y: number]>;
  role?: 'strike' | 'write';
  startMs: number;
}>;

/**
 * Content-addressed stroke-playback geometry bound to one editable Plate text
 * block. Stored in a `BlobStore` (`platejs/workspace/blobs`) outside the CRDT.
 */
export type InkStrokePlaybackPayload = Readonly<{
  baselineY?: number;
  bleedY?: number;
  height: number;
  strokes: readonly InkPlaybackStroke[];
  width: number;
}>;

/**
 * Structural content-addressed blob store satisfied by `BlobStore`
 * (`platejs/workspace/blobs`).
 */
export type InkStrokeBlobStore = Readonly<{
  put?(source: Uint8Array): Promise<Readonly<{ uri: string }>>;
  read(
    uri: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ): Promise<Uint8Array | null>;
}>;

/** Snapshot shape read from a deterministic `platejs/timeline` clock. */
export type InkStrokeTimelineSnapshot = Readonly<{
  durationMs: number;
  fps: number;
  frame: number;
  loop: boolean;
  playbackRate: number;
  playing: boolean;
  progress: number;
  timeMs: number;
  totalFrames: number;
  trackRevision: number;
}>;

/** Deterministic timeline readable accepted by `setStrokePlaybackTimeline`. */
export type InkStrokeTimeline = Readonly<{
  getSnapshot: () => InkStrokeTimelineSnapshot;
  subscribe: (
    listener: (snapshot: InkStrokeTimelineSnapshot) => void
  ) => () => void;
}>;

/** Resolved binding for one editable text block, produced incrementally by `inkStrokeTextBindingIndex`. */
export type InkStrokeTextBinding = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id: string;
  key: NodeKey;
  liveText: string;
  mode: InkStrokeTextMode;
  startMs: number;
  /** True once the block's live text differs from the snapshot the strokes match. */
  textModified: boolean;
  textSnapshot: string;
}>;

/** Input accepted by `tx.plugin(InkPlugin).bindStrokeText(...)`. */
export type InkStrokeTextBindingInput = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id?: string;
  mode?: InkStrokeTextMode;
  startMs: number;
  textSnapshot?: string;
}>;

/** Arguments passed to a custom stroke-playback canvas painter. */
export type InkStrokeTextPaintContext = Readonly<{
  binding: InkStrokeTextBinding;
  canvas: HTMLCanvasElement;
  dpr: number;
  height: number;
  payload: InkStrokePlaybackPayload;
  timeMs: number;
  width: number;
}>;

/** Custom canvas painter for stroke-backed text widgets (e.g. calligraphic pooling or dry-brush slashes). */
export type InkStrokeTextPainter = (
  context: CanvasRenderingContext2D,
  info: InkStrokeTextPaintContext
) => void;

/** Options for `InkPlugin`'s `api.setStrokePlaybackTimeline`. */
export type InkStrokePlaybackOptions = Readonly<{
  /** Optional mapping from timeline `snapshot.timeMs` to stroke payload time in ms. */
  mapTimeMs?: (timelineTimeMs: number) => number;
  /** Optional custom canvas painter overriding the default calligraphic stroke renderer. */
  paint?: InkStrokeTextPainter;
}>;

/** Live nib-tip anchor resolved from a bound Plate text node's DOM geometry. */
export type InkStrokeTipAnchor = Readonly<{
  blockId: string;
  geometry: AnchorGeometry;
  lift: number;
  localX: number;
  localY: number;
  strokeIndex: number;
  viewportX: number;
  viewportY: number;
  x: number;
  y: number;
}>;

/** Whether `value` is a valid content-addressed `blob:<64-hex>` URI. */
export const isInkStrokeBlobUri = (value: string): boolean =>
  BLOB_URI_RE.test(value);

const sameStrokeTextBinding = (
  previous: InkStrokeTextBinding | null,
  next: InkStrokeTextBinding | null
): boolean => {
  if (previous === next) return true;
  if (!previous || !next) return false;

  return (
    previous.blockId === next.blockId &&
    previous.blobUri === next.blobUri &&
    previous.endMs === next.endMs &&
    previous.id === next.id &&
    previous.key === next.key &&
    previous.liveText === next.liveText &&
    previous.mode === next.mode &&
    previous.startMs === next.startMs &&
    previous.textModified === next.textModified &&
    previous.textSnapshot === next.textSnapshot
  );
};

const sameStrokeTextBindings = (
  previous: readonly InkStrokeTextBinding[],
  next: readonly InkStrokeTextBinding[]
): boolean =>
  previous.length === next.length &&
  previous.every((item, index) =>
    sameStrokeTextBinding(item, next[index] ?? null)
  );

/** Incremental O(delta) bucket index mapping each bound `blockId` to its record ids. */
export const inkStrokeTextByBlockIndex = defineIndex('ink.strokeText.byBlock', {
  from: inkStrokeTextRecordSet,
  keys: (record) => [record.blockId],
});

/**
 * Keyed incremental reactive index resolving one block's stroke-backed text
 * binding and live text-diff state without recomputing sibling blocks.
 */
export const inkStrokeTextBindingIndex =
  defineIndex<InkStrokeTextBinding | null>('ink.strokeText.binding', {
    compute: (ctx, blockId) => {
      const ids = ctx.index(inkStrokeTextByBlockIndex, blockId);
      const recordId = ids[0];

      if (!recordId) return null;

      const record = ctx.records.get(inkStrokeTextRecordSet, recordId);

      if (!record) return null;

      const entry = ctx.nodes.byId(blockId);

      if (!entry || !ctx.nodes.isContent(entry.node)) return null;

      const liveText = ctx.text.content(entry.node);

      return Object.freeze({
        blockId,
        blobUri: record.blobUri,
        endMs: record.endMs,
        id: recordId,
        key: entry.key,
        liveText,
        mode: record.mode,
        startMs: record.startMs,
        textModified: liveText !== record.textSnapshot,
        textSnapshot: record.textSnapshot,
      });
    },
    equals: sameStrokeTextBinding,
    keyed: true,
  });

/**
 * Incremental reactive index listing every active stroke-backed text binding in
 * the document. Returns a shared empty list in O(1) when no records exist.
 */
export const inkStrokeTextBindingsIndex = defineIndex<
  readonly InkStrokeTextBinding[]
>('ink.strokeText.bindings', {
  compute: (ctx) => {
    if (ctx.records.count(inkStrokeTextRecordSet) === 0) {
      return EMPTY_BINDINGS;
    }

    const bindings: InkStrokeTextBinding[] = [];

    for (const [, record] of ctx.records.entries(inkStrokeTextRecordSet)) {
      const binding = ctx.index(inkStrokeTextBindingIndex, record.blockId);

      if (binding) bindings.push(binding);
    }

    return bindings.length === 0 ? EMPTY_BINDINGS : Object.freeze(bindings);
  },
  equals: sameStrokeTextBindings,
});

/** Encode an `InkStrokePlaybackPayload` into deterministic UTF-8 bytes for `BlobStore`. */
export const encodeInkStrokePayload = (
  payload: InkStrokePlaybackPayload
): Uint8Array => UTF8_ENCODER.encode(JSON.stringify(payload));

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isValidBrush = (value: unknown): value is InkBrush =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { color?: unknown }).color === 'string' &&
  (value as { color: string }).color.length > 0 &&
  isFiniteNumber((value as { opacity?: unknown }).opacity) &&
  isFiniteNumber((value as { size?: unknown }).size);

const isValidStroke = (value: unknown): value is InkPlaybackStroke => {
  if (typeof value !== 'object' || value === null) return false;

  const candidate = value as Record<string, unknown>;

  if (
    !isValidBrush(candidate.brush) ||
    !isFiniteNumber(candidate.startMs) ||
    !isFiniteNumber(candidate.endMs) ||
    !Array.isArray(candidate.points)
  ) {
    return false;
  }

  for (const point of candidate.points) {
    if (
      !Array.isArray(point) ||
      point.length !== 2 ||
      !isFiniteNumber(point[0]) ||
      !isFiniteNumber(point[1])
    ) {
      return false;
    }
  }

  if (
    candidate.halfWidths !== undefined &&
    (!Array.isArray(candidate.halfWidths) ||
      candidate.halfWidths.length !== candidate.points.length ||
      !candidate.halfWidths.every(isFiniteNumber))
  ) {
    return false;
  }

  if (
    candidate.role !== undefined &&
    candidate.role !== 'write' &&
    candidate.role !== 'strike'
  ) {
    return false;
  }

  return true;
};

/** Validate and decode UTF-8 `BlobStore` bytes into an `InkStrokePlaybackPayload`. */
export const decodeInkStrokePayload = (
  bytes: Uint8Array
): InkStrokePlaybackPayload | null => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const candidate = parsed as Record<string, unknown>;

  if (
    !isFiniteNumber(candidate.width) ||
    candidate.width <= 0 ||
    !isFiniteNumber(candidate.height) ||
    candidate.height <= 0 ||
    !Array.isArray(candidate.strokes) ||
    !candidate.strokes.every(isValidStroke)
  ) {
    return null;
  }

  if (
    candidate.baselineY !== undefined &&
    !isFiniteNumber(candidate.baselineY)
  ) {
    return null;
  }

  if (
    candidate.bleedY !== undefined &&
    (!isFiniteNumber(candidate.bleedY) || candidate.bleedY < 0)
  ) {
    return null;
  }

  return {
    ...(candidate.baselineY === undefined
      ? {}
      : { baselineY: candidate.baselineY }),
    ...(candidate.bleedY === undefined ? {} : { bleedY: candidate.bleedY }),
    height: candidate.height,
    strokes: candidate.strokes,
    width: candidate.width,
  };
};

type InkStrokeRuntime = {
  blobStore: InkStrokeBlobStore | null;
  blurred: boolean;
  editable: HTMLElement | null;
  listeners: Set<() => void>;
  mapTimeMs: ((timelineTimeMs: number) => number) | null;
  paint: InkStrokeTextPainter | null;
  payloads: Map<string, InkStrokePlaybackPayload>;
  pendingLoads: Map<string, Promise<void>>;
  staticTimeMs: number | null;
  timeline: InkStrokeTimeline | null;
  viewEditor: Editor | null;
};

const STROKE_RUNTIMES = new WeakMap<object, InkStrokeRuntime>();

const runtimeOwnerOf = (editor: Editor): object =>
  getInternalEditorRuntimeOwner(editor) ?? editor;

const getStrokeRuntime = (editor: Editor): InkStrokeRuntime => {
  const owner = runtimeOwnerOf(editor);
  let runtime = STROKE_RUNTIMES.get(owner);

  if (!runtime) {
    runtime = {
      blobStore: null,
      blurred: false,
      editable: null,
      listeners: new Set(),
      mapTimeMs: null,
      paint: null,
      payloads: new Map(),
      pendingLoads: new Map(),
      staticTimeMs: null,
      timeline: null,
      viewEditor: null,
    };
    STROKE_RUNTIMES.set(owner, runtime);
  }

  return runtime;
};

const notifyStrokeRuntime = (runtime: InkStrokeRuntime) => {
  for (const listener of runtime.listeners) listener();
};

const subscribeStrokeRuntime = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const runtime = getStrokeRuntime(editor);

  runtime.listeners.add(listener);

  return () => {
    runtime.listeners.delete(listener);
  };
};

const bindInkStrokeView = (
  editor: Editor,
  editable: HTMLElement | null
): void => {
  const runtime = getStrokeRuntime(editor);
  const editableChanged = Boolean(editable) && runtime.editable !== editable;

  if (editable) runtime.editable = editable;
  runtime.viewEditor = editor;
  if (editableChanged) notifyStrokeRuntime(runtime);
};

/** Attach a `BlobStore` (`platejs/workspace/blobs`) to resolve stroke payloads by URI. */
export const setInkStrokeBlobStore = (
  editor: Editor,
  blobStore: InkStrokeBlobStore | null
): void => {
  const runtime = getStrokeRuntime(editor);

  runtime.blobStore = blobStore;
  runtime.pendingLoads.clear();
  notifyStrokeRuntime(runtime);
};

/** Synchronously register a decoded stroke payload under its content-addressed `blobUri`. */
export const registerInkStrokePayload = (
  editor: Editor,
  blobUri: string,
  payload: InkStrokePlaybackPayload
): void => {
  if (!isInkStrokeBlobUri(blobUri)) {
    throw new TypeError(
      `registerInkStrokePayload expected a blob:<64-hex> URI, received "${blobUri}".`
    );
  }

  const runtime = getStrokeRuntime(editor);

  runtime.payloads.set(blobUri, payload);
  notifyStrokeRuntime(runtime);
};

/** Store `payload` in `blobStore` and synchronously warm `editor`'s playback cache. */
export const storeInkStrokePayload = async (
  editor: Editor,
  blobStore: InkStrokeBlobStore,
  payload: InkStrokePlaybackPayload
): Promise<string> => {
  if (!blobStore.put) {
    throw new TypeError(
      'storeInkStrokePayload requires a BlobStore with put().'
    );
  }

  const bytes = encodeInkStrokePayload(payload);
  const { uri } = await blobStore.put(bytes);

  registerInkStrokePayload(editor, uri, payload);

  return uri;
};

/** Read a synchronously cached stroke payload for `blobUri`, triggering async hydration if needed. */
export const readInkStrokePayload = (
  editor: Editor,
  blobUri: string
): InkStrokePlaybackPayload | null => {
  const runtime = getStrokeRuntime(editor);
  const cached = runtime.payloads.get(blobUri);

  if (cached) return cached;

  const store = runtime.blobStore;

  if (
    store &&
    isInkStrokeBlobUri(blobUri) &&
    !runtime.pendingLoads.has(blobUri)
  ) {
    const load = store
      .read(blobUri)
      .then((bytes) => {
        if (!bytes) return;
        const decoded = decodeInkStrokePayload(bytes);

        if (decoded) {
          runtime.payloads.set(blobUri, decoded);
          notifyStrokeRuntime(runtime);
        }
      })
      .catch(() => {})
      .finally(() => {
        runtime.pendingLoads.delete(blobUri);
      });

    runtime.pendingLoads.set(blobUri, load);
  }

  return null;
};

/** Bind a deterministic `platejs/timeline` clock and optional custom painter to `editor`. */
export const setInkStrokePlaybackTimeline = (
  editor: Editor,
  timeline: InkStrokeTimeline | null,
  options?: InkStrokePlaybackOptions
): void => {
  const runtime = getStrokeRuntime(editor);

  runtime.timeline = timeline;
  runtime.mapTimeMs = options?.mapTimeMs ?? null;
  runtime.paint = options?.paint ?? null;
  notifyStrokeRuntime(runtime);
};

/** Set a static stroke playback timestamp in ms, or `null` to show fully completed strokes. */
export const setInkStrokePlaybackTime = (
  editor: Editor,
  timeMs: number | null
): void => {
  const runtime = getStrokeRuntime(editor);

  runtime.staticTimeMs = timeMs;
  notifyStrokeRuntime(runtime);
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (value: number) => {
  const t = clamp01(value);

  return t * t * (3 - 2 * t);
};

const strokeProgressAt = (
  stroke: InkPlaybackStroke,
  timeMs: number
): number => {
  const span = stroke.endMs - stroke.startMs;

  if (span <= 0) return timeMs >= stroke.startMs ? 1 : 0;

  const u = clamp01((timeMs - stroke.startMs) / span);

  return stroke.role === 'strike'
    ? smoothstep(u) * 0.35 + (1 - (1 - u) ** 3) * 0.65
    : u + (smoothstep(u) - u) * 0.45;
};

type BakedPolyline = Readonly<{
  cumulative: Float32Array;
  length: number;
}>;

const BAKED_POLYLINES = new WeakMap<InkPlaybackStroke, BakedPolyline>();

const measurePolyline = (stroke: InkPlaybackStroke): BakedPolyline => {
  let baked = BAKED_POLYLINES.get(stroke);

  if (!baked) {
    const { points } = stroke;
    const cumulative = new Float32Array(points.length);

    for (let i = 1; i < points.length; i += 1) {
      const [px, py] = points[i - 1];
      const [cx, cy] = points[i];

      cumulative[i] = cumulative[i - 1] + Math.hypot(cx - px, cy - py);
    }
    baked = {
      cumulative,
      length: cumulative.at(-1) ?? 0,
    };
    BAKED_POLYLINES.set(stroke, baked);
  }

  return baked;
};

/** Sample the exact point on `stroke` at arc-length fraction `fraction` in `[0, 1]`. */
export const sampleInkPlaybackStrokePoint = (
  stroke: InkPlaybackStroke,
  fraction: number
): readonly [x: number, y: number] => {
  const { points } = stroke;

  if (points.length === 0) return [0, 0];
  if (points.length === 1) return points[0];

  const { cumulative, length } = measurePolyline(stroke);
  const target = clamp01(fraction) * length;
  let low = 0;
  let high = cumulative.length - 1;

  while (low < high - 1) {
    const middle = (low + high) >> 1;

    if (cumulative[middle] <= target) low = middle;
    else high = middle;
  }

  const next = Math.min(low + 1, cumulative.length - 1);
  const span = cumulative[next] - cumulative[low];
  const ratio = span > 0 ? clamp01((target - cumulative[low]) / span) : 0;

  return [
    points[low][0] + (points[next][0] - points[low][0]) * ratio,
    points[low][1] + (points[next][1] - points[low][1]) * ratio,
  ];
};

/** Default variable-width calligraphic stroke painter for `InkStrokeTextWidget`. */
export const paintInkStrokePlayback: InkStrokeTextPainter = (
  context,
  { dpr, height, payload, timeMs, width }
) => {
  const bleedY = payload.bleedY ?? 0;
  const totalHeight = payload.height + bleedY * 2;

  if (width <= 0 || height <= 0 || payload.width <= 0 || totalHeight <= 0) {
    return;
  }

  const scaleX = (width * dpr) / payload.width;
  const scaleY = (height * dpr) / totalHeight;

  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width * dpr, height * dpr);
  context.setTransform(scaleX, 0, 0, scaleY, 0, bleedY * scaleY);
  context.lineCap = 'round';
  context.lineJoin = 'round';

  const struck = payload.strokes.some(
    (stroke) => stroke.role === 'strike' && timeMs >= stroke.endMs
  );

  for (const stroke of payload.strokes) {
    if (timeMs <= stroke.startMs || stroke.points.length === 0) continue;

    const fraction = strokeProgressAt(stroke, timeMs);
    const { cumulative, length } = measurePolyline(stroke);
    const limit = fraction * length;

    context.strokeStyle = stroke.brush.color;
    context.globalAlpha =
      stroke.role === 'strike'
        ? stroke.brush.opacity
        : stroke.brush.opacity * (struck ? 0.5 : 1);

    if (stroke.points.length === 1 || length <= 0) {
      const [x, y] = stroke.points[0];

      context.fillStyle = stroke.brush.color;
      context.beginPath();
      context.arc(x, y, Math.max(0.5, stroke.brush.size / 2), 0, Math.PI * 2);
      context.fill();
      continue;
    }

    const { halfWidths } = stroke;
    let currentWidth = -1;

    context.beginPath();
    context.moveTo(stroke.points[0][0], stroke.points[0][1]);

    for (let i = 1; i < stroke.points.length; i += 1) {
      const fromLen = cumulative[i - 1];

      if (fromLen >= limit) break;

      const [fromX, fromY] = stroke.points[i - 1];
      let [toX, toY] = stroke.points[i];
      const segLen = cumulative[i] - fromLen;

      if (cumulative[i] > limit && segLen > 0) {
        const ratio = (limit - fromLen) / segLen;

        toX = fromX + (toX - fromX) * ratio;
        toY = fromY + (toY - fromY) * ratio;
      }

      const targetWidth = halfWidths
        ? Math.round((halfWidths[i - 1] + halfWidths[i]) * 4) / 4
        : stroke.brush.size;

      if (targetWidth !== currentWidth) {
        if (currentWidth !== -1) {
          context.stroke();
          context.beginPath();
          context.moveTo(fromX, fromY);
        }
        currentWidth = targetWidth;
        context.lineWidth = Math.max(0.5, targetWidth);
      }

      context.lineTo(toX, toY);
    }

    context.stroke();
  }

  context.globalAlpha = 1;
};

const currentStrokeTimeMs = (runtime: InkStrokeRuntime): number => {
  if (runtime.staticTimeMs !== null) return runtime.staticTimeMs;
  if (runtime.timeline) {
    const raw = runtime.timeline.getSnapshot().timeMs;

    return runtime.mapTimeMs ? runtime.mapTimeMs(raw) : raw;
  }

  return Number.POSITIVE_INFINITY;
};

/**
 * Resolve the active nib tip position for a bound block directly from its live
 * DOM element using node anchor geometry (`measureElementAnchorGeometry`).
 */
export const resolveInkStrokeTipAnchor = (
  editor: Editor,
  blockId: string,
  timeMs?: number,
  container?: HTMLElement | null
): InkStrokeTipAnchor | null => {
  const binding = editor.read.index(inkStrokeTextBindingIndex, blockId);

  if (!binding) return null;

  const payload = readInkStrokePayload(editor, binding.blobUri);

  if (!payload || payload.strokes.length === 0) return null;

  const runtime = getStrokeRuntime(editor);
  const targetEditor = runtime.viewEditor ?? editor;
  const element =
    resolveAnchorElement(
      targetEditor,
      { id: blockId, kind: 'node-id' },
      runtime.editable
    ) ??
    resolveAnchorElement(
      targetEditor,
      { key: binding.key, kind: 'node-key' },
      runtime.editable
    );

  if (!element) return null;

  let measureTarget: HTMLElement = element;

  for (const candidate of element.querySelectorAll<HTMLElement>(
    '[data-ink-stroke-block]'
  )) {
    if (candidate.dataset.inkStrokeBlock !== blockId) continue;
    const candidateRect = candidate.getBoundingClientRect();

    if (candidateRect.width > 0 || candidateRect.height > 0) {
      measureTarget = candidate;
    }
    break;
  }

  const geometry = measureElementAnchorGeometry(measureTarget, {
    container: container ?? null,
  });
  const atMs = timeMs ?? currentStrokeTimeMs(runtime);

  let strokeIndex = -1;
  let lift = 1;
  let point: readonly [number, number] = payload.strokes[0].points[0] ?? [0, 0];

  for (const [index, stroke] of payload.strokes.entries()) {
    if (atMs >= stroke.startMs && atMs <= stroke.endMs) {
      strokeIndex = index;
      lift = 0;
      point = sampleInkPlaybackStrokePoint(
        stroke,
        strokeProgressAt(stroke, atMs)
      );
      break;
    }
    if (atMs > stroke.endMs) {
      strokeIndex = index;
      point = stroke.points.at(-1) ?? point;
    }
  }

  const box = geometry.relativeRect ?? geometry.viewportRect;
  const normX = payload.width > 0 ? point[0] / payload.width : 0;
  const normY = payload.height > 0 ? point[1] / payload.height : 0;

  return {
    blockId,
    geometry,
    lift,
    localX: point[0],
    localY: point[1],
    strokeIndex,
    viewportX: geometry.viewportRect.left + normX * geometry.viewportRect.width,
    viewportY: geometry.viewportRect.top + normY * geometry.viewportRect.height,
    x: box.left + normX * box.width,
    y: box.top + normY * box.height,
  };
};

const isBlockTargetedBySelection = (
  editor: Editor,
  blockPath: Path
): boolean => {
  if (getStrokeRuntime(editor).blurred) return false;

  const selection = editor.read.selection();

  if (!selection) return false;

  const [start, end] = RangeApi.edges(selection);

  if (
    PathApi.equals(start.path, blockPath) ||
    PathApi.isDescendant(start.path, blockPath) ||
    PathApi.equals(end.path, blockPath) ||
    PathApi.isDescendant(end.path, blockPath)
  ) {
    return true;
  }

  return (
    PathApi.compare(start.path, blockPath) < 0 &&
    PathApi.compare(end.path, blockPath) > 0
  );
};

const collectTextNodeKeys = (editor: Editor, blockPath: Path): NodeKey[] =>
  editor.read((state) => {
    const keys: NodeKey[] = [];
    const block = state.nodes.get(blockPath)?.[0];

    if (!block || !ElementApi.isElement(block)) return keys;

    for (const child of block.children) {
      if (TextApi.isText(child)) {
        keys.push(state.key(child));
      }
    }

    return keys;
  });

/**
 * Inline replace decoration widget rendering live stroke-playback geometry over
 * an editable Plate text node. Clicking it moves selection into the underlying
 * text node so the visitor can select, edit, and export it natively.
 */
export function InkStrokeTextWidget({
  binding,
  editor,
}: Readonly<{
  binding: InkStrokeTextBinding;
  editor: Editor;
}>) {
  const editableRef = useEditableRef();
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [runtimeVersion, setRuntimeVersion] = React.useState(0);

  React.useEffect(
    () =>
      subscribeStrokeRuntime(editor, () => {
        setRuntimeVersion((v) => v + 1);
      }),
    [editor]
  );

  const runtime = getStrokeRuntime(editor);
  const payload = readInkStrokePayload(editor, binding.blobUri);
  const timeline = runtime.staticTimeMs === null ? runtime.timeline : null;
  const bleedY = payload?.bleedY ?? 0;
  const bleedPct =
    payload && payload.height > 0 ? (bleedY / payload.height) * 100 : 0;

  const paintAt = React.useCallback(
    (timeMs: number) => {
      const canvas = canvasRef.current;
      const host = hostRef.current;

      if (!canvas || !host || !payload) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = host.clientWidth;
      const hostHeight = host.clientHeight;

      if (width <= 0 || hostHeight <= 0) return;

      const canvasHeight =
        payload.height > 0
          ? hostHeight * ((payload.height + bleedY * 2) / payload.height)
          : hostHeight;
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(canvasHeight * dpr));

      if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
        canvas.width = backingWidth;
        canvas.height = backingHeight;
      }

      const context = canvas.getContext('2d');

      if (!context) return;

      const painter = runtime.paint ?? paintInkStrokePlayback;

      painter(context, {
        binding,
        canvas,
        dpr,
        height: canvasHeight,
        payload,
        timeMs,
        width,
      });
    },
    [binding, bleedY, payload, runtime]
  );

  useTimelineFrame(timeline, (snapshot) => {
    const mapped = runtime.mapTimeMs
      ? runtime.mapTimeMs(snapshot.timeMs)
      : snapshot.timeMs;

    paintAt(mapped);
  });

  React.useLayoutEffect(() => {
    bindInkStrokeView(editor, editableRef.current);
  }, [editableRef, editor]);

  React.useLayoutEffect(() => {
    const host = hostRef.current;

    if (!host || !payload) return undefined;

    const repaint = () => paintAt(currentStrokeTimeMs(runtime));
    const observer = new ResizeObserver(repaint);

    observer.observe(host);
    repaint();

    return () => {
      observer.disconnect();
    };
  }, [paintAt, payload, runtime, runtimeVersion]);

  const handlePointerDown = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || editor.read.view.isReadOnly()) return;

    const entry = editor.read.nodes.byId(binding.blockId);

    if (!entry) return;

    const blockPath = editor.read.nodes.path(entry.key);

    if (!blockPath) return;

    const firstTextPath = [...blockPath, 0];
    const firstTextNode = editor.read.nodes.get(firstTextPath)?.[0];

    if (!firstTextNode || !TextApi.isText(firstTextNode)) return;

    const rect = event.currentTarget.getBoundingClientRect();
    const ratio =
      rect.width > 0 ? clamp01((event.clientX - rect.left) / rect.width) : 1;
    const offset = Math.round(ratio * firstTextNode.text.length);

    // native-override: prevent contentEditable=false replace widget from stealing focus from editable text
    event.preventDefault();
    getStrokeRuntime(editor).blurred = false;
    editor.update((tx) => {
      tx.selection.set({
        anchor: { offset, path: firstTextPath },
        focus: { offset, path: firstTextPath },
      });
    });
    editableRef.current?.focus({ preventScroll: true });
  };

  return (
    <span
      aria-label={binding.liveText}
      data-ink-stroke-block={binding.blockId}
      data-ink-stroke-widget=""
      onPointerDown={handlePointerDown}
      ref={hostRef}
      role="img"
      style={{
        cursor: 'text',
        display: 'block',
        height: '100%',
        position: 'relative',
        userSelect: 'none',
        width: '100%',
      }}
    >
      <span
        aria-hidden
        data-ink-stroke-strut=""
        style={{
          display: 'block',
          maxHeight: '100%',
          overflow: 'hidden',
          pointerEvents: 'none',
          visibility: 'hidden',
          whiteSpace: 'pre-wrap',
        }}
      >
        {binding.liveText.trim() ? binding.liveText : '\u200B'}
      </span>
      <canvas
        aria-hidden
        ref={canvasRef}
        style={{
          height: `${100 + bleedPct * 2}%`,
          left: 0,
          pointerEvents: 'none',
          position: 'absolute',
          top: `${-bleedPct}%`,
          width: '100%',
        }}
      />
    </span>
  );
}

/** Build the `decorate` source installed on `InkPlugin` for stroke-backed editable text. */
export const createInkStrokeTextDecoration = () => ({
  observe: ({
    editor,
    refresh,
  }: Readonly<{
    editor: Editor;
    refresh: (
      input: Readonly<{ nodeKeys: 'all' | readonly NodeKey[] }>
    ) => void;
  }>) => {
    const readSelectedBoundBlocks = (): Set<string> => {
      const bindings = editor.read.index(inkStrokeTextBindingsIndex);

      if (bindings.length === 0 || editor.read.view.isReadOnly()) {
        return new Set();
      }

      const selected = new Set<string>();

      for (const binding of bindings) {
        const blockPath = editor.read.nodes.path(binding.key);

        if (blockPath && isBlockTargetedBySelection(editor, blockPath)) {
          selected.add(binding.blockId);
        }
      }

      return selected;
    };

    const snapshotBindings = (): Map<string, InkStrokeTextBinding> =>
      new Map(
        editor.read
          .index(inkStrokeTextBindingsIndex)
          .map((binding) => [binding.blockId, binding] as const)
      );

    let lastBindings = snapshotBindings();
    let lastSelected = readSelectedBoundBlocks();
    let lastReadOnly = editor.read.view.isReadOnly();

    const syncDiff = () => {
      const nextBindings = snapshotBindings();
      const nextReadOnly = editor.read.view.isReadOnly();

      if (lastBindings.size === 0 && nextBindings.size === 0) {
        lastReadOnly = nextReadOnly;
        return;
      }

      const nextSelected = readSelectedBoundBlocks();
      const dirtyBlockIds = new Set<string>();
      const readOnlyFlipped = nextReadOnly !== lastReadOnly;

      for (const [blockId, binding] of nextBindings) {
        const prev = lastBindings.get(blockId) ?? null;

        if (
          readOnlyFlipped ||
          !sameStrokeTextBinding(prev, binding) ||
          lastSelected.has(blockId) !== nextSelected.has(blockId)
        ) {
          dirtyBlockIds.add(blockId);
        }
      }

      for (const blockId of lastBindings.keys()) {
        if (!nextBindings.has(blockId)) dirtyBlockIds.add(blockId);
      }

      lastBindings = nextBindings;
      lastSelected = nextSelected;
      lastReadOnly = nextReadOnly;

      if (dirtyBlockIds.size === 0) return;

      const nodeKeys: NodeKey[] = [];

      for (const blockId of dirtyBlockIds) {
        const entry = editor.read.nodes.byId(blockId);

        if (!entry) continue;

        const blockPath = editor.read.nodes.path(entry.key);

        if (!blockPath) continue;

        nodeKeys.push(entry.key, ...collectTextNodeKeys(editor, blockPath));
      }

      if (nodeKeys.length > 0) {
        refresh({ nodeKeys });
      }
    };

    const stopCommit = editor.subscribeCommit((commit) => {
      if (
        lastBindings.size === 0 &&
        !commit.changed.hasAny('document') &&
        !commit.changed.hasAny('records')
      ) {
        return;
      }
      syncDiff();
    });
    const stopViewState = subscribeEditorViewState(editor, (change) => {
      if (change === 'readOnly' && lastBindings.size > 0) syncDiff();
    });

    const runtime = getStrokeRuntime(editor);
    let attachedEditable: HTMLElement | null = null;
    const onFocusIn = () => {
      if (!runtime.blurred) return;
      runtime.blurred = false;
      syncDiff();
    };
    const onFocusOut = (event: FocusEvent) => {
      const nextTarget = event.relatedTarget;

      if (
        attachedEditable &&
        nextTarget instanceof Node &&
        attachedEditable.contains(nextTarget)
      ) {
        return;
      }
      if (runtime.blurred) return;
      runtime.blurred = true;
      syncDiff();
    };
    const syncEditableFocusListeners = () => {
      if (runtime.editable === attachedEditable) return;
      attachedEditable?.removeEventListener('focusin', onFocusIn);
      attachedEditable?.removeEventListener('focusout', onFocusOut);
      attachedEditable = runtime.editable;
      attachedEditable?.addEventListener('focusin', onFocusIn);
      attachedEditable?.addEventListener('focusout', onFocusOut);
    };
    const stopRuntime = subscribeStrokeRuntime(editor, () => {
      syncEditableFocusListeners();
    });

    syncEditableFocusListeners();

    return () => {
      stopCommit();
      stopViewState();
      stopRuntime();
      attachedEditable?.removeEventListener('focusin', onFocusIn);
      attachedEditable?.removeEventListener('focusout', onFocusOut);
    };
  },
  read: ({
    editor,
    entry: [node, path],
  }: Readonly<{
    editor: Editor;
    entry: NodeEntry;
  }>): ReadonlyArray<InlineReplaceDecoration<React.ReactNode>> => {
    if (!TextApi.isText(node) || node.text.length === 0 || path.length < 2) {
      return EMPTY_DECORATIONS;
    }

    if (editor.read.index(inkStrokeTextBindingsIndex).length === 0) {
      return EMPTY_DECORATIONS;
    }

    const parentPath = path.slice(0, -1);
    const parent = editor.read.nodes.get(parentPath)?.[0];

    if (!parent || !ElementApi.isElement(parent)) return EMPTY_DECORATIONS;

    const blockId = typeof parent.id === 'string' ? parent.id : null;

    if (!blockId) return EMPTY_DECORATIONS;

    const binding = editor.read.index(inkStrokeTextBindingIndex, blockId);

    if (!binding || binding.mode !== 'stroke' || binding.textModified) {
      return EMPTY_DECORATIONS;
    }

    if (
      !editor.read.view.isReadOnly() &&
      isBlockTargetedBySelection(editor, parentPath)
    ) {
      return EMPTY_DECORATIONS;
    }

    const isPrimaryLeaf = path.at(-1) === 0;

    return [
      {
        attributes: {
          'data-ink-stroke-text': binding.blockId,
          'data-ink-stroke-uri': binding.blobUri,
          style: isPrimaryLeaf
            ? { display: 'block', height: '100%', width: '100%' }
            : { display: 'none' },
        },
        key: `ink-stroke-text:${binding.blockId}:${path.join('.')}`,
        kind: 'replace',
        range: {
          anchor: { offset: 0, path },
          focus: { offset: node.text.length, path },
        },
        render: isPrimaryLeaf
          ? () => <InkStrokeTextWidget binding={binding} editor={editor} />
          : () => null,
        value: binding,
      },
    ];
  },
  static: false,
});
