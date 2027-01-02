#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureRegistry } from './registry-cache.mjs';

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const argv = process.argv.slice(2);

const recoverLock = argv.some(
  (arg) => arg === '--recover-lock' || arg.startsWith('--recover-lock=')
);
if (recoverLock) {
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'tsx',
      '--tsconfig',
      './scripts/tsconfig.scripts.json',
      'scripts/build-registry.mts',
      ...argv,
    ],
    { cwd: appRoot, stdio: 'inherit' }
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const force = argv.includes('--force');
const onlyIfMissing = argv.includes('--if-missing');
const quiet = argv.includes('--quiet');
const extraArgs = argv.filter(
  (arg) => arg !== '--force' && arg !== '--if-missing' && arg !== '--quiet'
);

ensureRegistry(appRoot, { extraArgs, force, onlyIfMissing, quiet });
