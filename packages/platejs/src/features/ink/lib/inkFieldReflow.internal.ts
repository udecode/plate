import type {
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkSample,
} from './BaseInkPlugin';
import { type InkMatchedRun, lineOf } from './inkAnchor.internal';
import {
  type InkLiveSegment,
  type Pt,
  clamp,
  collectMultiBlockGeometry,
  collectObstacles,
  extractBubbleContours,
  minDistToBoxes,
  partitionTargetComponents,
  signedArea,
} from './inkFieldContour.internal';
import type { InkBox, InkLiveBlock } from './inkMatch.internal';

export type { InkLiveSegment } from './inkFieldContour.internal';

export type InkFieldReflowResult = Readonly<{
  dx: number;
  dy: number;
  resynthesized: true;
  strokes: ReadonlyArray<readonly InkSample[]>;
}>;

type HandSignature = Readonly<{
  cw: boolean;
  dNormal: readonly number[];
  overshootFrac: number;
  pressure: readonly number[];
  startAngle: number;
}>;

type LoopInfo = Readonly<{
  cx: number;
  cy: number;
  lineIndex: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  pts: readonly Pt[];
}>;

const SIG_SAMPLES = 64;

const resampleByArc = <T extends readonly [number, number, ...number[]]>(
  items: readonly T[],
  countOrStep: { count: number } | { step: number },
  closed: boolean,
  lerp: (a: T, b: T, t: number) => T
): T[] => {
  if (items.length < 2) return [...items];

  const src = closed ? [...items, items[0]] : items;
  const cum: number[] = [0];

  for (let i = 1; i < src.length; i += 1) {
    cum.push(
      cum[i - 1] +
        Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1])
    );
  }

  const total = cum.at(-1) ?? 0;

  if (total <= 1e-6) return [...items];

  const count =
    'count' in countOrStep
      ? countOrStep.count
      : Math.max(
          closed ? 16 : 6,
          Math.min(180, Math.round(total / countOrStep.step))
        );
  const denom = closed ? count : Math.max(1, count - 1);
  const out: T[] = [];
  let seg = 1;

  for (let k = 0; k < count; k += 1) {
    const target = (k / denom) * total;

    while (seg < cum.length - 1 && cum[seg] < target) seg += 1;

    const segLen = cum[seg] - cum[seg - 1];
    const t = segLen > 1e-6 ? clamp((target - cum[seg - 1]) / segLen, 0, 1) : 0;

    out.push(lerp(src[seg - 1], src[seg], t));
  }

  return out;
};

const lerpPt = (a: Pt, b: Pt, t: number): Pt => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

const lerpSample = (a: InkSample, b: InkSample, t: number): InkSample => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  a[3] + (b[3] - a[3]) * t,
];

const extractHandSignature = (
  samples: readonly InkSample[],
  closed: boolean
): HandSignature => {
  const resampled = resampleByArc(
    samples,
    { count: SIG_SAMPLES },
    closed,
    lerpSample
  );
  const n = resampled.length;
  const spineX = resampled.map((s) => s[0]);
  const spineY = resampled.map((s) => s[1]);

  for (let pass = 0; pass < 4; pass += 1) {
    const nextX = new Array<number>(n);
    const nextY = new Array<number>(n);

    for (let i = 0; i < n; i += 1) {
      if (!closed && (i === 0 || i === n - 1)) {
        nextX[i] = spineX[i];
        nextY[i] = spineY[i];
        continue;
      }

      const prev = (i - 1 + n) % n;
      const next = (i + 1) % n;

      nextX[i] = 0.25 * spineX[prev] + 0.5 * spineX[i] + 0.25 * spineX[next];
      nextY[i] = 0.25 * spineY[prev] + 0.5 * spineY[i] + 0.25 * spineY[next];
    }

    for (let i = 0; i < n; i += 1) {
      spineX[i] = nextX[i];
      spineY[i] = nextY[i];
    }
  }

  const cw = closed
    ? signedArea(spineX.map((x, i): Pt => [x, spineY[i]])) >= 0
    : true;
  const cx = spineX.reduce((s, v) => s + v, 0) / Math.max(1, n);
  const cy = spineY.reduce((s, v) => s + v, 0) / Math.max(1, n);
  const startAngle = Math.atan2(resampled[0][1] - cy, resampled[0][0] - cx);
  const dNormal: number[] = [];
  const pressure: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const prev = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const next = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const tx = spineX[next] - spineX[prev];
    const ty = spineY[next] - spineY[prev];
    const len = Math.hypot(tx, ty) || 1;
    const sign = cw ? 1 : -1;
    const nx = (sign * ty) / len;
    const ny = (-sign * tx) / len;

    dNormal.push(
      clamp(
        (resampled[i][0] - spineX[i]) * nx + (resampled[i][1] - spineY[i]) * ny,
        -3.5,
        3.5
      )
    );
    pressure.push(clamp(resampled[i][2], 0.15, 1));
  }

  return {
    cw,
    dNormal,
    overshootFrac: closed ? 0.08 : 0,
    pressure,
    startAngle,
  };
};

const sampleTable = (table: readonly number[], u: number, closed: boolean) => {
  const n = table.length;

  if (n === 0) return 0;

  const pos = closed ? (((u % 1) + 1) % 1) * n : clamp(u, 0, 1) * (n - 1);
  const i0 = Math.floor(pos) % n;
  const i1 = closed ? (i0 + 1) % n : Math.min(n - 1, i0 + 1);

  return table[i0] + (table[i1] - table[i0]) * (pos - Math.floor(pos));
};

const detectCompoundCallout = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  savedBox: InkBox,
  avgLh: number
) => {
  const { samples } = mark;
  const last = samples.at(-1);

  if (samples.length < 10 || copy.lines.length === 0 || !last) return null;

  const lh = avgLh || 1;
  const lastRelX = last[0] - block.left;
  const tailSide =
    lastRelX > copy.width + 0.3 * lh
      ? ('right' as const)
      : lastRelX < -0.3 * lh
        ? ('left' as const)
        : null;

  if (!tailSide) return null;

  const runsCx = savedBox.left + savedBox.width * 0.5;
  const runsCy = savedBox.top + savedBox.height * 0.5;
  let bestSplit = -1;
  let bestGapRatio = 0.45;
  let minX = samples[0][0];
  let maxX = minX;
  let minY = samples[0][1];
  let maxY = minY;

  for (let i = 1; i < samples.length - 3; i += 1) {
    const [sx, sy] = samples[i];

    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;
    if (i < 6) continue;

    const w = maxX - minX;
    const h = maxY - minY;
    const diag = Math.hypot(w, h);

    if (
      diag <= 1e-3 ||
      w < 0.75 * savedBox.width ||
      h < 0.65 * savedBox.height ||
      minX - block.left >= runsCx ||
      maxX - block.left <= runsCx ||
      minY - block.top >= runsCy ||
      maxY - block.top <= runsCy
    ) {
      continue;
    }

    const gapRatio = Math.hypot(sx - samples[0][0], sy - samples[0][1]) / diag;

    if (gapRatio < bestGapRatio) {
      bestGapRatio = gapRatio;
      bestSplit = i;
    }
  }

  if (bestSplit === -1) return null;

  const tailSamples = samples.slice(bestSplit);
  let tailLen = 0;

  for (let i = 1; i < tailSamples.length; i += 1) {
    tailLen += Math.hypot(
      tailSamples[i][0] - tailSamples[i - 1][0],
      tailSamples[i][1] - tailSamples[i - 1][1]
    );
  }

  const tailDx = last[0] - tailSamples[0][0];

  if (
    tailLen < 0.5 * lh ||
    Math.abs(tailDx) < 0.65 * tailLen ||
    (tailSide === 'right' ? tailDx <= 0 : tailDx >= 0)
  ) {
    return null;
  }

  return {
    loopSamples: samples.slice(0, bestSplit + 1),
    tailSamples,
    tailSide,
  };
};

const nearestPolyPoint = (poly: readonly Pt[], tx: number, ty: number): Pt => {
  let best = poly[0];
  let bestD = Number.POSITIVE_INFINITY;

  for (const pt of poly) {
    const d = (pt[0] - tx) ** 2 + (pt[1] - ty) ** 2;

    if (d < bestD) {
      bestD = d;
      best = pt;
    }
  }

  return best;
};

const roundCornerPath = (waypoints: readonly Pt[]): Pt[] => {
  if (waypoints.length <= 2) return [...waypoints];

  const out: Pt[] = [waypoints[0]];

  for (let i = 1; i < waypoints.length - 1; i += 1) {
    const prev = waypoints[i - 1];
    const cur = waypoints[i];
    const next = waypoints[i + 1];
    const dPrev = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    const dNext = Math.hypot(next[0] - cur[0], next[1] - cur[1]);
    const r = Math.min(8, dPrev * 0.35, dNext * 0.35);

    if (r <= 0.5) {
      out.push(cur);
      continue;
    }

    const pIn: Pt = [
      cur[0] + ((prev[0] - cur[0]) / dPrev) * r,
      cur[1] + ((prev[1] - cur[1]) / dPrev) * r,
    ];
    const pOut: Pt = [
      cur[0] + ((next[0] - cur[0]) / dNext) * r,
      cur[1] + ((next[1] - cur[1]) / dNext) * r,
    ];

    for (let s = 0; s <= 4; s += 1) {
      const t = s / 4;
      const omt = 1 - t;

      out.push([
        omt * omt * pIn[0] + 2 * omt * t * cur[0] + t * t * pOut[0],
        omt * omt * pIn[1] + 2 * omt * t * cur[1] + t * t * pOut[1],
      ]);
    }
  }

  const last = waypoints.at(-1);

  if (last) out.push(last);

  return out;
};

const routeTethers = (
  loops: readonly LoopInfo[],
  lines: readonly InkLine[],
  obstacles: readonly InkBox[],
  blockWidth: number,
  lh: number
) => {
  if (loops.length < 2) return [];

  const inTree = new Set<number>([0]);
  const edges: Array<readonly [number, number]> = [];

  while (inTree.size < loops.length) {
    let bestA = -1;
    let bestB = -1;
    let bestD = Number.POSITIVE_INFINITY;

    for (const a of inTree) {
      for (let b = 0; b < loops.length; b += 1) {
        if (inTree.has(b)) continue;

        const d = Math.hypot(
          loops[a].cx - loops[b].cx,
          loops[a].cy - loops[b].cy
        );

        if (d < bestD) {
          bestD = d;
          bestA = a;
          bestB = b;
        }
      }
    }

    if (bestA === -1 || bestB === -1) break;
    inTree.add(bestB);
    edges.push(
      loops[bestA].cy < loops[bestB].cy ||
        (Math.abs(loops[bestA].cy - loops[bestB].cy) <= lh * 0.4 &&
          loops[bestA].cx <= loops[bestB].cx)
        ? [bestA, bestB]
        : [bestB, bestA]
    );
  }

  const interlineY = (upperIdx: number, lowerIdx: number) => {
    const upper = lines[upperIdx];
    const lower = lines[lowerIdx];

    if (upper && lower) return (upper.top + upper.height + lower.top) * 0.5;
    if (lower) return lower.top;

    return upper ? upper.top + upper.height : 0;
  };

  const tethers: Pt[][] = [];

  for (const [ia, ib] of edges) {
    const a = loops[ia];
    const b = loops[ib];
    let waypoints: Pt[];

    if (a.lineIndex === b.lineIndex) {
      const yChannel =
        (lines[a.lineIndex]?.top ?? Math.min(a.minY, b.minY)) -
        Math.max(2, lh * 0.08);
      const pStart = nearestPolyPoint(
        a.pts,
        a.minX + (a.maxX - a.minX) * 0.72,
        yChannel
      );
      const pEnd = nearestPolyPoint(
        b.pts,
        b.minX + (b.maxX - b.minX) * 0.28,
        yChannel
      );

      waypoints = [pStart, [pStart[0], yChannel], [pEnd[0], yChannel], pEnd];
    } else if (b.lineIndex === a.lineIndex + 1) {
      const yMid = interlineY(a.lineIndex, b.lineIndex);
      const aIn = Math.min(8, (a.maxX - a.minX) * 0.25);
      const bIn = Math.min(8, (b.maxX - b.minX) * 0.25);
      const pStart = nearestPolyPoint(
        a.pts,
        clamp(b.cx, a.minX + aIn, a.maxX - aIn),
        yMid
      );
      const pEnd = nearestPolyPoint(
        b.pts,
        clamp(a.cx, b.minX + bIn, b.maxX - bIn),
        yMid
      );

      waypoints = [pStart, [pStart[0], yMid], [pEnd[0], yMid], pEnd];
    } else {
      const gutterPad = Math.max(8, lh * 0.36);
      const leftX = -gutterPad;
      const rightX = blockWidth + gutterPad;
      const useLeft =
        Math.abs(a.minX - leftX) + Math.abs(b.minX - leftX) <=
        Math.abs(rightX - a.maxX) + Math.abs(rightX - b.maxX);
      const xGutter = useLeft ? leftX : rightX;
      const yAboveB = interlineY(b.lineIndex - 1, b.lineIndex);
      const yBelowA = interlineY(a.lineIndex, a.lineIndex + 1);
      const pStart = nearestPolyPoint(a.pts, useLeft ? a.minX : a.maxX, a.cy);
      const pEnd = nearestPolyPoint(
        b.pts,
        b.minX + (b.maxX - b.minX) * (useLeft ? 0.28 : 0.72),
        yAboveB
      );
      const startClear =
        Math.abs(pStart[0] - xGutter) <= gutterPad * 2.5 ||
        !obstacles.some(
          (o) =>
            o.top < pStart[1] &&
            o.top + o.height > pStart[1] &&
            o.left < Math.max(pStart[0], xGutter) &&
            o.left + o.width > Math.min(pStart[0], xGutter)
        );

      waypoints = startClear
        ? [
            pStart,
            [xGutter, pStart[1]],
            [xGutter, yAboveB],
            [pEnd[0], yAboveB],
            pEnd,
          ]
        : [
            pStart,
            [pStart[0], yBelowA],
            [xGutter, yBelowA],
            [xGutter, yAboveB],
            [pEnd[0], yAboveB],
            pEnd,
          ];
    }

    const rounded = roundCornerPath(waypoints);

    if (!rounded.some((pt) => minDistToBoxes(pt[0], pt[1], obstacles) < -0.5)) {
      tethers.push(rounded);
    }
  }

  return tethers;
};

const synthesizeStyledLoop = (
  contour: readonly Pt[],
  sig: HandSignature,
  obstacles: readonly InkBox[],
  targets: readonly InkBox[],
  block: InkMarkBlock,
  strokeRadius: number,
  t0: number
): InkSample[] => {
  const ordered =
    signedArea(contour) >= 0 === sig.cw ? [...contour] : [...contour].reverse();
  const uniform = resampleByArc(ordered, { step: 3.5 }, true, lerpPt);
  const n = uniform.length;
  const cx = uniform.reduce((s, [x]) => s + x, 0) / n;
  const cy = uniform.reduce((s, [, y]) => s + y, 0) / n;
  let startIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;

  for (let i = 0; i < n; i += 1) {
    let diff = Math.abs(
      Math.atan2(uniform[i][1] - cy, uniform[i][0] - cx) - sig.startAngle
    );

    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    if (diff < bestDiff) {
      bestDiff = diff;
      startIdx = i;
    }
  }

  const rotated: Pt[] = Array.from(
    { length: n },
    (_, k) => uniform[(startIdx + k) % n]
  );
  const sign = sig.cw ? 1 : -1;
  const maxObsSafe = strokeRadius + 0.5;
  const out: InkSample[] = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const prev = rotated[(i - 1 + n) % n];
    const cur = rotated[i];
    const next = rotated[(i + 1) % n];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    const u = i / n;
    const maxOut = Math.max(
      0,
      minDistToBoxes(cur[0], cur[1], obstacles) - maxObsSafe
    );
    const maxIn = Math.max(0, minDistToBoxes(cur[0], cur[1], targets) - 0.5);
    const offset = clamp(
      sampleTable(sig.dNormal, u, true) * 0.75,
      -Math.min(2.4, maxIn),
      Math.min(2.6, maxOut)
    );

    out[i] = [
      cur[0] + ((sign * ty) / len) * offset + block.left,
      cur[1] + ((-sign * tx) / len) * offset + block.top,
      sampleTable(sig.pressure, u, true),
      t0 + i * 4,
    ];
  }

  const overshootCount = Math.max(2, Math.round(n * sig.overshootFrac));

  for (let k = 0; k <= overshootCount; k += 1) {
    const src = out[k % n];

    out.push([
      src[0],
      src[1],
      clamp(src[2] * (1 - (k / (overshootCount + 1)) * 0.35), 0.15, 1),
      t0 + (n + k) * 4,
    ]);
  }

  return out;
};

const synthesizeStyledPolyline = (
  path: readonly Pt[],
  sig: HandSignature,
  obstacles: readonly InkBox[],
  block: InkMarkBlock,
  strokeRadius: number,
  pressureScale: number,
  wobbleScale: number,
  t0: number
): InkSample[] => {
  const uniform = resampleByArc(path, { step: 3.5 }, false, lerpPt);
  const n = uniform.length;
  const out: InkSample[] = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const cur = uniform[i];
    const u = i / Math.max(1, n - 1);
    const prev = uniform[Math.max(0, i - 1)];
    const next = uniform[Math.min(n - 1, i + 1)];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    const maxSafe = Math.max(
      0,
      minDistToBoxes(cur[0], cur[1], obstacles) - strokeRadius - 0.5
    );
    const offset = clamp(
      sampleTable(sig.dNormal, u, false) * wobbleScale * Math.sin(u * Math.PI),
      -maxSafe,
      maxSafe
    );

    out[i] = [
      cur[0] + (ty / len) * offset + block.left,
      cur[1] + (-tx / len) * offset + block.top,
      clamp(sampleTable(sig.pressure, u, false) * pressureScale, 0.08, 1),
      t0 + i * 4,
    ];
  }

  return out;
};

export const projectTopologicalBox = ({
  avgLh,
  block,
  blockWidth,
  copy,
  isPureBox,
  mark,
  now,
  obstacles: precomputedObstacles,
  runs,
  savedBox,
  segs,
  words,
}: Readonly<{
  avgLh: number;
  block: InkMarkBlock;
  blockWidth?: number;
  copy?: InkCopy;
  isPureBox: boolean;
  mark: InkMark;
  now: InkLiveBlock;
  obstacles?: readonly InkBox[];
  runs?: readonly InkMatchedRun[];
  savedBox?: InkBox;
  segs: readonly InkLiveSegment[];
  words?: ReadonlyArray<readonly [start: number, end: number]>;
}>): InkFieldReflowResult | undefined => {
  const compound =
    copy && savedBox
      ? detectCompoundCallout(mark, copy, block, savedBox, avgLh)
      : null;

  if (!isPureBox && !compound) return undefined;

  if (segs.length > 24) return undefined;

  const lh =
    segs.reduce((sum, s) => sum + s.line.height, 0) /
      Math.max(1, segs.length) ||
    avgLh ||
    24;
  const targetBoxes = segs.map((s) => s.box);
  const obstacles =
    precomputedObstacles ??
    (runs && words ? collectObstacles(now, runs, segs, words, lh) : []);
  const layoutWidth = blockWidth ?? now.box.width;
  const strokeRadius = mark.brush.size * 0.5;
  const components = partitionTargetComponents(segs, obstacles, lh);

  if (components.length > 8) return undefined;

  const contours: Pt[][] = [];
  const filterPad = Math.max(20, lh * 1.2);

  for (const comp of components) {
    const compSet = new Set(comp);
    const compBoxes = comp.map((s) => s.box);
    const cMinX = Math.min(...compBoxes.map((b) => b.left)) - filterPad;
    const cMinY = Math.min(...compBoxes.map((b) => b.top)) - filterPad;
    const cMaxX =
      Math.max(...compBoxes.map((b) => b.left + b.width)) + filterPad;
    const cMaxY =
      Math.max(...compBoxes.map((b) => b.top + b.height)) + filterPad;
    const nearby = (b: InkBox) =>
      b.left + b.width >= cMinX &&
      b.left <= cMaxX &&
      b.top + b.height >= cMinY &&
      b.top <= cMaxY;
    const compContours = extractBubbleContours(
      compBoxes,
      [
        ...obstacles.filter(nearby),
        ...segs
          .filter((s) => !compSet.has(s) && nearby(s.box))
          .map((s) => s.box),
      ],
      lh,
      strokeRadius
    );

    if (!compContours) return undefined;
    contours.push(...compContours);
  }

  if (contours.length === 0) return undefined;

  const lineMap = new Map<number, InkLine>();

  for (const seg of segs) lineMap.set(Math.round(seg.line.top), seg.line);
  for (const obs of obstacles) {
    const key = Math.round(obs.top);

    if (!lineMap.has(key)) {
      lineMap.set(key, {
        end: 0,
        height: obs.height,
        left: 0,
        top: obs.top,
        width: layoutWidth,
      });
    }
  }

  const sortedLines = [...lineMap.values()].sort((a, b) => a.top - b.top);
  const nearestLineIndex = (cy: number) => {
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;

    for (let i = 0; i < sortedLines.length; i += 1) {
      const d = Math.abs(
        cy - (sortedLines[i].top + sortedLines[i].height * 0.5)
      );

      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }

    return best;
  };

  const loopInfos: LoopInfo[] = contours
    .map((pts) => {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      for (const [x, y] of pts) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }

      const cy = (minY + maxY) * 0.5;

      return {
        cx: (minX + maxX) * 0.5,
        cy,
        lineIndex: nearestLineIndex(cy),
        maxX,
        maxY,
        minX,
        minY,
        pts,
      };
    })
    .sort((a, b) => a.lineIndex - b.lineIndex || a.cx - b.cx);

  const loopSig = extractHandSignature(
    compound ? compound.loopSamples : mark.samples,
    true
  );
  const strokes: InkSample[][] = [];
  let timeCursor = mark.samples[0]?.[3] ?? 0;

  for (const info of loopInfos) {
    const loop = synthesizeStyledLoop(
      info.pts,
      loopSig,
      obstacles,
      targetBoxes,
      block,
      strokeRadius,
      timeCursor
    );

    strokes.push(loop);
    timeCursor += loop.length * 4 + 16;
  }

  for (const path of routeTethers(
    loopInfos,
    sortedLines,
    obstacles,
    layoutWidth,
    lh
  )) {
    const tether = synthesizeStyledPolyline(
      path,
      loopSig,
      obstacles,
      block,
      strokeRadius * 0.5,
      0.22,
      0.35,
      timeCursor
    );

    strokes.push(tether);
    timeCursor += tether.length * 4 + 16;
  }

  const tailLast = compound?.tailSamples.at(-1);

  if (compound && copy && tailLast) {
    const isRight = compound.tailSide === 'right';
    const tailSig = extractHandSignature(compound.tailSamples, false);
    const savedReach = isRight
      ? Math.max(8, tailLast[0] - block.left - copy.width)
      : Math.max(8, -(tailLast[0] - block.left));
    const anchorLoop = isRight
      ? loopInfos.reduce((best, item) => (item.maxX > best.maxX ? item : best))
      : loopInfos.reduce((best, item) => (item.minX < best.minX ? item : best));
    const marginX = isRight ? now.box.width + savedReach : -savedReach;
    const savedAnchorLine = copy.lines[lineOf(copy.lines, block.runs[0].start)];
    const savedDy = savedAnchorLine
      ? tailLast[1] -
        block.top -
        (savedAnchorLine.top + savedAnchorLine.height * 0.5)
      : 0;
    const targetY = anchorLoop.cy + clamp(savedDy, -lh, lh);
    const exitPt = nearestPolyPoint(
      anchorLoop.pts,
      isRight ? anchorLoop.maxX : anchorLoop.minX,
      targetY
    );

    strokes.push(
      synthesizeStyledPolyline(
        roundCornerPath([exitPt, [marginX, targetY]]),
        tailSig,
        obstacles,
        block,
        strokeRadius,
        1,
        0.7,
        timeCursor
      )
    );
  }

  return {
    dx: now.box.left - block.left,
    dy: now.box.top - block.top,
    resynthesized: true,
    strokes,
  };
};

export const reflowMultiBlockInlineMark = ({
  mark,
  matchedBlocks,
  wordsOf,
}: Readonly<{
  mark: InkMark;
  matchedBlocks: ReadonlyArray<
    Readonly<{
      block: InkMarkBlock;
      copy: InkCopy;
      now: InkLiveBlock;
      runs: readonly InkMatchedRun[];
    }>
  >;
  wordsOf: (
    text: string
  ) => ReadonlyArray<readonly [start: number, end: number]>;
}>):
  | Readonly<{
      dx: number;
      dy: number;
      resynthesized?: true;
      strokes?: ReadonlyArray<readonly InkSample[]>;
    }>
  | undefined => {
  const { samples } = mark;

  if (samples.length < 2) return undefined;

  const geom = collectMultiBlockGeometry(matchedBlocks, wordsOf);

  if (!geom) return undefined;

  const {
    allObstacles,
    allSegs,
    avgLh,
    first,
    maxRight,
    originX,
    originY,
    savedBottom,
    savedLeft,
    savedRight,
    savedTop,
  } = geom;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let pathLen = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const [x, y] = samples[i];

    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (i > 0) {
      pathLen += Math.hypot(x - samples[i - 1][0], y - samples[i - 1][1]);
    }
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const firstS = samples[0];
  const lastS = samples.at(-1);

  if (!lastS) return undefined;
  const savedH = Math.max(1, savedBottom - savedTop);

  if (
    height >= 1.6 * avgLh &&
    width <= 0.5 * height &&
    pathLen > 0 &&
    Math.abs(lastS[1] - firstS[1]) >= 0.7 * pathLen
  ) {
    const liveMinY = Math.min(...allSegs.map((s) => s.box.top));
    const liveMaxY = Math.max(...allSegs.map((s) => s.box.top + s.box.height));
    const liveH = Math.max(1, liveMaxY - liveMinY);
    const liveTop = originY + liveMinY;
    const scale = liveH / savedH;

    if (scale >= 0.35 && scale <= 4) {
      const stretched: InkSample[] = samples.map(([x, y, p, t]) => [
        x,
        y < savedTop
          ? liveTop + (y - savedTop)
          : y > savedBottom
            ? liveTop + liveH + (y - savedBottom)
            : liveTop + ((y - savedTop) / savedH) * liveH,
        p,
        t,
      ]);

      return { dx: originX - first.block.left, dy: 0, strokes: [stretched] };
    }
  }

  const diag = Math.hypot(width, height);
  const endGap = Math.hypot(lastS[0] - firstS[0], lastS[1] - firstS[1]);
  const cx = (savedLeft + savedRight) * 0.5;
  const cy = (savedTop + savedBottom) * 0.5;

  if (
    diag <= 0 ||
    endGap > 0.55 * diag ||
    height < 0.65 * savedH ||
    width < 0.65 * (savedRight - savedLeft) ||
    minX >= cx ||
    maxX <= cx ||
    minY >= cy ||
    maxY <= cy
  ) {
    return undefined;
  }

  return projectTopologicalBox({
    avgLh,
    block: first.block,
    blockWidth: maxRight,
    isPureBox: true,
    mark,
    now: first.now,
    obstacles: allObstacles,
    segs: allSegs,
  });
};
