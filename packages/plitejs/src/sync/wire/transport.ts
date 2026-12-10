import type { SyncWireContract } from '../../core/sync-wire-schema';
import {
  createWireChunkReceiver,
  createWireChunkSender,
  isChunkFrame,
  parseChunkFrame,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  SYNC_MAX_CHUNK_BYTES,
  SYNC_MAX_DOCUMENT_BYTES_CEILING,
  SYNC_MIN_CHUNK_BYTES,
  type WireChunkReceiver,
  type WireChunkSender,
} from './chunking';
import {
  bindTransportClock,
  getTransportClock,
  type SyncClock,
  systemClock,
  uuidForClock,
} from './clock';
import { isOptionalDelegatedActorsWire } from './delegated';
import { isValidEventName, readRoomEventPayload } from './json';
import {
  SYNC_PRESENCE_PREFIX,
  type SyncPresenceServerFrame,
  parsePresenceServerFrame,
} from './presence';
import {
  measureMessage,
  SYNC_CLOSE,
  SYNC_MAX_EVENT_BYTES,
  SYNC_MAX_RETRY_AFTER_MS,
  SYNC_PING,
  SYNC_PONG,
  type SyncHello,
  type SyncServerMessage,
} from './protocol';

export {
  bindTransportClock,
  getTransportClock,
  type SyncClock,
  systemClock,
  uuidForClock,
};

export type Dial = (
  events: Readonly<{
    closed: (code?: number) => void;
    open: () => void;
    text: (data: string) => void;
  }>
) => Readonly<{ close: () => void; send: (data: string) => void }>;

export type SyncEvent =
  | SyncServerMessage
  | Readonly<{ frame: SyncPresenceServerFrame; type: 'presence' }>
  | Readonly<{ type: 'closed' }>
  | Readonly<{ type: 'unanswered' }>;

type SyncPeer = Readonly<{
  capabilities?: () => SyncWireContract;
  hello: () => SyncHello;
  receive: (event: SyncEvent) => void;
  sending: (frame: string) => void;
}>;

export type SyncLink = Readonly<{
  close: () => void;
  hold: (frame: string | null) => void;
  ping?: () => void;
  rejoin: () => void;
  sendOnce?: (frame: string) => boolean;
  sendPresence?: (frame: string) => void;
  wake?: () => void;
}>;

/** Client transport connecting a sync editor to a sync server room. */
export type SyncTransport = Readonly<{
  connect: (peer: SyncPeer) => SyncLink;
}>;

/**
 * Value returned by `WebSocketTransportOptions.token`.
 * Return a token string to connect or reauthenticate, or `{ stop: 'auth' | 'room' }`
 * to halt reconnects with `SyncStatus.stoppedReason` `'auth'` or `'room'`.
 * Throwing or rejecting signals a transient failure and retries with backoff.
 */
export type SyncTokenResult = string | Readonly<{ stop: 'auth' | 'room' }>;

export type SocketTransportOptions = Readonly<{
  /** Optional local ceiling on reassembled inbound chunked messages (bytes). */
  maxDocumentBytes?: number;
  token?: string | (() => Promise<SyncTokenResult> | SyncTokenResult);
}>;

const ANSWER_DEADLINES = [5000, 10_000, 20_000];
const LAST_TRY = ANSWER_DEADLINES.length - 1;
const LAST_RESEND_DEADLINE = 300_000;
const FIRST_RECONNECT = 250;
const LAST_RECONNECT = 10_000;
const PONG_DEADLINE_MS = 5000;

const frameDeadline = (tries: number) =>
  Math.min(
    ANSWER_DEADLINES[Math.min(tries, LAST_TRY)] *
      2 ** Math.max(tries - LAST_TRY, 0),
    LAST_RESEND_DEADLINE
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isChange = (value: unknown) => isRecord(value) && value.version === 4;

const isEntry = (value: unknown) =>
  isRecord(value) &&
  isChange(value.change) &&
  isCount(value.seq) &&
  isOptionalWireToken(value.txId) &&
  isCount(value.version) &&
  typeof value.writer === 'string';

const POLICY_CODE_PATTERN = /^[\u0021-\u007E]{1,64}$/;

const isOptionalPolicyCode = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' && POLICY_CODE_PATTERN.test(value));

const isOptionalRetryAfterMs = (value: unknown) =>
  value === undefined ||
  (typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= SYNC_MAX_RETRY_AFTER_MS);

const isRefusal = (message: Record<string, unknown>) =>
  message.reason === 'epoch'
    ? typeof message.epoch === 'string'
    : typeof message.reason === 'string' &&
      isOptionalPolicyCode(message.code) &&
      isOptionalRetryAfterMs(message.retryAfterMs);

const isAccess = (value: unknown) =>
  value === 'read' || value === 'suggest' || value === 'edit';

const isOptionalExpiresAt = (value: unknown) =>
  value === undefined ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);

const isOptionalDecide = (value: unknown) =>
  value === undefined || typeof value === 'boolean';

const isOptionalDelegatedActors = isOptionalDelegatedActorsWire;

const isOptionalProjected = (value: unknown) =>
  value === undefined || value === true;

const WIRE_TOKEN_PATTERN = /^[\u0021-\u007E]{1,128}$/;

const isOptionalWireToken = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' && WIRE_TOKEN_PATTERN.test(value));

const RECEIPT_STATUSES = new Set([
  'accepted',
  'duplicate',
  'refused',
  'satisfied',
]);

export const readServerMessage = (data: string): SyncServerMessage | null => {
  let message: unknown;

  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }

  if (!isRecord(message)) return null;

  const valid = (() => {
    switch (message.type) {
      case 'capabilities-required': {
        return Object.keys(message).length === 1;
      }
      case 'entries': {
        return (
          isCount(message.from) &&
          Array.isArray(message.entries) &&
          message.entries.every(isEntry)
        );
      }
      case 'event': {
        if (measureMessage(data, SYNC_MAX_EVENT_BYTES) === null) return false;
        for (const key of Object.keys(message)) {
          if (key !== 'type' && key !== 'name' && key !== 'payload') {
            return false;
          }
        }
        if (!isValidEventName(message.name)) return false;

        const payloadResult =
          'payload' in message
            ? readRoomEventPayload(message.payload)
            : { hasPayload: false as const };

        if (!payloadResult) return false;

        const normalized: SyncServerMessage = Object.freeze(
          payloadResult.hasPayload
            ? {
                name: message.name,
                payload: payloadResult.payload,
                type: 'event' as const,
              }
            : {
                name: message.name,
                type: 'event' as const,
              }
        );

        message = normalized;

        return true;
      }
      case 'grant': {
        return (
          isAccess(message.access) &&
          isOptionalDecide(message.decide) &&
          isOptionalDelegatedActors(message.delegatedActors) &&
          isOptionalExpiresAt(message.expiresAt) &&
          isOptionalProjected(message.projected) &&
          isOptionalWireToken(message.projectionToken)
        );
      }
      case 'receipt': {
        return (
          isCount(message.seq) &&
          isCount(message.version) &&
          typeof message.writer === 'string' &&
          isOptionalWireToken(message.txId) &&
          typeof message.status === 'string' &&
          RECEIPT_STATUSES.has(message.status) &&
          (message.status === 'refused'
            ? isRefusal(message)
            : message.published === undefined || isChange(message.published))
        );
      }
      case 'refused': {
        return isRefusal(message);
      }
      case 'snapshot': {
        return isRecord(message.document) && isCount(message.version);
      }
      case 'skeleton-response': {
        return (
          typeof message.requestId === 'string' &&
          message.requestId.length > 0 &&
          (message.skeleton === null ||
            (isRecord(message.skeleton) &&
              isCount(message.skeleton.blockCount) &&
              isCount(message.skeleton.start) &&
              Array.isArray(message.skeleton.blocks) &&
              typeof message.skeleton.viewRevision === 'string'))
        );
      }
      case 'blocks-response': {
        return (
          typeof message.requestId === 'string' &&
          message.requestId.length > 0 &&
          (message.batch === null ||
            (isRecord(message.batch) &&
              Array.isArray(message.batch.blocks) &&
              Array.isArray(message.batch.missingIds) &&
              Array.isArray(message.batch.unchangedIds) &&
              typeof message.batch.viewRevision === 'string'))
        );
      }
      case 'welcome': {
        if (
          !(
            isAccess(message.access) &&
            isOptionalDecide(message.decide) &&
            isOptionalDelegatedActors(message.delegatedActors) &&
            typeof message.epoch === 'string' &&
            isOptionalExpiresAt(message.expiresAt) &&
            (message.peer === undefined ||
              (typeof message.peer === 'string' &&
                message.peer.length > 0 &&
                message.peer.length <= 512)) &&
            isOptionalProjected(message.projected) &&
            isOptionalWireToken(message.projectionToken) &&
            (message.chunkBytes === undefined ||
              (isCount(message.chunkBytes) &&
                message.chunkBytes >= SYNC_MIN_CHUNK_BYTES &&
                message.chunkBytes <= SYNC_MAX_CHUNK_BYTES)) &&
            isCount(message.maxChangeBytes) &&
            message.maxChangeBytes > 0 &&
            (message.maxDocumentBytes === undefined ||
              (isCount(message.maxDocumentBytes) &&
                message.maxDocumentBytes >= SYNC_MIN_CHUNK_BYTES &&
                message.maxDocumentBytes <= SYNC_MAX_DOCUMENT_BYTES_CEILING)) &&
            typeof message.schema === 'string' &&
            isCount(message.version)
          )
        ) {
          return false;
        }
        if (
          message.chunkBytes === undefined ||
          message.maxDocumentBytes === undefined
        ) {
          message = {
            ...message,
            chunkBytes: message.chunkBytes ?? SYNC_DEFAULT_CHUNK_BYTES,
            maxDocumentBytes:
              message.maxDocumentBytes ?? SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
          };
        }

        return true;
      }
      default: {
        return false;
      }
    }
  })();

  return valid ? (message as SyncServerMessage) : null;
};

const readTokenStop = (value: unknown): 'room' | 'unauthorized' | null => {
  if (typeof value !== 'object' || value === null || !('stop' in value)) {
    return null;
  }

  const { stop } = value as { stop?: unknown };

  if (stop === 'auth') return 'unauthorized';
  if (stop === 'room') return 'room';

  return null;
};

export const socketTransport = (
  dial: Dial,
  clock: SyncClock = systemClock,
  options?: SocketTransportOptions
): SyncTransport => {
  const transport: SyncTransport = {
    connect: (peer) => {
      let socket: ReturnType<Dial> | null = null;
      let open = false;
      let welcomed = false;
      let ended = false;
      let frame: string | null = null;
      let frameTries = 0;
      let peerAbortRetries = 0;
      let helloTries = 0;
      let reconnectDelay = FIRST_RECONNECT;
      let rateLimited = false;
      let dialAttempt = 0;
      let currentToken: string | undefined;
      let lastScheduledExpiresAt: number | null = null;
      let cancelHello = () => {};
      let cancelFrame = () => {};
      let cancelPong = () => {};
      let cancelReconnect = () => {};
      let cancelReauth = () => {};
      let cancelStable = () => {};
      let negotiatedChunkBytes = SYNC_DEFAULT_CHUNK_BYTES;
      let chunkReceiver: WireChunkReceiver | null = null;
      let chunkSender: WireChunkSender<'held' | 'oneshot'> | null = null;

      const resetChunkers = (abortReason?: string) => {
        chunkReceiver?.reset();
        chunkReceiver = null;
        chunkSender?.clear(abortReason);
        chunkSender = null;
      };

      const armFrameDeadline = () => {
        cancelFrame();
        cancelFrame = clock.wait(frameDeadline(frameTries), () => {
          frameTries += 1;
          if (frameTries <= LAST_TRY) {
            sendFrame();

            return;
          }
          peer.receive({ type: 'unanswered' });
          // A live room answers the hello, so only a dead socket misses its waits and reconnects.
          rejoin();
        });
      };

      const initChunkers = (
        chunkBytes: number,
        serverMaxDocumentBytes: number
      ) => {
        resetChunkers();
        negotiatedChunkBytes = chunkBytes;
        const clientCap =
          options?.maxDocumentBytes ?? SYNC_MAX_DOCUMENT_BYTES_CEILING + 256;
        const maxInboundBytes = Math.min(
          Math.max(serverMaxDocumentBytes, SYNC_DEFAULT_MAX_DOCUMENT_BYTES) +
            256,
          clientCap,
          SYNC_MAX_DOCUMENT_BYTES_CEILING + 256
        );

        chunkReceiver = createWireChunkReceiver({
          maxBytes: maxInboundBytes,
          now: clock.now,
        });
        chunkSender = createWireChunkSender<'held' | 'oneshot'>({
          chunkBytes: negotiatedChunkBytes,
          idPrefix: 'c',
          onAbort: (meta, reason, fromPeer) => {
            // On server wake/unknown abort, immediately resend up to 3 times; on 'memory' backpressure,
            // let the normal backoff deadline retry instead of hot-spinning.
            if (
              meta === 'held' &&
              fromPeer &&
              open &&
              welcomed &&
              frame !== null &&
              peerAbortRetries < 3 &&
              (reason === 'wake' || reason === 'unknown')
            ) {
              peerAbortRetries += 1;
              sendFrame();
            }
          },
          onProgress: (meta) => {
            if (meta === 'held' && open && welcomed && frame !== null) {
              // Chunk ACK proves forward transfer progress; reset deadline without settling outbox.
              armFrameDeadline();
            }
          },
          onQueueOverflow: () => {
            closeAndRedial();
          },
          sendFrame: (wireFrame) => {
            socket?.send(wireFrame);
          },
        });
      };

      const closeAndRedial = () => {
        if (!open && socket === null) return;
        const current = socket;

        dialAttempt += 1;
        socket = null;
        try {
          current?.close();
        } catch {
          // Ignore adapter close throws so forced redial always runs.
        }
        onClosed(undefined, true);
      };

      const sendFrame = () => {
        cancelFrame();
        if (!open || !welcomed || !socket || frame === null) return;

        const sending = frame;

        peer.sending(sending);
        if (chunkSender) {
          chunkSender.abortInFlight('retry', (meta) => meta === 'held');
          chunkSender.dropQueued((meta) => meta === 'held');
          chunkSender.enqueue({ meta: 'held', payload: sending });
        } else {
          socket.send(sending);
        }
        armFrameDeadline();
      };

      let capabilitiesRetried = false;

      const sendHello = (includeCapabilities = false) => {
        cancelHello();
        cancelFrame();
        resetChunkers();
        if (!open) return;
        welcomed = false;
        const baseHello = peer.hello();
        const withCapabilities =
          includeCapabilities && peer.capabilities
            ? { ...baseHello, capabilities: peer.capabilities() }
            : baseHello;
        const helloMessage =
          currentToken !== undefined && withCapabilities.token === undefined
            ? { ...withCapabilities, token: currentToken }
            : withCapabilities;

        socket?.send(JSON.stringify(helloMessage));
        cancelHello = clock.wait(ANSWER_DEADLINES[helloTries], () => {
          helloTries += 1;
          if (helloTries < ANSWER_DEADLINES.length) {
            sendHello(includeCapabilities);
          } else {
            closeAndRedial();
          }
        });
      };

      const rejoin = () => {
        helloTries = 0;
        capabilitiesRetried = false;
        sendHello(false);
      };

      const redial = () => {
        if (ended) return;
        cancelReconnect();
        const delay = reconnectDelay * (0.5 + clock.random() / 2);

        reconnectDelay = Math.min(reconnectDelay * 2, LAST_RECONNECT);
        cancelReconnect = clock.wait(delay, start);
      };

      const stopWithRefusal = (reason: 'room' | 'size' | 'unauthorized') => {
        if (ended) return;
        ended = true;
        dialAttempt += 1;
        open = false;
        welcomed = false;
        capabilitiesRetried = false;
        lastScheduledExpiresAt = null;
        cancelHello();
        cancelFrame();
        cancelPong();
        cancelReconnect();
        cancelReauth();
        cancelStable();
        resetChunkers();
        const current = socket;

        socket = null;
        try {
          current?.close();
        } catch {
          // Ignore close throws during permanent auth/room stop.
        }
        peer.receive({ reason, type: 'refused' });
      };

      const resolveReauthToken = async (
        tokenSource:
          | string
          | (() => Promise<SyncTokenResult> | SyncTokenResult),
        attempt: number
      ) => {
        const resolved =
          typeof tokenSource === 'function' ? await tokenSource() : tokenSource;

        return ended || !open || !welcomed || attempt !== dialAttempt || !socket
          ? null
          : resolved;
      };

      const sendReauth = async (attempt: number, targetExpiresAt: number) => {
        const tokenSource = options?.token;

        if (tokenSource === undefined) return;
        try {
          const resolved = await resolveReauthToken(tokenSource, attempt);

          if (resolved === null) return;
          if (typeof resolved === 'string') {
            currentToken = resolved;
            socket?.send(JSON.stringify({ token: resolved, type: 'reauth' }));

            return;
          }
          const refused = readTokenStop(resolved);

          if (refused !== null) {
            stopWithRefusal(refused);

            return;
          }
          throw new TypeError('Invalid sync token result.');
        } catch {
          if (ended || !open || !welcomed || attempt !== dialAttempt) return;
          const left = targetExpiresAt - clock.now();

          if (left > 0) {
            cancelReauth = clock.wait(
              Math.min(5000, Math.max(250, Math.floor(left / 2))),
              () => {
                if (ended || !open || !welcomed || attempt !== dialAttempt) {
                  return;
                }
                void sendReauth(attempt, targetExpiresAt);
              }
            );
          }
        }
      };

      const scheduleReauth = (expiresAt?: number) => {
        if (expiresAt === undefined) {
          cancelReauth();
          lastScheduledExpiresAt = null;

          return;
        }
        if (expiresAt === lastScheduledExpiresAt) return;
        cancelReauth();
        lastScheduledExpiresAt = expiresAt;
        if (options?.token === undefined) return;

        const remaining = Math.max(0, expiresAt - clock.now());
        const lead = Math.min(
          Math.max(10_000, remaining * 0.1),
          remaining * 0.5
        );
        const waitMs = Math.max(0, remaining - lead);
        const attempt = dialAttempt;

        cancelReauth = clock.wait(waitMs, () => {
          if (ended || !open || !welcomed || attempt !== dialAttempt) return;
          void sendReauth(attempt, expiresAt);
        });
      };

      const onClosed = (code?: number, forced = false) => {
        if (!forced && !open && socket === null) return;
        open = false;
        welcomed = false;
        capabilitiesRetried = false;
        socket = null;
        lastScheduledExpiresAt = null;
        cancelHello();
        cancelFrame();
        cancelPong();
        cancelReauth();
        cancelStable();
        resetChunkers();
        if (code === SYNC_CLOSE.refused) {
          rateLimited = true;
        }
        if (ended) return;
        peer.receive({ type: 'closed' });
        redial();
      };

      const openDial = (attempt: number) => {
        if (ended || attempt !== dialAttempt) return;
        let dialing = true;
        let closedDuringDial = false;
        let syncCloseCode: number | undefined;

        try {
          const created = dial({
            closed: (code) => {
              if (attempt !== dialAttempt) return;
              if (dialing) {
                closedDuringDial = true;
                syncCloseCode = code;

                return;
              }
              onClosed(code);
            },
            open: () => {
              if (ended || attempt !== dialAttempt) return;
              open = true;
              helloTries = 0;
              frameTries = 0;
              capabilitiesRetried = false;
              sendHello(false);
            },
            text: (data) => {
              if (ended || attempt !== dialAttempt) return;
              cancelPong();
              if (data === SYNC_PONG) return;
              if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
                const presence = parsePresenceServerFrame(data);

                if (presence) {
                  peer.receive({ frame: presence, type: 'presence' });
                }

                return;
              }

              const deliverServerPayload = (payload: string) => {
                const message = readServerMessage(payload);

                if (!message) return;
                if (message.type === 'capabilities-required') {
                  cancelHello();
                  if (!capabilitiesRetried && peer.capabilities) {
                    capabilitiesRetried = true;
                    helloTries = 0;
                    sendHello(true);

                    return;
                  }
                  welcomed = false;
                  peer.receive({ reason: 'protocol', type: 'refused' });

                  return;
                }
                if (message.type === 'welcome' || message.type === 'refused') {
                  cancelHello();
                  capabilitiesRetried = false;
                  welcomed = message.type === 'welcome';
                  if (message.type === 'welcome') {
                    initChunkers(message.chunkBytes, message.maxDocumentBytes);
                    if (rateLimited) {
                      cancelStable();
                      cancelStable = clock.wait(LAST_RECONNECT, () => {
                        rateLimited = false;
                        reconnectDelay = FIRST_RECONNECT;
                      });
                    } else {
                      reconnectDelay = FIRST_RECONNECT;
                    }
                    scheduleReauth(message.expiresAt);
                  }
                } else if (message.type === 'grant') {
                  scheduleReauth(message.expiresAt);
                } else if (
                  message.type === 'receipt' &&
                  (message.status === 'accepted' ||
                    message.status === 'satisfied' ||
                    message.status === 'duplicate')
                ) {
                  rateLimited = false;
                  reconnectDelay = FIRST_RECONNECT;
                  cancelStable();
                }
                const heldBefore = frame;

                peer.receive(message);
                if (
                  message.type === 'welcome' &&
                  frame !== null &&
                  frame === heldBefore
                ) {
                  sendFrame();
                }
              };

              if (isChunkFrame(data)) {
                // Refuse chunk frames before welcome.
                if (!welcomed || !chunkReceiver || !chunkSender) return;
                const parsed = parseChunkFrame(data);

                if (!parsed) return;
                if (parsed.kind === 'ack') {
                  chunkSender.onAck(parsed.transferId, parsed.ackedIndex);

                  return;
                }
                if (parsed.kind === 'abort') {
                  if (
                    !chunkSender.onPeerAbort(parsed.transferId, parsed.reason)
                  ) {
                    const aborted = chunkReceiver.receive(data);

                    if (
                      aborted.kind === 'aborted' &&
                      aborted.wasActive === true &&
                      (aborted.reason === 'wake' ||
                        aborted.reason === 'digest' ||
                        aborted.reason === 'order' ||
                        aborted.reason === 'length')
                    ) {
                      rejoin();
                    }
                  }

                  return;
                }
                const received = chunkReceiver.receive(data);

                if (received.kind === 'progress') {
                  if (received.ackFrame) socket?.send(received.ackFrame);
                  if (open && welcomed && frame !== null) {
                    // Inbound chunk progress proves the server is actively streaming; keep
                    // the held-frame deadline from triggering a rejoin mid-snapshot.
                    armFrameDeadline();
                  }

                  return;
                }
                if (received.kind === 'aborted') {
                  if (received.abortFrame) socket?.send(received.abortFrame);
                  if (received.reason === 'size') {
                    stopWithRefusal('size');

                    return;
                  }
                  rejoin();

                  return;
                }
                if (received.kind === 'complete') {
                  socket?.send(received.ackFrame);
                  deliverServerPayload(received.payload);
                }

                return;
              }

              deliverServerPayload(data);
            },
          });

          dialing = false;
          if (closedDuringDial) {
            socket = null;
            onClosed(syncCloseCode, true);

            return;
          }
          if (ended || attempt !== dialAttempt) {
            created.close();

            return;
          }
          socket = created;
        } catch {
          dialing = false;
          socket = null;
          redial();
        }
      };

      const start = () => {
        if (ended) return;
        dialAttempt += 1;
        const attempt = dialAttempt;
        const tokenSource = options?.token;

        if (tokenSource === undefined) {
          openDial(attempt);

          return;
        }
        if (typeof tokenSource === 'string') {
          currentToken = tokenSource;
          openDial(attempt);

          return;
        }

        const handleToken = (resolved: SyncTokenResult) => {
          if (ended || attempt !== dialAttempt) return;
          if (typeof resolved === 'string') {
            currentToken = resolved;
            openDial(attempt);

            return;
          }
          const refused = readTokenStop(resolved);

          if (refused !== null) {
            stopWithRefusal(refused);

            return;
          }
          redial();
        };

        try {
          const next = tokenSource();

          if (
            next !== null &&
            typeof next === 'object' &&
            'then' in next &&
            typeof next.then === 'function'
          ) {
            void next.then(handleToken, () => {
              if (ended || attempt !== dialAttempt) return;
              redial();
            });
          } else {
            handleToken(next as SyncTokenResult);
          }
        } catch {
          redial();
        }
      };

      const ping = () => {
        if (!ended && open && welcomed && socket) {
          const attempt = dialAttempt;

          // Arm the pong deadline before sending so synchronous loopback PONG cancels it cleanly.
          cancelPong();
          cancelPong = clock.wait(PONG_DEADLINE_MS, () => {
            if (!ended && open && socket && attempt === dialAttempt) {
              closeAndRedial();
            }
          });
          socket.send(SYNC_PING);
        }
      };

      start();

      return {
        close: () => {
          ended = true;
          dialAttempt += 1;
          open = false;
          welcomed = false;
          lastScheduledExpiresAt = null;
          cancelHello();
          cancelFrame();
          cancelPong();
          cancelReconnect();
          cancelReauth();
          cancelStable();
          resetChunkers('close');
          socket?.close();
          socket = null;
        },
        hold: (next) => {
          frame = next;
          frameTries = 0;
          peerAbortRetries = 0;
          if (next === null) {
            cancelFrame();
            chunkSender?.abortInFlight('cancel', (meta) => meta === 'held');
            chunkSender?.dropQueued((meta) => meta === 'held');
          } else {
            sendFrame();
          }
        },
        ping,
        rejoin,
        sendOnce: (oneShotFrame) => {
          if (ended || !open || !welcomed || !socket) return false;
          if (chunkSender) {
            chunkSender.enqueue({ meta: 'oneshot', payload: oneShotFrame });
          } else {
            socket.send(oneShotFrame);
          }

          return true;
        },
        sendPresence: (presenceFrame) => {
          if (!ended && open && welcomed && socket) {
            socket.send(presenceFrame);
          }
        },
        wake: () => {
          if (ended) return;
          if (open) {
            if (welcomed) {
              ping();
            } else {
              rejoin();
            }

            return;
          }
          if (socket === null && !rateLimited) {
            cancelReconnect();
            reconnectDelay = FIRST_RECONNECT;
            start();
          }
        },
      };
    },
  };

  if (clock !== systemClock) {
    bindTransportClock(transport, clock);
  }

  return transport;
};
