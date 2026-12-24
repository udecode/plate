// Static client chunk cycle and top-level await scanning with a content-addressed cache.
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { findTopLevelAwaitInSource } from '../check-package-build-artifacts.mjs';

const STATIC_RELATIVE_IMPORT_RE =
  /import\s*(?:[^;"']*?\s*from\s*)?["']\.\/([^"']+\.js)["']/gu;
const CACHE_VERSION = 1;
const MAX_CACHE_ENTRIES = 2048;

let memoryCache = null;

function chunkScanCachePath() {
  return (
    process.env.PLATE_CHUNK_SCAN_CACHE_PATH ||
    path.join(tmpdir(), `plate-consumer-chunk-scan-v${CACHE_VERSION}.json`)
  );
}

function loadChunkScanCache() {
  if (memoryCache) return memoryCache;
  const cachePath = chunkScanCachePath();
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf-8'));
      if (parsed?.v === CACHE_VERSION && parsed.entries) {
        memoryCache = new Map(Object.entries(parsed.entries));
        return memoryCache;
      }
    } catch {
      // Rebuild corrupt or partially written cache cleanly.
    }
  }
  memoryCache = new Map();
  return memoryCache;
}

function saveChunkScanCache(cache) {
  while (cache.size > MAX_CACHE_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
  const cachePath = chunkScanCachePath();
  const tempPath = `${cachePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(
      tempPath,
      JSON.stringify({
        entries: Object.fromEntries(cache),
        v: CACHE_VERSION,
      })
    );
    renameSync(tempPath, cachePath);
  } catch {
    // Best-effort disk persistence; in-memory cache still holds results.
  }
}

function hashChunkContent(buf) {
  return createHash('sha256').update(buf).digest('hex').slice(0, 24);
}

function analyzeChunkSource(source, file) {
  const deps = new Set();
  for (const match of source.matchAll(STATIC_RELATIVE_IMPORT_RE)) {
    const target = match[1];
    if (target) deps.add(target);
  }
  const hit = findTopLevelAwaitInSource(source, file);
  return {
    deps: [...deps].sort((a, b) => a.localeCompare(b)),
    tla: hit ? { column: hit.column + 1, line: hit.line } : null,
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
 * import cycles and top-level await. Per-chunk results are cached strictly by
 * content SHA-256 so repeated scans and unchanged vendor chunks skip re-parsing.
 */
export function scanClientChunks(
  clientAssetsDir,
  { cycleFilter = () => true, useCache = process.env.PLATE_FRESH !== '1' } = {}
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
  const cache = useCache ? loadChunkScanCache() : null;
  let dirty = false;

  for (const file of files) {
    const buf = readFileSync(path.join(clientAssetsDir, file));
    const contentKey = cache ? hashChunkContent(buf) : null;
    let entry = contentKey ? cache.get(contentKey) : undefined;
    if (!entry) {
      entry = analyzeChunkSource(buf.toString('utf-8'), file);
      if (cache && contentKey) {
        cache.set(contentKey, entry);
        dirty = true;
      }
    }
    adj.set(
      file,
      entry.deps.filter((target) => fileSet.has(target))
    );
    if (entry.tla) {
      topLevelAwaits.push({
        column: entry.tla.column,
        file,
        line: entry.tla.line,
      });
    }
  }

  if (dirty && cache) {
    saveChunkScanCache(cache);
  }

  return {
    cycles: findCyclesInGraph(files, adj, cycleFilter),
    topLevelAwaits,
  };
}

/**
 * Detect static circular ESM import cycles between built client chunks.
 */
export function findClientChunkCycles(
  clientAssetsDir,
  { filter = () => true } = {}
) {
  return scanClientChunks(clientAssetsDir, { cycleFilter: filter }).cycles;
}

/**
 * Detect top-level await in built client chunks.
 */
export function findClientChunkTopLevelAwaits(clientAssetsDir) {
  return scanClientChunks(clientAssetsDir).topLevelAwaits;
}
