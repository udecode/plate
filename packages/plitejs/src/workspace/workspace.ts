import {
  getAuthoredSyncCapability,
  withAuthoredPreLiftedProposal,
} from '../core/authored-runtime';
import { createBranch, runWithInternalBranchMergePolicy } from '../core/branch';
import {
  DocumentChange,
  documentChangeBetween,
  isInternalDocumentChangeNoop,
  isInternalRecordsOnlyChange,
  rebaseDocumentChange,
} from '../core/change/document-change';
import { cloneJson, jsonEqual } from '../core/change/json';
import type { JsonEditorValue } from '../core/change/tokens';
import { gridSchemaSpecOf } from '../core/change/v4/grid';
import { isInternalRecordSet } from '../core/change/v4/types';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  setEditorRuntime,
} from '../core/editor-runtime';
import { composeLenses } from '../core/lens-bootstrap';
import { getOwnerStore, syncInternalConverge } from '../core/owner-store';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { AUTHORED_INTERNAL_RECORD_SETS } from '../core/record-policy';
import {
  getRecordText,
  getValueRecords,
  recordOpsBetween,
  type RecordStore,
} from '../core/record-store';
import {
  type CompiledEditorSchema,
  isPersistedSchemaCompatible,
  isSchemaMismatchError,
} from '../core/schema-compiler';
import { schemaSetValuedResolver } from '../core/schema-compiler/properties';
import { EditorSchemaValidationError } from '../core/schema-validation';
import { runWithCohortObserverGuard } from '../core/transaction-runner';
import { createEditorView } from '../editor-runtime-view';
import type {
  EditorBranch,
  EditorBranchCheckpoint,
  EditorBranchDiff,
} from '../interfaces/branch';
import type {
  Editor,
  EditorDocumentValue,
  EditorView,
  PersistedDocument,
  PluginsOf,
  ValueOf,
} from '../interfaces/editor';
import type { EditorIndex, IndexReadContext } from '../interfaces/index-engine';
import type { EditorLens } from '../interfaces/lens';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { SYNC_REBASE } from '../sync/wire/protocol';
import {
  buildIndexedDocumentBlocks,
  type DocumentBlockBatch,
  type DocumentSkeleton,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../sync/wire/skeleton';
import {
  attachMemoryGovernor,
  attachTelemetry,
  getAttachedMemoryGovernor,
  getAttachedTelemetrySink,
  registerMemoryGovernorHost,
  registerTelemetryHost,
  type InternalTelemetrySink,
} from '../telemetry/internal';
import type { MemoryPressureGovernor } from '../telemetry/types';
import {
  attachWorkspaceCohortCoordinator,
  type CohortRebaseContext,
  type CrossTabCohortAuthoritativeOp,
  type CrossTabCohortCommitDoc,
  type WorkspaceCohortBridge,
} from './coordinated-cohort';
import {
  registerWorkspaceDiagnosticsHost,
  type WorkspaceHandleLifecycleEvent,
} from './diagnostics-host';
import { assertClosedWorkspaceOptions, WorkspaceError } from './errors';
import {
  type CloudSafePolicy,
  inspectDocumentMetaCloudSafe,
} from './frontmatter-cloud-safe';
import { WorkspaceGraphStore } from './graph';
import {
  createEphemeralWorkspaceIndexReader,
  WorkspaceIndexRuntime,
} from './index-engine';
import {
  createDocSummaryIndex,
  defaultDocProjection,
  normalizeDocSummary,
  summaryContentEqual,
} from './projection';
import { assertValidShapeFilter, evaluateShapeFilter } from './shape-filter';
import { createDocumentSkeletonView } from './skeleton-view';
import {
  createWorkspacePersistenceRuntime,
  loadCommittedWorkspaceCohort,
  type LoadedPersistedCohortDoc,
  type LoadedWorkspaceCohort,
  type StoredCohortUpsert,
  type WorkspacePersistenceRuntime,
} from './storage-cohort';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocHandleSnapshot,
  DocHandleStatus,
  DocId,
  DocSummary,
  DocSummaryInput,
  DocumentBlockSource,
  DocumentSkeletonView,
  DocUrl,
  OpenDocumentSkeletonOptions,
  OpenWorkspaceOptions,
  ShapeCursor,
  ShapeSpec,
  ShapeSubscriptionStatus,
  StagedDoc,
  Workspace,
  WorkspaceBranch,
  WorkspaceBranchCheckpoint,
  WorkspaceBranchConflict,
  WorkspaceBranchMergeResult,
  WorkspaceCommit,
  WorkspaceDelta,
  WorkspaceDocCohortOp,
  WorkspaceDocDelta,
  WorkspaceLinkRef,
  WorkspaceOpenOptions,
  WorkspaceRecordDelta,
  WorkspaceShapeSnapshot,
  WorkspaceShapeSubscription,
  WorkspaceSubmitCreateEntry,
  WorkspaceSubmitDocEntry,
  WorkspaceSubmitReceipt,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from './types';
import {
  registerWorkspaceUndoHost,
  type WorkspaceInternalMergeOptions,
  type WorkspaceRecordedCohort,
  type WorkspaceRecordedCreatedDoc,
  type WorkspaceRecordedDeletedDoc,
  type WorkspaceRecordedModifiedDoc,
  type WorkspaceUndoTrackPredicate,
} from './undo-host';
import {
  formatDocUrl,
  isValidDocId,
  parseDocId,
  resolveDocIdInput,
} from './url';

const DEFAULT_MAX_OPEN_DOCS = 64;
const UNCHANGED_RECORD_DELTA: WorkspaceRecordDelta = Object.freeze({
  kind: 'unchanged',
});
const REPLACE_RECORD_DELTA: WorkspaceRecordDelta = Object.freeze({
  kind: 'replace',
});

const extractPublicRecordDelta = (
  before: RecordStore,
  after: RecordStore
): WorkspaceRecordDelta => {
  if (before === after) return UNCHANGED_RECORD_DELTA;
  const ops = recordOpsBetween(before, after);

  if (ops.size === 0) return UNCHANGED_RECORD_DELTA;

  let out: Record<string, Readonly<Record<string, string | null>>> | null =
    null;

  for (const [setName, writes] of ops) {
    if (
      isInternalRecordSet(setName) ||
      AUTHORED_INTERNAL_RECORD_SETS.has(setName)
    ) {
      continue;
    }

    const setWrites: Record<string, string | null> = Object.create(null);
    let count = 0;

    for (const [id, text] of writes) {
      setWrites[id] = text;
      count += 1;
    }

    if (count > 0) {
      out ??= Object.create(null);
      if (out !== null) {
        out[setName] = Object.freeze(setWrites);
      }
    }
  }

  return out === null
    ? UNCHANGED_RECORD_DELTA
    : Object.freeze({ kind: 'ops', ops: Object.freeze(out) });
};
const DEFAULT_RESOLVE_MAX_DOCS = 32;
const CREATE_WORKSPACE_ALLOWED_KEYS = new Set([
  'coordinator',
  'createEditor',
  'createId',
  'maxOpenDocs',
  'projection',
  'transport',
]);
const OPEN_WORKSPACE_ALLOWED_KEYS = new Set([
  'coordinator',
  'createEditor',
  'createId',
  'maxOpenDocs',
  'namespace',
  'projection',
  'storage',
  'transport',
]);
const CREATE_DOC_ALLOWED_KEYS = new Set(['id', 'initialValue', 'summary']);
const OPEN_DOC_ALLOWED_KEYS = new Set(['lens', 'resolve', 'signal']);
const OPEN_SKELETON_ALLOWED_KEYS = new Set([
  'defaultBlockHeight',
  'layoutKey',
  'limit',
  'localSource',
  'maxCachedBlocks',
  'signal',
  'start',
]);
const SHAPE_SPEC_ALLOWED_KEYS = new Set(['where']);
const MERGE_ALLOWED_KEYS = new Set([
  'author',
  'dryRun',
  'origin',
  'resolutions',
  'strategy',
  'txid',
  'validate',
]);
const REBASE_ALLOWED_KEYS = new Set(['dryRun', 'resolutions', 'strategy']);
const BLOCKED_STAGED_DOC_KEYS = new Set<PropertyKey>([
  'checkpoint',
  'destroy',
  'merge',
  'rebase',
  'restore',
]);

const toAbortError = (signal: AbortSignal, fallback: string): Error =>
  signal.reason instanceof Error ? signal.reason : new Error(fallback);

const createConfinedStagedDoc = <TEditor extends EditorRuntimeCarrier>(
  branch: EditorBranch<TEditor>
): StagedDoc<TEditor> => {
  const proxy = new Proxy(branch, {
    get(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return undefined;

      return Reflect.get(target, prop, target);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return undefined;

      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      if (BLOCKED_STAGED_DOC_KEYS.has(prop)) return false;

      return Reflect.has(target, prop);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target).filter(
        (key) => !BLOCKED_STAGED_DOC_KEYS.has(key)
      );
    },
  });

  const rawBranch = branch as unknown as Editor;

  setEditorRuntime(
    proxy as unknown as Editor,
    getEditorRuntime(rawBranch),
    getEditorRuntimeOwner(rawBranch),
    getEditorRuntimeRoot(rawBranch)
  );

  return proxy;
};

type InternalHandle<TEditor extends EditorRuntimeCarrier> = {
  baseSummaryMeta?: DocSummaryInput;
  confirmedDoc?: EditorDocumentValue;
  dirty: boolean;
  editor: TEditor | null;
  evictedDocument?: PersistedDocument;
  generation: number;
  grantGeneration: number;
  handle: DocHandle<TEditor>;
  incarnation: number;
  lastAuthoritativeDoc?: EditorDocumentValue;
  transportBlocked?: boolean;
  id: DocId;
  lens?: EditorLens;
  listeners: Set<() => void>;
  pendingWaiters: Array<
    Readonly<{
      reject: (error: unknown) => void;
      resolve: (handle: DocHandle<TEditor>) => void;
    }>
  >;
  retainCount: number;
  serverVersion: number;
  skipNextCommitCount: number;
  snapshot: DocHandleSnapshot<TEditor>;
  status: DocHandleStatus;
  stopEditorSub: (() => void) | null;
  summary: DocSummary | null;
  summaryIndex: EditorIndex<DocSummaryInput> | null;
  url: DocUrl;
};

type InternalShapeSub = {
  closed: boolean;
  cursor: ShapeCursor | null;
  id: string;
  listeners: Set<() => void>;
  liveWaiters: Array<
    Readonly<{ reject: (error: unknown) => void; resolve: () => void }>
  >;
  matchedSummaries: Map<DocId, DocSummary>;
  snapshot: WorkspaceShapeSnapshot;
  spec: ShapeSpec;
  status: ShapeSubscriptionStatus;
  subscription: WorkspaceShapeSubscription;
};

type QueuedSubmit = {
  creates: readonly WorkspaceSubmitCreateEntry[];
  deleteWasReady: ReadonlyMap<DocId, boolean>;
  deletes: readonly DocId[];
  docs: Array<{ change: DocumentChange; docId: DocId }>;
  grantGeneration: number;
  onRefused?: (
    receipt: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>
  ) => void;
  txid: string;
};

const makeInitialSnapshot = <TEditor extends EditorRuntimeCarrier>(
  status: DocHandleStatus,
  summary: DocSummary | null,
  editor: TEditor | null
): DocHandleSnapshot<TEditor> => {
  if (status === 'ready' && editor !== null && summary !== null) {
    return Object.freeze({ editor, status: 'ready', summary });
  }
  if (status === 'opening') {
    return Object.freeze({ editor: null, status: 'opening', summary });
  }
  if (status === 'unavailable') {
    return Object.freeze({
      editor: null,
      status: 'unavailable',
      summary: null,
    });
  }

  return Object.freeze({ editor: null, status: 'idle', summary });
};

const makeShapeSnapshot = (
  status: ShapeSubscriptionStatus,
  cursor: ShapeCursor | null,
  matchedSummaries: ReadonlyMap<DocId, DocSummary>
): WorkspaceShapeSnapshot => {
  const docs = [...matchedSummaries.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  );

  return Object.freeze({
    cursor,
    docs: Object.freeze(docs),
    status,
  });
};

const linkIdentityKey = (link: WorkspaceLinkRef): string =>
  link.resolved
    ? `r|${link.targetId}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}`
    : `u|${link.unresolvedTarget}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}|${link.label ?? ''}`;

const mergeSummaryLinks = (
  projectedLinks: readonly WorkspaceLinkRef[] | undefined,
  baseLinks: readonly WorkspaceLinkRef[] | undefined
): readonly WorkspaceLinkRef[] | undefined => {
  if (!baseLinks || baseLinks.length === 0) return projectedLinks;
  if (!projectedLinks || projectedLinks.length === 0) return baseLinks;

  const seen = new Set<string>();
  const merged: WorkspaceLinkRef[] = [];

  for (const link of baseLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }
  for (const link of projectedLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }

  return merged;
};

const mergeSummaryMeta = (
  projected: DocSummaryInput,
  baseMeta?: DocSummaryInput
): DocSummaryInput => {
  if (!baseMeta) return projected;

  return {
    aliases:
      projected.aliases !== undefined ? projected.aliases : baseMeta.aliases,
    collection: projected.collection ?? baseMeta.collection,
    links: mergeSummaryLinks(projected.links, baseMeta.links),
    properties:
      projected.properties !== undefined
        ? { ...baseMeta.properties, ...projected.properties }
        : baseMeta.properties,
    tags: projected.tags !== undefined ? projected.tags : baseMeta.tags,
    title: projected.title !== undefined ? projected.title : baseMeta.title,
  };
};

/**
 * Creates a neutral, pure-TypeScript multi-document `Workspace` managing lazy
 * `DocHandle` lifecycles, bounded LRU editor eviction, early-cutoff `#2`
 * summary projections, incremental backlink graphs, reactive cross-document
 * indexes, Electric-style Shape partial sync, and atomic multi-document branches.
 */
export const createWorkspace = <TEditor extends EditorRuntimeCarrier = Editor>(
  options: CreateWorkspaceOptions<TEditor>
): Workspace<TEditor> => {
  assertClosedWorkspaceOptions(
    options,
    CREATE_WORKSPACE_ALLOWED_KEYS,
    'createWorkspace'
  );

  return createWorkspaceInternal(options);
};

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

const workspaceBridgePortRegistry = new WeakMap<
  object,
  WorkspaceInternalBridgePort
>();

/** Internal friend port used by `WorkspaceFilesystemBridge` inside `plitejs/workspace`. */
export const getWorkspaceBridgePort = (
  workspace: object
): WorkspaceInternalBridgePort | undefined =>
  workspaceBridgePortRegistry.get(workspace);

/**
 * Opens a durable local-first `Workspace` backed by a lock-free `StorageAdapter`.
 * Hydrates the latest committed cohort manifest, `DocSummary` graph, and `DocId` sequence
 * BEFORE resolving so synchronous `list()`, `graph`, `readIndex()`, and `create()` APIs
 * never race with background loading.
 */
export const openWorkspace = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: OpenWorkspaceOptions<TEditor>
): Promise<Workspace<TEditor>> => {
  assertClosedWorkspaceOptions(
    options,
    OPEN_WORKSPACE_ALLOWED_KEYS,
    'openWorkspace'
  );
  const namespace = options.namespace ?? 'workspace';
  const loadedCohort = await loadCommittedWorkspaceCohort(
    options.storage,
    namespace
  );
  const persistence = createWorkspacePersistenceRuntime(
    options.storage,
    namespace,
    loadedCohort
  );

  return createWorkspaceInternal(options, {
    loadedCohort,
    namespace,
    persistence,
  });
};

const createWorkspaceInternal = <TEditor extends EditorRuntimeCarrier = Editor>(
  options: CreateWorkspaceOptions<TEditor>,
  durable?: Readonly<{
    loadedCohort: LoadedWorkspaceCohort;
    namespace?: string;
    persistence: WorkspacePersistenceRuntime;
  }>
): Workspace<TEditor> => {
  if (typeof options.createEditor !== 'function') {
    throw new TypeError('createWorkspace requires a createEditor function.');
  }
  const persistence = durable?.persistence;

  const projection = options.projection ?? defaultDocProjection;
  const maxOpenDocs =
    options.maxOpenDocs === undefined
      ? DEFAULT_MAX_OPEN_DOCS
      : options.maxOpenDocs === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(1, Math.floor(options.maxOpenDocs));

  let idSeq = 0;
  let nextDocIncarnation = 0;
  const mintDocIncarnation = (): number => {
    nextDocIncarnation += 1;

    return nextDocIncarnation;
  };
  let cohortTxSeq = 0;
  const mintCohortTxId = (): string => {
    cohortTxSeq += 1;

    return `wtx-${cohortTxSeq}`;
  };
  const cohortListeners = new Set<(cohort: WorkspaceRecordedCohort) => void>();
  const destroyListeners = new Set<() => void>();
  const handleLifecycleListeners = new Set<
    (event: WorkspaceHandleLifecycleEvent) => void
  >();
  const notifyHandleLifecycle = (event: WorkspaceHandleLifecycleEvent) => {
    for (const listener of [...handleLifecycleListeners]) {
      try {
        listener(event);
      } catch {
        // Ignore diagnostic lifecycle listener errors during hydration/eviction.
      }
    }
  };
  const undoTrackers = new Set<WorkspaceUndoTrackPredicate>();
  const isTrackedByUndoManager = (
    author: string | undefined,
    origin: string | undefined,
    docIds: readonly DocId[]
  ): boolean => {
    for (const pred of undoTrackers) {
      if (pred({ author, docIds, origin })) return true;
    }

    return false;
  };
  let activeInternalMerge: WorkspaceInternalMergeOptions | null = null;
  const instanceTxPrefix = (() => {
    const bytes = new Uint8Array(4);

    crypto.getRandomValues(bytes);
    let hex = '';

    for (const byte of bytes) {
      hex += byte.toString(16).padStart(2, '0');
    }

    return `tx-${hex}`;
  })();
  let cohortBridge: WorkspaceCohortBridge | null = null;
  let forceLeaderPersist = false;
  const tabIdPrefix = durable
    ? (() => {
        const bytes = new Uint8Array(4);

        crypto.getRandomValues(bytes);
        let hex = '';

        for (const byte of bytes) {
          hex += byte.toString(16).padStart(2, '0');
        }

        return `doc-${hex}-`;
      })()
    : 'doc-';
  const mintDocId = (): DocId => {
    if (options.createId) {
      const candidate = options.createId();

      if (!isValidDocId(candidate)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `createId() returned invalid DocId "${String(candidate)}".`
        );
      }

      return candidate;
    }

    let candidate: DocId | null = null;

    while (candidate === null || handles.has(candidate)) {
      idSeq += 1;
      candidate = parseDocId(`${tabIdPrefix}${idSeq}`);
    }

    return candidate;
  };

  const graph = new WorkspaceGraphStore();
  const indexRuntime = new WorkspaceIndexRuntime(graph);
  const handles = new Map<DocId, InternalHandle<TEditor>>();
  type InternalSchemaContext = Readonly<{
    compiledSchema: CompiledEditorSchema;
    gridSpec: ReturnType<typeof gridSchemaSpecOf>;
    isSetValued: ReturnType<typeof schemaSetValuedResolver>;
    schemaIdentity: EditorSchemaIdentity;
    validateDocument: (doc: EditorDocumentValue) => void;
  }>;
  const schemaContextByDoc = new Map<DocId, InternalSchemaContext>();
  const extractSchemaContextFromEditor = (
    editor: TEditor
  ): InternalSchemaContext => {
    const owner = getEditorRuntimeOwner(editor);
    const compiledSchema = getCompiledEditorSchema(owner);
    const schemaApi: Readonly<{
      assertDocument: (doc: EditorDocumentValue) => void;
      identity: () => EditorSchemaIdentity;
    }> = owner.read.schema;

    return Object.freeze({
      compiledSchema,
      gridSpec: gridSchemaSpecOf(compiledSchema),
      isSetValued: schemaSetValuedResolver(compiledSchema),
      schemaIdentity: schemaApi.identity(),
      validateDocument: (doc: EditorDocumentValue) => {
        schemaApi.assertDocument(doc);
      },
    });
  };
  const lruOrder = new Set<DocId>();
  const coveringShapes = new Map<DocId, Set<string>>();
  const shapeSubs = new Map<string, InternalShapeSub>();
  type InternalSkeletonView = ReturnType<typeof createDocumentSkeletonView>;
  const activeSkeletonViews = new Map<DocId, Set<InternalSkeletonView>>();
  const skeletonGovernorDisposers = new WeakMap<object, () => void>();
  const cachedEditorJsonBytes = new WeakMap<Editor, number>();
  const editorByteCommitUnsubs = new WeakMap<Editor, () => void>();
  const cachedEvictedDocBytes = new WeakMap<object, number>();

  const attachSkeletonGovernor = (
    view: InternalSkeletonView,
    governor: MemoryPressureGovernor
  ): void => {
    skeletonGovernorDisposers.get(view)?.();
    skeletonGovernorDisposers.set(view, attachMemoryGovernor(view, governor));
  };

  const detachSkeletonGovernor = (view: InternalSkeletonView): void => {
    skeletonGovernorDisposers.get(view)?.();
    skeletonGovernorDisposers.delete(view);
  };

  const clearEditorByteTracking = (editorObj: Editor): void => {
    editorByteCommitUnsubs.get(editorObj)?.();
    editorByteCommitUnsubs.delete(editorObj);
    cachedEditorJsonBytes.delete(editorObj);
  };
  const pendingSkeletonOpens = new Map<DocId, number>();
  const pendingSkeletonRequests = new Map<
    string,
    {
      docId: DocId;
      grantGeneration: number;
      reject: (error: Error) => void;
      resend: () => void;
      resolve: (skeleton: DocumentSkeleton | null) => void;
    }
  >();
  const pendingBlocksRequests = new Map<
    string,
    {
      docId: DocId;
      grantGeneration: number;
      reject: (error: Error) => void;
      resend: () => void;
      resolve: (batch: DocumentBlockBatch | null) => void;
    }
  >();
  let skeletonReqSeq = 0;
  const workspaceListeners = new Set<(commit: WorkspaceCommit) => void>();
  const workspaceDeltaListeners = new Set<(delta: WorkspaceDelta) => void>();
  const submitQueue: QueuedSubmit[] = [];
  let inFlightSubmit: QueuedSubmit | null = null;

  let destroyed = false;
  let committing = false;
  let applyingRemote = false;
  let workspaceRevision = 0;
  let deltaSeq = 0;
  let shapeSubSeq = 0;
  let txSeq = 0;
  let latestGrantGeneration = 0;

  const assertAlive = (): void => {
    if (destroyed) {
      throw new WorkspaceError('destroyed', 'Workspace has been destroyed.');
    }
  };

  const updateHandleSnapshotOnly = (entry: InternalHandle<TEditor>): void => {
    entry.snapshot = makeInitialSnapshot(
      entry.status,
      entry.summary,
      entry.editor
    );
  };

  const flushHandleNotifications = (
    entries: Iterable<InternalHandle<TEditor>>
  ): void => {
    const seen = new Set<InternalHandle<TEditor>>();

    for (const entry of entries) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      updateHandleSnapshotOnly(entry);
      for (const listener of [...entry.listeners]) {
        listener();
      }
      if (entry.status === 'ready' || entry.status === 'unavailable') {
        const waiters = entry.pendingWaiters.splice(0);

        for (const waiter of waiters) {
          waiter.resolve(entry.handle);
        }
      }
    }
  };

  const notifyHandle = (entry: InternalHandle<TEditor>): void => {
    flushHandleNotifications([entry]);
  };

  const notifyShapeSub = (sub: InternalShapeSub): void => {
    sub.snapshot = makeShapeSnapshot(
      sub.status,
      sub.cursor,
      sub.matchedSummaries
    );
    for (const listener of [...sub.listeners]) {
      listener();
    }
    if (sub.status === 'live') {
      const waiters = sub.liveWaiters.splice(0);

      for (const waiter of waiters) {
        waiter.resolve();
      }
    }
  };

  type PreparedWorkspaceDispatch = Readonly<{
    commit: WorkspaceCommit;
    indexListeners: ReadonlyArray<() => void>;
    updatedShapeSubs: readonly InternalShapeSub[];
  }>;

  const pendingLocalOpens = new Map<DocId, Promise<DocHandle<TEditor>>>();

  const classifyWorkspaceEditorError = (
    docId: DocId,
    error: unknown,
    treatValidationAsCorruptStorage: boolean
  ): unknown => {
    if (error instanceof WorkspaceError) return error;
    if (isSchemaMismatchError(error)) {
      return new WorkspaceError('schema-mismatch', error.message, { docId });
    }
    if (
      treatValidationAsCorruptStorage &&
      error instanceof EditorSchemaValidationError
    ) {
      return new WorkspaceError('corrupt-storage', error.message, { docId });
    }

    return error;
  };

  const enqueuePersistenceCohort = (
    upsertIds: Iterable<DocId>,
    deleteIds: readonly DocId[],
    expectedDocHashes?: ReadonlyMap<DocId, string>,
    captureDeletes?: ReadonlyMap<
      DocId,
      (doc: EditorDocumentValue | null) => void
    >
  ): void => {
    if (!persistence) return;
    if (cohortBridge && !forceLeaderPersist) return;
    const seen = new Set<DocId>();
    const cohortUpserts: StoredCohortUpsert[] = [];

    for (const id of upsertIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = handles.get(id);

      if (!entry?.summary) continue;
      const docValue: PersistedDocument | undefined =
        entry.editor !== null
          ? (entry.editor as unknown as Editor).read.persisted()
          : entry.evictedDocument;
      const expectedDocHash = expectedDocHashes?.get(id);

      entry.dirty = true;
      cohortUpserts.push({
        ...(entry.baseSummaryMeta !== undefined
          ? { baseSummaryMeta: entry.baseSummaryMeta }
          : {}),
        docId: id,
        ...(docValue !== undefined ? { document: docValue } : {}),
        ...(expectedDocHash !== undefined ? { expectedDocHash } : {}),
        summary: entry.summary,
      });
    }

    if (cohortUpserts.length === 0 && deleteIds.length === 0) return;

    persistence.enqueueCohort(
      {
        ...(captureDeletes && captureDeletes.size > 0
          ? { captureDeletes }
          : {}),
        deletes: deleteIds,
        nextIdSeq: idSeq,
        upserts: cohortUpserts,
      },
      (settledIds) => {
        for (const settledId of settledIds) {
          const entry = handles.get(settledId);

          if (!entry) continue;
          entry.dirty =
            hasPendingSubmitFor(settledId) ||
            persistence.hasPendingSave(settledId);
          if (
            entry.status === 'idle' &&
            entry.editor === null &&
            !entry.dirty
          ) {
            entry.evictedDocument = undefined;
          }
        }
        enforceLruBudget();
      }
    );
  };

  const commitWorkspaceState = (params: {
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
  }): PreparedWorkspaceDispatch | null => {
    const added = Object.freeze([...(params.added ?? [])]);
    const updated = Object.freeze([...(params.updated ?? [])]);
    const removed = Object.freeze([...(params.removed ?? [])]);
    const revoked = Object.freeze([...(params.revoked ?? [])]);
    const persistDocs = params.persistDocs ?? [];
    const changedSet = new Set<DocId>([
      ...added,
      ...updated,
      ...removed,
      ...revoked,
    ]);

    if (changedSet.size === 0) {
      if (!params.skipPersistence && persistDocs.length > 0) {
        enqueuePersistenceCohort(persistDocs, []);
      }

      return null;
    }

    const upserts: DocSummary[] = [];
    const deletes: DocId[] = [...removed, ...revoked];

    for (const id of [...added, ...updated]) {
      const entry = handles.get(id);

      if (entry?.summary) {
        upserts.push(entry.summary);
      }
    }

    const delta = graph.applyBatch(upserts, deletes);
    const indexListeners = indexRuntime.applyGraphDelta(delta);

    if (!params.skipPersistence) {
      enqueuePersistenceCohort(
        [...added, ...updated, ...persistDocs],
        deletes,
        undefined,
        params.captureDeletes
      );
    }
    const updatedShapeSubs: InternalShapeSub[] = [];

    if (!transportConn && shapeSubs.size > 0) {
      for (const sub of shapeSubs.values()) {
        if (sub.closed) continue;
        let subChanged = false;

        for (const id of [...removed, ...revoked]) {
          if (sub.matchedSummaries.delete(id)) subChanged = true;
        }
        for (const id of [...added, ...updated]) {
          const summary = graph.getSummary(id);

          if (
            summary &&
            (!sub.spec.where || evaluateShapeFilter(summary, sub.spec.where))
          ) {
            sub.matchedSummaries.set(id, summary);
            subChanged = true;
          } else if (sub.matchedSummaries.delete(id)) {
            subChanged = true;
          }
        }
        if (subChanged) {
          sub.snapshot = makeShapeSnapshot(
            sub.status,
            sub.cursor,
            sub.matchedSummaries
          );
          updatedShapeSubs.push(sub);
        }
      }
    }

    workspaceRevision += 1;
    const commit: WorkspaceCommit = Object.freeze({
      added,
      ...(params.author !== undefined ? { author: params.author } : {}),
      changed: Object.freeze([...changedSet]),
      ...(params.origin !== undefined ? { origin: params.origin } : {}),
      removed,
      revoked,
      revision: workspaceRevision,
      ...(params.txid !== undefined ? { txid: params.txid } : {}),
      updated,
    });

    return { commit, indexListeners, updatedShapeSubs };
  };

  const dispatchWorkspaceCommit = (
    prepared: PreparedWorkspaceDispatch | null
  ): void => {
    if (!prepared) return;
    for (const sub of prepared.updatedShapeSubs) {
      notifyShapeSub(sub);
    }
    for (const listener of prepared.indexListeners) {
      listener();
    }
    for (const listener of [...workspaceListeners]) {
      listener(prepared.commit);
    }
  };

  const emitWorkspaceCommit = (params: {
    added?: readonly DocId[];
    author?: string;
    origin?: string;
    removed?: readonly DocId[];
    revoked?: readonly DocId[];
    txid?: string;
    updated?: readonly DocId[];
  }): void => {
    dispatchWorkspaceCommit(commitWorkspaceState(params));
  };

  const prepareWorkspaceDelta = (
    entries: readonly WorkspaceDocDelta[],
    meta?: Readonly<{ author?: string; origin?: string; txid?: string }>
  ): WorkspaceDelta | null => {
    if (entries.length === 0) return null;
    deltaSeq += 1;

    return Object.freeze({
      ...(meta?.author !== undefined ? { author: meta.author } : {}),
      deltaSeq,
      entries: Object.freeze([...entries]),
      grantGeneration: latestGrantGeneration,
      ...(meta?.origin !== undefined ? { origin: meta.origin } : {}),
      ...(meta?.txid !== undefined ? { txid: meta.txid } : {}),
    });
  };

  const pendingDeltaQueue: WorkspaceDelta[] = [];
  let dispatchingDelta = false;

  const dispatchWorkspaceDelta = (delta: WorkspaceDelta | null): void => {
    if (!delta) return;
    pendingDeltaQueue.push(delta);
    if (dispatchingDelta) return;
    dispatchingDelta = true;
    try {
      while (pendingDeltaQueue.length > 0) {
        const next = pendingDeltaQueue.shift();

        if (!next || workspaceDeltaListeners.size === 0) continue;
        for (const listener of [...workspaceDeltaListeners]) {
          try {
            listener(next);
          } catch {
            // Isolate disposable delta consumers so they cannot abort workspace commits or transport submits.
          }
        }
      }
    } finally {
      dispatchingDelta = false;
    }
  };

  const emitWorkspaceDelta = (
    entries: readonly WorkspaceDocDelta[],
    meta?: Readonly<{ author?: string; origin?: string; txid?: string }>
  ): void => {
    dispatchWorkspaceDelta(prepareWorkspaceDelta(entries, meta));
  };

  const clearShapeCoverage = (
    sub: InternalShapeSub,
    clearRetained = false
  ): Readonly<{
    deltaRemoved: DocId[];
    notifyHandles: Array<InternalHandle<TEditor>>;
    removed: DocId[];
  }> => {
    const removed: DocId[] = [];
    const deltaRemoved: DocId[] = [];
    const notifyHandles: Array<InternalHandle<TEditor>> = [];

    for (const id of [...sub.matchedSummaries.keys()]) {
      const shapes = coveringShapes.get(id);

      if (shapes) {
        shapes.delete(sub.id);
        if (shapes.size === 0) {
          coveringShapes.delete(id);
          const entry = handles.get(id);

          if (entry && entry.status !== 'ready') {
            deltaRemoved.push(id);
            if (clearRetained || entry.retainCount === 0) {
              entry.summary = null;
              updateHandleSnapshotOnly(entry);
              notifyHandles.push(entry);
              removed.push(id);
            }
          }
        }
      }
    }
    sub.matchedSummaries.clear();

    return { deltaRemoved, notifyHandles, removed };
  };

  const hasPendingSubmitFor = (docId: DocId): boolean => {
    const check = (item: QueuedSubmit | null): boolean => {
      if (!item) return false;
      if (item.docs.some((d) => d.docId === docId)) return true;
      if (item.creates.some((c) => c.docId === docId)) return true;
      if (item.deletes.includes(docId)) return true;

      return false;
    };

    if (check(inFlightSubmit)) return true;

    return submitQueue.some((item) => check(item));
  };

  const touchLru = (id: DocId): void => {
    lruOrder.delete(id);
    lruOrder.add(id);
  };

  const evictHandleInternal = (
    entry: InternalHandle<TEditor>,
    force = false
  ): boolean => {
    if (entry.status !== 'ready' || entry.editor === null) return false;
    if (!force && (entry.retainCount > 0 || entry.dirty || committing)) {
      return false;
    }
    entry.stopEditorSub?.();
    entry.stopEditorSub = null;
    const oldEditor = entry.editor;

    if (
      !transportConn &&
      (!persistence || entry.dirty || cohortListeners.size > 0)
    ) {
      entry.evictedDocument = cloneJson(
        (oldEditor as unknown as Editor).read.persisted()
      );
    }
    entry.editor = null;
    entry.summaryIndex = null;
    entry.generation += 1;
    schemaContextByDoc.delete(entry.id);
    lruOrder.delete(entry.id);
    if (transportConn) {
      transportConn.send({ docId: entry.id, type: 'doc-close' });
    }
    notifyHandleLifecycle(
      Object.freeze({
        docId: entry.id,
        editor: oldEditor as unknown as Editor,
        kind: 'beforeEvict' as const,
      })
    );
    try {
      (oldEditor as unknown as Editor).destroy();
    } catch {
      // Ignore editor teardown errors during eviction.
    }
    entry.status = 'idle';
    notifyHandle(entry);

    return true;
  };

  const enforceLruBudget = (protectId?: DocId): void => {
    if (!Number.isFinite(maxOpenDocs)) return;
    if (lruOrder.size <= maxOpenDocs) return;

    for (const candidateId of [...lruOrder]) {
      if (lruOrder.size <= maxOpenDocs) break;
      if (candidateId === protectId) continue;
      const candidate = handles.get(candidateId);

      if (!candidate) {
        lruOrder.delete(candidateId);
        continue;
      }
      evictHandleInternal(candidate, false);
    }
  };

  const computeSummaryFromEditor = (
    entry: InternalHandle<TEditor>,
    editor: TEditor
  ): DocSummary => {
    const summaryIndex =
      entry.summaryIndex ?? createDocSummaryIndex(entry.id, projection);

    entry.summaryIndex = summaryIndex;
    const projectedInput = (editor as unknown as Editor).read.index(
      summaryIndex
    );
    const merged = mergeSummaryMeta(projectedInput, entry.baseSummaryMeta);
    const nextRev = (entry.summary?.summaryRevision ?? 0) + 1;
    const candidate = normalizeDocSummary(entry.id, merged, nextRev);

    if (entry.summary && summaryContentEqual(entry.summary, candidate)) {
      return entry.summary;
    }

    return candidate;
  };

  const sendWire = (message: WorkspaceWireClientMessage): void => {
    transportConn?.send(message);
  };

  const sendQueuedSubmit = (next: QueuedSubmit): void => {
    const wireDocs: WorkspaceSubmitDocEntry[] = next.docs.map((item) => {
      const entry = handles.get(item.docId);

      return {
        baseVersion: entry?.serverVersion ?? 1,
        change: item.change.toJSON(),
        docId: item.docId,
      };
    });

    sendWire({
      ...(next.creates.length > 0 ? { creates: next.creates } : {}),
      ...(next.deletes.length > 0 ? { deletes: next.deletes } : {}),
      docs: wireDocs,
      ...(latestGrantGeneration > 0
        ? { grantGeneration: latestGrantGeneration }
        : {}),
      txid: next.txid,
      type: 'workspace-submit',
    });
  };

  const flushSubmitQueue = (): void => {
    if (!transportConn || destroyed || inFlightSubmit !== null) return;
    const next = submitQueue.shift();

    if (!next) return;
    inFlightSubmit = next;
    sendQueuedSubmit(next);
  };

  let activeCloudSafePolicy: CloudSafePolicy | undefined;

  const isDocBlockedFromTransport = (
    docId: DocId,
    explicitDoc?: EditorDocumentValue
  ): boolean => {
    const entry = handles.get(docId);

    if (entry?.transportBlocked) return true;
    const doc =
      explicitDoc ??
      (entry?.editor !== null && entry?.editor !== undefined
        ? (entry.editor as unknown as Editor).read.value()
        : entry?.evictedDocument?.document);

    if (!doc) {
      return activeCloudSafePolicy?.maxSensitivity !== undefined;
    }

    if (
      (doc.meta?.['markdown.frontmatter'] !== undefined ||
        activeCloudSafePolicy?.maxSensitivity !== undefined) &&
      !inspectDocumentMetaCloudSafe(doc, activeCloudSafePolicy).ok
    ) {
      if (entry) entry.transportBlocked = true;

      return true;
    }

    return false;
  };

  const enqueueSubmit = (params: {
    creates?: readonly WorkspaceSubmitCreateEntry[];
    deleteWasReady?: ReadonlyMap<DocId, boolean>;
    deletes?: readonly DocId[];
    docs?: Array<{ change: DocumentChange; docId: DocId }>;
    onRefused?: (
      receipt: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>
    ) => void;
  }): void => {
    if (!transportConn || destroyed) return;
    const creates = (params.creates ?? []).filter(
      (item) =>
        !item.docId || !isDocBlockedFromTransport(item.docId, item.initialValue)
    );
    const deletes = (params.deletes ?? []).filter(
      (docId) => !isDocBlockedFromTransport(docId)
    );
    const docs = (params.docs ?? []).filter(
      (item) => !isDocBlockedFromTransport(item.docId)
    );

    if (creates.length === 0 && deletes.length === 0 && docs.length === 0) {
      return;
    }

    txSeq += 1;
    const txid = `${instanceTxPrefix}-${txSeq}`;

    for (const item of docs) {
      const entry = handles.get(item.docId);

      if (entry) entry.dirty = true;
    }
    for (const item of creates) {
      if (item.docId) {
        const entry = handles.get(item.docId);

        if (entry) entry.dirty = true;
      }
    }

    submitQueue.push({
      creates,
      deleteWasReady: params.deleteWasReady ?? new Map(),
      deletes,
      docs,
      grantGeneration: latestGrantGeneration,
      onRefused: params.onRefused,
      txid,
    });
    flushSubmitQueue();
  };

  const bindHydratedEditor = (
    entry: InternalHandle<TEditor>,
    editor: TEditor,
    optionsParam: Readonly<{
      emitCommit: boolean;
      notify?: boolean;
      overrideSummary?: DocSummary;
      serverVersion?: number;
    }>
  ): void => {
    entry.stopEditorSub?.();
    entry.skipNextCommitCount = 0;
    entry.editor = editor;
    entry.evictedDocument = undefined;
    schemaContextByDoc.set(entry.id, extractSchemaContextFromEditor(editor));
    entry.status = 'ready';
    entry.generation += 1;
    if (entry.incarnation === 0) {
      entry.incarnation = mintDocIncarnation();
    }
    if (optionsParam.serverVersion !== undefined) {
      entry.serverVersion = optionsParam.serverVersion;
    }
    entry.confirmedDoc = cloneJson((editor as unknown as Editor).read.value());
    if (entry.lastAuthoritativeDoc === undefined) {
      entry.lastAuthoritativeDoc = cloneJson(entry.confirmedDoc);
    }

    const hadSummary = graph.hasSummary(entry.id);
    const prevSummary = entry.summary;
    const nextSummary =
      optionsParam.overrideSummary ?? computeSummaryFromEditor(entry, editor);

    entry.summary = nextSummary;
    touchLru(entry.id);

    entry.stopEditorSub = (editor as unknown as Editor).subscribeCommit(
      (commit) => {
        if (entry.skipNextCommitCount > 0) {
          entry.skipNextCommitCount -= 1;

          return;
        }
        if (destroyed || applyingRemote || committing) return;
        if (entry.editor !== editor) return;

        const updatedSummary = computeSummaryFromEditor(entry, editor);
        const summaryChanged = updatedSummary !== entry.summary;
        const bodyChanged =
          commit.changed.hasAny('replace') ||
          (!commit.changes.empty &&
            !isInternalRecordsOnlyChange(commit.changes));
        const commitRecordDeltas = commit.changed.records();
        let recordDelta: WorkspaceRecordDelta = UNCHANGED_RECORD_DELTA;

        if (commitRecordDeltas.length > 0) {
          const afterRecords = getValueRecords(
            (editor as unknown as Editor).read.value()
          );
          let opsOut: Record<string, Record<string, string | null>> | null =
            null;

          for (const recDelta of commitRecordDeltas) {
            if (
              recDelta.scope !== 'document' ||
              isInternalRecordSet(recDelta.recordSet) ||
              AUTHORED_INTERNAL_RECORD_SETS.has(recDelta.recordSet)
            ) {
              continue;
            }
            const opsMap: Record<
              string,
              Record<string, string | null>
            > = opsOut ?? Object.create(null);
            opsOut = opsMap;
            let setWrites = opsMap[recDelta.recordSet];

            if (!setWrites) {
              setWrites = Object.create(null);
              opsMap[recDelta.recordSet] = setWrites;
            }
            setWrites[recDelta.id] =
              recDelta.action === 'drop'
                ? null
                : (getRecordText(
                    afterRecords,
                    recDelta.recordSet,
                    recDelta.id
                  ) ?? null);
          }

          if (opsOut !== null) {
            const frozenSets: Record<
              string,
              Readonly<Record<string, string | null>>
            > = Object.create(null);

            for (const [setName, writes] of Object.entries(opsOut)) {
              frozenSets[setName] = Object.freeze(writes);
            }
            recordDelta = Object.freeze({
              kind: 'ops' as const,
              ops: Object.freeze(frozenSets),
            });
          }
        }

        if (transportConn && !commit.changes.empty && !entry.transportBlocked) {
          enqueueSubmit({
            docs: [{ change: commit.changes, docId: entry.id }],
          });
        } else if (cohortBridge && !commit.changes.empty) {
          const nextDoc = cloneJson((editor as unknown as Editor).read.value());

          cohortBridge.submitCommit({
            docs: [
              {
                change: commit.changes.toJSON(),
                docId: entry.id,
                document: nextDoc,
                summary: updatedSummary,
              },
            ],
          });
        }

        const commitMeta =
          commit.author !== undefined || commit.origin !== undefined
            ? {
                ...(commit.author !== undefined
                  ? { author: commit.author }
                  : {}),
                ...(commit.origin !== undefined
                  ? { origin: commit.origin }
                  : {}),
              }
            : undefined;

        let preparedCommit: PreparedWorkspaceDispatch | null = null;

        if (summaryChanged) {
          entry.summary = updatedSummary;
          preparedCommit = commitWorkspaceState({
            ...commitMeta,
            updated: [entry.id],
          });
          notifyHandle(entry);
        }

        if (summaryChanged || bodyChanged || recordDelta.kind !== 'unchanged') {
          emitWorkspaceDelta(
            [
              Object.freeze({
                bodyChanged,
                docId: entry.id,
                kind: 'upsert' as const,
                recordDelta,
                summary: entry.summary ?? updatedSummary,
                summaryChanged,
              }),
            ],
            commitMeta
          );
        }

        if (preparedCommit) {
          dispatchWorkspaceCommit(preparedCommit);
        } else if (!commit.changes.empty) {
          enqueuePersistenceCohort([entry.id], []);
        }
      }
    );

    if (optionsParam.emitCommit) {
      emitWorkspaceDelta([
        Object.freeze({
          bodyChanged: true,
          docId: entry.id,
          kind: 'upsert' as const,
          recordDelta: REPLACE_RECORD_DELTA,
          summary: nextSummary,
          summaryChanged:
            !hadSummary ||
            prevSummary === null ||
            !summaryContentEqual(prevSummary, nextSummary),
        }),
      ]);
    }

    if (optionsParam.notify !== false) {
      notifyHandle(entry);
    } else {
      updateHandleSnapshotOnly(entry);
    }

    if (optionsParam.emitCommit) {
      if (!hadSummary) {
        emitWorkspaceCommit({ added: [entry.id] });
      } else if (
        prevSummary === null ||
        !summaryContentEqual(prevSummary, nextSummary)
      ) {
        emitWorkspaceCommit({ updated: [entry.id] });
      }
    }

    enforceLruBudget(entry.id);
    notifyHandleLifecycle(
      Object.freeze({
        docId: entry.id,
        editor: editor as unknown as Editor,
        kind: 'hydrated' as const,
      })
    );
  };

  const ensureHandleEntry = (id: DocId): InternalHandle<TEditor> => {
    const existing = handles.get(id);

    if (existing) return existing;

    const url = formatDocUrl(id);
    const entry: InternalHandle<TEditor> = {
      dirty: false,
      editor: null,
      generation: 0,
      grantGeneration: latestGrantGeneration,
      handle: null as unknown as DocHandle<TEditor>,
      id,
      incarnation: 0,
      listeners: new Set(),
      pendingWaiters: [],
      retainCount: 0,
      serverVersion: 0,
      skipNextCommitCount: 0,
      snapshot: makeInitialSnapshot<TEditor>('idle', null, null),
      status: 'idle',
      stopEditorSub: null,
      summary: null,
      summaryIndex: null,
      url,
    };

    const handle: DocHandle<TEditor> = Object.freeze({
      editor: () => entry.editor,
      id,
      isDirty: () => entry.dirty,
      isRetained: () => entry.retainCount > 0,
      retain: () => {
        entry.retainCount += 1;
        let released = false;

        return () => {
          if (released) return;
          released = true;
          entry.retainCount = Math.max(0, entry.retainCount - 1);
          if (!destroyed) {
            enforceLruBudget();
          }
        };
      },
      snapshot: () => entry.snapshot,
      status: () => entry.status,
      subscribe: (listener) => {
        entry.listeners.add(listener);

        return () => {
          entry.listeners.delete(listener);
        };
      },
      summary: () => entry.summary,
      url,
      view: (lens?: EditorLens) => {
        if (entry.status !== 'ready' || entry.editor === null) return null;
        const combined =
          entry.lens && lens
            ? composeLenses(entry.lens, lens)
            : (entry.lens ?? lens);

        return createEditorView(
          entry.editor as unknown as Editor,
          combined ? { lens: combined } : {}
        ) as unknown as EditorView<ValueOf<TEditor>, PluginsOf<TEditor>>;
      },
      whenReady: (waitOptions) => {
        if (entry.status === 'ready' || entry.status === 'unavailable') {
          return Promise.resolve(handle);
        }
        const signal = waitOptions?.signal;

        if (signal?.aborted) {
          return Promise.reject(
            toAbortError(signal, 'DocHandle.whenReady aborted.')
          );
        }

        return new Promise<DocHandle<TEditor>>((resolve, reject) => {
          const waiter = { reject, resolve };

          entry.pendingWaiters.push(waiter);
          if (signal) {
            const onAbort = () => {
              const idx = entry.pendingWaiters.indexOf(waiter);

              if (idx !== -1) entry.pendingWaiters.splice(idx, 1);
              reject(toAbortError(signal, 'DocHandle.whenReady aborted.'));
            };

            signal.addEventListener('abort', onAbort, { once: true });
          }
        });
      },
    });

    entry.handle = handle;
    handles.set(id, entry);

    return entry;
  };

  const dropPendingSubmitsForDoc = (docId: DocId): void => {
    if (inFlightSubmit) {
      inFlightSubmit.docs = inFlightSubmit.docs.filter(
        (d) => d.docId !== docId
      );
    }
    for (let i = submitQueue.length - 1; i >= 0; i -= 1) {
      const item = submitQueue[i];

      if (!item) continue;
      item.docs = item.docs.filter((d) => d.docId !== docId);
      if (
        item.docs.length === 0 &&
        item.creates.length === 0 &&
        item.deletes.length === 0
      ) {
        submitQueue.splice(i, 1);
      }
    }
  };

  const applySingleSnapshotOp = (
    op: Readonly<{
      docId: DocId;
      document: EditorDocumentValue;
      grantGeneration: number;
      projected?: boolean;
      replace?: boolean;
      summary: DocSummary;
      version: number;
    }>,
    added: DocId[],
    updated: DocId[],
    touchedHandles: Array<InternalHandle<TEditor>>,
    deltaEntries: WorkspaceDocDelta[]
  ): void => {
    const entry = ensureHandleEntry(op.docId);

    if (op.grantGeneration < entry.grantGeneration) return;
    entry.grantGeneration = op.grantGeneration;

    const hadSummary = graph.hasSummary(entry.id);
    const prevSummary = entry.summary;

    if (entry.status === 'ready' && entry.editor !== null) {
      const curEditor = entry.editor as unknown as Editor;

      // Preserve live editor instance when content already matches and replacement was not requested.
      if (!op.replace && jsonEqual(curEditor.read.value(), op.document)) {
        entry.serverVersion = op.version;
        entry.confirmedDoc = cloneJson(op.document);
        entry.dirty =
          hasPendingSubmitFor(entry.id) ||
          Boolean(persistence?.hasPendingSave(entry.id));
        entry.summary = op.summary;
        updateHandleSnapshotOnly(entry);
        touchedHandles.push(entry);
        if (!hadSummary) {
          added.push(entry.id);
          deltaEntries.push(
            Object.freeze({
              bodyChanged: false,
              docId: entry.id,
              kind: 'upsert' as const,
              recordDelta: UNCHANGED_RECORD_DELTA,
              summary: op.summary,
              summaryChanged: true,
            })
          );
        } else if (
          prevSummary === null ||
          !summaryContentEqual(prevSummary, op.summary)
        ) {
          updated.push(entry.id);
          deltaEntries.push(
            Object.freeze({
              bodyChanged: false,
              docId: entry.id,
              kind: 'upsert' as const,
              recordDelta: UNCHANGED_RECORD_DELTA,
              summary: op.summary,
              summaryChanged: true,
            })
          );
        }

        return;
      }

      // For a non-replace snapshot on an already-hydrated editor, apply as an OT delta
      // so live editor references, selections, and pending submits survive reconnects.
      if (!op.replace && entry.confirmedDoc) {
        const delta = documentChangeBetween(
          entry.confirmedDoc,
          op.document,
          {}
        );

        applySingleUpdateOp(
          {
            change: delta.toJSON(),
            docId: op.docId,
            op: 'update',
            summary: op.summary,
            version: op.version,
          },
          op.grantGeneration,
          added,
          updated,
          touchedHandles,
          deltaEntries,
          Boolean(op.projected)
        );
        if (
          op.projected &&
          inFlightSubmit !== null &&
          inFlightSubmit.docs.some((item) => item.docId === entry.id)
        ) {
          sendQueuedSubmit(inFlightSubmit);
        }

        return;
      }

      if (op.replace) {
        dropPendingSubmitsForDoc(entry.id);
      }
      entry.serverVersion = op.version;
      entry.confirmedDoc = cloneJson(op.document);
      entry.dirty =
        hasPendingSubmitFor(entry.id) ||
        Boolean(persistence?.hasPendingSave(entry.id));

      const prevEditor = entry.editor;

      entry.stopEditorSub?.();
      entry.stopEditorSub = null;
      const nextEditor = options.createEditor({
        docId: entry.id,
        initialValue: cloneJson(op.document),
        summary: op.summary,
      });

      try {
        (prevEditor as unknown as Editor).destroy();
      } catch {
        // Ignore teardown error.
      }
      bindHydratedEditor(entry, nextEditor, {
        emitCommit: false,
        notify: false,
        overrideSummary: op.summary,
        serverVersion: op.version,
      });
    } else {
      entry.serverVersion = op.version;
      entry.confirmedDoc = cloneJson(op.document);
      entry.dirty =
        hasPendingSubmitFor(entry.id) ||
        Boolean(persistence?.hasPendingSave(entry.id));
      const editor = options.createEditor({
        docId: entry.id,
        initialValue: cloneJson(op.document),
        summary: op.summary,
      });

      bindHydratedEditor(entry, editor, {
        emitCommit: false,
        notify: false,
        overrideSummary: op.summary,
        serverVersion: op.version,
      });
    }

    const summaryChanged =
      !hadSummary ||
      prevSummary === null ||
      !summaryContentEqual(prevSummary, op.summary);

    touchedHandles.push(entry);
    if (!hadSummary) {
      added.push(entry.id);
    } else if (summaryChanged) {
      updated.push(entry.id);
    }
    deltaEntries.push(
      Object.freeze({
        bodyChanged: true,
        docId: entry.id,
        kind: 'upsert' as const,
        recordDelta: REPLACE_RECORD_DELTA,
        summary: op.summary,
        summaryChanged,
      })
    );
  };

  const applySingleUpdateOp = (
    op: Extract<WorkspaceDocCohortOp, { op: 'update' }>,
    grantGeneration: number,
    added: DocId[],
    updated: DocId[],
    touchedHandles: Array<InternalHandle<TEditor>>,
    deltaEntries: WorkspaceDocDelta[],
    allowVersionReset = false
  ): void => {
    const entry = ensureHandleEntry(op.docId);

    if (grantGeneration < entry.grantGeneration) return;
    entry.grantGeneration = grantGeneration;

    if (entry.status !== 'ready' || entry.editor === null) {
      return;
    }

    const remoteChange = DocumentChange.fromJSON(op.change);

    if (!allowVersionReset && op.version < entry.serverVersion) {
      return;
    }

    const editor = entry.editor as unknown as Editor;
    const beforeRecords = getValueRecords(editor.read.value());
    let appliedChange: DocumentChange | null = null;

    if (!remoteChange.empty) {
      const pendingRefs: Array<{ change: DocumentChange; docId: DocId }> = [];

      if (inFlightSubmit) {
        for (const item of inFlightSubmit.docs) {
          if (item.docId === entry.id) {
            pendingRefs.push(item);
          }
        }
      }
      for (const queued of submitQueue) {
        for (const item of queued.docs) {
          if (item.docId === entry.id) {
            pendingRefs.push(item);
          }
        }
      }

      if (pendingRefs.length === 0 || !entry.confirmedDoc) {
        try {
          const revBefore = editor.read.revision();

          editor.update((tx) => {
            tx.annotations.set(syncInternalConverge, true);
            tx.changes.apply(remoteChange);
          });
          if (editor.read.revision() !== revBefore) {
            entry.skipNextCommitCount += 1;
            appliedChange = remoteChange;
          }
          entry.confirmedDoc = cloneJson(editor.read.value());
          entry.serverVersion = op.version;
        } catch {
          sendWire({ docId: entry.id, type: 'doc-open' });

          return;
        }
      } else {
        let curRemote = remoteChange;
        let rebaseFailed = false;
        let docBase = entry.confirmedDoc as unknown as JsonEditorValue;
        const nextPendingChanges: DocumentChange[] = [];
        let nextConfirmedDoc: JsonEditorValue | null = null;

        try {
          // Exact OT diamond matching server argument order: `a` = remote, `b` = local.
          // Transform BOTH in-flight and queued local changes and advance `docBase` at each step.
          for (const ref of pendingRefs) {
            const rebased = rebaseDocumentChange(
              curRemote,
              ref.change,
              docBase,
              SYNC_REBASE
            );

            if (rebased.kind !== 'pair') {
              rebaseFailed = true;
              break;
            }
            docBase = ref.change.apply(docBase);
            nextPendingChanges.push(rebased.b);
            curRemote = rebased.a;
          }

          if (!rebaseFailed) {
            nextConfirmedDoc = remoteChange.apply(entry.confirmedDoc);
          }
        } catch {
          rebaseFailed = true;
        }

        if (rebaseFailed || nextConfirmedDoc === null) {
          sendWire({ docId: entry.id, type: 'doc-open' });

          return;
        }

        try {
          if (!curRemote.empty) {
            const revBefore = editor.read.revision();

            editor.update((tx) => {
              tx.annotations.set(syncInternalConverge, true);
              tx.changes.apply(curRemote);
            });
            if (editor.read.revision() !== revBefore) {
              entry.skipNextCommitCount += 1;
              appliedChange = curRemote;
            }
          }
        } catch {
          sendWire({ docId: entry.id, type: 'doc-open' });

          return;
        }

        for (let i = 0; i < pendingRefs.length; i += 1) {
          const ref = pendingRefs[i];
          const nextChange = nextPendingChanges[i];

          if (ref && nextChange) {
            ref.change = nextChange;
          }
        }
        entry.confirmedDoc = cloneJson(
          nextConfirmedDoc as unknown as EditorDocumentValue
        );
        entry.serverVersion = op.version;
      }
    } else {
      entry.serverVersion = op.version;
    }

    const hadSummary = graph.hasSummary(entry.id);
    const prevSummary = entry.summary;
    const summaryChanged =
      !hadSummary ||
      prevSummary === null ||
      !summaryContentEqual(prevSummary, op.summary);

    entry.summary = op.summary;
    updateHandleSnapshotOnly(entry);
    touchedHandles.push(entry);
    if (!hadSummary) {
      added.push(entry.id);
    } else if (summaryChanged) {
      updated.push(entry.id);
    }

    const bodyChanged =
      appliedChange !== null &&
      !appliedChange.empty &&
      !isInternalRecordsOnlyChange(appliedChange);
    const recordDelta = extractPublicRecordDelta(
      beforeRecords,
      getValueRecords(editor.read.value())
    );

    if (summaryChanged || bodyChanged || recordDelta.kind !== 'unchanged') {
      deltaEntries.push(
        Object.freeze({
          bodyChanged,
          docId: entry.id,
          kind: 'upsert' as const,
          recordDelta,
          summary: op.summary,
          summaryChanged,
        })
      );
    }
  };

  const revokeSkeletonViewsForDoc = (docId: DocId): void => {
    const views = activeSkeletonViews.get(docId);

    if (views) {
      for (const view of [...views]) {
        view.markRevoked();
      }
    }
    for (const [reqId, pending] of [...pendingSkeletonRequests.entries()]) {
      if (pending.docId === docId) {
        pendingSkeletonRequests.delete(reqId);
        pending.resolve(null);
      }
    }
    for (const [reqId, pending] of [...pendingBlocksRequests.entries()]) {
      if (pending.docId === docId) {
        pendingBlocksRequests.delete(reqId);
        pending.resolve(null);
      }
    }
  };

  const invalidateSkeletonViewsForDoc = (docId: DocId): void => {
    const views = activeSkeletonViews.get(docId);

    if (!views) return;
    for (const view of [...views]) {
      view.markInvalidated();
    }
  };

  const applySingleRevokedOp = (
    docId: DocId,
    grantGeneration: number,
    revoked: DocId[],
    touchedHandles: Array<InternalHandle<TEditor>>,
    touchedShapes: Set<InternalShapeSub>
  ): void => {
    revokeSkeletonViewsForDoc(docId);
    const entry = ensureHandleEntry(docId);

    entry.grantGeneration = Math.max(entry.grantGeneration, grantGeneration);
    entry.dirty = false;
    entry.confirmedDoc = undefined;
    entry.evictedDocument = undefined;
    schemaContextByDoc.delete(docId);
    dropPendingSubmitsForDoc(docId);

    for (const sub of shapeSubs.values()) {
      if (sub.matchedSummaries.delete(docId)) {
        touchedShapes.add(sub);
      }
    }
    coveringShapes.delete(docId);

    if (entry.editor !== null) {
      entry.stopEditorSub?.();
      entry.stopEditorSub = null;
      const oldEditor = entry.editor;

      entry.editor = null;
      entry.summaryIndex = null;
      entry.generation += 1;
      lruOrder.delete(entry.id);
      try {
        (oldEditor as unknown as Editor).destroy();
      } catch {
        // Ignore teardown errors during revocation.
      }
    }

    const hadSummary = graph.hasSummary(docId);

    entry.summary = null;
    entry.status = 'unavailable';
    updateHandleSnapshotOnly(entry);
    touchedHandles.push(entry);
    if (hadSummary) {
      revoked.push(docId);
    }
  };

  const handleServerMessage = (message: WorkspaceWireServerMessage): void => {
    if (destroyed) return;

    switch (message.type) {
      case 'shape-data': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const sub = shapeSubs.get(message.subscriptionId);

        if (!sub || sub.closed) return;
        sub.cursor = Object.freeze({
          handle: message.handle,
          offset: message.offset,
        });

        const added: DocId[] = [];
        const updated: DocId[] = [];
        const removed: DocId[] = [];
        const touchedHandles: Array<InternalHandle<TEditor>> = [];
        const deltaEntries: WorkspaceDocDelta[] = [];

        for (const op of message.ops) {
          if (op.op === 'upsert') {
            const { summary } = op;
            const { id } = summary;

            sub.matchedSummaries.set(id, summary);
            let shapes = coveringShapes.get(id);

            if (!shapes) {
              shapes = new Set();
              coveringShapes.set(id, shapes);
            }
            shapes.add(sub.id);

            const entry = ensureHandleEntry(id);
            const hadGraphSummary = graph.hasSummary(id);
            const prevGrantGeneration = entry.grantGeneration;

            if (entry.status === 'unavailable') {
              entry.status = 'idle';
            }
            entry.grantGeneration = message.grantGeneration;
            const prevSummary = entry.summary;
            const summaryChanged =
              !hadGraphSummary ||
              prevSummary === null ||
              !summaryContentEqual(prevSummary, summary);

            entry.summary = summary;
            updateHandleSnapshotOnly(entry);
            if (!hadGraphSummary) {
              added.push(id);
              touchedHandles.push(entry);
            } else if (summaryChanged) {
              updated.push(id);
              touchedHandles.push(entry);
            }

            if (
              entry.status !== 'ready' &&
              prevGrantGeneration > 0 &&
              message.grantGeneration > prevGrantGeneration
            ) {
              deltaEntries.push(
                Object.freeze({
                  docId: id,
                  kind: 'invalidate-content' as const,
                  summary,
                })
              );
            } else if (summaryChanged) {
              deltaEntries.push(
                Object.freeze({
                  bodyChanged: false,
                  docId: id,
                  kind: 'upsert' as const,
                  recordDelta: UNCHANGED_RECORD_DELTA,
                  summary,
                  summaryChanged: true,
                })
              );
            }
          } else {
            const id = op.docId;

            sub.matchedSummaries.delete(id);
            const shapes = coveringShapes.get(id);

            if (shapes) {
              shapes.delete(sub.id);
              if (shapes.size === 0) {
                coveringShapes.delete(id);
                const entry = handles.get(id);

                if (entry && entry.status !== 'ready') {
                  if (entry.retainCount === 0) {
                    entry.summary = null;
                    updateHandleSnapshotOnly(entry);
                    touchedHandles.push(entry);
                    removed.push(id);
                  }
                  deltaEntries.push(
                    Object.freeze({
                      docId: id,
                      kind: 'remove' as const,
                      reason:
                        message.grantGeneration > entry.grantGeneration
                          ? ('revoked' as const)
                          : ('uncovered' as const),
                    })
                  );
                }
              }
            }
          }
        }

        const prepared =
          added.length > 0 || updated.length > 0 || removed.length > 0
            ? commitWorkspaceState({ added, removed, updated })
            : null;
        const preparedDelta = prepareWorkspaceDelta(deltaEntries);

        dispatchWorkspaceDelta(preparedDelta);
        flushHandleNotifications(touchedHandles);
        dispatchWorkspaceCommit(prepared);
        notifyShapeSub(sub);
        break;
      }
      case 'shape-control': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const sub = shapeSubs.get(message.subscriptionId);

        if (!sub || sub.closed) return;

        if (message.kind === 'up-to-date') {
          sub.cursor = Object.freeze({
            handle: message.handle,
            offset: message.offset,
          });
          sub.status = 'live';
          notifyShapeSub(sub);
        } else {
          // must-refetch: reset ONLY this shape's membership & summaries;
          // NEVER destroy dirty hydrated editors!
          const { deltaRemoved, notifyHandles, removed } = clearShapeCoverage(
            sub,
            message.reason === 'acl-changed'
          );
          const removeReason =
            message.reason === 'acl-changed' ? 'revoked' : 'uncovered';

          sub.cursor = null;
          sub.status = 'refetching';
          const prepared =
            removed.length > 0 ? commitWorkspaceState({ removed }) : null;
          const preparedDelta = prepareWorkspaceDelta(
            deltaRemoved.map((docId) =>
              Object.freeze({
                docId,
                kind: 'remove' as const,
                reason: removeReason,
              })
            )
          );

          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(notifyHandles);
          dispatchWorkspaceCommit(prepared);
          notifyShapeSub(sub);
          sendWire({
            spec: sub.spec,
            subscriptionId: sub.id,
            type: 'shape-subscribe',
          });
        }
        break;
      }
      case 'doc-snapshot': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const added: DocId[] = [];
        const updated: DocId[] = [];
        const touchedHandles: Array<InternalHandle<TEditor>> = [];
        const deltaEntries: WorkspaceDocDelta[] = [];
        const existingEntry = handles.get(message.docId);
        const targetEditors: Editor[] =
          !message.replace &&
          existingEntry?.status === 'ready' &&
          existingEntry.editor !== null
            ? [existingEntry.editor as unknown as Editor]
            : [];

        runWithCohortObserverGuard(targetEditors, () => {
          applyingRemote = true;
          try {
            applySingleSnapshotOp(
              message,
              added,
              updated,
              touchedHandles,
              deltaEntries
            );
          } finally {
            applyingRemote = false;
          }
        });
        const prepared = commitWorkspaceState({
          added,
          persistDocs: [message.docId],
          updated,
        });
        const preparedDelta = prepareWorkspaceDelta(deltaEntries);

        dispatchWorkspaceDelta(preparedDelta);
        flushHandleNotifications(touchedHandles);
        dispatchWorkspaceCommit(prepared);
        break;
      }
      case 'doc-cohort': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );

        const targetEditors: Editor[] = [];

        for (const op of message.ops) {
          if (op.op === 'update' || (op.op === 'snapshot' && !op.replace)) {
            const entry = handles.get(op.docId);

            if (entry?.status === 'ready' && entry.editor !== null) {
              targetEditors.push(entry.editor as unknown as Editor);
            }
          }
        }

        const added: DocId[] = [];
        const updated: DocId[] = [];
        const persistDocs: DocId[] = [];
        const revoked: DocId[] = [];
        const touchedHandles: Array<InternalHandle<TEditor>> = [];
        const touchedShapes = new Set<InternalShapeSub>();
        const deltaEntries: WorkspaceDocDelta[] = [];
        let prepared: PreparedWorkspaceDispatch | null = null;
        let preparedDelta: WorkspaceDelta | null = null;

        try {
          runWithCohortObserverGuard(targetEditors, () => {
            applyingRemote = true;
            try {
              for (const op of message.ops) {
                if (op.op === 'update') {
                  applySingleUpdateOp(
                    op,
                    message.grantGeneration,
                    added,
                    updated,
                    touchedHandles,
                    deltaEntries
                  );
                  const entry = handles.get(op.docId);

                  if (entry?.status === 'ready' && entry.editor !== null) {
                    persistDocs.push(op.docId);
                  }
                } else if (op.op === 'snapshot') {
                  applySingleSnapshotOp(
                    {
                      docId: op.docId,
                      document: op.document,
                      grantGeneration: message.grantGeneration,
                      replace: op.replace,
                      summary: op.summary,
                      version: op.version,
                    },
                    added,
                    updated,
                    touchedHandles,
                    deltaEntries
                  );
                  persistDocs.push(op.docId);
                } else {
                  applySingleRevokedOp(
                    op.docId,
                    message.grantGeneration,
                    revoked,
                    touchedHandles,
                    touchedShapes
                  );
                  deltaEntries.push(
                    Object.freeze({
                      docId: op.docId,
                      kind: 'remove' as const,
                      reason: 'revoked' as const,
                    })
                  );
                }
              }
              prepared = commitWorkspaceState({
                added,
                persistDocs,
                revoked,
                updated,
              });
              preparedDelta = prepareWorkspaceDelta(deltaEntries);
            } finally {
              applyingRemote = false;
            }
          });
        } finally {
          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(touchedHandles);
          for (const sub of touchedShapes) {
            notifyShapeSub(sub);
          }
          dispatchWorkspaceCommit(prepared);
        }
        break;
      }
      case 'doc-unavailable': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const entry = ensureHandleEntry(message.docId);

        revokeSkeletonViewsForDoc(message.docId);
        if (entry.editor !== null) {
          evictHandleInternal(entry, true);
        }
        coveringShapes.delete(message.docId);
        for (const sub of shapeSubs.values()) {
          if (sub.matchedSummaries.delete(message.docId)) {
            notifyShapeSub(sub);
          }
        }
        const hadSummary = graph.hasSummary(message.docId);

        entry.summary = null;
        entry.status = 'unavailable';
        entry.dirty = false;
        entry.confirmedDoc = undefined;
        entry.grantGeneration = message.grantGeneration;
        const prepared = hadSummary
          ? commitWorkspaceState({ removed: [message.docId] })
          : null;
        const preparedDelta = prepareWorkspaceDelta([
          Object.freeze({
            docId: message.docId,
            kind: 'remove' as const,
            reason: 'revoked' as const,
          }),
        ]);

        dispatchWorkspaceDelta(preparedDelta);
        notifyHandle(entry);
        dispatchWorkspaceCommit(prepared);
        break;
      }
      case 'doc-revoked': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const revoked: DocId[] = [];
        const touchedHandles: Array<InternalHandle<TEditor>> = [];
        const touchedShapes = new Set<InternalShapeSub>();

        applySingleRevokedOp(
          message.docId,
          message.grantGeneration,
          revoked,
          touchedHandles,
          touchedShapes
        );
        const prepared =
          revoked.length > 0 ? commitWorkspaceState({ revoked }) : null;
        const preparedDelta = prepareWorkspaceDelta([
          Object.freeze({
            docId: message.docId,
            kind: 'remove' as const,
            reason: 'revoked' as const,
          }),
        ]);

        dispatchWorkspaceDelta(preparedDelta);
        flushHandleNotifications(touchedHandles);
        for (const sub of touchedShapes) {
          notifyShapeSub(sub);
        }
        dispatchWorkspaceCommit(prepared);
        break;
      }
      case 'workspace-receipt': {
        const { receipt } = message;

        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          receipt.grantGeneration
        );
        if (!inFlightSubmit || inFlightSubmit.txid !== receipt.txid) return;

        const finished = inFlightSubmit;

        inFlightSubmit = null;

        if (receipt.status !== 'refused') {
          const acceptedChangesByDoc = new Map<DocId, DocumentChange[]>();

          for (const docItem of finished.docs) {
            const list = acceptedChangesByDoc.get(docItem.docId) ?? [];

            list.push(docItem.change);
            acceptedChangesByDoc.set(docItem.docId, list);
          }

          for (const [rawId, version] of Object.entries(receipt.docVersions)) {
            const docId = parseDocId(rawId);

            if (!docId) continue;
            const entry = handles.get(docId);

            if (entry) {
              entry.serverVersion = Math.max(entry.serverVersion, version);
              entry.dirty =
                hasPendingSubmitFor(docId) ||
                Boolean(persistence?.hasPendingSave(docId));

              const appliedChanges = acceptedChangesByDoc.get(docId);

              if (!entry.dirty && entry.editor !== null) {
                entry.confirmedDoc = cloneJson(
                  (entry.editor as unknown as Editor).read.value()
                );
              } else if (
                appliedChanges &&
                appliedChanges.length > 0 &&
                entry.confirmedDoc
              ) {
                try {
                  let nextConfirmed =
                    entry.confirmedDoc as unknown as JsonEditorValue;

                  for (const ch of appliedChanges) {
                    if (!ch.empty) {
                      nextConfirmed = ch.apply(nextConfirmed);
                    }
                  }
                  entry.confirmedDoc = cloneJson(
                    nextConfirmed as unknown as EditorDocumentValue
                  );
                } catch {
                  // Will resync on next update if needed.
                }
              }
            }
          }
        } else {
          finished.onRefused?.(receipt);

          const removed: DocId[] = [];
          const touchedHandles: Array<InternalHandle<TEditor>> = [];

          for (const createEntry of finished.creates) {
            const { docId } = createEntry;

            if (!docId) continue;
            dropPendingSubmitsForDoc(docId);
            const entry = handles.get(docId);

            if (entry) {
              if (entry.editor !== null) {
                entry.stopEditorSub?.();
                entry.stopEditorSub = null;
                const oldEd = entry.editor;

                entry.editor = null;
                entry.summaryIndex = null;
                lruOrder.delete(docId);
                try {
                  (oldEd as unknown as Editor).destroy();
                } catch {
                  // Ignore teardown errors.
                }
              }
              entry.dirty = false;
              entry.confirmedDoc = undefined;
              entry.summary = null;
              entry.status = 'unavailable';
              updateHandleSnapshotOnly(entry);
              touchedHandles.push(entry);
            }
            coveringShapes.delete(docId);
            if (graph.hasSummary(docId)) {
              removed.push(docId);
            }
          }

          if (removed.length > 0) {
            const prepared = commitWorkspaceState({ removed });
            const preparedDelta = prepareWorkspaceDelta(
              removed.map((docId) =>
                Object.freeze({
                  docId,
                  kind: 'remove' as const,
                  reason: 'deleted' as const,
                })
              )
            );

            dispatchWorkspaceDelta(preparedDelta);
            flushHandleNotifications(touchedHandles);
            dispatchWorkspaceCommit(prepared);
          } else if (touchedHandles.length > 0) {
            flushHandleNotifications(touchedHandles);
          }

          const toReopen = new Set<DocId>();

          for (const docEntry of finished.docs) {
            dropPendingSubmitsForDoc(docEntry.docId);
            const entry = handles.get(docEntry.docId);

            if (entry) {
              entry.dirty = false;
              if (entry.status === 'ready') {
                toReopen.add(docEntry.docId);
              }
            }
          }

          let needShapeRefetch = false;

          for (const docId of finished.deletes) {
            const entry = handles.get(docId);

            if (entry) {
              entry.dirty = false;
              if (finished.deleteWasReady.get(docId)) {
                entry.status = 'opening';
                notifyHandle(entry);
                toReopen.add(docId);
              } else {
                entry.status = 'idle';
                notifyHandle(entry);
                needShapeRefetch = true;
              }
            }
          }

          for (const docId of toReopen) {
            sendWire({ docId, type: 'doc-open' });
          }
          if (needShapeRefetch) {
            for (const sub of shapeSubs.values()) {
              if (!sub.closed) {
                sub.subscription.refetch();
              }
            }
          }
        }
        flushSubmitQueue();
        break;
      }
      case 'doc-skeleton-data': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const pending = pendingSkeletonRequests.get(message.requestId);

        if (!pending) return;
        pendingSkeletonRequests.delete(message.requestId);
        pending.resolve(message.skeleton);
        break;
      }
      case 'doc-blocks-data': {
        if (message.grantGeneration < latestGrantGeneration) return;
        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        const pending = pendingBlocksRequests.get(message.requestId);

        if (!pending) return;
        pendingBlocksRequests.delete(message.requestId);
        pending.resolve(message.batch);
        break;
      }
      case 'doc-skeleton-invalidated': {
        if (message.grantGeneration < latestGrantGeneration) return;
        const grantAdvanced = message.grantGeneration > latestGrantGeneration;

        latestGrantGeneration = Math.max(
          latestGrantGeneration,
          message.grantGeneration
        );
        invalidateSkeletonViewsForDoc(message.docId);
        if (grantAdvanced) {
          // If an old-grant skeleton/blocks transfer for this doc was aborted mid-flight
          // by the socket codec on grant bump, re-issue the pending RPC under the new grant.
          for (const pending of pendingSkeletonRequests.values()) {
            if (
              pending.docId === message.docId &&
              pending.grantGeneration < message.grantGeneration
            ) {
              pending.grantGeneration = message.grantGeneration;
              pending.resend();
            }
          }
          for (const pending of pendingBlocksRequests.values()) {
            if (
              pending.docId === message.docId &&
              pending.grantGeneration < message.grantGeneration
            ) {
              pending.grantGeneration = message.grantGeneration;
              pending.resend();
            }
          }
        }
        break;
      }
    }
  };

  const transportConn = options.transport
    ? options.transport.connect({
        onClose: (reason) => {
          const isRevoked =
            reason === 'grant-revoked' || reason === 'unauthorized';
          const removed: DocId[] = [];
          const touchedHandles: Array<InternalHandle<TEditor>> = [];

          for (const entry of handles.values()) {
            if (isRevoked) {
              dropPendingSubmitsForDoc(entry.id);
              if (entry.editor !== null) {
                entry.stopEditorSub?.();
                entry.stopEditorSub = null;
                const oldEd = entry.editor;

                entry.editor = null;
                entry.summaryIndex = null;
                entry.generation += 1;
                lruOrder.delete(entry.id);
                try {
                  (oldEd as unknown as Editor).destroy();
                } catch {
                  // Ignore teardown errors.
                }
              }
              entry.evictedDocument = undefined;
              entry.confirmedDoc = undefined;
              entry.dirty = false;
              const hadAnyState =
                entry.status !== 'unavailable' ||
                entry.summary !== null ||
                graph.hasSummary(entry.id);

              entry.status = 'unavailable';
              entry.summary = null;
              if (graph.hasSummary(entry.id)) {
                removed.push(entry.id);
              }
              if (hadAnyState) {
                updateHandleSnapshotOnly(entry);
                touchedHandles.push(entry);
              }
            } else if (entry.status === 'opening') {
              entry.status = 'unavailable';
              entry.summary = null;
              updateHandleSnapshotOnly(entry);
              touchedHandles.push(entry);
            }
          }

          if (isRevoked) {
            coveringShapes.clear();
            for (const docId of [...activeSkeletonViews.keys()]) {
              revokeSkeletonViewsForDoc(docId);
            }
          } else {
            for (const views of activeSkeletonViews.values()) {
              for (const view of [...views]) {
                view.markInvalidated();
              }
            }
            const transportClosedError = new WorkspaceError(
              'transport-error',
              'Workspace transport closed while skeleton request was in flight.'
            );

            for (const [reqId, pending] of [
              ...pendingSkeletonRequests.entries(),
            ]) {
              pendingSkeletonRequests.delete(reqId);
              pending.reject(transportClosedError);
            }
            for (const [reqId, pending] of [
              ...pendingBlocksRequests.entries(),
            ]) {
              pendingBlocksRequests.delete(reqId);
              pending.reject(transportClosedError);
            }
          }

          const touchedShapes: InternalShapeSub[] = [];

          for (const sub of shapeSubs.values()) {
            if (!sub.closed && sub.status !== 'closed') {
              if (isRevoked) {
                const cleared = clearShapeCoverage(sub, true);

                removed.push(...cleared.removed);
                touchedHandles.push(...cleared.notifyHandles);
              }
              sub.status = 'connecting';
              touchedShapes.push(sub);
            }
          }

          const prepared =
            removed.length > 0 ? commitWorkspaceState({ removed }) : null;
          const preparedDelta = isRevoked
            ? prepareWorkspaceDelta([
                Object.freeze({
                  kind: 'clear' as const,
                  reason: 'revoked' as const,
                }),
              ])
            : null;

          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(touchedHandles);
          for (const sub of touchedShapes) {
            notifyShapeSub(sub);
          }
          dispatchWorkspaceCommit(prepared);
        },
        onMessage: handleServerMessage,
      })
    : null;

  if (options.coordinator && !transportConn) {
    const applyCohortOps = (
      ops: readonly CrossTabCohortAuthoritativeOp[],
      persistOnThisTab: boolean,
      rebaseContext?: CohortRebaseContext
    ): void => {
      if (destroyed || ops.length === 0) return;
      const targetEditors: Editor[] = [];

      for (const op of ops) {
        if (op.kind === 'upsert') {
          const entry = handles.get(op.docId);

          if (entry?.status === 'ready' && entry.editor !== null) {
            targetEditors.push(entry.editor as unknown as Editor);
          }
        }
      }

      const added: DocId[] = [];
      const updated: DocId[] = [];
      const removed: DocId[] = [];
      const persistDocs: DocId[] = [];
      const persistDeletes: DocId[] = [];
      const touchedHandles: Array<InternalHandle<TEditor>> = [];
      const deltaEntries: WorkspaceDocDelta[] = [];
      let prepared: PreparedWorkspaceDispatch | null = null;
      let preparedDelta: WorkspaceDelta | null = null;

      try {
        runWithCohortObserverGuard(targetEditors, () => {
          applyingRemote = true;
          forceLeaderPersist = persistOnThisTab;
          try {
            for (const op of ops) {
              if (op.kind === 'upsert') {
                const entry = ensureHandleEntry(op.docId);
                const hadBefore =
                  graph.hasSummary(op.docId) || entry.summary !== null;
                const prevAuth = entry.lastAuthoritativeDoc;
                const prevDoc = entry.editor
                  ? (entry.editor as unknown as Editor).read.value()
                  : entry.evictedDocument?.document;
                let docChanged =
                  prevDoc === undefined || !jsonEqual(prevDoc, op.document);

                entry.lastAuthoritativeDoc = cloneJson(op.document);
                if (entry.status === 'ready' && entry.editor !== null) {
                  const liveEditor = entry.editor as unknown as Editor;
                  const inFlightRef = rebaseContext?.inFlightDocById.get(
                    op.docId
                  );
                  const queuedRefs =
                    rebaseContext?.queuedDocsById.get(op.docId) ?? [];

                  let handledByOt = false;

                  if (rebaseContext?.isOwnEcho && inFlightRef) {
                    handledByOt = true;
                    let expectedDoc: EditorDocumentValue | null = null;

                    if (
                      inFlightRef.change !== undefined &&
                      prevAuth !== undefined
                    ) {
                      try {
                        expectedDoc = inFlightRef.change.apply(prevAuth);
                      } catch {
                        expectedDoc = null;
                      }
                    } else {
                      expectedDoc = inFlightRef.document;
                    }

                    if (expectedDoc !== null) {
                      const extraRemote = documentChangeBetween(
                        expectedDoc,
                        op.document,
                        {}
                      );

                      if (extraRemote.empty) {
                        docChanged = false;
                      } else {
                        let curRemote = extraRemote;
                        let docBase = expectedDoc as unknown as JsonEditorValue;
                        let rebaseFailed = false;
                        const nextQueuedChanges: DocumentChange[] = [];

                        for (const qRef of queuedRefs) {
                          if (!qRef.change) {
                            rebaseFailed = true;
                            break;
                          }
                          const reb = rebaseDocumentChange(
                            curRemote,
                            qRef.change,
                            docBase,
                            SYNC_REBASE
                          );

                          if (reb.kind !== 'pair') {
                            rebaseFailed = true;
                            break;
                          }
                          docBase = qRef.change.apply(docBase);
                          nextQueuedChanges.push(reb.b);
                          curRemote = reb.a;
                        }
                        if (!rebaseFailed) {
                          for (let i = 0; i < queuedRefs.length; i += 1) {
                            const qRef = queuedRefs[i];
                            const nextCh = nextQueuedChanges[i];

                            if (qRef && nextCh) qRef.change = nextCh;
                          }
                          if (!curRemote.empty) {
                            const revBefore = liveEditor.read.revision();

                            liveEditor.update((tx) => {
                              tx.annotations.set(syncInternalConverge, true);
                              tx.changes.apply(curRemote);
                            });
                            if (liveEditor.read.revision() !== revBefore) {
                              entry.skipNextCommitCount += 1;
                            }
                            docChanged = true;
                          } else {
                            docChanged = false;
                          }
                        } else {
                          handledByOt = false;
                        }
                      }
                    } else {
                      handledByOt = false;
                    }
                  } else if (
                    !rebaseContext?.isOwnEcho &&
                    prevAuth !== undefined &&
                    (inFlightRef !== undefined || queuedRefs.length > 0)
                  ) {
                    const allPending = [
                      ...(inFlightRef ? [inFlightRef] : []),
                      ...queuedRefs,
                    ];
                    const remoteChange = documentChangeBetween(
                      prevAuth,
                      op.document,
                      {}
                    );

                    if (remoteChange.empty) {
                      handledByOt = true;
                      docChanged = false;
                    } else {
                      let curRemote = remoteChange;
                      let docBase = prevAuth as unknown as JsonEditorValue;
                      let rebaseFailed = false;
                      const nextPendingChanges: DocumentChange[] = [];

                      try {
                        for (const pRef of allPending) {
                          if (!pRef.change) {
                            rebaseFailed = true;
                            break;
                          }
                          const reb = rebaseDocumentChange(
                            curRemote,
                            pRef.change,
                            docBase,
                            SYNC_REBASE
                          );

                          if (reb.kind !== 'pair') {
                            rebaseFailed = true;
                            break;
                          }
                          docBase = pRef.change.apply(docBase);
                          nextPendingChanges.push(reb.b);
                          curRemote = reb.a;
                        }
                      } catch {
                        rebaseFailed = true;
                      }
                      if (!rebaseFailed) {
                        handledByOt = true;
                        for (let i = 0; i < allPending.length; i += 1) {
                          const pRef = allPending[i];
                          const nextCh = nextPendingChanges[i];

                          if (pRef && nextCh) pRef.change = nextCh;
                        }
                        if (!curRemote.empty) {
                          const revBefore = liveEditor.read.revision();

                          liveEditor.update((tx) => {
                            tx.annotations.set(syncInternalConverge, true);
                            tx.changes.apply(curRemote);
                          });
                          if (liveEditor.read.revision() !== revBefore) {
                            entry.skipNextCommitCount += 1;
                          }
                          docChanged = true;
                        } else {
                          docChanged = false;
                        }
                      }
                    }
                  }

                  if (!handledByOt && docChanged) {
                    const change =
                      prevDoc !== undefined
                        ? documentChangeBetween(prevDoc, op.document, {})
                        : null;
                    const revBefore = liveEditor.read.revision();

                    if (change && !change.empty) {
                      liveEditor.update((tx) => {
                        tx.annotations.set(syncInternalConverge, true);
                        tx.changes.apply(change);
                      });
                    } else {
                      liveEditor.update.value.replace(cloneJson(op.document));
                    }
                    if (liveEditor.read.revision() !== revBefore) {
                      entry.skipNextCommitCount += 1;
                    }
                  }
                  const computed = computeSummaryFromEditor(
                    entry,
                    entry.editor
                  );
                  const summaryChanged = computed !== entry.summary;

                  entry.summary = computed;
                  if (!hadBefore) {
                    added.push(op.docId);
                  } else if (summaryChanged) {
                    updated.push(op.docId);
                  }
                  persistDocs.push(op.docId);
                  if (docChanged || summaryChanged) {
                    touchedHandles.push(entry);
                    deltaEntries.push(
                      Object.freeze({
                        bodyChanged: docChanged,
                        docId: op.docId,
                        kind: 'upsert' as const,
                        recordDelta: docChanged
                          ? REPLACE_RECORD_DELTA
                          : UNCHANGED_RECORD_DELTA,
                        summary: computed,
                        summaryChanged,
                      })
                    );
                  }
                } else {
                  const summaryChanged =
                    entry.summary === null ||
                    !summaryContentEqual(entry.summary, op.summary);

                  const coldEditor = options.createEditor({
                    docId: op.docId,
                    initialValue: cloneJson(op.document),
                  });

                  try {
                    entry.evictedDocument = (
                      coldEditor as unknown as Editor
                    ).read.persisted();
                  } finally {
                    try {
                      (coldEditor as unknown as Editor).destroy();
                    } catch {
                      // Ignore scratch teardown errors.
                    }
                  }
                  entry.summary = op.summary;
                  entry.status = 'idle';
                  if (!hadBefore) {
                    added.push(op.docId);
                  } else if (summaryChanged) {
                    updated.push(op.docId);
                  }
                  persistDocs.push(op.docId);
                  if (docChanged || summaryChanged) {
                    touchedHandles.push(entry);
                    deltaEntries.push(
                      Object.freeze({
                        bodyChanged: docChanged,
                        docId: op.docId,
                        kind: 'upsert' as const,
                        recordDelta: docChanged
                          ? REPLACE_RECORD_DELTA
                          : UNCHANGED_RECORD_DELTA,
                        summary: op.summary,
                        summaryChanged,
                      })
                    );
                  }
                }
              } else {
                const entry = handles.get(op.docId);

                if (persistOnThisTab) {
                  persistDeletes.push(op.docId);
                }
                if (!entry) continue;
                const hadBefore =
                  graph.hasSummary(op.docId) || entry.status === 'ready';

                if (entry.editor !== null) {
                  evictHandleInternal(entry, true);
                }
                entry.evictedDocument = undefined;
                entry.lastAuthoritativeDoc = undefined;
                entry.summary = null;
                entry.status = 'unavailable';
                if (hadBefore) {
                  removed.push(op.docId);
                  touchedHandles.push(entry);
                  deltaEntries.push(
                    Object.freeze({
                      docId: op.docId,
                      kind: 'remove' as const,
                      reason: 'deleted' as const,
                    })
                  );
                }
              }
            }
            prepared = commitWorkspaceState({
              added,
              persistDocs,
              removed,
              skipPersistence: true,
              updated,
            });
            if (
              persistOnThisTab &&
              (persistDocs.length > 0 || persistDeletes.length > 0)
            ) {
              enqueuePersistenceCohort(persistDocs, persistDeletes);
            }
            preparedDelta = prepareWorkspaceDelta(deltaEntries);
          } finally {
            forceLeaderPersist = false;
            applyingRemote = false;
          }
        });
      } finally {
        dispatchWorkspaceDelta(preparedDelta);
        flushHandleNotifications(touchedHandles);
        dispatchWorkspaceCommit(prepared);
      }
    };

    cohortBridge = attachWorkspaceCohortCoordinator({
      applyAuthoritativeOps: applyCohortOps,
      computeSummary: (docId, document, fallback) => {
        const scratch = options.createEditor({ docId, initialValue: document });

        try {
          const idx = createDocSummaryIndex(docId, projection);
          const projected = (scratch as unknown as Editor).read.index(idx);

          return normalizeDocSummary(
            docId,
            projected,
            fallback.summaryRevision + 1
          );
        } finally {
          try {
            (scratch as unknown as Editor).destroy();
          } catch {
            // Ignore scratch teardown errors.
          }
        }
      },
      coordinator: options.coordinator,
      createScratchEditor: (docId, initialValue) =>
        options.createEditor({ docId, initialValue }),
      flushLocalPersistence: persistence
        ? () => persistence.flush()
        : undefined,
      getAuthoritativeDoc: (docId) => handles.get(docId)?.lastAuthoritativeDoc,
      listLocalDocIds: () => {
        const ids: DocId[] = [];

        for (const [docId, entry] of handles) {
          if (entry.summary && entry.status !== 'unavailable') {
            ids.push(docId);
          }
        }

        return ids;
      },
      listLocalDocs: async () => {
        const out: Array<
          Readonly<{
            docId: DocId;
            document: EditorDocumentValue;
            summary: DocSummary;
          }>
        > = [];

        for (const [docId, entry] of handles) {
          if (!entry.summary || entry.status === 'unavailable') continue;
          if (entry.lastAuthoritativeDoc !== undefined) {
            out.push({
              docId,
              document: cloneJson(entry.lastAuthoritativeDoc),
              summary: entry.summary,
            });
          } else if (entry.editor !== null) {
            out.push({
              docId,
              document: cloneJson(
                (entry.editor as unknown as Editor).read.value()
              ),
              summary: entry.summary,
            });
          } else if (entry.evictedDocument !== undefined) {
            out.push({
              docId,
              document: cloneJson(entry.evictedDocument.document),
              summary: entry.summary,
            });
          } else if (persistence) {
            const loaded = await persistence
              .loadDocWithRef(docId)
              .catch(() => null);

            if (loaded) {
              out.push({
                docId,
                document: cloneJson(loaded.envelope.document),
                summary: entry.summary,
              });
            }
          }
        }

        return out;
      },
      loadPersistedBaseline: persistence
        ? () => persistence.refreshFromStorage()
        : undefined,
      namespace: `${options.coordinator.scope}\0${durable?.namespace ?? 'workspace'}`,
      readLocalDoc: async (docId) => {
        const entry = handles.get(docId);

        if (!entry || !entry.summary || entry.status === 'unavailable') {
          return null;
        }
        if (entry.lastAuthoritativeDoc !== undefined) {
          return {
            document: cloneJson(entry.lastAuthoritativeDoc),
            summary: entry.summary,
          };
        }
        if (entry.editor !== null) {
          return {
            document: cloneJson(
              (entry.editor as unknown as Editor).read.value()
            ),
            summary: entry.summary,
          };
        }
        if (entry.evictedDocument !== undefined) {
          return {
            document: cloneJson(entry.evictedDocument.document),
            summary: entry.summary,
          };
        }
        if (persistence) {
          const loaded = await persistence
            .loadDocWithRef(docId)
            .catch(() => null);

          if (loaded) {
            return {
              document: cloneJson(loaded.envelope.document),
              summary: entry.summary,
            };
          }
        }

        return null;
      },
    });
  }

  const openSingleDoc = async (
    id: DocId,
    openOptions?: WorkspaceOpenOptions
  ): Promise<DocHandle<TEditor>> => {
    assertAlive();
    const entry = ensureHandleEntry(id);

    let lensChanged = false;

    if (openOptions?.lens && entry.lens !== openOptions.lens) {
      entry.lens = entry.lens
        ? composeLenses(entry.lens, openOptions.lens)
        : openOptions.lens;
      lensChanged = true;
    }

    if (entry.status === 'ready' && entry.editor !== null) {
      touchLru(id);
      if (lensChanged) {
        notifyHandle(entry);
      }

      return entry.handle;
    }

    if (transportConn) {
      if (entry.status !== 'opening') {
        entry.status = 'opening';
        notifyHandle(entry);
        sendWire({ docId: id, type: 'doc-open' });
      }

      return entry.handle.whenReady({ signal: openOptions?.signal });
    }

    if (entry.summary !== null) {
      const existingOpen = pendingLocalOpens.get(id);

      if (existingOpen) {
        return existingOpen;
      }

      let settled = false;
      const openPromise = (async (): Promise<DocHandle<TEditor>> => {
        try {
          let hydratedInitialValue: PersistedDocument | undefined =
            entry.evictedDocument
              ? cloneJson(entry.evictedDocument)
              : undefined;
          let loadedFromStorage: LoadedPersistedCohortDoc | null = null;

          if (persistence) {
            while (hydratedInitialValue === undefined) {
              const startGeneration = entry.generation;

              loadedFromStorage = await persistence.loadDocWithRef(id);

              if (destroyed) {
                throw new WorkspaceError(
                  'destroyed',
                  'Workspace has been destroyed.'
                );
              }
              if (entry.status === 'ready' && entry.editor !== null) {
                touchLru(id);

                return entry.handle;
              }
              if (entry.evictedDocument !== undefined) {
                hydratedInitialValue = cloneJson(entry.evictedDocument);
                loadedFromStorage = null;
                break;
              }
              if (
                entry.generation !== startGeneration &&
                entry.summary !== null
              ) {
                loadedFromStorage = null;
                continue;
              }
              if (loadedFromStorage !== null) {
                hydratedInitialValue = cloneJson(loadedFromStorage.envelope);
              }
              break;
            }
          }

          if (entry.status === 'ready' && entry.editor !== null) {
            touchLru(id);

            return entry.handle;
          }

          const currentSummary = entry.summary;

          if (currentSummary === null) {
            entry.status = 'unavailable';
            notifyHandle(entry);

            return entry.handle;
          }

          let editor: TEditor;

          try {
            editor = options.createEditor({
              docId: id,
              initialValue: hydratedInitialValue,
              summary: currentSummary,
            });
          } catch (error) {
            throw classifyWorkspaceEditorError(
              id,
              error,
              loadedFromStorage !== null
            );
          }

          entry.evictedDocument = undefined;

          const persisted = (editor as unknown as Editor).read.persisted();
          const migratedFromStorage =
            loadedFromStorage !== null &&
            (!isPersistedSchemaCompatible(
              loadedFromStorage.envelope.schema,
              persisted.schema
            ) ||
              !jsonEqual(
                loadedFromStorage.envelope.document,
                persisted.document
              ));

          if (migratedFromStorage && loadedFromStorage !== null) {
            const prevSummary = entry.summary;

            bindHydratedEditor(entry, editor, {
              emitCommit: false,
              notify: false,
            });
            const nextSummary = entry.summary ?? currentSummary;
            const summaryChanged =
              prevSummary === null ||
              !summaryContentEqual(prevSummary, nextSummary);
            const prepared = summaryChanged
              ? commitWorkspaceState({
                  skipPersistence: true,
                  updated: [id],
                })
              : null;

            emitWorkspaceDelta([
              Object.freeze({
                bodyChanged: true,
                docId: id,
                kind: 'upsert' as const,
                recordDelta: REPLACE_RECORD_DELTA,
                summary: nextSummary,
                summaryChanged,
              }),
            ]);
            notifyHandle(entry);
            dispatchWorkspaceCommit(prepared);
            enqueuePersistenceCohort(
              [id],
              [],
              new Map([[id, loadedFromStorage.ref.docHash]])
            );
          } else {
            bindHydratedEditor(entry, editor, { emitCommit: false });
          }

          return entry.handle;
        } finally {
          settled = true;
          pendingLocalOpens.delete(id);
        }
      })();

      if (!settled) {
        pendingLocalOpens.set(id, openPromise);
      }

      return openPromise;
    }

    entry.status = 'unavailable';
    notifyHandle(entry);

    return entry.handle;
  };

  const createWorkspaceBranch = (): WorkspaceBranch<TEditor> => {
    assertAlive();

    type ForkRecord = {
      baseEditorRef: TEditor;
      baseRevision: string;
      branch: EditorBranch<TEditor>;
      handleEntry: InternalHandle<TEditor>;
      releasePin: () => void;
      stagedDoc: StagedDoc<TEditor>;
      stopBranchSub: () => void;
      summaryIndex: EditorIndex<DocSummaryInput>;
    };

    type CreatedRecord = {
      baseSummaryMeta?: DocSummaryInput;
      editor: EditorBranch<TEditor>;
      id: DocId;
      stagedDoc: StagedDoc<TEditor>;
      stopBranchSub: () => void;
      summaryIndex: EditorIndex<DocSummaryInput>;
    };

    type BranchCheckpointPayload = Readonly<{
      createdSnapshots: ReadonlyMap<
        DocId,
        Readonly<{
          baseSummaryMeta?: DocSummaryInput;
          checkpoint: EditorBranchCheckpoint<ValueOf<TEditor>>;
          record: CreatedRecord;
          value: EditorDocumentValue;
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
        cachedStagedGraph.workspaceRevision === workspaceRevision &&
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
        workspaceRevision,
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
            value: EditorDocumentValue;
          }>
        >();

        for (const [docId, rec] of created) {
          createdSnapshots.set(docId, {
            baseSummaryMeta: rec.baseSummaryMeta,
            checkpoint: rec.editor.checkpoint(),
            record: rec,
            value: cloneJson((rec.editor as unknown as Editor).read.value()),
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
      merge: (mergeOpts) => {
        assertClosedWorkspaceOptions(
          mergeOpts,
          MERGE_ALLOWED_KEYS,
          'WorkspaceBranch.merge'
        );
        if (branchClosed) {
          return Object.freeze({
            message: 'WorkspaceBranch has been destroyed.',
            reason: 'branch-closed',
            status: 'blocked',
          });
        }
        if (committing) {
          return Object.freeze({
            message: 'Cannot merge while another workspace commit is active.',
            reason: 'reentrant-commit',
            status: 'blocked',
          });
        }

        const strategy = mergeOpts?.strategy ?? 'abort';

        const runPhase1Prepare = ():
          | Readonly<{
              dirtyForks: Array<
                Readonly<{ change: DocumentChange; fork: ForkRecord }>
              >;
              preCommitRevisions: Map<DocId, string>;
              status: 'ready';
            }>
          | Readonly<{
              result: WorkspaceBranchMergeResult;
              status: 'early';
            }> => {
          const conflicts: WorkspaceBranchConflict[] = [];

          for (const docId of created.keys()) {
            const existing = handles.get(docId);

            if (
              existing &&
              (graph.hasSummary(docId) || existing.status === 'ready')
            ) {
              conflicts.push(
                Object.freeze({
                  docId,
                  kind: 'doc-exists',
                  reason: `Document "${docId}" already exists in the live workspace.`,
                })
              );
            }
          }

          for (const [docId, baseRev] of deleted) {
            const entry = handles.get(docId);

            if (
              !entry ||
              (!graph.hasSummary(docId) && entry.status !== 'ready')
            ) {
              conflicts.push(
                Object.freeze({
                  docId,
                  kind: 'doc-deleted-conflict',
                  reason: `Document "${docId}" was already deleted concurrently.`,
                })
              );
              continue;
            }
            const currentRev =
              entry.status === 'ready' && entry.editor !== null
                ? (entry.editor as unknown as Editor).read.revision()
                : `summary:${entry.summary?.summaryRevision ?? 0}`;

            if (currentRev !== baseRev && strategy === 'abort') {
              conflicts.push(
                Object.freeze({
                  docId,
                  kind: 'doc-deleted-conflict',
                  reason: `Document "${docId}" was modified concurrently before deletion.`,
                })
              );
            }
          }

          const dirtyForks: Array<
            Readonly<{ change: DocumentChange; fork: ForkRecord }>
          > = [];
          const preCommitRevisions = new Map<DocId, string>();

          for (const [docId, fork] of forks) {
            if (deleted.has(docId)) continue;
            const d = fork.branch.diff();

            if (d.empty) continue;

            if (
              fork.handleEntry.status !== 'ready' ||
              fork.handleEntry.editor !== fork.baseEditorRef
            ) {
              return {
                result: Object.freeze({
                  docId,
                  message: `Parent handle for "${docId}" is no longer available.`,
                  reason: 'doc-unavailable',
                  status: 'blocked',
                }),
                status: 'early',
              };
            }

            preCommitRevisions.set(
              docId,
              (fork.baseEditorRef as unknown as Editor).read.revision()
            );

            const dryResult = fork.branch.merge({
              dryRun: true,
              resolutions: mergeOpts?.resolutions?.[docId],
              strategy,
            });

            if (dryResult.status === 'conflict') {
              conflicts.push(
                Object.freeze({
                  conflicts: dryResult.conflicts,
                  docId,
                  kind: 'doc-conflict',
                })
              );
            } else if (dryResult.status === 'blocked') {
              return {
                result: Object.freeze({
                  docId,
                  message: dryResult.message,
                  reason: dryResult.reason,
                  status: 'blocked',
                }),
                status: 'early',
              };
            } else if (dryResult.status === 'merged') {
              dirtyForks.push({ change: dryResult.change, fork });
            }
          }

          if (conflicts.length > 0) {
            return {
              result: Object.freeze({
                conflicts: Object.freeze(conflicts) as readonly [
                  WorkspaceBranchConflict,
                  ...WorkspaceBranchConflict[],
                ],
                status: 'conflict',
              }),
              status: 'early',
            };
          }

          if (
            created.size === 0 &&
            deleted.size === 0 &&
            dirtyForks.length === 0
          ) {
            return {
              result: Object.freeze({ status: 'unchanged' }),
              status: 'early',
            };
          }

          return { dirtyForks, preCommitRevisions, status: 'ready' };
        };

        let prepared = runPhase1Prepare();

        if (prepared.status === 'early') return prepared.result;

        if (mergeOpts?.validate) {
          const verdict = mergeOpts.validate(branchApi);

          if (!verdict.ok) {
            return Object.freeze({
              message:
                verdict.message ??
                'Workspace branch validation predicate declined commit.',
              reason: 'validation-failed',
              status: 'blocked',
            });
          }
          // Re-verify after `validate()` in case the callback mutated staged or live docs.
          prepared = runPhase1Prepare();
          if (prepared.status === 'early') return prepared.result;
        }

        const { dirtyForks, preCommitRevisions } = prepared;
        const createdIds = Object.freeze([...created.keys()]);
        const deletedIds = Object.freeze([...deleted.keys()]);
        const modifiedIds = Object.freeze(
          dirtyForks.map(({ fork }) => fork.handleEntry.id)
        );

        if (mergeOpts?.dryRun) {
          return Object.freeze({
            created: createdIds,
            deleted: deletedIds,
            modified: modifiedIds,
            status: 'merged',
          });
        }

        // Pre-build EVERY live created editor BEFORE mutating any live doc so factory throws leave zero torn state.
        const preparedCreates: Array<
          Readonly<{
            baseSummaryMeta?: DocSummaryInput;
            docId: DocId;
            liveEditor: TEditor;
            rec: CreatedRecord;
            stagedValue: EditorDocumentValue;
          }>
        > = [];

        try {
          for (const [docId, rec] of created) {
            const stagedValue = cloneJson(
              (rec.editor as unknown as Editor).read.value()
            );
            const liveEditor = options.createEditor({
              docId,
              initialValue: cloneJson(stagedValue),
            });

            preparedCreates.push({
              baseSummaryMeta: rec.baseSummaryMeta,
              docId,
              liveEditor,
              rec,
              stagedValue,
            });
          }
        } catch (error) {
          for (const item of preparedCreates) {
            try {
              (item.liveEditor as unknown as Editor).destroy();
            } catch {
              // Ignore teardown error during rollback.
            }
          }
          throw error;
        }

        // Re-verify revisions immediately prior to entering commit lock.
        for (const { fork } of dirtyForks) {
          const { id } = fork.handleEntry;

          if (
            fork.handleEntry.status !== 'ready' ||
            fork.handleEntry.editor !== fork.baseEditorRef ||
            (fork.baseEditorRef as unknown as Editor).read.revision() !==
              preCommitRevisions.get(id)
          ) {
            for (const item of preparedCreates) {
              try {
                (item.liveEditor as unknown as Editor).destroy();
              } catch {
                // Ignore teardown error during rollback.
              }
            }

            return Object.freeze({
              docId: id,
              message: `Document "${id}" changed between prepare and commit.`,
              reason: 'reentrant-commit',
              status: 'blocked',
            });
          }
        }

        // Preflight every dirty fork on a detached branch clone using the
        // live-rebased dry-run change before mutating ANY live editor so a
        // later doc's guard/correction refusal emits zero speculative commits
        // or deltas and leaves all staged work intact for retry.
        if (dirtyForks.length > 1) {
          for (const { change: rebasedChange, fork } of dirtyForks) {
            const docId = fork.handleEntry.id;
            const liveEditor = fork.baseEditorRef as unknown as Editor;

            if (rebasedChange.empty) continue;
            const probe = createBranch(liveEditor);
            let probeError: unknown = null;
            let probeBlockedMessage: string | null = null;

            try {
              const revBefore = probe.read.revision();
              const noopBefore = isInternalDocumentChangeNoop(
                rebasedChange,
                probe.read.value()
              );

              const applyPreflight = () => {
                probe.update((tx) => {
                  tx.changes.apply(rebasedChange);
                });
              };

              if (
                getAuthoredSyncCapability(liveEditor)?.writesAuthored(
                  rebasedChange
                )
              ) {
                withAuthoredPreLiftedProposal(probe, applyPreflight);
              } else {
                applyPreflight();
              }
              if (!noopBefore && probe.read.revision() === revBefore) {
                probeBlockedMessage = `Live merge preflight for "${docId}" was blocked.`;
              }
            } catch (error) {
              probeError = error;
            } finally {
              probe.destroy();
            }
            if (probeError !== null || probeBlockedMessage !== null) {
              for (const item of preparedCreates) {
                try {
                  (item.liveEditor as unknown as Editor).destroy();
                } catch {
                  // Ignore teardown errors during preflight abort.
                }
              }

              return Object.freeze({
                docId,
                message:
                  probeBlockedMessage ??
                  (probeError instanceof Error
                    ? probeError.message
                    : `Live merge preflight for "${docId}" failed.`),
                reason: 'refused',
                status: 'blocked',
              });
            }
          }
        }

        const mergeAuthor = mergeOpts?.author;
        const mergeOrigin = mergeOpts?.origin;
        const mergeTxId = mergeOpts?.txid ?? mintCohortTxId();
        const internalMerge = activeInternalMerge;
        const hasCohortListeners = cohortListeners.size > 0;
        const allTouchedDocIds = [...modifiedIds, ...createdIds, ...deletedIds];
        const skipPerDocHistory =
          internalMerge?.skipPerDocHistory === true ||
          isTrackedByUndoManager(mergeAuthor, mergeOrigin, allTouchedDocIds);
        const targetEditors = dirtyForks.map(
          ({ fork }) => fork.baseEditorRef as unknown as Editor
        );
        const wireDocs: Array<{ change: DocumentChange; docId: DocId }> = [];
        const wireCreates: WorkspaceSubmitCreateEntry[] = [];
        const wireDeletes: DocId[] = [...deletedIds];
        const deleteWasReady = new Map<DocId, boolean>();
        const addedSummaries: DocId[] = [];
        const updatedSummaries: DocId[] = [];
        const removedSummaries: DocId[] = [];
        const touchedHandles: Array<InternalHandle<TEditor>> = [];
        const recordedModified: WorkspaceRecordedModifiedDoc[] = [];
        const recordedCreated: WorkspaceRecordedCreatedDoc[] = [];
        const recordedDeleted: WorkspaceRecordedDeletedDoc[] = [];
        const appliedForks: Array<{
          beforeDoc: EditorDocumentValue;
          entry: InternalHandle<TEditor>;
          liveEditor: Editor;
          prevBranchTail: ReturnType<typeof getOwnerStore>['branchTail'];
          prevBranchTailNext:
            | NonNullable<
                ReturnType<typeof getOwnerStore>['branchTail']
              >['next']
            | undefined;
          prevSkipNextCommitCount: number;
          prevSummary: DocSummary | null;
        }> = [];
        const deferredBranchFinalizers: Array<() => void> = [];
        const captureDeletes = new Map<
          DocId,
          (doc: EditorDocumentValue | null) => void
        >();
        let forkBlockedResult: WorkspaceBranchMergeResult | null = null;
        let preparedDispatch: PreparedWorkspaceDispatch | null = null;
        let preparedDelta: WorkspaceDelta | null = null;
        let syncRefusal: Extract<
          WorkspaceSubmitReceipt,
          { status: 'refused' }
        > | null = null;

        let dispatched = false;
        const dispatchOnce = (): void => {
          if (dispatched) return;
          dispatched = true;
          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(touchedHandles);
          dispatchWorkspaceCommit(preparedDispatch);
        };

        try {
          runWithCohortObserverGuard(targetEditors, (cancelCohortObservers) => {
            committing = true;
            try {
              const branchDeltaEntries: WorkspaceDocDelta[] = [];

              for (const { fork } of dirtyForks) {
                const docId = fork.handleEntry.id;
                const liveEditor = fork.baseEditorRef as unknown as Editor;
                const liveOwner = getEditorRuntimeOwner(liveEditor);
                const liveStore = getOwnerStore(liveOwner);
                const prevBranchTail = liveStore.branchTail;
                const prevBranchTailNext = prevBranchTail?.next;
                const prevSkipNextCommitCount =
                  fork.handleEntry.skipNextCommitCount;
                const revBefore = liveEditor.read.revision();
                const liveBeforeValue = liveEditor.read.value();
                const beforeDoc = hasCohortListeners
                  ? cloneJson(liveBeforeValue)
                  : liveBeforeValue;
                const beforeRecords = getValueRecords(liveBeforeValue);
                const prevSummary = fork.handleEntry.summary;
                const res = runWithInternalBranchMergePolicy(
                  liveOwner,
                  {
                    author: mergeAuthor,
                    deferredFinalizers: deferredBranchFinalizers,
                    historySkip: skipPerDocHistory,
                    origin: mergeOrigin,
                  },
                  () =>
                    fork.branch.merge({
                      resolutions: mergeOpts?.resolutions?.[docId],
                      strategy,
                    })
                );

                if (res.status !== 'merged') {
                  forkBlockedResult = Object.freeze({
                    docId,
                    message:
                      res.status === 'blocked'
                        ? res.message
                        : `Prepared branch merge for "${docId}" unexpectedly returned "${res.status}".`,
                    reason: res.status === 'blocked' ? res.reason : 'refused',
                    status: 'blocked',
                  });
                  throw new WorkspaceError(
                    'committing',
                    `Prepared branch merge for "${docId}" unexpectedly returned "${res.status}".`,
                    { docId }
                  );
                }
                appliedForks.push({
                  beforeDoc,
                  entry: fork.handleEntry,
                  liveEditor,
                  prevBranchTail,
                  prevBranchTailNext,
                  prevSkipNextCommitCount,
                  prevSummary,
                });
                if (liveEditor.read.revision() !== revBefore) {
                  fork.handleEntry.skipNextCommitCount += 1;
                }
                const liveAfterValue = liveEditor.read.value();

                if (hasCohortListeners && !res.change.empty) {
                  const afterDoc = cloneJson(liveAfterValue);

                  recordedModified.push(
                    Object.freeze({
                      afterDoc,
                      beforeDoc,
                      change: res.change,
                      docId,
                      incarnation: fork.handleEntry.incarnation,
                      inverse: res.change.invert(beforeDoc),
                    })
                  );
                }
                const updatedSummary = computeSummaryFromEditor(
                  fork.handleEntry,
                  fork.baseEditorRef
                );
                const summaryChanged =
                  updatedSummary !== fork.handleEntry.summary;

                if (summaryChanged) {
                  fork.handleEntry.summary = updatedSummary;
                  updateHandleSnapshotOnly(fork.handleEntry);
                  touchedHandles.push(fork.handleEntry);
                  updatedSummaries.push(docId);
                }
                const bodyChanged =
                  !res.change.empty && !isInternalRecordsOnlyChange(res.change);
                const recordDelta = extractPublicRecordDelta(
                  beforeRecords,
                  getValueRecords(liveAfterValue)
                );

                if (
                  summaryChanged ||
                  bodyChanged ||
                  recordDelta.kind !== 'unchanged'
                ) {
                  branchDeltaEntries.push(
                    Object.freeze({
                      bodyChanged,
                      docId,
                      kind: 'upsert' as const,
                      recordDelta,
                      summary: fork.handleEntry.summary ?? updatedSummary,
                      summaryChanged,
                    })
                  );
                }
                if ((transportConn || cohortBridge) && !res.change.empty) {
                  wireDocs.push({ change: res.change, docId });
                }
              }

              // All dirty forks committed cleanly; now advance their branch bases.
              for (const finalize of deferredBranchFinalizers) {
                finalize();
              }

              for (const item of preparedCreates) {
                const entry = ensureHandleEntry(item.docId);

                entry.incarnation = mintDocIncarnation();
                entry.baseSummaryMeta = item.baseSummaryMeta;
                bindHydratedEditor(entry, item.liveEditor, {
                  emitCommit: false,
                  notify: false,
                });
                recordedCreated.push(
                  Object.freeze({
                    afterDoc: cloneJson(item.stagedValue),
                    ...(item.baseSummaryMeta !== undefined
                      ? { baseSummaryMeta: item.baseSummaryMeta }
                      : {}),
                    docId: item.docId,
                    incarnation: entry.incarnation,
                  })
                );
                touchedHandles.push(entry);
                addedSummaries.push(item.docId);
                if (entry.summary) {
                  branchDeltaEntries.push(
                    Object.freeze({
                      bodyChanged: true,
                      docId: item.docId,
                      kind: 'upsert' as const,
                      recordDelta: REPLACE_RECORD_DELTA,
                      summary: entry.summary,
                      summaryChanged: true,
                    })
                  );
                }
                if (transportConn) {
                  wireCreates.push({
                    docId: item.docId,
                    initialValue: cloneJson(item.stagedValue),
                    summary: item.baseSummaryMeta,
                  });
                }
                item.rec.stopBranchSub();
                destroyBranchEditor(item.rec.editor);
              }
              created.clear();

              for (const docId of deletedIds) {
                const entry = handles.get(docId);

                if (entry) {
                  const deletedBeforeDoc =
                    entry.editor !== null
                      ? cloneJson(
                          (entry.editor as unknown as Editor).read.value()
                        )
                      : entry.evictedDocument
                        ? cloneJson(entry.evictedDocument.document)
                        : null;
                  let beforeDocPromise:
                    | Promise<EditorDocumentValue | null>
                    | undefined;

                  if (
                    deletedBeforeDoc === null &&
                    hasCohortListeners &&
                    persistence &&
                    transportConn === null
                  ) {
                    beforeDocPromise = new Promise<EditorDocumentValue | null>(
                      (resolve) => {
                        captureDeletes.set(docId, resolve);
                      }
                    );
                  }

                  recordedDeleted.push(
                    Object.freeze({
                      ...(entry.baseSummaryMeta !== undefined
                        ? { baseSummaryMeta: entry.baseSummaryMeta }
                        : {}),
                      beforeDoc: deletedBeforeDoc,
                      ...(beforeDocPromise !== undefined
                        ? { beforeDocPromise }
                        : {}),
                      docId,
                      incarnation: entry.incarnation,
                    })
                  );
                  deleteWasReady.set(docId, entry.status === 'ready');
                  if (entry.editor !== null) {
                    entry.stopEditorSub?.();
                    entry.stopEditorSub = null;
                    const oldEditor = entry.editor;

                    entry.editor = null;
                    entry.summaryIndex = null;
                    entry.generation += 1;
                    lruOrder.delete(docId);
                    if (transportConn) {
                      sendWire({ docId, type: 'doc-close' });
                    }
                    try {
                      (oldEditor as unknown as Editor).destroy();
                    } catch {
                      // Ignore teardown errors.
                    }
                  }
                  entry.evictedDocument = undefined;
                  entry.baseSummaryMeta = undefined;
                  entry.lens = undefined;
                  entry.confirmedDoc = undefined;
                  entry.dirty = false;
                  entry.summary = null;
                  entry.status = 'unavailable';
                  updateHandleSnapshotOnly(entry);
                  touchedHandles.push(entry);
                }
                coveringShapes.delete(docId);
                removedSummaries.push(docId);
                branchDeltaEntries.push(
                  Object.freeze({
                    docId,
                    kind: 'remove' as const,
                    reason: 'deleted' as const,
                  })
                );
              }
              deleted.clear();
              bumpBranchVersion();

              // Publish graph, indexes, and revision BEFORE per-editor commit observers drain.
              preparedDispatch = commitWorkspaceState({
                added: addedSummaries,
                author: mergeAuthor,
                ...(captureDeletes.size > 0 ? { captureDeletes } : {}),
                origin: mergeOrigin,
                persistDocs: [...createdIds, ...modifiedIds],
                removed: removedSummaries,
                skipPersistence: transportConn !== null,
                txid: mergeTxId,
                updated: updatedSummaries,
              });
              preparedDelta = prepareWorkspaceDelta(branchDeltaEntries, {
                author: mergeAuthor,
                origin: mergeOrigin,
                txid: mergeTxId,
              });
            } catch (commitError) {
              // Roll back any live editors already mutated earlier in this cohort,
              // restore their branch lineage tails, and cancel queued commit observers
              // so zero speculative commits or deltas leak and staged work stays intact.
              for (let i = appliedForks.length - 1; i >= 0; i -= 1) {
                const applied = appliedForks[i];
                const appliedOwner = getEditorRuntimeOwner(applied.liveEditor);

                try {
                  const rollbackIsSetValued = schemaSetValuedResolver(
                    getCompiledEditorSchema(appliedOwner)
                  );
                  const rollbackChange = documentChangeBetween(
                    applied.liveEditor.read.value(),
                    applied.beforeDoc,
                    { isSetValued: rollbackIsSetValued }
                  );

                  if (!rollbackChange.empty) {
                    getEditorRuntime(applied.liveEditor).update(
                      (tx) => {
                        tx.changes.apply(rollbackChange);
                      },
                      {
                        ignoreGuardRefusals: true,
                        skipCorrections: true,
                        tags: ['history-skip'],
                      }
                    );
                  }
                } catch {
                  // Best-effort rollback on catastrophic failure.
                }
                const appliedStore = getOwnerStore(appliedOwner);

                if (applied.prevBranchTail) {
                  applied.prevBranchTail.next =
                    applied.prevBranchTailNext ?? null;
                }
                appliedStore.branchTail = applied.prevBranchTail;
                applied.entry.skipNextCommitCount =
                  applied.prevSkipNextCommitCount;
                applied.entry.summary = applied.prevSummary;
                updateHandleSnapshotOnly(applied.entry);
              }
              cancelCohortObservers();
              for (const item of preparedCreates) {
                try {
                  (item.liveEditor as unknown as Editor).destroy();
                } catch {
                  // Ignore teardown errors during rollback.
                }
              }
              dispatched = true;
              if (forkBlockedResult !== null) return;
              throw commitError;
            } finally {
              committing = false;
            }

            // Dispatch optimistic revision BEFORE synchronous transport refusal so commit revisions stay monotonic.
            dispatchOnce();

            // Enqueue cohort submit BEFORE per-editor commit observers run so any observer edit queues after it.
            if (
              transportConn &&
              (wireDocs.length > 0 ||
                wireCreates.length > 0 ||
                wireDeletes.length > 0)
            ) {
              enqueueSubmit({
                creates: wireCreates,
                deleteWasReady,
                deletes: wireDeletes,
                docs: wireDocs,
                onRefused: (receipt) => {
                  syncRefusal = receipt;
                },
              });
              if (syncRefusal === null) {
                enqueuePersistenceCohort(
                  [
                    ...addedSummaries,
                    ...updatedSummaries,
                    ...createdIds,
                    ...modifiedIds,
                  ],
                  removedSummaries
                );
              }
            } else if (cohortBridge) {
              const cohortDocs: CrossTabCohortCommitDoc[] = [];
              const wireDocsById = new Map(
                wireDocs.map((item) => [item.docId, item] as const)
              );
              const touchedIds = new Set<DocId>([
                ...addedSummaries,
                ...updatedSummaries,
                ...createdIds,
                ...modifiedIds,
              ]);

              for (const docId of touchedIds) {
                const entry = handles.get(docId);

                if (!entry?.summary) continue;
                const docVal =
                  entry.editor !== null
                    ? cloneJson(
                        (entry.editor as unknown as Editor).read.value()
                      )
                    : entry.evictedDocument?.document
                      ? cloneJson(entry.evictedDocument.document)
                      : undefined;

                if (!docVal) continue;
                const wireDoc = wireDocsById.get(docId);

                cohortDocs.push({
                  ...(wireDoc ? { change: wireDoc.change.toJSON() } : {}),
                  docId,
                  document: docVal,
                  isCreate: createdIds.includes(docId),
                  summary: entry.summary,
                });
              }
              cohortBridge.submitCommit({
                deletes: removedSummaries,
                docs: cohortDocs,
              });
            }
          });
        } finally {
          dispatchOnce();
        }

        if (forkBlockedResult !== null) {
          return forkBlockedResult;
        }

        if (syncRefusal !== null) {
          const refused: Extract<
            WorkspaceSubmitReceipt,
            { status: 'refused' }
          > = syncRefusal;

          return Object.freeze({
            ...(refused.docId !== undefined ? { docId: refused.docId } : {}),
            message: refused.message,
            reason: 'remote-refused',
            status: 'blocked',
          });
        }

        if (
          cohortListeners.size > 0 &&
          (recordedModified.length > 0 ||
            recordedCreated.length > 0 ||
            recordedDeleted.length > 0)
        ) {
          const recordedCohort: WorkspaceRecordedCohort = Object.freeze({
            ...(mergeAuthor !== undefined ? { author: mergeAuthor } : {}),
            created: Object.freeze(recordedCreated),
            deleted: Object.freeze(recordedDeleted),
            modified: Object.freeze(recordedModified),
            ...(mergeOrigin !== undefined ? { origin: mergeOrigin } : {}),
            ...(internalMerge?.replayToken !== undefined
              ? { replayToken: internalMerge.replayToken }
              : {}),
            timestamp: Date.now(),
            txid: mergeTxId,
          });

          for (const listener of [...cohortListeners]) {
            listener(recordedCohort);
          }
        }

        return Object.freeze({
          created: createdIds,
          deleted: deletedIds,
          modified: modifiedIds,
          status: 'merged',
        });
      },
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

  const graphReader = graph.asReader();

  const workspaceObj: Workspace<TEditor> = {
    branch: createWorkspaceBranch,
    create: (createOpts) => {
      assertAlive();
      assertClosedWorkspaceOptions(
        createOpts,
        CREATE_DOC_ALLOWED_KEYS,
        'Workspace.create'
      );
      if (committing) {
        throw new WorkspaceError(
          'committing',
          'Cannot call workspace.create() during an active cohort commit.'
        );
      }

      const id = createOpts?.id ?? mintDocId();

      if (!isValidDocId(id)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Invalid workspace document ID: "${String(id)}".`
        );
      }
      const existing = handles.get(id);

      if (existing && (graph.hasSummary(id) || existing.status === 'ready')) {
        throw new WorkspaceError(
          'doc-exists',
          `Document "${id}" already exists in this workspace.`,
          { docId: id }
        );
      }

      const entry = ensureHandleEntry(id);

      entry.incarnation = mintDocIncarnation();
      entry.baseSummaryMeta = createOpts?.summary;
      const initialSummary = createOpts?.summary
        ? normalizeDocSummary(id, createOpts.summary, 1)
        : undefined;
      const editor = options.createEditor({
        docId: id,
        initialValue: createOpts?.initialValue,
        summary: initialSummary,
      });

      bindHydratedEditor(entry, editor, { emitCommit: true });

      if (transportConn) {
        enqueueSubmit({
          creates: [
            {
              docId: id,
              initialValue: cloneJson(
                (editor as unknown as Editor).read.value()
              ),
              summary: createOpts?.summary,
            },
          ],
        });
      } else if (cohortBridge && entry.summary) {
        const docVal = cloneJson((editor as unknown as Editor).read.value());

        cohortBridge.submitCommit({
          docs: [
            {
              docId: id,
              document: docVal,
              isCreate: true,
              summary: entry.summary,
            },
          ],
        });
      }

      return entry.handle;
    },
    delete: (idOrUrl) => {
      assertAlive();
      if (committing) {
        throw new WorkspaceError(
          'committing',
          'Cannot call workspace.delete() during an active cohort commit.'
        );
      }
      const id = resolveDocIdInput(idOrUrl);
      const entry = handles.get(id);

      if (!entry || (!graph.hasSummary(id) && entry.status !== 'ready')) {
        return false;
      }

      const wasReady = entry.status === 'ready';

      if (entry.editor !== null) {
        evictHandleInternal(entry, true);
      }
      entry.evictedDocument = undefined;
      entry.baseSummaryMeta = undefined;
      entry.lens = undefined;
      entry.confirmedDoc = undefined;
      entry.dirty = false;
      entry.summary = null;
      entry.status = 'unavailable';
      coveringShapes.delete(id);
      schemaContextByDoc.delete(id);
      revokeSkeletonViewsForDoc(id);
      emitWorkspaceDelta([
        Object.freeze({
          docId: id,
          kind: 'remove' as const,
          reason: 'deleted' as const,
        }),
      ]);
      notifyHandle(entry);
      emitWorkspaceCommit({ removed: [id] });

      if (transportConn) {
        enqueueSubmit({
          deleteWasReady: new Map([[id, wasReady]]),
          deletes: [id],
        });
      } else if (cohortBridge) {
        cohortBridge.submitCommit({
          deletes: [id],
        });
      }

      return true;
    },
    deltaSeq: () => deltaSeq,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const listener of [...destroyListeners]) {
        try {
          listener();
        } catch {
          // Ignore destroy listener errors during workspace teardown.
        }
      }
      destroyListeners.clear();
      for (const sub of shapeSubs.values()) {
        sub.closed = true;
        sub.status = 'closed';
        const waiters = sub.liveWaiters.splice(0);

        for (const waiter of waiters) {
          waiter.reject(
            new WorkspaceError('destroyed', 'Workspace destroyed.')
          );
        }
      }
      shapeSubs.clear();
      for (const views of [...activeSkeletonViews.values()]) {
        for (const view of [...views]) {
          view.close();
        }
      }
      activeSkeletonViews.clear();
      for (const pending of pendingSkeletonRequests.values()) {
        pending.reject(new WorkspaceError('destroyed', 'Workspace destroyed.'));
      }
      pendingSkeletonRequests.clear();
      for (const pending of pendingBlocksRequests.values()) {
        pending.reject(new WorkspaceError('destroyed', 'Workspace destroyed.'));
      }
      pendingBlocksRequests.clear();
      schemaContextByDoc.clear();
      cohortBridge?.destroy();
      cohortBridge = null;
      transportConn?.close();
      for (const entry of handles.values()) {
        entry.stopEditorSub?.();
        entry.stopEditorSub = null;
        if (entry.editor !== null) {
          try {
            (entry.editor as unknown as Editor).destroy();
          } catch {
            // Ignore teardown errors.
          }
          entry.editor = null;
        }
        const waiters = entry.pendingWaiters.splice(0);

        for (const waiter of waiters) {
          waiter.reject(
            new WorkspaceError('destroyed', 'Workspace destroyed.')
          );
        }
        entry.listeners.clear();
      }
      handles.clear();
      lruOrder.clear();
      coveringShapes.clear();
      workspaceListeners.clear();
      workspaceDeltaListeners.clear();
      submitQueue.length = 0;
      inFlightSubmit = null;
    },
    doc: (idOrUrl) => {
      assertAlive();
      const id = resolveDocIdInput(idOrUrl);

      return ensureHandleEntry(id).handle;
    },
    evict: (idOrUrl) => {
      assertAlive();
      const id = resolveDocIdInput(idOrUrl);
      const entry = handles.get(id);

      if (!entry) return false;

      return evictHandleInternal(entry, false);
    },
    flush: async () => {
      if (cohortBridge) {
        await cohortBridge.flush();
      }
      if (persistence) {
        await persistence.flush();
      }
    },
    graph: graphReader,
    importCold: (idOrUrl, document, importOpts) => {
      try {
        assertAlive();
        if (committing) {
          return Promise.reject(
            new WorkspaceError(
              'committing',
              'Cannot call workspace.importCold() during an active cohort commit.'
            )
          );
        }
        const id = resolveDocIdInput(idOrUrl);
        const entry = ensureHandleEntry(id);
        const nextDoc = cloneJson(document);
        const syncTransport = importOpts?.syncTransport ?? true;
        const hadSummary = graph.hasSummary(id);

        if (entry.editor !== null) {
          const liveEditor = entry.editor as unknown as Editor;
          const prevDoc = cloneJson(liveEditor.read.value());
          const prevRecords = getValueRecords(liveEditor.read.value());
          const prevSummary = entry.summary;

          // Suppress subscribeCommit's side-channel emission so importCold emits and
          // enqueues at most once (eliminating hydrated double-submits).
          entry.skipNextCommitCount += 1;
          try {
            liveEditor.update.value.replace(nextDoc);
          } catch (error) {
            if (entry.skipNextCommitCount > 0) {
              entry.skipNextCommitCount -= 1;
            }
            throw error;
          }
          if (importOpts?.summary !== undefined) {
            entry.baseSummaryMeta = importOpts.summary;
          }
          const nextSummary = computeSummaryFromEditor(entry, entry.editor);
          const summaryChanged =
            !hadSummary ||
            prevSummary === null ||
            !summaryContentEqual(prevSummary, nextSummary);
          const recordDelta = extractPublicRecordDelta(
            prevRecords,
            getValueRecords(liveEditor.read.value())
          );

          entry.summary = nextSummary;
          entry.confirmedDoc = cloneJson(liveEditor.read.value());
          emitWorkspaceDelta([
            Object.freeze({
              bodyChanged: true,
              docId: id,
              kind: 'upsert' as const,
              recordDelta,
              summary: nextSummary,
              summaryChanged,
            }),
          ]);
          notifyHandle(entry);
          emitWorkspaceCommit(hadSummary ? { updated: [id] } : { added: [id] });

          if (
            syncTransport &&
            !entry.transportBlocked &&
            transportConn &&
            !jsonEqual(prevDoc, nextDoc)
          ) {
            const change = documentChangeBetween(prevDoc, nextDoc, {});

            if (!change.empty) {
              enqueueSubmit({ docs: [{ change, docId: id }] });
            }
          } else if (cohortBridge && !jsonEqual(prevDoc, nextDoc)) {
            const change = documentChangeBetween(prevDoc, nextDoc, {});
            const snapshotDoc = cloneJson(liveEditor.read.value());

            cohortBridge.submitCommit({
              docs: [
                {
                  ...(!change.empty ? { change: change.toJSON() } : {}),
                  docId: id,
                  document: snapshotDoc,
                  summary: nextSummary,
                },
              ],
            });
          }

          return Promise.resolve(nextSummary);
        }

        // Cold `'idle'` path: validate and stamp `PersistedDocument` via this doc's own
        // disposable editor before mutating any handle metadata or publishing state.
        const effectiveBaseSummaryMeta =
          importOpts?.summary !== undefined
            ? importOpts.summary
            : entry.baseSummaryMeta;
        let previewProjected: DocSummaryInput | null = null;

        try {
          const coldCtx = {
            value: () => nextDoc,
          } as unknown as IndexReadContext;

          previewProjected = projection.compute(coldCtx, id);
        } catch {
          previewProjected = null;
        }

        const previewSummary =
          previewProjected !== null
            ? normalizeDocSummary(
                id,
                mergeSummaryMeta(previewProjected, effectiveBaseSummaryMeta),
                (entry.summary?.summaryRevision ?? 0) + 1
              )
            : effectiveBaseSummaryMeta !== undefined
              ? normalizeDocSummary(
                  id,
                  effectiveBaseSummaryMeta,
                  (entry.summary?.summaryRevision ?? 0) + 1
                )
              : (entry.summary ?? undefined);

        const probeEditor = options.createEditor({
          docId: id,
          initialValue: nextDoc,
          ...(previewSummary !== undefined ? { summary: previewSummary } : {}),
        });
        let persistedEnvelope: PersistedDocument;
        let projectedInput: DocSummaryInput;

        try {
          const rawProbe = probeEditor as unknown as Editor;

          persistedEnvelope = cloneJson(rawProbe.read.persisted());
          const probeSummaryIndex = createDocSummaryIndex(id, projection);

          projectedInput = rawProbe.read.index(probeSummaryIndex);
        } finally {
          try {
            (probeEditor as unknown as Editor).destroy();
          } catch {
            // Ignore teardown errors on disposable validation probe.
          }
        }

        if (importOpts?.summary !== undefined) {
          entry.baseSummaryMeta = importOpts.summary;
        }
        const mergedMeta = mergeSummaryMeta(
          projectedInput,
          entry.baseSummaryMeta
        );
        const nextRev = (entry.summary?.summaryRevision ?? 0) + 1;
        const candidate = normalizeDocSummary(id, mergedMeta, nextRev);
        const nextSummary =
          entry.summary && summaryContentEqual(entry.summary, candidate)
            ? entry.summary
            : candidate;

        const summaryChanged = !hadSummary || entry.summary !== nextSummary;

        entry.evictedDocument = persistedEnvelope;
        entry.generation += 1;
        entry.summary = nextSummary;
        entry.status = 'idle';
        emitWorkspaceDelta([
          Object.freeze({
            bodyChanged: true,
            docId: id,
            kind: 'upsert' as const,
            recordDelta: REPLACE_RECORD_DELTA,
            summary: nextSummary,
            summaryChanged,
          }),
        ]);
        notifyHandle(entry);
        emitWorkspaceCommit(hadSummary ? { updated: [id] } : { added: [id] });

        if (syncTransport && !entry.transportBlocked && transportConn) {
          if (hadSummary) {
            const prevConfirmed = entry.confirmedDoc;

            if (prevConfirmed) {
              const change = documentChangeBetween(
                prevConfirmed,
                persistedEnvelope.document,
                {}
              );

              if (!change.empty) {
                enqueueSubmit({ docs: [{ change, docId: id }] });
              }
            }
          } else {
            enqueueSubmit({
              creates: [
                {
                  docId: id,
                  initialValue: persistedEnvelope.document,
                  summary: importOpts?.summary,
                },
              ],
            });
          }
        } else if (cohortBridge) {
          const prevBase = entry.lastAuthoritativeDoc ?? entry.confirmedDoc;
          const change = prevBase
            ? documentChangeBetween(prevBase, persistedEnvelope.document, {})
            : null;
          const baseVersion = cohortBridge.getAuthoritativeVersion(id);
          const snapshotDoc = cloneJson(persistedEnvelope.document);

          cohortBridge.submitCommit({
            docs: [
              {
                ...(prevBase !== undefined
                  ? { baseDoc: cloneJson(prevBase) }
                  : {}),
                baseVersion,
                ...(change && !change.empty ? { change: change.toJSON() } : {}),
                docId: id,
                document: snapshotDoc,
                summary: nextSummary,
              },
            ],
          });
        }
        entry.confirmedDoc = cloneJson(persistedEnvelope.document);

        return Promise.resolve(nextSummary);
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
    list: () => {
      assertAlive();

      return graph.listSummaries();
    },
    open: async (idOrUrl, openOpts) => {
      assertAlive();
      assertClosedWorkspaceOptions(
        openOpts,
        OPEN_DOC_ALLOWED_KEYS,
        'Workspace.open'
      );
      const rootId = resolveDocIdInput(idOrUrl);
      const rootHandle = await openSingleDoc(rootId, openOpts);

      const resolveSpec = openOpts?.resolve;

      if (!resolveSpec || rootHandle.status() !== 'ready') {
        return rootHandle;
      }

      const maxLinkDepth =
        typeof resolveSpec.links === 'number'
          ? Math.max(0, resolveSpec.links)
          : resolveSpec.links
            ? 1
            : 0;
      const maxEmbedDepth =
        typeof resolveSpec.embeds === 'number'
          ? Math.max(0, resolveSpec.embeds)
          : resolveSpec.embeds
            ? 1
            : 0;
      const maxDocs = Math.max(
        1,
        resolveSpec.maxDocs ?? DEFAULT_RESOLVE_MAX_DOCS
      );

      if (maxLinkDepth === 0 && maxEmbedDepth === 0) {
        return rootHandle;
      }

      const releaseRootPin = rootHandle.retain();

      try {
        const visited = new Set<DocId>([rootId]);
        const queue: Array<Readonly<{ depth: number; id: DocId }>> = [
          { depth: 0, id: rootId },
        ];

        for (let i = 0; i < queue.length && visited.size < maxDocs; i += 1) {
          if (openOpts?.signal?.aborted) break;
          const current = queue[i];

          if (!current) continue;
          const edges = graph.outgoing(current.id);

          for (const edge of edges) {
            if (visited.size >= maxDocs) break;
            const limit = edge.kind === 'embed' ? maxEmbedDepth : maxLinkDepth;

            if (current.depth + 1 > limit) continue;
            if (visited.has(edge.to)) continue;
            visited.add(edge.to);
            const childHandle = await openSingleDoc(edge.to, {
              signal: openOpts?.signal,
            });

            if (childHandle.status() === 'ready') {
              queue.push({ depth: current.depth + 1, id: edge.to });
            }
          }
        }
      } finally {
        releaseRootPin();
      }

      return rootHandle;
    },
    openSkeleton: async (
      idOrUrl,
      openOpts?: OpenDocumentSkeletonOptions
    ): Promise<DocumentSkeletonView | null> => {
      assertAlive();
      assertClosedWorkspaceOptions(
        openOpts,
        OPEN_SKELETON_ALLOWED_KEYS,
        'Workspace.openSkeleton'
      );
      if (openOpts?.signal?.aborted) {
        throw toAbortError(openOpts.signal, 'Workspace.openSkeleton aborted.');
      }
      const docId = resolveDocIdInput(idOrUrl);
      const localSource = openOpts?.localSource;

      const remoteSource: DocumentBlockSource = {
        getDocumentSkeleton: (targetDocId, reqOpts) => {
          if (destroyed) {
            return Promise.reject(
              new WorkspaceError('destroyed', 'Workspace has been destroyed.')
            );
          }
          if (reqOpts?.signal?.aborted) {
            return Promise.reject(
              toAbortError(reqOpts.signal, 'Skeleton request aborted.')
            );
          }
          if (!transportConn) return Promise.resolve(null);

          return new Promise<DocumentSkeleton | null>((resolve, reject) => {
            skeletonReqSeq += 1;
            const requestId = `sk-${skeletonReqSeq}`;
            const onAbort = () => {
              pendingSkeletonRequests.delete(requestId);
              reject(
                toAbortError(
                  reqOpts?.signal as AbortSignal,
                  'Skeleton request aborted.'
                )
              );
            };

            const wireMessage: WorkspaceWireClientMessage = {
              docId: targetDocId,
              ...(reqOpts?.limit !== undefined ? { limit: reqOpts.limit } : {}),
              requestId,
              ...(reqOpts?.start !== undefined ? { start: reqOpts.start } : {}),
              type: 'doc-skeleton',
            };

            reqOpts?.signal?.addEventListener('abort', onAbort, { once: true });
            pendingSkeletonRequests.set(requestId, {
              docId: targetDocId,
              grantGeneration: latestGrantGeneration,
              reject: (err) => {
                reqOpts?.signal?.removeEventListener('abort', onAbort);
                reject(err);
              },
              resend: () => {
                sendWire(wireMessage);
              },
              resolve: (skeleton) => {
                reqOpts?.signal?.removeEventListener('abort', onAbort);
                resolve(skeleton);
              },
            });
            sendWire(wireMessage);
          });
        },
        hydrateBlocks: (targetDocId, query, reqOpts) => {
          if (destroyed) {
            return Promise.reject(
              new WorkspaceError('destroyed', 'Workspace has been destroyed.')
            );
          }
          if (reqOpts?.signal?.aborted) {
            return Promise.reject(
              toAbortError(reqOpts.signal, 'Block hydration aborted.')
            );
          }
          if (!transportConn) return Promise.resolve(null);

          return new Promise<DocumentBlockBatch | null>((resolve, reject) => {
            skeletonReqSeq += 1;
            const requestId = `bk-${skeletonReqSeq}`;
            const onAbort = () => {
              pendingBlocksRequests.delete(requestId);
              reject(
                toAbortError(
                  reqOpts?.signal as AbortSignal,
                  'Block hydration aborted.'
                )
              );
            };

            const wireMessage: WorkspaceWireClientMessage = {
              docId: targetDocId,
              query,
              requestId,
              type: 'doc-blocks',
            };

            reqOpts?.signal?.addEventListener('abort', onAbort, { once: true });
            pendingBlocksRequests.set(requestId, {
              docId: targetDocId,
              grantGeneration: latestGrantGeneration,
              reject: (err) => {
                reqOpts?.signal?.removeEventListener('abort', onAbort);
                reject(err);
              },
              resend: () => {
                sendWire(wireMessage);
              },
              resolve: (batch) => {
                reqOpts?.signal?.removeEventListener('abort', onAbort);
                resolve(batch);
              },
            });
            sendWire(wireMessage);
          });
        },
      };

      const localFallbackSource: DocumentBlockSource = {
        getDocumentSkeleton: async (targetDocId, reqOpts) => {
          if (destroyed) return null;
          const doc = await workspaceObj.readDocument(targetDocId);

          if (!doc || destroyed) return null;
          const indexed = buildIndexedDocumentBlocks(doc, {
            revisionContext: `local:${targetDocId}`,
          });

          return pageIndexedSkeleton(indexed, {
            limit: reqOpts?.limit,
            start: reqOpts?.start,
          });
        },
        hydrateBlocks: async (targetDocId, query) => {
          if (destroyed) return null;
          const doc = await workspaceObj.readDocument(targetDocId);

          if (!doc || destroyed) return null;
          const indexed = buildIndexedDocumentBlocks(doc, {
            revisionContext: `local:${targetDocId}`,
          });

          return sliceIndexedDocumentBlocks(indexed, query);
        },
      };

      const primarySource = transportConn
        ? remoteSource
        : (localSource ?? localFallbackSource);

      pendingSkeletonOpens.set(
        docId,
        (pendingSkeletonOpens.get(docId) ?? 0) + 1
      );
      try {
        let initialSkeleton = await primarySource.getDocumentSkeleton(docId, {
          layoutKey: openOpts?.layoutKey,
          limit: openOpts?.limit,
          signal: openOpts?.signal,
          start: openOpts?.start,
        });

        let resolvedPrimary = primarySource;

        if (!initialSkeleton && !transportConn && localSource) {
          initialSkeleton = await localFallbackSource.getDocumentSkeleton(
            docId,
            {
              layoutKey: openOpts?.layoutKey,
              limit: openOpts?.limit,
              signal: openOpts?.signal,
              start: openOpts?.start,
            }
          );
          resolvedPrimary = localFallbackSource;
        }

        if (!initialSkeleton || destroyed) return null;

        let registered: InternalSkeletonView | null = null;
        const view = createDocumentSkeletonView({
          defaultBlockHeight: openOpts?.defaultBlockHeight,
          docId,
          initialSkeleton,
          layoutKey: openOpts?.layoutKey,
          localSource:
            localSource && resolvedPrimary !== localSource
              ? localSource
              : undefined,
          maxCachedBlocks: openOpts?.maxCachedBlocks,
          onClose: () => {
            if (!registered) return;
            detachSkeletonGovernor(registered);
            const set = activeSkeletonViews.get(docId);

            if (set) {
              set.delete(registered);
              if (set.size === 0) {
                activeSkeletonViews.delete(docId);
                if (
                  transportConn &&
                  !destroyed &&
                  (pendingSkeletonOpens.get(docId) ?? 0) === 0
                ) {
                  sendWire({ docId, type: 'doc-skeleton-close' });
                }
              }
            }
          },
          pageLimit: openOpts?.limit,
          primarySource: resolvedPrimary,
        });

        registered = view;
        let set = activeSkeletonViews.get(docId);

        if (!set) {
          set = new Set();
          activeSkeletonViews.set(docId, set);
        }
        set.add(view);
        const wsGovernor = getAttachedMemoryGovernor(frozenWorkspace);

        if (wsGovernor) {
          attachSkeletonGovernor(view, wsGovernor);
        }

        return view;
      } finally {
        const nextPending = (pendingSkeletonOpens.get(docId) ?? 1) - 1;

        if (nextPending <= 0) {
          pendingSkeletonOpens.delete(docId);
        } else {
          pendingSkeletonOpens.set(docId, nextPending);
        }
      }
    },
    readDocument: async (idOrUrl) => {
      assertAlive();
      const id = resolveDocIdInput(idOrUrl);
      const entry = handles.get(id);

      if (!entry) return null;
      if (entry.editor !== null) {
        return cloneJson((entry.editor as unknown as Editor).read.value());
      }
      if (entry.evictedDocument !== undefined) {
        return cloneJson(entry.evictedDocument.document);
      }
      if (persistence) {
        const startGeneration = entry.generation;
        const startSummaryRev = entry.summary?.summaryRevision;
        const loaded = await persistence.loadDocWithRef(id);

        if (destroyed) {
          throw new WorkspaceError(
            'destroyed',
            'Workspace has been destroyed.'
          );
        }
        if (loaded === null) return null;

        let probe: TEditor;

        try {
          probe = options.createEditor({
            docId: id,
            initialValue: cloneJson(loaded.envelope),
            summary: entry.summary ?? undefined,
          });
        } catch (error) {
          throw classifyWorkspaceEditorError(id, error, true);
        }

        let nextPersisted: PersistedDocument;
        let migratedSummary: DocSummary | null = null;
        let migrated = false;

        try {
          const rawProbe = probe as unknown as Editor;

          nextPersisted = cloneJson(rawProbe.read.persisted());
          migrated =
            !isPersistedSchemaCompatible(
              loaded.envelope.schema,
              nextPersisted.schema
            ) || !jsonEqual(loaded.envelope.document, nextPersisted.document);
          if (migrated) {
            const probeSummaryIndex = createDocSummaryIndex(id, projection);
            const projected = rawProbe.read.index(probeSummaryIndex);
            const merged = mergeSummaryMeta(projected, entry.baseSummaryMeta);
            const candidate = normalizeDocSummary(
              id,
              merged,
              (entry.summary?.summaryRevision ?? 0) + 1
            );

            migratedSummary =
              entry.summary && summaryContentEqual(entry.summary, candidate)
                ? entry.summary
                : candidate;
          }
        } finally {
          try {
            (probe as unknown as Editor).destroy();
          } catch {
            // Ignore teardown errors on disposable cold-read probe.
          }
        }

        if (
          migrated &&
          !destroyed &&
          entry.editor === null &&
          entry.evictedDocument === undefined &&
          !entry.dirty &&
          entry.generation === startGeneration &&
          entry.summary !== null &&
          entry.summary.summaryRevision === startSummaryRev
        ) {
          const prevSummary = entry.summary;
          const nextSummary = migratedSummary ?? prevSummary;
          const summaryChanged = !summaryContentEqual(prevSummary, nextSummary);

          entry.evictedDocument = nextPersisted;
          if (summaryChanged) {
            entry.summary = nextSummary;
          }
          const prepared = summaryChanged
            ? commitWorkspaceState({
                skipPersistence: true,
                updated: [id],
              })
            : null;

          emitWorkspaceDelta([
            Object.freeze({
              bodyChanged: true,
              docId: id,
              kind: 'upsert' as const,
              recordDelta: REPLACE_RECORD_DELTA,
              summary: nextSummary,
              summaryChanged,
            }),
          ]);
          if (summaryChanged) {
            notifyHandle(entry);
          }
          dispatchWorkspaceCommit(prepared);
          enqueuePersistenceCohort(
            [id],
            [],
            new Map([[id, loaded.ref.docHash]])
          );
        }

        return cloneJson(nextPersisted.document);
      }

      return null;
    },
    readIndex: indexRuntime.read,
    revision: () => workspaceRevision,
    subscribe: (listener) => {
      assertAlive();
      workspaceListeners.add(listener);

      return () => {
        workspaceListeners.delete(listener);
      };
    },
    subscribeDeltas: (listener) => {
      assertAlive();
      workspaceDeltaListeners.add(listener);

      return () => {
        workspaceDeltaListeners.delete(listener);
      };
    },
    subscribeIndex: (
      handle: object,
      keyOrListener: string | number | (() => void),
      maybeListener?: () => void
    ) => {
      assertAlive();

      return indexRuntime.subscribe(handle, keyOrListener, maybeListener);
    },
    subscribeShape: (spec) => {
      assertAlive();
      assertClosedWorkspaceOptions(
        spec,
        SHAPE_SPEC_ALLOWED_KEYS,
        'Workspace.subscribeShape'
      );
      if (spec.where !== undefined) {
        assertValidShapeFilter(spec.where);
      }

      shapeSubSeq += 1;
      const id = `shape-${shapeSubSeq}`;
      const matchedSummaries = new Map<DocId, DocSummary>();
      const initialStatus: ShapeSubscriptionStatus = transportConn
        ? 'connecting'
        : 'live';

      if (!transportConn) {
        for (const summary of graph.listSummaries()) {
          if (!spec.where || evaluateShapeFilter(summary, spec.where)) {
            matchedSummaries.set(summary.id, summary);
          }
        }
      }

      const sub: InternalShapeSub = {
        closed: false,
        cursor: null,
        id,
        listeners: new Set(),
        liveWaiters: [],
        matchedSummaries,
        snapshot: makeShapeSnapshot(initialStatus, null, matchedSummaries),
        spec: Object.freeze({ ...spec }),
        status: initialStatus,
        subscription: null as unknown as WorkspaceShapeSubscription,
      };

      const subscription: WorkspaceShapeSubscription = Object.freeze({
        close: () => {
          if (sub.closed) return;
          sub.closed = true;
          sub.status = 'closed';
          shapeSubs.delete(id);
          const { deltaRemoved, notifyHandles, removed } =
            clearShapeCoverage(sub);

          if (transportConn) {
            sendWire({ subscriptionId: id, type: 'shape-unsubscribe' });
          }
          const waiters = sub.liveWaiters.splice(0);

          for (const waiter of waiters) {
            waiter.reject(
              new WorkspaceError('destroyed', 'Shape subscription closed.')
            );
          }
          const prepared =
            removed.length > 0 ? commitWorkspaceState({ removed }) : null;
          const preparedDelta = prepareWorkspaceDelta(
            deltaRemoved.map((docId) =>
              Object.freeze({
                docId,
                kind: 'remove' as const,
                reason: 'uncovered' as const,
              })
            )
          );

          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(notifyHandles);
          dispatchWorkspaceCommit(prepared);
          notifyShapeSub(sub);
        },
        cursor: () => sub.cursor,
        docs: () => sub.snapshot.docs,
        id,
        refetch: () => {
          if (sub.closed) return;
          if (!transportConn) {
            sub.matchedSummaries.clear();
            for (const summary of graph.listSummaries()) {
              if (!spec.where || evaluateShapeFilter(summary, spec.where)) {
                sub.matchedSummaries.set(summary.id, summary);
              }
            }
            sub.status = 'live';
            notifyShapeSub(sub);

            return;
          }
          const { deltaRemoved, notifyHandles, removed } =
            clearShapeCoverage(sub);

          sub.cursor = null;
          sub.status = 'refetching';
          const prepared =
            removed.length > 0 ? commitWorkspaceState({ removed }) : null;
          const preparedDelta = prepareWorkspaceDelta(
            deltaRemoved.map((docId) =>
              Object.freeze({
                docId,
                kind: 'remove' as const,
                reason: 'uncovered' as const,
              })
            )
          );

          dispatchWorkspaceDelta(preparedDelta);
          flushHandleNotifications(notifyHandles);
          dispatchWorkspaceCommit(prepared);
          notifyShapeSub(sub);
          sendWire({
            spec: sub.spec,
            subscriptionId: id,
            type: 'shape-subscribe',
          });
        },
        snapshot: () => sub.snapshot,
        spec: sub.spec,
        status: () => sub.status,
        subscribe: (listener) => {
          sub.listeners.add(listener);

          return () => {
            sub.listeners.delete(listener);
          };
        },
        whenLive: (waitOptions) => {
          if (sub.closed) {
            return Promise.reject(
              new WorkspaceError('destroyed', 'Shape subscription closed.')
            );
          }
          if (sub.status === 'live') return Promise.resolve();
          const signal = waitOptions?.signal;

          if (signal?.aborted) {
            return Promise.reject(
              toAbortError(signal, 'Shape whenLive aborted.')
            );
          }

          return new Promise<void>((resolve, reject) => {
            const waiter = { reject, resolve };

            sub.liveWaiters.push(waiter);
            if (signal) {
              signal.addEventListener(
                'abort',
                () => {
                  const idx = sub.liveWaiters.indexOf(waiter);

                  if (idx !== -1) sub.liveWaiters.splice(idx, 1);
                  reject(toAbortError(signal, 'Shape whenLive aborted.'));
                },
                { once: true }
              );
            }
          });
        },
      });

      sub.subscription = subscription;
      shapeSubs.set(id, sub);

      if (transportConn) {
        sub.status = 'catching-up';
        notifyShapeSub(sub);
        sendWire({
          spec: sub.spec,
          subscriptionId: id,
          type: 'shape-subscribe',
        });
      }

      return subscription;
    },
    transaction: (fn, mergeOpts) => {
      assertAlive();
      const wb = createWorkspaceBranch();

      try {
        const result = fn(wb);
        const merged = wb.merge(mergeOpts);

        if (merged.status === 'conflict') {
          throw new WorkspaceError(
            'transaction-aborted',
            `Workspace transaction aborted with ${merged.conflicts.length} conflict(s).`,
            { docId: merged.conflicts[0].docId }
          );
        }
        if (merged.status === 'blocked') {
          throw new WorkspaceError(
            'transaction-aborted',
            `Workspace transaction blocked (${merged.reason}): ${merged.message}`,
            merged.docId !== undefined ? { docId: merged.docId } : undefined
          );
        }

        return result;
      } finally {
        wb.destroy();
      }
    },
  };

  if (durable && durable.loadedCohort.nextIdSeq > idSeq) {
    idSeq = durable.loadedCohort.nextIdSeq;
  }

  if (durable && durable.loadedCohort.docs.size > 0) {
    const initialSummaries: DocSummary[] = [];

    for (const [docId, ref] of durable.loadedCohort.docs) {
      const match = /^doc-([1-9][0-9]*)$/.exec(docId);

      if (match) {
        const parsedSeq = Number.parseInt(match[1], 10);

        if (parsedSeq > idSeq) idSeq = parsedSeq;
      }

      const entry = ensureHandleEntry(docId);

      entry.summary = cloneJson(ref.summary);
      if (ref.baseSummaryMeta !== undefined) {
        entry.baseSummaryMeta = cloneJson(ref.baseSummaryMeta);
      }
      entry.status = 'idle';
      updateHandleSnapshotOnly(entry);
      initialSummaries.push(entry.summary);
    }

    const delta = graph.applyBatch(initialSummaries, []);

    indexRuntime.applyGraphDelta(delta);
  }

  Object.defineProperty(workspaceObj, '__workStats', {
    enumerable: false,
    value: () =>
      Object.freeze({
        graphRecomputes: graph.recomputeCount,
        indexComputes: indexRuntime.computeCount,
      }),
  });

  let cachedSchemaContext: ReturnType<
    WorkspaceInternalBridgePort['getSchemaContext']
  > | null = null;

  const frozenWorkspace = Object.freeze(workspaceObj);

  workspaceBridgePortRegistry.set(frozenWorkspace, {
    deleteDocument: (id, syncTransport) => {
      if (syncTransport) {
        return workspaceObj.delete(id);
      }
      assertAlive();
      const entry = handles.get(id);

      if (!entry || (!graph.hasSummary(id) && entry.status !== 'ready')) {
        return false;
      }
      if (entry.editor !== null) {
        evictHandleInternal(entry, true);
      }
      entry.evictedDocument = undefined;
      entry.baseSummaryMeta = undefined;
      entry.lens = undefined;
      entry.confirmedDoc = undefined;
      entry.dirty = false;
      entry.summary = null;
      entry.status = 'unavailable';
      coveringShapes.delete(id);
      schemaContextByDoc.delete(id);
      revokeSkeletonViewsForDoc(id);
      emitWorkspaceDelta([
        Object.freeze({
          docId: id,
          kind: 'remove' as const,
          reason: 'deleted' as const,
        }),
      ]);
      notifyHandle(entry);
      emitWorkspaceCommit({ removed: [id] });

      return true;
    },
    getSchemaContext: (docId) => {
      if (docId) {
        const cached = schemaContextByDoc.get(docId);

        if (cached) return cached;
        const target = handles.get(docId);

        if (target?.editor !== null && target?.editor !== undefined) {
          const ctx = extractSchemaContextFromEditor(target.editor);

          schemaContextByDoc.set(docId, ctx);

          return ctx;
        }
      }
      if (!docId && cachedSchemaContext) return cachedSchemaContext;
      if (!docId) {
        for (const entry of handles.values()) {
          if (entry.editor !== null) {
            cachedSchemaContext = extractSchemaContextFromEditor(entry.editor);

            return cachedSchemaContext;
          }
        }
      }
      const probeId = docId ?? (parseDocId('schema-probe') as DocId);
      const probeEntry = docId ? handles.get(docId) : undefined;
      const probe = options.createEditor({
        docId: probeId,
        ...(probeEntry?.summary ? { summary: probeEntry.summary } : {}),
      });

      try {
        const ctx = extractSchemaContextFromEditor(probe);

        if (docId) {
          schemaContextByDoc.set(docId, ctx);
        } else {
          cachedSchemaContext = ctx;
        }

        return ctx;
      } finally {
        try {
          (probe as unknown as Editor).destroy();
        } catch {
          // Ignore teardown errors on disposable probe editor.
        }
      }
    },
    hasTransport: () => transportConn !== null,
    isTransportBlocked: (id) => isDocBlockedFromTransport(id),
    setCloudSafePolicy: (policy) => {
      activeCloudSafePolicy = policy;
    },
    setTransportBlocked: (id, blocked) => {
      const entry = ensureHandleEntry(id);

      entry.transportBlocked = blocked;
    },
  });

  registerWorkspaceUndoHost(frozenWorkspace, {
    createDetachedEditor: (docId, initialValue) =>
      options.createEditor({
        docId,
        initialValue,
        summary: handles.get(docId)?.summary ?? undefined,
      }),
    getGrantGeneration: () => latestGrantGeneration,
    getHandleLens: (docId) => handles.get(docId)?.lens,
    getIncarnation: (docId) => handles.get(docId)?.incarnation ?? 0,
    hasDoc: (docId) => {
      const entry = handles.get(docId);

      return Boolean(
        entry && (graph.hasSummary(docId) || entry.status === 'ready')
      );
    },
    isAlive: () => !destroyed,
    mergeWithInternalOptions: (branch, mergeOptions, internalOptions) => {
      const prev = activeInternalMerge;

      activeInternalMerge = internalOptions;
      try {
        return branch.merge(mergeOptions);
      } finally {
        activeInternalMerge = prev;
      }
    },
    registerTracker: (predicate) => {
      undoTrackers.add(predicate);

      return () => {
        undoTrackers.delete(predicate);
      };
    },
    subscribeCohorts: (listener) => {
      cohortListeners.add(listener);

      return () => {
        cohortListeners.delete(listener);
      };
    },
    subscribeDestroy: (listener) => {
      destroyListeners.add(listener);

      return () => {
        destroyListeners.delete(listener);
      };
    },
  });

  registerWorkspaceDiagnosticsHost(frozenWorkspace, {
    grantGeneration: () => latestGrantGeneration,
    listHydrated: () => {
      const hydrated: Array<Readonly<{ docId: DocId; editor: Editor }>> = [];

      for (const entry of handles.values()) {
        if (entry.status === 'ready' && entry.editor !== null) {
          hydrated.push({
            docId: entry.id,
            editor: entry.editor as unknown as Editor,
          });
        }
      }

      return hydrated;
    },
    subscribeDestroy: (listener) => {
      destroyListeners.add(listener);

      return () => {
        destroyListeners.delete(listener);
      };
    },
    subscribeHandleLifecycle: (listener) => {
      handleLifecycleListeners.add(listener);

      return () => {
        handleLifecycleListeners.delete(listener);
      };
    },
  });

  const estimateDocJsonBytes = (value: unknown): number => {
    try {
      return Math.max(256, JSON.stringify(value).length * 2);
    } catch {
      return 1024;
    }
  };

  const EDITOR_RUNTIME_OVERHEAD_BYTES = 16_384;
  const childTelemetryDisposers = new WeakMap<object, () => void>();
  const childGovernorDisposers = new WeakMap<object, () => void>();

  const syncChildAttachmentsForEditor = (
    editorObj: Editor,
    sink: InternalTelemetrySink | null,
    governor: MemoryPressureGovernor | null
  ): void => {
    childTelemetryDisposers.get(editorObj)?.();
    childTelemetryDisposers.delete(editorObj);
    if (sink) {
      childTelemetryDisposers.set(editorObj, attachTelemetry(editorObj, sink));
    }

    childGovernorDisposers.get(editorObj)?.();
    childGovernorDisposers.delete(editorObj);
    if (governor) {
      childGovernorDisposers.set(
        editorObj,
        attachMemoryGovernor(editorObj, governor)
      );
    }
  };

  handleLifecycleListeners.add((event) => {
    const editorObj = event.editor;

    if (event.kind === 'hydrated') {
      const wsGovernor = getAttachedMemoryGovernor(frozenWorkspace);

      syncChildAttachmentsForEditor(
        editorObj,
        getAttachedTelemetrySink(frozenWorkspace),
        wsGovernor
      );
      wsGovernor?.markDirty();
    } else if (event.kind === 'beforeEvict') {
      clearEditorByteTracking(editorObj);
      childTelemetryDisposers.get(editorObj)?.();
      childTelemetryDisposers.delete(editorObj);
      childGovernorDisposers.get(editorObj)?.();
      childGovernorDisposers.delete(editorObj);
    }
  });

  registerTelemetryHost(frozenWorkspace, {
    onSinkChange: (sink) => {
      for (const entry of handles.values()) {
        if (entry.status === 'ready' && entry.editor !== null) {
          const editorObj = entry.editor as unknown as Editor;

          childTelemetryDisposers.get(editorObj)?.();
          childTelemetryDisposers.delete(editorObj);
          if (sink) {
            childTelemetryDisposers.set(
              editorObj,
              attachTelemetry(editorObj, sink)
            );
          }
        }
      }
    },
  });

  let workspacePoolSeq = 0;

  const getEditorJsonBytes = (editorObj: Editor): number => {
    const cached = cachedEditorJsonBytes.get(editorObj);

    if (cached !== undefined) return cached;
    const bytes = estimateDocJsonBytes(editorObj.read.persisted());

    cachedEditorJsonBytes.set(editorObj, bytes);
    if (!editorByteCommitUnsubs.has(editorObj)) {
      editorByteCommitUnsubs.set(
        editorObj,
        editorObj.subscribeCommit(() => {
          cachedEditorJsonBytes.delete(editorObj);
          getAttachedMemoryGovernor(frozenWorkspace)?.markDirty();
        })
      );
    }

    return bytes;
  };

  const getEvictedDocBytes = (evictedDoc: object): number => {
    const cached = cachedEvictedDocBytes.get(evictedDoc);

    if (cached !== undefined) return cached;
    const bytes = estimateDocJsonBytes(evictedDoc);

    cachedEvictedDocBytes.set(evictedDoc, bytes);

    return bytes;
  };

  registerMemoryGovernorHost(frozenWorkspace, {
    attach: (governor) => {
      workspacePoolSeq += 1;
      const poolId = `workspace:${workspacePoolSeq}`;

      for (const entry of handles.values()) {
        if (entry.status === 'ready' && entry.editor !== null) {
          const editorObj = entry.editor as unknown as Editor;

          childGovernorDisposers.get(editorObj)?.();
          childGovernorDisposers.set(
            editorObj,
            attachMemoryGovernor(editorObj, governor)
          );
        }
      }
      for (const set of activeSkeletonViews.values()) {
        for (const view of set) {
          attachSkeletonGovernor(view, governor);
        }
      }

      const measureWorkspaceBytes = (): Readonly<{
        pinned: number;
        used: number;
      }> => {
        let used = 0;
        let pinned = 0;

        for (const entry of handles.values()) {
          if (entry.status === 'ready' && entry.editor !== null) {
            const docJsonBytes = getEditorJsonBytes(
              entry.editor as unknown as Editor
            );
            const totalDocBytes = EDITOR_RUNTIME_OVERHEAD_BYTES + docJsonBytes;
            const evictable =
              entry.retainCount === 0 &&
              !entry.dirty &&
              !committing &&
              !hasPendingSubmitFor(entry.id);
            const retainsJsonOnEvict =
              !transportConn &&
              (!persistence || entry.dirty || cohortListeners.size > 0);

            used += totalDocBytes;
            if (!evictable) {
              pinned += totalDocBytes;
            } else if (retainsJsonOnEvict) {
              pinned += docJsonBytes;
            }
          } else if (entry.evictedDocument) {
            const retainedBytes = getEvictedDocBytes(entry.evictedDocument);

            used += retainedBytes;
            pinned += retainedBytes;
          }
        }

        return { pinned, used };
      };

      const unregisterPool = governor.registerPool({
        evictBytes: (targetBytes) => {
          if (targetBytes <= 0 || committing || destroyed) return 0;
          let freed = 0;

          for (const candidateId of [...lruOrder]) {
            if (freed >= targetBytes) break;
            const candidate = handles.get(candidateId);

            if (
              !candidate ||
              candidate.status !== 'ready' ||
              !candidate.editor
            ) {
              continue;
            }
            if (
              candidate.retainCount > 0 ||
              candidate.dirty ||
              hasPendingSubmitFor(candidate.id)
            ) {
              continue;
            }
            const docJsonBytes = getEditorJsonBytes(
              candidate.editor as unknown as Editor
            );
            const retainsJsonOnEvict =
              !transportConn &&
              (!persistence || candidate.dirty || cohortListeners.size > 0);

            if (evictHandleInternal(candidate, false)) {
              freed += retainsJsonOnEvict
                ? EDITOR_RUNTIME_OVERHEAD_BYTES
                : EDITOR_RUNTIME_OVERHEAD_BYTES + docJsonBytes;
            }
          }

          return freed;
        },
        id: poolId,
        pinnedBytes: () => measureWorkspaceBytes().pinned,
        tier: 2,
        usedBytes: () => measureWorkspaceBytes().used,
      });

      const detachAll = () => {
        unregisterPool();
        for (const entry of handles.values()) {
          if (entry.editor !== null) {
            const editorObj = entry.editor as unknown as Editor;

            clearEditorByteTracking(editorObj);
            childGovernorDisposers.get(editorObj)?.();
            childGovernorDisposers.delete(editorObj);
          }
        }
        for (const set of activeSkeletonViews.values()) {
          for (const view of set) {
            detachSkeletonGovernor(view);
          }
        }
      };

      destroyListeners.add(detachAll);

      return () => {
        destroyListeners.delete(detachAll);
        detachAll();
      };
    },
  });

  return frozenWorkspace;
};
