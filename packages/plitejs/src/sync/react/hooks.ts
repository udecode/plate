import {
  type RefObject,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react';

import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import { useOptionalEditorContext } from '../../react/hooks/use-editor-context';
import {
  createRangeGeometryOwner,
  type RangeGeometry,
  useRangeGeometryOwner,
} from '../../react/range-geometry';
import type { SyncKeptItem } from '../client/client';
import type { SyncRemoteCursor } from '../client/presence';
import {
  getActiveSyncController,
  type SyncController,
  type SyncStatus,
} from '../plugin';

const requireEditor = (
  explicit: AnyEditor | undefined,
  fromContext: AnyEditor | null
): AnyEditor => {
  const resolved = explicit ?? fromContext;

  if (!resolved) {
    throw new Error(
      'Pass an editor or call sync React hooks inside <EditorRoot>.'
    );
  }

  return resolved;
};

const requireSyncController = (editor: AnyEditor): SyncController => {
  const controller = getActiveSyncController(editor);

  if (!controller) {
    throw new Error('Sync plugin is not active on this editor.');
  }

  return controller;
};

/** Subscribes to the sync session's connection and outbox status. */
export function useSyncStatus(editor?: AnyEditor): SyncStatus {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = requireEditor(editor, contextEditor);
  const controller = requireSyncController(resolved);

  return useSyncExternalStore(
    controller.subscribeStatus,
    controller.status,
    controller.status
  );
}

/** Subscribes to the list of kept conflict cards waiting for user review. */
export function useSyncKept(editor?: AnyEditor): readonly SyncKeptItem[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = requireEditor(editor, contextEditor);
  const controller = requireSyncController(resolved);

  return useSyncExternalStore(
    controller.subscribeKept,
    controller.kept,
    controller.kept
  );
}

/** Subscribes to the sorted list of active remote collaborator peer IDs. */
export function useSyncRemoteCursorIds(editor?: AnyEditor): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = requireEditor(editor, contextEditor);
  const controller = requireSyncController(resolved);

  return useSyncExternalStore(
    controller.subscribeRemoteCursorIds,
    controller.remoteCursorIds,
    controller.remoteCursorIds
  );
}

/** Subscribes to a single remote collaborator cursor identified by `peer`. */
export function useSyncRemoteCursor(
  peer: string,
  editor?: AnyEditor
): SyncRemoteCursor | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = requireEditor(editor, contextEditor);
  const controller = requireSyncController(resolved);

  const subscribe = useCallback(
    (listener: () => void) => controller.subscribeRemoteCursor(peer, listener),
    [controller, peer]
  );
  const getSnapshot = useCallback(
    () => controller.remoteCursor(peer),
    [controller, peer]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Options for `useSyncRemoteCursorGeometry`. */
export type UseSyncRemoteCursorGeometryOptions = Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  editor?: AnyEditor;
}>;

/**
 * Measures DOM caret and selection-rect geometry for one remote collaborator
 * `peer` inside `editableRef`.
 */
export function useSyncRemoteCursorGeometry(
  peer: string,
  { editableRef, editor }: UseSyncRemoteCursorGeometryOptions
): RangeGeometry | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = requireEditor(editor, contextEditor);
  const controller = requireSyncController(resolved);

  const owner = useMemo(
    () =>
      createRangeGeometryOwner(
        getEditorRuntimeOwner(resolved),
        {
          read: () => controller.remoteCursor(peer)?.selection ?? null,
          subscribe: (_view, listener) =>
            controller.subscribeRemoteCursor(peer, listener),
        },
        editableRef
      ),
    [controller, editableRef, peer, resolved]
  );

  return useRangeGeometryOwner(owner);
}
