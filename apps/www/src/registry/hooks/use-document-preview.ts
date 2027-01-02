'use client';

import { type Editor, valueOf } from 'platejs';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { subscribeDocumentEdits } from '@/registry/lib/editor-document';

const previews = new WeakMap<Editor, ReturnType<typeof createPreview>>();

function createPreview(editor: Editor) {
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capture = () => ({ doc: editor.doc, value: valueOf(editor) });
  let snapshot = capture();
  const read = () => {
    if (!listeners.size && snapshot.doc !== editor.doc) snapshot = capture();
    return snapshot;
  };
  const flush = () => {
    timer = undefined;
    snapshot = capture();
    for (const notify of listeners) notify();
  };
  const subscribe = (notify: () => void) => {
    read();
    listeners.add(notify);
    stop ??= subscribeDocumentEdits(editor, () => {
      timer ??= setTimeout(flush, 120);
    });
    return () => {
      listeners.delete(notify);
      if (listeners.size) return;
      stop?.();
      stop = undefined;
      clearTimeout(timer);
      timer = undefined;
    };
  };
  return { read, subscribe };
}

/** Share one timed export and its matching positions across all preview panes. */
export function useDocumentPreviewSnapshot(own?: Editor) {
  const editor = useEditor(own);
  let preview = previews.get(editor);
  if (!preview) {
    preview = createPreview(editor);
    previews.set(editor, preview);
  }
  return React.useSyncExternalStore(
    preview.subscribe,
    preview.read,
    preview.read
  );
}

export function useDocumentPreview(own?: Editor) {
  return useDocumentPreviewSnapshot(own).value;
}
