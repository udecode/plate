import { assertSafeValueGraph } from '../../core';
import type {
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';

/** Shared inbound transfer memory budget accepted by `createWorkspaceSocketCodec`. */
export interface WorkspaceChunkBudget {
  readonly maxBytes?: number;
  readonly registerEvictor?: (evict: (nowMs: number) => void) => () => void;
  readonly release: (bytes: number) => void;
  readonly reserve: (bytes: number, nowMs?: number) => boolean;
  readonly usedBytes?: () => number;
}

/** Options accepted by `createWorkspaceSocketCodec`. */
export interface WorkspaceSocketCodecOptions {
  readonly budget?: WorkspaceChunkBudget;
  readonly chunkBytes?: number;
  readonly idPrefix?: string;
  readonly maxBytes?: number;
  readonly maxMessageBytes?: number;
  readonly maxSingleFrameBytes?: number;
  readonly now?: () => number;
  readonly onMessage?: (message: unknown) => void;
  readonly onProtocolError?: (reason: string) => void;
  readonly sendFrame?: (frame: string) => void;
}

/** Bidirectional codec for workspace multiplexed WebSocket wire frames (direct and chunked). */
export interface WorkspaceSocketCodec {
  readonly close: (abortReason?: string) => void;
  readonly decode: (
    raw: string | Uint8Array
  ) => WorkspaceWireClientMessage | WorkspaceWireServerMessage;
  readonly encode: (
    message: WorkspaceWireClientMessage | WorkspaceWireServerMessage
  ) => string;
  readonly receiveFrame: (frame: string) => void;
  readonly sendMessage: (message: unknown) => void;
}

const VALID_WIRE_TYPES = new Set([
  'doc-blocks',
  'doc-close',
  'doc-open',
  'doc-revoked',
  'doc-skeleton',
  'doc-skeleton-close',
  'doc-snapshot',
  'error',
  'ping',
  'pong',
  'shape-control',
  'shape-data',
  'shape-delta',
  'shape-reset',
  'shape-subscribe',
  'shape-sync',
  'shape-unsubscribe',
  'workspace-receipt',
  'workspace-submit',
]);

const NON_NEG_INT_RE = /^(?:0|[1-9]\d*)$/;
const MAX_CHUNK_PARTS = 4096;
const CHUNK_PART_OVERHEAD_BYTES = 64;
const DEFAULT_CHUNK_BYTES = 256 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_FRAME_BYTES = 4 * 1024 * 1024;

const textEncoder =
  typeof TextEncoder === 'function' ? new TextEncoder() : null;
const textDecoder =
  typeof TextDecoder === 'function' ? new TextDecoder() : null;

function assertPositiveByteLimit(
  raw: number | undefined,
  fallback: number,
  name: string
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new RangeError(
      `Invalid ${name} "${String(raw)}": expected positive finite number`
    );
  }
  return Math.floor(raw);
}

function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (textDecoder) return textDecoder.decode(bytes);
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < bytes.length) {
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) === 0x80) {
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        i += 2;
        continue;
      }
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const validSecond =
        (b1 & 0xc0) === 0x80 &&
        !(b0 === 0xe0 && b1 < 0xa0) &&
        !(b0 === 0xed && b1 >= 0xa0);
      if (validSecond && (b2 & 0xc0) === 0x80) {
        out += String.fromCharCode(
          ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
        );
        i += 3;
        continue;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      const validSecond =
        (b1 & 0xc0) === 0x80 &&
        !(b0 === 0xf0 && b1 < 0x90) &&
        !(b0 === 0xf4 && b1 >= 0x90);
      if (validSecond && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
        const cp =
          (((b0 & 0x07) << 18) |
            ((b1 & 0x3f) << 12) |
            ((b2 & 0x3f) << 6) |
            (b3 & 0x3f)) -
          0x1_00_00;
        out += String.fromCharCode(
          0xd8_00 | (cp >> 10),
          0xdc_00 | (cp & 0x3_ff)
        );
        i += 4;
        continue;
      }
    }
    out += '\uFFFD';
    i += 1;
  }
  return out;
}

function sliceByUtf8Bytes(text: string, maxBytes: number): string[] {
  const limit = Math.max(4, maxBytes);
  const slices: string[] = [];
  let start = 0;
  while (start < text.length) {
    let bytes = 0;
    let end = start;
    while (end < text.length) {
      const code = text.charCodeAt(end);
      let charLen = 1;
      let charBytes = 1;
      if (code < 0x80) {
        charBytes = 1;
      } else if (code < 0x8_00) {
        charBytes = 2;
      } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
        const next = end + 1 < text.length ? text.charCodeAt(end + 1) : 0;
        if (next >= 0xdc_00 && next <= 0xdf_ff) {
          charLen = 2;
          charBytes = 4;
        } else {
          charBytes = 3;
        }
      } else {
        charBytes = 3;
      }
      if (bytes + charBytes > limit && end > start) break;
      bytes += charBytes;
      end += charLen;
    }
    slices.push(text.slice(start, end));
    start = end;
  }
  return slices;
}

/**
 * Creates a validated JSON & chunked-frame codec for workspace multiplexed
 * WebSocket frames, supporting both direct `{ encode, decode }` and streaming
 * `{ receiveFrame, sendMessage, close }` with shared memory budgets.
 */
export function createWorkspaceSocketCodec(
  options: WorkspaceSocketCodecOptions = {}
): WorkspaceSocketCodec {
  const maxDirectBytes = assertPositiveByteLimit(
    options.maxBytes ?? options.maxSingleFrameBytes,
    256 * 1024,
    'maxBytes'
  );
  const maxSingleFrameBytes = assertPositiveByteLimit(
    options.maxSingleFrameBytes ?? options.maxBytes,
    DEFAULT_MAX_SINGLE_FRAME_BYTES,
    'maxSingleFrameBytes'
  );
  const maxMessageBytes = Math.min(
    64 * 1024 * 1024,
    assertPositiveByteLimit(
      options.maxMessageBytes,
      DEFAULT_MAX_MESSAGE_BYTES,
      'maxMessageBytes'
    )
  );
  const chunkBytes = Math.max(
    64,
    Math.min(
      maxSingleFrameBytes,
      assertPositiveByteLimit(
        options.chunkBytes,
        DEFAULT_CHUNK_BYTES,
        'chunkBytes'
      )
    )
  );
  const idPrefix = options.idPrefix ?? 'ws';
  const nowFn = options.now ?? (() => Date.now());
  let transferSeq = 0;
  let closed = false;

  interface ActiveTransfer {
    bytes: number;
    readonly parts: Map<number, string>;
    readonly total: number;
    updatedAt: number;
  }
  const inbound = new Map<string, ActiveTransfer>();

  const releaseTransfer = (id: string): void => {
    const entry = inbound.get(id);
    if (!entry) return;
    inbound.delete(id);
    options.budget?.release(entry.bytes);
  };

  const sweepExpired = (nowMs: number): void => {
    for (const [id, entry] of [...inbound.entries()]) {
      if (nowMs - entry.updatedAt > 30_000) {
        releaseTransfer(id);
      }
    }
  };

  const evictAll = (): void => {
    for (const id of [...inbound.keys()]) {
      releaseTransfer(id);
    }
  };

  const unregisterEvictor = options.budget?.registerEvictor?.((nowMs) => {
    sweepExpired(nowMs);
  });

  const parseSafeWireObject = (text: string): Record<string, unknown> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SyntaxError('Invalid workspace wire JSON frame');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TypeError('Workspace wire frame must be a JSON object');
    }
    assertSafeValueGraph(parsed, 32, 'workspace wire frame');
    const rec = parsed as Record<string, unknown>;
    const msgType = rec.type;
    if (typeof msgType !== 'string' || !VALID_WIRE_TYPES.has(msgType)) {
      throw new TypeError(
        `Unknown workspace wire message type "${String(msgType)}"`
      );
    }
    return rec;
  };

  const reportError = (reason: string): void => {
    if (options.onProtocolError) {
      options.onProtocolError(reason);
    } else {
      throw new Error(`Workspace socket protocol error: ${reason}`);
    }
  };

  return {
    close: () => {
      if (closed) return;
      closed = true;
      evictAll();
      unregisterEvictor?.();
    },

    decode: (raw) => {
      if (typeof raw !== 'string' && raw.byteLength > maxDirectBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxDirectBytes})`
        );
      }
      const text = typeof raw === 'string' ? raw : decodeUtf8(raw);
      if (utf8ByteLength(text) > maxDirectBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxDirectBytes})`
        );
      }
      const parsed = parseSafeWireObject(text);
      return parsed as unknown as
        | WorkspaceWireClientMessage
        | WorkspaceWireServerMessage;
    },

    encode: (message) => {
      if (
        !message ||
        typeof message !== 'object' ||
        !VALID_WIRE_TYPES.has(message.type)
      ) {
        throw new TypeError('Invalid workspace wire message');
      }
      const encoded = JSON.stringify(message);
      if (utf8ByteLength(encoded) > maxDirectBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxDirectBytes})`
        );
      }
      return encoded;
    },

    receiveFrame: (frame) => {
      if (closed) return;
      if (typeof frame !== 'string') {
        reportError('invalid-json');
        return;
      }
      const frameBytes = utf8ByteLength(frame);
      if (frameBytes > maxSingleFrameBytes || frameBytes > maxMessageBytes) {
        reportError('size');
        return;
      }

      if (frame.startsWith('c:')) {
        const first = frame.indexOf(':', 2);
        const second = first !== -1 ? frame.indexOf(':', first + 1) : -1;
        const third = second !== -1 ? frame.indexOf(':', second + 1) : -1;
        if (first === -1 || second === -1 || third === -1) {
          reportError('invalid-chunk');
          return;
        }
        const id = frame.slice(2, first);
        const idxStr = frame.slice(first + 1, second);
        const totalStr = frame.slice(second + 1, third);
        const payload = frame.slice(third + 1);
        if (
          id.length === 0 ||
          id.length > 64 ||
          !NON_NEG_INT_RE.test(idxStr) ||
          !NON_NEG_INT_RE.test(totalStr)
        ) {
          reportError('invalid-chunk');
          return;
        }
        const idx = Number(idxStr);
        const total = Number(totalStr);
        if (
          !Number.isSafeInteger(idx) ||
          !Number.isSafeInteger(total) ||
          total <= 0 ||
          total > MAX_CHUNK_PARTS ||
          idx < 0 ||
          idx >= total
        ) {
          reportError('invalid-chunk');
          return;
        }
        const nowMs = nowFn();
        const payloadBytes = utf8ByteLength(payload);
        const chargeBytes = payloadBytes + CHUNK_PART_OVERHEAD_BYTES;
        let transfer = inbound.get(id);
        if (!transfer) {
          if (inbound.size >= 64) {
            sweepExpired(nowMs);
            if (inbound.size >= 64) {
              reportError('memory');
              return;
            }
          }
          transfer = {
            bytes: 0,
            parts: new Map(),
            total,
            updatedAt: nowMs,
          };
          inbound.set(id, transfer);
        } else if (transfer.total !== total || transfer.parts.has(idx)) {
          releaseTransfer(id);
          reportError('invalid-chunk');
          return;
        }

        if (transfer.bytes + chargeBytes > maxMessageBytes) {
          releaseTransfer(id);
          reportError('size');
          return;
        }
        if (options.budget) {
          const reserved = options.budget.reserve(chargeBytes, nowMs);
          if (!reserved) {
            releaseTransfer(id);
            reportError('memory');
            return;
          }
          // Guard against reentrant budget eviction having dropped this transfer during reserve().
          if (closed || inbound.get(id) !== transfer) {
            options.budget.release(chargeBytes);
            reportError('memory');
            return;
          }
        }

        transfer.parts.set(idx, payload);
        transfer.bytes += chargeBytes;
        transfer.updatedAt = nowMs;

        if (transfer.parts.size === transfer.total) {
          const ordered: string[] = [];
          for (let k = 0; k < transfer.total; k += 1) {
            ordered.push(transfer.parts.get(k) ?? '');
          }
          const fullText = ordered.join('');
          releaseTransfer(id);
          if (utf8ByteLength(fullText) > maxMessageBytes) {
            reportError('size');
            return;
          }
          let parsed: Record<string, unknown>;
          try {
            parsed = parseSafeWireObject(fullText);
          } catch {
            reportError('invalid-json');
            return;
          }
          options.onMessage?.(parsed);
        }
        return;
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = parseSafeWireObject(frame);
      } catch {
        reportError('invalid-json');
        return;
      }
      options.onMessage?.(parsed);
    },

    sendMessage: (message) => {
      if (closed || !options.sendFrame) return;
      const serialized = JSON.stringify(message);
      const totalBytes = utf8ByteLength(serialized);
      if (totalBytes <= chunkBytes && totalBytes <= maxSingleFrameBytes) {
        options.sendFrame(serialized);
        return;
      }
      transferSeq += 1;
      const transferId = `${idPrefix}_${transferSeq}`;
      const frameCap = Math.min(chunkBytes, maxSingleFrameBytes);
      const headerReserve = utf8ByteLength(
        `c:${transferId}:${MAX_CHUNK_PARTS}:${MAX_CHUNK_PARTS}:`
      );
      const payloadCap = Math.max(4, frameCap - headerReserve);
      const slices = sliceByUtf8Bytes(serialized, payloadCap);
      for (let i = 0; i < slices.length; i += 1) {
        options.sendFrame(`c:${transferId}:${i}:${slices.length}:${slices[i]}`);
      }
    },
  };
}
