import { cloneJson, jsonEqual } from '../core/change/json';
import { applyV4Steps } from '../core/change/v4/apply';
import type { V4Step } from '../core/change/v4/types';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { TextSourceSpan } from '../interfaces/bridge';
import type { EditorDocumentValue } from '../interfaces/editor';
import {
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
} from './frontmatter-cloud-safe';
import type { VaultPath } from './fs-adapter';
import {
  applyFrontmatterToDoc,
  canonicalDocProjection,
  encodeJsonRecord,
  type FileBridgeRecord,
  type FileReconcileResult,
  getStoredFrontmatter,
  hashDocProjection,
  MAX_CAS_RETRIES,
  overlayMainProjection,
  type PendingBridgeIntent,
  type StoredPendingConflict,
  UTF8_DECODER,
  UTF8_ENCODER,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';
import type { FsBridgeReconcileDeps } from './fs-bridge-reconcile';
import { rebindDocumentIds } from './rebind-ids';
import { parseDocId } from './url';

export const isTerminalFollowUpResult = (
  result: FileReconcileResult
): boolean =>
  result.status === 'authority-lost' ||
  result.status === 'blocked-private' ||
  result.status === 'conflict' ||
  result.status === 'deleted' ||
  result.status === 'error';

export const reconcileDiskOnlyFastForward = async <
  TEditor extends EditorRuntimeCarrier,
>(
  deps: FsBridgeReconcileDeps<TEditor>,
  ctx: Readonly<{
    bytesRead: number;
    casAttempt: number;
    crdtDoc: EditorDocumentValue | null;
    diskBodySteps: readonly V4Step[];
    diskFm: unknown;
    diskFmChanged: boolean;
    diskSha256: string;
    diskText: string;
    frontmatterSpan?: TextSourceSpan;
    oplog: WorkspaceOplogHandle | null;
    rebound: ReturnType<typeof rebindDocumentIds>;
    reconcileFileUnlocked: (
      relPath: VaultPath,
      casAttempt?: number,
      skipSentinelScan?: boolean
    ) => Promise<FileReconcileResult>;
    record: FileBridgeRecord;
    relPath: VaultPath;
    skipSentinelScan: boolean;
    stat: Readonly<{ mtimeMs: number; size: number }> | null;
    syncTransport: boolean;
  }>
): Promise<FileReconcileResult> => {
  const { commitUnifiedDoc, intentKeyForPath, saveRecord, storage } = deps;
  const {
    bytesRead,
    casAttempt,
    crdtDoc,
    diskBodySteps,
    diskFm,
    diskFmChanged,
    diskSha256,
    diskText,
    frontmatterSpan,
    oplog,
    rebound,
    reconcileFileUnlocked,
    record,
    relPath,
    skipSentinelScan,
    stat,
    syncTransport,
  } = ctx;

  const targetBase = crdtDoc ?? record.lastProjectedDoc;
  let nextLiveDoc: EditorDocumentValue;

  if (diskBodySteps.length > 0) {
    const appliedMain = applyV4Steps(
      { children: cloneJson(targetBase.children) },
      diskBodySteps
    );

    nextLiveDoc = overlayMainProjection(
      targetBase,
      appliedMain.children,
      diskFmChanged ? diskFm : getStoredFrontmatter(targetBase)
    );
  } else {
    nextLiveDoc = applyFrontmatterToDoc(
      targetBase,
      diskFmChanged ? diskFm : getStoredFrontmatter(targetBase)
    );
  }

  const targetDocHash = hashDocProjection(nextLiveDoc);

  await storage.save(
    intentKeyForPath(relPath),
    encodeJsonRecord({
      baseDoc: crdtDoc,
      direction: 'pull',
      docId: record.docId,
      expectedDiskSha256: diskSha256,
      relPath,
      targetDoc: nextLiveDoc,
      targetDocHash,
      targetSyncTransport: syncTransport,
      version: 1,
    } satisfies PendingBridgeIntent)
  );

  const committed = await commitUnifiedDoc(
    record.docId,
    crdtDoc,
    nextLiveDoc,
    oplog,
    syncTransport,
    relPath
  );

  await saveRecord({
    blockIdSpanMap: rebound.blockIdSpanMap,
    docId: record.docId,
    ...(frontmatterSpan ? { frontmatterSpan } : {}),
    lastBaseText: diskText,
    lastDiskMtimeMs: stat?.mtimeMs,
    lastDiskSha256: diskSha256,
    lastDiskSize: stat?.size,
    lastDocHash: hashDocProjection(
      committed.concurrentEditMerged ? nextLiveDoc : committed.doc
    ),
    lastFrontiers: committed.frontiers,
    lastProjectedDoc: canonicalDocProjection(rebound.document),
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
      merged: false,
      parsed: true,
      written: false,
    }),
    preservedIds: rebound.preservedIds,
    relPath,
    remintedIds: rebound.remintedIds,
    sha256: diskSha256,
    status: 'pulled-from-disk',
  });
};

export const reconcileInitialImport = async <
  TEditor extends EditorRuntimeCarrier,
>(
  deps: FsBridgeReconcileDeps<TEditor>,
  ctx: Readonly<{
    bytesRead: number;
    casAttempt: number;
    diskBytes: Uint8Array;
    diskSha256: string;
    reconcileFileUnlocked: (
      relPath: VaultPath,
      casAttempt?: number,
      skipSentinelScan?: boolean
    ) => Promise<FileReconcileResult>;
    relPath: VaultPath;
    skipSentinelScan: boolean;
    stat: Readonly<{ mtimeMs: number; size: number }> | null;
  }>
): Promise<FileReconcileResult> => {
  const {
    blockPrivateOnTransport,
    bridgePort,
    codec,
    commitUnifiedDoc,
    conflictKeyForPath,
    conflictPolicy,
    conflictWinner,
    evaluateCloudSafeDual,
    intentKeyForPath,
    options,
    pathToDocId,
    readUnifiedDocAndFrontiers,
    saveDiskCheckpoint,
    saveRecord,
    storage,
    writeConflictSibling,
    writeDiskWithWalIntent,
  } = deps;
  const {
    bytesRead,
    casAttempt,
    diskBytes,
    diskSha256,
    reconcileFileUnlocked,
    relPath,
    skipSentinelScan,
    stat,
  } = ctx;

  const docId = pathToDocId(relPath);

  if (!parseDocId(docId)) {
    return Object.freeze({
      message: `pathToDocId("${relPath}") returned invalid DocId "${String(docId)}".`,
      relPath,
      status: 'error',
    });
  }

  const cloudEval = inspectFrontmatterCloudSafe(
    diskBytes,
    options.cloudSafePolicy
  );
  const hasTransport = bridgePort.hasTransport();

  if (!cloudEval.ok && hasTransport && blockPrivateOnTransport) {
    return Object.freeze({
      detail: cloudEval.detail,
      docId,
      metrics: Object.freeze({
        bytesRead,
        merged: false,
        parsed: false,
        written: false,
      }),
      relPath,
      status: 'blocked-private',
    });
  }

  let diskText: string;

  try {
    diskText = UTF8_DECODER.decode(diskBytes);
  } catch {
    return Object.freeze({
      message: `File "${relPath}" is not valid UTF-8.`,
      relPath,
      status: 'error',
    });
  }

  const parsed = codec.parseWithSpans(diskText);

  if (!parsed.ok) {
    return Object.freeze({
      message: parsed.message,
      relPath,
      status: 'error',
    });
  }

  const {
    doc: existingDoc,
    frontiers: existingFrontiers,
    oplog,
  } = await readUnifiedDocAndFrontiers(docId);
  const rebound = rebindDocumentIds({
    baseDoc: existingDoc ?? { children: [] },
    nextDoc: parsed.document,
    nextSpans: parsed.blockSpans,
  });

  const dualEval = evaluateCloudSafeDual(
    diskBytes,
    existingDoc ?? rebound.document
  );
  const parsedMetaEval = inspectDocumentMetaCloudSafe(
    rebound.document,
    options.cloudSafePolicy
  );

  if (
    (!dualEval.ok || !parsedMetaEval.ok) &&
    hasTransport &&
    blockPrivateOnTransport
  ) {
    bridgePort.setTransportBlocked(docId, true);

    return Object.freeze({
      detail: !parsedMetaEval.ok
        ? parsedMetaEval.detail
        : !dualEval.ok
          ? dualEval.detail
          : 'Blocked private document on transport-backed workspace.',
      docId,
      metrics: Object.freeze({
        bytesRead,
        merged: false,
        parsed: true,
        written: false,
      }),
      relPath,
      status: 'blocked-private',
    });
  }
  const syncTransport =
    (dualEval.ok && parsedMetaEval.ok) ||
    !blockPrivateOnTransport ||
    !hasTransport;
  const targetDoc = existingDoc
    ? overlayMainProjection(
        existingDoc,
        rebound.document.children,
        getStoredFrontmatter(rebound.document)
      )
    : rebound.document;

  // Base-less reattachment: if doc already existed with different content, honor all conflictPolicy modes.
  const reattachDiffers =
    existingDoc !== null &&
    !jsonEqual(
      canonicalDocProjection(existingDoc),
      canonicalDocProjection(rebound.document)
    );

  if (existingDoc && reattachDiffers) {
    if (conflictPolicy === 'crdt-wins') {
      const serialized = codec.serializeFresh(existingDoc);

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }
      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const wrote = await writeDiskWithWalIntent(
        relPath,
        outBytes,
        diskSha256,
        {
          direction: 'flush',
          docId,
          expectedDiskSha256: diskSha256,
          targetDoc: existingDoc,
          targetDocHash: hashDocProjection(existingDoc),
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
        if (casAttempt < MAX_CAS_RETRIES) {
          return reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          message: `CAS conflict during crdt-wins reattachment on "${relPath}".`,
          relPath,
          status: 'error',
        });
      }
      await saveDiskCheckpoint({
        blockSpans: serialized.blockSpans,
        doc: existingDoc,
        docId,
        frontiers: existingFrontiers,
        frontmatterSpan: serialized.frontmatterSpan,
        relPath,
        sha256: wrote.sha256,
        text: serialized.text,
      });
      await storage.remove(intentKeyForPath(relPath));

      return Object.freeze({
        docId,
        fellBackToFresh: true,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: true,
          written: true,
        }),
        preservedSpanCount: 0,
        relPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'flushed-to-disk',
      });
    }

    if (conflictPolicy === 'keep-conflicts') {
      await storage.save(
        conflictKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: { children: [] },
          conflicts: [],
          crdtDoc: existingDoc,
          diskDoc: rebound.document,
          diskSha256,
          diskText,
          docId,
          frontmatterConflict: !jsonEqual(
            getStoredFrontmatter(existingDoc),
            getStoredFrontmatter(rebound.document)
          ),
          relPath,
          version: 1,
        } satisfies StoredPendingConflict)
      );

      return Object.freeze({
        conflicts: Object.freeze([]),
        docId,
        frontmatterConflict: !jsonEqual(
          getStoredFrontmatter(existingDoc),
          getStoredFrontmatter(rebound.document)
        ),
        lossyBlockIds: Object.freeze([]),
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: true,
          written: false,
        }),
        relPath,
        status: 'conflict',
      });
    }

    if (conflictPolicy === 'conflict-file') {
      const winnerIsCrdt = conflictWinner === 'crdt';
      const losingDoc = winnerIsCrdt ? rebound.document : existingDoc;
      const losingSerialized = codec.serializeFresh(losingDoc);
      const losingText = winnerIsCrdt
        ? diskText
        : losingSerialized.ok
          ? losingSerialized.text
          : diskText;
      const conflictPath = await writeConflictSibling(relPath, losingText);
      const winningDoc = winnerIsCrdt ? existingDoc : targetDoc;
      const winningSerialized = winnerIsCrdt
        ? codec.serializeFresh(winningDoc)
        : null;
      let finalSha = diskSha256;
      let finalText = diskText;

      let wroteWalIntent = false;

      if (winnerIsCrdt && winningSerialized?.ok) {
        const outBytes = UTF8_ENCODER.encode(winningSerialized.text);
        const wrote = await writeDiskWithWalIntent(
          relPath,
          outBytes,
          diskSha256,
          {
            baseDoc: existingDoc,
            direction: 'merge',
            docId,
            expectedDiskSha256: diskSha256,
            targetDoc: winningDoc,
            targetDocHash: hashDocProjection(winningDoc),
            targetSyncTransport: syncTransport,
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
          if (casAttempt < MAX_CAS_RETRIES) {
            return reconcileFileUnlocked(
              relPath,
              casAttempt + 1,
              skipSentinelScan
            );
          }

          return Object.freeze({
            message: `CAS conflict settling reattachment on "${relPath}".`,
            relPath,
            status: 'error',
          });
        }
        wroteWalIntent = true;
        finalSha = wrote.sha256;
        finalText = winningSerialized.text;
      }
      const committed = await commitUnifiedDoc(
        docId,
        existingDoc,
        winningDoc,
        oplog,
        syncTransport
      );
      await saveDiskCheckpoint({
        blockSpans: winningSerialized?.ok
          ? winningSerialized.blockSpans
          : parsed.blockSpans,
        doc: committed.doc,
        docId,
        frontiers: committed.frontiers,
        relPath,
        sha256: finalSha,
        text: finalText,
      });
      if (wroteWalIntent) {
        await storage.remove(intentKeyForPath(relPath));
      }

      return Object.freeze({
        conflictPath,
        conflicts: Object.freeze([]),
        docId,
        frontmatterConflict: false,
        lossyBlockIds: Object.freeze([]),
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
    // `'disk-wins'` falls through to commit `targetDoc`.
  }

  const committed = await commitUnifiedDoc(
    docId,
    existingDoc,
    targetDoc,
    oplog,
    syncTransport
  );

  await saveRecord({
    blockIdSpanMap: rebound.blockIdSpanMap,
    docId,
    ...(parsed.frontmatterSpan
      ? { frontmatterSpan: parsed.frontmatterSpan }
      : {}),
    lastBaseText: diskText,
    lastDiskMtimeMs: stat?.mtimeMs,
    lastDiskSha256: diskSha256,
    lastDiskSize: stat?.size,
    lastDocHash: hashDocProjection(committed.doc),
    lastFrontiers: committed.frontiers,
    lastProjectedDoc: canonicalDocProjection(rebound.document),
    relPath,
    version: 1,
  });

  return Object.freeze({
    docId,
    metrics: Object.freeze({
      bytesRead,
      merged: false,
      parsed: true,
      written: false,
    }),
    preservedIds: rebound.preservedIds,
    relPath,
    remintedIds: rebound.remintedIds,
    sha256: diskSha256,
    status: 'imported',
  });
};
