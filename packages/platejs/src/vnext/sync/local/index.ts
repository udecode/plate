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

function getOrCreateChannelSet(
  roomId: string
): Set<(envelope: WireEnvelopeV4) => void> {
  let set = IN_MEMORY_CHANNELS.get(roomId);
  if (!set) {
    set = new Set();
    IN_MEMORY_CHANNELS.set(roomId, set);
  }
  return set;
}

export function createLocalSyncChannel(roomId: string): LocalSyncChannel {
  const ownListeners = new Set<(envelope: WireEnvelopeV4) => void>();

  return {
    close: () => {
      const listeners = IN_MEMORY_CHANNELS.get(roomId);
      if (listeners) {
        for (const l of ownListeners) listeners.delete(l);
        if (listeners.size === 0) IN_MEMORY_CHANNELS.delete(roomId);
      }
      ownListeners.clear();
    },
    post: (envelope) => {
      const listeners = IN_MEMORY_CHANNELS.get(roomId);
      if (!listeners) return;
      for (const l of [...listeners]) {
        if (!ownListeners.has(l)) l(envelope);
      }
    },
    subscribe: (listener) => {
      const listeners = getOrCreateChannelSet(roomId);
      listeners.add(listener);
      ownListeners.add(listener);
      return () => {
        const cur = IN_MEMORY_CHANNELS.get(roomId);
        if (cur) {
          cur.delete(listener);
          if (cur.size === 0) IN_MEMORY_CHANNELS.delete(roomId);
        }
        ownListeners.delete(listener);
      };
    },
  };
}
