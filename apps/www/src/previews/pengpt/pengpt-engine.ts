/**
 * Client-side PenGPT handwriting synthesis engine (6 MB Apache-2.0 model).
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime and ScribeTokenizer
 * (https://github.com/greydanus/pengpt, Copyright 2026 Sam Greydanus,
 * Licensed under the Apache License, Version 2.0).
 *
 * Modifications for Plate Ink:
 * - Ported to strict TypeScript without DOM dependencies so it runs in both
 *   Web Workers and headless unit tests.
 * - Added client-side live stroke normalization, word segmentation, and
 *   ScribeTokenizer BPE encoding so users can clone their own handwriting
 *   directly from strokes drawn on `platejs/ink` without a server or photo.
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

export type PenWriteOptions = Readonly<{
  nAtATime?: number;
  sample?: PenStyleSample | null;
  seed?: number;
  temperature?: number;
  text: string;
  topK?: number | null;
  writer?: string;
}>;

type NpyScalarData =
  | Float32Array
  | Float64Array
  | Int16Array
  | Int32Array
  | Int8Array
  | Uint8Array;

export type NpyArray =
  | Readonly<{ data: readonly string[]; shape: readonly number[] }>
  | Readonly<{ data: NpyScalarData; shape: readonly number[] }>;

type QuantizedMatrix = {
  c: number;
  p?: number;
  q?: Int8Array;
  r: number;
  s: Float32Array;
  sp?: number;
};

type LayerWeights = Readonly<{
  attnKv: QuantizedMatrix;
  attnKNorm: Float32Array;
  attnProj: QuantizedMatrix;
  attnQ: QuantizedMatrix;
  attnQNorm: Float32Array;
  crossKv: QuantizedMatrix;
  crossKNorm: Float32Array;
  crossProj: QuantizedMatrix;
  crossQ: QuantizedMatrix;
  crossQNorm: Float32Array;
  fc: QuantizedMatrix;
  fcOut: QuantizedMatrix;
}>;

type SimdExports = Readonly<{
  matvec: (
    q: number,
    s: number,
    x: number,
    out: number,
    r: number,
    c: number
  ) => void;
  memory: WebAssembly.Memory;
}>;

type PenMeta = Readonly<{
  bands?: number;
  block_size: number;
  format?: number;
  grid: number;
  hint?: number;
  label_drop?: number;
  max_seq_length: number;
  max_text_length: number;
  n_head: number;
  n_layer: number;
  pen_rotary?: boolean;
  text_end?: boolean;
  vector?: number;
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
const N_BASE = 10;
const EPS = 1.1920929e-7;
const FORMAT = 2;

const X_HEIGHT = 0.123;
const INK_HEIGHT = 0.22;
const RESAMPLE_SPACING = 0.01;
const SHORT_ONLY_PATTERN = /^[acemnorsuvwxz]+$/;
const DESCENDER_PATTERN = /[gjpqy]/;
const MAX_SAMPLE_TOKENS = 105;

// 37-line WebAssembly SIMD int8*f32 matvec kernel from greydanus/pengpt/web/matvec.wat (Apache-2.0).
const MATVEC_WASM_BASE64 =
  'AGFzbQEAAAABCgFgBn9/f39/fwADAgEABQMBAAEHEwIGbWVtb3J5AgAGbWF0dmVjAAAKoQIBngIDBH8DewF9IAVBeHEhCAJAA0AgBiAETw0B/QwAAAAAAAAAAAAAAAAAAAAAIQr9DAAAAAAAAAAAAAAAAAAAAAAhC0EAIQcCQANAIAcgCE8NASAAIAdq/QEDACEMIAIgB0ECdGohCSAKIAz9pwH9+gEgCf0ABAD95gH95AEhCiALIAz9qAH9+gEgCf0ABBD95gH95AEhCyAHQQhqIQcMAAsLIAogC/3kASEKIAr9HwAgCv0fAZIgCv0fAiAK/R8DkpIhDQJAA0AgByAFTw0BIA0gACAHaiwAALIgAiAHQQJ0aioCAJSSIQ0gB0EBaiEHDAALCyADIAZBAnRqIA0gASAGQQJ0aioCAJQ4AgAgACAFaiEAIAZBAWohBgwACwsL';

const WASM_X_OFFSET = 0;
const WASM_OUT_OFFSET = 1 << 15;

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);

  copy.set(bytes);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));

  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function parseNpy(bytes: Uint8Array): NpyArray {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = bytes[6] === 1 ? 10 : 12;
  const headerLen =
    bytes[6] === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const head = textDecoder.decode(bytes.subarray(start, start + headerLen));
  const descrMatch = head.match(/'descr': '([^']+)'/);
  const shapeMatch = head.match(/'shape': \(([^)]*)\)/);

  if (!descrMatch || !shapeMatch) {
    throw new Error('Malformed .npy header inside PenGPT archive');
  }

  const descr = descrMatch[1];
  const shape = shapeMatch[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number);
  const raw = bytes.slice(start + headerLen).buffer;

  if (descr[1] === 'U') {
    const stride = Number(descr.slice(2));
    const codePoints = new Uint32Array(raw);
    const data: string[] = [];

    for (let i = 0; i < codePoints.length; i += stride) {
      const chars: number[] = [];

      for (let j = 0; j < stride; j++) {
        const cp = codePoints[i + j];

        if (cp !== 0) chars.push(cp);
      }
      data.push(String.fromCodePoint(...chars));
    }

    return { data, shape };
  }

  let data: NpyScalarData;

  switch (descr) {
    case '|i1': {
      data = new Int8Array(raw);
      break;
    }
    case '|u1': {
      data = new Uint8Array(raw);
      break;
    }
    case '<i2': {
      data = new Int16Array(raw);
      break;
    }
    case '<i4': {
      data = new Int32Array(raw);
      break;
    }
    case '<i8': {
      data = Int32Array.from(new BigInt64Array(raw), Number);
      break;
    }
    case '<f4': {
      data = new Float32Array(raw);
      break;
    }
    case '<f8': {
      data = new Float64Array(raw);
      break;
    }
    default: {
      throw new Error(`Unsupported .npy dtype: ${descr}`);
    }
  }

  return { data, shape };
}

function zipDirectory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;

  while (end >= 0 && view.getUint32(end, true) !== 0x06_05_4b_50) end -= 1;
  if (end < 0) throw new Error('Invalid .npz archive (missing EOCD record)');

  return {
    at: view.getUint32(end + 16, true),
    count: view.getUint16(end + 10, true),
    size: view.getUint32(end + 12, true),
  };
}

/** Parse a compressed or stored `.npz` model buffer into typed arrays. */
export async function parseNpz(
  buffer: ArrayBuffer
): Promise<Record<string, NpyArray>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dir = zipDirectory(bytes);
  const dirBytes = bytes.subarray(dir.at);
  const dirView = new DataView(
    dirBytes.buffer,
    dirBytes.byteOffset,
    dirBytes.byteLength
  );

  const entries: Array<{
    at: number;
    method: number;
    name: string;
    size: number;
  }> = [];

  for (let p = 0, remaining = dir.count; remaining > 0; remaining -= 1) {
    const nameLen = dirView.getUint16(p + 28, true);
    const extraLen = dirView.getUint16(p + 30, true);
    const commentLen = dirView.getUint16(p + 32, true);
    const name = textDecoder
      .decode(dirBytes.subarray(p + 46, p + 46 + nameLen))
      .replace(/\.npy$/, '');

    entries.push({
      at: dirView.getUint32(p + 42, true),
      method: dirView.getUint16(p + 10, true),
      name,
      size: dirView.getUint32(p + 20, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  const out: Record<string, NpyArray> = {};

  for (const entry of entries) {
    const localNameLen = view.getUint16(entry.at + 26, true);
    const localExtraLen = view.getUint16(entry.at + 28, true);
    const from = entry.at + 30 + localNameLen + localExtraLen;
    const body = bytes.subarray(from, from + entry.size);
    const key = entry.name.split('/').pop() ?? entry.name;

    out[key] = parseNpy(entry.method ? await inflateRaw(body) : body);
  }

  return out;
}

function matvecJs(W: QuantizedMatrix, x: Float32Array): Float32Array {
  const { q } = W;

  if (!q) throw new Error('Matrix moved to WASM memory without active SIMD');

  const { c, r, s } = W;
  const out = new Float32Array(r);
  const c4 = c & ~3;

  for (let i = 0, o = 0; i < r; i += 1, o += c) {
    let a = 0;
    let b = 0;
    let d = 0;
    let e = 0;
    let j = 0;

    for (; j < c4; j += 4) {
      a += q[o + j] * x[j];
      b += q[o + j + 1] * x[j + 1];
      d += q[o + j + 2] * x[j + 2];
      e += q[o + j + 3] * x[j + 3];
    }
    for (; j < c; j += 1) a += q[o + j] * x[j];
    out[i] = (a + b + d + e) * s[i];
  }

  return out;
}

function rms(x: Float32Array, from = 0, n = x.length - from): Float32Array {
  let ss = 0;

  for (let i = from; i < from + n; i += 1) ss += x[i] * x[i];
  const k = 1 / Math.sqrt(ss / n + EPS);
  const out = new Float32Array(n);

  for (let i = 0; i < n; i += 1) out[i] = x[from + i] * k;

  return out;
}

function headnorm(
  x: Float32Array,
  weight: Float32Array,
  heads: number
): Float32Array {
  const hd = weight.length;

  for (let h = 0; h < heads; h += 1) {
    let ss = 0;

    for (let d = 0; d < hd; d += 1) {
      const value = x[h * hd + d];

      ss += value * value;
    }

    const k = 1 / Math.sqrt(ss / hd + EPS);

    for (let d = 0; d < hd; d += 1) x[h * hd + d] *= k * weight[d];
  }

  return x;
}

function rotate(
  x: Float32Array,
  cos: Float32Array,
  sin: Float32Array,
  heads: number
): void {
  const half = cos.length;

  for (let h = 0; h < heads; h += 1) {
    for (let d = 0, o = 2 * h * half; d < half; d += 1) {
      const a = x[o + d];
      const b = x[o + d + half];

      x[o + d] = a * cos[d] + b * sin[d];
      x[o + d + half] = b * cos[d] - a * sin[d];
    }
  }
}

function attend(
  q: Float32Array,
  K: Float32Array,
  V: Float32Array,
  n: number,
  heads: number
): Float32Array {
  const C = q.length;
  const hd = C / heads;
  const out = new Float32Array(C);
  const p = new Float32Array(n);
  const scale = hd ** -0.5;

  for (let h = 0; h < heads; h += 1) {
    const o = h * hd;
    let top = Number.NEGATIVE_INFINITY;
    let total = 0;

    for (let j = 0; j < n; j += 1) {
      let a = 0;

      for (let d = 0, at = j * C + o; d < hd; d += 1) a += K[at + d] * q[o + d];
      p[j] = a * scale;
      if (p[j] > top) top = p[j];
    }
    for (let j = 0; j < n; j += 1) {
      p[j] = Math.exp(p[j] - top);
      total += p[j];
    }
    for (let j = 0; j < n; j += 1) {
      const w = p[j] / total;

      for (let d = 0, at = j * C + o; d < hd; d += 1) {
        out[o + d] += w * V[at + d];
      }
    }
  }

  return out;
}

function addInPlace(x: Float32Array, y: Float32Array): void {
  for (let i = 0; i < x.length; i += 1) x[i] += y[i];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;

  return () => {
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function yieldTurn(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const channel = new MessageChannel();

      channel.port1.addEventListener(
        'message',
        () => {
          channel.port1.close();
          resolve();
        },
        { once: true }
      );
      channel.port1.start();
      channel.port2.postMessage(0);
    });
  }

  return Promise.resolve();
}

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
      cut[cut.length - 1] = c[c.length - 1];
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

function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

  return bytes;
}

function asFloat32(entry: NpyArray, key: string): Float32Array {
  if (!(entry.data instanceof Float32Array)) {
    throw new Error(`Expected Float32Array for weight ${key}`);
  }

  return entry.data;
}

function asInt8(entry: NpyArray, key: string): Int8Array {
  if (!(entry.data instanceof Int8Array)) {
    throw new Error(`Expected Int8Array for weight ${key}`);
  }

  return entry.data;
}

/**
 * Pure TypeScript / WebAssembly SIMD PenGPT handwriting synthesizer.
 */
export class PenEngine {
  readonly bands: number;
  readonly blockSize: number;
  readonly C: number;
  readonly deltas: ReadonlyArray<readonly [number, number]>;
  readonly fast: boolean;
  readonly grid: number;
  readonly hd: number;
  readonly hint: number;
  readonly labelDrop: number;
  readonly maxSeqLength: number;
  readonly maxTextLength: number;
  readonly merges: Int16Array | Int32Array;
  readonly nHead: number;
  readonly nLayer: number;
  readonly paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  readonly penRotary: boolean;
  readonly textEnd: boolean;
  readonly writers: readonly string[];

  private readonly BOS: number;
  private readonly END: number;
  private readonly PAD: number;
  private readonly WORD: number;
  private readonly ctxEmb: QuantizedMatrix;
  private readonly ctxPosEmb: QuantizedMatrix;
  private readonly freq: Float32Array;
  private readonly headWeight: QuantizedMatrix;
  private readonly inv: Float32Array;
  private readonly layers: readonly LayerWeights[];
  private readonly matrices: QuantizedMatrix[];
  private readonly penFreq: Float32Array;
  private readonly penPosProj: QuantizedMatrix | null;
  private readonly residScale: Float32Array;
  private readonly seqFreq: Float32Array;
  private simd: SimdExports | null = null;
  private readonly tokEmb: QuantizedMatrix;
  private readonly writerEmb: QuantizedMatrix;
  private readonly x0Scale: Float32Array;

  static async fromBuffer(buffer: ArrayBuffer): Promise<PenEngine> {
    const tensors = await parseNpz(buffer);
    const engine = new PenEngine(tensors);

    await engine.tryAccelerate();

    return engine;
  }

  constructor(z: Record<string, NpyArray>) {
    const metaRaw = z.meta?.data[0];

    if (typeof metaRaw !== 'string') {
      throw new Error('PenGPT model archive is missing meta JSON');
    }

    const meta = JSON.parse(metaRaw) as PenMeta;
    const format = meta.format ?? 1;

    if (format > FORMAT) {
      throw new Error(
        `Model format ${format} is newer than supported format ${FORMAT}`
      );
    }

    const matrices: QuantizedMatrix[] = [];
    const quantMap = new Map<string, QuantizedMatrix>();
    const vecMap = new Map<string, Float32Array>();

    for (const [key, entry] of Object.entries(z)) {
      if (
        key === 'meta' ||
        key === 'merges' ||
        key === 'writers' ||
        key.endsWith('.scale')
      ) {
        continue;
      }
      if (entry.shape.length === 2) {
        const scaleEntry = z[`${key}.scale`];

        if (!scaleEntry) {
          throw new Error(`Missing scale tensor for ${key}`);
        }
        const matrix: QuantizedMatrix = {
          c: entry.shape[1],
          q: asInt8(entry, key),
          r: entry.shape[0],
          s: asFloat32(scaleEntry, `${key}.scale`),
        };

        quantMap.set(key, matrix);
        matrices.push(matrix);
      } else {
        vecMap.set(key, asFloat32(entry, key));
      }
    }

    const needMatrix = (key: string): QuantizedMatrix => {
      const found = quantMap.get(key);

      if (!found) throw new Error(`Missing matrix weight: ${key}`);

      return found;
    };
    const needVec = (key: string): Float32Array => {
      const found = vecMap.get(key);

      if (!found) throw new Error(`Missing vector weight: ${key}`);

      return found;
    };

    const writersEntry = z.writers;

    if (!writersEntry || !Array.isArray(writersEntry.data)) {
      throw new Error('Missing writers string table');
    }
    this.writers = writersEntry.data as readonly string[];

    const mergesData = z.merges?.data;

    if (
      !(mergesData instanceof Int16Array) &&
      !(mergesData instanceof Int32Array)
    ) {
      throw new Error('Missing integer merges table');
    }
    this.merges = mergesData;

    this.bands = meta.bands ?? 0;
    this.blockSize = meta.block_size;
    this.grid = meta.grid;
    this.hint = meta.hint ?? 0;
    this.labelDrop = meta.label_drop ?? 0;
    this.maxSeqLength = meta.max_seq_length;
    this.maxTextLength = meta.max_text_length;
    this.nHead = meta.n_head;
    this.nLayer = meta.n_layer;
    this.penRotary = Boolean(meta.pen_rotary);
    this.textEnd = Boolean(meta.text_end);

    const n = N_BASE + mergesData.length / 3;

    this.PAD = n;
    this.END = n + 1;
    this.WORD = n + 2;
    this.BOS = n + 3;

    const rawPaths: Array<Array<readonly [number, number]>> = Array.from(
      { length: n + 4 },
      (_, i) => (i < 8 ? [DIRECTIONS[i]] : [])
    );

    for (let i = 0; i < mergesData.length; i += 3) {
      rawPaths[mergesData[i + 2]] = rawPaths[mergesData[i]].concat(
        rawPaths[mergesData[i + 1]]
      );
    }

    this.paths = rawPaths.map((steps) => {
      let x = 0;
      let y = 0;

      return steps.map(([dx, dy]): readonly [number, number] => {
        x += dx;
        y += dy;

        return [x, y];
      });
    });
    this.deltas = this.paths.map((p) => p.at(-1) ?? [0, 0]);

    this.matrices = matrices;
    this.tokEmb = needMatrix('tok_emb.weight');
    this.writerEmb = needMatrix('writer_emb.weight');
    this.ctxEmb = needMatrix('ctx_emb.weight');
    this.ctxPosEmb = needMatrix('ctx_pos_emb.weight');
    this.headWeight = needMatrix('head.weight');
    this.penPosProj = quantMap.get('pen_pos_proj.weight') ?? null;
    this.residScale = needVec('resid_scale');
    this.x0Scale = needVec('x0_scale');

    this.C = this.tokEmb.c;
    this.hd = this.C / this.nHead;

    const half = this.hd / 2;
    const nq = this.hd >> 2;
    const mq = (half - nq) >> 1;

    this.freq = Float32Array.from(
      { length: this.bands },
      (_, k) => Math.PI / 2 ** (k + 1)
    );
    this.inv = Float32Array.from(
      { length: half },
      (_, d) => 10_000 ** -((2 * d) / this.hd)
    );
    this.seqFreq = Float32Array.from(
      { length: nq },
      (_, k) => 10_000 ** -(k / nq)
    );
    this.penFreq = Float32Array.from(
      { length: mq },
      (_, k) => (2 * Math.PI) / (4 * 128 ** (k / Math.max(mq - 1, 1)))
    );

    this.layers = Array.from({ length: this.nLayer }, (_, i): LayerWeights => {
      const p = `blocks.${i}.`;

      return {
        attnKNorm: needVec(`${p}attn.k_norm.weight`),
        attnKv: needMatrix(`${p}attn.kv.weight`),
        attnProj: needMatrix(`${p}attn.proj.weight`),
        attnQ: needMatrix(`${p}attn.q.weight`),
        attnQNorm: needVec(`${p}attn.q_norm.weight`),
        crossKNorm: needVec(`${p}cross_attn.k_norm.weight`),
        crossKv: needMatrix(`${p}cross_attn.kv.weight`),
        crossProj: needMatrix(`${p}cross_attn.proj.weight`),
        crossQ: needMatrix(`${p}cross_attn.q.weight`),
        crossQNorm: needVec(`${p}cross_attn.q_norm.weight`),
        fc: needMatrix(`${p}fc.weight`),
        fcOut: needMatrix(`${p}fc_out.weight`),
      };
    });

    this.fast = false;
  }

  private async tryAccelerate(): Promise<void> {
    if (typeof WebAssembly === 'undefined') return;

    try {
      const wasmBytes = decodeBase64Bytes(MATVEC_WASM_BASE64);
      const { instance } = await WebAssembly.instantiate(wasmBytes);
      const exports = instance.exports as unknown as SimdExports;
      const need = this.matrices.reduce(
        (sum, W) => sum + (W.q?.length ?? 0) + 4 * W.r + 8,
        0
      );
      let p = exports.memory.buffer.byteLength;

      exports.memory.grow(Math.ceil(need / 65_536));
      const bytes = new Int8Array(exports.memory.buffer);
      const floats = new Float32Array(exports.memory.buffer);

      for (const W of this.matrices) {
        if (!W.q) continue;
        W.p = p;
        bytes.set(W.q, p);
        W.sp = (p + W.q.length + 3) & ~3;
        floats.set(W.s, W.sp >> 2);
        p = W.sp + 4 * W.r;
        delete W.q;
      }
      this.simd = exports;
      (this as { fast: boolean }).fast = true;
    } catch {
      this.simd = null;
    }
  }

  private matvec(W: QuantizedMatrix, x: Float32Array): Float32Array {
    if (this.simd && W.p !== undefined && W.sp !== undefined) {
      const floats = new Float32Array(this.simd.memory.buffer);

      floats.set(x, WASM_X_OFFSET);
      this.simd.matvec(W.p, W.sp, WASM_X_OFFSET, WASM_OUT_OFFSET, W.r, W.c);

      return floats.slice(WASM_OUT_OFFSET >> 2, (WASM_OUT_OFFSET >> 2) + W.r);
    }

    return matvecJs(W, x);
  }

  private row(W: QuantizedMatrix, i: number): Float32Array {
    const q = W.q
      ? W.q.subarray(i * W.c, (i + 1) * W.c)
      : new Int8Array(
          (this.simd as SimdExports).memory.buffer,
          (W.p as number) + i * W.c,
          W.c
        );
    const out = new Float32Array(W.c);
    const scale = W.s[i];

    for (let j = 0; j < W.c; j += 1) out[j] = q[j] * scale;

    return out;
  }

  private styleVector(writer: string): Float32Array {
    const idx = this.writers.indexOf(writer);

    return this.row(this.writerEmb, Math.max(idx, 0));
  }

  private rotary(
    t: number,
    px: number,
    py: number
  ): [Float32Array, Float32Array] {
    const half = this.hd / 2;
    const cos = new Float32Array(half);
    const sin = new Float32Array(half);
    const nq = this.seqFreq.length;
    const mq = this.penFreq.length;

    for (let d = 0; d < half; d += 1) {
      const angle = this.penRotary
        ? d < nq
          ? t * this.seqFreq[d]
          : d < nq + mq
            ? px * this.penFreq[d - nq]
            : py * this.penFreq[d - nq - mq]
        : t * this.inv[d];

      cos[d] = Math.cos(angle);
      sin[d] = Math.sin(angle);
    }

    return [cos, sin];
  }

  private buildContext(text: string, styleVec: Float32Array) {
    const { C } = this;
    const H = this.nHead;
    const rows: Float32Array[] = [rms(styleVec)];
    const bytes = textEncoder.encode(text);
    const limit = this.maxTextLength - 4 * (this.hint ? 1 : 0);
    const ids: number[] = [];

    for (let i = 0; i < Math.min(bytes.length, limit); i += 1) {
      ids.push(bytes[i] + 1);
    }
    if (this.textEnd) ids.push(257);

    for (const [k, id] of ids.entries()) {
      const e = this.row(this.ctxEmb, id);

      addInPlace(e, this.row(this.ctxPosEmb, k));
      rows.push(rms(e));
    }

    return this.layers.map((layer) => {
      const K = new Float32Array(rows.length * C);
      const V = new Float32Array(rows.length * C);

      for (const [j, c] of rows.entries()) {
        const kv = this.matvec(layer.crossKv, c);

        K.set(headnorm(kv.subarray(0, C), layer.crossKNorm, H), j * C);
        V.set(kv.subarray(C), j * C);
      }

      return { K, V, n: rows.length };
    });
  }

  private generateTokens(
    text: string,
    writer: string,
    prefix: ReadonlyArray<readonly number[]>,
    temperature: number,
    topK: number | null,
    rng: () => number
  ): number[][] {
    const { C } = this;
    const H = this.nHead;
    const styleVec = this.styleVector(writer);
    const seq: number[] = [this.BOS];

    for (const wordTokens of prefix) {
      for (const token of wordTokens) seq.push(token);
      seq.push(this.WORD, this.WORD);
    }

    const given = seq.length;
    const maxLen = Math.min(this.maxSeqLength, this.blockSize);
    const cross = this.buildContext(text, styleVec);
    const K = this.layers.map(() => new Float32Array(maxLen * C));
    const V = this.layers.map(() => new Float32Array(maxLen * C));
    const feats = new Float32Array(4 * this.bands);
    const generated: number[] = [];
    let px = 0;
    let py = 0;

    for (let t = 0; t < maxLen - 1; t += 1) {
      const token = seq[t];

      px += this.deltas[token][0];
      py += this.deltas[token][1];

      const e = this.row(this.tokEmb, token);

      if (this.bands > 0 && this.penPosProj) {
        const B = this.bands;

        for (let k = 0; k < B; k += 1) {
          feats[k] = Math.sin(px * this.freq[k]);
          feats[B + k] = Math.cos(px * this.freq[k]);
          feats[2 * B + k] = Math.sin(py * this.freq[k]);
          feats[3 * B + k] = Math.cos(py * this.freq[k]);
        }
        addInPlace(e, this.matvec(this.penPosProj, feats));
      }

      const x0 = rms(e);
      const [cos, sin] = this.rotary(t, px, py);
      const x = x0.slice();

      for (let i = 0; i < this.nLayer; i += 1) {
        const layer = this.layers[i];
        const a0 = this.residScale[i];
        const b0 = this.x0Scale[i];

        for (let d = 0; d < C; d += 1) x[d] = a0 * x[d] + b0 * x0[d];

        const a = rms(x);
        const kv = this.matvec(layer.attnKv, a);
        const q = headnorm(this.matvec(layer.attnQ, a), layer.attnQNorm, H);
        const k = headnorm(kv.subarray(0, C), layer.attnKNorm, H);

        rotate(q, cos, sin, H);
        rotate(k, cos, sin, H);
        K[i].set(k, t * C);
        V[i].set(kv.subarray(C), t * C);
        addInPlace(
          x,
          this.matvec(layer.attnProj, attend(q, K[i], V[i], t + 1, H))
        );

        const cq = headnorm(
          this.matvec(layer.crossQ, rms(x)),
          layer.crossQNorm,
          H
        );
        const told = cross[i];

        addInPlace(
          x,
          this.matvec(layer.crossProj, attend(cq, told.K, told.V, told.n, H))
        );

        const h = this.matvec(layer.fc, rms(x));

        for (let d = 0; d < h.length; d += 1) {
          const relu = h[d] > 0 ? h[d] : 0;

          h[d] = relu * relu;
        }
        addInPlace(x, this.matvec(layer.fcOut, h));
      }

      if (t < given - 1) continue;

      const logits = this.matvec(this.headWeight, rms(x));
      let top = Number.NEGATIVE_INFINITY;

      for (let i = 0; i < logits.length; i += 1) {
        const capped = 15 * Math.tanh(logits[i] / 15);

        logits[i] = capped;
        if (capped > top) top = capped;
      }

      let next = 0;

      if (temperature > 0) {
        const floor = topK
          ? Float32Array.from(logits).sort()[logits.length - topK]
          : Number.NEGATIVE_INFINITY;
        let scaledTop = Number.NEGATIVE_INFINITY;
        let total = 0;

        for (let i = 0; i < logits.length; i += 1) {
          const val =
            logits[i] < floor
              ? Number.NEGATIVE_INFINITY
              : logits[i] / temperature;

          logits[i] = val;
          if (val > scaledTop) scaledTop = val;
        }
        for (let i = 0; i < logits.length; i += 1) {
          logits[i] = Math.exp(logits[i] - scaledTop);
          total += logits[i];
        }
        let u = rng() * total;

        while (next < logits.length - 1 && (u -= logits[next]) >= 0) next += 1;
      } else {
        for (let i = 1; i < logits.length; i += 1) {
          if (logits[i] > logits[next]) next = i;
        }
      }

      seq.push(next);
      generated.push(next);
      if (next === this.END) break;
    }

    const done = generated.at(-1) === this.END;
    const words: number[][] = [[]];

    for (const token of done ? generated.slice(0, -1) : generated) {
      if (token === this.WORD) words.push([]);
      else words.at(-1)?.push(token);
    }

    const nonEmpty = words.filter((w) => w.length > 0);

    return done ? nonEmpty : nonEmpty.slice(0, -1);
  }

  /** Decode a word's stroke tokens into smooth Chaikin-curved polylines. */
  decodeWord(tokens: readonly number[], text: string): PenWord {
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
      } else if (
        token >= 0 &&
        token < this.paths.length &&
        this.paths[token].length > 0
      ) {
        if (down) {
          for (const [dx, dy] of this.paths[token]) {
            flat.push(x + dx, y + dy, 1);
          }
        }
        x += this.deltas[token][0];
        y += this.deltas[token][1];
      }
    }

    const scaled = Float64Array.from(flat, (value, i) =>
      i % 3 === 2 ? value : value * this.grid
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
      const curved = smoothCurve(rawStroke, this.grid);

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

  /** Encode user-drawn strokes for style cloning against this model's tokenizer. */
  encodeSample(
    strokes: readonly PenStroke[],
    promptText: string
  ): PenStyleSample | null {
    return encodeSampleWords(strokes, promptText, this.grid, this.merges);
  }

  /**
   * Stream synthesized handwritten words one at a time. When `sample` is
   * provided, primes every chunk with the user's own BPE-encoded pen strokes
   * under the unconditional writer vector so the reply stays in their hand.
   *
   * @yields {PenWord} Decoded smooth polylines for each synthesized word.
   */
  async *writeWords(options: PenWriteOptions): AsyncGenerator<PenWord> {
    const {
      nAtATime = 2,
      sample = null,
      seed = 0,
      temperature = 0,
      text,
      topK = null,
      writer = 'sam',
    } = options;
    const rng = mulberry32(seed);
    const words = text.trim().split(/\s+/).filter(Boolean);

    if (words.length === 0) return;

    const byteLen = (value: string) => textEncoder.encode(value).length;
    const useCloned = Boolean(sample && sample.tokenWords.length > 0);
    const activeWriter = useCloned ? '' : writer;
    const stepSize = useCloned ? 1 : nAtATime;

    let priorWords: readonly string[] = useCloned && sample ? sample.words : [];
    let priorTokens: ReadonlyArray<readonly number[]> =
      useCloned && sample ? sample.tokenWords : [];

    for (let i = 0; i < words.length; i += stepSize) {
      const chunk = words.slice(i, i + stepSize);
      let contextWords = priorWords;
      let contextTokens = priorTokens;

      if (byteLen([...contextWords, ...chunk].join(' ')) > this.maxTextLength) {
        if (useCloned && sample) {
          contextWords = [sample.words[0]];
          contextTokens = [sample.tokenWords[0]];
        } else {
          contextWords = [];
          contextTokens = [];
        }
      }

      const tokenCount = contextTokens.reduce(
        (sum, entry) => sum + entry.length + 2,
        1
      );

      if (tokenCount > this.maxSeqLength - 64 && contextTokens.length > 1) {
        contextWords = contextWords.slice(-1);
        contextTokens = contextTokens.slice(-1);
      }

      let generated = this.generateTokens(
        [...contextWords, ...chunk].join(' '),
        activeWriter,
        contextTokens,
        temperature,
        topK,
        rng
      );

      for (const fallbackWord of chunk.slice(generated.length)) {
        const retry = this.generateTokens(
          fallbackWord,
          activeWriter,
          [],
          temperature,
          topK,
          rng
        );

        generated.push(retry[0] ?? []);
      }

      generated = generated.slice(0, chunk.length);

      for (const [idx, wordTokens] of generated.entries()) {
        yield this.decodeWord(wordTokens, chunk[idx]);
      }
      await yieldTurn();

      if (useCloned && sample) {
        const lastOk = generated.at(-1);
        const lastChunkWord = chunk.at(-1);

        if (
          lastOk &&
          lastOk.length > 0 &&
          sample.words.length === 1 &&
          lastChunkWord !== undefined
        ) {
          priorWords = [sample.words[0], lastChunkWord];
          priorTokens = [sample.tokenWords[0], lastOk];
        } else {
          priorWords = sample.words;
          priorTokens = sample.tokenWords;
        }
      } else if (generated.every((entry) => entry.length > 0)) {
        priorWords = chunk.slice(-1);
        priorTokens = generated.slice(-1);
      } else {
        priorWords = [];
        priorTokens = [];
      }
    }
  }
}
