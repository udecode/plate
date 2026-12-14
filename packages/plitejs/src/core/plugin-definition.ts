import type {
  BaseEditor,
  AnyEditor as Editor,
  Plugin,
  SchemaPlugin,
  PluginDependencyReferenceFor,
  PluginReference,
  PluginApiMap,
  PluginCleanupContext,
  PluginDefinition,
  PluginDefinitionInput,
  PluginInput,
  RegisteredPlugin,
  EditorValueFromPlugins,
} from '../interfaces/editor';
import type {
  EditorSchemaDeclaration,
  EditorSchemaDefinition,
} from '../interfaces/schema';
import {
  ensureEditorKernel,
  getKernelPluginInstaller,
  KERNEL_PLUGIN_META,
  type KernelPluginMeta,
  registerKernelPluginInstaller,
} from '../kernel/editor-kernel';
import {
  getEditorRuntimeOwner,
  type InternalCompiledPluginPublicationEntry,
} from './editor-runtime';
import { reportEditorLifecycleError } from './lifecycle-error';
import {
  getPluginRegistry,
  resolvePluginByDescriptor,
} from './plugin-registry';
import { assertLocalPreserveUnknownChange } from './preserve-remote-guard';
import { registerPreserveRemoteGuard } from './preserve-remote-hook';
import {
  type EditorSchemaDefinitionInput,
  type NormalizedEditorSchemaInput,
  normalizeEditorSchemaDeclaration,
  normalizeEditorSchemaDefinition,
} from './schema-definition';
import { peekStateFieldRuntime } from './state-handles';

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
  nextOrder: number;
  records: Map<string, PluginRecord>;
};

type PluginCleanup = (context: PluginCleanupContext) => void;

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

const PLUGIN_STATE = new WeakMap<Editor, PluginState>();
const CANONICAL_PLUGINS = new WeakSet<object>();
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
 * Promote a lean kernel-native plugin descriptor (carrying `KERNEL_PLUGIN_META`,
 * such as `dom()` or `linearHistory()`) into canonical core plugin tables on
 * first touch while preserving exact object identity.
 */
export const promoteKernelPluginDescriptor = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  if (CANONICAL_PLUGINS.has(value)) return true;
  if (!(KERNEL_PLUGIN_META in value)) return false;

  const meta = (value as { [KERNEL_PLUGIN_META]: KernelPluginMeta })[
    KERNEL_PLUGIN_META
  ];
  const rawDef = meta.createCoreDefinition
    ? (meta.createCoreDefinition() as PluginRuntimeDefinition)
    : ({
        activate(context: {
          editor: Editor;
          onCleanup: (fn: () => void) => void;
        }) {
          const cleanup = meta.install(
            context.editor,
            ensureEditorKernel(context.editor)
          );

          if (cleanup) context.onCleanup(cleanup);
        },
        ...(meta.apiKey
          ? (() => {
              const key = meta.apiKey;

              return {
                api: ({ editor }: { editor: Editor }) =>
                  (editor.api as Record<string, unknown>)[key],
              };
            })()
          : {}),
        name: meta.name,
      } as unknown as PluginRuntimeDefinition);

  const normalized = normalizePluginDefinition(rawDef);

  CANONICAL_PLUGINS.add(value);
  PLUGIN_AUTHORED_DEFINITIONS.set(
    value as unknown as PluginReference,
    normalized
  );

  return true;
};

/**
 * Test nominal descriptor identity without structural guessing.
 *
 * @internal
 */
export const isPlugin = (value: unknown): value is PluginReference =>
  promoteKernelPluginDescriptor(value);

export type FoldedPluginMember = Readonly<{
  createPortal?: PluginPortalFactory;
  definition: PluginRuntimeDefinition;
  descriptor: PluginReference;
  sources: readonly PluginReference[];
}>;

const FOLDED_PLUGIN_MEMBERS = new WeakMap<
  PluginRuntimeDefinition,
  readonly FoldedPluginMember[]
>();

const FOLDED_REGISTERED_MEMBERS = new WeakMap<
  RegisteredPlugin,
  FoldedPluginMember
>();

export const getFoldedPluginMembers = (
  definition: PluginRuntimeDefinition
): readonly FoldedPluginMember[] | undefined =>
  FOLDED_PLUGIN_MEMBERS.get(definition);

export const setFoldedRegisteredMember = (
  registered: RegisteredPlugin,
  member: FoldedPluginMember
): void => {
  FOLDED_REGISTERED_MEMBERS.set(registered, member);
};

export const getFoldedRegisteredMember = (
  registered: RegisteredPlugin
): FoldedPluginMember | undefined => FOLDED_REGISTERED_MEMBERS.get(registered);

export const getMatchingFoldedMemberName = (
  definition: PluginRuntimeDefinition | undefined,
  reference: PluginReference,
  aliases?: ReadonlyMap<PluginReference, PluginReference> | null
): string | undefined => {
  const members = definition
    ? FOLDED_PLUGIN_MEMBERS.get(definition)
    : undefined;

  if (!members) return undefined;
  const canonical = aliases?.get(reference);

  for (const member of members) {
    if (
      member.descriptor === reference ||
      (canonical !== undefined && member.descriptor === canonical) ||
      member.sources.includes(reference) ||
      (canonical !== undefined && member.sources.includes(canonical))
    ) {
      return member.descriptor.name;
    }
  }

  return undefined;
};

export const getPluginLookupReferences = (record: {
  definition?: PluginRuntimeDefinition;
  descriptor: PluginReference;
  sources: readonly PluginReference[];
}) => {
  const refs = [record.descriptor, ...record.sources];
  const foldedMembers = record.definition
    ? FOLDED_PLUGIN_MEMBERS.get(record.definition)
    : undefined;

  if (foldedMembers) {
    for (const member of foldedMembers) {
      refs.push(member.descriptor, ...member.sources);
    }
  }

  return refs;
};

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
      nextOrder: 0,
      records: new Map(),
    };
    PLUGIN_STATE.set(owner, state);
  }

  return state;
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

const freezeCorrectionDescriptor = (correction: unknown): unknown => {
  if (typeof correction !== 'object' || correction === null) return correction;
  const record = correction as Record<string, unknown>;
  const { query } = record;
  let frozenQuery = query;

  if (typeof query === 'object' && query !== null) {
    const queryRecord = query as Record<string, unknown>;
    const queryType = queryRecord.type;

    if (Array.isArray(queryType)) {
      const frozenType = Object.isFrozen(queryType)
        ? queryType
        : Object.freeze(Array.from(queryType));

      frozenQuery =
        Object.isFrozen(queryRecord) && frozenType === queryType
          ? queryRecord
          : Object.freeze({ ...queryRecord, type: frozenType });
    } else if (!Object.isFrozen(queryRecord)) {
      frozenQuery = Object.freeze({ ...queryRecord });
    }
  }

  const rawEvent = record.event;
  let frozenEvent = rawEvent;

  if (Array.isArray(rawEvent)) {
    if (rawEvent.length === 0) {
      throw new Error('Editor correction event list must not be empty.');
    }
    const deduped: string[] = [];
    const seen = new Set<string>();

    for (const item of rawEvent) {
      if (item !== 'children' && item !== 'content' && item !== 'properties') {
        throw new Error(
          `Invalid editor correction event "${String(item)}". Expected "children", "content", or "properties".`
        );
      }
      if (!seen.has(item)) {
        seen.add(item);
        deduped.push(item);
      }
    }
    frozenEvent =
      Object.isFrozen(rawEvent) && deduped.length === rawEvent.length
        ? rawEvent
        : Object.freeze(deduped);
  } else if (
    rawEvent !== 'children' &&
    rawEvent !== 'content' &&
    rawEvent !== 'properties'
  ) {
    throw new Error(
      `Invalid editor correction event "${String(rawEvent)}". Expected "children", "content", or "properties".`
    );
  }

  if (
    Object.isFrozen(record) &&
    frozenQuery === query &&
    frozenEvent === rawEvent
  ) {
    return record;
  }

  return Object.freeze({
    ...record,
    ...(frozenEvent !== rawEvent ? { event: frozenEvent } : {}),
    ...(frozenQuery !== query ? { query: frozenQuery } : {}),
  });
};

const normalizePluginDefinition = <
  TEditor extends BaseEditor<any, any> = Editor,
>(
  plugin: PluginDefinitionInput<TEditor> & Readonly<{ name: string }>
): PluginRuntimeDefinition => {
  const canonical = { ...plugin } as Record<PropertyKey, unknown>;
  const stateFieldEffects = (plugin.stateFields ?? []).flatMap((field) => {
    const effect = peekStateFieldRuntime(field)?.effect;

    return effect ? [effect] : [];
  });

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
          : key === 'corrections'
            ? value.map(freezeCorrectionDescriptor)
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
  const frozen = Object.freeze(canonical) as PluginRuntimeDefinition;

  NORMALIZED_DEFINITIONS.add(frozen);

  return frozen;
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

const NORMALIZED_DEFINITIONS = new WeakSet<object>();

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

export const registerAuthoredPlugin = <
  TDescriptor extends Readonly<{ name: string }>,
  TEditor extends BaseEditor<any, any> = Editor,
>(
  handle: TDescriptor,
  definition: PluginDefinitionInput<TEditor> & Readonly<{ name: string }>
): TDescriptor & PluginReference => {
  const normalized = normalizePluginDefinition(definition);
  const descriptor = brandPluginDescriptor(handle);

  PLUGIN_AUTHORED_DEFINITIONS.set(descriptor, normalized);

  return descriptor;
};

export const cloneAuthoredPluginDescriptor = <T extends PluginReference>(
  source: T
): T => {
  const definition = PLUGIN_AUTHORED_DEFINITIONS.get(source);

  if (!definition) return source;
  const descriptor = brandPluginDescriptor(
    Object.freeze(Object.assign({}, source)),
    source
  );

  PLUGIN_AUTHORED_DEFINITIONS.set(descriptor, definition);
  const sourceInstaller = getKernelPluginInstaller(source);

  if (sourceInstaller) {
    registerKernelPluginInstaller(
      descriptor,
      sourceInstaller.install,
      sourceInstaller.isCore
    );
  }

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
    foldedMembers?: readonly InternalCompiledPluginPublicationEntry[];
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

  const normalizedDefinition =
    NORMALIZED_DEFINITIONS.has(definition) &&
    (definition as { name?: string }).name === descriptor.name
      ? (definition as unknown as PluginRuntimeDefinition)
      : normalizePluginDefinition({
          ...definition,
          name: descriptor.name,
        });

  if (options.foldedMembers && options.foldedMembers.length > 0) {
    FOLDED_PLUGIN_MEMBERS.set(
      normalizedDefinition,
      Object.freeze(
        options.foldedMembers.map((member) =>
          Object.freeze({
            ...(member.createPortal
              ? { createPortal: member.createPortal }
              : {}),
            definition: member.definition,
            descriptor: member.descriptor,
            sources: member.sources,
          })
        )
      )
    );
  }

  return Object.freeze({
    ...(options.createPortal ? { createPortal: options.createPortal } : {}),
    definition: normalizedDefinition,
    descriptor,
    ...(options.editor ? { editor: options.editor } : {}),
    sources,
  });
};

export const createAuthoredPluginInput = (
  descriptor: PluginReference,
  editor?: Editor
): InternalCompiledPluginPublicationEntry | undefined => {
  promoteKernelPluginDescriptor(descriptor);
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

/** Define one complete schema as a nominal editor plugin. */
export const defineEditorSchema = <
  const N extends string,
  const TInput extends EditorSchemaDefinition,
>(
  name: N,
  definition: EditorSchemaDefinitionInput<TInput>
): SchemaPlugin<
  NormalizePluginDefinition<
    Readonly<{ schema: NormalizedEditorSchemaInput<TInput> }>,
    N
  >
> => {
  const normalized = normalizeEditorSchemaDefinition(name, definition);

  if (normalized.unknown === 'preserve') {
    registerPreserveRemoteGuard(assertLocalPreserveUnknownChange);
  }

  return definePlugin(name, {
    schema: normalized,
  });
};

export const resolveInstalledPlugin = (
  editor: Editor,
  plugin: PluginReference
): PluginReference | undefined => {
  if (!promoteKernelPluginDescriptor(plugin)) return undefined;
  const installed = resolvePluginByDescriptor(
    editor,
    getPluginRegistry(editor),
    plugin
  )?.descriptor;

  return installed;
};

export const getInstalledPlugin = (
  editor: Editor,
  name: string
): PluginReference | undefined => {
  const record = getPluginState(getEditorRuntimeOwner(editor)).records.get(
    name
  );

  if (record && !FOLDED_PLUGIN_MEMBERS.has(record.definition)) {
    return record.descriptor;
  }

  return getPluginRegistry(editor).plugins.get(name)?.descriptor;
};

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
