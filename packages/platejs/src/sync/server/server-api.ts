import {
  AuthoredPolicyPort,
  cloneValue,
  createEditor,
  type DocumentValue,
  type Editor,
  type EditorAdmissionCheck,
  type EditorLensPort,
  sameValue,
  type Step,
  valueReplace,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  allowSuggestedInk,
  isPluginDigitization,
} from '../../core/ink-admission';
import {
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import type { WireEnvelopeV4 } from '../wire';
import { resolveDelegatedActorGrant } from './audit';
import type { SyncServerRoom } from './room';
import { isTrustedSyncRoomGrant, trustSyncRoomGrant } from './room-guards';
import { bindServerDigitizations } from './room-suggest';
import { unifyLensResolver } from './server-lens-policy';
import { composeLockPolicyAdmitHook } from './server-lock-policy';
import { createPeerRegistry } from './server-peers';
import { attachSocketConnection } from './server-socket';
import { createRoomStore, digestDocumentValue } from './server-storage';
import {
  isActiveGrant,
  isGrantScopeActive,
  refusedResult,
  type RegisteredPeer,
  type SyncDocumentSnapshot,
  type SyncGetDocumentOptions,
  type SyncPeerConnection,
  type SyncRefusedEvent,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerOptions,
  type SyncServerRunResult,
  type SyncSocket,
} from './server-types';
import type {
  SyncAccess,
  SyncAdmitCallOptions,
  SyncGrant,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export type { SyncAdmitResult } from './types';
export { loopbackTransport } from './server-loopback';
export { parseSyncUpgradeProtocol } from './server-socket';
export {
  generateSigningIdentity,
  issueLegalHold,
  memoryStorage,
} from './server-storage';
export {
  type HoldLedgerRecord,
  type IssueLegalHoldOptions,
  type LegalHoldRecord,
  type LegalHoldScope,
  type LoopbackTransportRequest,
  type SigningIdentity,
  type StoredEntry,
  type StoredRoom,
  SYNC_MAX_DELEGATED_ACTORS,
  SYNC_MAX_GRANT_BYTES,
  SYNC_MAX_GRANT_META_BYTES,
  type SyncBeforeCompactContext,
  type SyncBroadcastMatch,
  type SyncCheckpointRecord,
  type SyncConnection,
  type SyncDelegatedActor,
  type SyncDisconnectFilter,
  type SyncDocumentSnapshot,
  type SyncGetDocumentOptions,
  type SyncPeerConnection,
  type SyncPeerInfo,
  type SyncRefusedEvent,
  type SyncRoomUpdateResult,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerConnection,
  type SyncServerOptions,
  type SyncServerRunResult,
  type SyncSettledEvent,
  type SyncSocket,
  type SyncStorage,
} from './server-types';

function parseGrantAndCallOpts(
  grantOrOptions: SyncGrant | SyncServerCallOptions,
  extraOpts?: SyncServerCallOptions
): {
  readonly callOpts: SyncServerCallOptions;
  readonly grant: SyncGrant | undefined;
} {
  const raw = grantOrOptions as Record<string, unknown>;
  const hasAccess = isString(raw.access);
  if (hasAccess && isString(raw.actor)) {
    const grant = grantOrOptions as SyncGrant;
    return { callOpts: { ...extraOpts, grant }, grant };
  }
  if (hasAccess && isString(raw.actorId)) {
    const grant: SyncGrant = {
      ...raw,
      access: raw.access as SyncAccess,
      actor: raw.actorId,
    };
    return { callOpts: { ...extraOpts, grant }, grant };
  }
  return {
    callOpts: { ...grantOrOptions, ...extraOpts },
    grant: (grantOrOptions as SyncServerCallOptions).grant,
  };
}

function createRoomEditorView(
  editorFactory: SyncServerOptions['editor'],
  value: DocumentValue,
  initOrigin: string
): Editor {
  if (!editorFactory) {
    return createEditor({ initialValue: cloneDocument(value), plugins: [] });
  }
  const editor = editorFactory();
  editor.tx((t) => valueReplace(t, cloneDocument(value)), {
    origin: initOrigin,
    save: false,
  });
  return editor;
}

const isIfHeadMismatch = (
  ifHead: unknown,
  currentEpoch: string,
  currentRev: number
): boolean =>
  isObj(ifHead) &&
  ((isString(ifHead.epoch) && ifHead.epoch !== currentEpoch) ||
    (isNumber(ifHead.version) && ifHead.version !== currentRev) ||
    (isNumber(ifHead.revision) && ifHead.revision !== currentRev));

async function emitRefusedEvent(
  onRefused: SyncServerOptions['onRefused'],
  event: SyncRefusedEvent
): Promise<void> {
  try {
    await onRefused?.(event);
  } catch {
    // Observer errors never disrupt admission control flow.
  }
}

/** Creates a multi-room authoritative `SyncServer` with storage and admission hooks. */
export function createSyncServer<TEditor = unknown>(
  options: SyncServerOptions = {}
): SyncServer<TEditor> {
  const effectiveLensResolver = unifyLensResolver(
    options.lens,
    options.projectRead
  );
  const composedAdmitHook = composeLockPolicyAdmitHook(
    options.editor,
    options.admit ?? options.onAdmit
  );
  const roomOptions: SyncServerRoomOptions = {
    ...options,
    ...(composedAdmitHook && { admit: composedAdmitHook }),
    ...(effectiveLensResolver && { lens: effectiveLensResolver }),
  };

  const roomStore = createRoomStore(options, roomOptions);
  const peers = createPeerRegistry(options, effectiveLensResolver, roomStore);
  let socketPeerCounter = 0;

  const ensureRoomForWrite = async (resolvedRoom: string) => {
    if (options.storage && !roomStore.isRoomLoaded(resolvedRoom)) {
      await roomStore.enqueueRoom(resolvedRoom, () =>
        roomStore.ensureRoomLoaded(resolvedRoom)
      );
    }
    return roomStore.getRoom(resolvedRoom);
  };

  const buildServerEnvelope = (
    r: SyncServerRoom,
    actorId: string,
    baseRevision: number,
    steps: readonly Step[]
  ): WireEnvelopeV4 => ({
    actorId,
    baseRevision,
    clientSeq: roomStore.nextServerClientSeqFor(r, actorId),
    steps,
    timestamp: Date.now(),
    version: 4,
  });

  const server: SyncServer<TEditor> = {
    admit: (roomName, envelope, callOpts) => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      const safeOpts = peers.sanitizeCallOpts(callOpts);
      return roomStore.enqueueRoom(resolvedRoom, async () => {
        const r = await roomStore.ensureRoomLoaded(resolvedRoom);
        const currentEpoch =
          safeOpts?.epoch ?? roomStore.getRoomEpoch(resolvedRoom);
        const source = safeOpts?.source ?? 'peer';

        const emitRefused = (reason: string, actor: string, code?: string) =>
          emitRefusedEvent(options.onRefused, {
            actor,
            ...(code && { code }),
            epoch: currentEpoch,
            kind: 'submit',
            principal: actor,
            reason,
            room: resolvedRoom,
            seq: envelope.clientSeq,
            writer: envelope.actorId,
          });
        const refuse = async (reason: string, actor: string) => {
          await emitRefused(reason, actor);
          return refusedResult(reason, r.getRevision());
        };

        if (isIfHeadMismatch(safeOpts?.ifHead, currentEpoch, r.getRevision())) {
          return refuse(
            'room-head',
            safeOpts?.grant?.actor ?? envelope.actorId
          );
        }

        const { peerId: boundPeerId, ...callOptsWithoutPeerId } =
          safeOpts ?? {};
        let boundPeer: RegisteredPeer | undefined;
        let boundGrantAtStart: SyncGrant | undefined;
        let effectiveCallOpts: SyncAdmitCallOptions = {
          ...callOptsWithoutPeerId,
          epoch: currentEpoch,
          room: resolvedRoom,
          source,
        };

        if (boundPeerId !== undefined) {
          const peer = peers.findRegisteredPeer(resolvedRoom, boundPeerId);
          if (!peer || peer.closed) {
            return refuse(
              'disconnected',
              safeOpts?.actorId ?? envelope.actorId
            );
          }
          if (!peer.authorized && peer.authPromise) await peer.authPromise;
          if (
            peer.closed ||
            !peer.authorized ||
            peers.findRegisteredPeer(resolvedRoom, boundPeerId) !== peer
          ) {
            return refuse(
              peer.closed ? 'disconnected' : 'unauthorized',
              safeOpts?.actorId ?? envelope.actorId
            );
          }
          boundPeer = peer;
          boundGrantAtStart = peer.grant;
          if (peer.grant) {
            effectiveCallOpts = {
              ...effectiveCallOpts,
              actorId: peer.grant.actor,
              grant: peer.grant,
            };
          } else {
            if (options.authorize) {
              return refuse('unauthorized', envelope.actorId);
            }
            peer.actorId ??= envelope.actorId;
            const { grant: _droppedGrant, ...withoutGrant } = effectiveCallOpts;
            effectiveCallOpts = withoutGrant;
          }
        } else if (
          options.authorize &&
          !isTrustedSyncRoomGrant(safeOpts?.grant)
        ) {
          const resolved = await peers.resolveAuthorizedGrant(
            resolvedRoom,
            {
              actorId: envelope.actorId,
              envelope,
              room: resolvedRoom,
              ...(safeOpts?.headers && { headers: safeOpts.headers }),
              ...(safeOpts?.token !== undefined && { token: safeOpts.token }),
              ...(safeOpts?.grant && { grant: safeOpts.grant }),
            },
            safeOpts?.grant
          );
          if (!resolved) return refuse('unauthorized', envelope.actorId);
          effectiveCallOpts = { ...effectiveCallOpts, grant: resolved };
        }

        const delegation =
          effectiveCallOpts.grant !== undefined
            ? resolveDelegatedActorGrant(
                effectiveCallOpts.grant,
                envelope.actorId
              )
            : null;
        if (
          effectiveCallOpts.actorId !== undefined &&
          effectiveCallOpts.actorId !== envelope.actorId &&
          !(delegation?.allowed && delegation.delegated)
        ) {
          return refuse('actor-mismatch', effectiveCallOpts.actorId);
        }

        const roomAdmitOpts: SyncAdmitCallOptions =
          effectiveCallOpts.grant && delegation?.allowed && delegation.delegated
            ? {
                ...effectiveCallOpts,
                actorId: envelope.actorId,
                grant: {
                  ...effectiveCallOpts.grant,
                  access: delegation.access,
                  actor: envelope.actorId,
                  decide: false,
                },
                principal: effectiveCallOpts.grant.actor,
              }
            : effectiveCallOpts;

        const validateLivePeer = boundPeer
          ? (): string | null => {
              if (
                boundPeer.closed ||
                peers.findRegisteredPeer(resolvedRoom, boundPeer.conn.id) !==
                  boundPeer
              ) {
                return 'disconnected';
              }
              if (!boundPeer.authorized) return 'unauthorized';
              if (
                boundPeer.grant !== boundGrantAtStart &&
                !sameValue(boundPeer.grant, boundGrantAtStart)
              ) {
                return boundPeer.grant?.access === 'read'
                  ? 'read-only-grant'
                  : 'grant-changed';
              }
              return isGrantScopeActive(
                boundPeer.grant,
                resolvedRoom,
                Date.now()
              )
                ? null
                : 'grant-expired';
            }
          : undefined;

        const prevState = r.getPersistedState();
        const res = await r.admitAsync(
          envelope,
          roomAdmitOpts,
          validateLivePeer
        );
        if (!res.accepted) {
          await emitRefused(
            res.reason ?? 'refused',
            effectiveCallOpts.grant?.actor ?? envelope.actorId,
            res.code
          );
          return { ...res, status: res.status ?? 'refused' };
        }
        if (res.committed) {
          const nextState = r.getPersistedState();
          if (nextState.revision !== prevState.revision) {
            if (options.storage) {
              await roomStore.persistCommittedRoom(
                resolvedRoom,
                currentEpoch,
                nextState,
                res.committed
              );
            }
            peers.broadcastCommitted(
              resolvedRoom,
              res.committed,
              prevState.value,
              nextState.value,
              boundPeerId
            );
            const principal =
              effectiveCallOpts.grant?.actor ?? envelope.actorId;
            try {
              await options.onSettled?.({
                actor:
                  delegation?.allowed && delegation.delegated
                    ? res.committed.actorId
                    : principal,
                at: Date.now(),
                change: res.committed,
                ...(res.committed.entryMeta && {
                  entryMeta: cloneValue(res.committed.entryMeta),
                }),
                epoch: currentEpoch,
                principal,
                revision: nextState.revision,
                room: resolvedRoom,
                seq: res.committed.clientSeq,
                source,
                status: 'accepted',
                version: nextState.revision,
                writer: res.committed.actorId,
              });
            } catch {
              // Observer errors never fail an already-committed admission.
            }
          }
        }
        return { ...res, status: res.status ?? 'accepted' };
      });
    },
    applyHoldRecord: roomStore.applyHoldRecord,
    ...(options.authorize && { authorize: options.authorize }),
    broadcast: peers.broadcast,
    close: () => {
      peers.closeAllPeers();
      roomStore.clearAll();
    },
    connect: ((
      connOrSocket: SyncPeerConnection | SyncSocket,
      opts?: SyncRequest
    ) =>
      isObj(opts) && isString(opts.room)
        ? attachSocketConnection({
            admit: server.admit,
            effectiveLensResolver,
            nextPeerId: () => `peer_${(socketPeerCounter += 1)}`,
            options,
            peers,
            request: opts,
            roomStore,
            socket: connOrSocket,
          })
        : peers.registerPeerConnWithEntry(
            connOrSocket as SyncPeerConnection,
            false
          ).disconnect) as SyncServer['connect'],
    disconnect: peers.disconnect,
    evictRoom: (roomId: string) => {
      const resolvedRoom = roomStore.resolveRoomName(roomId);
      peers.evictRoomPeers(resolvedRoom);
      roomStore.evictRoom(resolvedRoom);
    },
    getDocument: (
      roomName?: string,
      docOpts?: SyncGetDocumentOptions
    ): Promise<SyncDocumentSnapshot | null> => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      return roomStore.enqueueRoom(resolvedRoom, async () => {
        const raw = docOpts?.raw === true;
        let effectiveGrant = docOpts?.grant;
        if (!raw) {
          if (effectiveGrant !== undefined) {
            if (!isActiveGrant(effectiveGrant, resolvedRoom)) return null;
          } else if (
            options.authorize &&
            (docOpts?.token !== undefined ||
              docOpts?.headers !== undefined ||
              effectiveLensResolver !== undefined)
          ) {
            const resolved = await peers.resolveAuthorizedGrant(resolvedRoom, {
              room: resolvedRoom,
              ...(docOpts?.headers && { headers: docOpts.headers }),
              ...(docOpts?.token !== undefined && { token: docOpts.token }),
            });
            if (!resolved) return null;
            effectiveGrant = resolved;
          }
        }

        const r = options.storage
          ? await roomStore.hydrateRoomIfPresent(resolvedRoom)
          : await roomStore.ensureRoomLoaded(resolvedRoom);
        if (!r) return null;

        let resolvedDocLens: EditorLensPort | null = null;
        if (!raw && effectiveLensResolver) {
          if (!effectiveGrant) return null;
          resolvedDocLens = effectiveLensResolver(effectiveGrant, {
            room: resolvedRoom,
          });
        }
        const rawSnap = r.getRawSnapshot();
        const docValue =
          raw || !resolvedDocLens
            ? rawSnap.value
            : resolvedDocLens.projectValue(rawSnap.value);
        return {
          digest: await digestDocumentValue(docValue),
          document: docValue,
          epoch: roomStore.getRoomEpoch(resolvedRoom),
          ...(resolvedDocLens && { projected: true as const }),
          revision: rawSnap.revision,
          schema: 'vnext',
          version: rawSnap.revision,
        };
      });
    },
    getRoom: roomStore.getRoom,
    getSnapshot: peers.getSnapshot,
    getSnapshotAsync: peers.getSnapshotAsync,
    listPeers: peers.listPeers,
    resetEpoch: (roomName?: string): Promise<void> => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      return roomStore.enqueueRoom(resolvedRoom, async () => {
        const nextEpoch = await roomStore.resetEpochState(resolvedRoom);
        peers.clearRoomPresence(resolvedRoom);
        peers.notifyEpochReset(resolvedRoom, nextEpoch);
      });
    },
    run: async <T = unknown>(
      roomName: string,
      grantOrOptions: SyncGrant | SyncServerCallOptions,
      fn: (view: Editor) => Promise<T> | T,
      extraOpts?: SyncServerCallOptions
    ): Promise<SyncServerRunResult<T>> => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      const r = await ensureRoomForWrite(resolvedRoom);
      const snap = r.getPersistedState();
      const { callOpts, grant } = parseGrantAndCallOpts(
        grantOrOptions,
        extraOpts
      );
      const view = createRoomEditorView(
        options.editor,
        snap.value,
        'sync:server-run-init'
      );
      const isSuggest = grant?.access === 'suggest';
      let refusedInk = false;
      let removeInkGuard: (() => void) | undefined;
      if (isSuggest) {
        const authoredPort = view.getPort(AuthoredPolicyPort) as
          | {
              readonly setAuthor?: (authorId?: string) => void;
              readonly setView?: (next: { readonly intent: 'propose' }) => void;
            }
          | undefined;
        authoredPort?.setAuthor?.(grant.actor);
        authoredPort?.setView?.({ intent: 'propose' });
        const check: EditorAdmissionCheck = (draft) => {
          if (
            !allowSuggestedInk(
              view.state.schema,
              draft.before,
              draft.steps,
              grant.actor,
              (step) => isPluginDigitization(draft.after, step)
            )
          ) {
            refusedInk = true;
            return {
              allow: false,
              reason: 'suggest-grant-direct-edit-denied',
            };
          }
          return true;
        };
        const internals = EDITOR_INTERNALS.get(view);
        if (internals?.registerAdmissionCheck) {
          removeInkGuard = internals.registerAdmissionCheck(check);
        } else {
          internals?.admissionChecks.add(check);
          removeInkGuard = () => internals?.admissionChecks.delete(check);
        }
      }
      const proofs = new Map<string, Step>();
      const recordedSteps: Step[] = [];
      const unsub = view.subscribeCommit((commit) => {
        if (commit.meta.origin === 'sync:server-run-init') return;
        for (const step of commit.steps) {
          if (step.kind === 'setSelection') continue;
          if (
            isSuggest &&
            step.kind === 'recordOp' &&
            isPluginDigitization(commit.after, step)
          ) {
            proofs.set(step.id, cloneValue(step));
          }
          recordedSteps.push(step);
        }
      });
      let value: T;
      try {
        value = await fn(view);
      } finally {
        removeInkGuard?.();
        unsub();
      }
      const epoch = roomStore.getRoomEpoch(resolvedRoom);
      if (!recordedSteps.length) {
        await roomStore.persistInitialRoomIfMissing(
          resolvedRoom,
          epoch,
          r.getPersistedState()
        );
        return {
          epoch,
          ok: true,
          ...(refusedInk ? { receipt: null } : {}),
          value,
          version: snap.revision,
        };
      }
      const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
      const normalizedSteps: Step[] =
        isSuggest && grant.actor
          ? recordedSteps.map((step) => {
              if (
                step.kind === 'recordOp' &&
                (step.collection === 'suggestions' ||
                  step.collection === 'authored-changes') &&
                isPlainObj(step.next) &&
                (!step.next.authorId ||
                  step.next.authorId === 'anon' ||
                  step.next.author === 'anon')
              ) {
                return {
                  ...step,
                  next: {
                    ...step.next,
                    ...(step.collection === 'authored-changes' && {
                      author: grant.actor,
                    }),
                    authorId: grant.actor,
                  },
                };
              }
              return step;
            })
          : recordedSteps;
      const envelope = buildServerEnvelope(
        r,
        actorId,
        snap.revision,
        normalizedSteps
      );
      if (isSuggest) bindServerDigitizations(envelope, proofs);
      const receipt = await server.admit(resolvedRoom, envelope, {
        ...callOpts,
        ...(grant && { grant: trustSyncRoomGrant(grant) }),
        source: 'server',
      });
      return receipt.accepted
        ? { epoch, ok: true, receipt, value, version: receipt.revision }
        : { ok: false, receipt };
    },
    setPresence: peers.setPresence,
    update: async (roomName, grantOrOptions, fn, extraOpts) => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      let r: SyncServerRoom;
      try {
        r = await ensureRoomForWrite(resolvedRoom);
      } catch {
        return refusedResult('unservable');
      }
      const snap = r.getPersistedState();
      const { callOpts, grant } = parseGrantAndCallOpts(
        grantOrOptions,
        extraOpts
      );
      const tempEditor = createRoomEditorView(
        options.editor,
        snap.value,
        'sync:server-update-init'
      );
      const commit = tempEditor.tx((tx) => fn(tx, tempEditor), {
        origin: 'sync:server-update',
      });
      const currentEpoch =
        callOpts.epoch ?? roomStore.getRoomEpoch(resolvedRoom);
      const currentRev = r.getRevision();
      if (isIfHeadMismatch(callOpts.ifHead, currentEpoch, currentRev)) {
        return refusedResult('room-head', currentRev);
      }
      const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
      if (!commit) {
        const refusal = EDITOR_INTERNALS.get(tempEditor)?.getLastRefusal?.() as
          | { readonly code?: string; readonly reason?: string }
          | null
          | undefined;
        if (refusal) {
          const reason = nonEmptyString(refusal.reason) ?? 'refused';
          const code = nonEmptyString(refusal.code);
          await emitRefusedEvent(options.onRefused, {
            actor: actorId,
            ...(code && { code }),
            epoch: currentEpoch,
            kind: 'submit',
            principal: actorId,
            reason,
            room: resolvedRoom,
            writer: actorId,
          });
          return refusedResult(
            reason,
            snap.revision,
            code ? { code } : undefined
          );
        }
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      if (!commit.steps.length) {
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      return server.admit(
        resolvedRoom,
        buildServerEnvelope(r, actorId, snap.revision, commit.steps),
        {
          ...callOpts,
          ...(grant && {
            grant: trustSyncRoomGrant(grant),
            source: 'server' as const,
          }),
        }
      );
    },
    updateGrant: peers.updateGrant,
  };
  return server;
}
