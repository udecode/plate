import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

import {
  copyIndex,
  entries as privateEntries,
  filterNewPrivateCandidates,
  isSplit,
  newPrivateFiles,
  objectIds,
  pairedCommit,
  PRIVATE_LIST,
  privateGit,
  run as runPublicGit,
  withList,
  worktreeTrackedAndUntracked,
} from './private-files.mjs';

const VERSION = 'v2';
const UPSTREAM = 'refs/remotes/origin/next';
const KEEP_DAYS = 3;
const KEEP_PER_KEY = 16;
const MAX_CACHE_DIRS = 4096;
const NEAR = 8;
const FLUSH_SECONDS = 120;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// How long a writer may hold a temp file or an empty key directory.
const WRITE_GRACE = HOUR;
const RESULT_ENV =
  /^(?:CI|TZ|LANG|LC_ALL|LC_COLLATE|NODE_ENV|NODE_OPTIONS|BUN_OPTIONS|FAST_CHECK_SEED|BENCH_MEASURE|LIFT_LIST|TURBO_ENV_MODE|COMPONENTS_BASE_URL|https_proxy|(?:PLATE|PLITE|FILL_LAW|AUTOFORMAT_RULES|AUTHORED_ORDER|NEXT_PUBLIC|PLAYWRIGHT|STRESS|TEST_LOAD_TRACE)_\w+)$/u;
// Logging and failure-reporting controls never change whether a passing check passes.
const NON_RESULT_ENV = new Set(['PLATE_CHECK_RUN', 'PLITE_BROWSER_KEEP_GOING']);

/**
 * @typedef {{ public: string, private: string | null }} Trees
 *   Tree ids of the udecode/plate and plate-private halves; private is null
 *   where the checkout has no private half on disk.
 * @typedef {{ public: string[], private: string[] | null }} Membership
 *   Per half, each path the index lists differently from the working files:
 *   `?path` for a file the index lacks, `-path` for an indexed file gone
 *   from disk.
 * @typedef {{ work: Trees, head: Trees, index: Membership }} State
 *   What git sees of the checkout: the working files, untracked ones included
 *   and ignored ones left out, HEAD, and which of the files the index tracks.
 * @typedef {{ name: string, command: string, key?: ('date' | 'refs')[], filesOnly?: boolean, tests?: string[] }} Scope
 *   One check. Without `key` it never reuses or records a pass; `'date'` adds
 *   the UTC day and `'refs'` origin/next and origin/main to its key. A
 *   `filesOnly` check reads the working files and neither HEAD nor the
 *   index, so a commit that changes no file keeps its pass. A run of only
 *   `tests` is a check of its own, so it never covers the whole command.
 * @typedef {{ kind: 'exact' | 'pass' | 'merge-base', files: string[], retargeted: string[], versions?: (file: string) => [string | null, string | null][] | null, label: string }} Base
 *   Evidence that a check passed: the files changed since, and where it passed.
 *   `versions` gives a file of the public half that changed in place its text
 *   before and after each change since, null for a side that does not hold
 *   it, and gives null for any other file.
 */

/** Whether this run ignores recorded passes and records none. */
export const freshRun = (env) =>
  !['', '0', 'false', undefined].includes(env.TURBO_FORCE) ||
  env.FAST_CHECK_SEED === 'random';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const entries = (text) => text.split('\0').filter(Boolean);
const lines = (text) => text.trim().split('\n');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const SYMLINK = '120000';

const RAW_DIFF =
  /^:(?<oldMode>\d+) (?<newMode>\d+) (?<oldBlob>\S+) (?<newBlob>\S+) (?<status>[A-Z])/u;
const retargets = ({ newMode, oldMode, status }) =>
  status !== 'M' || [oldMode, newMode].includes(SYMLINK);
const rawChanges = (text) => {
  const fields = entries(text);
  const changes = [];
  for (let at = 0; at < fields.length; at += 2) {
    const { groups } = RAW_DIFF.exec(fields[at]);
    changes.push({
      blobs: [groups.oldBlob, groups.newBlob],
      file: fields[at + 1],
      retargeted: retargets(groups),
    });
  }
  return changes;
};
const ABSENT = /^0+$/u;

// Both halves read the checkout's own .gitprivate, so each file lands in
// exactly one of them even where the clone's config names another copy.
const gitIn = (root, half) =>
  half === 'private'
    ? (args, options) => privateGit(root, args, options)
    : (args, { env, input } = {}) =>
        spawnSync('git', [...(isSplit(root) ? withList(root) : []), ...args], {
          cwd: root,
          encoding: 'utf-8',
          env: { ...process.env, ...env },
          input,
          maxBuffer: 1024 * 1024 * 256,
        });
const must = (git, args, options) => {
  const result = git(args, options);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

const indexedTree = (git, index, steps) => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'check-cache-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    if (existsSync(index)) {
      copyIndex(index, env.GIT_INDEX_FILE);
    } else {
      must(git, ['read-tree', 'HEAD'], { env });
    }
    for (const { args, input } of steps) must(git, args, { env, input });
    return must(git, ['write-tree'], { env }).trim();
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
};

const headOfSlow = (git, withCommonDir = false) => {
  const parsed = lines(
    must(git, [
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'index',
      ...(withCommonDir ? ['--git-common-dir'] : []),
      'HEAD^{tree}',
    ])
  );
  if (withCommonDir) {
    return { commonDir: parsed[1], head: parsed[2], index: parsed[0] };
  }
  return { commonDir: null, head: parsed[1], index: parsed[0] };
};

const commitTreeCache = new Map();
const trackedPublicCache = new Map();
const COMMIT_TREE_RE = /^commit \d+\0tree ([0-9a-f]{40,64})\n/u;
const REF_LINE_RE = /^ref:\s*(.+)$/u;

const resolveGitDirsFast = (root, half) => {
  const entry = path.join(root, half === 'private' ? '.git-private' : '.git');
  try {
    const st = lstatSync(entry);
    let gitDir = entry;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(entry, 'utf-8'));
      if (!match) return null;
      gitDir = path.resolve(path.dirname(entry), match[1].trim());
    } else if (!st.isDirectory()) {
      return null;
    }
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile)
      ? path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim())
      : gitDir;
    return { commonDir, gitDir, index: path.join(gitDir, 'index') };
  } catch {
    return null;
  }
};

const readHeadCommitShaFast = (gitDir, commonDir) => {
  try {
    const rawHead = readFileSync(path.join(gitDir, 'HEAD'), 'utf-8').trim();
    if (LOOSE_SHA.test(rawHead)) return rawHead;
    const match = REF_LINE_RE.exec(rawHead);
    if (!match) return null;
    const refName = match[1].trim();
    const loose =
      readLooseRef(gitDir, refName) ?? readLooseRef(commonDir, refName);
    if (loose) return loose;
    const packedFile = path.join(commonDir, 'packed-refs');
    if (existsSync(packedFile)) {
      for (const line of readFileSync(packedFile, 'utf-8').split('\n')) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue;
        const space = line.indexOf(' ');
        if (space === -1) continue;
        if (line.slice(space + 1).trim() === refName) {
          const sha = line.slice(0, space).trim();
          return LOOSE_SHA.test(sha) ? sha : null;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
};

const readCommitTreeFast = (commonDir, commitSha) => {
  const cached = commitTreeCache.get(commitSha);
  if (cached) return cached;
  const objPath = path.join(
    commonDir,
    'objects',
    commitSha.slice(0, 2),
    commitSha.slice(2)
  );
  try {
    const inflated = inflateSync(readFileSync(objPath)).toString('utf-8');
    const match = COMMIT_TREE_RE.exec(inflated);
    if (!match) return null;
    const treeSha = match[1];
    if (commitTreeCache.size >= 512) {
      commitTreeCache.delete(commitTreeCache.keys().next().value);
    }
    commitTreeCache.set(commitSha, treeSha);
    return treeSha;
  } catch {
    return null;
  }
};

const headOf = (git, withCommonDir = false, root = null, half = 'public') => {
  if (root) {
    const dirs = resolveGitDirsFast(root, half);
    if (dirs) {
      const commitSha = readHeadCommitShaFast(dirs.gitDir, dirs.commonDir);
      if (commitSha) {
        const treeSha = readCommitTreeFast(dirs.commonDir, commitSha);
        if (treeSha) {
          return {
            commonDir: withCommonDir ? dirs.commonDir : null,
            head: treeSha,
            index: dirs.index,
          };
        }
        const slow = headOfSlow(git, withCommonDir);
        if (commitTreeCache.size >= 512) {
          commitTreeCache.delete(commitTreeCache.keys().next().value);
        }
        commitTreeCache.set(commitSha, slow.head);
        return slow;
      }
    }
  }
  return headOfSlow(git, withCommonDir);
};

const readTrackedPublicCached = (root, indexPath) => {
  let stamp = null;
  try {
    const st = statSync(indexPath);
    stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    const hit = trackedPublicCache.get(indexPath);
    if (hit && hit.stamp === stamp) return hit.files;
  } catch {
    stamp = null;
  }
  const trackedRes = runPublicGit(root, ['ls-files', '-z', '--']);
  if (trackedRes.status !== 0) return null;
  const files = new Set(privateEntries(trackedRes.stdout));
  if (stamp) {
    if (trackedPublicCache.size >= 64) {
      trackedPublicCache.delete(trackedPublicCache.keys().next().value);
    }
    trackedPublicCache.set(indexPath, { files, stamp });
  }
  return files;
};
const statusOf = (git, untracked) => {
  const fields = entries(
    must(git, [
      '--no-optional-locks',
      'status',
      '--porcelain',
      '-z',
      `--untracked-files=${untracked}`,
    ])
  );
  const index = [];
  const untrackedPaths = [];
  let trackedDirty = false;
  for (let at = 0; at < fields.length; at += 1) {
    const [x, y] = fields[at];
    if (x === '?') {
      const file = fields[at].slice(3);
      index.push(`?${file}`);
      untrackedPaths.push(file);
    } else {
      trackedDirty = true;
      if (y === 'D') index.push(`-${fields[at].slice(3)}`);
    }
    // A rename or copy names its source in the next field.
    if ('RC'.includes(x) || 'RC'.includes(y)) at += 1;
  }
  return {
    clean: fields.length === 0,
    index: index.sort(byCodeUnit),
    trackedClean: !trackedDirty,
    untrackedPaths,
  };
};

const SNAPSHOT_RETRIES = 4;
const TRANSIENT_SNAPSHOT_ERR_RE =
  /did not match any files|unable to stat|No such file or directory/u;

const snapshotOnce = (
  root,
  listPrivateFiles = newPrivateFiles,
  precomputed = null
) => {
  const pub = gitIn(root, 'public');
  const publicHalf = headOf(pub, true, root, 'public');
  let publicStatus;
  if (precomputed && Array.isArray(precomputed.publicUntracked)) {
    const trackedStatus = statusOf(pub, 'no');
    const untrackedPaths = precomputed.publicUntracked.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    publicStatus = {
      clean: trackedStatus.clean && untrackedPaths.length === 0,
      index: [
        ...trackedStatus.index,
        ...untrackedPaths.map((file) => `?${file}`),
      ].sort(byCodeUnit),
      trackedClean: trackedStatus.trackedClean,
      untrackedPaths,
    };
  } else {
    publicStatus = statusOf(pub, 'all');
  }
  const work = {
    private: null,
    public: publicStatus.clean
      ? publicHalf.head
      : indexedTree(pub, publicHalf.index, [{ args: ['add', '-A'] }]),
  };
  const head = { private: null, public: publicHalf.head };
  const index = { private: null, public: publicStatus.index };
  if (!isSplit(root)) {
    return { commonDir: publicHalf.commonDir, head, index, work };
  }
  const side = gitIn(root, 'private');
  const privateHalf = headOf(side, false, root, 'private');
  let added;
  let privateStatus;
  if (
    precomputed &&
    listPrivateFiles === newPrivateFiles &&
    Array.isArray(precomputed.newPrivate)
  ) {
    added = precomputed.newPrivate.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    privateStatus = statusOf(side, 'no');
  } else if (
    listPrivateFiles === newPrivateFiles &&
    existsSync(path.join(root, PRIVATE_LIST))
  ) {
    const combined = statusOf(side, 'all');
    const trackedIndex = combined.index.filter(
      (entry) => !entry.startsWith('?')
    );
    privateStatus = { clean: combined.trackedClean, index: trackedIndex };
    let candidates = combined.untrackedPaths;
    if (candidates.length > 0 && publicStatus.untrackedPaths.length > 0) {
      const publicUntrackedSet = new Set(publicStatus.untrackedPaths);
      candidates = candidates.filter((file) => !publicUntrackedSet.has(file));
    }
    if (candidates.length > 0) {
      const trackedPublic =
        precomputed?.trackedPublic ??
        readTrackedPublicCached(root, publicHalf.index);
      candidates = filterNewPrivateCandidates(root, candidates, trackedPublic);
    }
    added = candidates.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
  } else {
    // Filter transient files that vanished between listing and staging so a
    // concurrent test probe never aborts the snapshot.
    added = listPrivateFiles(root).filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    privateStatus = statusOf(side, 'no');
  }
  work.private =
    added.length === 0 && privateStatus.clean
      ? privateHalf.head
      : indexedTree(side, privateHalf.index, [
          { args: ['add', '-u'] },
          ...(added.length === 0
            ? []
            : [
                {
                  args: [
                    '--literal-pathspecs',
                    'add',
                    '-f',
                    '--pathspec-from-file=-',
                    '--pathspec-file-nul',
                  ],
                  input: added.join('\0'),
                },
              ]),
        ]);
  head.private = privateHalf.head;
  index.private = [
    ...privateStatus.index,
    ...added.map((file) => `?${file}`),
  ].sort(byCodeUnit);
  return { commonDir: publicHalf.commonDir, head, index, work };
};

const snapshot = (
  root,
  listPrivateFiles = newPrivateFiles,
  precomputed = null
) => {
  for (let attempt = 1; attempt <= SNAPSHOT_RETRIES; attempt += 1) {
    try {
      return snapshotOnce(
        root,
        listPrivateFiles,
        attempt === 1 ? precomputed : null
      );
    } catch (error) {
      if (
        attempt === SNAPSHOT_RETRIES ||
        !TRANSIENT_SNAPSHOT_ERR_RE.test(error?.message ?? '')
      ) {
        throw error;
      }
    }
  }
  return snapshotOnce(root, listPrivateFiles);
};

const listUntrackedFiles = (root, listPrivateFiles = newPrivateFiles) => {
  const files = new Set();
  const pub = gitIn(root, 'public');
  for (const entry of statusOf(pub, 'all').index) {
    if (entry.startsWith('?')) files.add(entry.slice(1));
  }
  if (isSplit(root)) {
    for (const file of listPrivateFiles(root)) {
      if (lstatSync(path.join(root, file), { throwIfNoEntry: false })) {
        files.add(file);
      }
    }
  }
  return files;
};

const statLine = (root, file) => {
  const stat = lstatSync(path.join(root, file), {
    bigint: true,
    throwIfNoEntry: false,
  });
  return stat
    ? `${stat.ino} ${stat.size} ${stat.mtimeNs} ${stat.ctimeNs}`
    : 'missing';
};

// A write moves a file's ctime even when it puts the same bytes back, which
// the trees cannot show.
const stampWithPrecomputed = (root) => {
  const { newPrivate, publicUntracked, tracked, trackedPublic, untracked } =
    worktreeTrackedAndUntracked(root);
  const files = [...new Set([...tracked, ...untracked])].sort(byCodeUnit);
  return {
    map: new Map(files.map((file) => [file, statLine(root, file)])),
    precomputed: { newPrivate, publicUntracked, trackedPublic },
  };
};

const stateId = ({ head, index, work }, filesOnly) =>
  sha256(
    JSON.stringify(
      filesOnly
        ? [work.public, work.private]
        : [work.public, work.private, head.public, head.private, index]
    )
  ).slice(0, 40);

/**
 * @param {string} root checkout root directory
 * @param {string | null} [baseRef] optional ancestor ref to compare against instead of origin/next
 */
const mergeBaseState = (root, baseRef = null) => {
  const baseTree = (git, ref) => {
    const base = git(['merge-base', 'HEAD', ref]);
    if (base.status !== 0) return null;
    return must(git, ['rev-parse', `${base.stdout.trim()}^{tree}`]).trim();
  };
  const pubRef = baseRef ?? UPSTREAM;
  const trees = {
    private: null,
    public: baseTree(gitIn(root, 'public'), pubRef),
  };
  if (trees.public === null) {
    throw new Error(
      baseRef
        ? `no merge base with ${baseRef}.`
        : 'no merge base with origin/next; run git fetch origin next.'
    );
  }
  if (isSplit(root)) {
    const privRef = baseRef ? pairedCommit(root, baseRef) : UPSTREAM;
    trees.private = privRef ? baseTree(gitIn(root, 'private'), privRef) : null;
    if (trees.private === null) return null;
  }
  const index = { private: trees.private === null ? null : [], public: [] };
  return { head: trees, index, work: trees };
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

const globalPart = (root, env) => {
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

const LOOSE_SHA = /^[0-9a-f]{40,64}$/u;

const resolveGitCommonDirFast = (gitEntry) => {
  try {
    const st = lstatSync(gitEntry);
    let gitDir = gitEntry;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(gitEntry, 'utf-8'));
      if (!match) return null;
      gitDir = path.resolve(path.dirname(gitEntry), match[1].trim());
    }
    const commonFile = path.join(gitDir, 'commondir');
    if (existsSync(commonFile)) {
      return path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim());
    }
    return gitDir;
  } catch {
    return null;
  }
};

const readLooseRef = (commonDir, ref) => {
  try {
    const sha = readFileSync(path.join(commonDir, ref), 'utf-8').trim();
    return LOOSE_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
};

const refsPart = (root) => {
  const refs = ['refs/remotes/origin/next', 'refs/remotes/origin/main'];
  const pubCommon = resolveGitCommonDirFast(path.join(root, '.git'));
  const pubHasPacked =
    pubCommon && existsSync(path.join(pubCommon, 'packed-refs'));
  let pubIds;
  if (pubCommon && !pubHasPacked) {
    pubIds = refs.map((ref) => readLooseRef(pubCommon, ref) ?? 'none');
  } else {
    const ids = objectIds(root, refs);
    pubIds = refs.map((ref) => ids.get(ref) ?? 'none');
  }
  let privId = null;
  if (isSplit(root)) {
    const privCommon = resolveGitCommonDirFast(path.join(root, '.git-private'));
    const privHasPacked =
      privCommon && existsSync(path.join(privCommon, 'packed-refs'));
    if (privCommon && !privHasPacked) {
      privId = readLooseRef(privCommon, UPSTREAM) ?? 'none';
    } else {
      privId =
        objectIds(root, [UPSTREAM], { side: true }).get(UPSTREAM) ?? 'none';
    }
  }
  return {
    private: privId,
    public: pubIds,
  };
};

const readRecord = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch (error) {
    // A power loss can leave an empty file behind the rename.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
};
const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
};
const mtime = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs;

const ago = (at) => {
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
};

const writeAtomically = (file, text) => {
  const dir = path.dirname(file);
  const temp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}`
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(temp, text);
  renameSync(temp, file);
};

const sweep = (store) => {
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

/**
 * The checkout's pass records: it takes the checkout's state once, says which
 * passes cover a check, and publishes this run's passes only while the
 * checkout still has the state they ran on.
 * @param {string} root the checkout's top-level directory
 * @param {{ fresh?: boolean }} [options] fresh ignores every recorded pass and records none
 */
export function openCache(
  root,
  { fresh = false, listPrivateFiles = newPrivateFiles } = {}
) {
  let state;
  let marked;
  // Whether every file held the snapshot's bytes at the last mark.
  let faithful = true;
  const running = new Map();
  const skipped = [];
  let store;
  let global;
  let date;
  let refs;
  const mergeBases = new Map();
  let queue = [];
  let queued = 0;
  let dropped = null;
  const diffs = new Map();

  const current = (precomputed = null) => {
    if (state === undefined) {
      const { commonDir, ...snap } = snapshot(
        root,
        listPrivateFiles,
        precomputed
      );
      state = snap;
      if (commonDir && !store) {
        store = path.join(commonDir, 'plate-check', VERSION);
      }
    }
    return state;
  };
  const sameWork = (precomputed = null) => {
    const { work } = snapshot(root, listPrivateFiles, precomputed);
    return (
      work.public === current().work.public &&
      work.private === current().work.private
    );
  };
  // A run whose checks all have recorded passes never stamps. When `state` is
  // not yet taken, stamping before `current()` keeps both aligned without a
  // redundant second snapshot; otherwise `sameWork()` checks for prior writes.
  const watch = () => {
    if (fresh || marked) return;
    const { map, precomputed } = stampWithPrecomputed(root);
    if (state === undefined) {
      marked = map;
      current(precomputed);
      faithful = true;
      return;
    }
    marked = map;
    faithful = sameWork(precomputed);
  };
  const begin = (name) => {
    running.set(name, { faithful, reason: null });
  };
  const end = (name) => {
    const span = running.get(name);
    if (!marked) {
      running.delete(name);
      return `the cache was not watching the files while ${name} ran`;
    }
    const { map: now, precomputed } = stampWithPrecomputed(root);
    const written =
      [...now].find(([file, line]) => marked.get(file) !== line)?.[0] ??
      [...marked.keys()].find((file) => !now.has(file));
    marked = now;
    if (written !== undefined) {
      faithful = sameWork(precomputed);
      for (const [other, entry] of running) {
        entry.reason ??= `${written} was written while ${other} ran`;
      }
    }
    running.delete(name);
    if (span.reason) return span.reason;
    return span.faithful
      ? null
      : `${name} ran on files that changed after the cache opened`;
  };
  const storeDir = () => {
    if (!store) {
      const fastCommon = resolveGitDirsFast(root, 'public')?.commonDir;
      store = path.join(
        fastCommon ??
          must(gitIn(root, 'public'), [
            'rev-parse',
            '--path-format=absolute',
            '--git-common-dir',
          ]).trim(),
        'plate-check',
        VERSION
      );
    }
    return store;
  };
  const keyOf = (scope) => {
    global ??= globalPart(root, process.env);
    const parts = {
      command: scope.command,
      global,
      name: scope.name,
      tests: scope.tests,
      v: VERSION,
    };
    if (scope.key.includes('date')) {
      date ??= new Date().toISOString().slice(0, 10);
      parts.date = date;
    }
    if (scope.key.includes('refs')) {
      refs ??= refsPart(root);
      parts.refs = refs;
    }
    return sha256(JSON.stringify(parts)).slice(0, 32);
  };
  const diffTrees = (half, a, b) => {
    const pair = `${half} ${a} ${b}`;
    if (!diffs.has(pair)) {
      // diff-tree fails on a tree that gc pruned, so a pruned record gives no evidence.
      const result = gitIn(
        root,
        half
      )(['diff-tree', '-r', '-z', '--raw', '--no-renames', a, b]);
      diffs.set(pair, result.status === 0 ? rawChanges(result.stdout) : null);
    }
    return diffs.get(pair);
  };
  const changedBetween = (from, to, filesOnly) => {
    if ((from.work.private === null) !== (to.work.private === null)) {
      return null;
    }
    const files = new Set();
    const retargeted = new Set();
    const blobs = new Map();
    for (const side of filesOnly ? ['work'] : ['work', 'head']) {
      for (const half of ['public', 'private']) {
        const [a, b] = [from[side][half], to[side][half]];
        if (a === b) continue;
        const changed = diffTrees(half, a, b);
        if (changed === null) return null;
        for (const change of changed) {
          files.add(change.file);
          blobs.set(
            change.file,
            half === 'public' && blobs.get(change.file) !== null
              ? [...(blobs.get(change.file) ?? []), change.blobs]
              : null
          );
          if (side === 'work' && change.retargeted) {
            retargeted.add(change.file);
          }
        }
      }
    }
    if (!filesOnly) {
      for (const half of ['public', 'private']) {
        const indexed = new Set(from.index[half]).symmetricDifference(
          new Set(to.index[half])
        );
        for (const entry of indexed) {
          files.add(entry.slice(1));
          blobs.set(entry.slice(1), null);
        }
      }
    }
    return {
      files: [...files].sort(byCodeUnit),
      retargeted: [...retargeted].sort(byCodeUnit),
      versions: (file) =>
        blobs.get(file)?.map((pair) => pair.map(blobText)) ?? null,
    };
  };
  const blobTexts = new Map();
  const blobText = (blob) => {
    if (ABSENT.test(blob)) return null;
    if (!blobTexts.has(blob)) {
      const result = gitIn(root, 'public')(['cat-file', 'blob', blob]);
      blobTexts.set(blob, result.status === 0 ? result.stdout : null);
    }
    return blobTexts.get(blob);
  };
  const flush = () => {
    const notRecorded = () =>
      skipped.length === 0
        ? null
        : `${skipped.join('; ')}, so ${
            skipped.length === 1 ? 'that pass is' : 'those passes are'
          } not recorded`;
    if (dropped) return { dropped, written: 0 };
    if (queue.length === 0) return { dropped: notRecorded(), written: 0 };
    const passes = queue;
    queue = [];
    queued = 0;
    const id = stateId(current());
    if (stateId(snapshot(root, listPrivateFiles)) !== id) {
      dropped =
        'the checkout changed while the checks ran, so this run records no passes';
      return { dropped, written: 0 };
    }
    for (const { at, key, record } of passes) {
      writeAtomically(
        path.join(storeDir(), key, at),
        `${JSON.stringify(record)}\n`
      );
    }
    sweep(storeDir());
    return { dropped: notRecorded(), written: passes.length };
  };

  return {
    /**
     * The checkout's state, taken once on first use.
     * @returns {State} the state every lookup and record of this cache uses
     */
    get state() {
      return current();
    },
    /**
     * Evidence that `scope` passed: a pass on exactly this state alone when
     * there is one, else, with `near`, the newest recorded passes, then, with
     * `mergeBase`, the files changed since each half's merge base with
     * origin/next.
     * @param {Scope} scope the check to find passes for
     * @param {{ baseRef?: string | null, mergeBase?: boolean, near?: boolean }} [options] near adds recent passes on other states, and mergeBase origin/next's merge base (or baseRef)
     * @returns {Base[]} each pass with the files changed since it, newest first and the merge base last
     */
    bases(scope, { baseRef = null, mergeBase = false, near = false } = {}) {
      const found = [];
      if (!fresh && scope.key) {
        const dir = path.join(storeDir(), keyOf(scope));
        const exact = readRecord(
          path.join(dir, stateId(current(), scope.filesOnly))
        );
        if (exact) {
          return [
            {
              files: [],
              kind: 'exact',
              retargeted: [],
              label: `passed at this tree (${exact.worktree}, ${ago(
                exact.at
              )})`,
            },
          ];
        }
        const newest = (near ? list(dir) : [])
          .filter((name) => !name.startsWith('.'))
          .map((name) => ({
            file: path.join(dir, name),
            time: mtime(path.join(dir, name)),
          }))
          .filter(({ time }) => time !== undefined)
          .sort((a, b) => b.time - a.time)
          .slice(0, NEAR);
        for (const { file } of newest) {
          const record = readRecord(file);
          const changed =
            record && changedBetween(record.state, current(), scope.filesOnly);
          if (changed) {
            found.push({
              ...changed,
              kind: 'pass',
              label: `passed ${ago(record.at)} in ${record.worktree}`,
            });
          }
        }
      }
      if (mergeBase) {
        const filesOnly = Boolean(scope.filesOnly);
        const key = `${filesOnly}:${baseRef ?? ''}`;
        if (!mergeBases.has(key)) {
          const base = mergeBaseState(root, baseRef);
          const changed = base && changedBetween(base, current(), filesOnly);
          mergeBases.set(
            key,
            changed && {
              ...changed,
              kind: 'merge-base',
              label: baseRef
                ? `passed at ${baseRef}`
                : 'passed at the merge base with origin/next',
            }
          );
        }
        if (mergeBases.get(key)) found.push(mergeBases.get(key));
      }
      return found;
    },
    /**
     * Stamps every file of both halves, so `end` can tell which checks were
     * running when one was written. Call it just before the first check runs.
     */
    watch,
    /**
     * Registers `name` as running from now on. Call it as each check starts.
     * @param {string} name the check that starts
     */
    begin,
    /**
     * Ends the running check `name` and says why its pass cannot stand on the
     * state the cache opened on, or null when it can: a file of either half
     * was written, added or removed while it ran, even back to the same bytes,
     * or the files held other bytes when it started. A write is found at the
     * next `end` after it and costs its pass to every check running then,
     * including one that began after the write. A file added and removed
     * again between two ends goes unseen. Call it as each check ends, passed
     * or failed.
     * @param {string} name the check that ended
     * @returns {string | null} why the check's pass cannot be recorded
     */
    end,
    /**
     * Queues `scope` as passed on the state the cache opened on unless
     * `reason` says why it cannot be; flushes once FLUSH_SECONDS of passes
     * wait. Call it right after each check that passed.
     * @param {Scope} scope the check that passed
     * @param {number} seconds how long it ran
     * @param {string | null} reason what `end` returned for it
     */
    record(scope, seconds, reason) {
      if (fresh || dropped || !scope.key) return;
      if (reason) {
        skipped.push(reason);
        return;
      }
      queue.push({
        at: stateId(current(), scope.filesOnly),
        key: keyOf(scope),
        record: {
          at: new Date().toISOString(),
          command: scope.command,
          name: scope.name,
          seconds,
          state: current(),
          v: VERSION,
          worktree: path.basename(root),
        },
      });
      queued += seconds;
      if (queued >= FLUSH_SECONDS) flush();
    },
    /**
     * Publishes the queued passes if the checkout still has the state the
     * cache opened on, and sweeps old records once a day. Once the checkout
     * changed, it records nothing more and keeps returning why.
     * @returns {{ written: number, dropped: string | null }} dropped says why passes went unrecorded
     */
    flush,
    /**
     * Lists current untracked non-ignored files across public and private
     * halves without hashing working trees.
     */
    untrackedFiles() {
      return listUntrackedFiles(root, listPrivateFiles);
    },
    /**
     * Returns untracked non-ignored files present now that were absent from
     * `baseline`, so non-writing CI runs fail loudly if a test leaks
     * disposable files into the checkout.
     */
    leakedUntrackedFiles(
      baseline = listUntrackedFiles(root, listPrivateFiles)
    ) {
      const after = listUntrackedFiles(root, listPrivateFiles);
      return [...after].filter((file) => !baseline.has(file)).sort(byCodeUnit);
    },
  };
}
