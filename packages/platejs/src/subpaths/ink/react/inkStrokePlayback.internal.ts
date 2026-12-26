import { type Editor, getEditableElement, indexGet } from '../../../core';
import { getInternalEditorRuntimeOwner } from '../../../features/ink/lib/inkCodec.internal';
import {
  assertValidInkStrokePayload,
  decodeInkStrokePayload,
  encodeInkStrokePayload,
  type InkPlaybackStroke,
  type InkStrokePlaybackPayload,
  type InkStrokeTextBinding,
  inkStrokeTextBindingIndex,
  isInkStrokeBlobUri,
} from '../../../features/ink/lib/inkStrokeText.internal';
import type { AnchorGeometry } from '../../anchors/react/types';
import {
  measureElementAnchorGeometry,
  resolveAnchorElement,
} from './inkLayerHost.internal';

/**
 * Structural content-addressed blob store satisfied by `BlobStore`
 * (`platejs/workspace`).
 */
export type InkStrokeBlobStore =
  | Readonly<{
      put?(source: Uint8Array): Promise<Readonly<{ uri: string }>>;
      read(
        uri: string,
        options?: Readonly<{ signal?: AbortSignal }>
      ): Promise<Uint8Array | null>;
    }>
  | Readonly<{
      get(hash: string): Promise<Uint8Array | null>;
      put?(source: Uint8Array): Promise<Readonly<{ uri: string }>>;
      read?(
        uri: string,
        options?: Readonly<{ signal?: AbortSignal }>
      ): Promise<Uint8Array | null>;
    }>;

/** Snapshot shape read from a deterministic `platejs/ink` clock. */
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

type InkStrokeViewState = {
  blurred: boolean;
  editable: HTMLElement | null;
  editor: Editor;
};

export type InkStrokeRuntime = {
  blobStore: InkStrokeBlobStore | null;
  failedLoads: Set<string>;
  listeners: Set<() => void>;
  mapTimeMs: ((timelineTimeMs: number) => number) | null;
  paint: InkStrokeTextPainter | null;
  payloads: Map<string, InkStrokePlaybackPayload>;
  pendingLoads: Map<string, Promise<void>>;
  staticTimeMs: number | null;
  timeline: InkStrokeTimeline | null;
  views: Map<Editor, InkStrokeViewState>;
};

const STROKE_RUNTIMES = new WeakMap<object, InkStrokeRuntime>();

const runtimeOwnerOf = (editor: Editor): object =>
  getInternalEditorRuntimeOwner(editor) ?? editor;

export const getStrokeRuntime = (editor: Editor): InkStrokeRuntime => {
  const owner = runtimeOwnerOf(editor);
  let runtime = STROKE_RUNTIMES.get(owner);

  if (!runtime) {
    runtime = {
      blobStore: null,
      failedLoads: new Set(),
      listeners: new Set(),
      mapTimeMs: null,
      paint: null,
      payloads: new Map(),
      pendingLoads: new Map(),
      staticTimeMs: null,
      timeline: null,
      views: new Map(),
    };
    STROKE_RUNTIMES.set(owner, runtime);
  }

  return runtime;
};

const getViewState = (
  runtime: InkStrokeRuntime,
  editor: Editor
): InkStrokeViewState => {
  let state = runtime.views.get(editor);

  if (!state) {
    state = { blurred: false, editable: null, editor };
    runtime.views.set(editor, state);
  }

  return state;
};

export const isViewBlurred = (editor: Editor): boolean =>
  getStrokeRuntime(editor).views.get(editor)?.blurred ?? false;

export const setViewBlurred = (editor: Editor, blurred: boolean): void => {
  const runtime = getStrokeRuntime(editor);

  getViewState(runtime, editor).blurred = blurred;
};

const notifyStrokeRuntime = (runtime: InkStrokeRuntime) => {
  for (const listener of runtime.listeners) listener();
};

export const subscribeStrokeRuntime = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const runtime = getStrokeRuntime(editor);

  runtime.listeners.add(listener);

  return () => {
    runtime.listeners.delete(listener);
  };
};

export const bindInkStrokeView = (
  editor: Editor,
  editable: HTMLElement | null
): void => {
  const runtime = getStrokeRuntime(editor);
  const existing = runtime.views.get(editor);
  const editableChanged = Boolean(editable) && existing?.editable !== editable;

  if (existing) {
    if (editable) existing.editable = editable;
    runtime.views.delete(editor);
    runtime.views.set(editor, existing);
  } else {
    runtime.views.set(editor, { blurred: false, editable, editor });
  }

  if (editableChanged) notifyStrokeRuntime(runtime);
};

export const unbindInkStrokeView = (
  editor: Editor,
  expectedEditable: HTMLElement | null
): void => {
  const runtime = getStrokeRuntime(editor);
  const existing = runtime.views.get(editor);

  if (!existing) return;
  if (expectedEditable && existing.editable !== expectedEditable) return;
  if (existing.editable?.isConnected) return;

  existing.editable = null;
  runtime.views.delete(editor);
  notifyStrokeRuntime(runtime);
};

const resolveStrokeViewTarget = (
  runtime: InkStrokeRuntime,
  editor: Editor
): Readonly<{ editable: HTMLElement | null; targetEditor: Editor }> => {
  const own = runtime.views.get(editor);
  const ownEditable = own?.editable ?? getEditableElement(editor);

  if (ownEditable?.isConnected) {
    return { editable: ownEditable, targetEditor: own?.editor ?? editor };
  }

  if (editor === runtimeOwnerOf(editor)) {
    let fallback: InkStrokeViewState | null = null;

    for (const [viewEditor, viewState] of runtime.views) {
      if (viewState.editable && !viewState.editable.isConnected) {
        runtime.views.delete(viewEditor);
        continue;
      }
      if (viewState.editable?.isConnected) {
        fallback = viewState;
      }
    }

    if (fallback) {
      return { editable: fallback.editable, targetEditor: fallback.editor };
    }
  }

  return {
    editable: null,
    targetEditor: own?.editor ?? editor,
  };
};

/** Attach a `BlobStore` (`platejs/workspace`) to resolve stroke payloads by URI. */
export const setInkStrokeBlobStore = (
  editor: Editor,
  blobStore: InkStrokeBlobStore | null
): void => {
  const runtime = getStrokeRuntime(editor);

  runtime.blobStore = blobStore;
  runtime.failedLoads.clear();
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

  const valid = assertValidInkStrokePayload(payload);
  const runtime = getStrokeRuntime(editor);

  runtime.failedLoads.delete(blobUri);
  runtime.payloads.set(blobUri, valid);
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

  const valid = assertValidInkStrokePayload(payload);
  const bytes = encodeInkStrokePayload(valid);
  const { uri } = await blobStore.put(bytes);

  registerInkStrokePayload(editor, uri, valid);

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
    !runtime.pendingLoads.has(blobUri) &&
    !runtime.failedLoads.has(blobUri)
  ) {
    const readPromise =
      typeof store.read === 'function'
        ? store.read(blobUri)
        : 'get' in store && typeof store.get === 'function'
          ? store.get(blobUri.replace(/^blob:(?:sha256:)?/, ''))
          : Promise.resolve(null);
    const load = readPromise
      .then((bytes) => {
        if (!bytes || runtime.blobStore !== store) return;
        const decoded = decodeInkStrokePayload(bytes);

        if (decoded) {
          runtime.payloads.set(blobUri, decoded);
          notifyStrokeRuntime(runtime);
        } else {
          runtime.failedLoads.add(blobUri);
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

/** Bind a deterministic `platejs/ink` clock and optional custom painter to `editor`. */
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

export const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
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

const sampleInkPlaybackStrokePoint = (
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

export const currentStrokeTimeMs = (runtime: InkStrokeRuntime): number => {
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
  const binding = indexGet(editor, inkStrokeTextBindingIndex, blockId);

  if (!binding) return null;

  const payload = readInkStrokePayload(editor, binding.blobUri);

  if (!payload || payload.strokes.length === 0) return null;

  const runtime = getStrokeRuntime(editor);
  const { editable, targetEditor } = resolveStrokeViewTarget(runtime, editor);
  const element =
    resolveAnchorElement(
      targetEditor,
      { id: blockId, kind: 'node-id' },
      editable
    ) ??
    resolveAnchorElement(
      targetEditor,
      { key: binding.key, kind: 'node-key' },
      editable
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
