import { createEditorAnchorApi } from './core/anchor';
import { isAuthorId } from './core/authored-document-capability';
import {
  configureAuthoredView,
  getAuthoredViewCommit,
  hasAuthoredRuntime,
  resolveAuthoredAuthor,
  withAuthoredUpdateView,
  withAuthoredViewRead,
} from './core/authored-runtime';
import { copyFields } from './core/change/lazy-root';
import {
  freezeOwnedJsonValue,
  isImmutable,
  isOwnedJsonValue,
  ownJsonValue,
} from './core/clone';
import { createCommandDispatch } from './core/command-registry';
import { getEditorCommitSnapshot } from './core/commit';
import {
  type AdmittedDocument,
  admitEditorDocument,
  editorDocumentAdmission,
} from './core/document-admission';
import {
  EDITOR_DOCUMENT_FIELDS,
  EDITOR_ROOT_SNAPSHOT_FIELDS,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  readDocumentRecord,
} from './core/document-shape';
import {
  registerDocumentView,
  withDocumentViewRead,
} from './core/document-view-read';
import {
  createEditorReadApi,
  createEditorUpdateApi,
} from './core/editor-lifecycle-api';
import {
  type EditorRuntimeCarrier,
  type EditorRuntimeOwnerOf,
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  type InternalEditorReadRuntime,
  type InternalEditorRuntime,
  type ViewFocus,
  type ViewFollow,
  type ViewMadeFrom,
  type ViewPolicyTarget,
  setEditorRuntime,
} from './core/editor-runtime';
import { loadElementIds } from './core/element-id';
import { createEditorViewPluginApis, extendEditor } from './core/plugin';
import {
  getCompiledEditorSchema,
  getPluginRegistry,
  inheritPluginRegistry,
} from './core/plugin-registry';
import {
  MAIN_ROOT_KEY,
  toInternalRoot,
  toPublicRoot,
} from './core/public-root';
import {
  doesSelectionContain,
  createEditorViewReadState,
  createEditorViewTransactionState,
  doesSelectionIntersect,
  flushEditorViewState,
  getBaseCallRoot,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getEditorDocumentRecords,
  getEditorStateView,
  getReadProjection,
  getUpdateView,
  withEditorViewSelectionRead,
  getSelectionNodeEntries,
  getTargetRuntime,
  isInTransaction,
  isModelEditorReadOnly,
  isSelectionAcrossBlocks,
  isSelectionAtBlockEnd,
  isSelectionAtBlockStart,
  isSelectionWithinBlock,
  notifyEditorViewState,
  readEditorStored,
  readStoredDocumentRevision,
  readStoredElementRevision,
  registerDeferredProjectionDocument,
  replaceTransformedSnapshot,
  setEditorFocused,
  setViewChildrenSource,
  withActiveReadViewScope,
  withEditorDocumentProjection,
  withEditorRootChildren,
  withEditorTargetRuntime,
  withEditorUpdateRoot,
  withEditorUpdateRootChildren,
} from './core/public-state';
import {
  getValueRecords,
  type RecordStore,
  transferValueRecords,
} from './core/record-store';
import { withElementIdMint } from './core/reserved-element-id';
import { preserveSemanticUpdateGroup } from './core/semantic-update-method';
import { readSyncActorElementMint } from './core/shared-room';
import {
  getEditorJsonArrayItems,
  getEditorJsonRecordEntries,
  isEditorJsonValue,
} from './core/value-codec';
import {
  createProposeOnlyPresentation,
  createViewPresentation,
  getBaseViewPresentation,
  getProposeOnlyCapability,
  HISTORY_PROPOSE_ONLY_TAGS,
  isPresentationViewing,
  isProposeOnlyPresentation,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  type ProposeOnlyCapability,
  refuseWritePolicy,
  registerProposeOnlyEditor,
  retainPresentation,
  type ViewPresentation,
} from './core/view-presentation';
import type {
  AnyEditor as Editor,
  EditorAnchorApi,
  EditorElementEntry,
  EditorCommitContext,
  EditorDocumentValue,
  PluginReference,
  EditorKeyApi,
  EditorParentOptions,
  EditorSelectionBlockOptions,
  EditorSnapshot,
  EditorCommit,
  EditorCommitListener,
  EditorStateSchemaApi,
  EditorStateSliceApi,
  EditorStateView,
  EditorStateViewApi,
  EditorStateViewProvider,
  EditorTransactionSpecBuilder,
  EditorUpdateContext,
  EditorUpdateTag,
  EditorUpdateTransaction,
  EditorView,
  EditorViewOptions,
  NamedRootKey,
  NodeTarget,
  PersistedDocument,
  PersistedSelection,
  ReadValue,
  RootKey,
  Selection,
  SnapshotInput,
  Value,
} from './interfaces/editor';
import type { ElementIn, ElementOrTextIn } from './interfaces/element';
import type { Location } from './interfaces/location';
import type { Ancestor, Descendant, NodeEntry } from './interfaces/node';
import { type Range, RangeApi } from './interfaces/range';
import type {
  EditorSchemaIdentity,
  SchemaPropertyHandle,
} from './interfaces/schema';
import type { NodeSelection } from './interfaces/selection';
import { SelectionApi } from './interfaces/selection';
import type { NodeUnsetNodesOptions } from './interfaces/transforms/node';
import { getDefined } from './internal/get-defined';
import { withImplicitRangeRoot } from './internal/root-location';

type OwnFocus = {
  composing: boolean;
  focused: boolean;
  policySource: ViewMadeFrom | undefined;
};

export type ViewLockScope = {
  readonly children: Set<ViewLockScope>;
  link: ViewLockScope | undefined;
  locked: boolean;
  view: Editor | undefined;
};

type ViewState = {
  authorId: string | undefined;
  editor: Editor | null;
  document: AdmittedDocument | undefined;
  documentSchema: EditorSchemaIdentity | undefined;
  lockScope: ViewLockScope | undefined;
  mountedIn: InternalEditorRuntime | undefined;
  owner: Editor;
  presentation: ViewPresentation;
  readOnly: boolean;
  root: RootKey;
  surfaces: { readOnly: number; writable: number };
} & (OwnFocus | { policySource: ViewFollow });

type LayeredEditorView<TEditor> = Omit<TEditor, 'blur' | 'focus' | 'root'> &
  Pick<EditorView, 'blur' | 'focus' | 'root'>;

// Keyed by view runtime, which mounted React view editors share with their view.
const VIEW_STATES = new WeakMap<object, ViewState>();
const MOUNTED_PRESENTATIONS = new WeakMap<
  object,
  { mountedIn: Editor | undefined; presentation: ViewPresentation }
>();

// Keyed by compiled schema: a schema change validates each document once more.
const VALIDATED_DOCUMENTS = new WeakMap<object, WeakSet<EditorDocumentValue>>();

const STABLE_FROZEN_COPIES = new WeakMap<object, object>();

const unchangedCopy = (
  value: object,
  members: ReadonlyArray<readonly [PropertyKey, unknown]>
) => {
  const previous = STABLE_FROZEN_COPIES.get(value);

  return previous &&
    Object.keys(previous).length === members.length &&
    members.every(
      ([key, item]) =>
        Object.hasOwn(previous, key) && Reflect.get(previous, key) === item
    )
    ? previous
    : undefined;
};

const adoptViewJson = (
  value: unknown,
  refuseAsAssertDocument: () => never,
  seen: WeakSet<object>
): unknown => {
  if (value === null || typeof value !== 'object') {
    return isEditorJsonValue(value) ? value : refuseAsAssertDocument();
  }
  if (isOwnedJsonValue(value)) return value;
  if (seen.has(value)) refuseAsAssertDocument();
  seen.add(value);

  try {
    const entries: ReadonlyArray<readonly [PropertyKey, unknown]> =
      (Array.isArray(value)
        ? getEditorJsonArrayItems(value)?.map(
            (item, index) => [index, item] as const
          )
        : getEditorJsonRecordEntries(value)) ?? refuseAsAssertDocument();
    const adopted = entries.map(
      ([key, item]) =>
        [key, adoptViewJson(item, refuseAsAssertDocument, seen)] as const
    );

    if (
      isImmutable(value) &&
      adopted.every(([, item], index) => item === entries[index][1])
    ) {
      ownJsonValue(value);

      return value;
    }

    const previous = unchangedCopy(value, adopted);

    if (previous) return previous;

    const copy = freezeOwnedJsonValue(
      Array.isArray(value)
        ? adopted.map(([, item]) => item)
        : Object.fromEntries(adopted)
    );

    STABLE_FROZEN_COPIES.set(value, copy);

    return copy;
  } finally {
    seen.delete(value);
  }
};

const readViewDocument = (
  editor: Editor,
  input: EditorDocumentValue
): EditorDocumentValue => {
  const refuseAsAssertDocument = (): never => {
    editor.read.schema.assertDocument(input);
    throw new TypeError(getEditorDocumentShapeIssueMessage({ kind: 'json' }));
  };

  const record = readDocumentRecord(
    input,
    EDITOR_DOCUMENT_FIELDS,
    refuseAsAssertDocument
  );

  return transferValueRecords(
    record,
    adoptViewJson(
      record,
      refuseAsAssertDocument,
      new WeakSet()
    ) as EditorDocumentValue
  );
};

const assertViewDocument = (editor: Editor, document: EditorDocumentValue) => {
  const schema = getCompiledEditorSchema(editor);
  let documents = VALIDATED_DOCUMENTS.get(schema);

  if (documents?.has(document)) return;

  editor.read.schema.assertDocument(document);

  // A caller's document can change after validation; validation registers a
  // frozen document of owned values as owned, and only that one is cached.
  if (!isOwnedJsonValue(document)) return;
  if (!documents) {
    documents = new WeakSet();
    VALIDATED_DOCUMENTS.set(schema, documents);
  }
  documents.add(document);
};

const rejectRootSnapshot = (issue: EditorDocumentShapeIssue): never => {
  if (
    issue.kind === 'field' &&
    (issue.field === 'meta' || issue.field === 'roots')
  ) {
    throw new Error(
      'Document metadata and roots can be loaded only through the complete editor.'
    );
  }
  throw new TypeError(getEditorDocumentShapeIssueMessage(issue));
};

type CreateEditorView = {
  <
    const TEditor extends EditorStateViewProvider<() => unknown>,
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: TEditor,
    options?: EditorViewOptions<TRoot> &
      (TEditor extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): LayeredEditorView<TEditor>;
  <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: Editor<V, TPlugins>,
    options?: EditorViewOptions<TRoot> &
      (Editor<V, TPlugins> extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): EditorView<V, TPlugins>;
};

type WithMountedPresentation = {
  <const TEditor extends EditorStateViewProvider<() => unknown>>(
    editor: TEditor,
    view: Editor,
    nested?: boolean
  ): LayeredEditorView<TEditor>;
  <V extends Value, TPlugins extends readonly unknown[] = readonly []>(
    editor: Editor<V, TPlugins>,
    view: Editor,
    nested?: boolean
  ): EditorView<V, TPlugins>;
};

type ViewStateTransformInput<V extends Value> = Pick<
  EditorStateView<V, any>,
  | 'fragment'
  | 'key'
  | 'marks'
  | 'nodes'
  | 'points'
  | 'ranges'
  | 'revision'
  | 'root'
  | 'runtime'
  | 'selection'
  | 'text'
  | 'unique'
  | 'view'
> & {
  children: () => readonly unknown[];
  slice: Pick<EditorStateSliceApi<V>, 'get'> &
    Partial<Pick<EditorStateSliceApi<V>, 'export' | 'fit' | 'fitContent'>>;
  transaction?: EditorStateView<V, any>['transaction'];
};

const shownOnlyReadOnly = ({ readOnly, writable }: ViewState['surfaces']) =>
  readOnly > 0 && writable === 0;

const isShown = ({ surfaces }: ViewState) =>
  surfaces.readOnly > 0 || surfaces.writable > 0;

const ownsFocus = (state: ViewState): state is Extract<ViewState, OwnFocus> =>
  'focused' in state;

const isLinkLocked = ({ lockScope }: ViewState) => {
  for (let scope = lockScope?.link; scope; scope = scope.link) {
    if (scope.locked) return true;
  }

  return false;
};

const isOwnLock = (state: ViewState) =>
  state.readOnly || shownOnlyReadOnly(state.surfaces) || isLinkLocked(state);

const mountingState = (state: ViewState) =>
  state.mountedIn && VIEW_STATES.get(state.mountedIn);

const isLocked = (state: ViewState): boolean => {
  const mounting = mountingState(state);

  return isOwnLock(state) || (mounting ? isLocked(mounting) : false);
};

const followedState = (state: ViewState) => {
  const source = state.policySource?.current();

  return source && VIEW_STATES.get(source);
};

const isViewOwnReadOnly = (state: ViewState): boolean => {
  if (isPresentationViewing(state.presentation) || isLocked(state)) {
    return true;
  }

  const followed = followedState(state);

  return followed ? isViewOwnReadOnly(followed) : false;
};

const isViewReadOnly = (state: ViewState): boolean =>
  isModelEditorReadOnly(state.owner) || isViewOwnReadOnly(state);

// A nested view's own lock is not Viewing: only the outermost view's lock
// puts its editor root in Viewing.
const isViewing = (state: ViewState): boolean => {
  if (isPresentationViewing(state.presentation)) return true;

  const followed = followedState(state);

  if (followed) return isViewing(followed);

  let outermost = state;

  for (let next = mountingState(state); next; next = mountingState(next)) {
    outermost = next;
  }

  return isOwnLock(outermost);
};

const viewRuntimeOf = (editor: Editor | undefined) => {
  const runtime = editor && getEditorRuntime(editor);

  return runtime && VIEW_STATES.has(runtime) ? runtime : undefined;
};

export const getViewAuthor = (editor: object): string | undefined =>
  hasEditorRuntime(editor)
    ? VIEW_STATES.get(getEditorRuntime(editor))?.authorId
    : undefined;

const followedArea = (target: ViewPolicyTarget, root: RootKey) => {
  const runtime = viewRuntimeOf(target.current());
  const state = runtime && VIEW_STATES.get(runtime);

  return state && ownsFocus(state) && state.root === root ? state : undefined;
};

const followOf = (target: ViewPolicyTarget, root: RootKey): ViewFollow => ({
  current: () => viewRuntimeOf(target.current()),
  focus: () => followedArea(target, root),
  follows: target,
});

const assertViewWritable = (state: ViewState) => {
  if (isViewReadOnly(state)) {
    throw new Error('Cannot update a read-only editor view.');
  }
};

const viewFocus = (state: ViewState): ViewFocus | undefined =>
  ownsFocus(state) ? state : state.policySource.focus();

const createViewApi = (state: ViewState): EditorStateViewApi =>
  Object.freeze({
    isComposing: () => viewFocus(state)?.composing ?? false,
    isFocused: () => viewFocus(state)?.focused ?? false,
    isReadOnly: () => isViewReadOnly(state),
    isViewing: () => isViewing(state),
    root: () => toPublicRoot(state.root),
  });

const withRootRead = <T>(
  editor: Editor,
  viewState: ViewState,
  fn: () => T
): T => {
  const read = () =>
    withEditorRootChildren(editor, viewState.root, () =>
      withEditorViewSelectionRead(editor, viewState.root, fn)
    );

  // A document is already a projection: the source's authored projection and
  // selection do not apply to it.
  return viewState.document
    ? withEditorDocumentProjection(
        editor,
        viewState.document,
        read,
        {
          root: viewState.root,
          selection: () => null,
        },
        'document'
      )
    : withAuthoredViewRead(editor, viewState.editor ?? editor, read);
};

const runViewReadStep = <T>(
  editor: Editor,
  viewState: ViewState,
  fn: () => T
): T =>
  withDocumentViewRead(viewState.editor ?? editor, () =>
    getEditorRuntime(editor).read(() => withRootRead(editor, viewState, fn))
  );

const withRootGenerator = <T>(
  editor: Editor,
  viewState: ViewState,
  create: () => Iterable<T>,
  readScope: boolean
): Generator<T, void, undefined> => {
  const runStep = <TResult>(fn: () => TResult): TResult =>
    readScope || !isInTransaction(editor)
      ? runViewReadStep(editor, viewState, fn)
      : withRootRead(editor, viewState, fn);
  const iterator = runStep(() => create()[Symbol.iterator]());

  return (function* iterateViewRoot() {
    let done = false;

    try {
      while (true) {
        const result = runStep(() => iterator.next());
        if (result.done) {
          done = true;
          return;
        }
        yield result.value;
      }
    } finally {
      if (!done) runStep(() => iterator.return?.());
    }
  })();
};

const VIEW_PAGE = Symbol('view page');

export const readViewPage = (state: object) =>
  (state as { [VIEW_PAGE]?: () => readonly Descendant[] })[VIEW_PAGE]?.();

const rootMethod = <TMethod extends (...args: any[]) => any>(
  editor: Editor,
  viewState: ViewState,
  method: TMethod
): TMethod =>
  ((...args: Parameters<TMethod>): ReturnType<TMethod> =>
    withRootRead(editor, viewState, () => method(...args))) as TMethod;

const rootGeneratorMethod = <TMethod extends (...args: any[]) => Iterable<any>>(
  editor: Editor,
  viewState: ViewState,
  method: TMethod,
  readScope: boolean
): TMethod =>
  ((...args: Parameters<TMethod>) =>
    withRootGenerator(
      editor,
      viewState,
      () => method(...args),
      readScope
    )) as unknown as TMethod;

const runRootTransform = <T>(
  editor: Editor,
  viewState: ViewState,
  fn: () => T
): T =>
  withEditorViewSelectionRead(editor, undefined, () =>
    withEditorUpdateRoot(editor, viewState.root, () =>
      withEditorUpdateRootChildren(editor, viewState.root, fn)
    )
  );

const withViewSelection = (
  selection: Selection,
  viewState: ViewState,
  selectionRoot: RootKey
): Selection => {
  if (selectionRoot !== viewState.root || !selection) return null;
  if (viewState.root === MAIN_ROOT_KEY || !RangeApi.isRange(selection)) {
    return selection;
  }

  return {
    ...selection,
    ...withImplicitRangeRoot(selection, viewState.root),
  };
};

const FROZEN_VIEW_RANGES = new WeakMap<Range, Map<RootKey, Range>>();

const freezeViewRange = (range: Range): Range =>
  Object.freeze({
    anchor: Object.freeze({
      ...range.anchor,
      path: Object.freeze([...range.anchor.path]),
    }),
    focus: Object.freeze({
      ...range.focus,
      path: Object.freeze([...range.focus.path]),
    }),
  });

const withViewRange = (
  range: Range | null,
  viewState: ViewState,
  selectionRoot: RootKey
): Range | null => {
  if (selectionRoot !== viewState.root || !range) return null;
  if (viewState.root === MAIN_ROOT_KEY) return range;
  if (!Object.isFrozen(range)) {
    return withImplicitRangeRoot(range, viewState.root);
  }

  let perRoot = FROZEN_VIEW_RANGES.get(range);
  const cached = perRoot?.get(viewState.root);

  if (cached) return cached;

  const projected = freezeViewRange(
    withImplicitRangeRoot(range, viewState.root)
  );

  if (!perRoot) {
    perRoot = new Map();
    FROZEN_VIEW_RANGES.set(range, perRoot);
  }
  perRoot.set(viewState.root, projected);

  return projected;
};

const hasViewSelection = (editor: Editor, viewState: ViewState) =>
  withEditorViewSelectionRead(
    editor,
    undefined,
    () =>
      !getCurrentSelection(editor) ||
      getCurrentSelectionRoot(editor) === viewState.root
  );

const runWithViewSelection = <T>(
  editor: Editor,
  viewState: ViewState,
  fn: () => T
): T | undefined => {
  if (!hasViewSelection(editor, viewState)) {
    return undefined;
  }

  return fn();
};

const withViewSnapshot = <V extends Value>(
  snapshot: EditorSnapshot<V>,
  viewState: ViewState,
  selectionRoot: RootKey
): EditorSnapshot<V> => {
  const selection = withViewSelection(
    snapshot.selection,
    viewState,
    selectionRoot
  );

  if (selection === snapshot.selection) return snapshot;

  return Object.freeze(
    Object.assign(copyFields({}, snapshot, ['selection']), { selection })
  ) as EditorSnapshot<V>;
};

const withRootChildren = <
  V extends Value,
  T extends ViewStateTransformInput<V>,
>(
  editor: Editor,
  state: T,
  viewState: ViewState,
  readScope: boolean
): T['nodes'] => {
  // A view bound to a named root finds only elements of that root.
  const namesItsRoot = <TEntry extends EditorElementEntry>(
    entry: TEntry | null
  ) =>
    viewState.root === MAIN_ROOT_KEY || entry?.root === viewState.root
      ? entry
      : null;

  return Object.freeze({
    ...state.nodes,
    above: rootMethod(editor, viewState, state.nodes.above),
    block: rootMethod(editor, viewState, state.nodes.block),
    blocks: rootMethod(editor, viewState, state.nodes.blocks),
    byId: rootMethod(editor, viewState, (id: string) =>
      namesItsRoot(state.nodes.byId(id))
    ),
    children: rootMethod(editor, viewState, state.nodes.children),
    elementReadOnly: rootMethod(editor, viewState, state.nodes.elementReadOnly),
    entries: rootGeneratorMethod(
      editor,
      viewState,
      state.nodes.entries,
      readScope
    ),
    find: rootMethod(editor, viewState, state.nodes.find),
    first: rootMethod(editor, viewState, state.nodes.first),
    get: rootMethod(editor, viewState, state.nodes.get),
    last: rootMethod(editor, viewState, state.nodes.last),
    leaf: rootMethod(editor, viewState, state.nodes.leaf),
    levels: rootGeneratorMethod(
      editor,
      viewState,
      state.nodes.levels,
      readScope
    ),
    next: rootMethod(editor, viewState, state.nodes.next),
    parent: rootMethod(editor, viewState, state.nodes.parent),
    path: rootMethod(editor, viewState, state.nodes.path),
    previous: rootMethod(editor, viewState, state.nodes.previous),
    revision: (id: string) =>
      readScope
        ? readStoredElementRevision(
            editor,
            id,
            viewState.root,
            viewState.document
          )
        : withEditorRootChildren(editor, viewState.root, () =>
            state.nodes.revision(id)
          ),
    some: rootMethod(editor, viewState, state.nodes.some),
    toArray: rootMethod(editor, viewState, state.nodes.toArray),
    void: rootMethod(editor, viewState, state.nodes.void),
  });
};

const withRootPoints = <V extends Value, T extends ViewStateTransformInput<V>>(
  editor: Editor,
  state: T,
  viewState: ViewState,
  readScope: boolean
): T['points'] =>
  Object.freeze({
    ...state.points,
    after: rootMethod(editor, viewState, state.points.after),
    before: rootMethod(editor, viewState, state.points.before),
    end: rootMethod(editor, viewState, state.points.end),
    get: rootMethod(editor, viewState, state.points.get),
    isEdge: rootMethod(editor, viewState, state.points.isEdge),
    isEnd: rootMethod(editor, viewState, state.points.isEnd),
    isStart: rootMethod(editor, viewState, state.points.isStart),
    isWordEnd: rootMethod(editor, viewState, state.points.isWordEnd),
    positions: rootGeneratorMethod(
      editor,
      viewState,
      state.points.positions,
      readScope
    ),
    start: rootMethod(editor, viewState, state.points.start),
  });

const withRootRanges = <V extends Value, T extends ViewStateTransformInput<V>>(
  editor: Editor,
  state: T,
  viewState: ViewState
): T['ranges'] =>
  Object.freeze({
    ...state.ranges,
    edges: rootMethod(editor, viewState, state.ranges.edges),
    fromEntries: rootMethod(editor, viewState, state.ranges.fromEntries),
    get: rootMethod(editor, viewState, state.ranges.get),
    isEmpty: rootMethod(editor, viewState, state.ranges.isEmpty),
    project: rootMethod(editor, viewState, state.ranges.project),
    unhang: rootMethod(editor, viewState, state.ranges.unhang),
  });

const withRootMarks = <V extends Value, T extends ViewStateTransformInput<V>>(
  editor: Editor,
  state: T,
  viewState: ViewState
): T['marks'] =>
  Object.freeze(
    Object.assign(
      () =>
        withRootRead(editor, viewState, () => {
          if (getCurrentSelectionRoot(editor) !== viewState.root) {
            return null;
          }

          const selection = getCurrentSelection(editor);

          if (!selection) {
            return null;
          }

          return state.marks();
        }),
      state.marks
    )
  );

const withRootRuntime = <V extends Value, T extends ViewStateTransformInput<V>>(
  editor: Editor,
  state: T,
  viewState: ViewState
): T['runtime'] =>
  Object.freeze({
    ...state.runtime,
    snapshot: () =>
      withViewSnapshot(
        withRootRead(editor, viewState, () => state.runtime.snapshot()),
        viewState,
        getCurrentSelectionRoot(editor)
      ),
  });

const withViewState = <V extends Value, T extends ViewStateTransformInput<V>>(
  editor: Editor,
  state: T,
  viewState: ViewState,
  readScope: boolean
): T & { view: EditorStateViewApi } => {
  const semanticSelection = () =>
    withRootRead(editor, viewState, () =>
      withViewSelection(
        getCurrentSelection(editor),
        viewState,
        getCurrentSelectionRoot(editor)
      )
    );
  const selection = () =>
    withRootRead(editor, viewState, () =>
      withViewRange(
        state.selection(),
        viewState,
        getCurrentSelectionRoot(editor)
      )
    );
  const baseSliceFit = state.slice.fit;
  const baseSliceFitContent = state.slice.fitContent;
  const baseSliceExport = state.slice.export;
  const fitSlice = baseSliceFit
    ? (((slice, options) => {
        const run = () =>
          runRootTransform(editor, viewState, () =>
            baseSliceFit(slice, options)
          );

        if (options?.at !== undefined) return run();

        return runWithViewSelection(editor, viewState, run) ?? false;
      }) satisfies EditorStateSliceApi<V>['fit'])
    : undefined;
  const fitSliceContent = baseSliceFitContent
    ? (((slice, options) =>
        runRootTransform(editor, viewState, () =>
          baseSliceFitContent(slice, options)
        )) satisfies EditorStateSliceApi<V>['fitContent'])
    : undefined;
  const transaction = state.transaction
    ? Object.assign(
        (fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void) =>
          withRootRead(editor, viewState, () =>
            runRootTransform(editor, viewState, () =>
              getDefined(state.transaction)((tx) =>
                fn(withViewSpecTransaction(editor, tx, viewState))
              )
            )
          ),
        {
          extend: (
            base: Parameters<
              EditorStateView<V, any>['transaction']['extend']
            >[0],
            fn: (transaction: EditorTransactionSpecBuilder<V, any>) => void
          ) =>
            withRootRead(editor, viewState, () =>
              runRootTransform(editor, viewState, () =>
                getDefined(state.transaction).extend(base, (tx) =>
                  fn(withViewSpecTransaction(editor, tx, viewState))
                )
              )
            ),
        }
      )
    : undefined;
  const ranges = withRootRanges<V, T>(editor, state, viewState);
  const selectionRangeState = { ranges };
  const selectionRanges = () => {
    if (!semanticSelection()) return [];

    const projected = withRootRead(editor, viewState, () =>
      state.selection.ranges()
    );

    return viewState.root === MAIN_ROOT_KEY
      ? projected
      : projected.map((range) => withImplicitRangeRoot(range, viewState.root));
  };
  const selectionNodes = (() =>
    getSelectionNodeEntries(
      editor,
      scopedState,
      semanticSelection()
    )) as T['selection']['nodes'];

  const viewDocument = viewState.document;
  const scopedState: T & { view: EditorStateViewApi } = Object.freeze({
    ...state,
    ...(viewDocument
      ? {
          lastCommit: (): EditorCommit<V> | null => null,
          meta: () => viewDocument.meta,
          persisted: (options?: Readonly<{ selection?: boolean }>) =>
            Object.freeze({
              document: viewDocument,
              schema: viewState.documentSchema ?? editor.read.schema.identity(),
              ...(options?.selection ? { selection: null } : {}),
            }) as unknown as PersistedDocument<ReadValue<V>>,
          value: () => viewDocument,
        }
      : typeof (state as { lastCommit?: () => EditorCommit<V> | null })
            .lastCommit === 'function'
        ? {
            lastCommit: (): EditorCommit<V> | null => {
              const commit = (
                state as unknown as {
                  lastCommit: () => EditorCommit<V> | null;
                }
              ).lastCommit();

              return commit
                ? getAuthoredViewCommit(viewState.editor ?? editor, commit)
                : null;
            },
          }
        : {}),
    children: rootMethod(editor, viewState, () =>
      viewState.root === MAIN_ROOT_KEY
        ? state.children()
        : state.root(viewState.root)
    ),
    [VIEW_PAGE]: rootMethod(
      editor,
      { ...viewState, root: MAIN_ROOT_KEY },
      state.children
    ),
    fragment: Object.freeze(
      Object.assign(
        rootMethod(editor, viewState, state.fragment),
        state.fragment
      )
    ),
    key: rootMethod(editor, viewState, state.key),
    marks: withRootMarks<V, T>(editor, state, viewState),
    nodes: withRootChildren<V, T>(editor, state, viewState, readScope),
    points: withRootPoints<V, T>(editor, state, viewState, readScope),
    ranges,
    revision: () =>
      readScope
        ? readStoredDocumentRevision(editor, viewState.document)
        : state.revision(),
    root: rootMethod(editor, viewState, state.root),
    runtime: withRootRuntime<V, T>(editor, state, viewState),
    slice: Object.freeze({
      ...(fitSlice ? { fit: fitSlice } : {}),
      ...(fitSliceContent ? { fitContent: fitSliceContent } : {}),
      ...(baseSliceExport
        ? { export: rootMethod(editor, viewState, baseSliceExport) }
        : {}),
      get: rootMethod(editor, viewState, state.slice.get),
    }),
    selection: Object.freeze(
      Object.assign(selection, {
        contains: (target: NodeTarget) =>
          doesSelectionContain(
            selectionRangeState,
            semanticSelection(),
            target,
            selectionRanges()
          ),
        intersects: (target: NodeTarget) =>
          doesSelectionIntersect(
            selectionRangeState,
            semanticSelection(),
            target,
            selectionRanges()
          ),
        isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
          isSelectionAcrossBlocks(scopedState, selection(), options),
        isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
          isSelectionAtBlockEnd(scopedState, selection(), options),
        isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
          isSelectionAtBlockStart(scopedState, selection(), options),
        isCollapsed: () => {
          const projected = selection();

          return projected ? RangeApi.isCollapsed(projected) : false;
        },
        isExpanded: () => {
          const projected = selection();

          return projected ? RangeApi.isExpanded(projected) : false;
        },
        isWithinBlock: (options?: EditorSelectionBlockOptions) =>
          isSelectionWithinBlock(scopedState, selection(), options),
        nodeMode: () => {
          const current = semanticSelection();

          return SelectionApi.isNode(current) ? current.mode : null;
        },
        nodes: selectionNodes,
        ranges: selectionRanges,
        value: semanticSelection,
      })
    ),
    text: Object.freeze({
      ...state.text,
      string: rootMethod(editor, viewState, state.text.string),
    }),
    ...(transaction ? { transaction } : {}),
    unique: Object.freeze({
      ...state.unique,
      holder: rootMethod(editor, viewState, state.unique.holder),
    }),
    view: createViewApi(viewState),
  });

  return scopedState;
};

function withViewSpecTransaction<V extends Value>(
  editor: Editor,
  transaction: EditorTransactionSpecBuilder<V, any>,
  viewState: ViewState
): EditorTransactionSpecBuilder<V, any> {
  return withViewTransaction(
    editor,
    transaction as EditorUpdateTransaction<V, any>,
    viewState
  ) as EditorTransactionSpecBuilder<V, any>;
}

const withViewTransaction = <V extends Value>(
  editor: Editor,
  transaction: EditorUpdateTransaction<V, any>,
  viewState: ViewState,
  getViewEditor?: () => Editor<V> | null
): EditorUpdateTransaction<V, any> => {
  const state = withViewState<V, EditorUpdateTransaction<V, any>>(
    editor,
    transaction,
    viewState,
    false
  );
  const hasExplicitTarget = (options: { at?: unknown } | undefined) =>
    options?.at !== undefined;
  const runSelectionMutation = <T>(fn: () => T): T | undefined =>
    runWithViewSelection(editor, viewState, () =>
      runRootTransform(editor, viewState, fn)
    );
  const runImplicitSelectionMutation = <T>(
    options: { at?: unknown } | undefined,
    fn: () => T
  ): T | undefined => {
    if (hasExplicitTarget(options)) {
      return runRootTransform(editor, viewState, fn);
    }

    return runSelectionMutation(fn);
  };
  const replaceValue = (rawInput: SnapshotInput<V>) => {
    if (isProposeOnlyPresentation(viewState.presentation)) {
      refuseWritePolicy('value.replace');
    }
    if (isEnvelopeInput(rawInput)) {
      throw new Error(
        'A persisted document envelope can replace only the complete editor, not one editor view root.'
      );
    }
    const input = readDocumentRecord(
      rawInput,
      EDITOR_ROOT_SNAPSHOT_FIELDS,
      rejectRootSnapshot
    ) as Readonly<{
      children: V | readonly Descendant[];
      selection?: PersistedSelection;
    }>;

    runRootTransform(editor, viewState, () => {
      const value = transaction.value();
      const selectionInput = input.selection;
      const selection =
        selectionInput &&
        selectionInput !== 'start' &&
        selectionInput !== 'end' &&
        viewState.root !== MAIN_ROOT_KEY
          ? SelectionApi.isNode(selectionInput)
            ? SelectionApi.nodes(selectionInput.paths, {
                anchorPath: selectionInput.anchorPath,
                focusPath: selectionInput.focusPath,
                mode: selectionInput.mode,
                root: viewState.root,
              })
            : RangeApi.isRange(selectionInput)
              ? {
                  ...selectionInput,
                  anchor: { ...selectionInput.anchor, root: viewState.root },
                  focus: { ...selectionInput.focus, root: viewState.root },
                }
              : selectionInput
          : selectionInput;

      // A replacement that names no records keeps the editor's.
      const { records: _records, ...content } = value;
      const scopedInput: SnapshotInput<V> = {
        ...(viewState.root === MAIN_ROOT_KEY
          ? { ...content, children: input.children }
          : {
              ...content,
              roots: {
                ...content.roots,
                [viewState.root]: input.children,
              },
            }),
        selection:
          input.selection === 'start' || input.selection === 'end'
            ? null
            : selection,
      };
      replaceTransformedSnapshot(editor, scopedInput, viewState.root);

      if (input.selection === 'start' || input.selection === 'end') {
        const point =
          input.selection === 'start'
            ? transaction.points.start([])
            : transaction.points.end([]);

        if (point) transaction.selection.set(point);
      }
    });
  };
  type ViewBlocksApi = EditorUpdateTransaction<V, any>['blocks'];
  const setViewBlocks = (
    props: Parameters<ViewBlocksApi['set']>[0],
    options?: Parameters<ViewBlocksApi['set']>[1]
  ) =>
    runImplicitSelectionMutation(options, () =>
      transaction.blocks.set(props, options)
    ) ?? false;
  const toggleViewBlocks: ViewBlocksApi['toggle'] = (props, options) =>
    runImplicitSelectionMutation(options, () =>
      transaction.blocks.toggle(props, options)
    ) ?? false;

  const deleteViewFragment: typeof transaction.fragment.delete = (
    options = {}
  ) => {
    runImplicitSelectionMutation(options, () => {
      transaction.fragment.delete(options);
    });
  };

  const { persisted: _persisted, ...transactionState } = state;
  const viewTransaction = Object.freeze<EditorUpdateTransaction<V, any>>({
    ...transactionState,
    ...(getViewEditor
      ? {
          command: ((definition, input) => {
            const viewEditor = getViewEditor();

            if (!viewEditor) {
              throw new Error('Editor view is not initialized.');
            }

            return Reflect.apply(
              getEditorRuntime(viewEditor).runCommand,
              getEditorRuntime(viewEditor),
              [definition, input]
            );
          }) as EditorUpdateTransaction<V, any>['command'],
        }
      : {}),
    anchor: (value, anchorOptions) =>
      runRootTransform(editor, viewState, () =>
        transaction.anchor(value, anchorOptions)
      ),
    blocks: preserveSemanticUpdateGroup(transaction.blocks, {
      duplicate: ((options?: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.blocks.duplicate(options);
        })) as EditorUpdateTransaction<V, any>['blocks']['duplicate'],
      insert: (nodes, options) =>
        runImplicitSelectionMutation(
          { at: options?.at ?? options?.after ?? options?.before },
          () => transaction.blocks.insert(nodes, options)
        ),
      reset: (options) =>
        runImplicitSelectionMutation(options, () =>
          transaction.blocks.reset(options)
        ) ?? false,
      set: setViewBlocks,
      toggle: toggleViewBlocks,
    } satisfies EditorUpdateTransaction<V, any>['blocks']),
    break: preserveSemanticUpdateGroup(transaction.break, {
      ...transaction.break,
      insert: () => runSelectionMutation(transaction.break.insert),
      insertSoft: () => runSelectionMutation(transaction.break.insertSoft),
    }),
    fragment: preserveSemanticUpdateGroup(
      transaction.fragment,
      Object.assign(
        (...args: Parameters<typeof state.fragment>) => state.fragment(...args),
        {
          delete: deleteViewFragment,
        }
      )
    ),
    marks: preserveSemanticUpdateGroup(
      transaction.marks,
      Object.assign(() => state.marks(), {
        add: (key: string, value: unknown) =>
          runSelectionMutation(() => {
            transaction.marks.add(key, value);
          }),
        remove: (key: string) =>
          runSelectionMutation(() => {
            transaction.marks.remove(key);
          }),
        set: (marks: Parameters<typeof transaction.marks.set>[0]) =>
          runSelectionMutation(() => {
            transaction.marks.set(marks);
          }),
        toggle: (key: string, value?: unknown) =>
          runSelectionMutation(() => {
            transaction.marks.toggle(key, value);
          }),
      }) satisfies typeof transaction.marks
    ),
    nodes: preserveSemanticUpdateGroup(transaction.nodes, {
      ...state.nodes,
      insert: (
        nodes: ElementOrTextIn<V> | ReadonlyArray<ElementOrTextIn<V>>,
        options?: { at?: NodeTarget }
      ) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.insert(nodes, options);
        }),
      lift: (options?: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.lift(options);
        }),
      merge: (options?: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.merge(options);
        }),
      move: (options: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.move(options as never);
        }),
      remove: (options?: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.remove(options);
        }),
      replace: (nodes, options) =>
        runImplicitSelectionMutation({ at: options.at }, () =>
          transaction.nodes.replace(nodes, options)
        ) ?? false,
      replaceChildren: (children, options) =>
        runImplicitSelectionMutation({ at: options.at }, () => {
          transaction.nodes.replaceChildren(children, options);
        }),
      set: ((...args: Parameters<typeof transaction.nodes.set>) =>
        runImplicitSelectionMutation(args[1], () => {
          transaction.nodes.set(...args);
        })) as typeof transaction.nodes.set,
      split: (options?: { at?: NodeTarget }) =>
        runImplicitSelectionMutation(options, () => {
          transaction.nodes.split(options);
        }),
      unset: ((
        props: string | readonly string[] | SchemaPropertyHandle,
        options?: NodeUnsetNodesOptions
      ) =>
        runImplicitSelectionMutation(options, () => {
          (
            transaction.nodes.unset as (
              property: string | readonly string[] | SchemaPropertyHandle,
              options?: NodeUnsetNodesOptions
            ) => void
          )(props, options);
        })) as typeof transaction.nodes.unset,
      unwrap: (options?: { at?: NodeSelection | NodeTarget }) =>
        runImplicitSelectionMutation(options, () =>
          transaction.nodes.unwrap(options)
        ) ?? false,
      wrap: (
        element: ElementIn<V>,
        options?: { at?: NodeSelection | NodeTarget }
      ) =>
        runImplicitSelectionMutation(options, () =>
          transaction.nodes.wrap(element, options)
        ) ?? false,
    } satisfies EditorUpdateTransaction<V, any>['nodes']),
    roots: Object.freeze({
      ...transaction.roots,
      fork: (root, options) =>
        runRootTransform(editor, viewState, () => {
          transaction.roots.fork(root, options);
        }),
    }),
    selection: preserveSemanticUpdateGroup(
      transaction.selection,
      Object.assign(() => state.selection(), {
        contains: (target: NodeTarget) => state.selection.contains(target),
        intersects: (target: NodeTarget) => state.selection.intersects(target),
        isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAcrossBlocks(options),
        isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockEnd(options),
        isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockStart(options),
        isCollapsed: () => state.selection.isCollapsed(),
        isExpanded: () => state.selection.isExpanded(),
        isValid: (value: unknown) => state.selection.isValid(value),
        isWithinBlock: (options?: EditorSelectionBlockOptions) =>
          state.selection.isWithinBlock(options),
        nodeMode: () => state.selection.nodeMode(),
        nodes: state.selection.nodes,
        ranges: () => state.selection.ranges(),
        value: () => state.selection.value(),
        collapse: (options = {}) =>
          runSelectionMutation(() => {
            transaction.selection.collapse(options);
          }),
        move: (options = {}) =>
          runSelectionMutation(() => {
            transaction.selection.move(options);
          }),
        set: (target: Parameters<typeof transaction.selection.set>[0]) => {
          if (target == null) {
            runSelectionMutation(() => {
              transaction.selection.set(null);
            });
            return;
          }

          runRootTransform(editor, viewState, () => {
            transaction.selection.set(target);
          });
        },
        setNodes: (
          paths: Parameters<typeof transaction.selection.setNodes>[0],
          options?: Parameters<typeof transaction.selection.setNodes>[1]
        ) => {
          runRootTransform(editor, viewState, () => {
            transaction.selection.setNodes(paths, options);
          });
        },
        setPoint: (
          props: Parameters<typeof transaction.selection.setPoint>[0],
          options?: Parameters<typeof transaction.selection.setPoint>[1]
        ) =>
          runSelectionMutation(() => {
            transaction.selection.setPoint(props, options);
          }),
      }) satisfies typeof transaction.selection
    ),
    slice: preserveSemanticUpdateGroup(transaction.slice, {
      get: (options?: Parameters<typeof transaction.slice.get>[0]) =>
        state.slice.get(options),
      replace: (slice, options) =>
        runImplicitSelectionMutation(options, () =>
          transaction.slice.replace(slice, options)
        ) ?? false,
    }),
    text: preserveSemanticUpdateGroup(transaction.text, {
      ...state.text,
      delete: (options = {}) =>
        runImplicitSelectionMutation(options, () => {
          transaction.text.delete(options);
        }),
      deleteBackward: (options = {}) =>
        runSelectionMutation(() => {
          transaction.text.deleteBackward(options);
        }),
      deleteForward: (options = {}) =>
        runSelectionMutation(() => {
          transaction.text.deleteForward(options);
        }),
      insert: (
        text: string,
        options: Parameters<typeof transaction.text.insert>[1] = {}
      ) =>
        runImplicitSelectionMutation(options, () => {
          transaction.text.insert(text, options);
        }),
    }),
    value: Object.freeze(
      Object.assign(() => state.value(), {
        replace: replaceValue,
      })
    ),
  });

  return createEditorViewTransactionState(
    viewState.editor ?? editor,
    viewTransaction,
    viewState.presentation,
    (context) =>
      withViewUpdateContext(
        editor,
        context,
        viewState,
        getViewEditor ?? (() => viewState.editor)
      )
  );
};

type ProjectedViewCommit<V extends Value = Value> = Readonly<{
  commit: EditorCommit<V>;
  getSnapshot: () => EditorSnapshot<V>;
}>;

const PROJECTED_VIEW_COMMITS = new WeakMap<
  EditorCommit,
  WeakMap<ViewState, ProjectedViewCommit>
>();

const projectViewCommit = <V extends Value>(
  editor: Editor<V>,
  viewState: ViewState,
  getViewEditor: () => Editor<V> | null,
  sourceChange: EditorCommit<V>
): ProjectedViewCommit<V> => {
  let byView = PROJECTED_VIEW_COMMITS.get(sourceChange);
  const cached = byView?.get(viewState);

  if (cached) return cached as ProjectedViewCommit<V>;

  const commit = getAuthoredViewCommit(getViewEditor() ?? editor, sourceChange);
  let snapshot: EditorSnapshot<V> | undefined;
  const projected: ProjectedViewCommit<V> = {
    commit,
    getSnapshot: () =>
      (snapshot ??= withViewSnapshot(
        getEditorCommitSnapshot(commit, viewState.root),
        viewState,
        viewState.root
      )),
  };

  if (!byView) {
    byView = new WeakMap();
    PROJECTED_VIEW_COMMITS.set(sourceChange, byView);
  }
  byView.set(viewState, projected);

  return projected;
};

const notifyViewCommitListener = <V extends Value>(
  editor: Editor<V>,
  viewState: ViewState,
  getViewEditor: () => Editor<V> | null,
  sourceChange: EditorCommit<V>,
  listener: EditorCommitListener<V>
) => {
  const projected = projectViewCommit(
    editor,
    viewState,
    getViewEditor,
    sourceChange
  );

  listener(projected.commit, projected.getSnapshot());
};

const withViewUpdateContext = <V extends Value>(
  editor: Editor<V>,
  baseContext: EditorUpdateContext<Editor<V>>,
  viewState: ViewState,
  getViewEditor: () => Editor<V> | null
): EditorUpdateContext<Editor<V>> =>
  Object.freeze({
    afterCommit(handler) {
      baseContext.afterCommit((context) => {
        const projected = projectViewCommit<V>(
          editor,
          viewState,
          getViewEditor,
          context.commit
        );
        const viewContext = {
          commit: projected.commit,
          editor: getViewEditor() ?? editor,
          snapshot: projected.getSnapshot(),
        } as EditorCommitContext<Editor<V>>;

        handler(viewContext);
      });
    },
  });

const createViewRuntime = <V extends Value>(
  editor: Editor<V>,
  baseRuntime: InternalEditorRuntime<V>,
  viewState: ViewState,
  getViewEditor: () => Editor<V> | null
): InternalEditorRuntime<V> => {
  let cachedBaseState: EditorStateView<V, any> | undefined;
  let cachedViewState: EditorStateView<V, any> | undefined;
  const projectState = (state: EditorStateView<V, any>) => {
    if (state !== cachedBaseState) {
      cachedBaseState = state;
      cachedViewState = createEditorViewReadState(
        getViewEditor() ?? editor,
        {
          ...withViewState<V, EditorStateView<V, any>>(
            editor,
            state,
            viewState,
            true
          ),
          roots: rootMethod(editor, viewState, state.roots),
        },
        viewState.presentation
      ) as EditorStateView<V, any>;
    }

    return getDefined(cachedViewState);
  };

  return Object.freeze({
    ...baseRuntime,
    above: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.above(...args)),
    after: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.after(...args)),
    before: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.before(...args)),
    edges: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.edges(...args)),
    elementReadOnly: (...args) =>
      withRootRead(editor, viewState, () =>
        baseRuntime.elementReadOnly(...args)
      ),
    first: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.first(...args)),
    fragment: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.fragment(...args)),
    getChildList: () =>
      withRootRead(editor, viewState, () => baseRuntime.getChildList()),
    getChildren: () =>
      withRootRead(editor, viewState, () => baseRuntime.getChildren()),
    getFragment: () =>
      withRootRead(editor, viewState, () => baseRuntime.getFragment()),
    getLastCommit: () => {
      if (viewState.document) return null;

      const commit = baseRuntime.getLastCommit();
      return commit
        ? getAuthoredViewCommit(getViewEditor() ?? editor, commit)
        : null;
    },
    getPathByNodeKey: (...args) =>
      withRootRead(editor, viewState, () =>
        baseRuntime.getPathByNodeKey(...args)
      ),
    getNodeKey: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.getNodeKey(...args)),
    getSelection: () =>
      withRootRead(editor, viewState, () =>
        withViewSelection(
          baseRuntime.getSelection(),
          viewState,
          getCurrentSelectionRoot(editor)
        )
      ),
    getSnapshot: () =>
      withRootRead(editor, viewState, () =>
        withViewSnapshot(
          baseRuntime.getSnapshot(),
          viewState,
          getCurrentSelectionRoot(editor)
        )
      ),
    hasPath: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.hasPath(...args)),
    isEdge: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.isEdge(...args)),
    isEnd: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.isEnd(...args)),
    isStart: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.isStart(...args)),
    last: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.last(...args)),
    leaf: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.leaf(...args)),
    levels: (...args) =>
      withRootGenerator(
        editor,
        viewState,
        () => baseRuntime.levels(...args),
        false
      ),
    next: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.next(...args)),
    parent: ((at: Location, options?: EditorParentOptions) =>
      withRootRead(editor, viewState, () =>
        (
          baseRuntime.parent as (
            at: Location,
            options?: EditorParentOptions
          ) => NodeEntry<Ancestor> | undefined
        )(at, options)
      )) as InternalEditorReadRuntime['parent'],
    path: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.path(...args)),
    point: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.point(...args)),
    positions: (...args) =>
      withRootGenerator(
        editor,
        viewState,
        () => baseRuntime.positions(...args),
        false
      ),
    previous: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.previous(...args)),
    projectRange: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.projectRange(...args)),
    range: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.range(...args)),
    read: (fn) =>
      withDocumentViewRead(getViewEditor() ?? editor, () =>
        baseRuntime.read((state) =>
          withActiveReadViewScope(
            editor,
            (inner) => withRootRead(editor, viewState, inner),
            () => fn(projectState(state))
          )
        )
      ),
    hasSurface: () => isShown(viewState),
    mountedIn: viewState.mountedIn,
    ownerRuntime: viewState.document ? undefined : baseRuntime,
    policySource: viewState.policySource,
    presentation: viewState.presentation,
    registerSurface: (readOnly) => {
      const kind = readOnly ? 'readOnly' : 'writable';

      viewState.surfaces[kind] += 1;

      return () => {
        viewState.surfaces[kind] -= 1;
      };
    },
    setViewState: (key, value) => {
      if (key === 'readOnly') {
        if (viewState.document) return false;

        const changed = viewState.readOnly !== value;
        viewState.readOnly = value;
        return changed;
      }
      if (!ownsFocus(viewState)) return false;

      const changed = viewState[key] !== value;
      viewState[key] = value;
      return changed;
    },
    runCommand: createCommandDispatch(() => {
      assertViewWritable(viewState);

      const viewEditor = getViewEditor();

      if (!viewEditor) {
        throw new Error('Editor view is not initialized.');
      }

      return viewEditor;
    }),
    subscribe: (listener) => {
      if (viewState.document) return () => {};

      return baseRuntime.subscribe((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewState,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    subscribeCommit: (listener) => {
      if (viewState.document) return () => {};

      return baseRuntime.subscribeCommit((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewState,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    subscribeFence: (listener) => {
      if (viewState.document) return () => {};

      return baseRuntime.subscribeFence((sourceChange) =>
        notifyViewCommitListener(
          editor,
          viewState,
          getViewEditor,
          sourceChange,
          listener
        )
      );
    },
    string: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.string(...args)),
    update: (fn, updateOptions) => {
      assertViewWritable(viewState);

      const confined = isProposeOnlyPresentation(viewState.presentation);
      let privilegedTag: string | undefined;
      let effectiveOptions = updateOptions;

      if (confined) {
        if (!hasAuthoredRuntime(editor)) {
          throw new Error(
            'A propose-only view requires the authored plugin to be installed.'
          );
        }

        const filteredTags: EditorUpdateTag[] = [];

        for (const tag of updateOptions?.tags ?? []) {
          if (PRIVILEGED_PROPOSE_ONLY_TAGS.has(tag)) {
            privilegedTag ??= tag;
          } else if (
            !HISTORY_PROPOSE_ONLY_TAGS.has(tag) &&
            tag !== 'history-skip'
          ) {
            filteredTags.push(tag);
          }
        }
        filteredTags.push('history-skip');
        effectiveOptions = {
          ...updateOptions,
          tags: filteredTags,
        };
      }

      const runUpdate = () =>
        withEditorUpdateRoot(editor, viewState.root, () =>
          baseRuntime.update(
            (transaction, context) => {
              if (privilegedTag !== undefined) {
                refuseWritePolicy(`tag "${privilegedTag}"`);
              }

              return fn(
                withViewTransaction(
                  editor,
                  transaction,
                  viewState,
                  getViewEditor
                ),
                withViewUpdateContext(editor, context, viewState, getViewEditor)
              );
            },
            { ...effectiveOptions, placement: viewState.presentation }
          )
        );
      const targetRuntime = getViewEditor()
        ? getTargetRuntime(getDefined(getViewEditor()))
        : null;

      const activeView = getViewEditor() ?? editor;
      const viewAuthor = getViewAuthor(activeView);
      const actorMint =
        viewAuthor === undefined
          ? null
          : readSyncActorElementMint(editor, viewAuthor);
      const runInView = () => {
        if (targetRuntime) {
          return withAuthoredUpdateView(editor, activeView, () =>
            withEditorTargetRuntime(editor, targetRuntime, runUpdate)
          );
        }

        if (viewState.root !== MAIN_ROOT_KEY) {
          return withAuthoredUpdateView(editor, activeView, () =>
            withEditorTargetRuntime(editor, null, runUpdate)
          );
        }

        return withAuthoredUpdateView(editor, activeView, runUpdate);
      };

      return actorMint ? withElementIdMint(actorMint, runInView) : runInView();
    },
    void: (...args) =>
      withRootRead(editor, viewState, () => baseRuntime.void(...args)),
  });
};

/** Create a root-scoped editor view from an existing editor. */
export const createEditorViewRuntime = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options: EditorViewOptions<TRoot> = {},
  presentation?: ViewPresentation,
  policyTarget?: ViewPolicyTarget,
  mountedIn?: Editor
): EditorView<V, TPlugins> => {
  const runtimeEditor = getEditorRuntimeOwner(sourceEditor) as Editor<
    V,
    TPlugins
  >;
  const sourceRuntime = viewRuntimeOf(sourceEditor);
  const sourceView = sourceRuntime && VIEW_STATES.get(sourceRuntime);
  const viewInput =
    options.document && readViewDocument(sourceEditor, options.document);
  const document = viewInput
    ? admitEditorDocument(
        getEditorRuntimeOwner(sourceEditor),
        viewInput,
        loadElementIds(
          getCompiledEditorSchema(sourceEditor),
          viewInput,
          editorDocumentAdmission(getEditorRuntimeOwner(sourceEditor))
        )
      ).document
    : sourceView?.document;

  if (
    options.writePolicy !== undefined &&
    options.writePolicy !== 'propose-only'
  ) {
    throw new TypeError(
      `Unsupported writePolicy "${String(options.writePolicy)}".`
    );
  }
  const inheritedConfinement =
    getProposeOnlyCapability(presentation) ??
    (sourceView
      ? getProposeOnlyCapability(sourceView.presentation)
      : undefined);
  const requestedProposeOnly = options.writePolicy === 'propose-only';

  if (document) {
    if (requestedProposeOnly) {
      throw new Error('A document view cannot use writePolicy "propose-only".');
    }
    if (options.authored) {
      throw new Error('A document view cannot take an authored projection.');
    }

    assertViewDocument(sourceEditor, document);
    if (viewInput) {
      registerDeferredProjectionDocument(runtimeEditor, document, 'document');
    }
  }
  if (presentation && options.authored) {
    throw new Error('A view that joins a presentation cannot set its Mode.');
  }
  if (options.authorId !== undefined && !isAuthorId(options.authorId)) {
    throw new TypeError(
      'createEditorView({ authorId }) must be a non-empty string without a NUL character, because authored changes store it as the author ID.'
    );
  }

  const confine = !document && (requestedProposeOnly || !!inheritedConfinement);
  const root =
    inheritedConfinement &&
    inheritedConfinement.root !== MAIN_ROOT_KEY &&
    options.root === undefined
      ? inheritedConfinement.root
      : toInternalRoot(options.root);

  let effectiveAuthorId = options.authorId ?? sourceView?.authorId;
  let resolvedPresentation: ViewPresentation;

  if (inheritedConfinement) {
    if (
      options.authorId !== undefined &&
      options.authorId !== inheritedConfinement.authorId
    ) {
      throw new Error(
        'Cannot change authorId on a view derived from a propose-only view.'
      );
    }
    if (
      inheritedConfinement.root !== MAIN_ROOT_KEY &&
      root !== inheritedConfinement.root
    ) {
      throw new Error(
        `A propose-only view scoped to root "${inheritedConfinement.root}" cannot escape to root "${root}".`
      );
    }
    effectiveAuthorId = inheritedConfinement.authorId;
  }

  if (confine) {
    if (!hasAuthoredRuntime(runtimeEditor)) {
      throw new Error(
        'writePolicy "propose-only" requires the authored plugin to be installed.'
      );
    }
    if (
      options.authored !== undefined &&
      options.authored.intent !== 'propose'
    ) {
      throw new Error(
        'A propose-only view only allows authored intent "propose".'
      );
    }
    if (!inheritedConfinement) {
      const resolvedAuthor =
        effectiveAuthorId ?? resolveAuthoredAuthor(sourceEditor) ?? undefined;

      if (!resolvedAuthor || !isAuthorId(resolvedAuthor)) {
        throw new Error(
          'writePolicy "propose-only" requires a valid authorId.'
        );
      }
      effectiveAuthorId = resolvedAuthor;
    }
    resolvedPresentation =
      presentation && isProposeOnlyPresentation(presentation)
        ? presentation
        : createProposeOnlyPresentation({
            authorId: getDefined(effectiveAuthorId),
            root,
            writePolicy: 'propose-only',
          });
  } else if (inheritedConfinement) {
    resolvedPresentation = createProposeOnlyPresentation(inheritedConfinement);
  } else {
    resolvedPresentation =
      presentation ??
      (options.authored || options.document
        ? undefined
        : sourceView?.presentation) ??
      createViewPresentation();
  }

  const seedsFocus = !sourceView || ownsFocus(sourceView);
  const viewState: ViewState = {
    authorId: effectiveAuthorId,
    editor: null,
    document,
    documentSchema: document
      ? options.document
        ? sourceEditor.read.schema.identity()
        : sourceView?.documentSchema
      : undefined,
    lockScope: undefined,
    mountedIn: mountedIn && getEditorRuntime(mountedIn),
    owner: runtimeEditor,
    ...(policyTarget && !document
      ? { policySource: followOf(policyTarget, root) }
      : {
          composing: false,
          focused: seedsFocus && sourceEditor.read.view.isFocused(),
          policySource:
            sourceRuntime && !document
              ? { current: () => sourceRuntime }
              : undefined,
        }),
    presentation: resolvedPresentation,
    readOnly: Boolean(document || options.readOnly),
    root,
    surfaces: { readOnly: 0, writable: 0 },
  };
  const focusTarget = (call: 'blur' | 'focus') => {
    if (ownsFocus(viewState)) return getDefined(viewEditor);

    const targetEditor = viewState.policySource.follows.current();
    const runtime = viewRuntimeOf(targetEditor);
    const area = runtime && VIEW_STATES.get(runtime);

    if (
      !targetEditor ||
      !area ||
      !ownsFocus(area) ||
      area.root !== root ||
      !isShown(area)
    ) {
      throw new Error(
        `Cannot ${call} an editor view while no editing area shows its root.`
      );
    }

    return targetEditor;
  };
  const baseRuntime = getEditorRuntime(runtimeEditor);
  let viewEditor: Editor<V> | null = null;
  const viewRuntime = createViewRuntime(
    runtimeEditor,
    baseRuntime,
    viewState,
    () => viewEditor
  );

  VIEW_STATES.set(viewRuntime, viewState);
  const viewRead = createEditorReadApi<V, TPlugins>(
    (fn) =>
      viewRuntime.read((state) => fn(state as EditorStateView<V, TPlugins>)),
    {
      readNodeRevision: (id) =>
        readEditorStored(runtimeEditor, () =>
          readStoredElementRevision(
            runtimeEditor,
            id,
            viewState.root,
            viewState.document
          )
        ),
      readRevision: () =>
        readEditorStored(runtimeEditor, () =>
          readStoredDocumentRevision(runtimeEditor, viewState.document)
        ),
    }
  );
  // Compiled schema methods belong to the shared model, including layered
  // descriptor accessors; only canWrap scopes reads to this view's root/projection.
  const viewSchemaCanWrap: EditorStateSchemaApi<V>['canWrap'] = (
    element,
    wrapOptions
  ) => viewRuntime.read((state) => state.schema.canWrap(element, wrapOptions));

  viewRead.schema = new Proxy(sourceEditor.read.schema, {
    get(target, key, receiver) {
      if (key === 'canWrap') return viewSchemaCanWrap;

      return Reflect.get(target, key, receiver);
    },
  });
  const viewUpdate = createEditorUpdateApi<V, TPlugins>(
    (fn, policy, outcome) => {
      assertViewWritable(viewState);

      return viewRuntime.update(
        fn as (
          transaction: EditorUpdateTransaction<V, any>,
          context: EditorUpdateContext<Editor<V>>
        ) => ReturnType<typeof fn>,
        { outcome, tags: policy.tags }
      );
    },
    {
      caller: () => getDefined(viewEditor),
      hasTxGroup: (groupName) =>
        getPluginRegistry(sourceEditor).txGroups.has(groupName),
      repairValue: () => {
        assertViewWritable(viewState);
        if (confine) {
          refuseWritePolicy('value.repair');
        }

        sourceEditor.update.value.repair();
      },
    }
  );
  const anchorApi = createEditorAnchorApi(() => getDefined(viewEditor));
  const createViewAnchor: EditorAnchorApi = Object.assign(
    ((value, anchorOptions) =>
      withRootRead(runtimeEditor, viewState, () =>
        anchorApi(value, anchorOptions)
      )) as EditorAnchorApi,
    {
      save: (anchor: Parameters<EditorAnchorApi['save']>[0]) =>
        anchorApi.save(anchor),
      restore: (saved: unknown) =>
        withRootRead(runtimeEditor, viewState, () => anchorApi.restore(saved)),
    }
  );
  const createViewKey: EditorKeyApi = (target) =>
    viewRead((state) => state.key(target as never));
  const hasConfinement = isProposeOnlyPresentation(resolvedPresentation);
  const installView: EditorView<V, TPlugins>['install'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot install plugins.');
      }
    : (plugin, innerOptions) =>
        extendEditor(getDefined(viewEditor), plugin, innerOptions);
  const destroyView: EditorView<V, TPlugins>['destroy'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot destroy the editor.');
      }
    : sourceEditor.destroy;
  let pluginApis: Pick<Editor<V, TPlugins>, 'api' | 'plugin'> | null = null;

  const view = {
    get api() {
      return pluginApis?.api ?? sourceEditor.api;
    },
    anchor: createViewAnchor,
    blur: () => {
      setEditorFocused(focusTarget('blur'), false);
    },
    get children() {
      return viewRead.children();
    },
    install: installView,
    focus: () => {
      setEditorFocused(focusTarget('focus'), true);
    },
    plugin: ((descriptor: PluginReference) =>
      (
        (pluginApis?.plugin ?? sourceEditor.plugin) as unknown as (
          plugin: PluginReference
        ) => Readonly<{ api: unknown }>
      )(descriptor)) as unknown as Editor<V, TPlugins>['plugin'],
    destroy: destroyView,
    id: sourceEditor.id,
    key: createViewKey,
    read: viewRead,
    root: toPublicRoot(viewState.root),
    subscribeCommit: viewRuntime.subscribeCommit,
    update: viewUpdate,
  };

  for (const key of Reflect.ownKeys(sourceEditor)) {
    const descriptor = Object.getOwnPropertyDescriptor(sourceEditor, key);
    if (descriptor && !Object.hasOwn(view, key)) {
      Object.defineProperty(view, key, descriptor);
    }
  }
  viewEditor = view;
  viewState.editor = viewEditor;
  if (hasConfinement) registerProposeOnlyEditor(viewEditor);
  setEditorRuntime(viewEditor, viewRuntime, runtimeEditor, viewState.root);
  setViewChildrenSource(viewEditor, runtimeEditor, (fn) =>
    viewRuntime.read(() => withRootRead(runtimeEditor, viewState, fn))
  );
  inheritPluginRegistry(viewEditor, sourceEditor);
  if (document) registerDocumentView(viewEditor);
  else if (confine) {
    if (!presentation || !isProposeOnlyPresentation(presentation)) {
      configureAuthoredView(viewEditor, { intent: 'propose' });
    }
  } else {
    configureAuthoredView(viewEditor, options.authored);
  }
  pluginApis = createEditorViewPluginApis(viewEditor, sourceEditor);
  view.plugin = pluginApis.plugin;
  return Object.freeze(view);
};

/** Create a root-scoped editor view while preserving layered capabilities. */
export const createEditorView: CreateEditorView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options?: EditorViewOptions<TRoot>
): EditorView<V, TPlugins> => createEditorViewRuntime(sourceEditor, options);

/**
 * `createEditorView` that takes `authored` on any editor type. A view made
 * from a view without `authored` or `document` shares that view's mode.
 * @internal
 */
export const createAuthoredEditorView: {
  <const TEditor extends EditorStateViewProvider<() => unknown>>(
    sourceEditor: TEditor,
    options: EditorViewOptions
  ): LayeredEditorView<TEditor>;
  <V extends Value, TPlugins extends readonly unknown[] = readonly []>(
    sourceEditor: Editor<V, TPlugins>,
    options: EditorViewOptions
  ): EditorView<V, TPlugins>;
} = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options: EditorViewOptions<TRoot>
): EditorView<V, TPlugins> => createEditorViewRuntime(sourceEditor, options);

export const projectEditorView: CreateEditorView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options?: EditorViewOptions<TRoot>
): EditorView<V, TPlugins> =>
  createEditorViewRuntime(
    sourceEditor,
    options,
    getViewPresentation(sourceEditor)
  );

export const getOwnViewPresentation = (editor: Editor) =>
  VIEW_STATES.get(getEditorRuntime(editor))?.presentation;

export const getViewFollowTarget = (editor: Editor) =>
  VIEW_STATES.get(getEditorRuntime(editor))?.policySource?.follows;

export const getOwnViewReadOnly = (editor: Editor) =>
  VIEW_STATES.get(getEditorRuntime(editor))?.readOnly;

export const isEditorViewOwnReadOnly = (editor: Editor): boolean => {
  const runtime = viewRuntimeOf(editor);
  const state = runtime && VIEW_STATES.get(runtime);

  return state ? isViewOwnReadOnly(state) : false;
};

export const getViewDocument = (editor: Editor) =>
  VIEW_STATES.get(getEditorRuntime(editor))?.document;

export const readShownDocument = (editor: Editor) => {
  const viewState = VIEW_STATES.get(getEditorRuntime(editor));
  const shown = () => getReadProjection(editor) ?? null;

  return viewState ? withRootRead(editor, viewState, shown) : shown();
};

export const readShownElementById = (
  editor: Editor,
  id: string
): EditorElementEntry | null => {
  const owner = getEditorRuntimeOwner(editor);
  const viewState = VIEW_STATES.get(getEditorRuntime(editor));
  const find = () => getEditorStateView(owner).nodes.byId(id);

  return viewState
    ? withRootRead(
        owner,
        viewState.root === MAIN_ROOT_KEY
          ? viewState
          : { ...viewState, root: MAIN_ROOT_KEY },
        find
      )
    : find();
};

export const readShownRecords = (editor: Editor): RecordStore => {
  const document = VIEW_STATES.get(getEditorRuntime(editor))?.document;

  return document
    ? getValueRecords(document)
    : getEditorDocumentRecords(getEditorRuntimeOwner(editor));
};

export const getViewPresentation = (editor: Editor) =>
  getOwnViewPresentation(editor) ??
  getBaseViewPresentation(getEditorRuntimeOwner(editor));

export const getProposeOnlyViewCapability = (
  editor: object
): ProposeOnlyCapability | undefined =>
  hasEditorRuntime(editor)
    ? getProposeOnlyCapability(getViewPresentation(editor))
    : undefined;

export const isProposeOnlyView = (editor: object): boolean =>
  getProposeOnlyViewCapability(editor) !== undefined;

export const matchesPresentationOf = (editor: object) => {
  const presentation =
    hasEditorRuntime(editor) &&
    !Object.is(editor, getEditorRuntimeOwner(editor))
      ? getViewPresentation(editor)
      : null;

  return (view: Editor) =>
    !presentation || getViewPresentation(view) === presentation;
};

export const retainViewPresentation = (editor: Editor) =>
  retainPresentation(getViewPresentation(editor));

type MountedViews = {
  counts: Map<ViewPresentation, number>;
  listeners: Set<(hasPeers: boolean) => void>;
};

const MOUNTED_VIEWS = new WeakMap<object, MountedViews>();

export const mountViewPeer = (
  view: Editor,
  onPeers: (hasPeers: boolean) => void
) => {
  const owner = getEditorRuntimeOwner(view);
  const presentation = getViewPresentation(view);
  const mounted = MOUNTED_VIEWS.get(owner) ?? {
    counts: new Map(),
    listeners: new Set(),
  };
  const { counts, listeners } = mounted;
  const change = (step: () => void) => {
    const before = counts.size > 1;

    step();
    if (counts.size > 1 !== before) {
      for (const listener of listeners) listener(counts.size > 1);
    }
  };

  MOUNTED_VIEWS.set(owner, mounted);
  change(() => {
    counts.set(presentation, (counts.get(presentation) ?? 0) + 1);
  });
  listeners.add(onPeers);
  if (counts.size > 1) onPeers(true);

  let released = false;

  return () => {
    if (released) return;

    released = true;
    listeners.delete(onPeers);
    change(() => {
      const count = (counts.get(presentation) ?? 1) - 1;

      if (count > 0) counts.set(presentation, count);
      else counts.delete(presentation);
    });
    if (counts.size === 0) MOUNTED_VIEWS.delete(owner);
  };
};

export const withMountedPresentation: WithMountedPresentation = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  view: Editor,
  nested = false
): EditorView<V, TPlugins> => {
  if (getEditorRuntimeOwner(view) !== getEditorRuntimeOwner(editor)) {
    throw new TypeError(
      'A mounted presentation must come from a view of the same editor.'
    );
  }
  if (isProposeOnlyView(editor) || isProposeOnlyView(view)) {
    throw new Error(
      'A propose-only view cannot be mounted in a DOM or React surface.'
    );
  }

  const presentation = getViewPresentation(view);
  const mountedIn = nested ? view : undefined;
  const mounted = createEditorViewRuntime(
    editor,
    {
      root: editor.read.view.root(),
    },
    presentation,
    undefined,
    mountedIn
  );

  MOUNTED_PRESENTATIONS.set(mounted, { mountedIn, presentation });

  return mounted;
};

export const getCarriedMount = (editor: object) =>
  MOUNTED_PRESENTATIONS.get(editor);

export const createViewLockScope = (locked: boolean): ViewLockScope => ({
  children: new Set(),
  link: undefined,
  locked,
  view: undefined,
});

const linkedViews = (scope: ViewLockScope, views: Editor[] = []) => {
  for (const child of scope.children) {
    if (child.view) views.push(child.view);
    linkedViews(child, views);
  }

  return views;
};

const reportLockChange = (views: Editor[], change: () => void) => {
  const was = views.map((view) => view.read.view.isReadOnly());

  change();
  views.forEach((view, index) => {
    if (view.read.view.isReadOnly() !== was[index]) {
      notifyEditorViewState(view, 'readOnly');
    }
  });
};

export const setViewLockScopeLocked = (
  scope: ViewLockScope,
  locked: boolean
) => {
  if (scope.locked === locked) return;

  reportLockChange(linkedViews(scope), () => {
    scope.locked = locked;
  });
};

export const linkViewLockScope = (
  scope: ViewLockScope,
  link: ViewLockScope | undefined
) => {
  if (scope.link === link) return;

  reportLockChange(linkedViews(scope, scope.view ? [scope.view] : []), () => {
    scope.link?.children.delete(scope);
    scope.link = link;
    link?.children.add(scope);
  });
};

export const joinViewLockScope = (scope: ViewLockScope, view: Editor) => {
  const state = getDefined(VIEW_STATES.get(getEditorRuntime(view)));

  reportLockChange([view], () => {
    state.lockScope = scope;
    scope.view = view;
  });

  return () => {
    state.lockScope = undefined;
    if (scope.view === view) scope.view = undefined;
  };
};

export const flushViewLockScope = (scope: ViewLockScope) => {
  for (const view of linkedViews(scope)) flushEditorViewState(view);
};

type RootEditorOf = (root: NamedRootKey | undefined) => Editor;

const ROOT_EDITORS = new WeakMap<object, RootEditorOf>();

export const carryRootEditors = (view: object, rootEditor: RootEditorOf) => {
  ROOT_EDITORS.set(view, rootEditor);
};

export const getCarriedCaretEditor = <TView extends Editor>(view: TView) =>
  ROOT_EDITORS.get(view)?.(
    toPublicRoot(getBaseCallRoot(getEditorRuntimeOwner(view)))
  ) as TView | undefined;

export const getPublicEditorRuntimeOwner = <
  TEditor extends EditorRuntimeCarrier,
>(
  editor: TEditor
): EditorRuntimeOwnerOf<TEditor> => {
  if (isProposeOnlyView(editor)) {
    throw new Error('Cannot access the runtime owner of a propose-only view.');
  }

  return getEditorRuntimeOwner(
    editor
  ) as unknown as EditorRuntimeOwnerOf<TEditor>;
};

export const buildPluginRootTransaction = (
  editor: Editor,
  root: string,
  presentation: ViewPresentation | undefined
) => {
  const view = createEditorViewRuntime(
    editor,
    { root: toPublicRoot(root) },
    presentation ?? getBaseViewPresentation(getEditorRuntimeOwner(editor))
  );
  const viewState = getDefined(VIEW_STATES.get(getEditorRuntime(view)));
  return withViewTransaction(
    editor,
    getUpdateView(editor),
    viewState,
    () => view
  );
};
