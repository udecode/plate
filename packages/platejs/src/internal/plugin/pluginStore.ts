import {
  getViewPresentation,
  onPresentationRelease,
  reportEditorLifecycleError,
  type RuntimeAnyEditor,
  type ViewPresentation,
} from '../../facade';
import type {
  AnyBasePluginDefinition,
  AnyBasePlugin,
  InferPluginStoreState,
  InferSelectors,
  PluginReference,
  PluginStore,
} from '../../lib';
import {
  createZustandStore,
  type ZustandStoreApi,
} from '../../lib/libs/zustand';
import type { InternalPluginDefinitionOf } from '../../lib/plugin/pluginDefinitionLookup.internal';
import {
  brandPluginDescriptor,
  freezePluginDataSnapshot,
  getPluginSchemaFamily,
  isImmutablePluginData,
  isNominalPluginDescriptor,
} from '../utils/mergePlugins';
import { getPlateRuntimeOwner } from './plateRuntime';

type PluginStoreBase<
  C extends AnyBasePluginDefinition = AnyBasePluginDefinition,
> = ZustandStoreApi<InferPluginStoreState<C>>;

export type InternalPluginStore<
  C extends AnyBasePluginDefinition = AnyBasePluginDefinition,
> = {
  readonly base: PluginStoreBase<C>;
  readonly public: PluginStore<C>;
  readonly selectors: InferSelectors<C>;
};

type DraftRecord = {
  base: Record<PropertyKey, unknown> | unknown[];
  children: Map<PropertyKey, DraftRecord>;
  copy: Record<PropertyKey, unknown> | unknown[] | null;
  modified: boolean;
  parent: DraftRecord | null;
  proxy: object;
};

const DRAFT_STATE = Symbol('pluginStoreDraft');

const isDraftable = (
  value: unknown
): value is Record<PropertyKey, unknown> | unknown[] => {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const shallowCopy = (
  value: Record<PropertyKey, unknown> | unknown[]
): Record<PropertyKey, unknown> | unknown[] => {
  if (Array.isArray(value)) return value.slice();

  const proto = Object.getPrototypeOf(value);
  const copy: Record<PropertyKey, unknown> = Object.create(proto);

  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);

    if (desc) {
      Object.defineProperty(
        copy,
        key,
        'value' in desc
          ? {
              configurable: true,
              enumerable: desc.enumerable,
              value: desc.value,
              writable: true,
            }
          : { ...desc, configurable: true }
      );
    }
  }

  return copy;
};

const markDraftModified = (
  record: DraftRecord
): Record<PropertyKey, unknown> | unknown[] => {
  let current: DraftRecord | null = record;

  while (current && !current.modified) {
    current.modified = true;
    current.copy ??= shallowCopy(current.base);
    current = current.parent;
  }

  record.copy ??= shallowCopy(record.base);

  return record.copy;
};

const finalizeDraft = (
  value: unknown,
  seen = new WeakSet<object>()
): unknown => {
  if (!value || typeof value !== 'object') return value;

  const record = (value as Record<symbol, DraftRecord | undefined>)[
    DRAFT_STATE
  ];

  if (record) {
    if (!record.modified) return record.base;

    record.copy ??= shallowCopy(record.base);
    const result = record.copy;

    for (const [key, child] of record.children) {
      if (child.modified) {
        (result as Record<PropertyKey, unknown>)[key] = finalizeDraft(
          child.proxy,
          seen
        );
      }
    }

    return result;
  }

  if (Object.isFrozen(value) || seen.has(value) || !isDraftable(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = finalizeDraft(item, seen);

      if (next !== item) changed = true;

      return next;
    });

    return changed ? out : value;
  }

  let changed = false;
  const out: Record<PropertyKey, unknown> = Object.create(
    Object.getPrototypeOf(value)
  );

  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);

    if (!desc) continue;
    if ('value' in desc) {
      const next = finalizeDraft(desc.value, seen);

      if (next !== desc.value) changed = true;
      Object.defineProperty(out, key, { ...desc, value: next });
    } else {
      Object.defineProperty(out, key, desc);
    }
  }

  return changed ? out : value;
};

const createDraftProxy = (
  base: Record<PropertyKey, unknown> | unknown[],
  parent: DraftRecord | null
): DraftRecord => {
  const record: DraftRecord = {
    base,
    children: new Map(),
    copy: null,
    modified: false,
    parent,
    proxy: null as unknown as object,
  };
  const source = () => record.copy ?? record.base;

  record.proxy = new Proxy(
    Array.isArray(base) ? [] : Object.create(Object.getPrototypeOf(base)),
    {
      deleteProperty(_, key) {
        const copy = markDraftModified(record);
        record.children.delete(key);

        return Reflect.deleteProperty(copy, key);
      },
      get(_, key, receiver) {
        if (key === DRAFT_STATE) return record;

        const existingChild = record.children.get(key);

        if (existingChild) return existingChild.proxy;

        const currentSource = source();
        const value = Reflect.get(
          currentSource,
          key,
          currentSource === base ? currentSource : receiver
        );

        if (Object.hasOwn(currentSource, key) && isDraftable(value)) {
          const child = createDraftProxy(value, record);

          record.children.set(key, child);

          return child.proxy;
        }

        return value;
      },
      getOwnPropertyDescriptor(_, key) {
        const desc = Reflect.getOwnPropertyDescriptor(source(), key);

        if (!desc) return undefined;

        return { ...desc, configurable: true, writable: true };
      },
      has(_, key) {
        return Reflect.has(source(), key);
      },
      ownKeys() {
        return Reflect.ownKeys(source());
      },
      set(_, key, nextValue) {
        const unwrapped = finalizeDraft(nextValue);

        if (
          !record.modified &&
          Object.is(Reflect.get(record.base, key), unwrapped)
        ) {
          return true;
        }

        const copy = markDraftModified(record);
        record.children.delete(key);
        if (
          Array.isArray(base) &&
          key === 'length' &&
          typeof unwrapped === 'number'
        ) {
          for (const childKey of record.children.keys()) {
            const idx = Number(childKey);

            if (Number.isInteger(idx) && idx >= unwrapped) {
              record.children.delete(childKey);
            }
          }
        }

        return Reflect.set(copy, key, unwrapped);
      },
    }
  );

  return record;
};

const producePluginState = <T, TDraft>(
  current: T,
  recipe: (draft: TDraft) => unknown
): T => {
  if (!isDraftable(current)) {
    const result = recipe(current as unknown as TDraft);

    return result === undefined ? current : (result as T);
  }

  const root = createDraftProxy(current, null);
  const result = recipe(root.proxy as unknown as TDraft);

  if (result !== undefined) {
    return finalizeDraft(result) as T;
  }

  return finalizeDraft(root.proxy) as T;
};

const createPluginStore = <C extends AnyBasePluginDefinition>(
  editor: object,
  plugin: AnyBasePlugin | PluginReference<C['name']> | C['name'],
  base: PluginStoreBase<C>,
  selectors: InferSelectors<C>
): InternalPluginStore<C> => {
  // A view store outlives the view that first asked for it, so it keeps the owner.
  const owner = getPlateRuntimeOwner(editor);
  const name = typeof plugin === 'string' ? plugin : plugin.name;
  const state = base.store.getState();

  for (const key of Object.keys(selectors)) {
    if (Object.hasOwn(state, key)) {
      throw new Error(
        `Plate plugin "${name}" defines "${key}" as both state and selector.`
      );
    }
  }

  const replace = (value: InferPluginStoreState<C>) => {
    base.set('state', snapshotPluginState(value, true));
  };
  const store: PluginStore<C> = {
    get(key?: PropertyKey, ...args: unknown[]) {
      const current = base.store.getState();

      if (key === undefined) return current;
      const selector = selectors[key as keyof InferSelectors<C>];

      if (typeof selector === 'function') {
        return selector(current, ...args);
      }
      if (Object.hasOwn(current, key)) {
        return current[key as keyof InferPluginStoreState<C>];
      }

      throw new Error(
        `Plate plugin "${name}" has no state field or selector "${String(key)}".`
      );
    },
    set(value) {
      const current = base.store.getState();

      if (typeof value === 'function') {
        replace(producePluginState(current, value));
      } else {
        replace({ ...current, ...value });
      }
    },
    subscribe: (listener) =>
      base.store.subscribe((current, previous) => {
        try {
          listener(current, previous);
        } catch (error) {
          reportEditorLifecycleError({
            cause: error,
            editor: owner,
            phase: 'snapshot-listener',
            pluginName: name,
          });
        }
      }),
  } as PluginStore<C>;

  return Object.freeze({
    base,
    public: Object.freeze(store),
    selectors: Object.freeze({ ...selectors }) as InferSelectors<C>,
  });
};

const isMinimalPluginReference = (value: object) =>
  Object.isFrozen(value) &&
  Reflect.ownKeys(value).every((key) => key === 'name');

type PluginStateSnapshotContext = Readonly<{
  canonicalReferences?: WeakMap<object, Map<string, unknown>>;
  references: WeakMap<object, unknown>;
  reuseSnapshots?: boolean;
  snapshots: WeakMap<object, unknown>;
}>;

// Frozen caller objects can still contain mutable descendants.
const ownedStateSnapshots = new WeakSet<object>();

const snapshotPluginStateValue = (
  value: unknown,
  context: PluginStateSnapshotContext
): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (isImmutablePluginData(value)) return value;
  if (context.reuseSnapshots && ownedStateSnapshots.has(value)) return value;
  if (isNominalPluginDescriptor(value)) {
    const family = getPluginSchemaFamily(value);
    const canonicalByName = family
      ? context.canonicalReferences?.get(family)
      : undefined;
    const canonicalReference = canonicalByName?.get(value.name);

    if (canonicalReference) return canonicalReference;
    if (isMinimalPluginReference(value)) {
      if (context.canonicalReferences && family) {
        const byName = canonicalByName ?? new Map<string, unknown>();

        byName.set(value.name, value);
        context.canonicalReferences.set(family, byName);
      }

      return value;
    }
    const existingReference = context.references.get(value);

    if (existingReference) return existingReference;
    const reference = Object.freeze(
      brandPluginDescriptor({ name: value.name }, value)
    );

    context.references.set(value, reference);
    if (context.canonicalReferences && family) {
      const byName = canonicalByName ?? new Map<string, unknown>();

      byName.set(value.name, reference);
      context.canonicalReferences.set(family, byName);
    }

    return reference;
  }
  const existing = context.snapshots.get(value);

  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const isFrozen = Object.isFrozen(value);
    const snapshot: unknown[] = new Array(value.length);
    let inert = true;
    let unchanged = isFrozen;

    context.snapshots.set(value, snapshot);
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const next = snapshotPluginStateValue(item, context);

      snapshot[i] = next;
      if (unchanged && next !== item) unchanged = false;
      if (inert && !isImmutablePluginData(next)) inert = false;
    }

    if (unchanged && inert) {
      ownedStateSnapshots.add(value);
      context.snapshots.set(value, value);

      return freezePluginDataSnapshot(value, true);
    }

    ownedStateSnapshots.add(snapshot);

    return freezePluginDataSnapshot(snapshot, inert);
  }
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;

  const isFrozen = Object.isFrozen(value);
  const snapshot: Record<PropertyKey, unknown> = Object.create(prototype);
  let inert = true;
  let unchanged = isFrozen;

  context.snapshots.set(value, snapshot);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value')) {
      throw new Error(
        'Plate plugin `initialState` must be data-only. Accessor properties are not supported; declare computed values as pure plugin selectors.'
      );
    }
    const next = snapshotPluginStateValue(descriptor.value, context);

    if (unchanged && next !== descriptor.value) unchanged = false;
    if (inert && !isImmutablePluginData(next)) inert = false;
    if (descriptor.enumerable && key !== '__proto__') {
      snapshot[key] = next;
    } else {
      Object.defineProperty(snapshot, key, {
        enumerable: descriptor.enumerable,
        value: next,
      });
    }
  }

  if (unchanged && inert) {
    ownedStateSnapshots.add(value);
    context.snapshots.set(value, value);

    return freezePluginDataSnapshot(value, true);
  }

  ownedStateSnapshots.add(snapshot);

  return freezePluginDataSnapshot(snapshot, inert);
};

/** Own one initial-state graph without retaining caller-owned plain data. */
export const snapshotPluginState = <T>(value: T, reuseSnapshots = false): T => {
  if (
    !value ||
    typeof value !== 'object' ||
    isImmutablePluginData(value) ||
    (reuseSnapshots && ownedStateSnapshots.has(value))
  ) {
    return value;
  }

  return snapshotPluginStateValue(value, {
    references: new WeakMap<object, unknown>(),
    reuseSnapshots,
    snapshots: new WeakMap<object, unknown>(),
  }) as T;
};

/** Canonicalize resolved state graphs through one editor-local token set. */
export const createPluginStateSnapshot = () => {
  const context: PluginStateSnapshotContext = {
    canonicalReferences: new WeakMap(),
    references: new WeakMap<object, unknown>(),
    snapshots: new WeakMap<object, unknown>(),
  };

  return <T>(value: T): T => snapshotPluginStateValue(value, context) as T;
};

type LazyPluginStoreRecord = Readonly<{
  factory: () => InternalPluginStore;
  initialState: unknown;
}>;

type PluginStoreEntry = {
  branchClonedLazy?: boolean;
  branchClonedPeeks?: Map<string, unknown>;
  lazy: Map<string, LazyPluginStoreRecord>;
  lazyPluginsByName?: Readonly<Record<string, AnyBasePlugin>>;
  plugins: Map<string, unknown>;
  views: WeakMap<ViewPresentation, Map<string, InternalPluginStore>>;
};

const PLUGIN_STORES = new WeakMap<object, PluginStoreEntry>();

const getPluginStoreEntry = (owner: object) => {
  let entry = PLUGIN_STORES.get(owner);

  if (!entry) {
    entry = { lazy: new Map(), plugins: new Map(), views: new WeakMap() };
    PLUGIN_STORES.set(owner, entry);
  }

  return entry;
};

export const clearPluginStores = (editor: object) => {
  PLUGIN_STORES.delete(getPlateRuntimeOwner(editor));
};

export const getViewStore = (
  editor: object,
  plugin: AnyBasePlugin,
  presentation: ViewPresentation
): InternalPluginStore => {
  const entry = getPluginStoreEntry(getPlateRuntimeOwner(editor));
  const stores =
    entry.views.get(presentation) ?? new Map<string, InternalPluginStore>();

  if (!entry.views.has(presentation)) {
    entry.views.set(presentation, stores);
    onPresentationRelease(presentation, () => {
      entry.views.delete(presentation);
    });
  }

  let store = stores.get(plugin.name);

  if (!store) {
    store = createPluginStore(
      editor,
      plugin,
      createZustandStore(
        snapshotPluginState(plugin.initialViewState?.() ?? {}),
        { name: plugin.name }
      ),
      {}
    );
    stores.set(plugin.name, store);
  }

  return store;
};

export const getEditorViewStore = (
  editor: RuntimeAnyEditor,
  plugin: AnyBasePlugin
) => getViewStore(editor, plugin, getViewPresentation(editor));

export function getPluginStore<P extends AnyBasePlugin & PluginReference>(
  editor: object,
  plugin: P
): InternalPluginStore<InternalPluginDefinitionOf<P>> | undefined;
export function getPluginStore<C extends AnyBasePluginDefinition>(
  editor: object,
  plugin: C['name']
): InternalPluginStore<C> | undefined;
export function getPluginStore(
  editor: object,
  plugin: AnyBasePlugin | PluginReference | string
): InternalPluginStore | undefined;
export function getPluginStore(
  editor: object,
  plugin: AnyBasePlugin | PluginReference | string
): unknown {
  const name = typeof plugin === 'string' ? plugin : plugin.name;
  const entry = PLUGIN_STORES.get(getPlateRuntimeOwner(editor));

  if (!entry) return undefined;

  const existing = entry.plugins.get(name);

  if (existing !== undefined) return existing;

  const record = entry.lazy.get(name);

  if (record) {
    entry.lazy.delete(name);
    const store = record.factory();

    entry.plugins.set(name, store);

    return store;
  }

  const lazyPlugin = entry.lazyPluginsByName?.[name];

  if (!lazyPlugin) return undefined;

  const owner = getPlateRuntimeOwner(editor);
  const peeked = entry.branchClonedPeeks?.get(name);

  if (peeked !== undefined) {
    entry.branchClonedPeeks?.delete(name);
  }
  const initialState = (
    peeked !== undefined
      ? peeked
      : entry.branchClonedLazy &&
          !isImmutablePluginData(lazyPlugin.initialState)
        ? snapshotPluginState(
            cloneBranchPluginValue(lazyPlugin.initialState, new WeakMap()),
            false
          )
        : snapshotPluginState(lazyPlugin.initialState)
  ) as Record<string, unknown>;
  const base = createZustandStore(initialState, {
    name: lazyPlugin.name,
  });
  const store = createPluginStore(
    owner,
    lazyPlugin,
    base,
    lazyPlugin.selectors
  );

  entry.plugins.set(name, store);

  return store;
}

/**
 * Read a plugin's current public state without eagerly allocating a lazy
 * Zustand store when the store has never been materialized yet.
 */
export const peekPluginState = (
  editor: object,
  plugin: AnyBasePlugin | PluginReference | string,
  fallback?: unknown
): unknown => {
  const name = typeof plugin === 'string' ? plugin : plugin.name;
  const entry = PLUGIN_STORES.get(getPlateRuntimeOwner(editor));

  if (!entry) return fallback;

  const existing = entry.plugins.get(name);

  if (existing !== undefined) {
    return (existing as InternalPluginStore).public.get();
  }

  const lazy = entry.lazy.get(name);

  if (lazy) return lazy.initialState;

  const lazyPlugin = entry.lazyPluginsByName?.[name];

  if (lazyPlugin) {
    if (
      !entry.branchClonedLazy ||
      isImmutablePluginData(lazyPlugin.initialState)
    ) {
      return lazyPlugin.initialState;
    }

    const cached = entry.branchClonedPeeks?.get(name);

    if (cached !== undefined) return cached;

    const cloned = snapshotPluginState(
      cloneBranchPluginValue(lazyPlugin.initialState, new WeakMap()),
      false
    );

    entry.branchClonedPeeks ??= new Map();
    entry.branchClonedPeeks.set(name, cloned);

    return cloned;
  }

  return fallback;
};

export const setLazyPluginStoreMap = (
  editor: object,
  pluginsByName: Readonly<Record<string, AnyBasePlugin>>
) => {
  const entry = getPluginStoreEntry(getPlateRuntimeOwner(editor));

  entry.lazyPluginsByName = pluginsByName;
};

const cloneBranchPluginValue = (
  value: unknown,
  seen: WeakMap<object, unknown>
): unknown => {
  if (value === null || typeof value !== 'object') return value;
  if (isImmutablePluginData(value) || isNominalPluginDescriptor(value)) {
    return value;
  }
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) {
    const cloned = new Date(value);

    seen.set(value, cloned);

    return cloned;
  }
  if (value instanceof RegExp) {
    const cloned = new RegExp(value.source, value.flags);

    seen.set(value, cloned);

    return cloned;
  }
  if (value instanceof Map) {
    const cloned = new Map();

    seen.set(value, cloned);
    for (const [k, v] of value) {
      cloned.set(
        cloneBranchPluginValue(k, seen),
        cloneBranchPluginValue(v, seen)
      );
    }

    return cloned;
  }
  if (value instanceof Set) {
    const cloned = new Set();

    seen.set(value, cloned);
    for (const item of value) {
      cloned.add(cloneBranchPluginValue(item, seen));
    }

    return cloned;
  }
  if (ArrayBuffer.isView(value)) {
    const Ctor = value.constructor as new (buf: ArrayBufferLike) => unknown;
    const cloned = new Ctor(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    );

    seen.set(value, cloned);

    return cloned;
  }
  if (value instanceof ArrayBuffer) {
    const cloned = value.slice(0);

    seen.set(value, cloned);

    return cloned;
  }
  if (Array.isArray(value)) {
    const cloned: unknown[] = [];

    seen.set(value, cloned);
    for (const item of value) {
      cloned.push(cloneBranchPluginValue(item, seen));
    }

    return cloned;
  }
  const proto = Object.getPrototypeOf(value);

  if (proto === Object.prototype || proto === null) {
    const cloned: Record<string, unknown> =
      proto === null ? Object.create(null) : {};

    seen.set(value, cloned);
    for (const key of Reflect.ownKeys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);

      if (!desc) continue;
      if ('value' in desc) {
        Object.defineProperty(cloned, key, {
          configurable: true,
          enumerable: desc.enumerable,
          value: cloneBranchPluginValue(desc.value, seen),
          writable: true,
        });
      } else {
        Object.defineProperty(cloned, key, desc);
      }
    }

    return cloned;
  }

  return value;
};

const clonedLazyFactories = new WeakSet<() => InternalPluginStore>();

const wrapLazyStoreWithBranchClone = (
  factory: () => InternalPluginStore
): (() => InternalPluginStore) => {
  if (clonedLazyFactories.has(factory)) return factory;

  const wrapped = () => {
    const store = factory();
    const cloned = cloneBranchPluginValue(
      store.base.store.getState(),
      new WeakMap()
    ) as Record<string, unknown>;

    store.base.set('state', snapshotPluginState(cloned, false));

    return store;
  };

  clonedLazyFactories.add(wrapped);

  return wrapped;
};

/** Clone each Plate plugin's current runtime store state from `source` into `target`. */
export const copyPluginStores = (source: object, target: object): void => {
  const sourceEntry = PLUGIN_STORES.get(getPlateRuntimeOwner(source));
  const targetEntry = PLUGIN_STORES.get(getPlateRuntimeOwner(target));

  if (!sourceEntry || !targetEntry) return;

  for (const [name, rawSource] of sourceEntry.plugins) {
    const rawTarget = getPluginStore(target, name);

    if (!rawSource || !rawTarget) continue;

    const sourceStore = rawSource as InternalPluginStore;
    const targetStore = rawTarget;
    const cloned = cloneBranchPluginValue(
      sourceStore.base.store.getState(),
      new WeakMap()
    ) as Record<string, unknown>;

    targetStore.base.set('state', snapshotPluginState(cloned, false));
  }

  const cloneLazyInitialState = (value: unknown) =>
    isImmutablePluginData(value)
      ? value
      : snapshotPluginState(
          cloneBranchPluginValue(value, new WeakMap()),
          false
        );

  for (const [name, sourceRecord] of sourceEntry.lazy) {
    const isolatedSourceFactory = wrapLazyStoreWithBranchClone(
      sourceRecord.factory
    );

    sourceEntry.lazy.set(name, {
      factory: isolatedSourceFactory,
      initialState: cloneLazyInitialState(sourceRecord.initialState),
    });

    const targetRecord = targetEntry.lazy.get(name);

    if (targetRecord) {
      targetEntry.lazy.set(name, {
        factory: wrapLazyStoreWithBranchClone(targetRecord.factory),
        initialState: cloneLazyInitialState(targetRecord.initialState),
      });
      continue;
    }

    const rawTarget = targetEntry.plugins.get(name);

    if (!rawTarget) continue;

    const sourceStore = getPluginStore(source, name);

    if (!sourceStore) continue;

    const targetStore = rawTarget as InternalPluginStore;
    const cloned = cloneBranchPluginValue(
      sourceStore.base.store.getState(),
      new WeakMap()
    ) as Record<string, unknown>;

    targetStore.base.set('state', snapshotPluginState(cloned, false));
  }

  if (sourceEntry.lazyPluginsByName) {
    sourceEntry.branchClonedLazy = true;
    targetEntry.branchClonedLazy = true;
    if (targetEntry.plugins.size > 0) {
      for (const [name, rawTarget] of targetEntry.plugins) {
        if (
          sourceEntry.plugins.has(name) ||
          sourceEntry.lazy.has(name) ||
          !Object.hasOwn(sourceEntry.lazyPluginsByName, name)
        ) {
          continue;
        }
        const sourceStore = getPluginStore(source, name);

        if (!sourceStore) continue;

        const targetStore = rawTarget as InternalPluginStore;
        const cloned = cloneBranchPluginValue(
          sourceStore.base.store.getState(),
          new WeakMap()
        ) as Record<string, unknown>;

        targetStore.base.set('state', snapshotPluginState(cloned, false));
      }
    }
  }
};
