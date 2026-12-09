import {
  type AABB,
  type OutlineShape,
  type Vec2,
  aabbIntersects,
  nearestPointOnOutline,
  polygonBounds,
} from './geometry';

/** Coordinate axis along which alignment or gap snapping operates. */
export type SnapAxis = 'x' | 'y';

/** Visual alignment line or equal-spacing gap segment returned for snapped feedback. */
export type SnapGuide = Readonly<{
  axis: SnapAxis;
  from: Vec2;
  kind: 'gap' | 'line';
  to: Vec2;
}>;

/** Edge or corner handle dragged during a bounds resize operation. */
export type SnapResizeHandle =
  | 'bottom'
  | 'bottomLeft'
  | 'bottomRight'
  | 'left'
  | 'right'
  | 'top'
  | 'topLeft'
  | 'topRight';

/** Source of neighbor bounding boxes for snapping, supplied either as a flat list or a band query callback. */
export type SnapCandidateSource =
  | Readonly<{
      candidates: readonly AABB[];
      queryCandidates?: undefined;
    }>
  | Readonly<{
      candidates?: undefined;
      queryCandidates: (band: AABB) => readonly AABB[];
    }>;

/** Parameters for snapping a translated bounding box against neighbor edges, centers, and equal gaps. */
export type SnapBoundsMoveInput = SnapCandidateSource &
  Readonly<{
    delta: Vec2;
    enableGaps?: boolean;
    held: AABB;
    thresholdPx?: number;
    viewport?: AABB;
    zoom: number;
  }>;

/** Snapped translation delta, applied nudge offset, and visual snap guides from `snapBoundsMove`. */
export type SnapBoundsMoveResult = Readonly<{
  delta: Vec2;
  guides: readonly SnapGuide[];
  nudge: Vec2;
}>;

/** Parameters for snapping one or both moving edges during a handle resize, with optional aspect-ratio or center modifiers. */
export type SnapBoundsResizeInput = SnapCandidateSource &
  Readonly<{
    axes?: readonly SnapAxis[];
    center?: boolean;
    handle?: SnapResizeHandle;
    initial: AABB;
    keepRatio?: boolean;
    measureDrawnBounds?: (bounds: AABB) => AABB;
    minSize?: number;
    offset?: Vec2;
    project?: (
      offset: Vec2,
      modifiers: Readonly<{ center: boolean; keepRatio: boolean }>
    ) => AABB;
    proposed?: AABB;
    thresholdPx?: number;
    viewport?: AABB;
    zoom: number;
  }>;

/** Snapped bounding box, applied edge nudge, and visual snap guides from `snapBoundsResize`. */
export type SnapBoundsResizeResult = Readonly<{
  bounds: AABB;
  guides: readonly SnapGuide[];
  nudge: Vec2;
}>;

/** Candidate shape outline and optional priority anchor handles for point snapping. */
export type SnapOutlineTarget = Readonly<{
  handles?: readonly Vec2[];
  id: string;
  shape: OutlineShape;
}>;

/** Parameters for snapping a free point onto the nearest handle or outline of target shapes. */
export type SnapPointToOutlinesInput = Readonly<{
  point: Vec2;
  targets: readonly SnapOutlineTarget[];
  thresholdPx?: number;
  zoom: number;
}>;

/** Snapped point, normalized target anchor, matched target ID, nudge offset, and alignment guides from `snapPointToOutlines`. */
export type SnapPointToOutlinesResult = Readonly<{
  anchor: Vec2 | null;
  guides: readonly SnapGuide[];
  nudge: Vec2;
  point: Vec2;
  targetId: string | null;
}>;

const DEFAULT_THRESHOLD_PX = 8;
const AXES: readonly SnapAxis[] = ['x', 'y'];
const ALIGNED = 1e-6;

type Match = Readonly<{ at: number; gap: number; value: number }>;
type Targets = Readonly<Record<SnapAxis, readonly AABB[]>>;

const acrossOf = (axis: SnapAxis): SnapAxis => (axis === 'x' ? 'y' : 'x');

const startOf = (box: AABB, axis: SnapAxis): number =>
  axis === 'x' ? box.minX : box.minY;

const endOf = (box: AABB, axis: SnapAxis): number =>
  axis === 'x' ? box.maxX : box.maxY;

const lengthOf = (box: AABB, axis: SnapAxis): number =>
  endOf(box, axis) - startOf(box, axis);

const overlap = (a: AABB, b: AABB, axis: SnapAxis): boolean =>
  startOf(a, axis) < endOf(b, axis) && startOf(b, axis) < endOf(a, axis);

const spaceBetween = (a: AABB, b: AABB, axis: SnapAxis): number =>
  startOf(b, axis) - endOf(a, axis);

const valuesOf = (
  box: AABB,
  axis: SnapAxis
): readonly [number, number, number] => {
  const start = startOf(box, axis);
  const length = lengthOf(box, axis);

  return [start, start + length / 2, start + length];
};

const computeReach = (zoom: number, thresholdPx?: number): number => {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    throw new RangeError('Snap zoom must be a finite positive number');
  }

  const threshold = thresholdPx ?? DEFAULT_THRESHOLD_PX;

  if (!Number.isFinite(threshold) || threshold < 0) {
    throw new RangeError(
      'Snap thresholdPx must be a finite non-negative number'
    );
  }

  return threshold / zoom;
};

const bandOf = (
  moved: AABB,
  axis: SnapAxis,
  reach: number,
  viewport?: AABB
): AABB | null => {
  const rawStart = startOf(moved, axis) - reach;
  const rawEnd = endOf(moved, axis) + reach;

  if (!viewport) {
    return axis === 'x'
      ? {
          maxX: rawEnd,
          maxY: Number.POSITIVE_INFINITY,
          minX: rawStart,
          minY: Number.NEGATIVE_INFINITY,
        }
      : {
          maxX: Number.POSITIVE_INFINITY,
          maxY: rawEnd,
          minX: Number.NEGATIVE_INFINITY,
          minY: rawStart,
        };
  }

  const start = Math.max(rawStart, startOf(viewport, axis));
  const end = Math.min(rawEnd, endOf(viewport, axis));

  if (end < start) return null;

  return axis === 'x'
    ? { maxX: end, maxY: viewport.maxY, minX: start, minY: viewport.minY }
    : { maxX: viewport.maxX, maxY: end, minX: viewport.minX, minY: start };
};

const resolveCandidates = (
  source: SnapCandidateSource,
  band: AABB
): readonly AABB[] => {
  if (source.queryCandidates) {
    return source.queryCandidates(band);
  }

  return source.candidates.filter((box) => aabbIntersects(box, band));
};

const targetsAround = (
  box: AABB,
  reach: number,
  source: SnapCandidateSource,
  viewport: AABB | undefined,
  axes: readonly SnapAxis[] = AXES
): Targets => {
  const targets: Record<SnapAxis, readonly AABB[]> = { x: [], y: [] };

  for (const axis of axes) {
    const band = bandOf(box, axis, reach, viewport);

    if (band) targets[axis] = resolveCandidates(source, band);
  }

  return targets;
};

const closer = (
  gap: number,
  than: Readonly<{ gap: number }> | undefined
): boolean =>
  !than ||
  Math.abs(gap) < Math.abs(than.gap) ||
  (Math.abs(gap) === Math.abs(than.gap) && gap > than.gap);

const nearest = (
  targets: readonly AABB[],
  axis: SnapAxis,
  from: readonly number[],
  reach: number
): Match | undefined => {
  let best: Match | undefined;

  for (const target of targets) {
    for (const value of valuesOf(target, axis)) {
      for (let at = 0; at < from.length; at += 1) {
        const gap = value - from[at];

        if (Math.abs(gap) <= reach && closer(gap, best)) {
          best = { at, gap, value };
        }
      }
    }
  }

  return best;
};

const guidesAt = (
  landed: AABB,
  targets: Targets,
  valuesFor: (axis: SnapAxis) => readonly number[],
  axes: readonly SnapAxis[] = AXES
): SnapGuide[] => {
  const guides: SnapGuide[] = [];

  for (const axis of axes) {
    const across = acrossOf(axis);

    for (const at of valuesFor(axis)) {
      const joined = targets[axis].filter((target) =>
        valuesOf(target, axis).some((value) => Math.abs(value - at) <= ALIGNED)
      );

      if (joined.length === 0) continue;

      let from = startOf(landed, across);
      let to = endOf(landed, across);

      for (const box of joined) {
        const lo = startOf(box, across);
        const hi = endOf(box, across);

        if (lo < from) from = lo;
        if (hi > to) to = hi;
      }

      guides.push(
        axis === 'x'
          ? {
              axis,
              from: { x: at, y: from },
              kind: 'line',
              to: { x: at, y: to },
            }
          : {
              axis,
              from: { x: from, y: at },
              kind: 'line',
              to: { x: to, y: at },
            }
      );
    }
  }

  return guides;
};

const besideOf = (
  of: AABB,
  row: readonly AABB[],
  axis: SnapAxis,
  after: boolean
): AABB | undefined => {
  const across = acrossOf(axis);
  let found: AABB | undefined;

  for (const box of row) {
    if (!overlap(box, of, across)) continue;

    if (after) {
      if (
        startOf(box, axis) > endOf(of, axis) &&
        (!found || startOf(box, axis) < startOf(found, axis))
      ) {
        found = box;
      }
    } else if (
      endOf(box, axis) < startOf(of, axis) &&
      (!found || endOf(box, axis) > endOf(found, axis))
    ) {
      found = box;
    }
  }

  return found;
};

const neighborsOf = (box: AABB, targets: readonly AABB[], axis: SnapAxis) => {
  const across = acrossOf(axis);
  const beforeRow: AABB[] = [];
  const afterRow: AABB[] = [];

  for (const target of targets) {
    if (!overlap(target, box, across)) continue;
    if (endOf(target, axis) < startOf(box, axis)) beforeRow.push(target);
    else if (startOf(target, axis) > endOf(box, axis)) afterRow.push(target);
  }

  const before = besideOf(box, beforeRow, axis, false);
  const after = besideOf(box, afterRow, axis, true);

  return {
    after,
    afterNext: after && besideOf(after, afterRow, axis, true),
    before,
    beforeNext: before && besideOf(before, beforeRow, axis, false),
  };
};

const evenStarts = (
  moved: AABB,
  targets: readonly AABB[],
  axis: SnapAxis
): number[] => {
  const { after, afterNext, before, beforeNext } = neighborsOf(
    moved,
    targets,
    axis
  );
  const length = lengthOf(moved, axis);
  const starts: number[] = [];

  if (before && after) {
    starts.push(
      endOf(before, axis) + (spaceBetween(before, after, axis) - length) / 2
    );
  }
  if (before && beforeNext) {
    starts.push(endOf(before, axis) + spaceBetween(beforeNext, before, axis));
  }
  if (after && afterNext) {
    starts.push(
      startOf(after, axis) - spaceBetween(after, afterNext, axis) - length
    );
  }

  return starts;
};

const evenGuidesAt = (
  landed: AABB,
  targets: readonly AABB[],
  axis: SnapAxis
): SnapGuide[] => {
  const across = acrossOf(axis);
  const { after, afterNext, before, beforeNext } = neighborsOf(
    landed,
    targets,
    axis
  );
  const even = (a: AABB, b: AABB, c: AABB) =>
    Math.abs(spaceBetween(a, b, axis) - spaceBetween(b, c, axis)) <= ALIGNED;
  const pairs: Array<readonly [AABB, AABB]> = [];
  const add = (a: AABB, b: AABB) => {
    if (!pairs.some(([p, q]) => p === a && q === b)) pairs.push([a, b]);
  };

  if (before && after && even(before, landed, after)) {
    add(before, landed);
    add(landed, after);
  }
  if (beforeNext && before && even(beforeNext, before, landed)) {
    add(beforeNext, before);
    add(before, landed);
  }
  if (after && afterNext && even(landed, after, afterNext)) {
    add(landed, after);
    add(after, afterNext);
  }

  return pairs.map(([a, b]): SnapGuide => {
    const at =
      (Math.max(startOf(a, across), startOf(b, across)) +
        Math.min(endOf(a, across), endOf(b, across))) /
      2;

    return axis === 'x'
      ? {
          axis,
          from: { x: endOf(a, axis), y: at },
          kind: 'gap',
          to: { x: startOf(b, axis), y: at },
        }
      : {
          axis,
          from: { x: at, y: endOf(a, axis) },
          kind: 'gap',
          to: { x: at, y: startOf(b, axis) },
        };
  });
};

/** Snap a moving bounding box to nearby neighbor edges, centers, and equal-spacing gaps within zoom-scaled pixel reach. */
export const snapBoundsMove = (
  input: SnapBoundsMoveInput
): SnapBoundsMoveResult => {
  const { delta, enableGaps = true, held, thresholdPx, viewport, zoom } = input;
  const reach = computeReach(zoom, thresholdPx);
  const moved: AABB = {
    maxX: held.maxX + delta.x,
    maxY: held.maxY + delta.y,
    minX: held.minX + delta.x,
    minY: held.minY + delta.y,
  };
  const targets = targetsAround(moved, reach, input, viewport, AXES);
  const shown = (axis: SnapAxis) =>
    bandOf(moved, axis, reach, viewport) !== null;
  const snapped = { x: delta.x, y: delta.y };

  for (const axis of AXES) {
    const point = nearest(targets[axis], axis, valuesOf(moved, axis), reach);
    let even: { gap: number; value: number } | undefined;

    if (enableGaps && shown(axis)) {
      for (const start of evenStarts(moved, targets[acrossOf(axis)], axis)) {
        const gap = start - startOf(moved, axis);

        if (Math.abs(gap) <= reach && closer(gap, even)) {
          even = { gap, value: start };
        }
      }
    }

    if (even && (!point || Math.abs(even.gap) < Math.abs(point.gap))) {
      snapped[axis] = even.value - startOf(held, axis);
    } else if (point) {
      snapped[axis] = point.value - valuesOf(held, axis)[point.at];
    }
  }

  const landed: AABB = {
    maxX: held.maxX + snapped.x,
    maxY: held.maxY + snapped.y,
    minX: held.minX + snapped.x,
    minY: held.minY + snapped.y,
  };
  const guides: SnapGuide[] = [
    ...guidesAt(landed, targets, (axis) => valuesOf(landed, axis)),
    ...(enableGaps
      ? AXES.flatMap((axis) =>
          shown(axis) ? evenGuidesAt(landed, targets[acrossOf(axis)], axis) : []
        )
      : []),
  ];

  return {
    delta: snapped,
    guides,
    nudge: {
      x: snapped.x - delta.x,
      y: snapped.y - delta.y,
    },
  };
};

const nearIsStart = (handle: SnapResizeHandle, axis: SnapAxis): boolean =>
  axis === 'x'
    ? handle === 'left' || handle === 'topLeft' || handle === 'bottomLeft'
    : handle === 'top' || handle === 'topLeft' || handle === 'topRight';

const defaultAxesForHandle = (
  handle: SnapResizeHandle
): readonly SnapAxis[] => {
  if (handle === 'left' || handle === 'right') return ['x'];
  if (handle === 'top' || handle === 'bottom') return ['y'];

  return AXES;
};

const defaultResizeProject =
  (initial: AABB, handle: SnapResizeHandle, minSize: number) =>
  (
    offset: Vec2,
    modifiers: Readonly<{ center: boolean; keepRatio: boolean }>
  ): AABB => {
    const startW = initial.maxX - initial.minX;
    const startH = initial.maxY - initial.minY;
    const movesX = handle !== 'top' && handle !== 'bottom';
    const movesY = handle !== 'left' && handle !== 'right';
    const sides = modifiers.center ? 2 : 1;
    const minW = Math.min(startW, minSize);
    const minH = Math.min(startH, minSize);

    let nextW = movesX
      ? Math.max(
          minW,
          startW + (nearIsStart(handle, 'x') ? -offset.x : offset.x) * sides
        )
      : startW;
    let nextH = movesY
      ? Math.max(
          minH,
          startH + (nearIsStart(handle, 'y') ? -offset.y : offset.y) * sides
        )
      : startH;

    if (modifiers.keepRatio && movesX && movesY && startW > 0 && startH > 0) {
      const scaleX = nextW / startW;
      const scaleY = nextH / startH;
      const minScale = Math.max(minW / startW, minH / startH);
      const scale = Math.max(minScale, Math.max(scaleX, scaleY));

      nextW = startW * scale;
      nextH = startH * scale;
    }

    const span = (
      axis: SnapAxis,
      length: number
    ): readonly [number, number] => {
      const lo = startOf(initial, axis);
      const hi = endOf(initial, axis);

      if (modifiers.center) {
        const mid = (lo + hi) / 2;

        return [mid - length / 2, mid + length / 2];
      }

      return nearIsStart(handle, axis) ? [hi - length, hi] : [lo, lo + length];
    };

    const [minX, maxX] = span('x', nextW);
    const [minY, maxY] = span('y', nextH);

    return { maxX, maxY, minX, minY };
  };

/** Snap moving resize edges against nearby neighbors while respecting minimum size, center scaling, and aspect-ratio lock. */
export const snapBoundsResize = (
  input: SnapBoundsResizeInput
): SnapBoundsResizeResult => {
  const {
    center = false,
    handle = 'bottomRight',
    initial,
    keepRatio = false,
    measureDrawnBounds,
    minSize = 0,
    thresholdPx,
    viewport,
    zoom,
  } = input;
  const axes = input.axes ?? defaultAxesForHandle(handle);
  const reach = computeReach(zoom, thresholdPx);
  const project =
    input.project ?? defaultResizeProject(initial, handle, minSize);
  const offset: Vec2 = input.offset
    ? input.offset
    : input.proposed
      ? {
          x: axes.includes('x')
            ? nearIsStart(handle, 'x')
              ? input.proposed.minX - initial.minX
              : input.proposed.maxX - initial.maxX
            : 0,
          y: axes.includes('y')
            ? nearIsStart(handle, 'y')
              ? input.proposed.minY - initial.minY
              : input.proposed.maxY - initial.maxY
            : 0,
        }
      : { x: 0, y: 0 };

  const modifiers = { center, keepRatio };
  const raw = project(offset, modifiers);
  const targets = targetsAround(raw, reach, input, viewport, axes);
  const movingEdgesOf = (box: AABB, axis: SnapAxis): readonly number[] => {
    const low = startOf(box, axis);
    const high = endOf(box, axis);
    const near = nearIsStart(handle, axis) ? low : high;

    return center ? [near, low + high - near] : [near];
  };
  const match = (axis: SnapAxis) =>
    lengthOf(raw, axis) > minSize
      ? nearest(targets[axis], axis, movingEdgesOf(raw, axis), reach)
      : undefined;
  const corrected = (axis: SnapAxis, { at, value }: Match): number =>
    at === 0
      ? value - movingEdgesOf(initial, axis)[0]
      : movingEdgesOf(initial, axis)[1] - value;
  const lands = (box: AABB, axis: SnapAxis, { at, value }: Match): boolean =>
    Math.abs(movingEdgesOf(box, axis)[at] - value) <= ALIGNED;

  let bounds = raw;

  if (!keepRatio) {
    const found: Partial<Record<SnapAxis, Match>> = {};
    const fixed = { x: offset.x, y: offset.y };

    for (const axis of axes) {
      const best = match(axis);

      if (best) {
        found[axis] = best;
        fixed[axis] = corrected(axis, best);
      }
    }

    bounds = project(fixed, modifiers);

    let reverted = false;

    for (const axis of axes) {
      const best = found[axis];

      if (best && !lands(bounds, axis, best)) {
        fixed[axis] = offset[axis];
        reverted = true;
      }
    }

    if (reverted) {
      bounds = project(fixed, modifiers);
    }
  } else if (lengthOf(raw, 'x') > minSize && lengthOf(raw, 'y') > minSize) {
    const drawnRaw = measureDrawnBounds ? measureDrawnBounds(raw) : raw;
    let chosen: { box: AABB; gap: number } | undefined;

    for (const axis of axes) {
      const best = match(axis);

      if (!best) continue;

      const across = acrossOf(axis);
      const startAxisLen = lengthOf(initial, axis);

      if (startAxisLen <= 0) continue;

      const aligned = {
        x: offset.x,
        y: offset.y,
        [axis]: corrected(axis, best),
      };
      const scale =
        lengthOf(project(aligned, { center, keepRatio: false }), axis) /
        startAxisLen;
      const grown = lengthOf(initial, across) * (scale - 1);

      aligned[across] =
        (nearIsStart(handle, across) ? -grown : grown) / (center ? 2 : 1);

      const box = project(aligned, modifiers);
      const drawnCandidate = measureDrawnBounds ? measureDrawnBounds(box) : box;

      if (
        lands(box, axis, best) &&
        Math.abs(
          movingEdgesOf(drawnCandidate, across)[0] -
            movingEdgesOf(drawnRaw, across)[0]
        ) <= reach &&
        closer(best.gap, chosen)
      ) {
        chosen = { box, gap: best.gap };
      }
    }

    bounds = chosen?.box ?? raw;
  }

  const landed = measureDrawnBounds ? measureDrawnBounds(bounds) : bounds;

  return {
    bounds,
    guides: guidesAt(
      landed,
      targets,
      (axis) => movingEdgesOf(landed, axis),
      axes
    ),
    nudge: {
      x: axes.includes('x')
        ? movingEdgesOf(bounds, 'x')[0] - movingEdgesOf(raw, 'x')[0]
        : 0,
      y: axes.includes('y')
        ? movingEdgesOf(bounds, 'y')[0] - movingEdgesOf(raw, 'y')[0]
        : 0,
    },
  };
};

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

const boundsOfShape = (shape: OutlineShape): AABB | null =>
  shape.kind === 'polygon' ? polygonBounds(shape.points) : shape.bounds;

const outlineGuidesFor = (snapped: Vec2, bounds: AABB): SnapGuide[] => {
  const guides: SnapGuide[] = [];

  for (const axis of AXES) {
    const coord = axis === 'x' ? snapped.x : snapped.y;

    if (valuesOf(bounds, axis).some((v) => Math.abs(v - coord) <= ALIGNED)) {
      guides.push(
        axis === 'x'
          ? {
              axis,
              from: { x: coord, y: bounds.minY },
              kind: 'line',
              to: { x: coord, y: bounds.maxY },
            }
          : {
              axis,
              from: { x: bounds.minX, y: coord },
              kind: 'line',
              to: { x: bounds.maxX, y: coord },
            }
      );
    }
  }

  return guides;
};

/** Snap a point to the closest priority handle or shape outline within zoom-scaled pixel reach. */
export const snapPointToOutlines = (
  input: SnapPointToOutlinesInput
): SnapPointToOutlinesResult => {
  const { point, targets, thresholdPx, zoom } = input;
  const reach = computeReach(zoom, thresholdPx);

  let bestHandle:
    | { distance: number; point: Vec2; target: SnapOutlineTarget }
    | undefined;

  for (const target of targets) {
    if (!target.handles) continue;

    for (const handle of target.handles) {
      const distance = Math.hypot(point.x - handle.x, point.y - handle.y);

      if (
        distance <= reach &&
        (!bestHandle || distance < bestHandle.distance)
      ) {
        bestHandle = { distance, point: handle, target };
      }
    }
  }

  let winner = bestHandle;

  if (!winner) {
    for (const target of targets) {
      const nearestOutline = nearestPointOnOutline(target.shape, point);

      if (
        nearestOutline.distance <= reach &&
        (!winner || nearestOutline.distance < winner.distance)
      ) {
        winner = {
          distance: nearestOutline.distance,
          point: nearestOutline.point,
          target,
        };
      }
    }
  }

  if (!winner) {
    return {
      anchor: null,
      guides: [],
      nudge: { x: 0, y: 0 },
      point,
      targetId: null,
    };
  }

  const shapeBounds = boundsOfShape(winner.target.shape);
  const width = shapeBounds ? shapeBounds.maxX - shapeBounds.minX : 0;
  const height = shapeBounds ? shapeBounds.maxY - shapeBounds.minY : 0;
  const anchor: Vec2 = shapeBounds
    ? {
        x:
          width > 0
            ? clamp01((winner.point.x - shapeBounds.minX) / width)
            : 0.5,
        y:
          height > 0
            ? clamp01((winner.point.y - shapeBounds.minY) / height)
            : 0.5,
      }
    : { x: 0.5, y: 0.5 };

  return {
    anchor,
    guides: shapeBounds ? outlineGuidesFor(winner.point, shapeBounds) : [],
    nudge: {
      x: winner.point.x - point.x,
      y: winner.point.y - point.y,
    },
    point: winner.point,
    targetId: winner.target.id,
  };
};
