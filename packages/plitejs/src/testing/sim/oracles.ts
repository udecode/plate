import {
  canonicalDocumentDigest,
  canonicalJsonString,
} from '../../core/canonical-digest';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces/editor';
import {
  createTelemetrySink,
  TELEMETRY_WORK_COUNTER_NAMES,
  type TelemetrySink,
  type TelemetryWorkCounterName,
  type TelemetryWorkSnapshot,
  withTelemetry,
} from '../../telemetry';
import {
  canonicalObserveEncode,
  findFirstObserveDiff,
  findObserveCanaryLeak,
} from './observe.internal';

/** One invariant violation reported by a `SimOracle`. */
export type SimViolation = Readonly<{
  /** Human-readable explanation of the invariant failure. */
  detail: string;
  /** Oracle name (part 1 of `SimFailureIdentity`). */
  oracle: string;
  /** Stable, step-index-free failure signature (part 2 of `SimFailureIdentity`). */
  signature: string;
  /** Optional 0-based step index where the failure was observed. */
  stepIndex?: number;
}>;

/** Context supplied to `SimOracle.check`. */
export type SimOracleContext = Readonly<{
  phase: 'final' | 'step';
  stepIndex: number;
}>;

/** Pluggable invariant checker run during and/or at the end of a simulation. */
export type SimOracle<TWorld> = Readonly<{
  /** Optional lifecycle hook invoked immediately before each `scenario.apply` (after `generateStep`). */
  beforeStep?: (world: TWorld, stepIndex: number) => Promise<void> | void;
  /** Optional lifecycle hook invoked immediately after `scenario.createWorld` (before step 0). */
  begin?: (world: TWorld) => Promise<void> | void;
  check: (
    world: TWorld,
    ctx: SimOracleContext
  ) =>
    | Promise<SimViolation | readonly SimViolation[] | void>
    | SimViolation
    | readonly SimViolation[]
    | void;
  name: string;
}>;

/** Peer input accepted by `convergenceOracle` and `projectionNonInterferenceOracle`. */
export type SimDocumentPeer =
  | AnyEditor
  | Readonly<{
      digest?: () => string;
      document?: () => EditorDocumentValue | JsonEditorValue;
      id: string;
    }>;

const isEditorLike = (value: SimDocumentPeer): value is AnyEditor =>
  typeof value === 'object' &&
  value !== null &&
  'read' in value &&
  typeof value.read?.value === 'function';

const readPeerDigest = (
  peer: SimDocumentPeer,
  index: number
): Readonly<{ digest: string; id: string }> => {
  if (isEditorLike(peer)) {
    return {
      digest: canonicalDocumentDigest(peer.read.value()),
      id: `editor-${index}`,
    };
  }
  if (peer.digest) {
    return { digest: peer.digest(), id: peer.id };
  }
  if (peer.document) {
    return {
      digest: canonicalDocumentDigest(peer.document()),
      id: peer.id,
    };
  }
  throw new Error(
    `convergenceOracle: peer "${peer.id}" must provide document() or digest().`
  );
};

/**
 * Built-in convergence oracle asserting all canonical peers share an identical
 * `canonicalDocumentDigest` (or custom `digest()`) after quiescence.
 */
export const convergenceOracle = <TWorld>(
  options: Readonly<{
    name?: string;
    peers: (world: TWorld) => readonly SimDocumentPeer[];
    /** When `true`, also checks convergence after every step (default `false`: final only). */
    everyStep?: boolean;
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'convergence';

  return Object.freeze({
    check: (world, ctx) => {
      if (ctx.phase === 'step' && !options.everyStep) return undefined;
      const peers = options.peers(world);

      if (peers.length < 2) return undefined;
      const digests = peers.map(readPeerDigest);
      const expected = digests[0];
      const diverged = digests.filter((p) => p.digest !== expected.digest);

      if (diverged.length === 0) return undefined;
      const ids = [expected.id, ...diverged.map((p) => p.id)].sort().join(',');

      return Object.freeze({
        detail: `Peers diverged after quiescence: ${digests.map((p) => `${p.id}=${p.digest.slice(0, 12)}`).join(', ')}`,
        oracle: name,
        signature: `divergence:${ids}`,
        ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
      });
    },
    name,
  });
};

/**
 * Built-in projection / `#4`/`#13` lens non-interference oracle asserting every
 * projected peer matches an independent `expectedView(canonical, peerId)` oracle
 * and contains zero forbidden canary tokens.
 */
export const projectionNonInterferenceOracle = <TWorld>(
  options: Readonly<{
    canonical: (world: TWorld) => EditorDocumentValue | JsonEditorValue;
    expectedView?: (
      canonical: EditorDocumentValue | JsonEditorValue,
      peerId: string
    ) => EditorDocumentValue | JsonEditorValue;
    forbiddenTokens?: (world: TWorld, peerId: string) => readonly string[];
    name?: string;
    projectedPeers: (world: TWorld) => readonly SimDocumentPeer[];
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'projection-non-interference';

  return Object.freeze({
    check: (world, ctx) => {
      const canonicalDoc = options.canonical(world);
      const projected = options.projectedPeers(world);
      const violations: SimViolation[] = [];

      for (let index = 0; index < projected.length; index += 1) {
        const peer = projected[index];
        const peerId = isEditorLike(peer) ? `projected-${index}` : peer.id;
        const peerDoc = isEditorLike(peer)
          ? peer.read.value()
          : peer.document?.();

        if (!peerDoc) continue;

        if (options.forbiddenTokens) {
          const serialized = canonicalJsonString(peerDoc);

          for (const token of options.forbiddenTokens(world, peerId)) {
            if (token.length > 0 && serialized.includes(token)) {
              violations.push(
                Object.freeze({
                  detail: `Projected peer "${peerId}" leaked forbidden token "${token}".`,
                  oracle: name,
                  signature: `projection-leak:${peerId}`,
                  ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
                })
              );
              break;
            }
          }
        }

        if (ctx.phase === 'final' && options.expectedView) {
          const actualDigest = canonicalDocumentDigest(peerDoc);
          const expectedDigest = canonicalDocumentDigest(
            options.expectedView(canonicalDoc, peerId)
          );

          if (actualDigest !== expectedDigest) {
            violations.push(
              Object.freeze({
                detail: `Projected peer "${peerId}" diverged from independent expectedView oracle (${actualDigest.slice(0, 12)} !== ${expectedDigest.slice(0, 12)}).`,
                oracle: name,
                signature: `projection-divergence:${peerId}`,
              })
            );
          }
        }
      }

      return violations.length > 0 ? violations : undefined;
    },
    name,
  });
};

/**
 * Built-in durability oracle asserting every committed live-peer token survives
 * in the converged canonical document or an explicit accounted-for set
 * (admitted delete, kept conflict card, crash drop, or policy refusal).
 */
export const noSilentLossOracle = <TWorld>(
  options: Readonly<{
    accountedFor?: (world: TWorld, token: string) => boolean;
    canonicalText: (world: TWorld) => string;
    committedTokens: (world: TWorld) => Iterable<string>;
    name?: string;
  }>
): SimOracle<TWorld> => {
  const name = options.name ?? 'no-silent-loss';

  return Object.freeze({
    check: (world, ctx) => {
      if (ctx.phase !== 'final') return undefined;
      const text = options.canonicalText(world);
      const missing: string[] = [];

      for (const token of options.committedTokens(world)) {
        if (text.includes(token)) continue;
        if (options.accountedFor?.(world, token)) continue;
        missing.push(token);
      }

      if (missing.length === 0) return undefined;

      return Object.freeze({
        detail: `Silent loss of ${missing.length} committed token(s): ${missing.slice(0, 5).join(', ')}`,
        oracle: name,
        signature: 'silent-loss',
      });
    },
    name,
  });
};

// --- #48 First-Class Existence-Oracle & Work-Count Budget Oracles ---

/** Result returned by standalone `checkExistenceNonInterference`. */
export type ExistenceOracleProbeResult = Readonly<{
  canaryIndex?: number;
  diffPath?: string;
  observerId: string;
  ok: boolean;
  reason?: string;
  variantName?: string;
}>;

/** Input for standalone `checkExistenceNonInterference`. */
export type CheckExistenceNonInterferenceOptions = Readonly<{
  absent: unknown;
  canaries?: readonly string[];
  observerId?: string;
  present: unknown;
  variants?: Readonly<Record<string, unknown>>;
}>;

/**
 * Standalone paired-world (and N-world) existence non-interference check for `plate-verify`
 * and direct tests. Uses a total non-throwing canonical encoder that distinguishes
 * `{ key: undefined }` from `{}`, `-0` from `0`, `NaN`, `Error`, `Uint8Array`, `Map`, `Set`,
 * and cycles, and scans decoded strings, keys, UTF-8 bytes, and adjacent text leaves for canaries
 * without echoing secret canary values into diagnostics.
 */
export const checkExistenceNonInterference = (
  options: CheckExistenceNonInterferenceOptions
): ExistenceOracleProbeResult => {
  const observerId = options.observerId ?? 'observer';
  const canaries = options.canaries ?? [];
  const absentNode = canonicalObserveEncode(options.absent);
  const presentNode = canonicalObserveEncode(options.present);

  if (canaries.length > 0) {
    const presentCanary = findObserveCanaryLeak(presentNode, canaries);

    if (presentCanary !== null) {
      return Object.freeze({
        canaryIndex: presentCanary.canaryIndex,
        diffPath: presentCanary.path,
        observerId,
        ok: false,
        reason: `Observer "${observerId}" leaked secret canary #${presentCanary.canaryIndex} (len=${presentCanary.canaryLength}) at ${presentCanary.path} in present world.`,
      });
    }

    const absentCanary = findObserveCanaryLeak(absentNode, canaries);

    if (absentCanary !== null) {
      return Object.freeze({
        canaryIndex: absentCanary.canaryIndex,
        diffPath: absentCanary.path,
        observerId,
        ok: false,
        reason: `Observer "${observerId}" leaked secret canary #${absentCanary.canaryIndex} (len=${absentCanary.canaryLength}) at ${absentCanary.path} in absent world.`,
      });
    }
  }

  const primaryDiff = findFirstObserveDiff(absentNode, presentNode);

  if (primaryDiff !== null) {
    return Object.freeze({
      diffPath: primaryDiff,
      observerId,
      ok: false,
      reason: `Observer "${observerId}" distinguished secret existence (absent vs present) at ${primaryDiff}.`,
    });
  }

  if (options.variants) {
    const variantNames = Object.keys(options.variants).sort();

    for (const variantName of variantNames) {
      const variantNode = canonicalObserveEncode(options.variants[variantName]);

      if (canaries.length > 0) {
        const variantCanary = findObserveCanaryLeak(variantNode, canaries);

        if (variantCanary !== null) {
          return Object.freeze({
            canaryIndex: variantCanary.canaryIndex,
            diffPath: variantCanary.path,
            observerId,
            ok: false,
            reason: `Observer "${observerId}" leaked secret canary #${variantCanary.canaryIndex} (len=${variantCanary.canaryLength}) at ${variantCanary.path} in variant "${variantName}".`,
            variantName,
          });
        }
      }

      const variantDiff = findFirstObserveDiff(absentNode, variantNode);

      if (variantDiff !== null) {
        return Object.freeze({
          diffPath: variantDiff,
          observerId,
          ok: false,
          reason: `Observer "${observerId}" distinguished variant "${variantName}" from absent world at ${variantDiff}.`,
          variantName,
        });
      }
    }
  }

  return Object.freeze({
    observerId,
    ok: true,
  });
};

/** Paired absent/present (and optional variant) observations for one restricted observer. */
export type ExistenceNonInterferenceObservation = Readonly<{
  absent: unknown;
  observerId: string;
  present: unknown;
  variants?: Readonly<Record<string, unknown>>;
}>;

/** Configuration options for `existenceNonInterferenceOracle`. */
export type ExistenceNonInterferenceOracleOptions<TWorld> = Readonly<{
  canaries?: (world: TWorld, observerId: string) => readonly string[];
  /** Check after every step as well as final quiescence (default `true` to catch transient leaks). */
  everyStep?: boolean;
  name?: string;
  /**
   * Extract paired observable worlds for each restricted observer.
   * Must return at least one observer entry (an empty list fails non-vacuously).
   */
  observe: (world: TWorld) => readonly ExistenceNonInterferenceObservation[];
}>;

/**
 * Built-in `#35` `SimOracle` asserting strong two-world (and N-world) existence non-interference.
 * Never throws; emits stable, canary-free, path-free signatures so `runSimulation` `ddmin`-shrinks
 * any leaking step sequence cleanly.
 *
 * Note on RNG isolation: when `createWorld` constructs a paired hidden entity, fork a dedicated
 * RNG (`rng.fork('hidden')`) so hidden-only ID draws never shift shared observer IDs.
 */
export const existenceNonInterferenceOracle = <TWorld>(
  options: ExistenceNonInterferenceOracleOptions<TWorld>
): SimOracle<TWorld> => {
  const name = options.name ?? 'existence-non-interference';
  const everyStep = options.everyStep ?? true;

  return Object.freeze({
    check: (world, ctx) => {
      if (ctx.phase === 'step' && !everyStep) return undefined;

      let observations: readonly ExistenceNonInterferenceObservation[];

      try {
        observations = options.observe(world);
      } catch (error) {
        return Object.freeze({
          detail: `existenceNonInterferenceOracle observe() threw: ${error instanceof Error ? error.message : String(error)}`,
          oracle: name,
          signature: 'existence-callback-error',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      if (!Array.isArray(observations) || observations.length === 0) {
        return Object.freeze({
          detail:
            'existenceNonInterferenceOracle observe() returned zero observers (vacuous check refused).',
          oracle: name,
          signature: 'existence-empty-observe',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      const violations: SimViolation[] = [];

      for (const entry of observations) {
        let canaries: readonly string[] = [];

        if (options.canaries) {
          try {
            canaries = options.canaries(world, entry.observerId);
          } catch (error) {
            violations.push(
              Object.freeze({
                detail: `existenceNonInterferenceOracle canaries() threw for "${entry.observerId}": ${error instanceof Error ? error.message : String(error)}`,
                oracle: name,
                signature: `existence-callback-error:${entry.observerId}`,
                ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
              })
            );
            continue;
          }
        }

        const result = checkExistenceNonInterference({
          absent: entry.absent,
          canaries,
          observerId: entry.observerId,
          present: entry.present,
          variants: entry.variants,
        });

        if (!result.ok) {
          const kind =
            result.canaryIndex !== undefined
              ? 'existence-canary'
              : result.variantName !== undefined
                ? `existence-variant:${result.variantName}`
                : 'existence-leak';

          violations.push(
            Object.freeze({
              detail:
                result.reason ??
                `Observer "${entry.observerId}" violated existence non-interference.`,
              oracle: name,
              signature: `${kind}:${entry.observerId}`,
              ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
            })
          );
        }
      }

      return violations.length > 0 ? violations : undefined;
    },
    name,
  });
};

/** Per-counter upper bounds checked against deterministic `TelemetryWorkSnapshot` deltas. */
export type WorkBudgetSpec = Partial<
  Readonly<Record<TelemetryWorkCounterName, number>>
>;

/** Single counter limit exceeded during `checkWorkBudget`. */
export type WorkBudgetViolation = Readonly<{
  actual: number;
  counter: TelemetryWorkCounterName;
  limit: number;
}>;

/** Result returned by `checkWorkBudget`. */
export type WorkBudgetCheckResult = Readonly<{
  ok: boolean;
  violations: readonly WorkBudgetViolation[];
}>;

/** Non-throwing work-count budget check suitable for CI suites and `SimOracle`s. */
export const checkWorkBudget = (
  work: TelemetryWorkSnapshot,
  budget: WorkBudgetSpec
): WorkBudgetCheckResult => {
  const violations: WorkBudgetViolation[] = [];

  for (const counter of TELEMETRY_WORK_COUNTER_NAMES) {
    const limit = budget[counter];

    if (limit === undefined) continue;
    const actual = work[counter] ?? 0;

    if (!Number.isFinite(limit) || limit < 0 || actual > limit) {
      violations.push(
        Object.freeze({
          actual,
          counter,
          limit,
        })
      );
    }
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
};

const subtractWorkSnapshots = (
  before: TelemetryWorkSnapshot,
  after: TelemetryWorkSnapshot
): Readonly<{
  delta: TelemetryWorkSnapshot;
  resetCounter: TelemetryWorkCounterName | null;
}> => {
  const out: Record<string, number> = {};
  let resetCounter: TelemetryWorkCounterName | null = null;

  for (const counter of TELEMETRY_WORK_COUNTER_NAMES) {
    const b = before[counter] ?? 0;
    const a = after[counter] ?? 0;

    if (a < b && resetCounter === null) {
      resetCounter = counter;
    }
    out[counter] = Math.max(0, a - b);
  }

  return {
    delta: Object.freeze(out),
    resetCounter,
  };
};

/** Return value, sink, and deterministic work delta captured by `measureTelemetryWork`. */
export type MeasureTelemetryWorkResult<T> = Readonly<{
  result: T;
  sink: TelemetrySink;
  work: TelemetryWorkSnapshot;
}>;

/**
 * Synchronously measure exact deterministic `TelemetryWorkSnapshot` delta across `fn`.
 * Rejects thenables via `withTelemetry` so async work is never misattributed.
 */
export const measureTelemetryWork = <T>(
  fn: (sink: TelemetrySink) => T,
  options?: Readonly<{ sink?: TelemetrySink }>
): MeasureTelemetryWorkResult<T> => {
  const sink = options?.sink ?? createTelemetrySink();
  const before = sink.readWork();
  const result = withTelemetry(sink, () => fn(sink));
  const after = sink.readWork();
  const { delta } = subtractWorkSnapshots(before, after);

  return Object.freeze({
    result,
    sink,
    work: delta,
  });
};

/** Configuration options for `workBudgetOracle`. */
export type WorkBudgetOracleOptions<TWorld> = Readonly<{
  name?: string;
  /** Per-step deterministic work budget (measured strictly across `scenario.apply`). */
  perStep?:
    | WorkBudgetSpec
    | ((world: TWorld, ctx: SimOracleContext) => WorkBudgetSpec | undefined);
  /** Returns the `TelemetrySink` bound to `world` (isolated per simulated world). */
  sink: (world: TWorld) => TelemetrySink;
  /** Total deterministic work budget across the simulation (from post-`createWorld` through final quiescence). */
  total?:
    | WorkBudgetSpec
    | ((world: TWorld, ctx: SimOracleContext) => WorkBudgetSpec | undefined);
}>;

/**
 * Internal runner lifecycle hooks used by `workBudgetOracle` to measure strictly across
 * `scenario.apply` and `quiesce`, excluding `generateStep` and sibling oracle `check()` work.
 */
type SimOracleInternalHooks<TWorld = unknown> = Readonly<{
  afterApply?: (world: TWorld) => void;
  afterQuiesce?: (world: TWorld) => void;
  beforeQuiesce?: (world: TWorld) => void;
}>;

const SIM_ORACLE_INTERNAL_HOOKS = new WeakMap<
  object,
  SimOracleInternalHooks<any>
>();

export const getSimOracleInternalHooks = <TWorld>(
  oracle: SimOracle<TWorld>
): SimOracleInternalHooks<TWorld> | undefined =>
  SIM_ORACLE_INTERNAL_HOOKS.get(oracle);

const createZeroWorkCounts = (): Record<TelemetryWorkCounterName, number> => {
  const counts = {} as Record<TelemetryWorkCounterName, number>;

  for (const counter of TELEMETRY_WORK_COUNTER_NAMES) {
    counts[counter] = 0;
  }

  return counts;
};

const addWorkDelta = (
  target: Record<TelemetryWorkCounterName, number>,
  delta: TelemetryWorkSnapshot
): void => {
  for (const counter of TELEMETRY_WORK_COUNTER_NAMES) {
    target[counter] += delta[counter] ?? 0;
  }
};

const freezeWorkCounts = (
  counts: Record<TelemetryWorkCounterName, number>
): TelemetryWorkSnapshot => Object.freeze({ ...counts });

/**
 * Built-in `#35` `SimOracle` asserting deterministic work-count budgets per step
 * and/or across the full simulation. Brackets `scenario.apply` and `quiesce` directly
 * so step 0 is always measured cleanly and neither `createWorld`, `generateStep`,
 * nor sibling oracles contaminate per-step or total deltas.
 */
export const workBudgetOracle = <TWorld>(
  options: WorkBudgetOracleOptions<TWorld>
): SimOracle<TWorld> => {
  const name = options.name ?? 'work-budget';
  const baselines = new Map<
    unknown,
    {
      accumulatedTotal: Record<TelemetryWorkCounterName, number>;
      hasApplySample: boolean;
      lastStepDelta: TelemetryWorkSnapshot;
      quiesceBaseline: TelemetryWorkSnapshot | null;
      resetCounter: TelemetryWorkCounterName | null;
      sink: TelemetrySink;
      sinkSwapped: boolean;
      stepBaseline: TelemetryWorkSnapshot;
    }
  >();

  const captureSinkRead = (
    world: TWorld,
    kind:
      | 'afterApply'
      | 'afterQuiesce'
      | 'beforeQuiesce'
      | 'beforeStep'
      | 'begin'
  ): void => {
    let sink: TelemetrySink;

    try {
      sink = options.sink(world);
    } catch {
      return;
    }

    const current = sink.readWork();

    if (kind === 'begin') {
      // Prevent unbounded growth if a caller never hits 'final' on aborted worlds.
      if (baselines.size > 128) {
        baselines.clear();
      }
      baselines.set(world, {
        accumulatedTotal: createZeroWorkCounts(),
        hasApplySample: false,
        lastStepDelta: freezeWorkCounts(createZeroWorkCounts()),
        quiesceBaseline: null,
        resetCounter: null,
        sink,
        sinkSwapped: false,
        stepBaseline: current,
      });

      return;
    }

    let tracked = baselines.get(world);

    if (!tracked) {
      tracked = {
        accumulatedTotal: createZeroWorkCounts(),
        hasApplySample: false,
        lastStepDelta: freezeWorkCounts(createZeroWorkCounts()),
        quiesceBaseline: null,
        resetCounter: null,
        sink,
        sinkSwapped: false,
        stepBaseline: current,
      };
      baselines.set(world, tracked);
    } else if (tracked.sink !== sink) {
      tracked.sinkSwapped = true;

      return;
    }

    if (kind === 'beforeStep') {
      tracked.stepBaseline = current;
      tracked.hasApplySample = false;

      return;
    }

    if (kind === 'afterApply') {
      const { delta, resetCounter } = subtractWorkSnapshots(
        tracked.stepBaseline,
        current
      );

      if (resetCounter !== null && tracked.resetCounter === null) {
        tracked.resetCounter = resetCounter;
      }
      tracked.lastStepDelta = delta;
      tracked.hasApplySample = true;
      addWorkDelta(tracked.accumulatedTotal, delta);

      return;
    }

    if (kind === 'beforeQuiesce') {
      tracked.quiesceBaseline = current;

      return;
    }

    if (kind === 'afterQuiesce' && tracked.quiesceBaseline !== null) {
      const { delta, resetCounter } = subtractWorkSnapshots(
        tracked.quiesceBaseline,
        current
      );

      if (resetCounter !== null && tracked.resetCounter === null) {
        tracked.resetCounter = resetCounter;
      }
      addWorkDelta(tracked.accumulatedTotal, delta);
      tracked.quiesceBaseline = null;
    }
  };

  const oracle: SimOracle<TWorld> = Object.freeze({
    beforeStep: (world) => {
      captureSinkRead(world, 'beforeStep');
    },
    begin: (world) => {
      captureSinkRead(world, 'begin');
    },
    check: (world, ctx) => {
      let sink: TelemetrySink;

      try {
        sink = options.sink(world);
      } catch (error) {
        return Object.freeze({
          detail: `workBudgetOracle sink() threw: ${error instanceof Error ? error.message : String(error)}`,
          oracle: name,
          signature: 'work-budget:sink-error',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      const tracked = baselines.get(world);
      const after = sink.readWork();

      if (tracked && (tracked.sinkSwapped || tracked.sink !== sink)) {
        if (ctx.phase === 'final') {
          baselines.delete(world);
        }

        return Object.freeze({
          detail:
            'workBudgetOracle detected TelemetrySink swap mid-simulation.',
          oracle: name,
          signature: 'work-budget:sink-swap',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      let delta: TelemetryWorkSnapshot;
      let resetCounter = tracked?.resetCounter ?? null;

      if (ctx.phase === 'step') {
        if (tracked?.hasApplySample) {
          delta = tracked.lastStepDelta;
        } else {
          const { delta: fallbackDelta, resetCounter: fallbackReset } =
            subtractWorkSnapshots(tracked?.stepBaseline ?? after, after);

          delta = fallbackDelta;
          resetCounter ??= fallbackReset;
          if (tracked) {
            addWorkDelta(tracked.accumulatedTotal, delta);
          }
        }
      } else if (tracked) {
        delta = freezeWorkCounts(tracked.accumulatedTotal);
        baselines.delete(world);
      } else {
        const { delta: fallbackDelta, resetCounter: fallbackReset } =
          subtractWorkSnapshots(after, after);

        delta = fallbackDelta;
        resetCounter ??= fallbackReset;
      }

      if (resetCounter !== null) {
        return Object.freeze({
          detail: `workBudgetOracle detected counter "${resetCounter}" decreased mid-simulation (unexpected sink.reset()).`,
          oracle: name,
          signature: 'work-budget:reset',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      const specSource = ctx.phase === 'step' ? options.perStep : options.total;

      if (!specSource) return undefined;

      let budget: WorkBudgetSpec | undefined;

      try {
        budget =
          typeof specSource === 'function'
            ? specSource(world, ctx)
            : specSource;
      } catch (error) {
        return Object.freeze({
          detail: `workBudgetOracle budget callback threw: ${error instanceof Error ? error.message : String(error)}`,
          oracle: name,
          signature: 'work-budget:callback-error',
          ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
        });
      }

      if (!budget) return undefined;

      const checked = checkWorkBudget(delta, budget);

      if (checked.ok) return undefined;

      return Object.freeze(
        checked.violations.map((v) =>
          Object.freeze({
            detail: `Work counter "${v.counter}" exceeded ${ctx.phase} budget: ${v.actual} > ${v.limit}.`,
            oracle: name,
            signature: `work-budget:${ctx.phase}:${v.counter}`,
            ...(ctx.phase === 'step' ? { stepIndex: ctx.stepIndex } : {}),
          })
        )
      );
    },
    name,
  });

  SIM_ORACLE_INTERNAL_HOOKS.set(
    oracle,
    Object.freeze({
      afterApply: (world: TWorld) => {
        captureSinkRead(world, 'afterApply');
      },
      afterQuiesce: (world: TWorld) => {
        captureSinkRead(world, 'afterQuiesce');
      },
      beforeQuiesce: (world: TWorld) => {
        captureSinkRead(world, 'beforeQuiesce');
      },
    })
  );

  return oracle;
};
