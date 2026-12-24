import { useMemo, useCallback } from 'react';

import type { Editor as CoreEditor } from '../../../core';
import { fieldGet, indexGet, isEditorViewing } from '../../../core';
import { subscribeReactCommits } from '../../../react/context';
import {
  useContextOrControllerEditor,
  useEditor,
} from '../../react/controller';
import {
  isObj,
  isEditorLike,
  NOOP,
  subscribeDomRuntime,
  EDITOR_DOM_RUNTIME,
} from '../../react/dom-state';
import {
  useEditorSelector,
  resolveStoreEquality,
  useCachedExternalStore,
  type UseEditorSelectorOptions,
} from '../../react/selectors';
import type { Editor } from '../../react/types';
import type { EditorStateField, SpeculativeLaneSnapshot } from '../../root';
import {
  subscribeEditorViewState,
  getEditorReadOnlyState,
  getEditorViewingState,
} from '../../root/base';

/** Subscribes to the computed value of a derived editor index. */
export function useEditorIndex<T>(
  index: {
    readonly compute: (ctx: any, rootKey?: any) => T;
    readonly equals?: (next: T, previous: T) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T;

export function useEditorIndex(
  index: {
    readonly compute?: (ctx: any, rootKey?: any) => unknown;
    readonly equals?: (next: any, previous: any) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: any, previous: any) => boolean)
    | { readonly equalityFn?: (next: any, previous: any) => boolean }
): any;

export function useEditorIndex<T>(
  index: {
    readonly compute?: (ctx: any, rootKey?: any) => T;
    readonly equals?: (next: T, previous: T) => boolean;
  },
  rootKey?: any,
  options?:
    | ((next: T, previous: T) => boolean)
    | { readonly equalityFn?: (next: T, previous: T) => boolean }
): T {
  return useEditorSelector(
    (ed) => indexGet(ed, index, rootKey),
    typeof options === 'function'
      ? options
      : (options?.equalityFn ?? index.equals ?? Object.is)
  );
}

type ResolveReactPluginState<P> = (
  P extends { readonly base: infer B } ? B : P
) extends {
  readonly of: (
    editor: any
  ) => import('../../../core').PluginHandleAccess<
    any,
    any,
    any,
    infer TState extends object
  >;
}
  ? [TState[keyof TState]] extends [never]
    ? any
    : string extends keyof TState
      ? any
      : TState
  : any;

export function isPluginHandleLike(
  value: unknown
): value is { readonly key: string } {
  return isObj(value) && typeof value.key === 'string';
}

const EMPTY_PLUGIN_STORE_STATE: Readonly<Record<string, unknown>> =
  Object.freeze({});

function subscribePluginStoreAcrossSessionSwaps(
  targetEditor: CoreEditor,
  pluginHandle: { readonly key: string },
  kind: 'store' | 'viewStore',
  pluginStore: { readonly subscribe: (cb: () => void) => () => void },
  onStoreChange: () => void
): () => void {
  const notify = () => onStoreChange();
  let unsubStore = pluginStore.subscribe(notify);
  const unsubEditor = subscribeReactCommits(
    targetEditor,
    'session',
    (commit) => Boolean(commit.sessionSwapped),
    () => {
      unsubStore();
      unsubStore = targetEditor.plugin(pluginHandle)[kind].subscribe(notify);
      onStoreChange();
    }
  );
  return () => {
    unsubStore();
    unsubEditor();
  };
}

function usePluginOrViewStoreImpl<T>(
  kind: 'store' | 'viewStore',
  ...input: any[]
): T {
  const [arg0, arg1, arg2] = input;
  const isViewSelectorOnly = kind === 'viewStore' && typeof arg0 === 'function';
  const hasExplicitEditor = !isViewSelectorOnly && isEditorLike(arg0);
  const ctxEditor = useContextOrControllerEditor(
    hasExplicitEditor ? arg0 : undefined
  );
  const targetEditor = hasExplicitEditor ? arg0 : ctxEditor;
  const rawPlugin = isViewSelectorOnly ? null : hasExplicitEditor ? arg1 : arg0;
  const keyOrSelector = isViewSelectorOnly
    ? arg0
    : hasExplicitEditor
      ? arg2
      : arg1;
  const args = input.slice(isViewSelectorOnly ? 1 : hasExplicitEditor ? 3 : 2);
  const named = typeof keyOrSelector === 'string';
  const eq = resolveStoreEquality<T>(named ? undefined : args[0]);

  const pluginHandle = useMemo(
    () => (isPluginHandleLike(rawPlugin) ? rawPlugin : null),
    [rawPlugin]
  );

  const pluginStore = (() => {
    if (!targetEditor || !pluginHandle) return null;
    const resolved = targetEditor.plugin(pluginHandle);
    if (!resolved.installed) {
      throw new Error(`Plate plugin "${pluginHandle.key}" is not installed.`);
    }
    if (kind === 'viewStore') {
      const vs = resolved.viewStore;
      const snap = vs?.get?.();
      if (
        snap &&
        typeof snap === 'object' &&
        Object.keys(snap).length === 0 &&
        resolved.store
      ) {
        const storeSnap = resolved.store.get?.();
        if (
          storeSnap &&
          typeof storeSnap === 'object' &&
          Object.keys(storeSnap).length > 0
        ) {
          return resolved.store;
        }
      }
      return vs;
    }
    return resolved[kind];
  })();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (isViewSelectorOnly) {
        if (!targetEditor) return NOOP;
        const unsubView = subscribeEditorViewState(targetEditor, onStoreChange);
        const unsubDom = subscribeDomRuntime(targetEditor, onStoreChange);
        return () => {
          unsubView();
          unsubDom();
        };
      }
      if (!targetEditor || !pluginStore || !pluginHandle) return NOOP;
      return subscribePluginStoreAcrossSessionSwaps(
        targetEditor,
        pluginHandle,
        kind,
        pluginStore,
        onStoreChange
      );
    },
    [isViewSelectorOnly, kind, pluginHandle, pluginStore, targetEditor]
  );

  return useCachedExternalStore(
    subscribe,
    (): T => {
      let rawState: Record<string, unknown>;
      if (isViewSelectorOnly) {
        const domState = targetEditor
          ? EDITOR_DOM_RUNTIME.get(targetEditor)
          : undefined;
        rawState = {
          authored: domState?.authored,
          composing: domState?.composing ?? false,
          focused: domState?.focused ?? false,
          readOnly: targetEditor
            ? (getEditorReadOnlyState(targetEditor) ?? false)
            : false,
          viewing: targetEditor
            ? (getEditorViewingState(targetEditor) ?? false)
            : false,
        };
      } else {
        rawState = (
          typeof pluginStore?.snapshot === 'function'
            ? pluginStore.snapshot()
            : typeof pluginStore?.get === 'function'
              ? pluginStore.get()
              : EMPTY_PLUGIN_STORE_STATE
        ) as Record<string, unknown>;
      }
      if (typeof keyOrSelector === 'function') {
        return keyOrSelector(rawState) as T;
      }
      if (typeof keyOrSelector === 'string') {
        if (Object.hasOwn(rawState, keyOrSelector)) {
          const fieldVal = rawState[keyOrSelector];
          if (args[0] !== undefined && typeof fieldVal === 'function') {
            return (fieldVal as (...values: unknown[]) => T)(...args);
          }
          return fieldVal as T;
        }
        if (targetEditor && pluginHandle) {
          const resolved = targetEditor.plugin(pluginHandle);
          const apiRecord = resolved.api as
            | Readonly<Record<string, unknown>>
            | undefined;
          const readRecord = resolved.read as
            | Readonly<Record<string, unknown>>
            | undefined;
          const candidate =
            apiRecord && Object.hasOwn(apiRecord, keyOrSelector)
              ? apiRecord[keyOrSelector]
              : readRecord && Object.hasOwn(readRecord, keyOrSelector)
                ? readRecord[keyOrSelector]
                : undefined;
          if (typeof candidate === 'function') {
            return (candidate as (...values: unknown[]) => T)(...args);
          }
          if (candidate !== undefined) {
            return candidate as T;
          }
        }
        if (kind === 'store' && pluginHandle) {
          throw new Error(
            `Plate plugin "${pluginHandle.key}" has no state field or selector "${keyOrSelector}".`
          );
        }
        return undefined as T;
      }
      return rawState as T;
    },
    eq,
    pluginStore,
    named && args.length ? undefined : keyOrSelector,
    pluginStore?.snapshot
  );
}

type StorePluginRef = { readonly key?: string; readonly name?: string };

type StoreApi<P extends StorePluginRef> = P extends {
  readonly of: (editor: any) => { readonly api: infer A };
}
  ? string extends keyof A
    ? import('../../../core').PluginInstanceAccess<P>['api']
    : A
  : import('../../../core').PluginInstanceAccess<P>['api'];

type NamedStoreMembers<P extends StorePluginRef> =
  string extends keyof ResolveReactPluginState<P>
    ? StoreApi<P>
    : Omit<StoreApi<P>, keyof ResolveReactPluginState<P>> &
        ResolveReactPluginState<P>;

type NamedStoreKey<P extends StorePluginRef> = {
  [K in keyof NamedStoreMembers<P>]-?: NonNullable<
    NamedStoreMembers<P>[K]
  > extends (...args: never[]) => unknown
    ? K
    : never;
}[keyof NamedStoreMembers<P>] &
  string;

type NamedStoreFn<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
> = Extract<NamedStoreMembers<P>[K], (...args: never[]) => unknown>;

export type StoreEqOption<T> =
  | ((a: T, b: T) => boolean)
  | { readonly equalityFn?: (a: T, b: T) => boolean };

/** Subscribes to a key or selector from a plugin's shared model store. */
export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];

export function usePluginStore<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
>(
  plugin: P,
  key: K,
  ...args: Parameters<NamedStoreFn<P, K>>
): ReturnType<NamedStoreFn<P, K>>;

export function usePluginStore<
  P extends StorePluginRef,
  K extends NamedStoreKey<P>,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...args: Parameters<NamedStoreFn<P, K>>
): ReturnType<NamedStoreFn<P, K>>;

export function usePluginStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
): T;

export function usePluginStore<
  P extends StorePluginRef,
  K extends keyof ResolveReactPluginState<P> & string,
>(
  editor: Editor,
  plugin: P,
  key: K,
  ...rest: any[]
): ResolveReactPluginState<P>[K];

export function usePluginStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  equalityFn?: StoreEqOption<T>
): T;

export function usePluginStore<T = any>(...args: any[]): T {
  return usePluginOrViewStoreImpl<T>('store', ...args);
}

type ViewStoreKey<P> = string extends keyof ResolveReactPluginState<P>
  ? never
  : keyof ResolveReactPluginState<P> & string;

/** Subscribes to a key or selector from a plugin's view-scoped store. */
export function useViewStore<
  P extends StorePluginRef,
  K extends ViewStoreKey<P>,
>(plugin: P, key: K): ResolveReactPluginState<P>[K];

export function useViewStore<P extends StorePluginRef, T = any>(
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;

export function useViewStore<
  P extends StorePluginRef,
  K extends ViewStoreKey<P>,
>(editor: Editor, plugin: P, key: K): ResolveReactPluginState<P>[K];

export function useViewStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  selector: (state: ResolveReactPluginState<P>) => T,
  options?: { readonly equalityFn?: (a: T, b: T) => boolean }
): T;

export function useViewStore<T = any>(
  selector: (state: any) => T,
  equalityFn?: (a: T, b: T) => boolean
): T;

export function useViewStore<T = any>(...args: any[]): T {
  return usePluginOrViewStoreImpl<T>('viewStore', ...args);
}

/** Equality comparator options for subscribing to an EditorStateField. */
export type UseStateFieldValueOptions<TValue = unknown> = Pick<
  UseEditorSelectorOptions<TValue>,
  'equalityFn'
>;

/** Updater function writing a new value or functional update to an EditorStateField. */
export type StateFieldSetter<TValue> = (
  value: TValue | ((previous: TValue) => TValue),
  policy?: Record<string, unknown>
) => void;

/** Subscribes to the current value of an EditorStateField on the active editor. */
export function useStateFieldValue<T>(
  field: EditorStateField<T> | { readonly initial: () => T },
  options?: UseStateFieldValueOptions<T>
): T {
  return useEditorSelector((ed) => fieldGet(ed, field), options);
}

/** Returns a stable setter callback for updating an EditorStateField in a transaction. */
export function useSetStateField<T>(
  field: EditorStateField<T> | { readonly initial: () => T }
): StateFieldSetter<T> {
  const editor = useEditor();
  return useCallback(
    (value: T | ((previous: T) => T), _policy?: Record<string, unknown>) => {
      if (editor.state.readOnly || isEditorViewing(editor)) {
        throw new Error('Cannot set a field in a read-only editor.');
      }
      editor.tx((tx) => {
        const next =
          typeof value === 'function'
            ? (value as (prev: T) => T)(fieldGet(editor, field))
            : value;
        tx.setField(field, next);
      });
    },
    [editor, field]
  );
}

/** Subscribes to snapshots or a selected slice from an active speculative editing lane. */
export function useSpeculativeLane(
  editorOrLane?: any,
  laneOrSelector?: any,
  selectorOrOptions?: (snapshot: SpeculativeLaneSnapshot) => any,
  _opts?: any
): any {
  const lane =
    editorOrLane && typeof editorOrLane.snapshot === 'function'
      ? editorOrLane
      : laneOrSelector && typeof laneOrSelector.snapshot === 'function'
        ? laneOrSelector
        : null;
  const selector =
    typeof selectorOrOptions === 'function'
      ? selectorOrOptions
      : typeof laneOrSelector === 'function'
        ? laneOrSelector
        : undefined;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      typeof lane?.subscribe === 'function'
        ? (lane.subscribe(onStoreChange) as () => void)
        : NOOP,
    [lane]
  );
  return useCachedExternalStore(subscribe, (): any => {
    const snap = (
      lane
        ? lane.snapshot()
        : { active: false, id: '', value: { children: [] } }
    ) as SpeculativeLaneSnapshot;
    return selector ? selector(snap) : lane ? snap : null;
  });
}

const EMPTY_SPECULATIVE_LANES: readonly unknown[] = Object.freeze([]);

/** Returns the list of active speculative editing lanes for an editor. */
export function useSpeculativeLanes(_editor?: Editor): readonly unknown[] {
  return useMemo(() => EMPTY_SPECULATIVE_LANES, []);
}
