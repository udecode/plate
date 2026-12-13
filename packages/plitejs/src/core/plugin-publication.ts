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
  EditorCreateUnknownRecordsPolicy,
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
import { getEditorDocumentValue } from './document-revisions';
import {
  EDITOR_STRUCTURE_FIELDS,
  type EditorRecordIssue,
  readDocumentRecord,
  rejectEditorRecord,
} from './document-shape';
import { withTransactionSpecDraftRead } from './draft-selection';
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
import { freezeMap as freezeImmutableMap } from './freeze-collections';
import { runEditorObserver } from './lifecycle-error';
import { hasOpenDraft } from './owner-store';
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
  type FoldedPluginMember,
  getFoldedPluginMembers,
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
  setFoldedRegisteredMember,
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
  createEditorSchemaContract,
  type CompiledEditorSchema,
  type EditorSchemaContract,
  revalidateCustomSchemaValues,
  type SchemaSides,
} from './schema-compiler';
import { registerSchemaContribution } from './schema-contribution-registry';
import { EditorSchemaValidationError } from './schema-validation';
import { activateStateField } from './state-field-runtime';
import { getLiveSelection } from './state-live-queries';
import { loadOpenedRecords } from './state-snapshots';
import { readEditorSyncPolicy } from './sync-runtime';
import { stagePluginCandidate } from './transaction-commit-phases';
import { runTrustedUpdate } from './transaction-runner';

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

const createCommitListener =
  <TEditor extends Editor>(
    onCommit: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['commit']
    >,
    pluginName: string,
    boundEditor: TEditor | null
  ): PluginCommitListener<TEditor> =>
  (commit, activeEditor) => {
    const editor = boundEditor ?? activeEditor;
    if (!editor) return;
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
  };

const createContextObserverListener =
  <TEditor extends Editor, TContext extends object>(
    kind: 'node-change-listener' | 'text-change-listener',
    listener: (context: TContext & { editor: TEditor }) => void,
    pluginName: string,
    boundEditor: TEditor | null
  ) =>
  (context: TContext, activeEditor?: TEditor) => {
    const editor = boundEditor ?? activeEditor;
    if (!editor) return;
    runEditorObserver(
      editor,
      kind,
      () => listener({ ...context, editor }),
      pluginName
    );
  };

const createTransactionChangeListener =
  <TEditor extends Editor>(
    onTransactionChange: NonNullable<
      NonNullable<PluginDefinitionInput<TEditor>['on']>['transactionChange']
    >,
    boundEditor: TEditor | null
  ): EditorTransactionChangeHandler<TEditor> =>
  (context) =>
    onTransactionChange(
      boundEditor ? { ...context, editor: boundEditor } : context
    );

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

const SHARED_COMMAND_CONTEXT: PluginCommandContext<any> = Object.freeze({
  around: (command, handler) =>
    createCommandRegistration(command, 'around', handler),
  handle: (command, handler) =>
    createCommandRegistration(command, 'handle', handler),
});

const SHARED_READ_CONTEXT: PluginReadContext<any> = Object.freeze({
  around: (read, handler) => createReadRegistration(read, handler),
});

const EMPTY_FROZEN_DESCRIPTOR_SET = Object.freeze(new Set<PluginReference>());

const registerPluginSlots = <TEditor extends Editor>(
  boundEditor: TEditor | null,
  plugin: PluginRuntimeDefinition,
  registry: PluginRegistry<TEditor>
) => {
  const cleanups: Array<() => void> = [];
  const registerSlots = (
    owner: PluginRuntimeDefinition,
    slots: PluginDefinitionInput<TEditor>
  ) => {
    assertNoUnsupportedSlots(owner);

    for (const registration of slots.commands?.(
      SHARED_COMMAND_CONTEXT as unknown as PluginCommandContext<TEditor>
    ) ?? []) {
      cleanups.push(
        registerCommandInRegistry(registry.commands, registration, owner.name)
      );
    }

    for (const registration of slots.readMiddleware?.(
      SHARED_READ_CONTEXT as unknown as PluginReadContext<TEditor>
    ) ?? []) {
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
            owner,
            sourceIndex,
            value: getPluginContributionValue(contribution),
          })
        )
      );
    }

    for (const field of slots.stateFields ?? []) {
      cleanups.push(
        registerStateFieldDescriptorInRegistry(registry, owner.name, field)
      );
    }

    for (const type of slots.effectTypes ?? []) {
      cleanups.push(registerEffectTypeInRegistry(registry, owner.name, type));
    }

    if (slots.schema) {
      if (typeof slots.schema === 'function') {
        throw new Error(
          `Editor plugin "${owner.name}" schema factory was not normalized.`
        );
      }
      cleanups.push(
        registerSchemaContribution(
          registry.schemaContributions,
          owner.name,
          slots.schema
        )
      );
    }

    for (const [index, correction] of (slots.corrections ?? []).entries()) {
      cleanups.push(
        registerCorrectionInRegistry(
          registry,
          getPluginSlotId(owner.name, `corrections.${index}`),
          correction
        )
      );
    }

    if (slots.on?.commit) {
      cleanups.push(
        registerCommitListenerInRegistry(
          registry,
          createCommitListener(slots.on.commit, owner.name, boundEditor)
        )
      );
    }

    if (slots.on?.nodeChange) {
      cleanups.push(
        registerNodeChangeListenerInRegistry(
          registry,
          createContextObserverListener(
            'node-change-listener',
            slots.on.nodeChange,
            owner.name,
            boundEditor
          ) as PluginNodeChangeListener<TEditor>
        )
      );
    }

    if (slots.on?.textChange) {
      cleanups.push(
        registerTextChangeListenerInRegistry(
          registry,
          createContextObserverListener(
            'text-change-listener',
            slots.on.textChange,
            owner.name,
            boundEditor
          ) as PluginTextChangeListener<TEditor>
        )
      );
    }

    if (slots.on?.transactionChange) {
      cleanups.push(
        registerTransactionChangeListenerInRegistry(
          registry,
          createTransactionChangeListener(
            slots.on.transactionChange,
            boundEditor
          )
        )
      );
    }

    if (slots.read) {
      cleanups.push(
        registerStateGroupInRegistry(
          registry,
          owner.name,
          owner.name,
          createReadGroupFactory(slots.read)
        )
      );
    }

    if (slots.update) {
      cleanups.push(
        registerTxGroupInRegistry(
          registry,
          owner.name,
          owner.name,
          createTxGroupFactory(slots.update)
        )
      );
    }
  };

  try {
    const foldedMembers = getFoldedPluginMembers(plugin);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        registerSlots(
          member.definition,
          member.definition as unknown as PluginDefinitionInput<TEditor>
        );
      }
    }
    registerSlots(plugin, plugin as unknown as PluginDefinitionInput<TEditor>);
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
    unknownRecords?: EditorCreateUnknownRecordsPolicy;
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
const EMPTY_BLUEPRINT_PLUGINS = new Map<
  never,
  never
>() as unknown as PluginRegistry<any>['plugins'];
const EMPTY_BLUEPRINT_PLUGINS_BY_DESCRIPTOR = new Map<
  never,
  never
>() as unknown as PluginRegistry<any>['pluginsByDescriptor'];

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

const getSlotBlueprintKey = (definition: PluginRuntimeDefinition): object => {
  if (getFoldedPluginMembers(definition)) return definition;
  const slots = definition as unknown as PluginDefinitionInput<any>;

  if (hasAnyNonSchemaRegistrySlots(slots)) return definition;
  if (slots.schema && typeof slots.schema === 'object') return slots.schema;

  return EMPTY_SLOT_BLUEPRINT_KEY;
};

type StaticDescriptorPartition = Readonly<{
  dependencyOrder: ReadonlyArray<PluginReference | null>;
  dynamicIndices: readonly number[];
  exactConfigured: PluginRegistry<any> | null;
  exactMerged: PluginRegistry<any> | null;
  plugins: ReadonlyMap<string, ReturnType<typeof getRegisteredPlugin>>;
  pluginsByDescriptor: ReadonlyMap<
    PluginReference,
    ReturnType<typeof getRegisteredPlugin>
  >;
  slotChecks: ReadonlyArray<Readonly<{
    descriptor: PluginReference;
    sources: readonly PluginReference[];
  }> | null>;
}>;

type FirstSlotWeakRef = Readonly<{
  descriptor: WeakRef<PluginReference>;
  sources: ReadonlyArray<WeakRef<PluginReference>>;
}>;

type InitialRegistryBlueprint = {
  configuredBase: PluginRegistry<any>;
  declarativeSchemaChanged: boolean;
  firstSlotRefs: ReadonlyArray<FirstSlotWeakRef | null> | null;
  mergedBase: PluginRegistry<any>;
  partition: StaticDescriptorPartition | null;
};

type WeakTrieNode<TValue> = {
  children?: WeakMap<object, WeakTrieNode<TValue>>;
  value?: TValue;
};

const stepWeakTrie = <TValue>(
  node: WeakTrieNode<TValue>,
  key: object
): WeakTrieNode<TValue> => {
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

  return next;
};

const collectFoldedMemberRequiredBy = (
  nextRecords: ReadonlyMap<string, PluginRecord>,
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null
):
  | ReadonlyMap<FoldedPluginMember, ReadonlySet<PluginReference>>
  | undefined => {
  let memberByRef: Map<PluginReference, FoldedPluginMember> | undefined;

  for (const record of nextRecords.values()) {
    const foldedMembers = getFoldedPluginMembers(record.definition);

    if (!foldedMembers) continue;
    memberByRef ??= new Map();
    for (const member of foldedMembers) {
      memberByRef.set(member.descriptor, member);
      for (const source of member.sources) {
        memberByRef.set(source, member);
      }
    }
  }

  if (!memberByRef) return undefined;

  const requiredBy = new Map<FoldedPluginMember, Set<PluginReference>>();
  const recordDep = (
    ownerDescriptor: PluginReference,
    dependency: PluginReference
  ) => {
    const target = resolveAliasedPluginLookup(
      memberByRef,
      dependency,
      descriptorAliases
    );

    if (!target || target.descriptor === ownerDescriptor) return;
    let owners = requiredBy.get(target);

    if (!owners) {
      owners = new Set();
      requiredBy.set(target, owners);
    }
    owners.add(ownerDescriptor);
  };

  for (const record of nextRecords.values()) {
    const foldedMembers = getFoldedPluginMembers(record.definition);

    if (foldedMembers) {
      for (const member of foldedMembers) {
        for (const dep of member.definition.dependencies ?? []) {
          recordDep(member.descriptor, dep);
        }
      }
    } else {
      for (const dep of record.definition.dependencies ?? []) {
        recordDep(record.descriptor, dep);
      }
    }
  }

  const frozen = new Map<FoldedPluginMember, ReadonlySet<PluginReference>>();

  for (const [member, owners] of requiredBy) {
    frozen.set(member, Object.freeze(owners));
  }

  return frozen;
};

const registerPluginDescriptor = (
  record: PluginRecord,
  nextRecords: ReadonlyMap<string, PluginRecord>,
  plugins: Map<string, ReturnType<typeof getRegisteredPlugin>>,
  pluginsByDescriptor: Map<
    PluginReference,
    ReturnType<typeof getRegisteredPlugin>
  >,
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null,
  foldedMemberRequiredBy?: ReadonlyMap<
    FoldedPluginMember,
    ReadonlySet<PluginReference>
  >
) => {
  const registerReferenceFor = (
    target: ReturnType<typeof getRegisteredPlugin>,
    reference: PluginReference
  ) => {
    const known = pluginsByDescriptor.get(reference);

    if (known && known.descriptor !== target.descriptor) {
      throw new Error(
        `Editor plugin source reference "${reference.name}" resolves to multiple installed descriptors.`
      );
    }
    pluginsByDescriptor.set(reference, target);
  };

  const foldedMembers = getFoldedPluginMembers(record.definition);

  if (foldedMembers) {
    for (const member of foldedMembers) {
      const memberRegistered = Object.freeze({
        conflicts: Object.freeze([...(member.definition.conflicts ?? [])]),
        dependencies: Object.freeze([
          ...(member.definition.dependencies ?? []),
        ]),
        descriptor: member.descriptor,
        name: member.descriptor.name,
        order: record.order,
        requiredBy:
          foldedMemberRequiredBy?.get(member) ?? EMPTY_FROZEN_DESCRIPTOR_SET,
      }) as ReturnType<typeof getRegisteredPlugin>;

      setFoldedRegisteredMember(memberRegistered, member);
      plugins.set(member.descriptor.name, memberRegistered);
      registerReferenceFor(memberRegistered, member.descriptor);
      for (const source of member.sources) {
        registerReferenceFor(memberRegistered, source);
      }
    }

    return;
  }

  const registered = getRegisteredPlugin(
    record,
    nextRecords,
    descriptorAliases
  );

  plugins.set(record.descriptor.name, registered);
  registerReferenceFor(registered, record.descriptor);
  for (const source of record.sources) registerReferenceFor(registered, source);
};

const registerOrderedPluginDescriptors = (
  orderedRecords: readonly PluginRecord[],
  nextRecords: ReadonlyMap<string, PluginRecord>,
  plugins: Map<string, ReturnType<typeof getRegisteredPlugin>>,
  pluginsByDescriptor: Map<
    PluginReference,
    ReturnType<typeof getRegisteredPlugin>
  >,
  dependencyOrder: PluginReference[],
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null,
  onRecord?: (record: PluginRecord) => void
) => {
  const foldedMemberRequiredBy = collectFoldedMemberRequiredBy(
    nextRecords,
    descriptorAliases
  );

  for (const record of orderedRecords) {
    registerPluginDescriptor(
      record,
      nextRecords,
      plugins,
      pluginsByDescriptor,
      descriptorAliases,
      foldedMemberRequiredBy
    );
    dependencyOrder.push(record.descriptor);
    onRecord?.(record);
  }
};

const buildStaticDescriptorPartition = (
  blueprint: InitialRegistryBlueprint,
  orderedRecords: readonly PluginRecord[],
  nextRecords: ReadonlyMap<string, PluginRecord>,
  descriptorAliases?: ReadonlyMap<PluginReference, PluginReference> | null
): StaticDescriptorPartition | null => {
  const { firstSlotRefs } = blueprint;

  if (!firstSlotRefs || firstSlotRefs.length !== orderedRecords.length) {
    return null;
  }

  const count = orderedRecords.length;
  const staticMask = new Array<boolean>(count);
  const indexByName = new Map<string, number>();

  for (let i = 0; i < count; i += 1) {
    const record = orderedRecords[i];
    const first = firstSlotRefs[i];

    indexByName.set(record.descriptor.name, i);
    staticMask[i] = Boolean(
      first &&
      first.descriptor.deref() === record.descriptor &&
      first.sources.length === record.sources.length &&
      first.sources.every(
        (sourceRef, sourceIndex) =>
          sourceRef.deref() === record.sources[sourceIndex]
      )
    );
  }

  for (let i = count - 1; i >= 0; i -= 1) {
    if (!staticMask[i]) continue;
    for (const ownerName of orderedRecords[i].requiredBy) {
      const ownerIndex = indexByName.get(ownerName);

      if (ownerIndex === undefined || !staticMask[ownerIndex]) {
        staticMask[i] = false;
        break;
      }
    }
  }

  const plugins = new Map<string, ReturnType<typeof getRegisteredPlugin>>();
  const pluginsByDescriptor = new Map<
    PluginReference,
    ReturnType<typeof getRegisteredPlugin>
  >();
  const dependencyOrder = new Array<PluginReference | null>(count);
  const slotChecks = new Array<Readonly<{
    descriptor: PluginReference;
    sources: readonly PluginReference[];
  }> | null>(count);
  const dynamicIndices: number[] = [];

  const foldedMemberRequiredBy = collectFoldedMemberRequiredBy(
    nextRecords,
    descriptorAliases
  );

  for (let i = 0; i < count; i += 1) {
    if (staticMask[i]) {
      const record = orderedRecords[i];

      registerPluginDescriptor(
        record,
        nextRecords,
        plugins,
        pluginsByDescriptor,
        descriptorAliases,
        foldedMemberRequiredBy
      );
      dependencyOrder[i] = record.descriptor;
      slotChecks[i] = Object.freeze({
        descriptor: record.descriptor,
        sources: Object.freeze([...record.sources]),
      });
    } else {
      dependencyOrder[i] = null;
      slotChecks[i] = null;
      dynamicIndices.push(i);
    }
  }

  let exactConfigured: PluginRegistry<any> | null = null;
  let exactMerged: PluginRegistry<any> | null = null;

  if (dynamicIndices.length === 0) {
    const frozenPlugins = freezeImmutableMap(
      plugins,
      IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
    ) as PluginRegistry<any>['plugins'];
    const frozenPluginsByDescriptor = freezeImmutableMap(
      pluginsByDescriptor,
      IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
    ) as PluginRegistry<any>['pluginsByDescriptor'];
    const frozenDependencyOrder = Object.freeze(
      dependencyOrder as PluginReference[]
    );

    exactConfigured = Object.freeze({
      ...blueprint.configuredBase,
      dependencyOrder: frozenDependencyOrder,
      plugins: frozenPlugins,
      pluginsByDescriptor: frozenPluginsByDescriptor,
    });
    exactMerged = Object.freeze({
      ...blueprint.mergedBase,
      dependencyOrder: frozenDependencyOrder,
      plugins: frozenPlugins,
      pluginsByDescriptor: frozenPluginsByDescriptor,
    });
  }

  return Object.freeze({
    dependencyOrder,
    dynamicIndices: Object.freeze(dynamicIndices),
    exactConfigured,
    exactMerged,
    plugins,
    pluginsByDescriptor,
    slotChecks: Object.freeze(slotChecks),
  });
};

const matchesStaticDescriptorPartition = (
  partition: StaticDescriptorPartition,
  orderedRecords: readonly PluginRecord[]
): boolean => {
  if (partition.slotChecks.length !== orderedRecords.length) return false;

  for (let i = 0; i < orderedRecords.length; i += 1) {
    const check = partition.slotChecks[i];

    if (!check) continue;
    const record = orderedRecords[i];

    if (
      check.descriptor !== record.descriptor ||
      !sameRefList(record.sources, check.sources)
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
  const descriptorAliases = getPluginDescriptorAliases(editor);
  const canUseInitialBlueprint =
    previousRecords.size === 0 &&
    previousRegistry.configurationRevision === 0 &&
    previousCurrentRegistry.schemaContributions.records.size === 0 &&
    orderedRecords.length > 0 &&
    orderedRecords.every((record) => record.editor === editor);

  const matchedBlueprint = canUseInitialBlueprint
    ? preMatchedBlueprint
    : undefined;

  let candidate: PluginRegistry<TEditor>;
  let mergedCandidate: PluginRegistry<TEditor>;
  let declarativeSchemaChanged: boolean;

  if (matchedBlueprint) {
    revalidateCustomSchemaValues(
      matchedBlueprint.mergedBase.schemaContributions.compiled.customValueChecks
    );
    const mint =
      previousCurrentRegistry.schemaContributions.compiled?.elementIdMint ??
      createElementIdMint();
    const compiled = Object.freeze({
      ...matchedBlueprint.mergedBase.schemaContributions.compiled,
      elementIdMint: mint,
      reservedElementId: createReservedElementIdProperty(mint),
    });
    const schemaContributions = Object.freeze({
      ...matchedBlueprint.mergedBase.schemaContributions,
      compiled,
    });

    if (!matchedBlueprint.partition && matchedBlueprint.firstSlotRefs) {
      matchedBlueprint.partition = buildStaticDescriptorPartition(
        matchedBlueprint,
        orderedRecords,
        nextRecords,
        descriptorAliases
      );
      matchedBlueprint.firstSlotRefs = null;
    }

    const { partition } = matchedBlueprint;
    const partitionMatched = Boolean(
      partition && matchesStaticDescriptorPartition(partition, orderedRecords)
    );

    if (
      partitionMatched &&
      partition?.exactConfigured &&
      partition.exactMerged
    ) {
      candidate = partition.exactConfigured as PluginRegistry<TEditor>;
      mergedCandidate = Object.freeze({
        ...partition.exactMerged,
        schemaContributions,
      });
    } else {
      let plugins: Map<string, ReturnType<typeof getRegisteredPlugin>>;
      let pluginsByDescriptor: Map<
        PluginReference,
        ReturnType<typeof getRegisteredPlugin>
      >;
      let dependencyOrder: PluginReference[];

      if (partitionMatched && partition) {
        plugins = new Map(partition.plugins);
        pluginsByDescriptor = new Map(partition.pluginsByDescriptor);
        dependencyOrder =
          partition.dependencyOrder.slice() as PluginReference[];
        const foldedMemberRequiredBy = collectFoldedMemberRequiredBy(
          nextRecords,
          descriptorAliases
        );

        for (const index of partition.dynamicIndices) {
          const record = orderedRecords[index];

          registerPluginDescriptor(
            record,
            nextRecords,
            plugins,
            pluginsByDescriptor,
            descriptorAliases,
            foldedMemberRequiredBy
          );
          dependencyOrder[index] = record.descriptor;
        }
      } else {
        plugins = new Map();
        pluginsByDescriptor = new Map();
        dependencyOrder = [];
        registerOrderedPluginDescriptors(
          orderedRecords,
          nextRecords,
          plugins,
          pluginsByDescriptor,
          dependencyOrder,
          descriptorAliases
        );
      }

      const frozenPlugins = freezeImmutableMap(
        plugins,
        IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
      ) as PluginRegistry<TEditor>['plugins'];
      const frozenPluginsByDescriptor = freezeImmutableMap(
        pluginsByDescriptor,
        IMMUTABLE_BLUEPRINT_REGISTRY_MESSAGE
      ) as PluginRegistry<TEditor>['pluginsByDescriptor'];
      const frozenDependencyOrder = Object.freeze(dependencyOrder);

      candidate = Object.freeze({
        ...matchedBlueprint.configuredBase,
        dependencyOrder: frozenDependencyOrder,
        plugins: frozenPlugins,
        pluginsByDescriptor: frozenPluginsByDescriptor,
      });
      mergedCandidate = Object.freeze({
        ...matchedBlueprint.mergedBase,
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
      registerOrderedPluginDescriptors(
        orderedRecords,
        nextRecords,
        registry.plugins,
        registry.pluginsByDescriptor,
        dependencyOrder,
        descriptorAliases,
        (record) => {
          cleanups.push(
            ...registerPluginSlots(
              canUseInitialBlueprint ? null : (record.editor as TEditor),
              record.definition,
              registry
            )
          );
        }
      );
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
    declarativeSchemaChanged =
      mergedCandidate.schemaRevision !== previousCurrentRegistry.schemaRevision;
    registry.schemaRevision = mergedCandidate.schemaRevision;
    candidate = finalizePluginRegistry(registry);

    if (canUseInitialBlueprint && onNewBlueprint) {
      const stripDescriptors = (
        reg: PluginRegistry<TEditor>
      ): PluginRegistry<TEditor> =>
        Object.freeze({
          ...reg,
          dependencyOrder: EMPTY_BLUEPRINT_ARRAY,
          plugins: EMPTY_BLUEPRINT_PLUGINS,
          pluginsByDescriptor: EMPTY_BLUEPRINT_PLUGINS_BY_DESCRIPTOR,
        });
      const blueprintMerged = stripDescriptors(mergedCandidate);

      onNewBlueprint({
        configuredBase: stripDescriptors(candidate),
        declarativeSchemaChanged,
        firstSlotRefs: orderedRecords.map((record) =>
          getSlotBlueprintKey(record.definition) !== record.definition
            ? null
            : Object.freeze({
                descriptor: new WeakRef(record.descriptor),
                sources: Object.freeze(
                  record.sources.map((source) => new WeakRef(source))
                ),
              })
        ),
        mergedBase: Object.freeze({
          ...blueprintMerged,
          schemaContributions: Object.freeze({
            ...blueprintMerged.schemaContributions,
            compiled: Object.freeze({
              ...blueprintMerged.schemaContributions.compiled,
            }),
          }),
        }),
        partition: null,
      });
    }
  }

  const candidateApis = new Map<PluginReference, PluginApiMap>();
  const candidateApiValues = new Map<string, unknown>();
  const ownerForCandidate = getEditorRuntimeOwner(editor);

  CANDIDATE_PLUGIN_APIS.set(ownerForCandidate, candidateApis);
  CANDIDATE_PLUGIN_API_VALUES.set(ownerForCandidate, candidateApiValues);

  let defaultApiContext:
    | ReturnType<typeof createPluginApiFactoryContext<TEditor>>
    | undefined;

  try {
    for (const record of orderedRecords) {
      const api =
        record.definition.api === undefined
          ? (record.api ?? {})
          : resolvePluginApi(
              record.definition,
              record.editor === editor
                ? (defaultApiContext ??= createPluginApiFactoryContext(
                    editor,
                    mergedCandidate
                  ))
                : createPluginApiFactoryContext(
                    record.editor as TEditor,
                    mergedCandidate
                  )
            );

      if (record.definition.api !== undefined) {
        resolvedApis.set(record.descriptor.name, api);
      }
      candidateApis.set(record.descriptor, api);
      for (const source of record.sources) candidateApis.set(source, api);
      const foldedMembers = getFoldedPluginMembers(record.definition);

      if (foldedMembers) {
        for (const member of foldedMembers) {
          candidateApis.set(member.descriptor, api);
          for (const source of member.sources) {
            candidateApis.set(source, api);
          }
        }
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
        loadOpenedRecords(
          editor,
          mergedCandidate.schemaContributions.compiled,
          options.unknownRecords
        );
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
      candidateApis,
      candidateApiValues,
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
    loadOpenedRecords(editor, schema, options.unknownRecords);
    const loaded = getEditorDocumentValue(editor);

    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);

    editorSchema.assertDocument(
      loaded,
      options.unknownRecords === 'reject'
        ? { unknownRecords: 'reject' }
        : undefined
    );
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
  let builtCandidateApis!: Map<PluginReference, PluginApiMap>;
  let builtCandidateApiValues!: Map<string, unknown>;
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

    builtCandidateApis = built.candidateApis;
    builtCandidateApiValues = built.candidateApiValues;
    candidate = built.configured;
    mergedCandidate = built.merged;
    candidateDocumentChange = built.documentChange;
    candidatePreparedDocument = built.preparedDocument;
    const getNextSchema = built.getSchema;

    validateCandidateDocument = (value) => {
      const nextSchema: ReturnType<typeof getNextSchema> = getNextSchema();

      nextSchema.assertDocument(
        value,
        options.unknownRecords === 'reject'
          ? { unknownRecords: 'reject' }
          : undefined
      );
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
  let candidateApis = builtCandidateApis;
  let candidateApiValues = builtCandidateApiValues;

  if (previousRecords.size > 0) {
    candidateApis = new Map<PluginReference, PluginApiMap>();
    candidateApiValues = new Map<string, unknown>();

    for (const record of nextRecords.values()) {
      const api =
        record.definition.api === undefined
          ? (record.api ?? {})
          : (resolvedApis.get(record.descriptor.name) ?? {});

      candidateApis.set(record.descriptor, api);
      for (const source of record.sources) candidateApis.set(source, api);
      const foldedMembers = getFoldedPluginMembers(record.definition);

      if (foldedMembers) {
        for (const member of foldedMembers) {
          candidateApis.set(member.descriptor, api);
          for (const source of member.sources) {
            candidateApis.set(source, api);
          }
        }
      }
      for (const key of Object.keys(api)) {
        if (!candidateApiValues.has(key)) {
          candidateApiValues.set(key, api[key]);
        }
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
          const foldedMembers = getFoldedPluginMembers(record.definition);

          if (foldedMembers) {
            for (const member of foldedMembers) {
              for (const field of member.definition.stateFields ?? []) {
                const rollback = activateStateField(editor, field);

                appliedDraftFieldDisposals.push(rollback);
              }
            }
          }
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

const EMPTY_PLUGIN_RECORDS: readonly PluginRecord[] = Object.freeze([]);

type InitialScopedEntriesStructuralTemplate = Readonly<{
  entryIndex: number;
  explicit: boolean;
  name: string;
  order: number;
  requiredBy: ReadonlySet<string>;
  slotOwners: ReadonlySet<string>;
  staticTemplate?: InitialScopedRecordTemplate;
}>;

type InitialPublicationPlan = {
  readonly aliasedDependencies: ReadonlyArray<
    readonly [PluginReference, PluginReference]
  >;
  readonly allConflictRefs: ReadonlySet<PluginReference>;
  blueprint?: InitialRegistryBlueprint;
  readonly entryChecks: ReadonlyArray<
    Readonly<{
      conflicts: readonly PluginReference[];
      dependencies: readonly PluginReference[];
      name: string;
      requiredRefs: readonly PluginReference[];
      sourcesLength: number;
    }>
  >;
  readonly nextOrder: number;
  readonly orderedTemplates: readonly InitialScopedEntriesStructuralTemplate[];
  readonly staticDescriptors: ReadonlySet<PluginReference>;
};

const INITIAL_PUBLICATION_TRIE_ROOT: WeakTrieNode<InitialPublicationPlan> = {};

const sameRefList = (
  left: readonly PluginReference[] | undefined,
  right: readonly PluginReference[]
): boolean => {
  const list = left ?? [];

  if (list.length !== right.length) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] !== right[i]) return false;
  }

  return true;
};

const hasAnyRefInSet = (
  set: ReadonlySet<PluginReference>,
  entry: InternalCompiledPluginPublicationEntry
): boolean =>
  set.size > 0 &&
  (set.has(entry.descriptor) ||
    entry.sources.some((source) => set.has(source)));

const matchesStructuralScopedEntriesPlan = (
  plan: InitialPublicationPlan,
  compiledEntries: readonly InternalCompiledPluginPublicationEntry[],
  descriptorAliases: ReadonlyMap<PluginReference, PluginReference> | null
): boolean => {
  if (plan.entryChecks.length !== compiledEntries.length) return false;
  if (
    plan.aliasedDependencies.length > 0 &&
    (!descriptorAliases ||
      !plan.aliasedDependencies.every(
        ([dep, target]) => descriptorAliases.get(dep) === target
      ))
  ) {
    return false;
  }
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
      getPluginCompartmentInput(entry.descriptor) !== undefined ||
      hasAnyRefInSet(allConflictRefs, entry) ||
      hasAnyRefInSet(staticDescriptors, entry) ||
      !sameRefList(entry.definition.dependencies, check.dependencies) ||
      !sameRefList(entry.definition.conflicts, check.conflicts)
    ) {
      return false;
    }

    if (check.requiredRefs.length > 0) {
      const lookupRefs = getPluginLookupReferences(entry);

      for (const required of check.requiredRefs) {
        if (!lookupRefs.includes(required)) {
          return false;
        }
      }
    }
  }

  return true;
};

const createCachedInitialRecord = (
  editor: Editor,
  template: InitialScopedRecordTemplate
): PluginRecord => ({
  activation: null,
  api: null,
  createPortal: template.createPortal,
  definition: template.definition,
  descriptor: template.descriptor,
  editor,
  explicit: template.explicit,
  order: template.order,
  requiredBy: template.requiredBy,
  slotOwners: template.slotOwners,
  sources: template.sources,
  stamp: allocatePluginRecordStamp(),
});

const prepareCachedInitialPlan = <TEditor extends Editor>(
  configurationEditor: TEditor,
  state: PluginState,
  previousRegistry: PluginRegistry<TEditor>,
  previousRecords: Map<string, PluginRecord>,
  plan: InitialPublicationPlan,
  installedRecords: readonly PluginRecord[],
  options: PluginPublicationOptions
): PreparedPluginPublication => {
  const nextRecords = new Map<string, PluginRecord>();

  for (const record of installedRecords) {
    nextRecords.set(record.descriptor.name, record);
  }

  return prepareRecordPublication(
    configurationEditor,
    state,
    previousRegistry,
    previousRecords,
    nextRecords,
    plan.nextOrder,
    installedRecords,
    EMPTY_PLUGIN_RECORDS,
    options,
    installedRecords,
    plan.blueprint,
    (created) => {
      plan.blueprint = created;
    }
  );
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
  const compiledEntries = entries.map((entry) =>
    'descriptor' in entry
      ? entry
      : getDefined(createAuthoredPluginInput(entry.plugin, entry.editor))
  );

  let publicationTrieNode: WeakTrieNode<InitialPublicationPlan> | undefined;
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
    let node = stepWeakTrie(
      INITIAL_PUBLICATION_TRIE_ROOT,
      getBasePluginRegistryShapeKey(configurationEditor)
    );

    for (const compiledEntry of compiledEntries) {
      node = stepWeakTrie(node, getSlotBlueprintKey(compiledEntry.definition));
    }
    publicationTrieNode = node;

    const structuralPlan = node.value;

    if (
      structuralPlan &&
      matchesStructuralScopedEntriesPlan(
        structuralPlan,
        compiledEntries,
        descriptorAliases
      )
    ) {
      return prepareCachedInitialPlan(
        configurationEditor,
        state,
        previousRegistry,
        previousRecords,
        structuralPlan,
        structuralPlan.orderedTemplates.map((template) => {
          if (template.staticTemplate) {
            return createCachedInitialRecord(
              configurationEditor,
              template.staticTemplate
            );
          }
          const entry = getDefined(compiledEntries[template.entryIndex]);

          return createCachedInitialRecord(configurationEditor, {
            createPortal: entry.createPortal,
            definition: entry.definition,
            descriptor: entry.descriptor,
            explicit: template.explicit,
            name: template.name,
            order: template.order,
            requiredBy: template.requiredBy,
            slotOwners: template.slotOwners,
            sources: entry.sources,
          });
        }),
        options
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

  let previousFoldedByName: Map<string, FoldedPluginMember> | undefined;

  if (previousRecords.size > 0) {
    for (const record of previousRecords.values()) {
      const foldedMembers = getFoldedPluginMembers(record.definition);

      if (!foldedMembers) continue;
      previousFoldedByName ??= new Map();
      for (const member of foldedMembers) {
        previousFoldedByName.set(member.descriptor.name, member);
      }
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

    const previousFolded = !previous
      ? previousFoldedByName?.get(descriptor.name)
      : undefined;

    if (previousFolded) {
      if (previousFolded.descriptor !== descriptor) {
        throw new Error(
          `Editor plugin "${descriptor.name}" has multiple descriptor identities in the same configuration.`
        );
      }

      return [];
    }

    if (
      !options.initialPublication &&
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
    publicationTrieNode !== undefined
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

  if (
    orderedForCache &&
    orderedForCache.length === installedRecords.length &&
    publicationTrieNode
  ) {
    const aliasedDependencies: Array<
      readonly [PluginReference, PluginReference]
    > = [];

    for (const record of orderedForCache) {
      for (const dependency of record.definition.dependencies ?? []) {
        if (!nextRecordsByReference.has(dependency) && descriptorAliases) {
          const target = descriptorAliases.get(dependency);

          if (target) {
            aliasedDependencies.push(Object.freeze([dependency, target]));
          }
        }
      }
    }

    const seenExplicitNames = new Set<string>();
    const indexByDescriptor = new Map<PluginReference, number>();
    let allDirect = true;

    for (let i = 0; i < compiledEntries.length; i += 1) {
      const { descriptor } = compiledEntries[i];

      if (seenExplicitNames.has(descriptor.name)) {
        allDirect = false;
        break;
      }
      seenExplicitNames.add(descriptor.name);
      indexByDescriptor.set(descriptor, i);
    }

    const mappedTemplates: InitialScopedEntriesStructuralTemplate[] = [];
    const staticDescriptors = new Set<PluginReference>();

    if (allDirect) {
      for (const record of orderedForCache) {
        const entryIndex = indexByDescriptor.get(record.descriptor);
        const isStatic =
          entryIndex === undefined &&
          !seenExplicitNames.has(record.descriptor.name) &&
          getPluginCompartmentOwner(record.descriptor) === undefined &&
          getPluginCompartmentInput(record.descriptor) === undefined;

        if (entryIndex === undefined && !isStatic) {
          allDirect = false;
          break;
        }
        if (isStatic) staticDescriptors.add(record.descriptor);
        mappedTemplates.push(
          Object.freeze({
            entryIndex: entryIndex ?? -1,
            explicit: record.explicit,
            name: record.descriptor.name,
            order: record.order,
            requiredBy: record.requiredBy,
            slotOwners: record.slotOwners,
            ...(isStatic
              ? {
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
                }
              : {}),
          })
        );
      }
    }

    if (allDirect) {
      const allConflictRefs = new Set<PluginReference>();
      const requiredRefsByEntry = compiledEntries.map(
        () => new Set<PluginReference>()
      );
      const entryIndexByRef = new Map<PluginReference, number>();

      compiledEntries.forEach((entry, i) => {
        for (const reference of getPluginLookupReferences(entry)) {
          entryIndexByRef.set(reference, i);
        }
      });

      for (const record of orderedForCache) {
        for (const conflict of record.definition.conflicts ?? []) {
          allConflictRefs.add(conflict);
        }
        for (const dep of record.definition.dependencies ?? []) {
          const targetIndex = entryIndexByRef.get(dep);

          if (targetIndex !== undefined) {
            requiredRefsByEntry[targetIndex].add(dep);
          }
        }
      }

      publicationTrieNode.value = {
        aliasedDependencies: Object.freeze(aliasedDependencies),
        allConflictRefs,
        blueprint: createdBlueprint,
        entryChecks: Object.freeze(
          compiledEntries.map((entry, index) =>
            Object.freeze({
              conflicts: Object.freeze([...(entry.definition.conflicts ?? [])]),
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
      };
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
  validateDocument = true,
  unknownRecords?: EditorCreateUnknownRecordsPolicy
): PreparedPluginPublication =>
  prepareScopedPluginPublication(
    editor,
    normalizePluginInput(input).map((plugin) =>
      getDefined(createAuthoredPluginInput(plugin))
    ),
    {
      initialPublication: true,
      initializeDocument,
      ...(unknownRecords !== undefined ? { unknownRecords } : {}),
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
