import { jsonEqual } from '../../core/change/json';
import type { EditorBranchConflict } from '../../interfaces/branch';
import type { ParsedBlockSpan, TextSourceSpan } from '../../interfaces/bridge';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { sha256HexSync } from '../../sync/wire/sha256';
import type { VaultPath } from './fs-adapter';
import {
  canonicalDocProjection,
  encodeJsonRecord,
  type FileBridgeRecord,
  type FileReconcileResult,
  hashDocProjection,
  MAX_CAS_RETRIES,
  overlayMainProjection,
  type PendingBridgeIntent,
  type StoredPendingConflict,
  UTF8_ENCODER,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';
import type { FsBridgeReconcileDeps } from './fs-bridge-reconcile';
import { isTerminalFollowUpResult } from './fs-bridge-reconcile-import';
import type { RebindDocumentIdsResult } from './rebind-ids';

export const reconcileDiskConflict = async (
  deps: FsBridgeReconcileDeps,
  ctx: Readonly<{
    bodyConflicts: readonly EditorBranchConflict[];
    bytesRead: number;
    casAttempt: number;
    crdtDoc: EditorDocumentValue;
    crdtFm: unknown;
    diskBytes: Uint8Array;
    diskFm: unknown;
    diskSha256: string;
    diskText: string;
    frontmatterConflict: boolean;
    hasAmbiguousConflict: boolean;
    hasTransport: boolean;
    lossyTouched: readonly string[];
    mergedFm: unknown;
    mergedMainChildren: EditorDocumentValue['children'];
    oplog: WorkspaceOplogHandle | null;
    parsedDiskBlockSpans: readonly ParsedBlockSpan[];
    parsedDiskFrontmatterSpan: TextSourceSpan | undefined;
    rebound: RebindDocumentIdsResult;
    reconcileFileUnlocked: (
      relPath: VaultPath,
      casAttempt?: number,
      skipSentinelScan?: boolean
    ) => Promise<FileReconcileResult>;
    record: FileBridgeRecord;
    relPath: VaultPath;
    skipSentinelScan: boolean;
    syncTransport: boolean;
  }>
): Promise<FileReconcileResult> => {
  const {
    atomicWriteDisk,
    blockPrivateOnTransport,
    codec,
    commitUnifiedDoc,
    conflictKeyForPath,
    conflictPolicy,
    conflictWinner,
    evaluateCloudSafeDual,
    fs,
    intentKeyForPath,
    projectMarkdownCheckpoint,
    saveRecord,
    storage,
    writeConflictSibling,
  } = deps;
  const {
    bodyConflicts,
    bytesRead,
    casAttempt,
    crdtDoc,
    crdtFm,
    diskBytes,
    diskFm,
    diskSha256,
    diskText,
    frontmatterConflict,
    hasAmbiguousConflict,
    hasTransport,
    lossyTouched,
    mergedFm,
    mergedMainChildren,
    oplog,
    parsedDiskBlockSpans,
    parsedDiskFrontmatterSpan,
    rebound,
    reconcileFileUnlocked,
    record,
    relPath,
    skipSentinelScan,
    syncTransport,
  } = ctx;

  if (conflictPolicy === 'crdt-wins') {
    // Keep all non-conflicting disk edits already merged into `mergedMainChildren`,
    // resolving only conflicting spans/frontmatter in favor of CRDT.
    const resolvedDoc = overlayMainProjection(
      crdtDoc,
      hasAmbiguousConflict ? crdtDoc.children : mergedMainChildren,
      frontmatterConflict ? crdtFm : mergedFm
    );
    const serialized = codec.serializePreservingSpans({
      baseDoc: rebound.document,
      baseSpans: rebound.blockIdSpanMap,
      baseText: diskText,
      nextDoc: resolvedDoc,
    });

    if (!serialized.ok) {
      return Object.freeze({
        message: serialized.message,
        relPath,
        status: 'error',
      });
    }
    const outBytes = UTF8_ENCODER.encode(serialized.text);
    const targetDiskSha256 = sha256HexSync(outBytes);
    const targetDocHash = hashDocProjection(resolvedDoc);
    const resolvedDualEval = evaluateCloudSafeDual(outBytes, resolvedDoc);
    const resolvedSyncTransport =
      syncTransport &&
      (resolvedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

    await storage.save(
      intentKeyForPath(relPath),
      encodeJsonRecord({
        baseDoc: crdtDoc,
        direction: 'merge',
        docId: record.docId,
        expectedDiskSha256: diskSha256,
        relPath,
        targetDiskSha256,
        targetDoc: resolvedDoc,
        targetDocHash,
        targetSyncTransport: resolvedSyncTransport,
        version: 1,
      } satisfies PendingBridgeIntent)
    );
    const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

    if (!wrote.ok) {
      await storage.remove(intentKeyForPath(relPath));
      if (wrote.reason === 'authority-lost') {
        return Object.freeze({
          conflict: wrote.conflict ?? null,
          relPath,
          status: 'authority-lost',
        });
      }
      if (casAttempt < MAX_CAS_RETRIES) {
        return reconcileFileUnlocked(relPath, casAttempt + 1, skipSentinelScan);
      }

      return Object.freeze({
        message: `CAS conflict during crdt-wins flush on "${relPath}".`,
        relPath,
        status: 'error',
      });
    }
    const [committed, nextStat] = await Promise.all([
      commitUnifiedDoc(
        record.docId,
        crdtDoc,
        resolvedDoc,
        oplog,
        resolvedSyncTransport,
        relPath
      ),
      fs.stat(relPath),
    ]);
    const checkpoint = projectMarkdownCheckpoint(
      committed.concurrentEditMerged ? resolvedDoc : committed.doc,
      serialized.text,
      rebound.blockIdSpanMap,
      serialized.blockSpans
    );

    await saveRecord({
      blockIdSpanMap: checkpoint.blockIdSpanMap,
      docId: record.docId,
      ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
        ? {
            frontmatterSpan:
              checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
          }
        : {}),
      lastBaseText: serialized.text,
      lastDiskMtimeMs: nextStat?.mtimeMs,
      lastDiskSha256: wrote.sha256,
      lastDiskSize: nextStat?.size,
      lastDocHash: hashDocProjection(
        committed.concurrentEditMerged ? resolvedDoc : committed.doc
      ),
      lastFrontiers: committed.frontiers,
      lastProjectedDoc: checkpoint.projectedDoc,
      relPath,
      version: 1,
    });
    await storage.remove(intentKeyForPath(relPath));

    if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
      const followUp = await reconcileFileUnlocked(
        relPath,
        casAttempt + 1,
        skipSentinelScan
      );

      if (isTerminalFollowUpResult(followUp)) return followUp;
    }

    return Object.freeze({
      docId: record.docId,
      fellBackToFresh: serialized.fellBackToFresh,
      metrics: Object.freeze({
        bytesRead,
        merged: true,
        parsed: true,
        written: true,
      }),
      preservedIds: rebound.preservedIds,
      preservedSpanCount: serialized.preservedSpanCount,
      relPath,
      rewrittenSpanCount: serialized.rewrittenSpanCount,
      sha256: wrote.sha256,
      status: 'merged',
    });
  }

  if (conflictPolicy === 'disk-wins') {
    // Keep all non-conflicting CRDT edits already merged into `mergedMainChildren`,
    // resolving only conflicting spans/frontmatter in favor of disk.
    const nextLiveDoc = overlayMainProjection(
      crdtDoc,
      hasAmbiguousConflict ? rebound.document.children : mergedMainChildren,
      frontmatterConflict ? diskFm : mergedFm
    );
    const needsDiskWrite = !jsonEqual(
      canonicalDocProjection(nextLiveDoc),
      canonicalDocProjection(rebound.document)
    );
    let finalSha = diskSha256;
    let finalText = diskText;
    let wroteDisk = false;
    let fallbackSpans = parsedDiskBlockSpans;
    let finalFmSpan = parsedDiskFrontmatterSpan;

    if (needsDiskWrite) {
      const serialized = codec.serializePreservingSpans({
        baseDoc: rebound.document,
        baseSpans: rebound.blockIdSpanMap,
        baseText: diskText,
        nextDoc: nextLiveDoc,
      });

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }
      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const resolvedDualEval = evaluateCloudSafeDual(outBytes, nextLiveDoc);
      const resolvedSyncTransport =
        syncTransport &&
        (resolvedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: crdtDoc,
          direction: 'merge',
          docId: record.docId,
          expectedDiskSha256: diskSha256,
          relPath,
          targetDiskSha256: sha256HexSync(outBytes),
          targetDoc: nextLiveDoc,
          targetDocHash: hashDocProjection(nextLiveDoc),
          targetSyncTransport: resolvedSyncTransport,
          version: 1,
        } satisfies PendingBridgeIntent)
      );
      const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

      if (!wrote.ok) {
        await storage.remove(intentKeyForPath(relPath));
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath,
            status: 'authority-lost',
          });
        }
        if (casAttempt < MAX_CAS_RETRIES) {
          return reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          message: `CAS conflict during disk-wins merge on "${relPath}".`,
          relPath,
          status: 'error',
        });
      }
      finalSha = wrote.sha256;
      finalText = serialized.text;
      fallbackSpans = serialized.blockSpans;
      finalFmSpan = serialized.frontmatterSpan;
      wroteDisk = true;
    } else {
      const pullDualEval = evaluateCloudSafeDual(diskBytes, nextLiveDoc);

      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: crdtDoc,
          direction: 'pull',
          docId: record.docId,
          expectedDiskSha256: diskSha256,
          relPath,
          targetDoc: nextLiveDoc,
          targetDocHash: hashDocProjection(nextLiveDoc),
          targetSyncTransport:
            syncTransport &&
            (pullDualEval.ok || !blockPrivateOnTransport || !hasTransport),
          version: 1,
        } satisfies PendingBridgeIntent)
      );
    }
    const finalBytes = UTF8_ENCODER.encode(finalText);
    const finalDualEval = evaluateCloudSafeDual(finalBytes, nextLiveDoc);
    const [committed, nextStat] = await Promise.all([
      commitUnifiedDoc(
        record.docId,
        crdtDoc,
        nextLiveDoc,
        oplog,
        syncTransport &&
          (finalDualEval.ok || !blockPrivateOnTransport || !hasTransport),
        relPath
      ),
      fs.stat(relPath),
    ]);
    const checkpoint = projectMarkdownCheckpoint(
      committed.concurrentEditMerged ? nextLiveDoc : committed.doc,
      finalText,
      rebound.blockIdSpanMap,
      fallbackSpans
    );

    await saveRecord({
      blockIdSpanMap: checkpoint.blockIdSpanMap,
      docId: record.docId,
      ...((checkpoint.frontmatterSpan ?? finalFmSpan)
        ? { frontmatterSpan: checkpoint.frontmatterSpan ?? finalFmSpan }
        : {}),
      lastBaseText: finalText,
      lastDiskMtimeMs: nextStat?.mtimeMs,
      lastDiskSha256: finalSha,
      lastDiskSize: nextStat?.size,
      lastDocHash: hashDocProjection(
        committed.concurrentEditMerged ? nextLiveDoc : committed.doc
      ),
      lastFrontiers: committed.frontiers,
      lastProjectedDoc: checkpoint.projectedDoc,
      relPath,
      version: 1,
    });
    await storage.remove(intentKeyForPath(relPath));

    if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
      const followUp = await reconcileFileUnlocked(
        relPath,
        casAttempt + 1,
        skipSentinelScan
      );

      if (isTerminalFollowUpResult(followUp)) return followUp;
    }

    return Object.freeze({
      docId: record.docId,
      metrics: Object.freeze({
        bytesRead,
        merged: true,
        parsed: true,
        written: wroteDisk,
      }),
      preservedIds: rebound.preservedIds,
      relPath,
      remintedIds: rebound.remintedIds,
      sha256: finalSha,
      status: 'pulled-from-disk',
    });
  }

  if (conflictPolicy === 'conflict-file') {
    const winnerIsCrdt = conflictWinner === 'crdt';
    let conflictPath: VaultPath;
    let finalSha = diskSha256;
    let finalText = diskText;
    let fallbackSpans = parsedDiskBlockSpans;
    let finalFmSpan = parsedDiskFrontmatterSpan;
    let winningDoc = crdtDoc;

    if (winnerIsCrdt) {
      // Preserve losing external disk bytes in `<stem>.conflict-<shortSha>.md`, flush CRDT winner to `relPath`.
      conflictPath = await writeConflictSibling(relPath, diskText);
      const serialized = codec.serializePreservingSpans({
        baseDoc: rebound.document,
        baseSpans: rebound.blockIdSpanMap,
        baseText: diskText,
        nextDoc: crdtDoc,
      });

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }
      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const cfDualEval = evaluateCloudSafeDual(outBytes, crdtDoc);

      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: crdtDoc,
          direction: 'flush',
          docId: record.docId,
          expectedDiskSha256: diskSha256,
          relPath,
          targetDiskSha256: sha256HexSync(outBytes),
          targetDoc: crdtDoc,
          targetDocHash: hashDocProjection(crdtDoc),
          targetSyncTransport:
            syncTransport &&
            (cfDualEval.ok || !blockPrivateOnTransport || !hasTransport),
          version: 1,
        } satisfies PendingBridgeIntent)
      );
      const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

      if (!wrote.ok) {
        await storage.remove(intentKeyForPath(relPath));
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath,
            status: 'authority-lost',
          });
        }
        if (casAttempt < MAX_CAS_RETRIES) {
          return reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          message: `CAS conflict settling conflict-file on "${relPath}".`,
          relPath,
          status: 'error',
        });
      }
      finalSha = wrote.sha256;
      finalText = serialized.text;
      finalFmSpan = serialized.frontmatterSpan;
      fallbackSpans = serialized.blockSpans;
    } else {
      // Keep disk winner on `relPath`, write losing CRDT snapshot to conflict sibling, pull disk to CRDT.
      const crdtSerialized = codec.serializeFresh(crdtDoc);

      conflictPath = await writeConflictSibling(
        relPath,
        crdtSerialized.ok ? crdtSerialized.text : record.lastBaseText
      );
      winningDoc = overlayMainProjection(
        crdtDoc,
        rebound.document.children,
        diskFm
      );
      const cfDualEval = evaluateCloudSafeDual(diskBytes, winningDoc);

      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: crdtDoc,
          direction: 'pull',
          docId: record.docId,
          expectedDiskSha256: diskSha256,
          relPath,
          targetDoc: winningDoc,
          targetDocHash: hashDocProjection(winningDoc),
          targetSyncTransport:
            syncTransport &&
            (cfDualEval.ok || !blockPrivateOnTransport || !hasTransport),
          version: 1,
        } satisfies PendingBridgeIntent)
      );
    }

    const winBytes = UTF8_ENCODER.encode(finalText);
    const winDualEval = evaluateCloudSafeDual(winBytes, winningDoc);
    const [committed, nextStat] = await Promise.all([
      commitUnifiedDoc(
        record.docId,
        crdtDoc,
        winningDoc,
        oplog,
        syncTransport &&
          (winDualEval.ok || !blockPrivateOnTransport || !hasTransport),
        relPath
      ),
      fs.stat(relPath),
    ]);
    const checkpoint = projectMarkdownCheckpoint(
      committed.concurrentEditMerged ? winningDoc : committed.doc,
      finalText,
      rebound.blockIdSpanMap,
      fallbackSpans
    );

    await saveRecord({
      blockIdSpanMap: checkpoint.blockIdSpanMap,
      docId: record.docId,
      ...((checkpoint.frontmatterSpan ?? finalFmSpan)
        ? { frontmatterSpan: checkpoint.frontmatterSpan ?? finalFmSpan }
        : {}),
      lastBaseText: finalText,
      lastDiskMtimeMs: nextStat?.mtimeMs,
      lastDiskSha256: finalSha,
      lastDiskSize: nextStat?.size,
      lastDocHash: hashDocProjection(
        committed.concurrentEditMerged ? winningDoc : committed.doc
      ),
      lastFrontiers: committed.frontiers,
      lastProjectedDoc: checkpoint.projectedDoc,
      relPath,
      version: 1,
    });
    await storage.remove(intentKeyForPath(relPath));

    if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
      const followUp = await reconcileFileUnlocked(
        relPath,
        casAttempt + 1,
        skipSentinelScan
      );

      if (isTerminalFollowUpResult(followUp)) return followUp;
    }

    return Object.freeze({
      conflictPath,
      conflicts: Object.freeze([...bodyConflicts]),
      docId: record.docId,
      frontmatterConflict,
      lossyBlockIds: lossyTouched,
      metrics: Object.freeze({
        bytesRead,
        merged: false,
        parsed: true,
        written: true,
      }),
      relPath,
      status: 'conflict',
    });
  }

  // `'keep-conflicts'`: store conflict state for explicit `resolveConflict()`.
  await storage.save(
    conflictKeyForPath(relPath),
    encodeJsonRecord({
      baseDoc: record.lastProjectedDoc,
      conflicts: bodyConflicts,
      crdtDoc,
      diskDoc: rebound.document,
      diskSha256,
      diskText,
      docId: record.docId,
      frontmatterConflict,
      relPath,
      version: 1,
    } satisfies StoredPendingConflict)
  );

  return Object.freeze({
    conflicts: Object.freeze([...bodyConflicts]),
    docId: record.docId,
    frontmatterConflict,
    lossyBlockIds: lossyTouched,
    metrics: Object.freeze({
      bytesRead,
      merged: false,
      parsed: true,
      written: false,
    }),
    relPath,
    status: 'conflict',
  });
};
