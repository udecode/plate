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
  type EditorCreateUnknownRecordsPolicy,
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
  type NativeAuthoredDocumentCapability,
  type Node,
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
  type SnapshotInput,
  type Value,
  withCompiledEditorSchemaCapabilityEntries,
  withEditorDocumentProjection,
  withPluginPortalCandidates,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import { compilePlateFormats } from '../../internal/plugin/compilePlateFormats';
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
import { createMutableResolvedInputRulesMeta } from '../../internal/plugin/compilePluginInputMaps';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  resolveFormatProjection,
} from '../../internal/plugin/conversionLaws';
import {
  instantiateStructuralWarmPlateModelPublication,
  instantiateWarmPlateModelPublication,
  type PlatePublicationCore,
} from '../../internal/plugin/createPlateModelPublication';
import {
  clearPlateRuntimeCandidate,
  getPlateRuntimeOwner,
  type PlateRuntime,
  setPlateRuntimeCandidate,
} from '../../internal/plugin/plateRuntime';
import {
  getRenderOnlyBasePlugin,
  getRenderOnlyStaticBaseDescriptor,
  isStaticPluginDescriptor,
  isStaticResolvedPlugin,
} from '../../internal/plugin/pluginResolutionCache.internal';
import {
  clearPluginStores,
  copyPluginStores,
  setLazyPluginStoreMap,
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
  getPluginDescriptorMetadata,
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
import {
  bindValidatedPlateHtmlFormat,
  type CompiledHtmlPlan,
  validateCompiledPlateHtmlFormat,
} from '../plugins/html/HtmlPlugin';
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

type PlatePortalCandidatesMap = ReadonlyMap<
  RuntimePluginReference,
  typeof createPlatePluginPortal
>;

type PlateKernelBlueprint = Readonly<{
  baseCore: readonly AnyBasePlugin[];
  candidateRuntime: PlateRuntime;
  compiledSchemaElements: object;
  descriptorAliases?: ReadonlyMap<
    RuntimePluginReference,
    RuntimePluginReference
  >;
  entries: readonly InternalPluginPublicationEntry[];
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  hasCompletePluginSchema: boolean;
  identityId?: string;
  identityVersion?: number;
  model: ReturnType<typeof compilePlateModel>;
  portalCandidatesMap: PlatePortalCandidatesMap;
  publicationCore: PlatePublicationCore;
  rawUserPlugins: readonly BasePluginInput[];
  schema?: EditorApplicationSchema;
  sourceCandidates: readonly AnyBasePlugin[];
  userPlugins: readonly AnyBasePlugin[];
  validatedHtmlPlan: CompiledHtmlPlan;
}>;

type StructuralPluginSlot =
  | Readonly<{
      family: object | null;
      hasDecorate: boolean;
      hasUpdate: boolean;
      kind: 'dynamic';
      name: string;
    }>
  | Readonly<{
      kind: 'renderOnly';
      name: string;
      renderBase: AnyBasePlugin;
    }>
  | Readonly<{
      kind: 'static';
      name: string;
      plugin: AnyBasePlugin;
    }>;

type PlateStructuralBlueprint = Readonly<{
  applicationSchemaPlugin?: RuntimePluginReference;
  baseCore: readonly AnyBasePlugin[];
  basePublishedList: ReadonlyArray<AnyBasePlugin | null>;
  compiledSchemaElements: object;
  formatPlugins: readonly RuntimePluginReference[];
  hasCompletePluginSchema: boolean;
  identityId?: string;
  identityVersion?: number;
  model: ReturnType<typeof compilePlateModel>;
  publicationCore: PlatePublicationCore;
  schema?: EditorApplicationSchema;
  schemaFoundation?: RuntimePluginReference;
  slots: readonly StructuralPluginSlot[];
  updateMethods: Readonly<Record<string, readonly string[]>>;
  validatedHtmlPlan: CompiledHtmlPlan;
}>;

type PlateKernelBlueprintDraft = Readonly<{
  applicationSchemaPlugin?: RuntimePluginReference;
  baseCore: readonly AnyBasePlugin[];
  bucket: PlateTupleBlueprintBucket;
  canCacheExactWarm: boolean;
  descriptorAliases?: ReadonlyMap<
    RuntimePluginReference,
    RuntimePluginReference
  >;
  entries: readonly InternalPluginPublicationEntry[];
  exactWarmBucket?: PlateKernelBlueprint[];
  fallbackApiByPlugin: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  formatPlugins: readonly RuntimePluginReference[];
  hasCompletePluginSchema: boolean;
  identityId?: string;
  identityVersion?: number;
  model: ReturnType<typeof compilePlateModel>;
  portalCandidatesMap: PlatePortalCandidatesMap;
  rawUserPlugins: readonly BasePluginInput[];
  schema?: EditorApplicationSchema;
  schemaFoundation?: RuntimePluginReference;
  slots?: readonly StructuralPluginSlot[];
  sourceCandidates: readonly AnyBasePlugin[];
  updateMethods: Readonly<Record<string, readonly string[]>>;
  userPlugins: readonly AnyBasePlugin[];
}>;

type PlateTupleBlueprintBucket = {
  lastPortalCandidatesMap?: PlatePortalCandidatesMap;
  lastSourceCandidates?: readonly AnyBasePlugin[];
  lastUserSources?: readonly AnyBasePlugin[];
  structuralBlueprints: PlateStructuralBlueprint[];
};

type ExactPluginTupleTrieNode = {
  children: WeakMap<object, ExactPluginTupleTrieNode>;
  warmBlueprints?: PlateKernelBlueprint[];
};

type PluginTupleTrieNode = {
  children: WeakMap<object, PluginTupleTrieNode>;
  token?: object;
};

const EXACT_PLUGIN_TUPLE_TRIE_ROOT: ExactPluginTupleTrieNode = {
  children: new WeakMap(),
};

const STRUCTURAL_PLUGIN_TUPLE_TRIE_ROOT: PluginTupleTrieNode = {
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

const getExactWarmBlueprintBucket = (
  plugins: readonly BasePluginInput[]
): PlateKernelBlueprint[] => {
  let node = EXACT_PLUGIN_TUPLE_TRIE_ROOT;

  for (const key of plugins) {
    let next = node.children.get(key);

    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(key, next);
    }
    node = next;
  }

  node.warmBlueprints ??= [];

  return node.warmBlueprints;
};

const getStructuralPluginTupleKey = (
  plugins: readonly BasePluginInput[]
): object => {
  let node = STRUCTURAL_PLUGIN_TUPLE_TRIE_ROOT;

  for (const plugin of plugins) {
    const descriptor = isNominalPluginDescriptor(plugin)
      ? (plugin as AnyBasePlugin)
      : undefined;
    const renderBase = descriptor
      ? getRenderOnlyStaticBaseDescriptor(descriptor)
      : undefined;
    const key = renderBase
      ? renderBase
      : descriptor && !isStaticPluginDescriptor(descriptor)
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
    bucket = { structuralBlueprints: [] };
    COMPILED_PLATE_BLUEPRINTS.set(key, bucket);
  }

  return bucket;
};

const findWarmPlateKernelBlueprint = (
  warmBlueprints: readonly PlateKernelBlueprint[],
  baseCore: readonly AnyBasePlugin[],
  rawUserPlugins: readonly BasePluginInput[],
  schema: EditorApplicationSchema | undefined,
  identity: EditorSchemaIdentity | undefined
): PlateKernelBlueprint | undefined => {
  const identityId = identity?.id;
  const identityVersion = identity?.version;

  for (const entry of warmBlueprints) {
    if (
      entry.schema === schema &&
      entry.identityId === identityId &&
      entry.identityVersion === identityVersion &&
      samePluginIdentityArray(entry.rawUserPlugins, rawUserPlugins) &&
      samePluginIdentityArray(entry.baseCore, baseCore)
    ) {
      return entry;
    }
  }

  return undefined;
};

const hasNoOwnKeys = (value: unknown): boolean =>
  !value || (typeof value === 'object' && Reflect.ownKeys(value).length === 0);

const isMinimalStructuralDynamicPlugin = (plugin: AnyBasePlugin): boolean =>
  plugin.schema == null &&
  plugin.dependencies.length === 0 &&
  plugin.conflicts.length === 0 &&
  plugin.targetPlugins.length === 0 &&
  (!plugin.dataTransferFormats ||
    (Array.isArray(plugin.dataTransferFormats) &&
      plugin.dataTransferFormats.length === 0)) &&
  hasNoOwnKeys(plugin.formats) &&
  getPluginDescriptorMetadata(plugin).htmlMappingContributions.length === 0 &&
  (!plugin.inputRules || plugin.inputRules.length === 0) &&
  hasNoOwnKeys(plugin.shortcuts) &&
  hasNoOwnKeys(plugin.slots) &&
  hasNoOwnKeys(plugin.rules) &&
  hasNoOwnKeys(plugin.on) &&
  !plugin.inject.nodeProps &&
  plugin.render.contentAttributes == null &&
  !plugin.render.mark &&
  !plugin.render.useViewElementAttributes;

const isSameRenderCoreMetadata = (
  plugin: AnyBasePlugin,
  base: AnyBasePlugin
): boolean =>
  plugin === base ||
  (plugin.name === base.name &&
    plugin.render.contentAttributes === base.render.contentAttributes &&
    (plugin.render.mark?.placement ?? 'leaf') ===
      (base.render.mark?.placement ?? 'leaf') &&
    plugin.render.mark?.leafComponent === base.render.mark?.leafComponent &&
    plugin.render.mark?.leafAttributes === base.render.mark?.leafAttributes &&
    plugin.render.mark?.textAttributes === base.render.mark?.textAttributes &&
    plugin.slots === base.slots &&
    Boolean(plugin.decorate) === Boolean(base.decorate) &&
    plugin.render.useViewElementAttributes ===
      base.render.useViewElementAttributes &&
    plugin.shortcuts === base.shortcuts &&
    plugin.inputRules === base.inputRules &&
    plugin.rules === base.rules &&
    plugin.on === base.on &&
    plugin.inject === base.inject &&
    plugin.editOnly === base.editOnly &&
    plugin.targetPlugins.length === base.targetPlugins.length);

const buildStructuralPluginSlots = (
  pluginList: readonly AnyBasePlugin[]
): readonly StructuralPluginSlot[] | undefined => {
  const slots: StructuralPluginSlot[] = new Array(pluginList.length);

  for (let i = 0; i < pluginList.length; i += 1) {
    const plugin = pluginList[i];

    if (isStaticResolvedPlugin(plugin)) {
      if (
        typeof plugin.schema === 'function' &&
        !isPureBlueprintData(plugin.initialState)
      ) {
        return undefined;
      }
      const renderBase = getRenderOnlyBasePlugin(plugin);

      if (renderBase) {
        if (!isSameRenderCoreMetadata(plugin, renderBase)) {
          return undefined;
        }
        slots[i] = Object.freeze({
          kind: 'renderOnly' as const,
          name: plugin.name,
          renderBase,
        });
        continue;
      }
      slots[i] = Object.freeze({
        kind: 'static' as const,
        name: plugin.name,
        plugin,
      });
      continue;
    }

    if (!isMinimalStructuralDynamicPlugin(plugin)) {
      return undefined;
    }

    slots[i] = Object.freeze({
      family: getPluginSchemaFamily(plugin),
      hasDecorate: Boolean(plugin.decorate),
      hasUpdate: typeof plugin.update === 'function',
      kind: 'dynamic' as const,
      name: plugin.name,
    });
  }

  return Object.freeze(slots);
};

const matchStructuralBlueprint = (
  entry: PlateStructuralBlueprint,
  pluginList: readonly AnyBasePlugin[]
): Readonly<{ changedIndices: number[]; dynamicHasUpdate: boolean }> | null => {
  if (entry.slots.length !== pluginList.length) return null;
  const changedIndices: number[] = [];
  let dynamicHasUpdate = false;

  for (let i = 0; i < pluginList.length; i += 1) {
    const slot = entry.slots[i];
    const plugin = pluginList[i];

    if (slot.kind === 'static') {
      if (plugin === slot.plugin) continue;
      if (!isStaticResolvedPlugin(plugin)) return null;
      if (
        getRenderOnlyBasePlugin(plugin) !== slot.plugin ||
        !isSameRenderCoreMetadata(plugin, slot.plugin)
      ) {
        return null;
      }
      changedIndices.push(i);
      continue;
    }

    if (slot.kind === 'renderOnly') {
      if (!isStaticResolvedPlugin(plugin)) return null;
      if (
        plugin !== slot.renderBase &&
        (getRenderOnlyBasePlugin(plugin) !== slot.renderBase ||
          !isSameRenderCoreMetadata(plugin, slot.renderBase))
      ) {
        return null;
      }
      changedIndices.push(i);
      continue;
    }

    if (
      isStaticResolvedPlugin(plugin) ||
      plugin.name !== slot.name ||
      getPluginSchemaFamily(plugin) !== slot.family ||
      Boolean(plugin.decorate) !== slot.hasDecorate ||
      !isMinimalStructuralDynamicPlugin(plugin)
    ) {
      return null;
    }
    if (slot.hasUpdate || typeof plugin.update === 'function') {
      dynamicHasUpdate = true;
    }
    changedIndices.push(i);
  }

  return { changedIndices, dynamicHasUpdate };
};

const findStructuralPlateKernelBlueprint = (
  bucket: PlateTupleBlueprintBucket,
  baseCore: readonly AnyBasePlugin[],
  pluginList: readonly AnyBasePlugin[],
  schema: EditorApplicationSchema | undefined,
  identity: EditorSchemaIdentity | undefined,
  hasCompletePluginSchema: boolean
):
  | Readonly<{
      blueprint: PlateStructuralBlueprint;
      changedIndices: number[];
      dynamicHasUpdate: boolean;
    }>
  | undefined => {
  const identityId = identity?.id;
  const identityVersion = identity?.version;

  for (const entry of bucket.structuralBlueprints) {
    if (
      entry.schema !== schema ||
      entry.identityId !== identityId ||
      entry.identityVersion !== identityVersion ||
      entry.hasCompletePluginSchema !== hasCompletePluginSchema ||
      !samePluginIdentityArray(entry.baseCore, baseCore)
    ) {
      continue;
    }
    const matched = matchStructuralBlueprint(entry, pluginList);

    if (matched) {
      return {
        blueprint: entry,
        changedIndices: matched.changedIndices,
        dynamicHasUpdate: matched.dynamicHasUpdate,
      };
    }
  }

  return undefined;
};

const referencesAnyPluginTarget = (
  root: AnyBasePlugin,
  targets: ReadonlySet<AnyBasePlugin>
): boolean => {
  const seen = new Set<unknown>();
  const stack: unknown[] = [];

  for (const key of Reflect.ownKeys(root)) {
    const descriptor = Object.getOwnPropertyDescriptor(root, key);

    if (descriptor && Object.hasOwn(descriptor, 'value')) {
      stack.push(descriptor.value);
    }
  }

  while (stack.length > 0) {
    const value = stack.pop();

    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (targets.has(value as AnyBasePlugin)) return true;
    if (isNominalPluginDescriptor(value)) continue;

    if (Array.isArray(value)) {
      for (const item of value) {
        stack.push(item);
      }
      continue;
    }

    const proto = Object.getPrototypeOf(value);

    if (proto !== Object.prototype && proto !== null) continue;
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);

      if (descriptor && Object.hasOwn(descriptor, 'value')) {
        stack.push(descriptor.value);
      }
    }
  }

  return false;
};

const buildSanitizedBasePublishedList = (
  slots: readonly StructuralPluginSlot[],
  publishedList: readonly AnyBasePlugin[]
): ReadonlyArray<AnyBasePlugin | null> => {
  const volatileTargets = new Set<AnyBasePlugin>();

  for (let i = 0; i < slots.length; i += 1) {
    if (slots[i].kind !== 'static') {
      volatileTargets.add(publishedList[i]);
    }
  }

  if (volatileTargets.size === 0) {
    return Object.freeze([...publishedList]);
  }

  let expanded = true;

  while (expanded) {
    expanded = false;
    for (const candidate of publishedList) {
      if (volatileTargets.has(candidate)) continue;
      if (referencesAnyPluginTarget(candidate, volatileTargets)) {
        volatileTargets.add(candidate);
        expanded = true;
      }
    }
  }

  return Object.freeze(
    publishedList.map((plugin) => (volatileTargets.has(plugin) ? null : plugin))
  );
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

const collectBlockedFoldNames = (
  runtimePlugins: readonly RuntimePluginReference[]
): ReadonlySet<string> | undefined => {
  if (runtimePlugins.length === 0) return undefined;
  const blocked = new Set<string>();

  for (const rp of runtimePlugins) {
    blocked.add(rp.name);
    const deps = (rp as { dependencies?: ReadonlyArray<{ name?: string }> })
      .dependencies;
    const { conflicts } = rp as {
      conflicts?: ReadonlyArray<{ name?: string }>;
    };

    if (Array.isArray(deps)) {
      for (const dep of deps) {
        if (dep?.name) blocked.add(dep.name);
      }
    }
    if (Array.isArray(conflicts)) {
      for (const conflict of conflicts) {
        if (conflict?.name) blocked.add(conflict.name);
      }
    }
  }

  return blocked;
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
  cacheContext?: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    bucket: PlateTupleBlueprintBucket;
    canCacheExactWarm: boolean;
    exactWarmBucket?: PlateKernelBlueprint[];
    portalCandidatesMap: PlatePortalCandidatesMap;
    rawUserPlugins: readonly BasePluginInput[];
    sourceCandidates: readonly AnyBasePlugin[];
    userPlugins: readonly AnyBasePlugin[];
  }>
): Readonly<{
  descriptorAliases?: ReadonlyMap<
    RuntimePluginReference,
    RuntimePluginReference
  >;
  entries: readonly InternalPluginPublicationEntry[];
}> => {
  const hasCompletePluginSchema = containsCompleteEditorSchema(runtimePlugins);
  const schemaFoundation = hasCompletePluginSchema
    ? undefined
    : (() => {
        const resolvedUnknown =
          publicationSchema?.unknown ??
          (identityOptions ? 'preserve' : undefined);
        const definition = {
          groups: model.contribution.groups ?? {},
          root:
            applicationSchema?.root ??
            createPlateBlockContent({
              default: { type: 'paragraph' },
              min: 1,
            }),
          ...(resolvedUnknown ? { unknown: resolvedUnknown } : {}),
        };

        return identityOptions
          ? defineEditorSchema(`schema:${identityOptions.id}`, {
              ...definition,
              id: identityOptions.id,
              version: identityOptions.version,
            })
          : defineEditorSchema('schema:derived', definition);
      })();
  const blockedFoldNames = collectBlockedFoldNames(runtimePlugins);
  const { formatPlugins, runtime } = withCompiledPlateModelCandidate(
    editor,
    model,
    () => {
      const innerRuntime = createPlateRuntimePlugins(
        editor,
        pluginList,
        model,
        (type) => lowerPlateNodeType(editor, type),
        {
          blockedFoldNames,
          includeSchemaContributions: !hasCompletePluginSchema,
        }
      );

      return {
        formatPlugins: compilePlateFormats(editor, model, pluginList),
        runtime: innerRuntime,
      };
    }
  );
  const applicationSchemaPlugin = applicationSchema
    ? defineRuntimePlugin(`schema:application:${applicationName ?? 'editor'}`, {
        schema: applicationSchema.contribution,
      })
    : undefined;
  const result = Object.freeze([
    ...(schemaFoundation ? [{ plugin: schemaFoundation }] : []),
    ...runtime.entries,
    ...runtimePlugins.map((plugin) => ({ plugin })),
    ...(applicationSchemaPlugin ? [{ plugin: applicationSchemaPlugin }] : []),
    { plugin: PLATE_CORE_MODEL_PLUGIN },
    ...formatPlugins.map((plugin) => ({ plugin })),
  ]);

  const canCommitExactWarm = Boolean(
    cacheContext?.canCacheExactWarm &&
    runtimePlugins.length === 0 &&
    !runtime.hasPerEditorEntries &&
    pluginList.every(
      (plugin) =>
        isStaticResolvedPlugin(plugin) &&
        (typeof plugin.schema !== 'function' ||
          isPureBlueprintData(plugin.initialState))
    )
  );
  const structuralSlots =
    cacheContext && runtimePlugins.length === 0
      ? buildStructuralPluginSlots(pluginList)
      : undefined;
  const blueprintDraft: PlateKernelBlueprintDraft | undefined =
    cacheContext && (canCommitExactWarm || structuralSlots)
      ? {
          applicationSchemaPlugin,
          baseCore: cacheContext.baseCore,
          bucket: cacheContext.bucket,
          canCacheExactWarm: canCommitExactWarm,
          descriptorAliases: runtime.descriptorAliases,
          entries: result,
          exactWarmBucket: cacheContext.exactWarmBucket,
          fallbackApiByPlugin: runtime.fallbackApiByPlugin,
          formatPlugins,
          hasCompletePluginSchema,
          identityId: identityOptions?.id,
          identityVersion: identityOptions?.version,
          model: Object.freeze({
            ...model,
            revision: Object.freeze({}),
          }),
          portalCandidatesMap: cacheContext.portalCandidatesMap,
          rawUserPlugins: cacheContext.rawUserPlugins,
          schema: publicationSchema,
          schemaFoundation,
          slots: structuralSlots,
          sourceCandidates: cacheContext.sourceCandidates,
          updateMethods: runtime.updateMethods,
          userPlugins: cacheContext.userPlugins,
        }
      : undefined;

  PENDING_PLATE_MODEL_PUBLICATION.set(editor, {
    blueprintDraft,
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

  return {
    descriptorAliases: runtime.descriptorAliases,
    entries: result,
  };
};

type PendingPlateModelPublication =
  | {
      blueprintDraft?: PlateKernelBlueprintDraft;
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
      structuralBlueprint?: undefined;
      updateMethods: ReturnType<
        typeof createPlateRuntimePlugins
      >['updateMethods'];
      warmBlueprint?: undefined;
    }
  | {
      changedIndices: readonly number[];
      fallbackApiByPlugin: ReadonlyMap<
        string,
        Readonly<Record<string, unknown>>
      >;
      modelRevision: object;
      pluginInputs: readonly RuntimePluginReference[];
      pluginList: readonly AnyBasePlugin[];
      structuralBlueprint: PlateStructuralBlueprint;
      updateMethods: Readonly<Record<string, readonly string[]>>;
      warmBlueprint?: undefined;
    }
  | {
      modelRevision: object;
      structuralBlueprint?: undefined;
      warmBlueprint: PlateKernelBlueprint;
    };

const PENDING_PLATE_MODEL_PUBLICATION = new WeakMap<
  object,
  PendingPlateModelPublication
>();

const EMPTY_SHORTCUT_TABLE = Object.freeze([]);
const EMPTY_SHORTCUTS = Object.freeze(Object.create(null));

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
    if (getPlateModelPublication(editor, compiledSchema)) return;

    if (pending.warmBlueprint) {
      const { modelRevision, warmBlueprint } = pending;

      if (
        compiledSchema.elements !== warmBlueprint.compiledSchemaElements &&
        !warmBlueprint.hasCompletePluginSchema
      ) {
        assertPlateOwnedElementTypes(warmBlueprint.model, compiledSchema);
      }
      const publication = instantiateWarmPlateModelPublication(
        editor,
        warmBlueprint.publicationCore,
        modelRevision,
        warmBlueprint.fallbackApiByPlugin
      );

      attachPlateModelPublication(editor, compiledSchema, publication);
      bindValidatedPlateHtmlFormat(
        modelRevision,
        warmBlueprint.validatedHtmlPlan
      );

      return;
    }

    if (pending.structuralBlueprint) {
      const {
        changedIndices,
        fallbackApiByPlugin,
        modelRevision,
        pluginInputs,
        pluginList,
        structuralBlueprint,
        updateMethods,
      } = pending;

      if (
        compiledSchema.elements !==
          structuralBlueprint.compiledSchemaElements &&
        !structuralBlueprint.hasCompletePluginSchema
      ) {
        assertPlateOwnedElementTypes(structuralBlueprint.model, compiledSchema);
      }
      const publication = instantiateStructuralWarmPlateModelPublication(
        editor,
        structuralBlueprint.publicationCore,
        modelRevision,
        pluginList,
        structuralBlueprint.basePublishedList,
        changedIndices,
        pluginInputs,
        fallbackApiByPlugin,
        updateMethods
      );

      attachPlateModelPublication(editor, compiledSchema, publication);
      bindValidatedPlateHtmlFormat(
        modelRevision,
        structuralBlueprint.validatedHtmlPlan
      );

      return;
    }

    if (!pending.hasCompletePluginSchema) {
      assertPlateOwnedElementTypes(pending.model, compiledSchema);
    }

    const { apiByPlugin, shortcutApiByPlugin } =
      pending.resolveApiPublication();
    let createdCore: PlatePublicationCore | undefined;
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
      (core) => {
        createdCore = core;
      }
    );

    pending.publishedPluginList ??= publication.pluginList;
    attachPlateModelPublication(editor, compiledSchema, publication);
    const shareableHtmlPlan = validateCompiledPlateHtmlFormat(
      editor,
      schemaApi
    );

    if (pending.blueprintDraft && createdCore && shareableHtmlPlan) {
      const draft = pending.blueprintDraft;
      const draftIdentity =
        draft.identityId !== undefined && draft.identityVersion !== undefined
          ? { id: draft.identityId, version: draft.identityVersion }
          : undefined;

      if (
        draft.canCacheExactWarm &&
        draft.exactWarmBucket &&
        draft.exactWarmBucket.length < 8 &&
        !findWarmPlateKernelBlueprint(
          draft.exactWarmBucket,
          draft.baseCore,
          draft.rawUserPlugins,
          draft.schema,
          draftIdentity
        )
      ) {
        const candidateRuntime: PlateRuntime = Object.freeze({
          genericElementToggles: createdCore.genericElementToggles,
          inputRules: createMutableResolvedInputRulesMeta(),
          pluginCache: createdCore.pluginCache,
          pluginList: createdCore.pluginList,
          plugins: createdCore.plugins,
          shortcutTable: EMPTY_SHORTCUT_TABLE,
          shortcuts: EMPTY_SHORTCUTS,
          updateMethods: createdCore.updateMethods,
        });

        draft.exactWarmBucket.push(
          Object.freeze({
            baseCore: draft.baseCore,
            candidateRuntime,
            compiledSchemaElements: compiledSchema.elements,
            descriptorAliases: draft.descriptorAliases,
            entries: draft.entries,
            fallbackApiByPlugin: draft.fallbackApiByPlugin,
            hasCompletePluginSchema: draft.hasCompletePluginSchema,
            identityId: draft.identityId,
            identityVersion: draft.identityVersion,
            model: draft.model,
            portalCandidatesMap: draft.portalCandidatesMap,
            publicationCore: createdCore,
            rawUserPlugins: draft.rawUserPlugins,
            schema: draft.schema,
            sourceCandidates: draft.sourceCandidates,
            userPlugins: draft.userPlugins,
            validatedHtmlPlan: shareableHtmlPlan,
          })
        );
      }

      if (
        draft.slots &&
        draft.bucket.structuralBlueprints.length < 8 &&
        !findStructuralPlateKernelBlueprint(
          draft.bucket,
          draft.baseCore,
          pending.pluginList,
          draft.schema,
          draftIdentity,
          draft.hasCompletePluginSchema
        )
      ) {
        const basePublishedList = buildSanitizedBasePublishedList(
          draft.slots,
          createdCore.pluginList
        );
        const hasVolatileSlots = basePublishedList.some(
          (entry) => entry === null
        );
        const sanitizedCore: PlatePublicationCore = hasVolatileSlots
          ? {
              ...createdCore,
              pluginInputs: Object.freeze([]),
              pluginList: Object.freeze([]),
              plugins: Object.freeze(Object.create(null)),
            }
          : createdCore;

        draft.bucket.structuralBlueprints.push(
          Object.freeze({
            applicationSchemaPlugin: draft.applicationSchemaPlugin,
            baseCore: draft.baseCore,
            basePublishedList,
            compiledSchemaElements: compiledSchema.elements,
            formatPlugins: draft.formatPlugins,
            hasCompletePluginSchema: draft.hasCompletePluginSchema,
            identityId: draft.identityId,
            identityVersion: draft.identityVersion,
            model: draft.model,
            publicationCore: sanitizedCore,
            schema: draft.schema,
            schemaFoundation: draft.schemaFoundation,
            slots: draft.slots,
            updateMethods: draft.updateMethods,
            validatedHtmlPlan: shareableHtmlPlan,
          })
        );
      }
    }
  },
});

const createPlateConfiguration = (
  editor: Editor,
  identity: EditorSchemaIdentity | undefined,
  pluginList: readonly AnyBasePlugin[],
  plugins: readonly RuntimePluginReference[],
  userPlugins: readonly AnyBasePlugin[],
  schema?: EditorApplicationSchema,
  warmBlueprint?: PlateKernelBlueprint,
  cacheContext?: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    bucket: PlateTupleBlueprintBucket;
    canCacheExactWarm: boolean;
    exactWarmBucket?: PlateKernelBlueprint[];
    portalCandidatesMap: PlatePortalCandidatesMap;
    rawUserPlugins: readonly BasePluginInput[];
    sourceCandidates: readonly AnyBasePlugin[];
    userPlugins: readonly AnyBasePlugin[];
  }>
) => {
  if (warmBlueprint && plugins.length === 0) {
    const modelRevision = Object.freeze({});
    const model = Object.freeze({
      ...warmBlueprint.model,
      revision: modelRevision,
    });

    PENDING_PLATE_MODEL_PUBLICATION.set(editor, {
      modelRevision,
      warmBlueprint,
    });

    return Object.freeze({
      descriptorAliases: warmBlueprint.descriptorAliases,
      entries: warmBlueprint.entries,
      model,
    });
  }

  if (cacheContext && plugins.length === 0) {
    const structuralMatch = findStructuralPlateKernelBlueprint(
      cacheContext.bucket,
      cacheContext.baseCore,
      pluginList,
      schema,
      identity,
      false
    );

    if (structuralMatch) {
      const { blueprint, changedIndices, dynamicHasUpdate } = structuralMatch;
      const modelRevision = Object.freeze({});
      const model = Object.freeze({
        ...blueprint.model,
        revision: modelRevision,
      });
      const runtime = withCompiledPlatePluginCandidate(editor, pluginList, () =>
        withCompiledPlateModelCandidate(editor, model, () =>
          createPlateRuntimePlugins(
            editor,
            pluginList,
            model,
            (type) => lowerPlateNodeType(editor, type),
            {
              includeSchemaContributions: !blueprint.hasCompletePluginSchema,
              precomputedUpdateMethods: dynamicHasUpdate
                ? undefined
                : blueprint.updateMethods,
            }
          )
        )
      );
      const entries = Object.freeze([
        ...(blueprint.schemaFoundation
          ? [{ plugin: blueprint.schemaFoundation }]
          : []),
        ...runtime.entries,
        ...(blueprint.applicationSchemaPlugin
          ? [{ plugin: blueprint.applicationSchemaPlugin }]
          : []),
        { plugin: PLATE_CORE_MODEL_PLUGIN },
        ...blueprint.formatPlugins.map((plugin) => ({ plugin })),
      ]);

      PENDING_PLATE_MODEL_PUBLICATION.set(editor, {
        changedIndices,
        fallbackApiByPlugin: runtime.fallbackApiByPlugin,
        modelRevision,
        pluginInputs: Object.freeze([...userPlugins]),
        pluginList,
        structuralBlueprint: blueprint,
        updateMethods: runtime.updateMethods,
      });

      return Object.freeze({
        descriptorAliases: runtime.descriptorAliases,
        entries,
        model,
      });
    }
  }

  return withCompiledPlatePluginCandidate(editor, pluginList, () => {
    const authoredModel = compilePlateModel(editor);
    const applicationSchema = compileEditorApplicationSchema(
      authoredModel,
      schema
    );
    const model = applyEditorApplicationSchema(
      authoredModel,
      applicationSchema?.contribution
    );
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
      cacheContext
    );

    return Object.freeze({
      descriptorAliases: modelPlugins.descriptorAliases,
      entries: modelPlugins.entries,
      model,
    });
  });
};

const installPlateModelAccessors = (editor: Editor) => {
  const previousSchemaDescriptor = Object.getOwnPropertyDescriptor(
    editor.read,
    'schema'
  );
  const rawSchema = editor.read.schema;
  // Keep extensible to match Plite's `read.schema` group so method overrides work.
  const schemaFacade = Object.assign(Object.create(rawSchema), {
    isBlockContent: (node: Node) => isPlateBlockContent(rawSchema, node),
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
  userPlugins: readonly AnyBasePlugin[],
  initialization?: Readonly<{
    initialSelection?: PersistedSelection;
    initialValue?: () => SnapshotInput;
    trustedSharedSource?: Editor;
    unknownRecords?: EditorCreateUnknownRecordsPolicy;
  }>,
  schema?: EditorApplicationSchema,
  warmBlueprint?: PlateKernelBlueprint,
  cacheContext?: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    bucket: PlateTupleBlueprintBucket;
    canCacheExactWarm: boolean;
    exactWarmBucket?: PlateKernelBlueprint[];
    portalCandidatesMap: PlatePortalCandidatesMap;
    rawUserPlugins: readonly BasePluginInput[];
    sourceCandidates: readonly AnyBasePlugin[];
    userPlugins: readonly AnyBasePlugin[];
  }>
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
      warmBlueprint,
      cacheContext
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
          ...(initialization?.unknownRecords !== undefined
            ? { unknownRecords: initialization.unknownRecords }
            : {}),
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
   * How to handle undeclared non-`authored-*` persisted record sets on
   * `initialValue`: `'reject'` fails closed, and `'omit'` validates then
   * projects them out so the initialized editor holds a strictly schema-valid
   * document.
   */
  unknownRecords?: EditorCreateUnknownRecordsPolicy;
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
    hasRuntimePlugins = false,
    plugins = [],
    schema,
  }: Pick<EditorOptions<readonly BasePluginInput[]>, 'schema'> & {
    hasRuntimePlugins?: boolean;
    plugins?: readonly BasePluginInput[];
  }
) => {
  const identity = getEditorSchemaIdentity(schema);
  const canCacheExactWarm =
    !hasRuntimePlugins &&
    plugins.every(
      (plugin) =>
        Object.isFrozen(plugin) &&
        isNominalPluginDescriptor(plugin) &&
        isStaticPluginDescriptor(plugin as AnyBasePlugin) &&
        getRenderOnlyStaticBaseDescriptor(plugin as AnyBasePlugin) === undefined
    );
  const exactWarmBucket = canCacheExactWarm
    ? getExactWarmBlueprintBucket(plugins)
    : undefined;
  const structuralTupleKey = getStructuralPluginTupleKey(plugins);
  const bucket = getPlateTupleBlueprintBucket(structuralTupleKey);
  const baseCore = getCorePlugins();
  const applicationPolicy = schema;
  let restoreStateViewTransform: (() => void) | undefined;

  const restore = () => {
    restoreStateViewTransform?.();
    clearPlateModelPublication(editor);
    clearPluginStores(editor);
  };

  const warmBlueprint = exactWarmBucket
    ? findWarmPlateKernelBlueprint(
        exactWarmBucket,
        baseCore,
        plugins,
        schema,
        identity
      )
    : undefined;

  if (warmBlueprint) {
    try {
      setPlateRuntimeCandidate(editor, warmBlueprint.candidateRuntime);
      setLazyPluginStoreMap(editor, warmBlueprint.publicationCore.plugins);
      restoreStateViewTransform = setEditorStateViewTransform(
        editor,
        (state) => {
          registerPlateStateViewEditor(state, editor);
          if (typeof state.schema === 'object' && state.schema !== null) {
            registerPlateStateViewEditor(state.schema, editor);
          }
        },
        (type) => lowerPlateNodeType(editor, type)
      );

      return {
        cacheContext: undefined,
        identity,
        restore,
        userPlugins: warmBlueprint.userPlugins,
        warmBlueprint,
        withSchemaCandidate: <T>(run: () => T): T =>
          withPluginPortalCandidates(
            editor,
            warmBlueprint.portalCandidatesMap,
            () =>
              withEditorApplicationSchemaCandidate(
                editor,
                applicationPolicy,
                warmBlueprint.sourceCandidates,
                run
              )
          ),
      };
    } catch (error) {
      restore();
      throw error;
    }
  }

  const sourcePlugins = snapshotPlatePluginSources({
    baseCore,
    user: plugins,
  });
  const { portalCandidatesMap, sourceCandidates } =
    getPlateSourceCandidatesAndPortalMap(sourcePlugins, bucket);

  try {
    withPluginPortalCandidates(editor, portalCandidatesMap, () =>
      withEditorApplicationSchemaCandidate(
        editor,
        applicationPolicy,
        sourceCandidates,
        () => resolvePlugins(editor, sourcePlugins, sourceCandidates)
      )
    );
    restoreStateViewTransform = setEditorStateViewTransform(
      editor,
      (state) => {
        registerPlateStateViewEditor(state, editor);
        if (typeof state.schema === 'object' && state.schema !== null) {
          registerPlateStateViewEditor(state.schema, editor);
        }
      },
      (type) => lowerPlateNodeType(editor, type)
    );

    return {
      cacheContext: !hasRuntimePlugins
        ? {
            baseCore,
            bucket,
            canCacheExactWarm,
            exactWarmBucket,
            portalCandidatesMap,
            rawUserPlugins: Object.freeze([...plugins]),
            sourceCandidates,
            userPlugins: sourcePlugins.user,
          }
        : undefined,
      identity,
      restore,
      userPlugins: sourcePlugins.user,
      warmBlueprint: undefined,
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
    unknownRecords,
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
    ...(unknownRecords !== undefined ? { unknownRecords } : {}),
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
      hasRuntimePlugins: pluginInputs.runtime.length > 0,
      plugins: pluginInputs.plate,
      schema,
    });
    const { cacheContext, identity, userPlugins, warmBlueprint } = prepared;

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
            ? initialSelection === undefined && unknownRecords === undefined
              ? undefined
              : {
                  ...(initialSelection !== undefined
                    ? { initialSelection }
                    : {}),
                  ...(unknownRecords !== undefined ? { unknownRecords } : {}),
                }
            : {
                initialValue: () =>
                  resolveBaseInitialValue(editor, {
                    initialSelection,
                    initialValue:
                      typeof initialValue === 'function'
                        ? () => initialValue({ editor: editor as TEditor })
                        : initialValue,
                  }),
                ...(unknownRecords !== undefined ? { unknownRecords } : {}),
              },
        schema,
        warmBlueprint,
        cacheContext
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

  setEditorPluginInputValidator(editor, assertNoPlatePluginInput);
  defineEditorUser(editor, resolveEditorUserId(undefined));
  setEditorDefaultAuthor(editor, peekEditorAuthor);
  const pluginInputs = partitionPluginInputs(options.plugins ?? []);
  let prepared: ReturnType<typeof prepareInitialPlatePlugins> | undefined;

  try {
    const current = prepareInitialPlatePlugins(editor, {
      hasRuntimePlugins: pluginInputs.runtime.length > 0,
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
        current.warmBlueprint,
        current.cacheContext
      );
      return withCompiledPlateModelCandidate(
        editor,
        configuration.model,
        () => {
          const restoreModelAccessors = installPlateModelAccessors(editor);

          try {
            return withCompiledEditorSchemaCapabilityEntries(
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
            );
          } finally {
            restoreModelAccessors();
          }
        }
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
  unknownRecords: true,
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
