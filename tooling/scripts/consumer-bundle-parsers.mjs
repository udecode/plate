// Built-app route preload parsers, static client chunk cycle detection, and
// source/dist freshness probes extracted from measure-consumer-bundles.mjs.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

import { findTopLevelAwaitInSource } from './check-package-build-artifacts.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DOC_ROUTE_IDS = ['__root__', '/_main', '/_main/$documentId'];
const AGENT_ROUTE_KEY = '/page';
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
  hash.update(existsSync(plateStamp) ? readFileSync(plateStamp) : 'missing');
  hash.update('\0');

  for (const distFile of [
    path.join(root, 'packages/platejs/dist/index.js'),
    path.join(root, 'packages/platejs/dist/react/index.js'),
  ]) {
    if (!existsSync(distFile)) continue;
    hash.update(`dist:${path.relative(root, distFile)}\0`);
    hash.update(readFileSync(distFile));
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
      hash.update(readFileSync(full));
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
    hash.update(`cfg:${path.relative(appRoot, configFile)}\0`);
    hash.update(readFileSync(configFile));
    hash.update('\0');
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
const BROWSER_IMPORT_CONDITIONS = ['browser', 'import', 'default'];
const SOURCE_RESOLVE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
];
const PACKAGE_SOURCE_PATHS = [
  'packages/platejs/src',
  'packages/platejs/package.json',
  'packages/platejs/scripts/build-vnext.mjs',
  'packages/platejs/scripts/build-initializers.mjs',
];
const STATIC_RELATIVE_IMPORT_RE =
  /import\s*(?:[^;"']*?\s*from\s*)?["']\.\/([^"']+\.js)["']/gu;

export const round1 = (value) => Math.round(value * 10) / 10;

export const sha256Short = (data) =>
  createHash('sha256').update(data).digest('hex').slice(0, 16);

export function detectDirtyPackageSources(root = REPO_ROOT) {
  try {
    const out = execFileSync(
      'git',
      ['status', '--porcelain', '--', ...PACKAGE_SOURCE_PATHS],
      {
        cwd: root,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    ).trimEnd();
    if (!out) return [];
    return out
      .split('\n')
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export const readHeadCommit = (root) => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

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

const CONSUMER_SUBPATHS = {
  core: './core',
  outline: './toc',
  react: './react',
  static: './static',
};

function readJsonIfExists(filePath) {
  return existsSync(filePath)
    ? JSON.parse(readFileSync(filePath, 'utf-8'))
    : null;
}

function resolveExportDistTarget(pkgJson, exportKey) {
  const entry = pkgJson?.exports?.[exportKey];
  const target = resolveConditionTarget(entry, BROWSER_IMPORT_CONDITIONS);
  return typeof target === 'string' && !target.includes('*') ? target : null;
}

export function plateConsumerDistEntries(root) {
  const pkgDir = path.join(root, 'packages/platejs');
  const pkgJson = readJsonIfExists(path.join(pkgDir, 'package.json'));
  if (pkgJson?.exports && typeof pkgJson.exports === 'object') {
    return Object.fromEntries(
      Object.entries(CONSUMER_SUBPATHS).map(([key, exportKey]) => {
        const target = resolveExportDistTarget(pkgJson, exportKey);
        return [key, target ? path.resolve(pkgDir, target) : null];
      })
    );
  }
  const dist = path.join(pkgDir, 'dist');
  return {
    core: path.join(dist, 'core/index.js'),
    outline: path.join(dist, 'toc/index.js'),
    react: path.join(dist, 'react/index.js'),
    static: path.join(dist, 'static/index.js'),
  };
}

export function plateConsumerSourceEntries(root) {
  const pkgDir = path.join(root, 'packages/platejs');
  const src = path.join(pkgDir, 'src');
  const pkgJson = readJsonIfExists(path.join(pkgDir, 'package.json'));
  const sourceMap = readJsonIfExists(
    path.join(pkgDir, 'scripts/subpath-source-map.json')
  );
  if (pkgJson?.exports && typeof pkgJson.exports === 'object') {
    return Object.fromEntries(
      Object.entries(CONSUMER_SUBPATHS).map(([key, exportKey]) => {
        const target = resolveExportDistTarget(pkgJson, exportKey);
        if (!target) return [key, null];
        if (sourceMap) {
          const rel = sourceMap[exportKey];
          return [key, typeof rel === 'string' ? path.join(src, rel) : null];
        }
        return [key, mapPackageTargetToSource(pkgDir, target)];
      })
    );
  }
  const reactSource = path.join(src, 'subpaths/react/index.ts');
  return {
    core: path.join(src, 'core/index.ts'),
    outline: path.join(src, 'features/toc/index.ts'),
    react: existsSync(reactSource)
      ? reactSource
      : path.join(src, 'react/index.tsx'),
    static: path.join(src, 'static/index.ts'),
  };
}

/**
 * Detect built dist artifacts that are older than their non-test source files
 * so stale dist can never silently stamp HEAD or pass a bundle check.
 */
export function detectStaleDist(
  root = REPO_ROOT,
  { packagesOnly = false, precomputedAppHashes = null } = {}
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

  checkArtifact(
    'packages/platejs/dist',
    Object.values(plateConsumerDistEntries(resolvedRoot)).filter(Boolean),
    [path.join(resolvedRoot, 'packages/platejs/src')],
    [
      path.join(resolvedRoot, 'packages/platejs/package.json'),
      path.join(
        resolvedRoot,
        'packages/platejs/scripts/subpath-source-map.json'
      ),
    ]
  );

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

function resolveConditionTarget(value, conditionOrder) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of conditionOrder) {
    if (key in value) {
      const resolved = resolveConditionTarget(value[key], conditionOrder);
      if (resolved) return resolved;
    }
  }
  return null;
}

function mapPackageTargetToSource(pkgDir, targetRel) {
  if (typeof targetRel !== 'string' || targetRel.includes('*')) return null;
  const normalized = targetRel.replace(/^\.\//u, '');
  if (normalized.startsWith('src/')) {
    const direct = path.resolve(pkgDir, normalized);
    return existsSync(direct) ? direct : null;
  }
  if (!normalized.startsWith('dist/')) return null;
  const stem = `src/${normalized.slice('dist/'.length)}`.replace(
    /\.[cm]?js$/u,
    ''
  );
  for (const ext of SOURCE_RESOLVE_EXTS) {
    const candidate = path.resolve(pkgDir, `${stem}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function buildSourceTsconfig(resolvedRoot) {
  const plateTsPath = path.join(resolvedRoot, 'packages/platejs/tsconfig.json');
  const paths = {};
  if (existsSync(plateTsPath)) {
    const plateTs = JSON.parse(readFileSync(plateTsPath, 'utf-8'));
    for (const [key, values] of Object.entries(
      plateTs.compilerOptions?.paths ?? {}
    )) {
      if (!Array.isArray(values)) continue;
      paths[key] = values.map((entry) =>
        path.resolve(resolvedRoot, 'packages/platejs', entry)
      );
    }
  }
  // Override tsconfig paths for conditional package #imports (e.g. #html-parser)
  // with their browser-condition source files so --from-source matches --target=browser dist.
  const pkgDir = path.join(resolvedRoot, 'packages/platejs');
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (existsSync(pkgJsonPath)) {
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
    for (const [subpath, target] of Object.entries(pkgJson.imports ?? {})) {
      if (!subpath.startsWith('#') || subpath.includes('*')) continue;
      const browserTarget = resolveConditionTarget(
        target,
        BROWSER_IMPORT_CONDITIONS
      );
      const sourceTarget = mapPackageTargetToSource(pkgDir, browserTarget);
      if (sourceTarget) {
        paths[subpath] = [sourceTarget];
      }
    }
  }
  return {
    compilerOptions: {
      jsx: 'react-jsx',
      moduleResolution: 'bundler',
      paths,
    },
  };
}

function findCyclesInGraph(files, adj, filter) {
  const visited = new Set();
  const stack = new Set();
  const seenKeys = new Set();
  const cycles = [];

  function dfs(node, trail) {
    visited.add(node);
    stack.add(node);
    for (const next of adj.get(node) ?? []) {
      if (stack.has(next)) {
        const cycle = trail.slice(trail.indexOf(next)).concat(next);
        if (cycle.some((chunk) => filter(chunk))) {
          const key = cycle.join(' -> ');
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            cycles.push(cycle);
          }
        }
      } else if (!visited.has(next)) {
        dfs(next, trail.concat(next));
      }
    }
    stack.delete(node);
  }

  for (const file of files) {
    if (!visited.has(file)) dfs(file, [file]);
  }

  return cycles;
}

/**
 * Read every built client `.js` chunk once to detect both static circular ESM
 * import cycles and top-level await.
 */
export function scanClientChunks(
  clientAssetsDir,
  { cycleFilter = () => true } = {}
) {
  if (!existsSync(clientAssetsDir)) {
    return { cycles: [], topLevelAwaits: [] };
  }

  const files = readdirSync(clientAssetsDir)
    .filter((name) => name.endsWith('.js'))
    .sort((a, b) => a.localeCompare(b));
  const fileSet = new Set(files);
  const adj = new Map();
  const topLevelAwaits = [];

  for (const file of files) {
    const source = readFileSync(path.join(clientAssetsDir, file), 'utf-8');
    const deps = new Set();
    for (const match of source.matchAll(STATIC_RELATIVE_IMPORT_RE)) {
      const target = match[1];
      if (target && fileSet.has(target)) deps.add(target);
    }
    adj.set(
      file,
      [...deps].sort((a, b) => a.localeCompare(b))
    );

    const hit = findTopLevelAwaitInSource(source, file);
    if (hit) {
      topLevelAwaits.push({
        column: hit.column + 1,
        file,
        line: hit.line,
      });
    }
  }

  return {
    cycles: findCyclesInGraph(files, adj, cycleFilter),
    topLevelAwaits,
  };
}

/**
 * Detect static circular ESM import cycles between built client chunks.
 * Circular chunks inside @ui-sdk or @tanstack cause var-hoisted bindings and
 * constructors to evaluate before sibling chunk initialization completes.
 */
export function findClientChunkCycles(
  clientAssetsDir,
  { filter = () => true } = {}
) {
  if (!existsSync(clientAssetsDir)) return [];

  const files = readdirSync(clientAssetsDir)
    .filter((name) => name.endsWith('.js'))
    .sort((a, b) => a.localeCompare(b));
  const fileSet = new Set(files);
  const adj = new Map();

  for (const file of files) {
    const source = readFileSync(path.join(clientAssetsDir, file), 'utf-8');
    const deps = new Set();
    for (const match of source.matchAll(STATIC_RELATIVE_IMPORT_RE)) {
      const target = match[1];
      if (target && fileSet.has(target)) deps.add(target);
    }
    adj.set(
      file,
      [...deps].sort((a, b) => a.localeCompare(b))
    );
  }

  return findCyclesInGraph(files, adj, filter);
}

/**
 * Detect top-level await in built client chunks. Top-level await propagates
 * async ESM evaluation up the static import graph and triggers Safari/WebKit
 * initialization races when chunks are concurrently imported.
 */
export function findClientChunkTopLevelAwaits(clientAssetsDir) {
  if (!existsSync(clientAssetsDir)) return [];

  const hits = [];
  const files = readdirSync(clientAssetsDir)
    .filter((name) => name.endsWith('.js'))
    .sort((a, b) => a.localeCompare(b));

  for (const file of files) {
    const source = readFileSync(path.join(clientAssetsDir, file), 'utf-8');
    const hit = findTopLevelAwaitInSource(source, file);
    if (hit) {
      hits.push({
        column: hit.column + 1,
        file,
        line: hit.line,
      });
    }
  }

  return hits;
}

/**
 * Parse a TanStack Start app's built manifest (Space or Paper) for the
 * interactive document route chain (`__root__` + `/_main` + `/_main/$documentId`).
 */
export async function parseTanstackDocumentPreloads(
  appDir,
  { routeIds = DOC_ROUTE_IDS } = {}
) {
  const serverAssets = path.join(appDir, 'dist/server/assets');
  const clientDir = path.join(appDir, 'dist/client');

  if (!existsSync(serverAssets) || !existsSync(clientDir)) {
    return null;
  }

  const manifestFile = readdirSync(serverAssets).find(
    (name) =>
      name.startsWith('_tanstack-start-manifest_') && name.endsWith('.js')
  );

  if (!manifestFile) return null;

  const manifestPath = path.join(serverAssets, manifestFile);
  const mod = await import(
    `${pathToFileURL(manifestPath).href}?t=${Date.now()}`
  );
  const manifest =
    typeof mod.tsrStartManifest === 'function' ? mod.tsrStartManifest() : mod;
  const routes = manifest?.routes ?? {};

  const assetSet = new Set();
  const missingRoutes = [];
  for (const id of routeIds) {
    const entry = routes[id];
    if (!entry) {
      missingRoutes.push(id);
      continue;
    }
    if (typeof entry.filePath === 'string' && entry.filePath.endsWith('.js')) {
      assetSet.add(entry.filePath);
    }
    for (const preload of entry.preloads ?? []) {
      if (typeof preload === 'string' && preload.endsWith('.js')) {
        assetSet.add(preload);
      }
    }
  }

  if (missingRoutes.length > 0) {
    return {
      fingerprint: null,
      missingAssets: [],
      missingRoutes,
      preloadCount: null,
      preloadGzipKb: null,
      preloadRawKb: null,
      topChunks: [],
    };
  }

  if (assetSet.size === 0) return null;

  const chunks = [];
  const missingAssets = [];
  const assetHashes = [];
  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  for (const assetRel of [...assetSet].sort((a, b) => a.localeCompare(b))) {
    const full = path.join(clientDir, assetRel.replace(/^\//u, ''));
    if (!existsSync(full)) {
      missingAssets.push(assetRel);
      continue;
    }
    const buf = readFileSync(full);
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    totalRawBytes += buf.length;
    totalGzipBytes += gzipBytes;
    assetHashes.push(`${assetRel}:${sha256Short(buf)}`);
    chunks.push({
      asset: assetRel,
      gzipKb: round1(gzipBytes / 1024),
      rawKb: round1(buf.length / 1024),
    });
  }

  if (missingAssets.length > 0) {
    missingAssets.sort((a, b) => a.localeCompare(b));
    return {
      fingerprint: null,
      manifestFile,
      missingAssets,
      preloadCount: null,
      preloadGzipKb: null,
      preloadRawKb: null,
      topChunks: [],
    };
  }

  if (chunks.length === 0) return null;

  chunks.sort((a, b) => b.gzipKb - a.gzipKb || a.asset.localeCompare(b.asset));

  return {
    fingerprint: sha256Short(assetHashes.join('\n')),
    manifestFile,
    missingAssets: [],
    preloadCount: chunks.length,
    preloadGzipKb: round1(totalGzipBytes / 1024),
    preloadRawKb: round1(totalRawBytes / 1024),
    topChunks: chunks.slice(0, 20),
  };
}

export const parseSpaceDocumentPreloads = parseTanstackDocumentPreloads;

/**
 * Parse a built Next.js App Router app (Agent) for the initial JS chunks
 * delivered on its main workspace route (`rootMainFiles` + route `entryJSFiles`).
 */
export function parseNextRouteInitialJs(
  appDir,
  { routeKey = AGENT_ROUTE_KEY } = {}
) {
  const nextDir = path.join(appDir, '.next');
  const buildManifestPath = path.join(nextDir, 'build-manifest.json');
  const manifestRel = `${routeKey.replace(/^\//u, '')}_client-reference-manifest.js`;
  const clientManifestPath = path.join(nextDir, 'server', 'app', manifestRel);

  if (!existsSync(buildManifestPath) || !existsSync(clientManifestPath)) {
    return null;
  }

  const buildManifest = JSON.parse(readFileSync(buildManifestPath, 'utf-8'));
  const clientManifestSource = readFileSync(clientManifestPath, 'utf-8');
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientManifestSource, sandbox, { timeout: 500 });
  const routeManifest = sandbox.__RSC_MANIFEST?.[routeKey];

  if (
    !routeManifest ||
    !routeManifest.entryJSFiles ||
    typeof routeManifest.entryJSFiles !== 'object'
  ) {
    return {
      fingerprint: null,
      manifestFile: manifestRel,
      missingAssets: [],
      missingRoutes: [routeKey],
      preloadCount: null,
      preloadGzipKb: null,
      preloadRawKb: null,
      topChunks: [],
    };
  }

  const assetSet = new Set();
  for (const file of buildManifest.rootMainFiles ?? []) {
    if (typeof file === 'string' && file.endsWith('.js')) {
      assetSet.add(file);
    }
  }
  for (const files of Object.values(routeManifest.entryJSFiles)) {
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      if (typeof file === 'string' && file.endsWith('.js')) {
        assetSet.add(file);
      }
    }
  }

  if (assetSet.size === 0) return null;

  const chunks = [];
  const missingAssets = [];
  const assetHashes = [];
  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  for (const assetRel of [...assetSet].sort((a, b) => a.localeCompare(b))) {
    const full = path.join(nextDir, assetRel.replace(/^\//u, ''));
    if (!existsSync(full)) {
      missingAssets.push(assetRel);
      continue;
    }
    const buf = readFileSync(full);
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    totalRawBytes += buf.length;
    totalGzipBytes += gzipBytes;
    assetHashes.push(`${assetRel}:${sha256Short(buf)}`);
    chunks.push({
      asset: assetRel,
      gzipKb: round1(gzipBytes / 1024),
      rawKb: round1(buf.length / 1024),
    });
  }

  if (missingAssets.length > 0) {
    missingAssets.sort((a, b) => a.localeCompare(b));
    return {
      fingerprint: null,
      manifestFile: manifestRel,
      missingAssets,
      preloadCount: null,
      preloadGzipKb: null,
      preloadRawKb: null,
      topChunks: [],
    };
  }

  if (chunks.length === 0) return null;

  chunks.sort((a, b) => b.gzipKb - a.gzipKb || a.asset.localeCompare(b.asset));

  return {
    fingerprint: sha256Short(assetHashes.join('\n')),
    manifestFile: manifestRel,
    missingAssets: [],
    preloadCount: chunks.length,
    preloadGzipKb: round1(totalGzipBytes / 1024),
    preloadRawKb: round1(totalRawBytes / 1024),
    topChunks: chunks.slice(0, 20),
  };
}
