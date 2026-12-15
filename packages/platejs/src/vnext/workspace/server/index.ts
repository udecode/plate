import {
  cloneValue,
  type DocumentValue,
  type EditorLensPort,
  isSafeObjectKey,
} from '../../core';
import { extractDocumentBodyText } from '../query';
import { WorkspaceStore } from '../store';
import {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
  parseDocId,
  type ShapeCursor,
  type ShapeSpec,
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from '../types';

/** Workspace-level access granted to a principal. */
export type WorkspaceAccessLevel = 'edit' | 'none' | 'read' | 'suggest';

/** Fail-closed grant governing Shape visibility, summary redaction, and writes. */
export interface WorkspaceGrant {
  readonly access?: WorkspaceAccessLevel;
  readonly actor: string;
  readonly allowDoc?: (summary: DocSummary) => boolean;
  readonly canReadDocument?: (
    docId: DocId,
    summary: DocSummary | null
  ) => boolean;
  readonly canWriteDocument?: (
    docId: DocId,
    summary: DocSummary | null
  ) => boolean;
  readonly grantGeneration?: number;
  readonly lens?: (
    docId: DocId,
    summary: DocSummary | null
  ) => EditorLensPort | null;
  readonly projectSummary?: (summary: DocSummary) => DocSummary;
  readonly projectionKey?: string;
  readonly scope?: Readonly<Record<string, unknown>>;
}

/** Stored document record held by a `WorkspaceServerStorage` backend. */
export interface WorkspaceServerStorageEntry {
  readonly docId: DocId;
  readonly document?: DocumentValue;
  readonly summary: DocSummary;
  readonly updatedAt: number;
  readonly version: number;
}

/** Atomic batch write operation supported by `WorkspaceServerStorage.batch`. */
export type WorkspaceServerStorageBatchOp =
  | Readonly<{ entry: WorkspaceServerStorageEntry; op: 'put' }>
  | Readonly<{ docId: DocId; op: 'delete' }>;

/** Persistence port backing `WorkspaceSyncServer` (memory, DO SQLite, Postgres, etc.). */
export interface WorkspaceServerStorage {
  readonly batch?: (
    ops: readonly WorkspaceServerStorageBatchOp[]
  ) => Promise<void> | void;
  readonly delete: (docId: DocId) => Promise<void> | void;
  readonly get: (
    docId: DocId
  ) =>
    | Promise<WorkspaceServerStorageEntry | null | undefined>
    | WorkspaceServerStorageEntry
    | null
    | undefined;
  readonly list: () =>
    | Promise<readonly WorkspaceServerStorageEntry[]>
    | readonly WorkspaceServerStorageEntry[];
  readonly put: (entry: WorkspaceServerStorageEntry) => Promise<void> | void;
}

/** Input accepted by `WorkspaceSyncServer.putDocument`. */
export interface WorkspacePutDocumentInput {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly docId?: string;
  readonly document?: DocumentValue;
  readonly id?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly tags?: readonly string[];
  readonly title?: string;
  readonly updatedAt?: number;
}

/** Request payload for `WorkspaceSyncServer.syncShape`. */
export interface WorkspaceShapeSyncRequest {
  readonly cursor?: ShapeCursor | null;
  readonly grant: WorkspaceGrant;
  readonly shape: ShapeSpec;
}

/** Response returned by `WorkspaceSyncServer.syncShape`. */
export type WorkspaceShapeSyncResult =
  | Readonly<{
      control: 'up-to-date';
      cursor: ShapeCursor;
      docs: readonly DocSummary[];
      grantGeneration: number;
      ops: readonly WorkspaceShapeOp[];
    }>
  | Readonly<{
      control: 'must-refetch';
      grantGeneration: number;
      handle: string;
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
    }>;

/** Peer connection handle returned by `WorkspaceSyncServer.connect`. */
export interface WorkspacePeerHandle {
  readonly close: () => void;
  readonly peerId: string;
  readonly send: (message: WorkspaceWireClientMessage) => Promise<void>;
}

/** Configuration options for `createWorkspaceSyncServer`. */
export interface CreateWorkspaceSyncServerOptions {
  readonly authorize?: (req: {
    readonly actor?: string;
    readonly token?: string;
  }) => WorkspaceGrant | null | Promise<WorkspaceGrant | null>;
  readonly maxLogEntries?: number;
  readonly storage?: WorkspaceServerStorage;
}

/** Authoritative multi-document Shape sync server enforcing project-before-filter ACLs. */
export interface WorkspaceSyncServer {
  readonly connect: (
    req: {
      readonly actor?: string;
      readonly grant?: WorkspaceGrant;
      readonly token?: string;
    },
    handlers: Readonly<{
      onClose: (reason?: string) => void;
      onMessage: (message: WorkspaceWireServerMessage) => void;
    }>
  ) => WorkspacePeerHandle;
  readonly deleteDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<boolean>;
  readonly dispose: () => void;
  readonly getDocument: (
    docId: string,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry | null>;
  readonly putDocument: (
    input: WorkspacePutDocumentInput,
    grant?: WorkspaceGrant
  ) => Promise<WorkspaceServerStorageEntry>;
  readonly syncShape: (
    request: WorkspaceShapeSyncRequest
  ) => Promise<WorkspaceShapeSyncResult>;
}

/** Bidirectional codec for workspace multiplexed WebSocket wire frames. */
export interface WorkspaceSocketCodec {
  readonly decode: (
    raw: string | Uint8Array
  ) => WorkspaceWireClientMessage | WorkspaceWireServerMessage;
  readonly encode: (
    message: WorkspaceWireClientMessage | WorkspaceWireServerMessage
  ) => string;
}

const VALID_WIRE_TYPES = new Set([
  'doc-close',
  'doc-open',
  'error',
  'ping',
  'pong',
  'shape-delta',
  'shape-reset',
  'shape-subscribe',
  'shape-sync',
  'shape-unsubscribe',
  'workspace-submit',
]);

function hasUnsafeKeys(value: unknown, depth = 0): boolean {
  if (depth > 32 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeKeys(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (!isSafeObjectKey(key)) return true;
    if (hasUnsafeKeys((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

/** Creates a validated JSON codec for workspace multiplexed WebSocket frames. */
export function createWorkspaceSocketCodec(options?: {
  readonly maxBytes?: number;
}): WorkspaceSocketCodec {
  const maxBytes = options?.maxBytes ?? 256 * 1024;
  const decoder = new TextDecoder();

  return {
    decode: (raw) => {
      const text = typeof raw === 'string' ? raw : decoder.decode(raw);
      if (text.length > maxBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxBytes})`
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new SyntaxError('Invalid workspace wire JSON frame');
      }
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        hasUnsafeKeys(parsed)
      ) {
        throw new TypeError('Workspace wire frame must be a safe JSON object');
      }
      const msgType = (parsed as Record<string, unknown>).type;
      if (typeof msgType !== 'string' || !VALID_WIRE_TYPES.has(msgType)) {
        throw new TypeError(
          `Unknown workspace wire message type "${String(msgType)}"`
        );
      }
      return parsed as WorkspaceWireClientMessage | WorkspaceWireServerMessage;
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
      if (encoded.length > maxBytes) {
        throw new RangeError(
          `Workspace wire frame exceeds maxBytes (${maxBytes})`
        );
      }
      return encoded;
    },
  };
}

/** Creates an in-memory `WorkspaceServerStorage` instance. */
export function memoryWorkspaceStorage(): WorkspaceServerStorage {
  const entries = new Map<DocId, WorkspaceServerStorageEntry>();
  return {
    batch: (ops) => {
      for (const item of ops) {
        if (item.op === 'delete') {
          entries.delete(item.docId);
        } else {
          entries.set(item.entry.docId, cloneValue(item.entry));
        }
      }
    },
    delete: (docId) => {
      entries.delete(docId);
    },
    get: (docId) => {
      const hit = entries.get(docId);
      return hit ? cloneValue(hit) : null;
    },
    list: () => [...entries.values()].map((e) => cloneValue(e)),
    put: (entry) => {
      entries.set(entry.docId, cloneValue(entry));
    },
  };
}

function fnv1a32(input: string): string {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function computeShapeHandle(shape: ShapeSpec, projectionKey: string): string {
  const canonical = JSON.stringify({
    kind: shape.kind ?? 'docs',
    limit: shape.limit ?? null,
    projectionKey,
    where: shape.where ?? null,
  });
  return `shp_${fnv1a32(canonical)}`;
}

function canReadEntry(grant: WorkspaceGrant, summary: DocSummary): boolean {
  if (grant.access === 'none') return false;
  if (typeof grant.canReadDocument === 'function') {
    try {
      if (!grant.canReadDocument(summary.id, summary)) return false;
    } catch {
      return false;
    }
  }
  if (typeof grant.allowDoc === 'function') {
    try {
      if (!grant.allowDoc(summary)) return false;
    } catch {
      return false;
    }
  }
  if (
    !grant.canReadDocument &&
    !grant.allowDoc &&
    grant.scope &&
    Object.hasOwn(grant.scope, 'tenant') &&
    summary.properties.tenant !== grant.scope.tenant
  ) {
    return false;
  }
  return true;
}

function projectSummaryForGrant(
  grant: WorkspaceGrant,
  summary: DocSummary
): DocSummary | null {
  if (!canReadEntry(grant, summary)) return null;
  if (typeof grant.projectSummary !== 'function') {
    return cloneValue(summary);
  }
  try {
    return cloneValue(grant.projectSummary(cloneValue(summary)));
  } catch {
    return null;
  }
}

function canWriteEntry(
  grant: WorkspaceGrant,
  docId: DocId,
  summary: DocSummary | null
): boolean {
  if (grant.access === 'none' || grant.access === 'read') return false;
  if (typeof grant.canWriteDocument === 'function') {
    try {
      if (!grant.canWriteDocument(docId, summary)) return false;
    } catch {
      return false;
    }
  }
  if (summary && !canReadEntry(grant, summary)) return false;
  return true;
}

interface ShapeLogRecord {
  readonly docId: DocId;
  readonly op: 'delete' | 'upsert';
  readonly seq: number;
  readonly summary?: DocSummary;
}

/**
 * Creates a multi-document Shape sync server enforcing fail-closed project-before-filter
 * ACLs, monotonic resumable cursors, and compacted-log `must-refetch` resets.
 */
export function createWorkspaceSyncServer(
  options: CreateWorkspaceSyncServerOptions = {}
): WorkspaceSyncServer {
  const storage = options.storage ?? memoryWorkspaceStorage();
  const maxLogEntries = Math.max(16, options.maxLogEntries ?? 10_000);
  const log: ShapeLogRecord[] = [];
  let seq = 0;
  let compactedFloor = 0;
  let nextPeerId = 1;

  interface PeerSub {
    readonly shape: ShapeSpec;
    readonly subscriptionId: string;
  }
  interface ConnectedPeer {
    closed: boolean;
    readonly grant: WorkspaceGrant;
    readonly onClose: (reason?: string) => void;
    readonly onMessage: (message: WorkspaceWireServerMessage) => void;
    readonly peerId: string;
    readonly subs: Map<string, PeerSub>;
  }
  const peers = new Map<string, ConnectedPeer>();

  const appendLog = (record: Omit<ShapeLogRecord, 'seq'>): number => {
    seq += 1;
    log.push({ ...record, seq });
    while (log.length > maxLogEntries) {
      const evicted = log.shift();
      if (evicted && evicted.seq > compactedFloor) {
        compactedFloor = evicted.seq;
      }
    }
    return seq;
  };

  const broadcastMutation = (
    docId: DocId,
    op: 'delete' | 'upsert',
    summary: DocSummary | undefined,
    entrySeq: number
  ): void => {
    for (const peer of peers.values()) {
      if (peer.closed) continue;
      const projectionKey = peer.grant.projectionKey ?? peer.grant.actor;
      const grantGen = peer.grant.grantGeneration ?? 1;
      for (const sub of peer.subs.values()) {
        const handle = computeShapeHandle(sub.shape, projectionKey);
        const projected =
          op === 'upsert' && summary
            ? projectSummaryForGrant(peer.grant, summary)
            : null;
        const matches =
          projected !== null && evaluateShapeFilter(projected, sub.shape.where);
        const shapeOp: WorkspaceShapeOp =
          op === 'upsert' && projected && matches
            ? {
                docId,
                id: docId,
                op: 'upsert',
                seq: entrySeq,
                summary: projected,
              }
            : { docId, id: docId, op: 'delete', seq: entrySeq };
        peer.onMessage({
          control: 'up-to-date',
          cursor: {
            grantGeneration: grantGen,
            handle,
            offset: entrySeq,
            projectionKey,
          },
          docs: shapeOp.op === 'upsert' ? [shapeOp.summary] : [],
          grantGeneration: grantGen,
          ops: [shapeOp],
          subscriptionId: sub.subscriptionId,
          type: 'shape-delta',
        });
      }
    }
  };

  const syncShape = async (
    request: WorkspaceShapeSyncRequest
  ): Promise<WorkspaceShapeSyncResult> => {
    const { cursor, grant, shape } = request;
    const projectionKey = grant.projectionKey ?? grant.actor;
    const grantGen = grant.grantGeneration ?? 1;
    const handle = computeShapeHandle(shape, projectionKey);

    if (cursor) {
      if (
        (cursor.projectionKey !== undefined &&
          cursor.projectionKey !== projectionKey) ||
        (cursor.grantGeneration !== undefined &&
          cursor.grantGeneration !== grantGen)
      ) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'acl-changed',
        };
      }
      if (cursor.handle !== handle) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'shape-changed',
        };
      }
      if (
        !Number.isSafeInteger(cursor.offset) ||
        cursor.offset < compactedFloor ||
        cursor.offset > seq
      ) {
        return {
          control: 'must-refetch',
          grantGeneration: grantGen,
          handle,
          reason: 'compacted',
        };
      }

      const deltaEntries = log.filter((entry) => entry.seq > cursor.offset);
      const ops: WorkspaceShapeOp[] = [];
      const docs: DocSummary[] = [];
      for (const entry of deltaEntries) {
        if (entry.op === 'delete' || !entry.summary) {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'delete',
            seq: entry.seq,
          });
          continue;
        }
        // Project BEFORE filter so redacted fields cannot be probed via where predicates.
        const projected = projectSummaryForGrant(grant, entry.summary);
        if (projected && evaluateShapeFilter(projected, shape.where)) {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'upsert',
            seq: entry.seq,
            summary: projected,
          });
          docs.push(projected);
        } else {
          ops.push({
            docId: entry.docId,
            id: entry.docId,
            op: 'delete',
            seq: entry.seq,
          });
        }
      }
      return {
        control: 'up-to-date',
        cursor: {
          grantGeneration: grantGen,
          handle,
          offset: seq,
          projectionKey,
        },
        docs,
        grantGeneration: grantGen,
        ops,
      };
    }

    const allEntries = await storage.list();
    const docs: DocSummary[] = [];
    const ops: WorkspaceShapeOp[] = [];
    const limit =
      shape.limit !== undefined && shape.limit > 0
        ? Math.floor(shape.limit)
        : Number.POSITIVE_INFINITY;

    for (const entry of allEntries) {
      if (docs.length >= limit) break;
      // Project BEFORE filter so redacted fields cannot be probed via where predicates.
      const projected = projectSummaryForGrant(grant, entry.summary);
      if (!projected) continue;
      if (!evaluateShapeFilter(projected, shape.where)) continue;
      docs.push(projected);
      ops.push({
        docId: projected.id,
        id: projected.id,
        op: 'upsert',
        seq,
        summary: projected,
      });
    }

    return {
      control: 'up-to-date',
      cursor: {
        grantGeneration: grantGen,
        handle,
        offset: seq,
        projectionKey,
      },
      docs,
      grantGeneration: grantGen,
      ops,
    };
  };

  return {
    connect: (req, handlers) => {
      const peerId = `peer_${nextPeerId}`;
      nextPeerId += 1;
      const peerGrant: WorkspaceGrant = req.grant ?? {
        access: 'none',
        actor: req.actor ?? 'anon',
      };
      const peer: ConnectedPeer = {
        closed: false,
        grant: peerGrant,
        onClose: handlers.onClose,
        onMessage: handlers.onMessage,
        peerId,
        subs: new Map(),
      };
      peers.set(peerId, peer);

      const grantPromise = req.grant
        ? Promise.resolve<WorkspaceGrant | null>(req.grant)
        : options.authorize
          ? Promise.resolve(options.authorize(req))
          : Promise.resolve<WorkspaceGrant | null>(null);

      const resolveGrant = async (): Promise<WorkspaceGrant | null> => {
        try {
          return await grantPromise;
        } catch {
          return null;
        }
      };

      return {
        close: () => {
          if (peer.closed) return;
          peer.closed = true;
          peer.subs.clear();
          peers.delete(peerId);
          handlers.onClose();
        },
        peerId,
        send: async (message) => {
          if (peer.closed) return;
          if (message.type === 'ping') {
            handlers.onMessage({ ts: message.ts, type: 'pong' });
            return;
          }
          const resolved = await resolveGrant();
          if (!resolved) {
            handlers.onMessage({
              code: 'unauthorized',
              message: 'Workspace peer authorization failed',
              ...('requestId' in message && message.requestId
                ? { requestId: message.requestId }
                : {}),
              type: 'error',
            });
            return;
          }
          (peer as { grant: WorkspaceGrant }).grant = resolved;

          if (message.type === 'shape-sync') {
            const res = await syncShape({
              cursor: message.cursor,
              grant: resolved,
              shape: message.shape,
            });
            if (res.control === 'must-refetch') {
              handlers.onMessage({
                ...res,
                ...(message.requestId ? { requestId: message.requestId } : {}),
                type: 'shape-reset',
              });
            } else {
              handlers.onMessage({
                ...res,
                ...(message.requestId ? { requestId: message.requestId } : {}),
                type: 'shape-delta',
              });
            }
            return;
          }

          if (message.type === 'shape-subscribe') {
            peer.subs.set(message.subscriptionId, {
              shape: message.shape,
              subscriptionId: message.subscriptionId,
            });
            const res = await syncShape({
              cursor: message.cursor,
              grant: resolved,
              shape: message.shape,
            });
            if (res.control === 'must-refetch') {
              handlers.onMessage({
                ...res,
                subscriptionId: message.subscriptionId,
                type: 'shape-reset',
              });
            } else {
              handlers.onMessage({
                ...res,
                subscriptionId: message.subscriptionId,
                type: 'shape-delta',
              });
            }
            return;
          }

          if (message.type === 'shape-unsubscribe') {
            peer.subs.delete(message.subscriptionId);
          }
        },
      };
    },

    deleteDocument: async (rawDocId, grant) => {
      const docId = parseDocId(rawDocId);
      if (!docId) throw new TypeError(`Invalid docId "${String(rawDocId)}"`);
      const existing = await storage.get(docId);
      if (!existing) return false;
      if (grant && !canWriteEntry(grant, docId, existing.summary)) {
        throw new Error(`Write denied for document "${docId}"`);
      }
      await storage.delete(docId);
      const entrySeq = appendLog({ docId, op: 'delete' });
      broadcastMutation(docId, 'delete', undefined, entrySeq);
      return true;
    },

    dispose: () => {
      for (const peer of [...peers.values()]) {
        if (!peer.closed) {
          peer.closed = true;
          peer.subs.clear();
          peer.onClose('server-disposed');
        }
      }
      peers.clear();
    },

    getDocument: async (rawDocId, grant) => {
      const docId = parseDocId(rawDocId);
      if (!docId) return null;
      const existing = await storage.get(docId);
      if (!existing) return null;
      if (!grant) return cloneValue(existing);
      const projectedSummary = projectSummaryForGrant(grant, existing.summary);
      if (!projectedSummary) return null;
      const lens = grant.lens?.(docId, projectedSummary) ?? null;
      const nextDoc =
        existing.document && lens
          ? lens.projectValue(cloneValue(existing.document))
          : existing.document
            ? cloneValue(existing.document)
            : undefined;
      return {
        docId: existing.docId,
        ...(nextDoc ? { document: nextDoc } : {}),
        summary: projectedSummary,
        updatedAt: existing.updatedAt,
        version: existing.version,
      };
    },

    putDocument: async (input, grant) => {
      const rawId = input.docId ?? input.id;
      const docId = parseDocId(rawId);
      if (!docId) throw new TypeError(`Invalid docId "${String(rawId)}"`);
      const existing = await storage.get(docId);
      const now = input.updatedAt ?? Date.now();
      const version = (existing?.version ?? 0) + 1;
      const docVal = input.document
        ? cloneValue(input.document)
        : existing?.document;
      const bodyText =
        input.bodyText ??
        (docVal ? extractDocumentBodyText(docVal) : undefined);
      const props = input.properties
        ? cloneValue(input.properties)
        : (existing?.summary.properties ?? {});
      const summary: DocSummary = {
        ...(input.aliases ? { aliases: [...input.aliases] } : {}),
        ...(bodyText ? { bodyText } : {}),
        docId,
        id: docId,
        properties: props,
        ...(input.tags ? { tags: [...input.tags] } : {}),
        title: input.title ?? existing?.summary.title ?? '',
        updatedAt: now,
        version,
      };
      if (grant && !canWriteEntry(grant, docId, summary)) {
        throw new Error(`Write denied for document "${docId}"`);
      }
      const entry: WorkspaceServerStorageEntry = {
        docId,
        ...(docVal ? { document: docVal } : {}),
        summary,
        updatedAt: now,
        version,
      };
      await storage.put(entry);
      const entrySeq = appendLog({
        docId,
        op: 'upsert',
        summary,
      });
      broadcastMutation(docId, 'upsert', summary, entrySeq);
      return cloneValue(entry);
    },

    syncShape,
  };
}

/**
 * DOM-free & React-free server workspace facade.
 */
export function createServerWorkspace(
  seedDocs?: ReadonlyArray<{
    readonly id: string;
    readonly title?: string;
    readonly value: DocumentValue;
  }>
): WorkspaceStore {
  const store = new WorkspaceStore();
  if (seedDocs) {
    for (const d of seedDocs) {
      store.openDocument(d.id, d.value, d.title ?? d.id);
    }
  }
  return store;
}
