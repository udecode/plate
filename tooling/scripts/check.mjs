import { spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { constants as osConstants, cpus, loadavg, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  prepareWwwBrowserPrereqs,
  startSharedWwwBrowserServer,
} from '../../apps/www/scripts/www-browser-server.mjs';
import { freshRun, openCache } from './check-cache.mjs';
import {
  ensureStandaloneLockfiles,
  installLockfile,
  INTERRUPTED,
  lockfileInstalled,
  stepLogger,
  typicalSeconds,
} from './check-steps.mjs';
import {
  computeCheckConcurrency,
  formatCompactFailureOutput,
  GLOBAL_PATHS,
  LOCKFILE,
  lockfileReach,
  matches,
  prependWorkspaceBinPath,
  RESOLVER_CONFIG,
  root,
  saveRuntimeImports,
  toolingReach,
} from './check/affected.mjs';
import { ensureUpfrontDistBuilds, schedule } from './check/scheduler.mjs';
import {
  computeTestShadowSelection as computeShadow,
  detectShadowMissedFailures,
  extractFailingTestFiles,
  fastTestSuiteFiles,
  formatShadowTelemetry,
  resolveShadowBase,
} from './check/shadow.mjs';
import {
  activeFormalSteps,
  deepSteps,
  manualOnly,
  steps,
} from './check/steps.mjs';
import { createIsolatedTempRoot, isolatedTempEnv } from './isolated-tmpdir.mjs';
import { changedSince, hasPrivateHalf } from './private-files.mjs';
import { ensureSharedPlaywrightBrowserPool } from './shared-playwright-browser.mjs';
import { workerBudget } from './worker-budget.mjs';

export {
  activeFormalSteps,
  deepSteps,
  detectShadowMissedFailures,
  extractFailingTestFiles,
  formatShadowTelemetry,
  manualOnly,
  resolveShadowBase,
  schedule,
  steps,
};

/**
 * Active Local CI formal checks in `check.mjs` whose script or import closure
 * reaches any of `files`. Ignores resolver configs and `.gitprivate` so callers
 * such as `relapse.mjs` test real product coverage rather than global retargets.
 */
export const matchingFormalChecks = (files) => {
  const scoped = files.filter(
    (file) => !RESOLVER_CONFIG.test(file) && file !== '.gitprivate'
  );
  if (scoped.length === 0) return [];
  const matched = activeFormalSteps
    .filter((step) => Boolean(step.affected?.(scoped, [])))
    .map((step) => step.name);
  saveRuntimeImports();
  return matched;
};

const resolveStepFix = (step, { writing = false } = {}) => {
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
  const names = args.filter((arg) => !arg.startsWith('--'));
  return steps.filter(
    (step) =>
      ((names.length === 0 ? !step.optIn : names.includes(step.name)) ||
        args.includes(step.optIn)) &&
      (!writing || step.write) &&
      (!args.includes('--light') || step.light)
  );
};

const rootScripts = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')
).scripts;
const expand = (command, seen = new Set()) => {
  const parts = [command];
  for (const [, name] of command.matchAll(/pnpm (?:run )?([\w:.-]+)/gu)) {
    if (!rootScripts[name] || seen.has(name)) continue;
    seen.add(name);
    parts.push(expand(rootScripts[name], seen));
  }
  return parts.join('\n');
};

const expandedTokens = new Map();
const commandTokens = (command) => {
  let tokens = expandedTokens.get(command);
  if (!tokens) {
    tokens = new Set(
      expand(command)
        .split(/[\s"'`;&|()]+/u)
        .filter(Boolean)
        .map((token) => basename(token))
    );
    expandedTokens.set(command, tokens);
  }
  return tokens;
};

/**
 * @returns {(step: object) => null | true | string[]} what a change to
 *   `files` needs from a step: nothing, its whole run, or the files to run
 *   it on
 */
const needs = (files, retargeted, versions) => {
  const manifests = files.includes(LOCKFILE)
    ? lockfileReach(versions?.(LOCKFILE))
    : [];
  const reached = [...files, ...(manifests ?? [])];
  const everything =
    manifests === null ||
    reached.some((file) => GLOBAL_PATHS.some((path) => matches(path, file)));
  let called;
  const calls = (step) => {
    called ??= new Set(
      files.flatMap((file) =>
        [...(toolingReach(file)?.scripts ?? [])].map((script) =>
          basename(script)
        )
      )
    );
    if (called.size === 0) return false;
    const tokens = commandTokens(step.run);
    for (const script of called) {
      if (tokens.has(script)) return true;
    }
    return false;
  };
  return (step) => {
    if (!step.affected) return true;
    if (files.length === 0) return null;
    if ((everything || calls(step)) && !step.onlyAffectedFiles) return true;
    const hit = step.affected(reached, retargeted, versions);
    if (!Array.isArray(hit)) return hit ? true : null;
    return hit.length > 0 ? hit : null;
  };
};
const commandFor = (step, need) =>
  Array.isArray(need)
    ? `${step.scopedRun ?? step.run} ${need.map((file) => `'${file}'`).join(' ')}`
    : step.run;

/**
 * Command a single step needs for a change to `files`, or null when skipped.
 * Evaluates only `step`, avoiding unrelated steps' affected rules.
 */
export const planStepAffected = (
  step,
  files,
  retargeted = [],
  versions = () => null
) => {
  const needed = needs(files, retargeted, versions)(step);
  return needed === null ? null : commandFor(step, needed);
};

export const computeTestShadowSelection = (files, options = {}) =>
  computeShadow(files, { commandTokens, steps, ...options });

/** The base that covers `step`, or else the narrowest need its bases leave. */
const planStep = (step, bases) => {
  let need = true;
  let needBase = null;
  // Tracing a changed tooling script to its callers reads every source, so
  // the base with the fewest changed files goes first and usually covers.
  const fewest = bases.toSorted((a, b) => a.files.length - b.files.length);
  for (const base of fewest) {
    if (base.kind === 'exact') return { cover: base };
    const needed = needs(base.files, base.retargeted, base.versions)(step);
    if (needed === null) return { cover: base };
    if (
      Array.isArray(needed) &&
      (!Array.isArray(need) || needed.length < need.length)
    ) {
      need = needed;
      needBase = base;
    } else if (!Array.isArray(need) && needBase === null) {
      needBase = base;
    }
  }
  return { base: needBase, need };
};

/**
 * Each default step with the command a change to `files` needs, or null.
 * `versions` gives a changed file's text before and after, as a cache base
 * does.
 */
export const planAffected = (files, retargeted = [], versions = () => null) => {
  const need = needs(files, retargeted, versions);
  return steps
    .filter((step) => !step.optIn)
    .map((step) => {
      const needed = need(step);
      return {
        step,
        command: needed === null ? null : commandFor(step, needed),
      };
    });
};

const LAND_SPEED_WARN_MS = 5000;
const LAND_SPEED_FAIL_MS = 15_000;
// Fast bun check typecheck (~5-13s); owner-approved on sync land.
const OWNER_APPROVED_LAND_STEPS = new Set(['www']);

const legacyHeavyLandSteps = (repoRoot = root) => {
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

const FRESH_ENV = {
  PLITE_BROWSER_FORCE_PROOF: '1',
  PLITE_PROOF_FORCE_BUILD: '1',
};

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

const resolveStepTimeoutMs = (step) => {
  if (typeof step.timeoutMs === 'number' && step.timeoutMs > 0) {
    return step.timeoutMs;
  }
  const envVal = Number(process.env.PLATE_STEP_TIMEOUT_MS);
  return Number.isFinite(envVal) && envVal > 0
    ? envVal
    : DEFAULT_STEP_TIMEOUT_MS;
};

const killStepGroup = (child, signal) => {
  if (!child.pid) return;
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Child already exited.
    }
  }
};

export const buildStepEnv = (baseEnv, tmpDir, hostTmpdir) => ({
  ...isolatedTempEnv(baseEnv, tmpDir),
  PLITE_BROWSER_LOCK_DIR:
    baseEnv.PLITE_BROWSER_LOCK_DIR ?? join(hostTmpdir, 'plite-browser-lock'),
});

const runStep = (
  step,
  command,
  {
    baseEnv = process.env,
    cores,
    extraEnv,
    forceBuild,
    fresh,
    log,
    running,
    watchMemory,
    writing,
  }
) => {
  const started = Date.now();
  const watch = !writing && step.unchangedFiles;
  const before = watch && step.unchangedFiles();
  const output = openSync(log, 'w');
  const freshEnv = fresh
    ? forceBuild
      ? FRESH_ENV
      : { PLITE_BROWSER_FORCE_PROOF: '1' }
    : {};
  const env = {
    ...baseEnv,
    ...extraEnv,
    ...freshEnv,
    CHECK_CORES: String(cores),
    TURBO_DAEMON: 'false',
  };
  env.PATH = prependWorkspaceBinPath(env.PATH, root);
  const child = spawn('bash', ['-o', 'pipefail', '-c', command], {
    cwd: root,
    detached: process.platform !== 'win32',
    env,
    stdio: ['ignore', output, output],
  });
  closeSync(output);
  running.add(child);
  const unwatch = watchMemory(child.pid, {
    stopped: (text) => appendFileSync(log, `\n[check] ${step.name} ${text}\n`),
  });
  const timeoutMs = resolveStepTimeoutMs(step);
  let timedOut = false;
  let forceKillTimer = null;
  const stepTimer = setTimeout(() => {
    timedOut = true;
    appendFileSync(
      log,
      `\n[check] ${step.name} timed out after ${Math.round(timeoutMs / 1000)}s; terminating process group.\n`
    );
    killStepGroup(child, 'SIGTERM');
    forceKillTimer = setTimeout(() => killStepGroup(child, 'SIGKILL'), 5000);
    forceKillTimer.unref();
  }, timeoutMs);
  stepTimer.unref();

  return new Promise((resolveStep) => {
    const finish = (code) => {
      if (!running.delete(child)) return;
      clearTimeout(stepTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      unwatch();
      let status = timedOut ? 124 : code;
      if (status === 0 && watch && step.unchangedFiles() !== before) {
        appendFileSync(
          log,
          `[check] ${step.name} changed files under packages/.\n`
        );
        status = 1;
      }
      const elapsedMs = Date.now() - started;
      resolveStep({
        elapsedMs,
        seconds: Math.round(elapsedMs / 1000),
        status,
        timedOut,
      });
    };
    child.once('error', (error) => {
      appendFileSync(log, `${error.message}\n`);
      finish(1);
    });
    child.once('exit', (code) => finish(code ?? 1));
  });
};

const main = async () => {
  const rawArgs = process.argv.slice(2);
  let baseRef = null;
  let explicitJobs = null;
  const args = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--base') {
      const value = rawArgs[i + 1];
      if (!value || value.startsWith('--')) {
        console.error('[check] --base needs a git ref.');
        return 1;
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
        console.error('[check] --jobs needs a positive integer.');
        return 1;
      }
      explicitJobs = parsed;
      continue;
    }
    args.push(rawArgs[i]);
  }
  const flags = [
    '--affected',
    '--audit',
    '--browser',
    '--build',
    '--compact',
    '--deep',
    '--fuzz',
    '--light',
    '--list',
    '--perf',
    '--reads',
    '--write',
  ];
  const unknownFlags = args.filter(
    (arg) => arg.startsWith('--') && !flags.includes(arg)
  );
  if (unknownFlags.length > 0) {
    console.error(
      `[check] unknown flag: ${unknownFlags.join(', ')}. Flags: ${flags.join(', ')}.`
    );
    return 1;
  }
  const writing = args.includes('--write');
  const names = args.filter((arg) => !arg.startsWith('--'));
  if (args.includes('--list')) {
    for (const step of steps) {
      console.info(
        `${step.name}\t${step.run}${step.optIn ? `\t(opt-in: ${step.optIn} or by name)` : ''}${step.light === true ? '\t(--light: the gate)' : step.light ? `\t(--light: ${step.light})` : ''}`
      );
    }
    return 0;
  }
  const unknown = names.filter(
    (name) => !steps.some((step) => step.name === name)
  );
  if (unknown.length > 0) {
    console.error(
      `[check] unknown step: ${unknown.join(', ')}. Run pnpm check --list.`
    );
    return 1;
  }
  const optIns = args.filter((arg) => steps.some((step) => step.optIn === arg));
  if (writing && optIns.length > 0) {
    console.error(
      `[check] ${optIns.join(' and ')} runs a step with no writer; run it without --write.`
    );
    return 1;
  }
  const affected = args.includes('--affected');
  if (baseRef && !affected) {
    console.error('[check] --base needs --affected.');
    return 1;
  }
  if (affected && (writing || optIns.length > 0 || names.length > 0)) {
    console.error(
      '[check] --affected picks its own steps; run it without step names, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  const deep = args.includes('--deep');
  if (deep && (affected || writing || optIns.length > 0 || names.length > 0)) {
    console.error(
      '[check] --deep runs every step that --build --browser runs; run it without --affected, step names, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  const light = args.includes('--light');
  const heavy = names.filter(
    (name) => !steps.find((step) => step.name === name).light
  );
  if (light && (deep || writing || optIns.length > 0)) {
    console.error(
      '[check] --light runs the light bound of the formal checks it names, of affected active formal checks with --affected, or of every one; run it without --deep, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  if (light && heavy.length > 0) {
    console.error(
      `[check] ${heavy.join(', ')} has no light bound. Steps with one: ${steps
        .filter((step) => step.light)
        .map((step) => step.name)
        .join(', ')}.`
    );
    return 1;
  }

  if (lockfileInstalled(root) === false) {
    console.info(
      `[check] ${LOCKFILE} differs from the lockfile pnpm last installed; installing it.`
    );
    const failure = installLockfile(root);
    if (failure !== null) {
      console.error(
        `[check] pnpm install failed, so the steps would run against stale node_modules:\n${failure}`
      );
      return 1;
    }
  }

  let chosen = affected
    ? steps.filter((step) => !step.optIn && (!light || step.light))
    : deep
      ? deepSteps
      : selectSteps(args);
  if (affected && !light) {
    const later = chosen.filter((step) => !step.land);
    if (later.length > 0) {
      console.info(
        `  skip ${later.map((step) => step.name).join(', ')}: Local CI runs them on next after landing`
      );
    }
    chosen = chosen.filter((step) => step.land);
  }
  chosen = chosen.filter((step) => {
    if (!step.partOf) return true;
    const owners = Array.isArray(step.partOf) ? step.partOf : [step.partOf];
    return !owners.every((name) => chosen.some((other) => other.name === name));
  });
  if (!hasPrivateHalf(root)) {
    const asked = chosen.filter(
      (step) =>
        step.private && (names.includes(step.name) || args.includes(step.optIn))
    );
    if (asked.length > 0) {
      console.error(
        `[check] ${asked.map((step) => step.name).join(', ')} reads udecode/plate-private's files, which this checkout does not have; in a team clone, node tooling/scripts/git-private.mjs start puts them on disk.`
      );
      return 1;
    }
    for (const step of chosen.filter((entry) => entry.private)) {
      console.info(
        `  skip ${step.name}: it reads udecode/plate-private's files`
      );
    }
    chosen = chosen.filter((step) => !step.private);
  }
  // A light pass is a pass of its own command, logged under its own name, so
  // it never covers a full run or moves the step's typical time.
  if (light) {
    chosen = chosen.map((step) => ({
      ...step,
      baseName: step.name,
      name: `${step.name} --light`,
      run: step.light === true ? step.run : step.light,
    }));
  }
  const fresh = freshRun(process.env);
  const landing = process.env.PSTACK_LAND_CHECK === '1';
  const logStep = stepLogger(root, { affected, deep, fresh, landing });
  const near = affected || deep;
  const cache = openCache(root, { fresh: writing || fresh });
  const selected = [];
  for (const step of chosen) {
    const scope = {
      command: expand(step.run),
      filesOnly: step.filesOnly,
      key: step.key,
      name: step.name,
    };
    const {
      base,
      cover: covered,
      need,
    } = planStep(
      step,
      cache.bases(scope, { baseRef, mergeBase: affected, near })
    );
    const ran = Array.isArray(need) ? { ...scope, tests: need } : scope;
    const cover =
      covered ??
      (ran === scope ? null : planStep(step, cache.bases(ran, { near })).cover);
    if (cover) {
      console.info(
        `  skip ${step.name}: ${cover.label}${cover.files.length > 0 ? `, and none of the ${cover.files.length} files changed since reaches it` : ''}`
      );
      logStep({ step: step.name, covered: cover.label });
      continue;
    }
    let shadow = null;
    if (step.name === 'test' && !writing) {
      const fastFiles = fastTestSuiteFiles();
      const shadowEligibleCount = fastFiles.length;
      const noBase = () => ({
        reachedFiles: null,
        selectedFiles: null,
        shadowBase: null,
        shadowEligibleCount,
        shadowFallback: 'no-base',
        shadowSelected: fastFiles.length,
        shadowTotal: fastFiles.length,
      });
      if (affected) {
        if (Array.isArray(need)) {
          const fastSet = new Set(fastFiles);
          const reachedFiles = [...need].sort((a, b) => a.localeCompare(b));
          const selectedFiles = reachedFiles.filter((file) =>
            fastSet.has(file)
          );
          shadow = {
            reachedFiles,
            selectedFiles,
            shadowBase: resolveShadowBase(root, { affected, base, baseRef }),
            shadowEligibleCount,
            shadowFallback: null,
            shadowSelected: selectedFiles.length,
            shadowTotal: fastFiles.length,
          };
        } else if (base) {
          const computed = computeTestShadowSelection(base.files, {
            fastFiles,
            versions: base.versions,
          });
          shadow =
            computed.shadowFallback === null
              ? noBase()
              : {
                  ...computed,
                  shadowBase: resolveShadowBase(root, {
                    affected,
                    base,
                    baseRef,
                  }),
                  shadowEligibleCount,
                };
        } else {
          shadow = noBase();
        }
      } else {
        const diffFiles = changedSince(root, 'HEAD~1');
        shadow =
          diffFiles === null
            ? noBase()
            : {
                ...computeTestShadowSelection(diffFiles, { fastFiles }),
                shadowBase: resolveShadowBase(root, { affected }),
                shadowEligibleCount,
              };
      }
    }
    let effectiveNeed = need;
    if (
      step.name === 'test' &&
      affected &&
      !writing &&
      Array.isArray(need) &&
      shadow &&
      shadow.shadowFallback === null
    ) {
      if (shadow.selectedFiles.length === 0) {
        console.info(
          `  skip test: all ${need.length} reached test file(s) are in the slow lane for Local CI`
        );
        logStep({
          covered: 'slow-lane-only',
          step: step.name,
          ...formatShadowTelemetry(shadow, '', { exit: 0, root }),
        });
        continue;
      }
      effectiveNeed = shadow.selectedFiles;
    }
    selected.push({
      command: writing ? step.write : commandFor(step, effectiveNeed),
      scope: ran,
      shadow,
      step,
    });
  }
  saveRuntimeImports();
  const hostTmpdir = tmpdir();
  const checkTmp = createIsolatedTempRoot({
    prefix: 'plate-check-',
    subdirs: ['logs', 'tmp'],
  });
  const { logs } = checkTmp.dirs;
  const stepBaseEnv = buildStepEnv(process.env, checkTmp.dirs.tmp, hostTmpdir);
  const compact = args.includes('--compact');
  const group = Boolean(process.env.GITHUB_ACTIONS);
  const results = new Map();
  const hasExplicitConcurrency =
    explicitJobs !== null ||
    Boolean(process.env.CHECK_JOBS) ||
    Boolean(process.env.CHECK_CORES);
  const share = hasExplicitConcurrency
    ? computeCheckConcurrency({ env: process.env, jobs: explicitJobs })
    : Math.min(workerBudget(), computeCheckConcurrency({ env: process.env }));
  const typical = typicalSeconds(root);
  // Writers can read each other's output, so --write keeps one step at a time.
  let budget = 1;
  const proofPath = join(root, '.agents', 'pstack', 'proof.mjs');
  const { reserve, watchMemory } = existsSync(proofPath)
    ? await import(pathToFileURL(proofPath).href)
    : {
        reserve: () => () => {},
        watchMemory: () => () => {},
      };
  const running = new Set();
  let interrupted = 0;
  // Steps share this process group, so a terminal's or supervisor's signal to
  // the group reaches each of them; this passes on one sent to this process.
  const stop = (signal) => {
    interrupted ||= 128 + osConstants.signals[signal];
    for (const child of running) killStepGroup(child, signal);
  };
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, stop);
  const recordsPasses = selected.some(({ scope }) => scope.key);
  if (recordsPasses) cache.watch();
  const enforceCleanTree =
    !writing &&
    Boolean(
      process.env.CI ||
      process.env.PLATE_CHECK_RUN ||
      process.env.PLATE_CHECK_DIRTY_GATE === '1'
    );
  const initialUntracked = enforceCleanTree ? cache.untrackedFiles() : null;
  const needsSharedBrowser =
    !writing && selected.some(({ step }) => step.optIn === '--browser');
  const isWwwBrowserStep = (step) =>
    step.optIn === '--browser' &&
    step.name.startsWith('www-') &&
    step.name.endsWith('-browser');
  const needsSharedWwwServer =
    !writing &&
    !process.env.PLAYWRIGHT_BASE_URL &&
    selected.filter(({ step }) => isWwwBrowserStep(step)).length >= 2;
  let sharedBrowserPool = null;
  let sharedWwwServer = null;
  let sharedWwwServerPromise = null;
  let preparedWwwPrereqs = false;
  let forcedWwwBrowserBuild = false;
  let firstFailure = null;
  let forcedPliteBuild = false;
  const prebuiltDist = new Set();
  const prebuiltDistEnv = () =>
    prebuiltDist.size > 0
      ? {
          PLATE_DIST_PREBUILT: [...prebuiltDist]
            .sort((a, b) => a.localeCompare(b))
            .join(','),
        }
      : {};
  const ensureSharedWwwServer = () => {
    if (!needsSharedWwwServer) return Promise.resolve(null);
    if (sharedWwwServer) return Promise.resolve(sharedWwwServer);
    if (!sharedWwwServerPromise) {
      const forceWwwBuild = fresh && !forcedWwwBrowserBuild;
      if (forceWwwBuild) forcedWwwBrowserBuild = true;
      sharedWwwServerPromise = startSharedWwwBrowserServer({
        appRoot: join(root, 'apps/www'),
        env: {
          ...stepBaseEnv,
          ...prebuiltDistEnv(),
          ...(preparedWwwPrereqs
            ? {
                PLATE_WWW_PREREQS_READY: '1',
                PLATE_WWW_SKIP_REGISTRY_BUILD: '1',
              }
            : {}),
          ...(forceWwwBuild ? { PLATE_WWW_BROWSER_FORCE_BUILD: '1' } : {}),
        },
      }).then((server) => {
        sharedWwwServer = server;
        return server;
      });
    }
    return sharedWwwServerPromise;
  };
  const legacyHeavy =
    affected && !light && !writing ? legacyHeavyLandSteps(root) : null;
  const enforceLandSpeed = legacyHeavy !== null;
  const start = async ({ command, scope, shadow, step }) => {
    console.info(`[check] ${step.name} started`);
    const log = join(logs, `${step.name}.log`);
    const isWwwStep = isWwwBrowserStep(step);
    const wwwServer = isWwwStep ? await ensureSharedWwwServer() : null;
    cache.begin(step.name);
    const usesPliteBuild = step.holds?.includes('apps/plite/out');
    const forceBuild = fresh && (!usesPliteBuild || !forcedPliteBuild);
    if (usesPliteBuild && forceBuild) forcedPliteBuild = true;
    const forceWwwBuild =
      isWwwStep && !wwwServer && fresh && !forcedWwwBrowserBuild;
    if (forceWwwBuild) forcedWwwBrowserBuild = true;
    const stepExtraEnv = {
      ...prebuiltDistEnv(),
      ...(isWwwStep && preparedWwwPrereqs
        ? {
            PLATE_WWW_PREREQS_READY: '1',
            PLATE_WWW_SKIP_REGISTRY_BUILD: '1',
          }
        : {}),
      ...(forceWwwBuild ? { PLATE_WWW_BROWSER_FORCE_BUILD: '1' } : {}),
      ...(step.optIn === '--browser'
        ? {
            ...(sharedBrowserPool ? sharedBrowserPool.env : {}),
            ...(wwwServer ? wwwServer.env : {}),
          }
        : {}),
    };
    const result = await runStep(step, command, {
      baseEnv: stepBaseEnv,
      cores: Math.min(step.cores ?? 1, budget),
      extraEnv: Object.keys(stepExtraEnv).length > 0 ? stepExtraEnv : undefined,
      forceBuild,
      fresh,
      log,
      running,
      watchMemory,
      writing,
    });
    const reason = cache.end(step.name);
    const landSpeedGuard = interrupted
      ? { level: 'ok', message: null }
      : evaluateLandSpeedGuard({
          affected: enforceLandSpeed,
          elapsedMs: result.elapsedMs,
          isLoaded: loadavg()[0] >= cpus().length,
          legacyHeavy,
          light,
          seconds: result.seconds,
          status: result.status,
          step,
        });
    if (landSpeedGuard.level === 'fail') {
      result.status = 1;
    }
    results.set(step.name, result);
    const logOutput = readFileSync(log, 'utf-8');
    const exit = interrupted ? INTERRUPTED : result.status;
    const shadowTelemetry =
      shadow && step.name === 'test'
        ? formatShadowTelemetry(shadow, logOutput, { exit, root })
        : {};
    logStep({
      cores: Math.min(step.cores ?? 1, budget),
      exit,
      seconds: result.seconds,
      step: step.name,
      ...shadowTelemetry,
    });
    // pnpm exits 0 when an interrupt stops its script, so a step that ends
    // after one never counts as passed.
    if (!interrupted && result.status !== 0) {
      firstFailure ??= step.name;
    } else if (!interrupted) {
      cache.record(scope, result.seconds, reason);
    }
    if (compact && !interrupted && result.status === 0) {
      rmSync(log, { force: true });
      console.info(`[check] ${step.name} ok in ${result.seconds}s`);
      if (landSpeedGuard.level === 'warn') {
        console.warn(landSpeedGuard.message);
      }
      return;
    }
    if (group) console.info(`::group::${step.name}`);
    console.info(`${group ? '' : '\n'}[check] ${step.name}: ${command}`);
    process.stdout.write(
      compact && !interrupted && result.status !== 0
        ? formatCompactFailureOutput(logOutput)
        : logOutput
    );
    rmSync(log, { force: true });
    const state = interrupted
      ? 'interrupted'
      : result.status === 0
        ? 'ok'
        : `failed (exit ${result.status})`;
    console.info(`[check] ${step.name} ${state} in ${result.seconds}s`);
    if (landSpeedGuard.level === 'fail') {
      console.error(landSpeedGuard.message);
    } else if (landSpeedGuard.level === 'warn') {
      console.warn(landSpeedGuard.message);
    }
    if (!interrupted && result.status !== 0) {
      for (const line of formatStepFailure(step, { writing })) {
        console.info(line);
      }
    }
    if (group) console.info('::endgroup::');
  };
  const stopped = () =>
    interrupted !== 0 || (affected && firstFailure !== null);
  try {
    if (selected.some(({ step }) => step.standaloneLockfiles)) {
      const standalone = ensureStandaloneLockfiles(root, {
        env: stepBaseEnv,
        onInstall: (dir) =>
          console.info(
            `[check] ${relative(root, dir)}/${LOCKFILE} is missing or out of date in node_modules; installing it.`
          ),
      });
      if (standalone !== null) {
        console.error(
          `[check] pnpm install in ${relative(root, standalone.dir)} failed, so the steps would run against missing or stale node_modules:\n${standalone.output}`
        );
        return 1;
      }
    }
    if (needsSharedBrowser) {
      sharedBrowserPool = await ensureSharedPlaywrightBrowserPool({
        baseEnv: stepBaseEnv,
        env: stepBaseEnv,
      });
    }
    if (writing) {
      for (const entry of selected) {
        if (stopped()) break;
        await start(entry);
      }
    } else {
      const tiers = affected
        ? [
            selected.filter(({ step }) => step.quick),
            selected.filter(({ step }) => !step.quick),
          ]
        : [selected];
      // Each tier asks the pool for only the cores its own steps use, so a
      // landing whose change reaches only the quick steps waits for one or two.
      for (const tier of tiers.filter((entries) => entries.length > 0)) {
        if (stopped()) break;
        budget = Math.min(
          share,
          tier.reduce(
            (sum, { step }) => sum + Math.min(step.cores ?? 1, share),
            0
          )
        );
        const release = reserve(budget, 'pnpm check');
        try {
          const upfront = await ensureUpfrontDistBuilds({
            entries: tier,
            env: stepBaseEnv,
            fresh,
            prebuiltDist,
            root,
            running,
          });
          if (!upfront.ok) {
            if (!interrupted) {
              console.error(
                `[check] upfront dist build failed (exit ${upfront.status}).`
              );
            }
            return interrupted || upfront.status || 1;
          }
          if (
            !process.env.PLAYWRIGHT_BASE_URL &&
            !preparedWwwPrereqs &&
            tier.some(({ step }) => isWwwBrowserStep(step))
          ) {
            let activePrereqChild = null;
            const prereqsOk = await prepareWwwBrowserPrereqs({
              appRoot: join(root, 'apps/www'),
              env: { ...stepBaseEnv, ...prebuiltDistEnv() },
              onActiveChild: (child) => {
                if (activePrereqChild) running.delete(activePrereqChild);
                activePrereqChild = child;
                if (child) running.add(child);
              },
            });
            if (activePrereqChild) running.delete(activePrereqChild);
            if (!prereqsOk || interrupted) {
              return interrupted || 1;
            }
            preparedWwwPrereqs = true;
          }
          await schedule(tier, budget, start, stopped, typical);
        } finally {
          release();
        }
      }
    }
  } finally {
    for (const signal of signals) process.removeListener(signal, stop);
    if (sharedWwwServerPromise) {
      await sharedWwwServerPromise.catch(() => {});
    }
    await sharedWwwServer?.close();
    await sharedBrowserPool?.close();
    checkTmp.cleanup();
  }
  if (interrupted) return interrupted;
  const { dropped } = cache.flush();
  if (dropped) console.info(`[check] ${dropped}.`);

  const leakedUntracked = initialUntracked
    ? cache.leakedUntrackedFiles(initialUntracked)
    : [];
  if (leakedUntracked.length > 0) {
    console.error(
      `[check] non-writing check run left ${leakedUntracked.length} untracked file(s) in checkout: ${leakedUntracked.join(', ')}`
    );
  }

  console.info('\n[check] summary');
  let failed = leakedUntracked.length > 0 ? 1 : 0;
  for (const { step } of selected) {
    if (!results.has(step.name)) {
      console.info(
        `  ${step.name.padEnd(20)}     -  not started: ${firstFailure} failed first`
      );
      continue;
    }
    const { seconds, status } = results.get(step.name);
    const fix = resolveStepFix(step, { writing });
    if (status !== 0) failed += 1;
    const state =
      status === 0
        ? 'ok'
        : `failed (exit ${status})${fix ? `; fix: ${fix}` : ''}`;
    console.info(
      `  ${step.name.padEnd(20)} ${String(seconds).padStart(4)}s  ${state}`
    );
    if (status !== 0 && step.invariant) {
      console.info(`    invariant: ${step.invariant}`);
    }
  }
  if (failed > 0) {
    const unstarted = selected.length - results.size;
    console.error(
      `[check] ${failed} of ${selected.length} steps failed${unstarted > 0 ? `, and ${unstarted} did not start` : ''}.`
    );
    return 1;
  }
  const covered = chosen.length - selected.length;
  console.info(
    `[check] all ${selected.length} steps passed${covered > 0 ? `; ${covered} skipped on an earlier pass` : ''}.`
  );
  return 0;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // exitCode instead of exit, so the step logs written to a pipe drain first.
  void main().then((code) => {
    process.exitCode = code;
  });
}
