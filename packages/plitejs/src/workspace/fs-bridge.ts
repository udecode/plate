import { computeThreeWayBranchMerge } from '../core/branch-merge';
import { documentChangeBetween } from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import { preserveValueRecords } from '../core/record-store';
import { getRegisteredSetValuedResolver } from '../core/schema-compiler/properties';
import type {
  BlockIdSpanMap,
  ParsedBlockSpan,
  TextSourceSpan,
} from '../interfaces/bridge';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import {
  type Frontiers,
  normalizeFrontiersWire,
} from '../sync/wire/coordinates';
import { sha256HexSync } from '../sync/wire/sha256';
import type { StorageKey } from '../sync/wire/storage-adapter';
import {
  acquireFolderAuthorityLock,
  type FolderAuthorityConflict,
  type FolderAuthorityLock,
  isLockBoundToFileSystem,
} from './authority-lock';
import {
  type CloudSafeFilePayload,
  type CloudSafePolicy,
  type CloudSafeResult,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  verifyCloudSafeFile,
} from './frontmatter-cloud-safe';
import { normalizeVaultPath, type VaultPath } from './fs-adapter';
import {
  canonicalDocProjection,
  decodeJsonRecord,
  defaultDocIdToPath,
  defaultPathToDocId,
  encodeJsonRecord,
  type FileBridgeRecord,
  type FileReconcileResult,
  getStoredFrontmatter,
  hashDocProjection,
  isIgnoredVaultFile,
  isValidStoredBridgeRecord,
  makeConflictSiblingPath,
  type OpenWorkspaceFilesystemBridgeResult,
  overlayMainProjection,
  type PendingBridgeIntent,
  preserveNonFrontmatterMeta,
  type StoredPendingConflict,
  UTF8_DECODER,
  UTF8_ENCODER,
  type VaultReconcileReport,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeConflictResolution,
  type WorkspaceBridgeDeletePolicy,
  type WorkspaceBridgeTarget,
  type WorkspaceFilesystemBridge,
  type WorkspaceFilesystemBridgeOptions,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';
import { createFsBridgeReconciler } from './fs-bridge-reconcile';
import { isTerminalFollowUpResult } from './fs-bridge-reconcile-import';
import { rebindDocumentIds } from './rebind-ids';
import type { DocId, DocSummary } from './types';
import { getWorkspaceHost } from './workspace-host';

export {
  type FileBridgeRecord,
  type FileReconcileMetrics,
  type FileReconcileResult,
  type OpenWorkspaceFilesystemBridgeResult,
  type VaultReconcileReport,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeConflictResolution,
  type WorkspaceBridgeDeletePolicy,
  type WorkspaceBridgeTarget,
  type WorkspaceFilesystemBridge,
  type WorkspaceFilesystemBridgeOptions,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';

/**
 * Opens a single-authority, crash-safe, span-preserving 3-way filesystem bridge
 * between a plain-file vault (`FileSystemAdapter`) and a `Workspace` (+ optional `#7 LocalOplog`).
 */
export const openWorkspaceFilesystemBridge = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: WorkspaceFilesystemBridgeOptions<TEditor>
): Promise<OpenWorkspaceFilesystemBridgeResult> => {
  const { codec, fs, storage, workspace } = options;
  const bridgePort = getWorkspaceHost(workspace)?.bridge;

  if (!bridgePort) {
    throw new TypeError(
      'openWorkspaceFilesystemBridge requires a Workspace created by createWorkspace or openWorkspace.'
    );
  }

  let lock: FolderAuthorityLock;
  let ownsLock = false;

  if (options.lock) {
    if (!isLockBoundToFileSystem(options.lock, fs)) {
      throw new Error(
        'Injected FolderAuthorityLock was not acquired on the same FileSystemAdapter.'
      );
    }
    const verified = await options.lock.verify();

    if (!verified.ok) {
      return Object.freeze({
        conflict:
          verified.conflict ??
          Object.freeze({
            kind: 'foreign-sync-detected' as const,
            sentinels: [
              Object.freeze({
                kind: 'foreign-lock' as const,
                label: `Injected lock is not active (${verified.reason})`,
                path: options.lock.lockPath,
              }),
            ] as const,
          }),
        ok: false,
      });
    }
    ({ lock } = options);
  } else {
    const acquired = await acquireFolderAuthorityLock(fs, options.authority);

    if (!acquired.ok) {
      return acquired;
    }
    ({ lock } = acquired);
    ownsLock = true;
  }

  const namespace = options.namespace?.trim() || 'fs-bridge';
  const conflictPolicy: WorkspaceBridgeConflictPolicy =
    options.conflictPolicy ?? 'conflict-file';
  const conflictWinner: 'crdt' | 'disk' = options.conflictWinner ?? 'crdt';
  const deletePolicy: WorkspaceBridgeDeletePolicy =
    options.deletePolicy ?? 'keep-crdt';
  const blockPrivateOnTransport = options.blockPrivateOnTransport ?? true;
  const verifyDigestOnEcho = options.verifyDigestOnEcho ?? true;
  const massAbsenceThreshold = options.massAbsenceThreshold ?? 0.5;
  const now = options.now ?? (() => Date.now());
  const includeExtensions = (options.includeExtensions ?? ['.md']).map((ext) =>
    ext.toLowerCase()
  );
  const pathToDocId = options.pathToDocId ?? defaultPathToDocId;
  const docIdToPath =
    options.docIdToPath ??
    ((docId: DocId, _summary: DocSummary | null) => defaultDocIdToPath(docId));
  const atomicCas = typeof fs.writeFileIfMatch === 'function';

  if (blockPrivateOnTransport) {
    bridgePort.setCloudSafePolicy(options.cloudSafePolicy);
  }

  let destroyed = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  if (ownsLock) {
    const initialLease = lock.lease();
    const intervalMs = Math.max(
      50,
      Math.floor((initialLease?.leaseMs ?? 30_000) / 3)
    );

    heartbeatTimer = setInterval(() => {
      if (!destroyed) {
        void lock.renew();
      }
    }, intervalMs);
    if (
      typeof heartbeatTimer === 'object' &&
      heartbeatTimer !== null &&
      'unref' in heartbeatTimer &&
      typeof heartbeatTimer.unref === 'function'
    ) {
      heartbeatTimer.unref();
    }
  }

  // Per-path async mutex preventing concurrent reconcile/flush races on the same file.
  const pathQueues = new Map<string, Promise<unknown>>();
  const pendingWriteHashes = new Map<string, Set<string>>();

  const withPathLock = async <T>(
    relPath: VaultPath,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = pathQueues.get(relPath) ?? Promise.resolve();
    let releaseNext!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    const chained = prev.then(() => gate);

    pathQueues.set(relPath, chained);
    await prev;
    try {
      return await fn();
    } finally {
      releaseNext();
      if (pathQueues.get(relPath) === chained) {
        pathQueues.delete(relPath);
      }
    }
  };

  const recordKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'records',
    sha256HexSync(relPath),
  ];

  const docIndexKeyForDocId = (docId: DocId): StorageKey => [
    namespace,
    'doc-to-path',
    docId,
  ];

  const intentKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'intents',
    sha256HexSync(relPath),
  ];

  const conflictKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'conflicts',
    sha256HexSync(relPath),
  ];

  const loadRecordByPath = async (
    relPath: VaultPath
  ): Promise<FileBridgeRecord | null> => {
    const raw = decodeJsonRecord<unknown>(
      await storage.load(recordKeyForPath(relPath))
    );

    return isValidStoredBridgeRecord(raw) ? raw : null;
  };

  const loadPathForDocId = async (docId: DocId): Promise<VaultPath | null> => {
    const raw = decodeJsonRecord<Readonly<{ relPath?: string }>>(
      await storage.load(docIndexKeyForDocId(docId))
    );

    return typeof raw?.relPath === 'string'
      ? normalizeVaultPath(raw.relPath)
      : null;
  };

  const saveRecord = async (record: FileBridgeRecord): Promise<void> => {
    await storage.save(
      recordKeyForPath(record.relPath),
      encodeJsonRecord(record)
    );
    await storage.save(
      docIndexKeyForDocId(record.docId),
      encodeJsonRecord({ relPath: record.relPath })
    );
  };

  const deleteRecord = async (
    relPath: VaultPath,
    docId: DocId
  ): Promise<void> => {
    await storage.remove(recordKeyForPath(relPath));
    await storage.remove(docIndexKeyForDocId(docId));
    await storage.remove(conflictKeyForPath(relPath));
  };

  const listAllRecords = async (): Promise<FileBridgeRecord[]> => {
    const chunks = await storage.loadRange([namespace, 'records']);
    const out: FileBridgeRecord[] = [];

    for (const chunk of chunks) {
      const parsed = decodeJsonRecord<unknown>(chunk.data);

      if (isValidStoredBridgeRecord(parsed)) {
        out.push(parsed);
      }
    }

    return out;
  };

  const ensureAuthority = async (
    skipSentinelScan = false
  ): Promise<Awaited<ReturnType<FolderAuthorityLock['verify']>>> => {
    const check = await lock.verify({ skipSentinelScan });

    if (!check.ok) {
      // If we own the lock and it expired uncontested (e.g. laptop sleep or fake-clock jump),
      // atomically reclaim only if the lock on disk still carries our exact leaseToken.
      if (
        ownsLock &&
        check.reason === 'authority-lost' &&
        check.conflict === null
      ) {
        return lock.renew({ reclaimUncontested: true });
      }

      return check;
    }
    const elapsed = now() - check.lease.heartbeatAt;
    const renewThreshold = Math.max(1, Math.floor(check.lease.leaseMs / 3));

    if (elapsed >= renewThreshold) {
      return lock.renew();
    }

    return check;
  };

  const projectMarkdownCheckpoint = (
    liveDoc: EditorDocumentValue,
    diskText: string,
    baseSpans?: BlockIdSpanMap,
    fallbackSpans?: readonly ParsedBlockSpan[]
  ) => {
    const reparsed = codec.parseWithSpans(diskText);

    if (reparsed.ok) {
      const rebound = rebindDocumentIds({
        baseDoc: liveDoc,
        ...(baseSpans ? { baseSpans } : {}),
        nextDoc: reparsed.document,
        nextSpans: reparsed.blockSpans,
      });

      return {
        blockIdSpanMap: rebound.blockIdSpanMap,
        frontmatterSpan: reparsed.frontmatterSpan,
        parsed: true,
        projectedDoc: canonicalDocProjection(rebound.document),
      };
    }

    const fallback = rebindDocumentIds({
      baseDoc: liveDoc,
      ...(baseSpans ? { baseSpans } : {}),
      nextDoc: liveDoc,
      nextSpans: fallbackSpans ?? [],
    });

    return {
      blockIdSpanMap: fallback.blockIdSpanMap,
      frontmatterSpan: undefined,
      parsed: false,
      projectedDoc: canonicalDocProjection(fallback.document),
    };
  };

  const evaluateCloudSafeDual = (
    diskBytes: Uint8Array | null,
    liveDoc: EditorDocumentValue | null
  ): ReturnType<typeof inspectFrontmatterCloudSafe> => {
    if (diskBytes !== null) {
      const diskEval = inspectFrontmatterCloudSafe(
        diskBytes,
        options.cloudSafePolicy
      );

      if (!diskEval.ok) return diskEval;
    }
    if (liveDoc !== null) {
      const liveEval = inspectDocumentMetaCloudSafe(
        liveDoc,
        options.cloudSafePolicy
      );

      if (!liveEval.ok) return liveEval;
    }

    return Object.freeze({ frontmatter: null, ok: true });
  };

  const readUnifiedDocAndFrontiers = async (
    docId: DocId
  ): Promise<
    Readonly<{
      doc: EditorDocumentValue | null;
      frontiers: Frontiers;
      oplog: WorkspaceOplogHandle | null;
      wsDoc: EditorDocumentValue | null;
    }>
  > => {
    const wsDoc = await workspace.readDocument(docId);
    const oplog = options.oplogForDoc ? await options.oplogForDoc(docId) : null;

    if (oplog) {
      const frontiers = normalizeFrontiersWire(oplog.frontiers());

      if (frontiers.length === 0 && wsDoc === null) {
        return { doc: null, frontiers, oplog, wsDoc };
      }
      const rawOplogDoc = oplog.document();
      const doc = preserveNonFrontmatterMeta(
        wsDoc?.meta,
        rawOplogDoc,
        getStoredFrontmatter(wsDoc ?? rawOplogDoc)
      );

      return { doc, frontiers, oplog, wsDoc };
    }

    return { doc: wsDoc, frontiers: Object.freeze([]), oplog: null, wsDoc };
  };

  const commitUnifiedDoc = async (
    docId: DocId,
    prevDoc: EditorDocumentValue | null,
    nextDoc: EditorDocumentValue,
    oplog: WorkspaceOplogHandle | null,
    syncTransport: boolean,
    conflictRelPath?: VaultPath
  ): Promise<
    Readonly<{
      concurrentEditMerged: boolean;
      doc: EditorDocumentValue;
      frontiers: Frontiers;
    }>
  > => {
    const latestState = await readUnifiedDocAndFrontiers(docId);
    const latestDoc = latestState.doc;
    const latestWsDoc = latestState.wsDoc;

    let targetToCommit = preserveValueRecords(nextDoc, cloneJson(nextDoc));
    let concurrentEditMerged = false;

    // If a live CRDT edit landed while disk I/O was awaiting, 3-way merge it onto nextDoc
    // instead of clobbering the newer CRDT edit with a stale pre-await snapshot.
    if (
      prevDoc !== null &&
      latestDoc !== null &&
      !jsonEqual(prevDoc, latestDoc) &&
      !jsonEqual(latestDoc, nextDoc)
    ) {
      const schemaCtx = bridgePort.getSchemaContext(docId);
      const baseMain: EditorDocumentValue = {
        children: cloneJson(prevDoc.children),
      };
      const liveMain: EditorDocumentValue = {
        children: cloneJson(latestDoc.children),
      };
      const bridgeMain: EditorDocumentValue = {
        children: cloneJson(nextDoc.children),
      };
      const liveChange = documentChangeBetween(baseMain, liveMain, {
        isSetValued: schemaCtx.isSetValued,
      });
      const bridgeChange = documentChangeBetween(baseMain, bridgeMain, {
        isSetValued: schemaCtx.isSetValued,
      });
      let mergedChildren = latestDoc.children;

      if (!liveChange.empty && !bridgeChange.empty) {
        const probeStrategy =
          conflictPolicy === 'conflict-file'
            ? 'abort'
            : conflictPolicy === 'disk-wins'
              ? 'branch'
              : 'parent';
        const merged = computeThreeWayBranchMerge({
          base: baseMain,
          branchChanges: [bridgeChange],
          branchHead: bridgeMain,
          gridSpec: schemaCtx.gridSpec,
          isSetValued: schemaCtx.isSetValued,
          parentChanges: [liveChange],
          parentHead: liveMain,
          schema: schemaCtx.compiledSchema,
          strategy: probeStrategy,
          validateDocument: schemaCtx.validateDocument,
        });

        if (merged.kind === 'merged') {
          mergedChildren = merged.document.children;
        } else if (merged.kind === 'conflict' && conflictRelPath) {
          // Under `'conflict-file'`, preserve the colliding disk/bridge edits in a conflict
          // sibling before settling the live CRDT winner so disk edits are never silently lost.
          const losingSer = codec.serializeFresh(nextDoc);

          if (losingSer.ok) {
            await writeConflictSibling(conflictRelPath, losingSer.text);
          }
          const parentMerged = computeThreeWayBranchMerge({
            base: baseMain,
            branchChanges: [bridgeChange],
            branchHead: bridgeMain,
            gridSpec: schemaCtx.gridSpec,
            isSetValued: schemaCtx.isSetValued,
            parentChanges: [liveChange],
            parentHead: liveMain,
            schema: schemaCtx.compiledSchema,
            strategy: 'parent',
            validateDocument: schemaCtx.validateDocument,
          });

          if (parentMerged.kind === 'merged') {
            mergedChildren = parentMerged.document.children;
          }
        }
      } else if (liveChange.empty && !bridgeChange.empty) {
        mergedChildren = nextDoc.children;
      }

      const prevFm = getStoredFrontmatter(prevDoc);
      const liveFm = getStoredFrontmatter(latestDoc);
      const bridgeFm = getStoredFrontmatter(nextDoc);
      const resolvedFm = !jsonEqual(prevFm, liveFm) ? liveFm : bridgeFm;

      targetToCommit = preserveNonFrontmatterMeta(
        latestDoc.meta,
        overlayMainProjection(latestDoc, mergedChildren, resolvedFm),
        resolvedFm
      );
      concurrentEditMerged = true;
    }

    const effectiveSyncTransport =
      syncTransport &&
      !bridgePort.isTransportBlocked(docId) &&
      (!blockPrivateOnTransport ||
        !bridgePort.hasTransport() ||
        inspectDocumentMetaCloudSafe(targetToCommit, options.cloudSafePolicy)
          .ok);

    if (
      blockPrivateOnTransport &&
      bridgePort.hasTransport() &&
      !inspectDocumentMetaCloudSafe(targetToCommit, options.cloudSafePolicy).ok
    ) {
      bridgePort.setTransportBlocked(docId, true);
    }

    let settledDoc = preserveValueRecords(
      targetToCommit,
      cloneJson(targetToCommit)
    );
    let frontiers: Frontiers = Object.freeze([]);

    if (oplog) {
      const isSetValued =
        getRegisteredSetValuedResolver(oplog) ??
        bridgePort.getSchemaContext(docId).isSetValued;
      const oplogBefore = oplog.document();
      const change = documentChangeBetween(oplogBefore, settledDoc, {
        isSetValued,
      });

      if (!change.empty) {
        oplog.commit(change);
        await oplog.flush();
      }
      // Preserve ALL meta keys alongside oplog body materialization.
      settledDoc = preserveNonFrontmatterMeta(
        targetToCommit.meta,
        oplog.document(),
        getStoredFrontmatter(targetToCommit)
      );
      frontiers = normalizeFrontiersWire(oplog.frontiers());
    }

    const shouldUpdateWorkspace =
      latestWsDoc === null || !jsonEqual(latestWsDoc, settledDoc);

    if (shouldUpdateWorkspace) {
      await workspace.importCold(docId, settledDoc, {
        syncTransport: effectiveSyncTransport,
      });
      await workspace.flush();
    }

    return { concurrentEditMerged, doc: settledDoc, frontiers };
  };

  const atomicWriteDisk = async (
    relPath: VaultPath,
    bytes: Uint8Array,
    expectedDiskSha256: string | null
  ): Promise<
    | Readonly<{ ok: true; sha256: string }>
    | Readonly<{
        conflict?: FolderAuthorityConflict | null;
        ok: false;
        reason: 'authority-lost' | 'cas-mismatch';
      }>
  > => {
    const preAuth = await lock.verify({ skipSentinelScan: true });

    if (!preAuth.ok) {
      return {
        conflict: preAuth.conflict,
        ok: false,
        reason: 'authority-lost',
      };
    }

    const nextSha = sha256HexSync(bytes);
    let pendingSet = pendingWriteHashes.get(relPath);

    if (!pendingSet) {
      pendingSet = new Set();
      pendingWriteHashes.set(relPath, pendingSet);
    }
    pendingSet.add(nextSha);

    try {
      if (fs.writeFileIfMatch) {
        const postAuth = await lock.verify({ skipSentinelScan: true });

        if (!postAuth.ok) {
          return {
            conflict: postAuth.conflict,
            ok: false,
            reason: 'authority-lost',
          };
        }
        const swapped = await fs.writeFileIfMatch(
          relPath,
          bytes,
          expectedDiskSha256
        );

        return swapped
          ? { ok: true, sha256: nextSha }
          : { ok: false, reason: 'cas-mismatch' };
      }

      // Non-CAS adapter fallback: write temp file first, then re-verify lock + current digest
      // immediately before rename so intervening external writes during staging are rejected.
      const beforeBytes = await fs.readFile(relPath);
      const beforeSha = beforeBytes ? sha256HexSync(beforeBytes) : null;

      if (beforeSha !== expectedDiskSha256) {
        return { ok: false, reason: 'cas-mismatch' };
      }

      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const tmpPath = normalizeVaultPath(
        `.workspace/.tmp-${sha256HexSync(relPath).slice(0, 12)}-${suffix}.tmp`
      ) as VaultPath;

      await fs.writeFile(tmpPath, bytes);
      try {
        const preRenameAuth = await lock.verify({ skipSentinelScan: true });

        if (!preRenameAuth.ok) {
          await fs.deleteFile(tmpPath).catch(() => undefined);

          return {
            conflict: preRenameAuth.conflict,
            ok: false,
            reason: 'authority-lost',
          };
        }
        const recheckBytes = await fs.readFile(relPath);
        const recheckSha = recheckBytes ? sha256HexSync(recheckBytes) : null;

        if (recheckSha !== expectedDiskSha256) {
          await fs.deleteFile(tmpPath).catch(() => undefined);

          return { ok: false, reason: 'cas-mismatch' };
        }
        await fs.rename(tmpPath, relPath);
      } catch (error) {
        await fs.deleteFile(tmpPath).catch(() => undefined);
        throw error;
      }

      return { ok: true, sha256: nextSha };
    } finally {
      pendingSet.delete(nextSha);
      if (pendingSet.size === 0) {
        pendingWriteHashes.delete(relPath);
      }
    }
  };

  const writeDiskWithWalIntent = async (
    relPath: VaultPath,
    bytes: Uint8Array,
    expectedSha256: string | null,
    intent: Omit<
      PendingBridgeIntent,
      'relPath' | 'targetDiskSha256' | 'version'
    >
  ) => {
    const targetDiskSha256 = sha256HexSync(bytes);

    await storage.save(
      intentKeyForPath(relPath),
      encodeJsonRecord({
        ...intent,
        relPath,
        targetDiskSha256,
        version: 1,
      } satisfies PendingBridgeIntent)
    );

    const wrote = await atomicWriteDisk(relPath, bytes, expectedSha256);

    if (!wrote.ok) {
      await storage.remove(intentKeyForPath(relPath));
    }

    return wrote;
  };

  const saveDiskCheckpoint = async (
    checkpointOptions: Readonly<{
      blockSpans?: readonly ParsedBlockSpan[];
      doc: EditorDocumentValue;
      docId: DocId;
      frontiers: Frontiers;
      frontmatterSpan?: TextSourceSpan;
      prevSpans?: BlockIdSpanMap;
      relPath: VaultPath;
      sha256: string;
      stat?: { mtimeMs: number; size: number } | null;
      text: string;
    }>
  ) => {
    const nextStat =
      checkpointOptions.stat !== undefined
        ? checkpointOptions.stat
        : await fs.stat(checkpointOptions.relPath);
    const checkpoint = projectMarkdownCheckpoint(
      checkpointOptions.doc,
      checkpointOptions.text,
      checkpointOptions.prevSpans,
      checkpointOptions.blockSpans
    );
    const fmSpan =
      checkpoint.frontmatterSpan ?? checkpointOptions.frontmatterSpan;

    await saveRecord({
      blockIdSpanMap: checkpoint.blockIdSpanMap,
      docId: checkpointOptions.docId,
      ...(fmSpan ? { frontmatterSpan: fmSpan } : {}),
      lastBaseText: checkpointOptions.text,
      lastDiskMtimeMs: nextStat?.mtimeMs,
      lastDiskSha256: checkpointOptions.sha256,
      lastDiskSize: nextStat?.size,
      lastDocHash: hashDocProjection(checkpointOptions.doc),
      lastFrontiers: checkpointOptions.frontiers,
      lastProjectedDoc: checkpoint.projectedDoc,
      relPath: checkpointOptions.relPath,
      version: 1,
    });

    return checkpoint;
  };

  const writeConflictSibling = async (
    relPath: VaultPath,
    losingText: string
  ): Promise<VaultPath> => {
    const bytes = UTF8_ENCODER.encode(losingText);
    const shortHash = sha256HexSync(bytes).slice(0, 8);
    const candidate = makeConflictSiblingPath(relPath, shortHash);

    for (let suffix = 0; suffix < 8; suffix += 1) {
      const path =
        suffix === 0
          ? candidate
          : makeConflictSiblingPath(relPath, `${shortHash}${suffix}`);

      if (fs.createFileExclusive) {
        const created = await fs.createFileExclusive(path, bytes);

        if (created) return path;
        const existing = await fs.readFile(path);

        if (existing && sha256HexSync(existing) === sha256HexSync(bytes)) {
          return path;
        }
      } else {
        await fs.writeFile(path, bytes);

        return path;
      }
    }

    return candidate;
  };

  const settlePendingIntentIfAny = async (
    relPath: VaultPath
  ): Promise<void> => {
    const intent = decodeJsonRecord<PendingBridgeIntent>(
      await storage.load(intentKeyForPath(relPath))
    );

    if (!intent || intent.version !== 1) return;

    const [record, diskBytes] = await Promise.all([
      loadRecordByPath(relPath),
      fs.readFile(relPath),
    ]);
    const diskSha = diskBytes ? sha256HexSync(diskBytes) : null;
    const {
      doc: currentDoc,
      frontiers: currentFrontiers,
      oplog,
      wsDoc,
    } = await readUnifiedDocAndFrontiers(intent.docId);

    // Case A: Non-pull disk write ALREADY succeeded before crash (flush, first-export, merge).
    if (
      intent.direction !== 'pull' &&
      diskBytes &&
      intent.targetDiskSha256 !== undefined &&
      diskSha === intent.targetDiskSha256 &&
      intent.targetDoc !== undefined &&
      intent.targetDocHash !== undefined
    ) {
      let checkpointDoc = intent.targetDoc;
      let checkpointDocHash = intent.targetDocHash;
      let settledFrontiers = currentFrontiers;

      if (intent.direction === 'merge') {
        const wsMatches =
          wsDoc !== null && hashDocProjection(wsDoc) === intent.targetDocHash;
        const docMatches =
          currentDoc !== null &&
          hashDocProjection(currentDoc) === intent.targetDocHash;

        if (!wsMatches || !docMatches) {
          // Replay merge against the pre-commit `baseDoc` so any newer live edit made after
          // restart is 3-way merged instead of overwritten back to `intent.targetDoc`.
          const committed = await commitUnifiedDoc(
            intent.docId,
            intent.baseDoc ?? null,
            intent.targetDoc,
            oplog,
            intent.targetSyncTransport ?? true,
            relPath
          );

          settledFrontiers = committed.frontiers;
          if (!committed.concurrentEditMerged) {
            checkpointDoc = committed.doc;
            checkpointDocHash = hashDocProjection(committed.doc);
          }
        }
      }
      // For `flush` and `first-export`, disk already matches `intent.targetDoc`; never revert
      // a newer post-restart CRDT edit — record `lastDocHash = intent.targetDocHash` so the
      // caller's normal Case 1 path flushes any newer CRDT edits to disk immediately.

      const diskText = UTF8_DECODER.decode(diskBytes);
      const checkpoint = projectMarkdownCheckpoint(
        checkpointDoc,
        diskText,
        record?.blockIdSpanMap
      );
      const stat = await fs.stat(relPath);

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: intent.docId,
        ...(checkpoint.frontmatterSpan
          ? { frontmatterSpan: checkpoint.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha,
        lastDiskSize: stat?.size,
        lastDocHash: checkpointDocHash,
        lastFrontiers: settledFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });

      await storage.remove(intentKeyForPath(relPath));

      return;
    }

    // Case B: Pull crashed after CRDT/oplog commit but before workspace publish or checkpoint save.
    if (
      intent.direction === 'pull' &&
      diskBytes &&
      diskSha !== null &&
      diskSha === intent.expectedDiskSha256 &&
      intent.targetDoc !== undefined &&
      intent.targetDocHash !== undefined &&
      currentDoc !== null &&
      hashDocProjection(currentDoc) === intent.targetDocHash
    ) {
      let settledDoc = currentDoc;
      let settledFrontiers = currentFrontiers;

      if (wsDoc === null || hashDocProjection(wsDoc) !== intent.targetDocHash) {
        const committed = await commitUnifiedDoc(
          intent.docId,
          intent.baseDoc ?? wsDoc,
          currentDoc,
          oplog,
          intent.targetSyncTransport ?? true,
          relPath
        );

        settledDoc = committed.doc;
        settledFrontiers = committed.frontiers;
      }

      const diskText = UTF8_DECODER.decode(diskBytes);
      const checkpoint = projectMarkdownCheckpoint(
        settledDoc,
        diskText,
        record?.blockIdSpanMap
      );
      const stat = await fs.stat(relPath);

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: intent.docId,
        ...(checkpoint.frontmatterSpan
          ? { frontmatterSpan: checkpoint.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha,
        lastDiskSize: stat?.size,
        lastDocHash: hashDocProjection(settledDoc),
        lastFrontiers: settledFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });
    }

    await storage.remove(intentKeyForPath(relPath));
  };

  const resolveTarget = async (
    target: WorkspaceBridgeTarget
  ): Promise<Readonly<{ docId: DocId | null; relPath: VaultPath | null }>> => {
    if ('path' in target) {
      const normalized = normalizeVaultPath(target.path);

      if (!normalized) return { docId: null, relPath: null };
      const record = await loadRecordByPath(normalized);

      return {
        docId: record?.docId ?? null,
        relPath: normalized,
      };
    }
    const relPath = await loadPathForDocId(target.docId);

    return { docId: target.docId, relPath };
  };

  const reconcileFileUnlocked = createFsBridgeReconciler({
    atomicWriteDisk,
    blockPrivateOnTransport,
    bridgePort,
    codec,
    commitUnifiedDoc,
    conflictKeyForPath,
    conflictPolicy,
    conflictWinner,
    deletePolicy,
    deleteRecord,
    ensureAuthority,
    evaluateCloudSafeDual,
    fs,
    includeExtensions,
    intentKeyForPath,
    isDestroyed: () => destroyed,
    loadRecordByPath,
    options,
    pathToDocId,
    pendingWriteHashes,
    projectMarkdownCheckpoint,
    readUnifiedDocAndFrontiers,
    saveDiskCheckpoint,
    saveRecord,
    settlePendingIntentIfAny,
    storage,
    verifyDigestOnEcho,
    writeConflictSibling,
    writeDiskWithWalIntent,
  });

  const reconcileFile = async (
    rawPath: string | VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(rawPath);

    if (!relPath) {
      return Object.freeze({
        message: `Invalid VaultPath "${String(rawPath)}".`,
        relPath: rawPath as VaultPath,
        status: 'error',
      });
    }

    return withPathLock(relPath, () => reconcileFileUnlocked(relPath));
  };

  const flushDoc = async (docId: DocId): Promise<FileReconcileResult> => {
    const existingPath = await loadPathForDocId(docId);

    if (existingPath) {
      return reconcileFile(existingPath);
    }

    const summary = workspace.doc(docId).summary();
    const targetPath = docIdToPath(docId, summary);

    if (!targetPath) {
      return Object.freeze({
        message: `docIdToPath returned null for "${docId}".`,
        relPath: `${docId}.md` as VaultPath,
        status: 'error',
      });
    }

    return withPathLock(targetPath, async () => {
      if (destroyed) {
        return Object.freeze({
          message: 'WorkspaceFilesystemBridge has been destroyed.',
          relPath: targetPath,
          status: 'error',
        });
      }
      const authCheck = await ensureAuthority(false);

      if (!authCheck.ok) {
        return Object.freeze({
          conflict: authCheck.conflict,
          relPath: targetPath,
          status: 'authority-lost',
        });
      }

      await settlePendingIntentIfAny(targetPath);

      const existingRecord = await loadRecordByPath(targetPath);

      if (existingRecord) {
        if (existingRecord.docId !== docId) {
          return Object.freeze({
            message: `Path collision: "${targetPath}" is already bound to "${existingRecord.docId}", cannot flush "${docId}".`,
            relPath: targetPath,
            status: 'error',
          });
        }

        return reconcileFileUnlocked(targetPath, 0, true);
      }

      const { doc, frontiers } = await readUnifiedDocAndFrontiers(docId);

      if (!doc) {
        return Object.freeze({
          message: `Document "${docId}" not found in workspace.`,
          relPath: targetPath,
          status: 'error',
        });
      }

      const serialized = codec.serializeFresh(doc);

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath: targetPath,
          status: 'error',
        });
      }

      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const targetDiskSha256 = sha256HexSync(outBytes);
      const targetDocHash = hashDocProjection(doc);
      const exportDualEval = evaluateCloudSafeDual(outBytes, doc);

      // Persist crash-recovery WAL intent BEFORE writing first export so an interrupted
      // export recovers its `targetPath -> docId` binding instead of duplicating on restart.
      await storage.save(
        intentKeyForPath(targetPath),
        encodeJsonRecord({
          direction: 'first-export',
          docId,
          expectedDiskSha256: null,
          relPath: targetPath,
          targetDiskSha256,
          targetDoc: doc,
          targetDocHash,
          targetSyncTransport:
            exportDualEval.ok ||
            !blockPrivateOnTransport ||
            !bridgePort.hasTransport(),
          version: 1,
        } satisfies PendingBridgeIntent)
      );

      const wrote = await atomicWriteDisk(targetPath, outBytes, null);

      if (!wrote.ok) {
        await storage.remove(intentKeyForPath(targetPath));
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath: targetPath,
            status: 'authority-lost',
          });
        }

        return reconcileFileUnlocked(targetPath, 0, true);
      }

      const stat = await fs.stat(targetPath);
      const checkpoint = projectMarkdownCheckpoint(
        doc,
        serialized.text,
        undefined,
        serialized.blockSpans
      );

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId,
        ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
          ? {
              frontmatterSpan:
                checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
            }
          : {}),
        lastBaseText: serialized.text,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: wrote.sha256,
        lastDiskSize: stat?.size,
        lastDocHash: targetDocHash,
        lastFrontiers: frontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath: targetPath,
        version: 1,
      });
      await storage.remove(intentKeyForPath(targetPath));

      return Object.freeze({
        docId,
        fellBackToFresh: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedSpanCount: 0,
        relPath: targetPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'flushed-to-disk',
      });
    });
  };

  const reconcileAll = async (): Promise<VaultReconcileReport> => {
    const authCheck = await ensureAuthority(false);

    if (!authCheck.ok) {
      return Object.freeze({
        results: Object.freeze([
          Object.freeze({
            conflict: authCheck.conflict,
            relPath: lock.lockPath,
            status: 'authority-lost' as const,
          }),
        ]),
      });
    }

    let entries;

    try {
      entries = await fs.listFiles();
    } catch {
      return Object.freeze({
        abortedReason: 'list-failed',
        results: Object.freeze([]),
      });
    }

    const diskPaths = new Set<VaultPath>();

    for (const entry of entries) {
      if (entry.kind !== 'file') continue;
      if (isIgnoredVaultFile(entry.path, includeExtensions)) continue;
      diskPaths.add(entry.path);
    }

    const records = await listAllRecords();

    // Mass-absence guard protects against unmounted folders or mid-checkout states.
    if (records.length >= 4) {
      let missingCount = 0;

      for (const rec of records) {
        if (!diskPaths.has(rec.relPath)) {
          missingCount += 1;
        }
      }
      if (missingCount / records.length >= massAbsenceThreshold) {
        return Object.freeze({
          abortedReason: 'mass-absence',
          results: Object.freeze([]),
        });
      }
    }

    const unionPaths = new Set<VaultPath>(diskPaths);

    for (const rec of records) {
      unionPaths.add(rec.relPath);
    }

    const sortedPaths = [...unionPaths].sort();
    const results: FileReconcileResult[] = [];

    for (const relPath of sortedPaths) {
      results.push(
        await withPathLock(relPath, () =>
          reconcileFileUnlocked(relPath, 0, true)
        )
      );
    }

    return Object.freeze({
      results: Object.freeze(results),
    });
  };

  const resolveConflict = async (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ): Promise<FileReconcileResult> => {
    const resolved = await resolveTarget(target);

    if (!resolved.relPath) {
      return Object.freeze({
        message: 'Could not resolve target to a bridged VaultPath.',
        relPath: ('path' in target ? target.path : target.docId) as VaultPath,
        status: 'error',
      });
    }

    const { relPath } = resolved;

    return withPathLock(relPath, async () => {
      const authCheck = await ensureAuthority(false);

      if (!authCheck.ok) {
        return Object.freeze({
          conflict: authCheck.conflict,
          relPath,
          status: 'authority-lost',
        });
      }

      const pending = decodeJsonRecord<StoredPendingConflict>(
        await storage.load(conflictKeyForPath(relPath))
      );

      if (!pending || pending.version !== 1) {
        return Object.freeze({
          message: `No pending conflict found for "${relPath}".`,
          relPath,
          status: 'error',
        });
      }

      const { doc: currentDoc, oplog } = await readUnifiedDocAndFrontiers(
        pending.docId
      );
      const baseMain: EditorDocumentValue = {
        children: cloneJson(pending.baseDoc.children),
      };
      const crdtMain: EditorDocumentValue = {
        children: cloneJson(pending.crdtDoc.children),
      };
      const diskMain: EditorDocumentValue = {
        children: cloneJson(pending.diskDoc.children),
      };
      const schemaCtx = bridgePort.getSchemaContext(pending.docId);
      const mergeResult = computeThreeWayBranchMerge({
        base: baseMain,
        branchChanges: [
          documentChangeBetween(baseMain, diskMain, {
            isSetValued: schemaCtx.isSetValued,
          }),
        ],
        branchHead: diskMain,
        gridSpec: schemaCtx.gridSpec,
        isSetValued: schemaCtx.isSetValued,
        parentChanges: [
          documentChangeBetween(baseMain, crdtMain, {
            isSetValued: schemaCtx.isSetValued,
          }),
        ],
        parentHead: crdtMain,
        resolutions: resolution.resolutions,
        schema: schemaCtx.compiledSchema,
        strategy: 'abort',
        validateDocument: schemaCtx.validateDocument,
      });

      if (mergeResult.kind === 'conflict') {
        return Object.freeze({
          conflicts: mergeResult.conflicts,
          docId: pending.docId,
          frontmatterConflict: pending.frontmatterConflict,
          lossyBlockIds: Object.freeze([]),
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'conflict',
        });
      }

      const chosenFm =
        resolution.frontmatter === 'disk'
          ? getStoredFrontmatter(pending.diskDoc)
          : getStoredFrontmatter(pending.crdtDoc);
      const resolvedPendingMain =
        mergeResult.kind === 'merged'
          ? mergeResult.document.children
          : pending.crdtDoc.children;
      const resolvedFromPending = overlayMainProjection(
        pending.crdtDoc,
        resolvedPendingMain,
        chosenFm
      );

      // Carry forward any newer CRDT edits made to unrelated blocks since the conflict
      // was recorded instead of reverting the live document to `pending.crdtDoc`.
      let mergedLiveDoc = resolvedFromPending;

      if (
        currentDoc !== null &&
        !jsonEqual(currentDoc, pending.crdtDoc) &&
        !jsonEqual(currentDoc, resolvedFromPending)
      ) {
        const currentMain: EditorDocumentValue = {
          children: cloneJson(currentDoc.children),
        };
        const resolvedMain: EditorDocumentValue = {
          children: cloneJson(resolvedFromPending.children),
        };
        const newerCrdtChange = documentChangeBetween(crdtMain, currentMain, {
          isSetValued: schemaCtx.isSetValued,
        });
        const resolutionChange = documentChangeBetween(crdtMain, resolvedMain, {
          isSetValued: schemaCtx.isSetValued,
        });
        let combinedMain = resolvedMain.children;

        if (!newerCrdtChange.empty && !resolutionChange.empty) {
          const carried = computeThreeWayBranchMerge({
            base: crdtMain,
            branchChanges: [resolutionChange],
            branchHead: resolvedMain,
            gridSpec: schemaCtx.gridSpec,
            isSetValued: schemaCtx.isSetValued,
            parentChanges: [newerCrdtChange],
            parentHead: currentMain,
            schema: schemaCtx.compiledSchema,
            strategy: 'branch',
            validateDocument: schemaCtx.validateDocument,
          });

          if (carried.kind === 'merged') {
            combinedMain = carried.document.children;
          }
        } else if (!newerCrdtChange.empty && resolutionChange.empty) {
          combinedMain = currentMain.children;
        }

        const liveFm = getStoredFrontmatter(currentDoc);
        const pendingFm = getStoredFrontmatter(pending.crdtDoc);
        const finalFm =
          resolution.frontmatter !== undefined
            ? chosenFm
            : !jsonEqual(liveFm, pendingFm)
              ? liveFm
              : chosenFm;

        mergedLiveDoc = preserveNonFrontmatterMeta(
          currentDoc.meta,
          overlayMainProjection(currentDoc, combinedMain, finalFm),
          finalFm
        );
      }

      const serialized = codec.serializeFresh(mergedLiveDoc);

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }
      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const cloudEval = evaluateCloudSafeDual(outBytes, mergedLiveDoc);
      const resolveSyncTransport =
        !bridgePort.isTransportBlocked(pending.docId) &&
        (cloudEval.ok ||
          !blockPrivateOnTransport ||
          !bridgePort.hasTransport());

      if (
        !cloudEval.ok &&
        blockPrivateOnTransport &&
        bridgePort.hasTransport()
      ) {
        bridgePort.setTransportBlocked(pending.docId, true);
      }

      const wrote = await writeDiskWithWalIntent(
        relPath,
        outBytes,
        pending.diskSha256,
        {
          baseDoc: currentDoc ?? undefined,
          direction: 'merge',
          docId: pending.docId,
          expectedDiskSha256: pending.diskSha256,
          targetDoc: mergedLiveDoc,
          targetDocHash: hashDocProjection(mergedLiveDoc),
          targetSyncTransport: resolveSyncTransport,
        }
      );

      if (!wrote.ok) {
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath,
            status: 'authority-lost',
          });
        }

        return Object.freeze({
          message: `Disk file "${relPath}" changed while resolving conflict.`,
          relPath,
          status: 'error',
        });
      }
      const [committed, stat] = await Promise.all([
        commitUnifiedDoc(
          pending.docId,
          currentDoc,
          mergedLiveDoc,
          oplog,
          resolveSyncTransport,
          relPath
        ),
        fs.stat(relPath),
      ]);
      const checkpoint = await saveDiskCheckpoint({
        blockSpans: serialized.blockSpans,
        doc: committed.concurrentEditMerged ? mergedLiveDoc : committed.doc,
        docId: pending.docId,
        frontiers: committed.frontiers,
        frontmatterSpan: serialized.frontmatterSpan,
        relPath,
        sha256: wrote.sha256,
        stat,
        text: serialized.text,
      });
      await storage.remove(intentKeyForPath(relPath));
      await storage.remove(conflictKeyForPath(relPath));

      if (committed.concurrentEditMerged) {
        const followUp = await reconcileFileUnlocked(relPath, 1, false);

        if (isTerminalFollowUpResult(followUp)) return followUp;
      }

      return Object.freeze({
        docId: pending.docId,
        fellBackToFresh: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: true,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedIds: Object.freeze(Object.keys(checkpoint.blockIdSpanMap)),
        preservedSpanCount: 0,
        relPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'merged',
      });
    });
  };

  const checkCloudSafe = async (
    target: WorkspaceBridgeTarget,
    checkOptions?: Readonly<{ policy?: CloudSafePolicy }>
  ): Promise<CloudSafeResult<CloudSafeFilePayload>> => {
    const authCheck = await lock.verify();

    if (!authCheck.ok) {
      return Object.freeze({
        detail: `Folder authority lost (${authCheck.reason}).`,
        ok: false,
        reason: 'authority-lost',
      });
    }

    const resolved = await resolveTarget(target);

    if (!resolved.relPath) {
      return Object.freeze({
        detail: 'Target document is not bridged to a vault path.',
        ok: false,
        reason: 'missing-file',
      });
    }

    const policy = checkOptions?.policy ?? options.cloudSafePolicy;
    const liveDoc = resolved.docId
      ? await workspace.readDocument(resolved.docId)
      : null;

    if (liveDoc) {
      const liveCheck = inspectDocumentMetaCloudSafe(liveDoc, policy);

      if (!liveCheck.ok) {
        return liveCheck;
      }
    }

    return verifyCloudSafeFile(fs, resolved.relPath, {
      ...(resolved.docId ? { docId: resolved.docId } : {}),
      ...(liveDoc ? { liveDocument: liveDoc } : {}),
      now,
      policy,
    });
  };

  const getRecord = async (
    target: WorkspaceBridgeTarget
  ): Promise<FileBridgeRecord | null> => {
    const resolved = await resolveTarget(target);

    if (!resolved.relPath) return null;

    return loadRecordByPath(resolved.relPath);
  };

  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (ownsLock) {
      await lock.release();
    }
  };

  const bridge: WorkspaceFilesystemBridge = Object.freeze({
    atomicCas,
    checkCloudSafe,
    destroy,
    flushDoc,
    getRecord,
    lock,
    reconcileAll,
    reconcileFile,
    resolveConflict,
  });

  return Object.freeze({ bridge, ok: true });
};
