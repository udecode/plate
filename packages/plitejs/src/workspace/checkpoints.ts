import { ContextValidationError } from '../context';
import { canonicalDocumentDigest } from '../core/canonical-digest';
import type { DocumentChange } from '../core/change/document-change';
import type { AnyEditor, EditorDocumentValue } from '../interfaces';
import type { Frontiers } from '../sync/wire/coordinates';
import {
  type CausalCheckpointOplog,
  type CheckpointRestoreMode,
  computeStrictCausalDescendants,
  DEFAULT_MAX_CHECKPOINTS,
  DEFAULT_STORAGE_NAMESPACE,
  frontiersEqual,
  loadCheckpointRecords,
  type NamedCheckpoint,
  type NamedCheckpointDocPointer,
  persistCheckpointRecord,
  removeCheckpointRecord,
  type WorkspaceCheckpointReadResult,
  type WorkspaceCheckpoints,
  type WorkspaceCheckpointsOptions,
} from './checkpoints-shared';
import type { DocId, Workspace } from './types';
import { getWorkspaceUndoHost } from './undo-host';

export { createDocumentCheckpoints } from './checkpoints-document';
export type {
  CausalCheckpointOplog,
  CausalCheckpointOplogEntry,
  CheckpointRestoreMode,
  CreateCheckpointOptions,
  CreateWorkspaceCheckpointOptions,
  DocumentCheckpointReadResult,
  DocumentCheckpointRestoreResult,
  DocumentCheckpoints,
  DocumentCheckpointSeed,
  DocumentCheckpointsOptions,
  NamedCheckpoint,
  NamedCheckpointDocPointer,
  RestoreCheckpointOptions,
  WorkspaceCheckpointReadResult,
  WorkspaceCheckpointRestoreResult,
  WorkspaceCheckpoints,
  WorkspaceCheckpointsOptions,
} from './checkpoints-shared';

/**
 * Creates a multi-document named checkpoint store over a `#6` `Workspace`.
 *
 * - Records only explicit `docIds` or hydrated/touched documents (never forcing
 *   O(N) cold hydration of an entire vault).
 * - Restores atomically across all scoped documents inside one `WorkspaceBranch`
 *   cohort settlement.
 */
export const createWorkspaceCheckpoints = (
  workspace: Workspace<any>,
  options?: WorkspaceCheckpointsOptions
): WorkspaceCheckpoints => {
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

  const namespace = options?.namespace ?? `${DEFAULT_STORAGE_NAMESPACE}:ws`;
  const getOplog = options?.getOplog;
  const oplogAutoSynced = options?.oplogAutoSynced ?? false;
  const storage = options?.storage;

  let seq = 0;
  const order: string[] = [];
  const records = new Map<string, NamedCheckpoint>();
  const liveDocsByCheckpoint = new Map<
    string,
    Readonly<Record<DocId, EditorDocumentValue>>
  >();
  const touchedSinceLast = new Set<DocId>();
  const listeners = new Set<() => void>();

  const host = getWorkspaceUndoHost(workspace);
  const unsubCohorts = host?.subscribeCohorts((cohort) => {
    for (const m of cohort.modified) touchedSinceLast.add(m.docId);
    for (const c of cohort.created) touchedSinceLast.add(c.docId);
  });

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const evictIfNeeded = async (): Promise<void> => {
    while (order.length > maxCheckpoints) {
      const oldest = order.shift();

      if (oldest === undefined) break;
      records.delete(oldest);
      liveDocsByCheckpoint.delete(oldest);
      await removeCheckpointRecord(storage, namespace, oldest);
    }
  };

  const create: WorkspaceCheckpoints['create'] = async (
    name,
    createOptions
  ) => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ContextValidationError('Checkpoint name must be non-empty.');
    }

    seq += 1;
    const id = createOptions?.id ?? `wscp-${Date.now()}-${seq}`;
    const createdAt = createOptions?.createdAt ?? Date.now();
    const authorizedIds = new Set(workspace.list().map((s) => s.id));

    let scopeDocIds: DocId[];
    const snapshottedTouched = new Set<DocId>(touchedSinceLast);

    if (createOptions?.docIds) {
      scopeDocIds = createOptions.docIds.filter((d) => authorizedIds.has(d));
    } else {
      const union = new Set<DocId>();

      for (const d of snapshottedTouched) {
        if (authorizedIds.has(d)) union.add(d);
      }
      for (const s of workspace.list()) {
        if (
          workspace.doc(s.id).editor() !== null ||
          getOplog?.(s.id) !== undefined
        ) {
          union.add(s.id);
        }
      }
      scopeDocIds = [...union];
    }

    scopeDocIds.sort();

    const docPointers: Record<DocId, NamedCheckpointDocPointer> = {};
    const liveDocs: Record<DocId, EditorDocumentValue> = {};

    for (const docId of scopeDocIds) {
      const docOplog = getOplog?.(docId);

      if (docOplog) {
        const frontiers = docOplog.frontiers();
        const checkedOut = docOplog.checkout(frontiers);

        if (checkedOut.status !== 'ok') {
          throw new ContextValidationError(
            `Cannot create workspace checkpoint: oplog checkout failed for "${docId}" (${checkedOut.status}).`
          );
        }

        docPointers[docId] = Object.freeze({
          documentDigest: canonicalDocumentDigest(checkedOut.document),
          frontiers: Object.freeze([...frontiers]),
        });
      } else {
        const liveEditor = workspace.doc(docId).editor();
        const docValue = liveEditor
          ? liveEditor.read.value()
          : await workspace.readDocument(docId);

        if (docValue) {
          liveDocs[docId] = docValue;
          docPointers[docId] = Object.freeze({});
        }
      }
    }

    if (Object.keys(liveDocs).length > 0) {
      liveDocsByCheckpoint.set(id, Object.freeze(liveDocs));
    }

    const record: NamedCheckpoint = Object.freeze({
      ...(createOptions?.author !== undefined
        ? { author: createOptions.author }
        : {}),
      createdAt,
      docs: Object.freeze(docPointers),
      id,
      ...(createOptions?.metadata
        ? { metadata: Object.freeze({ ...createOptions.metadata }) }
        : {}),
      name,
      ...(createOptions?.origin !== undefined
        ? { origin: createOptions.origin }
        : {}),
    });

    if (!records.has(id)) order.push(id);
    records.set(id, record);
    for (const d of scopeDocIds) {
      if (snapshottedTouched.has(d)) touchedSinceLast.delete(d);
    }
    await persistCheckpointRecord(storage, namespace, record);
    await evictIfNeeded();
    notify();

    return record;
  };

  const readSync = (id: string): WorkspaceCheckpointReadResult => {
    const record = records.get(id);

    if (!record) return Object.freeze({ status: 'not-found' as const });

    const authorizedIds = new Set(workspace.list().map((s) => s.id));
    const liveDocs = liveDocsByCheckpoint.get(id);
    const out: Record<DocId, EditorDocumentValue> = {};

    for (const [rawDocId, pointer] of Object.entries(record.docs)) {
      const docId = rawDocId as DocId;

      if (!authorizedIds.has(docId)) {
        return Object.freeze({ docId, status: 'not-found' as const });
      }

      const docOplog = getOplog?.(docId);

      if (docOplog && pointer.frontiers) {
        const checkedOut = docOplog.checkout(pointer.frontiers);

        if (checkedOut.status !== 'ok') {
          return Object.freeze({ docId, status: 'compacted' as const });
        }

        const actualDigest = canonicalDocumentDigest(checkedOut.document);

        if (
          !pointer.documentDigest ||
          actualDigest !== pointer.documentDigest
        ) {
          return Object.freeze({ docId, status: 'digest-mismatch' as const });
        }

        out[docId] = checkedOut.document;
      } else {
        const liveDoc = liveDocs?.[docId];

        if (liveDoc) {
          out[docId] = liveDoc;
        } else {
          return Object.freeze({ docId, status: 'not-found' as const });
        }
      }
    }

    return Object.freeze({
      checkpoint: record,
      documents: Object.freeze(out),
      status: 'ok' as const,
    });
  };

  const read: WorkspaceCheckpoints['read'] = (id) =>
    Promise.resolve(readSync(id));

  const restore: WorkspaceCheckpoints['restore'] = async (
    id,
    restoreOptions
  ) => {
    const mode: CheckpointRestoreMode = restoreOptions?.mode ?? 'rewind';
    const record = records.get(id);

    if (!record) {
      return Object.freeze({
        message: `Workspace checkpoint "${id}" was not found.`,
        status: 'not-found' as const,
      });
    }

    const checked = await read(id);

    if (checked.status !== 'ok') {
      return Object.freeze({
        ...(checked.docId ? { docId: checked.docId } : {}),
        message: `Cannot restore workspace checkpoint "${id}" (${checked.status}).`,
        status: checked.status,
      });
    }

    const origin = restoreOptions?.origin ?? 'checkpoint-restore';
    const author = restoreOptions?.author;
    const docIds = Object.keys(record.docs) as DocId[];
    const preparedChanges = new Map<
      DocId,
      {
        beforeDoc: EditorDocumentValue;
        change: DocumentChange;
        headFrontiers: Frontiers;
        oplog: CausalCheckpointOplog;
      }
    >();
    const preparedLiveDocs = new Map<DocId, EditorDocumentValue>();

    for (const docId of docIds) {
      const pointer = record.docs[docId];

      if (!pointer) continue;
      const docOplog = getOplog?.(docId);

      if (docOplog && pointer.frontiers) {
        const head = docOplog.frontiers();
        const headCheckout = docOplog.checkout(head);

        if (headCheckout.status !== 'ok') {
          return Object.freeze({
            docId,
            message: `Oplog head checkout failed for "${docId}" (${headCheckout.status}).`,
            status: 'compacted' as const,
          });
        }

        if (mode === 'selective-revert') {
          if (!docOplog.revert) {
            return Object.freeze({
              docId,
              message: `Oplog for "${docId}" does not support selective-revert.`,
              status: 'unsupported' as const,
            });
          }

          const forward = docOplog.diff(pointer.frontiers, head);

          if (forward.status !== 'ok') {
            return Object.freeze({
              docId,
              message: `Oplog diff failed for "${docId}" (${forward.status}).`,
              status: 'compacted' as const,
            });
          }

          const descendants = computeStrictCausalDescendants(
            pointer.frontiers,
            forward.added
          );

          if (descendants.length > 0) {
            const preview = docOplog.revert(
              { kind: 'opIds', opIds: descendants },
              {
                dryRun: true,
                ...(author !== undefined ? { revertAuthor: author } : {}),
                revertOrigin: origin,
              }
            );

            if (preview.status === 'preview' || preview.status === 'applied') {
              preparedChanges.set(docId, {
                beforeDoc: headCheckout.document,
                change: preview.change,
                headFrontiers: head,
                oplog: docOplog,
              });
            } else if (preview.status !== 'empty') {
              return Object.freeze({
                docId,
                message: `Selective revert blocked for "${docId}" (${preview.status}).`,
                status:
                  preview.status === 'before-shallow-root' ||
                  preview.status === 'missing-frontiers'
                    ? ('compacted' as const)
                    : ('blocked' as const),
              });
            }
          }
        } else {
          const rewind = docOplog.diff(head, pointer.frontiers);

          if (rewind.status !== 'ok') {
            return Object.freeze({
              docId,
              message: `Oplog diff failed for "${docId}" (${rewind.status}).`,
              status: 'compacted' as const,
            });
          }
          preparedChanges.set(docId, {
            beforeDoc: headCheckout.document,
            change: rewind.change,
            headFrontiers: head,
            oplog: docOplog,
          });
        }
      } else {
        if (mode === 'selective-revert') {
          return Object.freeze({
            docId,
            message: `selective-revert requires a causal LocalOplog for "${docId}".`,
            status: 'unsupported' as const,
          });
        }
        const liveDoc = checked.documents[docId];

        if (liveDoc) preparedLiveDocs.set(docId, liveDoc);
      }
    }

    const branch = workspace.branch();

    try {
      const preRestoreDocs = new Map<DocId, EditorDocumentValue>();

      for (const docId of docIds) {
        const staged = (await branch.open(docId)) as unknown as AnyEditor;

        preRestoreDocs.set(docId, staged.read.value());
        const prepared = preparedChanges.get(docId);

        try {
          if (prepared) {
            staged.update((tx) => {
              tx.changes.apply(prepared.change);
            });
          } else {
            const liveDoc = preparedLiveDocs.get(docId);

            if (liveDoc) {
              staged.update((tx) => {
                tx.value.replace(liveDoc, { records: 'replace' });
              });
            }
          }
        } catch (error) {
          return Object.freeze({
            docId,
            message:
              error instanceof Error
                ? error.message
                : `Failed to stage checkpoint restore for "${docId}".`,
            status: 'blocked' as const,
          });
        }
      }

      // Fence oplog heads before publishing so concurrent oplog writes fail closed.
      for (const [docId, prepared] of preparedChanges) {
        if (
          !frontiersEqual(prepared.oplog.frontiers(), prepared.headFrontiers)
        ) {
          return Object.freeze({
            docId,
            message: `Oplog head for "${docId}" moved concurrently before workspace restore.`,
            status: 'blocked' as const,
          });
        }
      }

      const merged = branch.merge({
        ...(author !== undefined ? { author } : {}),
        origin,
      });

      if (merged.status !== 'merged' && merged.status !== 'unchanged') {
        return Object.freeze({
          message: `Atomic workspace checkpoint restore failed (${merged.status}).`,
          status: 'blocked' as const,
        });
      }

      if (!oplogAutoSynced && merged.status === 'merged') {
        const committedOplogs: Array<{
          beforeDoc: EditorDocumentValue;
          change: DocumentChange;
          oplog: CausalCheckpointOplog;
        }> = [];

        try {
          for (const [, prepared] of preparedChanges) {
            if (prepared.oplog.commit && !prepared.change.empty) {
              prepared.oplog.commit(prepared.change, {
                ...(author !== undefined ? { author } : {}),
                origin,
              });
              committedOplogs.push(prepared);
            }
          }
        } catch (error) {
          // Roll back already-committed oplogs and live editors to prevent split-brain.
          for (const prev of committedOplogs.reverse()) {
            try {
              const inverse = prev.change.invert(prev.beforeDoc);

              prev.oplog.commit?.(inverse, {
                ...(author !== undefined ? { author } : {}),
                origin: `${origin}:rollback`,
              });
            } catch {
              // Best-effort oplog rollback.
            }
          }

          const rollbackBranch = workspace.branch();

          try {
            for (const [docId, prevDoc] of preRestoreDocs) {
              const staged = (await rollbackBranch.open(
                docId
              )) as unknown as AnyEditor;
              const prepared = preparedChanges.get(docId);

              if (prepared && !prepared.change.empty) {
                const inverse = prepared.change.invert(prevDoc);

                staged.update((tx) => {
                  tx.changes.apply(inverse);
                });
              } else {
                staged.update((tx) => {
                  tx.value.replace(prevDoc, { records: 'replace' });
                });
              }
            }
            rollbackBranch.merge({
              ...(author !== undefined ? { author } : {}),
              origin: `${origin}:rollback`,
            });
          } finally {
            rollbackBranch.destroy();
          }

          return Object.freeze({
            message:
              error instanceof Error
                ? error.message
                : 'Workspace checkpoint oplog settlement failed; rolled back.',
            status: 'blocked' as const,
          });
        }
      }

      return Object.freeze({
        checkpoint: record,
        docIds: Object.freeze(docIds),
        mode,
        status: 'restored' as const,
      });
    } finally {
      branch.destroy();
    }
  };

  return Object.freeze({
    create,
    delete: async (id) => {
      const existed = records.delete(id);

      liveDocsByCheckpoint.delete(id);
      const idx = order.indexOf(id);

      if (idx !== -1) order.splice(idx, 1);
      if (existed) {
        await removeCheckpointRecord(storage, namespace, id);
        notify();
      }

      return existed;
    },
    destroy: () => {
      unsubCohorts?.();
      listeners.clear();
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
