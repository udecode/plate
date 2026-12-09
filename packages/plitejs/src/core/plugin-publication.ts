import type {
  AnyEditor as Editor,
  PluginReference,
  PluginApiMap,
  PluginCandidateContext,
  PluginCommandContext,
  PluginDefinitionInput,
  PluginPoint,
  PluginReadContext,
  EditorDocumentValue,
  EditorSchemaDocumentValue,
  EditorTransactionChangeHandler,
  PluginInput,
  PluginReconfigureOptions,
  EditorStateField,
  ValueOf,
} from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import {
  getAuthoredUpdateView,
  readAuthoredView,
  readEditorSyncPolicy,
  withAuthoredUpdateView,
} from './authored-runtime';
import { ChangeDraft } from './change/builder';
import { DocumentChange } from './change/document-change';
import { createCommandRegistration } from './command-definition';
import { registerCommandInRegistry } from './command-registry';
import { getEditorCommitSnapshot } from './commit';
import {
  documentAdmissionPoint,
  onlyDocumentAdmission,
  repairLoadedDocument,
} from './document-admission';
import {
  EDITOR_STRUCTURE_FIELDS,
  type EditorRecordIssue,
  readDocumentRecord,
  rejectEditorRecord,
} from './document-shape';
import { getEditorLifetime } from './editor-lifetime';
import {
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
  type InternalCompiledPluginPublicationEntry,
  type InternalPluginPublicationEntry,
  type StagedPluginInstall,
} from './editor-runtime';
import {
  createEditorSchema,
  type InternalEditorSchemaApi,
} from './editor-schema';
import { loadElementIds } from './element-id';
import { freezeOwnMap as freezeOwnImmutableMap } from './freeze-collections';
import { runEditorObserver } from './lifecycle-error';
import {
  getPluginCompartmentInput,
  getPluginCompartmentOwner,
} from './plugin-compartment';
import {
  allocatePluginRecordStamp,
  assertNoUnsupportedSlots,
  assertSynchronousLifecycleResult,
  canonicalizePlugin,
  createAuthoredPluginInput,
  getInstalledPluginRecords,
  getPluginLookupReferences,
  getPluginState,
  isPlugin,
  normalizePluginInput,
  PluginPublicationError,
  type PluginRecord,
  type PluginRuntimeDefinition,
  type PluginState,
  reportPluginLifecycleError,
} from './plugin-definition';
import {
  areEqualPluginOwnerSets,
  claimInstallRoots,
  collectOwnedPluginNames,
  createPluginRecord,
  expandPluginInput,
  getRegisteredPlugin,
  getValidationStateWithoutReplacements,
  isSameInstalledPlugin,
  resolveAliasedPluginLookup,
  resolveAndValidatePluginGraph,
  resolveLatestPluginEntries,
  resolvePluginOrder,
  samePluginRecords,
} from './plugin-graph';
import {
  acquirePluginRecords,
  activatePluginRecord,
  deactivatePluginRecord,
  isEditorClosingOrDestroyed,
  runPluginAfterPublish,
} from './plugin-lifecycle';
import { getPluginContributionValue } from './plugin-point';
import {
  CANDIDATE_PLUGIN_APIS,
  CANDIDATE_PLUGIN_API_VALUES,
  createPluginApiFactoryContext,
  resolvePluginApi,
} from './plugin-portals';
import {
  assertCanMutatePlugins,
  createPluginRegistry,
  finalizePluginRegistry,
  getBasePluginRegistryShapeKey,
  getConfiguredPluginRegistry,
  getPluginContributions,
  getPluginDescriptorAliases,
  getPluginRegistry,
  getRegistryContributions,
  isPluginPublicationActive,
  type EditorStateGroupFactory,
  type EditorTxGroupFactory,
  type PluginCommitListener,
  type PluginNodeChangeListener,
  type PluginRegistry,
  type PluginTextChangeListener,
  type PublishedConfiguredPluginRegistry,
  publishConfiguredPluginRegistry,
  runWithCandidatePluginRegistry,
  runWithPluginPublicationGuard,
  registerCommitListenerInRegistry,
  registerEffectTypeInRegistry,
  registerPluginContributionInRegistry,
  registerNodeChangeListenerInRegistry,
  registerCorrectionInRegistry,
  registerStateFieldDescriptorInRegistry,
  registerStateGroupInRegistry,
  registerTextChangeListenerInRegistry,
  registerTransactionChangeListenerInRegistry,
  registerTxGroupInRegistry,
  validateConfiguredPluginRegistry,
} from './plugin-registry';
import {
  activateStateField,
  getEditorDocumentValue,
  getLiveSelection,
  hasOpenDraft,
  loadOpenedRecords,
  runTrustedUpdate,
  stagePluginCandidate,
  withTransactionSpecDraftRead,
} from './public-state';
import { createReadRegistration } from './read-definition';
import { registerReadInRegistry } from './read-registry';
import {
  constructCanonicalDocumentChange,
  constructLoadedDocumentChange,
} from './representation';
import {
  createElementIdMint,
  createReservedElementIdProperty,
} from './reserved-element-id';
import {
  areEditorSchemaIdentitiesEqual,
  createEditorSchemaContract,
  type CompiledEditorSchema,
  type EditorSchemaContract,
  type SchemaSides,
} from './schema-compiler';
import { registerSchemaContribution } from './schema-contribution-registry';
import { EditorSchemaValidationError } from './schema-validation';

let nextDynamicPluginPublication = 0;

const getPluginSlotId = (pluginName: string, slot: string) =>
  `${pluginName}:${slot}`;

const rejectMigratedDocument = (issue: EditorRecordIssue): never => {
  if (issue.kind === 'field' && issue.field === 'meta') {
    throw new Error(
      'Schema migrations cannot replace editor state-field metadata.'
    );
  }
  return rejectEditorRecord('Schema migration result')(issue);
};

const createStatelessCommitListener =
  <TEditor extends Editor>(
    onCommit: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['commit']
    >,
    pluginName: string
  ): PluginCommitListener<TEditor> =>
  (commit, activeEditor) => {
    if (!activeEditor) return;
    runEditorObserver(
      activeEditor,
      'commit-listener',
      () =>
        onCommit({
          commit,
          editor: activeEditor,
          snapshot: getEditorCommitSnapshot(
            commit,
            getEditorRuntimeRoot(activeEditor)
          ),
        }),
      pluginName
    );
  };

const createBoundCommitListener =
  <TEditor extends Editor>(
    editor: TEditor,
    onCommit: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['commit']
    >,
    pluginName: string
  ): PluginCommitListener<TEditor> =>
  (commit) =>
    runEditorObserver(
      editor,
      'commit-listener',
      () =>
        onCommit({
          commit,
          editor,
          snapshot: getEditorCommitSnapshot(
            commit,
            getEditorRuntimeRoot(editor)
          ),
        }),
      pluginName
    );

const createStatelessNodeChangeListener =
  <TEditor extends Editor>(
    onNodeChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['nodeChange']
    >,
    pluginName: string
  ): PluginNodeChangeListener<TEditor> =>
  (context, activeEditor) => {
    if (!activeEditor) return;
    runEditorObserver(
      activeEditor,
      'node-change-listener',
      () => onNodeChange({ ...context, editor: activeEditor }),
      pluginName
    );
  };

const createBoundNodeChangeListener =
  <TEditor extends Editor>(
    editor: TEditor,
    onNodeChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['nodeChange']
    >,
    pluginName: string
  ): PluginNodeChangeListener<TEditor> =>
  (context) =>
    runEditorObserver(
      editor,
      'node-change-listener',
      () => onNodeChange({ ...context, editor }),
      pluginName
    );

const createStatelessTextChangeListener =
  <TEditor extends Editor>(
    onTextChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['textChange']
    >,
    pluginName: string
  ): PluginTextChangeListener<TEditor> =>
  (context, activeEditor) => {
    if (!activeEditor) return;
    runEditorObserver(
      activeEditor,
      'text-change-listener',
      () => onTextChange({ ...context, editor: activeEditor }),
      pluginName
    );
  };

const createBoundTextChangeListener =
  <TEditor extends Editor>(
    editor: TEditor,
    onTextChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['textChange']
    >,
    pluginName: string
  ): PluginTextChangeListener<TEditor> =>
  (context) =>
    runEditorObserver(
      editor,
      'text-change-listener',
      () => onTextChange({ ...context, editor }),
      pluginName
    );

const createStatelessTransactionChangeListener =
  <TEditor extends Editor>(
    onTransactionChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['transactionChange']
    >
  ): EditorTransactionChangeHandler<TEditor> =>
  (context) =>
    onTransactionChange(context);

const createBoundTransactionChangeListener =
  <TEditor extends Editor>(
    editor: TEditor,
    onTransactionChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['transactionChange']
    >
  ): EditorTransactionChangeHandler<TEditor> =>
  (context) =>
    onTransactionChange({
      ...context,
      editor,
    });

const createReadGroupFactory = <TEditor extends Editor>(
  readSlot: NonNullable<PluginDefinitionInput<TEditor>['read']>
): EditorStateGroupFactory<TEditor> => {
  const isLazyRead =
    Reflect.get(readSlot, Symbol.for('editor.plugin.lazyRead')) === true;
  const factory: EditorStateGroupFactory<TEditor> = (state, readEditor) =>
    readSlot({ editor: readEditor, state });

  return isLazyRead
    ? Object.defineProperty(factory, Symbol.for('editor.plugin.lazyRead'), {
        value: true,
      })
    : factory;
};

const createTxGroupFactory =
  <TEditor extends Editor>(
    updateSlot: NonNullable<PluginDefinitionInput<TEditor>['update']>
  ): EditorTxGroupFactory<TEditor> =>
  (tx, updateEditor, context) =>
    updateSlot({
      context: Object.freeze({
        afterCommit(handler) {
          context.afterCommit(({ commit, snapshot }) => {
            handler({
              commit,
              editor: updateEditor,
              snapshot,
            });
          });
        },
      }),
      editor: updateEditor,
      tx,
    });

const registerPluginSlots = <TEditor extends Editor>(
  boundEditor: TEditor | null,
  plugin: PluginRuntimeDefinition,
  registry: PluginRegistry<TEditor>
) => {
  const cleanups: Array<() => void> = [];
  const registerSlots = (slots: PluginDefinitionInput<TEditor>) => {
    assertNoUnsupportedSlots(plugin);
    const commandContext: PluginCommandContext<TEditor> = Object.freeze({
      around: (command, handler) =>
        createCommandRegistration(command, 'around', handler),
      handle: (command, handler) =>
        createCommandRegistration(command, 'handle', handler),
    });

    for (const registration of slots.commands?.(commandContext) ?? []) {
      cleanups.push(
        registerCommandInRegistry(registry.commands, registration, plugin.name)
      );
    }
    const readContext: PluginReadContext<TEditor> = Object.freeze({
      around: (read, handler) => createReadRegistration(read, handler),
    });

    for (const registration of slots.readMiddleware?.(readContext) ?? []) {
      cleanups.push(registerReadInRegistry(registry.reads, registration));
    }

    for (const [sourceIndex, contribution] of (
      slots.contributions ?? []
    ).entries()) {
      cleanups.push(
        registerPluginContributionInRegistry(
          registry,
          contribution.point,
          Object.freeze({
            owner: plugin,
            sourceIndex,
            value: getPluginContributionValue(contribution),
          })
        )
      );
    }

    for (const field of slots.stateFields ?? []) {
      cleanups.push(
        registerStateFieldDescriptorInRegistry(registry, plugin.name, field)
      );
    }

    for (const type of slots.effectTypes ?? []) {
      cleanups.push(registerEffectTypeInRegistry(registry, plugin.name, type));
    }

    if (slots.schema) {
      if (typeof slots.schema === 'function') {
        throw new Error(
          `Editor plugin "${plugin.name}" schema factory was not normalized.`
        );
      }
      cleanups.push(
        registerSchemaContribution(
          registry.schemaContributions,
          plugin.name,
          slots.schema
        )
      );
    }

    for (const [index, correction] of (slots.corrections ?? []).entries()) {
      cleanups.push(
        registerCorrectionInRegistry(
          registry,
          getPluginSlotId(plugin.name, `corrections.${index}`),
          correction
        )
      );
    }

    if (slots.on?.commit) {
      cleanups.push(
        registerCommitListenerInRegistry(
          registry,
          boundEditor === null
            ? createStatelessCommitListener(slots.on.commit, plugin.name)
            : createBoundCommitListener(
                boundEditor,
                slots.on.commit,
                plugin.name
              )
        )
      );
    }

    if (slots.on?.nodeChange) {
      cleanups.push(
        registerNodeChangeListenerInRegistry(
          registry,
          boundEditor === null
            ? createStatelessNodeChangeListener(
                slots.on.nodeChange,
                plugin.name
              )
            : createBoundNodeChangeListener(
                boundEditor,
                slots.on.nodeChange,
                plugin.name
              )
        )
      );
    }

    if (slots.on?.textChange) {
      cleanups.push(
        registerTextChangeListenerInRegistry(
          registry,
          boundEditor === null
            ? createStatelessTextChangeListener(
                slots.on.textChange,
                plugin.name
              )
            : createBoundTextChangeListener(
                boundEditor,
                slots.on.textChange,
                plugin.name
              )
        )
      );
    }

    if (slots.on?.transactionChange) {
      cleanups.push(
        registerTransactionChangeListenerInRegistry(
          registry,
          boundEditor === null
            ? createStatelessTransactionChangeListener(
                slots.on.transactionChange
              )
            : createBoundTransactionChangeListener(
                boundEditor,
                slots.on.transactionChange
              )
        )
      );
    }

    if (slots.read) {
      cleanups.push(
        registerStateGroupInRegistry(
          registry,
          plugin.name,
          plugin.name,
          createReadGroupFactory(slots.read)
        )
      );
    }

    if (slots.update) {
      cleanups.push(
        registerTxGroupInRegistry(
          registry,
          plugin.name,
          plugin.name,
          createTxGroupFactory(slots.update)
        )
      );
    }
  };

  try {
    registerSlots(plugin as unknown as PluginDefinitionInput<TEditor>);
  } catch (error) {
    for (const cleanup of cleanups.slice().reverse()) {
      cleanup();
    }

    throw error;
  }

  return cleanups;
};

type PluginPublicationOptions = PluginReconfigureOptions &
  Readonly<{
    /** Initial construction publishes the fitted candidate document. */
    initializeDocument?: boolean;
    initialPublication?: boolean;
    validateDocument?: boolean;
  }>;

const loadsInitialValue = (options: PluginPublicationOptions) =>
  options.initialPublication === true && !options.initializeDocument;

const classifyCandidatePublicationDocument = (
  editor: Editor,
  schema: ReturnType<typeof createEditorSchema>,
  current: EditorDocumentValue,
  document: EditorDocumentValue
) => {
  const change = DocumentChange.between(current, document);
  const builder = new ChangeDraft(current, {
    assertCanonical: (candidate, accumulated) => {
      if (
        !constructCanonicalDocumentChange(editor, candidate, accumulated, {
          before: current,
          displacement: 'none',
          schema,
        }).empty
      ) {
        throw new EditorSchemaValidationError(
          'Editor schema migration must return a canonical document. Use next.fitDocument(document) to fit external content.'
        );
      }
    },
    indexConstructedRoot: schema.indexConstructedRoot,
    isSetValued: (node, key, context) =>
      schema.isSetValuedProperty(node, key, context),
    validate: (candidate) => {
      schema.assertDocument(candidate);
    },
  });

  builder.applyCanonical(change);

  return Object.freeze({
    change: builder.classify(),
    document,
  });
};

const fitCandidatePublicationDocument = (
  editor: Editor,
  schema: ReturnType<typeof createEditorSchema>,
  current: EditorDocumentValue,
  input: EditorDocumentValue
) =>
  classifyCandidatePublicationDocument(
    editor,
    schema,
    current,
    schema.fitDocumentRaw(input)
  );

const EMPTY_SLOT_BLUEPRINT_KEY = Object.freeze({});
const IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE =
  'Published editor plugin registries are immutable.';
const EMPTY_BLUEPRINT_ARRAY: readonly PluginReference[] = Object.freeze([]);
const EMPTY_BLUEPRINT_PLUGINS = freezeOwnImmutableMap(
  new Map<never, never>(),
  IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
) as unknown as PluginRegistry<any>['plugins'];
const EMPTY_BLUEPRINT_PLUGINS_BY_DESCRIPTOR = freezeOwnImmutableMap(
  new Map<never, never>(),
  IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
) as unknown as PluginRegistry<any>['pluginsByDescriptor'];

const hasAnyNonSchemaRegistrySlots = (
  definition: PluginDefinitionInput<any>
): boolean =>
  Boolean(
    definition.commands ||
    definition.readMiddleware ||
    definition.contributions?.length ||
    definition.stateFields?.length ||
    definition.effectTypes?.length ||
    definition.corrections?.length ||
    definition.on?.commit ||
    definition.on?.nodeChange ||
    definition.on?.textChange ||
    definition.on?.transactionChange ||
    definition.read ||
    definition.update
  );

const getPluginSlotBlueprintKey = (record: PluginRecord): object => {
  const slots = record.definition as unknown as PluginDefinitionInput<any>;

  if (hasAnyNonSchemaRegistrySlots(slots)) return record.definition;
  assertNoUnsupportedSlots(record.definition);
  if (slots.schema && typeof slots.schema === 'object') return slots.schema;

  return EMPTY_SLOT_BLUEPRINT_KEY;
};

type InitialRegistryBlueprint = Readonly<{
  configured: PluginRegistry<any>;
  declarativeSchemaChanged: boolean;
  hasExactDescriptorSnapshot: boolean;
  merged: PluginRegistry<any>;
  recordChecks: ReadonlyArray<
    Readonly<{
      descriptor: PluginReference | null;
      name: string;
      order: number;
      requiredBySize: number;
      sourcesLength: number;
    }>
  >;
}>;

type InitialRegistryBlueprintTrieNode = {
  children?: WeakMap<object, InitialRegistryBlueprintTrieNode>;
  value?: InitialRegistryBlueprint;
};

const INITIAL_REGISTRY_BLUEPRINT_TRIE_ROOT: InitialRegistryBlueprintTrieNode =
  {};

const matchesInitialRegistryBlueprint = (
  blueprint: InitialRegistryBlueprint,
  orderedRecords: readonly PluginRecord[]
): boolean => {
  if (
    !blueprint.hasExactDescriptorSnapshot ||
    blueprint.recordChecks.length !== orderedRecords.length
  ) {
    return false;
  }

  for (let i = 0; i < orderedRecords.length; i += 1) {
    const check = blueprint.recordChecks[i];
    const record = orderedRecords[i];

    if (
      check.descriptor === null ||
      check.descriptor !== record.descriptor ||
      check.order !== record.order ||
      check.requiredBySize !== record.requiredBy.size ||
      check.sourcesLength !== record.sources.length
    ) {
      return false;
    }
  }

  return true;
};

const buildConfiguredRegistry = <TEditor extends Editor>(
  editor: TEditor,
  previousRegistry: PluginRegistry<TEditor>,
  previousCurrentRegistry: PluginRegistry<TEditor>,
  previousRecords: ReadonlyMap<string, PluginRecord>,
  nextRecords: ReadonlyMap<string, PluginRecord>,
  orderedRecords: readonly PluginRecord[],
  resolvedApis: Map<string, PluginApiMap>,
  options: PluginPublicationOptions = {},
  preMatchedBlueprint?: InitialRegistryBlueprint,
  onNewBlueprint?: (blueprint: InitialRegistryBlueprint) => void
) => {
  const canUseInitialBlueprint =
    previousRecords.size === 0 &&
    previousRegistry.configurationRevision === 0 &&
    previousCurrentRegistry.schemaContributions.records.size === 0 &&
    orderedRecords.length > 0 &&
    orderedRecords.every((record) => record.editor === editor);

  let blueprintTrieNode: InitialRegistryBlueprintTrieNode | undefined;
  let hasSharedSlotBlueprintKey = false;
  let matchedBlueprint: InitialRegistryBlueprint | undefined =
    canUseInitialBlueprint ? preMatchedBlueprint : undefined;

  if (canUseInitialBlueprint && !matchedBlueprint) {
    let node = INITIAL_REGISTRY_BLUEPRINT_TRIE_ROOT;
    const step = (key: object) => {
      let { children } = node;

      if (!children) {
        children = new WeakMap();
        node.children = children;
      }
      let next = children.get(key);

      if (!next) {
        next = {};
        children.set(key, next);
      }
      node = next;
    };

    step(getBasePluginRegistryShapeKey(editor));
    for (const record of orderedRecords) {
      const slotKey = getPluginSlotBlueprintKey(record);

      if (slotKey !== record.definition) {
        hasSharedSlotBlueprintKey = true;
      }
      step(slotKey);
    }
    blueprintTrieNode = node;
    if (
      node.value &&
      node.value.recordChecks.length === orderedRecords.length &&
      node.value.recordChecks.every(
        (check, index) => check.name === orderedRecords[index].descriptor.name
      )
    ) {
      matchedBlueprint = node.value;
    }
  }

  let candidate: PluginRegistry<TEditor>;
  let mergedCandidate: PluginRegistry<TEditor>;
  let declarativeSchemaChanged: boolean;

  if (matchedBlueprint) {
    const exactMatch = matchesInitialRegistryBlueprint(
      matchedBlueprint,
      orderedRecords
    );
    const mint =
      previousCurrentRegistry.schemaContributions.compiled?.elementIdMint ??
      createElementIdMint();
    const compiled = Object.freeze({
      ...matchedBlueprint.merged.schemaContributions.compiled,
      elementIdMint: mint,
      reservedElementId: createReservedElementIdProperty(mint),
    });
    const schemaContributions = Object.freeze({
      ...matchedBlueprint.merged.schemaContributions,
      compiled,
    });

    if (exactMatch) {
      candidate = matchedBlueprint.configured as PluginRegistry<TEditor>;
      mergedCandidate = Object.freeze({
        ...matchedBlueprint.merged,
        schemaContributions,
      });
    } else {
      const plugins = new Map<string, ReturnType<typeof getRegisteredPlugin>>();
      const pluginsByDescriptor = new Map<
        PluginReference,
        ReturnType<typeof getRegisteredPlugin>
      >();
      const dependencyOrder: PluginReference[] = [];

      for (const record of orderedRecords) {
        const registered = getRegisteredPlugin(record, nextRecords);

        plugins.set(record.descriptor.name, registered);
        for (const reference of getPluginLookupReferences(record)) {
          const known = pluginsByDescriptor.get(reference);

          if (known && known.descriptor !== registered.descriptor) {
            throw new Error(
              `Editor plugin source reference "${reference.name}" resolves to multiple installed descriptors.`
            );
          }
          pluginsByDescriptor.set(reference, registered);
        }
        dependencyOrder.push(record.descriptor);
      }

      const frozenPlugins = freezeOwnImmutableMap(
        plugins,
        IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
      ) as PluginRegistry<TEditor>['plugins'];
      const frozenPluginsByDescriptor = freezeOwnImmutableMap(
        pluginsByDescriptor,
        IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
      ) as PluginRegistry<TEditor>['pluginsByDescriptor'];
      const frozenDependencyOrder = Object.freeze(dependencyOrder);

      candidate = Object.freeze({
        ...matchedBlueprint.configured,
        dependencyOrder: frozenDependencyOrder,
        plugins: frozenPlugins,
        pluginsByDescriptor: frozenPluginsByDescriptor,
      });
      mergedCandidate = Object.freeze({
        ...matchedBlueprint.merged,
        dependencyOrder: frozenDependencyOrder,
        plugins: frozenPlugins,
        pluginsByDescriptor: frozenPluginsByDescriptor,
        schemaContributions,
      });
    }
    ({ declarativeSchemaChanged } = matchedBlueprint);
  } else {
    const registry = createPluginRegistry<TEditor>({
      configurationRevision: previousRegistry.configurationRevision + 1,
      schemaRevision: previousCurrentRegistry.schemaRevision,
      stateFieldIdentities: previousRegistry.stateFieldIdentities,
    });
    const cleanups: Array<() => void> = [];
    const dependencyOrder: PluginReference[] = [];

    try {
      for (const record of orderedRecords) {
        const registered = getRegisteredPlugin(record, nextRecords);

        registry.plugins.set(record.descriptor.name, registered);
        for (const reference of getPluginLookupReferences(record)) {
          const known = registry.pluginsByDescriptor.get(reference);

          if (known && known.descriptor !== registered.descriptor) {
            throw new Error(
              `Editor plugin source reference "${reference.name}" resolves to multiple installed descriptors.`
            );
          }
          registry.pluginsByDescriptor.set(reference, registered);
        }
        dependencyOrder.push(record.descriptor);
        cleanups.push(
          ...registerPluginSlots(
            canUseInitialBlueprint ? null : (record.editor as TEditor),
            record.definition,
            registry
          )
        );
      }
      registry.dependencyOrder = dependencyOrder;
    } catch (error) {
      for (const cleanup of cleanups.toReversed()) cleanup();
      throw error;
    }

    mergedCandidate = validateConfiguredPluginRegistry(
      editor,
      registry,
      previousCurrentRegistry.schemaContributions,
      { incrementRevisionOnSchemaChange: true }
    );
    const previousIdentity =
      previousCurrentRegistry.schemaContributions.compiled?.identity ?? null;
    const nextIdentity =
      mergedCandidate.schemaContributions.compiled?.identity ?? null;

    declarativeSchemaChanged = !areEditorSchemaIdentitiesEqual(
      previousIdentity,
      nextIdentity
    );
    registry.schemaRevision = mergedCandidate.schemaRevision;
    candidate = finalizePluginRegistry(registry);

    if (blueprintTrieNode) {
      const hasExactDescriptorSnapshot = !hasSharedSlotBlueprintKey;
      const stripDescriptors = (
        reg: PluginRegistry<TEditor>
      ): PluginRegistry<TEditor> =>
        hasExactDescriptorSnapshot
          ? reg
          : Object.freeze({
              ...reg,
              dependencyOrder: EMPTY_BLUEPRINT_ARRAY,
              plugins: EMPTY_BLUEPRINT_PLUGINS,
              pluginsByDescriptor: EMPTY_BLUEPRINT_PLUGINS_BY_DESCRIPTOR,
            });
      const createdBlueprint = Object.freeze({
        configured: stripDescriptors(candidate),
        declarativeSchemaChanged,
        hasExactDescriptorSnapshot,
        merged: stripDescriptors(mergedCandidate),
        recordChecks: Object.freeze(
          orderedRecords.map((record) =>
            Object.freeze({
              descriptor: hasExactDescriptorSnapshot ? record.descriptor : null,
              name: record.descriptor.name,
              order: record.order,
              requiredBySize: record.requiredBy.size,
              sourcesLength: record.sources.length,
            })
          )
        ),
      });

      blueprintTrieNode.value = createdBlueprint;
      onNewBlueprint?.(createdBlueprint);
    }
  }

  const candidateApis = new Map<PluginReference, PluginApiMap>();
  const candidateApiValues = new Map<string, unknown>();
  const ownerForCandidate = getEditorRuntimeOwner(editor);

  CANDIDATE_PLUGIN_APIS.set(ownerForCandidate, candidateApis);
  CANDIDATE_PLUGIN_API_VALUES.set(ownerForCandidate, candidateApiValues);

  try {
    for (const record of orderedRecords) {
      if (record.definition.api === undefined) {
        const retainedApi = record.api ?? {};

        for (const reference of getPluginLookupReferences(record)) {
          candidateApis.set(reference, retainedApi);
        }
        for (const key of Object.keys(retainedApi)) {
          if (!candidateApiValues.has(key)) {
            candidateApiValues.set(key, retainedApi[key]);
          }
        }
        continue;
      }

      const { definition, descriptor } = record;
      const api = resolvePluginApi(
        definition,
        createPluginApiFactoryContext(record.editor as TEditor, mergedCandidate)
      );

      resolvedApis.set(descriptor.name, api);
      for (const reference of getPluginLookupReferences(record)) {
        candidateApis.set(reference, api);
      }
      for (const key of Object.keys(api)) {
        if (!candidateApiValues.has(key)) {
          candidateApiValues.set(key, Reflect.get(api, key));
        }
      }
    }

    let cachedSchema: InternalEditorSchemaApi<ValueOf<TEditor>> | undefined;
    const getCandidateSchema = (): InternalEditorSchemaApi<ValueOf<TEditor>> =>
      (cachedSchema ??= createEditorSchema<ValueOf<TEditor>>(
        () => editor,
        () => mergedCandidate
      ));

    let documentChange = DocumentChange.empty;
    let preparedDocument: EditorDocumentValue | undefined;

    if (options.validateDocument !== false) {
      const schema: ReturnType<typeof getCandidateSchema> =
        getCandidateSchema();

      if (loadsInitialValue(options)) {
        loadOpenedRecords(editor, mergedCandidate.schemaContributions.compiled);
        const loaded = getEditorDocumentValue(editor);
        const { compiled } = mergedCandidate.schemaContributions;
        const admission = onlyDocumentAdmission(
          getRegistryContributions(mergedCandidate, documentAdmissionPoint)
        );
        const omitChange =
          admission === null && getLiveSelection(editor) === null;
        const repair = repairLoadedDocument(
          admission,
          loaded,
          compiled,
          loadElementIds(compiled, loaded, admission),
          omitChange ? { omitChange: true } : undefined
        );
        const canonicalChange = constructLoadedDocumentChange(
          editor,
          repair ? repair.value : loaded,
          schema
        );

        if (repair && omitChange && canonicalChange.empty) {
          preparedDocument = repair.value;
          documentChange = DocumentChange.empty;
        } else if (repair && omitChange && !canonicalChange.empty) {
          const fullRepair = repairLoadedDocument(
            admission,
            loaded,
            compiled,
            loadElementIds(compiled, loaded, admission)
          );

          documentChange = fullRepair
            ? fullRepair.change.compose(
                constructLoadedDocumentChange(editor, fullRepair.value, schema)
              )
            : constructLoadedDocumentChange(editor, loaded, schema);
        } else {
          documentChange = repair
            ? repair.change.compose(canonicalChange)
            : canonicalChange;
        }
      } else {
        const currentDocument = getEditorDocumentValue(editor);
        const removesPlugin = [...previousRegistry.plugins.keys()].some(
          (name) => {
            if (candidate.plugins.has(name)) {
              return false;
            }
            const previous = previousRecords.get(name);

            return (
              !previous ||
              getPluginCompartmentOwner(previous.descriptor) === undefined
            );
          }
        );
        const effectivePluginChange =
          removesPlugin ||
          orderedRecords.some((record) => {
            if (getPluginCompartmentOwner(record.descriptor) !== undefined) {
              return false;
            }
            const previous = previousRecords.get(record.descriptor.name);

            return (
              !previous ||
              previous.descriptor !== record.descriptor ||
              previous.definition !== record.definition ||
              previous.editor !== record.editor
            );
          });

        if (!declarativeSchemaChanged) {
          schema.assertDocument(currentDocument);
        }

        const runsMigration =
          declarativeSchemaChanged ||
          (Boolean(options.migrate) && effectivePluginChange);

        if (runsMigration) {
          if (
            !declarativeSchemaChanged &&
            options.migrate &&
            (readAuthoredView(getAuthoredUpdateView(editor))?.intent ===
              'propose' ||
              readEditorSyncPolicy(editor)?.access === 'suggest')
          ) {
            throw new Error(
              'Equal-schema plugin migration cannot run in Suggesting mode.'
            );
          }

          const inputDocument = options.migrate
            ? (() => {
                const document = Object.freeze({
                  children: currentDocument.children,
                  ...(currentDocument.roots
                    ? { roots: currentDocument.roots }
                    : {}),
                });
                const migrated = readDocumentRecord(
                  options.migrate({ document, next: schema }),
                  EDITOR_STRUCTURE_FIELDS,
                  rejectMigratedDocument
                ) as EditorSchemaDocumentValue;

                return {
                  children: migrated.children,
                  ...(currentDocument.meta !== undefined
                    ? { meta: currentDocument.meta }
                    : {}),
                  ...(migrated.roots !== undefined
                    ? { roots: migrated.roots }
                    : {}),
                };
              })()
            : currentDocument;
          const { compiled } = mergedCandidate.schemaContributions;
          const admission = onlyDocumentAdmission(
            getRegistryContributions(mergedCandidate, documentAdmissionPoint)
          );
          const ids = options.initializeDocument
            ? loadElementIds(compiled, inputDocument, admission)
            : null;

          if (options.initializeDocument && !options.migrate) {
            const fittedDocument = ids
              ? ids.withStandInIds(() => schema.fitDocumentRaw(inputDocument))
              : schema.fitDocumentRaw(inputDocument);
            const repair = repairLoadedDocument(
              admission,
              fittedDocument,
              compiled,
              ids
            );

            documentChange = classifyCandidatePublicationDocument(
              editor,
              schema,
              currentDocument,
              repair ? repair.value : fittedDocument
            ).change;
          } else {
            const fitted = options.migrate
              ? classifyCandidatePublicationDocument(
                  editor,
                  schema,
                  currentDocument,
                  inputDocument
                )
              : fitCandidatePublicationDocument(
                  editor,
                  schema,
                  currentDocument,
                  inputDocument
                );

            if (!options.migrate && !fitted.change.empty) {
              throw new EditorSchemaValidationError(
                'Editor schema reconfiguration requires an explicit migration when the current document is not canonical under the candidate schema.'
              );
            }

            // A new schema can make the document's pending changes need what a
            // load repairs, such as spare blocks, even when its bytes still fit.
            const repair = repairLoadedDocument(
              admission,
              fitted.document,
              compiled,
              null
            );

            documentChange = repair
              ? classifyCandidatePublicationDocument(
                  editor,
                  schema,
                  currentDocument,
                  repair.value
                ).change
              : fitted.change;
          }
        }
      }
    }

    validatePlugins(orderedRecords, mergedCandidate, getCandidateSchema);

    return Object.freeze({
      configured: candidate,
      documentChange,
      getSchema: getCandidateSchema,
      merged: mergedCandidate,
      preparedDocument,
    });
  } finally {
    CANDIDATE_PLUGIN_APIS.delete(ownerForCandidate);
    CANDIDATE_PLUGIN_API_VALUES.delete(ownerForCandidate);
  }
};

const createPluginCandidateContext = <TEditor extends Editor>(
  editor: TEditor,
  plugin: PluginReference,
  registry: PluginRegistry<TEditor>,
  schema: InternalEditorSchemaApi<ValueOf<TEditor>>
) =>
  Object.freeze({
    ...createPluginApiFactoryContext(editor, registry),
    name: plugin.name,
    schema,
  }) satisfies PluginCandidateContext<TEditor>;

const validatePlugins = <TEditor extends Editor>(
  records: readonly PluginRecord[],
  registry: PluginRegistry<TEditor>,
  getSchema: () => InternalEditorSchemaApi<ValueOf<TEditor>>
) => {
  for (const record of records) {
    const { definition, descriptor } = record;
    const runtimeFields = definition as PluginDefinitionInput<TEditor>;

    if (!runtimeFields.validate) continue;

    assertSynchronousLifecycleResult(
      // oxlint-disable-next-line typescript/no-confusing-void-expression -- Runtime plugins can violate their declared void contract with a Promise; this guard rejects that actual value.
      runtimeFields.validate(
        createPluginCandidateContext(
          record.editor as TEditor,
          descriptor,
          registry,
          getSchema()
        )
      ),
      `Editor plugin "${descriptor.name}" validation`
    );
  }
};

export type PreparedPluginPublication = Readonly<{
  afterPublish: () => void;
  beforePublish: () => void;
  commit: () => void;
  configurationChanged: boolean;
  documentChange: DocumentChange;
  finalize: () => void;
  handUninstalls: (stagedInOrder: readonly StagedPluginInstall[]) => void;
  preparedDocument?: EditorDocumentValue;
  rollback: () => void;
  schemaCompilation: () => PreparedEditorSchemaCompilation;
  schemaContract: () => EditorSchemaContract;
  schemas: SchemaSides;
  stage: (beforeActivate?: () => void) => void;
  validateDocument: (value: EditorDocumentValue) => void;
  withCandidateRegistry: <TResult>(fn: () => TResult) => TResult;
}>;

export type PreparedEditorSchemaCompilation = Readonly<{
  contributions: <TValue>(
    point: PluginPoint<TValue>
  ) => ReadonlyArray<Readonly<TValue>>;
  fields: ReadonlyArray<EditorStateField<any>>;
  schema: import('./schema-compiler').CompiledEditorSchema;
}>;

const createNoopPublication = (
  editor: Editor,
  schema: CompiledEditorSchema,
  options: PluginPublicationOptions
): PreparedPluginPublication => {
  let phase: 'cancelled' | 'finalized' | 'prepared' | 'published' = 'prepared';
  let documentChange = DocumentChange.empty;
  let preparedDocument: EditorDocumentValue | undefined;

  if (loadsInitialValue(options) && options.validateDocument !== false) {
    loadOpenedRecords(editor, schema);
    const loaded = getEditorDocumentValue(editor);

    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);

    editorSchema.assertDocument(loaded);
    const omitChange = getLiveSelection(editor) === null;
    const repair = repairLoadedDocument(
      null,
      loaded,
      schema,
      loadElementIds(schema, loaded, null),
      omitChange ? { omitChange: true } : undefined
    );
    const canonicalChange = constructLoadedDocumentChange(
      editor,
      repair ? repair.value : loaded
    );

    if (repair && omitChange && canonicalChange.empty) {
      preparedDocument = repair.value;
      documentChange = DocumentChange.empty;
    } else if (repair && omitChange && !canonicalChange.empty) {
      const fullRepair = repairLoadedDocument(
        null,
        loaded,
        schema,
        loadElementIds(schema, loaded, null)
      );

      documentChange = fullRepair
        ? fullRepair.change.compose(
            constructLoadedDocumentChange(editor, fullRepair.value)
          )
        : constructLoadedDocumentChange(editor, loaded);
    } else {
      documentChange = repair
        ? repair.change.compose(canonicalChange)
        : canonicalChange;
    }
  }

  return Object.freeze({
    afterPublish() {},
    beforePublish() {},
    commit() {
      if (phase === 'prepared') phase = 'published';
    },
    configurationChanged: false,
    documentChange,
    preparedDocument,
    finalize() {
      if (phase === 'published') phase = 'finalized';
    },
    handUninstalls() {},
    rollback() {
      if (phase === 'prepared' || phase === 'published') phase = 'cancelled';
    },
    schemaCompilation: () =>
      Object.freeze({
        contributions: <TValue>(point: PluginPoint<TValue>) =>
          getPluginContributions(editor, point),
        fields: Object.freeze(
          [...getPluginRegistry(editor).stateFields.values()].map(
            ({ field }) => field
          )
        ),
        schema,
      }),
    stage(beforeActivate?: () => void) {
      beforeActivate?.();
    },
    schemaContract: () => createEditorSchemaContract(schema),
    schemas: Object.freeze({ after: schema, before: schema }),
    validateDocument() {},
    withCandidateRegistry: <TResult>(fn: () => TResult) => fn(),
  });
};

const createInstallUninstall = (
  editor: Editor,
  rootNames: readonly string[],
  installedRecords: ReadonlyMap<string, PluginRecord>
) => {
  let liveRootNames = rootNames;
  let running = false;

  return (options?: PluginReconfigureOptions | null) => {
    if (liveRootNames.length === 0 || running) return;
    running = true;

    try {
      const currentState = getPluginState(editor);
      const isInstalledRecord = (name: string) =>
        isSameInstalledPlugin(
          currentState.records.get(name),
          installedRecords.get(name)
        );
      const currentRootNames = liveRootNames.filter(isInstalledRecord);
      const ownedNames = collectOwnedPluginNames(
        currentState,
        currentRootNames
      );
      const removableRecords = getInstalledPluginRecords(
        currentState,
        [...new Set([...currentRootNames, ...ownedNames])].filter(
          isInstalledRecord
        )
      );

      if (removableRecords.length === 0) {
        liveRootNames = [];
        return;
      }

      const removalInput = removableRecords.map(({ descriptor }) =>
        canonicalizePlugin({
          enabled: false,
          name: descriptor.name,
        })
      );
      const removalKey = `editor.unextend:${(nextDynamicPluginPublication += 1)}`;

      runTrustedUpdate(editor, () => {
        stagePluginCandidate(
          editor,
          removalKey,
          removalInput,
          () => {
            liveRootNames = [];
          },
          undefined,
          options ?? {}
        );
      });
    } finally {
      running = false;
    }
  };
};

const prepareRecordPublication = <TEditor extends Editor>(
  editor: TEditor,
  state: PluginState,
  previousRegistry: PluginRegistry<TEditor>,
  previousRecords: Map<string, PluginRecord>,
  nextRecords: Map<string, PluginRecord>,
  nextOrder: number,
  activatedRecords: readonly PluginRecord[],
  deactivatedRecords: readonly PluginRecord[],
  options: PluginPublicationOptions = {},
  preOrderedRecords?: readonly PluginRecord[],
  preMatchedBlueprint?: InitialRegistryBlueprint,
  onNewBlueprint?: (blueprint: InitialRegistryBlueprint) => void
): PreparedPluginPublication => {
  if (samePluginRecords(previousRecords, nextRecords)) {
    return createNoopPublication(
      editor,
      getPluginRegistry(editor).schemaContributions.compiled,
      options
    );
  }

  const previousCurrentRegistry = getPluginRegistry(editor);
  let candidate!: PluginRegistry<TEditor>;
  let mergedCandidate!: PluginRegistry<TEditor>;
  let candidateDocumentChange = DocumentChange.empty;
  let candidatePreparedDocument: EditorDocumentValue | undefined;
  let validateCandidateDocument: (value: EditorDocumentValue) => void = () => {
    throw new Error('Editor plugin candidate schema is not prepared.');
  };
  const resolvedApis = new Map<string, PluginApiMap>();
  const orderedRecords =
    preOrderedRecords ??
    resolveAndValidatePluginGraph(
      nextRecords,
      getPluginDescriptorAliases(editor)
    );

  runWithPluginPublicationGuard(editor, () => {
    const built = buildConfiguredRegistry(
      editor,
      previousRegistry,
      previousCurrentRegistry,
      previousRecords,
      nextRecords,
      orderedRecords,
      resolvedApis,
      options,
      preMatchedBlueprint,
      onNewBlueprint
    );

    candidate = built.configured;
    mergedCandidate = built.merged;
    candidateDocumentChange = built.documentChange;
    candidatePreparedDocument = built.preparedDocument;
    const getNextSchema = built.getSchema;

    validateCandidateDocument = (value) => {
      const nextSchema: ReturnType<typeof getNextSchema> = getNextSchema();

      nextSchema.assertDocument(value);
    };
  });
  const previousFactoryApis = new Map<PluginRecord, PluginApiMap | null>();

  for (const record of nextRecords.values()) {
    if (record.definition.api !== undefined) {
      previousFactoryApis.set(record, record.api);
    }
  }
  const installResolvedApis = () => {
    for (const record of nextRecords.values()) {
      if (record.definition.api === undefined) continue;

      record.api = resolvedApis.get(record.descriptor.name) ?? null;
    }
  };
  const restorePreviousApis = () => {
    for (const [record, api] of previousFactoryApis) record.api = api;
  };
  const previousNextOrder = state.nextOrder;
  const appliedDraftFieldDisposals: Array<() => void> = [];
  const stagedActivationRecords: PluginRecord[] = [];
  const candidateApis = new Map<PluginReference, PluginApiMap>();
  const candidateApiValues = new Map<string, unknown>();

  for (const record of nextRecords.values()) {
    const api =
      record.definition.api === undefined
        ? (record.api ?? {})
        : (resolvedApis.get(record.descriptor.name) ?? {});

    for (const reference of getPluginLookupReferences(record)) {
      candidateApis.set(reference, api);
    }
    for (const key of Object.keys(api)) {
      if (!candidateApiValues.has(key)) {
        candidateApiValues.set(key, api[key]);
      }
    }
  }
  const rollbackStagedActivations = () => {
    const errors: Array<{ cause: unknown; record: PluginRecord }> = [];

    for (const record of stagedActivationRecords.toReversed()) {
      for (const cause of deactivatePluginRecord(record, 'rollback')) {
        errors.push({ cause, record });
      }
    }
    stagedActivationRecords.length = 0;

    return errors;
  };
  const reportRollbackErrors = (
    errors: ReadonlyArray<{ cause: unknown; record: PluginRecord }>
  ) => {
    for (const { cause, record } of errors) {
      reportPluginLifecycleError(
        record.editor,
        record.descriptor.name,
        'cleanup',
        cause
      );
    }
  };
  let ownsDraftFields = false;
  let staged = false;
  const stageFields = (beforeActivate?: () => void) => {
    if (staged) return;
    if (phase !== 'prepared') {
      throw new Error('Editor plugin fields must stage before publication.');
    }

    ownsDraftFields = true;
    try {
      runWithPluginPublicationGuard(editor, () => {
        for (const record of activatedRecords) {
          for (const field of record.definition.stateFields ?? []) {
            const rollback = activateStateField(editor, field);

            appliedDraftFieldDisposals.push(rollback);
          }
        }
      });
      const owner = getEditorRuntimeOwner(editor);

      CANDIDATE_PLUGIN_APIS.set(owner, candidateApis);
      CANDIDATE_PLUGIN_API_VALUES.set(owner, candidateApiValues);
      try {
        runWithCandidatePluginRegistry(
          editor,
          { configured: candidate, current: mergedCandidate },
          () => {
            beforeActivate?.();
            withTransactionSpecDraftRead(editor, () => {
              for (const record of activatedRecords) {
                try {
                  activatePluginRecord(record.editor, record);
                  stagedActivationRecords.push(record);
                } catch (error) {
                  const rollbackErrors = rollbackStagedActivations();

                  if (error instanceof PluginPublicationError) {
                    throw new PluginPublicationError(
                      error.pluginName,
                      error.cause,
                      [
                        ...error.rollbackErrors,
                        ...rollbackErrors.map(({ cause }) => cause),
                      ]
                    );
                  }
                  throw error;
                }
              }
            });
          }
        );
      } finally {
        CANDIDATE_PLUGIN_APIS.delete(owner);
        CANDIDATE_PLUGIN_API_VALUES.delete(owner);
      }
      staged = true;
    } catch (error) {
      reportRollbackErrors(rollbackStagedActivations());
      for (const rollback of appliedDraftFieldDisposals.toReversed()) {
        rollback();
      }
      appliedDraftFieldDisposals.length = 0;
      ownsDraftFields = false;
      throw error;
    }
  };
  const disposeDraftFields = () => {
    if (!ownsDraftFields) return;
    ownsDraftFields = false;
    for (const rollback of appliedDraftFieldDisposals.toReversed()) rollback();
  };
  let phase: 'cancelled' | 'finalized' | 'prepared' | 'published' = 'prepared';
  let afterPublishCalled = false;
  let beforePublishCalled = false;
  let registryPublication: PublishedConfiguredPluginRegistry | null = null;

  const runGuardedRollback = (fn: () => void) => {
    if (isPluginPublicationActive(editor)) {
      fn();
      return;
    }
    runWithPluginPublicationGuard(editor, fn);
  };

  const rollbackPublication = () => {
    if (phase === 'prepared') {
      runGuardedRollback(() => {
        reportRollbackErrors(rollbackStagedActivations());
      });
      disposeDraftFields();
      phase = 'cancelled';
      return;
    }
    if (phase !== 'published' || !registryPublication) return;

    registryPublication.rollback(() => {
      reportRollbackErrors(rollbackStagedActivations());
      restorePreviousApis();
      state.records = previousRecords;
      state.nextOrder = previousNextOrder;
    });
    disposeDraftFields();
    phase = 'cancelled';
  };

  const publication = Object.freeze({
    beforePublish() {
      if (phase !== 'published' || beforePublishCalled) return;
      beforePublishCalled = true;

      runWithPluginPublicationGuard(editor, () => {
        withTransactionSpecDraftRead(editor, () => {
          for (const record of activatedRecords) {
            const { activation } = record;
            if (!activation?.active) continue;
            activation.beforePublishCalled = true;
            try {
              for (const callback of activation.beforePublishCallbacks) {
                assertSynchronousLifecycleResult(
                  callback(),
                  `Editor plugin "${record.descriptor.name}" before-publish callback`
                );
              }
              activation.beforePublishCallbacks = [];
            } catch (error) {
              throw new PluginPublicationError(
                record.descriptor.name,
                error,
                rollbackStagedActivations().map(({ cause }) => cause),
                'beforePublish'
              );
            }
          }
        });
        if (getEditorLifetime(editor) !== 'live') return;
        try {
          acquirePluginRecords(editor, activatedRecords);
        } catch (error) {
          const failure = error as PluginPublicationError;

          throw new PluginPublicationError(
            failure.pluginName,
            failure.cause,
            rollbackStagedActivations().map(({ cause }) => cause),
            'acquire'
          );
        }
      });
    },
    commit() {
      if (phase !== 'prepared') return;
      if (!staged) {
        throw new Error(
          'Editor plugin publication must stage fields before commit.'
        );
      }

      if (
        getConfiguredPluginRegistry(editor) !== previousRegistry ||
        getPluginRegistry(editor) !== previousCurrentRegistry
      ) {
        runGuardedRollback(() => {
          reportRollbackErrors(rollbackStagedActivations());
        });
        disposeDraftFields();
        phase = 'cancelled';
        throw new Error(
          'Editor plugin publication is stale and cannot be committed.'
        );
      }

      try {
        registryPublication = publishConfiguredPluginRegistry(
          editor,
          candidate,
          () => {
            installResolvedApis();
            state.records = nextRecords;
            state.nextOrder = nextOrder;
          },
          mergedCandidate
        );
        phase = 'published';
      } catch (error) {
        runGuardedRollback(() => {
          reportRollbackErrors(rollbackStagedActivations());
        });
        restorePreviousApis();
        state.records = previousRecords;
        state.nextOrder = previousNextOrder;
        disposeDraftFields();
        phase = 'cancelled';
        throw error;
      }
    },
    configurationChanged: true,
    documentChange: candidateDocumentChange,
    preparedDocument: candidatePreparedDocument,
    finalize() {
      if (phase !== 'published' || !registryPublication) return;

      registryPublication.finalize(() => {
        ownsDraftFields = false;
        appliedDraftFieldDisposals.length = 0;
        stagedActivationRecords.length = 0;
        for (const record of deactivatedRecords.toReversed()) {
          const reason = nextRecords.has(record.descriptor.name)
            ? 'replace'
            : 'remove';

          for (const cause of deactivatePluginRecord(record, reason)) {
            reportPluginLifecycleError(
              record.editor,
              record.descriptor.name,
              'cleanup',
              cause
            );
          }
        }
      });
      phase = 'finalized';
    },
    handUninstalls(stagedInOrder: readonly StagedPluginInstall[]) {
      if (phase !== 'finalized') {
        throw new Error(
          'Editor plugin uninstalls exist only after publication.'
        );
      }
      const claimed = new Set<string>();

      for (const { input, onPublished } of stagedInOrder) {
        const names = claimInstallRoots(
          input,
          previousRecords,
          nextRecords,
          claimed
        );

        onPublished?.(createInstallUninstall(editor, names, nextRecords));
      }
    },
    afterPublish() {
      if (phase !== 'finalized' || afterPublishCalled) return;
      afterPublishCalled = true;

      for (const record of activatedRecords) {
        if (isEditorClosingOrDestroyed(editor)) {
          break;
        }
        runPluginAfterPublish(record.editor, record);
      }
    },
    rollback() {
      rollbackPublication();
    },
    schemaCompilation() {
      if (phase !== 'prepared') {
        throw new Error('Editor plugin candidate schema is not prepared.');
      }
      return Object.freeze({
        contributions: <TValue>(point: PluginPoint<TValue>) =>
          getRegistryContributions(mergedCandidate, point),
        fields: Object.freeze(
          [...mergedCandidate.stateFields.values()].map(({ field }) => field)
        ),
        schema: mergedCandidate.schemaContributions.compiled,
      });
    },
    stage(beforeActivate?: () => void) {
      stageFields(beforeActivate);
    },
    schemaContract() {
      if (phase !== 'prepared') {
        throw new Error('Editor plugin candidate schema is not prepared.');
      }
      return createEditorSchemaContract(
        mergedCandidate.schemaContributions.compiled
      );
    },
    schemas: Object.freeze({
      after: mergedCandidate.schemaContributions.compiled,
      before: previousCurrentRegistry.schemaContributions.compiled,
    }),
    validateDocument(value: EditorDocumentValue) {
      validateCandidateDocument(value);
    },
    withCandidateRegistry<TResult>(fn: () => TResult): TResult {
      return phase === 'prepared'
        ? runWithCandidatePluginRegistry(
            editor,
            { configured: candidate, current: mergedCandidate },
            fn
          )
        : fn();
    },
  });

  return publication;
};

type InitialScopedRecordTemplate = Readonly<{
  createPortal: PluginRecord['createPortal'];
  definition: PluginRecord['definition'];
  descriptor: PluginRecord['descriptor'];
  explicit: boolean;
  name: string;
  order: number;
  requiredBy: ReadonlySet<string>;
  slotOwners: ReadonlySet<string>;
  sources: PluginRecord['sources'];
}>;

type InitialScopedEntriesPlan = Readonly<{
  aliasedDependencies: ReadonlyArray<
    readonly [PluginReference, PluginReference]
  >;
  blueprintsByBase: WeakMap<object, InitialRegistryBlueprint>;
  nextOrder: number;
  orderedTemplates: readonly InitialScopedRecordTemplate[];
  unresolvedConflicts: readonly PluginReference[];
}>;

const EMPTY_PLUGIN_RECORDS: readonly PluginRecord[] = Object.freeze([]);
const INITIAL_SCOPED_ENTRIES_PLAN_CACHE = new WeakMap<
  readonly InternalPluginPublicationEntry[],
  InitialScopedEntriesPlan
>();

type InitialScopedEntriesStructuralTemplate = Readonly<{
  entryIndex: number;
  explicit: boolean;
  name: string;
  order: number;
  requiredBy: ReadonlySet<string>;
  slotOwners: ReadonlySet<string>;
  staticTemplate?: InitialScopedRecordTemplate;
}>;

type InitialScopedEntriesStructuralPlan = Readonly<{
  allConflictRefs: ReadonlySet<PluginReference>;
  blueprintsByBase: WeakMap<object, InitialRegistryBlueprint>;
  entryChecks: ReadonlyArray<
    Readonly<{
      conflicts: readonly PluginReference[];
      dependencies: readonly PluginReference[];
      name: string;
      requiredRefs: readonly PluginReference[];
      sourcesLength: number;
    }>
  >;
  nextOrder: number;
  orderedTemplates: readonly InitialScopedEntriesStructuralTemplate[];
  staticDescriptors: ReadonlySet<PluginReference>;
}>;

type InitialScopedEntriesTrieNode = {
  children?: WeakMap<object, InitialScopedEntriesTrieNode>;
  value?: InitialScopedEntriesStructuralPlan;
};

const INITIAL_SCOPED_ENTRIES_TRIE_ROOT: InitialScopedEntriesTrieNode = {};

const getCompiledEntrySlotKey = (
  entry: InternalCompiledPluginPublicationEntry
): object => {
  const slots = entry.definition as unknown as PluginDefinitionInput<any>;

  if (hasAnyNonSchemaRegistrySlots(slots)) return entry.definition;
  if (slots.schema && typeof slots.schema === 'object') return slots.schema;

  return EMPTY_SLOT_BLUEPRINT_KEY;
};

const matchesStructuralScopedEntriesPlan = (
  plan: InitialScopedEntriesStructuralPlan,
  compiledEntries: readonly InternalCompiledPluginPublicationEntry[],
  descriptorAliases: ReadonlyMap<PluginReference, PluginReference> | null
): boolean => {
  if (plan.entryChecks.length !== compiledEntries.length) return false;

  const { allConflictRefs, staticDescriptors } = plan;

  if (allConflictRefs.size > 0 && descriptorAliases) {
    for (const conflict of allConflictRefs) {
      if (descriptorAliases.has(conflict)) return false;
    }
  }

  for (let i = 0; i < compiledEntries.length; i += 1) {
    const check = plan.entryChecks[i];
    const entry = compiledEntries[i];

    if (
      entry.descriptor.name !== check.name ||
      entry.definition.name !== check.name ||
      entry.definition.enabled === false ||
      entry.sources.length !== check.sourcesLength ||
      getPluginCompartmentOwner(entry.descriptor) !== undefined ||
      getPluginCompartmentInput(entry.descriptor) !== undefined
    ) {
      return false;
    }

    if (
      allConflictRefs.size > 0 &&
      (allConflictRefs.has(entry.descriptor) ||
        entry.sources.some((source) => allConflictRefs.has(source)))
    ) {
      return false;
    }

    if (
      staticDescriptors.size > 0 &&
      (staticDescriptors.has(entry.descriptor) ||
        entry.sources.some((source) => staticDescriptors.has(source)))
    ) {
      return false;
    }

    for (const required of check.requiredRefs) {
      if (entry.descriptor !== required && !entry.sources.includes(required)) {
        return false;
      }
    }

    const deps = entry.definition.dependencies ?? [];

    if (deps.length !== check.dependencies.length) return false;
    for (let d = 0; d < deps.length; d += 1) {
      if (deps[d] !== check.dependencies[d]) return false;
    }

    const conflicts = entry.definition.conflicts ?? [];

    if (conflicts.length !== check.conflicts.length) return false;
    for (let c = 0; c < conflicts.length; c += 1) {
      if (conflicts[c] !== check.conflicts[c]) return false;
    }
  }

  return true;
};

export const prepareScopedPluginPublication = <TEditor extends Editor>(
  editor: TEditor,
  entries: readonly InternalPluginPublicationEntry[],
  options: PluginPublicationOptions = {}
): PreparedPluginPublication => {
  const configurationEditor = getEditorRuntimeOwner(editor) as TEditor;
  const state = getPluginState(configurationEditor);
  const previousRegistry = getConfiguredPluginRegistry(configurationEditor);
  const previousRecords = state.records;
  const descriptorAliases = getPluginDescriptorAliases(configurationEditor);

  if (
    previousRecords.size === 0 &&
    state.nextOrder === 0 &&
    Object.isFrozen(entries)
  ) {
    const cachedPlan = INITIAL_SCOPED_ENTRIES_PLAN_CACHE.get(entries);

    if (
      cachedPlan &&
      (cachedPlan.aliasedDependencies.length === 0 ||
        (descriptorAliases !== null &&
          cachedPlan.aliasedDependencies.every(
            ([dep, target]) => descriptorAliases.get(dep) === target
          ))) &&
      (cachedPlan.unresolvedConflicts.length === 0 ||
        descriptorAliases === null ||
        cachedPlan.unresolvedConflicts.every(
          (conflict) => !descriptorAliases.has(conflict)
        ))
    ) {
      const nextRecords = new Map<string, PluginRecord>();
      const installedRecords = new Array<PluginRecord>(
        cachedPlan.orderedTemplates.length
      );

      for (let i = 0; i < cachedPlan.orderedTemplates.length; i += 1) {
        const template = cachedPlan.orderedTemplates[i];
        const record: PluginRecord = {
          activation: null,
          api: null,
          createPortal: template.createPortal,
          definition: template.definition,
          descriptor: template.descriptor,
          editor: configurationEditor,
          explicit: template.explicit,
          order: template.order,
          requiredBy: template.requiredBy,
          slotOwners: template.slotOwners,
          sources: template.sources,
          stamp: allocatePluginRecordStamp(),
        };

        nextRecords.set(template.name, record);
        installedRecords[i] = record;
      }

      const baseRegistryKey =
        getBasePluginRegistryShapeKey(configurationEditor);
      const cachedBlueprint = cachedPlan.blueprintsByBase.get(baseRegistryKey);

      return prepareRecordPublication(
        configurationEditor,
        state,
        previousRegistry,
        previousRecords,
        nextRecords,
        cachedPlan.nextOrder,
        installedRecords,
        EMPTY_PLUGIN_RECORDS,
        options,
        installedRecords,
        cachedBlueprint,
        (created) => {
          cachedPlan.blueprintsByBase.set(baseRegistryKey, created);
        }
      );
    }
  }
  const compiledEntries = entries.map((entry) =>
    'descriptor' in entry
      ? entry
      : getDefined(createAuthoredPluginInput(entry.plugin, entry.editor))
  );

  let structuralTrieNode: InitialScopedEntriesTrieNode | undefined;
  const canTryStructuralPlan =
    previousRecords.size === 0 &&
    state.nextOrder === 0 &&
    compiledEntries.length > 0 &&
    compiledEntries.every(
      (entry) =>
        (entry.editor === undefined || entry.editor === configurationEditor) &&
        entry.definition.enabled !== false &&
        isPlugin(entry.descriptor) &&
        entry.definition.name === entry.descriptor.name &&
        getPluginCompartmentOwner(entry.descriptor) === undefined &&
        getPluginCompartmentInput(entry.descriptor) === undefined
    );

  if (canTryStructuralPlan) {
    let node = INITIAL_SCOPED_ENTRIES_TRIE_ROOT;

    for (const compiledEntry of compiledEntries) {
      const key = getCompiledEntrySlotKey(compiledEntry);
      let { children } = node;

      if (!children) {
        children = new WeakMap();
        node.children = children;
      }
      let next = children.get(key);

      if (!next) {
        next = {};
        children.set(key, next);
      }
      node = next;
    }
    structuralTrieNode = node;

    const structuralPlan = node.value;

    if (
      structuralPlan &&
      matchesStructuralScopedEntriesPlan(
        structuralPlan,
        compiledEntries,
        descriptorAliases
      )
    ) {
      const nextRecords = new Map<string, PluginRecord>();
      const installedRecords = new Array<PluginRecord>(
        structuralPlan.orderedTemplates.length
      );

      for (let i = 0; i < structuralPlan.orderedTemplates.length; i += 1) {
        const template = structuralPlan.orderedTemplates[i];
        const { staticTemplate } = template;
        let record: PluginRecord;

        if (staticTemplate) {
          record = {
            activation: null,
            api: null,
            createPortal: staticTemplate.createPortal,
            definition: staticTemplate.definition,
            descriptor: staticTemplate.descriptor,
            editor: configurationEditor,
            explicit: staticTemplate.explicit,
            order: staticTemplate.order,
            requiredBy: staticTemplate.requiredBy,
            slotOwners: staticTemplate.slotOwners,
            sources: staticTemplate.sources,
            stamp: allocatePluginRecordStamp(),
          };
        } else {
          const entry = getDefined(compiledEntries[template.entryIndex]);

          record = {
            activation: null,
            api: null,
            createPortal: entry.createPortal,
            definition: entry.definition,
            descriptor: entry.descriptor,
            editor: configurationEditor,
            explicit: template.explicit,
            order: template.order,
            requiredBy: template.requiredBy,
            slotOwners: template.slotOwners,
            sources: entry.sources,
            stamp: allocatePluginRecordStamp(),
          };
        }

        nextRecords.set(template.name, record);
        installedRecords[i] = record;
      }

      const baseRegistryKey =
        getBasePluginRegistryShapeKey(configurationEditor);
      const cachedBlueprint =
        structuralPlan.blueprintsByBase.get(baseRegistryKey);

      return prepareRecordPublication(
        configurationEditor,
        state,
        previousRegistry,
        previousRecords,
        nextRecords,
        structuralPlan.nextOrder,
        installedRecords,
        EMPTY_PLUGIN_RECORDS,
        options,
        installedRecords,
        cachedBlueprint,
        (created) => {
          structuralPlan.blueprintsByBase.set(baseRegistryKey, created);
        }
      );
    }
  }
  const entriesByReference = new Map<
    PluginReference,
    InternalCompiledPluginPublicationEntry
  >();

  for (const entry of compiledEntries) {
    if (!isPlugin(entry.descriptor)) {
      throw new Error(
        'Editor plugin publication requires shared nominal descriptors.'
      );
    }
    if (entry.definition.name !== entry.descriptor.name) {
      throw new Error(
        `Editor plugin definition "${entry.definition.name}" cannot back descriptor "${entry.descriptor.name}".`
      );
    }
    const previous = previousRecords.get(entry.descriptor.name);

    if (previous && entry.definition.enabled !== false) {
      const previousOwner = getPluginCompartmentOwner(previous.descriptor);
      const nextOwner = getPluginCompartmentOwner(entry.descriptor);

      if (
        (previousOwner !== undefined || nextOwner !== undefined) &&
        previousOwner !== nextOwner
      ) {
        throw new Error(
          `Editor plugin compartment "${entry.descriptor.name}" conflicts with another compartment identity.`
        );
      }
    }
    for (const reference of getPluginLookupReferences(entry)) {
      const known = entriesByReference.get(reference);

      if (known && known.descriptor !== entry.descriptor) {
        throw new Error(
          `Editor plugin source reference "${reference.name}" resolves to multiple descriptors.`
        );
      }
      entriesByReference.set(reference, entry);
    }
  }
  if (descriptorAliases) {
    for (const [alias, canonical] of descriptorAliases) {
      const targetEntry = entriesByReference.get(canonical);

      if (!targetEntry) continue;
      const known = entriesByReference.get(alias);

      if (known && known.descriptor !== targetEntry.descriptor) {
        throw new Error(
          `Editor plugin source reference "${alias.name}" resolves to multiple descriptors.`
        );
      }
      entriesByReference.set(alias, targetEntry);
    }
  }
  const expanded = new Set<PluginReference>();
  const latest = resolveLatestPluginEntries(
    compiledEntries.flatMap((entry) =>
      expandPluginInput(
        entry,
        entry.editor ??
          state.records.get(entry.descriptor.name)?.editor ??
          configurationEditor,
        entriesByReference,
        { kind: 'explicit' },
        new Set(),
        expanded
      )
    )
  );
  const explicitReplacementNames = [
    ...new Set(compiledEntries.map(({ descriptor }) => descriptor.name)),
  ];
  const disabledNames = new Set(
    compiledEntries
      .filter(({ definition }) => definition.enabled === false)
      .map(({ descriptor }) => descriptor.name)
  );
  const replacedNames = collectOwnedPluginNames(
    state,
    explicitReplacementNames
  );
  const nextByName = new Map(
    latest.entries.map((entry) => [entry.descriptor.name, entry])
  );
  const equivalentReplacement =
    disabledNames.size === 0 &&
    replacedNames.length === nextByName.size &&
    replacedNames.every((name) => {
      const previous = previousRecords.get(name);
      const next = nextByName.get(name);

      return Boolean(
        previous &&
        next &&
        previous.editor === next.editor &&
        previous.explicit === next.explicit &&
        previous.definition === next.definition &&
        previous.descriptor === next.descriptor
      );
    });

  if (equivalentReplacement) {
    return createNoopPublication(
      editor,
      getPluginRegistry(editor).schemaContributions.compiled,
      options
    );
  }
  const validationState = getValidationStateWithoutReplacements(
    state,
    replacedNames
  );
  const orderedEntries = resolvePluginOrder(
    validationState,
    latest.entries,
    descriptorAliases
  );
  const latestByName = new Map(
    latest.entries.map((entry) => [entry.descriptor.name, entry])
  );
  const nextRecords = new Map(previousRecords);
  const replacedNameSet = new Set(replacedNames);

  for (const name of replacedNames) nextRecords.delete(name);
  for (const name of disabledNames) {
    if (replacedNameSet.has(name)) continue;
    const retained = nextRecords.get(name);

    if (retained) {
      nextRecords.set(name, { ...retained, explicit: false });
    }
  }

  let { nextOrder } = state;
  const installedRecords = orderedEntries.flatMap((orderedEntry) => {
    const { descriptor } = orderedEntry;
    const entry = getDefined(latestByName.get(descriptor.name));
    const previous = previousRecords.get(descriptor.name);
    const previousOrder = previous?.order;

    if (
      previous &&
      previous.descriptor !== descriptor &&
      !replacedNameSet.has(descriptor.name)
    ) {
      throw new Error(
        `Editor plugin "${descriptor.name}" has multiple descriptor identities in the same configuration.`
      );
    }

    if (
      previous &&
      previous.editor === entry.editor &&
      previous.definition === entry.definition &&
      previous.descriptor === descriptor &&
      previous.createPortal === entry.createPortal
    ) {
      const requiredBy = new Set([...previous.requiredBy, ...entry.requiredBy]);
      const slotOwners = new Set([...previous.slotOwners, ...entry.slotOwners]);
      const explicit =
        (previous.explicit && !disabledNames.has(descriptor.name)) ||
        entry.explicit;

      if (
        explicit === previous.explicit &&
        areEqualPluginOwnerSets(previous.requiredBy, requiredBy) &&
        areEqualPluginOwnerSets(previous.slotOwners, slotOwners)
      ) {
        nextRecords.set(descriptor.name, previous);

        return [];
      }
      const retained = {
        ...previous,
        explicit,
        requiredBy: Object.freeze(requiredBy),
        slotOwners: Object.freeze(slotOwners),
        stamp:
          explicit && !previous.explicit
            ? allocatePluginRecordStamp()
            : previous.stamp,
      } satisfies PluginRecord;

      nextRecords.set(descriptor.name, retained);

      return [];
    }
    const order = previousOrder ?? nextOrder;

    if (previousOrder === undefined) nextOrder += 1;
    const record = createPluginRecord(entry, order);

    nextRecords.set(descriptor.name, record);

    return [record];
  });
  const requiredBy = new Map<string, Set<string>>();
  const slotOwners = new Map<string, Set<string>>();
  const nextRecordsByReference = new Map<PluginReference, PluginRecord>();

  for (const record of nextRecords.values()) {
    for (const reference of getPluginLookupReferences(record)) {
      nextRecordsByReference.set(reference, record);
    }
  }

  for (const record of nextRecords.values()) {
    for (const dependency of record.definition.dependencies ?? []) {
      const dependencyRecord = resolveAliasedPluginLookup(
        nextRecordsByReference,
        dependency,
        descriptorAliases
      );

      if (!dependencyRecord) continue;
      const dependencyName = dependencyRecord.descriptor.name;
      const owners = requiredBy.get(dependencyName) ?? new Set<string>();

      owners.add(record.descriptor.name);
      requiredBy.set(dependencyName, owners);
    }
    const compartmentInput = getPluginCompartmentInput(record.descriptor);

    if (!compartmentInput) continue;
    for (const slotDescriptor of normalizePluginInput(compartmentInput)) {
      const slotEntry =
        entriesByReference.get(slotDescriptor) ??
        createAuthoredPluginInput(slotDescriptor, record.editor);

      if (!slotEntry) continue;
      for (const entry of expandPluginInput(
        slotEntry,
        record.editor,
        entriesByReference,
        {
          kind: 'slot',
          owner: record.descriptor.name,
        }
      )) {
        const retained = nextRecords.get(entry.descriptor.name);

        if (!retained || retained.descriptor !== entry.descriptor) continue;
        for (const owner of entry.slotOwners) {
          const owners =
            slotOwners.get(entry.descriptor.name) ?? new Set<string>();

          owners.add(owner);
          slotOwners.set(entry.descriptor.name, owners);
        }
      }
    }
  }
  for (const [name, record] of nextRecords) {
    const dependencyOwners = new Set(requiredBy.get(name));
    const currentSlotOwners = new Set(slotOwners.get(name));

    if (
      areEqualPluginOwnerSets(record.requiredBy, dependencyOwners) &&
      areEqualPluginOwnerSets(record.slotOwners, currentSlotOwners)
    ) {
      continue;
    }
    nextRecords.set(name, {
      ...record,
      requiredBy: Object.freeze(dependencyOwners),
      slotOwners: Object.freeze(currentSlotOwners),
    });
  }
  const deactivatedRecords = [...previousRecords.values()].filter((record) => {
    const next = nextRecords.get(record.descriptor.name);

    return (
      !next ||
      next.editor !== record.editor ||
      next.definition !== record.definition ||
      next.descriptor !== record.descriptor
    );
  });

  const orderedForCache =
    previousRecords.size === 0 &&
    state.nextOrder === 0 &&
    ((Object.isFrozen(entries) &&
      entries.every((entry) => entry.editor === undefined)) ||
      structuralTrieNode !== undefined)
      ? resolveAndValidatePluginGraph(nextRecords, descriptorAliases)
      : undefined;

  let createdBlueprint: InitialRegistryBlueprint | undefined;
  const publication = prepareRecordPublication(
    configurationEditor,
    state,
    previousRegistry,
    previousRecords,
    nextRecords,
    nextOrder,
    installedRecords,
    deactivatedRecords,
    options,
    orderedForCache,
    undefined,
    (created) => {
      createdBlueprint = created;
    }
  );

  if (orderedForCache && orderedForCache.length === installedRecords.length) {
    const aliasedDependencies: Array<
      readonly [PluginReference, PluginReference]
    > = [];
    const unresolvedConflicts: PluginReference[] = [];

    for (const record of orderedForCache) {
      for (const dependency of record.definition.dependencies ?? []) {
        if (!nextRecordsByReference.has(dependency) && descriptorAliases) {
          const target = descriptorAliases.get(dependency);

          if (target) {
            aliasedDependencies.push(Object.freeze([dependency, target]));
          }
        }
      }
      for (const conflict of record.definition.conflicts ?? []) {
        unresolvedConflicts.push(conflict);
      }
    }

    if (
      Object.isFrozen(entries) &&
      entries.every((entry) => entry.editor === undefined)
    ) {
      const blueprintsByBase = new WeakMap<object, InitialRegistryBlueprint>();

      if (createdBlueprint) {
        blueprintsByBase.set(
          getBasePluginRegistryShapeKey(configurationEditor),
          createdBlueprint
        );
      }
      INITIAL_SCOPED_ENTRIES_PLAN_CACHE.set(
        entries,
        Object.freeze({
          aliasedDependencies: Object.freeze(aliasedDependencies),
          blueprintsByBase,
          nextOrder,
          orderedTemplates: Object.freeze(
            orderedForCache.map((record) =>
              Object.freeze({
                createPortal: record.createPortal,
                definition: record.definition,
                descriptor: record.descriptor,
                explicit: record.explicit,
                name: record.descriptor.name,
                order: record.order,
                requiredBy: record.requiredBy,
                slotOwners: record.slotOwners,
                sources: record.sources,
              })
            )
          ),
          unresolvedConflicts: Object.freeze(unresolvedConflicts),
        })
      );
    }

    if (structuralTrieNode && aliasedDependencies.length === 0) {
      const seenExplicitNames = new Set<string>();
      const indexByDescriptor = new Map<PluginReference, number>();
      let uniqueExplicitNames = true;

      for (let i = 0; i < compiledEntries.length; i += 1) {
        const { descriptor } = compiledEntries[i];

        if (seenExplicitNames.has(descriptor.name)) {
          uniqueExplicitNames = false;
          break;
        }
        seenExplicitNames.add(descriptor.name);
        indexByDescriptor.set(descriptor, i);
      }

      const mappedTemplates: InitialScopedEntriesStructuralTemplate[] = [];
      const staticDescriptors = new Set<PluginReference>();
      let allDirect = uniqueExplicitNames;

      if (allDirect) {
        for (const record of orderedForCache) {
          const entryIndex = indexByDescriptor.get(record.descriptor);

          if (entryIndex !== undefined) {
            mappedTemplates.push(
              Object.freeze({
                entryIndex,
                explicit: record.explicit,
                name: record.descriptor.name,
                order: record.order,
                requiredBy: record.requiredBy,
                slotOwners: record.slotOwners,
              })
            );
            continue;
          }
          if (
            !seenExplicitNames.has(record.descriptor.name) &&
            getPluginCompartmentOwner(record.descriptor) === undefined &&
            getPluginCompartmentInput(record.descriptor) === undefined
          ) {
            staticDescriptors.add(record.descriptor);
            mappedTemplates.push(
              Object.freeze({
                entryIndex: -1,
                explicit: record.explicit,
                name: record.descriptor.name,
                order: record.order,
                requiredBy: record.requiredBy,
                slotOwners: record.slotOwners,
                staticTemplate: Object.freeze({
                  createPortal: record.createPortal,
                  definition: record.definition,
                  descriptor: record.descriptor,
                  explicit: record.explicit,
                  name: record.descriptor.name,
                  order: record.order,
                  requiredBy: record.requiredBy,
                  slotOwners: record.slotOwners,
                  sources: record.sources,
                }),
              })
            );
            continue;
          }
          allDirect = false;
          break;
        }
      }

      if (allDirect) {
        const allConflictRefs = new Set<PluginReference>();
        const requiredRefsByEntry = compiledEntries.map(
          () => new Set<PluginReference>()
        );
        const entryIndexByRef = new Map<PluginReference, number>();

        for (let i = 0; i < compiledEntries.length; i += 1) {
          const entry = compiledEntries[i];

          entryIndexByRef.set(entry.descriptor, i);
          for (const source of entry.sources) {
            entryIndexByRef.set(source, i);
          }
        }

        for (const record of orderedForCache) {
          for (const conflict of record.definition.conflicts ?? []) {
            allConflictRefs.add(conflict);
          }
          for (const dependency of record.definition.dependencies ?? []) {
            const targetIndex = entryIndexByRef.get(dependency);

            if (targetIndex !== undefined) {
              requiredRefsByEntry[targetIndex].add(dependency);
            }
          }
        }

        const blueprintsByBase = new WeakMap<
          object,
          InitialRegistryBlueprint
        >();

        if (createdBlueprint) {
          blueprintsByBase.set(
            getBasePluginRegistryShapeKey(configurationEditor),
            createdBlueprint
          );
        }
        structuralTrieNode.value = Object.freeze({
          allConflictRefs,
          blueprintsByBase,
          entryChecks: Object.freeze(
            compiledEntries.map((entry, index) =>
              Object.freeze({
                conflicts: Object.freeze([
                  ...(entry.definition.conflicts ?? []),
                ]),
                dependencies: Object.freeze([
                  ...(entry.definition.dependencies ?? []),
                ]),
                name: entry.descriptor.name,
                requiredRefs: Object.freeze([...requiredRefsByEntry[index]]),
                sourcesLength: entry.sources.length,
              })
            )
          ),
          nextOrder,
          orderedTemplates: Object.freeze(mappedTemplates),
          staticDescriptors,
        });
      }
    }
  }

  return publication;
};

/**
 * Initial construction is the only publication allowed to fill root defaults.
 *
 * @internal
 */
export const prepareInitialPluginPublication = (
  editor: Editor,
  input: PluginInput,
  initializeDocument: boolean,
  validateDocument = true
): PreparedPluginPublication =>
  prepareScopedPluginPublication(
    editor,
    normalizePluginInput(input).map((plugin) =>
      getDefined(createAuthoredPluginInput(plugin, editor))
    ),
    {
      initialPublication: true,
      initializeDocument,
      validateDocument,
    }
  );

const INSTALL_REFUSAL =
  'editor.install cannot run while an editor update or read is open. Call it after the update or read returns, change a plugin compartment inside an update with tx.plugins.reconfigure, or list a plugin another plugin needs in its dependencies.';
const UNINSTALL_REFUSAL =
  'The uninstall that editor.install returned cannot run while an editor update or read is open. Call it after the update or read returns, and pass migrate to convert the content the plugin leaves in the commit that removes it.';

const assertNoOpenDraft = (editor: Editor, message: string) => {
  if (hasOpenDraft(getEditorRuntimeOwner(editor))) throw new Error(message);
};

export const extendEditor = (
  editor: Editor,
  input: PluginInput,
  options: PluginReconfigureOptions = {}
): ReturnType<Editor['install']> => {
  assertCanMutatePlugins(editor, 'install', {
    checkOpenDraft: () => assertNoOpenDraft(editor, INSTALL_REFUSAL),
  });

  let cleanup: ReturnType<Editor['install']> = () => {};
  const key = `editor.install:${(nextDynamicPluginPublication += 1)}`;

  withAuthoredUpdateView(getEditorRuntimeOwner(editor), editor, () => {
    runTrustedUpdate(editor, () => {
      stagePluginCandidate(
        editor,
        key,
        input,
        (nextCleanup) => {
          cleanup = nextCleanup;
        },
        editor,
        options
      );
    });
  });

  return (uninstallOptions) => {
    if (isEditorClosingOrDestroyed(editor)) {
      return;
    }
    assertNoOpenDraft(editor, UNINSTALL_REFUSAL);
    withAuthoredUpdateView(getEditorRuntimeOwner(editor), editor, () => {
      cleanup(uninstallOptions);
    });
  };
};
