// Built-app route preload manifest parsers for TanStack Start (Space, Paper) and Next.js (Agent).
import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { gzip, gzipSync } from 'node:zlib';

import { round1, sha256Short } from './entries.mjs';

const gzipAsync = promisify(gzip);
const GZIP_CACHE_PATH = path.join(tmpdir(), 'plate-consumer-gzip-v1.json');
const GZIP_CACHE_MAX_ENTRIES = 1024;
let gzipCacheMemory = null;

function loadGzipCache() {
  if (process.env.PLATE_FRESH === '1') return new Map();
  if (gzipCacheMemory) return gzipCacheMemory;
  const map = new Map();
  if (existsSync(GZIP_CACHE_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(GZIP_CACHE_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          if (Number.isSafeInteger(value) && value >= 0) map.set(key, value);
        }
      }
    } catch {
      // Ignore corrupt cache and rebuild.
    }
  }
  gzipCacheMemory = map;
  return map;
}

function saveGzipCache(map) {
  if (process.env.PLATE_FRESH === '1') return;
  while (map.size > GZIP_CACHE_MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
  const tmpPath = `${GZIP_CACHE_PATH}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(Object.fromEntries(map)));
    renameSync(tmpPath, GZIP_CACHE_PATH);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failures.
    }
  }
}

const DOC_ROUTE_IDS = ['__root__', '/_main', '/_main/$documentId'];
const AGENT_ROUTE_KEY = '/page';

function summarizePreloadAssets(assetItems, missingAssets, manifestFile) {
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
  if (assetItems.length === 0) return null;

  let totalRawBytes = 0;
  let totalGzipBytes = 0;
  const assetHashes = [];
  const chunks = [];
  for (const item of assetItems) {
    totalRawBytes += item.rawBytes;
    totalGzipBytes += item.gzipBytes;
    assetHashes.push(`${item.assetRel}:${item.shortSha}`);
    chunks.push({
      asset: item.assetRel,
      gzipKb: round1(item.gzipBytes / 1024),
      rawKb: round1(item.rawBytes / 1024),
    });
  }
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

function measurePreloadAssets(assetRootDir, assetSet, manifestFile) {
  const cache = loadGzipCache();
  let dirty = false;
  const items = [];
  const missingAssets = [];

  for (const assetRel of [...assetSet].sort((a, b) => a.localeCompare(b))) {
    const full = path.join(assetRootDir, assetRel.replace(/^\//u, ''));
    if (!existsSync(full)) {
      missingAssets.push(assetRel);
      continue;
    }
    const buf = readFileSync(full);
    const fullSha = createHash('sha256').update(buf).digest('hex');
    let gzipBytes = cache.get(fullSha);
    if (gzipBytes === undefined) {
      gzipBytes = gzipSync(buf, { level: 9 }).length;
      cache.set(fullSha, gzipBytes);
      dirty = true;
    }
    items.push({
      assetRel,
      gzipBytes,
      rawBytes: buf.length,
      shortSha: fullSha.slice(0, 16),
    });
  }

  if (dirty) saveGzipCache(cache);
  return summarizePreloadAssets(items, missingAssets, manifestFile);
}

async function measurePreloadAssetsAsync(assetRootDir, assetSet, manifestFile) {
  const cache = loadGzipCache();
  let dirty = false;
  const sorted = [...assetSet].sort((a, b) => a.localeCompare(b));
  const missingAssets = [];
  const pending = [];

  for (const assetRel of sorted) {
    const full = path.join(assetRootDir, assetRel.replace(/^\//u, ''));
    if (!existsSync(full)) {
      missingAssets.push(assetRel);
      continue;
    }
    const buf = readFileSync(full);
    const fullSha = createHash('sha256').update(buf).digest('hex');
    const cached = cache.get(fullSha);
    if (cached !== undefined) {
      pending.push(
        Promise.resolve({
          assetRel,
          gzipBytes: cached,
          rawBytes: buf.length,
          shortSha: fullSha.slice(0, 16),
        })
      );
    } else {
      pending.push(
        gzipAsync(buf, { level: 9 }).then((compressed) => {
          cache.set(fullSha, compressed.length);
          dirty = true;
          return {
            assetRel,
            gzipBytes: compressed.length,
            rawBytes: buf.length,
            shortSha: fullSha.slice(0, 16),
          };
        })
      );
    }
  }

  const items = await Promise.all(pending);
  if (dirty) saveGzipCache(cache);
  return summarizePreloadAssets(items, missingAssets, manifestFile);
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
  return measurePreloadAssetsAsync(clientDir, assetSet, manifestFile);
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
  return measurePreloadAssets(nextDir, assetSet, manifestRel);
}
