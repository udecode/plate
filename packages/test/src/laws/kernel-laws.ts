import { readEditorSchemaContract } from 'platejs/compiler';

import {
  collectBlockPrototypes,
  createPrng,
  type LawRunContext,
  validateBlockAgainstKit,
} from './kernel-laws-helpers';
import { runTwoBlockLawMatrix } from './kernel-laws-matrix';
import { runArbitrarySwarmCases } from './kernel-laws-swarm-cases';
import {
  ALL_KERNEL_LAWS,
  type KernelLawId,
  type KernelLawReport,
  type KernelLawRunOptions,
  type KernelLawViolation,
  type LawException,
} from './types';

/**
 * Runs Plate's 12 universal kernel laws against any plugin kit using:
 * 1. Bounded 2-block exhaustive pair combinations across schema-discovered blocks
 * 2. Schema-derived randomized Swarm DST documents from `createEditorArbitrary`
 * 3. Explicit `LawException` accounting (never silent oracle weakening)
 */
export function runKernelLaws(
  plugins: readonly unknown[],
  options: KernelLawRunOptions = {}
): KernelLawReport {
  const startedAt = Date.now();
  const seed = options.seed ?? 1337;
  const enabledLaws = new Set<KernelLawId>(options.laws ?? ALL_KERNEL_LAWS);
  const exceptions = options.exceptions ?? [];
  const maxViolationsPerLaw = options.maxViolationsPerLaw ?? 25;
  const maxOpDurationMs = options.maxOpDurationMs ?? 500;
  const randomCases = options.randomCases ?? 16;
  const randomSteps = options.randomSteps ?? 10;
  const runTwoBlock = options.twoBlockMatrix ?? true;

  const byLawMutable: Record<
    KernelLawId,
    { checked: number; exceptionsMatched: number; violations: number }
  > = Object.fromEntries(
    ALL_KERNEL_LAWS.map((id) => [
      id,
      { checked: 0, exceptionsMatched: 0, violations: 0 },
    ])
  ) as Record<
    KernelLawId,
    { checked: number; exceptionsMatched: number; violations: number }
  >;

  const violations: KernelLawViolation[] = [];
  const seenSignatures = new Set<string>();
  const exceptionsApplied: Array<{
    readonly exception: LawException;
    readonly violation: KernelLawViolation;
  }> = [];
  let effectiveOperations = 0;

  const ctx: LawRunContext = {
    enabledLaws,
    maxOpDurationMs,
    options,
    plugins,
    recordCheck: (law) => {
      byLawMutable[law].checked += 1;
      effectiveOperations += 1;
    },
    reportViolation: (v) => {
      const matched = exceptions.find(
        (ex) => ex.law === v.law && v.signature.startsWith(ex.signaturePrefix)
      );
      if (matched) {
        byLawMutable[v.law].exceptionsMatched += 1;
        exceptionsApplied.push({ exception: matched, violation: v });
        return;
      }
      const dedupeKey = `${v.law}::${v.signature}`;
      if (seenSignatures.has(dedupeKey)) return;
      if (byLawMutable[v.law].violations >= maxViolationsPerLaw) return;
      seenSignatures.add(dedupeKey);
      byLawMutable[v.law].violations += 1;
      violations.push(v);
    },
    rng: createPrng(seed),
    seed,
  };

  const contract = readEditorSchemaContract(plugins);
  if (!contract) {
    throw new Error(
      'runKernelLaws: failed to derive EditorSchemaContract from plugins'
    );
  }
  const elementTypes = new Set<string>(
    contract.elements.byType.map((e: { readonly type: string }) => e.type)
  );
  const blocks = collectBlockPrototypes(elementTypes).filter((b) =>
    validateBlockAgainstKit(b.node, plugins, options.schema)
  );

  if (runTwoBlock && blocks.length > 0) {
    runTwoBlockLawMatrix(ctx, blocks, elementTypes);
  }
  if (randomCases > 0) {
    runArbitrarySwarmCases(ctx, contract, randomCases, randomSteps);
  }

  return {
    byLaw: byLawMutable,
    durationMs: Date.now() - startedAt,
    effectiveOperations,
    exceptionsApplied,
    ok: violations.length === 0,
    totalViolations: violations.length,
    violations,
  };
}
