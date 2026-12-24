import { useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  type Descendant,
  type PluginHandle,
  sameValue,
  type Selection,
  childrenGet,
  selectionGet,
} from '../../core';
import { ElementContext } from '../../react';
import { usePluginState as useCorePluginState } from '../../react/context';
import { createEditorView } from '../authored/react/view';
import { useCaretView, useEditor } from './controller';
import { unwrapModelEditor } from './dom-state';
import { useEditorSelector } from './selectors';
import type { Editor, UseRootEditorOptions } from './types';

type AnyHandle = PluginHandle<any, any, any, any, any, any>;
type HandleSnap<T extends AnyHandle> = ReturnType<
  ReturnType<T['of']>['state']['snapshot']
>;

/** Returns the underlying model editor, unwrapping any scoped or lensed view. */
export const useModelEditor = (): Editor =>
  unwrapModelEditor(useEditor()) as Editor;

/** Subscribes to the top-level children array of the editor or a named root. */
export const useEditorValue = (root?: string): readonly Descendant[] =>
  useEditorSelector((ed) => childrenGet(ed, root));

/** Subscribes to the current selection of the active editor. */
export const useSelection = (): Selection | null =>
  useEditorSelector((ed) => selectionGet(ed));

/** Resolves the bound plugin instance for a plugin handle on the active editor. */
export function usePlugin<THandle extends AnyHandle>(
  handle: THandle
): ReturnType<THandle['of']> {
  const editor = useEditor();
  return useMemo(() => editor.use(handle), [editor, handle]);
}

/** Subscribes to reactive state or a selected slice from a plugin on the active editor. */
export function usePluginState<THandle extends AnyHandle>(
  handle: THandle
): HandleSnap<THandle>;
export function usePluginState<THandle extends AnyHandle, TSelected>(
  handle: THandle,
  selector: (state: HandleSnap<THandle>) => TSelected,
  isEqual?: (a: TSelected, b: TSelected) => boolean
): TSelected;
export function usePluginState<
  THandle extends AnyHandle,
  TSelected = HandleSnap<THandle>,
>(
  handle: THandle,
  selector?: (state: HandleSnap<THandle>) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = sameValue
): TSelected {
  return useCorePluginState(
    handle,
    selector as (state: HandleSnap<THandle>) => TSelected,
    isEqual,
    useEditor()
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
  const scoped = useMemo(() => {
    const targetRoot = !root || root === 'main' ? undefined : root;
    return !inside && editor.state.root === targetRoot && readOnly === undefined
      ? editor
      : createEditorView(editor, {
          ...(readOnly !== undefined && { readOnly }),
          ...(targetRoot !== undefined && { root: targetRoot }),
        });
  }, [editor, inside, readOnly, root]);

  const liveRef = useRef<Editor | null>(null);
  useEffect(() => {
    if (scoped === editor) return undefined;
    liveRef.current = scoped;
    return () => {
      if (liveRef.current === scoped) liveRef.current = null;
      queueMicrotask(() => {
        if (liveRef.current !== scoped) {
          (scoped as { readonly destroy?: () => void }).destroy?.();
        }
      });
    };
  }, [editor, scoped]);
  return scoped;
}

/** Diagnostic counters tracking decoration source reads, wakes, and drops. */
export interface DecorationManagerMetrics {
  readonly changedBucketCount: number;
  readonly failureCount: number;
  readonly invalidRangeDropCount: number;
  readonly sourceObserverCount: number;
  readonly sourceReadCount: number;
  readonly wakeCount: number;
}

/** Handle exposing diagnostic metrics for the active decoration manager. */
export interface DecorationManagerHandle {
  readonly getMetrics: () => DecorationManagerMetrics;
}

const ZERO_METRICS: DecorationManagerMetrics = {
  changedBucketCount: 0,
  failureCount: 0,
  invalidRangeDropCount: 0,
  sourceObserverCount: 1,
  sourceReadCount: 0,
  wakeCount: 0,
};

/** Returns a handle for inspecting decoration manager performance metrics. */
export function useDecorationManager(): DecorationManagerHandle {
  const [handle] = useState<DecorationManagerHandle>(() => ({
    getMetrics: () => ({ ...ZERO_METRICS }),
  }));
  return handle;
}
