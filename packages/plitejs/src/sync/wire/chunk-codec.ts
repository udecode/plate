import { createSha256Hasher } from '../../core/sha256';
import { SYNC_MAX_MESSAGE_BYTES } from './protocol';

/** Wire prefix for zero-escaping chunked framing (`c:s:`, `c:d:`, `c:a:`, `c:x:`). */
const SYNC_CHUNK_PREFIX = 'c:';

/** Default per-chunk UTF-8 payload budget (256 KiB). */
export const SYNC_DEFAULT_CHUNK_BYTES = 256 * 1024;

/** Minimum valid chunk payload budget (1 KiB). */
export const SYNC_MIN_CHUNK_BYTES = 1024;

/** Maximum single-chunk payload budget leaving headroom under `SYNC_MAX_MESSAGE_BYTES`. */
export const SYNC_MAX_CHUNK_BYTES = SYNC_MAX_MESSAGE_BYTES - 4096;

/** Maximum lifted single logical change byte budget (32 MiB). */
export const SYNC_MAX_CHUNKED_CHANGE_BYTES = 32 * 1024 * 1024;

/** Workers-safe default maximum logical document/message byte budget (16 MiB). */
export const SYNC_DEFAULT_MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;

/** Hard upper ceiling for configurable `maxDocumentBytes` (64 MiB). */
export const SYNC_MAX_DOCUMENT_BYTES_CEILING = 64 * 1024 * 1024;

/** Default sliding-window chunk credit per transfer. */
export const SYNC_CHUNK_WINDOW = 8;

/** Default aggregate in-progress transfer byte cap across all peers on one host (32 MiB). */
export const SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES = 32 * 1024 * 1024;

/** Default per-physical-socket in-flight byte budget staying under 8 MiB slow-close threshold. */
const SYNC_DEFAULT_SOCKET_CREDIT_BYTES = 4 * 1024 * 1024;

const TRANSFER_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const REASON_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Computes exact UTF-8 byte length of `text` without allocating a `Uint8Array`.
 * Returns `-1` as soon as the byte count exceeds `maxBytes`.
 */
export const utf8ByteLength = (text: string, maxBytes?: number): number => {
  let bytes = 0;
  const len = text.length;

  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);

    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7_ff) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (i + 1 < len) {
        const next = text.charCodeAt(i + 1);

        if (next >= 0xdc_00 && next <= 0xdf_ff) {
          bytes += 4;
          i += 1;
        } else {
          // Lone high surrogate encodes as U+FFFD (3 UTF-8 bytes) in TextEncoder.
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }

    if (maxBytes !== undefined && bytes > maxBytes) {
      return -1;
    }
  }

  return bytes;
};

export const normalizeChunkBytes = (
  value: number | undefined,
  fallback = SYNC_DEFAULT_CHUNK_BYTES
): number => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < SYNC_MIN_CHUNK_BYTES) {
    throw new RangeError(
      `chunkBytes must be an integer >= ${SYNC_MIN_CHUNK_BYTES}.`
    );
  }
  if (value > SYNC_MAX_CHUNK_BYTES) {
    throw new RangeError(
      `chunkBytes must be an integer <= ${SYNC_MAX_CHUNK_BYTES}.`
    );
  }

  return value;
};

export const normalizeMaxDocumentBytes = (
  value: number | undefined,
  fallback = SYNC_DEFAULT_MAX_DOCUMENT_BYTES
): number => {
  if (value === undefined) return fallback;
  if (
    !Number.isSafeInteger(value) ||
    value < SYNC_MIN_CHUNK_BYTES ||
    value > SYNC_MAX_DOCUMENT_BYTES_CEILING
  ) {
    throw new RangeError(
      `maxDocumentBytes must be an integer between ${SYNC_MIN_CHUNK_BYTES} and ${SYNC_MAX_DOCUMENT_BYTES_CEILING}.`
    );
  }

  return value;
};

export type SplitWirePayloadResult = Readonly<{
  chunks: readonly string[];
  sha256: string;
  totalBytes: number;
}>;

/**
 * Splits a UTF-16 string into surrogate-safe slices whose UTF-8 byte lengths
 * are each `<= chunkBytes`, computing its incremental SHA-256 hex digest in one pass.
 */
export const splitWirePayload = (
  payload: string,
  chunkBytes = SYNC_DEFAULT_CHUNK_BYTES
): SplitWirePayloadResult => {
  const limit = Math.max(4, Math.floor(chunkBytes));
  const hasher = createSha256Hasher();
  const chunks: string[] = [];
  const len = payload.length;
  let totalBytes = 0;

  if (len === 0) {
    return {
      chunks: [''],
      sha256: hasher.digestHex(),
      totalBytes: 0,
    };
  }

  let start = 0;

  while (start < len) {
    let end = start;
    let sliceBytes = 0;

    while (end < len) {
      const code = payload.charCodeAt(end);
      let charUnits = 1;
      let charBytes = 3;

      if (code <= 0x7f) {
        charBytes = 1;
      } else if (code <= 0x7_ff) {
        charBytes = 2;
      } else if (code >= 0xd8_00 && code <= 0xdb_ff && end + 1 < len) {
        const next = payload.charCodeAt(end + 1);

        if (next >= 0xdc_00 && next <= 0xdf_ff) {
          charUnits = 2;
          charBytes = 4;
        }
      }

      if (sliceBytes + charBytes > limit && end > start) {
        break;
      }

      sliceBytes += charBytes;
      end += charUnits;
    }

    const slice = payload.slice(start, end);

    chunks.push(slice);
    hasher.update(slice);
    totalBytes += sliceBytes;
    start = end;
  }

  return {
    chunks,
    sha256: hasher.digestHex(),
    totalBytes,
  };
};

export type ParsedChunkFrame =
  | Readonly<{
      kind: 'start';
      sha256: string;
      totalBytes: number;
      totalChunks: number;
      transferId: string;
    }>
  | Readonly<{
      data: string;
      index: number;
      kind: 'data';
      transferId: string;
    }>
  | Readonly<{
      ackedIndex: number;
      kind: 'ack';
      transferId: string;
    }>
  | Readonly<{
      kind: 'abort';
      reason: string;
      transferId: string;
    }>;

export const isChunkFrame = (text: string): boolean =>
  text.startsWith(SYNC_CHUNK_PREFIX);

export const encodeChunkStart = (
  transferId: string,
  totalBytes: number,
  totalChunks: number,
  sha256: string
): string => `c:s:${transferId}:${totalBytes}:${totalChunks}:${sha256}`;

export const encodeChunkData = (
  transferId: string,
  index: number,
  data: string
): string => `c:d:${transferId}:${index}:${data}`;

export const encodeChunkAck = (
  transferId: string,
  ackedIndex: number
): string => `c:a:${transferId}:${ackedIndex}`;

export const encodeChunkAbort = (transferId: string, reason: string): string =>
  `c:x:${transferId}:${REASON_PATTERN.test(reason) ? reason : 'abort'}`;

const parseNonNegativeInt = (raw: string): number | null => {
  if (!/^\d{1,12}$/.test(raw)) return null;
  const num = Number(raw);

  return Number.isSafeInteger(num) && num >= 0 ? num : null;
};

export const parseChunkFrame = (text: string): ParsedChunkFrame | null => {
  if (!text.startsWith(SYNC_CHUNK_PREFIX) || text.length < 6) return null;
  const kindChar = text.charAt(2);

  if (text.charAt(3) !== ':') return null;

  const firstSep = text.indexOf(':', 4);

  if (firstSep === -1) return null;
  const transferId = text.slice(4, firstSep);

  if (!TRANSFER_ID_PATTERN.test(transferId)) return null;

  if (kindChar === 's') {
    const secondSep = text.indexOf(':', firstSep + 1);

    if (secondSep === -1) return null;
    const thirdSep = text.indexOf(':', secondSep + 1);

    if (thirdSep === -1) return null;

    const totalBytes = parseNonNegativeInt(text.slice(firstSep + 1, secondSep));
    const totalChunks = parseNonNegativeInt(
      text.slice(secondSep + 1, thirdSep)
    );
    const sha256 = text.slice(thirdSep + 1);

    if (
      totalBytes === null ||
      totalChunks === null ||
      totalChunks < 1 ||
      !SHA256_HEX_PATTERN.test(sha256)
    ) {
      return null;
    }

    return {
      kind: 'start',
      sha256,
      totalBytes,
      totalChunks,
      transferId,
    };
  }

  if (kindChar === 'd') {
    const secondSep = text.indexOf(':', firstSep + 1);

    if (secondSep === -1) return null;
    const index = parseNonNegativeInt(text.slice(firstSep + 1, secondSep));

    if (index === null) return null;

    return {
      data: text.slice(secondSep + 1),
      index,
      kind: 'data',
      transferId,
    };
  }

  if (kindChar === 'a') {
    const ackedIndex = parseNonNegativeInt(text.slice(firstSep + 1));

    if (ackedIndex === null) return null;

    return {
      ackedIndex,
      kind: 'ack',
      transferId,
    };
  }

  if (kindChar === 'x') {
    const reason = text.slice(firstSep + 1);

    if (!REASON_PATTERN.test(reason)) return null;

    return {
      kind: 'abort',
      reason,
      transferId,
    };
  }

  return null;
};

/** Shared aggregate memory budget across all concurrent chunked transfers on one host. */
export type WireChunkBudget = Readonly<{
  readonly maxBytes: number;
  registerEvictor?: (evict: (nowMs: number) => void) => () => void;
  release: (bytes: number) => void;
  reserve: (bytes: number, nowMs?: number) => boolean;
  usedBytes: () => number;
}>;

export const createWireChunkBudget = (
  maxBytes = SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES
): WireChunkBudget => {
  let used = 0;
  const evictors = new Set<(nowMs: number) => void>();

  return Object.freeze({
    maxBytes,
    registerEvictor: (evict: (nowMs: number) => void) => {
      evictors.add(evict);

      return () => {
        evictors.delete(evict);
      };
    },
    release: (bytes: number) => {
      used = Math.max(0, used - Math.max(0, bytes));
    },
    reserve: (bytes: number, nowMs?: number) => {
      if (bytes < 0) return false;
      if (used + bytes > maxBytes && evictors.size > 0) {
        const ts = nowMs ?? Date.now();

        for (const evict of [...evictors]) {
          evict(ts);
        }
      }
      if (used + bytes > maxBytes) return false;
      used += bytes;

      return true;
    },
    usedBytes: () => used,
  });
};

/** Shared per-physical-socket in-flight byte credit pool preventing 8 MiB slow-close across mux channels. */
export type WireCreditPool = Readonly<{
  canSend: (bytes: number) => boolean;
  readonly maxInFlightBytes: number;
  onCreditAvailable: (listener: () => void) => () => void;
  release: (bytes: number) => void;
  reserve: (bytes: number) => boolean;
  usedBytes: () => number;
}>;

export const createWireCreditPool = (
  maxInFlightBytes = SYNC_DEFAULT_SOCKET_CREDIT_BYTES
): WireCreditPool => {
  let used = 0;
  const listeners = new Set<() => void>();

  return Object.freeze({
    canSend: (bytes: number) => used === 0 || used + bytes <= maxInFlightBytes,
    maxInFlightBytes,
    onCreditAvailable: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    release: (bytes: number) => {
      const next = Math.max(0, used - Math.max(0, bytes));

      if (next === used) return;
      used = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    reserve: (bytes: number) => {
      if (used > 0 && used + bytes > maxInFlightBytes) return false;
      used += bytes;

      return true;
    },
    usedBytes: () => used,
  });
};
