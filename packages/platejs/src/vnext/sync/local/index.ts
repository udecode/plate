import type { WireEnvelopeV4 } from '../protocol';

export interface LocalSyncChannel {
  readonly close: () => void;
  readonly post: (envelope: WireEnvelopeV4) => void;
  readonly subscribe: (
    listener: (envelope: WireEnvelopeV4) => void
  ) => () => void;
}

const IN_MEMORY_CHANNELS = new Map<
  string,
  Set<(envelope: WireEnvelopeV4) => void>
>();

export function createLocalSyncChannel(roomId: string): LocalSyncChannel {
  let listeners = IN_MEMORY_CHANNELS.get(roomId);
  if (!listeners) {
    listeners = new Set();
    IN_MEMORY_CHANNELS.set(roomId, listeners);
  }
  const ownListeners = new Set<(envelope: WireEnvelopeV4) => void>();

  return {
    close: () => {
      for (const l of ownListeners) listeners.delete(l);
      ownListeners.clear();
      if (listeners.size === 0) IN_MEMORY_CHANNELS.delete(roomId);
    },
    post: (envelope) => {
      for (const l of listeners) {
        if (!ownListeners.has(l)) l(envelope);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      ownListeners.add(listener);
      return () => {
        listeners.delete(listener);
        ownListeners.delete(listener);
      };
    },
  };
}
