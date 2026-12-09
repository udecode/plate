/** Subsystem domain owning a recorded telemetry span. */
export type TelemetryDomain =
  | 'calc'
  | 'commit'
  | 'core'
  | 'memory'
  | 'outbox'
  | 'pagination'
  | 'salsa'
  | 'search'
  | 'sync';

/** Outcome recorded when a telemetry span completes. */
export type TelemetrySpanStatus = 'error' | 'ok';

/** Numeric operation IDs for zero-allocation hot-path span recording. */
export const TelemetryOp = Object.freeze({
  CalcFlush: 20,
  CalcInvalidate: 21,
  CommitApply: 2,
  CommitTransaction: 1,
  CoreProfile: 80,
  MemoryPressureChange: 72,
  MemoryReclaim: 70,
  OutboxAck: 61,
  OutboxClaim: 60,
  OutboxNack: 62,
  PaginationFull: 30,
  PaginationIncremental: 31,
  PaginationSnapshot: 32,
  SalsaCommitInvalidate: 12,
  SalsaRead: 10,
  SalsaRecompute: 11,
  SearchIndexSettle: 41,
  SearchQuery: 40,
  SearchReplace: 42,
  SyncOplogCompact: 52,
  SyncOplogExport: 53,
  SyncOplogFlush: 51,
  SyncSettle: 50,
} as const);

/** Numeric identifier union for all built-in `TelemetryOp` values. */
export type TelemetryOpId = (typeof TelemetryOp)[keyof typeof TelemetryOp];

const OP_METADATA: Readonly<
  Record<TelemetryOpId, Readonly<{ domain: TelemetryDomain; name: string }>>
> = Object.freeze({
  [TelemetryOp.CalcFlush]: Object.freeze({
    domain: 'calc',
    name: 'calc.flush',
  }),
  [TelemetryOp.CalcInvalidate]: Object.freeze({
    domain: 'calc',
    name: 'calc.invalidate',
  }),
  [TelemetryOp.CommitApply]: Object.freeze({
    domain: 'commit',
    name: 'commit.apply',
  }),
  [TelemetryOp.CommitTransaction]: Object.freeze({
    domain: 'commit',
    name: 'commit.transaction',
  }),
  [TelemetryOp.CoreProfile]: Object.freeze({
    domain: 'core',
    name: 'core.profile',
  }),
  [TelemetryOp.MemoryPressureChange]: Object.freeze({
    domain: 'memory',
    name: 'memory.pressure',
  }),
  [TelemetryOp.MemoryReclaim]: Object.freeze({
    domain: 'memory',
    name: 'memory.reclaim',
  }),
  [TelemetryOp.OutboxAck]: Object.freeze({
    domain: 'outbox',
    name: 'outbox.ack',
  }),
  [TelemetryOp.OutboxClaim]: Object.freeze({
    domain: 'outbox',
    name: 'outbox.claim',
  }),
  [TelemetryOp.OutboxNack]: Object.freeze({
    domain: 'outbox',
    name: 'outbox.nack',
  }),
  [TelemetryOp.PaginationFull]: Object.freeze({
    domain: 'pagination',
    name: 'pagination.full',
  }),
  [TelemetryOp.PaginationIncremental]: Object.freeze({
    domain: 'pagination',
    name: 'pagination.incremental',
  }),
  [TelemetryOp.PaginationSnapshot]: Object.freeze({
    domain: 'pagination',
    name: 'pagination.snapshot',
  }),
  [TelemetryOp.SalsaCommitInvalidate]: Object.freeze({
    domain: 'salsa',
    name: 'salsa.invalidate',
  }),
  [TelemetryOp.SalsaRead]: Object.freeze({
    domain: 'salsa',
    name: 'salsa.read',
  }),
  [TelemetryOp.SalsaRecompute]: Object.freeze({
    domain: 'salsa',
    name: 'salsa.recompute',
  }),
  [TelemetryOp.SearchIndexSettle]: Object.freeze({
    domain: 'search',
    name: 'search.settle',
  }),
  [TelemetryOp.SearchQuery]: Object.freeze({
    domain: 'search',
    name: 'search.query',
  }),
  [TelemetryOp.SearchReplace]: Object.freeze({
    domain: 'search',
    name: 'search.replace',
  }),
  [TelemetryOp.SyncOplogCompact]: Object.freeze({
    domain: 'sync',
    name: 'sync.oplog.compact',
  }),
  [TelemetryOp.SyncOplogExport]: Object.freeze({
    domain: 'sync',
    name: 'sync.oplog.export',
  }),
  [TelemetryOp.SyncOplogFlush]: Object.freeze({
    domain: 'sync',
    name: 'sync.oplog.flush',
  }),
  [TelemetryOp.SyncSettle]: Object.freeze({
    domain: 'sync',
    name: 'sync.settle',
  }),
});

/** Return the `TelemetryDomain` associated with a numeric `TelemetryOpId`. */
export const telemetryDomainOfOp = (op: TelemetryOpId): TelemetryDomain =>
  OP_METADATA[op]?.domain ?? 'core';

/** Return the canonical dot-delimited name for a numeric `TelemetryOpId`. */
export const telemetryOpName = (op: TelemetryOpId): string =>
  OP_METADATA[op]?.name ?? `op.${op}`;

/**
 * Curated public deterministic work counters backed by a fixed per-sink `Float64Array`.
 */
export const TELEMETRY_WORK_COUNTER_NAMES = Object.freeze([
  'allocatedNodes',
  'canonicalNodes',
  'copiedSlots',
  'walkedSlots',
  'wholeListPasses',
  'reconciles',
  'fallbacks',
  'readChildScans',
  'rootSnapshots',
  'selectorVisits',
  'subscriberVisits',
  'documentValues',
  'pluginDispatches',
  'lensCommitProjections',
  'recordLoads',
  'recordWrites',
  'salsaReads',
  'salsaRecomputes',
  'salsaEarlyCutoffs',
  'calcEvaluations',
  'calcCycles',
  'paginationBlocksSliced',
  'paginationCacheHits',
  'paginationCacheMisses',
  'searchBlocksScanned',
  'searchMatchesFound',
  'syncEntriesSettled',
  'outboxIntentsClaimed',
  'memoryEvictions',
  'memoryEvictedBytes',
] as const);

/** Name of any curated deterministic work counter tracked by a `TelemetrySink`. */
export type TelemetryWorkCounterName =
  (typeof TELEMETRY_WORK_COUNTER_NAMES)[number];

export const TELEMETRY_WORK_COUNTER_INDEX: Readonly<
  Record<TelemetryWorkCounterName, number>
> = Object.freeze(
  Object.fromEntries(
    TELEMETRY_WORK_COUNTER_NAMES.map((name, index) => [name, index])
  ) as Record<TelemetryWorkCounterName, number>
);

export const TELEMETRY_WORK_COUNTER_COUNT = TELEMETRY_WORK_COUNTER_NAMES.length;

/** Frozen mapping from every `TelemetryWorkCounterName` to its recorded count. */
export type TelemetryWorkSnapshot = Readonly<
  Record<TelemetryWorkCounterName, number>
>;

/** Materialized span emitted lazily from `TelemetrySink.snapshot()`. */
export type TelemetrySpanRecord = Readonly<{
  detail?: string;
  domain: TelemetryDomain;
  durationMs: number;
  endMs: number;
  op: TelemetryOpId;
  opName: string;
  parentSpanId: number;
  spanId: number;
  startMs: number;
  status: TelemetrySpanStatus;
  workCount: number;
}>;

/** Materialized telemetry snapshot returned by `TelemetrySink.snapshot()`. */
export type TelemetrySnapshot = Readonly<{
  capacity: number;
  droppedSpans: number;
  lastSpanId: number;
  retainedSpans: number;
  spans: readonly TelemetrySpanRecord[];
  totalSpans: number;
  work: TelemetryWorkSnapshot;
}>;

/** Configuration options for `createTelemetrySink`. */
export type CreateTelemetrySinkOptions = Readonly<{
  /** Power-of-two ring capacity in completed span slots (default `4096`). */
  capacity?: number;
  /** Optional deterministic clock returning ms (defaults to `performance.now` / `Date.now`). */
  clock?: () => number;
}>;

/**
 * Zero-allocation `TypedArray` ring-buffer sink for editor spans and deterministic work counts.
 */
export type TelemetrySink = Readonly<{
  readonly capacity: number;
  /** Increment a named work counter in O(1) with zero heap allocations. */
  countWork: (counter: TelemetryWorkCounterName, amount?: number) => void;
  readonly droppedSpans: number;
  /** Read current sink clock in milliseconds. */
  now: () => number;
  /** Materialize a frozen snapshot of all curated work counters. */
  readWork: () => TelemetryWorkSnapshot;
  /** Zero-allocation read of a single work counter. */
  readWorkCounter: (counter: TelemetryWorkCounterName) => number;
  /** Record one completed span directly into the pre-allocated TypedArray ring. */
  recordSpan: (
    op: TelemetryOpId,
    startMs: number,
    endMs: number,
    status?: TelemetrySpanStatus,
    workCount?: number,
    parentSpanId?: number
  ) => number;
  /** Clear retained spans and work counters while preserving monotonic `spanId`s. */
  reset: () => void;
  /** Materialize retained spans (optionally strictly newer than `sinceSpanId`) and work counters. */
  snapshot: (options?: Readonly<{ sinceSpanId?: number }>) => TelemetrySnapshot;
  readonly totalSpans: number;
}>;

/** Minimal structural OpenTelemetry span contract (zero `@opentelemetry/api` dependency). */
export type OtelSpanLike = Readonly<{
  end: (endTime?: number) => void;
  setStatus?: (status: Readonly<{ code: number; message?: string }>) => void;
}>;

/** Minimal structural OpenTelemetry tracer contract (zero `@opentelemetry/api` dependency). */
export type OtelTracerLike = Readonly<{
  startSpan: (
    name: string,
    options?: Readonly<{
      attributes?: Readonly<Record<string, boolean | number | string>>;
      startTime?: number;
    }>
  ) => OtelSpanLike;
}>;

/** Configuration options for `exportTelemetryToOtel`. */
export type ExportTelemetryToOtelOptions = Readonly<{
  /** Span name prefix (default `'editor'`). */
  namePrefix?: string;
  /** Export only spans with `spanId > sinceSpanId`. */
  sinceSpanId?: number;
  /** Optional epoch offset in ms added to relative clock timestamps. */
  timeOriginMs?: number;
}>;

/** Cursor and count summary returned by `exportTelemetryToOtel`. */
export type ExportTelemetryToOtelResult = Readonly<{
  exported: number;
  lastSpanId: number;
}>;

/** W3C Compute Pressure aligned memory pressure levels. */
export type MemoryPressureState = 'critical' | 'fair' | 'nominal' | 'serious';

/**
 * Eviction priority tier:
 * - `0`: ephemeral / cheap to recompute (evicted first)
 * - `1`: derived caches / hydrated views
 * - `2`: heavy idle state such as clean workspace editors (evicted last)
 */
export type MemoryTier = 0 | 1 | 2;

/** Pressure state and trigger reason passed to `MemoryPool.evictBytes`. */
export type MemoryPoolEvictionContext = Readonly<{
  pressure: MemoryPressureState;
  reason: 'budget' | 'external-pressure' | 'manual';
}>;

/** Participant cache registered with a `MemoryPressureGovernor`. */
export type MemoryPool = Readonly<{
  /** Evict up to `targetBytes` of unpinned entries; return actual net bytes freed. */
  evictBytes: (targetBytes: number, ctx: MemoryPoolEvictionContext) => number;
  readonly id: string;
  /** Currently non-evictable bytes (dirty, retained, subscribed, or active-viewport). */
  pinnedBytes?: () => number;
  readonly tier: MemoryTier;
  /** Total currently held bytes (evictable + pinned). */
  usedBytes: () => number;
}>;

/** Per-pool memory accounting entry inside `MemoryGovernorSnapshot`. */
export type MemoryGovernorPoolSnapshot = Readonly<{
  evictableBytes: number;
  id: string;
  pinnedBytes: number;
  tier: MemoryTier;
  usedBytes: number;
}>;

/** Aggregate memory usage, pressure, and pool breakdown from `MemoryPressureGovernor.snapshot()`. */
export type MemoryGovernorSnapshot = Readonly<{
  evictableBytes: number;
  externalPressure: MemoryPressureState;
  maxBytes: number;
  pinnedBytes: number;
  pools: readonly MemoryGovernorPoolSnapshot[];
  pressure: MemoryPressureState;
  totalEvictedBytes: number;
  totalReclaims: number;
  usedBytes: number;
}>;

/** Configuration options for `createMemoryPressureGovernor`. */
export type CreateMemoryGovernorOptions = Readonly<{
  /** Target total RAM ceiling in bytes across all governed pools. */
  maxBytes: number;
  /** Utilization ratios for fair / serious / critical (default `0.6 / 0.8 / 0.95`). */
  pressureThresholds?: Readonly<{
    critical: number;
    fair: number;
    serious: number;
  }>;
  /** Optional sink receiving memory reclaim and pressure telemetry. */
  telemetry?: TelemetrySink;
}>;

/** Tiered byte-weighted memory pressure coordinator across editor caches. */
export type MemoryPressureGovernor = Readonly<{
  /** Schedule a coalesced microtask reclaim check (safe to call inside hot mutations). */
  markDirty: () => void;
  readonly maxBytes: number;
  readonly pressure: MemoryPressureState;
  /**
   * Reclaim bytes strictly in tier order (`0 -> 1 -> 2`), respecting all hard pins.
   * When `targetBytes` is omitted, reclaims down to the effective budget for current pressure.
   */
  reclaim: (
    targetBytes?: number,
    reason?: MemoryPoolEvictionContext['reason']
  ) => number;
  /** Register a stateful cache pool; returns an identity-guarded unregister function. */
  registerPool: (pool: MemoryPool) => () => void;
  /** Apply an external pressure level (e.g. W3C Compute Pressure) and reclaim safely. */
  setExternalPressure: (state: MemoryPressureState) => number;
  /** Read a frozen point-in-time accounting snapshot across all pools. */
  snapshot: () => MemoryGovernorSnapshot;
}>;
