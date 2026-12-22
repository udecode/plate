#!/usr/bin/env node
// Builds packages/platejs (or all release packages with --release-packages)
// only when dist outputs are missing or stale relative to tracked sources,
// unless forced via --force, PLATE_FRESH=1, or PLATE_FORCE_BUILD=1.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectStaleDist,
  plateConsumerDistEntries,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';

const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;

function walkMtimeBounds(dir, { excludeTests = false } = {}) {
  let maxMs = 0;
  let minMs = Number.POSITIVE_INFINITY;
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!existsSync(current)) continue;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue;
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        if (excludeTests && TEST_FILE_RE.test(entry.name)) continue;
        const { mtimeMs } = statSync(fullPath);
        if (mtimeMs > maxMs) maxMs = mtimeMs;
        if (mtimeMs < minMs) minMs = mtimeMs;
        count += 1;
      }
    }
  }
  return { count, maxMs, minMs };
}

export function isSimplePackageDistStale(root, pkgDir, requiredFiles) {
  const absPkg = join(root, pkgDir);
  const distDir = join(absPkg, 'dist');
  for (const rel of requiredFiles) {
    if (!existsSync(join(distDir, rel))) return true;
  }
  const distBounds = walkMtimeBounds(distDir);
  if (distBounds.count === 0) return true;

  let newestInput = walkMtimeBounds(join(absPkg, 'src'), {
    excludeTests: true,
  }).maxMs;
  for (const configName of ['package.json', 'tsconfig.json', 'build.mjs']) {
    const configPath = join(absPkg, configName);
    if (existsSync(configPath)) {
      const { mtimeMs } = statSync(configPath);
      if (mtimeMs > newestInput) newestInput = mtimeMs;
    }
  }
  return newestInput > distBounds.minMs;
}

function newestPlatejsInputMs(root) {
  return Math.max(
    walkMtimeBounds(join(root, 'packages/platejs/src'), {
      excludeTests: true,
    }).maxMs,
    existsSync(join(root, 'packages/platejs/package.json'))
      ? statSync(join(root, 'packages/platejs/package.json')).mtimeMs
      : 0
  );
}

export function isDistPrebuilt(name, env = process.env) {
  const raw = env?.PLATE_DIST_PREBUILT;
  if (!raw) return false;
  return raw
    .split(',')
    .map((part) => part.trim())
    .includes(name);
}

export function needsPlateDistBuild(
  root = REPO_ROOT,
  { env = process.env, force = false } = {}
) {
  if (force) return true;
  if (isDistPrebuilt('platejs', env)) return false;
  if (env.PLATE_FRESH === '1' || env.PLATE_FORCE_BUILD === '1') {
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

export function needsCliDistBuild(
  root = REPO_ROOT,
  { env = process.env, force = false } = {}
) {
  if (force) return true;
  if (isDistPrebuilt('cli', env)) return false;
  if (env.PLATE_FRESH === '1' || env.PLATE_FORCE_BUILD === '1') {
    return true;
  }
  if (
    isSimplePackageDistStale(root, 'packages/cli', [
      'bin.js',
      'evaluation-worker.js',
    ])
  ) {
    return true;
  }
  const distMin = walkMtimeBounds(join(root, 'packages/cli/dist')).minMs;
  return newestPlatejsInputMs(root) > distMin;
}

export function needsReleasePackagesBuild(
  root = REPO_ROOT,
  { env = process.env, force = false } = {}
) {
  if (needsPlateDistBuild(root, { env, force })) return true;
  if (needsCliDistBuild(root, { env, force })) return true;
  if (!force && isDistPrebuilt('test', env)) return false;
  if (isSimplePackageDistStale(root, 'packages/test', ['index.js'])) {
    return true;
  }
  const distMin = walkMtimeBounds(join(root, 'packages/test/dist')).minMs;
  return newestPlatejsInputMs(root) > distMin;
}

function runOrExit(command, args, cwd = REPO_ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, CI: '1', LEFTHOOK: '0' },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const releasePackages = args.has('--release-packages');
  const cli = args.has('--cli');

  if (releasePackages) {
    if (needsReleasePackagesBuild(REPO_ROOT, { force })) {
      const buildPlate = needsPlateDistBuild(REPO_ROOT, { force });
      const buildCli = needsCliDistBuild(REPO_ROOT, { force });
      if (!buildPlate && !buildCli) {
        runOrExit('pnpm', ['--filter', '@platejs/test', 'build']);
      } else {
        runOrExit('pnpm', ['plite:packages:build']);
      }
    }
  } else if (cli) {
    const buildPlate = needsPlateDistBuild(REPO_ROOT, { force });
    if (buildPlate) {
      runOrExit('pnpm', ['--filter', 'platejs', 'build']);
    }
    if (buildPlate || needsCliDistBuild(REPO_ROOT, { force })) {
      runOrExit('bun', ['build.mjs'], join(REPO_ROOT, 'packages/cli'));
    }
  } else if (needsPlateDistBuild(REPO_ROOT, { force })) {
    runOrExit('pnpm', ['--filter', 'platejs', 'build']);
  }
}
