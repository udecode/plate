import React, {
  type ReactNode,
  useEffect,
  useInsertionEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  type Editor,
  EditorRoot,
  type RenderUnknownElementRenderer,
  useEditor,
} from '../../../react/primitives';
import { type CreateEditorOptions, useCreateEditor } from '../../editor/react';
import type { WorkspacePageSaveHandle } from '../document-saver';
import {
  type DocumentHistoryEffectHandler,
  hasUnsavedDocumentChanges,
  type WorkspaceHistoryCoordinatorLike,
  type WorkspaceSyncApiLike,
  type WorkspaceSyncStatusLike,
} from '../document-session';
import {
  useWorkspaceLocalSave,
  useWorkspaceSyncSession,
  WorkspaceHistoryBridge,
  type WorkspaceSyncSessionState,
} from './document-session';

/** Stable editor ID mounted by `WorkspacePlaceholderPlate` while a document loads. */
export const WORKSPACE_LOADING_EDITOR_ID = 'loading-shell';

const PLACEHOLDER_PLUGINS = [] as const;
const EMPTY_DEPS: readonly unknown[] = [];
const EMPTY_UNSAVED_CHECKS: ReadonlyArray<() => boolean> = [];
const NOOP_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;
const RETURN_NULL = () => null;
const NOOP_SAVE = () => Promise.resolve(null);

/**
 * Runs a one-shot hydration callback the first time remote data arrives after
 * mount (skipping if initial data was already present at mount time).
 */
export const useWorkspaceRemoteHydration = <TData,>(
  data: TData | undefined,
  hydrate: (data: TData) => void
): void => {
  const hydratedRef = useRef(Boolean(data));
  const hydrateRef = useRef(hydrate);

  useEffect(() => {
    hydrateRef.current = hydrate;
  }, [hydrate]);

  useEffect(() => {
    if (hydratedRef.current || !data) return;
    hydratedRef.current = true;
    hydrateRef.current(data);
  }, [data]);
};

/** Read-only placeholder editor shell rendered while a workspace document resolves. */
export function WorkspacePlaceholderPlate({
  children,
  editorId = WORKSPACE_LOADING_EDITOR_ID,
  unknownWidget,
}: React.PropsWithChildren<
  Readonly<{
    editorId?: string;
    unknownWidget?: RenderUnknownElementRenderer;
  }>
>) {
  const editor = useCreateEditor({
    id: editorId,
    plugins: PLACEHOLDER_PLUGINS,
  });

  return (
    <EditorRoot editor={editor} readOnly unknownWidget={unknownWidget}>
      {children}
    </EditorRoot>
  );
}

/**
 * Read-only hydrated document plate shared by published previews, print views,
 * and static read-only embeds.
 */
export function WorkspaceReadOnlyPlate({
  children,
  deps = EMPTY_DEPS,
  editorOptions,
  unknownWidget,
}: React.PropsWithChildren<
  Readonly<{
    deps?: readonly unknown[];
    editorOptions: CreateEditorOptions;
    unknownWidget?: RenderUnknownElementRenderer;
  }>
>) {
  const editor = useCreateEditor(editorOptions, deps);

  return (
    <EditorRoot editor={editor} readOnly unknownWidget={unknownWidget}>
      {children}
    </EditorRoot>
  );
}

/**
 * Syncs an editor's authoring view intent (`'propose'` vs `'edit'`) to live sync
 * room access, forcing `'propose'` for suggest-only collaborators and restoring
 * `'edit'` only if this bridge forced `'propose'`.
 */
export function WorkspaceAuthoredAccessSync({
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
    if (!syncEnabled) return;

    if (access === 'suggest') {
      forcedProposeRef.current = true;
      setIntentRef.current(editor, 'propose');
    } else if (forcedProposeRef.current && access === 'edit') {
      forcedProposeRef.current = false;
      setIntentRef.current(editor, 'edit');
    }
  }, [access, editor, syncEnabled]);

  return null;
}

/**
 * Subscribes to live room events (such as SSE updates) once a document is no
 * longer pending creation and the room stream is active, keeping `onRevoked`
 * fresh across renders without resubscribing.
 */
export function WorkspaceRoomEventsBridge({
  documentId,
  editor,
  isPendingDocument = RETURN_FALSE,
  onRevoked,
  stopped,
  subscribe,
  subscribePending = NOOP_SUBSCRIBE,
}: Readonly<{
  documentId: string;
  editor: Editor;
  isPendingDocument?: () => boolean;
  onRevoked: () => void;
  stopped: boolean;
  subscribe: (
    params: Readonly<{
      documentId: string;
      editor: Editor;
      onRevoked: () => void;
    }>
  ) => (() => void) | void;
  subscribePending?: (listener: () => void) => () => void;
}>) {
  const onRevokedRef = useRef(onRevoked);
  const isPending = useSyncExternalStore(
    subscribePending,
    isPendingDocument,
    RETURN_FALSE
  );

  useEffect(() => {
    onRevokedRef.current = onRevoked;
  }, [onRevoked]);

  useEffect(() => {
    if (stopped || isPending) return undefined;

    return subscribe({
      documentId,
      editor,
      onRevoked: () => onRevokedRef.current(),
    });
  }, [documentId, editor, isPending, stopped, subscribe]);

  return null;
}

/** Optional local/guest save configuration passed to `WorkspaceEditorShell`. */
export type WorkspaceEditorShellLocalSaveOptions<TSnapshot, TResult> =
  Readonly<{
    debounceMs?: number;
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

/** Optional history-bridge configuration passed to `WorkspaceEditorShell`. */
export type WorkspaceEditorShellHistoryOptions = Readonly<{
  effects: readonly DocumentHistoryEffectHandler[];
  getCoordinator: () => WorkspaceHistoryCoordinatorLike;
  onRegisterActiveEditor?: (
    documentId: string | undefined,
    editor: Editor
  ) => (() => void) | void;
  placeholderEditorId?: string;
}>;

/** Optional room-events configuration passed to `WorkspaceEditorShell`. */
export type WorkspaceEditorShellRoomEventsOptions = Readonly<{
  isPendingDocument?: () => boolean;
  subscribe: (
    params: Readonly<{
      documentId: string;
      editor: Editor;
      onRevoked: () => void;
    }>
  ) => (() => void) | void;
  subscribePending?: (listener: () => void) => () => void;
}>;

/** Props configuring `WorkspaceEditorShell`. */
export type WorkspaceEditorShellProps<
  TSnapshot = unknown,
  TResult = unknown,
> = React.PropsWithChildren<
  Readonly<{
    attachRoomLifecycle?: () => () => void;
    baseReadOnly: boolean;
    documentId?: string;
    editor: Editor;
    history?: WorkspaceEditorShellHistoryOptions;
    localSave?: WorkspaceEditorShellLocalSaveOptions<TSnapshot, TResult>;
    onBaselineSync?: (editor: Editor) => void;
    onEvictSyncToken?: () => void;
    onRegisterEditor?: (editor: Editor) => () => void;
    onScopedDocumentEffect?: (documentId: string) => (() => void) | void;
    unknownWidget?: RenderUnknownElementRenderer;
    renderWrapper?: (
      args: Readonly<{
        children: ReactNode;
        session: WorkspaceSyncSessionState;
      }>
    ) => ReactNode;
    roomEvents?: WorkspaceEditorShellRoomEventsOptions;
    setAuthoredIntent?: (editor: Editor, intent: 'edit' | 'propose') => void;
    status?: WorkspaceSyncStatusLike | null;
    sync?: WorkspaceSyncApiLike;
    syncEnabled: boolean;
    unsavedChecks?: ReadonlyArray<() => boolean>;
    useUnsavedNavigationGuard?: (hasUnsaved: () => boolean) => void;
  }>
>;

const NOOP_UNSAVED_GUARD = (_hasUnsaved: () => boolean) => {};

/**
 * Coordinates the full workspace editor shell lifecycle: local/guest debounced
 * saving, live sync session catch-up and revocation, room-events subscription,
 * baseline synchronization, unsaved navigation guarding, history-effect bridge,
 * authored access sync, and `<EditorRoot>` mounting.
 */
export function WorkspaceEditorShell<TSnapshot = unknown, TResult = unknown>({
  attachRoomLifecycle,
  baseReadOnly,
  children,
  documentId,
  editor,
  history,
  localSave,
  onBaselineSync,
  onEvictSyncToken,
  onRegisterEditor,
  onScopedDocumentEffect,
  unknownWidget,
  renderWrapper,
  roomEvents,
  setAuthoredIntent,
  status,
  sync,
  syncEnabled,
  unsavedChecks = EMPTY_UNSAVED_CHECKS,
  useUnsavedNavigationGuard = NOOP_UNSAVED_GUARD,
}: WorkspaceEditorShellProps<TSnapshot, TResult>) {
  const localSaver = useWorkspaceLocalSave<TSnapshot, TResult>({
    debounceMs: localSave?.debounceMs,
    documentId,
    editor,
    enabled: Boolean(localSave?.enabled),
    onAfterSave: localSave?.onAfterSave,
    onError: localSave?.onError,
    onUnloadSnapshot: localSave?.onUnloadSnapshot,
    readSnapshot: localSave?.readSnapshot ?? RETURN_NULL,
    registerSaveHandle: localSave?.registerSaveHandle,
    registerSettle: localSave?.registerSettle,
    save: localSave?.save ?? NOOP_SAVE,
  });

  const session = useWorkspaceSyncSession({
    attachRoomLifecycle,
    baseReadOnly,
    documentId,
    editor,
    onEvictSyncToken,
    onLocalValueChange: localSave?.enabled ? localSaver.schedule : undefined,
    onRegisterEditor,
    onScopedDocumentEffect,
    status,
    sync,
    syncEnabled,
  });

  useInsertionEffect(() => {
    onBaselineSync?.(editor);
  }, [editor, onBaselineSync]);

  useUnsavedNavigationGuard(() =>
    hasUnsavedDocumentChanges({
      checks: unsavedChecks,
      sync,
      syncEnabled,
    })
  );

  const editorRoot = (
    <EditorRoot
      editor={editor}
      onValueChange={session.onValueChange}
      readOnly={session.effectiveReadOnly}
      unknownWidget={unknownWidget}
    >
      {history && (
        <WorkspaceHistoryBridge
          documentId={documentId}
          effectiveReadOnly={session.effectiveReadOnly}
          effects={history.effects}
          getCoordinator={history.getCoordinator}
          onRegisterActiveEditor={history.onRegisterActiveEditor}
          placeholderEditorId={
            history.placeholderEditorId ?? WORKSPACE_LOADING_EDITOR_ID
          }
          sync={sync}
        />
      )}
      {setAuthoredIntent && (
        <WorkspaceAuthoredAccessSync
          access={status?.access}
          setIntent={setAuthoredIntent}
          syncEnabled={syncEnabled}
        />
      )}
      {children}
    </EditorRoot>
  );

  return (
    <>
      {documentId && syncEnabled && roomEvents && (
        <WorkspaceRoomEventsBridge
          documentId={documentId}
          editor={editor}
          isPendingDocument={roomEvents.isPendingDocument}
          onRevoked={session.markRevoked}
          stopped={session.sseStopped}
          subscribe={roomEvents.subscribe}
          subscribePending={roomEvents.subscribePending}
        />
      )}
      {renderWrapper
        ? renderWrapper({ children: editorRoot, session })
        : editorRoot}
    </>
  );
}
