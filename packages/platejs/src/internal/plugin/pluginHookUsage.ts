import type { AnyBasePlugin } from '../../lib';
import type {
  CompiledModelBinding,
  CompiledPlateModel,
} from './compilePlateModel';
import { isStaticResolvedPlugin } from './pluginResolutionCache.internal';
import { getResolvedPluginCapabilities } from './resolvePlugin';

export const FOLDED_KERNEL_MEMBERS = Symbol.for('editor.plugin.foldedMembers');
export const MULTI_GROUP_API = Symbol.for('editor.plugin.multiGroupApi');

const HOOK_USAGE = Object.freeze({
  ACTIVATE: 1 << 13,
  API: 1 << 1,
  COMMANDS: 1 << 5,
  CONTRIBUTIONS: 1 << 10,
  CORRECTIONS: 1 << 7,
  DYNAMIC_API: 1 << 2,
  EFFECT_TYPES: 1 << 9,
  FORMATS: 1 << 19,
  INPUT_RULES: 1 << 17,
  NONE: 0,
  ON_DOM: 1 << 12,
  ON_LIFECYCLE: 1 << 11,
  PER_EDITOR: 1 << 20,
  READ: 1 << 3,
  READ_MIDDLEWARE: 1 << 6,
  RENDER_SLOTS: 1 << 15,
  RULES: 1 << 18,
  SCHEMA: 1 << 0,
  SHORTCUTS: 1 << 16,
  STATE_FIELDS: 1 << 8,
  UPDATE: 1 << 4,
  VALIDATE: 1 << 14,
});

const KERNEL_UNFOLDABLE_MASK =
  HOOK_USAGE.ACTIVATE | HOOK_USAGE.VALIDATE | HOOK_USAGE.PER_EDITOR;

const STATIC_PLUGIN_BASE_USAGE = new WeakMap<AnyBasePlugin, number>();

const hasOwnEntries = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  for (const key in value as Record<string, unknown>) {
    if (Object.hasOwn(value, key)) return true;
  }

  return false;
};

const hasDynamicCorrectionQuery = (plugin: AnyBasePlugin): boolean => {
  const { corrections } = plugin;

  if (!corrections || corrections.length === 0) return false;
  for (const correction of corrections as ReadonlyArray<
    Readonly<{ query?: unknown }>
  >) {
    const { query } = correction;

    if (
      query !== null &&
      typeof query === 'object' &&
      'type' in query &&
      typeof (query as { type?: unknown }).type !== 'string'
    ) {
      return true;
    }
  }

  return false;
};

const computeBasePluginHookUsage = (plugin: AnyBasePlugin): number => {
  let mask = HOOK_USAGE.NONE;
  const capabilities = getResolvedPluginCapabilities(plugin);
  const hasEagerDefinitionApi = capabilities.api.some(
    (c) => c.kind === 'definition' && c.value !== undefined
  );

  if (
    capabilities.api.length > 0 ||
    (plugin.api !== undefined &&
      typeof plugin.api === 'object' &&
      plugin.api !== null &&
      Reflect.ownKeys(plugin.api).length > 0)
  ) {
    mask |= HOOK_USAGE.API;
  }
  if (hasEagerDefinitionApi) {
    mask |= HOOK_USAGE.DYNAMIC_API | HOOK_USAGE.PER_EDITOR;
  }
  if (capabilities.read.length > 0 || typeof plugin.read === 'function') {
    mask |= HOOK_USAGE.READ;
  }
  if (capabilities.update.length > 0 || typeof plugin.update === 'function') {
    mask |= HOOK_USAGE.UPDATE;
  }
  if (plugin.schema !== undefined) {
    mask |= HOOK_USAGE.SCHEMA;
  }
  if (plugin.commands) {
    mask |= HOOK_USAGE.COMMANDS;
  }
  if (plugin.readMiddleware) {
    mask |= HOOK_USAGE.READ_MIDDLEWARE;
  }
  if (plugin.corrections?.length) {
    mask |= HOOK_USAGE.CORRECTIONS;
    if (hasDynamicCorrectionQuery(plugin)) {
      mask |= HOOK_USAGE.PER_EDITOR;
    }
  }
  if (plugin.stateFields?.length) {
    mask |= HOOK_USAGE.STATE_FIELDS;
  }
  if (plugin.effectTypes?.length) {
    mask |= HOOK_USAGE.EFFECT_TYPES;
  }
  if (plugin.contributions?.length) {
    mask |= HOOK_USAGE.CONTRIBUTIONS;
  }
  if (plugin.on) {
    if (
      typeof plugin.on.commit === 'function' ||
      typeof plugin.on.nodeChange === 'function' ||
      typeof plugin.on.textChange === 'function' ||
      typeof plugin.on.transactionChange === 'function'
    ) {
      mask |= HOOK_USAGE.ON_LIFECYCLE;
    }
    for (const key in plugin.on) {
      if (
        Object.hasOwn(plugin.on, key) &&
        key !== 'commit' &&
        key !== 'nodeChange' &&
        key !== 'textChange' &&
        key !== 'transactionChange' &&
        typeof (plugin.on as Record<string, unknown>)[key] === 'function'
      ) {
        mask |= HOOK_USAGE.ON_DOM;
        break;
      }
    }
  }
  if (plugin.activate) {
    mask |= HOOK_USAGE.ACTIVATE;
  }
  if (plugin.validate) {
    mask |= HOOK_USAGE.VALIDATE;
  }
  if (
    plugin.decorate ||
    plugin.render.contentAttributes != null ||
    plugin.render.mark ||
    plugin.render.useViewElementAttributes ||
    plugin.inject.nodeProps ||
    hasOwnEntries(plugin.slots)
  ) {
    mask |= HOOK_USAGE.RENDER_SLOTS;
  }
  if (hasOwnEntries(plugin.shortcuts)) {
    mask |= HOOK_USAGE.SHORTCUTS;
  }
  if (plugin.inputRules?.length) {
    mask |= HOOK_USAGE.INPUT_RULES;
  }
  if (hasOwnEntries(plugin.rules)) {
    mask |= HOOK_USAGE.RULES;
  }
  if (
    Array.isArray(plugin.dataTransferFormats) &&
    plugin.dataTransferFormats.length > 0
  ) {
    mask |= HOOK_USAGE.FORMATS;
  }
  if (!isStaticResolvedPlugin(plugin)) {
    mask |= HOOK_USAGE.PER_EDITOR;
  }

  return mask;
};

export const getPluginHookUsage = (
  plugin: AnyBasePlugin,
  binding?: CompiledModelBinding
): number => {
  let mask: number;

  if (isStaticResolvedPlugin(plugin)) {
    const cached = STATIC_PLUGIN_BASE_USAGE.get(plugin);

    if (cached !== undefined) {
      mask = cached;
    } else {
      mask = computeBasePluginHookUsage(plugin);
      STATIC_PLUGIN_BASE_USAGE.set(plugin, mask);
    }
  } else {
    mask = computeBasePluginHookUsage(plugin);
  }

  if (binding?.elementType) {
    mask |= HOOK_USAGE.SCHEMA | HOOK_USAGE.UPDATE;
  }
  if (binding?.kind === 'mark' && binding.propertyKey) {
    mask |= HOOK_USAGE.SCHEMA | HOOK_USAGE.READ | HOOK_USAGE.UPDATE;
  }

  return mask;
};

export const isPluginKernelFoldable = (
  plugin: AnyBasePlugin,
  usage: number,
  blockedNames?: ReadonlySet<string>
): boolean =>
  plugin.enabled !== false &&
  plugin.conflicts.length === 0 &&
  (usage & KERNEL_UNFOLDABLE_MASK) === 0 &&
  (!blockedNames || !blockedNames.has(plugin.name));

type PlateKernelHookIndices = Readonly<{
  api: readonly number[];
  commands: readonly number[];
  contributions: readonly number[];
  corrections: readonly number[];
  inputRules: readonly number[];
  onDom: readonly number[];
  onLifecycle: readonly number[];
  renderSlots: readonly number[];
  rules: readonly number[];
  schema: readonly number[];
  shortcuts: readonly number[];
  stateFields: readonly number[];
}>;

export type PlateKernelDispatchTables = Readonly<{
  byElementType: Readonly<Record<string, number | undefined>>;
  byMarkKey: Readonly<Record<string, number | undefined>>;
  hookIndices: PlateKernelHookIndices;
  usages: readonly number[];
}>;

export const buildPlateKernelDispatchTables = (
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
): PlateKernelDispatchTables => {
  const count = pluginList.length;
  const usages = new Array<number>(count);
  const byElementType: Record<string, number> = Object.create(null);
  const byMarkKey: Record<string, number> = Object.create(null);
  const api: number[] = [];
  const commands: number[] = [];
  const contributions: number[] = [];
  const corrections: number[] = [];
  const inputRules: number[] = [];
  const onDom: number[] = [];
  const onLifecycle: number[] = [];
  const renderSlots: number[] = [];
  const rules: number[] = [];
  const schema: number[] = [];
  const shortcuts: number[] = [];
  const stateFields: number[] = [];

  for (let i = 0; i < count; i += 1) {
    const plugin = pluginList[i];
    const binding = model.byName[plugin.name];
    const usage = getPluginHookUsage(plugin, binding);

    usages[i] = usage;

    if (binding?.elementType) byElementType[binding.elementType] = i;
    if (binding?.kind === 'mark' && binding.propertyKey) {
      byMarkKey[binding.propertyKey] = i;
    }

    if ((usage & HOOK_USAGE.API) !== 0) api.push(i);
    if ((usage & HOOK_USAGE.COMMANDS) !== 0) commands.push(i);
    if ((usage & HOOK_USAGE.CONTRIBUTIONS) !== 0) contributions.push(i);
    if ((usage & HOOK_USAGE.CORRECTIONS) !== 0) corrections.push(i);
    if ((usage & HOOK_USAGE.INPUT_RULES) !== 0) inputRules.push(i);
    if ((usage & HOOK_USAGE.ON_DOM) !== 0) onDom.push(i);
    if ((usage & HOOK_USAGE.ON_LIFECYCLE) !== 0) onLifecycle.push(i);
    if ((usage & HOOK_USAGE.RENDER_SLOTS) !== 0) renderSlots.push(i);
    if ((usage & HOOK_USAGE.RULES) !== 0) rules.push(i);
    if ((usage & HOOK_USAGE.SCHEMA) !== 0) schema.push(i);
    if ((usage & HOOK_USAGE.SHORTCUTS) !== 0) shortcuts.push(i);
    if ((usage & HOOK_USAGE.STATE_FIELDS) !== 0) stateFields.push(i);
  }

  return Object.freeze({
    byElementType: Object.freeze(byElementType),
    byMarkKey: Object.freeze(byMarkKey),
    hookIndices: Object.freeze({
      api: Object.freeze(api),
      commands: Object.freeze(commands),
      contributions: Object.freeze(contributions),
      corrections: Object.freeze(corrections),
      inputRules: Object.freeze(inputRules),
      onDom: Object.freeze(onDom),
      onLifecycle: Object.freeze(onLifecycle),
      renderSlots: Object.freeze(renderSlots),
      rules: Object.freeze(rules),
      schema: Object.freeze(schema),
      shortcuts: Object.freeze(shortcuts),
      stateFields: Object.freeze(stateFields),
    }),
    usages: Object.freeze(usages),
  });
};
