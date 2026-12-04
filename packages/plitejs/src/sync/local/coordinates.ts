import { LocalSyncError } from './errors';

declare const peerIdBrand: unique symbol;

/** Validated branded peer writer identifier (`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`). */
export type PeerId = string & { readonly [peerIdBrand]: true };

const PEER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FORBIDDEN_PEER_IDS = new Set(['__proto__', 'constructor', 'prototype']);

/** Runtime type guard for branded `PeerId`. */
export const isValidPeerId = (value: unknown): value is PeerId =>
  typeof value === 'string' &&
  PEER_ID_PATTERN.test(value) &&
  !FORBIDDEN_PEER_IDS.has(value);

/** Parses and validates a raw string into a branded `PeerId`, or returns `null`. */
export const parsePeerId = (value: string): PeerId | null =>
  isValidPeerId(value) ? value : null;

/** Generates a globally unique per-incarnation `PeerId` using 128-bit cryptographic randomness. */
export const generatePeerId = (prefix = 'p'): PeerId => {
  const bytes = new Uint8Array(16);

  crypto.getRandomValues(bytes);

  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  const sanitizedPrefix = prefix.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32);
  const candidate =
    sanitizedPrefix.length > 0 && /^[A-Za-z0-9]/.test(sanitizedPrefix)
      ? `${sanitizedPrefix}-${hex}`
      : `p-${hex}`;
  const parsed = parsePeerId(candidate);

  if (!parsed) {
    throw new LocalSyncError(
      'invalid-peer-id',
      `Invalid PeerId "${candidate}".`
    );
  }

  return parsed;
};

/** Immutable operation coordinate with a 1-based monotonic per-peer counter (`>= 1`). */
export type OpId = Readonly<{
  /** 1-based monotonic counter per peer (`>= 1`). */
  counter: number;
  peer: PeerId;
}>;

/**
 * Compact map from `PeerId` to its highest contiguous applied 1-based counter.
 * Always read with `Object.hasOwn` so prototype keys never poison lookups.
 */
export type VersionVector = Readonly<Record<string, number>>;

/** Canonically sorted, deduplicated DAG tip `OpId`s. */
export type Frontiers = readonly OpId[];

/** Inclusive 1-based counter span `[counter, counter + len - 1]` for one peer. */
export type OpSpan = Readonly<{
  counter: number;
  len: number;
  peer: PeerId;
}>;

/** Validates an `OpId` at system boundaries. */
export const isValidOpId = (value: unknown): value is OpId =>
  typeof value === 'object' &&
  value !== null &&
  isValidPeerId((value as Readonly<{ peer?: unknown }>).peer) &&
  typeof (value as Readonly<{ counter?: unknown }>).counter === 'number' &&
  Number.isSafeInteger((value as Readonly<{ counter: number }>).counter) &&
  (value as Readonly<{ counter: number }>).counter >= 1;

/** Total deterministic ordering over `OpId` values (peer UTF-16 code units, then counter). */
export const compareOpId = (left: OpId, right: OpId): -1 | 0 | 1 => {
  if (left.peer !== right.peer) {
    return left.peer < right.peer ? -1 : 1;
  }
  if (left.counter !== right.counter) {
    return left.counter < right.counter ? -1 : 1;
  }

  return 0;
};

/** Formats an `OpId` into its canonical string key `<peer>@<counter>`. */
export const formatOpId = (id: OpId): string => `${id.peer}@${id.counter}`;

/** Parses a canonical `<peer>@<counter>` string into an `OpId`, or returns `null`. */
export const parseOpId = (raw: string): OpId | null => {
  if (typeof raw !== 'string') return null;

  const at = raw.lastIndexOf('@');

  if (at <= 0 || at === raw.length - 1) return null;

  const peer = parsePeerId(raw.slice(0, at));

  if (!peer) return null;

  const counterStr = raw.slice(at + 1);

  if (!/^[1-9][0-9]*$/.test(counterStr)) return null;

  const counter = Number.parseInt(counterStr, 10);

  if (!Number.isSafeInteger(counter) || counter < 1) return null;

  return Object.freeze({ counter, peer });
};

/** Deduplicates and canonically sorts a list of `OpId`s into frozen `Frontiers`. */
export const normalizeFrontiers = (frontiers: readonly OpId[]): Frontiers => {
  if (frontiers.length === 0) return Object.freeze([]);

  const sorted = [...frontiers]
    .map((id) => {
      if (!isValidOpId(id)) {
        throw new LocalSyncError(
          'invalid-payload',
          `Invalid OpId in frontiers: ${JSON.stringify(id)}`
        );
      }

      return Object.freeze({ counter: id.counter, peer: id.peer });
    })
    .sort(compareOpId);

  const unique: OpId[] = [];

  for (const id of sorted) {
    const prev = unique.at(-1);

    if (!prev || compareOpId(prev, id) !== 0) {
      unique.push(id);
    }
  }

  return Object.freeze(unique);
};

/** Exact structural equality over canonical `Frontiers`. */
export const frontiersEqual = (left: Frontiers, right: Frontiers): boolean => {
  const a = normalizeFrontiers(left);
  const b = normalizeFrontiers(right);

  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (compareOpId(a[i], b[i]) !== 0) return false;
  }

  return true;
};

/** Reads the contiguous counter for `peer` in `vv` safely without prototype lookups. */
export const versionVectorGet = (vv: VersionVector, peer: PeerId): number => {
  if (!Object.hasOwn(vv, peer)) return 0;

  const value = vv[peer];

  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
    ? value
    : 0;
};

/** Normalizes and freezes a `VersionVector` with sorted keys and validated positive counters. */
export const normalizeVersionVector = (vv: VersionVector): VersionVector => {
  const out: Record<string, number> = {};
  const keys = Object.keys(vv).sort();

  for (const key of keys) {
    const peer = parsePeerId(key);

    if (!peer) continue;
    const counter = versionVectorGet(vv, peer);

    if (counter >= 1) {
      out[peer] = counter;
    }
  }

  return Object.freeze(out);
};

/** True when `vv` contains `id` (`vv[id.peer] >= id.counter`). */
export const versionVectorContains = (vv: VersionVector, id: OpId): boolean =>
  isValidOpId(id) && versionVectorGet(vv, id.peer) >= id.counter;

/** Pointwise maximum join of two `VersionVector`s. */
export const versionVectorMerge = (
  left: VersionVector,
  right: VersionVector
): VersionVector => {
  const out: Record<string, number> = {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const peer = parsePeerId(key);

    if (!peer) continue;
    const max = Math.max(
      versionVectorGet(left, peer),
      versionVectorGet(right, peer)
    );

    if (max >= 1) {
      out[peer] = max;
    }
  }

  return Object.freeze(out);
};

/**
 * Returns the exact 1-based inclusive `OpSpan[]` present in `remote` that are
 * missing from `local`, sorted deterministically by `peer`.
 */
export const versionVectorDiff = (
  local: VersionVector,
  remote: VersionVector
): readonly OpSpan[] => {
  const spans: OpSpan[] = [];

  for (const key of Object.keys(remote).sort()) {
    const peer = parsePeerId(key);

    if (!peer) continue;
    const remoteCounter = versionVectorGet(remote, peer);
    const localCounter = versionVectorGet(local, peer);

    if (remoteCounter > localCounter) {
      spans.push(
        Object.freeze({
          counter: localCounter + 1,
          len: remoteCounter - localCounter,
          peer,
        })
      );
    }
  }

  return Object.freeze(spans);
};
