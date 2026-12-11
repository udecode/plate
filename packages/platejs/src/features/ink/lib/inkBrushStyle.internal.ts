import {
  type PenPoint,
  type StrokePolygonShape,
  strokeCurvedPolygon,
  strokePolygonPoints,
} from '../../../internal/penStroke.internal';
import type { InkBrush, InkBrushStyle, InkSample } from './BaseInkPlugin';

const INK_THINNING = 0.25;
const CALLIGRAPHY_NIB_ANGLE = (35 * Math.PI) / 180;
const PENCIL_OPACITY_SCALE = 0.82;

const INK_BRUSH_STYLES: ReadonlySet<InkBrushStyle> = new Set([
  'calligraphy',
  'dashed',
  'dotted',
  'fountain',
  'pencil',
  'solid',
]);

export const isInkBrushStyle = (value: unknown): value is InkBrushStyle =>
  typeof value === 'string' && INK_BRUSH_STYLES.has(value as InkBrushStyle);

const shapeForInkBrush = ({
  opacity,
  size,
  style,
}: InkBrush): StrokePolygonShape => {
  if (opacity < 1) {
    return { flatEnds: true, size, thinning: 0 };
  }
  switch (style) {
    case 'fountain': {
      return { size: size * 1.15, thinning: 0.62 };
    }
    case 'calligraphy': {
      return { flatEnds: true, size: size * 1.25, thinning: 0.48 };
    }
    case 'pencil': {
      return { size: size * 0.92, thinning: 0.18 };
    }
    default: {
      return {
        size: size / (1 + INK_THINNING),
        thinning: INK_THINNING,
      };
    }
  }
};

export const isInkHighlighter = ({ opacity }: InkBrush): boolean => opacity < 1;

export const effectiveInkBrushOpacity = ({
  opacity,
  style,
}: InkBrush): number =>
  opacity < 1
    ? opacity
    : style === 'pencil'
      ? Math.max(0.1, opacity * PENCIL_OPACITY_SCALE)
      : opacity;

const modulateCalligraphy = (
  samples: readonly InkSample[],
  dx: number,
  dy: number
): readonly PenPoint[] =>
  samples.map(([x, y, pressure], i) => {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty);
    const angleWeight =
      len > 0.25
        ? Math.abs(Math.sin(Math.atan2(ty, tx) - CALLIGRAPHY_NIB_ANGLE))
        : 0.65;
    const nibPressure = Math.max(
      0.12,
      Math.min(1, 0.18 + 0.82 * angleWeight * (0.5 + 0.5 * pressure))
    );

    return [x + dx, y + dy, nibPressure] as const;
  });

const modulatePencil = (
  samples: readonly InkSample[],
  dx: number,
  dy: number
): readonly PenPoint[] =>
  samples.map(([x, y, pressure], i) => {
    // Deterministic graphite grain modulation so live SVG and static exports match.
    const grain =
      ((Math.sin(i * 12.9898 + x * 0.37 + y * 0.71) + 1) / 2) * 0.34;
    const nextPressure = Math.max(0.12, Math.min(1, pressure * (0.72 + grain)));

    return [x + dx, y + dy, nextPressure] as const;
  });

const splitDashed = (
  samples: readonly InkSample[],
  dashLen: number,
  gapLen: number,
  dx: number,
  dy: number
): ReadonlyArray<readonly PenPoint[]> => {
  if (samples.length < 2) {
    return [samples.map(([x, y, p]) => [x + dx, y + dy, p] as const)];
  }

  const segments: PenPoint[][] = [];
  let current: PenPoint[] = [];
  let drawing = true;
  let remaining = dashLen;

  const pushAt = (x: number, y: number, p: number) => {
    current.push([x + dx, y + dy, p]);
  };
  const flush = () => {
    if (current.length >= 2) segments.push(current);
    current = [];
  };

  pushAt(samples[0][0], samples[0][1], samples[0][2]);

  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1];
    const b = samples[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);

    if (segLen < 1e-4) continue;

    let walked = 0;

    while (walked + 1e-6 < segLen) {
      const step = Math.min(segLen - walked, remaining);
      const tEnd = Math.min(1, (walked + step) / segLen);
      const ex = a[0] + (b[0] - a[0]) * tEnd;
      const ey = a[1] + (b[1] - a[1]) * tEnd;
      const ep = a[2] + (b[2] - a[2]) * tEnd;

      if (drawing) {
        if (current.length === 0) {
          const tStart = walked / segLen;

          pushAt(
            a[0] + (b[0] - a[0]) * tStart,
            a[1] + (b[1] - a[1]) * tStart,
            a[2] + (b[2] - a[2]) * tStart
          );
        }
        pushAt(ex, ey, ep);
      }

      walked += step;
      remaining -= step;
      if (remaining <= 1e-6) {
        if (drawing) flush();
        drawing = !drawing;
        remaining = drawing ? dashLen : gapLen;
      }
    }
  }
  flush();

  return segments.length > 0
    ? segments
    : [samples.map(([x, y, p]) => [x + dx, y + dy, p] as const)];
};

const splitDotted = (
  samples: readonly InkSample[],
  spacing: number,
  dx: number,
  dy: number
): ReadonlyArray<readonly PenPoint[]> => {
  if (samples.length === 0) return [];
  const dots: PenPoint[][] = [];
  const first: PenPoint = [
    samples[0][0] + dx,
    samples[0][1] + dy,
    samples[0][2],
  ];

  dots.push([first, first]);
  let carry = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1];
    const b = samples[i];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);

    if (segLen < 1e-4) continue;

    let nextDist = spacing - carry;

    while (nextDist <= segLen) {
      const t = nextDist / segLen;
      const pt: PenPoint = [
        a[0] + (b[0] - a[0]) * t + dx,
        a[1] + (b[1] - a[1]) * t + dy,
        a[2] + (b[2] - a[2]) * t,
      ];

      dots.push([pt, pt]);
      nextDist += spacing;
    }
    carry = segLen - (nextDist - spacing);
  }

  return dots;
};

const penPointRunsOf = (
  samples: readonly InkSample[],
  brush: InkBrush,
  dx: number,
  dy: number
): ReadonlyArray<readonly PenPoint[]> => {
  if (samples.length === 0) return [];
  if (brush.opacity < 1) {
    return [samples.map(([x, y, p]) => [x + dx, y + dy, p] as const)];
  }
  switch (brush.style) {
    case 'calligraphy': {
      return [modulateCalligraphy(samples, dx, dy)];
    }
    case 'pencil': {
      return [modulatePencil(samples, dx, dy)];
    }
    case 'dashed': {
      return splitDashed(
        samples,
        Math.max(8, brush.size * 3.2),
        Math.max(6, brush.size * 2.2),
        dx,
        dy
      );
    }
    case 'dotted': {
      return splitDotted(samples, Math.max(6, brush.size * 2.4), dx, dy);
    }
    default: {
      return [samples.map(([x, y, p]) => [x + dx, y + dy, p] as const)];
    }
  }
};

/** Render one stroke's SVG path outline honoring `brush.style`. */
export const inkBrushOutlinePath = (
  samples: readonly InkSample[],
  brush: InkBrush,
  { dx = 0, dy = 0, last = true } = {}
): string => {
  const shape = shapeForInkBrush(brush);
  const runs = penPointRunsOf(samples, brush, dx, dy);

  if (runs.length === 0) return '';
  if (runs.length === 1) {
    return strokeCurvedPolygon(runs[0], shape, last);
  }

  return runs
    .map((run) => strokeCurvedPolygon(run, shape, true))
    .filter(Boolean)
    .join(' ');
};

/** Compute polygon vertices for hit-testing and Canvas rendering honoring `brush.style`. */
export const inkBrushPolygonPoints = (
  samples: readonly InkSample[],
  brush: InkBrush,
  { dx = 0, dy = 0, last = true } = {}
): ReadonlyArray<ReadonlyArray<readonly [number, number]>> => {
  const shape = shapeForInkBrush(brush);
  const runs = penPointRunsOf(samples, brush, dx, dy);

  return runs
    .map((run) => strokePolygonPoints(run, shape, last))
    .filter((poly) => poly.length > 0);
};
