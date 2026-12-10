import type {
  AnyEditor as Editor,
  EditorCommitHandler,
  EditorDocumentValue,
  EditorSnapshot,
  EditorStateField,
  EditorTransactionSpecBuilder,
  EditorUpdateTransaction,
  NodeKey,
  Selection,
  SnapshotIndex,
  TransactionSpec,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import { PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import { getDefined } from '../internal/get-defined';
import {
  createSpecNodeKeyOverlay,
  dropDeferredNodeKeys,
  type ProjectionLane,
  promoteSpecNodeKeyOverlay,
  type SpecNodeKeyOverlay,
} from '../utils/node-keys';
import {
  type AnchorScope,
  enterAnchorScope,
  NOOP_ANCHOR_SCOPE_EXIT,
} from './anchor-state';
import type { ChangeDraft, DocumentChangeStep } from './change/builder';
import {
  DocumentChange,
  filterDocumentChangeRegisterKeys,
  getV4RecordSteps,
} from './change/document-change';
import { DocumentIndex, rootNodesOf } from './change/document-index';
import { lazyRootOf } from './change/lazy-root';
import type { ChangeFacts } from './change/record';
import type { JsonEditorValue } from './change/tokens';
import { V4_REGISTER_SET, type V4RecordStep } from './change/v4/types';
import { areLiveValuesEqual, cloneFrozen, cloneValue } from './clone';
import {
  FRAMED_SPECS,
  isInCommandFrame,
  runInEditorCommandFrame,
} from './command-frame';
import { getEditorDocumentValue } from './document-revisions';
import {
  type DraftSpan,
  type DraftTrack,
  settleDraftTrack,
  trackDraftSpans,
} from './draft-track';
import { getEditorRuntimeOwner, getEditorSchema } from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import {
  combineHistoryGroupingIntent,
  type HistoryGroupingIntent,
} from './native-grouping-input';
import {
  type ApplyDocumentChangeOptions,
  assertSynchronousTransactionAuthorResult,
  bumpMutationVersion,
  closeScopedTransactionAnchors,
  copyDocumentState,
  getActiveEditorUpdateId,
  getActiveUpdateRoot,
  flushDeferredSpecBookmarks,
  getCurrentChildrenRoot,
  getDocumentState,
  getEditorChildrenRoot,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getMutationVersion,
  getOwnerStore,
  getReadProjection,
  getSnapshotVersion,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isInTransaction,
  markTransactionChanged,
  NO_RESERVED_ROOTS,
  peekOwnerStore,
  type PreparedSpecRootIndex,
  rootsOfValue,
  stateFieldValuesEqual,
  syncActiveSpecKeyOverlay,
  type TransactionAfterCommitHandler,
  type TransactionSnapshot,
  type TransactionSpecContext,
  withHistoryTextInsertIntent,
} from './owner-store';
import { profileCoreDuration } from './profiling';
import { MAIN_ROOT_KEY, toInternalRoot, toPublicRoot } from './public-root';
import {
  applyRecordOps,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordOps,
  recordOpsBetween,
  type RecordStore,
} from './record-store';
import { changedRootsOf } from './root-ownership';
import { landAfterRemovedHolder } from './selection-protocol';
import type { SettledCaret, SettledSelection } from './set-root';
import { canPromoteInheritedSnapshotIndex } from './snapshot-index';
import {
  emitAnyEditorEffect,
  getOwnStateValue,
  reconcileStagedSharedFields,
  setStateValueByKey,
  stageSharedFieldWrite,
} from './state-field-runtime';
import {
  getStateFieldIdentityMap,
  getStateFieldMap,
  resolveStateFieldInitial,
} from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import { getTransactionSpecHost } from './state-hosts';
import { mapEffect } from './transaction-values';
import {
  projectedRootDirectory,
  transactionRootDirectory,
} from './unique-directory';
import { withoutUpdateTagContext } from './update-context';
import {
  areEditorJsonValuesEqual,
  snapshotEditorJsonValue,
} from './value-codec';
import {
  type CaretState,
  type CarriedCarets,
  carryCarets,
  currentPlacement,
  getCommittedCarets,
  landCarets,
  placeInDraft,
  withoutPlacement,
} from './view-carets';

export type TransactionSpecHost = Readonly<{
  applyDocumentChange: (
    editor: Editor,
    change: DocumentChange,
    options?: ApplyDocumentChangeOptions,
    facts?: ChangeFacts
  ) => void;
  applyDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
  applyTransactionSpecDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
  createEditorDocumentChangeBuilder: (
    editor: Editor,
    value: JsonEditorValue,
    options?: Readonly<{
      validation?: 'configuration-publication' | 'incremental';
      view?: boolean;
    }>
  ) => ChangeDraft;
  createEditorDocumentValue: <V extends Value>(input: {
    editor: Editor;
    fields: ReadonlyMap<string, EditorStateField<any>>;
    meta: Record<string, unknown> | undefined;
    records: RecordStore;
    roots: Readonly<Record<string, readonly Descendant[]>>;
  }) => EditorDocumentValue<V>;
  getChangeValue: (
    roots: Readonly<Record<string, readonly Descendant[]>>,
    records: RecordStore
  ) => JsonEditorValue;
  getCurrentCaret: (editor: Editor) => SettledCaret;
  getCurrentSelection: (editor: Editor) => SettledSelection;
  getCurrentSelectionRoot: (editor: Editor) => string;
  getEditorDocumentRoots: (
    editor: Editor
  ) => Readonly<Record<string, readonly Descendant[]>>;
  getReadProjectionLane: (editor: Editor) => ProjectionLane;
  getSnapshot: (editor: Editor) => EditorSnapshot;
  getUpdateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorUpdateTransaction<V, TPlugins>;
  keepSpecTypedMarks: (
    context: TransactionSpecContext,
    spec: TransactionSpec
  ) => void;
  landSpecTypedMarks: (editor: Editor, spec: TransactionSpec) => void;
  retainTransactionSnapshotIndex: (
    editor: Editor,
    transactionSnapshot: TransactionSnapshot,
    root: string
  ) => SnapshotIndex;
  setCurrentCaret: (editor: Editor, caret: SettledCaret) => void;
  setCurrentSelection: (
    editor: Editor,
    selection: Selection,
    root?: string
  ) => void;
  syncImplicitTargetToCurrentSelection: (editor: Editor) => void;
}>;

const TRANSACTION_SPEC_KEY_OVERLAYS = new WeakMap<
  TransactionSpec,
  SpecNodeKeyOverlay
>();

const TRANSACTION_SPEC_SESSION_RECORDS = new WeakMap<
  TransactionSpec,
  RecordOps
>();

const TRANSACTION_SPEC_HAS_DIRTY_STATE = new WeakSet<TransactionSpec>();

/**
 * Returns whether a built `TransactionSpec` carries any document, selection,
 * effect, tag, annotation, state, or session-record mutation.
 *
 * @internal
 */
export const hasTransactionSpecMutation = (spec: TransactionSpec): boolean => {
  const resolved = resolveTransactionSpec(spec);

  return (
    !resolved.changes.empty ||
    resolved.effects.length > 0 ||
    resolved.selection !== undefined ||
    resolved.tags.length > 0 ||
    resolved.annotations.length > 0 ||
    TRANSACTION_SPEC_SESSION_RECORDS.has(resolved) ||
    TRANSACTION_SPEC_HAS_DIRTY_STATE.has(resolved) ||
    TRANSACTION_SPEC_DOCUMENT_STATES.has(resolved) ||
    TRANSACTION_SPEC_CONTENT_SLICE_ROOTS.has(resolved) ||
    TRANSACTION_SPEC_DELETED_ROOTS.has(resolved) ||
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.has(resolved) ||
    TRANSACTION_SPEC_STAGED_SPECULATIVE.has(resolved) ||
    TRANSACTION_SPEC_STAGED_SHARED_KEYS.has(resolved)
  );
};

const PLACING = new WeakSet<TransactionSpecContext>();

export const setDraftCaret = (editor: Editor, caret: CaretState) => {
  const context = getDefined(getTransactionSpecContext(editor));

  context.caret = caret;
  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

const PLACING_SPECS = new WeakSet<TransactionSpec>();

let countingEditors = 0;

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

const countPlacement = (editor: Editor) => {
  if (countingEditors === 0) return;

  const store = peekOwnerStore(editor);

  if (store?.draft.placements !== undefined) store.draft.placements += 1;
};

/**
 * Builds a spec whose placements count only once it applies, so a spec draft
 * that is never applied placed nothing.
 */
const countingSpecPlacements = <T extends false | TransactionSpec>(
  editor: Editor,
  build: () => T
): T => {
  if (countingEditors === 0) return build();

  const store = peekOwnerStore(editor);
  const before = store?.draft.placements;

  if (!store || before === undefined) return build();
  try {
    const spec = build();

    if (spec && store.draft.placements !== before) PLACING_SPECS.add(spec);

    return spec;
  } finally {
    store.draft.placements = before;
  }
};

export const markSelectionPlaced = (context: TransactionSpecContext) => {
  context.selectionWritten = true;
  context.strandedCaret = undefined;
};

export const placeSelection = <T>(editor: Editor, write: () => T): T => {
  countPlacement(editor);

  const context = getTransactionSpecContext(editor);

  if (!context || PLACING.has(context)) return write();

  flushDeferredSpecBookmarks(context);
  const before = context.caret;
  let result: T;

  PLACING.add(context);
  try {
    result = write();
  } finally {
    PLACING.delete(context);
  }
  markSelectionPlaced(context);

  const placed = placeInDraft(editor, before, context.caret, () =>
    getEditorDocumentValue(editor)
  );

  if (placed) setDraftCaret(editor, placed);

  return result;
};

const LAZY_TRANSACTION_SPEC_RESOLVERS = new WeakMap<
  object,
  () => TransactionSpec | false
>();

/**
 * Register a lazy materializer for a probe-only transaction spec sentinel.
 *
 * @internal
 */
export const registerLazyTransactionSpecResolver = (
  sentinel: object,
  resolve: () => TransactionSpec | false
) => {
  LAZY_TRANSACTION_SPEC_RESOLVERS.set(sentinel, resolve);
};

const resolveTransactionSpec = (spec: TransactionSpec): TransactionSpec => {
  const resolve = LAZY_TRANSACTION_SPEC_RESOLVERS.get(spec);

  if (!resolve) return spec;

  const resolved = resolve();

  if (resolved === false) {
    throw new Error('Invalid transaction spec.');
  }

  return resolved;
};

const TRANSACTION_SPEC_BASE = new WeakMap<
  TransactionSpec,
  Readonly<{
    context?: object;
    draftEpoch: number;
    editor: Editor;
    groupingIntent?: HistoryGroupingIntent | null;
    revision: number;
    updateIds?: readonly object[];
    viewDocument?: EditorDocumentValue;
  }>
>();

const TRANSACTION_SPEC_PARENT = new WeakMap<TransactionSpec, TransactionSpec>();

const TRANSACTION_SPEC_DOCUMENT_STATES = new WeakMap<
  TransactionSpec,
  Record<string, unknown> | undefined
>();

const TRANSACTION_SPEC_CONTENT_SLICE_ROOTS = new WeakMap<
  TransactionSpec,
  readonly string[]
>();

const TRANSACTION_SPEC_DELETED_ROOTS = new WeakMap<
  TransactionSpec,
  readonly string[]
>();

const TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS = new WeakMap<
  TransactionSpec,
  readonly TransactionAfterCommitHandler[]
>();
const TRANSACTION_SPEC_STAGED_SPECULATIVE = new WeakMap<
  TransactionSpec,
  readonly unknown[]
>();

const TRANSACTION_SPEC_LANDINGS = new WeakMap<
  TransactionSpec,
  Readonly<{ root: string; span: DraftSpan }>
>();

const APPLIED_SPEC_LANDINGS = new WeakMap<TransactionSpec, DraftTrack>();

const TRANSACTION_SPEC_CARETS = new WeakMap<TransactionSpec, CarriedCarets>();
const TRANSACTION_SPEC_STAGED_SHARED_KEYS = new WeakMap<
  TransactionSpec,
  ReadonlySet<string>
>();

/** @internal */
export const getAppliedSpecLanding = (spec: TransactionSpec) =>
  APPLIED_SPEC_LANDINGS.get(spec);

/** @internal */
export const getTransactionLanding = (editor: Editor) =>
  getTransactionSpecContext(editor)?.lastSpecLanding;

export const trackLandedRange = (editor: Editor, range: Range) => {
  const snapshot = getDefined(getTransactionSnapshot(editor));
  const root = range.anchor.root ?? MAIN_ROOT_KEY;
  const index = snapshot.builder.getIndex(root);
  const schema = getEditorSchema(editor);
  // An edge inside a void tracks the void's outer edge, so the landing holds
  // the whole void with its text, even after a later step rewrites it.
  const edgeOf = (point: Point, side: 'from' | 'to') => {
    const atVoid = PathApi.ancestors(point.path).find((at) => {
      const node = index.find(at) as Descendant | undefined;

      return !!node && schema.isVoid(node);
    });

    return atVoid ? index.nodeRange(atVoid)[side] : index.positionAt(point);
  };

  return trackDraftSpans(snapshot, snapshot.builder, root, [
    { from: edgeOf(range.anchor, 'from'), to: edgeOf(range.focus, 'to') },
  ]);
};

export const recordSpecLanding = (
  spec: TransactionSpec,
  track?: DraftTrack
) => {
  const [span] = (track && settleDraftTrack(track)) ?? [];

  if (track && span) {
    TRANSACTION_SPEC_LANDINGS.set(spec, { root: track.root, span });
  }
};

/** Attach one observer to a prepared transaction without changing its contents. */
export const attachTransactionSpecAfterCommit = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  spec: TransactionSpec,
  handler: EditorCommitHandler<Editor<V, TPlugins>>
) => {
  const resolvedSpec = resolveTransactionSpec(spec);
  const editor = TRANSACTION_SPEC_BASE.get(resolvedSpec)?.editor as
    | Editor<V, TPlugins>
    | undefined;

  if (!editor) {
    throw new Error('Transaction spec is missing its opaque base.');
  }
  assertTransactionSpecBase(editor, resolvedSpec);
  const previous =
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(resolvedSpec) ?? [];

  TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(
    resolvedSpec,
    Object.freeze([
      ...previous,
      {
        handler: handler as EditorCommitHandler<Editor>,
        kind: 'commit',
        root: getCurrentChildrenRoot(editor),
      },
    ])
  );

  return spec;
};

/** @internal */
export const afterActiveTransactionEnds = (
  editor: Editor,
  ended: () => void,
  options: Readonly<{ beforeListeners?: boolean }> = {}
) => {
  const snapshot = getTransactionSnapshot(getEditorRuntimeOwner(editor));

  if (!snapshot) return false;

  snapshot.afterCommitHandlers.push({
    beforeListeners: options.beforeListeners === true,
    ended,
    kind: 'ended',
  });

  return true;
};

/** @internal */
export const getActiveTransactionEndedHandlers = (
  editor: Editor
): ReadonlyArray<() => void> => {
  const snapshot = getTransactionSnapshot(getEditorRuntimeOwner(editor));

  if (!snapshot) return [];

  const handlers: Array<() => void> = [];

  for (const entry of snapshot.afterCommitHandlers) {
    if (entry.kind === 'ended') handlers.push(entry.ended);
  }

  return handlers;
};

const PREPARED_TRANSACTION_SPECS = new WeakMap<
  TransactionSpec,
  Readonly<{
    deferValidation: boolean;
    discardedNodeKeys: ReadonlySet<NodeKey>;
    document: object;
    reboundNodeKeys: ReadonlySet<NodeKey> | 'all' | null;
    rootIndexes?: ReadonlyMap<string, PreparedSpecRootIndex>;
    selectionAssociation?: ApplyDocumentChangeOptions['selectionAssociation'];
  }>
>();

const mergeReboundNodeKeys = (
  snapshot: TransactionSnapshot,
  incoming: ReadonlySet<NodeKey> | 'all' | null | undefined
) => {
  if (!incoming) return;
  if (incoming === 'all' || snapshot.reboundNodeKeys === 'all') {
    snapshot.reboundNodeKeys = 'all';

    return;
  }
  if (incoming.size === 0) return;
  let target = snapshot.reboundNodeKeys;

  if (!target) {
    target = new Set<NodeKey>();
    snapshot.reboundNodeKeys = target;
  }

  for (const key of incoming) target.add(key);
};

/**
 * Whether writes currently target an immutable detached spec.
 *
 * @internal
 */
export const isBuildingTransactionSpec = (editor: Editor) =>
  getTransactionSpecContext(editor)?.kind === 'spec';

export const createTransactionSpecContext = (
  editor: Editor,
  options: Readonly<{ allowTxOnly?: boolean; deferValidation?: boolean }> = {}
) => {
  const parent = getTransactionSpecContext(editor);

  if (parent) flushDeferredSpecBookmarks(parent);
  const parentSnapshot = getTransactionSnapshot(editor);
  const activeChildrenRoot = getEditorChildrenRoot(editor);
  const activeUpdateRoot = getActiveUpdateRoot(editor);
  const anchorValue = getEditorDocumentValue(editor);
  const baseViewDocument = parent
    ? parent.baseViewDocument
    : getReadProjection(editor);
  const baseViewProjectionLane = parent
    ? parent.baseViewProjectionLane
    : baseViewDocument
      ? getTransactionSpecHost().getReadProjectionLane(editor)
      : undefined;

  if (!parent && baseViewDocument) {
    getEditorSchema(editor).ensureDocumentBaseline(baseViewDocument);
  }
  const roots = getTransactionSpecHost().getEditorDocumentRoots(editor);
  const selection = getTransactionSpecHost().getCurrentSelection(editor);
  const caret: CaretState = {
    ...(parent?.caret ?? getCommittedCarets(getEditorRuntimeOwner(editor))),
    ...getTransactionSpecHost().getCurrentCaret(editor),
  };
  const currentChildrenRoot = getCurrentChildrenRoot(editor);
  const baseRuntimeIndexes = new Map<string, () => SnapshotIndex>();

  if (parentSnapshot) {
    for (const root of Object.keys(roots)) {
      baseRuntimeIndexes.set(root, () =>
        getTransactionSpecHost().retainTransactionSnapshotIndex(
          editor,
          parentSnapshot,
          root
        )
      );
    }
  } else {
    const baseSnapshot = getTransactionSpecHost().getSnapshot(editor);

    for (const [root, cached] of peekOwnerStore(editor)?.snapshotCache ?? []) {
      if (rootNodesOf(cached, 'children') === rootNodesOf(roots, root)) {
        baseRuntimeIndexes.set(root, () => cached.index);
      }
    }
    baseRuntimeIndexes.set(currentChildrenRoot, () => baseSnapshot.index);
  }
  const records =
    !parent && baseViewDocument
      ? getValueRecords(baseViewDocument)
      : getEditorDocumentRecords(editor);
  const initialDocumentState =
    !parent && baseViewDocument
      ? copyDocumentState(baseViewDocument.meta)
      : copyDocumentState(getDocumentState(editor));
  const sessionRecords = getEditorSessionRecords(editor);
  const source =
    parentSnapshot?.builder ??
    getTransactionSpecHost().createEditorDocumentChangeBuilder(
      editor,
      getTransactionSpecHost().getChangeValue(roots, records)
    );
  const deferValidation = !!parentSnapshot || options.deferValidation === true;
  const builder = deferValidation
    ? source.fork({ validation: 'defer-to-parent' })
    : source;
  const token = { active: true };
  const snapshot: TransactionSnapshot = {
    activeChange: {
      get change() {
        return snapshot.builder.change;
      },
    },
    afterCommitHandlers: [],
    annotations: new Map(),
    baseRuntimeIndexes,
    baseSnapshots: new Map(),
    builder,
    childrenRoot: getCurrentChildrenRoot(editor),
    contentSliceRoots: new Set(parentSnapshot?.contentSliceRoots),
    deletedRoots: new Set(),
    dirtyStateKeys: new Set(),
    documentState: copyDocumentState(initialDocumentState),
    discardedNodeKeys: new Set(),
    scopedAnchors: new Set(),
    effects: [],
    pluginReconfigurations: new Map(),
    implicitTarget: parentSnapshot?.implicitTargetResolved
      ? cloneValue(parentSnapshot.implicitTarget)
      : null,
    frameSelection: parentSnapshot?.frameSelection ?? null,
    implicitTargetFrame: parentSnapshot?.implicitTargetFrame ?? null,
    implicitTargetResolved: parentSnapshot?.implicitTargetResolved ?? false,
    previousSnapshot: null,
    previousVersion: getSnapshotVersion(editor),
    protectedInlineSpacerPaths: new Map(
      parentSnapshot?.protectedInlineSpacerPaths
    ),
    reason: null,
    reservedRoots: parentSnapshot?.reservedRoots ?? NO_RESERVED_ROOTS,
    selectionInDroppedRoot: parentSnapshot?.selectionInDroppedRoot ?? false,
    slotForks: parentSnapshot ? [...parentSnapshot.slotForks] : [],
    records,
    rootDirectory: {
      initial: parentSnapshot
        ? () =>
            transactionRootDirectory(
              getEditorRuntimeOwner(editor),
              parentSnapshot
            )
        : baseViewDocument
          ? () =>
              projectedRootDirectory(
                getEditorRuntimeOwner(editor),
                baseViewDocument
              )
          : () => peekOwnerStore(editor)?.rootDirectory,
    },
    rootIndexes: new Map(),
    roots,
    runtimeIndexRollbacks: new Map(),
    selection,
    selectionRoot: caret.root,
    sessionRecords,
    sessionRecordsBefore: sessionRecords,
    sessionRecordsChanged: false,
    skipCorrections: true,
    stagedSharedFields: new Map(),
    tags: new Set(),
    transactionChangeObservers: new Set(),
    token,
  };
  const context: TransactionSpecContext = {
    ...(activeChildrenRoot ? { activeChildrenRoot } : {}),
    ...(activeUpdateRoot ? { activeUpdateRoot } : {}),
    ...(baseViewDocument ? { baseViewDocument } : {}),
    ...(baseViewProjectionLane ? { baseViewProjectionLane } : {}),
    baseDraftEpoch: parent?.draftEpoch ?? 0,
    baseRevision: getMutationVersion(editor),
    changed: false,
    currentChildrenRoot,
    deferValidation,
    depth: 1,
    documentState: copyDocumentState(initialDocumentState),
    draftEpoch: parent?.draftEpoch ?? 0,
    baseCaret: caret,
    caret,
    ...(options.allowTxOnly ? { allowTxOnly: true } : {}),
    exitAnchorScope: NOOP_ANCHOR_SCOPE_EXIT,
    id: {},
    kind: 'spec',
    mutationVersion: getMutationVersion(editor),
    ...(parent ? { parentId: parent.id } : {}),
    placement: currentPlacement(editor),
    selectionWritten: false,
    snapshot,
    specKeyOverlay: createSpecNodeKeyOverlay(parent?.specKeyOverlay ?? null),
  };
  const owner = getEditorRuntimeOwner(editor);
  const contexts = getOwnerStore(owner).draft.specContexts;

  contexts.push(context);
  syncActiveSpecKeyOverlay(owner);
  try {
    context.exitAnchorScope = enterAnchorScope(owner, anchorValue);
  } catch (error) {
    contexts.pop();
    syncActiveSpecKeyOverlay(owner);
    throw error;
  }

  return context;
};

export const disposeTransactionSpecContext = (
  editor: Editor,
  context: TransactionSpecContext,
  options?: Readonly<{ takeDraftAnchors?: boolean }>
): AnchorScope | undefined => {
  const owner = getEditorRuntimeOwner(editor);

  closeScopedTransactionAnchors(context.snapshot);
  dropDeferredNodeKeys(owner, context.id);
  const contexts = peekOwnerStore(owner)?.draft.specContexts;

  if (contexts?.at(-1) !== context) {
    throw new Error('Transaction spec contexts must close in stack order.');
  }

  let survivingDraftAnchors: AnchorScope | undefined;

  if (options?.takeDraftAnchors && context.exitAnchorScope.takeSurviving) {
    survivingDraftAnchors = context.exitAnchorScope.takeSurviving();
  } else {
    context.exitAnchorScope();
  }
  contexts.pop();
  if (contexts.length === 0) {
    syncActiveSpecKeyOverlay(owner);
    // An update drains once it has published, at the end of its transaction.
    if (context.kind !== 'update') drainAfterOpenDrafts(owner);
  } else {
    syncActiveSpecKeyOverlay(owner);
  }

  return survivingDraftAnchors;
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

const assertTransactionSpecBase = (editor: Editor, spec: TransactionSpec) => {
  if (
    spec.kind !== 'transaction' ||
    !(spec.changes instanceof DocumentChange)
  ) {
    throw new Error('Invalid transaction spec.');
  }

  const base = TRANSACTION_SPEC_BASE.get(spec);

  if (!base) {
    throw new Error('Transaction spec is missing its opaque base.');
  }
  const owner = getEditorRuntimeOwner(editor);

  if (base.editor !== owner) {
    throw new Error('Cannot apply a transaction spec to a different editor.');
  }
  const context = getTransactionSpecContext(owner);
  const validContext =
    base.context === context?.id ||
    (context?.kind === 'update' && base.context === undefined);

  const currentViewDocument =
    peekOwnerStore(owner)?.draft.specContexts[0]?.baseViewDocument ??
    getReadProjection(owner);

  if (
    (!validContext && (base.context !== undefined || context !== undefined)) ||
    base.viewDocument !== currentViewDocument
  ) {
    throw new Error('Cannot apply a transaction spec outside its base state.');
  }
  if (base.revision !== getMutationVersion(editor)) {
    throw new Error('Cannot apply a stale transaction spec.');
  }
};

/**
 * Publish the canonical representation of the active draft, validating unless
 * `options.validate` is `false`.
 *
 * @internal
 */
export const finalizeTransactionRepresentation = (
  editor: Editor,
  options: Readonly<{ validate?: boolean }> = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('Missing transaction draft for canonical construction.');
  }

  const step = profileCoreDuration('transaction-finalize-representation', () =>
    snapshot.builder.finalize(undefined, options)
  );

  if (step) {
    getTransactionSpecHost().applyTransactionSpecDocumentChangeStep(
      editor,
      step,
      {
        selectionMapping: 'representation',
      }
    );
  }

  return step;
};

const EMPTY_ORPHANED_ROOTS: readonly string[] = Object.freeze([]);

const hasNamedRootKey = (roots: Record<string, unknown>): boolean => {
  for (const key in roots) {
    if (Object.hasOwn(roots, key) && key !== MAIN_ROOT_KEY) {
      return true;
    }
  }

  return false;
};

export const getPendingOrphanedRoots = (editor: Editor): readonly string[] => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return EMPTY_ORPHANED_ROOTS;

  const { builder, roots } = snapshot;
  const after = builder.value as EditorDocumentValue;

  if (
    snapshot.contentSliceRoots.size === 0 &&
    after.roots === undefined &&
    !hasNamedRootKey(roots)
  ) {
    return EMPTY_ORPHANED_ROOTS;
  }

  const schema: InternalEditorSchemaApi = getEditorSchema(editor);
  const existsAfter = (root: string) =>
    root === MAIN_ROOT_KEY || Object.hasOwn(after.roots ?? {}, root);

  return schema.getOrphanedElementOwnedRoots({
    after: (root) => (existsAfter(root) ? builder.getIndex(root) : null),
    afterRoots: () => [MAIN_ROOT_KEY, ...Object.keys(after.roots ?? {})],
    before: (root) =>
      Object.hasOwn(roots, root)
        ? (lazyRootOf(roots, root) ?? DocumentIndex.fromLazyValue(roots[root]))
        : null,
    beforeRoots: () => Object.keys(roots),
    changedRoots: changedRootsOf(builder.change),
    tracked: snapshot.contentSliceRoots,
  });
};

export const dropOrphanedRoots = (
  editor: Editor,
  options: ApplyDocumentChangeOptions = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;
  const { builder, roots } = snapshot;
  const after = builder.value as EditorDocumentValue;
  const orphaned = getPendingOrphanedRoots(editor);
  const caret = getTransactionSpecContext(editor)?.caret;
  const landed =
    caret?.selection && orphaned.includes(caret.root)
      ? landAfterRemovedHolder(
          editor,
          caret,
          builder.change,
          getTransactionSpecHost().getChangeValue(
            roots,
            snapshot.records
          ) as EditorDocumentValue,
          after
        )
      : null;

  for (const root of orphaned) {
    getTransactionSpecHost().applyDocumentChangeStep(
      editor,
      builder.deleteRoot(root),
      options
    );
    snapshot.contentSliceRoots.delete(root);

    if (getTransactionSpecHost().getCurrentSelectionRoot(editor) === root) {
      getTransactionSpecHost().setCurrentSelection(editor, null, MAIN_ROOT_KEY);
    }
  }
  if (landed?.selection) {
    getTransactionSpecHost().setCurrentCaret(editor, landed);
  }

  return orphaned.length > 0;
};

export const validateContentSliceRoots = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || snapshot.contentSliceRoots.size === 0) return;
  const schema = getEditorSchema(editor);
  const value = snapshot.builder.value as EditorDocumentValue;

  for (const root of snapshot.contentSliceRoots) {
    schema.assertContentRoot(value, root);
  }
};

export const finalizeWithoutOrphanedRoots = (editor: Editor) => {
  dropOrphanedRoots(editor);
  validateContentSliceRoots(editor);
  finalizeTransactionRepresentation(editor);
  if (dropOrphanedRoots(editor)) finalizeTransactionRepresentation(editor);
};

const hasDocumentStateChanged = (
  editor: Editor,
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (before === after) return false;

  const fields = getStateFieldMap(editor);
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);

  for (const key of keys) {
    const hadBefore = before !== undefined && Object.hasOwn(before, key);
    const hasAfter = after !== undefined && Object.hasOwn(after, key);

    if (hadBefore !== hasAfter) return true;
    if (!hadBefore) continue;

    const left = before[key];
    const right = after?.[key];
    const field = fields.get(key);

    if (field) {
      if (!stateFieldValuesEqual(field, left, right)) return true;
    } else if (!areLiveValuesEqual(left, right)) {
      return true;
    }
  }

  return false;
};

const finalizeTransactionSpecContext = (
  editor: Editor,
  context: TransactionSpecContext
): TransactionSpec => {
  const { snapshot } = context;
  const stagedSharedKeys =
    snapshot.stagedSharedFields.size > 0 && !snapshot.tags.has('collaboration')
      ? new Set(snapshot.stagedSharedFields.keys())
      : undefined;

  reconcileStagedSharedFields(editor, snapshot, {
    notifyTransactionListeners: false,
  });
  finalizeTransactionRepresentation(editor);

  if (snapshot.pluginReconfigurations.size > 0) {
    throw new Error('Transaction specs cannot reconfigure editor plugins.');
  }

  const stateChanged = hasDocumentStateChanged(
    editor,
    snapshot.documentState,
    getDocumentState(editor)
  );

  if (
    stateChanged &&
    snapshot.effects.length === 0 &&
    snapshot.reason !== 'replace'
  ) {
    throw new Error(
      'Transaction spec state changes must be represented by typed effects.'
    );
  }

  const selectionAfter = getTransactionSpecHost().getCurrentSelection(editor);
  const selectionAfterRoot =
    getTransactionSpecHost().getCurrentSelectionRoot(editor);
  const selectionChanged =
    context.selectionWritten ||
    selectionAfterRoot !== snapshot.selectionRoot ||
    !areEditorJsonValuesEqual(selectionAfter, snapshot.selection);
  const changes = snapshot.builder.change;
  const spec = Object.freeze({
    annotations: Object.freeze(
      [...snapshot.annotations.values()].map((entry) =>
        Object.freeze({
          type: entry.type,
          value: cloneFrozen(entry.value),
        })
      )
    ),
    changes,
    effects: Object.freeze([...snapshot.effects]),
    kind: 'transaction' as const,
    ...(selectionChanged
      ? {
          selection: Object.freeze({
            ...(toPublicRoot(selectionAfterRoot)
              ? { root: toPublicRoot(selectionAfterRoot) }
              : {}),
            value: snapshotEditorJsonValue(selectionAfter, 'Editor value'),
          }),
        }
      : {}),
    tags: Object.freeze([...snapshot.tags]),
  }) as TransactionSpec;

  const originUpdateIds = new Set<object>([context.id]);
  const outerUpdateId = getActiveEditorUpdateId(editor);

  if (outerUpdateId) originUpdateIds.add(outerUpdateId);
  if (snapshot.appliedUpdateIds) {
    for (const id of snapshot.appliedUpdateIds) originUpdateIds.add(id);
  }

  if (snapshot.sessionRecordsChanged) {
    const sessionOps = recordOpsBetween(
      snapshot.sessionRecordsBefore,
      snapshot.sessionRecords
    );

    if (sessionOps.size > 0) {
      TRANSACTION_SPEC_SESSION_RECORDS.set(spec, sessionOps);
    }
  }

  TRANSACTION_SPEC_BASE.set(spec, {
    ...(context.parentId ? { context: context.parentId } : {}),
    draftEpoch: context.baseDraftEpoch,
    editor: getEditorRuntimeOwner(editor),
    ...(snapshot.groupingIntent !== undefined
      ? { groupingIntent: snapshot.groupingIntent }
      : {}),
    revision: context.baseRevision,
    updateIds: Object.freeze([...originUpdateIds]),
    ...(context.baseViewDocument
      ? { viewDocument: context.baseViewDocument }
      : {}),
  });
  if (snapshot.reason === 'replace') {
    TRANSACTION_SPEC_DOCUMENT_STATES.set(
      spec,
      copyDocumentState(getDocumentState(editor))
    );
  }
  if (snapshot.contentSliceRoots.size > 0) {
    TRANSACTION_SPEC_CONTENT_SLICE_ROOTS.set(
      spec,
      Object.freeze([...snapshot.contentSliceRoots])
    );
  }
  if (snapshot.deletedRoots.size > 0) {
    TRANSACTION_SPEC_DELETED_ROOTS.set(
      spec,
      Object.freeze([...snapshot.deletedRoots])
    );
  }
  if (snapshot.afterCommitHandlers.length > 0) {
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(
      spec,
      Object.freeze([...snapshot.afterCommitHandlers])
    );
  }
  if (
    snapshot.stagedSpeculativeActions &&
    snapshot.stagedSpeculativeActions.length > 0
  ) {
    TRANSACTION_SPEC_STAGED_SPECULATIVE.set(
      spec,
      Object.freeze([...snapshot.stagedSpeculativeActions])
    );
  }
  if (stagedSharedKeys) {
    TRANSACTION_SPEC_STAGED_SHARED_KEYS.set(spec, stagedSharedKeys);
  }
  let preparedRootIndexes: Map<string, PreparedSpecRootIndex> | undefined;

  if (snapshot.rootIndexes.size > 0 && snapshot.specRootIndexBases) {
    const owner = getEditorRuntimeOwner(editor);
    const lane: ProjectionLane = isInCommandFrame(owner)
      ? 'proposed'
      : 'stored';

    for (const [root, index] of snapshot.rootIndexes) {
      const before = snapshot.specRootIndexBases.get(root);
      const after = !changes.deleteRoots.has(root)
        ? snapshot.builder.getIndex(root)
        : undefined;

      if (
        !before ||
        !after ||
        !canPromoteInheritedSnapshotIndex(index, after, lane)
      ) {
        continue;
      }
      preparedRootIndexes ??= new Map();
      preparedRootIndexes.set(
        root,
        Object.freeze({ after, before, index, lane })
      );
    }
  }

  PREPARED_TRANSACTION_SPECS.set(
    spec,
    Object.freeze({
      deferValidation: context.deferValidation,
      discardedNodeKeys: new Set(snapshot.discardedNodeKeys),
      document: snapshot.builder.prepare(changes, { classify: false }),
      reboundNodeKeys:
        snapshot.reboundNodeKeys === 'all'
          ? 'all'
          : snapshot.reboundNodeKeys && snapshot.reboundNodeKeys.size > 0
            ? new Set(snapshot.reboundNodeKeys)
            : null,
      ...(preparedRootIndexes ? { rootIndexes: preparedRootIndexes } : {}),
      ...(context.deferredSpecAssociation
        ? { selectionAssociation: context.deferredSpecAssociation }
        : {}),
    })
  );
  if (snapshot.dirtyStateKeys.size > 0) {
    TRANSACTION_SPEC_HAS_DIRTY_STATE.add(spec);
  }
  if (
    context.specKeyOverlay &&
    (context.specKeyOverlay.stored.size > 0 ||
      context.specKeyOverlay.projected.size > 0)
  ) {
    TRANSACTION_SPEC_KEY_OVERLAYS.set(spec, context.specKeyOverlay);
  }
  const carried = carryCarets(editor, context.baseCaret, context.caret);

  if (carried) TRANSACTION_SPEC_CARETS.set(spec, carried);
  getTransactionSpecHost().keepSpecTypedMarks(context, spec);
  recordSpecLanding(spec, context.lastSpecLanding);

  return spec;
};

/**
 * Whether a value is an opaque spec minted by this runtime.
 *
 * @internal
 */
export const isTransactionSpec = (value: unknown): value is TransactionSpec =>
  typeof value === 'object' &&
  value !== null &&
  (TRANSACTION_SPEC_BASE.has(value as TransactionSpec) ||
    LAZY_TRANSACTION_SPEC_RESOLVERS.has(value));

/**
 * Materialize one detached spec as the full persisted document.
 *
 * @internal
 */
export const applyTransactionSpecToDocument = (
  editor: Editor,
  spec: TransactionSpec,
  value: EditorDocumentValue
): EditorDocumentValue => {
  const resolvedSpec = resolveTransactionSpec(spec);
  const document = resolvedSpec.changes.apply(value);

  if (!TRANSACTION_SPEC_DOCUMENT_STATES.has(resolvedSpec)) return document;

  return getTransactionSpecHost().createEditorDocumentValue({
    editor,
    fields: getStateFieldIdentityMap(editor),
    meta: TRANSACTION_SPEC_DOCUMENT_STATES.get(resolvedSpec),
    records: getValueRecords(document),
    roots: rootsOfValue(document),
  });
};

const applyPreparedTransactionSpecChange = (
  editor: Editor,
  spec: TransactionSpec,
  options: ApplyDocumentChangeOptions
) => {
  const prepared = PREPARED_TRANSACTION_SPECS.get(spec);
  const snapshot = getTransactionSnapshot(editor);
  const context = getTransactionSpecContext(editor);
  const base = TRANSACTION_SPEC_BASE.get(spec);

  if (
    !prepared ||
    !snapshot ||
    !context ||
    !base ||
    base.draftEpoch !== context.draftEpoch
  ) {
    return false;
  }

  const step = profileCoreDuration('transaction-spec-adopt', () =>
    snapshot.builder.adopt(prepared.document)
  );

  if (!step) return false;

  if (prepared.deferValidation) snapshot.builder.requireValidation();
  mergeReboundNodeKeys(snapshot, prepared.reboundNodeKeys);

  const hadOuterDiscarded = snapshot.discardedNodeKeys.size > 0;

  for (const nodeKey of prepared.discardedNodeKeys) {
    snapshot.discardedNodeKeys.add(nodeKey);
  }

  getTransactionSpecHost().applyTransactionSpecDocumentChangeStep(
    editor,
    step,
    !hadOuterDiscarded && prepared.rootIndexes
      ? { ...options, preparedRootIndexes: prepared.rootIndexes }
      : options
  );

  return true;
};

const applyTransactionSpecContents = <V extends Value>(
  editor: Editor<V>,
  spec: TransactionSpec
) => {
  const keyOverlay = TRANSACTION_SPEC_KEY_OVERLAYS.get(spec);

  if (keyOverlay) {
    const owner = getEditorRuntimeOwner(editor);
    const activeContext = getTransactionSpecContext(owner);

    if (activeContext && !activeContext.specKeyOverlay) {
      activeContext.specKeyOverlay = createSpecNodeKeyOverlay();
      syncActiveSpecKeyOverlay(owner);
    }
    promoteSpecNodeKeyOverlay(owner, keyOverlay);
  }

  const landing = TRANSACTION_SPEC_LANDINGS.get(spec);
  const carried = TRANSACTION_SPEC_CARETS.get(spec);
  const selectionAssociation =
    PREPARED_TRANSACTION_SPECS.get(spec)?.selectionAssociation;
  const options = {
    ...(carried ? { carried } : {}),
    ...(selectionAssociation ? { selectionAssociation } : {}),
    ...(spec.selection
      ? {
          selection: {
            root: toInternalRoot(spec.selection.root),
            value: spec.selection.value,
          },
        }
      : {}),
    ...(landing
      ? {
          beforeListeners: () => {
            const snapshot = getDefined(getTransactionSnapshot(editor));
            const track = trackDraftSpans(
              snapshot,
              snapshot.builder,
              landing.root,
              [landing.span]
            );
            const context = getTransactionSpecContext(editor);

            APPLIED_SPEC_LANDINGS.set(spec, track);
            if (context) context.lastSpecLanding = track;
          },
        }
      : {}),
  };

  const specRegisterSteps = getV4RecordSteps(spec.changes).filter(
    (step) => step.recordSet === V4_REGISTER_SET
  );
  const specRegisterKeys = new Set(specRegisterSteps.map((step) => step.id));
  const installedFields =
    specRegisterKeys.size > 0 ? getStateFieldMap(editor) : undefined;
  const preSpecSnapshot = getTransactionSnapshot(editor);
  const specStagedSharedKeys = TRANSACTION_SPEC_STAGED_SHARED_KEYS.get(spec);
  const absorbedSpecRegisterSteps = new Map<string, V4RecordStep>();

  if (
    preSpecSnapshot &&
    installedFields &&
    specStagedSharedKeys &&
    !preSpecSnapshot.tags.has('collaboration') &&
    !spec.tags.includes('collaboration')
  ) {
    const casRegisterKeys = new Set<string>();

    for (const step of specRegisterSteps) {
      if (
        (step.action === 'put' || step.action === 'drop') &&
        step.expectedWriteId !== undefined
      ) {
        casRegisterKeys.add(step.id);
      } else if (
        step.action === 'patch' &&
        step.expectedWriteIds !== undefined
      ) {
        casRegisterKeys.add(step.id);
      }
    }

    for (const step of specRegisterSteps) {
      if (!specStagedSharedKeys.has(step.id)) continue;

      const field = installedFields.get(step.id);

      if (!field || getStateFieldRuntime(field).collab !== 'shared') continue;
      if (!casRegisterKeys.has(step.id)) {
        absorbedSpecRegisterSteps.set(step.id, step);
      }
    }
  }

  const effectiveSpecChanges =
    absorbedSpecRegisterSteps.size > 0
      ? filterDocumentChangeRegisterKeys(
          spec.changes,
          (id) => !absorbedSpecRegisterSteps.has(id)
        )
      : spec.changes;
  const specBase = TRANSACTION_SPEC_BASE.get(spec);
  const applySpecChange = () => {
    if (!effectiveSpecChanges.empty) {
      if (
        effectiveSpecChanges !== spec.changes ||
        !applyPreparedTransactionSpecChange(editor, spec, options)
      ) {
        const prepared = PREPARED_TRANSACTION_SPECS.get(spec);
        const snapshot = prepared ? getTransactionSnapshot(editor) : undefined;

        if (prepared && snapshot) {
          if (prepared.deferValidation) snapshot.builder.requireValidation();
          mergeReboundNodeKeys(snapshot, prepared.reboundNodeKeys);
          for (const nodeKey of prepared.discardedNodeKeys) {
            snapshot.discardedNodeKeys.add(nodeKey);
          }
        }
        getTransactionSpecHost().applyDocumentChange(
          editor,
          effectiveSpecChanges,
          options
        );
      }
    } else if (spec.selection) {
      const activeContext = getTransactionSpecContext(editor);

      if (activeContext) flushDeferredSpecBookmarks(activeContext);
      getTransactionSpecHost().setCurrentSelection(
        editor,
        spec.selection.value,
        toInternalRoot(spec.selection.root)
      );
      getTransactionSpecHost().syncImplicitTargetToCurrentSelection(editor);
    }

    if (
      preSpecSnapshot &&
      installedFields &&
      absorbedSpecRegisterSteps.size > 0
    ) {
      const rawSharedVer = getRecordSetVersion(
        getValueRecords(preSpecSnapshot.builder.value),
        V4_REGISTER_SET
      );

      for (const [key, step] of absorbedSpecRegisterSteps) {
        const field = installedFields.get(key);

        if (!field || getStateFieldRuntime(field).collab !== 'shared') continue;

        const hasRaw = readRecord(rawSharedVer, key) !== undefined;

        if (step.action === 'drop') {
          stageSharedFieldWrite(
            editor,
            preSpecSnapshot,
            field,
            resolveStateFieldInitial(field),
            hasRaw ? { clearRegister: true } : undefined
          );
        } else if (step.action === 'put') {
          const decoded = getStateFieldRuntime(field).deserialize(
            step.record.value
          );

          if (decoded === undefined) {
            stageSharedFieldWrite(
              editor,
              preSpecSnapshot,
              field,
              resolveStateFieldInitial(field),
              hasRaw ? { clearRegister: true } : undefined
            );
          } else {
            stageSharedFieldWrite(
              editor,
              preSpecSnapshot,
              field,
              cloneFrozen(decoded),
              {
                replaceFromAbsent: !hasRaw,
                sourceWriteId: step.writeId,
              }
            );
          }
        }
      }
    }
  };

  // Applying a spec places nothing: it installs the placements it made.
  withoutPlacement(editor, () => {
    if (specBase?.groupingIntent?.kind === 'text-insert') {
      withHistoryTextInsertIntent(editor, applySpecChange);
    } else {
      applySpecChange();
    }
  });

  if (PLACING_SPECS.has(spec)) countPlacement(editor);

  const context = getTransactionSpecContext(editor);

  if (context && spec.selection) markSelectionPlaced(context);
  if (context && carried) {
    flushDeferredSpecBookmarks(context);
    setDraftCaret(editor, landCarets(editor, context.caret, carried));
  }
  getTransactionSpecHost().landSpecTypedMarks(editor, spec);

  if (TRANSACTION_SPEC_DOCUMENT_STATES.has(spec)) {
    const nextState = TRANSACTION_SPEC_DOCUMENT_STATES.get(spec);
    const previousState = getDocumentState(editor) ?? {};
    const next = nextState ?? {};

    for (const key of new Set([
      ...Object.keys(previousState),
      ...Object.keys(next),
    ])) {
      setStateValueByKey(editor, key, getOwnStateValue(next, key));
    }
    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) snapshot.reason = 'replace';
  }
  const contentSliceRoots = TRANSACTION_SPEC_CONTENT_SLICE_ROOTS.get(spec);
  const deletedRoots = TRANSACTION_SPEC_DELETED_ROOTS.get(spec);
  const snapshot = getTransactionSnapshot(editor);

  if (contentSliceRoots && snapshot) {
    for (const root of contentSliceRoots) snapshot.contentSliceRoots.add(root);
  }
  if (deletedRoots && snapshot) {
    for (const root of deletedRoots) snapshot.deletedRoots.add(root);
  }
  const sessionRecordOps = TRANSACTION_SPEC_SESSION_RECORDS.get(spec);

  if (sessionRecordOps && snapshot) {
    const nextSession = applyRecordOps(
      snapshot.sessionRecords,
      sessionRecordOps
    );

    if (nextSession !== snapshot.sessionRecords) {
      snapshot.sessionRecords = nextSession;
      snapshot.sessionRecordsChanged = true;
      bumpMutationVersion(editor);
      markTransactionChanged(editor);
    }
  }
  if (
    specBase?.groupingIntent !== undefined &&
    specBase.groupingIntent?.kind !== 'text-insert' &&
    snapshot &&
    (snapshot.textInsertIntentDepth ?? 0) === 0
  ) {
    snapshot.groupingIntent = combineHistoryGroupingIntent(
      snapshot.groupingIntent,
      specBase.groupingIntent
    );
  }

  for (const effect of spec.effects) {
    emitAnyEditorEffect(editor, effect.type, effect.value);
  }

  const afterCommitHandlers = TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(spec);

  if (afterCommitHandlers && snapshot) {
    snapshot.afterCommitHandlers.push(...afterCommitHandlers);
  }

  const stagedSpeculative = TRANSACTION_SPEC_STAGED_SPECULATIVE.get(spec);

  if (stagedSpeculative && snapshot) {
    (snapshot.stagedSpeculativeActions ??= []).push(...stagedSpeculative);
  }

  if (specBase?.updateIds && snapshot) {
    snapshot.appliedUpdateIds ??= new Set();
    for (const id of specBase.updateIds) snapshot.appliedUpdateIds.add(id);
  }

  if (spec.annotations.length > 0 || spec.tags.length > 0) {
    const tx = getTransactionSpecHost().getUpdateView(editor);

    for (const annotation of spec.annotations) {
      tx.annotations.set(annotation.type, annotation.value);
    }
    for (const tag of spec.tags) {
      tx.tags.add(tag);
    }
  }
};

export const buildTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void,
  baseSpec?: TransactionSpec,
  options?: Parameters<typeof createTransactionSpecContext>[1]
): TransactionSpec => {
  const resolvedBaseSpec = baseSpec
    ? resolveTransactionSpec(baseSpec)
    : undefined;

  if (resolvedBaseSpec) assertTransactionSpecBase(editor, resolvedBaseSpec);

  return countingSpecPlacements(editor, () => {
    const context = profileCoreDuration('transaction-spec-context', () =>
      createTransactionSpecContext(editor, options)
    );

    try {
      if (resolvedBaseSpec) {
        applyTransactionSpecContents(editor, resolvedBaseSpec);
      }
      profileCoreDuration('transaction-spec-callback', () => {
        const author: (
          transaction: EditorTransactionSpecBuilder<V, TPlugins>
        ) => unknown = fn;

        assertSynchronousTransactionAuthorResult(
          author(getTransactionSpecHost().getUpdateView(editor))
        );
      });

      const spec = profileCoreDuration('transaction-spec-finalize', () =>
        finalizeTransactionSpecContext(editor, context)
      );

      if (resolvedBaseSpec) TRANSACTION_SPEC_PARENT.set(spec, resolvedBaseSpec);

      return spec;
    } finally {
      disposeTransactionSpecContext(editor, context);
    }
  });
};

/**
 * Whether a spec explicitly continues one delegated ancestor.
 *
 * @internal
 */
export const isTransactionSpecContinuation = (
  candidate: TransactionSpec,
  ancestor: TransactionSpec
) => {
  let current = TRANSACTION_SPEC_PARENT.get(candidate);

  if (!current) return false;

  const resolvedAncestor = resolveTransactionSpec(ancestor);

  while (current) {
    if (current === ancestor || current === resolvedAncestor) return true;

    current = TRANSACTION_SPEC_PARENT.get(current);
  }

  return false;
};

/** Build a frozen transaction spec against the current committed or draft state. */
export const createTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void
): TransactionSpec => buildTransactionSpec(editor, fn);

/** Continue a spec from the same editor revision on one isolated draft. */
export const extendTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  base: TransactionSpec,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void
): TransactionSpec => buildTransactionSpec(editor, fn, base);

/**
 * Continue command dispatch against one prepared immutable spec.
 *
 * @internal
 */
export const continueTransactionSpec = (
  editor: Editor,
  prefix: TransactionSpec,
  run: () => false | TransactionSpec
): false | TransactionSpec => {
  const resolvedPrefix = resolveTransactionSpec(prefix);

  assertTransactionSpecBase(editor, resolvedPrefix);

  return countingSpecPlacements(editor, () => {
    const context = createTransactionSpecContext(editor);

    try {
      applyTransactionSpecContents(editor, resolvedPrefix);
      const rawResult = run();

      if (rawResult === false) return false;

      const result = resolveTransactionSpec(rawResult);

      assertTransactionSpecBase(editor, result);
      applyTransactionSpecContents(editor, result);

      return finalizeTransactionSpecContext(editor, context);
    } finally {
      disposeTransactionSpecContext(editor, context);
    }
  });
};

const discardTransactionSpecPrefix = (
  editor: Editor,
  prefix: TransactionSpec,
  result: TransactionSpec
): TransactionSpec => {
  const inverse = prefix.changes.invert(getEditorDocumentValue(editor));
  const effects = result.effects.flatMap((effect) => {
    const mapped = prefix.changes.empty ? effect : mapEffect(effect, inverse);

    return mapped ? [mapped] : [];
  });
  const rebased = createTransactionSpec(editor, (tx) => {
    for (const annotation of result.annotations) {
      tx.annotations.set(annotation.type, annotation.value);
    }
    for (const effect of effects) {
      emitAnyEditorEffect(editor, effect.type, effect.value);
    }
    for (const tag of result.tags) tx.tags.add(tag);
  });
  const afterCommitHandlers =
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(result);

  if (afterCommitHandlers) {
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(rebased, afterCommitHandlers);
  }

  const stagedSpeculative = TRANSACTION_SPEC_STAGED_SPECULATIVE.get(result);

  if (stagedSpeculative) {
    TRANSACTION_SPEC_STAGED_SPECULATIVE.set(rebased, stagedSpeculative);
  }

  const resultUpdateIds = TRANSACTION_SPEC_BASE.get(result)?.updateIds;

  if (resultUpdateIds?.length) {
    const rebasedBase = TRANSACTION_SPEC_BASE.get(rebased);

    if (rebasedBase) {
      const mergedIds = new Set<object>(rebasedBase.updateIds);

      for (const id of resultUpdateIds) mergedIds.add(id);
      TRANSACTION_SPEC_BASE.set(rebased, {
        ...rebasedBase,
        updateIds: Object.freeze([...mergedIds]),
      });
    }
  }

  return rebased;
};

/**
 * Continue command dispatch against a prefix that stands only when the
 * continuation changes the document.
 *
 * @internal
 */
export const continueTransactionSpecOrDiscardPrefix = (
  editor: Editor,
  prefix: TransactionSpec,
  run: () => false | TransactionSpec
): false | TransactionSpec => {
  const unchanged: { result?: TransactionSpec } = {};
  const spec = continueTransactionSpec(editor, prefix, () => {
    const result = run();

    if (result && result.changes.empty) unchanged.result = result;

    return result;
  });

  return unchanged.result
    ? discardTransactionSpecPrefix(editor, prefix, unchanged.result)
    : spec;
};

/** Apply one transaction spec inside the dispatcher's active transaction. */
export const applyTransactionSpec = <V extends Value>(
  editor: Editor<V>,
  spec: TransactionSpec
) => {
  if (!isInTransaction(editor)) {
    throw new Error('Transaction specs can only be applied during dispatch.');
  }
  const resolvedSpec = resolveTransactionSpec(spec);
  const framed = FRAMED_SPECS.get(resolvedSpec);

  if (framed && !isInCommandFrame(editor)) {
    const applied = runInEditorCommandFrame(
      editor,
      () => () => {
        applyTransactionSpecContents(editor, resolvedSpec);
        return true;
      },
      framed
    );

    if (applied === null) {
      throw new Error('A spec evaluated in a frame needs its frame.');
    }
    return;
  }
  assertTransactionSpecBase(editor, resolvedSpec);
  applyTransactionSpecContents(editor, resolvedSpec);
};
