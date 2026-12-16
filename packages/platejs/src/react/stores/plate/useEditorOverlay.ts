import React from 'react';

import { type Editor, getViewPresentation } from '../../../facade';
import { useIsomorphicLayoutEffect } from '../../internal/react-helpers';
import { useOptionalEditor } from './useEditor';

type EditorOverlayRecord = {
  listeners: Set<() => void>;
  tokens: Set<symbol>;
};

const EDITOR_OVERLAY_RECORDS = new WeakMap<object, EditorOverlayRecord>();
const GET_FALSE = () => false;
const NOOP_UNSUBSCRIBE = () => {};

const getOrCreateOverlayRecord = (editor: Editor): EditorOverlayRecord => {
  const presentation = getViewPresentation(editor);
  let record = EDITOR_OVERLAY_RECORDS.get(presentation);

  if (!record) {
    record = { listeners: new Set(), tokens: new Set() };
    EDITOR_OVERLAY_RECORDS.set(presentation, record);
  }

  return record;
};

const notifyOverlayListeners = (record: EditorOverlayRecord) => {
  for (const listener of record.listeners) {
    listener();
  }
};

const isEditorOverlayOpen = (editor: Editor): boolean =>
  (EDITOR_OVERLAY_RECORDS.get(getViewPresentation(editor))?.tokens.size ?? 0) >
  0;

const subscribeEditorOverlayOpen = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const record = getOrCreateOverlayRecord(editor);

  record.listeners.add(listener);

  return () => {
    record.listeners.delete(listener);
  };
};

const registerEditorOverlay = (editor: Editor, token: symbol) => {
  const record = getOrCreateOverlayRecord(editor);
  const wasOpen = record.tokens.size > 0;

  record.tokens.add(token);

  if (!wasOpen) {
    notifyOverlayListeners(record);
  }
};

const unregisterEditorOverlay = (editor: Editor, token: symbol) => {
  const record = EDITOR_OVERLAY_RECORDS.get(getViewPresentation(editor));

  if (!record?.tokens.delete(token)) return;

  if (record.tokens.size === 0) {
    notifyOverlayListeners(record);
  }
};

/**
 * Registers an open editor overlay (such as a combobox, floating toolbar, or
 * block menu) on the active mounted editor view while `open` is true.
 *
 * While any overlay is open on a view, its mounted editable element carries
 * `data-editor-overlay-open="true"` and {@link useEditorOverlayOpen} returns
 * `true`.
 */
export function useEditorOverlay(open: boolean): void {
  const editor = useOptionalEditor();
  const [token] = React.useState(() => Symbol('editor-overlay'));

  useIsomorphicLayoutEffect(() => {
    if (!editor || !open) return undefined;

    registerEditorOverlay(editor, token);

    return () => {
      unregisterEditorOverlay(editor, token);
    };
  }, [editor, open, token]);
}

/**
 * Returns whether any overlay is currently registered as open on the active
 * mounted editor view.
 */
export function useEditorOverlayOpen(): boolean {
  const editor = useOptionalEditor();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      editor ? subscribeEditorOverlayOpen(editor, listener) : NOOP_UNSUBSCRIBE,
    [editor]
  );
  const getSnapshot = React.useCallback(
    () => (editor ? isEditorOverlayOpen(editor) : false),
    [editor]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, GET_FALSE);
}
