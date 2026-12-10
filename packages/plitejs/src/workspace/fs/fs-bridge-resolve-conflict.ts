import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import { documentChangeBetween } from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { DocId } from '../types';
import type { VaultPath } from './fs-adapter';
import {
  decodeJsonRecord,
  type FileReconcileResult,
  getStoredFrontmatter,
  hashDocProjection,
  overlayMainProjection,
  preserveNonFrontmatterMeta,
  type StoredPendingConflict,
  UTF8_ENCODER,
  type WorkspaceBridgeConflictResolution,
  type WorkspaceBridgeTarget,
} from './fs-bridge-helpers';
import type { FsBridgeReconcileDeps } from './fs-bridge-reconcile';
import { isTerminalFollowUpResult } from './fs-bridge-reconcile-import';

export const resolveBridgeConflict = async (
  deps: Readonly<
    Pick<
      FsBridgeReconcileDeps,
      | 'blockPrivateOnTransport'
      | 'bridgePort'
      | 'codec'
      | 'commitUnifiedDoc'
      | 'conflictKeyForPath'
      | 'ensureAuthority'
      | 'evaluateCloudSafeDual'
      | 'fs'
      | 'intentKeyForPath'
      | 'readUnifiedDocAndFrontiers'
      | 'saveDiskCheckpoint'
      | 'storage'
      | 'writeDiskWithWalIntent'
    > & {
      reconcileFileUnlocked: (
        relPath: VaultPath,
        casAttempt?: number,
        skipSentinelScan?: boolean
      ) => Promise<FileReconcileResult>;
      resolveTarget: (
        target: WorkspaceBridgeTarget
      ) => Promise<
        Readonly<{ docId: DocId | null; relPath: VaultPath | null }>
      >;
      withPathLock: <T>(relPath: VaultPath, fn: () => Promise<T>) => Promise<T>;
    }
  >,
  target: WorkspaceBridgeTarget,
  resolution: WorkspaceBridgeConflictResolution
): Promise<FileReconcileResult> => {
  const {
    blockPrivateOnTransport,
    bridgePort,
    codec,
    commitUnifiedDoc,
    conflictKeyForPath,
    ensureAuthority,
    evaluateCloudSafeDual,
    fs,
    intentKeyForPath,
    readUnifiedDocAndFrontiers,
    reconcileFileUnlocked,
    resolveTarget,
    saveDiskCheckpoint,
    storage,
    withPathLock,
    writeDiskWithWalIntent,
  } = deps;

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
      (cloudEval.ok || !blockPrivateOnTransport || !bridgePort.hasTransport());

    if (!cloudEval.ok && blockPrivateOnTransport && bridgePort.hasTransport()) {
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
