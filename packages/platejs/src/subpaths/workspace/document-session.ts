import { HistoryReplayPort } from '../../core';
import { canRedo, canUndo, historyRegister } from '../../core/queries/editor';
import { type Editor, type EditorEffectType, HistoryPlugin } from '../root';
import type { DocumentReplayResult } from './document-mutations';

/** Minimal sync status snapshot consumed by workspace session controllers. */
export type WorkspaceSyncStatusLike = Readonly<{
  access?: string;
  connection: string;
  stoppedReason?: string;
  unsent: number;
}>;

/** Minimal sync API surface passed explicitly to workspace history and catch-up helpers. */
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

/**
 * Defers attaching a retained synced editor until sync hydrates (online
 * `whenSynced()` or offline local storage open) so stale initial values do not
 * wipe retained undo history, while falling back immediately on a local edit.
 */
export const attachSyncedEditorHistory = ({
  coordinator,
  documentId,
  editor,
  sync,
}: Readonly<{
  coordinator: WorkspaceHistoryCoordinatorLike;
  documentId: string;
  editor: Editor;
  sync?: WorkspaceSyncApiLike;
}>): (() => void) => {
  const hasLiveHistory = () => {
    const history = editor.plugin(HistoryPlugin);
    return history.installed && (canUndo(editor) || canRedo(editor));
  };

  if (
    !sync ||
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
    const { connection } = sync.status();
    if (connection === 'offline') {
      attachNow();
      return;
    }
    if (connection === 'connected' && !waitingSynced) {
      waitingSynced = true;
      sync.whenSynced().then(
        () => {
          waitingSynced = false;
          if (!disposed && sync.status().connection === 'connected') {
            attachNow();
          }
        },
        () => {
          waitingSynced = false;
          if (!disposed && sync.status().connection === 'offline') {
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
  unsubscribeStatus = sync.subscribeStatus(checkSync);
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
  key: string;
  register: (
    editor: Editor,
    isReadOnly: () => boolean,
    getLatest?: () => DocumentHistoryEffectHandler | undefined
  ) => () => void;
  replayStep: (
    step: unknown
  ) => Promise<DocumentReplayResult> | DocumentReplayResult;
}>;

/**
 * Wraps a typed `EditorEffectType` replay callback with unified read-only gating
 * and `'applied' | 'skipped' | 'blocked'` mapping.
 */
export const createDocumentHistoryEffectHandler = <TStep>(
  effect: EditorEffectType<TStep, 'session'>,
  replay: (step: TStep) => Promise<DocumentReplayResult> | DocumentReplayResult
): DocumentHistoryEffectHandler => ({
  key: effect.key,
  register: (editor, isReadOnly, getLatest) => {
    const history = editor.plugin(HistoryPlugin);
    if (!history.installed) return () => {};
    const port = editor.getPort(HistoryReplayPort);
    if (
      !port ||
      !('register' in port) ||
      typeof (port as { readonly register?: unknown }).register !== 'function'
    ) {
      throw new Error(
        'Document history effect replay requires CollabHistoryPlugin or SyncPlugin.'
      );
    }

    return historyRegister(editor, effect, {
      replay: async (step, { editor: replayEditor }) => {
        if (isReadOnly() || replayEditor.state.readOnly) {
          return { reason: 'read-only', status: 'blocked' };
        }

        const latest = getLatest?.();
        const outcome = latest
          ? await latest.replayStep(step)
          : await replay(step);

        if (outcome === 'applied') return { status: 'applied', value: step };
        if (outcome === 'skipped') {
          return { reason: 'not-found', status: 'skipped' };
        }
        return { reason: 'save-failed', status: 'blocked' };
      },
    });
  },
  replayStep: (step) => replay(step as TStep),
});

/**
 * Registers typed `HistoryPlugin` replay handlers created via
 * `createDocumentHistoryEffectHandler` with unified read-only gating.
 */
export const registerDocumentHistoryEffects = (
  editor: Editor,
  handlers: readonly DocumentHistoryEffectHandler[],
  options?: Readonly<{
    getHandlers?: () => readonly DocumentHistoryEffectHandler[];
    isReadOnly?: () => boolean;
  }>
): (() => void) => {
  const isReadOnly = options?.isReadOnly ?? (() => false);
  const unregisters = handlers.map((handler, index) =>
    handler.register(
      editor,
      isReadOnly,
      options?.getHandlers ? () => options.getHandlers?.()[index] : undefined
    )
  );

  return () => {
    for (const unregister of unregisters) unregister();
  };
};

/** Watches `sync.whenSynced()` when connected and invokes `onCaughtUp` once while active. */
export const attachDocumentRoomCatchUp = ({
  connection,
  onCaughtUp,
  roomCaughtUp,
  sync,
}: Readonly<{
  connection: string | undefined;
  onCaughtUp: () => void;
  roomCaughtUp: boolean;
  sync?: WorkspaceSyncApiLike;
}>): (() => void) => {
  if (roomCaughtUp || connection !== 'connected' || !sync) {
    return () => {};
  }

  let active = true;

  sync.whenSynced().then(
    () => {
      if (active) onCaughtUp();
    },
    () => {}
  );

  return () => {
    active = false;
  };
};

/** Returns `true` when unsent sync commits or any additional workspace unsaved checks are active. */
export const hasUnsavedDocumentChanges = ({
  checks = [],
  sync,
  syncEnabled,
}: Readonly<{
  checks?: ReadonlyArray<() => boolean>;
  sync?: WorkspaceSyncApiLike;
  syncEnabled: boolean;
}>): boolean => {
  if (syncEnabled && sync && sync.status().unsent > 0) {
    return true;
  }

  return checks.some((check) => check());
};
