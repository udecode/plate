'use client';

import {
  useSyncApi as useRuntimeSyncApi,
  useSyncKept as useRuntimeSyncKept,
  useSyncRemoteCursor as useRuntimeSyncRemoteCursor,
  useSyncRemoteCursorGeometry as useRuntimeSyncRemoteCursorGeometry,
  useSyncRemoteCursorIds as useRuntimeSyncRemoteCursorIds,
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
  SyncStatus,
} from '../index';

/** Options for `useSyncRemoteCursorGeometry`. */
export type UseSyncRemoteCursorGeometryOptions = Readonly<{
  editableRef: RefObject<HTMLElement | null>;
  editor?: AnyEditor | null;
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

  return useRuntimeSyncApi(resolved ?? null);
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
