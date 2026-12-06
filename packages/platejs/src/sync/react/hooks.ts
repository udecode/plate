'use client';

import {
  useSyncApi as useRuntimeSyncApi,
  useSyncKept as useRuntimeSyncKept,
  useSyncRemoteCursor as useRuntimeSyncRemoteCursor,
  useSyncRemoteCursorGeometry as useRuntimeSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds as useRuntimeSyncRemoteCursorIds,
  useSyncRemotePointer as useRuntimeSyncRemotePointer,
  useSyncRemotePointerIds as useRuntimeSyncRemotePointerIds,
  useSyncStatus as useRuntimeSyncStatus,
} from 'plitejs/sync/react';
import type { RefObject } from 'react';

import type { AnyEditor } from '../../facade';
import {
  outsideEveryProvider,
  usePlateScope,
} from '../../react/internal/plate-context';
import type { RangeGeometry } from '../../react/plite-react';
import { useOptionalEditor } from '../../react/stores/plate/useEditor';
import type {
  SyncApi,
  SyncKeptItem,
  SyncRemoteCursor,
  SyncRemotePointer,
  SyncStatus,
} from '../index';

/** Options for `useSyncRemoteCursorGeometry`. */
export type UseSyncRemoteCursorGeometryOptions = Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  editor?: AnyEditor | null;
}>;

/** Options for `useSyncRemotePointerIds` and `useSyncRemotePointer`. */
export type UseSyncRemotePointerOptions = Readonly<{
  editor?: AnyEditor | null;
  /** Optional surface filter (exact match against `pointer.surface`; omit for all surfaces). */
  surface?: string;
}>;

const useResolvedSyncEditor = (
  explicit?: AnyEditor | null
): AnyEditor | null | undefined => {
  const contextEditor = useOptionalEditor();
  const inProvider = usePlateScope() !== outsideEveryProvider;

  if (explicit !== undefined) return explicit;
  if (contextEditor !== null) return contextEditor;

  return inProvider ? null : undefined;
};

/**
 * Returns the view-bound `SyncApi` for `editor` or the enclosing
 * `<EditorRoot>` / `<EditorController>`, or `null` when sync is not installed.
 */
export function useSyncApi(editor?: AnyEditor | null): SyncApi | null {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncApi(resolved);
}

/**
 * Subscribes to the sync session's connection and outbox status for `editor` or
 * the enclosing `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncStatus(editor?: AnyEditor | null): SyncStatus {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncStatus(resolved);
}

/**
 * Subscribes to kept conflict cards waiting for user review on `editor` or the
 * enclosing `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncKept(
  editor?: AnyEditor | null
): readonly SyncKeptItem[] {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncKept(resolved);
}

/**
 * Subscribes to the sorted list of active remote collaborator peer IDs for
 * `editor` or the enclosing `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncRemoteCursorIds(
  editor?: AnyEditor | null
): readonly string[] {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncRemoteCursorIds(resolved);
}

/**
 * Subscribes to one remote collaborator cursor identified by `peer` on `editor`
 * or the enclosing `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncRemoteCursor(
  peer: string,
  editor?: AnyEditor | null
): SyncRemoteCursor | null {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncRemoteCursor(peer, resolved);
}

/**
 * Measures DOM caret and selection-rect geometry for one remote collaborator
 * `peer` inside `editableRef`, using `editor` or the enclosing `<EditorRoot>` /
 * `<EditorController>`.
 */
export function useSyncRemoteCursorGeometry(
  peer: string,
  { editableRef, editor }: UseSyncRemoteCursorGeometryOptions
): RangeGeometry | null {
  const resolved = useResolvedSyncEditor(editor);

  return useRuntimeSyncRemoteCursorGeometry(peer, {
    editableRef,
    editor: resolved,
  });
}

/**
 * Subscribes to the sorted list of remote peer IDs with an active spatial
 * pointer (optionally filtered to `surface`), using `editor` or the enclosing
 * `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncRemotePointerIds(
  options?: UseSyncRemotePointerOptions
): readonly string[] {
  const resolved = useResolvedSyncEditor(options?.editor);

  return useRuntimeSyncRemotePointerIds({
    editor: resolved,
    ...(options?.surface === undefined ? {} : { surface: options.surface }),
  });
}

/**
 * Subscribes to one remote collaborator's spatial pointer identified by `peer`
 * (optionally restricted to `surface`) on `editor` or the enclosing
 * `<EditorRoot>` / `<EditorController>`.
 */
export function useSyncRemotePointer(
  peer: string,
  options?: UseSyncRemotePointerOptions
): SyncRemotePointer | null {
  const resolved = useResolvedSyncEditor(options?.editor);

  return useRuntimeSyncRemotePointer(peer, {
    editor: resolved,
    ...(options?.surface === undefined ? {} : { surface: options.surface }),
  });
}
