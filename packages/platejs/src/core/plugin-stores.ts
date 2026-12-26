import { cloneStateValue, createNullProtoRecord, sameValue } from './clone';
import { EDITOR_INTERNALS } from './commit-pipeline';
import type { Editor } from './editor-types';
import type { PluginStoreSpec, StateStore } from './facets';
import { LIVE_PLUGIN_STORES, STORE_RESET_HOOK } from './plugin-core';
import {
  failType,
  getOrInit,
  isFunction,
  isObj,
  isString,
  makeSub,
} from './plugin-utils';
import { readStateOf } from './reader';

export type { StateStore };

/** Creates an observable reactive state store initialized from a value. */
export function createStateStore<TState extends object>(
  initial: TState
): StateStore<TState> {
  let state = cloneStateValue(initial, 'snapshot');
  const listeners = new Set<
    (next: Readonly<TState>, prev: Readonly<TState>) => void
  >();
  return {
    get: ((key?: keyof TState) =>
      key === undefined ? state : state[key]) as StateStore<TState>['get'],
    set: (keyOrPatch: any, value?: any) => {
      const prev = state;
      const isUpdater = isFunction(keyOrPatch);
      let patch: Partial<TState>;
      if (isUpdater) {
        const draft = cloneStateValue(prev, 'draft');
        patch =
          (keyOrPatch as (d: TState) => Partial<TState> | undefined)(draft) ??
          draft;
        if (typeof patch !== 'object') {
          failType('Plugin state update must return an object or undefined.');
        }
      } else {
        patch =
          typeof keyOrPatch === 'object'
            ? keyOrPatch
            : ({ [keyOrPatch]: value } as Partial<TState>);
      }
      const changed = createNullProtoRecord() as Partial<TState>;
      const eq = isUpdater ? sameValue : Object.is;
      let dirty = false;
      for (const key in patch) {
        if (
          Object.hasOwn(patch, key) &&
          !(Object.hasOwn(prev, key) && eq(prev[key], patch[key]))
        ) {
          changed[key] = patch[key];
          dirty = true;
        }
      }
      if (!dirty) return;
      state = Object.freeze({
        ...prev,
        ...cloneStateValue(changed, 'snapshot'),
      });
      for (const listener of listeners) listener(state, prev);
    },
    snapshot: () => state,
    subscribe: makeSub(listeners),
  };
}

type OptRec = Record<string, unknown>;
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- dynamic plugin store default
type DynamicPluginRecord = Record<string, any>;

const VIEW_PLUGIN_STORES =
  /*#__PURE__*/
  new WeakMap<object, Map<string, StateStore<OptRec>>>();

const STATIC_STORE_OWNERS =
  /*#__PURE__*/
  new WeakMap<object, Editor>();

/** Associates a detached static read editor with its live owner editor for plugin store reads. */
export function registerStaticStoreOwner(
  readEditor: object,
  owner: Editor
): void {
  STATIC_STORE_OWNERS.set(readEditor, owner);
}

const initObj = (raw: unknown, arg?: unknown): OptRec => {
  const v = isFunction(raw) ? raw(arg) : raw;
  return isObj(v) ? v : {};
};

const keyOf = (keyOrHandle: string | { readonly key: string }): string =>
  isString(keyOrHandle) ? keyOrHandle : keyOrHandle.key;

const rootOf = (editor: Editor): Editor => {
  const owner =
    EDITOR_INTERNALS.get(editor)?.parentEditor ??
    STATIC_STORE_OWNERS.get(editor) ??
    (editor as unknown as { '~state'?: { editor?: Editor } })['~state']?.editor;
  return owner && owner !== editor ? rootOf(owner) : editor;
};

const initialFor = (
  owner: Editor,
  key: string,
  field: 'initialState' | 'initialViewState'
): OptRec => {
  const pl = readStateOf(owner).plugins;
  const opts = pl?.pluginOptions.get(key);
  let spec: PluginStoreSpec | undefined;
  if (pl) {
    for (const tok of pl.facetValues.keys()) {
      if (tok.name === 'platejs:pluginStore') {
        spec = (pl.getFacet(tok) as ReadonlyMap<string, PluginStoreSpec>).get(
          key
        );
        break;
      }
    }
  }
  return {
    ...(field === 'initialState' ? initObj(opts?.defaultState, opts) : null),
    ...initObj(spec?.[field], opts),
    ...initObj(opts?.[field], opts),
  };
};

const readStore = <T extends object>(
  bag: WeakMap<object, Map<string, StateStore<OptRec>>>,
  owner: Editor,
  plugin: string | { readonly key: string },
  field: 'initialState' | 'initialViewState'
): StateStore<T> => {
  STORE_RESET_HOOK.reset ??= resetPluginStores;
  STORE_RESET_HOOK.get ??= [getPluginStore, getPluginViewStore];
  const key = keyOf(plugin);
  const map = getOrInit(bag, owner, () => new Map());
  return getOrInit(map, key, () =>
    createStateStore<OptRec>(initialFor(owner, key, field))
  ) as StateStore<T>;
};

/** Returns the reactive per-editor state store for `plugin` on `editor`. */
export const getPluginStore = <T extends object = DynamicPluginRecord>(
  editor: Editor,
  plugin: string | { readonly key: string }
): StateStore<T> =>
  readStore(
    LIVE_PLUGIN_STORES as WeakMap<object, Map<string, StateStore<OptRec>>>,
    rootOf(editor),
    plugin,
    'initialState'
  );

/** Returns the reactive per-view state store for `plugin` on `editor` or view. */
export const getPluginViewStore = <T extends object = DynamicPluginRecord>(
  editor: Editor,
  plugin: string | { readonly key: string }
): StateStore<T> =>
  readStore(VIEW_PLUGIN_STORES, editor, plugin, 'initialViewState');

const copyStoreMap = (
  bag: WeakMap<object, Map<string, StateStore<OptRec>>>,
  from: Editor,
  to: Editor
) => {
  const src = bag.get(from);
  if (!src?.size) return;
  const dst = getOrInit(bag, to, () => new Map());
  for (const [key, store] of src) {
    const existing = dst.get(key);
    if (existing) existing.set(store.snapshot());
    else dst.set(key, createStateStore<OptRec>(store.snapshot()));
  }
};

/** Copies snapshots of all per-editor and per-view plugin stores from `source` to `target`. */
export function copyPluginStores(source: Editor, target: Editor): void {
  copyStoreMap(
    LIVE_PLUGIN_STORES as WeakMap<object, Map<string, StateStore<OptRec>>>,
    rootOf(source),
    rootOf(target)
  );
  copyStoreMap(VIEW_PLUGIN_STORES, source, target);
}

/** Resets all per-editor plugin stores to their initial values (e.g. after session swap). */
export function resetPluginStores(editor: Editor): void {
  const owner = rootOf(editor);
  const map = (
    LIVE_PLUGIN_STORES as WeakMap<object, Map<string, StateStore<OptRec>>>
  ).get(owner);
  if (!map) return;
  for (const [key, store] of map) {
    store.set(initialFor(owner, key, 'initialState'));
  }
}
