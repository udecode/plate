import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Descendant, Editor, PluginHandle, Selection } from '../core';
import { sameValue } from '../core';

export const EditorContext = createContext<Editor | null>(null);
const EditableRefContext =
  createContext<React.RefObject<HTMLDivElement | null> | null>(null);

export function usePlateEditableRef(): React.RefObject<HTMLDivElement | null> | null {
  return useContext(EditableRefContext);
}

export interface PlateProps {
  readonly children?: React.ReactNode;
  readonly editor: Editor;
}

function isValidSlotComponent(
  value: unknown
): value is React.ComponentType<any> {
  if (typeof value === 'function') return true;
  if (value && typeof value === 'object' && '$$typeof' in value) return true;
  return false;
}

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
  const { kit } = editor;
  const out: Array<{
    readonly component: React.ComponentType<any>;
    readonly key: string;
  }> = [];
  const seen = new Set<unknown>();
  const fromKit = kit.slots?.get(slotName) ?? [];
  for (let i = 0; i < fromKit.length; i += 1) {
    const comp = fromKit[i].component;
    if (!isValidSlotComponent(comp) || seen.has(comp)) continue;
    seen.add(comp);
    out.push({
      component: comp,
      key: `slot-${slotName}-${fromKit[i].pluginKey}-${i}`,
    });
  }
  for (const entry of kit.pluginsOrdered) {
    const runtimeSlots = editor.plugin(entry.handle).slots as
      | Readonly<Record<string, unknown>>
      | undefined;
    const comp = runtimeSlots?.[slotName];
    if (!isValidSlotComponent(comp) || seen.has(comp)) continue;
    seen.add(comp);
    out.push({
      component: comp,
      key: `slot-rt-${slotName}-${entry.key}`,
    });
  }
  return out;
}

export function useEditorKit(editor: Editor | null | undefined) {
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor
        ? editor.subscribe((commit) => {
            if (commit.kitChanged) onStoreChange();
          })
        : () => {},
    [editor]
  );
  const getSnapshot = () => editor?.kit ?? null;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function Plate({ children, editor }: PlateProps): React.ReactElement {
  const editableRef = useRef<HTMLDivElement | null>(null);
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

export function useRootEditor(name?: string | null): Editor {
  const editor = useEditor();
  return useMemo(() => {
    if (!name || name === 'main') return editor;
    const scope = editor.root(name);
    return Object.create(editor, {
      api: { configurable: true, enumerable: true, value: scope.api },
      children: { configurable: true, enumerable: true, value: scope.children },
      name: { configurable: true, enumerable: true, value: scope.name },
      node: { configurable: true, enumerable: true, value: scope.node },
      read: { configurable: true, enumerable: true, value: scope.read },
      tx: { configurable: true, enumerable: true, value: scope.tx },
    }) as Editor;
  }, [editor, name]);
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
