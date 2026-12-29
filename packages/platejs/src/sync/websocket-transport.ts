import type { DocumentValue } from '../core';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  makeSub,
  nonEmptyString,
} from '../core/plugin-utils';
import {
  matchesDelegatedActorList,
  type SyncConnectionState,
  type SyncPendingWireBinding,
  type SyncRoomEvent,
  type SyncStatus,
  type SyncStoppedReason,
  type SyncTransport,
  type SyncTransportConnectOptions,
} from './contracts';
import { UTF8_DECODER } from './e2ee/utf8';
import {
  AUTH_STOP_CLOSE_CODES,
  buildSubmitPayload,
  emitSet,
  errMsg,
  MAX_TIMEOUT_MS,
  parseJson,
  parseReceiptOrAck,
  parseRev,
  parseWelcomeOrGrantMeta,
  posSafeInt,
  PROACTIVE_REFRESH_LEAD_MS,
  resolveValidExpiresAt,
  sendJson,
  tryOr,
  VALID_WS_PROTOCOL_TOKEN_RE,
  type WebSocketLike,
  type WebSocketTransportOptions,
  wireKey,
} from './websocket-wire';
import { isWireEnvelopeV4, type WireEnvelopeV4 } from './wire';

const PHASE_INIT = 0;
const PHASE_CATCHUP = 1;
const PHASE_SNAPSHOT = 2;
const PHASE_READY = 3;
const TIMER_RECONNECT = 0;
const TIMER_REFRESH = 1;

interface QueuedFrame {
  readonly env: WireEnvelopeV4;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: unknown) => void;
}

/** Creates a reconnecting WebSocket sync transport with presence and token support. */
export function webSocketTransport(
  options: WebSocketTransportOptions
): SyncTransport & {
  readonly close: () => void;
  readonly onEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  readonly onPresence: (listener: (frame: unknown) => void) => () => void;
  readonly sendPresence: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly url: string;
} {
  let status: SyncStatus = Object.freeze({
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  });
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const presenceListeners = new Set<(frame: unknown) => void>();
  const snapshotListeners = new Set<
    (snap: { readonly revision: number; readonly value: DocumentValue }) => void
  >();
  const statusListeners = new Set<() => void>();
  const queue: QueuedFrame[] = [];
  const pendingReceipts = new Map<number, QueuedFrame>();
  const pendingAckQueue: QueuedFrame[] = [];
  const cryptoObj = globalThis.crypto;
  let seqOffset =
    (((cryptoObj?.getRandomValues
      ? cryptoObj.getRandomValues(new Uint32Array(1))[0]
      : Math.floor(Math.random() * 8_000_000)) %
      8_000_000) +
      1) *
    1_000_000;
  const pendingWireBindingsByKey = new Map<string, SyncPendingWireBinding>();
  const wireSeqByLocalKey = new Map<string, number>();
  const localEnvByWireKey = new Map<string, readonly [string, number]>();
  const timers: Array<ReturnType<typeof setTimeout> | undefined> = [];
  let socket: WebSocketLike | null = null;
  let detachSocketListeners: (() => void) | null = null;
  let manualClose = false;
  let reconnectAttempt = 0;
  let connectGeneration = 0;
  let tokenInFlight = false;
  let lastProactiveRefreshAt = 0;
  let authRetryPending = false;
  let rejectedAuthToken: string | undefined;
  let phase = PHASE_INIT;
  let lastKnownRevision: number | null = null;
  let activeToken: string | undefined;
  let activeExpiresAt: number | undefined;
  let welcomeActor: string | undefined;
  let welcomeDelegatedActors: readonly unknown[] | undefined;
  let welcomeProjectionToken: string | undefined;
  let pendingPresence: Readonly<Record<string, unknown>> | null = null;
  let deferred = 0;
  let detachVisibilityListener: (() => void) | null = null;
  let forceHiddenReconnect = false;
  let nextRetryAt = 0;

  const tokenGetter =
    options.getToken ?? (isFunction(options.token) ? options.token : undefined);
  const baseDelay = Math.max(50, options.reconnectDelayMs ?? 500);
  const maxDelay = Math.max(baseDelay, options.maxReconnectDelayMs ?? 60_000);

  const isHidden = () => Boolean(options.visibility?.isHidden());
  const canDefer = () =>
    isHidden() && queue.length === 0 && !forceHiddenReconnect;
  const isGrantExpired = () =>
    activeExpiresAt !== undefined && Date.now() >= activeExpiresAt;
  const clearDeferred = () => {
    deferred = 0;
    detachVisibilityListener?.();
    detachVisibilityListener = null;
  };
  const armReconnectAt = (ms: number, authRecovery: boolean) => {
    setTimer(TIMER_RECONNECT, Math.max(50, ms), () => {
      if (manualClose) return;
      if (canDefer()) defer(authRecovery ? 2 : 1);
      else startConnect(authRecovery);
    });
  };
  const connectAfterBackoff = (authRecovery: boolean) => {
    const rem = nextRetryAt - Date.now();
    if (rem > 0) armReconnectAt(rem, authRecovery);
    else startConnect(authRecovery);
  };
  const defer = (mode: number) => {
    deferred = mode;
    if (detachVisibilityListener || !options.visibility) return;
    detachVisibilityListener = options.visibility.subscribe(() => {
      if (isHidden() || manualClose) return;
      const pending = deferred;
      clearDeferred();
      if (pending === 3) {
        if (!activeWs()) return;
        if (isGrantExpired()) expireActiveSocketAndReconnect();
        else if (nextRetryAt > Date.now()) retryRefresh();
        else runProactiveRefresh();
      } else if (pending && status.connection !== 'stopped') {
        connectAfterBackoff(pending === 2);
      }
    });
  };

  const setStatus = (next?: Partial<SyncStatus>) => {
    status = Object.freeze({ ...status, ...next, unsent: queue.length });
    emitSet(statusListeners);
  };
  const setConn = (
    connection: SyncConnectionState,
    stalled = false,
    stoppedReason?: SyncStoppedReason
  ) => setStatus({ connection, stalled, stoppedReason });
  const clearTimer = (slot?: 0 | 1) => {
    for (const idx of slot === undefined ? ([0, 1] as const) : [slot]) {
      clearTimeout(timers[idx]);
      timers[idx] = undefined;
    }
  };
  const setTimer = (slot: 0 | 1, ms: number, fn: () => void) => {
    clearTimer(slot);
    timers[slot] = setTimeout(() => {
      timers[slot] = undefined;
      fn();
    }, ms);
  };
  const failConn = (
    connection: SyncConnectionState,
    reason: SyncStoppedReason,
    message: string,
    stalled = false
  ) => {
    for (const item of queue.splice(0)) item.reject(new Error(message));
    setConn(connection, stalled, reason);
  };
  const failClosed = () =>
    failConn(
      'offline',
      'closed',
      'WebSocket connection closed before frame could be delivered',
      true
    );
  const setManualOffline = () =>
    failConn('offline', 'manual', 'WebSocket transport disconnected');
  const resetAuth = () => {
    authRetryPending = false;
    rejectedAuthToken = undefined;
  };
  const closeSocket = (
    target: WebSocketLike | null,
    reason?: string,
    settle = true
  ) => {
    if (socket === target) {
      socket = null;
      phase = PHASE_INIT;
      detachSocketListeners?.();
      detachSocketListeners = null;
    }
    if (reason) tryOr(() => target?.close(1000, reason));
    if (!settle) return;
    for (const entry of [
      ...pendingReceipts.values(),
      ...pendingAckQueue.splice(0),
    ]) {
      entry.resolve({
        accepted: false,
        reason: 'disconnected',
        retryable: true,
        revision: lastKnownRevision ?? 0,
        status: 'refused',
      });
    }
    pendingReceipts.clear();
  };
  const resetRun = (clearAll = true) => {
    connectGeneration += 1;
    tokenInFlight = false;
    clearTimer(clearAll ? undefined : TIMER_REFRESH);
    if (clearAll || deferred === 3) clearDeferred();
  };
  const stopTransport = (
    reason: SyncStoppedReason,
    message: string,
    stalled = false
  ) => {
    resetRun();
    resetAuth();
    failConn('stopped', reason, message, stalled);
  };

  const activeWs = () =>
    socket && socket.readyState === 1 && phase === PHASE_READY ? socket : null;
  const advanceRev = (rev: number | null, force = false): boolean => {
    if (
      rev === null ||
      (!force && lastKnownRevision !== null && rev <= lastKnownRevision)
    ) {
      return false;
    }
    lastKnownRevision = rev;
    return true;
  };
  const syncRev = (rev: number | null, allowPull = true) => {
    if (
      allowPull &&
      rev !== null &&
      lastKnownRevision !== null &&
      rev > lastKnownRevision + 1
    ) {
      const ws = activeWs();
      if (ws) {
        tryOr(() => sendJson(ws, { since: lastKnownRevision, type: 'pull' }));
      }
      return;
    }
    if (advanceRev(rev)) setStatus({ version: lastKnownRevision });
  };
  const resolveWireActor = (actorId: string) =>
    welcomeActor &&
    !matchesDelegatedActorList(welcomeDelegatedActors, actorId, 2) &&
    welcomeActor !== actorId
      ? welcomeActor
      : actorId;
  const bindWire = (
    wireActor: string,
    wireSeq: number,
    actorId: string,
    clientSeq: number
  ) => localEnvByWireKey.set(wireKey(wireActor, wireSeq), [actorId, clientSeq]);

  const emitEnvelope = (rawEnv: WireEnvelopeV4) => {
    const mapped = localEnvByWireKey.get(
      wireKey(rawEnv.actorId, rawEnv.clientSeq)
    );
    const env = mapped
      ? { ...rawEnv, actorId: mapped[0], clientSeq: mapped[1] }
      : rawEnv;
    if (isNumber(env.revision)) syncRev(env.revision);
    emitSet(listeners, env);
  };
  const emitIfEnvelope = (raw: unknown) => {
    const candidate = isWireEnvelopeV4(raw)
      ? raw
      : isObj(raw) && isWireEnvelopeV4(raw.envelope)
        ? raw.envelope
        : null;
    if (candidate) emitEnvelope(candidate);
  };
  const sendPresenceOnSocket = (
    ws: WebSocketLike,
    frame: Readonly<Record<string, unknown>>
  ) =>
    tryOr(() =>
      sendJson(
        ws,
        {
          ...frame,
          ...(welcomeActor && { actor: welcomeActor }),
          ...(status.peer && { peer: status.peer }),
        },
        'p:'
      )
    );

  const sendEnvelopeOnSocket = (ws: WebSocketLike, item: QueuedFrame) => {
    const { env } = item;
    const wireSeq = getOrInit(
      wireSeqByLocalKey,
      wireKey(env.actorId, env.clientSeq),
      () => seqOffset + env.clientSeq
    );
    const wireActor = resolveWireActor(env.actorId);
    bindWire(wireActor, wireSeq, env.actorId, env.clientSeq);
    const { isEncrypted, payload } = buildSubmitPayload(
      env,
      wireActor,
      wireSeq,
      welcomeProjectionToken
    );
    try {
      if (isEncrypted) pendingAckQueue.push(item);
      else pendingReceipts.set(wireSeq, item);
      sendJson(ws, payload);
    } catch (error) {
      pendingReceipts.delete(wireSeq);
      const ackIdx = pendingAckQueue.indexOf(item);
      if (ackIdx !== -1) pendingAckQueue.splice(ackIdx, 1);
      item.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const nextBackoffMs = (requested?: number, bump = true) => {
    const now = Date.now();
    const expMs = Math.min(
      maxDelay,
      baseDelay * 2 ** Math.min(reconnectAttempt, 10)
    );
    const ms = Math.max(requested ?? 0, expMs, nextRetryAt - now);
    if (bump) reconnectAttempt += 1;
    nextRetryAt = now + ms;
    return ms;
  };

  const scheduleReconnect = (
    delay?: number,
    authRecovery = authRetryPending,
    incrementAttempt = delay === undefined
  ) => {
    if (manualClose || timers[TIMER_RECONNECT]) return;
    const ms = nextBackoffMs(delay, incrementAttempt);
    if (canDefer()) defer(authRecovery ? 2 : 1);
    else armReconnectAt(ms, authRecovery);
  };

  const expireActiveSocketAndReconnect = () => {
    const ws = socket;
    resetRun(false);
    if (ws) closeSocket(ws, 'token-expired');
    failClosed();
    if (canDefer()) defer(1);
    else connectAfterBackoff(false);
  };

  const retryRefresh = (requestedDelay?: number) => {
    if (requestedDelay !== undefined) nextBackoffMs(requestedDelay, true);
    if (isGrantExpired()) {
      expireActiveSocketAndReconnect();
      return;
    }
    const now = Date.now();
    const cap =
      activeExpiresAt !== undefined ? activeExpiresAt - now : MAX_TIMEOUT_MS;
    const timerMs = Math.max(
      1,
      Math.min(nextRetryAt - now, cap, MAX_TIMEOUT_MS)
    );
    setTimer(TIMER_REFRESH, timerMs, () => {
      if (manualClose || !activeWs()) return;
      if (isGrantExpired()) expireActiveSocketAndReconnect();
      else if (Date.now() < nextRetryAt) retryRefresh();
      else if (isHidden()) defer(3);
      else runProactiveRefresh();
    });
  };

  const scheduleProactiveRefresh = (expiresAt: number | undefined) => {
    clearTimer(TIMER_REFRESH);
    if (!tokenGetter || manualClose || phase !== PHASE_READY || !expiresAt) {
      return;
    }
    const now = Date.now();
    const remaining = expiresAt - now;
    if (remaining <= 0) {
      expireActiveSocketAndReconnect();
      return;
    }
    if (
      lastProactiveRefreshAt > 0 &&
      now - lastProactiveRefreshAt < PROACTIVE_REFRESH_LEAD_MS &&
      remaining <= PROACTIVE_REFRESH_LEAD_MS
    ) {
      setTimer(TIMER_REFRESH, Math.min(remaining, MAX_TIMEOUT_MS), () => {
        if (!manualClose && activeWs()) {
          scheduleProactiveRefresh(activeExpiresAt);
        }
      });
      return;
    }
    const delay = Math.max(
      1,
      remaining - Math.min(PROACTIVE_REFRESH_LEAD_MS, Math.floor(remaining / 4))
    );
    setTimer(TIMER_REFRESH, Math.min(delay, MAX_TIMEOUT_MS), () => {
      if (manualClose || !activeWs()) return;
      if (delay > MAX_TIMEOUT_MS) scheduleProactiveRefresh(activeExpiresAt);
      else if (isHidden()) defer(3);
      else runProactiveRefresh();
    });
  };

  const tryAuthRecovery = (): boolean => {
    if (!tokenGetter || authRetryPending) return false;
    authRetryPending = true;
    rejectedAuthToken = activeToken;
    if (canDefer()) {
      failClosed();
      defer(2);
      return true;
    }
    startConnect(true);
    return true;
  };

  const resolveToken = (authRecovery = false, targetSocket?: WebSocketLike) => {
    if (!tokenGetter) return;
    const generation = connectGeneration;
    Promise.resolve()
      .then(() => tokenGetter())
      .then((raw) => {
        if (
          generation !== connectGeneration ||
          manualClose ||
          (targetSocket &&
            (activeWs() !== targetSocket || status.connection === 'stopped'))
        ) {
          return;
        }
        tokenInFlight = false;
        const isStr = isString(raw);
        if (!isStr) {
          if ('stop' in raw) {
            if (targetSocket) closeSocket(socket, 'auth-stopped');
            stopTransport(raw.stop, `Sync stopped (${raw.stop})`);
            return;
          }
          if ('retryAfterMs' in raw) {
            if (targetSocket) {
              retryRefresh(raw.retryAfterMs);
            } else {
              scheduleReconnect(raw.retryAfterMs, authRecovery, true);
              setConn('offline', true);
            }
            return;
          }
        }
        const token = isStr ? raw : raw.token;
        const expiresAt = isStr
          ? undefined
          : resolveValidExpiresAt(raw.expiresAt);
        if (targetSocket) {
          if (
            token === activeToken &&
            (!expiresAt ||
              (activeExpiresAt !== undefined && expiresAt <= activeExpiresAt))
          ) {
            return;
          }
          lastProactiveRefreshAt = Date.now();
          connectGeneration += 1;
          closeSocket(socket, 'token-refresh');
          setConn('connecting');
        } else if (
          authRetryPending &&
          rejectedAuthToken !== undefined &&
          token === rejectedAuthToken
        ) {
          stopTransport('auth', 'Sync stopped (auth)');
          return;
        }
        openSocket(token, expiresAt);
      })
      .catch((error: unknown) => {
        if (generation !== connectGeneration || manualClose) return;
        if (targetSocket) {
          if (socket === targetSocket) {
            tokenInFlight = false;
            retryRefresh(50);
          }
        } else {
          stopTransport(
            'auth',
            errMsg(error, 'Failed to resolve sync token'),
            true
          );
        }
      });
  };

  const runProactiveRefresh = () => {
    const ws = activeWs();
    if (
      tokenGetter &&
      !manualClose &&
      !tokenInFlight &&
      ws &&
      status.connection !== 'stopped'
    ) {
      tokenInFlight = true;
      resolveToken(false, ws);
    }
  };

  const completeWelcome = (ws: WebSocketLike) => {
    if (socket !== ws || manualClose) return;
    phase = PHASE_READY;
    reconnectAttempt = 0;
    nextRetryAt = 0;
    forceHiddenReconnect = false;
    clearDeferred();
    resetAuth();
    setStatus({
      connection: 'connected',
      stalled: false,
      stoppedReason: undefined,
      ...(lastKnownRevision !== null && { version: lastKnownRevision }),
    });
    scheduleProactiveRefresh(activeExpiresAt);
    if (pendingPresence) {
      const nextPresence = pendingPresence;
      pendingPresence = null;
      sendPresenceOnSocket(ws, nextPresence);
    }
    while (queue.length > 0 && activeWs() === ws) {
      const next = queue.shift();
      if (next) sendEnvelopeOnSocket(ws, next);
    }
    setStatus();
  };

  const applyWelcomeOrGrant = (
    ws: WebSocketLike,
    msg: Record<string, unknown>
  ) => {
    const parsed = parseWelcomeOrGrantMeta(msg);
    if (parsed.grantExp !== undefined) {
      activeExpiresAt =
        parsed.isWelcome && activeExpiresAt !== undefined
          ? Math.min(activeExpiresAt, parsed.grantExp)
          : parsed.grantExp;
      if (!parsed.isWelcome && phase === PHASE_READY) {
        scheduleProactiveRefresh(activeExpiresAt);
      }
    }
    if (parsed.isWelcome || parsed.projToken !== undefined) {
      welcomeProjectionToken = parsed.projToken;
    }
    if (!parsed.hasStatus) return;
    if (parsed.isWelcome || parsed.actor !== undefined) {
      welcomeActor = parsed.actor;
    }
    welcomeDelegatedActors = parsed.delegatedActors;
    if (!parsed.isWelcome) {
      setStatus(parsed.patch);
      return;
    }
    if (parsed.peer) parsed.patch.peer = parsed.peer;
    for (const b of pendingWireBindingsByKey.values()) {
      bindWire(
        resolveWireActor(b.actorId),
        b.wireClientSeq,
        b.actorId,
        b.clientSeq
      );
    }
    const nextPhase =
      msg.hasCatchup === true
        ? PHASE_CATCHUP
        : msg.hasSnapshot === true
          ? PHASE_SNAPSHOT
          : PHASE_READY;
    if (nextPhase === PHASE_READY) advanceRev(parseRev(msg));
    if (lastKnownRevision !== null) parsed.patch.version = lastKnownRevision;
    setStatus(parsed.patch);
    if (nextPhase === PHASE_READY) completeWelcome(ws);
    else phase = nextPhase;
  };

  const handleOpen = (ws: WebSocketLike) => {
    if (socket !== ws || manualClose) return;
    tryOr(() =>
      sendJson(ws, {
        epoch: null,
        protocol: 5,
        schema: null,
        ...(activeToken !== undefined && { token: activeToken }),
        type: 'hello',
        version: lastKnownRevision,
      })
    );
  };

  const handleMessage = (ws: WebSocketLike, event: unknown) => {
    if (socket !== ws) return;
    const rawData = isObj(event) && 'data' in event ? event.data : event;
    const text = isString(rawData)
      ? rawData
      : rawData instanceof Uint8Array || rawData instanceof ArrayBuffer
        ? UTF8_DECODER.decode(rawData)
        : null;
    if (text === null) {
      emitIfEnvelope(rawData);
      return;
    }
    if (text === 'pong') return;
    if (text.startsWith('p:')) {
      const p = parseJson(text.slice(2));
      if (isPlainObj(p)) tryOr(() => emitSet(presenceListeners, p));
      return;
    }
    const msg = parseJson(text);
    if (!isObj(msg)) return;

    const { type } = msg;
    if (type === 'error') {
      resetRun(false);
      const isUnauth = msg.reason === 'unauthorized';
      closeSocket(
        ws,
        isUnauth && tokenGetter && !authRetryPending
          ? 'auth-refresh'
          : 'server-error'
      );
      if (!isUnauth || !tryAuthRecovery()) {
        stopTransport(
          isUnauth ? 'auth' : 'error',
          isString(msg.message) ? msg.message : 'Sync server error'
        );
      }
      return;
    }

    if (type === 'welcome' || type === 'grant') {
      applyWelcomeOrGrant(ws, msg);
      return;
    }

    if (type === 'batch' || type === 'snapshot') {
      const isBatch = type === 'batch';
      if (!isBatch && phase === PHASE_CATCHUP) return;
      const rev = parseRev(msg);
      if (isBatch && Array.isArray(msg.envelopes)) {
        for (const item of msg.envelopes) {
          if (isWireEnvelopeV4(item)) emitEnvelope(item);
        }
      } else if (
        !isBatch &&
        isPlainObj(msg.document) &&
        Array.isArray(msg.document.children)
      ) {
        emitSet(snapshotListeners, {
          revision: rev ?? 0,
          value: msg.document as unknown as DocumentValue,
        });
      }
      const changed = advanceRev(rev, !isBatch && phase === PHASE_SNAPSHOT);
      if (phase !== PHASE_READY) completeWelcome(ws);
      else if (lastKnownRevision !== null && (isBatch || changed)) {
        setStatus({ version: lastKnownRevision });
      }
      return;
    }

    const isReceipt = type === 'receipt';
    const seq = isReceipt && isNumber(msg.seq) ? msg.seq : null;
    if (seq !== null || type === 'ack') {
      const pending =
        seq !== null ? pendingReceipts.get(seq) : pendingAckQueue.shift();
      if (!pending) return;
      if (seq !== null) pendingReceipts.delete(seq);
      const { accepted, resolved, rev } = parseReceiptOrAck(
        msg,
        isReceipt,
        pending.env
      );
      if (accepted && (!isReceipt || (rev !== null && rev > 0))) {
        syncRev(rev, isReceipt);
      }
      pending.resolve(resolved);
      return;
    }

    if (type === 'event' && isObj(msg.event)) {
      emitSet(eventListeners, msg.event as unknown as SyncRoomEvent);
      return;
    }

    emitIfEnvelope(msg);
  };

  const handleClose = (ws: WebSocketLike, event: unknown) => {
    if (socket !== ws) return;
    resetRun(false);
    closeSocket(ws);
    if (manualClose) {
      setManualOffline();
      return;
    }
    const closeCode =
      isObj(event) && isNumber(event.code) ? event.code : undefined;
    if (closeCode !== undefined && AUTH_STOP_CLOSE_CODES.has(closeCode)) {
      if (!tryAuthRecovery()) {
        stopTransport('auth', `Sync stopped (auth: ${closeCode})`);
      }
      return;
    }
    failClosed();
    scheduleReconnect();
  };

  const openSocket = (token?: string, expiresAt?: number) => {
    if (manualClose) return;
    tokenInFlight = false;
    activeToken = token;
    activeExpiresAt = expiresAt;
    clearTimer(TIMER_REFRESH);
    const WsCtor =
      options.WebSocket ?? (typeof WebSocket === 'function' ? WebSocket : null);
    let ws: WebSocketLike;
    try {
      if (!WsCtor) {
        throw new Error('WebSocket is not available in this runtime');
      }
      const protocols = isString(options.protocols)
        ? [options.protocols]
        : [...(options.protocols ?? ['editor-sync.v4'])];
      const bearer = nonEmptyString(token) ? `bearer.${token}` : '';
      if (
        bearer &&
        VALID_WS_PROTOCOL_TOKEN_RE.test(bearer) &&
        !protocols.includes(bearer)
      ) {
        protocols.push(bearer);
      }
      ws = protocols.length
        ? new WsCtor(options.url, protocols)
        : new WsCtor(options.url);
    } catch (error) {
      stopTransport(
        'open-failed',
        errMsg(error, 'Failed to open WebSocket'),
        true
      );
      return;
    }

    socket = ws;
    phase = PHASE_INIT;
    const handlers = [
      ['open', () => handleOpen(ws)],
      ['message', (e: unknown) => handleMessage(ws, e)],
      [
        'error',
        () => {
          if (socket === ws && !manualClose) setStatus({ stalled: true });
        },
      ],
      ['close', (e: unknown) => handleClose(ws, e)],
    ] as const;
    for (const [type, fn] of handlers) ws.addEventListener(type, fn);
    detachSocketListeners = () => {
      for (const [type, fn] of handlers) ws.removeEventListener?.(type, fn);
    };
    if (ws.readyState === 1) handleOpen(ws);
  };

  const startConnect = (authRecovery = false) => {
    manualClose = false;
    if (
      tokenInFlight ||
      (socket && (socket.readyState === 0 || socket.readyState === 1))
    ) {
      return;
    }
    if (socket) closeSocket(socket, 'reconnect', false);
    resetRun();
    if (!authRecovery) {
      resetAuth();
      lastProactiveRefreshAt = 0;
    }
    tokenInFlight = true;
    setConn('connecting');
    if (tokenGetter) {
      resolveToken(authRecovery);
    } else {
      openSocket(isString(options.token) ? options.token : undefined);
    }
  };

  const wakeOrStart = (authRecovery: boolean) => {
    forceHiddenReconnect = true;
    clearDeferred();
    connectAfterBackoff(authRecovery);
  };

  const connect = (connectOpts?: SyncTransportConnectOptions) => {
    const {
      pendingWireBindings,
      seqOffset: nextSeqOffset,
      version: nextVersion,
    } = connectOpts ?? {};
    if (posSafeInt(nextSeqOffset)) seqOffset = nextSeqOffset;
    for (const b of Array.isArray(pendingWireBindings)
      ? pendingWireBindings
      : []) {
      if (
        nonEmptyString(b.actorId) &&
        isNumber(b.clientSeq) &&
        posSafeInt(b.wireClientSeq)
      ) {
        const localKey = wireKey(b.actorId, b.clientSeq);
        pendingWireBindingsByKey.set(localKey, b);
        wireSeqByLocalKey.set(localKey, b.wireClientSeq);
        bindWire(b.actorId, b.wireClientSeq, b.actorId, b.clientSeq);
      }
    }
    if (lastKnownRevision === null && posSafeInt(nextVersion)) {
      lastKnownRevision = nextVersion;
    }
    if (!manualClose) {
      if (timers[TIMER_RECONNECT]) {
        forceHiddenReconnect = true;
        return;
      }
      const pendingReconnect = deferred === 1 || deferred === 2;
      if (pendingReconnect || (!activeWs() && nextRetryAt > Date.now())) {
        wakeOrStart(pendingReconnect ? deferred === 2 : authRetryPending);
        return;
      }
    } else {
      nextRetryAt = 0;
      forceHiddenReconnect = false;
    }
    startConnect();
  };

  const disconnect = () => {
    manualClose = true;
    lastProactiveRefreshAt = 0;
    activeExpiresAt = undefined;
    nextRetryAt = 0;
    forceHiddenReconnect = false;
    resetAuth();
    resetRun();
    closeSocket(socket, 'disconnect');
    setManualOffline();
  };

  return {
    close: disconnect,
    connect,
    disconnect,
    getStatus: () => status,
    onEnvelope: makeSub(listeners),
    onEvent: makeSub(eventListeners),
    onPresence: makeSub(presenceListeners),
    onSnapshot: makeSub(snapshotListeners),
    send: (env: WireEnvelopeV4) =>
      manualClose || status.connection === 'stopped'
        ? Promise.reject(
            new Error(
              `WebSocket transport cannot send while ${status.connection}`
            )
          )
        : new Promise((resolve, reject) => {
            const item: QueuedFrame = { env, reject, resolve };
            const ws = activeWs();
            if (ws) sendEnvelopeOnSocket(ws, item);
            else {
              queue.push(item);
              setStatus();
              if (status.connection === 'offline' && !timers[TIMER_RECONNECT]) {
                wakeOrStart(deferred === 2);
              } else {
                forceHiddenReconnect = true;
              }
            }
          }),
    sendPresence: (frame: Readonly<Record<string, unknown>>) => {
      if (manualClose || status.connection === 'stopped') return;
      const ws = activeWs();
      if (ws) sendPresenceOnSocket(ws, frame);
      else pendingPresence = frame;
    },
    subscribeStatus: makeSub(statusListeners),
    url: options.url,
  };
}
