import type {
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayPublishResult,
  BlindRelayScope,
  BlindRelayTransport,
  KeyEpochRecord,
  RelayCall,
  RelayPage,
} from './types';

export const BLIND_RELAY_PROTOCOL = 'blind-relay.3';
/** What a relay sends: the answer to a call, or an event. */
export type RelayMessage =
  | Readonly<{ event: BlindRelayEvent }>
  | Readonly<{ id: number; error: string }>
  | Readonly<{ id: number; result: unknown }>;
/** Options configuring authentication tokens and heartbeats for WebSocket blind relays. */
export interface WebSocketBlindRelayOptions {
  /** Asked for again with each connection. */
  readonly token?: string | (() => string | Promise<string>);
  /** Milliseconds between two signs of life. A connection that stays silent for two of them is dropped. */
  readonly heartbeat?: number;
}

type Deferred<T> = {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T) => void;
};

const createDeferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
};

/** Connects to a `BlindRelayRoomHost`. */
export const webSocketBlindRelayTransport =
  (
    url: string | URL | ((scope: BlindRelayScope) => string | URL),
    { token, heartbeat = 25_000 }: WebSocketBlindRelayOptions = {}
  ): BlindRelayTransport =>
  (scope, handlers) => {
    const calls = new Map<number, Deferred<unknown>>();
    let count = 0;
    let socket: WebSocket | null = null;
    let isOver = false;
    let isSilent = false;
    let beat: ReturnType<typeof setInterval> | undefined;
    const over = (code?: number, reason?: string) => {
      if (isOver) return;
      isOver = true;
      clearInterval(beat);
      socket?.close();
      for (const { reject } of calls.values()) reject(new Error('closed'));
      calls.clear();
      // 1005 and 1006 say that nobody gave a reason.
      handlers.close(code === 1005 || code === 1006 ? undefined : code, reason);
    };
    const hear = (message: RelayMessage) => {
      if ('event' in message) {
        handlers.event(message.event);
        return;
      }
      const call = calls.get(message.id);
      calls.delete(message.id);
      if ('error' in message) call?.reject(new Error(message.error));
      else call?.resolve(message.result);
    };
    const open = (key: string | undefined) => {
      if (isOver) return;
      const target = typeof url === 'function' ? url(scope) : url;
      const protocols = [
        BLIND_RELAY_PROTOCOL,
        ...(key ? [`bearer.${key}`] : []),
      ];
      const own = new WebSocket(target, protocols);
      socket = own;
      own.addEventListener('open', () => {
        beat = setInterval(() => {
          if (isSilent) over();
          else {
            isSilent = true;
            own.send('ping');
          }
        }, heartbeat);
        handlers.open();
      });
      own.addEventListener('message', ({ data }: MessageEvent<string>) => {
        isSilent = false;
        if (!isOver && data !== 'pong') hear(JSON.parse(data) as RelayMessage);
      });
      own.addEventListener('close', ({ code, reason }) => over(code, reason));
    };
    if (typeof token === 'function') {
      Promise.resolve()
        .then(token)
        .then(open, () => over());
    } else open(token);

    const ask = <T>(...call: RelayCall): Promise<T> => {
      if (isOver || !socket) return Promise.reject(new Error('closed'));
      count += 1;
      const id = count;
      const answer = createDeferred<unknown>();
      calls.set(id, answer);
      socket.send(JSON.stringify({ call, id }));
      return answer.promise as Promise<T>;
    };
    return {
      close: () => over(),
      envelopes: (after) => ask<RelayPage>('envelopes', after),
      epochs: () => ask<readonly KeyEpochRecord[]>('epochs'),
      publish: (envelope) => ask<BlindRelayPublishResult>('publish', envelope),
      publishEpoch: (record) =>
        ask<BlindRelayEpochResult>('publishEpoch', record),
    };
  };
