import type { SchemaIdentity } from '../../core';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isString,
  makeSub,
  nonEmptyString,
} from '../../core/plugin-utils';
import type {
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
  isValidAccess,
  isValidGrant,
  type LoopbackTransportRequest,
  refusedResult,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerConnection,
  tryIgnore,
} from './server-types';
import type { ServerAdmissionResult, SyncGrant } from './types';

type ResolvedLoopbackToken =
  | { readonly kind: 'stop'; readonly stop: 'auth' | 'room' }
  | { readonly kind: 'token'; readonly token: string | undefined };

const DIRECT_STOP_REASONS = new Set(['epoch', 'protocol', 'unservable']);
let loopbackSessionCounter = 0;

const emitSet = <T>(set: Set<(value: T) => void>, value?: T) => {
  for (const l of [...set]) l(value as T);
};

function unwrapTokenResult(
  raw: SyncTokenResult | undefined
): ResolvedLoopbackToken {
  if (isString(raw)) return { kind: 'token', token: raw };
  if (isObj(raw)) {
    if ('stop' in raw && (raw.stop === 'auth' || raw.stop === 'room')) {
      return { kind: 'stop', stop: raw.stop };
    }
    if ('token' in raw && isString(raw.token)) {
      return { kind: 'token', token: raw.token };
    }
  }
  return { kind: 'token', token: undefined };
}

function normalizePresenceCursor(
  p: Record<string, unknown>
): SyncRemoteCursor & Record<string, unknown> {
  return {
    ...p,
    actor: nonEmptyString(p.actor) ?? nonEmptyString(p.peer) ?? 'remote',
    ...(isString(p.kind) && { kind: p.kind }),
    ...(isObj(p.meta) && { meta: p.meta }),
    peer: nonEmptyString(p.peer) ?? 'remote',
    ...(typeof p.removed === 'boolean' && { removed: p.removed }),
    ...('selection' in p && {
      selection: (p.selection as SyncRemoteCursor['selection']) ?? null,
    }),
  } as SyncRemoteCursor & Record<string, unknown>;
}

function parseReceiptResult(
  parsed: Record<string, unknown>
): ServerAdmissionResult {
  if (isObj(parsed.result)) {
    return parsed.result as unknown as ServerAdmissionResult;
  }
  return {
    accepted: parsed.ok === true,
    ...(isString(parsed.code) && { code: parsed.code }),
    ...(isString(parsed.reason) && { reason: parsed.reason }),
    revision: isNumber(parsed.version) ? parsed.version : 0,
    status: parsed.status === 'accepted' ? 'accepted' : 'refused',
  };
}

/** Creates an in-process `SyncTransport` wired directly to a `SyncServer`. */
export function loopbackTransport(
  server: SyncServer,
  roomOrRequest: string | LoopbackTransportRequest,
  options?: SyncServerCallOptions
): SyncTransport {
  const seqOffset = (loopbackSessionCounter += 1) * 1_000_000;
  const localEnvByWireKey = new Map<
    string,
    { readonly actorId: string; readonly clientSeq: number }
  >();
  const room = isString(roomOrRequest) ? roomOrRequest : roomOrRequest.room;
  const reqHeaders = isString(roomOrRequest)
    ? options?.headers
    : (roomOrRequest.headers ?? options?.headers);
  const rawToken = isString(roomOrRequest)
    ? options?.token
    : roomOrRequest.token;
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const presenceListeners = new Set<(cursor: SyncRemoteCursor) => void>();
  const statusListeners = new Set<() => void>();
  const pendingReceipts = new Map<
    number,
    Array<(res: ServerAdmissionResult) => void>
  >();
  let welcomeGrant: SyncGrant | undefined;
  let welcomePromise: Promise<void> | null = null;
  let resolveWelcome: (() => void) | null = null;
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
  let welcomeProjectionToken: string | undefined;
  let lastSchemaIdentity: SchemaIdentity | null = null;
  let status: SyncStatus = Object.freeze({
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  });

  const advanceRevision = (rev: unknown) => {
    if (
      isNumber(rev) &&
      (lastKnownRevision === null || rev > lastKnownRevision)
    ) {
      lastKnownRevision = rev;
    }
  };
  const flushPendingReceipts = (reason: string) => {
    for (const resolvers of pendingReceipts.values()) {
      for (const resolve of resolvers) resolve(refusedResult(reason));
    }
    pendingReceipts.clear();
  };
  const setStatus = (patch: Partial<SyncStatus>) => {
    status = Object.freeze({ ...status, ...patch });
    emitSet(statusListeners);
  };
  const stopTransport = (stoppedReason: SyncStoppedReason, stalled = false) =>
    setStatus({ connection: 'stopped', stalled, stoppedReason });
  const completeWelcome = (patch: Partial<SyncStatus>) => {
    awaitingCatchupBatch = false;
    pendingWelcomeStatus = null;
    setStatus({
      ...patch,
      connection: 'connected',
      stalled: false,
      stoppedReason: undefined,
      ...(lastKnownRevision !== null && { version: lastKnownRevision }),
    });
    resolveWelcome?.();
  };
  const buildServerOpts = (
    peerId: string | null,
    token?: string
  ): SyncServerCallOptions => ({
    ...options,
    ...(reqHeaders && { headers: reqHeaders }),
    ...(peerId && { peerId }),
    ...(token !== undefined && { token }),
  });
  const dispatchWireEnvelope = (rawEnv: unknown): void => {
    if (!isObj(rawEnv) || rawEnv.version !== 4 || !isString(rawEnv.actorId)) {
      return;
    }
    let env = rawEnv as unknown as WireEnvelopeV4;
    advanceRevision(env.revision);
    const mapped = localEnvByWireKey.get(`${env.actorId}:${env.clientSeq}`);
    if (mapped) {
      env = { ...env, actorId: mapped.actorId, clientSeq: mapped.clientSeq };
    }
    emitSet(listeners, env);
  };
  const resolveTokenResult = async (): Promise<ResolvedLoopbackToken> =>
    isFunction(rawToken)
      ? unwrapTokenResult(await rawToken())
      : { kind: 'token', token: rawToken ?? options?.token };

  const handleServerFrame = (frame: string): void => {
    if (!isString(frame)) return;
    if (frame.startsWith('p:')) {
      tryIgnore(() => {
        const p: unknown = JSON.parse(frame.slice(2));
        if (isObj(p)) emitSet(presenceListeners, normalizePresenceCursor(p));
      });
      return;
    }
    tryIgnore(() => {
      const parsed: unknown = JSON.parse(frame);
      if (!isObj(parsed)) return;
      const { type } = parsed;
      if (type === 'error' || type === 'refused') {
        awaitingCatchupBatch = false;
        pendingWelcomeStatus = null;
        if (parsed.reason === 'epoch') lastKnownRevision = null;
        stopTransport(
          parsed.reason === 'unauthorized'
            ? 'auth'
            : isString(parsed.reason) && DIRECT_STOP_REASONS.has(parsed.reason)
              ? (parsed.reason as SyncStoppedReason)
              : 'error'
        );
        resolveWelcome?.();
      } else if (type === 'welcome') {
        receivedWelcome = true;
        if (isValidGrant(parsed.grant)) welcomeGrant = parsed.grant;
        welcomeProjectionToken = isString(parsed.projectionToken)
          ? parsed.projectionToken
          : undefined;
        const access = isValidAccess(parsed.access)
          ? parsed.access
          : welcomeGrant?.access;
        const actor =
          welcomeGrant?.actor ??
          (isString(parsed.actor) ? parsed.actor : undefined);
        const hasCatchup = parsed.hasCatchup === true;
        if (!hasCatchup) advanceRevision(parsed.revision ?? parsed.version);
        const metaPatch: Partial<SyncStatus> = {
          ...(access && { access }),
          ...(actor !== undefined && { actor }),
          ...(typeof parsed.decide === 'boolean' && { decide: parsed.decide }),
          ...(welcomeGrant?.delegatedActors !== undefined && {
            delegatedActors: welcomeGrant.delegatedActors,
          }),
          ...(isString(parsed.peer) && { peer: parsed.peer }),
        };
        if (hasCatchup) {
          awaitingCatchupBatch = true;
          pendingWelcomeStatus = metaPatch;
        } else {
          completeWelcome(metaPatch);
        }
      } else if (type === 'grant') {
        if (isValidGrant(parsed.grant)) {
          welcomeGrant = parsed.grant;
          setStatus({
            access: welcomeGrant.access,
            actor: welcomeGrant.actor,
            ...(welcomeGrant.decide !== undefined && {
              decide: welcomeGrant.decide,
            }),
            delegatedActors: welcomeGrant.delegatedActors,
          });
        }
        if (isString(parsed.projectionToken)) {
          welcomeProjectionToken = parsed.projectionToken;
        }
      } else if (type === 'receipt' && isNumber(parsed.seq)) {
        const resolvers = pendingReceipts.get(parsed.seq);
        if (resolvers?.length) {
          pendingReceipts.delete(parsed.seq);
          const rawRes = parseReceiptResult(parsed);
          for (const resolver of resolvers) resolver(rawRes);
        }
      } else if (type === 'event' && parsed.event) {
        emitSet(eventListeners, parsed.event as SyncRoomEvent);
      } else if (type === 'batch' && Array.isArray(parsed.envelopes)) {
        for (const rawEnv of parsed.envelopes) dispatchWireEnvelope(rawEnv);
        advanceRevision(parsed.revision ?? parsed.version);
        if (awaitingCatchupBatch) completeWelcome(pendingWelcomeStatus ?? {});
        else if (lastKnownRevision !== null) {
          setStatus({ version: lastKnownRevision });
        }
      } else {
        dispatchWireEnvelope(parsed);
      }
    });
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
            send: handleServerFrame,
          },
          {
            ...(options?.grant && { grant: options.grant }),
            ...(reqHeaders && { headers: reqHeaders }),
            ...(options?.lens !== undefined && { lens: options.lens }),
            peerId,
            room,
            ...(token !== undefined && { token }),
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
              ...(token !== undefined && { token }),
              type: 'hello',
              version: lastKnownRevision,
            })
          );
        }
      };

      const failToken = () => {
        connectPromise = null;
        activePeerId = null;
        if (!disconnected) stopTransport('auth', true);
        resolveWelcome?.();
      };
      if (isFunction(rawToken)) {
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
                if (gen === connectGen) failToken();
              }
            );
          } else {
            connectPromise = null;
            attach(unwrapTokenResult(res));
          }
        } catch {
          failToken();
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
      if (welcomePromise) await welcomePromise;
      if (status.connection === 'stopped') {
        throw new Error(
          `Sync transport stopped: ${status.stoppedReason ?? 'auth'}`
        );
      }
      if (activePeerId) {
        return server.getSnapshotAsync(room, buildServerOpts(activePeerId));
      }
      const resolved = await resolveTokenResult();
      if (resolved.kind === 'stop') {
        stopTransport(resolved.stop);
        return null;
      }
      return server.getSnapshotAsync(
        room,
        buildServerOpts(null, resolved.token)
      );
    },
    getStatus: () => status,
    onEnvelope: makeSub(listeners),
    onEvent: makeSub(eventListeners),
    onPresence: makeSub(presenceListeners),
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
          ...('selection' in raw && { selection: payload.selection }),
        })}`
      );
    },
    send: async (env: WireEnvelopeV4) => {
      const makeDisconnected = () => ({
        ...refusedResult('disconnected', server.getRoom(room).getRevision()),
        retryable: true,
      });
      if (connectPromise) await connectPromise;
      const sendGen = connectGen;
      const isStale = () =>
        disconnected ||
        sendGen !== connectGen ||
        (connectAttempted && !activePeerId);
      if (isStale()) return makeDisconnected();
      if (welcomePromise) await welcomePromise;
      if (isStale()) return makeDisconnected();
      const peerId = activePeerId;
      const resolved: ResolvedLoopbackToken = peerId
        ? { kind: 'token', token: undefined }
        : await resolveTokenResult();
      if (resolved.kind === 'stop') {
        stopTransport(resolved.stop);
        return refusedResult(resolved.stop);
      }
      if (isStale()) return makeDisconnected();
      const grant = welcomeGrant ?? options?.grant;
      const wireActorId =
        grant && !grant.delegatedActors?.length && grant.actor !== env.actorId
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
      const conn = activeConn;
      const res =
        conn &&
        !disconnected &&
        status.connection !== 'stopped' &&
        !('ciphertext' in wireEnv) &&
        wireEnv.encryptedPayload === undefined
          ? await new Promise<ServerAdmissionResult>((resolve) => {
              getOrInit(pendingReceipts, wireClientSeq, () => []).push(resolve);
              const settlePending = (reason: string) => {
                const current = pendingReceipts.get(wireClientSeq);
                const idx = current ? current.indexOf(resolve) : -1;
                if (current && idx !== -1) {
                  current.splice(idx, 1);
                  if (!current.length) pendingReceipts.delete(wireClientSeq);
                  resolve(refusedResult(reason));
                }
              };
              void Promise.resolve(
                conn.receive(
                  JSON.stringify({
                    actor: wireActorId,
                    base: wireEnv.baseRevision,
                    change: { steps: wireEnv.steps, version: 4 },
                    ...(welcomeProjectionToken !== undefined && {
                      projectionToken: welcomeProjectionToken,
                    }),
                    seq: wireClientSeq,
                    txId: `${wireActorId}:${wireClientSeq}`,
                    type: 'submit',
                    writer: wireActorId,
                  })
                )
              ).then(
                () => settlePending('refused'),
                () => settlePending('error')
              );
            })
          : await server.admit(
              room,
              wireEnv,
              buildServerOpts(peerId, resolved.token)
            );
      if (res.accepted) advanceRevision(res.revision);
      return res.accepted && res.committed
        ? {
            ...res,
            committed: {
              ...res.committed,
              actorId: env.actorId,
              clientSeq: env.clientSeq,
            },
          }
        : res;
    },
    subscribeStatus: makeSub(statusListeners),
  };
}
