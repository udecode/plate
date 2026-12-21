/**
 * Client-side PenGPT handwriting synthesis engine (6 MB Apache-2.0 model):
 * `.npz` weight parser, WebAssembly SIMD quantized matvec kernel, transformer
 * inference, Chaikin stroke smoothing, live ScribeTokenizer BPE cloning, and
 * ruled-sheet layout math.
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime, `matvec.wat`, and
 * ScribeTokenizer (https://github.com/greydanus/pengpt, Copyright 2026 Sam
 * Greydanus, Licensed under the Apache License, Version 2.0).
 */

import type { InkAnchoredSample } from 'platejs/ink/react';

type NpyArray = Readonly<{
  data: ArrayBufferView | readonly string[];
  shape: readonly number[];
}>;
type QuantizedMatrix = {
  c: number;
  p?: number;
  q?: Int8Array;
  r: number;
  s: Float32Array;
  sp?: number;
};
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
export type PenSheetCursor = { line: number; x: number };

export const PEN_SHEET_RULE_SPACING = 44;
export const PEN_SHEET_MARGIN_LEFT = 48;
export const PEN_SHEET_LINE_COUNT = 8;
export const PEN_SHEET_LEFT_PADDING = PEN_SHEET_MARGIN_LEFT + 14;

const EPS = 1.1920929e-7;
const DOWN = 8;
const UP = 9;
const MAX_SAMPLE_TOKENS = 105;

// 37-line WebAssembly SIMD int8*f32 matvec kernel from greydanus/pengpt/web/matvec.wat (Apache-2.0).
const MATVEC_WASM_BASE64 =
  'AGFzbQEAAAABCgFgBn9/f39/fwADAgEABQMBAAEHEwIGbWVtb3J5AgAGbWF0dmVjAAAKoQIBngIDBH8DewF9IAVBeHEhCAJAA0AgBiAETw0B/QwAAAAAAAAAAAAAAAAAAAAAIQr9DAAAAAAAAAAAAAAAAAAAAAAhC0EAIQcCQANAIAcgCE8NASAAIAdq/QEDACEMIAIgB0ECdGohCSAKIAz9pwH9+gEgCf0ABAD95gH95AEhCiALIAz9qAH9+gEgCf0ABBD95gH95AEhCyAHQQhqIQcMAAsLIAogC/3kASEKIAr9HwAgCv0fAZIgCv0fAiAK/R8DkpIhDQJAA0AgByAFTw0BIA0gACAHaiwAALIgAiAHQQJ0aioCAJSSIQ0gB0EBaiEHDAALCyADIAZBAnRqIA0gASAGQQJ0aioCAJQ4AgAgACAFaiEAIAZBAWohBgwACwsL';

const DIR_DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DIR_DY = [0, 1, 1, 1, 0, -1, -1, -1];
const DIR_LOOKUP = new Int8Array(9).fill(-1);
for (let i = 0; i < 8; i += 1) {
  DIR_LOOKUP[(DIR_DX[i] + 1) * 3 + (DIR_DY[i] + 1)] = i;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

async function parseNpz(
  buffer: ArrayBuffer
): Promise<Record<string, NpyArray>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06_05_4b_50) eocd -= 1;
  if (eocd < 0) throw new Error('Invalid .npz archive (missing EOCD record)');

  const dir = bytes.subarray(view.getUint32(eocd + 16, true));
  const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const dtypes = {
    '<f4': Float32Array,
    '<f8': Float64Array,
    '<i2': Int16Array,
    '<i4': Int32Array,
    '|i1': Int8Array,
    '|u1': Uint8Array,
  } as const;
  const out: Record<string, NpyArray> = {};

  for (let p = 0, rem = view.getUint16(eocd + 10, true); rem > 0; rem -= 1) {
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const localAt = dv.getUint32(p + 42, true);
    const name = textDecoder
      .decode(dir.subarray(p + 46, p + 46 + nameLen))
      .replace(/\.npy$/, '');
    const from =
      localAt +
      30 +
      view.getUint16(localAt + 26, true) +
      view.getUint16(localAt + 28, true);
    const slice = bytes.subarray(from, from + size);
    const body = method
      ? new Uint8Array(
          await new Response(
            new Blob([slice.slice()])
              .stream()
              .pipeThrough(new DecompressionStream('deflate-raw'))
          ).arrayBuffer()
        )
      : slice;
    const bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const start = body[6] === 1 ? 10 : 12;
    const hLen = body[6] === 1 ? bv.getUint16(8, true) : bv.getUint32(8, true);
    const head = textDecoder.decode(body.subarray(start, start + hLen));
    const descr = head.match(/'descr': '([^']+)'/)?.[1];
    const shapeRaw = head.match(/'shape': \(([^)]*)\)/)?.[1];
    if (!descr || shapeRaw === undefined) {
      throw new Error('Malformed .npy header inside PenGPT archive');
    }

    const shape = shapeRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number);
    const raw = body.slice(start + hLen).buffer;
    const key = name.split('/').pop() ?? name;

    if (descr[1] === 'U') {
      const stride = Number(descr.slice(2));
      const cp = new Uint32Array(raw);
      const data: string[] = [];
      for (let i = 0; i < cp.length; i += stride) {
        data.push(
          String.fromCodePoint(
            ...cp.subarray(i, i + stride).filter((code) => code !== 0)
          )
        );
      }
      out[key] = { data, shape };
    } else if (descr === '<i8') {
      out[key] = {
        data: Int32Array.from(new BigInt64Array(raw), Number),
        shape,
      };
    } else if (descr in dtypes) {
      const Ctor = dtypes[descr as keyof typeof dtypes];
      out[key] = { data: new Ctor(raw), shape };
    } else {
      throw new Error(`Unsupported .npy dtype: ${descr}`);
    }

    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

async function accelerateMatrices(
  matrices: readonly QuantizedMatrix[]
): Promise<SimdExports | null> {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    const wasm = Uint8Array.from(atob(MATVEC_WASM_BASE64), (ch) =>
      ch.charCodeAt(0)
    );
    const { instance } = await WebAssembly.instantiate(wasm);
    const { exports } = instance;
    if (
      typeof exports.matvec !== 'function' ||
      !(exports.memory instanceof WebAssembly.Memory)
    ) {
      return null;
    }

    const simd: SimdExports = {
      matvec: exports.matvec as SimdExports['matvec'],
      memory: exports.memory,
    };
    const need = matrices.reduce(
      (sum, W) => sum + (W.q?.length ?? 0) + 4 * W.r + 8,
      0
    );
    let p = simd.memory.buffer.byteLength;
    simd.memory.grow(Math.ceil(need / 65_536));
    const bytes = new Int8Array(simd.memory.buffer);
    const floats = new Float32Array(simd.memory.buffer);

    for (const W of matrices) {
      if (!W.q) continue;
      W.p = p;
      bytes.set(W.q, p);
      W.sp = (p + W.q.length + 3) & ~3;
      floats.set(W.s, W.sp >> 2);
      p = W.sp + 4 * W.r;
      delete W.q;
    }
    return simd;
  } catch {
    return null;
  }
}

function matvec(
  simd: SimdExports | null,
  W: QuantizedMatrix,
  x: Float32Array
): Float32Array {
  if (simd && W.p !== undefined && W.sp !== undefined) {
    const floats = new Float32Array(simd.memory.buffer);
    const outOff = 1 << 15;
    floats.set(x, 0);
    simd.matvec(W.p, W.sp, 0, outOff, W.r, W.c);
    return floats.slice(outOff >> 2, (outOff >> 2) + W.r);
  }
  if (!W.q) throw new Error('Matrix moved to WASM memory without active SIMD');
  const out = new Float32Array(W.r);
  for (let i = 0, o = 0; i < W.r; i += 1, o += W.c) {
    let sum = 0;
    for (let j = 0; j < W.c; j += 1) sum += W.q[o + j] * x[j];
    out[i] = sum * W.s[i];
  }
  return out;
}

function dequantizeRow(
  simd: SimdExports | null,
  W: QuantizedMatrix,
  i: number
): Float32Array {
  const q = W.q
    ? W.q.subarray(i * W.c, (i + 1) * W.c)
    : simd && W.p !== undefined
      ? new Int8Array(simd.memory.buffer, W.p + i * W.c, W.c)
      : null;
  if (!q) throw new Error('Matrix moved to WASM memory without active SIMD');
  const scale = W.s[i];
  return Float32Array.from(q, (v) => v * scale);
}

function rms(x: Float32Array): Float32Array {
  let ss = 0;
  for (const v of x) ss += v * v;
  const k = 1 / Math.sqrt(ss / x.length + EPS);
  return x.map((v) => v * k);
}

function headnorm(
  x: Float32Array,
  weight: Float32Array,
  heads: number
): Float32Array {
  const hd = weight.length;
  for (let h = 0; h < heads; h += 1) {
    let ss = 0;
    for (let d = 0; d < hd; d += 1) ss += x[h * hd + d] ** 2;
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

const addInPlace = (x: Float32Array, y: Float32Array) => {
  for (let i = 0; i < x.length; i += 1) x[i] += y[i];
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function corners(s: readonly PenPoint[], tol: number): PenPoint[] {
  const keep = new Set([0, s.length - 1]);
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
      const d = Math.hypot(px - t * dx, py - t * dy);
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

function chaikin(points: readonly PenPoint[], closed = false): PenPoint[] {
  let c = [...points];
  for (let n = 0; n < 3 && c.length > 2; n += 1) {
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
    -0.5 * Math.hypot(a[0], a[1]) * Math.hypot(b[0], b[1]);
  const cuts = [0];
  for (let k = 1; k < m - 1; k += 1) {
    if (sharp(by(c[k - 1], c[k]), by(c[k], c[k + 1]))) cuts.push(k);
  }
  cuts.push(m - 1);

  const gap = by(c[0], c[m - 1]);
  if (
    m > 4 &&
    cuts.length === 2 &&
    Math.hypot(gap[0], gap[1]) < grid &&
    !sharp(by(c[m - 2], c[0]), by(c[0], c[1]))
  ) {
    return chaikin(c.slice(0, -1), true);
  }
  return cuts
    .slice(1)
    .flatMap((k, i) => chaikin(c.slice(cuts[i], k + 1)).slice(i ? 1 : 0));
}

function resampleBySpacing(
  c: readonly PenPoint[],
  spacing: number
): PenPoint[] {
  const L = [0];
  for (let i = 1; i < c.length; i += 1) {
    L.push(L[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
  }
  const total = L.at(-1) ?? 0;
  if (total <= spacing) return [c[0], c.at(-1) ?? c[0]];

  const segments = Math.max(1, Math.round(total / spacing));
  const out: PenPoint[] = [];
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

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, Math.ceil(idx));
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function decodeWordTokens(
  tokens: readonly number[],
  text: string,
  paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  deltas: ReadonlyArray<readonly [number, number]>,
  grid: number
): PenWord {
  const rawStrokes: PenPoint[][] = [];
  let current: PenPoint[] = [];
  let x = 0;
  let y = 0;
  let down = false;

  for (const token of tokens) {
    if (token === DOWN) {
      if (!down) current = [];
      down = true;
      current.push([x * grid, y * grid]);
    } else if (token === UP) {
      if (down && current.length > 0) rawStrokes.push(current);
      current = [];
      down = false;
    } else if (token >= 0 && token < paths.length && paths[token].length > 0) {
      if (down) {
        for (const [dx, dy] of paths[token]) {
          current.push([(x + dx) * grid, (y + dy) * grid]);
        }
      }
      x += deltas[token][0];
      y += deltas[token][1];
    }
  }
  if (down && current.length > 0) rawStrokes.push(current);

  const strokes = rawStrokes
    .map((raw) =>
      smoothCurve(
        raw.length >= 3
          ? raw.map((pt, i): PenPoint =>
              i === 0 || i === raw.length - 1
                ? pt
                : [
                    (raw[i - 1][0] + pt[0] + raw[i + 1][0]) / 3,
                    (raw[i - 1][1] + pt[1] + raw[i + 1][1]) / 3,
                  ]
            )
          : raw,
        grid
      )
    )
    .filter((s) => s.length > 0);
  const xs = strokes.flatMap((s) => s.map(([px]) => px));
  return {
    maxX: xs.length ? Math.max(...xs) : 0,
    minX: xs.length ? Math.min(...xs) : 0,
    strokes,
    text,
  };
}

/** Encode one normalized word in model coordinates into ScribeTokenizer BPE tokens. */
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
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    const long = Math.max(absX, absY);
    if (long === 0) return;
    const short = Math.min(absX, absY);
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    const minor = (k: number) =>
      -Math.floor((long - 2 * k * short) / (2 * long));
    for (let i = 0; i < long; i += 1) {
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
      walkTo(Math.round(x / grid), Math.round(y / grid));
      if (index === 0) base.push(DOWN);
    }
    base.push(UP);
  }
  if (base.length === 0 || merges.length === 0) return base;

  let tokens = base;
  for (let m = 0; m < merges.length; m += 3) {
    const [a, b, merged] = [merges[m], merges[m + 1], merges[m + 2]];
    if (!tokens.some((tok, i) => tok === a && tokens[i + 1] === b)) continue;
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
 * Segment user-drawn pen strokes to match 1..3 prompt words, normalize onto
 * PenGPT's baseline/x-height scale, and BPE-encode for live style cloning.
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

  const sorted = strokes
    .map((stroke) => {
      const xs = stroke.map(([x]) => x);
      return { maxX: Math.max(...xs), minX: Math.min(...xs), stroke };
    })
    .sort((a, b) => a.minX - b.minX);

  const clusters: Array<{ maxX: number; minX: number; strokes: PenStroke[] }> =
    [];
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
    const cuts = [
      ...clusters
        .slice(1)
        .map((c, i) => ({ gap: c.minX - clusters[i].maxX, i }))
        .sort((a, b) => b.gap - a.gap)
        .slice(0, words.length - 1)
        .map((entry) => entry.i)
        .sort((a, b) => a - b),
      clusters.length - 1,
    ];
    let from = 0;
    buckets = cuts.map((cut) => {
      const group = clusters.slice(from, cut + 1).flatMap((c) => c.strokes);
      from = cut + 1;
      return group;
    });
    matchedWords = words;
  }

  const allShort = matchedWords.every((w) =>
    /^[acemnorsuvwxz]+$/.test(w.replace(/[^a-zA-Z]/g, ''))
  );
  const bucketYs = buckets.map((b) => b.flatMap((s) => s.map(([, y]) => y)));
  const spans = bucketYs
    .map((ys) => quantile(ys, 0.95) - quantile(ys, 0.05))
    .filter((span) => span > 1);
  if (spans.length === 0) return null;

  const scale =
    (allShort ? 0.123 : 0.22) / Math.max(quantile(spans, 0.5), 1e-6);
  const chosenWords: string[] = [];
  const chosenTokens: number[][] = [];
  let tokenCount = 0;

  for (const [index, bucket] of buckets.entries()) {
    const wordText = matchedWords[index];
    const y0 = quantile(
      bucketYs[index],
      /[gjpqy]/.test(wordText) ? 0.78 : 0.92
    );
    const x0 = bucket[0][0][0];
    const normalized = bucket.map((stroke) =>
      resampleBySpacing(
        stroke.map(([x, y]): PenPoint => [(x - x0) * scale, (y - y0) * scale]),
        0.01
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
    const capped = tokens.slice(0, MAX_SAMPLE_TOKENS - 2);
    chosenWords.push(wordText);
    chosenTokens.push(capped);
    tokenCount += capped.length + 2;
  }
  return chosenWords.length > 0
    ? { tokenCount, tokenWords: chosenTokens, words: chosenWords }
    : null;
}

/** Compute velocity-modulated `[u, v, pressure, time]` samples for `InkPlugin.api.addAnchoredMark`. */
export function buildAnchoredInkSamples(
  points: readonly PenPoint[],
  width: number,
  height: number
): InkAnchoredSample[] {
  let prev = 0.56;
  return points.map(([lx, ly], i) => {
    const d = i ? Math.hypot(lx - points[i - 1][0], ly - points[i - 1][1]) : 0;
    const target =
      i === 0 || i === points.length - 1
        ? 0.42
        : Math.max(0.38, Math.min(0.76, 0.72 - d * 0.035));
    prev = prev * 0.55 + target * 0.45;
    return [lx / width, ly / height, Math.round(prev * 1000) / 1000, i * 8];
  });
}

/** Map one PenGPT `PenWord` onto the sheet's ruled lines, advancing `cursor`. */
export function placePenWordOnSheet(
  word: PenWord,
  cursor: PenSheetCursor,
  sheetWidth: number
): PenPoint[][] {
  if (word.strokes.length === 0) return [];
  const unitPx = 112;
  const wordWidth = Math.max(0, (word.maxX - word.minX) * unitPx);
  const maxRight = Math.max(PEN_SHEET_LEFT_PADDING + 120, sheetWidth - 24);
  if (cursor.x > PEN_SHEET_LEFT_PADDING && cursor.x + wordWidth > maxRight) {
    cursor.x = PEN_SHEET_LEFT_PADDING;
    cursor.line = Math.min(PEN_SHEET_LINE_COUNT - 1, cursor.line + 1);
  }
  const baseX = cursor.x - word.minX * unitPx;
  const baseY = cursor.line * PEN_SHEET_RULE_SPACING + 41;
  const placed = word.strokes.map((stroke) =>
    stroke.map(([x, y]): PenPoint => [baseX + x * unitPx, baseY + y * unitPx])
  );
  cursor.x += wordWidth + 18;
  return placed;
}

/** Create a PenGPT handwriting synthesis engine from a `.npz` weights buffer. */
export async function createPenEngine(buffer: ArrayBuffer) {
  const z = await parseNpz(buffer);
  const metaRaw = Array.isArray(z.meta?.data) ? z.meta.data[0] : undefined;
  if (typeof metaRaw !== 'string') {
    throw new Error('PenGPT model archive is missing meta JSON');
  }
  const {
    bands = 0,
    block_size,
    format = 1,
    grid,
    hint = 0,
    max_seq_length,
    max_text_length,
    n_head,
    n_layer,
    pen_rotary = false,
    text_end = false,
  } = JSON.parse(metaRaw) as {
    bands?: number;
    block_size: number;
    format?: number;
    grid: number;
    hint?: number;
    max_seq_length: number;
    max_text_length: number;
    n_head: number;
    n_layer: number;
    pen_rotary?: boolean;
    text_end?: boolean;
  };
  if (format > 2) throw new Error(`Unsupported PenGPT model format: ${format}`);

  const matrices: QuantizedMatrix[] = [];
  const M = (key: string): QuantizedMatrix => {
    const entry = z[key];
    const scale = z[`${key}.scale`]?.data;
    if (
      !entry ||
      entry.shape.length !== 2 ||
      !(entry.data instanceof Int8Array) ||
      !(scale instanceof Float32Array)
    ) {
      throw new Error(`Missing matrix weight: ${key}`);
    }
    const m: QuantizedMatrix = {
      c: entry.shape[1],
      q: entry.data,
      r: entry.shape[0],
      s: scale,
    };
    matrices.push(m);
    return m;
  };
  const V = (key: string): Float32Array => {
    const data = z[key]?.data;
    if (!(data instanceof Float32Array)) {
      throw new Error(`Missing vector weight: ${key}`);
    }
    return data;
  };

  if (!Array.isArray(z.writers?.data)) throw new Error('Missing writers table');
  const writers = z.writers.data as readonly string[];
  const merges = z.merges?.data;
  if (!(merges instanceof Int16Array) && !(merges instanceof Int32Array)) {
    throw new Error('Missing merges table');
  }

  const n = 10 + merges.length / 3;
  const [END, WORD, BOS] = [n + 1, n + 2, n + 3];
  const rawPaths: Array<Array<readonly [number, number]>> = Array.from(
    { length: n + 4 },
    (_, i) => (i < 8 ? [[DIR_DX[i], DIR_DY[i]]] : [])
  );
  for (let i = 0; i < merges.length; i += 3) {
    rawPaths[merges[i + 2]] = rawPaths[merges[i]].concat(
      rawPaths[merges[i + 1]]
    );
  }
  const paths = rawPaths.map((steps) => {
    let x = 0;
    let y = 0;
    return steps.map(([dx, dy]): readonly [number, number] => [
      (x += dx),
      (y += dy),
    ]);
  });
  const deltas = paths.map((p) => p.at(-1) ?? ([0, 0] as const));

  const tokEmb = M('tok_emb.weight');
  const writerEmb = M('writer_emb.weight');
  const ctxEmb = M('ctx_emb.weight');
  const ctxPosEmb = M('ctx_pos_emb.weight');
  const headWeight = M('head.weight');
  const penPosProj = z['pen_pos_proj.weight'] ? M('pen_pos_proj.weight') : null;
  const residScale = V('resid_scale');
  const x0Scale = V('x0_scale');

  const C = tokEmb.c;
  const hd = C / n_head;
  const half = hd / 2;
  const nq = hd >> 2;
  const mq = (half - nq) >> 1;

  const f32 = (len: number, fn: (k: number) => number) =>
    Float32Array.from({ length: len }, (_, k) => fn(k));
  const freq = f32(bands, (k) => Math.PI / 2 ** (k + 1));
  const inv = f32(half, (d) => 10_000 ** -((2 * d) / hd));
  const seqFreq = f32(nq, (k) => 10_000 ** -(k / nq));
  const penFreq = f32(
    mq,
    (k) => (2 * Math.PI) / (4 * 128 ** (k / Math.max(mq - 1, 1)))
  );
  const layers = Array.from({ length: n_layer }, (_, i) => {
    const p = `blocks.${i}.`;
    return {
      akn: V(`${p}attn.k_norm.weight`),
      akv: M(`${p}attn.kv.weight`),
      ap: M(`${p}attn.proj.weight`),
      aq: M(`${p}attn.q.weight`),
      aqn: V(`${p}attn.q_norm.weight`),
      ckn: V(`${p}cross_attn.k_norm.weight`),
      ckv: M(`${p}cross_attn.kv.weight`),
      cp: M(`${p}cross_attn.proj.weight`),
      cq: M(`${p}cross_attn.q.weight`),
      cqn: V(`${p}cross_attn.q_norm.weight`),
      fc: M(`${p}fc.weight`),
      fco: M(`${p}fc_out.weight`),
    };
  });

  const simd = await accelerateMatrices(matrices);

  const generateTokens = (
    text: string,
    writer: string,
    prefix: ReadonlyArray<readonly number[]>,
    temperature: number,
    rng: () => number
  ): number[][] => {
    const rows: Float32Array[] = [
      rms(dequantizeRow(simd, writerEmb, Math.max(writers.indexOf(writer), 0))),
    ];
    const bytes = textEncoder
      .encode(text)
      .subarray(0, max_text_length - 4 * (hint ? 1 : 0));
    const ids = Array.from(bytes, (b) => b + 1);
    if (text_end) ids.push(257);
    for (const [k, id] of ids.entries()) {
      const e = dequantizeRow(simd, ctxEmb, id);
      addInPlace(e, dequantizeRow(simd, ctxPosEmb, k));
      rows.push(rms(e));
    }

    const cross = layers.map((l) => {
      const K = new Float32Array(rows.length * C);
      const Vbuf = new Float32Array(rows.length * C);
      for (const [j, c] of rows.entries()) {
        const kv = matvec(simd, l.ckv, c);
        K.set(headnorm(kv.subarray(0, C), l.ckn, n_head), j * C);
        Vbuf.set(kv.subarray(C), j * C);
      }
      return { K, V: Vbuf };
    });

    const seq = [BOS];
    for (const wordTokens of prefix) seq.push(...wordTokens, WORD, WORD);
    const given = seq.length;
    const maxLen = Math.min(max_seq_length, block_size);
    const K = layers.map(() => new Float32Array(maxLen * C));
    const Vbuf = layers.map(() => new Float32Array(maxLen * C));
    const feats = new Float32Array(4 * bands);
    const cos = new Float32Array(half);
    const sin = new Float32Array(half);
    const generated: number[] = [];
    let px = 0;
    let py = 0;

    for (let t = 0; t < maxLen - 1; t += 1) {
      const token = seq[t];
      px += deltas[token][0];
      py += deltas[token][1];
      const e = dequantizeRow(simd, tokEmb, token);
      if (bands > 0 && penPosProj) {
        for (let k = 0; k < bands; k += 1) {
          feats[k] = Math.sin(px * freq[k]);
          feats[bands + k] = Math.cos(px * freq[k]);
          feats[2 * bands + k] = Math.sin(py * freq[k]);
          feats[3 * bands + k] = Math.cos(py * freq[k]);
        }
        addInPlace(e, matvec(simd, penPosProj, feats));
      }

      for (let d = 0; d < half; d += 1) {
        const angle = pen_rotary
          ? d < nq
            ? t * seqFreq[d]
            : d < nq + mq
              ? px * penFreq[d - nq]
              : py * penFreq[d - nq - mq]
          : t * inv[d];
        cos[d] = Math.cos(angle);
        sin[d] = Math.sin(angle);
      }

      const x0 = rms(e);
      const x = x0.slice();
      for (let i = 0; i < n_layer; i += 1) {
        const l = layers[i];
        for (let d = 0; d < C; d += 1) {
          x[d] = residScale[i] * x[d] + x0Scale[i] * x0[d];
        }
        const a = rms(x);
        const kv = matvec(simd, l.akv, a);
        const q = headnorm(matvec(simd, l.aq, a), l.aqn, n_head);
        const k = headnorm(kv.subarray(0, C), l.akn, n_head);
        rotate(q, cos, sin, n_head);
        rotate(k, cos, sin, n_head);
        K[i].set(k, t * C);
        Vbuf[i].set(kv.subarray(C), t * C);
        addInPlace(
          x,
          matvec(simd, l.ap, attend(q, K[i], Vbuf[i], t + 1, n_head))
        );

        const cq = headnorm(matvec(simd, l.cq, rms(x)), l.cqn, n_head);
        addInPlace(
          x,
          matvec(
            simd,
            l.cp,
            attend(cq, cross[i].K, cross[i].V, rows.length, n_head)
          )
        );

        const h = matvec(simd, l.fc, rms(x));
        for (let d = 0; d < h.length; d += 1) h[d] = h[d] > 0 ? h[d] * h[d] : 0;
        addInPlace(x, matvec(simd, l.fco, h));
      }

      if (t < given - 1) continue;

      const logits = matvec(simd, headWeight, rms(x));
      for (let i = 0; i < logits.length; i += 1) {
        logits[i] = 15 * Math.tanh(logits[i] / 15);
      }

      let next = 0;
      if (temperature > 0) {
        let top = Number.NEGATIVE_INFINITY;
        let total = 0;
        for (let i = 0; i < logits.length; i += 1) {
          logits[i] /= temperature;
          if (logits[i] > top) top = logits[i];
        }
        for (let i = 0; i < logits.length; i += 1) {
          logits[i] = Math.exp(logits[i] - top);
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
      if (next === END) break;
    }

    const done = generated.at(-1) === END;
    const words: number[][] = [[]];
    for (const token of done ? generated.slice(0, -1) : generated) {
      if (token === WORD) words.push([]);
      else words.at(-1)?.push(token);
    }
    const nonEmpty = words.filter((w) => w.length > 0);
    return done ? nonEmpty : nonEmpty.slice(0, -1);
  };

  return {
    encodeSample: (strokes: readonly PenStroke[], promptText: string) =>
      encodeSampleWords(strokes, promptText, grid, merges),
    writers,
    async *writeWords({
      nAtATime = 2,
      sample = null,
      seed = 0,
      temperature = 0,
      text,
      writer = 'sam',
    }: Readonly<{
      nAtATime?: number;
      sample?: PenStyleSample | null;
      seed?: number;
      temperature?: number;
      text: string;
      writer?: string;
    }>): AsyncGenerator<PenWord> {
      const rng = mulberry32(seed);
      const words = text.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) return;

      const useCloned = Boolean(sample && sample.tokenWords.length > 0);
      const activeWriter = useCloned ? '' : writer;
      const stepSize = useCloned ? 1 : nAtATime;
      let priorWords: readonly string[] =
        useCloned && sample ? sample.words : [];
      let priorTokens: ReadonlyArray<readonly number[]> =
        useCloned && sample ? sample.tokenWords : [];

      for (let i = 0; i < words.length; i += stepSize) {
        const chunk = words.slice(i, i + stepSize);
        let ctxWords = priorWords;
        let ctxTokens = priorTokens;

        if (
          textEncoder.encode([...ctxWords, ...chunk].join(' ')).length >
          max_text_length
        ) {
          ctxWords = useCloned && sample ? [sample.words[0]] : [];
          ctxTokens = useCloned && sample ? [sample.tokenWords[0]] : [];
        }
        if (
          ctxTokens.reduce((sum, entry) => sum + entry.length + 2, 1) >
            max_seq_length - 64 &&
          ctxTokens.length > 1
        ) {
          ctxWords = ctxWords.slice(-1);
          ctxTokens = ctxTokens.slice(-1);
        }

        let generated = generateTokens(
          [...ctxWords, ...chunk].join(' '),
          activeWriter,
          ctxTokens,
          temperature,
          rng
        );
        for (const fallback of chunk.slice(generated.length)) {
          generated.push(
            generateTokens(fallback, activeWriter, [], temperature, rng)[0] ??
              []
          );
        }
        generated = generated.slice(0, chunk.length);

        for (const [idx, wordTokens] of generated.entries()) {
          yield decodeWordTokens(wordTokens, chunk[idx], paths, deltas, grid);
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });

        if (useCloned && sample) {
          const lastOk = generated.at(-1);
          const lastWord = chunk.at(-1);
          const extend = Boolean(
            lastOk?.length &&
            sample.words.length === 1 &&
            lastWord !== undefined
          );
          priorWords =
            extend && lastWord !== undefined
              ? [sample.words[0], lastWord]
              : sample.words;
          priorTokens =
            extend && lastOk
              ? [sample.tokenWords[0], lastOk]
              : sample.tokenWords;
        } else {
          const ok = generated.every((entry) => entry.length > 0);
          priorWords = ok ? chunk.slice(-1) : [];
          priorTokens = ok ? generated.slice(-1) : [];
        }
      }
    },
  };
}
