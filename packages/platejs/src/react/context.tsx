import React, {
  createContext,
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
import { isValidReactComponent } from './plate-view-shared';

export const EditorContext = createContext<Editor | null>(null);
const EditableRefContext =
  createContext<React.RefObject<HTMLDivElement | null> | null>(null);

export function usePlateEditableRef(): React.RefObject<HTMLDivElement | null> | null {
  return useContext(EditableRefContext);
}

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

export const FollowCaretContext = createContext<boolean | 'root'>(false);
export interface EditorPresentationStore {
  readonly identity: object;
  readonly resolveView: (
    editor: Editor,
    root?: string,
    area?: HTMLElement | null
  ) => Editor;
  readonly markNestedUsed: (editor: Editor, content: boolean) => void;
  readonly getNestedView: (root: string) => Editor | null;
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
  readonly subscribe: (listener: () => void) => () => void;
}

const NESTED_PRESENTATION_EDITORS = new WeakMap<Editor, number>();

function normalizePresentationRoot(root: string | undefined): string {
  return !root || root === 'main' ? 'main' : root;
}

export function createEditorPresentationStore(
  source?: Editor | null
): EditorPresentationStore {
  const standaloneEntries = new Set<EditorPresentationStandaloneEntry>();
  const viewStateByRoot = new Map<string, object>();
  const nestedViewsByRoot = new Map<
    string,
    Set<Readonly<{ readonly editor: Editor }>>
  >();
  const listeners = new Set<() => void>();
  const interacted = new Map<string, Editor>();
  const caret = new Map<string, Editor>();
  let orderSeq = 0;
  let useSeq = 0;
  const lastUse = new WeakMap<Editor, number>();

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    identity: {},
    markNestedUsed: (editor, content) => {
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
    resolveView: (editor, root, area) => {
      const selection = (source ?? editor).read.selection();
      const key =
        root ??
        (selection && 'root' in selection ? selection.root : undefined) ??
        editor.read.view.root() ??
        'main';
      if (!area) {
        let primary: EditorPresentationStandaloneEntry | undefined;
        for (const entry of standaloneEntries) {
          if (
            entry.root === key &&
            (!primary || entry.lastUsed > primary.lastUsed)
          ) {
            primary = entry;
          }
        }
        if (primary) {
          return root
            ? (interacted.get(key) ?? primary.editor)
            : primary.editor;
        }
      }
      if (key === 'main' || key === editor.read.view.root()) return editor;
      const views = nestedViewsByRoot.get(key);
      const target =
        (root ? interacted : caret).get(key) ??
        views?.values().next().value?.editor;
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
    getNestedView: (root: string): Editor | null => {
      const views = nestedViewsByRoot.get(normalizePresentationRoot(root));
      if (!views || views.size === 0) return null;
      let latest: Editor | null = null;
      for (const entry of views) latest = entry.editor;
      return latest;
    },
    markStandaloneUsed: (
      entry: EditorPresentationStandaloneEntry,
      content = true
    ): void => {
      if (!standaloneEntries.has(entry)) return;
      if (!content) {
        interacted.set(entry.root, entry.editor);
        notify();
        return;
      }
      interacted.delete(entry.root);
      useSeq += 1;
      entry.lastUsed = useSeq;
      lastUse.set(entry.editor, useSeq);
      notify();
    },
    readSnapshot: (view: Editor): EditorPresentationAreasSnapshot => {
      const standaloneSet = new Set<string>();
      for (const entry of standaloneEntries) {
        if (entry.root !== 'main') {
          standaloneSet.add(entry.root);
        }
      }
      const standaloneRoots = [...standaloneSet].sort();

      if ((NESTED_PRESENTATION_EDITORS.get(view) ?? 0) > 0) {
        return { isPrimaryForRoot: false, standaloneRoots };
      }

      const viewRoot = normalizePresentationRoot(view.read.view.root());
      const matching: EditorPresentationStandaloneEntry[] = [];
      for (const entry of standaloneEntries) {
        if (entry.root === viewRoot) matching.push(entry);
      }
      if (matching.length === 0) {
        return { isPrimaryForRoot: true, standaloneRoots };
      }

      let primary = matching[0];
      for (let i = 1; i < matching.length; i += 1) {
        const candidate = matching[i];
        if (
          candidate.lastUsed > primary.lastUsed ||
          (candidate.lastUsed === primary.lastUsed &&
            candidate.order < primary.order)
        ) {
          primary = candidate;
        }
      }

      return {
        isPrimaryForRoot: primary.editor === view,
        standaloneRoots,
      };
    },
    registerNested: (editor: Editor, root: string): (() => void) => {
      const normalizedRoot = normalizePresentationRoot(root);
      NESTED_PRESENTATION_EDITORS.set(
        editor,
        (NESTED_PRESENTATION_EDITORS.get(editor) ?? 0) + 1
      );
      let views = nestedViewsByRoot.get(normalizedRoot);
      if (!views) {
        views = new Set();
        nestedViewsByRoot.set(normalizedRoot, views);
      }
      const entry = { editor };
      views.add(entry);
      notify();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (interacted.get(normalizedRoot) === editor) {
          interacted.delete(normalizedRoot);
        }
        if (caret.get(normalizedRoot) === editor) caret.delete(normalizedRoot);
        const remaining = (NESTED_PRESENTATION_EDITORS.get(editor) ?? 0) - 1;
        if (remaining <= 0) {
          NESTED_PRESENTATION_EDITORS.delete(editor);
        } else {
          NESTED_PRESENTATION_EDITORS.set(editor, remaining);
        }
        const current = nestedViewsByRoot.get(normalizedRoot);
        if (current?.delete(entry)) {
          if (current.size === 0) {
            nestedViewsByRoot.delete(normalizedRoot);
          }
          notify();
        }
      };
    },
    registerStandalone: (editor: Editor, root: string) => {
      orderSeq += 1;
      const entry: EditorPresentationStandaloneEntry = {
        editor,
        lastUsed: lastUse.get(editor) ?? 0,
        order: orderSeq,
        root: normalizePresentationRoot(root),
      };
      if (![...standaloneEntries].some((other) => other.root === entry.root)) {
        const owner = viewStateByRoot.get(entry.root) ?? {};
        viewStateByRoot.set(entry.root, owner);
        bindPluginViewState(editor, owner);
      }
      standaloneEntries.add(entry);
      notify();
      return {
        entry,
        unregister: () => {
          if (standaloneEntries.delete(entry)) {
            if (interacted.get(entry.root) === editor) {
              interacted.delete(entry.root);
            }
            notify();
          }
        },
      };
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const EditorPresentationContext =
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

export function useEditorPresentation(): EditorPresentationStore | null {
  return useContext(EditorPresentationContext);
}

export function bindEditorPresentation(
  editor: Editor | null | undefined,
  store: EditorPresentationStore | null | undefined
): void {
  if (!editor || !store) return;
  EDITOR_PRESENTATIONS.set(editor, store);
}

export function getEditorPresentation(
  editor: Editor | null | undefined
): EditorPresentationStore | null {
  if (!editor) return null;
  return (
    (EDITOR_PRESENTATIONS.get(editor) as EditorPresentationStore | undefined) ??
    null
  );
}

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
  if (rtReplacesKit) {
    const handled = new Set<string>();
    for (const entry of kit.pluginsOrdered) {
      handled.add(entry.key);
      const rt = getEditorRuntimePluginSlots(editor, entry);
      if (rt && Object.hasOwn(rt, slotName)) {
        push(rt[slotName], `slot-${slotName}-${entry.key}`);
      } else {
        let matchCount = 0;
        for (const item of fromKit) {
          if (item.pluginKey === entry.key) {
            push(
              item.component,
              matchCount === 0
                ? `slot-${slotName}-${entry.key}`
                : `slot-${slotName}-${entry.key}-${matchCount}`
            );
            matchCount += 1;
          }
        }
      }
    }
    fromKit.forEach((item, i) => {
      if (!handled.has(item.pluginKey)) {
        push(item.component, `slot-${slotName}-${item.pluginKey}-${i}`);
      }
    });
  } else {
    fromKit.forEach((item, i) =>
      push(item.component, `slot-${slotName}-${item.pluginKey}-${i}`)
    );
    for (const entry of kit.pluginsOrdered) {
      push(
        getEditorRuntimePluginSlots(editor, entry)?.[slotName],
        `slot-rt-${slotName}-${entry.key}`
      );
    }
  }
  return out;
}

type CommitGroup = {
  matches: (commit: Commit) => boolean;
  listeners: Set<(commit: Commit) => void>;
};

const channels = new WeakMap<
  Editor,
  {
    groups: Map<string, CommitGroup>;
    stop: () => void;
  }
>();

// Check each dependency group once before visiting its mounted consumers.
export function subscribeReactCommits(
  editor: Editor,
  key: string,
  matches: CommitGroup['matches'],
  notify: (commit: Commit) => void
) {
  let channel = channels.get(editor);
  if (!channel) {
    const groups = new Map<string, CommitGroup>();
    const stop = editor.subscribe((commit) => {
      for (const group of [...groups.values()]) {
        if (group.matches(commit)) {
          for (const listener of [...group.listeners]) listener(commit);
        }
      }
    });
    channel = { groups, stop };
    channels.set(editor, channel);
  }
  const group = channel.groups.get(key) ?? { matches, listeners: new Set() };
  channel.groups.set(key, group);
  group.listeners.add(notify);
  return () => {
    group.listeners.delete(notify);
    if (!group.listeners.size) channel.groups.delete(key);
    if (!channel.groups.size) {
      channels.delete(editor);
      channel.stop();
    }
  };
}

export function useEditorKit(editor: Editor | null | undefined) {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor
        ? subscribeReactCommits(
            editor,
            'kit',
            (commit) => Boolean(commit.kitChanged),
            onStoreChange
          )
        : () => {},
    [editor]
  );
  const getSnapshot = () => editor?.kit ?? null;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Root React provider binding an editor instance and plugin root wrappers. */
export function Plate({
  children,
  editableRef: providedEditableRef,
  editor,
}: PlateProps): React.ReactElement {
  const internalEditableRef = useRef<HTMLDivElement | null>(null);
  const editableRef = providedEditableRef ?? internalEditableRef;
  useEditorKit(editor);
  const wrapRoots = collectPluginSlotComponents(editor, 'wrapRoot');
  let content: React.ReactNode = children;
  for (let i = wrapRoots.length - 1; i >= 0; i -= 1) {
    const { component: Wrapper, key } = wrapRoots[i];
    content = React.createElement(Wrapper, { editableRef, key }, content);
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

export function useOptionalEditor(): Editor | null {
  return useContext(EditorContext);
}

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<
  THandle extends PluginHandle<any, any, any, any, any, any>,
>(handle: THandle): ReturnType<ReturnType<THandle['of']>['state']['snapshot']>;
export function usePluginState<
  THandle extends PluginHandle<any, any, any, any, any, any>,
  TSelected,
>(
  handle: THandle,
  selector: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean,
  explicitEditor?: Editor
): TSelected;
export function usePluginState<
  THandle extends PluginHandle<any, any, any, any, any, any>,
  TSelected = ReturnType<ReturnType<THandle['of']>['state']['snapshot']>,
>(
  handle: THandle,
  selector?: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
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
  const cacheRef = useRef<{
    hasValue: boolean;
    key: unknown;
    selector: unknown;
    value: TSelected;
  }>({
    hasValue: false,
    key: plugin.state,
    selector: selector ?? null,
    value: undefined as TSelected,
  });
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- useSyncExternalStore subscribe callback returns cleanup unsubscribing both listeners
      let unsubState = plugin.state.subscribe(onStoreChange);
      const unsubEditor = editor.subscribe((commit) => {
        if (commit.sessionSwapped) {
          unsubState();
          unsubState = plugin.state.subscribe(onStoreChange);
          onStoreChange();
        }
      });
      return () => {
        unsubState();
        unsubEditor();
      };
    },
    [editor, plugin.state]
  );
  const getSnapshot = () => {
    const snap = plugin.state.snapshot() as ReturnType<
      ReturnType<THandle['of']>['state']['snapshot']
    >;
    const next = (selector ? selector(snap) : snap) as TSelected;
    if (
      cacheRef.current.hasValue &&
      cacheRef.current.key === plugin.state &&
      cacheRef.current.selector === (selector ?? null) &&
      isEqual(cacheRef.current.value, next)
    ) {
      return cacheRef.current.value;
    }
    cacheRef.current = {
      hasValue: true,
      key: plugin.state,
      selector: selector ?? null,
      value: next,
    };
    return next;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
