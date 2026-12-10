import {
  type AuthoredDocumentProjection,
  type AuthoredProjectionDiagnostic,
  cloneEditorJsonValue,
  type CompiledEditorSchema,
  containsCompleteEditorSchema,
  createBranchEditor,
  createDetachedEditorSchema,
  createDormantEditor,
  createEditor as createPliteEditor,
  defineRuntimePlugin,
  defineEditorSchema,
  type Editor as RuntimeEditor,
  EDITOR_DOCUMENT_FIELDS,
  type EditorBranchFactoryInput,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type EditorRecordIssue,
  type EditorSchemaContract,
  type EditorStateField,
  type EditorStateSchemaApi,
  type RuntimePluginReference,
  type EditorLifecycleErrorSink,
  EditorSchemaValidationError,
  getBranchDynamicPluginInputs,
  getCompiledEditorSchema,
  getCompiledEditorSchemaFromApi,
  getEditorAuthoredDocumentCapability,
  getPluginCompartmentInput,
  initializePluginEntries,
  type InitialValue,
  type InternalPluginPublicationEntry,
  isEnvelopeInput,
  isRuntimePlugin,
  mapSemanticUpdateMethodArguments,
  type NativeAuthoredDocumentCapability,
  type PersistedDocument,
  type PersistedSelection,
  projectEditorView,
  readAttachedDocumentRecords,
  readDocumentRecord,
  readEditorOptions,
  readingCovered,
  readPersistedEnvelope,
  registerEditorBranchFactory,
  setEditorDefaultAuthor,
  setEditorPluginInputValidator,
  setEditorStateViewTransform,
  setEditorTransactionViewTransform,
  type SnapshotInput,
  type Value,
  withCompiledEditorSchemaCapabilityEntries,
  withEditorDocumentProjection,
  withPluginPortalCandidates,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  type CompiledPlateFormatBlueprint,
  compilePlateFormats,
} from '../../internal/plugin/compilePlateFormats';
import {
  type CompiledModelBinding,
  attachPlateModelPublication,
  applyEditorApplicationSchema,
  clearPlateModelPublication,
  compileEditorApplicationSchema,
  compilePlateModel,
  createPlateBlockContent,
  getCompiledPlateModelBinding,
  getCompiledPlatePlugin,
  getPlateModelPublication,
  getPlateRuntime,
  isPlateBlockContent,
  withEditorApplicationSchemaCandidate,
  withCompiledPlateModelCandidate,
  withCompiledPlatePluginCandidate,
  withPlateModelPublicationSchema,
} from '../../internal/plugin/compilePlateModel';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  resolveFormatProjection,
} from '../../internal/plugin/conversionLaws';
import type { CompiledPlatePublicationBlueprint } from '../../internal/plugin/createPlateModelPublication';
import {
  compilePlateRuntimePluginEntry,
  resolvePlateApiPublication,
} from '../../internal/plugin/createPlateRuntimePlugins';
import { inspectPluginUpdateMethods } from '../../internal/plugin/inspectPluginUpdateMethods.internal';
import {
  clearPlateRuntimeCandidate,
  getPlateRuntimeOwner,
} from '../../internal/plugin/plateRuntime';
import {
  collectRenderOnlyDescriptorAliases,
  getRenderOnlyBasePlugin,
  getRenderOnlyStaticBaseDescriptor,
  isStaticPluginDescriptor,
} from '../../internal/plugin/pluginResolutionCache.internal';
import {
  clearPluginStores,
  copyPluginStores,
} from '../../internal/plugin/pluginStore';
import {
  collectPlatePluginSourceCandidates,
  createPlateModelPublication,
  createPlateRuntimePlugins,
  resolvePlugins,
  snapshotPlatePluginSources,
} from '../../internal/plugin/resolvePlugins';
import { registerPlateStateViewEditor } from '../../internal/plugin/stateViewEditor.internal';
import {
  getPluginSourceReferences,
  getPluginSchemaFamily,
  isNominalPluginDescriptor,
  isNominalPluginReference,
} from '../../internal/utils/mergePlugins';
import type { AnyBasePlugin } from '../plugin/BasePlugin';
import { createPlatePluginPortal } from '../plugin/createPluginContext.internal';
import type { InferEnabled, PluginReference } from '../plugin/PluginDefinition';
import type { InternalPluginDefinitionOf } from '../plugin/pluginDefinitionLookup.internal';
import { setPlateClipboardFormatKey } from '../plugins/dom/clipboardFormatKey.internal';
import { getCorePlugins } from '../plugins/getCorePlugins.internal';
import type { BasePluginInput, Editor } from './Editor';
import {
  type EditorApplicationSchema,
  type EditorSchemaIdentity,
  getEditorSchemaIdentity,
} from './editorApplicationSchema';
import {
  defineEditorUser,
  peekEditorAuthor,
  resolveEditorUserId,
} from './editorUser.internal';

type PlateSchemaDescriptor = PluginReference;

const hasPlateSchemaDescriptorShape = (
  value: unknown
): value is PlateSchemaDescriptor =>
  typeof value === 'object' && value !== null && 'name' in value;

const resolvePlateSchemaDescriptor = (
  editor: Editor,
  descriptor: PlateSchemaDescriptor,
  requireElement: boolean
) => {
  if (!isNominalPluginReference(descriptor)) {
    throw new Error('Plate schema received an invalid plugin descriptor.');
  }
  const plugin = getCompiledPlatePlugin(editor, descriptor.name);
  const binding = getCompiledPlateModelBinding(editor, descriptor);

  if (!plugin || !binding) {
    throw new Error(
      `Plate schema descriptor "${descriptor.name}" is not installed.`
    );
  }
  if (getPluginSchemaFamily(descriptor) !== getPluginSchemaFamily(plugin)) {
    throw new Error(
      `Plate schema descriptor "${descriptor.name}" does not match the installed plugin family.`
    );
  }
  if (requireElement && !binding.elementType) {
    throw new Error(
      `Plate plugin "${descriptor.name}" does not declare schema.element.`
    );
  }

  return { binding, plugin };
};

const lowerPlateNodeType = (editor: Editor, type: unknown): unknown => {
  if (Array.isArray(type)) {
    return type.map((item) => lowerPlateNodeType(editor, item));
  }
  if (!hasPlateSchemaDescriptorShape(type)) return type;

  return (
    resolvePlateSchemaDescriptor(editor, type, true).binding.elementType ??
    failInvariant('Expected value to be defined')
  );
};

const lowerPlateNodeOptions = (editor: Editor, options: unknown): unknown => {
  if (typeof options !== 'object' || options === null) return options;

  const record = options as Record<string, unknown>;
  let changed = false;
  const next = { ...record };

  if ('type' in record) {
    next.type = lowerPlateNodeType(editor, record.type);
    changed = next.type !== record.type;
  }
  for (const key of ['split'] as const) {
    if (!(key in record)) continue;
    const lowered = lowerPlateNodeOptions(editor, record[key]);

    if (lowered !== record[key]) {
      next[key] = lowered;
      changed = true;
    }
  }

  return changed ? next : options;
};

const createPlateNodeOptionsProxy = (
  editor: Editor,
  target: object,
  optionIndexes: Readonly<Record<string, number>>
) => {
  const methodCache = new Map<PropertyKey, unknown>();

  return new Proxy(
    typeof target === 'function'
      ? (...args: unknown[]) => Reflect.apply(target, target, args)
      : {},
    {
      get(source, key) {
        const sourceDescriptor = Reflect.getOwnPropertyDescriptor(source, key);

        if (
          sourceDescriptor &&
          !sourceDescriptor.configurable &&
          'value' in sourceDescriptor &&
          !sourceDescriptor.writable
        ) {
          return sourceDescriptor.value;
        }

        const value = Reflect.get(target, key, target);
        const optionIndex =
          typeof key === 'string' ? optionIndexes[key] : undefined;

        if (typeof value !== 'function' || optionIndex === undefined) {
          return value;
        }

        const cached = methodCache.get(key);

        if (cached) return cached;

        const mapped = mapSemanticUpdateMethodArguments(value, (input) => {
          const args = [...input];

          args[optionIndex] = lowerPlateNodeOptions(editor, args[optionIndex]);

          return args;
        });

        methodCache.set(key, mapped);

        return mapped;
      },
      getOwnPropertyDescriptor(source, key) {
        const sourceDescriptor = Reflect.getOwnPropertyDescriptor(source, key);

        if (sourceDescriptor && !sourceDescriptor.configurable) {
          return sourceDescriptor;
        }
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

        return descriptor ? { ...descriptor, configurable: true } : undefined;
      },
      has(_source, key) {
        return Reflect.has(target, key);
      },
      ownKeys(source) {
        return [
          ...new Set([...Reflect.ownKeys(source), ...Reflect.ownKeys(target)]),
        ];
      },
    }
  );
};

const STATE_NODE_OPTION_INDEXES = Object.freeze({
  above: 0,
  block: 0,
  blocks: 0,
  entries: 0,
  find: 0,
  get: 1,
  levels: 0,
  next: 0,
  parent: 1,
  previous: 0,
  some: 0,
  toArray: 0,
});

const TRANSACTION_NODE_OPTION_INDEXES = Object.freeze({
  ...STATE_NODE_OPTION_INDEXES,
  insert: 1,
  lift: 0,
  merge: 0,
  move: 0,
  remove: 0,
  set: 1,
  split: 0,
  unset: 1,
  unwrap: 0,
  wrap: 1,
});

const BLOCK_OPTION_INDEXES = Object.freeze({
  duplicate: 0,
  insert: 1,
  set: 1,
  toggle: 1,
});

const SELECTION_OPTION_INDEXES = Object.freeze({
  isAcrossBlocks: 0,
  isAtBlockEnd: 0,
  isAtBlockStart: 0,
  isWithinBlock: 0,
});

const EMPTY_INITIAL_VALUE =
  'Plate initialValue must contain at least one primary-root element.';

const readPlateInitialValue = (
  value: unknown
): EditorDocumentValue | PersistedDocument => {
  const reject = (issue: EditorRecordIssue): never => {
    throw new Error(
      issue.kind === 'json'
        ? 'Plate initialValue must encode to JSON-compatible data.'
        : issue.kind !== 'field'
          ? EMPTY_INITIAL_VALUE
          : issue.field === 'selection'
            ? 'Plate initialValue field "selection" is not supported. Pass the initialSelection option instead.'
            : `Plate initialValue field "${issue.field}" is not supported. Store application data in meta.`
    );
  };

  if (isEnvelopeInput(value)) {
    const envelope = readPersistedEnvelope(value);
    const document = envelope.document as { children?: unknown } | null;

    if (!Array.isArray(document?.children)) {
      throw new Error(EMPTY_INITIAL_VALUE);
    }

    return envelope as PersistedDocument;
  }

  const document = Array.isArray(value)
    ? { children: value }
    : readDocumentRecord(value, EDITOR_DOCUMENT_FIELDS, reject);

  if (!Array.isArray(document.children) || document.children.length === 0) {
    throw new Error(EMPTY_INITIAL_VALUE);
  }

  return document as EditorDocumentValue;
};

const normalizeBaseInitialValue = (
  editor: Editor,
  value: unknown
): EditorDocumentValue | PersistedDocument => {
  if (value !== undefined) {
    return readPlateInitialValue(value);
  }

  const currentValue = editor.read.value();

  return {
    document:
      currentValue.children.length > 0
        ? currentValue
        : editor.read.schema.fitDocument(currentValue),
    schema: editor.read.schema.identity(),
  };
};

const resolveBaseInitialValue = (
  editor: Editor,
  {
    initialSelection,
    initialValue,
  }: {
    initialSelection?: PersistedSelection;
    initialValue?:
      | ((context: { editor: Editor }) => InitialValue)
      | InitialValue;
  }
) => {
  const nextValue = normalizeBaseInitialValue(
    editor,
    typeof initialValue === 'function' ? initialValue({ editor }) : initialValue
  );

  if ('document' in nextValue) {
    return {
      ...nextValue,
      selection:
        initialSelection === undefined
          ? (nextValue.selection ?? null)
          : (initialSelection ?? null),
    };
  }

  const records = readAttachedDocumentRecords(nextValue);

  return {
    children: nextValue.children,
    ...(nextValue.meta !== undefined ? { meta: nextValue.meta } : {}),
    ...(records !== undefined ? { records } : {}),
    ...(nextValue.roots !== undefined ? { roots: nextValue.roots } : {}),
    selection: initialSelection ?? null,
  };
};

const assertPlateOwnedElementTypes = (
  model: ReturnType<typeof compilePlateModel>,
  compiledSchema: CompiledEditorSchema
) => {
  for (const binding of model.bindings) {
    if (
      binding.elementType &&
      !compiledSchema.elements.byType.has(binding.elementType)
    ) {
      throw new Error(
        `Plate plugin "${binding.name}" expects compiled element type "${binding.elementType}", which was renamed or removed by a schema override.`
      );
    }
  }
};

type CachedBlueprintPluginKey =
  | Readonly<{ family: object | null; kind: 'dynamic'; name: string }>
  | Readonly<{ kind: 'static'; plugin: AnyBasePlugin }>;

type BlueprintTargetPluginSnapshot =
  | string
  | Readonly<{
      family: object | undefined;
      name: string;
    }>;

type CompiledPlateBlueprintEntry = {
  applicationSchema?: ReturnType<typeof compileEditorApplicationSchema>;
  applicationSchemaPlugin?: RuntimePluginReference;
  cachedDynamicHasUpdate?: boolean;
  cachedDynamicIndices?: readonly number[];
  cachedFormatPlugins?: readonly RuntimePluginReference[];
  cachedRuntimeEntryOffset?: number;
  cachedStaticEntries?: ReadonlyArray<
    InternalPluginPublicationEntry | undefined
  >;
  cachedStaticFallbackApi?: ReadonlyMap<
    string,
    Readonly<Record<string, unknown>>
  >;
  cachedStaticPluginKeys?: readonly CachedBlueprintPluginKey[];
  cachedStaticRuntimePlugins?: readonly RuntimePluginReference[];
  cachedStaticUpdateMethods?: ReturnType<
    typeof createPlateRuntimePlugins
  >['updateMethods'];
  formats: CompiledPlateFormatBlueprint;
  hasCompletePluginSchema: boolean;
  identityId?: string;
  identityVersion?: number;
  model: ReturnType<typeof compilePlateModel>;
  pluginSnapshots: ReadonlyArray<
    Readonly<{
      initialState: unknown;
      name: string;
      schema: unknown;
      targetPlugins: readonly BlueprintTargetPluginSnapshot[] | undefined;
    }>
  >;
  publication: CompiledPlatePublicationBlueprint;
  schema?: EditorApplicationSchema;
  schemaFoundation?: RuntimePluginReference;
};

type PlatePortalCandidatesMap = ReadonlyMap<
  RuntimePluginReference,
  typeof createPlatePluginPortal
>;

type PlateTupleBlueprintBucket = {
  blueprints: CompiledPlateBlueprintEntry[];
  lastPortalCandidatesMap?: PlatePortalCandidatesMap;
  lastSourceCandidates?: readonly AnyBasePlugin[];
  lastUserSources?: readonly AnyBasePlugin[];
};

type PluginTupleTrieNode = {
  children: WeakMap<object, PluginTupleTrieNode>;
  token?: object;
};

const PLUGIN_TUPLE_TRIE_ROOT: PluginTupleTrieNode = {
  children: new WeakMap(),
};

const samePluginIdentityArray = (
  a: readonly unknown[] | undefined,
  b: readonly unknown[]
): boolean => {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const normalizeStaticRuntimePluginKey = (
  plugin: AnyBasePlugin
): AnyBasePlugin => {
  const renderBase = getRenderOnlyBasePlugin(plugin);

  return renderBase && plugin.on === renderBase.on ? renderBase : plugin;
};

const matchesCachedStaticPluginKeys = (
  cachedKeys: readonly CachedBlueprintPluginKey[] | undefined,
  pluginList: readonly AnyBasePlugin[]
): boolean => {
  if (!cachedKeys || cachedKeys.length !== pluginList.length) return false;

  for (let i = 0; i < pluginList.length; i += 1) {
    const plugin = pluginList[i];
    const cached = cachedKeys[i];

    if (cached.kind === 'dynamic') {
      if (
        plugin.name !== cached.name ||
        getPluginSchemaFamily(plugin) !== cached.family
      ) {
        return false;
      }
      continue;
    }

    if (normalizeStaticRuntimePluginKey(plugin) !== cached.plugin) return false;
  }

  return true;
};

const getPluginTupleKey = (plugins: readonly BasePluginInput[]): object => {
  let node = PLUGIN_TUPLE_TRIE_ROOT;

  for (const plugin of plugins) {
    const descriptor = isNominalPluginDescriptor(plugin)
      ? (plugin as AnyBasePlugin)
      : undefined;
    const key =
      descriptor &&
      (!isStaticPluginDescriptor(descriptor) ||
        getRenderOnlyStaticBaseDescriptor(descriptor) !== undefined)
        ? (getPluginSchemaFamily(descriptor) ?? descriptor)
        : plugin;
    let next = node.children.get(key);

    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(key, next);
    }
    node = next;
  }

  node.token ??= Object.freeze({});

  return node.token;
};

const COMPILED_PLATE_BLUEPRINTS = new WeakMap<
  object,
  PlateTupleBlueprintBucket
>();

const getPlateTupleBlueprintBucket = (
  key: object
): PlateTupleBlueprintBucket => {
  let bucket = COMPILED_PLATE_BLUEPRINTS.get(key);

  if (!bucket) {
    bucket = { blueprints: [] };
    COMPILED_PLATE_BLUEPRINTS.set(key, bucket);
  }

  return bucket;
};

const isPureBlueprintData = (value: unknown, depth = 0): boolean => {
  if (value === null || value === undefined) return true;
  const kind = typeof value;

  if (
    kind === 'boolean' ||
    kind === 'number' ||
    kind === 'string' ||
    kind === 'bigint'
  ) {
    return true;
  }
  if (kind !== 'object' || depth > 6) return false;

  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isPureBlueprintData(item, depth + 1)) return false;
    }

    return true;
  }

  const proto = Object.getPrototypeOf(value);

  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;

  for (const key of Object.keys(value)) {
    if (
      !isPureBlueprintData((value as Record<string, unknown>)[key], depth + 1)
    ) {
      return false;
    }
  }

  return true;
};

const snapshotTargetPlugins = (
  targetPlugins: unknown
): readonly BlueprintTargetPluginSnapshot[] | null | undefined => {
  if (targetPlugins === undefined) return undefined;
  if (!Array.isArray(targetPlugins)) return null;

  const snapshots: BlueprintTargetPluginSnapshot[] = [];

  for (const item of targetPlugins) {
    if (typeof item === 'string') {
      snapshots.push(item);
      continue;
    }
    if (
      item &&
      typeof item === 'object' &&
      'name' in item &&
      typeof (item as { name?: unknown }).name === 'string'
    ) {
      const family =
        (isNominalPluginDescriptor(item)
          ? getPluginSchemaFamily(item)
          : undefined) ?? undefined;

      snapshots.push(
        Object.freeze({
          family,
          name: (item as { name: string }).name,
        })
      );
      continue;
    }

    return null;
  }

  return snapshots;
};

const matchesTargetPluginsSnapshot = (
  snapTargets: readonly BlueprintTargetPluginSnapshot[] | undefined,
  pluginTargets: unknown
): boolean => {
  if (snapTargets === undefined) return pluginTargets === undefined;
  if (
    !Array.isArray(pluginTargets) ||
    snapTargets.length !== pluginTargets.length
  ) {
    return false;
  }

  for (let i = 0; i < snapTargets.length; i += 1) {
    const snap = snapTargets[i];
    const right = pluginTargets[i];

    if (typeof snap === 'string') {
      if (snap !== right) return false;
      continue;
    }
    if (
      !right ||
      typeof right !== 'object' ||
      !('name' in right) ||
      (right as { name?: unknown }).name !== snap.name
    ) {
      return false;
    }
    const rightFamily =
      (isNominalPluginDescriptor(right)
        ? getPluginSchemaFamily(right)
        : undefined) ?? undefined;

    if (snap.family !== rightFamily) return false;
  }

  return true;
};

const sameBlueprintState = (a: unknown, b: unknown, depth = 0): boolean => {
  if (Object.is(a, b)) return true;
  if (depth > 6 || !a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }

  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);

  if (aIsArray || bIsArray) {
    if (!aIsArray || !bIsArray || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameBlueprintState(a[i], b[i], depth + 1)) return false;
    }

    return true;
  }

  const protoA = Object.getPrototypeOf(a);
  const protoB = Object.getPrototypeOf(b);

  if (
    (protoA !== Object.prototype && protoA !== null) ||
    (protoB !== Object.prototype && protoB !== null) ||
    protoA !== protoB ||
    Object.getOwnPropertySymbols(a).length > 0 ||
    Object.getOwnPropertySymbols(b).length > 0
  ) {
    return false;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);

  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (
      !Object.hasOwn(b, key) ||
      !sameBlueprintState(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        depth + 1
      )
    ) {
      return false;
    }
  }

  return true;
};

const matchesBlueprintPluginList = (
  snapshots: CompiledPlateBlueprintEntry['pluginSnapshots'],
  pluginList: readonly AnyBasePlugin[]
): boolean => {
  if (snapshots.length !== pluginList.length) return false;

  for (let i = 0; i < pluginList.length; i++) {
    const snap = snapshots[i];
    const plugin = pluginList[i];

    if (
      snap.name !== plugin.name ||
      snap.schema !== plugin.schema ||
      !matchesTargetPluginsSnapshot(snap.targetPlugins, plugin.targetPlugins) ||
      (typeof plugin.schema === 'function' &&
        !sameBlueprintState(snap.initialState, plugin.initialState))
    ) {
      return false;
    }
  }

  return true;
};

const createPlateSchemaPlugins = (
  editor: Editor,
  identityOptions: EditorSchemaIdentity | undefined,
  model: ReturnType<typeof compilePlateModel>,
  pluginList: readonly AnyBasePlugin[],
  runtimePlugins: readonly RuntimePluginReference[],
  publicationSchema: EditorApplicationSchema | undefined,
  pluginInputs: readonly RuntimePluginReference[],
  applicationSchema?: ReturnType<typeof compileEditorApplicationSchema>,
  applicationName?: string,
  cachedBlueprint?: CompiledPlateBlueprintEntry
): Readonly<{
  descriptorAliases?: ReadonlyMap<
    RuntimePluginReference,
    RuntimePluginReference
  >;
  entries: readonly InternalPluginPublicationEntry[];
}> => {
  const hasCompletePluginSchema =
    cachedBlueprint?.hasCompletePluginSchema ??
    containsCompleteEditorSchema(runtimePlugins);

  if (
    cachedBlueprint?.cachedStaticEntries &&
    cachedBlueprint.cachedStaticFallbackApi &&
    cachedBlueprint.cachedStaticPluginKeys &&
    cachedBlueprint.cachedStaticUpdateMethods &&
    cachedBlueprint.cachedDynamicIndices &&
    cachedBlueprint.cachedFormatPlugins &&
    cachedBlueprint.cachedRuntimeEntryOffset !== undefined &&
    matchesCachedStaticPluginKeys(
      cachedBlueprint.cachedStaticPluginKeys,
      pluginList
    ) &&
    samePluginIdentityArray(
      cachedBlueprint.cachedStaticRuntimePlugins,
      runtimePlugins
    )
  ) {
    const formatPlugins = withCompiledPlateModelCandidate(editor, model, () =>
      compilePlateFormats(editor, model, pluginList, cachedBlueprint.formats)
    );

    if (
      samePluginIdentityArray(
        cachedBlueprint.cachedFormatPlugins,
        formatPlugins
      )
    ) {
      const dynamicIndices = cachedBlueprint.cachedDynamicIndices;
      const offset = cachedBlueprint.cachedRuntimeEntryOffset;
      const cachedEntries = cachedBlueprint.cachedStaticEntries;
      let entries: readonly InternalPluginPublicationEntry[];
      let fallbackApi = cachedBlueprint.cachedStaticFallbackApi;
      let updateMethods = cachedBlueprint.cachedStaticUpdateMethods;

      if (dynamicIndices.length > 0) {
        const nextEntries = [...cachedEntries];
        const nextFallbackApi = new Map(fallbackApi);
        const lowerNodeType = (type: unknown) =>
          lowerPlateNodeType(editor, type);
        const includeSchema = !hasCompletePluginSchema;

        withCompiledPlateModelCandidate(editor, model, () => {
          for (const i of dynamicIndices) {
            const plugin = pluginList[i];
            const compiled = compilePlateRuntimePluginEntry(
              editor,
              plugin,
              model,
              lowerNodeType,
              includeSchema
            );

            nextEntries[offset + i] = compiled.entry;
            nextFallbackApi.set(plugin.name, compiled.frozenPluginApi);
          }
          if (
            cachedBlueprint.cachedDynamicHasUpdate ||
            dynamicIndices.some(
              (index) => pluginList[index]?.update !== undefined
            )
          ) {
            updateMethods = inspectPluginUpdateMethods(
              editor,
              pluginList,
              model
            );
          }
        });
        entries = Object.freeze(
          nextEntries as InternalPluginPublicationEntry[]
        );
        fallbackApi = nextFallbackApi;
      } else {
        entries = cachedEntries as readonly InternalPluginPublicationEntry[];
      }

      PENDING_PLATE_MODEL_PUBLICATION.set(editor, {
        blueprint: cachedBlueprint.publication,
        hasCompletePluginSchema,
        identityOptions,
        model,
        pluginInputs,
        pluginList,
        publicationSchema,
        publishedPluginList: undefined,
        resolveApiPublication: () =>
          resolvePlateApiPublication(editor, pluginList, fallbackApi),
        updateMethods,
      });

      return {
        descriptorAliases: collectRenderOnlyDescriptorAliases(
          pluginList,
          dynamicIndices
        ),
        entries,
      };
    }
  }

  const schemaFoundation = cachedBlueprint
    ? cachedBlueprint.schemaFoundation
    : hasCompletePluginSchema
      ? undefined
      : (() => {
          const definition = {
            groups: model.contribution.groups ?? {},
            root:
              applicationSchema?.root ??
              createPlateBlockContent({
                default: { type: 'paragraph' },
                min: 1,
              }),
          };

          return identityOptions
            ? defineEditorSchema(`schema:${identityOptions.id}`, {
                ...definition,
                id: identityOptions.id,
                version: identityOptions.version,
              })
            : defineEditorSchema('schema:derived', definition);
        })();
  const { formatPlugins, runtime } = withCompiledPlateModelCandidate(
    editor,
    model,
    () => {
      const innerRuntime = createPlateRuntimePlugins(
        editor,
        pluginList,
        model,
        (type) => lowerPlateNodeType(editor, type),
        { includeSchemaContributions: !hasCompletePluginSchema }
      );

      return {
        formatPlugins: compilePlateFormats(
          editor,
          model,
          pluginList,
          cachedBlueprint?.formats
        ),
        runtime: innerRuntime,
      };
    }
  );
  const applicationSchemaPlugin = cachedBlueprint
    ? cachedBlueprint.applicationSchemaPlugin
    : applicationSchema
      ? defineRuntimePlugin(
          `schema:application:${applicationName ?? 'editor'}`,
          {
            schema: applicationSchema.contribution,
          }
        )
      : undefined;
  PENDING_PLATE_MODEL_PUBLICATION.set(editor, {
    blueprint: cachedBlueprint?.publication,
    hasCompletePluginSchema,
    identityOptions,
    model,
    pluginInputs,
    pluginList,
    publicationSchema,
    publishedPluginList: undefined,
    resolveApiPublication: runtime.resolveApiPublication,
    updateMethods: runtime.updateMethods,
  });

  const result = Object.freeze([
    ...(schemaFoundation ? [{ plugin: schemaFoundation }] : []),
    ...runtime.entries,
    ...runtimePlugins.map((plugin) => ({ plugin })),
    ...(applicationSchemaPlugin ? [{ plugin: applicationSchemaPlugin }] : []),
    { plugin: PLATE_CORE_MODEL_PLUGIN },
    ...formatPlugins.map((plugin) => ({ plugin })),
  ]);

  if (cachedBlueprint) {
    const offset = schemaFoundation ? 1 : 0;
    const dynamicSet = new Set(runtime.dynamicIndices);
    let sanitizedEntries: ReadonlyArray<
      InternalPluginPublicationEntry | undefined
    > = result;
    let sanitizedFallbackApi = runtime.fallbackApiByPlugin;

    if (dynamicSet.size > 0) {
      sanitizedEntries = Object.freeze(
        result.map((entry, entryIndex) =>
          dynamicSet.has(entryIndex - offset) ? undefined : entry
        )
      );
      const filtered = new Map(runtime.fallbackApiByPlugin);

      for (const index of dynamicSet) filtered.delete(pluginList[index].name);
      sanitizedFallbackApi = filtered;
    }

    cachedBlueprint.cachedDynamicHasUpdate = runtime.dynamicIndices.some(
      (index) => pluginList[index]?.update !== undefined
    );
    cachedBlueprint.cachedDynamicIndices = runtime.dynamicIndices;
    cachedBlueprint.cachedFormatPlugins = formatPlugins;
    cachedBlueprint.cachedRuntimeEntryOffset = offset;
    cachedBlueprint.cachedStaticEntries = sanitizedEntries;
    cachedBlueprint.cachedStaticFallbackApi = sanitizedFallbackApi;
    cachedBlueprint.cachedStaticPluginKeys = Object.freeze(
      pluginList.map((plugin, index): CachedBlueprintPluginKey =>
        dynamicSet.has(index)
          ? Object.freeze({
              family: getPluginSchemaFamily(plugin),
              kind: 'dynamic' as const,
              name: plugin.name,
            })
          : Object.freeze({
              kind: 'static' as const,
              plugin: normalizeStaticRuntimePluginKey(plugin),
            })
      )
    );
    cachedBlueprint.cachedStaticRuntimePlugins = runtimePlugins;
    cachedBlueprint.cachedStaticUpdateMethods = runtime.updateMethods;
  }

  return {
    descriptorAliases: collectRenderOnlyDescriptorAliases(
      pluginList,
      runtime.dynamicIndices
    ),
    entries: result,
  };
};

type PendingPlateModelPublication = {
  blueprint: CompiledPlatePublicationBlueprint | undefined;
  hasCompletePluginSchema: boolean;
  identityOptions: EditorSchemaIdentity | undefined;
  model: ReturnType<typeof compilePlateModel>;
  pluginInputs: readonly RuntimePluginReference[];
  pluginList: readonly AnyBasePlugin[];
  publicationSchema: EditorApplicationSchema | undefined;
  publishedPluginList: readonly AnyBasePlugin[] | undefined;
  resolveApiPublication: ReturnType<
    typeof createPlateRuntimePlugins
  >['resolveApiPublication'];
  updateMethods: ReturnType<typeof createPlateRuntimePlugins>['updateMethods'];
};

const PENDING_PLATE_MODEL_PUBLICATION = new WeakMap<
  object,
  PendingPlateModelPublication
>();

const PLATE_CORE_MODEL_PLUGIN = defineRuntimePlugin('coreModel', {
  validate: ({ editor: activeEditor, schema: schemaApi }) => {
    const editor = activeEditor as Editor;
    const pending = PENDING_PLATE_MODEL_PUBLICATION.get(editor);

    if (!pending) return;
    const compiledSchema = getCompiledEditorSchemaFromApi(schemaApi);

    if (!compiledSchema) {
      throw new Error(
        'Generated editor validation requires a compiled schema.'
      );
    }
    if (!pending.hasCompletePluginSchema) {
      assertPlateOwnedElementTypes(pending.model, compiledSchema);
    }
    if (getPlateModelPublication(editor, compiledSchema)) return;

    const { apiByPlugin, shortcutApiByPlugin } =
      pending.resolveApiPublication();
    const publication = createPlateModelPublication(
      editor,
      pending.identityOptions ?? null,
      pending.publicationSchema,
      pending.pluginInputs,
      pending.model,
      pending.pluginList,
      schemaApi,
      apiByPlugin,
      shortcutApiByPlugin,
      pending.updateMethods,
      pending.publishedPluginList,
      pending.blueprint
    );

    pending.publishedPluginList ??= publication.pluginList;
    attachPlateModelPublication(editor, compiledSchema, publication);
  },
});

const createPlateConfiguration = (
  editor: Editor,
  identity: EditorSchemaIdentity | undefined,
  pluginList: readonly AnyBasePlugin[],
  plugins: readonly RuntimePluginReference[],
  userPlugins: readonly BasePluginInput[],
  schema?: EditorApplicationSchema,
  sourcePluginsKey?: object
) =>
  withCompiledPlatePluginCandidate(editor, pluginList, () => {
    const hasCompletePluginSchema = containsCompleteEditorSchema(plugins);
    const identityId = identity?.id;
    const identityVersion = identity?.version;
    let blueprint: CompiledPlateBlueprintEntry | undefined;

    if (sourcePluginsKey) {
      const entries =
        COMPILED_PLATE_BLUEPRINTS.get(sourcePluginsKey)?.blueprints;

      if (entries) {
        for (const entry of entries) {
          if (
            entry.schema === schema &&
            entry.hasCompletePluginSchema === hasCompletePluginSchema &&
            entry.identityId === identityId &&
            entry.identityVersion === identityVersion &&
            matchesBlueprintPluginList(entry.pluginSnapshots, pluginList)
          ) {
            blueprint = entry;
            break;
          }
        }
      }
    }

    let model: ReturnType<typeof compilePlateModel>;
    let applicationSchema: ReturnType<typeof compileEditorApplicationSchema>;

    if (blueprint) {
      ({ applicationSchema } = blueprint);
      // Each editor keeps a distinct revision token so caches keyed on
      // model.revision (such as Markdown format contexts) stay isolated.
      model = Object.freeze({
        ...blueprint.model,
        revision: Object.freeze({}),
      });
    } else {
      const authoredModel = compilePlateModel(editor);
      applicationSchema = compileEditorApplicationSchema(authoredModel, schema);
      model = applyEditorApplicationSchema(
        authoredModel,
        applicationSchema?.contribution
      );

      if (sourcePluginsKey) {
        const schemaFoundation = hasCompletePluginSchema
          ? undefined
          : (() => {
              const definition = {
                groups: model.contribution.groups ?? {},
                root:
                  applicationSchema?.root ??
                  createPlateBlockContent({
                    default: { type: 'paragraph' },
                    min: 1,
                  }),
              };

              return identity
                ? defineEditorSchema(`schema:${identity.id}`, {
                    ...definition,
                    id: identity.id,
                    version: identity.version,
                  })
                : defineEditorSchema('schema:derived', definition);
            })();
        const applicationSchemaPlugin = applicationSchema
          ? defineRuntimePlugin(
              `schema:application:${schema?.id ?? 'editor'}`,
              {
                schema: applicationSchema.contribution,
              }
            )
          : undefined;
        // Keep a separate detached revision token on the cached blueprint so
        // per-editor WeakMaps keyed on model.revision (such as COMPILED_PLATE_HTML)
        // never retain the first editor instance through the blueprint cache.
        const cachedModel = Object.freeze({
          ...model,
          revision: Object.freeze({}),
        });
        const pluginSnapshots: Array<
          CompiledPlateBlueprintEntry['pluginSnapshots'][number]
        > = [];
        let canCacheBlueprint = true;

        for (const plugin of pluginList) {
          const isFactorySchema = typeof plugin.schema === 'function';

          if (isFactorySchema && !isPureBlueprintData(plugin.initialState)) {
            canCacheBlueprint = false;
            break;
          }

          const targetPlugins = snapshotTargetPlugins(plugin.targetPlugins);

          if (targetPlugins === null) {
            canCacheBlueprint = false;
            break;
          }

          pluginSnapshots.push({
            initialState: isFactorySchema ? plugin.initialState : undefined,
            name: plugin.name,
            schema: plugin.schema,
            targetPlugins,
          });
        }

        if (canCacheBlueprint) {
          const created: CompiledPlateBlueprintEntry = {
            applicationSchema,
            applicationSchemaPlugin,
            formats: {},
            hasCompletePluginSchema,
            identityId,
            identityVersion,
            model: cachedModel,
            pluginSnapshots,
            publication: {},
            schema,
            schemaFoundation,
          };
          const bucket = getPlateTupleBlueprintBucket(sourcePluginsKey);

          if (bucket.blueprints.length < 8) {
            bucket.blueprints.push(created);
          }
          blueprint = created;
        }
      }
    }

    const modelPlugins = createPlateSchemaPlugins(
      editor,
      identity,
      model,
      pluginList,
      plugins,
      schema,
      Object.freeze([...userPlugins, ...plugins]),
      applicationSchema,
      schema?.id,
      blueprint
    );
    return Object.freeze({
      descriptorAliases: modelPlugins.descriptorAliases,
      entries: modelPlugins.entries,
      model,
    });
  });

const installPlateModelAccessors = (editor: Editor) => {
  const previousSchemaDescriptor = Object.getOwnPropertyDescriptor(
    editor.read,
    'schema'
  );
  const rawSchema = editor.read.schema;
  const schemaFacade = new Proxy(rawSchema, {
    get(target, key, receiver) {
      if (key === 'create') {
        return (
          descriptor: unknown,
          properties?: Readonly<Record<string, unknown>>
        ) => {
          if (!hasPlateSchemaDescriptorShape(descriptor)) {
            return rawSchema.create(
              descriptor as Parameters<typeof rawSchema.create>[0],
              properties
            );
          }
          const { binding } = resolvePlateSchemaDescriptor(
            editor,
            descriptor,
            true
          );

          return rawSchema.create(
            binding.elementType ??
              failInvariant('Expected value to be defined'),
            properties
          );
        };
      }
      if (key === 'allowsElementType') {
        return (
          parent: PlateSchemaDescriptor | string,
          child: PlateSchemaDescriptor | string
        ) =>
          rawSchema.allowsElementType(
            hasPlateSchemaDescriptorShape(parent)
              ? (resolvePlateSchemaDescriptor(editor, parent, true).binding
                  .elementType ?? failInvariant('Expected value to be defined'))
              : parent,
            hasPlateSchemaDescriptorShape(child)
              ? (resolvePlateSchemaDescriptor(editor, child, true).binding
                  .elementType ?? failInvariant('Expected value to be defined'))
              : child
          );
      }
      if (key === 'element') {
        return (descriptor: PlateSchemaDescriptor | string) => {
          if (!hasPlateSchemaDescriptorShape(descriptor)) {
            return rawSchema.element(descriptor);
          }
          const { binding } = resolvePlateSchemaDescriptor(
            editor,
            descriptor,
            true
          );

          return rawSchema.element(
            binding.elementType ?? failInvariant('Expected value to be defined')
          );
        };
      }
      if (key === 'isElementTypeInGroup') {
        return (descriptor: PlateSchemaDescriptor | string, group: string) =>
          rawSchema.isElementTypeInGroup(
            hasPlateSchemaDescriptorShape(descriptor)
              ? (resolvePlateSchemaDescriptor(editor, descriptor, true).binding
                  .elementType ?? failInvariant('Expected value to be defined'))
              : descriptor,
            group
          );
      }
      if (key === 'isBlockContent') {
        return (node: Parameters<typeof rawSchema.isBlock>[0]) =>
          isPlateBlockContent(rawSchema, node);
      }
      return Reflect.get(target, key, receiver);
    },
  });

  Object.defineProperty(editor.read, 'schema', {
    configurable: true,
    enumerable: true,
    value: schemaFacade,
  });

  return () => {
    if (previousSchemaDescriptor) {
      Object.defineProperty(editor.read, 'schema', previousSchemaDescriptor);
    } else {
      Reflect.deleteProperty(editor.read, 'schema');
    }
  };
};

const buildPlatePortalCandidatesMap = (
  descriptors: readonly AnyBasePlugin[],
  base?: PlatePortalCandidatesMap
): PlatePortalCandidatesMap => {
  const candidates = new Map<
    RuntimePluginReference,
    typeof createPlatePluginPortal
  >(base);

  for (const descriptor of descriptors) {
    candidates.set(descriptor, createPlatePluginPortal);
    for (const source of getPluginSourceReferences(descriptor)) {
      candidates.set(source, createPlatePluginPortal);
    }
  }

  return candidates;
};

let cachedBaseCore:
  | Readonly<{
      candidates: readonly AnyBasePlugin[];
      portalMap: PlatePortalCandidatesMap;
      sources: readonly AnyBasePlugin[];
    }>
  | undefined;

const getPlateSourceCandidatesAndPortalMap = (
  sources: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    user: readonly AnyBasePlugin[];
  }>,
  bucket: PlateTupleBlueprintBucket
) => {
  if (
    bucket.lastSourceCandidates &&
    bucket.lastPortalCandidatesMap &&
    samePluginIdentityArray(bucket.lastUserSources, sources.user)
  ) {
    return {
      portalCandidatesMap: bucket.lastPortalCandidatesMap,
      sourceCandidates: bucket.lastSourceCandidates,
    };
  }

  if (
    !cachedBaseCore ||
    !samePluginIdentityArray(cachedBaseCore.sources, sources.baseCore)
  ) {
    const candidates = collectPlatePluginSourceCandidates({
      baseCore: sources.baseCore,
    });

    cachedBaseCore = {
      candidates,
      portalMap: buildPlatePortalCandidatesMap(candidates),
      sources: sources.baseCore,
    };
  }

  if (sources.user.length === 0) {
    bucket.lastUserSources = sources.user;
    bucket.lastSourceCandidates = cachedBaseCore.candidates;
    bucket.lastPortalCandidatesMap = cachedBaseCore.portalMap;

    return {
      portalCandidatesMap: cachedBaseCore.portalMap,
      sourceCandidates: cachedBaseCore.candidates,
    };
  }

  const seen = new WeakSet<object>(cachedBaseCore.candidates);
  const extraDescriptors: AnyBasePlugin[] = [];
  const mergedCandidates = [...cachedBaseCore.candidates];

  for (const descriptor of collectPlatePluginSourceCandidates(sources.user)) {
    if (seen.has(descriptor)) continue;
    seen.add(descriptor);
    mergedCandidates.push(descriptor);
    extraDescriptors.push(descriptor);
  }

  const sourceCandidates = Object.freeze(mergedCandidates);
  const portalCandidatesMap =
    extraDescriptors.length === 0
      ? cachedBaseCore.portalMap
      : buildPlatePortalCandidatesMap(
          extraDescriptors,
          cachedBaseCore.portalMap
        );

  if (
    sources.user.every(
      (plugin) =>
        isStaticPluginDescriptor(plugin) &&
        getRenderOnlyStaticBaseDescriptor(plugin) === undefined
    )
  ) {
    bucket.lastUserSources = sources.user;
    bucket.lastSourceCandidates = sourceCandidates;
    bucket.lastPortalCandidatesMap = portalCandidatesMap;
  }

  return { portalCandidatesMap, sourceCandidates };
};

const installPlateRuntimePlugins = (
  editor: Editor,
  identity: EditorSchemaIdentity | undefined,
  plugins: readonly RuntimePluginReference[],
  userPlugins: readonly BasePluginInput[],
  initialization?: Readonly<{
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput;
    trustedSharedSource?: Editor;
  }>,
  schema?: EditorApplicationSchema,
  sourcePluginsKey?: object
) => {
  let restoreModelAccessors: (() => void) | undefined;

  try {
    const configuration = createPlateConfiguration(
      editor,
      identity,
      getPlateRuntime(editor).pluginList,
      plugins,
      userPlugins,
      schema,
      sourcePluginsKey
    );

    withCompiledPlateModelCandidate(editor, configuration.model, () => {
      restoreModelAccessors = installPlateModelAccessors(editor);
      initializePluginEntries<RuntimeEditor<any, any>>(
        editor,
        configuration.entries,
        {
          descriptorAliases: configuration.descriptorAliases,
          initialSelection: initialization?.initialSelection,
          initialValue: initialization?.initialValue,
          trustedSharedSource: initialization?.trustedSharedSource as
            | RuntimeEditor<any, any>
            | undefined,
        }
      );
    });
  } catch (error) {
    restoreModelAccessors?.();
    throw error;
  }
};

export type EditorOptions<
  TPlugins extends readonly RuntimePluginReference[] = readonly [],
> = {
  /**
   * Unique identifier for the editor instance. Without one, the editor gets a
   * generated id.
   */
  id?: string;
  /**
   * The user this editor writes and comments as, recorded as the author of
   * authored changes. Without a `userId`, the editor writes as the local user,
   * `'local'`; pass one whenever more than one person writes the document. A
   * `userId` that contains a NUL character throws.
   */
  userId?: string;
  /**
   * Specifies the maximum number of characters allowed in the editor. When the
   * limit is reached, further input will be prevented.
   */
  maxLength?: number;
  /**
   * Array of plugins to be loaded into the editor. Plugins extend the editor's
   * functionality and define custom behavior.
   */
  plugins?: TPlugins;
  /**
   * Editor read-only initial state. For dynamic read-only control, use the
   * `Plate.readOnly` prop instead.
   *
   * @default false
   */
  readOnly?: boolean;
  /** Application-owned schema policy and optional persisted lineage. */
  schema?: EditorApplicationSchema;
  /**
   * Where the caret starts: a selection, the document's `'start'` or `'end'`,
   * or `null` for no caret. When omitted, the editor starts at the caret a
   * persisted `initialValue` saved, or with no caret.
   */
  initialSelection?: PersistedSelection;
};

const assertNoPlatePluginInput = (
  input: unknown,
  seen = new Set<unknown>()
): void => {
  if (input == null || typeof input !== 'object' || seen.has(input)) return;
  seen.add(input);
  if (Array.isArray(input)) {
    for (const item of input) {
      assertNoPlatePluginInput(item, seen);
    }
    return;
  }
  if (isNominalPluginDescriptor(input)) {
    throw new Error(
      `Plate plugin "${input.name}" cannot be installed or reconfigured at runtime. Pass it to createEditor({ plugins }) and update its runtime state with store.set({ ... }).`
    );
  }
  const compartmentInput = getPluginCompartmentInput(
    input as RuntimePluginReference
  );
  if (compartmentInput !== undefined) {
    assertNoPlatePluginInput(compartmentInput, seen);
  }
  if (
    isRuntimePlugin(input) &&
    'dependencies' in input &&
    Array.isArray((input as { dependencies?: unknown }).dependencies)
  ) {
    assertNoPlatePluginInput(
      (input as { dependencies: readonly unknown[] }).dependencies,
      seen
    );
  }
};

const partitionPluginInputs = (
  plugins: readonly RuntimePluginReference[]
): Readonly<{
  plate: readonly BasePluginInput[];
  runtime: readonly RuntimePluginReference[];
}> => {
  const plate: BasePluginInput[] = [];
  const runtime: RuntimePluginReference[] = [];

  for (const plugin of plugins) {
    if (isNominalPluginDescriptor(plugin)) {
      plate.push(plugin as BasePluginInput);
    } else {
      assertNoPlatePluginInput(plugin);
      runtime.push(plugin);
    }
  }

  return Object.freeze({
    plate: Object.freeze(plate),
    runtime: Object.freeze(runtime),
  });
};

const prepareInitialPlatePlugins = (
  editor: Editor,
  {
    plugins = [],
    schema,
  }: Pick<EditorOptions<readonly BasePluginInput[]>, 'schema'> & {
    plugins?: readonly BasePluginInput[];
  }
) => {
  const identity = getEditorSchemaIdentity(schema);
  const sourcePluginsKey = getPluginTupleKey(plugins);
  const sourcePlugins = snapshotPlatePluginSources({
    baseCore: getCorePlugins(),
    user: plugins,
  });
  const bucket = getPlateTupleBlueprintBucket(sourcePluginsKey);
  const { portalCandidatesMap, sourceCandidates } =
    getPlateSourceCandidatesAndPortalMap(sourcePlugins, bucket);
  const applicationPolicy = schema;
  let restoreStateViewTransform: (() => void) | undefined;
  let restoreTransactionViewTransform: (() => void) | undefined;

  const restore = () => {
    restoreStateViewTransform?.();
    restoreTransactionViewTransform?.();
    clearPlateModelPublication(editor);
    clearPluginStores(editor);
  };

  try {
    withPluginPortalCandidates(editor, portalCandidatesMap, () =>
      withEditorApplicationSchemaCandidate(
        editor,
        applicationPolicy,
        sourceCandidates,
        () => resolvePlugins(editor, sourcePlugins, sourceCandidates)
      )
    );
    restoreStateViewTransform = setEditorStateViewTransform(editor, (state) => {
      registerPlateStateViewEditor(state, editor);
      if (typeof state.schema === 'object' && state.schema !== null) {
        registerPlateStateViewEditor(state.schema, editor);
      }
      for (const [key, optionIndexes] of [
        ['nodes', STATE_NODE_OPTION_INDEXES],
        ['selection', SELECTION_OPTION_INDEXES],
      ] as const) {
        const group = state[key];

        if (
          (typeof group === 'object' && group !== null) ||
          typeof group === 'function'
        ) {
          const proxied = createPlateNodeOptionsProxy(
            editor,
            group,
            optionIndexes
          );

          state[key] = proxied;
          if (key === 'nodes') {
            registerPlateStateViewEditor(proxied, editor);
          }
        }
      }
    });
    restoreTransactionViewTransform = setEditorTransactionViewTransform(
      editor,
      (transaction) => {
        for (const [key, optionIndexes] of [
          ['blocks', BLOCK_OPTION_INDEXES],
          ['nodes', TRANSACTION_NODE_OPTION_INDEXES],
          ['selection', SELECTION_OPTION_INDEXES],
        ] as const) {
          const group = transaction[key];

          if (
            (typeof group === 'object' && group !== null) ||
            typeof group === 'function'
          ) {
            transaction[key] = createPlateNodeOptionsProxy(
              editor,
              group,
              optionIndexes
            );
          }
        }
      }
    );
    return {
      identity,
      restore,
      sourcePlugins,
      sourcePluginsKey,
      userPlugins: sourcePlugins.user,
      withSchemaCandidate: <T>(run: () => T): T =>
        withPluginPortalCandidates(editor, portalCandidatesMap, () =>
          withEditorApplicationSchemaCandidate(
            editor,
            applicationPolicy,
            sourceCandidates,
            run
          )
        ),
    };
  } catch (error) {
    restore();
    throw error;
  }
};

/** @internal */
export { readEditorOptions };

type BuildEditorOptions<TEditor extends Editor> = EditorOptions<
  readonly RuntimePluginReference[]
> & {
  clipboardFormatKey?: string;
  initialValue?:
    | ((context: { editor: TEditor }) => InitialValue)
    | InitialValue;
  lifecycleErrorSink?: EditorLifecycleErrorSink<TEditor>;
  trustedSharedSource?: Editor;
};

/** @internal */
export const buildEditor = <TEditor extends Editor = Editor>(
  options: BuildEditorOptions<TEditor>,
  dormant: boolean | 'branch' = false
): Editor => {
  const {
    clipboardFormatKey,
    id,
    initialValue,
    initialSelection,
    lifecycleErrorSink,
    maxLength,
    plugins = [],
    readOnly,
    schema,
    trustedSharedSource,
    userId,
  } = options;
  const editorUserId = resolveEditorUserId(userId);
  const runtimeOptions = {
    id,
    lifecycleErrorSink: lifecycleErrorSink as
      | EditorLifecycleErrorSink
      | undefined,
    maxLength,
    readOnly,
  };
  const editor = (dormant === 'branch'
    ? createBranchEditor(runtimeOptions)
    : dormant
      ? createDormantEditor(runtimeOptions)
      : createPliteEditor(runtimeOptions)) as unknown as Editor;

  setEditorPluginInputValidator(editor, assertNoPlatePluginInput);

  defineEditorUser(editor, editorUserId);
  setEditorDefaultAuthor(editor, peekEditorAuthor);
  if (clipboardFormatKey !== undefined) {
    setPlateClipboardFormatKey(editor, clipboardFormatKey);
  }
  const pluginInputs = partitionPluginInputs(plugins);
  let prepared: ReturnType<typeof prepareInitialPlatePlugins> | undefined;

  try {
    prepared = prepareInitialPlatePlugins(editor, {
      plugins: pluginInputs.plate,
      schema,
    });
    const { identity, sourcePluginsKey, userPlugins } = prepared;

    prepared.withSchemaCandidate(() => {
      installPlateRuntimePlugins(
        editor,
        identity
          ? Object.freeze({
              id: identity.id,
              version: identity.version,
            })
          : undefined,
        pluginInputs.runtime,
        userPlugins,
        trustedSharedSource !== undefined
          ? {
              ...(initialSelection !== undefined ? { initialSelection } : {}),
              trustedSharedSource,
            }
          : initialValue === undefined
            ? initialSelection === undefined
              ? undefined
              : { initialSelection }
            : {
                initialValue: () =>
                  resolveBaseInitialValue(editor, {
                    initialSelection,
                    initialValue:
                      typeof initialValue === 'function'
                        ? () => initialValue({ editor: editor as TEditor })
                        : initialValue,
                  }),
              },
        schema,
        sourcePluginsKey
      );
    });

    registerEditorBranchFactory(
      editor,
      (branchInput: EditorBranchFactoryInput) => {
        const dynamicRuntimePlugins = getBranchDynamicPluginInputs(
          branchInput.sourceOwner
        ) as readonly RuntimePluginReference[];
        const branchPlugins =
          dynamicRuntimePlugins.length > 0
            ? [...plugins, ...dynamicRuntimePlugins]
            : plugins;
        const branchEditor = buildEditor(
          {
            ...(clipboardFormatKey !== undefined ? { clipboardFormatKey } : {}),
            ...(branchInput.id !== undefined ? { id: branchInput.id } : {}),
            ...(branchInput.initialSelection !== undefined
              ? { initialSelection: branchInput.initialSelection }
              : {}),
            ...(branchInput.trustedSharedSource
              ? {
                  trustedSharedSource:
                    branchInput.trustedSharedSource as Editor,
                }
              : { initialValue: branchInput.initialValue }),
            ...(lifecycleErrorSink !== undefined ? { lifecycleErrorSink } : {}),
            ...(maxLength !== undefined ? { maxLength } : {}),
            plugins: branchPlugins,
            readOnly: false,
            ...(schema !== undefined ? { schema } : {}),
            userId: editorUserId,
          },
          'branch'
        );

        copyPluginStores(branchInput.sourceOwner, branchEditor);

        return branchEditor;
      }
    );

    return editor;
  } catch (error) {
    prepared?.restore();
    throw error;
  } finally {
    clearPlateRuntimeCandidate(editor);
  }
};

/** Detached schema and plugin facts emitted by `compileEditor`. */
export type EditorCompilation = Readonly<{
  bindings: ReadonlyArray<
    Readonly<{
      key?: string;
      name: string;
      type?: string;
    }>
  >;
  schema: EditorSchemaContract;
}>;

/** @internal */
export type PlateEditorTargetCompilation = Readonly<{
  artifact: EditorCompilation;
  authored?: NativeAuthoredDocumentCapability;
  fields: ReadonlyArray<EditorStateField<any>>;
  modelBindings: readonly CompiledModelBinding[];
  schema: CompiledEditorSchema;
}>;

type PlateEditorTargetCompilationContext = PlateEditorTargetCompilation &
  Readonly<{ editor: Editor }>;

const withPlateEditorTargetCompilation = <T>(
  options: Pick<
    EditorOptions<readonly RuntimePluginReference[]>,
    'plugins' | 'schema'
  >,
  run: (context: PlateEditorTargetCompilationContext) => T
): T => {
  const editor = createPliteEditor() as unknown as Editor;
  const pluginInputs = partitionPluginInputs(options.plugins ?? []);
  let prepared: ReturnType<typeof prepareInitialPlatePlugins> | undefined;

  try {
    const current = prepareInitialPlatePlugins(editor, {
      plugins: pluginInputs.plate,
      schema: options.schema,
    });

    prepared = current;

    return current.withSchemaCandidate(() => {
      const configuration = createPlateConfiguration(
        editor,
        current.identity,
        getPlateRuntime(editor).pluginList,
        pluginInputs.runtime,
        current.userPlugins,
        options.schema,
        current.sourcePluginsKey
      );
      return withCompiledPlateModelCandidate(editor, configuration.model, () =>
        withCompiledEditorSchemaCapabilityEntries(
          editor,
          configuration.entries,
          (capability) => {
            const publication = getPlateModelPublication(
              editor,
              capability.schema
            );

            if (!publication) {
              throw new Error(
                'Editor compilation requires a validated Plate model.'
              );
            }
            const artifact: EditorCompilation = Object.freeze({
              bindings: Object.freeze(
                publication.model.bindings.map((binding) =>
                  Object.freeze({
                    ...(binding.propertyKey
                      ? { key: binding.propertyKey }
                      : {}),
                    name: binding.name,
                    ...(binding.elementType
                      ? { type: binding.elementType }
                      : {}),
                  })
                )
              ),
              schema: capability.contract,
            });

            return withPlateModelPublicationSchema(
              editor,
              capability.schema,
              () =>
                run(
                  Object.freeze({
                    artifact,
                    ...(capability.authored
                      ? { authored: capability.authored }
                      : {}),
                    editor,
                    fields: capability.fields,
                    modelBindings: publication.model.bindings,
                    schema: capability.schema,
                  })
                )
            );
          }
        )
      );
    });
  } finally {
    prepared?.restore();
    clearPlateRuntimeCandidate(editor);
  }
};

/** @internal */
export const compilePlateEditorTarget = (
  options: Pick<
    EditorOptions<readonly RuntimePluginReference[]>,
    'plugins' | 'schema'
  >
): PlateEditorTargetCompilation =>
  withPlateEditorTargetCompilation(options, ({ editor: _editor, ...result }) =>
    Object.freeze(result)
  );

const projectFormatDocument = (
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  authored: NativeAuthoredDocumentCapability | undefined,
  schema: CompiledEditorSchema
): AuthoredDocumentProjection => {
  const unchanged = Object.freeze({
    diagnostics: Object.freeze([]),
    document,
    ok: true as const,
    pending: 0,
  });

  // A projection can arrive from a request body, so a value outside the type
  // refuses instead of reading as no projection.
  const resolvedProjection = resolveFormatProjection(projection);

  if (!authored) return unchanged;
  if (!resolvedProjection) {
    if (authored.pending(document) > 0) {
      throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
    }

    return unchanged;
  }

  const projected = authored.project(document, resolvedProjection, schema);

  if (!projected.ok) {
    throw new EditorSchemaValidationError(projected.diagnostics[0].message);
  }

  return projected;
};

/** @internal */
export const projectPlateFormatDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  skipInitialAssert = false
): AuthoredDocumentProjection => {
  const resolvedProjection = resolveFormatProjection(projection);
  const schema: EditorStateSchemaApi = editor.read.schema;
  const project = () => {
    const projected = projectFormatDocument(
      document,
      resolvedProjection,
      getEditorAuthoredDocumentCapability(editor),
      getCompiledEditorSchema(editor)
    );

    if (projected.document !== document) {
      schema.assertDocument(projected.document);
    }

    return projected;
  };

  if (skipInitialAssert) return project();

  return readingCovered({
    cover: () => schema.assertDocument(document),
    read: project,
  });
};

/** @internal */
export const withProjectedFormatEditor = <T>(
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  read: (
    view: Editor,
    state: EditorCoreStateView,
    document: EditorDocumentValue,
    diagnostics: readonly AuthoredProjectionDiagnostic[]
  ) => T
): T => {
  const projected = projectPlateFormatDocument(editor, document, projection);
  const view = projectEditorView(getPlateRuntimeOwner(editor), {
    document: projected.document,
  });

  return view.read((state) =>
    read(view, state, projected.document, projected.diagnostics)
  );
};

/** Run one format conversion against compiled plugin/schema facts without activation. @internal */
export const withPlateFormatCompilation = <T>(
  options: Pick<
    EditorOptions<readonly RuntimePluginReference[]>,
    'plugins' | 'schema'
  >,
  run: (
    context: Readonly<{
      assertDocument: (document: EditorDocumentValue) => Readonly<{
        document: EditorDocumentValue;
        schema: EditorStateSchemaApi;
      }>;
      authored: NativeAuthoredDocumentCapability | undefined;
      editor: Editor;
      readState: <R>(read: (state: EditorCoreStateView) => R) => R;
      readDocument: <R>(
        document: EditorDocumentValue,
        projection: 'accepted' | 'proposed' | undefined,
        read: (
          state: EditorCoreStateView,
          document: EditorDocumentValue,
          diagnostics: readonly AuthoredProjectionDiagnostic[]
        ) => R
      ) => R;
      schema: CompiledEditorSchema;
    }>
  ) => T
): T =>
  withPlateEditorTargetCompilation(options, ({ authored, editor, schema }) => {
    const emptyDocument = Object.freeze({
      children: Object.freeze([]),
    }) as EditorDocumentValue;
    const detachedSchema: ReturnType<typeof createDetachedEditorSchema> =
      createDetachedEditorSchema(schema, emptyDocument);

    return run(
      Object.freeze({
        assertDocument: (document) => {
          detachedSchema.assertDocument(document);
          const owned = cloneEditorJsonValue(document);
          const operationSchema = createDetachedEditorSchema(schema, owned);

          return Object.freeze({
            document: owned,
            schema: operationSchema,
          });
        },
        authored,
        editor,
        readState: (read) =>
          editor.read((state) =>
            read(
              Object.freeze({
                ...state,
                persisted: (
                  persistedOptions?: Readonly<{ selection?: boolean }>
                ) =>
                  Object.freeze({
                    document: emptyDocument,
                    schema: detachedSchema.identity(),
                    ...(persistedOptions?.selection ? { selection: null } : {}),
                  }) as ReturnType<EditorCoreStateView['persisted']>,
                schema: detachedSchema,
              }) satisfies EditorCoreStateView
            )
          ),
        readDocument: (document, projection, read) => {
          const resolvedProjection = resolveFormatProjection(projection);

          detachedSchema.assertDocument(document);
          const projected = projectFormatDocument(
            document,
            resolvedProjection,
            authored,
            schema
          );
          const owned = cloneEditorJsonValue(projected.document);
          const operationSchema: ReturnType<typeof createDetachedEditorSchema> =
            createDetachedEditorSchema(schema, owned);

          if (projected.document !== document) {
            operationSchema.assertDocument(owned);
          }

          return withEditorDocumentProjection(editor, owned, () =>
            editor.read((state) => {
              const detachedState = Object.freeze({
                ...state,
                persisted: (
                  persistedOptions?: Readonly<{ selection?: boolean }>
                ) =>
                  Object.freeze({
                    document: owned,
                    schema: operationSchema.identity(),
                    ...(persistedOptions?.selection ? { selection: null } : {}),
                  }) as ReturnType<EditorCoreStateView['persisted']>,
                schema: operationSchema,
                value: () => owned as ReturnType<EditorCoreStateView['value']>,
              }) satisfies EditorCoreStateView;

              return read(detachedState, owned, projected.diagnostics);
            })
          );
        },
        schema,
      })
    );
  });

/** @internal */
export const compilePlateEditor = (
  options: Pick<
    EditorOptions<readonly RuntimePluginReference[]>,
    'plugins' | 'schema'
  >
): EditorCompilation => compilePlateEditorTarget(options).artifact;

type IsUnion<T, U = T> = T extends unknown
  ? [U] extends [T]
    ? false
    : true
  : false;

type PluginSlotTag<P> =
  P extends Readonly<{ name: infer TName extends string }>
    ? [InferEnabled<InternalPluginDefinitionOf<P>>] extends [false]
      ? `${TName}:disabled`
      : TName
    : P;

type GuaranteedTupleElements<
  T extends readonly unknown[],
  Acc extends readonly unknown[] = readonly [],
> = T extends readonly [infer Head, ...infer Tail]
  ? IsUnion<PluginSlotTag<Head>> extends true
    ? GuaranteedTupleElements<Tail, Acc>
    : GuaranteedTupleElements<Tail, readonly [...Acc, Head]>
  : Acc;

type GuaranteedBranchPlugins<T extends readonly unknown[]> =
  number extends T['length'] ? T : GuaranteedTupleElements<T>;

type CommonPluginElement<
  TPlugins extends readonly unknown[],
  TElement = TPlugins[number],
> = TElement extends unknown
  ? (
      TPlugins extends readonly unknown[]
        ? [TElement] extends [GuaranteedBranchPlugins<TPlugins>[number]]
          ? true
          : false
        : never
    ) extends true
    ? TElement
    : never
  : never;

/** @internal */
export type GuaranteedPlugins<
  TPlugins extends readonly RuntimePluginReference[],
> =
  IsUnion<TPlugins> extends true
    ? [CommonPluginElement<TPlugins>] extends [never]
      ? readonly []
      : ReadonlyArray<CommonPluginElement<TPlugins>>
    : GuaranteedBranchPlugins<TPlugins>;

type HeadlessEditorResult<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = Editor<
  Value,
  RuntimePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
  PlatePluginsFromTuple<GuaranteedPlugins<TPlugins>>,
  TSchema
>;

type HeadlessEditorCallbacks<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = {
  /**
   * Complete editor document, persisted document envelope, or primary-root
   * array shorthand. Persisted envelopes must match the compiled current
   * schema identity.
   *
   * Omit this option to start from the schema's default primary-root child.
   */
  initialValue?:
    | ((context: {
        editor: HeadlessEditorResult<TPlugins, TSchema>;
      }) => InitialValue)
    | InitialValue;
  /**
   * Receives errors the editor catches so they cannot stop it: throws from
   * plugin lifecycle observers, history replays and their handlers,
   * data-transfer formats, external text adapters and pagination, and reports
   * from the `renderElement` check. With no sink, each one goes to
   * `reportError` as one `Error` that names its source, or to `console.error`
   * where `reportError` does not exist.
   */
  lifecycleErrorSink?: EditorLifecycleErrorSink<
    HeadlessEditorResult<TPlugins, TSchema>
  >;
};

export type CreateEditorOptions<
  TPlugins extends readonly RuntimePluginReference[] =
    readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined =
    | EditorApplicationSchema
    | undefined,
> = Partial<Omit<EditorOptions<TPlugins>, 'id' | 'plugins' | 'schema'>> & {
  /** Stable logical identity for the created editor. */
  id?: string;
  /**
   * Array of plugins to be loaded into the editor. Plugins extend the editor's
   * functionality and define custom behavior.
   */
  plugins?: TPlugins;
  schema?: TSchema;
} & HeadlessEditorCallbacks<readonly [], EditorApplicationSchema | undefined>;

type RequiredSchemaHeadlessEditorOptions<
  TSchema extends EditorApplicationSchema | undefined,
> = Omit<
  CreateEditorOptions<readonly [], TSchema>,
  'initialValue' | 'lifecycleErrorSink' | 'plugins' | 'schema'
> & {
  plugins?: undefined;
  schema: TSchema;
} & HeadlessEditorCallbacks<readonly [], TSchema>;

type RequiredPluginHeadlessEditorOptions<
  TPlugins extends readonly RuntimePluginReference[],
  TSchema extends EditorApplicationSchema | undefined,
> = Omit<
  CreateEditorOptions<TPlugins, TSchema>,
  'initialValue' | 'lifecycleErrorSink' | 'plugins'
> & {
  plugins: TPlugins;
} & HeadlessEditorCallbacks<TPlugins, TSchema>;

/** @internal */
export const EDITOR_OPTION_KEYS = {
  id: true,
  initialSelection: true,
  initialValue: true,
  lifecycleErrorSink: true,
  maxLength: true,
  plugins: true,
  readOnly: true,
  schema: true,
  userId: true,
} satisfies Record<keyof CreateEditorOptions, true>;

export type PlatePluginsFromTuple<TPlugins extends readonly unknown[]> = [
  TPlugins[number],
] extends [BasePluginInput]
  ? Extract<TPlugins, readonly BasePluginInput[]>
  : [Extract<TPlugins[number], BasePluginInput>] extends [never]
    ? readonly []
    : number extends TPlugins['length']
      ? ReadonlyArray<Extract<TPlugins[number], BasePluginInput>>
      : TPlugins extends readonly [infer TPlugin, ...infer TRest]
        ? TPlugin extends BasePluginInput
          ? readonly [TPlugin, ...PlatePluginsFromTuple<TRest>]
          : PlatePluginsFromTuple<TRest>
        : readonly [];

/** Keep only descriptors authored for the substrate runtime. */
export type RuntimePluginsFromTuple<TPlugins extends readonly unknown[]> = [
  TPlugins[number],
] extends [BasePluginInput]
  ? readonly []
  : [Extract<TPlugins[number], BasePluginInput>] extends [never]
    ? TPlugins
    : number extends TPlugins['length']
      ? ReadonlyArray<Exclude<TPlugins[number], BasePluginInput>>
      : TPlugins extends readonly [infer TPlugin, ...infer TRest]
        ? TPlugin extends BasePluginInput
          ? RuntimePluginsFromTuple<TRest>
          : TPlugin extends RuntimePluginReference
            ? readonly [TPlugin, ...RuntimePluginsFromTuple<TRest>]
            : RuntimePluginsFromTuple<TRest>
        : readonly [];

/**
 * Creates a base Plate editor (non-React version).
 *
 * This function creates a fully configured Plate editor for
 * non-React environments or server-side contexts. It applies the specified
 * plugins and configuration to create a functional editor.
 *
 * Examples:
 *
 * ```ts
 * const editor = createEditor({
 *   plugins: [ParagraphPlugin, HeadingPlugin],
 *   initialValue: [{ type: 'paragraph', children: [{ text: 'Hello world!' }] }],
 * });
 *
 * // Editor with custom configuration
 * const editor = createEditor({
 *   plugins: [ParagraphPlugin],
 *   maxLength: 1000,
 *   initialSelection: 'end',
 * });
 *
 * // Server-side editor with feature-owned HTML conversion
 * const editor = createEditor({
 *   plugins: [ParagraphPlugin, HtmlPlugin],
 *   initialValue: ({ editor }) => {
 *     const result = editor.api.html.parse('<p>HTML content</p>');
 *
 *     if (!result.ok) throw new Error(result.diagnostics[0].message);
 *
 *     return result.document;
 *   },
 * });
 *
 * // Name the schema only when persisted or collaborative state needs lineage.
 * const persistedEditor = createEditor({
 *   schema: { id: 'acme-document', version: 1 },
 * });
 * ```
 *
 * @see `createEditor` from `platejs/react` for the React version.
 * @see {@link useCreateEditor} for a memoized React version.
 */
export function createEditor(
  options?: CreateEditorOptions<readonly [], undefined>
): HeadlessEditorResult<readonly [], undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredPluginHeadlessEditorOptions<TPlugins, TSchema> & {
    schema: TSchema;
  }
): HeadlessEditorResult<TPlugins, TSchema>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginHeadlessEditorOptions<TPlugins, undefined> & {
    schema?: undefined;
  }
): HeadlessEditorResult<TPlugins, undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: RequiredPluginHeadlessEditorOptions<
    TPlugins,
    EditorApplicationSchema | undefined
  >
): HeadlessEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function createEditor<
  const TPlugins extends readonly RuntimePluginReference[],
>(
  options: CreateEditorOptions<TPlugins> & { plugins: TPlugins }
): HeadlessEditorResult<TPlugins, EditorApplicationSchema | undefined>;
export function createEditor<
  const TSchema extends EditorApplicationSchema | undefined,
>(
  options: RequiredSchemaHeadlessEditorOptions<TSchema>
): HeadlessEditorResult<readonly [], TSchema>;
export function createEditor(
  options: CreateEditorOptions | undefined
): HeadlessEditorResult<readonly [], undefined>;
export function createEditor(options: unknown = {}): unknown {
  return buildEditor(
    readEditorOptions(options as CreateEditorOptions, EDITOR_OPTION_KEYS)
  );
}
