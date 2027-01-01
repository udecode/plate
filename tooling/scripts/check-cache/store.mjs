// Cache store I/O, key/global environment hashing, atomic writes, and daily sweep.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { objectIds } from '../private-files.mjs';

export const VERSION = 'v2';
export const KEEP_DAYS = 3;
export const KEEP_PER_KEY = 16;
export const MAX_CACHE_DIRS = 4096;
export const NEAR = 8;
export const FLUSH_SECONDS = 120;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// How long a writer may hold a temp file or an empty key directory.
const WRITE_GRACE = HOUR;
const RESULT_ENV =
  /^(?:CI|TZ|LANG|LC_ALL|LC_COLLATE|LOCAL_CI_BASE|NODE_ENV|NODE_OPTIONS|BUN_OPTIONS|ENGINE|ENGINES|SRC|FAULTS|GAUNTLET_NO_NESTED|KERNEL_EDITS|KEYS|ONLY|REPEAT|SEED|SEEDS|SHARD_COUNT|SHARD_INDEX|STEPS|UNTYPED|FAST_CHECK_SEED|BENCH_MEASURE|LIFT_LIST|TURBO_ENV_MODE|COMPONENTS_BASE_URL|https_proxy|(?:PLATE|PLITE|FILL_LAW|AUTOFORMAT_RULES|AUTHORED_ORDER|NEXT_PUBLIC|PLAYWRIGHT|STRESS|TEST_LOAD_TRACE)_\w+)$/u;
// Logging and failure-reporting controls never change whether a passing check passes.
const NON_RESULT_ENV = new Set(['PLATE_CHECK_RUN', 'PLITE_BROWSER_KEEP_GOING']);

/** Whether this run ignores recorded passes and records none. */
export const freshRun = (env) =>
  !['', '0', 'false', undefined].includes(env.TURBO_FORCE) ||
  env.FAST_CHECK_SEED === 'random';

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const entries = (text) => text.split('\0').filter(Boolean);
export const lines = (text) => text.trim().split('\n');
export const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const readRecord = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch (error) {
    // A power loss can leave an empty file behind the rename.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
};

export const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
};

export const mtime = (file) =>
  statSync(file, { throwIfNoEntry: false })?.mtimeMs;

export const ago = (at) => {
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
};

export const writeAtomically = (file, text) => {
  const dir = path.dirname(file);
  const temp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}`
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(temp, text);
  renameSync(temp, file);
};

let bunVersion;
const installed = new Map();

// Bun and Next.js load these from the directory they run in, and git ignores
// them, so no tree holds them.
const dotenv = (root) =>
  sha256(
    JSON.stringify(
      [
        root,
        ...['apps', 'packages'].flatMap((parent) =>
          list(path.join(root, parent)).map((name) =>
            path.join(root, parent, name)
          )
        ),
      ].flatMap((dir) =>
        list(dir)
          .filter(
            (name) =>
              name.startsWith('.env') &&
              statSync(path.join(dir, name), {
                throwIfNoEntry: false,
              })?.isFile()
          )
          .sort(byCodeUnit)
          .map((name) => [
            path.relative(root, path.join(dir, name)),
            readFileSync(path.join(dir, name), 'utf-8'),
          ])
      )
    )
  );

export const globalPart = (root, env) => {
  bunVersion ??=
    process.versions.bun ??
    env.PLATE_CHECK_BUN_VERSION ??
    (() => {
      const result = spawnSync('bun', ['--version'], { encoding: 'utf-8' });
      return result.status === 0 ? result.stdout.trim() : 'none';
    })();
  if (!installed.has(root)) {
    const lock = path.join(root, 'node_modules/.pnpm/lock.yaml');
    installed.set(root, existsSync(lock) ? sha256(readFileSync(lock)) : 'none');
  }
  const baseline = env.PLATE_BASELINE_BASE;
  const manifest = path.join(root, 'package.json');
  return {
    baseline: baseline
      ? (objectIds(root, [`${baseline}^{commit}`]).get(
          `${baseline}^{commit}`
        ) ?? `unresolved ${baseline}`)
      : null,
    bun: bunVersion,
    dotenv: dotenv(root),
    env: Object.entries(env)
      .filter(([name]) => RESULT_ENV.test(name) && !NON_RESULT_ENV.has(name))
      .sort(([a], [b]) => byCodeUnit(a, b)),
    lock: installed.get(root),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    pnpm:
      /\bpnpm\/(\S+)/u.exec(env.npm_config_user_agent ?? '')?.[1] ??
      /^pnpm@([^+]+)/u.exec(
        existsSync(manifest)
          ? (JSON.parse(readFileSync(manifest, 'utf-8')).packageManager ?? '')
          : ''
      )?.[1] ??
      'none',
  };
};

export const sweep = (store) => {
  const mark = path.join(store, '.swept');
  if (Date.now() - (mtime(mark) ?? 0) < DAY) return;
  writeFileSync(mark, '');
  const versions = path.dirname(store);
  for (const version of list(versions)) {
    if (version !== VERSION) {
      rmSync(path.join(versions, version), { force: true, recursive: true });
    }
  }
  const now = Date.now();
  const keptDirs = [];
  for (const key of list(store)) {
    const dir = path.join(store, key);
    const dirTime = mtime(dir);
    if (key.startsWith('.') || dirTime === undefined) continue;
    const files = list(dir)
      .map((name) => {
        const file = path.join(dir, name);
        return { file, temp: name.startsWith('.'), time: mtime(file) };
      })
      .filter(({ time }) => time !== undefined)
      .sort((a, b) => b.time - a.time);
    let records = 0;
    let left = 0;
    let newest = dirTime;
    for (const { file, temp, time } of files) {
      const stale = temp
        ? now - time > WRITE_GRACE
        : now - time > KEEP_DAYS * DAY || records >= KEEP_PER_KEY;
      if (stale) {
        rmSync(file, { force: true });
        continue;
      }
      left += 1;
      if (time > newest) newest = time;
      if (!temp) records += 1;
    }
    if (left === 0 && now - dirTime > WRITE_GRACE) {
      try {
        rmdirSync(dir);
      } catch (error) {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOENT') throw error;
      }
    } else if (left > 0) {
      keptDirs.push({ dir, newest });
    }
  }
  if (keptDirs.length > MAX_CACHE_DIRS) {
    keptDirs.sort((a, b) => a.newest - b.newest);
    for (const { dir } of keptDirs.slice(0, keptDirs.length - MAX_CACHE_DIRS)) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
};
