import {
  type ReactNode,
  createContext,
  type RefObject,
  type ReactElement,
  useState,
  createElement,
  useContext,
  useCallback,
  useSyncExternalStore,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import {
  type PlateViewProps,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import {
  FollowCaretContext,
  useEditorPresentation,
  subscribeCaretView,
} from '../../react/context';
import { NOOP, useStore } from './dom-state';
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
  widgetOwner?: CoreEditor;
  readonly editor: CoreEditor;
  mountedCount: number;
  primary: boolean;
  usedAt: number;
}

export interface EditorControllerStore {
  readonly attachRoot: (entry: EditorControllerEntry) => void;
  readonly createRootEntry: (
    editor: CoreEditor,
    primary: boolean
  ) => EditorControllerEntry;
  readonly getSnapshot: () => CoreEditor | null;
  readonly markUsed: (
    entry: EditorControllerEntry,
    widgetOwner?: CoreEditor
  ) => void;
  readonly mountContent: (entry: EditorControllerEntry) => () => void;
  readonly setPrimary: (entry: EditorControllerEntry, primary: boolean) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly unregisterRoot: (entry: EditorControllerEntry) => void;
}

function createEditorControllerStore(): EditorControllerStore {
  const entries = new Set<EditorControllerEntry>();
  const listeners = new Set<() => void>();
  let useSeq = 0;
  let cachedSnapshot: CoreEditor | null = null;

  const computeSnapshot = (): CoreEditor | null => {
    let picked: EditorControllerEntry | null = null;
    let pickedAt = 0;
    for (const entry of entries) {
      if (entry.mountedCount <= 0) continue;
      if (entry.usedAt > pickedAt) {
        picked = entry;
        pickedAt = entry.usedAt;
      } else if (!picked && entry.primary) {
        picked = entry;
      }
    }
    return picked?.widgetOwner ?? picked?.editor ?? null;
  };

  const notifyIfChanged = () => {
    const next = computeSnapshot();
    if (next === cachedSnapshot) return;
    cachedSnapshot = next;
    for (const listener of listeners) listener();
  };

  return {
    attachRoot(entry) {
      if (entries.has(entry)) return;
      entries.add(entry);
      notifyIfChanged();
    },
    createRootEntry: (editor, primary) => ({
      editor,
      mountedCount: 0,
      primary,
      usedAt: 0,
    }),
    getSnapshot: () => cachedSnapshot,
    markUsed(entry, widgetOwner) {
      entry.widgetOwner = widgetOwner;
      if (!entries.has(entry) || entry.mountedCount <= 0) return;
      useSeq += 1;
      entry.usedAt = useSeq;
      notifyIfChanged();
    },
    mountContent(entry) {
      entry.mountedCount += 1;
      notifyIfChanged();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entry.mountedCount = Math.max(0, entry.mountedCount - 1);
        if (entry.mountedCount === 0) entry.usedAt = 0;
        notifyIfChanged();
      };
    },
    setPrimary(entry, primary) {
      if (entry.primary === primary) return;
      entry.primary = primary;
      notifyIfChanged();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    unregisterRoot(entry) {
      if (!entries.delete(entry)) return;
      entry.mountedCount = 0;
      entry.usedAt = 0;
      notifyIfChanged();
    },
  };
}

export const EditorControllerContext =
  createContext<EditorControllerStore | null>(null);

// The first matching content inherits the view its sibling controls already hold.
export const initialAreaOwner = new WeakMap<Editor, string | null>();

export interface EditorControllerRootMeta {
  readonly ContentHost: React.ComponentType<{
    readonly props: import('./content').EditorContentProps;
    readonly renderContent: (ctx: {
      readonly areaEditor: Editor | null;
      readonly mountedElRef: RefObject<HTMLDivElement | null>;
      readonly onAreaHostMounted: (dom: HTMLDivElement | null) => void;
      readonly presentationStore:
        | import('../../react/context').EditorPresentationStore
        | null;
      readonly rootEditor?: Editor | null;
      readonly standaloneEntryRef: RefObject<
        import('../../react/context').EditorPresentationStandaloneEntry | null
      >;
    }) => React.ReactElement;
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

export const EditorControllerRootContext = createContext<{
  readonly meta: EditorControllerRootMeta | null;
  readonly primary?: boolean;
  readonly root?: string;
  readonly authored: EditorRootProps['authored'];
  readonly decorations: PlateViewProps['decorations'];
  readonly unknownWidget: RenderUnknownElementRenderer | undefined;
  readonly unknownWidgetAdapter?: PlateViewProps['unknownWidgetAdapter'];
} | null>(null);

export interface EditorProviderContextValue {
  readonly containerRef: RefObject<HTMLDivElement | null> | null;
  readonly editableRef: RefObject<HTMLDivElement | null> | null;
  readonly editor: CoreEditor | null;
}

export const EditorProviderContext =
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

export function useContextOrControllerEditor(
  explicitEditor?: CoreEditor | null
): CoreEditor | null {
  const providerCtx = useContext(EditorProviderContext);
  const ctxEditor = useCoreOptionalEditor();
  const controller = useContext(EditorControllerContext);
  const hasExplicit =
    explicitEditor !== undefined || providerCtx !== null || ctxEditor !== null;
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      !hasExplicit && controller ? controller.subscribe(onStoreChange) : NOOP,
    [controller, hasExplicit]
  );
  const getSnapshot = useCallback(
    () => (!hasExplicit && controller ? controller.getSnapshot() : null),
    [controller, hasExplicit]
  );
  const controllerEditor = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => null
  );
  if (explicitEditor !== undefined) return explicitEditor;
  if (providerCtx !== null) return providerCtx.editor;
  return ctxEditor ?? controllerEditor;
}

export function useCaretView(root?: string | null) {
  const editor = useContextOrControllerEditor();
  const follow = useContext(FollowCaretContext);
  const provider = useContext(EditorProviderContext);
  const store = useEditorPresentation();
  const presentation = follow && !provider ? store : null;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor || !presentation) return NOOP;
      return subscribeCaretView(editor, presentation, notify);
    },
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
  if (args.length > 0) throw new TypeError('useEditor() takes no arguments.');
  const editor = useCaretView();
  if (!editor) {
    throw new Error('useEditor() requires an active Plate editor.');
  }
  return editor as Editor;
}

/** Returns the active Plate editor from context, or null when none is present. */
export function useOptionalEditor(): Editor | null;
export function useOptionalEditor(...args: unknown[]): Editor | null {
  if (args.length > 0) {
    throw new TypeError('useOptionalEditor() takes no arguments.');
  }
  return useCaretView() as Editor | null;
}
