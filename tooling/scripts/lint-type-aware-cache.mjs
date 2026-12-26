import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { commonDir } from './check-steps.mjs';
import { canonicalizeFumadocsSource } from './lint-type-aware-generated.mjs';
import {
  buildGitTreeSnapshot,
  bunBin,
  CANONICAL_PACKAGE_JSON_RE,
  canonicalizePackageJson,
  computeStatSignature,
  digestDirtyFile,
  DIST_TYPES_ONLY_FILE_RE,
  HASHABLE_FILE_RE,
  hashFromGitSnapshot,
  resolveBunVersion,
} from './lint-type-aware-git.mjs';
import {
  CACHE_VERSION,
  CONTAINER_ROOT_FILES_DEPS,
  GLOBAL_CONFIG_DIRS,
  GLOBAL_CONFIG_FILES,
  HASH_SKIP_DIRS,
  LINTABLE_FILE_RE,
  ownerUnitOf,
  REPO_ROOT,
  ROOT_FILES_DEPS,
  TEST_FILE_RE,
  UNIT_DEPENDENCIES,
} from './lint-type-aware-units.mjs';

export {
  buildGitTreeSnapshot,
  bunBin,
  canonicalizePackageJson,
  computeStatSignature,
  digestDirtyFile,
  resolveBunVersion,
};

const hashPathRecursive = (
  absPath,
  relPrefix,
  hasher,
  { allowSpecialDir = false, prodOnly = false, typesOnly = false } = {}
) => {
  let stat;
  try {
    stat = statSync(absPath);
  } catch {
    hasher.update(`missing:${relPrefix}\0`);
    return;
  }
  if (stat.isFile()) {
    if (prodOnly && TEST_FILE_RE.test(relPrefix)) return;
    if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(relPrefix)) return;
    if (allowSpecialDir) {
      const raw = readFileSync(absPath, 'utf-8');
      const canonical =
        canonicalizeFumadocsSource(raw, relPrefix) ??
        canonicalizePackageJson(raw, relPrefix);
      if (canonical !== null) {
        hasher.update(`canon:${relPrefix}:${canonical}\0`);
        return;
      }
    }
    hasher.update(`file:${relPrefix}:${stat.size}\0`);
    hasher.update(readFileSync(absPath));
    hasher.update('\0');
    return;
  }
  if (!stat.isDirectory()) return;

  const entries = readdirSync(absPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (
        !allowSpecialDir &&
        (HASH_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.next'))
      ) {
        continue;
      }
      if (prodOnly && entry.name === '__tests__') continue;
      hashPathRecursive(
        path.join(absPath, entry.name),
        relPrefix ? `${relPrefix}/${entry.name}` : entry.name,
        hasher,
        { allowSpecialDir, prodOnly, typesOnly }
      );
      continue;
    }
    if (!entry.isFile() || !HASHABLE_FILE_RE.test(entry.name)) continue;
    const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (prodOnly && TEST_FILE_RE.test(childRel)) continue;
    if (typesOnly && !DIST_TYPES_ONLY_FILE_RE.test(childRel)) continue;
    const childAbs = path.join(absPath, entry.name);
    if (allowSpecialDir) {
      const raw = readFileSync(childAbs, 'utf-8');
      const canonical =
        canonicalizeFumadocsSource(raw, childRel) ??
        canonicalizePackageJson(raw, childRel);
      if (canonical !== null) {
        hasher.update(`canon:${childRel}:${canonical}\0`);
        continue;
      }
    }
    hasher.update(`file:${childRel}\0`);
    hasher.update(readFileSync(childAbs));
    hasher.update('\0');
  }
};

export const computeTreeHash = (
  root,
  relPath,
  cache,
  gitSnapshot = null,
  { prodOnly = false } = {}
) => {
  const typesOnly = relPath.endsWith('/dist');
  const cacheKey = `${prodOnly ? 'prod:' : ''}${typesOnly ? 'dts:' : ''}${relPath}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const absPath = path.join(root, relPath);
  const hasher = createHash('sha256');
  if (CANONICAL_PACKAGE_JSON_RE.test(relPath) && existsSync(absPath)) {
    try {
      const canonical = canonicalizePackageJson(
        readFileSync(absPath, 'utf-8'),
        relPath
      );
      if (canonical !== null) {
        hasher.update(`pkg:${relPath}:${canonical}\0`);
        const digest = hasher.digest('hex');
        cache.set(cacheKey, digest);
        return digest;
      }
    } catch {
      // Fall through to standard raw hashing.
    }
  }
  const allowSpecialDir =
    typesOnly || relPath.includes('/.next/') || relPath.endsWith('/.source');
  if (gitSnapshot && !allowSpecialDir) {
    hashFromGitSnapshot(root, relPath, gitSnapshot, hasher, {
      hashFallback: hashPathRecursive,
      prodOnly,
    });
  } else {
    hashPathRecursive(absPath, relPath, hasher, {
      allowSpecialDir,
      prodOnly,
      typesOnly,
    });
  }
  const digest = hasher.digest('hex');
  cache.set(cacheKey, digest);
  return digest;
};

export const computeGlobalConfigHash = (
  root,
  treeCache,
  gitSnapshot = null
) => {
  const hasher = createHash('sha256');
  hasher.update(`v:${CACHE_VERSION}\0`);
  hasher.update(`bun:${resolveBunVersion(root)}\0`);
  hasher.update(`platform:${process.platform}-${process.arch}\0`);
  hasher.update(`date:${new Date().toISOString().slice(0, 10)}\0`);
  for (const file of GLOBAL_CONFIG_FILES) {
    hasher.update(
      `${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
    );
  }
  for (const dir of GLOBAL_CONFIG_DIRS) {
    hasher.update(
      `${dir}=${computeTreeHash(root, dir, treeCache, gitSnapshot)}\0`
    );
  }
  return hasher.digest('hex');
};

export const resolveUnitCacheDir = (root = REPO_ROOT, env = process.env) => {
  const explicit = env.PLATE_LINT_CACHE_DIR?.trim();
  if (explicit) return explicit;
  const common = commonDir(root);
  if (!common) return null;
  return path.join(common, 'plate-lint-type-aware-cache', CACHE_VERSION);
};

export const isLintCacheDisabled = ({
  env = process.env,
  noCache = false,
} = {}) =>
  noCache ||
  env.PLATE_LINT_NO_CACHE === '1' ||
  env.PLATE_LINT_NO_CACHE === 'true' ||
  env.TURBO_FORCE === 'true' ||
  env.TURBO_FORCE === '1' ||
  env.FAST_CHECK_SEED === 'random';

const isContainerDirectBatch = (unit) => {
  for (const container of CONTAINER_ROOT_FILES_DEPS.keys()) {
    const prefix = `${container}/`;
    if (
      unit.every(
        (entry) =>
          entry.startsWith(prefix) &&
          !entry.slice(prefix.length).includes('/') &&
          LINTABLE_FILE_RE.test(entry)
      )
    ) {
      return true;
    }
  }
  return false;
};

export const ownerUnitForFileBatch = (unit) => {
  if (
    unit.length === 0 ||
    !unit.every((entry) => entry.includes('/') && LINTABLE_FILE_RE.test(entry))
  ) {
    return null;
  }
  if (isContainerDirectBatch(unit)) return null;
  const owner = ownerUnitOf(unit[0]);
  if (!owner) return null;
  return unit.every((entry) => ownerUnitOf(entry) === owner) ? owner : null;
};

export const computeUnitCacheKey = (
  unit,
  { gitSnapshot = null, globalHash, root, treeCache }
) => {
  if (unit.length === 1 && UNIT_DEPENDENCIES.has(unit[0])) {
    const unitName = unit[0];
    const hasher = createHash('sha256');
    hasher.update(`unit:${unitName}\0global:${globalHash}\0`);
    hasher.update(
      `self=${computeTreeHash(root, unitName, treeCache, gitSnapshot)}\0`
    );
    for (const dep of UNIT_DEPENDENCIES.get(unitName)) {
      hasher.update(
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
      );
    }
    return `${unitName.replaceAll('/', '__')}-${hasher.digest('hex').slice(0, 32)}`;
  }
  if (
    unit.length > 0 &&
    unit.every((entry) => !entry.includes('/') && LINTABLE_FILE_RE.test(entry))
  ) {
    const hasher = createHash('sha256');
    hasher.update(`unit:__root__\0global:${globalHash}\0`);
    for (const file of unit) {
      hasher.update(
        `file:${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
      );
    }
    for (const dep of ROOT_FILES_DEPS) {
      hasher.update(
        `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
      );
    }
    return `__root__-${hasher.digest('hex').slice(0, 32)}`;
  }
  if (unit.length > 0) {
    for (const [container, deps] of CONTAINER_ROOT_FILES_DEPS) {
      const prefix = `${container}/`;
      if (
        unit.every(
          (entry) =>
            entry.startsWith(prefix) &&
            !entry.slice(prefix.length).includes('/') &&
            LINTABLE_FILE_RE.test(entry)
        )
      ) {
        const hasher = createHash('sha256');
        hasher.update(`unit:${container}__files\0global:${globalHash}\0`);
        for (const file of unit) {
          hasher.update(
            `file:${file}=${computeTreeHash(root, file, treeCache, gitSnapshot)}\0`
          );
        }
        for (const dep of deps) {
          hasher.update(
            `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
          );
        }
        return `${container.replaceAll('/', '__')}__files-${hasher.digest('hex').slice(0, 32)}`;
      }
    }
    const owner = ownerUnitForFileBatch(unit);
    if (owner) {
      const sorted = [...unit].sort((a, b) => a.localeCompare(b));
      const hasher = createHash('sha256');
      hasher.update(`unit-files:${owner}\0global:${globalHash}\0`);
      for (const file of sorted) {
        hasher.update(`target:${file}\0`);
      }
      hasher.update(
        `self=${computeTreeHash(root, owner, treeCache, gitSnapshot)}\0`
      );
      for (const dep of UNIT_DEPENDENCIES.get(owner)) {
        hasher.update(
          `dep:${dep}=${computeTreeHash(root, dep, treeCache, gitSnapshot, { prodOnly: true })}\0`
        );
      }
      return `${owner.replaceAll('/', '__')}__subset-${hasher.digest('hex').slice(0, 32)}`;
    }
  }
  return null;
};

export const writeCacheMarker = (cacheDir, key) => {
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = path.join(cacheDir, `${key}.ok`);
    const tmp = path.join(cacheDir, `.${key}.${process.pid}.tmp`);
    writeFileSync(tmp, `${new Date().toISOString()}\n`);
    renameSync(tmp, target);
  } catch {
    // Cache writes are best-effort; never fail a passing lint run on cache I/O.
  }
};
