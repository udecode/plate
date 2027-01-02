import type { InkBrush, InkSample } from '../types';
import {
  boundsOf,
  clamp,
  distance,
  type InkXY,
  lerp,
} from './inkGeometry.internal';

const NIB_ANGLE = (35 * Math.PI) / 180;
const ELBOW = -0.5;
type InkLinePoint = readonly [x: number, y: number, radius: number];
export const isInkHighlighter = ({ opacity }: InkBrush): boolean => opacity < 1;
export const inkBrushOpacity = ({ opacity, style }: InkBrush): number =>
  opacity === 1 && style === 'pencil' ? 0.82 : opacity;
const widthsOf = (
  samples: readonly InkSample[],
  brush: InkBrush
): InkLinePoint[] => {
  const { size, style } = brush;
  if (isInkHighlighter(brush)) {
    return samples.map(([x, y]) => [x, y, size / 2]);
  }
  return samples.map(([x, y, pressure], i) => {
    if (style === 'fountain') {
      return [x, y, size * 1.15 * (0.5 - 0.62 * (0.5 - pressure))];
    }
    if (style === 'pencil') {
      // A grain that only depends on the sample, so every renderer draws the same line.
      const grain = (Math.sin(i * 12.9898 + x * 0.37 + y * 0.71) + 1) * 0.17;
      const press = clamp(pressure * (0.72 + grain), 0.12, 1);
      return [x, y, size * 0.92 * (0.5 - 0.18 * (0.5 - press))];
    }
    if (style === 'calligraphy') {
      const [ax, ay] = samples[Math.max(0, i - 1)];
      const [bx, by] = samples[Math.min(samples.length - 1, i + 1)];
      const across =
        Math.hypot(bx - ax, by - ay) > 0.25
          ? Math.abs(Math.sin(Math.atan2(by - ay, bx - ax) - NIB_ANGLE))
          : 0.65;
      const press = clamp(0.18 + 0.41 * across * (1 + pressure), 0.12, 1);
      return [x, y, size * 1.25 * (0.5 - 0.48 * (0.5 - press))];
    }
    // At full pressure the line is as wide as the brush says.
    return [x, y, (size / 1.25) * (0.5 - 0.25 * (0.5 - pressure))];
  });
};

const between = (a: InkLinePoint, b: InkLinePoint, t: number): InkLinePoint => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
const dashed = (
  line: readonly InkLinePoint[],
  on: number,
  off: number
): InkLinePoint[][] => {
  const parts: InkLinePoint[][] = [[line[0]]];
  let isOn = on > 0;
  let left = isOn ? on : off;
  for (let i = 1; i < line.length; i += 1) {
    const from = line[i - 1];
    const to = line[i];
    const length = distance(from, to);
    for (let walked = 0; walked < length;) {
      const step = Math.min(left, length - walked);
      walked += step;
      left -= step;
      const at = between(from, to, walked / length);
      if (isOn) parts.at(-1)?.push(at);
      if (left > 1e-6) continue;
      if (!isOn) parts.push([at]);
      if (on > 0) isOn = !isOn;
      left = isOn ? on : off;
    }
  }
  return parts;
};
const limitOf = (line: readonly InkLinePoint[]): number => {
  const { height, width } = boundsOf([line]);
  return clamp((width + height) * 0.005, 0.2, 0.8);
};

/**
 * The points a smooth line needs to stay near the drawn one, by Ramer, Douglas
 * and Peucker. A change of width counts too.
 */
const simplify = (line: readonly InkLinePoint[]): readonly InkLinePoint[] => {
  if (line.length < 3) return line;
  const limit = limitOf(line);
  const kept = new Uint8Array(line.length);
  const spans = [0, line.length - 1];
  kept[0] = 1;
  kept[line.length - 1] = 1;
  while (spans.length > 0) {
    const to = spans.pop() ?? 0;
    const from = spans.pop() ?? 0;
    const [ax, ay, ar] = line[from];
    const [bx, by, br] = line[to];
    const length = (bx - ax) ** 2 + (by - ay) ** 2;
    let far = limit;
    let at = -1;
    for (let i = from + 1; i < to; i += 1) {
      const [x, y, radius] = line[i];
      const along =
        length === 0
          ? 0
          : clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length, 0, 1);
      const error = Math.max(
        Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay)),
        Math.abs(radius - ar - along * (br - ar)) * 2
      );
      if (error <= far) continue;
      far = error;
      at = i;
    }
    if (at < 0) continue;
    kept[at] = 1;
    spans.push(from, at, at, to);
  }
  return line.filter((_, i) => kept[i] === 1);
};
export const inkLines = (
  samples: readonly InkSample[],
  brush: InkBrush
): ReadonlyArray<readonly InkLinePoint[]> => {
  if (samples.length === 0) return [];
  const line = widthsOf(samples, brush);
  const { size, style } = brush;
  if (isInkHighlighter(brush) || (style !== 'dashed' && style !== 'dotted')) {
    return [simplify(line)];
  }
  return (
    style === 'dashed'
      ? dashed(line, Math.max(8, size * 3.2), Math.max(6, size * 2.2))
      : dashed(line, 0, Math.max(6, size * 2.4))
  ).map(simplify);
};
const controlsOf = (line: readonly InkLinePoint[]): readonly InkLinePoint[] => {
  if (line.length < 3) return line;
  const limit = limitOf(line);
  const points: InkLinePoint[] = [line[0]];
  for (let i = 1; i < line.length - 1; i += 1) {
    const [from, at, to] = line.slice(i - 1, i + 2);
    const [before, after] = [distance(from, at), distance(at, to)];
    const cos =
      ((at[0] - from[0]) * (to[0] - at[0]) +
        (at[1] - from[1]) * (to[1] - at[1])) /
      (before * after);
    // An even bend with this turn has points this far apart. Beside a corner the line is straight.
    const even = (8 * limit) / Math.acos(clamp(cos, -1, 1));
    // The smooth line leaves a corner by up to a sixteenth of this, so a thin one starts to turn later.
    const reach = Math.min(even, 8 * at[2]);
    if (before > 2 * even) points.push(between(at, from, reach / before));
    points.push(at);
    if (after > 2 * even) points.push(between(at, to, reach / after));
  }
  points.push(...line.slice(-1));
  return points.map((at, i): InkLinePoint => {
    if (i === 0 || i === points.length - 1) return at;
    const [ax, ay] = points[i - 1];
    const chordX = points[i + 1][0] - ax;
    const chordY = points[i + 1][1] - ay;
    const length = chordX ** 2 + chordY ** 2;
    if (length === 0) return at;
    // The curve stays inside its control points by a quarter of this height.
    const height =
      ((at[0] - ax) * chordY - (at[1] - ay) * chordX) / (4 * length);
    return [at[0] + height * chordY, at[1] - height * chordX, at[2]];
  });
};
const short = (hundredths: number): string =>
  String(hundredths / 100).replace(/^(-?)0\./, '$1.');
const pair = (x: number, y: number): string =>
  y < 0 ? short(x) + short(y) : `${short(x)} ${short(y)}`;
const roundTo = (value: number, unit: number): number =>
  Math.round(value / unit) * unit;

/** An arc with a radius that is too small becomes a half circle. */
const HALF_CIRCLE = 'a.1.1 0 0 1 ';
const partOf = (
  lefts: readonly InkXY[],
  rights: readonly InkXY[],
  isStartFlat: boolean,
  isEndFlat: boolean,
  unit: number
): string => {
  let [x, y] = lefts[0];
  let path = `M${pair(x, y)}`;
  const stepTo = ([toX, toY]: InkXY) => {
    const step = pair(toX - x, toY - y);
    x = toX;
    y = toY;
    return step;
  };
  const follow = (points: readonly InkXY[]) => {
    const last = points.length - 1;
    if (last === 1) {
      path += `l${stepTo(points[1])}`;
      return;
    }
    let [controlX, controlY] = points[1];
    path += `q${pair(controlX - x, controlY - y)} `;
    for (let i = 1; i < last; i += 1) {
      const [nextX, nextY] = points[i + 1];
      // Each `t` mirrors the control point before it, so what is rounded off here is put back in the next one.
      const end: InkXY =
        i + 1 === last
          ? [nextX, nextY]
          : [
              roundTo((controlX + nextX) / 2, unit),
              roundTo((controlY + nextY) / 2, unit),
            ];
      path += (i === 1 ? '' : 't') + stepTo(end);
      controlX = 2 * end[0] - controlX;
      controlY = 2 * end[1] - controlY;
    }
  };
  follow(lefts);
  path += (isEndFlat ? 'l' : HALF_CIRCLE) + stepTo(rights[0]);
  follow(rights);
  if (!isStartFlat) path += HALF_CIRCLE + stepTo(lefts[0]);
  return `${path}z`;
};
const outlineOf = (
  line: readonly InkLinePoint[],
  isFlat: boolean,
  dx: number,
  dy: number
): string => {
  const points = controlsOf(line);
  const last = points.length - 1;
  // A line that lost half a pixel needs no more than tenths.
  const unit = limitOf(line) < 0.5 ? 1 : 10;
  const cents = (value: number) => roundTo(value * 100, unit);
  const [startX, startY, startRadius] = points[0];
  if (
    last === 0 ||
    (last === 1 &&
      Math.hypot(points[1][0] - startX, points[1][1] - startY) < 0.01)
  ) {
    const wide = cents(startRadius * 2);
    return `M${pair(cents(startX + dx - startRadius), cents(startY + dy))}${HALF_CIRCLE}${pair(wide, 0)}${HALF_CIRCLE}${pair(-wide, 0)}z`;
  }
  let path = '';
  let isStart = true;
  let lefts: InkXY[] = [];
  let rights: InkXY[] = [];
  const add = (
    [x, y, radius]: InkLinePoint,
    normalX: number,
    normalY: number
  ) => {
    lefts.push([
      cents(x + dx + normalX * radius),
      cents(y + dy + normalY * radius),
    ]);
    rights.push([
      cents(x + dx - normalX * radius),
      cents(y + dy - normalY * radius),
    ]);
  };
  let [fromX, fromY, before] = [0, 0, 0];
  for (const [i, at] of points.entries()) {
    const next = points[Math.min(i + 1, last)];
    const after = Math.hypot(next[0] - at[0], next[1] - at[1]);
    const [toX, toY] =
      after === 0
        ? [fromX, fromY]
        : [(next[0] - at[0]) / after, (next[1] - at[1]) / after];
    if (i === 0) {
      add(at, toY, -toX);
    } else if (i === last) {
      add(at, fromY, -fromX);
    } else {
      const cos = fromX * toX + fromY * toY;
      const sin = fromX * toY - fromY * toX;
      // The inner side needs this much of both edges to go around the corner.
      if (
        cos < ELBOW ||
        (at[2] * Math.abs(sin)) / (1 + cos) > Math.min(before, after) / 2
      ) {
        add(at, fromY, -fromX);
        path += partOf(lefts, rights.reverse(), isFlat && isStart, false, unit);
        isStart = false;
        lefts = [];
        rights = [];
        add(at, toY, -toX);
      } else {
        add(at, (fromY + toY) / (1 + cos), -(fromX + toX) / (1 + cos));
      }
    }
    [fromX, fromY, before] = [toX, toY, after];
  }
  return (
    path + partOf(lefts, rights.reverse(), isFlat && isStart, isFlat, unit)
  );
};
export const inkPath = (
  samples: readonly InkSample[],
  brush: InkBrush,
  dx = 0,
  dy = 0
): string => {
  const isFlat = isInkHighlighter(brush) || brush.style === 'calligraphy';
  return inkLines(samples, brush)
    .map((line) => outlineOf(line, isFlat, dx, dy))
    .join('');
};
