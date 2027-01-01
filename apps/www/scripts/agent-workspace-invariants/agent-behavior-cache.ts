import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const CACHE_VERSION = 'v1';
const MAX_PASS_ENTRIES = 64;

const PUBLIC_PATHS = [
  'apps/www/scripts/agent-workspace-invariants.ts',
  'apps/www/scripts/agent-workspace-invariants',
  'apps/www/src/registry',
  'packages/platejs/package.json',
];

const PRIVATE_PATHS = [
  'private-apps/agent/bun.lock',
  'private-apps/agent/drizzle',
  'private-apps/agent/package.json',
  'private-apps/agent/src',
  'private-apps/agent/tooling/sync-manifest.json',
  'api/pro/registry',
  'business/src/registry',
  'private-apps/shared/edge-guard',
  'private-apps/shared/template-sync',
];

const IGNORED_PATH_RE = /(?:^|\/)(?:\.next|\.tmp|\.wrangler|node_modules)\//u;

export function isAgentBehaviorCacheDisabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    Boolean(env.STEP_READS_LOG) ||
    env.PLATE_AGENT_BEHAVIOR_CACHE === '0' ||
    env.PLATE_FRESH === '1' ||
    env.PLATE_FORCE_BUILD === '1' ||
    env.TURBO_FORCE === 'true' ||
    env.TURBO_FORCE === '1'
  );
}

function resolveGitCommonDirFast(repoRoot: string): string | null {
  const dotGit = join(repoRoot, '.git');
  if (!existsSync(dotGit)) return null;
  try {
    const st = statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (!st.isFile()) return null;
    const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, 'utf-8'));
    if (!match) return null;
    const gitDir = resolve(repoRoot, match[1].trim());
    const commonDirFile = join(gitDir, 'commondir');
    if (existsSync(commonDirFile)) {
      return resolve(gitDir, readFileSync(commonDirFile, 'utf-8').trim());
    }
    return gitDir;
  } catch {
    return null;
  }
}

function resolveCacheDir(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (isAgentBehaviorCacheDisabled(env)) return null;
  if (env.PLATE_AGENT_BEHAVIOR_CACHE_DIR?.trim()) {
    return resolve(env.PLATE_AGENT_BEHAVIOR_CACHE_DIR.trim());
  }
  const commonDir = resolveGitCommonDirFast(repoRoot);
  if (!commonDir) return null;
  return join(commonDir, 'cache', 'agent-workspace-invariants', CACHE_VERSION);
}

function hashGitPaths(
  repoRoot: string,
  gitArgsPrefix: readonly string[],
  paths: readonly string[],
  hash: ReturnType<typeof createHash>
): boolean {
  const gitOpts = {
    cwd: repoRoot,
    encoding: 'utf-8' as const,
    maxBuffer: 64 * 1024 * 1024,
  };
  const tracked = spawnSync(
    'git',
    [...gitArgsPrefix, 'ls-files', '-s', '-z', '--', ...paths],
    gitOpts
  );
  if (tracked.status !== 0) return false;
  const dirty = spawnSync(
    'git',
    [...gitArgsPrefix, 'diff-files', '--name-only', '-z', '--', ...paths],
    gitOpts
  );
  const others = spawnSync(
    'git',
    [
      ...gitArgsPrefix,
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...paths,
    ],
    gitOpts
  );
  if (dirty.status !== 0 || others.status !== 0) return false;

  for (const entry of tracked.stdout.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const rel = entry.slice(tab + 1);
    if (IGNORED_PATH_RE.test(rel)) continue;
    hash.update(`${entry}\0`);
  }

  const dirtyPaths = [
    ...new Set([
      ...dirty.stdout.split('\0').filter(Boolean),
      ...others.stdout.split('\0').filter(Boolean),
    ]),
  ]
    .filter((rel) => !IGNORED_PATH_RE.test(rel))
    .sort((a, b) => a.localeCompare(b));

  for (const rel of dirtyPaths) {
    const full = join(repoRoot, rel);
    try {
      const st = statSync(full);
      if (!st.isFile()) {
        hash.update(`nonfile:${rel}\0`);
        continue;
      }
      hash.update(`dirty:${rel}:${st.size}\0`);
      hash.update(readFileSync(full));
      hash.update('\0');
    } catch {
      hash.update(`deleted:${rel}\0`);
    }
  }
  return true;
}

export function computeAgentBehaviorCacheHash(
  repoRoot: string,
  distSignature: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (isAgentBehaviorCacheDisabled(env)) return null;
  if (!existsSync(join(repoRoot, '.git'))) return null;

  let bunFp: string;
  try {
    const realBun = realpathSync(process.execPath);
    const st = statSync(realBun);
    bunFp = `${realBun}:${st.size}:${st.mtimeMs}`;
  } catch {
    return null;
  }

  const hash = createHash('sha256');
  hash.update(
    `agent-behavior:${CACHE_VERSION}\0bun:${bunFp}\0dist:${distSignature}\0`
  );

  if (!hashGitPaths(repoRoot, [], PUBLIC_PATHS, hash)) return null;
  if (existsSync(join(repoRoot, '.git-private'))) {
    if (
      !hashGitPaths(
        repoRoot,
        ['--git-dir=.git-private', '--work-tree=.'],
        PRIVATE_PATHS,
        hash
      )
    ) {
      return null;
    }
  } else {
    return null;
  }

  return hash.digest('hex');
}

function prunePassEntries(passDir: string, keepName: string): void {
  let names: string[];
  try {
    names = readdirSync(passDir);
  } catch {
    return;
  }
  const entries: Array<{ full: string; mtimeMs: number; name: string }> = [];
  for (const name of names) {
    if (!name.endsWith('.ok')) continue;
    const full = join(passDir, name);
    try {
      entries.push({ full, mtimeMs: statSync(full).mtimeMs, name });
    } catch {
      // Ignore vanished temp files.
    }
  }
  if (entries.length <= MAX_PASS_ENTRIES) return;
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  for (const entry of entries.slice(MAX_PASS_ENTRIES)) {
    if (entry.name !== keepName) rmSync(entry.full, { force: true });
  }
}

export function hasAgentBehaviorCacheHit(
  repoRoot: string,
  hash: string | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!hash) return false;
  const dir = resolveCacheDir(repoRoot, env);
  if (!dir) return false;
  const marker = join(dir, 'pass', `${hash}.ok`);
  if (!existsSync(marker)) return false;
  try {
    const now = new Date();
    utimesSync(marker, now, now);
  } catch {
    // Best-effort LRU touch.
  }
  return true;
}

export function writeAgentBehaviorCacheHit(
  repoRoot: string,
  hash: string | null,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (!hash) return;
  const dir = resolveCacheDir(repoRoot, env);
  if (!dir) return;
  const passDir = join(dir, 'pass');
  const fileName = `${hash}.ok`;
  const target = join(passDir, fileName);
  const tmp = join(passDir, `.${hash.slice(0, 12)}.${process.pid}.tmp`);
  try {
    mkdirSync(passDir, { recursive: true });
    writeFileSync(tmp, `${new Date().toISOString()}\n`);
    renameSync(tmp, target);
    prunePassEntries(passDir, fileName);
  } catch {
    rmSync(tmp, { force: true });
  }
}
