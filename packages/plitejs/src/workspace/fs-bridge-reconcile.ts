import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type {
  BlockIdSpanMap,
  ParsedBlockSpan,
  TextSourceSpan,
  WorkspaceDocumentCodec,
} from '../interfaces/bridge';
import type { EditorDocumentValue } from '../interfaces/editor';
import { frontiersEqualWire, type Frontiers } from '../sync/wire/coordinates';
import { sha256HexSync } from '../sync/wire/sha256';
import type { StorageAdapter, StorageKey } from '../sync/wire/storage-adapter';
import type {
  FolderAuthorityConflict,
  FolderAuthorityLock,
} from './authority-lock';
import {
  inspectDocumentMetaCloudSafe,
  type inspectFrontmatterCloudSafe,
} from './frontmatter-cloud-safe';
import type { FileSystemAdapter, VaultPath } from './fs-adapter';
import {
  encodeJsonRecord,
  type FileBridgeRecord,
  type FileReconcileResult,
  findTouchedLossyBlockIds,
  getStoredFrontmatter,
  hashDocProjection,
  icloudStubPathFor,
  isIgnoredVaultFile,
  MAX_CAS_RETRIES,
  overlayMainProjection,
  type PendingBridgeIntent,
  type StoredPendingConflict,
  UTF8_ENCODER,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeDeletePolicy,
  type WorkspaceFilesystemBridgeOptions,
  type WorkspaceOplogHandle,
} from './fs-bridge-helpers';
import { reconcileDiskChanged } from './fs-bridge-reconcile-disk';
import { reconcileInitialImport } from './fs-bridge-reconcile-import';
import type { DocId } from './types';
import type { WorkspaceInternalBridgePort } from './workspace-host';

export type FsBridgeReconcileDeps<TEditor extends EditorRuntimeCarrier> =
  Readonly<{
    atomicWriteDisk: (
      relPath: VaultPath,
      bytes: Uint8Array,
      expectedDiskSha256: string | null
    ) => Promise<
      | Readonly<{ ok: true; sha256: string }>
      | Readonly<{
          conflict?: FolderAuthorityConflict | null;
          ok: false;
          reason: 'authority-lost' | 'cas-mismatch';
        }>
    >;
    blockPrivateOnTransport: boolean;
    bridgePort: WorkspaceInternalBridgePort;
    codec: WorkspaceDocumentCodec;
    commitUnifiedDoc: (
      docId: DocId,
      prevDoc: EditorDocumentValue | null,
      nextDoc: EditorDocumentValue,
      oplog: WorkspaceOplogHandle | null,
      syncTransport: boolean,
      conflictRelPath?: VaultPath
    ) => Promise<
      Readonly<{
        concurrentEditMerged: boolean;
        doc: EditorDocumentValue;
        frontiers: Frontiers;
      }>
    >;
    conflictKeyForPath: (relPath: VaultPath) => StorageKey;
    conflictPolicy: WorkspaceBridgeConflictPolicy;
    conflictWinner: 'crdt' | 'disk';
    deletePolicy: WorkspaceBridgeDeletePolicy;
    deleteRecord: (relPath: VaultPath, docId: DocId) => Promise<void>;
    ensureAuthority: (
      skipSentinelScan?: boolean
    ) => Promise<Awaited<ReturnType<FolderAuthorityLock['verify']>>>;
    evaluateCloudSafeDual: (
      diskBytes: Uint8Array | null,
      liveDoc: EditorDocumentValue | null
    ) => ReturnType<typeof inspectFrontmatterCloudSafe>;
    fs: FileSystemAdapter;
    includeExtensions: readonly string[];
    intentKeyForPath: (relPath: VaultPath) => StorageKey;
    isDestroyed: () => boolean;
    loadRecordByPath: (relPath: VaultPath) => Promise<FileBridgeRecord | null>;
    options: WorkspaceFilesystemBridgeOptions<TEditor>;
    pathToDocId: (relPath: VaultPath) => DocId;
    pendingWriteHashes: Map<string, Set<string>>;
    projectMarkdownCheckpoint: (
      liveDoc: EditorDocumentValue,
      diskText: string,
      baseSpans?: BlockIdSpanMap,
      fallbackSpans?: readonly ParsedBlockSpan[]
    ) => Readonly<{
      blockIdSpanMap: BlockIdSpanMap;
      frontmatterSpan?: TextSourceSpan;
      parsed: boolean;
      projectedDoc: EditorDocumentValue;
    }>;
    readUnifiedDocAndFrontiers: (docId: DocId) => Promise<
      Readonly<{
        doc: EditorDocumentValue | null;
        frontiers: Frontiers;
        oplog: WorkspaceOplogHandle | null;
        wsDoc: EditorDocumentValue | null;
      }>
    >;
    saveDiskCheckpoint: (
      options: Readonly<{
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
    ) => Promise<
      Readonly<{
        blockIdSpanMap: BlockIdSpanMap;
        frontmatterSpan?: TextSourceSpan;
        parsed: boolean;
        projectedDoc: EditorDocumentValue;
      }>
    >;
    saveRecord: (record: FileBridgeRecord) => Promise<void>;
    settlePendingIntentIfAny: (relPath: VaultPath) => Promise<void>;
    storage: StorageAdapter;
    verifyDigestOnEcho: boolean;
    writeConflictSibling: (
      relPath: VaultPath,
      losingText: string
    ) => Promise<VaultPath>;
    writeDiskWithWalIntent: (
      relPath: VaultPath,
      bytes: Uint8Array,
      expectedSha256: string | null,
      intent: Omit<
        PendingBridgeIntent,
        'relPath' | 'targetDiskSha256' | 'version'
      >
    ) => Promise<
      | Readonly<{ ok: true; sha256: string }>
      | Readonly<{
          conflict?: FolderAuthorityConflict | null;
          ok: false;
          reason: 'authority-lost' | 'cas-mismatch';
        }>
    >;
  }>;

export const createFsBridgeReconciler = <TEditor extends EditorRuntimeCarrier>(
  deps: FsBridgeReconcileDeps<TEditor>
) => {
  const {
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
    isDestroyed,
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
  } = deps;

  const reconcileFileUnlocked = async (
    relPath: VaultPath,
    casAttempt = 0,
    skipSentinelScan = false
  ): Promise<FileReconcileResult> => {
    if (isDestroyed()) {
      return Object.freeze({
        message: 'WorkspaceFilesystemBridge has been destroyed.',
        relPath,
        status: 'error',
      });
    }

    const authCheck = await ensureAuthority(skipSentinelScan);

    if (!authCheck.ok) {
      return Object.freeze({
        conflict: authCheck.conflict,
        relPath,
        status: 'authority-lost',
      });
    }

    await settlePendingIntentIfAny(relPath);

    const [record, stat] = await Promise.all([
      loadRecordByPath(relPath),
      fs.stat(relPath),
    ]);

    // Never import ignored vault artifacts (e.g. `*.conflict-*.md`, `.workspace/`, `.tmp`)
    // when invoked directly by a filesystem watcher.
    if (!record && isIgnoredVaultFile(relPath, includeExtensions)) {
      return Object.freeze({
        docId: pathToDocId(relPath),
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: '',
        status: 'unchanged',
      });
    }

    // Fast-path echo check when stat matches and verifyDigestOnEcho === false.
    if (
      record &&
      stat &&
      stat.kind === 'file' &&
      !verifyDigestOnEcho &&
      record.lastDiskSize === stat.size &&
      record.lastDiskMtimeMs === stat.mtimeMs
    ) {
      const { doc: crdtDoc, frontiers: crdtFrontiers } =
        await readUnifiedDocAndFrontiers(record.docId);
      const crdtChanged =
        crdtDoc !== null &&
        (hashDocProjection(crdtDoc) !== record.lastDocHash ||
          !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

      if (!crdtChanged) {
        return Object.freeze({
          docId: record.docId,
          echoDropped: true,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          sha256: record.lastDiskSha256,
          status: 'unchanged',
        });
      }
    }

    const diskBytes = await fs.readFile(relPath);
    const bytesRead = diskBytes ? diskBytes.byteLength : 0;

    // Handle missing disk file.
    if (diskBytes === null) {
      if (!record) {
        return Object.freeze({
          message: `File "${relPath}" does not exist on disk and has no bridge record.`,
          relPath,
          status: 'error',
        });
      }

      // Check for iCloud eviction stub: treat evicted file as still present, never delete CRDT.
      const stubPath = icloudStubPathFor(relPath);

      if (stubPath && (await fs.stat(stubPath)) !== null) {
        return Object.freeze({
          docId: record.docId,
          echoDropped: false,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          sha256: record.lastDiskSha256,
          status: 'unchanged',
        });
      }

      const { doc: crdtDoc, frontiers: crdtFrontiers } =
        await readUnifiedDocAndFrontiers(record.docId);
      const crdtChanged =
        crdtDoc !== null &&
        (hashDocProjection(crdtDoc) !== record.lastDocHash ||
          !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

      if (deletePolicy === 'delete' && !crdtChanged) {
        const canSyncDelete =
          !bridgePort.isTransportBlocked(record.docId) &&
          (!blockPrivateOnTransport ||
            !bridgePort.hasTransport() ||
            crdtDoc === null ||
            inspectDocumentMetaCloudSafe(crdtDoc, options.cloudSafePolicy).ok);

        bridgePort.deleteDocument(record.docId, canSyncDelete);
        await deleteRecord(relPath, record.docId);

        return Object.freeze({
          docId: record.docId,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'deleted',
        });
      }

      // Default `'keep-crdt'` or delete-vs-edit conflict: preserve CRDT and recreate on disk.
      if (crdtDoc !== null) {
        const serialized = codec.serializeFresh(crdtDoc);

        if (!serialized.ok) {
          return Object.freeze({
            message: serialized.message,
            relPath,
            status: 'error',
          });
        }
        const outBytes = UTF8_ENCODER.encode(serialized.text);
        const written = await writeDiskWithWalIntent(relPath, outBytes, null, {
          direction: 'flush',
          docId: record.docId,
          expectedDiskSha256: null,
          targetDoc: crdtDoc,
          targetDocHash: hashDocProjection(crdtDoc),
        });

        if (!written.ok) {
          if (written.reason === 'authority-lost') {
            return Object.freeze({
              conflict: written.conflict ?? null,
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
            message: `CAS conflict recreating "${relPath}".`,
            relPath,
            status: 'error',
          });
        }
        await saveDiskCheckpoint({
          blockSpans: serialized.blockSpans,
          doc: crdtDoc,
          docId: record.docId,
          frontiers: crdtFrontiers,
          frontmatterSpan: serialized.frontmatterSpan,
          prevSpans: record.blockIdSpanMap,
          relPath,
          sha256: written.sha256,
          text: serialized.text,
        });
        await storage.remove(intentKeyForPath(relPath));

        return Object.freeze({
          docId: record.docId,
          fellBackToFresh: true,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: true,
          }),
          preservedSpanCount: 0,
          relPath,
          rewrittenSpanCount: serialized.rewrittenSpanCount,
          sha256: written.sha256,
          status: 'flushed-to-disk',
        });
      }

      await deleteRecord(relPath, record.docId);

      return Object.freeze({
        docId: record.docId,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        status: 'deleted',
      });
    }

    const diskSha256 = sha256HexSync(diskBytes);

    // Self-write echo suppression while an in-flight write hash is registered.
    if (pendingWriteHashes.get(relPath)?.has(diskSha256) && record) {
      return Object.freeze({
        docId: record.docId,
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: diskSha256,
        status: 'unchanged',
      });
    }

    if (!record) {
      return reconcileInitialImport(deps, {
        bytesRead,
        casAttempt,
        diskBytes,
        diskSha256,
        reconcileFileUnlocked,
        relPath,
        skipSentinelScan,
        stat,
      });
    }

    // --- Existing tracked file: determine which side(s) changed ---
    const {
      doc: crdtDoc,
      frontiers: crdtFrontiers,
      oplog,
    } = await readUnifiedDocAndFrontiers(record.docId);

    const diskChanged = diskSha256 !== record.lastDiskSha256;
    const crdtChanged =
      crdtDoc !== null &&
      (hashDocProjection(crdtDoc) !== record.lastDocHash ||
        !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

    // Case 0: Echo / unchanged (zero parse, zero merge, zero write!).
    if (!diskChanged && !crdtChanged) {
      return Object.freeze({
        docId: record.docId,
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: diskSha256,
        status: 'unchanged',
      });
    }

    // Case 1: Only CRDT changed -> span-preserving flush to disk!
    if (!diskChanged && crdtChanged && crdtDoc !== null) {
      const lossyTouched = findTouchedLossyBlockIds(
        record.lastProjectedDoc,
        crdtDoc,
        record.blockIdSpanMap
      );

      if (lossyTouched.length > 0 && conflictPolicy !== 'crdt-wins') {
        if (conflictPolicy === 'conflict-file') {
          const winnerIsCrdt = conflictWinner === 'crdt';

          if (winnerIsCrdt) {
            // Preserve the untouched lossy disk bytes in a conflict sibling, flush CRDT winner, and advance checkpoint.
            const conflictPath = await writeConflictSibling(
              relPath,
              record.lastBaseText
            );
            const serializedLossy = codec.serializePreservingSpans({
              baseDoc: record.lastProjectedDoc,
              baseSpans: record.blockIdSpanMap,
              baseText: record.lastBaseText,
              nextDoc: crdtDoc,
            });

            if (!serializedLossy.ok) {
              return Object.freeze({
                message: serializedLossy.message,
                relPath,
                status: 'error',
              });
            }
            const outBytesLossy = UTF8_ENCODER.encode(serializedLossy.text);
            const wroteLossy = await writeDiskWithWalIntent(
              relPath,
              outBytesLossy,
              record.lastDiskSha256,
              {
                direction: 'flush',
                docId: record.docId,
                expectedDiskSha256: record.lastDiskSha256,
                targetDoc: crdtDoc,
                targetDocHash: hashDocProjection(crdtDoc),
              }
            );

            if (!wroteLossy.ok) {
              if (wroteLossy.reason === 'authority-lost') {
                return Object.freeze({
                  conflict: wroteLossy.conflict ?? null,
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
                message: `CAS conflict settling lossy conflict-file on "${relPath}".`,
                relPath,
                status: 'error',
              });
            }
            const checkpointLossy = await saveDiskCheckpoint({
              blockSpans: serializedLossy.blockSpans,
              doc: crdtDoc,
              docId: record.docId,
              frontiers: crdtFrontiers,
              frontmatterSpan: serializedLossy.frontmatterSpan,
              prevSpans: record.blockIdSpanMap,
              relPath,
              sha256: wroteLossy.sha256,
              text: serializedLossy.text,
            });
            await storage.remove(intentKeyForPath(relPath));

            return Object.freeze({
              conflictPath,
              conflicts: Object.freeze([]),
              docId: record.docId,
              frontmatterConflict: false,
              lossyBlockIds: lossyTouched,
              metrics: Object.freeze({
                bytesRead,
                merged: false,
                parsed: checkpointLossy.parsed,
                written: true,
              }),
              relPath,
              status: 'conflict',
            });
          }

          // Disk winner: save losing CRDT edit to conflict sibling and restore disk snapshot into CRDT.
          const freshCrdt = codec.serializeFresh(crdtDoc);
          const conflictPath = await writeConflictSibling(
            relPath,
            freshCrdt.ok ? freshCrdt.text : record.lastBaseText
          );
          const restoredDoc = overlayMainProjection(
            crdtDoc,
            record.lastProjectedDoc.children,
            getStoredFrontmatter(record.lastProjectedDoc)
          );
          const dualEval = evaluateCloudSafeDual(diskBytes, restoredDoc);
          const committedLossy = await commitUnifiedDoc(
            record.docId,
            crdtDoc,
            restoredDoc,
            oplog,
            dualEval.ok ||
              !blockPrivateOnTransport ||
              !bridgePort.hasTransport()
          );

          await saveRecord({
            ...record,
            lastDocHash: hashDocProjection(committedLossy.doc),
            lastFrontiers: committedLossy.frontiers,
          });

          return Object.freeze({
            conflictPath,
            conflicts: Object.freeze([]),
            docId: record.docId,
            frontmatterConflict: false,
            lossyBlockIds: lossyTouched,
            metrics: Object.freeze({
              bytesRead,
              merged: false,
              parsed: false,
              written: true,
            }),
            relPath,
            status: 'conflict',
          });
        }

        // `'keep-conflicts'` or `'disk-wins'`: persist conflict record so `resolveConflict` can settle it.
        await storage.save(
          conflictKeyForPath(relPath),
          encodeJsonRecord({
            baseDoc: record.lastProjectedDoc,
            conflicts: [],
            crdtDoc,
            diskDoc: record.lastProjectedDoc,
            diskSha256,
            diskText: record.lastBaseText,
            docId: record.docId,
            frontmatterConflict: false,
            relPath,
            version: 1,
          } satisfies StoredPendingConflict)
        );

        return Object.freeze({
          conflicts: Object.freeze([]),
          docId: record.docId,
          frontmatterConflict: false,
          lossyBlockIds: lossyTouched,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'conflict',
        });
      }

      const serialized = codec.serializePreservingSpans({
        baseDoc: record.lastProjectedDoc,
        baseSpans: record.blockIdSpanMap,
        baseText: record.lastBaseText,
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
      const targetDiskSha256 = sha256HexSync(outBytes);
      const targetDocHash = hashDocProjection(crdtDoc);
      const flushDualEval = evaluateCloudSafeDual(outBytes, crdtDoc);

      if (
        !flushDualEval.ok &&
        blockPrivateOnTransport &&
        bridgePort.hasTransport()
      ) {
        bridgePort.setTransportBlocked(record.docId, true);
      }

      // Persist crash-recovery WAL intent BEFORE writing disk.
      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          direction: 'flush',
          docId: record.docId,
          expectedDiskSha256: record.lastDiskSha256,
          relPath,
          targetDiskSha256,
          targetDoc: crdtDoc,
          targetDocHash,
          targetSyncTransport:
            flushDualEval.ok ||
            !blockPrivateOnTransport ||
            !bridgePort.hasTransport(),
          version: 1,
        } satisfies PendingBridgeIntent)
      );

      const wrote = await atomicWriteDisk(
        relPath,
        outBytes,
        record.lastDiskSha256
      );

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
          message: `CAS disk write race on "${relPath}" after ${MAX_CAS_RETRIES} retries.`,
          relPath,
          status: 'error',
        });
      }

      const nextStat = await fs.stat(relPath);
      const checkpoint = projectMarkdownCheckpoint(
        crdtDoc,
        serialized.text,
        record.blockIdSpanMap,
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
        lastDocHash: targetDocHash,
        lastFrontiers: crdtFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });
      await storage.remove(intentKeyForPath(relPath));

      return Object.freeze({
        docId: record.docId,
        fellBackToFresh: serialized.fellBackToFresh,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedSpanCount: serialized.preservedSpanCount,
        relPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'flushed-to-disk',
      });
    }

    return reconcileDiskChanged(deps, {
      bytesRead,
      casAttempt,
      crdtChanged,
      crdtDoc,
      crdtFrontiers,
      diskBytes,
      diskSha256,
      oplog,
      reconcileFileUnlocked,
      record,
      relPath,
      skipSentinelScan,
      stat,
    });
  };

  return reconcileFileUnlocked;
};
