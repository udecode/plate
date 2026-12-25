// Runs the Node scripts of each pnpm check step that shares its passes, and
// fails when one reads a file its affected rule does not reach or a file git
// ignores, either of which lets a recorded pass cover a change it never saw.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as checkModule from './check.mjs';
import { hasPrivateHalf } from './private-files.mjs';
import { createStepEvaluator } from './step-reads/evaluate.mjs';
import { selectIncrementalSteps } from './step-reads/incremental.mjs';
import { leaves, toolOf } from './step-reads/trace.mjs';

const { steps } = checkModule;

const root = fileURLToPath(new URL('../..', import.meta.url));
const preload = fileURLToPath(
  new URL('step-reads-preload.mjs', import.meta.url)
);

const HEAVY_STEP_PRIORITY = new Map([
  ['lint-type-aware', 110],
  ['private-template-consumers', 108],
  ['consumer-bundle-budget', 105],
  ['selection-writes', 100],
  ['core-audits', 90],
  ['lint-baseline', 85],
  ['www', 80],
  ['entrypoint-graph', 75],
  ['typecheck', 70],
  ['package-tests', 65],
  ['www-registry', 62],
  ['paired-entrypoints', 60],
  ['knip', 58],
  ['public-types', 55],
  ['hook-generics', 50],
  ['value-records', 50],
  ['plite-docs', 45],
]);

const parseArgs = (argv) => {
  const names = [];
  let base = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        return { error: '[step-reads] --base needs a git ref.' };
      }
      base = value;
      i += 1;
      continue;
    }
    names.push(argv[i]);
  }
  if (base && names.length > 0) {
    return {
      error: '[step-reads] pass either step names or --base <ref>, not both.',
    };
  }
  return { base, names };
};

const main = async () => {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    return 1;
  }
  const { names } = parsed;
  const baseRef =
    parsed.base ??
    (names.length === 0 ? process.env.STEP_READS_BASE || null : null);
  const unknown = names.filter(
    (name) => !steps.some((step) => step.name === name)
  );
  if (unknown.length > 0) {
    console.error(`[step-reads] unknown step: ${unknown.join(', ')}`);
    return 1;
  }
  const privateHalf = hasPrivateHalf(root);
  const allKeyed = steps.filter(
    (entry) =>
      entry.key &&
      !entry.optIn &&
      (names.length === 0 || names.includes(entry.name)) &&
      (privateHalf || !entry.private)
  );
  const selected =
    baseRef && names.length === 0
      ? selectIncrementalSteps(allKeyed, baseRef, { checkModule, root })
      : allKeyed;
  if (selected.length === 0) return 0;

  const evaluateStep = createStepEvaluator({ checkModule, preload, root });
  const parsedCores = Number(process.env.CHECK_CORES);
  const budget =
    Number.isInteger(parsedCores) && parsedCores > 0
      ? parsedCores
      : Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2) || 1));

  const needsCliDist = selected.some((step) =>
    step.reads?.includes('packages/cli/dist')
  );
  const needsPlateDist =
    needsCliDist ||
    selected.some((step) => step.reads?.includes('packages/platejs/dist'));
  const ensureDistScript = path.join(
    root,
    'tooling/scripts/ensure-platejs-dist.mjs'
  );
  if (needsPlateDist && existsSync(ensureDistScript)) {
    const prebuildArgs = needsCliDist
      ? [ensureDistScript, '--cli']
      : [ensureDistScript];
    const prebuild = spawnSync(process.execPath, prebuildArgs, {
      cwd: root,
      env: { ...process.env, TURBO_DAEMON: 'false' },
      stdio: 'inherit',
    });
    if (prebuild.error) throw prebuild.error;
    if ((prebuild.status ?? 1) !== 0) {
      console.error(
        `[step-reads] upfront dist build failed (exit ${prebuild.status ?? 1}).`
      );
      return prebuild.status ?? 1;
    }
  }

  const results = new Array(selected.length);
  const pending = selected
    .map((step, index) => ({
      hasTraceable: leaves(root, step.readsRun ?? step.run).some(
        ({ command }) => !toolOf(command)
      ),
      index,
      step,
    }))
    .toSorted(
      (a, b) =>
        Number(b.hasTraceable) - Number(a.hasTraceable) ||
        (HEAVY_STEP_PRIORITY.get(b.step.name) ?? 0) -
          (HEAVY_STEP_PRIORITY.get(a.step.name) ?? 0) ||
        (b.step.cores ?? 1) - (a.step.cores ?? 1) ||
        a.index - b.index
    );

  const held = new Set();
  const readCounts = new Map();
  const active = new Set();
  let free = budget;

  const launch = () => {
    const writeWaiting = new Set();
    for (const item of pending) {
      const holds = item.step.holds ?? [];
      if (holds.length === 0) continue;
      if (holds.some((name) => held.has(name))) continue;
      if (holds.some((name) => (readCounts.get(name) ?? 0) > 0)) {
        for (const name of holds) writeWaiting.add(name);
      }
    }
    for (const item of [...pending]) {
      const holds = item.step.holds ?? [];
      const reads = (item.step.reads ?? []).filter(
        (name) => !holds.includes(name)
      );
      const cost = item.hasTraceable ? 1 : 0;
      if (
        cost > free ||
        holds.some(
          (name) => held.has(name) || (readCounts.get(name) ?? 0) > 0
        ) ||
        reads.some((name) => held.has(name) || writeWaiting.has(name))
      ) {
        continue;
      }
      pending.splice(pending.indexOf(item), 1);
      free -= cost;
      for (const name of holds) held.add(name);
      for (const name of reads) {
        readCounts.set(name, (readCounts.get(name) ?? 0) + 1);
      }
      const promise = evaluateStep(item.step).then((result) => {
        results[item.index] = result;
        free += cost;
        for (const name of holds) held.delete(name);
        for (const name of reads) {
          const next = (readCounts.get(name) ?? 1) - 1;
          if (next <= 0) readCounts.delete(name);
          else readCounts.set(name, next);
        }
        active.delete(promise);
      });
      active.add(promise);
    }
  };

  launch();
  while (active.size > 0) {
    await Promise.race(active);
    launch();
  }

  const probes = [];
  const gaps = [];
  for (const result of results) {
    if (result.probe) probes.push(result.probe);
    gaps.push(...result.gaps);
  }
  for (const probe of probes) console.info(`[step-reads] note: ${probe}`);
  for (const gap of gaps) console.error(`[step-reads] ${gap}`);
  return gaps.length > 0 ? 1 : 0;
};

process.exit(await main());
