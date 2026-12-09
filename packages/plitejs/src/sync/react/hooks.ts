import {
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getViewLensSession } from '../../core/lens-host';
import type { AnyEditor } from '../../interfaces/editor';
import { useOptionalEditorContext } from '../../react/hooks/use-editor-context';
import {
  createRangeGeometryOwner,
  type RangeGeometry,
  type RangeGeometryOwner,
  useRangeGeometryOwner,
} from '../../react/range-geometry';
import type { SyncKeptItem } from '../client/client';
import {
  projectRemoteRecordSelection,
  projectRemoteRecordSelections,
  sameRemoteRecordSelection,
} from '../client/lens-presence';
import type {
  SyncRemoteCursor,
  SyncRemotePointer,
  SyncRemoteRecordSelection,
  SyncRemoteReservation,
  SyncRemoteViewport,
} from '../client/presence';
import {
  createViewSyncApi,
  getActiveSyncController,
  INITIAL_STATUS,
  type SyncApi,
  type SyncController,
  type SyncStatus,
} from '../plugin';
import { projectRemoteRange } from './lens-presence';

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);
const GET_IDLE_STATUS = () => INITIAL_STATUS;
const GET_EMPTY_KEPT = () => EMPTY_KEPT;
const GET_EMPTY_IDS = () => EMPTY_IDS;
const GET_NULL_CURSOR = (): SyncRemoteCursor | null => null;
const GET_NULL_POINTER = (): SyncRemotePointer | null => null;
const GET_NULL_VIEWPORT = (): SyncRemoteViewport | null => null;
const GET_NULL_RESERVATION = (): SyncRemoteReservation | null => null;
const GET_NULL_RECORD_SELECTION = (): SyncRemoteRecordSelection | null => null;
const IDLE_RANGE_GEOMETRY_OWNER: RangeGeometryOwner = Object.freeze({
  activate: () => () => {},
  getServerSnapshot: () => null,
  getSnapshot: () => null,
  readArea: () => null,
  refresh: () => {},
  refreshAfterRender: () => {},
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
              read: (view) =>
                projectRemoteRange(
                  view,
                  controller.remoteCursor(peer)?.selection ?? null
                ),
              subscribe: (_view, listener) =>
                controller.subscribeRemoteSelection(peer, listener),
            },
            editableRef
          )
        : IDLE_RANGE_GEOMETRY_OWNER,
    [controller, editableRef, peer, resolved]
  );

  return useRangeGeometryOwner(owner);
}

/** Options for `useSyncRemotePointerIds` and `useSyncRemotePointer`. */
export type UseSyncRemotePointerOptions = Readonly<{
  editor?: AnyEditor | null;
  /** Optional surface filter (exact match against `pointer.surface`; omit for all surfaces). */
  surface?: string;
}>;

/**
 * Subscribes to the sorted list of remote peer IDs with an active spatial
 * pointer (optionally filtered to `surface`). Coordinate moves on already-listed
 * peers emit zero notifications.
 */
export function useSyncRemotePointerIds(
  options?: UseSyncRemotePointerOptions
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(options?.editor, contextEditor);
  const surface = options?.surface;

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemotePointerIds(listener, surface)
        : () => {},
    [controller, surface]
  );
  const getSnapshot = useCallback(
    () => (controller ? controller.remotePointerIds(surface) : GET_EMPTY_IDS()),
    [controller, surface]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to one remote collaborator's spatial pointer identified by `peer`
 * (optionally restricted to `surface`), without waking on text selection changes.
 */
export function useSyncRemotePointer(
  peer: string,
  options?: UseSyncRemotePointerOptions
): SyncRemotePointer | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(options?.editor, contextEditor);
  const surface = options?.surface;

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemotePointer(peer, listener, surface)
        : () => {},
    [controller, peer, surface]
  );
  const getSnapshot = useCallback(
    () =>
      controller ? controller.remotePointer(peer, surface) : GET_NULL_POINTER(),
    [controller, peer, surface]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Options for `useSyncRemoteViewportIds`, `useSyncRemoteViewport`, and `useSyncRemoteSpotlightIds`. */
export type UseSyncRemoteViewportOptions = Readonly<{
  editor?: AnyEditor | null;
  /** Optional surface filter (exact match against `viewport.surface`; omit for all surfaces). */
  surface?: string;
}>;

/**
 * Subscribes to the sorted list of remote peer IDs advertising an active
 * collaborative viewport (optionally filtered to `surface`). Scroll/pan/zoom
 * moves on already-listed peers emit zero notifications.
 */
export function useSyncRemoteViewportIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(options?.editor, contextEditor);
  const surface = options?.surface;

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemoteViewportIds(listener, surface)
        : () => {},
    [controller, surface]
  );
  const getSnapshot = useCallback(
    () =>
      controller ? controller.remoteViewportIds(surface) : GET_EMPTY_IDS(),
    [controller, surface]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to one remote collaborator's collaborative viewport identified by
 * `peer` (optionally restricted to `surface`), without waking on text selection
 * or pointer updates.
 */
export function useSyncRemoteViewport(
  peer: string,
  options?: UseSyncRemoteViewportOptions
): SyncRemoteViewport | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(options?.editor, contextEditor);
  const surface = options?.surface;

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemoteViewport(peer, listener, surface)
        : () => {},
    [controller, peer, surface]
  );
  const getSnapshot = useCallback(
    () =>
      controller
        ? controller.remoteViewport(peer, surface)
        : GET_NULL_VIEWPORT(),
    [controller, peer, surface]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to the sorted list of remote peer IDs with `viewport.spotlight === true`
 * (optionally filtered to `surface`). Scroll/pan/zoom moves on an already-spotlighting
 * peer emit zero notifications.
 */
export function useSyncRemoteSpotlightIds(
  options?: UseSyncRemoteViewportOptions
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(options?.editor, contextEditor);
  const surface = options?.surface;

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemoteSpotlightIds(listener, surface)
        : () => {},
    [controller, surface]
  );
  const getSnapshot = useCallback(
    () =>
      controller ? controller.remoteSpotlightIds(surface) : GET_EMPTY_IDS(),
    [controller, surface]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to the sorted list of remote peer IDs currently following `targetPeer`.
 * When `targetPeer` is omitted, follows the local peer's own `status.peer` ID.
 * Emits zero notifications on scroll, pointer, or selection moves.
 */
export function useSyncRemoteFollowerIds(
  targetPeer?: string,
  editor?: AnyEditor | null
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!controller) return () => {};
      if (targetPeer !== undefined) {
        return controller.subscribeRemoteFollowerIds(targetPeer, listener);
      }

      let currentTarget = controller.status().peer;
      let stopFollower =
        currentTarget !== undefined
          ? controller.subscribeRemoteFollowerIds(currentTarget, listener)
          : null;

      const stopStatus = controller.subscribeStatus(() => {
        const nextTarget = controller.status().peer;

        if (nextTarget === currentTarget) return;
        currentTarget = nextTarget;
        stopFollower?.();
        stopFollower =
          currentTarget !== undefined
            ? controller.subscribeRemoteFollowerIds(currentTarget, listener)
            : null;
        listener();
      });

      return () => {
        stopFollower?.();
        stopStatus();
      };
    },
    [controller, targetPeer]
  );
  const getSnapshot = useCallback(
    () =>
      controller ? controller.remoteFollowerIds(targetPeer) : GET_EMPTY_IDS(),
    [controller, targetPeer]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to the sorted list of remote peer IDs holding an active
 * server-verified soft block/range reservation.
 */
export function useSyncRemoteReservationIds(
  editor?: AnyEditor | null
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemoteReservationIds(listener)
        : () => {},
    [controller]
  );
  const getSnapshot = useCallback(
    () => (controller ? controller.remoteReservationIds() : GET_EMPTY_IDS()),
    [controller]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to one remote peer's active server-verified soft block/range
 * reservation without waking on scroll, pointer, or selection changes.
 */
export function useSyncRemoteReservation(
  peer: string,
  editor?: AnyEditor | null
): SyncRemoteReservation | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const controller = resolveController(editor, contextEditor);

  const subscribe = useCallback(
    (listener: () => void) =>
      controller
        ? controller.subscribeRemoteReservation(peer, listener)
        : () => {},
    [controller, peer]
  );
  const getSnapshot = useCallback(
    () =>
      controller ? controller.remoteReservation(peer) : GET_NULL_RESERVATION(),
    [controller, peer]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const sameStringList = (
  left: readonly string[],
  right: readonly string[]
): boolean =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

/**
 * Subscribes to the sorted list of remote peer IDs holding an active
 * document-record selection visible through any `#4` lens on `editor`.
 */
export function useSyncRemoteRecordSelectionIds(
  editor?: AnyEditor | null
): readonly string[] {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const activeEditor = editor === null ? null : (editor ?? contextEditor);
  const controller = resolveController(editor, contextEditor);
  const hasLens = activeEditor
    ? getViewLensSession(activeEditor) !== undefined
    : false;
  const cachedIdsRef = useRef<readonly string[]>(EMPTY_IDS);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!controller) return () => {};
      if (!hasLens || !activeEditor) {
        return controller.subscribeRemoteRecordSelectionIds(listener);
      }

      const stopPresence = controller.subscribeRemoteRecordSelections(listener);
      const stopCommit =
        getEditorRuntimeOwner(activeEditor).subscribeCommit(listener);

      return () => {
        stopPresence();
        stopCommit();
      };
    },
    [activeEditor, controller, hasLens]
  );
  const getSnapshot = useCallback(() => {
    if (!controller) return GET_EMPTY_IDS();
    if (!hasLens || !activeEditor) {
      return controller.remoteRecordSelectionIds();
    }

    const visible = projectRemoteRecordSelections(
      activeEditor,
      controller.remoteRecordSelections()
    );
    const nextIds =
      visible.length === 0
        ? EMPTY_IDS
        : Object.freeze(visible.map((entry) => entry.peer));

    if (sameStringList(cachedIdsRef.current, nextIds)) {
      return cachedIdsRef.current;
    }

    cachedIdsRef.current = nextIds;

    return nextIds;
  }, [activeEditor, controller, hasLens]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to one remote peer's active document-record selection, projecting
 * through any client-side `#4` lens on `editor` so hidden records are never
 * exposed and updates reactively when records enter or leave the lens.
 */
export function useSyncRemoteRecordSelection(
  peer: string,
  editor?: AnyEditor | null
): SyncRemoteRecordSelection | null {
  const contextEditor = useOptionalEditorContext() as AnyEditor | null;
  const activeEditor = editor === null ? null : (editor ?? contextEditor);
  const controller = resolveController(editor, contextEditor);
  const hasLens = activeEditor
    ? getViewLensSession(activeEditor) !== undefined
    : false;
  const cachedEntryRef = useRef<SyncRemoteRecordSelection | null>(null);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!controller) return () => {};

      const stopPresence = controller.subscribeRemoteRecordSelection(
        peer,
        listener
      );

      if (!hasLens || !activeEditor) return stopPresence;

      const stopCommit =
        getEditorRuntimeOwner(activeEditor).subscribeCommit(listener);

      return () => {
        stopPresence();
        stopCommit();
      };
    },
    [activeEditor, controller, hasLens, peer]
  );
  const getSnapshot = useCallback(() => {
    if (!controller) return GET_NULL_RECORD_SELECTION();

    const raw = controller.remoteRecordSelection(peer);

    if (!hasLens || !activeEditor) return raw;

    const projected = projectRemoteRecordSelection(activeEditor, raw);

    if (sameRemoteRecordSelection(cachedEntryRef.current, projected)) {
      return cachedEntryRef.current;
    }

    cachedEntryRef.current = projected;

    return projected;
  }, [activeEditor, controller, hasLens, peer]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
