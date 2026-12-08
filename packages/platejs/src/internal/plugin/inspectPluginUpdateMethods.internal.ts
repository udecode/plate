import { isTxOnlyMethod } from '../../facade';
import type { AnyBasePlugin, Editor } from '../../lib';
import { createPluginContext } from '../../lib/plugin/createPluginContext.internal';
import type { CompiledPlateModel } from './compilePlateModel';
import { getRenderOnlyBasePlugin } from './pluginResolutionCache.internal';

const UPDATE_METHODS_CACHE = new WeakMap<
  readonly AnyBasePlugin[],
  WeakMap<object, Readonly<Record<string, readonly string[]>>>
>();
const UPDATE_METHODS_BY_PLUGIN = new WeakMap<
  AnyBasePlugin,
  WeakMap<object, readonly string[] | null>
>();
const NO_BINDING_KEY = Object.freeze({});

type UpdateMethodsTrieNode = {
  children?: WeakMap<object, UpdateMethodsTrieNode>;
  byName?: Map<string, UpdateMethodsTrieNode>;
  value?: Readonly<Record<string, readonly string[]>>;
};

const UPDATE_METHODS_TRIE_ROOT: UpdateMethodsTrieNode = {};
const EMPTY_UPDATE_METHOD_TOKEN = Object.freeze({});

export const inspectPluginUpdateMethods = (
  editor: Editor,
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
) => {
  const canCache = Object.isFrozen(pluginList);

  if (canCache) {
    const cached = UPDATE_METHODS_CACHE.get(pluginList)?.get(model.bindings);

    if (cached) return cached;
  }

  let probe: unknown;
  const updateMethods: Record<string, readonly string[]> = Object.create(null);
  let trieNode = UPDATE_METHODS_TRIE_ROOT;
  const stepTrie = (name: string, methods: readonly string[] | null) => {
    let { byName } = trieNode;

    if (!byName) {
      byName = new Map();
      trieNode.byName = byName;
    }
    let nameNode = byName.get(name);

    if (!nameNode) {
      nameNode = {};
      byName.set(name, nameNode);
    }
    const token = methods ?? EMPTY_UPDATE_METHOD_TOKEN;
    let { children } = nameNode;

    if (!children) {
      children = new WeakMap();
      nameNode.children = children;
    }
    let next = children.get(token);

    if (!next) {
      next = {};
      children.set(token, next);
    }
    trieNode = next;
  };

  pluginList.forEach((plugin) => {
    const binding = model.byName[plugin.name];
    const bindingKey = binding ?? NO_BINDING_KEY;
    const methodCacheOwner = getRenderOnlyBasePlugin(plugin) ?? plugin;
    const cachedForPlugin =
      UPDATE_METHODS_BY_PLUGIN.get(methodCacheOwner)?.get(bindingKey);

    if (cachedForPlugin !== undefined) {
      if (cachedForPlugin !== null) {
        updateMethods[plugin.name] = cachedForPlugin;
      }
      stepTrie(plugin.name, cachedForPlugin);

      return;
    }

    const names = new Set<string>([
      ...(binding?.elementType ? ['insert', 'remove', 'set'] : []),
      ...(binding?.kind === 'mark' ? ['clear', 'set', 'toggle'] : []),
    ]);

    if (typeof plugin.update !== 'function') {
      const entry = names.size > 0 ? Object.freeze([...names]) : null;

      if (entry) {
        updateMethods[plugin.name] = entry;
      }
      let byBinding = UPDATE_METHODS_BY_PLUGIN.get(methodCacheOwner);

      if (!byBinding) {
        byBinding = new WeakMap();
        UPDATE_METHODS_BY_PLUGIN.set(methodCacheOwner, byBinding);
      }
      byBinding.set(bindingKey, entry);
      stepTrie(plugin.name, entry);

      return;
    }

    probe ??= new Proxy(() => probe, {
      apply: () => probe,
      get: () => probe,
    });

    let group: object;

    try {
      group = Reflect.apply(plugin.update, undefined, [
        Object.assign(Object.create(createPluginContext(editor, plugin)), {
          context: probe,
          tx: probe,
        }),
      ]) as object;
    } catch (error) {
      throw new Error(
        `Plate update namespace "${plugin.name}" could not be inspected. Update factories must construct commands without executing document work.`,
        { cause: error }
      );
    }

    if (isTxOnlyMethod(group)) {
      names.clear();
    } else {
      Object.entries(group).forEach(([name, value]) => {
        if (typeof value !== 'function') return;

        if (isTxOnlyMethod(value)) {
          names.delete(name);
        } else {
          names.add(name);
        }
      });
    }
    const frozenNames = Object.freeze([...names]);

    updateMethods[plugin.name] = frozenNames;

    let byBinding = UPDATE_METHODS_BY_PLUGIN.get(methodCacheOwner);

    if (!byBinding) {
      byBinding = new WeakMap();
      UPDATE_METHODS_BY_PLUGIN.set(methodCacheOwner, byBinding);
    }
    byBinding.set(bindingKey, frozenNames);
    stepTrie(plugin.name, frozenNames);
  });

  if (!trieNode.value) {
    trieNode.value = Object.freeze(updateMethods);
  }
  const frozenUpdateMethods = trieNode.value;

  if (canCache) {
    let byBindings = UPDATE_METHODS_CACHE.get(pluginList);

    if (!byBindings) {
      byBindings = new WeakMap();
      UPDATE_METHODS_CACHE.set(pluginList, byBindings);
    }
    byBindings.set(model.bindings, frozenUpdateMethods);
  }

  return frozenUpdateMethods;
};
