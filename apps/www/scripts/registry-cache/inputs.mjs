import { createHash, randomBytes } from 'node:crypto';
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

export const REGISTRY_CACHE_SCHEMA_VERSION = 1;

const TEST_FILE_RE = /\.(?:spec|test|slow)\.[cm]?[jt]sx?$/u;
const SKIP_REGISTRY_DIRS = new Set([
  '__fixtures__',
  '__snapshots__',
  '__tests__',
  'changelog',
]);

const REGISTRY_SCRIPT_INPUTS = [
  'scripts/build-registry.mts',
  'scripts/compile-base-ui-style.mts',
  'scripts/compile-base-ui.mts',
  'scripts/create-preview-trees.mts',
  'scripts/ensure-registry.mjs',
  'scripts/icon-names.mts',
  'scripts/icon-placeholders.mts',
  'scripts/lucide-icons.mts',
  'scripts/registry-build-publication.mts',
  'scripts/registry-build-targets.mts',
  'scripts/registry-cache.mjs',
  'scripts/registry-dependencies.mts',
  'scripts/registry-imports.mts',
  'scripts/registry-index.mts',
  'scripts/registry-installed-targets.mts',
  'scripts/registry-package-dependencies.mts',
  'scripts/registry-package-version.mts',
  'scripts/registry-style-materializer.mts',
  'scripts/registry-style-transform.mts',
  'scripts/registry-transform-cache.mts',
  'scripts/vendored-shadcn.mts',
];

const REGISTRY_SCRIPT_INPUT_DIRS = [
  'scripts/registry-cache',
  'scripts/registry-imports',
  'scripts/registry-package-dependencies',
];

const REGISTRY_LIB_INPUTS = [
  'src/lib/plate-create-catalog.ts',
  'src/lib/plate-create-commands.ts',
  'src/lib/plate-create-config.ts',
  'src/lib/plate-create-theme.ts',
  'src/lib/plate-create.ts',
  'src/lib/plate-registry-config.ts',
  'src/lib/plate-registry-styles.ts',
  'src/lib/registry-icon-placeholder.ts',
  'src/lib/registry-payload.ts',
  'src/lib/registry-response.ts',
];

const REPO_RELATIVE_INPUTS = [
  'packages/platejs/package.json',
  'tooling/entrypoints/entrypoint-dag.mjs',
];

const REPO_RELATIVE_INPUT_DIRS = ['tooling/entrypoints/dag'];

export const REQUIRED_OUTPUT_FILES = [
  'public/r/registry.json',
  'src/__registry__/generation.json',
  'src/__registry__/registry-metadata.json',
  'src/__registry__/index.tsx',
  'src/__registry__/overlays/manifest.json',
  'src/__registry__/create-preview/index.js',
];

export const byCodeUnit = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const toPosix = (filePath) => filePath.split(path.sep).join('/');

function walkRegistrySourceFiles(rootDir, currentDir, results) {
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_REGISTRY_DIRS.has(entry.name)) continue;
      walkRegistrySourceFiles(rootDir, fullPath, results);
    } else if (entry.isFile()) {
      if (TEST_FILE_RE.test(entry.name)) continue;
      results.push({
        absPath: fullPath,
        key: toPosix(path.relative(rootDir, fullPath)),
      });
    }
  }
}

export function listRegistryCacheInputs(appRoot) {
  const repoRoot = path.resolve(appRoot, '../..');
  const inputs = [];

  walkRegistrySourceFiles(appRoot, path.join(appRoot, 'src/registry'), inputs);

  for (const relPath of [
    'components.json',
    'package.json',
    ...REGISTRY_SCRIPT_INPUTS,
    ...REGISTRY_LIB_INPUTS,
  ]) {
    const absPath = path.join(appRoot, relPath);
    if (existsSync(absPath)) {
      inputs.push({ absPath, key: relPath });
    }
  }

  for (const relDir of REGISTRY_SCRIPT_INPUT_DIRS) {
    walkRegistrySourceFiles(appRoot, path.join(appRoot, relDir), inputs);
  }

  for (const relPath of REPO_RELATIVE_INPUTS) {
    const absPath = path.join(repoRoot, relPath);
    if (existsSync(absPath)) {
      inputs.push({ absPath, key: `../../${relPath}` });
    }
  }

  for (const relDir of REPO_RELATIVE_INPUT_DIRS) {
    const dirInputs = [];
    walkRegistrySourceFiles(repoRoot, path.join(repoRoot, relDir), dirInputs);
    for (const { absPath, key } of dirInputs) {
      inputs.push({ absPath, key: `../../${key}` });
    }
  }

  inputs.sort((left, right) => byCodeUnit(left.key, right.key));
  return inputs;
}

export function computeRegistryCacheHash(appRoot) {
  const hash = createHash('sha256');
  hash.update(`schema:${REGISTRY_CACHE_SCHEMA_VERSION}\0`);

  for (const { absPath, key } of listRegistryCacheInputs(appRoot)) {
    hash.update(key);
    hash.update('\0');
    hash.update(readFileSync(absPath));
    hash.update('\0');
  }

  return hash.digest('hex');
}

export function computeRegistryStatSignature(appRoot) {
  const hash = createHash('sha256');
  hash.update(`registry-stat:v${REGISTRY_CACHE_SCHEMA_VERSION}\0`);

  for (const { absPath, key } of listRegistryCacheInputs(appRoot)) {
    const st = statSync(absPath);
    hash.update(`${key}\0${st.size}\0${st.mtimeMs}\n`);
  }
  for (const relPath of REQUIRED_OUTPUT_FILES) {
    const absPath = path.join(appRoot, relPath);
    if (!existsSync(absPath)) return null;
    const st = statSync(absPath);
    hash.update(`out:${relPath}\0${st.size}\0${st.mtimeMs}\n`);
  }

  return hash.digest('hex');
}

const registryStatStampPath = (appRoot) =>
  path.join(appRoot, 'node_modules/.cache/plate-www/registry-stat.json');

export function readFreshRegistryStatStamp(appRoot) {
  const stampPath = registryStatStampPath(appRoot);
  if (!existsSync(stampPath)) return null;
  try {
    const stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
    if (
      stamp?.schemaVersion !== REGISTRY_CACHE_SCHEMA_VERSION ||
      typeof stamp.generation !== 'string' ||
      typeof stamp.cacheHash !== 'string' ||
      typeof stamp.statSignature !== 'string'
    ) {
      return null;
    }
    const current = computeRegistryStatSignature(appRoot);
    if (!current || current !== stamp.statSignature) return null;
    return { cacheHash: stamp.cacheHash, generation: stamp.generation };
  } catch {
    return null;
  }
}

export function writeRegistryStatStamp(appRoot, { cacheHash, generation }) {
  try {
    const statSignature = computeRegistryStatSignature(appRoot);
    if (!statSignature || !generation) return;
    const stampPath = registryStatStampPath(appRoot);
    mkdirSync(path.dirname(stampPath), { recursive: true });
    const tmpPath = `${stampPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(
      tmpPath,
      `${JSON.stringify({
        cacheHash,
        generation,
        schemaVersion: REGISTRY_CACHE_SCHEMA_VERSION,
        statSignature,
      })}\n`
    );
    renameSync(tmpPath, stampPath);
  } catch {
    // Best-effort stat stamp write.
  }
}

export function hasRegistryOutputs(appRoot) {
  return REQUIRED_OUTPUT_FILES.every((relPath) =>
    existsSync(path.join(appRoot, relPath))
  );
}

export function isWorktreeRegistryFresh(appRoot, cacheHash) {
  if (!hasRegistryOutputs(appRoot)) return false;

  let marker;
  let manifestRaw;
  let manifest;
  try {
    marker = JSON.parse(
      readFileSync(
        path.join(appRoot, 'src/__registry__/generation.json'),
        'utf-8'
      )
    );
    manifestRaw = readFileSync(
      path.join(appRoot, 'src/__registry__/overlays/manifest.json'),
      'utf-8'
    );
    manifest = JSON.parse(manifestRaw);
  } catch {
    return false;
  }

  if (
    !marker?.generation ||
    marker.cacheHash !== cacheHash ||
    manifest?.generation !== marker.generation ||
    marker.manifestSha256 !== sha256(manifestRaw)
  ) {
    return false;
  }

  return marker.generation;
}
