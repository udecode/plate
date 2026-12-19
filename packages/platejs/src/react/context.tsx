import React, {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../core';

export const EditorContext = createContext<Editor | null>(null);
const EditableRefContext =
  createContext<React.RefObject<HTMLDivElement | null> | null>(null);

export function usePlateEditableRef(): React.RefObject<HTMLDivElement | null> | null {
  return useContext(EditableRefContext);
}

/** Props for the root `Plate` React context provider component. */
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

/** Root React provider binding an editor instance and plugin root wrappers. */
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
