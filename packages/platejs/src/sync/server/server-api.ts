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
import type { WireEnvelopeV4 } from '../wire';
import { resolveDelegatedActorGrant } from './audit';
import {
  bindServerDigitizations,
  isTrustedSyncRoomGrant,
  trustSyncRoomGrant,
} from './room';
import { createPeerRegistry } from './server-peers';
import { composeLockPolicyAdmitHook, unifyLensResolver } from './server-policy';
import { attachSocketConnection } from './server-socket';
import { createRoomStore, digestDocumentValue } from './server-storage';
import {
  isActiveGrant,
  isGrantScopeActive,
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

export type { SyncAdmitResult } from './room';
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
  const rawGrantObj = grantOrOptions as Record<string, unknown>;
  const isDirectGrant =
    typeof rawGrantObj.actor === 'string' &&
    typeof rawGrantObj.access === 'string';
  const isActorIdGrant =
    !isDirectGrant &&
    typeof rawGrantObj.actorId === 'string' &&
    typeof rawGrantObj.access === 'string';
  const grant: SyncGrant | undefined = isDirectGrant
    ? (grantOrOptions as SyncGrant)
    : isActorIdGrant
      ? {
          ...rawGrantObj,
          access: rawGrantObj.access as SyncAccess,
          actor: rawGrantObj.actorId as string,
        }
      : (grantOrOptions as SyncServerCallOptions).grant;
  const callOpts: SyncServerCallOptions =
    isDirectGrant || isActorIdGrant
      ? { ...extraOpts, grant }
      : { ...grantOrOptions, ...extraOpts };
  return { callOpts, grant };
}

function createRoomEditorView(
  editorFactory: SyncServerOptions['editor'],
  value: DocumentValue,
  initOrigin: string
): Editor {
  const editor = editorFactory
    ? editorFactory()
    : createEditor({
        plugins: [],
        value: cloneDocument(value),
      });
  if (editorFactory) {
    editor.tx(
      (t) => {
        valueReplace(t, cloneDocument(value));
      },
      { origin: initOrigin, save: false }
    );
  }
  return editor;
}

function isIfHeadMismatch(
  ifHead: unknown,
  currentEpoch: string,
  currentRev: number
): boolean {
  if (!ifHead || typeof ifHead !== 'object') return false;
  const head = ifHead as {
    readonly epoch?: unknown;
    readonly revision?: unknown;
    readonly version?: unknown;
  };
  return (
    (typeof head.epoch === 'string' && head.epoch !== currentEpoch) ||
    (typeof head.version === 'number' && head.version !== currentRev) ||
    (typeof head.revision === 'number' && head.revision !== currentRev)
  );
}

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
    ...(composedAdmitHook ? { admit: composedAdmitHook } : {}),
    ...(effectiveLensResolver ? { lens: effectiveLensResolver } : {}),
  };

  const roomStore = createRoomStore(options, roomOptions);
  const peers = createPeerRegistry(options, effectiveLensResolver, roomStore);
  let socketPeerCounter = 0;

  const evictRoom = (roomId: string): void => {
    const resolvedRoom = roomStore.resolveRoomName(roomId);
    peers.evictRoomPeers(resolvedRoom);
    roomStore.evictRoom(resolvedRoom);
  };

  const close = (): void => {
    peers.closeAllPeers();
    roomStore.clearAll();
  };

  const resetEpoch = (roomName?: string): Promise<void> => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    return roomStore.enqueueRoom(resolvedRoom, async () => {
      const nextEpoch = await roomStore.resetEpochState(resolvedRoom);
      peers.clearRoomPresence(resolvedRoom);
      peers.notifyEpochReset(resolvedRoom, nextEpoch);
    });
  };

  const getDocument = (
    roomName?: string,
    docOpts?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const resolvedRoom = roomStore.resolveRoomName(roomName);
    return roomStore.enqueueRoom(resolvedRoom, async () => {
      const raw = docOpts?.raw === true;
      let effectiveGrant = docOpts?.grant;
      if (!raw) {
        if (effectiveGrant !== undefined) {
          if (!isActiveGrant(effectiveGrant, resolvedRoom)) {
            return null;
          }
        } else if (
          options.authorize &&
          (docOpts?.token !== undefined ||
            docOpts?.headers !== undefined ||
            effectiveLensResolver !== undefined)
        ) {
          const resolved = await peers.resolveAuthorizedGrant(
            resolvedRoom,
            {
              room: resolvedRoom,
              ...(docOpts?.headers ? { headers: docOpts.headers } : {}),
              ...(docOpts?.token !== undefined ? { token: docOpts.token } : {}),
            },
            undefined
          );
          if (!resolved) return null;
          effectiveGrant = resolved;
        }
      }

      const r = options.storage
        ? await roomStore.hydrateRoomIfPresent(resolvedRoom)
        : await roomStore.ensureRoomLoaded(resolvedRoom);
      if (!r) return null;

      const epoch = roomStore.getRoomEpoch(resolvedRoom);
      let resolvedDocLens: EditorLensPort | null = null;
      if (!raw && effectiveLensResolver) {
        if (!effectiveGrant) return null;
        resolvedDocLens = effectiveLensResolver(effectiveGrant, {
          room: resolvedRoom,
        });
      }
      const hasProjection = Boolean(resolvedDocLens);
      const rawSnap = r.getRawSnapshot();
      const snap =
        raw || !resolvedDocLens
          ? rawSnap
          : {
              revision: rawSnap.revision,
              value: resolvedDocLens.projectValue(rawSnap.value),
            };
      const digest = await digestDocumentValue(snap.value);
      return {
        digest,
        document: snap.value,
        epoch,
        ...(hasProjection ? { projected: true as const } : {}),
        revision: snap.revision,
        schema: 'vnext',
        version: snap.revision,
      };
    });
  };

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
            ...(code ? { code } : {}),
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
          return {
            accepted: false,
            reason,
            revision: r.getRevision(),
            status: 'refused' as const,
          };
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
          const registeredPeer = peers.findRegisteredPeer(
            resolvedRoom,
            boundPeerId
          );
          if (!registeredPeer || registeredPeer.closed) {
            return refuse(
              'disconnected',
              safeOpts?.actorId ?? envelope.actorId
            );
          }
          if (!registeredPeer.authorized && registeredPeer.authPromise) {
            await registeredPeer.authPromise;
          }
          if (
            registeredPeer.closed ||
            !registeredPeer.authorized ||
            peers.findRegisteredPeer(resolvedRoom, boundPeerId) !==
              registeredPeer
          ) {
            return refuse(
              registeredPeer.closed ? 'disconnected' : 'unauthorized',
              safeOpts?.actorId ?? envelope.actorId
            );
          }
          boundPeer = registeredPeer;
          boundGrantAtStart = registeredPeer.grant;
          if (registeredPeer.grant) {
            effectiveCallOpts = {
              ...callOptsWithoutPeerId,
              actorId: registeredPeer.grant.actor,
              epoch: currentEpoch,
              grant: registeredPeer.grant,
              room: resolvedRoom,
              source,
            };
          } else {
            if (options.authorize) {
              return refuse('unauthorized', envelope.actorId);
            }
            registeredPeer.actorId ??= envelope.actorId;
            const { grant: _droppedGrant, ...withoutGrant } =
              callOptsWithoutPeerId;
            effectiveCallOpts = {
              ...withoutGrant,
              epoch: currentEpoch,
              room: resolvedRoom,
              source,
            };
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
              ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
              ...(safeOpts?.token !== undefined
                ? { token: safeOpts.token }
                : {}),
              ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
            },
            safeOpts?.grant
          );
          if (!resolved) {
            return refuse('unauthorized', envelope.actorId);
          }
          effectiveCallOpts = {
            ...callOptsWithoutPeerId,
            epoch: currentEpoch,
            grant: resolved,
            room: resolvedRoom,
            source,
          };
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
              if (
                !isGrantScopeActive(boundPeer.grant, resolvedRoom, Date.now())
              ) {
                return 'grant-expired';
              }
              return null;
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
          const advanced = nextState.revision !== prevState.revision;
          if (advanced && options.storage) {
            await roomStore.persistCommittedRoom(
              resolvedRoom,
              currentEpoch,
              nextState,
              res.committed
            );
          }
          if (advanced) {
            peers.broadcastCommitted(
              resolvedRoom,
              res.committed,
              prevState.value,
              nextState.value,
              boundPeerId
            );
            const principal =
              effectiveCallOpts.grant?.actor ?? envelope.actorId;
            const isDelegated = Boolean(
              delegation?.allowed && delegation.delegated
            );
            const actor = isDelegated ? res.committed.actorId : principal;
            try {
              await options.onSettled?.({
                actor,
                at: Date.now(),
                change: res.committed,
                ...(res.committed.entryMeta
                  ? { entryMeta: cloneValue(res.committed.entryMeta) }
                  : {}),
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
    ...(options.authorize ? { authorize: options.authorize } : {}),
    broadcast: peers.broadcast,
    close,
    connect: ((
      connOrSocket: SyncPeerConnection | SyncSocket,
      opts?: SyncRequest
    ) => {
      if (opts && typeof opts === 'object' && typeof opts.room === 'string') {
        return attachSocketConnection({
          admit: server.admit,
          effectiveLensResolver,
          nextPeerId: () => {
            socketPeerCounter += 1;
            return `peer_${socketPeerCounter}`;
          },
          options,
          peers,
          request: opts,
          roomStore,
          socket: connOrSocket,
        });
      }
      return peers.registerPeerConnWithEntry(
        connOrSocket as SyncPeerConnection,
        false
      ).disconnect;
    }) as SyncServer['connect'],
    disconnect: peers.disconnect,
    evictRoom,
    getDocument,
    getRoom: roomStore.getRoom,
    getSnapshot: peers.getSnapshot,
    getSnapshotAsync: peers.getSnapshotAsync,
    listPeers: peers.listPeers,
    resetEpoch,
    run: async <T = unknown>(
      roomName: string,
      grantOrOptions: SyncGrant | SyncServerCallOptions,
      fn: (view: Editor) => Promise<T> | T,
      extraOpts?: SyncServerCallOptions
    ): Promise<SyncServerRunResult<T>> => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      if (options.storage && !roomStore.isRoomLoaded(resolvedRoom)) {
        await roomStore.enqueueRoom(resolvedRoom, () =>
          roomStore.ensureRoomLoaded(resolvedRoom)
        );
      }
      const r = roomStore.getRoom(resolvedRoom);
      const persistedRun = r.getPersistedState();
      const snap = {
        revision: persistedRun.revision,
        value: persistedRun.value,
      };
      const { callOpts, grant } = parseGrantAndCallOpts(
        grantOrOptions,
        extraOpts
      );
      const view = createRoomEditorView(
        options.editor,
        snap.value,
        'sync:server-run-init'
      );
      if (grant?.access === 'suggest') {
        const authoredPort = view.getPort(AuthoredPolicyPort) as
          | {
              readonly setAuthor?: (authorId?: string) => void;
              readonly setMode?: (mode: 'editing' | 'suggesting') => void;
            }
          | undefined;
        authoredPort?.setAuthor?.(grant.actor);
        authoredPort?.setMode?.('suggesting');
      }
      let refusedInk = false;
      const removeInkGuard =
        grant?.access === 'suggest'
          ? (() => {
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
                return internals.registerAdmissionCheck(check);
              }
              internals?.admissionChecks.add(check);
              return () => {
                internals?.admissionChecks.delete(check);
              };
            })()
          : undefined;
      const proofs = new Map<string, Step>();
      const recordedSteps: Step[] = [];
      const unsub = view.subscribeCommit((commit) => {
        if (commit.meta.origin === 'sync:server-run-init') return;
        for (const step of commit.steps) {
          if (step.kind !== 'setSelection') {
            if (
              grant?.access === 'suggest' &&
              step.kind === 'recordOp' &&
              isPluginDigitization(commit.after, step)
            ) {
              proofs.set(step.id, cloneValue(step));
            }
            recordedSteps.push(step);
          }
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
      if (recordedSteps.length === 0) {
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
        grant?.access === 'suggest' && grant.actor
          ? recordedSteps.map((step) => {
              if (
                step.kind === 'recordOp' &&
                (step.collection === 'suggestions' ||
                  step.collection === 'authored-changes') &&
                step.next &&
                typeof step.next === 'object' &&
                !Array.isArray(step.next)
              ) {
                const rec = step.next as Record<string, unknown>;
                if (
                  !rec.authorId ||
                  rec.authorId === 'anon' ||
                  rec.author === 'anon'
                ) {
                  return {
                    ...step,
                    next: {
                      ...rec,
                      ...(step.collection === 'authored-changes'
                        ? { author: grant.actor }
                        : {}),
                      authorId: grant.actor,
                    },
                  };
                }
              }
              return step;
            })
          : recordedSteps;
      const envelope: WireEnvelopeV4 = {
        actorId,
        baseRevision: snap.revision,
        clientSeq: roomStore.nextServerClientSeqFor(r, actorId),
        steps: normalizedSteps,
        timestamp: Date.now(),
        version: 4,
      };
      if (grant?.access === 'suggest') {
        bindServerDigitizations(envelope, proofs);
      }
      const receipt = await server.admit(resolvedRoom, envelope, {
        ...callOpts,
        ...(grant ? { grant: trustSyncRoomGrant(grant) } : {}),
        source: 'server',
      });
      if (!receipt.accepted) {
        return { ok: false, receipt };
      }
      return {
        epoch,
        ok: true,
        receipt,
        value,
        version: receipt.revision,
      };
    },
    setPresence: peers.setPresence,
    update: async (roomName, grantOrOptions, fn, extraOpts) => {
      const resolvedRoom = roomStore.resolveRoomName(roomName);
      if (options.storage && !roomStore.isRoomLoaded(resolvedRoom)) {
        try {
          await roomStore.enqueueRoom(resolvedRoom, () =>
            roomStore.ensureRoomLoaded(resolvedRoom)
          );
        } catch {
          return {
            accepted: false,
            reason: 'unservable',
            revision: 0,
            status: 'refused',
          };
        }
      }
      const r = roomStore.getRoom(resolvedRoom);
      const persistedUpdate = r.getPersistedState();
      const snap = {
        revision: persistedUpdate.revision,
        value: persistedUpdate.value,
      };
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
        return {
          accepted: false,
          reason: 'room-head',
          revision: currentRev,
          status: 'refused',
        };
      }
      if (!commit) {
        const refusal = EDITOR_INTERNALS.get(tempEditor)?.getLastRefusal?.() as
          | { readonly code?: string; readonly reason?: string }
          | null
          | undefined;
        if (refusal) {
          const reason =
            typeof refusal.reason === 'string' && refusal.reason.length > 0
              ? refusal.reason
              : 'refused';
          const code =
            typeof refusal.code === 'string' && refusal.code.length > 0
              ? refusal.code
              : undefined;
          const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
          await emitRefusedEvent(options.onRefused, {
            actor: actorId,
            ...(code ? { code } : {}),
            epoch: currentEpoch,
            kind: 'submit',
            principal: actorId,
            reason,
            room: resolvedRoom,
            writer: actorId,
          });
          return {
            accepted: false,
            ...(code ? { code } : {}),
            reason,
            revision: snap.revision,
            status: 'refused',
          };
        }
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      if (commit.steps.length === 0) {
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
      const envelope: WireEnvelopeV4 = {
        actorId,
        baseRevision: snap.revision,
        clientSeq: roomStore.nextServerClientSeqFor(r, actorId),
        steps: commit.steps,
        timestamp: Date.now(),
        version: 4,
      };
      return server.admit(resolvedRoom, envelope, {
        ...callOpts,
        ...(grant
          ? { grant: trustSyncRoomGrant(grant), source: 'server' as const }
          : {}),
      });
    },
    updateGrant: peers.updateGrant,
  };
  return server;
}
