import { computeThreeWayBranchMerge } from '../core/branch-merge';
import { documentChangeBetween } from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import { extractV4Between } from '../core/change/v4/extract';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { EditorBranchConflict } from '../interfaces/branch';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { Frontiers } from '../sync/wire/coordinates';
import { sha256HexSync } from '../sync/wire/sha256';
import {
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
} from './frontmatter-cloud-safe';
import type { VaultPath } from './fs-adapter';
import {
  canonicalDocProjection,
  encodeJsonRecord,
  extractBlockEncodedHashes,
  type FileBridgeRecord,
  type FileReconcileResult,
  findTouchedLossyBlockIds,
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
import {
  isTerminalFollowUpResult,
  reconcileDiskOnlyFastForward,
} from './fs-bridge-reconcile-import';
import { rebindDocumentIds } from './rebind-ids';

export const reconcileDiskChanged = async <
  TEditor extends EditorRuntimeCarrier,
>(
  deps: FsBridgeReconcileDeps<TEditor>,
  ctx: Readonly<{
    bytesRead: number;
    casAttempt: number;
    crdtChanged: boolean;
    crdtDoc: EditorDocumentValue | null;
    crdtFrontiers: Frontiers;
    diskBytes: Uint8Array;
    diskSha256: string;
    oplog: WorkspaceOplogHandle | null;
    reconcileFileUnlocked: (
      relPath: VaultPath,
      casAttempt?: number,
      skipSentinelScan?: boolean
    ) => Promise<FileReconcileResult>;
    record: FileBridgeRecord;
    relPath: VaultPath;
    skipSentinelScan: boolean;
    stat: Readonly<{ mtimeMs: number; size: number }> | null;
  }>
): Promise<FileReconcileResult> => {
  const {
    atomicWriteDisk,
    blockPrivateOnTransport,
    bridgePort,
    codec,
    commitUnifiedDoc,
    conflictKeyForPath,
    conflictPolicy,
    conflictWinner,
    evaluateCloudSafeDual,
    fs,
    intentKeyForPath,
    options,
    projectMarkdownCheckpoint,
    saveRecord,
    storage,
    writeConflictSibling,
  } = deps;
  const {
    bytesRead,
    casAttempt,
    crdtChanged,
    crdtDoc,
    diskBytes,
    diskSha256,
    oplog,
    reconcileFileUnlocked,
    record,
    relPath,
    skipSentinelScan,
    stat,
  } = ctx;

  // --- Disk changed: check CloudSafe fail-closed BEFORE admitting newly private disk snapshots ---
  const hasTransport = bridgePort.hasTransport();
  const diskCloudEval = inspectFrontmatterCloudSafe(
    diskBytes,
    options.cloudSafePolicy
  );
  const liveCloudEval =
    crdtDoc !== null
      ? inspectDocumentMetaCloudSafe(crdtDoc, options.cloudSafePolicy)
      : Object.freeze({ frontmatter: null, ok: true as const });

  if (hasTransport && blockPrivateOnTransport) {
    if (!liveCloudEval.ok) {
      bridgePort.setTransportBlocked(record.docId, true);
    }
    if (!diskCloudEval.ok) {
      bridgePort.setTransportBlocked(record.docId, true);

      return Object.freeze({
        detail: diskCloudEval.detail,
        docId: record.docId,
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

  const parsedDisk = codec.parseWithSpans(diskText);

  if (!parsedDisk.ok) {
    return Object.freeze({
      message: parsedDisk.message,
      relPath,
      status: 'error',
    });
  }

  const rebound = rebindDocumentIds({
    baseDoc: record.lastProjectedDoc,
    baseSpans: record.blockIdSpanMap,
    nextDoc: parsedDisk.document,
    nextSpans: parsedDisk.blockSpans,
  });

  const syncTransport =
    !bridgePort.isTransportBlocked(record.docId) &&
    ((diskCloudEval.ok && liveCloudEval.ok) ||
      !blockPrivateOnTransport ||
      !hasTransport);

  const baseMainDoc: EditorDocumentValue = {
    children: cloneJson(record.lastProjectedDoc.children),
  };
  const diskMainDoc: EditorDocumentValue = {
    children: cloneJson(rebound.document.children),
  };
  const diskBodySteps = extractV4Between(baseMainDoc, diskMainDoc);
  const baseFm = getStoredFrontmatter(record.lastProjectedDoc);
  const diskFm = getStoredFrontmatter(rebound.document);
  const diskFmChanged = !jsonEqual(baseFm, diskFm);

  // Case 2: Only disk changed (CRDT unchanged since last checkpoint) -> pull fast-forward!
  if (!crdtChanged || crdtDoc === null) {
    return reconcileDiskOnlyFastForward(deps, {
      bytesRead,
      casAttempt,
      crdtDoc,
      diskBodySteps,
      diskFm,
      diskFmChanged,
      diskSha256,
      diskText,
      frontmatterSpan: parsedDisk.frontmatterSpan,
      oplog,
      rebound,
      reconcileFileUnlocked,
      record,
      relPath,
      skipSentinelScan,
      stat,
      syncTransport,
    });
  }

  // Case 3: Concurrent disk + CRDT edits -> 3-way projection merge via #3 branch-merge!
  const crdtMainDoc: EditorDocumentValue = {
    children: cloneJson(crdtDoc.children),
  };
  const crdtFm = getStoredFrontmatter(crdtDoc);
  const crdtFmChanged = !jsonEqual(baseFm, crdtFm);

  // 3-way frontmatter reconciliation.
  let mergedFm: unknown = crdtFm;
  let frontmatterConflict = false;

  if (diskFmChanged && !crdtFmChanged) {
    mergedFm = diskFm;
  } else if (diskFmChanged && crdtFmChanged) {
    if (jsonEqual(diskFm, crdtFm)) {
      mergedFm = crdtFm;
    } else {
      frontmatterConflict = true;
    }
  }

  const schemaCtx = bridgePort.getSchemaContext(record.docId);
  const crdtBodyChange = documentChangeBetween(baseMainDoc, crdtMainDoc, {
    isSetValued: schemaCtx.isSetValued,
  });
  const diskBodyChange = documentChangeBetween(baseMainDoc, diskMainDoc, {
    isSetValued: schemaCtx.isSetValued,
  });

  // Check ambiguous duplicate-ID conflict if CRDT modified an ambiguous base ID.
  let hasAmbiguousConflict = false;

  if (rebound.ambiguousBaseIds.length > 0 && !crdtBodyChange.empty) {
    const crdtHashes = extractBlockEncodedHashes(crdtDoc);
    const baseHashes = extractBlockEncodedHashes(record.lastProjectedDoc);

    for (const ambId of rebound.ambiguousBaseIds) {
      if (crdtHashes.get(ambId) !== baseHashes.get(ambId)) {
        hasAmbiguousConflict = true;
        break;
      }
    }
  }

  const lossyTouched = findTouchedLossyBlockIds(
    record.lastProjectedDoc,
    crdtDoc,
    record.blockIdSpanMap
  );

  let mergedMainChildren = crdtMainDoc.children;
  let bodyConflicts: readonly EditorBranchConflict[] = [];

  if (!diskBodyChange.empty && crdtBodyChange.empty) {
    mergedMainChildren = diskMainDoc.children;
  } else if (!diskBodyChange.empty && !crdtBodyChange.empty) {
    const mergeStrategy =
      conflictPolicy === 'crdt-wins'
        ? 'parent'
        : conflictPolicy === 'disk-wins'
          ? 'branch'
          : 'abort';

    const mergeResult = computeThreeWayBranchMerge({
      base: baseMainDoc,
      branchChanges: [diskBodyChange],
      branchHead: diskMainDoc,
      gridSpec: schemaCtx.gridSpec,
      isSetValued: schemaCtx.isSetValued,
      parentChanges: [crdtBodyChange],
      parentHead: crdtMainDoc,
      schema: schemaCtx.compiledSchema,
      strategy: mergeStrategy,
      validateDocument: schemaCtx.validateDocument,
    });

    if (mergeResult.kind === 'merged') {
      mergedMainChildren = mergeResult.document.children;
    } else if (mergeResult.kind === 'conflict') {
      bodyConflicts = mergeResult.conflicts;
    }
  }

  const hasAnyConflict =
    bodyConflicts.length > 0 ||
    frontmatterConflict ||
    hasAmbiguousConflict ||
    lossyTouched.length > 0;

  if (hasAnyConflict) {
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
          return reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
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
      let fallbackSpans = parsedDisk.blockSpans;
      let finalFmSpan = parsedDisk.frontmatterSpan;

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
      let fallbackSpans = parsedDisk.blockSpans;
      let finalFmSpan = parsedDisk.frontmatterSpan;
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
  }

  // Clean 3-way merge! Preserve all non-Markdown roots, records, and meta from crdtDoc.
  const mergedLiveDoc = overlayMainProjection(
    crdtDoc,
    mergedMainChildren,
    mergedFm
  );

  const serialized = codec.serializePreservingSpans({
    baseDoc: rebound.document,
    baseSpans: rebound.blockIdSpanMap,
    baseText: diskText,
    nextDoc: mergedLiveDoc,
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
  const targetDocHash = hashDocProjection(mergedLiveDoc);
  const mergedDualEval = evaluateCloudSafeDual(outBytes, mergedLiveDoc);
  const mergedSyncTransport =
    syncTransport &&
    (mergedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

  if (!mergedDualEval.ok && blockPrivateOnTransport && hasTransport) {
    bridgePort.setTransportBlocked(record.docId, true);
  }

  await storage.save(
    intentKeyForPath(relPath),
    encodeJsonRecord({
      baseDoc: crdtDoc,
      direction: 'merge',
      docId: record.docId,
      expectedDiskSha256: diskSha256,
      relPath,
      targetDiskSha256,
      targetDoc: mergedLiveDoc,
      targetDocHash,
      targetSyncTransport: mergedSyncTransport,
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
      message: `CAS disk write race during 3-way merge on "${relPath}".`,
      relPath,
      status: 'error',
    });
  }

  const [committed, nextStat] = await Promise.all([
    commitUnifiedDoc(
      record.docId,
      crdtDoc,
      mergedLiveDoc,
      oplog,
      mergedSyncTransport,
      relPath
    ),
    fs.stat(relPath),
  ]);
  const checkpoint = projectMarkdownCheckpoint(
    committed.concurrentEditMerged ? mergedLiveDoc : committed.doc,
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
    // When a live CRDT edit landed concurrently during disk I/O, record the pre-edit
    // doc hash so a follow-up reconcile flushes that concurrent edit to disk cleanly.
    lastDocHash: hashDocProjection(
      committed.concurrentEditMerged ? mergedLiveDoc : committed.doc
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

    if (followUp.status === 'flushed-to-disk') {
      return Object.freeze({
        docId: record.docId,
        fellBackToFresh: followUp.fellBackToFresh,
        metrics: Object.freeze({
          bytesRead,
          merged: true,
          parsed: true,
          written: true,
        }),
        preservedIds: rebound.preservedIds,
        preservedSpanCount: followUp.preservedSpanCount,
        relPath,
        rewrittenSpanCount: followUp.rewrittenSpanCount,
        sha256: followUp.sha256,
        status: 'merged',
      });
    }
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
};
