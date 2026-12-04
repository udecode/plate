import { cloneJson, isRecord } from '../core/change/json';
import type { EditorDocumentValue } from '../interfaces/editor';
import { isPlainObject } from '../sync/wire/json';
import type { StorageAdapter, StorageKey } from '../sync/wire/storage-adapter';
import type { DocId, DocSummary } from './types';
import { parseDocId } from './url';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DEFAULT_WORKSPACE_NAMESPACE = 'workspace';

export type PersistedCohortDocRef = Readonly<{
  docHash: string;
  summary: DocSummary;
}>;

export type LoadedWorkspaceCohort = Readonly<{
  docs: ReadonlyMap<DocId, PersistedCohortDocRef>;
  nextIdSeq: number;
  seq: number;
}>;

type PersistedCohortEntry =
  | Readonly<{
      deleted: true;
      docSeq: number;
      writerId: string;
    }>
  | Readonly<{
      deleted?: false;
      docHash: string;
      docSeq: number;
      summary: DocSummary;
      writerId: string;
    }>;

type SerializedCohortRecord = Readonly<{
  entries: Readonly<Record<string, PersistedCohortEntry>>;
  nextIdSeq: number;
  seq: number;
  version: 3;
  writerId: string;
}>;

type StoredCohortBatch = Readonly<{
  deletes: readonly DocId[];
  nextIdSeq: number;
  upserts: ReadonlyArray<
    Readonly<{
      docId: DocId;
      document?: EditorDocumentValue;
      summary: DocSummary;
    }>
  >;
}>;

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', view));
  let out = '';

  for (const byte of digest) {
    out += byte.toString(16).padStart(2, '0');
  }

  return out;
};

const generateWriterId = (): string => {
  const bytes = new Uint8Array(8);

  crypto.getRandomValues(bytes);
  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return `w-${hex}`;
};

const padCohortSeq = (seq: number): string => String(seq).padStart(12, '0');

const decodeJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }
};

const compareEntryVersion = (
  a: Readonly<{ docSeq: number; writerId: string }>,
  b: Readonly<{ docSeq: number; writerId: string }>
): number => {
  if (a.docSeq !== b.docSeq) return a.docSeq - b.docSeq;

  return a.writerId < b.writerId ? -1 : a.writerId > b.writerId ? 1 : 0;
};

const parseCohortEntry = (raw: unknown): PersistedCohortEntry | null => {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.docSeq !== 'number' ||
    !Number.isSafeInteger(raw.docSeq) ||
    raw.docSeq < 1 ||
    typeof raw.writerId !== 'string' ||
    raw.writerId.length === 0
  ) {
    return null;
  }
  if (raw.deleted === true) {
    return {
      deleted: true,
      docSeq: raw.docSeq,
      writerId: raw.writerId,
    };
  }
  if (typeof raw.docHash === 'string' && isRecord(raw.summary)) {
    return {
      docHash: raw.docHash,
      docSeq: raw.docSeq,
      summary: raw.summary as unknown as DocSummary,
      writerId: raw.writerId,
    };
  }

  return null;
};

const parseCohortRecord = (raw: unknown): SerializedCohortRecord | null => {
  if (!isPlainObject(raw)) return null;
  if (
    raw.version === 3 &&
    typeof raw.seq === 'number' &&
    Number.isSafeInteger(raw.seq) &&
    raw.seq >= 1 &&
    typeof raw.writerId === 'string' &&
    raw.writerId.length > 0 &&
    isPlainObject(raw.entries)
  ) {
    const nextIdSeq =
      typeof raw.nextIdSeq === 'number' &&
      Number.isSafeInteger(raw.nextIdSeq) &&
      raw.nextIdSeq >= 0
        ? raw.nextIdSeq
        : 0;
    const entries: Record<string, PersistedCohortEntry> = {};

    for (const [rawId, rawEntry] of Object.entries(raw.entries)) {
      const id = parseDocId(rawId);
      const parsedEntry = parseCohortEntry(rawEntry);

      if (id && parsedEntry) {
        entries[id] = parsedEntry;
      }
    }

    return {
      entries,
      nextIdSeq,
      seq: raw.seq,
      version: 3,
      writerId: raw.writerId,
    };
  }

  return null;
};

type ScannedCohortRecords = Readonly<{
  maxIdSeq: number;
  maxSeq: number;
  recordsByKey: ReadonlyArray<
    Readonly<{ key: StorageKey; record: SerializedCohortRecord }>
  >;
  winningByDoc: ReadonlyMap<DocId, PersistedCohortEntry>;
}>;

const scanCohortRecords = async (
  storage: StorageAdapter,
  namespace: string
): Promise<ScannedCohortRecords> => {
  const chunks = await storage.loadRange([namespace, 'cohorts']);
  const recordsByKey: Array<
    Readonly<{ key: StorageKey; record: SerializedCohortRecord }>
  > = [];
  const winningByDoc = new Map<DocId, PersistedCohortEntry>();
  let maxSeq = 0;
  let maxIdSeq = 0;

  for (const chunk of chunks) {
    const parsed = parseCohortRecord(decodeJson(chunk.data));

    if (!parsed) continue;
    recordsByKey.push({ key: chunk.key, record: parsed });
    if (parsed.seq > maxSeq) maxSeq = parsed.seq;
    if (parsed.nextIdSeq > maxIdSeq) maxIdSeq = parsed.nextIdSeq;

    for (const [rawId, entry] of Object.entries(parsed.entries)) {
      const id = parseDocId(rawId);

      if (!id) continue;
      const prev = winningByDoc.get(id);

      if (!prev || compareEntryVersion(entry, prev) > 0) {
        winningByDoc.set(id, entry);
      }
    }
  }

  return {
    maxIdSeq,
    maxSeq,
    recordsByKey,
    winningByDoc,
  };
};

/**
 * Loads and deterministically merges all committed cohort delta records using
 * per-doc `(docSeq, writerId)` ordering so concurrent tabs never clobber newer
 * edits or resurrect deleted docs.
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

export type WorkspacePersistenceRuntime = Readonly<{
  enqueueCohort: (
    batch: StoredCohortBatch,
    onSettled?: (docIds: readonly DocId[]) => void
  ) => void;
  flush: () => Promise<void>;
  hasPendingSave: (docId: DocId) => boolean;
  loadDoc: (docId: DocId) => Promise<EditorDocumentValue | null>;
}>;

/**
 * Serialized atomic cohort persistence for `openWorkspace`.
 * Writes content-addressed doc chunks first, then commits ONE atomic cohort record
 * under `[namespace, 'cohorts', padCohortSeq(seq), writerId]` with per-doc
 * `(docSeq, writerId)` version stamps so untouched docs retain their original version
 * and never clobber newer cross-tab edits or deletes. Superseded cohort records and
 * unreferenced doc chunks are pruned safely only after verifying disk references.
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
  const failedBatches: Array<
    Readonly<{
      batch: StoredCohortBatch;
      onSettled?: (docIds: readonly DocId[]) => void;
    }>
  > = [];
  let queue: Promise<void> = Promise.resolve();
  let lastError: Error | null = null;

  const bumpPending = (ids: readonly DocId[], delta: number): void => {
    for (const id of ids) {
      const next = (pendingCounts.get(id) ?? 0) + delta;

      if (next <= 0) pendingCounts.delete(id);
      else pendingCounts.set(id, next);
    }
  };

  const commitBatchToStorage = async (
    batch: StoredCohortBatch,
    onSettled?: (docIds: readonly DocId[]) => void
  ): Promise<boolean> => {
    const touchedIds = [
      ...batch.upserts.map((item) => item.docId),
      ...batch.deletes,
    ];
    let succeeded = false;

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
      const stagedRefs = new Map<DocId, PersistedCohortDocRef>();
      const candidateOldHashes: Array<
        Readonly<{ docId: DocId; hash: string }>
      > = [];

      for (const item of batch.upserts) {
        const diskWinner = diskBefore.winningByDoc.get(item.docId);
        const prevHash =
          (diskWinner && !diskWinner.deleted
            ? diskWinner.docHash
            : undefined) ??
          committedDocs.get(item.docId)?.docHash ??
          '';
        let docHash = prevHash;

        if (item.document !== undefined) {
          const bytes = UTF8_ENCODER.encode(JSON.stringify(item.document));

          docHash = await sha256Hex(bytes);
          if (docHash !== prevHash) {
            await storage.save([namespace, 'docs', item.docId, docHash], bytes);
            if (prevHash) {
              candidateOldHashes.push({ docId: item.docId, hash: prevHash });
            }
          }
        }
        stagedRefs.set(item.docId, {
          docHash,
          summary: item.summary,
        });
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

      for (const [docId, ref] of stagedRefs) {
        nextOwnedEntries.set(docId, {
          docHash: ref.docHash,
          docSeq: nextSeq,
          summary: ref.summary,
          writerId,
        });
      }
      for (const deletedId of batch.deletes) {
        const diskWinner = diskBefore.winningByDoc.get(deletedId);
        const prevHash =
          (diskWinner && !diskWinner.deleted
            ? diskWinner.docHash
            : undefined) ?? committedDocs.get(deletedId)?.docHash;

        if (prevHash) {
          candidateOldHashes.push({ docId: deletedId, hash: prevHash });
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
        version: 3,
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
      for (const [docId, ref] of stagedRefs) {
        committedDocs.set(docId, ref);
      }
      for (const deletedId of batch.deletes) {
        committedDocs.delete(deletedId);
      }
      ownedEntries.clear();
      for (const [docId, entry] of nextOwnedEntries) {
        ownedEntries.set(docId, entry);
      }
      succeeded = true;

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
            const id = parseDocId(rawId);

            if (!id) return true;
            const winner = diskAfter.winningByDoc.get(id);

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

        if (candidateOldHashes.length > 0) {
          const liveRefs = new Set<string>();

          for (const rec of survivingRecords) {
            for (const [rawId, entry] of Object.entries(rec.entries)) {
              if (!entry.deleted && entry.docHash) {
                liveRefs.add(`${rawId}\u0000${entry.docHash}`);
              }
            }
          }

          for (const oldChunk of candidateOldHashes) {
            if (liveRefs.has(`${oldChunk.docId}\u0000${oldChunk.hash}`)) {
              continue;
            }
            try {
              await storage.remove([
                namespace,
                'docs',
                oldChunk.docId,
                oldChunk.hash,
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
    } finally {
      if (succeeded) {
        onSettled?.(touchedIds);
      }
    }
  };

  return Object.freeze({
    enqueueCohort: (batch, onSettled) => {
      if (batch.upserts.length === 0 && batch.deletes.length === 0) return;

      const snapshotBatch: StoredCohortBatch = {
        deletes: [...batch.deletes],
        nextIdSeq: batch.nextIdSeq,
        upserts: batch.upserts.map((item) => ({
          docId: item.docId,
          ...(item.document !== undefined
            ? { document: cloneJson(item.document) }
            : {}),
          summary: cloneJson(item.summary),
        })),
      };
      const touchedIds = [
        ...snapshotBatch.upserts.map((item) => item.docId),
        ...snapshotBatch.deletes,
      ];

      bumpPending(touchedIds, 1);

      queue = queue.then(async () => {
        const ok = await commitBatchToStorage(snapshotBatch, onSettled);

        if (ok) {
          bumpPending(touchedIds, -1);
        } else {
          failedBatches.push({ batch: snapshotBatch, onSettled });
        }
      });
    },
    flush: async () => {
      await queue;

      if (lastError !== null) {
        const err = lastError;

        lastError = null;
        throw err;
      }

      // Retry any previously failed batches on a subsequent explicit flush().
      if (failedBatches.length > 0) {
        const toRetry = failedBatches.splice(0);

        for (let i = 0; i < toRetry.length; i += 1) {
          const item = toRetry[i];
          const touchedIds = [
            ...item.batch.upserts.map((u) => u.docId),
            ...item.batch.deletes,
          ];
          const ok = await commitBatchToStorage(item.batch, item.onSettled);

          if (ok) {
            bumpPending(touchedIds, -1);
          } else {
            failedBatches.unshift(...toRetry.slice(i));
            const err =
              lastError ?? new Error('Workspace cohort retry failed.');

            lastError = null;
            throw err;
          }
        }
      }
    },
    hasPendingSave: (docId) => (pendingCounts.get(docId) ?? 0) > 0,
    loadDoc: async (docId) => {
      await queue;
      let ref = committedDocs.get(docId);

      if (!ref) {
        const latest = await loadCommittedWorkspaceCohort(storage, namespace);

        ref = latest.docs.get(docId);
      }
      if (!ref || !ref.docHash) return null;
      let bytes = await storage.load([namespace, 'docs', docId, ref.docHash]);

      if (!bytes) {
        const latest = await loadCommittedWorkspaceCohort(storage, namespace);
        const freshRef = latest.docs.get(docId);

        if (!freshRef || !freshRef.docHash) return null;
        bytes = await storage.load([
          namespace,
          'docs',
          docId,
          freshRef.docHash,
        ]);
        if (!bytes) return null;
      }
      const parsed = decodeJson(bytes);

      return isRecord(parsed)
        ? (parsed as unknown as EditorDocumentValue)
        : null;
    },
  });
};
