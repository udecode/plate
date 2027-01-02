#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureTypecheckInputs } from './ensure-typecheck-inputs.mjs';
import { syncNextTypes } from './sync-next-types.mjs';
import {
  computeWwwTypecheckPassHash,
  hasWwwTypecheckPassCache,
  saveWwwTypecheckPassCache,
} from './www-typecheck-pass-cache.mjs';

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

  const passHash = computeWwwTypecheckPassHash(appRoot);
  if (passHash && hasWwwTypecheckPassCache(appRoot, passHash)) {
    process.stdout.write(
      '✓ No type errors (verified from shared www typecheck cache)\n'
    );
    return 0;
  }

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
  const status = result.status ?? 1;
  if (status === 0 && passHash) {
    saveWwwTypecheckPassCache(appRoot, passHash);
  }
  return status;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runWwwTypecheckTsc();
}
