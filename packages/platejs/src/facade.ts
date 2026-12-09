import {
  ContentSlice,
  ElementApi,
  NodeApi,
  PointApi,
  TextApi,
  type Descendant,
  type Editor,
  type EditorCommit,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type NamedRootKey,
  type NodeEntry,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
  type Point,
  type Range,
  type RootKey,
} from 'plitejs';
import {
  type AnyEditor,
  assertEditorDocumentContainers,
  type CompiledEditorSchema,
  type EditorDocumentShapeIssue,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  getPluginContributions,
  getRecordSetVersion,
  getValueRecords,
  isDocumentView,
  isTextRun,
  nonWritableContent,
  nonWritableRoot,
  readAuthoredView,
  readDocumentRecord,
  readRecord,
  recordSetChanges,
} from 'plitejs/internal';

export const MAIN_ROOT_KEY = 'main';

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
} satisfies Record<keyof EditorDocumentValue, 'optional' | 'required'>);

export const readAttachedDocumentRecords = (
  document: Readonly<{ records?: EditorDocumentRecords }>
): EditorDocumentRecords | undefined => {
  if (document.records !== undefined) return document.records;

  const store = getValueRecords(document);
  const sets = Object.keys(store);

  if (sets.length === 0) return undefined;

  const records: Record<
    string,
    Record<string, Readonly<Record<string, unknown>>>
  > = {};

  for (const set of sets) {
    const version = getRecordSetVersion(store, set);
    const entries: Record<string, Readonly<Record<string, unknown>>> = {};

    for (const id of recordSetChanges(null, version)) {
      const record = readRecord(version, id);

      if (record !== undefined) entries[id] = record;
    }
    if (Object.keys(entries).length > 0) records[set] = entries;
  }

  return Object.keys(records).length > 0 ? records : undefined;
};

export const deriveDocumentValue = <
  V extends Readonly<{
    children: readonly unknown[];
    records?: EditorDocumentRecords;
  }>,
>(
  document: V,
  fields: Partial<V>
): V => {
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(document)) {
    next[key] = value;
  }
  if (!Object.hasOwn(fields, 'records')) {
    const records = readAttachedDocumentRecords(document);

    if (records !== undefined) next.records = records;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }

  return next as V;
};

export const readNamedRootChildren = <TChildren extends readonly unknown[]>(
  roots: Readonly<Record<string, TChildren | undefined>> | undefined,
  root: string
): TChildren | undefined =>
  roots && Object.hasOwn(roots, root) ? roots[root] : undefined;

export const readDocumentRootChildren = <
  TChildren extends readonly unknown[],
  TRootChildren extends readonly unknown[] = TChildren,
>(
  document: Readonly<{
    children: TChildren;
    roots?: Readonly<Record<string, TRootChildren | undefined>>;
  }>,
  root: string
): TChildren | TRootChildren | undefined =>
  root === MAIN_ROOT_KEY
    ? document.children
    : readNamedRootChildren(document.roots, root);

export const getReaderRange = (range: Range, root: string): Range | null => {
  const { anchor, focus } = range;

  if (anchor.root === undefined && focus.root === undefined) return range;
  if ((anchor.root ?? root) !== root || (focus.root ?? root) !== root) {
    return null;
  }

  return {
    ...range,
    anchor:
      anchor.root === undefined
        ? anchor
        : { offset: anchor.offset, path: anchor.path },
    focus:
      focus.root === undefined
        ? focus
        : { offset: focus.offset, path: focus.path },
  };
};

export const isEnvelopeInput = (
  value: unknown
): value is Readonly<Record<string, unknown>> &
  Readonly<{ document: unknown; schema: unknown }> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.hasOwn(value, 'document') &&
  Object.hasOwn(value, 'schema') &&
  !Object.hasOwn(value, 'children');

export const isAuthoredPreview = (view: Editor) =>
  readAuthoredView(view)?.preview !== undefined;

export const readShownPreview = (view: Editor) =>
  (isDocumentView(view) ? undefined : readAuthoredView(view))?.preview;

export const getEditorCommitNode = (
  commit: EditorCommit,
  nodeKey: NodeKey,
  root: RootKey = 'main'
): NodeEntry<Descendant> | null => {
  const path = getEditorCommitSnapshot(commit, root).index.pathOf(nodeKey);

  if (!path || path.length === 0) return null;

  let nodes: readonly Descendant[] | undefined = readDocumentRootChildren(
    getEditorCommitValue(commit),
    root
  );
  let current: Descendant | undefined;

  for (const index of path) {
    current = nodes?.[index];
    if (!current) return null;
    nodes = NodeApi.isElement(current) ? current.children : undefined;
  }

  return current ? [current, path] : null;
};

type DocumentRangeSource =
  | 'saved'
  | Readonly<{ view: NamedRootKey | undefined }>;

const isDocumentRangeIndex = (value: number) =>
  Number.isSafeInteger(value) && value >= 0;

const readDocumentRangePointRoot = (
  point: Point,
  source: DocumentRangeSource
) => {
  if (
    !isDocumentRangeIndex(point.offset) ||
    point.path.length === 0 ||
    ![...point.path].every(isDocumentRangeIndex)
  ) {
    return null;
  }
  if (point.root === undefined) {
    return source === 'saved' ? MAIN_ROOT_KEY : (source.view ?? MAIN_ROOT_KEY);
  }
  if (point.root === MAIN_ROOT_KEY) {
    return source === 'saved' ? MAIN_ROOT_KEY : null;
  }

  return point.root;
};

const toDocumentRangePoint = (point: Point, root: string): Point =>
  root === MAIN_ROOT_KEY
    ? { offset: point.offset, path: [...point.path] }
    : { offset: point.offset, path: [...point.path], root };

const isDocumentRangeShape = (value: unknown): value is Range =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  'anchor' in value &&
  'focus' in value &&
  PointApi.isPoint(value.anchor) &&
  PointApi.isPoint(value.focus);

export const readDocumentRange = (
  value: unknown,
  source: DocumentRangeSource
): Range | null => {
  if (!isDocumentRangeShape(value)) return null;
  const root = readDocumentRangePointRoot(value.anchor, source);

  if (
    root === null ||
    readDocumentRangePointRoot(value.focus, source) !== root
  ) {
    return null;
  }

  return {
    anchor: toDocumentRangePoint(value.anchor, root),
    focus: toDocumentRangePoint(value.focus, root),
  };
};

export const getTextSearchScope = (
  schema: NodeTextRangeView['schema'] | undefined,
  before: readonly Descendant[],
  after: readonly Descendant[]
): Path | null => {
  const path: number[] = [];
  let beforeChildren = before;
  let afterChildren = after;

  while (
    beforeChildren.length === afterChildren.length &&
    !isTextRun(schema, beforeChildren) &&
    !isTextRun(schema, afterChildren)
  ) {
    let slot = -1;

    for (let index = 0; index < afterChildren.length; index += 1) {
      if (beforeChildren[index] === afterChildren[index]) continue;
      if (slot !== -1) return path.length > 0 ? path : null;
      slot = index;
    }
    if (slot === -1) break;

    const beforeChild = beforeChildren[slot];
    const afterChild = afterChildren[slot];

    path.push(slot);
    if (TextApi.isText(beforeChild) || TextApi.isText(afterChild)) return path;

    beforeChildren = beforeChild.children;
    afterChildren = afterChild.children;
  }

  return path.length > 0 ? path : null;
};

export const splitTopLevelEndMatter = (
  slice: ContentSlice,
  schema: CompiledEditorSchema | null
): Readonly<{ endMatter: readonly Descendant[]; flow: ContentSlice }> => {
  if (
    slice.openStart !== 0 ||
    slice.openEnd !== 0 ||
    !schema ||
    ![...schema.elements.byType.values()].some(
      (element) => element.slice.endMatter
    )
  ) {
    return { endMatter: [], flow: slice };
  }

  const endMatter: Descendant[] = [];
  const flow: Descendant[] = [];

  for (const node of slice.content) {
    if (
      ElementApi.isElement(node) &&
      schema.elements.byType.get(node.type)?.slice.endMatter
    ) {
      endMatter.push(node);
    } else {
      flow.push(node);
    }
  }

  return endMatter.length === 0
    ? { endMatter, flow: slice }
    : {
        endMatter,
        flow: ContentSlice.fromJSON({
          content: flow,
          openEnd: 0,
          openStart: 0,
          ...(slice.roots ? { roots: slice.roots } : {}),
        }),
      };
};

export const claimsHistoryReplay = (commit: EditorCommit) =>
  commit.annotations['history.replay-claim'] !== undefined;

export const hasNonWritableContributors = (editor: AnyEditor): boolean =>
  getPluginContributions(editor, nonWritableContent).length > 0 ||
  getPluginContributions(editor, nonWritableRoot).length > 0;

export const readStoredEditorDocument = (
  input: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never,
  assertJson?: (record: Readonly<Record<string, unknown>>) => void
): EditorDocumentValue => {
  const record = readDocumentRecord(input, EDITOR_DOCUMENT_FIELDS, reject);

  assertJson?.(record);
  assertEditorDocumentContainers(record, reject);

  return record as EditorDocumentValue;
};

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const jsonValuesEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonValuesEqual(value, right[index]))
    );
  }

  if (!isJsonRecord(left) || !isJsonRecord(right)) return false;

  const keys = Object.keys(left);

  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) && jsonValuesEqual(left[key], right[key])
    )
  );
};

const isAllowedAuthoredFormatMark = (
  entry: unknown,
  allowedKeys: readonly string[]
): boolean => {
  if (typeof entry !== 'object' || entry === null) return false;

  const record = entry as Record<string, unknown>;

  return (
    record.kind === 'format' &&
    typeof record.key === 'string' &&
    allowedKeys.includes(record.key)
  );
};

export const isAuthoredFormatOnlyPropertyWrite = (
  element: object,
  modification: Readonly<{
    key: string;
    type: string;
    value?: unknown;
    values?: readonly unknown[];
  }>,
  allowedKeys: readonly string[]
): boolean => {
  if (modification.key !== 'authored') return false;

  if (modification.type === 'add' || modification.type === 'remove') {
    return (
      Array.isArray(modification.values) &&
      modification.values.every((entry) =>
        isAllowedAuthoredFormatMark(entry, allowedKeys)
      )
    );
  }

  const beforeRaw = (element as Record<string, unknown>).authored;
  const before = Array.isArray(beforeRaw) ? beforeRaw : [];
  const after =
    modification.type === 'set' && Array.isArray(modification.value)
      ? modification.value
      : modification.type === 'unset'
        ? []
        : null;

  if (after === null) return false;

  const beforeRest = before.filter(
    (entry) => !isAllowedAuthoredFormatMark(entry, allowedKeys)
  );
  const afterRest = after.filter(
    (entry) => !isAllowedAuthoredFormatMark(entry, allowedKeys)
  );

  return (
    beforeRest.length === afterRest.length &&
    beforeRest.every((entry, index) => jsonValuesEqual(entry, afterRest[index]))
  );
};

export {
  captureTextQuoteAnchor,
  captureTextQuoteAnchorInNodes,
  captureTextQuoteAnchorsInNodes,
  ContentSlice,
  createEditor,
  createEditorView,
  createSpeculativeDecorationSource,
  defineEditorSchema,
  defineIndex,
  definePlugin as defineRuntimePlugin,
  definePluginCompartment as defineRuntimePluginCompartment,
  definePluginPoint,
  defineRecordSet,
  DocumentChange,
  editorCommands,
  editorReads,
  ElementApi,
  EditorSchemaValidationError,
  evaluateMutationBudget,
  getEditorRuntimeOwner,
  getSpeculativeLane,
  getSpeculativeLanes,
  isRelativeAnchorOffset,
  isSchemaLens,
  locateAt,
  measureMutationBudget,
  mutationBudgetRefusalCode,
  NodeApi,
  nodeWriteVeto,
  openSpeculativeLane,
  PathApi,
  PointApi,
  property,
  RangeApi,
  relocateTextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
  revealEditorTarget,
  revealTarget,
  schema,
  SelectionApi,
  setEditorReadOnly,
  subscribeSpeculativeLanes,
  target,
  TextApi,
  tightestMutationBudget,
  transfer,
  translateContentSliceWithSchemaLens,
  translateDocumentWithSchemaLens,
  txLocate,
  validateMutationBudget,
} from 'plitejs';
export type {
  Anchor,
  AnchorValue,
  RelativeAnchorOffset,
  TextQuoteAnchor,
  TextQuoteSelector,
  BlockInsertOptions as PliteBlockInsertOptions,
  DefinitionOf,
  TransferApi,
  TransferPlugin as RuntimeTransferPlugin,
  TransferRead,
  Descendant,
  DescendantIn,
  Editor,
  EditorAboveOptions,
  EditorBlockOptions,
  EditorBucketIndex,
  EditorCanTransaction,
  EditorCommandDispatch,
  EditorCommit,
  EditorCommitContext,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorIndex,
  EditorKeyedIndex,
  EditorLens,
  EditorLensHoistRange,
  EditorLensHoistSpec,
  MeasureMutationBudgetOptions,
  MutationBudget,
  MutationBudgetLimit,
  MutationBudgetResult,
  MutationBudgetSchema,
  MutationBudgetUsage,
  MutationBudgetViolation,
  Plugin as RuntimePlugin,
  PluginCapabilities as RuntimePluginCapabilities,
  PluginDefinition as RuntimePluginDefinition,
  PluginDefinitionInput as RuntimePluginDefinitionInput,
  PluginDependencyReference as RuntimePluginDependencyReference,
  PluginPortal as RuntimePluginPortal,
  PluginReference as RuntimePluginReference,
  PluginTypeProvider as RuntimePluginTypeProvider,
  EditorInstalledUpdateGroups,
  EditorLevelsOptions,
  EditorLifecycleErrorSink,
  EditorNextOptions,
  HistoryApi,
  EditorNodeChangeContext,
  EditorNodeGetOptions,
  EditorNodesReadOptions,
  EditorNodeUnsetOptions,
  EditorParentOptions,
  EditorPreviousOptions,
  EditorReadMethodRecord,
  EditorReadMethods,
  EditorReadMethodTree,
  EditorRuntimeCarrier,
  EditorSchemaContribution,
  EditorSchemaDeclaration,
  EditorSchemaDerivedDefinition,
  EditorSchemaElement,
  EditorSchemaValidationDiagnostic,
  EditorSchemaPlugin,
  EditorSchemaIdentity,
  EditorSchemaOverride,
  EditorSchemaOverrideInput,
  EditorSelectionBlockOptions,
  EditorStateSchemaApi,
  EditorStateField,
  EditorStateSelectionApi,
  EditorStateView,
  EditorTextChangeContext,
  EditorToggleBlockOptions,
  EditorTransactionChangeContext,
  EditorTransactionSelectionApi,
  EditorTransactionSpecBuilder,
  EditorUpdateContext,
  EditorUpdateMethods,
  EditorUpdatePolicy,
  EditorUpdateResult,
  EditorUpdateTransaction,
  EditorUpdateValueFromPlugin as RuntimeEditorUpdateValueFromPlugin,
  EditorValueFromPlugins,
  EditorViewOptions,
  Element,
  ElementEntry,
  ElementOf,
  InitialValue,
  LeafPosition,
  TextSegment,
  TextSegmentOptions,
  TextSegmentSlice,
  Location,
  NamedRootKey,
  Node,
  NodeEntry,
  NodeIn,
  NodeInsertNodesOptions,
  NodeKey,
  NodeMatch,
  NodeRemoveNodesOptions,
  NodeSelection,
  NodeSetNodesOptions,
  NodeTarget,
  NodeTypeSelector,
  TextTarget,
  Path,
  PersistedDocument,
  PersistedSelection,
  BlockReplaceMaterializePayload,
  BlockReplaceMaterializeReason,
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  MarkDecoration,
  Point,
  EditorJsonValue,
  PropertyOptionsOf,
  PropertyValueDescriptor,
  PropertyValueOf,
  Range,
  ReadonlyAnchor,
  RecordSelection,
  RecordSetHandle,
  RevealTargetHandler,
  RootKey,
  SchemaBlockContentOptions,
  SchemaContent,
  SchemaContentPrefixSlot,
  SchemaContentRootContribution,
  SchemaContentRule,
  SchemaElement,
  SchemaElementConstructionPropertiesFor,
  SchemaElementFor,
  SchemaElementPropertiesFor,
  SchemaElementProperty,
  SchemaElementPropertyDefinition,
  SchemaElementTypes,
  SchemaLens,
  SchemaPluginsOf,
  SchemaKeyPrefix,
  SchemaProperty,
  SchemaPropertyDefinition,
  SchemaPropertyHandle,
  SchemaPropertyKey,
  SchemaRecordSet,
  SchemaTarget,
  SchemaText,
  SchemaTextProperties,
  SchemaTextProperty,
  SchemaTextPropertyDefinition,
  SchemaTextPropertyOptions,
  SchemaTypesTarget,
  Selection,
  SnapshotInput,
  SpeculativeAnchorInput,
  SpeculativeLane,
  SpeculativeLaneSnapshot,
  SpeculativeTransaction,
  Text,
  TextInsertTextOptions,
  TextOf,
  TransactionSpec,
  TxDeclaredMethod,
  TxMethodDeclarations,
  Value,
  WithNodeTarget,
  EditorSchemaSource,
} from 'plitejs';
export type {
  AuthoredDocumentProjection,
  AuthoredProjectionDiagnostic,
  DOMElementSpec,
  DOMLeafSpec,
  DOMLeafTagSpec,
  DOMSpecAttributeValue,
  DOMWrapperSpec,
} from 'plitejs';
export type { EditorSchemaContract } from 'plitejs/compiler';
export type {
  AnyEditor,
  AnyEditor as RuntimeAnyEditor,
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  CompiledEditorSchema,
  CoreWork,
  EditorBranchFactoryInput,
  EditorDirectUpdate,
  EditorDocumentShapeIssue,
  EditorGenericMethod,
  EditorNodeTypeProvider,
  EditorRecordIssue,
  EditorSchemaPluginProvider,
  EditorSchemaSourceProvider,
  EditorStateViewProvider,
  EditorUpdateTransactionOf,
  EditorUpdateTransactionProvider,
  EditorValueTypeProvider,
  ElementPropertyWrite,
  HistoryRangeAnchor,
  InternalCompiledPluginPublicationEntry,
  InternalEditorSchemaApi,
  InternalPluginPublicationEntry,
  NativeAuthoredDocumentCapability,
  PluginDependencyContractReference as RuntimePluginDependencyContractReference,
  PluginDependencyReferenceFor as RuntimePluginDependencyReferenceFor,
  PluginInstalledCapabilitiesOf as RuntimePluginInstalledCapabilitiesOf,
  PluginTypeProviderOf as RuntimePluginTypeProviderOf,
  PluginWitnessFor as RuntimePluginWitnessFor,
  RecordSetVersion,
  StripTxOnly,
  ViewPresentation,
} from 'plitejs/internal';
export {
  afterActiveTransactionEnds,
  assertDetachedSelectionSupported,
  assertEditorDocumentContainers,
  attachTransactionSpecAfterCommit,
  authoredDirectProperties,
  brandPluginDescriptor as brandRuntimePluginDescriptor,
  buildDefaultChild,
  canPlaceBlocksAtPath,
  captureHistoryAnchor,
  cloneEditorJsonValue,
  closestShadowAware,
  compilePluginInput,
  completePersistedDocumentFields,
  configureAuthoredView,
  containsCompleteEditorSchema,
  createAuthoredEditorView,
  createBranchEditor,
  createCompiledHotkeyMatcher,
  createDetachedContentSlice,
  createDetachedEditorSchema,
  createDormantEditor,
  createEditorOwner,
  createEditorSelectorStore,
  createPluginUpdateProxy,
  didCommitChangePersistedValue,
  dispatchCommand,
  EditorRefusalError,
  evaluateCommand,
  exportContentSlice,
  findEndMatterLandingIndex,
  fingerprintEditorDocumentValue,
  fitSlicePlacements,
  FOREIGN_CONTENTEDITABLE_SELECTOR,
  getActiveCommandEditor,
  getActiveEditorTransaction,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getActiveEditorUpdateTags,
  getActiveElement,
  getActiveTransactionEndedHandlers,
  getAnchorRuntimeId,
  getAuthoredUpdateView,
  getAuthoredViewCommit,
  getBranchDynamicPluginInputs,
  getCaretOwner,
  getCarriedCaretEditor,
  getCarriedRootEditor,
  getCommitDocumentValue,
  getCompiledEditorSchema,
  getCompiledEditorSchemaFromApi,
  getEditorAuthoredDocumentCapability,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  getEditorDocumentShapeIssueMessage,
  getEditorRuntimeRootKeys,
  getEditorUpdateRoot,
  getInstalledPlugin,
  getInternalEditorRuntimeOwner,
  getMutationVersion,
  getPluginCompartmentInput,
  getPluginContributions,
  getRecordSetVersion,
  getSchemaElementSourceReference,
  getSelectionDOMRange,
  getSnapshotVersion,
  getStateFieldEqualityFn,
  getStateViewPresentation,
  getUpdateStartValue,
  getValueRecords,
  getViewAuthor,
  getViewCommitSource,
  getViewPresentation,
  hasAuthoredRuntime,
  hasChangeListeners,
  hasNonWritableAt,
  HISTORY_ABSORB_DELETED_TAG,
  holdsCaret,
  initializePluginEntries,
  isDocumentView,
  isEditorClosingOrDestroyed,
  isEditorDraftView,
  isEditorDryRun,
  isEditorLensView,
  isEditorPublishingCommit,
  isGeckoDOMHost,
  isPersistedEffect,
  isPlugin as isRuntimePlugin,
  isProposeOnlyView,
  isRangeReplacedAsSlice,
  isTextRun,
  isTxOnlyMethod,
  joinKeepsPrefixOccupant,
  landNodePropertiesAt,
  liftAuthoredRange,
  liftAuthoredViewRange,
  mapDetachedSelectionThroughChange,
  mapHistoryAnchor,
  mapSemanticUpdateMethodArguments,
  markRootViewInteraction,
  nonWritableContent,
  nonWritableRoot,
  normalizeSelectorDependencies,
  notePasteLoss,
  notifyEditorAdmissionChange,
  notifyObservers,
  onPresentationRelease,
  preserveCompiledSchemaPropertyIdentity,
  probeCommandNativeEquivalent,
  projectEditorView,
  projectEditorViewCommit,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  readAuthoredView,
  readCaretViewIn,
  readCommitRootIndex,
  readComposedSelectionRange,
  readCoreWork,
  readDocumentRecord,
  readEditorCommitChangesHistoryTopStep,
  readEditorCommitHistoryEntry,
  readEditorOptions,
  readEditorSyncAccess,
  readElementPropertyWrites,
  readingCovered,
  readOptionalRuntimeRootEditorLookup,
  readPersistedEnvelope,
  readRecord,
  readRootContentTarget,
  readRootViewContentUse,
  readRootViewUse,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  readShownViewUse,
  readViewPage,
  recordEditorHistoryEffect,
  recordSetChanges,
  refuseWritePolicy,
  registerEditableKeyDownFallback,
  registerEditorAdmissionCheck,
  registerEditorBranchFactory,
  registerEditorTransactionGuard,
  reportEditorLifecycleError,
  resolveInstalledPlugin,
  resolveLocationRoot,
  resolvePluginMethod,
  resolveStoredAnchor,
  restoreHistoryAnchor,
  retainViewPresentation,
  runEditableKeyDownFallback,
  runEditorObserver,
  sameResult,
  scheduleAfterCommitNotification,
  selectorDependenciesSubscriptionKey,
  setDOMClipboardFormatKey,
  setDOMTextSyncRendererCapability,
  setEditorDefaultAuthor,
  setEditorPluginInputValidator,
  setEditorStateViewTransform,
  setEditorTargetRuntime,
  setEditorTransactionViewTransform,
  setElementFactoryRendererCapability,
  setPluginPortalFactory,
  setRetainedTextFlowRendererCapability,
  setSelectionAsView,
  setShownSelectionAsView,
  shareBranchDocumentStore,
  skipHistoryIfOnlyProperties,
  snapshotEditorJsonValue,
  subscribeCaretTarget,
  subscribeEditorNodeChange,
  subscribeEditorRefusals,
  subscribeEditorTextChange,
  subscribeEditorViewState,
  subscribePublishedCommits,
  subscribeSharedEditorViewState,
  subscribeShownViewUse,
  txStored,
  vetoesWrite,
  visitDocumentChangeSections,
  withCompiledEditorSchemaCapabilityEntries,
  withDocumentViewRead,
  withEditorDocumentProjection,
  withEditorUpdateRootScope,
  withMintingFitDocument,
  withMountedPresentation,
  withPluginPortalCandidates,
  withStoredAuthoredRead,
  withTransactionSpecDraftRead,
} from 'plitejs/internal';
