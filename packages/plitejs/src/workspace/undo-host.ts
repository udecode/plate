import type { DocumentChange } from '../core/change/document-change';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
import type {
  DocId,
  DocSummaryInput,
  Workspace,
  WorkspaceBranch,
  WorkspaceBranchMergeOptions,
  WorkspaceBranchMergeResult,
} from './types';

export type WorkspaceRecordedModifiedDoc = Readonly<{
  afterDoc: EditorDocumentValue;
  beforeDoc: EditorDocumentValue;
  change: DocumentChange;
  docId: DocId;
  incarnation: number;
  inverse: DocumentChange;
}>;

export type WorkspaceRecordedCreatedDoc = Readonly<{
  afterDoc: EditorDocumentValue;
  baseSummaryMeta?: DocSummaryInput;
  docId: DocId;
  incarnation: number;
}>;

export type WorkspaceRecordedDeletedDoc = Readonly<{
  baseSummaryMeta?: DocSummaryInput;
  beforeDoc: EditorDocumentValue | null;
  beforeDocPromise?: Promise<EditorDocumentValue | null>;
  docId: DocId;
  incarnation: number;
}>;

export type WorkspaceRecordedCohort = Readonly<{
  author?: string;
  created: readonly WorkspaceRecordedCreatedDoc[];
  deleted: readonly WorkspaceRecordedDeletedDoc[];
  modified: readonly WorkspaceRecordedModifiedDoc[];
  origin?: string;
  replayToken?: symbol;
  timestamp: number;
  txid: string;
}>;

export type WorkspaceInternalMergeOptions = Readonly<{
  replayToken?: symbol;
  skipPerDocHistory?: boolean;
}>;

export type WorkspaceUndoTrackPredicate = (
  meta: Readonly<{
    author?: string;
    docIds: readonly DocId[];
    origin?: string;
  }>
) => boolean;

export type WorkspaceUndoHost<TEditor extends EditorRuntimeCarrier = any> =
  Readonly<{
    createDetachedEditor: (
      docId: DocId,
      initialValue: EditorDocumentValue
    ) => TEditor;
    getGrantGeneration: () => number;
    getHandleLens: (docId: DocId) => EditorLens | undefined;
    getIncarnation: (docId: DocId) => number;
    hasDoc: (docId: DocId) => boolean;
    isAlive: () => boolean;
    mergeWithInternalOptions: (
      branch: WorkspaceBranch<TEditor>,
      options: WorkspaceBranchMergeOptions<TEditor>,
      internalOptions: WorkspaceInternalMergeOptions
    ) => WorkspaceBranchMergeResult;
    registerTracker: (predicate: WorkspaceUndoTrackPredicate) => () => void;
    subscribeCohorts: (
      listener: (cohort: WorkspaceRecordedCohort) => void
    ) => () => void;
    subscribeDestroy: (listener: () => void) => () => void;
  }>;

const WORKSPACE_UNDO_HOSTS = new WeakMap<
  object,
  WorkspaceUndoHost<EditorRuntimeCarrier>
>();

export const registerWorkspaceUndoHost = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  host: WorkspaceUndoHost<TEditor>
): void => {
  WORKSPACE_UNDO_HOSTS.set(
    workspace,
    host as unknown as WorkspaceUndoHost<EditorRuntimeCarrier>
  );
};

export const getWorkspaceUndoHost = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>
): WorkspaceUndoHost<TEditor> | undefined =>
  WORKSPACE_UNDO_HOSTS.get(workspace) as WorkspaceUndoHost<TEditor> | undefined;
