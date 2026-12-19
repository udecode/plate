import type { Editor } from '../../core';

export const DEFAULT_TELEMETRY_CAPACITY = 512;
export const MAX_TELEMETRY_CAPACITY = 8192;

export const TELEMETRY_WORK_COUNTER_NAMES = [
  'commits',
  'domPatches',
  'reconciles',
  'steps',
] as const;

export type TelemetryWorkCounterName =
  (typeof TELEMETRY_WORK_COUNTER_NAMES)[number];

export type TelemetryDomain = 'dom' | 'editor' | 'sync' | 'workspace';

export type TelemetrySpanStatus = 'error' | 'ok';

export type TelemetryOpId = number;

export const TelemetryOp = {
  Commit: 1,
  DomReconcile: 2,
  SyncApply: 3,
  WorkspaceQuery: 4,
} as const;

export function telemetryOpName(op: TelemetryOpId): string {
  switch (op) {
    case TelemetryOp.Commit: {
      return 'commit';
    }
    case TelemetryOp.DomReconcile: {
      return 'dom.reconcile';
    }
    case TelemetryOp.SyncApply: {
      return 'sync.apply';
    }
    case TelemetryOp.WorkspaceQuery: {
      return 'workspace.query';
    }
    default: {
      return `op.${op}`;
    }
  }
}

export function telemetryDomainOfOp(op: TelemetryOpId): TelemetryDomain {
  switch (op) {
    case TelemetryOp.DomReconcile: {
      return 'dom';
    }
    case TelemetryOp.SyncApply: {
      return 'sync';
    }
    case TelemetryOp.WorkspaceQuery: {
      return 'workspace';
    }
    default: {
      return 'editor';
    }
  }
}

export type TelemetrySpanRecord = Readonly<{
  durationMs: number;
  op: TelemetryOpId;
  startedAtMs: number;
  status: TelemetrySpanStatus;
}>;

export type TelemetryWorkSnapshot = Readonly<
  Record<TelemetryWorkCounterName, number>
>;

export type TelemetrySnapshot = Readonly<{
  capacity: number;
  dropped: number;
  spans: readonly TelemetrySpanRecord[];
  work: TelemetryWorkSnapshot;
}>;

export type CreateTelemetrySinkOptions = Readonly<{
  capacity?: number;
}>;

export type TelemetrySink = Readonly<{
  clear: () => void;
  increment: (counter: TelemetryWorkCounterName, delta?: number) => void;
  record: (span: TelemetrySpanRecord) => void;
  snapshot: () => TelemetrySnapshot;
}>;

export function createTelemetrySink(
  options: CreateTelemetrySinkOptions = {}
): TelemetrySink {
  const capacity = Math.max(
    1,
    Math.min(
      MAX_TELEMETRY_CAPACITY,
      Math.trunc(options.capacity ?? DEFAULT_TELEMETRY_CAPACITY)
    )
  );
  let spans: TelemetrySpanRecord[] = [];
  let dropped = 0;
  const work: Record<TelemetryWorkCounterName, number> = {
    commits: 0,
    domPatches: 0,
    reconciles: 0,
    steps: 0,
  };

  return {
    clear() {
      spans = [];
      dropped = 0;
      work.commits = 0;
      work.domPatches = 0;
      work.reconciles = 0;
      work.steps = 0;
    },
    increment(counter, delta = 1) {
      work[counter] += delta;
    },
    record(span) {
      if (spans.length >= capacity) {
        spans.shift();
        dropped += 1;
      }
      spans.push(span);
    },
    snapshot() {
      return {
        capacity,
        dropped,
        spans: [...spans],
        work: { ...work },
      };
    },
  };
}

export function attachTelemetry(
  editor: Editor,
  sink: TelemetrySink = createTelemetrySink()
): () => void {
  return editor.subscribeCommit((commit) => {
    const now = Date.now();
    sink.increment('commits', 1);
    sink.increment('steps', commit.steps.length);
    sink.record({
      durationMs: 0,
      op: TelemetryOp.Commit,
      startedAtMs: now,
      status: 'ok',
    });
  });
}

export function withTelemetry<T>(
  sink: TelemetrySink,
  op: TelemetryOpId,
  fn: () => T
): T {
  const startedAtMs = Date.now();
  try {
    const result = fn();
    sink.record({
      durationMs: Math.max(0, Date.now() - startedAtMs),
      op,
      startedAtMs,
      status: 'ok',
    });
    return result;
  } catch (error) {
    sink.record({
      durationMs: Math.max(0, Date.now() - startedAtMs),
      op,
      startedAtMs,
      status: 'error',
    });
    throw error;
  }
}

export type OtelSpanLike = Readonly<{
  end: (endTime?: number) => void;
  setAttribute?: (key: string, value: boolean | number | string) => void;
}>;

export type OtelTracerLike = Readonly<{
  startSpan: (
    name: string,
    options?: Readonly<{ startTime?: number }>
  ) => OtelSpanLike;
}>;

export type ExportTelemetryToOtelOptions = Readonly<{
  snapshot: TelemetrySnapshot;
  tracer: OtelTracerLike;
}>;

export type ExportTelemetryToOtelResult = Readonly<{
  exported: number;
}>;

export function exportTelemetryToOtel(
  options: ExportTelemetryToOtelOptions
): ExportTelemetryToOtelResult {
  for (const span of options.snapshot.spans) {
    const otelSpan = options.tracer.startSpan(telemetryOpName(span.op), {
      startTime: span.startedAtMs,
    });
    otelSpan.setAttribute?.('editor.domain', telemetryDomainOfOp(span.op));
    otelSpan.setAttribute?.('editor.status', span.status);
    otelSpan.end(span.startedAtMs + span.durationMs);
  }
  return { exported: options.snapshot.spans.length };
}

export type MemoryTier = 'cold' | 'hot' | 'warm';
export type MemoryPressureState = 'critical' | 'elevated' | 'nominal';

export type MemoryPoolEvictionContext = Readonly<{
  pressure: MemoryPressureState;
  targetBytes: number;
}>;

export type MemoryPool = Readonly<{
  bytes: () => number;
  evict: (context: MemoryPoolEvictionContext) => number;
  name: string;
  tier?: MemoryTier;
}>;

export type MemoryGovernorPoolSnapshot = Readonly<{
  bytes: number;
  name: string;
  tier: MemoryTier;
}>;

export type MemoryGovernorSnapshot = Readonly<{
  budgetBytes: number;
  pools: readonly MemoryGovernorPoolSnapshot[];
  pressure: MemoryPressureState;
  totalBytes: number;
}>;

export type CreateMemoryGovernorOptions = Readonly<{
  budgetBytes?: number;
}>;

export type MemoryPressureGovernor = Readonly<{
  evaluate: () => MemoryGovernorSnapshot;
  register: (pool: MemoryPool) => () => void;
  snapshot: () => MemoryGovernorSnapshot;
}>;

export function createMemoryPressureGovernor(
  options: CreateMemoryGovernorOptions = {}
): MemoryPressureGovernor {
  const budgetBytes = Math.max(1024, options.budgetBytes ?? 64 * 1024 * 1024);
  const pools = new Set<MemoryPool>();

  const snapshot = (): MemoryGovernorSnapshot => {
    const list: MemoryGovernorPoolSnapshot[] = [];
    let totalBytes = 0;
    for (const pool of pools) {
      const bytes = Math.max(0, pool.bytes());
      totalBytes += bytes;
      list.push({ bytes, name: pool.name, tier: pool.tier ?? 'warm' });
    }
    const ratio = totalBytes / budgetBytes;
    const pressure: MemoryPressureState =
      ratio >= 1 ? 'critical' : ratio >= 0.8 ? 'elevated' : 'nominal';
    return { budgetBytes, pools: list, pressure, totalBytes };
  };

  return {
    evaluate() {
      const current = snapshot();
      if (current.pressure !== 'nominal') {
        const targetBytes = Math.max(0, current.totalBytes - budgetBytes);
        for (const pool of pools) {
          pool.evict({ pressure: current.pressure, targetBytes });
        }
      }
      return snapshot();
    },
    register(pool) {
      pools.add(pool);
      return () => {
        pools.delete(pool);
      };
    },
    snapshot,
  };
}

export function attachMemoryGovernor(
  editor: Editor,
  governor: MemoryPressureGovernor = createMemoryPressureGovernor()
): () => void {
  return editor.subscribeCommit(() => {
    governor.evaluate();
  });
}
