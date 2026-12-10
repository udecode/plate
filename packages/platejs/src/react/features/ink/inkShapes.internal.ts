import type { InkLine, InkSample } from '../../../features/ink/lib';
import {
  roundPixel,
  roundSample,
} from '../../../features/ink/lib/inkCodec.internal';

type Point = readonly [number, number];

export const HOLD_SNAP_MS = 350;
export const HOLD_SNAP_RADIUS = 6;
const HOLD_SNAP_MIN_LENGTH = 28;
const HOLD_SNAP_MIN_STRAIGHTNESS = 0.88;
const AXIS_SNAP_SLOPE = Math.tan((8 * Math.PI) / 180);
const STRAIGHT_STEP_PX = 12;

export const snapAxisEndpoint = (start: Point, end: Point): Point => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];

  if (
    Math.abs(dx) >= Math.abs(dy) &&
    Math.abs(dy) <= Math.abs(dx) * AXIS_SNAP_SLOPE
  ) {
    return [roundPixel(end[0]), roundPixel(start[1])];
  }
  if (
    Math.abs(dy) > Math.abs(dx) &&
    Math.abs(dx) <= Math.abs(dy) * AXIS_SNAP_SLOPE
  ) {
    return [roundPixel(start[0]), roundPixel(end[1])];
  }

  return [roundPixel(end[0]), roundPixel(end[1])];
};

const canStraightenStroke = (samples: readonly InkSample[]): boolean => {
  if (samples.length < 3) return false;

  const first = samples[0];
  const last = samples.at(-1);

  if (!last) return false;
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const chord = Math.hypot(dx, dy);

  if (chord < HOLD_SNAP_MIN_LENGTH) return false;

  let pathLength = 0;
  let maxDeviation = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1];
    const curr = samples[i];

    pathLength += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const cross = Math.abs(
      dx * (curr[1] - first[1]) - dy * (curr[0] - first[0])
    );
    const deviation = cross / chord;

    if (deviation > maxDeviation) maxDeviation = deviation;
  }

  if (pathLength === 0 || chord / pathLength < HOLD_SNAP_MIN_STRAIGHTNESS) {
    return false;
  }

  return maxDeviation <= Math.max(12, chord * 0.14);
};

export const buildStraightSamples = (
  start: InkSample,
  endPoint: Point,
  endPressure: number,
  endTime: number
): InkSample[] => {
  const dist = Math.hypot(endPoint[0] - start[0], endPoint[1] - start[1]);
  const steps = Math.max(2, Math.ceil(dist / STRAIGHT_STEP_PX));
  const safeEndTime = Math.max(start[3], endTime);
  const next: InkSample[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const prevTime = next.at(-1)?.[3] ?? start[3];
    const rawTime = start[3] + (safeEndTime - start[3]) * t;

    next.push(
      roundSample([
        start[0] + (endPoint[0] - start[0]) * t,
        start[1] + (endPoint[1] - start[1]) * t,
        start[2] + (endPressure - start[2]) * t,
        Math.max(prevTime, rawTime),
      ])
    );
  }

  return next;
};

const sampleBounds = (samples: readonly InkSample[]) => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of samples) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  return { height: maxY - minY, maxX, maxY, minX, minY, width: maxX - minX };
};

const resamplePolyline = (
  vertices: readonly Point[],
  startTime: number,
  endTime: number,
  pressure: number
): InkSample[] => {
  const segLengths: number[] = [];
  let total = 0;

  for (let i = 1; i < vertices.length; i += 1) {
    const d = Math.hypot(
      vertices[i][0] - vertices[i - 1][0],
      vertices[i][1] - vertices[i - 1][1]
    );

    segLengths.push(d);
    total += d;
  }
  if (total <= 0) return [];

  const out: InkSample[] = [];
  const safeEnd = Math.max(startTime, endTime);
  let elapsed = 0;

  for (let i = 1; i < vertices.length; i += 1) {
    const d = segLengths[i - 1];
    const steps = Math.max(1, Math.ceil(d / STRAIGHT_STEP_PX));
    const a = vertices[i - 1];
    const b = vertices[i];

    for (let s = i === 1 ? 0 : 1; s <= steps; s += 1) {
      const f = s / steps;
      const t = (elapsed + d * f) / total;
      const prevTime = out.at(-1)?.[3] ?? startTime;

      out.push(
        roundSample([
          a[0] + (b[0] - a[0]) * f,
          a[1] + (b[1] - a[1]) * f,
          pressure,
          Math.max(prevTime, startTime + (safeEnd - startTime) * t),
        ])
      );
    }
    elapsed += d;
  }

  return out;
};

const trySnapClosedShape = (
  samples: readonly InkSample[]
): InkSample[] | null => {
  if (samples.length < 8) return null;

  const bounds = sampleBounds(samples);
  const maxDim = Math.max(bounds.width, bounds.height);
  const minDim = Math.min(bounds.width, bounds.height);

  if (maxDim < 24 || minDim < 12) return null;

  const first = samples[0];
  const last = samples.at(-1);

  if (!last) return null;
  const endGap = Math.hypot(last[0] - first[0], last[1] - first[1]);

  if (endGap > Math.max(26, maxDim * 0.38)) return null;

  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const rx = bounds.width / 2;
  const ry = bounds.height / 2;
  const avgPressure =
    samples.reduce((sum, s) => sum + s[2], 0) / samples.length;

  // Check rectangle fit: points sit close to the 4 bounding box edges and visit all 4 sides.
  const rectTol = Math.max(10, minDim * 0.18);
  let onRectEdge = 0;
  let hitLeft = false;
  let hitRight = false;
  let hitTop = false;
  let hitBottom = false;

  for (const [x, y] of samples) {
    const dl = Math.abs(x - bounds.minX);
    const dr = Math.abs(x - bounds.maxX);
    const dt = Math.abs(y - bounds.minY);
    const db = Math.abs(y - bounds.maxY);

    if (Math.min(dl, dr, dt, db) <= rectTol) onRectEdge += 1;
    if (dl <= rectTol) hitLeft = true;
    if (dr <= rectTol) hitRight = true;
    if (dt <= rectTol) hitTop = true;
    if (db <= rectTol) hitBottom = true;
  }

  // Check ellipse fit: normalized radius r = sqrt(((x-cx)/rx)^2 + ((y-cy)/ry)^2) ~ 1.
  let radialErr = 0;

  for (const [x, y] of samples) {
    const nr = Math.hypot((x - cx) / rx, (y - cy) / ry);

    radialErr += Math.abs(nr - 1);
  }
  const meanRadialErr = radialErr / samples.length;

  const rectFillRatio = onRectEdge / samples.length;
  const isRect =
    rectFillRatio >= 0.8 &&
    hitLeft &&
    hitRight &&
    hitTop &&
    hitBottom &&
    meanRadialErr > 0.13;

  if (isRect) {
    return resamplePolyline(
      [
        [bounds.minX, bounds.minY],
        [bounds.maxX, bounds.minY],
        [bounds.maxX, bounds.maxY],
        [bounds.minX, bounds.maxY],
        [bounds.minX, bounds.minY],
      ],
      first[3],
      last[3],
      avgPressure
    );
  }

  if (meanRadialErr <= 0.24) {
    const nearCircle = Math.abs(rx - ry) / Math.max(rx, ry) < 0.16;
    const fitRx = nearCircle ? (rx + ry) / 2 : rx;
    const fitRy = nearCircle ? (rx + ry) / 2 : ry;
    const perimeter =
      Math.PI *
      (3 * (fitRx + fitRy) -
        Math.sqrt((3 * fitRx + fitRy) * (fitRx + 3 * fitRy)));
    const segments = Math.max(24, Math.min(72, Math.ceil(perimeter / 10)));
    const startAngle = Math.atan2(
      (first[1] - cy) / fitRy,
      (first[0] - cx) / fitRx
    );
    const safeEnd = Math.max(first[3], last[3]);
    const out: InkSample[] = [];

    for (let i = 0; i <= segments; i += 1) {
      const f = i / segments;
      const angle = startAngle + f * Math.PI * 2;
      const prevTime = out.at(-1)?.[3] ?? first[3];

      out.push(
        roundSample([
          cx + Math.cos(angle) * fitRx,
          cy + Math.sin(angle) * fitRy,
          avgPressure,
          Math.max(prevTime, first[3] + (safeEnd - first[3]) * f),
        ])
      );
    }

    return out;
  }

  return null;
};

const trySnapArrow = (samples: readonly InkSample[]): InkSample[] | null => {
  if (samples.length < 6) return null;

  const first = samples[0];
  let tipIndex = 0;
  let maxDist = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const d = Math.hypot(samples[i][0] - first[0], samples[i][1] - first[1]);

    if (d > maxDist) {
      maxDist = d;
      tipIndex = i;
    }
  }

  if (maxDist < HOLD_SNAP_MIN_LENGTH || tipIndex >= samples.length - 2) {
    return null;
  }

  const shaft = samples.slice(0, tipIndex + 1);
  const head = samples.slice(tipIndex);

  if (!canStraightenStroke(shaft)) return null;

  const tip = samples[tipIndex];
  const last = samples.at(-1);

  if (!last) return null;
  const backDist = Math.hypot(last[0] - tip[0], last[1] - tip[1]);

  if (backDist < 8 || backDist > maxDist * 0.45) return null;

  // Verify the head turns back toward the start point (sharp acute angle at tip).
  const vx = first[0] - tip[0];
  const vy = first[1] - tip[1];
  const hx = last[0] - tip[0];
  const hy = last[1] - tip[1];
  const cos = (vx * hx + vy * hy) / (maxDist * backDist);

  if (cos < 0.35 || head.length < 2) return null;

  const snappedTip = snapAxisEndpoint([first[0], first[1]], [tip[0], tip[1]]);
  const angle = Math.atan2(snappedTip[1] - first[1], snappedTip[0] - first[0]);
  const barbLen = Math.max(10, Math.min(22, maxDist * 0.22));
  const spread = (28 * Math.PI) / 180;
  const leftBarb: Point = [
    snappedTip[0] - Math.cos(angle - spread) * barbLen,
    snappedTip[1] - Math.sin(angle - spread) * barbLen,
  ];
  const rightBarb: Point = [
    snappedTip[0] - Math.cos(angle + spread) * barbLen,
    snappedTip[1] - Math.sin(angle + spread) * barbLen,
  ];
  const avgPressure =
    samples.reduce((sum, s) => sum + s[2], 0) / samples.length;

  return resamplePolyline(
    [[first[0], first[1]], snappedTip, leftBarb, snappedTip, rightBarb],
    first[3],
    last[3],
    avgPressure
  );
};

export const snapHeldStroke = (
  samples: readonly InkSample[]
): InkSample[] | null => {
  if (samples.length < 3) return null;

  const first = samples[0];
  const last = samples.at(-1);

  if (!last) return null;

  if (canStraightenStroke(samples)) {
    const snappedEnd = snapAxisEndpoint(
      [first[0], first[1]],
      [last[0], last[1]]
    );

    return buildStraightSamples(first, snappedEnd, last[2], last[3]);
  }

  return trySnapClosedShape(samples) ?? trySnapArrow(samples);
};

/**
 * Gently align a translucent highlighter stroke to the visual centerline of a
 * crossed text line when the stroke stays horizontal within one line band.
 */
export const snapHighlighterSamples = (
  samples: readonly InkSample[],
  lines: readonly InkLine[],
  blockTop: number
): InkSample[] | null => {
  if (samples.length < 3 || lines.length === 0) return null;

  const bounds = sampleBounds(samples);

  if (bounds.width < 18) return null;

  const midY = (bounds.minY + bounds.maxY) / 2;
  let bestLine: InkLine | undefined;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const line of lines) {
    const lineCenter = blockTop + line.top + line.height * 0.52;
    const dist = Math.abs(midY - lineCenter);

    if (dist < bestDist) {
      bestDist = dist;
      bestLine = line;
    }
  }

  if (
    !bestLine ||
    bestDist > bestLine.height * 0.45 ||
    bounds.height > bestLine.height * 0.45
  ) {
    return null;
  }

  const targetY = roundPixel(blockTop + bestLine.top + bestLine.height * 0.52);

  return samples.map(([x, _y, p, t]) => roundSample([x, targetY, p, t]));
};
