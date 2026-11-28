import { extendEditor, getFragment } from './core';
import { createEditorAnchorApi } from './core/anchor';
import { hasActiveAnchors } from './core/anchor-state';
import {
  authoredDocumentCapabilityPoint,
  type NativeAuthoredDocumentCapability,
} from './core/authored-document-capability';
import type { DocumentChange } from './core/change/document-change';
import { createCommandDispatch } from './core/command-registry';
import {
  admitDocument,
  admitEditorDocument,
  documentAdmissionPoint,
  onlyDocumentAdmission,
  repairLoadedDocument,
} from './core/document-admission';
import { isEnvelopeInput } from './core/document-shape';
import { assertNoDocumentViewRead } from './core/document-view-read';
import {
  createEditorReadApi,
  createEditorUpdateApi,
} from './core/editor-lifecycle-api';
import { createEditorReadRuntime } from './core/editor-read-runtime';
import {
  type InternalPluginPublicationEntry,
  type InternalPluginRuntime,
  type InternalEditorRuntime,
  type InternalEditorSnapshotRuntime,
  type InternalEditorTransactionRuntime,
  getEditorSchema,
  setEditorRuntime,
} from './core/editor-runtime';
import {
  createDetachedEditorSchema,
  createEditorSchema,
  type InternalEditorSchemaApi,
} from './core/editor-schema';
import { loadElementIds } from './core/element-id';
import {
  createEditorViewPluginApis,
  destroyEditor,
  markEditorDormant,
  type PreparedEditorSchemaCompilation,
  prepareInitialPluginPublication,
  prepareScopedPluginPublication,
  setEditorLifecycleErrorSink,
} from './core/plugin';
import {
  assertPluginPublicationInactive,
  createPluginRegistry,
  finalizePluginRegistry,
  getCompiledEditorSchema,
  getPluginContributions,
  getPluginRegistry,
  initializeBasePluginRegistry,
  registerEffectTypeInRegistry,
} from './core/plugin-registry';
import { MAIN_ROOT_KEY } from './core/public-root';
import {
  getChildList,
  getChildren,
  getCurrentSelectionRoot,
  getEditorDocumentValue,
  getLastCommit,
  getLiveSelection,
  getPathByNodeKey,
  getNodeKey,
  getSnapshot,
  createTransactionSpec,
  applyTransactionSpecToDocument,
  initializeEditorSchemaSelection,
  initializeEditorSchemaDocument,
  initializeEditorSchemaSnapshot,
  invalidateEditorTransactionSpecs,
  initializePublicState,
  loadOpenedRecords,
  readEditor,
  readEditorStored,
  readStoredDocumentRevision,
  readStoredElementRevision,
  repairEditorValue,
  resolveSnapshotSelection,
  saveEditorSchemaDocument,
  saveEditorSchemaSelection,
  seedUniqueMaps,
  snapshotInitialDocumentState,
  subscribe,
  subscribeCommit,
  subscribeFence,
  updateEditor,
  withEditorRootChildren,
  withEditorUpdateRootScope,
} from './core/public-state';
import { constructLoadedDocumentChange } from './core/representation';
import type {
  CompiledEditorSchema,
  EditorSchemaContract,
} from './core/schema-compiler';
import { screenReaderAnnouncementEffect } from './core/screen-reader-announcement';
import {
  assertSelectionSupported,
  mapDetachedSelectionThroughChange,
  mapSelectionThroughChange,
} from './core/selection-protocol';
import type { InternalEditorUpdateOptions } from './core/update-policy';
import type {
  AnyEditor,
  CreateEditorOptions,
  DescendantIn,
  Descendant,
  Editor,
  EditorKeyApi,
  EditorCommit,
  EditorSchemaIdentity,
  PluginInput,
  EditorSnapshot,
  EditorStateField,
  EditorStateView,
  EditorTransactionSpecBuilder,
  EditorUpdateContext,
  EditorUpdateTransaction,
  EditorValueFromPlugins,
  PersistedSelection,
  PluginsOf,
  SchemaPluginsOf,
  Location,
  SnapshotInput,
  ValueOf,
  Value,
} from './interfaces';
import { SelectionApi } from './interfaces/selection';
import {
  type CheckedEditorOptions,
  EDITOR_OPTION_KEYS,
  readEditorOptions,
  type UnknownEditorOptionTarget,
} from './internal/editor-options';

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

/** Plugin tuple inferred from a `createEditor` options object. */
export type PluginsFromOptions<TOptions> = TOptions extends {
  plugins: infer TPlugins extends readonly unknown[];
}
  ? TPlugins
  : readonly [];

type ReadonlyJson<T> = T extends (...args: any[]) => unknown
  ? T
  : T extends string
    ? string
    : T extends number
      ? number
      : T extends boolean
        ? boolean
        : T extends ReadonlyArray<infer TItem>
          ? ReadonlyArray<ReadonlyJson<TItem>>
          : T extends object
            ? { readonly [TKey in keyof T]: ReadonlyJson<T[TKey]> }
            : T;

type InitialValueFromOptions<TOptions> = TOptions extends {
  initialValue: infer TInitialValue;
}
  ? (
      TInitialValue extends { document: { children: infer TChildren } }
        ? TChildren
        : TInitialValue extends { children: infer TChildren }
          ? TChildren
          : TInitialValue
    ) extends infer TChildren
    ? TChildren extends unknown[]
      ? TChildren extends Value
        ? TChildren
        : Value
      : ReadonlyJson<TChildren> extends infer V extends Value
        ? V
        : Value
    : Value
  : Value;

/** Editor value inferred from installed schema or initial data. */
export type EditorValueFromOptions<TOptions> = [
  SchemaPluginsOf<PluginsFromOptions<TOptions>>,
] extends [never]
  ? InitialValueFromOptions<TOptions>
  : EditorValueFromPlugins<PluginsFromOptions<TOptions>>;

const createEditorId = () => `editor-${(nextEditorId += 1)}`;

const publishInitialPlugins = <TEditor extends AnyEditor>(
  editor: TEditor,
  input: PluginInput | readonly InternalPluginPublicationEntry[],
  explicitInitialDocument: boolean,
  options: Readonly<{
    allowEmptyDocument?: boolean;
    expectedSchema?: EditorSchemaIdentity;
    initialize?: (
      transaction: EditorTransactionSpecBuilder<
        ValueOf<TEditor>,
        PluginsOf<TEditor>
      >
    ) => void;
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput<ValueOf<TEditor>>;
    selectionOverride?: Readonly<{ selection: PersistedSelection }>;
  }> = {},
  compiledEntries = false
) => {
  if (hasActiveAnchors(editor)) {
    throw new Error(
      'Editor schema initialization requires an editor without active anchors.'
    );
  }
  const publication = compiledEntries
    ? prepareScopedPluginPublication(
        editor,
        input as readonly InternalPluginPublicationEntry[],
        {
          initialPublication: true,
          initializeDocument: !explicitInitialDocument,
        }
      )
    : prepareInitialPluginPublication(
        editor,
        input as PluginInput,
        !explicitInitialDocument,
        options.expectedSchema
      );
  const restoreDocument = saveEditorSchemaDocument(editor);
  const restoreSelection = saveEditorSchemaSelection(editor);
  const preparedDocumentValidated =
    publication.configurationChanged &&
    explicitInitialDocument &&
    publication.documentChange.empty;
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

      schema.assertDocument(publishedDocument);
    }
  };

  try {
    publication.stage(() => {
      // Load and validate the initial document and selection under the
      // candidate schema before any plugin activates.
      if (options.initialValue) {
        initializeEditorSchemaSnapshot(
          editor,
          options.initialValue(),
          options.selectionOverride
        );
        validatePublishedDocument(true, true);
      } else {
        const mappedSelection = adoptInitialDocumentChange(
          editor,
          publication.documentChange,
          publication.schemaCompilation()
        );
        if (options.initialSelection !== undefined) {
          const selection = options.initialSelection;
          const selectedRoot =
            typeof selection === 'object' && selection !== null
              ? (SelectionApi.root(selection) ?? MAIN_ROOT_KEY)
              : MAIN_ROOT_KEY;

          initializeEditorSchemaSelection(
            editor,
            withEditorUpdateRootScope(editor, selectedRoot, () =>
              resolveSnapshotSelection(editor, selection)
            ),
            selectedRoot
          );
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
  seedUniqueMaps(editor);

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

/**
 * Compile plugins against one unchanged raw editor without publishing them.
 * API factories and schema validators run; document defaults and activation do not.
 */
export const compileEditorSchemaContract = (
  editor: AnyEditor,
  input: PluginInput
) => {
  assertPluginPublicationInactive(editor);
  const hasDocument = assertEditorSchemaBootstrap(editor);

  if (hasDocument || hasActiveAnchors(editor)) {
    throw new Error(
      'Editor schema compilation requires an empty editor without active anchors.'
    );
  }
  const publication = prepareInitialPluginPublication(
    editor,
    input,
    'schema-contract'
  );

  try {
    return publication.schemaContract();
  } finally {
    publication.rollback();
  }
};

/** Compile owner-provided plugin entries without publishing them. @internal */
export const compileEditorSchemaContractEntries = (
  editor: AnyEditor,
  entries: readonly InternalPluginPublicationEntry[]
) => {
  assertPluginPublicationInactive(editor);
  const hasDocument = assertEditorSchemaBootstrap(editor);

  if (hasDocument || hasActiveAnchors(editor)) {
    throw new Error(
      'Editor schema compilation requires an empty editor without active anchors.'
    );
  }
  const publication = prepareScopedPluginPublication(editor, entries, {
    initialPublication: true,
    validateDocument: false,
  });

  try {
    return publication.schemaContract();
  } finally {
    publication.rollback();
  }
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

  if (hasDocument || hasActiveAnchors(editor)) {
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

export const compileEditorSchemaCapabilityEntries = (
  editor: AnyEditor,
  entries: readonly InternalPluginPublicationEntry[]
): Readonly<{
  authored?: NativeAuthoredDocumentCapability;
  contract: EditorSchemaContract;
  fields: ReadonlyArray<EditorStateField<any>>;
  schema: CompiledEditorSchema;
}> =>
  withCompiledEditorSchemaCapabilityEntries(
    editor,
    entries,
    (result) => result
  );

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
    initialize?: (
      transaction: EditorTransactionSpecBuilder<
        ValueOf<TEditor>,
        PluginsOf<TEditor>
      >
    ) => void;
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput<ValueOf<TEditor>>;
  }> = {}
) => {
  publishInitialPlugins(
    editor,
    entries,
    assertEditorSchemaBootstrap(editor),
    options,
    true
  );
};

type NoPluginsEditorOptions<V extends Value = Value> = Omit<
  CreateEditorOptions<V>,
  'plugins'
> & {
  plugins?: never;
};

/**
 * Create a mutable Plite editor with schema, command, query, state, and
 * plugin runtime APIs installed.
 */
export function createEditor<
  const TOptions extends CreateEditorOptions<any, readonly unknown[]> & {
    plugins: readonly unknown[];
  },
>(
  options: CheckedEditorOptions<TOptions, CreateEditorOptions>
): Editor<EditorValueFromOptions<TOptions>, PluginsFromOptions<TOptions>>;

export function createEditor<
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins> & {
    plugins: TPlugins;
  }
): Editor<V, TPlugins>;

export function createEditor<
  const TOptions extends NoPluginsEditorOptions<any>,
>(
  options: CheckedEditorOptions<TOptions, CreateEditorOptions>
): Editor<EditorValueFromOptions<TOptions>>;

export function createEditor<V extends Value = Value>(
  options?: NoPluginsEditorOptions<V>
): Editor<V>;

export function createEditor<
  const TOptions extends Partial<Record<keyof CreateEditorOptions, unknown>>,
>(
  options?: UnknownEditorOptionTarget<TOptions, NoPluginsEditorOptions>
): Editor;

export function createEditor<
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(options: CreateEditorOptions<V, TPlugins> = {}): Editor<V, TPlugins> {
  return createEditorImplementation(options, false);
}

/** @internal */
export const createDormantEditor = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins> = {}
): Editor<V, TPlugins> => createEditorImplementation(options, true);

/** @internal */
export const createEditorFromResolved = <
  V extends Value = Value,
  const TPlugins extends readonly unknown[] = readonly [],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean
): Editor<V, TPlugins> => createEditorImplementation(options, dormant, true);

const createEditorImplementation = <
  V extends Value,
  const TPlugins extends readonly unknown[],
>(
  options: CreateEditorOptions<V, TPlugins>,
  dormant: boolean,
  validated = false
): Editor<V, TPlugins> => {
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
    }
  );

  // Schema queries read the shared model, not the document, so views reuse
  // them without the document-view guard.
  read.schema = createEditorReadApi<V, TPlugins>(readMain).schema;
  const key = ((target: Descendant | Location) => {
    assertNoDocumentViewRead(editor);

    return withEditorRootChildren(editor, MAIN_ROOT_KEY, () =>
      readEditor(editor, (state) => state.key(target as never))
    );
  }) as EditorKeyApi;
  const update = createEditorUpdateApi<V, TPlugins>(
    (fn, policy, outcome) =>
      updateEditor(editor, fn, { outcome, tags: policy.tags }),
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
    id: resolved.id ?? createEditorId(),
    plugin: undefined as unknown as Editor<V, TPlugins>['plugin'],
    key,
    read,
    subscribeCommit: (listener) => subscribeCommit(editor, listener),
    update,
    install: (plugin, pluginOptions) =>
      extendEditor(editor, plugin, pluginOptions),
    destroy: () => destroyEditor(editor),
  };

  editor = baseEditor;
  setEditorLifecycleErrorSink(editor, resolved.lifecycleErrorSink);

  const readRuntime = createEditorReadRuntime(editor);

  const runtime = {
    ...pluginRuntime,
    ...readRuntime,
    ...snapshotRuntime,
    ...transactionRuntime,
  } satisfies InternalEditorRuntime<V>;

  setEditorRuntime(editor, runtime);
  if (dormant) markEditorDormant(editor);

  const baseRegistry = createPluginRegistry();

  registerEffectTypeInRegistry(
    baseRegistry,
    'core:screen-reader-announcement',
    screenReaderAnnouncementEffect
  );
  initializeBasePluginRegistry(editor, finalizePluginRegistry(baseRegistry));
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
    initialEnvelope || deferredEdgeSelection
      ? {
          initialSelection: undefined,
          initialValue: initialEnvelope ? undefined : resolved.initialValue,
          maxLength: resolved.maxLength,
          readOnly: resolved.readOnly,
        }
      : resolved
  );

  armSchemaBootstrap(editor);

  if (resolved.plugins) {
    publishInitialPlugins(
      editor as AnyEditor,
      resolved.plugins as PluginInput,
      initialState.explicit,
      {
        ...(initialEnvelope
          ? {
              allowEmptyDocument: true,
              initialValue: () => initialEnvelope,
              selectionOverride: initialSelectionOverride,
            }
          : {}),
        ...(deferredEdgeSelection
          ? { initialSelection: deferredEdgeSelection }
          : {}),
      }
    );
  } else if (initialEnvelope) {
    snapshotInitialDocumentState(editor);
    initializeEditorSchemaSnapshot(
      editor,
      initialEnvelope,
      initialSelectionOverride
    );
    const publishedDocument = getEditorDocumentValue(editor);

    assertSelectionSupported(
      editor,
      getLiveSelection(editor),
      publishedDocument,
      getCurrentSelectionRoot(editor)
    );
    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);

    editorSchema.assertDocument(publishedDocument);
    seedUniqueMaps(editor);
  } else {
    snapshotInitialDocumentState(editor);
    loadOpenedRecords(editor, undefined);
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

    editorSchema.assertDocument(initialDocument);
    const compiled = getCompiledEditorSchema(editor);
    const repair = repairLoadedDocument(
      null,
      initialDocument,
      compiled,
      loadElementIds(compiled, initialDocument, null)
    );

    const mappedSelection = adoptInitialDocumentChange(
      editor as AnyEditor,
      repair
        ? repair.change.compose(
            constructLoadedDocumentChange(editor, repair.value)
          )
        : constructLoadedDocumentChange(editor, initialDocument),
      null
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

  snapshotInitialDocumentState(editor);

  return editor;
};
