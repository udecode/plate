import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { InitialValue } from '../../core';
import {
  type CreateEditorOptions,
  type Editor,
  EditorRoot,
  type RenderUnknownElementRenderer,
  useCreateEditor,
  useEditor,
} from '../../react/core';
import type {
  DocumentLifecycleController,
  DocumentTitleBurstController,
} from '../document-lifecycle';
import {
  attachDocumentRoomCatchUp,
  attachSyncedEditorHistory,
  computeDocumentSyncState,
  createLocalDocumentSaver,
  type DocumentHistoryEffectHandler,
  registerDocumentHistoryEffects,
  syncDocumentAuthoredAccess,
  WORKSPACE_PLACEHOLDER_EDITOR_ID,
  type WorkspaceDocumentSyncState,
  type WorkspaceHistoryCoordinatorLike,
  type WorkspacePageSaveHandle,
  type WorkspaceSyncStatusLike,
} from '../document-session';

const EMPTY_PLUGINS = [] as const;

/**
 * React hook binding a debounced title-burst controller from
 * `createDocumentLifecycleController`, automatically flushing pending edits on unmount.
 */
export const useDocumentTitleBurst = <
  TUpdateInput extends { id: string; title?: string | null },
  THeaderPatch extends Record<string, unknown>,
  TArchiveResult,
  TDuplicateResult extends { id: string },
>(
  controller: Pick<
    DocumentLifecycleController<
      TUpdateInput,
      THeaderPatch,
      TArchiveResult,
      TDuplicateResult
    >,
    'createTitleBurst'
  >,
  options?: Readonly<{ debounceMs?: number }>
): Omit<DocumentTitleBurstController, 'dispose'> => {
  const debounceMs = options?.debounceMs;
  const [burst] = useState(() => controller.createTitleBurst({ debounceMs }));

  useEffect(() => () => burst.dispose(), [burst]);

  return useMemo(
    () => ({
      cancel: burst.cancel,
      flush: burst.flush,
      update: burst.update,
    }),
    [burst]
  );
};

/** Options configuring `useWorkspaceLocalSave`. */
export type UseWorkspaceLocalSaveOptions<TSnapshot, TResult> = Readonly<{
  debounceMs?: number;
  documentId?: string;
  editor: Editor;
  enabled: boolean;
  onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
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
 * lifecycle, registering save-handle and settle-gate hooks while enabled.
 */
export const useWorkspaceLocalSave = <TSnapshot, TResult>({
  debounceMs,
  documentId,
  editor,
  enabled,
  onAfterSave,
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
      readSnapshot,
      save,
    })
  );

  useEffect(() => {
    saver.updateCallbacks({ onAfterSave, readSnapshot, save });
  }, [onAfterSave, readSnapshot, save, saver]);

  useEffect(() => {
    if (!enabled || !documentId) return undefined;

    const unregisterHandle = registerSaveHandle?.(editor, saver.handle);
    const unregisterSettle = registerSettle?.(documentId, saver.whenSettled);

    return () => {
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
 * token eviction on auth/room stop, room lifecycle attachment, optional
 * scoped config cleanup, and value versioning.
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
  syncEnabled,
}: UseWorkspaceSyncSessionOptions): WorkspaceSyncSessionState => {
  const [valueVersion, setValueVersion] = useState(0);
  const [revokedDocumentId, setRevokedDocumentId] = useState<string | null>(
    null
  );
  const [roomCaughtUp, setRoomCaughtUp] = useState(false);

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
        editor,
        onCaughtUp: () => setRoomCaughtUp(true),
        roomCaughtUp,
      }),
    [editor, roomCaughtUp, status?.connection]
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
      if (documentId) setRevokedDocumentId(documentId);
    },
    onValueChange: () => {
      setValueVersion((version) => version + 1);
      onLocalValueChangeRef.current?.();
    },
    roomCaughtUp,
    valueVersion,
  };
};

/** Hydrates asynchronously-fetched remote comment threads into the editor once. */
export const useHydrateRemoteCommentThreads = <TThreads,>(
  editor: Editor,
  threadsData: TThreads | undefined,
  hydrate: (editor: Editor, data: TThreads) => void
): void => {
  const hydratedRef = useRef(Boolean(threadsData));
  const hydrateRef = useRef(hydrate);

  useEffect(() => {
    hydrateRef.current = hydrate;
  }, [hydrate]);

  useEffect(() => {
    if (hydratedRef.current || !threadsData) return;

    hydratedRef.current = true;
    hydrateRef.current(editor, threadsData);
  }, [editor, threadsData]);
};

/**
 * Registers typed `HistoryPlugin` replay effects and attaches synced editor
 * history to a workspace history coordinator while mounted.
 */
export function WorkspaceHistoryBridge({
  documentId,
  effectiveReadOnly,
  effects,
  getCoordinator,
  onRegisterActiveEditor,
  syncEnabled = false,
}: Readonly<{
  documentId: string | undefined;
  effectiveReadOnly: boolean;
  effects: readonly DocumentHistoryEffectHandler[];
  getCoordinator: () => WorkspaceHistoryCoordinatorLike;
  onRegisterActiveEditor?: (
    documentId: string | undefined,
    editor: Editor
  ) => (() => void) | void;
  syncEnabled?: boolean;
}>) {
  const editor = useEditor();
  const getCoordinatorRef = useRef(getCoordinator);

  useEffect(() => {
    getCoordinatorRef.current = getCoordinator;
  }, [getCoordinator]);

  useEffect(
    () => onRegisterActiveEditor?.(documentId, editor),
    [documentId, editor, onRegisterActiveEditor]
  );

  useEffect(() => {
    if (!documentId) return undefined;

    return registerDocumentHistoryEffects(editor, effects, {
      isReadOnly: () => effectiveReadOnly,
    });
  }, [documentId, editor, effectiveReadOnly, effects]);

  useLayoutEffect(() => {
    if (!documentId || editor.id === WORKSPACE_PLACEHOLDER_EDITOR_ID) {
      return undefined;
    }

    return attachSyncedEditorHistory({
      coordinator: getCoordinatorRef.current(),
      documentId,
      editor,
      syncEnabled,
    });
  }, [documentId, editor, syncEnabled]);

  return null;
}

/**
 * Keeps an authored-changes view intent in sync with room access (`'suggest'`
 * forces `'propose'`, reverting to `'edit'` only when forced by this bridge).
 */
export function WorkspaceAuthoredAccessBridge({
  access,
  setIntent,
  syncEnabled,
}: Readonly<{
  access: string | undefined;
  setIntent: (editor: Editor, intent: 'edit' | 'propose') => void;
  syncEnabled: boolean;
}>) {
  const editor = useEditor();
  const forcedProposeRef = useRef(false);
  const setIntentRef = useRef(setIntent);

  useEffect(() => {
    setIntentRef.current = setIntent;
  }, [setIntent]);

  useEffect(() => {
    syncDocumentAuthoredAccess({
      access,
      forcedProposeRef,
      setIntent: (intent) => setIntentRef.current(editor, intent),
      syncEnabled,
    });
  }, [access, editor, syncEnabled]);

  return null;
}

/** Subscribes to live workspace room events while not stopped or pending creation. */
export function WorkspaceRoomEventsBridge({
  isPending = false,
  onRevoked,
  stopped,
  subscribe,
}: Readonly<{
  isPending?: boolean;
  onRevoked: () => void;
  stopped: boolean;
  subscribe: (onRevoked: () => void) => () => void;
}>) {
  const onRevokedRef = useRef(onRevoked);

  useEffect(() => {
    onRevokedRef.current = onRevoked;
  }, [onRevoked]);

  useEffect(() => {
    if (stopped || isPending) return undefined;

    return subscribe(() => onRevokedRef.current());
  }, [isPending, stopped, subscribe]);

  return null;
}

/** Lightweight read-only editor root for loading placeholders, published previews, and print shells. */
export function WorkspaceReadOnlyRoot({
  children,
  deps = EMPTY_PLUGINS,
  id = WORKSPACE_PLACEHOLDER_EDITOR_ID,
  initialValue,
  plugins = EMPTY_PLUGINS,
  renderUnknownElement,
  schema,
}: React.PropsWithChildren<
  Readonly<{
    deps?: readonly unknown[];
    id?: string;
    initialValue?: InitialValue | (() => InitialValue);
    plugins?: CreateEditorOptions['plugins'];
    renderUnknownElement?: RenderUnknownElementRenderer;
    schema?: CreateEditorOptions['schema'];
  }>
>) {
  const editor = useCreateEditor(
    {
      id,
      ...(initialValue !== undefined ? { initialValue } : {}),
      plugins,
      ...(schema ? { schema } : {}),
    },
    deps as unknown[]
  );

  return (
    <EditorRoot
      editor={editor}
      readOnly
      renderUnknownElement={renderUnknownElement}
    >
      {children}
    </EditorRoot>
  );
}
