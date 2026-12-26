import { useCallback, useMemo } from 'react';

import type { Editor as CoreEditor, StateStore } from '../../../core';
import {
  fieldGet,
  getPluginStore,
  getPluginViewStore,
  getSpeculativeLane,
  getSpeculativeLanes,
  hasPlugin,
  indexGet,
  isEditorViewing,
  subscribeSpeculativeLanes,
} from '../../../core';
import { subscribeReactCommits } from '../../../react/context';
import {
  useContextOrControllerEditor,
  useEditor,
} from '../../../react/controller';
import {
  EDITOR_DOM_RUNTIME,
  isEditorLike,
  isObj,
  NOOP,
  ReactUpdatePolicy,
  subscribeDomRuntime,
} from '../../../react/dom-state';
import {
  resolveStoreEquality,
  useCachedExternalStore,
  useEditorSelector,
  type UseEditorSelectorOptions,
} from '../../../react/selectors';
import type { Editor } from '../../../react/types';
import type { EditorStateField, SpeculativeLaneSnapshot } from '../../root';
import {
  getEditorReadOnlyState,
  getEditorViewingState,
  subscribeEditorViewState,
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

export function isPluginHandleLike(
  value: unknown
): value is { readonly key: string } {
  return isObj(value) && typeof value.key === 'string';
}

const EMPTY_PLUGIN_STORE_STATE: Readonly<Record<string, unknown>> =
  Object.freeze({});

function resolveStore(
  editor: CoreEditor,
  pluginHandle: { readonly key: string },
  kind: 'store' | 'viewStore'
): StateStore<any> | undefined {
  if (kind === 'viewStore') {
    const vs = getPluginViewStore(editor, pluginHandle);
    const snap = vs?.get?.();
    if (snap && typeof snap === 'object' && Object.keys(snap).length === 0) {
      const ms = getPluginStore(editor, pluginHandle);
      const msSnap = ms?.get?.();
      if (
        msSnap &&
        typeof msSnap === 'object' &&
        Object.keys(msSnap).length > 0
      ) {
        return ms;
      }
    }
    return vs ?? getPluginStore(editor, pluginHandle);
  }
  return getPluginStore(editor, pluginHandle);
}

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
      const nextStore = resolveStore(targetEditor, pluginHandle, kind);
      unsubStore = nextStore ? nextStore.subscribe(notify) : NOOP;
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
    if (!hasPlugin(targetEditor, pluginHandle)) {
      throw new Error(`Plate plugin "${pluginHandle.key}" is not installed.`);
    }
    return resolveStore(targetEditor, pluginHandle, kind) ?? null;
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

  const getStoreStamp = useMemo(
    () =>
      !isViewSelectorOnly && pluginStore
        ? typeof pluginStore.snapshot === 'function'
          ? () => pluginStore.snapshot()
          : typeof pluginStore.get === 'function'
            ? () => pluginStore.get()
            : undefined
        : undefined,
    [isViewSelectorOnly, pluginStore]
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
    getStoreStamp
  );
}

type StorePluginRef = { readonly key?: string; readonly name?: string };

export type StoreEqOption<T> =
  | ((a: T, b: T) => boolean)
  | { readonly equalityFn?: (a: T, b: T) => boolean };

/** Subscribes to a key or selector from a plugin's shared model store. */
export function usePluginStore<P extends StorePluginRef, T = any>(
  plugin: P,
  keyOrSelector: string | ((state: any) => T),
  ...rest: any[]
): T;
export function usePluginStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  keyOrSelector: string | ((state: any) => T),
  ...rest: any[]
): T;
export function usePluginStore<T = any>(...args: any[]): T {
  return usePluginOrViewStoreImpl<T>('store', ...args);
}

/** Subscribes to a key or selector from a plugin's view-scoped store. */
export function useViewStore<P extends StorePluginRef, T = any>(
  plugin: P,
  keyOrSelector: string | ((state: any) => T),
  options?: StoreEqOption<T>
): T;
export function useViewStore<P extends StorePluginRef, T = any>(
  editor: Editor,
  plugin: P,
  keyOrSelector: string | ((state: any) => T),
  options?: StoreEqOption<T>
): T;
export function useViewStore<T = any>(
  selector: (state: any) => T,
  equalityFn?: StoreEqOption<T>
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
  return useEditorSelector((ed) => fieldGet(ed, field), {
    ...options,
    dependsOn:
      'key' in field && typeof field.key === 'string' && field.key
        ? [field]
        : ['state', 'configuration', 'replace'],
  });
}

/** Returns a stable setter callback for updating an EditorStateField in a transaction. */
export function useSetStateField<T>(
  field: EditorStateField<T> | { readonly initial: () => T }
): StateFieldSetter<T> {
  const editor = useEditor();
  return useCallback(
    (value: T | ((previous: T) => T), policy?: Record<string, unknown>) => {
      if (editor.state.readOnly || isEditorViewing(editor)) {
        throw new Error('Cannot set a field in a read-only editor.');
      }
      const raw = policy?.tags;
      const extra =
        typeof raw === 'string'
          ? [raw]
          : Array.isArray(raw)
            ? raw.filter((t): t is string => typeof t === 'string')
            : [];
      const tags = [
        ...new Set([...ReactUpdatePolicy.preserveSelection.tags, ...extra]),
      ];
      editor.tx(
        (tx) => {
          tx.setField(
            field,
            typeof value === 'function'
              ? (value as (prev: T) => T)(tx.getField(field))
              : value
          );
        },
        { skipViewCaret: true, ...policy, tags }
      );
    },
    [editor, field]
  );
}

const EMPTY_SPECULATIVE_LANES: readonly SpeculativeLaneSnapshot[] =
  Object.freeze([]);
const NOOP_UNSUB = () => {};

/** Subscribes to the active snapshot of a speculative editing lane by id. */
export function useSpeculativeLane(
  laneId: string,
  editor?: Editor
): SpeculativeLaneSnapshot | null {
  const targetEditor = useContextOrControllerEditor(editor);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      targetEditor
        ? subscribeSpeculativeLanes(targetEditor, onStoreChange)
        : NOOP_UNSUB,
    [targetEditor]
  );
  return useCachedExternalStore(subscribe, () =>
    targetEditor ? getSpeculativeLane(targetEditor, laneId) : null
  );
}

/** Subscribes to all active speculative editing lane snapshots on an editor. */
export function useSpeculativeLanes(
  editor?: Editor
): readonly SpeculativeLaneSnapshot[] {
  const targetEditor = useContextOrControllerEditor(editor);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      targetEditor
        ? subscribeSpeculativeLanes(targetEditor, onStoreChange)
        : NOOP_UNSUB,
    [targetEditor]
  );
  return useCachedExternalStore(subscribe, () =>
    targetEditor ? getSpeculativeLanes(targetEditor) : EMPTY_SPECULATIVE_LANES
  );
}
