import {
  BlindRelayCore,
  type BlindRelayStore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  mapRelayErrorToFailure,
} from '../e2ee/blind-relay-core';
import {
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayPublishResult,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  type KeyEpochId,
  type KeyEpochRecord,
  type StorageAdapter,
  verifyKeyEpochGraph,
} from '../e2ee/e2ee';
import { utf8ByteLength } from '../e2ee/utf8';
import { tryIgnore } from '../server/server-types';
import {
  checkTable,
  createKvRelayStore,
  createSqliteRelayStore,
  DEFAULT_TABLE,
  type DurableStorageLike,
  hasKvRelayStorage,
  hasSqlRelayStorage,
  isStorageAdapter,
} from './blind-relay-storage';
import {
  BLIND_RELAY_PROTOCOL,
  type BlindRelayAuthorizedSession,
  type BlindRelaySocketAttachment,
  type BlindRelaySocketLike,
  canWriteBlindRelaySession,
  deserializeBlindRelaySession,
  isBlindRelaySessionError,
  isExpiredEpochSec,
  isRoomState,
  type NormalizedBlindRelaySession,
  normalizeHoldTrustRoots,
  parseBlindRelayAuthHeader,
  validateBlindRelaySession,
} from './host-auth';
import type { RoomSocket, RoomState, RoomStorage } from './sqlite-schema';

export {
  BLIND_RELAY_PROTOCOL,
  type BlindRelayAuthorizedSession,
  type BlindRelaySocketAttachment,
  type BlindRelaySocketLike,
};

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

const DEFAULT_MAX_REQ = 1024 * 1024 + 64 * 1024;

type PublishReject = Extract<
  BlindRelayPublishResult,
  { readonly ok: false }
>['reason'];
type EpochReject = Extract<
  BlindRelayEpochResult,
  { readonly ok: false }
>['reason'];

/** Request context supplied to `BlindRelayRoomHostOptions.authorize`. */
export interface BlindRelayAuthorizeContext {
  readonly docId: string;
  readonly documentId: string;
  readonly isWebSocketUpgrade: boolean;
  readonly request: Request;
  readonly spaceId: string;
  readonly token: string | null;
}

/** Configuration options for creating a Cloudflare blind-relay room host. */
export interface BlindRelayRoomHostOptions {
  readonly allowBootstrapGenesis?: boolean;
  readonly allowedOrigins?:
    | readonly string[]
    | ((origin: string, request: Request) => boolean);
  readonly authorize?: (
    context: BlindRelayAuthorizeContext
  ) =>
    | BlindRelayAuthorizedSession
    | null
    | Promise<BlindRelayAuthorizedSession | null>;
  readonly docId?: string;
  readonly documentId?: string;
  readonly holdTrustRoots?: readonly string[];
  readonly isRevoked?: (jti: string) => boolean | Promise<boolean>;
  readonly maxConcurrentHeads?: number;
  readonly maxEnvelopeBytes?: number;
  readonly maxEpochBytes?: number;
  readonly maxPageLimit?: number;
  readonly maxRequestBytes?: number;
  readonly maxStaleEpochLag?: number;
  readonly roomId?: string;
  readonly spaceId?: string;
  readonly state?: RoomState;
  readonly storage?: DurableStorageLike | RoomStorage | StorageAdapter;
  readonly tableName?: string;
  readonly trustedGenesisEpochId?: KeyEpochId;
}

const sendJson = (
  s: BlindRelaySocketLike,
  p: Readonly<Record<string, unknown>>
) => s.send(JSON.stringify(p));
const jsonRes = (body: unknown, status = 200) =>
  Response.json(body, { status });

/** Runtime Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms. */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly holdTrustRoots: readonly string[];
  readonly roomId: string;
  readonly spaceId: string;

  readonly #allowedOrigins?: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize?: BlindRelayRoomHostOptions['authorize'];
  readonly #boundDoc?: string;
  readonly #boundSpace?: string;
  readonly #closed = new WeakSet<BlindRelaySocketLike>();
  readonly #core: BlindRelayCore;
  readonly #isRevoked?: BlindRelayRoomHostOptions['isRevoked'];
  readonly #maxReq: number;
  readonly #sessions = new Map<
    BlindRelaySocketLike,
    NormalizedBlindRelaySession
  >();
  readonly #sockets = new Set<BlindRelaySocketLike>();
  readonly #state?: RoomState;
  readonly #store: BlindRelayStore;
  readonly #trustedGen?: KeyEpochId;

  constructor(options?: BlindRelayRoomHostOptions);
  constructor(state: RoomState, options?: BlindRelayRoomHostOptions);
  constructor(
    stateOrOpts?: BlindRelayRoomHostOptions | RoomState,
    maybeOpts?: BlindRelayRoomHostOptions
  ) {
    const state = isRoomState(stateOrOpts) ? stateOrOpts : stateOrOpts?.state;
    const opts = isRoomState(stateOrOpts)
      ? (maybeOpts ?? {})
      : (stateOrOpts ?? {});
    const tbl = opts.tableName ?? DEFAULT_TABLE;
    if (opts.tableName !== undefined) checkTable(opts.tableName);

    const room =
      opts.roomId ??
      opts.documentId ??
      state?.id?.name ??
      opts.docId ??
      'default';
    this.roomId = room;
    this.documentId = opts.documentId ?? room;
    this.docId = opts.docId ?? room;
    this.spaceId = opts.spaceId ?? 'default';
    this.holdTrustRoots = normalizeHoldTrustRoots(opts.holdTrustRoots);
    this.#state = state;
    this.#authorize = opts.authorize;
    this.#allowedOrigins = opts.allowedOrigins;
    this.#boundDoc = opts.docId ?? opts.documentId;
    this.#boundSpace = opts.spaceId;
    this.#isRevoked = opts.isRevoked;
    this.#trustedGen = opts.trustedGenesisEpochId;

    const raw = opts.storage ?? state?.storage;
    this.#store = hasSqlRelayStorage(raw)
      ? createSqliteRelayStore(raw, tbl, room)
      : isStorageAdapter(raw)
        ? createStorageAdapterRelayStore(raw)
        : hasKvRelayStorage(raw)
          ? createKvRelayStore(raw)
          : createMemoryRelayStore();

    this.#core = new BlindRelayCore({
      allowBootstrapGenesis: opts.allowBootstrapGenesis,
      docId: this.#boundDoc,
      maxConcurrentHeads: opts.maxConcurrentHeads,
      maxEnvelopeBytes: opts.maxEnvelopeBytes,
      maxEpochBytes: opts.maxEpochBytes,
      maxPageLimit: opts.maxPageLimit,
      maxStaleEpochLag: opts.maxStaleEpochLag,
      spaceId: this.#boundSpace,
      store: this.#store,
      trustedGenesisEpochId: opts.trustedGenesisEpochId,
    });
    this.#maxReq = Math.max(
      this.#core.maxEnvelopeBytes,
      opts.maxRequestBytes !== undefined &&
        Number.isFinite(opts.maxRequestBytes)
        ? Math.max(1, Math.floor(opts.maxRequestBytes))
        : DEFAULT_MAX_REQ
    );
  }

  #evict(s: BlindRelaySocketLike, code?: number, reason?: string): void {
    this.#closed.add(s);
    this.#sockets.delete(s);
    this.#sessions.delete(s);
    tryIgnore(() => s.serializeAttachment?.(null));
    if (code !== undefined) tryIgnore(() => s.close(code, reason));
  }

  #validateSession(
    session: BlindRelayAuthorizedSession,
    requireWrite: boolean
  ): Promise<NormalizedBlindRelaySession> {
    return validateBlindRelaySession(
      session,
      this.roomId,
      requireWrite,
      this.#isRevoked
    );
  }

  #readSession(s: BlindRelaySocketLike): NormalizedBlindRelaySession | null {
    if (this.#closed.has(s)) return null;
    const cached = this.#sessions.get(s);
    if (cached) return cached;
    const meta = deserializeBlindRelaySession(s, this.roomId);
    if (meta) this.#sessions.set(s, meta);
    return meta;
  }

  #collectSockets(includeUnattached: boolean): Set<BlindRelaySocketLike> {
    const out = new Set<BlindRelaySocketLike>();
    for (const s of [
      ...this.#sockets,
      ...(this.#state?.getWebSockets?.() ?? []),
    ]) {
      if (
        !this.#closed.has(s) &&
        (includeUnattached || this.#sockets.has(s) || this.#readSession(s))
      ) {
        out.add(s);
      }
    }
    return out;
  }

  async #scheduleAlarm(): Promise<void> {
    const st = this.#state?.storage;
    if (!st || typeof st.setAlarm !== 'function') return;
    const now = Date.now();
    let earliest = Number.POSITIVE_INFINITY;
    for (const s of this.#collectSockets(false)) {
      const exp = this.#readSession(s)?.exp;
      if (exp !== undefined && Number.isFinite(exp)) {
        const ms = exp * 1000;
        if (ms > now && ms < earliest) earliest = ms;
      }
    }
    if (!Number.isFinite(earliest)) return;
    const cur = typeof st.getAlarm === 'function' ? await st.getAlarm() : null;
    if (cur !== null && cur > now && cur <= earliest) return;
    await st.setAlarm(earliest);
  }

  async #visitSockets(
    includeUnattached: boolean,
    expiredCode: number,
    onValid?: (s: BlindRelaySocketLike) => void
  ): Promise<void> {
    const now = Date.now();
    for (const s of this.#collectSockets(includeUnattached)) {
      const m = this.#readSession(s);
      if (!m || m.roomId !== this.roomId) {
        this.#evict(
          s,
          includeUnattached ? 4001 : undefined,
          includeUnattached ? 'Unauthorized socket.' : undefined
        );
        continue;
      }
      if (isExpiredEpochSec(m.exp, now)) {
        this.#evict(s, expiredCode, 'Session expired.');
        continue;
      }
      if (this.#isRevoked) {
        let rev = !m.jti;
        if (!rev && m.jti) {
          try {
            rev = Boolean(await this.#isRevoked(m.jti));
          } catch {
            rev = true;
          }
        }
        if (rev) {
          this.#evict(s, 4003, 'Session token is revoked.');
          continue;
        }
      }
      if (onValid) {
        try {
          onValid(s);
        } catch {
          this.#evict(s);
        }
      }
    }
  }

  #broadcast(msg: string) {
    return this.#visitSockets(false, 4401, (s) => s.send(msg));
  }

  async accept(
    socket: BlindRelaySocketLike,
    session: BlindRelayAuthorizedSession,
    authContext?: Readonly<{ request?: Request; token?: string | null }>
  ): Promise<boolean> {
    let eff: BlindRelayAuthorizedSession | null = session;
    if (this.#authorize && authContext?.request) {
      eff = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade: true,
        request: authContext.request,
        spaceId: this.spaceId,
        token: authContext.token ?? null,
      });
      if (!eff) throw new Error('Authorization denied');
    }
    const norm = await this.#validateSession(eff, false);
    this.#state?.acceptWebSocket?.(socket as RoomSocket);
    try {
      socket.serializeAttachment?.({
        ...(!norm.canWrite
          ? { access: 'read' as const }
          : eff.access && { access: eff.access }),
        actor: norm.actor,
        deviceId: norm.deviceId,
        ...(norm.exp !== undefined && { exp: norm.exp }),
        ...(norm.jti !== undefined && { jti: norm.jti }),
        role: norm.role,
        roomId: this.roomId,
      } satisfies BlindRelaySocketAttachment);
    } catch (error) {
      this.#evict(socket, 1011, 'Attachment persistence failed.');
      throw error;
    }
    this.#sessions.set(socket, norm);
    this.#sockets.add(socket);
    if (norm.exp !== undefined) await this.#scheduleAlarm();
    return true;
  }

  #queuedWrite<T>(
    session: BlindRelayAuthorizedSession | undefined,
    fn: () => Promise<T>
  ): Promise<T> {
    return this.#core.enqueue(this.roomId, async () => {
      if (session !== undefined) await this.#validateSession(session, true);
      return fn();
    });
  }

  #appendEnv(
    env: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<Readonly<{ audit: EnvelopeAuditMetadata; seq: number }>> {
    return this.#queuedWrite(session, async () => {
      const res = await this.#core.appendEnvelopeUnqueued(this.roomId, env);
      await this.#broadcast(
        JSON.stringify({
          envelope: res.envelope,
          seq: res.seq,
          type: 'envelope',
        })
      );
      return { audit: res.audit, seq: res.seq };
    });
  }

  #appendEp(epoch: KeyEpochRecord, session?: BlindRelayAuthorizedSession) {
    return this.#queuedWrite(session, async () => {
      const res = await this.#core.appendEpochUnqueued(this.roomId, epoch);
      if (res.inserted) {
        await this.#broadcast(
          JSON.stringify({ epoch: res.epoch, type: 'epoch' })
        );
      }
      return {
        hasConcurrentHeads: res.hasConcurrentHeads,
        headEpochIds: res.headEpochIds,
      };
    });
  }

  appendEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<number> {
    return this.#appendEnv(envelope, session).then((r) => r.seq);
  }

  appendEpoch(
    epoch: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<void> {
    return this.#appendEp(epoch, session).then(() => undefined);
  }

  fetchEnvelopes(sinceSeq = 0): Promise<readonly EncryptedEnvelope[]> {
    const floor =
      typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
        ? Math.max(0, Math.floor(sinceSeq))
        : 0;
    return this.#core.enqueue(this.roomId, async () => {
      const page = await this.#store.readEnvelopes(this.roomId, floor);
      return page.envelopes.map((i) => i.envelope);
    });
  }

  getEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.#core.getEpochs(this.roomId);
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.getEpochs();
  }

  async verifyEpochIntegrity(): ReturnType<typeof verifyKeyEpochGraph> {
    const epochs = await this.getEpochs();
    const gen =
      this.#trustedGen ?? epochs.find((e) => !e.parentEpochIds.length)?.epochId;
    if (!epochs.length || !gen) {
      return { message: 'Missing key epochs', ok: false, reason: 'invalid' };
    }
    return verifyKeyEpochGraph(epochs, {
      docId: this.#boundDoc ?? epochs[0].docId,
      spaceId: this.#boundSpace ?? epochs[0].spaceId,
      trustedGenesisEpochId: gen,
    });
  }

  listEnvelopes(
    options: Readonly<{ cursor?: string; limit?: number }> = {}
  ): Promise<BlindRelayEnvelopePage> {
    return this.#core.listEnvelopes(this.roomId, options);
  }

  async publishEnvelope(
    envelope: EncryptedEnvelope,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayPublishResult> {
    try {
      const { audit, seq } = await this.#appendEnv(envelope, session);
      return { audit, envelopeId: `env-${seq}`, ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<PublishReject>(
        error,
        isBlindRelaySessionError
      );
    }
  }

  async publishEpoch(
    record: KeyEpochRecord,
    session?: BlindRelayAuthorizedSession
  ): Promise<BlindRelayEpochResult> {
    try {
      return { ...(await this.#appendEp(record, session)), ok: true };
    } catch (error) {
      return mapRelayErrorToFailure<EpochReject>(
        error,
        isBlindRelaySessionError
      );
    }
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('origin');
    const originOk =
      !origin ||
      (this.#allowedOrigins !== undefined &&
        (typeof this.#allowedOrigins === 'function'
          ? this.#allowedOrigins(origin, request)
          : this.#allowedOrigins.includes(origin)));
    if (!originOk) return jsonRes({ error: 'Origin forbidden' }, 403);

    const url = new URL(request.url);
    if (url.searchParams.has('token')) {
      return jsonRes({ error: 'Query-string token is forbidden' }, 400);
    }
    if (request.method === 'GET' && url.pathname.endsWith('/health')) {
      return jsonRes({
        ok: true,
        protocol: BLIND_RELAY_PROTOCOL,
        zeroKnowledge: true,
      });
    }
    if (!this.#authorize) return jsonRes({ error: 'Unauthorized' }, 401);

    const isUpgrade =
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';
    const parsedAuth = parseBlindRelayAuthHeader(request, isUpgrade);
    if (!parsedAuth.ok) {
      return jsonRes({ error: 'Unsupported WebSocket protocol' }, 400);
    }

    let session: BlindRelayAuthorizedSession | null = null;
    try {
      session = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade: isUpgrade,
        request,
        spaceId: this.spaceId,
        token: parsedAuth.token,
      });
    } catch {
      session = null;
    }
    if (!session) return jsonRes({ error: 'Unauthorized' }, 401);

    const authErr = (e: unknown) =>
      jsonRes(
        { error: e instanceof Error ? e.message : 'Unauthorized' },
        isBlindRelaySessionError(e) ? e.httpStatus : 401
      );
    try {
      await this.#validateSession(session, false);
    } catch (error) {
      return authErr(error);
    }

    if (isUpgrade) {
      if (typeof WebSocketPair !== 'function') {
        return new Response('WebSocketPair unavailable', { status: 501 });
      }
      const pair = new WebSocketPair();
      try {
        await this.accept(pair[1], session);
      } catch (error) {
        return authErr(error);
      }
      return new Response(null, {
        headers: { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL },
        status: 101,
        webSocket: pair[0],
      } as ResponseInit);
    }

    const post = async <
      TRes extends { readonly ok: boolean; readonly reason?: string },
    >(
      conflicts: readonly string[],
      publish: (body: unknown) => Promise<TRes>
    ) => {
      if (!canWriteBlindRelaySession(session)) {
        return jsonRes(
          { message: 'Write denied', ok: false, reason: 'unauthorized' },
          403
        );
      }
      const raw = await request.text();
      if (utf8ByteLength(raw) > this.#maxReq) {
        return jsonRes(
          { message: 'Request too large', ok: false, reason: 'size' },
          413
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return jsonRes(
          { message: 'Invalid JSON', ok: false, reason: 'invalid-epoch-chain' },
          400
        );
      }
      const res = await publish(body);
      if (res.ok) return jsonRes(res, 200);
      const st =
        res.reason === 'unauthorized'
          ? 403
          : res.reason === 'size'
            ? 413
            : res.reason && conflicts.includes(res.reason)
              ? 409
              : 400;
      return jsonRes(res, st);
    };

    const p = url.pathname;
    if (request.method === 'GET' && p.endsWith('/epochs')) {
      return jsonRes({ epochs: await this.getEpochs() });
    }
    if (request.method === 'POST' && p.endsWith('/epochs')) {
      return post(['epoch-conflict', 'stale-heads', 'too-many-heads'], (b) => {
        const rec =
          b && typeof b === 'object' && ('record' in b || 'epoch' in b)
            ? ((b as { epoch?: unknown; record?: unknown }).record ??
              (b as { epoch?: unknown }).epoch)
            : b;
        return this.publishEpoch(rec as KeyEpochRecord, session);
      });
    }
    if (request.method === 'GET' && p.endsWith('/envelopes')) {
      const lim = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
      return jsonRes(
        await this.listEnvelopes({
          cursor: url.searchParams.get('cursor') ?? undefined,
          ...(Number.isFinite(lim) && { limit: lim }),
        })
      );
    }
    if (request.method === 'POST' && p.endsWith('/envelopes')) {
      return post(['stale-epoch', 'key-pending'], (b) =>
        this.publishEnvelope(
          (b && typeof b === 'object' && 'envelope' in b
            ? (b as { envelope?: unknown }).envelope
            : b) as EncryptedEnvelope,
          session
        )
      );
    }
    return jsonRes({ error: 'Not found' }, 404);
  }

  async alarm(): Promise<void> {
    await this.#visitSockets(true, 4001);
    await this.#scheduleAlarm();
  }

  async webSocketMessage(
    socket: BlindRelaySocketLike,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (this.#closed.has(socket) || typeof data !== 'string') return;
    const meta = this.#readSession(socket);
    if (!meta || meta.roomId !== this.roomId) {
      this.#evict(socket, 4003, 'Unauthorized socket.');
      return;
    }
    try {
      await this.#validateSession(meta, false);
    } catch (error) {
      this.#evict(
        socket,
        isBlindRelaySessionError(error) ? error.closeCode : 4001,
        error instanceof Error ? error.message : 'Session unauthorized.'
      );
      return;
    }
    const err = (
      message: string,
      reason: string,
      extra?: Record<string, unknown>
    ) =>
      sendJson(socket, { message, ok: false, reason, ...extra, type: 'error' });
    if (utf8ByteLength(data) > this.#maxReq) {
      err('Frame too large', 'size');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      err('Invalid JSON', 'protocol');
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    const tag =
      typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {};
    const pub = async (
      type: string,
      fn: () => Promise<Record<string, unknown>>
    ) => {
      if (!meta.canWrite) err('Write denied', 'unauthorized', tag);
      else sendJson(socket, { ...(await fn()), ...tag, type });
    };

    if (msg.type === 'ping') sendJson(socket, { ...tag, type: 'pong' });
    else if (msg.type === 'list-epochs') {
      sendJson(socket, {
        epochs: await this.getEpochs(),
        ...tag,
        type: 'epochs',
      });
    } else if (msg.type === 'list-envelopes') {
      const page = await this.listEnvelopes({
        cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
        limit: typeof msg.limit === 'number' ? msg.limit : undefined,
      });
      sendJson(socket, { ...page, ...tag, type: 'envelopes' });
    } else if (msg.type === 'publish-envelope' || msg.type === 'envelope') {
      await pub('publish-envelope-result', () =>
        this.publishEnvelope(msg.envelope as EncryptedEnvelope, meta)
      );
    } else if (msg.type === 'publish-epoch' || msg.type === 'epoch') {
      await pub('publish-epoch-result', () =>
        this.publishEpoch((msg.record ?? msg.epoch) as KeyEpochRecord, meta)
      );
    }
  }

  webSocketClose(socket: BlindRelaySocketLike): void {
    this.#evict(socket);
  }

  webSocketError(socket: BlindRelaySocketLike): void {
    this.#evict(socket);
  }

  dispose(): void {
    for (const s of [...this.#sockets]) {
      tryIgnore(() => s.close(1000, 'disposed'));
    }
    this.#sockets.clear();
    this.#sessions.clear();
  }
}
