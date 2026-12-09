import { ContextValidationError } from '../context';
import { canonicalDocumentDigest } from '../core/canonical-digest';
import type { AnyEditor, EditorDocumentValue } from '../interfaces';
import {
  type CheckpointRestoreMode,
  computeStrictCausalDescendants,
  DEFAULT_MAX_CHECKPOINTS,
  DEFAULT_STORAGE_NAMESPACE,
  type DocumentCheckpointReadResult,
  type DocumentCheckpoints,
  type DocumentCheckpointsOptions,
  loadCheckpointRecords,
  type NamedCheckpoint,
  type NamedCheckpointDocPointer,
  persistCheckpointRecord,
  removeCheckpointRecord,
} from './checkpoints-shared';
import type { DocId } from './types';

/**
 * Creates a named checkpoint store for a single document.
 *
 * - **Oplog mode (`options.oplog`):** Stores only compact `#14` `Frontiers` +
 *   `canonicalDocumentDigest` (O(tips) bytes, zero document JSON copies), verifies
 *   exact digest on `read()` and `restore()`, settles `'rewind'` via
 *   `tx.changes.apply(oplog.diff(head, cp).change)`, and settles
 *   `'selective-revert'` by reverting only strict causal descendants (preserving
 *   concurrent peer edits) with zero double-commit on `localSync` editors.
 * - **Live in-memory mode (no oplog):** Holds the editor's already-immutable
 *   structurally-shared `EditorDocumentValue` reference directly (O(1) create,
 *   O(1) `read()`, zero `structuredClone`, supports `initialCheckpoints` and
 *   `attachEditor()` across remounts).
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
  const order: string[] = [];
  const records = new Map<string, NamedCheckpoint>();
  const liveSnapshots = new Map<string, EditorDocumentValue>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const evictIfNeeded = async (): Promise<void> => {
    while (order.length > maxCheckpoints) {
      const oldest = order.shift();

      if (oldest === undefined) break;
      records.delete(oldest);
      liveSnapshots.delete(oldest);
      await removeCheckpointRecord(storage, namespace, oldest);
    }
  };

  if (options?.initialCheckpoints) {
    for (const seed of options.initialCheckpoints) {
      seq += 1;
      const id = seed.id ?? `cp-${seq}`;
      const record: NamedCheckpoint = Object.freeze({
        ...(seed.author !== undefined ? { author: seed.author } : {}),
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
      });

      records.set(id, record);
      liveSnapshots.set(id, seed.document);
      order.push(id);
    }
    while (order.length > maxCheckpoints) {
      const oldest = order.shift();

      if (oldest === undefined) break;
      records.delete(oldest);
      liveSnapshots.delete(oldest);
    }
  }

  const create: DocumentCheckpoints['create'] = async (name, createOptions) => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ContextValidationError('Checkpoint name must be non-empty.');
    }

    seq += 1;
    const id = createOptions?.id ?? `cp-${Date.now()}-${seq}`;
    const createdAt = createOptions?.createdAt ?? Date.now();

    let docPointer: NamedCheckpointDocPointer;

    if (oplog) {
      const frontiers = oplog.frontiers();
      const checkedOut = oplog.checkout(frontiers);

      if (checkedOut.status !== 'ok') {
        throw new ContextValidationError(
          `Cannot create checkpoint: oplog checkout failed (${checkedOut.status}).`
        );
      }

      docPointer = Object.freeze({
        documentDigest: canonicalDocumentDigest(checkedOut.document),
        frontiers: Object.freeze([...frontiers]),
      });
    } else {
      if (!activeEditor) {
        throw new ContextValidationError(
          'Cannot create live checkpoint without an attached editor or oplog.'
        );
      }
      // O(1) structural-sharing reference capture: zero structuredClone, zero O(N) digest.
      liveSnapshots.set(id, activeEditor.read.value());
      docPointer = Object.freeze({});
    }

    const record: NamedCheckpoint = Object.freeze({
      ...(createOptions?.author !== undefined
        ? { author: createOptions.author }
        : {}),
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
    });

    if (!records.has(id)) {
      order.push(id);
    }
    records.set(id, record);
    await persistCheckpointRecord(storage, namespace, record);
    await evictIfNeeded();
    notify();

    return record;
  };

  const readSync = (id: string): DocumentCheckpointReadResult => {
    const record = records.get(id);

    if (!record) return Object.freeze({ status: 'not-found' as const });

    const pointer = record.docs[docId];

    if (oplog && pointer?.frontiers) {
      const checkedOut = oplog.checkout(pointer.frontiers);

      if (checkedOut.status !== 'ok') {
        return Object.freeze({ status: 'compacted' as const });
      }

      const actualDigest = canonicalDocumentDigest(checkedOut.document);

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

    const liveDoc = liveSnapshots.get(id);

    if (!liveDoc) return Object.freeze({ status: 'not-found' as const });

    return Object.freeze({
      checkpoint: record,
      document: liveDoc,
      status: 'ok' as const,
    });
  };

  const read: DocumentCheckpoints['read'] = (id) =>
    Promise.resolve(readSync(id));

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

      if (mode === 'selective-revert') {
        if (!oplog.revert) {
          return Object.freeze({
            message: 'Attached oplog does not support selective-revert.',
            status: 'unsupported' as const,
          });
        }

        const forwardDiff = oplog.diff(pointer.frontiers, headFrontiers);

        if (forwardDiff.status !== 'ok') {
          return Object.freeze({
            message: `Oplog diff failed (${forwardDiff.status}).`,
            status: 'compacted' as const,
          });
        }

        const strictDescendants = computeStrictCausalDescendants(
          pointer.frontiers,
          forwardDiff.added
        );

        if (strictDescendants.length === 0) {
          return Object.freeze({
            checkpoint: record,
            document: activeEditor.read.value(),
            mode,
            status: 'restored' as const,
          });
        }

        const preview = oplog.revert(
          { kind: 'opIds', opIds: strictDescendants },
          {
            dryRun: true,
            ...(author !== undefined ? { revertAuthor: author } : {}),
            revertOrigin: origin,
          }
        );

        if (preview.status === 'empty') {
          return Object.freeze({
            checkpoint: record,
            document: activeEditor.read.value(),
            mode,
            status: 'restored' as const,
          });
        }

        if (preview.status !== 'preview' && preview.status !== 'applied') {
          return Object.freeze({
            message:
              'reason' in preview && preview.reason
                ? preview.reason
                : `Selective revert refused (${preview.status}).`,
            status:
              preview.status === 'before-shallow-root' ||
              preview.status === 'missing-frontiers'
                ? ('compacted' as const)
                : ('blocked' as const),
          });
        }

        try {
          activeEditor.update(
            {
              ...(author !== undefined ? { author } : {}),
              origin,
            },
            (tx) => {
              tx.changes.apply(preview.change);
            }
          );
        } catch (error) {
          return Object.freeze({
            message:
              error instanceof Error
                ? error.message
                : 'Failed to apply selective-revert change to editor.',
            status: 'blocked' as const,
          });
        }

        if (!oplogAutoSynced && oplog.commit) {
          oplog.commit(preview.change, {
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

      // Rewind mode: apply exact oplog.diff(head, checkpoint).change through tx.changes.apply
      // so editor history, branch lineage, and records stay intact.
      const rewindDiff = oplog.diff(headFrontiers, pointer.frontiers);

      if (rewindDiff.status !== 'ok') {
        return Object.freeze({
          message: `Oplog diff failed (${rewindDiff.status}).`,
          status: 'compacted' as const,
        });
      }

      try {
        activeEditor.update(
          {
            ...(author !== undefined ? { author } : {}),
            origin,
          },
          (tx) => {
            tx.changes.apply(rewindDiff.change);
          }
        );
      } catch (error) {
        return Object.freeze({
          message:
            error instanceof Error
              ? error.message
              : 'Failed to apply rewind change to editor.',
          status: 'blocked' as const,
        });
      }

      if (!oplogAutoSynced && oplog.commit && !rewindDiff.change.empty) {
        oplog.commit(rewindDiff.change, {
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

    const liveDoc = liveSnapshots.get(id);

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

  return Object.freeze({
    attachEditor: (nextEditor) => {
      activeEditor = nextEditor;
    },
    create,
    delete: async (id) => {
      const existed = records.delete(id);

      liveSnapshots.delete(id);
      const idx = order.indexOf(id);

      if (idx !== -1) order.splice(idx, 1);
      if (existed) {
        await removeCheckpointRecord(storage, namespace, id);
        notify();
      }

      return existed;
    },
    export: () =>
      Object.freeze(
        order
          .map((id) => records.get(id))
          .filter((r): r is NamedCheckpoint => r !== undefined)
      ),
    get: (id) => records.get(id),
    import: async (incoming) => {
      for (const record of incoming) {
        if (!records.has(record.id)) order.push(record.id);
        records.set(record.id, record);
        await persistCheckpointRecord(storage, namespace, record);
      }
      await evictIfNeeded();
      notify();
    },
    list: () =>
      Object.freeze(
        order
          .map((id) => records.get(id))
          .filter((r): r is NamedCheckpoint => r !== undefined)
      ),
    load: async () => {
      const loaded = await loadCheckpointRecords(storage, namespace);

      for (const record of loaded) {
        if (!records.has(record.id)) order.push(record.id);
        records.set(record.id, record);
      }
      await evictIfNeeded();
      notify();

      return Object.freeze(
        order
          .map((id) => records.get(id))
          .filter((r): r is NamedCheckpoint => r !== undefined)
      );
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
