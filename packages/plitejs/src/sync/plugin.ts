import {
  isAuthoredPreview,
  registerSyncAccessReader,
  resolveAuthoredAuthor,
  type SyncAccess,
} from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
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
import { getDefaultSyncCache } from './client/cache';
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
import type { SyncStop } from './client/writer';
import { readPresenceMeta, type SyncPresenceMeta } from './wire/presence';
import type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
import type { SyncTransport } from './wire/transport';

/** Connection lifecycle phase of a sync session. */
export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'opening'
  | 'stopped';

/** Terminal stop reason reported when `SyncStatus.connection === 'stopped'`. */
export type SyncStoppedReason =
  | 'ahead'
  | 'auth'
  | 'epoch'
  | 'invalid'
  | 'open-failed'
  | 'protocol'
  | 'room'
  | 'schema'
  | 'size';

/** Point-in-time connection, access, and local outbox state. */
export type SyncStatus = Readonly<{
  /** Set by the last welcome or grant update, or restored from the cache. */
  access?: SyncAccess;
  /** True when IndexedDB persistence failed and memory fallback is active. */
  saveFailed: boolean;
  /** True when an in-flight batch went unanswered and has not yet settled. */
  stalled: boolean;
  /** Unconfirmed local batches across this session's own and adopted outboxes. */
  unsent: number;
  /** Latest server-confirmed room version known locally, or `null`. */
  version: number | null;
}> &
  (
    | Readonly<{
        connection: Exclude<SyncConnectionState, 'stopped'>;
        stoppedReason?: undefined;
      }>
    | Readonly<{ connection: 'stopped'; stoppedReason: SyncStoppedReason }>
  );

/** Options for the headless `sync()` plugin. */
export type SyncPluginOptions = Readonly<{
  /** Actor identity for this session (or lazy resolver called at activation). */
  actor?: string | ((editor: AnyEditor) => string);
  /** Optional delegated actors this session may propose on behalf of. */
  delegatedActors?: readonly string[];
  /**
   * Optional integrity-checked server snapshot from `server.getDocument()` for
   * SSR hydration without a redundant cold snapshot download.
   */
  initial?: SyncDocumentSnapshot;
  /** Outbox persistence mode. Defaults to `'indexeddb'` in browsers and `'memory'` elsewhere. */
  persistence?: SyncPersistenceMode;
  /** Room identifier shared with the sync server. */
  room: string;
  /** Transport connecting this editor to the sync server. */
  transport: SyncTransport;
}>;

/** Public sync API mounted at `editor.api.sync`. */
export type SyncApi = Readonly<{
  /** Resolves a kept conflict card by opaque `id` (`'apply'` or `'discard'`). */
  decide: (id: string, action: SyncKeptAction) => Promise<SyncKeptResult>;
  /** Returns all kept conflict items waiting for user review. */
  kept: () => readonly SyncKeptItem[];
  /** Returns the projected remote cursor for `peer`, or `null` if absent. */
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  /** Returns all active remote cursors projected onto the current document. */
  remoteCursors: () => readonly SyncRemoteCursor[];
  /** Moves all unsent batches (`saved`, `sent`, `withheld`) to kept cards, clears stopped base state, and reconnects fresh. */
  resetOutbox: () => Promise<void>;
  /** Reconnects with a fresh token, or reruns a failed open. No-op on `'epoch'`/`'ahead'`/`'invalid'` stops. */
  restart: () => void;
  /** Switches this sync client offline (`false`) or online (`true`). */
  setOnline: (online: boolean) => void;
  /**
   * Advertises bounded ephemeral JSON metadata (`<= 256 B`) with this peer's
   * presence, or clears it with `null`. Throws `TypeError` on invalid or
   * oversized payloads and refuses read-only document, preview, or propose-only
   * views.
   */
  setPresenceMeta: (meta: SyncPresenceMeta | null) => void;
  /** Returns the current connection and outbox status snapshot. */
  status: () => SyncStatus;
  /**
   * Subscribes to one-way ephemeral server room events pushed via
   * `server.broadcast`. Best-effort; events may be missed across reconnects or
   * long IME compositions, and listeners should avoid mutating the editor while
   * IME composition is active.
   */
  subscribeEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  /** Subscribes to changes in the kept conflict list. */
  subscribeKept: (listener: () => void) => () => void;
  /** Subscribes to changes in any remote collaborator cursor. */
  subscribeRemoteCursors: (listener: () => void) => () => void;
  /** Subscribes to changes in the sync status snapshot. */
  subscribeStatus: (listener: () => void) => () => void;
  /** Resolves when connected, caught up, and `unsent === 0`. Rejects on stopped, offline, or destroy. */
  whenSynced: () => Promise<void>;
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
  resetOutbox: (view: AnyEditor) => Promise<void>;
  restart: (view: AnyEditor) => void;
  setOnline: (online: boolean, view: AnyEditor) => void;
  setPresenceMeta: (meta: SyncPresenceMeta | null, view: AnyEditor) => void;
  status: () => SyncStatus;
  subscribeEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  subscribeKept: (listener: () => void) => () => void;
  subscribeRemoteCursor: (peer: string, listener: () => void) => () => void;
  subscribeRemoteCursorIds: (listener: () => void) => () => void;
  subscribeRemoteCursors: (listener: () => void) => () => void;
  subscribeStatus: (listener: () => void) => () => void;
  whenSynced: () => Promise<void>;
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

/** @internal */
export const INITIAL_STATUS: SyncStatus = Object.freeze({
  connection: 'opening',
  saveFailed: false,
  stalled: false,
  unsent: 0,
  version: null,
});

const stoppedReasonOf = (stop: SyncStop): SyncStoppedReason => {
  if (stop.kind === 'join') {
    return stop.reason === 'unauthorized' ? 'auth' : stop.reason;
  }

  return stop.kind;
};

const statusOfClient = (client: SyncClient): SyncStatus => {
  const s = client.state();
  const base = {
    ...(s.access === undefined ? {} : { access: s.access }),
    saveFailed: s.saveFailed,
    stalled: s.stalled,
    unsent: s.unsent,
    version: s.version,
  };

  if (s.stopped !== null) {
    return Object.freeze({
      ...base,
      connection: 'stopped' as const,
      stoppedReason: stoppedReasonOf(s.stopped),
    });
  }

  const connection: Exclude<SyncConnectionState, 'stopped'> = s.offline
    ? 'offline'
    : s.joined
      ? 'connected'
      : 'connecting';

  return Object.freeze({
    ...base,
    connection,
  });
};

const sameStatus = (left: SyncStatus, right: SyncStatus): boolean =>
  left.connection === right.connection &&
  left.stoppedReason === right.stoppedReason &&
  left.access === right.access &&
  left.saveFailed === right.saveFailed &&
  left.stalled === right.stalled &&
  left.unsent === right.unsent &&
  left.version === right.version;

const sameKeptList = (
  left: readonly SyncKeptItem[],
  right: readonly SyncKeptItem[]
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

const assertCanMutateSync = (view: AnyEditor, operation: string): void => {
  if (isProposeOnlyView(view)) {
    refuseWritePolicy(operation);
  }
};

const assertCanPublishPresenceMeta = (
  view: AnyEditor,
  operation: string
): void => {
  if (
    isDocumentView(view) ||
    isAuthoredPreview(view) ||
    isProposeOnlyView(view)
  ) {
    refuseWritePolicy(operation);
  }
};

type AdmissionBlock = 'opening' | 'read' | 'stopped' | null;

const admissionBlockOf = (
  status: SyncStatus,
  opening: boolean
): AdmissionBlock => {
  if (opening || status.connection === 'opening') return 'opening';
  if (status.connection === 'stopped') return 'stopped';
  if (status.access === 'read') return 'read';

  return null;
};

const resolveActor = (
  editor: AnyEditor,
  actor?: string | ((editor: AnyEditor) => string)
): Readonly<{ actor: string; explicit: boolean }> => {
  if (typeof actor === 'function') {
    const resolved = actor(editor);

    if (typeof resolved === 'string' && resolved.length > 0) {
      return {
        actor: resolved,
        explicit: resolved !== 'anonymous' && resolved !== 'local',
      };
    }
  } else if (typeof actor === 'string' && actor.length > 0) {
    return {
      actor,
      explicit: actor !== 'anonymous' && actor !== 'local',
    };
  }

  const authored = resolveAuthoredAuthor(editor);

  if (authored && authored.length > 0) {
    return {
      actor: authored,
      explicit: authored !== 'anonymous' && authored !== 'local',
    };
  }

  return { actor: 'anonymous', explicit: false };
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
      let desiredPresenceMeta: SyncPresenceMeta | undefined;
      let cachedStatus: SyncStatus = INITIAL_STATUS;
      let cachedKept: readonly SyncKeptItem[] = EMPTY_KEPT;
      let opening = true;
      let ownWrites = 0;
      let lastBlock: AdmissionBlock = 'opening';
      let retryOpen: (() => void) | null = null;
      let pendingOpen: Promise<void> = Promise.resolve();

      const statusListeners = new Set<() => void>();
      const keptListeners = new Set<() => void>();
      const eventListeners = new Set<(event: SyncRoomEvent) => void>();
      const cursorListeners = new Set<() => void>();
      const cursorIdListeners = new Set<() => void>();
      const perPeerListeners = new Map<string, Set<() => void>>();
      const preOpenSyncWaiters = new Set<
        Readonly<{ reject: (error: Error) => void; resolve: () => void }>
      >();

      let stopClientSub: (() => void) | null = null;
      let stopEventSub: (() => void) | null = null;
      let stopCursorsSub: (() => void) | null = null;
      let stopCursorIdsSub: (() => void) | null = null;
      const stopPerPeerSubs = new Map<string, () => void>();

      const notify = (set: ReadonlySet<() => void>) => {
        notifyObservers(editor, set, 'snapshot-listener', (listener) => {
          listener();
        });
      };

      const rejectPreOpenWaiters = (error: Error) => {
        for (const waiter of [...preOpenSyncWaiters]) {
          preOpenSyncWaiters.delete(waiter);
          waiter.reject(error);
        }
      };

      const refreshAdmission = () => {
        const nextBlock = admissionBlockOf(cachedStatus, opening);

        if (nextBlock === lastBlock) return;
        lastBlock = nextBlock;
        notifyEditorAdmissionChange(owner);
      };

      const setOpening = (next: boolean) => {
        if (opening === next) return;
        opening = next;
        refreshAdmission();
      };

      const setStatus = (nextStatus: SyncStatus) => {
        const changed = !sameStatus(cachedStatus, nextStatus);

        cachedStatus = nextStatus;
        refreshAdmission();
        if (changed) notify(statusListeners);
      };

      const runOwn = <T>(fn: () => T): T => {
        ownWrites += 1;
        try {
          return fn();
        } finally {
          ownWrites -= 1;
        }
      };

      const syncSnapshots = () => {
        if (!client) return;

        setStatus(statusOfClient(client));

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
        resetOutbox: (view) => {
          assertCanMutateSync(view, 'sync.resetOutbox');
          if (!client) {
            if (
              cachedStatus.connection === 'stopped' &&
              cachedStatus.stoppedReason === 'open-failed' &&
              retryOpen
            ) {
              retryOpen();
            }

            return Promise.resolve();
          }

          return client.resetOutbox().then(() => {
            syncSnapshots();
          });
        },
        restart: (view) => {
          assertCanMutateSync(view, 'sync.restart');
          if (!client) {
            if (
              cachedStatus.connection === 'stopped' &&
              cachedStatus.stoppedReason === 'open-failed' &&
              retryOpen
            ) {
              retryOpen();
            }

            return;
          }
          client.restart();
          syncSnapshots();
        },
        setOnline: (online, view) => {
          assertCanMutateSync(view, 'sync.setOnline');
          desiredOnline = online;
          if (!client) {
            if (!online) {
              rejectPreOpenWaiters(new Error('Sync session is offline.'));
            }

            return;
          }
          client.setOnline(online);
          syncSnapshots();
        },
        setPresenceMeta: (meta, view) => {
          assertCanPublishPresenceMeta(view, 'sync.setPresenceMeta');
          if (meta === null) {
            desiredPresenceMeta = undefined;
          } else {
            const parsed = readPresenceMeta(meta);

            if (!parsed) {
              throw new TypeError(
                'Invalid or oversized sync presence metadata (max 256 bytes).'
              );
            }
            desiredPresenceMeta = parsed;
          }
          client?.setPresenceMeta(desiredPresenceMeta ?? null);
        },
        status: () => cachedStatus,
        subscribeEvent: (listener) => {
          eventListeners.add(listener);

          return () => {
            eventListeners.delete(listener);
          };
        },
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
        whenSynced: () => {
          if (client) return client.whenSynced();
          if (cachedStatus.connection === 'stopped') {
            return Promise.reject(
              new Error(`Sync session stopped (${cachedStatus.stoppedReason}).`)
            );
          }
          if (
            desiredOnline === false ||
            cachedStatus.connection === 'offline'
          ) {
            return Promise.reject(new Error('Sync session is offline.'));
          }

          return new Promise<void>((resolve, reject) => {
            preOpenSyncWaiters.add({ reject, resolve });
          });
        },
      };

      controllers.set(owner, controller);
      ACTIVE_CONTROLLERS.set(owner, controller);
      boundSchemas.set(owner, editor.read.schema.identity());
      const unregisterSyncAccess = registerSyncAccessReader(
        editor,
        () => cachedStatus.access
      );

      // Block user writes while opening, on every terminal stop, or under a
      // read-only grant. Only this plugin's internal `runOwn` wrapper bypasses
      // the check for restore, remote landing, and outbox reset.
      const unregisterAdmissionCheck = registerEditorAdmissionCheck(
        editor,
        ({ change }) => {
          if (change.empty || ownWrites > 0) return;

          const block = admissionBlockOf(cachedStatus, opening);

          if (block === 'opening') {
            throw new EditorRefusalError(
              { reason: 'sync-opening' },
              'Sync session is still opening; wait for initialization before editing.'
            );
          }
          if (block === 'stopped') {
            throw new EditorRefusalError(
              {
                reason: 'sync-stopped',
                stoppedReason:
                  cachedStatus.connection === 'stopped'
                    ? cachedStatus.stoppedReason
                    : 'invalid',
              },
              'Sync session is stopped; resolve or reset before editing.'
            );
          }
          if (block === 'read') {
            throw new EditorRefusalError(
              { reason: 'sync-read-only' },
              'Sync session has read-only access.'
            );
          }
        }
      );

      // Acquire transport & outbox only when the editor becomes live so React
      // StrictMode/Suspense throwaway renders and dormant Activity trees never
      // open spurious connections or claim outbox locks.
      acquire(() => {
        let released = false;
        let openAttempt = 0;

        const { actor, explicit } = resolveActor(editor, options.actor);
        const persistence = resolveSyncPersistence(options.persistence);
        const { locks, store } = getSyncPersistenceDrivers(
          persistence,
          `${options.room}:${actor}`
        );
        const cache =
          persistence === 'indexeddb' && explicit
            ? getDefaultSyncCache()
            : null;

        const beginOpen = () => {
          openAttempt += 1;

          const attemptId = openAttempt;
          const reopen = consumeReopenWriter(options.room, actor);

          setOpening(true);
          setStatus(INITIAL_STATUS);

          const previousOpen = pendingOpen;
          const currentOpen = previousOpen
            .catch(() => {})
            .then(() => {
              if (released || attemptId !== openAttempt) {
                throw new SyncOpenCancelledError();
              }

              return openSyncClient({
                actor,
                cache,
                delegatedActors: options.delegatedActors,
                editor,
                ...(options.initial === undefined
                  ? {}
                  : { initial: options.initial }),
                initialOnline: () => desiredOnline ?? true,
                initialPresenceMeta: () => desiredPresenceMeta,
                isCancelled: () => released || attemptId !== openAttempt,
                locks,
                onReady: () => {
                  if (!released && attemptId === openAttempt) {
                    setOpening(false);
                  }
                },
                persistence,
                reopen,
                room: options.room,
                runOwn: (fn) => {
                  if (released || attemptId !== openAttempt) {
                    throw new SyncOpenCancelledError();
                  }

                  return runOwn(fn);
                },
                store,
                transport: options.transport,
              });
            })
            .then((openedClient) => {
              if (released || attemptId !== openAttempt) {
                openedClient.destroy();

                return;
              }

              client = openedClient;
              setOpening(false);

              stopClientSub = openedClient.subscribe(syncSnapshots);
              stopEventSub = openedClient.subscribeEvent((event) => {
                notifyObservers(
                  editor,
                  eventListeners,
                  'snapshot-listener',
                  (listener) => {
                    listener(event);
                  }
                );
              });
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
              for (const waiter of [...preOpenSyncWaiters]) {
                preOpenSyncWaiters.delete(waiter);
                openedClient.whenSynced().then(waiter.resolve, waiter.reject);
              }
              notify(cursorListeners);
              notify(cursorIdListeners);
              for (const set of perPeerListeners.values()) notify(set);
            })
            .catch((error: unknown) => {
              if (
                released ||
                attemptId !== openAttempt ||
                error instanceof SyncOpenCancelledError
              ) {
                return;
              }
              setOpening(false);
              setStatus(
                Object.freeze({
                  connection: 'stopped' as const,
                  saveFailed: true,
                  stalled: false,
                  stoppedReason: 'open-failed' as const,
                  unsent: 0,
                  version: null,
                })
              );
              rejectPreOpenWaiters(
                new Error('Sync session stopped (open-failed).')
              );
            });

          pendingOpen = currentOpen;
        };

        retryOpen = beginOpen;
        beginOpen();

        return () => {
          released = true;
          retryOpen = null;
          setOpening(true);
          rejectPreOpenWaiters(new Error('Sync session was destroyed.'));
          stopClientSub?.();
          stopClientSub = null;
          stopEventSub?.();
          stopEventSub = null;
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
          setStatus(INITIAL_STATUS);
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
        retryOpen = null;
        rejectPreOpenWaiters(new Error('Sync session was destroyed.'));
        setOpening(false);
        unregisterAdmissionCheck();
        unregisterSyncAccess();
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
      resetOutbox: () => requireController(editor).resetOutbox(editor),
      restart: () => requireController(editor).restart(editor),
      setOnline: (online) =>
        requireController(editor).setOnline(online, editor),
      setPresenceMeta: (meta) => {
        assertCanPublishPresenceMeta(editor, 'sync.setPresenceMeta');
        requireController(editor).setPresenceMeta(meta, editor);
      },
      status: () => requireController(editor).status(),
      subscribeEvent: (listener) =>
        requireController(editor).subscribeEvent(listener),
      subscribeKept: (listener) =>
        requireController(editor).subscribeKept(listener),
      subscribeRemoteCursors: (listener) =>
        requireController(editor).subscribeRemoteCursors(listener),
      subscribeStatus: (listener) =>
        requireController(editor).subscribeStatus(listener),
      whenSynced: () => requireController(editor).whenSynced(),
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
