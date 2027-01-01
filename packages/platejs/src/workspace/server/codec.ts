import { isRecord, utf8ByteLength } from '../../internal/engine-kit';
import type {
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import { assertSafeValueGraph } from '../value-utils.internal';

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

const MAX_CHUNK_PARTS = 4096;
const MAX_TRANSFERS = 64;
const TRANSFER_TTL_MS = 30_000;
const CHUNK_PART_OVERHEAD_BYTES = 64;
const KIB = 1024;
const MIB = 1024 * KIB;
/** `c:<transfer id>:<index>:<total>:` in front of every part of a message that is too big for one frame. */
const CHUNK_HEADER_RE = /^c:([^:]{1,64}):(0|[1-9]\d*):(0|[1-9]\d*):/;

const textEncoder = new TextEncoder();
// A part can start with U+FEFF, which the decoder drops by default.
const partDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

export function readPositive(
  raw: number | undefined,
  fallback: number,
  name: string
): number {
  if (raw !== undefined && (!Number.isFinite(raw) || raw <= 0)) {
    throw new RangeError(
      `Invalid ${name} "${String(raw)}": expected positive finite number`
    );
  }
  return Math.max(1, Math.floor(raw ?? fallback));
}

/** Cuts text into parts of at most `maxBytes` UTF-8 bytes without cutting a character. */
function sliceByUtf8Bytes(text: string, maxBytes: number): string[] {
  const bytes = textEncoder.encode(text);
  const parts: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + maxBytes);
    // Every byte of a character but its first one is 0b10xxxxxx.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
    parts.push(partDecoder.decode(bytes.subarray(start, end)));
    start = end;
  }
  return parts;
}

const isWireType = (type: unknown): boolean =>
  typeof type === 'string' && VALID_WIRE_TYPES.has(type);

function parseWireMessage(
  text: string
): WorkspaceWireClientMessage | WorkspaceWireServerMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SyntaxError('Invalid workspace wire JSON frame');
  }
  if (!isRecord(parsed)) {
    throw new TypeError('Workspace wire frame must be a JSON object');
  }
  assertSafeValueGraph(parsed, 32, 'workspace wire frame');
  if (!isWireType(parsed.type)) {
    throw new TypeError(
      `Unknown workspace wire message type "${String(parsed.type)}"`
    );
  }
  return parsed as unknown as WorkspaceWireServerMessage;
}

interface Transfer {
  bytes: number;
  readonly parts: Map<number, string>;
  readonly total: number;
  updatedAt: number;
}

/**
 * Creates a validated JSON & chunked-frame codec for workspace multiplexed
 * WebSocket frames, supporting both direct `{ encode, decode }` and streaming
 * `{ receiveFrame, sendMessage, close }` with shared memory budgets.
 */
export function createWorkspaceSocketCodec(
  options: WorkspaceSocketCodecOptions = {}
): WorkspaceSocketCodec {
  const { budget, idPrefix = 'ws', now = () => Date.now() } = options;
  const maxDirectBytes = readPositive(
    options.maxBytes ?? options.maxSingleFrameBytes,
    256 * KIB,
    'maxBytes'
  );
  const maxFrameBytes = readPositive(
    options.maxSingleFrameBytes ?? options.maxBytes,
    4 * MIB,
    'maxSingleFrameBytes'
  );
  const maxMessageBytes = Math.min(
    64 * MIB,
    readPositive(options.maxMessageBytes, 16 * MIB, 'maxMessageBytes')
  );
  const chunkBytes = Math.min(
    maxFrameBytes,
    Math.max(64, readPositive(options.chunkBytes, 256 * KIB, 'chunkBytes'))
  );
  const inbound = new Map<string, Transfer>();
  let transferSeq = 0;
  let isClosed = false;

  const releaseTransfer = (id: string): void => {
    const transfer = inbound.get(id);
    if (transfer && inbound.delete(id)) budget?.release(transfer.bytes);
  };
  const sweepExpired = (nowMs: number): void => {
    for (const [id, { updatedAt }] of [...inbound]) {
      if (nowMs - updatedAt > TRANSFER_TTL_MS) releaseTransfer(id);
    }
  };
  const unregisterEvictor = budget?.registerEvictor?.(sweepExpired);

  const reportError = (reason: string): void => {
    if (!options.onProtocolError) {
      throw new Error(`Workspace socket protocol error: ${reason}`);
    }
    options.onProtocolError(reason);
  };

  const assertDirectSize = (bytes: number): void => {
    if (bytes > maxDirectBytes) {
      throw new RangeError(
        `Workspace wire frame exceeds maxBytes (${maxDirectBytes})`
      );
    }
  };

  const deliver = (text: string): void => {
    let message: ReturnType<typeof parseWireMessage>;
    try {
      message = parseWireMessage(text);
    } catch {
      reportError('invalid-json');
      return;
    }
    options.onMessage?.(message);
  };

  const receiveChunk = (frame: string): void => {
    const header = CHUNK_HEADER_RE.exec(frame);
    const index = Number(header?.[2]);
    const total = Number(header?.[3]);
    if (!header || index >= total || total > MAX_CHUNK_PARTS) {
      reportError('invalid-chunk');
      return;
    }
    const id = header[1];
    const part = frame.slice(header[0].length);
    const bytes = utf8ByteLength(part) + CHUNK_PART_OVERHEAD_BYTES;
    const nowMs = now();
    if (!inbound.has(id) && inbound.size >= MAX_TRANSFERS) {
      sweepExpired(nowMs);
      if (inbound.size >= MAX_TRANSFERS) {
        reportError('memory');
        return;
      }
    }
    const transfer: Transfer = inbound.get(id) ?? {
      bytes: 0,
      parts: new Map(),
      total,
      updatedAt: nowMs,
    };
    inbound.set(id, transfer);
    const refuse = (reason: string): void => {
      releaseTransfer(id);
      reportError(reason);
    };
    if (transfer.total !== total || transfer.parts.has(index)) {
      refuse('invalid-chunk');
      return;
    }
    if (transfer.bytes + bytes > maxMessageBytes) {
      refuse('size');
      return;
    }
    if (budget && !budget.reserve(bytes, nowMs)) {
      refuse('memory');
      return;
    }
    // To find room, the budget can evict this very transfer.
    if (isClosed || inbound.get(id) !== transfer) {
      budget?.release(bytes);
      reportError('memory');
      return;
    }
    transfer.parts.set(index, part);
    transfer.bytes += bytes;
    transfer.updatedAt = nowMs;
    if (transfer.parts.size < total) return;
    releaseTransfer(id);
    const parts = [...transfer.parts].sort(([a], [b]) => a - b);
    deliver(parts.map(([, text]) => text).join(''));
  };

  return {
    close: () => {
      if (isClosed) return;
      isClosed = true;
      for (const id of [...inbound.keys()]) releaseTransfer(id);
      unregisterEvictor?.();
    },

    decode: (raw) => {
      const isText = typeof raw === 'string';
      assertDirectSize(isText ? utf8ByteLength(raw) : raw.byteLength);
      return parseWireMessage(isText ? raw : new TextDecoder().decode(raw));
    },

    encode: (message) => {
      if (!isWireType(message?.type)) {
        throw new TypeError('Invalid workspace wire message');
      }
      const encoded = JSON.stringify(message);
      assertDirectSize(utf8ByteLength(encoded));
      return encoded;
    },

    receiveFrame: (frame) => {
      if (isClosed) return;
      if (typeof frame !== 'string') {
        reportError('invalid-json');
        return;
      }
      if (utf8ByteLength(frame) > Math.min(maxFrameBytes, maxMessageBytes)) {
        reportError('size');
        return;
      }
      if (frame.startsWith('c:')) receiveChunk(frame);
      else deliver(frame);
    },

    sendMessage: (message) => {
      if (isClosed || !options.sendFrame) return;
      const text = JSON.stringify(message);
      if (utf8ByteLength(text) <= chunkBytes) {
        options.sendFrame(text);
        return;
      }
      transferSeq += 1;
      const id = `${idPrefix}_${transferSeq}`;
      const longest = `c:${id}:${MAX_CHUNK_PARTS}:${MAX_CHUNK_PARTS}:`;
      const partBytes = Math.max(4, chunkBytes - utf8ByteLength(longest));
      const parts = sliceByUtf8Bytes(text, partBytes);
      for (const [index, part] of parts.entries()) {
        options.sendFrame(`c:${id}:${index}:${parts.length}:${part}`);
      }
    },
  };
}
