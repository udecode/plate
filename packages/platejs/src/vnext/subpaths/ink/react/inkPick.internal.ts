import {
  BaseInkPlugin,
  type InkBox,
  type InkMark,
  type InkRulerState,
  type InkSample,
  type InkTool,
} from '../../../features/ink';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import {
  boundsOfPolylines,
  densifySamples,
  type Point2D,
  pointToSegment,
} from '../../../features/ink/lib/inkGeometry.internal';
import {
  segmentGap,
  windsAround,
} from '../../../features/ink/penStroke.internal';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import { createInkCaptureController } from './inkCapture.internal';
import {
  dispatchInkPassthrough,
  editableOf,
  focusInkView,
  inkDraws,
  type InkPlacedItem,
  inkSamplesOf,
  isStylusBarrelButton,
  isStylusEraser,
  isStylusTouch,
  listen,
  markActiveInkView,
  reanchorPlacedMarks,
  sourceStrokesOf,
  trySetPointerCapture,
} from './inkInput.internal';
import {
  type InkLayerOrigin,
  inkLayerOriginOf,
  inkPointIn,
} from './inkMeasure.internal';
import { inkStrokeOutlinesPoints } from './inkPaint.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './inkPlugin.internal';
import type { InkPresenceHandle } from './inkPresence.internal';
import {
  clipSegmentToRect,
  type InkClipRect,
  pageGutterBandsOf,
  pointInClipRect,
} from './inkScrollClip.internal';
import type { InkLayoutChange } from './inkWatch.internal';
import {
  readShownPreview,
  type Editor,
  HistoryPlugin,
} from './vnextCompat.internal';

type Point = Readonly<{ x: number; y: number }>;
type Outline = Readonly<{
  bottom: number;
  left: number;
  polygons: ReadonlyArray<readonly Point[]>;
  right: number;
  top: number;
}>;
type Dragging = {
  readonly ids: ReadonlySet<string>;
  readonly items: readonly InkPlacedItem[];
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
  readonly stylusEraser: boolean;
  readonly tool: InkTool;
};
type Lassoing = {
  readonly loop: Point[];
  path: string;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly tool: InkTool;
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
const metrics = { boxChecks: 0, sampleTests: 0, segmentTests: 0 };

export const getInkPickMetrics = () => Object.freeze({ ...metrics });

const shiftClip = (
  clip: InkClipRect | undefined,
  dx: number,
  dy: number,
  pad = 0
): InkClipRect | undefined =>
  clip && {
    bottom: clip.bottom - dy + pad,
    left: clip.left - dx - pad,
    right: clip.right - dx + pad,
    top: clip.top - dy - pad,
  };

const touchesPolygon = (
  points: readonly Point[],
  a: Point,
  b: Point,
  radius: number,
  localClip?: InkClipRect
) => {
  metrics.segmentTests += 1;
  if (!localClip) {
    return (
      windsAround(points, a) ||
      points.some(
        (c, i) => segmentGap(a, b, c, points[(i + 1) % points.length]) <= radius
      )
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
  for (const p of [a, b]) {
    const cx = Math.min(localClip.right, Math.max(localClip.left, p.x));
    const cy = Math.min(localClip.bottom, Math.max(localClip.top, p.y));

    if (
      Math.hypot(p.x - cx, p.y - cy) <= radius &&
      windsAround(points, { x: cx, y: cy })
    ) {
      return true;
    }
  }
  for (let i = 0; i < points.length; i += 1) {
    const edge = clipSegmentToRect(
      points[i],
      points[(i + 1) % points.length],
      localClip
    );

    if (edge && segmentGap(a, b, edge[0], edge[1]) <= radius) return true;
  }

  return false;
};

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
      const p0 = { x: stroke[i - 1][0] + dx, y: stroke[i - 1][1] + dy };
      const p1 = { x: stroke[i][0] + dx, y: stroke[i][1] + dy };
      const seg = clip ? clipSegmentToRect(p0, p1, clip) : ([p0, p1] as const);

      if (!seg) continue;
      const len = Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y);

      if (len === 0) continue;
      totalLen += len;
      metrics.sampleTests += 1;
      if (
        windsAround(loop, {
          x: (seg[0].x + seg[1].x) / 2,
          y: (seg[0].y + seg[1].y) / 2,
        })
      ) {
        insideLen += len;
      }
    }
  }
  if (totalLen > 0) return insideLen > totalLen / 2;
  const pts = strokes
    .flat()
    .filter(([x, y]) => !clip || pointInClipRect(x + dx, y + dy, clip));

  return (
    pts.length > 0 &&
    pts.filter(([x, y]) => {
      metrics.sampleTests += 1;

      return windsAround(loop, { x: x + dx, y: y + dy });
    }).length >
      pts.length / 2
  );
};

const applyPartialErase = (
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
    const ink = tx.plugin(BaseInkPlugin);

    if (toRemove.length > 0) ink.remove(toRemove);
    if (toReanchor.length > 0) ink.reanchor(toReanchor);
    for (const input of toAdd) ink.add(input);
  });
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
  picked = () => view.plugin(InkPlugin).viewStore.get('picked'),
  preview,
  tool,
  view,
}: InkPickOptions) => {
  const outlines = new WeakMap<object, Outline>();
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

  const outlineOf = (
    mark: InkMark,
    strokes: ReadonlyArray<readonly InkSample[]> | undefined
  ) => {
    const key: object = strokes ?? mark;
    let outline = outlines.get(key);

    if (!outline) {
      const raw = inkStrokeOutlinesPoints(
        mark.brush,
        strokes ?? [mark.samples]
      );
      const b = boundsOfPolylines(raw);

      outline = {
        bottom: b?.maxY ?? -Infinity,
        left: b?.minX ?? Infinity,
        polygons: raw.map((poly) => poly.map(([x, y]): Point => ({ x, y }))),
        right: b?.maxX ?? -Infinity,
        top: b?.minY ?? Infinity,
      };
      outlines.set(key, outline);
    }

    return outline;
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

  const tapTargetAt = (point: Point): InkPlacedItem | null => {
    const items = painted();

    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      const { clip, dx, dy, mark, strokes } = item;

      if (
        !(mark.brush.size > 0 && mark.brush.opacity > 0) ||
        !holds(mark) ||
        (clip && !pointInClipRect(point.x, point.y, clip))
      ) {
        continue;
      }
      const box = outlineOf(mark, strokes);

      if (
        point.x < box.left + dx - 8 ||
        point.x > box.right + dx + 8 ||
        point.y < box.top + dy - 8 ||
        point.y > box.bottom + dy + 8
      ) {
        continue;
      }
      const local = { x: point.x - dx, y: point.y - dy };
      const localClip = shiftClip(clip, dx, dy);

      if (
        box.polygons.some(
          (pts) =>
            pts.length >= 3 && touchesPolygon(pts, local, local, 8, localClip)
        )
      ) {
        return item;
      }
    }

    return null;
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
      const inflated = shiftClip(clip, 0, 0, radius);
      const seg = inflated ? clipSegmentToRect(from, to, inflated) : [from, to];

      if (!seg) continue;
      const outline = outlineOf(mark, strokes);
      const a = { x: seg[0].x - dx, y: seg[0].y - dy };
      const b = { x: seg[1].x - dx, y: seg[1].y - dy };
      const localClip = shiftClip(clip, dx, dy);

      if (
        Math.min(a.x, b.x) <= outline.right + radius &&
        Math.max(a.x, b.x) >= outline.left - radius &&
        Math.min(a.y, b.y) <= outline.bottom + radius &&
        Math.max(a.y, b.y) >= outline.top - radius &&
        outline.polygons.some(
          (pts) =>
            pts.length >= 3 && touchesPolygon(pts, a, b, radius, localClip)
        )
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
    const loopBounds = boundsOfPolylines([
      loop.map(({ x, y }): Point2D => [x, y]),
    ]);

    if (!loopBounds) return;
    const { maxX: right, maxY: bottom, minX: left, minY: top } = loopBounds;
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
      const box = outlineOf(mark, strokes);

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

      return (
        mark.samples.filter(([x, y]) => {
          metrics.sampleTests += 1;

          return windsAround(loop, { x: x + dx, y: y + dy });
        }).length >
          mark.samples.length / 2 && holds(mark)
      );
    });

    view.plugin(InkPlugin).api.setPicked(picks.map(({ mark }) => mark.id));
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
        const hitsDrag = dragItems.some(({ clip, dx, dy, mark, strokes }) => {
          if (clip && !pointInClipRect(point.x, point.y, clip)) return false;
          const box = outlineOf(mark, strokes);

          return (
            point.x >= box.left + dx - 10 &&
            point.x <= box.right + dx + 10 &&
            point.y >= box.top + dy - 10 &&
            point.y <= box.bottom + dy + 10
          );
        });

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

            view
              .plugin(InkPlugin)
              .api.setPicked(
                event.shiftKey
                  ? cur.includes(id)
                    ? cur.filter((x) => x !== id)
                    : [...cur, id]
                  : [id]
              );
          } else if (!event.shiftKey) {
            view.plugin(InkPlugin).api.setPicked([]);
          }
        } else {
          pick(current.loop);
        }
        if (targetedInkLayer(event, layer)) focusInkView(view, layer);

        return;
      }

      collectEraseHits(current, release);
      const { read } = view.plugin(InkPlugin);
      const isPartial =
        current.tool.type === 'erase' && current.tool.mode === 'partial';
      const { path: erasePath, radius: eraseRadius } = current;
      const toRemove = [...current.pendingIds].filter((id) => {
        const mark = read.mark(id);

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
            tx.plugin(BaseInkPlugin).remove(toRemove);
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
  const tools = view.plugin(InkPlugin).viewStore;
  const readOnly = () =>
    view.read.view.isReadOnly() || readShownPreview(view) !== undefined;
  const tool =
    customTool ??
    (() => (readOnly() || tools.get('hidden') ? null : tools.get('tool')));
  const fingerDraws = () => tools.get('fingerDraws');
  let cachedShownList: ReadonlyArray<{ id: string }> | undefined;
  let cachedShownSet = new Set<object>();
  const isShownMark = (mark: { id: string }) => {
    const list = view.plugin(InkPlugin).read.shownMarks();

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
        if (
          !isShownMark(mark) ||
          !view.plugin(InkPlugin).read.canRemoveMark(mark.id)
        ) {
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
          ? view.plugin(InkPlugin).read.mark(mark.id) === mark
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
        const history = editor.plugin(HistoryPlugin);

        if (!history.installed) return;
        if (tap.maxFingers === 2) {
          history.api.undo();
          onGesture?.('undo');
        } else {
          history.api.redo();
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
            if (view.plugin(InkPlugin).api.toggleLastTool()) {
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
