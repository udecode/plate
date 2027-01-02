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

import {
  BROWSER_PROD_DIST_DIR,
  BROWSER_PROD_MANIFEST_VERSION,
  WWW_BROWSER_PROD_BUILD_PATHS,
} from './routes.mjs';

const BROWSER_PROD_MANIFEST_FILENAME = '.www-browser-prod-manifest.json';

const TRACKED_APP_FILES = [
  'package.json',
  'next.config.ts',
  'tsconfig.json',
  'postcss.config.js',
  'source.config.ts',
  'docs-redirects.json',
  'scripts/build-next.mjs',
  'scripts/www-browser-prod.mjs',
  'scripts/www-browser-prod/cache.mjs',
  'scripts/www-browser-prod/digest.mjs',
  'scripts/www-browser-prod/routes.mjs',
  '.source-dev/dynamic.ts',
  '.source-dev/source.config.mjs',
];

const TRACKED_REPO_FILES = [
  'packages/platejs/package.json',
  'config/workspace-source-entries.mjs',
];

const SKIPPED_SRC_DIRS = new Set([
  '__registry__/create-preview',
  '__registry__/overlays',
  'registry/changelog',
]);

const SKIPPED_SRC_FILES = new Set(['generated/spec-evidence-manifest.json']);

const SPEC_OR_TEST_PATTERN = /\.(?:spec|test)\.[^/]+$/u;
const PLATEJS_DIST_EXTS = new Set(['.css', '.js', '.json', '.mjs']);

const hashFileInto = (hash, label, absolutePath, transform) => {
  if (!existsSync(absolutePath)) {
    hash.update(`missing:${label}\0`);
    return;
  }
  const raw = readFileSync(absolutePath);
  const content = transform
    ? Buffer.from(transform(raw.toString('utf-8')))
    : raw;
  hash.update(`file:${label}\0${content.length}\0`);
  hash.update(content);
  hash.update('\0');
};

const normalizeFumadocsDynamicSource = (source) =>
  source
    .replaceAll(/__fd_glob_\d+/gu, '__fd_glob')
    .split('\n')
    .sort((a, b) => a.localeCompare(b))
    .join('\n');

const walkSortedFiles = (rootDir, shouldIncludeDir, shouldIncludeFile) => {
  if (!existsSync(rootDir)) return [];
  const results = [];
  const visit = (dir, relPrefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (shouldIncludeDir(rel)) visit(full, rel);
      } else if (entry.isFile() && shouldIncludeFile(rel, entry.name)) {
        results.push({ full, rel });
      }
    }
  };
  visit(rootDir, '');
  return results;
};

const hashStatInto = (hash, label, absolutePath) => {
  try {
    const stat = statSync(absolutePath);
    hash.update(`stat:${label}\0${stat.size}\0${stat.mtimeMs}\0`);
  } catch {
    hash.update(`missing:${label}\0`);
  }
};

const collectTrackedBrowserProdInputs = (appRoot) => {
  const repoRoot = path.resolve(appRoot, '../..');
  const srcFiles = walkSortedFiles(
    path.join(appRoot, 'src'),
    (rel) => !SKIPPED_SRC_DIRS.has(rel),
    (rel, name) =>
      !SKIPPED_SRC_FILES.has(rel) && !SPEC_OR_TEST_PATTERN.test(name)
  );
  const distFiles = walkSortedFiles(
    path.join(repoRoot, 'packages/platejs/dist'),
    () => true,
    (_rel, name) => PLATEJS_DIST_EXTS.has(path.extname(name))
  );
  return { distFiles, repoRoot, srcFiles };
};

const hashDigestHeader = (hash) => {
  hash.update(`version:${BROWSER_PROD_MANIFEST_VERSION}\0`);
  hash.update(`paths:${WWW_BROWSER_PROD_BUILD_PATHS.join(',')}\0`);
  hash.update(
    'flags:NEXT_PUBLIC_PLATE_BROWSER_HANDLE=1,PLATE_BUILD_BASIC=0,PLATE_WWW_BROWSER_PROD=1,PLATE_WWW_DYNAMIC_DOCS=1,PLATE_WWW_PLITE=1,PLATE_WWW_SKIP_MDX_INIT=1,PLATE_WWW_SYNC_DEMO=1\0'
  );
};

export const computeBrowserProdStatSignature = (appRoot) => {
  const { distFiles, repoRoot, srcFiles } =
    collectTrackedBrowserProdInputs(appRoot);
  const hash = createHash('sha256');
  hashDigestHeader(hash);

  for (const rel of TRACKED_APP_FILES) {
    hashStatInto(hash, `www/${rel}`, path.join(appRoot, rel));
  }
  for (const rel of TRACKED_REPO_FILES) {
    hashStatInto(hash, rel, path.join(repoRoot, rel));
  }
  for (const { full, rel } of srcFiles) {
    hashStatInto(hash, `www/src/${rel}`, full);
  }
  for (const { full, rel } of distFiles) {
    hashStatInto(hash, `packages/platejs/dist/${rel}`, full);
  }

  return hash.digest('hex');
};

export const computeBrowserProdInputDigest = (appRoot) => {
  const { distFiles, repoRoot, srcFiles } =
    collectTrackedBrowserProdInputs(appRoot);
  const hash = createHash('sha256');
  hashDigestHeader(hash);

  for (const rel of TRACKED_APP_FILES) {
    hashFileInto(
      hash,
      `www/${rel}`,
      path.join(appRoot, rel),
      rel === '.source-dev/dynamic.ts'
        ? normalizeFumadocsDynamicSource
        : undefined
    );
  }
  for (const rel of TRACKED_REPO_FILES) {
    hashFileInto(hash, rel, path.join(repoRoot, rel));
  }

  for (const { full, rel } of srcFiles) {
    hashFileInto(hash, `www/src/${rel}`, full);
  }

  for (const { full, rel } of distFiles) {
    hashFileInto(hash, `packages/platejs/dist/${rel}`, full);
  }

  return hash.digest('hex');
};

export const readBrowserProdManifest = (
  appRoot,
  distDirName = BROWSER_PROD_DIST_DIR
) => {
  const distDir = path.join(appRoot, distDirName);
  const buildIdPath = path.join(distDir, 'BUILD_ID');
  const manifestPath = path.join(distDir, BROWSER_PROD_MANIFEST_FILENAME);
  if (!existsSync(buildIdPath) || !existsSync(manifestPath)) return null;

  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    return manifest?.version === BROWSER_PROD_MANIFEST_VERSION
      ? manifest
      : null;
  } catch {
    return null;
  }
};

/**
 * @param {string} appRoot
 * @param {{ digest?: string; distDirName?: string }} [options]
 */
export const isBrowserProdFresh = (
  appRoot,
  { digest, distDirName = BROWSER_PROD_DIST_DIR } = {}
) => {
  const manifest = readBrowserProdManifest(appRoot, distDirName);
  if (!manifest) return false;

  if (
    digest === undefined &&
    typeof manifest.statSignature === 'string' &&
    manifest.statSignature === computeBrowserProdStatSignature(appRoot)
  ) {
    return true;
  }

  const expectedDigest = digest ?? computeBrowserProdInputDigest(appRoot);
  return manifest.inputDigest === expectedDigest;
};

export const writeManifestAtomically = (
  distDir,
  inputDigest,
  statSignature
) => {
  mkdirSync(distDir, { recursive: true });
  const manifestPath = path.join(distDir, BROWSER_PROD_MANIFEST_FILENAME);
  const tmpPath = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(
    tmpPath,
    `${JSON.stringify(
      {
        inputDigest,
        statSignature,
        version: BROWSER_PROD_MANIFEST_VERSION,
      },
      null,
      2
    )}\n`,
    'utf-8'
  );
  renameSync(tmpPath, manifestPath);
};
