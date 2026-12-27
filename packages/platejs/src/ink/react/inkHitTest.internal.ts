import type { InkMark, InkSample } from '..';
import {
  boundsOfPolylines,
  clipSegmentToRect,
  placedSegment,
  pointInClipRect,
  type InkClipRect,
  type InkPointXY as Point,
  type Point2D,
} from '../lib/inkGeometry.internal';
import { inkPickWork } from '../lib/inkWork.internal';
import { segmentGap, windsAround } from '../penStroke.internal';
import type { InkPlacedItem } from './inkInput.internal';
import { inkStrokeOutlinesPoints } from './inkPaint.internal';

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
  inkPickWork.segmentTests += 1;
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
      const seg = placedSegment(stroke[i - 1], stroke[i], dx, dy, clip);
      if (!seg) continue;
      const len = Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y);

      if (len === 0) continue;
      totalLen += len;
      inkPickWork.sampleTests += 1;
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
  return majorityInside(loop, strokes, dx, dy, clip);
};

const majorityInside = (
  loop: readonly Point[],
  strokes: ReadonlyArray<readonly InkSample[]>,
  dx: number,
  dy: number,
  clip?: InkClipRect
) => {
  let count = 0;
  let inside = 0;
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      if (clip && !pointInClipRect(x + dx, y + dy, clip)) continue;
      inkPickWork.sampleTests += 1;
      count += 1;
      if (windsAround(loop, { x: x + dx, y: y + dy })) inside += 1;
    }
  }
  return inside > count / 2;
};

export const visibleBrush = ({ brush }: InkMark) =>
  brush.size > 0 && brush.opacity > 0;

type Outline = { bounds: InkClipRect; polygons: Point[][] };

const overlaps = (a: InkClipRect, b: InkClipRect, dx = 0, dy = 0) =>
  a.left + dx <= b.right &&
  a.right + dx >= b.left &&
  a.top + dy <= b.bottom &&
  a.bottom + dy >= b.top;

export const createInkHitTest = () => {
  const outlines = new WeakMap<object, Outline>();
  const outlineOf = ({ mark, strokes }: InkPlacedItem) => {
    const key = strokes ?? mark;
    let outline = outlines.get(key);
    if (!outline) {
      const raw = inkStrokeOutlinesPoints(
        mark.brush,
        strokes ?? [mark.samples]
      );
      const b = boundsOfPolylines(raw);
      outline = {
        bounds: {
          bottom: b?.maxY ?? -Infinity,
          left: b?.minX ?? Infinity,
          right: b?.maxX ?? -Infinity,
          top: b?.minY ?? Infinity,
        },
        polygons: raw.map((poly) => poly.map(([x, y]) => ({ x, y }))),
      };
      outlines.set(key, outline);
    }
    return outline;
  };
  const touches = (
    item: InkPlacedItem,
    from: Point,
    to: Point,
    radius: number
  ) => {
    const { clip, dx, dy } = item;
    const { bounds, polygons } = outlineOf(item);
    const a = { x: from.x - dx, y: from.y - dy };
    const b = from === to ? a : { x: to.x - dx, y: to.y - dy };
    if (
      Math.min(a.x, b.x) > bounds.right + radius ||
      Math.max(a.x, b.x) < bounds.left - radius ||
      Math.min(a.y, b.y) > bounds.bottom + radius ||
      Math.max(a.y, b.y) < bounds.top - radius
    ) {
      return false;
    }
    const local = shiftClip(clip, dx, dy);
    return polygons.some(
      (pts) => pts.length >= 3 && touchesPolygon(pts, a, b, radius, local)
    );
  };
  return {
    erases(item: InkPlacedItem, from: Point, to: Point, radius: number) {
      const clip = shiftClip(item.clip, 0, 0, radius);
      if (!clip) return touches(item, from, to, radius);
      const seg = clipSegmentToRect(from, to, clip);
      return !!seg && touches(item, seg[0], seg[1], radius);
    },
    lasso(loop: readonly Point[]) {
      const b = boundsOfPolylines([loop.map(({ x, y }): Point2D => [x, y])]);
      if (!b) return undefined;
      const rect = { bottom: b.maxY, left: b.minX, right: b.maxX, top: b.minY };
      return (item: InkPlacedItem) => {
        inkPickWork.boxChecks += 1;
        const { mark, strokes, clip, dx, dy } = item;
        if (
          !visibleBrush(mark) ||
          (clip && !overlaps(clip, rect)) ||
          !overlaps(outlineOf(item).bounds, rect, dx, dy)
        ) {
          return false;
        }
        return strokes || clip
          ? strokesMostlyInside(loop, strokes ?? [mark.samples], dx, dy, clip)
          : majorityInside(loop, [mark.samples], dx, dy);
      };
    },
    near(item: InkPlacedItem, point: Point, pad: number) {
      if (item.clip && !pointInClipRect(point.x, point.y, item.clip)) {
        return false;
      }
      const { bounds } = outlineOf(item);
      return (
        point.x >= bounds.left + item.dx - pad &&
        point.x <= bounds.right + item.dx + pad &&
        point.y >= bounds.top + item.dy - pad &&
        point.y <= bounds.bottom + item.dy + pad
      );
    },
    taps(item: InkPlacedItem, point: Point) {
      return (
        (!item.clip || pointInClipRect(point.x, point.y, item.clip)) &&
        touches(item, point, point, 8)
      );
    },
  };
};
