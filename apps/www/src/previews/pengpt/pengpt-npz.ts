/**
 * NumPy `.npz` / `.npy` binary archive parser for PenGPT model weights.
 *
 * Adapted from Sam Greydanus's PenGPT browser runtime
 * (https://github.com/greydanus/pengpt, Copyright 2026 Sam Greydanus,
 * Licensed under the Apache License, Version 2.0).
 */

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

const textDecoder = new TextDecoder();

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

export function asFloat32(entry: NpyArray, key: string): Float32Array {
  if (!(entry.data instanceof Float32Array)) {
    throw new Error(`Expected Float32Array for weight ${key}`);
  }

  return entry.data;
}

export function asInt8(entry: NpyArray, key: string): Int8Array {
  if (!(entry.data instanceof Int8Array)) {
    throw new Error(`Expected Int8Array for weight ${key}`);
  }

  return entry.data;
}
