// Core git subprocess primitives, split-repo constants, and pure-FS ref/config
// readers shared across private-files submodules.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  statSync,
  utimesSync,
} from 'node:fs';
import path from 'node:path';

export const PRIVATE_DIR = '.git-private';
export const PRIVATE_LIST = '.gitprivate';
export const BRANCH = 'main';
export const UPSTREAM = `refs/remotes/origin/${BRANCH}`;
export const NULL_COMMIT = /^0+$/u;
export const OBJECT_ID = /^[0-9a-f]{40,64}$/u;

const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.dev\.vars(?:\.[^/]+)?|[^/]+\.(?:pem|key))$/u;
const ALLOWED_SECRET_TEMPLATE_RE = /\.(?:example|sample|template)$/u;
export const isSecretFile = (file) =>
  SECRET_FILE_RE.test(file) && !ALLOWED_SECRET_TEMPLATE_RE.test(file);

// Gitignored copies materialized on demand in private-apps/* by sync-plate.mjs.
export const MATERIALIZED_PRIVATE_APP_RE =
  /^private-apps\/[^/]+\/(?:(?:apps\/web\/)?\.plate-ui-sync(?:\/|$)|(?:apps\/web\/)?src\/(?:registry\/(?:components\/editor|examples|hooks|lib)(?:\/|$)|server\/(?:plate-security\/(?:security-kernel|agent-security|records-security)|edge-guard)(?:\/|$)|lib\/(?:(?:agent-runtime|agent-starter|deep-research|live-blocks|mcp-apps)(?:\/|$)|doc-share\/(?:doc-share-access-routes\.ts|doc-share-content-routes\.ts|doc-share-d1-store\.ts|doc-share-memory-store\.ts|doc-share-room-token\.ts|doc-share-store-types\.ts|doc-share-store\.ts|doc-share-worker-types\.ts|doc-share-worker\.ts|worker-http\.ts|README\.md)$|sync\/(?:agent-room-mcp\.ts|blind-relay-room\.ts|comment-sync-bridge\.ts|document-room\.ts|ink-loop-worker\.ts|ink-review-agent\.ts|room-token\.ts|worker-http\.ts|workspace-shape-worker\.ts|README\.md)$))|packages\/client-runtime\/src\/mobile-sync(?:\/|$)|tests\/e2e\/live-blocks\.spec\.ts$)/u;

// git check-ignore dies on literal pathspec magic, so no call inherits
// GIT_LITERAL_PATHSPECS.
const { GIT_LITERAL_PATHSPECS: _literal, ...inherited } = process.env;
const runEnvStore = new AsyncLocalStorage();
export const withRunEnv = (extraEnv, fn) =>
  extraEnv ? runEnvStore.run(extraEnv, fn) : fn();
export { inherited };

const resolveRunEnv = (env) => {
  const scopedEnv = runEnvStore.getStore();
  if (!scopedEnv && !env) return inherited;
  const merged = { ...inherited, ...scopedEnv, ...env };
  delete merged.GIT_LITERAL_PATHSPECS;
  return merged;
};

export const run = (cwd, args, { env, input } = {}) =>
  spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: resolveRunEnv(env),
    input,
    maxBuffer: 1024 * 1024 * 256,
  });

export const runAsync = (cwd, args, { env } = {}) =>
  new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'utf-8',
        env: resolveRunEnv(env),
        maxBuffer: 1024 * 1024 * 256,
      },
      (error, stdout, stderr) => {
        const status =
          error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        resolve({ status, stderr: stderr ?? '', stdout: stdout ?? '' });
      }
    );
  });

export const must = (cwd, args, options) => {
  const result = run(cwd, args, options);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

export const mustAsync = async (cwd, args, options) => {
  const result = await runAsync(cwd, args, options);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

export const entries = (text) => text.split('\0').filter(Boolean);
export const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The paths in `files` that the exclude file `list` matches. */
export const ignoredPaths = (cwd, list, files, { index = true } = {}) => {
  if (files.length === 0) return [];
  const check = (candidates, useIndex) => {
    const result = run(
      cwd,
      [
        '-c',
        `core.excludesFile=${list}`,
        'check-ignore',
        '-z',
        ...(useIndex ? [] : ['--no-index']),
        '--stdin',
      ],
      { input: candidates.join('\0') }
    );
    if (result.status > 1) {
      throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
    }
    return entries(result.stdout);
  };
  // Without --no-index, git scans the whole index per candidate path, so pre-filter with --no-index first.
  const matched = check(files, false);
  if (!index || matched.length === 0) return matched;
  return check(matched, true);
};

export const isSplit = (root) => existsSync(path.join(root, PRIVATE_DIR));

export const privateGit = (root, args, options) =>
  run(
    root,
    [
      `--git-dir=${path.join(root, PRIVATE_DIR)}`,
      `--work-tree=${root}`,
      ...args,
    ],
    options
  );

export const privateMust = (root, args, options) => {
  const result = privateGit(root, args, options);
  if (result.status !== 0) {
    throw new Error(
      `private git ${args.join(' ')} failed: ${result.stderr.trim()}`
    );
  }
  return result.stdout;
};

export const privateMustAsync = async (root, args, options) => {
  const result = await runAsync(
    root,
    [
      `--git-dir=${path.join(root, PRIVATE_DIR)}`,
      `--work-tree=${root}`,
      ...args,
    ],
    options
  );
  if (result.status !== 0) {
    throw new Error(
      `private git ${args.join(' ')} failed: ${result.stderr.trim()}`
    );
  }
  return result.stdout;
};

export const withList = (root) => [
  '-c',
  `core.excludesFile=${path.join(root, PRIVATE_LIST)}`,
];

export const lacksList = (root, commit) =>
  Boolean(commit) &&
  !NULL_COMMIT.test(commit) &&
  run(root, ['cat-file', '-e', `${commit}:${PRIVATE_LIST}`]).status !== 0;

export const copyIndex = (from, to) => {
  // git rechecks the content of an entry no older than the index file. A copy
  // with a newer mtime would trust the stat data of a same-size edit made in
  // the second the index was written, and miss it.
  const { atime, mtime } = statSync(from);
  copyFileSync(from, to, constants.COPYFILE_FICLONE);
  utimesSync(to, atime, mtime);
};

export const publicObjects = (root) =>
  path.join(
    must(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim(),
    'objects'
  );

const GITDIR_PREFIX = 'gitdir: ';

const resolveGitDirFromEntry = (entryPath) => {
  if (!existsSync(entryPath)) return null;
  const stat = statSync(entryPath);
  if (stat.isDirectory()) return entryPath;
  if (!stat.isFile()) return null;
  const raw = readFileSync(entryPath, 'utf-8').trim();
  if (!raw.startsWith(GITDIR_PREFIX)) return null;
  const target = raw.slice(GITDIR_PREFIX.length).trim();
  return path.isAbsolute(target)
    ? target
    : path.resolve(path.dirname(entryPath), target);
};

export const resolveGitDirFs = (root, { side = false } = {}) => {
  try {
    return resolveGitDirFromEntry(path.join(root, side ? PRIVATE_DIR : '.git'));
  } catch {
    return null;
  }
};

export const resolveGitCommonDirFs = (root, { side = false } = {}) => {
  try {
    const gitDir = resolveGitDirFs(root, { side });
    if (!gitDir) return null;
    const commonPointer = path.join(gitDir, 'commondir');
    if (!existsSync(commonPointer)) return gitDir;
    const rel = readFileSync(commonPointer, 'utf-8').trim();
    if (!rel) return gitDir;
    return path.isAbsolute(rel) ? rel : path.resolve(gitDir, rel);
  } catch {
    return null;
  }
};

const readPackedRef = (commonDir, refName) => {
  const packedPath = path.join(commonDir, 'packed-refs');
  if (!existsSync(packedPath)) return null;
  const lines = readFileSync(packedPath, 'utf-8').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.startsWith('#') || line.startsWith('^')) continue;
    const space = line.indexOf(' ');
    if (space === -1) continue;
    if (line.slice(space + 1) !== refName) continue;
    const sha = line.slice(0, space);
    if (!OBJECT_ID.test(sha)) return null;
    const nextLine = lines[i + 1];
    if (nextLine && nextLine.startsWith('^')) {
      const peeled = nextLine.slice(1).trim();
      return OBJECT_ID.test(peeled) ? peeled : null;
    }
    return sha;
  }
  return null;
};

export const readRefFs = (root, ref, { side = false } = {}) => {
  try {
    const gitDir = resolveGitDirFs(root, { side });
    if (!gitDir) return { ok: false, sha: '' };
    const commonDir = resolveGitCommonDirFs(root, { side }) ?? gitDir;
    if (existsSync(path.join(commonDir, 'reftable'))) {
      return { ok: false, sha: '' };
    }
    const normalize = (name) =>
      name === 'origin/main' ? 'refs/remotes/origin/main' : name;
    let current = normalize(ref);
    for (let depth = 0; depth < 6; depth += 1) {
      if (
        current !== 'HEAD' &&
        !current.startsWith('refs/heads/') &&
        !current.startsWith('refs/remotes/') &&
        !current.startsWith('refs/pstack/') &&
        !current.startsWith('refs/triage/')
      ) {
        return { ok: false, sha: '' };
      }
      const refPath =
        current === 'HEAD'
          ? path.join(gitDir, 'HEAD')
          : path.join(commonDir, current);
      if (existsSync(refPath) && statSync(refPath).isFile()) {
        const val = readFileSync(refPath, 'utf-8').trim();
        if (OBJECT_ID.test(val)) return { ok: true, sha: val };
        if (val.startsWith('ref: ')) {
          current = normalize(val.slice(5).trim());
          continue;
        }
        return { ok: false, sha: '' };
      }
      if (current === 'HEAD') return { ok: false, sha: '' };
      const packed = readPackedRef(commonDir, current);
      return { ok: true, sha: packed ?? '' };
    }
    return { ok: false, sha: '' };
  } catch {
    return { ok: false, sha: '' };
  }
};

export const readSymbolicHeadBranchFs = (root, { side = false } = {}) => {
  try {
    const gitDir = resolveGitDirFs(root, { side });
    if (!gitDir) return undefined;
    const headPath = path.join(gitDir, 'HEAD');
    if (!existsSync(headPath) || !statSync(headPath).isFile()) return undefined;
    const val = readFileSync(headPath, 'utf-8').trim();
    if (val.startsWith('ref: refs/heads/')) {
      return val.slice('ref: refs/heads/'.length);
    }
    if (OBJECT_ID.test(val)) return null;
    return undefined;
  } catch {
    return undefined;
  }
};

export const readOriginUrlFs = (root, { side = false } = {}) => {
  try {
    const commonDir = resolveGitCommonDirFs(root, { side });
    if (!commonDir) return undefined;
    const configPath = path.join(commonDir, 'config');
    if (!existsSync(configPath)) return undefined;
    const text = readFileSync(configPath, 'utf-8');
    if (/^\s*\[(?:include|includeIf|url\s)/imu.test(text)) return undefined;
    let inOrigin = false;
    for (const rawLine of text.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (line.startsWith('[')) {
        inOrigin = /^\[remote\s+"origin"\]$/u.test(line);
        continue;
      }
      if (!inOrigin) continue;
      const match = /^url\s*=\s*(.+)$/u.exec(line);
      if (match) {
        const val = match[1].trim();
        if (val.startsWith('"') || val.includes('#') || val.includes(';')) {
          return undefined;
        }
        return val;
      }
    }
    return null;
  } catch {
    return undefined;
  }
};

/** The id of each object name that resolves in one repository, read in one process. */
export const objectIds = (root, names, { side = false } = {}) => {
  const unique = [...new Set(names)];
  const ids = new Map();
  if (unique.length === 0) return ids;
  const args = ['cat-file', '--batch-check=%(objectname)'];
  const input = `${unique.join('\n')}\n`;
  const result = side
    ? privateGit(root, args, { input })
    : run(root, args, { input });
  if (result.status !== 0) {
    throw new Error(
      `git cat-file --batch-check failed: ${result.stderr.trim()}`
    );
  }
  const lines = result.stdout.split('\n');
  unique.forEach((name, i) => {
    if (OBJECT_ID.test(lines[i])) ids.set(name, lines[i]);
  });
  return ids;
};
