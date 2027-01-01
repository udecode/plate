import type { DocumentSession } from '../core/types';
import {
  type Kept,
  OutOfStepError,
  Replica,
  type Rollback,
} from '../kernel/log';
import { PRESENCE } from '../kernel/log/frames';
import type { SyncAccess } from './access';
import { bytesOf, type Image, relabel, type Store } from './log';
import { isFinal, readText, type Transport } from './transport';

/**
 * `loading` until this copy has the document of the room, then `live`, or `offline` and `joining` around a loss.
 * `stopped` is final: `error` says why, and `syncRestart` tries again.
 */
export type SyncConnection =
  | 'loading'
  | 'offline'
  | 'joining'
  | 'live'
  | 'stopped';
interface ClientOptions {
  readonly room: string;
  readonly writer: string;
  readonly transport: Transport;
  readonly store?: Store | undefined;
  /** What the store holds. */
  readonly image?: Image | null | undefined;
  /** Milliseconds before the next connection, by the number of tries that failed. */
  readonly retry?: ((attempt: number) => number) | undefined;
  /** Hears each time that something here has changed. */
  readonly onChange?: (() => void) | undefined;
  /** Hears texts of the host that are not about the connection. */
  readonly onText?: ((text: string) => void) | undefined;
  /** This copy did not agree with the room, and loads the document of the room. */
  readonly onRestart?: ((cause: Error) => void) | undefined;
  /** The room has lost edits that it had confirmed. */
  readonly onRollback?: ((rollback: Rollback) => void) | undefined;
  /** Edits are not stored any more. */
  readonly onLost?: ((error: Error) => void) | undefined;
}
/** Connects a session to a room. Edits apply at once and wait until the room has numbered them. */
export interface Client {
  readonly writer: string;
  readonly connection: SyncConnection;
  readonly error: string | null;
  /** What the room lets this connection do. Null when it does not say, or not yet. */
  readonly access: SyncAccess | null;
  readonly decide: boolean;
  readonly joined: boolean;
  /** The last edit that the room has confirmed here. */
  readonly order: number;
  readonly pending: number;
  readonly kept: readonly Kept[];
  /** What the other connections say about themselves, by writer. */
  readonly peers: ReadonlyMap<string, string>;
  dismiss(id: string): void;
  /** Settles once the room has every edit made so far. Rejects when the connection has stopped for good. */
  synced(): Promise<void>;
  setOnline(isOnline: boolean): void;
  setPresence(value: string): void;
  restart(): void;
  close(): void;
}

/** Restarts in a row before it gives up. Each one waits longer than the one before. */
const RESTARTS = 8;
const EMPTY_PEERS: ReadonlyMap<string, string> =
  /*#__PURE__*/
  new Map<string, string>();
const backoff = (attempt: number) => Math.min(30_000, 250 * 2 ** attempt);

export function openClient(
  session: DocumentSession,
  options: ClientOptions
): Client {
  const { room, writer, transport, store, image, retry = backoff } = options;
  const { schema } = session.state;
  const replica = new Replica(session, {
    room,
    writer,
    store,
    coalesce: true,
    // After a change of the schema the room has the last word on what still fits.
    image: image && relabel(image, schema.id),
    onLost: options.onLost,
  });
  let isOnline = true;
  let isClosed = false;
  let channel: ReturnType<Transport> | null = null;
  let attempt = 0;
  /** Restarts since everything here was last confirmed. */
  let restarts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let presence = '';
  const waiting = new Set<PromiseWithResolvers<void>>();
  const isAtRest = () => client.connection === 'live' && !replica.pending;
  const drain = (reason?: string) => {
    for (const entry of waiting) {
      if (reason === undefined) entry.resolve();
      else entry.reject(new Error(reason));
    }
    waiting.clear();
  };

  const notify = () => {
    if (isClosed) return;
    if (isAtRest()) drain();
    options.onChange?.();
  };
  const sendPresence = () =>
    channel?.send(bytesOf((out) => out.u(PRESENCE).s(presence)));
  function stop(reason: string) {
    client.connection = 'stopped';
    client.error = reason;
    clearTimeout(timer);
    const last = channel;
    channel = null;
    client.peers = EMPTY_PEERS;
    replica.leave();
    last?.close();
    drain(reason);
  }
  function receive(bytes: Uint8Array) {
    const to = channel;
    if (!to) return;
    const answer = replica.receive(bytes, (edit) => to.send(edit));
    if (answer.closed) {
      stop(answer.closed);
      return;
    }
    if (answer.presence.length) {
      const next = new Map(client.peers);
      for (const [key, value] of answer.presence) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      client.peers = next;
    }
    if (answer.live) {
      client.connection = 'live';
      attempt = 0;
      if (presence) sendPresence();
    }
    for (const each of answer.reply) to.send(each);
    if (isAtRest()) restarts = 0;
    if (answer.rollback) options.onRollback?.(answer.rollback);
  }
  function lose(code?: number, reason?: string) {
    channel = null;
    replica.leave();
    client.peers = EMPTY_PEERS;
    if (isFinal(code)) stop(reason || `${code}`);
    else {
      if (client.connection !== 'loading') client.connection = 'offline';
      attempt += 1;
      clearTimeout(timer);
      if (isOnline) {
        timer = setTimeout(open, retry(Math.max(attempt, restarts)));
      }
    }
    notify();
  }
  function open() {
    clearTimeout(timer);
    if (channel || !isOnline || isClosed || client.connection === 'stopped') {
      return;
    }
    const opened = transport(
      { room, writer },
      {
        open() {
          if (channel !== opened) return;
          if (client.connection !== 'loading') client.connection = 'joining';
          opened.send(replica.hello());
          notify();
        },
        message(bytes) {
          if (channel !== opened) return;
          try {
            receive(bytes);
          } catch (error) {
            restarts += 1;
            options.onRestart?.(error as Error);
            if (restarts > RESTARTS) stop('out-of-step');
            else {
              opened.close();
              if (channel === opened) lose();
            }
            // Anything else is a defect. The page should hear of it, and the document goes on.
            if (!(error instanceof OutOfStepError)) throw error;
          } finally {
            notify();
          }
        },
        tell(text) {
          if (channel !== opened) return;
          const { grant, words } = readText(text);
          if (grant) {
            client.access = grant.access;
            client.decide = grant.decide ?? grant.access === 'edit';
            notify();
          } else if (words !== undefined) options.onText?.(words);
        },
        close(code, reason) {
          if (channel === opened) lose(code, reason);
        },
      }
    );
    channel = opened;
  }
  const client: {
    -readonly [
      K in 'connection' | 'error' | 'access' | 'decide' | 'peers'
    ]: Client[K];
  } & Omit<Client, 'connection' | 'error' | 'access' | 'decide' | 'peers'> = {
    writer,
    connection: replica.joined ? 'offline' : 'loading',
    error: null,
    access: null,
    decide: true,
    peers: EMPTY_PEERS,
    get joined() {
      return replica.joined;
    },
    get order() {
      return replica.order;
    },
    get pending() {
      return replica.pending;
    },
    get kept() {
      return replica.kept;
    },
    dismiss(id) {
      replica.dismiss(id);
      notify();
    },
    synced() {
      if (isAtRest()) return Promise.resolve();
      if (client.connection === 'stopped' || isClosed) {
        return Promise.reject(new Error(client.error ?? 'closed'));
      }
      const next = Promise.withResolvers<void>();
      waiting.add(next);
      return next.promise;
    },
    setOnline(next) {
      isOnline = next;
      if (next) open();
      else {
        const last = channel;
        clearTimeout(timer);
        if (last) lose();
        last?.close();
      }
    },
    setPresence(value) {
      if (value === presence) return;
      presence = value;
      if (client.connection === 'live') sendPresence();
    },
    restart() {
      if (client.connection !== 'stopped') return;
      client.connection = replica.joined ? 'offline' : 'loading';
      [client.error, attempt, restarts] = [null, 0, 0];
      open();
      notify();
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      page?.removeEventListener('online', open);
      stopListening();
      if (client.connection !== 'stopped') stop('closed');
      replica.detach();
    },
  };
  const stopListening = session.subscribe(({ change }) => {
    if (change.origin !== 'remote') notify();
  });
  // The page knows before the next try that the network is back.
  const page = typeof window === 'undefined' ? null : window;
  page?.addEventListener('online', open);
  open();

  return client;
}
