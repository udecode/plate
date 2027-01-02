import { spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';

import { INTERRUPTED } from '../check-steps.mjs';
import { isolatedTempEnv } from '../isolated-tmpdir.mjs';
import {
  formatCompactFailureOutput,
  prependWorkspaceBinPath,
  root,
} from './affected.mjs';
import {
  evaluateLandSpeedGuard,
  formatStepFailure,
  resolveStepFix,
} from './check-cli.mjs';
import { formatShadowTelemetry } from './shadow.mjs';

const FRESH_ENV = {
  PLITE_BROWSER_FORCE_PROOF: '1',
  PLITE_PROOF_FORCE_BUILD: '1',
};

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

export const resolveStepTimeoutMs = (step) => {
  if (typeof step.timeoutMs === 'number' && step.timeoutMs > 0) {
    return step.timeoutMs;
  }
  const envVal = Number(process.env.PLATE_STEP_TIMEOUT_MS);
  return Number.isFinite(envVal) && envVal > 0
    ? envVal
    : DEFAULT_STEP_TIMEOUT_MS;
};

export const killStepGroup = (child, signal) => {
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

export const runStep = (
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

export const logStepCompletion = ({
  budget,
  cache,
  command,
  compact,
  enforceLandSpeed,
  group,
  interrupted,
  legacyHeavy,
  light,
  log,
  logStep,
  reason,
  result,
  results,
  scope,
  shadow,
  step,
  writing,
}) => {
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
  if (landSpeedGuard.level === 'fail') result.status = 1;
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
  const failed = !interrupted && result.status !== 0;
  if (!interrupted && !failed) {
    cache.record(scope, result.seconds, reason);
  }
  if (compact && !interrupted && result.status === 0) {
    rmSync(log, { force: true });
    console.info(`[check] ${step.name} ok in ${result.seconds}s`);
    if (landSpeedGuard.level === 'warn') console.warn(landSpeedGuard.message);
    return failed;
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
  if (landSpeedGuard.level === 'fail') console.error(landSpeedGuard.message);
  else if (landSpeedGuard.level === 'warn') {
    console.warn(landSpeedGuard.message);
  }
  if (failed) {
    for (const line of formatStepFailure(step, { writing })) {
      console.info(line);
    }
  }
  if (group) console.info('::endgroup::');
  return failed;
};

export const reportCheckSummary = ({
  chosenCount,
  firstFailure,
  leakedUntracked,
  results,
  selected,
  writing,
}) => {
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
  const covered = chosenCount - selected.length;
  console.info(
    `[check] all ${selected.length} steps passed${covered > 0 ? `; ${covered} skipped on an earlier pass` : ''}.`
  );
  return 0;
};
