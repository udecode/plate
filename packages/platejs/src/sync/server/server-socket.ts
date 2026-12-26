import {
  cloneValue,
  type DocumentValue,
  type EditorLensPort,
  type SchemaIdentity,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { isObj, isString, nonEmptyString } from '../../core/plugin-utils';
import type { WireEnvelopeV4 } from '../wire';
import { resolveDelegatedActorGrant } from './audit';
import type { SyncServerRoom } from './room';
import {
  liftProjectedStepsToCanonical,
  resolvePeerLens,
} from './server-lens-policy';
import type { PeerRegistry } from './server-peers';
import type { RoomStore } from './server-storage';
import {
  analyzeCatchup,
  buildBatchFrame,
  buildReceiptFrame,
  buildSnapshotFrame,
  buildWelcomeFrame,
  isActiveGrant,
  isGrantScopeActive,
  isValidGrant,
  nonNegSafeInt,
  parseSubmitFrame,
  sendJson,
  type SyncPeerConnection,
  type SyncServer,
  type SyncServerConnection,
  type SyncServerOptions,
  type SyncSocket,
  tryOr,
} from './server-types';
import type { SyncGrant, SyncRequest, SyncServerRoomOptions } from './types';

type UpgradeProtocolInput =
  | Request
  | Readonly<{
      readonly headers?:
        | Headers
        | Readonly<Record<string, string | readonly string[] | undefined>>;
    }>
  | string
  | null
  | undefined;

const isBearerPart = (part: string): boolean =>
  part.toLowerCase().startsWith('bearer.');

function readUpgradeProtocolHeader(input: UpgradeProtocolInput): string | null {
  if (!input) return null;
  if (isString(input)) return input;
  if (!('headers' in input) || !input.headers) return null;
  const { headers } = input;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get('sec-websocket-protocol');
  }
  const rec = headers as Record<string, string | readonly string[] | undefined>;
  const raw = rec['sec-websocket-protocol'] ?? rec['Sec-WebSocket-Protocol'];
  return isString(raw) ? raw : Array.isArray(raw) ? raw.join(', ') : null;
}

/** Extracts the negotiated sync subprotocol and bearer token from upgrade headers. */
export function parseSyncUpgradeProtocol(input: UpgradeProtocolInput): {
  readonly protocol: string;
  readonly token: string | null;
} | null {
  const header = readUpgradeProtocolHeader(input);
  if (!header) return null;
  const parts = header
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const protocol = parts.find(
    (p) => !isBearerPart(p) && p.toLowerCase().startsWith('editor-sync')
  );
  if (!protocol) return null;
  const tokenPart = parts.find(isBearerPart);
  const token = tokenPart ? tokenPart.slice('bearer.'.length).trim() : '';
  return { protocol, token: token || null };
}

function isSchemaIdentityMismatch(
  serverSchema: SchemaIdentity | null,
  msg: Record<string, unknown>
): boolean {
  const raw = isObj(msg.schema)
    ? msg.schema
    : isObj(msg.schemaIdentity)
      ? msg.schemaIdentity
      : null;
  if (!serverSchema || !raw) return false;
  const client = raw as Partial<SchemaIdentity>;
  return serverSchema.kind === 'named' && client.kind === 'named'
    ? client.id !== serverSchema.id || client.version !== serverSchema.version
    : serverSchema.kind !== 'named' &&
        client.kind !== 'named' &&
        isString(client.fingerprint) &&
        isString(serverSchema.fingerprint) &&
        client.fingerprint !== serverSchema.fingerprint;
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
    nonEmptyString(opts.peerId) ?? nonEmptyString(opts.id) ?? nextPeerId();
  const roomName = opts.room;
  const grant = isValidGrant(opts.grant) ? opts.grant : undefined;
  const token = isString(opts.token) ? opts.token : undefined;
  const headers = isObj(opts.headers) ? opts.headers : undefined;
  const optLens =
    'lens' in opts && opts.lens !== undefined
      ? (opts.lens as EditorLensPort | null)
      : undefined;
  const wrapped: SyncPeerConnection = {
    close: (code?: number, reason?: string) => socket?.close?.(code, reason),
    ...(grant && { grant }),
    ...(headers && { headers }),
    id: peerId,
    ...(optLens !== undefined && { lens: optLens }),
    onGrantUpdate: socket.onGrantUpdate,
    room: roomName,
    send: (msg) => socket?.send?.(isString(msg) ? msg : JSON.stringify(msg)),
    ...(token !== undefined && { token }),
  };
  const { disconnect: disconnectPeer, entry } = peers.registerPeerConnWithEntry(
    wrapped,
    true
  );
  const send = (payload: Record<string, unknown>) => sendJson(wrapped, payload);
  const evict = (code?: number, reason?: string) =>
    peers.evictPeer(roomName, entry, true, code, reason);
  const getLens = () => resolvePeerLens(effectiveLensResolver, entry, roomName);
  const loadRoom = (seed = false) =>
    roomStore.enqueueRoom(roomName, () =>
      roomStore.ensureRoomLoaded(roomName, seed)
    );
  const envelopesSince = (r: SyncServerRoom, since: number) =>
    r.getEnvelopesSince(since, {
      ...(entry.grant && { grant: entry.grant }),
      room: roomName,
    });
  const admitOpts = {
    ...(headers && { headers }),
    peerId,
    room: roomName,
    ...(token !== undefined && { token }),
  };
  const assertGrantActive = (): boolean => {
    if (!isGrantScopeActive(entry.grant, roomName, Date.now())) {
      evict(4401, 'expired');
      return false;
    }
    return true;
  };

  return {
    close: () => disconnectPeer(),
    receive: async (frame: string) => {
      if (frame === 'ping') {
        wrapped.send('pong');
        return;
      }
      if (entry.authPromise) await entry.authPromise;
      if (entry.closed) return;

      if (frame.startsWith('p:')) {
        if (entry.authorized && assertGrantActive()) {
          await peers.handlePeerPresenceFrame(
            roomName,
            peerId,
            entry,
            frame.slice(2),
            assertGrantActive
          );
        }
        return;
      }

      const msg = tryOr(() => {
        const parsed: unknown = JSON.parse(frame);
        return isObj(parsed) ? parsed : null;
      }, null);
      if (!msg) return;

      if (msg.type === 'hello') {
        const helloToken = isString(msg.token) ? msg.token : token;
        if (options.authorize && (!entry.authorized || isString(msg.token))) {
          if (entry.pendingAuthorization) return;
          const resolvedGrant = await peers.resolveHandshakeGrant(entry, {
            room: roomName,
            ...(headers && { headers }),
            ...(helloToken !== undefined && { token: helloToken }),
            ...(grant && { actor: grant.actor, grant }),
          });
          if (entry.closed || !isActiveGrant(resolvedGrant, roomName)) {
            evict(4401, 'unauthorized');
            return;
          }
          const clonedGrant = cloneValue(resolvedGrant);
          entry.grant = clonedGrant;
          entry.actorId = clonedGrant.actor;
          entry.authorized = true;
          peers.registerPeer(roomName, entry);
        }
        if (!entry.authorized || entry.closed) {
          evict(4401, 'unauthorized');
          return;
        }
        if (!assertGrantActive()) return;
        let r: SyncServerRoom;
        try {
          r = await loadRoom(true);
        } catch (error) {
          try {
            send({ reason: 'unservable', type: 'refused' });
          } finally {
            evict(1011, 'unservable');
            options.onError?.(error);
          }
          return;
        }
        if (entry.closed || !assertGrantActive()) return;
        if (
          isSchemaIdentityMismatch(roomStore.getCurrentSchemaIdentity(), msg)
        ) {
          send({
            message: 'Schema identity mismatch.',
            reason: 'protocol',
            type: 'error',
          });
          evict(4409, 'protocol');
          return;
        }
        const epoch = roomStore.getRoomEpoch(roomName);
        const persisted = r.getPersistedState();
        const resolved = getLens();
        if (!resolved.allowed) {
          evict();
          return;
        }
        const peerLens = resolved.lens;
        const isProjected = Boolean(peerLens);
        const projectedDoc: DocumentValue = peerLens
          ? peerLens.projectValue(cloneDocument(persisted.value))
          : cloneDocument(persisted.value);
        const projectionToken = isProjected
          ? peers.nextProjectionToken(epoch, persisted.revision, peerId)
          : undefined;
        entry.lastProjectionToken = projectionToken;
        entry.lastCanonicalDoc = isProjected
          ? cloneDocument(persisted.value)
          : undefined;
        entry.lastProjectedDoc = isProjected
          ? cloneDocument(projectedDoc)
          : undefined;
        const clientVersion = nonNegSafeInt(msg.version);
        const sinceRev = clientVersion ?? 0;
        const missed =
          !isProjected && persisted.revision > sinceRev
            ? envelopesSince(r, sinceRev)
            : [];
        const { hasCompleteCatchup, isEncryptedCatchup } = analyzeCatchup(
          persisted.revision,
          clientVersion,
          missed
        );
        const shouldSendSnapshot =
          clientVersion === null && !isEncryptedCatchup;
        const hasCatchup = !shouldSendSnapshot && hasCompleteCatchup;
        send(
          buildWelcomeFrame({
            epoch,
            grant: entry.grant,
            hasCatchup,
            hasSnapshot: shouldSendSnapshot,
            peer: peerId,
            projected: isProjected,
            projectionToken,
            revision: persisted.revision,
            room: roomName,
          })
        );
        send(
          buildSnapshotFrame({
            document: projectedDoc,
            epoch,
            projected: isProjected,
            revision: persisted.revision,
            room: roomName,
          })
        );
        if (hasCatchup) {
          send(
            buildBatchFrame({
              envelopes: missed,
              epoch,
              revision: persisted.revision,
              room: roomName,
            })
          );
        }
        peers.replayPresenceToPeer(roomName, peerId, entry, persisted);
        return;
      }

      if (!entry.authorized) return;

      if (msg.type === 'pull') {
        if (!assertGrantActive()) return;
        const resolvedLens = getLens();
        if (!resolvedLens.allowed || resolvedLens.lens || entry.closed) return;
        const r = await loadRoom();
        if (!entry.closed) {
          send(
            buildBatchFrame({
              envelopes: envelopesSince(r, nonNegSafeInt(msg.since) ?? 0),
              epoch: roomStore.getRoomEpoch(roomName),
              revision: r.getRevision(),
              room: roomName,
            })
          );
        }
        return;
      }

      if (msg.type === 'submit') {
        if (!assertGrantActive()) return;
        const { actorId, baseRev, changeObj, claimedActor, rawSteps, seqNum } =
          parseSubmitFrame(msg, entry.grant?.actor, peerId, true);
        const refuse = (reason: string) =>
          send({
            ok: false,
            reason,
            seq: seqNum,
            status: 'refused',
            type: 'receipt',
          });
        if (
          claimedActor !== undefined &&
          entry.grant &&
          claimedActor !== entry.grant.actor &&
          !resolveDelegatedActorGrant(entry.grant, claimedActor).allowed
        ) {
          refuse('actor-mismatch');
          return;
        }
        const resolvedLens = getLens();
        const peerLens = resolvedLens.allowed ? resolvedLens.lens : null;
        let effectiveSteps: readonly Step[] = rawSteps;

        if (
          entry.lastProjectionToken !== undefined &&
          (isString(msg.projectionToken) ? msg.projectionToken : undefined) !==
            entry.lastProjectionToken
        ) {
          refuse('expired');
          return;
        }
        if (peerLens && entry.lastProjectedDoc && entry.lastCanonicalDoc) {
          const lifted = liftProjectedStepsToCanonical(
            entry.lastProjectedDoc,
            entry.lastCanonicalDoc,
            rawSteps
          );
          if (!lifted.ok) {
            refuse(lifted.reason);
            return;
          }
          effectiveSteps = lifted.steps;
        }

        const res = await admit(
          roomName,
          {
            actorId,
            baseRevision: baseRev,
            ...(changeObj && { change: changeObj }),
            clientSeq: seqNum,
            steps: effectiveSteps,
            timestamp: Date.now(),
            version: 4,
          },
          admitOpts
        );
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
        send(buildReceiptFrame(seqNum, res, normalizedReason));
        return;
      }

      if (msg.version === 4 && isString(msg.actorId)) {
        const res = await admit(
          roomName,
          msg as unknown as WireEnvelopeV4,
          admitOpts
        );
        send({ result: res, type: 'ack' });
      }
    },
  };
}
