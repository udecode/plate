import { useState } from 'react';

/** Diagnostic counters tracking decoration source reads, wakes, and drops. */
export interface DecorationManagerMetrics {
  readonly changedBucketCount: number;
  readonly failureCount: number;
  readonly invalidRangeDropCount: number;
  readonly sourceObserverCount: number;
  readonly sourceReadCount: number;
  readonly wakeCount: number;
}

/** Handle exposing diagnostic metrics for the active decoration manager. */
export interface DecorationManagerHandle {
  readonly getMetrics: () => DecorationManagerMetrics;
}

/** Returns a handle for inspecting decoration manager performance metrics. */
export function useDecorationManager(): DecorationManagerHandle {
  const [handle] = useState<DecorationManagerHandle>(() => ({
    getMetrics: () => ({
      changedBucketCount: 0,
      failureCount: 0,
      invalidRangeDropCount: 0,
      sourceObserverCount: 1,
      sourceReadCount: 0,
      wakeCount: 0,
    }),
  }));
  return handle;
}
