#!/usr/bin/env node
// Builds packages/platejs (or all release packages with --release-packages)
// only when dist outputs are missing or stale relative to tracked sources,
// unless forced via --force, PLATE_FRESH=1, or PLATE_FORCE_BUILD=1.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectStaleDist,
  plateConsumerDistEntries,
  REPO_ROOT,
} from './consumer-bundle-parsers.mjs';

const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;

function collectPlateSourceStems(srcDir) {
  const stems = new Set();
  if (!existsSync(srcDir)) return stems;
  const stack = [[srcDir, '']];
  while (stack.length > 0) {
    const [current, prefix] = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push([join(current, entry.name), rel]);
      } else if (entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name)) {
        stems.add(rel.replace(/\.tsx?$/u, ''));
      }
    }
  }
  return stems;
}

function collectDeclaredDistTargets(value, out) {
  if (typeof value === 'string') {
    if (value.startsWith('./dist/')) out.add(value.slice('./dist/'.length));
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      collectDeclaredDistTargets(entry, out);
    }
  }
}

export function hasOrphanPlateDistFiles(root = REPO_ROOT) {
  const pkgDir = join(root, 'packages/platejs');
  const distDir = join(pkgDir, 'dist');
  if (!existsSync(distDir)) return false;

  const esmDir = join(distDir, 'esm');
  if (existsSync(esmDir)) {
    const srcStems = collectPlateSourceStems(join(pkgDir, 'src'));
    const stack = [[esmDir, '']];
    while (stack.length > 0) {
      const [current, prefix] = stack.pop();
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        if (entry.name === '.DS_Store') continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          stack.push([join(current, entry.name), rel]);
        } else if (entry.isFile()) {
          let stem = null;
          if (entry.name.endsWith('.d.ts')) {
            stem = rel.slice(0, -'.d.ts'.length);
          } else if (entry.name.endsWith('.js')) {
            stem = rel.slice(0, -'.js'.length);
          }
          if (!stem || !srcStems.has(stem)) return true;
        }
      }
    }
  }

  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) return false;
  let pkgJson;
  try {
    pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
  } catch {
    return false;
  }
  if (!pkgJson?.exports && !pkgJson?.imports) return false;

  const declared = new Set();
  collectDeclaredDistTargets(pkgJson.exports, declared);
  collectDeclaredDistTargets(pkgJson.imports, declared);
  if (declared.size === 0) return false;

  const stack = [[distDir, '']];
  while (stack.length > 0) {
    const [current, prefix] = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue;
      if (!prefix && (entry.name === 'esm' || entry.name === 'vendor')) {
        continue;
      }
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push([join(current, entry.name), rel]);
      } else if (entry.isFile() && !declared.has(rel)) {
        return true;
      }
    }
  }
  return false;
}

export function cleanDistDirs(root, pkgDirs) {
  for (const pkgDir of pkgDirs) {
    rmSync(join(root, pkgDir, 'dist'), { force: true, recursive: true });
  }
}

export function releaseBuildCleanTargets({ buildPlate }) {
  return [
    ...(buildPlate ? ['packages/platejs'] : []),
    'packages/cli',
    'packages/playwright',
  ];
}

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
  if (hasOrphanPlateDistFiles(root)) return true;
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
  if (isSimplePackageDistStale(root, 'packages/playwright', ['index.js'])) {
    return true;
  }
  const distMin = walkMtimeBounds(join(root, 'packages/playwright/dist')).minMs;
  return newestPlatejsInputMs(root) > distMin;
}

function touchDirFiles(dir, timestamp) {
  if (!existsSync(dir)) return 0;
  let touched = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        utimesSync(fullPath, timestamp, timestamp);
        touched += 1;
      }
    }
  }
  return touched;
}

function newestSimplePackageInputMs(root, pkgDir) {
  const absPkg = join(root, pkgDir);
  let newest = walkMtimeBounds(join(absPkg, 'src'), {
    excludeTests: true,
  }).maxMs;
  for (const configName of ['package.json', 'tsconfig.json', 'build.mjs']) {
    const configPath = join(absPkg, configName);
    if (existsSync(configPath)) {
      const { mtimeMs } = statSync(configPath);
      if (mtimeMs > newest) newest = mtimeMs;
    }
  }
  return newest;
}

// Turbo cache restores unpack archived dist mtimes that can predate git checkout
// source mtimes, tripping downstream mtime staleness gates such as
// consumer-bundle-budget. Refresh restored dist mtimes right after a green build.
export function refreshRestoredDistMtimes(
  root = REPO_ROOT,
  pkgNames = ['platejs', 'cli', 'test'],
  nowMs = Date.now()
) {
  const refreshed = [];
  const plateInputMs = newestPlatejsInputMs(root);

  if (
    pkgNames.includes('platejs') &&
    detectStaleDist(root, { packagesOnly: true }).some(
      (item) => item.artifact === 'packages/platejs/dist'
    )
  ) {
    const stamp = new Date(Math.max(nowMs, plateInputMs + 1));
    touchDirFiles(join(root, 'packages/platejs/dist'), stamp);
    refreshed.push('platejs');
  }
  if (pkgNames.includes('cli') && needsCliDistBuild(root, { env: {} })) {
    const cliInputMs = Math.max(
      plateInputMs,
      newestSimplePackageInputMs(root, 'packages/cli')
    );
    const stamp = new Date(Math.max(nowMs, cliInputMs + 1));
    touchDirFiles(join(root, 'packages/cli/dist'), stamp);
    refreshed.push('cli');
  }
  if (
    pkgNames.includes('test') &&
    needsReleasePackagesBuild(root, {
      env: { PLATE_DIST_PREBUILT: 'platejs,cli' },
    })
  ) {
    const testInputMs = Math.max(
      plateInputMs,
      newestSimplePackageInputMs(root, 'packages/playwright')
    );
    const stamp = new Date(Math.max(nowMs, testInputMs + 1));
    touchDirFiles(join(root, 'packages/playwright/dist'), stamp);
    refreshed.push('test');
  }
  return refreshed;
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
        runOrExit('pnpm', ['--filter', '@platejs/playwright', 'build']);
        refreshRestoredDistMtimes(REPO_ROOT, ['test']);
      } else {
        // Turbo cache restores overlay dist/** without removing pre-existing
        // files, so clear stale dist trees before pnpm plite:packages:build.
        cleanDistDirs(REPO_ROOT, releaseBuildCleanTargets({ buildPlate }));
        runOrExit('pnpm', ['plite:packages:build']);
        refreshRestoredDistMtimes(REPO_ROOT, ['platejs', 'cli', 'test']);
      }
    }
  } else if (cli) {
    const buildPlate = needsPlateDistBuild(REPO_ROOT, { force });
    if (buildPlate) {
      runOrExit('pnpm', ['--filter', 'platejs', 'build']);
      refreshRestoredDistMtimes(REPO_ROOT, ['platejs']);
    }
    if (buildPlate || needsCliDistBuild(REPO_ROOT, { force })) {
      runOrExit('bun', ['build.mjs'], join(REPO_ROOT, 'packages/cli'));
      refreshRestoredDistMtimes(REPO_ROOT, ['cli']);
    }
  } else if (needsPlateDistBuild(REPO_ROOT, { force })) {
    runOrExit('pnpm', ['--filter', 'platejs', 'build']);
    refreshRestoredDistMtimes(REPO_ROOT, ['platejs']);
  }
}
