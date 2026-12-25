import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { type Editor, useEditor } from '../../../react/primitives';
import type { DocumentTitleBurstController } from '../document-mutations';
import {
  createLocalDocumentSaver,
  type WorkspacePageSaveHandle,
} from '../document-saver';
import {
  attachDocumentRoomCatchUp,
  attachSyncedEditorHistory,
  computeDocumentSyncState,
  type DocumentHistoryEffectHandler,
  registerDocumentHistoryEffects,
  type WorkspaceDocumentSyncState,
  type WorkspaceHistoryCoordinatorLike,
  type WorkspaceSyncApiLike,
  type WorkspaceSyncStatusLike,
} from '../document-session';

/**
 * React hook binding a debounced `DocumentTitleBurstController`, recreating and
 * flushing the previous burst whenever `deps` (such as a cache client) change.
 */
export const useDocumentTitleBurst = (
  createBurst: () => DocumentTitleBurstController,
  deps: readonly unknown[]
): Omit<DocumentTitleBurstController, 'dispose'> => {
  const [burstState, setBurstState] = useState<{
    burst: DocumentTitleBurstController;
    deps: readonly unknown[];
  }>(() => ({ burst: createBurst(), deps }));

  const depsChanged =
    burstState.deps.length !== deps.length ||
    burstState.deps.some((prev, index) => !Object.is(prev, deps[index]));

  if (depsChanged) {
    setBurstState({ burst: createBurst(), deps });
  }

  const activeBurst = burstState.burst;

  useEffect(() => () => activeBurst.dispose(), [activeBurst]);

  return useMemo(
    () => ({
      cancel: activeBurst.cancel,
      flush: activeBurst.flush,
      update: activeBurst.update,
    }),
    [activeBurst]
  );
};

/** Options configuring `useWorkspaceLocalSave`. */
export type UseWorkspaceLocalSaveOptions<TSnapshot, TResult> = Readonly<{
  debounceMs?: number;
  documentId?: string;
  editor: Editor;
  enabled: boolean;
  onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
  onError?: (error: unknown) => void;
  onUnloadSnapshot?: (snapshot: TSnapshot) => void;
  readSnapshot: () => TSnapshot | null;
  registerSaveHandle?: (
    editor: Editor,
    handle: WorkspacePageSaveHandle
  ) => () => void;
  registerSettle?: (
    documentId: string,
    settle: () => Promise<void>
  ) => () => void;
  save: (snapshot: TSnapshot) => Promise<TResult | null | undefined>;
}>;

/**
 * Wires a serialized debounced local/guest document content saver into React
 * lifecycle, registering save-handle, settle-gate, and pagehide/visibilitychange
 * flush hooks while enabled.
 */
export const useWorkspaceLocalSave = <TSnapshot, TResult>({
  debounceMs,
  documentId,
  editor,
  enabled,
  onAfterSave,
  onError,
  onUnloadSnapshot,
  readSnapshot,
  registerSaveHandle,
  registerSettle,
  save,
}: UseWorkspaceLocalSaveOptions<TSnapshot, TResult>): Readonly<{
  flush: () => void;
  schedule: () => void;
}> => {
  const [saver] = useState(() =>
    createLocalDocumentSaver<TSnapshot, TResult>({
      debounceMs,
      onAfterSave,
      onError,
      readSnapshot,
      save,
    })
  );
  const readSnapshotRef = useRef(readSnapshot);
  const onUnloadSnapshotRef = useRef(onUnloadSnapshot);

  useEffect(() => {
    readSnapshotRef.current = readSnapshot;
    onUnloadSnapshotRef.current = onUnloadSnapshot;
    saver.updateCallbacks({ onAfterSave, onError, readSnapshot, save });
  }, [onAfterSave, onError, onUnloadSnapshot, readSnapshot, save, saver]);

  useEffect(() => {
    if (!enabled || !documentId) return undefined;

    const unregisterHandle = registerSaveHandle?.(editor, saver.handle);
    const unregisterSettle = registerSettle?.(documentId, saver.whenSettled);

    const flushOnHide = () => {
      if (!saver.isSaving()) return;
      try {
        const snapshot = readSnapshotRef.current();
        if (snapshot !== null) {
          onUnloadSnapshotRef.current?.(snapshot);
        }
      } catch {
        // Best-effort synchronous unload snapshot before flushing.
      }
      saver.flush();
    };
    const onVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        flushOnHide();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', flushOnHide);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', flushOnHide);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      unregisterSettle?.();
      unregisterHandle?.();
      saver.flush();
    };
  }, [documentId, editor, enabled, registerSaveHandle, registerSettle, saver]);

  return useMemo(
    () => ({
      flush: saver.flush,
      schedule: saver.schedule,
    }),
    [saver]
  );
};

/** Options configuring `useWorkspaceSyncSession`. */
export type UseWorkspaceSyncSessionOptions = Readonly<{
  attachRoomLifecycle?: () => () => void;
  baseReadOnly: boolean;
  documentId?: string;
  editor: Editor;
  onEvictSyncToken?: () => void;
  onLocalValueChange?: () => void;
  onRegisterEditor?: (editor: Editor) => () => void;
  onScopedDocumentEffect?: (documentId: string) => (() => void) | void;
  status?: WorkspaceSyncStatusLike | null;
  sync?: WorkspaceSyncApiLike;
  syncEnabled: boolean;
}>;

/** Return value of `useWorkspaceSyncSession`. */
export type WorkspaceSyncSessionState = WorkspaceDocumentSyncState &
  Readonly<{
    markRevoked: () => void;
    onValueChange: () => void;
    roomCaughtUp: boolean;
    valueVersion: number;
  }>;

/**
 * Coordinates workspace editor sync catch-up, sync-lock read-only gating,
 * token eviction on auth/room stop, room lifecycle attachment, and value
 * versioning, automatically resetting catch-up and revocation state when
 * `documentId` or `editor` changes.
 */
export const useWorkspaceSyncSession = ({
  attachRoomLifecycle,
  baseReadOnly,
  documentId,
  editor,
  onEvictSyncToken,
  onLocalValueChange,
  onRegisterEditor,
  onScopedDocumentEffect,
  status,
  sync,
  syncEnabled,
}: UseWorkspaceSyncSessionOptions): WorkspaceSyncSessionState => {
  const [valueVersion, setValueVersion] = useState(0);
  const [sessionState, setSessionState] = useState<{
    documentId: string | undefined;
    editor: Editor;
    revokedDocumentId: string | null;
    roomCaughtUp: boolean;
  }>({
    documentId,
    editor,
    revokedDocumentId: null,
    roomCaughtUp: false,
  });

  if (
    sessionState.documentId !== documentId ||
    sessionState.editor !== editor
  ) {
    setSessionState({
      documentId,
      editor,
      revokedDocumentId: null,
      roomCaughtUp: false,
    });
  }

  const roomCaughtUp =
    sessionState.documentId === documentId && sessionState.editor === editor
      ? sessionState.roomCaughtUp
      : false;
  const revokedDocumentId =
    sessionState.documentId === documentId && sessionState.editor === editor
      ? sessionState.revokedDocumentId
      : null;

  const syncState = computeDocumentSyncState({
    baseReadOnly,
    documentId,
    revokedDocumentId,
    roomCaughtUp,
    status,
    syncEnabled,
  });

  useEffect(
    () =>
      attachDocumentRoomCatchUp({
        connection: status?.connection,
        onCaughtUp: () =>
          setSessionState((prev) =>
            prev.documentId === documentId && prev.editor === editor
              ? { ...prev, roomCaughtUp: true }
              : prev
          ),
        roomCaughtUp,
        sync: syncEnabled ? sync : undefined,
      }),
    [documentId, editor, roomCaughtUp, status?.connection, sync, syncEnabled]
  );

  useEffect(() => {
    if (!documentId || !syncEnabled || !attachRoomLifecycle) return undefined;
    return attachRoomLifecycle();
  }, [attachRoomLifecycle, documentId, syncEnabled]);

  useEffect(() => {
    if (!documentId || !syncState.shouldEvictToken) return;
    onEvictSyncToken?.();
  }, [documentId, onEvictSyncToken, syncState.shouldEvictToken]);

  useEffect(() => onRegisterEditor?.(editor), [editor, onRegisterEditor]);

  useEffect(() => {
    if (!documentId || !onScopedDocumentEffect) return undefined;
    return onScopedDocumentEffect(documentId);
  }, [documentId, onScopedDocumentEffect]);

  const onLocalValueChangeRef = useRef(onLocalValueChange);

  useEffect(() => {
    onLocalValueChangeRef.current = onLocalValueChange;
  }, [onLocalValueChange]);

  return {
    ...syncState,
    markRevoked: () => {
      if (!documentId) return;
      setSessionState((prev) =>
        prev.documentId === documentId && prev.editor === editor
          ? { ...prev, revokedDocumentId: documentId }
          : prev
      );
    },
    onValueChange: () => {
      setValueVersion((version) => version + 1);
      onLocalValueChangeRef.current?.();
    },
    roomCaughtUp,
    valueVersion,
  };
};

/**
 * Registers typed `HistoryPlugin` replay effects once per `(documentId, editor)`
 * without tearing down handlers on keystrokes or read-only toggles, and attaches
 * synced editor history to a workspace history coordinator while mounted.
 */
export function WorkspaceHistoryBridge({
  documentId,
  effectiveReadOnly,
  effects,
  getCoordinator,
  onRegisterActiveEditor,
  placeholderEditorId,
  sync,
}: Readonly<{
  documentId: string | undefined;
  effectiveReadOnly: boolean;
  effects: readonly DocumentHistoryEffectHandler[];
  getCoordinator: () => WorkspaceHistoryCoordinatorLike;
  onRegisterActiveEditor?: (
    documentId: string | undefined,
    editor: Editor
  ) => (() => void) | void;
  placeholderEditorId?: string;
  sync?: WorkspaceSyncApiLike;
}>) {
  const editor = useEditor();
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  const effectsRef = useRef(effects);
  const getCoordinatorRef = useRef(getCoordinator);

  useLayoutEffect(() => {
    effectiveReadOnlyRef.current = effectiveReadOnly;
    effectsRef.current = effects;
    getCoordinatorRef.current = getCoordinator;
  }, [effectiveReadOnly, effects, getCoordinator]);

  useEffect(
    () => onRegisterActiveEditor?.(documentId, editor),
    [documentId, editor, onRegisterActiveEditor]
  );

  const effectSignature = effects.map((handler) => handler.key).join('\0');

  useEffect(() => {
    if (!documentId || effectsRef.current.length === 0) return undefined;

    return registerDocumentHistoryEffects(editor, effectsRef.current, {
      getHandlers: () => effectsRef.current,
      isReadOnly: () => effectiveReadOnlyRef.current,
    });
  }, [documentId, editor, effectSignature]);

  useLayoutEffect(() => {
    if (
      !documentId ||
      (placeholderEditorId !== undefined && editor.id === placeholderEditorId)
    ) {
      return undefined;
    }

    return attachSyncedEditorHistory({
      coordinator: getCoordinatorRef.current(),
      documentId,
      editor,
      sync,
    });
  }, [documentId, editor, placeholderEditorId, sync]);

  return null;
}
