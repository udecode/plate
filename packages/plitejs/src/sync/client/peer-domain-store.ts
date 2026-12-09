const EMPTY_IDS: readonly string[] = Object.freeze([]);

const fireSet = (set: ReadonlySet<() => void> | undefined): void => {
  if (!set || set.size === 0) return;
  for (const listener of [...set]) listener();
};

const subscribeKeyed = <K>(
  map: Map<K, Set<() => void>>,
  key: K,
  listener: () => void
): (() => void) => {
  let set = map.get(key);

  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);

  return () => {
    set.delete(listener);
    if (set.size === 0) map.delete(key);
  };
};

type SurfaceChange = Readonly<{
  nextSurface: string | undefined;
  prevSurface: string | undefined;
}>;

export type PeerDomainStoreOptions<TRaw, TEntry> = Readonly<{
  emptyValues: readonly TEntry[];
  equal: (left: TEntry | undefined, right: TEntry | undefined) => boolean;
  extract: (raw: TRaw) => TEntry | undefined;
  surfaceOf?: (entry: TEntry) => string | undefined;
}>;

/**
 * Generic O(1) per-peer (and optional per-surface) reactive presence store.
 * Preserves frozen empty arrays, reference-stable cached snapshots, and
 * isolated per-peer / per-surface / id-list / any-change subscriptions.
 */
export const createPeerDomainStore = <TRaw, TEntry>(
  options: PeerDomainStoreOptions<TRaw, TEntry>
) => {
  const { emptyValues, equal, extract, surfaceOf } = options;

  const entries = new Map<string, TEntry>();
  const surfacePeers = new Map<string, Set<string>>();

  let cachedIds: readonly string[] | null = EMPTY_IDS;
  let cachedValues: readonly TEntry[] | null = emptyValues;
  const surfaceIdsCache = new Map<string, readonly string[]>();
  const surfaceValuesCache = new Map<string, readonly TEntry[]>();

  const anyListeners = new Set<() => void>();
  const surfaceAnyListeners = new Map<string, Set<() => void>>();
  const idListeners = new Set<() => void>();
  const surfaceIdListeners = new Map<string, Set<() => void>>();
  const peerListeners = new Map<string, Set<() => void>>();
  const peerSurfaceListeners = new Map<string, Map<string, Set<() => void>>>();

  const addSurfacePeer = (surface: string, peerId: string): void => {
    let set = surfacePeers.get(surface);

    if (!set) {
      set = new Set();
      surfacePeers.set(surface, set);
    }
    set.add(peerId);
  };

  const removeSurfacePeer = (surface: string, peerId: string): void => {
    const set = surfacePeers.get(surface);

    if (!set) return;
    set.delete(peerId);
    if (set.size === 0) {
      surfacePeers.delete(surface);
      surfaceIdsCache.delete(surface);
      surfaceValuesCache.delete(surface);
    }
  };

  const getAllIds = (): readonly string[] => {
    if (cachedIds !== null) return cachedIds;
    if (entries.size === 0) {
      cachedIds = EMPTY_IDS;

      return cachedIds;
    }

    cachedIds = Object.freeze(
      [...entries.keys()].sort((a, b) => a.localeCompare(b))
    );

    return cachedIds;
  };

  const getSurfaceIds = (surface: string): readonly string[] => {
    const cached = surfaceIdsCache.get(surface);

    if (cached !== undefined) return cached;

    const peers = surfacePeers.get(surface);

    if (!peers || peers.size === 0) return EMPTY_IDS;

    const ids = Object.freeze([...peers].sort((a, b) => a.localeCompare(b)));

    surfaceIdsCache.set(surface, ids);

    return ids;
  };

  const getAllValues = (): readonly TEntry[] => {
    if (cachedValues !== null) return cachedValues;

    const ids = getAllIds();

    if (ids.length === 0) {
      cachedValues = emptyValues;

      return cachedValues;
    }

    const items: TEntry[] = [];

    for (const peer of ids) {
      const entry = entries.get(peer);

      if (entry !== undefined) items.push(entry);
    }
    cachedValues = items.length === 0 ? emptyValues : Object.freeze(items);

    return cachedValues;
  };

  const getSurfaceValues = (surface: string): readonly TEntry[] => {
    const cached = surfaceValuesCache.get(surface);

    if (cached !== undefined) return cached;

    const ids = getSurfaceIds(surface);

    if (ids.length === 0) return emptyValues;

    const items: TEntry[] = [];

    for (const peer of ids) {
      const entry = entries.get(peer);

      if (entry !== undefined && surfaceOf?.(entry) === surface) {
        items.push(entry);
      }
    }
    if (items.length === 0) return emptyValues;

    const frozen = Object.freeze(items);

    surfaceValuesCache.set(surface, frozen);

    return frozen;
  };

  const notify = (
    changedPeers: ReadonlyMap<string, SurfaceChange>,
    allIdsChanged: boolean,
    changedIdSurfaces: ReadonlySet<string>,
    changedValueSurfaces: ReadonlySet<string>
  ): void => {
    if (allIdsChanged) fireSet(idListeners);
    for (const surface of changedIdSurfaces) {
      fireSet(surfaceIdListeners.get(surface));
    }
    for (const [peerId, { nextSurface, prevSurface }] of changedPeers) {
      fireSet(peerListeners.get(peerId));
      const bySurface = peerSurfaceListeners.get(peerId);

      if (bySurface) {
        if (prevSurface !== undefined) fireSet(bySurface.get(prevSurface));
        if (nextSurface !== undefined && nextSurface !== prevSurface) {
          fireSet(bySurface.get(nextSurface));
        }
      }
    }
    if (allIdsChanged || changedPeers.size > 0) {
      fireSet(anyListeners);
    }
    for (const surface of changedValueSurfaces) {
      fireSet(surfaceAnyListeners.get(surface));
    }
  };

  const prepareSyncPeer = (
    peerId: string,
    raw: TRaw | undefined
  ): (() => void) | null => {
    const prev = entries.get(peerId);
    const next = raw !== undefined ? extract(raw) : undefined;

    if (equal(prev, next)) return null;

    const prevSurface = prev !== undefined ? surfaceOf?.(prev) : undefined;
    const nextSurface = next !== undefined ? surfaceOf?.(next) : undefined;
    const allIdsChanged = (prev === undefined) !== (next === undefined);
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();

    if (next === undefined) {
      entries.delete(peerId);
      if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
    } else {
      entries.set(peerId, next);
      if (prevSurface !== nextSurface) {
        if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
        if (nextSurface !== undefined) addSurfacePeer(nextSurface, peerId);
      }
    }

    if (allIdsChanged || prevSurface !== nextSurface) {
      if (prevSurface !== undefined) changedIdSurfaces.add(prevSurface);
      if (nextSurface !== undefined) changedIdSurfaces.add(nextSurface);
    }
    if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
    if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);

    if (allIdsChanged) cachedIds = entries.size === 0 ? EMPTY_IDS : null;
    cachedValues = entries.size === 0 ? emptyValues : null;
    for (const surface of changedIdSurfaces) {
      surfaceIdsCache.delete(surface);
      surfaceValuesCache.delete(surface);
    }
    for (const surface of changedValueSurfaces) {
      surfaceValuesCache.delete(surface);
    }

    const changedPeers = new Map([[peerId, { nextSurface, prevSurface }]]);

    return () => {
      notify(
        changedPeers,
        allIdsChanged,
        changedIdSurfaces,
        changedValueSurfaces
      );
    };
  };

  const syncPeer = (peerId: string, raw: TRaw | undefined): void => {
    prepareSyncPeer(peerId, raw)?.();
  };

  const prepareSyncAll = (
    rawPeers: ReadonlyMap<string, TRaw>
  ): (() => void) | null => {
    const changedPeers = new Map<string, SurfaceChange>();
    const changedIdSurfaces = new Set<string>();
    const changedValueSurfaces = new Set<string>();
    let allIdsChanged = false;

    for (const [peerId, prev] of [...entries]) {
      const raw = rawPeers.get(peerId);
      const next = raw !== undefined ? extract(raw) : undefined;

      if (next === undefined) {
        const prevSurface = surfaceOf?.(prev);

        entries.delete(peerId);
        allIdsChanged = true;
        if (prevSurface !== undefined) {
          removeSurfacePeer(prevSurface, peerId);
          changedIdSurfaces.add(prevSurface);
          changedValueSurfaces.add(prevSurface);
        }
        changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
      }
    }

    for (const [peerId, raw] of rawPeers) {
      const prev = entries.get(peerId);
      const next = extract(raw);

      if (equal(prev, next)) continue;

      const prevSurface = prev !== undefined ? surfaceOf?.(prev) : undefined;
      const nextSurface = next !== undefined ? surfaceOf?.(next) : undefined;

      if ((prev === undefined) !== (next === undefined)) allIdsChanged = true;
      if (next !== undefined) {
        entries.set(peerId, next);
        if (prevSurface !== nextSurface) {
          if (prevSurface !== undefined) removeSurfacePeer(prevSurface, peerId);
          if (nextSurface !== undefined) addSurfacePeer(nextSurface, peerId);
        }
      }
      if (
        (prev === undefined) !== (next === undefined) ||
        prevSurface !== nextSurface
      ) {
        if (prevSurface !== undefined) changedIdSurfaces.add(prevSurface);
        if (nextSurface !== undefined) changedIdSurfaces.add(nextSurface);
      }
      if (prevSurface !== undefined) changedValueSurfaces.add(prevSurface);
      if (nextSurface !== undefined) changedValueSurfaces.add(nextSurface);
      changedPeers.set(peerId, { nextSurface, prevSurface });
    }

    if (!allIdsChanged && changedPeers.size === 0) return null;

    if (allIdsChanged) cachedIds = entries.size === 0 ? EMPTY_IDS : null;
    cachedValues = entries.size === 0 ? emptyValues : null;
    for (const surface of changedIdSurfaces) {
      surfaceIdsCache.delete(surface);
      surfaceValuesCache.delete(surface);
    }
    for (const surface of changedValueSurfaces) {
      surfaceValuesCache.delete(surface);
    }

    return () => {
      notify(
        changedPeers,
        allIdsChanged,
        changedIdSurfaces,
        changedValueSurfaces
      );
    };
  };

  const syncAll = (rawPeers: ReadonlyMap<string, TRaw>): void => {
    prepareSyncAll(rawPeers)?.();
  };

  /**
   * Clears all state synchronously and returns a deferred notifier so callers
   * resetting multiple domains can clear every domain before firing listeners.
   */
  const prepareClear = (): (() => void) | null => {
    if (entries.size === 0) return null;

    const changedPeers = new Map<string, SurfaceChange>();
    const changedSurfaces = new Set<string>();

    for (const [peerId, entry] of entries) {
      const prevSurface = surfaceOf?.(entry);

      changedPeers.set(peerId, { nextSurface: undefined, prevSurface });
      if (prevSurface !== undefined) changedSurfaces.add(prevSurface);
    }

    entries.clear();
    surfacePeers.clear();
    surfaceIdsCache.clear();
    surfaceValuesCache.clear();
    cachedIds = EMPTY_IDS;
    cachedValues = emptyValues;

    return () => {
      notify(changedPeers, true, changedSurfaces, changedSurfaces);
    };
  };

  return {
    get: (peer: string, surface?: string): TEntry | null => {
      const entry = entries.get(peer);

      if (entry === undefined) return null;
      if (surface !== undefined && surfaceOf?.(entry) !== surface) return null;

      return entry;
    },
    getAll: (surface?: string): readonly TEntry[] =>
      surface === undefined ? getAllValues() : getSurfaceValues(surface),
    getIds: (surface?: string): readonly string[] =>
      surface === undefined ? getAllIds() : getSurfaceIds(surface),
    prepareClear,
    prepareSyncAll,
    prepareSyncPeer,
    get size() {
      return entries.size;
    },
    subscribe: (listener: () => void, surface?: string): (() => void) => {
      if (surface === undefined) {
        anyListeners.add(listener);

        return () => {
          anyListeners.delete(listener);
        };
      }

      return subscribeKeyed(surfaceAnyListeners, surface, listener);
    },
    subscribeIds: (listener: () => void, surface?: string): (() => void) => {
      if (surface === undefined) {
        idListeners.add(listener);

        return () => {
          idListeners.delete(listener);
        };
      }

      return subscribeKeyed(surfaceIdListeners, surface, listener);
    },
    subscribePeer: (
      peer: string,
      listener: () => void,
      surface?: string
    ): (() => void) => {
      if (surface === undefined) {
        return subscribeKeyed(peerListeners, peer, listener);
      }

      let bySurface = peerSurfaceListeners.get(peer);

      if (!bySurface) {
        bySurface = new Map();
        peerSurfaceListeners.set(peer, bySurface);
      }

      let set = bySurface.get(surface);

      if (!set) {
        set = new Set();
        bySurface.set(surface, set);
      }
      set.add(listener);

      return () => {
        set.delete(listener);
        if (set.size === 0) {
          bySurface.delete(surface);
          if (bySurface.size === 0) peerSurfaceListeners.delete(peer);
        }
      };
    },
    syncAll,
    syncPeer,
  };
};
