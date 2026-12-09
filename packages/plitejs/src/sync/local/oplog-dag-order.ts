import {
  compareOpId,
  formatOpId,
  type Frontiers,
  frontiersEqual,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorContains,
  versionVectorGet,
} from './coordinates';
import type { OplogEntry } from './oplog-format';
import { compareCanonicalEntries } from './oplog-helpers';
import type { OplogIngestState } from './oplog-types';

export const createOplogDagOrder = (state: OplogIngestState) => {
  const isDepSatisfied = (dep: OpId): boolean => {
    const key = formatOpId(dep);

    if (state.readyEntries.has(key)) return true;
    if (
      state.shallowRootState !== null &&
      state.shallowRootState.some((rootId) => compareOpId(rootId, dep) === 0)
    ) {
      return true;
    }

    return false;
  };

  const isEntryIncompatibleWithShallowRoot = (
    entry: OplogEntry,
    pool: ReadonlyMap<string, OplogEntry>,
    activeShallowRoot: Frontiers | null,
    activeShallowVv: VersionVector
  ): boolean => {
    if (activeShallowRoot === null || activeShallowRoot.length === 0) {
      return false;
    }
    if (entry.deps.length === 0) {
      return true;
    }

    const rootKeys = new Set(activeShallowRoot.map(formatOpId));
    let touchesRootDirectly = false;

    for (const dep of entry.deps) {
      const depKey = formatOpId(dep);

      if (pool.has(depKey)) continue;
      if (rootKeys.has(depKey)) {
        touchesRootDirectly = true;
        continue;
      }
      if (versionVectorContains(activeShallowVv, dep)) {
        return true;
      }
    }

    if (touchesRootDirectly && activeShallowRoot.length > 1) {
      const depKeys = new Set(entry.deps.map(formatOpId));
      const coversAllRootTips = [...rootKeys].every((rk) => depKeys.has(rk));

      if (!coversAllRootTips) {
        return true;
      }
    }

    return false;
  };

  const topologicalOrder = (
    subset: ReadonlyMap<string, OplogEntry>
  ): OplogEntry[] => {
    const inDegree = new Map<string, number>();
    const children = new Map<string, string[]>();

    for (const [key, entry] of subset) {
      let deg = 0;

      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (subset.has(depKey)) {
          deg += 1;
          const list = children.get(depKey);

          if (list) list.push(key);
          else children.set(depKey, [key]);
        }
      }
      inDegree.set(key, deg);
    }

    const available: OplogEntry[] = [];

    for (const [key, deg] of inDegree) {
      if (deg === 0) {
        const entry = subset.get(key);

        if (entry) available.push(entry);
      }
    }

    const ordered: OplogEntry[] = [];

    while (available.length > 0) {
      available.sort(compareCanonicalEntries);
      const next = available.shift();

      if (!next) break;
      const nextKey = formatOpId(next.id);

      ordered.push(next);

      for (const childKey of children.get(nextKey) ?? []) {
        const nextDeg = (inDegree.get(childKey) ?? 1) - 1;

        inDegree.set(childKey, nextDeg);
        if (nextDeg === 0) {
          const childEntry = subset.get(childKey);

          if (childEntry) available.push(childEntry);
        }
      }
    }

    return ordered;
  };

  const collectAncestors = (
    entryKeys: readonly string[],
    pool: ReadonlyMap<string, OplogEntry>
  ): Map<string, OplogEntry> => {
    const result = new Map<string, OplogEntry>();
    const stack = [...entryKeys];

    while (stack.length > 0) {
      const key = stack.pop();

      if (key === undefined) break;

      if (result.has(key)) continue;
      const entry = pool.get(key);

      if (!entry) continue;
      result.set(key, entry);
      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (!result.has(depKey) && pool.has(depKey)) {
          stack.push(depKey);
        }
      }
    }

    return result;
  };

  const computeFrontiersToVv = (frontiers: Frontiers): VersionVector | null => {
    const normalized = normalizeFrontiers(frontiers);

    if (normalized.length === 0) {
      return state.shallowRootState === null ? Object.freeze({}) : null;
    }
    if (
      state.shallowRootState !== null &&
      frontiersEqual(normalized, state.shallowRootState)
    ) {
      return state.shallowBaseVvState;
    }

    for (const tip of normalized) {
      const key = formatOpId(tip);

      if (
        !state.readyEntries.has(key) &&
        (state.shallowRootState === null ||
          !state.shallowRootState.some(
            (rootId) => compareOpId(rootId, tip) === 0
          ))
      ) {
        return null;
      }
    }

    const anc = collectAncestors(
      normalized.map(formatOpId),
      state.readyEntries
    );
    const countersByPeer = new Map<PeerId, Set<number>>();

    for (const entry of anc.values()) {
      let set = countersByPeer.get(entry.id.peer);

      if (!set) {
        set = new Set();
        countersByPeer.set(entry.id.peer, set);
      }
      set.add(entry.id.counter);
    }

    const vv: Record<string, number> = {};

    for (const key of Object.keys(state.shallowBaseVvState)) {
      const peer = parsePeerId(key);

      if (peer) vv[peer] = versionVectorGet(state.shallowBaseVvState, peer);
    }
    for (const [peer, set] of countersByPeer) {
      let cursor = Object.hasOwn(vv, peer) ? vv[peer] : 0;

      while (set.has(cursor + 1)) cursor += 1;
      if (cursor >= 1) vv[peer] = cursor;
    }

    return normalizeVersionVector(vv);
  };

  return {
    collectAncestors,
    computeFrontiersToVv,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    topologicalOrder,
  };
};
