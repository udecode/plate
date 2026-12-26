import type { SchemaIdentity } from '../../core';
import type {
  SyncPresenceMeta,
  SyncRemoteCursor,
  SyncRoomEvent,
  SyncStatus,
  SyncStoppedReason,
  SyncTokenResult,
  SyncTransport,
  SyncTransportConnectOptions,
} from '../compat-contracts';
import type { WireEnvelopeV4 } from '../wire';
import {
  isThenable,
  isValidGrant,
  type LoopbackTransportRequest,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerConnection,
} from './server-types';
import type { ServerAdmissionResult, SyncGrant } from './types';

type ResolvedLoopbackToken =
  | { readonly kind: 'stop'; readonly stop: 'auth' | 'room' }
  | { readonly kind: 'token'; readonly token: string | undefined };

function unwrapTokenResult(
  raw: SyncTokenResult | undefined
): ResolvedLoopbackToken {
  if (typeof raw === 'string') return { kind: 'token', token: raw };
  if (raw && typeof raw === 'object') {
    if ('stop' in raw && (raw.stop === 'auth' || raw.stop === 'room')) {
      return { kind: 'stop', stop: raw.stop };
    }
    if ('token' in raw && typeof raw.token === 'string') {
      return { kind: 'token', token: raw.token };
    }
  }
  return { kind: 'token', token: undefined };
}

let loopbackSessionCounter = 0;

/** Creates an in-process `SyncTransport` wired directly to a `SyncServer`. */
export function loopbackTransport(
  server: SyncServer,
  roomOrRequest: string | LoopbackTransportRequest,
  options?: SyncServerCallOptions
): SyncTransport {
  loopbackSessionCounter += 1;
  const seqOffset = loopbackSessionCounter * 1_000_000;
  const localEnvByWireKey = new Map<
    string,
    { readonly actorId: string; readonly clientSeq: number }
  >();
  let welcomeGrant: SyncGrant | undefined;
  let welcomePromise: Promise<void> | null = null;
  let resolveWelcome: (() => void) | null = null;
  const room =
    typeof roomOrRequest === 'string' ? roomOrRequest : roomOrRequest.room;
  const reqHeaders =
    typeof roomOrRequest === 'string'
      ? options?.headers
      : (roomOrRequest.headers ?? options?.headers);
  const rawToken =
    typeof roomOrRequest === 'string' ? options?.token : roomOrRequest.token;
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const presenceListeners = new Set<(cursor: SyncRemoteCursor) => void>();
  const statusListeners = new Set<() => void>();
  let activeConn: SyncServerConnection | null = null;
  let activePeerId: string | null = null;
  let connectAttempted = false;
  let connectGen = 0;
  let connectPromise: Promise<void> | null = null;
  let disconnected = false;
  let receivedWelcome = false;
  let awaitingCatchupBatch = false;
  let lastKnownRevision: number | null = null;
  let pendingWelcomeStatus: Partial<SyncStatus> | null = null;
  const advanceRevision = (rev: unknown) => {
    if (
      typeof rev === 'number' &&
      (lastKnownRevision === null || rev > lastKnownRevision)
    ) {
      lastKnownRevision = rev;
    }
  };
  let welcomeProjectionToken: string | undefined;
  let lastSchemaIdentity: SchemaIdentity | null = null;
  const pendingReceipts = new Map<
    number,
    Array<(res: ServerAdmissionResult) => void>
  >();
  const flushPendingReceipts = (reason: string) => {
    for (const [, resolvers] of pendingReceipts) {
      for (const resolve of resolvers) {
        resolve({
          accepted: false,
          reason,
          revision: 0,
          status: 'refused',
        });
      }
    }
    pendingReceipts.clear();
  };
  let status: SyncStatus = Object.freeze({
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  });

  const setStatus = (patch: Partial<SyncStatus>) => {
    status = Object.freeze({ ...status, ...patch });
    for (const listener of [...statusListeners]) {
      listener();
    }
  };

  const stopTransport = (stoppedReason: SyncStoppedReason, stalled = false) => {
    setStatus({ connection: 'stopped', stalled, stoppedReason });
  };

  const dispatchWireEnvelope = (rawEnv: unknown): void => {
    if (
      !rawEnv ||
      typeof rawEnv !== 'object' ||
      (rawEnv as Record<string, unknown>).version !== 4 ||
      typeof (rawEnv as Record<string, unknown>).actorId !== 'string'
    ) {
      return;
    }
    let env = rawEnv as WireEnvelopeV4;
    advanceRevision(env.revision);
    const mapped = localEnvByWireKey.get(`${env.actorId}:${env.clientSeq}`);
    if (mapped) {
      env = {
        ...env,
        actorId: mapped.actorId,
        clientSeq: mapped.clientSeq,
      };
    }
    for (const l of [...listeners]) {
      l(env);
    }
  };

  const resolveTokenResult = async (): Promise<ResolvedLoopbackToken> => {
    if (typeof rawToken === 'function') {
      return unwrapTokenResult(await rawToken());
    }
    return { kind: 'token', token: rawToken ?? options?.token };
  };

  return {
    connect: (connectOpts?: SyncTransportConnectOptions) => {
      if (connectOpts?.schemaIdentity !== undefined) {
        lastSchemaIdentity = connectOpts.schemaIdentity;
      }
      connectAttempted = true;
      disconnected = false;
      connectGen += 1;
      const gen = connectGen;
      activePeerId = null;
      activeConn?.close();
      activeConn = null;
      receivedWelcome = false;
      awaitingCatchupBatch = false;
      pendingWelcomeStatus = null;
      welcomeGrant = undefined;
      welcomeProjectionToken = undefined;
      welcomePromise = new Promise<void>((resolve) => {
        resolveWelcome = resolve;
      });
      setStatus({
        connection: 'connecting',
        stalled: false,
        stoppedReason: undefined,
      });
      const attach = (resolved: ResolvedLoopbackToken) => {
        if (disconnected || gen !== connectGen) {
          resolveWelcome?.();
          return;
        }
        if (resolved.kind === 'stop') {
          stopTransport(resolved.stop);
          resolveWelcome?.();
          return;
        }
        const { token } = resolved;
        const peerId = `loopback-${Math.random().toString(36).slice(2, 8)}`;
        activePeerId = peerId;
        const conn = server.connect(
          {
            close: (code?: number) => {
              if (gen !== connectGen) return;
              if (activeConn === conn) {
                activeConn = null;
                activePeerId = null;
              }
              flushPendingReceipts('closed');
              if (
                !disconnected &&
                status.connection !== 'stopped' &&
                (code === 4401 || code === 4403 || !receivedWelcome)
              ) {
                stopTransport('auth');
              }
              resolveWelcome?.();
            },
            send: (frame: string) => {
              if (typeof frame !== 'string') return;
              if (frame.startsWith('p:')) {
                try {
                  const p = JSON.parse(frame.slice(2)) as Record<
                    string,
                    unknown
                  >;
                  if (p && typeof p === 'object') {
                    const hasSelection = 'selection' in p;
                    const cursor: SyncRemoteCursor & Record<string, unknown> = {
                      ...p,
                      actor:
                        typeof p.actor === 'string' && p.actor.length > 0
                          ? p.actor
                          : typeof p.peer === 'string'
                            ? p.peer
                            : 'remote',
                      ...(typeof p.kind === 'string' ? { kind: p.kind } : {}),
                      ...(p.meta && typeof p.meta === 'object'
                        ? { meta: p.meta as SyncPresenceMeta }
                        : {}),
                      peer:
                        typeof p.peer === 'string' && p.peer.length > 0
                          ? p.peer
                          : 'remote',
                      ...(typeof p.removed === 'boolean'
                        ? { removed: p.removed }
                        : {}),
                      ...(hasSelection
                        ? {
                            selection:
                              (p.selection as SyncRemoteCursor['selection']) ??
                              null,
                          }
                        : {}),
                    } as SyncRemoteCursor & Record<string, unknown>;
                    for (const l of [...presenceListeners]) {
                      l(cursor);
                    }
                  }
                } catch {
                  // Ignore malformed presence frame
                }
                return;
              }
              try {
                const parsed = JSON.parse(frame) as Record<string, unknown>;
                if (parsed?.type === 'error' || parsed?.type === 'refused') {
                  awaitingCatchupBatch = false;
                  pendingWelcomeStatus = null;
                  if (parsed.reason === 'epoch') {
                    lastKnownRevision = null;
                  }
                  const stoppedReason: SyncStoppedReason =
                    parsed.reason === 'unauthorized'
                      ? 'auth'
                      : parsed.reason === 'epoch' ||
                          parsed.reason === 'protocol' ||
                          parsed.reason === 'unservable'
                        ? parsed.reason
                        : 'error';
                  stopTransport(stoppedReason);
                  resolveWelcome?.();
                  return;
                }
                if (parsed?.type === 'welcome') {
                  receivedWelcome = true;
                  if (isValidGrant(parsed.grant)) {
                    welcomeGrant = parsed.grant;
                  }
                  if (typeof parsed.projectionToken === 'string') {
                    welcomeProjectionToken = parsed.projectionToken;
                  } else {
                    welcomeProjectionToken = undefined;
                  }
                  const access =
                    parsed.access === 'edit' ||
                    parsed.access === 'read' ||
                    parsed.access === 'suggest'
                      ? parsed.access
                      : welcomeGrant?.access;
                  const hasCatchup = parsed.hasCatchup === true;
                  if (!hasCatchup) {
                    advanceRevision(parsed.revision ?? parsed.version);
                  }
                  const metaPatch: Partial<SyncStatus> = {
                    ...(access ? { access } : {}),
                    ...(welcomeGrant?.actor
                      ? { actor: welcomeGrant.actor }
                      : typeof parsed.actor === 'string'
                        ? { actor: parsed.actor }
                        : {}),
                    ...(typeof parsed.decide === 'boolean'
                      ? { decide: parsed.decide }
                      : {}),
                    ...(welcomeGrant?.delegatedActors !== undefined
                      ? { delegatedActors: welcomeGrant.delegatedActors }
                      : {}),
                    ...(typeof parsed.peer === 'string'
                      ? { peer: parsed.peer }
                      : {}),
                  };
                  if (hasCatchup) {
                    awaitingCatchupBatch = true;
                    pendingWelcomeStatus = metaPatch;
                  } else {
                    awaitingCatchupBatch = false;
                    pendingWelcomeStatus = null;
                    setStatus({
                      ...metaPatch,
                      connection: 'connected',
                      stalled: false,
                      stoppedReason: undefined,
                      ...(lastKnownRevision !== null
                        ? { version: lastKnownRevision }
                        : {}),
                    });
                    resolveWelcome?.();
                  }
                  return;
                }
                if (parsed?.type === 'grant') {
                  if (isValidGrant(parsed.grant)) {
                    welcomeGrant = parsed.grant;
                    setStatus({
                      access: welcomeGrant.access,
                      actor: welcomeGrant.actor,
                      ...(welcomeGrant.decide !== undefined
                        ? { decide: welcomeGrant.decide }
                        : {}),
                      delegatedActors: welcomeGrant.delegatedActors,
                    });
                  }
                  if (typeof parsed.projectionToken === 'string') {
                    welcomeProjectionToken = parsed.projectionToken;
                  }
                  return;
                }
                if (
                  parsed?.type === 'receipt' &&
                  typeof parsed.seq === 'number'
                ) {
                  const resolvers = pendingReceipts.get(parsed.seq);
                  if (resolvers && resolvers.length > 0) {
                    pendingReceipts.delete(parsed.seq);
                    const rawRes =
                      parsed.result && typeof parsed.result === 'object'
                        ? (parsed.result as ServerAdmissionResult)
                        : ({
                            accepted: parsed.ok === true,
                            ...(typeof parsed.code === 'string'
                              ? { code: parsed.code }
                              : {}),
                            ...(typeof parsed.reason === 'string'
                              ? { reason: parsed.reason }
                              : {}),
                            revision:
                              typeof parsed.version === 'number'
                                ? parsed.version
                                : 0,
                            status:
                              parsed.status === 'accepted'
                                ? 'accepted'
                                : 'refused',
                          } as ServerAdmissionResult);
                    for (const resolver of resolvers) {
                      resolver(rawRes);
                    }
                  }
                  return;
                }
                if (parsed?.type === 'event' && parsed.event) {
                  for (const l of [...eventListeners]) {
                    l(parsed.event as SyncRoomEvent);
                  }
                  return;
                }
                if (
                  parsed?.type === 'batch' &&
                  Array.isArray(parsed.envelopes)
                ) {
                  for (const rawEnv of parsed.envelopes) {
                    dispatchWireEnvelope(rawEnv);
                  }
                  advanceRevision(parsed.revision ?? parsed.version);
                  if (awaitingCatchupBatch) {
                    awaitingCatchupBatch = false;
                    const welcomePatch = pendingWelcomeStatus ?? {};
                    pendingWelcomeStatus = null;
                    setStatus({
                      ...welcomePatch,
                      connection: 'connected',
                      stalled: false,
                      stoppedReason: undefined,
                      ...(lastKnownRevision !== null
                        ? { version: lastKnownRevision }
                        : {}),
                    });
                    resolveWelcome?.();
                  } else if (lastKnownRevision !== null) {
                    setStatus({ version: lastKnownRevision });
                  }
                  return;
                }
                dispatchWireEnvelope(parsed);
              } catch {
                // Ignore non-JSON string messages
              }
            },
          },
          {
            ...(options?.grant ? { grant: options.grant } : {}),
            ...(reqHeaders ? { headers: reqHeaders } : {}),
            ...(options?.lens !== undefined ? { lens: options.lens } : {}),
            peerId,
            room,
            ...(token !== undefined ? { token } : {}),
          }
        );
        if (disconnected || gen !== connectGen) {
          conn.close();
          if (activePeerId === peerId) activePeerId = null;
          return;
        }
        activeConn = conn;
        if (status.connection !== 'stopped') {
          void conn.receive(
            JSON.stringify({
              epoch: null,
              protocol: 5,
              room,
              schema: lastSchemaIdentity,
              ...(token !== undefined ? { token } : {}),
              type: 'hello',
              version: lastKnownRevision,
            })
          );
        }
      };

      if (typeof rawToken === 'function') {
        try {
          const res = rawToken();
          if (isThenable(res)) {
            connectPromise = Promise.resolve(res).then(
              (val) => {
                if (gen !== connectGen) return;
                connectPromise = null;
                attach(unwrapTokenResult(val));
              },
              () => {
                if (gen !== connectGen) return;
                connectPromise = null;
                activePeerId = null;
                if (!disconnected) stopTransport('auth', true);
                resolveWelcome?.();
              }
            );
          } else {
            connectPromise = null;
            attach(unwrapTokenResult(res));
          }
        } catch {
          connectPromise = null;
          activePeerId = null;
          if (!disconnected) stopTransport('auth', true);
          resolveWelcome?.();
        }
      } else {
        connectPromise = null;
        attach({ kind: 'token', token: rawToken ?? options?.token });
      }
    },
    disconnect: () => {
      connectGen += 1;
      disconnected = true;
      activePeerId = null;
      connectPromise = null;
      activeConn?.close();
      activeConn = null;
      awaitingCatchupBatch = false;
      pendingWelcomeStatus = null;
      flushPendingReceipts('disconnected');
      resolveWelcome?.();
      setStatus({
        connection: 'offline',
        stalled: false,
        stoppedReason: 'manual',
      });
    },
    getInitialSnapshot: async () => {
      if (connectPromise) await connectPromise;
      if (welcomePromise) {
        await welcomePromise;
      }
      if (status.connection === 'stopped') {
        throw new Error(
          `Sync transport stopped: ${status.stoppedReason ?? 'auth'}`
        );
      }
      if (activePeerId) {
        return server.getSnapshotAsync(room, {
          ...options,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          peerId: activePeerId,
        });
      }
      const resolved = await resolveTokenResult();
      if (resolved.kind === 'stop') {
        stopTransport(resolved.stop);
        return null;
      }
      return server.getSnapshotAsync(room, {
        ...options,
        ...(reqHeaders ? { headers: reqHeaders } : {}),
        ...(resolved.token !== undefined ? { token: resolved.token } : {}),
      });
    },
    getStatus: () => status,
    onEnvelope: (listener: (env: WireEnvelopeV4) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onEvent: (listener: (event: SyncRoomEvent) => void) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    onPresence: (listener: (cursor: SyncRemoteCursor) => void) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
    sendPresence: (payload) => {
      if (!activeConn || disconnected || status.connection === 'stopped') {
        return;
      }
      const raw = payload as Record<string, unknown>;
      void activeConn.receive(
        `p:${JSON.stringify({
          ...raw,
          actor: welcomeGrant?.actor ?? payload.actor,
          ...(payload.meta ? { meta: payload.meta } : {}),
          ...(status.peer ? { peer: status.peer } : {}),
          ...('selection' in raw ? { selection: payload.selection } : {}),
        })}`
      );
    },
    send: async (env: WireEnvelopeV4) => {
      const makeDisconnected = () => ({
        accepted: false,
        reason: 'disconnected',
        retryable: true,
        revision: server.getRoom(room).getRevision(),
        status: 'refused' as const,
      });
      if (connectPromise) await connectPromise;
      const sendGen = connectGen;
      if (disconnected || (connectAttempted && !activePeerId)) {
        return makeDisconnected();
      }
      if (welcomePromise) {
        await welcomePromise;
      }
      if (
        disconnected ||
        sendGen !== connectGen ||
        (connectAttempted && !activePeerId)
      ) {
        return makeDisconnected();
      }
      const peerId = activePeerId;
      const resolved: ResolvedLoopbackToken = peerId
        ? { kind: 'token', token: undefined }
        : await resolveTokenResult();
      if (resolved.kind === 'stop') {
        stopTransport(resolved.stop);
        return {
          accepted: false,
          reason: resolved.stop,
          revision: 0,
          status: 'refused',
        };
      }
      if (
        disconnected ||
        sendGen !== connectGen ||
        (connectAttempted && !activePeerId)
      ) {
        return makeDisconnected();
      }
      const grant = welcomeGrant ?? options?.grant;
      const hasDelegation = Boolean(grant?.delegatedActors?.length);
      const wireActorId =
        grant && !hasDelegation && grant.actor !== env.actorId
          ? grant.actor
          : env.actorId;
      const wireClientSeq = seqOffset + env.clientSeq;
      const wireEnv: WireEnvelopeV4 = {
        ...env,
        actorId: wireActorId,
        clientSeq: wireClientSeq,
      };
      localEnvByWireKey.set(`${wireActorId}:${wireClientSeq}`, {
        actorId: env.actorId,
        clientSeq: env.clientSeq,
      });
      let res: ServerAdmissionResult;
      const conn = activeConn;
      if (
        conn &&
        !disconnected &&
        status.connection !== 'stopped' &&
        !('ciphertext' in wireEnv) &&
        wireEnv.encryptedPayload === undefined
      ) {
        const submitFrame = JSON.stringify({
          actor: wireActorId,
          base: wireEnv.baseRevision,
          change: { steps: wireEnv.steps, version: 4 },
          ...(welcomeProjectionToken !== undefined
            ? { projectionToken: welcomeProjectionToken }
            : {}),
          seq: wireClientSeq,
          txId: `${wireActorId}:${wireClientSeq}`,
          type: 'submit',
          writer: wireActorId,
        });
        res = await new Promise<ServerAdmissionResult>((resolve) => {
          let list = pendingReceipts.get(wireClientSeq);
          if (!list) {
            list = [];
            pendingReceipts.set(wireClientSeq, list);
          }
          list.push(resolve);
          const settlePending = (reason: string) => {
            const current = pendingReceipts.get(wireClientSeq);
            if (!current) return;
            const idx = current.indexOf(resolve);
            if (idx !== -1) {
              current.splice(idx, 1);
              if (current.length === 0) pendingReceipts.delete(wireClientSeq);
              resolve({
                accepted: false,
                reason,
                revision: 0,
                status: 'refused',
              });
            }
          };
          void Promise.resolve(conn.receive(submitFrame)).then(
            () => {
              // If the server closed or silently dropped the frame without sending a receipt, settle cleanly.
              settlePending('refused');
            },
            () => {
              settlePending('error');
            }
          );
        });
      } else {
        res = await server.admit(room, wireEnv, {
          ...options,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          ...(peerId ? { peerId } : {}),
          ...(resolved.token !== undefined ? { token: resolved.token } : {}),
        });
      }
      if (res.accepted) {
        advanceRevision(res.revision);
      }
      if (res.accepted && res.committed) {
        return {
          ...res,
          committed: {
            ...res.committed,
            actorId: env.actorId,
            clientSeq: env.clientSeq,
          },
        };
      }
      return res;
    },
    subscribeStatus: (listener: () => void) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}
