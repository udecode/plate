import { ContextValidationError } from '../../context';
import type { DocumentChange } from '../../core/change/document-change';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces';
import type { Frontiers } from '../../sync/wire/coordinates';
import type { DocId, Workspace } from '../types';
import { getWorkspaceHost } from '../workspace-host';
import { createCheckpointBranchController } from './checkpoints-branches';
import { compareWorkspaceSnapshots } from './checkpoints-compare';
import {
  captureCheckpointSnapshot,
  type CheckpointSnapshot,
  collectBranchBaseCheckpointIds,
  evictExcessCheckpoints,
  frontiersEqual,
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
  type CausalCheckpointOplog,
  type CheckpointRestoreMode,
  DEFAULT_MAX_CHECKPOINTS,
  DEFAULT_STORAGE_NAMESPACE,
  type NamedCheckpoint,
  type NamedCheckpointDocPointer,
  type WorkspaceCheckpointReadResult,
  type WorkspaceCheckpoints,
  type WorkspaceCheckpointsOptions,
} from './checkpoints-types';
import { createWorkspaceBranch } from './workspace-branch';

export { createDocumentCheckpoints } from './checkpoints-document';
export type {
  CausalCheckpointOplog,
  CausalCheckpointOplogEntry,
  CheckpointBranch,
  CheckpointBranchStore,
  CheckpointBranchTreeNode,
  CheckpointRestoreMode,
  CheckpointSnapshotRef,
  CreateCheckpointBranchInput,
  CreateCheckpointOptions,
  CreateWorkspaceCheckpointOptions,
  DocumentCheckpointCompareResult,
  DocumentCheckpointReadResult,
  DocumentCheckpointRestoreResult,
  DocumentCheckpoints,
  DocumentCheckpointSeed,
  DocumentCheckpointsOptions,
  ListCheckpointsOptions,
  ListWorkspaceCheckpointsOptions,
  NamedCheckpoint,
  NamedCheckpointDocPointer,
  RestoreCheckpointOptions,
  UpdateCheckpointBranchInput,
  WorkspaceCheckpointCompareOptions,
  WorkspaceCheckpointCompareResult,
  WorkspaceCheckpointDocComparison,
  WorkspaceCheckpointReadResult,
  WorkspaceCheckpointRestoreResult,
  WorkspaceCheckpoints,
  WorkspaceCheckpointSeed,
  WorkspaceCheckpointsOptions,
} from './checkpoints-types';

/**
 * Creates a multi-document named checkpoint store over a `#6` `Workspace`.
 *
 * - Records explicit `docIds` or all listed workspace documents (using
 *   `readDocument` for idle/evicted documents without hydrating live editors).
 * - Restores atomically across all scoped documents inside one `WorkspaceBranch`
 *   cohort settlement.
 * - Supports milestone bookmarks with bookmark- and branch-aware bounded eviction,
 *   arbitrary `vA <-> vB` / `vA <-> live` snapshot comparison descriptors, and
 *   persisted branch lineage pointers sharing the same `StorageAdapter` namespace.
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
  let versionWatermark = 0;
  const order: string[] = [];
  const records = new Map<string, NamedCheckpoint>();
  const pendingIds = new Set<string>();
  const liveDocsByCheckpoint = new Map<
    string,
    Map<DocId, CheckpointSnapshot>
  >();
  const touchedSinceLast = new Set<DocId>();
  const listeners = new Set<() => void>();

  const host = getWorkspaceHost(workspace);
  const unsubCohorts = host?.subscribeCohortDocIds((cohort) => {
    for (const id of cohort.modified) touchedSinceLast.add(id);
    for (const id of cohort.created) touchedSinceLast.add(id);
  });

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
        liveDocsByCheckpoint.delete(victimId);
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
          : `wscp-${seq}`;
      const explicitVersion = validatePositiveVersion(seed.version);
      const version = explicitVersion ?? versionWatermark + 1;

      versionWatermark = Math.max(versionWatermark, version);

      const docPointers: Record<DocId, NamedCheckpointDocPointer> = {};
      const liveDocs = new Map<DocId, EditorDocumentValue>();
      const sortedDocIds = (Object.keys(seed.documents) as DocId[]).sort();

      for (const docId of sortedDocIds) {
        const docValue = seed.documents[docId];

        if (!docValue) continue;
        liveDocs.set(docId, docValue);
        docPointers[docId] = Object.freeze({});
      }

      const record: NamedCheckpoint = Object.freeze({
        ...(seed.author !== undefined ? { author: seed.author } : {}),
        ...(seed.bookmarked ? { bookmarked: true } : {}),
        ...(seed.branchId !== undefined
          ? { branchId: validateNonEmptyId(seed.branchId, 'branchId') }
          : {}),
        createdAt: seed.createdAt ?? Date.now(),
        docs: Object.freeze(docPointers),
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
      if (liveDocs.size > 0) {
        liveDocsByCheckpoint.set(id, liveDocs);
      }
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
      liveDocsByCheckpoint.delete(victimId);
    }
  }

  const create: WorkspaceCheckpoints['create'] = async (
    name,
    createOptions
  ) => {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new ContextValidationError('Checkpoint name must be non-empty.');
    }

    let id: string;

    if (createOptions?.id !== undefined) {
      id = validateNonEmptyId(createOptions.id, 'Checkpoint id');
      if (records.has(id) || pendingIds.has(id)) {
        throw new ContextValidationError(
          `Workspace checkpoint "${id}" already exists.`
        );
      }
    } else {
      const now = Date.now();

      do {
        seq += 1;
        id = `wscp-${now}-${seq}`;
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

    if (
      createOptions?.parentCheckpointId !== undefined &&
      createOptions.parentCheckpointId !== null
    ) {
      validateNonEmptyId(
        createOptions.parentCheckpointId,
        'parentCheckpointId'
      );
      if (!records.has(createOptions.parentCheckpointId)) {
        throw new ContextValidationError(
          `Parent checkpoint "${createOptions.parentCheckpointId}" was not found.`
        );
      }
    }

    const createdAt = createOptions?.createdAt ?? Date.now();
    const authorizedIds = new Set(workspace.list().map((s) => s.id));

    let scopeDocIds: DocId[];
    const snapshottedTouched = new Set<DocId>(touchedSinceLast);

    if (createOptions?.docIds) {
      scopeDocIds = [
        ...new Set(createOptions.docIds.filter((d) => authorizedIds.has(d))),
      ];
    } else {
      scopeDocIds = [...authorizedIds];
    }

    scopeDocIds.sort();

    const docPointers: Record<DocId, NamedCheckpointDocPointer> = {};
    const liveDocs = new Map<DocId, CheckpointSnapshot>();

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
          documentDigest: memoizedDocumentDigest(checkedOut.document),
          frontiers: Object.freeze([...frontiers]),
        });
      } else {
        const liveEditor = workspace.doc(docId).editor();
        let docSnapshot: CheckpointSnapshot | null = null;

        if (liveEditor) {
          docSnapshot = captureCheckpointSnapshot(liveEditor.read.persisted());
        } else if (host) {
          const envelope = await host.readDocumentEnvelope(docId);

          docSnapshot = envelope ? captureCheckpointSnapshot(envelope) : null;
        } else {
          docSnapshot = await workspace.readDocument(docId);
        }

        if (docSnapshot) {
          liveDocs.set(docId, docSnapshot);
          docPointers[docId] = Object.freeze({});
        }
      }
    }

    // Re-validate lineage & assign monotonic version at the synchronous commit point.
    if (records.has(id) || pendingIds.has(id)) {
      throw new ContextValidationError(
        `Workspace checkpoint "${id}" already exists.`
      );
    }
    if (branchId !== undefined && !branchController.branchesMap.has(branchId)) {
      throw new ContextValidationError(
        `Branch "${branchId}" was deleted before checkpoint "${id}" committed.`
      );
    }

    const parentCheckpointId = resolveAutoParentCheckpointId(
      order,
      records,
      branchController.branchesMap,
      branchId,
      createOptions?.parentCheckpointId
    );
    const version = explicitVersion ?? versionWatermark + 1;

    const record: NamedCheckpoint = Object.freeze({
      ...(createOptions?.author !== undefined
        ? { author: createOptions.author }
        : {}),
      ...(createOptions?.bookmarked ? { bookmarked: true } : {}),
      ...(branchId !== undefined ? { branchId } : {}),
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
      ...(parentCheckpointId !== undefined ? { parentCheckpointId } : {}),
      version,
    });

    pendingIds.add(id);

    try {
      const persistedDocIds: DocId[] = [];

      try {
        for (const [docId, docValue] of liveDocs) {
          await persistCheckpointSnapshot(
            storage,
            namespace,
            id,
            docId,
            docValue
          );
          persistedDocIds.push(docId);
        }
        await persistCheckpointRecord(storage, namespace, record);
      } catch (error) {
        if (persistedDocIds.length > 0) {
          try {
            await removeCheckpointSnapshots(
              storage,
              namespace,
              id,
              persistedDocIds
            );
          } catch {
            // Best-effort cleanup of partially persisted snapshots.
          }
        }
        throw error;
      }

      versionWatermark = Math.max(versionWatermark, version);
      if (liveDocs.size > 0) {
        liveDocsByCheckpoint.set(id, liveDocs);
      }
      if (!records.has(id)) {
        order.push(id);
      }
      records.set(id, record);
      for (const d of scopeDocIds) {
        if (snapshottedTouched.has(d)) touchedSinceLast.delete(d);
      }
    } finally {
      pendingIds.delete(id);
    }

    await evictIfNeeded(id);
    notify();

    return record;
  };

  const resolveLiveDocSnapshot = async (
    checkpointId: string,
    docId: DocId
  ): Promise<CheckpointSnapshot | undefined> => {
    const existingMap = liveDocsByCheckpoint.get(checkpointId);
    const cached = existingMap?.get(docId);

    if (cached) return cached;
    const loaded = await loadCheckpointSnapshot(
      storage,
      namespace,
      checkpointId,
      docId
    );

    if (loaded) {
      let map = existingMap;

      if (!map) {
        map = new Map<DocId, CheckpointSnapshot>();
        liveDocsByCheckpoint.set(checkpointId, map);
      }
      map.set(docId, loaded);
    }

    return loaded;
  };

  const resolveLiveDocument = async (
    checkpointId: string,
    docId: DocId
  ): Promise<EditorDocumentValue | undefined> => {
    const snapshot = await resolveLiveDocSnapshot(checkpointId, docId);

    return snapshot ? unwrapCheckpointSnapshotDocument(snapshot) : undefined;
  };

  type ReadCheckpointDocsInternalResult =
    | Exclude<WorkspaceCheckpointReadResult, { status: 'ok' }>
    | Readonly<{
        checkpoint: NamedCheckpoint;
        documents: Readonly<Record<DocId, EditorDocumentValue>>;
        snapshots: Readonly<Record<DocId, CheckpointSnapshot>>;
        status: 'ok';
      }>;

  const readCheckpointDocs = async (
    id: string,
    readOptions?: Readonly<{ allowMissingDocs?: boolean }>
  ): Promise<ReadCheckpointDocsInternalResult> => {
    const record = records.get(id);

    if (!record) return Object.freeze({ status: 'not-found' as const });

    const allowMissingDocs = readOptions?.allowMissingDocs ?? false;
    const authorizedIds = allowMissingDocs
      ? undefined
      : new Set(workspace.list().map((s) => s.id));
    const out: Record<DocId, EditorDocumentValue> = {};
    const snapshots: Record<DocId, CheckpointSnapshot> = {};

    for (const [rawDocId, pointer] of Object.entries(record.docs)) {
      const docId = rawDocId as DocId;

      if (authorizedIds && !authorizedIds.has(docId)) {
        return Object.freeze({ docId, status: 'not-found' as const });
      }

      const docOplog = getOplog?.(docId);

      if (docOplog && pointer.frontiers) {
        const checkedOut = docOplog.checkout(pointer.frontiers);

        if (checkedOut.status !== 'ok') {
          return Object.freeze({ docId, status: 'compacted' as const });
        }

        const actualDigest = memoizedDocumentDigest(checkedOut.document);

        if (
          !pointer.documentDigest ||
          actualDigest !== pointer.documentDigest
        ) {
          return Object.freeze({
            actualDigest,
            docId,
            ...(pointer.documentDigest
              ? { expectedDigest: pointer.documentDigest }
              : {}),
            status: 'digest-mismatch' as const,
          });
        }

        out[docId] = checkedOut.document;
        snapshots[docId] = checkedOut.document;
      } else {
        const liveSnapshot = await resolveLiveDocSnapshot(id, docId);

        if (liveSnapshot) {
          out[docId] = unwrapCheckpointSnapshotDocument(liveSnapshot);
          snapshots[docId] = liveSnapshot;
        } else {
          return Object.freeze({ docId, status: 'not-found' as const });
        }
      }
    }

    return Object.freeze({
      checkpoint: record,
      documents: Object.freeze(out),
      snapshots: Object.freeze(snapshots),
      status: 'ok' as const,
    });
  };

  const read: WorkspaceCheckpoints['read'] = async (id) => {
    const result = await readCheckpointDocs(id);

    if (result.status !== 'ok') return result;

    return Object.freeze({
      checkpoint: result.checkpoint,
      documents: result.documents,
      status: 'ok' as const,
    });
  };

  const bookmark: WorkspaceCheckpoints['bookmark'] = async (id, value) => {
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

  const compare: WorkspaceCheckpoints['compare'] = (
    fromId,
    rawToId,
    compareOptions
  ) =>
    compareWorkspaceSnapshots({
      ...(compareOptions !== undefined ? { compareOptions } : {}),
      fromId,
      ...(getOplog !== undefined ? { getOplog } : {}),
      records,
      resolveLiveDocSnapshot: resolveLiveDocument,
      toId: rawToId ?? null,
      touchedSinceLast,
      workspace,
    });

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

    const checked = await readCheckpointDocs(id, { allowMissingDocs: true });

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
    const preparedLiveDocs = new Map<DocId, CheckpointSnapshot>();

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

        const plan = planCheckpointOplogRestore(
          docOplog,
          pointer.frontiers,
          head,
          mode,
          { author, docLabel: docId, origin }
        );

        if (plan.status === 'apply') {
          preparedChanges.set(docId, {
            beforeDoc: headCheckout.document,
            change: plan.change,
            headFrontiers: head,
            oplog: docOplog,
          });
        } else if (plan.status !== 'empty') {
          return Object.freeze({
            docId,
            message: plan.message,
            status: plan.status,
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
        const liveSnapshot = checked.snapshots[docId];

        if (!liveSnapshot) {
          return Object.freeze({
            docId,
            message: `Cannot restore workspace checkpoint "${id}" (not-found).`,
            status: 'not-found' as const,
          });
        }
        preparedLiveDocs.set(docId, liveSnapshot);
      }
    }

    const existingIds = new Set(workspace.list().map((s) => s.id));
    const branch = createWorkspaceBranch(workspace);

    try {
      const preRestoreDocs = new Map<DocId, EditorDocumentValue>();
      const recreatedDocIds = new Set<DocId>();

      for (const docId of docIds) {
        const prepared = preparedChanges.get(docId);

        try {
          if (!existingIds.has(docId)) {
            if (prepared) {
              const staged = branch.create({
                id: docId,
                initialValue: prepared.beforeDoc,
              }) as unknown as AnyEditor;

              recreatedDocIds.add(docId);
              staged.update((tx) => {
                tx.changes.apply(prepared.change);
              });
            } else {
              const liveDoc = preparedLiveDocs.get(docId);

              if (liveDoc) {
                branch.create({ id: docId, initialValue: liveDoc });
                recreatedDocIds.add(docId);
              }
            }
            continue;
          }

          const staged = (await branch.open(docId)) as unknown as AnyEditor;

          preRestoreDocs.set(docId, staged.read.value());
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

          const rollbackBranch = createWorkspaceBranch(workspace);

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
            for (const docId of recreatedDocIds) {
              rollbackBranch.delete(docId);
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

  const list: WorkspaceCheckpoints['list'] = (listOptions) => {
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
      if (
        listOptions?.docId !== undefined &&
        !(listOptions.docId in rec.docs)
      ) {
        continue;
      }
      items.push(rec);
    }

    return Object.freeze(items);
  };

  return Object.freeze({
    bookmark,
    branches: branchController.store,
    compare,
    create,
    delete: async (id) => {
      const existing = records.get(id);

      if (!existing) return false;

      await removeCheckpointRecord(storage, namespace, id);
      records.delete(id);
      liveDocsByCheckpoint.delete(id);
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
    destroy: () => {
      unsubCohorts?.();
      listeners.clear();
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
          liveDocsByCheckpoint.delete(record.id);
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
          liveDocsByCheckpoint.delete(record.id);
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
