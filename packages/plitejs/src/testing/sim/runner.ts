import {
  createSimRng,
  type ShrinkCounterexampleOptions,
  shrinkCounterexample,
  type SimFailureIdentity,
  type SimRng,
} from '../core';
import {
  createSimNetwork,
  type SimNetwork,
  type SocketFaultProfile,
} from './network';
import {
  getSimOracleInternalHooks,
  type SimOracle,
  type SimViolation,
} from './oracles';

/** JSON-serializable, replayable counterexample trace. */
export type SimTrace<TStep, TInitial = undefined> = Readonly<{
  initial?: TInitial;
  seed: number;
  steps: readonly TStep[];
  version: 1;
}>;

/** Context supplied to `SimScenario.createWorld`. */
export type SimWorldContext<TInitial = undefined> = Readonly<{
  initial: TInitial;
  network: SimNetwork;
  /** Marks a non-vacuous reachability tag witnessed during the run. */
  reach: (tag: string) => void;
  rng: SimRng;
  seed: number;
}>;

/** Context supplied to `SimScenario.apply`. */
export type SimApplyContext = Readonly<{
  reach: (tag: string) => void;
  stepIndex: number;
}>;

/** Declarative deterministic simulation scenario. */
export type SimScenario<TWorld, TStep, TInitial = undefined> = Readonly<{
  /** Executes one materialized JSON step against `world`. */
  apply: (
    world: TWorld,
    step: TStep,
    ctx: SimApplyContext
  ) => Promise<void> | void;
  /** Optional teardown always executed in `finally` (even on error or shrunk candidate). */
  cleanup?: (world: TWorld) => Promise<void> | void;
  /** Constructs a fresh isolated world from `seed`, `network`, `rng`, and optional `initial`. */
  createWorld: (ctx: SimWorldContext<TInitial>) => Promise<TWorld> | TWorld;
  /** Default socket fault profile for the scenario's `SimNetwork`. */
  faults?: SocketFaultProfile;
  /** Optional deterministic initial state generator (pure JSON so traces replay identically). */
  generateInitial?: (rng: SimRng) => Promise<TInitial> | TInitial;
  /** Emits the next materialized JSON step (returning `null` ends generation early). */
  generateStep: (
    world: TWorld,
    rng: SimRng,
    stepIndex: number
  ) => Promise<TStep | null> | TStep | null;
  /** Reachability tags that MUST be witnessed at least once across the run (else `ok: false`). */
  mustReach?: readonly string[];
  /** Pluggable invariant oracles evaluated after steps and after final quiescence. */
  oracles: ReadonlyArray<SimOracle<TWorld>>;
  /** Optional custom quiescence step (defaults to `network.quiesce()`). */
  quiesce?: (world: TWorld, network: SimNetwork) => Promise<void> | void;
  /** Enables automatic `ddmin` shrinking on failure (default `true`). */
  shrink?: boolean | ShrinkCounterexampleOptions<TStep>;
  /** Number of steps to generate per seed. */
  steps: number;
}>;

/** Scenario subset required by `replaySimulation` (no generator needed). */
export type SimReplayScenario<TWorld, TStep, TInitial = undefined> = Omit<
  SimScenario<TWorld, TStep, TInitial>,
  'generateInitial' | 'generateStep' | 'mustReach' | 'shrink' | 'steps'
>;

/** Detailed report for a single failing seed. */
export type SimFailureReport<TStep, TInitial = undefined> = Readonly<{
  /** `true` if replaying `originalTrace` on a fresh world failed to reproduce the violation. */
  flaky: boolean;
  originalTrace: SimTrace<TStep, TInitial>;
  shrink?: Readonly<{
    evaluations: number;
    originalSteps: number;
    shrunkSteps: number;
  }>;
  shrunkTrace: SimTrace<TStep, TInitial>;
  violation: SimViolation;
}>;

/** Aggregate result returned by `runSimulation`. */
export type SimRunResult<TStep, TInitial = undefined> = Readonly<{
  failures: ReadonlyArray<SimFailureReport<TStep, TInitial>>;
  ok: boolean;
  reached: Readonly<Record<string, number>>;
  seedsRun: number;
  unreached: readonly string[];
}>;

/** Options for `runSimulation`. */
export type RunSimulationOptions = Readonly<{
  /** Explicit list of seeds to run (default `[1]`). */
  seeds?: readonly number[];
  /** Stops running remaining seeds after the first failure (default `false`). */
  stopOnFirstFailure?: boolean;
}>;

const normalizeViolations = (
  raw: SimViolation | readonly SimViolation[] | void
): readonly SimViolation[] => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;

  return [raw as SimViolation];
};

const evaluateOracles = async <TWorld>(
  oracles: ReadonlyArray<SimOracle<TWorld>>,
  world: TWorld,
  phase: 'final' | 'step',
  stepIndex: number
): Promise<SimViolation[]> => {
  const found: SimViolation[] = [];

  for (const oracle of oracles) {
    const raw = await oracle.check(world, { phase, stepIndex });

    for (const violation of normalizeViolations(raw)) {
      found.push(violation);
    }
  }

  return found;
};

const runTraceInternal = async <TWorld, TStep, TInitial>(
  scenario: SimReplayScenario<TWorld, TStep, TInitial>,
  trace: SimTrace<TStep, TInitial>,
  onReach?: (tag: string) => void
): Promise<
  Readonly<{ unresolved: boolean; violations: readonly SimViolation[] }>
> => {
  const rootRng = createSimRng(trace.seed);
  const worldRng = rootRng.fork('world');
  const network = createSimNetwork({
    faults: scenario.faults,
    seed: trace.seed,
  });
  const reach = (tag: string) => {
    onReach?.(tag);
  };
  let world: TWorld | undefined;

  try {
    world = await scenario.createWorld({
      initial: trace.initial as TInitial,
      network,
      reach,
      rng: worldRng,
      seed: trace.seed,
    });

    for (const oracle of scenario.oracles) {
      await oracle.begin?.(world);
    }

    const violations: SimViolation[] = [];

    for (let stepIndex = 0; stepIndex < trace.steps.length; stepIndex += 1) {
      for (const oracle of scenario.oracles) {
        await oracle.beforeStep?.(world, stepIndex);
      }
      await scenario.apply(world, trace.steps[stepIndex], {
        reach,
        stepIndex,
      });
      for (const oracle of scenario.oracles) {
        getSimOracleInternalHooks(oracle)?.afterApply?.(world);
      }
      const stepViolations = await evaluateOracles(
        scenario.oracles,
        world,
        'step',
        stepIndex
      );

      if (stepViolations.length > 0) {
        violations.push(...stepViolations);

        return Object.freeze({ unresolved: false, violations });
      }
    }

    for (const oracle of scenario.oracles) {
      getSimOracleInternalHooks(oracle)?.beforeQuiesce?.(world);
    }
    if (scenario.quiesce) {
      await scenario.quiesce(world, network);
    } else {
      await network.quiesce();
    }
    for (const oracle of scenario.oracles) {
      getSimOracleInternalHooks(oracle)?.afterQuiesce?.(world);
    }

    const finalViolations = await evaluateOracles(
      scenario.oracles,
      world,
      'final',
      trace.steps.length
    );

    violations.push(...finalViolations);

    return Object.freeze({ unresolved: false, violations });
  } catch {
    return Object.freeze({ unresolved: true, violations: [] });
  } finally {
    if (world !== undefined) {
      try {
        await scenario.cleanup?.(world);
      } catch {
        // Ignore cleanup errors on torn-down candidate worlds.
      }
    }
    network.destroy();
  }
};

/**
 * Deterministically replays a saved JSON `SimTrace` on a fresh world without
 * invoking any step generator.
 */
export const replaySimulation = async <TWorld, TStep, TInitial = undefined>(
  scenario: SimReplayScenario<TWorld, TStep, TInitial>,
  trace: SimTrace<TStep, TInitial>
): Promise<Readonly<{ ok: boolean; violations: readonly SimViolation[] }>> => {
  const result = await runTraceInternal(scenario, trace);

  if (result.unresolved) {
    return Object.freeze({
      ok: false,
      violations: Object.freeze([
        Object.freeze({
          detail: 'Replay threw an uncaught error while applying steps.',
          oracle: 'replay',
          signature: 'replay-throw',
        }),
      ]),
    });
  }

  return Object.freeze({
    ok: result.violations.length === 0,
    violations: Object.freeze(result.violations),
  });
};

/**
 * Executes a deterministic simulation across `options.seeds`, verifies all
 * pluggable oracles and `mustReach` witnesses, and automatically shrinks any
 * failing trace via `shrinkCounterexample` pinned strictly to `(oracle, signature)`.
 */
export const runSimulation = async <TWorld, TStep, TInitial = undefined>(
  scenario: SimScenario<TWorld, TStep, TInitial>,
  options: RunSimulationOptions = {}
): Promise<SimRunResult<TStep, TInitial>> => {
  const seeds = options.seeds ?? [1];
  const reachedCounts: Record<string, number> = {};
  const recordReach = (tag: string) => {
    reachedCounts[tag] = (reachedCounts[tag] ?? 0) + 1;
  };
  const failures: Array<SimFailureReport<TStep, TInitial>> = [];

  for (const seed of seeds) {
    const rootRng = createSimRng(seed);
    const genRng = rootRng.fork('gen');
    const worldRng = rootRng.fork('world');
    const network = createSimNetwork({
      faults: scenario.faults,
      seed,
    });
    const initial = scenario.generateInitial
      ? await scenario.generateInitial(genRng)
      : (undefined as TInitial);
    const recordedSteps: TStep[] = [];
    let world: TWorld | undefined;
    let firstViolation: SimViolation | null = null;

    try {
      world = await scenario.createWorld({
        initial,
        network,
        reach: recordReach,
        rng: worldRng,
        seed,
      });

      for (const oracle of scenario.oracles) {
        await oracle.begin?.(world);
      }

      for (let stepIndex = 0; stepIndex < scenario.steps; stepIndex += 1) {
        const step = await scenario.generateStep(world, genRng, stepIndex);

        if (step === null) break;
        recordedSteps.push(step);
        for (const oracle of scenario.oracles) {
          await oracle.beforeStep?.(world, stepIndex);
        }
        await scenario.apply(world, step, { reach: recordReach, stepIndex });
        for (const oracle of scenario.oracles) {
          getSimOracleInternalHooks(oracle)?.afterApply?.(world);
        }

        const stepViolations = await evaluateOracles(
          scenario.oracles,
          world,
          'step',
          stepIndex
        );

        if (stepViolations.length > 0) {
          firstViolation = stepViolations[0];
          break;
        }
      }

      if (!firstViolation) {
        for (const oracle of scenario.oracles) {
          getSimOracleInternalHooks(oracle)?.beforeQuiesce?.(world);
        }
        if (scenario.quiesce) {
          await scenario.quiesce(world, network);
        } else {
          await network.quiesce();
        }
        for (const oracle of scenario.oracles) {
          getSimOracleInternalHooks(oracle)?.afterQuiesce?.(world);
        }
        const finalViolations = await evaluateOracles(
          scenario.oracles,
          world,
          'final',
          recordedSteps.length
        );

        if (finalViolations.length > 0) {
          firstViolation = finalViolations[0];
        }
      }
    } finally {
      if (world !== undefined) {
        try {
          await scenario.cleanup?.(world);
        } catch {
          // Ignore teardown errors during simulation cleanup.
        }
      }
      network.destroy();
    }

    if (!firstViolation) continue;

    const originalTrace: SimTrace<TStep, TInitial> = Object.freeze({
      ...(initial === undefined ? {} : { initial }),
      seed,
      steps: Object.freeze([...recordedSteps]),
      version: 1,
    });

    const target: SimFailureIdentity = {
      oracle: firstViolation.oracle,
      signature: firstViolation.signature,
    };

    const matchTarget = (
      violations: readonly SimViolation[]
    ): SimFailureIdentity | null => {
      const hit = violations.find(
        (v) => v.oracle === target.oracle && v.signature === target.signature
      );

      return hit ? { oracle: hit.oracle, signature: hit.signature } : null;
    };

    // Pre-shrink reproduction gate: confirm the recorded trace is genuinely deterministic.
    const verified = await runTraceInternal(scenario, originalTrace);
    const reproduced =
      !verified.unresolved && matchTarget(verified.violations) !== null;

    if (!reproduced || scenario.shrink === false) {
      failures.push(
        Object.freeze({
          flaky: !reproduced,
          originalTrace,
          shrunkTrace: originalTrace,
          violation: firstViolation,
        })
      );
      if (options.stopOnFirstFailure) break;
      continue;
    }

    const shrinkOptions: ShrinkCounterexampleOptions<TStep> =
      typeof scenario.shrink === 'object'
        ? {
            ...scenario.shrink,
            ...(firstViolation.stepIndex === undefined
              ? {}
              : { stepIndex: firstViolation.stepIndex }),
          }
        : firstViolation.stepIndex === undefined
          ? {}
          : { stepIndex: firstViolation.stepIndex };

    const shrunk = await shrinkCounterexample(
      originalTrace.steps,
      target,
      async (candidateSteps) => {
        const candidateTrace: SimTrace<TStep, TInitial> = {
          ...(initial === undefined ? {} : { initial }),
          seed,
          steps: candidateSteps,
          version: 1,
        };
        const res = await runTraceInternal(scenario, candidateTrace);

        if (res.unresolved) return null;

        return matchTarget(res.violations);
      },
      shrinkOptions
    );

    const shrunkTrace: SimTrace<TStep, TInitial> = Object.freeze({
      ...(initial === undefined ? {} : { initial }),
      seed,
      steps: shrunk.steps,
      version: 1,
    });

    failures.push(
      Object.freeze({
        flaky: false,
        originalTrace,
        shrink: Object.freeze({
          evaluations: shrunk.evaluations,
          originalSteps: shrunk.originalSteps,
          shrunkSteps: shrunk.shrunkSteps,
        }),
        shrunkTrace,
        violation: firstViolation,
      })
    );

    if (options.stopOnFirstFailure) break;
  }

  const unreached = (scenario.mustReach ?? []).filter(
    (tag) => (reachedCounts[tag] ?? 0) === 0
  );

  return Object.freeze({
    failures: Object.freeze(failures),
    ok: failures.length === 0 && unreached.length === 0,
    reached: Object.freeze(reachedCounts),
    seedsRun: seeds.length,
    unreached: Object.freeze(unreached),
  });
};
