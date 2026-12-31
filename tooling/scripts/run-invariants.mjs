#!/usr/bin/env node
// Unified runner for land-gating Plate core and UI formal invariants.
// With --affected, inspects changed files and runs only the affected invariant
// steps in parallel; with --steps <names...>, runs the named steps in parallel;
// without either, runs every land-gating invariant step in parallel.

import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  prependWorkspaceBinPath,
  root,
  saveRuntimeImports,
} from './check/affected.mjs';
import { landInvariantSteps } from './check/steps-plate-invariants.mjs';
import { hasPrivateHalf } from './private-files.mjs';

const DEFAULT_MAX_CONCURRENCY = Math.max(
  1,
  Math.min(4, Math.floor(availableParallelism() / 2) || 1)
);

export const parseRunInvariantsArgs = (rawArgs) => {
  let affected = false;
  let baseRef = null;
  let jobs = null;
  let light = false;
  let listOnly = false;
  const stepNames = [];
  let readingSteps = false;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--affected') {
      affected = true;
      readingSteps = false;
      continue;
    }
    if (arg === '--light') {
      light = true;
      readingSteps = false;
      continue;
    }
    if (arg === '--list') {
      listOnly = true;
      readingSteps = false;
      continue;
    }
    if (arg === '--base') {
      const value = rawArgs[i + 1];
      if (!value || value.startsWith('--')) {
        return { error: '[invariants] --base needs a git ref.' };
      }
      baseRef = value;
      readingSteps = false;
      i += 1;
      continue;
    }
    if (arg === '--jobs' || arg.startsWith('--jobs=')) {
      const value =
        arg === '--jobs' ? rawArgs[(i += 1)] : arg.slice('--jobs='.length);
      const parsed = Number(value);
      if (!value || !Number.isInteger(parsed) || parsed < 1) {
        return { error: '[invariants] --jobs needs a positive integer.' };
      }
      jobs = parsed;
      readingSteps = false;
      continue;
    }
    if (arg === '--steps') {
      readingSteps = true;
      continue;
    }
    if (arg.startsWith('--')) {
      return { error: `[invariants] unknown flag: ${arg}` };
    }
    if (readingSteps) {
      stepNames.push(arg);
    } else {
      stepNames.push(arg);
    }
  }

  return { affected, baseRef, jobs, light, listOnly, stepNames };
};

const gitLines = (cwd, args) => {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (res.status !== 0) return [];
  return res.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
};

export const detectChangedFiles = (cwd = root, baseRef = null) => {
  const resolvedBase =
    baseRef ||
    gitLines(cwd, ['merge-base', 'HEAD', 'origin/next'])[0] ||
    gitLines(cwd, ['rev-parse', '--verify', 'HEAD~1'])[0] ||
    'HEAD';
  const changed = new Set([
    ...gitLines(cwd, ['diff', '--name-only', resolvedBase]),
    ...gitLines(cwd, ['diff', '--name-only', '--cached']),
    ...gitLines(cwd, ['ls-files', '--others', '--exclude-standard']),
  ]);
  const retargeted = new Set(
    gitLines(cwd, ['diff', '--name-only', '--diff-filter=ADR', resolvedBase])
  );
  return {
    files: [...changed].sort((a, b) => a.localeCompare(b)),
    retargeted: [...retargeted].sort((a, b) => a.localeCompare(b)),
  };
};

export const selectInvariantSteps = ({
  affected = false,
  allSteps = landInvariantSteps,
  files = [],
  privateHalf = true,
  retargeted = [],
  stepNames = [],
} = {}) => {
  const available = allSteps.filter((step) => privateHalf || !step.private);
  if (stepNames.length > 0) {
    const byName = new Map(available.map((step) => [step.name, step]));
    const unknown = stepNames.filter(
      (name) => !allSteps.some((step) => step.name === name)
    );
    if (unknown.length > 0) {
      return {
        error: `[invariants] unknown invariant step(s): ${unknown.join(', ')}`,
        selected: [],
      };
    }
    return {
      error: null,
      selected: stepNames.map((name) => byName.get(name)).filter(Boolean),
    };
  }
  if (!affected) {
    return { error: null, selected: available };
  }
  if (files.length === 0) {
    return { error: null, selected: [] };
  }
  const selected = available.filter((step) =>
    Boolean(step.affected?.(files, retargeted))
  );
  saveRuntimeImports();
  return { error: null, selected };
};

export const commandForInvariant = (step, { light = false } = {}) => {
  if (!light) return step.run;
  if (step.light === true || !step.light) return step.run;
  return step.light;
};

const runOneStep = (step, { cwd, env, light }) => {
  const command = commandForInvariant(step, { light });
  const startedAt = performance.now();
  return new Promise((resolveResult) => {
    const child = spawn('sh', ['-c', command], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const finish = (status) => {
      resolveResult({
        command,
        elapsedMs: Math.round(performance.now() - startedAt),
        name: step.name,
        ok: status === 0,
        output: output.trim(),
        status,
        step,
      });
    };
    child.on('error', (error) => {
      output += `\n${error.message}`;
      finish(1);
    });
    child.on('close', (code) => {
      finish(code ?? 1);
    });
  });
};

export const runInvariants = async ({
  concurrency = DEFAULT_MAX_CONCURRENCY,
  cwd = root,
  env = process.env,
  light = false,
  runner = runOneStep,
  selected = [],
} = {}) => {
  if (selected.length === 0) return { ok: true, results: [] };
  const stepEnv = {
    ...env,
    PATH: prependWorkspaceBinPath(env.PATH, cwd),
  };
  const limit = Math.max(1, Math.min(concurrency, selected.length));
  const results = new Array(selected.length);
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < selected.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await runner(selected[idx], { cwd, env: stepEnv, light });
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return {
    ok: results.every((result) => result.ok),
    results,
  };
};

const main = async () => {
  const parsed = parseRunInvariantsArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    return 1;
  }
  if (parsed.listOnly) {
    for (const step of landInvariantSteps) {
      console.info(step.name);
    }
    return 0;
  }

  const privateHalf = hasPrivateHalf(root);
  const changed =
    parsed.affected && parsed.stepNames.length === 0
      ? detectChangedFiles(root, parsed.baseRef)
      : { files: [], retargeted: [] };

  const { error, selected } = selectInvariantSteps({
    affected: parsed.affected,
    files: changed.files,
    privateHalf,
    retargeted: changed.retargeted,
    stepNames: parsed.stepNames,
  });
  if (error) {
    console.error(error);
    return 1;
  }
  if (selected.length === 0) {
    console.info('[invariants] 0 affected invariant steps.');
    return 0;
  }

  const envCores = Number(process.env.CHECK_CORES);
  const concurrency =
    parsed.jobs ??
    (Number.isInteger(envCores) && envCores > 0
      ? envCores
      : DEFAULT_MAX_CONCURRENCY);

  const startedAt = performance.now();
  const { ok, results } = await runInvariants({
    concurrency,
    cwd: root,
    light: parsed.light,
    selected,
  });
  const totalMs = Math.round(performance.now() - startedAt);

  for (const res of results) {
    const label = res.ok ? 'PASS' : 'FAIL';
    console.info(
      `[invariants] ${label} ${res.name} (${(res.elapsedMs / 1000).toFixed(1)}s)`
    );
    if (!res.ok) {
      if (res.output) console.error(res.output);
      if (res.step.invariant) {
        console.error(`[invariants] invariant: ${res.step.invariant}`);
      }
      if (res.step.fix) {
        console.error(`[invariants] fix: ${res.step.fix}`);
      }
    }
  }

  const passed = results.filter((res) => res.ok).length;
  console.info(
    `[invariants] ${ok ? 'PASSED' : 'FAILED'} (${passed}/${results.length} steps, ${(totalMs / 1000).toFixed(1)}s)`
  );
  return ok ? 0 : 1;
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main();
}
