import { createSha256Hasher } from '../../core/sha256';
import {
  encodeChunkAbort,
  encodeChunkAck,
  encodeChunkData,
  encodeChunkStart,
  normalizeChunkBytes,
  parseChunkFrame,
  splitWirePayload,
  type SplitWirePayloadResult,
  SYNC_CHUNK_WINDOW,
  SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  SYNC_MIN_CHUNK_BYTES,
  utf8ByteLength,
  type WireChunkBudget,
  type WireCreditPool,
} from './chunk-codec';
import { SYNC_MAX_MESSAGE_BYTES } from './protocol';

export {
  createWireChunkBudget,
  createWireCreditPool,
  encodeChunkAbort,
  isChunkFrame,
  normalizeChunkBytes,
  normalizeMaxDocumentBytes,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  SYNC_MAX_CHUNK_BYTES,
  SYNC_MAX_CHUNKED_CHANGE_BYTES,
  SYNC_MAX_DOCUMENT_BYTES_CEILING,
  SYNC_MIN_CHUNK_BYTES,
  utf8ByteLength,
  type WireChunkBudget,
  type WireCreditPool,
} from './chunk-codec';

type WireChunkReceiveResult =
  | Readonly<{ ackFrame?: string; kind: 'progress'; transferId: string }>
  | Readonly<{
      ackFrame: string;
      kind: 'complete';
      payload: string;
      totalBytes: number;
      transferId: string;
    }>
  | Readonly<{
      abortFrame?: string;
      kind: 'aborted';
      reason: string;
      transferId: string;
      wasActive?: boolean;
    }>
  | Readonly<{ kind: 'invalid'; reason: string }>;

export type WireChunkReceiver = Readonly<{
  activeCount: () => number;
  receive: (frame: string) => WireChunkReceiveResult;
  reset: () => void;
}>;

export const createWireChunkReceiver = (
  options: Readonly<{
    budget?: WireChunkBudget;
    idleTimeoutMs?: number;
    maxBytes: number;
    maxChunkBytes?: number;
    maxConcurrent?: number;
    now?: () => number;
  }>
): WireChunkReceiver => {
  const { maxBytes } = options;
  const maxChunkBytes = options.maxChunkBytes ?? SYNC_MAX_MESSAGE_BYTES;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
  const idleTimeoutMs = Math.max(1000, options.idleTimeoutMs ?? 30_000);
  const now = options.now ?? Date.now;
  const { budget } = options;

  type ActiveTransfer = {
    expectedIndex: number;
    hasher: ReturnType<typeof createSha256Hasher>;
    lastActivityAt: number;
    parts: string[];
    receivedBytes: number;
    reservedBytes: number;
    sha256: string;
    totalBytes: number;
    totalChunks: number;
  };

  const active = new Map<string, ActiveTransfer>();
  let unregisterEvictor: (() => void) | null = null;

  const dropTransfer = (transferId: string): void => {
    const entry = active.get(transferId);

    if (!entry) return;
    active.delete(transferId);
    budget?.release(entry.reservedBytes);
    if (active.size === 0 && unregisterEvictor) {
      unregisterEvictor();
      unregisterEvictor = null;
    }
  };

  const evictStaleTransfers = (nowMs: number): void => {
    for (const [transferId, entry] of [...active.entries()]) {
      if (nowMs - entry.lastActivityAt > idleTimeoutMs) {
        dropTransfer(transferId);
      }
    }
  };

  const abortWith = (
    transferId: string,
    reason: string
  ): WireChunkReceiveResult => {
    dropTransfer(transferId);

    return {
      abortFrame: encodeChunkAbort(transferId, reason),
      kind: 'aborted',
      reason,
      transferId,
    };
  };

  return Object.freeze({
    activeCount: () => active.size,
    receive: (frame: string): WireChunkReceiveResult => {
      const parsed = parseChunkFrame(frame);

      if (!parsed) {
        return { kind: 'invalid', reason: 'malformed' };
      }

      if (parsed.kind === 'abort') {
        const wasActive = active.has(parsed.transferId);

        dropTransfer(parsed.transferId);

        return {
          kind: 'aborted',
          reason: parsed.reason,
          transferId: parsed.transferId,
          wasActive,
        };
      }

      if (parsed.kind === 'ack') {
        return { kind: 'invalid', reason: 'unexpected-ack' };
      }

      if (parsed.kind === 'start') {
        const nowMs = now();

        evictStaleTransfers(nowMs);
        if (active.has(parsed.transferId)) {
          return abortWith(parsed.transferId, 'duplicate');
        }
        if (parsed.totalBytes > maxBytes) {
          return abortWith(parsed.transferId, 'size');
        }
        // Bound chunk count to prevent tiny-chunk CPU/array DoS while allowing
        // up to 3 bytes of boundary slack per chunk for 4-byte UTF-8 sequences.
        const maxChunks = Math.max(
          16,
          Math.ceil(parsed.totalBytes / Math.max(1, SYNC_MIN_CHUNK_BYTES - 3)) +
            2
        );

        if (parsed.totalChunks > maxChunks) {
          return abortWith(parsed.transferId, 'chunks');
        }
        if (active.size >= maxConcurrent) {
          return abortWith(parsed.transferId, 'busy');
        }
        if (budget && !budget.reserve(parsed.totalBytes, nowMs)) {
          return abortWith(parsed.transferId, 'memory');
        }

        const wasEmpty = active.size === 0;

        active.set(parsed.transferId, {
          expectedIndex: 0,
          hasher: createSha256Hasher(),
          lastActivityAt: nowMs,
          parts: [],
          receivedBytes: 0,
          reservedBytes: parsed.totalBytes,
          sha256: parsed.sha256,
          totalBytes: parsed.totalBytes,
          totalChunks: parsed.totalChunks,
        });
        if (wasEmpty && budget?.registerEvictor) {
          unregisterEvictor = budget.registerEvictor(evictStaleTransfers);
        }

        return {
          kind: 'progress',
          transferId: parsed.transferId,
        };
      }

      // Data chunk
      const nowMs = now();

      evictStaleTransfers(nowMs);
      const entry = active.get(parsed.transferId);

      if (!entry) {
        return {
          abortFrame: encodeChunkAbort(parsed.transferId, 'unknown'),
          kind: 'aborted',
          reason: 'unknown',
          transferId: parsed.transferId,
        };
      }

      if (parsed.index !== entry.expectedIndex) {
        return abortWith(parsed.transferId, 'order');
      }

      const chunkByteLen = utf8ByteLength(parsed.data, maxChunkBytes);

      if (chunkByteLen < 0) {
        return abortWith(parsed.transferId, 'chunk-size');
      }

      if (entry.receivedBytes + chunkByteLen > entry.totalBytes) {
        return abortWith(parsed.transferId, 'overflow');
      }

      entry.lastActivityAt = nowMs;
      entry.parts.push(parsed.data);
      entry.hasher.update(parsed.data);
      entry.receivedBytes += chunkByteLen;
      entry.expectedIndex += 1;

      const ackFrame = encodeChunkAck(parsed.transferId, parsed.index);

      if (entry.expectedIndex < entry.totalChunks) {
        return {
          ackFrame,
          kind: 'progress',
          transferId: parsed.transferId,
        };
      }

      if (entry.receivedBytes !== entry.totalBytes) {
        return abortWith(parsed.transferId, 'length');
      }

      const actualDigest = entry.hasher.digestHex();

      if (actualDigest !== entry.sha256) {
        return abortWith(parsed.transferId, 'digest');
      }

      const payload = entry.parts.join('');

      dropTransfer(parsed.transferId);

      return {
        ackFrame,
        kind: 'complete',
        payload,
        totalBytes: entry.totalBytes,
        transferId: parsed.transferId,
      };
    },
    reset: () => {
      for (const transferId of [...active.keys()]) {
        dropTransfer(transferId);
      }
    },
  });
};

type OutboundQueuedItem<TMeta = undefined> = Readonly<{
  meta?: TMeta;
  payload: string;
  preSplit?: SplitWirePayloadResult;
  /** When true, send `payload` directly as a single unchunked frame regardless of `chunkBytes`. */
  unchunked?: boolean;
}>;

export type WireChunkSender<TMeta = undefined> = Readonly<{
  abortInFlight: (
    reason: string,
    predicate?: (meta: TMeta | undefined) => boolean
  ) => boolean;
  clear: (abortReason?: string) => void;
  /**
   * Drops trailing queued items matching `dropPredicate` (stopping at the first
   * non-matching barrier such as `grant`, `receipt`, or `event`), then enqueues `next`
   * at the tail to preserve strict FIFO ordering.
   */
  coalesceTail: (
    dropPredicate: (meta: TMeta | undefined) => boolean,
    next: OutboundQueuedItem<TMeta>,
    onDropped?: (meta: TMeta | undefined) => void
  ) => number;
  dropQueued: (predicate: (meta: TMeta | undefined) => boolean) => number;
  enqueue: (item: OutboundQueuedItem<TMeta>) => void;
  hasInFlight: () => boolean;
  inFlightMeta: () => TMeta | undefined;
  isIdle: () => boolean;
  onAck: (transferId: string, ackedIndex: number) => boolean;
  onPeerAbort: (transferId: string, reason: string) => boolean;
  queuedBytes: () => number;
  replaceQueued: (
    predicate: (meta: TMeta | undefined) => boolean,
    next: OutboundQueuedItem<TMeta>
  ) => boolean;
  /** Clears queued items and aborts any in-flight transfer without unsubscribing from `creditPool`. */
  reset: (abortReason?: string) => void;
  setChunkBytes: (bytes: number) => void;
}>;

export const createWireChunkSender = <TMeta = undefined>(
  options: Readonly<{
    chunkBytes?: number;
    creditPool?: WireCreditPool;
    idPrefix?: string;
    maxQueuedBytes?: number;
    onAbort?: (
      meta: TMeta | undefined,
      reason: string,
      fromPeer: boolean
    ) => void;
    onComplete?: (meta: TMeta | undefined) => void;
    onProgress?: (
      meta: TMeta | undefined,
      ackedIndex: number,
      totalChunks: number
    ) => void;
    onQueueOverflow?: (queuedBytes: number) => void;
    onTransferStart?: (meta: TMeta | undefined) => void;
    sendFrame: (frame: string) => void;
    windowChunks?: number;
  }>
): WireChunkSender<TMeta> => {
  let chunkBytes = normalizeChunkBytes(options.chunkBytes);
  const windowChunks = Math.max(1, options.windowChunks ?? SYNC_CHUNK_WINDOW);
  const maxQueuedBytes = Math.max(
    SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
    options.maxQueuedBytes ?? SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES
  );
  const { creditPool } = options;
  const idPrefix = options.idPrefix ?? 't';
  let seq = 0;

  type ActiveSend = {
    ackedIndex: number;
    chunkByteLengths: readonly number[];
    chunks: readonly string[];
    inFlightBytesByIndex: Map<number, number>;
    meta: TMeta | undefined;
    nextIndex: number;
    sha256: string;
    totalBytes: number;
    transferId: string;
  };

  type QueuedEntry = Readonly<{
    bytes: number;
    item: OutboundQueuedItem<TMeta>;
  }>;

  const queue: QueuedEntry[] = [];
  let totalQueuedBytes = 0;
  let inFlight: ActiveSend | null = null;

  const itemByteLength = (item: OutboundQueuedItem<TMeta>): number =>
    item.preSplit ? item.preSplit.totalBytes : utf8ByteLength(item.payload);

  const releaseAllCredit = (active: ActiveSend): void => {
    if (!creditPool) return;
    let total = 0;

    for (const bytes of active.inFlightBytesByIndex.values()) {
      total += bytes;
    }
    active.inFlightBytesByIndex.clear();
    if (total > 0) creditPool.release(total);
  };

  const pumpWindow = (): void => {
    if (inFlight === null) return;
    const current = inFlight;

    while (
      current.nextIndex < current.chunks.length &&
      current.nextIndex - current.ackedIndex <= windowChunks
    ) {
      const idx = current.nextIndex;
      const bytes = current.chunkByteLengths[idx];

      if (creditPool && !creditPool.reserve(bytes)) {
        return;
      }
      if (creditPool) {
        current.inFlightBytesByIndex.set(idx, bytes);
      }
      current.nextIndex += 1;
      options.sendFrame(
        encodeChunkData(current.transferId, idx, current.chunks[idx])
      );
    }
  };

  const drainQueue = (): void => {
    while (inFlight === null && queue.length > 0) {
      const entry = queue.shift();

      if (!entry) break;
      totalQueuedBytes = Math.max(0, totalQueuedBytes - entry.bytes);
      const next = entry.item;

      if (next.unchunked === true || entry.bytes <= chunkBytes) {
        options.sendFrame(next.payload);
        options.onComplete?.(next.meta);
        continue;
      }

      const split = next.preSplit ?? splitWirePayload(next.payload, chunkBytes);

      if (split.chunks.length <= 1 && split.totalBytes <= chunkBytes) {
        options.sendFrame(next.payload);
        options.onComplete?.(next.meta);
        continue;
      }

      seq += 1;
      const transferId = `${idPrefix}${seq.toString(36)}`;
      const chunkByteLengths = split.chunks.map((c) => utf8ByteLength(c));

      inFlight = {
        ackedIndex: -1,
        chunkByteLengths,
        chunks: split.chunks,
        inFlightBytesByIndex: new Map(),
        meta: next.meta,
        nextIndex: 0,
        sha256: split.sha256,
        totalBytes: split.totalBytes,
        transferId,
      };
      options.onTransferStart?.(next.meta);
      options.sendFrame(
        encodeChunkStart(
          transferId,
          split.totalBytes,
          split.chunks.length,
          split.sha256
        )
      );
      pumpWindow();
      break;
    }
  };

  const resetInternal = (abortReason?: string): void => {
    queue.length = 0;
    totalQueuedBytes = 0;
    if (inFlight !== null) {
      const aborted = inFlight;

      inFlight = null;
      releaseAllCredit(aborted);
      if (abortReason) {
        options.sendFrame(encodeChunkAbort(aborted.transferId, abortReason));
      }
      options.onAbort?.(aborted.meta, abortReason ?? 'clear', false);
    }
  };

  const checkQueueOverflow = (): void => {
    if (totalQueuedBytes > maxQueuedBytes) {
      options.onQueueOverflow?.(totalQueuedBytes);
    }
  };

  const unsubscribeCredit = creditPool?.onCreditAvailable(() => {
    if (inFlight !== null) pumpWindow();
  });

  return Object.freeze({
    abortInFlight: (
      reason: string,
      predicate?: (meta: TMeta | undefined) => boolean
    ): boolean => {
      if (inFlight === null) return false;
      if (predicate && !predicate(inFlight.meta)) return false;
      const aborted = inFlight;

      inFlight = null;
      releaseAllCredit(aborted);
      options.sendFrame(encodeChunkAbort(aborted.transferId, reason));
      options.onAbort?.(aborted.meta, reason, false);
      drainQueue();

      return true;
    },
    clear: (abortReason?: string) => {
      resetInternal(abortReason);
      unsubscribeCredit?.();
    },
    coalesceTail: (
      dropPredicate: (meta: TMeta | undefined) => boolean,
      next: OutboundQueuedItem<TMeta>,
      onDropped?: (meta: TMeta | undefined) => void
    ): number => {
      let dropped = 0;

      while (queue.length > 0) {
        const tail = queue.at(-1);

        if (!tail || !dropPredicate(tail.item.meta)) break;
        queue.pop();
        totalQueuedBytes = Math.max(0, totalQueuedBytes - tail.bytes);
        dropped += 1;
        onDropped?.(tail.item.meta);
      }

      const bytes = itemByteLength(next);

      if (totalQueuedBytes + bytes > maxQueuedBytes) {
        options.onQueueOverflow?.(totalQueuedBytes + bytes);

        return dropped;
      }

      queue.push({ bytes, item: next });
      totalQueuedBytes += bytes;
      drainQueue();
      checkQueueOverflow();

      return dropped;
    },
    dropQueued: (predicate: (meta: TMeta | undefined) => boolean): number => {
      let dropped = 0;

      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (predicate(queue[i].item.meta)) {
          totalQueuedBytes = Math.max(0, totalQueuedBytes - queue[i].bytes);
          queue.splice(i, 1);
          dropped += 1;
        }
      }

      return dropped;
    },
    enqueue: (item: OutboundQueuedItem<TMeta>) => {
      // Zero-allocation fast path: every UTF-16 code unit encodes to at most 3 UTF-8 bytes,
      // so an idle sender with a small or unchunked frame skips byte-scanning and queueing.
      if (
        inFlight === null &&
        queue.length === 0 &&
        (item.unchunked === true ||
          (!item.preSplit && item.payload.length * 3 <= chunkBytes))
      ) {
        options.sendFrame(item.payload);
        options.onComplete?.(item.meta);

        return;
      }
      const bytes = itemByteLength(item);

      if (inFlight !== null && totalQueuedBytes + bytes > maxQueuedBytes) {
        options.onQueueOverflow?.(totalQueuedBytes + bytes);

        return;
      }

      queue.push({ bytes, item });
      totalQueuedBytes += bytes;
      drainQueue();
      checkQueueOverflow();
    },
    hasInFlight: () => inFlight !== null,
    inFlightMeta: () => inFlight?.meta,
    isIdle: () => inFlight === null && queue.length === 0,
    onAck: (transferId: string, ackedIndex: number): boolean => {
      if (inFlight === null || inFlight.transferId !== transferId) {
        return false;
      }
      const current = inFlight;

      if (ackedIndex < current.ackedIndex || ackedIndex >= current.nextIndex) {
        return true;
      }

      if (creditPool) {
        let freed = 0;

        for (let i = current.ackedIndex + 1; i <= ackedIndex; i += 1) {
          const bytes = current.inFlightBytesByIndex.get(i);

          if (bytes !== undefined) {
            freed += bytes;
            current.inFlightBytesByIndex.delete(i);
          }
        }
        if (freed > 0) creditPool.release(freed);
      }

      current.ackedIndex = ackedIndex;
      options.onProgress?.(current.meta, ackedIndex, current.chunks.length);

      if (ackedIndex >= current.chunks.length - 1) {
        inFlight = null;
        releaseAllCredit(current);
        options.onComplete?.(current.meta);
        drainQueue();
      } else {
        pumpWindow();
      }

      return true;
    },
    onPeerAbort: (transferId: string, reason: string): boolean => {
      if (inFlight === null || inFlight.transferId !== transferId) {
        return false;
      }
      const aborted = inFlight;

      inFlight = null;
      releaseAllCredit(aborted);
      options.onAbort?.(aborted.meta, reason, true);
      drainQueue();

      return true;
    },
    queuedBytes: () => totalQueuedBytes,
    replaceQueued: (
      predicate: (meta: TMeta | undefined) => boolean,
      next: OutboundQueuedItem<TMeta>
    ): boolean => {
      for (let i = queue.length - 1; i >= 0; i -= 1) {
        if (predicate(queue[i].item.meta)) {
          const nextBytes = itemByteLength(next);

          totalQueuedBytes = Math.max(
            0,
            totalQueuedBytes - queue[i].bytes + nextBytes
          );
          queue[i] = { bytes: nextBytes, item: next };
          checkQueueOverflow();

          return true;
        }
      }

      return false;
    },
    reset: (abortReason?: string) => {
      resetInternal(abortReason);
    },
    setChunkBytes: (bytes: number) => {
      chunkBytes = normalizeChunkBytes(bytes, chunkBytes);
    },
  });
};
