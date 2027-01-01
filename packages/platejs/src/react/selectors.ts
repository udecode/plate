import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import { isElementNode } from '../core';
import { type Editor, historyOf } from '../core/editor';
import type { EditorHistory } from '../core/history';
import type { PluginHandle } from '../core/plugin';
import { elementOf, ends, hasEdits, rangeOf } from '../core/read';
import { recall } from '../core/recall';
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
import { elementsIn } from '../lib/splices';
import {
  NodeContext,
  useEditor,
  usePlugins,
  useScope,
  ViewContext,
} from './context';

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
  const [memo] = useState(createMemory<S, T>);
  const read = () => memo(snapshot(), select, isEqual);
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
  /** Runs the selector only when one of these changes. Omit to track editor reads. */
  readonly dependsOn?: Dependency | readonly Dependency[] | undefined;
}
/** Auto-tracked read facade passed to `useEditorView` selectors. */
export interface EditorViewFacade {
  readonly editor: Editor;
  readonly selection: Editor['selection'];
  readonly marks: Editor['state']['storedMarks'];
  readonly readOnly: boolean;
  readonly plugins: Editor['plugins'];
  readonly doc: Editor['doc'];
  node(key: NodeKey): ElementNode | null;
  field<V>(slot: CapabilitySlot<V>): V | undefined;
}

type Sub = () => void;
type Bucket = Set<Sub>;
type Slot = CapabilitySlot<unknown>;
const coarse = ['document', 'selection', 'marks', 'configuration'] as const;
const graphs =
  /*#__PURE__*/
  new WeakMap<Editor, Graph>();
let active: { editor: Editor; deps: Dependency[]; seen: number } | undefined;

function link<K>(map: Map<K, Bucket>, key: K, sub: Sub) {
  const bucket = recall(map, key, () => new Set());
  bucket.add(sub);
  return () => {
    bucket.delete(sub);
    if (!bucket.size && map.get(key) === bucket) map.delete(key);
  };
}

// Dirty keys are lazy and omit removals. A projection change can omit even additions.
function changedNodes(
  r: Receipt,
  nodes: Map<NodeKey, Bucket>,
  send: (b?: Bucket) => void
) {
  const old = r.before.doc;
  const next = r.after.doc;
  const moved = (k: NodeKey) => old.node(k)?.value !== next.node(k)?.value;
  const isWhole =
    r.changes.length > 0 &&
    !r.changes.some((c) =>
      c.steps.some(
        (s) =>
          /^(?:join|unwrap|root|move)$/.test(s.kind) ||
          (s.kind === 'replace' && s.range.anchor.pos !== s.range.focus.pos)
      )
    );
  if (!r.dirty.length || (!isWhole && nodes.size <= 64)) {
    for (const [k, bucket] of nodes) if (moved(k)) send(bucket);
    return;
  }
  for (const key of r.dirty) {
    if (nodes.has(key) && moved(key)) send(nodes.get(key));
  }
  if (isWhole) return;
  // Step positions can refer to intermediate or remote documents. Skip shared subtrees in old coordinates.
  for (const root of [undefined, ...old.roots()]) {
    for (const [from, to] of next.splices(old, root)) {
      for (const [key] of elementsIn(old, root, next, from, to)) {
        if (moved(key)) send(nodes.get(key));
      }
    }
  }
}

function field<T>(state: EditorState, slot: CapabilitySlot<T>) {
  try {
    return state.field(slot);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'missing-slot')) {
      throw error;
    }
    return undefined;
  }
}

class Graph {
  version = 0;
  nodes = new Map<NodeKey, Bucket>();
  slots = new Map<Slot, Bucket>();
  groups = new Map<string, Bucket>();
  view: EditorViewFacade;
  start?: () => void;

  constructor(editor: Editor) {
    function descriptor<K extends keyof Editor>(
      key: K
    ): TypedPropertyDescriptor<Editor[K]> {
      for (let obj = editor; obj; obj = Object.getPrototypeOf(obj)) {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (desc) return desc;
      }
      throw new Error(`Missing editor property ${key}`);
    }
    const raw = descriptor('state').get?.bind(editor) ?? (() => editor.state);
    const readOnlyOf =
      descriptor('readOnly').get?.bind(editor) ?? (() => editor.readOnly);
    const { value: probe, configurable } = descriptor('can');
    const record = (dep: Dependency) => {
      if (active?.editor === editor) active.deps.push(dep);
    };
    const flag = (bit: number) => {
      if (active?.editor === editor) active.seen |= bit;
    };
    const wrap = (
      name: 'state' | 'selection' | 'doc' | 'readOnly' | 'plugins',
      dep?: Dependency
    ) => {
      const desc = descriptor(name);
      if (!desc.configurable || !desc.get) return desc;
      const get: () => unknown = desc.get;
      return {
        ...desc,
        get() {
          if (active?.editor === editor) {
            if (dep) record(dep);
            else active.deps.push(...coarse);
          }
          return get.call(editor);
        },
      };
    };
    Object.defineProperties(editor, {
      state: wrap('state'),
      selection: wrap('selection', 'selection'),
      doc: wrap('doc', 'document'),
      readOnly: wrap('readOnly', 'configuration'),
      plugins: wrap('plugins', 'configuration'),
    });
    if (configurable && probe) {
      editor.can = (run) => {
        if (active?.editor === editor) active.deps.push(...coarse);
        return probe.call(editor, run);
      };
    }
    this.view = {
      editor,
      get selection() {
        flag(2);
        return raw().selection;
      },
      get readOnly() {
        flag(8);
        return readOnlyOf();
      },
      get plugins() {
        return editor.plugins;
      },
      get doc() {
        flag(1);
        return raw().doc;
      },
      get marks() {
        flag(4);
        return raw().storedMarks;
      },
      node(key) {
        record(key);
        const value = raw().doc.node(key)?.value;
        return value && isElementNode(value) ? value : null;
      },
      field(slot) {
        record(slot);
        return field(raw(), slot);
      },
    };
    this.start = () => {
      this.start = undefined;
      let last = editor.state;
      editor.subscribe((r) => {
        const missed = r.before !== last;
        last = r.after;
        this.publish(r, missed);
      });
      editor.onConfigure(() => {
        last = editor.state;
        this.publish();
      });
    };
  }

  publish(r?: Receipt, missed = false) {
    this.version += 1;
    const pending = new Set<Sub>();
    const send = (bucket?: Bucket) => bucket?.forEach((s) => pending.add(s));
    const group = (name: string) => send(this.groups.get(name));
    if (missed) {
      for (const map of [this.groups, this.nodes, this.slots]) {
        map.forEach(send);
      }
    } else if (!r) {
      group('configuration');
      group('refresh');
      this.slots.forEach(send);
    } else {
      const { before, after } = r;
      const selChanged = before.selection !== after.selection;
      const marksChanged = before.storedMarks !== after.storedMarks;
      if (selChanged) group('selection');
      if (marksChanged) group('marks');
      if (hasEdits(r)) {
        group('document');
        if (this.nodes.size) changedNodes(r, this.nodes, send);
      } else if (!selChanged && !marksChanged) group('effect');
      for (const [slot, bucket] of this.slots) {
        if (!Object.is(field(before, slot), field(after, slot))) send(bucket);
      }
    }
    for (const notify of pending) {
      try {
        notify();
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  }

  watch(deps: readonly Dependency[], sub: Sub, auto: boolean) {
    const off = deps.map((d) =>
      typeof d === 'object'
        ? link(this.slots, d, sub)
        : coarse.some((k) => k === d)
          ? link(this.groups, d, sub)
          : link(this.nodes, d as NodeKey, sub)
    );
    if (auto) off.push(link(this.groups, 'refresh', sub));
    if (auto && coarse.every((d) => deps.includes(d))) {
      off.push(link(this.groups, 'effect', sub));
    }
    return () => off.forEach((stop) => stop());
  }
}

type Snapshot<T> = { value: T; deps: readonly Dependency[] };
const same = (a: readonly Dependency[], b: readonly Dependency[]) =>
  a.length === b.length && a.every((d, i) => d === b[i]);
const graphOf = (editor: Editor) =>
  recall(graphs, editor, () => new Graph(editor));

function subscription<T>(g: Graph, auto: boolean) {
  let current: Snapshot<T> | undefined;
  let server: Snapshot<T> | undefined;
  let notify: Sub | undefined;
  let unlink: Sub | undefined;
  function detach() {
    unlink?.();
    unlink = undefined;
  }
  function commit(next: Snapshot<T>) {
    server = undefined;
    if (notify && (!unlink || current?.deps !== next.deps)) {
      detach();
      unlink = g.watch(next.deps, notify, auto);
    }
    current = next;
  }
  function subscribe(sub: Sub) {
    g.start?.();
    notify = sub;
    if (current) commit(current);
    return () => {
      detach();
      notify = undefined;
    };
  }
  return {
    subscribe,
    commit,
    // StrictMode can recreate an inline selector before the first hydration commit.
    hydrate(read: () => Snapshot<T>) {
      return (server = read());
    },
    get current() {
      return current ?? server;
    },
  };
}

function snapshotOf<S, T>(
  editor: Editor,
  g: Graph,
  input: S,
  sub: ReturnType<typeof subscription<T>>,
  select: (input: S) => T,
  explicit: readonly Dependency[] | undefined,
  equalityFn: IsEqual<T>
) {
  let version = -1;
  let state: EditorState;
  let plugins: Editor['plugins'];
  let readOnly: boolean;
  let snapshot: Snapshot<T> | undefined;
  return (): Snapshot<T> => {
    if (
      snapshot &&
      version === g.version &&
      state === editor.state &&
      plugins === editor.plugins &&
      readOnly === editor.readOnly
    ) {
      return snapshot;
    }
    ({ version } = g);
    ({ state, plugins, readOnly } = editor);
    const prev = snapshot ?? sub.current;
    const next: Dependency[] = [];
    const outer = active;
    const reads = { editor, deps: next, seen: 0 };
    active = explicit ? undefined : reads;
    let value: T;
    try {
      value = select(input);
    } finally {
      active = outer;
    }
    ({ state, plugins, readOnly } = editor);
    if (reads.seen) {
      coarse.forEach((d, i) => {
        if (reads.seen & (1 << i)) next.push(d);
      });
    }
    const deps = explicit ?? (next.length ? [...new Set(next)] : coarse);
    if (prev && equalityFn(prev.value, value)) ({ value } = prev);
    if (prev && same(deps, prev.deps)) {
      return (snapshot = Object.is(prev.value, value)
        ? prev
        : { value, deps: prev.deps });
    }
    return (snapshot = { value, deps });
  };
}

function useTracked<S, T>(
  select: (source: S) => T,
  source: (e: Editor, g: Graph) => S,
  { editor: own, equalityFn = Object.is, dependsOn }: EditorSelectorOptions<T>
) {
  const editor = useEditor(own);
  const g = graphOf(editor);
  const auto = dependsOn === undefined;
  const sub = useMemo(() => subscription<T>(g, auto), [g, auto]);
  const list = auto ? undefined : [dependsOn].flat();
  const prior = sub.current?.deps;
  const explicit = list && prior && same(list, prior) ? prior : list;
  // Each render owns its selector closure. Only committed snapshots can change the subscription.
  const read = useMemo(
    () =>
      snapshotOf(
        editor,
        g,
        source(editor, g),
        sub,
        select,
        explicit,
        equalityFn
      ),
    [editor, g, source, sub, select, explicit, equalityFn]
  );
  const result = useSyncExternalStore(sub.subscribe, read, () =>
    sub.hydrate(read)
  );
  useLayoutEffect(() => sub.commit(result), [sub, result]);
  return result.value;
}

const rawEditor = (editor: Editor) => editor;
const facade = (_: Editor, g: Graph) => g.view;
/** Reads the editor with automatic or explicit dependencies. */
export function useEditorSelector<T>(
  select: (e: Editor) => T,
  options: EditorSelectorOptions<T> = {}
) {
  return useTracked(select, rawEditor, options);
}
/** Tracks the node, slot and editor properties read by the selector. */
export function useEditorView<T>(
  select: (v: EditorViewFacade) => T,
  options: Omit<EditorSelectorOptions<T>, 'dependsOn'> = {}
) {
  return useTracked(select, facade, options);
}
/** Whether the editor takes no input here, by itself or because of the view or root around this component. */
export function useEditorReadOnly(own?: Editor): boolean {
  const view = useContext(ViewContext);
  const editor = useEditor(own);
  const read = () => editor.readOnly;
  const subscribe = useCallback(
    (notify: () => void) => {
      const a = editor.onConfigure(notify);
      const b = editor.subscribe(notify);
      return () => {
        a();
        b();
      };
    },
    [editor]
  );
  return (
    useSyncExternalStore(subscribe, read, read) || (!own && !!view?.readOnly)
  );
}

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
      const { from, to } = ends(range);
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
/** Every component on the page that asks for the focus shares its two listeners. */
const focus =
  /*#__PURE__*/
  createSignal();
let focusReaders = 0;
const onFocus = (notify: () => void) => {
  const stop = focus.subscribe(notify);
  focusReaders += 1;
  if (focusReaders === 1) {
    document.addEventListener('focusin', focus.tell);
    document.addEventListener('focusout', focus.tell);
  }
  return () => {
    stop();
    focusReaders -= 1;
    if (focusReaders) return;
    document.removeEventListener('focusin', focus.tell);
    document.removeEventListener('focusout', focus.tell);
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
