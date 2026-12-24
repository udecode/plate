import type { Editor } from '../core/editor-types';
import {
  createPortToken,
  type PortToken,
  SyncApiPort as CoreSyncApiPort,
  SyncApiResolverPort as CoreSyncApiResolverPort,
} from '../core/ports';
import type {
  SyncApi,
  SyncKeptAction,
  SyncKeptItem,
  SyncRemoteCursor,
  SyncRoomEvent,
  SyncStatus,
} from './compat-contracts';
import type { PersistedClientSyncState } from './index';
import type { LocalSyncApi } from './local/contracts';
import type { WireEnvelopeV4 } from './wire';

/** Internal editor port token exposing the local-sync API. */
export const LOCAL_SYNC_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<LocalSyncApi>('LocalSyncInternalPort');

/** Combined sync controller/react API surface resolved per editor or view. */
export type ResolvedSyncApi = SyncApi & {
  readonly getCommittedLog?: () => readonly WireEnvelopeV4[];
  readonly getPendingOutbound?: () => readonly WireEnvelopeV4[];
  readonly getPersistedState?: () => PersistedClientSyncState | null;
};

/** Typed editor port token exposing the installed `SyncPlugin` controller. */
export const SyncApiPort = CoreSyncApiPort as PortToken<ResolvedSyncApi>;

/** Typed editor port token resolving a view-aware `SyncApi` when `SyncReactPlugin` is active. */
export const SyncApiResolverPort = CoreSyncApiResolverPort as PortToken<
  (editor: Editor) => ResolvedSyncApi | null
>;

const resolveSyncPort = (editor: Editor): ResolvedSyncApi | undefined =>
  editor.getPort?.(SyncApiResolverPort)?.(editor) ??
  editor.getPort?.(SyncApiPort) ??
  undefined;

const requireSyncPort = (editor: Editor): ResolvedSyncApi => {
  const port = resolveSyncPort(editor);
  if (!port) {
    throw new Error(
      'SyncPlugin is not installed on this editor. Add SyncPlugin to plugins/extensions first.'
    );
  }
  return port;
};

const requireLocalSyncPort = (editor: Editor): LocalSyncApi => {
  const port = editor.getPort(LOCAL_SYNC_INTERNAL_PORT);
  if (!port) {
    throw new Error(
      'LocalSyncPlugin is not installed on this editor. Add LocalSyncPlugin to plugins/extensions first.'
    );
  }
  return port;
};

/** Returns true when `SyncPlugin` is installed on `editor`. */
export const hasSync = (editor: Editor): boolean =>
  Boolean(resolveSyncPort(editor));

/** Returns true when `LocalSyncPlugin` is installed on `editor`. */
export const hasLocalSync = (editor: Editor): boolean =>
  Boolean(editor.getPort(LOCAL_SYNC_INTERNAL_PORT));

/** Returns the current sync status snapshot for `editor`. */
export const syncStatus = (editor: Editor): SyncStatus =>
  requireSyncPort(editor).status();

/** Resolves when all pending outbound sync changes for `editor` have settled. */
export const syncWhenSynced = (editor: Editor): Promise<void> =>
  requireSyncPort(editor).whenSynced();

/** Toggles online connectivity on `editor`'s sync controller. */
export const syncSetOnline = (editor: Editor, online: boolean): void => {
  requireSyncPort(editor).setOnline(online);
};

/** Returns currently kept offline/conflicted sync items for `editor`. */
export const syncKept = (editor: Editor): readonly SyncKeptItem[] =>
  requireSyncPort(editor).kept();

/** Applies or discards a kept sync item on `editor`. */
export const syncDecide = (
  editor: Editor,
  itemId: string,
  action: SyncKeptAction
): ReturnType<SyncApi['decide']> =>
  requireSyncPort(editor).decide(itemId, action);

/** Resolves a kept sync item by id on `editor`. */
export const syncResolveKept = (
  editor: Editor,
  itemId: string,
  action: SyncKeptAction
): boolean => requireSyncPort(editor).resolveKept?.(itemId, action) ?? false;

/** Triggers sync recovery on `editor`. */
export const syncRecover = (editor: Editor): ReturnType<SyncApi['recover']> =>
  requireSyncPort(editor).recover();

/** Restarts `editor`'s active sync transport. */
export const syncRestart = (editor: Editor): void => {
  requireSyncPort(editor).restart();
};

/** Disconnects `editor`'s active sync transport. */
export const syncDisconnect = (editor: Editor): void => {
  requireSyncPort(editor).disconnect?.();
};

/** Returns remote collaborator cursors tracked on `editor`. */
export const syncRemoteCursors = (
  editor: Editor
): readonly SyncRemoteCursor[] => requireSyncPort(editor).remoteCursors();

/** Looks up a single remote collaborator cursor by peer id on `editor`. */
export const syncRemoteCursor = (
  editor: Editor,
  peerId: string
): SyncRemoteCursor | null =>
  requireSyncPort(editor).remoteCursor(peerId) ?? null;

/** Subscribes to sync room events on `editor`. */
export const syncSubscribeEvent = (
  editor: Editor,
  listener: (event: SyncRoomEvent) => void
): (() => void) => requireSyncPort(editor).subscribeEvent(listener);

/** Subscribes to sync status updates on `editor`. */
export const syncSubscribeStatus = (
  editor: Editor,
  listener: () => void
): (() => void) => requireSyncPort(editor).subscribeStatus(listener);

/** Sets presence metadata published on `editor`'s sync channel. */
export const syncSetPresenceMeta = (
  editor: Editor,
  meta: Parameters<NonNullable<SyncApi['setPresenceMeta']>>[0]
): void => {
  requireSyncPort(editor).setPresenceMeta?.(meta);
};

/** Subscribes to kept-item changes on `editor`'s sync channel. */
export const syncSubscribeKept = (
  editor: Editor,
  listener: () => void
): (() => void) =>
  requireSyncPort(editor).subscribeKept?.(listener) ?? (() => {});

/** Returns kept items from `editor`'s sync controller. */
export const syncGetKeptItems = (editor: Editor): readonly SyncKeptItem[] =>
  requireSyncPort(editor).getKeptItems?.() ?? requireSyncPort(editor).kept();

/** Returns the committed sync envelope log for `editor`. */
export const syncGetCommittedLog = (
  editor: Editor
): readonly WireEnvelopeV4[] =>
  requireSyncPort(editor).getCommittedLog?.() ?? [];

/** Returns pending outbound sync envelopes for `editor`. */
export const syncGetPendingOutbound = (
  editor: Editor
): readonly WireEnvelopeV4[] =>
  requireSyncPort(editor).getPendingOutbound?.() ?? [];

/** Returns the persisted sync state snapshot for `editor`. */
export const syncGetPersistedState = (
  editor: Editor
): PersistedClientSyncState | null =>
  requireSyncPort(editor).getPersistedState?.() ?? null;

/** Resolves when `editor`'s local sync store is ready. */
export const localSyncWhenReady = (editor: Editor): Promise<void> =>
  requireLocalSyncPort(editor).whenReady();

/** Returns the current local sync status snapshot for `editor`. */
export const localSyncStatus = (
  editor: Editor
): ReturnType<LocalSyncApi['status']> => requireLocalSyncPort(editor).status();

/** Flushes pending local sync writes on `editor`. */
export const localSyncFlush = (editor: Editor): Promise<void> =>
  requireLocalSyncPort(editor).flush();

/** Compacts local sync oplog storage on `editor`. */
export const localSyncCompact = (
  editor: Editor,
  options?: Parameters<LocalSyncApi['compact']>[0]
): ReturnType<LocalSyncApi['compact']> =>
  requireLocalSyncPort(editor).compact(options);

/** Returns unresolved local sync conflicts on `editor`. */
export const localSyncConflicts = (
  editor: Editor
): ReturnType<LocalSyncApi['conflicts']> =>
  requireLocalSyncPort(editor).conflicts();

/** Exports local sync oplog updates or a snapshot from `editor`. */
export const localSyncExport = (
  editor: Editor,
  mode: Parameters<LocalSyncApi['export']>[0]
): ReturnType<LocalSyncApi['export']> =>
  requireLocalSyncPort(editor).export(mode);

/** Returns the causal frontiers of `editor`'s local sync oplog. */
export const localSyncFrontiers = (
  editor: Editor
): ReturnType<LocalSyncApi['frontiers']> =>
  requireLocalSyncPort(editor).frontiers();

/** Imports a batch of local sync payloads into `editor`. */
export const localSyncImportBatch = (
  editor: Editor,
  payloads: Parameters<LocalSyncApi['importBatch']>[0],
  options?: Parameters<LocalSyncApi['importBatch']>[1]
): ReturnType<LocalSyncApi['importBatch']> =>
  requireLocalSyncPort(editor).importBatch(payloads, options);

/** Returns lagging writers observed by `editor`'s local sync oplog. */
export const localSyncLaggingWriters = (
  editor: Editor
): ReturnType<LocalSyncApi['laggingWriters']> =>
  requireLocalSyncPort(editor).laggingWriters();

/** Merges key epochs on `editor`'s local sync oplog. */
export const localSyncMergeEpochs = (
  editor: Editor,
  options?: Parameters<LocalSyncApi['mergeEpochs']>[0]
): ReturnType<LocalSyncApi['mergeEpochs']> =>
  requireLocalSyncPort(editor).mergeEpochs(options);

/** Resolves recorded local sync conflicts on `editor`. */
export const localSyncResolveConflicts = (
  editor: Editor,
  resolutions: Parameters<LocalSyncApi['resolveConflicts']>[0]
): ReturnType<LocalSyncApi['resolveConflicts']> =>
  requireLocalSyncPort(editor).resolveConflicts(resolutions);

/** Rotates the active key epoch on `editor`'s local sync oplog. */
export const localSyncRotateEpoch = (
  editor: Editor,
  record: Parameters<LocalSyncApi['rotateEpoch']>[0]
): ReturnType<LocalSyncApi['rotateEpoch']> =>
  requireLocalSyncPort(editor).rotateEpoch(record);

/** Returns unreadable envelopes recorded by `editor`'s local sync oplog. */
export const localSyncUnreadable = (
  editor: Editor
): ReturnType<LocalSyncApi['unreadable']> =>
  requireLocalSyncPort(editor).unreadable();

/** Returns the current local sync version vector for `editor`. */
export const localSyncVersionVector = (
  editor: Editor
): ReturnType<LocalSyncApi['versionVector']> =>
  requireLocalSyncPort(editor).versionVector();

/** Subscribes to local sync updates on `editor`. */
export const localSyncSubscribe = (
  editor: Editor,
  listener: () => void
): (() => void) => requireLocalSyncPort(editor).subscribe(listener);
