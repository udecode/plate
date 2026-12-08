import type { AnyBasePlugin } from '../../lib';
import {
  getPluginDescriptorMetadata,
  isNominalPluginDescriptor,
} from '../utils/mergePlugins';
import { getRenderOnlyStaticBaseDescriptor } from './pluginResolutionCache.internal';
import {
  getRenderOnlyBasePlugin,
  isStaticPluginDescriptor,
} from './resolvePlugin';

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
  const meta = getPluginDescriptorMetadata(descriptor);

  if (meta.configurationLayers.some((layer) => layer.kind === 'context')) {
    return null;
  }

  return { isRenderOnly: false, key: descriptor };
};

export const lookupGraphTrieNode = (
  baseCore: readonly AnyBasePlugin[],
  user: readonly AnyBasePlugin[]
): GraphTrieNode | null => {
  const seenUserNames = new Set<string>();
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
    if (seenUserNames.has(plugin.name)) return null;
    seenUserNames.add(plugin.name);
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
    Readonly<{ descriptor: AnyBasePlugin; index: number }>
  >();
  const baseCoreByName = new Map<
    string,
    Readonly<{ descriptor: AnyBasePlugin; index: number }>
  >();

  normalized.user.forEach((descriptor, index) => {
    userByName.set(descriptor.name, { descriptor, index });
  });
  normalized.baseCore.forEach((descriptor, index) => {
    baseCoreByName.set(descriptor.name, { descriptor, index });
  });

  const overriddenNames = new Set<string>();

  for (const plugin of ordered) {
    for (const targetName of Object.keys(plugin.override)) {
      overriddenNames.add(targetName);
    }
  }

  const slots: GraphTemplateSlot[] = [];

  for (const plugin of ordered) {
    const userEntry = userByName.get(plugin.name);
    const baseEntry = baseCoreByName.get(plugin.name);
    const inputEntry = userEntry
      ? { ...userEntry, role: 'user' as const }
      : baseEntry
        ? { ...baseEntry, role: 'baseCore' as const }
        : null;
    const isOverridden = overriddenNames.has(plugin.name);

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
