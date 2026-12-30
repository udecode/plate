import type { Editor } from './editor';
import { pluginStoreFacet, type ViewScope } from './facets';
import { compiledOf, hostOf, type Reader } from './reader';
import { createSignal } from './signal';

/** State of a plugin that is not part of the document. */
export interface StateStore<T extends object> {
  get(): Readonly<T>;
  get<K extends keyof T>(key: K): T[K];
  set(patch: Partial<T> | ((current: Readonly<T>) => Partial<T> | void)): void;
  set<K extends keyof T>(key: K, value: T[K]): void;
  readonly subscribe: (
    listener: (state: Readonly<T>, previous: Readonly<T>) => void
  ) => () => void;
}
/** Makes a store. Listeners hear of a change only when a value differs. */
export function createStateStore<T extends object>(initial: T): StateStore<T> {
  let state: Readonly<T> = Object.freeze({ ...initial });
  const { tell, subscribe } =
    createSignal<[state: Readonly<T>, previous: Readonly<T>]>();
  function get(): Readonly<T>;
  function get<K extends keyof T>(key: K): T[K];
  function get(key?: keyof T) {
    return key === undefined ? state : state[key];
  }
  function set(
    target:
      | keyof T
      | Partial<T>
      | ((current: Readonly<T>) => Partial<T> | void),
    value?: T[keyof T]
  ) {
    const previous = state;
    const patch =
      typeof target === 'function'
        ? (target(previous) ?? {})
        : typeof target === 'object'
          ? target
          : { [target]: value };
    const names = Object.keys(patch) as Array<keyof T>;
    const next = patch as Partial<T>;
    if (names.every((name) => Object.is(previous[name], next[name]))) return;
    state = Object.freeze({ ...previous, ...next });
    tell(state, previous);
  }
  return {
    get,
    set,
    subscribe,
  };
}

/** Names a plugin. A handle also carries the type of its state, and a key alone does not. */
export type PluginRef = string | Readonly<{ key: string }>;
type State<S> = S extends object ? S : Record<string, unknown>;
/** Infers the editor-scoped store state type declared by plugin `P`. */
export type StoreOf<P> = State<
  P extends Readonly<{ __store?: infer S }> ? S : unknown
>;
/** Infers the view-scoped store state type declared by plugin `P`. */
export type ViewStoreOf<P> = State<
  P extends Readonly<{ __viewStore?: infer S }> ? S : unknown
>;

function storeIn(
  stores: Map<string, StateStore<object>>,
  reader: Reader,
  key: string,
  field: 'initialState' | 'initialViewState'
): StateStore<object> {
  const known = stores.get(key);
  if (known) return known;
  const { getFacet, options } = compiledOf(reader);
  const own = options.get(key) ?? {};
  const values = [{ ...own, key }, ...getFacet(pluginStoreFacet)]
    .filter((spec) => spec.key === key)
    .map(({ [field]: value }) =>
      typeof value === 'function' ? value(own) : value
    );
  // The first value has the highest precedence, so later ones only fill in.
  const store = createStateStore(Object.assign({}, ...values.reverse()));
  stores.set(key, store);
  return store;
}
/** The state of a plugin in an editor. All views share it. */
export const getPluginStore = <P extends PluginRef>(
  reader: Reader,
  plugin: P
): StateStore<StoreOf<P>> =>
  storeIn(
    hostOf(reader).stores,
    reader,
    typeof plugin === 'string' ? plugin : plugin.key,
    'initialState'
  ) as unknown as StateStore<StoreOf<P>>;

const viewStores =
  /*#__PURE__*/
  new WeakMap<object, Map<string, StateStore<object>>>();
const primaryScopes =
  /*#__PURE__*/
  new WeakMap<Editor, ViewScope>();
/** Releases a view scope from primary-scope binding when its React root unmounts. */
export function releaseViewScope(scope: ViewScope): void {
  if (primaryScopes.get(scope.editor) === scope) {
    primaryScopes.delete(scope.editor);
  }
}
/** The state of a plugin in one view. Without a view it is that of the editor on its own. */
export function getPluginViewStore<P extends PluginRef>(
  view: Editor | ViewScope,
  plugin: P
): StateStore<ViewStoreOf<P>> {
  const editor = 'editor' in view ? view.editor : view;
  let key: object = view;
  if ('editor' in view) {
    const primary = primaryScopes.get(editor);
    if (!primary || primary === view) {
      if (!primary) primaryScopes.set(editor, view);
      key = editor;
    }
  }
  const stores = viewStores.get(key) ?? new Map<string, StateStore<object>>();
  viewStores.set(key, stores);
  return storeIn(
    stores,
    editor,
    typeof plugin === 'string' ? plugin : plugin.key,
    'initialViewState'
  ) as unknown as StateStore<ViewStoreOf<P>>;
}
/** Gives another editor the plugin states of this one. */
export function copyPluginStores(from: Reader, to: Reader): void {
  const { stores } = hostOf(to);
  for (const [key, store] of hostOf(from).stores) {
    const known = stores.get(key);
    if (known) known.set(store.get());
    else stores.set(key, createStateStore(store.get()));
  }
}
