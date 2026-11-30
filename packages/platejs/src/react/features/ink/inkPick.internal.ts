import {
  BaseInkPlugin,
  type InkMark,
  type InkSample,
  type InkTool,
} from '../../../features/ink/lib';
import { segmentGap, windsAround } from '../../../internal/penStroke.internal';
import { type Editor, HistoryPlugin } from '../../core';
import { inkDraws, inkSamplesOf, isStylusEraser } from './inkInput.internal';
import { inkOutlinePoints, inkStrokeOutlinesPoints } from './inkPaint.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';

type Point = Readonly<{ x: number; y: number }>;

const DEFAULT_STYLUS_ERASER_RADIUS = 8;

type Erasing = {
  readonly buttonMask: 1 | 32;
  last: Point;
  readonly pointerId: number;
  readonly radius: number;
  step: unknown;
  readonly tool: InkTool;
};

type Lassoing = {
  readonly loop: Point[];
  path: string;
  readonly pointerId: number;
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

const touchesPolygon = (
  points: readonly Point[],
  a: Point,
  b: Point,
  radius: number
) => {
  metrics.segmentTests += 1;
  if (windsAround(points, a)) return true;

  return points.some(
    (corner, at) =>
      segmentGap(a, b, corner, points[(at + 1) % points.length]) <= radius
  );
};

const touches = ({ polygons }: Outline, a: Point, b: Point, radius: number) =>
  polygons.some((points) => touchesPolygon(points, a, b, radius));

const strokesMostlyInside = (
  loop: readonly Point[],
  strokes: ReadonlyArray<readonly InkSample[]>,
  dx: number,
  dy: number
) => {
  let totalLen = 0;
  let insideLen = 0;

  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i += 1) {
      const a = stroke[i - 1];
      const b = stroke[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);

      totalLen += len;
      metrics.sampleTests += 1;
      if (
        windsAround(loop, {
          x: (a[0] + b[0]) / 2 + dx,
          y: (a[1] + b[1]) / 2 + dy,
        })
      ) {
        insideLen += len;
      }
    }
  }

  if (totalLen > 0) return insideLen > totalLen / 2;

  const points = strokes.flat();
  const inside = points.filter(([x, y]) => {
    metrics.sampleTests += 1;

    return windsAround(loop, { x: x + dx, y: y + dy });
  });

  return inside.length > points.length / 2;
};

export const attachInkPick = ({
  canErase,
  editor,
  holds,
  layer,
  painted,
  preview,
  tool,
  view,
}: Readonly<{
  canErase: (mark: InkMark) => boolean;
  editor: Editor;
  holds: (mark: InkMark) => boolean;
  layer: HTMLElement;
  painted: () => InkPlaced['ink'];
  preview: SVGPathElement;
  tool: () => InkTool | null;
  view: Editor;
}>) => {
  const outlines = new WeakMap<object, Outline>();
  let commits = 0;
  let contact: Erasing | Lassoing | null = null;
  const unsubscribe = editor.subscribeCommit(() => {
    commits += 1;
  });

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
    const { left, top } = layer.getBoundingClientRect();

    return { x: clientX - left, y: clientY - top };
  };

  const erase = (erasing: Erasing, to: Point) => {
    const { last: from, radius } = erasing;
    const hit = painted()
      .filter(({ digitized, dx, dy, mark, strokes }) => {
        metrics.boxChecks += 1;
        if (
          digitized ||
          !(mark.brush.size > 0 && mark.brush.opacity > 0) ||
          !canErase(mark)
        ) {
          return false;
        }

        const outline = outlineOf(mark, strokes);
        const { box } = outline;
        const a = { x: from.x - dx, y: from.y - dy };
        const b = { x: to.x - dx, y: to.y - dy };

        return (
          Math.min(a.x, b.x) <= box.right + radius &&
          Math.max(a.x, b.x) >= box.left - radius &&
          Math.min(a.y, b.y) <= box.bottom + radius &&
          Math.max(a.y, b.y) >= box.top - radius &&
          touches(outline, a, b, radius)
        );
      })
      .map(({ mark }) => mark.id);

    erasing.last = to;
    if (hit.length === 0) return;

    const undos = editor.plugin(HistoryPlugin).installed
      ? editor.read.history().undos
      : undefined;
    const merges = erasing.step !== undefined && undos?.at(-1) === erasing.step;
    const before = commits;

    editor.update((tx) => {
      if (merges) tx.history.merge();
      tx.plugin(BaseInkPlugin).remove(hit);
    });
    if (!undos) return;

    // A step keeps its object until an update joins or maps it, so the top
    // undo is the contact's own step only while no later update has joined,
    // mapped or covered it. The new top is this update's own only when no
    // other update committed with it, such as one a commit listener ran.
    erasing.step =
      commits - before === 1 ? editor.read.history().undos.at(-1) : undefined;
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
    const picks = painted().filter(({ dx, dy, mark, strokes }) => {
      metrics.boxChecks += 1;
      if (!(mark.brush.size > 0 && mark.brush.opacity > 0)) return false;

      const { box } = outlineOf(mark, strokes);

      if (
        box.left + dx > right ||
        box.right + dx < left ||
        box.top + dy > bottom ||
        box.bottom + dy < top
      ) {
        return false;
      }

      if (strokes) {
        return strokesMostlyInside(loop, strokes, dx, dy) && holds(mark);
      }

      const inside = mark.samples.filter(([x, y]) => {
        metrics.sampleTests += 1;

        return windsAround(loop, { x: x + dx, y: y + dy });
      });

      return inside.length > mark.samples.length / 2 && holds(mark);
    });

    view.plugin(InkPlugin).api.setPicked(picks.map(({ mark }) => mark.id));
  };

  const end = () => {
    if (contact && 'loop' in contact) {
      preview.setAttribute('d', '');
      for (const name of ['stroke', 'stroke-dasharray', 'stroke-width']) {
        preview.removeAttribute(name);
      }
    }
    contact = null;
  };

  const holdOrEnd = (event: PointerEvent) => {
    if (event.pointerId !== contact?.pointerId) return null;
    if (tool() === contact.tool) return contact;
    end();

    return null;
  };

  const onPointerDown = (event: PointerEvent) => {
    const current = tool();

    if (!current || contact !== null) return;

    const stylusEraser = isStylusEraser(event);

    if (!stylusEraser && (current.type === 'draw' || !inkDraws(event, false))) {
      return;
    }
    event.preventDefault();
    try {
      layer.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or ended pointers cannot be captured.
    }

    const point = pointOf(event);
    const { pointerId } = event;

    if (!stylusEraser && current.type === 'lasso') {
      contact = { loop: [], path: '', pointerId, tool: current };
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

    contact = {
      buttonMask,
      last: point,
      pointerId,
      radius:
        current.type === 'erase'
          ? current.size / 2
          : DEFAULT_STYLUS_ERASER_RADIUS,
      step: undefined,
      tool: current,
    };
    erase(contact, point);
  };
  const onPointerMove = (event: PointerEvent) => {
    const active = contact;

    if (!active || event.pointerId !== active.pointerId) return;

    const mask = 'buttonMask' in active ? active.buttonMask : 1;

    // A chord reports the active button's lift as a move.
    if (!(event.buttons & mask)) {
      onPointerCancel(event);

      return;
    }
    for (const sample of inkSamplesOf(event)) {
      const current = holdOrEnd(event);

      if (!current) return;
      if ('loop' in current) lasso(current, pointOf(sample));
      else erase(current, pointOf(sample));
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    const current = holdOrEnd(event);

    if (!current) return;
    if ('loop' in current) {
      lasso(current, pointOf(event));
      end();
      pick(current.loop);
      const editable = view.api.dom.editable();

      if (editable && !editable.contains(layer.ownerDocument.activeElement)) {
        editable.focus({ preventScroll: true });
      }

      return;
    }
    contact = null;
    erase(current, pointOf(event));
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === contact?.pointerId) end();
  };
  const listeners = [
    ['pointerdown', onPointerDown],
    ['pointermove', onPointerMove],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerCancel],
    ['lostpointercapture', onPointerCancel],
  ] as const;

  for (const [type, listener] of listeners) {
    layer.addEventListener(type, listener);
  }

  return {
    cancel: end,
    detach: () => {
      end();
      unsubscribe();
      for (const [type, listener] of listeners) {
        layer.removeEventListener(type, listener);
      }
    },
  };
};
