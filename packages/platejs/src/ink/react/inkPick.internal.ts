import {
  inkCanRemoveMark,
  inkMark,
  inkRemove,
  inkShownMarks,
  type InkBox,
  type InkMark,
  type InkRulerState,
  type InkTool,
} from '..';
import { hasPlugin, redo, type Editor, undo } from '../../core';
import { HistoryPlugin } from '../../history';
import type { InkPointXY as Point } from '../lib/inkGeometry.internal';
import { readShownPreview } from '../lib/inkRecords.internal';
import { inkPickWork } from '../lib/inkWork.internal';
import { createInkCaptureController } from './inkCapture.internal';
import { createInkHitTest, visibleBrush } from './inkHitTest.internal';
import {
  applyPartialErase,
  dispatchInkPassthrough,
  editableOf,
  focusInkView,
  inkDraws,
  inkSamplesOf,
  isStylusBarrelButton,
  isStylusEraser,
  isStylusTouch,
  listen,
  markActiveInkView,
  reanchorPlacedMarks,
  trySetPointerCapture,
  type InkPlacedItem,
} from './inkInput.internal';
import {
  inkLayerOriginOf,
  inkPointIn,
  type InkLayerOrigin,
} from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import {
  getInkViewStore,
  inkSetPicked,
  inkToggleLastTool,
} from './inkPlugin.internal';
import type { InkPresenceHandle } from './inkPresence.internal';
import type { InkLayoutChange } from './inkWatch.internal';

type Contact = Readonly<{
  pointerId: number;
  pointerType: string;
  tool: InkTool;
}>;
type Dragging = Contact & {
  readonly ids: ReadonlySet<string>;
  readonly items: readonly InkPlacedItem[];
  moved: boolean;
  readonly start: Point;
  readonly startOrigin: InkLayerOrigin | null;
  readonly startScroll: Point;
};
type Erasing = Contact & {
  readonly buttonMask: 1 | 32;
  last: Point;
  readonly path: Point[];
  readonly pendingIds: Set<string>;
  readonly radius: number;
  readonly stylusEraser: boolean;
};
type Lassoing = Contact & {
  readonly loop: Point[];
  path: string;
};

const targetedInkLayer = (event: PointerEvent, layer: HTMLElement): boolean =>
  event.pointerType === 'mouse' &&
  event.target instanceof Node &&
  layer.contains(event.target);

const SVG_NS = 'http://www.w3.org/2000/svg';
const EMPTY_ERASING: ReadonlySet<string> = new Set();
const LOOP_ATTRS = {
  fill: 'none',
  opacity: '1',
  stroke: 'currentColor',
  'stroke-dasharray': '4 4',
  'stroke-width': '1',
};
type InkPickOptions = Readonly<{
  canErase: (mark: InkMark) => boolean;
  editor: Editor;
  eraserRing?: SVGCircleElement;
  fingerDraws?: () => boolean;
  holds: (mark: InkMark) => boolean;
  layer: HTMLElement;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  onDragOffset?: (ids: ReadonlySet<string>, dx: number, dy: number) => void;
  onErasingChange?: (ids: ReadonlySet<string>) => void;
  painted: () => InkPlaced['ink'];
  picked?: () => readonly string[];
  preview: SVGPathElement;
  tool: () => InkTool | null;
  view: Editor;
}>;

const createInkPickController = ({
  canErase,
  editor,
  eraserRing,
  fingerDraws = () => false,
  holds,
  layer,
  onAnchorFlash,
  onDragOffset,
  onErasingChange,
  painted,
  picked = () => getInkViewStore(view).get('picked'),
  preview,
  tool,
  view,
}: InkPickOptions) => {
  const hits = createInkHitTest();
  let contact: Dragging | Erasing | Lassoing | null = null;

  const showRing = (pt: Point, r: number) => {
    if (!eraserRing) return;
    eraserRing.setAttribute('cx', String(pt.x));
    eraserRing.setAttribute('cy', String(pt.y));
    eraserRing.setAttribute('r', String(r));
    eraserRing.removeAttribute('display');
  };
  const hideRing = () => {
    eraserRing?.setAttribute('display', 'none');
  };

  const pointOf = ({ clientX, clientY }: PointerEvent): Point => {
    const resolved = inkLayerOriginOf(layer);
    const origin =
      resolved ??
      (() => {
        const { left, top } = layer.getBoundingClientRect();

        return { left, top };
      })();
    const [x, y] = inkPointIn(clientX, clientY, origin);

    return { x, y };
  };

  const tapTargetAt = (point: Point) => {
    const items = painted();
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (
        visibleBrush(item.mark) &&
        holds(item.mark) &&
        hits.taps(item, point)
      ) {
        return item;
      }
    }
    return null;
  };

  const collectEraseHits = (erasing: Erasing, to: Point) => {
    erasing.path.push(to);
    const { last, pendingIds, radius } = erasing;
    const before = pendingIds.size;
    for (const item of painted()) {
      inkPickWork.boxChecks += 1;
      const { mark, digitized } = item;
      if (
        !digitized &&
        !pendingIds.has(mark.id) &&
        visibleBrush(mark) &&
        canErase(mark) &&
        hits.erases(item, last, to, radius)
      ) {
        pendingIds.add(mark.id);
      }
    }
    erasing.last = to;
    if (pendingIds.size !== before) onErasingChange?.(new Set(pendingIds));
  };

  const lasso = (lassoing: Lassoing, to: Point) => {
    const last = lassoing.loop.at(-1);

    if (last?.x === to.x && last.y === to.y) return;
    lassoing.loop.push(to);
    lassoing.path += `${last ? 'L' : 'M'}${to.x} ${to.y}`;
    preview.setAttribute('d', `${lassoing.path}Z`);
  };

  const pick = (loop: readonly Point[]) => {
    const inside = hits.lasso(loop);
    if (!inside) return;
    const ids: string[] = [];
    for (const item of painted()) {
      if (inside(item) && holds(item.mark)) ids.push(item.mark.id);
    }
    inkSetPicked(view, ids);
  };

  const end = () => {
    if (contact && 'loop' in contact) {
      preview.setAttribute('d', '');
      for (const name of ['stroke', 'stroke-dasharray', 'stroke-width']) {
        preview.removeAttribute(name);
      }
    } else if (contact && 'pendingIds' in contact) {
      onErasingChange?.(EMPTY_ERASING);
    } else if (contact && 'ids' in contact) {
      onDragOffset?.(EMPTY_ERASING, 0, 0);
    }
    contact = null;
    hideRing();
  };

  const holdOrEnd = (event: PointerEvent) => {
    if (event.pointerId !== contact?.pointerId) return null;
    if (tool() === contact.tool) return contact;
    end();

    return null;
  };

  return {
    cancel: end,
    cancelTouch: () => {
      if (contact?.pointerType === 'touch') end();
    },
    hasContact: () => contact !== null,
    isStylusErasing: () =>
      Boolean(contact && 'stylusEraser' in contact && contact.stylusEraser),
    onBlur: () => {
      if (contact) end();
      else hideRing();
    },
    onPointerCancel: (e: PointerEvent) => {
      if (e.pointerId === contact?.pointerId) end();
    },
    onPointerDown: (event: PointerEvent): boolean => {
      if (event.button === 2 && event.pointerType !== 'pen') return false;
      const current = tool();

      if (!current || contact !== null) return false;
      const stylusEraser = isStylusEraser(event);
      const stylusBarrel = !stylusEraser && isStylusBarrelButton(event);

      if (
        !stylusEraser &&
        !stylusBarrel &&
        ((current.type !== 'lasso' && current.type !== 'erase') ||
          !inkDraws(event, false, fingerDraws()))
      ) {
        return false;
      }
      // native-override: keep active erase, lasso, and stylus-eraser drags from starting browser text selection or drags in the editable
      event.preventDefault();
      markActiveInkView(layer.ownerDocument, view);
      trySetPointerCapture(layer, event.pointerId);

      const point = pointOf(event);
      const { pointerId, pointerType } = event;

      if (!stylusEraser && (current.type === 'lasso' || stylusBarrel)) {
        const pickedIds = picked();
        const pickedSet = pickedIds.length > 0 ? new Set(pickedIds) : null;
        const dragItems = pickedSet
          ? painted().filter(
              ({ digitized, mark }) =>
                !digitized && pickedSet.has(mark.id) && canErase(mark)
            )
          : [];
        const hitsDrag = dragItems.some((item) => hits.near(item, point, 10));
        if (hitsDrag) {
          const ed = editableOf(view);

          contact = {
            ids: new Set(dragItems.map(({ mark }) => mark.id)),
            items: dragItems,
            moved: false,
            pointerId,
            pointerType,
            start: point,
            startOrigin: inkLayerOriginOf(layer),
            startScroll: { x: ed?.scrollLeft ?? 0, y: ed?.scrollTop ?? 0 },
            tool: current,
          };

          return true;
        }
        contact = { loop: [], path: '', pointerId, pointerType, tool: current };
        for (const [k, v] of Object.entries(LOOP_ATTRS)) {
          preview.setAttribute(k, v);
        }
        lasso(contact, point);

        return true;
      }

      const buttonMask: 1 | 32 = stylusEraser
        ? (event.buttons & 32) !== 0
          ? 32
          : (event.buttons & 1) !== 0
            ? 1
            : 32
        : 1;
      const radius = current.type === 'erase' ? current.size / 2 : 8;

      contact = {
        buttonMask,
        last: point,
        path: [point],
        pendingIds: new Set(),
        pointerId,
        pointerType,
        radius,
        stylusEraser,
        tool: current,
      };
      if (stylusEraser || pointerType === 'touch') showRing(point, radius);
      collectEraseHits(contact, point);

      return true;
    },
    onPointerLeave: () => {
      if (!contact) hideRing();
    },
    onPointerMove: (event: PointerEvent) => {
      const active = contact;

      if (!active || event.pointerId !== active.pointerId) return;
      const mask =
        'buttonMask' in active
          ? active.buttonMask
          : active.pointerType === 'pen' && (event.buttons & 2) !== 0
            ? 2
            : 1;

      if (!(event.buttons & mask)) {
        end();

        return;
      }
      for (const sample of inkSamplesOf(event)) {
        const current = holdOrEnd(event);

        if (!current) return;
        const point = pointOf(sample);

        if ('loop' in current) lasso(current, point);
        else if ('ids' in current) {
          const moveOrigin = inkLayerOriginOf(layer);
          const rawDx = point.x - current.start.x;
          const rawDy = point.y - current.start.y;
          const snap = current.items[0];
          const live = snap
            ? painted().find((e) => e.mark.id === snap.mark.id)
            : undefined;

          if (
            !current.moved &&
            Math.hypot(
              rawDx * (moveOrigin?.scaleX ?? 1),
              rawDy * (moveOrigin?.scaleY ?? 1)
            ) < 4
          ) {
            continue;
          }
          current.moved = true;
          onDragOffset?.(
            current.ids,
            rawDx + (snap && live ? snap.dx - live.dx : 0),
            rawDy + (snap && live ? snap.dy - live.dy : 0)
          );
        } else {
          if (current.stylusEraser || current.pointerType === 'touch') {
            showRing(point, current.radius);
          }
          collectEraseHits(current, point);
        }
      }
    },
    onPointerUp: (event: PointerEvent) => {
      const current = holdOrEnd(event);

      if (!current) return;
      const release = pointOf(event);

      if ('ids' in current) {
        const dropOrigin = inkLayerOriginOf(layer);
        const ed = editableOf(view);
        const scrolled =
          (ed !== null &&
            (ed.scrollLeft !== current.startScroll.x ||
              ed.scrollTop !== current.startScroll.y)) ||
          (current.startOrigin !== null &&
            dropOrigin !== null &&
            (Math.abs(current.startOrigin.left - dropOrigin.left) > 0.5 ||
              Math.abs(current.startOrigin.top - dropOrigin.top) > 0.5));
        const dx = release.x - current.start.x;
        const dy = release.y - current.start.y;
        const moved =
          current.moved ||
          Math.hypot(
            dx * (dropOrigin?.scaleX ?? 1),
            dy * (dropOrigin?.scaleY ?? 1)
          ) >= 4;
        const { items } = current;

        end();
        if (moved && dropOrigin) {
          const byId = new Map(painted().map((e) => [e.mark.id, e]));
          const live = items
            .filter(({ mark }) => canErase(mark) && holds(mark))
            .map((s) => (!scrolled ? byId.get(s.mark.id) : undefined) ?? s);

          if (live.length === items.length && live.length > 0) {
            reanchorPlacedMarks({
              editor,
              items: live,
              onAnchorFlash,
              origin: dropOrigin,
              requireAll: true,
              transform: (x, y) => [x + dx, y + dy],
              view,
            });
          }
        }
        if (targetedInkLayer(event, layer)) focusInkView(view, layer);

        return;
      }

      if ('loop' in current) {
        lasso(current, release);
        end();
        const start = current.loop[0] ?? release;

        if (
          current.loop.every(
            (pt) => Math.hypot(pt.x - start.x, pt.y - start.y) < 4
          )
        ) {
          const hit = tapTargetAt(release);

          if (hit) {
            const cur = picked();
            const { id } = hit.mark;

            inkSetPicked(
              view,
              event.shiftKey
                ? cur.includes(id)
                  ? cur.filter((x) => x !== id)
                  : [...cur, id]
                : [id]
            );
          } else if (!event.shiftKey) {
            inkSetPicked(view, []);
          }
        } else {
          pick(current.loop);
        }
        if (targetedInkLayer(event, layer)) focusInkView(view, layer);

        return;
      }

      collectEraseHits(current, release);
      const isPartial =
        current.tool.type === 'erase' && current.tool.mode === 'partial';
      const { path: erasePath, radius: eraseRadius } = current;
      const toRemove = [...current.pendingIds].filter((id) => {
        const mark = inkMark(view, id);

        return mark !== undefined && canErase(mark);
      });
      const snap = isPartial ? painted() : [];
      const dropOrigin = isPartial ? inkLayerOriginOf(layer) : null;

      end();
      if (toRemove.length > 0) {
        if (isPartial && dropOrigin) {
          const hitSet = new Set(toRemove);

          applyPartialErase(
            editor,
            view,
            dropOrigin,
            snap.filter((e) => hitSet.has(e.mark.id)),
            erasePath,
            eraseRadius
          );
        } else {
          editor.update((tx) => {
            inkRemove(tx, toRemove);
          });
        }
      }
      if (targetedInkLayer(event, layer)) focusInkView(view, layer);
    },
  };
};

/** Single layer pointer/touch/gesture/cursor router for `InkContent`. */
export const attachInkRouter = ({
  brushCursor = () => null,
  canErase: customCanErase,
  editor,
  eraserRing,
  highlightPreview,
  holds: customHolds,
  laserGroup = null,
  layer,
  onGesture,
  picked: customPicked,
  presence,
  preview,
  surface,
  tool: customTool,
  view,
}: Readonly<{
  brushCursor?: () => SVGSVGElement | null;
  canErase?: (mark: InkMark) => boolean;
  editor: Editor;
  eraserRing?: SVGCircleElement;
  highlightPreview?: SVGPathElement;
  holds?: (mark: InkMark) => boolean;
  laserGroup?: SVGGElement | null;
  layer: HTMLElement;
  onGesture?: (kind: 'redo' | 'toggle-tool' | 'undo') => void;
  picked?: () => readonly string[];
  presence?: InkPresenceHandle;
  preview: SVGPathElement;
  surface: Readonly<{
    flashAnchors?: (rects: readonly InkBox[]) => void;
    painted: () => InkPlaced['ink'];
    setDragOffset?: (ids: ReadonlySet<string>, dx: number, dy: number) => void;
    setErasing?: (ids: ReadonlySet<string>) => void;
  }>;
  tool?: () => InkTool | null;
  view: Editor;
}>) => {
  const tools = getInkViewStore(view);
  const readOnly = () =>
    view.state.readOnly || readShownPreview(view) !== undefined;
  const tool =
    customTool ??
    (() => (readOnly() || tools.get('hidden') ? null : tools.get('tool')));
  const fingerDraws = () => tools.get('fingerDraws');
  let cachedShownList: ReadonlyArray<{ id: string }> | undefined;
  let cachedShownSet = new Set<object>();
  const isShownMark = (mark: { id: string }) => {
    const list = inkShownMarks(view);

    if (list !== cachedShownList) {
      cachedShownList = list;
      cachedShownSet = new Set(list);
    }

    return cachedShownSet.has(mark);
  };
  const capture = createInkCaptureController({
    editor,
    fingerDraws,
    highlightPreview,
    holdPreviewUntilPaint: true,
    layer,
    onAnchorFlash: surface.flashAnchors,
    onStrokeEnd: presence?.onStrokeEnd,
    onStrokePoint: presence?.onStrokePoint,
    preview,
    ruler: (): InkRulerState => tools.get('ruler'),
    tool,
    view,
  });
  const pick = createInkPickController({
    canErase:
      customCanErase ??
      ((mark) => {
        if (!isShownMark(mark) || !inkCanRemoveMark(view, mark.id)) {
          return false;
        }
        const active = tool();

        return (
          active?.type !== 'erase' ||
          active.only !== 'highlighter' ||
          mark.brush.opacity < 1
        );
      }),
    editor,
    eraserRing,
    fingerDraws,
    holds:
      customHolds ??
      ((mark) =>
        tools.get('digitizedMode') !== 'hide'
          ? inkMark(view, mark.id) === mark
          : isShownMark(mark)),
    layer,
    onAnchorFlash: surface.flashAnchors,
    onDragOffset: surface.setDragOffset,
    onErasingChange: surface.setErasing,
    painted: surface.painted,
    picked: customPicked ?? (() => tools.get('picked')),
    preview,
    tool,
    view,
  });

  const doc = layer.ownerDocument;
  const win = doc.defaultView;
  const mkSvg = (tag: string, attrs: Record<string, string>) => {
    const el = doc.createElementNS(SVG_NS, tag);

    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);

    return el;
  };
  const laserEls = laserGroup
    ? [
        mkSvg('path', {
          'data-ink-laser-glow': '',
          fill: 'none',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'stroke-width': '10',
        }),
        mkSvg('path', {
          'data-ink-laser-core': '',
          fill: 'none',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'stroke-width': '3.5',
        }),
        mkSvg('circle', {
          'data-ink-laser-tip': '',
          display: 'none',
          fill: '#ffffff',
          r: '4.5',
          'stroke-width': '2.5',
        }),
      ]
    : null;

  if (laserGroup && laserEls) laserGroup.append(...laserEls);
  let laserSamples: Array<{ at: number; x: number; y: number }> = [];
  let laserPtr: {
    color: string;
    id: number;
    origin: InkLayerOrigin | null;
    type: string;
  } | null = null;
  let laserRaf: number | null = null;

  const renderLaser = (): boolean => {
    if (!laserEls) return false;
    const [glow, core, tip] = laserEls;
    const now = performance.now();

    laserSamples = laserSamples.filter((pt) => now - pt.at <= 1200);
    const newest = laserSamples.at(-1);

    if (!newest) {
      glow.removeAttribute('d');
      core.removeAttribute('d');
      tip.setAttribute('display', 'none');

      return false;
    }
    const age = Math.max(0, 1 - (now - newest.at) / 1200);
    const color = laserPtr?.color ?? glow.getAttribute('stroke') ?? '#ef4444';
    const d =
      laserSamples.length === 1
        ? `M${newest.x} ${newest.y}L${newest.x + 0.1} ${newest.y}`
        : laserSamples
            .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`)
            .join('');

    for (const [el, mult] of [
      [glow, 32],
      [core, 95],
    ] as const) {
      el.setAttribute('d', d);
      el.setAttribute('stroke', color);
      el.setAttribute('stroke-opacity', String(Math.round(age * mult) / 100));
    }
    tip.setAttribute('cx', String(newest.x));
    tip.setAttribute('cy', String(newest.y));
    tip.setAttribute('stroke', color);
    tip.setAttribute('opacity', String(Math.round(age * 100) / 100));
    tip.removeAttribute('display');

    return true;
  };

  const scheduleLaserRaf = () => {
    if (laserRaf !== null || !win) return;
    laserRaf = win.requestAnimationFrame(() => {
      laserRaf = null;
      if (renderLaser()) scheduleLaserRaf();
    });
  };

  const appendLaser = (cx: number, cy: number) => {
    if (!laserEls || !laserPtr) return;
    const origin = laserPtr.origin ?? inkLayerOriginOf(layer);

    if (!origin) return;
    const [x, y] = inkPointIn(cx, cy, origin);
    const rx = Math.round(x * 10) / 10;
    const ry = Math.round(y * 10) / 10;
    const prev = laserSamples.at(-1);

    if (prev && Math.hypot(rx - prev.x, ry - prev.y) < 1.5) return;
    laserSamples.push({ at: performance.now(), x: rx, y: ry });
    presence?.onLaserPoint(rx, ry, laserPtr.color);
    if (renderLaser()) scheduleLaserRaf();
  };

  const cancelLaser = () => {
    if (laserPtr) {
      laserPtr = null;
      presence?.onStrokeEnd();
    }
    if (laserRaf !== null && win) win.cancelAnimationFrame(laserRaf);
    laserRaf = null;
    laserSamples = [];
    if (laserEls) {
      laserEls[0].removeAttribute('d');
      laserEls[1].removeAttribute('d');
      laserEls[2].setAttribute('display', 'none');
    }
  };

  const finishLaser = (e?: PointerEvent, focusOnMouse = false) => {
    if (!laserPtr || (e && e.pointerId !== laserPtr.id)) return;
    laserPtr = null;
    presence?.onStrokeEnd();
    if (laserSamples.length > 0) scheduleLaserRaf();
    if (focusOnMouse && e && targetedInkLayer(e, layer)) {
      focusInkView(view, layer);
    }
  };

  let cursorOrigin = inkLayerOriginOf(layer);
  let passthroughCache: ReadonlyArray<
    readonly [HTMLElement, number, number, number, number]
  > | null = null;
  let lastBarrelTapAt = Number.NEGATIVE_INFINITY;
  let activeTap: {
    cancelled: boolean;
    maxFingers: number;
    origins: Map<number, Point>;
    startedAt: number;
  } | null = null;

  const invalidateCursor = () => {
    cursorOrigin = null;
    passthroughCache = null;
  };
  const hideCursor = () => {
    const node = brushCursor();

    if (node) node.style.opacity = '0';
  };
  const isOverPassthrough = (e: PointerEvent) => {
    if (
      e.target instanceof Element &&
      e.target.closest(
        '[data-ink-passthrough], [data-ink-ruler], [data-ink-selection-box], [data-ink-hover-card]'
      )
    ) {
      return true;
    }
    if (capture.hasContact() || pick.hasContact() || laserPtr !== null) {
      return false;
    }
    const ed = editableOf(view);
    const scope =
      ed?.closest('[data-slot="editor-container"]') ?? ed?.parentElement ?? ed;
    const nodes = scope
      ? scope.querySelectorAll<HTMLElement>('[data-ink-passthrough]')
      : [];

    if (nodes.length === 0) {
      passthroughCache = null;

      return false;
    }
    const sameNodes =
      passthroughCache !== null &&
      passthroughCache.length === nodes.length &&
      passthroughCache.every(([el], i) => el === nodes[i]);

    if (!sameNodes) {
      const next: Array<
        readonly [HTMLElement, number, number, number, number]
      > = [];

      for (const el of nodes) {
        if (
          layer.contains(el) ||
          ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) ||
          el.getAttribute('aria-disabled') === 'true'
        ) {
          next.push([el, 0, 0, 0, 0]);
          continue;
        }
        const r = el.getBoundingClientRect();

        next.push([el, r.left, r.top, r.right, r.bottom]);
      }
      passthroughCache = next;
    }

    return (passthroughCache ?? []).some(
      ([, l, t, r, b]) =>
        r > l &&
        b > t &&
        e.clientX >= l &&
        e.clientX <= r &&
        e.clientY >= t &&
        e.clientY <= b
    );
  };
  const updateCursor = (e: PointerEvent) => {
    const node = brushCursor();

    if (!node) return;
    if (
      e.pointerType === 'touch' ||
      pick.isStylusErasing() ||
      isStylusEraser(e) ||
      isOverPassthrough(e)
    ) {
      node.style.opacity = '0';

      return;
    }
    cursorOrigin ??= inkLayerOriginOf(layer);
    if (!cursorOrigin) {
      node.style.opacity = '0';

      return;
    }
    const [x, y] = inkPointIn(e.clientX, e.clientY, cursorOrigin);

    node.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    node.style.opacity = '1';
  };
  const cancelTouch = () => {
    capture.cancelTouch();
    pick.cancelTouch();
    if (laserPtr?.type === 'touch') cancelLaser();
  };
  const cancel = () => {
    capture.cancel();
    pick.cancel();
    cancelLaser();
    activeTap = null;
    hideCursor();
  };
  const nonStylus = (list: TouchList) =>
    Array.from(list).filter((t) => !isStylusTouch(t));
  const guardTouch = (e: TouchEvent, fingerCount: number) => {
    const stylus =
      Array.from(e.changedTouches).some(isStylusTouch) ||
      Array.from(e.touches).some(isStylusTouch);

    if (
      !e.defaultPrevented &&
      e.cancelable &&
      (stylus || (fingerCount < 2 && fingerDraws()))
    ) {
      // native-override: block touch scroll and selection callouts during active stylus or finger-draw ink input
      e.preventDefault();
    }
  };

  const stopLayer = listen(layer, [
    [
      'touchstart',
      (ev) => {
        const e = ev as TouchEvent;

        if (!tool()) {
          activeTap = null;

          return;
        }
        const fingers = nonStylus(e.touches);

        if (fingers.length >= 2) cancelTouch();
        guardTouch(e, fingers.length);
        if (readOnly() || fingers.length === 0) return;
        const now = performance.now();

        if (!activeTap) {
          activeTap = {
            cancelled: false,
            maxFingers: fingers.length,
            origins: new Map(
              fingers.map((t) => [t.identifier, { x: t.clientX, y: t.clientY }])
            ),
            startedAt: now,
          };

          return;
        }
        if (now - activeTap.startedAt > 350) {
          activeTap.cancelled = true;

          return;
        }
        for (const t of fingers) {
          if (!activeTap.origins.has(t.identifier)) {
            activeTap.origins.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
        }
        activeTap.maxFingers = Math.max(activeTap.maxFingers, fingers.length);
        if (activeTap.maxFingers > 3) activeTap.cancelled = true;
      },
      { passive: false },
    ],
    [
      'touchmove',
      (ev) => {
        const e = ev as TouchEvent;

        if (!tool()) return;
        guardTouch(e, e.touches.length);
        if (!activeTap || activeTap.cancelled) return;
        for (const t of nonStylus(e.changedTouches)) {
          const o = activeTap.origins.get(t.identifier);

          if (o && Math.hypot(t.clientX - o.x, t.clientY - o.y) > 16) {
            activeTap.cancelled = true;

            return;
          }
        }
      },
      { passive: false },
    ],
    [
      'touchend',
      (ev) => {
        const e = ev as TouchEvent;

        if (!activeTap || nonStylus(e.touches).length > 0) return;
        const tap = activeTap;

        activeTap = null;
        if (
          tap.cancelled ||
          !tool() ||
          readOnly() ||
          performance.now() - tap.startedAt > 350 ||
          (tap.maxFingers !== 2 && tap.maxFingers !== 3)
        ) {
          return;
        }
        if (!hasPlugin(editor, HistoryPlugin)) return;
        if (tap.maxFingers === 2) {
          undo(editor);
          onGesture?.('undo');
        } else {
          redo(editor);
          onGesture?.('redo');
        }
      },
      { passive: true },
    ],
    [
      'touchcancel',
      () => {
        activeTap = null;
      },
      { passive: true },
    ],
    [
      'pointerdown',
      (ev) => {
        const e = ev as PointerEvent;

        if (e.button === 2 && e.pointerType !== 'pen') return;
        if (
          e.target instanceof Element &&
          e.target.closest('[data-ink-ruler], [data-ink-selection-box]')
        ) {
          hideCursor();

          return;
        }
        if (e.pointerType === 'pen') cancelTouch();
        if (e.defaultPrevented) return;
        const current = tool();

        if (!current) return;
        const stylusEraser = isStylusEraser(e);
        const stylusBarrel = !stylusEraser && isStylusBarrelButton(e);

        if (stylusBarrel && !readOnly()) {
          const now = performance.now();

          if (now - lastBarrelTapAt <= 350) {
            lastBarrelTapAt = Number.NEGATIVE_INFINITY;
            // native-override: consume stylus barrel double-tap to switch ink tools without opening browser context menus
            e.preventDefault();
            cancel();
            if (inkToggleLastTool(view)) {
              onGesture?.('toggle-tool');
            }

            return;
          }
          lastBarrelTapAt = now;
        }
        if (capture.hasContact() || pick.hasContact() || laserPtr !== null) {
          return;
        }
        if (
          !stylusEraser &&
          !stylusBarrel &&
          inkDraws(e, false, fingerDraws()) &&
          dispatchInkPassthrough(e, layer)
        ) {
          hideCursor();

          return;
        }
        if (
          stylusEraser ||
          stylusBarrel ||
          current.type === 'lasso' ||
          current.type === 'erase'
        ) {
          pick.onPointerDown(e);
        } else if (
          current.type === 'laser' &&
          laserEls &&
          inkDraws(e, false, fingerDraws())
        ) {
          // native-override: prevent laser pointer drag from starting browser text selection
          e.preventDefault();
          markActiveInkView(doc, view);
          laserPtr = {
            color: current.color ?? '#ef4444',
            id: e.pointerId,
            origin: inkLayerOriginOf(layer),
            type: e.pointerType,
          };
          laserSamples = [];
          trySetPointerCapture(layer, e.pointerId);
          appendLaser(e.clientX, e.clientY);
        } else if (current.type === 'draw') {
          capture.onPointerDown(e);
        }
        updateCursor(e);
      },
    ],
    [
      'pointermove',
      (ev) => {
        const e = ev as PointerEvent;

        if (capture.hasContact()) capture.onPointerMove(e);
        else if (pick.hasContact()) pick.onPointerMove(e);
        else if (laserPtr?.id === e.pointerId) {
          appendLaser(e.clientX, e.clientY);
        }
        updateCursor(e);
      },
    ],
    [
      'pointerup',
      (ev) => {
        const e = ev as PointerEvent;

        if (capture.hasContact()) capture.onPointerUp(e);
        else if (pick.hasContact()) pick.onPointerUp(e);
        else if (laserPtr) finishLaser(e, true);
        updateCursor(e);
      },
    ],
    [
      'pointercancel',
      (ev) => {
        const e = ev as PointerEvent;

        capture.onPointerCancel(e);
        pick.onPointerCancel(e);
        finishLaser(e, false);
      },
    ],
    [
      'lostpointercapture',
      (ev) => {
        const e = ev as PointerEvent;

        capture.onLostPointerCapture(e);
        pick.onPointerCancel(e);
        finishLaser(e, false);
      },
    ],
    [
      'pointerenter',
      () => {
        invalidateCursor();
      },
    ],
    [
      'pointerleave',
      () => {
        invalidateCursor();
        pick.onPointerLeave();
        hideCursor();
      },
    ],
  ]);
  const stopWin = listen(win, [
    [
      'blur',
      () => {
        invalidateCursor();
        pick.onBlur();
        finishLaser(undefined, false);
        hideCursor();
      },
    ],
    ['orientationchange', invalidateCursor],
  ]);
  const stopViewport = listen(win?.visualViewport, [
    ['resize', invalidateCursor],
    ['scroll', invalidateCursor],
  ]);

  return {
    cancel,
    detach: () => {
      cancel();
      capture.detach();
      if (laserEls) for (const el of laserEls) el.remove();
      stopLayer();
      stopWin();
      stopViewport();
    },
    layoutChanged: (change?: InkLayoutChange) => {
      invalidateCursor();
      if (change) capture.layoutChanged(change);
    },
    onPainted: () => {
      passthroughCache = null;
      capture.onPainted();
    },
  };
};
