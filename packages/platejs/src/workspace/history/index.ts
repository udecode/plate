import {
  cloneValue,
  type DocumentValue,
  type Editor,
  persistedGet,
  sameValue,
  childrenGet,
  valueGet,
  valueReplace,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { createEditorInternal } from '../../core/editor-create';
import type {
  DocUrl,
  Workspace,
  WorkspaceCreateDocOptions,
  WorkspaceGraphReader,
  WorkspaceIndexReader,
} from '../client';
import type { DocId } from '../types';

/** Staged document editor handle owned by an isolated workspace branch. */
export type StagedDoc<TEditor = Editor> = TEditor;

/** Base, head, and parent change summary for a single branched document. */
export interface WorkspaceBranchDocDiff {
  readonly base: DocumentValue;
  readonly changed: boolean;
  readonly empty: boolean;
  readonly head: DocumentValue;
  readonly parentChanged: boolean;
}

/** Document conflict reported when merging or rebasing a workspace branch. */
export type WorkspaceBranchConflict =
  | Readonly<{
      conflicts: readonly unknown[];
      docId: DocId;
      kind: 'doc-conflict';
    }>
  | Readonly<{
      docId: DocId;
      kind: 'doc-deleted-conflict';
      reason: string;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'doc-exists';
      reason: string;
    }>;

/** Reason code explaining why a branch merge or rebase was blocked. */
export type WorkspaceBranchBlockedReason =
  | 'branch-closed'
  | 'doc-unavailable'
  | 'reentrant-commit'
  | 'remote-refused'
  | 'validation-failed';

/** Options controlling strategy, validation, metadata, and dry-run behavior during branch merge. */
export interface WorkspaceBranchMergeOptions<TEditor = Editor> {
  readonly author?: string;
  readonly dryRun?: boolean;
  readonly origin?: string;
  readonly resolutions?: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly strategy?: 'abort' | 'branch' | 'parent';
  readonly txid?: string;
  readonly validate?: (
    staged: WorkspaceBranch<TEditor>
  ) => Readonly<{ message?: string; ok: boolean }>;
}

/** Options controlling conflict strategy and dry-run behavior during branch rebase. */
export interface WorkspaceBranchRebaseOptions {
  readonly dryRun?: boolean;
  readonly resolutions?: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly strategy?: 'abort' | 'branch' | 'parent';
}

/** Outcome returned after merging a workspace branch into its parent workspace. */
export type WorkspaceBranchMergeResult =
  | Readonly<{
      created: readonly DocId[];
      deleted: readonly DocId[];
      modified: readonly DocId[];
      status: 'merged';
    }>
  | Readonly<{ status: 'unchanged' }>
  | Readonly<{
      conflicts: readonly [
        WorkspaceBranchConflict,
        ...WorkspaceBranchConflict[],
      ];
      status: 'conflict';
    }>
  | Readonly<{
      docId?: DocId;
      message: string;
      reason: WorkspaceBranchBlockedReason;
      status: 'blocked';
    }>;

/** Outcome returned after rebasing a workspace branch onto updated parent documents. */
export type WorkspaceBranchRebaseResult =
  | Readonly<{
      rebased: readonly DocId[];
      status: 'rebased' | 'unchanged';
    }>
  | Readonly<{
      conflicts: readonly [
        WorkspaceBranchConflict,
        ...WorkspaceBranchConflict[],
      ];
      status: 'conflict';
    }>
  | Readonly<{
      docId?: DocId;
      message: string;
      reason: WorkspaceBranchBlockedReason;
      status: 'blocked';
    }>;

/** Aggregate diff listing created, modified, and deleted documents on a branch. */
export interface WorkspaceBranchDiff {
  readonly created: readonly DocId[];
  readonly deleted: readonly DocId[];
  readonly empty: boolean;
  readonly modified: ReadonlyMap<DocId, WorkspaceBranchDocDiff>;
  readonly parentChanged: boolean;
}

/** Lightweight checkpoint capturing staged document counts for branch rollback. */
export interface WorkspaceBranchCheckpoint {
  readonly createdCount: number;
  readonly deletedCount: number;
  readonly modifiedCount: number;
}

/** Isolated staging branch over a workspace supporting diff, rebase, and atomic merge. */
export interface WorkspaceBranch<TEditor = Editor> {
  readonly baseDocs?: Readonly<Record<string, DocumentValue>>;
  readonly checkpoint: () => WorkspaceBranchCheckpoint;
  readonly create: (
    options?: WorkspaceCreateDocOptions
  ) => Readonly<{ doc: StagedDoc<TEditor>; id: DocId }>;
  readonly delete: (idOrUrl: DocId | DocUrl) => void;
  readonly destroy: () => void;
  readonly diff: () => WorkspaceBranchDiff;
  readonly doc: (idOrUrl: DocId | DocUrl) => StagedDoc<TEditor>;
  readonly docs?: Record<string, DocumentValue>;
  readonly graph: WorkspaceGraphReader;
  readonly id?: string;
  readonly merge: (
    options?: WorkspaceBranchMergeOptions<TEditor>
  ) => WorkspaceBranchMergeResult;
  readonly mergeInto?: (target: Record<string, DocumentValue>) => {
    readonly conflicts: readonly string[];
    readonly mergedDocs: Readonly<Record<string, DocumentValue>>;
    readonly ok: boolean;
  };
  readonly open: (
    idOrUrl: DocId | DocUrl,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<StagedDoc<TEditor>>;
  readonly readIndex: WorkspaceIndexReader;
  readonly rebase: (
    options?: WorkspaceBranchRebaseOptions
  ) => WorkspaceBranchRebaseResult;
  readonly restore: (checkpoint: WorkspaceBranchCheckpoint) => void;
}

/** Creates an isolated staging branch attached to a live `Workspace`. */
export function createWorkspaceBranch<TEditor = Editor>(
  workspace: Workspace<TEditor>
): WorkspaceBranch<TEditor>;
/** Creates a standalone staging branch initialized from an ID and base document map. */
export function createWorkspaceBranch(
  id: string,
  baseDocs: Readonly<Record<string, DocumentValue>>
): WorkspaceBranch;
export function createWorkspaceBranch<TEditor = Editor>(
  workspaceOrId: Workspace<TEditor> | string,
  baseDocs?: Readonly<Record<string, DocumentValue>>
): WorkspaceBranch<TEditor> {
  const isWorkspace = typeof workspaceOrId !== 'string';
  const workspace = isWorkspace ? workspaceOrId : undefined;
  const clonedBase = baseDocs ? cloneValue(baseDocs) : {};
  const docs = cloneValue(clonedBase) as Record<string, DocumentValue>;
  const createdIds = new Set<DocId>();
  const deletedIds = new Set<DocId>();
  const stagedEditors = new Map<DocId, TEditor>();
  const baseSnapshots = new Map<DocId, DocumentValue>();

  const toDocId = (idOrUrl: DocId | DocUrl): DocId =>
    String(idOrUrl)
      .replace(/^(?:doc:\/\/|plate:\/\/doc\/)/, '')
      .split(/[?#]/)[0] as DocId;

  const emptyDoc = (): DocumentValue => ({
    children: [{ children: [{ text: '' }], type: 'p' }],
  });

  const readLiveParentDoc = (docId: DocId): DocumentValue | null => {
    if (workspace) {
      const parentEd = workspace
        .doc(docId)
        .editor() as unknown as Editor | null;
      if (parentEd) return valueGet(parentEd);
      const stored = workspace.getDocument(docId);
      if (stored) return stored;
    }
    return docs[docId] ?? null;
  };

  const spawnIsolatedEditor = (
    docId: DocId,
    explicitInitial?: DocumentValue
  ): TEditor => {
    const parentEd = workspace
      ? (workspace.doc(docId).editor() as unknown as Editor | null)
      : null;
    const rawInitial =
      explicitInitial ?? readLiveParentDoc(docId) ?? emptyDoc();
    const clonedInitial = cloneValue(rawInitial);
    if (!createdIds.has(docId) && !baseSnapshots.has(docId)) {
      baseSnapshots.set(docId, cloneValue(clonedInitial));
    }
    const plugins = parentEd ? parentEd.state.plugins.rawPlugins : [];
    const readIds = (ed: Editor | null) =>
      ed ? EDITOR_INTERNALS.get(ed)?.idService : undefined;
    const idService =
      readIds(parentEd) ??
      (workspace
        ? Object.keys(clonedBase)
            .map((id) =>
              readIds(
                workspace.doc(id as DocId).editor() as unknown as Editor | null
              )
            )
            .find(Boolean)
        : undefined);
    const isolated = createEditorInternal(
      {
        initialValue: cloneValue(clonedInitial),
        plugins,
      },
      { elementIdServices: idService }
    ) as unknown as TEditor;
    stagedEditors.set(docId, isolated);
    return isolated;
  };

  const computeDiff = (): WorkspaceBranchDiff => {
    const modified = new Map<DocId, WorkspaceBranchDocDiff>();
    let anyParentChanged = false;
    for (const [docId, staged] of stagedEditors.entries()) {
      if (createdIds.has(docId) || deletedIds.has(docId)) continue;
      const base = baseSnapshots.get(docId) ?? emptyDoc();
      const ed = staged as unknown as Editor | undefined;
      const head = ed ? cloneValue(valueGet(ed)) : base;
      const liveParent = readLiveParentDoc(docId);
      const parentChanged = liveParent !== null && !sameValue(base, liveParent);
      if (parentChanged) anyParentChanged = true;
      const changed = !sameValue(base, head);
      if (changed) {
        modified.set(docId, {
          base: cloneValue(base),
          changed: true,
          empty: false,
          head,
          parentChanged,
        });
      }
    }
    return {
      created: [...createdIds],
      deleted: [...deletedIds],
      empty:
        createdIds.size === 0 && deletedIds.size === 0 && modified.size === 0,
      modified,
      parentChanged: anyParentChanged,
    };
  };

  const emptyGraph: WorkspaceGraphReader = workspace?.graph ?? {
    backlinks: () => [],
    hasCycle: () => false,
    outgoing: () => [],
    reachable: () => [],
    resolveAlias: () => ({ status: 'unresolved' }),
    unresolved: () => [],
    wouldCreateCycle: () => false,
  };

  const branch: WorkspaceBranch<TEditor> = {
    baseDocs: clonedBase,
    checkpoint: () => ({
      createdCount: createdIds.size,
      deletedCount: deletedIds.size,
      modifiedCount: stagedEditors.size,
    }),
    create: (options) => {
      const id = (options?.id ?? `branch-doc-${createdIds.size + 1}`) as DocId;
      createdIds.add(id);
      deletedIds.delete(id);
      const ed = spawnIsolatedEditor(id, options?.initialValue);
      return { doc: ed, id };
    },
    delete: (idOrUrl) => {
      const docId = toDocId(idOrUrl);
      deletedIds.add(docId);
      createdIds.delete(docId);
    },
    destroy: () => {
      for (const staged of stagedEditors.values()) {
        const ed = staged as unknown as Editor | undefined;
        ed?.destroy?.();
      }
      stagedEditors.clear();
      baseSnapshots.clear();
      createdIds.clear();
      deletedIds.clear();
    },
    diff: computeDiff,
    doc: (idOrUrl) => {
      const docId = toDocId(idOrUrl);
      const existing = stagedEditors.get(docId);
      if (existing) return existing;
      return spawnIsolatedEditor(docId);
    },
    docs,
    graph: emptyGraph,
    id: typeof workspaceOrId === 'string' ? workspaceOrId : 'branch',
    merge: (options) => {
      if (options?.validate) {
        const verdict = options.validate(branch);
        if (!verdict.ok) {
          return {
            message: verdict.message ?? 'Validation failed',
            reason: 'validation-failed' as const,
            status: 'blocked' as const,
          };
        }
      }
      const d = computeDiff();
      if (d.empty) return { status: 'unchanged' as const };
      if (!options?.dryRun && workspace) {
        const mergeTxid =
          options?.txid ??
          `branch-merge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        for (const docId of d.created) {
          const staged = stagedEditors.get(docId) as unknown as
            | Editor
            | undefined;
          const initialValue = staged
            ? cloneValue(valueGet(staged))
            : emptyDoc();
          workspace.create({ id: docId, initialValue });
        }
        for (const [docId, docDiff] of d.modified.entries()) {
          const parentEd = workspace
            .doc(docId)
            .editor() as unknown as Editor | null;
          const nextDoc = cloneValue(docDiff.head);
          if (parentEd?.tx) {
            parentEd.tx(
              (tx) => {
                const curLen = childrenGet(parentEd).length;
                if (curLen > 0) {
                  nodesReplaceChildren(tx, [], {
                    at: [],
                    count: curLen,
                    index: 0,
                  });
                }
                nodesInsert(tx, nextDoc.children, { at: [0] });
              },
              {
                ...(options?.author ? { author: options.author } : {}),
                merge: false,
                origin: options?.origin ?? 'workspace:branch-merge',
                txid: mergeTxid,
              }
            );
          } else {
            workspace.openDocument(docId, nextDoc);
          }
        }
        for (const docId of d.deleted) {
          workspace.delete(docId);
        }
      }
      return {
        created: d.created,
        deleted: d.deleted,
        modified: [...d.modified.keys()],
        status: 'merged' as const,
      };
    },
    mergeInto: (target) => {
      const mergedDocs: Record<string, DocumentValue> = { ...target };
      for (const [docId, doc] of Object.entries(docs)) {
        mergedDocs[docId] = cloneValue(doc);
      }
      return { conflicts: [], mergedDocs, ok: true };
    },
    open: async (idOrUrl) => {
      const docId = toDocId(idOrUrl);
      const existing = stagedEditors.get(docId);
      if (existing) return existing;
      if (workspace) {
        const fromParent =
          readLiveParentDoc(docId) ?? (await workspace.readDocument(docId));
        return spawnIsolatedEditor(docId, fromParent ?? undefined);
      }
      return spawnIsolatedEditor(docId);
    },
    readIndex:
      workspace?.readIndex ??
      ((() => undefined) as unknown as WorkspaceIndexReader),
    rebase: () => ({ rebased: [], status: 'unchanged' as const }),
    restore: () => {},
  };

  return branch;
}

/** Configuration options for history depth, merge window, and scope filters. */
export interface WorkspaceUndoManagerOptions {
  readonly id?: string;
  readonly ignoredOrigins?: readonly string[];
  readonly maxDepth?: number;
  readonly mergeWindowMs?: number;
  readonly onMissingParent?: string;
  readonly trackedAuthors?: readonly string[];
  readonly trackedDocs?: readonly DocId[];
  readonly trackedOrigins?: readonly string[];
}

/** Metadata summary for a recorded multi-document undo or redo stack entry. */
export interface WorkspaceUndoEntrySummary {
  readonly author?: string;
  readonly createdDocs: readonly DocId[];
  readonly deletedDocs: readonly DocId[];
  readonly docIds: readonly DocId[];
  readonly id: string;
  readonly origin?: string;
  readonly timestamp: number;
  readonly txid?: string;
}

/** Selector targeting undo entries to revert by author, origin, txid, or IDs. */
export type WorkspaceUndoRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ entryIds: readonly string[]; kind: 'entryIds' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'txid'; txid: string }>;

/** Outcome returned after executing a workspace undo, redo, or targeted revert. */
export type WorkspaceUndoResult =
  | Readonly<{
      docIds: readonly DocId[];
      entryId: string;
      status: 'applied';
      txid: string;
    }>
  | Readonly<{
      blockedDocs: ReadonlyArray<
        Readonly<{
          docId: DocId;
          missingParents?: readonly string[];
          reason: string;
        }>
      >;
      status: 'blocked';
    }>
  | Readonly<{ status: 'busy' | 'empty' }>
  | Readonly<{ status: 'failed' }>;

/** Cross-document undo, redo, and selective revert manager for a workspace. */
export interface WorkspaceUndoManager {
  readonly canRedo: (filter?: unknown) => boolean;
  readonly canUndo: (filter?: unknown) => boolean;
  readonly clear: () => void;
  readonly destroy: () => void;
  readonly entries: (
    branch?: 'redo' | 'undo',
    filter?: unknown
  ) => readonly WorkspaceUndoEntrySummary[];
  readonly id?: string;
  readonly matchesEditorId: (editorId: string) => boolean;
  readonly push?: (undo: () => void, redo: () => void) => void;
  readonly redo: (options?: unknown) => Promise<WorkspaceUndoResult>;
  readonly revert: (
    target: WorkspaceUndoRevertTarget,
    options?: unknown
  ) => Promise<WorkspaceUndoResult>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly undo: (options?: unknown) => Promise<WorkspaceUndoResult>;
}

/** Creates a multi-document undo and redo manager for an optional workspace. */
export function createWorkspaceUndoManager<TEditor = Editor>(
  workspace?: Workspace<TEditor>,
  options?: WorkspaceUndoManagerOptions
): WorkspaceUndoManager {
  interface InternalUndoEntry {
    readonly afterDocs?: Map<DocId, DocumentValue>;
    readonly author?: string;
    readonly beforeDocs?: Map<DocId, DocumentValue>;
    readonly docIds: DocId[];
    readonly id: string;
    readonly origin?: string;
    readonly redo?: () => void;
    timestamp: number;
    readonly txid?: string;
    readonly undo?: () => void;
  }

  const undoStack: InternalUndoEntry[] = [];
  const redoStack: InternalUndoEntry[] = [];
  const listeners = new Set<() => void>();
  const lastDocs = new Map<DocId, DocumentValue>();
  const ignoredOrigins = new Set(options?.ignoredOrigins);
  const maxDepth = options?.maxDepth ?? 100;
  const mergeWindowMs = options?.mergeWindowMs ?? 0;
  let seq = 0;
  let replaying = false;

  const notify = () => {
    for (const l of [...listeners]) l();
  };

  const readDocVal = (docId: DocId): DocumentValue | null => {
    const ed = workspace?.doc(docId).editor() as unknown as Editor | null;
    return ed ? cloneValue(valueGet(ed)) : null;
  };

  const applyDocMap = (
    docMap: ReadonlyMap<DocId, DocumentValue>,
    origin: string,
    txid: string
  ): { readonly appliedDocIds: DocId[]; readonly blockedDocIds: DocId[] } => {
    const appliedDocIds: DocId[] = [];
    const blockedDocIds: DocId[] = [];
    if (!workspace) return { appliedDocIds, blockedDocIds };
    replaying = true;
    try {
      for (const [docId, targetDoc] of docMap.entries()) {
        const ed = workspace.doc(docId).editor() as unknown as Editor | null;
        if (!ed?.tx) continue;
        const cloned = cloneValue(targetDoc);
        const current = readDocVal(docId);
        if (current && sameValue(current, cloned)) {
          lastDocs.set(docId, cloneValue(cloned));
          appliedDocIds.push(docId);
          continue;
        }
        const commit = ed.tx(
          (tx) => {
            valueReplace(tx, cloned);
          },
          { merge: false, origin, save: false, txid }
        );
        if (commit) {
          lastDocs.set(docId, cloneValue(cloned));
          appliedDocIds.push(docId);
        } else {
          blockedDocIds.push(docId);
        }
      }
    } finally {
      replaying = false;
    }
    return { appliedDocIds, blockedDocIds };
  };

  if (workspace) {
    for (const summary of workspace.list()) {
      const val = readDocVal(summary.id);
      if (val) lastDocs.set(summary.id, val);
    }
  }

  const unsubDeltas = workspace
    ? workspace.subscribeDeltas((delta) => {
        if (replaying) {
          for (const entry of delta.entries) {
            if (entry.kind === 'upsert') {
              const val = readDocVal(entry.docId);
              if (val) lastDocs.set(entry.docId, val);
            } else if (entry.kind === 'remove') {
              lastDocs.delete(entry.docId);
            }
          }
          return;
        }

        const isIgnored = Boolean(
          delta.origin && ignoredOrigins.has(delta.origin)
        );
        const beforeDocs = new Map<DocId, DocumentValue>();
        const afterDocs = new Map<DocId, DocumentValue>();
        const changedIds: DocId[] = [];

        for (const entry of delta.entries) {
          if (entry.kind === 'remove') {
            lastDocs.delete(entry.docId);
            continue;
          }
          if (entry.kind !== 'upsert') continue;
          const live = readDocVal(entry.docId);
          if (!live) continue;
          const prev = lastDocs.get(entry.docId);
          lastDocs.set(entry.docId, live);
          if (
            !isIgnored &&
            entry.bodyChanged &&
            prev !== undefined &&
            !sameValue(prev, live)
          ) {
            beforeDocs.set(entry.docId, prev);
            afterDocs.set(entry.docId, live);
            changedIds.push(entry.docId);
          }
        }

        if (changedIds.length === 0) return;

        const now = Date.now();
        const prevEntry = undoStack.at(-1);
        const sameTxid = Boolean(
          delta.txid && prevEntry?.txid && delta.txid === prevEntry.txid
        );
        const canMergeWindow =
          !delta.txid &&
          !prevEntry?.txid &&
          mergeWindowMs > 0 &&
          prevEntry !== undefined &&
          prevEntry.beforeDocs !== undefined &&
          prevEntry.afterDocs !== undefined &&
          prevEntry.origin === delta.origin &&
          prevEntry.author === delta.author &&
          now - prevEntry.timestamp <= mergeWindowMs &&
          prevEntry.docIds.length === changedIds.length &&
          changedIds.every((id) => prevEntry.docIds.includes(id));

        if (
          (sameTxid || canMergeWindow) &&
          prevEntry?.beforeDocs &&
          prevEntry.afterDocs
        ) {
          for (const docId of changedIds) {
            const beforeDoc = beforeDocs.get(docId);
            if (!prevEntry.beforeDocs.has(docId) && beforeDoc !== undefined) {
              prevEntry.beforeDocs.set(docId, beforeDoc);
            }
            const afterDoc = afterDocs.get(docId);
            if (afterDoc !== undefined) {
              prevEntry.afterDocs.set(docId, afterDoc);
            }
            if (!prevEntry.docIds.includes(docId)) {
              prevEntry.docIds.push(docId);
            }
          }
          prevEntry.timestamp = now;
        } else {
          seq += 1;
          undoStack.push({
            afterDocs,
            ...(delta.author !== undefined ? { author: delta.author } : {}),
            beforeDocs,
            docIds: changedIds,
            id: `ws-undo-${seq}`,
            ...(delta.origin !== undefined ? { origin: delta.origin } : {}),
            timestamp: now,
            ...(delta.txid !== undefined ? { txid: delta.txid } : {}),
          });
          while (undoStack.length > maxDepth) undoStack.shift();
        }
        redoStack.length = 0;
        notify();
      })
    : null;

  const toSummary = (e: InternalUndoEntry): WorkspaceUndoEntrySummary => ({
    ...(e.author !== undefined ? { author: e.author } : {}),
    createdDocs: [],
    deletedDocs: [],
    docIds: [...e.docIds],
    id: e.id,
    ...(e.origin !== undefined ? { origin: e.origin } : {}),
    timestamp: e.timestamp,
    ...(e.txid !== undefined ? { txid: e.txid } : {}),
  });

  return {
    canRedo: () => redoStack.length > 0,
    canUndo: () => undoStack.length > 0,
    clear: () => {
      undoStack.length = 0;
      redoStack.length = 0;
      notify();
    },
    destroy: () => {
      unsubDeltas?.();
      undoStack.length = 0;
      redoStack.length = 0;
      lastDocs.clear();
      listeners.clear();
    },
    entries: (branch = 'undo') =>
      (branch === 'redo' ? redoStack : undoStack).map(toSummary),
    ...(options?.id !== undefined ? { id: options.id } : {}),
    matchesEditorId: () => false,
    push: (undo, redo) => {
      seq += 1;
      undoStack.push({
        docIds: [],
        id: `ws-undo-${seq}`,
        redo,
        timestamp: Date.now(),
        undo,
      });
      while (undoStack.length > maxDepth) undoStack.shift();
      redoStack.length = 0;
      notify();
    },
    redo: () => {
      const item = redoStack.pop();
      if (!item) return Promise.resolve({ status: 'empty' as const });
      seq += 1;
      const txid = `ws-redo-tx-${seq}`;
      if (item.afterDocs) {
        const { appliedDocIds, blockedDocIds } = applyDocMap(
          item.afterDocs,
          'workspace-redo',
          txid
        );
        if (blockedDocIds.length > 0) {
          if (appliedDocIds.length === 0) redoStack.push(item);
          notify();
          return Promise.resolve({
            blockedDocs: blockedDocIds.map((docId) => ({
              docId,
              reason: 'commit-rejected',
            })),
            status: 'blocked' as const,
          });
        }
        undoStack.push(item);
        notify();
        return Promise.resolve({
          docIds: appliedDocIds,
          entryId: item.id,
          status: 'applied' as const,
          txid,
        });
      }
      item.redo?.();
      undoStack.push(item);
      notify();
      return Promise.resolve({
        docIds: [...item.docIds],
        entryId: item.id,
        status: 'applied' as const,
        txid,
      });
    },
    revert: () => Promise.resolve({ status: 'empty' as const }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    undo: () => {
      const item = undoStack.pop();
      if (!item) return Promise.resolve({ status: 'empty' as const });
      seq += 1;
      const txid = `ws-undo-tx-${seq}`;
      if (item.beforeDocs) {
        const { appliedDocIds, blockedDocIds } = applyDocMap(
          item.beforeDocs,
          'workspace-undo',
          txid
        );
        if (blockedDocIds.length > 0) {
          if (appliedDocIds.length === 0) undoStack.push(item);
          notify();
          return Promise.resolve({
            blockedDocs: blockedDocIds.map((docId) => ({
              docId,
              reason: 'commit-rejected',
            })),
            status: 'blocked' as const,
          });
        }
        redoStack.push(item);
        notify();
        return Promise.resolve({
          docIds: appliedDocIds,
          entryId: item.id,
          status: 'applied' as const,
          txid,
        });
      }
      item.undo?.();
      redoStack.push(item);
      notify();
      return Promise.resolve({
        docIds: [...item.docIds],
        entryId: item.id,
        status: 'applied' as const,
        txid,
      });
    },
  };
}

/** Structural key-value storage adapter used to persist checkpoints. */
export interface CheckpointStorageAdapter {
  readonly load: (
    key: readonly string[]
  ) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
  readonly loadRange: (prefix: readonly string[]) =>
    | Promise<
        ReadonlyArray<
          Readonly<{
            readonly data: Uint8Array;
            readonly key: readonly string[];
          }>
        >
      >
    | ReadonlyArray<
        Readonly<{
          readonly data: Uint8Array;
          readonly key: readonly string[];
        }>
      >;
  readonly remove: (key: readonly string[]) => Promise<void> | void;
  readonly removeRange: (prefix: readonly string[]) => Promise<void> | void;
  readonly save: (
    key: readonly string[],
    data: Uint8Array
  ) => Promise<void> | void;
}

/** Schema lineage identity captured alongside a persisted checkpoint. */
export interface CheckpointSchemaIdentity {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'derived' | 'named';
  readonly version?: number;
}

/** Summary metadata for a single saved document or workspace checkpoint. */
export interface CheckpointSummary {
  readonly createdAt: number;
  readonly docIds: readonly DocId[];
  readonly id: string;
  readonly label: string;
}

/** Options configuring checkpoint storage and namespace isolation. */
export interface WorkspaceCheckpointsOptions {
  readonly namespace?: string;
  readonly storage?: CheckpointStorageAdapter;
}

/** Options configuring single-document checkpoint storage and identity. */
export interface DocumentCheckpointsOptions {
  readonly docId: DocId;
  readonly namespace?: string;
  readonly storage?: CheckpointStorageAdapter;
}

/** Options for creating a named checkpoint snapshot. */
export interface CreateCheckpointOptions {
  readonly docIds?: readonly DocId[];
  readonly id?: string;
}

/** Result returned when reading a saved workspace checkpoint. */
export type WorkspaceCheckpointReadResult =
  | Readonly<{
      documents: Readonly<Record<DocId, DocumentValue>>;
      id: string;
      label: string;
      status: 'ok';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Result returned when reading a saved single-document checkpoint. */
export type DocumentCheckpointReadResult =
  | Readonly<{
      document: DocumentValue;
      id: string;
      label: string;
      status: 'ok';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Outcome returned when restoring a saved checkpoint. */
export type CheckpointRestoreResult =
  | Readonly<{
      docIds: readonly DocId[];
      id: string;
      status: 'restored';
    }>
  | Readonly<{
      id: string;
      reason: 'schema-mismatch';
      status: 'blocked';
    }>
  | Readonly<{ status: 'not-found' }>;

/** Snapshot checkpoint store for a multi-document workspace. */
export interface WorkspaceCheckpoints {
  readonly create: (
    label: string,
    options?: CreateCheckpointOptions
  ) => Promise<CheckpointSummary>;
  readonly delete: (id: string) => Promise<boolean>;
  readonly destroy: () => void;
  readonly list: () => readonly CheckpointSummary[];
  readonly load: () => Promise<readonly CheckpointSummary[]>;
  readonly read: (id: string) => Promise<WorkspaceCheckpointReadResult>;
  readonly restore: (id: string) => Promise<CheckpointRestoreResult>;
}

/** Snapshot checkpoint store for a single editor document. */
export interface DocumentCheckpoints {
  readonly create: (
    label: string,
    options?: Readonly<{ id?: string }>
  ) => Promise<CheckpointSummary>;
  readonly delete: (id: string) => Promise<boolean>;
  readonly destroy: () => void;
  readonly list: () => readonly CheckpointSummary[];
  readonly load: () => Promise<readonly CheckpointSummary[]>;
  readonly read: (id: string) => Promise<DocumentCheckpointReadResult>;
  readonly restore: (id: string) => Promise<CheckpointRestoreResult>;
}

interface StoredCheckpointEnvelope {
  readonly createdAt: number;
  readonly docIds: readonly DocId[];
  readonly documents: Readonly<Record<string, DocumentValue>>;
  readonly id: string;
  readonly label: string;
  readonly schema?: CheckpointSchemaIdentity;
}

const CHECKPOINT_TEXT_ENCODER = new TextEncoder();
const CHECKPOINT_TEXT_DECODER = new TextDecoder();

function readEditorSchemaIdentity(
  editor: Editor | null | undefined
): CheckpointSchemaIdentity | undefined {
  if (!editor) return undefined;
  const persisted = persistedGet(editor) as
    | { readonly schema?: CheckpointSchemaIdentity }
    | undefined;
  return persisted?.schema;
}

function isCheckpointSchemaCompatible(
  saved: CheckpointSchemaIdentity | undefined,
  live: CheckpointSchemaIdentity | undefined
): boolean {
  if (!saved || !live) return true;
  if (saved.kind === 'named' || live.kind === 'named') {
    return (
      saved.kind === 'named' &&
      live.kind === 'named' &&
      saved.id !== undefined &&
      saved.id === live.id
    );
  }
  return true;
}

function unwrapStoredDocument(raw: unknown): DocumentValue | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Readonly<Record<string, unknown>>;
  if (
    'document' in rec &&
    rec.document &&
    typeof rec.document === 'object' &&
    Array.isArray((rec.document as Readonly<Record<string, unknown>>).children)
  ) {
    return cloneValue(rec.document as DocumentValue);
  }
  if (Array.isArray(rec.children)) {
    const { schema: _ignoredSchema, ...rest } = rec;
    return cloneValue(rest as unknown as DocumentValue);
  }
  return null;
}

function parseStoredCheckpointEnvelope(
  bytes: Uint8Array
): StoredCheckpointEnvelope | null {
  try {
    const parsed = JSON.parse(CHECKPOINT_TEXT_DECODER.decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const rec = parsed as Readonly<Record<string, unknown>>;
    if (
      typeof rec.id !== 'string' ||
      typeof rec.label !== 'string' ||
      !Array.isArray(rec.docIds) ||
      !rec.documents ||
      typeof rec.documents !== 'object'
    ) {
      return null;
    }
    const cleanDocs: Record<string, DocumentValue> = {};
    for (const [docId, rawDoc] of Object.entries(
      rec.documents as Readonly<Record<string, unknown>>
    )) {
      const unwrapped = unwrapStoredDocument(rawDoc);
      if (unwrapped) cleanDocs[docId] = unwrapped;
    }
    return {
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
      docIds: rec.docIds.filter((d): d is DocId => typeof d === 'string'),
      documents: cleanDocs,
      id: rec.id,
      label: rec.label,
      ...(rec.schema && typeof rec.schema === 'object'
        ? { schema: rec.schema }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Creates a persistent or in-memory checkpoint store over a `Workspace`. */
export function createWorkspaceCheckpoints<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  options?: WorkspaceCheckpointsOptions
): WorkspaceCheckpoints {
  const namespace = options?.namespace ?? 'workspace-checkpoints';
  const storage = options?.storage;
  const store = new Map<string, StoredCheckpointEnvelope>();
  let seq = 0;

  const keyFor = (id: string): readonly string[] => [
    namespace,
    'checkpoint',
    id,
  ];

  const resolveWorkspaceSchema = (): CheckpointSchemaIdentity | undefined => {
    for (const summary of workspace.list()) {
      const ed = workspace.doc(summary.id).editor() as unknown as Editor | null;
      const schema = readEditorSchemaIdentity(ed);
      if (schema) return schema;
    }
    return undefined;
  };

  const toSummary = (env: StoredCheckpointEnvelope): CheckpointSummary => ({
    createdAt: env.createdAt,
    docIds: [...env.docIds],
    id: env.id,
    label: env.label,
  });

  const loadFromStorage = async (): Promise<readonly CheckpointSummary[]> => {
    if (storage) {
      const entries = await storage.loadRange([namespace, 'checkpoint']);
      for (const entry of entries) {
        const parsed = parseStoredCheckpointEnvelope(entry.data);
        if (parsed) store.set(parsed.id, parsed);
      }
    }
    return [...store.values()].map(toSummary);
  };

  return {
    create: async (label, createOpts) => {
      seq += 1;
      const id = createOpts?.id ?? `cp-${Date.now()}-${seq}`;
      const targetDocIds =
        createOpts?.docIds && createOpts.docIds.length > 0
          ? [...createOpts.docIds]
          : workspace.list().map((s) => s.id);
      const documents: Record<string, DocumentValue> = {};
      let schema = resolveWorkspaceSchema();

      for (const docId of targetDocIds) {
        const ed = workspace.doc(docId).editor() as unknown as Editor | null;
        if (ed) {
          documents[docId] = cloneValue(valueGet(ed));
          schema ??= readEditorSchemaIdentity(ed);
        } else {
          const docVal =
            workspace.getDocument(docId) ??
            (await workspace.readDocument(docId));
          if (docVal) {
            documents[docId] = cloneValue(docVal);
          }
        }
      }

      const envelope: StoredCheckpointEnvelope = {
        createdAt: Date.now(),
        docIds: targetDocIds,
        documents,
        id,
        label,
        ...(schema ? { schema } : {}),
      };
      store.set(id, envelope);
      if (storage) {
        await storage.save(
          keyFor(id),
          CHECKPOINT_TEXT_ENCODER.encode(JSON.stringify(envelope))
        );
      }
      return toSummary(envelope);
    },
    delete: async (id) => {
      const existed = store.delete(id);
      if (storage) await storage.remove(keyFor(id));
      return existed;
    },
    destroy: () => {
      store.clear();
    },
    list: () => [...store.values()].map(toSummary),
    load: loadFromStorage,
    read: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const documents: Record<DocId, DocumentValue> = {};
      for (const [docId, doc] of Object.entries(env.documents)) {
        documents[docId as DocId] = cloneValue(doc);
      }
      return {
        documents,
        id: env.id,
        label: env.label,
        status: 'ok' as const,
      };
    },
    restore: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const liveSchema = resolveWorkspaceSchema();
      if (!isCheckpointSchemaCompatible(env.schema, liveSchema)) {
        return {
          id: env.id,
          reason: 'schema-mismatch' as const,
          status: 'blocked' as const,
        };
      }
      const restoredIds: DocId[] = [];
      for (const docId of env.docIds) {
        const doc = Object.hasOwn(env.documents, docId)
          ? env.documents[docId]
          : undefined;
        if (!doc) continue;
        const cloned = cloneValue(doc);
        const ed = workspace.doc(docId).editor() as unknown as Editor | null;
        if (ed?.tx) {
          ed.tx(
            (tx) => {
              valueReplace(tx, cloned);
            },
            { merge: false, origin: 'workspace:checkpoint-restore' }
          );
        } else {
          workspace.openDocument(docId, cloned);
        }
        restoredIds.push(docId);
      }
      return {
        docIds: restoredIds,
        id: env.id,
        status: 'restored' as const,
      };
    },
  };
}

/** Creates a persistent or in-memory checkpoint store over a single `Editor`. */
export function createDocumentCheckpoints(
  editor: Editor,
  options: DocumentCheckpointsOptions
): DocumentCheckpoints {
  const { docId } = options;
  const namespace = options.namespace ?? 'document-checkpoints';
  const { storage } = options;
  const store = new Map<string, StoredCheckpointEnvelope>();
  let seq = 0;

  const keyFor = (id: string): readonly string[] => [
    namespace,
    'checkpoint',
    id,
  ];

  const toSummary = (env: StoredCheckpointEnvelope): CheckpointSummary => ({
    createdAt: env.createdAt,
    docIds: [...env.docIds],
    id: env.id,
    label: env.label,
  });

  const loadFromStorage = async (): Promise<readonly CheckpointSummary[]> => {
    if (storage) {
      const entries = await storage.loadRange([namespace, 'checkpoint']);
      for (const entry of entries) {
        const parsed = parseStoredCheckpointEnvelope(entry.data);
        if (parsed) store.set(parsed.id, parsed);
      }
    }
    return [...store.values()].map(toSummary);
  };

  return {
    create: async (label, createOpts) => {
      seq += 1;
      const id = createOpts?.id ?? `cp-${Date.now()}-${seq}`;
      const schema = readEditorSchemaIdentity(editor);
      const envelope: StoredCheckpointEnvelope = {
        createdAt: Date.now(),
        docIds: [docId],
        documents: { [docId]: cloneValue(valueGet(editor)) },
        id,
        label,
        ...(schema ? { schema } : {}),
      };
      store.set(id, envelope);
      if (storage) {
        await storage.save(
          keyFor(id),
          CHECKPOINT_TEXT_ENCODER.encode(JSON.stringify(envelope))
        );
      }
      return toSummary(envelope);
    },
    delete: async (id) => {
      const existed = store.delete(id);
      if (storage) await storage.remove(keyFor(id));
      return existed;
    },
    destroy: () => {
      store.clear();
    },
    list: () => [...store.values()].map(toSummary),
    load: loadFromStorage,
    read: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const doc = Object.hasOwn(env.documents, docId)
        ? env.documents[docId]
        : undefined;
      if (!doc) return { status: 'not-found' as const };
      return {
        document: cloneValue(doc),
        id: env.id,
        label: env.label,
        status: 'ok' as const,
      };
    },
    restore: async (id) => {
      let env = store.get(id);
      if (!env && storage) {
        const raw = await storage.load(keyFor(id));
        if (raw) {
          env = parseStoredCheckpointEnvelope(raw) ?? undefined;
          if (env) store.set(id, env);
        }
      }
      if (!env) return { status: 'not-found' as const };
      const liveSchema = readEditorSchemaIdentity(editor);
      if (!isCheckpointSchemaCompatible(env.schema, liveSchema)) {
        return {
          id: env.id,
          reason: 'schema-mismatch' as const,
          status: 'blocked' as const,
        };
      }
      const doc = Object.hasOwn(env.documents, docId)
        ? env.documents[docId]
        : undefined;
      if (!doc) return { status: 'not-found' as const };
      editor.tx(
        (tx) => {
          valueReplace(tx, cloneValue(doc));
        },
        { merge: false, origin: 'document:checkpoint-restore' }
      );
      return {
        docIds: [docId],
        id: env.id,
        status: 'restored' as const,
      };
    },
  };
}
