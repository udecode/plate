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

const UINT_RE = /^\d+$/;

const DEFAULT_CHUNK_BYTES = 256 * 1024;
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_FRAME_BYTES = 4 * 1024 * 1024;

const textEncoder =
  typeof TextEncoder === 'function' ? new TextEncoder() : null;
const textDecoder =
  typeof TextDecoder === 'function' ? new TextDecoder() : null;

function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x8_00) bytes += 2;
    else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (textDecoder) return textDecoder.decode(bytes);
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    i += 1;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i];
      i += 1;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      i += 2;
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i];
      const b2 = bytes[i + 1];
      const b3 = bytes[i + 2];
      i += 3;
      const cp =
        (((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f)) -
        0x1_00_00;
      out += String.fromCharCode(0xd8_00 | (cp >> 10), 0xdc_00 | (cp & 0x3_ff));
    } else {
      out += '\uFFFD';
    }
  }
  return out;
}

/**
 * Creates a validated JSON & chunked-frame codec for workspace multiplexed
 * WebSocket frames, supporting both direct `{ encode, decode }` and streaming
 * `{ receiveFrame, sendMessage, close }` with shared memory budgets.
 */
export function createWorkspaceSocketCodec(
  options: WorkspaceSocketCodecOptions = {}
): WorkspaceSocketCodec {
  const maxDirectBytes =
    options.maxBytes ?? options.maxSingleFrameBytes ?? 256 * 1024;
  const maxSingleFrameBytes =
    options.maxSingleFrameBytes ??
    options.maxBytes ??
    DEFAULT_MAX_SINGLE_FRAME_BYTES;
  const maxMessageBytes = Math.min(
    64 * 1024 * 1024,
    options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES
  );
  const chunkBytes = Math.max(
    64,
    Math.min(maxSingleFrameBytes, options.chunkBytes ?? DEFAULT_CHUNK_BYTES)
  );
  const maxChunks = Math.max(
    1,
    Math.min(4096, Math.ceil(maxMessageBytes / 64))
  );
  const maxLocalBufferedBytes = Math.max(
    maxMessageBytes,
    options.budget?.maxBytes ?? DEFAULT_MAX_MESSAGE_BYTES
  );
  const idPrefix = options.idPrefix ?? 'ws';
  const nowFn = options.now ?? (() => Date.now());
  let transferSeq = 0;
  let totalBufferedBytes = 0;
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
    totalBufferedBytes = Math.max(0, totalBufferedBytes - entry.bytes);
    options.budget?.release(entry.bytes);
  };

  const evictAll = (): void => {
    for (const id of [...inbound.keys()]) {
      releaseTransfer(id);
    }
  };

  const unregisterEvictor = options.budget?.registerEvictor?.((nowMs) => {
    for (const [id, entry] of [...inbound.entries()]) {
      if (nowMs - entry.updatedAt > 30_000) {
        releaseTransfer(id);
      }
    }
  });

  const parseSafeJsonObject = (text: string): Record<string, unknown> => {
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
    return parsed as Record<string, unknown>;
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
      const text = typeof raw === 'string' ? raw : decodeUtf8(raw);
      if (utf8ByteLength(text) > maxDirectBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxDirectBytes})`
        );
      }
      const parsed = parseSafeJsonObject(text);
      const msgType = parsed.type;
      if (typeof msgType !== 'string' || !VALID_WIRE_TYPES.has(msgType)) {
        throw new TypeError(
          `Unknown workspace wire message type "${String(msgType)}"`
        );
      }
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
      const frameBytes = utf8ByteLength(frame);
      if (frameBytes > maxSingleFrameBytes) {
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
          !UINT_RE.test(idxStr) ||
          !UINT_RE.test(totalStr)
        ) {
          reportError('invalid-chunk');
          return;
        }
        const idx = Number.parseInt(idxStr, 10);
        const total = Number.parseInt(totalStr, 10);
        if (
          !Number.isSafeInteger(idx) ||
          !Number.isSafeInteger(total) ||
          total <= 0 ||
          total > maxChunks ||
          idx < 0 ||
          idx >= total
        ) {
          reportError('invalid-chunk');
          return;
        }
        const payloadBytes = utf8ByteLength(payload);
        let transfer = inbound.get(id);
        if (!transfer) {
          if (inbound.size >= 64) {
            reportError('memory');
            return;
          }
          transfer = {
            bytes: 0,
            parts: new Map<number, string>(),
            total,
            updatedAt: nowFn(),
          };
          inbound.set(id, transfer);
        } else if (transfer.total !== total || transfer.parts.has(idx)) {
          releaseTransfer(id);
          reportError('invalid-chunk');
          return;
        }

        if (transfer.bytes + payloadBytes > maxMessageBytes) {
          releaseTransfer(id);
          reportError('size');
          return;
        }
        if (totalBufferedBytes + payloadBytes > maxLocalBufferedBytes) {
          releaseTransfer(id);
          reportError('memory');
          return;
        }
        if (options.budget && !options.budget.reserve(payloadBytes, nowFn())) {
          releaseTransfer(id);
          reportError('memory');
          return;
        }

        transfer.parts.set(idx, payload);
        transfer.bytes += payloadBytes;
        totalBufferedBytes += payloadBytes;
        transfer.updatedAt = nowFn();

        if (transfer.parts.size === transfer.total) {
          const ordered: string[] = [];
          for (let i = 0; i < transfer.total; i += 1) {
            ordered.push(transfer.parts.get(i) ?? '');
          }
          const fullText = ordered.join('');
          releaseTransfer(id);
          let parsed: Record<string, unknown>;
          try {
            parsed = parseSafeJsonObject(fullText);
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
        parsed = parseSafeJsonObject(frame);
      } catch {
        reportError('invalid-json');
        return;
      }
      options.onMessage?.(parsed);
    },

    sendMessage: (message) => {
      if (closed || !options.sendFrame) return;
      const serialized = JSON.stringify(message);
      const maxFrameBytes = Math.min(chunkBytes, maxSingleFrameBytes);
      const totalBytes = utf8ByteLength(serialized);
      if (totalBytes <= maxFrameBytes) {
        options.sendFrame(serialized);
        return;
      }
      transferSeq += 1;
      const transferId = `${idPrefix}_${transferSeq}`;
      // Account for worst-case chunk header `c:<id>:<idx>:<total>:` bytes inside maxFrameBytes.
      const headerReserve = utf8ByteLength(`c:${transferId}:9999:9999:`);
      const maxPayloadBytes = Math.max(16, maxFrameBytes - headerReserve);
      const slices: string[] = [];
      let offset = 0;
      while (offset < serialized.length) {
        let end = offset;
        let usedBytes = 0;
        while (end < serialized.length) {
          const code = serialized.charCodeAt(end);
          const isHighSurrogate =
            code >= 0xd8_00 && code <= 0xdb_ff && end + 1 < serialized.length;
          const charLen = isHighSurrogate ? 2 : 1;
          const charBytes = isHighSurrogate
            ? 4
            : code < 0x80
              ? 1
              : code < 0x8_00
                ? 2
                : 3;
          if (end > offset && usedBytes + charBytes > maxPayloadBytes) {
            break;
          }
          usedBytes += charBytes;
          end += charLen;
        }
        slices.push(serialized.slice(offset, end));
        offset = end;
      }
      for (let i = 0; i < slices.length; i += 1) {
        options.sendFrame(`c:${transferId}:${i}:${slices.length}:${slices[i]}`);
      }
    },
  };
}
