/**
 * Quantized matrix math, attention kernels, and WebAssembly SIMD matvec
 * acceleration for PenGPT inference.
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime and matvec.wat kernel
 * (https://github.com/greydanus/pengpt, Copyright 2026 Sam Greydanus,
 * Licensed under the Apache License, Version 2.0).
 */

export type QuantizedMatrix = {
  c: number;
  p?: number;
  q?: Int8Array;
  r: number;
  s: Float32Array;
  sp?: number;
};

export type SimdExports = Readonly<{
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

const EPS = 1.1920929e-7;

// 37-line WebAssembly SIMD int8*f32 matvec kernel from greydanus/pengpt/web/matvec.wat (Apache-2.0).
const MATVEC_WASM_BASE64 =
  'AGFzbQEAAAABCgFgBn9/f39/fwADAgEABQMBAAEHEwIGbWVtb3J5AgAGbWF0dmVjAAAKoQIBngIDBH8DewF9IAVBeHEhCAJAA0AgBiAETw0B/QwAAAAAAAAAAAAAAAAAAAAAIQr9DAAAAAAAAAAAAAAAAAAAAAAhC0EAIQcCQANAIAcgCE8NASAAIAdq/QEDACEMIAIgB0ECdGohCSAKIAz9pwH9+gEgCf0ABAD95gH95AEhCiALIAz9qAH9+gEgCf0ABBD95gH95AEhCyAHQQhqIQcMAAsLIAogC/3kASEKIAr9HwAgCv0fAZIgCv0fAiAK/R8DkpIhDQJAA0AgByAFTw0BIA0gACAHaiwAALIgAiAHQQJ0aioCAJSSIQ0gB0EBaiEHDAALCyADIAZBAnRqIA0gASAGQQJ0aioCAJQ4AgAgACAFaiEAIAZBAWohBgwACwsL';

const WASM_X_OFFSET = 0;
const WASM_OUT_OFFSET = 1 << 15;

function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

  return bytes;
}

export async function accelerateMatrices(
  matrices: readonly QuantizedMatrix[]
): Promise<SimdExports | null> {
  if (typeof WebAssembly === 'undefined') return null;

  try {
    const wasmBytes = decodeBase64Bytes(MATVEC_WASM_BASE64);
    const { instance } = await WebAssembly.instantiate(wasmBytes);
    const exports = instance.exports as unknown as SimdExports;
    const need = matrices.reduce(
      (sum, W) => sum + (W.q?.length ?? 0) + 4 * W.r + 8,
      0
    );
    let p = exports.memory.buffer.byteLength;

    exports.memory.grow(Math.ceil(need / 65_536));
    const bytes = new Int8Array(exports.memory.buffer);
    const floats = new Float32Array(exports.memory.buffer);

    for (const W of matrices) {
      if (!W.q) continue;
      W.p = p;
      bytes.set(W.q, p);
      W.sp = (p + W.q.length + 3) & ~3;
      floats.set(W.s, W.sp >> 2);
      p = W.sp + 4 * W.r;
      delete W.q;
    }

    return exports;
  } catch {
    return null;
  }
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

export function matvec(
  simd: SimdExports | null,
  W: QuantizedMatrix,
  x: Float32Array
): Float32Array {
  if (simd && W.p !== undefined && W.sp !== undefined) {
    const floats = new Float32Array(simd.memory.buffer);

    floats.set(x, WASM_X_OFFSET);
    simd.matvec(W.p, W.sp, WASM_X_OFFSET, WASM_OUT_OFFSET, W.r, W.c);

    return floats.slice(WASM_OUT_OFFSET >> 2, (WASM_OUT_OFFSET >> 2) + W.r);
  }

  return matvecJs(W, x);
}

export function dequantizeRow(
  simd: SimdExports | null,
  W: QuantizedMatrix,
  i: number
): Float32Array {
  let q: Int8Array;

  if (W.q) {
    q = W.q.subarray(i * W.c, (i + 1) * W.c);
  } else if (simd && W.p !== undefined) {
    q = new Int8Array(simd.memory.buffer, W.p + i * W.c, W.c);
  } else {
    throw new Error('Matrix moved to WASM memory without active SIMD');
  }

  const out = new Float32Array(W.c);
  const scale = W.s[i];

  for (let j = 0; j < W.c; j += 1) out[j] = q[j] * scale;

  return out;
}

export function rms(
  x: Float32Array,
  from = 0,
  n = x.length - from
): Float32Array {
  let ss = 0;

  for (let i = from; i < from + n; i += 1) ss += x[i] * x[i];
  const k = 1 / Math.sqrt(ss / n + EPS);
  const out = new Float32Array(n);

  for (let i = 0; i < n; i += 1) out[i] = x[from + i] * k;

  return out;
}

export function headnorm(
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

export function rotate(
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

export function attend(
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

export function addInPlace(x: Float32Array, y: Float32Array): void {
  for (let i = 0; i < x.length; i += 1) x[i] += y[i];
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;

  return () => {
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);

    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function yieldTurn(): Promise<void> {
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
