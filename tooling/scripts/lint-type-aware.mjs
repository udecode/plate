#!/usr/bin/env node
// Single-process type-aware linter runner backed by Bun 1.5 `bun lint --type-aware`,
// with fail-closed file-delta and per-workspace-unit content-hashed caching.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildGitTreeSnapshot,
  bunBin,
  computeGlobalConfigHash,
  computeUnitCacheKey,
  isLintCacheDisabled,
  ownerUnitForFileBatch,
  resolveUnitCacheDir,
  writeCacheMarker,
} from './lint-type-aware-cache.mjs';
import {
  buildFileFingerprintState,
  planIncrementalDeltaTargets,
  readCleanSnapshot,
  resolveGeneratedState,
  writeCleanSnapshot,
} from './lint-type-aware-delta.mjs';
import {
  expandWorkspaceUnits,
  FULL_BUDGET_CHECK_CORES,
  MAX_DEFAULT_LINT_THREADS,
  planLintUnits,
  REPO_ROOT,
  resolveLintThreads,
  UNIT_DEPENDENCIES,
} from './lint-type-aware-units.mjs';

export {
  buildFileFingerprintState,
  computeUnitCacheKey,
  expandWorkspaceUnits,
  FULL_BUDGET_CHECK_CORES,
  isLintCacheDisabled,
  MAX_DEFAULT_LINT_THREADS,
  planIncrementalDeltaTargets,
  planLintUnits,
  resolveLintThreads,
  resolveUnitCacheDir,
};

const parseArgs = (argv) => {
  let jobs = null;
  let noCache = false;
  let threads = null;
  const targets = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-cache') {
      noCache = true;
      continue;
    }
    if (arg === '--jobs' || arg.startsWith('--jobs=')) {
      let value;
      if (arg === '--jobs') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--jobs='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --jobs value: ${value}`);
      }
      jobs = parsed;
      continue;
    }
    if (arg === '--threads' || arg.startsWith('--threads=')) {
      let value;
      if (arg === '--threads') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--threads='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --threads value: ${value}`);
      }
      threads = parsed;
      continue;
    }
    if (arg === '--') {
      targets.push(...argv.slice(i + 1));
      break;
    }
    targets.push(arg);
  }

  return { jobs, noCache, targets, threads };
};

const DIRECT_SMALL_FILE_THRESHOLD = 3;

const cleanTargetList = (rawTargets) => [
  ...new Set(
    rawTargets
      .map((target) => target.replace(/^\.\//u, '').replace(/\/+$/u, ''))
      .filter(Boolean)
  ),
];

const isFullRepoRun = (cleaned) =>
  cleaned.length === 0 || cleaned.includes('.');

const isSameOrUnder = (child, parent) =>
  parent === '.' || child === parent || child.startsWith(`${parent}/`);

const collapseScopedTargets = (items) => {
  const sorted = [...items].sort((a, b) => a.localeCompare(b));
  const kept = [];
  for (const item of sorted) {
    if (kept.some((parent) => isSameOrUnder(item, parent))) continue;
    kept.push(item);
  }
  return kept;
};

const isExistingFile = (target, root) => {
  try {
    return statSync(path.join(root, target)).isFile();
  } catch {
    return false;
  }
};

export const resolveScopedDeltaTargets = ({
  cleanedTargets,
  currentState,
  deltaTargets,
  flatTargets,
  hasKnownUnit,
  root = REPO_ROOT,
}) => {
  const scoped = new Set();
  for (const delta of deltaTargets) {
    if (cleanedTargets.some((target) => isSameOrUnder(delta, target))) {
      scoped.add(delta);
      continue;
    }
    for (const target of cleanedTargets) {
      if (isSameOrUnder(target, delta)) scoped.add(target);
    }
  }
  if (!hasKnownUnit) {
    for (const target of flatTargets) {
      if (!(target in currentState.files) && isExistingFile(target, root)) {
        scoped.add(target);
      }
    }
  }
  const list = collapseScopedTargets(scoped);
  const coversAllDelta = deltaTargets.every((delta) =>
    cleanedTargets.some((target) => isSameOrUnder(delta, target))
  );
  return { coversAllDelta, targets: list };
};

const runBunLint = (targets, { root, threads }) =>
  new Promise((resolve, reject) => {
    const args = [
      'lint',
      '--no-script',
      '--disable-nested-config',
      '--type-aware',
      `--threads=${threads}`,
      '--report-unused-disable-directives-severity=error',
      '--no-error-on-unmatched-pattern',
      '--',
      ...targets,
    ];
    const child = spawn(bunBin(root), args, {
      cwd: root,
      env: process.env,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve(code ?? (signal ? 128 : 1));
    });
  });

export const main = async (argv = process.argv.slice(2), root = REPO_ROOT) => {
  const { noCache, targets, threads: cliThreads } = parseArgs(argv);
  const units = planLintUnits(targets, root);
  if (units.length === 0) return 0;

  const threads = resolveLintThreads({ cliThreads });
  const cleanedTargets = cleanTargetList(targets);
  const fullRepoRequested = isFullRepoRun(cleanedTargets);
  const flatTargets = units.flat();
  const hasKnownUnit = units.some(
    (unit) => unit.length === 1 && UNIT_DEPENDENCIES.has(unit[0])
  );
  const skipCacheForSmallFileRun =
    !fullRepoRequested &&
    !hasKnownUnit &&
    flatTargets.length <= DIRECT_SMALL_FILE_THRESHOLD;
  const cacheDir =
    skipCacheForSmallFileRun || isLintCacheDisabled({ noCache })
      ? null
      : resolveUnitCacheDir(root);

  if (!cacheDir) {
    const exitCode = await runBunLint(flatTargets, { root, threads });
    if (exitCode !== 0) {
      process.stderr.write(
        `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
      );
    }
    return exitCode;
  }

  const treeCache = new Map();
  const gitSnapshot = await buildGitTreeSnapshot(root);
  const globalHash = computeGlobalConfigHash(root, treeCache, gitSnapshot);
  const fullRepo = Boolean(gitSnapshot) && fullRepoRequested;

  let currentState = null;
  if (gitSnapshot) {
    const generatedState = resolveGeneratedState(root, treeCache, gitSnapshot, {
      cacheDir,
      globalHash,
    });
    currentState = buildFileFingerprintState(
      root,
      gitSnapshot,
      treeCache,
      null,
      { generatedState }
    );
    const previousSnapshot = readCleanSnapshot(
      cacheDir,
      globalHash,
      generatedState.generatedHash,
      {
        currentFiles: currentState.files,
        currentGeneratedDirHashes: currentState.generatedDirHashes,
      }
    );
    if (previousSnapshot && currentState) {
      const deltaTargets = planIncrementalDeltaTargets({
        cacheDir,
        currentState,
        previousSnapshot,
        root,
      });
      if (deltaTargets !== null) {
        if (fullRepo) {
          if (deltaTargets.length === 0) {
            process.stdout.write(
              `✓ No problems (${Object.keys(currentState.files).length} files verified from clean snapshot)\n`
            );
            return 0;
          }
          const exitCode = await runBunLint(deltaTargets, { root, threads });
          if (exitCode !== 0) {
            process.stderr.write(
              `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
            );
            return exitCode;
          }
          writeCleanSnapshot(cacheDir, globalHash, currentState, { root });
          return 0;
        }
        const scoped = resolveScopedDeltaTargets({
          cleanedTargets,
          currentState,
          deltaTargets,
          flatTargets,
          hasKnownUnit,
          root,
        });
        if (scoped.targets.length === 0) {
          process.stdout.write(
            `✓ No problems (scoped targets verified from clean snapshot)\n`
          );
          return 0;
        }
        if (
          hasKnownUnit ||
          scoped.targets.length < flatTargets.length ||
          scoped.coversAllDelta
        ) {
          const exitCode = await runBunLint(scoped.targets, { root, threads });
          if (exitCode !== 0) {
            process.stderr.write(
              `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
            );
            return exitCode;
          }
          if (scoped.coversAllDelta) {
            writeCleanSnapshot(cacheDir, globalHash, currentState, { root });
          }
          return 0;
        }
      }
    }
  }

  const dirtyTargets = [];
  const pendingCacheKeys = [];
  let cachedUnits = 0;

  for (const unit of units) {
    const owner = ownerUnitForFileBatch(unit);
    if (owner) {
      const ownerKey = computeUnitCacheKey([owner], {
        gitSnapshot,
        globalHash,
        root,
        treeCache,
      });
      if (ownerKey && existsSync(path.join(cacheDir, `${ownerKey}.ok`))) {
        cachedUnits += 1;
        continue;
      }
    }
    const key = computeUnitCacheKey(unit, {
      gitSnapshot,
      globalHash,
      root,
      treeCache,
    });
    if (key && existsSync(path.join(cacheDir, `${key}.ok`))) {
      cachedUnits += 1;
      continue;
    }
    dirtyTargets.push(...unit);
    if (key) pendingCacheKeys.push(key);
  }

  if (dirtyTargets.length === 0) {
    if (fullRepo && currentState) {
      writeCleanSnapshot(cacheDir, globalHash, currentState, { root });
    }
    process.stdout.write(
      `✓ No problems (${cachedUnits} workspace units verified from cache)\n`
    );
    return 0;
  }

  const exitCode = await runBunLint(dirtyTargets, { root, threads });
  if (exitCode !== 0) {
    process.stderr.write(
      `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
    );
    return exitCode;
  }

  for (const key of pendingCacheKeys) {
    writeCacheMarker(cacheDir, key);
  }
  if (fullRepo && currentState) {
    writeCleanSnapshot(cacheDir, globalHash, currentState, { root });
  }
  return 0;
};

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = await main();
}
