export const UTF8_ENCODER =
  /*#__PURE__*/
  new TextEncoder();

const UTF8_DECODER =
  /*#__PURE__*/
  new TextDecoder('utf-8', { fatal: true });

export const decodeUtf8 = (bytes: Uint8Array): string =>
  UTF8_DECODER.decode(bytes);

export const utf8ByteLength = (text: string): number =>
  UTF8_ENCODER.encode(text).byteLength;

export const cmpStr = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

export const isSafeObjectKey = (k: string): boolean =>
  k !== '__proto__' && k !== 'constructor' && k !== 'prototype';

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const bo = b as Record<string, unknown>;
  const ao = a as Record<string, unknown>;
  return ka.every((k) => Object.hasOwn(bo, k) && sameValue(ao[k], bo[k]));
}

export function encodeInjectiveFields(
  fields: readonly string[]
): Uint8Array<ArrayBuffer> {
  const parts = fields.map((f) => UTF8_ENCODER.encode(f));
  let total = 0;
  for (const p of parts) total += 4 + p.byteLength;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let off = 0;
  for (const p of parts) {
    view.setUint32(off, p.byteLength, false);
    bytes.set(p, off + 4);
    off += 4 + p.byteLength;
  }
  return bytes;
}

export function createAsyncQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const task = tail.then(fn);
    tail = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };
}
