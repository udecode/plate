// udecode/plate-private tracks the tests, plans and research that
// .gitprivate lists, in the same folder as udecode/plate, through the git
// directory .git-private. These readers see both repositories; package tasks
// import them, so the lifecycle CLI, git-private.mjs, stays out of their
// cache keys.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';

export const PRIVATE_DIR = '.git-private';
export const PRIVATE_LIST = '.gitprivate';
export const BRANCH = 'next';
export const UPSTREAM = `refs/remotes/origin/${BRANCH}`;
export const NULL_COMMIT = /^0+$/u;
const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.dev\.vars(?:\.[^/]+)?|[^/]+\.(?:pem|key))$/u;
const ALLOWED_SECRET_TEMPLATE_RE = /\.(?:example|sample|template)$/u;
export const isSecretFile = (file) =>
  SECRET_FILE_RE.test(file) && !ALLOWED_SECRET_TEMPLATE_RE.test(file);

// Gitignored copies materialized on demand in private-apps/* by sync-plate.mjs.
export const MATERIALIZED_PRIVATE_APP_RE =
  /^private-apps\/[^/]+\/(?:(?:apps\/web\/)?src\/(?:server\/(?:plate-security\/(?:security-kernel|agent-security|records-security)|edge-guard)(?:\/|$)|lib\/(?:(?:agent-runtime|agent-starter|deep-research|live-blocks|mcp-apps)(?:\/|$)|doc-share\/(?:doc-share-access-routes\.ts|doc-share-content-routes\.ts|doc-share-d1-store\.ts|doc-share-memory-store\.ts|doc-share-room-token\.ts|doc-share-store-types\.ts|doc-share-store\.ts|doc-share-worker-types\.ts|doc-share-worker\.ts|worker-http\.ts|README\.md)$|sync\/(?:agent-room-mcp\.ts|blind-relay-room\.ts|comment-sync-bridge\.ts|document-room\.ts|ink-loop-worker\.ts|ink-review-agent\.ts|room-token\.ts|worker-http\.ts|workspace-shape-worker\.ts|README\.md)$))|packages\/client-runtime\/src\/mobile-sync(?:\/|$)|tests\/e2e\/live-blocks\.spec\.ts$)/u;

// git check-ignore dies on literal pathspec magic, so no call inherits
// GIT_LITERAL_PATHSPECS.
const { GIT_LITERAL_PATHSPECS: _literal, ...inherited } = process.env;
const runEnvStore = new AsyncLocalStorage();
export const withRunEnv = (extraEnv, fn) =>
  extraEnv ? runEnvStore.run(extraEnv, fn) : fn();
export { inherited };
export const run = (cwd, args, { env, input } = {}) => {
  const scopedEnv = runEnvStore.getStore();
  let merged = inherited;
  if (scopedEnv || env) {
    merged = { ...inherited, ...scopedEnv, ...env };
    delete merged.GIT_LITERAL_PATHSPECS;
  }
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: merged,
    input,
    maxBuffer: 1024 * 1024 * 256,
  });
};
export const must = (cwd, args, options) => {
  const result = run(cwd, args, options);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};
export const entries = (text) => text.split('\0').filter(Boolean);
export const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The paths in `files` that the exclude file `list` matches. */
export const ignoredPaths = (cwd, list, files, { index = true } = {}) => {
  const result = run(
    cwd,
    [
      '-c',
      `core.excludesFile=${list}`,
      'check-ignore',
      '-z',
      ...(index ? [] : ['--no-index']),
      '--stdin',
    ],
    { input: files.join('\0') }
  );
  if (result.status > 1) {
    throw new Error(`git check-ignore failed: ${result.stderr.trim()}`);
  }
  return entries(result.stdout);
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
export const withList = (root) => [
  '-c',
  `core.excludesFile=${path.join(root, PRIVATE_LIST)}`,
];
export const lacksList = (root, commit) =>
  Boolean(commit) &&
  !NULL_COMMIT.test(commit) &&
  run(root, ['cat-file', '-e', `${commit}:${PRIVATE_LIST}`]).status !== 0;

const splitTaggedFiles = (output) => {
  const cached = [];
  const others = [];
  for (const entry of entries(output)) {
    if (entry.startsWith('? ')) others.push(entry.slice(2));
    else cached.push(entry.slice(2));
  }
  return { cached, others };
};

const hasActiveInfoExclude = (root) => {
  try {
    const dotGit = path.join(root, '.git');
    const st = lstatSync(dotGit);
    let gitDir = dotGit;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, 'utf-8'));
      if (!match) return true;
      gitDir = path.resolve(root, match[1].trim());
    } else if (!st.isDirectory()) {
      return true;
    }
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile)
      ? path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim())
      : gitDir;
    const excludePath = path.join(commonDir, 'info', 'exclude');
    if (!existsSync(excludePath)) return false;
    const text = readFileSync(excludePath, 'utf-8');
    return text.split(/\r?\n/u).some((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith('#');
    });
  } catch {
    return true;
  }
};

export const filterNewPrivateCandidates = (root, candidates, trackedPublic) => {
  const filtered = trackedPublic
    ? candidates.filter((file) => !trackedPublic.has(file))
    : candidates;
  if (filtered.length === 0) return [];
  const listed = ignoredPaths(root, path.join(root, PRIVATE_LIST), filtered);
  if (listed.length === 0) return [];
  if (!hasActiveInfoExclude(root)) return listed.sort(byCodeUnit);
  const ignoredHere = new Set(ignoredPaths(root, devNull, listed));
  return listed.filter((file) => !ignoredHere.has(file)).sort(byCodeUnit);
};

/** Private files on disk that neither repository tracks yet. */
export const newPrivateFiles = (
  root,
  pathspecs = [],
  { trackedPublic = null } = {}
) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  // The private repository's own view skips what .gitignore and the user's
  // global excludes skip, and lists every public file as untracked, so those
  // go first. It does not read the public .git/info/exclude, which
  // check-ignore also matches, so a path the clone ignores there is dropped
  // rather than called private.
  const args = [
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--',
    ...pathspecs,
  ];
  const split = isSplit(root);
  const tracked =
    split &&
    (trackedPublic ??
      new Set(entries(must(root, ['ls-files', '-z', '--', ...pathspecs]))));
  const candidates = entries(
    split ? privateMust(root, args) : must(root, args)
  );
  return filterNewPrivateCandidates(root, candidates, tracked || null);
};

export const copyIndex = (from, to) => {
  // git rechecks the content of an entry no older than the index file. A copy
  // with a newer mtime would trust the stat data of a same-size edit made in
  // the second the index was written, and miss it.
  const { atime, mtime } = statSync(from);
  copyFileSync(from, to, constants.COPYFILE_FICLONE);
  utimesSync(to, atime, mtime);
};

export const listedPublic = (root, pathspecs = []) =>
  entries(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--cached',
      '--ignored',
      '--exclude-standard',
      '--',
      ...pathspecs,
    ])
  );

const newPublicFiles = (root, pathspecs = []) =>
  entries(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard',
      '--',
      ...pathspecs,
    ])
  );

/** The files on disk that `pathspecs` match and neither repository tracks or ignores. */
export const untrackedFiles = (root, pathspecs = []) => [
  ...newPublicFiles(root, pathspecs),
  ...newPrivateFiles(root, pathspecs),
];

/** Tracked and untracked file lists in one pass per repository half. */
export const worktreeTrackedAndUntracked = (root, pathspecs = []) => {
  const scope = ['--', ...pathspecs];
  const hasList = existsSync(path.join(root, PRIVATE_LIST));
  const split = isSplit(root);
  const pub = splitTaggedFiles(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '-t',
      ...scope,
    ])
  );
  if (split) {
    if (hasList) {
      const priv = splitTaggedFiles(
        privateMust(root, [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '-t',
          ...scope,
        ])
      );
      const trackedPublic = new Set(pub.cached);
      const newPrivate = filterNewPrivateCandidates(
        root,
        priv.others,
        trackedPublic
      );
      return {
        newPrivate,
        publicUntracked: pub.others,
        tracked: [...pub.cached, ...priv.cached].sort(byCodeUnit),
        trackedPublic,
        untracked: [...pub.others, ...newPrivate],
      };
    }
    const privCached = entries(privateMust(root, ['ls-files', '-z', ...scope]));
    return {
      tracked: [...pub.cached, ...privCached].sort(byCodeUnit),
      untracked: pub.others,
    };
  }
  const newPrivate = hasList ? newPrivateFiles(root, pathspecs) : [];
  return {
    tracked: [...pub.cached].sort(byCodeUnit),
    untracked: [...pub.others, ...newPrivate],
  };
};

/**
 * The files each repository tracks, or would track once split, that
 * `pathspecs` match; with `untracked`, also the files on disk that neither
 * tracks yet and neither ignores.
 */
export const repoFiles = (root, { pathspecs = [], untracked = false } = {}) => {
  const scope = ['--', ...pathspecs];
  const hasList = existsSync(path.join(root, PRIVATE_LIST));
  const split = isSplit(root);
  let listed;
  let newPublic;
  if (untracked) {
    const pub = splitTaggedFiles(
      must(root, [
        ...withList(root),
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '-t',
        ...scope,
      ])
    );
    listed = pub.cached;
    newPublic = pub.others;
  } else {
    listed = entries(must(root, ['ls-files', '-z', ...scope]));
    newPublic = [];
  }
  if (split) {
    if (untracked && hasList) {
      const priv = splitTaggedFiles(
        privateMust(root, [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '-t',
          ...scope,
        ])
      );
      const newPrivate = filterNewPrivateCandidates(
        root,
        priv.others,
        new Set(listed)
      );
      return {
        private: [...priv.cached, ...newPrivate],
        public: [...listed, ...newPublic],
      };
    }
    return {
      private: entries(privateMust(root, ['ls-files', '-z', ...scope])),
      public: [...listed, ...newPublic],
    };
  }
  const newPrivate = untracked ? newPrivateFiles(root, pathspecs) : [];
  if (!hasList) {
    return { private: newPrivate, public: [...listed, ...newPublic] };
  }
  const hidden = new Set(listedPublic(root, pathspecs));
  return {
    private: [...hidden, ...newPrivate],
    public: [...listed.filter((file) => !hidden.has(file)), ...newPublic],
  };
};

export const trackedFiles = (root, options) => {
  const files = repoFiles(root, options);
  return [...files.public, ...files.private].sort(byCodeUnit);
};

/** Whether .gitprivate gives each path to plate-private. */
export const privatePaths = (root, files) => {
  if (files.length === 0 || !existsSync(path.join(root, PRIVATE_LIST))) {
    return new Set();
  }
  return new Set(
    ignoredPaths(root, path.join(root, PRIVATE_LIST), files, { index: false })
  );
};

const PAIRED_DEPTH = 500;
const OBJECT_ID = /^[0-9a-f]{40,64}$/u;
const GITDIR_PREFIX = 'gitdir: ';
const knownPairs = new Map();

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
      name === 'origin/next' ? 'refs/remotes/origin/next' : name;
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

const firstParents = (root, tips) => {
  const parents = new Map();
  for (const line of run(
    root,
    ['rev-list', '--first-parent', '--parents', '--stdin'],
    { input: `${tips.join('\n')}\n` }
  ).stdout.split('\n')) {
    const [commit, parent] = line.split(' ');
    if (commit) parents.set(commit, parent);
  }
  return parents;
};

const privateHalfLags = (root, commit, landedWith) =>
  Boolean(landedWith) &&
  commit !== landedWith &&
  privateGit(root, ['merge-base', '--is-ancestor', commit, landedWith])
    .status === 0;

const resolveRefFast = (root, ref, { side = false } = {}) => {
  const fast = readRefFs(root, ref, { side });
  if (fast.ok) return fast.sha;
  const res = side
    ? privateGit(root, ['rev-parse', '--verify', '--quiet', ref])
    : run(root, ['rev-parse', '--verify', '--quiet', ref]);
  return res.stdout.trim();
};

const findPairs = (root, shas) => {
  const found = new Map();
  if (shas.length === 0) return found;
  const pending = new Set(shas);
  // Only landed history: a commit whose push failed, which an autosave ref
  // keeps reachable, names a public commit it never landed with.
  const privateUpstream = resolveRefFast(root, UPSTREAM, { side: true });
  const landedRef = privateUpstream ? UPSTREAM : `refs/heads/${BRANCH}`;
  const publicUpstream = resolveRefFast(root, UPSTREAM);
  const publicHead = resolveRefFast(root, 'HEAD');
  const publicRef =
    publicUpstream ||
    resolveRefFast(root, `refs/heads/${BRANCH}`) ||
    publicHead;
  const publicHistory = publicRef
    ? run(root, ['rev-list', '--first-parent', publicRef])
        .stdout.split('\n')
        .filter(Boolean)
    : [];
  const publicRank = new Map(
    publicHistory.map((sha, index) => [sha, publicHistory.length - index])
  );
  // Walk landed history oldest-to-newest so an inverted Lands-With on a
  // private-only retry cannot pair a descendant of a newer public half back
  // onto an older public commit.
  const landed = new Map();
  const commitRequiresRank = new Map();
  const logLines = privateGit(root, [
    'log',
    '--first-parent',
    landedRef,
    '--format=%H %(trailers:key=Lands-With,valueonly,separator=%x20)',
  ])
    .stdout.split('\n')
    .filter(Boolean);
  let highWater = null;
  let highRank = -1;
  for (let i = logLines.length - 1; i >= 0; i -= 1) {
    const [commit, publicSha] = logLines[i].split(' ');
    if (publicSha) {
      const rank = publicRank.get(publicSha) ?? Number.POSITIVE_INFINITY;
      if (rank >= highRank) {
        highRank = rank;
        highWater = publicSha;
      }
      landed.set(highWater, commit);
    }
    if (highRank >= 0) commitRequiresRank.set(commit, highRank);
  }
  const latestLandedPublic = highWater;
  // Private origin/next pairs with public origin/next unless private fetched a
  // commit that explicitly landed with a newer public commit not in public yet.
  const upstreamMatchesPublic =
    Boolean(publicUpstream && privateUpstream) &&
    (!latestLandedPublic ||
      latestLandedPublic === publicUpstream ||
      (publicRef === publicUpstream && publicRank.has(latestLandedPublic)) ||
      run(root, [
        'merge-base',
        '--is-ancestor',
        latestLandedPublic,
        publicUpstream,
      ]).status === 0);
  let firstParent = null;
  const nearestLanded = (sha) => {
    if (landed.has(sha)) return landed.get(sha);
    const rank = publicRank.get(sha);
    if (rank !== undefined) {
      const startIndex = publicHistory.length - rank;
      for (
        let depth = 1;
        depth < PAIRED_DEPTH && startIndex + depth < publicHistory.length;
        depth += 1
      ) {
        const ancestor = publicHistory[startIndex + depth];
        if (landed.has(ancestor)) return landed.get(ancestor);
      }
      return undefined;
    }
    firstParent ??= firstParents(root, [...pending]);
    let ancestor = firstParent.get(sha);
    for (let depth = 1; ancestor && depth < PAIRED_DEPTH; depth += 1) {
      if (landed.has(ancestor)) return landed.get(ancestor);
      ancestor = firstParent.get(ancestor);
    }
    return undefined;
  };
  let privateHead;
  const getPrivateHead = () =>
    (privateHead ??= resolveRefFast(root, 'HEAD', { side: true }));
  const tryMatch = (sha, getPrivateCommit) => {
    if (pending.size === 0 || !sha || !pending.has(sha)) return;
    const commit = getPrivateCommit();
    if (!commit) return;
    const expected =
      upstreamMatchesPublic && sha === publicUpstream
        ? privateUpstream
        : nearestLanded(sha);
    if (privateHalfLags(root, commit, expected)) return;
    const requiredRank = commitRequiresRank.get(commit);
    const shaRank = publicRank.get(sha);
    if (
      requiredRank !== undefined &&
      shaRank !== undefined &&
      requiredRank > shaRank
    ) {
      return;
    }
    pending.delete(sha);
    found.set(sha, commit);
  };
  tryMatch(publicHead, getPrivateHead);
  if (pending.size > 0) {
    const publicMeet =
      publicHead && publicUpstream && publicHead === publicUpstream
        ? publicHead
        : run(root, ['merge-base', 'HEAD', UPSTREAM]).stdout.trim();
    tryMatch(publicMeet, () => {
      const pHead = getPrivateHead();
      if (pHead && privateUpstream && pHead === privateUpstream) return pHead;
      return privateGit(root, ['merge-base', 'HEAD', UPSTREAM]).stdout.trim();
    });
  }
  if (pending.size > 0 && upstreamMatchesPublic) {
    tryMatch(publicUpstream, () => privateUpstream);
  }
  if (pending.size === 0) return found;
  for (const sha of pending) {
    const commit = nearestLanded(sha);
    if (commit) found.set(sha, commit);
  }
  return found;
};

/**
 * The plate-private commit that matches each udecode/plate rev: the private
 * counterpart when the rev is this checkout's HEAD, merge base or
 * origin/next and does not lag behind the private commit landed for it
 * (plate-private's origin/next when the rev is origin/next, else the commit
 * whose Lands-With line names the rev or its nearest first-parent ancestor),
 * otherwise that landed commit. A rev with no match is absent from the map.
 */
const pairedCommits = (root, revs, { fresh = false } = {}) => {
  const paired = new Map();
  if (!isSplit(root)) return paired;
  const shas = objectIds(
    root,
    revs.map((rev) => `${rev}^{commit}`)
  );
  const key = (sha) => `${root}\0${sha}`;
  const unknown = [...new Set(shas.values())].filter(
    (sha) => fresh || !knownPairs.has(key(sha))
  );
  const found = findPairs(root, unknown);
  for (const sha of unknown) knownPairs.set(key(sha), found.get(sha) ?? null);
  for (const rev of new Set(revs)) {
    const sha = shas.get(`${rev}^{commit}`);
    const commit = sha && knownPairs.get(key(sha));
    if (commit) paired.set(rev, commit);
  }
  return paired;
};

export const pairedCommit = (root, rev, options) =>
  pairedCommits(root, [rev], options).get(rev) ?? null;

/**
 * The plate-private commit that a landing onto `base`, a udecode/plate rev,
 * compares against.
 */
export const landingPair = (root, base) => {
  const meets = ['merge-base', 'HEAD', UPSTREAM];
  const name = `${base}^{commit}`;
  const landed =
    isSplit(root) &&
    objectIds(root, [name]).get(name) === run(root, meets).stdout.trim() &&
    privateGit(root, meets).stdout.trim();
  return landed || pairedCommit(root, base);
};

/** `git show <rev>:<file>` from whichever repository tracks the file. */
export const showAt = (root, rev, file, { pair = pairedCommit } = {}) => {
  if (!privatePaths(root, [file]).has(file)) {
    return run(root, ['show', `${rev}:${file}`]);
  }
  const paired = pair(root, rev);
  if (!paired) return run(root, ['show', `${rev}:${file}`]);
  return privateGit(root, ['show', `${paired}:${file}`]);
};

const BATCH_OBJECT = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;

const batchBlobs = (root, rev, files, { side = false } = {}) => {
  const contents = new Map();
  if (files.length === 0) return contents;
  const args = side
    ? [
        `--git-dir=${path.join(root, PRIVATE_DIR)}`,
        `--work-tree=${root}`,
        'cat-file',
        '--batch',
      ]
    : ['cat-file', '--batch'];
  const result = spawnSync('git', args, {
    cwd: root,
    env: inherited,
    input: `${files.map((file) => `${rev}:${file}`).join('\n')}\n`,
    maxBuffer: 1024 * 1024 * 256,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git cat-file --batch failed: ${result.stderr.toString('utf-8').trim()}`
    );
  }
  const buf = result.stdout;
  let offset = 0;
  for (const file of files) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) break;
    const header = buf.subarray(offset, nl).toString('utf-8');
    offset = nl + 1;
    const match = BATCH_OBJECT.exec(header);
    if (!match) continue;
    const size = Number(match[2]);
    if (match[1] === 'blob') {
      contents.set(file, buf.subarray(offset, offset + size).toString('utf-8'));
    }
    offset += size + 1;
  }
  return contents;
};

/** UTF-8 contents of each file that exists as a blob at `rev`, read from whichever repository tracks it. */
export const readFilesAt = (root, rev, files, { pair = pairedCommit } = {}) => {
  const unique = [...new Set(files)];
  if (unique.length === 0) return new Map();
  const paired = isSplit(root) ? pair(root, rev) : null;
  if (!paired) return batchBlobs(root, rev, unique);
  const hidden = privatePaths(root, unique);
  const own = unique.filter((file) => !hidden.has(file));
  const side = unique.filter((file) => hidden.has(file));
  return new Map([
    ...batchBlobs(root, rev, own),
    ...batchBlobs(root, paired, side, { side: true }),
  ]);
};

/**
 * The `{ rev, file }` pairs whose file exists at rev, each read from
 * whichever repository tracks the file, as `${rev}:${file}` keys.
 */
export const existingAt = (root, pairs, { pair } = {}) => {
  const hidden = privatePaths(root, [
    ...new Set(pairs.map(({ file }) => file)),
  ]);
  const revs = pairs
    .filter(({ file }) => hidden.has(file))
    .map(({ rev }) => rev);
  const paired = pair
    ? new Map([...new Set(revs)].map((rev) => [rev, pair(root, rev)]))
    : pairedCommits(root, revs);
  const own = [];
  const side = [];
  for (const { rev, file } of pairs) {
    const commit = hidden.has(file) ? paired.get(rev) : null;
    (commit ? side : own).push([`${rev}:${file}`, `${commit ?? rev}:${file}`]);
  }
  const found = new Set();
  for (const [queries, options] of [
    [own, {}],
    [side, { side: true }],
  ]) {
    const ids = objectIds(
      root,
      queries.map(([, name]) => name),
      options
    );
    for (const [key, name] of queries) if (ids.has(name)) found.add(key);
  }
  return found;
};

export const existsAt = (root, rev, file, options) =>
  existingAt(root, [{ rev, file }], options).has(`${rev}:${file}`);

export const publicObjects = (root) =>
  path.join(
    must(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim(),
    'objects'
  );

/**
 * Paths whose content differs between a udecode/plate rev and this checkout,
 * in both repositories. A rev from before the split still tracks the private
 * files, so plate-private compares them against its tree through this
 * repository's objects.
 */
export const changedSince = (root, rev, { pair = pairedCommit } = {}) => {
  const diff = ['diff', '--name-only', '--no-renames', rev, '--'];
  const listed = run(root, diff);
  if (listed.status !== 0) return null;
  let files = listed.stdout.split('\n').filter(Boolean);
  if (!isSplit(root)) return files;
  const presplit = lacksList(root, rev);
  if (presplit) {
    const hidden = privatePaths(root, files);
    files = files.filter((file) => !hidden.has(file));
  }
  const paired = presplit ? rev : pair(root, rev);
  if (!paired) return files;
  const side = privateGit(root, [...diff.slice(0, -2), paired, '--'], {
    env: presplit
      ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: publicObjects(root) }
      : undefined,
  });
  const changed = side.stdout.split('\n').filter(Boolean);
  const own = presplit ? privatePaths(root, changed) : null;
  return [
    ...new Set([...files, ...changed.filter((file) => !own || own.has(file))]),
  ];
};

const logged = (root, file) =>
  Boolean(
    run(root, ['log', '--all', '-1', '--format=%H', '--', file]).stdout.trim()
  ) ||
  (isSplit(root) &&
    Boolean(
      privateGit(root, [
        'log',
        '--all',
        '-1',
        '--format=%H',
        '--',
        file,
      ]).stdout.trim()
    ));

const histories = new Map();

// One walk per repository lists every path its history touched, where a walk
// per missing path costs as much each.
const historyOf = (root) => {
  if (!histories.has(root)) {
    const paths = new Set();
    const log = [
      'log',
      '--all',
      '--format=',
      '--name-only',
      '--no-renames',
      '-z',
    ];
    for (const result of [
      run(root, log),
      ...(isSplit(root) ? [privateGit(root, log)] : []),
    ]) {
      for (const file of entries(result.stdout)) {
        for (
          let end = file.length;
          end > 0;
          end = file.lastIndexOf('/', end - 1)
        ) {
          paths.add(file.slice(0, end));
        }
      }
    }
    histories.set(root, paths);
  }
  return histories.get(root);
};

/** Whether either repository's history holds a path. */
export const inHistory = (root, file) =>
  /[*?[]/u.test(file)
    ? logged(root, file)
    : historyOf(root).has(file.replace(/\/+$/u, ''));

/** The files both repositories track at a udecode/plate rev, sorted. */
export const filesAt = (
  root,
  rev,
  pathspecs = [],
  { pair = pairedCommit } = {}
) => {
  const list = (result) => entries(result.stdout);
  const files = list(
    run(root, ['ls-tree', '-r', '-z', '--name-only', rev, '--', ...pathspecs])
  );
  const paired = pair(root, rev);
  if (paired) {
    files.push(
      ...list(
        privateGit(root, [
          'ls-tree',
          '-r',
          '-z',
          '--name-only',
          paired,
          '--',
          ...pathspecs,
        ])
      )
    );
  }
  return [...new Set(files)].sort(byCodeUnit);
};

/**
 * `git grep` with `args`, its options and patterns, over the files both
 * repositories hold that `pathspecs` match: at a udecode/plate rev and its
 * paired plate-private commit, or else in the working tree, untracked files
 * included. Each output line loses its `<rev>:` prefix, so both halves print
 * alike. No match prints nothing.
 */
export const grepFiles = (root, args, pathspecs = [], { rev } = {}) => {
  const grep = (git, options, at, specs) => {
    const result = git([
      '-c',
      'core.quotePath=false',
      'grep',
      ...options,
      ...args,
      ...(at ? [at] : []),
      '--',
      ...specs,
    ]);
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(
        result.stderr.trim() || `git grep exited ${result.status}`
      );
    }
    if (!at) return result.stdout;
    const prefix = `${at}:`;
    return result.stdout
      .split('\n')
      .map((line) =>
        line.startsWith(prefix) ? line.slice(prefix.length) : line
      )
      .join('\n');
  };
  const own = (gitArgs) => run(root, gitArgs);
  const side = (gitArgs) => privateGit(root, gitArgs);
  if (rev) {
    const paired = pairedCommit(root, rev);
    return [
      grep(own, [], rev, pathspecs),
      paired ? grep(side, [], paired, pathspecs) : '',
    ].join('');
  }
  if (!isSplit(root)) return grep(own, ['--untracked'], null, pathspecs);
  // plate-private's own --untracked would search every public file too, so it
  // searches its new files by name.
  const added = newPrivateFiles(root, pathspecs);
  return [
    grep(own, ['--untracked'], null, pathspecs),
    grep(side, [], null, pathspecs),
    added.length > 0
      ? grep(
          side,
          ['--untracked'],
          null,
          added.map((file) => `:(literal)${file}`)
        )
      : '',
  ].join('');
};

/** Whether the private files are on disk, so `pnpm check` can run every step. */
export const hasPrivateHalf = (root) =>
  isSplit(root) ||
  !existsSync(path.join(root, PRIVATE_LIST)) ||
  listedPublic(root).length > 0;

/** 1-based line numbers present in `after` beyond a multiset of lines in `before`. */
export const linesBeyondBase = (before, after) => {
  const left = new Map();
  for (const line of before.split('\n')) {
    left.set(line, (left.get(line) ?? 0) + 1);
  }
  const lines = new Set();
  after.split('\n').forEach((line, index) => {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else lines.add(index + 1);
  });
  return lines;
};
