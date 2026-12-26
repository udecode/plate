import type { Editor } from '../core/editor-types';
import {
  type PortToken,
  SyncApiPort as CoreSyncApiPort,
  SyncApiResolverPort as CoreSyncApiResolverPort,
} from '../core/ports';
import type { PersistedClientSyncState } from './client-types';
import type {
  SyncApi,
  SyncKeptAction,
  SyncKeptItem,
  SyncRemoteCursor,
  SyncRoomEvent,
  SyncStatus,
} from './compat-contracts';
import type { WireEnvelopeV4 } from './wire';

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

/** Returns true when `SyncPlugin` is installed on `editor`. */
export const hasSync = (editor: Editor): boolean =>
  Boolean(resolveSyncPort(editor));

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
