import { SYNC_CLOSE } from '../wire/protocol';
import { HOOK_ASYNC_STORAGE, MAX_HOOK_DEPTH } from './server-helpers';
import type { LoadedRoom, Peer, Slot } from './server-types';
import type { StoredRoom, SyncStorage } from './storage';

/**
 * Canonical divergence predicate shared by `inRoom` and `setPresence`.
 * A loaded room is stale whenever storage no longer exists or its epoch,
 * head, schema, or revision moved.
 */
export const isRoomDivergedFromPeek = (
  loaded: Pick<LoadedRoom, 'epoch' | 'head' | 'revision' | 'schema'>,
  peeked: StoredRoom | null
): boolean =>
  !peeked ||
  peeked.epoch !== loaded.epoch ||
  peeked.head !== loaded.head ||
  peeked.schema !== loaded.schema ||
  peeked.revision !== loaded.revision;

/**
 * Wraps a throwing storage write so any uncertain exception marks
 * `slot.needsReconcile = true`, ensuring the owning turn runs
 * `recoverSlotFailClosed` before returning.
 */
export const withUncertainStorageWrite = async <T>(
  slot: Slot | null,
  fn: () => Promise<T>
): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (slot) slot.needsReconcile = true;
    throw error;
  }
};

export type RoomSlotControllerDeps = Readonly<{
  bringUp: (room: LoadedRoom, slot: Slot, excludePeer?: Peer) => Promise<void>;
  clearServerPresenceLeases: (
    name: string,
    slot: Slot,
    broadcast: boolean
  ) => void;
  flushPendingRollback: (room: LoadedRoom) => void;
  hydrateSlotLeases: (name: string, slot: Slot, now: number) => Promise<void>;
  initRestoredPeers: (room: LoadedRoom, slot: Slot, excludePeer?: Peer) => void;
  live: (peer: Peer, now?: number) => boolean;
  load: (name: string) => Promise<LoadedRoom>;
  normalizeHydratedPresence: (
    slot: Slot,
    presence: import('../wire/presence').SyncPresencePeerState
  ) => import('../wire/presence').SyncPresencePeerState;
  nowMs: () => number;
  refuseOtherEpochs: (room: LoadedRoom, slot: Slot, excludePeer?: Peer) => void;
  serverHookToken: object;
  slotOf: (name: string) => Slot;
  storage: SyncStorage;
  touch: (name: string, slot: Slot) => void;
  unload: (name: string, slot: Slot) => void;
}>;

/**
 * Single structural owner of `SyncServer` room-slot lifecycle and TLA+
 * reconciliation invariants (`SyncRoomReconciliation.tla`):
 * - `NoDeadEpochPeerWhileRoomLoaded`
 * - `NoStrandedPeerBehindSyncedRoom`
 * - `NoDeadEpochHydratedLease`
 * - `ReconcileFlagClean`
 */
export const createRoomSlotController = (deps: RoomSlotControllerDeps) => {
  const {
    bringUp,
    clearServerPresenceLeases,
    flushPendingRollback,
    hydrateSlotLeases,
    initRestoredPeers,
    live,
    load,
    normalizeHydratedPresence,
    nowMs,
    refuseOtherEpochs,
    serverHookToken,
    slotOf,
    storage,
    touch,
    unload,
  } = deps;

  const resolveHookDepth = (
    name: string,
    slot: Slot,
    nestedKind: 'control' | 'none' | 'write'
  ): number => {
    if (nestedKind === 'none' || slot.hookDepth === 0) return 0;

    if (HOOK_ASYNC_STORAGE) {
      const frame = HOOK_ASYNC_STORAGE.getStore();

      if (
        frame &&
        frame.serverToken === serverHookToken &&
        frame.room === name
      ) {
        return frame.depth;
      }

      return 0;
    }

    // Without AsyncLocalStorage (e.g. pure browsers), control ops never mutate
    // room.head/value so they can safely run on the hook queue, while write ops
    // only enter nested mode on the synchronous hook call stack.
    return nestedKind === 'control' ? slot.hookDepth : slot.syncHookDepth;
  };

  const enqueueSlotTurn = <T>(
    name: string,
    slot: Slot,
    fn: () => Promise<T> | T,
    options?: Readonly<{
      checkUnload?: boolean;
      nestedKind?: 'control' | 'none' | 'write';
      touchIdle?: boolean;
    }>
  ): Promise<T> => {
    const depth = resolveHookDepth(name, slot, options?.nestedKind ?? 'none');

    if (depth >= MAX_HOOK_DEPTH) {
      return Promise.reject(
        new RangeError(
          'SyncServer exceeded maximum re-entrant hook depth inside onAdmit or onBeforeCompact.'
        )
      );
    }
    while (slot.hookTurns.length <= depth) {
      slot.hookTurns.push(Promise.resolve());
    }
    if (options?.touchIdle !== false) touch(name, slot);
    slot.pendingTurns += 1;

    const prev = slot.hookTurns[depth] ?? Promise.resolve();
    const task = prev.then(() => {
      if (slot.room?.pendingRollback) {
        flushPendingRollback(slot.room);
      }

      return fn();
    });

    slot.hookTurns[depth] = task.catch(() => {});

    return task.finally(() => {
      slot.pendingTurns -= 1;
      if (
        options?.checkUnload &&
        slot.pendingTurns === 0 &&
        !slot.room &&
        slot.connections.size === 0 &&
        slot.peers.size === 0 &&
        slot.serverPresence.size === 0
      ) {
        unload(name, slot);
      }
    });
  };

  const hasLivePeers = (slot: Slot, excludePeer?: Peer): boolean => {
    const now = nowMs();

    for (const peer of slot.peers) {
      if (peer !== excludePeer && live(peer, now)) return true;
    }

    return false;
  };

  const closeLivePeersOnError = (slot: Slot, excludePeer?: Peer) => {
    const now = nowMs();

    for (const peer of [...slot.peers]) {
      if (peer !== excludePeer && live(peer, now)) {
        peer.teardown(SYNC_CLOSE.error, 'The sync room failed a turn.');
      }
    }
  };

  const prepareSlotRoom = async (
    name: string,
    slot: Slot,
    room: LoadedRoom,
    options?: Readonly<{ excludePeer?: Peer; forceHydrateLeases?: boolean }>
  ): Promise<LoadedRoom> => {
    slot.room = room;
    refuseOtherEpochs(room, slot, options?.excludePeer);
    if (options?.forceHydrateLeases || !slot.hydratedLeases) {
      await hydrateSlotLeases(name, slot, nowMs());
    } else {
      for (const lease of slot.serverPresence.values()) {
        lease.presence = normalizeHydratedPresence(slot, lease.presence);
      }
    }
    initRestoredPeers(room, slot, options?.excludePeer);

    return room;
  };

  const reloadSlotFromStorage = async (
    name: string,
    slot: Slot,
    options?: Readonly<{
      bringUpPeers?: boolean;
      excludePeer?: Peer;
      forceHydrateLeases?: boolean;
    }>
  ): Promise<LoadedRoom> => {
    const reloaded = await load(name);

    await prepareSlotRoom(name, slot, reloaded, {
      excludePeer: options?.excludePeer,
      forceHydrateLeases: options?.forceHydrateLeases ?? true,
    });
    if (options?.bringUpPeers !== false) {
      await bringUp(reloaded, slot, options?.excludePeer);
    }
    slot.needsReconcile = false;

    return reloaded;
  };

  const recoverSlotFailClosed = async (
    name: string,
    slot: Slot,
    options?: Readonly<{ excludePeer?: Peer }>
  ): Promise<void> => {
    const excludePeer = options?.excludePeer;

    slot.room = null;
    slot.needsReconcile = false;
    slot.hydratedLeases = false;
    if (!hasLivePeers(slot, excludePeer)) {
      clearServerPresenceLeases(name, slot, false);

      return;
    }

    try {
      await reloadSlotFromStorage(name, slot, {
        bringUpPeers: true,
        excludePeer,
        forceHydrateLeases: true,
      });
    } catch {
      slot.room = null;
      slot.needsReconcile = false;
      slot.hydratedLeases = false;
      clearServerPresenceLeases(name, slot, false);
      closeLivePeersOnError(slot, excludePeer);
    }
  };

  const hasLaggingInMemoryPeer = (
    slot: Slot,
    head: number,
    excludePeer?: Peer
  ): boolean => {
    const now = nowMs();

    for (const peer of slot.peers) {
      if (peer === excludePeer || peer.rejoining || !live(peer, now)) continue;
      if (peer.sentThrough !== null && peer.sentThrough < head) return true;
    }

    return false;
  };

  const inRoom = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T> | T,
    options?: Readonly<{
      excludePeer?: Peer;
      nestedKind?: 'control' | 'none' | 'write';
    }>
  ): Promise<T> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        try {
          let loaded = slot.room;
          let reloadedFromStorage = false;

          if (loaded) {
            const peeked = await storage.peek(name);

            if (isRoomDivergedFromPeek(loaded, peeked)) {
              slot.needsReconcile = true;
              loaded = await load(name);
              reloadedFromStorage = true;
            }
          } else {
            loaded = await load(name);
            reloadedFromStorage = true;
          }
          const shouldBringUpPeers =
            slot.needsReconcile ||
            (reloadedFromStorage &&
              hasLaggingInMemoryPeer(slot, loaded.head, options?.excludePeer));

          if (shouldBringUpPeers) {
            slot.needsReconcile = true;
          }

          await prepareSlotRoom(name, slot, loaded, {
            forceHydrateLeases: reloadedFromStorage,
          });
          if (shouldBringUpPeers) {
            await bringUp(loaded, slot, options?.excludePeer);
          }
          slot.needsReconcile = false;

          return await fn(loaded, slot);
        } catch (error) {
          const shouldRecover = slot.needsReconcile;

          slot.room = null;
          slot.hydratedLeases = false;
          if (shouldRecover) {
            await recoverSlotFailClosed(name, slot, {
              excludePeer: options?.excludePeer,
            });
          }
          throw error;
        }
      },
      { nestedKind: options?.nestedKind ?? 'none' }
    );
  };

  const writeTurn = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T>,
    options?: Readonly<{
      excludePeer?: Peer;
      nestedKind?: 'control' | 'none' | 'write';
    }>
  ): Promise<T> =>
    inRoom(
      name,
      async (room, slot) => {
        await bringUp(room, slot);

        const result = await fn(room, slot);

        if (slot.room) {
          await bringUp(slot.room, slot);
        } else {
          await recoverSlotFailClosed(name, slot, {
            excludePeer: options?.excludePeer,
          });
        }

        return result;
      },
      options
    );

  /**
   * Reconciles `slot.room` against a peeked storage header inside an existing
   * control turn (used by `setPresence` when a room must be loaded to map
   * lens selections or reservations).
   */
  const syncRoomOnPeek = async (
    name: string,
    slot: Slot,
    peeked: StoredRoom | null
  ): Promise<LoadedRoom | null> => {
    if (!slot.room) {
      if (!peeked) return null;
      slot.needsReconcile = true;
      try {
        return await reloadSlotFromStorage(name, slot, {
          bringUpPeers: true,
          forceHydrateLeases: true,
        });
      } catch (error) {
        await recoverSlotFailClosed(name, slot);
        throw error;
      }
    }

    if (!peeked) {
      slot.room = null;
      slot.needsReconcile = false;
      slot.hydratedLeases = false;
      clearServerPresenceLeases(name, slot, false);
      closeLivePeersOnError(slot);

      return null;
    }

    if (isRoomDivergedFromPeek(slot.room, peeked)) {
      slot.needsReconcile = true;
      try {
        return await reloadSlotFromStorage(name, slot, {
          bringUpPeers: true,
          forceHydrateLeases: true,
        });
      } catch (error) {
        await recoverSlotFailClosed(name, slot);
        throw error;
      }
    }

    return slot.room;
  };

  return {
    closeLivePeersOnError,
    enqueueSlotTurn,
    hasLivePeers,
    inRoom,
    prepareSlotRoom,
    recoverSlotFailClosed,
    reloadSlotFromStorage,
    syncRoomOnPeek,
    writeTurn,
  };
};
