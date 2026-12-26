#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureTypecheckInputs } from './ensure-typecheck-inputs.mjs';
import { syncNextTypes } from './sync-next-types.mjs';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAX_DEFAULT_WWW_CHECK_THREADS = 12;
const FULL_BUDGET_WWW_CHECK_CORES = 4;

export function resolveWwwCheckThreads({
  checkCores = process.env.CHECK_CORES,
  cpuCount = availableParallelism(),
} = {}) {
  const parsed = Number(checkCores);
  if (Number.isInteger(parsed) && parsed > 0) {
    const target =
      parsed >= FULL_BUDGET_WWW_CHECK_CORES
        ? Math.max(parsed, MAX_DEFAULT_WWW_CHECK_THREADS)
        : parsed;
    return Math.min(target, cpuCount);
  }
  return Math.min(MAX_DEFAULT_WWW_CHECK_THREADS, cpuCount);
}

export function runWwwTypecheckTsc(appRoot = APP_ROOT) {
  ensureTypecheckInputs(appRoot);
  syncNextTypes(appRoot);

  const bunBin = path.join(appRoot, '../../node_modules/.bin/bun');
  const threads = resolveWwwCheckThreads();
  const result = spawnSync(
    bunBin,
    [
      'check',
      '--no-script',
      '-i',
      '-p',
      'tsconfig.typecheck.json',
      `--threads=${threads}`,
      '--no-pretty',
    ],
    {
      cwd: appRoot,
      stdio: 'inherit',
    }
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runWwwTypecheckTsc();
}
