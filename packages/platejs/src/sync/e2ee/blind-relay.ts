import {
  BlindRelayCore,
  createMemoryRelayStore,
  createStorageAdapterRelayStore,
  mapRelayErrorToFailure,
} from './blind-relay-core';
import type {
  BlindRelay,
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayOptions,
  BlindRelayPublishResult,
  BlindRelayTransport,
} from './e2ee';

/** Creates an in-process blind relay storing and validating encrypted epochs and envelopes. */
export function createBlindRelay(options: BlindRelayOptions = {}): BlindRelay {
  const core = new BlindRelayCore({
    ...options,
    store: options.storage
      ? createStorageAdapterRelayStore(options.storage)
      : createMemoryRelayStore(),
  });
  const listeners = new Map<string, Set<(ev: BlindRelayEvent) => void>>();
  const sk = (s: string, d: string) =>
    `${JSON.stringify(s)}:${JSON.stringify(d)}`;
  const emit = (k: string, ev: BlindRelayEvent) => {
    for (const l of listeners.get(k) ?? []) l(ev);
  };

  return {
    listEnvelopes: (s, d, o) => core.listEnvelopes(sk(s, d), o),
    listEpochs: (s, d) => core.getEpochs(sk(s, d)),
    publishEnvelope: async (env) => {
      const k = sk(env?.spaceId ?? '', env?.docId ?? '');
      try {
        const r = await core.appendEnvelopeWithAudit(k, env);
        const id = `env-${r.seq}`;
        emit(k, { envelope: r.envelope, id, type: 'envelope' });
        return { audit: r.audit, envelopeId: id, ok: true };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayPublishResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    publishEpoch: async (rec) => {
      const k = sk(rec?.spaceId ?? '', rec?.docId ?? '');
      try {
        const r = await core.appendEpochWithResult(k, rec);
        if (r.inserted) emit(k, { record: r.epoch, type: 'epoch' });
        return {
          hasConcurrentHeads: r.hasConcurrentHeads,
          headEpochIds: r.headEpochIds,
          ok: true,
        };
      } catch (error) {
        return mapRelayErrorToFailure<
          Extract<BlindRelayEpochResult, { readonly ok: false }>['reason']
        >(error);
      }
    },
    subscribe: (s, d, l) => {
      const k = sk(s, d);
      let set = listeners.get(k);
      if (!set) {
        set = new Set();
        listeners.set(k, set);
      }
      set.add(l);
      return () => {
        set?.delete(l);
        if (!set?.size) listeners.delete(k);
      };
    },
  };
}

/** Creates a scoped in-memory `BlindRelayTransport` backed by a `BlindRelay`. */
export function loopbackBlindRelayTransport(
  relay: BlindRelay,
  { docId, spaceId }: Readonly<{ docId: string; spaceId: string }>
): BlindRelayTransport {
  return {
    listEnvelopes: (o) => relay.listEnvelopes(spaceId, docId, o),
    listEpochs: () => relay.listEpochs(spaceId, docId),
    publishEnvelope: (e) => relay.publishEnvelope(e),
    publishEpoch: (r) => relay.publishEpoch(r),
    subscribe: (l) => relay.subscribe(spaceId, docId, l),
  };
}
