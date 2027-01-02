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
import { checkStaticStepImports } from './step-reads/static-imports.mjs';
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

// Heavy or compiler/bundler land steps that stay covered by the static import
// check in --fast mode and get full dynamic tracing in Local CI `step-reads`.
const FAST_DYNAMIC_EXCLUDED_STEPS = new Set([
  'ai-bundles',
  'browser-test-imports',
  'component-props',
  'consumer-bundle-packages',
  'consumer-bundle-startup',
  'decorations-bundles',
  'entrypoint-graph',
  'kernel-bundles',
  'knip',
  'manifests',
  'pagination-bundles',
  'private-api-manifests',
  'private-imports',
  'public-types',
  'react-tla',
  'spec-evidence',
  'surface-preflight',
  'typecheck',
  'ui-slop',
  'ws-db-bundles',
  'www',
  'www-docs',
  'www-editor-schema',
  'www-registry-source',
]);
const MAX_FAST_DYNAMIC_STEPS = 6;

const isFastDynamicStep = (step) =>
  Boolean(step.land) &&
  !step.reads?.length &&
  (!step.holds?.length || step.name === 'verification-index') &&
  !FAST_DYNAMIC_EXCLUDED_STEPS.has(step.name) &&
  leaves(root, step.readsRun ?? step.run).some(
    ({ command }) => !toolOf(command)
  );

const resolveDefaultFastBase = () => {
  for (const args of [
    ['merge-base', 'HEAD', 'origin/next'],
    ['rev-parse', '--verify', 'origin/next'],
    ['rev-parse', '--verify', 'HEAD'],
  ]) {
    const res = spawnSync('git', args, { cwd: root, encoding: 'utf-8' });
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  }
  return null;
};

const parseArgs = (argv) => {
  const names = [];
  let base = null;
  let fast = false;
  let staticOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--fast') {
      fast = true;
      continue;
    }
    if (argv[i] === '--static-only') {
      staticOnly = true;
      continue;
    }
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
  return { base, fast, names, staticOnly };
};

const main = async () => {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    return 1;
  }
  const { fast, names, staticOnly } = parsed;
  const baseRef =
    parsed.base ??
    (names.length === 0
      ? process.env.STEP_READS_BASE || (fast ? resolveDefaultFastBase() : null)
      : null);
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
  const staticGaps =
    fast || staticOnly
      ? checkStaticStepImports({ checkModule, root, steps: allKeyed }).gaps
      : [];
  if (staticOnly) {
    for (const gap of staticGaps) console.error(`[step-reads] ${gap}`);
    return staticGaps.length > 0 ? 1 : 0;
  }
  const dynamicPool = fast ? allKeyed.filter(isFastDynamicStep) : allKeyed;
  let selected =
    baseRef && names.length === 0
      ? selectIncrementalSteps(dynamicPool, baseRef, { checkModule, root })
      : dynamicPool;
  if (fast && names.length === 0 && selected.length > MAX_FAST_DYNAMIC_STEPS) {
    console.info(
      `[step-reads] --fast: ${selected.length} steps matched (global/shared change); static import check covered all ${allKeyed.length} keyed steps, leaving full dynamic tracing to Local CI step-reads`
    );
    selected = [];
  }
  if (selected.length === 0) {
    for (const gap of staticGaps) console.error(`[step-reads] ${gap}`);
    return staticGaps.length > 0 ? 1 : 0;
  }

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
      const cost = item.hasTraceable
        ? Math.min(item.step.cores ?? 1, budget)
        : 0;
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
      const promise = evaluateStep(item.step, {
        cores: cost > 0 ? cost : undefined,
      }).then((result) => {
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
  const gaps = [...staticGaps];
  for (const result of results) {
    if (result.probe) probes.push(result.probe);
    gaps.push(...result.gaps);
  }
  for (const probe of probes) console.info(`[step-reads] note: ${probe}`);
  for (const gap of gaps) console.error(`[step-reads] ${gap}`);
  return gaps.length > 0 ? 1 : 0;
};

process.exit(await main());
