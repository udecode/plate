import type {
  DocumentChange,
  DocumentChangeJson,
} from '../core/change/document-change';
import type { gridSchemaSpecOf } from '../core/change/v4/grid';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import { composeLenses } from '../core/lens-bootstrap';
import type { CompiledEditorSchema } from '../core/schema-compiler';
import type { schemaSetValuedResolver } from '../core/schema-compiler/properties';
import type {
  Editor,
  EditorDocumentValue,
  PersistedDocument,
} from '../interfaces/editor';
import type { EditorLens } from '../interfaces/lens';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeleton,
} from '../sync/wire/skeleton';
import type { CloudSafePolicy } from './frontmatter-cloud-safe';
import type { WorkspaceGraphStore } from './graph';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocId,
  DocProjectionSpec,
  DocSummary,
  DocSummaryInput,
  Workspace,
  WorkspaceDelta,
  WorkspaceDocDelta,
  WorkspaceOpenOptions,
  WorkspaceSubmitCreateEntry,
  WorkspaceSubmitReceipt,
  WorkspaceWireClientMessage,
} from './types';
import type {
  InternalHandle,
  PreparedWorkspaceDispatch,
} from './workspace-helpers';

export type InternalSkeletonView = Readonly<{
  close: () => void;
  markInvalidated: () => void;
  markRevoked: () => void;
}>;

export type CrossTabCohortCommitDoc = Readonly<{
  baseDoc?: EditorDocumentValue;
  baseVersion?: number;
  change?: DocumentChangeJson;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate?: boolean;
  summary: DocSummary;
}>;

export type MutablePendingCohortDoc = {
  change?: DocumentChange;
  docId: DocId;
  document: EditorDocumentValue;
  isCreate: boolean;
  summary: DocSummary;
};

export type CohortRebaseContext = Readonly<{
  inFlightDocById: ReadonlyMap<DocId, MutablePendingCohortDoc>;
  isOwnEcho: boolean;
  queuedDocsById: ReadonlyMap<DocId, MutablePendingCohortDoc[]>;
}>;

export type CrossTabCohortAuthoritativeOp =
  | Readonly<{
      docId: DocId;
      document: EditorDocumentValue;
      kind: 'upsert';
      summary: DocSummary;
      version: number;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'delete';
      version: number;
    }>;

export type WorkspaceCohortBridge = Readonly<{
  destroy: () => void;
  flush: () => Promise<void>;
  getAuthoritativeVersion: (docId: DocId) => number;
  isLeader: () => boolean;
  submitCommit: (
    payload: Readonly<{
      deletes?: readonly DocId[];
      docs?: readonly CrossTabCohortCommitDoc[];
    }>
  ) => void;
}>;

export type PersistedCohortDocRef = Readonly<{
  baseSummaryMeta?: DocSummaryInput;
  chunkId: string;
  docHash: string;
  summary: DocSummary;
}>;

export type LoadedWorkspaceCohort = Readonly<{
  docs: ReadonlyMap<DocId, PersistedCohortDocRef>;
  nextIdSeq: number;
  seq: number;
}>;

export type LoadedPersistedCohortDoc = Readonly<{
  envelope: PersistedDocument;
  ref: PersistedCohortDocRef;
}>;

export type StoredCohortUpsert = Readonly<{
  baseSummaryMeta?: DocSummaryInput;
  docId: DocId;
  document?: PersistedDocument;
  expectedDocHash?: string;
  summary: DocSummary;
}>;

export type StoredCohortBatch = Readonly<{
  captureDeletes?: ReadonlyMap<
    DocId,
    (doc: PersistedDocument['document'] | null) => void
  >;
  deletes: readonly DocId[];
  nextIdSeq: number;
  upserts: readonly StoredCohortUpsert[];
}>;

export type WorkspacePersistenceRuntime = Readonly<{
  enqueueCohort: (
    batch: StoredCohortBatch,
    onSettled?: (docIds: readonly DocId[]) => void
  ) => void;
  flush: () => Promise<void>;
  hasPendingSave: (docId: DocId) => boolean;
  loadDocWithRef: (docId: DocId) => Promise<LoadedPersistedCohortDoc | null>;
  refreshFromStorage: () => Promise<
    ReadonlyArray<
      Readonly<{
        docId: DocId;
        document: EditorDocumentValue;
        summary: DocSummary;
      }>
    >
  >;
}>;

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

export type WorkspaceSkeletonHostPort = Readonly<{
  assertAlive: () => void;
  beginOpen: (docId: DocId) => void;
  createRemoteSource: () => Readonly<{
    getDocumentSkeleton: (
      docId: DocId,
      options?: Readonly<{
        expectedRevision?: string;
        layoutKey?: string;
        limit?: number;
        signal?: AbortSignal;
        start?: number;
      }>
    ) => Promise<DocumentSkeleton | null>;
    hydrateBlocks: (
      docId: DocId,
      query: DocumentBlockQuery,
      options?: Readonly<{ signal?: AbortSignal }>
    ) => Promise<DocumentBlockBatch | null>;
  }>;
  endOpen: (docId: DocId, registered: boolean, sentRemote: boolean) => void;
  hasTransport: () => boolean;
  isDestroyed: () => boolean;
  registerView: (docId: DocId, view: InternalSkeletonView) => void;
  unregisterView: (docId: DocId, view: InternalSkeletonView) => void;
}>;

export type WorkspaceBranchHostDeps<
  TEditor extends EditorRuntimeCarrier = any,
> = Readonly<{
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
  dispatchWorkspaceCommit: (prepared: PreparedWorkspaceDispatch | null) => void;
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
  runWithInternalMerge: <T>(
    internalOptions: WorkspaceInternalMergeOptions,
    fn: () => T
  ) => T;
  sendWire: (message: WorkspaceWireClientMessage) => void;
  setCommitting: (value: boolean) => void;
  teardownDeletedHandle: (
    entry: InternalHandle<TEditor>,
    options?: Readonly<{ notify?: boolean; sendDocClose?: boolean }>
  ) => void;
  updateHandleSnapshotOnly: (entry: InternalHandle<TEditor>) => void;
}>;

export type WorkspaceLocalCoordinatorCallbacks<
  TEditor extends EditorRuntimeCarrier = any,
> = Readonly<{
  applyAuthoritativeOps: (
    ops: readonly CrossTabCohortAuthoritativeOp[],
    persistOnThisTab: boolean,
    rebaseContext?: CohortRebaseContext
  ) => void;
  computeSummary: (
    docId: DocId,
    document: EditorDocumentValue,
    fallback: DocSummary
  ) => DocSummary;
  createScratchEditor: (
    docId: DocId,
    initialValue: EditorDocumentValue
  ) => TEditor;
  flushLocalPersistence: (() => Promise<void>) | undefined;
  getAuthoritativeDoc: (docId: DocId) => EditorDocumentValue | undefined;
  listLocalDocIds: () => readonly DocId[];
  listLocalDocs: () => Promise<
    ReadonlyArray<
      Readonly<{
        docId: DocId;
        document: EditorDocumentValue;
        summary: DocSummary;
      }>
    >
  >;
  loadPersistedBaseline:
    | (() => Promise<
        ReadonlyArray<
          Readonly<{
            docId: DocId;
            document: EditorDocumentValue;
            summary: DocSummary;
          }>
        >
      >)
    | undefined;
  namespace: string;
  readLocalDoc: (docId: DocId) => Promise<Readonly<{
    document: EditorDocumentValue;
    summary: DocSummary;
  }> | null>;
}>;

export type WorkspaceLocalHostPort<TEditor extends EditorRuntimeCarrier = any> =
  Readonly<{
    getCoordinatorCallbacks: () => WorkspaceLocalCoordinatorCallbacks<TEditor>;
    hasCoordinator: () => boolean;
    mountCoordinator: (bridge: WorkspaceCohortBridge) => void;
    unmountCoordinator: (bridge: WorkspaceCohortBridge) => void;
  }>;

/** Unified private runtime host registered once per `Workspace` instance. */
export type WorkspaceRuntimeHost<TEditor extends EditorRuntimeCarrier = any> =
  Readonly<{
    branch: WorkspaceBranchHostDeps<TEditor>;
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
    local: WorkspaceLocalHostPort<TEditor>;
    readDocumentEnvelope: (docId: DocId) => Promise<PersistedDocument | null>;
    registerTracker: (predicate: WorkspaceUndoTrackPredicate) => () => void;
    skeleton: WorkspaceSkeletonHostPort;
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
