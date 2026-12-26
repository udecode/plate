import { getOrInit, isFunction, isString } from '../core/plugin-utils';
import type { WireEnvelopeV4 } from './wire';

const ENVELOPE_CH =
  /*#__PURE__*/
  Symbol('env');
const PEER_CH =
  /*#__PURE__*/
  Symbol('peer');

/** Cross-tab messaging and peer-state coordinator for shared sync channels. */
export interface MultiTabCoordinator {
  readonly broadcast: (envelope: WireEnvelopeV4) => void;
  readonly close: () => void;
  readonly peers: () => ReadonlyArray<{ state: unknown; tabId: string }>;
  readonly publish: (topic: string, payload: unknown) => void;
  readonly setPeerState: (state: unknown) => void;
  readonly subscribe: {
    (
      topic: string,
      listener: (message: { readonly payload: unknown }) => void
    ): () => void;
    (listener: (envelope: WireEnvelopeV4) => void): () => void;
  };
  readonly subscribePeers: (
    listener: (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  ) => () => void;
  readonly tabId: string;
}

interface MultiTabHub {
  readonly peerStates: Map<string, unknown>;
  readonly subs: Map<
    string | symbol,
    Set<readonly [string, (value: unknown) => void]>
  >;
}

const MULTI_TAB_HUBS =
  /*#__PURE__*/
  new Map<string, MultiTabHub>();
let nextMultiTabId = 0;

/** Creates an in-process multi-tab coordinator bound to a named channel scope. */
export function createMultiTabCoordinator(
  channelOrOptions: string | Readonly<{ scope: string; [key: string]: unknown }>
): MultiTabCoordinator {
  const channelName = isString(channelOrOptions)
    ? channelOrOptions
    : channelOrOptions.scope;
  const tabId = `tab-${(nextMultiTabId += 1)}`;
  const unsubs = new Set<() => void>();

  const getHub = () =>
    getOrInit(MULTI_TAB_HUBS, channelName, () => ({
      peerStates: new Map(),
      subs: new Map(),
    }));
  const cleanup = (hub: MultiTabHub) => {
    if (!hub.subs.size && !hub.peerStates.size) {
      MULTI_TAB_HUBS.delete(channelName);
    }
  };
  const snapshotPeers = (hub = MULTI_TAB_HUBS.get(channelName)) =>
    hub
      ? [...hub.peerStates]
          .filter(([id]) => id !== tabId)
          .map(([id, state]) => ({ state, tabId: id }))
      : [];
  const emitOther = (
    key: string | symbol,
    value: unknown,
    hub = MULTI_TAB_HUBS.get(channelName),
    prune = false
  ) => {
    const set = hub?.subs.get(key);
    if (!set) return;
    for (const entry of [...set]) {
      if (entry[0] === tabId) continue;
      try {
        entry[1](value);
      } catch (error) {
        if (prune) set.delete(entry);
        else throw error;
      }
    }
    if (!set.size) hub?.subs.delete(key);
  };
  const emitPeers = (hub: MultiTabHub) =>
    emitOther(PEER_CH, snapshotPeers(hub), hub, true);
  const addSub = (key: string | symbol, fn?: (value: unknown) => void) => {
    if (!fn) return () => undefined;
    const hub = getHub();
    const set = getOrInit(hub.subs, key, () => new Set());
    const entry = [tabId, fn] as const;
    set.add(entry);
    const unsub = () => {
      unsubs.delete(unsub);
      set.delete(entry);
      if (!set.size) hub.subs.delete(key);
      cleanup(hub);
    };
    unsubs.add(unsub);
    return unsub;
  };

  return {
    broadcast: (envelope) => emitOther(ENVELOPE_CH, envelope),
    close: () => {
      for (const unsub of [...unsubs]) unsub();
      const hub = MULTI_TAB_HUBS.get(channelName);
      if (!hub) return;
      if (hub.peerStates.delete(tabId)) emitPeers(hub);
      cleanup(hub);
    },
    peers: () => snapshotPeers(),
    publish: (topic, payload) => emitOther(topic, { payload }),
    setPeerState: (state) => {
      const hub = getHub();
      if (state == null) hub.peerStates.delete(tabId);
      else hub.peerStates.set(tabId, state);
      emitPeers(hub);
      cleanup(hub);
    },
    subscribe: (
      a: string | ((envelope: WireEnvelopeV4) => void),
      b?: (message: { readonly payload: unknown }) => void
    ) =>
      addSub(
        isFunction(a) ? ENVELOPE_CH : a,
        (isFunction(a) ? a : b) as ((v: unknown) => void) | undefined
      ),
    subscribePeers: (listener) =>
      addSub(PEER_CH, listener as (v: unknown) => void),
    tabId,
  };
}
