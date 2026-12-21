#!/usr/bin/env node
// Builds packages/platejs only when its dist outputs are missing or stale
// relative to tracked sources, unless forced via --force or PLATE_FORCE_BUILD=1.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  detectStaleDist,
  plateConsumerDistEntries,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';

export function needsPlateDistBuild(
  root = REPO_ROOT,
  { env = process.env, force = false } = {}
) {
  if (force || env.PLATE_FRESH === '1' || env.PLATE_FORCE_BUILD === '1') {
    return true;
  }
  const missingEntry = Object.values(plateConsumerDistEntries(root)).some(
    (file) => Boolean(file) && !existsSync(file)
  );
  if (missingEntry) return true;
  return detectStaleDist(root, { packagesOnly: true }).some(
    (item) => item.artifact === 'packages/platejs/dist'
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const force = process.argv.includes('--force');
  if (needsPlateDistBuild(REPO_ROOT, { force })) {
    const result = spawnSync('pnpm', ['--filter', 'platejs', 'build'], {
      cwd: REPO_ROOT,
      env: { ...process.env, CI: '1', LEFTHOOK: '0' },
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  }
}
