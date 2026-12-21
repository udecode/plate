import { useCallback, useState, useSyncExternalStore } from 'react';

import type { Editor as CoreEditor } from '../../core';
import { subscribeSet } from '../../dom/roots/state';
import { useContextOrControllerEditor } from './controller';
import {
  getOrCreateDomRuntime,
  NOOP,
  useIsomorphicLayoutEffect,
} from './dom-state';

type EditorOverlayRecord = {
  readonly listeners: Set<() => void>;
  readonly tokens: Set<symbol>;
};

const RECORDS =
  /*#__PURE__*/
  new WeakMap<object, EditorOverlayRecord>();
const RET_FALSE = () => false;

function getRecord(editor: object): EditorOverlayRecord {
  let rec = RECORDS.get(editor);
  if (!rec) {
    RECORDS.set(editor, (rec = { listeners: new Set(), tokens: new Set() }));
  }
  return rec;
}

const syncOverlayState = (editor: CoreEditor, rec: EditorOverlayRecord) => {
  const open = rec.tokens.size > 0;
  const rt = getOrCreateDomRuntime(editor);
  rt.overlayOpen = open;
  const el = rt.editableElement;
  if (el) {
    if (open) el.setAttribute('data-editor-overlay-open', 'true');
    else el.removeAttribute('data-editor-overlay-open');
  }
  for (const fn of rec.listeners) fn();
};

/** Registers an open modal or popover overlay with the active editor while mounted. */
export function useEditorOverlay(open: boolean): void {
  const editor = useContextOrControllerEditor();
  const [token] = useState(() => Symbol('editor-overlay'));
  useIsomorphicLayoutEffect(() => {
    if (!editor || !open) return undefined;
    const rec = getRecord(editor);
    const wasOpen = rec.tokens.size > 0;
    rec.tokens.add(token);
    if (!wasOpen) syncOverlayState(editor, rec);
    return () => {
      const cur = RECORDS.get(editor);
      if (cur?.tokens.delete(token) && !cur.tokens.size) {
        syncOverlayState(editor, cur);
      }
    };
  }, [editor, open, token]);
}

/** Subscribes to whether any overlay registered via useEditorOverlay is currently open. */
export function useEditorOverlayOpen(): boolean {
  const editor = useContextOrControllerEditor();
  const subscribe = useCallback(
    (fn: () => void) =>
      editor ? subscribeSet(getRecord(editor).listeners, fn) : NOOP,
    [editor]
  );
  const getSnapshot = useCallback(
    () => (editor ? (RECORDS.get(editor)?.tokens.size ?? 0) > 0 : false),
    [editor]
  );
  return useSyncExternalStore(subscribe, getSnapshot, RET_FALSE);
}
