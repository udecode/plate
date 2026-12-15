import { createEditorViewRuntime } from '../editor-runtime-view';
import { correctDocument } from '../editor/correct-document';
import type {
  AnyEditor,
  CreateEditorOptions,
  DescendantIn,
  Descendant,
  Editor,
  EditorCreateUnknownRecordsPolicy,
  EditorKeyApi,
  EditorCommit,
  EditorCommitListener,
  PluginInput,
  PluginReference,
  EditorSnapshot,
  EditorStateField,
  EditorStateView,
  EditorTransactionSpecBuilder,
  EditorUpdateContext,
  EditorUpdateTransaction,
  PersistedSelection,
  PluginsOf,
  Location,
  NodeKey,
  SnapshotInput,
  ValueOf,
  Value,
} from '../interfaces';
import { SelectionApi } from '../interfaces/selection';
import {
  EDITOR_OPTION_KEYS,
  readEditorOptions,
} from '../internal/editor-options';
import {
  type EditorKernel,
  ensureEditorKernel,
  getEditorKernel,
  installKernelCapability,
  isNoncanonicalChangeError,
  isSchemaValidationError,
  registerCoreEditorFactory,
  registerCoreHydrator,
  registerKernelChangeBuilder,
  registerKernelChangeSerializer,
} from '../kernel/editor-kernel';
import { adoptNodeKeyScope, setNodeKey } from '../utils/node-keys';
import { createEditorAnchorApi } from './anchor';
import {
  consumeAnchorHistoryCapture,
  hasAnchorHistoryRecovery,
  hasScopedAnchorListeners,
  mapAnchorHistoryRecovery,
  mergeAnchorHistoryRecovery,
  stageAnchorHistoryRecovery,
} from './anchor-state';
import {
  authoredDocumentCapabilityPoint,
  type NativeAuthoredDocumentCapability,
} from './authored-document-capability';
import { getAuthoredUpdateView } from './authored-runtime';
import { shareBranchDocumentStore } from './branch-host';
import {
  type DocumentChange,
  documentChangeBetween,
} from './change/document-change';
import { createCommandDispatch } from './command-dispatch';
import {
  type AdmittedDocument,
  admitDocument,
  admitEditorDocument,
  documentAdmissionPoint,
  onlyDocumentAdmission,
  repairLoadedDocument,
} from './document-admission';
import {
  getEditorDocumentValue,
  readStoredDocumentRevision,
  readStoredElementRevision,
} from './document-revisions';
import { isEnvelopeInput } from './document-shape';
import { assertNoDocumentViewRead } from './document-view-read';
import {
  getCurrentSelectionRoot,
  initializeEditorSchemaSelection,
  invalidateEditorTransactionSpecs,
  snapshotInitialDocumentState,
  withEditorRootChildren,
  withEditorUpdateRootScope,
} from './draft-selection';
import { runEditorCan } from './editor-can';
import {
  createEditorCanApi,
  createEditorReadApi,
  createEditorUpdateApi,
} from './editor-lifecycle-api';
import { createEditorReadRuntime } from './editor-read-runtime';
import {
  type InternalPluginPublicationEntry,
  type InternalPluginRuntime,
  type InternalEditorRuntime,
  type InternalEditorSnapshotRuntime,
  type InternalEditorTransactionRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
  setEditorRuntime,
} from './editor-runtime';
import {
  createDetachedEditorSchema,
  createEditorSchema,
  type InternalEditorSchemaApi,
} from './editor-schema';
import { loadElementIds } from './element-id';
import { getFragment } from './get-fragment';
import { getViewLensSession } from './lens-host';
import { setEditorLifecycleErrorSink } from './lifecycle-error';
import { subscribe, subscribeCommit, subscribeFence } from './listener-state';
import { getOwnerStore } from './owner-store';
import {
  destroyEditor,
  markEditorBranch,
  markEditorDormant,
} from './plugin-lifecycle';
import { createEditorViewPluginApis } from './plugin-portals';
import {
  extendEditor,
  type PreparedEditorSchemaCompilation,
  prepareInitialPluginPublication,
  prepareScopedPluginPublication,
} from './plugin-publication';
import {
  assertPluginPublicationInactive,
  createPluginRegistry,
  finalizePluginRegistry,
  getCompiledEditorSchema,
  getPluginContributions,
  getPluginRegistry,
  initializeBasePluginRegistry,
  registerBasePluginRegistryShapeKey,
  registerEffectTypeInRegistry,
  setPluginDescriptorAliases,
} from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { registerEditorTransactionGuard } from './record-commit-enforcement';
import { preserveValueRecords } from './record-store';
import { constructLoadedDocumentChange } from './representation';
import {
  createElementIdMint,
  createReservedElementIdProperty,
} from './reserved-element-id';
import type {
  CompiledEditorSchema,
  EditorSchemaContract,
} from './schema-compiler';
import { screenReaderAnnouncementEffect } from './screen-reader-announcement';
import {
  assertSelectionSupported,
  mapDetachedSelectionThroughChange,
  mapSelectionThroughChange,
} from './selection-protocol';
import { createSliceFitTransactionSpec } from './slice-fit';
import {
  initializeEditorSchemaSnapshot,
  resolveSnapshotSelection,
} from './snapshot-replace';
import {
  getChildList,
  getChildren,
  getLastCommit,
  getLiveSelection,
} from './state-live-queries';
import {
  getPathByNodeKey,
  getNodeKey,
  getSnapshot,
  initializeEditorSchemaDocument,
  initializePublicState,
  loadOpenedRecords,
  saveEditorSchemaDocument,
  saveEditorSchemaSelection,
} from './state-snapshots';
import { repairEditorValue } from './transaction-commit-phases';
import {
  readEditor,
  readEditorStored,
  updateEditor,
} from './transaction-runner';
import {
  createTransactionSpec,
  applyTransactionSpecToDocument,
  extendTransactionSpec,
} from './transaction-spec';
import {
  getActiveEditorTransaction,
  getActiveUpdateView,
  getUpdateView,
} from './transaction-view';
import { seedUniqueMaps } from './unique-directory';
import type { InternalEditorUpdateOptions } from './update-policy';
import { snapshotEditorJsonValue } from './value-codec';
import { getEditorViewState, isModelEditorViewing } from './view-state';

let nextEditorId = 0;
const PENDING_SCHEMA_BOOTSTRAP = new WeakSet<AnyEditor>();
const SCHEMA_BOOTSTRAP_DOCUMENT_CHANGED = new WeakSet<AnyEditor>();
const SCHEMA_BOOTSTRAP_CLEANUPS = new WeakMap<AnyEditor, () => void>();

const disarmSchemaBootstrap = (editor: AnyEditor) => {
  PENDING_SCHEMA_BOOTSTRAP.delete(editor);
  SCHEMA_BOOTSTRAP_DOCUMENT_CHANGED.delete(editor);
  SCHEMA_BOOTSTRAP_CLEANUPS.get(editor)?.();
  SCHEMA_BOOTSTRAP_CLEANUPS.delete(editor);
};

const armSchemaBootstrap = (editor: AnyEditor) => {
  PENDING_SCHEMA_BOOTSTRAP.add(editor);
  const cleanup = subscribeCommit(editor, (commit) => {
    if (commit.changes.empty) return;

    SCHEMA_BOOTSTRAP_DOCUMENT_CHANGED.add(editor);
    cleanup();
    SCHEMA_BOOTSTRAP_CLEANUPS.delete(editor);
  });

  SCHEMA_BOOTSTRAP_CLEANUPS.set(editor, cleanup);
};

/**
 * Plugin tuple inferred from a `createEditor` options object.
 *
 * @internal
 */
export type PluginsFromOptions<TOptions> = TOptions extends {
  readonly plugins: infer TPlugins extends readonly unknown[];
}
  ? TPlugins
  : readonly [];

const createEditorId = () => `editor-${(nextEditorId += 1)}`;

const applyInitialSelection = (
  editor: AnyEditor,
  selection: PersistedSelection
) => {
  const explicitSelection =
    selection !== null && selection !== 'start' && selection !== 'end'
      ? selection
      : null;

  if (explicitSelection !== null) {
    if (!SelectionApi.isSelection(explicitSelection)) {
      assertSelectionSupported(editor, explicitSelection);
    }
    if (SelectionApi.isText(explicitSelection)) {
      if (explicitSelection.anchor.root !== explicitSelection.focus.root) {
        throw new Error('Cannot target multiple editor roots in one range.');
      }
      if (explicitSelection.marks !== undefined) {
        snapshotEditorJsonValue(explicitSelection.marks, 'editor selection');
      }
    }
  }

  const selectedRoot =
    explicitSelection !== null
      ? (SelectionApi.root(explicitSelection) ?? MAIN_ROOT_KEY)
      : MAIN_ROOT_KEY;

  if (explicitSelection !== null && selectedRoot !== MAIN_ROOT_KEY) {
    const { roots } = getEditorDocumentValue(editor);

    if (!roots || !Object.hasOwn(roots, selectedRoot)) {
      throw new Error(
        'Initial selection cannot be mapped through schema fitting.'
      );
    }
  }

  initializeEditorSchemaSelection(
    editor,
    withEditorUpdateRootScope(editor, selectedRoot, () =>
      resolveSnapshotSelection(editor, selection)
    ),
    selectedRoot
  );
};

const publishInitialPlugins = <TEditor extends AnyEditor>(
  editor: TEditor,
  input: PluginInput | readonly InternalPluginPublicationEntry[],
  explicitInitialDocument: boolean,
  options: Readonly<{
    allowEmptyDocument?: boolean;
    initialize?: (
      transaction: EditorTransactionSpecBuilder<
        ValueOf<TEditor>,
        PluginsOf<TEditor>
      >
    ) => void;
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput<ValueOf<TEditor>>;
    selectionOverride?: Readonly<{ selection: PersistedSelection }>;
    trustedSharedSource?: AnyEditor;
    unknownRecords?: EditorCreateUnknownRecordsPolicy;
  }> = {},
  compiledEntries = false
) => {
  if (hasScopedAnchorListeners(editor)) {
    throw new Error(
      'Editor schema initialization requires an editor without active anchors.'
    );
  }
  const hasTrustedSharedSource = options.trustedSharedSource !== undefined;
  const publication = compiledEntries
    ? prepareScopedPluginPublication(
        editor,
        input as readonly InternalPluginPublicationEntry[],
        options.initialValue || hasTrustedSharedSource
          ? {
              initialPublication: true,
              initializeDocument: false,
              ...(options.unknownRecords !== undefined
                ? { unknownRecords: options.unknownRecords }
                : {}),
              validateDocument: false,
            }
          : {
              initialPublication: true,
              initializeDocument: !explicitInitialDocument,
              ...(options.unknownRecords !== undefined
                ? { unknownRecords: options.unknownRecords }
                : {}),
            }
      )
    : prepareInitialPluginPublication(
        editor,
        input as PluginInput,
        !explicitInitialDocument && !hasTrustedSharedSource,
        !hasTrustedSharedSource,
        options.unknownRecords
      );
  const restoreDocument = saveEditorSchemaDocument(editor);
  const restoreSelection = saveEditorSchemaSelection(editor);
  const preparedDocumentValidated =
    publication.configurationChanged &&
    explicitInitialDocument &&
    publication.documentChange.empty &&
    options.unknownRecords !== 'reject';
  const validatePublishedDocument = (
    requireExplicitDocument = explicitInitialDocument,
    validateDocument = true
  ) => {
    const publishedDocument = getEditorDocumentValue(editor);

    if (
      requireExplicitDocument &&
      !options.allowEmptyDocument &&
      publishedDocument.children.length === 0
    ) {
      throw new Error(
        'initialValue is invalid! Expected at least one element.'
      );
    }

    assertSelectionSupported(
      editor,
      getLiveSelection(editor),
      publishedDocument,
      getCurrentSelectionRoot(editor)
    );
    if (validateDocument && publication.configurationChanged) {
      publication.validateDocument(publishedDocument);
    } else if (validateDocument) {
      const schema: InternalEditorSchemaApi = getEditorSchema(editor);

      schema.assertDocument(
        publishedDocument,
        options.unknownRecords === 'reject'
          ? { unknownRecords: 'reject' }
          : undefined
      );
    }
  };

  try {
    publication.stage(() => {
      // Load and validate the initial document and selection under the
      // candidate schema before any plugin activates.
      if (options.trustedSharedSource) {
        shareBranchDocumentStore(
          options.trustedSharedSource,
          editor,
          publication.schemaCompilation().schema
        );
        if (!getOwnerStore(editor).rootDirectory) {
          seedUniqueMaps(editor);
        }
        if (options.initialSelection !== undefined) {
          applyInitialSelection(editor, options.initialSelection);
          assertSelectionSupported(
            editor,
            getLiveSelection(editor),
            getEditorDocumentValue(editor),
            getCurrentSelectionRoot(editor)
          );
        }
      } else if (options.initialValue) {
        const resolvedSnapshot = options.initialValue();

        const snapshotResult = initializeEditorSchemaSnapshot(
          editor,
          resolvedSnapshot,
          options.selectionOverride,
          options.unknownRecords
        );
        validatePublishedDocument(
          !isEnvelopeInput(resolvedSnapshot),
          !snapshotResult.alreadyValidated
        );
      } else {
        const mappedSelection = publication.preparedDocument
          ? (() => {
              const compilation = publication.schemaCompilation();
              const current = getEditorDocumentValue(editor);
              const prepared = publication.preparedDocument;
              const merged = preserveValueRecords(current, {
                children: prepared.children,
                ...(current.meta === undefined ? {} : { meta: current.meta }),
                ...(current.records === undefined
                  ? {}
                  : { records: current.records }),
                ...(prepared.roots === undefined
                  ? {}
                  : { roots: prepared.roots }),
              }) as AdmittedDocument;

              initializeEditorSchemaDocument(
                editor,
                merged,
                compilation.schema,
                true
              );

              return null;
            })()
          : adoptInitialDocumentChange(
              editor,
              publication.documentChange,
              publication.schemaCompilation()
            );
        if (options.initialSelection !== undefined) {
          applyInitialSelection(editor, options.initialSelection);
        } else if (mappedSelection) {
          initializeEditorSchemaSelection(
            editor,
            mappedSelection.selection,
            mappedSelection.root
          );
        }
        validatePublishedDocument(
          explicitInitialDocument,
          !preparedDocumentValidated
        );
      }
    });
    publication.commit();
    getEditorSchema(editor).adoptDocumentBaseline(
      getEditorDocumentValue(editor)
    );

    if (options.initialize) {
      const spec = createTransactionSpec(editor, options.initialize);

      if (
        spec.effects.length > 0 ||
        spec.annotations.length > 0 ||
        spec.tags.length > 0
      ) {
        throw new Error(
          'Editor schema initialization cannot publish effects, annotations, or tags.'
        );
      }
      const initializedDocument = applyTransactionSpecToDocument(
        editor,
        spec,
        getEditorDocumentValue(editor)
      );
      const admitted = admitEditorDocument(editor, initializedDocument);

      initializeEditorSchemaDocument(
        editor,
        admitted.document,
        getCompiledEditorSchema(editor)
      );
      if (spec.selection) {
        const root = spec.selection.root ?? 'main';

        initializeEditorSchemaSelection(
          editor,
          mapSelectionThroughChange(
            editor,
            spec.selection.value,
            admitted.change,
            initializedDocument,
            admitted.document,
            root,
            { association: 'backward', preferPositionMapping: true }
          ).selection,
          root
        );
      }
      validatePublishedDocument(
        explicitInitialDocument || !!options.initialValue
      );
    }
    publication.beforePublish();
    publication.finalize();
    invalidateEditorTransactionSpecs(editor);
  } catch (error) {
    publication.rollback();
    restoreDocument();
    restoreSelection();
    throw error;
  }
  publication.afterPublish();
  if (!options.trustedSharedSource || !getOwnerStore(editor).rootDirectory) {
    seedUniqueMaps(editor);
  }

  if (getPluginRegistry(editor).schemaContributions.records.size > 0) {
    disarmSchemaBootstrap(editor);
  }
};

const adoptInitialDocumentChange = (
  editor: AnyEditor,
  change: DocumentChange,
  compilation: PreparedEditorSchemaCompilation | null
) => {
  if (change.empty) return null;

  const initialDocument = getEditorDocumentValue(editor);
  const initialSelection = getLiveSelection(editor);
  const initialSelectionRoot = getCurrentSelectionRoot(editor);
  const schema = compilation?.schema ?? getCompiledEditorSchema(editor);
  const admitted = admitDocument(
    compilation &&
      onlyDocumentAdmission(compilation.contributions(documentAdmissionPoint)),
    change.apply(initialDocument),
    schema
  );

  initializeEditorSchemaDocument(editor, admitted.document, schema, true);
  if (!initialSelection) return null;

  const detachedSchema = compilation
    ? createDetachedEditorSchema(schema, admitted.document)
    : null;
  const mapped = detachedSchema
    ? mapDetachedSelectionThroughChange(
        detachedSchema,
        initialSelection,
        change.compose(admitted.change),
        initialDocument,
        admitted.document,
        initialSelectionRoot,
        { association: 'backward', preferPositionMapping: true }
      )
    : mapSelectionThroughChange(
        editor,
        initialSelection,
        change.compose(admitted.change),
        initialDocument,
        admitted.document,
        initialSelectionRoot,
        { association: 'backward', preferPositionMapping: true }
      ).selection;

  if (!mapped) {
    throw new Error(
      'Initial selection cannot be mapped through schema fitting.'
    );
  }
  if (
    detachedSchema &&
    SelectionApi.isText(initialSelection) &&
    initialSelection.marks !== undefined &&
    SelectionApi.isText(mapped)
  ) {
    const marksRoot =
      mapped.focus.root ?? SelectionApi.root(mapped) ?? initialSelectionRoot;

    detachedSchema.validateTextPropertiesAtValue(
      initialSelection.marks,
      mapped.focus.path,
      admitted.document,
      marksRoot
    );
  }

  return { root: initialSelectionRoot, selection: mapped };
};

const assertEditorSchemaBootstrap = (editor: AnyEditor) => {
  const kernel = getEditorKernel(editor);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(editor, kernel);
  }
  if (!PENDING_SCHEMA_BOOTSTRAP.has(editor)) {
    throw new Error(
      'Editor schema initialization requires an editor without an installed schema.'
    );
  }
  if (getPluginRegistry(editor).schemaContributions.records.size > 0) {
    disarmSchemaBootstrap(editor);
    throw new Error('Editor schema is already initialized.');
  }
  const document = getEditorDocumentValue(editor);
  const hasDocument =
    document.children.length > 0 ||
    Object.values(document.roots ?? {}).some((children) => children.length > 0);

  if (SCHEMA_BOOTSTRAP_DOCUMENT_CHANGED.has(editor)) {
    disarmSchemaBootstrap(editor);
    throw new Error(
      'Editor schema initialization requires an unchanged document.'
    );
  }

  return hasDocument;
};

/** Compile immutable schema and persistent-field authority without publishing it. @internal */
export const withCompiledEditorSchemaCapabilityEntries = <T>(
  editor: AnyEditor,
  entries: readonly InternalPluginPublicationEntry[],
  run: (
    compilation: Readonly<{
      authored?: NativeAuthoredDocumentCapability;
      contract: EditorSchemaContract;
      fields: ReadonlyArray<EditorStateField<any>>;
      schema: CompiledEditorSchema;
    }>
  ) => T
): T => {
  assertPluginPublicationInactive(editor);
  const hasDocument = assertEditorSchemaBootstrap(editor);

  if (hasDocument || hasScopedAnchorListeners(editor)) {
    throw new Error(
      'Editor schema compilation requires an empty editor without active anchors.'
    );
  }
  const publication = prepareScopedPluginPublication(editor, entries, {
    initialPublication: true,
    validateDocument: false,
  });

  try {
    const compilation = publication.schemaCompilation();
    const authored = compilation.contributions(authoredDocumentCapabilityPoint);

    if (authored.length > 1) {
      throw new Error(
        'Editor schema compilation received multiple authored document capabilities.'
      );
    }

    return run(
      Object.freeze({
        ...(authored[0] ? { authored: authored[0] } : {}),
        contract: publication.schemaContract(),
        fields: compilation.fields,
        schema: compilation.schema,
      })
    );
  } finally {
    publication.rollback();
  }
};

/** Read the single published authored document capability, when installed. @internal */
export const getEditorAuthoredDocumentCapability = (
  editor: AnyEditor
): NativeAuthoredDocumentCapability | undefined => {
  const capabilities = getPluginContributions(
    editor,
    authoredDocumentCapabilityPoint
  );

  if (capabilities.length > 1) {
    throw new Error(
      'Editor schema contains multiple authored document capabilities.'
    );
  }

  return capabilities[0];
};

/** Replace the derived base schema on one unchanged raw editor. @internal */
export const initializePlugins = <TEditor extends AnyEditor>(
  editor: TEditor,
  input: PluginInput,
  options: Readonly<{
    initialize?: (
      transaction: EditorTransactionSpecBuilder<
        ValueOf<TEditor>,
        PluginsOf<TEditor>
      >
    ) => void;
    /** Resolve one post-publication initial value for direct schema adoption. */
    initialValue?: () => SnapshotInput<ValueOf<TEditor>>;
  }> = {}
) => {
  const kernel = getEditorKernel(editor);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(editor, kernel);
  }
  publishInitialPlugins(
    editor,
    input,
    assertEditorSchemaBootstrap(editor),
    options
  );
};

/** Publish owner-compiled plugin entries against one unchanged editor. @internal */
export const initializePluginEntries = <TEditor extends AnyEditor>(
  editor: TEditor,
  entries: readonly InternalPluginPublicationEntry[],
  options: Readonly<{
    descriptorAliases?: ReadonlyMap<PluginReference, PluginReference>;
    initialize?: (
      transaction: EditorTransactionSpecBuilder<
        ValueOf<TEditor>,
        PluginsOf<TEditor>
      >
    ) => void;
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput<ValueOf<TEditor>>;
    trustedSharedSource?: AnyEditor;
    unknownRecords?: EditorCreateUnknownRecordsPolicy;
  }> = {}
) => {
  const kernel = getEditorKernel(editor);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(editor, kernel);
  }
  if (options.descriptorAliases) {
    setPluginDescriptorAliases(editor, options.descriptorAliases);
  }
  publishInitialPlugins(
    editor,
    entries,
    assertEditorSchemaBootstrap(editor),
    options,
    true
  );
};

/** @internal */
export const createDormantEditor = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins> = {}
): Editor<V, TPlugins> => createEditorImplementation(options, 'dormant');

/** @internal */
export const createBranchEditor = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins> = {},
  trustedSharedSource?: AnyEditor
): Editor<V, TPlugins> =>
  createEditorImplementation(options, 'branch', false, trustedSharedSource);

/** @internal */
export const createEditorFromResolved = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean
): Editor<V, TPlugins> =>
  createEditorImplementation(options, dormant ? 'dormant' : 'live', true);

let defaultBasePluginRegistry: ReturnType<
  typeof finalizePluginRegistry
> | null = null;

const createDefaultBasePluginRegistry = () => {
  if (!defaultBasePluginRegistry) {
    const baseRegistry = createPluginRegistry();

    registerEffectTypeInRegistry(
      baseRegistry,
      'core:screen-reader-announcement',
      screenReaderAnnouncementEffect
    );
    defaultBasePluginRegistry = finalizePluginRegistry(baseRegistry);
    registerBasePluginRegistryShapeKey(
      defaultBasePluginRegistry,
      defaultBasePluginRegistry
    );
  }

  const mint = createElementIdMint();
  const compiled = Object.freeze({
    ...defaultBasePluginRegistry.schemaContributions.compiled,
    elementIdMint: mint,
    reservedElementId: createReservedElementIdProperty(mint),
  });
  const schemaContributions = Object.freeze({
    ...defaultBasePluginRegistry.schemaContributions,
    compiled,
  });
  const instance = Object.freeze({
    ...defaultBasePluginRegistry,
    schemaContributions,
  });

  registerBasePluginRegistryShapeKey(instance, defaultBasePluginRegistry);

  return instance;
};

const attachCoreKernelSlots = (editor: AnyEditor): EditorKernel => {
  const kernel = ensureEditorKernel(editor);

  kernel.coreHydrated = true;
  installKernelCapability(editor, 'anchors', {
    consumeHistoryCapture: consumeAnchorHistoryCapture,
    enabled: true,
    hasHistoryRecovery: hasAnchorHistoryRecovery,
    mapHistoryRecovery: mapAnchorHistoryRecovery,
    mergeHistoryRecovery: mergeAnchorHistoryRecovery,
    stageHistoryRecovery: stageAnchorHistoryRecovery,
  });
  installKernelCapability(editor, 'authored', {
    enabled: true,
    getUpdateView: (target) => getAuthoredUpdateView(target),
  });
  installKernelCapability(editor, 'lens', {
    enabled: true,
    getSession: (target) => getViewLensSession(target),
  });
  installKernelCapability(editor, 'records', {
    enabled: true,
    registerTransactionGuard: (target, guard) =>
      registerEditorTransactionGuard(target, guard),
  });
  installKernelCapability(editor, 'editorSchema', {
    enabled: true,
    isNoncanonicalChangeError,
    isSchemaValidationError,
  });
  installKernelCapability(editor, 'pluginRuntime', { enabled: true });
  installKernelCapability(editor, 'snapshotIndex', { enabled: true });
  installKernelCapability(editor, 'sliceFit', { enabled: true });
  installKernelCapability(editor, 'v4', { enabled: true });

  return kernel;
};

/** @internal */
export const hydrateCoreCapabilitiesOntoEditor = (
  targetEditor: AnyEditor,
  kernel: EditorKernel,
  overrideOptions?: CreateEditorOptions<Value, readonly unknown[]>,
  lifetime: 'branch' | 'dormant' | 'live' = 'live'
): AnyEditor => {
  registerCoreEditorFactory((options, dormant) =>
    createEditorImplementation(
      options as CreateEditorOptions<Value, readonly unknown[]>,
      dormant,
      true
    )
  );
  registerCoreHydrator(hydrateCoreCapabilitiesOntoEditor);
  registerKernelChangeBuilder((before, after) =>
    documentChangeBetween(before, after)
  );
  registerKernelChangeSerializer((before, after) =>
    documentChangeBetween(before, after).toJSON()
  );
  if (kernel.coreHydrated) return targetEditor;

  const priorCommitListeners = [...kernel.commitListeners];
  const priorFenceListeners = [...kernel.fenceListeners];
  const priorGuards = [...kernel.transactionGuards];
  const priorDynamicPlugins = [...kernel.dynamicInstalledPlugins];
  const customDestroy =
    kernel.kernelDestroy && targetEditor.destroy !== kernel.kernelDestroy
      ? targetEditor.destroy
      : null;
  const preHydrateKeys: Array<readonly [number[], NodeKey, object]> = [];
  const pendingKeyMap = new Map<string, NodeKey>();
  const collectPreHydrateKeys = (
    list: readonly Descendant[],
    prefix: number[]
  ): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      const existingKey = kernel.nodeToKey.get(node);

      if (existingKey !== undefined) {
        preHydrateKeys.push([path, existingKey, node]);
        pendingKeyMap.set(path.join(','), existingKey);
      }
      if ('children' in node && Array.isArray(node.children)) {
        collectPreHydrateKeys(node.children as readonly Descendant[], path);
      }
    }
  };

  collectPreHydrateKeys(kernel.children, []);
  if (pendingKeyMap.size > 0) {
    adoptNodeKeyScope(targetEditor, kernel.keyScope, kernel.nextKeyId);
    kernel.pendingHydrateKeys = pendingKeyMap;
  }

  const savedDescriptors = Object.getOwnPropertyDescriptors(targetEditor);
  const savedCoreHydrated = kernel.coreHydrated;
  const savedCoreDelegates = kernel.coreDelegates;
  const savedHookMask = kernel.hookMask;
  const savedRuntime = getEditorRuntimeOwner(targetEditor);

  const savedOptions =
    overrideOptions ??
    (kernel.initialOptions as
      | CreateEditorOptions<Value, readonly unknown[]>
      | undefined) ??
    {};

  const liveInitialValue =
    kernel.version > 0
      ? kernel.roots || kernel.meta !== undefined
        ? {
            children: kernel.children,
            ...(kernel.meta !== undefined ? { meta: kernel.meta } : {}),
            ...(kernel.roots ? { roots: kernel.roots } : {}),
          }
        : kernel.children
      : savedOptions.initialValue;

  const liveInitialSelection =
    kernel.version > 0 || kernel.selectionExplicit
      ? kernel.selection
      : savedOptions.initialSelection;

  const hydratedOptions: CreateEditorOptions<Value, readonly unknown[]> = {
    ...savedOptions,
    ...(targetEditor.id !== undefined ? { id: targetEditor.id } : {}),
    ...(liveInitialValue !== undefined
      ? {
          initialValue: liveInitialValue as CreateEditorOptions<
            Value,
            readonly unknown[]
          >['initialValue'],
        }
      : {}),
    ...(liveInitialSelection !== undefined
      ? { initialSelection: liveInitialSelection }
      : {}),
    ...(kernel.maxLength !== undefined ? { maxLength: kernel.maxLength } : {}),
    ...(kernel.readOnly ? { readOnly: true } : {}),
  };

  try {
    createEditorImplementation(
      hydratedOptions,
      kernel.dormant ? 'dormant' : lifetime,
      true,
      undefined,
      targetEditor
    );
  } catch (error) {
    // Atomic rollback: restore targetEditor descriptors and kernel state intact.
    for (const k of Reflect.ownKeys(targetEditor)) {
      if (!(k in savedDescriptors)) {
        try {
          delete (targetEditor as unknown as Record<PropertyKey, unknown>)[k];
        } catch {
          // ignore non-configurable
        }
      }
    }
    for (const k of Reflect.ownKeys(savedDescriptors)) {
      try {
        Object.defineProperty(targetEditor, k, savedDescriptors[k as string]);
      } catch {
        // ignore non-configurable
      }
    }
    kernel.coreHydrated = savedCoreHydrated;
    kernel.coreDelegates = savedCoreDelegates;
    kernel.hookMask = savedHookMask;
    kernel.pendingHydrateKeys = null;
    void savedRuntime;
    throw error;
  }

  kernel.pendingHydrateKeys = null;

  if (kernel.kernelDestroy !== null) {
    kernel.coreDelegates = {
      anchor: targetEditor.anchor as (...args: any[]) => any,
      can: targetEditor.can,
      destroy: targetEditor.destroy,
      install: targetEditor.install as (
        plugin: unknown,
        pluginOptions?: unknown
      ) => () => void,
      key: targetEditor.key as (...args: any[]) => any,
      read: targetEditor.read,
      subscribeCommit: (listener) => subscribeCommit(targetEditor, listener),
      subscribeFence: (listener) => subscribeFence(targetEditor, listener),
      update: targetEditor.update,
    };
  }

  if (customDestroy) {
    (targetEditor as { destroy: () => void }).destroy = customDestroy;
  }

  if (kernel.storedMarks) {
    const savedMarks = kernel.storedMarks;

    targetEditor.update((tx) => {
      for (const [k, v] of Object.entries(savedMarks)) {
        tx.marks.add(k, v);
      }
    });
  }

  if (preHydrateKeys.length > 0) {
    const coreChildren = getChildren(targetEditor);

    for (const [path, preKey, preNode] of preHydrateKeys) {
      setNodeKey(preNode, targetEditor, preKey, 'stored', true);
      let cur: readonly Descendant[] = coreChildren;
      let coreNode: Descendant | null = null;

      for (const idx of path) {
        const next = cur[idx];

        if (!next) {
          coreNode = null;
          break;
        }
        coreNode = next;
        cur =
          'children' in next && Array.isArray(next.children)
            ? (next.children as readonly Descendant[])
            : [];
      }
      if (coreNode) {
        setNodeKey(coreNode, targetEditor, preKey, 'stored', true);
      }
    }
  }

  kernel.commitListeners.clear();
  kernel.fenceListeners.clear();
  kernel.transactionGuards.clear();
  kernel.installedPluginRefs.clear();
  kernel.dynamicInstalledPlugins.length = 0;
  kernel.initialOptions = undefined;

  for (const listener of priorCommitListeners) {
    const unsub = subscribeCommit(
      targetEditor,
      listener as EditorCommitListener
    );

    kernel.listenerHydratedUnsubs.set(listener, unsub);
  }
  for (const listener of priorFenceListeners) {
    const unsub = subscribeFence(
      targetEditor,
      listener as EditorCommitListener
    );

    kernel.listenerHydratedUnsubs.set(listener, unsub);
  }
  for (const guard of priorGuards) {
    registerEditorTransactionGuard(targetEditor, guard);
  }
  for (const dynPlugin of priorDynamicPlugins) {
    targetEditor.install(dynPlugin as PluginInput);
  }
  if (kernel.onHydrateAnchors) {
    kernel.onHydrateAnchors(targetEditor);
  }

  return targetEditor;
};

const createEditorImplementation = <
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins>,
  lifetime: 'branch' | 'dormant' | 'live' | boolean,
  validated = false,
  trustedSharedSource?: AnyEditor,
  targetEditor?: AnyEditor
): Editor<V, TPlugins> => {
  const resolvedLifetime: 'branch' | 'dormant' | 'live' =
    typeof lifetime === 'boolean' ? (lifetime ? 'dormant' : 'live') : lifetime;
  const resolved = validated
    ? options
    : (readEditorOptions(options, EDITOR_OPTION_KEYS) as CreateEditorOptions<
        V,
        TPlugins
      >);
  let editor!: Editor<V, TPlugins>;
  const runtimeEditor = () => editor;
  const schema: InternalEditorSchemaApi<V> = createEditorSchema(runtimeEditor);

  const pluginRuntime = {
    schema,
    install: (plugin, pluginOptions) =>
      extendEditor(editor, plugin, pluginOptions),
    preparePluginPublication: (entries, publicationOptions) =>
      prepareScopedPluginPublication(editor, entries, publicationOptions),
  } satisfies InternalPluginRuntime<V>;

  const snapshotRuntime = {
    getChildList: () => getChildList(editor),
    getChildren: () => getChildren(editor),
    getFragment: () => getFragment(editor) as Array<DescendantIn<V>>,
    getLastCommit: () => getLastCommit(editor) as EditorCommit<V> | null,
    getPathByNodeKey: (nodeKey) => getPathByNodeKey(editor, nodeKey),
    getNodeKey: (path) => getNodeKey(editor, path),
    getSelection: () => getLiveSelection(editor),
    getSnapshot: () => getSnapshot(editor) as EditorSnapshot<V>,
  } satisfies InternalEditorSnapshotRuntime<V>;

  const runtimeBoundaryEditor = () => editor as unknown as Editor<V, any>;

  const transactionRuntime = {
    can: (fn, canOptions) =>
      runEditorCan(runtimeBoundaryEditor(), fn, canOptions),
    read: (fn) => readEditor(runtimeBoundaryEditor(), fn),
    runCommand: createCommandDispatch(() => editor),
    subscribe: (listener) => subscribe(editor, listener),
    subscribeCommit: (listener) => subscribeCommit(editor, listener),
    subscribeFence: (listener) => subscribeFence(editor, listener),
    update: <R = void>(
      fn: (
        transaction: EditorUpdateTransaction<V, any>,
        context: EditorUpdateContext<Editor<V, any>>
      ) => R,
      innerOptions?: InternalEditorUpdateOptions
    ) => updateEditor(runtimeBoundaryEditor(), fn, innerOptions),
  } satisfies InternalEditorTransactionRuntime<V>;

  const anchorApi = createEditorAnchorApi(() => editor);
  const readMain = <T>(fn: (state: EditorStateView<V, TPlugins>) => T): T =>
    withEditorRootChildren(editor, 'main', () => readEditor(editor, fn));
  const read = createEditorReadApi<V, TPlugins>(
    (fn) => {
      assertNoDocumentViewRead(editor);

      return readMain(fn);
    },
    {
      readNodeRevision: (id) => {
        assertNoDocumentViewRead(editor);

        return readEditorStored(editor, () =>
          readStoredElementRevision(editor, id, MAIN_ROOT_KEY)
        );
      },
      readRevision: () => {
        assertNoDocumentViewRead(editor);

        return readEditorStored(editor, () =>
          readStoredDocumentRevision(editor)
        );
      },
      // Schema queries read the shared model, not the document, so views reuse
      // them without the document-view guard.
      schemaRead: readMain,
      view: {
        isBlocksReadOnly: () => {
          assertNoDocumentViewRead(editor);

          return getEditorViewState(editor, 'readOnly');
        },
        isComposing: () => {
          assertNoDocumentViewRead(editor);

          return getEditorViewState(editor, 'composing');
        },
        isFocused: () => {
          assertNoDocumentViewRead(editor);

          return getEditorViewState(editor, 'focused');
        },
        isReadOnly: () => {
          assertNoDocumentViewRead(editor);

          return getEditorViewState(editor, 'readOnly');
        },
        isViewing: () => {
          assertNoDocumentViewRead(editor);

          return isModelEditorViewing(editor);
        },
        root: () => {
          assertNoDocumentViewRead(editor);

          return undefined;
        },
      },
    }
  );
  const key = ((target: Descendant | Location) => {
    assertNoDocumentViewRead(editor);

    return withEditorRootChildren(editor, MAIN_ROOT_KEY, () =>
      readEditor(editor, (state) => state.key(target as Location))
    );
  }) as EditorKeyApi;
  const can = createEditorCanApi<V, TPlugins>((fn) => runEditorCan(editor, fn));
  const update = createEditorUpdateApi<V, TPlugins>(
    (fn, policy, outcome) =>
      updateEditor(editor, fn, {
        author: policy.author,
        origin: policy.origin,
        outcome,
        tags: policy.tags,
      }),
    {
      caller: () => editor,
      hasTxGroup: (groupName) =>
        getPluginRegistry(editor).txGroups.has(groupName),
      repairValue: () =>
        updateEditor(
          editor,
          () => {
            repairEditorValue(editor);
          },
          {
            tags: ['history-skip'],
          }
        ),
    }
  );

  const baseEditor: Editor<V, TPlugins> = {
    api: Object.create(null) as Editor<V, TPlugins>['api'],
    anchor: anchorApi,
    can,
    id: resolved.id ?? createEditorId(),
    plugin: undefined as unknown as Editor<V, TPlugins>['plugin'],
    key,
    read,
    subscribeCommit: (listener) => subscribeCommit(editor, listener),
    update,
    install: (plugin, pluginOptions) => {
      const uninstall = extendEditor(editor, plugin, pluginOptions);
      const ownerStore = getOwnerStore(editor);
      const entry = plugin;

      ownerStore.branchPluginInputs ??= [];
      ownerStore.branchPluginInputs.push(entry);

      return (uninstallOptions) => {
        uninstall(uninstallOptions);
        const list = ownerStore.branchPluginInputs;

        if (list) {
          const idx = list.lastIndexOf(entry);

          if (idx !== -1) list.splice(idx, 1);
        }
      };
    },
    destroy: () => destroyEditor(editor),
  };

  if (targetEditor) {
    Object.assign(targetEditor, baseEditor);
    editor = targetEditor as Editor<V, TPlugins>;
  } else {
    editor = baseEditor;
  }
  attachCoreKernelSlots(editor as AnyEditor);
  if (resolved.lifecycleErrorSink !== undefined || !targetEditor) {
    setEditorLifecycleErrorSink(editor, resolved.lifecycleErrorSink);
  }

  const readRuntime = createEditorReadRuntime(editor);

  const runtime = {
    ...pluginRuntime,
    ...readRuntime,
    ...snapshotRuntime,
    ...transactionRuntime,
  } satisfies InternalEditorRuntime<V>;

  setEditorRuntime(editor, runtime, editor, 'main', {
    correctDocument: (correctOptions) =>
      correctDocument(runtimeBoundaryEditor(), correctOptions),
    createEditorViewRuntime: (sourceEditor, viewOptions, presentation) =>
      createEditorViewRuntime(sourceEditor, viewOptions, presentation),
    createSliceFitTransactionSpec: (slice, sliceOptions) =>
      createSliceFitTransactionSpec(editor, slice, sliceOptions),
    createTransactionSpec: (target, fn) => createTransactionSpec(target, fn),
    extendTransactionSpec: (target, base, fn) =>
      extendTransactionSpec(target, base, fn),
    getActiveEditorTransaction: (target) => getActiveEditorTransaction(target),
    getActiveUpdateView: (target) => getActiveUpdateView(target),
    getUpdateView: (target) => getUpdateView(target),
  });
  if (resolvedLifetime === 'dormant') markEditorDormant(editor);
  else if (resolvedLifetime === 'branch') markEditorBranch(editor);

  initializeBasePluginRegistry(editor, createDefaultBasePluginRegistry());
  Object.assign(editor, createEditorViewPluginApis(editor, editor));
  const initialEnvelope = isEnvelopeInput(resolved.initialValue)
    ? resolved.initialValue
    : undefined;
  const initialSelectionOverride =
    resolved.initialSelection !== undefined
      ? { selection: resolved.initialSelection }
      : undefined;
  const deferredEdgeSelection =
    !initialEnvelope &&
    (resolved.initialSelection === 'start' ||
      resolved.initialSelection === 'end')
      ? resolved.initialSelection
      : undefined;
  const initialState = initializePublicState(
    editor,
    trustedSharedSource || initialEnvelope || deferredEdgeSelection
      ? {
          initialSelection: undefined,
          initialValue:
            trustedSharedSource || initialEnvelope
              ? undefined
              : resolved.initialValue,
          maxLength: resolved.maxLength,
          readOnly: resolved.readOnly,
        }
      : resolved
  );

  // Snapshot raw JSON initialValue.meta before plugins hydrate codecs into
  // non-JSON live values such as Date, Map, Set, or typed arrays.
  if (!trustedSharedSource) {
    snapshotInitialDocumentState(editor);
  }

  armSchemaBootstrap(editor);

  if (
    resolved.unknownRecords !== undefined &&
    resolved.unknownRecords !== 'omit' &&
    resolved.unknownRecords !== 'reject'
  ) {
    throw new TypeError(
      `Unsupported unknownRecords "${String(resolved.unknownRecords)}".`
    );
  }

  if (resolved.plugins) {
    getOwnerStore(editor).branchPluginInputs = [
      resolved.plugins as PluginInput,
    ];
    publishInitialPlugins(
      editor as AnyEditor,
      resolved.plugins as PluginInput,
      initialState.explicit,
      {
        ...(trustedSharedSource
          ? {
              ...(resolved.initialSelection !== undefined
                ? { initialSelection: resolved.initialSelection }
                : {}),
              trustedSharedSource,
            }
          : {}),
        ...(!trustedSharedSource && initialEnvelope
          ? {
              allowEmptyDocument: true,
              initialValue: () => initialEnvelope,
              selectionOverride: initialSelectionOverride,
            }
          : {}),
        ...(!trustedSharedSource && deferredEdgeSelection
          ? { initialSelection: deferredEdgeSelection }
          : {}),
        ...(resolved.unknownRecords !== undefined
          ? { unknownRecords: resolved.unknownRecords }
          : {}),
      }
    );
  } else if (trustedSharedSource) {
    shareBranchDocumentStore(trustedSharedSource, editor);
    if (!getOwnerStore(editor).rootDirectory) {
      seedUniqueMaps(editor);
    }
    if (resolved.initialSelection !== undefined) {
      applyInitialSelection(editor, resolved.initialSelection);
      assertSelectionSupported(
        editor,
        getLiveSelection(editor),
        getEditorDocumentValue(editor),
        getCurrentSelectionRoot(editor)
      );
    }
    getEditorSchema(editor).adoptDocumentBaseline(
      getEditorDocumentValue(editor)
    );
  } else if (initialEnvelope) {
    initializeEditorSchemaSnapshot(
      editor,
      initialEnvelope,
      initialSelectionOverride,
      resolved.unknownRecords
    );
    const publishedDocument = getEditorDocumentValue(editor);

    assertSelectionSupported(
      editor,
      getLiveSelection(editor),
      publishedDocument,
      getCurrentSelectionRoot(editor)
    );
    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);

    editorSchema.assertDocument(
      publishedDocument,
      resolved.unknownRecords === 'reject'
        ? { unknownRecords: 'reject' }
        : undefined
    );
    seedUniqueMaps(editor);
  } else {
    loadOpenedRecords(editor, undefined, resolved.unknownRecords);
    const initialDocument = getEditorDocumentValue(editor);

    if (initialState.explicit && initialDocument.children.length === 0) {
      throw new Error(
        'initialValue is invalid! Expected at least one element.'
      );
    }
    assertSelectionSupported(
      editor,
      getLiveSelection(editor),
      initialDocument,
      getCurrentSelectionRoot(editor)
    );
    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);
    const compiled = getCompiledEditorSchema(editor);
    const omitChange = getLiveSelection(editor) === null;
    const repair = repairLoadedDocument(
      null,
      initialDocument,
      compiled,
      loadElementIds(compiled, initialDocument, null),
      omitChange ? { omitChange: true } : undefined
    );
    const canonicalChange = constructLoadedDocumentChange(
      editor,
      repair ? repair.value : initialDocument
    );

    const mappedSelection =
      repair && omitChange && canonicalChange.empty
        ? (() => {
            initializeEditorSchemaDocument(
              editor,
              repair.value as AdmittedDocument,
              compiled,
              true
            );

            return null;
          })()
        : adoptInitialDocumentChange(
            editor as AnyEditor,
            repair && omitChange
              ? (() => {
                  const fullRepair = repairLoadedDocument(
                    null,
                    initialDocument,
                    compiled,
                    loadElementIds(compiled, initialDocument, null)
                  );

                  return fullRepair
                    ? fullRepair.change.compose(
                        constructLoadedDocumentChange(editor, fullRepair.value)
                      )
                    : constructLoadedDocumentChange(editor, initialDocument);
                })()
              : repair
                ? repair.change.compose(canonicalChange)
                : canonicalChange,
            null
          );
    editorSchema.assertDocument(
      getEditorDocumentValue(editor),
      resolved.unknownRecords === 'reject'
        ? { unknownRecords: 'reject' }
        : undefined
    );
    seedUniqueMaps(editor);
    if (deferredEdgeSelection) {
      initializeEditorSchemaSelection(
        editor,
        resolveSnapshotSelection(editor, deferredEdgeSelection),
        MAIN_ROOT_KEY
      );
    } else if (mappedSelection) {
      initializeEditorSchemaSelection(
        editor,
        mappedSelection.selection,
        mappedSelection.root
      );
    }
  }

  return editor;
};

/**
 * Hydrate full core capabilities onto a bare kernel editor on demand.
 *
 * @internal
 */
export const ensureCoreEditorHydrated = <T>(editor: T): T => {
  registerCoreEditorFactory((options, dormant) =>
    createEditorImplementation(
      options as CreateEditorOptions<Value, readonly unknown[]>,
      dormant,
      true
    )
  );
  registerCoreHydrator(hydrateCoreCapabilitiesOntoEditor);
  registerKernelChangeBuilder((before, after) =>
    documentChangeBetween(before, after)
  );
  registerKernelChangeSerializer((before, after) =>
    documentChangeBetween(before, after).toJSON()
  );
  if (editor && typeof editor === 'object') {
    const owner = getEditorRuntimeOwner(editor as unknown as AnyEditor);
    const kernel = getEditorKernel(owner);

    if (kernel && !kernel.coreHydrated) {
      hydrateCoreCapabilitiesOntoEditor(owner, kernel);
    }
  }

  return editor;
};

registerCoreEditorFactory((options, dormant) =>
  createEditorImplementation(
    options as CreateEditorOptions<Value, readonly unknown[]>,
    dormant,
    true
  )
);
registerCoreHydrator(hydrateCoreCapabilitiesOntoEditor);
registerKernelChangeBuilder((before, after) =>
  documentChangeBetween(before, after)
);
registerKernelChangeSerializer((before, after) =>
  documentChangeBetween(before, after).toJSON()
);
