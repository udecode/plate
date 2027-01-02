// Fast git directory, HEAD tree, status, index-tree, and ref resolution for check-cache.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

import {
  copyIndex,
  entries as privateEntries,
  isSplit,
  objectIds,
  privateGit,
  run as runPublicGit,
  withList,
} from '../private-files.mjs';
import { byCodeUnit, entries, lines } from './store.mjs';

export const UPSTREAM = 'refs/remotes/origin/next';
export const ABSENT = /^0+$/u;

const SYMLINK = '120000';
const RAW_DIFF =
  /^:(?<oldMode>\d+) (?<newMode>\d+) (?<oldBlob>\S+) (?<newBlob>\S+) (?<status>[A-Z])/u;
const COMMIT_TREE_RE = /^commit \d+\0tree ([0-9a-f]{40,64})\n/u;
const REF_LINE_RE = /^ref:\s*(.+)$/u;
const LOOSE_SHA = /^[0-9a-f]{40,64}$/u;

const commitTreeCache = new Map();
const trackedPublicCache = new Map();

const retargets = ({ newMode, oldMode, status }) =>
  status !== 'M' || [oldMode, newMode].includes(SYMLINK);

export const rawChanges = (text) => {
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

// Both halves read the checkout's own .gitprivate, so each file lands in
// exactly one of them even where the clone's config names another copy.
export const gitIn = (root, half) =>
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

export const must = (git, args, options) => {
  const result = git(args, options);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

export const indexedTree = (git, index, steps) => {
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

export const resolveGitDirsFast = (root, half) => {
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

export const headOf = (
  git,
  withCommonDir = false,
  root = null,
  half = 'public'
) => {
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

export const readTrackedPublicCached = (root, indexPath) => {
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

export const statusOf = (git, untracked) => {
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

export const refsPart = (root) => {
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
