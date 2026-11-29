import {
  readAuthoredView,
  resolveAuthoredAuthor,
} from '../core/authored-runtime';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { notifyObservers } from '../core/lifecycle-error';
import { definePlugin } from '../core/plugin';
import {
  notifyEditorAdmissionChange,
  registerEditorAdmissionCheck,
} from '../core/public-state';
import { EditorRefusalError } from '../core/refusal';
import { bindSharedRoom } from '../core/shared-room';
import { refuseWritePolicy } from '../core/view-presentation';
import { isProposeOnlyView } from '../editor-runtime-view';
import type { AnyEditor } from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import {
  consumeReopenWriter,
  getSyncPersistenceDrivers,
  rememberReopenWriter,
  resolveSyncPersistence,
  type SyncPersistenceMode,
} from './client/browser';
import {
  openSyncClient,
  type SyncClient,
  type SyncKeptItem,
  SyncOpenCancelledError,
} from './client/client';
import type { SyncRemoteCursor } from './client/presence';
import {
  refused,
  type SyncKeptAction,
  type SyncKeptResult,
} from './client/recovery';
import type { SyncTransport } from './wire/transport';

/** Connection phase of a live sync session. */
export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'stalled';

/** Public status snapshot of a sync session. */
export type SyncStatus = Readonly<{
  connection: SyncConnectionState;
  saveFailed: boolean;
  unsent: number;
  version: number | null;
}>;

/** Options for the headless `sync()` plugin. */
export type SyncPluginOptions = Readonly<{
  /** Actor identity for this session (or lazy resolver called at activation). */
  actor?: string | ((editor: AnyEditor) => string);
  /** Optional delegated actors this session may propose on behalf of. */
  delegatedActors?: readonly string[];
  /** Outbox persistence mode. Defaults to `'indexeddb'` in browsers and `'memory'` elsewhere. */
  persistence?: SyncPersistenceMode;
  /** Room identifier shared with the sync server. */
  room: string;
  /** Transport connecting this editor to the sync server. */
  transport: SyncTransport;
}>;

/** Public 9-method sync API mounted at `editor.api.sync`. */
export type SyncApi = Readonly<{
  /** Resolves a kept conflict card by opaque `id` (`'apply'` or `'discard'`). */
  decide: (id: string, action: SyncKeptAction) => Promise<SyncKeptResult>;
  /** Returns all kept conflict items waiting for user review. */
  kept: () => readonly SyncKeptItem[];
  /** Returns the projected remote cursor for `peer`, or `null` if absent. */
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  /** Returns all active remote cursors projected onto the current document. */
  remoteCursors: () => readonly SyncRemoteCursor[];
  /** Switches this sync client offline (`false`) or online (`true`). */
  setOnline: (online: boolean) => void;
  /** Returns the current connection and outbox status snapshot. */
  status: () => SyncStatus;
  /** Subscribes to changes in the kept conflict list. */
  subscribeKept: (listener: () => void) => () => void;
  /** Subscribes to changes in any remote collaborator cursor. */
  subscribeRemoteCursors: (listener: () => void) => () => void;
  /** Subscribes to changes in the sync status snapshot. */
  subscribeStatus: (listener: () => void) => () => void;
}>;

/** @internal */
export type SyncController = Readonly<{
  decide: (
    id: string,
    action: SyncKeptAction,
    view: AnyEditor
  ) => Promise<SyncKeptResult>;
  kept: () => readonly SyncKeptItem[];
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  remoteCursorIds: () => readonly string[];
  remoteCursors: () => readonly SyncRemoteCursor[];
  setOnline: (online: boolean, view: AnyEditor) => void;
  status: () => SyncStatus;
  subscribeKept: (listener: () => void) => () => void;
  subscribeRemoteCursor: (peer: string, listener: () => void) => () => void;
  subscribeRemoteCursorIds: (listener: () => void) => () => void;
  subscribeRemoteCursors: (listener: () => void) => () => void;
  subscribeStatus: (listener: () => void) => () => void;
}>;

const ACTIVE_CONTROLLERS = new WeakMap<object, SyncController>();

/** @internal */
export const getActiveSyncController = (
  editor: object
): SyncController | undefined =>
  ACTIVE_CONTROLLERS.get(getEditorRuntimeOwner(editor as AnyEditor));

const EMPTY_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
const EMPTY_CURSORS: readonly SyncRemoteCursor[] = Object.freeze([]);
const EMPTY_IDS: readonly string[] = Object.freeze([]);

const INITIAL_STATUS: SyncStatus = Object.freeze({
  connection: 'connecting',
  saveFailed: false,
  unsent: 0,
  version: null,
});

const statusOfClient = (client: SyncClient): SyncStatus => {
  const s = client.state();
  const connection: SyncConnectionState = s.offline
    ? 'offline'
    : s.stalled || s.stopped !== null
      ? 'stalled'
      : s.joined
        ? 'connected'
        : 'connecting';

  return Object.freeze({
    connection,
    saveFailed: s.saveFailed,
    unsent: s.unsent,
    version: s.version,
  });
};

const sameStatus = (left: SyncStatus, right: SyncStatus): boolean =>
  left.connection === right.connection &&
  left.saveFailed === right.saveFailed &&
  left.unsent === right.unsent &&
  left.version === right.version;

const sameKeptList = (
  left: readonly SyncKeptItem[],
  right: readonly SyncKeptItem[]
): boolean =>
  left.length === right.length &&
  left.every(
    (item, index) =>
      item.id === right[index]?.id &&
      item.preview === right[index]?.preview &&
      item.reason.kind === right[index]?.reason.kind
  );

const assertCanMutateSync = (view: AnyEditor, operation: string): void => {
  if (isProposeOnlyView(view)) {
    refuseWritePolicy(operation);
  }

  const authoredView = readAuthoredView(view);

  if (
    authoredView !== undefined &&
    'intent' in authoredView &&
    authoredView.intent === 'propose'
  ) {
    throw new Error(`Cannot call ${operation} on a view in Suggesting mode.`);
  }
};

const resolveActor = (
  editor: AnyEditor,
  actor?: string | ((editor: AnyEditor) => string)
): string => {
  if (typeof actor === 'function') {
    const resolved = actor(editor);

    if (typeof resolved === 'string' && resolved.length > 0) return resolved;
  } else if (typeof actor === 'string' && actor.length > 0) {
    return actor;
  }

  return resolveAuthoredAuthor(editor) ?? 'anonymous';
};

/**
 * Headless plugin that connects an editor to a collaborative v4 sync
 * room with durable outbox persistence, kept-conflict recovery, IME-safe
 * remote landing, and ephemeral remote cursor presence.
 */
export const sync = (options: SyncPluginOptions) => {
  const controllers = new WeakMap<object, SyncController>();
  const boundSchemas = new WeakMap<object, EditorSchemaIdentity>();

  const requireController = (editor: AnyEditor): SyncController => {
    const controller = controllers.get(getEditorRuntimeOwner(editor));

    if (!controller) {
      throw new Error('Sync plugin is not active on this editor.');
    }

    return controller;
  };

  return definePlugin('sync', {
    activate: ({ acquire, editor, onCleanup }) => {
      const owner = getEditorRuntimeOwner(editor);
      // Bind shared-room ownership synchronously at activation before async claim.
      const unbindRoom = bindSharedRoom(editor);

      let client: SyncClient | null = null;
      let desiredOnline: boolean | null = null;
      let cachedStatus: SyncStatus = INITIAL_STATUS;
      let cachedKept: readonly SyncKeptItem[] = EMPTY_KEPT;

      const statusListeners = new Set<() => void>();
      const keptListeners = new Set<() => void>();
      const cursorListeners = new Set<() => void>();
      const cursorIdListeners = new Set<() => void>();
      const perPeerListeners = new Map<string, Set<() => void>>();

      let stopClientSub: (() => void) | null = null;
      let stopCursorsSub: (() => void) | null = null;
      let stopCursorIdsSub: (() => void) | null = null;
      const stopPerPeerSubs = new Map<string, () => void>();

      const notify = (set: ReadonlySet<() => void>) => {
        notifyObservers(editor, set, 'snapshot-listener', (listener) => {
          listener();
        });
      };

      const syncSnapshots = () => {
        if (!client) return;

        const nextStatus = statusOfClient(client);

        if (!sameStatus(cachedStatus, nextStatus)) {
          cachedStatus = nextStatus;
          notify(statusListeners);
        }

        const nextKept = client.keptItems();

        if (!sameKeptList(cachedKept, nextKept)) {
          cachedKept =
            nextKept.length === 0 ? EMPTY_KEPT : Object.freeze(nextKept);
          notify(keptListeners);
        }
      };

      const attachPeerSub = (peer: string) => {
        if (!client || stopPerPeerSubs.has(peer)) return;
        const stop = client.subscribeRemoteCursor(peer, () => {
          const set = perPeerListeners.get(peer);

          if (set) notify(set);
        });

        stopPerPeerSubs.set(peer, stop);
      };

      const controller: SyncController = {
        decide: (id, action, view) => {
          assertCanMutateSync(view, 'sync.decide');
          if (!client) return Promise.resolve(refused('stopped'));

          return client.decideById(id, action, view);
        },
        kept: () => cachedKept,
        remoteCursor: (peer) => client?.remoteCursor(peer) ?? null,
        remoteCursorIds: () => client?.remoteCursorIds() ?? EMPTY_IDS,
        remoteCursors: () => client?.remoteCursors() ?? EMPTY_CURSORS,
        setOnline: (online, view) => {
          assertCanMutateSync(view, 'sync.setOnline');
          desiredOnline = online;
          if (!client) {
            const nextStatus: SyncStatus = Object.freeze({
              ...cachedStatus,
              connection: online ? 'connecting' : 'offline',
            });

            if (!sameStatus(cachedStatus, nextStatus)) {
              cachedStatus = nextStatus;
              notify(statusListeners);
            }

            return;
          }
          client.setOnline(online);
          syncSnapshots();
        },
        status: () => cachedStatus,
        subscribeKept: (listener) => {
          keptListeners.add(listener);

          return () => {
            keptListeners.delete(listener);
          };
        },
        subscribeRemoteCursor: (peer, listener) => {
          let set = perPeerListeners.get(peer);

          if (!set) {
            set = new Set();
            perPeerListeners.set(peer, set);
          }
          set.add(listener);
          attachPeerSub(peer);

          return () => {
            set?.delete(listener);
            if (set && set.size === 0) {
              perPeerListeners.delete(peer);
              stopPerPeerSubs.get(peer)?.();
              stopPerPeerSubs.delete(peer);
            }
          };
        },
        subscribeRemoteCursorIds: (listener) => {
          cursorIdListeners.add(listener);

          return () => {
            cursorIdListeners.delete(listener);
          };
        },
        subscribeRemoteCursors: (listener) => {
          cursorListeners.add(listener);

          return () => {
            cursorListeners.delete(listener);
          };
        },
        subscribeStatus: (listener) => {
          statusListeners.add(listener);

          return () => {
            statusListeners.delete(listener);
          };
        },
      };

      controllers.set(owner, controller);
      ACTIVE_CONTROLLERS.set(owner, controller);
      boundSchemas.set(owner, editor.read.schema.identity());

      // Block user writes while dormant or while the async outbox claim is
      // opening so pre-claim edits never bypass the outbox or get silently
      // overwritten by the room snapshot. Only openSyncClient's own internal
      // restore callback may write while opening is true.
      let opening = true;
      let restoringOutbox = false;
      let pendingOpen: Promise<void> = Promise.resolve();
      const setOpening = (next: boolean) => {
        if (opening === next) return;
        opening = next;
        notifyEditorAdmissionChange(owner);
      };
      const unregisterOpeningCheck = registerEditorAdmissionCheck(
        editor,
        ({ change }) => {
          if (opening && !change.empty && !restoringOutbox) {
            throw new EditorRefusalError(
              { reason: 'sync-opening' },
              'Sync session is still opening; wait for initialization before editing.'
            );
          }
        }
      );

      // Acquire transport & outbox only when the editor becomes live so React
      // StrictMode/Suspense throwaway renders and dormant Activity trees never
      // open spurious connections or claim outbox locks.
      acquire(() => {
        let released = false;
        setOpening(true);

        const actor = resolveActor(editor, options.actor);
        const persistence = resolveSyncPersistence(options.persistence);
        const { locks, store } = getSyncPersistenceDrivers(
          persistence,
          `${options.room}:${actor}`
        );
        const reopen = consumeReopenWriter(options.room, actor);

        const previousOpen = pendingOpen;
        const currentOpen = previousOpen
          .catch(() => {})
          .then(() => {
            if (released) throw new SyncOpenCancelledError();

            return openSyncClient({
              actor,
              delegatedActors: options.delegatedActors,
              editor,
              initialOnline: () => desiredOnline ?? true,
              isCancelled: () => released,
              locks,
              onReady: () => {
                if (!released) setOpening(false);
              },
              reopen,
              room: options.room,
              runRestore: (fn) => {
                if (released) throw new SyncOpenCancelledError();
                restoringOutbox = true;
                try {
                  return fn();
                } finally {
                  restoringOutbox = false;
                }
              },
              store,
              transport: options.transport,
            });
          })
          .then((openedClient) => {
            if (released) {
              openedClient.destroy();

              return;
            }

            client = openedClient;
            setOpening(false);

            stopClientSub = openedClient.subscribe(syncSnapshots);
            stopCursorsSub = openedClient.subscribeRemoteCursors(() => {
              notify(cursorListeners);
            });
            stopCursorIdsSub = openedClient.subscribeRemoteCursorIds(() => {
              notify(cursorIdListeners);
            });
            for (const peer of perPeerListeners.keys()) {
              attachPeerSub(peer);
            }

            if (desiredOnline !== null) {
              openedClient.setOnline(desiredOnline);
            }
            syncSnapshots();
            notify(cursorListeners);
            notify(cursorIdListeners);
            for (const set of perPeerListeners.values()) notify(set);
          })
          .catch((error: unknown) => {
            if (released || error instanceof SyncOpenCancelledError) return;
            setOpening(false);
            cachedStatus = Object.freeze({
              ...cachedStatus,
              connection: 'offline',
              saveFailed: true,
            });
            notify(statusListeners);
          });

        pendingOpen = currentOpen;

        return () => {
          released = true;
          setOpening(true);
          stopClientSub?.();
          stopClientSub = null;
          stopCursorsSub?.();
          stopCursorsSub = null;
          stopCursorIdsSub?.();
          stopCursorIdsSub = null;
          notifyObservers(
            editor,
            new Set(stopPerPeerSubs.values()),
            'snapshot-listener',
            (stop) => {
              stop();
            }
          );
          stopPerPeerSubs.clear();
          if (client) {
            rememberReopenWriter(options.room, actor, client.state().writer);
            client.destroy();
            client = null;
          }
          if (!sameStatus(cachedStatus, INITIAL_STATUS)) {
            cachedStatus = INITIAL_STATUS;
            notify(statusListeners);
          }
          if (cachedKept.length > 0) {
            cachedKept = EMPTY_KEPT;
            notify(keptListeners);
          }
          notify(cursorListeners);
          notify(cursorIdListeners);
          for (const set of perPeerListeners.values()) notify(set);
        };
      });

      onCleanup(() => {
        setOpening(false);
        unregisterOpeningCheck();
        controllers.delete(owner);
        boundSchemas.delete(owner);
        if (ACTIVE_CONTROLLERS.get(owner) === controller) {
          ACTIVE_CONTROLLERS.delete(owner);
        }
        unbindRoom();
      });
    },
    api: ({ editor }): SyncApi => ({
      decide: (id, action) =>
        requireController(editor).decide(id, action, editor),
      kept: () => requireController(editor).kept(),
      remoteCursor: (peer) => requireController(editor).remoteCursor(peer),
      remoteCursors: () => requireController(editor).remoteCursors(),
      setOnline: (online) =>
        requireController(editor).setOnline(online, editor),
      status: () => requireController(editor).status(),
      subscribeKept: (listener) =>
        requireController(editor).subscribeKept(listener),
      subscribeRemoteCursors: (listener) =>
        requireController(editor).subscribeRemoteCursors(listener),
      subscribeStatus: (listener) =>
        requireController(editor).subscribeStatus(listener),
    }),
    validate: ({ editor, schema }) => {
      const bound = boundSchemas.get(getEditorRuntimeOwner(editor));

      if (!bound) return;

      const next = schema.identity();
      const sameIdentity =
        bound.kind === next.kind &&
        bound.fingerprint === next.fingerprint &&
        (bound.kind === 'derived' ||
          (next.kind === 'named' &&
            bound.id === next.id &&
            bound.version === next.version));

      if (!sameIdentity) {
        const format = (id: EditorSchemaIdentity) =>
          id.kind === 'named'
            ? `${id.id}@${id.version}`
            : `derived(${id.fingerprint})`;

        throw new Error(
          `Cannot reconfigure the editor schema while connected to a sync room (local ${format(next)}, room ${format(bound)}).`
        );
      }
    },
  });
};

export type SyncPlugin = ReturnType<typeof sync>;
