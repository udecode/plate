import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitHandler,
  EditorCommitListener,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorEffect,
  EditorEffectType,
  EditorMarks,
  EditorSnapshot,
  EditorStateField,
  EditorTransaction,
  EditorTransactionChangeHandler,
  EditorUpdateAnnotation,
  EditorUpdateTag,
  EditorUpdateTransaction,
  HistoryMissingParentPolicy,
  HistoryResult,
  HistoryRevertTarget,
  HistoryScopeFilter,
  NodeKey,
  NodeTarget,
  PluginInput,
  PluginReconfigureOptions,
  RootKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { type Location, LocationApi } from '../interfaces/location';
import type {
  Descendant,
  NodeMatch,
  NodeMatchPredicate,
  NodeTypeSelector,
  Node as PliteNode,
} from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import type { NodeSelection } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import {
  readNamedRootChildren,
  stripLocationRoots,
} from '../internal/root-location';
import {
  createSpecNodeKeyOverlay,
  type ProjectionLane,
  setActiveSpecNodeKeyOverlay,
  type SpecNodeKeyOverlay,
} from '../utils/node-keys';
import { getActiveScopeFrame, withActiveScopeField } from './active-scope';
import type { AnchorScopeExit } from './anchor-state';
import type { ChangeDraft, DraftCheckpoint } from './change/builder';
import type { DocumentChange } from './change/document-change';
import { DocumentIndex, type NodeList } from './change/document-index';
import {
  copyRoot,
  copyRoots,
  hasRootNames,
  isFrozenWithRoots,
  lazyRootOf,
  setLazyRoot,
  visitRootNames,
} from './change/lazy-root';
import type { JsonEditorValue } from './change/tokens';
import { applyV4RecordSteps } from './change/v4/apply';
import { V4_REGISTER_SET, type V4RecordStep } from './change/v4/types';
import { areLiveValuesEqual } from './clone';
import type { EditorCommitSettlement } from './commit';
import type { DraftTrack } from './draft-track';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorRuntimeSlot,
  getEditorRuntimeViewScope,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import {
  combineHistoryGroupingIntent,
  type HistoryGroupingIntent,
} from './native-grouping-input';
import type { PluginCompartment } from './plugin-compartment';
import { MAIN_ROOT_KEY } from './public-root';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  type RecordStore,
  recordStoreToJson,
} from './record-store';
import type { SlotForkRecord } from './root-target';
import type { RootDirectory } from './snapshot-index';
import { getStateFieldRuntime } from './state-handles';
import { defineUpdateAnnotation } from './transaction-values';
import {
  getCurrentUpdateTags,
  withoutUpdateTagContext,
} from './update-context';
import { reduceEditorUpdateTags } from './update-policy';
import { areEditorJsonValuesEqual } from './value-codec';
import type {
  CaretPair,
  CaretState,
  CarriedCarets,
  Placement,
} from './view-carets';
import type { ViewPresentation } from './view-presentation';

export type ChildrenSource = DocumentIndex | readonly Descendant[];

type FrameIndexEntry = Readonly<{
  index: SnapshotIndex;
  root: DocumentIndex;
}>;

export type TypedMarks = Readonly<{
  marks: EditorMarks;
  offset: number;
  path: Path;
  root: string;
  text: PliteNode | null;
}>;

type ActiveCaretRootWatch = {
  readonly listeners: Set<() => void>;
  root: string | null;
  readonly stopOwner: () => void;
};

export type CaretTarget = Readonly<{ root: string; view: CaretPair | null }>;

type CaretTargetWatch = {
  readonly listeners: Set<() => void>;
  readonly stopOwner: () => void;
  target: CaretTarget;
};

export type EditorAdmissionCheck = (context: {
  readonly after: EditorDocumentValue;
  readonly before: EditorDocumentValue;
  readonly change: DocumentChange;
  readonly commit: EditorCommit;
  readonly effects: readonly EditorEffect[];
  readonly replace: boolean;
  readonly schema: EditorSchemaIdentity;
}) => void;

export type EditorTransactionGuard = (context: {
  readonly after: EditorDocumentValue;
  readonly before: EditorDocumentValue;
  readonly change: DocumentChange;
  readonly commit: EditorCommit;
  readonly effects: readonly EditorEffect[];
  readonly replace: boolean;
  readonly schema: EditorSchemaIdentity;
}) => void | (() => void);

/**
 * Internal pre-commit record-lifecycle hook invoked once per local transaction
 * (including `editor.can` dry runs) after all user writes complete, with the
 * pre-transaction and post-draft `RecordStore` snapshots and active `tx`.
 *
 * @internal
 */
export type EditorRecordCommitHook = (context: {
  readonly beforeRecords: RecordStore;
  readonly committedRecords: RecordStore;
  readonly draftRecords: RecordStore;
  readonly editor: Editor;
  readonly round: number;
  readonly tx: EditorUpdateTransaction;
}) => void;

export type EditorHistoryReplayReceipt =
  | Readonly<{
      group: object;
      kind: 'document';
      selection: Readonly<{ root: string; selection: Selection }> | null;
      version: number;
    }>
  | Readonly<{
      /** Version of the claim commit when the replay waited on an effect owner. */
      claimVersion: number;
      group: object;
      kind: 'session';
      selection: null;
      version: number;
    }>;

export type EditorHistoryStep = Readonly<{
  how: 'merge' | 'push' | 'redo' | 'undo';
  id: string;
}>;

export type EditorHistoryEdge = Readonly<{
  root: string | undefined;
  selection: Selection;
}>;

export type EditorHistoryEntry = Readonly<{
  after: EditorHistoryEdge;
  before: EditorHistoryEdge;
  entry: object;
  how: 'merge' | 'push';
  made: Editor;
}>;

/**
 * The roots the next undo or redo writes or deletes, without the roots it
 * creates: `null` with nothing to replay, and `'broken'` when the head's
 * entry cannot be read, so its replay fails and drops it. The same batch
 * answers the same array.
 */
export type EditorHistoryHeadRoots =
  | readonly RootKey[]
  | 'blocked'
  | 'broken'
  | null;

export type EditorHistoryUndoStepSummary = Readonly<{
  author?: string;
  change: DocumentChange;
  id: string;
  origin?: string;
}>;

export type EditorHistorySnapshot = Readonly<{
  undoCount: number;
  value: unknown;
}>;

export type EditorHistoryRuntime = Readonly<{
  admittedSessionEffect: (key: string) => EditorEffectType | undefined;
  captureSnapshot: () => EditorHistorySnapshot;
  changesTopStep: (
    before: EditorDocumentValue,
    commit: EditorCommit,
    effects: readonly EditorEffect[]
  ) => boolean;
  entryOf: (commit: EditorCommit) => EditorHistoryEntry | null;
  findUndoStepIds: (
    predicate: (entry: EditorHistoryUndoStepSummary) => boolean
  ) => readonly string[];
  forgetStep: (step: string) => boolean;
  hasPendingReplay: () => boolean;
  hasSessionFlushOwners: (editor: Editor) => boolean;
  withPreFlushedSession: <T>(
    editor: Editor,
    direction: 'redo' | 'undo',
    fn: () => T
  ) => T;
  headRoots: (
    direction: 'redo' | 'undo',
    filter?: HistoryScopeFilter,
    onMissingParent?: HistoryMissingParentPolicy
  ) => EditorHistoryHeadRoots;
  revertRoots: (
    target: HistoryRevertTarget,
    onMissingParent?: HistoryMissingParentPolicy
  ) => EditorHistoryHeadRoots;
  mintStepOf: (commit: EditorCommit) => EditorHistoryStep | null;
  referencesNamedRecord?: (
    namingSet: string,
    names: (
      record: Readonly<Record<string, unknown>>
    ) => readonly string[] | null,
    targetId: string
  ) => boolean;
  replaceUndoStep: (
    step: string,
    change: DocumentChange,
    matches: (base: EditorDocumentValue) => boolean
  ) => boolean;
  restores: (commit: EditorCommit) => boolean;
  restoreSnapshot: (editor: Editor, snapshot: EditorHistorySnapshot) => void;
  stepOf: (commit: EditorCommit) => EditorHistoryStep | null;
  undo: (editor: Editor) => HistoryResult;
  undoStepById: (
    editor: Editor,
    stepId: string,
    onMissingParent?: HistoryMissingParentPolicy
  ) => HistoryResult;
}>;

/**
 * What an update settled kept apart from everything else it did, once a step
 * settles: so its undo takes back the settlement first, and its redo replays
 * only the rest and leaves the settling to admission. A draft step that skips
 * the split's bookkeeping drops it, and the update undoes as one change.
 */
export type SettlementSplit =
  | Readonly<{
      /** The draft's change after the last step the split saw. */
      at: DocumentChange;
      kind: 'carried';
      /** From `unsettled` to the transaction's base. */
      rest: DocumentChange;
      /** From the draft to `unsettled`. */
      takeBack: DocumentChange;
      /** The draft without what the update settled. */
      unsettled: JsonEditorValue;
    }>
  | Readonly<{ kind: 'dropped' }>;

export type StateRootDirectory = {
  advanced?: Readonly<{ change: DocumentChange; directory: RootDirectory }>;
  initial: () => RootDirectory | undefined;
};

export type StagedSharedField = Readonly<{
  baselineValue: unknown;
  clearRegister?: boolean;
  compare: (left: unknown, right: unknown) => boolean;
  hasRawValue?: boolean;
  key: string;
  rawValue?: EditorJsonValue;
  replaceFromAbsent?: boolean;
  serialize?: (value: unknown) => Readonly<{ value: unknown; version: number }>;
  sourceWriteId?: string;
  value: unknown;
}>;

export type TransactionToken = {
  active: boolean;
};

export type TransactionAfterCommitHandler =
  | Readonly<{
      handler: EditorCommitHandler<Editor>;
      kind: 'commit';
      root: string;
    }>
  | Readonly<{ beforeListeners: boolean; ended: () => void; kind: 'ended' }>;

export type StagedPluginReconfiguration = Readonly<{
  compartment?: PluginCompartment;
  editor?: Editor;
  input: PluginInput;
  migrate?: PluginReconfigureOptions['migrate'];
  onPublished?: (uninstall: ReturnType<Editor['install']>) => void;
}>;

export const assertStagedPluginReconfigurationCompatible = (
  target: ReadonlyMap<string, StagedPluginReconfiguration>,
  key: string,
  candidate: StagedPluginReconfiguration
) => {
  const existing = target.get(key);

  if (
    existing &&
    (existing.compartment !== undefined ||
      candidate.compartment !== undefined) &&
    existing.compartment !== candidate.compartment
  ) {
    throw new Error(
      `Editor plugin compartment "${key}" conflicts with another compartment identity.`
    );
  }
  if (existing?.migrate && candidate.migrate) {
    throw new Error(
      'One editor update cannot stage multiple schema migration callbacks.'
    );
  }
};

export const mergeStagedPluginReconfiguration = (
  target: Map<string, StagedPluginReconfiguration>,
  key: string,
  candidate: StagedPluginReconfiguration
) => {
  assertStagedPluginReconfigurationCompatible(target, key, candidate);
  target.set(key, candidate);
};

export type RecordingFrontier = Readonly<{
  checkpoint: DraftCheckpoint;
  selection: Selection;
  selectionRoot: string;
  value: EditorDocumentValue;
}>;

export type TransactionChangeBatch = {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  keys: Map<string, Readonly<{ after: SnapshotIndex; before: SnapshotIndex }>>;
  selectionBefore: Selection;
  selectionRoot: string;
};

export type MutableTransactionChangeBatch = Omit<
  TransactionChangeBatch,
  'indexedAfter' | 'indexedBefore'
> & {
  indexedAfter: Map<string, DocumentIndex>;
  indexedBefore: Map<string, DocumentIndex>;
};

export type CoalescedChangeFrame = {
  batch: MutableTransactionChangeBatch | null;
  deferredObservers: ReadonlySet<EditorTransactionChangeHandler<Editor>> | null;
};

export type TransactionSnapshot = {
  activeChange: Readonly<{
    change: DocumentChange;
  }>;
  admissionBase?: EditorDocumentValue;
  admissionRepair?: DocumentChange;
  afterCommitHandlers: TransactionAfterCommitHandler[];
  annotations: Map<string, { type: EditorUpdateAnnotation; value: unknown }>;
  appliedUpdateIds?: Set<object>;
  baseRuntimeIndexes: Map<string, () => SnapshotIndex>;
  baseSnapshots: ReadonlyMap<string, EditorSnapshot>;
  builder: ChangeDraft;
  builderValidation?: 'configuration-publication';
  childrenRoot: string;
  coalescedChange?: CoalescedChangeFrame | null;
  contentSliceRoots: Set<string>;
  deletedRoots: Set<string>;
  dirtyStateKeys: Set<string>;
  discardedNodeKeys: Set<NodeKey>;
  documentState: Record<string, unknown> | undefined;
  effects: EditorEffect[];
  frameSelection: ((selection: Selection) => Selection) | null;
  groupingIntent?: HistoryGroupingIntent | null;
  keysRead?: Set<NodeKey>;
  reboundNodeKeys?: Set<NodeKey> | 'all';
  recordingFrontier?: RecordingFrontier;
  implicitTarget: Selection;
  implicitTargetFrame: Readonly<{
    context: TransactionDraft;
    storedSelection: Selection;
    toFrame: (selection: Selection) => Selection;
  }> | null;
  implicitTargetResolved: boolean;
  pluginReconfigurations: Map<string, StagedPluginReconfiguration>;
  previousSnapshot: EditorSnapshot | null;
  previousVersion: number;
  protectedInlineSpacerPaths: Map<string, Path[]>;
  splitRightBiasAt?: ReadonlyMap<string, ReadonlySet<number>>;
  reason: 'replace' | null;
  /** The records the transaction started from. */
  records: RecordStore;
  /** The session records staged in this transaction (rolled back on refusal/throw). */
  sessionRecords: RecordStore;
  /** The session records the transaction started from. */
  sessionRecordsBefore: RecordStore;
  /** True when a session record write mutated sessionRecords in this transaction. */
  sessionRecordsChanged: boolean;
  reservedRoots: ReadonlySet<string>;
  rootDirectory: StateRootDirectory;
  rootIndexes: Map<string, SnapshotIndex>;
  specRootIndexBases?: Map<string, SnapshotIndex>;
  roots: Record<string, readonly Descendant[]>;
  /** By what it moved, what puts each index or record back when the transaction fails. */
  runtimeIndexRollbacks: Map<object, () => void>;
  scopedAnchors: Set<{ release: () => unknown }>;
  selection: Selection;
  selectionInDroppedRoot: boolean;
  selectionRoot: string;
  settlement?: EditorCommitSettlement;
  settlementSplit?: SettlementSplit;
  author?: string;
  origin?: string;
  skipCorrections: boolean;
  stagedSharedFields: Map<string, StagedSharedField>;
  stagedSpeculativeActions?: unknown[];
  slotForks: SlotForkRecord[];
  tags: Set<EditorUpdateTag>;
  textInsertIntentDepth?: number;
  token: TransactionToken;
  transactionChangeObservers: Set<EditorTransactionChangeHandler<Editor>>;
};

export type TransactionDraft = {
  activeChildrenRoot?: string;
  activeUpdateRoot?: string;
  baseCaret: CaretState;
  baseDraftEpoch: number;
  baseRevision: number;
  baseViewDocument?: EditorDocumentValue;
  baseViewProjectionLane?: ProjectionLane;
  caret: CaretState;
  changed: boolean;
  currentChildrenRoot: string;
  deferredSpecAssociation?: ApplyDocumentChangeOptions['selectionAssociation'];
  deferredSpecBookmarks?: () => void;
  deferValidation: boolean;
  depth: number;
  documentState: Record<string, unknown> | undefined;
  draftEpoch: number;
  exitAnchorScope: AnchorScopeExit;
  id: object;
  allowTxOnly?: boolean;
  isCommandFrame?: boolean;
  kind: 'spec' | 'update';
  lastSpecLanding?: DraftTrack;
  mutationVersion: number;
  parentId?: object;
  /** Who a selection write in this draft credits, unless a scope says. */
  placement: Placement | null;
  placing?: boolean;
  pluginRoot?: string;
  pluginRootTransactions?: Map<
    ViewPresentation | undefined,
    Map<string, EditorUpdateTransaction>
  >;
  selectionWritten: boolean;
  snapshot: TransactionSnapshot;
  specKeyOverlay?: SpecNodeKeyOverlay;
  speculativeCaret?: Readonly<{
    baseMutationVersion: number;
    caret: CaretState;
    changed: boolean;
    hadTypedRecord: boolean;
    mintedGeneration: number | undefined;
    requiresDocumentChange?: boolean;
    typedRecord: TypedMarks | null;
    writtenCaret: CaretState;
  }>;
  strandedCaret?: Readonly<{
    key: NodeKey;
    root: string;
    selection: CaretState['selection'];
  }>;
  transactionView?: EditorTransaction;
  typedMarks?: TypedMarks | null;
  updateView?: { token: TransactionToken; view: object };
  viewUpdateViews?: WeakMap<object, { token: TransactionToken; view: object }>;
};

interface ActiveTransactionDraft {
  activeLensDraft: unknown;
  depth: number;
  inCommandFrame: boolean;
  inDocumentReplacement: boolean;
  movingSelection: boolean;
  placements: number | undefined;
  preparingCommit: boolean;
  specContexts: TransactionDraft[];
  specDraftReadDepth: number;
}

interface PendingCommitObserver {
  cancelled: boolean;
  ready: boolean;
  run: (() => void) | null;
  version: number;
}

interface CommitCoordinator {
  afterOpenDrafts: Array<() => void>;
  commitNotificationDepth: number;
  deferredDrains: number;
  drainingFailedPublish: number;
  drainingObservers: boolean;
  lastCommitListenersStarted: EditorCommit | null;
  lastDeliveredVersion: number;
  observerQueue: PendingCommitObserver[];
  postCommitNotificationQueue: Array<() => void>;
  publishingCommits: number;
}

export type EditorIndexRuntimeHooks = {
  destroy: () => void;
  onCommit: (commit: EditorCommit) => void;
};

type EditorSpeculativeRuntimeHooks = {
  destroy: () => void;
  onCommit: (
    commit: EditorCommit,
    snapshot: TransactionSnapshot,
    beforeValue: EditorDocumentValue,
    afterValue: EditorDocumentValue
  ) => (() => void) | undefined;
  onUnchanged: (snapshot: TransactionSnapshot) => void;
};

/** Singly-linked causal commit node for active child document branches (no back-pointer so GC collects dead prefixes). */
export type BranchCommitNode = {
  readonly change: DocumentChange;
  next: BranchCommitNode | null;
  readonly replaced: boolean;
  readonly schemaChanged: boolean;
  readonly version: number;
};

export type BranchPublishCapture = Readonly<{
  commit: EditorCommit;
  commitNode: BranchCommitNode | undefined;
  document: EditorDocumentValue;
}>;

export interface EditorOwnerStore {
  activeCaretRootWatch: ActiveCaretRootWatch | undefined;
  admissionChecks: Set<EditorAdmissionCheck> | undefined;
  admissionRevision: number;
  baseComposing: boolean;
  baseFocused: boolean;
  branchPluginInputs: PluginInput[] | undefined;
  branchPublishCapture: ((capture: BranchPublishCapture) => void) | undefined;
  branchRefs: Set<WeakRef<object>> | undefined;
  branchTail: BranchCommitNode | undefined;
  cachedTransactionView: EditorTransaction | undefined;
  caretTargetWatch: CaretTargetWatch | undefined;
  children: ChildrenSource | undefined;
  commitListeners: Set<EditorCommitListener> | undefined;
  readonly commits: CommitCoordinator;
  currentCaret: unknown;
  currentChildrenRoot: string;
  documentState: Record<string, unknown> | undefined;
  readonly draft: ActiveTransactionDraft;
  dryRunDepth: number;
  editedVersion: number;
  elementTypeLowerer: ((type: unknown) => unknown) | undefined;
  fenceListeners: Set<EditorCommitListener> | undefined;
  guards: Set<EditorTransactionGuard> | undefined;
  recordCommitHooks: Set<EditorRecordCommitHook> | undefined;
  hasUnloadedRecords: boolean;
  historyRuntime: EditorHistoryRuntime | undefined;
  hydratedStateFields: Set<string>;
  indexRuntime: EditorIndexRuntimeHooks | undefined;
  lastCommit: EditorCommit | null;
  lastFrameIndexes: Map<string, FrameIndexEntry> | undefined;
  lastTargetRoot: string | undefined;
  maxLength: number | undefined;
  mergeBoundaryGuard: ((prevPath: Path, nextPath: Path) => void) | undefined;
  modelReadOnly: boolean;
  mutationVersion: number;
  omittedRequiredRecordFields?: (setName: string, fieldKey: string) => boolean;
  readonly owner: Editor;
  previewListsToCarry:
    | Map<ProjectionLane, WeakSet<NodeList<unknown>>>
    | undefined;
  projectedRootDirectories:
    | WeakMap<EditorDocumentValue, RootDirectory>
    | undefined;
  projectionSnapshots:
    | WeakMap<EditorDocumentValue, Map<string, EditorSnapshot>>
    | undefined;
  readDepth: number;
  records: RecordStore;
  sessionRecords: RecordStore;
  recordsJson:
    | Readonly<{ json: EditorDocumentRecords; store: RecordStore }>
    | undefined;
  rootDirectory: RootDirectory | undefined;
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
  runtimeListeners: Set<EditorCommitListener> | undefined;
  snapshotCache: Map<string, EditorSnapshot>;
  snapshotVersion: number;
  speculativeRuntime: EditorSpeculativeRuntimeHooks | undefined;
  stateViewTransformGeneration: number;
  timelineCleanups: Set<() => void> | undefined;
  txInterestMask: number;
  typedMarks: TypedMarks | undefined;
  unloadedRecords: unknown;
  unloadedRecordStore: RecordStore | undefined;
}

const OWNER_STORES = new WeakMap<Editor, EditorOwnerStore>();

const createOwnerStore = (owner: Editor): EditorOwnerStore => ({
  activeCaretRootWatch: undefined,
  admissionChecks: undefined,
  admissionRevision: 0,
  baseComposing: false,
  baseFocused: false,
  branchPluginInputs: undefined,
  branchPublishCapture: undefined,
  branchRefs: undefined,
  branchTail: undefined,
  cachedTransactionView: undefined,
  caretTargetWatch: undefined,
  children: undefined,
  commitListeners: undefined,
  commits: {
    afterOpenDrafts: [],
    commitNotificationDepth: 0,
    deferredDrains: 0,
    drainingFailedPublish: 0,
    drainingObservers: false,
    lastCommitListenersStarted: null,
    lastDeliveredVersion: 0,
    observerQueue: [],
    postCommitNotificationQueue: [],
    publishingCommits: 0,
  },
  currentCaret: undefined,
  currentChildrenRoot: MAIN_ROOT_KEY,
  documentState: undefined,
  draft: {
    activeLensDraft: undefined,
    depth: 0,
    inCommandFrame: false,
    inDocumentReplacement: false,
    movingSelection: false,
    placements: undefined,
    preparingCommit: false,
    specContexts: [],
    specDraftReadDepth: 0,
  },
  dryRunDepth: 0,
  editedVersion: 0,
  elementTypeLowerer: undefined,
  fenceListeners: undefined,
  guards: undefined,
  recordCommitHooks: undefined,
  hasUnloadedRecords: false,
  historyRuntime: undefined,
  hydratedStateFields: new Set(),
  indexRuntime: undefined,
  lastCommit: null,
  lastFrameIndexes: undefined,
  lastTargetRoot: undefined,
  maxLength: undefined,
  mergeBoundaryGuard: undefined,
  modelReadOnly: false,
  omittedRequiredRecordFields: undefined,
  mutationVersion: 0,
  owner,
  previewListsToCarry: undefined,
  projectedRootDirectories: undefined,
  projectionSnapshots: undefined,
  readDepth: 0,
  records: EMPTY_RECORD_STORE,
  sessionRecords: EMPTY_RECORD_STORE,
  recordsJson: undefined,
  rootDirectory: undefined,
  roots: undefined,
  runtimeListeners: undefined,
  snapshotCache: new Map(),
  snapshotVersion: 0,
  speculativeRuntime: undefined,
  stateViewTransformGeneration: 0,
  timelineCleanups: undefined,
  txInterestMask: getEditorRuntimeSlot(owner)?.txInterestMask ?? 0,
  typedMarks: undefined,
  unloadedRecords: undefined,
  unloadedRecordStore: undefined,
});

/** @internal */
export const getOwnerStore = (editor: Editor): EditorOwnerStore => {
  const slot = getEditorRuntimeSlot(editor);
  const ownerSlot = slot?.ownerSlot;

  if (ownerSlot?.ownerStore !== undefined) {
    return ownerSlot.ownerStore as EditorOwnerStore;
  }

  const owner = slot ? slot.owner : getEditorRuntimeOwner(editor);
  let store = OWNER_STORES.get(owner);

  if (!store) {
    store = createOwnerStore(owner);
    OWNER_STORES.set(owner, store);
  }
  const targetSlot = ownerSlot ?? getEditorRuntimeSlot(owner);

  if (targetSlot) {
    targetSlot.ownerStore = store;
  }

  return store;
};

/**
 * Install one host-owned element-type descriptor lowerer for non-string type
 * arguments on node/schema queries and mutations.
 *
 * @internal
 */
export const setEditorElementTypeLowerer = (
  editor: Editor,
  lowerer: ((type: unknown) => unknown) | undefined
): (() => void) => {
  const store = getOwnerStore(editor);
  const previous = store.elementTypeLowerer;

  store.elementTypeLowerer = lowerer;

  return () => {
    if (store.elementTypeLowerer === lowerer) {
      store.elementTypeLowerer = previous;
    }
  };
};

/** @internal */
export const lowerEditorElementType = (
  editor: Editor,
  type: unknown
): unknown => {
  if (typeof type === 'string' || type === undefined) return type;
  const lowerer = getOwnerStore(editor).elementTypeLowerer;

  return lowerer ? lowerer(type) : type;
};

/** @internal */
export const peekOwnerStore = (
  editor: Editor
): EditorOwnerStore | undefined => {
  const slot = getEditorRuntimeSlot(editor);
  const ownerSlot = slot?.ownerSlot;

  if (ownerSlot?.ownerStore !== undefined) {
    return ownerSlot.ownerStore as EditorOwnerStore;
  }

  return OWNER_STORES.get(slot ? slot.owner : getEditorRuntimeOwner(editor));
};

/** @internal */
export const hasInitializedOwnerStore = (editor: Editor): boolean => {
  const store = peekOwnerStore(editor);

  return store?.children !== undefined && store.roots !== undefined;
};

/** @internal */
export const pruneBranchRefs = (store: EditorOwnerStore): boolean => {
  const refs = store.branchRefs;

  if (!refs || refs.size === 0) {
    store.branchRefs = undefined;
    store.branchTail = undefined;
    if (!store.branchPublishCapture) {
      setEditorTxInterestBit(store.owner, TX_INTEREST.BRANCHES, false);
    }

    return false;
  }

  for (const ref of [...refs]) {
    if (ref.deref() === undefined) {
      refs.delete(ref);
    }
  }

  if (refs.size === 0) {
    store.branchRefs = undefined;
    store.branchTail = undefined;
    if (!store.branchPublishCapture) {
      setEditorTxInterestBit(store.owner, TX_INTEREST.BRANCHES, false);
    }

    return false;
  }

  return true;
};

/** @internal */
export const recordBranchParentCommit = (
  store: EditorOwnerStore,
  commit: EditorCommit,
  getPublishedDocument: () => EditorDocumentValue,
  replaced: boolean,
  schemaChanged: boolean
): void => {
  const hasBranches = pruneBranchRefs(store);

  if (hasBranches) {
    const node: BranchCommitNode = {
      change: commit.changes,
      next: null,
      replaced,
      schemaChanged,
      version: commit.version,
    };

    if (store.branchTail) {
      store.branchTail.next = node;
    }
    store.branchTail = node;
  }

  if (store.branchPublishCapture) {
    store.branchPublishCapture({
      commit,
      commitNode: store.branchTail,
      document: getPublishedDocument(),
    });
  }
};

export const documentReplacement = defineUpdateAnnotation<boolean>({
  key: 'document.replace',
});

/** @internal */
export const branchInternalSync = defineUpdateAnnotation<boolean>({
  key: 'branch.internalSync',
});

/** @internal */
export const syncInternalConverge = defineUpdateAnnotation<boolean>({
  key: 'sync.internalConverge',
});

/** @internal */
export const documentRecordsReplacement = defineUpdateAnnotation<boolean>({
  key: 'document.recordsReplacement',
});

/** @internal */
export const isDocumentRecordsReplacement = (editor: Editor): boolean => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = peekOwnerStore(owner)?.draft.specContexts;

  if (!contexts) return false;

  for (let i = contexts.length - 1; i >= 0; i -= 1) {
    if (
      contexts[i]?.snapshot.annotations.get(documentRecordsReplacement.key)
        ?.value === true
    ) {
      return true;
    }
  }

  return false;
};

const BRANCH_AUTHORS = new WeakMap<object, string>();

/** @internal */
export const getBranchAuthor = (editor: object): string | undefined =>
  BRANCH_AUTHORS.get(editor);

/** @internal */
export const setBranchAuthor = (editor: object, authorId: string): void => {
  BRANCH_AUTHORS.set(editor, authorId);
};

const DEFAULT_AUTHORS = new WeakMap<
  object,
  (editor: Editor) => string | undefined
>();

/** @internal */
export const setEditorDefaultAuthor = (
  editor: Editor,
  resolver: (editor: Editor) => string | undefined
): void => {
  DEFAULT_AUTHORS.set(getEditorRuntimeOwner(editor), resolver);
};

/** @internal */
export const getRegisteredRawViewAuthor = (
  editor: object
): string | undefined =>
  (getEditorRuntimeViewScope(editor) as { authorId?: string } | undefined)
    ?.authorId;

/** @internal */
export const resolveEditorCommitDefaultAuthor = (
  activeView: Editor
): string | undefined => {
  const fromView =
    getRegisteredRawViewAuthor(activeView) ??
    getBranchAuthor(activeView) ??
    getBranchAuthor(getEditorRuntimeOwner(activeView));

  if (fromView !== undefined) return fromView;

  const owner = getEditorRuntimeOwner(activeView);

  return DEFAULT_AUTHORS.get(owner)?.(activeView);
};

export const ensureContextSpecKeyOverlay = (
  editor: Editor,
  context: TransactionDraft
): SpecNodeKeyOverlay => {
  if (!context.specKeyOverlay) {
    context.specKeyOverlay = createSpecNodeKeyOverlay();
    const owner = getEditorRuntimeOwner(editor);

    if (getTransactionSpecContext(owner) === context) {
      syncActiveSpecKeyOverlay(owner);
    }
  }

  return context.specKeyOverlay;
};

export const syncActiveSpecKeyOverlay = (owner: Editor) => {
  setActiveSpecNodeKeyOverlay(
    owner,
    peekOwnerStore(owner)?.draft.specContexts.at(-1)?.specKeyOverlay ?? null
  );
};

export const getTransactionSpecContext = (editor: Editor) =>
  peekOwnerStore(editor)?.draft.specContexts.at(-1);

export const getReadProjectionFrame = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getActiveScopeFrame(owner);

  if (scope.lensProjection && scope.readProjection) {
    return scope.readProjection;
  }

  // A finalized draft cannot be edited; reads can use its prepared view projection.
  return !getTransactionSpecContext(owner) ||
    (peekOwnerStore(owner)?.draft.preparingCommit ?? false)
    ? scope.readProjection
    : undefined;
};

export const getReadProjection = (editor: Editor) =>
  getReadProjectionFrame(editor)?.value;

export const withContextsBelow = <T>(
  editor: Editor,
  context: TransactionDraft,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = getOwnerStore(owner).draft.specContexts;
  const above = contexts.splice(contexts.indexOf(context));

  syncActiveSpecKeyOverlay(owner);
  try {
    return fn();
  } finally {
    contexts.push(...above);
    syncActiveSpecKeyOverlay(owner);
  }
};

export const getTransactionSnapshot = (editor: Editor) =>
  getTransactionSpecContext(editor)?.snapshot;

export const getUpdateStartSnapshot = (editor: Editor) =>
  peekOwnerStore(editor)?.draft.specContexts.at(0)?.snapshot;

/**
 * Final semantic tags visible to the active command layer.
 *
 * @internal
 */
export const getActiveEditorUpdateTags = (
  editor: Editor
): readonly EditorUpdateTag[] => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = peekOwnerStore(owner)?.draft.specContexts ?? [];

  return reduceEditorUpdateTags([
    ...getCurrentUpdateTags(owner),
    ...contexts.flatMap((context) => [...context.snapshot.tags]),
  ]);
};

/**
 * Identity of the outermost update the active command layer runs in, shared
 * by every frame and nested update inside it.
 *
 * @internal
 */
export const getActiveEditorUpdateId = (editor: Editor): object | null =>
  peekOwnerStore(editor)?.draft.specContexts[0]?.id ?? null;

/**
 * Identities of the outermost active update and any prebuilt transaction specs
 * applied inside it.
 *
 * @internal
 */
export const getActiveEditorUpdateIds = (editor: Editor): readonly object[] => {
  const outer = peekOwnerStore(editor)?.draft.specContexts[0];

  if (!outer) return [];

  const applied = outer.snapshot.appliedUpdateIds;

  if (!applied || applied.size === 0) return [outer.id];

  const ids = new Set<object>([outer.id]);

  for (const id of applied) ids.add(id);

  return [...ids];
};

export const registerScopedTransactionAnchor = (
  editor: Editor,
  anchor: { release: () => void }
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = peekOwnerStore(owner)?.draft.specContexts.at(-1);

  if (!context) return () => {};

  const { scopedAnchors } = context.snapshot;

  scopedAnchors.add(anchor);

  return () => {
    scopedAnchors.delete(anchor);
  };
};

export const closeScopedTransactionAnchors = (
  snapshot: TransactionSnapshot
) => {
  snapshot.token.active = false;
  for (const anchor of snapshot.scopedAnchors) anchor.release();
  snapshot.scopedAnchors.clear();
};

export const getDocumentState = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  return context
    ? context.documentState
    : peekOwnerStore(editor)?.documentState;
};

export const setDocumentState = (
  editor: Editor,
  value: Record<string, unknown> | undefined
) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.documentState = value;
    return;
  }

  getOwnerStore(editor).documentState = value;
};

export const copyDocumentState = (
  value: Readonly<Record<string, unknown>> | undefined
) => (value ? { ...value } : undefined);

export const scheduleMicrotask =
  typeof queueMicrotask === 'function'
    ? queueMicrotask
    : (callback: () => void) => {
        void Promise.resolve().then(callback);
      };

export const getEditorChildrenRoot = (editor: Editor): string | undefined => {
  const context = getTransactionSpecContext(editor);

  if (context) return context.activeChildrenRoot;
  const scope = getActiveScopeFrame(editor);

  if (getReadProjection(editor)) {
    return scope.readProjectionRoot ?? scope.activeChildrenRoot;
  }

  return scope.activeChildrenRoot;
};

export const getActiveUpdateRoot = (editor: Editor): string | undefined =>
  getTransactionSpecContext(editor)?.activeUpdateRoot ??
  getActiveScopeFrame(editor).activeUpdateRoot;

export const withEditorUpdateRoot = <T>(
  editor: Editor,
  root: string,
  fn: () => T
): T => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    const previousRoot = context.activeUpdateRoot;
    context.activeUpdateRoot = root;

    try {
      return fn();
    } finally {
      context.activeUpdateRoot = previousRoot;
    }
  }

  return withActiveScopeField(editor, 'activeUpdateRoot', root, fn);
};

export const getEditorUpdateRoot = (editor: Editor): string =>
  getActiveUpdateRoot(getEditorRuntimeOwner(editor)) ??
  getEditorRuntimeRoot(editor);

export const isInTransaction = (editor: Editor) =>
  getEditorTransactionDepth(editor) > 0;

/** @internal */
export const isEditorDryRun = (editor: Editor): boolean =>
  (peekOwnerStore(editor)?.dryRunDepth ?? 0) > 0;

/** @internal */
export const registerEditorMergeBoundaryGuard = (
  editor: Editor,
  guard: (prevPath: Path, nextPath: Path) => void
): (() => void) => {
  const store = getOwnerStore(editor);
  const previous = store.mergeBoundaryGuard;

  store.mergeBoundaryGuard = guard;

  return () => {
    if (store.mergeBoundaryGuard === guard) {
      store.mergeBoundaryGuard = previous;
    }
  };
};

/** @internal */
export const assertEditorMergeBoundary = (
  editor: Editor,
  prevPath: Path,
  nextPath: Path
): void => {
  peekOwnerStore(editor)?.mergeBoundaryGuard?.(prevPath, nextPath);
};

export const getEditorTransactionDepth = (editor: Editor) =>
  getTransactionSpecContext(editor)?.depth ??
  peekOwnerStore(editor)?.draft.depth ??
  0;

/** Run a pure text-insert operation while marking stored history grouping intent. */
export const withHistoryTextInsertIntent = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return fn();

  const beforeSteps = snapshot.builder.draftSteps.length;

  snapshot.textInsertIntentDepth = (snapshot.textInsertIntentDepth ?? 0) + 1;
  try {
    return fn();
  } finally {
    snapshot.textInsertIntentDepth -= 1;
    if (snapshot.builder.draftSteps.length > beforeSteps) {
      snapshot.groupingIntent = combineHistoryGroupingIntent(
        snapshot.groupingIntent,
        Object.freeze({ kind: 'text-insert' })
      );
    }
  }
};

export const getVersion = (editor: Editor) =>
  peekOwnerStore(editor)?.snapshotVersion ?? 0;

/** @internal */
export const getMutationVersion = (editor: Editor) =>
  getTransactionSpecContext(editor)?.mutationVersion ??
  peekOwnerStore(editor)?.mutationVersion ??
  0;

export const getSnapshotVersion = (editor: Editor) => getVersion(editor);

export const bumpMutationVersion = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.mutationVersion += 1;
    return;
  }

  getOwnerStore(editor).mutationVersion += 1;
};

export const getEditorRecordsJson = (editor: Editor, store: RecordStore) => {
  const ownerStore = getOwnerStore(editor);
  const cached = ownerStore.recordsJson;

  if (cached?.store === store) return cached.json;

  const json = recordStoreToJson(store, cached?.json);

  ownerStore.recordsJson = { json, store };

  return json;
};

export const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);

export const childrenOf = (source: ChildrenSource) =>
  source instanceof DocumentIndex
    ? (source.value as readonly Descendant[])
    : source;

export const rootSourceOf = (
  roots: Readonly<Record<string, readonly Descendant[]>>,
  root: string
): ChildrenSource =>
  lazyRootOf(roots, root) ??
  readNamedRootChildren(roots, root) ??
  EMPTY_CHILDREN;

export const setRoot = (
  target: Record<string, unknown>,
  root: string,
  source: ChildrenSource
) => {
  if (source instanceof DocumentIndex) setLazyRoot(target, root, source);
  else target[root] = source;
};

const ROOT_SWAPS = new WeakMap<
  object,
  Readonly<{
    next: WeakRef<Readonly<Record<string, readonly Descendant[]>>>;
    root: string;
    source: ChildrenSource;
  }>
>();

const NAMED_ROOTS_CACHE = new WeakMap<
  object,
  Readonly<Record<string, readonly Descendant[]>> | null
>();

/**
 * Returns a frozen named-roots container (excluding `'main'`), or `null` when
 * `roots` holds no named roots. Cached per frozen `roots` map and propagated in
 * O(1) across `withRoot` swaps on `'main'`.
 */
export const getFrozenNamedRoots = (
  roots: Readonly<Record<string, readonly Descendant[]>>
): Readonly<Record<string, readonly Descendant[]>> | null => {
  const cached = NAMED_ROOTS_CACHE.get(roots);

  if (cached !== undefined) return cached;

  const extraRoots: Record<string, readonly Descendant[]> = {};
  let hasExtraRoots = false;

  for (const root of visitRootNames(roots)) {
    if (root === MAIN_ROOT_KEY) continue;
    copyRoot(extraRoots, root, roots, root);
    hasExtraRoots = true;
  }

  const frozen = hasExtraRoots ? Object.freeze(extraRoots) : null;

  if (Object.isFrozen(roots)) {
    NAMED_ROOTS_CACHE.set(roots, frozen);
  }

  return frozen;
};

export const withRoot = (
  roots: Readonly<Record<string, readonly Descendant[]>>,
  root: string,
  source: ChildrenSource
): Readonly<Record<string, readonly Descendant[]>> => {
  if (
    Object.isFrozen(roots) &&
    Object.hasOwn(roots, root) &&
    rootSourceOf(roots, root) === source
  ) {
    return roots;
  }

  const known = ROOT_SWAPS.get(roots);
  const cached =
    known?.root === root && known.source === source
      ? known.next.deref()
      : undefined;

  if (cached) return cached;

  const next = copyRoots({}, roots) as Record<string, readonly Descendant[]>;

  setRoot(next, root, source);
  Object.freeze(next);
  if (root === MAIN_ROOT_KEY) {
    const inheritedNamed = NAMED_ROOTS_CACHE.get(roots);

    if (inheritedNamed !== undefined) {
      NAMED_ROOTS_CACHE.set(next, inheritedNamed);
    } else if (Object.isFrozen(roots)) {
      NAMED_ROOTS_CACHE.set(next, getFrozenNamedRoots(roots));
    }
  }
  if (Object.isFrozen(roots)) {
    ROOT_SWAPS.set(roots, { next: new WeakRef(next), root, source });
  }

  return next;
};

const VALUE_ROOTS = new WeakMap<
  object,
  Readonly<Record<string, readonly Descendant[]>>
>();

export const rootsOfValue = (
  value: JsonEditorValue
): Readonly<Record<string, readonly Descendant[]>> => {
  const known = VALUE_ROOTS.get(value);

  if (known) return known;

  const roots: Record<string, readonly Descendant[]> = {};

  copyRoot(roots, MAIN_ROOT_KEY, value, 'children');

  copyRoots(roots, value.roots ?? {});

  if (isFrozenWithRoots(value)) {
    const frozen = Object.freeze(roots);

    VALUE_ROOTS.set(value, frozen);
    if (value.roots === undefined || !hasRootNames(value.roots)) {
      NAMED_ROOTS_CACHE.set(frozen, null);
    } else if (
      Object.isFrozen(value.roots) &&
      !Object.hasOwn(value.roots, MAIN_ROOT_KEY)
    ) {
      NAMED_ROOTS_CACHE.set(
        frozen,
        value.roots as Readonly<Record<string, readonly Descendant[]>>
      );
    }
  }

  return roots;
};

export const savesStateKey = (
  fields: ReadonlyMap<string, EditorStateField<any>>,
  key: string
) => {
  const field = fields.get(key);

  return !field || Boolean(getStateFieldRuntime(field).persist);
};

export const savesMetaKey = (
  fields: ReadonlyMap<string, EditorStateField<any>>,
  key: string
) => {
  const field = fields.get(key);

  if (!field) return true;
  const runtime = getStateFieldRuntime(field);

  return runtime.collab !== 'shared' && Boolean(runtime.persist);
};

export const stateFieldValuesEqual = <TValue>(
  field: EditorStateField<TValue>,
  left: TValue,
  right: TValue
) => {
  if (Object.is(left, right)) return true;
  const runtime = getStateFieldRuntime(field);

  if (runtime.compare !== Object.is) {
    if (!runtime.compare(left, right)) return false;
    if (!runtime.persist) return true;
  } else if (!areLiveValuesEqual(left, right)) {
    return false;
  }
  if (!runtime.persist) return true;
  if (left === undefined || right === undefined) return false;

  return areEditorJsonValuesEqual(
    runtime.serialize(left as Exclude<TValue, undefined>),
    runtime.serialize(right as Exclude<TValue, undefined>)
  );
};

export const hasStagedSharedFieldChange = (entry: StagedSharedField): boolean =>
  Boolean(
    entry.hasRawValue ||
    entry.clearRegister ||
    !entry.compare(entry.baselineValue, entry.value)
  );

export const buildStagedSharedFieldSteps = (
  entries: Iterable<StagedSharedField>,
  resolveWriteId: (entry: StagedSharedField) => string,
  onNoop?: (entry: StagedSharedField) => void
): V4RecordStep[] => {
  const steps: V4RecordStep[] = [];

  for (const entry of entries) {
    if (!hasStagedSharedFieldChange(entry)) {
      onNoop?.(entry);
      continue;
    }

    const writeId = resolveWriteId(entry);

    if (entry.hasRawValue) {
      if (entry.rawValue === undefined) {
        steps.push({
          action: 'drop',
          id: entry.key,
          op: 'patch_record',
          recordSet: V4_REGISTER_SET,
          writeId,
        });
      } else {
        steps.push({
          action: 'put',
          id: entry.key,
          op: 'patch_record',
          record: { value: entry.rawValue },
          recordSet: V4_REGISTER_SET,
          writeId,
        });
      }
      continue;
    }

    if (entry.clearRegister || entry.value === undefined) {
      steps.push({
        action: 'drop',
        id: entry.key,
        op: 'patch_record',
        recordSet: V4_REGISTER_SET,
        writeId,
      });
    } else {
      steps.push({
        action: 'put',
        id: entry.key,
        op: 'patch_record',
        record: {
          value: getDefined(entry.serialize)(entry.value),
        },
        recordSet: V4_REGISTER_SET,
        writeId,
      });
    }
  }

  return steps;
};

const projectStagedSharedFields = (
  base: RecordStore,
  staged: ReadonlyMap<string, StagedSharedField>
): RecordStore => {
  if (staged.size === 0) return base;

  const steps = buildStagedSharedFieldSteps(
    staged.values(),
    (entry) => `staged:${entry.key}`
  );

  return steps.length > 0 ? applyV4RecordSteps(base, steps) : base;
};

/**
 * The ephemeral session records of `editor`: its active transaction's staged
 * session store, or its committed session store.
 *
 * @internal
 */
export const getEditorSessionRecords = (editor: Editor): RecordStore => {
  const contexts = peekOwnerStore(editor)?.draft.specContexts;
  const context = contexts?.at(-1);

  if (context) return context.snapshot.sessionRecords;

  return peekOwnerStore(editor)?.sessionRecords ?? EMPTY_RECORD_STORE;
};

/**
 * The records of the document `editor` reads: its transaction draft's, or its
 * committed ones.
 *
 * @internal
 */
export const getEditorDocumentRecords = (editor: Editor): RecordStore => {
  const contexts = peekOwnerStore(editor)?.draft.specContexts;
  const context = contexts?.at(-1);

  if (!contexts || !context) {
    return peekOwnerStore(editor)?.records ?? EMPTY_RECORD_STORE;
  }

  let records = getValueRecords(context.snapshot.builder.value);

  for (const frame of contexts) {
    if (frame.snapshot.stagedSharedFields.size > 0) {
      records = projectStagedSharedFields(
        records,
        frame.snapshot.stagedSharedFields
      );
    }
  }

  return records;
};

export const getCurrentChildrenRoot = (editor: Editor): string => {
  const context = getTransactionSpecContext(editor);

  if (context) return context.currentChildrenRoot;
  if (getReadProjection(editor)) {
    return (
      getActiveScopeFrame(editor).readProjectionRoot ??
      peekOwnerStore(editor)?.currentChildrenRoot ??
      MAIN_ROOT_KEY
    );
  }

  return peekOwnerStore(editor)?.currentChildrenRoot ?? MAIN_ROOT_KEY;
};

export const getNodeSelectionRoot = (
  editor: Editor,
  selection: NodeSelection,
  from: 'stored' | 'target'
) =>
  selection.root ??
  (from === 'target' ? getCurrentChildrenRoot(editor) : MAIN_ROOT_KEY);

export type NodeTargetOptions = { at?: NodeTarget };

export const localizeLocation = (location: Location): Location =>
  LocationApi.isPath(location) ? location : stripLocationRoots(location);

export type NodeMatchOptions = {
  match?: NodeMatch;
  type?: NodeTypeSelector;
};

export type NormalizedNodeMatchOptions<TOptions extends object> = Omit<
  TOptions,
  'match' | 'type'
> & {
  match?: NodeMatchPredicate;
};

export type ResolvedNodeTargetOptions<TOptions extends NodeTargetOptions> =
  Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
    at?: Location;
  };

export const markTransactionChanged = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.changed = true;
  }
};

export const NO_RESERVED_ROOTS: ReadonlySet<string> = new Set();

export const getActiveDocumentChangeBuilder = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('Document change builders require an active transaction.');
  }

  return snapshot.builder;
};

export type PreparedSpecRootIndex = Readonly<{
  after: DocumentIndex;
  before: SnapshotIndex;
  index: SnapshotIndex;
  lane: ProjectionLane;
}>;

export type ApplyDocumentChangeOptions = Readonly<{
  /** Bookmarks a spec carries, which it installs after its step. */
  carried?: CarriedCarets;
  /** Caller already ran `assertProposeOnlyStepRoot` for this step. */
  checkedProposeOnlyRoot?: boolean;
  notifyTransactionListeners?: boolean;
  beforeListeners?: () => void;
  preparedRootIndexes?: ReadonlyMap<string, PreparedSpecRootIndex>;
  reconcilingSharedFields?: boolean;
  selection?: Readonly<{ root: RootKey; value: Selection }>;
  selectionAssociation?: 'backward' | 'forward' | 'inward' | 'outward';
  selectionMapping?: 'representation';
  /**
   * The part of the step the update settles: all of it, or its content while
   * its record writes stay ordinary edits.
   */
  settles?: 'all' | 'content';
}>;

export const flushDeferredSpecBookmarks = (
  context: TransactionDraft | undefined
) => {
  const flush = context?.deferredSpecBookmarks;

  if (!flush) return;
  context.deferredSpecBookmarks = undefined;
  context.deferredSpecAssociation = undefined;
  flush();
};

export const assertSynchronousTransactionAuthorResult = (result: unknown) => {
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    throw new Error('Transaction authors must be synchronous');
  }
};

const PASTE_LOSS_NOTES = new WeakMap<object, { lossy: boolean }>();

/** @internal */
export const notePasteLoss = (editor: EditorRuntimeCarrier, lossy: boolean) => {
  const note = PASTE_LOSS_NOTES.get(getEditorRuntimeOwner(editor));

  if (note) note.lossy = lossy;
};

/** @internal */
export const withoutPasteLossNotes = <T>(
  editor: EditorRuntimeCarrier,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = PASTE_LOSS_NOTES.get(owner);

  if (outer === undefined) return fn();

  PASTE_LOSS_NOTES.delete(owner);
  try {
    return fn();
  } finally {
    PASTE_LOSS_NOTES.set(owner, outer);
  }
};

/** @internal */
export const capturePasteLoss = <T>(
  editor: EditorRuntimeCarrier,
  evaluate: () => T
): Readonly<{ lossy: boolean; result: T }> => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = PASTE_LOSS_NOTES.get(owner);
  const note = { lossy: false };

  PASTE_LOSS_NOTES.set(owner, note);

  try {
    const result = evaluate();

    return { lossy: note.lossy, result };
  } finally {
    if (outer) PASTE_LOSS_NOTES.set(owner, outer);
    else PASTE_LOSS_NOTES.delete(owner);
  }
};

export const PLACEMENT_KEPT = new WeakMap<Editor, Map<number, boolean>>();
export const PLACEMENT_HIGHEST_MINTED = new WeakMap<Editor, number>();
const SCOPED_PLACEMENTS = new WeakMap<
  Editor,
  Readonly<{ context: object | undefined; placement: Placement | null }>
>();

export const currentPlacement = (editor: Editor): Placement | null => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const scoped = SCOPED_PLACEMENTS.get(owner);

  return scoped && scoped.context === context
    ? scoped.placement
    : context
      ? context.placement
      : 'base';
};

export const withPlacement = <T>(
  editor: Editor,
  placement: Placement | null,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = SCOPED_PLACEMENTS.get(owner);

  SCOPED_PLACEMENTS.set(owner, {
    context: getTransactionSpecContext(owner),
    placement: currentPlacement(owner) === null ? null : placement,
  });
  try {
    return fn();
  } finally {
    if (previous === undefined) SCOPED_PLACEMENTS.delete(owner);
    else SCOPED_PLACEMENTS.set(owner, previous);
  }
};

export const withoutPlacement = <T>(editor: Editor, fn: () => T): T =>
  withPlacement(editor, null, fn);

export type PlacementMintsCheckpoint = Readonly<{
  highest: number | undefined;
  kept: ReadonlyMap<number, boolean> | undefined;
}>;

export const checkpointPlacementMints = (
  editor: Editor
): PlacementMintsCheckpoint => {
  const owner = getEditorRuntimeOwner(editor);
  const kept = PLACEMENT_KEPT.get(owner);

  return {
    highest: PLACEMENT_HIGHEST_MINTED.get(owner),
    kept: kept ? new Map(kept) : undefined,
  };
};

export const restorePlacementMints = (
  editor: Editor,
  checkpoint: PlacementMintsCheckpoint
): void => {
  const owner = getEditorRuntimeOwner(editor);

  if (checkpoint.highest === undefined) PLACEMENT_HIGHEST_MINTED.delete(owner);
  else PLACEMENT_HIGHEST_MINTED.set(owner, checkpoint.highest);
  if (checkpoint.kept === undefined) PLACEMENT_KEPT.delete(owner);
  else PLACEMENT_KEPT.set(owner, new Map(checkpoint.kept));
};

export const isolatePlacementMints = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const previousHighest = PLACEMENT_HIGHEST_MINTED.get(owner);
  const previousKept = PLACEMENT_KEPT.get(owner);
  const savedKept = previousKept ? new Map(previousKept) : undefined;

  try {
    return fn();
  } finally {
    if (previousHighest === undefined) PLACEMENT_HIGHEST_MINTED.delete(owner);
    else PLACEMENT_HIGHEST_MINTED.set(owner, previousHighest);

    if (savedKept === undefined) PLACEMENT_KEPT.delete(owner);
    else PLACEMENT_KEPT.set(owner, savedKept);
  }
};

export const isInCommandFrame = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.draft.inCommandFrame ?? false;

export const isBuildingTransactionSpec = (editor: Editor): boolean =>
  getTransactionSpecContext(editor)?.kind === 'spec';

export const noteKeyRead = (editor: Editor, key: NodeKey) => {
  for (const { snapshot } of peekOwnerStore(editor)?.draft.specContexts ?? []) {
    (snapshot.keysRead ??= new Set()).add(key);
  }
};

export const keysReadIn = (snapshot: TransactionSnapshot) =>
  snapshot.keysRead ?? new Set<NodeKey>();

export const setDraftCaret = (editor: Editor, caret: CaretState) => {
  const context = getDefined(getTransactionSpecContext(editor));

  context.caret = caret;
  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

export const markSelectionPlaced = (context: TransactionDraft) => {
  context.selectionWritten = true;
  context.strandedCaret = undefined;
};

let countingEditors = 0;

export const isCountingPlacements = () => countingEditors > 0;

export const countingPlacements = <T>(editor: Editor, run: () => T): T => {
  const store = getOwnerStore(editor);

  store.draft.placements = 0;
  countingEditors += 1;
  try {
    return run();
  } finally {
    countingEditors -= 1;
    store.draft.placements = undefined;
  }
};

export const getPlacementCount = (editor: Editor) =>
  peekOwnerStore(editor)?.draft.placements ?? 0;

export const countPlacement = (editor: Editor) => {
  if (countingEditors === 0) return;

  const store = peekOwnerStore(editor);

  if (store?.draft.placements !== undefined) store.draft.placements += 1;
};

export const hasOpenDraft = (owner: Editor) => {
  const store = peekOwnerStore(owner);

  return (
    store !== undefined &&
    (store.draft.specContexts.length > 0 ||
      store.draft.depth > 0 ||
      store.readDepth > 0)
  );
};

export const afterOpenDrafts = (editor: Editor, fn: () => void) => {
  const owner = getEditorRuntimeOwner(editor);

  if (!hasOpenDraft(owner)) {
    fn();
    return;
  }

  getOwnerStore(owner).commits.afterOpenDrafts.push(fn);
};

export const drainAfterOpenDrafts = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const store = peekOwnerStore(owner);

  if (
    !store ||
    store.commits.afterOpenDrafts.length === 0 ||
    hasOpenDraft(owner) ||
    store.commits.deferredDrains > 0
  ) {
    return;
  }

  const queued = store.commits.afterOpenDrafts;

  store.commits.afterOpenDrafts = [];
  const failure = withoutUpdateTagContext(editor, () => {
    let first: Readonly<{ value: unknown }> | null = null;

    for (const fn of queued) {
      try {
        fn();
      } catch (error) {
        first ??= { value: error };
      }
    }
    return first;
  });
  if (failure) throw failure.value;
};

export const getEditorReadDepth = (editor: Editor) =>
  peekOwnerStore(editor)?.readDepth ?? 0;

export const enterEditorRead = (editor: Editor) => {
  const store = getOwnerStore(editor);
  const depth = store.readDepth;

  store.readDepth = depth + 1;

  return () => {
    store.readDepth = depth;
    if (depth === 0) {
      drainAfterOpenDrafts(store.owner);
    }
  };
};
