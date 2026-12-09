import {
  type DocumentChange,
  getV4Steps,
} from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { mapV4StreamPoints } from '../../core/change/v4/map-point';
import { mapCanonicalPresenceToLens } from '../../core/lens-change-project';
import type { EditorLens } from '../../interfaces/lens';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import {
  encodePresenceServerFrame,
  readLeaseReservation,
  sameLeaseReservation,
  type SyncLeaseRange,
  type SyncLeaseReservation,
  type SyncPresencePeerState,
} from '../wire/presence';
import { documentOf } from '../wire/protocol';
import type { SyncGrant } from './grant';
import {
  hasElementIdInDocument,
  SERVER_PRESENCE_POINT_OPTIONS,
} from './server-helpers';
import { createServerPresenceDelivery } from './server-presence-delivery';
import type {
  LoadedRoom,
  Peer,
  ProjectLensForRoomResult,
  ResolveGrantLensResult,
  ServerPresenceLease,
  Slot,
  SyncServerHostHooks,
  TranslateDocResult,
} from './server-types';
import type { StoredRoom, SyncStorage } from './storage';

export type ServerPresenceDeps = Readonly<{
  enqueueSlotTurn: <T>(
    name: string,
    slot: Slot,
    fn: () => Promise<T> | T,
    options?: Readonly<{
      checkUnload?: boolean;
      nestedKind?: 'control' | 'none' | 'write';
      touchIdle?: boolean;
    }>
  ) => Promise<T>;
  getCachedServerSchema: () => string | null;
  grantReadOptions: Readonly<{
    sensitivityLattice: import('../../core/sensitivity').SensitivityLattice;
  }>;
  hostHooks?: SyncServerHostHooks;
  isProjectedGrant: (grant: SyncGrant | null, roomName?: string) => boolean;
  live: (peer: Peer, now?: number) => boolean;
  maxActorLeases: number;
  nowMs: () => number;
  projectLensForRoom: (
    room: LoadedRoom,
    grant: SyncGrant,
    activeLens: EditorLens
  ) => ProjectLensForRoomResult;
  projectRead?: (
    document: JsonEditorValue,
    grant: SyncGrant
  ) => JsonEditorValue;
  reportError: (
    error: unknown,
    context: Readonly<{
      action: string;
      peer?: string;
      room?: string;
    }>
  ) => void;
  resolveGrantLens: (
    roomName: string,
    grant: SyncGrant | null
  ) => ResolveGrantLensResult;
  schemaLenses?: SchemaLensGraph;
  slotOf: (name: string) => Slot;
  storage: SyncStorage;
  syncRoomOnPeek: (
    name: string,
    slot: Slot,
    peeked: StoredRoom | null
  ) => Promise<LoadedRoom | null>;
  translateDocForPeer: (
    room: LoadedRoom,
    canonicalDoc: JsonEditorValue,
    peerSchema: string
  ) => TranslateDocResult;
  unloadAfter: 'host' | 'idle';
  waitUnref: (ms: number, fire: () => void) => () => void;
}>;

export const createServerPresenceController = (deps: ServerPresenceDeps) => {
  const {
    enqueueSlotTurn,
    getCachedServerSchema,
    isProjectedGrant,
    live,
    nowMs,
    projectLensForRoom,
    reportError,
    schemaLenses,
    storage,
    translateDocForPeer,
    unloadAfter,
    waitUnref,
  } = deps;

  const maskProjectedPresence = (
    state: SyncPresencePeerState,
    overrideVersion?: number
  ): SyncPresencePeerState => ({
    actor: state.actor,
    peer: state.peer,
    selection: null,
    version: overrideVersion ?? state.version,
  });

  const stripProjectedPresenceFields = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => {
    if (
      state.pointer === undefined &&
      state.recordSelection === undefined &&
      state.viewport === undefined &&
      state.followPeerId === undefined &&
      state.reservation === undefined
    ) {
      return state;
    }

    return {
      actor: state.actor,
      ...(state.meta === undefined ? {} : { meta: state.meta }),
      peer: state.peer,
      selection: state.selection,
      version: state.version,
    };
  };

  const stripSocketReservation = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => {
    if (state.reservation === undefined) return state;
    const { reservation: _dropped, ...rest } = state;

    return rest;
  };

  const hasVisiblePresence = (state: SyncPresencePeerState): boolean =>
    state.selection !== null ||
    state.recordSelection !== undefined ||
    state.meta !== undefined ||
    state.pointer !== undefined ||
    state.viewport !== undefined ||
    state.followPeerId !== undefined ||
    state.reservation !== undefined;

  const hasProjectedPresenceFields = (state: SyncPresencePeerState): boolean =>
    state.pointer !== undefined ||
    state.recordSelection !== undefined ||
    state.viewport !== undefined ||
    state.followPeerId !== undefined ||
    state.reservation !== undefined;

  const dropSelectionKeepMetadata = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => ({
    actor: state.actor,
    ...(state.followPeerId === undefined
      ? {}
      : { followPeerId: state.followPeerId }),
    ...(state.meta === undefined ? {} : { meta: state.meta }),
    peer: state.peer,
    ...(state.pointer === undefined ? {} : { pointer: state.pointer }),
    ...(state.reservation === undefined
      ? {}
      : { reservation: state.reservation }),
    selection: null,
    version: state.version,
    ...(state.viewport === undefined ? {} : { viewport: state.viewport }),
  });

  const presenceForRecipient = (
    state: SyncPresencePeerState,
    recipient: Peer,
    room: LoadedRoom | null | undefined,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ): SyncPresencePeerState => {
    if (recipient.lens !== null && recipient.grant !== null) {
      const targetVersion = recipient.lensVersion;

      if (!room || state.selection === null) {
        return maskProjectedPresence(state, targetVersion);
      }

      const proj = projectLensForRoom(room, recipient.grant, recipient.lens);

      if (!proj.ok) {
        return maskProjectedPresence(state, targetVersion);
      }

      const remapped = mapCanonicalPresenceToLens(
        proj.snapshot,
        state.selection
      );

      if (!remapped) {
        return maskProjectedPresence(state, targetVersion);
      }

      const recipientSchema = recipient.schema || room.schema;

      if (recipientSchema !== room.schema) {
        const peerDocRes = translateDocForPeer(
          room,
          proj.document,
          recipientSchema
        );

        if (
          !peerDocRes.ok ||
          !hasElementIdInDocument(peerDocRes.document, remapped.anchor.id) ||
          !hasElementIdInDocument(peerDocRes.document, remapped.focus.id)
        ) {
          return maskProjectedPresence(state, targetVersion);
        }
      }

      const allowMeta =
        recipient.grant.access !== 'read' && state.meta !== undefined;

      return {
        actor: state.actor,
        ...(allowMeta ? { meta: state.meta } : {}),
        peer: state.peer,
        selection: remapped,
        version: targetVersion,
      };
    }

    if (readProjected ?? isProjectedGrant(recipient.grant, roomName)) {
      return maskProjectedPresence(state);
    }

    if (
      (state.selection !== null || state.recordSelection !== undefined) &&
      recipient.schema
    ) {
      if (room && recipient.schema !== room.schema) {
        if (state.recordSelection !== undefined) {
          if (state.selection === null) {
            return dropSelectionKeepMetadata(state);
          }
          const withoutRecordSelection = (() => {
            const { recordSelection: _dropped, ...rest } = state;

            return rest;
          })();
          const peerDocRes = translateDocForPeer(
            room,
            documentOf(room.value),
            recipient.schema
          );

          if (
            !peerDocRes.ok ||
            !hasElementIdInDocument(
              peerDocRes.document,
              state.selection.anchor.id
            ) ||
            !hasElementIdInDocument(
              peerDocRes.document,
              state.selection.focus.id
            )
          ) {
            return dropSelectionKeepMetadata(withoutRecordSelection);
          }

          return withoutRecordSelection;
        }

        const peerDocRes = translateDocForPeer(
          room,
          documentOf(room.value),
          recipient.schema
        );

        if (
          !peerDocRes.ok ||
          !state.selection ||
          !hasElementIdInDocument(
            peerDocRes.document,
            state.selection.anchor.id
          ) ||
          !hasElementIdInDocument(peerDocRes.document, state.selection.focus.id)
        ) {
          return dropSelectionKeepMetadata(state);
        }
      } else if (
        !room &&
        schemaLenses !== undefined &&
        (expectedColdSchema == null || recipient.schema !== expectedColdSchema)
      ) {
        // While the room is cold and recipient schema differs from the sender
        // or last known room schema, drop selection fail-closed while keeping
        // schema-independent pointer, viewport, followPeerId, reservation, and meta.
        return dropSelectionKeepMetadata(state);
      }
    }

    return state;
  };

  const presenceDedupKey = (state: SyncPresencePeerState): string =>
    JSON.stringify({
      followPeerId: state.followPeerId ?? null,
      meta: state.meta ?? null,
      pointer: state.pointer ?? null,
      recordSelection: state.recordSelection ?? null,
      reservation: state.reservation ?? null,
      selection: state.selection,
      viewport: state.viewport ?? null,
    });

  const deliverPresenceFrameToPeer = (
    recipient: Peer,
    state: SyncPresencePeerState,
    room: LoadedRoom | null,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ) => {
    const isReadProjected =
      recipient.lens === null &&
      (readProjected ?? isProjectedGrant(recipient.grant, roomName));
    const projectedState = presenceForRecipient(
      state,
      recipient,
      room,
      roomName,
      isReadProjected,
      expectedColdSchema
    );
    const encoded = encodePresenceServerFrame({
      ...projectedState,
      type: 'presence',
    });

    if (recipient.lens !== null) {
      // Suppress initial empty presence and repeated identical visible frames
      // (ignoring lensVersion bumps) so hidden cursor/pointer/viewport/follow/reservation
      // updates emit zero frames.
      const key = presenceDedupKey(projectedState);
      const prev = recipient.lastDeliveredPresence.get(state.peer);

      if (prev === undefined && !hasVisiblePresence(projectedState)) {
        return;
      }
      if (prev === key) return;
      recipient.lastDeliveredPresence.set(state.peer, key);
    } else if (isReadProjected) {
      // Deduplicate identical masked frames for projectRead recipients so pointer/viewport
      // movement does not emit redundant frames or reveal activity cadence.
      const key = presenceDedupKey(projectedState);
      const prev = recipient.lastDeliveredPresence.get(state.peer);

      if (prev === key) return;
      recipient.lastDeliveredPresence.set(state.peer, key);
    }

    recipient.sendRaw(encoded);
  };

  const broadcastPresenceLeavePeer = (
    slot: Slot,
    peerId: string,
    expiredState?: SyncPresencePeerState
  ) => {
    const raw = encodePresenceServerFrame({
      peer: peerId,
      type: 'presence_leave',
    });
    const now = nowMs();

    for (const other of [...slot.peers]) {
      if (other.lens !== null) {
        const hadDelivered = other.lastDeliveredPresence.delete(peerId);

        if (!hadDelivered) {
          if (!other.needsRestoredPresenceSeed) continue;
          if (expiredState) {
            if (expiredState.selection === null) continue;
            if (slot.room === null) {
              other.pendingColdLeaves.set(peerId, expiredState);
              continue;
            }
            const projected = presenceForRecipient(
              expiredState,
              other,
              slot.room,
              slot.name,
              false
            );

            if (!hasVisiblePresence(projected)) {
              continue;
            }
          }
        }
      } else {
        other.lastDeliveredPresence.delete(peerId);
      }
      if (live(other, now)) other.sendRaw(raw);
    }
  };

  const broadcastPresenceToAll = (slot: Slot, state: SyncPresencePeerState) => {
    const now = nowMs();
    let fullRaw: string | null = null;
    const expectedColdSchema = slot.lastKnownSchema ?? getCachedServerSchema();

    for (const other of [...slot.peers]) {
      if (!live(other, now)) continue;
      const readProjected =
        other.lens === null && isProjectedGrant(other.grant, slot.name);
      const needsSchemaFilter =
        other.schema !== '' &&
        (slot.room !== null
          ? other.schema !== slot.room.schema
          : schemaLenses !== undefined &&
            (expectedColdSchema === null ||
              other.schema !== expectedColdSchema));

      if (other.lens !== null || readProjected || needsSchemaFilter) {
        deliverPresenceFrameToPeer(
          other,
          state,
          slot.room,
          slot.name,
          readProjected,
          expectedColdSchema
        );
      } else {
        fullRaw ??= encodePresenceServerFrame({
          ...state,
          type: 'presence',
        });
        other.sendRaw(fullRaw);
      }
    }
  };

  const normalizeHydratedPresence = (
    slot: Slot,
    presence: SyncPresencePeerState
  ): SyncPresencePeerState =>
    slot.room &&
    presence.selection !== null &&
    presence.version < slot.room.head
      ? { ...presence, selection: null, version: slot.room.head }
      : presence;

  const hydrateSlotLeases = async (
    name: string,
    slot: Slot,
    now: number
  ): Promise<void> => {
    const persisted = await storage.listActorLeases(name, now);
    const activePeers = new Set<string>();

    for (const entry of persisted) {
      activePeers.add(entry.peer);
      const existing = slot.serverPresence.get(entry.peer);
      const normalizedPresence = normalizeHydratedPresence(
        slot,
        entry.presence
      );

      if (existing && existing.generation === entry.generation) {
        existing.expiresAt = entry.expiresAt;
        if (entry.renewedAt > existing.renewedAt) {
          existing.presence = normalizedPresence;
          existing.renewedAt = entry.renewedAt;
        } else if (
          entry.renewedAt === existing.renewedAt &&
          normalizedPresence.version >= existing.presence.version
        ) {
          existing.presence = normalizedPresence;
        }
        armServerLeaseTimer(name, slot, existing, now);
        continue;
      }
      if (existing) existing.timer?.();
      const lease: ServerPresenceLease = {
        actor: entry.actor,
        epoch: entry.epoch,
        expiresAt: entry.expiresAt,
        generation: entry.generation,
        peer: entry.peer,
        presence: normalizedPresence,
        renewedAt: entry.renewedAt,
      };

      slot.serverPresence.set(entry.peer, lease);
      armServerLeaseTimer(name, slot, lease, now);
    }

    for (const [peerId, existing] of [...slot.serverPresence]) {
      if (!activePeers.has(peerId)) {
        existing.timer?.();
        slot.serverPresence.delete(peerId);
        broadcastPresenceLeavePeer(slot, peerId, existing.presence);
      }
    }
    slot.hydratedLeases = true;
  };

  const removeServerPresenceLease = (
    name: string,
    slot: Slot,
    peerId: string,
    notifyPeers: boolean
  ): boolean => {
    const existing = slot.serverPresence.get(peerId);

    if (!existing) {
      return false;
    }
    existing.timer?.();
    slot.serverPresence.delete(peerId);
    if (notifyPeers) {
      broadcastPresenceLeavePeer(slot, peerId, existing.presence);
    }

    return true;
  };

  const pruneRoomActorLeases = async (
    name: string,
    slot: Slot,
    now: number,
    notifyPeers: boolean
  ): Promise<number> => {
    const prunedStoragePeers = await storage.pruneActorLeases(name, now);
    const removedPeers = new Set<string>(prunedStoragePeers);
    const expiredStates = new Map<string, SyncPresencePeerState>();
    let needsRefresh = false;

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (removedPeers.has(peerId)) {
        lease.timer?.();
        slot.serverPresence.delete(peerId);
        expiredStates.set(peerId, lease.presence);
      } else if (lease.expiresAt <= now) {
        needsRefresh = true;
      }
    }
    if (notifyPeers) {
      for (const peerId of removedPeers) {
        broadcastPresenceLeavePeer(slot, peerId, expiredStates.get(peerId));
      }
    }
    if (needsRefresh) {
      await hydrateSlotLeases(name, slot, now);
    }

    return removedPeers.size;
  };

  const clearServerPresenceLeases = (
    _name: string,
    slot: Slot,
    notifyPeers: boolean
  ) => {
    if (slot.serverPresence.size === 0) {
      return;
    }
    const entries = [...slot.serverPresence.entries()];

    for (const [, lease] of entries) {
      lease.timer?.();
    }
    slot.serverPresence.clear();
    if (notifyPeers) {
      for (const [peerId, lease] of entries) {
        broadcastPresenceLeavePeer(slot, peerId, lease.presence);
      }
    }
  };

  const remapReservationThroughSteps = (
    reservation: SyncLeaseReservation,
    steps: NonNullable<ReturnType<typeof getV4Steps>>,
    beforeDoc: JsonEditorValue
  ): Readonly<{ changed: boolean; next: SyncLeaseReservation | undefined }> => {
    if (!reservation.ranges || reservation.ranges.length === 0) {
      return { changed: false, next: reservation };
    }

    const remappedRanges: SyncLeaseRange[] = [];

    for (const range of reservation.ranges) {
      const { points } = mapV4StreamPoints(
        steps,
        [
          { id: range.blockId, offset: range.start },
          { id: range.blockId, offset: range.end },
        ],
        [SERVER_PRESENCE_POINT_OPTIONS, SERVER_PRESENCE_POINT_OPTIONS],
        beforeDoc
      );
      const [mappedStart, mappedEnd] = points;

      if (
        mappedStart &&
        mappedEnd &&
        mappedStart.id === range.blockId &&
        mappedEnd.id === range.blockId
      ) {
        const start = Math.min(mappedStart.offset, mappedEnd.offset);
        const end = Math.max(mappedStart.offset, mappedEnd.offset);

        remappedRanges.push(
          Object.freeze({ blockId: range.blockId, end, start })
        );
      }
    }

    let next: SyncLeaseReservation | undefined;

    if (
      remappedRanges.length === 0 &&
      (reservation.blocks === undefined || reservation.blocks.length === 0)
    ) {
      next = undefined;
    } else {
      next =
        readLeaseReservation({
          ...(reservation.blocks === undefined
            ? {}
            : { blocks: reservation.blocks }),
          ...(reservation.mode === undefined ? {} : { mode: reservation.mode }),
          ...(remappedRanges.length === 0 ? {} : { ranges: remappedRanges }),
        }) ?? undefined;
    }

    return {
      changed: !sameLeaseReservation(reservation, next),
      next,
    };
  };

  const advanceServerPresenceLeases = (
    name: string,
    slot: Slot,
    epoch: string,
    version: number,
    commit: DocumentChange,
    beforeDoc: JsonEditorValue,
    now: number
  ) => {
    const steps = getV4Steps(commit);

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.epoch !== null && lease.epoch !== epoch) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.presence.version >= version) continue;

      let nextSelection = lease.presence.selection;
      const prevReservation = lease.presence.reservation;
      let nextReservation = prevReservation;
      let reservationChanged = false;

      if (nextSelection !== null && steps && steps.length > 0) {
        const { points } = mapV4StreamPoints(
          steps,
          [nextSelection.anchor, nextSelection.focus],
          [SERVER_PRESENCE_POINT_OPTIONS, SERVER_PRESENCE_POINT_OPTIONS],
          beforeDoc
        );
        const [anchor, focus] = points;

        nextSelection = anchor && focus ? { anchor, focus } : null;
      }

      if (
        prevReservation?.ranges !== undefined &&
        prevReservation.ranges.length > 0 &&
        steps &&
        steps.length > 0
      ) {
        const remapped = remapReservationThroughSteps(
          prevReservation,
          steps,
          beforeDoc
        );

        nextReservation = remapped.next;
        reservationChanged = remapped.changed;
      }

      lease.epoch = epoch;
      const { reservation: _prevReservation, ...basePresence } = lease.presence;

      lease.presence = {
        ...basePresence,
        ...(nextReservation === undefined
          ? {}
          : { reservation: nextReservation }),
        selection: nextSelection,
        version,
      };
      if (reservationChanged) {
        broadcastPresenceToAll(slot, lease.presence);
      }
    }
  };

  const armServerLeaseTimer = (
    name: string,
    slot: Slot,
    lease: ServerPresenceLease,
    now: number
  ) => {
    if (unloadAfter === 'host') return;
    lease.timer?.();
    const { generation, peer } = lease;
    const delay = Math.max(0, lease.expiresAt - now);

    lease.timer = waitUnref(delay, () => {
      void enqueueSlotTurn(
        name,
        slot,
        async () => {
          const fireNow = nowMs();
          const current = slot.serverPresence.get(peer);

          if (!current || current.generation !== generation) return;
          if (current.expiresAt > fireNow) {
            armServerLeaseTimer(name, slot, current, fireNow);

            return;
          }
          try {
            await pruneRoomActorLeases(name, slot, fireNow, true);
          } catch (error) {
            reportError(error, {
              action: 'pruneActorLeases',
              peer,
              room: name,
            });
          }
        },
        { checkUnload: true, touchIdle: false }
      ).catch((error: unknown) => {
        reportError(error, {
          action: 'pruneActorLeases',
          peer,
          room: name,
        });
      });
    });
  };

  const { broadcastPresenceState, deliverPresenceState, setPresence } =
    createServerPresenceDelivery(deps, {
      armServerLeaseTimer,
      broadcastPresenceLeavePeer,
      broadcastPresenceToAll,
      deliverPresenceFrameToPeer,
      dropSelectionKeepMetadata,
      hasProjectedPresenceFields,
      hasVisiblePresence,
      hydrateSlotLeases,
      maskProjectedPresence,
      presenceDedupKey,
      presenceForRecipient,
      pruneRoomActorLeases,
      removeServerPresenceLease,
      stripProjectedPresenceFields,
    });

  return {
    advanceServerPresenceLeases,
    armServerLeaseTimer,
    broadcastPresenceLeavePeer,
    broadcastPresenceState,
    broadcastPresenceToAll,
    clearServerPresenceLeases,
    deliverPresenceFrameToPeer,
    deliverPresenceState,
    dropSelectionKeepMetadata,
    hasProjectedPresenceFields,
    hasVisiblePresence,
    hydrateSlotLeases,
    maskProjectedPresence,
    normalizeHydratedPresence,
    presenceDedupKey,
    presenceForRecipient,
    pruneRoomActorLeases,
    remapReservationThroughSteps,
    removeServerPresenceLease,
    setPresence,
    stripProjectedPresenceFields,
    stripSocketReservation,
  };
};
