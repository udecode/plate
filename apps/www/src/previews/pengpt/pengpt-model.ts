/**
 * Client-side PenGPT handwriting model (6 MB Apache-2.0 weights): `.npz`
 * parser, WASM SIMD int8*f32 matvec, transformer, ScribeTokenizer BPE cloning,
 * and ruled-sheet layout. Adapted from greydanus/pengpt (Copyright 2026 Sam
 * Greydanus, Apache-2.0).
 */

import type { InkAnchoredSample } from '@/registry/lib/ink-anchored-mark';

type F32 = Float32Array;
type Npy = { data: ArrayBufferView | readonly string[]; shape: number[] };
type QMat = { c: number; p: number; r: number; s: F32; sp: number };

export type PenPoint = readonly [x: number, y: number];
export type PenStroke = readonly PenPoint[];
export type PenWord = {
  maxX: number;
  minX: number;
  strokes: readonly PenStroke[];
  text: string;
};
export type PenStyleSample = {
  tokenCount: number;
  tokenWords: ReadonlyArray<readonly number[]>;
  words: readonly string[];
};
export type PenSheetCursor = { line: number; x: number };
export type PenEngine = Awaited<ReturnType<typeof createPenEngine>>;

export const PEN_SHEET = { left: 62, lines: 7, margin: 48, rule: 44 };
const [EPS, DOWN, UP, MAX_TOKENS] = [1.1920929e-7, 8, 9, 105];
const MATVEC_WASM =
  'AGFzbQEAAAABCgFgBn9/f39/fwADAgEABQMBAAEHEwIGbWVtb3J5AgAGbWF0dmVjAAAKoQIBngIDBH8DewF9IAVBeHEhCAJAA0AgBiAETw0B/QwAAAAAAAAAAAAAAAAAAAAAIQr9DAAAAAAAAAAAAAAAAAAAAAAhC0EAIQcCQANAIAcgCE8NASAAIAdq/QEDACEMIAIgB0ECdGohCSAKIAz9pwH9+gEgCf0ABAD95gH95AEhCiALIAz9qAH9+gEgCf0ABBD95gH95AEhCyAHQQhqIQcMAAsLIAogC/3kASEKIAr9HwAgCv0fAZIgCv0fAiAK/R8DkpIhDQJAA0AgByAFTw0BIA0gACAHaiwAALIgAiAHQQJ0aioCAJSSIQ0gB0EBaiEHDAALCyADIAZBAnRqIA0gASAGQQJ0aioCAJQ4AgAgACAFaiEAIAZBAWohBgwACwsL';
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, 1, 1, 1, 0, -1, -1, -1];
const DIRS = [5, 4, 3, 6, -1, 2, 7, 0, 1];

const [DEC, ENC] = [new TextDecoder(), new TextEncoder()];
const DTYPES = {
  '<f4': Float32Array,
  '<i2': Int16Array,
  '<i4': Int32Array,
  '|i1': Int8Array,
} as const;
const dvOf = (b: Uint8Array) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength);

async function parseNpz(buffer: ArrayBuffer): Promise<Record<string, Npy>> {
  const bytes = new Uint8Array(buffer);
  const v = dvOf(bytes);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06_05_4b_50) eocd -= 1;
  if (eocd < 0) throw new Error('Invalid .npz archive');
  const dir = bytes.subarray(v.getUint32(eocd + 16, true));
  const dv = dvOf(dir);
  const out: Record<string, Npy> = {};
  for (let p = 0, rem = v.getUint16(eocd + 10, true); rem > 0; rem -= 1) {
    const nLen = dv.getUint16(p + 28, true);
    const at = dv.getUint32(p + 42, true);
    const key =
      DEC.decode(dir.subarray(p + 46, p + 46 + nLen))
        .replace(/\.npy$/, '')
        .split('/')
        .pop() ?? '';
    const from =
      at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    const slice = bytes.subarray(from, from + dv.getUint32(p + 20, true));
    const ds = new DecompressionStream('deflate-raw');
    const body = dv.getUint16(p + 10, true)
      ? new Uint8Array(
          await new Response(
            new Blob([slice.slice()]).stream().pipeThrough(ds)
          ).arrayBuffer()
        )
      : slice;
    const hLen = dvOf(body).getUint16(8, true);
    const head = DEC.decode(body.subarray(10, 10 + hLen));
    const descr = head.match(/'descr': '([^']+)'/)?.[1] ?? '';
    const shape = (head.match(/'shape': \(([^)]*)\)/)?.[1] ?? '')
      .split(',')
      .filter((s) => s.trim())
      .map(Number);
    const raw = body.slice(10 + hLen).buffer;
    if (descr[1] === 'U') {
      const cp = new Uint32Array(raw);
      const data: string[] = [];
      for (let i = 0, s = Number(descr.slice(2)); i < cp.length; i += s) {
        data.push(
          String.fromCodePoint(...cp.subarray(i, i + s).filter(Boolean))
        );
      }
      out[key] = { data, shape };
    } else {
      out[key] = { data: new DTYPES[descr as keyof typeof DTYPES](raw), shape };
    }
    p += 46 + nLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

const addTo = (x: F32, y: F32) => {
  for (let i = 0; i < x.length; i += 1) x[i] += y[i];
};
function norm(x: F32, w?: F32, heads = 1): F32 {
  const out = w ? x : x.slice();
  const hd = w ? w.length : x.length;
  for (let h = 0; h < heads; h += 1) {
    let ss = 0;
    for (let d = 0; d < hd; d += 1) ss += out[h * hd + d] ** 2;
    const k = 1 / Math.sqrt(ss / hd + EPS);
    for (let d = 0; d < hd; d += 1) out[h * hd + d] *= k * (w ? w[d] : 1);
  }
  return out;
}
function rotate(x: F32, cos: F32, sin: F32, heads: number) {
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
function attend(q: F32, K: F32, V: F32, n: number, heads: number): F32 {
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
      if ((p[j] = a * scale) > top) top = p[j];
    }
    for (let j = 0; j < n; j += 1) {
      p[j] = Math.exp(p[j] - top);
      total += p[j];
    }
    for (let j = 0; j < n; j += 1) {
      for (let d = 0, at = j * C + o, w = p[j] / total; d < hd; d += 1) {
        out[o + d] += w * V[at + d];
      }
    }
  }
  return out;
}
function smoothStroke(raw: readonly PenPoint[]): PenPoint[] {
  let c = raw.filter(
    (p, i) => !i || p[0] !== raw[i - 1][0] || p[1] !== raw[i - 1][1]
  );
  if (c.length < 3) return c;
  c = c.map((p, i): PenPoint =>
    !i || i === c.length - 1
      ? p
      : [
          (c[i - 1][0] + p[0] + c[i + 1][0]) / 3,
          (c[i - 1][1] + p[1] + c[i + 1][1]) / 3,
        ]
  );
  for (let pass = 0; pass < 2; pass += 1) {
    const next: PenPoint[] = [c[0]];
    for (let i = 0; i < c.length - 1; i += 1) {
      const [[ax, ay], [bx, by]] = [c[i], c[i + 1]];
      next.push(
        [0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by],
        [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]
      );
    }
    c = [...next, ...c.slice(-1)];
  }
  return c;
}

function decodeWord(
  tokens: readonly number[],
  text: string,
  paths: ReadonlyArray<readonly PenPoint[]>,
  deltas: readonly PenPoint[],
  grid: number
): PenWord {
  const rawStrokes: PenPoint[][] = [];
  let cur: PenPoint[] = [];
  let [x, y] = [0, 0];
  let down = false;
  for (const tok of tokens) {
    if (tok === DOWN) {
      if (!down) cur = [];
      down = true;
      cur.push([x * grid, y * grid]);
    } else if (tok === UP) {
      if (down && cur.length) rawStrokes.push(cur);
      cur = [];
      down = false;
    } else if (tok >= 0 && tok < paths.length && paths[tok].length) {
      if (down) {
        for (const [dx, dy] of paths[tok]) {
          cur.push([(x + dx) * grid, (y + dy) * grid]);
        }
      }
      x += deltas[tok][0];
      y += deltas[tok][1];
    }
  }
  if (down && cur.length) rawStrokes.push(cur);
  const strokes = rawStrokes.map(smoothStroke);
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
  let toks: number[] = [];
  let [cx, cy] = [0, 0];
  for (const s of strokes) {
    for (const [idx, [px, py]] of s.entries()) {
      const tx = Math.round(px / grid);
      const ty = Math.round(py / grid);
      const ax = Math.abs(tx - cx);
      const ay = Math.abs(ty - cy);
      const long = Math.max(ax, ay);
      if (long) {
        const short = Math.min(ax, ay);
        const sx = Math.sign(tx - cx);
        const sy = Math.sign(ty - cy);
        const minor = (k: number) =>
          -Math.floor((long - 2 * k * short) / (2 * long));
        for (let i = 0; i < long; i += 1) {
          const dm = minor(i + 1) - minor(i);
          const ux = ax === long ? sx : sx * dm;
          const uy = ay === long ? sy : sy * dm;
          const dir = DIRS[(ux + 1) * 3 + (uy + 1)];
          if (dir >= 0) toks.push(dir);
        }
        [cx, cy] = [tx, ty];
      }
      if (!idx) toks.push(DOWN);
    }
    if (s.length) toks.push(UP);
  }
  for (let m = 0; toks.length && m < merges.length; m += 3) {
    const [a, b, c] = [merges[m], merges[m + 1], merges[m + 2]];
    if (!toks.some((t, i) => t === a && toks[i + 1] === b)) continue;
    const next: number[] = [];
    for (let i = 0; i < toks.length; i += 1) {
      if (toks[i] === a && toks[i + 1] === b) {
        next.push(c);
        i += 1;
      } else next.push(toks[i]);
    }
    toks = next;
  }
  return toks;
}

/** Segment user-drawn strokes to match 1..3 prompt words for live style cloning. */
export function encodeSampleWords(
  rawStrokes: readonly PenStroke[],
  promptText: string,
  grid: number,
  merges: ArrayLike<number>
): PenStyleSample | null {
  const strokes = rawStrokes.filter((s) => s.length >= 2);
  const words = promptText.trim().split(/\s+/).filter(Boolean).slice(0, 3);
  if (!strokes.length || !words.length) return null;
  const sorted = strokes
    .map(
      (s) =>
        [
          Math.min(...s.map(([x]) => x)),
          Math.max(...s.map(([x]) => x)),
          s,
        ] as const
    )
    .sort((a, b) => a[0] - b[0]);
  const gaps = sorted
    .slice(1)
    .map(([minX], i) => [minX - sorted[i][1], i] as const)
    .filter(([g]) => g > 2)
    .sort((a, b) => b[0] - a[0])
    .slice(0, words.length - 1)
    .map(([, i]) => i)
    .sort((a, b) => a - b);
  const split = gaps.length === words.length - 1;
  const cuts = split ? [...gaps, sorted.length - 1] : [sorted.length - 1];
  const matched = split ? words : [words[0]];
  const allYs = strokes.flatMap((s) => s.map(([, y]) => y));
  const span = Math.max(...allYs) - Math.min(...allYs);
  if (span <= 1) return null;
  const scale = 0.22 / span;
  const chosenWords: string[] = [];
  const tokenWords: number[][] = [];
  let tokenCount = 0;
  for (let idx = 0, from = 0; idx < cuts.length; idx += 1) {
    const bucket = sorted.slice(from, cuts[idx] + 1).map((it) => it[2]);
    from = cuts[idx] + 1;
    const word = matched[idx];
    const ys = bucket.flatMap((s) => s.map(([, y]) => y)).sort((a, b) => a - b);
    const x0 = bucket[0][0][0];
    const y0 =
      ys[Math.floor((ys.length - 1) * (/[gjpqy]/.test(word) ? 0.78 : 0.92))];
    const normS = bucket.map((s) =>
      s.map(([x, y]): PenPoint => [(x - x0) * scale, (y - y0) * scale])
    );
    const toks = encodeNormalizedWordTokens(normS, grid, merges);
    if (!toks.length) continue;
    if (chosenWords.length && tokenCount + toks.length + 2 > MAX_TOKENS) break;
    const capped = toks.slice(0, MAX_TOKENS - 2);
    chosenWords.push(word);
    tokenWords.push(capped);
    tokenCount += capped.length + 2;
  }
  return chosenWords.length
    ? { tokenCount, tokenWords, words: chosenWords }
    : null;
}

/** Compute velocity-modulated `[u, v, pressure, time]` samples for `InkPlugin.api.addAnchoredMark`. */
export function buildAnchoredInkSamples(
  points: readonly PenPoint[],
  w: number,
  h: number
): InkAnchoredSample[] {
  let prev = 0.56;
  const dt = points.length > 1 ? Math.min(8, 180 / (points.length - 1)) : 8;
  return points.map(([lx, ly], i) => {
    const d = i ? Math.hypot(lx - points[i - 1][0], ly - points[i - 1][1]) : 0;
    const edge = !i || i === points.length - 1;
    const t = edge ? 0.42 : Math.max(0.38, Math.min(0.76, 0.72 - d * 0.035));
    prev = prev * 0.55 + t * 0.45;
    return [lx / w, ly / h, Math.round(prev * 1000) / 1000, Math.round(i * dt)];
  });
}

/** True when placing `word` at `cursor` would exceed the sheet's last ruled line. */
export function willPenWordOverflowSheet(
  word: PenWord,
  cursor: PenSheetCursor,
  sheetWidth: number
): boolean {
  if (!word.strokes.length) return false;
  const u = 112;
  const wordW = Math.max(0, (word.maxX - word.minX) * u);
  const maxR = Math.max(PEN_SHEET.left + 120, sheetWidth - 24);
  return (
    cursor.x > PEN_SHEET.left &&
    cursor.x + wordW > maxR &&
    cursor.line + 1 >= PEN_SHEET.lines
  );
}

/** Map one PenGPT `PenWord` onto the sheet's ruled lines, advancing `cursor`. */
export function placePenWordOnSheet(
  word: PenWord,
  cursor: PenSheetCursor,
  sheetWidth: number
): PenPoint[][] {
  if (!word.strokes.length) return [];
  const u = 112;
  const wordW = Math.max(0, (word.maxX - word.minX) * u);
  const maxR = Math.max(PEN_SHEET.left + 120, sheetWidth - 24);
  if (cursor.x > PEN_SHEET.left && cursor.x + wordW > maxR) {
    cursor.x = PEN_SHEET.left;
    cursor.line = Math.min(PEN_SHEET.lines - 1, cursor.line + 1);
  }
  const bx = cursor.x - word.minX * u;
  const by = cursor.line * PEN_SHEET.rule + 41;
  cursor.x += wordW + 18;
  return word.strokes.map((s) =>
    s.map(([x, y]): PenPoint => [bx + x * u, by + y * u])
  );
}

/** Create a PenGPT handwriting synthesis engine from a `.npz` weights buffer. */
export async function createPenEngine(buffer: ArrayBuffer) {
  const z = await parseNpz(buffer);
  const m = JSON.parse((z.meta.data as string[])[0]) as Record<string, number>;
  const bands = m.bands ?? 0;
  const maxLen = Math.min(m.max_seq_length, m.block_size);
  const { grid, max_text_length: maxText, n_head: nHead, n_layer: nLayer } = m;
  const bin = Uint8Array.from(atob(MATVEC_WASM), (c) => c.charCodeAt(0));
  const wasm = await WebAssembly.instantiate(bin);
  const ex = wasm.instance.exports;
  const wasmMatvec = ex.matvec as (...a: number[]) => void;
  const mem = ex.memory as WebAssembly.Memory;
  const rawMats: Array<[QMat, Int8Array]> = [];
  const M = (k: string): QMat => {
    const e = z[k];
    const qm: QMat = {
      c: e.shape[1],
      p: 0,
      r: e.shape[0],
      s: z[`${k}.scale`].data as F32,
      sp: 0,
    };
    rawMats.push([qm, e.data as Int8Array]);
    return qm;
  };
  const V = (k: string): F32 => z[k].data as F32;
  const writers = z.writers.data as readonly string[];
  const merges = z.merges.data as Int16Array | Int32Array;
  const n = 10 + merges.length / 3;
  const [END, WORD, BOS] = [n + 1, n + 2, n + 3];
  const paths: PenPoint[][] = Array.from({ length: n + 4 }, (_, i) =>
    i < 8 ? [[DX[i], DY[i]]] : []
  );
  for (let i = 0; i < merges.length; i += 3) {
    const a = paths[merges[i]];
    const [ox, oy] = a.at(-1) ?? [0, 0];
    paths[merges[i + 2]] = [
      ...a,
      ...paths[merges[i + 1]].map(([x, y]): PenPoint => [ox + x, oy + y]),
    ];
  }
  const deltas = paths.map((p): PenPoint => p.at(-1) ?? [0, 0]);
  const [tokEmb, writerEmb, ctxEmb, ctxPosEmb, headW, penPosProj] =
    'tok_emb writer_emb ctx_emb ctx_pos_emb head pen_pos_proj'
      .split(' ')
      .map((k) => M(`${k}.weight`));
  const [residScale, x0Scale] = [V('resid_scale'), V('x0_scale')];
  const [C, hd, half] = [tokEmb.c, tokEmb.c / nHead, tokEmb.c / (2 * nHead)];
  const freq = new Float32Array(bands);
  for (let k = 0; k < bands; k += 1) freq[k] = Math.PI / 2 ** (k + 1);
  const inv = new Float32Array(half);
  for (let d = 0; d < half; d += 1) inv[d] = 10_000 ** -((2 * d) / hd);
  const layers = Array.from({ length: nLayer }, (_, i) => ({
    m: 'attn.kv attn.proj attn.q cross_attn.kv cross_attn.proj cross_attn.q fc fc_out'
      .split(' ')
      .map((s) => M(`blocks.${i}.${s}.weight`)),
    v: 'attn.k_norm attn.q_norm cross_attn.k_norm cross_attn.q_norm'
      .split(' ')
      .map((s) => V(`blocks.${i}.${s}.weight`)),
  }));
  let ptr = mem.buffer.byteLength;
  let need = 0;
  for (const [W, q] of rawMats) need += q.length + 4 * W.r + 8;
  mem.grow(Math.ceil(need / 65_536));
  const mBytes = new Int8Array(mem.buffer);
  const mFloats = new Float32Array(mem.buffer);
  for (const [W, q] of rawMats) {
    W.p = ptr;
    mBytes.set(q, ptr);
    W.sp = (ptr + q.length + 3) & ~3;
    mFloats.set(W.s, W.sp >> 2);
    ptr = W.sp + 4 * W.r;
  }
  const mv = (W: QMat, x: F32): F32 => {
    mFloats.set(x, 0);
    wasmMatvec(W.p, W.sp, 0, 1 << 15, W.r, W.c);
    return mFloats.slice(1 << 13, (1 << 13) + W.r);
  };
  const dr = (W: QMat, i: number): F32 =>
    Float32Array.from(
      mBytes.subarray(W.p + i * W.c, W.p + (i + 1) * W.c),
      (v) => v * W.s[i]
    );
  const gen = (
    text: string,
    writer: string,
    prefix: ReadonlyArray<readonly number[]>,
    rng: () => number
  ) => {
    const rows: F32[] = [
      norm(dr(writerEmb, Math.max(writers.indexOf(writer), 0))),
    ];
    const ids = [...ENC.encode(text).subarray(0, maxText)].map((b) => b + 1);
    ids.push(257);
    for (const [k, id] of ids.entries()) {
      const e = dr(ctxEmb, id);
      addTo(e, dr(ctxPosEmb, k));
      rows.push(norm(e));
    }
    const cross = layers.map(({ m: lm, v: lv }) => {
      const K = new Float32Array(rows.length * C);
      const Vb = new Float32Array(rows.length * C);
      for (const [j, c] of rows.entries()) {
        const kv = mv(lm[3], c);
        K.set(norm(kv.subarray(0, C), lv[2], nHead), j * C);
        Vb.set(kv.subarray(C), j * C);
      }
      return { K, V: Vb };
    });

    const seq = [BOS];
    for (const w of prefix) seq.push(...w, WORD, WORD);
    const given = seq.length;
    const K = layers.map(() => new Float32Array(maxLen * C));
    const Vb = layers.map(() => new Float32Array(maxLen * C));
    const feats = new Float32Array(4 * bands);
    const cos = new Float32Array(half);
    const sin = new Float32Array(half);
    const generated: number[] = [];
    let [px, py] = [0, 0];
    for (let t = 0; t < maxLen - 1; t += 1) {
      const tok = seq[t];
      px += deltas[tok][0];
      py += deltas[tok][1];
      const e = dr(tokEmb, tok);
      for (let k = 0; k < bands; k += 1) {
        feats[k] = Math.sin(px * freq[k]);
        feats[bands + k] = Math.cos(px * freq[k]);
        feats[2 * bands + k] = Math.sin(py * freq[k]);
        feats[3 * bands + k] = Math.cos(py * freq[k]);
      }
      addTo(e, mv(penPosProj, feats));
      for (let d = 0; d < half; d += 1) {
        cos[d] = Math.cos(t * inv[d]);
        sin[d] = Math.sin(t * inv[d]);
      }
      const x0 = norm(e);
      const x = x0.slice();
      for (let i = 0; i < nLayer; i += 1) {
        const { m: lm, v: lv } = layers[i];
        for (let d = 0; d < C; d += 1) {
          x[d] = residScale[i] * x[d] + x0Scale[i] * x0[d];
        }
        const a = norm(x);
        const kv = mv(lm[0], a);
        const q = norm(mv(lm[2], a), lv[1], nHead);
        const k = norm(kv.subarray(0, C), lv[0], nHead);
        rotate(q, cos, sin, nHead);
        rotate(k, cos, sin, nHead);
        K[i].set(k, t * C);
        Vb[i].set(kv.subarray(C), t * C);
        addTo(x, mv(lm[1], attend(q, K[i], Vb[i], t + 1, nHead)));
        const cq = norm(mv(lm[5], norm(x)), lv[3], nHead);
        addTo(
          x,
          mv(lm[4], attend(cq, cross[i].K, cross[i].V, rows.length, nHead))
        );
        const h = mv(lm[6], norm(x));
        for (let d = 0; d < h.length; d += 1) h[d] = h[d] > 0 ? h[d] * h[d] : 0;
        addTo(x, mv(lm[7], h));
      }
      if (t < given - 1) continue;

      const logits = mv(headW, norm(x));
      let top = Number.NEGATIVE_INFINITY;
      let total = 0;
      for (let i = 0; i < logits.length; i += 1) {
        logits[i] = (15 * Math.tanh(logits[i] / 15)) / 0.15;
        if (logits[i] > top) top = logits[i];
      }
      for (let i = 0; i < logits.length; i += 1) {
        logits[i] = Math.exp(logits[i] - top);
        total += logits[i];
      }
      let next = 0;
      let u = rng() * total;
      while (next < logits.length - 1 && (u -= logits[next]) >= 0) next += 1;
      seq.push(next);
      generated.push(next);
      if (next === END) break;
    }

    const done = generated.at(-1) === END;
    const words: number[][] = [[]];
    for (const tok of done ? generated.slice(0, -1) : generated) {
      if (tok === WORD) words.push([]);
      else words.at(-1)?.push(tok);
    }
    const nonEmpty = words.filter((w) => w.length);
    return done ? nonEmpty : nonEmpty.slice(0, -1);
  };

  return {
    encodeSample: (strokes: readonly PenStroke[], promptText: string) =>
      encodeSampleWords(strokes, promptText, grid, merges),
    async *writeWords(
      text: string,
      sample: PenStyleSample | null = null,
      seed = 0
    ): AsyncGenerator<PenWord> {
      let a = seed >>> 0;
      const rng = () => {
        a = (a + 0x6d_2b_79_f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
      const style = sample?.tokenWords.length ? sample : null;
      const writer = style ? '' : 'sam';
      let priorW: readonly string[] = style?.words ?? [];
      let priorT: ReadonlyArray<readonly number[]> = style?.tokenWords ?? [];
      for (const word of text.trim().split(/\s+/).filter(Boolean)) {
        const fits = ENC.encode([...priorW, word].join(' ')).length <= maxText;
        const ctxW = fits ? priorW : style ? [style.words[0]] : [];
        const ctxT = fits ? priorT : style ? [style.tokenWords[0]] : [];
        const toks =
          gen([...ctxW, word].join(' '), writer, ctxT, rng)[0] ??
          gen(word, writer, [], rng)[0] ??
          [];
        yield decodeWord(toks, word, paths, deltas, grid);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        if (!style && toks.length) [priorW, priorT] = [[word], [toks]];
      }
    },
  };
}

let cachedEngine: Promise<PenEngine> | null = null;

/** Load and cache the 6 MB PenGPT model in browser CacheStorage. */
export function loadPenEngine(modelUrl = '/api/pengpt/hand') {
  cachedEngine ??= (async () => {
    const url = new URL(modelUrl, globalThis.location?.href ?? 'http://x').href;
    const cache = await globalThis.caches
      ?.open('pengpt-hand-v1')
      .catch(() => null);
    const hit = await cache?.match(url);
    const res = hit ?? (await fetch(url));
    if (!res.ok) throw new Error(`PenGPT weights HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (!hit) await cache?.put(url, new Response(buf.slice(0))).catch(() => {});
    return createPenEngine(buf);
  })().catch((error: unknown) => {
    cachedEngine = null;
    throw error;
  });
  return cachedEngine;
}
