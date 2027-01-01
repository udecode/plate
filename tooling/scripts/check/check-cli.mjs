import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { root } from './affected.mjs';
import { steps } from './steps.mjs';

export const resolveStepFix = (step, { writing = false } = {}) => {
  if (writing) return null;
  if (step.write) return `${step.write} (or pnpm generate)`;
  if (step.fix) return step.fix;
  if (step.light) {
    const base = step.baseName ?? step.name;
    return `fix the owning module and rerun pnpm check ${base} (bounds: docs/development/formal-checks.md#${base})`;
  }
  return null;
};

export const formatStepFailure = (step, { writing = false } = {}) => {
  const lines = [];
  if (step.invariant) lines.push(`[check] invariant: ${step.invariant}`);
  const fix = resolveStepFix(step, { writing });
  if (fix) lines.push(`[check] fix: ${fix}`);
  return lines;
};

export const selectSteps = (args) => {
  const writing = args.includes('--write');
  const preflight = args.includes('--preflight');
  const names = args.filter((arg) => !arg.startsWith('--'));
  return steps.filter(
    (step) =>
      ((names.length === 0 ? !step.optIn : names.includes(step.name)) ||
        args.includes(step.optIn)) &&
      (!writing || step.write) &&
      (!args.includes('--light') || step.light) &&
      (!preflight || step.preflight)
  );
};

const LAND_SPEED_WARN_MS = 5000;
const LAND_SPEED_FAIL_MS = 15_000;
// Fast bun check typecheck (~5-13s); owner-approved on sync land.
const OWNER_APPROVED_LAND_STEPS = new Set(['www']);

export const legacyHeavyLandSteps = (repoRoot = root) => {
  const file = join(repoRoot, 'tooling/scripts/land-speed-baseline.json');
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf-8'));
    const list =
      data?.['land-speed/heavy-land-step']?.['tooling/scripts/check.mjs'];
    return new Set([
      ...(Array.isArray(list) ? list : []),
      ...OWNER_APPROVED_LAND_STEPS,
    ]);
  } catch {
    return null;
  }
};

export const evaluateLandSpeedGuard = ({
  affected,
  elapsedMs,
  isLoaded,
  legacyHeavy,
  light,
  seconds = Math.round(elapsedMs / 1000),
  status,
  step,
}) => {
  if (
    !affected ||
    light ||
    status !== 0 ||
    !step?.land ||
    OWNER_APPROVED_LAND_STEPS.has(step.name) ||
    legacyHeavy.has(step.name) ||
    isLoaded
  ) {
    return { level: 'ok', message: null };
  }
  if (elapsedMs > LAND_SPEED_FAIL_MS) {
    return {
      level: 'fail',
      message: `[check] land-speed budget exceeded: ${step.name} took ${seconds}s (>15s limit for new land: true checks). Move it to async Local CI (land: false) or optimize under 5s.`,
    };
  }
  if (elapsedMs > LAND_SPEED_WARN_MS) {
    return {
      level: 'warn',
      message: `[check] land-speed warning: ${step.name} took ${seconds}s (>5s target for new land: true checks). Optimize under 5s or move to async Local CI (land: false).`,
    };
  }
  return { level: 'ok', message: null };
};

const ALLOWED_FLAGS = [
  '--affected',
  '--audit',
  '--browser',
  '--build',
  '--compact',
  '--deep',
  '--light',
  '--list',
  '--perf',
  '--preflight',
  '--reads',
  '--write',
];

export const parseCheckCliArgs = (rawArgs) => {
  let baseRef = null;
  let explicitJobs = null;
  const args = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--base') {
      const value = rawArgs[i + 1];
      if (!value || value.startsWith('--')) {
        return { error: '[check] --base needs a git ref.' };
      }
      baseRef = value;
      i += 1;
      continue;
    }
    if (rawArgs[i] === '--jobs' || rawArgs[i].startsWith('--jobs=')) {
      let value;
      if (rawArgs[i] === '--jobs') {
        i += 1;
        value = rawArgs[i];
      } else {
        value = rawArgs[i].slice('--jobs='.length);
      }
      const parsed = Number(value);
      if (!value || !Number.isInteger(parsed) || parsed < 1) {
        return { error: '[check] --jobs needs a positive integer.' };
      }
      explicitJobs = parsed;
      continue;
    }
    args.push(rawArgs[i]);
  }

  const unknownFlags = args.filter(
    (arg) => arg.startsWith('--') && !ALLOWED_FLAGS.includes(arg)
  );
  if (unknownFlags.length > 0) {
    return {
      error: `[check] unknown flag: ${unknownFlags.join(', ')}. Flags: ${ALLOWED_FLAGS.join(', ')}.`,
    };
  }

  const writing = args.includes('--write');
  const names = args.filter((arg) => !arg.startsWith('--'));
  if (args.includes('--list')) {
    return { listOnly: true };
  }

  const unknown = names.filter(
    (name) => !steps.some((step) => step.name === name)
  );
  if (unknown.length > 0) {
    return {
      error: `[check] unknown step: ${unknown.join(', ')}. Run pnpm check --list.`,
    };
  }

  const optIns = args.filter((arg) => steps.some((step) => step.optIn === arg));
  if (writing && optIns.length > 0) {
    return {
      error: `[check] ${optIns.join(' and ')} runs a step with no writer; run it without --write.`,
    };
  }

  const affected = args.includes('--affected');
  if (baseRef && !affected) {
    return { error: '[check] --base needs --affected.' };
  }
  if (affected && (writing || optIns.length > 0 || names.length > 0)) {
    return {
      error:
        '[check] --affected picks its own steps; run it without step names, --write, --audit, --build, --browser or --reads.',
    };
  }

  const deep = args.includes('--deep');
  if (deep && (affected || writing || optIns.length > 0 || names.length > 0)) {
    return {
      error:
        '[check] --deep runs every step that --build --browser runs; run it without --affected, step names, --write, --audit, --build, --browser or --reads.',
    };
  }

  const light = args.includes('--light');
  const preflight = args.includes('--preflight');
  const heavy = names.filter(
    (name) => !steps.find((step) => step.name === name).light
  );
  if (light && (deep || preflight || writing || optIns.length > 0)) {
    return {
      error:
        '[check] --light runs the light bound of the formal checks it names, of affected active formal checks with --affected, or of every one; run it without --deep, --preflight, --write, --audit, --build, --browser or --reads.',
    };
  }
  if (light && heavy.length > 0) {
    return {
      error: `[check] ${heavy.join(', ')} has no light bound. Steps with one: ${steps
        .filter((step) => step.light)
        .map((step) => step.name)
        .join(', ')}.`,
    };
  }
  if (preflight && (deep || writing || optIns.length > 0)) {
    return {
      error:
        '[check] --preflight runs fast SOTA/pre-land contract, DAG, bundle, and surface checks (optionally narrowed with --affected); run it without --deep, --light, --write, --audit, --build, --browser or --reads.',
    };
  }
  const nonPreflight = preflight
    ? names.filter(
        (name) => !steps.find((step) => step.name === name).preflight
      )
    : [];
  if (nonPreflight.length > 0) {
    return {
      error: `[check] ${nonPreflight.join(', ')} is not a --preflight step. Steps in --preflight: ${steps
        .filter((step) => step.preflight)
        .map((step) => step.name)
        .join(', ')}.`,
    };
  }

  return {
    affected,
    args,
    baseRef,
    compact: args.includes('--compact'),
    deep,
    explicitJobs,
    light,
    names,
    preflight,
    writing,
  };
};
