import type {
  BaseEditor,
  AnyEditor as Editor,
  Plugin,
  PluginDependencyReferenceFor,
  PluginReference,
  PluginApiMap,
  PluginCleanupContext,
  PluginDefinition,
  PluginDefinitionInput,
  PluginFactoryTypeLambda,
  PluginFactoryTypeProvider,
  PluginInput,
  EditorValueFromPlugins,
} from '../interfaces/editor';
import type {
  EditorSchemaDeclaration,
  EditorSchemaDefinition,
} from '../interfaces/schema';
import {
  getEditorRuntimeOwner,
  type InternalCompiledPluginPublicationEntry,
} from './editor-runtime';
import { reportEditorLifecycleError } from './lifecycle-error';
import {
  getConfiguredPluginRegistry,
  getPluginRegistry,
} from './plugin-registry';
import {
  type EditorSchemaDefinitionInput,
  type NormalizedEditorSchemaInput,
  normalizeEditorSchemaDeclaration,
  normalizeEditorSchemaDefinition,
} from './schema-definition';

export type PluginPortalFactory = NonNullable<
  InternalCompiledPluginPublicationEntry['createPortal']
>;

export const PLUGIN_PORTAL_FACTORIES = new WeakMap<
  object,
  PluginPortalFactory
>();

export type PluginRecord = {
  activation: PluginActivation | null;
  api: PluginApiMap | null;
  createPortal?: InternalCompiledPluginPublicationEntry['createPortal'];
  definition: PluginRuntimeDefinition;
  descriptor: PluginReference;
  editor: Editor;
  explicit: boolean;
  order: number;
  requiredBy: ReadonlySet<string>;
  sources: readonly PluginReference[];
  slotOwners: ReadonlySet<string>;
  /**
   * Changes when the record is created or becomes explicit, so an uninstall
   * can tell its own install from a later one of the same definition.
   */
  stamp: number;
};

export type PluginRuntimeDefinition = PluginDefinitionInput &
  Readonly<{ name: string }>;

export type PluginState = {
  afterAcquisition: Array<
    Readonly<{ callback: () => void; pluginName: string }>
  >;
  nextOrder: number;
  records: Map<string, PluginRecord>;
};

export type PluginCleanup = (context: PluginCleanupContext) => void;

export type PluginActivation = {
  abortController: AbortController;
  active: boolean;
  afterPublishCallbacks: Array<() => void>;
  beforePublishCallbacks: Array<() => unknown>;
  beforePublishCalled: boolean;
  cleanups: PluginCleanup[];
  published: boolean;
  releases: PluginCleanup[];
  takes: Array<() => PluginCleanup>;
};

export const PLUGIN_STATE = new WeakMap<Editor, PluginState>();
export const CANONICAL_PLUGINS = new WeakSet<object>();
export const PLUGIN_AUTHORED_DEFINITIONS = new WeakMap<
  PluginReference,
  PluginRuntimeDefinition
>();

export type PluginEntry = {
  createPortal?: InternalCompiledPluginPublicationEntry['createPortal'];
  definition: PluginRuntimeDefinition;
  descriptor: PluginReference;
  editor: Editor;
  explicit: boolean;
  requiredBy: ReadonlySet<string>;
  sources: readonly PluginReference[];
  slotOwners: ReadonlySet<string>;
};

let nextPluginRecordStamp = 0;

export const allocatePluginRecordStamp = () => (nextPluginRecordStamp += 1);

/**
 * Test nominal descriptor identity without structural guessing.
 *
 * @internal
 */
export const isPlugin = (value: unknown): value is PluginReference =>
  typeof value === 'object' && value !== null && CANONICAL_PLUGINS.has(value);

export const getPluginLookupReferences = (record: {
  descriptor: PluginReference;
  sources: readonly PluginReference[];
}) => [record.descriptor, ...record.sources];

export const reportPluginLifecycleError = (
  editor: Editor,
  pluginName: string,
  phase: 'afterPublish' | 'cleanup',
  cause: unknown
) => {
  reportEditorLifecycleError(
    Object.freeze({ cause, editor, pluginName, phase })
  );
};

export const assertSynchronousLifecycleResult = (
  result: unknown,
  label: string
) => {
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    void Promise.resolve(result).catch(() => {});
    throw new Error(`${label} must be synchronous.`);
  }
};

const PUBLICATION_PHASE_LABELS = {
  acquire: 'acquisition',
  activate: 'activation',
  beforePublish: 'before-publish callback',
} as const;

/**
 * Error thrown when a plugin fails during acquisition, activation, or a
 * before-publish callback, carrying the originating `cause` and any
 * `rollbackErrors` raised while undoing partial work.
 */
export class PluginPublicationError extends Error {
  readonly pluginName: string;
  readonly phase: 'acquire' | 'activate' | 'beforePublish';
  readonly rollbackErrors: readonly unknown[];

  constructor(
    pluginName: string,
    cause: unknown,
    rollbackErrors: readonly unknown[] = [],
    phase: 'acquire' | 'activate' | 'beforePublish' = 'activate'
  ) {
    const causeMessage =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'string'
          ? cause
          : undefined;

    super(
      `Editor plugin "${pluginName}" ${PUBLICATION_PHASE_LABELS[phase]} failed${
        causeMessage ? `: ${causeMessage}` : '.'
      }`,
      { cause }
    );
    this.name = 'PluginPublicationError';
    this.pluginName = pluginName;
    this.phase = phase;
    this.rollbackErrors = Object.freeze([...rollbackErrors]);
  }
}

export const getPluginState = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  let state = PLUGIN_STATE.get(owner);

  if (!state) {
    state = {
      afterAcquisition: [],
      nextOrder: 0,
      records: new Map(),
    };
    PLUGIN_STATE.set(owner, state);
  }

  return state;
};

export const getCompiledEditorConfiguration = (editor: Editor) => {
  const registry = getConfiguredPluginRegistry(editor);

  return Object.freeze({
    plugins: Object.freeze(
      [...registry.plugins.values()].sort(
        (left, right) => left.order - right.order
      )
    ),
    revision: registry.configurationRevision,
  });
};

export const normalizePluginInput = (input: PluginInput) =>
  (Array.isArray(input) ? input : [input]).map((plugin) => {
    if (!isPlugin(plugin)) {
      throw new Error(
        'Editor plugins must be created by definePlugin or another descriptor factory.'
      );
    }

    return plugin;
  });

type NormalizedPluginApi<TInput> = TInput extends {
  api: (...args: never[]) => infer TResult;
}
  ? TResult
  : never;

type NormalizedPluginRead<TInput> = TInput extends {
  read: (...args: never[]) => infer TResult;
}
  ? TResult
  : never;

type NormalizedPluginUpdate<TInput> = TInput extends {
  update: (...args: never[]) => infer TResult;
}
  ? TResult
  : never;

type NormalizedPluginSchema<TInput> = TInput extends {
  schema: infer TSchema;
}
  ? TSchema extends (...args: never[]) => infer TResult
    ? TResult extends EditorSchemaDeclaration
      ? TResult
      : never
    : TSchema extends EditorSchemaDeclaration
      ? TSchema
      : never
  : never;

type PluginPresenceField =
  | 'activate'
  | 'commands'
  | 'contributions'
  | 'corrections'
  | 'effectTypes'
  | 'on'
  | 'readMiddleware'
  | 'stateFields'
  | 'validate';

type PluginInputSeed = {
  [TKey in keyof PluginDefinitionInput]?: unknown;
};

type PluginAuthorEditor<TDependencies extends readonly PluginReference[]> =
  Editor<EditorValueFromPlugins<TDependencies>, TDependencies>;

type NormalizedPluginReferences<TInput> = TInput extends readonly unknown[]
  ? {
      readonly [TIndex in keyof TInput]: PluginDependencyReferenceFor<
        TInput[TIndex]
      >;
    }
  : never;

type NormalizePluginDefinition<
  TInput extends PluginInputSeed,
  N extends string,
> = Readonly<{
  [
    TKey in keyof TInput as TKey extends keyof PluginDefinition ? TKey : never
  ]: TKey extends 'api'
    ? NormalizedPluginApi<TInput>
    : TKey extends 'conflicts' | 'dependencies'
      ? NormalizedPluginReferences<TInput[TKey]>
      : TKey extends 'enabled'
        ? TInput[TKey]
        : TKey extends 'read'
          ? NormalizedPluginRead<TInput>
          : TKey extends 'update'
            ? NormalizedPluginUpdate<TInput>
            : TKey extends 'schema'
              ? NormalizedPluginSchema<TInput>
              : TKey extends PluginPresenceField
                ? true
                : TInput[TKey];
}> &
  Readonly<{ name: N }>;

type DefinePlugin = {
  <
    const N extends string,
    const TDependencies extends readonly PluginReference[],
    const TInput extends PluginDefinitionInput<
      PluginAuthorEditor<TDependencies>
    >,
  >(
    name: N,
    plugin: TInput &
      Readonly<{ dependencies: TDependencies }> &
      NoExtraPluginProperties<TInput>
  ): Plugin<NormalizePluginDefinition<TInput, N>>;
  <
    const N extends string,
    const TInput extends PluginDefinitionInput<PluginAuthorEditor<readonly []>>,
  >(
    name: N,
    plugin: TInput &
      Readonly<{ dependencies?: never }> &
      NoExtraPluginProperties<TInput>
  ): Plugin<NormalizePluginDefinition<TInput, N>>;
};

type NoExtraPluginProperties<TInput> = Record<
  Exclude<keyof TInput, keyof PluginDefinitionInput>,
  never
>;

const normalizePluginDefinition = <
  TEditor extends BaseEditor<any, any> = Editor,
>(
  plugin: PluginDefinitionInput<TEditor> & Readonly<{ name: string }>
): PluginRuntimeDefinition => {
  const canonical = { ...plugin } as Record<PropertyKey, unknown>;
  const stateFieldEffects = (plugin.stateFields ?? []).flatMap(
    (field) => field.effectTypes ?? []
  );

  if (stateFieldEffects.length > 0) {
    canonical.effectTypes = [
      ...new Set([...(plugin.effectTypes ?? []), ...stateFieldEffects]),
    ];
  }
  const listKeys = [
    'conflicts',
    'contributions',
    'corrections',
    'dependencies',
    'effectTypes',
    'stateFields',
  ] as const;

  for (const key of listKeys) {
    const value = canonical[key];

    if (Array.isArray(value)) {
      canonical[key] = Object.freeze(
        key === 'stateFields'
          ? value.map((field) => (field === plugin ? canonical : field))
          : Array.from(value)
      );
    }
  }
  if (plugin.on) {
    canonical.on = Object.freeze({ ...plugin.on });
  }
  if (plugin.schema) {
    const declaration =
      typeof plugin.schema === 'function'
        ? plugin.schema(
            Object.freeze({
              name: plugin.name,
            })
          )
        : plugin.schema;

    canonical.schema = normalizeEditorSchemaDeclaration(declaration);
  }
  return Object.freeze(canonical) as PluginRuntimeDefinition;
};

/**
 * Mark one owner-created object as a shared nominal descriptor.
 *
 * @internal
 */
export const brandPluginDescriptor = <TDescriptor extends object>(
  descriptor: TDescriptor,
  familySource?: PluginReference
): TDescriptor & PluginReference => {
  const name = Reflect.get(descriptor, 'name');

  if (name !== undefined && typeof name !== 'string') {
    throw new Error('Editor plugin descriptor names must be strings.');
  }

  CANONICAL_PLUGINS.add(descriptor);
  const inheritedPortal = familySource
    ? PLUGIN_PORTAL_FACTORIES.get(familySource)
    : undefined;

  if (inheritedPortal) {
    PLUGIN_PORTAL_FACTORIES.set(descriptor, inheritedPortal);
  }

  return descriptor as TDescriptor & PluginReference;
};

const normalizePluginSourceReferences = (
  name: string,
  input: unknown
): readonly PluginReference[] => {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new Error('Editor plugin source references must be an array.');
  }

  return Object.freeze(
    [...new Set(input)].map((reference) => {
      if (!isPlugin(reference)) {
        throw new Error(
          'Editor plugin source references must be created by definePlugin.'
        );
      }
      if (reference.name !== name) {
        throw new Error(
          `Editor plugin source reference "${reference.name}" cannot back "${name}".`
        );
      }

      return reference;
    })
  );
};

export const canonicalizePlugin = <
  TEditor extends BaseEditor<any, any> = Editor,
>(
  plugin: PluginDefinitionInput<TEditor> & Readonly<{ name: string }>
): PluginReference => {
  if (CANONICAL_PLUGINS.has(plugin)) {
    return plugin as unknown as PluginReference;
  }

  const definition = normalizePluginDefinition(plugin);
  const descriptor = brandPluginDescriptor(definition);

  PLUGIN_AUTHORED_DEFINITIONS.set(descriptor, definition);

  return descriptor;
};

/** Compile one owner-authored descriptor into an editor-local publication. */
export const compilePluginInput = <
  TEditor extends BaseEditor<any, any> = Editor,
>(
  descriptor: PluginReference,
  definition: PluginDefinitionInput<TEditor>,
  options: Readonly<{
    createPortal?: InternalCompiledPluginPublicationEntry['createPortal'];
    editor?: Editor;
    sources?: readonly PluginReference[];
  }> = {}
): InternalCompiledPluginPublicationEntry => {
  if (!isPlugin(descriptor)) {
    throw new Error(
      'Compiled editor plugins require a shared nominal descriptor.'
    );
  }
  const sources = normalizePluginSourceReferences(
    descriptor.name,
    options.sources
  );

  return Object.freeze({
    ...(options.createPortal ? { createPortal: options.createPortal } : {}),
    definition: normalizePluginDefinition({
      ...definition,
      name: descriptor.name,
    }),
    descriptor,
    ...(options.editor ? { editor: options.editor } : {}),
    sources,
  });
};

export const createAuthoredPluginInput = (
  descriptor: PluginReference,
  editor?: Editor
): InternalCompiledPluginPublicationEntry | undefined => {
  const definition = PLUGIN_AUTHORED_DEFINITIONS.get(descriptor);

  if (!definition) return undefined;

  return Object.freeze({
    definition,
    descriptor,
    ...(editor ? { editor } : {}),
    sources: Object.freeze([]),
  });
};

const PLITE_PLUGIN_DEFINITION_KEYS: ReadonlySet<string> = new Set([
  'activate',
  'api',
  'commands',
  'conflicts',
  'contributions',
  'corrections',
  'dependencies',
  'effectTypes',
  'enabled',
  'on',
  'read',
  'readMiddleware',
  'schema',
  'stateFields',
  'update',
  'validate',
]);

/**
 * Define one editor plugin from an immutable name and contextually typed
 * author definition.
 * The returned descriptor carries only its normalized capability contract.
 */
export const definePlugin = ((
  name: string,
  definition: PluginDefinitionInput
) => {
  if (
    typeof definition !== 'object' ||
    definition === null ||
    Array.isArray(definition)
  ) {
    throw new TypeError(
      `Editor plugin "${name}" definition must be an object.`
    );
  }
  assertNoUnsupportedSlots({
    ...definition,
    name,
  });
  for (const key of Object.keys(definition)) {
    if (!PLITE_PLUGIN_DEFINITION_KEYS.has(key)) {
      throw new TypeError(
        `Editor plugin "${name}" does not support unknown field "${key}".`
      );
    }
  }

  return canonicalizePlugin({ ...definition, name });
}) as DefinePlugin;

export function carryPluginFactoryType<
  TProvider extends PluginFactoryTypeLambda,
  TFactory extends (...args: never[]) => PluginReference,
>(factory: TFactory): TFactory & PluginFactoryTypeProvider<TProvider>;
export function carryPluginFactoryType(
  factory: (...args: never[]) => PluginReference
): (...args: never[]) => PluginReference {
  return factory;
}

/** Define one complete schema as a nominal editor plugin. */
export const defineEditorSchema = <
  const N extends string,
  const TInput extends EditorSchemaDefinition,
>(
  name: N,
  definition: EditorSchemaDefinitionInput<TInput>
): Plugin<
  NormalizePluginDefinition<
    Readonly<{ schema: NormalizedEditorSchemaInput<TInput> }>,
    N
  >
> =>
  definePlugin(name, {
    schema: normalizeEditorSchemaDefinition(name, definition),
  });

/** Compile one dynamically assembled plugin at an internal owner boundary. */
export const compilePlugin = <TEditor extends BaseEditor<any, any> = Editor>(
  plugin: PluginDefinitionInput<TEditor> & Readonly<{ name: string }>
): PluginReference => canonicalizePlugin(plugin);

export const resolveInstalledPlugin = (
  editor: Editor,
  plugin: PluginReference
): PluginReference | undefined => {
  if (!CANONICAL_PLUGINS.has(plugin)) return undefined;
  const installed =
    getPluginRegistry(editor).pluginsByDescriptor.get(plugin)?.descriptor;

  return installed;
};

/**
 * Read the resolved API map for one installed plugin name.
 *
 * @internal
 */
export const getInstalledPluginApi = (
  editor: Editor,
  name: string
): PluginApiMap | undefined =>
  getPluginState(editor).records.get(name)?.api ?? undefined;

export const getInstalledPlugin = (
  editor: Editor,
  name: string
): PluginReference | undefined =>
  getPluginState(getEditorRuntimeOwner(editor)).records.get(name)?.descriptor;

export const assertNoUnsupportedSlots = (
  definition: PluginRuntimeDefinition
) => {
  const { methods } = definition as unknown as { methods?: unknown };
  const { commitListeners } = definition as unknown as {
    commitListeners?: unknown;
  };
  const { register } = definition as unknown as { register?: unknown };

  if (methods !== undefined) {
    throw new Error(
      `Editor plugin "${definition.name}" cannot use methods. Declare read or update capabilities instead.`
    );
  }

  if (commitListeners !== undefined) {
    throw new Error(
      `Editor plugin "${definition.name}" cannot use commitListeners. Add on.commit instead.`
    );
  }

  if (register !== undefined) {
    throw new Error(
      `Editor plugin "${definition.name}" cannot use register. Declare plugin resources directly.`
    );
  }
};

export const getInstalledRecordsInOrder = (state: PluginState) =>
  [...state.records.values()].sort((left, right) => left.order - right.order);

export const getInstalledPluginRecords = (
  state: PluginState,
  installedNames: readonly string[]
) =>
  installedNames
    .map((name) => state.records.get(name))
    .filter((record): record is PluginRecord => record !== undefined)
    .sort((a, b) => a.order - b.order);
