import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { resolveRegistryCacheDir } from './registry-cache.mjs';

const TRANSFORM_CACHE_SCHEMA_VERSION = 1;
const TRANSFORM_CACHE_FILE = 'transforms-v1.json';
const MAX_TRANSFORM_CACHE_ENTRIES = 2000;

export type RegistryTransformCache = {
  flush: () => void;
  get: (key: string) => string | undefined;
  hashKey: (namespace: string, source: string) => string;
  namespacePrefix: string;
  set: (key: string, value: string) => void;
};

type PersistedTransformCache = {
  entries: Record<string, string>;
  schemaVersion: number;
};

const sha256 = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

function computeNamespacePrefix(appRoot: string) {
  const hash = createHash('sha256');
  hash.update(`schema:${TRANSFORM_CACHE_SCHEMA_VERSION}\0`);

  const pkgPath = path.join(appRoot, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      dependencies?: Record<string, string>;
    };
    hash.update(`shadcn:${pkg.dependencies?.shadcn ?? ''}\0`);
  }

  for (const relPath of [
    'scripts/registry-style-transform.mts',
    'scripts/registry-style-materializer.mts',
    'scripts/create-preview-trees.mts',
    'scripts/icon-names.mts',
    'scripts/icon-placeholders.mts',
    'scripts/vendored-shadcn.mts',
  ]) {
    const fullPath = path.join(appRoot, relPath);
    if (existsSync(fullPath)) {
      hash.update(relPath);
      hash.update('\0');
      hash.update(readFileSync(fullPath));
      hash.update('\0');
    }
  }

  return hash.digest('hex').slice(0, 16);
}

function loadEntries(cachePath: string) {
  const map = new Map<string, string>();
  if (!existsSync(cachePath)) return map;

  try {
    const parsed = JSON.parse(
      readFileSync(cachePath, 'utf-8')
    ) as Partial<PersistedTransformCache>;
    if (
      parsed.schemaVersion !== TRANSFORM_CACHE_SCHEMA_VERSION ||
      !parsed.entries ||
      typeof parsed.entries !== 'object'
    ) {
      return map;
    }
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (typeof value === 'string') {
        map.set(key, value);
      }
    }
  } catch {
    // Fail open on corrupt or partially written cache.
  }

  return map;
}

export function openRegistryTransformCache(
  appRoot: string,
  options?: { cacheDir?: string }
): RegistryTransformCache {
  const cacheDir = resolveRegistryCacheDir(appRoot, options);
  const cachePath = cacheDir ? path.join(cacheDir, TRANSFORM_CACHE_FILE) : null;
  const entries = cachePath
    ? loadEntries(cachePath)
    : new Map<string, string>();
  const namespacePrefix = computeNamespacePrefix(appRoot);
  let dirty = false;

  return {
    flush() {
      if (!dirty || !cacheDir || !cachePath) return;

      while (entries.size > MAX_TRANSFORM_CACHE_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }

      const payload: PersistedTransformCache = {
        entries: Object.fromEntries(entries),
        schemaVersion: TRANSFORM_CACHE_SCHEMA_VERSION,
      };
      const tempPath = path.join(
        cacheDir,
        `.tmp-transforms-${process.pid}-${randomBytes(4).toString('hex')}.json`
      );

      try {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(tempPath, `${JSON.stringify(payload)}\n`);
        renameSync(tempPath, cachePath);
        dirty = false;
      } catch {
        rmSync(tempPath, { force: true });
      }
    },
    get(key: string) {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    hashKey(namespace: string, source: string) {
      return sha256(`${namespacePrefix}\0${namespace}\0${source}`);
    },
    namespacePrefix,
    set(key: string, value: string) {
      if (entries.get(key) === value) return;
      entries.delete(key);
      entries.set(key, value);
      dirty = true;
    },
  };
}
