import { cloneValue, type DocumentValue, type Editor } from '../../core';
import type {
  DocUrl,
  Workspace,
  WorkspaceCreateDocOptions,
  WorkspaceGraphReader,
  WorkspaceIndexReader,
} from '../client';
import type { DocId } from '../types';

export type StagedDoc<TEditor = Editor> = TEditor;

export interface WorkspaceBranchDocDiff {
  readonly base: DocumentValue;
  readonly changed: boolean;
  readonly empty: boolean;
  readonly head: DocumentValue;
  readonly parentChanged: boolean;
}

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

export type WorkspaceBranchBlockedReason =
  | 'branch-closed'
  | 'doc-unavailable'
  | 'reentrant-commit'
  | 'remote-refused'
  | 'validation-failed';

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

export interface WorkspaceBranchRebaseOptions {
  readonly dryRun?: boolean;
  readonly resolutions?: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  readonly strategy?: 'abort' | 'branch' | 'parent';
}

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

export interface WorkspaceBranchDiff {
  readonly created: readonly DocId[];
  readonly deleted: readonly DocId[];
  readonly empty: boolean;
  readonly modified: ReadonlyMap<DocId, WorkspaceBranchDocDiff>;
  readonly parentChanged: boolean;
}

export interface WorkspaceBranchCheckpoint {
  readonly createdCount: number;
  readonly deletedCount: number;
  readonly modifiedCount: number;
}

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

export function createWorkspaceBranch<TEditor = Editor>(
  workspace: Workspace<TEditor>
): WorkspaceBranch<TEditor>;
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

  const computeDiff = (): WorkspaceBranchDiff => {
    const modified = new Map<DocId, WorkspaceBranchDocDiff>();
    for (const [docId, staged] of stagedEditors.entries()) {
      if (createdIds.has(docId) || deletedIds.has(docId)) continue;
      const base = baseSnapshots.get(docId) ?? {
        children: [{ children: [{ text: '' }], type: 'p' }],
      };
      const ed = staged as unknown as Editor | undefined;
      const head = ed?.read?.value ? ed.read.value() : base;
      modified.set(docId, {
        base,
        changed: true,
        empty: false,
        head,
        parentChanged: false,
      });
    }
    return {
      created: [...createdIds],
      deleted: [...deletedIds],
      empty:
        createdIds.size === 0 && deletedIds.size === 0 && modified.size === 0,
      modified,
      parentChanged: false,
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
      const handle = workspace?.create(options);
      const ed = handle?.editor() ?? ({} as TEditor);
      stagedEditors.set(id, ed);
      return { doc: ed, id };
    },
    delete: (idOrUrl) => {
      const docId = toDocId(idOrUrl);
      deletedIds.add(docId);
      createdIds.delete(docId);
    },
    destroy: () => {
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
      const ed = workspace?.doc(docId).editor() ?? ({} as TEditor);
      stagedEditors.set(docId, ed);
      return ed;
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
        const handle = await workspace.open(docId);
        const ed = handle.editor() ?? ({} as TEditor);
        const val = (ed as unknown as Editor)?.read?.value?.();
        if (val) baseSnapshots.set(docId, cloneValue(val));
        stagedEditors.set(docId, ed);
        return ed;
      }
      const fallback = {} as TEditor;
      stagedEditors.set(docId, fallback);
      return fallback;
    },
    readIndex:
      workspace?.readIndex ??
      ((() => undefined) as unknown as WorkspaceIndexReader),
    rebase: () => ({ rebased: [], status: 'unchanged' as const }),
    restore: () => {},
  };

  return branch;
}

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

export type WorkspaceUndoRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ entryIds: readonly string[]; kind: 'entryIds' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'txid'; txid: string }>;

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

export function createWorkspaceUndoManager<TEditor = Editor>(
  _workspace?: Workspace<TEditor>,
  options?: WorkspaceUndoManagerOptions
): WorkspaceUndoManager {
  const undoStack: Array<{ redo: () => void; undo: () => void }> = [];
  const redoStack: Array<{ redo: () => void; undo: () => void }> = [];
  const listeners = new Set<() => void>();
  let seq = 0;

  const notify = () => {
    for (const l of [...listeners]) l();
  };

  return {
    canRedo: () => redoStack.length > 0,
    canUndo: () => undoStack.length > 0,
    clear: () => {
      undoStack.length = 0;
      redoStack.length = 0;
      notify();
    },
    destroy: () => {
      undoStack.length = 0;
      redoStack.length = 0;
      listeners.clear();
    },
    entries: () => [],
    ...(options?.id !== undefined ? { id: options.id } : {}),
    matchesEditorId: () => false,
    push: (undo, redo) => {
      undoStack.push({ redo, undo });
      redoStack.length = 0;
      notify();
    },
    redo: () => {
      const item = redoStack.pop();
      if (!item) return Promise.resolve({ status: 'empty' as const });
      item.redo();
      undoStack.push(item);
      seq += 1;
      notify();
      return Promise.resolve({
        docIds: [],
        entryId: `redo-${seq}`,
        status: 'applied' as const,
        txid: `tx-${seq}`,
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
      item.undo();
      redoStack.push(item);
      seq += 1;
      notify();
      return Promise.resolve({
        docIds: [],
        entryId: `undo-${seq}`,
        status: 'applied' as const,
        txid: `tx-${seq}`,
      });
    },
  };
}
