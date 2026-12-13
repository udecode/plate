#!/usr/bin/env node
// Deterministic consumer gzip & Space/Paper/Agent initial route preload budget measurement + shrink-only gate.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

import { templateWebAbs, templateWebRel } from './template-layout.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const METRICS_REL_PATH = 'tooling/scripts/ceo/consumer-bundle-metrics.json';
const DOC_ROUTE_IDS = ['__root__', '/_main', '/_main/$documentId'];
const AGENT_ROUTE_KEY = '/page';
const TEST_FILE_RE = /(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u;
const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/u;

const FORBIDDEN_NON_LENS_MODULES = [
  'lens-bootstrap',
  'lens-runtime',
  'lens-write-adapter',
  'lens-change-lift',
  'lens-change-project',
  'lens-text-mask',
  'lens-elements',
];

const FORBIDDEN_BROWSER_HTML_MODULES = ['htmlAstBackend', 'parse5', 'entities'];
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

const round1 = (value) => Math.round(value * 10) / 10;

const sha256Short = (data) =>
  createHash('sha256').update(data).digest('hex').slice(0, 16);

const PACKAGE_SOURCE_PATHS = [
  'packages/plitejs/src',
  'packages/platejs/src',
  'packages/plitejs/package.json',
  'packages/platejs/package.json',
  'packages/plitejs/tsdown.config.mts',
  'packages/platejs/tsdown.config.mts',
];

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

const readHeadCommit = (root) => {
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
      if (TEST_FILE_RE.test(rel)) continue;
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
  { packagesOnly = false } = {}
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
    'packages/plitejs/dist',
    [
      path.join(resolvedRoot, 'packages/plitejs/dist/index.js'),
      path.join(resolvedRoot, 'packages/plitejs/dist/react/index.js'),
    ],
    [path.join(resolvedRoot, 'packages/plitejs/src')],
    [path.join(resolvedRoot, 'packages/plitejs/package.json')]
  );

  checkArtifact(
    'packages/platejs/dist',
    [path.join(resolvedRoot, 'packages/platejs/dist/react/index.js')],
    [path.join(resolvedRoot, 'packages/platejs/src')],
    [path.join(resolvedRoot, 'packages/platejs/package.json')]
  );

  if (!packagesOnly) {
    const packageDists = [
      path.join(resolvedRoot, 'packages/plitejs/dist/index.js'),
      path.join(resolvedRoot, 'packages/plitejs/dist/react/index.js'),
      path.join(resolvedRoot, 'packages/platejs/dist/react/index.js'),
    ];

    for (const appName of ['space', 'paper']) {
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
          checkArtifact(
            appDistRel,
            [path.join(serverAssets, manifestFile)],
            [templateWebAbs(resolvedRoot, appName, 'src')],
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
    if (existsSync(agentManifest) && existsSync(agentBuildManifest)) {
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

function buildSourceTsconfig(resolvedRoot) {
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
  for (const pkgRel of ['packages/plitejs', 'packages/platejs']) {
    const pkgDir = path.join(resolvedRoot, pkgRel);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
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

const STATIC_RELATIVE_IMPORT_RE =
  /import\s*(?:[^;"']*?\s*from\s*)?["']\.\/([^"']+\.js)["']/gu;
const CRITICAL_VENDOR_CHUNK_RE = /^(?:ui-sdk|ui-vendor|tanstack-vendor)\b/u;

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

/**
 * Bundle a minimal consumer snippet with Bun (minified browser target, React
 * external) and return exact raw & gzip KB, output hash, and any forbidden
 * bundled modules detected via the Bun metafile.
 */
export function measureConsumerEntry({
  entryCode,
  forbiddenModules = [],
  name,
  repoRoot = REPO_ROOT,
  tsconfig = { compilerOptions: { moduleResolution: 'bundler' } },
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const metaPath = path.join(workDir, `${name}.meta.json`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig));
    execFileSync(
      'bun',
      [
        'build',
        entryPath,
        '--minify',
        '--target=browser',
        '--external=react',
        '--external=react-dom',
        '--external=react/jsx-runtime',
        '--external=react/jsx-dev-runtime',
        `--metafile=${metaPath}`,
        `--tsconfig-override=${tsconfigPath}`,
        `--outfile=${outPath}`,
      ],
      { cwd: repoRoot, stdio: 'pipe' }
    );
    const buf = readFileSync(outPath);
    const gzipBytes = gzipSync(buf, { level: 9 }).length;
    const meta = existsSync(metaPath)
      ? JSON.parse(readFileSync(metaPath, 'utf-8'))
      : null;
    const inputFiles = Object.keys(meta?.inputs ?? {});
    const forbiddenImports =
      forbiddenModules.length > 0
        ? inputFiles
            .filter((input) => {
              const normalized = input.replaceAll('\\', '/');
              const base = path.basename(normalized);
              return forbiddenModules.some(
                (stem) =>
                  base === stem ||
                  base.startsWith(`${stem}.`) ||
                  base.startsWith(`${stem}-`) ||
                  normalized.includes(`/node_modules/${stem}/`)
              );
            })
            .sort((a, b) => a.localeCompare(b))
        : [];
    return {
      forbiddenImports,
      gzipBytes,
      gzipKb: round1(gzipBytes / 1024),
      inputCount: inputFiles.length,
      rawBytes: buf.length,
      rawKb: round1(buf.length / 1024),
      sha256: sha256Short(buf),
    };
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

export async function collectConsumerBundleMetrics(
  root = REPO_ROOT,
  { fromSource = false, packagesOnly = false } = {}
) {
  const resolvedRoot = path.resolve(root);
  const mode = fromSource ? 'source' : 'dist';
  const tsconfig = fromSource
    ? buildSourceTsconfig(resolvedRoot)
    : { compilerOptions: { moduleResolution: 'bundler' } };

  const pliteIndex = path.join(
    resolvedRoot,
    fromSource
      ? 'packages/plitejs/src/index.ts'
      : 'packages/plitejs/dist/index.js'
  );
  const pliteReactIndex = path.join(
    resolvedRoot,
    fromSource
      ? 'packages/plitejs/src/react/index.ts'
      : 'packages/plitejs/dist/react/index.js'
  );
  const pliteOutlineIndex = path.join(
    resolvedRoot,
    fromSource
      ? 'packages/plitejs/src/outline/index.ts'
      : 'packages/plitejs/dist/outline/index.js'
  );
  const plateStaticIndex = path.join(
    resolvedRoot,
    fromSource
      ? 'packages/platejs/src/static/index.ts'
      : 'packages/platejs/dist/static/index.js'
  );
  const plateReactIndex = path.join(
    resolvedRoot,
    fromSource
      ? 'packages/platejs/src/react/index.tsx'
      : 'packages/platejs/dist/react/index.js'
  );

  const staleArtifacts = fromSource
    ? []
    : detectStaleDist(resolvedRoot, { packagesOnly });

  const pliteCore = existsSync(pliteIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor } from ${JSON.stringify(pliteIndex)};\nconsole.log(createEditor);\n`,
        forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
        name: 'plite-core',
        repoRoot: resolvedRoot,
        tsconfig,
      })
    : null;

  const pliteReact = existsSync(pliteReactIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(pliteReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
        forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
        name: 'plite-react',
        repoRoot: resolvedRoot,
        tsconfig,
      })
    : null;

  const plateReact = existsSync(plateReactIndex)
    ? measureConsumerEntry({
        entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(plateReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
        forbiddenModules: [
          ...FORBIDDEN_NON_LENS_MODULES,
          ...FORBIDDEN_BROWSER_HTML_MODULES,
        ],
        name: 'plate-react',
        repoRoot: resolvedRoot,
        tsconfig,
      })
    : null;

  const pliteOutlineFold = existsSync(pliteOutlineIndex)
    ? measureConsumerEntry({
        entryCode: `import { createFoldController } from ${JSON.stringify(pliteOutlineIndex)};\nconsole.log(createFoldController);\n`,
        forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
        name: 'plite-outline-fold',
        repoRoot: resolvedRoot,
        tsconfig,
      })
    : null;

  const plateStatic = existsSync(plateStaticIndex)
    ? measureConsumerEntry({
        entryCode: `import { EditorStatic } from ${JSON.stringify(plateStaticIndex)};\nconsole.log(EditorStatic);\n`,
        forbiddenModules: [
          ...FORBIDDEN_NON_LENS_MODULES,
          ...FORBIDDEN_BROWSER_HTML_MODULES,
        ],
        name: 'plate-static',
        repoRoot: resolvedRoot,
        tsconfig,
      })
    : null;

  const spaceDoc = packagesOnly
    ? null
    : await parseTanstackDocumentPreloads(
        templateWebAbs(resolvedRoot, 'space')
      );

  const paperDoc = packagesOnly
    ? null
    : await parseTanstackDocumentPreloads(
        templateWebAbs(resolvedRoot, 'paper')
      );

  const agentWorkspace = packagesOnly
    ? null
    : parseNextRouteInitialJs(templateWebAbs(resolvedRoot, 'agent'));

  const vendorChunkCycles = packagesOnly
    ? []
    : ['space', 'paper'].flatMap((appName) => {
        const appRel = templateWebRel(resolvedRoot, appName);
        return findClientChunkCycles(
          path.join(resolvedRoot, appRel, 'dist/client/assets'),
          { filter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
        ).map((cycle) => ({ app: `private-apps/${appName}`, cycle }));
      });

  const forbiddenImports = [
    { data: pliteCore, entry: 'pliteCore' },
    { data: pliteReact, entry: 'pliteReact' },
    { data: plateReact, entry: 'plateReact' },
    { data: plateStatic, entry: 'plateStatic' },
    { data: pliteOutlineFold, entry: 'pliteOutlineFold' },
  ]
    .filter(({ data }) => (data?.forbiddenImports?.length ?? 0) > 0)
    .map(({ data, entry }) => ({
      entry,
      modules: data?.forbiddenImports ?? [],
    }));

  const headCommit = readHeadCommit(resolvedRoot);
  const measuredAt = new Date().toISOString();
  const distFingerprint = sha256Short(
    JSON.stringify({
      agentWorkspace: agentWorkspace?.fingerprint ?? null,
      mode,
      paperDoc: paperDoc?.fingerprint ?? null,
      plateReact: plateReact?.sha256 ?? null,
      pliteCore: pliteCore?.sha256 ?? null,
      pliteReact: pliteReact?.sha256 ?? null,
      spaceDoc: spaceDoc?.fingerprint ?? null,
    })
  );

  return {
    commit: headCommit,
    details: {
      agentWorkspace,
      forbiddenImports,
      mode,
      paperDoc,
      plateReact,
      plateStatic,
      pliteCore,
      pliteOutlineFold,
      pliteReact,
      provenance: {
        agentWorkspaceFingerprint: agentWorkspace?.fingerprint ?? null,
        distFingerprint,
        headCommit,
        mode,
        paperDocFingerprint: paperDoc?.fingerprint ?? null,
        plateReactSha256: plateReact?.sha256 ?? null,
        pliteCoreSha256: pliteCore?.sha256 ?? null,
        pliteReactSha256: pliteReact?.sha256 ?? null,
        spaceDocFingerprint: spaceDoc?.fingerprint ?? null,
      },
      spaceDoc,
      staleArtifacts,
      vendorChunkCycles,
    },
    distFingerprint,
    measuredAt,
    metrics: {
      agentWorkspacePreloadCount: agentWorkspace?.preloadCount ?? null,
      agentWorkspacePreloadGzipKb: agentWorkspace?.preloadGzipKb ?? null,
      commit: headCommit,
      distFingerprint,
      measuredAt,
      paperDocPreloadCount: paperDoc?.preloadCount ?? null,
      paperDocPreloadGzipKb: paperDoc?.preloadGzipKb ?? null,
      plateReactGzipKb: plateReact?.gzipKb ?? null,
      plateStaticGzipKb: plateStatic?.gzipKb ?? null,
      pliteCoreGzipKb: pliteCore?.gzipKb ?? null,
      pliteOutlineFoldGzipKb: pliteOutlineFold?.gzipKb ?? null,
      pliteReactGzipKb: pliteReact?.gzipKb ?? null,
      spaceDocPreloadCount: spaceDoc?.preloadCount ?? null,
      spaceDocPreloadGzipKb: spaceDoc?.preloadGzipKb ?? null,
    },
  };
}

const PACKAGE_KB_BUDGET_KEYS = [
  'pliteCoreGzipKb',
  'pliteReactGzipKb',
  'plateReactGzipKb',
];
const APP_KB_BUDGET_KEYS = [
  'spaceDocPreloadGzipKb',
  'paperDocPreloadGzipKb',
  'agentWorkspacePreloadGzipKb',
];
const APP_COUNT_BUDGET_KEYS = [
  'spaceDocPreloadCount',
  'paperDocPreloadCount',
  'agentWorkspacePreloadCount',
];
const KB_BUDGET_KEYS = [...PACKAGE_KB_BUDGET_KEYS, ...APP_KB_BUDGET_KEYS];

const DEFAULT_TOLERANCE_KB = 10;
const DEFAULT_SPACE_TOLERANCE_KB = 25;
const DEFAULT_PRELOAD_COUNT_TOLERANCE = 10;

/**
 * Evaluate shrink-only budget against a recorded baseline.
 * Fails when any measured metric exceeds baseline + tolerance, preload count
 * jumps beyond toleranceCount, a baselined metric is missing, measured dist
 * artifacts are older than source, or a non-lens bundle pulls forbidden lens
 * runtime modules.
 */
export function evaluateShrinkOnlyBudget(
  current,
  baseline,
  {
    forbiddenImports = [],
    packagesOnly = false,
    spaceToleranceKb = DEFAULT_SPACE_TOLERANCE_KB,
    staleArtifacts = [],
    toleranceCount = DEFAULT_PRELOAD_COUNT_TOLERANCE,
    toleranceKb = DEFAULT_TOLERANCE_KB,
    vendorChunkCycles = [],
  } = {}
) {
  const regressions = [];
  const improvements = [];
  const missing = [];
  const skipped = [];
  const keys = packagesOnly ? PACKAGE_KB_BUDGET_KEYS : KB_BUDGET_KEYS;

  for (const key of keys) {
    const cur = current?.[key];
    const base = baseline?.[key];
    if (typeof base !== 'number') {
      skipped.push(key);
      continue;
    }
    if (typeof cur !== 'number') {
      missing.push({ baseline: base, key });
      continue;
    }
    const tol = APP_KB_BUDGET_KEYS.includes(key)
      ? spaceToleranceKb
      : toleranceKb;
    const delta = round1(cur - base);
    if (cur > base + tol) {
      regressions.push({ baseline: base, current: cur, delta, key });
    } else if (cur < base - tol) {
      improvements.push({ baseline: base, current: cur, delta, key });
    }
  }

  if (packagesOnly) {
    for (const key of [...APP_KB_BUDGET_KEYS, ...APP_COUNT_BUDGET_KEYS]) {
      if (typeof baseline?.[key] === 'number') {
        skipped.push(key);
      }
    }
  } else {
    for (const key of APP_COUNT_BUDGET_KEYS) {
      const curCount = current?.[key];
      const baseCount = baseline?.[key];
      if (typeof baseCount !== 'number') {
        skipped.push(key);
      } else if (typeof curCount !== 'number') {
        missing.push({ baseline: baseCount, key });
      } else {
        const delta = curCount - baseCount;
        if (curCount > baseCount + toleranceCount) {
          regressions.push({
            baseline: baseCount,
            current: curCount,
            delta,
            key,
          });
        } else if (curCount < baseCount - toleranceCount) {
          improvements.push({
            baseline: baseCount,
            current: curCount,
            delta,
            key,
          });
        }
      }
    }
  }

  return {
    forbiddenImports,
    improvements,
    missing,
    ok:
      regressions.length === 0 &&
      missing.length === 0 &&
      staleArtifacts.length === 0 &&
      forbiddenImports.length === 0 &&
      vendorChunkCycles.length === 0,
    regressions,
    skipped,
    staleArtifacts,
    vendorChunkCycles,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const shouldWrite = args.includes('--write');
  const allowDirty = args.includes('--allow-dirty');
  const shouldCheck = args.includes('--check');
  const asJson = args.includes('--json');
  const packagesOnly = args.includes('--packages-only');
  const fromSource = args.includes('--from-source');
  const tolIdx = args.indexOf('--tolerance-kb');
  const hasExplicitTolerance = tolIdx !== -1 && args[tolIdx + 1] !== undefined;
  const toleranceKb = hasExplicitTolerance
    ? Number(args[tolIdx + 1])
    : DEFAULT_TOLERANCE_KB;
  const spaceToleranceKb = hasExplicitTolerance
    ? toleranceKb
    : DEFAULT_SPACE_TOLERANCE_KB;

  if (shouldWrite && fromSource) {
    console.error(
      'Refusing --write with --from-source: build dist artifacts and run without --from-source to refresh the baseline.'
    );
    process.exit(1);
  }

  if (shouldWrite && !allowDirty) {
    const dirtySources = detectDirtyPackageSources(REPO_ROOT);
    if (dirtySources.length > 0) {
      console.error(
        `Refusing --write with uncommitted package sources (commit package edits first so consumer-bundle-metrics.json stamps the real commit, or pass --allow-dirty): ${dirtySources.slice(0, 5).join(', ')}`
      );
      process.exit(1);
    }
  }

  const result = await collectConsumerBundleMetrics(REPO_ROOT, {
    fromSource,
    packagesOnly,
  });
  const metricsPath = path.join(REPO_ROOT, METRICS_REL_PATH);

  if (shouldWrite) {
    if (result.details.staleArtifacts.length > 0) {
      console.error(
        `Refusing --write: stale dist detected (rebuild packages/plitejs, packages/platejs, and private-apps/{space,paper,agent} first):`
      );
      for (const item of result.details.staleArtifacts) {
        console.error(
          `  STALE ${item.artifact}: ${item.newestSource} is newer than dist`
        );
      }
      process.exit(1);
    }
    if (result.details.forbiddenImports.length > 0) {
      console.error(
        'Refusing --write: browser consumer bundle pulls forbidden modules:'
      );
      for (const item of result.details.forbiddenImports) {
        console.error(`  LEAK ${item.entry}: ${item.modules.join(', ')}`);
      }
      process.exit(1);
    }
    const existing = existsSync(metricsPath)
      ? JSON.parse(readFileSync(metricsPath, 'utf-8'))
      : {};
    const merged = {
      agentWorkspacePreloadCount:
        result.metrics.agentWorkspacePreloadCount ??
        existing.agentWorkspacePreloadCount ??
        null,
      agentWorkspacePreloadGzipKb:
        result.metrics.agentWorkspacePreloadGzipKb ??
        existing.agentWorkspacePreloadGzipKb ??
        null,
      commit: result.metrics.commit,
      distFingerprint: result.metrics.distFingerprint,
      measuredAt: result.metrics.measuredAt,
      paperDocPreloadCount:
        result.metrics.paperDocPreloadCount ??
        existing.paperDocPreloadCount ??
        null,
      paperDocPreloadGzipKb:
        result.metrics.paperDocPreloadGzipKb ??
        existing.paperDocPreloadGzipKb ??
        null,
      plateReactGzipKb:
        result.metrics.plateReactGzipKb ?? existing.plateReactGzipKb ?? null,
      plateStaticGzipKb:
        result.metrics.plateStaticGzipKb ?? existing.plateStaticGzipKb ?? null,
      pliteCoreGzipKb:
        result.metrics.pliteCoreGzipKb ?? existing.pliteCoreGzipKb ?? null,
      pliteOutlineFoldGzipKb:
        result.metrics.pliteOutlineFoldGzipKb ??
        existing.pliteOutlineFoldGzipKb ??
        null,
      pliteReactGzipKb:
        result.metrics.pliteReactGzipKb ?? existing.pliteReactGzipKb ?? null,
      spaceDocPreloadCount:
        result.metrics.spaceDocPreloadCount ??
        existing.spaceDocPreloadCount ??
        null,
      spaceDocPreloadGzipKb:
        result.metrics.spaceDocPreloadGzipKb ??
        existing.spaceDocPreloadGzipKb ??
        null,
    };
    mkdirSync(path.dirname(metricsPath), { recursive: true });
    writeFileSync(metricsPath, `${JSON.stringify(merged, null, 2)}\n`);
  }

  let budget = null;
  if (shouldCheck) {
    if (!existsSync(metricsPath)) {
      console.error(
        `Missing baseline ${METRICS_REL_PATH}. Run with --write first.`
      );
      process.exit(1);
    }
    const baseline = JSON.parse(readFileSync(metricsPath, 'utf-8'));
    budget = evaluateShrinkOnlyBudget(result.metrics, baseline, {
      forbiddenImports: result.details.forbiddenImports,
      packagesOnly,
      spaceToleranceKb,
      staleArtifacts: result.details.staleArtifacts,
      toleranceKb,
      vendorChunkCycles: result.details.vendorChunkCycles,
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ ...result, budget }, null, 2));
  } else {
    const m = result.metrics;
    console.log(
      `Consumer bundle & app route preload metrics (${result.details.mode}, fingerprint ${m.distFingerprint}):`
    );
    console.log(`  plitejs core gzip:        ${m.pliteCoreGzipKb ?? 'n/a'} KB`);
    console.log(
      `  plitejs/outline fold gz:  ${m.pliteOutlineFoldGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  plitejs/react gzip:       ${m.pliteReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  platejs/react gzip:       ${m.plateReactGzipKb ?? 'n/a'} KB`
    );
    console.log(
      `  platejs/static gzip:      ${m.plateStaticGzipKb ?? 'n/a'} KB`
    );
    if (!packagesOnly) {
      console.log(
        `  Space doc preloads gzip:  ${m.spaceDocPreloadGzipKb ?? 'n/a'} KB (${m.spaceDocPreloadCount ?? 'n/a'} chunks)`
      );
      console.log(
        `  Paper doc preloads gzip:  ${m.paperDocPreloadGzipKb ?? 'n/a'} KB (${m.paperDocPreloadCount ?? 'n/a'} chunks)`
      );
      console.log(
        `  Agent main route gzip:    ${m.agentWorkspacePreloadGzipKb ?? 'n/a'} KB (${m.agentWorkspacePreloadCount ?? 'n/a'} chunks)`
      );
    }
    if (shouldWrite) {
      console.log(`Wrote ${METRICS_REL_PATH}`);
    }
    if (budget) {
      if (budget.ok) {
        console.log('Shrink-only budget: PASS');
      } else {
        console.error('Shrink-only budget: FAIL');
        for (const item of budget.staleArtifacts ?? []) {
          console.error(
            `  STALE ${item.artifact}: ${item.newestSource} is newer than dist (rebuild before measuring)`
          );
        }
        for (const item of budget.forbiddenImports ?? []) {
          console.error(
            `  FORBIDDEN MODULE LEAK ${item.entry}: ${item.modules.join(', ')}`
          );
        }
        for (const item of budget.vendorChunkCycles ?? []) {
          console.error(
            `  CIRCULAR VENDOR CHUNK ${item.app}: ${item.cycle.join(' -> ')}`
          );
        }
        for (const r of budget.regressions) {
          console.error(
            `  REGRESSION ${r.key}: ${r.current} > baseline ${r.baseline} (+${r.delta})`
          );
        }
        for (const item of budget.missing ?? []) {
          console.error(
            `  MISSING ${item.key}: baseline ${item.baseline} (build packages/plitejs, packages/platejs, and private-apps/{space,paper,agent} first)`
          );
        }
        for (const { details, label } of [
          { details: result.details.spaceDoc, label: 'SPACE' },
          { details: result.details.paperDoc, label: 'PAPER' },
          { details: result.details.agentWorkspace, label: 'AGENT' },
        ]) {
          const missingAssets = details?.missingAssets ?? [];
          if (missingAssets.length > 0) {
            console.error(
              `  INCOMPLETE ${label} BUILD: manifest references ${missingAssets.length} missing client asset(s): ${missingAssets.slice(0, 5).join(', ')}`
            );
          }
        }
      }
    }
  }

  if (budget && !budget.ok) {
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
