#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureTypecheckInputs } from './ensure-typecheck-inputs.mjs';
import { syncNextTypes } from './sync-next-types.mjs';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));

export function runWwwTypecheckTsc(appRoot = APP_ROOT) {
  ensureTypecheckInputs(appRoot);
  syncNextTypes(appRoot);

  const bunBin = path.join(appRoot, '../../node_modules/.bin/bun');
  const result = spawnSync(
    bunBin,
    [
      'check',
      '--no-script',
      '-i',
      '-p',
      'tsconfig.typecheck.json',
      '--threads=4',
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
