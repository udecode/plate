/**
 * Stroke geometry, Chaikin curve smoothing, and ScribeTokenizer BPE encoding
 * and decoding for PenGPT handwriting synthesis and live style cloning.
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime and ScribeTokenizer
 * (https://github.com/greydanus/pengpt, Copyright 2026 Sam Greydanus,
 * Licensed under the Apache License, Version 2.0).
 */

export type PenPoint = readonly [x: number, y: number];
export type PenStroke = readonly PenPoint[];

export type PenWord = Readonly<{
  maxX: number;
  minX: number;
  strokes: readonly PenStroke[];
  text: string;
}>;

export type PenStyleSample = Readonly<{
  tokenCount: number;
  tokenWords: ReadonlyArray<readonly number[]>;
  words: readonly string[];
}>;

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

const DIR_LOOKUP = new Int8Array(9).fill(-1);

for (const [index, [dx, dy]] of DIRECTIONS.entries()) {
  DIR_LOOKUP[(dx + 1) * 3 + (dy + 1)] = index;
}

const DOWN = 8;
const UP = 9;

export const N_BASE = 10;

const X_HEIGHT = 0.123;
const INK_HEIGHT = 0.22;
const RESAMPLE_SPACING = 0.01;
const SHORT_ONLY_PATTERN = /^[acemnorsuvwxz]+$/;
const DESCENDER_PATTERN = /[gjpqy]/;
const MAX_SAMPLE_TOKENS = 105;

function corners(s: readonly PenPoint[], tol: number): PenPoint[] {
  const keep = new Set<number>([0, s.length - 1]);
  const todo: Array<[number, number]> = [[0, s.length - 1]];

  while (todo.length > 0) {
    const pair = todo.pop();

    if (!pair) break;
    const [i, j] = pair;
    const dx = s[j][0] - s[i][0];
    const dy = s[j][1] - s[i][1];
    const L2 = dx * dx + dy * dy;
    let far = tol;
    let at = -1;

    for (let k = i + 1; k < j; k += 1) {
      const px = s[k][0] - s[i][0];
      const py = s[k][1] - s[i][1];
      const t = L2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / L2)) : 0;
      const ex = px - t * dx;
      const ey = py - t * dy;
      const d = Math.hypot(ex, ey);

      if (d > far) {
        far = d;
        at = k;
      }
    }
    if (at >= 0) {
      todo.push([i, at], [at, j]);
      keep.add(at);
    }
  }

  return [...keep].sort((a, b) => a - b).map((k) => s[k]);
}

function chaikin(
  points: readonly PenPoint[],
  closed = false,
  times = 4
): PenPoint[] {
  let c = [...points];

  for (let n = 0; n < times && c.length > 2; n += 1) {
    const cut: PenPoint[] = [];
    const edges = closed ? c.length : c.length - 1;

    for (let i = 0; i < edges; i += 1) {
      const a = c[i];
      const b = c[(i + 1) % c.length];

      cut.push(
        [0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]],
        [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]
      );
    }
    if (!closed) {
      cut[0] = c[0];
      const last = c.at(-1);
      if (last) cut[cut.length - 1] = last;
    }
    c = cut;
  }

  return closed ? [...c, c[0]] : c;
}

function cumulativeLengths(c: readonly PenPoint[]): number[] {
  const L = [0];

  for (let i = 1; i < c.length; i += 1) {
    L.push(L[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
  }

  return L;
}

function resamplePolyline(
  c: readonly PenPoint[],
  segments: number
): PenPoint[] {
  const L = cumulativeLengths(c);
  const out: PenPoint[] = [];
  const total = L.at(-1) ?? 0;

  for (let k = 0, i = 0; k <= segments; k += 1) {
    const t = (total * k) / segments;

    while (i < c.length - 2 && L[i + 1] < t) i += 1;
    const span = L[i + 1] - L[i];
    const f = span > 0 ? Math.min(1, (t - L[i]) / span) : 0;

    out.push([
      c[i][0] + f * (c[i + 1][0] - c[i][0]),
      c[i][1] + f * (c[i + 1][1] - c[i][1]),
    ]);
  }

  return out;
}

function smoothCurve(s: readonly PenPoint[], grid: number): PenPoint[] {
  const unique = s.filter(
    (q, i) => !i || q[0] !== s[i - 1][0] || q[1] !== s[i - 1][1]
  );

  if (!grid || unique.length < 3) return [...s];

  const c = corners(unique, grid / 2);
  const m = c.length;
  const by = (a: PenPoint, b: PenPoint): PenPoint => [b[0] - a[0], b[1] - a[1]];
  const sharp = (a: PenPoint, b: PenPoint) =>
    a[0] * b[0] + a[1] * b[1] <=
    -0.5 * Math.sqrt((a[0] * a[0] + a[1] * a[1]) * (b[0] * b[0] + b[1] * b[1]));
  const cuts = [0];

  for (let k = 1; k < m - 1; k += 1) {
    if (sharp(by(c[k - 1], c[k]), by(c[k], c[k + 1]))) cuts.push(k);
  }
  cuts.push(m - 1);

  const gap = by(c[0], c[m - 1]);
  const isLoop =
    m > 4 &&
    cuts.length === 2 &&
    Math.hypot(gap[0], gap[1]) < grid &&
    !sharp(by(c[m - 2], c[0]), by(c[0], c[1]));
  const pieces = isLoop
    ? [chaikin(c.slice(0, -1), true)]
    : cuts.slice(1).map((k, i) => chaikin(c.slice(cuts[i], k + 1)));

  const ends: number[] = [];

  for (const piece of pieces) {
    const len = cumulativeLengths(piece);

    ends.push((ends.at(-1) ?? 0) + (len.at(-1) ?? 0));
  }

  const total = ends.at(-1);

  if (!total) return [...s];

  const counts = ends.map((end, i) => {
    const curr = Math.floor((end / total) * (s.length - 1) + 0.5);
    const prev = i
      ? Math.floor((ends[i - 1] / total) * (s.length - 1) + 0.5)
      : 0;

    return Math.max(1, curr - prev);
  });

  while (counts.reduce((sum, v) => sum + v, 0) > s.length - 1) {
    let best = 0;

    for (let i = 1; i < counts.length; i += 1) {
      if (counts[i] > counts[best]) best = i;
    }
    counts[best] -= 1;
  }

  return pieces.flatMap((piece, i) =>
    resamplePolyline(piece, counts[i]).slice(i ? 1 : 0)
  );
}

function strokeSpans(
  flat: Float32Array | Float64Array
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const count = flat.length / 3;

  for (let i = 0, start = -1; i <= count; i += 1) {
    const down = i < count && flat[3 * i + 2] === 1;

    if (down && start < 0) start = i;
    if (!down && start >= 0) {
      out.push([start, i]);
      start = -1;
    }
  }

  return out;
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, Math.ceil(idx));

  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function resampleByDistance(stroke: PenStroke, spacing: number): PenPoint[] {
  if (stroke.length < 2) return [...stroke];

  const lengths = cumulativeLengths(stroke);
  const total = lengths.at(-1) ?? 0;

  if (total <= spacing) return [stroke[0], stroke.at(-1) ?? stroke[0]];

  const count = Math.max(1, Math.round(total / spacing));

  return resamplePolyline(stroke, count);
}

/** Expand ScribeTokenizer BPE merges into cumulative step paths and net deltas. */
export function buildTokenPaths(merges: Int16Array | Int32Array): {
  deltas: ReadonlyArray<readonly [number, number]>;
  paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
} {
  const n = N_BASE + merges.length / 3;
  const rawPaths: Array<Array<readonly [number, number]>> = Array.from(
    { length: n + 4 },
    (_, i) => (i < 8 ? [DIRECTIONS[i]] : [])
  );

  for (let i = 0; i < merges.length; i += 3) {
    rawPaths[merges[i + 2]] = rawPaths[merges[i]].concat(
      rawPaths[merges[i + 1]]
    );
  }

  const paths = rawPaths.map((steps) => {
    let x = 0;
    let y = 0;

    return steps.map(([dx, dy]): readonly [number, number] => {
      x += dx;
      y += dy;

      return [x, y];
    });
  });
  const deltas = paths.map((p) => p.at(-1) ?? ([0, 0] as const));

  return { deltas, paths };
}

/** Decode a word's stroke tokens into smooth Chaikin-curved polylines. */
export function decodeWordTokens(
  tokens: readonly number[],
  text: string,
  paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  deltas: ReadonlyArray<readonly [number, number]>,
  grid: number
): PenWord {
  const flat: number[] = [];
  let x = 0;
  let y = 0;
  let down = false;

  for (const token of tokens) {
    if (token === DOWN) {
      down = true;
      flat.push(x, y, 1);
    } else if (token === UP) {
      if (down) flat.push(x, y, 0);
      down = false;
    } else if (token >= 0 && token < paths.length && paths[token].length > 0) {
      if (down) {
        for (const [dx, dy] of paths[token]) {
          flat.push(x + dx, y + dy, 1);
        }
      }
      x += deltas[token][0];
      y += deltas[token][1];
    }
  }

  const scaled = Float64Array.from(flat, (value, i) =>
    i % 3 === 2 ? value : value * grid
  );
  const raw = scaled.slice();
  const strokes: PenStroke[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;

  for (const [a, b] of strokeSpans(raw)) {
    if (b - a >= 3) {
      for (let i = a + 1; i < b - 1; i += 1) {
        scaled[3 * i] = (raw[3 * i - 3] + raw[3 * i] + raw[3 * i + 3]) / 3;
        scaled[3 * i + 1] =
          (raw[3 * i - 2] + raw[3 * i + 1] + raw[3 * i + 4]) / 3;
      }
    }

    const rawStroke: PenPoint[] = Array.from({ length: b - a }, (_, i) => [
      scaled[3 * (a + i)],
      scaled[3 * (a + i) + 1],
    ]);
    const curved = smoothCurve(rawStroke, grid);

    for (const [px] of curved) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
    }
    if (curved.length > 0) strokes.push(curved);
  }

  return {
    maxX: Number.isFinite(maxX) ? maxX : 0,
    minX: Number.isFinite(minX) ? minX : 0,
    strokes,
    text,
  };
}

/**
 * Encode one normalized word (array of strokes in model coordinates where
 * baseline y = 0 and x-height ~ 0.123) into ScribeTokenizer BPE tokens.
 */
export function encodeNormalizedWordTokens(
  strokes: readonly PenStroke[],
  grid: number,
  merges: ArrayLike<number>
): number[] {
  const base: number[] = [];
  let cx = 0;
  let cy = 0;

  const walkTo = (tx: number, ty: number) => {
    const dx = tx - cx;
    const dy = ty - cy;
    const steps = Math.max(Math.abs(dx), Math.abs(dy));

    if (steps === 0) return;

    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const long = steps;
    const short = Math.min(absX, absY);
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    const minor = (k: number) =>
      -Math.floor((long - 2 * k * short) / (2 * long));

    for (let i = 0; i < steps; i += 1) {
      const dm = minor(i + 1) - minor(i);
      const ux = absX === long ? sx : sx * dm;
      const uy = absY === long ? sy : sy * dm;
      const dir = DIR_LOOKUP[(ux + 1) * 3 + (uy + 1)];

      if (dir >= 0) base.push(dir);
    }
    cx = tx;
    cy = ty;
  };

  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    for (const [index, [x, y]] of stroke.entries()) {
      const gx = Math.round(x / grid);
      const gy = Math.round(y / grid);

      walkTo(gx, gy);
      if (index === 0) base.push(DOWN);
    }
    base.push(UP);
  }

  if (base.length === 0 || merges.length === 0) return base;

  let tokens = base;

  for (let m = 0; m < merges.length; m += 3) {
    const a = merges[m];
    const b = merges[m + 1];
    const merged = merges[m + 2];
    let hit = false;

    for (let i = 0; i < tokens.length - 1; i += 1) {
      if (tokens[i] === a && tokens[i + 1] === b) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;

    const next: number[] = [];

    for (let i = 0; i < tokens.length; i += 1) {
      if (i < tokens.length - 1 && tokens[i] === a && tokens[i + 1] === b) {
        next.push(merged);
        i += 1;
      } else {
        next.push(tokens[i]);
      }
    }
    tokens = next;
  }

  return tokens;
}

/**
 * Segment user-drawn pen strokes to match 1..3 prompt words, normalize them
 * onto PenGPT's baseline/x-height scale, and BPE-encode them for zero-server
 * in-context handwriting style cloning.
 */
export function encodeSampleWords(
  rawStrokes: readonly PenStroke[],
  promptText: string,
  grid: number,
  merges: ArrayLike<number>
): PenStyleSample | null {
  const strokes = rawStrokes.filter((stroke) => stroke.length >= 2);
  const words = promptText.trim().split(/\s+/).filter(Boolean).slice(0, 3);

  if (strokes.length === 0 || words.length === 0) return null;

  const boxes = strokes.map((stroke) => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const [x, y] of stroke) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    return { maxX, maxY, minX, minY, stroke };
  });

  // Group horizontally overlapping strokes into connected clusters (letters/ligatures),
  // then split across the largest horizontal gaps to match the prompt words.
  const sorted = [...boxes].sort((a, b) => a.minX - b.minX);
  const clusters: Array<{
    maxX: number;
    minX: number;
    strokes: PenStroke[];
  }> = [];

  for (const item of sorted) {
    const prev = clusters.at(-1);

    if (prev && item.minX <= prev.maxX + 2) {
      prev.maxX = Math.max(prev.maxX, item.maxX);
      prev.strokes.push(item.stroke);
    } else {
      clusters.push({
        maxX: item.maxX,
        minX: item.minX,
        strokes: [item.stroke],
      });
    }
  }

  let buckets: PenStroke[][];
  let matchedWords: string[];

  if (words.length === 1 || clusters.length < words.length) {
    buckets = [sorted.map((item) => item.stroke)];
    matchedWords = [words[0]];
  } else {
    const gaps = clusters.slice(1).map((cluster, index) => ({
      gap: cluster.minX - clusters[index].maxX,
      splitAfter: index,
    }));

    const cuts = gaps
      .sort((a, b) => b.gap - a.gap)
      .slice(0, words.length - 1)
      .map((entry) => entry.splitAfter)
      .sort((a, b) => a - b);

    buckets = [];
    let from = 0;

    for (const cut of cuts) {
      buckets.push(
        clusters.slice(from, cut + 1).flatMap((cluster) => cluster.strokes)
      );
      from = cut + 1;
    }
    buckets.push(clusters.slice(from).flatMap((cluster) => cluster.strokes));
    matchedWords = words;
  }

  const allShort = matchedWords.every((word) => {
    const letters = word.replace(/[^a-zA-Z]/g, '');

    return SHORT_ONLY_PATTERN.test(letters);
  });

  const bucketSpans = buckets
    .map((bucket) => {
      const ys = bucket.flatMap((stroke) => stroke.map(([, y]) => y));

      return quantile(ys, 0.95) - quantile(ys, 0.05);
    })
    .filter((span) => span > 1);

  if (bucketSpans.length === 0) return null;

  const medianSpan = quantile(bucketSpans, 0.5);
  const scale = (allShort ? X_HEIGHT : INK_HEIGHT) / Math.max(medianSpan, 1e-6);

  const chosenWords: string[] = [];
  const chosenTokens: number[][] = [];
  let tokenCount = 0;

  for (const [index, bucket] of buckets.entries()) {
    const wordText = matchedWords[index];
    const ys = bucket.flatMap((stroke) => stroke.map(([, y]) => y));
    const hasDescender = DESCENDER_PATTERN.test(wordText);
    const y0 = quantile(ys, hasDescender ? 0.78 : 0.92);
    const x0 = bucket[0][0][0];

    const normalized = bucket.map((stroke) =>
      resampleByDistance(
        stroke.map(([x, y]): PenPoint => [(x - x0) * scale, (y - y0) * scale]),
        RESAMPLE_SPACING
      )
    );
    const tokens = encodeNormalizedWordTokens(normalized, grid, merges);

    if (tokens.length === 0) continue;
    if (
      chosenWords.length > 0 &&
      tokenCount + tokens.length + 2 > MAX_SAMPLE_TOKENS
    ) {
      break;
    }

    const capped =
      tokens.length > MAX_SAMPLE_TOKENS - 2
        ? tokens.slice(0, MAX_SAMPLE_TOKENS - 2)
        : tokens;

    chosenWords.push(wordText);
    chosenTokens.push(capped);
    tokenCount += capped.length + 2;
  }

  if (chosenWords.length === 0) return null;

  return {
    tokenCount,
    tokenWords: chosenTokens,
    words: chosenWords,
  };
}
