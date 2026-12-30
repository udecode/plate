import {
  type BlindRelayOptions,
  memoryRelayStore,
  RelayDocument,
  type RelayStore,
} from './blind-relay-core';
import type {
  BlindRelayEvent,
  BlindRelayHandlers,
  BlindRelayLog,
  BlindRelayScope,
  BlindRelayTransport,
} from './types';

/** Many sealed documents in one process. */
export interface BlindRelay {
  readonly log: (scope: BlindRelayScope) => BlindRelayLog;
  readonly subscribe: (
    scope: BlindRelayScope,
    listener: (event: BlindRelayEvent) => void
  ) => () => void;
}
interface Opened {
  readonly listeners: Set<(event: BlindRelayEvent) => void>;
  readonly log: RelayDocument;
}

/** A relay in this process, for a server of your own, for tests and for demos. Without a store it forgets with the process. */
export function createBlindRelay({
  store = memoryRelayStore,
  ...options
}: BlindRelayOptions &
  Readonly<{
    store?: (scope: BlindRelayScope) => RelayStore;
  }> = {}): BlindRelay {
  const documents = new Map<string, Opened>();
  const open = ({ docId, spaceId }: BlindRelayScope): Opened => {
    const key = JSON.stringify([spaceId, docId]);
    const known = documents.get(key);
    if (known) return known;
    const listeners: Opened['listeners'] = new Set();
    const scope = { docId, spaceId };
    const emit = (event: BlindRelayEvent) => {
      for (const listener of listeners) listener(event);
    };
    const opened = {
      listeners,
      log: new RelayDocument(scope, store(scope), emit, options),
    };
    documents.set(key, opened);
    return opened;
  };
  return {
    log: (scope) => open(scope).log,
    subscribe: (scope, listener) => {
      const { listeners } = open(scope);
      const own = (event: BlindRelayEvent) => listener(event);
      listeners.add(own);
      return () => {
        listeners.delete(own);
      };
    },
  };
}

/** Connects without a network. */
export const loopbackBlindRelayTransport =
  (relay: BlindRelay): BlindRelayTransport =>
  (scope: BlindRelayScope, handlers: BlindRelayHandlers) => {
    const log = relay.log(scope);
    let isOver = false;
    const stop = relay.subscribe(scope, (event) => {
      queueMicrotask(() => isOver || handlers.event(event));
    });
    queueMicrotask(() => isOver || handlers.open());
    return {
      close: () => {
        if (isOver) return;
        isOver = true;
        stop();
        queueMicrotask(() => handlers.close());
      },
      envelopes: (after) => log.envelopes(after),
      epochs: () => log.epochs(),
      publish: (envelope) => log.publish(envelope),
      publishEpoch: (record) => log.publishEpoch(record),
    };
  };
