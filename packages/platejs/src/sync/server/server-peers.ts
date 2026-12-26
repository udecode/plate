import { cloneValue, type DocumentValue } from '../../core';
import { cloneDocument } from '../../core/clone';
import {
  getOrInit,
  isFunction,
  isObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import type { SyncRoomEvent } from '../contracts';
import type { WireEnvelopeV4 } from '../wire';
import {
  parsePresence,
  type PresencePayload,
  projectPresenceSelection,
} from './presence';
import type { SyncServerRoom } from './room';
import { isTrustedSyncRoomGrant } from './room-guards';
import {
  createPresenceViewProjector,
  projectEnvelopeForPeer,
  resolvePeerLens,
} from './server-lens-policy';
import type { RoomStore } from './server-storage';
import {
  formatLeavePresenceFrame,
  grantFrameFields,
  isActiveGrant,
  isActivePeer,
  isThenable,
  type RegisteredPeer,
  type RoomPresenceEntry,
  safeCloseConn,
  sendJson,
  type SyncBroadcastMatch,
  type SyncDisconnectFilter,
  type SyncPeerConnection,
  type SyncPeerInfo,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerOptions,
  tryIgnore,
} from './server-types';
import type {
  SyncAdmitCallOptions,
  SyncGrant,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export type PeerRegistry = ReturnType<typeof createPeerRegistry>;

export function createPeerRegistry(
  options: SyncServerOptions,
  effectiveLensResolver: SyncServerRoomOptions['lens'],
  roomStore: RoomStore
) {
  const connections = new Map<string, Map<string, RegisteredPeer>>();
  const roomPresence = new Map<string, Map<string, RoomPresenceEntry>>();
  const presenceView = createPresenceViewProjector();
  let projectionTokenSeq = 0;

  const nextProjectionToken = (
    epoch: string,
    revision: number,
    peerId: string
  ): string => `pt_${epoch}_${revision}_${peerId}_${(projectionTokenSeq += 1)}`;

  const getRoomPeers = (roomName: string) => [
    ...(connections.get(roomName)?.values() ?? []),
  ];
  const getPeerActor = (peer: RegisteredPeer): string =>
    peer.grant?.actor ?? peer.actorId ?? peer.conn.id;
  const matchesPeerActor = (peer: RegisteredPeer, actor: string): boolean =>
    peer.grant
      ? peer.grant.actor === actor
      : peer.actorId === actor || peer.conn.id === actor;
  const findRegisteredPeer = (
    roomName: string,
    peerId: string
  ): RegisteredPeer | undefined => connections.get(roomName)?.get(peerId);
  const deletePresenceEntry = (roomName: string, key: string) => {
    const active = roomPresence.get(roomName);
    if (!active) return;
    active.delete(key);
    if (!active.size) roomPresence.delete(roomName);
  };
  const sendOrEvict = (
    roomName: string,
    peer: RegisteredPeer,
    msg: string | WireEnvelopeV4
  ): boolean => {
    try {
      peer.conn.send(msg);
      return true;
    } catch {
      evictPeer(roomName, peer, false);
      return false;
    }
  };
  const buildAuthReq = (
    room: string,
    src?: Readonly<{
      readonly grant?: SyncGrant;
      readonly headers?: Readonly<Record<string, string | undefined>>;
      readonly token?: string;
    }>,
    includeActor = false
  ): SyncRequest => ({
    room,
    ...(src?.headers && { headers: src.headers }),
    ...(src?.token !== undefined && { token: src.token }),
    ...(src?.grant && {
      ...(includeActor && { actor: src.grant.actor }),
      grant: src.grant,
    }),
  });

  const evictPeer = (
    roomName: string,
    peer: RegisteredPeer,
    closeConn = true,
    closeCode?: number,
    closeReason?: string
  ) => {
    const wasAuthorized = peer.authorized && !peer.closed;
    peer.closed = true;
    peer.authorized = false;
    peer.pendingGrantUpdates = undefined;
    const roomPeers = connections.get(roomName);
    if (roomPeers && roomPeers.get(peer.conn.id) === peer) {
      roomPeers.delete(peer.conn.id);
      deletePresenceEntry(roomName, peer.conn.id);
      if (!roomPeers.size) {
        connections.delete(roomName);
        roomPresence.delete(roomName);
        roomStore.maybeUnloadRoom(roomName);
      }
    }
    if (wasAuthorized && roomPeers?.size) {
      const leaveFrame = formatLeavePresenceFrame(peer.conn.id);
      for (const other of [...roomPeers.values()]) {
        if (!isActivePeer(other, roomName)) continue;
        try {
          other.conn.send(leaveFrame);
        } catch {
          safeCloseConn(other.conn);
        }
      }
    }
    if (closeConn) safeCloseConn(peer.conn, closeCode, closeReason);
  };

  const registerPeer = (roomName: string, entry: RegisteredPeer) => {
    const roomPeers = getOrInit(connections, roomName, () => new Map());
    const existing = roomPeers.get(entry.conn.id);
    roomPeers.set(entry.conn.id, entry);
    if (existing && existing !== entry) evictPeer(roomName, existing, true);
  };

  const deliverPresenceToPeer = (
    roomName: string,
    peer: RegisteredPeer,
    entry: { actor: string; leaseId: string; payload: PresencePayload | null },
    snapshot: () => { revision: number; value: DocumentValue },
    sender?: { lens: ReturnType<typeof resolvePeerLens>['lens'] }
  ): void => {
    if (!isActivePeer(peer, roomName)) return;
    const resolved = resolvePeerLens(effectiveLensResolver, peer, roomName);
    if (!resolved.allowed) return;

    const { actor, leaseId, payload } = entry;
    const projected = Boolean(sender?.lens || resolved.lens);
    let selection = payload?.selection;
    let version = payload?.version;
    if (payload && (projected || !sender)) {
      const { revision, value } = snapshot();
      version ??= revision;
      if (selection) {
        try {
          selection = projectPresenceSelection(
            selection,
            presenceView(value, sender?.lens),
            presenceView(value, resolved.lens)
          );
          if (!selection) return;
        } catch {
          return;
        }
      }
    }
    const frame = payload
      ? {
          ...(projected ? {} : payload),
          actor,
          peer: leaseId,
          selection: projected ? (selection ?? null) : selection,
          version,
        }
      : { actor, peer: leaseId, removed: true, selection: null };
    sendOrEvict(roomName, peer, `p:${JSON.stringify(frame)}`);
  };

  const sanitizeCallOpts = (
    callOpts: SyncServerCallOptions | undefined
  ): SyncServerCallOptions | undefined => {
    if (!callOpts) return undefined;
    const { now: _droppedNow, ...withoutNow } = callOpts;
    if (effectiveLensResolver && withoutNow.lens !== undefined) {
      const { lens: _droppedLens, ...rest } = withoutNow;
      return rest;
    }
    return withoutNow;
  };

  const resolveAuthorizedGrant = async (
    roomName: string,
    req: SyncRequest,
    fallbackGrant?: SyncGrant
  ): Promise<SyncGrant | null> => {
    if (isTrustedSyncRoomGrant(fallbackGrant)) {
      return isActiveGrant(fallbackGrant, roomName) ? fallbackGrant : null;
    }
    if (options.authorize) {
      try {
        const resolved = await options.authorize(req);
        return isActiveGrant(resolved, roomName) ? resolved : null;
      } catch {
        return null;
      }
    }
    return fallbackGrant !== undefined && isActiveGrant(fallbackGrant, roomName)
      ? fallbackGrant
      : null;
  };

  const emptySnapshot = (r: SyncServerRoom) => ({
    revision: r.getRevision(),
    value: { children: [] } as DocumentValue,
  });

  const buildPeerSnapshotOpts = (
    resolvedRoom: string,
    registeredPeer: RegisteredPeer,
    safeOpts: SyncServerCallOptions
  ): SyncAdmitCallOptions | null => {
    if (
      registeredPeer.closed ||
      !registeredPeer.authorized ||
      findRegisteredPeer(resolvedRoom, registeredPeer.conn.id) !==
        registeredPeer
    ) {
      return null;
    }
    const { grant: _g, headers: _h, peerId: _p, token: _t, ...rest } = safeOpts;
    const lensPatch =
      !effectiveLensResolver && registeredPeer.conn.lens !== undefined
        ? { lens: registeredPeer.conn.lens }
        : {};
    if (registeredPeer.grant) {
      return isActiveGrant(registeredPeer.grant, resolvedRoom)
        ? {
            ...rest,
            ...lensPatch,
            grant: registeredPeer.grant,
            room: resolvedRoom,
          }
        : null;
    }
    return options.authorize
      ? null
      : { ...rest, ...lensPatch, room: resolvedRoom };
  };

  const snapshotForGrant = (
    r: SyncServerRoom,
    resolvedRoom: string,
    safeOpts: SyncServerCallOptions | undefined,
    grant: unknown
  ) =>
    isActiveGrant(grant, resolvedRoom)
      ? r.getSnapshot({ ...safeOpts, grant, room: resolvedRoom })
      : emptySnapshot(r);

  const getSnapshotAsync: SyncServer['getSnapshotAsync'] = (
    roomName,
    callOpts
  ) => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    return roomStore.enqueueRoom(resolvedRoom, async () => {
      const r = await roomStore.ensureRoomLoaded(resolvedRoom);
      if (safeOpts?.peerId !== undefined) {
        const peer = findRegisteredPeer(resolvedRoom, safeOpts.peerId);
        if (!peer || peer.closed) return emptySnapshot(r);
        if (!peer.authorized && peer.authPromise) await peer.authPromise;
        const peerOpts = buildPeerSnapshotOpts(resolvedRoom, peer, safeOpts);
        return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
      }
      if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
        const grant = await resolveAuthorizedGrant(
          resolvedRoom,
          buildAuthReq(resolvedRoom, safeOpts),
          safeOpts?.grant
        );
        return snapshotForGrant(r, resolvedRoom, safeOpts, grant);
      }
      return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
    });
  };

  const getSnapshot: SyncServer['getSnapshot'] = (roomName, callOpts) => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    if (options.storage && !roomStore.isRoomLoaded(resolvedRoom)) {
      return getSnapshotAsync(resolvedRoom, safeOpts);
    }
    const r = roomStore.getRoom(resolvedRoom);
    if (safeOpts?.peerId !== undefined) {
      const peer = findRegisteredPeer(resolvedRoom, safeOpts.peerId);
      if (!peer || peer.closed) return emptySnapshot(r);
      if (!peer.authorized && peer.authPromise) {
        return getSnapshotAsync(resolvedRoom, safeOpts);
      }
      const peerOpts = buildPeerSnapshotOpts(resolvedRoom, peer, safeOpts);
      return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
    }
    if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
      try {
        const resolved = options.authorize(
          buildAuthReq(resolvedRoom, safeOpts)
        );
        if (isThenable(resolved)) {
          return Promise.resolve(resolved).then(
            (grant) => snapshotForGrant(r, resolvedRoom, safeOpts, grant),
            () => emptySnapshot(r)
          );
        }
        return snapshotForGrant(r, resolvedRoom, safeOpts, resolved);
      } catch {
        return emptySnapshot(r);
      }
    }
    return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
  };

  const listPeers = (roomName?: string): readonly SyncPeerInfo[] => {
    const out: SyncPeerInfo[] = [];
    for (const rName of roomName !== undefined
      ? [roomName]
      : [...connections.keys()]) {
      for (const peer of connections.get(rName)?.values() ?? []) {
        if (peer.closed || !peer.authorized) continue;
        const actor = getPeerActor(peer);
        out.push({
          actor,
          grant: peer.grant
            ? cloneValue(peer.grant)
            : { access: 'read', actor },
          id: peer.conn.id,
          peerId: peer.conn.id,
          room: rName,
        });
      }
    }
    return out;
  };

  const disconnect = (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter | ((grant: SyncGrant) => boolean)
  ): Promise<number> => {
    let count = 0;
    const closeMatching = (
      roomName: string,
      pred: (peer: RegisteredPeer) => boolean
    ) => {
      for (const peer of getRoomPeers(roomName)) {
        if (pred(peer)) {
          evictPeer(roomName, peer, true, 4403, 'revoked');
          count += 1;
        }
      }
    };

    if (isFunction(filter)) {
      closeMatching(roomOrPeerId, (peer) => {
        if (!peer.grant) return false;
        try {
          return Boolean(filter(peer.grant));
        } catch {
          return false;
        }
      });
    } else if (filter) {
      closeMatching(
        roomOrPeerId,
        (peer) =>
          (filter.actor === undefined ||
            matchesPeerActor(peer, filter.actor)) &&
          (filter.peerId === undefined || peer.conn.id === filter.peerId)
      );
    } else if (
      connections.get(roomOrPeerId)?.size ||
      roomStore.hasRoom(roomOrPeerId)
    ) {
      closeMatching(roomOrPeerId, () => true);
    } else {
      for (const [rName, peers] of [...connections.entries()]) {
        const found = peers.get(roomOrPeerId);
        if (found) {
          evictPeer(rName, found, true, 4403, 'revoked');
          count += 1;
        }
      }
    }
    return Promise.resolve(count);
  };

  const updateGrant = (
    roomName: string,
    filter: SyncDisconnectFilter,
    grant: SyncGrant
  ): Promise<number> => {
    const hasActor = Boolean(nonEmptyString(filter?.actor));
    const hasPeer = Boolean(nonEmptyString(filter?.peerId));
    if ((!hasActor && !hasPeer) || !isActiveGrant(grant, roomName)) {
      return Promise.resolve(0);
    }
    if (!connections.get(roomName)) return Promise.resolve(0);
    const epoch = roomStore.getRoomEpoch(roomName);
    const persisted = roomStore.getExistingRoom(roomName)?.getPersistedState();
    let updated = 0;
    for (const peer of getRoomPeers(roomName)) {
      if (peer.closed) continue;
      if (!peer.authorized) {
        if (hasPeer && peer.conn.id !== filter.peerId) continue;
        peer.pendingGrantUpdates ??= [];
        peer.pendingGrantUpdates.push({
          ...(hasActor && { actor: filter.actor }),
          grant: cloneValue(grant),
        });
        if (hasPeer && (!hasActor || peer.conn.grant?.actor === filter.actor)) {
          updated += 1;
        }
        continue;
      }
      if (
        (hasActor && !matchesPeerActor(peer, filter.actor as string)) ||
        (hasPeer && peer.conn.id !== filter.peerId)
      ) {
        continue;
      }
      const nextGrant = cloneValue(grant);
      peer.grant = nextGrant;
      peer.actorId = nextGrant.actor;
      const resolved = resolvePeerLens(effectiveLensResolver, peer, roomName);
      const isProjected = Boolean(resolved.allowed && resolved.lens);
      const rotatedToken = isProjected
        ? nextProjectionToken(epoch, persisted?.revision ?? 0, peer.conn.id)
        : undefined;
      peer.lastProjectionToken = rotatedToken;
      if (isProjected && resolved.lens && persisted) {
        peer.lastCanonicalDoc = cloneDocument(persisted.value);
        peer.lastProjectedDoc = resolved.lens.projectValue(
          cloneDocument(persisted.value)
        );
      } else {
        peer.lastCanonicalDoc = undefined;
        peer.lastProjectedDoc = undefined;
      }
      tryIgnore(() => peer.conn.onGrantUpdate?.(cloneValue(nextGrant)));
      try {
        sendJson(peer.conn, {
          ...grantFrameFields(nextGrant),
          ...(isProjected && {
            projected: true,
            projectionToken: rotatedToken,
          }),
          room: roomName,
          type: 'grant',
        });
      } catch {
        safeCloseConn(peer.conn);
      }
      updated += 1;
    }
    return Promise.resolve(updated);
  };

  const resolveHandshakeGrant = async (
    peer: RegisteredPeer,
    request: SyncRequest,
    result:
      | Promise<SyncGrant | null>
      | SyncGrant
      | null = resolveAuthorizedGrant(request.room, request)
  ): Promise<SyncGrant | null> => {
    const pending = { retry: false };
    peer.pendingAuthorization = pending;
    try {
      const initial = await result;
      if (peer.closed || !isActiveGrant(initial, request.room)) return null;
      if (!pending.retry) return initial;
      const fresh = await resolveAuthorizedGrant(request.room, request);
      return fresh?.actor === initial.actor ? fresh : null;
    } finally {
      peer.pendingAuthorization = undefined;
    }
  };

  const registerPeerConnWithEntry = (
    conn: SyncPeerConnection,
    deferAuthIfNoCredentials = false
  ): { readonly disconnect: () => void; readonly entry: RegisteredPeer } => {
    const entry: RegisteredPeer = {
      authorized: false,
      closed: false,
      conn,
      grant: undefined,
    };

    const rejectUnauthorized = () => {
      entry.closed = true;
      entry.authorized = false;
      tryIgnore(() =>
        sendJson(conn, {
          message: 'Unauthorized sync connection.',
          reason: 'unauthorized',
          type: 'error',
        })
      );
      evictPeer(conn.room, entry, true, 4401, 'unauthorized');
    };

    const authorizeEntry = (nextGrant: SyncGrant | undefined) => {
      entry.grant = nextGrant;
      entry.actorId = nextGrant?.actor;
      entry.authorized = true;
      registerPeer(conn.room, entry);
    };

    if (isTrustedSyncRoomGrant(conn.grant)) {
      if (!isActiveGrant(conn.grant, conn.room)) {
        rejectUnauthorized();
        return { disconnect: () => {}, entry };
      }
      authorizeEntry(conn.grant);
    } else if (options.authorize) {
      const hasConnectCredentials =
        conn.token !== undefined ||
        conn.grant !== undefined ||
        conn.headers !== undefined;
      if (deferAuthIfNoCredentials && !hasConnectCredentials) {
        registerPeer(conn.room, entry);
      } else {
        const req = buildAuthReq(conn.room, conn, true);
        try {
          const authResult = options.authorize(req);
          if (isThenable(authResult)) {
            registerPeer(conn.room, entry);
            entry.authPromise = resolveHandshakeGrant(
              entry,
              req,
              authResult
            ).then((resolved) => {
              if (entry.closed || !isActiveGrant(resolved, conn.room)) {
                rejectUnauthorized();
                return;
              }
              let finalGrant = cloneValue(resolved);
              let grantUpdated = false;
              for (const pending of entry.pendingGrantUpdates ?? []) {
                if (
                  pending.actor === undefined ||
                  finalGrant.actor === pending.actor
                ) {
                  finalGrant = cloneValue(pending.grant);
                  grantUpdated = true;
                }
              }
              entry.pendingGrantUpdates = undefined;
              if (entry.closed || !isActiveGrant(finalGrant, conn.room)) {
                rejectUnauthorized();
                return;
              }
              entry.grant = finalGrant;
              entry.actorId = finalGrant.actor;
              entry.authorized = true;
              if (grantUpdated) {
                tryIgnore(() => conn.onGrantUpdate?.(cloneValue(finalGrant)));
              }
            }, rejectUnauthorized);
          } else if (isActiveGrant(authResult, conn.room)) {
            authorizeEntry(cloneValue(authResult));
          } else {
            rejectUnauthorized();
            return { disconnect: () => {}, entry };
          }
        } catch {
          rejectUnauthorized();
          return { disconnect: () => {}, entry };
        }
      }
    } else {
      if (conn.grant !== undefined && !isActiveGrant(conn.grant, conn.room)) {
        rejectUnauthorized();
        return { disconnect: () => {}, entry };
      }
      authorizeEntry(conn.grant ? cloneValue(conn.grant) : undefined);
    }

    if (options.storage && !roomStore.isRoomLoaded(conn.room)) {
      void roomStore
        .enqueueRoom(conn.room, () => roomStore.hydrateRoomIfPresent(conn.room))
        .catch(() => {});
    }

    return {
      disconnect: () => evictPeer(conn.room, entry, false),
      entry,
    };
  };

  const broadcast = ((
    matchOrRoom:
      | Readonly<{ readonly actorId?: string; readonly room: string }>
      | string,
    envelopeOrEvent: WireEnvelopeV4 | SyncRoomEvent,
    optionalMatch?: SyncBroadcastMatch
  ): number | Promise<void> => {
    if (isString(matchOrRoom)) {
      const roomName = roomStore.resolveRoomName(matchOrRoom);
      if (!connections.get(roomName)) return Promise.resolve();
      const serialized = JSON.stringify({
        event: envelopeOrEvent,
        type: 'event',
      });
      for (const peer of getRoomPeers(roomName)) {
        if (!isActivePeer(peer, roomName)) continue;
        const resolvedPeer = resolvePeerLens(
          effectiveLensResolver,
          peer,
          roomName
        );
        if (!resolvedPeer.allowed) continue;
        if (optionalMatch === undefined && resolvedPeer.lens) continue;
        if (isFunction(optionalMatch)) {
          const peerGrant: SyncGrant = peer.grant ?? {
            access: 'read',
            actor: getPeerActor(peer),
          };
          let allowed = false;
          try {
            allowed = Boolean(optionalMatch(peerGrant, peer.conn.id));
          } catch {
            allowed = false;
          }
          if (!allowed) continue;
        } else if (optionalMatch) {
          const targetActor = optionalMatch.actor ?? optionalMatch.actorId;
          const targetPeer = optionalMatch.peer ?? optionalMatch.peerId;
          if (
            (targetActor !== undefined &&
              !matchesPeerActor(peer, targetActor)) ||
            (targetPeer !== undefined && peer.conn.id !== targetPeer)
          ) {
            continue;
          }
        }
        sendOrEvict(roomName, peer, serialized);
      }
      return Promise.resolve();
    }

    const envelope = envelopeOrEvent as WireEnvelopeV4;
    let count = 0;
    for (const peer of getRoomPeers(matchOrRoom.room)) {
      if (
        !peer.authorized ||
        peer.closed ||
        (matchOrRoom.actorId && !matchesPeerActor(peer, matchOrRoom.actorId))
      ) {
        continue;
      }
      const payload = projectEnvelopeForPeer(
        effectiveLensResolver,
        peer,
        matchOrRoom.room,
        envelope,
        null,
        null
      );
      if (payload && sendOrEvict(matchOrRoom.room, peer, payload)) count += 1;
    }
    return count;
  }) as SyncServer['broadcast'];

  const setPresence: SyncServer['setPresence'] = async (
    roomName,
    grantOrOptions,
    payload,
    presenceOptions
  ) => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    const grantFromOpts =
      'grant' in grantOrOptions && isObj(grantOrOptions.grant)
        ? (grantOrOptions.grant as SyncGrant)
        : undefined;
    const actor =
      'actor' in grantOrOptions && isString(grantOrOptions.actor)
        ? grantOrOptions.actor
        : (grantFromOpts?.actor ?? 'server');
    const leaseId = isString(presenceOptions?.leaseId)
      ? presenceOptions.leaseId
      : actor;
    let clonedPayload: PresencePayload | null = null;
    if (payload != null) {
      try {
        clonedPayload = parsePresence(JSON.stringify(payload));
      } catch {
        return;
      }
      if (!clonedPayload) return;
    }
    if (clonedPayload === null) {
      deletePresenceEntry(resolvedRoom, leaseId);
    } else {
      getOrInit(roomPresence, resolvedRoom, () => new Map()).set(leaseId, {
        actor,
        leaseId,
        payload: clonedPayload,
      });
    }
    const roomPeers = getRoomPeers(resolvedRoom);
    if (!roomPeers.length) return;
    const r =
      options.storage && !roomStore.isRoomLoaded(resolvedRoom)
        ? await roomStore.enqueueRoom(resolvedRoom, () =>
            roomStore.ensureRoomLoaded(resolvedRoom)
          )
        : roomStore.getRoom(resolvedRoom);
    const persisted = r.getRawSnapshot();
    for (const peer of roomPeers) {
      deliverPresenceToPeer(
        resolvedRoom,
        peer,
        { actor, leaseId, payload: clonedPayload },
        () => persisted
      );
    }
  };

  return {
    broadcast,
    broadcastCommitted: (
      roomName: string,
      committed: WireEnvelopeV4,
      beforeDoc: DocumentValue,
      afterDoc: DocumentValue,
      originPeerId?: string
    ) => {
      for (const peer of getRoomPeers(roomName)) {
        const payload = projectEnvelopeForPeer(
          effectiveLensResolver,
          peer,
          roomName,
          committed,
          beforeDoc,
          afterDoc,
          originPeerId
        );
        if (payload) sendOrEvict(roomName, peer, payload);
      }
    },
    clearRoomPresence: (roomName: string) => {
      roomPresence.delete(roomName);
    },
    closeAllPeers: () => {
      for (const roomName of [...connections.keys()]) {
        for (const peer of getRoomPeers(roomName)) {
          evictPeer(roomName, peer, true, 1001, 'server-closed');
        }
      }
      connections.clear();
      roomPresence.clear();
    },
    disconnect,
    evictPeer,
    evictRoomPeers: (resolvedRoom: string) => {
      for (const peer of getRoomPeers(resolvedRoom)) {
        evictPeer(resolvedRoom, peer, true, 1001, 'room-evicted');
      }
      connections.delete(resolvedRoom);
      roomPresence.delete(resolvedRoom);
    },
    findRegisteredPeer,
    getSnapshot,
    getSnapshotAsync,
    handlePeerPresenceFrame: async (
      roomName: string,
      peerId: string,
      entry: RegisteredPeer,
      rawPayload: string,
      assertGrantActive: () => boolean
    ) => {
      if (!connections.get(roomName)) return;
      const payload = parsePresence(rawPayload);
      if (!payload) return;
      const room = roomStore.isRoomLoaded(roomName)
        ? roomStore.getRoom(roomName)
        : await roomStore.enqueueRoom(roomName, () =>
            roomStore.ensureRoomLoaded(roomName)
          );
      if (entry.closed || !assertGrantActive()) return;
      const sender = resolvePeerLens(effectiveLensResolver, entry, roomName);
      if (!sender.allowed) return;
      const presence = {
        actor: entry.grant?.actor ?? payload.actor ?? peerId,
        leaseId: peerId,
        payload,
      };
      const rawRec = payload as Record<string, unknown>;
      if (rawRec.removed === true || rawRec.kind === 'peer:leave') {
        deletePresenceEntry(roomName, peerId);
      } else {
        getOrInit(roomPresence, roomName, () => new Map()).set(peerId, {
          ...presence,
          sender,
        });
      }
      let snapshot: ReturnType<SyncServerRoom['getRawSnapshot']> | undefined;
      const getRawSnap = () => (snapshot ??= room.getRawSnapshot());
      for (const peer of getRoomPeers(roomName)) {
        if (peer !== entry) {
          deliverPresenceToPeer(roomName, peer, presence, getRawSnap, sender);
        }
      }
    },
    listPeers,
    nextProjectionToken,
    notifyEpochReset: (resolvedRoom: string, nextEpoch: string) => {
      const frame = JSON.stringify({
        epoch: nextEpoch,
        reason: 'epoch',
        type: 'refused',
      });
      for (const peer of getRoomPeers(resolvedRoom)) {
        // The authorizer can reset the room when its owner changes. A pending
        // handshake must obtain a fresh grant for the replacement room.
        if (
          !peer.authorized &&
          peer.pendingAuthorization &&
          !peer.pendingAuthorization.retry &&
          !peer.pendingGrantUpdates
        ) {
          peer.pendingAuthorization.retry = true;
          continue;
        }
        let sendFailed = false;
        try {
          peer.conn.send(frame);
        } catch {
          sendFailed = true;
          safeCloseConn(peer.conn, 4409, 'epoch');
        }
        evictPeer(resolvedRoom, peer, !sendFailed, 4409, 'epoch');
      }
    },
    registerPeer,
    registerPeerConnWithEntry,
    replayPresenceToPeer: (
      roomName: string,
      peerId: string,
      entry: RegisteredPeer,
      persisted: ReturnType<SyncServerRoom['getPersistedState']>
    ) => {
      for (const presenceEntry of roomPresence.get(roomName)?.values() ?? []) {
        if (presenceEntry.leaseId !== peerId) {
          deliverPresenceToPeer(
            roomName,
            entry,
            presenceEntry,
            () => persisted,
            presenceEntry.sender
          );
        }
      }
    },
    resolveAuthorizedGrant,
    resolveHandshakeGrant,
    sanitizeCallOpts,
    setPresence,
    updateGrant,
  };
}
