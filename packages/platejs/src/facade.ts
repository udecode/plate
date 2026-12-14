import {
  ContentSlice,
  ElementApi,
  NodeApi,
  nodeWriteVeto,
  PointApi,
  type Descendant,
  type Editor,
  type EditorCommit,
  type EditorCoreStateView,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorSchemaDeclaration,
  type EditorSchemaIdentity,
  type EditorSchemaPlugin,
  type EditorUpdateTransaction,
  type NamedRootKey,
  type NodeEntry,
  type NodeKey,
  type Path,
  type PluginsOf,
  type Point,
  type Range,
  type RootKey,
  type ValueOf,
} from 'plitejs';
import {
  type AnyEditor,
  type compilePluginInput,
  type captureHistoryAnchor,
  type createDetachedEditorSchema,
  type EditorUpdateTransactionProvider,
  getActiveEditorTransaction,
  getCaretOwner,
  type getCompiledEditorSchema,
  type getEditorAuthoredDocumentCapability,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  getPluginContributions,
  getRecordSetVersion,
  getValueRecords,
  getViewPresentation,
  type initializePluginEntries,
  isDocumentView,
  nonWritableContent,
  nonWritableRoot,
  readAuthoredView,
  type readCoreWork,
  readDocumentRecord,
  type readElementPropertyWrites,
  readRecord,
  recordSetChanges,
  type registerEditorBranchFactory,
} from 'plitejs/internal';

import {
  assertEditorDocumentContainers,
  cloneEditorJsonValue,
  type EditorDocumentShapeIssue,
  type EditorRecordIssue,
  getEditorDocumentShapeIssueMessage,
  isAuthoredFormatOnlyPropertyWrite,
  readEditorOptions,
  rejectFacadeRecordIssue,
} from './internal/document/facadeHelpers.internal';

export {
  assertEditorDocumentContainers,
  cloneEditorJsonValue,
  type EditorDocumentShapeIssue,
  type EditorRecordIssue,
  getEditorDocumentShapeIssueMessage,
  isAuthoredFormatOnlyPropertyWrite,
  readEditorOptions,
};

export type CompiledEditorSchema = NonNullable<
  ReturnType<typeof getCompiledEditorSchema>
>;
export type CoreWork = ReturnType<typeof readCoreWork>;
export type EditorBranchFactoryInput =
  typeof registerEditorBranchFactory extends (
    editor: never,
    factory: infer TFactory
  ) => unknown
    ? TFactory extends (input: infer TInput) => unknown
      ? TInput
      : never
    : never;
export type EditorUpdateTransactionOf<TEditor> =
  TEditor extends EditorUpdateTransactionProvider<infer TTransactionFactory>
    ? ReturnType<TTransactionFactory>
    : EditorUpdateTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>;
export interface EditorSchemaSourceProvider<
  TDeclarationFactory extends () => EditorSchemaDeclaration =
    () => EditorSchemaDeclaration,
> {
  readonly '~schema.source': TDeclarationFactory;
}
export interface EditorSchemaPluginProvider<
  TSchemaFactory extends () => EditorSchemaPlugin = () => EditorSchemaPlugin,
> {
  readonly '~schema.plugins': TSchemaFactory;
}
export type ElementPropertyWrite = NonNullable<
  ReturnType<typeof readElementPropertyWrites>
>[number];
export type HistoryRangeAnchor = ReturnType<typeof captureHistoryAnchor>;
export type InternalCompiledPluginPublicationEntry = ReturnType<
  typeof compilePluginInput
>;
export type InternalEditorSchemaApi = ReturnType<
  typeof createDetachedEditorSchema
>;
export type InternalPluginPublicationEntry =
  typeof initializePluginEntries extends (
    editor: never,
    entries: ReadonlyArray<infer TEntry>,
    ...args: never[]
  ) => unknown
    ? TEntry
    : never;
export type NativeAuthoredDocumentCapability = NonNullable<
  ReturnType<typeof getEditorAuthoredDocumentCapability>
>;
export type AuthoredDocumentReview = ReturnType<
  NativeAuthoredDocumentCapability['reviewOf']
>;
export type AuthoredDocumentReviewMark =
  AuthoredDocumentReview['marks'][number];
export type RecordSetVersion = ReturnType<typeof getRecordSetVersion>;
export type ViewPresentation = ReturnType<typeof getViewPresentation>;

export const vetoesWrite = (
  editor: AnyEditor,
  input: Readonly<
    {
      node: import('plitejs').Element;
      path: Path;
      root: RootKey;
    } & ({ kind: 'retype'; type: string } | { kind: 'unwrap' | 'wrap' })
  >
): boolean => {
  const vetoes = getPluginContributions(editor, nodeWriteVeto);

  if (vetoes.length === 0) return false;

  const evaluate = (state: EditorCoreStateView) =>
    vetoes.some((veto) => veto(input, state));
  const activeTransaction = getActiveEditorTransaction(editor);

  if (activeTransaction) {
    return evaluate(activeTransaction as unknown as EditorCoreStateView);
  }

  return editor.read((state) =>
    evaluate(state as unknown as EditorCoreStateView)
  );
};

const isFilledString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export const readPersistedEnvelope = (
  input: unknown
): Readonly<{
  document: unknown;
  schema: EditorSchemaIdentity;
  selection?: unknown;
}> => {
  const envelope = readDocumentRecord(
    input,
    { document: 'required', schema: 'required', selection: 'optional' },
    rejectFacadeRecordIssue('Persisted document envelope')
  );
  const rejectSchema = (
    issue: EditorRecordIssue | Readonly<{ kind: 'identity' }>
  ): never => {
    if (issue.kind === 'identity') {
      throw new TypeError(
        'Persisted document schema is not a schema identity.'
      );
    }

    return rejectFacadeRecordIssue('Persisted document schema')(issue);
  };
  const { kind } = readDocumentRecord(
    envelope.schema,
    {
      fingerprint: 'required',
      id: 'optional',
      kind: 'required',
      version: 'optional',
    },
    rejectSchema
  );
  let schemaIdentity: EditorSchemaIdentity;

  if (kind === 'derived') {
    const { fingerprint } = readDocumentRecord(
      envelope.schema,
      { fingerprint: 'required', kind: 'required' },
      rejectSchema
    );

    if (!isFilledString(fingerprint)) return rejectSchema({ kind: 'identity' });
    schemaIdentity = Object.freeze({ fingerprint, kind });
  } else if (kind === 'named') {
    const { fingerprint, id, version } = readDocumentRecord(
      envelope.schema,
      {
        fingerprint: 'required',
        id: 'required',
        kind: 'required',
        version: 'required',
      },
      rejectSchema
    );

    if (
      !isFilledString(fingerprint) ||
      !isFilledString(id) ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 0
    ) {
      return rejectSchema({ kind: 'identity' });
    }
    schemaIdentity = Object.freeze({ fingerprint, id, kind, version });
  } else {
    return rejectSchema({ kind: 'identity' });
  }

  return { ...envelope, schema: schemaIdentity };
};

export const MAIN_ROOT_KEY = 'main';

export const EDITOR_DOCUMENT_FIELDS = Object.freeze({
  children: 'required',
  meta: 'optional',
  records: 'optional',
  roots: 'optional',
} satisfies Record<keyof EditorDocumentValue, 'optional' | 'required'>);

const defineOwnRecordProperty = <T>(
  target: Record<string, T>,
  key: string,
  value: T
): void => {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
};

export const readWeakMapAttachedRecords = (
  value: unknown
): EditorDocumentRecords | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const proto = Object.getPrototypeOf(value);

  if (proto !== Object.prototype && proto !== null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'records');

  if (
    descriptor !== undefined &&
    (descriptor.get !== undefined || descriptor.value !== undefined)
  ) {
    return undefined;
  }

  const store = getValueRecords(value);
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

      if (record !== undefined) defineOwnRecordProperty(entries, id, record);
    }
    if (Object.keys(entries).length > 0) {
      defineOwnRecordProperty(records, set, entries);
    }
  }

  return Object.keys(records).length > 0 ? records : undefined;
};

export const readAttachedDocumentRecords = (
  document: Readonly<{ records?: EditorDocumentRecords }>
): EditorDocumentRecords | undefined => {
  const descriptor = Object.getOwnPropertyDescriptor(document, 'records');

  if (descriptor !== undefined) {
    if (Object.hasOwn(descriptor, 'value') && descriptor.value !== undefined) {
      return descriptor.value as EditorDocumentRecords;
    }
    if (descriptor.get !== undefined) {
      return undefined;
    }
  }

  return readWeakMapAttachedRecords(document);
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

const holdsOwnField = (value: Record<string, unknown>, field: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, field);

  return (
    descriptor !== undefined &&
    (descriptor.get !== undefined || descriptor.value !== undefined)
  );
};

export const isEnvelopeInput = (
  value: unknown
): value is Readonly<Record<string, unknown>> &
  Readonly<{ document: unknown; schema: unknown }> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  holdsOwnField(value as Record<string, unknown>, 'document') &&
  holdsOwnField(value as Record<string, unknown>, 'schema') &&
  !holdsOwnField(value as Record<string, unknown>, 'children');

export const isAuthoredPreview = (view: Editor) =>
  readAuthoredView(view)?.preview !== undefined;

export const isAuthoredProposing = (view: Editor) =>
  readAuthoredView(view)?.intent === 'propose';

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

export const hasAuthoredRuntime = (view: Editor): boolean =>
  readAuthoredView(view) !== undefined;

export const holdsCaret = (view: Editor): boolean => {
  const owner = getCaretOwner(view);

  return (
    !!owner &&
    owner.presentation === getViewPresentation(view) &&
    (owner.root ?? MAIN_ROOT_KEY) === (view.read.view.root() ?? MAIN_ROOT_KEY)
  );
};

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

export {
  captureTextQuoteAnchor,
  captureTextQuoteAnchorInNodes,
  captureTextQuoteAnchorsInNodes,
  ContentSlice,
  createBranch,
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
  EditorLensElementsSpec,
  EditorLensHoistRange,
  EditorLensHoistSpec,
  LensElementContext,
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
  HistoryBatchEntry,
  HistorySessionOwner,
  HistorySessionReplay,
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
  EditorCreateUnknownRecordsPolicy,
  EditorSchemaAssertDocumentOptions,
  EditorSchemaContribution,
  EditorSchemaDeclaration,
  EditorSchemaDerivedDefinition,
  EditorSchemaElement,
  EditorSchemaValidationDiagnostic,
  EditorSchemaPlugin,
  EditorSchemaIdentity,
  EditorSchemaOverride,
  EditorSchemaOverrideInput,
  EditorSchemaUnknownPolicy,
  EditorSchemaUnknownRecordsPolicy,
  EditorSnapshotUnknownRecordsPolicy,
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
  EditorDirectUpdate,
  EditorGenericMethod,
  EditorNodeTypeProvider,
  EditorStateViewProvider,
  EditorUpdateTransactionProvider,
  EditorValueTypeProvider,
  PluginDependencyContractReference as RuntimePluginDependencyContractReference,
  PluginDependencyReferenceFor as RuntimePluginDependencyReferenceFor,
  PluginInstalledCapabilitiesOf as RuntimePluginInstalledCapabilitiesOf,
  PluginTypeProviderOf as RuntimePluginTypeProviderOf,
  PluginWitnessFor as RuntimePluginWitnessFor,
  StripTxOnly,
} from 'plitejs/internal';
export {
  afterActiveTransactionEnds,
  assertDetachedSelectionSupported,
  attachTransactionSpecAfterCommit,
  authoredDirectProperties,
  brandPluginDescriptor as brandRuntimePluginDescriptor,
  canPlaceBlocksAtPath,
  captureHistoryAnchor,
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
  fingerprintEditorDocumentValue,
  fitSlicePlacements,
  getActiveCommandEditor,
  getActiveEditorTransaction,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getActiveEditorUpdateTags,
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
  getEditorUpdateRoot,
  getInternalEditorRuntimeOwner,
  getMutationVersion,
  getPluginCompartmentInput,
  getPluginContributions,
  getRecordSetVersion,
  getSchemaElementSourceReference,
  getSnapshotVersion,
  getStateFieldEqualityFn,
  getStateViewPresentation,
  getUpdateStartValue,
  getValueRecords,
  getViewAuthor,
  getViewCommitSource,
  getViewPresentation,
  hasChangeListeners,
  hasNonWritableAt,
  initializePluginEntries,
  isDocumentView,
  isEditorClosingOrDestroyed,
  isEditorDraftView,
  isEditorDryRun,
  isEditorLensView,
  isEditorPublishingCommit,
  isPersistedEffect,
  isPlugin as isRuntimePlugin,
  isProposeOnlyView,
  isRangeReplacedAsSlice,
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
  readCoreWork,
  readDocumentRecord,
  readEditorCommitChangesHistoryTopStep,
  readEditorCommitHistoryEntry,
  readEditorSyncAccess,
  readElementPropertyWrites,
  readingCovered,
  readOptionalRuntimeRootEditorLookup,
  readRecord,
  readRootContentTarget,
  readRootViewContentUse,
  readRootViewUse,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  readShownViewUse,
  readViewPage,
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
  setElementFactoryRendererCapability,
  setPluginPortalFactory,
  setRetainedTextFlowRendererCapability,
  setSelectionAsView,
  setShownSelectionAsView,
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
