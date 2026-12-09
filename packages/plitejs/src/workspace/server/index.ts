import {
  DocumentChange,
  documentChangeBetween,
} from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { projectDocumentChangeFromSnapshots } from '../../core/lens-change-project';
import { createEditorView } from '../../editor-runtime-view';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorIndex } from '../../interfaces/index-engine';
import type { EditorLens } from '../../interfaces/lens';
import {
  buildIndexedDocumentBlocks,
  type DocumentBlockQuery,
  type IndexedDocumentBlocks,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../../sync/wire/skeleton';
import { assertClosedWorkspaceOptions, WorkspaceError } from '../errors';
import {
  createDocSummaryIndex,
  defaultDocProjection,
  normalizeDocSummary,
  summaryContentEqual,
} from '../projection';
import {
  assertValidShapeFilter,
  canonicalShapeKey,
  evaluateShapeFilter,
} from '../shape-filter';
import type {
  DocId,
  DocSummary,
  DocSummaryInput,
  WorkspaceDocCohortOp,
  WorkspaceShapeOp,
  WorkspaceSubmitReceipt,
  WorkspaceTransport,
  WorkspaceWireClientMessage,
} from '../types';
import { isValidDocId, parseDocId } from '../url';
import { createPeerSubmitHandler } from './submit';
import {
  type CohortDocDelta,
  type ConnectedPeer,
  type CreateWorkspaceSyncServerOptions,
  DEFAULT_MAX_LOG_ENTRIES,
  type HandleLog,
  memoryWorkspaceStorage,
  mergeServerSummaryMeta,
  type PeerDocProjectionState,
  SERVER_ALLOWED_KEYS,
  type ServerDocRecord,
  type WorkspaceAuthRequest,
  type WorkspaceServerStorageBatchOp,
  type WorkspaceSyncServer,
} from './types';

export {
  memoryWorkspaceStorage,
  type CreateWorkspaceSyncServerOptions,
  type WorkspaceAccessLevel,
  type WorkspaceAuthRequest,
  type WorkspaceGrant,
  type WorkspaceServerStorage,
  type WorkspaceServerStorageBatchOp,
  type WorkspaceServerStorageEntry,
  type WorkspaceSyncServer,
} from './types';

/**
 * Creates a pure-TypeScript server authority enforcing project-before-filter
 * Shape ACLs, historical-base `#4 EditorLens` wire write confinement,
 * grant-bound resumable cursors, and all-or-nothing multi-doc `workspace-submit`.
 */
export const createWorkspaceSyncServer = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: CreateWorkspaceSyncServerOptions<TEditor>
): WorkspaceSyncServer<TEditor> => {
  assertClosedWorkspaceOptions(
    options,
    SERVER_ALLOWED_KEYS,
    'createWorkspaceSyncServer'
  );
  if (typeof options.authorize !== 'function') {
    throw new TypeError(
      'createWorkspaceSyncServer requires an authorize function.'
    );
  }
  if (typeof options.createEditor !== 'function') {
    throw new TypeError(
      'createWorkspaceSyncServer requires a createEditor factory.'
    );
  }

  const projection = options.projection ?? defaultDocProjection;
  const storage = options.storage ?? memoryWorkspaceStorage();
  const maxLogEntries = Math.max(
    1,
    Math.floor(options.maxLogEntries ?? DEFAULT_MAX_LOG_ENTRIES)
  );
  const docs = new Map<DocId, ServerDocRecord<TEditor>>();
  const peers = new Map<string, ConnectedPeer>();
  const handleLogs = new Map<string, HandleLog>();
  const globalCommitLog: Array<Readonly<{ docId: DocId; seq: number }>> = [];

  let globalCommitSeq = 0;
  let globalCommitFloor = 0;
  let peerSeq = 0;
  let docIdSeq = 0;
  let destroyed = false;

  const assertAlive = (): void => {
    if (destroyed) {
      throw new WorkspaceError(
        'destroyed',
        'WorkspaceSyncServer has been destroyed.'
      );
    }
  };

  const mintDocId = (): DocId => {
    if (options.createId) {
      const id = options.createId();

      if (!isValidDocId(id)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Custom createId() returned invalid DocId "${String(id)}".`
        );
      }

      return id;
    }
    docIdSeq += 1;
    const candidate = parseDocId(`doc-${docIdSeq}`);

    if (!candidate) {
      throw new WorkspaceError(
        'invalid-doc-id',
        'Failed to generate workspace DocId.'
      );
    }

    return candidate;
  };

  const getOrCreateHandleLog = (handle: string): HandleLog => {
    let log = handleLogs.get(handle);

    if (!log) {
      log = {
        entries: [],
        floor: 0,
        offset: 0,
        offsetToSeq: new Map([[0, globalCommitSeq]]),
      };
      handleLogs.set(handle, log);
    }

    return log;
  };

  const appendHandleLog = (
    handle: string,
    docIds: readonly DocId[],
    commitSeq: number
  ): number => {
    const log = getOrCreateHandleLog(handle);

    if (docIds.length === 0) return log.offset;
    log.offset += 1;
    log.offsetToSeq.set(log.offset, commitSeq);
    for (const docId of docIds) {
      log.entries.push(Object.freeze({ docId, offset: log.offset }));
    }
    if (log.entries.length > maxLogEntries) {
      const dropCount = log.entries.length - maxLogEntries;
      const dropped = log.entries.splice(0, dropCount);
      const lastDropped = dropped.at(-1);

      if (lastDropped) {
        log.floor = Math.max(log.floor, lastDropped.offset);
      }
      for (const offsetKey of log.offsetToSeq.keys()) {
        if (offsetKey < log.floor) {
          log.offsetToSeq.delete(offsetKey);
        }
      }
    }

    return log.offset;
  };

  const recordGlobalCommit = (docIds: readonly DocId[]): number => {
    if (docIds.length === 0) return globalCommitSeq;
    globalCommitSeq += 1;
    for (const docId of docIds) {
      globalCommitLog.push(Object.freeze({ docId, seq: globalCommitSeq }));
    }
    if (globalCommitLog.length > maxLogEntries) {
      const dropCount = globalCommitLog.length - maxLogEntries;
      const dropped = globalCommitLog.splice(0, dropCount);
      const lastDropped = dropped.at(-1);

      if (lastDropped) {
        globalCommitFloor = Math.max(globalCommitFloor, lastDropped.seq);
      }
    }

    return globalCommitSeq;
  };

  const actorSeenReceipts = new Map<
    string,
    Map<string, WorkspaceSubmitReceipt>
  >();

  const lookupActorReceipt = (
    actor: string,
    txid: string
  ): WorkspaceSubmitReceipt | undefined =>
    actorSeenReceipts.get(actor)?.get(txid);

  const findHistoryDuplicateReceipt = (
    peer: ConnectedPeer,
    message: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
  ): WorkspaceSubmitReceipt | undefined => {
    if (
      message.docs.length === 0 ||
      (message.creates?.length ?? 0) > 0 ||
      (message.deletes?.length ?? 0) > 0
    ) {
      return undefined;
    }
    const docVersions: Record<string, number> = {};

    for (const item of message.docs) {
      const doc = docs.get(item.docId);

      if (!doc) return undefined;
      const match = doc.history.find(
        (h) => h.actor === peer.grant.actor && h.txid === message.txid
      );

      if (!match) return undefined;
      docVersions[item.docId] = match.version;
    }

    return Object.freeze({
      created: Object.freeze({}),
      docVersions: Object.freeze(docVersions),
      grantGeneration: peer.grantGeneration,
      status: 'duplicate' as const,
      txid: message.txid,
    });
  };

  const recordSeenReceipt = (
    peer: ConnectedPeer,
    txid: string,
    receipt: WorkspaceSubmitReceipt
  ): void => {
    if (receipt.status === 'refused' && receipt.reason === 'stale-base') {
      return;
    }
    peer.seenReceipts.set(txid, receipt);
    while (peer.seenReceipts.size > maxLogEntries) {
      const oldest = peer.seenReceipts.keys().next().value;

      if (oldest === undefined) break;
      peer.seenReceipts.delete(oldest);
    }
    // Keep cross-reconnect dedup strictly per-actor and accepted-only so refused
    // submits or another peer's traffic can never evict an actor's accepted txids.
    if (receipt.status === 'refused') return;
    let perActor = actorSeenReceipts.get(peer.grant.actor);

    if (!perActor) {
      perActor = new Map();
      actorSeenReceipts.set(peer.grant.actor, perActor);
    }
    perActor.set(txid, receipt);
    const maxPerActorReceipts = Math.max(maxLogEntries, 2048);

    while (perActor.size > maxPerActorReceipts) {
      const oldest = perActor.keys().next().value;

      if (oldest === undefined) break;
      perActor.delete(oldest);
    }
  };

  const recordProjectedMapping = (
    openState: PeerDocProjectionState,
    projectedVersion: number,
    canonicalVersion: number,
    change: DocumentChange,
    document: EditorDocumentValue
  ): void => {
    openState.projectedToCanonical.set(projectedVersion, canonicalVersion);
    while (openState.projectedToCanonical.size > maxLogEntries) {
      const oldest = openState.projectedToCanonical.keys().next().value;

      if (oldest === undefined) break;
      openState.projectedToCanonical.delete(oldest);
    }
    openState.projectedHistory.push(
      Object.freeze({
        change,
        document,
        version: projectedVersion,
      })
    );
    if (openState.projectedHistory.length > maxLogEntries) {
      openState.projectedHistory.splice(
        0,
        openState.projectedHistory.length - maxLogEntries
      );
    }
  };

  const commitStorageBatch = (
    ops: readonly WorkspaceServerStorageBatchOp[]
  ): void => {
    if (ops.length === 0) return;
    if (storage.commitBatch) {
      storage.commitBatch(ops);

      return;
    }
    for (const op of ops) {
      if (op.op === 'put') {
        storage.put(op.docId, op.entry);
      } else {
        storage.delete(op.docId);
      }
    }
  };

  const deriveSummaryFromEditor = (
    docId: DocId,
    editor: Editor,
    summaryIndex: EditorIndex<DocSummaryInput>,
    baseMeta: DocSummaryInput | undefined,
    prevSummary?: DocSummary
  ): DocSummary => {
    const projected = editor.read.index(summaryIndex);
    const merged = mergeServerSummaryMeta(projected, baseMeta);
    const candidate = normalizeDocSummary(
      docId,
      merged,
      prevSummary?.summaryRevision ?? 1
    );

    if (prevSummary && summaryContentEqual(prevSummary, candidate)) {
      return prevSummary;
    }

    return normalizeDocSummary(
      docId,
      merged,
      (prevSummary?.summaryRevision ?? 0) + 1
    );
  };

  const makeShapeHandle = (peer: ConnectedPeer, specKey: string): string =>
    `${peer.grant.projectionKey}|g${peer.grantGeneration}|${specKey}`;

  /**
   * Computes a peer's authorized view of `doc`:
   * - returns `null` when `grant.access === 'none'` (existence hidden)
   * - projects document and summary through `grant.lens` (WITHOUT leaking canonical `baseSummaryMeta`)
   * - applies `grant.projectSummary` redaction BEFORE any Shape filter runs
   */
  const computePeerDocView = (
    peer: ConnectedPeer,
    doc: ServerDocRecord<TEditor>,
    includeDocument: boolean,
    cloneNonLens = true
  ): Readonly<{
    access: 'edit' | 'read' | 'suggest';
    document?: EditorDocumentValue;
    lens: EditorLens | null;
    summary: DocSummary;
  }> | null => {
    const access = peer.grant.access(doc.id, doc.canonicalSummary);

    if (access === 'none') return null;

    const lens = peer.grant.lens?.(doc.id, doc.canonicalSummary) ?? null;
    let peerDoc: EditorDocumentValue | undefined;
    let peerSummary: DocSummary;

    if (lens !== null) {
      const view = createEditorView(doc.editor as unknown as Editor, { lens });

      if (includeDocument) {
        peerDoc = cloneJson(view.read.value());
      }
      // Never merge canonical `doc.baseSummaryMeta` through a lens.
      peerSummary = deriveSummaryFromEditor(
        doc.id,
        view,
        doc.summaryIndex,
        undefined
      );
    } else {
      if (includeDocument) {
        const rawValue = (doc.editor as unknown as Editor).read.value();

        peerDoc = cloneNonLens ? cloneJson(rawValue) : rawValue;
      }
      peerSummary = doc.canonicalSummary;
    }

    if (peer.grant.projectSummary) {
      peerSummary = peer.grant.projectSummary(peerSummary);
    }

    return Object.freeze({
      access,
      ...(peerDoc !== undefined ? { document: peerDoc } : {}),
      lens,
      summary: peerSummary,
    });
  };

  const fanoutCommit = (
    deltas: readonly CohortDocDelta[],
    origin?: Readonly<{ peerId: string; txid?: string }>
  ): void => {
    if (deltas.length === 0) return;

    const commitSeq = recordGlobalCommit(deltas.map((d) => d.docId));
    const committedHandleOffsets = new Map<string, number>();

    for (const peer of peers.values()) {
      if (peer.closed) continue;

      const isOriginPeer = origin !== undefined && peer.id === origin.peerId;
      const peerTxid = isOriginPeer ? origin.txid : undefined;

      // 1. Update every active Shape subscription using project-before-filter & equality cutoff.
      for (const sub of peer.shapes.values()) {
        const ops: WorkspaceShapeOp[] = [];
        const changedIds: DocId[] = [];

        for (const delta of deltas) {
          const { docId } = delta;
          const doc = docs.get(docId);
          const prevSent = sub.lastSentSummaries.get(docId);
          const wasMatched = prevSent !== undefined;

          if (!doc) {
            if (wasMatched) {
              sub.lastSentSummaries.delete(docId);
              ops.push(Object.freeze({ docId, op: 'remove' as const }));
              changedIds.push(docId);
            }
            continue;
          }

          const view = computePeerDocView(peer, doc, false);
          const matches =
            view !== null &&
            (!sub.spec.where ||
              evaluateShapeFilter(view.summary, sub.spec.where));

          if (matches && view !== null) {
            if (!wasMatched || !summaryContentEqual(prevSent, view.summary)) {
              sub.lastSentSummaries.set(docId, view.summary);
              peer.knownDocs.add(docId);
              ops.push(
                Object.freeze({ op: 'upsert' as const, summary: view.summary })
              );
              changedIds.push(docId);
            }
          } else if (wasMatched) {
            // Identical wire op for both where-miss and ACL-loss (zero existence oracle).
            sub.lastSentSummaries.delete(docId);
            ops.push(Object.freeze({ docId, op: 'remove' as const }));
            changedIds.push(docId);
          }
        }

        if (ops.length > 0) {
          let nextOffset = committedHandleOffsets.get(sub.handle);

          if (nextOffset === undefined) {
            nextOffset = appendHandleLog(sub.handle, changedIds, commitSeq);
            committedHandleOffsets.set(sub.handle, nextOffset);
          }

          peer.onMessage({
            grantGeneration: peer.grantGeneration,
            handle: sub.handle,
            offset: nextOffset,
            ops: Object.freeze(ops),
            subscriptionId: sub.subscriptionId,
            ...(peerTxid !== undefined ? { txid: peerTxid } : {}),
            type: 'shape-data',
          });
        }
      }

      // 2. Bundle open-doc updates/revocations into ONE atomic `doc-cohort` frame.
      const cohortOps: WorkspaceDocCohortOp[] = [];

      for (const delta of deltas) {
        const { docId } = delta;
        const openState = peer.openDocs.get(docId);

        if (!openState) continue;

        const doc = docs.get(docId);

        if (!doc) {
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        const view = computePeerDocView(peer, doc, true);

        if (!view || !view.document) {
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        if (isOriginPeer) {
          // Origin peer already reconciled its in-flight change locally via OT before receipt;
          // emit a delta update only when the server rewrote projected content (e.g., ID remint).
          if (
            delta.originCorrectionChange &&
            !delta.originCorrectionChange.empty &&
            delta.originCorrectionVersion !== undefined
          ) {
            cohortOps.push(
              Object.freeze({
                change: delta.originCorrectionChange.toJSON(),
                docId,
                op: 'update' as const,
                summary: view.summary,
                version: delta.originCorrectionVersion,
              })
            );
          }
          continue;
        }

        if (view.lens !== null) {
          // Skip broadcasting hidden-only commits so lens peers see zero hidden activity.
          if (jsonEqual(openState.lastProjectedDoc, view.document)) {
            continue;
          }
          const projectedDelta = projectDocumentChangeFromSnapshots(
            doc.editor as unknown as Editor,
            openState.lastProjectedDoc,
            view.document
          );

          if (projectedDelta.empty) {
            openState.lastProjectedDoc = view.document;
            continue;
          }

          openState.projectedVersion += 1;
          openState.lastProjectedDoc = view.document;
          openState.access = view.access;
          openState.lens = view.lens;
          recordProjectedMapping(
            openState,
            openState.projectedVersion,
            doc.version,
            projectedDelta,
            view.document
          );
          cohortOps.push(
            Object.freeze({
              change: projectedDelta.toJSON(),
              docId,
              op: 'update' as const,
              summary: view.summary,
              version: openState.projectedVersion,
            })
          );
          continue;
        }

        // Non-lens remote peer: always emit delta update so live editors survive in place.
        const remoteDelta =
          delta.change && !delta.change.empty
            ? delta.change
            : documentChangeBetween(
                openState.lastProjectedDoc,
                view.document,
                {}
              );

        openState.lastProjectedDoc = view.document;
        openState.projectedVersion = doc.version;
        openState.access = view.access;
        openState.lens = null;
        recordProjectedMapping(
          openState,
          doc.version,
          doc.version,
          remoteDelta,
          view.document
        );

        cohortOps.push(
          Object.freeze({
            change: remoteDelta.toJSON(),
            docId,
            op: 'update' as const,
            summary: view.summary,
            version: doc.version,
          })
        );
      }

      if (cohortOps.length > 0) {
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          ops: Object.freeze(cohortOps),
          ...(peerTxid !== undefined ? { txid: peerTxid } : {}),
          type: 'doc-cohort',
        });
      }

      // 3. Notify peers tracking unopened skeleton views of changed or revoked docs.
      for (const delta of deltas) {
        const { docId } = delta;
        const prevCached = peer.projectedBlockCache.get(docId);

        peer.projectedBlockCache.delete(docId);
        if (!peer.skeletonDocs.has(docId)) continue;

        const doc = docs.get(docId);

        if (!doc) {
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          if (
            !cohortOps.some((op) => op.docId === docId && op.op === 'revoked')
          ) {
            peer.onMessage({
              docId,
              grantGeneration: peer.grantGeneration,
              type: 'doc-revoked',
            });
          }
          continue;
        }

        const view = computePeerDocView(peer, doc, true, false);

        if (!view || !view.document) {
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          if (
            !cohortOps.some((op) => op.docId === docId && op.op === 'revoked')
          ) {
            peer.onMessage({
              docId,
              grantGeneration: peer.grantGeneration,
              type: 'doc-revoked',
            });
          }
          continue;
        }

        const revisionContext =
          view.lens !== null
            ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
            : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;
        const nextIndexed = buildIndexedDocumentBlocks(view.document, {
          revisionContext,
        });

        peer.projectedBlockCache.set(docId, {
          docVersion: doc.version,
          grantGeneration: peer.grantGeneration,
          indexed: nextIndexed,
        });

        // Skip invalidating lens skeleton views when hidden-only edits leave the projected blocks identical.
        if (
          view.lens !== null &&
          prevCached !== undefined &&
          prevCached.indexed.viewRevision === nextIndexed.viewRevision
        ) {
          continue;
        }

        peer.onMessage({
          docId,
          grantGeneration: peer.grantGeneration,
          type: 'doc-skeleton-invalidated',
          viewRevision: nextIndexed.viewRevision,
        });
      }
    }
  };

  const trimDocHistory = (doc: ServerDocRecord<TEditor>): void => {
    if (doc.history.length <= maxLogEntries) return;
    const dropCount = doc.history.length - maxLogEntries;
    const dropped = doc.history.splice(0, dropCount);
    const lastDropped = dropped.at(-1);

    if (lastDropped) {
      doc.compactedFloorVersion = Math.max(
        doc.compactedFloorVersion,
        lastDropped.version
      );
    }
  };

  const installDocRecord = (
    docId: DocId,
    editor: TEditor,
    baseSummaryMeta: DocSummaryInput | undefined,
    version: number
  ): ServerDocRecord<TEditor> => {
    const rawEditor = editor as unknown as Editor;
    const initialDoc = cloneJson(rawEditor.read.value());
    const summaryIndex = createDocSummaryIndex(docId, projection);
    const summary = deriveSummaryFromEditor(
      docId,
      rawEditor,
      summaryIndex,
      baseSummaryMeta
    );
    const record: ServerDocRecord<TEditor> = {
      baseSummaryMeta:
        baseSummaryMeta !== undefined ? cloneJson(baseSummaryMeta) : undefined,
      canonicalSummary: summary,
      compactedFloorVersion: version,
      editor,
      history: [
        Object.freeze({
          change: DocumentChange.empty,
          document: initialDoc,
          version,
        }),
      ],
      id: docId,
      summaryIndex,
      version,
    };

    docs.set(docId, record);

    return record;
  };

  // Hydrate pre-existing durable records WITHOUT mutating stored versions or losing summary metadata.
  for (const id of storage.listIds()) {
    const stored = storage.get(id);

    if (!stored) continue;
    const editor = options.createEditor({
      docId: id,
      initialValue: cloneJson(stored.document),
    });

    installDocRecord(id, editor, stored.summary, stored.version);
  }

  const handlePeerSubmit = createPeerSubmitHandler({
    commitStorageBatch,
    computePeerDocView,
    deriveSummaryFromEditor,
    docs,
    fanoutCommit,
    findHistoryDuplicateReceipt,
    installDocRecord,
    lookupActorReceipt,
    mintDocId,
    options,
    projection,
    recordProjectedMapping,
    recordSeenReceipt,
    trimDocHistory,
  });

  const isValidBlockQuery = (value: unknown): value is DocumentBlockQuery => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const q = value as Record<string, unknown>;

    if (
      q.expectedRevision !== undefined &&
      typeof q.expectedRevision !== 'string'
    ) {
      return false;
    }
    if (
      q.maxBytes !== undefined &&
      (typeof q.maxBytes !== 'number' ||
        !Number.isFinite(q.maxBytes) ||
        q.maxBytes <= 0)
    ) {
      return false;
    }
    if (q.knownHashes !== undefined) {
      if (
        typeof q.knownHashes !== 'object' ||
        q.knownHashes === null ||
        Array.isArray(q.knownHashes)
      ) {
        return false;
      }
      for (const val of Object.values(q.knownHashes)) {
        if (typeof val !== 'string') return false;
      }
    }
    if ('range' in q && q.range !== undefined) {
      if (
        typeof q.range !== 'object' ||
        q.range === null ||
        Array.isArray(q.range)
      ) {
        return false;
      }
      const r = q.range as Record<string, unknown>;

      return (
        typeof r.start === 'number' &&
        Number.isSafeInteger(r.start) &&
        r.start >= 0 &&
        typeof r.end === 'number' &&
        Number.isSafeInteger(r.end) &&
        r.end >= r.start
      );
    }
    if ('blockIds' in q && Array.isArray(q.blockIds)) {
      return (
        q.blockIds.length <= 5000 &&
        q.blockIds.every((id) => typeof id === 'string')
      );
    }

    return false;
  };

  const handlePeerMessage = (
    peer: ConnectedPeer,
    message: WorkspaceWireClientMessage
  ): void => {
    if (destroyed || peer.closed) return;
    if (
      typeof message !== 'object' ||
      message === null ||
      Array.isArray(message) ||
      typeof (message as { type?: unknown }).type !== 'string'
    ) {
      return;
    }

    switch (message.type) {
      case 'shape-subscribe': {
        if (
          typeof message.subscriptionId !== 'string' ||
          message.subscriptionId.length === 0 ||
          typeof message.spec !== 'object' ||
          message.spec === null ||
          Array.isArray(message.spec)
        ) {
          return;
        }
        try {
          if (message.spec.where) {
            assertValidShapeFilter(message.spec.where);
          }
        } catch {
          return;
        }

        const specKey = canonicalShapeKey(message.spec.where);
        const expectedHandle = makeShapeHandle(peer, specKey);
        const handleLog = getOrCreateHandleLog(expectedHandle);
        const { cursor } = message;

        let resumeCursorSeq: number | undefined;

        if (cursor !== undefined) {
          if (cursor.handle !== expectedHandle) {
            peer.onMessage({
              grantGeneration: peer.grantGeneration,
              handle: expectedHandle,
              kind: 'must-refetch',
              reason: 'acl-changed',
              subscriptionId: message.subscriptionId,
              type: 'shape-control',
            });

            return;
          }
          resumeCursorSeq = handleLog.offsetToSeq.get(cursor.offset);
          if (
            cursor.offset < handleLog.floor ||
            cursor.offset > handleLog.offset ||
            resumeCursorSeq === undefined ||
            resumeCursorSeq < globalCommitFloor
          ) {
            peer.onMessage({
              grantGeneration: peer.grantGeneration,
              handle: expectedHandle,
              kind: 'must-refetch',
              reason: 'compacted',
              subscriptionId: message.subscriptionId,
              type: 'shape-control',
            });

            return;
          }
        }

        const lastSentSummaries = new Map<DocId, DocSummary>();
        const ops: WorkspaceShapeOp[] = [];

        if (cursor !== undefined && resumeCursorSeq !== undefined) {
          // Resume: compute exact upsert + remove delta for docs touched since `resumeCursorSeq`,
          // including mutations that occurred while zero peers were subscribed to this handle.
          const touchedSinceCursor = new Set<DocId>();

          for (const entry of handleLog.entries) {
            if (entry.offset > cursor.offset) {
              touchedSinceCursor.add(entry.docId);
            }
          }
          for (const entry of globalCommitLog) {
            if (entry.seq > resumeCursorSeq) {
              touchedSinceCursor.add(entry.docId);
            }
          }

          for (const doc of docs.values()) {
            const view = computePeerDocView(peer, doc, false);

            if (!view) continue;
            if (
              !message.spec.where ||
              evaluateShapeFilter(view.summary, message.spec.where)
            ) {
              lastSentSummaries.set(doc.id, view.summary);
              peer.knownDocs.add(doc.id);
              if (touchedSinceCursor.has(doc.id)) {
                ops.push(
                  Object.freeze({
                    op: 'upsert' as const,
                    summary: view.summary,
                  })
                );
              }
            }
          }

          for (const docId of touchedSinceCursor) {
            if (!lastSentSummaries.has(docId)) {
              ops.push(Object.freeze({ docId, op: 'remove' as const }));
            }
          }
          if (ops.length > 0 && handleLog.offset === cursor.offset) {
            appendHandleLog(
              expectedHandle,
              [...touchedSinceCursor],
              globalCommitSeq
            );
          }
        } else {
          for (const doc of docs.values()) {
            const view = computePeerDocView(peer, doc, false);

            if (!view) continue;
            if (
              !message.spec.where ||
              evaluateShapeFilter(view.summary, message.spec.where)
            ) {
              lastSentSummaries.set(doc.id, view.summary);
              peer.knownDocs.add(doc.id);
              ops.push(
                Object.freeze({ op: 'upsert' as const, summary: view.summary })
              );
            }
          }
        }

        peer.shapes.set(message.subscriptionId, {
          handle: expectedHandle,
          lastSentSummaries,
          spec: Object.freeze({ ...message.spec }),
          specKey,
          subscriptionId: message.subscriptionId,
        });

        if (ops.length > 0) {
          peer.onMessage({
            grantGeneration: peer.grantGeneration,
            handle: expectedHandle,
            offset: handleLog.offset,
            ops: Object.freeze(ops),
            subscriptionId: message.subscriptionId,
            type: 'shape-data',
          });
        }
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          handle: expectedHandle,
          kind: 'up-to-date',
          offset: handleLog.offset,
          subscriptionId: message.subscriptionId,
          type: 'shape-control',
        });
        break;
      }
      case 'shape-unsubscribe': {
        peer.shapes.delete(message.subscriptionId);
        break;
      }
      case 'doc-open': {
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-unavailable',
          });

          return;
        }
        const view = computePeerDocView(peer, doc, true);

        if (!view || !view.document) {
          // Zero existence oracle: unauthorized returns identical `doc-unavailable`.
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-unavailable',
          });

          return;
        }

        const existingOpen = peer.openDocs.get(message.docId);
        const projectedVersion =
          view.lens !== null
            ? (existingOpen?.projectedVersion ?? 0) + 1
            : doc.version;
        const map =
          existingOpen?.projectedToCanonical ?? new Map<number, number>();

        peer.knownDocs.add(message.docId);
        const nextOpenState: PeerDocProjectionState = {
          access: view.access,
          lastProjectedDoc: view.document,
          lens: view.lens,
          minAcceptedGrantGen: peer.grantGeneration,
          projectedHistory: existingOpen?.projectedHistory ?? [],
          projectedToCanonical: map,
          projectedVersion,
        };

        recordProjectedMapping(
          nextOpenState,
          projectedVersion,
          doc.version,
          DocumentChange.empty,
          view.document
        );
        peer.openDocs.set(message.docId, nextOpenState);

        peer.onMessage({
          access: view.access,
          docId: message.docId,
          document: view.document,
          grantGeneration: peer.grantGeneration,
          projected: view.lens !== null,
          replace: true,
          summary: view.summary,
          type: 'doc-snapshot',
          version: projectedVersion,
        });
        break;
      }
      case 'doc-close': {
        if (typeof message.docId !== 'string') return;
        peer.openDocs.delete(message.docId);
        break;
      }
      case 'doc-skeleton-close': {
        if (typeof message.docId !== 'string') return;
        peer.skeletonDocs.delete(message.docId);
        peer.projectedBlockCache.delete(message.docId);
        break;
      }
      case 'doc-skeleton': {
        if (
          typeof message.docId !== 'string' ||
          typeof message.requestId !== 'string' ||
          message.requestId.length === 0 ||
          (message.start !== undefined &&
            (typeof message.start !== 'number' ||
              !Number.isSafeInteger(message.start) ||
              message.start < 0)) ||
          (message.limit !== undefined &&
            (typeof message.limit !== 'number' ||
              !Number.isSafeInteger(message.limit) ||
              message.limit <= 0))
        ) {
          return;
        }
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            requestId: message.requestId,
            skeleton: null,
            type: 'doc-skeleton-data',
          });

          return;
        }
        const cached = peer.projectedBlockCache.get(message.docId);
        let indexed: IndexedDocumentBlocks | null = null;

        if (
          cached &&
          cached.docVersion === doc.version &&
          cached.grantGeneration === peer.grantGeneration
        ) {
          ({ indexed } = cached);
        } else {
          const view = computePeerDocView(peer, doc, true, false);

          if (!view || !view.document) {
            peer.projectedBlockCache.delete(message.docId);
            peer.skeletonDocs.delete(message.docId);
            peer.onMessage({
              docId: message.docId,
              grantGeneration: peer.grantGeneration,
              requestId: message.requestId,
              skeleton: null,
              type: 'doc-skeleton-data',
            });

            return;
          }
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;

          indexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });
          peer.projectedBlockCache.set(message.docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed,
          });
        }

        peer.knownDocs.add(message.docId);
        peer.skeletonDocs.add(message.docId);

        const skeleton = pageIndexedSkeleton(indexed, {
          limit: message.limit,
          start: message.start,
        });

        peer.onMessage({
          docId: message.docId,
          grantGeneration: peer.grantGeneration,
          requestId: message.requestId,
          skeleton,
          type: 'doc-skeleton-data',
        });
        break;
      }
      case 'doc-blocks': {
        if (
          typeof message.docId !== 'string' ||
          typeof message.requestId !== 'string' ||
          message.requestId.length === 0 ||
          !isValidBlockQuery(message.query)
        ) {
          return;
        }
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            batch: null,
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            requestId: message.requestId,
            type: 'doc-blocks-data',
          });

          return;
        }
        const cached = peer.projectedBlockCache.get(message.docId);
        let indexed: IndexedDocumentBlocks | null = null;

        if (
          cached &&
          cached.docVersion === doc.version &&
          cached.grantGeneration === peer.grantGeneration
        ) {
          ({ indexed } = cached);
        } else {
          const view = computePeerDocView(peer, doc, true, false);

          if (!view || !view.document) {
            peer.projectedBlockCache.delete(message.docId);
            peer.skeletonDocs.delete(message.docId);
            peer.onMessage({
              batch: null,
              docId: message.docId,
              grantGeneration: peer.grantGeneration,
              requestId: message.requestId,
              type: 'doc-blocks-data',
            });

            return;
          }
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;

          indexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });
          peer.projectedBlockCache.set(message.docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed,
          });
        }

        peer.knownDocs.add(message.docId);
        peer.skeletonDocs.add(message.docId);

        const batch = sliceIndexedDocumentBlocks(indexed, message.query);

        peer.onMessage({
          batch,
          docId: message.docId,
          grantGeneration: peer.grantGeneration,
          requestId: message.requestId,
          type: 'doc-blocks-data',
        });
        break;
      }
      case 'workspace-submit': {
        handlePeerSubmit(peer, message);
        break;
      }
    }
  };

  return Object.freeze({
    compactLog: (keepLast = 0) => {
      assertAlive();
      const keep = Math.max(0, Math.floor(keepLast));

      for (const log of handleLogs.values()) {
        if (keep === 0) {
          log.floor = log.offset + 1;
          log.entries.length = 0;
          log.offsetToSeq.clear();
        } else if (log.entries.length > keep) {
          const dropCount = log.entries.length - keep;
          const dropped = log.entries.splice(0, dropCount);
          const lastDropped = dropped.at(-1);

          if (lastDropped) {
            log.floor = Math.max(log.floor, lastDropped.offset + 1);
          }
          for (const offsetKey of log.offsetToSeq.keys()) {
            if (offsetKey < log.floor) {
              log.offsetToSeq.delete(offsetKey);
            }
          }
        }
      }
      if (keep === 0) {
        globalCommitFloor = globalCommitSeq + 1;
        globalCommitLog.length = 0;
      } else if (globalCommitLog.length > keep) {
        const dropCount = globalCommitLog.length - keep;
        const dropped = globalCommitLog.splice(0, dropCount);
        const lastDropped = dropped.at(-1);

        if (lastDropped) {
          globalCommitFloor = Math.max(globalCommitFloor, lastDropped.seq + 1);
        }
      }
    },
    connect: (request, handlers) => {
      assertAlive();
      const grant = options.authorize(request);

      if (!grant) {
        handlers.onClose('unauthorized');

        return Object.freeze({
          close: () => {},
          peerId: 'unauthorized',
          send: () => {},
        });
      }

      peerSeq += 1;
      const peerId = `peer-${peerSeq}`;
      const peer: ConnectedPeer = {
        closed: false,
        grant,
        grantGeneration: 1,
        id: peerId,
        knownDocs: new Set(),
        onClose: handlers.onClose,
        onMessage: handlers.onMessage,
        openDocs: new Map(),
        projectedBlockCache: new Map(),
        seenReceipts: new Map(),
        shapes: new Map(),
        skeletonDocs: new Set(),
      };

      peers.set(peerId, peer);

      return Object.freeze({
        close: () => {
          if (peer.closed) return;
          peer.closed = true;
          peers.delete(peerId);
          peer.shapes.clear();
          peer.openDocs.clear();
          peer.skeletonDocs.clear();
          peer.projectedBlockCache.clear();
          peer.onClose('closed');
        },
        peerId,
        send: (message) => {
          handlePeerMessage(peer, message);
        },
      });
    },
    createDoc: (createOpts) => {
      assertAlive();
      const docId = createOpts.id ?? mintDocId();

      if (!isValidDocId(docId)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Invalid workspace document ID: "${String(docId)}".`
        );
      }
      if (docs.has(docId)) {
        throw new WorkspaceError(
          'doc-exists',
          `Document "${docId}" already exists.`,
          { docId }
        );
      }

      const editor = options.createEditor({
        docId,
        initialValue: createOpts.initialValue
          ? cloneJson(createOpts.initialValue)
          : undefined,
      });
      const record = installDocRecord(docId, editor, createOpts.summary, 1);

      commitStorageBatch([
        {
          docId,
          entry: {
            document: cloneJson((editor as unknown as Editor).read.value()),
            ...(record.baseSummaryMeta !== undefined
              ? { summary: record.baseSummaryMeta }
              : {}),
            version: record.version,
          },
          op: 'put',
        },
      ]);

      fanoutCommit([{ docId, rebased: false }]);

      return Object.freeze({ docId, version: record.version });
    },
    deleteDoc: (docId) => {
      assertAlive();
      const doc = docs.get(docId);

      if (!doc) return false;
      try {
        (doc.editor as unknown as Editor).destroy();
      } catch {
        // Ignore teardown error.
      }
      docs.delete(docId);
      commitStorageBatch([{ docId, op: 'delete' }]);
      fanoutCommit([{ docId, rebased: false }]);

      return true;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const peer of peers.values()) {
        if (!peer.closed) {
          peer.closed = true;
          peer.shapes.clear();
          peer.openDocs.clear();
          peer.skeletonDocs.clear();
          peer.projectedBlockCache.clear();
          peer.onClose('server-destroyed');
        }
      }
      peers.clear();
      for (const doc of docs.values()) {
        try {
          (doc.editor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown error.
        }
      }
      docs.clear();
      handleLogs.clear();
    },
    getDocument: (docId) => {
      const doc = docs.get(docId);

      if (!doc) return null;

      return Object.freeze({
        document: cloneJson((doc.editor as unknown as Editor).read.value()),
        version: doc.version,
      });
    },
    listPeerIds: () => Object.freeze([...peers.keys()]),
    updateDoc: (docId, updater) => {
      assertAlive();
      const doc = docs.get(docId);

      if (!doc) {
        throw new WorkspaceError(
          'doc-not-found',
          `Document "${docId}" does not exist.`,
          { docId }
        );
      }

      const rawEditor = doc.editor as unknown as Editor;
      let capturedChange = DocumentChange.empty;
      const stopCapture = rawEditor.subscribeCommit((commit) => {
        capturedChange = capturedChange.compose(commit.changes);
      });

      try {
        updater(doc.editor);
      } finally {
        stopCapture();
      }

      doc.version += 1;
      const nextDoc = cloneJson(rawEditor.read.value());

      doc.history.push(
        Object.freeze({
          change: capturedChange,
          document: nextDoc,
          version: doc.version,
        })
      );
      trimDocHistory(doc);
      doc.canonicalSummary = deriveSummaryFromEditor(
        docId,
        rawEditor,
        doc.summaryIndex,
        doc.baseSummaryMeta,
        doc.canonicalSummary
      );
      commitStorageBatch([
        {
          docId,
          entry: {
            document: nextDoc,
            ...(doc.baseSummaryMeta !== undefined
              ? { summary: doc.baseSummaryMeta }
              : {}),
            version: doc.version,
          },
          op: 'put',
        },
      ]);

      fanoutCommit([{ change: capturedChange, docId, rebased: false }]);

      return doc.version;
    },
    updateGrant: (peerId, nextGrant) => {
      assertAlive();
      const peer = peers.get(peerId);

      if (!peer || peer.closed) return;

      peer.grantGeneration += 1;
      peer.projectedBlockCache.clear();

      const allKnownDocIds = new Set<DocId>([
        ...peer.knownDocs,
        ...peer.openDocs.keys(),
        ...peer.skeletonDocs,
      ]);

      for (const sub of peer.shapes.values()) {
        for (const docId of sub.lastSentSummaries.keys()) {
          allKnownDocIds.add(docId);
        }
      }

      if (nextGrant === null) {
        for (const docId of allKnownDocIds) {
          peer.onMessage({
            docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-revoked',
          });
        }
        peer.knownDocs.clear();
        peer.openDocs.clear();
        peer.skeletonDocs.clear();
        peer.projectedBlockCache.clear();
        peer.shapes.clear();
        peer.closed = true;
        peers.delete(peerId);
        peer.onClose('grant-revoked');

        return;
      }

      peer.grant = nextGrant;

      // 1. Revoke all newly inaccessible open, evicted, skeleton, or shape-cached docs, and
      // re-snapshot open docs ONLY when access, lens, or projected document actually changed.
      const cohortOps: WorkspaceDocCohortOp[] = [];
      const skeletonInvalidations: Array<
        Readonly<{ docId: DocId; viewRevision: string }>
      > = [];

      for (const docId of allKnownDocIds) {
        const isOpen = peer.openDocs.has(docId);
        const isSkeleton = peer.skeletonDocs.has(docId);
        const doc = docs.get(docId);

        if (!doc) {
          peer.openDocs.delete(docId);
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        const view = computePeerDocView(peer, doc, isOpen || isSkeleton);

        if (!view) {
          peer.openDocs.delete(docId);
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        if (isSkeleton && view.document) {
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;
          const nextIndexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });

          peer.projectedBlockCache.set(docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed: nextIndexed,
          });
          skeletonInvalidations.push({
            docId,
            viewRevision: nextIndexed.viewRevision,
          });
        }

        if (isOpen && view.document) {
          const openState = peer.openDocs.get(docId);
          const unchanged =
            openState !== undefined &&
            openState.access === view.access &&
            openState.lens === view.lens &&
            jsonEqual(openState.lastProjectedDoc, view.document);

          if (unchanged) {
            continue;
          }

          const nextProjVer =
            view.lens !== null
              ? (openState?.projectedVersion ?? 0) + 1
              : doc.version;
          const nextOpenState: PeerDocProjectionState = {
            access: view.access,
            lastProjectedDoc: view.document,
            lens: view.lens,
            minAcceptedGrantGen: peer.grantGeneration,
            projectedHistory: [],
            projectedToCanonical: new Map(),
            projectedVersion: nextProjVer,
          };

          recordProjectedMapping(
            nextOpenState,
            nextProjVer,
            doc.version,
            DocumentChange.empty,
            view.document
          );
          peer.openDocs.set(docId, nextOpenState);
          cohortOps.push(
            Object.freeze({
              access: view.access,
              docId,
              document: view.document,
              op: 'snapshot' as const,
              projected: view.lens !== null,
              replace: true,
              summary: view.summary,
              version: nextProjVer,
            })
          );
        }
      }

      if (cohortOps.length > 0) {
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          ops: Object.freeze(cohortOps),
          type: 'doc-cohort',
        });
      }

      for (const inv of skeletonInvalidations) {
        peer.onMessage({
          docId: inv.docId,
          grantGeneration: peer.grantGeneration,
          type: 'doc-skeleton-invalidated',
          viewRevision: inv.viewRevision,
        });
      }

      // 2. Invalidate every active Shape subscription via must-refetch (acl-changed).
      for (const sub of peer.shapes.values()) {
        const nextHandle = makeShapeHandle(peer, sub.specKey);

        sub.handle = nextHandle;
        sub.lastSentSummaries.clear();
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          handle: nextHandle,
          kind: 'must-refetch',
          reason: 'acl-changed',
          subscriptionId: sub.subscriptionId,
          type: 'shape-control',
        });
      }
    },
  });
};

/**
 * In-process synchronous loopback `WorkspaceTransport` binding a client
 * `createWorkspace` directly to a `WorkspaceSyncServer` without network serialization.
 */
export const loopbackWorkspaceTransport = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  server: WorkspaceSyncServer<TEditor>,
  request: WorkspaceAuthRequest
): WorkspaceTransport =>
  Object.freeze({
    connect: (handlers) => {
      const conn = server.connect(request, handlers);

      return Object.freeze({
        close: conn.close,
        send: conn.send,
      });
    },
  });

export {
  createWorkspaceSocketCodec,
  type WorkspaceSocketCodec,
  type WorkspaceSocketCodecOptions,
} from '../socket-codec';
export {
  loopbackWorkspaceMuxDial,
  type MultiplexedWorkspaceSocketConnection,
  multiplexWorkspaceSocket,
  type WorkspaceMuxWebSocketLike,
} from './multiplex';
