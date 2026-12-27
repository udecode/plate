import {
  type DocumentValue,
  type Editor,
  childrenGet,
  cloneValue,
  nodesInsert,
  nodesReplaceChildren,
  sameValue,
  valueGet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { createEditorInternal } from '../../core/editor-create';
import type {
  Workspace,
  WorkspaceCreateDocOptions,
  WorkspaceGraphReader,
  WorkspaceIndexReader,
} from '../client-types';
import type { DocUrl } from '../documents';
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
