import { type Editor, type EditorEffectType, HistoryPlugin } from '../core';
import type { DocumentReplayResult } from './document-lifecycle';

/** Stable editor ID used by placeholder shells while a workspace document is loading. */
export const WORKSPACE_PLACEHOLDER_EDITOR_ID = 'loading-shell';

/** Minimal sync status snapshot consumed by workspace session controllers. */
export type WorkspaceSyncStatusLike = Readonly<{
  access?: string;
  connection: string;
  stoppedReason?: string;
  unsent: number;
}>;

/** Minimal sync API surface consumed by workspace history and room-catch-up bridges. */
export type WorkspaceSyncApiLike = Readonly<{
  status: () => WorkspaceSyncStatusLike;
  subscribeStatus: (listener: () => void) => () => void;
  whenSynced: () => Promise<void>;
}>;

/** Minimal history coordinator surface consumed by `attachSyncedEditorHistory`. */
export type WorkspaceHistoryCoordinatorLike = Readonly<{
  attach: (
    key: string,
    editor: Editor,
    options?: { preserve?: boolean }
  ) => () => void;
  getRetainedKeys: () => readonly string[];
}>;

/** Inputs used to compute workspace document permissions and base read-only state. */
export type ResolveDocumentPermissionsInput = Readonly<{
  access?: Readonly<{
    canComment?: boolean;
    canUseAI?: boolean;
    role?: string;
    syncAccess?: string;
  }> | null;
  documentUserId?: string | null;
  isArchived?: boolean;
  isDatabase?: boolean;
  lockPage?: boolean;
  settling?: boolean;
  userId?: string | null;
}>;

/** Derived document access flags shared across editor shells. */
export type WorkspaceDocumentPermissions = Readonly<{
  canComment: boolean;
  canEdit: boolean;
  canUseAI: boolean;
  isGuestMode: boolean;
  isOwner: boolean;
  readOnly: boolean;
}>;

/** Derives canonical guest/owner/edit/comment/AI/readOnly flags for a workspace document. */
export const resolveDocumentPermissions = ({
  access,
  documentUserId,
  isArchived = false,
  isDatabase = false,
  lockPage = false,
  settling = false,
  userId,
}: ResolveDocumentPermissionsInput): WorkspaceDocumentPermissions => {
  const isGuestMode = !userId;
  const isOwner = Boolean(isGuestMode || (userId && documentUserId === userId));
  const canEdit = Boolean(
    isOwner || access?.role === 'EDIT' || access?.role === 'SUGGEST'
  );
  const canComment = Boolean(
    !isArchived &&
    !isDatabase &&
    (isGuestMode || (userId && access?.canComment))
  );
  const canUseAI = Boolean(userId && !isDatabase && access?.canUseAI);
  const readOnly =
    Boolean(lockPage) ||
    isArchived ||
    settling ||
    access?.syncAccess === 'read';

  return {
    canComment,
    canEdit,
    canUseAI,
    isGuestMode,
    isOwner,
    readOnly,
  };
};

/** Inputs used to derive active sync-lock, effective read-only, and SSE/token states. */
export type ComputeDocumentSyncStateInput = Readonly<{
  baseReadOnly: boolean;
  documentId?: string;
  revokedDocumentId?: string | null;
  roomCaughtUp: boolean;
  status?: WorkspaceSyncStatusLike | null;
  syncEnabled: boolean;
}>;

/** Derived sync session state for an active workspace editor shell. */
export type WorkspaceDocumentSyncState = Readonly<{
  effectiveReadOnly: boolean;
  shouldEvictToken: boolean;
  sseStopped: boolean;
  syncConnected: boolean;
  syncLocked: boolean;
}>;

/** Computes sync lock, effective read-only, catch-up connection, and token-eviction flags. */
export const computeDocumentSyncState = ({
  baseReadOnly,
  documentId,
  revokedDocumentId,
  roomCaughtUp,
  status,
  syncEnabled,
}: ComputeDocumentSyncStateInput): WorkspaceDocumentSyncState => {
  const connection = status?.connection;
  const sseStopped =
    connection === 'stopped' ||
    (documentId !== undefined && revokedDocumentId === documentId);
  const syncLocked =
    syncEnabled &&
    (!status ||
      connection === 'opening' ||
      connection === 'stopped' ||
      status.access === 'read');
  const effectiveReadOnly = baseReadOnly || syncLocked;
  const syncConnected =
    !syncEnabled ||
    (roomCaughtUp &&
      connection === 'connected' &&
      status?.unsent === 0 &&
      !effectiveReadOnly);
  const shouldEvictToken =
    connection === 'stopped' &&
    (status?.stoppedReason === 'auth' || status?.stoppedReason === 'room');

  return {
    effectiveReadOnly,
    shouldEvictToken,
    sseStopped,
    syncConnected,
    syncLocked,
  };
};

/** Page save handle interface compatible with workspace settle gates and save indicators. */
export type WorkspacePageSaveHandle = Readonly<{
  flush: () => void;
  isSaving: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options configuring `createLocalDocumentSaver`. */
export type LocalDocumentSaverOptions<TSnapshot, TResult> = Readonly<{
  debounceMs?: number;
  onAfterSave?: (result: TResult, snapshot: TSnapshot) => void;
  readSnapshot: () => TSnapshot | null;
  save: (snapshot: TSnapshot) => Promise<TResult | null | undefined>;
}>;

/** Serialized debounced local/guest document content saver. */
export type LocalDocumentSaver<
  TSnapshot = unknown,
  TResult = unknown,
> = Readonly<{
  dispose: () => void;
  flush: () => void;
  handle: WorkspacePageSaveHandle;
  isSaving: () => boolean;
  persistNow: () => Promise<void>;
  schedule: () => void;
  subscribe: (listener: () => void) => () => void;
  updateCallbacks: (
    callbacks: Pick<
      LocalDocumentSaverOptions<TSnapshot, TResult>,
      'onAfterSave' | 'readSnapshot' | 'save'
    >
  ) => void;
  whenSettled: () => Promise<void>;
}>;

/**
 * Creates a debounced, serialized local/guest document content saver that chains
 * overlapping saves onto one promise queue, notifies listeners on save state changes,
 * and exposes a settle barrier for navigation/duplication/unmount flushes.
 */
export const createLocalDocumentSaver = <TSnapshot, TResult>({
  debounceMs = 350,
  onAfterSave,
  readSnapshot,
  save,
}: LocalDocumentSaverOptions<TSnapshot, TResult>): LocalDocumentSaver<
  TSnapshot,
  TResult
> => {
  let callbacks: Pick<
    LocalDocumentSaverOptions<TSnapshot, TResult>,
    'onAfterSave' | 'readSnapshot' | 'save'
  > = { onAfterSave, readSnapshot, save };
  const listeners = new Set<() => void>();
  let inFlight: Promise<void> = Promise.resolve();
  let pendingSaves = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const isSaving = () => timer !== null || pendingSaves > 0;

  const persistNow = (): Promise<void> => {
    let snapshot: TSnapshot | null;
    try {
      snapshot = callbacks.readSnapshot();
    } catch {
      return Promise.resolve();
    }
    if (snapshot === null) return Promise.resolve();

    pendingSaves += 1;
    notify();

    const captured = snapshot;
    const next = inFlight
      .catch(() => {})
      .then(async () => {
        const result = await callbacks.save(captured);
        if (result != null) {
          callbacks.onAfterSave?.(result, captured);
        }
      })
      .finally(() => {
        pendingSaves = Math.max(0, pendingSaves - 1);
        notify();
      });

    inFlight = next;

    return next;
  };

  const schedule = () => {
    const hadTimer = timer !== null;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void persistNow();
    }, debounceMs);
    if (!hadTimer) notify();
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
      void persistNow();
    } else {
      notify();
    }
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const whenSettled = async () => {
    flush();
    await inFlight.catch(() => {});
  };

  return {
    dispose: flush,
    flush,
    handle: {
      flush,
      isSaving,
      subscribe,
    },
    isSaving,
    persistNow,
    schedule,
    subscribe,
    updateCallbacks: (nextCallbacks) => {
      callbacks = nextCallbacks;
    },
    whenSettled,
  };
};

/**
 * Defers attaching a retained synced editor until sync hydrates (online
 * `whenSynced()` or offline local storage open) so stale initial values do not
 * wipe retained undo history, while falling back immediately on a local edit.
 */
export const attachSyncedEditorHistory = ({
  coordinator,
  documentId,
  editor,
  syncEnabled,
}: Readonly<{
  coordinator: WorkspaceHistoryCoordinatorLike;
  documentId: string;
  editor: Editor;
  syncEnabled: boolean;
}>): (() => void) => {
  const hasLiveHistory = () => {
    const history = editor.plugin(HistoryPlugin);
    return (
      history.installed && (history.read.hasUndo() || history.read.hasRedo())
    );
  };
  const syncApi = syncEnabled
    ? (editor as Editor & { api: { sync?: WorkspaceSyncApiLike } }).api.sync
    : undefined;

  if (
    !syncApi ||
    !coordinator.getRetainedKeys().includes(documentId) ||
    hasLiveHistory()
  ) {
    return coordinator.attach(documentId, editor, { preserve: true });
  }

  let disposed = false;
  let detachCoordinator: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let unsubscribeCommit: (() => void) | null = null;
  let waitingSynced = false;

  const stopWatchers = () => {
    unsubscribeStatus?.();
    unsubscribeStatus = null;
    unsubscribeCommit?.();
    unsubscribeCommit = null;
  };

  const attachNow = () => {
    if (disposed || detachCoordinator) return;
    stopWatchers();
    detachCoordinator = coordinator.attach(documentId, editor, {
      preserve: true,
    });
  };

  const checkSync = () => {
    if (disposed || detachCoordinator) return;
    const { connection } = syncApi.status();
    if (connection === 'offline') {
      attachNow();
      return;
    }
    if (connection === 'connected' && !waitingSynced) {
      waitingSynced = true;
      syncApi.whenSynced().then(
        () => {
          waitingSynced = false;
          if (!disposed && syncApi.status().connection === 'connected') {
            attachNow();
          }
        },
        () => {
          waitingSynced = false;
          if (!disposed && syncApi.status().connection === 'offline') {
            attachNow();
          }
        }
      );
    }
  };

  unsubscribeCommit = editor.subscribeCommit((commit) => {
    if (
      !commit.tags.includes('history-skip') &&
      !commit.tags.includes('collaboration') &&
      !commit.tags.includes('collaboration-snapshot') &&
      hasLiveHistory()
    ) {
      attachNow();
    }
  });
  unsubscribeStatus = syncApi.subscribeStatus(checkSync);
  checkSync();

  return () => {
    disposed = true;
    stopWatchers();
    detachCoordinator?.();
    detachCoordinator = null;
  };
};

/** Type-erased history-effect replay handler created by `createDocumentHistoryEffectHandler`. */
export type DocumentHistoryEffectHandler = Readonly<{
  register: (editor: Editor, isReadOnly: () => boolean) => () => void;
}>;

/**
 * Wraps a typed `EditorEffect` replay callback with unified read-only gating
 * and `'applied' | 'skipped' | 'blocked'` mapping.
 */
export const createDocumentHistoryEffectHandler = <TStep>(
  effect: EditorEffectType<TStep, 'session'>,
  replay: (step: TStep) => Promise<DocumentReplayResult> | DocumentReplayResult
): DocumentHistoryEffectHandler => ({
  register: (editor, isReadOnly) => {
    const history = editor.plugin(HistoryPlugin);
    if (!history.installed) return () => {};

    return history.api.register(effect, {
      replay: async (step, { editor: replayEditor }) => {
        if (isReadOnly() || replayEditor.read.view.isReadOnly()) {
          return { reason: 'read-only', status: 'blocked' };
        }

        const outcome = await replay(step);

        if (outcome === 'applied') return { status: 'applied', value: step };
        if (outcome === 'skipped') {
          return { reason: 'not-found', status: 'skipped' };
        }
        return { reason: 'save-failed', status: 'blocked' };
      },
    });
  },
});

/**
 * Registers typed `HistoryPlugin` replay handlers created via
 * `createDocumentHistoryEffectHandler` with unified read-only gating.
 */
export const registerDocumentHistoryEffects = (
  editor: Editor,
  handlers: readonly DocumentHistoryEffectHandler[],
  options?: Readonly<{ isReadOnly?: () => boolean }>
): (() => void) => {
  const isReadOnly = options?.isReadOnly ?? (() => false);
  const unregisters = handlers.map((handler) =>
    handler.register(editor, isReadOnly)
  );

  return () => {
    for (const unregister of unregisters) unregister();
  };
};

/** Watches `editor.api.sync.whenSynced()` when connected and invokes `onCaughtUp` once while active. */
export const attachDocumentRoomCatchUp = ({
  connection,
  editor,
  onCaughtUp,
  roomCaughtUp,
}: Readonly<{
  connection: string | undefined;
  editor: Editor;
  onCaughtUp: () => void;
  roomCaughtUp: boolean;
}>): (() => void) => {
  const syncApi = (editor as Editor & { api: { sync?: WorkspaceSyncApiLike } })
    .api.sync;
  if (roomCaughtUp || connection !== 'connected' || !syncApi) {
    return () => {};
  }

  let active = true;

  syncApi.whenSynced().then(
    () => {
      if (active) onCaughtUp();
    },
    () => {}
  );

  return () => {
    active = false;
  };
};

/**
 * Keeps an authored-changes view intent synchronized with room access: forces
 * `'propose'` when room access is `'suggest'` and restores `'edit'` only if
 * this bridge previously forced `'propose'`.
 */
export const syncDocumentAuthoredAccess = ({
  access,
  forcedProposeRef,
  setIntent,
  syncEnabled,
}: Readonly<{
  access: string | undefined;
  forcedProposeRef: { current: boolean };
  setIntent: (intent: 'edit' | 'propose') => void;
  syncEnabled: boolean;
}>): void => {
  if (!syncEnabled) return;

  if (access === 'suggest') {
    forcedProposeRef.current = true;
    setIntent('propose');
  } else if (forcedProposeRef.current && access === 'edit') {
    forcedProposeRef.current = false;
    setIntent('edit');
  }
};

/** Returns `true` when unsent sync commits or any additional workspace unsaved checks are active. */
export const hasUnsavedDocumentChanges = ({
  checks = [],
  editor,
  syncEnabled,
}: Readonly<{
  checks?: ReadonlyArray<() => boolean>;
  editor: Editor;
  syncEnabled: boolean;
}>): boolean => {
  const syncApi = (editor as Editor & { api: { sync?: WorkspaceSyncApiLike } })
    .api.sync;
  if (syncEnabled && syncApi && syncApi.status().unsent > 0) {
    return true;
  }

  return checks.some((check) => check());
};

/** Input page shape for `buildDocumentBreadcrumbItems`. */
export type WorkspaceBreadcrumbPageLike = Readonly<{
  database?: unknown;
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  title?: string | null;
}>;

/** Normalized breadcrumb item returned by `buildDocumentBreadcrumbItems`. */
export type WorkspaceBreadcrumbItem = Readonly<{
  icon?: string | null;
  id: string;
  title: string;
}>;

/** Builds normalized ancestor + current-page breadcrumb items with fallback titles. */
export const buildDocumentBreadcrumbItems = (
  ancestors: readonly WorkspaceBreadcrumbPageLike[] | undefined,
  page: WorkspaceBreadcrumbPageLike | undefined,
  options?: Readonly<{ databaseLabel?: string; untitledLabel?: string }>
): readonly WorkspaceBreadcrumbItem[] => {
  if (!page) return [];
  const databaseLabel = options?.databaseLabel ?? 'New database';
  const untitledLabel = options?.untitledLabel ?? 'Untitled';

  return [...(ancestors ?? []), page].map(
    ({ database, icon, id, isDatabase, title }) => ({
      icon,
      id,
      title:
        title?.trim() ||
        (isDatabase || Boolean(database) ? databaseLabel : untitledLabel),
    })
  );
};

/** Filters workspace link-suggestion items by case-insensitive title match and caps the result count. */
export const filterDocumentLinkSuggestions = <T extends { title: string }>(
  items: readonly T[],
  query: string,
  limit = 8
): readonly T[] => {
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? items.filter((item) => item.title.toLowerCase().includes(needle))
    : items;

  return matches.slice(0, limit);
};
