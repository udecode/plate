import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import {
  type PlateViewProps,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import {
  FollowCaretContext,
  subscribeCaretView,
  useEditorPresentation,
} from '../../react/context';
import { subscribeSet } from '../../react/plate-view-shared';
import { isNativeTextControlTarget, NOOP, useStore } from './dom-state';
import type { RenderUnknownElementRenderer } from './elements';
import type { EditorRootProps } from './provider';
import type { Editor } from './types';

/** Props for the EditorController context provider component. */
export interface EditorControllerProps {
  readonly children?: ReactNode;
  readonly id?: string;
  readonly [key: string]: unknown;
}

export interface EditorControllerEntry {
  readonly editor: CoreEditor;
  mountedCount: number;
  primary: boolean;
  usedAt: number;
  widgetOwner?: CoreEditor;
}

export type EditorControllerStore = ReturnType<
  typeof createEditorControllerStore
>;

function createEditorControllerStore() {
  const entries = new Set<EditorControllerEntry>();
  const listeners = new Set<() => void>();
  let useSeq = 0;
  let cached: CoreEditor | null = null;

  const notify = () => {
    let picked: EditorControllerEntry | null = null;
    let pickedAt = 0;
    for (const e of entries) {
      if (e.mountedCount <= 0) continue;
      if (e.usedAt > pickedAt) {
        picked = e;
        pickedAt = e.usedAt;
      } else if (!picked && e.primary) picked = e;
    }
    const next = picked?.widgetOwner ?? picked?.editor ?? null;
    if (next === cached) return;
    cached = next;
    for (const fn of listeners) fn();
  };

  const store = {
    attachRoot(entry: EditorControllerEntry) {
      if (!entries.has(entry)) {
        entries.add(entry);
        notify();
      }
    },
    bindEditable(
      el: HTMLDivElement,
      entry: EditorControllerEntry,
      isOwned: (t: EventTarget | null) => boolean,
      widgetOwner: (t?: EventTarget | null) => CoreEditor | undefined
    ) {
      const release = store.mountContent(entry);
      const ac = new AbortController();
      const mark = (ev: Event) => {
        if (isOwned(ev.target)) store.markUsed(entry, widgetOwner(ev.target));
      };
      const opt = { capture: true, signal: ac.signal };
      el.addEventListener('focusin', mark, opt);
      el.addEventListener('click', mark, opt);
      el.addEventListener(
        'pointerdown',
        (ev) => {
          if (
            !el.isContentEditable &&
            !isNativeTextControlTarget(el.ownerDocument.activeElement)
          ) {
            mark(ev);
          }
        },
        opt
      );
      return () => {
        release();
        ac.abort();
      };
    },
    createRootEntry: (
      editor: CoreEditor,
      primary: boolean
    ): EditorControllerEntry => ({
      editor,
      mountedCount: 0,
      primary,
      usedAt: 0,
    }),
    getSnapshot: () => cached,
    markUsed(entry: EditorControllerEntry, widgetOwner?: CoreEditor) {
      entry.widgetOwner = widgetOwner;
      if (!entries.has(entry) || entry.mountedCount <= 0) return;
      useSeq += 1;
      entry.usedAt = useSeq;
      notify();
    },
    mountContent(entry: EditorControllerEntry) {
      entry.mountedCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.mountedCount = Math.max(0, entry.mountedCount - 1);
        if (!entry.mountedCount) entry.usedAt = 0;
        notify();
      };
    },
    setPrimary(entry: EditorControllerEntry, primary: boolean) {
      if (entry.primary === primary) return;
      entry.primary = primary;
      notify();
    },
    subscribe: (listener: () => void) => subscribeSet(listeners, listener),
    unregisterRoot(entry: EditorControllerEntry) {
      if (!entries.delete(entry)) return;
      entry.mountedCount = 0;
      entry.usedAt = 0;
      notify();
    },
  };
  return store;
}

export const EditorControllerContext =
  /*#__PURE__*/
  createContext<EditorControllerStore | null>(null);
// The first matching content inherits the view its sibling controls already hold.
export const initialAreaOwner =
  /*#__PURE__*/
  new WeakMap<Editor, string | null>();

export interface EditorControllerRootMeta {
  readonly ContentHost: React.ComponentType<{
    readonly props: import('./content').EditorContentProps;
    readonly renderContent: (ctx: any) => React.ReactElement;
  }>;
  readonly createView: typeof import('../authored/react/view').createEditorView;
  initialReadOnly?: boolean;
  readonly initialView: Editor;
  readonly isPrimary: boolean;
  readonly nested: boolean;
  readonly pointer: typeof import('./content-pointer').bindContentPointer;
  readonly readOnly: boolean;
  readonly source: Editor;
}

export const EditorControllerRootContext =
  /*#__PURE__*/
  createContext<{
    readonly authored: EditorRootProps['authored'];
    readonly decorations: PlateViewProps['decorations'];
    readonly meta: EditorControllerRootMeta | null;
    readonly primary?: boolean;
    readonly root?: string;
    readonly unknownWidget: RenderUnknownElementRenderer | undefined;
    readonly unknownWidgetAdapter?: PlateViewProps['unknownWidgetAdapter'];
  } | null>(null);

export interface EditorProviderContextValue {
  readonly containerRef: RefObject<HTMLDivElement | null> | null;
  readonly editableRef: RefObject<HTMLDivElement | null> | null;
  readonly editor: CoreEditor | null;
}
export const EditorProviderContext =
  /*#__PURE__*/
  createContext<EditorProviderContextValue | null>(null);

/** Coordinates shared focus, active editor tracking, and mounting across multiple editors. */
export function EditorController({
  children,
}: EditorControllerProps): ReactElement {
  const [controller] = useState(createEditorControllerStore);
  return createElement(
    EditorControllerContext.Provider,
    { value: controller },
    children
  );
}

/** Metadata and helpers describing primary and standalone secondary roots on an editor. */
export type EditorRootAreas<T = any> = {
  readonly isPrimaryForRoot: boolean;
  readonly nestedView: (root: string) => Editor | null;
  readonly standaloneRoots: readonly string[];
  readonly [key: string]:
    | T
    | boolean
    | ((...args: any[]) => any)
    | readonly string[];
};

const RET_NULL = () => null;

export function useContextOrControllerEditor(
  explicitEditor?: CoreEditor | null
): CoreEditor | null {
  const providerCtx = useContext(EditorProviderContext);
  const ctxEditor = useCoreOptionalEditor();
  const controller = useContext(EditorControllerContext);
  const useCtrl =
    explicitEditor === undefined && providerCtx === null && ctxEditor === null;
  const subscribe = useCallback(
    (fn: () => void) =>
      useCtrl && controller ? controller.subscribe(fn) : NOOP,
    [controller, useCtrl]
  );
  const getSnapshot = useCallback(
    () => (useCtrl && controller ? controller.getSnapshot() : null),
    [controller, useCtrl]
  );
  const ctrlEditor = useSyncExternalStore(subscribe, getSnapshot, RET_NULL);
  return explicitEditor !== undefined
    ? explicitEditor
    : providerCtx !== null
      ? providerCtx.editor
      : (ctxEditor ?? ctrlEditor);
}

export function useCaretView(root?: string | null) {
  const editor = useContextOrControllerEditor();
  const follow = useContext(FollowCaretContext);
  const provider = useContext(EditorProviderContext);
  const store = useEditorPresentation();
  const presentation = follow && !provider ? store : null;
  const subscribe = useCallback(
    (notify: () => void) =>
      editor && presentation
        ? subscribeCaretView(editor, presentation, notify)
        : NOOP,
    [editor, presentation]
  );
  return useStore(subscribe, () =>
    editor && presentation
      ? presentation.resolveView(
          editor,
          root ??
            (follow === 'root'
              ? (editor.read.view.root() ?? 'main')
              : undefined)
        )
      : editor
  );
}

/** Returns the active Plate editor from context, throwing if called outside an editor. */
export function useEditor(): Editor;
export function useEditor(...args: unknown[]): Editor {
  if (args.length) throw new TypeError('useEditor() takes no arguments.');
  const editor = useCaretView();
  if (!editor) throw new Error('useEditor() requires an active Plate editor.');
  return editor as Editor;
}

/** Returns the active Plate editor from context, or null when none is present. */
export function useOptionalEditor(): Editor | null;
export function useOptionalEditor(...args: unknown[]): Editor | null {
  if (args.length) {
    throw new TypeError('useOptionalEditor() takes no arguments.');
  }
  return useCaretView() as Editor | null;
}
