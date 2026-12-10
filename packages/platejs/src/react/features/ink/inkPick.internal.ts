import {
  BaseInkPlugin,
  type InkBox,
  type InkMark,
  type InkSample,
  type InkTool,
} from '../../../features/ink/lib';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import { segmentGap, windsAround } from '../../../internal/penStroke.internal';
import type { Editor } from '../../core';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import { applyPartialErase } from './inkEraseSplit.internal';
import {
  dispatchInkPassthrough,
  focusInkView,
  inkDraws,
  inkSamplesOf,
  isStylusBarrelButton,
  isStylusEraser,
  markActiveInkView,
} from './inkInput.internal';
import {
  type InkLayerOrigin,
  inkLayerOriginOf,
  inkPointIn,
} from './inkMeasure.internal';
import { inkOutlinePoints, inkStrokeOutlinesPoints } from './inkPaint.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';
import {
  clipSegmentToRect,
  type InkClipRect,
  pointInClipRect,
} from './inkScrollClip.internal';

type Point = Readonly<{ x: number; y: number }>;

const DEFAULT_STYLUS_ERASER_RADIUS = 8;
const DRAG_HIT_PAD = 10;
const DRAG_THRESHOLD_PX = 4;
const TAP_HIT_PAD = 8;
const EMPTY_ERASING: ReadonlySet<string> = new Set();

type DragItemSnapshot = Readonly<{
  dx: number;
  dy: number;
  mark: InkMark;
  strokes?: ReadonlyArray<readonly InkSample[]>;
}>;

type Dragging = {
  readonly ids: ReadonlySet<string>;
  readonly items: readonly DragItemSnapshot[];
  moved: boolean;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly start: Point;
  readonly startOrigin: InkLayerOrigin | null;
  readonly startScroll: Point;
  readonly tool: InkTool;
};

type Erasing = {
  readonly buttonMask: 1 | 32;
  last: Point;
  readonly path: Point[];
  readonly pendingIds: Set<string>;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly radius: number;
  readonly tool: InkTool;
};

type Lassoing = {
  readonly loop: Point[];
  path: string;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly tool: InkTool;
};

type Box = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type Outline = Readonly<{
  box: Box;
  polygons: ReadonlyArray<readonly Point[]>;
}>;

const metrics = { boxChecks: 0, sampleTests: 0, segmentTests: 0 };

export const getInkPickMetrics = () => Object.freeze({ ...metrics });

const LOOP = {
  fill: 'none',
  opacity: '1',
  stroke: 'currentColor',
  'stroke-dasharray': '4 4',
  'stroke-width': '1',
};

const boxOf = (points: readonly Point[]): Box => {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }

  return { bottom, left, right, top };
};

const clampPointToClip = (point: Point, clip: InkClipRect): Point => ({
  x: Math.min(clip.right, Math.max(clip.left, point.x)),
  y: Math.min(clip.bottom, Math.max(clip.top, point.y)),
});

const touchesPolygon = (
  points: readonly Point[],
  a: Point,
  b: Point,
  radius: number,
  localClip?: InkClipRect
) => {
  metrics.segmentTests += 1;
  if (!localClip) {
    if (windsAround(points, a)) return true;

    return points.some(
      (corner, at) =>
        segmentGap(a, b, corner, points[(at + 1) % points.length]) <= radius
    );
  }
  if (localClip.right <= localClip.left || localClip.bottom <= localClip.top) {
    return false;
  }

  const inner = clipSegmentToRect(a, b, localClip);

  if (
    inner &&
    (windsAround(points, inner[0]) || windsAround(points, inner[1]))
  ) {
    return true;
  }

  for (const probe of [a, b]) {
    const clamped = clampPointToClip(probe, localClip);

    if (
      Math.hypot(probe.x - clamped.x, probe.y - clamped.y) <= radius &&
      windsAround(points, clamped)
    ) {
      return true;
    }
  }

  for (let at = 0; at < points.length; at += 1) {
    const clippedEdge = clipSegmentToRect(
      points[at],
      points[(at + 1) % points.length],
      localClip
    );

    if (
      clippedEdge &&
      segmentGap(a, b, clippedEdge[0], clippedEdge[1]) <= radius
    ) {
      return true;
    }
  }

  return false;
};

const touches = (
  { polygons }: Outline,
  a: Point,
  b: Point,
  radius: number,
  localClip?: InkClipRect
) =>
  polygons.some(
    (points) =>
      points.length >= 3 && touchesPolygon(points, a, b, radius, localClip)
  );

const strokesMostlyInside = (
  loop: readonly Point[],
  strokes: ReadonlyArray<readonly InkSample[]>,
  dx: number,
  dy: number,
  clip?: InkClipRect
) => {
  let totalLen = 0;
  let insideLen = 0;

  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i += 1) {
      const a = stroke[i - 1];
      const b = stroke[i];
      const p0: Point = { x: a[0] + dx, y: a[1] + dy };
      const p1: Point = { x: b[0] + dx, y: b[1] + dy };
      const clipped = clip
        ? clipSegmentToRect(p0, p1, clip)
        : ([p0, p1] as const);

      if (!clipped) continue;

      const [c0, c1] = clipped;
      const len = Math.hypot(c1.x - c0.x, c1.y - c0.y);

      if (len === 0) continue;

      const mx = (c0.x + c1.x) / 2;
      const my = (c0.y + c1.y) / 2;

      totalLen += len;
      metrics.sampleTests += 1;
      if (windsAround(loop, { x: mx, y: my })) {
        insideLen += len;
      }
    }
  }

  if (totalLen > 0) return insideLen > totalLen / 2;

  const points = strokes
    .flat()
    .filter(([x, y]) => !clip || pointInClipRect(x + dx, y + dy, clip));

  if (points.length === 0) return false;

  const inside = points.filter(([x, y]) => {
    metrics.sampleTests += 1;

    return windsAround(loop, { x: x + dx, y: y + dy });
  });

  return inside.length > points.length / 2;
};

export const attachInkPick = ({
  canErase,
  editor,
  eraserRing,
  fingerDraws = () => false,
  holds,
  layer,
  onAnchorFlash,
  onDragOffset,
  onErasingChange,
  onPenDown,
  painted,
  picked = () => view.plugin(InkPlugin).viewStore.get('picked'),
  preview,
  tool,
  view,
}: Readonly<{
  canErase: (mark: InkMark) => boolean;
  editor: Editor;
  eraserRing?: SVGCircleElement;
  fingerDraws?: () => boolean;
  holds: (mark: InkMark) => boolean;
  layer: HTMLElement;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  onDragOffset?: (ids: ReadonlySet<string>, dx: number, dy: number) => void;
  onErasingChange?: (ids: ReadonlySet<string>) => void;
  onPenDown?: () => void;
  painted: () => InkPlaced['ink'];
  picked?: () => readonly string[];
  preview: SVGPathElement;
  tool: () => InkTool | null;
  view: Editor;
}>) => {
  const outlines = new WeakMap<object, Outline>();
  const win = layer.ownerDocument.defaultView;
  let contact: Dragging | Erasing | Lassoing | null = null;
  let hoverOrigin: InkLayerOrigin | null = null;

  const showRing = (point: Point, radius: number) => {
    if (!eraserRing) return;
    eraserRing.setAttribute('cx', String(point.x));
    eraserRing.setAttribute('cy', String(point.y));
    eraserRing.setAttribute('r', String(radius));
    eraserRing.removeAttribute('display');
  };

  const hideRing = () => {
    eraserRing?.setAttribute('display', 'none');
  };

  const outlineOf = (
    mark: InkMark,
    strokes: ReadonlyArray<readonly InkSample[]> | undefined
  ) => {
    const key: object = strokes ?? mark;
    let outline = outlines.get(key);

    if (!outline) {
      const rawPolys = strokes
        ? inkStrokeOutlinesPoints(mark.brush, strokes)
        : [inkOutlinePoints(mark)];
      const polygons = rawPolys.map((poly) =>
        poly.map(([x, y]): Point => ({ x, y }))
      );

      outline = { box: boxOf(polygons.flat()), polygons };
      outlines.set(key, outline);
    }

    return outline;
  };

  const pointOf = ({ clientX, clientY }: PointerEvent): Point => {
    const origin = inkLayerOriginOf(layer);

    if (!origin) {
      const { left, top } = layer.getBoundingClientRect();

      return { x: clientX - left, y: clientY - top };
    }

    const [x, y] = inkPointIn(clientX, clientY, origin);

    return { x, y };
  };

  const hoverPointOf = ({ clientX, clientY }: PointerEvent): Point => {
    if (!hoverOrigin) {
      const resolved = inkLayerOriginOf(layer);

      if (resolved) {
        hoverOrigin = resolved;
      } else {
        const { left, top } = layer.getBoundingClientRect();

        hoverOrigin = { left, top };
      }
    }

    const [x, y] = inkPointIn(clientX, clientY, hoverOrigin);

    return { x, y };
  };

  const collectEraseHits = (erasing: Erasing, to: Point) => {
    erasing.path.push(to);
    const { last: from, pendingIds, radius } = erasing;
    let added = false;

    for (const { clip, digitized, dx, dy, mark, strokes } of painted()) {
      metrics.boxChecks += 1;
      if (
        digitized ||
        pendingIds.has(mark.id) ||
        !(mark.brush.size > 0 && mark.brush.opacity > 0) ||
        !canErase(mark)
      ) {
        continue;
      }

      const inflatedClip = clip
        ? {
            bottom: clip.bottom + radius,
            left: clip.left - radius,
            right: clip.right + radius,
            top: clip.top - radius,
          }
        : undefined;
      const clippedSeg = inflatedClip
        ? clipSegmentToRect(from, to, inflatedClip)
        : [from, to];

      if (!clippedSeg) continue;

      const [segFrom, segTo] = clippedSeg;
      const outline = outlineOf(mark, strokes);
      const { box } = outline;
      const a = { x: segFrom.x - dx, y: segFrom.y - dy };
      const b = { x: segTo.x - dx, y: segTo.y - dy };
      const localClip = clip
        ? {
            bottom: clip.bottom - dy,
            left: clip.left - dx,
            right: clip.right - dx,
            top: clip.top - dy,
          }
        : undefined;

      if (
        Math.min(a.x, b.x) <= box.right + radius &&
        Math.max(a.x, b.x) >= box.left - radius &&
        Math.min(a.y, b.y) <= box.bottom + radius &&
        Math.max(a.y, b.y) >= box.top - radius &&
        touches(outline, a, b, radius, localClip)
      ) {
        pendingIds.add(mark.id);
        added = true;
      }
    }

    erasing.last = to;
    if (added) onErasingChange?.(new Set(pendingIds));
  };

  const lasso = (lassoing: Lassoing, to: Point) => {
    const last = lassoing.loop.at(-1);

    if (last?.x === to.x && last.y === to.y) return;
    lassoing.loop.push(to);
    lassoing.path += `${last ? 'L' : 'M'}${to.x} ${to.y}`;
    preview.setAttribute('d', `${lassoing.path}Z`);
  };

  const pick = (loop: readonly Point[]) => {
    const { bottom, left, right, top } = boxOf(loop);
    const picks = painted().filter(({ clip, dx, dy, mark, strokes }) => {
      metrics.boxChecks += 1;
      if (!(mark.brush.size > 0 && mark.brush.opacity > 0)) return false;
      if (
        clip &&
        (clip.left > right ||
          clip.right < left ||
          clip.top > bottom ||
          clip.bottom < top)
      ) {
        return false;
      }

      const { box } = outlineOf(mark, strokes);

      if (
        box.left + dx > right ||
        box.right + dx < left ||
        box.top + dy > bottom ||
        box.bottom + dy < top
      ) {
        return false;
      }

      if (strokes || clip) {
        return (
          strokesMostlyInside(loop, strokes ?? [mark.samples], dx, dy, clip) &&
          holds(mark)
        );
      }

      const inside = mark.samples.filter(([x, y]) => {
        metrics.sampleTests += 1;

        return windsAround(loop, { x: x + dx, y: y + dy });
      });

      return inside.length > mark.samples.length / 2 && holds(mark);
    });

    view.plugin(InkPlugin).api.setPicked(picks.map(({ mark }) => mark.id));
  };

  const pickedDragTargetsAt = (point: Point) => {
    const pickedIds = picked();

    if (pickedIds.length === 0) return null;

    const pickedSet = new Set(pickedIds);
    const items = painted().filter(
      ({ digitized, mark }) =>
        !digitized && pickedSet.has(mark.id) && canErase(mark)
    );

    if (items.length === 0) return null;

    const hit = items.some(({ clip, dx, dy, mark, strokes }) => {
      if (clip && !pointInClipRect(point.x, point.y, clip)) return false;

      const { box } = outlineOf(mark, strokes);

      return (
        point.x >= box.left + dx - DRAG_HIT_PAD &&
        point.x <= box.right + dx + DRAG_HIT_PAD &&
        point.y >= box.top + dy - DRAG_HIT_PAD &&
        point.y <= box.bottom + dy + DRAG_HIT_PAD
      );
    });

    return hit ? items : null;
  };

  const tapTargetAt = (point: Point) => {
    const items = painted();

    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      const { clip, dx, dy, mark, strokes } = item;

      if (!holds(mark)) continue;
      if (clip && !pointInClipRect(point.x, point.y, clip)) continue;

      const { box, polygons } = outlineOf(mark, strokes);

      if (
        point.x < box.left + dx - TAP_HIT_PAD ||
        point.x > box.right + dx + TAP_HIT_PAD ||
        point.y < box.top + dy - TAP_HIT_PAD ||
        point.y > box.bottom + dy + TAP_HIT_PAD
      ) {
        continue;
      }

      const localPoint = { x: point.x - dx, y: point.y - dy };
      const localClip = clip
        ? {
            bottom: clip.bottom - dy,
            left: clip.left - dx,
            right: clip.right - dx,
            top: clip.top - dy,
          }
        : undefined;

      if (
        polygons.some((polygon) =>
          touchesPolygon(
            polygon,
            localPoint,
            localPoint,
            TAP_HIT_PAD,
            localClip
          )
        )
      ) {
        return item;
      }
    }

    return null;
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
    hoverOrigin = null;
    hideRing();
  };

  const holdOrEnd = (event: PointerEvent) => {
    if (event.pointerId !== contact?.pointerId) return null;
    if (tool() === contact.tool) return contact;
    end();

    return null;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'pen') {
      if (contact?.pointerType === 'touch') end();
      onPenDown?.();
    }
    if (event.defaultPrevented) return;

    const current = tool();

    if (!current || contact !== null) return;

    const stylusEraser = isStylusEraser(event);
    const stylusBarrel = !stylusEraser && isStylusBarrelButton(event);

    if (
      !stylusEraser &&
      !stylusBarrel &&
      (current.type === 'draw' || !inkDraws(event, false, fingerDraws()))
    ) {
      return;
    }
    if (
      !stylusEraser &&
      !stylusBarrel &&
      dispatchInkPassthrough(event, layer)
    ) {
      return;
    }
    // native-override: keep active erase, lasso, and stylus-eraser drags from starting browser text selection or drags in the editable
    event.preventDefault();
    markActiveInkView(layer.ownerDocument, view);
    try {
      layer.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or ended pointers cannot be captured.
    }

    const point = pointOf(event);
    const { pointerId, pointerType } = event;

    if (!stylusEraser && (current.type === 'lasso' || stylusBarrel)) {
      const dragItems = pickedDragTargetsAt(point);

      if (dragItems) {
        const rootKey = view.key([]);
        const editableNode = rootKey
          ? view.api.dom.resolveDOMNode(rootKey)
          : null;
        const scrollLeft =
          editableNode instanceof HTMLElement ? editableNode.scrollLeft : 0;
        const scrollTop =
          editableNode instanceof HTMLElement ? editableNode.scrollTop : 0;

        contact = {
          ids: new Set(dragItems.map(({ mark }) => mark.id)),
          items: dragItems.map(({ dx, dy, mark, strokes }) => ({
            dx,
            dy,
            mark,
            ...(strokes ? { strokes } : {}),
          })),
          moved: false,
          pointerId,
          pointerType,
          start: point,
          startOrigin: inkLayerOriginOf(layer),
          startScroll: { x: scrollLeft, y: scrollTop },
          tool: current,
        };

        return;
      }

      contact = { loop: [], path: '', pointerId, pointerType, tool: current };
      for (const [name, value] of Object.entries(LOOP)) {
        preview.setAttribute(name, value);
      }
      lasso(contact, point);

      return;
    }

    const buttonMask: 1 | 32 = stylusEraser
      ? (event.buttons & 32) !== 0
        ? 32
        : (event.buttons & 1) !== 0
          ? 1
          : 32
      : 1;
    const radius =
      current.type === 'erase'
        ? current.size / 2
        : DEFAULT_STYLUS_ERASER_RADIUS;

    contact = {
      buttonMask,
      last: point,
      path: [point],
      pendingIds: new Set(),
      pointerId,
      pointerType,
      radius,
      tool: current,
    };
    showRing(point, radius);
    collectEraseHits(contact, point);
  };
  const onPointerMove = (event: PointerEvent) => {
    const active = contact;

    if (!active) {
      const current = tool();

      if (current?.type === 'erase' && eraserRing) {
        showRing(hoverPointOf(event), current.size / 2);
      } else {
        hideRing();
      }

      return;
    }
    if (event.pointerId !== active.pointerId) return;

    const mask =
      'buttonMask' in active
        ? active.buttonMask
        : active.pointerType === 'pen' && (event.buttons & 2) !== 0
          ? 2
          : 1;

    // A chord reports the active button's lift as a move.
    if (!(event.buttons & mask)) {
      onPointerCancel(event);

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
        const firstSnap = current.items[0];
        const firstLive = firstSnap
          ? painted().find((entry) => entry.mark.id === firstSnap.mark.id)
          : undefined;
        const itemShiftX =
          firstSnap && firstLive ? firstSnap.dx - firstLive.dx : 0;
        const itemShiftY =
          firstSnap && firstLive ? firstSnap.dy - firstLive.dy : 0;
        const screenScaleX = moveOrigin?.scaleX ?? 1;
        const screenScaleY = moveOrigin?.scaleY ?? 1;

        if (
          !current.moved &&
          Math.hypot(rawDx * screenScaleX, rawDy * screenScaleY) <
            DRAG_THRESHOLD_PX
        ) {
          continue;
        }
        current.moved = true;
        onDragOffset?.(current.ids, rawDx + itemShiftX, rawDy + itemShiftY);
      } else {
        showRing(point, current.radius);
        collectEraseHits(current, point);
      }
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    const current = holdOrEnd(event);

    if (!current) return;
    if ('ids' in current) {
      const dropOrigin = inkLayerOriginOf(layer);
      const dropPoint = pointOf(event);
      const rootKey = view.key([]);
      const editableNode = rootKey
        ? view.api.dom.resolveDOMNode(rootKey)
        : null;
      const scrolled =
        (editableNode instanceof HTMLElement &&
          (editableNode.scrollLeft !== current.startScroll.x ||
            editableNode.scrollTop !== current.startScroll.y)) ||
        (current.startOrigin !== null &&
          dropOrigin !== null &&
          (Math.abs(current.startOrigin.left - dropOrigin.left) > 0.5 ||
            Math.abs(current.startOrigin.top - dropOrigin.top) > 0.5));
      const deltaX = dropPoint.x - current.start.x;
      const deltaY = dropPoint.y - current.start.y;
      const screenScaleX = dropOrigin?.scaleX ?? 1;
      const screenScaleY = dropOrigin?.scaleY ?? 1;
      const moved =
        current.moved ||
        Math.hypot(deltaX * screenScaleX, deltaY * screenScaleY) >=
          DRAG_THRESHOLD_PX;
      const { items } = current;

      end();
      if (moved) {
        const paintedById = new Map(
          painted().map((entry) => [entry.mark.id, entry])
        );
        const liveItems = items
          .filter(({ mark }) => canErase(mark) && holds(mark))
          .map((snap) => {
            const live = !scrolled ? paintedById.get(snap.mark.id) : undefined;

            return live ?? snap;
          });

        if (
          dropOrigin &&
          liveItems.length === items.length &&
          liveItems.length > 0
        ) {
          const resolver = createDocumentAnchorResolver(view, dropOrigin);
          const anchored: Array<
            Readonly<{
              flashRects: readonly InkBox[];
              id: string;
              input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
            }>
          > = [];

          for (const item of liveItems) {
            if (item.strokes && item.strokes.length > 1) break;

            const sourceSamples =
              item.strokes?.length === 1 ? item.strokes[0] : item.mark.samples;
            const shiftX = item.dx + deltaX;
            const shiftY = item.dy + deltaY;
            const shifted = sourceSamples.map(([x, y, p, t]) =>
              roundSample([x + shiftX, y + shiftY, p, t])
            );
            const result = resolver.anchor({
              at: item.mark.at,
              brush: item.mark.brush,
              samples: shifted,
            });

            if (!result) break;
            anchored.push({
              flashRects: result.flashRects,
              id: item.mark.id,
              input: result.input,
            });
          }

          if (anchored.length === liveItems.length && anchored.length > 0) {
            let reanchored: string[] = [];

            editor.update((tx) => {
              reanchored = tx
                .plugin(BaseInkPlugin)
                .reanchor(anchored.map(({ id, input }) => ({ id, input })));
            });
            if (reanchored.length > 0) {
              const reanchoredSet = new Set(reanchored);
              const flashRects = anchored
                .filter((entry) => reanchoredSet.has(entry.id))
                .flatMap((entry) => entry.flashRects);

              if (flashRects.length > 0) onAnchorFlash?.(flashRects);
            }
          }
        }
      }
      if (event.pointerType === 'mouse') {
        focusInkView(view, layer);
      }

      return;
    }
    if ('loop' in current) {
      const releasePoint = pointOf(event);

      lasso(current, releasePoint);
      end();

      const originPoint = current.loop[0] ?? releasePoint;
      const isTap = current.loop.every(
        (pt) =>
          Math.hypot(pt.x - originPoint.x, pt.y - originPoint.y) <
          DRAG_THRESHOLD_PX
      );

      if (isTap) {
        const hit = tapTargetAt(releasePoint);

        if (hit) {
          const next = event.shiftKey
            ? picked().includes(hit.mark.id)
              ? picked().filter((id) => id !== hit.mark.id)
              : [...picked(), hit.mark.id]
            : [hit.mark.id];

          view.plugin(InkPlugin).api.setPicked(next);
        } else if (!event.shiftKey) {
          view.plugin(InkPlugin).api.setPicked([]);
        }
      } else {
        pick(current.loop);
      }
      if (event.pointerType === 'mouse') {
        focusInkView(view, layer);
      }

      return;
    }

    const releasePoint = pointOf(event);

    collectEraseHits(current, releasePoint);

    const { read } = view.plugin(InkPlugin);
    const isPartial =
      current.tool.type === 'erase' && current.tool.mode === 'partial';
    const erasePath = current.path;
    const eraseRadius = current.radius;
    const toRemove = [...current.pendingIds].filter((id) => {
      const mark = read.mark(id);

      return mark !== undefined && canErase(mark);
    });
    const paintedSnapshot = isPartial ? painted() : [];
    const dropOrigin = isPartial ? inkLayerOriginOf(layer) : null;

    end();
    if (event.pointerType === 'mouse' && tool()?.type === 'erase') {
      const activeTool = tool();

      if (activeTool?.type === 'erase') {
        showRing(releasePoint, activeTool.size / 2);
      }
    }
    if (toRemove.length > 0) {
      if (isPartial && dropOrigin) {
        const hitSet = new Set(toRemove);
        const items = paintedSnapshot.filter((entry) =>
          hitSet.has(entry.mark.id)
        );

        applyPartialErase({
          editor,
          eraserPath: erasePath,
          eraserRadius: eraseRadius,
          items,
          origin: dropOrigin,
          view,
        });
      } else {
        editor.update((tx) => {
          tx.plugin(BaseInkPlugin).remove(toRemove);
        });
      }
    }
    if (event.pointerType === 'mouse') {
      focusInkView(view, layer);
    }
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === contact?.pointerId) end();
  };
  const onPointerLeave = () => {
    hoverOrigin = null;
    if (!contact) hideRing();
  };
  const onBlur = () => {
    if (contact) end();
    else {
      hoverOrigin = null;
      hideRing();
    }
  };
  const listeners = [
    ['pointerdown', onPointerDown],
    ['pointermove', onPointerMove],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerCancel],
    ['lostpointercapture', onPointerCancel],
    ['pointerleave', onPointerLeave],
  ] as const;

  for (const [type, listener] of listeners) {
    layer.addEventListener(type, listener);
  }
  win?.addEventListener('blur', onBlur);

  return {
    cancel: end,
    cancelTouch: () => {
      if (contact?.pointerType === 'touch') end();
    },
    detach: () => {
      end();
      for (const [type, listener] of listeners) {
        layer.removeEventListener(type, listener);
      }
      win?.removeEventListener('blur', onBlur);
    },
    layoutChanged: () => {
      hoverOrigin = null;
    },
  };
};
