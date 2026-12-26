import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor as CoreEditor } from '../core';
import { failErr, failType } from '../core/plugin-utils';
import {
  EditorContext,
  FollowCaretContext,
  subscribeCaretView,
  useEditorPresentation,
} from './context';
import { NOOP, useStore } from './dom-state';
import type { EditorRootProps } from './editor-root';
import type { RenderUnknownElementRenderer } from './element';
import {
  notifySetSafe,
  type PlateViewProps,
  subscribeSet,
} from './plate-view-shared';
import type { Editor } from './types';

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
    notifySetSafe(listeners);
  };

  const store = {
    attachRoot(entry: EditorControllerEntry) {
      if (!entries.has(entry)) {
        entries.add(entry);
        notify();
      }
      return () => {
        if (entries.delete(entry)) notify();
      };
    },
    getSnapshot: () => cached,
    markUsed(entry: EditorControllerEntry, widgetOwner?: CoreEditor) {
      entry.widgetOwner = widgetOwner;
      if (entries.has(entry) && entry.mountedCount > 0) {
        useSeq += 1;
        entry.usedAt = useSeq;
        notify();
      }
    },
    mountContent(entry: EditorControllerEntry) {
      entry.mountedCount += 1;
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (!(entry.mountedCount = Math.max(0, entry.mountedCount - 1))) {
          entry.usedAt = 0;
        }
        notify();
      };
    },
    setPrimary(entry: EditorControllerEntry, primary: boolean) {
      if (entry.primary !== primary) {
        entry.primary = primary;
        notify();
      }
    },
    subscribe: (listener: () => void) => subscribeSet(listeners, listener),
  };
  return store;
}

export const EditorControllerContext =
  /*#__PURE__*/
  createContext<EditorControllerStore | null>(null);
export const initialAreaOwner =
  /*#__PURE__*/
  new WeakMap<Editor, string | null>();

export interface EditorControllerRootMeta {
  readonly ContentHost?: React.ComponentType<{
    readonly props: PlateViewProps;
    readonly renderContent: (ctx: any) => React.ReactElement;
  }>;
  readonly createView: (editor: Editor, options?: any) => Editor;
  initialReadOnly?: boolean;
  readonly initialView: Editor;
  readonly isPrimary: boolean;
  readonly nested: boolean;
  readonly pointer?: typeof import('./content-pointer').bindContentPointer;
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

export const editorRootHostRef: {
  current?: React.ComponentType<PlateViewProps>;
} = {};

export function EditorControllerHost({
  children,
}: {
  readonly children?: ReactNode;
}): ReactElement {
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
  const rawCtxEditor = useContext(EditorContext);
  const controller = useContext(EditorControllerContext);
  const useCtrl = explicitEditor === undefined && rawCtxEditor === undefined;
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
    : rawCtxEditor !== undefined
      ? rawCtxEditor
      : ctrlEditor;
}

export function useCaretView(root?: string | null) {
  const editor = useContextOrControllerEditor();
  const follow = useContext(FollowCaretContext);
  const store = useEditorPresentation();
  const presentation = follow ? store : null;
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
            (follow === 'root' ? (editor.state.root ?? 'main') : undefined)
        )
      : editor
  );
}

/** Returns the active Plate editor from context, throwing if called outside an editor. */
export function useEditor(): Editor;
export function useEditor(...args: unknown[]): Editor {
  if (args.length) failType('useEditor() takes no arguments.');
  const editor = useCaretView();
  if (!editor) failErr('useEditor() requires an active Plate editor.');
  return editor;
}

/** Returns the active Plate editor from context, or null when none is present. */
export function useOptionalEditor(): Editor | null;
export function useOptionalEditor(...args: unknown[]): Editor | null {
  if (args.length) {
    failType('useOptionalEditor() takes no arguments.');
  }
  return useCaretView();
}
