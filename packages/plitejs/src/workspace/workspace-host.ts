import type { DocumentChange } from '../core/change/document-change';
import type { gridSchemaSpecOf } from '../core/change/v4/grid';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import { composeLenses } from '../core/lens-bootstrap';
import { projectDocumentWithLens } from '../core/lens-change-project';
import type { CompiledEditorSchema } from '../core/schema-compiler';
import type { schemaSetValuedResolver } from '../core/schema-compiler/properties';
import { createEditor } from '../create-editor';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
import type { CloudSafePolicy } from './frontmatter-cloud-safe';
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

type WorkspaceCohortDocIdEvent = Readonly<{
  created: readonly DocId[];
  deleted: readonly DocId[];
  modified: readonly DocId[];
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

export type WorkspaceHandleLifecycleEvent = Readonly<{
  docId: DocId;
  editor: Editor;
  kind: 'beforeEvict' | 'hydrated';
}>;

export type WorkspaceInternalBridgePort = Readonly<{
  deleteDocument: (id: DocId, syncTransport: boolean) => boolean;
  getSchemaContext: (docId?: DocId) => Readonly<{
    compiledSchema: CompiledEditorSchema;
    gridSpec: ReturnType<typeof gridSchemaSpecOf>;
    isSetValued: ReturnType<typeof schemaSetValuedResolver>;
    validateDocument: (doc: EditorDocumentValue) => void;
  }>;
  hasTransport: () => boolean;
  isTransportBlocked: (id: DocId) => boolean;
  setCloudSafePolicy: (policy: CloudSafePolicy | undefined) => void;
  setTransportBlocked: (id: DocId, blocked: boolean) => void;
}>;

/** Unified private runtime host registered once per `Workspace` instance. */
export type WorkspaceRuntimeHost<TEditor extends EditorRuntimeCarrier = any> =
  Readonly<{
    bridge: WorkspaceInternalBridgePort;
    createDetachedEditor: (
      docId: DocId,
      initialValue: EditorDocumentValue
    ) => TEditor;
    getGrantGeneration: () => number;
    getHandleLens: (docId: DocId) => EditorLens | undefined;
    getIncarnation: (docId: DocId) => number;
    hasDoc: (docId: DocId) => boolean;
    isAlive: () => boolean;
    listHydrated: () => ReadonlyArray<
      Readonly<{ docId: DocId; editor: Editor }>
    >;
    mergeWithInternalOptions: (
      branch: WorkspaceBranch<TEditor>,
      options: WorkspaceBranchMergeOptions<TEditor>,
      internalOptions: WorkspaceInternalMergeOptions
    ) => WorkspaceBranchMergeResult;
    registerTracker: (predicate: WorkspaceUndoTrackPredicate) => () => void;
    subscribeCohortDocIds: (
      listener: (event: WorkspaceCohortDocIdEvent) => void
    ) => () => void;
    subscribeCohorts: (
      listener: (cohort: WorkspaceRecordedCohort) => void
    ) => () => void;
    subscribeDestroy: (listener: () => void) => () => void;
    subscribeHandleLifecycle: (
      listener: (event: WorkspaceHandleLifecycleEvent) => void
    ) => () => void;
  }>;

const WORKSPACE_HOSTS = new WeakMap<
  object,
  WorkspaceRuntimeHost<EditorRuntimeCarrier>
>();

const MULTIBUFFER_WORKSPACES = new WeakMap<object, Workspace<any>>();

export const registerWorkspaceHost = <TEditor extends EditorRuntimeCarrier>(
  workspace: Workspace<TEditor>,
  host: WorkspaceRuntimeHost<TEditor>
): void => {
  WORKSPACE_HOSTS.set(
    workspace,
    host as unknown as WorkspaceRuntimeHost<EditorRuntimeCarrier>
  );
};

export const getWorkspaceHost = <TEditor extends EditorRuntimeCarrier = any>(
  workspace: object
): WorkspaceRuntimeHost<TEditor> | undefined =>
  WORKSPACE_HOSTS.get(workspace) as WorkspaceRuntimeHost<TEditor> | undefined;

export const registerMultiBufferWorkspace = (
  multiBuffer: object,
  workspace: object
): void => {
  MULTIBUFFER_WORKSPACES.set(multiBuffer, workspace as Workspace<any>);
};

export const getMultiBufferWorkspace = (
  multiBuffer: object
): Workspace<any> | undefined => MULTIBUFFER_WORKSPACES.get(multiBuffer);

export const assertWorkspaceNotAborted = (
  signal?: AbortSignal,
  message = 'The workspace operation was aborted.'
): void => {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException(message, 'AbortError');
};

export const composeOptionalLenses = (
  first: EditorLens | undefined,
  second: EditorLens | undefined
): EditorLens | undefined => {
  if (first && second) return composeLenses(first, second);

  return first ?? second;
};

export const projectColdDocumentWithLens = (
  host: WorkspaceRuntimeHost | undefined,
  docId: DocId,
  rawDoc: EditorDocumentValue,
  effectiveLens: EditorLens
): EditorDocumentValue => {
  const scratch = (host
    ? host.createDetachedEditor(docId, rawDoc)
    : createEditor({ initialValue: rawDoc })) as unknown as Editor;

  try {
    return projectDocumentWithLens(scratch, rawDoc, effectiveLens)
      .document as unknown as EditorDocumentValue;
  } finally {
    scratch.destroy();
  }
};
