import type { RuntimeAnyEditor } from '../../../facade';
import type { InternalPluginStore } from '../../../internal/plugin/pluginStore';

export type PluginStoreDescriptor = Readonly<{ name: string }>;

export type ErasedStoreSelector = {
  bivarianceHack(state: unknown): unknown;
}['bivarianceHack'];

type CachedSelector = (state: unknown) => unknown;

const KEY_SELECTOR_CACHE = new WeakMap<
  InternalPluginStore,
  Map<PropertyKey, CachedSelector>
>();

export const isRuntimeEditor = (value: unknown): value is RuntimeAnyEditor =>
  typeof value === 'object' &&
  value !== null &&
  'read' in value &&
  typeof value.read === 'function' &&
  'plugin' in value &&
  typeof value.plugin === 'function';

const getCachedStoreSelector = (
  store: InternalPluginStore,
  key: PropertyKey,
  create: () => CachedSelector
): CachedSelector => {
  let byKey = KEY_SELECTOR_CACHE.get(store);

  if (!byKey) {
    byKey = new Map();
    KEY_SELECTOR_CACHE.set(store, byKey);
  }

  let selector = byKey.get(key);

  if (!selector) {
    selector = create();
    byKey.set(key, selector);
  }

  return selector;
};

export function resolvePluginStoreSubscription(
  plugin: PluginStoreDescriptor,
  store: InternalPluginStore,
  keyOrSelector: PropertyKey | ErasedStoreSelector,
  args: readonly unknown[],
  requireOwnKey: boolean
) {
  let equalityFn: ((a: unknown, b: unknown) => boolean) | undefined;
  let selector: CachedSelector;

  if (typeof keyOrSelector === 'function') {
    const [options = {}] = args as [
      { equalityFn?: (a: unknown, b: unknown) => boolean }?,
    ];

    selector = keyOrSelector;
    ({ equalityFn } = options);
  } else {
    const selectors = store.selectors as Record<PropertyKey, unknown>;
    const hasNamedSelector = Object.hasOwn(selectors, keyOrSelector);
    const namedSelector = hasNamedSelector
      ? (selectors[keyOrSelector] as
          | ((state: unknown, ...selectorArgs: unknown[]) => unknown)
          | undefined)
      : undefined;

    if (namedSelector) {
      selector =
        args.length === 0
          ? getCachedStoreSelector(
              store,
              keyOrSelector,
              () => (state: unknown) => namedSelector(state)
            )
          : (state: unknown) => namedSelector(state, ...args);
    } else {
      const readField: CachedSelector = (state: unknown) => {
        if (typeof state !== 'object' || state === null) {
          throw new Error(
            `Plate plugin "${plugin.name}" store state must be an object.`
          );
        }
        if (requireOwnKey && !Object.hasOwn(state, keyOrSelector)) {
          throw new Error(
            `Plate plugin "${plugin.name}" has no state field or selector "${String(keyOrSelector)}".`
          );
        }

        return Object.hasOwn(state, keyOrSelector)
          ? Reflect.get(state, keyOrSelector)
          : undefined;
      };
      const currentState = store.base.store.getState();

      selector =
        args.length === 0 &&
        typeof currentState === 'object' &&
        currentState !== null &&
        Object.hasOwn(currentState, keyOrSelector)
          ? getCachedStoreSelector(store, keyOrSelector, () => readField)
          : readField;
    }
  }

  return { equalityFn, selector };
}
