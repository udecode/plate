import { cloneValue, type DocumentValue } from '../../core';
import { cloneDocument } from '../../core/clone';
import type { SyncRoomEvent } from '../compat-contracts';
import type { WireEnvelopeV4 } from '../wire';
import {
  parsePresence,
  type PresencePayload,
  projectPresenceSelection,
} from './presence';
import { isTrustedSyncRoomGrant, type SyncServerRoom } from './room';
import {
  createPresenceViewProjector,
  projectEnvelopeForPeer,
  resolvePeerLens,
} from './server-policy';
import type { RoomStore } from './server-storage';
import {
  isActiveGrant,
  isActivePeer,
  isThenable,
  type RegisteredPeer,
  type RoomPresenceEntry,
  safeCloseConn,
  type SyncBroadcastMatch,
  type SyncDisconnectFilter,
  type SyncPeerConnection,
  type SyncPeerInfo,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerOptions,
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
  ): string => {
    projectionTokenSeq += 1;
    return `pt_${epoch}_${revision}_${peerId}_${projectionTokenSeq}`;
  };

  const getPeerActor = (peer: RegisteredPeer): string =>
    peer.grant?.actor ?? peer.actorId ?? peer.conn.id;

  const matchesPeerActor = (peer: RegisteredPeer, actor: string): boolean => {
    if (peer.grant) return peer.grant.actor === actor;
    return peer.actorId === actor || peer.conn.id === actor;
  };

  const findRegisteredPeer = (
    roomName: string,
    peerId: string
  ): RegisteredPeer | undefined => connections.get(roomName)?.get(peerId);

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
      const activePresence = roomPresence.get(roomName);
      if (activePresence) {
        activePresence.delete(peer.conn.id);
        if (activePresence.size === 0) roomPresence.delete(roomName);
      }
      if (roomPeers.size === 0) {
        connections.delete(roomName);
        roomPresence.delete(roomName);
        roomStore.maybeUnloadRoom(roomName);
      }
    }
    if (wasAuthorized && roomPeers && roomPeers.size > 0) {
      const leaveFrame = `p:${JSON.stringify({
        kind: 'peer:leave',
        peer: peer.conn.id,
        selection: null,
      })}`;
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
    let roomPeers = connections.get(roomName);
    if (!roomPeers) {
      roomPeers = new Map();
      connections.set(roomName, roomPeers);
    }
    const existing = roomPeers.get(entry.conn.id);
    roomPeers.set(entry.conn.id, entry);
    if (existing && existing !== entry) {
      evictPeer(roomName, existing, true);
    }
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
          const source = presenceView(value, sender?.lens);
          const target = presenceView(value, resolved.lens);
          selection = projectPresenceSelection(selection, source, target);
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
    try {
      peer.conn.send(`p:${JSON.stringify(frame)}`);
    } catch {
      evictPeer(roomName, peer, false);
    }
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
    if (fallbackGrant !== undefined) {
      return isActiveGrant(fallbackGrant, roomName) ? fallbackGrant : null;
    }
    return null;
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
    const {
      grant: _droppedGrant,
      headers: _droppedHeaders,
      peerId: _droppedPeerId,
      token: _droppedToken,
      ...rest
    } = safeOpts;
    const lensPatch =
      !effectiveLensResolver && registeredPeer.conn.lens !== undefined
        ? { lens: registeredPeer.conn.lens }
        : {};
    if (registeredPeer.grant) {
      if (!isActiveGrant(registeredPeer.grant, resolvedRoom)) {
        return null;
      }
      return {
        ...rest,
        ...lensPatch,
        grant: registeredPeer.grant,
        room: resolvedRoom,
      };
    }
    if (options.authorize) return null;
    return { ...rest, ...lensPatch, room: resolvedRoom };
  };

  const buildSnapshotAuthReq = (
    resolvedRoom: string,
    safeOpts: SyncServerCallOptions | undefined
  ): SyncRequest => ({
    room: resolvedRoom,
    ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
    ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
    ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
  });

  const getSnapshotAsync: SyncServer['getSnapshotAsync'] = (
    roomName,
    callOpts
  ) => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    return roomStore.enqueueRoom(resolvedRoom, async () => {
      const r = await roomStore.ensureRoomLoaded(resolvedRoom);
      if (safeOpts?.peerId !== undefined) {
        const registeredPeer = findRegisteredPeer(
          resolvedRoom,
          safeOpts.peerId
        );
        if (!registeredPeer || registeredPeer.closed) return emptySnapshot(r);
        if (!registeredPeer.authorized && registeredPeer.authPromise) {
          await registeredPeer.authPromise;
        }
        const peerOpts = buildPeerSnapshotOpts(
          resolvedRoom,
          registeredPeer,
          safeOpts
        );
        return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
      }
      if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
        const grant = await resolveAuthorizedGrant(
          resolvedRoom,
          buildSnapshotAuthReq(resolvedRoom, safeOpts),
          safeOpts?.grant
        );
        return grant
          ? r.getSnapshot({ ...safeOpts, grant, room: resolvedRoom })
          : emptySnapshot(r);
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
      const registeredPeer = findRegisteredPeer(resolvedRoom, safeOpts.peerId);
      if (!registeredPeer || registeredPeer.closed) return emptySnapshot(r);
      if (!registeredPeer.authorized && registeredPeer.authPromise) {
        return getSnapshotAsync(resolvedRoom, safeOpts);
      }
      const peerOpts = buildPeerSnapshotOpts(
        resolvedRoom,
        registeredPeer,
        safeOpts
      );
      return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
    }
    if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
      try {
        const resolved = options.authorize(
          buildSnapshotAuthReq(resolvedRoom, safeOpts)
        );
        if (isThenable(resolved)) {
          return Promise.resolve(resolved).then(
            (grant) =>
              isActiveGrant(grant, resolvedRoom)
                ? r.getSnapshot({ ...safeOpts, grant, room: resolvedRoom })
                : emptySnapshot(r),
            () => emptySnapshot(r)
          );
        }
        return isActiveGrant(resolved, resolvedRoom)
          ? r.getSnapshot({ ...safeOpts, grant: resolved, room: resolvedRoom })
          : emptySnapshot(r);
      } catch {
        return emptySnapshot(r);
      }
    }
    return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
  };

  const listPeers = (roomName?: string): readonly SyncPeerInfo[] => {
    const out: SyncPeerInfo[] = [];
    const targetRooms =
      roomName !== undefined ? [roomName] : [...connections.keys()];
    for (const rName of targetRooms) {
      const roomPeers = connections.get(rName);
      if (!roomPeers) continue;
      for (const peer of roomPeers.values()) {
        if (peer.closed || !peer.authorized) continue;
        const effectiveActor = getPeerActor(peer);
        const grant: SyncGrant = peer.grant
          ? cloneValue(peer.grant)
          : {
              access: 'read',
              actor: effectiveActor,
            };
        out.push({
          actor: effectiveActor,
          grant,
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
    const closePeer = (roomName: string, peer: RegisteredPeer) => {
      evictPeer(roomName, peer, true, 4403, 'revoked');
      count += 1;
    };

    if (typeof filter === 'function') {
      const roomPeers = connections.get(roomOrPeerId);
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          if (!peer.grant) continue;
          let matched = false;
          try {
            matched = Boolean(filter(peer.grant));
          } catch {
            matched = false;
          }
          if (matched) {
            closePeer(roomOrPeerId, peer);
          }
        }
      }
      return Promise.resolve(count);
    }

    if (filter) {
      const roomPeers = connections.get(roomOrPeerId);
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          const actorMatch =
            filter.actor === undefined || matchesPeerActor(peer, filter.actor);
          const idMatch =
            filter.peerId === undefined || peer.conn.id === filter.peerId;
          if (actorMatch && idMatch) closePeer(roomOrPeerId, peer);
        }
      }
      return Promise.resolve(count);
    }

    // Prefer exact room match before falling back to peerId lookup.
    const roomPeers = connections.get(roomOrPeerId);
    if ((roomPeers && roomPeers.size > 0) || roomStore.hasRoom(roomOrPeerId)) {
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          closePeer(roomOrPeerId, peer);
        }
      }
      return Promise.resolve(count);
    }

    for (const [rName, peers] of [...connections.entries()]) {
      const found = peers.get(roomOrPeerId);
      if (found) closePeer(rName, found);
    }
    return Promise.resolve(count);
  };

  const updateGrant = (
    roomName: string,
    filter: SyncDisconnectFilter,
    grant: SyncGrant
  ): Promise<number> => {
    const hasActor =
      typeof filter?.actor === 'string' && filter.actor.length > 0;
    const hasPeer =
      typeof filter?.peerId === 'string' && filter.peerId.length > 0;
    if ((!hasActor && !hasPeer) || !isActiveGrant(grant, roomName)) {
      return Promise.resolve(0);
    }
    const roomPeers = connections.get(roomName);
    if (!roomPeers) return Promise.resolve(0);
    const epoch = roomStore.getRoomEpoch(roomName);
    const r = roomStore.getExistingRoom(roomName);
    const persisted = r?.getPersistedState();
    let updated = 0;
    for (const peer of [...roomPeers.values()]) {
      if (peer.closed) continue;
      if (!peer.authorized) {
        if (hasPeer && peer.conn.id !== filter.peerId) continue;
        peer.pendingGrantUpdates ??= [];
        peer.pendingGrantUpdates.push({
          ...(hasActor ? { actor: filter.actor } : {}),
          grant: cloneValue(grant),
        });
        if (hasPeer && (!hasActor || peer.conn.grant?.actor === filter.actor)) {
          updated += 1;
        }
        continue;
      }
      if (
        (!hasActor || matchesPeerActor(peer, filter.actor)) &&
        (!hasPeer || peer.conn.id === filter.peerId)
      ) {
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
        try {
          peer.conn.onGrantUpdate?.(cloneValue(nextGrant));
        } catch {
          // Ignore grant update callback errors
        }
        try {
          peer.conn.send(
            JSON.stringify({
              access: nextGrant.access,
              actor: nextGrant.actor,
              ...(nextGrant.decide !== undefined
                ? { decide: nextGrant.decide }
                : {}),
              grant: nextGrant,
              ...(isProjected
                ? { projected: true, projectionToken: rotatedToken }
                : {}),
              room: roomName,
              type: 'grant',
            })
          );
        } catch {
          safeCloseConn(peer.conn);
        }
        updated += 1;
      }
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
      if (peer.closed || !isActiveGrant(initial, request.room)) {
        return null;
      }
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
      try {
        conn.send(
          JSON.stringify({
            message: 'Unauthorized sync connection.',
            reason: 'unauthorized',
            type: 'error',
          })
        );
      } catch {
        // Ignore send failure
      }
      evictPeer(conn.room, entry, true, 4401, 'unauthorized');
    };

    if (isTrustedSyncRoomGrant(conn.grant)) {
      if (!isActiveGrant(conn.grant, conn.room)) {
        rejectUnauthorized();
        return { disconnect: () => {}, entry };
      }
      entry.grant = conn.grant;
      entry.actorId = conn.grant.actor;
      entry.authorized = true;
      registerPeer(conn.room, entry);
    } else if (options.authorize) {
      const hasConnectCredentials =
        conn.token !== undefined ||
        conn.grant !== undefined ||
        conn.headers !== undefined;
      if (deferAuthIfNoCredentials && !hasConnectCredentials) {
        registerPeer(conn.room, entry);
      } else {
        const req: SyncRequest = {
          room: conn.room,
          ...(conn.headers ? { headers: conn.headers } : {}),
          ...(conn.token !== undefined ? { token: conn.token } : {}),
          ...(conn.grant ? { actor: conn.grant.actor, grant: conn.grant } : {}),
        };
        try {
          const authResult = options.authorize(req);
          if (isThenable(authResult)) {
            registerPeer(conn.room, entry);
            entry.authPromise = resolveHandshakeGrant(
              entry,
              req,
              authResult
            ).then(
              (resolved) => {
                if (entry.closed || !isActiveGrant(resolved, conn.room)) {
                  rejectUnauthorized();
                  return;
                }
                let finalGrant = cloneValue(resolved);
                let grantUpdated = false;
                if (entry.pendingGrantUpdates) {
                  for (const pending of entry.pendingGrantUpdates) {
                    if (
                      pending.actor === undefined ||
                      finalGrant.actor === pending.actor
                    ) {
                      finalGrant = cloneValue(pending.grant);
                      grantUpdated = true;
                    }
                  }
                  entry.pendingGrantUpdates = undefined;
                }
                if (entry.closed || !isActiveGrant(finalGrant, conn.room)) {
                  rejectUnauthorized();
                  return;
                }
                entry.grant = finalGrant;
                entry.actorId = finalGrant.actor;
                entry.authorized = true;
                if (grantUpdated) {
                  try {
                    conn.onGrantUpdate?.(cloneValue(finalGrant));
                  } catch {
                    // Ignore grant update callback errors
                  }
                }
              },
              () => {
                rejectUnauthorized();
              }
            );
          } else if (isActiveGrant(authResult, conn.room)) {
            const clonedGrant = cloneValue(authResult);
            entry.grant = clonedGrant;
            entry.actorId = clonedGrant.actor;
            entry.authorized = true;
            registerPeer(conn.room, entry);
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
      entry.grant = conn.grant ? cloneValue(conn.grant) : undefined;
      entry.actorId = entry.grant?.actor;
      entry.authorized = true;
      registerPeer(conn.room, entry);
    }

    if (options.storage && !roomStore.isRoomLoaded(conn.room)) {
      void roomStore
        .enqueueRoom(conn.room, () => roomStore.hydrateRoomIfPresent(conn.room))
        .catch(() => {});
    }

    return {
      disconnect: () => {
        evictPeer(conn.room, entry, false);
      },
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
    if (typeof matchOrRoom === 'string') {
      const roomName = roomStore.resolveRoomName(matchOrRoom);
      const roomPeers = connections.get(roomName);
      if (!roomPeers) return Promise.resolve();
      const serialized = JSON.stringify({
        event: envelopeOrEvent,
        type: 'event',
      });
      for (const peer of [...roomPeers.values()]) {
        if (!isActivePeer(peer, roomName)) continue;
        const resolvedPeer = resolvePeerLens(
          effectiveLensResolver,
          peer,
          roomName
        );
        if (!resolvedPeer.allowed) continue;
        const isProjectedPeer = Boolean(resolvedPeer.lens);
        if (optionalMatch === undefined && isProjectedPeer) {
          continue;
        }
        const peerGrant: SyncGrant = peer.grant ?? {
          access: 'read',
          actor: getPeerActor(peer),
        };
        if (typeof optionalMatch === 'function') {
          let allowed = false;
          try {
            allowed = Boolean(optionalMatch(peerGrant, peer.conn.id));
          } catch {
            allowed = false;
          }
          if (!allowed) continue;
        } else if (optionalMatch) {
          const targetActor = optionalMatch.actor ?? optionalMatch.actorId;
          if (
            targetActor !== undefined &&
            !matchesPeerActor(peer, targetActor)
          ) {
            continue;
          }
          const targetPeer = optionalMatch.peer ?? optionalMatch.peerId;
          if (targetPeer !== undefined && peer.conn.id !== targetPeer) {
            continue;
          }
        }
        try {
          peer.conn.send(serialized);
        } catch {
          evictPeer(roomName, peer, false);
        }
      }
      return Promise.resolve();
    }

    const match = matchOrRoom;
    const envelope = envelopeOrEvent as WireEnvelopeV4;
    const roomPeers = connections.get(match.room);
    if (!roomPeers) return 0;
    let count = 0;
    for (const peer of [...roomPeers.values()]) {
      if (!peer.authorized || peer.closed) continue;
      if (match.actorId && !matchesPeerActor(peer, match.actorId)) continue;
      const payload = projectEnvelopeForPeer(
        effectiveLensResolver,
        peer,
        match.room,
        envelope,
        null,
        null
      );
      if (!payload) continue;
      try {
        peer.conn.send(payload);
        count += 1;
      } catch {
        evictPeer(match.room, peer, false);
      }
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
      'grant' in grantOrOptions &&
      grantOrOptions.grant &&
      typeof grantOrOptions.grant === 'object'
        ? (grantOrOptions.grant as SyncGrant)
        : undefined;
    const actor =
      'actor' in grantOrOptions && typeof grantOrOptions.actor === 'string'
        ? grantOrOptions.actor
        : (grantFromOpts?.actor ?? 'server');
    const leaseId =
      typeof presenceOptions?.leaseId === 'string'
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
    let map = roomPresence.get(resolvedRoom);
    if (!map) {
      map = new Map();
      roomPresence.set(resolvedRoom, map);
    }
    if (clonedPayload === null) {
      map.delete(leaseId);
      if (map.size === 0) roomPresence.delete(resolvedRoom);
    } else {
      map.set(leaseId, { actor, leaseId, payload: clonedPayload });
    }
    const roomPeers = connections.get(resolvedRoom);
    if (!roomPeers || roomPeers.size === 0) return;
    const r =
      options.storage && !roomStore.isRoomLoaded(resolvedRoom)
        ? await roomStore.enqueueRoom(resolvedRoom, () =>
            roomStore.ensureRoomLoaded(resolvedRoom)
          )
        : roomStore.getRoom(resolvedRoom);
    const persisted = r.getRawSnapshot();
    for (const peer of [...roomPeers.values()]) {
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
      const roomPeers = connections.get(roomName);
      if (!roomPeers) return;
      for (const peer of [...roomPeers.values()]) {
        const payload = projectEnvelopeForPeer(
          effectiveLensResolver,
          peer,
          roomName,
          committed,
          beforeDoc,
          afterDoc,
          originPeerId
        );
        if (!payload) continue;
        try {
          peer.conn.send(payload);
        } catch {
          evictPeer(roomName, peer, false);
        }
      }
    },
    clearRoomPresence: (roomName: string) => {
      roomPresence.delete(roomName);
    },
    closeAllPeers: () => {
      for (const [roomName, roomPeers] of [...connections.entries()]) {
        for (const peer of [...roomPeers.values()]) {
          evictPeer(roomName, peer, true, 1001, 'server-closed');
        }
      }
      connections.clear();
      roomPresence.clear();
    },
    disconnect,
    evictPeer,
    evictRoomPeers: (resolvedRoom: string) => {
      const roomPeers = connections.get(resolvedRoom);
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          evictPeer(resolvedRoom, peer, true, 1001, 'room-evicted');
        }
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
      const roomPeers = connections.get(roomName);
      if (!roomPeers) return;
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
      const isLeave =
        (payload as Record<string, unknown>).removed === true ||
        (payload as Record<string, unknown>).kind === 'peer:leave';
      let activePresence = roomPresence.get(roomName);
      if (isLeave) {
        if (activePresence) {
          activePresence.delete(peerId);
          if (activePresence.size === 0) roomPresence.delete(roomName);
        }
      } else {
        if (!activePresence) {
          activePresence = new Map();
          roomPresence.set(roomName, activePresence);
        }
        activePresence.set(peerId, { ...presence, sender });
      }
      let snapshot: ReturnType<SyncServerRoom['getRawSnapshot']> | undefined;
      const getRawSnap = () => (snapshot ??= room.getRawSnapshot());
      for (const peer of [...roomPeers.values()]) {
        if (peer !== entry) {
          deliverPresenceToPeer(roomName, peer, presence, getRawSnap, sender);
        }
      }
    },
    listPeers,
    nextProjectionToken,
    notifyEpochReset: (resolvedRoom: string, nextEpoch: string) => {
      const roomPeers = connections.get(resolvedRoom);
      if (!roomPeers) return;
      const frame = JSON.stringify({
        epoch: nextEpoch,
        reason: 'epoch',
        type: 'refused',
      });
      for (const peer of [...roomPeers.values()]) {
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
      const activePresence = roomPresence.get(roomName);
      if (!activePresence || activePresence.size === 0) return;
      for (const presenceEntry of activePresence.values()) {
        if (presenceEntry.leaseId === peerId) continue;
        deliverPresenceToPeer(
          roomName,
          entry,
          presenceEntry,
          () => persisted,
          presenceEntry.sender
        );
      }
    },
    resolveAuthorizedGrant,
    resolveHandshakeGrant,
    sanitizeCallOpts,
    setPresence,
    updateGrant,
  };
}
