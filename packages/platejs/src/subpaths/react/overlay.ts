import {
  useLayoutEffect,
  useEffect,
  useState,
  useCallback,
  useSyncExternalStore,
  type RefObject,
} from 'react';

import { useContextOrControllerEditor } from './controller';

type EditorOverlayRecord = {
  readonly listeners: Set<() => void>;
  readonly tokens: Set<symbol>;
};

const EDITOR_OVERLAY_RECORDS = new WeakMap<object, EditorOverlayRecord>();

const GET_OVERLAY_FALSE = () => false;

const NOOP_OVERLAY_UNSUB = () => {};

function getOrCreateOverlayRecord(editor: object): EditorOverlayRecord {
  let record = EDITOR_OVERLAY_RECORDS.get(editor);
  if (!record) {
    record = { listeners: new Set(), tokens: new Set() };
    EDITOR_OVERLAY_RECORDS.set(editor, record);
  }
  return record;
}

function notifyOverlayListeners(record: EditorOverlayRecord): void {
  for (const listener of record.listeners) {
    listener();
  }
}

const useOverlayLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Registers an open modal or popover overlay with the active editor while mounted. */
export function useEditorOverlay(open: boolean): void {
  const editor = useContextOrControllerEditor();
  const [token] = useState(() => Symbol('editor-overlay'));
  useOverlayLayoutEffect(() => {
    if (!editor || !open) return undefined;
    const record = getOrCreateOverlayRecord(editor);
    const wasOpen = record.tokens.size > 0;
    record.tokens.add(token);
    if (!wasOpen) notifyOverlayListeners(record);
    return () => {
      const cur = EDITOR_OVERLAY_RECORDS.get(editor);
      if (!cur?.tokens.delete(token)) return;
      if (cur.tokens.size === 0) notifyOverlayListeners(cur);
    };
  }, [editor, open, token]);
}

/** Subscribes to whether any overlay registered via useEditorOverlay is currently open. */
export function useEditorOverlayOpen(): boolean {
  const editor = useContextOrControllerEditor();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!editor) return NOOP_OVERLAY_UNSUB;
      const record = getOrCreateOverlayRecord(editor);
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
    [editor]
  );
  const getSnapshot = useCallback(
    () =>
      editor
        ? (EDITOR_OVERLAY_RECORDS.get(editor)?.tokens.size ?? 0) > 0
        : false,
    [editor]
  );
  return useSyncExternalStore(subscribe, getSnapshot, GET_OVERLAY_FALSE);
}

export function EditorOverlayAttributeEffect({
  editableRef,
  mountSeq,
}: {
  readonly editableRef: RefObject<HTMLDivElement | null>;
  readonly mountSeq: number;
}): null {
  const overlayOpen = useEditorOverlayOpen();
  useOverlayLayoutEffect(() => {
    const editable = editableRef.current;
    if (!editable) return undefined;
    if (overlayOpen) {
      editable.setAttribute('data-editor-overlay-open', 'true');
    } else {
      editable.removeAttribute('data-editor-overlay-open');
    }
    return () => {
      editable.removeAttribute('data-editor-overlay-open');
    };
  }, [editableRef, mountSeq, overlayOpen]);
  return null;
}
