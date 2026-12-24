import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { needsPlateDistBuild } from '../../../tooling/scripts/ensure-platejs-dist.mjs';

const WORKSPACE_REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

export const BROWSER_PROD_DIST_DIR = '.next-plite-browser-prod';
export const BROWSER_PROD_MANIFEST_VERSION = 'v2';

const BROWSER_PROD_MANIFEST_FILENAME = '.www-browser-prod-manifest.json';
const BUILD_LOCK_POLL_INTERVAL_MS = 200;
const BUILD_LOCK_TIMEOUT_MS = 600_000;

export const WWW_BROWSER_PROD_BUILD_PATHS = [
  'app/(app)/page.tsx',
  'app/(app)/blocks/page.tsx',
  'app/(app)/pricing/page.tsx',
  'app/(app)/privacy/page.tsx',
  'app/(app)/security/page.tsx',
  'app/(app)/terms/page.tsx',
  'app/(app)/account/page.tsx',
  'app/(app)/create/page.tsx',
  'app/(blocks)/blocks/[name]/page.tsx',
  'app/(blocks)/blocks/document-migration/page.tsx',
  'app/(blocks)/blocks/playground/page.tsx',
  'app/(app)/docs/[[...slug]]/page.tsx',
  'app/(app)/docs/examples/html-export/page.tsx',
  'app/(app)/docs/api/page.tsx',
  'app/(app)/docs/examples/page.tsx',
  'app/(app)/docs/plugins/page.tsx',
  'app/(app)/docs/releases/page.tsx',
  'app/(view)/view/[name]/page.tsx',
  'app/dev/node-selection-container/page.tsx',
  'app/dev/ink-qa/page.tsx',
  'app/dev/clipboard-upload-proof/page.tsx',
  'app/dev/quickstart-proof/page.tsx',
  'app/api/ai/command/route.ts',
  'app/api/ai/copilot/route.ts',
  'app/api/create/theme/route.ts',
  'app/api/files/route.ts',
  'app/api/plite/ready/route.ts',
  'app/api/registry-source/[name]/route.ts',
  'app/api/docs-sidebar/route.ts',
  'app/api/search/route.ts',
  'app/api/pengpt/hand/route.ts',
  'app/r/[style]/[name]/route.ts',
];

const EXACT_COVERED_ROUTES = new Set([
  '/',
  '/account',
  '/blocks',
  '/blocks/document-migration',
  '/blocks/playground',
  '/create',
  '/dev/clipboard-upload-proof',
  '/dev/ink-qa',
  '/dev/node-selection-container',
  '/dev/quickstart-proof',
  '/docs',
  '/docs/api',
  '/docs/examples',
  '/docs/examples/html-export',
  '/docs/plugins',
  '/docs/releases',
  '/pricing',
  '/privacy',
  '/security',
  '/terms',
]);

const EXCLUDED_BLOCK_ROUTES = new Set([
  '/blocks/discussion-proof',
  '/blocks/live-block-static',
]);

const SINGLE_SEGMENT_BLOCK_PATTERN = /^\/blocks\/[^/]+$/u;
const SINGLE_SEGMENT_VIEW_PATTERN = /^\/view\/[^/]+$/u;

const TRACKED_APP_FILES = [
  'package.json',
  'next.config.ts',
  'tsconfig.json',
  'postcss.config.js',
  'source.config.ts',
  'docs-redirects.json',
  'scripts/build-next.mjs',
  'scripts/www-browser-prod.mjs',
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
  'registry/changelog/entries',
]);

const SPEC_OR_TEST_PATTERN = /\.(?:spec|test)\.[^/]+$/u;
const PLATEJS_DIST_EXTS = new Set(['.css', '.js', '.json', '.mjs']);

const normalizeRoutePath = (route) => {
  if (typeof route !== 'string') return '';
  const withoutFragment = route.split('#', 1)[0];
  const withoutQuery = withoutFragment.split('?', 1)[0];
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
};

export const canServeRoutesFromBrowserProd = (routes) => {
  if (!Array.isArray(routes) || routes.length === 0) return false;

  for (const rawRoute of routes) {
    const route = normalizeRoutePath(rawRoute);
    if (!route) return false;
    if (EXACT_COVERED_ROUTES.has(route)) continue;
    if (
      SINGLE_SEGMENT_BLOCK_PATTERN.test(route) &&
      !EXCLUDED_BLOCK_ROUTES.has(route)
    ) {
      continue;
    }
    if (SINGLE_SEGMENT_VIEW_PATTERN.test(route)) continue;
    if (
      route.startsWith('/docs/') &&
      !route.startsWith('/docs/releases/') &&
      route !== '/docs/examples/server-side' &&
      !route.startsWith('/docs/examples/server-side/')
    ) {
      continue;
    }
    return false;
  }

  return true;
};

/**
 * @param {{ env?: Record<string, string | undefined>; routes?: string[]; shared?: boolean }} [options]
 */
export const resolveBrowserServerMode = ({
  env = process.env,
  routes = [],
  shared = false,
} = {}) => {
  if (env.PLATE_WWW_BROWSER_SERVER_MODE === 'dev') return 'dev';
  if (env.PLATE_WWW_BROWSER_SERVER_MODE === 'prod' || shared) return 'prod';
  return canServeRoutesFromBrowserProd(routes) ? 'prod' : 'dev';
};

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
    (_rel, name) => !SPEC_OR_TEST_PATTERN.test(name)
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

const readBrowserProdManifest = (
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

export const browserProdBuildLockPath = (appRoot) => {
  const hash = createHash('sha256')
    .update(realpathSync(appRoot))
    .digest('hex')
    .slice(0, 12);
  const lockParent =
    process.platform !== 'win32' && existsSync('/tmp') ? '/tmp' : tmpdir();
  return path.join(lockParent, `plate-www-browser-prod-build-${hash}.lock`);
};

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

export const tryAcquireBuildLock = (lockPath, nowMs = Date.now()) => {
  try {
    const fd = openSync(lockPath, 'wx');
    try {
      writeFileSync(fd, `${process.pid}\n`, 'utf-8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error) {
    if (error?.code !== 'EEXIST') return false;
    try {
      const ownerPid = Number.parseInt(
        readFileSync(lockPath, 'utf-8').trim(),
        10
      );
      if (isProcessAlive(ownerPid)) return false;
      const lockAgeMs = nowMs - statSync(lockPath).mtimeMs;
      if (Number.isNaN(ownerPid) && lockAgeMs < 5000) return false;
      unlinkSync(lockPath);
      return tryAcquireBuildLock(lockPath, nowMs);
    } catch {
      return false;
    }
  }
};

const waitDelay = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });

export const acquireBuildLock = async (
  lockPath,
  signal,
  timeoutMs = BUILD_LOCK_TIMEOUT_MS
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return false;
    if (tryAcquireBuildLock(lockPath)) return true;
    await waitDelay(BUILD_LOCK_POLL_INTERVAL_MS, signal);
  }
  throw new Error(
    `Timed out waiting ${timeoutMs}ms for www browser-prod build lock at ${lockPath}`
  );
};

const runChild = (cwd, command, args, env, onActiveChild) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: 'inherit',
    });

    onActiveChild?.(child);

    child.once('error', (error) => {
      onActiveChild?.(null);
      reject(error);
    });

    child.once('close', (code, signal) => {
      onActiveChild?.(null);
      resolve({ code, signal });
    });
  });

const writeManifestAtomically = (distDir, inputDigest, statSignature) => {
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

/**
 * @param {{ appRoot: string; distDirName?: string; env?: Record<string, string | undefined>; force?: boolean; onActiveChild?: ((child: import('node:child_process').ChildProcess | null) => void); signal?: AbortSignal }} options
 */
export const buildWwwBrowserProdIfStale = async ({
  appRoot,
  distDirName = BROWSER_PROD_DIST_DIR,
  env = process.env,
  force = false,
  onActiveChild,
  signal,
}) => {
  const repoRoot = path.resolve(appRoot, '../..');
  const hasPrebuiltPlatejs = (env.PLATE_DIST_PREBUILT ?? '')
    .split(',')
    .map((item) => item.trim())
    .includes('platejs');
  const shouldRunDistEnsure =
    !hasPrebuiltPlatejs &&
    (path.resolve(repoRoot) !== WORKSPACE_REPO_ROOT ||
      needsPlateDistBuild(repoRoot, { env }));
  if (shouldRunDistEnsure) {
    const distEnsureResult = await runChild(
      repoRoot,
      process.execPath,
      ['tooling/scripts/ensure-platejs-dist.mjs'],
      { ...env },
      onActiveChild
    );
    if (signal?.aborted) return null;
    if (distEnsureResult.code !== 0) {
      throw new Error(
        `node tooling/scripts/ensure-platejs-dist.mjs failed with exit code ${distEnsureResult.code ?? 1}`
      );
    }
  }

  const lockPath = browserProdBuildLockPath(appRoot);
  const locked = await acquireBuildLock(lockPath, signal);
  if (!locked) return null;

  try {
    const shouldForce = force || env.PLATE_WWW_BROWSER_FORCE_BUILD === '1';
    const statSignature = computeBrowserProdStatSignature(appRoot);
    const existingManifest = shouldForce
      ? null
      : readBrowserProdManifest(appRoot, distDirName);

    if (
      existingManifest &&
      typeof existingManifest.inputDigest === 'string' &&
      existingManifest.statSignature === statSignature
    ) {
      return {
        built: false,
        distDirName,
        inputDigest: existingManifest.inputDigest,
      };
    }

    const inputDigest = computeBrowserProdInputDigest(appRoot);

    if (existingManifest && existingManifest.inputDigest === inputDigest) {
      writeManifestAtomically(
        path.join(appRoot, distDirName),
        inputDigest,
        statSignature
      );
      return { built: false, distDirName, inputDigest };
    }

    const buildEnv = {
      ...env,
      NEXT_PUBLIC_PLATE_BROWSER_HANDLE: '1',
      NODE_ENV: 'production',
      PLATE_BUILD_BASIC: '0',
      PLATE_WWW_BROWSER_PROD: '1',
      PLATE_WWW_DIST_DIR: distDirName,
      PLATE_WWW_DYNAMIC_DOCS: '1',
      PLATE_WWW_PLITE: '1',
      PLATE_WWW_SKIP_MDX_INIT: '1',
      PLATE_WWW_SYNC_DEMO: '1',
    };

    const buildResult = await runChild(
      appRoot,
      process.execPath,
      [
        'scripts/build-next.mjs',
        '--turbopack',
        '--debug-build-paths',
        WWW_BROWSER_PROD_BUILD_PATHS.join(','),
      ],
      buildEnv,
      onActiveChild
    );

    if (signal?.aborted) return null;
    if (buildResult.code !== 0) {
      throw new Error(
        `www browser-prod build failed with exit code ${buildResult.code ?? 1}`
      );
    }

    writeManifestAtomically(
      path.join(appRoot, distDirName),
      inputDigest,
      computeBrowserProdStatSignature(appRoot)
    );
    return { built: true, distDirName, inputDigest };
  } finally {
    rmSync(lockPath, { force: true });
  }
};
