import {
  cloneValue,
  type DocumentValue,
  type EditorLensPort,
  type SchemaIdentity,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import type { WireEnvelopeV4 } from '../wire';
import { resolveDelegatedActorGrant } from './audit';
import type { SyncServerRoom } from './room';
import type { PeerRegistry } from './server-peers';
import {
  liftProjectedStepsToCanonical,
  resolvePeerLens,
} from './server-policy';
import type { RoomStore } from './server-storage';
import {
  isActiveGrant,
  isGrantScopeActive,
  isValidGrant,
  type SyncPeerConnection,
  type SyncServer,
  type SyncServerConnection,
  type SyncServerOptions,
  type SyncSocket,
} from './server-types';
import type { SyncGrant, SyncRequest, SyncServerRoomOptions } from './types';

function isBearerProtocolPart(part: string): boolean {
  return part.toLowerCase().startsWith('bearer.');
}

function readUpgradeProtocolHeader(
  input:
    | Request
    | Readonly<{
        readonly headers?:
          | Headers
          | Readonly<Record<string, string | readonly string[] | undefined>>;
      }>
    | string
    | null
    | undefined
): string | null {
  if (!input) return null;
  if (typeof input === 'string') return input;
  if (typeof input === 'object' && 'headers' in input && input.headers) {
    const { headers } = input;
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get('sec-websocket-protocol');
    }
    const rec = headers as Record<
      string,
      string | readonly string[] | undefined
    >;
    const raw = rec['sec-websocket-protocol'] ?? rec['Sec-WebSocket-Protocol'];
    if (typeof raw === 'string') return raw;
    if (Array.isArray(raw)) return raw.join(', ');
  }
  return null;
}

/** Extracts the negotiated sync subprotocol and bearer token from upgrade headers. */
export function parseSyncUpgradeProtocol(
  input:
    | Request
    | Readonly<{
        readonly headers?:
          | Headers
          | Readonly<Record<string, string | readonly string[] | undefined>>;
      }>
    | string
    | null
    | undefined
): {
  readonly protocol: string;
  readonly token: string | null;
} | null {
  const header = readUpgradeProtocolHeader(input);
  if (!header) return null;
  const parts = header
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const nonBearerParts = parts.filter((p) => !isBearerProtocolPart(p));
  const protocol =
    nonBearerParts.find((p) => p.toLowerCase().startsWith('editor-sync')) ??
    null;
  if (!protocol) return null;
  const tokenPart = parts.find(isBearerProtocolPart);
  const token = tokenPart ? tokenPart.slice('bearer.'.length).trim() : '';
  return {
    protocol,
    token: token.length > 0 ? token : null,
  };
}

export function attachSocketConnection(params: {
  readonly admit: SyncServer['admit'];
  readonly effectiveLensResolver: SyncServerRoomOptions['lens'];
  readonly nextPeerId: () => string;
  readonly options: SyncServerOptions;
  readonly peers: PeerRegistry;
  readonly request: SyncRequest;
  readonly roomStore: RoomStore;
  readonly socket: SyncSocket & {
    readonly onGrantUpdate?: (grant: SyncGrant) => void;
  };
}): SyncServerConnection {
  const {
    admit,
    effectiveLensResolver,
    nextPeerId,
    options,
    peers,
    request: opts,
    roomStore,
    socket,
  } = params;
  const peerId =
    typeof opts.peerId === 'string' && opts.peerId.length > 0
      ? opts.peerId
      : typeof opts.id === 'string' && opts.id.length > 0
        ? opts.id
        : nextPeerId();
  const roomName = opts.room;
  const grant = isValidGrant(opts.grant) ? opts.grant : undefined;
  const token = typeof opts.token === 'string' ? opts.token : undefined;
  const headers =
    opts.headers && typeof opts.headers === 'object' ? opts.headers : undefined;
  const optLens =
    'lens' in opts && opts.lens !== undefined
      ? (opts.lens as EditorLensPort | null)
      : undefined;
  const wrapped: SyncPeerConnection = {
    close: (code?: number, reason?: string) => {
      if (typeof socket?.close === 'function') {
        socket.close(code, reason);
      }
    },
    ...(grant ? { grant } : {}),
    ...(headers ? { headers } : {}),
    id: peerId,
    ...(optLens !== undefined ? { lens: optLens } : {}),
    onGrantUpdate: socket.onGrantUpdate,
    room: roomName,
    send: (msg) => {
      if (typeof socket?.send === 'function') {
        socket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
      }
    },
    ...(token !== undefined ? { token } : {}),
  };
  const { disconnect: disconnectPeer, entry } = peers.registerPeerConnWithEntry(
    wrapped,
    true
  );
  const assertGrantActive = (): boolean => {
    if (!isGrantScopeActive(entry.grant, roomName, Date.now())) {
      peers.evictPeer(roomName, entry, true, 4401, 'expired');
      return false;
    }
    return true;
  };

  return {
    close: () => {
      disconnectPeer();
    },
    receive: async (frame: string) => {
      if (frame === 'ping') {
        wrapped.send('pong');
        return;
      }
      if (entry.authPromise) {
        await entry.authPromise;
      }
      if (entry.closed) return;

      if (frame.startsWith('p:')) {
        if (!entry.authorized) return;
        if (!assertGrantActive()) return;
        await peers.handlePeerPresenceFrame(
          roomName,
          peerId,
          entry,
          frame.slice(2),
          assertGrantActive
        );
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(frame);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const msg = parsed as Record<string, unknown>;

      if (msg.type === 'hello') {
        const helloToken = typeof msg.token === 'string' ? msg.token : token;
        if (
          options.authorize &&
          (!entry.authorized || typeof msg.token === 'string')
        ) {
          if (entry.pendingAuthorization) return;
          const resolvedGrant = await peers.resolveHandshakeGrant(entry, {
            room: roomName,
            ...(headers ? { headers } : {}),
            ...(helloToken !== undefined ? { token: helloToken } : {}),
            ...(grant ? { actor: grant.actor, grant } : {}),
          });
          if (entry.closed || !isActiveGrant(resolvedGrant, roomName)) {
            peers.evictPeer(roomName, entry, true, 4401, 'unauthorized');
            return;
          }
          const clonedGrant = cloneValue(resolvedGrant);
          entry.grant = clonedGrant;
          entry.actorId = clonedGrant.actor;
          entry.authorized = true;
          peers.registerPeer(roomName, entry);
        }
        if (!entry.authorized || entry.closed) {
          peers.evictPeer(roomName, entry, true, 4401, 'unauthorized');
          return;
        }
        if (!assertGrantActive()) return;
        let r: SyncServerRoom;
        try {
          r = await roomStore.enqueueRoom(roomName, () =>
            roomStore.ensureRoomLoaded(roomName, true)
          );
        } catch (error) {
          try {
            wrapped.send(
              JSON.stringify({ reason: 'unservable', type: 'refused' })
            );
          } finally {
            peers.evictPeer(roomName, entry, true, 1011, 'unservable');
            options.onError?.(error);
          }
          return;
        }
        if (entry.closed || !assertGrantActive()) return;
        const serverSchema = roomStore.getCurrentSchemaIdentity();
        const clientSchema =
          msg.schema && typeof msg.schema === 'object'
            ? (msg.schema as Partial<SchemaIdentity>)
            : msg.schemaIdentity && typeof msg.schemaIdentity === 'object'
              ? (msg.schemaIdentity as Partial<SchemaIdentity>)
              : null;
        const schemaMismatch =
          serverSchema && clientSchema
            ? serverSchema.kind === 'named' && clientSchema.kind === 'named'
              ? clientSchema.id !== serverSchema.id ||
                clientSchema.version !== serverSchema.version
              : serverSchema.kind !== 'named' &&
                clientSchema.kind !== 'named' &&
                typeof clientSchema.fingerprint === 'string' &&
                typeof serverSchema.fingerprint === 'string' &&
                clientSchema.fingerprint !== serverSchema.fingerprint
            : false;
        if (schemaMismatch) {
          wrapped.send(
            JSON.stringify({
              message: 'Schema identity mismatch.',
              reason: 'protocol',
              type: 'error',
            })
          );
          peers.evictPeer(roomName, entry, true, 4409, 'protocol');
          return;
        }
        const epoch = roomStore.getRoomEpoch(roomName);
        const persisted = r.getPersistedState();
        const resolved = resolvePeerLens(
          effectiveLensResolver,
          entry,
          roomName
        );
        if (!resolved.allowed) {
          peers.evictPeer(roomName, entry, true);
          return;
        }
        const peerLens = resolved.lens;
        let projectedDoc: DocumentValue;
        let isProjected = false;
        if (peerLens) {
          projectedDoc = peerLens.projectValue(cloneDocument(persisted.value));
          isProjected = true;
        } else {
          projectedDoc = cloneDocument(persisted.value);
        }
        const projectionToken = isProjected
          ? peers.nextProjectionToken(epoch, persisted.revision, peerId)
          : undefined;
        entry.lastProjectionToken = projectionToken;
        if (isProjected) {
          entry.lastCanonicalDoc = cloneDocument(persisted.value);
          entry.lastProjectedDoc = cloneDocument(projectedDoc);
        } else {
          entry.lastCanonicalDoc = undefined;
          entry.lastProjectedDoc = undefined;
        }
        const clientVersion =
          typeof msg.version === 'number' &&
          Number.isSafeInteger(msg.version) &&
          msg.version >= 0
            ? msg.version
            : null;
        const sinceRev = clientVersion ?? 0;
        const missed =
          !isProjected && persisted.revision > sinceRev
            ? r.getEnvelopesSince(sinceRev, {
                ...(entry.grant ? { grant: entry.grant } : {}),
                room: roomName,
              })
            : [];
        const isEncryptedCatchup = missed.some(
          (env) => 'ciphertext' in env || env.encryptedPayload !== undefined
        );
        const shouldSendSnapshot =
          clientVersion === null && !isEncryptedCatchup;
        const hasCatchup =
          !shouldSendSnapshot &&
          missed.length > 0 &&
          (missed[0].revision ?? 0) === sinceRev + 1;
        wrapped.send(
          JSON.stringify({
            ...(entry.grant?.access ? { access: entry.grant.access } : {}),
            ...(entry.grant?.actor ? { actor: entry.grant.actor } : {}),
            ...(entry.grant?.decide !== undefined
              ? { decide: entry.grant.decide }
              : {}),
            ...(entry.grant ? { grant: entry.grant } : {}),
            ...(hasCatchup ? { hasCatchup: true } : {}),
            ...(shouldSendSnapshot ? { hasSnapshot: true } : {}),
            epoch,
            peer: peerId,
            ...(isProjected ? { projected: true, projectionToken } : {}),
            revision: persisted.revision,
            room: roomName,
            schema: 'vnext',
            type: 'welcome',
            version: persisted.revision,
          })
        );
        wrapped.send(
          JSON.stringify({
            document: projectedDoc,
            epoch,
            ...(isProjected ? { projected: true } : {}),
            revision: persisted.revision,
            room: roomName,
            schema: 'vnext',
            type: 'snapshot',
            version: persisted.revision,
          })
        );
        if (hasCatchup) {
          wrapped.send(
            JSON.stringify({
              envelopes: missed,
              epoch,
              revision: persisted.revision,
              room: roomName,
              type: 'batch',
              version: persisted.revision,
            })
          );
        }
        peers.replayPresenceToPeer(roomName, peerId, entry, persisted);
        return;
      }

      if (!entry.authorized) return;

      if (msg.type === 'pull') {
        if (!assertGrantActive()) return;
        const resolvedLens = resolvePeerLens(
          effectiveLensResolver,
          entry,
          roomName
        );
        if (!resolvedLens.allowed || resolvedLens.lens) return;
        const since =
          typeof msg.since === 'number' &&
          Number.isSafeInteger(msg.since) &&
          msg.since >= 0
            ? msg.since
            : 0;
        if (entry.closed) return;
        const r = await roomStore.enqueueRoom(roomName, () =>
          roomStore.ensureRoomLoaded(roomName)
        );
        if (!entry.closed) {
          const envelopes = r.getEnvelopesSince(since, {
            ...(entry.grant ? { grant: entry.grant } : {}),
            room: roomName,
          });
          const currentRev = r.getRevision();
          wrapped.send(
            JSON.stringify({
              envelopes,
              epoch: roomStore.getRoomEpoch(roomName),
              revision: currentRev,
              room: roomName,
              type: 'batch',
              version: currentRev,
            })
          );
        }
        return;
      }

      if (msg.type === 'submit') {
        if (!assertGrantActive()) return;
        const changeObj =
          msg.change && typeof msg.change === 'object'
            ? (msg.change as Record<string, unknown>)
            : null;
        const rawSteps = Array.isArray(changeObj?.steps)
          ? (changeObj.steps as readonly Step[]).filter(
              (s) => !s || typeof s !== 'object' || s.kind !== 'setSelection'
            )
          : [];
        const seqNum =
          typeof msg.seq === 'number' && Number.isSafeInteger(msg.seq)
            ? msg.seq
            : 1;
        const baseRev =
          typeof msg.base === 'number' && Number.isSafeInteger(msg.base)
            ? msg.base
            : 0;
        const sendRefusedReceipt = (reason: string) => {
          wrapped.send(
            JSON.stringify({
              ok: false,
              reason,
              seq: seqNum,
              status: 'refused',
              type: 'receipt',
            })
          );
        };
        const claimedActor =
          typeof msg.actor === 'string' && msg.actor.length > 0
            ? msg.actor
            : undefined;
        if (
          claimedActor !== undefined &&
          entry.grant &&
          claimedActor !== entry.grant.actor &&
          !resolveDelegatedActorGrant(entry.grant, claimedActor).allowed
        ) {
          sendRefusedReceipt('actor-mismatch');
          return;
        }
        const actorId =
          claimedActor ??
          entry.grant?.actor ??
          (typeof msg.writer === 'string' && msg.writer.length > 0
            ? msg.writer
            : peerId);

        const resolvedLens = resolvePeerLens(
          effectiveLensResolver,
          entry,
          roomName
        );
        const peerLens = resolvedLens.allowed ? resolvedLens.lens : null;
        let effectiveSteps: readonly Step[] = rawSteps;

        if (entry.lastProjectionToken !== undefined) {
          const suppliedToken =
            typeof msg.projectionToken === 'string'
              ? msg.projectionToken
              : undefined;
          if (suppliedToken !== entry.lastProjectionToken) {
            sendRefusedReceipt('expired');
            return;
          }
        }

        if (peerLens && entry.lastProjectedDoc && entry.lastCanonicalDoc) {
          const lifted = liftProjectedStepsToCanonical(
            entry.lastProjectedDoc,
            entry.lastCanonicalDoc,
            rawSteps
          );
          if (!lifted.ok) {
            sendRefusedReceipt(lifted.reason);
            return;
          }
          effectiveSteps = lifted.steps;
        }

        const env: WireEnvelopeV4 = {
          actorId,
          baseRevision: baseRev,
          ...(changeObj ? { change: changeObj } : {}),
          clientSeq: seqNum,
          steps: effectiveSteps,
          timestamp: Date.now(),
          version: 4,
        };
        const res = await admit(roomName, env, {
          ...(headers ? { headers } : {}),
          peerId,
          room: roomName,
          ...(token !== undefined ? { token } : {}),
        });
        const normalizedReason =
          !res.accepted &&
          (res.reason === 'suggest-grant-direct-edit-denied' ||
            (peerLens &&
              (res.reason === 'lens-write-denied' ||
                res.reason?.startsWith('lens-') ||
                res.reason === 'read-only' ||
                res.code === 'scoped-lens-block-write-denied' ||
                res.code === 'scoped-lens-masked-span-mutation')))
            ? 'grant'
            : (res.reason ?? 'refused');
        wrapped.send(
          JSON.stringify({
            ...(res.accepted
              ? { version: res.revision }
              : {
                  ...(res.code ? { code: res.code } : {}),
                  reason: normalizedReason,
                }),
            ok: res.accepted,
            result: res,
            seq: seqNum,
            status: res.accepted ? 'accepted' : 'refused',
            type: 'receipt',
          })
        );
        return;
      }

      if (msg.version === 4 && typeof msg.actorId === 'string') {
        const res = await admit(roomName, msg as unknown as WireEnvelopeV4, {
          ...(headers ? { headers } : {}),
          peerId,
          room: roomName,
          ...(token !== undefined ? { token } : {}),
        });
        wrapped.send(JSON.stringify({ result: res, type: 'ack' }));
      }
    },
  };
}
