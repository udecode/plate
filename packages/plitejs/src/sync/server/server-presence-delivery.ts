import { getInternalEditorLens } from '../../core/lens';
import { mapLensPresenceToCanonical } from '../../core/lens-change-project';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import { utf8ByteLength } from '../wire/chunking';
import { isPlainObject } from '../wire/json';
import {
  cloneWireSelection,
  encodePresenceServerFrame,
  isWireSelection,
  readLeaseReservation,
  readPresenceFollowPeerId,
  readPresenceMeta,
  readPresencePointer,
  readPresenceViewport,
  SYNC_MAX_PRESENCE_STATE_FRAME_BYTES,
  type SyncLeaseConflict,
  type SyncLeaseRange,
  type SyncLeaseReservation,
  type SyncPresenceMeta,
  type SyncPresencePeerState,
  type SyncPresencePointer,
  type SyncPresenceViewport,
  type SyncWireSelection,
} from '../wire/presence';
import { isGrantExpired, readSyncGrant, type SyncGrant } from './grant';
import {
  mapCanonicalReservationRangeToLens,
  mapLensReservationRangeToCanonical,
  verifyLensWritableBlock,
} from './lens-reservation';
import {
  SERVER_LEASE_ID_PATTERN,
  serverPresencePeerIdOf,
  DEFAULT_SERVER_PRESENCE_TTL_MS,
  MIN_SERVER_PRESENCE_TTL_MS,
  MAX_SERVER_PRESENCE_TTL_MS,
} from './server-helpers';
import type { ServerPresenceDeps } from './server-presence';
import type {
  LoadedRoom,
  Peer,
  ServerPresenceLease,
  Slot,
  SyncActorLeaseResult,
  SyncServerPresenceInput,
  SyncServerPresenceOptions,
} from './server-types';

export type ServerPresenceDeliveryHelpers = Readonly<{
  armServerLeaseTimer: (
    name: string,
    slot: Slot,
    lease: ServerPresenceLease,
    now: number
  ) => void;
  broadcastPresenceLeavePeer: (slot: Slot, peerId: string) => void;
  broadcastPresenceToAll: (slot: Slot, state: SyncPresencePeerState) => void;
  deliverPresenceFrameToPeer: (
    recipient: Peer,
    state: SyncPresencePeerState,
    room: LoadedRoom | null,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ) => void;
  dropSelectionKeepMetadata: (
    state: SyncPresencePeerState
  ) => SyncPresencePeerState;
  hasProjectedPresenceFields: (state: SyncPresencePeerState) => boolean;
  hasVisiblePresence: (state: SyncPresencePeerState) => boolean;
  hydrateSlotLeases: (name: string, slot: Slot, now: number) => Promise<void>;
  maskProjectedPresence: (
    state: SyncPresencePeerState,
    overrideVersion?: number
  ) => SyncPresencePeerState;
  presenceDedupKey: (state: SyncPresencePeerState) => string;
  presenceForRecipient: (
    state: SyncPresencePeerState,
    recipient: Peer,
    room: LoadedRoom | null | undefined,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ) => SyncPresencePeerState;
  pruneRoomActorLeases: (
    name: string,
    slot: Slot,
    now: number,
    notifyPeers: boolean
  ) => Promise<number>;
  removeServerPresenceLease: (
    name: string,
    slot: Slot,
    peerId: string,
    notifyPeers: boolean
  ) => boolean;
  stripProjectedPresenceFields: (
    state: SyncPresencePeerState
  ) => SyncPresencePeerState;
}>;

export const createServerPresenceDelivery = (
  deps: ServerPresenceDeps,
  helpers: ServerPresenceDeliveryHelpers
) => {
  const {
    enqueueSlotTurn,
    getCachedServerSchema,
    grantReadOptions,
    hostHooks,
    isProjectedGrant,
    live,
    maxActorLeases,
    nowMs,
    projectLensForRoom,
    projectRead,
    resolveGrantLens,
    schemaLenses,
    slotOf,
    storage,
    syncRoomOnPeek,
  } = deps;
  const {
    armServerLeaseTimer,
    broadcastPresenceLeavePeer,
    broadcastPresenceToAll,
    deliverPresenceFrameToPeer,
    hasVisiblePresence,
    presenceDedupKey,
    presenceForRecipient,
    removeServerPresenceLease,
  } = helpers;

  const deliverPresenceState = (
    slot: Slot,
    target: Peer,
    forceEmpty = false
  ) => {
    const now = nowMs();
    const activePeers: SyncPresencePeerState[] = [];
    const targetReadProjected =
      target.lens === null && isProjectedGrant(target.grant, slot.name);

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        lease.timer?.();
        slot.serverPresence.delete(peerId);
        continue;
      }
      if (
        lease.epoch !== null &&
        slot.room &&
        lease.epoch !== slot.room.epoch
      ) {
        continue;
      }
      const resolvedState: SyncPresencePeerState =
        slot.room &&
        lease.presence.selection === null &&
        lease.presence.version < slot.room.head
          ? { ...lease.presence, version: slot.room.head }
          : lease.presence;

      const projectedLease = presenceForRecipient(
        resolvedState,
        target,
        slot.room,
        slot.name,
        targetReadProjected
      );

      if (target.lens !== null && !hasVisiblePresence(projectedLease)) {
        continue;
      }
      activePeers.push(projectedLease);
      if (target.lens !== null || targetReadProjected) {
        target.lastDeliveredPresence.set(
          peerId,
          presenceDedupKey(projectedLease)
        );
      }
    }

    for (const other of [...slot.peers]) {
      if (other !== target && live(other, now) && other.presence !== null) {
        const projected = presenceForRecipient(
          other.presence,
          target,
          slot.room,
          slot.name,
          targetReadProjected
        );

        if (target.lens !== null && !hasVisiblePresence(projected)) {
          continue;
        }
        activePeers.push(projected);
        if (target.lens !== null || targetReadProjected) {
          target.lastDeliveredPresence.set(
            other.id,
            presenceDedupKey(projected)
          );
        }
      }
    }
    if ((activePeers.length > 0 || forceEmpty) && live(target, now)) {
      // Bound each `presence_state` frame to <= 256 KiB so rooms with many
      // leases/reservations never exceed Cloudflare DO's 1 MiB WebSocket cap.
      // `p:{"peers":[],"type":"presence_state"}` is 38 UTF-8 bytes.
      const firstBatch: SyncPresencePeerState[] = [];
      const overflow: SyncPresencePeerState[] = [];
      let batchBytes = 38;

      for (const peerState of activePeers) {
        const itemBytes = utf8ByteLength(JSON.stringify(peerState)) + 1;

        if (
          firstBatch.length === 0 ||
          batchBytes + itemBytes <= SYNC_MAX_PRESENCE_STATE_FRAME_BYTES
        ) {
          firstBatch.push(peerState);
          batchBytes += itemBytes;
        } else {
          overflow.push(peerState);
        }
      }

      target.sendRaw(
        encodePresenceServerFrame({
          peers: firstBatch,
          type: 'presence_state',
        })
      );
      for (const extra of overflow) {
        if (!live(target, now)) break;
        target.sendRaw(
          encodePresenceServerFrame({
            ...extra,
            type: 'presence',
          })
        );
      }
    }
  };

  const broadcastPresenceState = (
    slot: Slot,
    sender: Peer,
    state: SyncPresencePeerState
  ) => {
    const now = nowMs();
    let fullRaw: string | null = null;
    const expectedColdSchema =
      (sender.schema !== '' ? sender.schema : null) ??
      slot.lastKnownSchema ??
      getCachedServerSchema();

    for (const other of [...slot.peers]) {
      if (other === sender || !live(other, now)) continue;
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

  const setPresence = async (
    name: string,
    grant: SyncGrant,
    presence: SyncServerPresenceInput | null,
    options?: SyncServerPresenceOptions
  ): Promise<SyncActorLeaseResult> => {
    const initialNow = nowMs();
    const checkedGrant = readSyncGrant(grant, initialNow, grantReadOptions);

    if (!checkedGrant) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    let leaseId = 'default';
    let expectedGeneration: number | undefined;

    if (options !== undefined) {
      if (!isPlainObject(options)) {
        throw new TypeError('Invalid sync server presence options.');
      }
      if (options.leaseId !== undefined) {
        if (
          typeof options.leaseId !== 'string' ||
          !SERVER_LEASE_ID_PATTERN.test(options.leaseId)
        ) {
          throw new TypeError(
            'SyncServer.setPresence leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
          );
        }
        ({ leaseId } = options);
      }
      if (options.expectedGeneration !== undefined) {
        if (
          typeof options.expectedGeneration !== 'number' ||
          !Number.isSafeInteger(options.expectedGeneration) ||
          options.expectedGeneration < 0
        ) {
          throw new RangeError(
            'SyncServer.setPresence expectedGeneration must be a non-negative safe integer.'
          );
        }
        ({ expectedGeneration } = options);
      }
    }

    let parsedSelection: SyncWireSelection | null = null;
    let parsedMeta: SyncPresenceMeta | undefined;
    let parsedPointer: SyncPresencePointer | undefined;
    let parsedViewport: SyncPresenceViewport | undefined;
    let parsedFollowPeerId: string | undefined;
    let parsedReservation: SyncLeaseReservation | undefined;
    let ttlMs = DEFAULT_SERVER_PRESENCE_TTL_MS;
    let requestedVersion: number | undefined;
    let requestedEpoch: string | undefined;

    if (presence !== null) {
      if (!isPlainObject(presence)) {
        throw new TypeError('Invalid sync server presence payload.');
      }
      if (
        presence.selection !== undefined &&
        presence.selection !== null &&
        !isWireSelection(presence.selection)
      ) {
        throw new TypeError('Invalid sync server presence selection.');
      }
      parsedSelection = cloneWireSelection(presence.selection ?? null);

      if (presence.pointer !== undefined) {
        const checkedPointer = readPresencePointer(presence.pointer);

        if (!checkedPointer) {
          throw new TypeError('Invalid sync server presence pointer.');
        }
        parsedPointer = checkedPointer;
      }

      if (presence.viewport !== undefined) {
        const checkedViewport = readPresenceViewport(presence.viewport);

        if (!checkedViewport) {
          throw new TypeError('Invalid sync server presence viewport.');
        }
        parsedViewport = checkedViewport;
      }

      if (presence.followPeerId !== undefined) {
        const checkedFollow = readPresenceFollowPeerId(presence.followPeerId);

        if (!checkedFollow) {
          throw new TypeError('Invalid sync server presence followPeerId.');
        }
        parsedFollowPeerId = checkedFollow;
      }

      if (presence.reservation !== undefined) {
        const checkedReservation = readLeaseReservation(presence.reservation);

        if (!checkedReservation) {
          throw new TypeError('Invalid sync server presence reservation.');
        }
        parsedReservation = checkedReservation;
      }

      if (presence.meta !== undefined) {
        const checkedMeta = readPresenceMeta(presence.meta);

        if (!checkedMeta) {
          throw new TypeError('Invalid or oversized sync presence metadata.');
        }
        parsedMeta = checkedMeta;
      }

      if (presence.ttlMs !== undefined) {
        if (
          typeof presence.ttlMs !== 'number' ||
          !Number.isSafeInteger(presence.ttlMs) ||
          presence.ttlMs < MIN_SERVER_PRESENCE_TTL_MS ||
          presence.ttlMs > MAX_SERVER_PRESENCE_TTL_MS
        ) {
          throw new RangeError(
            `SyncServer.setPresence ttlMs must be an integer between ${MIN_SERVER_PRESENCE_TTL_MS} and ${MAX_SERVER_PRESENCE_TTL_MS}.`
          );
        }
        ({ ttlMs } = presence);
      }

      if (presence.version !== undefined) {
        if (
          typeof presence.version !== 'number' ||
          !Number.isSafeInteger(presence.version) ||
          presence.version < 0
        ) {
          throw new RangeError(
            'SyncServer.setPresence version must be a non-negative safe integer.'
          );
        }
        requestedVersion = presence.version;
      }

      if (presence.epoch !== undefined) {
        if (typeof presence.epoch !== 'string' || presence.epoch.length === 0) {
          throw new TypeError(
            'SyncServer.setPresence epoch must be a non-empty string.'
          );
        }
        requestedEpoch = presence.epoch;
      }
    }

    const peerId = serverPresencePeerIdOf(checkedGrant.actor, leaseId);

    if (parsedFollowPeerId !== undefined && parsedFollowPeerId === peerId) {
      throw new RangeError(
        'SyncServer.setPresence followPeerId cannot equal own lease peer ID.'
      );
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async (): Promise<SyncActorLeaseResult> => {
        const now = nowMs();

        if (presence === null) {
          const removed = await storage.removeActorLease(
            name,
            peerId,
            expectedGeneration
          );

          if (!removed.ok) {
            return {
              actualGeneration: removed.actualGeneration,
              ok: false,
              reason: 'generation',
            };
          }
          const hadCached = removeServerPresenceLease(name, slot, peerId, true);

          if (removed.removed && !hadCached) {
            broadcastPresenceLeavePeer(slot, peerId);
          }

          return { lease: null, ok: true };
        }

        if (isGrantExpired(checkedGrant, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const expiresAt = Math.min(
          now + ttlMs,
          checkedGrant.expiresAt ?? Number.POSITIVE_INFINITY
        );

        if (expiresAt <= now) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        if (requestedEpoch !== undefined) {
          const peekedRoom = slot.room ? null : await storage.peek(name);
          const loadedEpoch = slot.room?.epoch ?? peekedRoom?.epoch ?? null;

          if (loadedEpoch !== null && requestedEpoch !== loadedEpoch) {
            const currentCached = slot.serverPresence.get(peerId);

            return {
              actualGeneration:
                currentCached && currentCached.expiresAt > now
                  ? currentCached.generation
                  : null,
              ok: false,
              reason: 'epoch',
            };
          }
        }

        const lensResolved = resolveGrantLens(name, checkedGrant);

        if (!lensResolved.ok) {
          throw lensResolved.error;
        }

        const activeLens = lensResolved.lens;
        let effectiveSelection: SyncWireSelection | null = null;
        let effectiveMeta: SyncPresenceMeta | undefined;
        let effectivePointer: SyncPresencePointer | undefined;
        let effectiveViewport: SyncPresenceViewport | undefined;
        let effectiveFollowPeerId: string | undefined;
        let effectiveReservation: SyncLeaseReservation | undefined;
        let expectedLeaseEpoch: string | undefined = requestedEpoch;
        let expectedLeaseRevision: number | undefined;
        let activeLensSnapshot: LensProjectionSnapshot | null = null;
        let callerLensReservation: SyncLeaseReservation | undefined;
        let effectiveVersion: number;

        const currentGeneration = (): number | null => {
          const cached = slot.serverPresence.get(peerId);

          return cached && cached.expiresAt > now ? cached.generation : null;
        };

        if (parsedReservation !== undefined && checkedGrant.access === 'read') {
          return {
            actualGeneration: currentGeneration(),
            ok: false,
            reason: 'grant',
          };
        }

        if (activeLens !== null) {
          if (parsedReservation !== undefined) {
            const internalLens = getInternalEditorLens(activeLens);

            if (
              internalLens.readOnly ||
              internalLens.stages.some(
                (stage) => stage.blocks?.readOnly === true
              )
            ) {
              return {
                actualGeneration: currentGeneration(),
                ok: false,
                reason: 'grant',
              };
            }
          }

          if (parsedSelection !== null || parsedReservation !== undefined) {
            const peeked = await storage.peek(name);

            if (!slot.room && !peeked) {
              if (parsedSelection !== null) {
                throw new TypeError(
                  'SyncServer.setPresence cannot map a projected lens selection on an absent room.'
                );
              }

              return {
                actualGeneration: currentGeneration(),
                ok: false,
                reason: 'grant',
              };
            }
            await syncRoomOnPeek(name, slot, peeked);
            if (!slot.room) {
              throw new Error(`Room ${name} failed to load.`);
            }
            if (
              requestedEpoch !== undefined &&
              requestedEpoch !== slot.room.epoch
            ) {
              return {
                actualGeneration: currentGeneration(),
                ok: false,
                reason: 'epoch',
              };
            }
            if (
              parsedSelection !== null &&
              requestedVersion !== undefined &&
              requestedVersion !== slot.room.head
            ) {
              throw new RangeError(
                'SyncServer.setPresence projected selection version does not match current room head.'
              );
            }
            const proj = projectLensForRoom(
              slot.room,
              checkedGrant,
              activeLens
            );

            if (!proj.ok) {
              throw proj.error;
            }
            activeLensSnapshot = proj.snapshot;
            if (parsedSelection !== null) {
              effectiveSelection = mapLensPresenceToCanonical(
                proj.snapshot,
                parsedSelection
              );
            }
            if (parsedReservation !== undefined) {
              if (parsedReservation.blocks) {
                for (const blockId of parsedReservation.blocks) {
                  if (
                    !verifyLensWritableBlock(
                      slot.room.editor,
                      activeLens,
                      proj.snapshot,
                      blockId
                    )
                  ) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                }
              }

              let mappedRanges: readonly SyncLeaseRange[] | undefined;

              if (parsedReservation.ranges) {
                const nextRanges: SyncLeaseRange[] = [];

                for (const range of parsedReservation.ranges) {
                  const verified = verifyLensWritableBlock(
                    slot.room.editor,
                    activeLens,
                    proj.snapshot,
                    range.blockId
                  );

                  if (!verified) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                  const mapped = mapLensReservationRangeToCanonical(
                    proj.snapshot,
                    verified.root,
                    range
                  );

                  if (!mapped) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                  nextRanges.push(mapped);
                }
                mappedRanges = nextRanges;
              }

              effectiveReservation =
                readLeaseReservation({
                  ...(parsedReservation.blocks === undefined
                    ? {}
                    : { blocks: parsedReservation.blocks }),
                  ...(parsedReservation.mode === undefined
                    ? {}
                    : { mode: parsedReservation.mode }),
                  ...(mappedRanges === undefined
                    ? {}
                    : { ranges: mappedRanges }),
                }) ?? undefined;
              if (!effectiveReservation) {
                return {
                  actualGeneration: currentGeneration(),
                  ok: false,
                  reason: 'grant',
                };
              }
              callerLensReservation = parsedReservation;
              // Fence lens reservation authorization atomically against concurrent
              // room resets or edits in storage.putActorLease.
              expectedLeaseEpoch = slot.room.epoch;
              expectedLeaseRevision = slot.room.revision;
            }
            effectiveVersion = slot.room.head;
          } else {
            effectiveSelection = null;
            effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
          }
          effectiveMeta =
            checkedGrant.access !== 'read' &&
            (effectiveSelection !== null || effectiveReservation !== undefined)
              ? parsedMeta
              : undefined;
          effectivePointer = undefined;
          effectiveViewport = undefined;
          effectiveFollowPeerId = undefined;
        } else if (projectRead && checkedGrant.access === 'read') {
          effectiveSelection = null;
          effectiveMeta = undefined;
          effectivePointer = undefined;
          effectiveViewport = undefined;
          effectiveFollowPeerId = undefined;
          effectiveReservation = undefined;
          effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
        } else {
          effectiveSelection = parsedSelection;
          effectiveMeta = parsedMeta;
          effectivePointer = parsedPointer;
          effectiveViewport = parsedViewport;
          effectiveFollowPeerId = parsedFollowPeerId;
          effectiveReservation = parsedReservation;
          if (effectiveSelection !== null) {
            const resolvedVersion = requestedVersion ?? slot.room?.head ?? null;

            if (resolvedVersion === null) {
              throw new TypeError(
                'SyncServer.setPresence requires version when selection is non-null on an unloaded room.'
              );
            }
            effectiveVersion = resolvedVersion;
          } else {
            effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
          }
        }

        const nextPresence: SyncPresencePeerState = {
          actor: checkedGrant.actor,
          ...(effectiveFollowPeerId === undefined
            ? {}
            : { followPeerId: effectiveFollowPeerId }),
          ...(effectiveMeta === undefined ? {} : { meta: effectiveMeta }),
          peer: peerId,
          ...(effectivePointer === undefined
            ? {}
            : { pointer: effectivePointer }),
          ...(effectiveReservation === undefined
            ? {}
            : { reservation: effectiveReservation }),
          selection: effectiveSelection,
          version: effectiveVersion,
          ...(effectiveViewport === undefined
            ? {}
            : { viewport: effectiveViewport }),
        };
        const storedEpoch = requestedEpoch ?? slot.room?.epoch ?? null;
        const putResult = await storage.putActorLease(name, {
          actor: checkedGrant.actor,
          epoch: storedEpoch,
          ...(expectedLeaseEpoch === undefined
            ? {}
            : { expectedEpoch: expectedLeaseEpoch }),
          ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
          ...(expectedLeaseRevision === undefined
            ? {}
            : { expectedRevision: expectedLeaseRevision }),
          expiresAt,
          leaseId,
          maxLeases: maxActorLeases,
          now,
          peer: peerId,
          presence: nextPresence,
          ...(effectiveReservation === undefined
            ? {}
            : { reservation: effectiveReservation }),
          ttlMs,
        });

        if (!putResult.ok) {
          if (putResult.reason === 'limit') {
            throw new RangeError(
              `SyncServer.setPresence supports at most ${maxActorLeases} active leases per room.`
            );
          }
          if (putResult.reason === 'conflict') {
            const lensSnap = activeLensSnapshot;
            const conflicts: readonly SyncLeaseConflict[] =
              lensSnap === null
                ? putResult.conflicts
                : Object.freeze(
                    putResult.conflicts.map((conflict) => {
                      if (!conflict.ranges || conflict.ranges.length === 0) {
                        return conflict;
                      }
                      const blockSet = conflict.blocks
                        ? new Set(conflict.blocks)
                        : new Set<string>();
                      const lensRanges: SyncLeaseRange[] = [];

                      for (const range of conflict.ranges) {
                        const projected = mapCanonicalReservationRangeToLens(
                          lensSnap,
                          range
                        );

                        if (projected.maskedOnly) {
                          blockSet.add(range.blockId);
                        } else {
                          lensRanges.push(...projected.ranges);
                        }
                      }

                      const blocks =
                        blockSet.size > 0
                          ? Object.freeze([...blockSet].sort())
                          : undefined;

                      return Object.freeze({
                        actor: conflict.actor,
                        ...(blocks === undefined ? {} : { blocks }),
                        expiresAt: conflict.expiresAt,
                        leaseId: conflict.leaseId,
                        peer: conflict.peer,
                        ...(lensRanges.length > 0
                          ? { ranges: Object.freeze(lensRanges) }
                          : {}),
                      });
                    })
                  );

            return {
              actualGeneration: putResult.actualGeneration,
              conflicts,
              ok: false,
              reason: 'conflict',
            };
          }
          if (putResult.reason === 'epoch') {
            return {
              actualGeneration: putResult.actualGeneration,
              ok: false,
              reason: 'epoch',
            };
          }

          return {
            actualGeneration: putResult.actualGeneration,
            ok: false,
            reason: 'generation',
          };
        }

        const existing = slot.serverPresence.get(peerId);

        if (existing) existing.timer?.();

        const nextLease: ServerPresenceLease = {
          actor: putResult.lease.actor,
          epoch: putResult.lease.epoch,
          expiresAt: putResult.lease.expiresAt,
          generation: putResult.lease.generation,
          peer: putResult.lease.peer,
          presence: putResult.lease.presence,
          renewedAt: putResult.lease.renewedAt,
        };

        slot.serverPresence.set(peerId, nextLease);
        armServerLeaseTimer(name, slot, nextLease, now);
        void hostHooks?.onLeaseDeadline?.(name, nextLease.expiresAt);
        broadcastPresenceToAll(slot, nextLease.presence);

        if (
          activeLensSnapshot !== null &&
          callerLensReservation !== undefined
        ) {
          return {
            lease: Object.freeze({
              ...putResult.lease,
              presence: Object.freeze({
                ...putResult.lease.presence,
                reservation: callerLensReservation,
              }),
              reservation: callerLensReservation,
            }),
            ok: true,
          };
        }

        return { lease: putResult.lease, ok: true };
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  return {
    broadcastPresenceState,
    deliverPresenceState,
    setPresence,
  };
};
