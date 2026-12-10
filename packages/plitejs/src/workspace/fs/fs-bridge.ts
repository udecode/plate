import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import { sha256HexSync } from '../../sync/wire/sha256';
import { WorkspaceError } from '../errors';
import {
  type CloudSafePolicy,
  inspectDocumentMetaCloudSafe,
} from '../frontmatter-cloud-safe';
import type { DocId, DocSummary, Workspace } from '../types';
import { getWorkspaceHost } from '../workspace-host';
import {
  acquireFolderAuthorityLock,
  type FolderAuthorityLock,
  isLockBoundToFileSystem,
} from './authority-lock';
import {
  type CloudSafeFilePayload,
  type CloudSafeResult,
  verifyCloudSafeFile,
} from './cloud-safe-file';
import { normalizeVaultPath, type VaultPath } from './fs-adapter';
import {
  defaultDocIdToPath,
  defaultPathToDocId,
  encodeJsonRecord,
  type FileBridgeRecord,
  type FileReconcileResult,
  hashDocProjection,
  isIgnoredVaultFile,
  type OpenWorkspaceFilesystemBridgeResult,
  type PendingBridgeIntent,
  UTF8_ENCODER,
  type VaultReconcileReport,
  type WorkspaceBridgeConflictPolicy,
  type WorkspaceBridgeConflictResolution,
  type WorkspaceBridgeDeletePolicy,
  type WorkspaceBridgeTarget,
  type WorkspaceFilesystemBridge,
  type WorkspaceFilesystemBridgeOptions,
} from './fs-bridge-helpers';
import { createFsBridgeIo } from './fs-bridge-io';
import { createFsBridgeReconciler } from './fs-bridge-reconcile';
import { resolveBridgeConflict } from './fs-bridge-resolve-conflict';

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
  workspace: Workspace<TEditor>,
  options: WorkspaceFilesystemBridgeOptions
): Promise<OpenWorkspaceFilesystemBridgeResult> => {
  const bridgePort = getWorkspaceHost(workspace)?.bridge;

  if (!bridgePort) {
    throw new WorkspaceError(
      'invalid-argument',
      'openWorkspaceFilesystemBridge requires a Workspace created by createWorkspace or openWorkspace.'
    );
  }
  const { codec, fs, storage } = options;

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

  const io = createFsBridgeIo({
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
  });

  const reconcileFileUnlocked = createFsBridgeReconciler({
    atomicWriteDisk: io.atomicWriteDisk,
    blockPrivateOnTransport,
    bridgePort,
    codec,
    commitUnifiedDoc: io.commitUnifiedDoc,
    conflictKeyForPath: io.conflictKeyForPath,
    conflictPolicy,
    conflictWinner,
    deletePolicy,
    deleteRecord: io.deleteRecord,
    ensureAuthority: io.ensureAuthority,
    evaluateCloudSafeDual: io.evaluateCloudSafeDual,
    fs,
    includeExtensions,
    intentKeyForPath: io.intentKeyForPath,
    isDestroyed: () => destroyed,
    loadRecordByPath: io.loadRecordByPath,
    options,
    pathToDocId,
    pendingWriteHashes: io.pendingWriteHashes,
    projectMarkdownCheckpoint: io.projectMarkdownCheckpoint,
    readUnifiedDocAndFrontiers: io.readUnifiedDocAndFrontiers,
    saveDiskCheckpoint: io.saveDiskCheckpoint,
    saveRecord: io.saveRecord,
    settlePendingIntentIfAny: io.settlePendingIntentIfAny,
    storage,
    verifyDigestOnEcho,
    writeConflictSibling: io.writeConflictSibling,
    writeDiskWithWalIntent: io.writeDiskWithWalIntent,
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
    const existingPath = await io.loadPathForDocId(docId);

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
      const authCheck = await io.ensureAuthority(false);

      if (!authCheck.ok) {
        return Object.freeze({
          conflict: authCheck.conflict,
          relPath: targetPath,
          status: 'authority-lost',
        });
      }

      await io.settlePendingIntentIfAny(targetPath);

      const existingRecord = await io.loadRecordByPath(targetPath);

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

      const { doc, frontiers } = await io.readUnifiedDocAndFrontiers(docId);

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
      const exportDualEval = io.evaluateCloudSafeDual(outBytes, doc);

      // Persist crash-recovery WAL intent BEFORE writing first export so an interrupted
      // export recovers its `targetPath -> docId` binding instead of duplicating on restart.
      await storage.save(
        io.intentKeyForPath(targetPath),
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

      const wrote = await io.atomicWriteDisk(targetPath, outBytes, null);

      if (!wrote.ok) {
        await storage.remove(io.intentKeyForPath(targetPath));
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
      const checkpoint = io.projectMarkdownCheckpoint(
        doc,
        serialized.text,
        undefined,
        serialized.blockSpans
      );

      await io.saveRecord({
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
      await storage.remove(io.intentKeyForPath(targetPath));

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
    const authCheck = await io.ensureAuthority(false);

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

    const records = await io.listAllRecords();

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

  const resolveConflict = (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ): Promise<FileReconcileResult> =>
    resolveBridgeConflict(
      {
        blockPrivateOnTransport,
        bridgePort,
        codec,
        commitUnifiedDoc: io.commitUnifiedDoc,
        conflictKeyForPath: io.conflictKeyForPath,
        ensureAuthority: io.ensureAuthority,
        evaluateCloudSafeDual: io.evaluateCloudSafeDual,
        fs,
        intentKeyForPath: io.intentKeyForPath,
        readUnifiedDocAndFrontiers: io.readUnifiedDocAndFrontiers,
        reconcileFileUnlocked,
        resolveTarget: io.resolveTarget,
        saveDiskCheckpoint: io.saveDiskCheckpoint,
        storage,
        withPathLock,
        writeDiskWithWalIntent: io.writeDiskWithWalIntent,
      },
      target,
      resolution
    );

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

    const resolved = await io.resolveTarget(target);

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
    const resolved = await io.resolveTarget(target);

    if (!resolved.relPath) return null;

    return io.loadRecordByPath(resolved.relPath);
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
