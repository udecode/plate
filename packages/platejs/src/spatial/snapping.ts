import { type AABB, type Vec2, aabbIntersects } from './geometry';

type Axis = 'x' | 'y';
type Handle =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | `${'top' | 'bottom'}${'Left' | 'Right'}`;
export type SnapGuide = {
  axis: Axis;
  from: Vec2;
  to: Vec2;
  kind: 'gap' | 'line';
};
type Field = {
  viewport?: AABB;
  thresholdPx?: number;
  zoom: number;
} & (
  | { candidates: readonly AABB[] }
  | { queryCandidates: (area: AABB) => readonly AABB[] }
);

type Resize = Field & {
  axes?: readonly Axis[];
  center?: boolean;
  handle?: Handle;
  initial: AABB;
  keepRatio?: boolean;
  measureDrawnBounds?: (box: AABB) => AABB;
  minSize?: number;
  offset?: Vec2;
  project?: (
    offset: Vec2,
    mods: { center: boolean; keepRatio: boolean }
  ) => AABB;
  proposed?: AABB;
};
type Match = { gap: number; at: number; value: number };

const axes: readonly Axis[] = ['x', 'y'];
const other = (axis: Axis) => (axis === 'x' ? 'y' : 'x');
const low = (a: AABB, k: Axis) => (k === 'x' ? a.minX : a.minY);
const high = (a: AABB, k: Axis) => (k === 'x' ? a.maxX : a.maxY);
const size = (a: AABB, k: Axis) => high(a, k) - low(a, k);
const marks = (a: AABB, k: Axis) => [
  low(a, k),
  low(a, k) + size(a, k) / 2,
  low(a, k) + size(a, k),
];
const point = (k: Axis, x: number, y: number) =>
  k === 'x' ? { x, y } : { x: y, y: x };
const aligned = (n: number) => Math.abs(n) <= 1e-6;
const closer = (n: number, best?: number) =>
  best === undefined || Math.abs(n) < Math.abs(best) || (n === -best && n > 0);
const all = {
  minX: -Infinity,
  minY: -Infinity,
  maxX: Infinity,
  maxY: Infinity,
};

function lane(field: Field, box: AABB, k: Axis) {
  const { thresholdPx = 8, zoom, viewport = all } = field;
  if (
    !Number.isFinite(zoom) ||
    zoom <= 0 ||
    !Number.isFinite(thresholdPx) ||
    thresholdPx < 0
  ) {
    throw new RangeError('Invalid snap zoom or threshold');
  }
  const reach = thresholdPx / zoom;
  const start = Math.max(low(viewport, k), low(box, k) - reach);
  const end = Math.min(high(viewport, k), high(box, k) + reach);
  const area =
    k === 'x'
      ? { ...viewport, minX: start, maxX: end }
      : { ...viewport, minY: start, maxY: end };
  const targets =
    end < start
      ? []
      : 'queryCandidates' in field
        ? field.queryCandidates(area)
        : field.candidates.filter((a) => aabbIntersects(a, area));
  // Probe at most three marks per moving edge. Keeping candidate order also
  // resolves ties without sorting the whole band on each pointer move.
  const edges = targets.map((target) => ({ target, values: marks(target, k) }));
  function nearest(values: number[]) {
    let best: Match | undefined;
    for (const edge of edges) {
      for (const value of edge.values) {
        for (let at = 0; at < values.length; at += 1) {
          const gap = value - values[at];
          if (Math.abs(gap) <= reach && closer(gap, best?.gap)) {
            best = { at, gap, value };
          }
        }
      }
    }
    return best;
  }
  function guides(a: AABB, values: number[]) {
    const lines: SnapGuide[] = [];
    const across = other(k);
    for (const at of values) {
      let from = Infinity;
      let to = -Infinity;
      for (const edge of edges) {
        if (!edge.values.some((n) => aligned(n - at))) continue;
        from = Math.min(from, low(edge.target, across));
        to = Math.max(to, high(edge.target, across));
      }
      if (from <= to) {
        lines.push({
          axis: k,
          kind: 'line',
          from: point(k, at, Math.min(from, low(a, across))),
          to: point(k, at, Math.max(to, high(a, across))),
        });
      }
    }
    return lines;
  }
  return { targets, guides, nearest, reach, visible: end >= start };
}

function spacing(
  box: AABB,
  targets: readonly AABB[],
  k: Axis,
  guides?: SnapGuide[]
) {
  const across = other(k);
  const overlap = (a: AABB, b: AABB) =>
    low(a, across) < high(b, across) && low(b, across) < high(a, across);
  const gap = (a: AABB, b: AABB) => low(b, k) - high(a, k);
  const row = targets.filter((t) => overlap(box, t));
  function beside(a: AABB, after: boolean) {
    let best: AABB | undefined;
    let distance = Infinity;
    for (const b of row) {
      const d = after ? gap(a, b) : gap(b, a);
      if (d > 0 && d < distance && overlap(a, b)) {
        best = b;
        distance = d;
      }
    }
    return best;
  }
  const before = beside(box, false);
  const after = beside(box, true);
  const starts: number[] = [];
  const drawn = new Set<AABB>();
  function line(a: AABB, b: AABB) {
    if (!guides || drawn.has(a)) return;
    drawn.add(a);
    const at =
      (Math.max(low(a, across), low(b, across)) +
        Math.min(high(a, across), high(b, across))) /
      2;
    guides.push({
      axis: k,
      kind: 'gap',
      from: point(k, high(a, k), at),
      to: point(k, low(b, k), at),
    });
  }
  function triple(a?: AABB, b?: AABB, c?: AABB) {
    if (!a || !b || !c) return;
    if (!guides) {
      if (b === box) starts.push(high(a, k) + (gap(a, c) - size(b, k)) / 2);
      else if (c === box) starts.push(high(b, k) + gap(a, b));
      else starts.push(low(b, k) - gap(b, c) - size(a, k));
    } else if (aligned(gap(b, c) - gap(a, b))) {
      line(a, b);
      line(b, c);
    }
  }
  triple(before, box, after);
  if (before) triple(beside(before, false), before, box);
  if (after) triple(box, after, beside(after, true));
  return starts;
}

function translate(a: AABB, { x, y }: Vec2) {
  return {
    minX: a.minX + x,
    maxX: a.maxX + x,
    minY: a.minY + y,
    maxY: a.maxY + y,
  };
}

export function snapBoundsMove(
  input: Field & { held: AABB; delta: Vec2; enableGaps?: boolean }
) {
  const { held, delta, enableGaps = true } = input;
  const moved = translate(held, delta);
  const lanes = { x: lane(input, moved, 'x'), y: lane(input, moved, 'y') };
  const fixed = { ...delta };
  for (const k of axes) {
    const { nearest, reach, visible } = lanes[k];
    const edge = nearest(marks(moved, k));
    let even: { gap: number; start: number } | undefined;
    if (enableGaps && visible) {
      for (const start of spacing(moved, lanes[other(k)].targets, k)) {
        const gap = start - low(moved, k);
        if (Math.abs(gap) <= reach && closer(gap, even?.gap)) {
          even = { gap, start };
        }
      }
    }
    if (even && (!edge || Math.abs(even.gap) < Math.abs(edge.gap))) {
      fixed[k] = even.start - low(held, k);
    } else if (edge) fixed[k] = edge.value - marks(held, k)[edge.at];
  }
  const box = translate(held, fixed);
  const guides = axes.flatMap((k) => lanes[k].guides(box, marks(box, k)));
  if (enableGaps) {
    for (const k of axes) {
      if (lanes[k].visible) spacing(box, lanes[other(k)].targets, k, guides);
    }
  }
  return {
    delta: fixed,
    guides,
    nudge: { x: fixed.x - delta.x, y: fixed.y - delta.y },
  };
}

export function snapBoundsResize(input: Resize) {
  const {
    handle = 'bottomRight',
    initial,
    center = false,
    keepRatio = false,
    minSize = 0,
    proposed = initial,
    measureDrawnBounds: draw = (a) => a,
  } = input;
  const moving = axes.filter((k) =>
    k === 'x' ? !/^(top|bottom)$/.test(handle) : !/^(left|right)$/.test(handle)
  );
  const active = input.axes ?? moving;
  const near = (k: Axis) =>
    k === 'x' ? /left/i.test(handle) : /top/i.test(handle);
  const edges = (a: AABB, k: Axis) => {
    const from = near(k) ? low(a, k) : high(a, k);
    return center ? [from, low(a, k) + high(a, k) - from] : [from];
  };
  const diff = (a: AABB, b: AABB, k: Axis) =>
    active.includes(k) ? edges(a, k)[0] - edges(b, k)[0] : 0;
  const offset = input.offset ?? {
    x: diff(proposed, initial, 'x'),
    y: diff(proposed, initial, 'y'),
  };
  const sides = center ? 2 : 1;
  function project(d: Vec2, ratio = keepRatio) {
    if (input.project) return input.project(d, { center, keepRatio: ratio });
    const length = (k: Axis) => {
      const n = size(initial, k);
      return moving.includes(k)
        ? Math.max(Math.min(n, minSize), n + d[k] * sides * (near(k) ? -1 : 1))
        : n;
    };
    const scale =
      ratio && moving.length === 2 && size(initial, 'x') && size(initial, 'y')
        ? Math.max(...axes.map((k) => length(k) / size(initial, k)))
        : null;
    function span(k: Axis) {
      const n = scale === null ? length(k) : size(initial, k) * scale;
      const start = low(initial, k);
      const end = high(initial, k);
      if (center) {
        const mid = (start + end) / 2;
        return [mid - n / 2, mid + n / 2];
      }
      return near(k) ? [end - n, end] : [start, start + n];
    }
    const [minX, maxX] = span('x');
    const [minY, maxY] = span('y');
    return { minX, minY, maxX, maxY };
  }
  const raw = project(offset);
  const fixed = { ...offset };
  const checks = active.map((k) => {
    const field = lane(input, raw, k);
    const match =
      size(raw, k) > minSize ? field.nearest(edges(raw, k)) : undefined;
    if (match) {
      fixed[k] =
        (match.value - edges(initial, k)[match.at]) * (match.at ? -1 : 1);
    }
    const lands = (box: AABB) =>
      !match || aligned(edges(box, k)[match.at] - match.value);
    return { k, field, match, lands };
  });
  let bounds = raw;
  if (!keepRatio) {
    bounds = project(fixed);
    let retry = false;
    for (const { k, lands } of checks) {
      if (!lands(bounds)) {
        fixed[k] = offset[k];
        retry = true;
      }
    }
    if (retry) bounds = project(fixed);
  } else if (axes.every((k) => size(raw, k) > minSize)) {
    let gap: number | undefined;
    const drawn = draw(raw);
    for (const { k, field, match, lands } of checks) {
      if (!match || !size(initial, k) || !closer(match.gap, gap)) continue;
      const across = other(k);
      const d = { ...offset, [k]: fixed[k] };
      const scale = size(project(d, false), k) / size(initial, k);
      d[across] =
        (size(initial, across) * (scale - 1) * (near(across) ? -1 : 1)) / sides;
      const candidate = project(d);
      if (
        lands(candidate) &&
        Math.abs(edges(draw(candidate), across)[0] - edges(drawn, across)[0]) <=
          field.reach
      ) {
        bounds = candidate;
        ({ gap } = match);
      }
    }
  }
  const landed = draw(bounds);
  const guides = checks.flatMap(({ k, field }) =>
    field.guides(landed, edges(landed, k))
  );
  return {
    bounds,
    guides,
    nudge: { x: diff(bounds, raw, 'x'), y: diff(bounds, raw, 'y') },
  };
}
