import {
  type KeyEpochId,
  type KeyEpochRecord,
  type VerifyKeyEpochGraphResult,
  verifyKeyEpochGraph,
} from '../local/crypto';
import {
  validateBlindRelayEnvelopeInput,
  validateBlindRelayEpochInput,
} from '../local/crypto-validate';
import {
  type BlindRelay,
  type BlindRelayEnvelopePage,
  type BlindRelayEpochResult,
  type BlindRelayEvent,
  type BlindRelayPublishResult,
  createBlindRelay,
} from '../local/relay';
import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  encodeChunkAbort,
  isChunkFrame,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  utf8ByteLength,
  type WireChunkReceiver,
  type WireChunkSender,
} from '../wire/chunking';
import type { DidKey } from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import {
  type AlarmScheduler,
  createAlarmScheduler,
  createSqliteAlarmMetaStore,
} from './alarm';
import {
  BLIND_RELAY_PROTOCOL,
  type BlindRelaySocketAttachment,
  buildRelayHeaders,
  extractBearerHeader,
  isJsonContentType,
  isOriginAllowed,
  normalizeRelayEndpoint,
  parseWebSocketSubprotocol,
  readBoundedText,
  readSocketAttachment,
  relayJsonResponse,
  statusForPublishEnvelopeResult,
  statusForPublishEpochResult,
} from './blind-relay-http';
import {
  type AppendOnlySqliteStorageOptions,
  appendOnlySqliteStorage,
  validateSqliteTableName,
} from './blind-relay-storage';
import type { RoomSocket, RoomState } from './platform';

export {
  type AppendOnlySqliteStorageOptions,
  appendOnlySqliteStorage,
  BLIND_RELAY_PROTOCOL,
  type BlindRelaySocketAttachment,
};

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;

const DEFAULT_MAX_ENVELOPE_BYTES = SYNC_DEFAULT_MAX_DOCUMENT_BYTES;
const DEFAULT_MAX_EPOCH_BYTES = 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_HEADS = 16;
const DEFAULT_MAX_PAGE_LIMIT = 500;
const DEFAULT_MAX_REQUEST_BYTES = 1024 * 1024;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_TABLE_NAME = '_blind_relay_chunks';
const META_RELAY_ALARM = 'relay_alarm';
const REVOCATION_TIMEOUT_MS = 5000;

const textDecoder = new TextDecoder();

/** Session returned by `BlindRelayRoomHostOptions.authorize`. */
export type BlindRelayAuthorizedSession = Readonly<{
  access: 'edit' | 'read' | 'suggest';
  actor: string;
  /** Token expiration timestamp in Unix seconds. */
  exp: number;
  jti?: string;
}>;

/** Request context supplied to `BlindRelayRoomHostOptions.authorize`. */
export type BlindRelayAuthorizeContext = Readonly<{
  docId: string;
  documentId: string;
  isWebSocketUpgrade: boolean;
  request: Request;
  spaceId: string;
  token: string | null;
}>;

/** Options for `BlindRelayRoomHost`. */
export type BlindRelayRoomHostOptions = Readonly<{
  /**
   * Allowed browser origins for CORS and DNS-rebinding defense.
   * When omitted, any request carrying an `Origin` header returns HTTP 403.
   */
  allowedOrigins?:
    | readonly string[]
    | ((origin: string, request: Request) => boolean);
  /** Whether a fresh room without `trustedGenesisEpochId` may accept its first genesis epoch (defaults to `true` when `trustedGenesisEpochId` is omitted, `false` otherwise). */
  allowBootstrapGenesis?: boolean;
  /**
   * Required fail-closed authorizer evaluated on every HTTP request and WebSocket upgrade.
   * Returning `null` or throwing denies with HTTP 401.
   */
  authorize: (
    context: BlindRelayAuthorizeContext
  ) =>
    | BlindRelayAuthorizedSession
    | null
    | Promise<BlindRelayAuthorizedSession | null>;
  /** E2EE document ID pinned to this Durable Object instance. */
  docId?: string;
  /** Application document ID bound to this DO (defaults to `state.id.name ?? docId`). */
  documentId?: string;
  /** Trusted legal-hold issuer `did:key` roots forwarded to the underlying `BlindRelay`. */
  holdTrustRoots?: readonly DidKey[];
  /**
   * Optional revocation hook checked on HTTP requests, WebSocket messages, fan-out, and alarms.
   * When configured, every authorized session MUST carry a non-empty `jti` (fail-closed).
   */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Maximum concurrent causal DAG heads admitted before requiring a merge epoch (defaults to `16`). */
  maxConcurrentHeads?: number;
  /** Maximum canonical UTF-8 byte length of one stored `EncryptedEnvelope`. */
  maxEnvelopeBytes?: number;
  /** Maximum canonical UTF-8 byte length of one stored `KeyEpochRecord` (defaults to `1 MiB`). */
  maxEpochBytes?: number;
  /** Maximum envelopes returned per cursor page (defaults to `500`). */
  maxPageLimit?: number;
  /** Maximum single HTTP request or WebSocket frame byte length (defaults to `1 MiB`, or `maxEnvelopeBytes + 64 KiB` when omitted). */
  maxRequestBytes?: number;
  /** Maximum allowed causal depth lag for non-revoked writers (defaults to `0`). */
  maxStaleEpochLag?: number;
  /** E2EE workspace/space ID pinned to this Durable Object instance (defaults to `'default'`). */
  spaceId?: string;
  /** Optional SQLite table name for append-only blind relay chunks. */
  tableName?: string;
  /** Optional pinned genesis `KeyEpochId` enforced on first epoch publication and integrity checks. */
  trustedGenesisEpochId?: KeyEpochId;
}>;

/** Options or per-instance factory accepted by `blindRelayRoom(options)`. */
export type BlindRelayRoomOptions<TEnv = unknown> =
  | BlindRelayRoomHostOptions
  | ((state: RoomState, env: TEnv) => BlindRelayRoomHostOptions);

type BlindRelayWsClientMessage =
  | Readonly<{ requestId?: string; type: 'ping' }>
  | Readonly<{ requestId?: string; type: 'list-epochs' }>
  | Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
      requestId?: string;
      type: 'list-envelopes';
    }>
  | Readonly<{
      record: unknown;
      requestId?: string;
      type: 'publish-epoch';
    }>
  | Readonly<{
      envelope: unknown;
      requestId?: string;
      type: 'publish-envelope';
    }>;

/**
 * First-class Cloudflare Durable Object host for zero-knowledge E2EE blind relay rooms.
 * Stores only signed v2 causal BeeKEM `KeyEpochRecord`s and ciphertext `EncryptedEnvelope`s
 * in append-only DO SQLite, enforces fail-closed authorization and revocation checks,
 * manages hibernatable WebSockets with alarm-driven expiry (preserving external alarms),
 * and never receives, derives, or persists any plaintext or DEK.
 */
export class BlindRelayRoomHost {
  readonly docId: string;
  readonly documentId: string;
  readonly relay: BlindRelay;
  readonly spaceId: string;

  readonly #alarms: AlarmScheduler;
  readonly #allowedOrigins: BlindRelayRoomHostOptions['allowedOrigins'];
  readonly #authorize: BlindRelayRoomHostOptions['authorize'];
  readonly #chunkBudget: ReturnType<typeof createWireChunkBudget>;
  readonly #chunkBytes: number;
  #fanoutChain: Promise<void> = Promise.resolve();
  readonly #isRevoked?: (jti: string) => boolean | Promise<boolean>;
  readonly #maxInboundLogicalBytes: number;
  readonly #maxPageLimit: number;
  readonly #maxRequestBytes: number;
  readonly #socketMessageChains = new WeakMap<RoomSocket, Promise<void>>();
  readonly #socketReceivers = new Map<RoomSocket, WireChunkReceiver>();
  readonly #socketSenders = new Map<RoomSocket, WireChunkSender>();
  readonly #state: RoomState;
  readonly #trustedGenesisEpochId?: KeyEpochId;
  readonly #unsubscribeRelay: () => void;

  constructor(state: RoomState, options: BlindRelayRoomHostOptions) {
    if (typeof options.authorize !== 'function') {
      throw new Error(
        'BlindRelayRoomHost requires an authorize callback (fail-closed).'
      );
    }

    const resolvedDocumentId =
      options.documentId ?? state.id.name ?? options.docId;

    if (!resolvedDocumentId) {
      throw new Error(
        'BlindRelayRoomHost requires state.id.name, options.documentId, or options.docId.'
      );
    }

    const tableName = options.tableName ?? DEFAULT_TABLE_NAME;

    validateSqliteTableName(tableName);

    this.documentId = resolvedDocumentId;
    this.docId = options.docId ?? resolvedDocumentId;
    this.spaceId = options.spaceId ?? 'default';
    this.#state = state;
    this.#authorize = options.authorize;
    this.#allowedOrigins = options.allowedOrigins;
    this.#isRevoked = options.isRevoked;
    this.#trustedGenesisEpochId = options.trustedGenesisEpochId;
    this.#alarms = createAlarmScheduler(
      state.storage,
      createSqliteAlarmMetaStore(state.storage, `${tableName}_meta`),
      META_RELAY_ALARM
    );
    this.#maxPageLimit = Math.max(
      1,
      Math.floor(options.maxPageLimit ?? DEFAULT_MAX_PAGE_LIMIT)
    );

    const explicitMaxRequestBytes =
      options.maxRequestBytes === undefined
        ? undefined
        : Math.max(1024, Math.floor(options.maxRequestBytes));
    const maxEnvelopeBytes = Math.max(
      1024,
      Math.floor(
        options.maxEnvelopeBytes ??
          (explicitMaxRequestBytes !== undefined
            ? Math.min(explicitMaxRequestBytes, DEFAULT_MAX_ENVELOPE_BYTES)
            : DEFAULT_MAX_ENVELOPE_BYTES)
      )
    );

    this.#maxRequestBytes =
      explicitMaxRequestBytes ??
      Math.max(DEFAULT_MAX_REQUEST_BYTES, maxEnvelopeBytes + 64 * 1024);
    this.#maxInboundLogicalBytes = Math.max(
      this.#maxRequestBytes,
      maxEnvelopeBytes + 64 * 1024
    );
    this.#chunkBudget = createWireChunkBudget(
      Math.max(SYNC_DEFAULT_MAX_DOCUMENT_BYTES * 2, maxEnvelopeBytes * 2)
    );
    this.#chunkBytes = Math.min(
      SYNC_DEFAULT_CHUNK_BYTES,
      Math.max(256, this.#maxRequestBytes - 256)
    );

    const maxEpochBytes = Math.max(
      1024,
      Math.floor(
        options.maxEpochBytes ??
          Math.min(this.#maxRequestBytes, DEFAULT_MAX_EPOCH_BYTES)
      )
    );
    const storage = appendOnlySqliteStorage(state.storage, { tableName });

    this.relay = createBlindRelay({
      ...(options.allowBootstrapGenesis !== undefined
        ? { allowBootstrapGenesis: options.allowBootstrapGenesis }
        : {}),
      ...(options.holdTrustRoots !== undefined
        ? { holdTrustRoots: options.holdTrustRoots }
        : {}),
      maxConcurrentHeads:
        options.maxConcurrentHeads ?? DEFAULT_MAX_CONCURRENT_HEADS,
      maxEnvelopeBytes,
      maxEpochBytes,
      ...(options.maxStaleEpochLag !== undefined
        ? { maxStaleEpochLag: options.maxStaleEpochLag }
        : {}),
      storage,
      ...(options.trustedGenesisEpochId !== undefined
        ? { trustedGenesisEpochId: options.trustedGenesisEpochId }
        : {}),
    });

    this.#unsubscribeRelay = this.relay.subscribe(
      this.spaceId,
      this.docId,
      (event) => {
        this.#enqueueFanout(event);
      }
    );
  }

  listEpochs(): Promise<readonly KeyEpochRecord[]> {
    return this.relay.listEpochs(this.spaceId, this.docId);
  }

  listEnvelopes(
    options: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }> = {}
  ): Promise<BlindRelayEnvelopePage> {
    const requestedLimit =
      options.limit !== undefined && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(this.#maxPageLimit, Math.floor(options.limit)))
        : DEFAULT_PAGE_LIMIT;

    return this.relay.listEnvelopes(this.spaceId, this.docId, {
      ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      limit: requestedLimit,
      ...(options.maxResponseBytes !== undefined &&
      Number.isFinite(options.maxResponseBytes) &&
      options.maxResponseBytes > 0
        ? { maxResponseBytes: Math.floor(options.maxResponseBytes) }
        : {}),
    });
  }

  async publishEpoch(record: unknown): Promise<BlindRelayEpochResult> {
    const validated = validateBlindRelayEpochInput(
      record,
      this.spaceId,
      this.docId
    );

    if (!validated.ok) {
      return Object.freeze({
        message: validated.message,
        ok: false,
        reason: validated.reason,
      });
    }

    const result = await this.relay.publishEpoch(validated.record);

    if (result.ok) {
      await this.#fanoutChain;
    }

    return result;
  }

  async publishEnvelope(envelope: unknown): Promise<BlindRelayPublishResult> {
    const validated = validateBlindRelayEnvelopeInput(
      envelope,
      this.spaceId,
      this.docId
    );

    if (!validated.ok) {
      return Object.freeze({
        message: validated.message,
        ok: false,
        reason: validated.reason,
      });
    }

    const result = await this.relay.publishEnvelope(validated.envelope);

    if (result.ok) {
      await this.#fanoutChain;
    }

    return result;
  }

  subscribe(listener: (event: BlindRelayEvent) => void): () => void {
    return this.relay.subscribe(this.spaceId, this.docId, listener);
  }

  /** Verifies the persisted SQLite causal `KeyEpochRecord` DAG against genesis. */
  async verifyEpochIntegrity(): Promise<
    | VerifyKeyEpochGraphResult
    | Readonly<{ epochs: readonly KeyEpochRecord[]; ok: true }>
  > {
    const epochs = await this.listEpochs();

    if (epochs.length === 0) {
      return Object.freeze({ epochs: Object.freeze([]), ok: true });
    }
    const genesis = epochs.find((e) => e.depth === 0);

    if (!genesis) {
      return Object.freeze({
        message: 'Persisted epoch set is missing genesis (depth 0).',
        ok: false,
        reason: 'invalid' as const,
      });
    }

    return verifyKeyEpochGraph(epochs, {
      docId: this.docId,
      spaceId: this.spaceId,
      trustedGenesisEpochId: this.#trustedGenesisEpochId ?? genesis.epochId,
    });
  }

  /**
   * Enforces hibernatable WebSocket token expirations (`4401`) and rearms the next
   * earliest socket deadline without clobbering an earlier external/subclass alarm.
   */
  async alarm(): Promise<void> {
    const scanStartEpoch = this.#alarms.epoch();
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    let nextExpiryMs: number | null = null;

    for (const socket of this.#state.getWebSockets()) {
      const attachment = await this.#verifySocketSession(socket, nowSec);

      if (!attachment) continue;
      const expMs = attachment.exp * 1000;

      if (nextExpiryMs === null || expMs < nextExpiryMs) {
        nextExpiryMs = expMs;
      }
    }

    await this.#alarms.rearmAfterAlarm(
      nowMs,
      () => nextExpiryMs,
      scanStartEpoch
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const endpoint = normalizeRelayEndpoint(url.pathname);
    const origin = request.headers.get('origin');
    let allowedOrigin: string | null = null;

    if (origin !== null) {
      if (!isOriginAllowed(origin, request, this.#allowedOrigins)) {
        return relayJsonResponse({ error: 'Origin not allowed.' }, 403, null);
      }
      allowedOrigin = origin;
    }

    if (request.method === 'OPTIONS') {
      if (!allowedOrigin) {
        return relayJsonResponse({ error: 'Origin not allowed.' }, 403, null);
      }

      return new Response(null, {
        headers: buildRelayHeaders(allowedOrigin, {
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        }),
        status: 204,
      });
    }

    if (url.searchParams.has('token')) {
      return relayJsonResponse(
        {
          error:
            'Query-string tokens are forbidden; pass Authorization: Bearer or Sec-WebSocket-Protocol.',
        },
        400,
        allowedOrigin
      );
    }

    if (request.method === 'GET' && endpoint === '/health') {
      return relayJsonResponse(
        {
          ok: true,
          protocol: BLIND_RELAY_PROTOCOL,
          zeroKnowledge: true,
        },
        200,
        allowedOrigin
      );
    }

    const isWebSocketUpgrade =
      request.method === 'GET' &&
      request.headers.get('upgrade')?.toLowerCase() === 'websocket';

    if (isWebSocketUpgrade && endpoint !== '/ws' && endpoint !== '/') {
      return relayJsonResponse({ error: 'Not found.' }, 404, allowedOrigin);
    }

    if (!isWebSocketUpgrade && endpoint === '/ws') {
      return relayJsonResponse(
        { error: 'Upgrade required.' },
        426,
        allowedOrigin
      );
    }

    const subproto = isWebSocketUpgrade
      ? parseWebSocketSubprotocol(request)
      : { hasRelayProtocol: false, invalid: false, token: null };

    if (
      isWebSocketUpgrade &&
      (subproto.invalid ||
        (subproto.token !== null && !subproto.hasRelayProtocol))
    ) {
      return relayJsonResponse(
        { error: 'Invalid Sec-WebSocket-Protocol header.' },
        400,
        allowedOrigin
      );
    }

    const session = await this.#authorizeRequest(
      request,
      isWebSocketUpgrade,
      subproto.token
    );

    if (!session) {
      return relayJsonResponse({ error: 'Unauthorized.' }, 401, allowedOrigin);
    }

    if (isWebSocketUpgrade) {
      return this.#handleWebSocketUpgrade(
        session,
        allowedOrigin,
        subproto.hasRelayProtocol
      );
    }

    if (endpoint === '/epochs') {
      if (request.method === 'GET') {
        const epochs = await this.listEpochs();

        return relayJsonResponse({ epochs }, 200, allowedOrigin);
      }
      if (request.method === 'POST') {
        if (session.access !== 'edit') {
          return relayJsonResponse(
            { error: 'Epoch publication requires edit access.' },
            403,
            allowedOrigin
          );
        }
        const body = await this.#readJsonBody(request, allowedOrigin);

        if (!body.ok) return body.response;
        const result = await this.publishEpoch(body.value);

        return relayJsonResponse(
          result,
          statusForPublishEpochResult(result),
          allowedOrigin
        );
      }

      return relayJsonResponse(
        { error: 'Method not allowed.' },
        405,
        allowedOrigin
      );
    }

    if (endpoint === '/envelopes') {
      if (request.method === 'GET') {
        const cursor = url.searchParams.get('cursor') ?? undefined;
        const rawLimit = url.searchParams.get('limit');
        const rawMaxResponseBytes = url.searchParams.get('maxResponseBytes');
        let limit: number | undefined;
        let maxResponseBytes: number | undefined;

        if (rawLimit !== null) {
          const parsed = Number.parseInt(rawLimit, 10);

          if (!Number.isSafeInteger(parsed) || parsed <= 0) {
            return relayJsonResponse(
              { error: 'Invalid limit parameter.' },
              400,
              allowedOrigin
            );
          }
          limit = parsed;
        }
        if (rawMaxResponseBytes !== null) {
          const parsed = Number.parseInt(rawMaxResponseBytes, 10);

          if (!Number.isSafeInteger(parsed) || parsed <= 0) {
            return relayJsonResponse(
              { error: 'Invalid maxResponseBytes parameter.' },
              400,
              allowedOrigin
            );
          }
          maxResponseBytes = parsed;
        }
        const page = await this.listEnvelopes({
          cursor,
          limit,
          ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        });

        return relayJsonResponse(page, 200, allowedOrigin);
      }
      if (request.method === 'POST') {
        if (session.access === 'read') {
          return relayJsonResponse(
            { error: 'Read-only token cannot publish envelopes.' },
            403,
            allowedOrigin
          );
        }
        const body = await this.#readJsonBody(request, allowedOrigin);

        if (!body.ok) return body.response;
        const result = await this.publishEnvelope(body.value);

        return relayJsonResponse(
          result,
          statusForPublishEnvelopeResult(result),
          allowedOrigin
        );
      }

      return relayJsonResponse(
        { error: 'Method not allowed.' },
        405,
        allowedOrigin
      );
    }

    return relayJsonResponse({ error: 'Not found.' }, 404, allowedOrigin);
  }

  webSocketMessage(
    ws: RoomSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    const prev = this.#socketMessageChains.get(ws) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.#handleWebSocketMessage(ws, message));

    this.#socketMessageChains.set(
      ws,
      next.then(
        () => undefined,
        () => undefined
      )
    );

    return next;
  }

  webSocketClose(ws: RoomSocket): void {
    this.#safeClose(ws);
  }

  webSocketError(ws: RoomSocket): void {
    this.#safeClose(ws);
  }

  dispose(): void {
    this.#unsubscribeRelay();
    for (const receiver of this.#socketReceivers.values()) {
      receiver.reset();
    }
    this.#socketReceivers.clear();
    for (const sender of this.#socketSenders.values()) {
      sender.clear();
    }
    this.#socketSenders.clear();
  }

  async #checkRevoked(jti: string): Promise<boolean> {
    if (!this.#isRevoked) return false;

    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Revocation check timed out.'));
      }, REVOCATION_TIMEOUT_MS);

      Promise.resolve()
        .then(() => this.#isRevoked?.(jti))
        .then(
          (val) => {
            clearTimeout(timer);
            resolve(Boolean(val));
          },
          (error: unknown) => {
            clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        );
    });
  }

  async #verifySocketSession(
    socket: RoomSocket,
    nowSec: number
  ): Promise<BlindRelaySocketAttachment | null> {
    const attachment = readSocketAttachment(socket);

    if (!attachment) {
      this.#safeClose(socket, 4401, 'Unauthorized');

      return null;
    }
    if (attachment.exp <= nowSec) {
      this.#safeClose(socket, 4401, 'Token expired');

      return null;
    }
    if (this.#isRevoked) {
      if (!attachment.jti) {
        this.#safeClose(socket, 4401, 'Unauthorized');

        return null;
      }
      try {
        if (await this.#checkRevoked(attachment.jti)) {
          this.#safeClose(socket, 4401, 'Token revoked');

          return null;
        }
      } catch {
        this.#safeClose(socket, 4401, 'Revocation check failed');

        return null;
      }
      if (attachment.exp <= Math.floor(Date.now() / 1000)) {
        this.#safeClose(socket, 4401, 'Token expired');

        return null;
      }
    }

    return attachment;
  }

  async #handleWebSocketMessage(
    ws: RoomSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    const attachment = await this.#verifySocketSession(
      ws,
      Math.floor(Date.now() / 1000)
    );

    if (!attachment) return;

    const exceedsFrameLimit =
      typeof message === 'string'
        ? utf8ByteLength(message, this.#maxRequestBytes) < 0
        : message.byteLength > this.#maxRequestBytes;

    if (exceedsFrameLimit) {
      this.#safeSend(ws, {
        error: 'Message exceeds maxRequestBytes.',
        type: 'error',
      });

      return;
    }

    const rawText =
      typeof message === 'string' ? message : textDecoder.decode(message);
    let logicalText = rawText;

    if (isChunkFrame(rawText)) {
      const parsedChunk = parseChunkFrame(rawText);

      if (!parsedChunk) {
        this.#safeSend(ws, { error: 'Invalid chunk frame.', type: 'error' });

        return;
      }
      if (parsedChunk.kind === 'ack') {
        const sender = this.#socketSenders.get(ws);

        if (!sender?.onAck(parsedChunk.transferId, parsedChunk.ackedIndex)) {
          try {
            ws.send(encodeChunkAbort(parsedChunk.transferId, 'wake'));
          } catch {
            this.#safeClose(ws);
          }
        }

        return;
      }
      if (parsedChunk.kind === 'abort') {
        const sender = this.#socketSenders.get(ws);

        if (!sender?.onPeerAbort(parsedChunk.transferId, parsedChunk.reason)) {
          this.#socketReceivers.get(ws)?.receive(rawText);
        }

        return;
      }
      const received = this.#getOrCreateReceiver(ws).receive(rawText);

      if (received.kind === 'progress') {
        if (received.ackFrame) {
          try {
            ws.send(received.ackFrame);
          } catch {
            this.#safeClose(ws);
          }
        }

        return;
      }
      if (received.kind === 'aborted') {
        if (received.abortFrame) {
          try {
            ws.send(received.abortFrame);
          } catch {
            this.#safeClose(ws);
          }
        }
        if (received.reason === 'size') {
          this.#safeSend(ws, {
            error: 'Message exceeds maxEnvelopeBytes.',
            type: 'error',
          });
        }

        return;
      }
      if (received.kind !== 'complete') return;
      try {
        ws.send(received.ackFrame);
      } catch {
        this.#safeClose(ws);

        return;
      }
      logicalText = received.payload;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(logicalText);
    } catch {
      this.#safeSend(ws, { error: 'Invalid JSON frame.', type: 'error' });

      return;
    }
    if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
      this.#safeSend(ws, { error: 'Invalid message shape.', type: 'error' });

      return;
    }

    const msg = parsed as BlindRelayWsClientMessage;
    const requestId =
      typeof parsed.requestId === 'string' ? parsed.requestId : undefined;

    switch (msg.type) {
      case 'ping': {
        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'pong',
        });

        return;
      }
      case 'list-epochs': {
        const epochs = await this.listEpochs();

        this.#safeSend(ws, {
          epochs,
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'epochs',
        });

        return;
      }
      case 'list-envelopes': {
        const page = await this.listEnvelopes({
          cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
          limit: typeof msg.limit === 'number' ? msg.limit : undefined,
          maxResponseBytes:
            typeof msg.maxResponseBytes === 'number'
              ? msg.maxResponseBytes
              : undefined,
        });

        this.#safeSend(ws, {
          ...page,
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'envelopes',
        });

        return;
      }
      case 'publish-epoch': {
        if (attachment.access !== 'edit') {
          this.#safeSend(ws, {
            ...(requestId !== undefined ? { requestId } : {}),
            result: {
              message: 'Epoch publication requires edit access.',
              ok: false,
              reason: 'unauthorized',
            },
            type: 'epoch-result',
          });

          return;
        }
        const result = await this.publishEpoch(msg.record);

        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          result,
          type: 'epoch-result',
        });

        return;
      }
      case 'publish-envelope': {
        if (attachment.access === 'read') {
          this.#safeSend(ws, {
            ...(requestId !== undefined ? { requestId } : {}),
            result: {
              message: 'Read-only token cannot publish envelopes.',
              ok: false,
              reason: 'unauthorized',
            },
            type: 'envelope-result',
          });

          return;
        }
        const result = await this.publishEnvelope(msg.envelope);

        this.#safeSend(ws, {
          ...(requestId !== undefined ? { requestId } : {}),
          result,
          type: 'envelope-result',
        });

        return;
      }
      default: {
        this.#safeSend(ws, {
          error: 'Unsupported message type.',
          ...(requestId !== undefined ? { requestId } : {}),
          type: 'error',
        });
      }
    }
  }

  async #authorizeRequest(
    request: Request,
    isWebSocketUpgrade: boolean,
    subprotoToken: string | null
  ): Promise<BlindRelayAuthorizedSession | null> {
    const token = extractBearerHeader(request) ?? subprotoToken;

    try {
      const session = await this.#authorize({
        docId: this.docId,
        documentId: this.documentId,
        isWebSocketUpgrade,
        request,
        spaceId: this.spaceId,
        token,
      });

      if (!session) return null;
      if (
        !session.actor.trim() ||
        (session.access !== 'read' &&
          session.access !== 'suggest' &&
          session.access !== 'edit') ||
        !Number.isSafeInteger(session.exp) ||
        session.exp <= Math.floor(Date.now() / 1000)
      ) {
        return null;
      }
      if (this.#isRevoked) {
        if (!session.jti || !session.jti.trim()) return null;
        if (await this.#checkRevoked(session.jti)) return null;
        if (session.exp <= Math.floor(Date.now() / 1000)) return null;
      }

      return session;
    } catch {
      return null;
    }
  }

  async #readJsonBody(
    request: Request,
    allowedOrigin: string | null
  ): Promise<
    | Readonly<{ ok: true; value: unknown }>
    | Readonly<{ ok: false; response: Response }>
  > {
    if (!isJsonContentType(request.headers.get('content-type'))) {
      return {
        ok: false,
        response: relayJsonResponse(
          { error: 'Content-Type must be application/json.' },
          415,
          allowedOrigin
        ),
      };
    }

    const bounded = await readBoundedText(request, this.#maxRequestBytes);

    if (!bounded.ok) {
      return {
        ok: false,
        response: relayJsonResponse(
          {
            error: `Payload exceeds maxRequestBytes (${this.#maxRequestBytes}).`,
            ok: false,
            reason: 'size',
          },
          413,
          allowedOrigin
        ),
      };
    }

    try {
      return { ok: true, value: JSON.parse(bounded.text) };
    } catch {
      return {
        ok: false,
        response: relayJsonResponse(
          { error: 'Invalid JSON request body.' },
          400,
          allowedOrigin
        ),
      };
    }
  }

  async #handleWebSocketUpgrade(
    session: BlindRelayAuthorizedSession,
    allowedOrigin: string | null,
    hasRelayProtocol: boolean
  ): Promise<Response> {
    if (typeof WebSocketPair !== 'function') {
      throw new Error('WebSocketPair is unavailable in this runtime.');
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const attachment: BlindRelaySocketAttachment = {
      access: session.access,
      actor: session.actor,
      exp: session.exp,
      ...(session.jti ? { jti: session.jti } : {}),
      version: 1,
    };

    this.#state.acceptWebSocket(server);
    try {
      server.serializeAttachment(attachment);
    } catch (error) {
      this.#safeClose(server, 1009, 'Attachment exceeds platform limit.');
      throw error;
    }
    await this.#alarms.ensureAlarm(session.exp * 1000);

    const headers = buildRelayHeaders(
      allowedOrigin,
      hasRelayProtocol
        ? { 'Sec-WebSocket-Protocol': BLIND_RELAY_PROTOCOL }
        : undefined
    );
    const init = {
      headers,
      status: 101,
      webSocket: client,
    } as ResponseInit;

    return new Response(null, init);
  }

  #enqueueFanout(event: BlindRelayEvent): void {
    this.#fanoutChain = this.#fanoutChain
      .catch(() => undefined)
      .then(() => this.#fanoutEvent(event));
  }

  async #fanoutEvent(event: BlindRelayEvent): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const frame = JSON.stringify(event);
    const sockets = this.#state.getWebSockets();

    await Promise.all(
      sockets.map(async (socket) => {
        if (!(await this.#verifySocketSession(socket, nowSec))) return;
        this.#sendRawText(socket, frame);
      })
    );
  }

  #getOrCreateReceiver(ws: RoomSocket): WireChunkReceiver {
    let receiver = this.#socketReceivers.get(ws);

    if (!receiver) {
      receiver = createWireChunkReceiver({
        budget: this.#chunkBudget,
        maxBytes: this.#maxInboundLogicalBytes,
        maxChunkBytes: this.#maxRequestBytes,
      });
      this.#socketReceivers.set(ws, receiver);
    }

    return receiver;
  }

  #getOrCreateSender(ws: RoomSocket): WireChunkSender {
    let sender = this.#socketSenders.get(ws);

    if (!sender) {
      sender = createWireChunkSender({
        chunkBytes: this.#chunkBytes,
        idPrefix: 'br',
        onQueueOverflow: () => {
          this.#socketSenders.delete(ws);
          sender?.clear('slow');
          this.#safeClose(ws, 1008, 'Slow consumer');
        },
        sendFrame: (frame) => {
          try {
            ws.send(frame);
          } catch {
            this.#safeClose(ws);
          }
        },
      });
      this.#socketSenders.set(ws, sender);
    }

    return sender;
  }

  #sendRawText(ws: RoomSocket, text: string): void {
    try {
      if (utf8ByteLength(text, this.#chunkBytes) < 0) {
        this.#getOrCreateSender(ws).enqueue({ payload: text });
      } else {
        const sender = this.#socketSenders.get(ws);

        if (sender && !sender.isIdle()) {
          sender.enqueue({ payload: text });
        } else {
          ws.send(text);
        }
      }
    } catch {
      this.#safeClose(ws);
    }
  }

  #safeSend(ws: RoomSocket, payload: unknown): void {
    this.#sendRawText(ws, JSON.stringify(payload));
  }

  #safeClose(ws: RoomSocket, code?: number, reason?: string): void {
    const receiver = this.#socketReceivers.get(ws);

    if (receiver) {
      receiver.reset();
      this.#socketReceivers.delete(ws);
    }
    const sender = this.#socketSenders.get(ws);

    if (sender) {
      sender.clear();
      this.#socketSenders.delete(ws);
    }
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
  }
}

/**
 * Creates a Cloudflare Durable Object class backed by append-only DO SQLite storage
 * and hibernatable WebSockets for one zero-knowledge E2EE blind-relay room.
 */
export const blindRelayRoom = <TEnv = unknown>(
  options: BlindRelayRoomOptions<TEnv>
): new (state: RoomState, env: TEnv) => BlindRelayRoomHost =>
  class BlindRelayRoom extends BlindRelayRoomHost {
    constructor(state: RoomState, env: TEnv) {
      const resolved =
        typeof options === 'function' ? options(state, env) : options;

      super(state, resolved);
    }
  };
