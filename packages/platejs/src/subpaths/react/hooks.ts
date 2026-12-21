import { useMemo, useContext, useRef, useEffect } from 'react';

import { type Descendant, type Selection, sameValue } from '../../core';
import { ElementContext } from '../../react';
import { usePluginState as useCorePluginState } from '../../react/context';
import { createEditorView } from '../authored/react/view';
import { useEditor, useCaretView } from './controller';
import { unwrapModelEditor } from './dom-state';
import { useEditorSelector } from './selectors';
import type { Editor, UseRootEditorOptions } from './types';

/** Returns the underlying model editor, unwrapping any scoped or lensed view. */
export function useModelEditor(): Editor {
  const editor = useEditor();
  return unwrapModelEditor(editor) as Editor;
}

/** Subscribes to the top-level children array of the editor or a named root. */
export function useEditorValue(root?: string): readonly Descendant[] {
  return useEditorSelector((ed) => ed.read.children(root));
}

/** Subscribes to the current selection of the active editor. */
export function useSelection(): Selection | null {
  return useEditorSelector((ed) => ed.read.selection());
}

/** Resolves the bound plugin instance for a plugin handle on the active editor. */
export function usePlugin<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
>(handle: THandle): ReturnType<THandle['of']> {
  const editor = useEditor();
  return useMemo(() => editor.use(handle), [editor, handle]);
}

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
>(handle: THandle): ReturnType<ReturnType<THandle['of']>['state']['snapshot']>;

export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
  TSelected,
>(
  handle: THandle,
  selector: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean
): TSelected;

export function usePluginState<
  THandle extends import('../../core').PluginHandle<
    any,
    any,
    any,
    any,
    any,
    any
  >,
  TSelected = ReturnType<ReturnType<THandle['of']>['state']['snapshot']>,
>(
  handle: THandle,
  selector?: (
    state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
  ) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue
): TSelected {
  const editor = useEditor();
  return useCorePluginState(
    handle,
    selector as (
      state: ReturnType<ReturnType<THandle['of']>['state']['snapshot']>
    ) => TSelected,
    isEqual,
    editor
  );
}

/** Returns an editor handle scoped to a specific document root and read-only setting. */
export function useRootEditor(
  root?: string | null,
  options?: UseRootEditorOptions
): Editor {
  const editor = useCaretView(root ?? 'main') as Editor;
  if (!editor) {
    throw new Error('useRootEditor() requires an active Plate editor.');
  }
  const inside = useContext(ElementContext) !== null;
  const readOnly = options?.readOnly;
  const scopedEditor = useMemo(() => {
    const targetRoot = !root || root === 'main' ? undefined : root;
    if (
      !inside &&
      editor.read.view.root() === targetRoot &&
      readOnly === undefined
    ) {
      return editor;
    }
    return createEditorView(editor, {
      ...(readOnly !== undefined ? { readOnly } : {}),
      ...(targetRoot !== undefined ? { root: targetRoot } : {}),
    });
  }, [editor, inside, readOnly, root]);

  const liveScopedRef = useRef<Editor | null>(null);
  useEffect(() => {
    if (scopedEditor === editor) return undefined;
    liveScopedRef.current = scopedEditor;
    return () => {
      if (liveScopedRef.current === scopedEditor) {
        liveScopedRef.current = null;
      }
      queueMicrotask(() => {
        if (liveScopedRef.current !== scopedEditor) {
          (scopedEditor as { readonly destroy?: () => void }).destroy?.();
        }
      });
    };
  }, [editor, scopedEditor]);

  return scopedEditor;
}
