import type { AnyBasePlugin, BasePlugins, Editor } from '../../lib';
import {
  getPluginDescriptorMetadata,
  isNominalPluginDescriptor,
} from '../utils/mergePlugins';
import {
  setCompiledPlatePluginCandidate,
  withCompiledPlatePluginCandidate,
} from './compilePlateModel';
import { isSnapshotOfPluginDescriptor } from './pluginDescriptorSnapshot';
import { getRenderOnlyStaticBaseDescriptor } from './pluginResolutionCache.internal';
import {
  getRenderOnlyBasePlugin,
  isStaticPluginDescriptor,
  type ResolvedPluginConfiguration,
  resolvePluginWithConfigurations,
} from './resolvePlugin';

export type PreResolvedPluginMap = WeakMap<
  object,
  Readonly<{
    configurations: readonly ResolvedPluginConfiguration[];
    plugin: AnyBasePlugin;
  }>
>;

type GraphTemplateRole = 'baseCore' | 'user';

type GraphTemplateSlot =
  | Readonly<{ kind: 'static'; plugin: AnyBasePlugin }>
  | Readonly<{
      inputIndex: number;
      kind: 'render-only';
      role: GraphTemplateRole;
    }>
  | Readonly<{
      inputIndex: number;
      kind: 'dynamic';
      role: GraphTemplateRole;
    }>;

type GraphTrieNode = {
  children?: WeakMap<object, GraphTrieNode>;
  staticOrdered?: BasePlugins;
  template?: Readonly<{
    slots: readonly GraphTemplateSlot[];
  }>;
};

const GRAPH_TRIE_ROOT: GraphTrieNode = {};
const GRAPH_TRIE_ROLE_SEP = Object.freeze({});
const GRAPH_TRIE_RENDER_ONLY_TAG = Object.freeze({});

const getNormalizedGraphTrieKey = (
  descriptor: AnyBasePlugin
): Readonly<{ isRenderOnly: boolean; key: AnyBasePlugin }> | null => {
  if (!Object.isFrozen(descriptor) || !isNominalPluginDescriptor(descriptor)) {
    return null;
  }
  const renderBase = getRenderOnlyStaticBaseDescriptor(descriptor);

  if (renderBase) return { isRenderOnly: true, key: renderBase };

  return { isRenderOnly: false, key: descriptor };
};

export const lookupGraphTrieNode = (
  baseCore: readonly AnyBasePlugin[],
  user: readonly AnyBasePlugin[]
): GraphTrieNode | null => {
  let node = GRAPH_TRIE_ROOT;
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

  for (const plugin of baseCore) {
    const entry = getNormalizedGraphTrieKey(plugin);

    if (!entry) return null;
    if (entry.isRenderOnly) step(GRAPH_TRIE_RENDER_ONLY_TAG);
    step(entry.key);
  }
  step(GRAPH_TRIE_ROLE_SEP);
  for (const plugin of user) {
    const entry = getNormalizedGraphTrieKey(plugin);

    if (!entry) return null;
    if (entry.isRenderOnly) step(GRAPH_TRIE_RENDER_ONLY_TAG);
    step(entry.key);
  }

  return node;
};

export const buildGraphTemplate = (
  normalized: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    user: readonly AnyBasePlugin[];
  }>,
  ordered: readonly AnyBasePlugin[],
  staticNodeNames: ReadonlySet<string>
): Readonly<{ slots: readonly GraphTemplateSlot[] }> | null => {
  const orderedNames = new Set(ordered.map((plugin) => plugin.name));

  for (const descriptor of normalized.baseCore) {
    if (
      !isStaticPluginDescriptor(descriptor) &&
      !orderedNames.has(descriptor.name)
    ) {
      return null;
    }
  }
  for (const descriptor of normalized.user) {
    if (
      !isStaticPluginDescriptor(descriptor) &&
      !orderedNames.has(descriptor.name)
    ) {
      return null;
    }
  }

  const userByName = new Map<
    string,
    Array<Readonly<{ descriptor: AnyBasePlugin; index: number }>>
  >();
  const baseCoreByName = new Map<
    string,
    Array<Readonly<{ descriptor: AnyBasePlugin; index: number }>>
  >();

  normalized.user.forEach((descriptor, index) => {
    const list = userByName.get(descriptor.name);

    if (list) {
      list.push({ descriptor, index });
    } else {
      userByName.set(descriptor.name, [{ descriptor, index }]);
    }
  });
  normalized.baseCore.forEach((descriptor, index) => {
    const list = baseCoreByName.get(descriptor.name);

    if (list) {
      list.push({ descriptor, index });
    } else {
      baseCoreByName.set(descriptor.name, [{ descriptor, index }]);
    }
  });

  const overriddenNames = new Set<string>();

  for (const plugin of ordered) {
    for (const targetName of Object.keys(plugin.override)) {
      overriddenNames.add(targetName);
    }
  }

  const slots: GraphTemplateSlot[] = [];

  for (const plugin of ordered) {
    const userEntries = userByName.get(plugin.name);
    const baseEntries = baseCoreByName.get(plugin.name);

    if (baseEntries && baseEntries.length > 1) {
      return null;
    }

    const isOverridden = overriddenNames.has(plugin.name);

    if (userEntries && userEntries.length > 1) {
      const last = userEntries.at(-1);

      if (!last) return null;
      const renderBase = getRenderOnlyStaticBaseDescriptor(last.descriptor);

      if (renderBase) {
        if (isOverridden || !getRenderOnlyBasePlugin(plugin)) {
          return null;
        }
        for (let i = 0; i < userEntries.length - 1; i += 1) {
          const prior = userEntries[i].descriptor;

          if (
            !isSnapshotOfPluginDescriptor(prior, renderBase) ||
            prior.enabled === false ||
            getPluginDescriptorMetadata(prior).configurationLayers.length > 0
          ) {
            return null;
          }
        }
        slots.push({
          inputIndex: last.index,
          kind: 'render-only',
          role: 'user',
        });
        continue;
      }

      if (
        !userEntries.every(
          (entry) =>
            entry.descriptor === last.descriptor &&
            isStaticPluginDescriptor(entry.descriptor)
        ) ||
        !staticNodeNames.has(plugin.name)
      ) {
        return null;
      }

      slots.push({ kind: 'static', plugin });
      continue;
    }

    const userEntry = userEntries?.[0];
    const baseEntry = baseEntries?.[0];
    const inputEntry = userEntry
      ? { ...userEntry, role: 'user' as const }
      : baseEntry
        ? { ...baseEntry, role: 'baseCore' as const }
        : null;

    if (
      inputEntry &&
      getRenderOnlyStaticBaseDescriptor(inputEntry.descriptor)
    ) {
      if (isOverridden || !getRenderOnlyBasePlugin(plugin)) {
        return null;
      }
      slots.push({
        inputIndex: inputEntry.index,
        kind: 'render-only',
        role: inputEntry.role,
      });
      continue;
    }

    if (inputEntry && !isStaticPluginDescriptor(inputEntry.descriptor)) {
      if (
        (userEntry && baseEntry) ||
        isOverridden ||
        plugin.enabled === false ||
        plugin.conflicts.length > 0 ||
        Reflect.ownKeys(plugin.override).length > 0
      ) {
        return null;
      }
      slots.push({
        inputIndex: inputEntry.index,
        kind: 'dynamic',
        role: inputEntry.role,
      });
      continue;
    }

    if (!staticNodeNames.has(plugin.name)) {
      return null;
    }

    slots.push({ kind: 'static', plugin });
  }

  return Object.freeze({ slots: Object.freeze(slots) });
};

export const instantiateGraphTemplate = (
  editor: Editor,
  template: Readonly<{ slots: readonly GraphTemplateSlot[] }>,
  normalized: Readonly<{
    baseCore: readonly AnyBasePlugin[];
    user: readonly AnyBasePlugin[];
  }>,
  candidates: readonly AnyBasePlugin[],
  assertTopology: (source: AnyBasePlugin, resolved: AnyBasePlugin) => void
): Readonly<
  | { ordered: BasePlugins; valid: true }
  | { preResolved?: PreResolvedPluginMap; valid: false }
> => {
  const { slots } = template;
  const ordered = new Array<AnyBasePlugin>(slots.length);
  let valid = true;
  let preResolved: PreResolvedPluginMap | undefined;

  withCompiledPlatePluginCandidate(editor, candidates, () => {
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];

      if (slot.kind === 'static') {
        ordered[i] = slot.plugin;
        setCompiledPlatePluginCandidate(editor, slot.plugin);
        continue;
      }
      const descriptor =
        slot.role === 'user'
          ? normalized.user[slot.inputIndex]
          : normalized.baseCore[slot.inputIndex];
      const resolved = resolvePluginWithConfigurations(editor, descriptor);

      assertTopology(descriptor, resolved.plugin);
      (preResolved ??= new WeakMap()).set(descriptor, resolved);
      if (
        slot.kind === 'dynamic' &&
        (resolved.plugin.enabled === false ||
          resolved.plugin.conflicts.length > 0 ||
          Reflect.ownKeys(resolved.plugin.override).length > 0)
      ) {
        valid = false;
        break;
      }
      ordered[i] = resolved.plugin;
      setCompiledPlatePluginCandidate(editor, resolved.plugin);
    }
  });

  return valid ? { ordered, valid: true } : { preResolved, valid: false };
};
