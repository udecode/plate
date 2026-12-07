import {
  ContentSlice,
  ElementApi,
  NodeApi,
  PointApi,
  TextApi,
  type Descendant,
  type Editor,
  type EditorCommit,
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
  type CompiledEditorSchema,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  isDocumentView,
  isTextRun,
  readAuthoredView,
} from 'plitejs/internal';

export const MAIN_ROOT_KEY = 'main';

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
} satisfies Record<keyof EditorDocumentValue, 'optional' | 'required'>);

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

export {
  captureTextQuoteAnchor,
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
  getEditorRuntimeOwner,
  getSpeculativeLane,
  getSpeculativeLanes,
  isRelativeAnchorOffset,
  isSchemaLens,
  locateAt,
  NodeApi,
  nodeWriteVeto,
  openSpeculativeLane,
  PathApi,
  PointApi,
  property,
  RangeApi,
  relocateTextQuoteAnchor,
  schema,
  SelectionApi,
  setEditorReadOnly,
  subscribeSpeculativeLanes,
  target,
  TextApi,
  transfer,
  translateDocumentWithSchemaLens,
  txLocate,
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
  RecordSetHandle,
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
  PluginDependencyContractReference as RuntimePluginDependencyContractReference,
  PluginDependencyReferenceFor as RuntimePluginDependencyReferenceFor,
  PluginInstalledCapabilitiesOf as RuntimePluginInstalledCapabilitiesOf,
  PluginTypeProviderOf as RuntimePluginTypeProviderOf,
  PluginWitnessFor as RuntimePluginWitnessFor,
} from 'plitejs/internal';
export type { AnyEditor as RuntimeAnyEditor } from 'plitejs/internal';
export {
  getActiveCommandEditor,
  isTextRun,
  HISTORY_ABSORB_DELETED_TAG,
  joinKeepsPrefixOccupant,
  readEditorCommitHistoryEntry,
  recordEditorHistoryEffect,
} from 'plitejs/internal';
export { type CoreWork, readCoreWork } from 'plitejs/internal';
export { exportContentSlice } from 'plitejs/internal';
export {
  captureHistoryAnchor,
  getAnchorRuntimeId,
  type HistoryRangeAnchor,
  isRangeReplacedAsSlice,
  mapHistoryAnchor,
  resolveStoredAnchor,
  restoreHistoryAnchor,
} from 'plitejs/internal';
export {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordSetVersion,
  recordSetChanges,
} from 'plitejs/internal';
export {
  sameResult,
  setDOMTextSyncRendererCapability,
  setEditorTargetRuntime,
  setElementFactoryRendererCapability,
  setRetainedTextFlowRendererCapability,
} from 'plitejs/internal';
export {
  attachTransactionSpecAfterCommit,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getActiveEditorUpdateTags,
  getEditorRuntimeRootKeys,
  getMutationVersion,
  getSnapshotVersion,
  getUpdateStartValue,
  isEditorDraftView,
  markRootViewInteraction,
  readEditorSyncAccess,
  readRootViewUse,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  readShownViewUse,
  readViewPage,
  scheduleAfterCommitNotification,
  subscribeShownViewUse,
} from 'plitejs/internal';
export type {
  EditorDirectUpdate,
  EditorGenericMethod,
  StripTxOnly,
  EditorNodeTypeProvider,
  EditorSchemaSourceProvider,
  EditorStateViewProvider,
  EditorUpdateTransactionOf,
  EditorUpdateTransactionProvider,
  EditorValueTypeProvider,
  InternalEditorSchemaApi,
  EditorSchemaPluginProvider,
} from 'plitejs/internal';
export type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  NativeAuthoredDocumentCapability,
} from 'plitejs/internal';
export type {
  AuthoredDocumentProjection,
  AuthoredProjectionDiagnostic,
} from 'plitejs';
export type { EditorSchemaContract } from 'plitejs/compiler';
export {
  afterActiveTransactionEnds,
  buildDefaultChild,
  canPlaceBlocksAtPath,
  getActiveTransactionEndedHandlers,
  landNodePropertiesAt,
  vetoesWrite,
  containsCompleteEditorSchema,
  claimsHistoryReplay,
  isPersistedEffect,
  createEditorOwner,
  didCommitChangePersistedValue,
  EditorRefusalError,
  subscribeEditorRefusals,
  hasNonWritableAt,
  hasNonWritableContributors,
  nonWritableContent,
  nonWritableRoot,
  readCommitRootIndex,
  visitDocumentChangeSections,
  authoredDirectProperties,
  readEditorCommitChangesHistoryTopStep,
  skipHistoryIfOnlyProperties,
  type ElementPropertyWrite,
  readElementPropertyWrites,
  getCommitDocumentValue,
  hasChangeListeners,
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
  subscribePublishedCommits,
  getPluginContributions,
  getPluginCompartmentInput,
  getCompiledEditorSchema,
  getCompiledEditorSchemaFromApi,
  withMintingFitDocument,
  getCompiledPropertyCandidates,
  getEditorAuthoredDocumentCapability,
  hasAuthoredRuntime,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  getInternalEditorRuntimeOwner,
  getEditorUpdateRoot,
  getInstalledPlugin,
  getSchemaElementSourceReference,
  getSelectionDOMRange,
  isEditorClosingOrDestroyed,
  isEditorDryRun,
  isEditorPublishingCommit,
  refuseWritePolicy,
  isPlugin as isRuntimePlugin,
  mapSemanticUpdateMethodArguments,
  notifyEditorAdmissionChange,
  notifyObservers,
  preserveCompiledSchemaPropertyIdentity,
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
  resolveLocationRoot,
  reportEditorLifecycleError,
  runEditorObserver,
  setDOMClipboardFormatKey,
  setEditorPluginInputValidator,
  setEditorStateViewTransform,
  setEditorTransactionViewTransform,
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
  dispatchCommand,
  evaluateCommand,
  probeCommandNativeEquivalent,
  assertDetachedSelectionSupported,
  assertEditorDocumentContainers,
  completePersistedDocumentFields,
  getStateFieldEqualityFn,
  createDetachedEditorSchema,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  readDocumentRecord,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectEditorRecord,
  fitSlicePlacements,
  findEndMatterLandingIndex,
  notePasteLoss,
  mapDetachedSelectionThroughChange,
  hasAuthoredPendingInsertion,
  isAuthoredFormatOnlyPropertyWrite,
  isDocumentView,
  isProposeOnlyView,
  projectEditorViewCommit,
  fingerprintEditorDocumentValue,
  liftAuthoredRange,
  liftAuthoredViewRange,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  configureAuthoredView,
  getAuthoredUpdateView,
  getAuthoredViewCommit,
  getViewCommitSource,
  readAuthoredView,
  withStoredAuthoredRead,
  snapshotEditorJsonValue,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  withDocumentViewRead,
  getActiveEditorTransaction,
  getCaretOwner,
  getCarriedCaretEditor,
  getCarriedRootEditor,
  readCaretViewIn,
  readOptionalRuntimeRootEditorLookup,
  readRootContentTarget,
  readRootViewContentUse,
  getStateViewPresentation,
  getViewAuthor,
  getViewPresentation,
  setEditorDefaultAuthor,
  onPresentationRelease,
  type ViewPresentation,
  holdsCaret,
  createAuthoredEditorView,
  projectEditorView,
  retainViewPresentation,
  setSelectionAsView,
  setShownSelectionAsView,
  subscribeCaretTarget,
  withMountedPresentation,
  txStored,
  type CompiledEditorSchema,
  type AnyEditor,
  createEditorSelectorStore,
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
  closestShadowAware,
  createCompiledHotkeyMatcher,
  FOREIGN_CONTENTEDITABLE_SELECTOR,
  getActiveElement,
  isGeckoDOMHost,
  readComposedSelectionRange,
  registerEditableKeyDownFallback,
  runEditableKeyDownFallback,
  brandPluginDescriptor as brandRuntimePluginDescriptor,
  cloneEditorJsonValue,
  compilePluginInput,
  createBranchEditor,
  createDetachedContentSlice,
  createDormantEditor,
  createPluginUpdateProxy,
  type EditorBranchFactoryInput,
  type EditorRecordIssue,
  getBranchDynamicPluginInputs,
  initializePluginEntries,
  type InternalCompiledPluginPublicationEntry,
  type InternalPluginPublicationEntry,
  isEditorLensView,
  isTxOnlyMethod,
  readEditorOptions,
  readingCovered,
  registerEditorBranchFactory,
  resolveInstalledPlugin,
  resolvePluginMethod,
  setPluginPortalFactory,
  shareBranchDocumentStore,
  withCompiledEditorSchemaCapabilityEntries,
  withEditorDocumentProjection,
  withPluginPortalCandidates,
} from 'plitejs/internal';
