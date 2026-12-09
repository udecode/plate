import type { DocSummary } from '../../types';
import type { IntervalQueryMode, QueryRecordRow } from '../types';
import type { IvmWorkCounter } from './btree';
import { createIntervalIndex, type IntervalIndex } from './interval-tree';
import {
  encodeSourceKey,
  type LiveSourceKey,
  type NormalizedLiveQueryPlan,
  type NormalizedSourceRef,
} from './plan-normalize';
import {
  encodeCompoundKey,
  readDocSummaryField,
  readRecordRowField,
} from './values';
import type { ZSetDelta } from './zset';

const MAX_WARM_LINGER_INTERVAL_INDEXES = 4;

type HostSourceRow = DocSummary | QueryRecordRow;

interface SharedIntervalIndexEntry {
  endField: string | undefined;
  hydratedGen: number | null;
  index: IntervalIndex<HostSourceRow>;
  key: string;
  lingering: boolean;
  refCount: number;
  sourceKey: LiveSourceKey;
  sourceKind: 'docs' | 'records';
  startField: string;
}

export const getSharedIntervalIndexKey = (
  plan: NormalizedLiveQueryPlan
): string | null => {
  if (
    plan.interval === undefined ||
    plan.joins.length > 0 ||
    plan.schedule !== undefined
  ) {
    return null;
  }
  const baseSourceKey = encodeSourceKey(
    plan.from.kind === 'docs'
      ? { kind: 'docs' }
      : { kind: 'records', recordSet: plan.from.recordSet }
  );

  return encodeCompoundKey([
    baseSourceKey,
    plan.interval.startField,
    plan.interval.endField ?? null,
  ]);
};

interface SharedIntervalIndexRegistryOptions {
  acquireSource: (ref: NormalizedSourceRef) => void;
  getSourceSnapshotDelta: (
    sourceKey: LiveSourceKey
  ) => ZSetDelta<HostSourceRow> | undefined;
  isHostClosed: () => boolean;
  releaseSource: (key: LiveSourceKey) => void;
}

interface SharedIntervalIndexRegistry {
  acquire: (
    key: string,
    sourceRef: NormalizedSourceRef,
    startField: string,
    endField: string | undefined
  ) => void;
  clearAll: () => void;
  evictWarmLinger: () => void;
  queryInitialOverlapDelta: (
    key: string,
    snapshotGen: number,
    rangeStart: number | string,
    rangeEnd: number | string,
    mode: IntervalQueryMode,
    counter?: IvmWorkCounter
  ) => Readonly<{
    delta: ZSetDelta<HostSourceRow>;
    sourceKey: LiveSourceKey;
  }> | null;
  release: (key: string) => void;
  resetAll: () => void;
  syncWithDeltas: (
    deltasBySource: ReadonlyMap<LiveSourceKey, ZSetDelta<HostSourceRow>>,
    nextGen: number
  ) => void;
}

/** Refcounted registry of shared AVL interval indexes with a bounded warm-linger cache. */
export const createSharedIntervalIndexRegistry = (
  options: SharedIntervalIndexRegistryOptions
): SharedIntervalIndexRegistry => {
  const intervalIndexes = new Map<string, SharedIntervalIndexEntry>();
  const warmLingerQueue: string[] = [];

  const removeFromWarmLingerQueue = (key: string): void => {
    const idx = warmLingerQueue.indexOf(key);

    if (idx !== -1) {
      warmLingerQueue.splice(idx, 1);
    }
  };

  const destroyIntervalIndex = (entry: SharedIntervalIndexEntry): void => {
    removeFromWarmLingerQueue(entry.key);
    entry.index.clear();
    intervalIndexes.delete(entry.key);
    options.releaseSource(entry.sourceKey);
  };

  const ensureHydrated = (
    intervalEntry: SharedIntervalIndexEntry,
    snapshotGen: number
  ): void => {
    if (intervalEntry.hydratedGen === snapshotGen) return;
    const snapshotDelta = options.getSourceSnapshotDelta(
      intervalEntry.sourceKey
    );

    if (snapshotDelta === undefined) return;
    intervalEntry.index.clear();
    intervalEntry.index.applyDelta(snapshotDelta);
    intervalEntry.hydratedGen = snapshotGen;
  };

  return {
    acquire: (key, sourceRef, startField, endField) => {
      const existing = intervalIndexes.get(key);

      if (existing !== undefined) {
        if (existing.lingering) {
          existing.lingering = false;
          removeFromWarmLingerQueue(key);
        }
        existing.refCount += 1;

        return;
      }

      const sourceKey = encodeSourceKey(sourceRef);

      // Hold a dedicated ref on the underlying source table while this index exists (including warm-linger).
      options.acquireSource(sourceRef);
      const readField =
        sourceRef.kind === 'docs'
          ? (row: HostSourceRow, field: string) =>
              readDocSummaryField(row as DocSummary, field)
          : (row: HostSourceRow, field: string) =>
              readRecordRowField(row as QueryRecordRow, field);

      const created: SharedIntervalIndexEntry = {
        endField,
        hydratedGen: null,
        index: createIntervalIndex<HostSourceRow>(
          (row) => readField(row, startField),
          endField !== undefined ? (row) => readField(row, endField) : undefined
        ),
        key,
        lingering: false,
        refCount: 1,
        sourceKey,
        sourceKind: sourceRef.kind,
        startField,
      };

      intervalIndexes.set(key, created);
    },

    clearAll: () => {
      for (const ivEntry of intervalIndexes.values()) {
        ivEntry.index.clear();
      }
      intervalIndexes.clear();
      warmLingerQueue.length = 0;
    },

    evictWarmLinger: () => {
      for (const key of [...warmLingerQueue]) {
        const entry = intervalIndexes.get(key);

        if (entry !== undefined && entry.refCount <= 0) {
          destroyIntervalIndex(entry);
        }
      }
      warmLingerQueue.length = 0;
    },

    queryInitialOverlapDelta: (
      key,
      snapshotGen,
      rangeStart,
      rangeEnd,
      mode,
      counter
    ) => {
      const ivEntry = intervalIndexes.get(key);

      if (ivEntry === undefined) return null;
      ensureHydrated(ivEntry, snapshotGen);

      return {
        delta: ivEntry.index.queryOverlapDelta(
          rangeStart,
          rangeEnd,
          mode,
          counter
        ),
        sourceKey: ivEntry.sourceKey,
      };
    },

    release: (key) => {
      const entry = intervalIndexes.get(key);

      if (entry === undefined) return;
      entry.refCount -= 1;
      if (entry.refCount > 0) return;

      // Move into bounded warm-linger cache if hydrated; otherwise destroy immediately.
      if (entry.hydratedGen === null || options.isHostClosed()) {
        destroyIntervalIndex(entry);

        return;
      }
      entry.lingering = true;
      warmLingerQueue.push(key);
      while (warmLingerQueue.length > MAX_WARM_LINGER_INTERVAL_INDEXES) {
        const oldestKey = warmLingerQueue.shift();

        if (oldestKey === undefined) break;
        const oldest = intervalIndexes.get(oldestKey);

        if (oldest !== undefined && oldest.refCount <= 0) {
          oldest.index.clear();
          intervalIndexes.delete(oldestKey);
          options.releaseSource(oldest.sourceKey);
        }
      }
    },

    resetAll: () => {
      for (const ivEntry of intervalIndexes.values()) {
        ivEntry.index.clear();
        ivEntry.hydratedGen = null;
      }
    },

    syncWithDeltas: (deltasBySource, nextGen) => {
      for (const ivEntry of intervalIndexes.values()) {
        if (ivEntry.hydratedGen === null || nextGen <= ivEntry.hydratedGen) {
          continue;
        }
        const delta = deltasBySource.get(ivEntry.sourceKey);

        if (delta !== undefined && delta.length > 0) {
          ivEntry.index.applyDelta(delta);
        }
        ivEntry.hydratedGen = nextGen;
      }
    },
  };
};
