import type {
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryRevertOptions,
  HistoryScopeFilter,
} from '../../interfaces/editor';
import type { DocId } from '../types';

/** Options configuring a cross-document `WorkspaceUndoManager`. */
export type WorkspaceUndoManagerOptions = Readonly<{
  id?: string;
  ignoredOrigins?: readonly string[];
  maxDepth?: number;
  mergeWindowMs?: number;
  onMissingParent?: HistoryMissingParentPolicy;
  trackedAuthors?: readonly string[];
  trackedDocs?: readonly DocId[];
  trackedOrigins?: readonly string[];
}>;

/** Metadata summary for one cross-document cohort entry in `WorkspaceUndoManager`. */
export type WorkspaceUndoEntrySummary = Readonly<{
  author?: string;
  createdDocs: readonly DocId[];
  deletedDocs: readonly DocId[];
  docIds: readonly DocId[];
  id: string;
  origin?: string;
  timestamp: number;
  txid?: string;
}>;

/** Target selector for `WorkspaceUndoManager.revert()`. */
export type WorkspaceUndoRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ entryIds: readonly string[]; kind: 'entryIds' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'txid'; txid: string }>;

/** Outcome returned by `WorkspaceUndoManager` `undo`, `redo`, and `revert`. */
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

/** Atomic cross-document undo, redo, and selective revert manager over a `Workspace`. */
export type WorkspaceUndoManager = Readonly<{
  canRedo: (filter?: HistoryScopeFilter) => boolean;
  canUndo: (filter?: HistoryScopeFilter) => boolean;
  clear: () => void;
  destroy: () => void;
  entries: (
    branch?: 'redo' | 'undo',
    filter?: HistoryScopeFilter
  ) => readonly WorkspaceUndoEntrySummary[];
  id?: string;
  matchesEditorId: (editorId: string) => boolean;
  redo: (options?: HistoryReplayOptions) => Promise<WorkspaceUndoResult>;
  revert: (
    target: WorkspaceUndoRevertTarget,
    options?: HistoryRevertOptions
  ) => Promise<WorkspaceUndoResult>;
  subscribe: (listener: () => void) => () => void;
  undo: (options?: HistoryReplayOptions) => Promise<WorkspaceUndoResult>;
}>;
