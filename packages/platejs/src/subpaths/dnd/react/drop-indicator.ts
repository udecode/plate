import { useCallback, useSyncExternalStore } from 'react';

import type { Editor, NodeKey } from '../../../core';
import { useOptionalEditor } from '../../../react/context';

export interface DropIndicator {
  readonly key: NodeKey | null;
  readonly position: 'after' | 'before' | 'inside';
  readonly rect: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }> | null;
  readonly root?: string;
}

const INDICATORS = new WeakMap<Editor, DropIndicator | null>();
const LISTENERS = new WeakMap<Editor, Set<() => void>>();

const NOOP = () => () => {};

export function readDropIndicator(editor: Editor): DropIndicator | null {
  return INDICATORS.get(editor) ?? null;
}

export function setDropIndicator(
  editor: Editor,
  next: DropIndicator | null
): void {
  const prev = INDICATORS.get(editor) ?? null;
  if (prev === next) return;
  INDICATORS.set(editor, next);
  const listeners = LISTENERS.get(editor);
  if (listeners) {
    for (const fn of [...listeners]) fn();
  }
}

function subscribeDropIndicator(
  editor: Editor,
  listener: () => void
): () => void {
  let listeners = LISTENERS.get(editor);
  if (!listeners) {
    listeners = new Set();
    LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribes to the active low-level DOM drop indicator for the editor. */
export function useDropIndicator(
  explicitEditor?: Editor | null
): DropIndicator | null {
  const ctxEditor = useOptionalEditor();
  const editor = explicitEditor ?? ctxEditor;
  const subscribe = useCallback(
    (listener: () => void) =>
      editor ? subscribeDropIndicator(editor, listener) : NOOP(),
    [editor]
  );
  const getSnapshot = useCallback(
    () => (editor ? readDropIndicator(editor) : null),
    [editor]
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
