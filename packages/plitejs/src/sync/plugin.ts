import {
  createSyncRefusal,
  getAuthoredUpdateView,
  isAuthoredPreview,
  isSyncRefusal,
  notifySyncPolicySubscribers,
  registerSyncAccessReader,
  registerSyncPolicyReader,
  resolveAuthoredAuthor,
  type SyncAccess,
  type SyncDelegatedActor,
  type SyncEffectivePolicy,
  type SyncRefusal,
  type SyncStoppedReason,
} from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import { isBranchEditor } from '../core/editor-lifetime';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { notifyObservers } from '../core/lifecycle-error';
import { definePlugin } from '../core/plugin';
import {
  notifyEditorAdmissionChange,
  notifyOwnerReadOnlyContributors,
  registerEditorAdmissionCheck,
  registerOwnerReadOnlyContributor,
} from '../core/public-state';
import { EditorRefusalError } from '../core/refusal';
import {
  bindSharedRoom,
  registerSharedRoomCommitHandler,
} from '../core/shared-room';
import { refuseWritePolicy } from '../core/view-presentation';
import { getViewAuthor, isProposeOnlyView } from '../editor-runtime-view';
import type { AnyEditor } from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import {
  consumeReopenWriter,
  getSyncMemoryDrivers,
  rememberReopenWriter,
} from './client/browser';
import type { SyncLocks } from './client/claim';
import {
  openSyncClient,
  type SyncClient,
  type SyncKeptItem,
  SyncOpenCancelledError,
} from './client/client';
import type { OutboxStore } from './client/outbox';
import type { SyncRemoteCursor } from './client/presence';
import {
  refused,
  type SyncKeptAction,
  type SyncKeptResult,
} from './client/recovery';
import {
  createStorageOutboxStore,
  createWebLocks,
} from './client/storage-outbox';
import type { SyncStop } from './client/writer';
import { readPresenceMeta, type SyncPresenceMeta } from './wire/presence';
import type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
import type { StorageAdapter } from './wire/storage-adapter';
import type { Clock, SyncTransport } from './wire/transport';

/** Internal non-public test-driver injection for deterministic multi-tab simulations. */
export type SyncTestDrivers = Readonly<{
  clock?: Clock;
  locks: SyncLocks;
  onClient?: (client: SyncClient | null) => void;
  reopen?: () => string | undefined;
  store: OutboxStore;
}>;

const SYNC_TEST_DRIVERS = new WeakMap<SyncTransport, SyncTestDrivers>();
const DEFAULT_STORAGE_LOCKS = new WeakMap<StorageAdapter, SyncLocks>();

const defaultLocksForStorage = (storage: StorageAdapter): SyncLocks => {
  let locks = DEFAULT_STORAGE_LOCKS.get(storage);

  if (!locks) {
    locks = createWebLocks();
    DEFAULT_STORAGE_LOCKS.set(storage, locks);
  }

  return locks;
};

/** Registers per-tab test drivers keyed by transport without widening public `SyncPluginOptions`. */
export const registerSyncTestDrivers = (
  transport: SyncTransport,
  drivers: SyncTestDrivers
): void => {
  SYNC_TEST_DRIVERS.set(transport, drivers);
};

/** Connection lifecycle phase of a sync session. */
export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'opening'
  | 'stopped';

export { isSyncRefusal, type SyncRefusal, type SyncStoppedReason };

/** Point-in-time connection, access, and local reconnect-buffer state. */
export type SyncStatus = Readonly<{
  /** Set by the last welcome or grant update, or restored from an SSR snapshot. */
  access?: SyncAccess;
  /** Whether the active room grant allows accepting or rejecting suggestions. */
  decide?: boolean;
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
  /** Optional cross-tab writer ownership lock driver (defaults to Web Locks when `storage` is set). */
  locks?: SyncLocks;
  /** Room identifier shared with the sync server. */
  room: string;
  /** Optional lock-free `StorageAdapter` for durable offline outbox persistence across reloads. */
  storage?: StorageAdapter;
  /** Transport connecting this editor to the sync server. */
  transport: SyncTransport;
}>;

/** Public sync API mounted at `editor.api.sync`. */
export type SyncApi = Readonly<{
  /** Resolves a kept conflict card by opaque `id` (`'apply'`, `'discard'`, or `'suggest'`). */
  decide: (id: string, action: SyncKeptAction) => Promise<SyncKeptResult>;
  /** Returns all kept conflict items waiting for user review. */
  kept: () => readonly SyncKeptItem[];
  /** Moves all unsent batches (`saved`, `sent`, `withheld`) to kept cards, clears stopped base state, and reconnects fresh. */
  recover: () => Promise<void>;
  /** Returns the projected remote cursor for `peer`, or `null` if absent. */
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  /** Returns all active remote cursors projected onto the current document. */
  remoteCursors: () => readonly SyncRemoteCursor[];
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
  recover: (view: AnyEditor) => Promise<void>;
  remoteCursor: (peer: string) => SyncRemoteCursor | null;
  remoteCursorIds: () => readonly string[];
  remoteCursors: () => readonly SyncRemoteCursor[];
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
    ...(s.access === undefined ? {} : { access: s.access, decide: s.decide }),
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
    : s.deferredShow
      ? 'opening'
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
  left.decide === right.decide &&
  left.stalled === right.stalled &&
  left.unsent === right.unsent &&
  left.version === right.version;

const sameKeptList = (
  left: readonly SyncKeptItem[],
  right: readonly SyncKeptItem[]
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

const delegatedActorAccessOf = (
  delegatedActors: readonly SyncDelegatedActor[],
  parentAccess: SyncAccess,
  actor: string
): 'edit' | 'suggest' | null => {
  if (parentAccess === 'read') return null;

  for (const entry of delegatedActors) {
    if (typeof entry === 'string') {
      if (entry === actor) return 'suggest';
      continue;
    }
    if (entry.actor === actor) {
      return entry.access === 'edit' && parentAccess === 'edit'
        ? 'edit'
        : 'suggest';
    }
  }

  return null;
};

const sameDelegatedActors = (
  left: readonly SyncDelegatedActor[],
  right: readonly SyncDelegatedActor[]
): boolean => {
  if (left.length !== right.length) return false;

  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];

    if (typeof a === 'string' && typeof b === 'string') {
      if (a !== b) return false;
      continue;
    }
    if (typeof a === 'object' && typeof b === 'object') {
      if (a.actor !== b.actor || a.access !== b.access) return false;
      continue;
    }

    return false;
  }

  return true;
};

/** @internal */
export const createViewSyncApi = (
  editor: AnyEditor,
  getController: () => SyncController
): SyncApi =>
  Object.freeze({
    decide: (id, action) => getController().decide(id, action, editor),
    kept: () => getController().kept(),
    recover: () => getController().recover(editor),
    remoteCursor: (peer) => getController().remoteCursor(peer),
    remoteCursors: () => getController().remoteCursors(),
    restart: () => getController().restart(editor),
    setOnline: (online) => getController().setOnline(online, editor),
    setPresenceMeta: (meta) => {
      assertCanPublishPresenceMeta(editor, 'sync.setPresenceMeta');
      getController().setPresenceMeta(meta, editor);
    },
    status: () => getController().status(),
    subscribeEvent: (listener) => getController().subscribeEvent(listener),
    subscribeKept: (listener) => getController().subscribeKept(listener),
    subscribeRemoteCursors: (listener) =>
      getController().subscribeRemoteCursors(listener),
    subscribeStatus: (listener) => getController().subscribeStatus(listener),
    whenSynced: () => getController().whenSynced(),
  });

const assertCanMutateSync = (view: AnyEditor, operation: string): void => {
  if (
    isDocumentView(view) ||
    isAuthoredPreview(view) ||
    isProposeOnlyView(view)
  ) {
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
 * room with in-memory reconnect buffering, kept-conflict recovery, IME-safe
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

      if (isBranchEditor(owner)) {
        const branchStatus: SyncStatus = Object.freeze({
          connection: 'offline' as const,
          stalled: false,
          unsent: 0,
          version: null,
        });
        const noopUnsubscribe = () => () => {};
        const branchController: SyncController = Object.freeze({
          decide: () => Promise.resolve(refused('stopped')),
          kept: () => EMPTY_KEPT,
          recover: () => Promise.resolve(),
          remoteCursor: () => null,
          remoteCursorIds: () => EMPTY_IDS,
          remoteCursors: () => EMPTY_CURSORS,
          restart: () => {},
          setOnline: () => {},
          setPresenceMeta: () => {},
          status: () => branchStatus,
          subscribeEvent: noopUnsubscribe,
          subscribeKept: noopUnsubscribe,
          subscribeRemoteCursor: () => () => {},
          subscribeRemoteCursorIds: noopUnsubscribe,
          subscribeRemoteCursors: noopUnsubscribe,
          subscribeStatus: noopUnsubscribe,
          whenSynced: () =>
            Promise.reject(new Error('Sync is inactive on a document branch.')),
        });

        controllers.set(owner, branchController);
        ACTIVE_CONTROLLERS.set(owner, branchController);
        onCleanup(() => {
          controllers.delete(owner);
          if (ACTIVE_CONTROLLERS.get(owner) === branchController) {
            ACTIVE_CONTROLLERS.delete(owner);
          }
        });

        return;
      }

      // Bind shared-room ownership synchronously at activation before async claim.
      const unbindRoom = bindSharedRoom(editor);

      let client: SyncClient | null = null;
      let desiredOnline: boolean | null = null;
      let desiredPresenceMeta: SyncPresenceMeta | undefined;
      let cachedStatus: SyncStatus = INITIAL_STATUS;
      let cachedDecide = false;
      let cachedDelegatedActors: readonly SyncDelegatedActor[] = Object.freeze(
        []
      );
      let cachedKept: readonly SyncKeptItem[] = EMPTY_KEPT;
      let opening = true;
      let ownWrites = 0;
      let lastBlock: AdmissionBlock = 'opening';
      let lastReadOnlyContribution = false;
      let resolvedActor = resolveActor(editor, options.actor).actor;
      const configuredDelegatedActors = new Set(
        (options.delegatedActors ?? []).filter((name) => name.length > 0)
      );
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

      const isSyncReadOnly = () =>
        cachedStatus.connection === 'stopped' || cachedStatus.access === 'read';

      const refreshAdmission = () => {
        const nextBlock = admissionBlockOf(cachedStatus, opening);
        const nextReadOnly = isSyncReadOnly();

        if (nextBlock !== lastBlock) {
          lastBlock = nextBlock;
          notifyEditorAdmissionChange(owner);
        }
        if (nextReadOnly !== lastReadOnlyContribution) {
          lastReadOnlyContribution = nextReadOnly;
          notifyOwnerReadOnlyContributors(owner);
        }
      };

      const setOpening = (next: boolean) => {
        if (opening === next) return;
        opening = next;
        refreshAdmission();
      };

      const setStatus = (
        nextStatus: SyncStatus,
        nextDecide = cachedDecide,
        nextDelegatedActors = cachedDelegatedActors
      ) => {
        const prevAccess = cachedStatus.access;
        const prevDecide = cachedDecide;
        const prevDelegated = cachedDelegatedActors;
        const changed = !sameStatus(cachedStatus, nextStatus);

        cachedStatus = nextStatus;
        cachedDecide = nextDecide;
        cachedDelegatedActors = nextDelegatedActors;
        refreshAdmission();
        if (
          prevAccess !== nextStatus.access ||
          prevDecide !== nextDecide ||
          !sameDelegatedActors(prevDelegated, nextDelegatedActors)
        ) {
          notifySyncPolicySubscribers(owner);
        }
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

        const s = client.state();

        setStatus(statusOfClient(client), s.decide, s.delegatedActors);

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
        recover: (view) => {
          assertCanMutateSync(view, 'sync.recover');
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

          return client.recover().then(() => {
            syncSnapshots();
          });
        },
        remoteCursor: (peer) => client?.remoteCursor(peer) ?? null,
        remoteCursorIds: () => client?.remoteCursorIds() ?? EMPTY_IDS,
        remoteCursors: () => client?.remoteCursors() ?? EMPTY_CURSORS,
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
      const unregisterSyncPolicy = registerSyncPolicyReader(
        editor,
        (targetActor?: string): SyncEffectivePolicy | undefined => {
          const { access } = cachedStatus;

          if (access === undefined) return undefined;
          if (!targetActor || targetActor === resolvedActor) {
            return {
              access,
              decide: access === 'read' ? false : cachedDecide,
            };
          }

          const delegatedAccess = delegatedActorAccessOf(
            cachedDelegatedActors,
            access,
            targetActor
          );

          if (delegatedAccess === null) {
            return { access: 'read', decide: false };
          }

          return { access: delegatedAccess, decide: false };
        }
      );
      const unregisterReadOnlyContributor = registerOwnerReadOnlyContributor(
        editor,
        () => ownWrites === 0 && isSyncReadOnly()
      );
      const unregisterCommitHandler = registerSharedRoomCommitHandler(editor, {
        commitConditional: (input) =>
          client
            ? client.commitConditional(input)
            : Promise.resolve({
                kind: 'blocked' as const,
                reason: 'room-unavailable' as const,
              }),
        readHead: () => client?.readHead() ?? null,
        readState: () =>
          client ? client.readCommitState() : { kind: 'unavailable' as const },
      });

      // Block user writes while opening, on every terminal stop, under a
      // read-only grant, or when a delegated view actor has been revoked.
      // Only this plugin's internal `runOwn` wrapper bypasses the check for
      // restore, remote landing, and recover.
      const unregisterAdmissionCheck = registerEditorAdmissionCheck(
        editor,
        ({ change }) => {
          if (change.empty || ownWrites > 0) return;

          const block = admissionBlockOf(cachedStatus, opening);

          if (block === 'opening') {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-opening' }),
              'Sync session is still opening; wait for initialization before editing.'
            );
          }
          if (block === 'stopped') {
            throw new EditorRefusalError(
              createSyncRefusal({
                reason: 'sync-stopped',
                stoppedReason:
                  cachedStatus.connection === 'stopped'
                    ? cachedStatus.stoppedReason
                    : 'invalid',
              }),
              'Sync session is stopped; resolve or reset before editing.'
            );
          }
          if (block === 'read') {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-read-only' }),
              'Sync session has read-only access.'
            );
          }
          const activeAuthor = getViewAuthor(getAuthoredUpdateView(editor));

          if (
            activeAuthor !== undefined &&
            activeAuthor !== resolvedActor &&
            configuredDelegatedActors.has(activeAuthor) &&
            cachedStatus.access !== undefined &&
            delegatedActorAccessOf(
              cachedDelegatedActors,
              cachedStatus.access,
              activeAuthor
            ) === null
          ) {
            throw new EditorRefusalError(
              createSyncRefusal({ reason: 'sync-read-only' }),
              `Delegated actor "${activeAuthor}" is not authorized by the current sync grant.`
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

        const { actor } = resolveActor(editor, options.actor);
        resolvedActor = actor;
        const injected = SYNC_TEST_DRIVERS.get(options.transport);
        const { locks, store } =
          injected ??
          (options.storage
            ? {
                locks: options.locks ?? defaultLocksForStorage(options.storage),
                store: createStorageOutboxStore(options.storage, {
                  room: options.room,
                }),
              }
            : getSyncMemoryDrivers(JSON.stringify([options.room, actor])));

        const beginOpen = () => {
          openAttempt += 1;

          const attemptId = openAttempt;
          const reopen = injected
            ? injected.reopen?.()
            : consumeReopenWriter(options.room, actor);

          setOpening(true);
          setStatus(INITIAL_STATUS, false, Object.freeze([]));

          const previousOpen = pendingOpen;
          const currentOpen = previousOpen
            .catch(() => {})
            .then(() => {
              if (released || attemptId !== openAttempt) {
                throw new SyncOpenCancelledError();
              }

              return openSyncClient({
                actor,
                ...(injected?.clock ? { clock: injected.clock } : {}),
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
              injected?.onClient?.(openedClient);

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
              setOpening(false);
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
            if (!injected) {
              rememberReopenWriter(options.room, actor, client.state().writer);
            }
            client.destroy();
            client = null;
            injected?.onClient?.(null);
          }
          setStatus(INITIAL_STATUS, false, Object.freeze([]));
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
        unregisterCommitHandler();
        unregisterReadOnlyContributor();
        unregisterSyncPolicy();
        unregisterSyncAccess();
        controllers.delete(owner);
        boundSchemas.delete(owner);
        if (ACTIVE_CONTROLLERS.get(owner) === controller) {
          ACTIVE_CONTROLLERS.delete(owner);
        }
        unbindRoom();
      });
    },
    api: ({ editor }): SyncApi =>
      createViewSyncApi(editor, () => requireController(editor)),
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
