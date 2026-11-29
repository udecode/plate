import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitHandler,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorEffect,
  EditorEffectType,
  EditorMarks,
  EditorSnapshot,
  EditorTransaction,
  EditorTransactionChangeHandler,
  EditorUpdateAnnotation,
  EditorUpdateTag,
  EditorUpdateTransaction,
  HistoryRecordResult,
  NodeKey,
  PluginInput,
  PluginReconfigureOptions,
  RootKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import type { Descendant, Node as PliteNode } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import type { ProjectionLane, SpecNodeKeyOverlay } from '../utils/node-keys';
import type { ChangeDraft } from './change/builder';
import type { DocumentChange } from './change/document-change';
import type { DocumentIndex, NodeList } from './change/document-index';
import type { JsonEditorValue } from './change/tokens';
import type { EditorCommitSettlement } from './commit';
import type { DraftTrack } from './draft-track';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { HistoryGroupingIntent } from './native-grouping-input';
import type { PluginCompartment } from './plugin-compartment';
import { MAIN_ROOT_KEY } from './public-root';
import { EMPTY_RECORD_STORE, type RecordStore } from './record-store';
import type { SlotForkRecord } from './root-target';
import type { RootDirectory } from './snapshot-index';
import type { CaretPair, CaretState, Placement } from './view-carets';
import type { ViewPresentation } from './view-presentation';

export type ChildrenSource = DocumentIndex | readonly Descendant[];

export type FrameIndexEntry = Readonly<{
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

export type ActiveCaretRootWatch = {
  readonly listeners: Set<() => void>;
  root: string | null;
  readonly stopOwner: () => void;
};

export type CaretTarget = Readonly<{ root: string; view: CaretPair | null }>;

export type CaretTargetWatch = {
  readonly listeners: Set<() => void>;
  readonly stopOwner: () => void;
  target: CaretTarget;
};

export type EditorTransactionGuard = (context: {
  readonly after: EditorDocumentValue;
  readonly before: EditorDocumentValue;
  readonly change: DocumentChange;
  readonly commit: EditorCommit;
  readonly effects: readonly EditorEffect[];
  readonly replace: boolean;
  readonly schema: EditorSchemaIdentity;
}) => void | (() => void);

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
export type EditorHistoryHeadRoots = readonly RootKey[] | 'broken' | null;

export type EditorHistoryRuntime = Readonly<{
  changesTopStep: (
    before: EditorDocumentValue,
    commit: EditorCommit,
    effects: readonly EditorEffect[]
  ) => boolean;
  entryOf: (commit: EditorCommit) => EditorHistoryEntry | null;
  forgetStep: (step: string) => boolean;
  headRoots: (direction: 'redo' | 'undo') => EditorHistoryHeadRoots;
  mintStepOf: (commit: EditorCommit) => EditorHistoryStep | null;
  record: <TValue>(
    editor: Editor,
    effect: EditorEffectType<TValue, EditorJsonValue, 'session'>,
    value: TValue,
    writeRecords: (tx: EditorUpdateTransaction) => void
  ) => HistoryRecordResult;
  replaceUndoStep: (
    step: string,
    change: DocumentChange,
    matches: (base: EditorDocumentValue) => boolean
  ) => boolean;
  restores: (commit: EditorCommit) => boolean;
  stepOf: (commit: EditorCommit) => EditorHistoryStep | null;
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
  effect: object;
  forceRegisterWrite?: boolean;
  key: string;
  serialize: (value: unknown) => Readonly<{ value: unknown; version: number }>;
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

export type TransactionSnapshot = {
  activeChange: {
    change: DocumentChange;
  };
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
  contentSliceRoots: Set<string>;
  deletedRoots: Set<string>;
  dirtyStateKeys: Set<string>;
  discardedNodeKeys: Set<NodeKey>;
  documentState: Record<string, unknown> | undefined;
  effects: EditorEffect[];
  frameSelection: ((selection: Selection) => Selection) | null;
  groupingIntent?: HistoryGroupingIntent | null;
  implicitTarget: Selection;
  implicitTargetFrame: Readonly<{
    context: TransactionSpecContext;
    storedSelection: Selection;
    toFrame: (selection: Selection) => Selection;
  }> | null;
  implicitTargetResolved: boolean;
  pluginReconfigurations: Map<
    string,
    Readonly<{
      compartment?: PluginCompartment;
      editor?: Editor;
      input: PluginInput;
      migrate?: PluginReconfigureOptions['migrate'];
      onPublished?: (uninstall: ReturnType<Editor['install']>) => void;
    }>
  >;
  previousSnapshot: EditorSnapshot | null;
  previousVersion: number;
  protectedInlineSpacerPaths: Map<string, Path[]>;
  publishesUnknownFacts?: true;
  reason: 'replace' | null;
  /** The records the transaction started from. */
  records: RecordStore;
  reservedRoots: ReadonlySet<string>;
  rootDirectory: StateRootDirectory;
  rootIndexes: Map<string, SnapshotIndex>;
  roots: Record<string, readonly Descendant[]>;
  /** By what it moved, what puts each index or record back when the transaction fails. */
  runtimeIndexRollbacks: Map<object, () => void>;
  scopedAnchors: Set<{ release: () => unknown }>;
  selection: Selection;
  selectionInDroppedRoot: boolean;
  selectionRoot: string;
  settlement?: EditorCommitSettlement;
  settlementSplit?: SettlementSplit;
  skipCorrections: boolean;
  stagedSharedFields: Map<string, StagedSharedField>;
  stepFirstAt?: ReadonlyMap<string, ReadonlySet<number>>;
  slotForks: SlotForkRecord[];
  tags: Set<EditorUpdateTag>;
  textInsertIntentDepth?: number;
  token: TransactionToken;
  transactionChangeObservers: Set<EditorTransactionChangeHandler<Editor>>;
};

export type TransactionSpecContext = {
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
  deferValidation: boolean;
  depth: number;
  documentState: Record<string, unknown> | undefined;
  draftEpoch: number;
  exitAnchorScope: () => void;
  id: object;
  isCommandFrame?: boolean;
  kind: 'spec' | 'update';
  lastSpecLanding?: DraftTrack;
  mutationVersion: number;
  parentId?: object;
  /** Who a selection write in this draft credits, unless a scope says. */
  placement: Placement | null;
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
  updateView?: { token: TransactionToken; view: object };
};

export interface ActiveTransactionDraft {
  depth: number;
  inCommandFrame: boolean;
  inDocumentReplacement: boolean;
  letterTrackers: number;
  movingSelection: boolean;
  placements: number | undefined;
  preparingCommit: boolean;
  specContexts: TransactionSpecContext[];
  specDraftReadDepth: number;
}

export interface CommitCoordinator {
  afterOpenDrafts: Array<() => void>;
  commitNotificationDepth: number;
  deferredDrains: number;
  postCommitNotificationQueue: Array<() => void>;
  publishingCommits: number;
}

export interface EditorOwnerStore {
  activeCaretRootWatch: ActiveCaretRootWatch | undefined;
  baseComposing: boolean;
  baseFocused: boolean;
  caretTargetWatch: CaretTargetWatch | undefined;
  children: ChildrenSource | undefined;
  readonly commits: CommitCoordinator;
  currentChildrenRoot: string;
  documentState: Record<string, unknown> | undefined;
  readonly draft: ActiveTransactionDraft;
  editedVersion: number;
  guards: Set<EditorTransactionGuard> | undefined;
  hasUnloadedRecords: boolean;
  historyRuntime: EditorHistoryRuntime | undefined;
  lastCommit: EditorCommit | null;
  lastFrameIndexes: Map<string, FrameIndexEntry> | undefined;
  lastTargetRoot: string | undefined;
  maxLength: number | undefined;
  modelReadOnly: boolean;
  mutationVersion: number;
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
  recordsJson:
    | Readonly<{ json: EditorDocumentRecords; store: RecordStore }>
    | undefined;
  rootDirectory: RootDirectory | undefined;
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
  snapshotCache: Map<string, EditorSnapshot>;
  snapshotVersion: number;
  stateViewTransformGeneration: number;
  typedMarks: TypedMarks | undefined;
  unloadedRecords: unknown;
  unloadedRecordStore: RecordStore | undefined;
}

const OWNER_STORES = new WeakMap<Editor, EditorOwnerStore>();

const createOwnerStore = (owner: Editor): EditorOwnerStore => ({
  activeCaretRootWatch: undefined,
  baseComposing: false,
  baseFocused: false,
  caretTargetWatch: undefined,
  children: undefined,
  commits: {
    afterOpenDrafts: [],
    commitNotificationDepth: 0,
    deferredDrains: 0,
    postCommitNotificationQueue: [],
    publishingCommits: 0,
  },
  currentChildrenRoot: MAIN_ROOT_KEY,
  documentState: undefined,
  draft: {
    depth: 0,
    inCommandFrame: false,
    inDocumentReplacement: false,
    letterTrackers: 0,
    movingSelection: false,
    placements: undefined,
    preparingCommit: false,
    specContexts: [],
    specDraftReadDepth: 0,
  },
  editedVersion: 0,
  guards: undefined,
  hasUnloadedRecords: false,
  historyRuntime: undefined,
  lastCommit: null,
  lastFrameIndexes: undefined,
  lastTargetRoot: undefined,
  maxLength: undefined,
  modelReadOnly: false,
  mutationVersion: 0,
  owner,
  previewListsToCarry: undefined,
  projectedRootDirectories: undefined,
  projectionSnapshots: undefined,
  readDepth: 0,
  records: EMPTY_RECORD_STORE,
  recordsJson: undefined,
  rootDirectory: undefined,
  roots: undefined,
  snapshotCache: new Map(),
  snapshotVersion: 0,
  stateViewTransformGeneration: 0,
  typedMarks: undefined,
  unloadedRecords: undefined,
  unloadedRecordStore: undefined,
});

/** @internal */
export const getOwnerStore = (editor: Editor): EditorOwnerStore => {
  const owner = getEditorRuntimeOwner(editor);
  let store = OWNER_STORES.get(owner);

  if (!store) {
    store = createOwnerStore(owner);
    OWNER_STORES.set(owner, store);
  }

  return store;
};

/** @internal */
export const peekOwnerStore = (editor: Editor): EditorOwnerStore | undefined =>
  OWNER_STORES.get(getEditorRuntimeOwner(editor));

/** @internal */
export const hasInitializedOwnerStore = (editor: Editor): boolean => {
  const store = peekOwnerStore(editor);

  return store?.children !== undefined && store.roots !== undefined;
};
