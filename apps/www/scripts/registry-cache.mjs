import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  computeRegistryCacheHash,
  computeRegistryStatSignature,
  hasRegistryOutputs,
  isWorktreeRegistryFresh,
  listRegistryCacheInputs,
  readFreshRegistryStatStamp,
  REGISTRY_CACHE_SCHEMA_VERSION,
  writeRegistryStatStamp,
} from './registry-cache/inputs.mjs';
import {
  acquireEnsureLock,
  hasActiveBuildLock,
  releaseEnsureLock,
  waitForActiveBuildLock,
} from './registry-cache/locks.mjs';
import {
  findLatestCachedHash,
  pruneRegistryCache,
  resolveRegistryCacheDir,
  restoreRegistryFromCache,
  saveRegistryToCache,
} from './registry-cache/store.mjs';

export {
  computeRegistryCacheHash,
  computeRegistryStatSignature,
  hasRegistryOutputs,
  isWorktreeRegistryFresh,
  listRegistryCacheInputs,
  pruneRegistryCache,
  REGISTRY_CACHE_SCHEMA_VERSION,
  resolveRegistryCacheDir,
  restoreRegistryFromCache,
  saveRegistryToCache,
};

export function ensureRegistry(
  appRoot,
  {
    cacheDir,
    extraArgs = [],
    force = false,
    onlyIfMissing = false,
    quiet = false,
  } = {}
) {
  const ensureLockPath = path.join(appRoot, '.registry-build/ensure-lock');
  const buildLockPath = path.join(appRoot, '.registry-build/lock');
  const hasAnyLock = existsSync(ensureLockPath) || existsSync(buildLockPath);

  if (onlyIfMissing && !force && !hasAnyLock && hasRegistryOutputs(appRoot)) {
    return { status: 'present' };
  }

  if (!force && !hasAnyLock && hasRegistryOutputs(appRoot)) {
    const statHit = readFreshRegistryStatStamp(appRoot);
    if (statHit) {
      if (!quiet) {
        console.info(`Registry generation ${statHit.generation} is fresh.`);
      }
      return {
        cacheHash: statHit.cacheHash,
        generation: statHit.generation,
        status: 'fresh',
      };
    }
  }

  const cacheHash = computeRegistryCacheHash(appRoot);

  if (!force && !hasAnyLock) {
    const freshGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
    if (freshGeneration) {
      writeRegistryStatStamp(appRoot, {
        cacheHash,
        generation: freshGeneration,
      });
      if (!quiet) {
        console.info(`Registry generation ${freshGeneration} is fresh.`);
      }
      return { cacheHash, generation: freshGeneration, status: 'fresh' };
    }
  }

  const ensureLock = acquireEnsureLock(appRoot);
  try {
    waitForActiveBuildLock(appRoot);

    if (onlyIfMissing && !force && hasRegistryOutputs(appRoot)) {
      return { status: 'present' };
    }

    if (!force) {
      const freshGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
      if (freshGeneration) {
        writeRegistryStatStamp(appRoot, {
          cacheHash,
          generation: freshGeneration,
        });
        if (!quiet) {
          console.info(`Registry generation ${freshGeneration} is fresh.`);
        }
        return { cacheHash, generation: freshGeneration, status: 'fresh' };
      }

      if (restoreRegistryFromCache(appRoot, cacheHash, { cacheDir })) {
        const restoredGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
        if (restoredGeneration) {
          writeRegistryStatStamp(appRoot, {
            cacheHash,
            generation: restoredGeneration,
          });
        }
        if (!quiet) {
          console.info(
            `Restored registry outputs from cache (${cacheHash.slice(0, 12)}).`
          );
        }
        return { cacheHash, status: 'cache-hit' };
      }

      if (onlyIfMissing) {
        const latestHash = findLatestCachedHash(appRoot, { cacheDir });
        if (
          latestHash &&
          restoreRegistryFromCache(appRoot, latestHash, { cacheDir })
        ) {
          if (!quiet) {
            console.info(
              `Restored latest cached registry outputs (${latestHash.slice(0, 12)}).`
            );
          }
          return { cacheHash: latestHash, status: 'cache-hit-latest' };
        }
      }
    }

    const args = [
      'exec',
      'tsx',
      '--tsconfig',
      './scripts/tsconfig.scripts.json',
      'scripts/build-registry.mts',
      `--cache-hash=${cacheHash}`,
      ...(force ? ['--force'] : []),
      ...extraArgs,
    ];
    const result = spawnSync('pnpm', args, {
      cwd: appRoot,
      env: cacheDir
        ? { ...process.env, PLATE_REGISTRY_CACHE_DIR: cacheDir }
        : process.env,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      if (
        !force &&
        (hasActiveBuildLock(appRoot) ||
          isWorktreeRegistryFresh(appRoot, cacheHash))
      ) {
        waitForActiveBuildLock(appRoot);
        const racedGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
        if (racedGeneration) {
          if (!quiet) {
            console.info(`Registry generation ${racedGeneration} is fresh.`);
          }
          return { cacheHash, generation: racedGeneration, status: 'fresh' };
        }
      }
      throw new Error(
        `build-registry.mts failed with exit code ${result.status ?? 1}`
      );
    }

    const rebuiltGeneration = isWorktreeRegistryFresh(appRoot, cacheHash);
    if (rebuiltGeneration) {
      writeRegistryStatStamp(appRoot, {
        cacheHash,
        generation: rebuiltGeneration,
      });
    }
    return { cacheHash, status: 'rebuilt' };
  } finally {
    releaseEnsureLock(ensureLock);
  }
}
