// Built-app route preload manifest parsers for TanStack Start (Space, Paper) and Next.js (Agent).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

import { round1, sha256Short } from './entries.mjs';

const DOC_ROUTE_IDS = ['__root__', '/_main', '/_main/$documentId'];
const AGENT_ROUTE_KEY = '/page';

function measurePreloadAssets(assetRootDir, assetSet, manifestFile) {
  const chunks = [];
  const missingAssets = [];
  const assetHashes = [];
  let totalRawBytes = 0;
  let totalGzipBytes = 0;

  for (const assetRel of [...assetSet].sort((a, b) => a.localeCompare(b))) {
    const full = path.join(assetRootDir, assetRel.replace(/^\//u, ''));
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
  return measurePreloadAssets(clientDir, assetSet, manifestFile);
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
