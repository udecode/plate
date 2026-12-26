import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type Commit,
  type Editor,
  facet,
  getEditableElement,
  getPluginStore,
  type PluginHandle,
  sameValue,
  selectionGet,
  slotFacet,
} from '../core';
import { failErr, getOrInit } from '../core/plugin-utils';
import { EDITOR_PRESENTATIONS } from '../core/presentation-bindings';
import { notifyDomRuntime } from './dom-state';
import {
  isValidReactComponent,
  NOOP,
  notifySetSafe,
  subscribeSet,
} from './plate-view-shared';

export const EditorContext =
  /*#__PURE__*/
  createContext<Editor | null | undefined>(undefined);
export const EditableRefContext =
  /*#__PURE__*/
  createContext<RefObject<HTMLDivElement | null> | null>(null);

export const usePlateEditableRef = () => useContext(EditableRefContext);

export interface EditorPresentationAreasSnapshot {
  readonly isPrimaryForRoot: boolean;
  readonly standaloneRoots: readonly string[];
}

export interface EditorPresentationStandaloneEntry {
  readonly editor: Editor;
  lastUsed: number;
  readonly order: number;
  readonly root: string;
}

export const FollowCaretContext =
  /*#__PURE__*/
  createContext<boolean | 'root'>(false);

export interface EditorPresentationStore {
  readonly getNestedView: (root: string) => Editor | null;
  readonly identity: object;
  readonly markNestedUsed: (editor: Editor, content: boolean) => void;
  readonly markStandaloneUsed: (
    entry: EditorPresentationStandaloneEntry,
    content?: boolean
  ) => void;
  readonly readSnapshot: (view: Editor) => EditorPresentationAreasSnapshot;
  readonly registerNested: (editor: Editor, root: string) => () => void;
  readonly registerStandalone: (
    editor: Editor,
    root: string
  ) => Readonly<{
    readonly entry: EditorPresentationStandaloneEntry;
    readonly unregister: () => void;
  }>;
  readonly resolveView: (
    editor: Editor,
    root?: string,
    area?: HTMLElement | null
  ) => Editor;
  readonly subscribe: (listener: () => void) => () => void;
}

const NESTED_EDITORS =
  /*#__PURE__*/
  new WeakMap<Editor, number>();
const normRoot = (r?: string) => r || 'main';

export function createEditorPresentationStore(
  source?: Editor | null
): EditorPresentationStore {
  const standalone = new Set<EditorPresentationStandaloneEntry>();
  const nestedByRoot = new Map<string, Set<{ readonly editor: Editor }>>();
  const listeners = new Set<() => void>();
  const interacted = new Map<string, Editor>();
  const caret = new Map<string, Editor>();
  const lastUse = new WeakMap<Editor, number>();
  let orderSeq = 0;
  let useSeq = 0;
  const notify = () => notifySetSafe(listeners);
  const drop = (m: Map<string, Editor>, k: string, ed: Editor) =>
    m.get(k) === ed && m.delete(k);
  const pickPrimary = (key: string, tie = false) => {
    let best: EditorPresentationStandaloneEntry | undefined;
    for (const e of standalone) {
      if (
        e.root === key &&
        (!best ||
          e.lastUsed > best.lastUsed ||
          (tie && e.lastUsed === best.lastUsed && e.order < best.order))
      ) {
        best = e;
      }
    }
    return best;
  };
  return {
    getNestedView: (root) =>
      [...(nestedByRoot.get(normRoot(root)) ?? [])].at(-1)?.editor ?? null,
    identity: {},
    markNestedUsed(editor, content) {
      const { root } = editor.state;
      if (
        !root ||
        (interacted.get(root) === editor &&
          (!content || caret.get(root) === editor))
      ) {
        return;
      }
      interacted.set(root, editor);
      if (content) caret.set(root, editor);
      notify();
    },
    markStandaloneUsed(entry, content = true) {
      if (!standalone.has(entry)) return;
      if (!content) interacted.set(entry.root, entry.editor);
      else {
        interacted.delete(entry.root);
        useSeq += 1;
        entry.lastUsed = useSeq;
        lastUse.set(entry.editor, useSeq);
      }
      notify();
    },
    readSnapshot(view) {
      const roots = new Set<string>();
      for (const e of standalone) if (e.root !== 'main') roots.add(e.root);
      const primary =
        (NESTED_EDITORS.get(view) ?? 0) > 0
          ? null
          : pickPrimary(normRoot(view.state.root), true);
      return {
        isPrimaryForRoot:
          primary !== null && (!primary || primary.editor === view),
        standaloneRoots: [...roots].sort(),
      };
    },
    registerNested(editor, root) {
      const k = normRoot(root);
      NESTED_EDITORS.set(editor, (NESTED_EDITORS.get(editor) ?? 0) + 1);
      const entry = { editor };
      getOrInit(nestedByRoot, k, () => new Set()).add(entry);
      notify();
      return () => {
        const cur = nestedByRoot.get(k);
        if (!cur?.delete(entry)) return;
        drop(interacted, k, editor);
        drop(caret, k, editor);
        const rem = (NESTED_EDITORS.get(editor) ?? 0) - 1;
        if (rem <= 0) NESTED_EDITORS.delete(editor);
        else NESTED_EDITORS.set(editor, rem);
        if (!cur.size) nestedByRoot.delete(k);
        notify();
      };
    },
    registerStandalone(editor, root) {
      const k = normRoot(root);
      orderSeq += 1;
      const entry: EditorPresentationStandaloneEntry = {
        editor,
        lastUsed: lastUse.get(editor) ?? 0,
        order: orderSeq,
        root: k,
      };
      standalone.add(entry);
      notify();
      return {
        entry,
        unregister: () => {
          if (!standalone.delete(entry)) return;
          drop(interacted, k, editor);
          notify();
        },
      };
    },
    resolveView(editor, root, area) {
      const sel = selectionGet(source ?? editor);
      const key =
        root ??
        (sel && 'root' in sel ? sel.root : undefined) ??
        editor.state.root ??
        'main';
      if (!area) {
        const primary = pickPrimary(key);
        if (primary) {
          return root
            ? (interacted.get(key) ?? primary.editor)
            : primary.editor;
        }
      }
      if (key === 'main' || key === editor.state.root) return editor;
      const target =
        (root ? interacted : caret).get(key) ??
        nestedByRoot.get(key)?.values().next().value?.editor;
      if (!target) return editor;
      if (area) {
        let el = getEditableElement(target) as Node | null;
        while (el && el !== area) {
          el = el.parentNode ?? (el instanceof ShadowRoot ? el.host : null);
        }
        if (!el) return editor;
      }
      return target;
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
}

export const EditorPresentationContext =
  /*#__PURE__*/
  createContext<EditorPresentationStore | null>(null);

export function subscribeCaretView(
  editor: Editor,
  store: EditorPresentationStore | null,
  notify: () => void
) {
  const stop = editor.subscribe(notify);
  const detach = store?.subscribe(notify);
  return () => {
    stop();
    detach?.();
  };
}

export const useEditorPresentation = () =>
  useContext(EditorPresentationContext);

const PRESENTATION_STACKS =
  /*#__PURE__*/
  new WeakMap<Editor, EditorPresentationStore[]>();

const syncPresentation = (
  ed: Editor,
  next: EditorPresentationStore | undefined
) => {
  if (EDITOR_PRESENTATIONS.get(ed) === next) return;
  if (next) EDITOR_PRESENTATIONS.set(ed, next);
  else EDITOR_PRESENTATIONS.delete(ed);
  notifyDomRuntime(ed);
};

export function bindEditorPresentation(
  editor: Editor | null | undefined,
  store: EditorPresentationStore | null | undefined,
  extra?: Editor | null
): () => void {
  if (!store) return NOOP;
  const eds = [editor, extra !== editor ? extra : null];
  for (const ed of eds) {
    if (!ed) continue;
    const stack = getOrInit(PRESENTATION_STACKS, ed, () => []);
    stack.push(store);
    syncPresentation(ed, stack[0]);
  }
  return () => {
    for (const ed of eds.splice(0)) {
      const stack = ed ? PRESENTATION_STACKS.get(ed) : undefined;
      const i = stack ? stack.indexOf(store) : -1;
      if (ed && stack && i !== -1) {
        stack.splice(i, 1);
        syncPresentation(ed, stack[0]);
      }
    }
  };
}

export const getEditorPresentation = (
  editor: Editor | null | undefined
): EditorPresentationStore | null =>
  (editor
    ? (EDITOR_PRESENTATIONS.get(editor) as EditorPresentationStore | undefined)
    : undefined) ?? null;

export function collectPluginSlotComponents(
  editor: Editor | null | undefined,
  slotName: string
): ReadonlyArray<
  Readonly<{
    readonly component: React.ComponentType<any>;
    readonly key: string;
  }>
> {
  if (!editor) return [];
  const out: Array<{
    readonly component: React.ComponentType<any>;
    readonly key: string;
  }> = [];
  const seen = new Set<unknown>();
  const list = facet(editor, slotFacet).get(slotName) ?? [];
  for (let i = 0; i < list.length; i += 1) {
    const { component, pluginKey } = list[i];
    if (isValidReactComponent(component) && !seen.has(component)) {
      seen.add(component);
      out.push({ component, key: `slot-${slotName}-${pluginKey}-${i}` });
    }
  }
  return out;
}

type CommitGroup = {
  listeners: Set<(commit: Commit) => void>;
  matches: (commit: Commit) => boolean;
};
const channels =
  /*#__PURE__*/
  new WeakMap<Editor, { groups: Map<string, CommitGroup>; stop: () => void }>();

// Check each dependency group once before visiting its mounted consumers.
export function subscribeReactCommits(
  editor: Editor,
  key: string,
  matches: CommitGroup['matches'],
  notify: (commit: Commit) => void
) {
  const ch = getOrInit(channels, editor, () => {
    const groups = new Map<string, CommitGroup>();
    return {
      groups,
      stop: editor.subscribe((c) => {
        for (const g of [...groups.values()]) {
          if (g.matches(c)) for (const fn of [...g.listeners]) fn(c);
        }
      }),
    };
  });
  const ls = getOrInit(ch.groups, key, () => ({
    listeners: new Set<(commit: Commit) => void>(),
    matches,
  })).listeners;
  ls.add(notify);
  return () => {
    ls.delete(notify);
    if (!ls.size) ch.groups.delete(key);
    if (!ch.groups.size) {
      channels.delete(editor);
      ch.stop();
    }
  };
}

export function useEditorKit(editor: Editor | null | undefined) {
  const subscribe = useCallback(
    (fn: () => void) =>
      editor
        ? subscribeReactCommits(editor, 'kit', (c) => Boolean(c.kitChanged), fn)
        : NOOP,
    [editor]
  );
  const snap = () => editor?.state.plugins ?? null;
  return useSyncExternalStore(subscribe, snap, snap);
}

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) {
    failErr('useEditor() must be called inside <Plate editor={...}>');
  }
  return editor;
}

export const useOptionalEditor = (): Editor | null =>
  useContext(EditorContext) ?? null;

type AnyHandle = PluginHandle<any> | { readonly key: string };

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<TState = Record<string, unknown>>(
  handle: AnyHandle
): TState;
export function usePluginState<
  TState = Record<string, unknown>,
  TSelected = TState,
>(
  handle: AnyHandle,
  selector: (state: TState) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean,
  explicitEditor?: Editor
): TSelected;
export function usePluginState<
  TState = Record<string, unknown>,
  TSelected = TState,
>(
  handle: AnyHandle,
  selector?: (state: TState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue,
  explicitEditor?: Editor
): TSelected {
  const ctxEditor = useContext(EditorContext);
  const editor = explicitEditor ?? ctxEditor;
  if (!editor) {
    failErr('usePluginState() must be called inside <Plate editor={...}>');
  }
  const store = useMemo(
    () => getPluginStore<Record<string, unknown>>(editor, handle),
    [editor, handle]
  );
  const cacheRef = useRef<
    readonly [boolean, unknown, unknown, unknown, TSelected]
  >([false, store, null, selector ?? null, undefined as TSelected]);
  const subscribe = useCallback(
    (fn: () => void) => {
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- useSyncExternalStore subscribe callback returns cleanup unsubscribing both listeners
      let unsubState = store.subscribe(fn);
      const unsubEd = editor.subscribe((c) => {
        if (c.sessionSwapped) {
          unsubState();
          unsubState = store.subscribe(fn);
          fn();
        }
      });
      return () => {
        unsubState();
        unsubEd();
      };
    },
    [editor, store]
  );
  const getSnapshot = () => {
    const snap = store.snapshot() as TState;
    const [has, key, prevSnap, sel, val] = cacheRef.current;
    if (
      has &&
      key === store &&
      prevSnap === snap &&
      sel === (selector ?? null)
    ) {
      return val;
    }
    const next = (selector ? selector(snap) : snap) as TSelected;
    if (has && key === store && isEqual(val, next)) {
      return val;
    }
    cacheRef.current = [true, store, snap, selector ?? null, next];
    return next;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
