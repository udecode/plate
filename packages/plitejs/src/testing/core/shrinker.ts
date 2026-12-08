/** Exact failure identity pinning counterexample shrinking to one defect. */
export type SimFailureIdentity = Readonly<{
  oracle: string;
  signature: string;
}>;

/** Options controlling `shrinkCounterexample`. */
export type ShrinkCounterexampleOptions<TStep> = Readonly<{
  /** Maximum candidate evaluations before returning best shrunk sequence (default `250`). */
  maxEvaluations?: number;
  /** Optional parameter-simplification pass run after sequence `ddmin` converges. */
  simplifyStep?: (
    step: TStep,
    index: number,
    steps: readonly TStep[]
  ) => Iterable<TStep>;
  /** Optional 0-based failing step index used to test immediate tail truncation first. */
  stepIndex?: number;
}>;

/** Result returned by `shrinkCounterexample`. */
export type ShrinkResult<TStep> = Readonly<{
  evaluations: number;
  originalSteps: number;
  shrunkSteps: number;
  steps: readonly TStep[];
}>;

const matchesFailureIdentity = (
  candidate: SimFailureIdentity | null,
  target: SimFailureIdentity
): boolean =>
  candidate !== null &&
  candidate.oracle === target.oracle &&
  candidate.signature === target.signature;

const keyOfIndices = (indices: readonly number[]): string => indices.join(',');

/**
 * Deterministic delta-debugging (`ddmin`) counterexample shrinker pinned strictly
 * to one `(oracle, signature)` failure identity.
 *
 * Strategy:
 * 1. Optional tail truncation at `stepIndex + 1`.
 * 2. Empty sequence `[]` check (catches initial-state defects).
 * 3. `O(log N)` binary prefix search to discard trailing irrelevant steps fast.
 * 4. Memoized full `ddmin` (testing subsets and complements at doubling granularity).
 * 5. Optional `simplifyStep` parameter-simplification pass.
 */
export const shrinkCounterexample = async <TStep>(
  steps: readonly TStep[],
  target: SimFailureIdentity,
  evaluate: (
    candidate: readonly TStep[]
  ) => Promise<SimFailureIdentity | null> | SimFailureIdentity | null,
  options: ShrinkCounterexampleOptions<TStep> = {}
): Promise<ShrinkResult<TStep>> => {
  const maxEvaluations = Math.max(1, Math.floor(options.maxEvaluations ?? 250));
  const originalSteps = steps.length;
  let evaluations = 0;
  const memo = new Map<string, boolean>();

  const evalByIndices = async (
    indices: readonly number[]
  ): Promise<boolean> => {
    const key = keyOfIndices(indices);
    const cached = memo.get(key);

    if (cached !== undefined) return cached;
    if (evaluations >= maxEvaluations) return false;
    evaluations += 1;

    const candidate = indices.map((i) => steps[i]);
    let matched = false;

    try {
      matched = matchesFailureIdentity(await evaluate(candidate), target);
    } catch {
      matched = false;
    }
    memo.set(key, matched);

    return matched;
  };

  if (originalSteps === 0) {
    return Object.freeze({
      evaluations: 0,
      originalSteps: 0,
      shrunkSteps: 0,
      steps: Object.freeze([]),
    });
  }

  let currentIndices = Array.from({ length: originalSteps }, (_, i) => i);

  // 1. Optional tail truncation at reported failing step index.
  let tailPinnedAtStepIndex = false;

  if (
    options.stepIndex !== undefined &&
    Number.isInteger(options.stepIndex) &&
    options.stepIndex >= 0
  ) {
    if (options.stepIndex + 1 < currentIndices.length) {
      const truncated = currentIndices.slice(0, options.stepIndex + 1);

      if (await evalByIndices(truncated)) {
        currentIndices = truncated;
        tailPinnedAtStepIndex = true;
      }
    } else if (options.stepIndex + 1 === currentIndices.length) {
      tailPinnedAtStepIndex = true;
    }
  }

  // 2. Empty sequence check (initial-state violation).
  if (await evalByIndices([])) {
    return Object.freeze({
      evaluations,
      originalSteps,
      shrunkSteps: 0,
      steps: Object.freeze([]),
    });
  }

  const hasBudget = () => evaluations < maxEvaluations;

  // 3. O(log N) binary prefix reduction (skipped when stepIndex already pins the tail).
  if (!tailPinnedAtStepIndex && currentIndices.length > 2 && hasBudget()) {
    let low = 1;
    let high = currentIndices.length;

    while (low < high && hasBudget()) {
      const mid = low + Math.floor((high - low) / 2);
      const prefix = currentIndices.slice(0, mid);

      if (await evalByIndices(prefix)) {
        high = mid;
        currentIndices = prefix;
      } else {
        low = mid + 1;
      }
    }
  }

  // 4. Memoized full ddmin (subsets + complements).
  let granularity = 2;

  while (currentIndices.length > 1 && hasBudget()) {
    const chunkSize = Math.ceil(currentIndices.length / granularity);
    let reduced = false;

    // Try subsets first when granularity > 2 (fast big jumps).
    if (granularity > 2) {
      for (
        let start = 0;
        start < currentIndices.length && hasBudget();
        start += chunkSize
      ) {
        const subset = currentIndices.slice(start, start + chunkSize);

        if (subset.length === 0 || subset.length === currentIndices.length) {
          continue;
        }
        if (await evalByIndices(subset)) {
          currentIndices = subset;
          granularity = 2;
          reduced = true;
          break;
        }
      }
    }

    if (!reduced) {
      for (
        let start = 0;
        start < currentIndices.length && hasBudget();
        start += chunkSize
      ) {
        const complement = [
          ...currentIndices.slice(0, start),
          ...currentIndices.slice(start + chunkSize),
        ];

        if (complement.length === 0) continue;
        if (await evalByIndices(complement)) {
          currentIndices = complement;
          granularity = Math.max(2, granularity - 1);
          reduced = true;
          break;
        }
      }
    }

    if (!reduced) {
      if (granularity >= currentIndices.length) break;
      granularity = Math.min(currentIndices.length, granularity * 2);
    }
  }

  const currentSteps = currentIndices.map((i) => steps[i]);

  // 5. Optional step parameter simplification pass.
  if (options.simplifyStep && evaluations < maxEvaluations) {
    for (
      let index = 0;
      index < currentSteps.length && evaluations < maxEvaluations;
      index += 1
    ) {
      const originalStep = currentSteps[index];

      for (const simpler of options.simplifyStep(
        originalStep,
        index,
        currentSteps
      )) {
        if (evaluations >= maxEvaluations) break;
        if (Object.is(simpler, originalStep)) continue;
        evaluations += 1;
        const candidate = [...currentSteps];

        candidate[index] = simpler;
        let matched = false;

        try {
          matched = matchesFailureIdentity(await evaluate(candidate), target);
        } catch {
          matched = false;
        }
        if (matched) {
          currentSteps[index] = simpler;
          break;
        }
      }
    }
  }

  return Object.freeze({
    evaluations,
    originalSteps,
    shrunkSteps: currentSteps.length,
    steps: Object.freeze(currentSteps),
  });
};
