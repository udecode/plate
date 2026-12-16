import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type {
  Descendant,
  Editor,
  PluginHandle,
  RootScope,
  Selection,
} from '../core';
import { sameValue } from '../core';

const EditorContext = createContext<Editor | null>(null);

export interface PlateProps {
  readonly children?: React.ReactNode;
  readonly editor: Editor;
}

export function Plate({ children, editor }: PlateProps): React.ReactElement {
  return React.createElement(
    EditorContext.Provider,
    { value: editor },
    children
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

export function useRootEditor(name?: string | null): RootScope {
  const editor = useEditor();
  return useMemo(() => editor.root(name ?? undefined), [editor, name]);
}

export function usePlugin<
  THandle extends PluginHandle<any, any, any, any, any, any>,
>(handle: THandle): ReturnType<THandle['of']> {
  const editor = useEditor();
  return useMemo(() => editor.use(handle), [editor, handle]);
}

export function useEditorSelector<T>(
  selector: (editor: Editor) => T,
  isEqual: (a: T, b: T) => boolean = sameValue
): T {
  const editor = useEditor();
  const cachedRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => editor.subscribe(onStoreChange),
    [editor]
  );

  const getSnapshot = () => {
    const next = selector(editor);
    if (
      cachedRef.current.initialized &&
      isEqual(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current.initialized = true;
    cachedRef.current.value = next;
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useEditorValue(root?: string): readonly Descendant[] {
  return useEditorSelector((ed) => ed.read.children(root));
}

export function useSelection(): Selection | null {
  return useEditorSelector((ed) => ed.read.selection());
}

function subscribePluginStateAcrossSwaps(
  editor: Editor,
  stateStore: { readonly subscribe: (listener: () => void) => () => void },
  onStoreChange: () => void
): () => void {
  let unsubState = stateStore.subscribe(onStoreChange);
  const unsubEditor = editor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      unsubState();
      unsubState = stateStore.subscribe(onStoreChange);
      onStoreChange();
    }
  });
  return () => {
    unsubState();
    unsubEditor();
  };
}

export function usePluginState<
  THandle extends PluginHandle<any, any, any, any, any, any>,
  TSelected = ReturnType<ReturnType<THandle['of']>['state']['snapshot']>,
>(
  handle: THandle,
  selector?: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue
): TSelected {
  const editor = useEditor();
  const plugin = usePlugin(handle);
  const cachedRef = useRef<{ initialized: boolean; value: TSelected }>({
    initialized: false,
    value: undefined as TSelected,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribePluginStateAcrossSwaps(editor, plugin.state, onStoreChange),
    [editor, plugin.state]
  );

  const getSnapshot = () => {
    const snap = plugin.state.snapshot() as ReturnType<
      ReturnType<THandle['of']>['state']['snapshot']
    >;
    const next = selector ? selector(snap) : (snap as unknown as TSelected);
    if (
      cachedRef.current.initialized &&
      isEqual(cachedRef.current.value, next)
    ) {
      return cachedRef.current.value;
    }
    cachedRef.current.initialized = true;
    cachedRef.current.value = next;
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
