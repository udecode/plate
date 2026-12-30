import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type Editor, historyOf } from '../core/editor';
import type { EditorHistory } from '../core/history';
import type { PluginHandle } from '../core/plugin';
import { elementOf, hasEdits, rangeOf } from '../core/read';
import { createSignal } from '../core/signal';
import {
  getPluginStore,
  getPluginViewStore,
  type PluginRef,
  type StateStore,
  type StoreOf,
  type ViewStoreOf,
} from '../core/stores';
import type {
  CapabilitySlot,
  EditorState,
  ElementNode,
  NodeKey,
  Receipt,
} from '../core/types';
import { isEditorFocused } from '../dom/focus';
import {
  NodeContext,
  useEditor,
  usePlugins,
  useScope,
  ViewContext,
} from './context';

interface Source {
  /** Another object after each change to what a selector can read. */
  readonly snapshot: () => object;
  readonly subscribe: (
    listener: (receipt: Receipt | null) => void
  ) => () => void;
}
const sources =
  /*#__PURE__*/
  new WeakMap<Editor, Source>();
/** One subscription for all the selectors of an editor. It ends with the editor. */
function sourceOf(editor: Editor): Source {
  const known = sources.get(editor);
  if (known) return known;
  const { tell, subscribe } = createSignal<[receipt: Receipt | null]>();
  let stamp: readonly unknown[] = [];
  const source: Source = {
    snapshot: () => {
      const now = [editor.state, editor.plugins, editor.readOnly];
      if (now.some((value, at) => value !== stamp[at])) stamp = now;
      return stamp;
    },
    subscribe,
  };
  editor.subscribe(tell);
  editor.onConfigure(() => {
    stamp = [];
    tell(null);
  });
  sources.set(editor, source);
  return source;
}

type Read<S, T> = (from: S) => T;
type IsEqual<T> = (previous: T, next: T) => boolean;
/** Keeps the last part that was read, and gives it again while the next one is equal. */
function createMemory<S, T>() {
  let last: Readonly<{ from: S; select: Read<S, T>; value: T }> | undefined;
  return (from: S, select: Read<S, T>, isEqual: IsEqual<T>): T => {
    if (last && last.from === from && last.select === select) return last.value;
    const next = select(from);
    const value = last && isEqual(last.value, next) ? last.value : next;
    last = { from, select, value };
    return value;
  };
}
/** Reads a part of something. The component renders again only when that part differs. */
function usePart<S, T>(
  subscribe: (notify: () => void) => () => void,
  snapshot: () => S,
  select: Read<S, T>,
  isEqual: IsEqual<T> = Object.is
): T {
  const [recall] = useState(createMemory<S, T>);
  const read = () => recall(snapshot(), select, isEqual);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * What a selector reads: the content of the document, the selection, the marks for the next text, or the plugins with
 * `readOnly`. A node key stands for that node and all in it, and a slot for state that a plugin keeps with the document.
 */
export type Dependency =
  | 'document'
  | 'selection'
  | 'marks'
  | 'configuration'
  | NodeKey
  | CapabilitySlot<unknown>;
/** Options controlling subscription dependency filtering and equality in `useEditorSelector`. */
export interface EditorSelectorOptions<T> {
  /** The editor around this component when omitted. */
  readonly editor?: Editor | undefined;
  readonly equalityFn?: IsEqual<T> | undefined;
  /** Runs the selector only when one of these changes. It runs after every change when omitted. */
  readonly dependsOn?: Dependency | readonly Dependency[] | undefined;
}
function isTouched(receipt: Receipt | null, dependency: Dependency): boolean {
  if (!receipt) return dependency === 'configuration';
  const { before, after } = receipt;
  if (typeof dependency === 'object') {
    return before.field(dependency) !== after.field(dependency);
  }
  if (dependency === 'selection') return before.selection !== after.selection;
  if (dependency === 'marks') return before.storedMarks !== after.storedMarks;
  if (dependency === 'configuration' || !hasEdits(receipt)) return false;
  const valueIn = ({ doc }: EditorState) =>
    doc.node(dependency as NodeKey)?.value;
  // A node that did not change is the same object, so this costs one lookup.
  return dependency === 'document' || valueIn(before) !== valueIn(after);
}
/** Reads something from the editor. The component renders again only when the result differs. */
export function useEditorSelector<T>(
  select: (editor: Editor) => T,
  { editor: own, equalityFn, dependsOn }: EditorSelectorOptions<T> = {}
): T {
  const editor = useEditor(own);
  const source = sourceOf(editor);
  const dependencies = useRef(dependsOn);
  useEffect(() => {
    dependencies.current = dependsOn;
  });
  const subscribe = useCallback(
    (notify: () => void) =>
      source.subscribe((receipt) => {
        const { current } = dependencies;
        const all = current === undefined ? null : [current].flat();
        if (!all || all.some((each) => isTouched(receipt, each))) {
          notify();
        }
      }),
    [source]
  );
  const read = useCallback(() => select(editor), [select, editor]);
  return usePart(subscribe, source.snapshot, read, equalityFn);
}

/** Whether the editor takes no input here, by itself or because of the view or root around this component. */
export function useEditorReadOnly(own?: Editor): boolean {
  const view = useContext(ViewContext);
  const readOnly = useEditorSelector(isReadOnly, {
    editor: own,
    dependsOn: 'configuration',
  });
  return readOnly || (!own && !!view?.readOnly);
}
const isReadOnly = ({ readOnly }: Editor) => readOnly;

type Select<S, T> = keyof S | ((state: Readonly<S>) => T);
function useStore<S extends object, T>(
  store: StateStore<S>,
  select: Select<S, T> | undefined,
  equalityFn: IsEqual<T> | undefined
): T {
  const read = useCallback(
    (state: Readonly<S>) =>
      (typeof select === 'function'
        ? select(state)
        : select === undefined
          ? state
          : state[select]) as T,
    [select]
  );
  const snapshot = useCallback(() => store.get(), [store]);
  return usePart(store.subscribe, snapshot, read, equalityFn);
}
/** Reads the state of a plugin: all of it, one value by its name, or what a function makes of it. */
export function usePluginStore<P extends PluginRef>(
  plugin: P
): Readonly<StoreOf<P>>;
export function usePluginStore<P extends PluginRef, K extends keyof StoreOf<P>>(
  plugin: P,
  name: K
): StoreOf<P>[K];
export function usePluginStore<P extends PluginRef, T>(
  plugin: P,
  select: (state: Readonly<StoreOf<P>>) => T,
  equalityFn?: IsEqual<T>
): T;
export function usePluginStore<P extends PluginRef, T>(
  plugin: P,
  select?: Select<StoreOf<P>, T>,
  equalityFn?: IsEqual<T>
): T {
  return useStore(getPluginStore(useEditor(), plugin), select, equalityFn);
}
/** Like `usePluginStore`, for the state that each `Plate` or `EditorRoot` has on its own. */
export function useViewStore<P extends PluginRef>(
  plugin: P
): Readonly<ViewStoreOf<P>>;
export function useViewStore<
  P extends PluginRef,
  K extends keyof ViewStoreOf<P>,
>(plugin: P, name: K): ViewStoreOf<P>[K];
export function useViewStore<P extends PluginRef, T>(
  plugin: P,
  select: (state: Readonly<ViewStoreOf<P>>) => T,
  equalityFn?: IsEqual<T>
): T;
export function useViewStore<P extends PluginRef, T>(
  plugin: P,
  select?: Select<ViewStoreOf<P>, T>,
  equalityFn?: IsEqual<T>
): T {
  return useStore(getPluginViewStore(useScope(), plugin), select, equalityFn);
}
/** Reads an option of a plugin. */
export function usePluginOption<O extends object, K extends keyof O & string>(
  plugin: Pick<PluginHandle<O>, 'key' | 'defaultOptions'>,
  name: K
): O[K] {
  const { options } = usePlugins(useEditor());
  const own = options.get(plugin.key) as Partial<O> | undefined;
  return (own ?? plugin.defaultOptions)[name] as O[K];
}

/** The key of the element that a component draws. */
export function useNodeKey(): NodeKey {
  const node = useContext(NodeContext);
  if (!node) throw new Error('Render this inside a component of an element');
  return node.key;
}
/** The element that a component around this one draws, as it is now. Null once it is deleted. */
export function useElement(): ElementNode | null {
  const key = useNodeKey();
  const read = useCallback(
    (editor: Editor) => elementOf(editor, key)?.node ?? null,
    [key]
  );
  return useEditorSelector(read, { dependsOn: key });
}
/** How an element is selected: `node` as a whole, or `text` when the selection is in it or goes into it. */
export function useSelected(): 'node' | 'text' | null {
  const key = useNodeKey();
  const read = useCallback(
    (editor: Editor) => {
      const { selection } = editor;
      if (selection?.kind === 'node') {
        return selection.keys.includes(key) ? 'node' : null;
      }
      const range = rangeOf(selection);
      const block = range && elementOf(editor, key);
      if (!block || block.root !== range.anchor.root) return null;
      const { anchor, focus } = range;
      const from = Math.min(anchor.pos, focus.pos);
      const to = Math.max(anchor.pos, focus.pos);
      if (from <= block.at && to > block.end) return 'node';
      return from <= block.end && to >= block.start ? 'text' : null;
    },
    [key]
  );
  return useEditorSelector(read, { dependsOn: 'selection' });
}

/** Whether the caret is in a view of the editor. */
export function useEditorFocused(own?: Editor): boolean {
  const editor = useEditor(own);
  const read = useCallback(() => isEditorFocused(editor), [editor]);
  return useSyncExternalStore(onFocus, read, never);
}
const never = () => false;
const onFocus = (notify: () => void) => {
  document.addEventListener('focusin', notify);
  document.addEventListener('focusout', notify);
  return () => {
    document.removeEventListener('focusin', notify);
    document.removeEventListener('focusout', notify);
  };
};
/** Snapshot of whether the editor's undo and redo stacks currently have steps. */
export interface EditorHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undo: () => void;
  readonly redo: () => void;
}
/** Listens to a history, and to the route that it has at the time. */
function followHistory(history: EditorHistory, notify: () => void) {
  let { route } = history;
  let stop = route?.subscribe(notify);
  const end = history.subscribe(() => {
    if (route !== history.route) {
      stop?.();
      ({ route } = history);
      stop = route?.subscribe(notify);
    }
    notify();
  });
  return () => {
    stop?.();
    end();
  };
}
/** Undo and redo for a toolbar. With a coordinator these are the steps of its timeline. */
export function useEditorHistory({
  editor: own,
}: Readonly<{ editor?: Editor }> = {}): EditorHistoryState {
  const history = historyOf(useEditor(own));
  const subscribe = useCallback(
    (notify: () => void) =>
      history ? followHistory(history, notify) : () => {},
    [history]
  );
  const can = (step: 'canUndo' | 'canRedo') => () =>
    history?.route?.[step]() ?? !!history?.[step];
  return {
    canUndo: useSyncExternalStore(subscribe, can('canUndo'), never),
    canRedo: useSyncExternalStore(subscribe, can('canRedo'), never),
    undo: () => history?.turn('undo'),
    redo: () => history?.turn('redo'),
  };
}
