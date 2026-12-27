import type * as React from 'react';

import {
  inkAdd,
  inkCanRemoveMark,
  inkMark,
  inkReanchor,
  inkRemove,
  inkShownMarks,
  type InkBox,
  type InkDigitizedMode,
  type InkSample,
  type InkTool,
} from '..';
import {
  getEditableElement,
  getEditorRootElement,
  hasPlugin,
  isEditorComposing,
  redo,
  type Editor,
  undo,
} from '../../core';
import { isComposingKeyEvent as domIsComposingKeyEvent } from '../../dom';
import { HistoryPlugin } from '../../history';
import { roundSample } from '../lib/inkCodec.internal';
import {
  boundsOfPolylines,
  densifySamples,
  placedSegment,
  pointInClipRect,
  pointToSegment,
  type InkPointXY as Point,
  type Point2D,
} from '../lib/inkGeometry.internal';
import { readShownPreview } from '../lib/inkRecords.internal';
import { simulatedPressure } from '../penStroke.internal';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import {
  inkLayerOriginOf,
  inkPointIn,
  type InkLayerOrigin,
} from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { pageGutterBandsOf } from './inkScrollClip.internal';

const isComposingKeyEvent = (
  event:
    | KeyboardEvent
    | {
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly nativeEvent?: KeyboardEvent;
      },
  editorOrComposing?: Editor | boolean
): boolean => {
  const native =
    'nativeEvent' in event && event.nativeEvent ? event.nativeEvent : event;
  const isComposing =
    typeof editorOrComposing === 'boolean'
      ? editorOrComposing
      : Boolean(editorOrComposing && isEditorComposing(editorOrComposing));

  return domIsComposingKeyEvent(native, isComposing);
};

export type InkPlacedItem = InkPlaced['ink'][number];
export type InkDragMove = (
  point: readonly [number, number],
  moveEvent: PointerEvent,
  start: readonly [number, number]
) => void;

export const INK_TOUCH_ACTION = 'pan-x pan-y';
export const INK_FINGER_TOUCH_ACTION = 'none';

const TEXT_INPUT_TYPES = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);
const activeInkViews = new WeakMap<Document, Editor>();
const pendingExitFocus = new WeakSet<Editor>();
const heldKeys = new WeakMap<object, string>();
const freezeStyles = new WeakMap<
  Document | ShadowRoot,
  { count: number; el: HTMLStyleElement }
>();
const INK_LAYER_CSS =
  '[data-ink-frozen="true"],[data-ink-frozen="true"] *{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;}' +
  '@media print{[data-ink-layer][data-ink-print="hide"]{display:none!important;}}' +
  '[data-ink-highlights],[data-ink-strokes]{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;}' +
  '[data-ink-highlights]{mix-blend-mode:var(--ink-highlight-blend,multiply);z-index:49;}[data-ink-strokes]{z-index:50;}' +
  '[data-ink-announcer]{border:0;clip-path:inset(50%);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px;}' +
  '[data-ink-brush-cursor]{opacity:0;pointer-events:none;transition:opacity 120ms ease-out;z-index:60;}' +
  '[data-ink-hover-card]{position:absolute;z-index:65;display:flex;align-items:center;gap:6px;max-width:320px;padding:4px 8px;border:1px solid var(--border,#e5e7eb);border-radius:8px;background:var(--popover,#fff);color:var(--popover-foreground,#111827);box-shadow:0 4px 12px rgba(0,0,0,.08);font-size:12px;line-height:16px;white-space:nowrap;pointer-events:auto;}' +
  '[data-ink-hover-card] button{background:transparent;border:1px solid var(--border,#d1d5db);border-radius:4px;color:inherit;cursor:pointer;font-size:12px;padding:1px 6px;}' +
  '[data-ink-hover-card] [data-ink-hover-delete]{color:#dc2626;}' +
  '[data-ink-selection-box]{position:absolute;z-index:55;box-sizing:border-box;border:1.5px dashed var(--ring,#3b82f6);border-radius:4px;pointer-events:none;transform-origin:center center;}' +
  '[data-ink-resize-handle]{position:absolute;width:10px;height:10px;border:1.5px solid var(--ring,#3b82f6);border-radius:2px;background:var(--background,#fff);pointer-events:auto;}' +
  '[data-ink-rotate-stem]{position:absolute;left:50%;top:-16px;width:1.5px;height:16px;background:var(--ring,#3b82f6);pointer-events:none;transform:translateX(-50%);}' +
  '[data-ink-rotate-handle]{position:absolute;left:50%;top:-26px;width:12px;height:12px;border:1.5px solid var(--ring,#3b82f6);border-radius:999px;background:var(--background,#fff);cursor:grab;pointer-events:auto;transform:translateX(-50%);}' +
  '[data-ink-angle-pill]{position:absolute;left:50%;top:-48px;padding:1px 6px;border-radius:999px;background:rgba(15,23,42,.85);color:#fff;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;pointer-events:none;transform:translateX(-50%);}' +
  '[data-ink-ruler]{position:absolute;z-index:54;display:flex;align-items:center;justify-content:space-between;width:440px;height:44px;padding:0 10px;border:1px solid rgba(15,23,42,.22);border-radius:6px;background:rgba(255,255,255,.86);backdrop-filter:blur(6px);box-shadow:0 4px 16px rgba(15,23,42,.14);color:#0f172a;cursor:grab;pointer-events:auto;touch-action:none;user-select:none;transform-origin:center center;}' +
  '[data-ink-ruler] svg{position:absolute;inset:0;pointer-events:none;}' +
  '[data-ink-ruler] button{display:flex;align-items:center;justify-content:center;width:24px;height:24px;}' +
  '[data-ink-ruler-close]{background:transparent;border:none;border-radius:4px;color:#475569;cursor:pointer;font-size:14px;}' +
  '[data-ink-ruler-angle]{padding:2px 8px;border-radius:999px;background:rgba(15,23,42,.08);font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;}' +
  '[data-ink-ruler-rotate]{background:#fff;border:1.5px solid #3b82f6;border-radius:999px;color:#2563eb;cursor:grab;font-size:12px;font-weight:700;}';

export const isStylusEraser = (e: PointerEvent) =>
  e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0);
export const isStylusBarrelButton = (e: PointerEvent) =>
  e.pointerType === 'pen' && (e.button === 2 || (e.buttons & 2) !== 0);
export const isStylusTouch = (t: Touch) =>
  (t as Touch & { touchType?: string }).touchType === 'stylus';
export const inkDraws = (
  e: PointerEvent,
  drawing: boolean,
  fingerDraws = false
) =>
  !drawing &&
  (fingerDraws || e.pointerType !== 'touch') &&
  e.button === 0 &&
  !isStylusEraser(e);

export const inkSamplesOf = (e: PointerEvent): readonly PointerEvent[] => {
  const list = e.getCoalescedEvents?.() ?? [];

  return list.length > 0 ? list : [e];
};

export const inkPressure = (
  e: PointerEvent,
  prev: Readonly<{ distance: number; pressure: number }> | undefined,
  size: number
) => {
  if (e.pointerType === 'pen') {
    const tilt = Math.hypot(e.tiltX || 0, e.tiltY || 0);
    const boost = tilt > 25 ? Math.min(0.25, ((tilt - 25) / 65) * 0.25) : 0;

    return Math.min(1, Math.min(1, Math.max(0, e.pressure)) + boost);
  }

  return prev ? simulatedPressure(prev.pressure, prev.distance, size) : 0.5;
};

export const afterDelay = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);

  return () => clearTimeout(id);
};

export const trySetPointerCapture = (target: Element, pointerId: number) => {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic or ended pointers cannot be captured.
  }
};

export const editableOf = (view: Editor): HTMLElement | null => {
  const mounted =
    getEditableElement(view) ?? getEditorRootElement(view) ?? null;

  return mounted instanceof HTMLElement ? mounted : null;
};

export const listen = (
  target: EventTarget | null | undefined,
  entries: ReadonlyArray<
    readonly [
      string,
      EventListenerOrEventListenerObject,
      AddEventListenerOptions?,
    ]
  >
): (() => void) => {
  if (!target) return () => {};
  for (const [type, fn, opts] of entries) {
    target.addEventListener(type, fn, opts);
  }

  return () => {
    for (const [type, fn, opts] of entries) {
      target.removeEventListener(type, fn, opts?.capture);
    }
  };
};

export const dispatchInkPassthrough = (
  e: PointerEvent,
  layer: HTMLElement
): boolean => {
  if (e.button !== 0) return false;
  const stack =
    layer.ownerDocument.elementsFromPoint?.(e.clientX, e.clientY) ?? [];
  const control =
    stack
      .find((el) => !layer.contains(el))
      ?.closest<HTMLElement>('[data-ink-passthrough]') ?? null;

  if (
    !control ||
    layer.contains(control) ||
    ('disabled' in control &&
      Boolean((control as HTMLButtonElement).disabled)) ||
    control.getAttribute('aria-disabled') === 'true'
  ) {
    return false;
  }
  // native-override: prevent overlay focus or selection while forwarding primary press to passthrough control
  e.preventDefault();
  const Ctor =
    layer.ownerDocument.defaultView?.PointerEvent ?? globalThis.PointerEvent;
  const handled =
    typeof Ctor === 'function' &&
    !control.dispatchEvent(
      new Ctor('pointerdown', {
        bubbles: true,
        button: e.button,
        buttons: e.buttons,
        cancelable: true,
        clientX: e.clientX,
        clientY: e.clientY,
        ctrlKey: e.ctrlKey,
        isPrimary: e.isPrimary,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
      })
    );

  if (!handled) control.click();

  return true;
};

export const markActiveInkView = (doc: Document, view: Editor) => {
  activeInkViews.set(doc, view);
};
export const clearActiveInkView = (doc: Document, view: Editor) => {
  if (activeInkViews.get(doc) === view) activeInkViews.delete(doc);
};
const isActiveInkView = (doc: Document, view: Editor) =>
  activeInkViews.get(doc) === view;
const requestInkExitFocus = (view: Editor) => {
  pendingExitFocus.add(view);
};
export const consumeInkExitFocus = (view: Editor) =>
  pendingExitFocus.delete(view);
export const focusInkView = (_view: Editor, layer: HTMLElement) => {
  if (!layer.contains(layer.ownerDocument.activeElement)) {
    layer.focus({ preventScroll: true });
  }
};

export const retainSharedInkFreezeStyles = (
  root: Document | ShadowRoot
): (() => void) => {
  let entry = freezeStyles.get(root);

  if (!entry) {
    const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;

    if (!doc) return () => {};
    const el = doc.createElement('style');

    el.setAttribute('data-ink-freeze-styles', '');
    el.textContent = INK_LAYER_CSS;
    const host =
      root.nodeType === 9
        ? ((root as Document).head ?? (root as Document).documentElement)
        : root;

    host?.append(el);
    entry = { count: 0, el };
    freezeStyles.set(root, entry);
  }
  entry.count += 1;

  return () => {
    const active = freezeStyles.get(root);

    if (!active) return;
    active.count -= 1;
    if (active.count <= 0) {
      active.el.remove();
      freezeStyles.delete(root);
    }
  };
};

export const isForeignEditableTarget = (
  target: EventTarget | null,
  editable: HTMLElement
): boolean => {
  if (!(target instanceof Element)) return false;
  if (target.localName === 'textarea' || target.localName === 'select') {
    return true;
  }
  if (target.localName === 'input') {
    const { type } = target as HTMLInputElement;

    return !type || TEXT_INPUT_TYPES.has(type);
  }
  if (editable.contains(target)) return false;
  const val = target
    .closest('[contenteditable]')
    ?.getAttribute('contenteditable');

  return val === '' || val === 'true' || val === 'plaintext-only';
};

const placedStrokesOf = (
  item: InkPlacedItem
): ReadonlyArray<readonly InkSample[]> => item.strokes ?? [item.mark.samples];

const sourceStrokesOf = (
  item: InkPlacedItem
): ReadonlyArray<readonly InkSample[]> =>
  item.sourceStrokes ?? placedStrokesOf(item);

export const boundsOfPlacedItems = (
  items: readonly InkPlacedItem[],
  ids?: ReadonlySet<string>
): InkBox | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const item of items) {
    if (ids && !ids.has(item.mark.id)) continue;
    const raw = boundsOfPolylines(placedStrokesOf(item));

    if (!raw) continue;
    const pad = item.mark.brush.size / 2;

    minX = Math.min(minX, raw.minX + item.dx - pad);
    minY = Math.min(minY, raw.minY + item.dy - pad);
    maxX = Math.max(maxX, raw.maxX + item.dx + pad);
    maxY = Math.max(maxY, raw.maxY + item.dy + pad);
  }

  if (!Number.isFinite(minX)) return null;
  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const width = Math.max(12, rawW);
  const height = Math.max(12, rawH);

  return {
    height,
    left: minX - (width - rawW) / 2,
    top: minY - (height - rawH) / 2,
    width,
  };
};

/** Clip-aware top-to-bottom stroke hit test using `pointToSegment` with AABB pre-check. */
export const hitTestPlacedMark = (
  x: number,
  y: number,
  items: readonly InkPlacedItem[],
  {
    filter,
    pad,
  }: Readonly<{ filter?: (item: InkPlacedItem) => boolean; pad: number }>
): Readonly<{ item: InkPlacedItem; left: number; top: number }> | null => {
  const pt: readonly [number, number] = [x, y];

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const { brush } = item.mark;

    if (
      !(brush.size > 0 && brush.opacity > 0) ||
      (filter && !filter(item)) ||
      (item.clip && !pointInClipRect(x, y, item.clip))
    ) {
      continue;
    }
    const strokes = placedStrokesOf(item);
    const raw = boundsOfPolylines(strokes);
    const tol = brush.size / 2 + pad;

    if (
      !raw ||
      x - item.dx < raw.minX - tol ||
      x - item.dx > raw.maxX + tol ||
      y - item.dy < raw.minY - tol ||
      y - item.dy > raw.maxY + tol
    ) {
      continue;
    }
    for (const samples of strokes) {
      if (samples.length === 1) {
        const ax = samples[0][0] + item.dx;
        const ay = samples[0][1] + item.dy;

        if (
          (!item.clip || pointInClipRect(ax, ay, item.clip)) &&
          Math.hypot(x - ax, y - ay) <= tol
        ) {
          return {
            item,
            left: raw.minX + item.dx,
            top: raw.minY + item.dy - brush.size / 2,
          };
        }
        continue;
      }
      for (let s = 1; s < samples.length; s += 1) {
        const seg = placedSegment(
          samples[s - 1],
          samples[s],
          item.dx,
          item.dy,
          item.clip
        );
        if (
          seg &&
          pointToSegment(pt, [seg[0].x, seg[0].y], [seg[1].x, seg[1].y]) <= tol
        ) {
          return {
            item,
            left: raw.minX + item.dx,
            top: raw.minY + item.dy - brush.size / 2,
          };
        }
      }
    }
  }

  return null;
};

/** Shared `createDocumentAnchorResolver` -> `reanchor` -> `onAnchorFlash` pipeline. */
export const reanchorPlacedMarks = ({
  editor,
  items,
  layer,
  onAnchorFlash,
  origin: explicitOrigin,
  requireAll = false,
  transform,
  view,
}: Readonly<{
  editor: Editor;
  items: readonly InkPlacedItem[];
  layer?: HTMLElement | null;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  origin?: InkLayerOrigin | null;
  requireAll?: boolean;
  transform: (x: number, y: number) => readonly [number, number];
  view: Editor;
}>): string[] => {
  const origin = explicitOrigin ?? (layer ? inkLayerOriginOf(layer) : null);

  if (!origin || items.length === 0) return [];
  const resolver = createDocumentAnchorResolver(view, origin);
  const anchored: Array<{
    flashRects: readonly InkBox[];
    id: string;
    input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
  }> = [];

  for (const item of items) {
    const sourceStrokes = sourceStrokesOf(item);

    if (
      item.digitized ||
      !inkCanRemoveMark(view, item.mark.id) ||
      (requireAll && sourceStrokes.length > 1)
    ) {
      if (requireAll) return [];
      continue;
    }
    const src =
      sourceStrokes.length === 1 ? sourceStrokes[0] : item.mark.samples;
    const res = resolver.anchor({
      at: item.mark.at,
      brush: item.mark.brush,
      samples: src.map(([x, y, p, t]) => {
        const [tx, ty] = transform(x + item.dx, y + item.dy);

        return roundSample([tx, ty, p, t]);
      }),
    });

    if (!res) {
      if (requireAll) return [];
      continue;
    }
    anchored.push({
      flashRects: res.flashRects,
      id: item.mark.id,
      input: res.input,
    });
  }
  if (anchored.length === 0) return [];

  let reanchored: string[] = [];

  editor.update((tx) => {
    reanchored = inkReanchor(
      tx,
      anchored.map(({ id, input }) => ({ id, input }))
    );
  });
  if (reanchored.length > 0 && onAnchorFlash) {
    const ids = new Set(reanchored);
    const rects = anchored
      .filter((e) => ids.has(e.id))
      .flatMap((e) => e.flashRects);

    if (rects.length > 0) onAnchorFlash(rects);
  }

  return reanchored;
};

/** Shared pointer-capture drag helper with guaranteed `lostpointercapture` and `blur` cleanup. */
export const startPointerDrag = ({
  event,
  layer,
  onEnd,
  onMove,
}: Readonly<{
  event: {
    button: number;
    clientX: number;
    clientY: number;
    currentTarget: HTMLElement;
    pointerId: number;
    preventDefault: () => void;
    stopPropagation: () => void;
  };
  layer: HTMLElement;
  onEnd?: (commit: boolean) => void;
  onMove: InkDragMove;
}>): (() => void) | null => {
  if (event.button !== 0) return null;
  event.stopPropagation();
  // native-override: keep handle drag from starting browser text selection or drawing an ink stroke
  event.preventDefault();
  const origin = inkLayerOriginOf(layer);

  if (!origin) return null;
  const { currentTarget: target, pointerId } = event;
  const start = inkPointIn(event.clientX, event.clientY, origin);

  trySetPointerCapture(target, pointerId);
  let done = false;
  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    stopTarget();
    stopWin();
    try {
      if (target.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture?.(pointerId);
      }
    } catch {
      // Synthetic or ended pointers cannot release capture.
    }
    onEnd?.(commit);
  };
  const onStop = (commit: boolean) => (e: Event) => {
    if ((e as PointerEvent).pointerId === pointerId) finish(commit);
  };
  const stopTarget = listen(target, [
    [
      'pointermove',
      (e) => {
        const pe = e as PointerEvent;

        if (pe.pointerId === pointerId) {
          onMove(inkPointIn(pe.clientX, pe.clientY, origin), pe, start);
        }
      },
    ],
    ['pointerup', onStop(true)],
    ['pointercancel', onStop(false)],
    ['lostpointercapture', onStop(false)],
  ]);
  const stopWin = listen(layer.ownerDocument.defaultView, [
    ['blur', () => finish(false)],
  ]);

  return () => finish(false);
};

/** Unified Ink keyboard handler shared by `InkPlugin.on.keyDown` and `InkContent` doc listener. */
export const handleInkKeyDown = ({
  editable,
  editor,
  event,
  getPainted,
  getState,
  layer,
  onAnchorFlash,
  onAnnounce,
  onCancelPicker,
  setPicked,
  setTool,
  swallowEmptyRemoves = false,
  view,
}: Readonly<{
  editable?: HTMLElement | null;
  editor: Editor;
  event: KeyboardEvent | React.KeyboardEvent;
  getPainted?: () => readonly InkPlacedItem[];
  getState: () => Readonly<{
    digitizedMode: InkDigitizedMode;
    hidden: boolean;
    picked: readonly string[];
    tool: InkTool | null;
  }>;
  layer?: HTMLElement | null;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  onAnnounce?: (message: string) => void;
  onCancelPicker?: () => void;
  setPicked: (ids: readonly string[]) => void;
  setTool: (tool: InkTool | null) => void;
  swallowEmptyRemoves?: boolean;
  view: Editor;
}>): boolean => {
  if (event.defaultPrevented || isComposingKeyEvent(event, view)) return false;
  if (!event.repeat) heldKeys.delete(view);

  const isReadOnly =
    view.state.readOnly || readShownPreview(view) !== undefined;
  let onInkSurface = false;

  if (editable && layer) {
    if (isForeignEditableTarget(event.target, editable)) return false;
    const doc = layer.ownerDocument;
    const { target } = event;
    const inForeignDialog =
      target instanceof Element &&
      Boolean(target.closest('[role="dialog"], [role="alertdialog"]'));

    if (inForeignDialog) return false;
    const container =
      editable.closest('[data-slot="editor-container"]') ??
      editable.parentElement;
    const inOwn =
      target instanceof Node &&
      (layer.contains(target) ||
        editable.contains(target) ||
        Boolean(container?.contains(target)));
    const onBody = target === doc.body || target === doc.documentElement;
    const activeView = isActiveInkView(doc, view);

    if (!inOwn && !(onBody && activeView)) return false;
    onInkSurface =
      target === layer ||
      (target instanceof Node &&
        (layer.contains(target) || editable.contains(target))) ||
      ((inOwn || onBody) && activeView);

    const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    const mod = !event.altKey && event.metaKey !== event.ctrlKey;
    const isUndo = mod && !event.shiftKey && key === 'z';
    const isRedo =
      mod &&
      ((key === 'z' && event.shiftKey) ||
        (event.ctrlKey && !event.shiftKey && key === 'y'));

    if (isUndo || isRedo) {
      if (isReadOnly || !hasPlugin(editor, HistoryPlugin)) {
        return false;
      }
      // native-override: route active Draw undo and redo to editor history while the editable is DOM-frozen
      event.preventDefault();
      event.stopPropagation();
      if (isUndo) undo(editor);
      else redo(editor);

      return true;
    }
  }

  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  const state = getState();

  if (
    onInkSurface &&
    state.tool?.type === 'lasso' &&
    !state.hidden &&
    layer &&
    getPainted
  ) {
    if (event.key === 'Tab') {
      const originOf = (item: InkPlacedItem) => {
        const pt = item.strokes?.[0]?.[0] ?? item.mark.samples[0];

        return pt ? [pt[0] + item.dx, pt[1] + item.dy] : [0, 0];
      };
      const ordered = [...getPainted()].sort((a, b) => {
        const [ax, ay] = originOf(a);
        const [bx, by] = originOf(b);

        return Math.abs(ay - by) > 6 ? ay - by : ax - bx;
      });

      if (ordered.length === 0) return false;
      // native-override: cycle selected ink marks with Tab while Lasso mode owns focus
      event.preventDefault();
      event.stopPropagation();
      const idx = state.picked[0]
        ? ordered.findIndex((item) => item.mark.id === state.picked[0])
        : -1;
      const nextIdx =
        idx < 0
          ? event.shiftKey
            ? ordered.length - 1
            : 0
          : (idx + (event.shiftKey ? -1 : 1) + ordered.length) % ordered.length;
      const next = ordered[nextIdx];

      if (!next) return false;
      setPicked([next.mark.id]);
      onAnnounce?.(
        `Ink mark ${nextIdx + 1} of ${ordered.length}${next.mark.author ? ` by ${next.mark.author}` : ''}`
      );

      return true;
    }

    if (!isReadOnly && state.picked.length > 0) {
      const step = event.shiftKey ? 16 : 4;
      const dx =
        event.key === 'ArrowLeft'
          ? -step
          : event.key === 'ArrowRight'
            ? step
            : 0;
      const dy =
        event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;

      if (dx !== 0 || dy !== 0) {
        // native-override: nudge selected ink marks with arrow keys instead of scrolling the page
        event.preventDefault();
        event.stopPropagation();
        const pickedSet = new Set(state.picked);
        const reanchored = reanchorPlacedMarks({
          editor,
          items: getPainted().filter((item) => pickedSet.has(item.mark.id)),
          layer,
          onAnchorFlash,
          transform: (x, y) => [x + dx, y + dy],
          view,
        });

        if (reanchored.length > 0) {
          setPicked([...new Set([...state.picked, ...reanchored])]);
          onAnnounce?.(
            `Moved ${reanchored.length} ink ${reanchored.length === 1 ? 'mark' : 'marks'}`
          );
        }

        return true;
      }
    }
  }

  if (heldKeys.get(view) === event.key) {
    // native-override: ignore repeated Escape or delete keys while an ink shortcut key is held down
    event.preventDefault();
    event.stopPropagation();

    return true;
  }
  const removes = event.key === 'Backspace' || event.key === 'Delete';

  if (
    (!removes && event.key !== 'Escape') ||
    (removes && isReadOnly) ||
    !state.tool ||
    state.hidden
  ) {
    return false;
  }

  const shown =
    state.tool.type === 'lasso' && state.picked.length > 0
      ? new Set(inkShownMarks(view).map((m) => m.id))
      : null;
  const picks = shown
    ? state.picked.filter((id) => {
        if (!inkMark(view, id)) return false;

        return removes
          ? shown.has(id) && inkCanRemoveMark(view, id)
          : shown.has(id) || state.digitizedMode !== 'hide';
      })
    : [];

  if (picks.length === 0) {
    if (!removes) {
      heldKeys.set(view, event.key);
      // native-override: exit active Draw on Escape and restore editable focus from the frozen ink layer
      event.preventDefault();
      event.stopPropagation();
      requestInkExitFocus(view);
      setTool(null);

      return true;
    }

    return swallowEmptyRemoves;
  }

  heldKeys.set(view, event.key);
  // native-override: clear or remove lasso-picked ink marks instead of triggering browser navigation
  event.preventDefault();
  event.stopPropagation();
  onCancelPicker?.();
  if (removes) {
    editor.update((tx) => {
      inkRemove(tx, picks);
    });
  }
  setPicked([]);

  return true;
};

export const applyPartialErase = (
  editor: Editor,
  view: Editor,
  origin: InkLayerOrigin,
  items: readonly InkPlacedItem[],
  eraserPath: readonly Point[],
  eraserRadius: number
) => {
  if (items.length === 0 || eraserPath.length === 0) return;
  const editable = editableOf(view);
  const gutters = editable ? pageGutterBandsOf(editable, origin) : [];
  const resolver = createDocumentAnchorResolver(view, origin);
  const toRemove: string[] = [];
  const toReanchor: Array<{
    id: string;
    input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
  }> = [];
  const toAdd: Array<NonNullable<ReturnType<typeof resolver.anchor>>['input']> =
    [];

  for (const item of items) {
    const { clip, dx, dy, mark } = item;
    const radius = eraserRadius + mark.brush.size / 2;
    const hits = (x: number, y: number) => {
      if (clip && !pointInClipRect(x, y, clip)) return false;
      if (gutters.some((g) => y >= g.top && y <= g.bottom)) return false;
      if (eraserPath.length === 1) {
        return Math.hypot(x - eraserPath[0].x, y - eraserPath[0].y) <= radius;
      }
      const pt: Point2D = [x, y];

      for (let i = 1; i < eraserPath.length; i += 1) {
        if (
          pointToSegment(
            pt,
            [eraserPath[i - 1].x, eraserPath[i - 1].y],
            [eraserPath[i].x, eraserPath[i].y]
          ) <= radius
        ) {
          return true;
        }
      }

      return false;
    };
    let erasedAny = false;
    const pieces = sourceStrokesOf(item).flatMap((stroke) => {
      if (stroke.length === 0) return [];
      const placed = stroke.map(([x, y, p, t]) =>
        roundSample([x + dx, y + dy, p, t])
      );

      if (placed.length === 1) {
        if (hits(placed[0][0], placed[0][1])) {
          erasedAny = true;

          return [];
        }

        return [placed];
      }
      const segs: InkSample[][] = [];
      let cur: InkSample[] = [];
      let strokeHit = false;

      for (const sample of densifySamples(placed, Math.max(4, radius * 0.5))) {
        if (hits(sample[0], sample[1])) {
          strokeHit = true;
          if (cur.length >= 2) segs.push(cur);
          cur = [];
        } else {
          cur.push(sample);
        }
      }
      if (!strokeHit) return [placed];
      erasedAny = true;
      if (cur.length >= 2) segs.push(cur);

      return segs;
    });

    if (!erasedAny) continue;
    if (pieces.length === 0) {
      toRemove.push(mark.id);
      continue;
    }
    const anchored = pieces.flatMap((samples) => {
      const res = resolver.anchor({ at: mark.at, brush: mark.brush, samples });

      return res ? [res.input] : [];
    });

    if (anchored.length !== pieces.length) continue;
    toReanchor.push({ id: mark.id, input: anchored[0] });
    for (let i = 1; i < anchored.length; i += 1) toAdd.push(anchored[i]);
  }
  if (toRemove.length === 0 && toReanchor.length === 0 && toAdd.length === 0) {
    return;
  }
  editor.update((tx) => {
    if (toRemove.length > 0) inkRemove(tx, toRemove);
    if (toReanchor.length > 0) inkReanchor(tx, toReanchor);
    for (const input of toAdd) inkAdd(tx, input);
  });
};
