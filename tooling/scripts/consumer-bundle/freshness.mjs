// Source/dist freshness probes and content-based template app build input hashing.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { templateWebAbs, templateWebRel } from '../template-layout.mjs';
import { plateConsumerDistEntries, REPO_ROOT } from './entries.mjs';

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u;
const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/u;
const APP_HASH_SKIP_DIRS = new Set([
  '.git',
  '.next',
  '.open-next',
  '.wrangler',
  '__tests__',
  'coverage',
  'dist',
  'node_modules',
  'tmp',
]);

export function appInputStampPath(root, appName) {
  return path.join(
    root,
    'private-apps',
    appName,
    'node_modules/.plate-bundle-build.sha256'
  );
}

export function readAppInputStamp(root, appName) {
  const stampPath = appInputStampPath(root, appName);
  return existsSync(stampPath) ? readFileSync(stampPath, 'utf-8').trim() : null;
}

// Hash only runtime-affecting fields of .plate-local-platejs.json so mtime-only
// statSignature refreshes or .d.ts-only typesFingerprint edits never trigger
// redundant full Space/Paper/Agent rebuilds when platejs JS bytes are identical.
function readPlateStampRuntimeInput(plateStampPath) {
  if (!existsSync(plateStampPath)) return 'missing';
  const raw = readFileSync(plateStampPath, 'utf-8');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify({
        activeTargets: parsed.activeTargets ?? null,
        bunLockHash: parsed.bunLockHash ?? null,
        fingerprint: parsed.runtimeFingerprint ?? parsed.fingerprint ?? null,
      });
    }
  } catch {
    // Fall back to raw bytes when the stamp is not valid JSON.
  }
  return raw;
}

function appHashCachePath(root, appName) {
  return path.join(
    root,
    'private-apps',
    appName,
    'node_modules/.cache/plate-input-hash-v1.json'
  );
}

function readAppHashCache(root, appName) {
  if (process.env.PLATE_FRESH === '1') return null;
  const cachePath = appHashCachePath(root, appName);
  if (!existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (
      parsed?.version === 1 &&
      parsed.files &&
      typeof parsed.files === 'object'
    ) {
      return parsed;
    }
  } catch {
    // Ignore corrupt cache and rebuild it.
  }
  return null;
}

function writeAppHashCache(root, appName, payload) {
  const nodeModulesDir = path.join(
    root,
    'private-apps',
    appName,
    'node_modules'
  );
  if (!existsSync(nodeModulesDir)) return;
  const cachePath = appHashCachePath(root, appName);
  const tmpPath = `${cachePath}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(payload));
    renameSync(tmpPath, cachePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failures.
    }
  }
}

export function hasPlateRuntimeInputChanged(root, appName) {
  const cache = readAppHashCache(root, appName);
  if (typeof cache?.lastBuiltPlateRuntimeInput !== 'string') return false;
  const plateStamp = path.join(
    root,
    'private-apps',
    appName,
    'node_modules/.plate-local-platejs.json'
  );
  return (
    readPlateStampRuntimeInput(plateStamp) !== cache.lastBuiltPlateRuntimeInput
  );
}

export function recordAppBuiltPlateRuntimeInput(root, appName) {
  const nodeModulesDir = path.join(
    root,
    'private-apps',
    appName,
    'node_modules'
  );
  if (!existsSync(nodeModulesDir)) return;
  const plateStamp = path.join(nodeModulesDir, '.plate-local-platejs.json');
  const existing = readAppHashCache(root, appName) ?? { files: {}, version: 1 };
  writeAppHashCache(root, appName, {
    ...existing,
    lastBuiltPlateRuntimeInput: readPlateStampRuntimeInput(plateStamp),
    version: 1,
  });
}

export function computeAppBuildInputHash(root, appName) {
  const hash = createHash('sha256');
  const appRoot = path.join(root, 'private-apps', appName);
  const webRoot = templateWebAbs(root, appName);

  const plateStamp = path.join(
    appRoot,
    'node_modules',
    '.plate-local-platejs.json'
  );
  hash.update('pkg:platejs:');
  hash.update(readPlateStampRuntimeInput(plateStamp));
  hash.update('\0');

  const existingCache = readAppHashCache(root, appName);
  const prevFiles = existingCache?.files ?? {};
  const nextFiles = {};
  let cacheDirty = !existingCache;

  const hashFile = (cacheKey, fullPath) => {
    const st = statSync(fullPath, { bigint: true });
    const sig = `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    const cached = prevFiles[cacheKey];
    let digest;
    if (cached && cached.sig === sig && typeof cached.sha === 'string') {
      digest = cached.sha;
    } else {
      digest = createHash('sha256')
        .update(readFileSync(fullPath))
        .digest('hex');
      cacheDirty = true;
    }
    nextFiles[cacheKey] = { sha: digest, sig };
    return digest;
  };

  for (const distFile of [
    path.join(root, 'packages/platejs/dist/index.js'),
    path.join(root, 'packages/platejs/dist/react/index.js'),
  ]) {
    if (!existsSync(distFile)) continue;
    const rel = `dist:${path.relative(root, distFile)}`;
    hash.update(`${rel}\0`);
    hash.update(hashFile(rel, distFile));
    hash.update('\0');
  }

  const walk = (dir) => {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (APP_HASH_SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(appRoot, full).replaceAll('\\', '/');
      if (TEST_FILE_RE.test(rel) || entry.name.endsWith('.tsbuildinfo')) {
        continue;
      }
      hash.update(`${rel}\0`);
      hash.update(hashFile(rel, full));
      hash.update('\0');
    }
  };

  walk(path.join(webRoot, 'src'));
  walk(path.join(appRoot, 'packages'));
  for (const configFile of [
    path.join(appRoot, 'package.json'),
    path.join(webRoot, 'package.json'),
    path.join(webRoot, 'vite.config.ts'),
    path.join(webRoot, 'next.config.ts'),
  ]) {
    if (!existsSync(configFile)) continue;
    const rel = `cfg:${path.relative(appRoot, configFile)}`;
    hash.update(`${rel}\0`);
    hash.update(hashFile(rel, configFile));
    hash.update('\0');
  }

  if (
    process.env.PLATE_FRESH !== '1' &&
    (cacheDirty ||
      Object.keys(prevFiles).length !== Object.keys(nextFiles).length)
  ) {
    writeAppHashCache(root, appName, {
      files: nextFiles,
      lastBuiltPlateRuntimeInput: existingCache?.lastBuiltPlateRuntimeInput,
      version: 1,
    });
  }
  return hash.digest('hex');
}

function hasFreshAppBuildStamp(
  resolvedRoot,
  appName,
  plateDistStale,
  precomputedAppHashes = null
) {
  if (plateDistStale) return false;
  const recorded = readAppInputStamp(resolvedRoot, appName);
  if (!recorded) return false;
  const current =
    precomputedAppHashes?.[appName] ??
    computeAppBuildInputHash(resolvedRoot, appName);
  return recorded === current;
}

function findNewestSourceFile(dir, baseRoot) {
  if (!existsSync(dir)) return null;
  let newest = null;
  const stack = [dir];

  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (
          entry.name === 'node_modules' ||
          entry.name === 'dist' ||
          entry.name === '__tests__'
        ) {
          continue;
        }
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !SOURCE_FILE_RE.test(entry.name)) continue;
      const rel = path.relative(baseRoot, full).replaceAll('\\', '/');
      if (TEST_FILE_RE.test(rel) || entry.name.endsWith('.tsbuildinfo')) {
        continue;
      }
      const { mtimeMs } = statSync(full);
      if (!newest || mtimeMs > newest.mtimeMs) {
        newest = { file: rel, mtimeMs };
      }
    }
  }

  return newest;
}

function newestOfFiles(files, baseRoot) {
  let newest = null;
  for (const file of files) {
    if (!existsSync(file)) continue;
    const { mtimeMs } = statSync(file);
    const rel = path.relative(baseRoot, file).replaceAll('\\', '/');
    if (!newest || mtimeMs > newest.mtimeMs) {
      newest = { file: rel, mtimeMs };
    }
  }
  return newest;
}

function pickNewer(a, b) {
  if (!a) return b;
  if (!b) return a;
  return a.mtimeMs >= b.mtimeMs ? a : b;
}

/**
 * Detect built dist artifacts that are older than their non-test source files
 * so stale dist can never silently stamp HEAD or pass a bundle check.
 */
export function detectStaleDist(
  root = REPO_ROOT,
  {
    packagesOnly = false,
    plateDistFresh = false,
    precomputedAppHashes = null,
  } = {}
) {
  const resolvedRoot = path.resolve(root);
  const stale = [];

  const checkArtifact = (artifact, distFiles, sourceDirs, extraFiles = []) => {
    const existingDist = distFiles.filter((file) => existsSync(file));
    if (existingDist.length === 0) return;

    const distMtimeMs = Math.min(
      ...existingDist.map((file) => statSync(file).mtimeMs)
    );
    let newest = newestOfFiles(extraFiles, resolvedRoot);
    for (const dir of sourceDirs) {
      newest = pickNewer(newest, findNewestSourceFile(dir, resolvedRoot));
    }

    if (newest && newest.mtimeMs > distMtimeMs) {
      stale.push({
        artifact,
        distMtimeMs: Math.round(distMtimeMs),
        newestSource: newest.file,
        newestSourceMtimeMs: Math.round(newest.mtimeMs),
      });
    }
  };

  if (!plateDistFresh) {
    checkArtifact(
      'packages/platejs/dist',
      Object.values(plateConsumerDistEntries(resolvedRoot)).filter(Boolean),
      [path.join(resolvedRoot, 'packages/platejs/src')],
      [
        path.join(resolvedRoot, 'packages/platejs/package.json'),
        path.join(resolvedRoot, 'packages/platejs/scripts/build-vnext.mjs'),
        path.join(
          resolvedRoot,
          'packages/platejs/scripts/build-initializers.mjs'
        ),
        path.join(
          resolvedRoot,
          'packages/platejs/scripts/platform-source-map.json'
        ),
        path.join(
          resolvedRoot,
          'packages/platejs/scripts/subpath-source-map.json'
        ),
      ]
    );
  }

  if (!packagesOnly) {
    const plateDistStale = stale.some(
      (item) => item.artifact === 'packages/platejs/dist'
    );
    const packageDists = [
      path.join(resolvedRoot, 'packages/platejs/dist/react/index.js'),
    ];

    for (const appName of ['space', 'paper']) {
      if (
        hasFreshAppBuildStamp(
          resolvedRoot,
          appName,
          plateDistStale,
          precomputedAppHashes
        )
      ) {
        continue;
      }
      const appDistRel = templateWebRel(resolvedRoot, appName, 'dist');
      const serverAssets = templateWebAbs(
        resolvedRoot,
        appName,
        'dist',
        'server',
        'assets'
      );
      if (existsSync(serverAssets)) {
        const manifestFile = readdirSync(serverAssets).find(
          (name) =>
            name.startsWith('_tanstack-start-manifest_') && name.endsWith('.js')
        );
        if (manifestFile) {
          const appSourceDirs = [templateWebAbs(resolvedRoot, appName, 'src')];
          const workspacePackagesDir = path.join(
            resolvedRoot,
            'private-apps',
            appName,
            'packages'
          );
          if (existsSync(workspacePackagesDir)) {
            appSourceDirs.push(workspacePackagesDir);
          }
          checkArtifact(
            appDistRel,
            [path.join(serverAssets, manifestFile)],
            appSourceDirs,
            [
              templateWebAbs(resolvedRoot, appName, 'package.json'),
              templateWebAbs(resolvedRoot, appName, 'vite.config.ts'),
              ...packageDists,
            ]
          );
        }
      }
    }

    const agentNextRel = templateWebRel(resolvedRoot, 'agent', '.next');
    const agentManifest = templateWebAbs(
      resolvedRoot,
      'agent',
      '.next',
      'server',
      'app',
      'page_client-reference-manifest.js'
    );
    const agentBuildManifest = templateWebAbs(
      resolvedRoot,
      'agent',
      '.next',
      'build-manifest.json'
    );
    if (
      !hasFreshAppBuildStamp(
        resolvedRoot,
        'agent',
        plateDistStale,
        precomputedAppHashes
      ) &&
      existsSync(agentManifest) &&
      existsSync(agentBuildManifest)
    ) {
      checkArtifact(
        agentNextRel,
        [agentManifest, agentBuildManifest],
        [templateWebAbs(resolvedRoot, 'agent', 'src')],
        [
          templateWebAbs(resolvedRoot, 'agent', 'package.json'),
          templateWebAbs(resolvedRoot, 'agent', 'next.config.ts'),
          ...packageDists,
        ]
      );
    }
  }

  return stale;
}
