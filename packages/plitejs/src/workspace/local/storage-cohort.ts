import { cloneJson } from '../../core/change/json';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { sha256HexSync } from '../../sync/wire/sha256';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import { WorkspaceError } from '../errors';
import type { DocId, DocSummary } from '../types';
import type {
  LoadedPersistedCohortDoc,
  LoadedWorkspaceCohort,
  PersistedCohortDocRef,
  StoredCohortBatch,
  WorkspacePersistenceRuntime,
} from '../workspace-host';
import {
  COHORT_RECORD_VERSION,
  compareEntryVersion,
  decodeJsonStrict,
  DEFAULT_WORKSPACE_NAMESPACE,
  generateWriterId,
  padCohortSeq,
  type PersistedCohortEntry,
  scanCohortRecords,
  type SerializedCohortRecord,
  UTF8_ENCODER,
  validatePersistedEnvelopePayload,
} from './storage-cohort-codec';

const MAX_LOAD_DOC_RETRIES = 6;

/**
 * Loads and deterministically merges all committed cohort delta records using
 * per-doc `(docSeq, writerId)` ordering so concurrent tabs never clobber newer
 * edits or resurrect deleted docs. Fails closed on any corrupt manifest.
 */
export const loadCommittedWorkspaceCohort = async (
  storage: StorageAdapter,
  namespace = DEFAULT_WORKSPACE_NAMESPACE
): Promise<LoadedWorkspaceCohort> => {
  const scanned = await scanCohortRecords(storage, namespace);
  const docs = new Map<DocId, PersistedCohortDocRef>();

  for (const [id, entry] of scanned.winningByDoc) {
    if (entry.deleted) continue;
    docs.set(id, {
      ...(entry.baseSummaryMeta !== undefined
        ? { baseSummaryMeta: entry.baseSummaryMeta }
        : {}),
      chunkId: entry.chunkId,
      docHash: entry.docHash,
      summary: entry.summary,
    });
  }

  return Object.freeze({
    docs,
    nextIdSeq: scanned.maxIdSeq,
    seq: scanned.maxSeq,
  });
};

type QueuedFailedBatch = Readonly<{
  batch: StoredCohortBatch;
  onSettled?: (docIds: readonly DocId[]) => void;
  touchedIds: readonly DocId[];
  touchedSet: ReadonlySet<DocId>;
}>;

/**
 * Serialized atomic cohort persistence for `openWorkspace`.
 * Writes canonical `PersistedDocument` chunks under write-unique `chunkId` keys
 * before committing ONE v4 cohort manifest under `[namespace, 'cohorts', padCohortSeq(seq), writerId]`.
 * Write-unique `chunkId` keys prevent concurrent compaction from deleting another
 * writer's newly committed identical-content chunk (ABA-safe without locks).
 */
export const createWorkspacePersistenceRuntime = (
  storage: StorageAdapter,
  namespace: string,
  initial: LoadedWorkspaceCohort
): WorkspacePersistenceRuntime => {
  const writerId = generateWriterId();
  let { seq } = initial;
  let maxIdSeq = initial.nextIdSeq;
  const committedDocs = new Map<DocId, PersistedCohortDocRef>(initial.docs);
  const ownedEntries = new Map<DocId, PersistedCohortEntry>();
  const pendingCounts = new Map<DocId, number>();
  const failedBatches: QueuedFailedBatch[] = [];
  let queue: Promise<void> = Promise.resolve();
  let lastError: Error | null = null;

  const bumpPending = (ids: readonly DocId[], delta: number): void => {
    for (const id of ids) {
      const next = (pendingCounts.get(id) ?? 0) + delta;

      if (next <= 0) pendingCounts.delete(id);
      else pendingCounts.set(id, next);
    }
  };

  const settleSucceeded = (
    touchedIds: readonly DocId[],
    onSettled?: (docIds: readonly DocId[]) => void
  ): void => {
    bumpPending(touchedIds, -1);
    try {
      onSettled?.(touchedIds);
    } catch {
      // Never poison the persistence queue if a handle listener throws.
    }
  };

  const commitBatchToStorage = async (
    batch: StoredCohortBatch
  ): Promise<boolean> => {
    try {
      const diskBefore = await scanCohortRecords(storage, namespace);
      const nextSeq = Math.max(seq, diskBefore.maxSeq) + 1;
      const nextIdSeq = Math.max(
        maxIdSeq,
        diskBefore.maxIdSeq,
        batch.nextIdSeq
      );

      // Stage all new doc refs in temporary structures FIRST; never mutate
      // committed state before all chunks AND the cohort manifest succeed.
      const stagedRefs = new Map<
        DocId,
        Readonly<{
          entryWriterId: string;
          ref: PersistedCohortDocRef;
        }>
      >();
      const candidateOldChunks: Array<
        Readonly<{ chunkId: string; docId: DocId }>
      > = [];

      for (const item of batch.upserts) {
        const diskWinner = diskBefore.winningByDoc.get(item.docId);

        if (
          item.expectedDocHash !== undefined &&
          (!diskWinner ||
            diskWinner.deleted ||
            diskWinner.docHash !== item.expectedDocHash)
        ) {
          continue;
        }

        // Never resurrect a deleted document via a summary-only upsert.
        if (item.document === undefined && diskWinner?.deleted === true) {
          continue;
        }

        let prevHash = '';
        let prevChunkId = '';

        if (diskWinner) {
          if (!diskWinner.deleted) {
            prevHash = diskWinner.docHash;
            prevChunkId = diskWinner.chunkId;
          }
        } else {
          const cached = committedDocs.get(item.docId);

          if (cached) {
            prevHash = cached.docHash;
            prevChunkId = cached.chunkId;
          }
        }

        let docHash = prevHash;
        let chunkId = prevChunkId;

        if (item.document !== undefined) {
          const bytes = UTF8_ENCODER.encode(JSON.stringify(item.document));

          docHash = sha256HexSync(bytes);
          chunkId = `${padCohortSeq(nextSeq)}-${writerId}-${docHash.slice(0, 16)}`;
          await storage.save([namespace, 'docs', item.docId, chunkId], bytes);
          if (prevChunkId) {
            candidateOldChunks.push({
              chunkId: prevChunkId,
              docId: item.docId,
            });
          }
        }
        // Lower lexicographic writerId prefixes (`0-sum-` < `1-mig-` < `w-`) ensure
        // live body writes beat both migrations and summary-only metadata upserts,
        // and migrations (which write fresh chunks) beat summary-only upserts on same-seq ties.
        const entryWriterId =
          item.document === undefined
            ? `0-sum-${writerId}`
            : item.expectedDocHash !== undefined
              ? `1-mig-${writerId}`
              : writerId;
        const effectiveBaseMeta =
          item.baseSummaryMeta !== undefined
            ? item.baseSummaryMeta
            : item.document === undefined && diskWinner && !diskWinner.deleted
              ? diskWinner.baseSummaryMeta
              : undefined;

        stagedRefs.set(item.docId, {
          entryWriterId,
          ref: {
            ...(effectiveBaseMeta !== undefined
              ? { baseSummaryMeta: effectiveBaseMeta }
              : {}),
            chunkId,
            docHash,
            summary: item.summary,
          },
        });
      }

      if (stagedRefs.size === 0 && batch.deletes.length === 0) {
        return true;
      }

      // Preserve untouched owned entries at their ORIGINAL (docSeq, writerId),
      // dropping any already superseded on disk by another tab, and stamp only
      // this batch's modified/deleted docs with `nextSeq`.
      const nextOwnedEntries = new Map<DocId, PersistedCohortEntry>();

      for (const [docId, entry] of ownedEntries) {
        const diskWinner = diskBefore.winningByDoc.get(docId);

        if (diskWinner && compareEntryVersion(diskWinner, entry) > 0) {
          continue;
        }
        nextOwnedEntries.set(docId, entry);
      }

      for (const [docId, staged] of stagedRefs) {
        nextOwnedEntries.set(docId, {
          ...(staged.ref.baseSummaryMeta !== undefined
            ? { baseSummaryMeta: staged.ref.baseSummaryMeta }
            : {}),
          chunkId: staged.ref.chunkId,
          docHash: staged.ref.docHash,
          docSeq: nextSeq,
          summary: staged.ref.summary,
          writerId: staged.entryWriterId,
        });
      }
      for (const deletedId of batch.deletes) {
        const diskWinner = diskBefore.winningByDoc.get(deletedId);
        const prevChunkId =
          diskWinner && !diskWinner.deleted
            ? diskWinner.chunkId
            : diskWinner === undefined
              ? committedDocs.get(deletedId)?.chunkId
              : undefined;

        if (prevChunkId) {
          candidateOldChunks.push({ chunkId: prevChunkId, docId: deletedId });
        }
        nextOwnedEntries.set(deletedId, {
          deleted: true,
          docSeq: nextSeq,
          writerId,
        });
      }

      const entriesObj: Record<string, PersistedCohortEntry> = {};

      for (const [id, entry] of [...nextOwnedEntries.entries()].sort(
        ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
      )) {
        entriesObj[id] = entry;
      }

      const record: SerializedCohortRecord = {
        entries: entriesObj,
        nextIdSeq,
        seq: nextSeq,
        version: COHORT_RECORD_VERSION,
        writerId,
      };
      const cohortKey: StorageKey = [
        namespace,
        'cohorts',
        padCohortSeq(nextSeq),
        writerId,
      ];

      await storage.save(
        cohortKey,
        UTF8_ENCODER.encode(JSON.stringify(record))
      );

      // Commit in-memory state ONLY after both doc chunks and cohort record are durable.
      seq = nextSeq;
      maxIdSeq = nextIdSeq;
      for (const [docId, staged] of stagedRefs) {
        committedDocs.set(docId, staged.ref);
      }
      for (const deletedId of batch.deletes) {
        committedDocs.delete(deletedId);
      }
      ownedEntries.clear();
      for (const [docId, entry] of nextOwnedEntries) {
        ownedEntries.set(docId, entry);
      }

      // Best-effort compaction: remove cohort records whose every entry is strictly
      // superseded on disk (or owned by this writer and replaced by `cohortKey`), then
      // delete candidate old doc chunks ONLY when zero surviving cohort records reference them.
      try {
        const diskAfter = await scanCohortRecords(storage, namespace);
        const newKeyStr = cohortKey.join('\u0000');
        const survivingRecords: SerializedCohortRecord[] = [];

        for (const item of diskAfter.recordsByKey) {
          const itemKeyStr = item.key.join('\u0000');

          if (itemKeyStr === newKeyStr) {
            survivingRecords.push(item.record);
            continue;
          }

          const isOwnOlderRecord =
            item.record.writerId === writerId && item.record.seq < nextSeq;
          const allEntriesSuperseded = Object.entries(
            item.record.entries
          ).every(([rawId, entry]) => {
            const winner = diskAfter.winningByDoc.get(rawId as DocId);

            return (
              winner !== undefined && compareEntryVersion(winner, entry) > 0
            );
          });

          if (isOwnOlderRecord || allEntriesSuperseded) {
            try {
              await storage.remove(item.key);
            } catch {
              survivingRecords.push(item.record);
            }
          } else {
            survivingRecords.push(item.record);
          }
        }

        if (candidateOldChunks.length > 0) {
          const liveRefs = new Set<string>();

          for (const rec of survivingRecords) {
            for (const [rawId, entry] of Object.entries(rec.entries)) {
              if (!entry.deleted && entry.chunkId) {
                liveRefs.add(`${rawId}\u0000${entry.chunkId}`);
              }
            }
          }

          for (const oldChunk of candidateOldChunks) {
            if (liveRefs.has(`${oldChunk.docId}\u0000${oldChunk.chunkId}`)) {
              continue;
            }
            try {
              await storage.remove([
                namespace,
                'docs',
                oldChunk.docId,
                oldChunk.chunkId,
              ]);
            } catch {
              // Keep durability intact if best-effort cleanup fails.
            }
          }
        }
      } catch {
        // Best-effort compaction errors never roll back a committed cohort.
      }

      return true;
    } catch (error) {
      // Capture the first unconsumed error for `flush()` without rejecting the
      // background queue promise (which would fire an unhandled rejection before
      // the caller awaits `flush()`).
      lastError ??=
        error instanceof Error
          ? error
          : new Error('Workspace cohort save failed.');

      return false;
    }
  };

  const retryOverlappingFailed = async (
    targetSet: ReadonlySet<DocId>
  ): Promise<boolean> => {
    if (failedBatches.length === 0) return true;

    const overlappingIndices = new Set<number>();
    const closure = new Set<DocId>(targetSet);
    let grew = true;

    while (grew) {
      grew = false;
      for (let i = 0; i < failedBatches.length; i += 1) {
        if (overlappingIndices.has(i)) continue;
        const candidate = failedBatches[i];

        if (!candidate) continue;
        for (const id of candidate.touchedSet) {
          if (closure.has(id)) {
            overlappingIndices.add(i);
            for (const depId of candidate.touchedSet) {
              if (!closure.has(depId)) {
                closure.add(depId);
                grew = true;
              }
            }
            break;
          }
        }
      }
    }

    if (overlappingIndices.size === 0) return true;

    const ordered = [...overlappingIndices].sort((a, b) => a - b);
    const succeededIndices = new Set<number>();

    for (const idx of ordered) {
      const item = failedBatches[idx];

      if (!item) continue;
      const ok = await commitBatchToStorage(item.batch);

      if (!ok) {
        if (succeededIndices.size > 0) {
          const remaining = failedBatches.filter(
            (_, i) => !succeededIndices.has(i)
          );

          failedBatches.splice(0, failedBatches.length, ...remaining);
        }

        return false;
      }
      succeededIndices.add(idx);
      settleSucceeded(item.touchedIds, item.onSettled);
    }

    const remaining = failedBatches.filter((_, i) => !succeededIndices.has(i));

    failedBatches.splice(0, failedBatches.length, ...remaining);
    if (failedBatches.length === 0) {
      lastError = null;
    }

    return true;
  };

  const loadDocWithRefUnlocked = async (
    docId: DocId
  ): Promise<LoadedPersistedCohortDoc | null> => {
    for (let attempt = 0; attempt < MAX_LOAD_DOC_RETRIES; attempt += 1) {
      const latest = await loadCommittedWorkspaceCohort(storage, namespace);
      const ref = latest.docs.get(docId);

      if (!ref) {
        committedDocs.delete(docId);

        return null;
      }
      if (!ref.docHash) {
        committedDocs.set(docId, ref);

        return null;
      }

      const bytes = await storage.load([namespace, 'docs', docId, ref.chunkId]);

      if (!bytes) {
        const recheck = await loadCommittedWorkspaceCohort(storage, namespace);
        const nextRef = recheck.docs.get(docId);

        if (!nextRef) {
          committedDocs.delete(docId);

          return null;
        }
        if (!nextRef.docHash) {
          committedDocs.set(docId, nextRef);

          return null;
        }
        if (
          nextRef.chunkId !== ref.chunkId ||
          nextRef.docHash !== ref.docHash
        ) {
          continue;
        }

        throw new WorkspaceError(
          'corrupt-storage',
          `Persisted document chunk missing for "${docId}".`,
          { docId }
        );
      }

      const actualHash = sha256HexSync(bytes);

      if (actualHash !== ref.docHash) {
        throw new WorkspaceError(
          'corrupt-storage',
          `Persisted document checksum mismatch for "${docId}" (expected ${ref.docHash}, got ${actualHash}).`,
          { docId }
        );
      }

      const parsed = decodeJsonStrict(
        bytes,
        `Corrupt persisted document chunk for "${docId}"`,
        docId
      );
      const envelope = validatePersistedEnvelopePayload(parsed, docId);

      committedDocs.set(docId, ref);

      return Object.freeze({ envelope, ref });
    }

    throw new WorkspaceError(
      'corrupt-storage',
      `Persisted document chunk for "${docId}" did not stabilize across concurrent updates.`,
      { docId }
    );
  };

  const loadDocWithRef = async (
    docId: DocId
  ): Promise<LoadedPersistedCohortDoc | null> => {
    await queue;

    return loadDocWithRefUnlocked(docId);
  };

  return Object.freeze({
    enqueueCohort: (batch, onSettled) => {
      if (batch.upserts.length === 0 && batch.deletes.length === 0) return;

      const captureDeletes = batch.captureDeletes
        ? new Map(batch.captureDeletes)
        : undefined;
      const snapshotBatch: StoredCohortBatch = {
        deletes: [...batch.deletes],
        nextIdSeq: batch.nextIdSeq,
        upserts: batch.upserts.map((item) => ({
          ...(item.baseSummaryMeta !== undefined
            ? { baseSummaryMeta: cloneJson(item.baseSummaryMeta) }
            : {}),
          docId: item.docId,
          ...(item.document !== undefined
            ? { document: cloneJson(item.document) }
            : {}),
          ...(item.expectedDocHash !== undefined
            ? { expectedDocHash: item.expectedDocHash }
            : {}),
          summary: cloneJson(item.summary),
        })),
      };
      const touchedIds = [
        ...snapshotBatch.upserts.map((item) => item.docId),
        ...snapshotBatch.deletes,
      ];
      const touchedSet = new Set<DocId>(touchedIds);

      bumpPending(touchedIds, 1);

      queue = queue.then(async () => {
        if (captureDeletes && captureDeletes.size > 0) {
          for (const [docId, resolveDoc] of captureDeletes) {
            try {
              const loaded = await loadDocWithRefUnlocked(docId);

              resolveDoc(loaded ? cloneJson(loaded.envelope.document) : null);
            } catch {
              resolveDoc(null);
            }
          }
          captureDeletes.clear();
        }

        const prerequisitesOk = await retryOverlappingFailed(touchedSet);

        if (!prerequisitesOk) {
          failedBatches.push({
            batch: snapshotBatch,
            onSettled,
            touchedIds,
            touchedSet,
          });

          return;
        }

        const ok = await commitBatchToStorage(snapshotBatch);

        if (ok) {
          settleSucceeded(touchedIds, onSettled);
        } else {
          failedBatches.push({
            batch: snapshotBatch,
            onSettled,
            touchedIds,
            touchedSet,
          });
        }
      });
    },
    flush: async () => {
      const flushResult = queue.then(async (): Promise<Error | null> => {
        if (lastError !== null) {
          const err = lastError;

          lastError = null;

          return err;
        }

        // Retry any previously failed batches strictly in FIFO order inside the
        // single-writer queue so concurrent enqueueCohort() calls never overtake retries.
        if (failedBatches.length > 0) {
          const toRetry = failedBatches.splice(0);

          for (let i = 0; i < toRetry.length; i += 1) {
            const item = toRetry[i];

            if (!item) continue;
            const ok = await commitBatchToStorage(item.batch);

            if (ok) {
              settleSucceeded(item.touchedIds, item.onSettled);
            } else {
              failedBatches.unshift(...toRetry.slice(i));
              const err =
                lastError ?? new Error('Workspace cohort retry failed.');

              lastError = null;

              return err;
            }
          }
        }

        return null;
      });

      queue = flushResult.then(
        () => undefined,
        () => undefined
      );
      const flushError = await flushResult;

      if (flushError !== null) {
        throw flushError;
      }
    },
    hasPendingSave: (docId) => (pendingCounts.get(docId) ?? 0) > 0,
    loadDocWithRef,
    refreshFromStorage: async () => {
      await queue.catch(() => {});
      const latest = await loadCommittedWorkspaceCohort(storage, namespace);

      seq = Math.max(seq, latest.seq);
      maxIdSeq = Math.max(maxIdSeq, latest.nextIdSeq);
      committedDocs.clear();
      for (const [id, ref] of latest.docs) {
        committedDocs.set(id, ref);
      }

      const docs: Array<
        Readonly<{
          docId: DocId;
          document: EditorDocumentValue;
          summary: DocSummary;
        }>
      > = [];

      for (const [id, ref] of latest.docs) {
        const loaded = await loadDocWithRefUnlocked(id);

        if (loaded) {
          docs.push({
            docId: id,
            document: cloneJson(loaded.envelope.document),
            summary: ref.summary,
          });
        }
      }

      return docs;
    },
  });
};
