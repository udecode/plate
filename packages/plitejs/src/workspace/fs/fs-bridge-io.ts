import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import { documentChangeBetween } from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { preserveValueRecords } from '../../core/record-store';
import { getRegisteredSetValuedResolver } from '../../core/schema-compiler/properties';
import type {
  BlockIdSpanMap,
  ParsedBlockSpan,
  TextSourceSpan,
  WorkspaceDocumentCodec,
} from '../../interfaces/bridge';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import {
  type Frontiers,
  normalizeFrontiersWire,
} from '../../sync/wire/coordinates';
import { sha256HexSync } from '../../sync/wire/sha256';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import {
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
} from '../frontmatter-cloud-safe';
import type { DocId, Workspace } from '../types';
import type { WorkspaceInternalBridgePort } from '../workspace-host';
import type {
  FolderAuthorityConflict,
  FolderAuthorityLock,
} from './authority-lock';
import {
  type FileSystemAdapter,
  normalizeVaultPath,
  type VaultPath,
} from './fs-adapter';
import {
  canonicalDocProjection,
  decodeJsonRecord,
  encodeJsonRecord,
  type FileBridgeRecord,
  getStoredFrontmatter,
  hashDocProjection,
  isValidStoredBridgeRecord,
  makeConflictSiblingPath,
  overlayMainProjection,
  type PendingBridgeIntent,
  preserveNonFrontmatterMeta,
  UTF8_DECODER,
  UTF8_ENCODER,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeTarget,
  type WorkspaceFilesystemBridgeOptions,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';
import { rebindDocumentIds } from './rebind-ids';

export const createFsBridgeIo = <TEditor extends EditorRuntimeCarrier = Editor>(
  ctx: Readonly<{
    blockPrivateOnTransport: boolean;
    bridgePort: WorkspaceInternalBridgePort;
    codec: WorkspaceDocumentCodec;
    conflictPolicy: WorkspaceBridgeConflictPolicy;
    fs: FileSystemAdapter;
    lock: FolderAuthorityLock;
    namespace: string;
    now: () => number;
    options: WorkspaceFilesystemBridgeOptions;
    ownsLock: boolean;
    storage: StorageAdapter;
    workspace: Workspace<TEditor>;
  }>
) => {
  const {
    blockPrivateOnTransport,
    bridgePort,
    codec,
    conflictPolicy,
    fs,
    lock,
    namespace,
    now,
    options,
    ownsLock,
    storage,
    workspace,
  } = ctx;

  const pendingWriteHashes = new Map<string, Set<string>>();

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

  return {
    atomicWriteDisk,
    commitUnifiedDoc,
    conflictKeyForPath,
    deleteRecord,
    ensureAuthority,
    evaluateCloudSafeDual,
    intentKeyForPath,
    listAllRecords,
    loadPathForDocId,
    loadRecordByPath,
    pendingWriteHashes,
    projectMarkdownCheckpoint,
    readUnifiedDocAndFrontiers,
    resolveTarget,
    saveDiskCheckpoint,
    saveRecord,
    settlePendingIntentIfAny,
    writeConflictSibling,
    writeDiskWithWalIntent,
  };
};
