import { createBranch } from '../core/branch';
import type { DocumentChange } from '../core/change/document-change';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type {
  EditorBranch,
  EditorBranchCheckpoint,
  EditorBranchDiff,
} from '../interfaces/branch';
import type {
  Editor,
  EditorDocumentValue,
  ValueOf,
} from '../interfaces/editor';
import type { EditorIndex } from '../interfaces/index-engine';
import type { WorkspaceCohortBridge } from './coordinated-cohort';
import { assertClosedWorkspaceOptions, WorkspaceError } from './errors';
import type { WorkspaceGraphStore } from './graph';
import { createEphemeralWorkspaceIndexReader } from './index-engine';
import { createDocSummaryIndex, normalizeDocSummary } from './projection';
import type { WorkspacePersistenceRuntime } from './storage-cohort';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocId,
  DocProjectionSpec,
  DocSummary,
  DocSummaryInput,
  StagedDoc,
  WorkspaceBranch,
  WorkspaceBranchCheckpoint,
  WorkspaceBranchConflict,
  WorkspaceDelta,
  WorkspaceDocDelta,
  WorkspaceOpenOptions,
  WorkspaceSubmitCreateEntry,
  WorkspaceSubmitReceipt,
  WorkspaceWireClientMessage,
} from './types';
import { isValidDocId, resolveDocIdInput } from './url';
import { executeWorkspaceBranchMerge } from './workspace-branch-merge';
import {
  CREATE_DOC_ALLOWED_KEYS,
  createConfinedStagedDoc,
  type InternalHandle,
  mergeSummaryMeta,
  type PreparedWorkspaceDispatch,
  REBASE_ALLOWED_KEYS,
} from './workspace-helpers';
import type {
  WorkspaceInternalMergeOptions,
  WorkspaceRecordedCohort,
} from './workspace-host';

export type WorkspaceBranchDeps<TEditor extends EditorRuntimeCarrier> =
  Readonly<{
    assertAlive: () => void;
    bindHydratedEditor: (
      entry: InternalHandle<TEditor>,
      editor: TEditor,
      optionsParam: Readonly<{
        emitCommit: boolean;
        notify?: boolean;
        overrideSummary?: DocSummary;
        serverVersion?: number;
      }>
    ) => void;
    cohortDocIdListeners: Set<
      (
        event: Readonly<{
          created: readonly DocId[];
          deleted: readonly DocId[];
          modified: readonly DocId[];
        }>
      ) => void
    >;
    cohortListeners: Set<(cohort: WorkspaceRecordedCohort) => void>;
    commitWorkspaceState: (params: {
      added?: readonly DocId[];
      author?: string;
      captureDeletes?: ReadonlyMap<
        DocId,
        (doc: EditorDocumentValue | null) => void
      >;
      origin?: string;
      persistDocs?: readonly DocId[];
      removed?: readonly DocId[];
      revoked?: readonly DocId[];
      skipPersistence?: boolean;
      txid?: string;
      updated?: readonly DocId[];
    }) => PreparedWorkspaceDispatch | null;
    computeSummaryFromEditor: (
      entry: InternalHandle<TEditor>,
      editor: TEditor
    ) => DocSummary;
    coveringShapes: Map<DocId, Set<string>>;
    dispatchWorkspaceCommit: (
      prepared: PreparedWorkspaceDispatch | null
    ) => void;
    dispatchWorkspaceDelta: (delta: WorkspaceDelta | null) => void;
    enqueuePersistenceCohort: (
      upsertIds: Iterable<DocId>,
      deleteIds: readonly DocId[],
      expectedDocHashes?: ReadonlyMap<DocId, string>,
      captureDeletes?: ReadonlyMap<
        DocId,
        (doc: EditorDocumentValue | null) => void
      >
    ) => void;
    enqueueSubmit: (params: {
      creates?: readonly WorkspaceSubmitCreateEntry[];
      deleteWasReady?: ReadonlyMap<DocId, boolean>;
      deletes?: readonly DocId[];
      docs?: Array<{ change: DocumentChange; docId: DocId }>;
      onRefused?: (
        receipt: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>
      ) => void;
    }) => void;
    ensureHandleEntry: (id: DocId) => InternalHandle<TEditor>;
    flushHandleNotifications: (
      entries: Iterable<InternalHandle<TEditor>>
    ) => void;
    getActiveInternalMerge: () => WorkspaceInternalMergeOptions | null;
    getCohortBridge: () => WorkspaceCohortBridge | null;
    getTransportConn: () => Readonly<{
      close: () => void;
      send: (message: WorkspaceWireClientMessage) => void;
    }> | null;
    getWorkspaceRevision: () => number;
    graph: WorkspaceGraphStore;
    handles: Map<DocId, InternalHandle<TEditor>>;
    invalidateSkeletonViewsForDoc: (docId: DocId) => void;
    isCommitting: () => boolean;
    isTrackedByUndoManager: (
      author: string | undefined,
      origin: string | undefined,
      docIds: readonly DocId[]
    ) => boolean;
    lruOrder: Set<DocId>;
    mintCohortTxId: () => string;
    mintDocId: () => DocId;
    mintDocIncarnation: () => number;
    openSingleDoc: (
      id: DocId,
      openOptions?: WorkspaceOpenOptions
    ) => Promise<DocHandle<TEditor>>;
    options: CreateWorkspaceOptions<TEditor>;
    persistence: WorkspacePersistenceRuntime | undefined;
    prepareWorkspaceDelta: (
      entries: readonly WorkspaceDocDelta[],
      meta?: Readonly<{ author?: string; origin?: string; txid?: string }>
    ) => WorkspaceDelta | null;
    projection: DocProjectionSpec;
    sendWire: (message: WorkspaceWireClientMessage) => void;
    setCommitting: (value: boolean) => void;
    teardownDeletedHandle: (
      entry: InternalHandle<TEditor>,
      options?: Readonly<{ notify?: boolean; sendDocClose?: boolean }>
    ) => void;
    updateHandleSnapshotOnly: (entry: InternalHandle<TEditor>) => void;
  }>;

export type WorkspaceBranchForkRecord<TEditor extends EditorRuntimeCarrier> = {
  baseEditorRef: TEditor;
  baseRevision: string;
  branch: EditorBranch<TEditor>;
  handleEntry: InternalHandle<TEditor>;
  releasePin: () => void;
  stagedDoc: StagedDoc<TEditor>;
  stopBranchSub: () => void;
  summaryIndex: EditorIndex<DocSummaryInput>;
};

export type WorkspaceBranchCreatedRecord<TEditor extends EditorRuntimeCarrier> =
  {
    baseSummaryMeta?: DocSummaryInput;
    editor: EditorBranch<TEditor>;
    id: DocId;
    stagedDoc: StagedDoc<TEditor>;
    stopBranchSub: () => void;
    summaryIndex: EditorIndex<DocSummaryInput>;
  };

export type WorkspaceBranchMergeContext<TEditor extends EditorRuntimeCarrier> =
  Readonly<{
    branchApi: WorkspaceBranch<TEditor>;
    bumpBranchVersion: () => void;
    created: Map<DocId, WorkspaceBranchCreatedRecord<TEditor>>;
    deleted: Map<DocId, string>;
    deps: WorkspaceBranchDeps<TEditor>;
    destroyBranchEditor: (branch: EditorBranch<TEditor>) => void;
    forks: Map<DocId, WorkspaceBranchForkRecord<TEditor>>;
    isBranchClosed: () => boolean;
    setBranchClosed: (value: boolean) => void;
    stashedCreated: Set<WorkspaceBranchCreatedRecord<TEditor>>;
    stashedForks: Set<WorkspaceBranchForkRecord<TEditor>>;
  }>;

export const createWorkspaceBranchFactory = <
  TEditor extends EditorRuntimeCarrier,
>(
  deps: WorkspaceBranchDeps<TEditor>
): (() => WorkspaceBranch<TEditor>) => {
  const {
    assertAlive,
    ensureHandleEntry,
    getWorkspaceRevision,
    graph,
    handles,
    mintDocId,
    openSingleDoc,
    options,
    projection,
  } = deps;

  const createWorkspaceBranch = (): WorkspaceBranch<TEditor> => {
    assertAlive();

    type ForkRecord = WorkspaceBranchForkRecord<TEditor>;
    type CreatedRecord = WorkspaceBranchCreatedRecord<TEditor>;

    type BranchCheckpointPayload = Readonly<{
      createdSnapshots: ReadonlyMap<
        DocId,
        Readonly<{
          baseSummaryMeta?: DocSummaryInput;
          checkpoint: EditorBranchCheckpoint<ValueOf<TEditor>>;
          record: CreatedRecord;
        }>
      >;
      deletedEntries: ReadonlyMap<DocId, string>;
      forkCheckpoints: ReadonlyMap<
        DocId,
        Readonly<{
          baseEditorRef: TEditor;
          checkpoint: EditorBranchCheckpoint<ValueOf<TEditor>>;
          handleEntry: InternalHandle<TEditor>;
          record: ForkRecord;
        }>
      >;
    }>;

    const destroyBranchEditor = (branch: EditorBranch<TEditor>): void => {
      (branch as unknown as Editor).destroy();
    };

    const forks = new Map<DocId, ForkRecord>();
    const stashedForks = new Set<ForkRecord>();
    const created = new Map<DocId, CreatedRecord>();
    const stashedCreated = new Set<CreatedRecord>();
    const deleted = new Map<DocId, string>();
    const checkpoints = new WeakMap<
      WorkspaceBranchCheckpoint,
      BranchCheckpointPayload
    >();
    let branchClosed = false;
    let branchVersion = 0;
    let cachedStagedGraph: {
      branchVersion: number;
      graph: WorkspaceGraphStore;
      workspaceRevision: number;
    } | null = null;

    const bumpBranchVersion = (): void => {
      branchVersion += 1;
      cachedStagedGraph = null;
    };

    const assertBranchOpen = (): void => {
      assertAlive();
      if (branchClosed) {
        throw new WorkspaceError(
          'branch-closed',
          'WorkspaceBranch has been destroyed.'
        );
      }
    };

    const buildStagedGraph = (): WorkspaceGraphStore => {
      if (
        cachedStagedGraph !== null &&
        cachedStagedGraph.workspaceRevision === getWorkspaceRevision() &&
        cachedStagedGraph.branchVersion === branchVersion
      ) {
        return cachedStagedGraph.graph;
      }

      const staged = graph.clone();
      const upserts: DocSummary[] = [];
      const deletes: DocId[] = [...deleted.keys()];

      for (const [docId, fork] of forks) {
        if (deleted.has(docId)) continue;
        const projected = (fork.branch as unknown as Editor).read.index(
          fork.summaryIndex
        );
        const merged = mergeSummaryMeta(
          projected,
          fork.handleEntry.baseSummaryMeta
        );
        const rev = (fork.handleEntry.summary?.summaryRevision ?? 0) + 1;

        upserts.push(normalizeDocSummary(docId, merged, rev));
      }

      for (const [docId, rec] of created) {
        if (deleted.has(docId)) continue;
        const projected = (rec.editor as unknown as Editor).read.index(
          rec.summaryIndex
        );
        const merged = mergeSummaryMeta(projected, rec.baseSummaryMeta);

        upserts.push(normalizeDocSummary(docId, merged, 1));
      }

      staged.applyBatch(upserts, deletes);
      cachedStagedGraph = {
        branchVersion,
        graph: staged,
        workspaceRevision: getWorkspaceRevision(),
      };

      return staged;
    };

    const forkReadyHandle = (
      entry: InternalHandle<TEditor>
    ): StagedDoc<TEditor> => {
      if (deleted.has(entry.id)) {
        throw new WorkspaceError(
          'doc-not-found',
          `Document "${entry.id}" is marked deleted in this branch.`,
          { docId: entry.id }
        );
      }

      const existingFork = forks.get(entry.id);

      if (existingFork) return existingFork.stagedDoc;

      if (entry.status !== 'ready' || entry.editor === null) {
        throw new WorkspaceError(
          entry.status === 'unavailable' ? 'doc-unavailable' : 'doc-not-ready',
          `Document "${entry.id}" is not hydrated (status: ${entry.status}). Call await branch.open("${entry.id}") first.`,
          { docId: entry.id }
        );
      }

      const releasePin = entry.handle.retain();
      const liveEditor = entry.editor;
      let docBranch: EditorBranch<TEditor>;

      try {
        docBranch = createBranch(
          liveEditor as unknown as Editor
        ) as unknown as EditorBranch<TEditor>;
      } catch (error) {
        releasePin();
        throw error;
      }
      const stagedDoc = createConfinedStagedDoc(docBranch);
      const stopBranchSub = (docBranch as unknown as Editor).subscribeCommit(
        () => {
          bumpBranchVersion();
        }
      );

      forks.set(entry.id, {
        baseEditorRef: liveEditor,
        baseRevision: (liveEditor as unknown as Editor).read.revision(),
        branch: docBranch,
        handleEntry: entry,
        releasePin,
        stagedDoc,
        stopBranchSub,
        summaryIndex: createDocSummaryIndex(entry.id, projection),
      });
      bumpBranchVersion();

      return stagedDoc;
    };

    const stagedGraphReader = Object.freeze({
      backlinks: (
        id: DocId,
        opts?: Readonly<{ kind?: 'embed' | 'link' | 'relation' }>
      ) => {
        assertBranchOpen();

        return buildStagedGraph().backlinks(id, opts);
      },
      hasCycle: (
        fromId: DocId,
        opts?: Readonly<{
          kind?: 'embed' | 'link' | 'relation';
          maxDepth?: number;
        }>
      ) => {
        assertBranchOpen();

        return buildStagedGraph().hasCycle(fromId, opts);
      },
      outgoing: (
        id: DocId,
        opts?: Readonly<{ kind?: 'embed' | 'link' | 'relation' }>
      ) => {
        assertBranchOpen();

        return buildStagedGraph().outgoing(id, opts);
      },
      reachable: (
        fromId: DocId,
        opts?: Readonly<{
          direction?: 'incoming' | 'outgoing';
          kind?: 'embed' | 'link' | 'relation';
          maxDepth?: number;
        }>
      ) => {
        assertBranchOpen();

        return buildStagedGraph().reachable(fromId, opts);
      },
      resolveAlias: (target: string) => {
        assertBranchOpen();

        return buildStagedGraph().resolveAlias(target);
      },
      unresolved: (fromId?: DocId) => {
        assertBranchOpen();

        return buildStagedGraph().unresolved(fromId);
      },
      wouldCreateCycle: (
        fromId: DocId,
        toId: DocId,
        opts?: Readonly<{
          kind?: 'embed' | 'link' | 'relation';
          maxDepth?: number;
        }>
      ) => {
        assertBranchOpen();

        return buildStagedGraph().wouldCreateCycle(fromId, toId, opts);
      },
    });

    const branchApi: WorkspaceBranch<TEditor> = Object.freeze({
      checkpoint: () => {
        assertBranchOpen();
        const forkCheckpoints = new Map<
          DocId,
          Readonly<{
            baseEditorRef: TEditor;
            checkpoint: EditorBranchCheckpoint<ValueOf<TEditor>>;
            handleEntry: InternalHandle<TEditor>;
            record: ForkRecord;
          }>
        >();

        for (const [docId, fork] of forks) {
          forkCheckpoints.set(docId, {
            baseEditorRef: fork.baseEditorRef,
            checkpoint: fork.branch.checkpoint(),
            handleEntry: fork.handleEntry,
            record: fork,
          });
        }
        const createdSnapshots = new Map<
          DocId,
          Readonly<{
            baseSummaryMeta?: DocSummaryInput;
            checkpoint: EditorBranchCheckpoint<ValueOf<TEditor>>;
            record: CreatedRecord;
          }>
        >();

        for (const [docId, rec] of created) {
          createdSnapshots.set(docId, {
            baseSummaryMeta: rec.baseSummaryMeta,
            checkpoint: rec.editor.checkpoint(),
            record: rec,
          });
        }
        const handle = Object.freeze({
          createdCount: created.size,
          deletedCount: deleted.size,
          modifiedCount: forks.size,
        }) as WorkspaceBranchCheckpoint;

        checkpoints.set(handle, {
          createdSnapshots,
          deletedEntries: new Map(deleted),
          forkCheckpoints,
        });

        return handle;
      },
      create: (createOpts) => {
        assertBranchOpen();
        assertClosedWorkspaceOptions(
          createOpts,
          CREATE_DOC_ALLOWED_KEYS,
          'WorkspaceBranch.create'
        );
        const docId = createOpts?.id ?? mintDocId();

        if (!isValidDocId(docId)) {
          throw new WorkspaceError(
            'invalid-doc-id',
            `Invalid workspace document ID: "${String(docId)}".`
          );
        }
        if (
          created.has(docId) ||
          (handles.has(docId) && !deleted.has(docId) && graph.hasSummary(docId))
        ) {
          throw new WorkspaceError(
            'doc-exists',
            `Document "${docId}" already exists.`,
            { docId }
          );
        }
        deleted.delete(docId);

        const initialSummary = createOpts?.summary
          ? normalizeDocSummary(docId, createOpts.summary, 1)
          : undefined;
        const rawEditor = options.createEditor({
          docId,
          initialValue: createOpts?.initialValue,
          summary: initialSummary,
        });
        const branchEditor = createBranch(
          rawEditor as unknown as Editor
        ) as unknown as EditorBranch<TEditor>;

        // Destroy temporary seed editor; branchEditor holds its own copy-on-write state.
        (rawEditor as unknown as Editor).destroy();

        const stagedDoc = createConfinedStagedDoc(branchEditor);
        const stopBranchSub = (
          branchEditor as unknown as Editor
        ).subscribeCommit(() => {
          bumpBranchVersion();
        });

        created.set(docId, {
          baseSummaryMeta: createOpts?.summary,
          editor: branchEditor,
          id: docId,
          stagedDoc,
          stopBranchSub,
          summaryIndex: createDocSummaryIndex(docId, projection),
        });
        bumpBranchVersion();

        return Object.freeze({ doc: stagedDoc, id: docId });
      },
      delete: (idOrUrl) => {
        assertBranchOpen();
        const id = resolveDocIdInput(idOrUrl);

        const createdRec = created.get(id);

        if (createdRec) {
          created.delete(id);
          // Stash instead of destroying so `restore(checkpoint)` can revive the exact EditorBranch.
          stashedCreated.add(createdRec);
          bumpBranchVersion();

          return;
        }
        const entry = handles.get(id);

        if (!entry || (!graph.hasSummary(id) && entry.status !== 'ready')) {
          throw new WorkspaceError(
            'doc-not-found',
            `Document "${id}" does not exist.`,
            { docId: id }
          );
        }
        const existingFork = forks.get(id);

        if (existingFork) {
          forks.delete(id);
          stashedForks.add(existingFork);
        }
        const baseRev =
          entry.status === 'ready' && entry.editor !== null
            ? (entry.editor as unknown as Editor).read.revision()
            : `summary:${entry.summary?.summaryRevision ?? 0}`;

        deleted.set(id, baseRev);
        bumpBranchVersion();
      },
      destroy: () => {
        if (branchClosed) return;
        branchClosed = true;
        cachedStagedGraph = null;
        const allForks = new Set<ForkRecord>([
          ...forks.values(),
          ...stashedForks,
        ]);

        for (const fork of allForks) {
          fork.stopBranchSub();
          try {
            destroyBranchEditor(fork.branch);
          } catch {
            // Ignore teardown errors.
          }
          fork.releasePin();
        }
        forks.clear();
        stashedForks.clear();
        const allCreated = new Set<CreatedRecord>([
          ...created.values(),
          ...stashedCreated,
        ]);

        for (const rec of allCreated) {
          rec.stopBranchSub();
          try {
            destroyBranchEditor(rec.editor);
          } catch {
            // Ignore teardown errors.
          }
        }
        created.clear();
        stashedCreated.clear();
        deleted.clear();
      },
      diff: () => {
        assertBranchOpen();
        const modified = new Map<DocId, EditorBranchDiff>();
        let parentChanged = false;

        for (const [docId, fork] of forks) {
          if (deleted.has(docId)) continue;
          const d = fork.branch.diff();

          if (d.parentChanged) parentChanged = true;
          if (!d.empty) {
            modified.set(docId, d);
          }
        }

        const createdIds = Object.freeze([...created.keys()]);
        const deletedIds = Object.freeze([...deleted.keys()]);

        return Object.freeze({
          created: createdIds,
          deleted: deletedIds,
          empty:
            createdIds.length === 0 &&
            deletedIds.length === 0 &&
            modified.size === 0,
          modified,
          parentChanged,
        });
      },
      doc: (idOrUrl) => {
        assertBranchOpen();
        const id = resolveDocIdInput(idOrUrl);
        const createdRec = created.get(id);

        if (createdRec) return createdRec.stagedDoc;

        const entry = ensureHandleEntry(id);

        return forkReadyHandle(entry);
      },
      graph: stagedGraphReader,
      merge: (mergeOpts) =>
        executeWorkspaceBranchMerge(
          {
            branchApi,
            bumpBranchVersion,
            created,
            deleted,
            deps,
            destroyBranchEditor,
            forks,
            isBranchClosed: () => branchClosed,
            setBranchClosed: (value) => {
              branchClosed = value;
            },
            stashedCreated,
            stashedForks,
          },
          mergeOpts
        ),
      open: async (idOrUrl, openOpts) => {
        assertBranchOpen();
        const id = resolveDocIdInput(idOrUrl);
        const createdRec = created.get(id);

        if (createdRec) return createdRec.stagedDoc;

        await openSingleDoc(id, { signal: openOpts?.signal });
        assertBranchOpen();
        const entry = ensureHandleEntry(id);

        return forkReadyHandle(entry);
      },
      readIndex: ((handle: object, key?: string | number) => {
        assertBranchOpen();
        const stagedGraph = buildStagedGraph();
        const ephemeral = createEphemeralWorkspaceIndexReader(stagedGraph);

        return (ephemeral as (h: object, k?: string | number) => unknown)(
          handle,
          key
        );
      }) as WorkspaceBranch<TEditor>['readIndex'],
      rebase: (rebaseOpts) => {
        assertClosedWorkspaceOptions(
          rebaseOpts,
          REBASE_ALLOWED_KEYS,
          'WorkspaceBranch.rebase'
        );
        if (branchClosed) {
          return Object.freeze({
            message: 'WorkspaceBranch has been destroyed.',
            reason: 'branch-closed',
            status: 'blocked',
          });
        }

        const strategy = rebaseOpts?.strategy ?? 'abort';
        const conflicts: WorkspaceBranchConflict[] = [];
        const toRebase: ForkRecord[] = [];

        // Phase 1: dry-run rebase every forked doc first so conflicts never half-rebase.
        for (const [docId, fork] of forks) {
          if (deleted.has(docId)) continue;
          const dryRes = fork.branch.rebase({
            dryRun: true,
            resolutions: rebaseOpts?.resolutions?.[docId],
            strategy,
          });

          if (dryRes.status === 'conflict') {
            conflicts.push(
              Object.freeze({
                conflicts: dryRes.conflicts,
                docId,
                kind: 'doc-conflict',
              })
            );
          } else if (dryRes.status === 'blocked') {
            return Object.freeze({
              docId,
              message: dryRes.message,
              reason: dryRes.reason,
              status: 'blocked',
            });
          } else if (dryRes.status === 'rebased') {
            toRebase.push(fork);
          }
        }

        if (conflicts.length > 0) {
          return Object.freeze({
            conflicts: Object.freeze(conflicts) as readonly [
              WorkspaceBranchConflict,
              ...WorkspaceBranchConflict[],
            ],
            status: 'conflict',
          });
        }

        if (toRebase.length === 0) {
          return Object.freeze({
            rebased: Object.freeze([]),
            status: 'unchanged',
          });
        }

        const rebasedIds = Object.freeze(
          toRebase.map((fork) => fork.handleEntry.id)
        );

        if (rebaseOpts?.dryRun) {
          return Object.freeze({
            rebased: rebasedIds,
            status: 'rebased',
          });
        }

        for (const fork of toRebase) {
          const docId = fork.handleEntry.id;

          fork.branch.rebase({
            resolutions: rebaseOpts?.resolutions?.[docId],
            strategy,
          });
        }
        bumpBranchVersion();

        return Object.freeze({
          rebased: rebasedIds,
          status: 'rebased',
        });
      },
      restore: (checkpoint) => {
        assertBranchOpen();
        const payload = checkpoints.get(checkpoint);

        if (!payload) {
          throw new WorkspaceError(
            'branch-closed',
            'Invalid or foreign WorkspaceBranchCheckpoint.'
          );
        }

        deleted.clear();
        for (const [docId, baseRev] of payload.deletedEntries) {
          deleted.set(docId, baseRev);
        }

        for (const [docId, fork] of [...forks.entries()]) {
          const saved = payload.forkCheckpoints.get(docId);

          if (!saved || saved.record !== fork) {
            forks.delete(docId);
            stashedForks.add(fork);
          }
        }
        for (const [docId, saved] of payload.forkCheckpoints) {
          stashedForks.delete(saved.record);
          saved.record.branch.restore(saved.checkpoint);
          forks.set(docId, saved.record);
        }

        for (const [docId, rec] of [...created.entries()]) {
          const saved = payload.createdSnapshots.get(docId);

          if (!saved || saved.record !== rec) {
            created.delete(docId);
            stashedCreated.add(rec);
          }
        }
        for (const [docId, saved] of payload.createdSnapshots) {
          stashedCreated.delete(saved.record);
          saved.record.editor.restore(saved.checkpoint);
          created.set(docId, saved.record);
        }
        bumpBranchVersion();
      },
    });

    return branchApi;
  };

  return createWorkspaceBranch;
};
