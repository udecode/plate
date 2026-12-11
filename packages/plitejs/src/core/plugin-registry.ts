import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCorrection,
  EditorEffectType,
  PluginPoint,
  PluginReference,
  EditorNodeChangeContext,
  EditorNodeChangeHandler,
  EditorStateView,
  EditorStateField,
  EditorTextChangeContext,
  EditorTextChangeHandler,
  EditorTransactionChangeHandler,
  EditorUpdateContext,
  EditorUpdateTransaction,
  PluginsOf,
  RegisteredPlugin,
  ValueOf,
} from '../interfaces/editor';
import { isDocumentView } from './document-view-read';
import { assertEditorNotDestroyed } from './editor-lifetime';
import {
  getEditorRuntimeOwner,
  setEditorTxInterestBit,
  TX_INTEREST,
} from './editor-runtime';
import {
  freezeMap as freezeImmutableMap,
  freezeSet as freezeImmutableSet,
} from './freeze-collections';
import { profileCoreDuration } from './profiling';
import type { CompiledEditorSchema } from './schema-compiler';
import {
  createSchemaContributionRegistry,
  finalizeSchemaContributionRegistry,
  mergeSchemaContributionRegistries,
  type EditorSchemaContributionRegistry,
} from './schema-contribution-registry';
import {
  isDefinedStateField,
  isStateFieldEffect,
  peekEffectTypeRuntime,
} from './state-handles';
import { isProposeOnlyEditor } from './view-presentation';

export { isDefinedStateField, isStateFieldEffect };

export type EditorStateGroupFactory<TEditor extends Editor> = (
  state: EditorStateView<ValueOf<TEditor>, PluginsOf<TEditor>>,
  editor: TEditor
) => unknown;

export type EditorTxGroupFactory<TEditor extends Editor> = (
  tx: EditorUpdateTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>,
  editor: TEditor,
  context: EditorUpdateContext<TEditor>
) => unknown;

type EditorStateGroupRegistration<TEditor extends Editor = Editor> = Readonly<{
  pluginName: string;
  factory: EditorStateGroupFactory<TEditor>;
}>;

type EditorTxGroupRegistration<TEditor extends Editor = Editor> = Readonly<{
  pluginName: string;
  factory: EditorTxGroupFactory<TEditor>;
}>;

export type CompiledCommandPipeline = Readonly<{
  descriptor: object;
  entries: readonly unknown[];
  hasAround: boolean;
  id: string;
}>;

export type CompiledCommandRegistry = Readonly<{
  byDescriptor: ReadonlyMap<object, CompiledCommandPipeline>;
  byId: ReadonlyMap<string, object>;
  revision: number;
}>;

export type CompiledReadPipeline = Readonly<{
  descriptor: object;
  entries: readonly unknown[];
  id: string;
}>;

export type CompiledReadRegistry = Readonly<{
  byDescriptor: ReadonlyMap<object, CompiledReadPipeline>;
  byId: ReadonlyMap<string, object>;
  revision: number;
}>;

export type PluginCommitListener<TEditor extends Editor = Editor> = (
  commit: EditorCommit<ValueOf<TEditor>>,
  activeEditor?: TEditor
) => void;

export type PluginNodeChangeListener<TEditor extends Editor = Editor> = (
  context: EditorNodeChangeContext<TEditor>,
  activeEditor?: TEditor
) => void;

export type PluginTextChangeListener<TEditor extends Editor = Editor> = (
  context: EditorTextChangeContext<TEditor>,
  activeEditor?: TEditor
) => void;

export type PluginRegistry<TEditor extends Editor = Editor> = {
  commands: CompiledCommandRegistry;
  commitListeners: Set<PluginCommitListener<TEditor>>;
  configurationRevision: number;
  contributions: Map<object, PluginContributionRegistration[]>;
  dependencyOrder: readonly PluginReference[];
  effectTypes: Map<string, EditorEffectTypeRegistration>;
  plugins: Map<string, RegisteredPlugin>;
  pluginsByDescriptor: Map<PluginReference, RegisteredPlugin>;
  nodeChangeListeners: Set<PluginNodeChangeListener<TEditor>>;
  corrections: Map<string, EditorCorrection<TEditor>>;
  reads: CompiledReadRegistry;
  schemaContributions: EditorSchemaContributionRegistry;
  schemaRevision: number;
  stateGroups: Map<string, EditorStateGroupRegistration<TEditor>>;
  stateFieldIdentities: Map<string, EditorStateField<any>>;
  stateFields: Map<string, EditorStateFieldRegistration>;
  textChangeListeners: Set<PluginTextChangeListener<TEditor>>;
  transactionChangeListeners: Set<EditorTransactionChangeHandler<TEditor>>;
  txGroups: Map<string, EditorTxGroupRegistration<TEditor>>;
};

type PluginTeardownState = { destroyRequested: boolean };

type PluginRegistryStore = {
  acquiring: boolean;
  base: PluginRegistry;
  baseInitialized: boolean;
  candidate: Readonly<{
    configured: PluginRegistry;
    current: PluginRegistry;
  }> | null;
  configured: PluginRegistry;
  current: PluginRegistry;
  descriptorAliases: ReadonlyMap<PluginReference, PluginReference> | null;
  publishing: boolean;
  teardown: PluginTeardownState | null;
};

type EditorEffectTypeRegistration = Readonly<{
  pluginName: string;
  type: EditorEffectType;
}>;

type EditorStateFieldRegistration = Readonly<{
  pluginName: string;
  field: EditorStateField<any>;
}>;

export type PluginContributionRegistration = Readonly<{
  owner: object;
  sourceIndex: number;
  value: unknown;
}>;

const PLUGIN_REGISTRIES = new WeakMap<Editor, PluginRegistryStore>();

// Read groups also land on `tx`, so a read or update group with one of these
// names would replace that built-in.
const builtInTransactionMembers: Record<
  Exclude<
    Extract<keyof EditorUpdateTransaction | keyof EditorStateView, string>,
    'plugin'
  >,
  true
> = {
  anchor: true,
  annotations: true,
  blocks: true,
  break: true,
  changes: true,
  children: true,
  command: true,
  effects: true,
  fragment: true,
  getField: true,
  index: true,
  key: true,
  lastCommit: true,
  marks: true,
  nodes: true,
  persisted: true,
  plugins: true,
  points: true,
  ranges: true,
  revision: true,
  root: true,
  records: true,
  roots: true,
  runtime: true,
  schema: true,
  selection: true,
  setField: true,
  slice: true,
  tags: true,
  text: true,
  transaction: true,
  unique: true,
  value: true,
  view: true,
};

const reservedGroupNames = new Set([
  ...Object.keys(builtInTransactionMembers),
  'result',
]);

export const createPluginRegistry = <TEditor extends Editor = Editor>(
  options: Readonly<{
    configurationRevision?: number;
    schemaRevision?: number;
    stateFieldIdentities?: ReadonlyMap<string, EditorStateField<any>>;
  }> = {}
): PluginRegistry<TEditor> => ({
  commands: {
    byDescriptor: new Map(),
    byId: new Map(),
    revision: options.configurationRevision ?? 0,
  },
  commitListeners: new Set(),
  configurationRevision: options.configurationRevision ?? 0,
  contributions: new Map(),
  dependencyOrder: [],
  effectTypes: new Map(),
  plugins: new Map(),
  pluginsByDescriptor: new Map(),
  nodeChangeListeners: new Set(),
  corrections: new Map(),
  reads: {
    byDescriptor: new Map(),
    byId: new Map(),
    revision: options.configurationRevision ?? 0,
  },
  schemaContributions: createSchemaContributionRegistry(),
  schemaRevision: options.schemaRevision ?? 0,
  stateGroups: new Map(),
  stateFieldIdentities: new Map(options.stateFieldIdentities),
  stateFields: new Map(),
  textChangeListeners: new Set(),
  transactionChangeListeners: new Set(),
  txGroups: new Map(),
});

const IMMUTABLE_REGISTRY_MESSAGE =
  'Published editor plugin registries are immutable.';

const freezeMap = <TKey, TValue>(source: ReadonlyMap<TKey, TValue>) =>
  freezeImmutableMap(source, IMMUTABLE_REGISTRY_MESSAGE) as Map<TKey, TValue>;

const freezeSet = <TValue>(source: ReadonlySet<TValue>) =>
  freezeImmutableSet(source, IMMUTABLE_REGISTRY_MESSAGE) as Set<TValue>;

const freezeArrayMap = <TKey, T>(source: ReadonlyMap<TKey, readonly T[]>) => {
  if (source.size === 0) {
    return freezeMap<TKey, T[]>(source as ReadonlyMap<TKey, T[]>);
  }

  const next = new Map<TKey, T[]>();

  for (const [key, values] of source) {
    next.set(
      key,
      (Object.isFrozen(values) ? values : Object.freeze([...values])) as T[]
    );
  }

  return freezeMap(next);
};

const EMPTY_FROZEN_COMMANDS = Object.freeze({
  byDescriptor: freezeMap<object, CompiledCommandPipeline>(new Map()),
  byId: freezeMap<string, object>(new Map()),
  revision: 0,
}) as CompiledCommandRegistry;

const EMPTY_FROZEN_READS = Object.freeze({
  byDescriptor: freezeMap<object, CompiledReadPipeline>(new Map()),
  byId: freezeMap<string, object>(new Map()),
  revision: 0,
}) as CompiledReadRegistry;

const finalizeCommandRegistry = (
  registry: CompiledCommandRegistry
): CompiledCommandRegistry => {
  if (Object.isFrozen(registry)) return registry;
  if (registry.byDescriptor.size === 0 && registry.revision === 0) {
    return EMPTY_FROZEN_COMMANDS;
  }

  const byDescriptor = new Map<object, CompiledCommandPipeline>();

  for (const [descriptor, pipeline] of registry.byDescriptor) {
    byDescriptor.set(
      descriptor,
      Object.isFrozen(pipeline)
        ? pipeline
        : Object.freeze({
            ...pipeline,
            entries: Object.isFrozen(pipeline.entries)
              ? pipeline.entries
              : Object.freeze([...pipeline.entries]),
          })
    );
  }

  return Object.freeze({
    byDescriptor: freezeMap(byDescriptor),
    byId: freezeMap(registry.byId),
    revision: registry.revision,
  });
};

const finalizeReadRegistry = (
  registry: CompiledReadRegistry
): CompiledReadRegistry => {
  if (Object.isFrozen(registry)) return registry;
  if (registry.byDescriptor.size === 0 && registry.revision === 0) {
    return EMPTY_FROZEN_READS;
  }

  const byDescriptor = new Map<object, CompiledReadPipeline>();

  for (const [descriptor, pipeline] of registry.byDescriptor) {
    byDescriptor.set(
      descriptor,
      Object.isFrozen(pipeline)
        ? pipeline
        : Object.freeze({
            ...pipeline,
            entries: Object.isFrozen(pipeline.entries)
              ? pipeline.entries
              : Object.freeze([...pipeline.entries]),
          })
    );
  }

  return Object.freeze({
    byDescriptor: freezeMap(byDescriptor),
    byId: freezeMap(registry.byId),
    revision: registry.revision,
  });
};

const EMPTY_DEPENDENCY_ORDER: readonly PluginReference[] = Object.freeze([]);

/** Freeze a detached registry after all declarations have been validated. */
export const finalizePluginRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>
): PluginRegistry<TEditor> => {
  if (Object.isFrozen(registry)) return registry;

  return Object.freeze({
    ...registry,
    commands: finalizeCommandRegistry(registry.commands),
    commitListeners: freezeSet(registry.commitListeners),
    contributions: freezeArrayMap(registry.contributions),
    dependencyOrder:
      registry.dependencyOrder.length === 0
        ? EMPTY_DEPENDENCY_ORDER
        : Object.isFrozen(registry.dependencyOrder)
          ? registry.dependencyOrder
          : Object.freeze([...registry.dependencyOrder]),
    effectTypes: freezeMap(registry.effectTypes),
    plugins: freezeMap(registry.plugins),
    pluginsByDescriptor: freezeMap(registry.pluginsByDescriptor),
    nodeChangeListeners: freezeSet(registry.nodeChangeListeners),
    corrections: freezeMap(registry.corrections),
    reads: finalizeReadRegistry(registry.reads),
    schemaContributions: finalizeSchemaContributionRegistry(
      registry.schemaContributions
    ),
    stateGroups: freezeMap(registry.stateGroups),
    stateFieldIdentities: freezeMap(registry.stateFieldIdentities),
    stateFields: freezeMap(registry.stateFields),
    textChangeListeners: freezeSet(registry.textChangeListeners),
    transactionChangeListeners: freezeSet(registry.transactionChangeListeners),
    txGroups: freezeMap(registry.txGroups),
  });
};

const mergeArrayMap = <TKey, T>(
  configured: ReadonlyMap<TKey, readonly T[]>,
  base: ReadonlyMap<TKey, readonly T[]>
) => {
  if (base.size === 0) return configured as Map<TKey, T[]>;
  if (configured.size === 0) return base as Map<TKey, T[]>;

  const result = new Map<TKey, T[]>();

  for (const [key, values] of configured) {
    const baseValues = base.get(key);

    result.set(key, baseValues ? [...values, ...baseValues] : [...values]);
  }
  for (const [key, values] of base) {
    if (!configured.has(key)) {
      result.set(key, [...values]);
    }
  }

  return result;
};

const mergeMapDisjoint = <TKey, TValue>(
  configured: Map<TKey, TValue>,
  base: Map<TKey, TValue>
): Map<TKey, TValue> => {
  if (base.size === 0) return configured;
  if (configured.size === 0) return base;

  const result = new Map(configured);

  for (const [key, value] of base) {
    result.set(key, value);
  }

  return result;
};

const mergeSetUnion = <TValue>(
  configured: Set<TValue>,
  base: Set<TValue>
): Set<TValue> => {
  if (base.size === 0) return configured;
  if (configured.size === 0) return base;

  const result = new Set(configured);

  for (const value of base) {
    result.add(value);
  }

  return result;
};

const assertPluginPointIdentities = (points: Iterable<object>): void => {
  const pointsById = new Map<string, object>();

  for (const point of points) {
    const { id } = point as Readonly<{ id: string }>;
    const known = pointsById.get(id);

    if (known && known !== point) {
      throw new Error(
        `Editor plugin point id "${id}" cannot install multiple descriptor identities.`
      );
    }
    pointsById.set(id, point);
  }
};

const mergeCommandRegistries = (
  configured: CompiledCommandRegistry,
  base: CompiledCommandRegistry,
  revision: number
): CompiledCommandRegistry => {
  if (base.byDescriptor.size === 0) {
    return configured.revision === revision
      ? configured
      : {
          byDescriptor: configured.byDescriptor,
          byId: configured.byId,
          revision,
        };
  }
  if (configured.byDescriptor.size === 0) {
    return base.revision === revision
      ? base
      : {
          byDescriptor: base.byDescriptor,
          byId: base.byId,
          revision,
        };
  }

  const descriptorsById = new Map<string, object>();

  for (const descriptor of [
    ...configured.byDescriptor.keys(),
    ...base.byDescriptor.keys(),
  ]) {
    const { id } = descriptor as Readonly<{ id: string }>;
    const known = descriptorsById.get(id);

    if (known && known !== descriptor) {
      throw new Error(
        `Editor command id "${id}" cannot install multiple descriptor identities.`
      );
    }
    descriptorsById.set(id, descriptor);
  }

  const entriesByDescriptor = mergeArrayMap(
    new Map(
      [...configured.byDescriptor].map(([descriptor, pipeline]) => [
        descriptor,
        pipeline.entries,
      ])
    ),
    new Map(
      [...base.byDescriptor].map(([descriptor, pipeline]) => [
        descriptor,
        pipeline.entries,
      ])
    )
  );

  return {
    byDescriptor: new Map(
      [...entriesByDescriptor].map(([descriptor, entries]) => [
        descriptor,
        {
          descriptor,
          entries,
          hasAround: entries.some(
            (entry) => (entry as Readonly<{ kind?: string }>).kind === 'around'
          ),
          id: (descriptor as Readonly<{ id: string }>).id,
        },
      ])
    ),
    byId: descriptorsById,
    revision,
  };
};

const mergeReadRegistries = (
  configured: CompiledReadRegistry,
  base: CompiledReadRegistry,
  revision: number
): CompiledReadRegistry => {
  if (base.byDescriptor.size === 0) {
    return configured.revision === revision
      ? configured
      : {
          byDescriptor: configured.byDescriptor,
          byId: configured.byId,
          revision,
        };
  }
  if (configured.byDescriptor.size === 0) {
    return base.revision === revision
      ? base
      : {
          byDescriptor: base.byDescriptor,
          byId: base.byId,
          revision,
        };
  }

  const descriptorsById = new Map<string, object>();

  for (const descriptor of [
    ...configured.byDescriptor.keys(),
    ...base.byDescriptor.keys(),
  ]) {
    const { id } = descriptor as Readonly<{ id: string }>;
    const known = descriptorsById.get(id);

    if (known && known !== descriptor) {
      throw new Error(
        `Editor read id "${id}" cannot install multiple descriptor identities.`
      );
    }
    descriptorsById.set(id, descriptor);
  }

  const entriesByDescriptor = mergeArrayMap(
    new Map(
      [...configured.byDescriptor].map(([descriptor, pipeline]) => [
        descriptor,
        pipeline.entries,
      ])
    ),
    new Map(
      [...base.byDescriptor].map(([descriptor, pipeline]) => [
        descriptor,
        pipeline.entries,
      ])
    )
  );

  return {
    byDescriptor: new Map(
      [...entriesByDescriptor].map(([descriptor, entries]) => [
        descriptor,
        {
          descriptor,
          entries,
          id: (descriptor as Readonly<{ id: string }>).id,
        },
      ])
    ),
    byId: descriptorsById,
    revision,
  };
};

const assertNoMapConflicts = (
  kind: string,
  configured: ReadonlyMap<string, unknown>,
  base: ReadonlyMap<string, unknown>
) => {
  for (const key of configured.keys()) {
    if (base.has(key)) {
      throw new Error(
        `Configured editor ${kind} "${key}" conflicts with a built-in resource.`
      );
    }
  }
};

const mergeRegistries = (
  configured: PluginRegistry,
  base: PluginRegistry,
  previousSchemaContributions: EditorSchemaContributionRegistry | null = null,
  options: Readonly<{ incrementRevisionOnSchemaChange?: boolean }> = {}
): PluginRegistry =>
  profileCoreDuration('plugin-registry-merge', () => {
    if (configured.contributions.size > 0 && base.contributions.size > 0) {
      assertPluginPointIdentities([
        ...configured.contributions.keys(),
        ...base.contributions.keys(),
      ]);
    }
    if (configured.effectTypes.size > 0 && base.effectTypes.size > 0) {
      assertNoMapConflicts('effect', configured.effectTypes, base.effectTypes);
    }
    if (configured.stateGroups.size > 0 && base.stateGroups.size > 0) {
      assertNoMapConflicts(
        'state group',
        configured.stateGroups,
        base.stateGroups
      );
    }
    if (configured.stateFields.size > 0 && base.stateFields.size > 0) {
      assertNoMapConflicts(
        'state field',
        configured.stateFields,
        base.stateFields
      );
    }
    if (configured.txGroups.size > 0 && base.txGroups.size > 0) {
      assertNoMapConflicts(
        'transaction group',
        configured.txGroups,
        base.txGroups
      );
    }

    const stateFieldIdentities =
      base.stateFieldIdentities.size === 0
        ? configured.stateFieldIdentities
        : (() => {
            const merged = new Map(configured.stateFieldIdentities);

            base.stateFieldIdentities.forEach((field, key) => {
              const known = merged.get(key);

              if (known && known !== field) {
                throw new Error(
                  `State field "${key}" does not match the stable descriptor identity already known by this editor.`
                );
              }
              merged.set(key, field);
            });

            return merged;
          })();

    const schemaContributions = mergeSchemaContributionRegistries(
      configured.schemaContributions,
      base.schemaContributions,
      Math.max(configured.schemaRevision, base.schemaRevision),
      previousSchemaContributions,
      options
    );

    return finalizePluginRegistry({
      commands: mergeCommandRegistries(
        configured.commands,
        base.commands,
        configured.configurationRevision
      ),
      commitListeners: mergeSetUnion(
        configured.commitListeners,
        base.commitListeners
      ),
      configurationRevision: configured.configurationRevision,
      contributions: mergeArrayMap(
        configured.contributions,
        base.contributions
      ),
      dependencyOrder: configured.dependencyOrder,
      effectTypes: mergeMapDisjoint(configured.effectTypes, base.effectTypes),
      plugins: configured.plugins,
      pluginsByDescriptor: configured.pluginsByDescriptor,
      nodeChangeListeners: mergeSetUnion(
        configured.nodeChangeListeners,
        base.nodeChangeListeners
      ),
      corrections: mergeMapDisjoint(configured.corrections, base.corrections),
      reads: mergeReadRegistries(
        configured.reads,
        base.reads,
        configured.configurationRevision
      ),
      schemaContributions,
      schemaRevision: schemaContributions.compiled.revision,
      stateGroups: mergeMapDisjoint(configured.stateGroups, base.stateGroups),
      stateFieldIdentities,
      stateFields: mergeMapDisjoint(configured.stateFields, base.stateFields),
      textChangeListeners: mergeSetUnion(
        configured.textChangeListeners,
        base.textChangeListeners
      ),
      transactionChangeListeners: mergeSetUnion(
        configured.transactionChangeListeners,
        base.transactionChangeListeners
      ),
      txGroups: mergeMapDisjoint(configured.txGroups, base.txGroups),
    });
  });

let emptyFinalizedPluginRegistry: PluginRegistry | null = null;
const getEmptyFinalizedPluginRegistry = (): PluginRegistry =>
  (emptyFinalizedPluginRegistry ??= finalizePluginRegistry(
    createPluginRegistry()
  ));

const createPluginRegistryStore = (): PluginRegistryStore => {
  const empty = getEmptyFinalizedPluginRegistry();

  return {
    acquiring: false,
    base: empty,
    baseInitialized: false,
    candidate: null,
    configured: empty,
    current: empty,
    descriptorAliases: null,
    publishing: false,
    teardown: null,
  };
};

const getPluginRegistryStore = (editor: Editor) => {
  let store = PLUGIN_REGISTRIES.get(editor);

  if (!store) {
    store = createPluginRegistryStore();
    PLUGIN_REGISTRIES.set(editor, store);
  }

  return store;
};

export const isPluginPublicationActive = (editor: Editor): boolean =>
  getPluginRegistryStore(editor).publishing;

export const isPluginAcquiring = (editor: Editor): boolean =>
  getPluginRegistryStore(editor).acquiring;

export const setPluginAcquiring = (editor: Editor, acquiring: boolean) => {
  getPluginRegistryStore(editor).acquiring = acquiring;
};

export const getPluginTeardown = (editor: Editor): PluginTeardownState | null =>
  getPluginRegistryStore(editor).teardown;

export const setPluginTeardown = (
  editor: Editor,
  teardown: PluginTeardownState | null
) => {
  getPluginRegistryStore(editor).teardown = teardown;
};

export const assertCanMutatePlugins = (
  editor: Editor,
  action: 'install' | 'reconfigure' = 'install',
  options?: Readonly<{ checkOpenDraft?: () => void }>
) => {
  if (isProposeOnlyEditor(editor)) {
    throw new Error(`A propose-only view cannot ${action} plugins.`);
  }
  if (isDocumentView(editor)) {
    throw new Error(`A document view cannot ${action} plugins.`);
  }
  assertEditorNotDestroyed(editor);
  const store = getPluginRegistryStore(editor);

  if (store.teardown) {
    throw new Error(
      store.teardown.destroyRequested
        ? `Cannot ${action} plugins while destroying an editor.`
        : `Cannot ${action} plugins while releasing an editor.`
    );
  }
  if (store.acquiring) {
    throw new Error(
      `Cannot ${action} plugins while acquiring plugin resources.`
    );
  }
  options?.checkOpenDraft?.();
  if (store.publishing) {
    throw new Error(
      `Cannot ${action} plugins while publishing plugin configuration.`
    );
  }
};

export const assertPluginPublicationInactive = (editor: Editor) => {
  if (isPluginPublicationActive(editor)) {
    throw new Error(
      'editor writes cannot be started during plugin lifecycle publication'
    );
  }
};

/** @internal */
export const getRegistryContributions = <TValue>(
  registry: Pick<PluginRegistry, 'contributions'>,
  point: PluginPoint<TValue>
) =>
  Object.freeze(
    (registry.contributions.get(point) ?? []).map(
      ({ value }) => value as TValue
    )
  );

/** @internal */
export const getPluginContributions = <TValue>(
  editor: Editor,
  point: PluginPoint<TValue>
) => getRegistryContributions(getPluginRegistry(editor), point);

export const getPluginRegistry = <TEditor extends Editor>(
  editor: TEditor
): PluginRegistry<TEditor> => {
  const store = getPluginRegistryStore(editor);

  return (store.candidate?.current ?? store.current) as PluginRegistry<TEditor>;
};

export const getPluginDescriptorAliases = (
  editor: Editor
): ReadonlyMap<PluginReference, PluginReference> | null =>
  getPluginRegistryStore(editor).descriptorAliases;

export const setPluginDescriptorAliases = (
  editor: Editor,
  aliases: ReadonlyMap<PluginReference, PluginReference> | undefined
) => {
  getPluginRegistryStore(editor).descriptorAliases =
    aliases && aliases.size > 0 ? aliases : null;
};

export const resolvePluginByDescriptor = <TEditor extends Editor>(
  editor: TEditor,
  registry: PluginRegistry<TEditor>,
  plugin: PluginReference
): RegisteredPlugin | undefined => {
  const direct = registry.pluginsByDescriptor.get(plugin);

  if (direct) return direct;
  const canonical =
    getPluginRegistryStore(editor).descriptorAliases?.get(plugin);

  return canonical ? registry.pluginsByDescriptor.get(canonical) : undefined;
};

/** Canonical compiled schema for the current editor configuration. */
export const getCompiledEditorSchema = (editor: Editor): CompiledEditorSchema =>
  getPluginRegistry(editor).schemaContributions.compiled;

export const getConfiguredPluginRegistry = <TEditor extends Editor>(
  editor: TEditor
): PluginRegistry<TEditor> => {
  const store = getPluginRegistryStore(editor);

  return (store.candidate?.configured ??
    store.configured) as PluginRegistry<TEditor>;
};

/** Run read-only lifecycle work against one detached candidate registry. */
export const runWithCandidatePluginRegistry = <TEditor extends Editor, TResult>(
  editor: TEditor,
  candidate: Readonly<{
    configured: PluginRegistry<TEditor>;
    current: PluginRegistry<TEditor>;
  }>,
  fn: () => TResult
): TResult => {
  const store = getPluginRegistryStore(editor);

  if (store.publishing || store.candidate) {
    throw new Error('Editor plugin registry publication cannot re-enter.');
  }

  store.publishing = true;
  store.candidate = candidate as Readonly<{
    configured: PluginRegistry;
    current: PluginRegistry;
  }>;
  try {
    return fn();
  } finally {
    store.candidate = null;
    store.publishing = false;
  }
};

const BASE_PLUGIN_REGISTRY_SHAPE_KEYS = new WeakMap<object, object>();

export const registerBasePluginRegistryShapeKey = (
  registry: PluginRegistry,
  shapeKey: object
): void => {
  BASE_PLUGIN_REGISTRY_SHAPE_KEYS.set(registry, shapeKey);
};

export const getBasePluginRegistryShapeKey = (editor: Editor): object => {
  const { base } = getPluginRegistryStore(editor);

  return BASE_PLUGIN_REGISTRY_SHAPE_KEYS.get(base) ?? base;
};

export const validateConfiguredPluginRegistry = <TEditor extends Editor>(
  editor: TEditor,
  registry: PluginRegistry<TEditor>,
  previousSchemaContributions?: EditorSchemaContributionRegistry,
  options?: Readonly<{ incrementRevisionOnSchemaChange?: boolean }>
) =>
  mergeRegistries(
    registry as PluginRegistry,
    getPluginRegistryStore(editor).base,
    previousSchemaContributions ??
      getPluginRegistryStore(editor).current.schemaContributions,
    options
  ) as PluginRegistry<TEditor>;

const syncRegistryTxInterest = (editor: Editor, registry: PluginRegistry) => {
  const { compiled } = registry.schemaContributions;

  setEditorTxInterestBit(
    editor,
    TX_INTEREST.CORRECTIONS,
    registry.corrections.size > 0
  );
  setEditorTxInterestBit(
    editor,
    TX_INTEREST.PRESERVE_REMOTE,
    Boolean(compiled.closedLocalWrites)
  );
  setEditorTxInterestBit(
    editor,
    TX_INTEREST.RECORD_SETS,
    compiled.recordSets.size > 0
  );
};

export const initializeBasePluginRegistry = <TEditor extends Editor>(
  editor: TEditor,
  registry: PluginRegistry<TEditor>
) => {
  const store = getPluginRegistryStore(editor);

  if (!Object.isFrozen(registry)) {
    throw new Error('Editor base plugin registry must be finalized.');
  }
  if (store.baseInitialized) {
    throw new Error('Editor base plugin registry is already initialized.');
  }

  store.base = registry as PluginRegistry;
  store.baseInitialized = true;
  store.current =
    store.configured === getEmptyFinalizedPluginRegistry()
      ? (registry as PluginRegistry)
      : mergeRegistries(store.configured, store.base);
  syncRegistryTxInterest(editor, store.current);
};

export const runWithPluginPublicationGuard = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const store = getPluginRegistryStore(editor);

  if (store.publishing) {
    throw new Error('Editor plugin registry publication cannot re-enter.');
  }

  store.publishing = true;
  try {
    return fn();
  } finally {
    store.publishing = false;
  }
};

export type PublishedConfiguredPluginRegistry = Readonly<{
  finalize: (beforeFinalize?: () => void) => void;
  rollback: (beforeRollback?: () => void) => void;
}>;

export const publishConfiguredPluginRegistry = <TEditor extends Editor>(
  editor: TEditor,
  registry: PluginRegistry<TEditor>,
  afterPublish: () => void = () => {},
  mergedCurrent?: PluginRegistry<TEditor>
): PublishedConfiguredPluginRegistry => {
  const store = getPluginRegistryStore(editor);

  if (!Object.isFrozen(registry)) {
    throw new Error('Editor plugin registry candidates must be finalized.');
  }
  if (store.publishing) {
    throw new Error('Editor plugin registry publication cannot re-enter.');
  }

  const configured = registry as PluginRegistry;
  const previousConfigured = store.configured;
  const previousCurrent = store.current;
  const current =
    (mergedCurrent as PluginRegistry | undefined) ??
    mergeRegistries(
      configured,
      store.base,
      previousCurrent.schemaContributions
    );
  let publishedConfigured = configured;
  let publishedCurrent = current;
  let active = true;

  store.publishing = true;
  try {
    store.configured = configured;
    store.current = current;
    syncRegistryTxInterest(editor, current);
    afterPublish();
    publishedConfigured = store.configured;
    publishedCurrent = store.current;
  } catch (error) {
    store.configured = previousConfigured;
    store.current = previousCurrent;
    syncRegistryTxInterest(editor, previousCurrent);
    throw error;
  } finally {
    store.publishing = false;
  }

  const assertActivePublication = () => {
    if (!active) {
      throw new Error('Editor plugin publication is already settled.');
    }
    if (
      store.configured !== publishedConfigured ||
      store.current !== publishedCurrent
    ) {
      throw new Error(
        'Editor plugin publication changed before it was finalized.'
      );
    }
    if (store.publishing) {
      throw new Error('Editor plugin registry publication cannot re-enter.');
    }
  };

  return Object.freeze({
    finalize(beforeFinalize = () => {}) {
      assertActivePublication();
      store.publishing = true;
      try {
        beforeFinalize();
        active = false;
      } finally {
        store.publishing = false;
      }
    },
    rollback(beforeRollback = () => {}) {
      assertActivePublication();
      store.publishing = true;
      try {
        beforeRollback();
      } finally {
        store.configured = previousConfigured;
        store.current = previousCurrent;
        syncRegistryTxInterest(editor, previousCurrent);
        store.publishing = false;
        active = false;
      }
    },
  });
};

const assertEffectType = (pluginName: string, type: EditorEffectType): void => {
  const candidate = type as unknown as Record<string, unknown>;
  const { key } = candidate;

  if (typeof key !== 'string' || !key) {
    throw new Error(
      `Editor plugin "${pluginName}" cannot install an effect with an empty key.`
    );
  }
  if (!peekEffectTypeRuntime(type)) {
    throw new Error(
      `Editor effect "${key}" from "${pluginName}" must be created with defineEffect().`
    );
  }
};

export const registerEffectTypeInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  pluginName: string,
  type: EditorEffectType
) => {
  const existing = registry.effectTypes.get(type.key);

  assertEffectType(pluginName, type);
  if (existing) {
    throw new Error(
      `Editor effect "${type.key}" from "${pluginName}" conflicts with "${existing.pluginName}".`
    );
  }

  const registration = Object.freeze({ pluginName, type });

  registry.effectTypes.set(type.key, registration);

  return () => {
    if (registry.effectTypes.get(type.key) === registration) {
      registry.effectTypes.delete(type.key);
    }
  };
};

export const inheritPluginRegistry = (editor: Editor, source: Editor) => {
  PLUGIN_REGISTRIES.set(editor, getPluginRegistryStore(source));
};

export const registerPluginContributionInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  point: object,
  registration: PluginContributionRegistration
) => {
  assertPluginPointIdentities([...registry.contributions.keys(), point]);
  const contributions = registry.contributions.get(point) ?? [];

  contributions.push(Object.freeze(registration));
  registry.contributions.set(point, contributions);

  return () => {
    const current = registry.contributions.get(point);

    if (!current) return;
    const index = current.findIndex(
      (entry) =>
        entry.owner === registration.owner &&
        entry.sourceIndex === registration.sourceIndex
    );

    if (index !== -1) current.splice(index, 1);
    if (current.length === 0) registry.contributions.delete(point);
  };
};

export const registerStateFieldDescriptorInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  pluginName: string,
  field: EditorStateField<any>
) => {
  const { key } = field;
  const known = registry.stateFieldIdentities.get(key);
  const existing = registry.stateFields.get(key);

  if (!key) {
    throw new Error(
      `Editor plugin "${pluginName}" cannot install a state field with an empty key.`
    );
  }
  if (key === '__proto__') {
    throw new Error(
      `Editor plugin "${pluginName}" cannot install a state field keyed "${key}".`
    );
  }
  if (!isDefinedStateField(field)) {
    throw new Error(
      `State field "${key}" from "${pluginName}" must be created with defineStateField().`
    );
  }
  if (known && known !== field) {
    throw new Error(
      `State field "${field.key}" does not match the stable descriptor identity already known by this editor.`
    );
  }
  if (existing) {
    throw new Error(
      `State field "${field.key}" from "${pluginName}" conflicts with "${existing.pluginName}".`
    );
  }

  const registration = Object.freeze({ pluginName, field });

  registry.stateFieldIdentities.set(field.key, field);
  registry.stateFields.set(field.key, registration);

  return () => {
    if (registry.stateFields.get(field.key) === registration) {
      registry.stateFields.delete(field.key);
    }
  };
};

export const registerCorrectionInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  id: string,
  correction: EditorCorrection<TEditor>
) => {
  registry.corrections.set(id, correction);

  return () => {
    if (registry.corrections.get(id) === correction) {
      registry.corrections.delete(id);
    }
  };
};

export const registerCommitListenerInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  listener: PluginCommitListener<TEditor>
) => {
  registry.commitListeners.add(listener);

  return () => {
    registry.commitListeners.delete(listener);
  };
};

export const registerNodeChangeListenerInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  listener: PluginNodeChangeListener<TEditor>
) => {
  registry.nodeChangeListeners.add(listener);

  return () => {
    registry.nodeChangeListeners.delete(listener);
  };
};

export const registerTextChangeListenerInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  listener: PluginTextChangeListener<TEditor>
) => {
  registry.textChangeListeners.add(listener);

  return () => {
    registry.textChangeListeners.delete(listener);
  };
};

export const registerTransactionChangeListenerInRegistry = <
  TEditor extends Editor,
>(
  registry: PluginRegistry<TEditor>,
  listener: EditorTransactionChangeHandler<TEditor>
) => {
  registry.transactionChangeListeners.add(listener);

  return () => {
    registry.transactionChangeListeners.delete(listener);
  };
};

type ChangeSubscriberRegistration<TListener> = Readonly<{
  listener: TListener;
}>;

const EDITOR_NODE_CHANGE_SUBSCRIBERS = new WeakMap<
  Editor,
  Set<ChangeSubscriberRegistration<EditorNodeChangeHandler>>
>();
const EDITOR_TEXT_CHANGE_SUBSCRIBERS = new WeakMap<
  Editor,
  Set<ChangeSubscriberRegistration<EditorTextChangeHandler>>
>();

const subscribeOwnerChangeListener = <TListener>(
  map: WeakMap<Editor, Set<ChangeSubscriberRegistration<TListener>>>,
  editor: Editor,
  listener: TListener
): (() => void) => {
  if (isDocumentView(editor)) return () => {};

  const owner = getEditorRuntimeOwner(editor);
  const listeners =
    map.get(owner) ?? new Set<ChangeSubscriberRegistration<TListener>>();
  const registration: ChangeSubscriberRegistration<TListener> = { listener };
  let active = true;

  listeners.add(registration);
  map.set(owner, listeners);

  return () => {
    if (!active) return;
    active = false;
    listeners.delete(registration);
    if (listeners.size === 0 && map.get(owner) === listeners) {
      map.delete(owner);
    }
  };
};

type LensChangeSubscriberHost = Readonly<{
  subscribeNodeChange: <TEditor extends Editor>(
    editor: TEditor,
    listener: EditorNodeChangeHandler<TEditor>
  ) => (() => void) | null;
  subscribeTextChange: <TEditor extends Editor>(
    editor: TEditor,
    listener: EditorTextChangeHandler<TEditor>
  ) => (() => void) | null;
}>;

let lensChangeSubscriberHost: LensChangeSubscriberHost | null = null;

export const registerLensChangeSubscriberHost = (
  host: LensChangeSubscriberHost
): void => {
  lensChangeSubscriberHost = host;
};

export const subscribeEditorNodeChange = <TEditor extends Editor>(
  editor: TEditor,
  listener: EditorNodeChangeHandler<TEditor>
): (() => void) => {
  const lensUnsub = lensChangeSubscriberHost?.subscribeNodeChange(
    editor,
    listener
  );

  if (lensUnsub) return lensUnsub;

  return subscribeOwnerChangeListener(
    EDITOR_NODE_CHANGE_SUBSCRIBERS,
    editor,
    listener as EditorNodeChangeHandler
  );
};

export const subscribeEditorTextChange = <TEditor extends Editor>(
  editor: TEditor,
  listener: EditorTextChangeHandler<TEditor>
): (() => void) => {
  const lensUnsub = lensChangeSubscriberHost?.subscribeTextChange(
    editor,
    listener
  );

  if (lensUnsub) return lensUnsub;

  return subscribeOwnerChangeListener(
    EDITOR_TEXT_CHANGE_SUBSCRIBERS,
    editor,
    listener as EditorTextChangeHandler
  );
};

export const getEditorNodeChangeSubscribers = (
  editor: Editor
):
  | ReadonlySet<ChangeSubscriberRegistration<EditorNodeChangeHandler>>
  | undefined =>
  EDITOR_NODE_CHANGE_SUBSCRIBERS.get(getEditorRuntimeOwner(editor));

export const getEditorTextChangeSubscribers = (
  editor: Editor
):
  | ReadonlySet<ChangeSubscriberRegistration<EditorTextChangeHandler>>
  | undefined =>
  EDITOR_TEXT_CHANGE_SUBSCRIBERS.get(getEditorRuntimeOwner(editor));

export const hasChangeListeners = (editor: Editor) => {
  const registry = getPluginRegistry(editor);
  const owner = getEditorRuntimeOwner(editor);

  return (
    registry.nodeChangeListeners.size > 0 ||
    registry.textChangeListeners.size > 0 ||
    (EDITOR_NODE_CHANGE_SUBSCRIBERS.get(owner)?.size ?? 0) > 0 ||
    (EDITOR_TEXT_CHANGE_SUBSCRIBERS.get(owner)?.size ?? 0) > 0
  );
};

const registerViewGroup = <TRegistration>(
  groups: Map<string, { pluginName: string; factory: TRegistration }>,
  kind: 'editor' | 'state' | 'tx',
  pluginName: string,
  groupName: string,
  factory: TRegistration
) => {
  if (reservedGroupNames.has(groupName)) {
    throw new Error(
      `Editor plugin "${pluginName}" ${kind} group "${groupName}" is reserved by the editor core.`
    );
  }

  const existing = groups.get(groupName);

  if (existing) {
    throw new Error(
      `Editor plugin ${kind} group "${groupName}" from "${pluginName}" conflicts with "${existing.pluginName}".`
    );
  }

  const registration = Object.freeze({ pluginName, factory });
  groups.set(groupName, registration);

  return () => {
    if (groups.get(groupName) === registration) {
      groups.delete(groupName);
    }
  };
};

export const registerStateGroupInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  pluginName: string,
  groupName: string,
  factory: EditorStateGroupFactory<TEditor>
) =>
  registerViewGroup(
    registry.stateGroups,
    'state',
    pluginName,
    groupName,
    factory
  );

export const registerTxGroupInRegistry = <TEditor extends Editor>(
  registry: PluginRegistry<TEditor>,
  pluginName: string,
  groupName: string,
  factory: EditorTxGroupFactory<TEditor>
) => registerViewGroup(registry.txGroups, 'tx', pluginName, groupName, factory);
