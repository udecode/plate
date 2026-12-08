import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  encodeChunkAbort,
  isChunkFrame,
  normalizeChunkBytes,
  normalizeMaxDocumentBytes,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_MAX_DOCUMENT_BYTES_CEILING,
  type WireChunkBudget,
  type WireCreditPool,
} from '../sync/wire/chunking';
import { SYNC_MAX_MESSAGE_BYTES } from '../sync/wire/protocol';

/** Options for `createWorkspaceSocketCodec`. */
export type WorkspaceSocketCodecOptions = Readonly<{
  /** Optional shared aggregate inbound transfer budget across all sockets on one host. */
  budget?: WireChunkBudget;
  /** Per-chunk UTF-8 payload ceiling for outbound framed messages (default `256 KiB`). */
  chunkBytes?: number;
  /** Optional shared per-physical-socket credit pool across multiplexed channels. */
  creditPool?: WireCreditPool;
  /** Optional identifier prefix for minted transfer IDs. */
  idPrefix?: string;
  /** Maximum reassembled logical message byte budget (default `16 MiB`, max `64 MiB`). */
  maxMessageBytes?: number;
  /** Maximum single-frame UTF-8 byte ceiling (default `4 MiB`). */
  maxSingleFrameBytes?: number;
  /** Optional clock timestamp source for chunk transfer timeout tracking. */
  now?: () => number;
  /** Called for each validated complete logical JSON message received from the peer. */
  onMessage: (message: unknown) => void;
  /** Called when an inbound frame or transfer violates framing or size limits. */
  onProtocolError?: (reason: string) => void;
  /** Sends one raw UTF-8 text frame over the underlying socket. */
  sendFrame: (frame: string) => void;
}>;

/** Bidirectional chunked text codec shared by Workspace sockets, mux, and Worker DO hosts. */
export type WorkspaceSocketCodec = Readonly<{
  /** Resets active transfers and releases reserved memory/credit. */
  close: (abortReason?: string) => void;
  /** Feeds one inbound UTF-8 text frame (`c:` chunk frame or JSON message) from the peer. */
  receiveFrame: (frame: string) => void;
  /** Serializes and sends one logical message, chunking transparently past `chunkBytes`. */
  sendMessage: (message: unknown) => void;
}>;

const extractGrantGeneration = (message: unknown): number | null => {
  if (typeof message !== 'object' || message === null) return null;
  const rec = message as Readonly<{
    grantGeneration?: unknown;
    receipt?: Readonly<{ grantGeneration?: unknown }>;
    type?: unknown;
  }>;

  if (
    typeof rec.grantGeneration === 'number' &&
    Number.isSafeInteger(rec.grantGeneration) &&
    rec.grantGeneration >= 0
  ) {
    return rec.grantGeneration;
  }
  if (
    rec.type === 'workspace-receipt' &&
    typeof rec.receipt === 'object' &&
    rec.receipt !== null &&
    typeof rec.receipt.grantGeneration === 'number' &&
    Number.isSafeInteger(rec.receipt.grantGeneration) &&
    rec.receipt.grantGeneration >= 0
  ) {
    return rec.receipt.grantGeneration;
  }

  return null;
};

type WorkspaceOutboundMeta = Readonly<{
  docIds?: readonly string[];
  type?: string;
}>;

const isDocContentMessageType = (
  meta: WorkspaceOutboundMeta | undefined
): boolean =>
  meta?.type === 'doc-snapshot' ||
  meta?.type === 'doc-cohort' ||
  meta?.type === 'doc-blocks-data' ||
  meta?.type === 'doc-skeleton-data';

const extractOutboundMeta = (message: unknown): WorkspaceOutboundMeta => {
  if (typeof message !== 'object' || message === null) return {};
  const rec = message as Readonly<{
    docId?: unknown;
    ops?: unknown;
    type?: unknown;
  }>;
  const type = typeof rec.type === 'string' ? rec.type : undefined;

  if (typeof rec.docId === 'string') {
    return { docIds: [rec.docId], type };
  }
  if (type === 'doc-cohort' && Array.isArray(rec.ops)) {
    const docIds: string[] = [];

    for (const op of rec.ops) {
      if (
        typeof op === 'object' &&
        op !== null &&
        typeof (op as { docId?: unknown }).docId === 'string'
      ) {
        docIds.push((op as { docId: string }).docId);
      }
    }

    return { docIds, type };
  }

  return { type };
};

const extractSupersededDocIds = (message: unknown): Set<string> => {
  const affected = new Set<string>();

  if (typeof message !== 'object' || message === null) return affected;
  const rec = message as Readonly<{
    docId?: unknown;
    ops?: unknown;
    type?: unknown;
  }>;

  if (
    (rec.type === 'doc-revoked' ||
      rec.type === 'doc-unavailable' ||
      rec.type === 'doc-skeleton-invalidated') &&
    typeof rec.docId === 'string'
  ) {
    affected.add(rec.docId);

    return affected;
  }
  if (rec.type === 'doc-cohort' && Array.isArray(rec.ops)) {
    for (const op of rec.ops) {
      if (typeof op !== 'object' || op === null) continue;
      const entry = op as Readonly<{ docId?: unknown; op?: unknown }>;

      if (
        (entry.op === 'revoked' || entry.op === 'snapshot') &&
        typeof entry.docId === 'string'
      ) {
        affected.add(entry.docId);
      }
    }
  }

  return affected;
};

/**
 * Creates a bidirectional zero-escaping `c:` chunked text codec for Workspace wire
 * messages (`doc-snapshot`, atomic `doc-cohort`, `workspace-submit`, `doc-skeleton-data`,
 * `doc-blocks-data`), keeping every individual socket frame bounded while preserving
 * strict FIFO ordering and full SHA-256 integrity.
 */
export const createWorkspaceSocketCodec = (
  options: WorkspaceSocketCodecOptions
): WorkspaceSocketCodec => {
  const chunkBytes = normalizeChunkBytes(
    options.chunkBytes,
    SYNC_DEFAULT_CHUNK_BYTES
  );
  const maxMessageBytes = normalizeMaxDocumentBytes(
    options.maxMessageBytes,
    SYNC_MAX_DOCUMENT_BYTES_CEILING
  );
  const maxSingleFrameBytes = Math.min(
    SYNC_MAX_MESSAGE_BYTES,
    Math.max(
      chunkBytes + 4096,
      options.maxSingleFrameBytes ?? SYNC_MAX_MESSAGE_BYTES
    )
  );
  const budget = options.budget ?? createWireChunkBudget(maxMessageBytes * 2);

  const receiver = createWireChunkReceiver({
    budget,
    maxBytes: maxMessageBytes,
    maxChunkBytes: maxSingleFrameBytes,
    ...(options.now ? { now: options.now } : {}),
  });

  const sender = createWireChunkSender<WorkspaceOutboundMeta>({
    chunkBytes,
    creditPool: options.creditPool,
    idPrefix: options.idPrefix ?? 'w',
    maxQueuedBytes: Math.max(maxMessageBytes * 2, 32 * 1024 * 1024),
    onQueueOverflow: () => {
      options.onProtocolError?.('slow');
    },
    sendFrame: options.sendFrame,
  });

  let closed = false;
  let lastSentGrantGen = 0;

  const deliverJson = (rawJson: string): void => {
    let parsed: unknown;

    try {
      parsed = JSON.parse(rawJson);
    } catch {
      options.onProtocolError?.('invalid-json');

      return;
    }
    options.onMessage(parsed);
  };

  return Object.freeze({
    close: (abortReason?: string) => {
      if (closed) return;
      closed = true;
      receiver.reset();
      sender.clear(abortReason);
    },
    receiveFrame: (frame: string) => {
      if (closed) return;
      if (isChunkFrame(frame)) {
        const parsed = parseChunkFrame(frame);

        if (!parsed) {
          options.onProtocolError?.('malformed-chunk');

          return;
        }
        if (parsed.kind === 'ack') {
          if (!sender.onAck(parsed.transferId, parsed.ackedIndex)) {
            options.sendFrame(encodeChunkAbort(parsed.transferId, 'wake'));
          }

          return;
        }
        if (parsed.kind === 'abort') {
          if (!sender.onPeerAbort(parsed.transferId, parsed.reason)) {
            receiver.receive(frame);
          }

          return;
        }
        const res = receiver.receive(frame);

        if (res.kind === 'progress') {
          if (res.ackFrame) options.sendFrame(res.ackFrame);

          return;
        }
        if (res.kind === 'aborted') {
          if (res.abortFrame) options.sendFrame(res.abortFrame);
          options.onProtocolError?.(res.reason);

          return;
        }
        if (res.kind === 'complete') {
          options.sendFrame(res.ackFrame);
          deliverJson(res.payload);
        }

        return;
      }

      deliverJson(frame);
    },
    sendMessage: (message: unknown) => {
      if (closed) return;
      const grantGen = extractGrantGeneration(message);

      if (grantGen !== null && grantGen >= lastSentGrantGen) {
        const isBump = grantGen > lastSentGrantGen && lastSentGrantGen > 0;

        if (grantGen > lastSentGrantGen) {
          lastSentGrantGen = grantGen;
        }
        const supersededDocs = extractSupersededDocIds(message);

        if ((isBump || supersededDocs.size > 0) && supersededDocs.size > 0) {
          // Abort or drop ONLY document-content transfers for revoked/replaced docs so
          // unrelated still-authorized snapshots, RPC replies, and receipts stay intact.
          const isSupersededDocContent = (
            meta: WorkspaceOutboundMeta | undefined
          ): boolean =>
            isDocContentMessageType(meta) &&
            Boolean(meta?.docIds?.some((id) => supersededDocs.has(id)));

          sender.dropQueued(isSupersededDocContent);
          sender.abortInFlight('grant', isSupersededDocContent);
        }
      }
      sender.enqueue({
        meta: extractOutboundMeta(message),
        payload: JSON.stringify(message),
      });
    },
  });
};
