import type {
  decryptEnvelope,
  DeviceIdentity,
  encryptEnvelope,
  KeyEpochRecord,
  rotateKeyEpoch,
  unwrapEpochKey,
  verifyKeyEpochGraph,
} from './e2ee';
import type { compareEpochsByDepth } from './ratchet-geometry';

/** Shared UTF-8 `TextEncoder` instance used by local sync helpers. */
export const UTF8_ENCODER =
  /*#__PURE__*/
  new TextEncoder();

/** Shared UTF-8 `TextDecoder` instance used by local sync helpers. */
export const UTF8_DECODER =
  /*#__PURE__*/
  new TextDecoder();

export const decodeUtf8 = (bytes: Uint8Array): string =>
  UTF8_DECODER.decode(bytes);

export const utf8ByteLength = (text: string): number =>
  UTF8_ENCODER.encode(text).byteLength;

export const cmpStr = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

export const isSafeObjectKey = (k: string): boolean =>
  k !== '__proto__' && k !== 'constructor' && k !== 'prototype';

export function cloneValue<T>(v: T): T {
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Uint8Array) return new Uint8Array(v) as unknown as T;
  if (Array.isArray(v)) return v.map(cloneValue) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (isSafeObjectKey(k)) out[k] = cloneValue(val);
  }
  return out as T;
}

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

export interface LocalE2eeRuntimeOps {
  readonly compareEpochsByDepth: typeof compareEpochsByDepth;
  readonly decryptEnvelope: typeof decryptEnvelope;
  readonly encryptEnvelope: typeof encryptEnvelope;
  readonly rotateKeyEpoch: typeof rotateKeyEpoch;
  readonly unwrapEpochKey: typeof unwrapEpochKey;
  readonly verifyKeyEpochGraph: typeof verifyKeyEpochGraph;
}

const E2EE_RUNTIME_OPS = Symbol.for('platejs.sync.e2eeRuntimeOps');

export function attachE2eeRuntimeOps<T extends object>(
  target: T,
  ops: LocalE2eeRuntimeOps
): T {
  Object.defineProperty(target, E2EE_RUNTIME_OPS, {
    configurable: true,
    enumerable: false,
    value: ops,
  });
  return target;
}

export function resolveE2eeRuntimeOps(
  e2ee:
    | Readonly<{
        readonly identity?: DeviceIdentity;
        readonly initialEpochs?: readonly KeyEpochRecord[];
      }>
    | undefined,
  extraEpochs?: readonly KeyEpochRecord[]
): LocalE2eeRuntimeOps {
  const fromObj = (v: unknown): LocalE2eeRuntimeOps | undefined =>
    v && typeof v === 'object'
      ? (v as Record<symbol, LocalE2eeRuntimeOps | undefined>)[E2EE_RUNTIME_OPS]
      : undefined;
  const found =
    fromObj(e2ee?.identity) ??
    e2ee?.initialEpochs?.map(fromObj).find(Boolean) ??
    extraEpochs?.map(fromObj).find(Boolean);
  if (!found) {
    throw new Error(
      'E2EE runtime ops missing; create device identity and key epochs via platejs/e2ee-vault.'
    );
  }
  return found;
}

export type { DeviceIdentity, KeyEpochRecord };
