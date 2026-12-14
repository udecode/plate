import { toInternalTelemetrySink } from './ring-buffer';
import {
  type CreateMemoryGovernorOptions,
  type MemoryGovernorPoolSnapshot,
  type MemoryGovernorSnapshot,
  type MemoryPool,
  type MemoryPoolEvictionContext,
  type MemoryPressureGovernor,
  type MemoryPressureState,
  type MemoryTier,
  TELEMETRY_WORK_COUNTER_INDEX,
  TelemetryOp,
} from './types';

const EDITOR_RUNTIME_SLOT = Symbol.for('editor.runtimeSlot');
const EDITOR_KERNEL_SLOT = Symbol.for('editor.kernelSlot');

const resolveRuntimeEditorOwner = (host: object): object | null => {
  const slot = (
    host as { [EDITOR_RUNTIME_SLOT]?: { owner?: object; self?: object } }
  )[EDITOR_RUNTIME_SLOT];

  return slot && slot.self === host ? (slot.owner ?? host) : null;
};

let defaultEditorMemoryGovernorAttacher:
  | ((owner: any, governor: MemoryPressureGovernor) => () => void)
  | null = null;

export const setDefaultEditorMemoryGovernorAttacher = (
  attacher: (owner: any, governor: MemoryPressureGovernor) => () => void
): void => {
  defaultEditorMemoryGovernorAttacher = attacher;
};

const PRESSURE_RANK: Readonly<Record<MemoryPressureState, number>> =
  Object.freeze({
    critical: 3,
    fair: 1,
    nominal: 0,
    serious: 2,
  });

const PRESSURE_BY_RANK: readonly MemoryPressureState[] = Object.freeze([
  'nominal',
  'fair',
  'serious',
  'critical',
]);

const EXTERNAL_PRESSURE_BUDGET_RATIO: Readonly<
  Record<MemoryPressureState, number>
> = Object.freeze({
  critical: 0.4,
  fair: 0.85,
  nominal: 1,
  serious: 0.65,
});

const TIER_ORDER: readonly MemoryTier[] = Object.freeze([0, 1, 2]);

const scheduleMicrotask = (fn: () => void): void => {
  if (typeof globalThis.queueMicrotask === 'function') {
    globalThis.queueMicrotask(fn);
  } else {
    void Promise.resolve().then(fn);
  }
};

const safeNonNegative = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/**
 * Create a byte-weighted tiered `MemoryPressureGovernor` coordinating registered
 * `MemoryPool`s across Tier 0 (ephemeral), Tier 1 (derived), and Tier 2 (heavy)
 * while strictly honoring pinned/dirty bytes and safe-point reclaim boundaries.
 */
export const createMemoryPressureGovernor = (
  options: CreateMemoryGovernorOptions
): MemoryPressureGovernor => {
  const { maxBytes } = options;

  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new RangeError(
      `MemoryPressureGovernor maxBytes must be a positive finite number; received ${String(maxBytes)}.`
    );
  }

  const thresholds = options.pressureThresholds ?? {
    critical: 0.95,
    fair: 0.6,
    serious: 0.8,
  };

  if (
    !(
      Number.isFinite(thresholds.fair) &&
      Number.isFinite(thresholds.serious) &&
      Number.isFinite(thresholds.critical) &&
      thresholds.fair > 0 &&
      thresholds.fair < thresholds.serious &&
      thresholds.serious < thresholds.critical &&
      thresholds.critical <= 1
    )
  ) {
    throw new RangeError(
      'MemoryPressureGovernor pressureThresholds must satisfy 0 < fair < serious < critical <= 1.'
    );
  }

  const telemetry = toInternalTelemetrySink(options.telemetry);
  const pools = new Map<string, MemoryPool>();

  let externalPressure: MemoryPressureState = 'nominal';
  let lastPressure: MemoryPressureState = 'nominal';
  let totalEvictedBytes = 0;
  let totalReclaims = 0;
  let inReclaim = false;
  let dirtyScheduled = false;

  const measureTotals = (): Readonly<{
    evictableBytes: number;
    pinnedBytes: number;
    poolSnapshots: MemoryGovernorPoolSnapshot[];
    usedBytes: number;
  }> => {
    let usedBytes = 0;
    let pinnedBytes = 0;
    const poolSnapshots: MemoryGovernorPoolSnapshot[] = [];

    for (const pool of pools.values()) {
      const used = safeNonNegative(pool.usedBytes());
      const pinned = Math.min(used, safeNonNegative(pool.pinnedBytes?.() ?? 0));
      const evictable = Math.max(0, used - pinned);

      usedBytes += used;
      pinnedBytes += pinned;
      poolSnapshots.push(
        Object.freeze({
          evictableBytes: evictable,
          id: pool.id,
          pinnedBytes: pinned,
          tier: pool.tier,
          usedBytes: used,
        })
      );
    }

    return {
      evictableBytes: Math.max(0, usedBytes - pinnedBytes),
      pinnedBytes,
      poolSnapshots,
      usedBytes,
    };
  };

  const computePressure = (usedBytes: number): MemoryPressureState => {
    const ratio = usedBytes / maxBytes;
    let utilRank = 0;

    if (ratio >= thresholds.critical) {
      utilRank = 3;
    } else if (ratio >= thresholds.serious) {
      utilRank = 2;
    } else if (ratio >= thresholds.fair) {
      utilRank = 1;
    }

    const effectiveRank = Math.max(utilRank, PRESSURE_RANK[externalPressure]);

    return PRESSURE_BY_RANK[effectiveRank];
  };

  const recordPressureTransition = (next: MemoryPressureState): void => {
    if (next === lastPressure) return;
    lastPressure = next;
    if (telemetry) {
      const now = telemetry.now();

      telemetry.recordSpanFast(
        TelemetryOp.MemoryPressureChange,
        now,
        now,
        0,
        PRESSURE_RANK[next],
        0,
        0
      );
    }
  };

  const reclaim = (
    explicitTargetBytes?: number,
    reason: MemoryPoolEvictionContext['reason'] = explicitTargetBytes ===
    undefined
      ? 'budget'
      : 'manual'
  ): number => {
    if (inReclaim) return 0;

    inReclaim = true;
    const startMs = telemetry ? telemetry.now() : 0;

    try {
      const before = measureTotals();
      const currentPressure = computePressure(before.usedBytes);

      recordPressureTransition(currentPressure);

      const effectiveBudget = Math.floor(
        maxBytes * EXTERNAL_PRESSURE_BUDGET_RATIO[externalPressure]
      );
      const needed =
        explicitTargetBytes !== undefined
          ? safeNonNegative(explicitTargetBytes)
          : Math.max(0, before.usedBytes - effectiveBudget);

      if (needed === 0) {
        return 0;
      }

      const ctx: MemoryPoolEvictionContext = Object.freeze({
        pressure: currentPressure,
        reason,
      });

      let freedTotal = 0;

      for (const tier of TIER_ORDER) {
        if (freedTotal >= needed) break;

        const tierPools = [...pools.values()].filter(
          (pool) => pool.tier === tier
        );

        for (const pool of tierPools) {
          if (freedTotal >= needed) break;
          const remaining = needed - freedTotal;
          const freed = safeNonNegative(pool.evictBytes(remaining, ctx));

          if (freed > 0) {
            freedTotal += freed;
          }
        }
      }

      totalReclaims += 1;
      totalEvictedBytes += freedTotal;

      const after = measureTotals();

      recordPressureTransition(computePressure(after.usedBytes));

      if (telemetry) {
        const endMs = telemetry.now();

        telemetry.recordSpanFast(
          TelemetryOp.MemoryReclaim,
          startMs,
          endMs,
          0,
          freedTotal,
          0,
          0
        );
        if (freedTotal > 0) {
          telemetry.countWorkByIndex(
            TELEMETRY_WORK_COUNTER_INDEX.memoryEvictions,
            1
          );
          telemetry.countWorkByIndex(
            TELEMETRY_WORK_COUNTER_INDEX.memoryEvictedBytes,
            freedTotal
          );
        }
      }

      return freedTotal;
    } finally {
      inReclaim = false;
    }
  };

  const markDirty = (): void => {
    if (dirtyScheduled || inReclaim) return;
    dirtyScheduled = true;
    scheduleMicrotask(() => {
      dirtyScheduled = false;
      reclaim(undefined, 'budget');
    });
  };

  const registerPool = (pool: MemoryPool): (() => void) => {
    if (!pool.id || typeof pool.id !== 'string') {
      throw new TypeError('MemoryPool.id must be a non-empty string.');
    }
    if (pools.has(pool.id)) {
      throw new Error(
        `MemoryPressureGovernor already has a registered pool with id "${pool.id}".`
      );
    }

    pools.set(pool.id, pool);
    recordPressureTransition(computePressure(measureTotals().usedBytes));

    return () => {
      if (pools.get(pool.id) === pool) {
        pools.delete(pool.id);
        recordPressureTransition(computePressure(measureTotals().usedBytes));
      }
    };
  };

  const setExternalPressure = (state: MemoryPressureState): number => {
    if (!(state in PRESSURE_RANK)) {
      throw new TypeError(`Invalid MemoryPressureState: ${String(state)}.`);
    }
    externalPressure = state;

    return reclaim(undefined, 'external-pressure');
  };

  const snapshot = (): MemoryGovernorSnapshot => {
    const totals = measureTotals();
    const pressure = computePressure(totals.usedBytes);

    recordPressureTransition(pressure);

    return Object.freeze({
      evictableBytes: totals.evictableBytes,
      externalPressure,
      maxBytes,
      pinnedBytes: totals.pinnedBytes,
      pools: Object.freeze(totals.poolSnapshots),
      pressure,
      totalEvictedBytes,
      totalReclaims,
      usedBytes: totals.usedBytes,
    });
  };

  return Object.freeze({
    markDirty,
    maxBytes,
    get pressure() {
      const next = computePressure(measureTotals().usedBytes);

      recordPressureTransition(next);

      return next;
    },
    reclaim,
    registerPool,
    setExternalPressure,
    snapshot,
  });
};

// --- Canonical MemoryGovernor Host Registry ---

export type MemoryGovernorHostBinding = Readonly<{
  attach: (governor: MemoryPressureGovernor) => () => void;
  resolveOwner?: () => object;
}>;

const GOVERNOR_HOSTS = new WeakMap<object, MemoryGovernorHostBinding>();
const ATTACHED_GOVERNORS = new WeakMap<
  object,
  Readonly<{ disposer: () => void; governor: MemoryPressureGovernor }>
>();
const GOVERNOR_LISTENERS = new WeakMap<
  object,
  Set<(governor: MemoryPressureGovernor | null) => void>
>();

/** Register an editor runtime object as an attachable `MemoryPressureGovernor` host. */
export const registerMemoryGovernorHost = (
  host: object,
  binding: MemoryGovernorHostBinding
): void => {
  GOVERNOR_HOSTS.set(host, binding);
};

export const getAttachedMemoryGovernor = (
  host: object | null | undefined
): MemoryPressureGovernor | null => {
  if (!host) return null;
  const binding = GOVERNOR_HOSTS.get(host);
  const owner = binding?.resolveOwner
    ? binding.resolveOwner()
    : (resolveRuntimeEditorOwner(host) ?? host);

  return ATTACHED_GOVERNORS.get(owner)?.governor ?? null;
};

/**
 * Subscribe to governor changes on a canonical host (used by `<PaginationSurface>`
 * to auto-register its internal `PaginationFrameCache` on its owner editor's governor).
 */
export const subscribeAttachedMemoryGovernor = (
  host: object,
  listener: (governor: MemoryPressureGovernor | null) => void
): (() => void) => {
  const binding = GOVERNOR_HOSTS.get(host);
  const owner = binding?.resolveOwner
    ? binding.resolveOwner()
    : (resolveRuntimeEditorOwner(host) ?? host);
  let set = GOVERNOR_LISTENERS.get(owner);

  if (!set) {
    set = new Set();
    GOVERNOR_LISTENERS.set(owner, set);
  }
  set.add(listener);
  listener(ATTACHED_GOVERNORS.get(owner)?.governor ?? null);

  return () => {
    const current = GOVERNOR_LISTENERS.get(owner);

    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      GOVERNOR_LISTENERS.delete(owner);
    }
  };
};

const notifyGovernorListeners = (
  owner: object,
  governor: MemoryPressureGovernor | null
): void => {
  const set = GOVERNOR_LISTENERS.get(owner);

  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener(governor);
    } catch {
      // Isolate listener errors.
    }
  }
};

/**
 * Attach a `MemoryPressureGovernor` to an editor runtime host (`Editor`, `Workspace`,
 * `DocumentSkeletonView`, `BlobUrlCache`, or `SearchController`).
 * Resolves views/proxies to their canonical owner and returns an identity-guarded disposer.
 */
export const attachMemoryGovernor = (
  host: object,
  governor: MemoryPressureGovernor
): (() => void) => {
  if (typeof host !== 'object' || host === null) {
    throw new TypeError(
      'attachMemoryGovernor requires an attachable editor runtime host object.'
    );
  }
  const initial = GOVERNOR_HOSTS.get(host);
  const runtimeOwner = resolveRuntimeEditorOwner(host);

  if (!initial && !runtimeOwner) {
    throw new TypeError(
      'attachMemoryGovernor: unsupported host object (expected an Editor, Workspace, DocumentSkeletonView, BlobUrlCache, or SearchController).'
    );
  }

  const owner = initial?.resolveOwner
    ? initial.resolveOwner()
    : (runtimeOwner ?? host);
  const binding = GOVERNOR_HOSTS.get(owner) ??
    initial ?? {
      attach: (gov: MemoryPressureGovernor) =>
        defaultEditorMemoryGovernorAttacher
          ? defaultEditorMemoryGovernorAttacher(owner, gov)
          : () => {},
    };

  const previous = ATTACHED_GOVERNORS.get(owner);

  if (previous) {
    previous.disposer();
    ATTACHED_GOVERNORS.delete(owner);
  }

  const disposer = binding.attach(governor);
  const entry = Object.freeze({ disposer, governor });

  ATTACHED_GOVERNORS.set(owner, entry);
  notifyGovernorListeners(owner, governor);

  const release = () => {
    if (ATTACHED_GOVERNORS.get(owner) === entry) {
      ATTACHED_GOVERNORS.delete(owner);
      entry.disposer();
      notifyGovernorListeners(owner, null);
    }
  };
  const kernel = (
    owner as {
      [EDITOR_KERNEL_SLOT]?: { pluginCleanups?: Array<() => void> };
    }
  )[EDITOR_KERNEL_SLOT];

  kernel?.pluginCleanups?.push(release);

  return release;
};

/**
 * Detach any `MemoryPressureGovernor` and clear governor listeners for a destroyed host
 * so the governor never retains strong references to destroyed runtimes.
 */
export const detachMemoryGovernor = (host: object): void => {
  if (typeof host !== 'object' || host === null) return;
  const initial = GOVERNOR_HOSTS.get(host);
  const owner = initial?.resolveOwner ? initial.resolveOwner() : host;
  const attached = ATTACHED_GOVERNORS.get(owner);

  if (attached) {
    ATTACHED_GOVERNORS.delete(owner);
    attached.disposer();
  }
  notifyGovernorListeners(owner, null);
  GOVERNOR_LISTENERS.delete(owner);
};
