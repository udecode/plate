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
  type RangeGeometryOwner,
  useRangeGeometryOwner,
} from '../../react/range-geometry';
import type { SyncKeptItem } from '../client/client';
import type { SyncRemoteCursor } from '../client/presence';
import {
  createViewSyncApi,
  getActiveSyncController,
  INITIAL_STATUS,
  type SyncApi,
  type SyncController,
  type SyncStatus,
} from '../plugin';

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);
const GET_IDLE_STATUS = () => INITIAL_STATUS;
const GET_EMPTY_KEPT = () => EMPTY_KEPT;
const GET_EMPTY_IDS = () => EMPTY_IDS;
const GET_NULL_CURSOR = (): SyncRemoteCursor | null => null;
const IDLE_RANGE_GEOMETRY_OWNER: RangeGeometryOwner = Object.freeze({
  activate: () => () => {},
  getServerSnapshot: () => null,
  getSnapshot: () => null,
  readArea: () => null,
  refresh: () => {},
  subscribe: NOOP_SUBSCRIBE,
});

const resolveController = (
  explicit: AnyEditor | null | undefined,
  fromContext: AnyEditor | null
): SyncController | null => {
  // Explicit `null` lets higher-level multi-editor controllers render before an
  // `<EditorRoot>` registers while preserving React hook order.
  if (explicit === null) return null;

  const resolved = explicit ?? fromContext;

  if (!resolved) {
    throw new Error(
      'Pass an editor or call sync React hooks inside <EditorRoot>.'
    );
  }

  const controller = getActiveSyncController(resolved);

  if (!controller) {
    throw new Error('Sync plugin is not active on this editor.');
  }

  return controller;
};

/**
 * Returns the view-bound `SyncApi` for `editor` or the enclosing `<EditorRoot>`,
 * or `null` when `editor` is absent or does not install `sync()`.
 */
export function useSyncApi(editor?: AnyEditor | null): SyncApi | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const resolved = editor === null ? null : (editor ?? contextEditor);
  const controller = resolved ? getActiveSyncController(resolved) : undefined;

  return useMemo(
    () =>
      resolved && controller
        ? createViewSyncApi(resolved, () => {
            const active = getActiveSyncController(resolved);

            if (!active) {
              throw new Error('Sync plugin is not active on this editor.');
            }

            return active;
          })
        : null,
    [controller, resolved]
  );
}

/** Subscribes to the sync session's connection and outbox status. */
export function useSyncStatus(editor?: AnyEditor | null): SyncStatus {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  return useSyncExternalStore(
    controller ? controller.subscribeStatus : NOOP_SUBSCRIBE,
    controller ? controller.status : GET_IDLE_STATUS,
    controller ? controller.status : GET_IDLE_STATUS
  );
}

/** Subscribes to the list of kept conflict cards waiting for user review. */
export function useSyncKept(
  editor?: AnyEditor | null
): readonly SyncKeptItem[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  return useSyncExternalStore(
    controller ? controller.subscribeKept : NOOP_SUBSCRIBE,
    controller ? controller.kept : GET_EMPTY_KEPT,
    controller ? controller.kept : GET_EMPTY_KEPT
  );
}

/** Subscribes to the sorted list of active remote collaborator peer IDs. */
export function useSyncRemoteCursorIds(
  editor?: AnyEditor | null
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  return useSyncExternalStore(
    controller ? controller.subscribeRemoteCursorIds : NOOP_SUBSCRIBE,
    controller ? controller.remoteCursorIds : GET_EMPTY_IDS,
    controller ? controller.remoteCursorIds : GET_EMPTY_IDS
  );
}

/** Subscribes to a single remote collaborator cursor identified by `peer`. */
export function useSyncRemoteCursor(
  peer: string,
  editor?: AnyEditor | null
): SyncRemoteCursor | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  const subscribe = useCallback(
    (listener: () => void) =>
      controller ? controller.subscribeRemoteCursor(peer, listener) : () => {},
    [controller, peer]
  );
  const getSnapshot = useCallback(
    () => (controller ? controller.remoteCursor(peer) : GET_NULL_CURSOR()),
    [controller, peer]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Options for `useSyncRemoteCursorGeometry`. */
export type UseSyncRemoteCursorGeometryOptions = Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  editor?: AnyEditor | null;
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
  const controller = resolveController(editor, contextEditor);
  const resolved = editor === null ? null : (editor ?? contextEditor);

  const owner = useMemo(
    () =>
      controller && resolved
        ? createRangeGeometryOwner(
            getEditorRuntimeOwner(resolved),
            {
              read: () => controller.remoteCursor(peer)?.selection ?? null,
              subscribe: (_view, listener) =>
                controller.subscribeRemoteCursor(peer, listener),
            },
            editableRef
          )
        : IDLE_RANGE_GEOMETRY_OWNER,
    [controller, editableRef, peer, resolved]
  );

  return useRangeGeometryOwner(owner);
}
