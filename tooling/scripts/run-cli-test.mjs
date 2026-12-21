#!/usr/bin/env node
// Ensures @platejs/cli (and platejs) dist outputs are fresh and runs @platejs/cli
// tests with a clean private TMPDIR so esbuild, Bun, and tsgo avoid scanning
// bloated macOS /var/folders temp directories on ancestor walks.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT } from './consumer-bundle-parsers.mjs';
import {
  needsCliDistBuild,
  needsPlateDistBuild,
} from './ensure-platejs-dist.mjs';

export function resolveIsolatedTempParent({
  hasSlashTmp = existsSync('/tmp'),
  osTmpdir = tmpdir(),
  platform = process.platform,
} = {}) {
  if (platform !== 'win32' && hasSlashTmp) return '/tmp';
  return osTmpdir;
}

export function parseCliTestFlags(rawArgs = []) {
  const force = rawArgs.includes('--force');
  const extraArgs = rawArgs.filter((arg) => arg !== '--force');
  return { extraArgs, force };
}

export function buildCliTestArgs(extraArgs = []) {
  return [
    'test',
    '--parallel=4',
    '--max-concurrency=4',
    'src',
    'test',
    ...extraArgs,
  ];
}

export function runCliTests({
  checkCliDist = needsCliDistBuild,
  checkPlateDist = needsPlateDistBuild,
  createTempDir = (parent) => mkdtempSync(join(parent, 'plate-cli-test-')),
  env = process.env,
  extraArgs = [],
  force = false,
  removeTempDir = (dir) => rmSync(dir, { force: true, recursive: true }),
  repoRoot = REPO_ROOT,
  runner = spawnSync,
  tempParent = resolveIsolatedTempParent(),
} = {}) {
  const cliDir = join(repoRoot, 'packages/cli');
  const baseEnv = { ...env, CI: '1', LEFTHOOK: '0' };

  const buildPlate = checkPlateDist(repoRoot, { env: baseEnv, force });
  if (buildPlate) {
    const plateRes = runner('pnpm', ['--filter', 'platejs', 'build'], {
      cwd: repoRoot,
      env: baseEnv,
      stdio: 'inherit',
    });
    if (plateRes.error) throw plateRes.error;
    const plateCode = plateRes.status ?? 1;
    if (plateCode !== 0) return plateCode;
  }

  if (buildPlate || checkCliDist(repoRoot, { env: baseEnv, force })) {
    const cliBuildRes = runner('bun', ['build.mjs'], {
      cwd: cliDir,
      env: baseEnv,
      stdio: 'inherit',
    });
    if (cliBuildRes.error) throw cliBuildRes.error;
    const cliBuildCode = cliBuildRes.status ?? 1;
    if (cliBuildCode !== 0) return cliBuildCode;
  }

  const isolatedTmp = createTempDir(tempParent);
  try {
    const testRes = runner('bun', buildCliTestArgs(extraArgs), {
      cwd: cliDir,
      env: { ...baseEnv, GOMAXPROCS: '2', TMPDIR: isolatedTmp },
      stdio: 'inherit',
    });
    if (testRes.error) throw testRes.error;
    return testRes.status ?? 1;
  } finally {
    removeTempDir(isolatedTmp);
  }
}

const isEntrypoint =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  process.exitCode = runCliTests(parseCliTestFlags(process.argv.slice(2)));
}
