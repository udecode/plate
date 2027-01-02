import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { restoreCachedDir, saveCachedDir } from './www-typecheck-cache.mjs';

const ROUTE_FILE_EXT_RE = /\.(?:mdx?|jsx?|tsx?|mjs|mts|cjs|cts)$/u;
const STAMP_VERSION = 1;
const NEXT_TYPES_REQUIRED_FILES = ['validator.ts', 'routes.d.ts'];

function collectFiles(dir, prefix = '') {
  const result = new Map();
  if (!existsSync(dir)) return result;

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [childRel, childValue] of collectFiles(full, rel)) {
        result.set(childRel, childValue);
      }
    } else if (entry.isFile()) {
      const stat = statSync(full);
      result.set(rel, {
        atime: stat.atime,
        content: readFileSync(full),
        mtime: stat.mtime,
      });
    }
  }
  return result;
}

function collectFileStats(dir, prefix = '', out = {}) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFileStats(full, rel, out);
    } else if (entry.isFile()) {
      const stat = statSync(full);
      out[rel] = { mtimeMs: stat.mtimeMs, size: stat.size };
    }
  }
  return out;
}

function collectAppStructurePaths(dir, prefix = '', out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(`d:${rel}`);
      collectAppStructurePaths(path.join(dir, entry.name), rel, out);
    } else if (entry.isFile() && ROUTE_FILE_EXT_RE.test(entry.name)) {
      out.push(`f:${rel}`);
    }
  }
  return out;
}

export function computeNextTypesInputHash(appRoot) {
  const hash = createHash('sha256');
  hash.update(`v:${STAMP_VERSION}\0`);

  for (const dirRel of ['src/app', 'app', 'src/pages', 'pages']) {
    const absDir = path.join(appRoot, dirRel);
    if (!existsSync(absDir)) continue;
    hash.update(`dir:${dirRel}\0`);
    for (const item of collectAppStructurePaths(absDir)) {
      hash.update(`${item}\0`);
    }
  }

  for (const fileRel of [
    'next.config.ts',
    'next.config.mjs',
    'next.config.js',
    'docs-redirects.json',
    'tsconfig.json',
    'node_modules/next/package.json',
  ]) {
    const full = path.join(appRoot, fileRel);
    if (!existsSync(full)) continue;
    hash.update(`file:${fileRel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }

  return hash.digest('hex');
}

function isNextTypesCacheValid(appRoot, typesDir, stampPath, inputHash) {
  if (
    process.env.TURBO_FORCE === 'true' ||
    process.env.TURBO_FORCE === '1' ||
    process.env.PLATE_WWW_FORCE_TYPEGEN === '1'
  ) {
    return false;
  }
  if (
    !existsSync(stampPath) ||
    !existsSync(path.join(typesDir, 'validator.ts'))
  ) {
    return false;
  }
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
  } catch {
    return false;
  }
  if (
    stamp?.version !== STAMP_VERSION ||
    stamp?.inputHash !== inputHash ||
    !stamp?.outputs ||
    typeof stamp.outputs !== 'object' ||
    !stamp.outputs['validator.ts'] ||
    !stamp.outputs['routes.d.ts']
  ) {
    return false;
  }
  const actualStats = collectFileStats(typesDir);
  const expectedKeys = Object.keys(stamp.outputs);
  const actualKeys = Object.keys(actualStats);
  if (expectedKeys.length !== actualKeys.length) return false;
  for (const key of expectedKeys) {
    const expected = stamp.outputs[key];
    const actual = actualStats[key];
    if (
      !actual ||
      actual.size !== expected.size ||
      Math.abs(actual.mtimeMs - expected.mtimeMs) > 1
    ) {
      return false;
    }
  }
  return true;
}

export function syncNextTypes(
  appRoot = process.cwd(),
  { ifMissing = false } = {}
) {
  const typesDir = path.join(appRoot, '.next', 'types');
  if (ifMissing && existsSync(path.join(typesDir, 'validator.ts'))) {
    return { skipped: true };
  }

  const stampPath = path.join(appRoot, '.next', '.plate-next-types-stamp.json');
  const inputHash = computeNextTypesInputHash(appRoot);
  if (isNextTypesCacheValid(appRoot, typesDir, stampPath, inputHash)) {
    return { skipped: true };
  }

  const writeLocalStamp = () => {
    try {
      mkdirSync(path.dirname(stampPath), { recursive: true });
      writeFileSync(
        stampPath,
        `${JSON.stringify({
          inputHash,
          outputs: collectFileStats(typesDir),
          version: STAMP_VERSION,
        })}\n`
      );
    } catch {
      // Best-effort stamp write.
    }
  };

  if (
    process.env.PLATE_WWW_FORCE_TYPEGEN !== '1' &&
    restoreCachedDir(
      appRoot,
      'next-types',
      inputHash,
      typesDir,
      NEXT_TYPES_REQUIRED_FILES,
      { preserveMtimes: true }
    )
  ) {
    writeLocalStamp();
    return { cached: true, skipped: true };
  }

  const before = collectFiles(typesDir);
  rmSync(typesDir, { force: true, recursive: true });

  const nextBin = path.join(appRoot, 'node_modules/.bin/next');
  const result = spawnSync(nextBin, ['typegen'], {
    cwd: appRoot,
    env: {
      ...process.env,
      PLATE_WWW_SKIP_MDX_INIT: '1',
    },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);

  const after = collectFiles(typesDir);

  for (const [rel, entry] of after) {
    const prev = before.get(rel);
    if (prev && prev.content.equals(entry.content)) {
      utimesSync(path.join(typesDir, rel), prev.atime, prev.mtime);
    }
  }

  saveCachedDir(
    appRoot,
    'next-types',
    inputHash,
    typesDir,
    NEXT_TYPES_REQUIRED_FILES
  );
  writeLocalStamp();

  return { skipped: false };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  syncNextTypes(process.cwd(), {
    ifMissing: process.argv.includes('--if-missing'),
  });
}
