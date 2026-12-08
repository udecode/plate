import {
  type BlindRelay,
  type BlindRelayEvent,
  type BlindRelayTransport,
  createBlindRelay,
} from '../../sync/local/relay';
import type { SimRng } from '../core/rng';
import type { SimClockScope } from './clock';
import {
  type DatagramFaultProfile,
  pickRange,
  type SimBlindRelayHandle,
  type SimNetworkCounters,
} from './network-types';

type AttachedRelayEntry = {
  factory: () => BlindRelay;
  id: string;
  relay: BlindRelay;
};

export type SimRelaySubsystem = Readonly<{
  attachBlindRelay: (
    id: string,
    factory?: () => BlindRelay
  ) => SimBlindRelayHandle;
  clear: () => void;
  connectBlindRelayPeer: (
    peerId: string,
    relayId: string,
    options: Readonly<{
      docId: string;
      faults?: DatagramFaultProfile;
      spaceId: string;
    }>
  ) => BlindRelayTransport;
}>;

export const createSimRelaySubsystem = (
  deps: Readonly<{
    counters: SimNetworkCounters;
    isPartitioned: (a: string, b: string) => boolean;
    newScope: () => SimClockScope;
    rootRng: SimRng;
    trackPending: <T>(promise: Promise<T>) => Promise<T>;
  }>
): SimRelaySubsystem => {
  const { counters, isPartitioned, newScope, rootRng, trackPending } = deps;
  const relays = new Map<string, AttachedRelayEntry>();

  const attachBlindRelay = (
    id: string,
    factory: () => BlindRelay = () => createBlindRelay()
  ): SimBlindRelayHandle => {
    const entry: AttachedRelayEntry = {
      factory,
      id,
      relay: factory(),
    };

    relays.set(id, entry);

    return Object.freeze({
      crash: () => {
        entry.relay = factory();
      },
      get relay() {
        return entry.relay;
      },
    });
  };

  const connectBlindRelayPeer = (
    peerId: string,
    relayId: string,
    relayOptions: Readonly<{
      docId: string;
      faults?: DatagramFaultProfile;
      spaceId: string;
    }>
  ): BlindRelayTransport => {
    const { docId, spaceId } = relayOptions;
    const dFaults = relayOptions.faults ?? {};
    const dRng = rootRng.fork(`relay:${peerId}->${relayId}`);
    const relayScope = newScope();

    const getRelay = (): BlindRelay => {
      const entry = relays.get(relayId);

      if (!entry) {
        throw new Error(`sim-network: unknown BlindRelay "${relayId}".`);
      }

      return entry.relay;
    };

    const guardLink = async <T>(op: () => Promise<T>): Promise<T> => {
      if (isPartitioned(peerId, relayId)) {
        counters.dropped += 1;
        throw new Error(
          `sim-network: peer "${peerId}" partitioned from relay "${relayId}"`
        );
      }
      const delay = pickRange(dFaults.latencyMs, dRng);

      if (delay > 0) {
        await new Promise<void>((resolve) => {
          relayScope.wait(delay, resolve);
        });
      }
      if (isPartitioned(peerId, relayId)) {
        counters.dropped += 1;
        throw new Error(
          `sim-network: peer "${peerId}" partitioned from relay "${relayId}"`
        );
      }

      return trackPending(op());
    };

    return Object.freeze({
      listEnvelopes: (listOptions) =>
        guardLink(() => getRelay().listEnvelopes(spaceId, docId, listOptions)),
      listEpochs: () => guardLink(() => getRelay().listEpochs(spaceId, docId)),
      publishEnvelope: (envelope) =>
        guardLink(() => getRelay().publishEnvelope(envelope)),
      publishEpoch: (record) =>
        guardLink(() => getRelay().publishEpoch(record)),
      subscribe: (listener: (event: BlindRelayEvent) => void) =>
        getRelay().subscribe(spaceId, docId, (event) => {
          if (isPartitioned(relayId, peerId)) {
            counters.dropped += 1;

            return;
          }
          if ((dFaults.dropRate ?? 0) > 0 && dRng.bool(dFaults.dropRate)) {
            counters.dropped += 1;

            return;
          }
          const baseDelay = pickRange(dFaults.latencyMs, dRng);
          const extraReorder =
            (dFaults.reorderRate ?? 0) > 0 && dRng.bool(dFaults.reorderRate)
              ? (() => {
                  counters.reordered += 1;

                  return baseDelay + dRng.int(1, 25);
                })()
              : baseDelay;

          const deliverOnce = (waitMs: number) => {
            counters.sent += 1;
            counters.inFlight += 1;
            relayScope.wait(waitMs, () => {
              counters.inFlight = Math.max(0, counters.inFlight - 1);
              if (isPartitioned(relayId, peerId)) {
                counters.dropped += 1;

                return;
              }
              counters.delivered += 1;
              listener(event);
            });
          };

          deliverOnce(extraReorder);
          if (
            (dFaults.duplicateRate ?? 0) > 0 &&
            dRng.bool(dFaults.duplicateRate)
          ) {
            counters.duplicated += 1;
            deliverOnce(extraReorder + dRng.int(1, 10));
          }
        }),
    });
  };

  return Object.freeze({
    attachBlindRelay,
    clear: () => {
      relays.clear();
    },
    connectBlindRelayPeer,
  });
};
