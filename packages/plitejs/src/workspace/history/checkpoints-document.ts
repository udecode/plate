import { ContextValidationError } from '../../context';
import type { DocumentChange } from '../../core/change/document-change';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces';
import type { Frontiers } from '../../sync/wire/coordinates';
import type { DocId } from '../types';
import { createCheckpointBranchController } from './checkpoints-branches';
import {
  captureCheckpointSnapshot,
  type CheckpointSnapshot,
  collectBranchBaseCheckpointIds,
  evictExcessCheckpoints,
  loadCheckpointRecords,
  loadCheckpointSnapshot,
  memoizedDocumentDigest,
  persistCheckpointRecord,
  persistCheckpointSnapshot,
  planCheckpointOplogRestore,
  removeCheckpointRecord,
  removeCheckpointSnapshots,
  resolveAutoParentCheckpointId,
  selectCheckpointEvictionIndex,
  sortCheckpointOrder,
  unwrapCheckpointSnapshotDocument,
  validateNonEmptyId,
  validatePositiveVersion,
} from './checkpoints-shared';
import {
  type CheckpointRestoreMode,
  type CheckpointSnapshotRef,
  DEFAULT_MAX_CHECKPOINTS,
  DEFAULT_STORAGE_NAMESPACE,
  type DocumentCheckpointCompareResult,
  type DocumentCheckpointReadResult,
  type DocumentCheckpoints,
  type DocumentCheckpointsOptions,
  type NamedCheckpoint,
  type NamedCheckpointDocPointer,
} from './checkpoints-types';

/**
 * Creates a named checkpoint store for a single document.
 *
 * - **Oplog mode (`options.oplog`):** Stores only compact `#14` `Frontiers` +
 *   `canonicalDocumentDigest` (O(tips) bytes, zero document JSON copies), verifies
 *   exact digest on `read()`, `compare()`, and `restore()`, settles `'rewind'` via
 *   `tx.changes.apply(oplog.diff(head, cp).change)`, and settles
 *   `'selective-revert'` by reverting only strict causal descendants (preserving
 *   concurrent peer edits) with zero double-commit on `localSync` editors.
 * - **Live in-memory mode (no oplog):** Holds the editor's already-immutable
 *   structurally-shared `EditorDocumentValue` reference directly (O(1) create,
 *   O(1) `read()`, zero `structuredClone`, supports `initialCheckpoints` and
 *   `attachEditor()` across remounts). When `options.storage` is provided without
 *   an oplog, snapshots are persisted under `[namespace, 'snap', id, docId]` so
 *   `read()`, `compare()`, and `restore()` survive reloads.
 */
export const createDocumentCheckpoints = (
  editor: AnyEditor | null,
  options?: DocumentCheckpointsOptions
): DocumentCheckpoints => {
  const maxCheckpoints = options?.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;

  if (
    typeof maxCheckpoints !== 'number' ||
    !Number.isInteger(maxCheckpoints) ||
    maxCheckpoints < 1
  ) {
    throw new ContextValidationError(
      `maxCheckpoints must be a positive integer; received ${String(maxCheckpoints)}.`
    );
  }

  const docId = options?.docId ?? ('default' as DocId);
  const namespace = options?.namespace ?? DEFAULT_STORAGE_NAMESPACE;
  const oplog = options?.oplog;
  const oplogAutoSynced = options?.oplogAutoSynced ?? false;
  const storage = options?.storage;

  let activeEditor: AnyEditor | null = editor;
  let seq = 0;
  let versionWatermark = 0;
  const order: string[] = [];
  const records = new Map<string, NamedCheckpoint>();
  const pendingIds = new Set<string>();
  const liveSnapshots = new Map<string, CheckpointSnapshot>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const branchController = createCheckpointBranchController({
    ...(options?.initialBranches !== undefined
      ? { initialBranches: options.initialBranches }
      : {}),
    namespace,
    notify,
    order,
    records,
    storage,
  });

  const evictIfNeeded = async (protectedId?: string): Promise<void> => {
    await evictExcessCheckpoints({
      maxCheckpoints,
      namespace,
      onEvict: (victimId) => {
        liveSnapshots.delete(victimId);
      },
      order,
      pinnedIds: collectBranchBaseCheckpointIds(branchController.branchesMap),
      ...(protectedId !== undefined ? { protectedId } : {}),
      records,
      referencedIds: branchController.referencedCheckpointIds(),
      storage,
    });
  };

  if (options?.initialCheckpoints) {
    for (const seed of options.initialCheckpoints) {
      if (typeof seed.name !== 'string' || seed.name.trim().length === 0) {
        throw new ContextValidationError('Checkpoint name must be non-empty.');
      }
      seq += 1;
      const id =
        seed.id !== undefined
          ? validateNonEmptyId(seed.id, 'Checkpoint id')
          : `cp-${seq}`;
      const explicitVersion = validatePositiveVersion(seed.version);
      const version = explicitVersion ?? versionWatermark + 1;

      versionWatermark = Math.max(versionWatermark, version);

      const record: NamedCheckpoint = Object.freeze({
        ...(seed.author !== undefined ? { author: seed.author } : {}),
        ...(seed.bookmarked ? { bookmarked: true } : {}),
        ...(seed.branchId !== undefined
          ? { branchId: validateNonEmptyId(seed.branchId, 'branchId') }
          : {}),
        createdAt: seed.createdAt ?? Date.now(),
        docs: Object.freeze({
          [docId]: Object.freeze({}),
        }),
        id,
        ...(seed.metadata
          ? { metadata: Object.freeze({ ...seed.metadata }) }
          : {}),
        name: seed.name,
        ...(seed.origin !== undefined ? { origin: seed.origin } : {}),
        ...(seed.parentCheckpointId !== undefined
          ? {
              parentCheckpointId: validateNonEmptyId(
                seed.parentCheckpointId,
                'parentCheckpointId'
              ),
            }
          : {}),
        version,
      });

      if (!records.has(id)) {
        order.push(id);
      }
      records.set(id, record);
      liveSnapshots.set(id, seed.document);
    }

    const referencedIds = branchController.referencedCheckpointIds();
    const pinnedIds = collectBranchBaseCheckpointIds(
      branchController.branchesMap
    );

    while (order.length > maxCheckpoints) {
      const idx = selectCheckpointEvictionIndex(
        order,
        records,
        referencedIds,
        undefined,
        pinnedIds
      );

      if (idx < 0) break;
      const [victimId] = order.splice(idx, 1);

      if (victimId === undefined) break;
      records.delete(victimId);
      liveSnapshots.delete(victimId);
    }
  }

  const create: DocumentCheckpoints['create'] = async (name, createOptions) => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ContextValidationError('Checkpoint name must be non-empty.');
    }

    let id: string;

    if (createOptions?.id !== undefined) {
      id = validateNonEmptyId(createOptions.id, 'Checkpoint id');
      if (records.has(id) || pendingIds.has(id)) {
        throw new ContextValidationError(`Checkpoint "${id}" already exists.`);
      }
    } else {
      const now = Date.now();

      do {
        seq += 1;
        id = `cp-${now}-${seq}`;
      } while (records.has(id) || pendingIds.has(id));
    }

    const branchId =
      createOptions?.branchId !== undefined
        ? validateNonEmptyId(createOptions.branchId, 'branchId')
        : undefined;

    if (branchId !== undefined && !branchController.branchesMap.has(branchId)) {
      throw new ContextValidationError(
        `Branch "${branchId}" does not exist; create it via branches.create() first.`
      );
    }

    const explicitVersion = validatePositiveVersion(createOptions?.version);
    const parentCheckpointId = resolveAutoParentCheckpointId(
      order,
      records,
      branchController.branchesMap,
      branchId,
      createOptions?.parentCheckpointId
    );
    const createdAt = createOptions?.createdAt ?? Date.now();

    let docPointer: NamedCheckpointDocPointer;
    let liveDocToPersist: CheckpointSnapshot | undefined;

    if (oplog) {
      const frontiers = oplog.frontiers();
      const checkedOut = oplog.checkout(frontiers);

      if (checkedOut.status !== 'ok') {
        throw new ContextValidationError(
          `Cannot create checkpoint: oplog checkout failed (${checkedOut.status}).`
        );
      }

      docPointer = Object.freeze({
        documentDigest: memoizedDocumentDigest(checkedOut.document),
        frontiers: Object.freeze([...frontiers]),
      });
    } else {
      if (!activeEditor) {
        throw new ContextValidationError(
          'Cannot create live checkpoint without an attached editor or oplog.'
        );
      }
      // O(1) structural-sharing reference capture: zero structuredClone, zero O(N) digest.
      liveDocToPersist = captureCheckpointSnapshot(
        activeEditor.read.persisted()
      );
      docPointer = Object.freeze({});
    }

    const version = explicitVersion ?? versionWatermark + 1;
    const record: NamedCheckpoint = Object.freeze({
      ...(createOptions?.author !== undefined
        ? { author: createOptions.author }
        : {}),
      ...(createOptions?.bookmarked ? { bookmarked: true } : {}),
      ...(branchId !== undefined ? { branchId } : {}),
      createdAt,
      docs: Object.freeze({ [docId]: docPointer }),
      id,
      ...(createOptions?.metadata
        ? { metadata: Object.freeze({ ...createOptions.metadata }) }
        : {}),
      name,
      ...(createOptions?.origin !== undefined
        ? { origin: createOptions.origin }
        : {}),
      ...(parentCheckpointId !== undefined ? { parentCheckpointId } : {}),
      version,
    });

    pendingIds.add(id);

    try {
      let persistedSnapshot = false;

      try {
        if (liveDocToPersist !== undefined) {
          await persistCheckpointSnapshot(
            storage,
            namespace,
            id,
            docId,
            liveDocToPersist
          );
          persistedSnapshot = true;
        }
        await persistCheckpointRecord(storage, namespace, record);
      } catch (error) {
        if (persistedSnapshot) {
          try {
            await removeCheckpointSnapshots(storage, namespace, id, [docId]);
          } catch {
            // Best-effort cleanup of partially persisted snapshot.
          }
        }
        throw error;
      }

      versionWatermark = Math.max(versionWatermark, version);
      if (liveDocToPersist !== undefined) {
        liveSnapshots.set(id, liveDocToPersist);
      }
      if (!records.has(id)) {
        order.push(id);
      }
      records.set(id, record);
    } finally {
      pendingIds.delete(id);
    }

    await evictIfNeeded(id);
    notify();

    return record;
  };

  const resolveLiveSnapshot = async (
    id: string
  ): Promise<CheckpointSnapshot | undefined> => {
    const inMemory = liveSnapshots.get(id);

    if (inMemory) return inMemory;
    const loaded = await loadCheckpointSnapshot(storage, namespace, id, docId);

    if (loaded) {
      liveSnapshots.set(id, loaded);
    }

    return loaded;
  };

  const read: DocumentCheckpoints['read'] = async (
    id
  ): Promise<DocumentCheckpointReadResult> => {
    const record = records.get(id);

    if (!record) return Object.freeze({ status: 'not-found' as const });

    const pointer = record.docs[docId];

    if (oplog && pointer?.frontiers) {
      const checkedOut = oplog.checkout(pointer.frontiers);

      if (checkedOut.status !== 'ok') {
        return Object.freeze({ status: 'compacted' as const });
      }

      const actualDigest = memoizedDocumentDigest(checkedOut.document);

      if (!pointer.documentDigest || actualDigest !== pointer.documentDigest) {
        return Object.freeze({
          actualDigest,
          ...(pointer.documentDigest
            ? { expectedDigest: pointer.documentDigest }
            : {}),
          status: 'digest-mismatch' as const,
        });
      }

      return Object.freeze({
        checkpoint: record,
        document: checkedOut.document,
        status: 'ok' as const,
      });
    }

    const liveDoc = await resolveLiveSnapshot(id);

    if (!liveDoc) return Object.freeze({ status: 'not-found' as const });

    return Object.freeze({
      checkpoint: record,
      document: unwrapCheckpointSnapshotDocument(liveDoc),
      status: 'ok' as const,
    });
  };

  const bookmark: DocumentCheckpoints['bookmark'] = async (id, value) => {
    const existing = records.get(id);

    if (!existing) return undefined;
    const nextBookmarked = value === undefined ? !existing.bookmarked : value;

    if (Boolean(existing.bookmarked) === nextBookmarked) {
      return existing;
    }

    const updated: NamedCheckpoint = Object.freeze({
      ...(existing.author !== undefined ? { author: existing.author } : {}),
      ...(nextBookmarked ? { bookmarked: true } : {}),
      ...(existing.branchId !== undefined
        ? { branchId: existing.branchId }
        : {}),
      createdAt: existing.createdAt,
      docs: existing.docs,
      id: existing.id,
      ...(existing.metadata !== undefined
        ? { metadata: existing.metadata }
        : {}),
      name: existing.name,
      ...(existing.origin !== undefined ? { origin: existing.origin } : {}),
      ...(existing.parentCheckpointId !== undefined
        ? { parentCheckpointId: existing.parentCheckpointId }
        : {}),
      ...(existing.version !== undefined ? { version: existing.version } : {}),
    });

    await persistCheckpointRecord(storage, namespace, updated);
    records.set(id, updated);
    notify();

    return updated;
  };

  type ResolvedCompareSide =
    | Readonly<{
        digest: string;
        document: EditorDocumentValue;
        frontiers?: Frontiers;
        ok: true;
        ref: CheckpointSnapshotRef;
      }>
    | Readonly<{
        actualDigest?: string;
        expectedDigest?: string;
        ok: false;
        side: 'from' | 'to';
        status: 'compacted' | 'digest-mismatch' | 'not-found' | 'unavailable';
      }>;

  const resolveCompareSide = async (
    targetId: string | null,
    side: 'from' | 'to'
  ): Promise<ResolvedCompareSide> => {
    if (targetId !== null) {
      const checked = await read(targetId);

      if (checked.status !== 'ok') {
        return {
          ...(checked.actualDigest !== undefined
            ? { actualDigest: checked.actualDigest }
            : {}),
          ...(checked.expectedDigest !== undefined
            ? { expectedDigest: checked.expectedDigest }
            : {}),
          ok: false,
          side,
          status: checked.status,
        };
      }

      const pointer = checked.checkpoint.docs[docId];
      const digest =
        pointer?.documentDigest ?? memoizedDocumentDigest(checked.document);

      return {
        digest,
        document: checked.document,
        ...(pointer?.frontiers !== undefined
          ? { frontiers: pointer.frontiers }
          : {}),
        ok: true,
        ref: Object.freeze({
          checkpoint: checked.checkpoint,
          kind: 'checkpoint' as const,
        }),
      };
    }

    if (oplog) {
      const frontiers = oplog.frontiers();
      const checkedOut = oplog.checkout(frontiers);

      if (checkedOut.status !== 'ok') {
        return { ok: false, side, status: 'compacted' };
      }

      return {
        digest: memoizedDocumentDigest(checkedOut.document),
        document: checkedOut.document,
        frontiers: Object.freeze([...frontiers]),
        ok: true,
        ref: Object.freeze({ kind: 'live' as const }),
      };
    }

    if (!activeEditor) {
      return { ok: false, side, status: 'unavailable' };
    }

    const liveDoc = activeEditor.read.value();

    return {
      digest: memoizedDocumentDigest(liveDoc),
      document: liveDoc,
      ok: true,
      ref: Object.freeze({ kind: 'live' as const }),
    };
  };

  const compare: DocumentCheckpoints['compare'] = async (
    fromId,
    toId = null
  ): Promise<DocumentCheckpointCompareResult> => {
    if (fromId === null && toId === null) {
      throw new ContextValidationError(
        'At least one side of compare() must reference a checkpoint ID.'
      );
    }

    const fromSide = await resolveCompareSide(fromId, 'from');

    if (!fromSide.ok) {
      return Object.freeze({
        ...(fromSide.actualDigest !== undefined
          ? { actualDigest: fromSide.actualDigest }
          : {}),
        ...(fromSide.expectedDigest !== undefined
          ? { expectedDigest: fromSide.expectedDigest }
          : {}),
        side: fromSide.side,
        status: fromSide.status,
      });
    }

    const toSide = await resolveCompareSide(toId, 'to');

    if (!toSide.ok) {
      return Object.freeze({
        ...(toSide.actualDigest !== undefined
          ? { actualDigest: toSide.actualDigest }
          : {}),
        ...(toSide.expectedDigest !== undefined
          ? { expectedDigest: toSide.expectedDigest }
          : {}),
        side: toSide.side,
        status: toSide.status,
      });
    }

    const changed =
      fromSide.document !== toSide.document &&
      fromSide.digest !== toSide.digest;

    let change: DocumentChange | undefined;

    if (oplog && fromSide.frontiers && toSide.frontiers) {
      const diffRes = oplog.diff(fromSide.frontiers, toSide.frontiers);

      if (diffRes.status === 'ok') {
        ({ change } = diffRes);
      }
    }

    return Object.freeze({
      ...(change !== undefined ? { change } : {}),
      changed,
      from: fromSide.ref,
      fromDigest: fromSide.digest,
      fromDocument: fromSide.document,
      ...(fromSide.frontiers !== undefined
        ? { fromFrontiers: fromSide.frontiers }
        : {}),
      status: 'ok' as const,
      to: toSide.ref,
      toDigest: toSide.digest,
      toDocument: toSide.document,
      ...(toSide.frontiers !== undefined
        ? { toFrontiers: toSide.frontiers }
        : {}),
    });
  };

  const restore: DocumentCheckpoints['restore'] = async (
    id,
    restoreOptions
  ) => {
    const mode: CheckpointRestoreMode = restoreOptions?.mode ?? 'rewind';
    const record = records.get(id);

    if (!record) {
      return Object.freeze({
        message: `Checkpoint "${id}" was not found.`,
        status: 'not-found' as const,
      });
    }

    if (!activeEditor) {
      return Object.freeze({
        message: 'No editor is attached to restore onto.',
        status: 'blocked' as const,
      });
    }

    const origin = restoreOptions?.origin ?? 'checkpoint-restore';
    const author = restoreOptions?.author;
    const pointer = record.docs[docId];

    if (oplog && pointer?.frontiers) {
      const checked = await read(id);

      if (checked.status !== 'ok') {
        return Object.freeze({
          message: `Cannot restore checkpoint "${id}" (${checked.status}).`,
          status: checked.status,
        });
      }

      const headFrontiers = oplog.frontiers();

      const plan = planCheckpointOplogRestore(
        oplog,
        pointer.frontiers,
        headFrontiers,
        mode,
        { author, origin }
      );

      if (plan.status === 'empty') {
        return Object.freeze({
          checkpoint: record,
          document: activeEditor.read.value(),
          mode,
          status: 'restored' as const,
        });
      }
      if (plan.status !== 'apply') {
        return Object.freeze({
          message: plan.message,
          status: plan.status,
        });
      }

      try {
        activeEditor.update(
          {
            ...(author !== undefined ? { author } : {}),
            origin,
          },
          (tx) => {
            tx.changes.apply(plan.change);
          }
        );
      } catch (error) {
        return Object.freeze({
          message:
            error instanceof Error
              ? error.message
              : `Failed to apply ${mode} change to editor.`,
          status: 'blocked' as const,
        });
      }

      if (!oplogAutoSynced && oplog.commit && !plan.change.empty) {
        oplog.commit(plan.change, {
          ...(author !== undefined ? { author } : {}),
          origin,
        });
      }

      return Object.freeze({
        checkpoint: record,
        document: activeEditor.read.value(),
        mode,
        status: 'restored' as const,
      });
    }

    if (mode === 'selective-revert') {
      return Object.freeze({
        message: 'selective-revert requires a causal LocalOplog.',
        status: 'unsupported' as const,
      });
    }

    const liveDoc = await resolveLiveSnapshot(id);

    if (!liveDoc) {
      return Object.freeze({
        message: `Checkpoint "${id}" snapshot is unavailable.`,
        status: 'not-found' as const,
      });
    }

    try {
      activeEditor.update(
        {
          ...(author !== undefined ? { author } : {}),
          origin,
        },
        (tx) => {
          tx.value.replace(liveDoc, { records: 'replace' });
        }
      );
    } catch (error) {
      return Object.freeze({
        message:
          error instanceof Error
            ? error.message
            : 'Failed to restore live checkpoint snapshot onto editor.',
        status: 'blocked' as const,
      });
    }

    return Object.freeze({
      checkpoint: record,
      document: activeEditor.read.value(),
      mode,
      status: 'restored' as const,
    });
  };

  const list: DocumentCheckpoints['list'] = (listOptions) => {
    const items: NamedCheckpoint[] = [];

    for (const id of order) {
      const rec = records.get(id);

      if (!rec) continue;
      if (listOptions?.bookmarkedOnly && !rec.bookmarked) continue;
      if (
        listOptions?.branchId !== undefined &&
        rec.branchId !== listOptions.branchId
      ) {
        continue;
      }
      items.push(rec);
    }

    return Object.freeze(items);
  };

  return Object.freeze({
    attachEditor: (nextEditor) => {
      activeEditor = nextEditor;
    },
    bookmark,
    branches: branchController.store,
    compare,
    create,
    delete: async (id) => {
      const existing = records.get(id);

      if (!existing) return false;

      await removeCheckpointRecord(storage, namespace, id);
      records.delete(id);
      liveSnapshots.delete(id);
      const idx = order.indexOf(id);

      if (idx !== -1) order.splice(idx, 1);
      await removeCheckpointSnapshots(
        storage,
        namespace,
        id,
        Object.keys(existing.docs) as DocId[]
      );
      notify();

      return true;
    },
    export: () => list(),
    get: (id) => records.get(id),
    import: async (incoming) => {
      for (const record of incoming) {
        validateNonEmptyId(record.id, 'Checkpoint id');
      }
      for (const record of incoming) {
        await persistCheckpointRecord(storage, namespace, record);
        if (records.has(record.id)) {
          liveSnapshots.delete(record.id);
        } else {
          order.push(record.id);
        }
        if (record.version !== undefined) {
          versionWatermark = Math.max(versionWatermark, record.version);
        }
        records.set(record.id, record);
      }
      sortCheckpointOrder(order, records);
      await evictIfNeeded();
      notify();
    },
    list,
    load: async () => {
      await branchController.loadIntoMemory();
      const loaded = await loadCheckpointRecords(storage, namespace);

      for (const record of loaded) {
        if (records.has(record.id)) {
          liveSnapshots.delete(record.id);
        } else {
          order.push(record.id);
        }
        if (record.version !== undefined) {
          versionWatermark = Math.max(versionWatermark, record.version);
        }
        records.set(record.id, record);
      }
      sortCheckpointOrder(order, records);
      await evictIfNeeded();
      notify();

      return list();
    },
    read,
    restore,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });
};
