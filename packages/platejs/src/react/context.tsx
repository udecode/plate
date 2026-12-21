import React, {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type Commit,
  type Editor,
  type PluginHandle,
  sameValue,
} from '../core';
import {
  bindPluginViewState,
  getEditorRuntimePluginSlots,
} from '../core/editor-plugins';
import { EDITOR_PRESENTATIONS } from '../core/presentation-bindings';
import { isValidReactComponent, subscribeSet } from './plate-view-shared';

export const EditorContext =
  /*#__PURE__*/
  createContext<Editor | null>(null);
const EditableRefContext =
  /*#__PURE__*/
  createContext<React.RefObject<HTMLDivElement | null> | null>(null);

export const usePlateEditableRef = () => useContext(EditableRefContext);

/** Props for the root `Plate` React context provider component. */
export interface PlateProps {
  readonly children?: React.ReactNode;
  readonly editableRef?: React.RefObject<HTMLDivElement | null>;
  readonly editor: Editor;
}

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
  readonly renderCaret: (
    props: {
      readonly Comp: React.ComponentType<any>;
      readonly editableRef: React.RefObject<HTMLDivElement | null>;
      readonly editor: Editor;
    },
    Host: React.ComponentType<any>
  ) => React.ReactElement;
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
const normRoot = (r: string | undefined) => (!r || r === 'main' ? 'main' : r);

export function createEditorPresentationStore(
  source?: Editor | null
): EditorPresentationStore {
  const standalone = new Set<EditorPresentationStandaloneEntry>();
  const viewStateByRoot = new Map<string, object>();
  const nestedByRoot = new Map<string, Set<{ readonly editor: Editor }>>();
  const listeners = new Set<() => void>();
  const interacted = new Map<string, Editor>();
  const caret = new Map<string, Editor>();
  const lastUse = new WeakMap<Editor, number>();
  let orderSeq = 0;
  let useSeq = 0;

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };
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

  const store: EditorPresentationStore = {
    getNestedView(root) {
      let latest: Editor | null = null;
      for (const e of nestedByRoot.get(normRoot(root)) ?? []) latest = e.editor;
      return latest;
    },
    identity: {},
    markNestedUsed(editor, content) {
      const root = editor.read.view.root();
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
      const standaloneRoots = [...roots].sort();
      if ((NESTED_EDITORS.get(view) ?? 0) > 0) {
        return { isPrimaryForRoot: false, standaloneRoots };
      }
      const primary = pickPrimary(normRoot(view.read.view.root()), true);
      return {
        isPrimaryForRoot: !primary || primary.editor === view,
        standaloneRoots,
      };
    },
    registerNested(editor, root) {
      const k = normRoot(root);
      NESTED_EDITORS.set(editor, (NESTED_EDITORS.get(editor) ?? 0) + 1);
      let views = nestedByRoot.get(k);
      if (!views) nestedByRoot.set(k, (views = new Set()));
      const entry = { editor };
      views.add(entry);
      notify();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (interacted.get(k) === editor) interacted.delete(k);
        if (caret.get(k) === editor) caret.delete(k);
        const rem = (NESTED_EDITORS.get(editor) ?? 0) - 1;
        if (rem <= 0) NESTED_EDITORS.delete(editor);
        else NESTED_EDITORS.set(editor, rem);
        const cur = nestedByRoot.get(k);
        if (cur?.delete(entry)) {
          if (!cur.size) nestedByRoot.delete(k);
          notify();
        }
      };
    },
    registerStandalone(editor, root) {
      orderSeq += 1;
      const entry: EditorPresentationStandaloneEntry = {
        editor,
        lastUsed: lastUse.get(editor) ?? 0,
        order: orderSeq,
        root: normRoot(root),
      };
      if (![...standalone].some((o) => o.root === entry.root)) {
        const owner = viewStateByRoot.get(entry.root) ?? {};
        viewStateByRoot.set(entry.root, owner);
        bindPluginViewState(editor, owner);
      }
      standalone.add(entry);
      notify();
      return {
        entry,
        unregister: () => {
          if (!standalone.delete(entry)) return;
          if (interacted.get(entry.root) === editor) {
            interacted.delete(entry.root);
          }
          notify();
        },
      };
    },
    renderCaret(props, Host) {
      const { editableRef, editor } = props;
      // oxlint-disable-next-line react-hooks/rules-of-hooks -- Called unconditionally by CaretSlot when store is present.
      const sub = useCallback(
        (fn: () => void) => subscribeCaretView(editor, store, fn),
        [editor]
      );
      // oxlint-disable-next-line react-hooks/rules-of-hooks -- Called unconditionally by CaretSlot when store is present.
      const view = useSyncExternalStore(
        sub,
        () => store.resolveView(editor, undefined, editableRef.current),
        () => editor
      );
      return createElement(
        EditorContext.Provider,
        { value: view },
        createElement(
          Host,
          view === editor
            ? props
            : {
                Comp: props.Comp,
                editableRef: {
                  current: view.api.dom.editable() as HTMLDivElement | null,
                },
                editor: view,
              }
        )
      );
    },
    resolveView(editor, root, area) {
      const sel = (source ?? editor).read.selection();
      const key =
        root ??
        (sel && 'root' in sel ? sel.root : undefined) ??
        editor.read.view.root() ??
        'main';
      if (!area) {
        const primary = pickPrimary(key);
        if (primary) {
          return root
            ? (interacted.get(key) ?? primary.editor)
            : primary.editor;
        }
      }
      if (key === 'main' || key === editor.read.view.root()) return editor;
      const target =
        (root ? interacted : caret).get(key) ??
        nestedByRoot.get(key)?.values().next().value?.editor;
      if (!target) return editor;
      if (area) {
        let el = target.api.dom.editable() as Node | null;
        while (el && el !== area) {
          el = el.parentNode ?? (el instanceof ShadowRoot ? el.host : null);
        }
        if (!el) return editor;
      }
      return target;
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
  };
  return store;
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

export function bindEditorPresentation(
  editor: Editor | null | undefined,
  store: EditorPresentationStore | null | undefined
): void {
  if (editor && store) EDITOR_PRESENTATIONS.set(editor, store);
}

export const getEditorPresentation = (
  editor: Editor | null | undefined
): EditorPresentationStore | null =>
  (editor
    ? (EDITOR_PRESENTATIONS.get(editor) as EditorPresentationStore | undefined)
    : undefined) ?? null;

export function collectPluginSlotComponents(
  editor: Editor | null | undefined,
  slotName: string,
  rtReplacesKit = false
): ReadonlyArray<
  Readonly<{
    readonly component: React.ComponentType<any>;
    readonly key: string;
  }>
> {
  if (!editor) return [];
  const { kit } = editor;
  const out: Array<{
    readonly component: React.ComponentType<any>;
    readonly key: string;
  }> = [];
  const seen = new Set<unknown>();
  const push = (comp: unknown, key: string) => {
    if (!isValidReactComponent(comp) || seen.has(comp)) return;
    seen.add(comp);
    out.push({ component: comp, key });
  };
  const fromKit = kit.slots?.get(slotName) ?? [];
  const handled = rtReplacesKit ? new Set<string>() : null;
  if (handled) {
    for (const e of kit.pluginsOrdered) {
      handled.add(e.key);
      const rt = getEditorRuntimePluginSlots(editor, e);
      if (rt && Object.hasOwn(rt, slotName)) {
        push(rt[slotName], `slot-${slotName}-${e.key}`);
      } else {
        let n = 0;
        for (const it of fromKit) {
          if (it.pluginKey === e.key) {
            push(it.component, `slot-${slotName}-${e.key}${n ? `-${n}` : ''}`);
            n += 1;
          }
        }
      }
    }
  }
  fromKit.forEach((it, i) => {
    if (!handled?.has(it.pluginKey)) {
      push(it.component, `slot-${slotName}-${it.pluginKey}-${i}`);
    }
  });
  if (!handled) {
    for (const e of kit.pluginsOrdered) {
      push(
        getEditorRuntimePluginSlots(editor, e)?.[slotName],
        `slot-rt-${slotName}-${e.key}`
      );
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
  let ch = channels.get(editor);
  if (!ch) {
    const groups = new Map<string, CommitGroup>();
    const stop = editor.subscribe((commit) => {
      for (const g of [...groups.values()]) {
        if (g.matches(commit)) for (const fn of [...g.listeners]) fn(commit);
      }
    });
    channels.set(editor, (ch = { groups, stop }));
  }
  const group = ch.groups.get(key) ?? { listeners: new Set(), matches };
  ch.groups.set(key, group);
  group.listeners.add(notify);
  return () => {
    group.listeners.delete(notify);
    if (!group.listeners.size) ch.groups.delete(key);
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
        : () => {},
    [editor]
  );
  const snap = () => editor?.kit ?? null;
  return useSyncExternalStore(subscribe, snap, snap);
}

/** Root React provider binding an editor instance and plugin root wrappers. */
export function Plate({
  children,
  editableRef: providedEditableRef,
  editor,
}: PlateProps): React.ReactElement {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const editableRef = providedEditableRef ?? internalRef;
  const kit = useEditorKit(editor);
  let content: React.ReactNode = children;
  if (kit) {
    const wrappers = collectPluginSlotComponents(editor, 'wrapRoot');
    for (let i = wrappers.length - 1; i >= 0; i -= 1) {
      const { component: Wrapper, key } = wrappers[i];
      content = React.createElement(Wrapper, { editableRef, key }, content);
    }
  }
  return React.createElement(
    EditorContext.Provider,
    { value: editor },
    React.createElement(
      EditableRefContext.Provider,
      { value: editableRef },
      content
    )
  );
}

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (!editor) {
    throw new Error('useEditor() must be called inside <Plate editor={...}>');
  }
  return editor;
}

export const useOptionalEditor = (): Editor | null => useContext(EditorContext);

type AnyHandle = PluginHandle<any, any, any, any, any, any>;
type HandleSnap<T extends AnyHandle> = ReturnType<
  ReturnType<T['of']>['state']['snapshot']
>;

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<THandle extends AnyHandle>(
  handle: THandle
): HandleSnap<THandle>;
export function usePluginState<THandle extends AnyHandle, TSelected>(
  handle: THandle,
  selector: (state: HandleSnap<THandle>) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean,
  explicitEditor?: Editor
): TSelected;
export function usePluginState<
  THandle extends AnyHandle,
  TSelected = HandleSnap<THandle>,
>(
  handle: THandle,
  selector?: (state: HandleSnap<THandle>) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue,
  explicitEditor?: Editor
): TSelected {
  const ctxEditor = useContext(EditorContext);
  const editor = explicitEditor ?? ctxEditor;
  if (!editor) {
    throw new Error(
      'usePluginState() must be called inside <Plate editor={...}>'
    );
  }
  const plugin = useMemo(() => editor.use(handle), [editor, handle]);
  const cacheRef = useRef<readonly [boolean, unknown, unknown, TSelected]>([
    false,
    plugin.state,
    selector ?? null,
    undefined as TSelected,
  ]);
  const subscribe = useCallback(
    (fn: () => void) => {
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- useSyncExternalStore subscribe callback returns cleanup unsubscribing both listeners
      let unsubState = plugin.state.subscribe(fn);
      const unsubEd = editor.subscribe((c) => {
        if (c.sessionSwapped) {
          unsubState();
          unsubState = plugin.state.subscribe(fn);
          fn();
        }
      });
      return () => {
        unsubState();
        unsubEd();
      };
    },
    [editor, plugin.state]
  );
  const getSnapshot = () => {
    const snap = plugin.state.snapshot() as HandleSnap<THandle>;
    const next = (selector ? selector(snap) : snap) as TSelected;
    const [has, key, sel, val] = cacheRef.current;
    if (
      has &&
      key === plugin.state &&
      sel === (selector ?? null) &&
      isEqual(val, next)
    ) {
      return val;
    }
    cacheRef.current = [true, plugin.state, selector ?? null, next];
    return next;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
