import {
  type CreateTelemetrySinkOptions,
  TELEMETRY_WORK_COUNTER_COUNT,
  TELEMETRY_WORK_COUNTER_INDEX,
  TELEMETRY_WORK_COUNTER_NAMES,
  telemetryDomainOfOp,
  TelemetryOp,
  type TelemetryOpId,
  telemetryOpName,
  type TelemetrySink,
  type TelemetrySnapshot,
  type TelemetrySpanRecord,
  type TelemetrySpanStatus,
  type TelemetryWorkCounterName,
  type TelemetryWorkSnapshot,
} from './types';

/** Default power-of-two span capacity for `createTelemetrySink`. */
export const DEFAULT_TELEMETRY_CAPACITY = 4096;

/** Maximum allowed power-of-two span capacity for `createTelemetrySink`. */
export const MAX_TELEMETRY_CAPACITY = 1_048_576;
const MAX_SYNC_SPAN_DEPTH = 64;
const MAX_PROFILE_DETAIL_LABELS = 2048;
const OVERFLOW_DETAIL_ID = 0xff_ff_ff_ff;
const OVERFLOW_DETAIL_LABEL = '<overflow>';

const defaultClock = (): number =>
  typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now();

// Shared bounded detail-label table for core/profile spans (allocated once per distinct static id).
const detailIdByLabel = new Map<string, number>();
const detailLabelById: string[] = [''];

export const internCoreProfileDetailId = (label: string): number => {
  const existing = detailIdByLabel.get(label);

  if (existing !== undefined) return existing;
  if (detailLabelById.length > MAX_PROFILE_DETAIL_LABELS) {
    return OVERFLOW_DETAIL_ID;
  }
  const id = detailLabelById.length;

  detailLabelById.push(label);
  detailIdByLabel.set(label, id);

  return id;
};

const resolveDetailLabel = (detailId: number): string | undefined => {
  if (detailId === 0) return undefined;
  if (detailId === OVERFLOW_DETAIL_ID) return OVERFLOW_DETAIL_LABEL;

  return detailLabelById[detailId];
};

/** Internal hot-path interface implemented by sinks created via `createTelemetrySink`. */
export type InternalTelemetrySink = TelemetrySink &
  Readonly<{
    countWorkByIndex: (counterIndex: number, amount?: number) => void;
    enterSyncSpan: () => number;
    exitSyncSpan: (
      spanId: number,
      op: TelemetryOpId,
      startMs: number,
      statusByte: 0 | 1,
      workCount: number,
      detailId: number
    ) => void;
    recordSpanFast: (
      op: TelemetryOpId,
      startMs: number,
      endMs: number,
      statusByte: 0 | 1,
      workCount: number,
      parentSpanId: number,
      detailId: number
    ) => number;
  }>;

const INTERNAL_SINKS = new WeakMap<TelemetrySink, InternalTelemetrySink>();

export const toInternalTelemetrySink = (
  sink: TelemetrySink | null | undefined
): InternalTelemetrySink | null => {
  if (!sink) return null;

  return INTERNAL_SINKS.get(sink) ?? null;
};

const isThenable = (value: unknown): boolean =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as { then?: unknown }).then === 'function';

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

/**
 * Create a pre-allocated Structure-of-Arrays `TypedArray` ring-buffer `TelemetrySink`.
 * Spans are written strictly on completion so cursor reads never see half-written entries
 * and ring wrap never corrupts open outer spans.
 */
export const createTelemetrySink = (
  options: CreateTelemetrySinkOptions = {}
): TelemetrySink => {
  const capacity = options.capacity ?? DEFAULT_TELEMETRY_CAPACITY;

  if (
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > MAX_TELEMETRY_CAPACITY ||
    !isPowerOfTwo(capacity)
  ) {
    throw new RangeError(
      `TelemetrySink capacity must be a power-of-two integer in [1, ${MAX_TELEMETRY_CAPACITY}]; received ${String(capacity)}.`
    );
  }

  const clock = options.clock ?? defaultClock;
  const mask = capacity - 1;

  // Pre-allocated SoA ring buffers (zero object allocation on hot path).
  const spanIds = new Float64Array(capacity);
  const parentSpanIds = new Float64Array(capacity);
  const startTimes = new Float64Array(capacity);
  const endTimes = new Float64Array(capacity);
  const ops = new Uint16Array(capacity);
  const statuses = new Uint8Array(capacity);
  const workCounts = new Float64Array(capacity);
  const detailIds = new Uint32Array(capacity);

  // Per-sink curated work counters (zero object allocation on increment).
  const workCounters = new Float64Array(TELEMETRY_WORK_COUNTER_COUNT);

  // Synchronous-only nesting stack (never touched by async spans).
  const syncParentStack = new Float64Array(MAX_SYNC_SPAN_DEPTH);
  let syncDepth = 0;
  let syncOverflowDepth = 0;

  // Monotonic spanId survives reset() so existing cursors never alias new spans.
  let nextSpanId = 1;
  let resetMinSpanId = 1;
  let writeCursor = 0;
  let retainedCount = 0;
  let totalSpans = 0;
  let droppedSpans = 0;

  const safeNow = (): number => {
    try {
      const value = clock();

      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  };

  const allocateSpanId = (): number => {
    if (nextSpanId >= Number.MAX_SAFE_INTEGER) {
      return 0;
    }
    const id = nextSpanId;

    nextSpanId += 1;

    return id;
  };

  const writeCompletedSpan = (
    spanId: number,
    parentSpanId: number,
    op: TelemetryOpId,
    startMs: number,
    endMs: number,
    statusByte: 0 | 1,
    workCount: number,
    detailId: number
  ): number => {
    if (spanId === 0) {
      droppedSpans += 1;
      return 0;
    }

    const slot = writeCursor & mask;

    writeCursor += 1;
    totalSpans += 1;
    if (retainedCount < capacity) {
      retainedCount += 1;
    } else {
      droppedSpans += 1;
    }

    spanIds[slot] = spanId;
    parentSpanIds[slot] = parentSpanId;
    startTimes[slot] = startMs;
    endTimes[slot] = endMs;
    ops[slot] = op;
    statuses[slot] = statusByte;
    workCounts[slot] = workCount;
    detailIds[slot] = detailId;

    return spanId;
  };

  const enterSyncSpan = (): number => {
    const id = allocateSpanId();

    if (syncDepth < MAX_SYNC_SPAN_DEPTH) {
      syncParentStack[syncDepth] = id;
      syncDepth += 1;
    } else {
      syncOverflowDepth += 1;
    }

    return id;
  };

  const exitSyncSpan = (
    spanId: number,
    op: TelemetryOpId,
    startMs: number,
    statusByte: 0 | 1,
    workCount: number,
    detailId: number
  ): void => {
    let parentSpanId = 0;

    if (syncOverflowDepth > 0) {
      syncOverflowDepth -= 1;
      parentSpanId = syncDepth > 0 ? syncParentStack[syncDepth - 1] : 0;
    } else if (syncDepth > 0) {
      syncDepth -= 1;
      parentSpanId = syncDepth > 0 ? syncParentStack[syncDepth - 1] : 0;
    }

    // Drop spans opened before reset() so they never trail behind a post-reset cursor.
    if (spanId < resetMinSpanId) {
      return;
    }

    if (parentSpanId < resetMinSpanId) {
      parentSpanId = 0;
    }

    const endMs = safeNow();

    writeCompletedSpan(
      spanId,
      parentSpanId,
      op,
      startMs,
      endMs,
      statusByte,
      workCount,
      detailId
    );
  };

  const recordSpanFast = (
    op: TelemetryOpId,
    startMs: number,
    endMs: number,
    statusByte: 0 | 1,
    workCount: number,
    parentSpanId: number,
    detailId: number
  ): number => {
    const id = allocateSpanId();

    return writeCompletedSpan(
      id,
      parentSpanId,
      op,
      startMs,
      endMs,
      statusByte,
      workCount,
      detailId
    );
  };

  const countWorkByIndex = (counterIndex: number, amount = 1): void => {
    if (
      counterIndex >= 0 &&
      counterIndex < TELEMETRY_WORK_COUNTER_COUNT &&
      Number.isFinite(amount)
    ) {
      workCounters[counterIndex] += amount;
    }
  };

  const countWork = (counter: TelemetryWorkCounterName, amount = 1): void => {
    const idx = TELEMETRY_WORK_COUNTER_INDEX[counter];

    if (idx !== undefined && Number.isFinite(amount)) {
      workCounters[idx] += amount;
    }
  };

  const readWorkCounter = (counter: TelemetryWorkCounterName): number => {
    const idx = TELEMETRY_WORK_COUNTER_INDEX[counter];

    return idx === undefined ? 0 : workCounters[idx];
  };

  const readWork = (): TelemetryWorkSnapshot => {
    const result: Record<string, number> = {};

    for (let i = 0; i < TELEMETRY_WORK_COUNTER_COUNT; i += 1) {
      result[TELEMETRY_WORK_COUNTER_NAMES[i]] = workCounters[i];
    }

    return Object.freeze(result);
  };

  const recordSpan = (
    op: TelemetryOpId,
    startMs: number,
    endMs: number,
    status: TelemetrySpanStatus = 'ok',
    workCount = 0,
    parentSpanId = 0
  ): number =>
    recordSpanFast(
      op,
      startMs,
      endMs,
      status === 'error' ? 1 : 0,
      workCount,
      parentSpanId,
      0
    );

  const reset = (): void => {
    resetMinSpanId = nextSpanId;
    writeCursor = 0;
    retainedCount = 0;
    totalSpans = 0;
    droppedSpans = 0;
    workCounters.fill(0);
    // Do NOT reset nextSpanId so existing cursor readers never confuse old and new spans.
  };

  const snapshot = (
    snapOptions?: Readonly<{ sinceSpanId?: number }>
  ): TelemetrySnapshot => {
    const sinceSpanId = snapOptions?.sinceSpanId ?? 0;
    const out: TelemetrySpanRecord[] = [];
    const oldestCursor = writeCursor - retainedCount;
    let lastSpanId = sinceSpanId;
    // Hold back spans at or above the oldest still-open post-reset sync span so
    // cursor readers never jump past an outer span that has not completed yet.
    let minOpenSpanId = Number.POSITIVE_INFINITY;

    for (let i = 0; i < syncDepth; i += 1) {
      const openId = syncParentStack[i];

      if (openId >= resetMinSpanId) {
        minOpenSpanId = openId;
        break;
      }
    }

    for (let i = 0; i < retainedCount; i += 1) {
      const slot = (oldestCursor + i) & mask;
      const spanId = spanIds[slot];

      if (spanId <= sinceSpanId || spanId >= minOpenSpanId) continue;
      const op = ops[slot] as TelemetryOpId;
      const start = startTimes[slot];
      const end = endTimes[slot];
      const detail = resolveDetailLabel(detailIds[slot]);

      if (spanId > lastSpanId) {
        lastSpanId = spanId;
      }

      out.push(
        Object.freeze({
          ...(detail === undefined ? {} : { detail }),
          domain: telemetryDomainOfOp(op),
          durationMs: Math.max(0, end - start),
          endMs: end,
          op,
          opName: telemetryOpName(op),
          parentSpanId: parentSpanIds[slot],
          spanId,
          startMs: start,
          status: statuses[slot] === 1 ? 'error' : 'ok',
          workCount: workCounts[slot],
        })
      );
    }

    return Object.freeze({
      capacity,
      droppedSpans,
      lastSpanId,
      retainedSpans: retainedCount,
      spans: Object.freeze(out),
      totalSpans,
      work: readWork(),
    });
  };

  const publicSink: TelemetrySink = Object.freeze({
    capacity,
    countWork,
    get droppedSpans() {
      return droppedSpans;
    },
    now: safeNow,
    readWork,
    readWorkCounter,
    recordSpan,
    reset,
    snapshot,
    get totalSpans() {
      return totalSpans;
    },
  });

  const internalSink: InternalTelemetrySink = Object.freeze({
    ...publicSink,
    countWorkByIndex,
    enterSyncSpan,
    exitSyncSpan,
    recordSpanFast,
  });

  INTERNAL_SINKS.set(publicSink, internalSink);

  return publicSink;
};

// --- Active-sink synchronous scope routing ---

let ambientSink: InternalTelemetrySink | null = null;
let activeSink: InternalTelemetrySink | null = null;
let attachedSinkCount = 0;
let suppressedDepth = 0;

export const getActiveTelemetrySink = (): InternalTelemetrySink | null =>
  suppressedDepth > 0 ? null : activeSink;

export const isTelemetryActive = (): boolean =>
  suppressedDepth === 0 && activeSink !== null;

/** Fast gate: false when no ambient, active, or attached telemetry sink exists. */
export const isAnyTelemetryActive = (): boolean =>
  ambientSink !== null || activeSink !== null || attachedSinkCount > 0;

/** Used by `withoutCountingWork` so suppressed internal rebuilds never bill `activeSink`. */
export const pushTelemetrySuppression = (): void => {
  suppressedDepth += 1;
};

export const popTelemetrySuppression = (): void => {
  if (suppressedDepth > 0) {
    suppressedDepth -= 1;
  }
};

const ACTIVE_TELEMETRY_COUNTER = Symbol.for(
  'editor.activeTelemetryWorkCounter'
);

/**
 * Execute a synchronous callback with `sink` bound as the ambient telemetry sink.
 * Throws `TypeError` if `fn` returns a Promise/thenable because ambient scope routing is synchronous-only.
 */
export const withTelemetry = <T>(sink: TelemetrySink, fn: () => T): T => {
  const internal = toInternalTelemetrySink(sink);

  if (!internal) {
    throw new TypeError(
      'withTelemetry requires a TelemetrySink created by createTelemetrySink().'
    );
  }

  const prevAmbient = ambientSink;
  const prevActive = activeSink;
  const g = globalThis as {
    [ACTIVE_TELEMETRY_COUNTER]?: (index: number, amount?: number) => void;
  };
  const prevCounter = g[ACTIVE_TELEMETRY_COUNTER];

  ambientSink = internal;
  activeSink = internal;
  g[ACTIVE_TELEMETRY_COUNTER] = (index, amount = 1) => {
    internal.countWorkByIndex(index, amount);
  };

  try {
    const result = fn();

    if (isThenable(result)) {
      throw new TypeError(
        'withTelemetry is synchronous-only; attachTelemetry(host, sink) tracks async host operations.'
      );
    }

    return result;
  } finally {
    ambientSink = prevAmbient;
    activeSink = prevActive;
    g[ACTIVE_TELEMETRY_COUNTER] = prevCounter;
  }
};

/**
 * Run a synchronous instrumented operation on a resolved host sink (or `null` for an unattached host).
 * Always masks outer host sinks and unwinds cleanly on throw.
 */
export const runTelemetrySyncSpan = <T>(
  hostSink: InternalTelemetrySink | null,
  op: TelemetryOpId,
  fn: () => T,
  detailId = 0,
  workCount = 0
): T => {
  const effective = suppressedDepth > 0 ? null : (hostSink ?? ambientSink);
  const prev = activeSink;

  activeSink = effective;

  if (effective === null) {
    try {
      return fn();
    } finally {
      activeSink = prev;
    }
  }

  const spanId = effective.enterSyncSpan();
  const startMs = effective.now();
  let statusByte: 0 | 1 = 0;

  try {
    return fn();
  } catch (error) {
    statusByte = 1;
    throw error;
  } finally {
    effective.exitSyncSpan(
      spanId,
      op,
      startMs,
      statusByte,
      workCount,
      detailId
    );
    activeSink = prev;
  }
};

/**
 * Like `runTelemetrySyncSpan`, but derives the span's `workCount` from the callback's return value
 * so callers record actual work performed (for example `blocksVisited`) instead of an upfront guess.
 */
export const runTelemetrySyncSpanWithWork = <T>(
  hostSink: InternalTelemetrySink | null,
  op: TelemetryOpId,
  fn: () => T,
  workOf: (result: T) => number,
  detailId = 0
): T => {
  const effective = suppressedDepth > 0 ? null : (hostSink ?? ambientSink);
  const prev = activeSink;

  activeSink = effective;

  if (effective === null) {
    try {
      return fn();
    } finally {
      activeSink = prev;
    }
  }

  const spanId = effective.enterSyncSpan();
  const startMs = effective.now();
  let statusByte: 0 | 1 = 0;
  let workCount = 0;

  try {
    const result = fn();

    workCount = workOf(result);

    return result;
  } catch (error) {
    statusByte = 1;
    throw error;
  } finally {
    effective.exitSyncSpan(
      spanId,
      op,
      startMs,
      statusByte,
      workCount,
      detailId
    );
    activeSink = prev;
  }
};

/**
 * Mask any outer host sink to `host`'s attached sink (or `ambientSink` if unattached)
 * for synchronous read entrypoints so cross-editor reads inside listeners never bill the caller.
 */
export const runWithTelemetryHostScope = <T>(host: object, fn: () => T): T => {
  if (suppressedDepth > 0 || (activeSink === null && ambientSink === null)) {
    return fn();
  }
  const prev = activeSink;

  activeSink = getAttachedTelemetrySink(host) ?? ambientSink;
  try {
    return fn();
  } finally {
    activeSink = prev;
  }
};

// --- Canonical Host Registry ---

export type TelemetryHostBinding = Readonly<{
  onSinkChange?: (sink: InternalTelemetrySink | null) => void;
  resolveOwner?: () => object;
}>;

const HOST_BINDINGS = new WeakMap<object, TelemetryHostBinding>();
const ATTACHED_SINKS = new WeakMap<object, InternalTelemetrySink>();

/** Register an editor runtime object as an attachable telemetry host (called at construction). */
export const registerTelemetryHost = (
  host: object,
  binding: TelemetryHostBinding = {}
): void => {
  HOST_BINDINGS.set(host, binding);
};

const EDITOR_RUNTIME_SLOT = Symbol.for('editor.runtimeSlot');
const EDITOR_KERNEL_SLOT = Symbol.for('editor.kernelSlot');
const TX_HAS_TELEMETRY = 1 << 16;

type KernelTelemetryTarget = {
  hookMask: number;
  telemetry: {
    countWork?: (counterIndex: number, amount?: number) => void;
    enabled: boolean;
    withCommitSpan?: <T>(fn: () => T) => T;
  } | null;
};

const syncKernelTelemetrySlot = (
  owner: object,
  sink: InternalTelemetrySink | null
): void => {
  const kernel = (owner as { [EDITOR_KERNEL_SLOT]?: KernelTelemetryTarget })[
    EDITOR_KERNEL_SLOT
  ];

  if (!kernel) return;
  if (sink) {
    kernel.telemetry = {
      countWork: (counterIndex, amount = 1) => {
        if (suppressedDepth === 0) {
          sink.countWorkByIndex(counterIndex, amount);
        }
      },
      enabled: true,
      withCommitSpan: <T>(fn: () => T): T =>
        runTelemetrySyncSpan(sink, TelemetryOp.CommitTransaction, fn),
    };
    kernel.hookMask |= TX_HAS_TELEMETRY;
  } else {
    kernel.telemetry = null;
    kernel.hookMask &= ~TX_HAS_TELEMETRY;
  }
};

const resolveRuntimeEditorOwner = (host: object): object | null => {
  const slot = (
    host as { [EDITOR_RUNTIME_SLOT]?: { owner?: object; self?: object } }
  )[EDITOR_RUNTIME_SLOT];

  return slot && slot.self === host ? (slot.owner ?? host) : null;
};

const resolveCanonicalHost = (
  host: object
): Readonly<{ binding: TelemetryHostBinding; owner: object }> => {
  if (typeof host !== 'object' || host === null) {
    throw new TypeError(
      'attachTelemetry requires an attachable editor runtime host object.'
    );
  }
  const initial = HOST_BINDINGS.get(host);

  if (!initial) {
    const runtimeOwner = resolveRuntimeEditorOwner(host);

    if (runtimeOwner) {
      return { binding: {}, owner: runtimeOwner };
    }
    throw new TypeError(
      'attachTelemetry: unsupported host object (expected an Editor, Workspace, CalcGraph, SearchController, SyncServer, or LocalOplog).'
    );
  }

  const owner = initial.resolveOwner ? initial.resolveOwner() : host;
  const ownerBinding = HOST_BINDINGS.get(owner) ?? initial;

  return { binding: ownerBinding, owner };
};

export const getAttachedTelemetrySink = (
  host: object | null | undefined
): InternalTelemetrySink | null => {
  if (attachedSinkCount === 0 || !host) return null;
  const binding = HOST_BINDINGS.get(host);
  const owner = binding?.resolveOwner
    ? binding.resolveOwner()
    : (resolveRuntimeEditorOwner(host) ?? host);

  return ATTACHED_SINKS.get(owner) ?? null;
};

/**
 * Attach a `TelemetrySink` to an editor runtime host (`Editor`, `Workspace`, `CalcGraph`,
 * `SearchController`, `SyncServer`, or `LocalOplog`).
 * Resolves views/proxies to their canonical owner and returns an identity-guarded disposer.
 */
export const attachTelemetry = (
  host: object,
  sink: TelemetrySink
): (() => void) => {
  const internal = toInternalTelemetrySink(sink);

  if (!internal) {
    throw new TypeError(
      'attachTelemetry requires a TelemetrySink created by createTelemetrySink().'
    );
  }

  const { binding, owner } = resolveCanonicalHost(host);

  const hadExisting = ATTACHED_SINKS.has(owner);

  ATTACHED_SINKS.set(owner, internal);
  syncKernelTelemetrySlot(owner, internal);
  if (!hadExisting) {
    attachedSinkCount += 1;
  }
  binding.onSinkChange?.(internal);

  return () => {
    if (ATTACHED_SINKS.get(owner) === internal) {
      ATTACHED_SINKS.delete(owner);
      syncKernelTelemetrySlot(owner, null);
      attachedSinkCount -= 1;
      binding.onSinkChange?.(null);
    }
  };
};
