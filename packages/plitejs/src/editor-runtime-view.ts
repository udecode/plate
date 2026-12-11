import { getActiveScopeFrame, withActiveScopeFrame } from './core/active-scope';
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
import { omitUndeclaredRecordSets } from './core/change/v4/record-steps';
import { V4_RECORD_META_SET, V4_REGISTER_SET } from './core/change/v4/types';
import { freezeOwnedJsonValue, isOwnedJsonValue } from './core/clone';
import { createCommandDispatch } from './core/command-registry';
import { getEditorCommitSnapshot } from './core/commit';
import {
  type AdmittedDocument,
  admitEditorDocument,
  editorDocumentAdmission,
} from './core/document-admission';
import { schemaHasCustomValidator } from './core/document-fit';
import { getEditorDocumentValue } from './core/document-revisions';
import {
  adoptDocumentJson,
  assertEditorDocumentContainers,
  deduplicateDocumentNodes,
  EDITOR_DOCUMENT_FIELDS,
  EDITOR_ROOT_SNAPSHOT_FIELDS,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  placesEachDocumentNodeOnce,
  readDocumentRecord,
} from './core/document-shape';
import {
  assertNoDocumentViewRead,
  isDocumentView,
  registerDocumentView,
  withDocumentViewRead,
} from './core/document-view-read';
import {
  createEditorCanApi,
  createEditorReadApi,
  createEditorUpdateApi,
} from './core/editor-lifecycle-api';
import {
  EDITOR_RUNTIME_SLOT,
  type EditorRuntimeCarrier,
  type EditorRuntimeOwnerOf,
  getEditorRuntime,
  getEditorRuntimeOwner,
  hasEditorRuntime,
  type InternalEditorRuntime,
  type ViewFocus,
  type ViewFollow,
  type ViewMadeFrom,
  type ViewPolicyTarget,
  setEditorRuntime,
} from './core/editor-runtime';
import { loadElementIds } from './core/element-id';
import { composeLenses, getInternalEditorLens } from './core/lens';
import {
  getEditorViewLens,
  getLensRuntimeHost,
  getViewLensSession,
  isEditorLensView,
  registerViewLensSession,
} from './core/lens-host';
import type {
  ActiveLensDraftScope,
  LensProjectionSnapshot,
  LensSession,
} from './core/lens-runtime';
import {
  getBranchAuthor,
  getEditorSessionRecords,
  getOwnerStore,
  registerRawViewAuthorHost,
  registerViewAuthorHost,
} from './core/owner-store';
import {
  createEditorViewPluginApis,
  extendEditor,
  isEditorClosingOrDestroyed,
} from './core/plugin';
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
  createEditorRecordsReadApi,
  doesSelectionContain,
  ensureCoreStateHostsRegistered,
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
  getSelectionGrid,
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
  readStateFieldFromDocumentValue,
  readStoredDocumentRevision,
  readStoredElementRevision,
  registerDeferredProjectionDocument,
  replaceTransformedSnapshot,
  setViewChildrenSource,
  withActiveReadViewScope,
  withEditorDocumentProjection,
  withEditorRootChildren,
  withEditorTargetRuntime,
  withEditorUpdateRoot,
  withEditorUpdateRootChildren,
} from './core/public-state';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  preserveValueRecords,
  type RecordStore,
  showsValueRecords,
  showValueRecords,
  withValueRecords,
} from './core/record-store';
import { EditorReadOnlyError } from './core/refusal';
import { withElementIdMint } from './core/reserved-element-id';
import { normalizeSelectionRoot } from './core/selection-helpers';
import { preserveSemanticUpdateMethod } from './core/semantic-update-method';
import { readSyncActorElementMint } from './core/shared-room';
import { registerTransactionViewRuntimeHost } from './core/state-hosts';
import { getReadProjectionLane } from './core/transaction-runner';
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
  registerModeReadOnlyRuntime,
  registerProposeOnlyEditor,
  retainPresentation,
  type ViewPresentation,
} from './core/view-presentation';
import {
  EMPTY_LENS_FIELD_DOC,
  stepIteratorInFrame,
  VIEW_SCHEMA_READ_METHODS,
} from './core/view-read-policy';
import type {
  AnyEditor as Editor,
  EditorAnchorApi,
  EditorCanTransaction,
  EditorCoreStateView,
  EditorCoreUpdateTransaction,
  EditorElementEntry,
  EditorCommitContext,
  EditorDocumentValue,
  PluginReference,
  EditorKeyApi,
  EditorSelectionBlockOptions,
  EditorSnapshot,
  EditorSnapshotUnknownRecordsPolicy,
  EditorCommit,
  EditorCommitListener,
  EditorStateNodesApi,
  EditorStatePointsApi,
  EditorStateRangesApi,
  EditorStateRecordsApi,
  EditorStateRuntimeApi,
  EditorStateSchemaApi,
  EditorStateSelectionApi,
  EditorStateTextApi,
  EditorStateUniqueApi,
  EditorStateView,
  HistoryReplayOptions,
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
  ValueReplaceOptions,
} from './interfaces/editor';
import { type EditorLens, EditorLensError } from './interfaces/lens';
import type { Descendant } from './interfaces/node';
import { type Range, RangeApi } from './interfaces/range';
import type { EditorSchemaIdentity } from './interfaces/schema';
import {
  type GridCellSelection,
  SelectionApi,
  type EditorSelection,
} from './interfaces/selection';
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
  lens: EditorLens | undefined;
  lensSession: LensSession | undefined;
  lockScope: ViewLockScope | undefined;
  mountedIn: InternalEditorRuntime | undefined;
  owner: Editor;
  presentation: ViewPresentation;
  readOnly: boolean;
  root: RootKey;
  surfaces: { readOnly: number; writable: number };
} & (OwnFocus | { policySource: ViewFollow });

type LayeredEditorView<TEditor> = Omit<TEditor, 'root'> &
  Pick<EditorView, 'root'>;

// Keyed by view runtime, which mounted React view editors share with their view.
const VIEW_STATES = new WeakMap<object, ViewState>();
const MOUNTED_PRESENTATIONS = new WeakMap<
  object,
  { mountedIn: Editor | undefined; presentation: ViewPresentation }
>();

// Keyed by compiled schema: a schema change validates each document once more.
const VALIDATED_DOCUMENTS = new WeakMap<object, WeakSet<EditorDocumentValue>>();
const VALIDATED_FRAGMENTS = new WeakMap<object, WeakSet<EditorDocumentValue>>();

const readViewDocument = (
  editor: Editor,
  input: EditorDocumentValue,
  unknownRecords?: EditorSnapshotUnknownRecordsPolicy
): EditorDocumentValue => {
  const assertOptions =
    unknownRecords === 'omit' || unknownRecords === 'preserve'
      ? { unknownRecords: 'preserve' as const }
      : unknownRecords === 'reject'
        ? { unknownRecords: 'reject' as const }
        : undefined;
  const refuseAsAssertDocument = (): never => {
    editor.read.schema.assertDocument(input, assertOptions);
    throw new TypeError(getEditorDocumentShapeIssueMessage({ kind: 'json' }));
  };

  const record = readDocumentRecord(
    input,
    EDITOR_DOCUMENT_FIELDS,
    refuseAsAssertDocument
  );

  const adopted = adoptDocumentJson(
    record,
    refuseAsAssertDocument
  ) as EditorDocumentValue;

  assertEditorDocumentContainers(adopted, refuseAsAssertDocument);

  if (placesEachDocumentNodeOnce(adopted.children, adopted.roots)) {
    return adopted;
  }

  const deduplicated = deduplicateDocumentNodes(
    adopted.children as Descendant[],
    (adopted.roots ?? {}) as Record<string, Descendant[]>
  );
  const namedRoots =
    adopted.roots === undefined
      ? undefined
      : freezeOwnedJsonValue(
          Object.fromEntries(
            Object.keys(adopted.roots).map((root) => [
              root,
              Object.hasOwn(deduplicated.roots, root)
                ? deduplicated.roots[root]
                : [],
            ])
          )
        );
  const next: EditorDocumentValue = {
    ...(adopted.meta === undefined ? {} : { meta: adopted.meta }),
    ...(adopted.records === undefined ? {} : { records: adopted.records }),
    ...(namedRoots === undefined
      ? {}
      : { roots: namedRoots as Record<string, Value> }),
    children: deduplicated.children as Value,
  };

  return preserveValueRecords(adopted, freezeOwnedJsonValue(next));
};

const assertViewDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  unknownRecords?: EditorSnapshotUnknownRecordsPolicy
) => {
  const schema = getCompiledEditorSchema(editor);
  const assertPolicy = unknownRecords === 'omit' ? 'preserve' : unknownRecords;
  const bypassCache =
    (assertPolicy === 'reject' && schema.closedLocalWrites) ||
    (assertPolicy === 'preserve' &&
      !schema.closedLocalWrites &&
      Object.keys(getValueRecords(document)).some(
        (set) =>
          set !== V4_REGISTER_SET &&
          set !== V4_RECORD_META_SET &&
          !schema.recordSets.has(set)
      ));
  const cacheable = !schemaHasCustomValidator(schema) && !bypassCache;
  let documents = cacheable ? VALIDATED_DOCUMENTS.get(schema) : undefined;

  if (documents?.has(document)) return;

  editor.read.schema.assertDocument(
    document,
    assertPolicy !== undefined ? { unknownRecords: assertPolicy } : undefined
  );

  // A caller's document can change after validation; validation registers a
  // frozen document of owned values as owned, and only that one is cached.
  if (!cacheable || !isOwnedJsonValue(document)) return;
  if (!documents) {
    documents = new WeakSet();
    VALIDATED_DOCUMENTS.set(schema, documents);
  }
  documents.add(document);
};

const projectViewDocumentRecords = <TDocument extends EditorDocumentValue>(
  editor: Editor,
  document: TDocument
): TDocument => {
  const currentStore = getValueRecords(document);
  const projectedStore = omitUndeclaredRecordSets(
    currentStore,
    getCompiledEditorSchema(editor).recordSets
  );

  if (projectedStore === currentStore) return document;

  const base = copyFields({}, document, ['records']);
  const projected = showsValueRecords(document)
    ? showValueRecords(base, projectedStore)
    : withValueRecords(base, projectedStore);

  return freezeOwnedJsonValue(projected) as TDocument;
};

const readViewFragment = (
  editor: Editor,
  fragment: Value
): EditorDocumentValue => {
  editor.read.schema.assertFragment(fragment);

  const adopted = adoptDocumentJson({ children: fragment }, () => {
    editor.read.schema.assertFragment(fragment);
    throw new TypeError(getEditorDocumentShapeIssueMessage({ kind: 'json' }));
  }) as EditorDocumentValue;

  if (placesEachDocumentNodeOnce(adopted.children, undefined)) {
    return adopted;
  }

  const deduplicated = deduplicateDocumentNodes(
    adopted.children as Descendant[],
    {}
  );

  return preserveValueRecords(
    adopted,
    freezeOwnedJsonValue({
      children: deduplicated.children as Value,
    })
  );
};

const assertViewFragment = (editor: Editor, document: EditorDocumentValue) => {
  const schema = getCompiledEditorSchema(editor);
  const cacheable = !schemaHasCustomValidator(schema);
  let fragments = cacheable ? VALIDATED_FRAGMENTS.get(schema) : undefined;

  if (fragments?.has(document)) return;

  editor.read.schema.assertFragment(document.children);

  if (!cacheable || !isOwnedJsonValue(document)) return;
  if (!fragments) {
    fragments = new WeakSet();
    VALIDATED_FRAGMENTS.set(schema, fragments);
  }
  fragments.add(document);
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

type ProjectEditorViewOptions<TRoot extends RootKey = RootKey> =
  EditorViewOptions<TRoot> &
    Readonly<{
      fragment?: Value;
    }>;

type ProjectEditorView = {
  <
    const TEditor extends EditorStateViewProvider<() => unknown>,
    const TRoot extends RootKey = RootKey,
  >(
    sourceEditor: TEditor,
    options?: ProjectEditorViewOptions<TRoot> &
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
    options?: ProjectEditorViewOptions<TRoot> &
      (Editor<V, TPlugins> extends { read: { authored: unknown } }
        ? unknown
        : { authored?: never })
  ): EditorView<V, TPlugins>;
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

type ViewAnyFn = (...args: never[]) => unknown;

const VIEW_CUSTOM = Symbol('view custom');
const VIEW_VALUE = Symbol('view value');
const VIEW_CALLABLE = Symbol('view callable');

type ViewCustomPolicy<TMethod extends ViewAnyFn> = Readonly<{
  [VIEW_CUSTOM]: (base: TMethod) => TMethod;
}>;

type ViewValuePolicyEntry<TValue> = Readonly<{
  [VIEW_VALUE]: TValue;
}>;

type ViewMethodPolicy<TMethod extends ViewAnyFn> =
  | 'passthrough'
  | 'root-read'
  | (ReturnType<TMethod> extends Generator<unknown, unknown, unknown>
      ? 'root-generator'
      : never)
  | ViewCustomPolicy<TMethod>
  | ViewValuePolicyEntry<TMethod>;

type ViewCallPolicy<TMethod extends ViewAnyFn> =
  | 'passthrough'
  | 'root-read'
  | ViewCustomPolicy<TMethod>
  | ViewValuePolicyEntry<TMethod>;

type ViewValuePolicy<TValue> = 'passthrough' | ViewValuePolicyEntry<TValue>;

type CallSignatureOf<T extends ViewAnyFn> = T extends (
  ...args: infer TArgs
) => infer TResult
  ? (...args: TArgs) => TResult
  : never;

type ViewCallableGroupTable<T extends ViewAnyFn> = Readonly<{
  [VIEW_CALLABLE]: true;
  call: ViewCallPolicy<CallSignatureOf<T>>;
  members: ViewGroupTable<Omit<T, never>>;
}>;

type ViewGroupTable<
  T extends object,
  TOpaqueKeys extends keyof T = never,
> = Readonly<{
  [K in keyof T]-?: K extends TOpaqueKeys
    ? ViewValuePolicy<T[K]>
    : Exclude<T[K], undefined> extends ViewAnyFn
      ? keyof Exclude<T[K], undefined> extends never
        ? ViewMethodPolicy<Exclude<T[K], undefined>>
        : ViewCallableGroupTable<Exclude<T[K], undefined>>
      : Exclude<T[K], undefined> extends object
        ? ViewGroupTable<Exclude<T[K], undefined>>
        : ViewValuePolicy<T[K]>;
}>;

type ViewSchemaMethodPolicy = 'passthrough' | 'view-read';

type ViewSchemaTable<V extends Value> = Readonly<{
  [K in keyof EditorStateSchemaApi<V>]-?: ViewSchemaMethodPolicy;
}>;

type EditorCoreReadState<V extends Value> = EditorCoreStateView<V> &
  Pick<EditorStateView<V, readonly unknown[]>, 'transaction'>;

const customPolicy = <TMethod extends ViewAnyFn>(
  wrap: (base: TMethod) => TMethod
): ViewCustomPolicy<TMethod> => ({ [VIEW_CUSTOM]: wrap });

const valuePolicy = <TValue>(value: TValue): ViewValuePolicyEntry<TValue> => ({
  [VIEW_VALUE]: value,
});

const isPolicyRecord = (
  value: unknown
): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null;

const isCustomPolicy = (
  value: unknown
): value is ViewCustomPolicy<(...args: unknown[]) => unknown> =>
  isPolicyRecord(value) && VIEW_CUSTOM in value;

const isValuePolicy = (
  value: unknown
): value is ViewValuePolicyEntry<unknown> =>
  isPolicyRecord(value) && VIEW_VALUE in value;

const isCallableGroupTable = (
  value: unknown
): value is Readonly<{
  [VIEW_CALLABLE]: true;
  call: unknown;
  members: Record<string, unknown>;
}> => isPolicyRecord(value) && VIEW_CALLABLE in value;

const isNestedGroupTable = (value: unknown): value is Record<string, unknown> =>
  isPolicyRecord(value) &&
  !isCustomPolicy(value) &&
  !isValuePolicy(value) &&
  !isCallableGroupTable(value);

const VIEW_SCHEMA_TABLE: ViewSchemaTable<Value> = Object.freeze({
  allowsElementType: 'passthrough',
  assertDocument: 'passthrough',
  assertFragment: 'passthrough',
  canPlace: 'view-read',
  canWrap: 'view-read',
  copy: 'view-read',
  create: 'passthrough',
  createDefaultChild: 'view-read',
  delta: 'passthrough',
  element: 'passthrough',
  findWrapping: 'passthrough',
  fitDocument: 'passthrough',
  getElementBehavior: 'passthrough',
  getElementContentRoots: 'passthrough',
  getElementSlicePolicy: 'passthrough',
  getProperty: 'passthrough',
  getVocabulary: 'passthrough',
  hasContentRoots: 'passthrough',
  identity: 'passthrough',
  isAtom: 'passthrough',
  isBlock: 'passthrough',
  isElementTypeInGroup: 'passthrough',
  isInline: 'passthrough',
  isIsolating: 'passthrough',
  isMarkableVoid: 'passthrough',
  isObject: 'passthrough',
  isReadOnly: 'passthrough',
  isSelectable: 'passthrough',
  isVoid: 'passthrough',
  property: 'passthrough',
});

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
    ? (VIEW_STATES.get(getEditorRuntime(editor))?.authorId ??
      getBranchAuthor(editor) ??
      getBranchAuthor(getEditorRuntimeOwner(editor as EditorRuntimeCarrier)))
    : getBranchAuthor(editor);

registerViewAuthorHost(getViewAuthor);
registerRawViewAuthorHost((editor) =>
  hasEditorRuntime(editor)
    ? VIEW_STATES.get(getEditorRuntime(editor))?.authorId
    : undefined
);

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
    throw new EditorReadOnlyError('Cannot update a read-only editor view.');
  }
};

const viewFocus = (state: ViewState): ViewFocus | undefined =>
  ownsFocus(state) ? state : state.policySource.focus();

const createViewApiTable = (
  state: ViewState
): ViewGroupTable<EditorStateViewApi> => ({
  isComposing: valuePolicy(() => viewFocus(state)?.composing ?? false),
  isFocused: valuePolicy(() => viewFocus(state)?.focused ?? false),
  isReadOnly: valuePolicy(() => isViewReadOnly(state)),
  isViewing: valuePolicy(() => isViewing(state)),
  root: valuePolicy(() => toPublicRoot(state.root)),
});

const projectLiveLensSnapshot = (
  editor: Editor,
  viewState: ViewState,
  lensSession: LensSession
) =>
  withAuthoredViewRead(editor, viewState.editor ?? editor, () => {
    const baseProjection = getReadProjection(editor);
    const baseLane = baseProjection
      ? getReadProjectionLane(editor)
      : ('stored' as const);
    const baseDoc =
      baseProjection ??
      withActiveScopeFrame(
        editor,
        { lensProjection: undefined, readProjection: undefined },
        () => getEditorDocumentValue(editor)
      );
    const baseSession = getEditorSessionRecords(editor);

    return {
      baseLane,
      snap: lensSession.project(baseDoc, baseSession, baseLane),
    };
  });

const withRootRead = <T>(
  editor: Editor,
  viewState: ViewState,
  fn: () => T
): T => {
  if (!viewState.document) assertNoDocumentViewRead(editor);

  const read = () =>
    withEditorRootChildren(editor, viewState.root, () =>
      withEditorViewSelectionRead(editor, viewState.root, fn)
    );

  const { lensSession } = viewState;

  if (lensSession) {
    if (viewState.document) {
      const snap = lensSession.project(
        viewState.document,
        EMPTY_RECORD_STORE,
        'document'
      );

      return withEditorDocumentProjection(
        editor,
        snap.document,
        () =>
          withActiveScopeFrame(
            editor,
            { lensProjection: lensSession.toActiveProjection(snap) },
            read
          ),
        {
          root: viewState.root,
          selection: () => null,
        },
        'document'
      );
    }

    if (getActiveScopeFrame(editor).lensProjection?.session === lensSession) {
      return read();
    }

    return withAuthoredViewRead(editor, viewState.editor ?? editor, () => {
      const { baseLane, snap } = projectLiveLensSnapshot(
        editor,
        viewState,
        lensSession
      );

      const outerReadSelection = getActiveScopeFrame(editor).readSelection;
      const canonicalSelectionRoot = withActiveScopeFrame(
        editor,
        {
          lensProjection: undefined,
          readSelection: outerReadSelection,
        },
        () => getCurrentSelectionRoot(editor)
      );

      return withEditorDocumentProjection(
        editor,
        snap.document,
        () =>
          withActiveScopeFrame(
            editor,
            { lensProjection: lensSession.toActiveProjection(snap) },
            read
          ),
        {
          root: canonicalSelectionRoot,
          selection: () =>
            canonicalSelectionRoot === viewState.root
              ? lensSession.mapSelectionToView(
                  withActiveScopeFrame(
                    editor,
                    {
                      lensProjection: undefined,
                      readSelection: outerReadSelection,
                    },
                    () => getCurrentSelection(editor)
                  ),
                  canonicalSelectionRoot,
                  snap
                )
              : null,
        },
        baseLane
      );
    });
  }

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
      : withDocumentViewRead(viewState.editor ?? editor, () =>
          withRootRead(editor, viewState, fn)
        );
  const iterator = runStep(() => create()[Symbol.iterator]());

  return stepIteratorInFrame(iterator, runStep);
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
    withDocumentViewRead(viewState.editor ?? editor, () =>
      withRootRead(editor, viewState, () => method(...args))
    )) as TMethod;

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
  if (viewState.root === MAIN_ROOT_KEY) {
    return selection;
  }
  if (SelectionApi.isNode(selection)) {
    return selection.root === viewState.root
      ? selection
      : SelectionApi.nodes(selection.paths, {
          anchorPath: selection.anchorPath,
          focusPath: selection.focusPath,
          mode: selection.mode,
          root: viewState.root,
        });
  }
  if (SelectionApi.isGrid(selection)) {
    return selection.root === viewState.root
      ? selection
      : SelectionApi.grid({
          anchorCellPath: selection.anchorCellPath,
          focusCellPath: selection.focusCellPath,
          root: viewState.root,
        });
  }
  if (SelectionApi.isMultiRange(selection)) {
    return SelectionApi.multiRange(
      selection.ranges.map((range) =>
        withImplicitRangeRoot(range, viewState.root)
      ) as [Range, ...Range[]],
      { primaryIndex: selection.primaryIndex }
    );
  }
  if (!RangeApi.isRange(selection)) {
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

const applyViewGroupTable = <T extends object>(
  base: T,
  table: Record<string, unknown>,
  options: Readonly<{
    editor: Editor;
    omitKeys?: ReadonlySet<string>;
    preserveSemanticUpdates?: boolean;
    readScope: boolean;
    viewState: ViewState;
  }>
): Record<PropertyKey, unknown> => {
  const { editor, omitKeys, preserveSemanticUpdates, readScope, viewState } =
    options;

  const wrapMethod = (baseValue: unknown, policy: unknown): unknown => {
    if (isValuePolicy(policy)) {
      const value = policy[VIEW_VALUE];

      return preserveSemanticUpdates &&
        typeof baseValue === 'function' &&
        typeof value === 'function'
        ? preserveSemanticUpdateMethod(
            baseValue as (...args: unknown[]) => unknown,
            value as (...args: unknown[]) => unknown
          )
        : value;
    }

    if (typeof baseValue !== 'function') return baseValue;

    const baseFn = baseValue as (...args: unknown[]) => unknown;
    let wrapped: (...args: unknown[]) => unknown;

    if (policy === 'passthrough') {
      wrapped = baseFn;
    } else if (policy === 'root-read') {
      wrapped = rootMethod(editor, viewState, baseFn);
    } else if (policy === 'root-generator') {
      wrapped = rootGeneratorMethod(
        editor,
        viewState,
        baseFn as (...args: unknown[]) => Iterable<unknown>,
        readScope
      );
    } else if (isCustomPolicy(policy)) {
      wrapped = policy[VIEW_CUSTOM](baseFn);
    } else {
      throw new Error('Unhandled view method policy.');
    }

    if (preserveSemanticUpdates && wrapped !== baseFn) {
      preserveSemanticUpdateMethod(baseFn, wrapped);
    }

    return wrapped;
  };

  const buildGroup = (
    source: object,
    groupTable: Record<string, unknown>,
    skipKeys?: ReadonlySet<string>,
    freezeResult = true,
    lazyNested = false
  ): Record<PropertyKey, unknown> => {
    const out: Record<PropertyKey, unknown> = {};

    for (const key of Object.keys(groupTable)) {
      if (skipKeys?.has(key)) continue;

      const policy = groupTable[key];

      if (
        lazyNested &&
        (isCallableGroupTable(policy) || isNestedGroupTable(policy))
      ) {
        let built: unknown;
        let initialized = false;

        Object.defineProperty(out, key, {
          configurable: false,
          enumerable: true,
          get() {
            if (!initialized) {
              const baseValue = Reflect.get(source, key, source);

              if (isCallableGroupTable(policy)) {
                const callFn = wrapMethod(baseValue, policy.call) as (
                  ...args: unknown[]
                ) => unknown;
                const members = buildGroup(
                  baseValue as object,
                  policy.members,
                  undefined,
                  false
                );
                const callable = Object.assign(
                  (...args: unknown[]) => callFn(...args),
                  members
                );

                if (
                  preserveSemanticUpdates &&
                  typeof baseValue === 'function'
                ) {
                  preserveSemanticUpdateMethod(
                    baseValue as (...args: unknown[]) => unknown,
                    callable
                  );
                }
                built = Object.freeze(callable);
              } else {
                built = buildGroup(baseValue as object, policy);
              }
              initialized = true;
            }

            return built;
          },
        });
        continue;
      }

      const baseValue = Reflect.get(source, key, source);

      if (isCallableGroupTable(policy)) {
        const callFn = wrapMethod(baseValue, policy.call) as (
          ...args: unknown[]
        ) => unknown;
        const members = buildGroup(
          baseValue as object,
          policy.members,
          undefined,
          false
        );
        const callable = Object.assign(
          (...args: unknown[]) => callFn(...args),
          members
        );

        if (preserveSemanticUpdates && typeof baseValue === 'function') {
          preserveSemanticUpdateMethod(
            baseValue as (...args: unknown[]) => unknown,
            callable
          );
        }
        out[key] = Object.freeze(callable);
      } else if (isNestedGroupTable(policy)) {
        out[key] = buildGroup(baseValue as object, policy);
      } else {
        out[key] = wrapMethod(baseValue, policy);
      }
    }

    return freezeResult ? Object.freeze(out) : out;
  };

  return buildGroup(base, table, omitKeys, false, true);
};

const copyDynamicKeys = (
  target: Record<PropertyKey, unknown>,
  source: object,
  reservedKeys: ReadonlySet<string>,
  skipMaps?: ReadonlyArray<ReadonlyMap<string, unknown>>
) => {
  for (const key of Object.keys(source)) {
    if (reservedKeys.has(key) || Object.hasOwn(target, key)) continue;
    if (skipMaps?.some((map) => map.has(key))) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor) {
      Object.defineProperty(target, key, descriptor);
    }
  }
};

const projectViewLensSnapshot = (
  viewState: Pick<ViewState, 'document' | 'lensSession'>
) =>
  viewState.document
    ? getDefined(viewState.lensSession).project(
        viewState.document,
        EMPTY_RECORD_STORE,
        'document'
      )
    : getDefined(viewState.lensSession).projectCurrent('stored');

const createNodesReadTable = <V extends Value>(
  editor: Editor,
  viewState: ViewState,
  readScope: boolean
): ViewGroupTable<EditorStateNodesApi<V>> => {
  const namesItsRoot = <TEntry extends EditorElementEntry>(
    entry: TEntry | null
  ) => {
    if (!entry) return null;
    if (
      viewState.lensSession &&
      !viewState.lensSession.isRootAllowed(entry.root ?? MAIN_ROOT_KEY)
    ) {
      return null;
    }

    return viewState.root === MAIN_ROOT_KEY || entry.root === viewState.root
      ? entry
      : null;
  };

  return {
    above: 'root-read',
    block: 'root-read',
    blocks: 'root-read',
    byId: customPolicy((base) =>
      rootMethod(editor, viewState, (id: string) => namesItsRoot(base(id)))
    ),
    children: 'root-read',
    elementReadOnly: 'root-read',
    entries: 'root-generator',
    find: 'root-read',
    first: 'root-read',
    get: 'root-read',
    isContent: 'passthrough',
    isEmpty: 'passthrough',
    isSelectable: 'passthrough',
    last: 'root-read',
    leaf: 'root-read',
    levels: 'root-generator',
    next: 'root-read',
    parent: 'root-read',
    path: 'root-read',
    previous: 'root-read',
    revision: customPolicy((base) => (id: string) => {
      if (viewState.lensSession) {
        const snap = projectViewLensSnapshot(viewState);

        return readStoredElementRevision(
          editor,
          id,
          viewState.root,
          snap.document
        );
      }

      return readScope
        ? readStoredElementRevision(
            editor,
            id,
            viewState.root,
            viewState.document
          )
        : withEditorRootChildren(editor, viewState.root, () => base(id));
    }),
    some: 'root-read',
    toArray: 'root-read',
    void: 'root-read',
  };
};

const createPointsReadTable = (): ViewGroupTable<EditorStatePointsApi> => ({
  after: 'root-read',
  before: 'root-read',
  end: 'root-read',
  get: 'root-read',
  isEdge: 'root-read',
  isEnd: 'root-read',
  isStart: 'root-read',
  isWordEnd: 'root-read',
  positions: 'root-generator',
  start: 'root-read',
});

const createRangesReadTable = (): ViewGroupTable<EditorStateRangesApi> => ({
  edges: 'root-read',
  fromEntries: 'root-read',
  get: 'root-read',
  isEmpty: 'root-read',
  unhang: 'root-read',
});

const createRuntimeReadTable = <V extends Value>(
  editor: Editor,
  viewState: ViewState
): ViewGroupTable<EditorStateRuntimeApi<V>> => ({
  snapshot: customPolicy(
    (base) => () =>
      withViewSnapshot(
        withRootRead(editor, viewState, base),
        viewState,
        getCurrentSelectionRoot(editor)
      )
  ),
});

const createMarksReadCall = <V extends Value>(
  editor: Editor,
  viewState: ViewState
): ViewCallPolicy<EditorCoreStateView<V>['marks']> =>
  customPolicy(
    (base) => () =>
      withRootRead(editor, viewState, () => {
        if (getCurrentSelectionRoot(editor) !== viewState.root) {
          return null;
        }

        const selection = getCurrentSelection(editor);

        if (!selection) {
          return null;
        }

        return base();
      })
  );

const createTextReadTable = (): ViewGroupTable<EditorStateTextApi> => ({
  string: 'root-read',
});

const createUniqueReadTable = (): ViewGroupTable<EditorStateUniqueApi> => ({
  holder: 'root-read',
});

const createSelectionReadParts = <V extends Value>(
  editor: Editor,
  baseSelection: EditorStateSelectionApi<EditorSelection, V>,
  viewState: ViewState,
  getScopedState: () => EditorCoreStateView<V>
) => {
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
      withViewRange(baseSelection(), viewState, getCurrentSelectionRoot(editor))
    );
  const selectionRanges = () => {
    if (!semanticSelection()) return [];

    const projected = withRootRead(editor, viewState, () =>
      baseSelection.ranges()
    );

    return viewState.root === MAIN_ROOT_KEY
      ? projected
      : projected.map((range) => withImplicitRangeRoot(range, viewState.root));
  };
  const selectionNodes = (() =>
    getSelectionNodeEntries(
      editor,
      getScopedState(),
      semanticSelection()
    )) as EditorStateSelectionApi<EditorSelection, V>['nodes'];

  const members: ViewGroupTable<
    Omit<EditorStateSelectionApi<EditorSelection, V>, never>
  > = {
    contains: valuePolicy((target: NodeTarget) =>
      doesSelectionContain(
        { ranges: getScopedState().ranges },
        semanticSelection(),
        target,
        selectionRanges()
      )
    ),
    grid: valuePolicy((target?: GridCellSelection) =>
      getSelectionGrid(
        editor,
        target ?? semanticSelection(),
        getScopedState().value(),
        viewState.root ?? MAIN_ROOT_KEY
      )
    ),
    intersects: valuePolicy((target: NodeTarget) =>
      doesSelectionIntersect(
        { ranges: getScopedState().ranges },
        semanticSelection(),
        target,
        selectionRanges()
      )
    ),
    isAcrossBlocks: valuePolicy((options?: EditorSelectionBlockOptions) =>
      isSelectionAcrossBlocks(getScopedState(), selection(), options)
    ),
    isAtBlockEnd: valuePolicy((options?: EditorSelectionBlockOptions) =>
      isSelectionAtBlockEnd(getScopedState(), selection(), options)
    ),
    isAtBlockStart: valuePolicy((options?: EditorSelectionBlockOptions) =>
      isSelectionAtBlockStart(getScopedState(), selection(), options)
    ),
    isCollapsed: valuePolicy(() => {
      const projected = selection();

      return projected ? RangeApi.isCollapsed(projected) : false;
    }),
    isExpanded: valuePolicy(() => {
      const projected = selection();

      return projected ? RangeApi.isExpanded(projected) : false;
    }),
    isValid: 'root-read',
    isWithinBlock: valuePolicy((options?: EditorSelectionBlockOptions) =>
      isSelectionWithinBlock(getScopedState(), selection(), options)
    ),
    nodeMode: valuePolicy(() => {
      const current = semanticSelection();

      return SelectionApi.isNode(current) ? current.mode : null;
    }),
    nodes: valuePolicy(selectionNodes),
    ranges: valuePolicy(selectionRanges),
    value: valuePolicy(semanticSelection),
  };

  return {
    call: valuePolicy(selection),
    members,
  };
};

const createLastCommitPolicy = <V extends Value>(
  editor: Editor,
  viewState: ViewState
): ViewMethodPolicy<EditorCoreStateView<V>['lastCommit']> => {
  if (viewState.document) {
    return valuePolicy((): EditorCommit<V> | null => null);
  }
  const activeLensSession = viewState.lensSession;

  if (activeLensSession) {
    return valuePolicy((): EditorCommit<V> | null =>
      readLensLastVisibleCommit(
        editor,
        viewState,
        viewState.editor as Editor<V> | null,
        activeLensSession
      )
    );
  }

  return customPolicy((base) => (): EditorCommit<V> | null => {
    const commit = base();

    return commit
      ? getAuthoredViewCommit(viewState.editor ?? editor, commit)
      : null;
  });
};

const createViewPageReader = (
  editor: Editor,
  viewState: ViewState,
  readChildren: () => readonly Descendant[]
) => rootMethod(editor, { ...viewState, root: MAIN_ROOT_KEY }, readChildren);

const withViewReadState = <V extends Value>(
  editor: Editor,
  state: EditorStateView<V, any>,
  viewState: ViewState
): EditorStateView<V, any> => {
  let scopedState: EditorStateView<V, any>;
  const viewDocument = viewState.document;
  const { lensSession } = viewState;
  const selectionParts = createSelectionReadParts<V>(
    editor,
    state.selection,
    viewState,
    () => scopedState
  );

  const readLensSnap = (): LensProjectionSnapshot => {
    if (!lensSession) {
      throw new Error('Expected active lens session.');
    }

    if (viewDocument) {
      return lensSession.project(viewDocument, EMPTY_RECORD_STORE, 'document');
    }

    const activeLens = getActiveScopeFrame(editor).lensProjection;

    if (
      activeLens &&
      activeLens.session === lensSession &&
      activeLens.snapshot
    ) {
      return activeLens.snapshot as LensProjectionSnapshot;
    }

    return projectLiveLensSnapshot(editor, viewState, lensSession).snap;
  };

  const readStateTable: ViewGroupTable<EditorCoreReadState<V>, 'schema'> = {
    children: valuePolicy(
      rootMethod(editor, viewState, () =>
        viewState.root === MAIN_ROOT_KEY
          ? state.children()
          : state.root(viewState.root)
      )
    ),
    fragment: 'root-read',
    getField: lensSession
      ? valuePolicy((field) => {
          if (lensSession.getStateFieldsPolicy() === 'deny') {
            return readStateFieldFromDocumentValue(
              editor,
              field,
              EMPTY_LENS_FIELD_DOC
            );
          }

          return readStateFieldFromDocumentValue(
            editor,
            field,
            readLensSnap().document
          );
        })
      : viewDocument
        ? valuePolicy((field) =>
            readStateFieldFromDocumentValue(editor, field, viewDocument)
          )
        : 'passthrough',
    index: 'root-read',
    key: 'root-read',
    lastCommit: createLastCommitPolicy<V>(editor, viewState),
    marks: createMarksReadCall<V>(editor, viewState),
    nodes: createNodesReadTable<V>(editor, viewState, true),
    persisted: lensSession
      ? valuePolicy((options?: Readonly<{ selection?: boolean }>) => {
          const schemaId =
            viewState.documentSchema ?? editor.read.schema.identity();

          if (viewDocument) {
            const snap = readLensSnap();

            if (!options?.selection) {
              return Object.freeze({
                document: snap.document,
                schema: schemaId,
              }) as unknown as PersistedDocument<ReadValue<V>>;
            }

            return Object.freeze({
              document: snap.document,
              schema: schemaId,
              selection: null,
            }) as unknown as PersistedDocument<ReadValue<V>>;
          }

          return withRootRead(editor, viewState, () => {
            const snap = readLensSnap();

            if (!options?.selection) {
              return Object.freeze({
                document: snap.document,
                schema: schemaId,
              }) as unknown as PersistedDocument<ReadValue<V>>;
            }

            return Object.freeze({
              document: snap.document,
              schema: schemaId,
              selection: getCurrentSelection(editor),
            }) as unknown as PersistedDocument<ReadValue<V>>;
          });
        })
      : viewDocument
        ? valuePolicy(
            (options?: Readonly<{ selection?: boolean }>) =>
              Object.freeze({
                document: viewDocument,
                schema:
                  viewState.documentSchema ?? editor.read.schema.identity(),
                ...(options?.selection ? { selection: null } : {}),
              }) as unknown as PersistedDocument<ReadValue<V>>
          )
        : 'passthrough',
    points: createPointsReadTable(),
    ranges: createRangesReadTable(),
    records: lensSession
      ? {
          count: valuePolicy(
            (set: Parameters<EditorStateRecordsApi['count']>[0]) =>
              readLensSnap().recordsApi.count(set)
          ),
          entries: valuePolicy(((
            set: Parameters<EditorStateRecordsApi['entries']>[0]
          ) =>
            readLensSnap().recordsApi.entries(
              set
            )) as EditorStateRecordsApi['entries']),
          get: valuePolicy(((
            set: Parameters<EditorStateRecordsApi['get']>[0],
            id: string
          ) =>
            readLensSnap().recordsApi.get(
              set,
              id
            )) as EditorStateRecordsApi['get']),
          has: valuePolicy(
            (set: Parameters<EditorStateRecordsApi['has']>[0], id: string) =>
              readLensSnap().recordsApi.has(set, id)
          ),
          ids: valuePolicy((set: Parameters<EditorStateRecordsApi['ids']>[0]) =>
            readLensSnap().recordsApi.ids(set)
          ),
          ordered: valuePolicy(((
            set: Parameters<EditorStateRecordsApi['ordered']>[0]
          ) =>
            readLensSnap().recordsApi.ordered(
              set
            )) as EditorStateRecordsApi['ordered']),
          referencing: valuePolicy(
            (
              targetSet: Parameters<EditorStateRecordsApi['referencing']>[0],
              targetId: string,
              options?: Parameters<EditorStateRecordsApi['referencing']>[2]
            ) =>
              readLensSnap().recordsApi.referencing(
                targetSet,
                targetId,
                options
              )
          ),
          violations: valuePolicy(
            (filter?: Parameters<EditorStateRecordsApi['violations']>[0]) =>
              readLensSnap().recordsApi.violations(filter)
          ),
        }
      : viewDocument
        ? (() => {
            const frozenRecords = createEditorRecordsReadApi(
              (scope) =>
                scope === 'session'
                  ? EMPTY_RECORD_STORE
                  : getValueRecords(viewDocument),
              () => getCompiledEditorSchema(editor)
            );

            return {
              count: valuePolicy(frozenRecords.count),
              entries: valuePolicy(frozenRecords.entries),
              get: valuePolicy(frozenRecords.get),
              has: valuePolicy(frozenRecords.has),
              ids: valuePolicy(frozenRecords.ids),
              ordered: valuePolicy(frozenRecords.ordered),
              referencing: valuePolicy(frozenRecords.referencing),
              violations: valuePolicy(frozenRecords.violations),
            };
          })()
        : {
            count: 'passthrough',
            entries: 'passthrough',
            get: 'passthrough',
            has: 'passthrough',
            ids: 'passthrough',
            ordered: 'passthrough',
            referencing: 'passthrough',
            violations: 'passthrough',
          },
    revision: valuePolicy(() =>
      readStoredDocumentRevision(
        editor,
        lensSession ? readLensSnap().document : viewState.document
      )
    ),
    root: 'root-read',
    roots: lensSession
      ? customPolicy((base) =>
          rootMethod(editor, viewState, () =>
            base().filter((entry) => lensSession.isRootAllowed(entry.root))
          )
        )
      : 'root-read',
    runtime: createRuntimeReadTable<V>(editor, viewState),
    schema: 'passthrough',
    selection: {
      [VIEW_CALLABLE]: true,
      call: selectionParts.call,
      members: selectionParts.members,
    },
    slice: {
      export: 'root-read',
      fit: customPolicy((base) => (slice, options) => {
        const run = () =>
          runRootTransform(editor, viewState, () => base(slice, options));

        if (options?.at !== undefined) return run();

        return runWithViewSelection(editor, viewState, run) ?? false;
      }),
      fitContent: customPolicy(
        (base) => (slice, options) =>
          runRootTransform(editor, viewState, () => base(slice, options))
      ),
      get: 'root-read',
    },
    text: createTextReadTable(),
    transaction: {
      [VIEW_CALLABLE]: true,
      call: customPolicy((base) => (fn) => {
        const run = () =>
          runRootTransform(editor, viewState, () =>
            base((tx) => fn(withViewSpecTransaction(editor, tx, viewState)))
          );

        return lensSession
          ? withActiveScopeFrame(
              editor,
              {
                lensProjection: undefined,
                readProjection: undefined,
                readProjectionRoot: undefined,
                readSelection: undefined,
              },
              run
            )
          : withRootRead(editor, viewState, run);
      }),
      members: {
        extend: customPolicy((base) => (spec, fn) => {
          const run = () =>
            runRootTransform(editor, viewState, () =>
              base(spec, (tx) =>
                fn(withViewSpecTransaction(editor, tx, viewState))
              )
            );

          return lensSession
            ? withActiveScopeFrame(
                editor,
                {
                  lensProjection: undefined,
                  readProjection: undefined,
                  readProjectionRoot: undefined,
                  readSelection: undefined,
                },
                run
              )
            : withRootRead(editor, viewState, run);
        }),
      },
    },
    unique: createUniqueReadTable(),
    value: lensSession
      ? valuePolicy(
          () =>
            readLensSnap().document as unknown as EditorDocumentValue<
              ReadValue<V>
            >
        )
      : viewDocument
        ? valuePolicy(
            () => viewDocument as unknown as EditorDocumentValue<ReadValue<V>>
          )
        : 'passthrough',
    view: createViewApiTable(viewState),
  };

  const built = applyViewGroupTable(
    state as unknown as EditorCoreReadState<V>,
    readStateTable as unknown as Record<string, unknown>,
    {
      editor,
      readScope: true,
      viewState,
    }
  );

  built[VIEW_PAGE] = createViewPageReader(editor, viewState, state.children);
  const readRegistry = getPluginRegistry(editor);
  copyDynamicKeys(built, state, new Set(Object.keys(readStateTable)), [
    readRegistry.stateGroups,
  ]);
  scopedState = Object.freeze(built) as unknown as EditorStateView<V, any>;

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
  let scopedTx: EditorUpdateTransaction<V, any>;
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
  const replaceValue = (
    rawInput: SnapshotInput<V>,
    options?: ValueReplaceOptions
  ) => {
    if (isProposeOnlyPresentation(viewState.presentation)) {
      refuseWritePolicy('value.replace');
    }
    if (options?.records === 'replace') {
      if (viewState.root !== MAIN_ROOT_KEY) {
        throw new Error(
          'Cannot replace document records through a named-root view.'
        );
      }
      runRootTransform(editor, viewState, () => {
        replaceTransformedSnapshot(editor, rawInput, undefined, options);
      });
      return;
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
      const rawSelection: unknown = selectionInput;
      const selection =
        selectionInput &&
        selectionInput !== 'start' &&
        selectionInput !== 'end' &&
        viewState.root !== MAIN_ROOT_KEY
          ? SelectionApi.isSelection(selectionInput)
            ? normalizeSelectionRoot(selectionInput, viewState.root)
            : RangeApi.isRange(rawSelection)
              ? SelectionApi.text({
                  anchor: {
                    ...rawSelection.anchor,
                    root: viewState.root,
                  },
                  focus: { ...rawSelection.focus, root: viewState.root },
                })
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

  const selectionParts = createSelectionReadParts<V>(
    editor,
    transaction.selection,
    viewState,
    () => scopedTx as unknown as EditorCoreStateView<V>
  );
  const nodesReadTable = createNodesReadTable<V>(editor, viewState, false);

  const txTable: ViewGroupTable<EditorCoreUpdateTransaction<V>, 'schema'> = {
    anchor: customPolicy(
      (base) => (value, anchorOptions) =>
        runRootTransform(editor, viewState, () => base(value, anchorOptions))
    ),
    annotations: {
      get: 'passthrough',
      set: 'passthrough',
    },
    blocks: {
      duplicate: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      insert: customPolicy(
        (base) => (nodes, options) =>
          runImplicitSelectionMutation(
            { at: options?.at ?? options?.after ?? options?.before },
            () => base(nodes, options)
          )
      ),
      reset: customPolicy(
        (base) => (options) =>
          runImplicitSelectionMutation(options, () => base(options)) ?? false
      ),
      set: customPolicy(
        (base) => (props, options) =>
          runImplicitSelectionMutation(options, () => base(props, options)) ??
          false
      ),
      toggle: customPolicy(
        (base) => (props, options) =>
          runImplicitSelectionMutation(options, () => base(props, options)) ??
          false
      ),
    },
    break: {
      exit: customPolicy(
        (base) => (options) =>
          runSelectionMutation(() => base(options)) ?? false
      ),
      insert: customPolicy((base) => () => {
        runSelectionMutation(base);
      }),
      insertSoft: customPolicy((base) => () => {
        runSelectionMutation(base);
      }),
    },
    changes: {
      apply: 'passthrough',
    },
    children: valuePolicy(
      rootMethod(editor, viewState, () =>
        viewState.root === MAIN_ROOT_KEY
          ? transaction.children()
          : transaction.root(viewState.root)
      )
    ),
    effects: {
      all: 'passthrough',
      emit: 'passthrough',
    },
    fragment: 'root-read',
    getField: 'passthrough',
    index: 'root-read',
    key: 'root-read',
    lastCommit: createLastCommitPolicy<V>(editor, viewState),
    marks: {
      [VIEW_CALLABLE]: true,
      call: createMarksReadCall<V>(editor, viewState),
      members: {
        add: customPolicy((base) => (key, value) => {
          runSelectionMutation(() => {
            base(key, value);
          });
        }),
        remove: customPolicy((base) => (key) => {
          runSelectionMutation(() => {
            base(key);
          });
        }),
        set: customPolicy((base) => (marks) => {
          runSelectionMutation(() => {
            base(marks);
          });
        }),
        toggle: customPolicy((base) => (key, value) => {
          runSelectionMutation(() => {
            base(key, value);
          });
        }),
      },
    },
    nodes: {
      ...nodesReadTable,
      insert: customPolicy((base) => (...args: Parameters<typeof base>) => {
        runImplicitSelectionMutation(args[1], () => {
          base(...args);
        });
      }),
      lift: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      merge: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      move: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      remove: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      replace: customPolicy(
        (base) => (nodes, options) =>
          runImplicitSelectionMutation({ at: options.at }, () =>
            base(nodes, options)
          ) ?? false
      ),
      replaceChildren: customPolicy(
        (base) =>
          ((arg: readonly unknown[], options?: { at?: unknown }) => {
            runImplicitSelectionMutation(
              {
                at:
                  options && 'at' in options
                    ? options.at
                    : (arg as ReadonlyArray<{ at?: unknown }>)[0]?.at,
              },
              () => {
                (base as (a: unknown, b?: unknown) => void)(arg, options);
              }
            );
          }) as typeof base
      ),
      set: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[1], () => {
              base(...args);
            });
          }) as typeof base
      ),
      split: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[0], () => {
              base(...args);
            });
          }) as typeof base
      ),
      unset: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) => {
            runImplicitSelectionMutation(args[1], () => {
              base(...args);
            });
          }) as typeof base
      ),
      unwrap: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) =>
            runImplicitSelectionMutation(args[0], () => base(...args)) ??
            false) as typeof base
      ),
      wrap: customPolicy(
        (base) =>
          ((...args: Parameters<typeof base>) =>
            runImplicitSelectionMutation(args[1], () => base(...args)) ??
            false) as typeof base
      ),
    },
    plugins: {
      has: 'passthrough',
      reconfigure: 'passthrough',
    },
    points: createPointsReadTable(),
    ranges: createRangesReadTable(),
    records: {
      count: 'passthrough',
      drop: 'passthrough',
      entries: 'passthrough',
      get: 'passthrough',
      has: 'passthrough',
      ids: 'passthrough',
      ordered: 'passthrough',
      patch: 'passthrough',
      put: 'passthrough',
      referencing: 'passthrough',
      violations: 'passthrough',
    },
    revision: 'passthrough',
    root: 'root-read',
    roots: {
      [VIEW_CALLABLE]: true,
      call: 'root-read',
      members: {
        create: 'passthrough',
        delete: 'passthrough',
        fork: customPolicy((base) => (root, options) => {
          runRootTransform(editor, viewState, () => {
            base(root, options);
          });
        }),
        replace: 'passthrough',
      },
    },
    runtime: createRuntimeReadTable<V>(editor, viewState),
    schema: 'passthrough',
    selection: {
      [VIEW_CALLABLE]: true,
      call: selectionParts.call,
      members: {
        ...selectionParts.members,
        collapse: customPolicy((base) => (options) => {
          runSelectionMutation(() => {
            base(options);
          });
        }),
        move: customPolicy((base) => (options) => {
          runSelectionMutation(() => {
            base(options);
          });
        }),
        set: customPolicy((base) => (target) => {
          if (target == null) {
            runSelectionMutation(() => {
              base(null);
            });
            return;
          }

          runRootTransform(editor, viewState, () => {
            base(target);
          });
        }),
        setNodes: customPolicy((base) => (targets, options) => {
          runRootTransform(editor, viewState, () => {
            base(targets, options);
          });
        }),
        setPoint: customPolicy((base) => (props, options) => {
          runSelectionMutation(() => {
            base(props, options);
          });
        }),
      },
    },
    setField: 'passthrough',
    slice: {
      delete: customPolicy((base) => (options) => {
        runImplicitSelectionMutation(options, () => {
          base(options);
        });
      }),
      get: 'root-read',
      replace: customPolicy(
        (base) => (slice, options) =>
          runImplicitSelectionMutation(options, () => base(slice, options)) ??
          false
      ),
    },
    tags: {
      add: 'passthrough',
      has: 'passthrough',
    },
    text: {
      ...createTextReadTable(),
      delete: customPolicy((base) => (options) => {
        runImplicitSelectionMutation(options, () => {
          base(options);
        });
      }),
      deleteBackward: customPolicy((base) => (options) => {
        runSelectionMutation(() => {
          base(options);
        });
      }),
      deleteForward: customPolicy((base) => (options) => {
        runSelectionMutation(() => {
          base(options);
        });
      }),
      insert: customPolicy((base) => (text, options) => {
        runImplicitSelectionMutation(options, () => {
          base(text, options);
        });
      }),
    },
    unique: createUniqueReadTable(),
    value: {
      [VIEW_CALLABLE]: true,
      call: 'passthrough',
      members: {
        replace: valuePolicy(replaceValue),
      },
    },
    view: createViewApiTable(viewState),
  };

  const omitKeys = Object.hasOwn(transaction, 'plugins')
    ? undefined
    : new Set(['plugins']);
  const built = applyViewGroupTable(
    transaction as unknown as EditorCoreUpdateTransaction<V>,
    txTable as unknown as Record<string, unknown>,
    {
      editor,
      omitKeys,
      preserveSemanticUpdates: true,
      readScope: false,
      viewState,
    }
  );

  if (getViewEditor) {
    built.command = ((definition, input) => {
      const viewEditor = getViewEditor();

      if (!viewEditor) {
        throw new Error('Editor view is not initialized.');
      }

      return Reflect.apply(
        getEditorRuntime(viewEditor).runCommand,
        getEditorRuntime(viewEditor),
        [definition, input]
      );
    }) as EditorUpdateTransaction<V, any>['command'];
  }

  built[VIEW_PAGE] = createViewPageReader(
    editor,
    viewState,
    transaction.children
  );
  const txRegistry = getPluginRegistry(editor);
  copyDynamicKeys(
    built,
    transaction,
    new Set([...Object.keys(txTable), 'command', 'persisted', 'plugin']),
    [txRegistry.stateGroups, txRegistry.txGroups]
  );
  scopedTx = Object.freeze(built) as unknown as EditorUpdateTransaction<V, any>;

  const effectiveTx = viewState.lensSession
    ? getLensRuntimeHost().wrapLensTransaction(
        editor,
        scopedTx,
        transaction,
        viewState.lensSession,
        viewState.root
      )
    : scopedTx;

  return createEditorViewTransactionState(
    viewState.editor ?? editor,
    effectiveTx,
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
  WeakMap<ViewState, ProjectedViewCommit | null>
>();

const resolveLensCommitStream = <V extends Value>(
  editor: Editor<V>,
  viewState: ViewState,
  viewEditor: Editor<V> | null,
  sourceChange: EditorCommit<V>
): Readonly<{ commit: EditorCommit<V>; streamKey: object | undefined }> => {
  const commit = getAuthoredViewCommit(viewEditor ?? editor, sourceChange);

  return {
    commit,
    streamKey: commit === sourceChange ? undefined : viewState.presentation,
  };
};

const readLensLastVisibleCommit = <V extends Value>(
  editor: Editor<V>,
  viewState: ViewState,
  viewEditor: Editor<V> | null,
  activeLens: NonNullable<ViewState['lensSession']>
): EditorCommit<V> | null => {
  const ownerLast = editor.read.lastCommit();

  if (!ownerLast) {
    return activeLens.getLastVisibleCommit(null) as EditorCommit<V> | null;
  }

  const { commit, streamKey } = resolveLensCommitStream(
    editor,
    viewState,
    viewEditor,
    ownerLast
  );

  return activeLens.getLastVisibleCommit(
    commit,
    streamKey
  ) as EditorCommit<V> | null;
};

const projectViewCommit = <V extends Value>(
  editor: Editor<V>,
  viewState: ViewState,
  getViewEditor: () => Editor<V> | null,
  sourceChange: EditorCommit<V>
): ProjectedViewCommit<V> | null => {
  let byView = PROJECTED_VIEW_COMMITS.get(sourceChange);

  if (byView?.has(viewState)) {
    return (byView.get(viewState) ?? null) as ProjectedViewCommit<V> | null;
  }

  const resolved = resolveLensCommitStream(
    editor,
    viewState,
    getViewEditor(),
    sourceChange
  );
  let { commit } = resolved;

  if (viewState.lensSession) {
    const lensProjected = viewState.lensSession.projectCommit(
      commit,
      resolved.streamKey
    );

    if (!lensProjected) {
      if (!byView) {
        byView = new WeakMap();
        PROJECTED_VIEW_COMMITS.set(sourceChange, byView);
      }
      byView.set(viewState, null);
      return null;
    }
    commit = lensProjected;
  }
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

export const projectLiveEditorViewCommit = <V extends Value>(
  editor: Editor<V>,
  sourceChange: EditorCommit<V>
): EditorCommit<V> | null => {
  const runtime = hasEditorRuntime(editor) ? getEditorRuntime(editor) : null;
  const viewState = runtime ? VIEW_STATES.get(runtime) : undefined;

  if (!viewState) return sourceChange;
  if (viewState.document) return null;
  if (!viewState.lensSession) {
    return getAuthoredViewCommit(editor, sourceChange);
  }

  const owner = getEditorRuntimeOwner(editor) as Editor<V>;

  return (
    projectViewCommit(owner, viewState, () => editor, sourceChange)?.commit ??
    null
  );
};

type ProjectedEditorViewCommit<V extends Value = Value> = {
  commit: EditorCommit<V>;
  getBeforeSnapshot: () => EditorSnapshot<V>;
  getSnapshot: () => EditorSnapshot<V>;
};

export const projectEditorViewCommit = <V extends Value>(
  editor: Editor<V>,
  sourceChange: EditorCommit<V>
): ProjectedEditorViewCommit<V> => {
  const runtime = hasEditorRuntime(editor) ? getEditorRuntime(editor) : null;
  const viewState = runtime ? VIEW_STATES.get(runtime) : undefined;

  if (!viewState) {
    let beforeSnapshot: EditorSnapshot<V> | undefined;
    let snapshot: EditorSnapshot<V> | undefined;

    return {
      commit: sourceChange,
      getBeforeSnapshot: () =>
        (beforeSnapshot ??= getEditorCommitSnapshot(
          sourceChange,
          MAIN_ROOT_KEY,
          'before'
        )),
      getSnapshot: () =>
        (snapshot ??= getEditorCommitSnapshot(
          sourceChange,
          MAIN_ROOT_KEY,
          'after'
        )),
    };
  }

  const owner = getEditorRuntimeOwner(editor) as Editor<V>;
  const projected = projectViewCommit(
    owner,
    viewState,
    () => editor,
    sourceChange
  );

  if (!projected) {
    let beforeSnapshot: EditorSnapshot<V> | undefined;
    let snapshot: EditorSnapshot<V> | undefined;
    const activeLens = viewState.lensSession;
    const { streamKey } = resolveLensCommitStream(
      owner,
      viewState,
      editor,
      sourceChange
    );
    const lastVisible = activeLens
      ? readLensLastVisibleCommit(owner, viewState, editor, activeLens)
      : undefined;

    if (activeLens && !lastVisible) {
      const snap = activeLens.project(
        viewState.document ??
          withActiveScopeFrame(
            owner,
            { lensProjection: undefined, readProjection: undefined },
            () => getEditorDocumentValue(owner)
          ),
        viewState.document
          ? EMPTY_RECORD_STORE
          : getEditorSessionRecords(owner),
        viewState.document ? 'document' : 'stored'
      );
      const emptyCommit = activeLens.createEmptyProjectedCommit<V>(
        snap,
        sourceChange.tags,
        streamKey
      );

      return {
        commit: emptyCommit,
        getBeforeSnapshot: () =>
          (beforeSnapshot ??= withViewSnapshot(
            getEditorCommitSnapshot(emptyCommit, viewState.root, 'before'),
            viewState,
            viewState.root
          )),
        getSnapshot: () =>
          (snapshot ??= withViewSnapshot(
            getEditorCommitSnapshot(emptyCommit, viewState.root, 'after'),
            viewState,
            viewState.root
          )),
      };
    }

    const fallbackCommit = lastVisible ?? sourceChange;

    return {
      commit: fallbackCommit,
      getBeforeSnapshot: () =>
        (beforeSnapshot ??= withViewSnapshot(
          getEditorCommitSnapshot(fallbackCommit, viewState.root, 'before'),
          viewState,
          viewState.root
        )),
      getSnapshot: () =>
        (snapshot ??= withViewSnapshot(
          getEditorCommitSnapshot(fallbackCommit, viewState.root, 'after'),
          viewState,
          viewState.root
        )),
    };
  }
  let beforeSnapshot: EditorSnapshot<V> | undefined;

  return {
    commit: projected.commit,
    getBeforeSnapshot: () =>
      (beforeSnapshot ??= withViewSnapshot(
        getEditorCommitSnapshot(projected.commit, viewState.root, 'before'),
        viewState,
        viewState.root
      )),
    getSnapshot: projected.getSnapshot,
  };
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

  if (!projected) return;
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

        if (!projected) return;
        const viewContext = {
          commit: projected.commit,
          editor: getViewEditor() ?? editor,
          snapshot: projected.getSnapshot(),
        } as EditorCommitContext<Editor<V>>;

        handler(viewContext);
      });
    },
  });

const cloneLensDraftScope = (
  source: ActiveLensDraftScope
): ActiveLensDraftScope => {
  const authorizedRecordCreates = new Map<string, Map<string, Set<string>>>();

  for (const [setName, creates] of source.authorizedRecordCreates) {
    const clonedSet = new Map<string, Set<string>>();

    for (const [id, fields] of creates) {
      clonedSet.set(id, new Set(fields));
    }
    authorizedRecordCreates.set(setName, clonedSet);
  }

  const authorizedRecordDrops = new Map<string, Set<string>>();

  for (const [setName, drops] of source.authorizedRecordDrops) {
    authorizedRecordDrops.set(setName, new Set(drops));
  }

  return {
    authorizedRecordCreates,
    authorizedRecordDrops,
    beforeDoc: source.beforeDoc,
    beforeSessionRecords: source.beforeSessionRecords,
    beforeSnapshot: source.beforeSnapshot,
    liftedChangeBypass: source.liftedChangeBypass,
    pinnedSubtrees: new Map(source.pinnedSubtrees),
    session: source.session,
  };
};

const withLensDraftScope = <V extends Value, T>(
  editor: Editor<V>,
  viewState: ViewState,
  dryRun: boolean,
  runInner: () => T
): T => {
  if (!viewState.lensSession) return runInner();

  const runUnprojected = () =>
    withActiveScopeFrame(
      editor,
      {
        lensProjection: undefined,
        readProjection: undefined,
        readProjectionRoot: undefined,
        readSelection: undefined,
      },
      runInner
    );

  const ownerStore = getOwnerStore(editor);
  const prevDraft = ownerStore.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

  if (!dryRun && prevDraft && prevDraft.session === viewState.lensSession) {
    return runUnprojected();
  }

  let draftScope: ActiveLensDraftScope;

  if (dryRun && prevDraft && prevDraft.session === viewState.lensSession) {
    draftScope = cloneLensDraftScope(prevDraft);
  } else {
    const beforeDoc = withActiveScopeFrame(
      editor,
      { lensProjection: undefined, readProjection: undefined },
      () => getEditorDocumentValue(editor)
    );
    const beforeSessionRecords = getEditorSessionRecords(editor);
    const beforeSnapshot = viewState.lensSession.project(
      beforeDoc,
      beforeSessionRecords,
      'stored'
    );

    draftScope = {
      authorizedRecordCreates: new Map(),
      authorizedRecordDrops: new Map(),
      beforeDoc,
      beforeSessionRecords,
      beforeSnapshot,
      liftedChangeBypass: false,
      pinnedSubtrees: new Map(),
      session: viewState.lensSession,
    };
  }

  ownerStore.draft.activeLensDraft = draftScope;
  try {
    const result = runUnprojected();

    if (!dryRun && prevDraft) {
      mergeLensDraftAuthorizations(prevDraft, draftScope);
    }

    return result;
  } finally {
    ownerStore.draft.activeLensDraft = prevDraft;
  }
};

const mergeLensDraftAuthorizations = (
  target: ActiveLensDraftScope,
  source: ActiveLensDraftScope
): void => {
  for (const [setName, creates] of source.authorizedRecordCreates) {
    let dest = target.authorizedRecordCreates.get(setName);

    if (!dest) {
      dest = new Map();
      target.authorizedRecordCreates.set(setName, dest);
    }
    for (const [id, fields] of creates) {
      const existing = dest.get(id);

      if (!existing) {
        dest.set(id, new Set(fields));
      } else {
        for (const f of fields) existing.add(f);
      }
    }
  }
  for (const [setName, drops] of source.authorizedRecordDrops) {
    let dest = target.authorizedRecordDrops.get(setName);

    if (!dest) {
      dest = new Set();
      target.authorizedRecordDrops.set(setName, dest);
    }
    for (const id of drops) dest.add(id);
  }
};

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
        withViewReadState<V>(editor, state, viewState),
        viewState.presentation
      );
    }

    return getDefined(cachedViewState);
  };

  const runtimeTable: ViewGroupTable<
    InternalEditorRuntime<V>,
    'mountedIn' | 'ownerRuntime' | 'policySource' | 'presentation' | 'schema'
  > = {
    above: 'root-read',
    after: 'root-read',
    before: 'root-read',
    can: valuePolicy((fn, canOptions) => {
      if (isViewReadOnly(viewState)) return false;

      const confined = isProposeOnlyPresentation(viewState.presentation);

      if (confined && !hasAuthoredRuntime(editor)) {
        throw new Error(
          'A propose-only view requires the authored plugin to be installed.'
        );
      }

      const tags =
        confined || canOptions?.tags
          ? [
              ...(canOptions?.tags ?? []),
              ...(confined ? (['history-skip'] as const) : []),
            ]
          : undefined;

      const runCan = () => {
        const runInner = () =>
          baseRuntime.can(
            (transaction) =>
              fn(
                withViewTransaction(
                  editor,
                  transaction as unknown as EditorUpdateTransaction<V, any>,
                  viewState,
                  getViewEditor
                )
              ),
            {
              ...canOptions,
              placement: viewState.presentation,
              root: viewState.root,
              tags,
            }
          );

        return withLensDraftScope(editor, viewState, true, runInner);
      };
      const activeView = getViewEditor() ?? editor;
      const targetRuntime = getViewEditor()
        ? getTargetRuntime(getDefined(getViewEditor()))
        : null;

      if (targetRuntime) {
        return withAuthoredUpdateView(editor, activeView, () =>
          withEditorTargetRuntime(editor, targetRuntime, runCan)
        );
      }

      if (viewState.root !== MAIN_ROOT_KEY) {
        return withAuthoredUpdateView(editor, activeView, () =>
          withEditorTargetRuntime(editor, null, runCan)
        );
      }

      return withAuthoredUpdateView(editor, activeView, runCan);
    }),
    edges: 'root-read',
    elementReadOnly: 'root-read',
    first: 'root-read',
    fragment: 'root-read',
    getChildList: 'root-read',
    getChildren: 'root-read',
    getFragment: 'root-read',
    getLastCommit: customPolicy((base) => () => {
      if (viewState.document) return null;
      if (viewState.lensSession) {
        return readLensLastVisibleCommit(
          editor,
          viewState,
          getViewEditor(),
          viewState.lensSession
        );
      }

      const commit = base();

      return commit
        ? getAuthoredViewCommit(getViewEditor() ?? editor, commit)
        : null;
    }),
    getNodeKey: 'root-read',
    getPathByNodeKey: 'root-read',
    getSelection: customPolicy(
      (base) => () =>
        withDocumentViewRead(getViewEditor() ?? editor, () =>
          withRootRead(editor, viewState, () =>
            withViewSelection(
              base(),
              viewState,
              getCurrentSelectionRoot(editor)
            )
          )
        )
    ),
    getSnapshot: customPolicy(
      (base) => () =>
        withDocumentViewRead(getViewEditor() ?? editor, () =>
          withRootRead(editor, viewState, () =>
            withViewSnapshot(base(), viewState, getCurrentSelectionRoot(editor))
          )
        )
    ),
    hasBlocks: 'passthrough',
    hasInlines: 'passthrough',
    hasPath: 'root-read',
    hasSurface: valuePolicy(() => isShown(viewState)),
    hasTexts: 'passthrough',
    install: 'passthrough',
    isBlock: 'passthrough',
    isEdge: 'root-read',
    isEmpty: 'passthrough',
    isEnd: 'root-read',
    isStart: 'root-read',
    last: 'root-read',
    leaf: 'root-read',
    levels: 'root-generator',
    mountedIn: valuePolicy(viewState.mountedIn),
    next: 'root-read',
    ownerRuntime: valuePolicy(viewState.document ? undefined : baseRuntime),
    parent: 'root-read',
    path: 'root-read',
    point: 'root-read',
    policySource: valuePolicy(viewState.policySource),
    positions: 'root-generator',
    preparePluginPublication: 'passthrough',
    presentation: valuePolicy(viewState.presentation),
    previous: 'root-read',
    range: 'root-read',
    read: valuePolicy((fn) => {
      if (!viewState.document) assertNoDocumentViewRead(editor);

      return withDocumentViewRead(getViewEditor() ?? editor, () =>
        baseRuntime.read((state) =>
          withActiveReadViewScope(
            editor,
            (inner) => withRootRead(editor, viewState, inner),
            () => fn(projectState(state))
          )
        )
      );
    }),
    registerSurface: valuePolicy((readOnly) => {
      const kind = readOnly ? 'readOnly' : 'writable';

      viewState.surfaces[kind] += 1;

      return () => {
        viewState.surfaces[kind] -= 1;
      };
    }),
    runCommand: valuePolicy(
      createCommandDispatch(() => {
        assertViewWritable(viewState);

        const viewEditor = getViewEditor();

        if (!viewEditor) {
          throw new Error('Editor view is not initialized.');
        }

        return viewEditor;
      })
    ),
    schema: 'passthrough',
    getViewState: valuePolicy((key) =>
      key === 'composing'
        ? (viewFocus(viewState)?.composing ?? false)
        : key === 'focused'
          ? (viewFocus(viewState)?.focused ?? false)
          : isViewReadOnly(viewState)
    ),
    setViewState: valuePolicy((key, value) => {
      if (viewState.document) return false;
      if (key === 'readOnly') {
        const changed = viewState.readOnly !== value;
        viewState.readOnly = value;
        return changed;
      }
      if (!ownsFocus(viewState)) return false;

      const changed = viewState[key] !== value;
      viewState[key] = value;
      return changed;
    }),
    shouldMergeNodesRemovePrevNode: 'passthrough',
    string: 'root-read',
    subscribe: valuePolicy((listener) => {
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
    }),
    subscribeCommit: valuePolicy((listener) => {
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
    }),
    subscribeFence: valuePolicy((listener) => {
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
    }),
    unhangRange: 'root-read',
    update: valuePolicy((fn, updateOptions) => {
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

      const runUpdate = () => {
        const runInner = () =>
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
                  withViewUpdateContext(
                    editor,
                    context,
                    viewState,
                    getViewEditor
                  )
                );
              },
              { ...effectiveOptions, placement: viewState.presentation }
            )
          );

        return withLensDraftScope(editor, viewState, false, runInner);
      };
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
    }),
    void: 'root-read',
  };

  return Object.freeze(
    applyViewGroupTable(
      baseRuntime as unknown as Required<InternalEditorRuntime<V>>,
      runtimeTable as unknown as Record<string, unknown>,
      {
        editor,
        readScope: false,
        viewState,
      }
    )
  ) as unknown as InternalEditorRuntime<V>;
};

/** Create a root-scoped editor view from an existing editor. */
export const createEditorViewRuntime = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options: ProjectEditorViewOptions<TRoot> = {},
  presentation?: ViewPresentation,
  policyTarget?: ViewPolicyTarget,
  mountedIn?: Editor
): EditorView<V, TPlugins> => {
  ensureCoreStateHostsRegistered();
  ensureTransactionViewRuntimeHostRegistered();
  const runtimeEditor = getEditorRuntimeOwner(sourceEditor) as Editor<
    V,
    TPlugins
  >;
  const sourceRuntime = viewRuntimeOf(sourceEditor);
  const sourceView = sourceRuntime && VIEW_STATES.get(sourceRuntime);
  if (options.document !== undefined && options.fragment !== undefined) {
    throw new TypeError(
      'projectEditorView cannot receive both document and fragment.'
    );
  }
  if (options.unknownRecords !== undefined) {
    if (
      options.unknownRecords !== 'omit' &&
      options.unknownRecords !== 'preserve' &&
      options.unknownRecords !== 'reject'
    ) {
      throw new TypeError(
        `Unsupported unknownRecords "${String(options.unknownRecords)}".`
      );
    }
    if (options.document === undefined) {
      throw new Error(
        'createEditorView({ unknownRecords }) requires { document }.'
      );
    }
  }
  const isFragmentInput = options.fragment !== undefined;
  const viewInput =
    options.fragment !== undefined
      ? readViewFragment(sourceEditor, options.fragment)
      : options.document &&
        readViewDocument(
          sourceEditor,
          options.document,
          options.unknownRecords
        );
  let document = viewInput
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

    if (viewInput) {
      if (isFragmentInput) {
        assertViewFragment(sourceEditor, document);
      } else {
        assertViewDocument(sourceEditor, document, options.unknownRecords);
        if (options.unknownRecords === 'omit') {
          document = projectViewDocumentRecords(sourceEditor, document);
        }
      }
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

  if (options.lens !== undefined) {
    getInternalEditorLens(options.lens);
  }
  const effectiveLens =
    sourceView?.lens && options.lens
      ? composeLenses(sourceView.lens, options.lens)
      : (options.lens ?? sourceView?.lens);
  const lensSession = effectiveLens
    ? getLensRuntimeHost().lensSessionOf(runtimeEditor, effectiveLens)
    : undefined;

  const confine = !document && (requestedProposeOnly || !!inheritedConfinement);
  const root =
    inheritedConfinement &&
    inheritedConfinement.root !== MAIN_ROOT_KEY &&
    options.root === undefined
      ? inheritedConfinement.root
      : toInternalRoot(options.root);

  if (lensSession && !lensSession.isRootAllowed(root)) {
    throw new EditorLensError(
      'hidden-target',
      `Root "${root}" is hidden by this lens.`
    );
  }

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
      (options.authored || options.lens || viewInput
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
      ? viewInput
        ? sourceEditor.read.schema.identity()
        : sourceView?.documentSchema
      : undefined,
    lens: effectiveLens,
    lensSession,
    lockScope: undefined,
    mountedIn: mountedIn && getEditorRuntime(mountedIn),
    owner: runtimeEditor,
    ...(policyTarget && !document
      ? { policySource: followOf(policyTarget, root) }
      : !document &&
          !options.authored &&
          sourceRuntime &&
          sourceView &&
          !ownsFocus(sourceView) &&
          sourceView.root === root
        ? {
            policySource: {
              current: () => sourceRuntime,
              focus: sourceView.policySource.focus,
              follows: sourceView.policySource.follows,
            },
          }
        : {
            composing: false,
            focused:
              !document && seedsFocus && sourceEditor.read.view.isFocused(),
            policySource:
              sourceRuntime && !document
                ? { current: () => sourceRuntime }
                : undefined,
          }),
    presentation: resolvedPresentation,
    readOnly: Boolean(
      document || options.readOnly || lensSession?.isReadOnly()
    ),
    root,
    surfaces: { readOnly: 0, writable: 0 },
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
  if (
    viewState.root === MAIN_ROOT_KEY &&
    viewState.lens === undefined &&
    viewState.lensSession === undefined &&
    viewState.document === undefined &&
    getProposeOnlyCapability(viewState.presentation) === undefined
  ) {
    PRIMARY_COORDINATOR_PRESENTATIONS.add(viewState.presentation);
  }
  const viewRead = createEditorReadApi<V, TPlugins>(
    (fn) =>
      viewRuntime.read((state) => fn(state as EditorStateView<V, TPlugins>)),
    {
      readNodeRevision: (id) => {
        if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

        if (viewState.lensSession) {
          const snap = projectViewLensSnapshot(viewState);

          return readStoredElementRevision(
            runtimeEditor,
            id,
            viewState.root,
            snap.document
          );
        }

        return readEditorStored(runtimeEditor, () =>
          readStoredElementRevision(
            runtimeEditor,
            id,
            viewState.root,
            viewState.document
          )
        );
      },
      readRevision: () => {
        if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

        if (viewState.lensSession) {
          const snap = projectViewLensSnapshot(viewState);

          return readStoredDocumentRevision(runtimeEditor, snap.document);
        }

        return readEditorStored(runtimeEditor, () =>
          readStoredDocumentRevision(runtimeEditor, viewState.document)
        );
      },
      view: {
        isComposing: () => {
          if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

          return viewFocus(viewState)?.composing ?? false;
        },
        isFocused: () => {
          if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

          return viewFocus(viewState)?.focused ?? false;
        },
        isReadOnly: () => {
          if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

          return isViewReadOnly(viewState);
        },
        isViewing: () => {
          if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

          return isViewing(viewState);
        },
        root: () => {
          if (!viewState.document) assertNoDocumentViewRead(runtimeEditor);

          return toPublicRoot(viewState.root);
        },
      },
    }
  );
  // Shared schema methods delegate through sourceEditor.read.schema so layered
  // descriptor overloads stay intact; document-reading schema methods run in viewRuntime.read.
  const viewSchemaMethods = new Map<string, (...args: unknown[]) => unknown>();

  viewRead.schema = new Proxy(sourceEditor.read.schema, {
    get(target, key, receiver) {
      if (
        typeof key === 'string' &&
        VIEW_SCHEMA_READ_METHODS.has(key) &&
        Object.hasOwn(VIEW_SCHEMA_TABLE, key) &&
        VIEW_SCHEMA_TABLE[key as keyof EditorStateSchemaApi] === 'view-read'
      ) {
        let method = viewSchemaMethods.get(key);

        if (!method) {
          method = (...args: unknown[]) =>
            viewRuntime.read((state) =>
              Reflect.apply(
                Reflect.get(state.schema, key, state.schema) as (
                  ...innerArgs: unknown[]
                ) => unknown,
                state.schema,
                args
              )
            );
          viewSchemaMethods.set(key, method);
        }

        return method;
      }

      return Reflect.get(target, key, receiver);
    },
  });
  const viewCan = createEditorCanApi<V, TPlugins>((fn) =>
    viewRuntime.can((transaction) =>
      fn(transaction as EditorCanTransaction<V, TPlugins>)
    )
  );
  const viewUpdate = createEditorUpdateApi<V, TPlugins>(
    (fn, policy, outcome) => {
      assertViewWritable(viewState);

      return viewRuntime.update(
        fn as (
          transaction: EditorUpdateTransaction<V, any>,
          context: EditorUpdateContext<Editor<V>>
        ) => ReturnType<typeof fn>,
        {
          author: policy.author,
          origin: policy.origin,
          outcome,
          tags: policy.tags,
        }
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
        if (viewState.lensSession) {
          throw new EditorLensError(
            'write-denied',
            'A lens view cannot repair the canonical editor document directly.'
          );
        }

        sourceEditor.update.value.repair();
      },
    }
  );
  const anchorApi = createEditorAnchorApi(() => getDefined(viewEditor));
  const runViewAnchor = <T>(fn: () => T): T =>
    withDocumentViewRead(getDefined(viewEditor), () =>
      withEditorUpdateRoot(runtimeEditor, viewState.root, () =>
        withRootRead(runtimeEditor, viewState, fn)
      )
    );
  const createViewAnchor: EditorAnchorApi = (value, anchorOptions) =>
    runViewAnchor(() => anchorApi(value, anchorOptions));
  const createViewKey: EditorKeyApi = (target) =>
    viewRead((state) => state.key(target as never));
  const hasConfinement = isProposeOnlyPresentation(resolvedPresentation);
  const installView: EditorView<V, TPlugins>['install'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot install plugins.');
      }
    : document
      ? () => {
          throw new Error('A document view cannot install plugins.');
        }
      : lensSession
        ? () => {
            throw new EditorLensError(
              'confinement-violation',
              'A lens view cannot install plugins.'
            );
          }
        : (plugin, innerOptions) => {
            assertViewWritable(viewState);
            const remove = extendEditor(
              getDefined(viewEditor),
              plugin,
              innerOptions
            );

            return (uninstallOptions) => {
              if (isEditorClosingOrDestroyed(runtimeEditor)) return;
              assertViewWritable(viewState);
              remove(uninstallOptions);
            };
          };
  const destroyView: EditorView<V, TPlugins>['destroy'] = hasConfinement
    ? () => {
        throw new Error('A propose-only view cannot destroy the editor.');
      }
    : document
      ? () => {
          throw new Error('A document view cannot destroy the editor.');
        }
      : lensSession
        ? () => {
            throw new EditorLensError(
              'confinement-violation',
              'A lens view cannot destroy the editor.'
            );
          }
        : sourceEditor.destroy;
  let pluginApis: Pick<Editor<V, TPlugins>, 'api' | 'plugin'> | null = null;

  const view = {
    get api() {
      return pluginApis?.api ?? sourceEditor.api;
    },
    anchor: createViewAnchor,
    can: viewCan,
    get children() {
      return viewRead.children();
    },
    install: installView,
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
    if (key === EDITOR_RUNTIME_SLOT || Object.hasOwn(view, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(sourceEditor, key);
    if (descriptor) {
      Object.defineProperty(view, key, descriptor);
    }
  }
  viewEditor = view;
  viewState.editor = viewEditor;
  if (hasConfinement) registerProposeOnlyEditor(viewEditor);
  if (effectiveLens && lensSession) {
    registerViewLensSession(
      viewEditor,
      viewRuntime,
      effectiveLens,
      lensSession
    );
  }
  setEditorRuntime(viewEditor, viewRuntime, runtimeEditor, viewState.root);
  setViewChildrenSource(viewEditor, runtimeEditor, (fn) =>
    viewRuntime.read(() => withRootRead(runtimeEditor, viewState, fn))
  );
  inheritPluginRegistry(viewEditor, sourceEditor);
  if (document) {
    registerDocumentView(viewEditor, document);
    registerModeReadOnlyRuntime(viewRuntime, 'document');
  } else if (confine) {
    if (!presentation || !isProposeOnlyPresentation(presentation)) {
      configureAuthoredView(viewEditor, { intent: 'propose' });
    }
  } else {
    if (!presentation && !options.authored && sourceView !== undefined) {
      registerModeReadOnlyRuntime(viewRuntime, 'joined');
    }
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

export const projectEditorView: ProjectEditorView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  const TRoot extends RootKey = RootKey,
>(
  sourceEditor: Editor<V, TPlugins>,
  options?: ProjectEditorViewOptions<TRoot>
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
  const viewState = VIEW_STATES.get(getEditorRuntime(editor));

  if (viewState?.lensSession) {
    const snap = viewState.document
      ? viewState.lensSession.project(
          viewState.document,
          EMPTY_RECORD_STORE,
          'document'
        )
      : viewState.lensSession.projectCurrent('stored');

    return getValueRecords(snap.document);
  }

  const document = viewState?.document;

  return document
    ? getValueRecords(document)
    : getEditorDocumentRecords(getEditorRuntimeOwner(editor));
};

export const getViewPresentation = (editor: Editor) =>
  getOwnViewPresentation(editor) ??
  getBaseViewPresentation(getEditorRuntimeOwner(editor));

const getProposeOnlyViewCapability = (
  editor: object
): ProposeOnlyCapability | undefined =>
  hasEditorRuntime(editor)
    ? getProposeOnlyCapability(getViewPresentation(editor))
    : undefined;

export const isProposeOnlyView = (editor: object): boolean =>
  getProposeOnlyViewCapability(editor) !== undefined;

export type EditorHistoryCoordinatorBinding = Readonly<{
  canRevealHiddenRoot?: boolean;
  canRun: (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ) => 'action' | 'editor' | 'retained' | false;
  dispatchControl: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      focusPolicy: 'none' | 'preserve' | 'restore-root';
      repeat?: boolean;
      replayOptions?: HistoryReplayOptions;
    }>
  ) => boolean;
  dispatchFromEditable: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      editorId?: string;
      focusPolicy: 'none' | 'preserve' | 'restore-root';
      origin: 'control' | 'view';
      repeat?: boolean;
    }>
  ) => boolean;
  isBusy: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

const EDITOR_COORDINATOR_BINDINGS = new WeakMap<
  object,
  EditorHistoryCoordinatorBinding
>();
const EDITOR_COORDINATOR_LISTENERS = new WeakMap<object, Set<() => void>>();
const PRIMARY_COORDINATOR_PRESENTATIONS = new WeakSet<ViewPresentation>();

const notifyEditorHistoryCoordinatorListeners = (owner: object) => {
  const listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) return;
  for (const listener of [...listeners]) {
    listener();
  }
};

export const canBindEditorHistoryCoordinator = (editor: Editor): boolean => {
  if (
    !hasEditorRuntime(editor) ||
    getEditorViewLens(editor) !== undefined ||
    isProposeOnlyView(editor)
  ) {
    return false;
  }

  const viewState = VIEW_STATES.get(getEditorRuntime(editor));

  if (!viewState) return true;

  return (
    viewState.root === MAIN_ROOT_KEY &&
    viewState.lensSession === undefined &&
    viewState.document === undefined
  );
};

export const registerEditorHistoryCoordinator = (
  editor: Editor,
  binding: EditorHistoryCoordinatorBinding
): (() => void) => {
  if (!canBindEditorHistoryCoordinator(editor)) return () => {};

  const owner = getEditorRuntimeOwner(editor);

  EDITOR_COORDINATOR_BINDINGS.set(owner, binding);
  notifyEditorHistoryCoordinatorListeners(owner);

  return () => {
    if (EDITOR_COORDINATOR_BINDINGS.get(owner) === binding) {
      EDITOR_COORDINATOR_BINDINGS.delete(owner);
      notifyEditorHistoryCoordinatorListeners(owner);
    }
  };
};

const resolveEditableHistoryCoordinatorOwner = (
  editor: Editor
): object | null => {
  if (canBindEditorHistoryCoordinator(editor)) {
    return getEditorRuntimeOwner(editor);
  }
  if (
    !hasEditorRuntime(editor) ||
    getEditorViewLens(editor) !== undefined ||
    isProposeOnlyView(editor)
  ) {
    return null;
  }

  const viewState = VIEW_STATES.get(getEditorRuntime(editor));

  if (
    !viewState ||
    viewState.lensSession !== undefined ||
    viewState.document !== undefined
  ) {
    return null;
  }

  if (PRIMARY_COORDINATOR_PRESENTATIONS.has(viewState.presentation)) {
    return getEditorRuntimeOwner(editor);
  }

  if (viewState.mountedIn === undefined) {
    return null;
  }

  let parentRuntime: InternalEditorRuntime | undefined = viewState.mountedIn;
  const visited = new Set<object>();

  while (parentRuntime && !visited.has(parentRuntime)) {
    visited.add(parentRuntime);

    const parentState = VIEW_STATES.get(parentRuntime);

    if (!parentState) {
      return getEditorRuntimeOwner(editor);
    }
    if (
      parentState.lens !== undefined ||
      parentState.lensSession !== undefined ||
      parentState.document !== undefined ||
      getProposeOnlyCapability(parentState.presentation) !== undefined
    ) {
      return null;
    }
    if (parentState.root === MAIN_ROOT_KEY) {
      return getEditorRuntimeOwner(editor);
    }
    parentRuntime = parentState.mountedIn;
  }

  return null;
};

export const getEditableHistoryCoordinator = (
  editor: Editor
): EditorHistoryCoordinatorBinding | null => {
  const owner = resolveEditableHistoryCoordinatorOwner(editor);

  return owner ? (EDITOR_COORDINATOR_BINDINGS.get(owner) ?? null) : null;
};

export const getEditorHistoryCoordinator = (
  editor: Editor
): EditorHistoryCoordinatorBinding | null =>
  canBindEditorHistoryCoordinator(editor)
    ? (EDITOR_COORDINATOR_BINDINGS.get(getEditorRuntimeOwner(editor)) ?? null)
    : null;

export const subscribeEditorHistoryCoordinator = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  if (!canBindEditorHistoryCoordinator(editor)) return () => {};

  const owner = getEditorRuntimeOwner(editor);
  let listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) {
    listeners = new Set();
    EDITOR_COORDINATOR_LISTENERS.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      EDITOR_COORDINATOR_LISTENERS.delete(owner);
    }
  };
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
  if (canBindEditorHistoryCoordinator(view)) {
    PRIMARY_COORDINATOR_PRESENTATIONS.add(presentation);
  }
  const mountedIn = nested ? view : undefined;
  // `createEditorViewRuntime` already inherits `sourceView.lens` from `editor`;
  // only carry `view`'s lens when `editor` itself has none, so mounting never
  // double-composes `composeLenses(lens, lens)`.
  const carriedLens = getEditorViewLens(editor)
    ? undefined
    : getEditorViewLens(view);
  const mounted = createEditorViewRuntime(
    editor,
    {
      ...(carriedLens ? { lens: carriedLens } : {}),
      root: editor.read.view.root(),
    },
    presentation,
    undefined,
    mountedIn
  );

  MOUNTED_PRESENTATIONS.set(mounted, { mountedIn, presentation });
  if (!nested) {
    MOUNTED_PRESENTATION_WRAPPERS.add(view);
  }

  return mounted;
};

const MOUNTED_PRESENTATION_WRAPPERS = new WeakSet<object>();

export const isMountedPresentationWrapper = (editor: object) =>
  MOUNTED_PRESENTATION_WRAPPERS.has(editor);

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

type RootEditorOf = (
  root: NamedRootKey | undefined,
  readOnly?: boolean
) => Editor;

const ROOT_EDITORS = new WeakMap<object, RootEditorOf>();

export const carryRootEditors = (view: object, rootEditor: RootEditorOf) => {
  ROOT_EDITORS.set(view, rootEditor);
};

export const getCarriedCaretEditor = <TView extends Editor>(view: TView) => {
  const lensSession = getViewLensSession(view);

  if (lensSession) {
    const caretRoot = getBaseCallRoot(getEditorRuntimeOwner(view));
    const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;

    if (caretRoot === viewRoot || !lensSession.isRootAllowed(caretRoot)) {
      return view;
    }

    return getCarriedRootEditor(view, toPublicRoot(caretRoot));
  }

  return ROOT_EDITORS.get(view)?.(
    toPublicRoot(getBaseCallRoot(getEditorRuntimeOwner(view)))
  ) as TView | undefined;
};

const CARRIED_LENS_ROOT_EDITORS = new WeakMap<object, Map<string, Editor>>();

export const getCarriedRootEditor = <TView extends Editor>(
  view: TView,
  root?: NamedRootKey,
  readOnly?: boolean
) => {
  const lensSession = getViewLensSession(view);

  if (lensSession) {
    const viewRoot = view.read.view.root();

    if ((root ?? 'main') === (viewRoot ?? 'main') && readOnly === undefined) {
      return view;
    }

    const cacheKey = `${root ?? ''}\u0000${readOnly === undefined ? '' : String(readOnly)}`;
    let cache = CARRIED_LENS_ROOT_EDITORS.get(view);

    if (!cache) {
      cache = new Map();
      CARRIED_LENS_ROOT_EDITORS.set(view, cache);
    }
    const existing = cache.get(cacheKey);

    if (existing) return existing as TView;

    const created = projectEditorView(view, {
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(root !== undefined ? { root } : {}),
    });

    cache.set(cacheKey, created);

    return created as unknown as TView;
  }

  return ROOT_EDITORS.get(view)?.(root, readOnly) as TView | undefined;
};

type OptionalRuntimeRootEditorLookup = () => RootEditorOf | null;

let optionalRuntimeRootEditorLookup: OptionalRuntimeRootEditorLookup | null =
  null;

export const registerOptionalRuntimeRootEditorLookup = (
  lookup: OptionalRuntimeRootEditorLookup
) => {
  optionalRuntimeRootEditorLookup = lookup;
};

export const readOptionalRuntimeRootEditorLookup = (): RootEditorOf | null =>
  optionalRuntimeRootEditorLookup?.() ?? null;

export const getPublicEditorRuntimeOwner = <
  TEditor extends EditorRuntimeCarrier,
>(
  editor: TEditor
): EditorRuntimeOwnerOf<TEditor> => {
  if (isProposeOnlyView(editor)) {
    throw new Error('Cannot access the runtime owner of a propose-only view.');
  }
  if (isDocumentView(editor)) {
    throw new Error('Cannot access the runtime owner of a document view.');
  }
  if (isEditorLensView(editor)) {
    throw new EditorLensError(
      'confinement-violation',
      'Cannot access the runtime owner of a lens view.'
    );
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

const runInEditorViewReadFrame = <T>(editor: Editor, fn: () => T): T => {
  const runtime = viewRuntimeOf(editor);
  const viewState = runtime ? VIEW_STATES.get(runtime) : undefined;

  if (viewState) {
    return runViewReadStep(getEditorRuntimeOwner(editor), viewState, fn);
  }

  return editor.read(fn);
};

let transactionViewRuntimeHostRegistered = false;

/** @internal */
export const ensureTransactionViewRuntimeHostRegistered = (): void => {
  if (transactionViewRuntimeHostRegistered) return;
  transactionViewRuntimeHostRegistered = true;

  registerTransactionViewRuntimeHost({
    createEditorViewRuntime,
    getViewPresentation,
    runInEditorViewReadFrame,
  });
};
