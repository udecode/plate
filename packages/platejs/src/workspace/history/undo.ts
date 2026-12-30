import { type DocumentJSON, type Editor, valueOf } from '../../core';
import type { Workspace } from '../client-types';
import type { DocId } from '../types';
import {
  cloneValue,
  replaceEditorDocument,
  sameValue,
} from '../value-utils.internal';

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

interface InternalUndoEntry {
  readonly afterDocs?: Map<DocId, DocumentJSON>;
  readonly author?: string;
  readonly beforeDocs?: Map<DocId, DocumentJSON>;
  readonly docIds: DocId[];
  readonly id: string;
  readonly origin?: string;
  readonly redo?: () => void;
  timestamp: number;
  readonly txid?: string;
  readonly undo?: () => void;
}

/** Creates a multi-document undo and redo manager for an optional workspace. */
export function createWorkspaceUndoManager<TEditor = Editor>(
  workspace?: Workspace<TEditor>,
  options?: WorkspaceUndoManagerOptions
): WorkspaceUndoManager {
  const undoStack: InternalUndoEntry[] = [];
  const redoStack: InternalUndoEntry[] = [];
  const listeners = new Set<() => void>();
  const lastDocs = new Map<DocId, DocumentJSON>();
  const ignoredOrigins = new Set(options?.ignoredOrigins);
  const maxDepth = options?.maxDepth ?? 100;
  const mergeWindowMs = options?.mergeWindowMs ?? 0;
  let seq = 0;
  let replaying = false;

  const notify = () => {
    for (const l of [...listeners]) l();
  };

  const readDocVal = (docId: DocId): DocumentJSON | null => {
    const ed = workspace?.doc(docId).editor() as unknown as Editor | null;
    return ed ? cloneValue(valueOf(ed)) : null;
  };

  const applyDocMap = (
    docMap: ReadonlyMap<DocId, DocumentJSON>,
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
        if (!ed?.update) continue;
        const cloned = cloneValue(targetDoc);
        const current = readDocVal(docId);
        if (current && sameValue(current, cloned)) {
          lastDocs.set(docId, cloneValue(cloned));
          appliedDocIds.push(docId);
          continue;
        }
        const commit = ed.update(
          (tx) => {
            replaceEditorDocument(tx, cloned);
          },
          { merge: false, save: false, tags: [origin, `txid:${txid}`] }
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
        const beforeDocs = new Map<DocId, DocumentJSON>();
        const afterDocs = new Map<DocId, DocumentJSON>();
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

  const runStep = (
    direction: 'redo' | 'undo'
  ): Promise<WorkspaceUndoResult> => {
    const source = direction === 'undo' ? undoStack : redoStack;
    const target = direction === 'undo' ? redoStack : undoStack;
    const item = source.pop();
    if (!item) return Promise.resolve({ status: 'empty' as const });
    seq += 1;
    const txid = `ws-${direction}-tx-${seq}`;
    const docMap = direction === 'undo' ? item.beforeDocs : item.afterDocs;
    if (docMap) {
      const { appliedDocIds, blockedDocIds } = applyDocMap(
        docMap,
        `workspace-${direction}`,
        txid
      );
      if (blockedDocIds.length > 0) {
        if (appliedDocIds.length === 0) source.push(item);
        notify();
        return Promise.resolve({
          blockedDocs: blockedDocIds.map((docId) => ({
            docId,
            reason: 'commit-rejected',
          })),
          status: 'blocked' as const,
        });
      }
      target.push(item);
      notify();
      return Promise.resolve({
        docIds: appliedDocIds,
        entryId: item.id,
        status: 'applied' as const,
        txid,
      });
    }
    if (direction === 'undo') item.undo?.();
    else item.redo?.();
    target.push(item);
    notify();
    return Promise.resolve({
      docIds: [...item.docIds],
      entryId: item.id,
      status: 'applied' as const,
      txid,
    });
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
    redo: () => runStep('redo'),
    revert: () => Promise.resolve({ status: 'empty' as const }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    undo: () => runStep('undo'),
  };
}
